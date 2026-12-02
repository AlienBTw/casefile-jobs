import "server-only";

import Anthropic from "@anthropic-ai/sdk";

import type { AiConfig } from "@/lib/ai/config";
import { AiError } from "@/lib/ai/errors";
import { keyGuardedFetch } from "@/lib/ai/providers/guarded-fetch";
import { timedFetch } from "@/lib/ai/providers/timed-fetch";
import { withJsonSchemaText } from "./schema-text";
import type { BatchItemResult, BatchPromptRequest, CloudBatchPollState } from "./types";

const THINKING_TOKENS = 12_000;

export type AnthropicClientLike = Pick<Anthropic, "messages">;

export function createAnthropicBatchClient(config: Pick<AiConfig, "baseUrl" | "apiKey" | "timeoutMs">): AnthropicClientLike {
  if (!config.apiKey) throw AiError.config("Add your Anthropic API key in Settings → AI provider first.");
  return new Anthropic({
    apiKey: config.apiKey,
    baseURL: config.baseUrl,
    timeout: config.timeoutMs,
    maxRetries: 1,
    fetch: keyGuardedFetch(timedFetch(config.timeoutMs)),
    defaultHeaders: { "X-Api-Key": config.apiKey, Authorization: null },
  });
}

export async function submitAnthropicBatch(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "model" | "timeoutMs">,
  requests: readonly BatchPromptRequest[],
  signal?: AbortSignal,
  client: AnthropicClientLike = createAnthropicBatchClient(config),
): Promise<{ externalBatchId: string }> {
  if (!config.model) throw AiError.config("Choose an Anthropic model in Settings → AI provider first.");
  const model = config.model;
  const batch = await client.messages.batches.create(
    {
      requests: requests.map((req) => ({
        custom_id: req.customId,
        params: {
          model,
          max_tokens: req.maxTokens + THINKING_TOKENS,
          system: req.jsonSchema ? withJsonSchemaText(req.system, req.jsonSchema) : req.system,
          messages: req.messages,
        },
      })),
    },
    { signal },
  );
  return { externalBatchId: batch.id };
}

export async function pollAnthropicBatch(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "timeoutMs">,
  externalBatchId: string,
  signal?: AbortSignal,
  client: AnthropicClientLike = createAnthropicBatchClient(config),
): Promise<CloudBatchPollState> {
  const batch = await client.messages.batches.retrieve(externalBatchId, undefined, { signal });
  if (batch.processing_status === "ended") {
    const cancelled = Boolean(batch.cancel_initiated_at) && batch.request_counts.canceled > 0 && batch.request_counts.succeeded === 0;
    return { state: cancelled ? "cancelled" : "ended" };
  }
  return { state: "processing" };
}

export async function cancelAnthropicBatch(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "timeoutMs">,
  externalBatchId: string,
  signal?: AbortSignal,
  client: AnthropicClientLike = createAnthropicBatchClient(config),
): Promise<void> {
  await client.messages.batches.cancel(externalBatchId, undefined, { signal });
}

export async function fetchAnthropicBatchResults(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "model" | "timeoutMs">,
  externalBatchId: string,
  signal?: AbortSignal,
  client: AnthropicClientLike = createAnthropicBatchClient(config),
): Promise<BatchItemResult[]> {
  const results: BatchItemResult[] = [];
  const decoder = await client.messages.batches.results(externalBatchId, undefined, { signal });
  for await (const entry of decoder) {
    if (entry.result.type === "succeeded") {
      const msg = entry.result.message;
      const text = msg.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
      const usage = msg.usage as Partial<Anthropic.Usage> | undefined;
      const inputBase = usage?.input_tokens ?? null;
      const input =
        inputBase === null ? null : inputBase + (usage?.cache_creation_input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0);
      results.push({
        customId: entry.custom_id,
        ok: true,
        text,
        tokens: { input, output: usage?.output_tokens ?? null },
        model: msg.model || config.model || "",
      });
    } else if (entry.result.type === "canceled") {
      results.push({ customId: entry.custom_id, ok: false, error: "Cancelled.", retryable: false });
    } else if (entry.result.type === "expired") {
      results.push({ customId: entry.custom_id, ok: false, error: "The cloud batch expired before this item finished.", retryable: true });
    } else {
      const errType = entry.result.error?.error?.type ?? "provider_error";
      const retryable = errType === "rate_limit_error" || errType === "overloaded_error" || errType === "api_error";
      results.push({
        customId: entry.custom_id,
        ok: false,
        error: retryable ? "The AI provider was busy. Try retrying failed items." : "The AI provider couldn't process this item.",
        retryable,
      });
    }
  }
  return results;
}
