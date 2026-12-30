"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { action, ActionError } from "@/lib/action";
import { moveBack, removeArchived } from "@/lib/archive";
import { isAiUsable, loadAiConfig } from "@/lib/ai/config";
import { createAiBatch, getBatchView, markBatchCancelled, prepareRetryFailedItems, type BatchView } from "@/lib/ai/batch/runner";
import { resolveBatchPlan } from "@/lib/ai/batch/types";
import { AI_BATCH_MAX_ITEMS } from "@/lib/ai/provider-options";
import { isDesktopApp } from "@/lib/desktop";
import { handOffFoundPosting, handsOffToClaude, type LocalHandoff } from "@/lib/connector/handoff";
import { loadJobSearchConfig, portalSetup, savePortals } from "@/lib/job-search/config";
import { excludeKeywordsSchema } from "@/lib/job-search/excludes";
import { listingKey, setListingOptOut } from "@/lib/group-resumes";
import { fullText } from "@/lib/job-search/find";
import { foundPostingSchema, LIBRARY_SHOWS, LIBRARY_SORTS, POSTED_WITHIN, postingKey, searchQuerySchema, sourceIdSchema } from "@/lib/job-search/search";
import { batchScoreJob } from "@/lib/jobs/batch-score";
import { batchTailorJob } from "@/lib/jobs/batch-tailor";
import { cancelJob, findUnfinishedJobs, startJob } from "@/lib/jobs/runner";
import { scoreJobKey, scorePostingJob, scoreProfilesSchema } from "@/lib/jobs/score-posting";
import { levelsProblem, listProfiles, scoreLevelsProblem, type LevelsProblem } from "@/lib/profiles";
import { prisma } from "@/lib/prisma";
import { DOCUMENTS_TO_WRITE } from "@/lib/settings";
import { loadSettings } from "@/lib/settings-data";
import { countLibrary, libraryIds, listLibrary, markAllSeen, markSeen, rescanLibraryMerges, splitPosting } from "@/lib/library";
import { COVERS } from "@/lib/posting-coverage";
import { lookupPostingUrl } from "@/lib/posting-lookup";
import { removeSearch, retryPortal, runSearch, showMoreFor } from "@/lib/posting-searches";
import { canonicalFoundPosting, dismissPosting, resolveCanonicalPosting, savePosting, storePosting, unmarkPosting } from "@/lib/postings";
import { scoringProblem } from "@/lib/scoring";
import { loadScoringConfig } from "@/lib/scoring/config";

// Find jobs (E14-6). Each search is kept with what it found (E14-10).
// Postings come back from the screen as the search gave them, checked
// against the posting shape.

const postingRef = z.object({ source: sourceIdSchema, externalId: z.string().min(1).max(500) });
const searchId = z.string().min(1).max(100);

/** "I understand" under the Bundesagentur für Arbeit's note (#223), for a BA choice made before it, or by DOSSIER_JOBS_SOURCE. */
export const acceptArbeitsagenturNote = action(z.object({}), async () => {
  if (!portalSetup(await loadJobSearchConfig(), "ARBEITSAGENTUR")?.offered) throw new ActionError(`The Bundesagentur für Arbeit isn't offered on ${isDesktopApp() ? "this computer" : "this server"}.`);
  const acceptedAt = new Date().toISOString();
  await savePortals(({ portals, keys }) => {
    const current = portals.ARBEITSAGENTUR ?? { on: false, fields: {}, acceptedAt: null };
    return { portals: { ...portals, ARBEITSAGENTUR: { ...current, acceptedAt } }, keys };
  });
  return null;
});

/** "Search": asks the chosen source and keeps the search with what it found; gives its id, or what went wrong. */
export const runJobSearch = action(z.object({ query: searchQuerySchema }), ({ query }) => runSearch(query));

/** "Show more": the next page, added to the kept search. */
/** The library's filters as the screen sends them back (E22-5). */
const libraryFilters = z.object({
  tab: z.enum(["positions", "archive"]),
  show: z.enum(LIBRARY_SHOWS.map((option) => option.value) as [string, ...string[]]).transform((value) => value as (typeof LIBRARY_SHOWS)[number]["value"]),
  found: z.string().min(1).max(300).nullable(),
  portal: sourceIdSchema.nullable(),
  age: z.enum(POSTED_WITHIN.map((option) => option.value) as [string, ...string[]]).transform((value) => value as (typeof POSTED_WITHIN)[number]["value"]),
  covers: z.enum(COVERS).default("any"),
  fits: z.string().min(1).max(100).nullable().default(null),
  sort: z.enum(LIBRARY_SORTS).default("fit"),
  exclude: excludeKeywordsSchema.default([]),
  showDuplicates: z.boolean().default(false),
});

/** The tabs' counts, after one posting's state changed. */
export const loadLibraryCounts = action(z.object({ showDuplicates: z.boolean() }), (options) => countLibrary(prisma, options));

/** "Show more" in the library: its next page through the same filters. */
export const loadLibraryPage = action(z.object({ filters: libraryFilters, offset: z.number().int().min(0).max(100_000) }), async ({ filters, offset }) => {
  const { postings, more } = await listLibrary(filters, { offset });
  return { postings, more };
});

/** Opened: no longer new. */
export const markPostingsSeen = action(z.object({ postingIds: z.array(z.string().min(1).max(100)).max(200) }), async ({ postingIds }) => {
  await markSeen(postingIds);
  return null;
});

/** "Mark all as seen", for what the filters show. */
export const markAllPostingsSeen = action(z.object({ filters: libraryFilters }), async ({ filters }, { toast }) => {
  const count = await markAllSeen(filters);
  toast(count === 1 ? "1 posting marked as seen." : `${count} postings marked as seen.`);
  return { count };
});

const postingIds = z.array(z.string().min(1).max(100)).min(1).max(500);
const postingsCount = (count: number) => (count === 1 ? "1 posting" : `${count} postings`);

/** "Move back" in the Archive (E22-7), for one posting or those selected. */
export const moveBackPostings = action(z.object({ postingIds }), async ({ postingIds }, { toast }) => {
  const count = await moveBack(postingIds);
  toast(`${postingsCount(count)} moved back to Positions.`);
  return { count };
});

/** "Remove" in the Archive (E22-7), for one posting or those selected: no search brings them back. */
export const removeArchivedPostings = action(z.object({ postingIds }), async ({ postingIds }, { toast }) => {
  const count = await removeArchived(postingIds);
  toast(`${postingsCount(count)} removed. No search will bring ${count === 1 ? "it" : "them"} back.`);
  return { count };
});

/** "Remove all" in the Archive (E22-7): every posting its filters show, once the user confirmed. */
export const removeAllArchived = action(z.object({ filters: libraryFilters }), async ({ filters }, { toast }) => {
  if (filters.tab !== "archive") throw new ActionError("Only the Archive can be emptied.");
  const count = await removeArchived(await libraryIds(filters));
  toast(`${postingsCount(count)} removed. No search will bring them back.`);
  return { count };
});

/** "Not the same job" (E22-6): the postings merged into this one show on their own again. */
export const splitSameJob = action(z.object({ postingId: z.string().min(1).max(100) }), async ({ postingId }, { toast }) => {
  const count = await splitPosting(postingId);
  if (count === 0) throw new ActionError("That posting isn't shown as the same job as another.");
  toast(count === 1 ? "Shown apart. The other posting is in the list on its own." : `Shown apart. The ${count} other postings are in the list on their own.`);
  return { count };
});

/** "Rescan duplicates": re-keys companies if needed and groups matching listings. */
export const rescanDuplicatePostings = action(z.object({}).strict(), async (_input, { toast }) => {
  const count = await rescanLibraryMerges();
  toast(
    count === 0
      ? "No new duplicate listings found."
      : count === 1
        ? "Grouped 1 duplicate listing."
        : `Grouped ${count} duplicate listings.`,
  );
  return { count };
});

/** "Try again" on one portal that failed in a search (E22-4). */
export const retryPortalSearch = action(z.object({ searchId, portal: sourceIdSchema }), async ({ searchId, portal }) => {
  if (!(await retryPortal(searchId, portal))) throw new ActionError("That portal isn't waiting for another try.");
  return null;
});

export const showMorePostings = action(z.object({ searchId }), ({ searchId }) => showMoreFor(searchId));

/** Removes a kept search and what it found; saved postings stay. */
export const removeJobSearch = action(z.object({ id: searchId }), async ({ id }, { toast }) => {
  await removeSearch(id);
  toast("Search removed. Saved postings from it stay in Saved.");
  return null;
});

/** The whole text of a posting the search only gave the start of; null when it can't be had. */
export const loadFullText = action(z.object({ posting: foundPostingSchema }), async ({ posting }) => ({ text: await fullText(posting) }));

export const savePostingForLater = action(z.object({ posting: foundPostingSchema }), async ({ posting }, { toast }) => {
  const saved = await savePosting(posting);
  toast("Saved for later.");
  return { postingId: saved.id };
});

export const unsavePosting = action(postingRef, async (ref, { toast }) => {
  await unmarkPosting(ref, "saved");
  toast("Removed from Saved.");
  return null;
});

/** Dismiss: out of this and later searches. Says whether it was saved, so Undo can put it back. */
export const dismissFoundPosting = action(z.object({ posting: foundPostingSchema }), ({ posting }) => dismissPosting(posting));

/**
 * Takes a listing out of automatic grouping, so it gets a resume of its own,
 * or lets it be grouped again. Drafts that already exist keep their resume.
 */
export const setListingGrouping = action(postingRef.extend({ grouped: z.boolean() }), async ({ grouped, ...ref }) => {
  await setListingOptOut(listingKey(ref), !grouped);
  revalidatePath("/jobs");
  revalidatePath("/agent");
  return null;
});

/**
 * "Start application" (E14-8): keeps the posting with its whole text when it
 * can be had, for New application to open from its id.
 */
export const startApplicationFrom = action(z.object({ posting: foundPostingSchema }), async ({ posting }) => {
  const target = await canonicalFoundPosting(posting);
  const text = await fullText(target);
  const stored = await storePosting(text ? { ...target, description: text, complete: true } : target);
  return { postingId: stored.id };
});

/** Brings a dismissed posting back, into Saved again when it was there (Undo). */
export const restorePosting = action(postingRef.extend({ saved: z.boolean() }), async ({ saved, ...ref }) => {
  await unmarkPosting(ref, "dismissed", { saved });
  return null;
});

/**
 * "Score" (#208, E25-5): how well a posting fits one profile, or all of
 * them, in the background; a scoring under way is followed, not started
 * again. With the Claude connector on and no AI model of Casefile Jobs' own, a
 * Claude chat scores it instead (#221), unless Settings → Scoring chose another scoring model.
 */
export const startScoringPosting = action(
  z.object({ posting: foundPostingSchema, profiles: scoreProfilesSchema }),
  async ({ posting, profiles }): Promise<{ jobId: string } | { handoff: string | LocalHandoff } | { setLevels: LevelsProblem }> => {
    // Scoring waits until the profile's levels are chosen (E24-3): the browser says so, with a link there. With all of them, it waits for none.
    const waiting = await scoreLevelsProblem(profiles);
    if (waiting) return { setLevels: waiting };
    const scoring = await loadScoringConfig();
    const canonical = await canonicalFoundPosting(posting);
    if (scoring.scorer === "AI" && (await handsOffToClaude(await isAiUsable()))) return { handoff: await handOffFoundPosting(canonical, "score") };
    const problem = await scoringProblem(scoring);
    if (problem) throw new ActionError(problem);
    const key = scoreJobKey(canonical);
    const [unfinished] = await findUnfinishedJobs(key);
    return { jobId: unfinished?.id ?? (await startJob(scorePostingJob, { posting: canonical, profiles }, { key })) };
  },
);

const batchPostingsSchema = z
  .array(foundPostingSchema)
  .min(1, "Select at least one posting first.")
  .max(AI_BATCH_MAX_ITEMS, `Select at most ${AI_BATCH_MAX_ITEMS} postings per batch.`);

/** Starts a background batch to score many selected postings (JH-5 F5). */
export const startBatchScore = action(
  z.object({ postings: batchPostingsSchema, profiles: scoreProfilesSchema }).strict(),
  async ({ postings, profiles }): Promise<{ batch: BatchView } | { setLevels: LevelsProblem }> => {
    const waiting = await scoreLevelsProblem(profiles);
    if (waiting) return { setLevels: waiting };
    const scoring = await loadScoringConfig();
    const problem = await scoringProblem(scoring);
    if (problem) throw new ActionError(problem);

    const all = await listProfiles();
    const chosen = profiles === "all" ? all : [all.find((p) => p.id === profiles) ?? all[0]];
    const ready =
      profiles === "all"
        ? (await Promise.all(chosen.map(async (profile) => ((await levelsProblem(profile.id)) ? [] : [profile])))).flat()
        : chosen;
    const rawCanonicals = await Promise.all(postings.map((p) => canonicalFoundPosting(p)));
    const seenPostings = new Set<string>();
    const canonicals = rawCanonicals.filter((p) => {
      const k = postingKey(p);
      if (seenPostings.has(k)) return false;
      seenPostings.add(k);
      return true;
    });

    const items = canonicals.flatMap((posting) =>
      ready.map((profile) => ({
        itemKey: `${postingKey(posting)}:${profile.id}`,
        input: { posting, profileId: profile.id },
      })),
    );
    if (items.length === 0) throw new ActionError("No eligible postings or profiles to score.");
    if (items.length > AI_BATCH_MAX_ITEMS) {
      throw new ActionError(`Select at most ${AI_BATCH_MAX_ITEMS} posting-profile items per batch (currently ${items.length}).`);
    }

    const [aiConfig, settings] = await Promise.all([loadAiConfig(), loadSettings()]);
    const plan =
      scoring.scorer === "AI"
        ? resolveBatchPlan(aiConfig, settings, items.length)
        : { mode: "queue" as const, concurrency: settings.aiBatchHostedConcurrency };

    const batchId = await createAiBatch({
      kind: "score",
      provider: scoring.scorer === "AI" ? aiConfig.provider : scoring.scorer,
      mode: plan.mode,
      concurrency: plan.concurrency,
      profileId: ready.length === 1 ? ready[0].id : null,
      items,
    });
    const jobId = await startJob(batchScoreJob, { batchId }, { key: `ai-batch:${batchId}`, beside: plan.mode === "cloud_batch" });
    await prisma.aiBatch.update({ where: { id: batchId }, data: { jobId } });
    const batch = await getBatchView(batchId);
    if (!batch) throw new ActionError("Could not start the batch.");
    return { batch };
  },
);

/** Starts a background batch to tailor reviewable draft applications for many selected postings (JH-5 F5). */
export const startBatchTailor = action(
  z
    .object({
      postings: batchPostingsSchema,
      profileId: z.string().min(1).optional(),
      write: z.enum(DOCUMENTS_TO_WRITE).optional(),
    })
    .strict(),
  async ({ postings, profileId, write }): Promise<{ batch: BatchView }> => {
    if (!(await isAiUsable())) {
      throw new ActionError("Set up an AI provider in Settings → AI provider before preparing drafts.");
    }
    const rawCanonicals = await Promise.all(postings.map((p) => canonicalFoundPosting(p)));
    const seenPostings = new Set<string>();
    const canonicals = rawCanonicals.filter((p) => {
      const k = postingKey(p);
      if (seenPostings.has(k)) return false;
      seenPostings.add(k);
      return true;
    });
    const [aiConfig, settings] = await Promise.all([loadAiConfig(), loadSettings()]);
    const resolvedWrite = write ?? settings.documentsToWrite;
    // Tailoring runs extract -> tailor -> cover-letter per item via the concurrency-limited queue.
    const plan = resolveBatchPlan(aiConfig, { ...settings, aiBatchMode: "queue" }, canonicals.length);
    const batchId = await createAiBatch({
      kind: "tailor",
      provider: aiConfig.provider,
      mode: "queue",
      concurrency: plan.concurrency,
      profileId: profileId ?? null,
      items: canonicals.map((posting) => ({
        itemKey: postingKey(posting),
        input: { posting, ...(profileId ? { profileId } : {}), write: resolvedWrite },
      })),
    });
    const jobId = await startJob(batchTailorJob, { batchId }, { key: `ai-batch:${batchId}`, beside: false });
    await prisma.aiBatch.update({ where: { id: batchId }, data: { jobId } });
    const batch = await getBatchView(batchId);
    if (!batch) throw new ActionError("Could not start the batch.");
    return { batch };
  },
);

/** Reads the current status and per-item progress of an AI batch. */
export const getAiBatchStatus = action(z.object({ batchId: z.string().min(1).max(100) }).strict(), async ({ batchId }) => {
  const batch = await getBatchView(batchId);
  if (!batch) throw new ActionError("Batch not found.");
  return { batch };
});

/** Cancels a running or submitted AI batch. */
export const cancelAiBatchAction = action(z.object({ batchId: z.string().min(1).max(100) }).strict(), async ({ batchId }, { toast }) => {
  const existing = await prisma.aiBatch.findUnique({ where: { id: batchId }, select: { jobId: true, provider: true } });
  if (!existing) throw new ActionError("Batch not found.");
  if (existing.jobId) await cancelJob(existing.jobId);
  const loaded = await loadAiConfig().catch(() => undefined);
  const config = loaded && loaded.provider === existing.provider ? loaded : undefined;
  await markBatchCancelled(batchId, config);
  toast("Batch cancelled.");
  return { batch: await getBatchView(batchId) };
});

/** Retries only failed/cancelled items in a batch without resending succeeded items. */
export const retryAiBatchFailed = action(z.object({ batchId: z.string().min(1).max(100) }).strict(), async ({ batchId }) => {
  const existing = await prisma.aiBatch.findUnique({ where: { id: batchId }, select: { id: true, kind: true, mode: true, status: true } });
  if (!existing) throw new ActionError("Batch not found.");
  if (existing.status === "QUEUED" || existing.status === "SUBMITTED" || existing.status === "RUNNING") {
    throw new ActionError("This batch is already running.");
  }
  const unfinished = await findUnfinishedJobs(`ai-batch:${batchId}`);
  if (unfinished.length > 0) throw new ActionError("This batch is already running.");

  const count = await prepareRetryFailedItems(batchId);
  if (count === 0) throw new ActionError("There are no failed items to retry.");
  const def = existing.kind === "score" ? batchScoreJob : batchTailorJob;
  const jobId = await startJob(def, { batchId }, { key: `ai-batch:${batchId}`, beside: existing.mode === "cloud_batch" });
  await prisma.aiBatch.update({ where: { id: batchId }, data: { jobId } });
  const batch = await getBatchView(batchId);
  if (!batch) throw new ActionError("Could not retry the batch.");
  return { batch };
});

/** On-demand lookup (JH-17 Slice 2): finds, verifies, and saves a real posting URL when missing. */
export const lookupPostingLink = action(postingRef.strict(), async ({ source, externalId }, { toast }) => {
  const canonical = await resolveCanonicalPosting({ source, externalId });
  if (!canonical) throw new ActionError("That posting is no longer in your library.");
  if (canonical.url) return { found: true as const, url: canonical.url };

  const latestFind = await prisma.postingFind.findFirst({
    where: { postingId: canonical.id },
    orderBy: { foundAt: "desc" },
    select: { search: { select: { query: true } } },
  });
  const queryObj = latestFind?.search?.query as { country?: unknown } | undefined;
  const countryHint = typeof queryObj?.country === "string" ? queryObj.country : undefined;

  const result = await lookupPostingUrl({
    title: canonical.title,
    company: canonical.company,
    place: canonical.place,
    description: canonical.description,
    countryHint,
  });

  if (!result.ok) {
    return { found: false as const, message: result.message };
  }

  await prisma.$transaction([
    prisma.posting.update({ where: { id: canonical.id }, data: { url: result.url } }),
    prisma.agentCandidate.updateMany({
      where: { source: canonical.source, externalId: canonical.externalId, url: "" },
      data: { url: result.url },
    }),
  ]);
  revalidatePath("/jobs");
  revalidatePath("/agent");
  toast("Posting link saved.");
  return { found: true as const, url: result.url };
});
