import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createAiBatch, getBatchView } from "@/lib/ai/batch/runner";
import { createBatchApplication } from "@/lib/application-create";
import type { Extracted, Match } from "@/lib/application-data";
import type { WriteDocumentsResult } from "@/lib/jobs/write-documents";
import type { FoundPosting } from "@/lib/job-search/search";
import { storePosting } from "@/lib/postings";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { batchTailorJob } from "./batch-tailor";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_DATA_DIR: "", DOSSIER_SECRET: "a".repeat(32) } }));

const jobs = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock("./read-posting", () => ({ readPostingJob: { run: jobs.read } }));
vi.mock("./write-documents", () => ({ writeDocumentsJob: { run: jobs.write } }));

const prisma = () => db.client!;

const posting: FoundPosting = {
  source: "JSEARCH",
  externalId: "tailor-1",
  title: "Senior Engineer",
  company: "Acme Corp",
  place: "Berlin",
  remote: true,
  salary: "",
  postedAt: null,
  url: "https://jobs.example/tailor-1",
  via: "Indeed",
  description: "Build reliable systems.",
  complete: true,
};

const extracted: Extracted = { title: null, company: null, role: null, location: null, mode: null, salary: null, deadline: null, requirements: [], asksForReferences: false, language: "English" };
const match: Match = { items: [] };
const documents: WriteDocumentsResult = { resume: [], resumeWith: "TEST", letter: [], letterWith: "" };
const reading = { posting: posting.description, extracted, extractedWith: "TEST", match, matchedWith: "TEST" };

const details = { title: "Senior Engineer", company: "Acme Corp", role: "Senior Engineer", location: "", mode: "", salary: "", deadline: "" };

const batchApplication = (postingId: string) =>
  createBatchApplication({
    reading,
    documents,
    match,
    details,
    postingUrl: posting.url,
    tone: "FORMAL",
    note: "",
    claim: { kind: "batch", postingId },
    profileId: TEST_PROFILE_ID,
  });

beforeEach(async () => {
  await resetDatabase(prisma());
  vi.clearAllMocks();
  jobs.read.mockResolvedValue(reading);
  jobs.write.mockResolvedValue(documents);
});

afterAll(() => prisma().$disconnect());

describe("batch drafts and an application made meanwhile", () => {
  it("keeps the application the user started while the draft was being written", async () => {
    let byHand = "";
    jobs.write.mockImplementation(async () => {
      const app = await prisma().application.create({ data: { title: "By hand", company: "Acme Corp", role: "Senior Engineer", profileId: TEST_PROFILE_ID } });
      byHand = app.id;
      await prisma().posting.updateMany({ where: { externalId: posting.externalId }, data: { applicationId: app.id } });
      return documents;
    });
    const batchId = await createAiBatch({
      kind: "tailor",
      provider: "LOCAL",
      mode: "queue",
      concurrency: 1,
      profileId: TEST_PROFILE_ID,
      items: [{ itemKey: "t1", input: { posting, profileId: TEST_PROFILE_ID, write: "resume" } }],
    });

    const result = await batchTailorJob.run({ batchId }, { id: "job-tailor", signal: new AbortController().signal, step: async () => {} });

    expect(result).toMatchObject({ status: "DONE", succeeded: 1 });
    expect(await prisma().application.count()).toBe(1);
    expect((await getBatchView(batchId))?.items[0].result).toMatchObject({ applicationId: byHand, reused: true });
  });

  it("makes one application when two batch transactions race for a posting", async () => {
    // The documents get the profile's base theme, and a reset database has no theme rows.
    await prisma().theme.create({ data: { id: "editorial", name: "Editorial", headFont: "GARAMOND", bodyFont: "GARAMOND", accent: "#1d1c1a" } });
    const stored = await storePosting(posting);

    const made = await Promise.all([batchApplication(stored.id), batchApplication(stored.id)]);

    expect(made[0].id).toBe(made[1].id);
    expect(made.map((m) => m.isNew).sort()).toEqual([false, true]);
    expect(await prisma().application.count()).toBe(1);
  });
});
