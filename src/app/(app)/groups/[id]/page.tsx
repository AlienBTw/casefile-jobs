import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Prisma } from "@/generated/prisma/client";
import { isAiConfigured } from "@/lib/ai/config";
import { atsTargetFromApplications } from "@/lib/ats-readiness";
import { loadGroupResume, loadSharedGroups, loadSuggestionsForGroup } from "@/lib/group-resumes";
import { findUnfinishedJobs } from "@/lib/jobs/runner";
import { tailorGroupJobKey } from "@/lib/jobs/tailor-group-resume";
import { prisma } from "@/lib/prisma";
import { loadProfile } from "@/lib/profile-data";
import { loadProfileSettings } from "@/lib/profiles";
import { sectionLayoutSchema } from "@/lib/resume-sections";
import { loadSettings } from "@/lib/settings-data";
import { loadTheme, loadThemes } from "@/lib/theme-data";
import { BUILT_IN_THEMES } from "@/lib/themes";

import { GroupDetail } from "./group-detail";

export async function generateMetadata({ params }: PageProps<"/groups/[id]">): Promise<Metadata> {
  const { id } = await params;
  const group = await loadGroupResume(id);
  return { title: group ? `${group.name} · Resume group` : "Resume group" };
}

export default async function GroupDetailPage({ params, searchParams }: PageProps<"/groups/[id]">) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const group = await loadGroupResume(id);
  if (!group) notFound();

  const [profile, own, settings, themes, aiReady, suggestions, draftApps, tailorJobs] = await Promise.all([
    loadProfile(group.profileId),
    loadProfileSettings(group.profileId),
    loadSettings(),
    loadThemes(),
    isAiConfigured(),
    loadSuggestionsForGroup(group.id),
    prisma.application.findMany({
      where: {
        awaitingReview: false,
        groupResumeId: null,
        sentAt: null,
        frozenGroupResume: { equals: Prisma.DbNull },
        ...(group.profileId ? { OR: [{ profileId: group.profileId }, { profileId: null }] } : {}),
      },
      orderBy: { updatedAt: "desc" },
      take: 50,
      select: { id: true, title: true, role: true, company: true, location: true },
    }),
    findUnfinishedJobs(tailorGroupJobKey(group.id)),
  ]);

  const shared = (await loadSharedGroups([group.id])).get(group.id);
  const theme = group.theme ?? (await loadTheme(own.baseThemeId)) ?? BUILT_IN_THEMES[0];
  const parsedSections = sectionLayoutSchema.safeParse(group.sections);
  const sections = parsedSections.success ? parsedSections.data : own.resumeSections;
  const versions = await prisma.groupResumeVersion.findMany({
    where: { groupResumeId: group.id },
    orderBy: { createdAt: "desc" },
    take: 30,
    select: { id: true, cause: true, detail: true, createdAt: true },
  });

  const atsTarget = atsTargetFromApplications(
    group.name,
    group.applications,
    [...new Set(suggestions.flatMap((s) => s.sharedSkills))],
  );

  return (
    <GroupDetail
      group={{
        id: group.id,
        name: group.name,
        profileName: group.profile?.name ?? "",
        units: group.units,
        trimmed: group.trimmed,
        theme,
        baseThemeId: own.baseThemeId,
        language: group.language,
        followThemeLayout: group.followThemeLayout,
        showPhoto: group.showPhoto,
        fitToPage: group.fitToPage,
      }}
      waitingCount={group.waitingCount}
      why={shared?.why}
      waiting={shared?.members.filter((member) => member.awaitingReview)}
      liveMembers={group.liveMembers.map((m) => ({
        id: m.id,
        role: m.role || m.title || "Untitled",
        company: m.company || "Company",
        location: m.location,
        status: m.status,
      }))}
      frozenMembers={group.frozenMembers.map((m) => ({
        id: m.id,
        role: m.role || m.title || "Untitled",
        company: m.company || "Company",
        location: m.location,
        status: m.status,
        sentAt: m.sentAt?.toISOString() ?? null,
      }))}
      suggestions={suggestions}
      availableDrafts={draftApps.map((d) => ({
        id: d.id,
        label: [d.role || d.title, d.company, d.location].filter(Boolean).join(" · "),
      }))}
      profile={profile}
      paper={settings.paper}
      atsMode={settings.atsMode}
      atsTarget={atsTarget}
      includeReferences={settings.includeRefs || sections.withReferences === true}
      sections={sections}
      themes={themes}
      versions={versions.map((v) => ({ id: v.id, cause: v.cause, detail: v.detail, createdAt: v.createdAt.toISOString() }))}
      aiReady={aiReady}
      tailoringJobId={tailorJobs.at(-1)?.id ?? null}
      initialTab={query.tab === "resume" ? "resume" : "members"}
    />
  );
}
