import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { withDbRetry } from "@/lib/db-retry";
import { breakdownOf, type PostingFit } from "@/lib/fit";
import type { FoundPosting } from "@/lib/job-search/search";
import { byBestFit, coverageOf } from "@/lib/posting-coverage";
import { resolveCanonicalPosting } from "@/lib/postings";
import { prisma } from "@/lib/prisma";

// Scores kept per posting and profile (#208, E25-5): from Score in Positions, or the job agent.

/** Keeps a posting's score on its canonical shown posting, replacing an older one. */
export async function saveScore(posting: Pick<FoundPosting, "source" | "externalId">, fit: PostingFit, scoredWith: string, profileId: string): Promise<void> {
  const canonical = await resolveCanonicalPosting(posting);
  const ref = canonical ? { source: canonical.source, externalId: canonical.externalId } : { source: posting.source, externalId: posting.externalId };
  const where = { source_externalId_profileId: { ...ref, profileId } };
  // A score without a breakdown (one written in Claude chat) clears the one before.
  const data = { score: fit.score, reasons: fit.reasons, redFlags: fit.redFlags, breakdown: fit.breakdown ?? Prisma.DbNull, scoredWith };
  // The score was paid for: a database that's briefly away mustn't lose it.
  await withDbRetry(() => prisma.postingScore.upsert({ where, create: { ...ref, profileId, ...data }, update: data }));
}

/**
 * The profile a posting fits best (E32-2): the best coverage of its scores,
 * the first profile on a tie; null when it wasn't scored.
 */
export async function bestProfileFor(posting: Pick<FoundPosting, "source" | "externalId">): Promise<string | null> {
  const canonical = await resolveCanonicalPosting(posting);
  const ref = canonical ? { source: canonical.source, externalId: canonical.externalId } : { source: posting.source, externalId: posting.externalId };
  const rows = await prisma.postingScore.findMany({
    where: ref,
    orderBy: [{ profile: { sort: "asc" } }, { profileId: "asc" }],
    select: { profileId: true, breakdown: true },
  });
  return rows.map((row) => ({ id: row.profileId, coverage: coverageOf({ breakdown: breakdownOf(row.breakdown) }), at: 0 })).sort(byBestFit)[0]?.id ?? null;
}
