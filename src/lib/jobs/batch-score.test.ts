import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AiConfig } from "@/lib/ai/config";
import { factorsFrom, SCORE_POSTING_VERSION } from "@/lib/ai/tasks/score-posting";
import { forgetAllAnswers } from "@/lib/db-retry";
import { demoProfile } from "@/lib/demo-profile";
import { fitFromAnswers } from "@/lib/fit";
import type { FoundPosting } from "@/lib/job-search/search";
import { DEFAULT_WORKPLACE } from "@/lib/profile-workplace";
import { postingLines } from "@/lib/scoring/posting-lines";

const mockPrisma = vi.hoisted(() => ({
  aiBatch: { findUniqueOrThrow: vi.fn() },
  aiBatchItem: { update: vi.fn() },
  posting: { findUnique: vi.fn() },
}));
const mockLoadAiConfig = vi.hoisted(() => vi.fn());
const mockCloud = vi.hoisted(() => vi.fn());
const mockQueue = vi.hoisted(() => vi.fn());
const mockFail = vi.hoisted(() => vi.fn());
const mockCancel = vi.hoisted(() => vi.fn());
const mockFullText = vi.hoisted(() => vi.fn());
const mockSaveScore = vi.hoisted(() => vi.fn());
const mockLoadScorer = vi.hoisted(() => vi.fn());
const mockLoadProfile = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/ai/config", () => ({ loadAiConfig: mockLoadAiConfig }));
vi.mock("@/lib/ai/batch/runner", () => ({
  executeCloudPromptBatch: mockCloud,
  executeQueueBatch: mockQueue,
  failActiveBatch: mockFail,
  markBatchCancelled: mockCancel,
  registerBatchController: () => () => {},
}));
vi.mock("@/lib/job-search/find", () => ({ fullText: mockFullText }));
vi.mock("@/lib/posting-scores", () => ({ saveScore: mockSaveScore }));
vi.mock("@/lib/scoring", () => ({
  loadPostingScorer: mockLoadScorer,
  loadScoringProfile: mockLoadProfile,
}));

import { batchScoreJob } from "./batch-score";

const description = "- 5+ years of product design\n- Dutch is a plus";
const posting: FoundPosting = {
  source: "JSEARCH",
  externalId: "posting-1",
  title: "Senior Product Designer",
  company: "Ledgerly",
  place: "Amsterdam",
  remote: false,
  salary: "",
  postedAt: null,
  url: "https://jobs.example/1",
  via: "",
  description,
  complete: true,
};

const answer = {
  requirements: [
    { line: 0, kind: "must" as const, covered: true, evidence: "Senior Product Designer at Northwind Logistics", skill: "" },
    { line: 1, kind: "nice" as const, covered: false, evidence: "", skill: "Dutch" },
  ],
  work: { level: 3, reason: "You've designed operational tools at Northwind Logistics." },
  extra: { level: 1, reason: "" },
  education: { level: 2, reason: "Your degree meets what it asks for." },
  seniority: { fit: "fits" as const, reason: "A senior role, as your levels say." },
  location: { fit: "fits" as const, reason: "" },
  thin: false,
};

const profile = { data: demoProfile(), levels: { from: "senior" as const, to: "lead" as const }, workplace: DEFAULT_WORKPLACE };

const anthropic: AiConfig = {
  provider: "ANTHROPIC",
  baseUrl: "https://api.anthropic.com",
  model: "claude-sonnet-5-5",
  apiKey: "sk-ant-test",
  apiKeyProblem: null,
  timeoutMs: 10_000,
};

function batch(over: Record<string, unknown> = {}) {
  return {
    id: "batch-1",
    provider: "ANTHROPIC",
    mode: "cloud_batch",
    concurrency: 1,
    externalBatchId: null,
    items: [
      {
        id: "item-1",
        itemKey: "k1",
        customId: "score-0",
        input: { posting, profileId: "first" },
      },
    ],
    ...over,
  };
}

const job = { id: "job-1", signal: new AbortController().signal, step: vi.fn(async () => {}) };

/** What an item keeps about the lines it was submitted with. */
const submitted = { lines: postingLines(description), beside: null };

beforeEach(() => {
  vi.clearAllMocks();
  // The mocked runners never report an item saved, so its answer would reach the next test.
  forgetAllAnswers();
  mockPrisma.posting.findUnique.mockResolvedValue(null);
  mockLoadAiConfig.mockResolvedValue(anthropic);
  mockLoadProfile.mockResolvedValue(profile);
  mockLoadScorer.mockResolvedValue(async () => ({ data: { score: 70, reasons: ["Fit"], redFlags: [] }, scoredWith: "score-posting@3" }));
  mockCloud.mockImplementation(async (params: { requests: { itemKey: string }[]; onItemSuccess: (itemKey: string, text: string) => Promise<unknown> }) => {
    for (const req of params.requests) await params.onItemSuccess(req.itemKey, JSON.stringify(answer));
  });
  mockQueue.mockImplementation(async (params: { items: { id: string; itemKey: string; data: unknown }[]; signal: AbortSignal; processItem: (item: { id: string; itemKey: string; data: unknown }, signal: AbortSignal) => Promise<unknown> }) => {
    for (const item of params.items) await params.processItem(item, params.signal);
  });
});

describe("batchScoreJob", () => {
  it("returns the stored batch when nothing is still pending", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValueOnce(batch({ items: [] })).mockResolvedValueOnce({ status: "DONE", succeeded: 2, failed: 0, total: 2 });

    await expect(batchScoreJob.run({ batchId: "batch-1" }, job)).resolves.toEqual({ batchId: "batch-1", status: "DONE", succeeded: 2, failed: 0, total: 2 });
    expect(mockCloud).not.toHaveBeenCalled();
    expect(mockQueue).not.toHaveBeenCalled();
  });

  it("saves the fit parsed from a cloud batch answer, and keeps a fetched description", async () => {
    const incomplete = { ...posting, externalId: "posting-2", complete: false, description: "Snippet only." };
    mockPrisma.aiBatch.findUniqueOrThrow
      .mockResolvedValueOnce(
        batch({
          items: [
            { id: "item-1", itemKey: "k1", customId: "score-0", input: { posting, profileId: "first" } },
            { id: "item-2", itemKey: "k2", customId: "score-1", input: { posting: incomplete, profileId: "first" } },
            { id: "item-3", itemKey: "k3", customId: "score-2", input: { posting: { ...incomplete, externalId: "posting-3" }, profileId: "second" } },
          ],
        }),
      )
      .mockResolvedValueOnce({ status: "DONE", succeeded: 3, failed: 0, total: 3 });
    mockFullText.mockResolvedValueOnce("Fetched the full posting, with enough text to score.").mockResolvedValueOnce(null);
    const step = vi.fn(async () => {});

    const result = await batchScoreJob.run({ batchId: "batch-1" }, { ...job, step });

    expect(result).toMatchObject({ status: "DONE", succeeded: 3 });
    expect(step).toHaveBeenCalledWith("Preparing 3 postings for Cloud Batch");
    // Every item keeps its lines; only the one that was fetched has a new description.
    expect(mockPrisma.aiBatchItem.update).toHaveBeenCalledTimes(3);
    expect(mockPrisma.aiBatchItem.update.mock.calls.map(([args]) => args.data.input.posting.description)).toEqual([description, "Fetched the full posting, with enough text to score.", "Snippet only."]);
    expect(mockPrisma.aiBatchItem.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "item-2" }, data: expect.objectContaining({ input: expect.objectContaining({ profileId: "first" }) }) }));
    expect(mockLoadProfile).toHaveBeenCalledTimes(2);
    const lines = postingLines(description);
    const fit = fitFromAnswers(factorsFrom(answer, lines));
    expect(mockSaveScore).toHaveBeenCalledWith(posting, fit, SCORE_POSTING_VERSION, "first");
    expect(mockSaveScore).toHaveBeenCalledTimes(3);
  });

  it("does not fetch or rebuild prompts when a cloud batch is already submitted", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValueOnce(batch({ externalBatchId: "msgbatch_1", items: [{ id: "item-1", itemKey: "k1", customId: "score-0", input: { posting: { ...posting, complete: false }, profileId: "first", submitted } }] })).mockResolvedValueOnce({ status: "DONE", succeeded: 1, failed: 0, total: 1 });

    await batchScoreJob.run({ batchId: "batch-1" }, job);

    expect(mockFullText).not.toHaveBeenCalled();
    expect(mockCloud).toHaveBeenCalledWith(expect.objectContaining({ requests: [expect.objectContaining({ system: "", messages: [], customId: "score-0" })] }));
  });

  it("applies a retried batch's old answers to the text it was submitted with", async () => {
    // The fetch failed at submission, and would work now.
    const snippet = { ...posting, complete: false };
    mockPrisma.aiBatch.findUniqueOrThrow
      .mockResolvedValueOnce(batch({ externalBatchId: "msgbatch_1", items: [{ id: "item-1", itemKey: "k1", customId: "score-0", status: "PENDING", input: { posting: snippet, profileId: "first", submitted } }] }))
      .mockResolvedValueOnce({ status: "DONE", succeeded: 1, failed: 0, total: 1 });
    mockFullText.mockResolvedValue("- Ten other lines\n- come first now\n" + description);

    await batchScoreJob.run({ batchId: "batch-1" }, job);

    expect(mockFullText).not.toHaveBeenCalled();
    expect(mockPrisma.aiBatchItem.update).not.toHaveBeenCalled();
    expect(mockSaveScore).toHaveBeenCalledWith(snippet, fitFromAnswers(factorsFrom(answer, postingLines(description))), SCORE_POSTING_VERSION, "first");
  });

  it("keeps the submitted text when the posting was since merged into one with other text", async () => {
    mockPrisma.posting.findUnique.mockResolvedValueOnce({ id: "p1", source: "JSEARCH", externalId: "posting-1", mergedIntoId: "p2" }).mockResolvedValueOnce({
      id: "p2",
      source: "JSEARCH",
      externalId: "canonical",
      title: posting.title,
      company: posting.company,
      place: posting.place,
      remote: false,
      salary: "",
      postedAt: null,
      url: posting.url,
      via: "",
      description: "- Newer text\n- with other lines",
      complete: true,
      mergedIntoId: null,
    });
    mockPrisma.aiBatch.findUniqueOrThrow
      .mockResolvedValueOnce(batch({ externalBatchId: "msgbatch_1", items: [{ id: "item-1", itemKey: "k1", customId: "score-0", input: { posting, profileId: "first", submitted } }] }))
      .mockResolvedValueOnce({ status: "DONE", succeeded: 1, failed: 0, total: 1 });

    await batchScoreJob.run({ batchId: "batch-1" }, job);

    expect(mockSaveScore).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: "canonical", description }),
      fitFromAnswers(factorsFrom(answer, postingLines(description))),
      SCORE_POSTING_VERSION,
      "first",
    );
  });

  const announced = { ...posting, description: `Ledgerly is hiring a Senior Product Designer.\n${description}` };
  const announcedItem = (over: Record<string, unknown> = {}) => ({ id: "item-1", itemKey: "k1", customId: "score-0", input: { posting: announced, profileId: "first" }, ...over });
  /** The score when line 0 is the first real requirement, not the announcement. */
  const announcedFit = () => fitFromAnswers(factorsFrom(answer, postingLines(description)));

  it("leaves the announcement out of the lines it submits, and reads a resumed answer against the saved ones", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValueOnce(batch({ items: [announcedItem()] })).mockResolvedValue({ status: "DONE" });

    await batchScoreJob.run({ batchId: "batch-1" }, job);

    expect(mockSaveScore).toHaveBeenCalledWith(announced, announcedFit(), SCORE_POSTING_VERSION, "first");
    const saved = mockPrisma.aiBatchItem.update.mock.calls[0][0].data.input;
    expect(saved.submitted).toEqual(submitted);

    // After a restart the saved lines are used as they are, even if today's rules would read the text differently.
    forgetAllAnswers();
    mockSaveScore.mockClear();
    const lines = ["Kept first line", "Kept second line"];
    mockPrisma.aiBatch.findUniqueOrThrow
      .mockResolvedValueOnce(batch({ externalBatchId: "msgbatch_1", items: [announcedItem({ input: { ...saved, submitted: { lines, beside: null } } })] }))
      .mockResolvedValue({ status: "DONE" });

    await batchScoreJob.run({ batchId: "batch-1" }, job);

    expect(mockSaveScore).toHaveBeenCalledWith(announced, fitFromAnswers(factorsFrom(answer, lines)), SCORE_POSTING_VERSION, "first");
  });

  it.each([
    ["a resumed batch", undefined],
    ["a retried batch", "PENDING"],
  ])("fails an answer from %s submitted without saved lines, instead of guessing them", async (_name, status) => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue(batch({ externalBatchId: "msgbatch_1", items: [announcedItem({ status })] }));

    // The mocked runner passes on what the real one records against the item.
    await expect(batchScoreJob.run({ batchId: "batch-1" }, job)).rejects.toThrow("Retry failed items to score it again.");

    expect(mockSaveScore).not.toHaveBeenCalled();
  });

  it("saves the answer when a retry resubmits an item that had no saved lines", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow
      .mockResolvedValueOnce(batch({ externalBatchId: "msgbatch_1", items: [announcedItem({ status: "PENDING" })] }))
      // The remote batch the answer comes from is a new one.
      .mockResolvedValue({ externalBatchId: "msgbatch_2" });

    await batchScoreJob.run({ batchId: "batch-1" }, job);

    expect(mockPrisma.aiBatchItem.update.mock.calls[0][0].data.input.submitted).toEqual({ ...submitted, beside: "msgbatch_1" });
    expect(mockSaveScore).toHaveBeenCalledWith(announced, announcedFit(), SCORE_POSTING_VERSION, "first");
  });

  it("refuses a cloud batch when the AI provider no longer matches", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue(batch());
    mockLoadAiConfig.mockResolvedValue({ ...anthropic, provider: "LOCAL", baseUrl: "http://localhost:11434", apiKey: null });

    await expect(batchScoreJob.run({ batchId: "batch-1" }, job)).rejects.toThrow(/AI provider changed from ANTHROPIC to LOCAL/);
    expect(mockFail).toHaveBeenCalledWith("batch-1", expect.any(Error), "claude-sonnet-5-5", expect.anything());
    expect(mockCloud).not.toHaveBeenCalled();
  });

  it("cancels when the job is aborted, and fails the batch when scoring throws", async () => {
    const signal = new AbortController();
    mockCloud.mockImplementation(async () => {
      signal.abort();
    });
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValueOnce(batch()).mockResolvedValueOnce({ status: "CANCELLED", succeeded: 0, failed: 0, total: 1 });

    await expect(batchScoreJob.run({ batchId: "batch-1" }, { ...job, signal: signal.signal })).resolves.toMatchObject({ status: "CANCELLED" });
    expect(mockCancel).toHaveBeenCalledWith("batch-1", anthropic);

    const aborted = new AbortController();
    mockCloud.mockImplementation(async () => {
      aborted.abort();
      throw new Error("provider down");
    });
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValueOnce(batch()).mockResolvedValueOnce({ status: "CANCELLED", succeeded: 0, failed: 1, total: 1 });
    await expect(batchScoreJob.run({ batchId: "batch-1" }, { ...job, signal: aborted.signal })).resolves.toMatchObject({ status: "CANCELLED", failed: 1 });

    const live = new AbortController();
    mockCloud.mockRejectedValue(new Error("provider down"));
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue(batch());
    await expect(batchScoreJob.run({ batchId: "batch-1" }, { ...job, signal: live.signal })).rejects.toThrow("provider down");
    expect(mockFail).toHaveBeenCalledWith("batch-1", expect.any(Error), "claude-sonnet-5-5", expect.anything());
  });

  it("scores through the queue, using a fetched description when the posting is only a snippet", async () => {
    const score = vi.fn(async () => ({ data: { score: 70, reasons: ["Fit"], redFlags: [] as string[] }, scoredWith: "score-posting@3" }));
    mockLoadScorer.mockResolvedValue(score);
    const snippet = { ...posting, complete: false, description: "Snippet only." };
    mockPrisma.aiBatch.findUniqueOrThrow
      .mockResolvedValueOnce(batch({ provider: "OPENAI", mode: "queue", items: [{ id: "item-1", itemKey: "k1", customId: "score-0", input: { posting: snippet, profileId: "first" } }] }))
      .mockResolvedValueOnce({ status: "DONE", succeeded: 1, failed: 0, total: 1 });
    mockFullText.mockResolvedValue("The full posting text.");
    const step = vi.fn(async () => {});

    await expect(batchScoreJob.run({ batchId: "batch-1" }, { ...job, step })).resolves.toMatchObject({ status: "DONE", succeeded: 1 });

    expect(step).toHaveBeenCalledWith("Scoring 1 items (concurrency 1)");
    expect(score).toHaveBeenCalledWith(expect.objectContaining({ description: "The full posting text." }), profile, expect.any(AbortSignal));
    expect(mockSaveScore).toHaveBeenCalledWith(snippet, { score: 70, reasons: ["Fit"], redFlags: [] }, "score-posting@3", "first");
    expect(mockQueue).toHaveBeenCalledWith(expect.objectContaining({ poolKey: "hosted", concurrency: 1 }));
  });

  it("uses the local queue pool for a local provider and keeps the snippet when the fetch finds nothing", async () => {
    const score = vi.fn(async () => ({ data: { score: 10, reasons: [] as string[], redFlags: ["Thin"] }, scoredWith: "local@1" }));
    mockLoadScorer.mockResolvedValue(score);
    const snippet = { ...posting, complete: false, description: "Snippet only." };
    mockPrisma.aiBatch.findUniqueOrThrow
      .mockResolvedValueOnce(batch({ provider: "LMSTUDIO", mode: "queue", items: [{ id: "item-1", itemKey: "k1", customId: "score-0", input: { posting: snippet, profileId: "first" } }] }))
      .mockResolvedValueOnce({ status: "PARTIAL", succeeded: 0, failed: 1, total: 1 });
    mockFullText.mockResolvedValue(null);

    await expect(batchScoreJob.run({ batchId: "batch-1" }, job)).resolves.toMatchObject({ status: "PARTIAL", failed: 1 });
    expect(score).toHaveBeenCalledWith(expect.objectContaining({ description: "Snippet only." }), profile, expect.any(AbortSignal));
    expect(mockQueue).toHaveBeenCalledWith(expect.objectContaining({ poolKey: "local" }));
  });
});
