import "server-only";

import { z } from "zod";

import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { DocumentKind, VersionCause } from "@/generated/prisma/enums";
import { ActionError } from "@/lib/action";
import { profileUnits } from "@/lib/ai/tasks/tailor-resume";
import { trimmedSchema, unitsSchema, type Unit } from "@/lib/application-data";
import { documentLabels } from "@/lib/document-labels";
import { breakdownOf } from "@/lib/fit";
import {
  offerFromApplication,
  offerFromPosting,
  suggestOfferGroups,
  suggestOffersForGroup,
  type GroupableOffer,
  type OfferGroupSuggestion,
  type SuggestedOfferMatch,
} from "@/lib/posting-groups";
import { prisma } from "@/lib/prisma";
import { loadProfile } from "@/lib/profile-data";
import { loadProfileSettings, profileIdOr } from "@/lib/profiles";
import { THEME_FIELDS } from "@/lib/theme-data";

type Db = PrismaClient | Prisma.TransactionClient;

const MAX_GROUP_VERSIONS = 50;

export const frozenGroupResumeSchema = z.object({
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
      detail: input.fromApplicationId ? "Created from application" : "Created group resume",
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
    return { previousGroupResumeId: group.id, groupName: group.name };
  });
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
        where: { awaitingReview: false },
        select: { id: true, company: true, sentAt: true, frozenGroupResume: true },
        orderBy: { updatedAt: "desc" },
      },
    },
  });

  return rows.map((row) => {
    const liveCount = row.applications.filter((app) => app.sentAt === null && app.frozenGroupResume === null).length;
    const frozenCount = row.applications.length - liveCount;
    const companies = [...new Set(row.applications.map((app) => app.company.trim()).filter(Boolean))];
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

  const liveMembers = row.applications.filter((app) => app.sentAt === null && app.frozenGroupResume === null);
  const frozenMembers = row.applications.filter((app) => app.sentAt !== null || app.frozenGroupResume !== null);
  return {
    ...row,
    units: unitsSchema.parse(row.units),
    trimmed: trimmedSchema.nullable().catch(null).parse(row.trimmed),
    liveMembers,
    frozenMembers,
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
  const [defaultPid, draftApps, postings] = await Promise.all([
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

  const appOffers = draftApps.map((app) =>
    offerFromApplication({
      ...app,
      profileId: app.profileId ?? defaultPid,
    }),
  );

  const postingOffers = postings.map((posting) => {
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
