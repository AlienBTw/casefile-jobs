import "server-only";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { ApplicationStatus, DocumentKind, VersionCause, type Tone } from "@/generated/prisma/enums";
import { guardSources, guardUnits, type FactSources } from "@/lib/ai/fact-guard";
import { resumeUnits } from "@/lib/ai/tasks/tailor-resume";
import { withoutFrame } from "@/lib/ai/tasks/write-cover-letter";
import { createApplicationFromDocuments } from "@/lib/application-create";
import { extractedOf, SIGN_OFF_UNIT, trimmedSchema, unitsSchema, type Extracted, type Match, type Trimmed, type Unit } from "@/lib/application-data";
import { REVISE_PROFILE_DELETED } from "@/lib/connector/grant";
import { documentLabels } from "@/lib/document-labels";
import { DEFAULT_DOCUMENT_LANGUAGE } from "@/lib/document-language";
import { updateDocuments } from "@/lib/document-units";
import { leaveGroupResume } from "@/lib/group-resumes";
import { FRAME_LABELS, isFrameUnit, withFrame, type Frame } from "@/lib/letter-frame";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { loadFactTexts, loadProfile } from "@/lib/profile-data";
import { sameName, type ProfileData } from "@/lib/profile";
import { loadProfileSettings } from "@/lib/profiles";
import { sectionLayoutSchema, withoutSectionsOff } from "@/lib/resume-sections";
import { loadSettings } from "@/lib/settings-data";
import { skillNamesIn } from "@/lib/skill-groups";
import { TONES } from "@/lib/tones";

// An application written in Claude chat and saved through the connector
// (#221, save_application): Claude reads the profile and the posting, writes
// the tailored resume and cover letter itself, and Casefile Jobs keeps them as a
// Draft application, as if it had written them. So Casefile Jobs needs no AI model
// of its own for this. The parts are checked like the AI's: roles, projects
// and degrees must be the profile's, skills its own skills, certifications,
// publications and custom sections come from the profile word for word, and with "Never invent experience" on,
// names and numbers the profile doesn't back are marked "check this" (the posting only names the employer).
// A Draft saved this way can be revised the same way (public issue 116,
// update_application), rather than saved again as a second application.

/** Shown as what wrote the documents, where Casefile Jobs would show a prompt version. */
export const WRITTEN_IN_CLAUDE = "claude-chat";

export const writtenResumeSchema = z.object({
  summary: z.string().max(2000).describe("2–3 sentences about the candidate as this job would see them"),
  roles: z
    .array(z.object({ id: z.string(), bullets: z.array(z.string().max(400)).max(8) }))
    .describe("Every role from get_profile by its id, with 2–5 tailored bullets; a role left out keeps its own bullets"),
  projects: z.array(z.object({ id: z.string(), bullets: z.array(z.string().max(400)).max(6) })).default([]),
  skills: z.array(z.string().max(100)).describe("The profile's own skills, most relevant first; others are dropped"),
  education: z.array(z.object({ id: z.string(), notes: z.string().max(600) })).default([]),
});

export const writtenLetterSchema = z.object({
  recipient: z.string().max(400).default("").describe("Address block, one line per line, e.g. 'Acme · Hiring team\\nBerlin'"),
  greeting: z.string().max(200).default("").describe("e.g. 'Dear Acme team,'"),
  paragraphs: z
    .array(z.object({ label: z.string().max(60).default(""), text: z.string().min(1).max(3000) }))
    .min(1)
    .max(6)
    .describe("3–4 paragraphs, about 200–300 words together, without greeting, sign-off or name"),
  sign_off: z.string().max(60).default("").describe("e.g. 'Warm regards,'; empty uses the tone's own"),
});

export const writtenDetailsSchema = z.object({
  company: z.string().max(300),
  role: z.string().max(300),
  title: z.string().max(500).optional(),
  location: z.string().max(300).default(""),
  mode: z.string().max(100).default("").describe("e.g. Remote, Hybrid, On-site"),
  salary: z.string().max(200).default(""),
  deadline: z.iso.date().nullable().default(null),
  language: z.string().max(60).default("English").describe("The language the documents are written in"),
});

export const writtenMatchSchema = z
  .array(
    z.object({
      requirement: z.string().max(300),
      result: z.enum(["covered", "partial", "gap"]),
      note: z.string().max(300).nullable().default(null),
    }),
  )
  .max(30)
  .default([]);

export type WrittenApplication = {
  /** The profile it was written from (E24-6); the first when it's missing. */
  profileId?: string;
  posting: string;
  postingUrl: string;
  postingId: string | null;
  details: z.output<typeof writtenDetailsSchema>;
  resume: z.output<typeof writtenResumeSchema>;
  letter: z.output<typeof writtenLetterSchema>;
  match: z.output<typeof writtenMatchSchema>;
  note: string;
  /** Require this profile. The connector always sets it; a missing id does not fall through to another profile. */
  strict?: boolean;
};

/** The cover letter's parts, as the AI's are made (src/lib/ai/tasks/write-cover-letter.ts). */
function letterUnits(letter: z.output<typeof writtenLetterSchema>, signOff: string): Unit[] {
  const tidy = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n");
  return unitsSchema.parse([
    ...(letter.recipient.trim() ? [{ id: "recipient", label: FRAME_LABELS.recipient, text: tidy(letter.recipient) }] : []),
    ...(letter.greeting.trim() ? [{ id: "greeting", label: FRAME_LABELS.greeting, text: letter.greeting.trim() }] : []),
    ...withoutFrame(letter.paragraphs, signOff)
      .filter((paragraph) => paragraph.text.trim())
      .map((paragraph, index) => ({ id: `paragraph:${index + 1}`, label: paragraph.label.trim() || `Paragraph ${index + 1}`, text: paragraph.text.trim() })),
    { id: SIGN_OFF_UNIT, label: "Sign-off", text: signOff },
  ]);
}

/** The tone's sign-off for a letter in English or without its own, else the letter's. */
function signOffFor(letter: z.output<typeof writtenLetterSchema>, tone: Tone, language: string): string {
  const english = /^english$/i.test(language.trim() || "English");
  return english || !letter.sign_off.trim() ? TONES[tone].signOff : letter.sign_off.trim();
}

/** The units with names and numbers `sources` don't back marked; the recipient and greeting aren't claims about the candidate. */
function checked(units: Unit[], sources: FactSources): Unit[] {
  return guardUnits(units, sources).map((unit) => (isFrameUnit(unit.id) ? units.find((entry) => entry.id === unit.id)! : unit));
}

/** The resume's parts, without a Skills part that no skill was left for: it would be a heading over nothing. */
function tailoredUnits(profile: ProfileData, answer: z.output<typeof writtenResumeSchema>, language: string): Unit[] {
  return resumeUnits(profile, answer, documentLabels(language)).filter((unit) => unit.id !== "skills" || unit.text);
}

/** What a written resume asked for that isn't on it, so Claude can tell the user rather than think it's there. */
export type Dropped = Partial<Record<"roles" | "projects" | "education" | "skills", string[]>>;

function droppedFrom(profile: ProfileData, answer: z.output<typeof writtenResumeSchema>, units: Unit[]): Dropped | undefined {
  const unknown = (asked: { id: string }[], known: { id: string }[]) => [...new Set(asked.map((entry) => entry.id))].filter((id) => !known.some((entry) => entry.id === id));
  // Read off the Skills part itself, so skills past the most a resume holds are listed too.
  const kept = skillNamesIn(units.find((unit) => unit.id === "skills")?.text ?? "");
  const dropped = Object.entries({
    roles: unknown(answer.roles, profile.experience),
    projects: unknown(answer.projects, profile.projects),
    education: unknown(answer.education, profile.education),
    skills: [...new Set(answer.skills)].filter((name) => !kept.some((skill) => sameName(skill, name))),
  }).filter(([, items]) => items.length > 0);
  return dropped.length > 0 ? Object.fromEntries(dropped) : undefined;
}

export const unverifiedOf = (units: Unit[]) =>units.filter((unit) => unit.unverified?.length).map((unit) => ({ part: unit.label, items: unit.unverified! }));

const matchOf = (items: z.output<typeof writtenMatchSchema>): Match => ({
  items: items.map((item) => ({ requirement: item.requirement, result: item.result, skill: null, experienceIds: [], note: item.note })),
});

/** Saves an application Claude wrote; returns its id, the parts marked "check this" and what was left off the resume. */
export async function saveWrittenApplication(input: WrittenApplication): Promise<{ applicationId: string; unverified: { part: string; items: string[] }[]; dropped?: Dropped }> {
  const strict = input.strict === true;
  const [fullProfile, settings, own] = await Promise.all([
    loadProfile(input.profileId, prisma, strict),
    loadSettings(),
    loadProfileSettings(input.profileId, prisma, strict),
  ]);
  // A section that's off on the base resume isn't on it (#297).
  const profile = withoutSectionsOff(fullProfile, own.resumeSections);
  const { details } = input;
  const extracted: Extracted = {
    title: details.title?.trim() || null,
    company: details.company.trim() || null,
    role: details.role.trim() || null,
    location: details.location.trim() || null,
    mode: details.mode.trim() || null,
    salary: details.salary.trim() || null,
    deadline: details.deadline,
    requirements: input.match.map((item) => ({ text: item.requirement, kind: "other", skill: null, years: null, language: null })),
    asksForReferences: false,
    language: details.language.trim() || null,
  };
  const match = matchOf(input.match);

  const tone = settings.defaultTone;
  let resume = tailoredUnits(profile, input.resume, details.language);
  const dropped = droppedFrom(profile, input.resume, resume);
  let letter = letterUnits(input.letter, signOffFor(input.letter, tone, details.language));
  if (settings.strict) {
    const facts = input.note.trim() ? [input.note.trim()] : [];
    resume = checked(resume, guardSources(profile, extracted, input.posting, facts));
    letter = checked(letter, guardSources(profile, extracted, input.posting, facts, { correspondence: true }));
  }

  const applicationId = await createApplicationFromDocuments({
    reading: { posting: input.posting, extracted, extractedWith: WRITTEN_IN_CLAUDE, matchedWith: WRITTEN_IN_CLAUDE },
    documents: { resume, resumeWith: WRITTEN_IN_CLAUDE, letter, letterWith: WRITTEN_IN_CLAUDE },
    match,
    details: {
      title: details.title?.trim() || [details.role, details.company].filter((part) => part.trim()).join(" · "),
      company: details.company.trim(),
      role: details.role.trim(),
      location: details.location.trim(),
      mode: details.mode.trim(),
      salary: details.salary.trim(),
      deadline: details.deadline ?? "",
    },
    postingUrl: input.postingUrl,
    tone,
    note: input.note,
    claim: { kind: "connector", postingId: input.postingId },
    profileId: input.profileId,
    language: details.language.trim() || DEFAULT_DOCUMENT_LANGUAGE,
    strict,
  });
  return { applicationId, unverified: unverifiedOf([...resume, ...letter]), ...(dropped ? { dropped } : {}) };
}

export const RESUME_FROZEN = "This application was sent with a shared resume, so its resume stays as it was sent, even back in Draft. Only the cover letter and match can be changed.";

export type WrittenRevision = {
  resume?: z.output<typeof writtenResumeSchema>;
  letter?: z.output<typeof writtenLetterSchema>;
  match?: z.output<typeof writtenMatchSchema>;
  /** What the user asked to change, for the documents' version history. */
  change: string;
};

/**
 * Replaces the resume, the cover letter or the match of a Draft, checked as
 * saveWrittenApplication checks them. A sent application keeps the resume it
 * was sent with (#299), so only a Draft changes. Each changed document gets a
 * version, as a change from the refine chat does.
 */
export async function reviseWrittenApplication(
  applicationId: string,
  revision: WrittenRevision,
  options?: { strict?: boolean },
): Promise<{ error: string } | { unverified: { part: string; items: string[] }[]; ownCopy?: boolean; leftGroup?: string; resumeFrozen?: boolean; dropped?: Dropped }> {
  const application = await prisma.application.findUnique({
    where: { id: applicationId, awaitingReview: false },
    select: {
      status: true,
      tone: true,
      language: true,
      sections: true,
      postingText: true,
      extracted: true,
      title: true,
      company: true,
      role: true,
      location: true,
      mode: true,
      salary: true,
      profileId: true,
      groupResumeId: true,
      frozenGroupResume: true,
      groupResume: { select: { id: true } },
      documents: { select: { kind: true } },
    },
  });
  if (!application) return { error: "That application no longer exists." };
  if (application.status !== ApplicationStatus.DRAFT) return { error: "Only a Draft can be changed: this application was sent, and keeps what it was sent with." };
  const strict = options?.strict === true;
  if (strict && !application.profileId) return { error: REVISE_PROFILE_DELETED };
  // The web app keeps a sent shared resume as it was, back in Draft too (#299): only the rest changes.
  const resumeFrozen = Boolean(revision.resume) && application.frozenGroupResume !== null;
  if (resumeFrozen) {
    if (!revision.letter && !revision.match) return { error: RESUME_FROZEN };
    revision = { ...revision, resume: undefined };
  }
  const has = (kind: DocumentKind) => application.documents.some((document) => document.kind === kind);
  let liveGroupId = application.frozenGroupResume === null && application.groupResume ? application.groupResume.id : null;
  if (revision.resume && !has(DocumentKind.RESUME) && !liveGroupId) {
    return { error: "This application has no tailored resume. The user can write one from the application in Casefile Jobs." };
  }
  if (revision.letter && !has(DocumentKind.COVER_LETTER)) return { error: "This application has no cover letter. The user can write one from the application in Casefile Jobs." };

  // The application's own profile (E24), with its own sections when it has them, or its base resume's (#297).
  const [fullProfile, settings, own, facts] = await Promise.all([
    loadProfile(application.profileId, prisma, strict),
    loadSettings(),
    loadProfileSettings(application.profileId, prisma, strict),
    loadFactTexts(applicationId),
  ]);
  const sections = sectionLayoutSchema.safeParse(application.sections);
  const profile = withoutSectionsOff(fullProfile, sections.success ? sections.data : own.resumeSections);
  const language = application.language || "English";
  let resume = revision.resume ? tailoredUnits(profile, revision.resume, language) : null;
  const dropped = resume && revision.resume ? droppedFrom(profile, revision.resume, resume) : undefined;
  let letter = revision.letter ? letterUnits(revision.letter, signOffFor(revision.letter, application.tone, language)) : null;
  if (settings.strict) {
    const extracted = extractedOf(application);
    if (resume) resume = checked(resume, guardSources(profile, extracted, application.postingText, facts));
    if (letter) letter = checked(letter, guardSources(profile, extracted, application.postingText, facts, { correspondence: true }));
  }

  // A resume written for this one posting mustn't change the other members' or
  // put its company on a shared one: the application takes its own copy first.
  const ownCopy = Boolean(resume && liveGroupId);
  // The group's name, so the reply can say which one it left.
  let leftGroup: string | undefined;
  if (ownCopy) {
    leftGroup = (await leaveGroupResume(applicationId)).groupName;
    liveGroupId = null;
  }

  let leftOut: Trimmed | null = null;
  const write = async () => {
    await updateDocuments(
      applicationId,
      async (documents, tx) => {
        if (resume) {
          // What's left out stays out (#217). The revision holds every part of the profile, so the parts
          // left out come off it again, and Put back brings the revised part rather than the old one.
          const rawTrimmed = (await tx.document.findUniqueOrThrow({ where: { applicationId_kind: { applicationId, kind: DocumentKind.RESUME } }, select: { trimmed: true } })).trimmed;
          const trimmed = trimmedSchema.safeParse(rawTrimmed);
          const cuts = trimmed.success ? trimmed.data : [];
          const units = resume;
          const out = new Set(cuts.flatMap((cut) => (cut.kind === "unit" ? [cut.unit.id] : [])));
          // Bullets taken off to fit the page that the revision has again are no longer left out, as after restoring a version.
          leftOut = cuts.flatMap((cut): Trimmed => {
            if (cut.kind === "bullets") return cut.lines.every((line) => units.find((unit) => unit.id === cut.unitId)?.text.includes(line)) ? [] : [cut];
            const revised = units.find((unit) => unit.id === cut.unit.id);
            return [revised ? { ...cut, unit: revised } : cut];
          });
          if (cuts.length === 0) leftOut = null;
          documents.RESUME = units.filter((unit) => !out.has(unit.id));
        }
        if (letter && documents.COVER_LETTER) {
          // The sender, date and signature stay, and the recipient and greeting when none was written.
          const frame: Partial<Frame> = Object.fromEntries(documents.COVER_LETTER.filter((unit) => isFrameUnit(unit.id)).map((unit) => [unit.id, unit.text]));
          documents.COVER_LETTER = withFrame(letter, frame);
        }
        if (revision.match) await tx.application.update({ where: { id: applicationId }, data: { match: matchOf(revision.match), matchedWith: WRITTEN_IN_CLAUDE } });
      },
      { version: { cause: VersionCause.REFINED, detail: revision.change } },
    );
    // Written after the document itself: updateDocuments checks it wasn't changed meanwhile.
    const cuts = leftOut as Trimmed | null;
    if (cuts) {
      await prisma.document.update({ where: { applicationId_kind: { applicationId, kind: DocumentKind.RESUME } }, data: { trimmed: cuts.length > 0 ? cuts : Prisma.DbNull } });
    }
  };
  try {
    await write();
  } catch (error) {
    if (leftGroup === undefined) throw error;
    // Leaving was saved on its own, and a retry finds no group to report, so this reply has to say it.
    // Not put back: rejoining deletes the application's own resume, and clears an opt-out it may have had before.
    logServerError("connector change after leaving a resume group", error);
    return {
      error: `Saving the change failed. This application had already left the resume group "${leftGroup}" and now has its own resume; tell the user. Read it with get_application before trying again.`,
    };
  }
  return {
    unverified: unverifiedOf([...(resume ?? []), ...(letter ?? [])]),
    ...(ownCopy ? { ownCopy, leftGroup } : {}),
    ...(resumeFrozen ? { resumeFrozen } : {}),
    ...(dropped ? { dropped } : {}),
  };
}
