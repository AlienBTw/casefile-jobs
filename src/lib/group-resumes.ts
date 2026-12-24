import "server-only";

import { z } from "zod";

import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { DocumentKind, VersionCause } from "@/generated/prisma/enums";
import { ActionError } from "@/lib/action";
import { profileUnits } from "@/lib/ai/tasks/tailor-resume";
import { matchSchema, trimmedSchema, unitsSchema, type Unit } from "@/lib/application-data";
import { documentLabels } from "@/lib/document-labels";
import { POSTING_LANGUAGE_SETTING } from "@/lib/document-language";
import { breakdownOf } from "@/lib/fit";
import type { Breakdown } from "@/lib/scoring/factors";
import { byBestFit, coverageOf } from "@/lib/posting-coverage";
import {
  autoGroupOffers,
  compareForAutoGroup,
  explainGroup,
  mentionsCompany,
  offerFromApplication,
  offerFromPosting,
  postingLanguageOf,
  suggestOfferGroups,
  suggestOffersForGroup,
  type GroupableOffer,
  type GroupWhy,
  type OfferGroupSuggestion,
  type SuggestedOfferMatch,
} from "@/lib/posting-groups";
import { prisma } from "@/lib/prisma";
import { loadProfile } from "@/lib/profile-data";
import { loadProfileSettings, profileIdOr } from "@/lib/profiles";
import { loadSettings } from "@/lib/settings-data";
import { THEME_FIELDS } from "@/lib/theme-data";

type Db = PrismaClient | Prisma.TransactionClient;

const MAX_GROUP_VERSIONS = 50;

const frozenGroupResumeSchema = z.object({
  groupResumeId: z.string().min(1),
  groupName: z.string(),
  units: unitsSchema,
  themeId: z.string().nullable().default(null),
  trimmed: trimmedSchema.nullable().optional(),
  fitToPage: z.boolean().default(false),
  writtenWith: z.string().nullable().optional(),
  frozenAt: z.iso.datetime(),
});
export type FrozenGroupResume = z.infer<typeof frozenGroupResumeSchema>;

/** Reads an immutable group resume snapshot stored on a submitted application, or null. */
export function readFrozenGroupResume(value: unknown): FrozenGroupResume | null {
  const parsed = frozenGroupResumeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

let lastGroupVersionTime = 0;
function nextGroupTime(): Date {
  lastGroupVersionTime = Math.max(Date.now(), lastGroupVersionTime + 1);
  return new Date(lastGroupVersionTime);
}

/** Saves `units` as a version of `groupResumeId`, keeping the newest MAX_GROUP_VERSIONS. */
export async function saveGroupVersion(
  tx: Db,
  groupResumeId: string,
  units: Unit[],
  { cause, detail = "" }: { cause: VersionCause; detail?: string },
): Promise<void> {
  await tx.groupResumeVersion.create({
    data: {
      groupResumeId,
      units: units as Prisma.InputJsonValue,
      cause,
      detail: detail.trim().slice(0, 200),
      createdAt: nextGroupTime(),
    },
  });
  const older = await tx.groupResumeVersion.findMany({
    where: { groupResumeId },
    orderBy: { createdAt: "desc" },
    skip: MAX_GROUP_VERSIONS,
    select: { id: true },
  });
  if (older.length > 0) {
    await tx.groupResumeVersion.deleteMany({ where: { id: { in: older.map((v) => v.id) } } });
  }
}

class GroupChangedMeanwhile extends Error {}

/** Optimistically updates a GroupResume's units (and optionally saves a version). */
export async function updateGroupResumeUnits<T>(
  groupResumeId: string,
  change: (units: Unit[], tx: Prisma.TransactionClient, current: { trimmed: unknown; writtenWith: string | null }) => Promise<T>,
  { version }: { version?: { cause: VersionCause; detail?: string } } = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const row = await tx.groupResume.findUnique({ where: { id: groupResumeId } });
        if (!row) throw new ActionError("That group resume no longer exists.");
        const units = unitsSchema.parse(row.units);
        const before = JSON.stringify(units);

        const result = await change(units, tx, { trimmed: row.trimmed, writtenWith: row.writtenWith });

        const nextUnits = unitsSchema.parse(units);
        if (JSON.stringify(nextUnits) !== before) {
          const { count } = await tx.groupResume.updateMany({
            where: { id: row.id, updatedAt: row.updatedAt },
            data: { units: nextUnits as Prisma.InputJsonValue },
          });
          if (count === 0) throw new GroupChangedMeanwhile();
          if (version) await saveGroupVersion(tx, row.id, nextUnits, version);
        }
        return result;
      });
    } catch (error) {
      if (!(error instanceof GroupChangedMeanwhile) || attempt === 3) throw error;
    }
  }
}

/** Creates a new GroupResume, optionally seeded from an existing application's resume. */
export async function createGroupResume(input: {
  name: string;
  profileId?: string | null;
  fromApplicationId?: string | null;
  units?: Unit[];
  themeId?: string | null;
  language?: string;
  writtenWith?: string | null;
  /** Set by a caller that may save twice, so it can tell the group is there already. */
  id?: string;
  /** What the first version says it is. */
  detail?: string;
}): Promise<{ id: string }> {
  const cleanName = input.name.trim();
  if (!cleanName) throw new ActionError("Give the resume group a name.");

  return prisma.$transaction(async (tx) => {
    let profileId = await profileIdOr(input.profileId, tx);
    let units = input.units ? unitsSchema.parse(input.units) : null;
    let themeId = input.themeId ?? null;
    let writtenWith = input.writtenWith ?? null;
    let language = input.language ?? "";
    let trimmed: Prisma.InputJsonValue | typeof Prisma.DbNull = Prisma.DbNull;
    let followThemeLayout = false;
    let showPhoto: boolean | null = null;
    let sections: Prisma.InputJsonValue | typeof Prisma.DbNull = Prisma.DbNull;

    if (!units && input.fromApplicationId) {
      const sourceApp = await tx.application.findUnique({
        where: { id: input.fromApplicationId },
        include: {
          documents: { where: { kind: DocumentKind.RESUME } },
          groupResume: true,
        },
      });
      if (!sourceApp) throw new ActionError("That application no longer exists.");
      if (sourceApp.profileId) profileId = sourceApp.profileId;
      language = language || sourceApp.language;
      followThemeLayout = sourceApp.followThemeLayout;
      showPhoto = sourceApp.showPhoto;
      if (sourceApp.sections !== null) sections = sourceApp.sections as Prisma.InputJsonValue;

      const frozen = readFrozenGroupResume(sourceApp.frozenGroupResume);
      if (frozen) {
        units = frozen.units;
        themeId = themeId ?? frozen.themeId;
        writtenWith = writtenWith ?? frozen.writtenWith ?? null;
        if (frozen.trimmed?.length) trimmed = frozen.trimmed as Prisma.InputJsonValue;
      } else if (sourceApp.groupResume) {
        units = unitsSchema.parse(sourceApp.groupResume.units);
        themeId = themeId ?? sourceApp.groupResume.themeId;
        writtenWith = writtenWith ?? sourceApp.groupResume.writtenWith;
        if (sourceApp.groupResume.trimmed !== null) trimmed = sourceApp.groupResume.trimmed as Prisma.InputJsonValue;
      } else if (sourceApp.documents[0]) {
        const doc = sourceApp.documents[0];
        units = unitsSchema.parse(doc.units);
        themeId = themeId ?? doc.themeId;
        writtenWith = writtenWith ?? doc.writtenWith;
        if (doc.trimmed !== null) trimmed = doc.trimmed as Prisma.InputJsonValue;
      }
    }

    const own = await loadProfileSettings(profileId, tx);
    if (!units) {
      const profile = await loadProfile(profileId, tx);
      language = language || own.resumeLanguage || "";
      units = profileUnits(profile, documentLabels(language));
    }
    themeId = themeId ?? own.baseThemeId;

    const created = await tx.groupResume.create({
      data: {
        ...(input.id ? { id: input.id } : {}),
        name: cleanName,
        profileId,
        units: units as Prisma.InputJsonValue,
        themeId,
        writtenWith,
        trimmed,
        language,
        followThemeLayout,
        showPhoto,
        sections,
      },
      select: { id: true },
    });
    await saveGroupVersion(tx, created.id, units, {
      cause: VersionCause.WRITTEN,
      detail: input.detail ?? (input.fromApplicationId ? "Created from application" : "Created group resume"),
    });
    return created;
  });
}

export async function renameGroupResume(id: string, name: string): Promise<void> {
  const cleanName = name.trim();
  if (!cleanName) throw new ActionError("Give the resume group a name.");
  const { count } = await prisma.groupResume.updateMany({ where: { id }, data: { name: cleanName } });
  if (count === 0) throw new ActionError("That group resume no longer exists.");
}

/**
 * Assigns an unsent draft application to an existing GroupResume.
 * Submitted applications are immutable and cannot change groups.
 */
export async function assignApplicationToGroup(applicationId: string, groupResumeId: string): Promise<{ previousGroupResumeId: string | null }> {
  return prisma.$transaction(async (tx) => {
    const [application, group] = await Promise.all([
      tx.application.findUnique({
        where: { id: applicationId },
        select: { id: true, profileId: true, sentAt: true, frozenGroupResume: true, groupResumeId: true },
      }),
      tx.groupResume.findUnique({
        where: { id: groupResumeId },
        select: { id: true, profileId: true },
      }),
    ]);
    if (!application) throw new ActionError("That application no longer exists.");
    if (!group) throw new ActionError("That group resume no longer exists.");
    if (application.sentAt !== null || application.frozenGroupResume !== null) {
      throw new ActionError("Submitted applications are frozen and cannot switch to a group resume.");
    }
    if (application.profileId && group.profileId && application.profileId !== group.profileId) {
      throw new ActionError("Choose a group resume from the same profile as this application.");
    }

    await tx.application.update({
      where: { id: applicationId },
      data: {
        groupResumeId: group.id,
        ...(application.profileId === null && group.profileId ? { profileId: group.profileId } : {}),
      },
    });
    // Live group applications draw from GroupResume; remove any draft-only RESUME doc so there is one source of truth.
    await tx.document.deleteMany({ where: { applicationId, kind: DocumentKind.RESUME } });
    // Put there by the user, so it's no longer one to keep out.
    await writeOptOuts(tx, await applicationOptOutKeys(applicationId, tx), false);
    return { previousGroupResumeId: application.groupResumeId };
  });
}

/**
 * Detaches an unsent application from its GroupResume by materializing its own
 * editable Document(RESUME) copy. Cover letter and notes remain untouched.
 */
export async function leaveGroupResume(applicationId: string): Promise<{ previousGroupResumeId: string; groupName: string }> {
  return prisma.$transaction(async (tx) => {
    const application = await tx.application.findUnique({
      where: { id: applicationId },
      include: { groupResume: true, documents: { where: { kind: DocumentKind.RESUME }, select: { id: true } } },
    });
    if (!application) throw new ActionError("That application no longer exists.");
    if (application.sentAt !== null || application.frozenGroupResume !== null) {
      throw new ActionError("Submitted applications are frozen and cannot leave their group snapshot.");
    }
    if (!application.groupResumeId || !application.groupResume) {
      throw new ActionError("This application is not using a group resume.");
    }

    const group = application.groupResume;
    const units = unitsSchema.parse(group.units);
    if (application.documents.length === 0) {
      const doc = await tx.document.create({
        data: {
          applicationId: application.id,
          kind: DocumentKind.RESUME,
          units: units as Prisma.InputJsonValue,
          themeId: group.themeId,
          writtenWith: group.writtenWith,
          trimmed: group.trimmed === null ? Prisma.DbNull : (group.trimmed as Prisma.InputJsonValue),
        },
        select: { id: true },
      });
      await tx.documentVersion.create({
        data: {
          documentId: doc.id,
          units: units as Prisma.InputJsonValue,
          cause: VersionCause.WRITTEN,
          detail: `Copied from group ${group.name}`.slice(0, 200),
        },
      });
    }

    await tx.application.update({
      where: { id: application.id },
      data: { groupResumeId: null },
    });
    // It stays out: not grouped again, nor its listing if the application is deleted.
    await writeOptOuts(tx, await applicationOptOutKeys(application.id, tx), true);
    return { previousGroupResumeId: group.id, groupName: group.name };
  });
}

/**
 * Undo of leaving a group. Joining drops the application's own resume, so a
 * copy edited since it was made is left where it is.
 */
export async function rejoinGroupResume(applicationId: string, groupResumeId: string): Promise<void> {
  const copy = await prisma.document.findUnique({
    where: { applicationId_kind: { applicationId, kind: DocumentKind.RESUME } },
    select: { units: true, versions: { orderBy: { createdAt: "asc" }, take: 1, select: { units: true } } },
  });
  const text = (units: unknown) => JSON.stringify(unitsSchema.parse(units));
  if (copy?.versions[0] && text(copy.units) !== text(copy.versions[0].units)) {
    throw new ActionError("This application's own resume has been edited since, so it stays on its own.");
  }
  await assignApplicationToGroup(applicationId, groupResumeId);
}

/**
 * Deletes a GroupResume safely:
 * - Unsent members are materialized into their own editable Document(RESUME) copies.
 * - Sent members keep their immutable `frozenGroupResume` snapshot and are unlinked.
 * Nothing loses resume content.
 */
export async function deleteGroupResume(groupResumeId: string): Promise<{ detachedDrafts: number; preservedSent: number }> {
  return prisma.$transaction(async (tx) => {
    const group = await tx.groupResume.findUnique({
      where: { id: groupResumeId },
      include: {
        applications: {
          select: {
            id: true,
            sentAt: true,
            frozenGroupResume: true,
            documents: { where: { kind: DocumentKind.RESUME }, select: { id: true } },
          },
        },
      },
    });
    if (!group) throw new ActionError("That group resume no longer exists.");

    const units = unitsSchema.parse(group.units);
    let detachedDrafts = 0;
    let preservedSent = 0;

    for (const app of group.applications) {
      const isFrozen = app.sentAt !== null || app.frozenGroupResume !== null;
      if (!isFrozen) {
        if (app.documents.length === 0) {
          const doc = await tx.document.create({
            data: {
              applicationId: app.id,
              kind: DocumentKind.RESUME,
              units: units as Prisma.InputJsonValue,
              themeId: group.themeId,
              writtenWith: group.writtenWith,
              trimmed: group.trimmed === null ? Prisma.DbNull : (group.trimmed as Prisma.InputJsonValue),
            },
            select: { id: true },
          });
          await tx.documentVersion.create({
            data: {
              documentId: doc.id,
              units: units as Prisma.InputJsonValue,
              cause: VersionCause.WRITTEN,
              detail: `Copied when group ${group.name} was deleted`.slice(0, 200),
            },
          });
        }
        detachedDrafts++;
      } else {
        preservedSent++;
      }
      await tx.application.update({ where: { id: app.id }, data: { groupResumeId: null } });
    }

    await tx.groupResume.delete({ where: { id: group.id } });
    return { detachedDrafts, preservedSent };
  });
}

export type GroupResumeSummary = {
  id: string;
  name: string;
  profileId: string | null;
  profileName: string;
  themeId: string | null;
  themeName: string | null;
  writtenWith: string | null;
  fitToPage: boolean;
  versionCount: number;
  liveCount: number;
  frozenCount: number;
  /** Agent drafts not approved yet, which share this resume too. */
  waitingCount?: number;
  companies: string[];
  updatedAt: string;
};

/** Lists all GroupResumes with live vs frozen member counts and companies. */
export async function listGroupResumes(profileId?: string | null, db: Db = prisma): Promise<GroupResumeSummary[]> {
  const rows = await db.groupResume.findMany({
    where: profileId ? { profileId } : undefined,
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    include: {
      profile: { select: { id: true, name: true } },
      theme: { select: { id: true, name: true } },
      _count: { select: { versions: true } },
      applications: {
        select: { id: true, company: true, sentAt: true, frozenGroupResume: true, awaitingReview: true },
        orderBy: { updatedAt: "desc" },
      },
    },
  });

  return rows.map((row) => {
    const applications = row.applications.filter((app) => !app.awaitingReview);
    const liveCount = applications.filter((app) => app.sentAt === null && app.frozenGroupResume === null).length;
    const frozenCount = applications.length - liveCount;
    const companies = [...new Set(applications.map((app) => app.company.trim()).filter(Boolean))];
    return {
      id: row.id,
      name: row.name,
      profileId: row.profileId,
      profileName: row.profile?.name ?? "",
      themeId: row.themeId,
      themeName: row.theme?.name ?? null,
      writtenWith: row.writtenWith,
      fitToPage: row.fitToPage,
      versionCount: row._count.versions,
      liveCount,
      frozenCount,
      waitingCount: row.applications.length - applications.length,
      companies,
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

/** Loads a GroupResume in detail with its live and frozen members. */
export async function loadGroupResume(id: string, db: Db = prisma) {
  const row = await db.groupResume.findUnique({
    where: { id },
    include: {
      profile: { select: { id: true, name: true } },
      theme: { select: THEME_FIELDS },
      _count: { select: { versions: true } },
      applications: {
        where: { awaitingReview: false },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          title: true,
          role: true,
          company: true,
          location: true,
          status: true,
          sentAt: true,
          frozenGroupResume: true,
          postingText: true,
          extracted: true,
          profileId: true,
          updatedAt: true,
        },
      },
    },
  });
  if (!row) return null;

  const waitingCount = await db.application.count({ where: { groupResumeId: id, awaitingReview: true } });
  const liveMembers = row.applications.filter((app) => app.sentAt === null && app.frozenGroupResume === null);
  const frozenMembers = row.applications.filter((app) => app.sentAt !== null || app.frozenGroupResume !== null);
  return {
    ...row,
    units: unitsSchema.parse(row.units),
    trimmed: trimmedSchema.nullable().catch(null).parse(row.trimmed),
    liveMembers,
    frozenMembers,
    waitingCount,
  };
}

// ─── Automatic grouping of scored listings ──────────────────────────────────

/** Listings the user took out of their group, by "source:externalId": each gets a resume of its own. */
const LISTING_OPT_OUT_SETTING = "listingGroupOptOuts";
const MAX_OPT_OUTS = 2_000;
const MAX_LISTINGS = 200;

export const listingKey = (posting: { source: string; externalId: string }) => `${posting.source}:${posting.externalId}`;

export async function loadListingOptOuts(db: Db = prisma): Promise<Set<string>> {
  const row = await db.setting.findUnique({ where: { key: LISTING_OPT_OUT_SETTING }, select: { value: true } });
  try {
    const parsed: unknown = JSON.parse(row?.value ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : []);
  } catch {
    return new Set();
  }
}

async function writeOptOuts(tx: Db, changed: readonly string[], optedOut: boolean): Promise<void> {
  const keys = await loadListingOptOuts(tx);
  // Nothing to lift, so nothing to write.
  if (!optedOut && !changed.some((key) => keys.has(key))) return;
  for (const key of changed) {
    if (optedOut) keys.add(key);
    else keys.delete(key);
  }
  const value = JSON.stringify([...keys].slice(-MAX_OPT_OUTS));
  await tx.setting.upsert({ where: { key: LISTING_OPT_OUT_SETTING }, create: { key: LISTING_OPT_OUT_SETTING, value }, update: { value } });
}

export async function setListingOptOut(key: string, optedOut: boolean): Promise<void> {
  await prisma.$transaction((tx) => writeOptOuts(tx, [key], optedOut));
}

const applicationKey =(applicationId: string) => `application:${applicationId}`;

/** An application's own key, and those of the listings it was made from. */
async function applicationOptOutKeys(applicationId: string, db: Db): Promise<string[]> {
  const linked = { where: { applicationId }, select: { source: true, externalId: true } };
  const refs = [...(await db.posting.findMany(linked)), ...(await db.agentCandidate.findMany(linked))];
  return [...new Set([applicationKey(applicationId), ...refs.map(listingKey)])];
}

/** One-click removal from a suggested group, before anything is drafted; `optedOut: false` undoes it. */
export async function setOfferOptOut(offer: { kind: "posting" | "application"; id: string }, optedOut: boolean): Promise<void> {
  await prisma.$transaction(async (tx) => {
    if (offer.kind === "application") return writeOptOuts(tx, await applicationOptOutKeys(offer.id, tx), optedOut);
    const posting = await tx.posting.findUnique({ where: { id: offer.id }, select: { source: true, externalId: true } });
    if (!posting) throw new ActionError("That posting is no longer in Casefile Jobs.");
    await writeOptOuts(tx, [listingKey(posting)], optedOut);
  });
}

/** Whether documents are written in each posting's own language, so two languages can't share a resume. */
async function followsPostingLanguage(): Promise<boolean> {
  return (await loadSettings()).docLanguage === POSTING_LANGUAGE_SETTING;
}

export type ListingOffer = {
  /** Its id is the listing's key. */
  offer: GroupableOffer;
  postingId: string;
  breakdown: Breakdown;
};

/**
 * The scored listings still open to a draft, each as scored by `profileId`, or
 * by the profile it fits best. One without scored requirements isn't here.
 */
export async function loadListingOffers({ profileId, db = prisma }: { profileId?: string; db?: Db } = {}): Promise<ListingOffer[]> {
  const [postings, byLanguage] = await Promise.all([
    db.posting.findMany({
      where: { mergedIntoId: null, removedAt: null, dismissedAt: null, archivedAt: null, applicationId: null },
      orderBy: [{ lastFoundAt: "desc" }, { id: "asc" }],
      take: MAX_LISTINGS,
      select: { id: true, source: true, externalId: true, title: true, company: true, place: true, description: true },
    }),
    followsPostingLanguage(),
  ]);
  if (postings.length === 0) return [];
  const scores = await db.postingScore.findMany({
    where: { OR: postings.map(({ source, externalId }) => ({ source, externalId })), ...(profileId ? { profileId } : {}) },
    orderBy: { profileId: "asc" },
    select: { source: true, externalId: true, profileId: true, breakdown: true },
  });
  const best = new Map<string, { profileId: string; breakdown: Breakdown }>();
  for (const score of scores) {
    const breakdown = breakdownOf(score.breakdown);
    if (!breakdown?.requirements.length) continue;
    const key = listingKey(score);
    const kept = best.get(key);
    const coverage = (entry: Breakdown) => ({ coverage: coverageOf({ breakdown: entry }), at: 0 });
    if (!kept || byBestFit(coverage(breakdown), coverage(kept.breakdown)) < 0) best.set(key, { profileId: score.profileId, breakdown });
  }
  return postings.flatMap((posting) => {
    const scored = best.get(listingKey(posting));
    if (!scored) return [];
    const offer = offerFromPosting({ ...posting, id: listingKey(posting), profileId: scored.profileId, breakdown: scored.breakdown });
    return [{ offer: { ...offer, ...(byLanguage ? { language: postingLanguageOf(posting.description) } : {}) }, postingId: posting.id, breakdown: scored.breakdown }];
  });
}

type LiveGroup = { id: string; name: string; profileId: string | null; text: string; members: GroupableOffer[] };

const MEMBER_FIELDS = { id: true, role: true, title: true, company: true, location: true, postingText: true, extracted: true, match: true } as const;

type MemberData = Prisma.ApplicationGetPayload<{ select: typeof MEMBER_FIELDS }>;

/**
 * Applications as offers. Each is compared by its listing's scored
 * requirements, as the listings were, else by what was read from its posting.
 */
async function memberOffers(rows: readonly { profileId: string | null; applications: readonly MemberData[] }[], byLanguage: boolean, db: Db): Promise<GroupableOffer[][]> {
  const ids = rows.flatMap((row) => row.applications.map((app) => app.id));
  const linked = { where: { applicationId: { in: ids } }, select: { applicationId: true, source: true, externalId: true } };
  const refs = ids.length ? (await Promise.all([db.posting.findMany(linked), db.agentCandidate.findMany(linked)])).flat() : [];
  const scores = refs.length
    ? await db.postingScore.findMany({ where: { OR: refs.map(({ source, externalId }) => ({ source, externalId })) }, select: { source: true, externalId: true, profileId: true, breakdown: true } })
    : [];
  const breakdowns = new Map(scores.map((score) => [`${listingKey(score)}|${score.profileId}`, breakdownOf(score.breakdown)]));
  const refOf = new Map(refs.map((ref) => [ref.applicationId, listingKey(ref)]));

  return rows.map((row) =>
    row.applications.map((app) => {
      const read = offerFromApplication({ ...app, profileId: row.profileId });
      const scored = breakdowns.get(`${refOf.get(app.id)}|${row.profileId}`);
      const requirements = scored?.requirements.length ? scored.requirements : null;
      const match = matchSchema.safeParse(app.match);
      const uncovered = requirements
        ? requirements.filter((entry) => !entry.covered).map((entry) => entry.skill || entry.text)
        : match.success
          ? match.data.items.filter((item) => item.result === "gap").map((item) => item.skill || item.requirement)
          : [];
      return {
        ...read,
        ...(requirements ? { requirements: requirements.map((entry) => entry.text), skills: requirements.flatMap((entry) => entry.skill ?? []) } : {}),
        ...(uncovered.length > 0 ? { uncovered } : {}),
        ...(byLanguage ? { language: postingLanguageOf(app.postingText) } : {}),
      };
    }),
  );
}

const unitsText = (units: unknown) =>
  unitsSchema
    .parse(units)
    .map((unit) => unit.text)
    .join("\n");

const UNSENT = { sentAt: null, frozenGroupResume: { equals: Prisma.DbNull } };

/** Groups with a written resume and at least one unsent member, those a new listing can join. */
async function loadLiveGroups(db: Db): Promise<LiveGroup[]> {
  const [rows, byLanguage] = await Promise.all([
    db.groupResume.findMany({
      where: { writtenWith: { not: null }, applications: { some: UNSENT } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: { applications: { where: UNSENT, select: MEMBER_FIELDS } },
    }),
    followsPostingLanguage(),
  ]);
  const members = await memberOffers(rows, byLanguage, db);
  return rows.map((row, index) => ({ id: row.id, name: row.name, profileId: row.profileId, text: unitsText(row.units), members: members[index] }));
}

/** How a listing or application is named in a group. */
export const memberLabel = (title: string, company: string) => [title.trim() || "Untitled posting", company.trim()].filter(Boolean).join(" · ");

export type SharedGroup = {
  id: string;
  name: string;
  /** The unsent applications using its resume, those waiting for review too. */
  members: { id: string; label: string; awaitingReview: boolean }[];
  why: GroupWhy;
};

/** For each of these groups: who shares its resume now, and why they're together. */
export async function loadSharedGroups(groupIds: readonly string[], { profileIds, db = prisma }: { profileIds?: readonly string[]; db?: Db } = {}): Promise<Map<string, SharedGroup>> {
  if (groupIds.length === 0) return new Map();
  const rows = await db.groupResume.findMany({
    where: { id: { in: [...groupIds] } },
    include: {
      applications: {
        where: { ...UNSENT, ...(profileIds ? { profileId: { in: [...profileIds] } } : {}) },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { ...MEMBER_FIELDS, awaitingReview: true },
      },
    },
  });
  const offers = await memberOffers(rows, false, db);
  return new Map(
    rows.map((row, index) => [
      row.id,
      {
        id: row.id,
        name: row.name,
        members: row.applications.map((app) => ({ id: app.id, label: memberLabel(app.role || app.title, app.company), awaitingReview: app.awaitingReview })),
        why: explainGroup(offers[index], unitsText(row.units)),
      },
    ]),
  );
}

/** The first group whose every unsent member the listing is similar to, and whose resume names none of their companies. */
async function groupFitting(offer: GroupableOffer, groups: readonly LiveGroup[], db: Db): Promise<LiveGroup | null> {
  for (const group of groups) {
    if (group.profileId !== offer.profileId || !group.members.every((member) => compareForAutoGroup(member, offer))) continue;
    const named = [offer, ...group.members].map((member) => member.company).filter((company) => mentionsCompany(group.text, [company]));
    if (named.length > 0) {
      // A former employer belongs on the resume; the company applied to doesn't, on a shared one.
      const employers = await db.experience.findMany({ where: { profileId: group.profileId ?? undefined }, select: { company: true } });
      if (named.some((company) => !employers.some((entry) => mentionsCompany(entry.company, [company])))) continue;
    }
    return group;
  }
  return null;
}

/** The unsent group a listing would join as it is, with why, and who is in it. */
export async function fittingGroupResume(offer: GroupableOffer, db: Db = prisma): Promise<{ id: string; name: string; why: GroupWhy; others: string[] } | null> {
  const group = await groupFitting(offer, await loadLiveGroups(db), db);
  return (
    group && {
      id: group.id,
      name: group.name,
      why: explainGroup([...group.members, offer], group.text),
      others: group.members.map((member) => memberLabel(member.title, member.company)),
    }
  );
}

export type ListingGroup = {
  key: string;
  /** The role the listings share. */
  name: string;
  members: { key: string; postingId: string; title: string; company: string }[];
  sharedSkills: string[];
  /** The group resume they'd join, when one is written already. */
  groupResume: { id: string; name: string } | null;
  /** The applications already using that resume. */
  applications?: { id: string; label: string }[];
  /** Why they're together; its members are listing keys and application ids. */
  why?: GroupWhy;
};

export type ListingGrouping = { groups: ListingGroup[]; optedOut: string[] };

/**
 * Which open listings get one resume between them, worked out from their scores
 * as they are now. Preparing their drafts goes the same way (sharedResumeFor).
 */
export async function loadListingGroups(db: Db = prisma): Promise<ListingGrouping> {
  const [listings, optedOut, live] = await Promise.all([loadListingOffers({ db }), loadListingOptOuts(db), loadLiveGroups(db)]);
  const byKey = new Map(listings.map((listing) => [listing.offer.id, listing]));
  const member = (offer: GroupableOffer) => ({ key: offer.id, postingId: byKey.get(offer.id)!.postingId, title: offer.title, company: offer.company });

  const joining = new Map<LiveGroup, GroupableOffer[]>();
  const open: GroupableOffer[] = [];
  for (const { offer } of listings) {
    if (optedOut.has(offer.id)) continue;
    const group = await groupFitting(offer, live, db);
    if (group) joining.set(group, [...(joining.get(group) ?? []), offer]);
    else open.push(offer);
  }

  return {
    optedOut: [...optedOut],
    groups: [
      ...[...joining].map(([group, offers]) => ({
        key: group.id,
        name: group.name,
        members: offers.map(member),
        sharedSkills: [],
        groupResume: { id: group.id, name: group.name },
        applications: group.members.map((entry) => ({ id: entry.id, label: memberLabel(entry.title, entry.company) })),
        why: explainGroup([...group.members, ...offers], group.text),
      })),
      ...autoGroupOffers(open).map((group) => ({
        key: group.key,
        name: group.suggestedName,
        members: group.members.map(member),
        sharedSkills: group.sharedSkills,
        groupResume: null,
        why: explainGroup(group.members),
      })),
    ],
  };
}

/** Loads cross-company group suggestions from saved/open postings and unassigned draft applications. */
export async function loadGroupSuggestions(db: Db = prisma): Promise<OfferGroupSuggestion[]> {
  const candidates = await loadGroupableCandidates(db);
  return suggestOfferGroups(candidates);
}

/** Loads cross-company offer suggestions for a specific existing GroupResume. */
export async function loadSuggestionsForGroup(
  groupId: string,
  db: Db = prisma,
): Promise<SuggestedOfferMatch[]> {
  const group = await loadGroupResume(groupId, db);
  if (!group) return [];
  const candidates = await loadGroupableCandidates(db, { profileId: group.profileId });
  const members = group.applications.map((app) =>
    offerFromApplication({
      id: app.id,
      role: app.role,
      title: app.title,
      company: app.company,
      location: app.location,
      profileId: app.profileId ?? group.profileId,
      postingText: app.postingText,
      extracted: app.extracted,
    }),
  );
  return suggestOffersForGroup({ name: group.name, profileId: group.profileId, members }, candidates);
}

async function loadGroupableCandidates(db: Db, { profileId }: { profileId?: string | null } = {}): Promise<GroupableOffer[]> {
  const [optedOut, defaultPid, draftApps, postings] = await Promise.all([
    loadListingOptOuts(db),
    profileId !== undefined ? Promise.resolve(profileId) : profileIdOr(null, db),
    db.application.findMany({
      where: {
        awaitingReview: false,
        groupResumeId: null,
        sentAt: null,
        frozenGroupResume: { equals: Prisma.DbNull },
        ...(profileId ? { OR: [{ profileId }, { profileId: null }] } : {}),
      },
      orderBy: { updatedAt: "desc" },
      take: 100,
      select: {
        id: true,
        role: true,
        title: true,
        company: true,
        location: true,
        profileId: true,
        postingText: true,
        extracted: true,
      },
    }),
    db.posting.findMany({
      where: {
        mergedIntoId: null,
        removedAt: null,
        dismissedAt: null,
        archivedAt: null,
        applicationId: null,
      },
      orderBy: [{ savedAt: "desc" }, { lastFoundAt: "desc" }],
      take: 150,
      select: {
        id: true,
        source: true,
        externalId: true,
        title: true,
        company: true,
        place: true,
        description: true,
      },
    }),
  ]);

  const scores =
    postings.length > 0
      ? await db.postingScore.findMany({
          where: {
            OR: postings.map((p) => ({ source: p.source, externalId: p.externalId })),
            ...(profileId ? { profileId } : {}),
          },
          orderBy: { score: "desc" },
          select: { source: true, externalId: true, profileId: true, score: true, breakdown: true },
        })
      : [];

  const bestScoreByPosting = new Map<string, { profileId: string; breakdown: unknown }>();
  for (const score of scores) {
    const key = `${score.source}:${score.externalId}`;
    const existing = bestScoreByPosting.get(key);
    const hasReqs = (breakdownOf(score.breakdown)?.requirements.length ?? 0) > 0;
    if (!existing || hasReqs) {
      bestScoreByPosting.set(key, { profileId: score.profileId, breakdown: score.breakdown });
    }
  }

  // What the user took out of a group isn't suggested again.
  const appOffers = draftApps
    .filter((app) => !optedOut.has(applicationKey(app.id)))
    .map((app) =>
      offerFromApplication({
        ...app,
        profileId: app.profileId ?? defaultPid,
      }),
    );

  const postingOffers = postings.filter((posting) => !optedOut.has(listingKey(posting))).map((posting) => {
    const scored = bestScoreByPosting.get(`${posting.source}:${posting.externalId}`);
    return offerFromPosting({
      id: posting.id,
      title: posting.title,
      company: posting.company,
      place: posting.place,
      description: posting.description,
      profileId: scored?.profileId ?? defaultPid,
      breakdown: scored?.breakdown ?? null,
    });
  });

  return [...appOffers, ...postingOffers];
}
