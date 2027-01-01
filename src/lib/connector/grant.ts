import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { breakdownOf } from "@/lib/fit";
import { bestFit, type ProfileFit } from "@/lib/job-search/search";
import { byBestFit, coverageOf } from "@/lib/posting-coverage";
import { prisma } from "@/lib/prisma";

// What one MCP app may see (JH-13). The current unrotated refresh row is the
// source of truth. SQL NULL is every profile, including ones created later.
// A JSON array is only those ids. Connector tools resolve profiles here and
// do not call profileNamed or profileIdOr.

const ORDER = [{ sort: "asc" as const }, { createdAt: "asc" as const }];

/** Scope plus the profiles this request may use. `familyId` is null only for a legacy access token with no `fam` claim. */
export type ConnectorGrant = {
  scope: string;
  profileIds: string[] | "all";
  familyId: string | null;
};

/** Tools whose handlers call a grant helper. A narrowed grant never runs any other tool. */
export const GRANT_ENFORCED_TOOLS = new Set([
  "get_profile",
  "propose_profile_changes",
  "search_jobs",
  "more_jobs",
  "list_agent_candidates",
  "save_job_scores",
  "list_applications",
  "get_application",
  "get_posting",
  "save_application",
  "update_application",
  "draft_application",
  "check_draft",
  "set_application_status",
]);

const APPLICATION_MISSING = "That application no longer exists.";
export const DRAFT_MISSING = "There's no such draft.";
export const PROFILE_GONE = "That profile no longer exists.";
export const SAVE_PROFILE_DELETED = "That profile was deleted, so this application was not saved.";
export const REVISE_PROFILE_DELETED = "That profile was deleted, so this application can't be changed from the connector.";
export const RESUME_BLOCKED = "This application's resume can't be changed by this app.";
export const CHOOSE_PROFILES = "Choose which profiles this app may use.";
export const NOT_BOTH = "Choose all profiles or tick profiles, not both.";
export const TICK_ONE = "Tick at least one profile, or choose all profiles.";
export const SHARED_PROFILE_NOTE = "Facts and languages are shared by every profile.";

const DRAFT_MESSAGES = {
  deleted: "That profile was deleted, so this draft was not written.",
  disconnected: "This app is no longer connected, so this draft was not written.",
  narrowed: "This app is no longer allowed to use that profile, so this draft was not written.",
} as const;

export type ConnectorProfileKind = keyof typeof DRAFT_MESSAGES;

/**
 * A connector draft could not keep the profile it started with. The job runner
 * stores `message` and does not replace it with the vague failure sentence.
 * The message names no profile.
 */
export class ConnectorProfileError extends Error {
  readonly kind: ConnectorProfileKind;

  constructor(kind: ConnectorProfileKind) {
    super(DRAFT_MESSAGES[kind]);
    this.name = "ConnectorProfileError";
    this.kind = kind;
  }
}

type Db = PrismaClient | Prisma.TransactionClient;

/** The id, when that profile still exists. Does not call `profileIdOr`. */
export async function requireLiveProfile(id: string | null | undefined, db: Db): Promise<string> {
  if (!id) throw new ConnectorProfileError("deleted");
  const row = await db.profile.findUnique({ where: { id }, select: { id: true } });
  if (!row) throw new ConnectorProfileError("deleted");
  return row.id;
}

type GrantFrame = { touched: boolean };
const frames = new AsyncLocalStorage<GrantFrame>();

/** Marks the grant helper as having run, for the narrowed-grant gate around each tool. */
function touchGrant(): void {
  const frame = frames.getStore();
  if (frame) frame.touched = true;
}

/** Runs a tool handler and reports whether it called a grant helper. */
export async function runWithGrantGate<T>(run: () => Promise<T>): Promise<{ value: T; touched: boolean }> {
  const frame: GrantFrame = { touched: false };
  const value = await frames.run(frame, run);
  return { value, touched: frame.touched };
}

/** A tool with no profile of its own still has to pass the grant gate. */
export function acknowledgeGrant(): void {
  touchGrant();
}

/** Same sentence for a missing application and one this grant cannot see. */
export function hiddenAsMissing(): string {
  touchGrant();
  return APPLICATION_MISSING;
}

function jsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function stringList(value: unknown): string[] {
  const parsed = jsonValue(value);
  return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
}

/**
 * What a stored `profileIds` means. SQL NULL is the only "all". An empty
 * array, JSON null, an object, or a mixed list is rejected. Unknown ids are
 * dropped; if none remain, the token is rejected.
 */
export function parseStoredGrant(
  value: unknown,
  sqlNull: boolean,
  currentIds: readonly string[],
): { ok: true; profileIds: string[] | "all" } | { ok: false } {
  if (sqlNull) return { ok: true, profileIds: "all" };
  const parsed = jsonValue(value);
  if (!Array.isArray(parsed) || parsed.length === 0) return { ok: false };
  if (!parsed.every((entry) => typeof entry === "string" && entry.length > 0)) return { ok: false };
  const current = new Set(currentIds);
  const kept = [...new Set(parsed.filter((id) => current.has(id)))];
  if (kept.length === 0) return { ok: false };
  return { ok: true, profileIds: kept };
}

/**
 * The mode and the ids from Allow or Settings, and nothing else. It does not
 * look at an OAuth authorize request: `answerConnector` checks that before
 * calling this, and Settings has no authorize request. `"all"` stores SQL
 * NULL. `"fixed"` stores the ids that exist today, even when that is every
 * profile. An empty fixed list and `"all"` together with ids are rejected.
 */
export function parseGrantChoice(
  input: { mode: unknown; profileIds?: unknown },
  existingIds: readonly string[],
): { profileIds: string[] | null } | { error: string } {
  if (input.mode !== "all" && input.mode !== "fixed") return { error: CHOOSE_PROFILES };
  const listed = input.profileIds;
  if (input.mode === "all") {
    if (listed == null) return { profileIds: null };
    if (!Array.isArray(listed)) return { error: CHOOSE_PROFILES };
    if (listed.length > 0) return { error: NOT_BOTH };
    return { profileIds: null };
  }
  if (!Array.isArray(listed)) return { error: CHOOSE_PROFILES };
  const existing = new Set(existingIds);
  const kept: string[] = [];
  for (const entry of listed) {
    if (typeof entry !== "string" || !existing.has(entry) || kept.includes(entry)) continue;
    kept.push(entry);
  }
  if (kept.length === 0) return { error: TICK_ONE };
  return { profileIds: kept };
}

/** Whether `id` is a profile this grant may use. An "all" grant may use any current profile the caller then loads. */
export function profileAllowed(grant: Pick<ConnectorGrant, "profileIds">, id: string): boolean {
  touchGrant();
  if (grant.profileIds === "all") return true;
  return grant.profileIds.includes(id);
}

/**
 * An application is visible when its profile is in the grant. A null
 * `profileId` (the profile was deleted) is visible only to an "all" grant.
 */
export function applicationInGrant(grant: Pick<ConnectorGrant, "profileIds">, application: { profileId: string | null }): boolean {
  touchGrant();
  if (grant.profileIds === "all") return true;
  return application.profileId != null && grant.profileIds.includes(application.profileId);
}

async function loadProfiles(): Promise<{ id: string; name: string }[]> {
  return prisma.profile.findMany({ orderBy: ORDER, select: { id: true, name: true } });
}

/** Profiles this grant may name, in profile order. An "all" grant with none yet creates the first, as the app does. */
export async function profilesInGrant(grant: Pick<ConnectorGrant, "profileIds">): Promise<{ id: string; name: string }[]> {
  touchGrant();
  let profiles = await loadProfiles();
  if (grant.profileIds === "all" && profiles.length === 0) {
    const { firstProfileId } = await import("@/lib/profiles");
    await firstProfileId();
    profiles = await loadProfiles();
  }
  if (grant.profileIds === "all") return profiles;
  const allowed = new Set(grant.profileIds);
  return profiles.filter((profile) => allowed.has(profile.id));
}

/** Said to a narrowed connection whether or not the profile exists, so it tells nothing about the others. */
const MAY_BE_HIDDEN = " This connection may not be allowed to see it: the person can reconnect this app with all profiles.";

function missingProfile(wanted: string, allowed: { name: string }[]): string {
  if (allowed.length === 0) return `There's no profile called "${wanted}".`;
  return `There's no profile called "${wanted}". The profiles are: ${allowed.map((profile) => `"${profile.name}"`).join(", ")}.`;
}

/**
 * The profile a connector tool asked for. Omitted means the first profile
 * inside the grant, not the first in the install. The error names only
 * profiles inside the grant.
 */
export async function resolveProfile(
  grant: Pick<ConnectorGrant, "profileIds">,
  asked: string | undefined,
): Promise<{ id: string; name: string } | { error: string }> {
  const allowed = await profilesInGrant(grant);
  const wanted = asked?.trim();
  if (!wanted) {
    const first = allowed[0];
    if (!first) return { error: missingProfile("a profile", allowed) };
    return first;
  }
  const found = allowed.find((profile) => profile.id === wanted) ?? allowed.find((profile) => profile.name.trim().toLowerCase() === wanted.toLowerCase());
  return found ?? { error: missingProfile(wanted, allowed) + (grant.profileIds === "all" ? "" : MAY_BE_HIDDEN) };
}

/** One posting's scores, without the profile's name. */
export type ScoreRow = {
  profileId: string;
  score: number;
  reasons: unknown;
  redFlags: unknown;
  breakdown: unknown;
  sort: number;
  createdAt: Date;
};

function chosenFit(rows: readonly ScoreRow[], grant: Pick<ConnectorGrant, "profileIds">, currentIds: readonly string[]): ProfileFit | null {
  const current = new Set(currentIds);
  const allowed = grant.profileIds === "all" ? current : new Set(grant.profileIds.filter((id) => current.has(id)));
  const ordered = rows
    .filter((row) => allowed.has(row.profileId))
    .toSorted((a, b) => a.sort - b.sort || a.createdAt.getTime() - b.createdAt.getTime());
  const fits: ProfileFit[] = ordered.map((row) => ({
    profileId: row.profileId,
    profileName: "",
    score: row.score,
    reasons: stringList(row.reasons),
    redFlags: stringList(row.redFlags),
    breakdown: breakdownOf(row.breakdown),
  }));
  return bestFit(fits);
}

/**
 * The best score among profiles this grant may see, by the same comparator
 * Positions uses. Nothing in the result names a profile or carries the
 * breakdown. Null when none of those profiles has a score.
 */
export function pickGrantedFit(
  rows: readonly ScoreRow[],
  grant: Pick<ConnectorGrant, "profileIds">,
  currentIds: readonly string[],
): { score: number; reasons: string[]; redFlags: string[] } | null {
  touchGrant();
  const fit = chosenFit(rows, grant, currentIds);
  if (!fit) return null;
  return { score: fit.score, reasons: fit.reasons, redFlags: fit.redFlags };
}

export type GrantedCandidate = {
  posting_id: string;
  title: string;
  company: string;
  place: string;
  remote: boolean | null;
  salary?: string;
  url?: string;
  score?: number;
  reasons?: string[];
  red_flags?: string[];
  searches?: string[];
  status: string;
  application_id?: string;
};

/**
 * Job-agent postings this grant may see. Reasons come from the granted
 * profiles' scores, not from `AgentCandidate`. `total` is counted after that
 * filter. A posting scored only by another profile is left out.
 */
export async function listGrantedAgentCandidates(
  grant: Pick<ConnectorGrant, "profileIds">,
  { offset, limit }: { offset: number; limit: number },
): Promise<{ total: number; candidates: GrantedCandidate[] }> {
  touchGrant();
  const postings = await prisma.posting.findMany({
    where: {
      mergedIntoId: null,
      removedAt: null,
      archivedAt: null,
      dismissedAt: null,
      finds: { some: { search: { agentSearchName: { not: null } } } },
    },
    orderBy: [{ lastFoundAt: "desc" }, { postedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
    select: {
      id: true,
      source: true,
      externalId: true,
      title: true,
      company: true,
      place: true,
      remote: true,
      salary: true,
      url: true,
      savedAt: true,
      applicationId: true,
      finds: {
        where: { search: { agentSearchName: { not: null } } },
        orderBy: { foundAt: "asc" },
        select: { search: { select: { agentSearchName: true, agentSearch: { select: { profileId: true } } } } },
      },
    },
  });
  if (postings.length === 0) return { total: 0, candidates: [] };

  const refs = postings.map((posting) => ({ source: posting.source, externalId: posting.externalId }));
  const [scores, candidates, profiles] = await Promise.all([
    prisma.postingScore.findMany({
      where: { OR: refs },
      select: {
        source: true,
        externalId: true,
        profileId: true,
        score: true,
        reasons: true,
        redFlags: true,
        breakdown: true,
        profile: { select: { sort: true, createdAt: true } },
      },
    }),
    prisma.agentCandidate.findMany({
      where: { skipReason: null, OR: refs },
      select: { source: true, externalId: true, status: true, applicationId: true },
    }),
    prisma.profile.findMany({ select: { id: true } }),
  ]);
  const currentIds = profiles.map((profile) => profile.id);
  const scoresOf = new Map<string, ScoreRow[]>();
  for (const row of scores) {
    const key = `${row.source}\n${row.externalId}`;
    const list = scoresOf.get(key) ?? [];
    list.push({
      profileId: row.profileId,
      score: row.score,
      reasons: row.reasons,
      redFlags: row.redFlags,
      breakdown: row.breakdown,
      sort: row.profile.sort,
      createdAt: row.profile.createdAt,
    });
    scoresOf.set(key, list);
  }
  const candidateOf = new Map(candidates.map((candidate) => [`${candidate.source}\n${candidate.externalId}`, candidate]));
  const applicationIds = [
    ...new Set(
      postings
        .flatMap((posting) => [posting.applicationId, candidateOf.get(`${posting.source}\n${posting.externalId}`)?.applicationId])
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const applications = applicationIds.length
    ? await prisma.application.findMany({ where: { id: { in: applicationIds } }, select: { id: true, profileId: true } })
    : [];
  const applicationOf = new Map(applications.map((application) => [application.id, application]));
  const searchAllowed = (profileId: string | null | undefined) => grant.profileIds === "all" || (profileId != null && grant.profileIds.includes(profileId));

  const ranked = postings.map((posting, index) => {
    const key = `${posting.source}\n${posting.externalId}`;
    const rows = scoresOf.get(key) ?? [];
    const fit = chosenFit(rows, grant, currentIds);
    const names: string[] = [];
    for (const find of posting.finds) {
      const name = find.search.agentSearchName;
      if (!name || names.includes(name) || !searchAllowed(find.search.agentSearch?.profileId)) continue;
      names.push(name);
    }
    return { posting, fit, names, coverage: coverageOf(fit), at: -index };
  });
  const visible = ranked.filter((row) => grant.profileIds === "all" || row.fit !== null || row.names.length > 0).toSorted(byBestFit);
  const page = visible.slice(offset, offset + limit);
  return {
    total: visible.length,
    candidates: page.map(({ posting, fit, names }) => {
      const candidate = candidateOf.get(`${posting.source}\n${posting.externalId}`);
      const visibleApplication = (id: string | null | undefined) => {
        if (!id) return false;
        const application = applicationOf.get(id);
        return application ? applicationInGrant(grant, application) : false;
      };
      const candidateVisible = visibleApplication(candidate?.applicationId);
      const linked = visibleApplication(posting.applicationId) ? posting.applicationId : candidateVisible ? candidate?.applicationId : undefined;
      // A hidden draft must not be reported as this app's application.
      const status = candidateVisible && candidate?.status ? candidate.status : posting.savedAt ? "SAVED" : "OPEN";
      return {
        posting_id: posting.id,
        title: posting.title,
        company: posting.company,
        place: posting.place,
        remote: posting.remote,
        salary: posting.salary || undefined,
        url: posting.url || undefined,
        score: fit ? fit.score : undefined,
        reasons: fit && fit.reasons.length > 0 ? fit.reasons : undefined,
        red_flags: fit && fit.redFlags.length > 0 ? fit.redFlags : undefined,
        searches: names.length > 0 ? names : undefined,
        status,
        application_id: linked ?? undefined,
      };
    }),
  };
}
