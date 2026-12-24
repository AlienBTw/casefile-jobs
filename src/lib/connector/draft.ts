import "server-only";

import { z } from "zod";

import { createApplicationFromDocuments, type ApplicationDetails } from "@/lib/application-create";
import type { Extracted } from "@/lib/application-data";
import { POSTING_LANGUAGE_SETTING } from "@/lib/document-language";
import { breakdownOf } from "@/lib/fit";
import { listingKey } from "@/lib/group-resumes";
import { readPostingJob, type ReadPostingResult } from "@/lib/jobs/read-posting";
import { defineJob } from "@/lib/jobs/runner";
import { sharedResumeFor, type DraftListing } from "@/lib/jobs/tailor-group-resume";
import { writeDocumentsJob } from "@/lib/jobs/write-documents";
import { postingLanguageOf } from "@/lib/posting-groups";
import { prisma } from "@/lib/prisma";
import { loadSettings } from "@/lib/settings-data";

import { ConnectorProfileError, requireLiveProfile } from "./grant";
import { currentFamilyGrant } from "./oauth";

// A draft application asked for from Claude chat (#221, draft_application),
// written by Casefile Jobs' own AI model: read the posting, write the resume and
// cover letter, and create a Draft application, the way New application does
// it, in one go. Nothing is sent.

/** The application's details from what was read, as New application fills them in. */
function detailsFrom(extracted: Extracted): ApplicationDetails {
  return {
    title: extracted.title ?? [extracted.role, extracted.company].filter(Boolean).join(" · "),
    company: extracted.company ?? "",
    role: extracted.role ?? "",
    location: extracted.location ?? "",
    mode: extracted.mode ?? "",
    salary: extracted.salary ?? "",
    deadline: extracted.deadline ?? "",
  };
}

/** The stored profile, still in the current grant. A missing family row or a removed profile fails the draft. */
async function guardDraft(familyId: string | null, profileId: string): Promise<string> {
  if (familyId) {
    const grant = await currentFamilyGrant(familyId);
    if (!grant) throw new ConnectorProfileError("disconnected");
    if (grant.profileIds !== "all" && !grant.profileIds.includes(profileId)) throw new ConnectorProfileError("narrowed");
  }
  return requireLiveProfile(profileId, prisma);
}

/** What's being drafted as a listing to group: its Positions posting's, when it came from one. */
async function draftListing(jobId: string, text: string, postingId: string | null, profileId: string, reading: ReadPostingResult, docLanguage: string): Promise<DraftListing> {
  const stored = postingId ? await prisma.posting.findUnique({ where: { id: postingId } }) : null;
  const score = stored
    ? await prisma.postingScore.findUnique({
        where: { source_externalId_profileId: { source: stored.source, externalId: stored.externalId, profileId } },
        select: { breakdown: true },
      })
    : null;
  const { extracted, match } = reading;
  const scored = (breakdownOf(score?.breakdown) ?? reading.fit?.breakdown)?.requirements;
  const requirements = scored?.length ? scored : extracted.requirements;
  const description = stored?.description || text;
  const role = extracted.role ?? stored?.title ?? "";
  const company = extracted.company ?? stored?.company ?? "";
  const location = extracted.location ?? stored?.place ?? "";
  return {
    offer: {
      id: stored ? listingKey(stored) : `connector:${jobId}`,
      kind: "posting",
      title: stored?.title || role,
      company,
      place: location,
      profileId,
      requirements: requirements.map((entry) => entry.text),
      skills: requirements.flatMap((entry) => entry.skill ?? []),
      description,
      ...(docLanguage === POSTING_LANGUAGE_SETTING ? { language: postingLanguageOf(description) } : {}),
    },
    member: { role, company, location, mode: extracted.mode ?? "", postingText: text, extracted, match, facts: [] },
  };
}

export const connectorDraftJob = defineJob({
  type: "connector-draft",
  input: z.object({
    posting: z.string().trim().min(1).max(100_000),
    /** A checked http(s) link, or "". */
    postingUrl: z.string().max(2000),
    note: z.string().max(2000),
    /** The posting from Find jobs it came from, so it shows as applied for. */
    postingId: z.string().nullable(),
    /** The profile it's written from. Resolved before the job starts; this job does not substitute another. */
    profileId: z.string().min(1),
    /** The refresh family to re-read. Null for a legacy token with no family, which stays all profiles. */
    familyId: z.string().min(1).nullable().default(null),
  }),
  result: z.object({ applicationId: z.string().min(1) }),
  async run({ posting, postingUrl, note, postingId, profileId: asked, familyId }, context) {
    const profileId = await guardDraft(familyId, asked);
    const reading = await readPostingJob.run({ posting, profileId, strict: true }, context);
    const settings = await loadSettings();
    const still = await guardDraft(familyId, asked);
    // Similar listings share one resume, as in the agent's and batch drafts. A note asks for this one's own.
    const shared = note.trim()
      ? null
      : await sharedResumeFor(await draftListing(context.id, posting, postingId, still, reading, settings.docLanguage), { signal: context.signal });
    // Only a group this profile can use: else it would be left with no resume of its own.
    const groupResumeId = shared && (await prisma.groupResume.count({ where: { id: shared, profileId: still } })) ? shared : null;
    const documents = await writeDocumentsJob.run(
      { readJobId: context.id, posting, extracted: reading.extracted, match: reading.match, tone: settings.defaultTone, note, write: groupResumeId ? "letter" : "both", profileId: still, strict: true },
      context,
    );
    const profileForApplication = await guardDraft(familyId, asked);
    const applicationId = await createApplicationFromDocuments({
      reading: { posting, ...reading },
      documents,
      groupResumeId,
      match: reading.match,
      details: detailsFrom(reading.extracted),
      postingUrl,
      tone: settings.defaultTone,
      note,
      // This job claims it, as New application's write job does, so a retry can't make two.
      claim: { kind: "manual", writeJobId: context.id, readJobId: context.id, postingId },
      profileId: profileForApplication,
      strict: true,
    });
    return { applicationId };
  },
});
