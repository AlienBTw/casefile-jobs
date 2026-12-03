import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { POSTED_WITHIN, searchQuerySchema, type PostedWithin, type SearchQuery } from "@/lib/job-search/search";
import { prisma } from "@/lib/prisma";

import { lockAgentSearches } from "./search-lock";

/** Clock-skew buffer applied when narrowing outbound queries and filtering fetched postings (15 minutes). */
export const WATERMARK_SKEW_BUFFER_MS = 15 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const STRICTNESS_ORDER: readonly PostedWithin[] = ["day", "3days", "week", "month", "any"];

export const watermarkKey = (searchId: string, portal: string): string => `${searchId}:${portal}`;

/**
 * Narrows `configured` `postedWithin` to the smallest `POSTED_WITHIN` bucket
 * covering `now - lastSuccessAt + bufferMs`, never widening past `configured`.
 * On a first run (`lastSuccessAt === null`), returns `configured`.
 */
export function narrowPostedWithin(
  configured: PostedWithin,
  lastSuccessAt: Date | null,
  now: Date,
  bufferMs = WATERMARK_SKEW_BUFFER_MS,
): PostedWithin {
  if (!lastSuccessAt) return configured;
  const elapsedMs = Math.max(0, now.getTime() - lastSuccessAt.getTime()) + bufferMs;
  const bucket = POSTED_WITHIN.find((option) => option.days !== null && option.days * DAY_MS >= elapsedMs)?.value ?? "any";
  return STRICTNESS_ORDER.indexOf(bucket) < STRICTNESS_ORDER.indexOf(configured) ? bucket : configured;
}

/**
 * True when a posting has a valid `postedAt` timestamp at or before `lastSuccessAt - bufferMs`.
 * Undated postings (`postedAt === null`) and first runs (`lastSuccessAt === null`) return false.
 */
export function isOlderThanWatermark(
  postedAt: string | Date | null,
  lastSuccessAt: Date | null,
  bufferMs = WATERMARK_SKEW_BUFFER_MS,
): boolean {
  if (!lastSuccessAt || !postedAt) return false;
  const ms = typeof postedAt === "string" ? Date.parse(postedAt) : postedAt.getTime();
  if (Number.isNaN(ms)) return false;
  return ms <= lastSuccessAt.getTime() - bufferMs;
}

export async function loadWatermarks(
  searchIds?: readonly string[],
  db: PrismaClient = prisma,
): Promise<Map<string, Date>> {
  const rows = await db.agentSearchWatermark.findMany({
    where: searchIds ? { searchId: { in: [...searchIds] } } : undefined,
    select: { searchId: true, portal: true, lastSuccessAt: true },
  });
  return new Map(rows.map((row) => [watermarkKey(row.searchId, row.portal), row.lastSuccessAt]));
}

export async function listSearchWatermarks(
  searchIds?: readonly string[],
  db: PrismaClient = prisma,
): Promise<{ searchId: string; portal: string; lastSuccessAt: Date }[]> {
  return db.agentSearchWatermark.findMany({
    where: searchIds ? { searchId: { in: [...searchIds] } } : undefined,
    orderBy: [{ portal: "asc" }],
    select: { searchId: true, portal: true, lastSuccessAt: true },
  });
}

export async function advanceWatermark(
  searchId: string,
  portal: string,
  lastSuccessAt: Date,
  expectedQuery?: SearchQuery,
  db: PrismaClient = prisma,
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await lockAgentSearches(tx);
    const search = await tx.agentSearch.findUnique({ where: { id: searchId }, select: { query: true } });
    if (!search) return false;
    if (expectedQuery) {
      const currentQuery = searchQuerySchema.safeParse(search.query);
      if (!currentQuery.success || JSON.stringify(currentQuery.data) !== JSON.stringify(expectedQuery)) {
        return false;
      }
    }
    await tx.agentSearchWatermark.upsert({
      where: { searchId_portal: { searchId, portal } },
      create: { searchId, portal, lastSuccessAt },
      update: { lastSuccessAt },
    });
    return true;
  });
}

export async function resetSearchWatermarks(
  searchId: string,
  db: Prisma.TransactionClient | PrismaClient = prisma,
): Promise<void> {
  await db.agentSearchWatermark.deleteMany({ where: { searchId } });
}
