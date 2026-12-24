import "server-only";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { VersionCause } from "@/generated/prisma/enums";
import { getAiProvider } from "@/lib/ai";
import { loadTaskOptions } from "@/lib/ai/task-options";
import { tailorResume } from "@/lib/ai/tasks";
import { extractedOf, matchFromRequirements, matchSchema, trimmedSchema, type Extracted, type Match, type Requirement, type Trimmed, type Unit } from "@/lib/application-data";
import { withDbRetry } from "@/lib/db-retry";
import { resolveDocumentLanguage } from "@/lib/document-language";
import { createGroupResume, fittingGroupResume, loadListingOffers, loadListingOptOuts, saveGroupVersion, type ListingOffer } from "@/lib/group-resumes";
import { autoGroupOffers, mentionsCompany, withoutCompanyNames, type GroupableOffer } from "@/lib/posting-groups";
import { prisma } from "@/lib/prisma";
import { loadProfile } from "@/lib/profile-data";
import { loadProfileSettings } from "@/lib/profiles";
import { sectionLayoutSchema, withoutSectionsOff } from "@/lib/resume-sections";

import { defineJob } from "./runner";

export const tailorGroupJobKey = (groupResumeId: string) => `tailor-group:${groupResumeId}`;

/** One job a shared resume is written for. */
type GroupMember = {
  role: string;
  company: string;
  location: string;
  mode: string;
  postingText: string;
  extracted: Extracted;
  match: Match | null;
  facts: string[];
};

/**
 * One resume for several jobs, with ONE AI call: their requirements, match
 * items and postings together, and no company's name in it.
 */
async function writeGroupResume(input: {
  name: string;
  profileId: string | null;
  sections?: unknown;
  language: string;
  members: readonly GroupMember[];
  focusNote?: string;
  signal?: AbortSignal;
}): Promise<{ units: Unit[]; promptVersion: string; language: string }> {
  const { members } = input;
  const [provider, options, fullProfile, own] = await Promise.all([getAiProvider(), loadTaskOptions(), loadProfile(input.profileId), loadProfileSettings(input.profileId)]);
  const ownSections = sectionLayoutSchema.safeParse(input.sections);
  const profile = withoutSectionsOff(fullProfile, ownSections.success ? ownSections.data : own.resumeSections);

  // A company the candidate worked for stays; the ones applied to are never named.
  const ownWords = JSON.stringify(profile);
  const companies = members.map((member) => member.company).filter((company) => !mentionsCompany(ownWords, [company]));
  const anonymous = (text: string) => withoutCompanyNames(text, companies);

  const reqSeen = new Set<string>();
  const requirements: Requirement[] = [];
  const matchItems: Match["items"] = [];
  const matchSeen = new Set<string>();
  const facts = new Set<string>();
  if (input.focusNote?.trim()) facts.add(input.focusNote.trim());

  for (const member of members) {
    for (const req of member.extracted.requirements) {
      const key = req.text.trim().toLowerCase();
      if (key && !reqSeen.has(key)) {
        reqSeen.add(key);
        requirements.push({ ...req, text: anonymous(req.text) });
      }
    }
    for (const item of member.match?.items ?? []) {
      const key = item.requirement.trim().toLowerCase();
      if (key && !matchSeen.has(key)) {
        matchSeen.add(key);
        matchItems.push({ ...item, requirement: anonymous(item.requirement) });
      }
    }
    for (const fact of member.facts) {
      if (fact.trim()) facts.add(fact.trim());
    }
  }

  const first = members[0];
  const extracted: Extracted = {
    title: input.name,
    company: null,
    role: input.name,
    location: first?.location || null,
    mode: first?.mode || null,
    salary: null,
    deadline: null,
    requirements: requirements.slice(0, 30),
    asksForReferences: members.some((member) => member.extracted.asksForReferences),
    language: input.language || first?.extracted.language || null,
  };

  const posting =
    anonymous(
      members
        .map((member) => [member.role, member.postingText.slice(0, 3000)].filter(Boolean).join("\n"))
        .filter(Boolean)
        .join("\n\n---\n\n"),
    ).slice(0, 12_000) || input.name;

  const language = resolveDocumentLanguage({ override: input.language, setting: options.language, postingLanguage: extracted.language });
  const written = await tailorResume(
    provider,
    {
      profile,
      extracted,
      match: matchItems.length > 0 ? { items: matchItems.slice(0, 30) } : null,
      facts: [...facts].slice(0, 20),
      posting,
      keepSkillOrder: own.skillOrder === "manual",
    },
    { ...options, language, signal: input.signal },
  );

  // The model may name one all the same: the sentence or line that does comes out.
  const units = written.data.map((unit) => {
    if (!mentionsCompany(unit.text, companies)) return unit;
    const parts = unit.id === "summary" ? unit.text.split(/(?<=[.!?])\s+/) : unit.text.split("\n");
    const kept = parts.filter((part) => !mentionsCompany(part, companies)).join(unit.id === "summary" ? " " : "\n");
    return { ...unit, text: kept || (unit.id === "summary" ? anonymous(profile.basics.summary) : anonymous(unit.text)) };
  });
  return { units, promptVersion: written.promptVersion, language };
}

/** A listing's requirements as they were scored, for one not read yet. */
function memberFromListing({ offer, breakdown }: ListingOffer): GroupMember {
  const requirements: Requirement[] = breakdown.requirements.map((entry) => ({
    text: entry.text,
    kind: entry.skill ? "skill" : "other",
    skill: entry.skill ?? null,
    years: null,
    language: null,
  }));
  return {
    role: offer.title,
    company: offer.company,
    location: offer.place ?? "",
    mode: "",
    postingText: offer.description ?? "",
    extracted: { title: null, company: null, role: offer.title, location: offer.place || null, mode: null, salary: null, deadline: null, requirements, asksForReferences: false, language: offer.language ?? null },
    match: matchFromRequirements(breakdown.requirements),
    facts: [],
  };
}

/** A listing a draft is being prepared for: its offer (id "source:externalId") and what was read from it. */
export type DraftListing = { offer: GroupableOffer; member: GroupMember };

// Which group each listing of a written (or being written) group goes to, so
// drafts prepared side by side share one call and one group.
const planned = new Map<string, Promise<string>>();
let planning: Promise<unknown> = Promise.resolve();
/** Written resumes whose group couldn't be saved: a retry saves them without asking the AI again. */
const unsaved = new Map<string, Awaited<ReturnType<typeof writeGroupResume>>>();

const plannedKey = (offer: GroupableOffer) => `${offer.profileId}|${offer.id}`;

async function plan(listing: DraftListing, peers: readonly DraftListing[], signal: AbortSignal): Promise<{ groupId: Promise<string> } | null> {
  const { offer } = listing;
  const optedOut = await loadListingOptOuts();
  if (optedOut.has(offer.id)) return null;

  const under = planned.get(plannedKey(offer));
  if (under) {
    const id = await under.catch(() => null);
    if (id && (await prisma.groupResume.count({ where: { id } }))) return { groupId: under };
    planned.delete(plannedKey(offer));
  }

  const existing = await fittingGroupResume(offer);
  if (existing) return { groupId: Promise.resolve(existing.id) };

  // Its peers: what's drafted with it, and the listings shown as grouped with it.
  const others = new Map<string, { offer: GroupableOffer; member: () => GroupMember }>();
  for (const entry of await loadListingOffers({ profileId: offer.profileId ?? undefined })) others.set(entry.offer.id, { offer: entry.offer, member: () => memberFromListing(entry) });
  for (const peer of [...peers, listing]) others.set(peer.offer.id, { offer: peer.offer, member: () => peer.member });
  const group = autoGroupOffers([...others.values()].map((entry) => entry.offer).filter((entry) => !optedOut.has(entry.id))).find((entry) => entry.members.some((member) => member.id === offer.id));
  if (!group) return null;

  const members = group.members.map((entry) => others.get(entry.id)!.member());
  const groupId = writeAndSave(group.suggestedName, offer.profileId, group.key, members, signal);
  const keys = group.members.map(plannedKey);
  for (const key of keys) planned.set(key, groupId);
  // A failed write is forgotten, so the next draft tries again.
  void groupId.catch(() => keys.forEach((key) => planned.delete(key)));
  return { groupId };
}

async function writeAndSave(name: string, profileId: string | null, key: string, members: GroupMember[], signal: AbortSignal): Promise<string> {
  const written = unsaved.get(`${profileId}|${key}`) ?? (await writeGroupResume({ name, profileId, language: "", members, signal }));
  unsaved.set(`${profileId}|${key}`, written);
  const id = crypto.randomUUID();
  await withDbRetry(async () => {
    if (await prisma.groupResume.count({ where: { id } })) return;
    await createGroupResume({
      id,
      name,
      profileId,
      units: written.units,
      writtenWith: written.promptVersion,
      language: written.language,
      detail: `Written for ${members.length} similar listings`,
    });
  });
  unsaved.delete(`${profileId}|${key}`);
  return id;
}

/**
 * The group resume a draft of this listing uses, or null when it gets one of
 * its own. An unsent group it fits is joined as it is, never rewritten; else
 * its similar listings get one resume between them, written now. Never touches
 * a draft that exists.
 */
export async function sharedResumeFor(listing: DraftListing, { peers = [], signal }: { peers?: readonly DraftListing[]; signal: AbortSignal }): Promise<string | null> {
  // One decision at a time; the writing itself runs outside the turn.
  const turn = planning.then(() => plan(listing, peers, signal));
  planning = turn.catch(() => undefined);
  const decided = await turn;
  return decided ? decided.groupId : null;
}

/**
 * Tailors a shared GroupResume with ONE AI call across all members in the group,
 * combining their extracted requirements, match items, and role details.
 */
export const tailorGroupResumeJob = defineJob({
  type: "tailor-group-resume",
  input: z.object({
    groupResumeId: z.string().min(1),
    focusNote: z.string().max(2000).optional(),
  }),
  result: z.object({
    groupResumeId: z.string(),
    memberCount: z.number().int(),
  }),
  async run({ groupResumeId, focusNote }, { step, signal }) {
    await step("Preparing group context");
    const group = await prisma.groupResume.findUniqueOrThrow({
      where: { id: groupResumeId },
      include: {
        applications: {
          // Agent drafts waiting for review share the resume too.
          orderBy: { updatedAt: "desc" },
          include: { facts: { select: { text: true }, orderBy: [{ sort: "asc" }, { createdAt: "asc" }] } },
        },
      },
    });

    const members = group.applications;
    await step("Tailoring shared resume");
    const written = await writeGroupResume({
      name: group.name,
      profileId: group.profileId,
      sections: group.sections,
      language: group.language || members[0]?.language || "",
      members: members.map((app) => {
        const match = matchSchema.safeParse(app.match);
        return {
          role: app.role || app.title,
          company: app.company,
          location: app.location,
          mode: app.mode,
          postingText: app.postingText,
          extracted: extractedOf(app),
          match: match.success ? match.data : null,
          facts: app.facts.map((fact) => fact.text),
        };
      }),
      focusNote,
      signal,
    });
    const { language } = written;

    const existingTrimmed = trimmedSchema.safeParse(group.trimmed);
    const cuts = existingTrimmed.success ? existingTrimmed.data : [];
    const hiddenUnitIds = new Set(cuts.flatMap((cut) => (cut.kind === "unit" ? [cut.unit.id] : [])));
    const nextTrimmed: Trimmed = cuts.flatMap((cut): Trimmed => {
      if (cut.kind === "bullets") {
        return cut.lines.every((line) => written.units.find((u) => u.id === cut.unitId)?.text.includes(line)) ? [] : [cut];
      }
      const updated = written.units.find((u) => u.id === cut.unit.id);
      return [updated ? { ...cut, unit: updated } : cut];
    });
    const nextUnits = written.units.filter((unit) => !hiddenUnitIds.has(unit.id));

    // Paid for by now, so a database that's busy for a moment mustn't lose it.
    await withDbRetry(() => prisma.$transaction(async (tx) => {
      await tx.groupResume.update({
        where: { id: groupResumeId },
        data: {
          units: nextUnits as Prisma.InputJsonValue,
          writtenWith: written.promptVersion,
          trimmed: nextTrimmed.length > 0 ? (nextTrimmed as Prisma.InputJsonValue) : Prisma.DbNull,
          ...(!group.language.trim() ? { language } : {}),
        },
      });
      await saveGroupVersion(tx, groupResumeId, nextUnits, {
        cause: VersionCause.REGENERATED,
        detail: `Tailored for ${group.name}`,
      });
    }));

    return { groupResumeId, memberCount: members.length };
  },
});
