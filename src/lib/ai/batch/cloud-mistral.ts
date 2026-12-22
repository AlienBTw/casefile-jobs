import "server-only";

import type { AiConfig } from "@/lib/ai/config";
import { AiError, toAiError } from "@/lib/ai/errors";
import { keyGuardedFetch } from "@/lib/ai/providers/guarded-fetch";
import { apiAddress } from "@/lib/ai/providers/servers";
import { timedFetch } from "@/lib/ai/providers/timed-fetch";
import { parseJsonl, withJsonSchemaText } from "./schema-text";
import type { BatchItemResult, BatchPromptRequest, CloudBatchPollState } from "./types";

type MistralFetch = typeof fetch;

function mistralFetch(timeoutMs: number, customFetch?: MistralFetch): MistralFetch {
  return customFetch ?? keyGuardedFetch(timedFetch(timeoutMs));
}

function baseOf(config: Pick<AiConfig, "baseUrl">): string {
  return apiAddress(config.baseUrl).replace(/\/+$/, "");
}

function authHeaders(apiKey: string | null): Record<string, string> {
  if (!apiKey) throw AiError.config("Add your Mistral API key in Settings → AI provider first.");
  return { Authorization: `Bearer ${apiKey}` };
}

/** Every 5xx counts as temporary, so polls and downloads are tried again. */
function httpError(res: Response, model: string): AiError {
  if (res.status >= 500) return AiError.of("busy", String(res.status));
  return toAiError({ status: res.status, message: res.statusText }, { model });
}

async function checkedJson<T>(res: Response, model: string): Promise<T> {
  if (!res.ok) throw httpError(res, model);
  return (await res.json()) as T;
}

type MistralBatchOutputLine = {
  custom_id: string;
  response?: {
    status_code?: number;
    body?: {
      model?: string;
      choices?: { message?: { content?: string | Array<{ type?: string; text?: string }> } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
  } | null;
  error?: { message?: string } | null;
};

function mistralAnswerText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((chunk: { type?: unknown; text?: unknown }) => (chunk?.type === "text" && typeof chunk.text === "string" ? [chunk.text] : []))
    .join("");
}

export async function submitMistralBatch(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "model" | "timeoutMs">,
  requests: readonly BatchPromptRequest[],
  signal?: AbortSignal,
  fetchImpl?: MistralFetch,
): Promise<{ externalBatchId: string; inputFileId: string }> {
  if (!config.model) throw AiError.config("Choose a Mistral model in Settings → AI provider first.");
  const model = config.model;
  const base = baseOf(config);
  const headers = authHeaders(config.apiKey);
  const doFetch = mistralFetch(config.timeoutMs, fetchImpl);

  const jsonl = requests
    .map((req) => ({
      custom_id: req.customId,
      body: {
        messages: [{ role: "system", content: req.jsonSchema ? withJsonSchemaText(req.system, req.jsonSchema) : req.system }, ...req.messages],
        max_tokens: req.maxTokens,
        ...(req.jsonSchema ? { response_format: { type: "json_object" } } : {}),
      },
    }))
    .map((line) => JSON.stringify(line))
    .join("\n");

  const form = new FormData();
  form.append("purpose", "batch");
  form.append("file", new Blob([jsonl], { type: "application/jsonl" }), "batch-input.jsonl");

  const uploadRes = await doFetch(`${base}/files`, {
    method: "POST",
    headers,
    body: form,
    signal,
  });
  const uploaded = await checkedJson<{ id: string }>(uploadRes, model);

  try {
    const jobRes = await doFetch(`${base}/batch/jobs`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        input_files: [uploaded.id],
        model,
        endpoint: "/v1/chat/completions",
      }),
      signal,
    });
    const job = await checkedJson<{ id: string }>(jobRes, model);
    return { externalBatchId: job.id, inputFileId: uploaded.id };
  } catch (error) {
    await cleanupMistralBatchFiles(config, [uploaded.id], fetchImpl);
    throw error;
  }
}

export async function pollMistralBatch(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "model" | "timeoutMs">,
  externalBatchId: string,
  signal?: AbortSignal,
  fetchImpl?: MistralFetch,
): Promise<CloudBatchPollState> {
  const base = baseOf(config);
  const headers = authHeaders(config.apiKey);
  const doFetch = mistralFetch(config.timeoutMs, fetchImpl);
  const res = await doFetch(`${base}/batch/jobs/${encodeURIComponent(externalBatchId)}`, { headers, signal });
  const job = await checkedJson<{ status: string; output_file?: string | null; error_file?: string | null }>(res, config.model ?? "");
  const status = job.status.toUpperCase();
  if (status === "SUCCESS") {
    return { state: "ended", outputFileId: job.output_file ?? null, errorFileId: job.error_file ?? null };
  }
  if (status === "CANCELLED") {
    return { state: "cancelled", outputFileId: job.output_file ?? null, errorFileId: job.error_file ?? null };
  }
  if (status === "FAILED" || status === "TIMEOUT_EXCEEDED") {
    return {
      state: "failed",
      outputFileId: job.output_file ?? null,
      errorFileId: job.error_file ?? null,
      error: status === "TIMEOUT_EXCEEDED" ? "The Mistral batch timed out." : "The Mistral batch failed.",
    };
  }
  return { state: "processing" };
}

export async function cancelMistralBatch(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "model" | "timeoutMs">,
  externalBatchId: string,
  signal?: AbortSignal,
  fetchImpl?: MistralFetch,
): Promise<void> {
  const base = baseOf(config);
  const headers = authHeaders(config.apiKey);
  const doFetch = mistralFetch(config.timeoutMs, fetchImpl);
  const res = await doFetch(`${base}/batch/jobs/${encodeURIComponent(externalBatchId)}/cancel`, {
    method: "POST",
    headers,
    signal,
  });
  if (!res.ok && res.status !== 409) {
    throw toAiError({ status: res.status, message: res.statusText }, { model: config.model ?? "" });
  }
}

export async function fetchMistralBatchResults(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "model" | "timeoutMs">,
  fileIds: { outputFileId?: string | null; errorFileId?: string | null },
  signal?: AbortSignal,
  fetchImpl?: MistralFetch,
): Promise<BatchItemResult[]> {
  const base = baseOf(config);
  const headers = authHeaders(config.apiKey);
  const doFetch = mistralFetch(config.timeoutMs, fetchImpl);
  const results: BatchItemResult[] = [];

  const readFile = async (fileId: string): Promise<MistralBatchOutputLine[]> => {
    const res = await doFetch(`${base}/files/${encodeURIComponent(fileId)}/content`, { headers, signal });
    if (!res.ok) throw httpError(res, config.model ?? "");
    return parseJsonl<MistralBatchOutputLine>(await res.text());
  };

  if (fileIds.outputFileId) {
    for (const line of await readFile(fileIds.outputFileId)) {
      const status = line.response?.status_code ?? 0;
      const text = mistralAnswerText(line.response?.body?.choices?.[0]?.message?.content);
      if (status >= 200 && status < 300 && text) {
        const usage = line.response?.body?.usage;
        results.push({
          customId: line.custom_id,
          ok: true,
          text,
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
    for (const line of await readFile(fileIds.errorFileId)) {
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

/** Best-effort deletion of temporary batch JSONL files from Mistral's servers. */
export async function cleanupMistralBatchFiles(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "timeoutMs">,
  fileIds: readonly (string | null | undefined)[],
  fetchImpl?: MistralFetch,
): Promise<void> {
  if (!config.apiKey) return;
  const base = baseOf(config);
  const headers = authHeaders(config.apiKey);
  const doFetch = mistralFetch(config.timeoutMs, fetchImpl);
  for (const id of fileIds) {
    if (!id) continue;
    await doFetch(`${base}/files/${encodeURIComponent(id)}`, { method: "DELETE", headers }).catch(() => undefined);
  }
}
