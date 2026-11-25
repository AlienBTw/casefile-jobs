import { beforeEach, describe, expect, it, vi } from "vitest";

const dnsMock = vi.hoisted(() => ({ resolveMx: vi.fn() }));
vi.mock("node:dns/promises", () => ({ resolveMx: dnsMock.resolveMx }));

import { inferCompanyDomainCandidates, mxRecordsOf } from "./domain";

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
