import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { sweepFinishedJobs } from "@/lib/jobs/retention";
import { batchTailorJob } from "@/lib/jobs/batch-tailor";
import { batchScoreJob } from "@/lib/jobs/batch-score";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";
import type { FoundPosting } from "@/lib/job-search/search";

import {
  createAiBatch,
  executeQueueBatch,
  failActiveBatch,
  getBatchView,
  getLatestVisibleBatch,
  markBatchCancelled,
  prepareRetryFailedItems,
  recoverInterruptedBatches,
} from "./runner";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_DATA_DIR: "", DOSSIER_SECRET: "a".repeat(32) } }));

const scorerMock = vi.hoisted(() => ({
  failSetup: false,
}));
vi.mock("@/lib/scoring", () => ({
  loadPostingScorer: async () => {
    if (scorerMock.failSetup) throw new Error("Scorer config broken");
    return async () => ({
      data: { score: 85, reasons: ["Good match"], redFlags: [] },
      scoredWith: "TEST",
    });
  },
  loadScoringProfile: async () => ({
    name: "Test",
    levels: [],
    roles: [],
    skills: [],
    locations: [],
    languages: [],
    note: "",
  }),
}));

const prisma = () => db.client!;

const samplePosting: FoundPosting = {
  source: "JSEARCH",
  externalId: "batch-job-1",
  title: "Senior Engineer",
  company: "Acme Corp",
  place: "Berlin",
  remote: true,
  salary: "",
  postedAt: null,
  url: "https://jobs.example/batch-1",
  via: "Indeed",
  description: "Build reliable systems.",
  complete: true,
};

beforeEach(async () => {
  scorerMock.failSetup = false;
  await resetDatabase(prisma());
});

afterAll(() => prisma().$disconnect());

describe("AiBatch DB integration", () => {
  it("persists queue execution, partial failures, atomic retry guard, and getLatestVisibleBatch", async () => {
    const batchId = await createAiBatch({
      kind: "score",
      provider: "LOCAL",
      mode: "queue",
      concurrency: 1,
      profileId: TEST_PROFILE_ID,
      items: [
        { itemKey: "k1", input: { posting: samplePosting, profileId: TEST_PROFILE_ID } },
        { itemKey: "k2", input: { posting: { ...samplePosting, externalId: "batch-job-2" }, profileId: TEST_PROFILE_ID } },
        { itemKey: "k1", input: { posting: samplePosting, profileId: TEST_PROFILE_ID } }, // duplicate skipped
      ],
    });

    const created = await getBatchView(batchId);
    expect(created?.total).toBe(2);
    expect(await getLatestVisibleBatch()).toMatchObject({ id: batchId, status: "QUEUED" });

    // Refuses retry while batch is active.
    expect(await prepareRetryFailedItems(batchId)).toBe(0);

    await executeQueueBatch({
      batchId,
      concurrency: 1,
      signal: new AbortController().signal,
      items: created!.items.map((item) => ({ id: item.id, itemKey: item.itemKey, data: item.itemKey })),
      processItem: async (item) => {
        if (item.itemKey === "k2") throw new Error("Hard failure");
        return { score: 90 };
      },
    });

    const partial = await getBatchView(batchId);
    expect(partial?.status).toBe("PARTIAL");
    expect(partial?.succeeded).toBe(1);
    expect(partial?.failed).toBe(1);

    // Retry resets only the failed item and preserves k1.
    expect(await prepareRetryFailedItems(batchId)).toBe(1);
    const retried = await getBatchView(batchId);
    expect(retried?.status).toBe("QUEUED");
    expect(retried?.items.find((i) => i.itemKey === "k1")?.status).toBe("SUCCEEDED");
    expect(retried?.items.find((i) => i.itemKey === "k2")?.status).toBe("PENDING");
  });

  it("keeps a saved item succeeded and counted once when a progress update fails", async () => {
    const batchId = await createAiBatch({ kind: "score", provider: "LOCAL", mode: "queue", concurrency: 1, items: [{ itemKey: "p1", input: { posting: samplePosting } }] });
    const view = await getBatchView(batchId);
    const processItem = vi.fn(async () => ({ ok: true }));
    const step = vi.fn(async () => {
      throw new Error("progress write failed");
    });

    await executeQueueBatch({
      batchId,
      concurrency: 1,
      signal: new AbortController().signal,
      step,
      items: view!.items.map((i) => ({ id: i.id, itemKey: i.itemKey, data: i.itemKey })),
      processItem,
    });

    expect(processItem).toHaveBeenCalledTimes(1);
    expect(step).toHaveBeenCalledTimes(1);
    expect(await getBatchView(batchId)).toMatchObject({ status: "DONE", succeeded: 1, failed: 0 });
  });

  it("does not overwrite terminal DONE batch on late cancel and handles failActiveBatch", async () => {
    const doneId = await createAiBatch({
      kind: "score",
      provider: "OPENAI",
      mode: "queue",
      concurrency: 1,
      items: [{ itemKey: "d1", input: { posting: samplePosting } }],
    });
    const view = await getBatchView(doneId);
    await executeQueueBatch({
      batchId: doneId,
      concurrency: 1,
      signal: new AbortController().signal,
      items: view!.items.map((i) => ({ id: i.id, itemKey: i.itemKey, data: i.itemKey })),
      processItem: async () => ({ ok: true }),
    });
    await markBatchCancelled(doneId);
    expect((await getBatchView(doneId))?.status).toBe("DONE");

    const failId = await createAiBatch({
      kind: "score",
      provider: "OPENAI",
      mode: "cloud_batch",
      concurrency: 1,
      items: [{ itemKey: "f1", input: { posting: samplePosting } }],
    });
    await failActiveBatch(failId, new Error("Auth failed"));
    const failed = await getBatchView(failId);
    expect(failed?.status).toBe("FAILED");
    expect(failed?.items[0].status).toBe("FAILED");
  });

  it("recovers interrupted queue and pre-submit cloud batches while returning submitted cloud batches", async () => {
    const queueId = await createAiBatch({
      kind: "score",
      provider: "LOCAL",
      mode: "queue",
      concurrency: 1,
      items: [{ itemKey: "q1", input: { posting: samplePosting } }],
    });
    const preSubmitCloudId = await createAiBatch({
      kind: "score",
      provider: "ANTHROPIC",
      mode: "cloud_batch",
      concurrency: 1,
      items: [{ itemKey: "c0", input: { posting: samplePosting } }],
    });
    const submittedCloudId = await createAiBatch({
      kind: "score",
      provider: "ANTHROPIC",
      mode: "cloud_batch",
      concurrency: 1,
      items: [{ itemKey: "c1", input: { posting: samplePosting } }],
    });
    await prisma().aiBatch.update({
      where: { id: submittedCloudId },
      data: { status: "SUBMITTED", externalBatchId: "msgbatch_resume_1" },
    });

    const inflight = await recoverInterruptedBatches();
    expect(inflight).toEqual([{ id: submittedCloudId, kind: "score" }]);
    expect((await getBatchView(queueId))?.status).toBe("FAILED");
    expect((await getBatchView(preSubmitCloudId))?.status).toBe("FAILED");
  });

  it("scores a pending posting in queue mode and stores the score", async () => {
    const batchId = await createAiBatch({
      kind: "score",
      provider: "LOCAL",
      mode: "queue",
      concurrency: 1,
      profileId: TEST_PROFILE_ID,
      items: [{ itemKey: "score-1", input: { posting: samplePosting, profileId: TEST_PROFILE_ID } }],
    });

    const result = await batchScoreJob.run({ batchId }, { id: "job-score-1", signal: new AbortController().signal, step: async () => {} });

    expect(result).toMatchObject({ batchId, status: "DONE", succeeded: 1, failed: 0, total: 1 });
    expect(await prisma().postingScore.findMany()).toEqual([
      expect.objectContaining({
        source: "JSEARCH",
        externalId: "batch-job-1",
        profileId: TEST_PROFILE_ID,
        score: 85,
        scoredWith: "TEST",
        reasons: ["Good match"],
        redFlags: [],
      }),
    ]);
  });

  it("marks batchScoreJob FAILED when setup throws", async () => {
    scorerMock.failSetup = true;
    const batchId = await createAiBatch({
      kind: "score",
      provider: "LOCAL",
      mode: "queue",
      concurrency: 1,
      profileId: TEST_PROFILE_ID,
      items: [{ itemKey: "s1", input: { posting: samplePosting, profileId: TEST_PROFILE_ID } }],
    });

    await expect(
      batchScoreJob.run({ batchId }, { id: "job-1", signal: new AbortController().signal, step: async () => {} }),
    ).rejects.toThrow("Scorer config broken");

    const failed = await getBatchView(batchId);
    expect(failed?.status).toBe("FAILED");
    expect(failed?.items[0].status).toBe("FAILED");
  });

  it("reuses existing Posting.applicationId idempotently in batchTailorJob", async () => {
    const app = await prisma().application.create({
      data: {
        title: "Existing App",
        company: "Acme Corp",
        role: "Senior Engineer",
        profileId: TEST_PROFILE_ID,
      },
    });
    await prisma().posting.create({
      data: {
        source: samplePosting.source,
        externalId: samplePosting.externalId,
        title: samplePosting.title,
        company: samplePosting.company,
        place: samplePosting.place,
        url: samplePosting.url,
        description: samplePosting.description,
        complete: true,
        applicationId: app.id,
      },
    });

    const batchId = await createAiBatch({
      kind: "tailor",
      provider: "LOCAL",
      mode: "queue",
      concurrency: 1,
      profileId: TEST_PROFILE_ID,
      items: [{ itemKey: "t1", input: { posting: samplePosting, profileId: TEST_PROFILE_ID, write: "resume" } }],
    });

    const result = await batchTailorJob.run(
      { batchId },
      { id: "job-tailor-1", signal: new AbortController().signal, step: async () => {} },
    );
    expect(result.status).toBe("DONE");
    expect(result.succeeded).toBe(1);
    expect(await prisma().application.count()).toBe(1);
    const view = await getBatchView(batchId);
    expect(view?.items[0].result).toMatchObject({ applicationId: app.id, reused: true });
  });

  it("fails a tailor item whose chosen profile was deleted, without drafting from another", async () => {
    const batchId = await createAiBatch({
      kind: "tailor",
      provider: "LOCAL",
      mode: "queue",
      concurrency: 1,
      profileId: "deleted-profile",
      items: [{ itemKey: "t1", input: { posting: samplePosting, profileId: "deleted-profile", write: "resume" } }],
    });

    const result = await batchTailorJob.run(
      { batchId },
      { id: "job-tailor-gone", signal: new AbortController().signal, step: async () => {} },
    );

    expect(result).toMatchObject({ status: "FAILED", succeeded: 0, failed: 1 });
    expect(await prisma().application.count()).toBe(0);
    const view = await getBatchView(batchId);
    expect(view?.items[0].error).toBe("That profile was deleted, so this draft was not written.");
  });

  it("sweeps old finished AiBatch rows in sweepFinishedJobs", async () => {
    const now = new Date("2026-12-02T12:00:00Z");
    const oldDate = new Date(now.getTime() - 30 * 60 * 60 * 1000);
    const oldId = await createAiBatch({
      kind: "score",
      provider: "LOCAL",
      mode: "queue",
      concurrency: 1,
      items: [{ itemKey: "old-1", input: { posting: samplePosting } }],
    });
    await prisma().aiBatch.update({
      where: { id: oldId },
      data: { status: "DONE", finishedAt: oldDate },
    });

    const activeId = await createAiBatch({
      kind: "score",
      provider: "LOCAL",
      mode: "queue",
      concurrency: 1,
      items: [{ itemKey: "act-1", input: { posting: samplePosting } }],
    });

    await sweepFinishedJobs(now, 24);
    expect(await getBatchView(oldId)).toBeNull();
    expect(await getBatchView(activeId)).not.toBeNull();
  });
});
