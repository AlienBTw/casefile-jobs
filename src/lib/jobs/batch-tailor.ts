import "server-only";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { executeQueueBatch, failActiveBatch, markBatchCancelled, registerBatchController } from "@/lib/ai/batch/runner";
import { createApplicationFromDocuments } from "@/lib/application-create";
import { fullText } from "@/lib/job-search/find";
import { foundPostingSchema, postingText } from "@/lib/job-search/search";
import { canonicalFoundPosting, storePosting } from "@/lib/postings";
import { prisma } from "@/lib/prisma";
import { profileIdOr } from "@/lib/profiles";
import { DOCUMENTS_TO_WRITE } from "@/lib/settings";
import { loadSettings } from "@/lib/settings-data";

import { readPostingJob } from "./read-posting";
import { defineJob } from "./runner";
import { writeDocumentsJob } from "./write-documents";

const batchTailorItemInputSchema = z.object({
  posting: foundPostingSchema,
  profileId: z.string().min(1).optional(),
  write: z.enum(DOCUMENTS_TO_WRITE).default("both"),
});

export const batchTailorJob = defineJob({
  type: "batch-tailor",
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
  async run({ batchId }, { id: jobId, step, signal }) {
    const controller = new AbortController();
    const unregister = registerBatchController(batchId, controller);
    const onAbort = () => controller.abort();
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      const batch = await prisma.aiBatch.findUniqueOrThrow({
        where: { id: batchId },
        include: { items: { where: { status: { in: ["PENDING", "RUNNING"] } }, orderBy: { createdAt: "asc" } } },
      });

      const items = batch.items.map((item) => ({
        id: item.id,
        itemKey: item.itemKey,
        data: batchTailorItemInputSchema.parse(item.input),
      }));

      if (items.length === 0) {
        const final = await prisma.aiBatch.findUniqueOrThrow({ where: { id: batchId } });
        return { batchId, status: final.status, succeeded: final.succeeded, failed: final.failed, total: final.total };
      }

      const settings = await loadSettings();
      const poolKey = batch.provider === "LOCAL" || batch.provider === "LMSTUDIO" ? "local" : "hosted";
      await step(`Preparing ${items.length} drafts (concurrency ${batch.concurrency})`);

      await executeQueueBatch({
        batchId,
        concurrency: batch.concurrency,
        poolKey,
        signal: controller.signal,
        step,
        items,
        processItem: async ({ data }, itemSignal) => {
          const target = await canonicalFoundPosting(data.posting);
          const text = !target.complete ? await fullText(target) : null;
          const stored = await storePosting(text ? { ...target, description: text, complete: true } : target);

          // Idempotency: if this posting already has a linked application, return it without creating a duplicate.
          const existing = await prisma.posting.findUnique({ where: { id: stored.id }, select: { applicationId: true } });
          if (existing?.applicationId) {
            return { applicationId: existing.applicationId, postingId: stored.id, reused: true } as Prisma.InputJsonValue;
          }

          const posting = postingText(text ? { ...target, description: text } : target);
          const profileId = await profileIdOr(data.profileId ?? batch.profileId);
          const itemContext = {
            id: jobId,
            signal: itemSignal,
            step: async () => {},
          };

          const reading = await readPostingJob.run(
            { posting, profileId, scored: { source: target.source, externalId: target.externalId } },
            itemContext,
          );
          const documents = await writeDocumentsJob.run(
            {
              readJobId: jobId,
              posting,
              extracted: reading.extracted,
              match: reading.match,
              tone: settings.defaultTone,
              note: "",
              write: data.write,
              profileId,
            },
            itemContext,
          );

          const extracted = reading.extracted;
          const applicationId = await createApplicationFromDocuments({
            reading: { posting, ...reading },
            documents,
            match: reading.match,
            details: {
              title: extracted.title ?? ([extracted.role, extracted.company].filter(Boolean).join(" · ") || target.title),
              company: extracted.company ?? target.company,
              role: extracted.role ?? target.title,
              location: extracted.location ?? target.place,
              mode: extracted.mode ?? "",
              salary: extracted.salary ?? target.salary,
              deadline: extracted.deadline ?? "",
            },
            postingUrl: target.url,
            tone: settings.defaultTone,
            note: "",
            claim: { kind: "connector", postingId: stored.id },
            profileId,
          });

          return { applicationId, postingId: stored.id } as Prisma.InputJsonValue;
        },
      });

      if (controller.signal.aborted) {
        await markBatchCancelled(batchId);
      }

      const final = await prisma.aiBatch.findUniqueOrThrow({ where: { id: batchId } });
      return { batchId, status: final.status, succeeded: final.succeeded, failed: final.failed, total: final.total };
    } catch (error) {
      if (controller.signal.aborted) {
        await markBatchCancelled(batchId);
        const final = await prisma.aiBatch.findUniqueOrThrow({ where: { id: batchId } });
        return { batchId, status: final.status, succeeded: final.succeeded, failed: final.failed, total: final.total };
      }
      await failActiveBatch(batchId, error);
      throw error;
    } finally {
      signal.removeEventListener("abort", onAbort);
      unregister();
    }
  },
});
