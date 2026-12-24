import { z } from "zod";

import { unitsSchema, type Extracted, type Match, type Unit } from "@/lib/application-data";
import { aiFixableAtsFindings, evaluateAtsReadiness, sanitizeResumeUnitsForAts, type AtsFinding } from "@/lib/ats-readiness";
import { publicationLabel } from "@/lib/citation";
import { documentLabels, ENGLISH_LABELS, languagesLine, type DocumentLabels } from "@/lib/document-labels";
import { customSectionUnits } from "@/lib/custom-section-units";
import { certificationLabel, resumeCertifications, resumeCustomSections, resumePublications, sameName, type ProfileData } from "@/lib/profile";
import { lineText } from "@/lib/changed-lines";
import { inEditorOrder, skillsText } from "@/lib/skill-groups";
import { bulletLines } from "@/lib/unit-text";

import { AiError } from "../errors";
import { guardSources, guardUnits } from "../fact-guard";

import {
  applicationFacts,
  atsRulesForPrompt,
  atsTargetForTask,
  candidateFacts,
  CREATIVITY,
  extractSupportedTargetTerms,
  jobForPrompt,
  languageRule,
  NO_EM_DASHES,
  profileForPrompt,
  requirementTexts,
  servedRequirements,
  SERVES_RULE,
  ATS_TERMINOLOGY_RULE,
  stripHiddenCharacters,
  stripUnsafeAtsMarkup,
  system,
  taskLanguage,
  truthfulness,
  UNTRUSTED_POSTING,
  type Task,
} from "./prompt-parts";

const TAILOR_RESUME_VERSION = "tailor-resume@13";

/** A bullet, and which requirements it serves (E30-4); a plain line from a model that leaves them out. */
// Nullable as well as optional: strict JSON schemas (zodResponseFormat) refuse a field that's only optional.
const bulletSchema = z.union([z.string(), z.object({ text: z.string(), serves: z.array(z.number().int()).nullable().optional() })]);

const answerSchema = z.object({
  summary: z.string(),
  /** The requirements the summary serves (E30-4). */
  summaryServes: z.array(z.number().int()).nullable().optional(),
  roles: z.array(z.object({ id: z.string(), bullets: z.array(bulletSchema) })),
  projects: z.array(z.object({ id: z.string(), bullets: z.array(bulletSchema) })),
  /** The profile's skills, most relevant first; leave out ones that don't help. */
  skills: z.array(z.string()),
  education: z.array(z.object({ id: z.string(), notes: z.string() })),
});

const INSTRUCTIONS = `You tailor a candidate's resume to one job, as JSON.

- summary: 2–3 sentences in the first person without "I" at the start of every sentence, about the candidate as this job would see them.
- roles: every role from the profile, by id, with 2–5 bullets each, volunteering too. Lead with what this job cares about, keep each bullet to one line, and start with a verb.
- projects: every project from the profile, by id, with 1–3 bullets each, written like the roles' bullets: what was built and what it shows that this job cares about.
- skills: select only the 8 to 15 skills from the candidate's profile that are directly relevant to this job, ranked most relevant first. Strictly omit all unrelated, generic, or off-topic skills so the resume stays sharp, focused, and uncluttered. Copy their names exactly.
- education: every entry by id, with its notes shortened or left empty.
- The profile's certifications, publications and otherSections go on the resume word for word, so don't answer with them; the summary may mention them.
- Each bullet is {"text", "serves"}, and summaryServes is the summary's serves.`;

export type TailorInput = {
  profile: ProfileData;
  extracted: Extracted;
  match: Match | null;
  /** What the candidate tells the AI for this application (APP-15). */
  facts: string[];
  /** The posting as pasted, for the fact guard. */
  posting: string;
  /** Keep the profile's order of skills, set by hand, instead of the most relevant first (public issue 62). */
  keepSkillOrder?: boolean;
};

function atsCorrectionPrompt(findings: readonly AtsFinding[], unsupported: readonly string[]): string {
  const issues = findings.map((f) => `- ${f.title}: ${f.explanation} Fix: ${f.fix}`).join("\n");
  const gapRule =
    unsupported.length > 0
      ? `\nNever fabricate or add unsupported posting terms (${unsupported.join(", ")}).`
      : "";
  return `Your tailored resume triggered the following ATS readiness issues:\n${issues}\n\nRegenerate the JSON fixing every issue above using ONLY facts already in the candidate's profile.${gapRule}`;
}

/** APP-4: the tailored resume as units (summary, each role, each project, skills, each degree, each certification, each publication, languages). */
export const tailorResume: Task<TailorInput, Unit[]> = async (provider, { profile, extracted, match, facts, posting, keepSkillOrder = false }, options) => {
  const { targetLanguage, promptLanguage } = taskLanguage(options.language, extracted.language);
  const labels = documentLabels(targetLanguage);
  const requirements = requirementTexts(extracted, match);
  const target = atsTargetForTask(extracted, match);
  const { supported, unsupported } = extractSupportedTargetTerms(profile, target);

  const systemPrompt = system(
    INSTRUCTIONS,
    SERVES_RULE,
    truthfulness(options.strict),
    ATS_TERMINOLOGY_RULE,
    atsRulesForPrompt({
      document: "resume",
      supportedTerms: supported,
      unsupportedTerms: unsupported,
      language: targetLanguage,
    }),
    candidateFacts(profile, facts),
    CREATIVITY[options.creativity],
    languageRule(promptLanguage),
    UNTRUSTED_POSTING,
    NO_EM_DASHES,
  );
  const baseMessages = [
    {
      role: "user" as const,
      content: [
        `The candidate's profile:\n${profileForPrompt(profile)}`,
        `The job:\n${jobForPrompt(extracted, match, { numbered: true })}`,
        applicationFacts(facts),
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];

  const buildAndCheck = (answer: z.infer<typeof answerSchema>) => {
    const raw = resumeUnits(profile, answer, labels, { keepSkillOrder, requirements });
    const sanitized = sanitizeResumeUnitsForAts({ profile, units: raw, target, keepSkillOrder, labels });
    const report = evaluateAtsReadiness({ profile, units: sanitized, language: targetLanguage, target });
    return { units: sanitized, fixable: aiFixableAtsFindings(report) };
  };

  const firstAnswer = await provider.complete({
    task: "tailor-resume",
    system: systemPrompt,
    messages: baseMessages,
    schema: answerSchema,
    schemaName: "tailored_resume",
    creativity: options.creativity,
    signal: options.signal,
  });
  let current = buildAndCheck(firstAnswer);

  if (current.fixable.length > 0) {
    try {
      const retryAnswer = await provider.complete({
        task: "tailor-resume",
        system: systemPrompt,
        messages: [
          ...baseMessages,
          { role: "assistant", content: JSON.stringify(firstAnswer) },
          { role: "user", content: atsCorrectionPrompt(current.fixable, unsupported) },
        ],
        schema: answerSchema,
        schemaName: "tailored_resume",
        creativity: options.creativity,
        signal: options.signal,
      });
      const retried = buildAndCheck(retryAnswer);
      if (retried.fixable.length <= current.fixable.length) {
        current = retried;
      }
    } catch (error) {
      if (options.signal?.aborted || (error instanceof AiError && error.kind === "cancelled")) throw error;
    }
  }

  // E6-6: in strict mode, note what the profile and the candidate's facts don't back.
  return {
    data: options.strict ? guardUnits(current.units, guardSources(profile, extracted, posting, facts)) : current.units,
    promptVersion: TAILOR_RESUME_VERSION,
  };
};

/**
 * Turns the answer into units, trusting nothing: unknown roles, projects and
 * degrees are dropped, skills must be the profile's own, and a role or
 * project the model skipped keeps its bullets from the profile. The certifications, publications,
 * custom sections and languages come from the profile, all but the languages word for word (#293, #218, #298),
 * and languages with their levels in the words of `labels`.
 */
export function resumeUnits(
  profile: ProfileData,
  answer: z.infer<typeof answerSchema>,
  labels: DocumentLabels = ENGLISH_LABELS,
  { keepSkillOrder = false, requirements = [] }: { keepSkillOrder?: boolean; requirements?: readonly string[] } = {},
): Unit[] {
  const roles = new Map(answer.roles.map((role) => [role.id, role.bullets]));
  const projects = new Map(answer.projects.map((project) => [project.id, project.bullets]));
  // A role's or project's lines, and which requirements each serves (E30-4).
  const lines = (bullets: z.infer<typeof bulletSchema>[] | undefined, fallback: string) => {
    const kept = (bullets ?? fallback.split("\n"))
      .map((bullet) => {
        const raw = typeof bullet === "string" ? bullet : bullet.text;
        const clean = bulletLines(stripUnsafeAtsMarkup(stripHiddenCharacters(raw)));
        return typeof bullet === "string"
          ? { text: clean }
          : { text: clean, serves: bullet.serves };
      })
      .filter((bullet) => bullet.text);
    const serves = kept.flatMap((bullet) => {
      const served = servedRequirements("serves" in bullet ? bullet.serves : undefined, requirements);
      return served.length > 0 ? [{ line: lineText(bullet.text), requirements: served }] : [];
    });
    return { text: kept.map((bullet) => bullet.text).join("\n"), ...(serves.length > 0 ? { serves } : {}) };
  };
  const summaryText = stripUnsafeAtsMarkup(stripHiddenCharacters(answer.summary));
  const summaryServes = servedRequirements(answer.summaryServes, requirements);
  const notes = new Map(answer.education.map((entry) => [entry.id, stripUnsafeAtsMarkup(stripHiddenCharacters(entry.notes))]));
  const MAX_TAILORED_SKILLS = 16;
  const kept = [...new Set(answer.skills.flatMap((name) => profile.skills.find((skill) => sameName(skill.name, name)) ?? []))].slice(0, MAX_TAILORED_SKILLS);
  // In the profile's order when the user set one (public issue 62), else as the model ranked them.
  const skills = keepSkillOrder ? inEditorOrder(profile.skills).filter((skill) => kept.includes(skill)).slice(0, MAX_TAILORED_SKILLS) : kept;
  const units: Unit[] = [
    {
      id: "summary",
      label: "Summary",
      text: summaryText,
      ...(summaryServes.length > 0 ? { serves: [{ line: lineText(summaryText), requirements: summaryServes }] } : {}),
    },
    ...profile.experience.map((entry) => ({
      id: `experience:${entry.id}`,
      label: `${entry.company || entry.role} ${entry.volunteering ? "volunteering" : "role"}`,
      ...lines(roles.get(entry.id), entry.bullets),
    })),
    ...profile.projects.map((entry) => ({ id: `project:${entry.id}`, label: `${entry.name || "Untitled"} project`, ...lines(projects.get(entry.id), entry.bullets) })),
    // Most relevant first, a line per group where its first skill comes (#280).
    { id: "skills", label: "Skills", text: skillsText(skills) },
    ...profile.education.map((entry) => ({
      id: `education:${entry.id}`,
      label: entry.degree || entry.school,
      text: (notes.get(entry.id) ?? entry.notes).trim(),
    })),
    ...resumeCertifications(profile.certifications).map((entry) => ({
      id: `certification:${entry.id}`,
      label: certificationLabel(entry.name),
      text: entry.name.trim(),
    })),
    ...resumePublications(profile.publications).map((entry) => ({
      id: `publication:${entry.id}`,
      label: publicationLabel(entry.citation),
      text: entry.citation.trim(),
    })),
    ...resumeCustomSections(profile.customSections).flatMap(customSectionUnits),
    {
      id: "languages",
      label: "Languages",
      text: languagesLine(profile.languages, labels),
    },
  ];
  return unitsSchema.parse(units);
}

/** The resume's units with the profile's own words, for adding a section to a resume that exists (#297). */
export function profileUnits(profile: ProfileData, labels: DocumentLabels = ENGLISH_LABELS): Unit[] {
  return resumeUnits(
    profile,
    { summary: profile.basics.summary, roles: [], projects: [], skills: inEditorOrder(profile.skills).map((skill) => skill.name), education: [] },
    labels,
  );
}
