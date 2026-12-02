import { beforeEach, describe, expect, it, vi } from "vitest";

const dnsMock = vi.hoisted(() => ({ resolveMx: vi.fn() }));
vi.mock("node:dns/promises", () => ({ resolveMx: dnsMock.resolveMx }));

import { apexDomainOf, checkMxStatus, cleanHost, domainBelongsToCompany, inferCompanyDomainCandidates, isPlatformHost, mxRecordsOf, rankCompanyDomainCandidates } from "./domain";

beforeEach(() => {
  dnsMock.resolveMx.mockReset();
});

describe("inferCompanyDomainCandidates", () => {
  it("prioritises company website URLs, skips ATS boards and private hosts, includes email domains and company slugs", () => {
    const candidates = inferCompanyDomainCandidates(
      "Ledgerly GmbH",
      ["https://boards.greenhouse.io/ledgerly/jobs/1", "https://www.ledgerly.io/careers", "http://127.0.0.1:3000/job"],
      ["hr@ledgerly.de", "personal@gmail.com"],
    );
    expect(candidates[0]).toBe("ledgerly.io");
    expect(candidates[1]).toBe("ledgerly.de");
    expect(candidates).toContain("ledgerly.com");
    expect(candidates).not.toContain("boards.greenhouse.io");
    expect(candidates).not.toContain("gmail.com");
    expect(candidates).not.toContain("127.0.0.1");
  });

  it("transliterates umlauts and strips legal suffixes", () => {
    const candidates = inferCompanyDomainCandidates("Müller & Söhne AG");
    expect(candidates[0]).toBe("muellersoehne.de");
    expect(candidates[1]).toBe("muellersoehne.com");
  });
});

describe("mxRecordsOf", () => {
  it("returns sorted MX exchanges on success", async () => {
    dnsMock.resolveMx.mockResolvedValue([
      { priority: 20, exchange: "mx2.acme.de." },
      { priority: 10, exchange: "MX1.ACME.DE." },
    ]);
    await expect(mxRecordsOf("acme.de")).resolves.toEqual(["mx1.acme.de", "mx2.acme.de"]);
  });

  it("returns null on DNS error, empty records, or private hosts", async () => {
    dnsMock.resolveMx.mockRejectedValue(new Error("ENOTFOUND"));
    await expect(mxRecordsOf("nonexistent.example")).resolves.toBeNull();
    dnsMock.resolveMx.mockResolvedValue([]);
    await expect(mxRecordsOf("nomx.example")).resolves.toBeNull();
    await expect(mxRecordsOf("192.168.1.1")).resolves.toBeNull();
  });
});

describe("checkMxStatus", () => {
  it("returns valid, none, or unknown as a confidence signal", async () => {
    dnsMock.resolveMx.mockResolvedValue([{ priority: 10, exchange: "mx.acme.de" }]);
    await expect(checkMxStatus("acme.de")).resolves.toBe("valid");

    dnsMock.resolveMx.mockResolvedValue([]);
    await expect(checkMxStatus("nomx.de")).resolves.toBe("none");

    dnsMock.resolveMx.mockRejectedValue(Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }));
    await expect(checkMxStatus("missing.de")).resolves.toBe("none");

    dnsMock.resolveMx.mockRejectedValue(Object.assign(new Error("ETIMEOUT"), { code: "ETIMEOUT" }));
    await expect(checkMxStatus("timeout.de")).resolves.toBe("unknown");

    await expect(checkMxStatus("127.0.0.1")).resolves.toBe("unknown");
  });
});

describe("rankCompanyDomainCandidates", () => {
  it("marks slug guesses as requiring brand match while explicit/URL/email domains do not", () => {
    const ranked = rankCompanyDomainCandidates({
      company: "Acme GmbH",
      explicitDomain: "https://www.acme-group.com/about",
      urls: ["https://boards.greenhouse.io/acme/jobs/1"],
      emails: ["jobs@acme.de"],
    });
    expect(ranked[0]).toEqual({ domain: "acme-group.com", origin: "user", requireBrandMatch: false });
    expect(ranked[1]).toEqual({ domain: "acme.de", origin: "posting-email", requireBrandMatch: false });
    expect(ranked.find((c) => c.domain === "acme.com")).toEqual({
      domain: "acme.com",
      origin: "slug",
      requireBrandMatch: true,
    });
  });

  it("excludes Adzuna, FreeHire, catalog portals, ATS hosts, and *.localhost, and resolves careers subdomains to apex", () => {
    for (const host of [
      "adzuna.de",
      "www.adzuna.co.uk",
      "freehire.org",
      "remoteok.com",
      "remotive.com",
      "jobicy.com",
      "workable.com",
      "apply.workable.com",
      "bamboohr.com",
      "recruitee.com",
      "teamtailor.com",
      "kununu.com",
      "welcometothejungle.com",
      "indeed.co.uk",
      "ycombinator.com",
    ]) {
      expect(isPlatformHost(host), host).toBe(true);
    }
    expect(cleanHost("admin.localhost")).toBeNull();
    expect(cleanHost("localhost")).toBeNull();
    expect(apexDomainOf("jobs.ledgerly.com")).toBe("ledgerly.com");

    const ranked = rankCompanyDomainCandidates({
      company: "Ledgerly",
      urls: ["https://www.adzuna.de/details/123", "https://jobs.ledgerly.com/senior-designer"],
      explicitDomain: "admin.localhost",
    });
    expect(ranked[0]).toEqual({ domain: "ledgerly.com", origin: "posting-url", requireBrandMatch: false });
    expect(ranked[1]).toEqual({ domain: "jobs.ledgerly.com", origin: "posting-url", requireBrandMatch: false });
    expect(ranked.some((c) => c.domain.includes("adzuna") || c.domain.includes("localhost"))).toBe(false);
  });
});

describe("domainBelongsToCompany", () => {
  it("matches title, og:site_name, h1, and JSON-LD Organization name", () => {
    expect(domainBelongsToCompany("<html><head><title>Acme Cloud Platform</title></head></html>", "https://acme.de", "Acme GmbH")).toBe(true);
    expect(
      domainBelongsToCompany(
        '<html><head><meta property="og:site_name" content="Müller & Söhne"></head></html>',
        "https://muellersoehne.de",
        "Müller & Söhne AG",
      ),
    ).toBe(true);
    expect(
      domainBelongsToCompany(
        '<html><head><script type="application/ld+json">{"@type":"Organization","name":"Ledgerly Inc."}</script></head></html>',
        "https://ledgerly.io",
        "Ledgerly",
      ),
    ).toBe(true);
  });

  it("rejects unrelated websites, substring coincidences, and parked/for-sale domains", () => {
    expect(domainBelongsToCompany("<html><head><title>Bäckerei Sonnenschein</title></head></html>", "https://acme.de", "Acme GmbH")).toBe(false);
    expect(domainBelongsToCompany("<html><head><title>Domain for sale</title></head></html>", "https://acme.io", "Acme GmbH")).toBe(false);
    expect(domainBelongsToCompany("<html><head><title>acme.io is for sale | HugeDomains</title></head></html>", "https://acme.io", "Acme GmbH")).toBe(false);
    expect(domainBelongsToCompany("<html><head><title>acme.io is for sale</title></head></html>", "https://acme.io", "Acme GmbH")).toBe(false);
    expect(domainBelongsToCompany("<html><head><title>acme.de — for sale</title></head></html>", "https://acme.de", "Acme GmbH")).toBe(false);
    expect(domainBelongsToCompany("<html><head><title>Acme — This website is for sale</title></head></html>", "https://acme.de", "Acme GmbH")).toBe(false);
    expect(domainBelongsToCompany("<html><head><title>acme.de may be for sale</title></head></html>", "https://acme.de", "Acme GmbH")).toBe(false);
    expect(domainBelongsToCompany("<html><head><title>Acme Domain Parking</title></head></html>", "https://acme.de", "Acme GmbH")).toBe(false);
    expect(domainBelongsToCompany("<html><head><title>Buy acme.de on Sedo</title></head></html>", "https://acme.de", "Acme GmbH")).toBe(false);
    expect(domainBelongsToCompany("<html><head><title>Global Cloud Solutions</title></head></html>", "https://ion.io", "Ion")).toBe(false);
    expect(domainBelongsToCompany("<html><head><title>Start Here</title></head></html>", "https://art.io", "Art")).toBe(false);
    expect(domainBelongsToCompany("<html><head><title>Mac Media Studio</title></head></html>", "https://acme.de", "Acme")).toBe(false);
    expect(domainBelongsToCompany("<html><head><title>Acme</title></head></html>", "https://acme.de", "")).toBe(false);
  });

  it("does not falsely reject legitimate company titles containing sales or real estate terms", () => {
    expect(domainBelongsToCompany("<html><head><title>Acme — Software for Sales Teams</title></head></html>", "https://acme.io", "Acme")).toBe(true);
    expect(domainBelongsToCompany("<html><head><title>Acme Real Estate</title></head></html>", "https://acme.com", "Acme")).toBe(true);
  });
});
