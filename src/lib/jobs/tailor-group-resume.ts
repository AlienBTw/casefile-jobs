import "server-only";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { VersionCause } from "@/generated/prisma/enums";
import { getAiProvider } from "@/lib/ai";
import { loadTaskOptions } from "@/lib/ai/task-options";
import { tailorResume } from "@/lib/ai/tasks";
import { extractedOf, matchSchema, trimmedSchema, type Extracted, type Match, type Requirement, type Trimmed } from "@/lib/application-data";
import { resolveDocumentLanguage } from "@/lib/document-language";
import { saveGroupVersion } from "@/lib/group-resumes";
import { prisma } from "@/lib/prisma";
import { loadProfile } from "@/lib/profile-data";
import { loadProfileSettings } from "@/lib/profiles";
import { sectionLayoutSchema, withoutSectionsOff } from "@/lib/resume-sections";

import { defineJob } from "./runner";

export const tailorGroupJobKey = (groupResumeId: string) => `tailor-group:${groupResumeId}`;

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
          where: { awaitingReview: false },
          orderBy: { updatedAt: "desc" },
          include: { facts: { select: { text: true }, orderBy: [{ sort: "asc" }, { createdAt: "asc" }] } },
        },
      },
    });

    const [provider, options, fullProfile, own] = await Promise.all([
      getAiProvider(),
      loadTaskOptions(),
      loadProfile(group.profileId),
      loadProfileSettings(group.profileId),
    ]);
    const ownSections = sectionLayoutSchema.safeParse(group.sections);
    const profile = withoutSectionsOff(fullProfile, ownSections.success ? ownSections.data : own.resumeSections);

    const members = group.applications;
    const reqSeen = new Set<string>();
    const requirements: Requirement[] = [];
    const matchItems: Match["items"] = [];
    const matchSeen = new Set<string>();
    const facts = new Set<string>();
    if (focusNote?.trim()) facts.add(focusNote.trim());

    for (const app of members) {
      const ext = extractedOf(app);
      for (const req of ext.requirements) {
        const key = req.text.trim().toLowerCase();
        if (key && !reqSeen.has(key)) {
          reqSeen.add(key);
          requirements.push(req);
        }
      }
      const parsedMatch = matchSchema.safeParse(app.match);
      if (parsedMatch.success) {
        for (const item of parsedMatch.data.items) {
          const key = item.requirement.trim().toLowerCase();
          if (key && !matchSeen.has(key)) {
            matchSeen.add(key);
            matchItems.push(item);
          }
        }
      }
      for (const fact of app.facts) {
        if (fact.text.trim()) facts.add(fact.text.trim());
      }
    }

    const firstMember = members[0];
    const extracted: Extracted = {
      title: group.name,
      company: members.length > 1 ? `${members.length} similar companies` : (firstMember?.company || null),
      role: group.name,
      location: firstMember?.location || null,
      mode: firstMember?.mode || null,
      salary: null,
      deadline: null,
      requirements: requirements.slice(0, 30),
      asksForReferences: members.some((app) => extractedOf(app).asksForReferences),
      language: group.language || firstMember?.language || null,
    };

    const posting = members
      .map((app) => {
        const header = [app.role || app.title, app.company].filter(Boolean).join(" — ");
        return [header, app.postingText.slice(0, 3000)].filter(Boolean).join("\n");
      })
      .filter(Boolean)
      .join("\n\n---\n\n")
      .slice(0, 12_000) || group.name;

    await step("Tailoring shared resume");
    const language = resolveDocumentLanguage({
      override: group.language,
      setting: options.language,
      postingLanguage: extracted.language,
    });
    const taskOptions = { ...options, language, signal };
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
      taskOptions,
    );

    const existingTrimmed = trimmedSchema.safeParse(group.trimmed);
    const cuts = existingTrimmed.success ? existingTrimmed.data : [];
    const hiddenUnitIds = new Set(cuts.flatMap((cut) => (cut.kind === "unit" ? [cut.unit.id] : [])));
    const nextTrimmed: Trimmed = cuts.flatMap((cut): Trimmed => {
      if (cut.kind === "bullets") {
        return cut.lines.every((line) => written.data.find((u) => u.id === cut.unitId)?.text.includes(line)) ? [] : [cut];
      }
      const updated = written.data.find((u) => u.id === cut.unit.id);
      return [updated ? { ...cut, unit: updated } : cut];
    });
    const nextUnits = written.data.filter((unit) => !hiddenUnitIds.has(unit.id));

    await prisma.$transaction(async (tx) => {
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
    });

    return { groupResumeId, memberCount: members.length };
  },
});
