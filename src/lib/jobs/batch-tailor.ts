import "server-only";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { runConcurrentQueue } from "@/lib/ai/batch/local-queue";
import { executeQueueBatch, failActiveBatch, markBatchCancelled, registerBatchController } from "@/lib/ai/batch/runner";
import { AiError } from "@/lib/ai/errors";
import { createBatchApplication } from "@/lib/application-create";
import { ConnectorProfileError, requireLiveProfile } from "@/lib/connector/grant";
import { withDbRetry } from "@/lib/db-retry";
import { listingKey } from "@/lib/group-resumes";
import { fullText } from "@/lib/job-search/find";
import { foundPostingSchema, postingText, type FoundPosting } from "@/lib/job-search/search";
import { postingLanguageOf, type GroupableOffer } from "@/lib/posting-groups";
import { canonicalFoundPosting, storePosting } from "@/lib/postings";
import { prisma } from "@/lib/prisma";
import { profileIdOr } from "@/lib/profiles";
import { DOCUMENTS_TO_WRITE } from "@/lib/settings";
import { loadSettings } from "@/lib/settings-data";

import { readPostingJob, type ReadPostingResult } from "./read-posting";
import { defineJob, type JobContext } from "./runner";
import { sharedResumeFor, type DraftListing } from "./tailor-group-resume";
import { writeDocumentsJob, type WriteDocumentsResult } from "./write-documents";

const batchTailorItemInputSchema = z.object({
  posting: foundPostingSchema,
  profileId: z.string().min(1).optional(),
  write: z.enum(DOCUMENTS_TO_WRITE).default("both"),
});

/** What an item's AI calls gave, kept until its application is saved, so a retry doesn't pay for them again. */
const paid = new Map<string, { profileId: string; reading?: ReadPostingResult; written?: { documents: WriteDocumentsResult; groupResumeId: string | null } }>();

const NOTHING_WRITTEN: WriteDocumentsResult = { resume: [], resumeWith: "", letter: [], letterWith: "" };

type Prepared =
  | { applicationId: string; postingId: string }
  | { applicationId: null; postingId: string; target: FoundPosting; posting: string; profileId: string; reading: ReadPostingResult; listing: DraftListing };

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
      const contextFor = (itemSignal: AbortSignal): JobContext => ({ id: jobId, signal: itemSignal, step: async () => {} });

      // A chosen profile must still exist, at every step: a draft written
      // from another one is wrong. Only a batch with no choice uses the first.
      const profileFor = async (chosen: string | null | undefined) => (chosen ? requireLiveProfile(chosen, prisma) : profileIdOr(null));

      /** Stores and reads one posting; what's similar is only known once all are read. */
      const prepare = async ({ id, data }: (typeof items)[number], itemSignal: AbortSignal): Promise<Prepared> => {
        const target = await canonicalFoundPosting(data.posting);
        const text = !target.complete ? await fullText(target) : null;
        const stored = await storePosting(text ? { ...target, description: text, complete: true } : target);

        // Idempotency: if this posting already has a linked application, return it without creating a duplicate.
        const existing = await prisma.posting.findUnique({ where: { id: stored.id }, select: { applicationId: true } });
        if (existing?.applicationId) return { applicationId: existing.applicationId, postingId: stored.id };

        const description = text ?? target.description;
        const posting = postingText(text ? { ...target, description: text } : target);
        const profileId = await profileFor(data.profileId ?? batch.profileId);
        const kept = paid.get(id)?.profileId === profileId ? paid.get(id)! : { profileId };
        paid.set(id, kept);
        const reading =
          kept.reading ?? (await readPostingJob.run({ posting, profileId, scored: { source: target.source, externalId: target.externalId }, strict: true }, contextFor(itemSignal)));
        kept.reading = reading;

        const scored = reading.fit?.breakdown?.requirements;
        const requirements = scored?.length ? scored : reading.extracted.requirements;
        const offer: GroupableOffer = {
          id: listingKey(target),
          kind: "posting",
          title: target.title,
          company: reading.extracted.company ?? target.company,
          place: target.place,
          profileId,
          requirements: requirements.map((entry) => entry.text),
          skills: requirements.flatMap((entry) => entry.skill ?? []),
          description,
          ...(settings.docLanguage === "__posting" ? { language: postingLanguageOf(description) } : {}),
        };
        const member = {
          role: reading.extracted.role ?? target.title,
          company: offer.company,
          location: reading.extracted.location ?? target.place,
          mode: reading.extracted.mode ?? "",
          postingText: posting,
          extracted: reading.extracted,
          match: reading.match,
          facts: [],
        };
        return { applicationId: null, postingId: stored.id, target, posting, profileId, reading, listing: { offer, member } };
      };

      const prepared = new Map<string, Prepared>();
      const unreadable = new Map<string, unknown>();
      await step(`Reading ${items.length} ${items.length === 1 ? "posting" : "postings"}`);
      await runConcurrentQueue(
        items.map((item) => ({ itemKey: item.itemKey, data: item })),
        {
          concurrency: batch.concurrency,
          poolKey,
          maxAttempts: 3,
          baseDelayMs: 1_500,
          signal: controller.signal,
          runItem: async (item, itemSignal) => {
            try {
              prepared.set(item.id, await prepare(item, itemSignal));
              unreadable.delete(item.id);
            } catch (error) {
              unreadable.set(item.id, error);
              throw error;
            }
          },
        },
      );
      const peers = [...prepared.values()].flatMap((entry) => (entry.applicationId === null ? [entry.listing] : []));

      await step(`Preparing ${items.length} drafts (concurrency ${batch.concurrency})`);

      await executeQueueBatch({
        batchId,
        concurrency: batch.concurrency,
        poolKey,
        signal: controller.signal,
        step,
        items,
        processItem: async ({ id, data }, itemSignal) => {
          try {
            // Read above; why it couldn't be is this item's error.
            const ready = prepared.get(id);
            if (!ready) throw unreadable.get(id) ?? new Error("The posting wasn't read.");
            if (ready.applicationId !== null) return { applicationId: ready.applicationId, postingId: ready.postingId, reused: true } as Prisma.InputJsonValue;

            const { target, posting, profileId, reading, postingId } = ready;
            await requireLiveProfile(profileId, prisma);
            const kept = paid.get(id) ?? { profileId };
            paid.set(id, kept);
            if (!kept.written) {
              const groupResumeId =
                data.write === "letter"
                  ? null
                  : await sharedResumeFor(ready.listing, { peers: peers.filter((peer) => peer.offer.profileId === profileId), signal: itemSignal });
              // With a shared resume, only the cover letter is this application's own.
              const write = groupResumeId ? (data.write === "resume" ? null : "letter") : data.write;
              const documents = write
                ? await writeDocumentsJob.run(
                    { readJobId: jobId, posting, extracted: reading.extracted, match: reading.match, tone: settings.defaultTone, note: "", write, profileId, strict: true },
                    contextFor(itemSignal),
                  )
                : NOTHING_WRITTEN;
              kept.written = { documents, groupResumeId };
            }
            const { documents, groupResumeId } = kept.written;

            const extracted = reading.extracted;
            const { id: applicationId, isNew } = await withDbRetry(() =>
              createBatchApplication({
                reading: { posting, ...reading },
                documents,
                groupResumeId,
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
                claim: { kind: "batch", postingId },
                profileId,
                strict: true,
              }),
            );
            paid.delete(id);

            return { applicationId, postingId, ...(isNew ? {} : { reused: true }) } as Prisma.InputJsonValue;
          } catch (error) {
            // As an AiError, the item keeps this message instead of a vague one.
            if (error instanceof ConnectorProfileError) throw AiError.config(error.message);
            throw error;
          }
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
