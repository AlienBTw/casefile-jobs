import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createAiBatch, getBatchView, prepareRetryFailedItems } from "@/lib/ai/batch/runner";
import { MockProvider } from "@/lib/ai/providers/mock";
import { DB_RETRY_DELAYS, forgetAllAnswers } from "@/lib/db-retry";
import type { FoundPosting } from "@/lib/job-search/search";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";
import { factorsAnswer } from "@/test/scoring";

import { batchScoreJob } from "./batch-score";
import { readPostingJob } from "./read-posting";
import { defineJob, getJob, retryJob, startJob } from "./runner";
import { scorePostingJob } from "./score-posting";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_DATA_DIR: "", DOSSIER_SECRET: "a".repeat(32) } }));
vi.mock("@/lib/ai/config", () => ({
  isAiConfigured: async () => true,
  loadAiConfig: async () => ({ provider: "ANTHROPIC", baseUrl: "https://api.anthropic.com", model: "m", apiKey: "k", apiKeyProblem: null, timeoutMs: 1_000 }),
}));
vi.mock("@/lib/ai/task-options", () => ({ loadTaskOptions: async () => ({ creativity: "BALANCED", strict: true, language: null }) }));
vi.mock("@/lib/profile-data", async () => {
  const { demoProfile } = await import("@/lib/demo-profile");
  return { loadProfile: async () => demoProfile() };
});

const ai = vi.hoisted(() => ({ calls: [] as string[], scores: 0, submitted: 0 }));
vi.mock("@/lib/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai")>()),
  getAiProvider: async () =>
    new MockProvider({
      reply: (call) => {
        ai.calls.push(call.json?.name ?? "");
        if (call.json?.name === "extracted_posting") {
          return { title: null, company: "Ledgerly", role: "Designer", location: null, mode: null, salary: null, deadline: null, requirements: [], asksForReferences: false, language: "English" };
        }
        return factorsAnswer(call, "mid");
      },
    }),
}));
vi.mock("@/lib/scoring", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/scoring")>()),
  loadPostingScorer: async () => async () => {
    ai.scores++;
    return { data: { score: 85, reasons: ["Good match"], redFlags: [] }, scoredWith: "TEST" };
  },
}));
vi.mock("@/lib/ai/batch/cloud-anthropic", () => ({
  submitAnthropicBatch: async () => ({ externalBatchId: `msgbatch_${++ai.submitted}` }),
  pollAnthropicBatch: async () => ({ state: "ended" }),
  fetchAnthropicBatchResults: async () => [{ customId: "score-0", ok: true, text: "{}", tokens: { input: 1, output: 1 }, model: "m" }],
  cancelAnthropicBatch: async () => {},
}));
vi.mock("@/lib/ai/tasks/score-posting", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/tasks/score-posting")>()),
  factorsFrom: () => ({ requirements: [], work: { level: 3, reason: "" }, extra: { level: 1, reason: "" }, education: { level: 2, reason: "" }, seniority: { fit: "fits", reason: "" }, location: { fit: "fits", reason: "" }, thin: false }),
}));
// Any answer passes: what's tested is what happens to it afterwards.
vi.mock("@/lib/ai/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/provider")>()),
  validateJson: (text: string) => ({ ok: true, data: JSON.parse(text) }),
}));

const prisma = () => db.client!;
const posting: FoundPosting = {
  source: "JSEARCH",
  externalId: "paid-1",
  title: "Senior Engineer",
  company: "Acme Corp",
  place: "Berlin",
  remote: true,
  salary: "",
  postedAt: null,
  url: "https://jobs.example/paid-1",
  via: "",
  description: "Build reliable systems.",
  complete: true,
};
const context = { id: "job-paid", signal: new AbortController().signal, step: async () => {} };
const delays = [...DB_RETRY_DELAYS];

/** Fails the first `times` writes of scores, or all of them. */
function failScoreWrites(times = Infinity) {
  const table = prisma().postingScore;
  const upsert = table.upsert.bind(table);
  let failures = 0;
  return vi.spyOn(table, "upsert").mockImplementation(((args: Parameters<typeof upsert>[0]) => (failures++ < times ? Promise.reject(new Error("db down")) : upsert(args))) as unknown as typeof upsert);
}

const scoreBatch = (mode: "queue" | "cloud_batch") =>
  createAiBatch({ kind: "score", provider: mode === "queue" ? "LOCAL" : "ANTHROPIC", mode, concurrency: 1, profileId: TEST_PROFILE_ID, items: [{ itemKey: "a", input: { posting, profileId: TEST_PROFILE_ID } }] });

beforeEach(async () => {
  await resetDatabase(prisma());
  forgetAllAnswers();
  Object.assign(ai, { calls: [], scores: 0, submitted: 0 });
  DB_RETRY_DELAYS.splice(0, delays.length, 0, 0, 0);
});
afterEach(() => {
  vi.restoreAllMocks();
  DB_RETRY_DELAYS.splice(0, delays.length, ...delays);
});
afterAll(() => prisma().$disconnect());

describe("a paid AI answer whose save fails", () => {
  it.each(["queue", "cloud_batch"] as const)("is saved on a further try (%s)", async (mode) => {
    const batchId = await scoreBatch(mode);
    failScoreWrites(1);

    await expect(batchScoreJob.run({ batchId }, context)).resolves.toMatchObject({ status: "DONE", succeeded: 1 });

    expect(mode === "queue" ? ai.scores : ai.submitted).toBe(1);
    expect(await prisma().postingScore.count()).toBe(1);
  });

  it.each(["queue", "cloud_batch"] as const)("is saved by a retry of the batch item, with no second call (%s)", async (mode) => {
    const batchId = await scoreBatch(mode);
    const failing = failScoreWrites();

    await expect(batchScoreJob.run({ batchId }, context)).resolves.toMatchObject({ status: "FAILED", failed: 1 });
    failing.mockRestore();
    expect(await prepareRetryFailedItems(batchId)).toBe(1);
    await expect(batchScoreJob.run({ batchId }, context)).resolves.toMatchObject({ status: "DONE", succeeded: 1 });

    expect(mode === "queue" ? ai.scores : ai.submitted).toBe(1);
    expect(await prisma().postingScore.count()).toBe(1);
    expect((await getBatchView(batchId))?.items[0].result).toMatchObject({ profileId: TEST_PROFILE_ID });
  });

  it("is kept by Score in Positions for the next try", async () => {
    const failing = failScoreWrites();
    await expect(scorePostingJob.run({ posting }, context)).rejects.toThrow("db down");
    failing.mockRestore();

    await scorePostingJob.run({ posting }, context);

    expect(ai.scores).toBe(1);
    expect(await prisma().postingScore.count()).toBe(1);
  });

  it("is kept by reading a posting, both answers, for the next try", async () => {
    const input = { posting: "Design our tools.", scored: { source: "JSEARCH", externalId: "paid-1" } };
    const failing = failScoreWrites();
    await expect(readPostingJob.run(input, context)).rejects.toThrow("db down");
    failing.mockRestore();

    await readPostingJob.run(input, context);

    expect(ai.calls).toEqual(["extracted_posting"]);
    expect(ai.scores).toBe(1);
    expect(await prisma().postingScore.count()).toBe(1);
  });

  it.each([
    ["on a further try", 1],
    ["by Retry, without running the job again", DB_RETRY_DELAYS.length + 1],
  ])("saves a job's result %s", async (_, failures) => {
    const run = vi.fn(async () => ({ answer: "paid for" }));
    const job = defineJob({ type: "paid-answer-test", input: z.object({}), result: z.object({ answer: z.string() }), run });
    const table = prisma().job;
    const updateMany = table.updateMany.bind(table);
    let failed = 0;
    vi.spyOn(table, "updateMany").mockImplementation(((args: Parameters<typeof updateMany>[0]) =>
      args?.data.status === "DONE" && failed++ < failures ? Promise.reject(new Error("db down")) : updateMany(args)) as unknown as typeof updateMany);

    const id = await startJob(job, {});
    if (failures > 1) {
      await vi.waitFor(async () => expect((await getJob(id))?.status).toBe("FAILED"), 5_000);
      expect(await retryJob(id)).toBe(true);
    }

    await vi.waitFor(async () => expect(await getJob(id)).toMatchObject({ status: "DONE", result: { answer: "paid for" } }), 5_000);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
