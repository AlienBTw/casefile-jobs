import "server-only";

import { z } from "zod";

import { LanguageLevel } from "@/generated/prisma/enums";
import { checkedProfile, type ProfileAnswer } from "@/lib/ai/tasks/extract-profile";
import type { ImportedProfile } from "@/lib/profile-import";
import { MAX_RESUME_CHARACTERS } from "@/lib/resume-text";

// The input of propose_profile_changes: what the resume import's model
// answers, with everything optional and sized, then checked the same way.

/** Everything proposed, as JSON: twice a resume's limit, for the field names around it. */
export const MAX_PROPOSAL_CHARACTERS = MAX_RESUME_CHARACTERS * 2;

const text = (max: number) => z.string().max(max).nullable().optional();
const named = (max: number) => z.string().max(max).default("");
const number = z.number().int().nullable().optional();
const dates = { startYear: number, startMonth: number, endYear: number, endMonth: number, current: z.boolean().optional().describe("True when it hasn't ended") };
const bullets = z.array(z.string().max(1000)).max(30).default([]).describe("One item per point, in the person's words");
const skillList = z.array(z.string().max(100)).max(50).default([]);

export const proposalShape = {
  basics: z
    .object({
      name: text(200),
      headline: text(300),
      email: text(320),
      phone: text(60),
      dob: text(10).describe("YYYY-MM-DD"),
      address: text(300).describe("Street and number"),
      city: text(200),
      country: text(100),
      summary: text(4000),
    })
    .optional(),
  links: z.array(z.object({ label: named(100), url: z.string().max(500) })).max(20).optional(),
  skills: z.array(z.string().max(100)).max(200).optional(),
  languages: z.array(z.object({ name: z.string().max(100), level: z.enum(LanguageLevel).nullable().optional() })).max(30).optional(),
  experience: z
    .array(
      z.object({
        role: named(200),
        company: named(200),
        location: text(200),
        descriptor: text(500).describe("A line describing the company or role"),
        volunteering: z.boolean().optional().describe("True for unpaid volunteer work"),
        ...dates,
        bullets,
        skills: skillList,
      }),
    )
    .max(50)
    .optional(),
  projects: z.array(z.object({ name: z.string().max(200), link: text(500), ...dates, bullets, skills: skillList })).max(50).optional(),
  education: z.array(z.object({ degree: named(300), school: named(300), ...dates, notes: text(1000) })).max(30).optional(),
  certifications: z
    .array(z.object({ name: z.string().max(300), issuer: text(200), year: number, month: number, expiryYear: number, expiryMonth: number, credentialId: text(200), link: text(500) }))
    .max(50)
    .optional(),
  publications: z.array(z.object({ citation: z.string().max(3000), link: text(500) })).max(100).optional(),
  references: z.array(z.object({ name: z.string().max(200), relation: text(200), company: text(200), email: text(320), phone: text(60) })).max(20).optional(),
};

export type ProposalInput = z.infer<z.ZodObject<typeof proposalShape>>;

type Dates = { startYear?: number | null; startMonth?: number | null; endYear?: number | null; endMonth?: number | null; current?: boolean };
const span = (entry: Dates) => ({
  startYear: entry.startYear ?? null,
  startMonth: entry.startMonth ?? null,
  endYear: entry.endYear ?? null,
  endMonth: entry.endMonth ?? null,
  current: entry.current ?? false,
});

/** The proposal as the review and the merge take it, checked like a resume reading without its file. */
export function proposedProfile(input: ProposalInput, today = new Date()): ImportedProfile {
  const basics = input.basics ?? {};
  const answer: ProfileAnswer = {
    basics: {
      name: basics.name ?? null,
      headline: basics.headline ?? null,
      email: basics.email ?? null,
      phone: basics.phone ?? null,
      dob: basics.dob ?? null,
      address: basics.address ?? null,
      city: basics.city ?? null,
      country: basics.country ?? null,
      summary: basics.summary ?? null,
    },
    links: input.links ?? [],
    skills: input.skills ?? [],
    languages: (input.languages ?? []).map((language) => ({ name: language.name, level: language.level ?? null })),
    experience: (input.experience ?? []).map((entry) => ({
      ...entry,
      ...span(entry),
      location: entry.location ?? null,
      descriptor: entry.descriptor ?? null,
      volunteering: entry.volunteering,
    })),
    projects: (input.projects ?? []).map((entry) => ({ ...entry, ...span(entry), link: entry.link ?? null })),
    education: (input.education ?? []).map((entry) => ({ ...entry, ...span(entry), notes: entry.notes ?? null })),
    certifications: (input.certifications ?? []).map((entry) => ({
      name: entry.name,
      issuer: entry.issuer ?? null,
      year: entry.year ?? null,
      month: entry.month ?? null,
      expiryYear: entry.expiryYear ?? null,
      expiryMonth: entry.expiryMonth ?? null,
      credentialId: entry.credentialId ?? null,
      link: entry.link ?? null,
    })),
    publications: (input.publications ?? []).map((entry) => ({ citation: entry.citation, link: entry.link ?? null })),
    references: (input.references ?? []).map((entry) => ({
      name: entry.name,
      relation: entry.relation ?? null,
      company: entry.company ?? null,
      email: entry.email ?? null,
      phone: entry.phone ?? null,
    })),
    levels: null,
  };
  return checkedProfile(answer, null, today);
}

/** Whether there's anything in it to review. */
export function hasProposals(profile: ImportedProfile): boolean {
  return (
    Object.keys(profile.basics).length > 0 ||
    [profile.links, profile.skills, profile.languages, profile.experience, profile.projects, profile.education, profile.certifications, profile.publications, profile.references].some(
      (entries) => entries.length > 0,
    )
  );
}
