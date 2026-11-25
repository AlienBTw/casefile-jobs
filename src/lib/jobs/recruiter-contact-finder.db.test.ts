import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dnsMock = vi.hoisted(() => ({ resolveMx: vi.fn() }));
vi.mock("node:dns/promises", () => ({ resolveMx: dnsMock.resolveMx }));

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
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => prisma().$disconnect());

describe("recruiterContactFinderJob", () => {
  it("extracts contacts, verifies MX, generates pattern guesses, queries BYOK providers, and saves idempotently", async () => {
    dnsMock.resolveMx.mockImplementation(async (domain: string) =>
      domain === "acme.de" ? [{ priority: 10, exchange: "mx.acme.de" }] : [],
    );
    await prisma().setting.create({
      data: { key: "hunterKeyEnc", value: encryptSecret(HUNTER_KEY, "hunter-key-1") },
    });
    stubFetch(() =>
      json({
        data: {
          organization: "Acme GmbH",
          emails: [
            { value: "clara.weber@acme.de", first_name: "Clara", last_name: "Weber", position: "Talent Lead", source_type: "found" },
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
    expect(result.contacts.find((c) => c.email === "jane.doe@acme.de")).toMatchObject({
      name: "Jane Doe",
      source: "text",
      confidence: "found",
    });
    expect(result.contacts.find((c) => c.email === "clara.weber@acme.de")).toMatchObject({
      name: "Clara Weber",
      role: "Talent Lead",
      source: "hunter",
      confidence: "found",
    });
    expect(result.contacts.some((c) => c.source === "pattern" && c.confidence === "guess")).toBe(true);

    const saved = await prisma().recruiterContact.findMany({ where: { company: "Acme GmbH" } });
    expect(saved.length).toBe(result.contacts.length);
  });

  it("skips pattern guesses and BYOK when no MX record is verified", async () => {
    dnsMock.resolveMx.mockRejectedValue(new Error("ENOTFOUND"));
    const requests = stubFetch(() => json({}));

    const result = await recruiterContactFinderJob.run(
      { posting: "Contact Bob Smith at bob@unknown.example", company: "Unknown Co" },
      context(),
    );

    expect(result.domain).toBeNull();
    expect(requests).toHaveLength(0);
    expect(result.contacts).toEqual([
      { name: "Bob Smith", role: "", email: "bob@unknown.example", source: "text", confidence: "found", domain: "unknown.example" },
    ]);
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
});
