import { describe, expect, it, vi } from "vitest";

import {
  cancelAnthropicBatch,
  fetchAnthropicBatchResults,
  pollAnthropicBatch,
  submitAnthropicBatch,
  type AnthropicClientLike,
} from "@/lib/ai/batch/cloud-anthropic";
import {
  cancelMistralBatch,
  cleanupMistralBatchFiles,
  fetchMistralBatchResults,
  pollMistralBatch,
  submitMistralBatch,
} from "@/lib/ai/batch/cloud-mistral";
import {
  cancelOpenAiBatch,
  cleanupOpenAiBatchFiles,
  fetchOpenAiBatchResults,
  pollOpenAiBatch,
  submitOpenAiBatch,
  type OpenAiClientLike,
} from "@/lib/ai/batch/cloud-openai";
import type { BatchPromptRequest } from "@/lib/ai/batch/types";

const sampleReq: BatchPromptRequest = {
  customId: "score-0",
  itemKey: "ADZUNA:123:prof-1",
  task: "score-posting",
  system: "You score postings.",
  messages: [{ role: "user", content: "Posting text" }],
  jsonSchema: { type: "object", properties: { score: { type: "number" } } },
  maxTokens: 1024,
};

describe("Anthropic batch adapter", () => {
  it("submits, polls, fetches results with cache tokens, and cancels", async () => {
    const create = vi.fn().mockResolvedValue({ id: "msgbatch_1" });
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce({ processing_status: "in_progress", cancel_initiated_at: null, request_counts: { canceled: 0, succeeded: 0 } })
      .mockResolvedValueOnce({ processing_status: "ended", cancel_initiated_at: null, request_counts: { canceled: 0, succeeded: 1 } });
    const cancel = vi.fn().mockResolvedValue({ id: "msgbatch_1" });
    const results = vi.fn().mockResolvedValue(
      (async function* () {
        yield {
          custom_id: "score-0",
          result: {
            type: "succeeded",
            message: {
              model: "claude-sonnet-5-5",
              content: [{ type: "text", text: '{"score":88}' }],
              usage: { input_tokens: 100, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 40 },
            },
          },
        };
        yield {
          custom_id: "score-1",
          result: { type: "errored", error: { error: { type: "rate_limit_error" } } },
        };
      })(),
    );

    const client = { messages: { batches: { create, retrieve, cancel, results } } } as unknown as AnthropicClientLike;
    const config = { baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-test", model: "claude-sonnet-5-5", timeoutMs: 10_000 };

    const sub = await submitAnthropicBatch(config, [sampleReq], undefined, client);
    expect(sub.externalBatchId).toBe("msgbatch_1");
    expect(create).toHaveBeenCalledTimes(1);

    expect((await pollAnthropicBatch(config, "msgbatch_1", undefined, client)).state).toBe("processing");
    expect((await pollAnthropicBatch(config, "msgbatch_1", undefined, client)).state).toBe("ended");

    const out = await fetchAnthropicBatchResults(config, "msgbatch_1", undefined, client);
    expect(out).toEqual([
      { customId: "score-0", ok: true, text: '{"score":88}', tokens: { input: 150, output: 40 }, model: "claude-sonnet-5-5" },
      { customId: "score-1", ok: false, error: "The AI provider was busy. Try retrying failed items.", retryable: true },
    ]);

    await cancelAnthropicBatch(config, "msgbatch_1", undefined, client);
    expect(cancel).toHaveBeenCalledWith("msgbatch_1", undefined, { signal: undefined });
  });
});

describe("OpenAI batch adapter", () => {
  it("uploads JSONL, creates batch, polls, parses output/error files, and deletes temp files", async () => {
    const filesCreate = vi.fn().mockResolvedValue({ id: "file-in-1" });
    const filesContent = vi.fn().mockImplementation(async (id: string) => ({
      text: async () =>
        id === "file-out-1"
          ? JSON.stringify({
              custom_id: "score-0",
              response: {
                status_code: 200,
                body: { model: "gpt-5", choices: [{ message: { content: '{"score":90}' } }], usage: { prompt_tokens: 80, completion_tokens: 20 } },
              },
            })
          : JSON.stringify({ custom_id: "score-1", response: { status_code: 429 } }),
    }));
    const filesDelete = vi.fn().mockResolvedValue({ deleted: true });
    const batchesCreate = vi.fn().mockResolvedValue({ id: "batch_openai_1" });
    const batchesRetrieve = vi
      .fn()
      .mockResolvedValueOnce({ status: "in_progress" })
      .mockResolvedValueOnce({ status: "completed", output_file_id: "file-out-1", error_file_id: "file-err-1" });
    const batchesCancel = vi.fn().mockResolvedValue({ id: "batch_openai_1", status: "cancelling" });

    const client: OpenAiClientLike = {
      files: { create: filesCreate, content: filesContent, delete: filesDelete },
      batches: { create: batchesCreate, retrieve: batchesRetrieve, cancel: batchesCancel },
    };
    const config = { baseUrl: "https://api.openai.com/v1", apiKey: "sk-openai-test", model: "gpt-5", timeoutMs: 10_000 };

    const sub = await submitOpenAiBatch(config, [sampleReq], undefined, client);
    expect(sub).toEqual({ externalBatchId: "batch_openai_1", inputFileId: "file-in-1" });
    const createdBatchLine = JSON.parse(String((await (filesCreate.mock.calls[0][0].file as File).text()).trim()));
    expect(createdBatchLine.body.max_completion_tokens).toBeGreaterThan(sampleReq.maxTokens);

    expect((await pollOpenAiBatch(config, "batch_openai_1", undefined, client)).state).toBe("processing");
    const done = await pollOpenAiBatch(config, "batch_openai_1", undefined, client);
    expect(done).toEqual({ state: "ended", outputFileId: "file-out-1", errorFileId: "file-err-1" });

    const results = await fetchOpenAiBatchResults(config, { outputFileId: "file-out-1", errorFileId: "file-err-1" }, undefined, client);
    expect(results).toEqual([
      { customId: "score-0", ok: true, text: '{"score":90}', tokens: { input: 80, output: 20 }, model: "gpt-5" },
      { customId: "score-1", ok: false, error: "The AI provider was busy. Try retrying failed items.", retryable: true },
    ]);

    await cleanupOpenAiBatchFiles(config, ["file-in-1", "file-out-1", "file-err-1"], client);
    expect(filesDelete).toHaveBeenCalledTimes(3);

    await cancelOpenAiBatch(config, "batch_openai_1", undefined, client);
    expect(batchesCancel).toHaveBeenCalledWith("batch_openai_1", { signal: undefined });
  });

  it("deletes uploaded JSONL file when OpenAI batch creation fails", async () => {
    const filesDelete = vi.fn(async () => ({ deleted: true }));
    const client = {
      files: {
        create: vi.fn(async () => ({ id: "orphan-file-1" })),
        content: vi.fn(),
        delete: filesDelete,
      },
      batches: {
        create: vi.fn(async () => {
          throw new Error("batch create failed");
        }),
        retrieve: vi.fn(),
        cancel: vi.fn(),
      },
    } as unknown as OpenAiClientLike;

    const config = { baseUrl: "https://api.openai.com/v1", apiKey: "sk-proj-123", model: "gpt-5", timeoutMs: 10_000 };
    await expect(submitOpenAiBatch(config, [sampleReq], undefined, client)).rejects.toThrow("batch create failed");
    expect(filesDelete).toHaveBeenCalledWith("orphan-file-1");
  });
});

describe("Mistral batch adapter", () => {
  it("submits via /files and /batch/jobs, polls, parses JSONL results, cancels, and cleans up", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = typeof url === "string" ? url : url.toString();
      if (target.endsWith("/files") && init?.method === "POST") {
        return new Response(JSON.stringify({ id: "mis-file-in" }), { status: 200 });
      }
      if (target.endsWith("/batch/jobs") && init?.method === "POST") {
        return new Response(JSON.stringify({ id: "mis-batch-1" }), { status: 200 });
      }
      if (target.endsWith("/batch/jobs/mis-batch-1")) {
        return new Response(JSON.stringify({ status: "SUCCESS", output_file: "mis-file-out", error_file: null }), { status: 200 });
      }
      if (target.endsWith("/files/mis-file-out/content")) {
        return new Response(
          JSON.stringify({
            custom_id: "score-0",
            response: {
              status_code: 200,
              body: {
                model: "mistral-small-2603",
                choices: [{ message: { content: [{ type: "text", text: '{"score":77}' }] } }],
                usage: { prompt_tokens: 50, completion_tokens: 15 },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (target.endsWith("/batch/jobs/mis-batch-1/cancel")) {
        return new Response("{}", { status: 200 });
      }
      if (init?.method === "DELETE") {
        return new Response("{}", { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });

    const config = { baseUrl: "https://api.mistral.ai/v1", apiKey: "mis-key", model: "mistral-small-2603", timeoutMs: 10_000 };
    const sub = await submitMistralBatch(config, [sampleReq], undefined, fetchMock as typeof fetch);
    expect(sub).toEqual({ externalBatchId: "mis-batch-1", inputFileId: "mis-file-in" });

    const polled = await pollMistralBatch(config, "mis-batch-1", undefined, fetchMock as typeof fetch);
    expect(polled).toEqual({ state: "ended", outputFileId: "mis-file-out", errorFileId: null });

    const out = await fetchMistralBatchResults(config, { outputFileId: "mis-file-out" }, undefined, fetchMock as typeof fetch);
    expect(out).toEqual([{ customId: "score-0", ok: true, text: '{"score":77}', tokens: { input: 50, output: 15 }, model: "mistral-small-2603" }]);

    await cancelMistralBatch(config, "mis-batch-1", undefined, fetchMock as typeof fetch);
    await cleanupMistralBatchFiles(config, ["mis-file-in", "mis-file-out"], fetchMock as typeof fetch);
    expect(fetchMock).toHaveBeenCalledWith("https://api.mistral.ai/v1/files/mis-file-in", expect.objectContaining({ method: "DELETE" }));
    expect(fetchMock).toHaveBeenCalledWith("https://api.mistral.ai/v1/files/mis-file-out", expect.objectContaining({ method: "DELETE" }));
  });

  it("deletes uploaded JSONL file when Mistral batch creation fails", async () => {
    const deleted: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = typeof url === "string" ? url : url.toString();
      if (target.endsWith("/files") && init?.method === "POST") {
        return new Response(JSON.stringify({ id: "mis-orphan-1" }), { status: 200 });
      }
      if (target.endsWith("/batch/jobs") && init?.method === "POST") {
        return new Response("bad request", { status: 400, statusText: "Bad Request" });
      }
      if (init?.method === "DELETE") {
        deleted.push(target);
        return new Response("{}", { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });

    const config = { baseUrl: "https://api.mistral.ai/v1", apiKey: "mis-key", model: "mistral-small-2603", timeoutMs: 10_000 };
    await expect(submitMistralBatch(config, [sampleReq], undefined, fetchMock as typeof fetch)).rejects.toThrow();
    expect(deleted).toEqual(["https://api.mistral.ai/v1/files/mis-orphan-1"]);
  });

  it("maps Mistral poll states, result lines, and cleanup misses", async () => {
    const config = { baseUrl: "https://api.mistral.ai/v1/", apiKey: "mis-key", model: "mistral-small-2603", timeoutMs: 10_000 };
    await expect(submitMistralBatch({ ...config, model: "" }, [sampleReq])).rejects.toThrow(/model/);
    await expect(pollMistralBatch({ ...config, apiKey: null }, "job")).rejects.toThrow(/API key/);

    const job = (status: string, output: string | null = "out", error: string | null = "err") =>
      new Response(JSON.stringify({ status, output_file: output, error_file: error }), { status: 200 });
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = typeof url === "string" ? url : url.toString();
      if (target.endsWith("/batch/jobs/cancelled")) return job("cancelled", null, null);
      if (target.endsWith("/batch/jobs/failed")) return job("FAILED");
      if (target.endsWith("/batch/jobs/timed")) return job("TIMEOUT_EXCEEDED");
      if (target.endsWith("/batch/jobs/queued")) return job("QUEUED");
      if (target.endsWith("/batch/jobs/bad%20id")) return new Response("no", { status: 404, statusText: "Not Found" });
      if (target.endsWith("/batch/jobs/nope/cancel")) return new Response("no", { status: 500, statusText: "Error" });
      if (target.endsWith("/cancel")) return new Response("conflict", { status: 409, statusText: "Conflict" });
      if (target.includes("/files/out/content")) {
        return new Response(
          [
            JSON.stringify({ custom_id: "ok", response: { status_code: 200, body: { model: "", choices: [{ message: { content: "plain" } }], usage: {} } } }),
            JSON.stringify({ custom_id: "empty", response: { status_code: 200, body: { choices: [{ message: { content: [{ type: "image" }] } }] } } }),
            JSON.stringify({ custom_id: "busy", response: { status_code: 429, body: { choices: [{ message: { content: "" } }] } } }),
            JSON.stringify({ custom_id: "down", response: { status_code: 503 } }),
          ].join("\n"),
          { status: 200 },
        );
      }
      if (target.includes("/files/err/content")) {
        return new Response(
          [
            JSON.stringify({ custom_id: "ok", error: { message: "duplicate" } }),
            JSON.stringify({ custom_id: "late", response: { status_code: 500 } }),
            JSON.stringify({ custom_id: "hard", response: { status_code: 400 } }),
          ].join("\n"),
          { status: 200 },
        );
      }
      if (target.includes("/files/missing/content")) return new Response("gone", { status: 404, statusText: "Not Found" });
      if (init?.method === "DELETE") return new Response("no", { status: 500, statusText: "Error" });
      return new Response("not found", { status: 404, statusText: "Not Found" });
    });

    expect(await pollMistralBatch(config, "cancelled", undefined, fetchMock as typeof fetch)).toEqual({ state: "cancelled", outputFileId: null, errorFileId: null });
    expect(await pollMistralBatch(config, "failed", undefined, fetchMock as typeof fetch)).toMatchObject({ state: "failed", error: "The Mistral batch failed." });
    expect(await pollMistralBatch(config, "timed", undefined, fetchMock as typeof fetch)).toMatchObject({ state: "failed", error: "The Mistral batch timed out." });
    expect(await pollMistralBatch(config, "queued", undefined, fetchMock as typeof fetch)).toEqual({ state: "processing" });
    await expect(pollMistralBatch(config, "bad id", undefined, fetchMock as typeof fetch)).rejects.toThrow();

    const results = await fetchMistralBatchResults(config, { outputFileId: "out", errorFileId: "err" }, undefined, fetchMock as typeof fetch);
    expect(results).toEqual([
      { customId: "ok", ok: true, text: "plain", tokens: { input: null, output: null }, model: "mistral-small-2603" },
      { customId: "empty", ok: false, error: "The AI provider couldn't process this item.", retryable: false },
      { customId: "busy", ok: false, error: "The AI provider was busy. Try retrying failed items.", retryable: true },
      { customId: "down", ok: false, error: "The AI provider was busy. Try retrying failed items.", retryable: true },
      { customId: "late", ok: false, error: "The AI provider was busy. Try retrying failed items.", retryable: true },
      { customId: "hard", ok: false, error: "The AI provider couldn't process this item.", retryable: false },
    ]);
    await expect(fetchMistralBatchResults(config, { outputFileId: "missing" }, undefined, fetchMock as typeof fetch)).rejects.toThrow();
    expect(await fetchMistralBatchResults(config, {}, undefined, fetchMock as typeof fetch)).toEqual([]);

    await cancelMistralBatch(config, "cancelled", undefined, fetchMock as typeof fetch);
    await expect(cancelMistralBatch(config, "nope", undefined, fetchMock as typeof fetch)).rejects.toThrow();
    await cleanupMistralBatchFiles({ ...config, apiKey: null }, ["out"]);
    await cleanupMistralBatchFiles(config, [null, "out"], fetchMock as typeof fetch);

    const plain = { ...sampleReq, jsonSchema: undefined };
    const uploaded = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = typeof url === "string" ? url : url.toString();
      if (target.endsWith("/files") && init?.method === "POST") return new Response(JSON.stringify({ id: "file-plain" }), { status: 200 });
      if (target.endsWith("/batch/jobs")) return new Response(JSON.stringify({ id: "job-plain" }), { status: 200 });
      return new Response("{}", { status: 200 });
    });
    await expect(submitMistralBatch(config, [plain], undefined, uploaded as typeof fetch)).resolves.toEqual({ externalBatchId: "job-plain", inputFileId: "file-plain" });
  });
});
