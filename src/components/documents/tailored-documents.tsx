import type { DateFormat, PaperSize, Tone } from "@/generated/prisma/enums";
import type { DocumentData } from "@/lib/application-documents";
import type { ProfileData } from "@/lib/profile";
import type { SectionLayout } from "@/lib/resume-sections";
import { effectiveResumeLayout } from "@/lib/themes";

import { CoverLetterDocument } from "./cover-letter-document";
import type { UnitRenderer } from "./document-page";
import { ResumeDocument } from "./resume-document";

// An application's tailored documents, drawn the same way on its page and
// for its PDFs (E8-8); only the page passes a unit renderer.

export function TailoredResume({
  resume,
  profile,
  paper,
  followThemeLayout,
  atsMode = false,
  showPhoto,
  language,
  includeReferences,
  sections,
  fit = 0,
  renderUnit,
}: {
  resume: DocumentData;
  profile: ProfileData;
  paper: PaperSize;
  /** The theme's own layout, sidebar included; otherwise its sidebar folds into a single column (APP-4). */
  followThemeLayout: boolean;
  /** Opt-in ATS-safe single-column override; forces linear SINGLE layout while keeping margins and Fit to one page. */
  atsMode?: boolean;
  /** The application's Photo switch (#224); null follows the profile. */
  showPhoto: boolean | null;
  language: string;
  includeReferences: boolean;
  /** Its sections' order and which are off (#297). */
  sections: SectionLayout;
  /** Fit-to-one-page squeeze level (0..FIT_LEVELS). */
  fit?: number;
  renderUnit?: UnitRenderer;
}) {
  return (
    <ResumeDocument
      theme={resume.theme}
      profile={profile}
      paper={paper}
      units={resume.units}
      layout={effectiveResumeLayout(resume.theme.layout, { atsMode, followThemeLayout })}
      atsMode={atsMode}
      showPhoto={showPhoto}
      language={language}
      includeReferences={includeReferences}
      sections={sections}
      fit={fit}
      renderUnit={renderUnit}
    />
  );
}

export function TailoredLetter({
  letter,
  profile,
  paper,
  company,
  location,
  tone,
  date,
  dateFormat,
  language,
  renderUnit,
}: {
  letter: DocumentData;
  profile: ProfileData;
  paper: PaperSize;
  company: string;
  location: string;
  tone: Tone;
  date: Date;
  dateFormat: DateFormat;
  language: string;
  renderUnit?: UnitRenderer;
}) {
  return (
    <CoverLetterDocument
      theme={letter.theme}
      paper={paper}
      basics={profile.basics}
      links={profile.links}
      units={letter.units}
      company={company}
      location={location}
      tone={tone}
      date={date}
      dateFormat={dateFormat}
      language={language}
      renderUnit={renderUnit}
    />
  );
}
