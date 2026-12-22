import "server-only";

import { toJSONSchema, z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { loadAiConfig } from "@/lib/ai/config";
import { validateJson } from "@/lib/ai/provider";
import { executeCloudPromptBatch, executeQueueBatch, failActiveBatch, markBatchCancelled, registerBatchController } from "@/lib/ai/batch/runner";
import { supportsCloudBatchApi, type BatchPromptRequest } from "@/lib/ai/batch/types";
import { buildScorePostingPrompt, factorsFrom, SCORE_POSTING_VERSION, scoreAnswerSchema } from "@/lib/ai/tasks/score-posting";
import { fitFromAnswers } from "@/lib/fit";
import { fullText } from "@/lib/job-search/find";
import { foundPostingSchema, postingKey, type FoundPosting } from "@/lib/job-search/search";
import { saveScore } from "@/lib/posting-scores";
import { canonicalFoundPosting } from "@/lib/postings";
import { prisma } from "@/lib/prisma";
import { loadPostingScorer, loadScoringProfile } from "@/lib/scoring";
import { postingLines } from "@/lib/scoring/posting-lines";

import { defineJob } from "./runner";

const batchScoreItemInputSchema = z.object({
  posting: foundPostingSchema,
  profileId: z.string().min(1),
});

export const batchScoreJob = defineJob({
  type: "batch-score",
  input: z.object({
    batchId: z.string().min(1),
  }),
  result: z.object({
    batchId: z.string(),
    status: z.string(),
    succeeded: z.number().int(),
    failed: z.number().int(),
    total: z.number().int(),
  }),
  async run({ batchId }, { step, signal }) {
    const controller = new AbortController();
    const unregister = registerBatchController(batchId, controller);
    const onAbort = () => controller.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    let activeConfig: Awaited<ReturnType<typeof loadAiConfig>> | undefined;

    try {
      const batch = await prisma.aiBatch.findUniqueOrThrow({
        where: { id: batchId },
        include: { items: { where: { status: { in: ["PENDING", "RUNNING"] } }, orderBy: { createdAt: "asc" } } },
      });

      const items = batch.items.map((item) => ({
        id: item.id,
        itemKey: item.itemKey,
        customId: item.customId,
        data: batchScoreItemInputSchema.parse(item.input),
      }));

      if (items.length === 0) {
        const final = await prisma.aiBatch.findUniqueOrThrow({ where: { id: batchId } });
        return { batchId, status: final.status, succeeded: final.succeeded, failed: final.failed, total: final.total };
      }

      if (batch.mode === "cloud_batch") {
        const config = await loadAiConfig();
        activeConfig = config;
        if (config.provider !== batch.provider || !supportsCloudBatchApi(config)) {
          throw new Error(
            config.provider !== batch.provider
              ? `AI provider changed from ${batch.provider} to ${config.provider}. Switch back to ${batch.provider} in Settings to retry, or cancel this batch.`
              : `Provider ${config.provider} does not support Cloud Batch API.`,
          );
        }
        const schemaJson = toJSONSchema(scoreAnswerSchema) as Record<string, unknown>;
        const prepared = new Map<string, { posting: FoundPosting; profileId: string; lines: string[] }>();
        const requests: BatchPromptRequest[] = [];

        // Answers name posting lines by number, so while a remote batch waits to be collected its postings keep
        // the text they were submitted with: no refetch, and no newer text from a posting they were merged into.
        const submittedPosting = async (submitted: FoundPosting): Promise<FoundPosting> => ({
          ...(await canonicalFoundPosting(submitted)),
          description: submitted.description,
          complete: submitted.complete,
        });

        // PENDING beside a remote batch is a Retry, which may have to submit again, so it needs full prompts.
        if (!batch.externalBatchId || batch.items.some((item) => item.status === "PENDING")) {
          await step(`Preparing ${items.length} postings for Cloud Batch`);
          const profileCache = new Map<string, Awaited<ReturnType<typeof loadScoringProfile>>>();
          for (const item of items) {
            if (controller.signal.aborted) break;
            let fullPosting: FoundPosting;
            if (batch.externalBatchId) {
              fullPosting = await submittedPosting(item.data.posting);
            } else {
              fullPosting = await canonicalFoundPosting(item.data.posting);
              if (!fullPosting.complete) {
                const fetched = await fullText(fullPosting);
                if (fetched) fullPosting = { ...fullPosting, description: fetched, complete: true };
              }
              // Persist resolved description so restart resume uses the exact text submitted.
              if (fullPosting.description !== item.data.posting.description) {
                await prisma.aiBatchItem.update({
                  where: { id: item.id },
                  data: { input: { posting: fullPosting, profileId: item.data.profileId } as Prisma.InputJsonValue },
                });
              }
            }
            const lines = postingLines(fullPosting.description);
            let profile = profileCache.get(item.data.profileId);
            if (!profile) {
              profile = await loadScoringProfile(item.data.profileId);
              profileCache.set(item.data.profileId, profile);
            }
            const prompt = buildScorePostingPrompt({ posting: fullPosting, lines, profile });
            prepared.set(item.itemKey, { posting: fullPosting, profileId: item.data.profileId, lines });
            requests.push({
              customId: item.customId,
              itemKey: item.itemKey,
              task: "score-posting",
              system: prompt.system,
              messages: [{ role: "user", content: prompt.userContent }],
              jsonSchema: schemaJson,
              schemaName: "posting_factors",
              maxTokens: 4096,
              effort: "low",
            });
          }
        } else {
          // Resumed cloud batch after restart: reconstruct lines & canonical postings without re-submitting.
          for (const item of items) {
            const posting = await submittedPosting(item.data.posting);
            prepared.set(item.itemKey, { posting, profileId: item.data.profileId, lines: postingLines(posting.description) });
            requests.push({
              customId: item.customId,
              itemKey: item.itemKey,
              task: "score-posting",
              system: "",
              messages: [],
              maxTokens: 4096,
            });
          }
        }

        await executeCloudPromptBatch({
          batchId,
          config,
          task: "score-posting",
          requests,
          signal: controller.signal,
          step,
          onItemSuccess: async (itemKey, text) => {
            const ctx = prepared.get(itemKey);
            if (!ctx) throw new Error("Missing prepared posting context.");
            const validated = validateJson(text, scoreAnswerSchema);
            if (!validated.ok) throw new Error(`Invalid JSON score response: ${validated.where}`);
            const factors = factorsFrom(validated.data, ctx.lines);
            const fit = fitFromAnswers(factors);
            await saveScore(ctx.posting, fit, SCORE_POSTING_VERSION, ctx.profileId);
            return { postingKey: postingKey(ctx.posting), profileId: ctx.profileId, score: fit.score } as Prisma.InputJsonValue;
          },
        });
      } else {
        const score = await loadPostingScorer();
        const profileCache = new Map<string, Awaited<ReturnType<typeof loadScoringProfile>>>();
        const poolKey = batch.provider === "LOCAL" || batch.provider === "LMSTUDIO" ? "local" : "hosted";
        await step(`Scoring ${items.length} items (concurrency ${batch.concurrency})`);
        await executeQueueBatch({
          batchId,
          concurrency: batch.concurrency,
          poolKey,
          signal: controller.signal,
          step,
          items,
          processItem: async ({ data }, itemSignal) => {
            const posting = await canonicalFoundPosting(data.posting);
            const description = !posting.complete ? ((await fullText(posting)) ?? posting.description) : posting.description;
            let profile = profileCache.get(data.profileId);
            if (!profile) {
              profile = await loadScoringProfile(data.profileId);
              profileCache.set(data.profileId, profile);
            }
            const { data: fit, scoredWith } = await score({ ...posting, description }, profile, itemSignal);
            await saveScore(posting, fit, scoredWith, data.profileId);
            return { postingKey: postingKey(posting), profileId: data.profileId, score: fit.score } as Prisma.InputJsonValue;
          },
        });
      }

      if (controller.signal.aborted) {
        await markBatchCancelled(batchId, activeConfig);
      }

      const final = await prisma.aiBatch.findUniqueOrThrow({ where: { id: batchId } });
      return { batchId, status: final.status, succeeded: final.succeeded, failed: final.failed, total: final.total };
    } catch (error) {
      if (controller.signal.aborted) {
        await markBatchCancelled(batchId, activeConfig);
        const final = await prisma.aiBatch.findUniqueOrThrow({ where: { id: batchId } });
        return { batchId, status: final.status, succeeded: final.succeeded, failed: final.failed, total: final.total };
      }
      await failActiveBatch(batchId, error, activeConfig?.model ?? "", activeConfig);
      throw error;
    } finally {
      signal.removeEventListener("abort", onAbort);
      unregister();
    }
  },
});
