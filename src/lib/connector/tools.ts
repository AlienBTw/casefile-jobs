import "server-only";

import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";

import { ApplicationStatus, DocumentKind } from "@/generated/prisma/enums";
import { ActionError } from "@/lib/action";
import { approveCandidate } from "@/lib/agent/draft";
import { isAiUsable } from "@/lib/ai/config";
import { profileForPrompt } from "@/lib/ai/tasks/prompt-parts";
import { unitsSchema, type Unit } from "@/lib/application-data";
import { fitBand, fitFrom } from "@/lib/fit";
import { loadSharedGroups, readFrozenGroupResume } from "@/lib/group-resumes";
import { countryCodeFor, countryName } from "@/lib/job-search/countries";
import { excludeKeywordsSchema } from "@/lib/job-search/excludes";
import { fullText } from "@/lib/job-search/find";
import { sourceInfo } from "@/lib/job-search/sources";
import {
  DEFAULT_RADIUS_KM,
  EXPERIENCE_LEVELS,
  experienceAskedFor,
  linkKey,
  POSTED_WITHIN,
  postingText,
  RADII_KM,
  type ExperienceLevel,
  type FoundPosting,
  type PostedWithin,
  type SearchQuery,
  type ShownPosting,
} from "@/lib/job-search/search";
import { startJob } from "@/lib/jobs/runner";
import { withoutPrivateParts } from "@/lib/letter-frame";
import { postingsOfSearch } from "@/lib/library";
import { logServerError } from "@/lib/log";
import { FETCH_MESSAGES, fetchPosting } from "@/lib/posting-fetch";
import { saveScore } from "@/lib/posting-scores";
import { loadSearch, runSearch, showMoreFor } from "@/lib/posting-searches";
import { canonicalFoundPosting, foundFromPosting } from "@/lib/postings";
import { prisma } from "@/lib/prisma";
import { loadProfile } from "@/lib/profile-data";
import { saveProfileProposal } from "@/lib/profile-proposals";
import { loadProfileSettings } from "@/lib/profiles";
import { jobRetentionLabel } from "@/lib/settings";
import { loadSettings } from "@/lib/settings-data";
import { withoutSectionsOff } from "@/lib/resume-sections";
import { statusInfo } from "@/lib/status";
import { applyStatusChange } from "@/lib/status-changes";
import { appVersion } from "@/lib/version";

import { connectorDraftJob } from "./draft";
import {
  acknowledgeGrant,
  applicationInGrant,
  ConnectorProfileError,
  DRAFT_MISSING,
  GRANT_ENFORCED_TOOLS,
  hiddenAsMissing,
  listGrantedAgentCandidates,
  pickGrantedFit,
  PROFILE_GONE,
  profileAllowed,
  requireLiveProfile,
  profilesInGrant,
  RESUME_BLOCKED,
  resolveProfile,
  runWithGrantGate,
  SAVE_PROFILE_DELETED,
  SHARED_PROFILE_NOTE,
  type ConnectorGrant,
  type ScoreRow,
} from "./grant";
import { readPastedPosting } from "./handoff";
import { scopeAllows } from "./oauth";
import { hasProposals, MAX_PROPOSAL_CHARACTERS, proposalShape, proposedProfile } from "./propose";
import {
  RESUME_FROZEN,
  reviseWrittenApplication,
  saveWrittenApplication,
  unverifiedOf,
  WRITTEN_IN_CLAUDE,
  writtenDetailsSchema,
  writtenLetterSchema,
  writtenMatchSchema,
  writtenResumeSchema,
  type Dropped,
} from "./write";

// The Claude connector's tools (#221, src/app/api/mcp), adapted from Anirudh
// Sharma's fork of Dossier: search for jobs, read the profile and the
// applications, save applications and fit scores, move applications along,
// and propose profile changes for the user to confirm. Like the AI features, they never send anything, and no tool
// deletes or archives. Contact details, private notes and the letter's
// sender and signature stay out of what Claude is given.

const text = (value: unknown): CallToolResult => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });
const failure = (message: string): CallToolResult => ({ content: [{ type: "text", text: message }], isError: true });

/**
 * What a tool answers when it throws. Only the errors written for the user say
 * their message: any other can hold query data, file paths and source lines,
 * which the MCP server would otherwise send to the client, so it's only logged.
 */
function thrown(name: string, need: "read" | "write", error: unknown): CallToolResult {
  if (error instanceof ActionError || error instanceof ConnectorProfileError) return failure(error.message);
  logServerError(`MCP tool ${name}`, error);
  // A write may have saved part of its work, and saving again can make a second copy.
  return failure(
    need === "write"
      ? "Casefile Jobs ran into a problem. Check whether the change was saved before trying again."
      : "Casefile Jobs couldn't answer that because of a problem on its side. Try again.",
  );
}

const changing = new Map<string, Promise<unknown>>();

/**
 * Runs the changes to one application one after another: a client that got no
 * answer sends the same change again, and two at once would both give it its
 * own copy of a shared resume. In memory, as the app runs as a single instance.
 */
function inTurn<T>(applicationId: string, change: () => Promise<T>): Promise<T> {
  const result = (changing.get(applicationId) ?? Promise.resolve()).then(change);
  const settled: Promise<void> = result
    .then(
      () => {},
      () => {},
    )
    .then(() => {
      if (changing.get(applicationId) === settled) changing.delete(applicationId);
    });
  changing.set(applicationId, settled);
  return result;
}

const POSTED = POSTED_WITHIN.map((option) => option.value) as [PostedWithin, ...PostedWithin[]];
const LEVELS = EXPERIENCE_LEVELS.map((option) => option.value) as [ExperienceLevel, ...ExperienceLevel[]];

/** A posting as Claude sees it in a list: numbered, without its whole text. `fit` is a number from profiles this grant may see, or absent. */
function postingLine(posting: ShownPosting | FoundPosting, number: number, mark: { fit?: number; applied?: true }) {
  const state = "state" in posting ? posting.state : null;
  return {
    number,
    title: posting.title,
    company: posting.company,
    place: posting.place,
    remote: posting.remote,
    salary: posting.salary || undefined,
    posted: posting.postedAt?.slice(0, 10),
    via: posting.via || undefined,
    url: posting.url || undefined,
    saved: state?.saved || undefined,
    applied: mark.applied,
    fit: mark.fit,
    snippet: posting.description.replace(/\s+/g, " ").slice(0, 280),
  };
}

function postingKey(posting: { source: string; externalId: string }): string {
  return `${posting.source}\n${posting.externalId}`;
}

/** Fit and applied, from this grant only. A score of 0 is a score. An application on another profile is not applied. */
async function grantMarks(grant: ConnectorGrant, postings: readonly (ShownPosting | FoundPosting)[]): Promise<Map<string, { fit?: number; applied?: true }>> {
  acknowledgeGrant();
  const marks = new Map<string, { fit?: number; applied?: true }>();
  if (postings.length === 0) return marks;
  const refs = postings.map(({ source, externalId }) => ({ source, externalId }));
  const [scores, stored, profiles, applications] = await Promise.all([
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
    prisma.posting.findMany({ where: { OR: refs }, select: { source: true, externalId: true, applicationId: true } }),
    prisma.profile.findMany({ select: { id: true } }),
    prisma.application.findMany({
      where: { awaitingReview: false, ...(grant.profileIds === "all" ? {} : { profileId: { in: [...grant.profileIds] } }) },
      select: { id: true, profileId: true, postingUrl: true },
    }),
  ]);
  const currentIds = profiles.map((profile) => profile.id);
  const rowsOf = new Map<string, ScoreRow[]>();
  for (const row of scores) {
    const key = postingKey(row);
    const list = rowsOf.get(key) ?? [];
    list.push({
      profileId: row.profileId,
      score: row.score,
      reasons: row.reasons,
      redFlags: row.redFlags,
      breakdown: row.breakdown,
      sort: row.profile.sort,
      createdAt: row.profile.createdAt,
    });
    rowsOf.set(key, list);
  }
  const allowedIds = new Set(applications.filter((application) => applicationInGrant(grant, application)).map((application) => application.id));
  const linked = new Set<string>();
  for (const application of applications) {
    if (!allowedIds.has(application.id)) continue;
    const key = linkKey(application.postingUrl);
    if (key) linked.add(key);
  }
  const storedOf = new Map(stored.map((row) => [postingKey(row), row]));
  for (const posting of postings) {
    const key = postingKey(posting);
    const fit = pickGrantedFit(rowsOf.get(key) ?? [], grant, currentIds);
    const row = storedOf.get(key);
    const applied = (row?.applicationId != null && allowedIds.has(row.applicationId)) || linked.has(linkKey(posting.url));
    marks.set(key, { fit: fit ? fit.score : undefined, applied: applied ? true : undefined });
  }
  return marks;
}

/** A group resume whose profile this grant may see. A missing profile (the row was orphaned) stays visible. */
function groupResumeVisible(grant: ConnectorGrant, profileId: string | null): boolean {
  if (profileId == null) {
    acknowledgeGrant();
    return true;
  }
  return profileAllowed(grant, profileId);
}

/** "product designer in Berlin (remote only, entry level, minus senior manager, C++)": what search_jobs searched. */
type GroupedRow = { id: string; groupResumeId: string | null; sentAt: Date | null; frozenGroupResume: unknown };

/** How many other applications a change to each row's resume would reach: the unsent ones on the same
 *  group resume that this connection may see. A sent one keeps its own frozen copy. */
async function sharedCounts(grant: ConnectorGrant, rows: readonly GroupedRow[]): Promise<(row: GroupedRow) => number | undefined> {
  const ids = [...new Set(rows.flatMap((row) => row.groupResumeId ?? []))];
  const members = ids.length
    ? await prisma.application.findMany({
        where: { groupResumeId: { in: ids }, sentAt: null },
        select: { id: true, profileId: true, groupResumeId: true, frozenGroupResume: true },
      })
    : [];
  const live = members.filter((member) => member.frozenGroupResume === null && applicationInGrant(grant, member));
  return (row) =>
    row.groupResumeId && row.sentAt === null && row.frozenGroupResume === null
      ? live.filter((member) => member.groupResumeId === row.groupResumeId && member.id !== row.id).length
      : undefined;
}

function searchedLine(query: SearchQuery, country: string): string {
  const level = EXPERIENCE_LEVELS.find((option) => option.value === experienceAskedFor(query));
  const notes = [
    query.remoteOnly ? "remote only" : "",
    level ? level.label.toLowerCase() : "",
    query.excludeKeywords.length > 0 ? `minus ${query.excludeKeywords.join(", ")}` : "",
  ].filter(Boolean);
  return `${query.keywords} in ${query.place || country}${notes.length > 0 ? ` (${notes.join(", ")})` : ""}`;
}

/**
 * The newest application this posting already has and this connection may see,
 * by the posting it's linked to, its address or its text: a client that didn't
 * get an answer saves again (C4). One outside the grant is never named.
 */
async function earlierApplication(grant: ConnectorGrant, posting: ResolvedPosting): Promise<string | null> {
  const row = posting.postingId ? await prisma.posting.findUnique({ where: { id: posting.postingId }, select: { applicationId: true } }) : null;
  const key = linkKey(posting.url);
  const [linked, sameText] = await Promise.all([
    prisma.application.findMany({ where: { awaitingReview: false }, orderBy: { createdAt: "desc" }, select: { id: true, profileId: true, postingUrl: true } }),
    prisma.application.findMany({ where: { awaitingReview: false, postingText: posting.text.slice(0, 100_000) }, select: { id: true } }),
  ]);
  const sameTextIds = new Set(sameText.map((application) => application.id));
  const found = linked.find(
    (application) =>
      (application.id === row?.applicationId || sameTextIds.has(application.id) || (key !== "" && linkKey(application.postingUrl) === key)) &&
      applicationInGrant(grant, application),
  );
  return found?.id ?? null;
}

/** A tailored document's parts that Claude is shown. */
function shownUnits(units: unknown): Unit[] {
  const parsed = unitsSchema.safeParse(units);
  return parsed.success ? withoutPrivateParts(parsed.data) : [];
}

/** The text of those parts, in order. */
function documentText(units: Unit[]): string {
  return units.map((unit) => `## ${unit.label || unit.id}\n${unit.text}`).join("\n\n");
}

const CHECK_THESE_NEXT = "Casefile Jobs marked names or numbers it couldn't find in the profile; tell the user to check them.";

/** What a written resume asked for and didn't get, as a tool answers it. */
function droppedFields(dropped: Dropped | undefined) {
  return dropped
    ? {
        left_off_resume: dropped,
        left_off_note: "These aren't on the resume: the profile doesn't have them (or their section is switched off), or they're more skills than a resume holds. Tell the user.",
      }
    : {};
}

/** The application a posting already had, with what to do about there being two. */
function earlierFields(id: string | null, link: (path: string) => string, note: string) {
  return id ? { earlier_application: { application_id: id, link: link(`/applications/${id}`), note } } : {};
}

/** Where a posting comes from, in a tool's input. */
const postingSource = {
  posting_id: z.string().max(100).optional().describe("A posting Casefile Jobs handed over, by its posting_id"),
  paste_id: z.string().max(100).optional().describe("A pasted posting Casefile Jobs handed over, by its paste_id"),
  search_id: z.string().max(100).optional().describe("A search from search_jobs"),
  number: z.number().int().min(1).optional().describe("The posting's number in that search"),
  posting_url: z
    .url({ protocol: /^https?$/, error: "posting_url must be a web address: only http and https links work." })
    .max(2000)
    .optional()
    .describe("The posting's web address (http or https)"),
  posting_text: z.string().max(100_000).optional().describe("The posting's text, pasted"),
};

type PostingSource = { posting_id?: string; paste_id?: string; search_id?: string; number?: number; posting_url?: string; posting_text?: string };
type ResolvedPosting = { text: string; url: string; postingId: string | null; title?: string; company?: string; place?: string };

/** get_posting takes no posting_text, so asking it for one gets the same error again: this is what works. */
const ASK_FOR_TEXT = "Ask the user for the posting's text, and pass it as posting_text to save_application or draft_application.";

/** The whole text of a posting from a search, one handed over, a link or pasted text, or what's wrong. `takesText` is whether the calling tool has posting_text. */
async function resolvePosting(source: PostingSource, { takesText = true } = {}): Promise<ResolvedPosting | { error: string }> {
  const giveText = takesText ? "Paste the posting's text as posting_text instead." : ASK_FOR_TEXT;
  if (source.posting_id) {
    const row = await prisma.posting.findUnique({ where: { id: source.posting_id } });
    if (!row) return { error: "That posting is no longer in Casefile Jobs. Open it again from Find jobs." };
    const found = foundFromPosting(row);
    const description = found.complete ? found.description : ((await fullText(found)) ?? found.description);
    if (!description.trim()) return { error: "That posting has no text to write from. Give its link as posting_url instead." };
    return { text: postingText({ ...found, description }), url: found.url, postingId: row.id, title: found.title, company: found.company, place: found.place };
  }
  if (source.paste_id) {
    const pasted = await readPastedPosting(source.paste_id);
    if (!pasted) return { error: `That pasted posting is no longer kept. ${takesText ? "Paste it into New application again, or here as posting_text." : ASK_FOR_TEXT}` };
    return { text: pasted.text, url: pasted.url, postingId: null };
  }
  if (source.search_id) {
    const search = await prisma.postingSearch.findUnique({ where: { id: source.search_id }, select: { id: true } });
    if (!search) return { error: "That search is no longer kept. Search again." };
    if (!source.number) return { error: "Give the posting's number in that search too, as search_jobs listed it." };
    // Numbered in the order the search found them, as search_jobs listed them (E22-5).
    const kept = await postingsOfSearch(source.search_id);
    const found = kept[source.number - 1];
    if (!found) return { error: "There's no such posting in that search. Use a number from search_jobs." };
    const description = (await fullText(found)) ?? found.description;
    if (!description.trim()) return { error: "That posting has no text to write from. Give its link as posting_url instead." };
    // The search already stored the posting. Reading it must not write again; a later save looks the row up.
    const existing = await prisma.posting.findUnique({
      where: { source_externalId: { source: found.source, externalId: found.externalId } },
      select: { id: true },
    });
    return {
      text: postingText({ ...found, description }),
      url: found.url,
      postingId: existing?.id ?? null,
      title: found.title,
      company: found.company,
      place: found.place,
    };
  }
  // Pasted text is used as it is, with its link kept: a page Casefile Jobs can't read, such as one behind a sign-in, mustn't fail it.
  if (source.posting_text?.trim()) return { text: source.posting_text.trim(), url: source.posting_url ?? "", postingId: null };
  if (source.posting_url) {
    const fetched = await fetchPosting(source.posting_url);
    // The web app's messages end in "paste the posting instead"; an MCP client gets one instruction, naming the input.
    if (!fetched.ok) return { error: `${fetched.error.replace(/\s*[^.]*\bpaste the posting instead\.$/i, "")} ${giveText}` };
    // Menus or links rather than a posting (#232): nothing to write from.
    if (fetched.doubtful) return { error: `${FETCH_MESSAGES.doubtful} ${giveText}` };
    return { text: fetched.text, url: fetched.url, postingId: null };
  }
  return { error: takesText ? "Give posting_id, paste_id, search_id and number, posting_url, or posting_text." : "Give posting_id, paste_id, search_id and number, or posting_url." };
}

/** Which of the user's profiles a tool reads (E24-6), by name or id. */
const profileInput = z.string().max(200).optional().describe("The profile's name, as get_profile lists them; the first profile when left out");

/** Casefile Jobs as an MCP server, for one request; `origin` is the address links in answers point to. */
export function createDossierServer(origin: string, grant: ConnectorGrant): McpServer {
  const scope = grant.scope;
  const linkTo = (path: string) => `${origin}${path}`;
  const writeDenied = (): CallToolResult =>
    failure("This connection can only read Casefile Jobs. It can't search, save, or change anything. Connect again and allow changes to use this.");
  const readDenied = (): CallToolResult => failure("This connection isn't allowed to read Casefile Jobs.");
  // A narrowed grant never runs a tool that skipped the grant helper, and never keeps that tool's answer.
  const guard =
    <Args>(name: string, need: "read" | "write", run: (args: Args) => Promise<CallToolResult>) =>
    async (args: Args): Promise<CallToolResult> => {
      if (grant.profileIds !== "all" && !GRANT_ENFORCED_TOOLS.has(name)) return need === "write" ? writeDenied() : readDenied();
      // Caught inside the gate, so a failure's message is held to the same rule as an answer.
      const { value, touched } = await runWithGrantGate(() => run(args).catch((error: unknown) => thrown(name, need, error)));
      if (grant.profileIds !== "all" && !touched) return need === "write" ? writeDenied() : readDenied();
      return value;
    };
  const marked = async (postings: (ShownPosting | FoundPosting)[], start: number) => {
    const marks = await grantMarks(grant, postings);
    return postings.map((posting, index) => postingLine(posting, start + index, marks.get(postingKey(posting)) ?? {}));
  };
  const server = new McpServer(
    { name: "dossier", title: "Casefile Jobs", version: appVersion },
    {
      instructions:
        "Casefile Jobs is the user's own job search app: their profiles (one per kind of job they look for), tailored resumes and cover letters, and every application tracked. " +
        "Search jobs with search_jobs (in the profile's city and country unless the user says otherwise), " +
        "and when the user wants to know which fit best, score them against the profile and save the scores with save_job_scores. " +
        "To draft an application, you write it yourself: call get_profile and get_posting, write a tailored resume and cover letter " +
        "from facts in the profile only (never invent experience, employers, numbers or degrees; say what's missing instead), " +
        "show the user a short summary, then save it with save_application. Read or update applications with the other tools. " +
        "To fill in the profile from a CV or notes the user gave you, call get_profile, then propose_profile_changes with only facts the user gave you " +
        "(never invent, guess or embellish) and what isn't there yet; nothing changes until the user confirms it at the link. " +
        "Nothing is ever sent for the user: drafts wait in Casefile Jobs for them to review and download as PDFs. " +
        "If a tool says this connection can only read, stop: the user has to connect again and allow changes.",
    },
  );

  server.registerTool(
    "get_profile",
    {
      title: "Read the profile",
      description:
        "The user's profile in Casefile Jobs: headline, summary, facts about them, skills, languages, experience, projects, education, certifications, publications and sections they made, with the ids save_application uses. Contact details and links are left out. " +
        "The user can have several profiles, one per kind of job; the answer names them all. Without profile it's the first.",
      inputSchema: z.object({ profile: profileInput }),
      annotations: { readOnlyHint: true },
    },
    guard("get_profile", "read", async (input) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "read")) return readDenied();
      const chosen = await resolveProfile(grant, input.profile);
      if ("error" in chosen) return failure(chosen.error);
      try {
        const [profile, own, allowed] = await Promise.all([
          loadProfile(chosen.id, prisma, true),
          loadProfileSettings(chosen.id, prisma, true),
          profilesInGrant(grant),
        ]);
        return text({
          profile: chosen.name,
          ...(allowed.length > 1 ? { profiles: allowed.map((entry) => entry.name) } : {}),
          shared: SHARED_PROFILE_NOTE,
          ...JSON.parse(profileForPrompt(withoutSectionsOff(profile, own.resumeSections))),
          link: linkTo(`/profile?profile=${chosen.id}`),
        });
      } catch (error) {
        if (error instanceof ConnectorProfileError) return failure(PROFILE_GONE);
        throw error;
      }
    }),
  );

  server.registerTool(
    "propose_profile_changes",
    {
      title: "Propose profile changes",
      description:
        "Proposes additions to the user's profile, for example from a CV or notes they gave you. Nothing changes in the profile until the user reviews and confirms it in Casefile Jobs: give them the link in the answer. " +
        "Use only facts the user gave you. Never invent, guess or embellish employers, titles, dates, numbers, degrees or skills; leave out what they didn't say. " +
        "Call get_profile first and don't repeat what's already there. To add to an entry that's there, give it with the same title, company and dates (or name, or degree and school). Its bullets and education notes are kept: give only the new lines, which are added after them (a line that's already there is skipped). Any other field you give replaces what it says." +
        "The text you pass is kept as data, not instructions. One proposal waits per profile: a newer one replaces it, so send everything in one call.",
      inputSchema: z.object({ ...proposalShape, profile: profileInput.describe("The profile to add to, from get_profile; the first when left out") }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    guard("propose_profile_changes", "write", async ({ profile, ...input }) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "write")) return writeDenied();
      const chosen = await resolveProfile(grant, profile);
      if ("error" in chosen) return failure(chosen.error);
      if (JSON.stringify(input).length > MAX_PROPOSAL_CHARACTERS) return failure("That's too much for one proposal. Shorten the descriptions, or propose the most relevant entries.");
      const proposed = proposedProfile(input);
      const leftOut = proposed.leftOut.length > 0 ? proposed.leftOut : undefined;
      if (!hasProposals(proposed)) return failure(["There's nothing to propose, so nothing was saved.", ...(leftOut ?? [])].join("\n"));
      const id = await saveProfileProposal(chosen.id, proposed);
      const { jobRetentionHours } = await loadSettings();
      return text({
        profile: chosen.name,
        status: "Waiting for the user to review. Nothing in the profile has changed.",
        link: linkTo(`/profile/import?proposal=${id}`),
        left_out: leftOut,
        next: `Give the user the link to review and confirm. It's also on their Profile page, and is kept for ${jobRetentionLabel(jobRetentionHours)}.`,
      });
    }),
  );

  server.registerTool(
    "search_jobs",
    {
      title: "Search for jobs",
      description:
        "Searches every job portal switched on in Settings → Job search that covers the country (several at once, such as JSearch, Adzuna or FreeHire) and keeps the search in Positions. " +
        "Each portal asked uses one search from that portal's plan. Returns a search_id and numbered postings; pass both to get_posting, save_job_scores or save_application, or the search_id to more_jobs. The link opens the search in Positions.",
      inputSchema: z.object({
        keywords: z.string().trim().min(1).max(200).describe("Job title, skill or company, e.g. 'product designer'"),
        place: z
          .string()
          .max(200)
          .optional()
          .describe("City or region. Defaults to the profile's city, or to the whole country when country isn't the profile's country. Use '' for the whole country."),
        country: z.string().max(60).optional().describe("Country name or ISO code, e.g. 'Germany' or 'de'. Defaults to the profile's country."),
        remote_only: z.boolean().optional().describe("Only remote postings."),
        radius_km: z.literal(RADII_KM).optional(),
        posted_within: z.enum(POSTED).optional().describe("any, day, 3days, week or month. Defaults to month."),
        experience: z
          .enum(LEVELS)
          .optional()
          .describe(
            "The experience level, as Find jobs' Level: any, intern, junior (entry level), mid, senior or lead. Defaults to any. " +
              "Postings for another level are left out, so a page can come back short: more_jobs has the next.",
          ),
        exclude_keywords: excludeKeywordsSchema
          .optional()
          .describe(
            "Words or phrases to exclude from title, company, place, or description (up to 25 terms, max 50 characters each, max 1,000 characters total), e.g. ['senior manager', 'C++'].",
          ),
      }),
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    guard("search_jobs", "write", async (input) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "write")) return writeDenied();
      const fields = await prisma.profileField.findMany({ where: { key: { in: ["city", "country"] } }, select: { key: true, value: true } });
      const basics = {
        city: fields.find((field) => field.key === "city")?.value ?? "",
        country: fields.find((field) => field.key === "country")?.value ?? "",
      };
      const country = countryCodeFor(input.country ?? basics.country) || (input.country?.trim().length === 2 ? input.country.trim().toLowerCase() : "");
      if (!country) {
        // "Say which country" reads as if none was given, so a client sends the same one again.
        const given = (input.country ?? basics.country).trim();
        return failure(
          given
            ? `The country "${given}" wasn't recognised. Give its name or two-letter code, e.g. country: 'Germany' or 'de'.`
            : "Say which country to search in, e.g. country: 'Germany'.",
        );
      }
      const remoteOnly = input.remote_only ?? false;
      // The profile's city isn't in another country: searching for it there finds nothing and still uses the portal's quota.
      const home = countryCodeFor(basics.country);
      const city = home && home !== country ? "" : basics.city;
      const query: SearchQuery = {
        keywords: input.keywords,
        place: remoteOnly ? "" : (input.place ?? city).trim(),
        country,
        radiusKm: input.radius_km ?? DEFAULT_RADIUS_KM,
        remoteOnly,
        postedWithin: input.posted_within ?? "month",
        // Left out rather than "any", as Find jobs does (public issue 100).
        ...(input.experience ? { experience: input.experience } : {}),
        excludeKeywords: input.exclude_keywords ?? [],
      };
      const ran = await runSearch(query, { wait: true });
      if (!ran.ok) return failure(ran.message);
      const search = await loadSearch(ran.id);
      if (!search) return failure("The search ran, but couldn't be read back. Try again.");
      const totalFiltered = search.portals?.reduce((sum, portal) => sum + portal.filtered, 0) ?? 0;
      // A portal that failed or was skipped says nothing about which jobs there are.
      const notSearched = (search.portals ?? [])
        .filter((portal) => portal.status === "failed" || portal.status === "skipped")
        .map((portal) => ({ portal: sourceInfo(portal.id).name, why: portal.message ?? "The portal didn't answer." }));
      if (notSearched.length > 0 && notSearched.length === search.portals.length && search.postings.length === 0) {
        return failure(notSearched.map(({ portal, why }) => `${portal}: ${why}`).join("\n"));
      }
      return text({
        search_id: search.id,
        searched: searchedLine(query, countryName(country)),
        found: search.postings.length,
        filtered_out: totalFiltered > 0 ? totalFiltered : undefined,
        more_available: search.next !== null,
        not_searched: notSearched.length > 0 ? notSearched : undefined,
        postings: await marked(search.postings, 1),
        link: linkTo(`/jobs?search=${search.id}`),
      });
    }),
  );

  server.registerTool(
    "more_jobs",
    {
      title: "Show more jobs",
      description:
        "The next page from each portal in a search_jobs search that still has more. The added postings show up in Positions with that search. Each of those portals uses one more search from its plan.",
      inputSchema: z.object({ search_id: z.string().min(1).max(100) }),
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    guard("more_jobs", "write", async ({ search_id }) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "write")) return writeDenied();
      const before = await prisma.postingSearch.findUnique({ where: { id: search_id }, select: { found: true } });
      if (!before) return failure("That search is no longer kept. Search again.");
      const more = await showMoreFor(search_id, { wait: true });
      if (!more.ok) return failure(more.message);
      return text({
        search_id,
        added: more.postings.length,
        more_available: more.next !== null,
        postings: await marked(more.postings, before.found + 1),
      });
    }),
  );

  server.registerTool(
    "list_agent_candidates",
    {
      title: "List job agent candidates",
      description:
        "Lists postings found by the job agent in Positions, best fit first, with each posting's posting_id, score and reasons, " +
        "the agent search that found it, and the application_id of its draft when there is one. Pass posting_id to get_posting or save_application.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).optional().describe("Maximum candidates to return (default 20, up to 50)"),
        offset: z.number().int().min(0).max(10_000).optional().describe("Number of candidates to skip before returning results (default 0)"),
      }),
      annotations: { readOnlyHint: true },
    },
    guard("list_agent_candidates", "read", async ({ limit, offset }) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "read")) return readDenied();
      const page = await listGrantedAgentCandidates(grant, { offset: offset ?? 0, limit: limit ?? 20 });
      return text({
        total: page.total,
        candidates: page.candidates.map((candidate) => ({
          ...candidate,
          application_link: candidate.application_id ? linkTo(`/applications/${candidate.application_id}`) : undefined,
        })),
        link: linkTo("/jobs?found=agent"),
      });
    }),
  );

  server.registerTool(
    "save_job_scores",
    {
      title: "Save fit scores for postings",
      description:
        "Saves how well postings fit the user (from a search_jobs search by number, or handed over by posting_id), so Find jobs shows each score with its reasons. " +
        "Read the profile first, and the whole posting with get_posting when the snippet is too short to judge. " +
        "Score each from 0 to 100 against the profile from get_profile: 85-100 excellent (clearly meets the core requirements), 70-84 good (most core requirements, a gap or two), 50-69 possible (meaningful gaps or a stretch), 0-49 poor. " +
        "Judge skills and experience, seniority and scope, location, remote work and language, and salary when both say something. " +
        "Give one to four short reasons, each tying a requirement to a specific role, project, skill or degree, and up to three real red flags. " +
        "Always give requirements too: what the posting asks for, each with must_have, and covered only when the profile gives evidence for it (say which in evidence). " +
        "Casefile Jobs shows and sorts by how many are covered. " +
        "Never invent experience, and never use age, gender, nationality or any other protected characteristic.",
      inputSchema: z.object({
        search_id: z.string().max(100).optional().describe("The search the numbered postings are from"),
        scores: z
          .array(
            z.object({
              number: z.number().int().min(1).optional().describe("The posting's number in the search"),
              posting_id: z.string().max(100).optional().describe("Instead of a number: a posting Casefile Jobs handed over"),
              score: z.number().int().min(0).max(100),
              reasons: z.array(z.string().max(300)).min(1).max(4),
              red_flags: z.array(z.string().max(300)).max(3).default([]),
              // Optional, so clients from before it still work.
              requirements: z
                .array(
                  z.object({
                    text: z.string().trim().min(1).max(300).describe("One thing the posting asks for"),
                    must_have: z.boolean().describe("Required, rather than nice to have"),
                    covered: z.boolean().describe("True only with evidence from the profile"),
                    evidence: z.string().max(300).nullable().optional().describe("The role, project, skill or degree that covers it"),
                  }),
                )
                .max(30)
                .optional()
                .describe("The posting's requirements, and whether the profile covers each"),
            }),
          )
          .min(1)
          .max(50),
        profile: profileInput.describe("The profile from get_profile the scores are against; the first when left out"),
      }),
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    guard("save_job_scores", "write", async ({ search_id, scores, profile }) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "write")) return writeDenied();
      const chosen = await resolveProfile(grant, profile);
      if ("error" in chosen) return failure(chosen.error);
      const search = search_id ? await prisma.postingSearch.findUnique({ where: { id: search_id }, select: { id: true } }) : null;
      if (search_id && !search) return failure("That search is no longer kept. Search again.");
      const kept = search ? await postingsOfSearch(search.id) : [];
      const saved: { number?: number; posting_id?: string; title: string; score: number; band: string }[] = [];
      const missing: (number | string)[] = [];
      // Entries with nothing to look up by: the call left something out, which is not the same as not found.
      const noSearch: number[] = [];
      let noPosting = 0;
      try {
        for (const entry of scores) {
          const row = entry.posting_id ? await prisma.posting.findUnique({ where: { id: entry.posting_id } }) : null;
          const posting = row ? foundFromPosting(row) : entry.number ? kept[entry.number - 1] : undefined;
          if (!posting) {
            if (entry.posting_id) missing.push(entry.posting_id);
            else if (!entry.number) noPosting += 1;
            else if (!search) noSearch.push(entry.number);
            else missing.push(entry.number);
            continue;
          }
          const canonical = await canonicalFoundPosting(posting);
          const requirements = entry.requirements?.map(({ text, must_have, covered, evidence }) => ({ text, mustHave: must_have, covered, evidence: evidence ?? null }));
          const fit = fitFrom({ score: entry.score, reasons: entry.reasons, redFlags: entry.red_flags, requirements });
          // Re-read immediately before the write, so a deleted profile is not scored onto another.
          await requireLiveProfile(chosen.id, prisma);
          await saveScore(canonical, fit, WRITTEN_IN_CLAUDE, chosen.id);
          saved.push({ number: entry.number, posting_id: entry.posting_id, title: canonical.title, score: fit.score, band: fitBand(fit.score) });
        }
      } catch (error) {
        if (error instanceof ConnectorProfileError) return failure(PROFILE_GONE);
        throw error;
      }
      const notLookedUp = [
        noSearch.length > 0 ? `Not saved: number ${noSearch.join(", ")}. A numbered posting needs the search_id it came from.` : "",
        noPosting > 0 ? `Not saved: ${noPosting} ${noPosting === 1 ? "score" : "scores"} with no posting named. Each needs number with search_id, or posting_id.` : "",
      ]
        .filter(Boolean)
        .join(" ");
      if (notLookedUp && saved.length === 0 && missing.length === 0) return failure(notLookedUp);
      return text({
        saved,
        not_found: missing.length > 0 ? missing : undefined,
        not_looked_up: notLookedUp || undefined,
        link: linkTo(search_id ? `/jobs?search=${search_id}` : "/jobs?view=saved"),
      });
    }),
  );

  server.registerTool(
    "list_applications",
    {
      title: "List applications",
      description:
        "The user's applications in Casefile Jobs, newest activity first, with their status. Optionally only one status. " +
        "resume_shared_with is the number of OTHER unsent applications sharing that application's resume.",
      inputSchema: z.object({
        status: z.enum(ApplicationStatus).optional().describe("DRAFT, SENT, SCREENING, INTERVIEW, OFFER, ACCEPTED, REJECTED or DECLINED"),
        include_archived: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).max(10_000).optional().describe("How many applications to skip before this page. Defaults to 0."),
      }),
      annotations: { readOnlyHint: true },
    },
    guard("list_applications", "read", async ({ status, include_archived, limit, offset }) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "read")) return readDenied();
      const rows = await prisma.application.findMany({
        where: {
          awaitingReview: false,
          ...(status ? { status } : {}),
          ...(include_archived ? {} : { archivedAt: null }),
          ...(grant.profileIds === "all" ? {} : { profileId: { in: [...grant.profileIds] } }),
        },
        orderBy: { updatedAt: "desc" },
        skip: offset ?? 0,
        take: limit ?? 30,
        select: {
          id: true,
          title: true,
          company: true,
          role: true,
          location: true,
          status: true,
          updatedAt: true,
          postingUrl: true,
          profileId: true,
          groupResumeId: true,
          groupResume: { select: { name: true, profileId: true } },
          sentAt: true,
          frozenGroupResume: true,
        },
      });
      const shared = await sharedCounts(grant, rows);
      return text(
        rows.filter((row) => applicationInGrant(grant, row)).map((row) => {
          const showGroup =
            grant.profileIds === "all"
              ? Boolean(row.groupResumeId)
              : Boolean(row.groupResume && groupResumeVisible(grant, row.groupResume.profileId));
          return {
            id: row.id,
            title: row.title,
            company: row.company,
            role: row.role,
            location: row.location,
            status: statusInfo(row.status).label,
            updated: row.updatedAt.toISOString().slice(0, 10),
            posting: row.postingUrl || undefined,
            ...(showGroup ? { group_resume_id: row.groupResumeId, group_resume_name: row.groupResume?.name, resume_shared_with: shared(row) } : {}),
            link: linkTo(`/applications/${row.id}`),
          };
        }),
      );
    }),
  );

  server.registerTool(
    "get_application",
    {
      title: "Read an application",
      description:
        "One application with its posting, how the profile matches it, and the tailored resume and cover letter as text. Private notes and contact details are left out. " +
        "check_these lists names and numbers the profile doesn't back, for the user to check. " +
        "resume_shared_with is the number of OTHER unsent applications sharing this resume.",
      inputSchema: z.object({ id: z.string().min(1).max(100) }),
      annotations: { readOnlyHint: true },
    },
    guard("get_application", "read", async ({ id }) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "read")) return readDenied();
      const application = await prisma.application.findUnique({
        where: { id, awaitingReview: false },
        select: {
          id: true,
          profileId: true,
          title: true,
          company: true,
          role: true,
          location: true,
          mode: true,
          salary: true,
          status: true,
          sentAt: true,
          postingUrl: true,
          postingText: true,
          match: true,
          groupResumeId: true,
          frozenGroupResume: true,
          groupResume: { select: { id: true, name: true, units: true, profileId: true } },
          documents: { select: { kind: true, units: true } },
        },
      });
      if (!application || !applicationInGrant(grant, application)) return failure(hiddenAsMissing());
      // Another profile's group resume is left out. The application's own document is what remains.
      const blocked = application.groupResume != null && !groupResumeVisible(grant, application.groupResume.profileId);
      const frozenGroup = blocked ? null : readFrozenGroupResume(application.frozenGroupResume);
      const doc = (kind: DocumentKind) => {
        if (kind === DocumentKind.RESUME && !blocked) {
          if (frozenGroup) return shownUnits(frozenGroup.units);
          if (application.groupResume && application.sentAt === null) return shownUnits(application.groupResume.units);
        }
        return shownUnits(application.documents.find((document) => document.kind === kind)?.units);
      };
      const resume = doc(DocumentKind.RESUME);
      const letter = doc(DocumentKind.COVER_LETTER);
      // The marks save_application answered with, so a later chat can warn the user too.
      const unverified = unverifiedOf([...resume, ...letter]);
      const groupFields = blocked
        ? {}
        : frozenGroup
          ? {
              group_resume_id: application.groupResumeId ?? frozenGroup.groupResumeId,
              group_resume_name: frozenGroup.groupName,
              group_resume_frozen: true,
            }
          : application.groupResume
            ? {
                group_resume_id: application.groupResume.id,
                group_resume_name: application.groupResume.name,
                group_resume_frozen: false,
                resume_shared_with: (await sharedCounts(grant, [application]))(application),
                grouped_because: (await loadSharedGroups([application.groupResume.id], grant.profileIds === "all" ? {} : { profileIds: grant.profileIds })).get(application.groupResume.id)?.why.reasons,
              }
            : {};
      return text({
        id: application.id,
        title: application.title,
        company: application.company,
        role: application.role,
        location: application.location,
        mode: application.mode,
        salary: application.salary,
        status: statusInfo(application.status).label,
        posting_url: application.postingUrl || undefined,
        posting: application.postingText.slice(0, 20_000),
        match: application.match,
        ...groupFields,
        resume: documentText(resume),
        // It has a resume, one this connection can't read: not to be taken as having none.
        ...(blocked && resume.length === 0 ? { resume_unavailable: RESUME_BLOCKED } : {}),
        cover_letter: documentText(letter),
        ...(unverified.length > 0 ? { check_these: unverified, next: CHECK_THESE_NEXT } : {}),
        link: linkTo(`/applications/${application.id}`),
      });
    }),
  );

  server.registerTool(
    "get_posting",
    {
      title: "Read a posting",
      description:
        "The whole text of a job posting, from a search (search_id and number), one Casefile Jobs handed over (posting_id or paste_id) or a link (posting_url), to write an application from or score.",
      inputSchema: z.object({
        posting_id: postingSource.posting_id,
        paste_id: postingSource.paste_id,
        search_id: postingSource.search_id,
        number: postingSource.number,
        posting_url: postingSource.posting_url,
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guard("get_posting", "read", async (input) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "read")) return readDenied();
      const posting = await resolvePosting(input, { takesText: false });
      if ("error" in posting) return failure(posting.error);
      return text({ url: posting.url || undefined, title: posting.title, company: posting.company, place: posting.place, text: posting.text });
    }),
  );

  server.registerTool(
    "save_application",
    {
      title: "Save an application you wrote",
      description:
        "Saves a tailored resume and cover letter you wrote as a Draft application in Casefile Jobs, where the user can review, edit and download them as PDFs. " +
        "Give the posting (posting_id or paste_id when Casefile Jobs handed it over, search_id and number, posting_url or posting_text), its details, the resume (by the ids from get_profile) and the letter. " +
        "Only use facts from the profile. Nothing is sent. To change an application already saved, use update_application instead of saving it again.",
      inputSchema: z.object({
        ...postingSource,
        details: writtenDetailsSchema,
        resume: writtenResumeSchema,
        cover_letter: writtenLetterSchema,
        match: writtenMatchSchema.describe("What the posting asks for and whether the profile covers it, partly covers it, or has a gap; Casefile Jobs shows it as the application's match"),
        note: z.string().max(2000).optional().describe("What the user asked to stress, kept with the application"),
        profile: profileInput.describe("The profile from get_profile the resume was written from; the first when left out"),
      }),
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    guard("save_application", "write", async ({ details, resume, cover_letter, match, note, profile, ...source }) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "write")) return writeDenied();
      const chosen = await resolveProfile(grant, profile);
      if ("error" in chosen) return failure(chosen.error);
      const posting = await resolvePosting(source);
      if ("error" in posting) return failure(posting.error);
      // Looked up before saving, so it isn't the one saved now. Saving again stays allowed.
      const earlier = await earlierApplication(grant, posting);
      let saved: Awaited<ReturnType<typeof saveWrittenApplication>>;
      try {
        saved = await saveWrittenApplication({
          profileId: chosen.id,
          posting: posting.text.slice(0, 100_000),
          postingUrl: posting.url.slice(0, 2000),
          postingId: posting.postingId,
          details,
          resume,
          letter: cover_letter,
          match,
          note: note ?? "",
          strict: true,
        });
      } catch (error) {
        if (error instanceof ConnectorProfileError) return failure(SAVE_PROFILE_DELETED);
        throw error;
      }
      return text({
        application_id: saved.applicationId,
        status: "Draft",
        link: linkTo(`/applications/${saved.applicationId}`),
        check_these: saved.unverified.length > 0 ? saved.unverified : undefined,
        next: saved.unverified.length > 0 ? CHECK_THESE_NEXT : undefined,
        ...droppedFields(saved.dropped),
        ...earlierFields(earlier, linkTo, "This posting already had this application, and now it has another. If this was a change to it, use update_application on it instead of saving again, and tell the user there are two."),
      });
    }),
  );

  server.registerTool(
    "update_application",
    {
      title: "Change a draft application",
      description:
        "Replaces the resume, the cover letter or the match of a Draft application, for changes the user asks for after save_application. " +
        "Read it with get_application first and keep what the user changed by hand. Give only the parts that change, each whole, in save_application's form; the rest stays. " +
        "A new resume takes an application out of its resume group, even a group of one: it gets its own copy, so a resume shared with other applications isn't changed for them. " +
        "The reply says when that happens; tell the user. " +
        "A shared resume that was already sent stays as it was sent, even back in Draft. " +
        "Only a Draft can be changed. Only use facts from the profile. Nothing is sent.",
      inputSchema: z.object({
        application_id: z.string().min(1).max(100),
        change: z.string().trim().min(1).max(200).describe("What the user asked to change, in a few words, e.g. 'Shorter first bullet'; shown in the document's history"),
        resume: writtenResumeSchema.optional(),
        cover_letter: writtenLetterSchema.optional(),
        // Without save_application's default: a match left out stays as it is.
        match: writtenMatchSchema.unwrap().optional(),
      }),
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    guard("update_application", "write", async ({ application_id, change, resume, cover_letter, match }) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "write")) return writeDenied();
      if (!resume && !cover_letter && !match) return failure("Give the resume, cover_letter or match to change.");
      const application = await prisma.application.findUnique({
        where: { id: application_id },
        select: { id: true, profileId: true, awaitingReview: true, groupResumeId: true, sentAt: true, frozenGroupResume: true, groupResume: { select: { profileId: true } } },
      });
      if (!application || application.awaitingReview || !applicationInGrant(grant, application)) return failure(hiddenAsMissing());
      const resumeBlocked = Boolean(resume && application.groupResume && !groupResumeVisible(grant, application.groupResume.profileId));
      if (resumeBlocked && !cover_letter && !match) return failure(RESUME_BLOCKED);
      // Counted before the change takes it out of the group.
      const sharedWith = (await sharedCounts(grant, [application]))(application) ?? 0;
      const revised = await inTurn(application_id, () =>
        reviseWrittenApplication(application_id, { resume: resumeBlocked ? undefined : resume, letter: cover_letter, match, change }, { strict: true }),
      );
      if ("error" in revised) return failure(revised.error);
      return text({
        application_id,
        status: "Draft",
        link: linkTo(`/applications/${application_id}`),
        ...(resumeBlocked ? { resume_unchanged: RESUME_BLOCKED } : {}),
        ...(revised.resumeFrozen ? { resume_unchanged: RESUME_FROZEN } : {}),
        check_these: revised.unverified.length > 0 ? revised.unverified : undefined,
        // Said even for a group of one: the user would otherwise find it gone. A group this grant can't see never gets here.
        ...(revised.leftGroup !== undefined
          ? { left_group: `This application left the resume group "${revised.leftGroup}" and now has its own resume with your change; tell the user.` }
          : {}),
        ...(revised.ownCopy && sharedWith > 0
          ? { resume_note: "This resume was shared with similar applications. This one now has its own copy with your change; tell the user the others are unchanged." }
          : {}),
        ...droppedFields(revised.dropped),
        next: revised.unverified.length > 0 ? CHECK_THESE_NEXT : undefined,
      });
    }),
  );

  server.registerTool(
    "draft_application",
    {
      title: "Have Casefile Jobs draft an application",
      description:
        "Has Casefile Jobs' own AI model draft the application, only when an AI provider is set up in Casefile Jobs' settings. " +
        "Without one, write it yourself with get_profile, get_posting and save_application. Takes one to three minutes: follow it with check_draft. " +
        "Drafts for similar listings share one resume; a note gives this draft a resume of its own.",
      inputSchema: z.object({
        ...postingSource,
        note: z.string().max(2000).optional().describe("Anything the documents should stress, in the user's words"),
        profile: profileInput.describe("The profile to write it from; the first when left out"),
      }),
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    guard("draft_application", "write", async ({ note, profile, ...source }) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "write")) return writeDenied();
      if (!(await isAiUsable())) {
        return failure("Casefile Jobs has no AI model of its own set up. Write the application yourself: get_profile, get_posting, then save_application.");
      }
      const chosen = await resolveProfile(grant, profile);
      if ("error" in chosen) return failure(chosen.error);
      const posting = await resolvePosting(source);
      if ("error" in posting) return failure(posting.error);
      // As save_application: looked up first, and drafting again stays allowed.
      const earlier = await earlierApplication(grant, posting);
      const jobId = await startJob(connectorDraftJob, {
        posting: posting.text.slice(0, 100_000),
        postingUrl: posting.url.slice(0, 2000),
        note: note ?? "",
        postingId: posting.postingId,
        profileId: chosen.id,
        familyId: grant.familyId,
      });
      return text({
        draft_id: jobId,
        status: "started",
        next: "Call check_draft with this draft_id in a minute or so.",
        ...earlierFields(earlier, linkTo, "This posting already has this application, and this draft will make another. To change that one instead, use update_application on it. Tell the user there will be two."),
      });
    }),
  );

  server.registerTool(
    "check_draft",
    {
      title: "Check a draft",
      description: "How a draft from draft_application is coming along; once done, the new application's id and link.",
      inputSchema: z.object({ draft_id: z.string().min(1).max(100) }),
      annotations: { readOnlyHint: true },
    },
    guard("check_draft", "read", async ({ draft_id }) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "read")) return readDenied();
      const job = await prisma.job.findUnique({ where: { id: draft_id } });
      if (!job || job.type !== connectorDraftJob.type) return failure(DRAFT_MISSING);
      const parsedInput = connectorDraftJob.input.safeParse(job.input);
      const stored = parsedInput.success ? parsedInput.data.profileId : null;
      const seesStored = grant.profileIds === "all" || (stored != null && grant.profileIds.includes(stored));
      if (!seesStored) return failure(DRAFT_MISSING);
      if (job.status === "FAILED") return failure(job.error ?? "The draft couldn't be written.");
      if (job.status !== "DONE") return text({ draft_id, status: "working", step: job.step ?? "Starting", next: "Check again in a little while." });
      const result = connectorDraftJob.result.safeParse(job.result);
      if (!result.success) return failure("The draft finished, but its application couldn't be found.");
      // A legacy job stored no profile. An all-profiles grant still returns the application it wrote.
      if (stored == null) return text({ draft_id, status: "done", application_id: result.data.applicationId, link: linkTo(`/applications/${result.data.applicationId}`) });
      const application = await prisma.application.findUnique({ where: { id: result.data.applicationId }, select: { profileId: true } });
      if (!application || application.profileId !== stored || !applicationInGrant(grant, application)) return failure(DRAFT_MISSING);
      return text({ draft_id, status: "done", application_id: result.data.applicationId, link: linkTo(`/applications/${result.data.applicationId}`) });
    }),
  );

  server.registerTool(
    "set_application_status",
    {
      title: "Move an application",
      description: "Changes an application's status, e.g. to SENT once the user has applied, or INTERVIEW. It only records the change; nothing is sent.",
      inputSchema: z.object({ id: z.string().min(1).max(100), status: z.enum(ApplicationStatus) }),
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    guard("set_application_status", "write", async ({ id, status }) => {
      acknowledgeGrant();
      if (!scopeAllows(scope, "write")) return writeDenied();
      const application = await prisma.application.findUnique({ where: { id }, select: { id: true, profileId: true } });
      if (!application || !applicationInGrant(grant, application)) return failure(hiddenAsMissing());
      // A job agent draft waiting for review is approved first, as moving it on the Agent screen does. Hidden ids never get here.
      if (status !== ApplicationStatus.DRAFT) {
        const pending = await prisma.agentCandidate.findFirst({ where: { applicationId: id, application: { awaitingReview: true } }, select: { id: true } });
        if (pending) await approveCandidate(pending.id);
      }
      const result = await applyStatusChange(prisma, id, status);
      if (result.outcome === "not-found") return failure(hiddenAsMissing());
      return text({ id, status: statusInfo(status).label, changed: result.outcome !== "unchanged" });
    }),
  );

  return server;
}
