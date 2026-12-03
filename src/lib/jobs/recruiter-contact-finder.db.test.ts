import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dnsMock = vi.hoisted(() => ({ resolveMx: vi.fn() }));
vi.mock("node:dns/promises", () => ({ resolveMx: dnsMock.resolveMx }));

const siteMock = vi.hoisted(() => ({
  getSitePage: vi.fn(),
  robotsAllowed: vi.fn(),
}));
vi.mock("@/lib/startups/http", () => ({ getSitePage: siteMock.getSitePage }));
vi.mock("@/lib/startups/robots", () => ({ robotsAllowed: siteMock.robotsAllowed }));

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "a".repeat(32) } }));
vi.mock("./runner", () => ({ defineJob: <T,>(definition: T) => definition }));

import { json, stubFetch } from "@/lib/ai/test-http";
import { encryptSecret, HUNTER_KEY } from "@/lib/secrets";
import { createTestClient, resetDatabase } from "@/test/db";

import { RECRUITER_STEPS } from "./application-steps";
import { recruiterContactFinderJob } from "./recruiter-contact-finder";

const prisma = () => db.client!;
const context = (steps: string[] = []) => ({
  id: "test-recruiter-job",
  step: async (name: string) => void steps.push(name),
  signal: new AbortController().signal,
});

beforeEach(async () => {
  await resetDatabase(prisma());
  dnsMock.resolveMx.mockReset();
  siteMock.getSitePage.mockReset();
  siteMock.robotsAllowed.mockReset();
  siteMock.robotsAllowed.mockResolvedValue(true);
  siteMock.getSitePage.mockResolvedValue({ ok: false, status: 404, error: "Not found" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => prisma().$disconnect());

describe("recruiterContactFinderJob", () => {
  it("finds published emails on the verified company website with sourceUrl, queries BYOK, and never saves pattern guesses as found", async () => {
    dnsMock.resolveMx.mockImplementation(async (domain: string) =>
      domain === "acme.de" ? [{ priority: 10, exchange: "mx.acme.de" }] : [],
    );
    siteMock.getSitePage.mockImplementation(async (url: string) => {
      if (url === "https://acme.de/") {
        return { ok: true, url, status: 200, html: "<html><head><title>Acme GmbH</title></head></html>" };
      }
      if (url === "https://acme.de/contact") {
        return {
          ok: true,
          url,
          status: 200,
          html: '<html><body><a href="mailto:careers@acme.de">Careers</a></body></html>',
        };
      }
      return { ok: false, status: 404, error: "Not found" };
    });
    await prisma().setting.create({
      data: { key: "hunterKeyEnc", value: encryptSecret(HUNTER_KEY, "hunter-key-1") },
    });
    stubFetch(() =>
      json({
        data: {
          organization: "Acme GmbH",
          emails: [
            { value: "clara.weber@acme.de", first_name: "Clara", last_name: "Weber", position: "Talent Lead", source_type: "found" },
            { value: "guessed.person@acme.de", first_name: "Guessed", last_name: "Person", position: "HR", source_type: "generated" },
          ],
        },
      }),
    );

    const steps: string[] = [];
    const result = await recruiterContactFinderJob.run(
      {
        posting: "Reach out to Jane Doe at jane.doe@acme.de for this role.",
        company: "Acme GmbH",
        postingUrl: "https://acme.de/careers/123",
      },
      context(steps),
    );

    expect(steps).toEqual([...RECRUITER_STEPS]);
    expect(result.domain).toBe("acme.de");
    expect(result.mxStatus).toBe("valid");

    expect(result.contacts.find((c) => c.email === "jane.doe@acme.de")).toMatchObject({
      name: "Jane Doe",
      source: "text",
      sourceUrl: "https://acme.de/careers/123",
      confidence: "found",
    });
    expect(result.contacts.find((c) => c.email === "careers@acme.de")).toMatchObject({
      source: "site",
      sourceUrl: "https://acme.de/contact",
      confidence: "found",
      mxStatus: "valid",
    });
    expect(result.contacts.find((c) => c.email === "clara.weber@acme.de")).toMatchObject({
      name: "Clara Weber",
      role: "Talent Lead",
      source: "hunter",
      sourceUrl: "https://hunter.io",
      confidence: "found",
    });

    expect(result.contacts.some((c) => c.confidence === "guess" || c.source === "pattern")).toBe(false);
    expect(result.guesses.some((g) => g.source === "pattern" && g.confidence === "guess")).toBe(true);
    expect(result.guesses.some((g) => g.email === "guessed.person@acme.de" && g.confidence === "guess")).toBe(true);

    const saved = await prisma().recruiterContact.findMany({ where: { company: "Acme GmbH" } });
    expect(saved).toHaveLength(result.contacts.length);
    expect(saved.every((row) => row.confidence === "found" && row.source !== "pattern")).toBe(true);
    expect(saved.find((row) => row.email === "careers@acme.de")?.sourceUrl).toBe("https://acme.de/contact");
  });

  it("does not trust a slug+MX domain when the website does not belong to the company", async () => {
    dnsMock.resolveMx.mockResolvedValue([{ priority: 10, exchange: "mx.unrelated.de" }]);
    siteMock.getSitePage.mockResolvedValue({
      ok: true,
      url: "https://acme.de/",
      status: 200,
      html: "<html><head><title>Unrelated Bakery</title></head><body>info@acme.de</body></html>",
    });
    const requests = stubFetch(() => json({}));

    const result = await recruiterContactFinderJob.run(
      { posting: "Senior Engineer at Acme GmbH", company: "Acme GmbH" },
      context(),
    );

    expect(result.domain).toBeNull();
    expect(result.contacts).toEqual([]);
    expect(result.guesses).toEqual([]);
    expect(requests).toHaveLength(0);
    expect(await prisma().recruiterContact.count()).toBe(0);
  });

  it("surfaces BYOK API errors without leaking keys", async () => {
    dnsMock.resolveMx.mockResolvedValue([{ priority: 10, exchange: "mx.acme.de" }]);
    await prisma().setting.create({
      data: { key: "hunterKeyEnc", value: encryptSecret(HUNTER_KEY, "super-secret-hunter-key") },
    });
    stubFetch(() => json({ error: "unauthorized" }, { status: 401 }));

    await expect(
      recruiterContactFinderJob.run(
        { posting: "Senior Engineer at Acme", company: "Acme", domain: "acme.de" },
        context(),
      ),
    ).rejects.toThrow("Hunter API error (401)");
  });

  it("ignores non-http(s) postingUrl for sourceUrl, skips Adzuna board host, and resolves careers subdomains to apex", async () => {
    dnsMock.resolveMx.mockResolvedValue([{ priority: 10, exchange: "mx.ledgerly.com" }]);
    siteMock.getSitePage.mockImplementation(async (url: string) => {
      if (url === "https://ledgerly.com/contact") {
        return { ok: true, url, status: 200, html: '<a href="mailto:talent@ledgerly.com">Talent</a>' };
      }
      return { ok: false, status: 404, error: "Not found" };
    });

    const careerResult = await recruiterContactFinderJob.run(
      {
        posting: "Reach Jane Doe at jane@ledgerly.com",
        company: "Ledgerly",
        postingUrl: "https://jobs.ledgerly.com/senior-designer",
      },
      context(),
    );
    expect(careerResult.domain).toBe("ledgerly.com");
    expect(careerResult.contacts.find((c) => c.email === "talent@ledgerly.com")?.sourceUrl).toBe("https://ledgerly.com/contact");

    const jsUrlResult = await recruiterContactFinderJob.run(
      {
        posting: "Reach Bob at bob@other.de",
        company: "AdzunaListed Co",
        postingUrl: "javascript:alert(1)",
      },
      context(),
    );
    expect(jsUrlResult.contacts.find((c) => c.email === "bob@other.de")?.sourceUrl).toBe("");

    const adzunaResult = await recruiterContactFinderJob.run(
      {
        posting: "Senior Engineer at Unknown Startup",
        company: "Unknown Startup",
        postingUrl: "https://www.adzuna.de/details/999",
      },
      context(),
    );
    expect(adzunaResult.domain).toBeNull();
  });

  it("falls through from an all-404 apex posting-url domain to a careers subdomain and persists found contacts", async () => {
    dnsMock.resolveMx.mockResolvedValue([{ priority: 10, exchange: "mx.acme.de" }]);
    siteMock.getSitePage.mockImplementation(async (url: string) => {
      if (url === "https://jobs.acme.de/") {
        return {
          ok: true,
          url,
          status: 200,
          html: '<html><head><title>Acme Careers</title></head><body><a href="mailto:talent@acme.de">Talent</a></body></html>',
        };
      }
      return { ok: false, status: 404, error: "Not found" };
    });

    const result = await recruiterContactFinderJob.run(
      {
        posting: "Senior Engineer at Acme GmbH",
        company: "Acme GmbH",
        postingUrl: "https://jobs.acme.de/role",
      },
      context(),
    );

    expect(result.domain).toBe("jobs.acme.de");
    expect(result.contacts.find((c) => c.email === "talent@acme.de")).toMatchObject({
      source: "site",
      sourceUrl: "https://jobs.acme.de/",
      confidence: "found",
    });
    const saved = await prisma().recruiterContact.findMany({ where: { company: "Acme GmbH" } });
    expect(saved.some((row) => row.email === "talent@acme.de")).toBe(true);
  });
});
