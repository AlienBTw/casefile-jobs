import { beforeEach, describe, expect, it, vi } from "vitest";

import { AiProvider } from "@/generated/prisma/enums";
import type { AiConfig } from "@/lib/ai/config";
import { AiError } from "@/lib/ai/errors";
import { DB_RETRY_DELAYS } from "@/lib/db-retry";

const mockPrisma = vi.hoisted(() => ({
  aiBatch: {
    create: vi.fn(),
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  aiBatchItem: {
    findMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma)),
}));

const mockRecordUsage = vi.hoisted(() => vi.fn());
const mockSubmitAnthropic = vi.hoisted(() => vi.fn());
const mockPollAnthropic = vi.hoisted(() => vi.fn());
const mockFetchAnthropic = vi.hoisted(() => vi.fn());
const mockCancelAnthropic = vi.hoisted(() => vi.fn());
const mockSubmitOpenAi = vi.hoisted(() => vi.fn());
const mockPollOpenAi = vi.hoisted(() => vi.fn());
const mockFetchOpenAi = vi.hoisted(() => vi.fn());
const mockCancelOpenAi = vi.hoisted(() => vi.fn());
const mockCleanupOpenAi = vi.hoisted(() => vi.fn());
const mockSubmitMistral = vi.hoisted(() => vi.fn());
const mockPollMistral = vi.hoisted(() => vi.fn());
const mockFetchMistral = vi.hoisted(() => vi.fn());
const mockCancelMistral = vi.hoisted(() => vi.fn());
const mockCleanupMistral = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/usage-data", () => ({ recordUsage: mockRecordUsage }));
vi.mock("@/lib/ai/batch/cloud-anthropic", () => ({
  submitAnthropicBatch: mockSubmitAnthropic,
  pollAnthropicBatch: mockPollAnthropic,
  fetchAnthropicBatchResults: mockFetchAnthropic,
  cancelAnthropicBatch: mockCancelAnthropic,
}));
vi.mock("@/lib/ai/batch/cloud-openai", () => ({
  submitOpenAiBatch: mockSubmitOpenAi,
  pollOpenAiBatch: mockPollOpenAi,
  fetchOpenAiBatchResults: mockFetchOpenAi,
  cancelOpenAiBatch: mockCancelOpenAi,
  cleanupOpenAiBatchFiles: mockCleanupOpenAi,
}));
vi.mock("@/lib/ai/batch/cloud-mistral", () => ({
  submitMistralBatch: mockSubmitMistral,
  pollMistralBatch: mockPollMistral,
  fetchMistralBatchResults: mockFetchMistral,
  cancelMistralBatch: mockCancelMistral,
  cleanupMistralBatchFiles: mockCleanupMistral,
}));

import {
  executeCloudPromptBatch,
  executeQueueBatch,
  failActiveBatch,
  getBatchView,
  getLatestVisibleBatch,
  markBatchCancelled,
  prepareRetryFailedItems,
  recoverInterruptedBatches,
  registerBatchController,
} from "./runner";

const anthropic = (over: Partial<AiConfig> = {}): AiConfig => ({
  provider: AiProvider.ANTHROPIC,
  baseUrl: "https://api.anthropic.com",
  model: "claude-sonnet-5-5",
  apiKey: "sk-ant-test",
  apiKeyProblem: null,
  timeoutMs: 10_000,
  ...over,
});

const request = {
  customId: "score-0",
  itemKey: "k0",
  task: "score-posting" as const,
  system: "Score it.",
  messages: [{ role: "user" as const, content: "A posting" }],
  maxTokens: 100,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.aiBatchItem.findMany.mockResolvedValue([{ status: "SUCCEEDED" }]);
  mockPrisma.aiBatch.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.aiBatchItem.updateMany.mockResolvedValue({ count: 1 });
});

describe("batch views", () => {
  it("labels a posting by title, by company, or by its item key", async () => {
    mockPrisma.aiBatch.findUnique.mockResolvedValue({
      id: "view",
      kind: "score",
      provider: "LOCAL",
      mode: "queue",
      concurrency: 1,
      status: "RUNNING",
      total: 3,
      succeeded: 0,
      failed: 0,
      jobId: "job-1",
      error: null,
      createdAt: new Date("2026-12-02T00:00:00Z"),
      finishedAt: null,
      items: [
        { id: "1", itemKey: "k1", status: "PENDING", attempts: 0, error: null, result: null, input: { posting: { title: " Only title ", company: " " } } },
        { id: "2", itemKey: "k2", status: "PENDING", attempts: 0, error: null, result: null, input: { title: "", company: "Only Co" } },
        { id: "3", itemKey: "fallback-key", status: "PENDING", attempts: 0, error: null, result: null, input: null },
      ],
    });

    const view = await getBatchView("view");
    expect(view?.items.map((item) => item.label)).toEqual(["Only title", "Only Co", "fallback-key"]);
    expect(view?.finishedAt).toBeNull();
    expect(view?.jobId).toBe("job-1");
  });

  it("returns nothing for an unknown batch, and the newest active or recent finished batch", async () => {
    mockPrisma.aiBatch.findUnique.mockResolvedValue(null);
    expect(await getBatchView("missing")).toBeNull();

    const active = {
      id: "active",
      kind: "score",
      provider: "LOCAL",
      mode: "queue",
      concurrency: 1,
      status: "RUNNING",
      total: 1,
      succeeded: 0,
      failed: 0,
      jobId: null,
      error: null,
      createdAt: new Date("2026-12-02T01:00:00Z"),
      finishedAt: null,
      items: [],
    };
    mockPrisma.aiBatch.findFirst.mockResolvedValueOnce(active);
    expect(await getLatestVisibleBatch()).toMatchObject({ id: "active", status: "RUNNING" });

    mockPrisma.aiBatch.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...active, id: "recent", status: "PARTIAL", finishedAt: new Date("2026-12-02T02:00:00Z") });
    expect(await getLatestVisibleBatch()).toMatchObject({ id: "recent", status: "PARTIAL" });

    mockPrisma.aiBatch.findFirst.mockResolvedValue(null);
    expect(await getLatestVisibleBatch()).toBeNull();
  });
});

describe("cloud batch paths", () => {
  it("submits an OpenAI batch, records usage, and deletes the temporary files", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue({ id: "oa", provider: "OPENAI", externalBatchId: null, inputFileId: null, startedAt: null });
    mockSubmitOpenAi.mockResolvedValue({ externalBatchId: "batch_1", inputFileId: "file_1" });
    mockPollOpenAi.mockResolvedValue({ state: "ended", outputFileId: "out_1", errorFileId: "err_1" });
    mockFetchOpenAi.mockResolvedValue([{ customId: "score-0", ok: true, text: "{}", tokens: { input: 3, output: 4 }, model: "gpt-5" }]);
    const step = vi.fn();
    const onItemSuccess = vi.fn().mockResolvedValue({ score: 1 });

    await executeCloudPromptBatch({
      batchId: "oa",
      config: { ...anthropic(), provider: AiProvider.OPENAI, baseUrl: "https://api.openai.com/v1", model: "gpt-5" },
      task: "score-posting",
      requests: [request],
      signal: new AbortController().signal,
      step,
      onItemSuccess,
      pollIntervalMs: 1,
    });

    expect(step).toHaveBeenCalledWith("Submitting 1 items to OPENAI Batch API");
    expect(mockSubmitOpenAi).toHaveBeenCalledTimes(1);
    expect(onItemSuccess).toHaveBeenCalledWith("k0", "{}");
    expect(mockRecordUsage).toHaveBeenCalledWith({ task: "score-posting", provider: "OPENAI", model: "gpt-5", input: 3, output: 4 });
    expect(mockCleanupOpenAi).toHaveBeenCalledWith(expect.anything(), ["file_1", "out_1", "err_1"]);
    expect(mockPrisma.aiBatch.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "SUBMITTED", externalBatchId: "batch_1", inputFileId: "file_1" }) }));
  });

  it("submits a Mistral batch and cleans up its files after the results", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue({ id: "mi", provider: "MISTRAL", externalBatchId: null, inputFileId: null, startedAt: null });
    mockSubmitMistral.mockResolvedValue({ externalBatchId: "job_1", inputFileId: "in_1" });
    mockPollMistral.mockResolvedValue({ state: "ended", outputFileId: "out_m", errorFileId: null });
    mockFetchMistral.mockResolvedValue([{ customId: "score-0", ok: true, text: "{}", tokens: { input: null, output: 2 }, model: "" }]);

    await executeCloudPromptBatch({
      batchId: "mi",
      config: { ...anthropic(), provider: AiProvider.MISTRAL, baseUrl: "https://api.mistral.ai/v1", model: "mistral-small" },
      task: "score-posting",
      requests: [request],
      signal: new AbortController().signal,
      onItemSuccess: vi.fn().mockResolvedValue({}),
      pollIntervalMs: 1,
    });

    expect(mockRecordUsage).toHaveBeenCalledWith(expect.objectContaining({ provider: "MISTRAL", model: "mistral-small", input: null, output: 2 }));
    expect(mockCleanupMistral).toHaveBeenCalledWith(expect.anything(), ["in_1", "out_m", null]);
  });

  it("finishes without calling a provider when there is nothing to submit", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue({ id: "empty", provider: "ANTHROPIC", externalBatchId: null, inputFileId: null, startedAt: null });
    mockPrisma.aiBatchItem.findMany.mockResolvedValue([]);

    await executeCloudPromptBatch({
      batchId: "empty",
      config: anthropic(),
      task: "score-posting",
      requests: [],
      signal: new AbortController().signal,
      onItemSuccess: vi.fn(),
    });

    expect(mockSubmitAnthropic).not.toHaveBeenCalled();
    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "DONE", succeeded: 0, failed: 0 }) }));
  });

  it("refuses a provider that has no cloud batch API and fails the batch", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue({ id: "local", provider: "LOCAL", externalBatchId: null, inputFileId: null, startedAt: null });
    mockPrisma.aiBatch.findUnique.mockResolvedValue({ status: "QUEUED" });
    mockPrisma.aiBatchItem.findMany.mockResolvedValue([{ status: "FAILED" }]);

    await expect(
      executeCloudPromptBatch({
        batchId: "local",
        config: { ...anthropic(), provider: AiProvider.LOCAL, baseUrl: "http://localhost:11434", apiKey: null },
        task: "score-posting",
        requests: [request],
        signal: new AbortController().signal,
        onItemSuccess: vi.fn(),
      }),
    ).rejects.toThrow(/does not support Cloud Batch API/);

    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }));
  });

  it("cancels a cloud batch when the provider reports it cancelled", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue({ id: "cxl", provider: "ANTHROPIC", externalBatchId: "msgbatch_1", inputFileId: null, startedAt: new Date() });
    mockPrisma.aiBatch.findUnique.mockResolvedValue({ status: "SUBMITTED", externalBatchId: "msgbatch_1", inputFileId: null, provider: "ANTHROPIC", jobId: null });
    mockPollAnthropic.mockResolvedValue({ state: "cancelled" });
    const controller = new AbortController();
    registerBatchController("cxl", controller);

    await executeCloudPromptBatch({
      batchId: "cxl",
      config: anthropic(),
      task: "score-posting",
      requests: [request],
      signal: new AbortController().signal,
      onItemSuccess: vi.fn(),
      pollIntervalMs: 1,
    });

    expect(controller.signal.aborted).toBe(true);
    expect(mockCancelAnthropic).toHaveBeenCalledWith(expect.anything(), "msgbatch_1");
    expect(mockPrisma.aiBatchItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "CANCELLED", error: "Cancelled." }) }));
  });

  it("fails the outstanding items when the cloud batch itself fails", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue({ id: "bad", provider: "OPENAI", externalBatchId: "batch_x", inputFileId: "file_x", startedAt: new Date() });
    mockPollOpenAi.mockResolvedValue({ state: "failed", error: "The file was rejected.", outputFileId: "out", errorFileId: "err" });
    mockPrisma.aiBatchItem.findMany.mockResolvedValue([{ status: "FAILED" }]);

    await executeCloudPromptBatch({
      batchId: "bad",
      config: { ...anthropic(), provider: AiProvider.OPENAI, baseUrl: "https://api.openai.com/v1" },
      task: "score-posting",
      requests: [request],
      signal: new AbortController().signal,
      onItemSuccess: vi.fn(),
      pollIntervalMs: 1,
    });

    expect(mockPrisma.aiBatchItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED", error: "The file was rejected." }) }));
    expect(mockCleanupOpenAi).toHaveBeenCalled();
    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED", error: "The file was rejected." }) }));
  });

  it("stops polling when the caller aborts, and when a transient poll error clears", async () => {
    const aborted = new AbortController();
    aborted.abort();
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue({ id: "stop", provider: "ANTHROPIC", externalBatchId: "msgbatch_2", inputFileId: null, startedAt: new Date() });
    mockPrisma.aiBatch.findUnique.mockResolvedValue({ status: "SUBMITTED", externalBatchId: "msgbatch_2", inputFileId: null, provider: "ANTHROPIC", jobId: null });

    await executeCloudPromptBatch({
      batchId: "stop",
      config: anthropic(),
      task: "score-posting",
      requests: [request],
      signal: aborted.signal,
      onItemSuccess: vi.fn(),
      pollIntervalMs: 1,
    });
    expect(mockPollAnthropic).not.toHaveBeenCalled();
    expect(mockCancelAnthropic).toHaveBeenCalled();

    const during = new AbortController();
    mockPollAnthropic.mockImplementationOnce(async () => {
      during.abort();
      return { state: "processing" };
    });
    await executeCloudPromptBatch({
      batchId: "stop",
      config: anthropic(),
      task: "score-posting",
      requests: [request],
      signal: during.signal,
      onItemSuccess: vi.fn(),
      pollIntervalMs: 1,
    });
    expect(mockPollAnthropic).toHaveBeenCalledTimes(1);

    mockPollAnthropic.mockReset();
    mockPollAnthropic.mockRejectedValueOnce(Object.assign(new Error("overloaded"), { status: 503 })).mockResolvedValueOnce({ state: "ended" });
    mockFetchAnthropic.mockResolvedValue([{ customId: "score-0", ok: true, text: "{}", tokens: { input: 1, output: 1 }, model: "claude" }]);
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue({ id: "retry", provider: "ANTHROPIC", externalBatchId: "msgbatch_3", inputFileId: null, startedAt: new Date() });
    await executeCloudPromptBatch({
      batchId: "retry",
      config: anthropic(),
      task: "score-posting",
      requests: [request],
      signal: new AbortController().signal,
      onItemSuccess: vi.fn().mockResolvedValue({}),
      pollIntervalMs: 1,
    });
    expect(mockFetchAnthropic).toHaveBeenCalled();
  });

  it("fails the batch when polling fails for good, and records an item the handler could not save", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue({ id: "auth", provider: "ANTHROPIC", externalBatchId: "msgbatch_4", inputFileId: null, startedAt: new Date() });
    mockPrisma.aiBatch.findUnique.mockResolvedValue({ status: "SUBMITTED" });
    mockPollAnthropic.mockRejectedValue(AiError.of("auth"));
    mockPrisma.aiBatchItem.findMany.mockResolvedValue([{ status: "FAILED" }]);

    await expect(
      executeCloudPromptBatch({
        batchId: "auth",
        config: anthropic(),
        task: "score-posting",
        requests: [request],
        signal: new AbortController().signal,
        onItemSuccess: vi.fn(),
        pollIntervalMs: 1,
      }),
    ).rejects.toThrow(/didn't accept the API key/);

    mockPollAnthropic.mockResolvedValue({ state: "ended" });
    mockFetchAnthropic.mockResolvedValue([
      { customId: "score-0", ok: true, text: "{}", tokens: { input: 1, output: 1 }, model: "claude" },
      { customId: "other", ok: true, text: "{}", tokens: { input: 1, output: 1 }, model: "claude" },
      { customId: "score-9", ok: false, error: "Busy", retryable: true },
    ]);
    const onItemSuccess = vi.fn().mockRejectedValue(new Error("could not save"));
    await executeCloudPromptBatch({
      batchId: "auth",
      config: anthropic(),
      task: "score-posting",
      requests: [request, { ...request, customId: "score-9", itemKey: "k9" }],
      signal: new AbortController().signal,
      onItemSuccess,
      pollIntervalMs: 1,
    });

    expect(onItemSuccess).toHaveBeenCalledTimes(1);
    expect(mockPrisma.aiBatchItem.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { batchId: "auth", customId: "score-0" }, data: expect.objectContaining({ status: "FAILED", error: "The AI provider ran into a problem. Try again in a moment." }) }),
    );
    expect(mockPrisma.aiBatchItem.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { batchId: "auth", customId: "score-9" }, data: expect.objectContaining({ status: "FAILED", error: "Busy" }) }),
    );
    expect(mockPrisma.aiBatchItem.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ error: "The cloud batch returned no result for this item." }) }),
    );
  });
});

describe("cloud batch recovery", () => {
  const openai = (): AiConfig => ({ ...anthropic(), provider: AiProvider.OPENAI, baseUrl: "https://api.openai.com/v1", model: "gpt-5" });
  const stored = { id: "rec", status: "SUBMITTED", provider: "OPENAI", externalBatchId: "batch_1", inputFileId: "in", startedAt: new Date(), jobId: null };
  const second = { ...request, customId: "score-1", itemKey: "k1" };
  const ok = { customId: "score-0", ok: true, text: "{}", tokens: { input: 1, output: 1 }, model: "gpt-5" };
  const forgotten = { where: { id: "rec" }, data: { externalBatchId: null, inputFileId: null } };

  const run = (onItemSuccess = vi.fn().mockResolvedValue({})) =>
    executeCloudPromptBatch({
      batchId: "rec",
      config: openai(),
      task: "score-posting",
      requests: [request, second],
      signal: new AbortController().signal,
      onItemSuccess,
      pollIntervalMs: 1,
    });

  beforeEach(() => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue(stored);
    mockPrisma.aiBatch.findUnique.mockResolvedValue(stored);
    mockPollOpenAi.mockReset().mockResolvedValue({ state: "ended", outputFileId: "out", errorFileId: "err" });
    mockFetchOpenAi.mockReset().mockResolvedValue([ok]);
    mockCancelOpenAi.mockReset();
  });

  it.each([
    ["failed", "The OpenAI batch expired after 24 hours.", "FAILED"],
    ["cancelled", "Cancelled.", "CANCELLED"],
  ])("saves partial output from a %s batch before closing the other items", async (state, error, status) => {
    mockPollOpenAi.mockResolvedValue({ state, error, outputFileId: "out", errorFileId: "err" });
    mockFetchOpenAi.mockResolvedValue([ok, { customId: "score-1", ok: false, error: "Couldn't process.", retryable: false }]);
    const onItemSuccess = vi.fn().mockResolvedValue({});

    await run(onItemSuccess);

    expect(onItemSuccess).toHaveBeenCalledExactlyOnceWith("k0", "{}");
    const writes = mockPrisma.aiBatchItem.updateMany.mock.calls.map(([args]) => args);
    expect(writes.map((args) => args.data.status)).toEqual(["SUCCEEDED", status]);
    expect(writes[1]).toMatchObject({ where: { status: { in: ["PENDING", "RUNNING"] } }, data: { error } });
    expect(mockCleanupOpenAi).toHaveBeenCalledWith(expect.anything(), ["in", "out", "err"]);
    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(forgotten);
  });

  it("deletes the remote files only after the results are saved", async () => {
    const onItemSuccess = vi.fn().mockResolvedValue({});

    await run(onItemSuccess);

    expect(mockCleanupOpenAi).toHaveBeenCalledTimes(1);
    const cleanedAt = mockCleanupOpenAi.mock.invocationCallOrder[0];
    expect(cleanedAt).toBeGreaterThan(onItemSuccess.mock.invocationCallOrder[0]);
    expect(cleanedAt).toBeGreaterThan(Math.max(...mockPrisma.aiBatchItem.updateMany.mock.invocationCallOrder));
  });

  it("keeps the remote output when saving is interrupted", async () => {
    // The success write, each further try of it and the per-item failure write fail, as with a lost database.
    for (let write = 0; write < DB_RETRY_DELAYS.length + 2; write++) mockPrisma.aiBatchItem.updateMany.mockRejectedValueOnce(new Error("db down"));

    vi.useFakeTimers();
    const failed = expect(run()).rejects.toThrow("db down");
    await vi.runAllTimersAsync();
    await failed;
    vi.useRealTimers();

    expect(mockCleanupOpenAi).not.toHaveBeenCalledWith(expect.anything(), expect.arrayContaining(["out"]));
    expect(mockPrisma.aiBatch.updateMany).not.toHaveBeenCalledWith(forgotten);
  });

  it("retries a transient download failure instead of abandoning the batch", async () => {
    mockFetchOpenAi.mockRejectedValueOnce(Object.assign(new Error("bad gateway"), { status: 502 }));
    const onItemSuccess = vi.fn().mockResolvedValue({});

    await run(onItemSuccess);

    expect(mockFetchOpenAi).toHaveBeenCalledTimes(2);
    expect(onItemSuccess).toHaveBeenCalledTimes(1);
  });

  it("gives up after a few attempts, deleting the input but keeping the batch and its output", async () => {
    mockFetchOpenAi.mockRejectedValue(AiError.of("busy"));

    await expect(run()).rejects.toThrow(AiError);

    expect(mockFetchOpenAi).toHaveBeenCalledTimes(4);
    expect(mockCleanupOpenAi).toHaveBeenCalledExactlyOnceWith(expect.anything(), ["in", "in"]);
    expect(mockPrisma.aiBatch.updateMany).not.toHaveBeenCalledWith(forgotten);
  });

  it("forgets a batch the provider no longer has, so the next retry resubmits", async () => {
    mockPollOpenAi.mockRejectedValue(Object.assign(new Error("not found"), { status: 404 }));

    await expect(run()).rejects.toThrow("not found");

    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(forgotten);
  });

  it("keeps the remote batch ID when retrying failed items", async () => {
    mockPrisma.aiBatchItem.findMany.mockResolvedValue([{ status: "PENDING" }]);

    await prepareRetryFailedItems("rec");

    const claim = mockPrisma.aiBatch.updateMany.mock.calls[0][0];
    expect(claim.data).toEqual({ status: "QUEUED", error: null, finishedAt: null });
  });

  it.each([
    ["with partial output", "out", 1],
    ["with no output", null, 2],
  ])("submits what is left of a cancelled batch %s on the first retry", async (_name, outputFileId, resubmitted) => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValueOnce(stored).mockResolvedValue({ ...stored, externalBatchId: null, inputFileId: null });
    const status = new Map([["score-0", "PENDING"], ["score-1", "PENDING"]]);
    mockPrisma.aiBatchItem.findMany.mockImplementation(async () => [...status].map(([customId, value]) => ({ customId, status: value })));
    mockPrisma.aiBatchItem.updateMany.mockImplementation(async ({ where, data }) => {
      if (typeof where.customId === "string") status.set(where.customId, data.status);
      return { count: 1 };
    });
    mockPollOpenAi
      .mockResolvedValueOnce({ state: "cancelled", outputFileId, errorFileId: null })
      .mockResolvedValue({ state: "ended", outputFileId: "out_2", errorFileId: null });
    const rest = { ...ok, customId: "score-1" };
    mockFetchOpenAi.mockReset().mockResolvedValue(outputFileId ? [rest] : [ok, rest]);
    // With no output file there is nothing to download from the cancelled batch.
    if (outputFileId) mockFetchOpenAi.mockResolvedValueOnce([ok]);
    mockSubmitOpenAi.mockReset().mockResolvedValue({ externalBatchId: "batch_2", inputFileId: "in_2" });
    const onItemSuccess = vi.fn().mockResolvedValue({});

    await run(onItemSuccess);

    expect(mockSubmitOpenAi).toHaveBeenCalledTimes(1);
    expect(mockSubmitOpenAi.mock.calls[0][1]).toHaveLength(resubmitted);
    expect(onItemSuccess.mock.calls.map(([key]) => key)).toEqual(["k0", "k1"]);
    expect([...status.values()]).toEqual(["SUCCEEDED", "SUCCEEDED"]);
  });

  it("keeps the input file when polling fails while the batch may still be running", async () => {
    mockPollOpenAi.mockRejectedValue(AiError.of("auth"));

    await expect(run()).rejects.toThrow(AiError);

    expect(mockCleanupOpenAi).not.toHaveBeenCalled();
    expect(mockPrisma.aiBatch.updateMany).not.toHaveBeenCalledWith(forgotten);
  });

  it("cleans up the files even when the remote cancel throws", async () => {
    mockCancelOpenAi.mockRejectedValue(new Error("cannot cancel"));

    await markBatchCancelled("rec", openai());

    expect(mockCleanupOpenAi).toHaveBeenCalledWith(expect.anything(), ["in"]);
    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "CANCELLED" }) }));
  });
});

describe("cancel, failure, and queue abort", () => {
  const running = { status: "RUNNING", externalBatchId: "ext", inputFileId: "file", provider: "OPENAI", jobId: "job" };

  it("does nothing for a missing batch, leaves a finished batch finished, and still cancels locally when the provider refuses", async () => {
    mockPrisma.aiBatch.findUnique.mockResolvedValue(null);
    await markBatchCancelled("gone");
    expect(mockPrisma.aiBatchItem.updateMany).not.toHaveBeenCalled();

    mockPrisma.aiBatch.findUnique.mockResolvedValue({ ...running, status: "DONE", provider: "OPENAI" });
    await markBatchCancelled("done", { ...anthropic(), provider: AiProvider.OPENAI, baseUrl: "https://api.openai.com/v1" }, ["extra"]);
    expect(mockCleanupOpenAi).toHaveBeenCalledWith(expect.anything(), ["extra"]);
    expect(mockCancelOpenAi).not.toHaveBeenCalled();

    mockPrisma.aiBatch.findUnique.mockResolvedValue({ ...running, provider: "ANTHROPIC" });
    mockCancelAnthropic.mockRejectedValue(new Error("already ended"));
    await markBatchCancelled("cxl", anthropic());
    expect(mockPrisma.aiBatchItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "CANCELLED" }) }));
    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "CANCELLED", error: "Cancelled." }) }));
  });

  it("cancels the remote OpenAI and Mistral batches and skips a provider that no longer matches", async () => {
    mockPrisma.aiBatch.findUnique.mockResolvedValue(running);
    const openai = { ...anthropic(), provider: AiProvider.OPENAI, baseUrl: "https://api.openai.com/v1" };
    await markBatchCancelled("oa", openai, ["extra-file"]);
    expect(mockCancelOpenAi).toHaveBeenCalledWith(openai, "ext");
    expect(mockCleanupOpenAi).toHaveBeenCalledWith(openai, ["file", "extra-file"]);

    mockPrisma.aiBatch.findUnique.mockResolvedValue({ ...running, provider: "MISTRAL" });
    const mistral = { ...anthropic(), provider: AiProvider.MISTRAL, baseUrl: "https://api.mistral.ai/v1" };
    await markBatchCancelled("mi", mistral);
    expect(mockCancelMistral).toHaveBeenCalledWith(mistral, "ext");
    expect(mockCleanupMistral).toHaveBeenCalledWith(mistral, ["file"]);

    mockPrisma.aiBatch.findUnique.mockResolvedValue({ ...running, provider: "ANTHROPIC" });
    await markBatchCancelled("mismatch", openai);
    expect(mockCancelAnthropic).not.toHaveBeenCalled();
    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "CANCELLED" }) }));
  });

  it("ignores a late failure for a missing or already finished batch", async () => {
    mockPrisma.aiBatch.findUnique.mockResolvedValue(null);
    await failActiveBatch("missing", new Error("late"));
    mockPrisma.aiBatch.findUnique.mockResolvedValue({ status: "CANCELLED" });
    await failActiveBatch("done", new Error("late"));
    expect(mockPrisma.aiBatchItem.updateMany).not.toHaveBeenCalled();
  });

  it("cancels queued work when the signal is already aborted, and names each step", async () => {
    mockPrisma.aiBatch.findUnique.mockResolvedValue({ status: "RUNNING", externalBatchId: null, inputFileId: null, provider: "LOCAL", jobId: null });
    const step = vi.fn();
    await executeQueueBatch({
      batchId: "q-abort",
      concurrency: 1,
      signal: AbortSignal.abort(),
      step,
      items: [
        { id: "i1", itemKey: "k1", data: 1 },
        { id: "i1-dup", itemKey: "k1", data: 1 },
      ],
      processItem: async () => {
        throw new Error("should not run");
      },
    });
    expect(mockPrisma.aiBatchItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "i1" }), data: expect.objectContaining({ status: "CANCELLED" }) }));
    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "CANCELLED" }) }));

    mockPrisma.aiBatch.findUnique.mockResolvedValue(null);
    await executeQueueBatch({
      batchId: "q-run",
      concurrency: 1,
      signal: new AbortController().signal,
      step,
      items: [{ id: "i2", itemKey: "k2", data: "posting" }],
      processItem: async (item) => ({ saved: item.data }),
    });
    expect(step).toHaveBeenCalledWith("Processed 1 of 1 (0 failed)");
    expect(mockPrisma.aiBatchItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "SUCCEEDED", result: { saved: "posting" } }) }));
  });

  it("counts cancelled and pending items, and records a failed queue item", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue({ id: "left", provider: "ANTHROPIC", externalBatchId: null, inputFileId: null, startedAt: null });
    mockPrisma.aiBatchItem.findMany.mockResolvedValue([{ status: "CANCELLED" }, { status: "PENDING" }]);

    await executeCloudPromptBatch({
      batchId: "left",
      config: anthropic(),
      task: "score-posting",
      requests: [],
      signal: new AbortController().signal,
      onItemSuccess: vi.fn(),
    });

    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ succeeded: 0, failed: 0, total: 2 }) }));
    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "DONE", succeeded: 0, failed: 0 }) }));

    mockPrisma.aiBatch.findUnique.mockResolvedValue(null);
    mockPrisma.aiBatchItem.findMany.mockResolvedValue([{ status: "FAILED" }]);
    const step = vi.fn();
    await executeQueueBatch({
      batchId: "q-fail",
      concurrency: 1,
      signal: new AbortController().signal,
      step,
      items: [{ id: "i3", itemKey: "k3", data: "posting" }],
      processItem: async () => {
        throw new Error("could not score");
      },
    });
    expect(step).toHaveBeenCalledWith("Processed 1 of 1 (1 failed)");
    expect(mockPrisma.aiBatchItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }));
  });

  it("keeps going when one interrupted batch cannot be recorded", async () => {
    mockPrisma.aiBatch.findMany.mockResolvedValueOnce([{ id: "bad", mode: "queue" }]).mockResolvedValueOnce([{ id: "live", kind: "tailor" }]);
    mockPrisma.aiBatchItem.updateMany.mockRejectedValueOnce(new Error("db down"));

    await expect(recoverInterruptedBatches()).resolves.toEqual([{ id: "live", kind: "tailor" }]);
  });
});
