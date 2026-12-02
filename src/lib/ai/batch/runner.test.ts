import { beforeEach, describe, expect, it, vi } from "vitest";

import { AiProvider } from "@/generated/prisma/enums";

const mockPrisma = vi.hoisted(() => ({
  aiBatch: {
    create: vi.fn(),
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  aiBatchItem: {
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
  $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma)),
}));

const mockRecordUsage = vi.hoisted(() => vi.fn());
const mockSubmitAnthropic = vi.hoisted(() => vi.fn());
const mockPollAnthropic = vi.hoisted(() => vi.fn());
const mockFetchAnthropic = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/usage-data", () => ({ recordUsage: mockRecordUsage }));
vi.mock("@/lib/ai/batch/cloud-anthropic", () => ({
  submitAnthropicBatch: mockSubmitAnthropic,
  pollAnthropicBatch: mockPollAnthropic,
  fetchAnthropicBatchResults: mockFetchAnthropic,
  cancelAnthropicBatch: vi.fn(),
}));

import { executeCloudPromptBatch, prepareRetryFailedItems, recoverInterruptedBatches } from "@/lib/ai/batch/runner";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("batch runner lifecycle", () => {
  it("submits, polls, records usage, and persists per-item cloud batch results", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue({
      id: "b1",
      provider: "ANTHROPIC",
      externalBatchId: null,
      inputFileId: null,
      startedAt: null,
    });
    mockSubmitAnthropic.mockResolvedValue({ externalBatchId: "ext-1" });
    mockPollAnthropic.mockResolvedValue({ state: "ended" });
    mockFetchAnthropic.mockResolvedValue([
      { customId: "score-0", ok: true, text: '{"score":85}', tokens: { input: 50, output: 10 }, model: "claude-sonnet-5-5" },
      { customId: "score-1", ok: false, error: "Busy", retryable: true },
    ]);
    mockPrisma.aiBatchItem.findMany.mockResolvedValue([{ status: "SUCCEEDED" }, { status: "FAILED" }]);

    const onItemSuccess = vi.fn().mockResolvedValue({ score: 85 });

    await executeCloudPromptBatch({
      batchId: "b1",
      config: {
        provider: AiProvider.ANTHROPIC,
        baseUrl: "https://api.anthropic.com",
        model: "claude-sonnet-5-5",
        apiKey: "sk-ant-test",
        apiKeyProblem: null,
        timeoutMs: 10_000,
      },
      task: "score-posting",
      requests: [
        { customId: "score-0", itemKey: "k0", task: "score-posting", system: "s", messages: [{ role: "user", content: "u0" }], maxTokens: 100 },
        { customId: "score-1", itemKey: "k1", task: "score-posting", system: "s", messages: [{ role: "user", content: "u1" }], maxTokens: 100 },
      ],
      signal: new AbortController().signal,
      onItemSuccess,
      pollIntervalMs: 1,
    });

    expect(mockSubmitAnthropic).toHaveBeenCalledTimes(1);
    expect(mockRecordUsage).toHaveBeenCalledWith({
      task: "score-posting",
      provider: "ANTHROPIC",
      model: "claude-sonnet-5-5",
      input: 50,
      output: 10,
    });
    expect(onItemSuccess).toHaveBeenCalledWith("k0", '{"score":85}');
    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "b1" },
        data: expect.objectContaining({ status: "PARTIAL", succeeded: 1, failed: 1 }),
      }),
    );
  });

  it("resumes in-flight cloud batch polling without re-submitting when externalBatchId already exists", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue({
      id: "b2",
      provider: "ANTHROPIC",
      externalBatchId: "ext-existing",
      inputFileId: null,
      startedAt: new Date("2026-12-02T10:00:00Z"),
    });
    mockPollAnthropic.mockResolvedValue({ state: "ended" });
    mockFetchAnthropic.mockResolvedValue([
      { customId: "score-0", ok: true, text: '{"score":92}', tokens: { input: 40, output: 12 }, model: "claude-sonnet-5-5" },
    ]);
    mockPrisma.aiBatchItem.findMany.mockResolvedValue([{ status: "SUCCEEDED" }]);

    await executeCloudPromptBatch({
      batchId: "b2",
      config: {
        provider: AiProvider.ANTHROPIC,
        baseUrl: "https://api.anthropic.com",
        model: "claude-sonnet-5-5",
        apiKey: "sk-ant-test",
        apiKeyProblem: null,
        timeoutMs: 10_000,
      },
      task: "score-posting",
      requests: [{ customId: "score-0", itemKey: "k0", task: "score-posting", system: "", messages: [], maxTokens: 100 }],
      signal: new AbortController().signal,
      onItemSuccess: vi.fn().mockResolvedValue({ score: 92 }),
      pollIntervalMs: 1,
    });

    expect(mockSubmitAnthropic).not.toHaveBeenCalled();
    expect(mockPollAnthropic).toHaveBeenCalledWith(expect.anything(), "ext-existing", expect.anything());
  });

  it("prepareRetryFailedItems resets only FAILED/CANCELLED items and never touches SUCCEEDED", async () => {
    mockPrisma.aiBatch.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.aiBatchItem.updateMany.mockResolvedValue({ count: 2 });
    mockPrisma.aiBatchItem.findMany.mockResolvedValue([{ status: "SUCCEEDED" }, { status: "PENDING" }, { status: "PENDING" }]);

    const count = await prepareRetryFailedItems("b3");
    expect(count).toBe(2);
    expect(mockPrisma.aiBatchItem.updateMany).toHaveBeenCalledWith({
      where: { batchId: "b3", status: { in: ["FAILED", "CANCELLED"] } },
      data: { status: "PENDING", error: null, finishedAt: null },
    });
  });

  it("recoverInterruptedBatches marks interrupted queues and pre-submit cloud batches failed/partial, and returns in-flight cloud batches", async () => {
    mockPrisma.aiBatch.findMany
      .mockResolvedValueOnce([{ id: "q1", mode: "queue" }, { id: "c0", mode: "cloud_batch" }])
      .mockResolvedValueOnce([{ id: "c1", kind: "score" }]);
    mockPrisma.aiBatchItem.findMany.mockResolvedValue([{ status: "SUCCEEDED" }, { status: "FAILED" }]);

    const inflight = await recoverInterruptedBatches();
    expect(inflight).toEqual([{ id: "c1", kind: "score" }]);
    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "q1" },
        data: expect.objectContaining({ status: "PARTIAL" }),
      }),
    );
    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "c0" },
        data: expect.objectContaining({
          status: "PARTIAL",
          error: "Casefile Jobs restarted before this batch was submitted. Retry failed items to continue.",
        }),
      }),
    );
  });

  it("fails clearly instead of looping when active provider mismatches cloud batch provider", async () => {
    mockPrisma.aiBatch.findUniqueOrThrow.mockResolvedValue({
      id: "batch-mismatch",
      provider: "ANTHROPIC",
      externalBatchId: "msgbatch_1",
      inputFileId: null,
      startedAt: new Date(),
    });
    mockPrisma.aiBatch.findUnique.mockResolvedValue({ status: "SUBMITTED" });
    mockPrisma.aiBatchItem.findMany.mockResolvedValue([{ status: "FAILED" }]);

    await expect(
      executeCloudPromptBatch({
        batchId: "batch-mismatch",
        config: {
          provider: "LOCAL",
          baseUrl: "http://localhost:11434",
          model: "llama3",
          apiKey: null,
          apiKeyProblem: null,
          timeoutMs: 10_000,
        },
        task: "score-posting",
        requests: [],
        signal: new AbortController().signal,
        onItemSuccess: async () => ({}),
      }),
    ).rejects.toThrow(/AI provider changed from ANTHROPIC to LOCAL/);

    expect(mockPrisma.aiBatch.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "batch-mismatch" },
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });
});
