import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { TailoredResume } from "@/components/documents/tailored-documents";
import { DocumentKind } from "@/generated/prisma/enums";
import { loadGroupResume } from "@/lib/group-resumes";
import { verifyPrintAccess } from "@/lib/pdf/print-access";
import { printMetadata } from "@/lib/pdf/print-title";
import { loadProfile } from "@/lib/profile-data";
import { loadProfileSettings } from "@/lib/profiles";
import { sectionLayoutSchema } from "@/lib/resume-sections";
import { loadSettings } from "@/lib/settings-data";
import { loadTheme } from "@/lib/theme-data";
import { BUILT_IN_THEMES, FIT_LEVELS, printCss } from "@/lib/themes";

const fitLevel = (value: string | string[] | undefined) => {
  const level = Number(typeof value === "string" ? value : 0);
  return Number.isInteger(level) && level > 0 ? Math.min(level, FIT_LEVELS) : 0;
};

const printPath = (id: string, fit: number) => (fit > 0 ? `/print/group/${id}?fit=${fit}` : `/print/group/${id}`);

export async function generateMetadata({ params, searchParams }: PageProps<"/print/group/[id]">): Promise<Metadata> {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  await verifyPrintAccess(printPath(id, fitLevel(query.fit)));
  return printMetadata(DocumentKind.RESUME);
}

/** A shared GroupResume on its own (/print/group/{id}), for headless Chromium PDF rendering. */
export default async function PrintGroupResumePage({ params, searchParams }: PageProps<"/print/group/[id]">) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const fit = fitLevel(query.fit);
  await verifyPrintAccess(printPath(id, fit));

  const group = await loadGroupResume(id);
  if (!group) notFound();

  const [profile, own, settings] = await Promise.all([
    loadProfile(group.profileId),
    loadProfileSettings(group.profileId),
    loadSettings(),
  ]);
  const theme = group.theme ?? (await loadTheme(own.baseThemeId)) ?? BUILT_IN_THEMES[0];
  const parsedSections = sectionLayoutSchema.safeParse(group.sections);
  const sections = parsedSections.success ? parsedSections.data : own.resumeSections;

  return (
    <>
      <style>{printCss(theme, settings.paper, fit)}</style>
      <TailoredResume
        resume={{ units: group.units, theme, ...(group.trimmed?.length ? { trimmed: group.trimmed } : {}) }}
        profile={profile}
        paper={settings.paper}
        followThemeLayout={group.followThemeLayout}
        atsMode={settings.atsMode}
        showPhoto={group.showPhoto}
        language={group.language}
        includeReferences={settings.includeRefs || sections.withReferences === true}
        sections={sections}
        fit={fit}
      />
    </>
  );
}
