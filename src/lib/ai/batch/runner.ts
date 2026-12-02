import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { AiProvider } from "@/generated/prisma/enums";
import type { AiConfig } from "@/lib/ai/config";
import { logServerError, logServerWarning } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { recordUsage } from "@/lib/usage-data";
import type { UsageTask } from "@/lib/usage";

import { cancelAnthropicBatch, fetchAnthropicBatchResults, pollAnthropicBatch, submitAnthropicBatch } from "./cloud-anthropic";
import { cancelMistralBatch, cleanupMistralBatchFiles, fetchMistralBatchResults, pollMistralBatch, submitMistralBatch } from "./cloud-mistral";
import { cancelOpenAiBatch, cleanupOpenAiBatchFiles, fetchOpenAiBatchResults, pollOpenAiBatch, submitOpenAiBatch } from "./cloud-openai";
import { runConcurrentQueue } from "./local-queue";
import {
  isTransientBatchError,
  safeBatchErrorMessage,
  supportsCloudBatchApi,
  toBatchCustomId,
  type BatchItemResult,
  type BatchItemStatus,
  type BatchKind,
  type BatchPromptRequest,
  type BatchRunMode,
  type BatchStatus,
  type CloudBatchPollState,
} from "./types";

type BatchItemSummary = {
  id: string;
  itemKey: string;
  label: string;
  status: BatchItemStatus;
  attempts: number;
  error: string | null;
  result: unknown;
};

export type BatchView = {
  id: string;
  kind: BatchKind;
  provider: string;
  mode: BatchRunMode;
  concurrency: number;
  status: BatchStatus;
  total: number;
  succeeded: number;
  failed: number;
  jobId: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  items: BatchItemSummary[];
};

const activeBatchControllers = new Map<string, AbortController>();

export function registerBatchController(batchId: string, controller: AbortController): () => void {
  activeBatchControllers.set(batchId, controller);
  return () => {
    if (activeBatchControllers.get(batchId) === controller) activeBatchControllers.delete(batchId);
  };
}

function abortBatchController(batchId: string): void {
  activeBatchControllers.get(batchId)?.abort();
}

export async function createAiBatch(input: {
  kind: BatchKind;
  provider: string;
  mode: BatchRunMode;
  concurrency: number;
  profileId?: string | null;
  items: { itemKey: string; input: Prisma.InputJsonValue }[];
}): Promise<string> {
  // Deduplicate by itemKey so the same item is never inserted twice in a batch.
  const unique: { itemKey: string; input: Prisma.InputJsonValue }[] = [];
  const seen = new Set<string>();
  for (const item of input.items) {
    if (seen.has(item.itemKey)) continue;
    seen.add(item.itemKey);
    unique.push(item);
  }

  const batch = await prisma.aiBatch.create({
    data: {
      kind: input.kind,
      provider: input.provider,
      mode: input.mode,
      concurrency: input.concurrency,
      profileId: input.profileId ?? null,
      status: "QUEUED",
      total: unique.length,
      items: {
        create: unique.map((item, index) => ({
          itemKey: item.itemKey,
          customId: toBatchCustomId(index, input.kind),
          status: "PENDING",
          input: item.input,
        })),
      },
    },
    select: { id: true },
  });
  return batch.id;
}

function itemLabel(input: unknown, fallback: string): string {
  if (typeof input === "object" && input !== null) {
    const rec = input as Record<string, unknown>;
    const posting = typeof rec.posting === "object" && rec.posting !== null ? (rec.posting as Record<string, unknown>) : rec;
    const title = typeof posting.title === "string" ? posting.title.trim() : "";
    const company = typeof posting.company === "string" ? posting.company.trim() : "";
    if (title && company) return `${title} · ${company}`;
    if (title) return title;
    if (company) return company;
  }
  return fallback;
}

function toBatchView(batch: {
  id: string;
  kind: string;
  provider: string;
  mode: string;
  concurrency: number;
  status: string;
  total: number;
  succeeded: number;
  failed: number;
  jobId: string | null;
  error: string | null;
  createdAt: Date;
  finishedAt: Date | null;
  items: {
    id: string;
    itemKey: string;
    status: string;
    attempts: number;
    error: string | null;
    result: unknown;
    input: unknown;
  }[];
}): BatchView {
  return {
    id: batch.id,
    kind: batch.kind as BatchKind,
    provider: batch.provider,
    mode: batch.mode as BatchRunMode,
    concurrency: batch.concurrency,
    status: batch.status as BatchStatus,
    total: batch.total,
    succeeded: batch.succeeded,
    failed: batch.failed,
    jobId: batch.jobId,
    error: batch.error,
    createdAt: batch.createdAt.toISOString(),
    finishedAt: batch.finishedAt?.toISOString() ?? null,
    items: batch.items.map((item) => ({
      id: item.id,
      itemKey: item.itemKey,
      label: itemLabel(item.input, item.itemKey),
      status: item.status as BatchItemStatus,
      attempts: item.attempts,
      error: item.error,
      result: item.result,
    })),
  };
}

export async function getBatchView(batchId: string): Promise<BatchView | null> {
  const batch = await prisma.aiBatch.findUnique({
    where: { id: batchId },
    include: { items: { orderBy: { createdAt: "asc" } } },
  });
  return batch ? toBatchView(batch) : null;
}

const ACTIVE_BATCH_STATUSES = ["QUEUED", "SUBMITTED", "RUNNING"] as const;
const TERMINAL_BATCH_STATUSES = ["DONE", "PARTIAL", "FAILED", "CANCELLED"] as const;
const RECENT_BATCH_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Returns the newest active batch, or the most recent finished batch within 24 hours. */
export async function getLatestVisibleBatch(): Promise<BatchView | null> {
  const active = await prisma.aiBatch.findFirst({
    where: { status: { in: [...ACTIVE_BATCH_STATUSES] } },
    orderBy: { createdAt: "desc" },
    include: { items: { orderBy: { createdAt: "asc" } } },
  });
  if (active) return toBatchView(active);

  const cutoff = new Date(Date.now() - RECENT_BATCH_WINDOW_MS);
  const recent = await prisma.aiBatch.findFirst({
    where: {
      status: { in: [...TERMINAL_BATCH_STATUSES] },
      OR: [{ finishedAt: { gte: cutoff } }, { finishedAt: null, updatedAt: { gte: cutoff } }],
    },
    orderBy: { createdAt: "desc" },
    include: { items: { orderBy: { createdAt: "asc" } } },
  });
  return recent ? toBatchView(recent) : null;
}

async function recomputeBatchCounts(batchId: string): Promise<{ succeeded: number; failed: number; pending: number; cancelled: number; total: number }> {
  const items = await prisma.aiBatchItem.findMany({
    where: { batchId },
    select: { status: true },
  });
  let succeeded = 0;
  let failed = 0;
  let pending = 0;
  let cancelled = 0;
  for (const item of items) {
    if (item.status === "SUCCEEDED") succeeded++;
    else if (item.status === "FAILED") failed++;
    else if (item.status === "CANCELLED") cancelled++;
    else pending++;
  }
  await prisma.aiBatch.updateMany({
    where: { id: batchId },
    data: { succeeded, failed, total: items.length },
  });
  return { succeeded, failed, pending, cancelled, total: items.length };
}

async function finalizeBatchStatus(batchId: string, cancelled = false, explicitError?: string): Promise<BatchStatus> {
  const counts = await recomputeBatchCounts(batchId);
  let status: BatchStatus;
  if (cancelled) status = "CANCELLED";
  else if (counts.failed === 0 && counts.succeeded === counts.total) status = "DONE";
  else if (counts.succeeded > 0 && counts.failed > 0) status = "PARTIAL";
  else if (counts.failed > 0 && counts.succeeded === 0) status = "FAILED";
  else status = "DONE";

  await prisma.aiBatch.updateMany({
    where: { id: batchId },
    data: {
      status,
      succeeded: counts.succeeded,
      failed: counts.failed,
      ...(explicitError !== undefined ? { error: explicitError } : {}),
      finishedAt: new Date(),
    },
  });
  return status;
}

/** Marks any active items and the batch itself as FAILED/PARTIAL on an uncaught error. */
export async function failActiveBatch(batchId: string, error: unknown, model = ""): Promise<void> {
  const existing = await prisma.aiBatch.findUnique({ where: { id: batchId }, select: { status: true } });
  if (!existing || (TERMINAL_BATCH_STATUSES as readonly string[]).includes(existing.status)) return;
  const message = safeBatchErrorMessage(error, model);
  await prisma.aiBatchItem.updateMany({
    where: { batchId, status: { in: ["PENDING", "RUNNING"] } },
    data: { status: "FAILED", error: message, finishedAt: new Date() },
  });
  await finalizeBatchStatus(batchId, false, message);
}

export async function prepareRetryFailedItems(batchId: string): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.aiBatch.updateMany({
      where: {
        id: batchId,
        status: { in: [...TERMINAL_BATCH_STATUSES] },
        items: { some: { status: { in: ["FAILED", "CANCELLED"] } } },
      },
      data: { status: "QUEUED", error: null, finishedAt: null, externalBatchId: null, inputFileId: null },
    });
    if (claimed.count === 0) return 0;

    const { count } = await tx.aiBatchItem.updateMany({
      where: { batchId, status: { in: ["FAILED", "CANCELLED"] } },
      data: { status: "PENDING", error: null, finishedAt: null },
    });
    const items = await tx.aiBatchItem.findMany({ where: { batchId }, select: { status: true } });
    let succeeded = 0;
    let failed = 0;
    for (const item of items) {
      if (item.status === "SUCCEEDED") succeeded++;
      else if (item.status === "FAILED") failed++;
    }
    await tx.aiBatch.updateMany({
      where: { id: batchId },
      data: { succeeded, failed, total: items.length },
    });
    return count;
  });
}

async function cleanupProviderFiles(config: AiConfig, provider: string, fileIds: readonly (string | null | undefined)[]): Promise<void> {
  if (fileIds.every((id) => !id)) return;
  if (provider === AiProvider.OPENAI) await cleanupOpenAiBatchFiles(config, fileIds);
  else if (provider === AiProvider.MISTRAL) await cleanupMistralBatchFiles(config, fileIds);
}

export async function markBatchCancelled(
  batchId: string,
  config?: AiConfig,
  extraFileIds: readonly (string | null | undefined)[] = [],
): Promise<void> {
  const batch = await prisma.aiBatch.findUnique({
    where: { id: batchId },
    select: { status: true, externalBatchId: true, inputFileId: true, provider: true, jobId: true },
  });
  if (!batch) return;

  const canCallRemote = Boolean(config && config.provider === batch.provider && supportsCloudBatchApi(config));
  if (config && config.provider !== batch.provider && batch.externalBatchId) {
    logServerWarning(
      "ai-batch",
      `Skipping remote cancel for batch ${batchId}: active provider (${config.provider}) does not match batch provider (${batch.provider}).`,
    );
  }

  // Never overwrite an already-terminal batch (e.g. DONE/FAILED racing with cancel).
  if ((TERMINAL_BATCH_STATUSES as readonly string[]).includes(batch.status)) {
    if (canCallRemote && config && extraFileIds.length > 0) {
      await cleanupProviderFiles(config, batch.provider, extraFileIds);
    }
    return;
  }

  abortBatchController(batchId);
  if (batch.externalBatchId && canCallRemote && config) {
    try {
      if (batch.provider === AiProvider.ANTHROPIC) await cancelAnthropicBatch(config, batch.externalBatchId);
      else if (batch.provider === AiProvider.OPENAI) {
        await cancelOpenAiBatch(config, batch.externalBatchId);
        await cleanupOpenAiBatchFiles(config, [batch.inputFileId, ...extraFileIds]);
      } else if (batch.provider === AiProvider.MISTRAL) {
        await cancelMistralBatch(config, batch.externalBatchId);
        await cleanupMistralBatchFiles(config, [batch.inputFileId, ...extraFileIds]);
      }
    } catch (error) {
      logServerWarning("ai-batch", `Remote cancel failed for batch ${batchId}: ${safeBatchErrorMessage(error)}`);
    }
  }
  await prisma.aiBatchItem.updateMany({
    where: { batchId, status: { in: ["PENDING", "RUNNING"] } },
    data: { status: "CANCELLED", error: "Cancelled.", finishedAt: new Date() },
  });
  await finalizeBatchStatus(batchId, true, "Cancelled.");
}

/** Runs pending items of a batch through the concurrency-limited queue, updating DB per item. */
export async function executeQueueBatch<T>(params: {
  batchId: string;
  concurrency: number;
  poolKey?: string;
  signal: AbortSignal;
  step?: (text: string) => Promise<void>;
  items: { id: string; itemKey: string; data: T }[];
  processItem: (item: { id: string; itemKey: string; data: T }, signal: AbortSignal) => Promise<Prisma.InputJsonValue>;
}): Promise<void> {
  const { batchId, concurrency, poolKey, signal, step, items, processItem } = params;
  await prisma.aiBatch.updateMany({
    where: { id: batchId },
    data: { status: "RUNNING", startedAt: new Date(), error: null },
  });

  let completedCount = 0;
  await runConcurrentQueue(
    items.map((item) => ({ itemKey: item.itemKey, data: item })),
    {
      concurrency,
      poolKey,
      maxAttempts: 3,
      baseDelayMs: 1_500,
      signal,
      runItem: async (item, itemSignal) => processItem(item, itemSignal),
      onItemStart: async (itemKey, attempt) => {
        const target = items.find((i) => i.itemKey === itemKey);
        if (!target) return;
        await prisma.aiBatchItem.updateMany({
          where: { id: target.id, status: { in: ["PENDING", "RUNNING"] } },
          data: { status: "RUNNING", attempts: attempt, startedAt: new Date(), error: null },
        });
      },
      onItemSuccess: async (itemKey, result, attempts) => {
        const target = items.find((i) => i.itemKey === itemKey);
        if (!target) return;
        await prisma.aiBatchItem.updateMany({
          where: { id: target.id },
          data: { status: "SUCCEEDED", attempts, result, error: null, finishedAt: new Date() },
        });
        completedCount++;
        const counts = await recomputeBatchCounts(batchId);
        if (step) await step(`Processed ${completedCount} of ${items.length} (${counts.failed} failed)`);
      },
      onItemFailure: async (itemKey, error, attempts) => {
        const target = items.find((i) => i.itemKey === itemKey);
        if (!target) return;
        await prisma.aiBatchItem.updateMany({
          where: { id: target.id },
          data: { status: "FAILED", attempts, error, finishedAt: new Date() },
        });
        completedCount++;
        const counts = await recomputeBatchCounts(batchId);
        if (step) await step(`Processed ${completedCount} of ${items.length} (${counts.failed} failed)`);
      },
      onItemCancel: async (itemKey) => {
        const target = items.find((i) => i.itemKey === itemKey);
        if (!target) return;
        await prisma.aiBatchItem.updateMany({
          where: { id: target.id, status: { in: ["PENDING", "RUNNING"] } },
          data: { status: "CANCELLED", error: "Cancelled.", finishedAt: new Date() },
        });
      },
    },
  );

  if (signal.aborted) {
    await markBatchCancelled(batchId);
    return;
  }
  await finalizeBatchStatus(batchId, false);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Submits (if not already submitted) and polls an official Cloud Batch API job
 * until completion or cancellation, persisting results idempotently.
 */
export async function executeCloudPromptBatch(params: {
  batchId: string;
  config: AiConfig;
  task: UsageTask;
  requests: readonly BatchPromptRequest[];
  signal: AbortSignal;
  step?: (text: string) => Promise<void>;
  onItemSuccess: (itemKey: string, text: string) => Promise<Prisma.InputJsonValue>;
  pollIntervalMs?: number;
}): Promise<void> {
  const { batchId, config, task, requests, signal, step, onItemSuccess, pollIntervalMs = 5_000 } = params;
  const batch = await prisma.aiBatch.findUniqueOrThrow({ where: { id: batchId } });

  try {
    if (config.provider !== batch.provider || !supportsCloudBatchApi(config)) {
      throw new Error(
        config.provider !== batch.provider
          ? `AI provider changed from ${batch.provider} to ${config.provider}. Switch back to ${batch.provider} in Settings to retry, or cancel this batch.`
          : `Provider ${config.provider} does not support Cloud Batch API.`,
      );
    }

    let externalBatchId = batch.externalBatchId;
    let inputFileId = batch.inputFileId;

    if (!externalBatchId && requests.length > 0) {
      await prisma.aiBatchItem.updateMany({
        where: { batchId, customId: { in: requests.map((r) => r.customId) }, status: "PENDING" },
        data: { status: "RUNNING", attempts: { increment: 1 }, startedAt: new Date() },
      });

      if (step) await step(`Submitting ${requests.length} items to ${config.provider} Batch API`);

      if (config.provider === AiProvider.ANTHROPIC) {
        const submitted = await submitAnthropicBatch(config, requests, signal);
        externalBatchId = submitted.externalBatchId;
      } else if (config.provider === AiProvider.OPENAI) {
        const submitted = await submitOpenAiBatch(config, requests, signal);
        externalBatchId = submitted.externalBatchId;
        inputFileId = submitted.inputFileId;
      } else if (config.provider === AiProvider.MISTRAL) {
        const submitted = await submitMistralBatch(config, requests, signal);
        externalBatchId = submitted.externalBatchId;
        inputFileId = submitted.inputFileId;
      } else {
        throw new Error(`Provider ${config.provider} does not support Cloud Batch API.`);
      }

      await prisma.aiBatch.update({
        where: { id: batchId },
        data: { status: "SUBMITTED", externalBatchId, inputFileId, startedAt: batch.startedAt ?? new Date() },
      });
    }

    if (!externalBatchId) {
      await finalizeBatchStatus(batchId, false);
      return;
    }

    // Poll until ended, cancelled, failed, or aborted.
    let pollState: CloudBatchPollState = { state: "processing" };
    let delay = pollIntervalMs;
    while (pollState.state === "processing") {
      if (signal.aborted) {
        await markBatchCancelled(batchId, config);
        return;
      }
      if (step) await step(`Waiting for ${config.provider} Batch API (${externalBatchId})`);
      try {
        if (config.provider === AiProvider.ANTHROPIC) pollState = await pollAnthropicBatch(config, externalBatchId, signal);
        else if (config.provider === AiProvider.OPENAI) pollState = await pollOpenAiBatch(config, externalBatchId, signal);
        else if (config.provider === AiProvider.MISTRAL) pollState = await pollMistralBatch(config, externalBatchId, signal);
        else throw new Error(`Provider ${config.provider} does not support Cloud Batch API.`);
      } catch (error) {
        if (signal.aborted) {
          await markBatchCancelled(batchId, config);
          return;
        }
        if (!isTransientBatchError(error)) throw error;
      }

      if (pollState.state !== "processing") break;
      await sleep(delay, signal).catch(async () => {
        await markBatchCancelled(batchId, config);
      });
      if (signal.aborted) return;
      delay = Math.min(delay + 2_500, 30_000);
    }

    if (pollState.state === "cancelled") {
      await markBatchCancelled(batchId, config, [pollState.outputFileId, pollState.errorFileId]);
      return;
    }

    if (pollState.state === "failed") {
      await prisma.aiBatchItem.updateMany({
        where: { batchId, status: { in: ["PENDING", "RUNNING"] } },
        data: { status: "FAILED", error: pollState.error ?? "Cloud batch failed.", finishedAt: new Date() },
      });
      await cleanupProviderFiles(config, config.provider, [inputFileId, pollState.outputFileId, pollState.errorFileId]);
      await finalizeBatchStatus(batchId, false, pollState.error ?? "Cloud batch failed.");
      return;
    }

    // Fetch & apply results
    let results: BatchItemResult[] = [];
    if (config.provider === AiProvider.ANTHROPIC) {
      results = await fetchAnthropicBatchResults(config, externalBatchId, signal);
    } else if (config.provider === AiProvider.OPENAI) {
      results = await fetchOpenAiBatchResults(config, { outputFileId: pollState.outputFileId, errorFileId: pollState.errorFileId }, signal);
      await cleanupOpenAiBatchFiles(config, [inputFileId, pollState.outputFileId, pollState.errorFileId]);
    } else if (config.provider === AiProvider.MISTRAL) {
      results = await fetchMistralBatchResults(config, { outputFileId: pollState.outputFileId, errorFileId: pollState.errorFileId }, signal);
      await cleanupMistralBatchFiles(config, [inputFileId, pollState.outputFileId, pollState.errorFileId]);
    }

    const byCustomId = new Map(requests.map((r) => [r.customId, r]));
    for (const res of results) {
      const req = byCustomId.get(res.customId);
      if (!req) continue;
      if (res.ok) {
        recordUsage({
          task,
          provider: config.provider,
          model: res.model || config.model || "",
          input: res.tokens.input,
          output: res.tokens.output,
        });
        try {
          const storedResult = await onItemSuccess(req.itemKey, res.text);
          await prisma.aiBatchItem.updateMany({
            where: { batchId, customId: res.customId },
            data: { status: "SUCCEEDED", result: storedResult, error: null, finishedAt: new Date() },
          });
        } catch (error) {
          await prisma.aiBatchItem.updateMany({
            where: { batchId, customId: res.customId },
            data: { status: "FAILED", error: safeBatchErrorMessage(error, config.model ?? ""), finishedAt: new Date() },
          });
        }
      } else {
        await prisma.aiBatchItem.updateMany({
          where: { batchId, customId: res.customId },
          data: { status: "FAILED", error: res.error, finishedAt: new Date() },
        });
      }
    }

    // Any item not returned in results is marked failed so it can be retried.
    await prisma.aiBatchItem.updateMany({
      where: { batchId, status: { in: ["PENDING", "RUNNING"] } },
      data: { status: "FAILED", error: "The cloud batch returned no result for this item.", finishedAt: new Date() },
    });

    await finalizeBatchStatus(batchId, false);
  } catch (error) {
    if (signal.aborted) {
      await markBatchCancelled(batchId, config);
      return;
    }
    await failActiveBatch(batchId, error, config.model ?? "");
    throw error;
  }
}

/**
 * Called at startup: marks interrupted queue batches as PARTIAL/FAILED (preserving
 * succeeded items so Retry failed works), and returns any in-flight cloud batches
 * that should resume polling.
 */
export async function recoverInterruptedBatches(): Promise<{ id: string; kind: BatchKind }[]> {
  const interrupted = await prisma.aiBatch.findMany({
    where: {
      OR: [
        { mode: "queue", status: { in: ["QUEUED", "RUNNING", "SUBMITTED"] } },
        { mode: "cloud_batch", status: { in: ["QUEUED", "RUNNING", "SUBMITTED"] }, externalBatchId: null },
      ],
    },
    select: { id: true, mode: true },
  });
  for (const batch of interrupted) {
    try {
      await prisma.aiBatchItem.updateMany({
        where: { batchId: batch.id, status: "RUNNING" },
        data: { status: "FAILED", error: "Casefile Jobs restarted before this item finished.", finishedAt: new Date() },
      });
      await prisma.aiBatchItem.updateMany({
        where: { batchId: batch.id, status: "PENDING" },
        data: { status: "FAILED", error: "Casefile Jobs restarted before this item started.", finishedAt: new Date() },
      });
      const reason =
        batch.mode === "cloud_batch"
          ? "Casefile Jobs restarted before this batch was submitted. Retry failed items to continue."
          : "Casefile Jobs restarted before this batch finished. Retry failed items to continue.";
      await finalizeBatchStatus(batch.id, false, reason);
    } catch (error) {
      logServerError(`recover batch ${batch.id}`, error);
    }
  }

  const inflightCloud = await prisma.aiBatch.findMany({
    where: { mode: "cloud_batch", status: { in: ["SUBMITTED", "RUNNING"] }, externalBatchId: { not: null } },
    select: { id: true, kind: true },
  });
  return inflightCloud.map((b) => ({ id: b.id, kind: b.kind as BatchKind }));
}
