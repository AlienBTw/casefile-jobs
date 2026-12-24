import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { buildExport } from "@/lib/data-export";
import { importExport, parseExport } from "@/lib/data-import";
import { createTestClient, resetDatabase } from "@/test/db";

import {
  countRecruiterContacts,
  deleteAllRecruiterContacts,
  deleteRecruiterContacts,
  loadSavedRecruiterContacts,
  saveRecruiterContacts,
} from "./contacts-data";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});

vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "a".repeat(32) } }));

const prisma = () => db.client!;

beforeEach(async () => {
  await resetDatabase(prisma());
});

afterAll(() => prisma().$disconnect());

describe("contacts-data", () => {
  it("saves contacts idempotently by (company, email) and upgrades guess to found", async () => {
    await saveRecruiterContacts([
      { company: "Acme GmbH", name: "", email: "Jane.Doe@acme.de", source: "pattern", confidence: "guess", domain: "acme.de" },
    ]);
    await saveRecruiterContacts([
      {
        company: "Acme GmbH",
        name: "Jane Doe",
        role: "Recruiter",
        email: "jane.doe@acme.de",
        source: "hunter",
        sourceUrl: "https://acme.de/team",
        confidence: "found",
        domain: "acme.de",
        mxStatus: "valid",
      },
    ]);

    const saved = await loadSavedRecruiterContacts("Acme GmbH");
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      company: "Acme GmbH",
      name: "Jane Doe",
      role: "Recruiter",
      email: "jane.doe@acme.de",
      source: "hunter",
      sourceUrl: "https://acme.de/team",
      confidence: "found",
      domain: "acme.de",
      mxStatus: "valid",
    });
    expect(await countRecruiterContacts()).toBe(1);
  });

  it("replaces the Hunter homepage an older lookup stored with the real source page", async () => {
    const contact = { company: "Acme", name: "", email: "a@acme.de", source: "hunter", confidence: "found" as const, domain: "acme.de" };
    await saveRecruiterContacts([{ ...contact, sourceUrl: "https://hunter.io" }]);
    await saveRecruiterContacts([{ ...contact, sourceUrl: "https://acme.de/team" }]);
    expect((await loadSavedRecruiterContacts("Acme"))[0]?.sourceUrl).toBe("https://acme.de/team");
  });

  const oldHunterRow = {
    company: "Acme",
    name: "",
    email: "old@acme.de",
    source: "hunter",
    sourceUrl: "https://hunter.io",
    confidence: "found",
    domain: "acme.de",
  };

  it("doesn't show an older Hunter row as found, before or after an export and import, and leaves it as saved", async () => {
    await prisma().recruiterContact.create({ data: oldHunterRow });
    const unverified = { confidence: "guess", unverifiedReason: expect.stringContaining("without checking") };

    expect((await loadSavedRecruiterContacts("Acme"))[0]).toMatchObject(unverified);
    expect(await prisma().recruiterContact.findFirstOrThrow()).toMatchObject(oldHunterRow);

    const file = parseExport(JSON.stringify(await buildExport(prisma(), { now: new Date() })));
    if (!file.ok) throw new Error(file.error);
    await importExport(prisma(), file.data);
    expect((await loadSavedRecruiterContacts("Acme"))[0]).toMatchObject(unverified);
  });

  it("trusts an older Hunter row again once a lookup finds it, even with no source page", async () => {
    await prisma().recruiterContact.create({ data: oldHunterRow });
    await saveRecruiterContacts([{ ...oldHunterRow, sourceUrl: "", confidence: "found" }]);

    const [saved] = await loadSavedRecruiterContacts("Acme");
    expect(saved).toMatchObject({ confidence: "found", sourceUrl: "" });
    expect(saved?.unverifiedReason).toBeUndefined();
  });

  it("keeps an older Hunter row unverified when it is only reported as a guess", async () => {
    await prisma().recruiterContact.create({ data: oldHunterRow });
    await saveRecruiterContacts([{ ...oldHunterRow, sourceUrl: "https://acme.de/team", confidence: "guess" }]);

    expect((await loadSavedRecruiterContacts("Acme"))[0]?.confidence).toBe("guess");
  });

  it("never returns legacy source='pattern' rows as found even if stored with confidence='found'", async () => {
    await prisma().recruiterContact.create({
      data: {
        company: "Legacy Co",
        email: "guess@legacy.de",
        source: "pattern",
        confidence: "found",
        domain: "legacy.de",
      },
    });
    await saveRecruiterContacts([
      {
        company: "Legacy Co",
        name: "Pattern Attempt",
        email: "other@legacy.de",
        source: "pattern",
        confidence: "found",
        domain: "legacy.de",
      },
    ]);

    const loaded = await loadSavedRecruiterContacts("Legacy Co");
    expect(loaded).toHaveLength(2);
    expect(loaded.every((c) => c.confidence === "guess")).toBe(true);
  });

  it("deletes individual contacts and forgets all contacts", async () => {
    await saveRecruiterContacts([
      { company: "Acme", name: "A", email: "a@acme.de", source: "text", confidence: "found", domain: "acme.de" },
      { company: "Acme", name: "B", email: "b@acme.de", source: "pattern", confidence: "guess", domain: "acme.de" },
      { company: "Beta", name: "C", email: "c@beta.de", source: "apollo", confidence: "found", domain: "beta.de" },
    ]);

    const acme = await loadSavedRecruiterContacts("Acme");
    expect(acme).toHaveLength(2);

    const removedOne = await deleteRecruiterContacts([acme[0].id]);
    expect(removedOne).toBe(1);
    expect(await countRecruiterContacts()).toBe(2);

    const removedAll = await deleteAllRecruiterContacts();
    expect(removedAll).toBe(2);
    expect(await countRecruiterContacts()).toBe(0);
  });
});
