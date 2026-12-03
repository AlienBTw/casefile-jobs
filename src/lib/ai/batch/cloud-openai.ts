import "server-only";

import OpenAI, { toFile } from "openai";

import type { AiConfig } from "@/lib/ai/config";
import { AiError } from "@/lib/ai/errors";
import { apiAddress } from "@/lib/ai/providers/servers";
import { keyGuardedFetch } from "@/lib/ai/providers/guarded-fetch";
import { timedFetch } from "@/lib/ai/providers/timed-fetch";
import { parseJsonl, withJsonSchemaText } from "./schema-text";
import type { BatchItemResult, BatchPromptRequest, CloudBatchPollState } from "./types";

const THINKING_TOKENS = 12_000;

export type OpenAiClientLike = {
  files: Pick<OpenAI["files"], "create" | "content" | "delete">;
  batches: Pick<OpenAI["batches"], "create" | "retrieve" | "cancel">;
};

function createOpenAiBatchClient(config: Pick<AiConfig, "baseUrl" | "apiKey" | "timeoutMs">): OpenAiClientLike {
  if (!config.apiKey) throw AiError.config("Add your OpenAI API key in Settings → AI provider first.");
  return new OpenAI({
    baseURL: apiAddress(config.baseUrl),
    apiKey: config.apiKey,
    timeout: config.timeoutMs,
    maxRetries: 1,
    fetch: keyGuardedFetch(timedFetch(config.timeoutMs)),
  });
}

type OpenAiBatchLine = {
  custom_id: string;
  method: "POST";
  url: "/v1/chat/completions";
  body: {
    model: string;
    messages: { role: "system" | "user" | "assistant"; content: string }[];
    max_completion_tokens: number;
    response_format?: { type: "json_object" };
  };
};

type OpenAiBatchOutputLine = {
  custom_id: string;
  response?: {
    status_code?: number;
    body?: {
      model?: string;
      choices?: { message?: { content?: string | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      error?: { message?: string; type?: string };
    };
  } | null;
  error?: { code?: string; message?: string } | null;
};

export async function submitOpenAiBatch(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "model" | "timeoutMs">,
  requests: readonly BatchPromptRequest[],
  signal?: AbortSignal,
  client: OpenAiClientLike = createOpenAiBatchClient(config),
): Promise<{ externalBatchId: string; inputFileId: string }> {
  if (!config.model) throw AiError.config("Choose an OpenAI model in Settings → AI provider first.");
  const model = config.model;
  const jsonl = requests
    .map((req): OpenAiBatchLine => {
      const systemContent = req.jsonSchema ? withJsonSchemaText(req.system, req.jsonSchema) : req.system;
      return {
        custom_id: req.customId,
        method: "POST",
        url: "/v1/chat/completions",
        body: {
          model,
          messages: [{ role: "system", content: systemContent }, ...req.messages],
          max_completion_tokens: req.maxTokens + THINKING_TOKENS,
          ...(req.jsonSchema ? { response_format: { type: "json_object" } } : {}),
        },
      };
    })
    .map((line) => JSON.stringify(line))
    .join("\n");

  const file = await toFile(Buffer.from(jsonl, "utf8"), "batch-input.jsonl", { type: "application/jsonl" });
  const uploaded = await client.files.create({ file, purpose: "batch" }, { signal });
  try {
    const batch = await client.batches.create(
      {
        input_file_id: uploaded.id,
        endpoint: "/v1/chat/completions",
        completion_window: "24h",
      },
      { signal },
    );
    return { externalBatchId: batch.id, inputFileId: uploaded.id };
  } catch (error) {
    await cleanupOpenAiBatchFiles(config, [uploaded.id], client);
    throw error;
  }
}

export async function pollOpenAiBatch(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "timeoutMs">,
  externalBatchId: string,
  signal?: AbortSignal,
  client: OpenAiClientLike = createOpenAiBatchClient(config),
): Promise<CloudBatchPollState> {
  const batch = await client.batches.retrieve(externalBatchId, { signal });
  if (batch.status === "completed") {
    return { state: "ended", outputFileId: batch.output_file_id ?? null, errorFileId: batch.error_file_id ?? null };
  }
  if (batch.status === "cancelled") {
    return { state: "cancelled", outputFileId: batch.output_file_id ?? null, errorFileId: batch.error_file_id ?? null };
  }
  if (batch.status === "failed" || batch.status === "expired") {
    return {
      state: "failed",
      outputFileId: batch.output_file_id ?? null,
      errorFileId: batch.error_file_id ?? null,
      error: batch.status === "expired" ? "The OpenAI batch expired after 24 hours." : "The OpenAI batch failed.",
    };
  }
  return { state: "processing" };
}

export async function cancelOpenAiBatch(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "timeoutMs">,
  externalBatchId: string,
  signal?: AbortSignal,
  client: OpenAiClientLike = createOpenAiBatchClient(config),
): Promise<void> {
  await client.batches.cancel(externalBatchId, { signal });
}

export async function fetchOpenAiBatchResults(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "model" | "timeoutMs">,
  fileIds: { outputFileId?: string | null; errorFileId?: string | null },
  signal?: AbortSignal,
  client: OpenAiClientLike = createOpenAiBatchClient(config),
): Promise<BatchItemResult[]> {
  const results: BatchItemResult[] = [];
  const readFileLines = async (fileId: string): Promise<OpenAiBatchOutputLine[]> => {
    const res = await client.files.content(fileId, { signal });
    const text = await res.text();
    return parseJsonl<OpenAiBatchOutputLine>(text);
  };

  if (fileIds.outputFileId) {
    for (const line of await readFileLines(fileIds.outputFileId)) {
      const status = line.response?.status_code ?? 0;
      const content = line.response?.body?.choices?.[0]?.message?.content;
      if (status >= 200 && status < 300 && typeof content === "string") {
        const usage = line.response?.body?.usage;
        results.push({
          customId: line.custom_id,
          ok: true,
          text: content,
          tokens: { input: usage?.prompt_tokens ?? null, output: usage?.completion_tokens ?? null },
          model: line.response?.body?.model || config.model || "",
        });
      } else {
        const retryable = status === 429 || status >= 500;
        results.push({
          customId: line.custom_id,
          ok: false,
          error: retryable ? "The AI provider was busy. Try retrying failed items." : "The AI provider couldn't process this item.",
          retryable,
        });
      }
    }
  }

  if (fileIds.errorFileId) {
    const seen = new Set(results.map((r) => r.customId));
    for (const line of await readFileLines(fileIds.errorFileId)) {
      if (seen.has(line.custom_id)) continue;
      const status = line.response?.status_code ?? 0;
      const retryable = status === 429 || status >= 500;
      results.push({
        customId: line.custom_id,
        ok: false,
        error: retryable ? "The AI provider was busy. Try retrying failed items." : "The AI provider couldn't process this item.",
        retryable,
      });
    }
  }

  return results;
}

/** Best-effort deletion of temporary batch JSONL files from OpenAI's servers. */
export async function cleanupOpenAiBatchFiles(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "timeoutMs">,
  fileIds: readonly (string | null | undefined)[],
  client: OpenAiClientLike = createOpenAiBatchClient(config),
): Promise<void> {
  for (const id of fileIds) {
    if (!id) continue;
    await client.files.delete(id).catch(() => undefined);
  }
}
