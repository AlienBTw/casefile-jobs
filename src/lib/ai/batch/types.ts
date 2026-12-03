import { AiProvider } from "@/generated/prisma/enums";
import type { AiConfig } from "@/lib/ai/config";
import { AiError, toAiError } from "@/lib/ai/errors";
import type { Effort } from "@/lib/ai/provider";
import { AI_BATCH_CLOUD_MIN_ITEMS, AI_BATCH_CONCURRENCY_LIMITS, providerOption, type AiBatchMode } from "@/lib/ai/provider-options";
import type { TokenCount, UsageTask } from "@/lib/usage";

export type BatchKind = "score" | "tailor";
export type BatchRunMode = "cloud_batch" | "queue";
export type BatchStatus = "QUEUED" | "SUBMITTED" | "RUNNING" | "DONE" | "PARTIAL" | "FAILED" | "CANCELLED";
export type BatchItemStatus = "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED";

type BatchChatMessage = { role: "user" | "assistant"; content: string };

export type BatchPromptRequest = {
  customId: string;
  itemKey: string;
  task: UsageTask;
  system: string;
  messages: BatchChatMessage[];
  /** JSON schema object when structured output is requested. */
  jsonSchema?: Record<string, unknown>;
  schemaName?: string;
  maxTokens: number;
  effort?: Effort;
  temperature?: number;
};

export type BatchItemResult =
  | { customId: string; ok: true; text: string; tokens: TokenCount; model: string }
  | { customId: string; ok: false; error: string; retryable: boolean };

export type CloudBatchPollState = {
  state: "processing" | "ended" | "cancelled" | "failed";
  outputFileId?: string | null;
  errorFileId?: string | null;
  error?: string;
};

export type BatchPlan = {
  mode: BatchRunMode;
  concurrency: number;
  supportsCloudBatch: boolean;
  reason: string;
};

export type BatchSettingsSlice = {
  aiBatchMode: AiBatchMode;
  aiBatchLocalConcurrency: number;
  aiBatchHostedConcurrency: number;
};

/** True when `baseUrl` points at an official HTTPS API host. */
function isOfficialHttpsHost(baseUrl: string, expectedHost: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return parsed.protocol === "https:" && parsed.hostname === expectedHost;
  } catch {
    return false;
  }
}

/** Whether `config` supports an official, discounted Cloud Batch API. */
export function supportsCloudBatchApi(config: Pick<AiConfig, "provider" | "baseUrl" | "apiKey" | "apiKeyProblem">): boolean {
  if (!config.apiKey || config.apiKeyProblem) return false;
  if (config.provider === AiProvider.ANTHROPIC) return isOfficialHttpsHost(config.baseUrl, "api.anthropic.com");
  if (config.provider === AiProvider.MISTRAL) return isOfficialHttpsHost(config.baseUrl, "api.mistral.ai");
  if (config.provider === AiProvider.OPENAI) return isOfficialHttpsHost(config.baseUrl, "api.openai.com");
  return false;
}

/** Clamp concurrency within server-side safe bounds. */
export function clampConcurrency(local: boolean, requested: number): number {
  const bounds = local ? AI_BATCH_CONCURRENCY_LIMITS.local : AI_BATCH_CONCURRENCY_LIMITS.hosted;
  if (!Number.isFinite(requested)) return bounds.default;
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(requested)));
}

/** Resolves whether a batch runs via an official Cloud Batch API or the concurrency-limited queue. */
export function resolveBatchPlan(
  config: Pick<AiConfig, "provider" | "baseUrl" | "apiKey" | "apiKeyProblem">,
  settings: BatchSettingsSlice,
  itemCount: number,
): BatchPlan {
  const isLocal = providerOption(config.provider).local;
  const concurrency = clampConcurrency(isLocal, isLocal ? settings.aiBatchLocalConcurrency : settings.aiBatchHostedConcurrency);
  const cloudSupported = supportsCloudBatchApi(config);

  if (isLocal || !cloudSupported) {
    return {
      mode: "queue",
      concurrency,
      supportsCloudBatch: false,
      reason: isLocal ? "Local hardware queue" : "Provider uses concurrency queue",
    };
  }

  if (settings.aiBatchMode === "queue") {
    return {
      mode: "queue",
      concurrency,
      supportsCloudBatch: true,
      reason: "Immediate concurrency queue (Settings)",
    };
  }

  if (settings.aiBatchMode === "cloud_batch" || itemCount >= AI_BATCH_CLOUD_MIN_ITEMS) {
    return {
      mode: "cloud_batch",
      concurrency: 1,
      supportsCloudBatch: true,
      reason: "Official cloud Batch API (50% discount, async)",
    };
  }

  return {
    mode: "queue",
    concurrency,
    supportsCloudBatch: true,
    reason: `Immediate queue (under ${AI_BATCH_CLOUD_MIN_ITEMS} items)`,
  };
}

/** Safe, user-facing error message without leaking API keys or prompt payloads. */
export function safeBatchErrorMessage(error: unknown, model = ""): string {
  if (error instanceof AiError) return error.message;
  const mapped = toAiError(error, { model });
  return mapped.message;
}

/** True for transient errors (429, 5xx, timeout, unreachable) that deserve exponential backoff retry. */
export function isTransientBatchError(error: unknown): boolean {
  if (error instanceof AiError) {
    return error.kind === "rate-limited" || error.kind === "busy" || error.kind === "timeout" || error.kind === "unreachable";
  }
  const status = typeof error === "object" && error !== null && "status" in error ? Number((error as { status: unknown }).status) : NaN;
  if (status === 429 || (status >= 500 && status < 600)) return true;
  const mapped = toAiError(error, { model: "" });
  return mapped.kind === "rate-limited" || mapped.kind === "busy" || mapped.kind === "timeout" || mapped.kind === "unreachable";
}

/** Validated customId for cloud batch APIs (alphanumeric, _ and -, <= 64 chars). */
export function toBatchCustomId(index: number, prefix = "item"): string {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 20) || "item";
  return `${safePrefix}-${index}`.slice(0, 64);
}
