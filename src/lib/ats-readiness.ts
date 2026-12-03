import { DateStyle, LinkStyle, ThemeLayout } from "@/generated/prisma/enums";
import { extractedSchema, matchSchema, type Match, type Requirement, type Unit } from "@/lib/application-data";
import { citationText } from "@/lib/citation";
import { documentLabels, ENGLISH_LABELS, type DocumentLabels } from "@/lib/document-labels";
import { formatDateRange, sameName, type DateSpan, type ProfileData } from "@/lib/profile";
import { contactItems, resumeContent, sectionsWithContent } from "@/lib/resume-content";
import {
  BUILT_IN_SECTIONS,
  DEFAULT_SECTION_LAYOUT,
  isCustomKey,
  sectionHeading,
  sectionOfUnit,
  shownSections,
  type BuiltInSection,
  type SectionLayout,
} from "@/lib/resume-sections";
import { inEditorOrder, skillNamesIn, skillsText } from "@/lib/skill-groups";
import type { ThemeData } from "@/lib/themes";
import { bulletLines, isBulletUnit, isVerbatimUnit } from "@/lib/unit-text";
import { contactHref, validateProfileLinkUrl } from "@/lib/web-link";

export type AtsSeverity = "pass" | "info" | "warning" | "error";
export type AtsCategory = "contact" | "headings" | "dates" | "layout" | "acronyms" | "keywords" | "content";
export type AtsFindingOwner = "ai" | "user" | "layout";

export type AtsFinding = {
  id: string;
  category: AtsCategory;
  severity: AtsSeverity;
  title: string;
  explanation: string;
  fix: string;
  /** Primary profile/resume section affected by this finding, for inline editor placement. */
  section?: string;
  /** All affected section keys when a finding spans multiple sections. */
  sections?: string[];
  /** Specific resume unit IDs affected by this finding (e.g. "experience:e1", "skills"). */
  unitIds?: string[];
  /** Who can resolve this finding: AI output quality, user profile/input, or theme layout. */
  owner?: AtsFindingOwner;
  /** Whether deterministic sanitization/AI retry can resolve it automatically. */
  autoFixable?: boolean;
};

export type AtsKeywordItem = {
  term: string;
  matched: boolean;
  supportedByProfile: boolean;
  source?: string;
};

export type AtsKeywordCoverage = {
  targetLabel: string;
  matched: AtsKeywordItem[];
  missingSupported: AtsKeywordItem[];
  missingUnsupported: AtsKeywordItem[];
  percent: number;
  total: number;
};

export type AtsAcronymHint = {
  acronym: string;
  longForm: string;
  missing: "acronym" | "long-form";
};

export type AtsTarget = {
  label: string;
  requirements?: readonly Requirement[];
  match?: Match | null;
  terms?: readonly string[];
};

export type AtsReadinessInput = {
  profile: ProfileData;
  units?: Unit[];
  theme?: Pick<ThemeData, "name" | "layout" | "linkStyle" | "dateStyle">;
  effectiveLayout?: ThemeLayout;
  sections?: SectionLayout;
  language?: string | null;
  includeReferences?: boolean;
  target?: AtsTarget | null;
  today?: Date;
};

export type AtsReadinessReport = {
  status: "ready" | "needs-attention" | "issues";
  passedCount: number;
  warningCount: number;
  errorCount: number;
  infoCount: number;
  findings: AtsFinding[];
  acronyms: AtsAcronymHint[];
  keywords: AtsKeywordCoverage | null;
};

const STANDARD_HEADING_ALIASES: Record<BuiltInSection, readonly string[]> = {
  summary: ["profile", "summary", "professional summary", "about", "objective", "career summary"],
  experience: ["experience", "work experience", "professional experience", "employment", "employment history", "career history"],
  volunteering: ["volunteering", "volunteer experience", "community involvement"],
  projects: ["projects", "selected projects", "key projects"],
  education: ["education", "academic background", "qualifications"],
  certifications: ["certifications", "licenses and certifications", "certificates", "licenses"],
  publications: ["publications", "research", "papers"],
  references: ["references"],
  skills: ["skills", "technical skills", "core competencies", "competencies"],
  languages: ["languages"],
};

const LABEL_KEY_BY_SECTION: Record<BuiltInSection, keyof DocumentLabels> = {
  summary: "profile",
  experience: "experience",
  volunteering: "volunteering",
  projects: "projects",
  education: "education",
  certifications: "certifications",
  publications: "publications",
  references: "references",
  skills: "skills",
  languages: "languages",
};

const ACRONYM_PAIRS: readonly { acronym: string; longForm: string; pattern?: RegExp }[] = [
  { acronym: "ATS", longForm: "Applicant Tracking System" },
  { acronym: "SEO", longForm: "Search Engine Optimization" },
  { acronym: "UX", longForm: "User Experience" },
  { acronym: "UI", longForm: "User Interface" },
  { acronym: "WCAG", longForm: "Web Content Accessibility Guidelines" },
  { acronym: "CI/CD", longForm: "Continuous Integration", pattern: /(?<![A-Za-z0-9])CI\/CD(?![A-Za-z0-9])/i },
  { acronym: "API", longForm: "Application Programming Interface" },
  { acronym: "SQL", longForm: "Structured Query Language" },
  { acronym: "ML", longForm: "Machine Learning" },
  { acronym: "AI", longForm: "Artificial Intelligence" },
  { acronym: "LLM", longForm: "Large Language Model" },
  { acronym: "NLP", longForm: "Natural Language Processing" },
  { acronym: "AWS", longForm: "Amazon Web Services" },
  { acronym: "GCP", longForm: "Google Cloud Platform" },
  { acronym: "K8s", longForm: "Kubernetes", pattern: /(?<![A-Za-z0-9])K8s(?![A-Za-z0-9])/i },
  { acronym: "QA", longForm: "Quality Assurance" },
  { acronym: "PM", longForm: "Product Management" },
  { acronym: "B2B", longForm: "Business-to-Business" },
  { acronym: "SaaS", longForm: "Software as a Service", pattern: /(?<![A-Za-z0-9])SaaS(?![A-Za-z0-9])/i },
  { acronym: "KPI", longForm: "Key Performance Indicator" },
  { acronym: "OKR", longForm: "Objectives and Key Results" },
  { acronym: "GDPR", longForm: "General Data Protection Regulation" },
  { acronym: "RAG", longForm: "Retrieval-Augmented Generation" },
  { acronym: "TDD", longForm: "Test-Driven Development" },
  { acronym: "SSO", longForm: "Single Sign-On" },
  { acronym: "ETL", longForm: "Extract, Transform, Load" },
];

const KEYWORD_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "experience",
  "for",
  "from",
  "good",
  "have",
  "in",
  "is",
  "knowledge",
  "must",
  "nice",
  "of",
  "on",
  "or",
  "plus",
  "preferred",
  "proficiency",
  "required",
  "skills",
  "skill",
  "strong",
  "the",
  "to",
  "understanding",
  "with",
  "working",
  "year",
  "years",
  "yrs",
]);

function normalizeHeading(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Symbol-preserving tokenization so C++, C#, .NET, Node.js, Next.js, CI/CD stay distinct from substrings. */
export function tokenizeAtsTerms(text: string): string[] {
  const cleaned = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/([a-z0-9])\+\+/gi, "$1plusplus")
    .replace(/([a-z0-9])#/gi, "$1sharp")
    .replace(/(^|[\s(/,;])\.net\b/gi, "$1dotnet")
    .replace(/\bnode\.js\b/gi, "nodejs")
    .replace(/\bnext\.js\b/gi, "nextjs")
    .replace(/\bvue\.js\b/gi, "vuejs")
    .replace(/\breact\.js\b/gi, "react")
    .replace(/\bci\/cd\b/gi, "cicd");

  return cleaned
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

function containsTokenSequence(haystack: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let i = 0; i <= haystack.length - needle.length; i++) {
    let matched = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasAcronym(text: string, pair: (typeof ACRONYM_PAIRS)[number]): boolean {
  if (pair.pattern) return pair.pattern.test(text);
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegex(pair.acronym)}(?![A-Za-z0-9])`).test(text);
}

function hasLongForm(text: string, longForm: string): boolean {
  const normalizedText = text.toLowerCase().replace(/[-–,/]+/g, " ").replace(/\s+/g, " ");
  const normalizedForm = longForm.toLowerCase().replace(/[-–,/]+/g, " ").replace(/\s+/g, " ");
  return new RegExp(`(?<![a-z0-9])${escapeRegex(normalizedForm)}(?![a-z0-9])`, "i").test(normalizedText);
}

function isInvertedDateSpan(span: DateSpan): boolean {
  if (span.current || span.startYear === null || span.endYear === null) return false;
  if (span.endYear < span.startYear) return true;
  return span.endYear === span.startYear && span.startMonth !== null && span.endMonth !== null && span.endMonth < span.startMonth;
}

function checkContact(profile: ProfileData, theme: AtsReadinessInput["theme"], labels: DocumentLabels, today: Date): AtsFinding[] {
  const findings: AtsFinding[] = [];
  const { basics } = profile;
  const linkStyle = theme?.linkStyle ?? LinkStyle.LABEL;
  const renderedContacts = contactItems(basics, profile.links, { linkStyle, today, labels });

  if (!basics.name.trim()) {
    findings.push({
      id: "contact-missing-name",
      category: "contact",
      severity: "error",
      title: "Missing candidate name",
      explanation: "Your profile has no name, so the resume header falls back to a placeholder and ATS parsers cannot index your identity.",
      fix: "Add your full name in Profile → Basics.",
      section: "contact",
      owner: "user",
      autoFixable: false,
    });
  }

  const email = basics.email.trim();
  const emailHref = email ? contactHref(email) : null;
  if (!email) {
    findings.push({
      id: "contact-missing-email",
      category: "contact",
      severity: "error",
      title: "Missing email address",
      explanation: "ATS parsers require an email address to create and deduplicate your candidate record.",
      fix: "Add a reachable email address in Profile → Basics.",
      section: "contact",
      owner: "user",
      autoFixable: false,
    });
  } else if (!emailHref || !emailHref.startsWith("mailto:")) {
    findings.push({
      id: "contact-invalid-email",
      category: "contact",
      severity: "error",
      title: "Email address may not parse",
      explanation: `“${email}” does not look like a standard email address, so ATS extractors may drop it.`,
      fix: "Update the email field in Profile → Basics to a valid address such as name@example.com.",
      section: "contact",
      owner: "user",
      autoFixable: false,
    });
  }

  if (!basics.phone.trim()) {
    findings.push({
      id: "contact-missing-phone",
      category: "contact",
      severity: "warning",
      title: "Phone number is missing",
      explanation: "Many ATS forms auto-populate a phone field from your resume header and flag records without one.",
      fix: "Add a phone number with country code in Profile → Basics.",
      section: "contact",
      owner: "user",
      autoFixable: false,
    });
  }

  if (!basics.city.trim() && !basics.country.trim()) {
    findings.push({
      id: "contact-missing-location",
      category: "contact",
      severity: "warning",
      title: "Location is missing",
      explanation: "Recruiters filter ATS searches by city or country; without a location your profile can be skipped.",
      fix: "Add your city and country in Profile → Basics.",
      section: "contact",
      owner: "user",
      autoFixable: false,
    });
  }

  const badLinks = profile.links.filter((link) => !validateProfileLinkUrl(link.url).ok);
  if (badLinks.length > 0) {
    const names = badLinks.map((link) => link.label.trim() || link.url.trim() || "Untitled link").join(", ");
    findings.push({
      id: "contact-invalid-links",
      category: "contact",
      severity: "warning",
      title: "Profile link URL may not parse",
      explanation: `${badLinks.length === 1 ? "This link is" : "These links are"} excluded from your resume contacts because the URL is invalid: ${names}.`,
      fix: "Fix or remove invalid URLs in Profile → Basics using full https:// addresses.",
      section: "contact",
      owner: "user",
      autoFixable: false,
    });
  }

  if (theme?.linkStyle === LinkStyle.LABEL && profile.links.some((link) => validateProfileLinkUrl(link.url).ok)) {
    findings.push({
      id: "contact-link-style-labels",
      category: "contact",
      severity: "info",
      title: "Profile links render as labels only",
      explanation: "Your theme prints link labels (e.g. “LinkedIn”) with clickable PDF annotations, which plain-text ATS extractors can miss.",
      fix: "Switch Links to Short addresses in Customize if you target plain-text portals.",
      section: "layout",
      owner: "layout",
      autoFixable: false,
    });
  }

  const hasErrorsOrWarnings = findings.some((f) => f.severity === "error" || f.severity === "warning");
  if (!hasErrorsOrWarnings && renderedContacts.length > 0) {
    findings.push({
      id: "contact-complete",
      category: "contact",
      severity: "pass",
      title: "Contact details are ATS-parseable",
      explanation: "Name, email, phone, location, and profile links are present and cleanly formatted in the header.",
      fix: "No action needed.",
      section: "contact",
      owner: "user",
      autoFixable: false,
    });
  }

  return findings;
}

function checkHeadings(
  visibleSections: readonly string[],
  sections: SectionLayout,
  labels: DocumentLabels,
): AtsFinding[] {
  const findings: AtsFinding[] = [];
  const builtInSet = new Set<string>(BUILT_IN_SECTIONS);
  let customHeadingCount = 0;

  for (const key of visibleSections) {
    if (builtInSet.has(key)) {
      const section = key as BuiltInSection;
      const usual = String(labels[LABEL_KEY_BY_SECTION[section]]);
      const heading = sectionHeading(sections, section, usual);
      const normalized = normalizeHeading(heading);
      const allowed = new Set<string>([
        normalizeHeading(usual),
        normalizeHeading(String(ENGLISH_LABELS[LABEL_KEY_BY_SECTION[section]])),
        ...STANDARD_HEADING_ALIASES[section],
      ]);
      if (!allowed.has(normalized)) {
        customHeadingCount += 1;
        findings.push({
          id: `heading-custom-${section}`,
          category: "headings",
          severity: "warning",
          title: `Non-standard heading “${heading}”`,
          explanation: `The “${ENGLISH_LABELS[LABEL_KEY_BY_SECTION[section]]}” section was renamed to “${heading}”. Older ATS parsers rely on standard section headings to classify entries.`,
          fix: `Reset the “${ENGLISH_LABELS[LABEL_KEY_BY_SECTION[section]]}” heading back to “${usual}” under Sections.`,
          section,
          sections: [section, "headings"],
          owner: "user",
          autoFixable: false,
        });
      }
    }
  }

  const visibleCustom = visibleSections.filter(isCustomKey);
  if (visibleCustom.length > 0) {
    findings.push({
      id: "headings-custom-sections",
      category: "headings",
      severity: "info",
      title: "Custom section headings present",
      explanation: "Custom sections can be grouped under general experience or other by rigid ATS parsers.",
      fix: "Keep critical work history, education, and skills in the built-in sections.",
      section: "headings",
      sections: ["headings", ...visibleCustom],
      owner: "user",
      autoFixable: false,
    });
  }

  if (customHeadingCount === 0) {
    findings.push({
      id: "headings-standard",
      category: "headings",
      severity: "pass",
      title: "Standard ATS section headings",
      explanation: "All active built-in sections use recognized headings that ATS classifiers map reliably.",
      fix: "No action needed.",
      section: "headings",
      owner: "user",
      autoFixable: false,
    });
  }

  return findings;
}

function checkDates(
  profile: ProfileData,
  content: ReturnType<typeof resumeContent>,
  visibleSections: readonly string[],
  labels: DocumentLabels,
): AtsFinding[] {
  const findings: AtsFinding[] = [];
  const dates = { locale: labels.locale, present: labels.present };
  const visible = new Set(visibleSections);

  const visibleRoleIds = new Set([
    ...(visible.has("experience") ? content.experience.map((r) => r.id) : []),
    ...(visible.has("volunteering") ? content.volunteering.map((r) => r.id) : []),
  ]);
  const visibleProjectIds = new Set(visible.has("projects") ? content.projects.map((p) => p.id) : []);
  const visibleEduIds = new Set(visible.has("education") ? content.education.map((e) => e.id) : []);

  const roles = profile.experience.filter((e) => visibleRoleIds.has(e.id));
  const projects = profile.projects.filter((p) => visibleProjectIds.has(p.id));
  const education = profile.education.filter((e) => visibleEduIds.has(e.id));

  const missingCoreDates: string[] = [];
  const missingCoreUnitIds: string[] = [];
  const missingCoreSections = new Set<string>();
  const missingProjectDates: string[] = [];
  const missingProjectUnitIds: string[] = [];
  const invertedDates: string[] = [];
  const invertedUnitIds: string[] = [];
  const invertedSections = new Set<string>();

  for (const role of roles) {
    const label = [role.role.trim(), role.company.trim()].filter(Boolean).join(" at ") || "Untitled role";
    const section = role.volunteering ? "volunteering" : "experience";
    const unitId = `experience:${role.id}`;
    const formatted = formatDateRange(role, dates).trim();
    if ((!role.startYear && !role.current) || !formatted) {
      missingCoreDates.push(label);
      missingCoreUnitIds.push(unitId);
      missingCoreSections.add(section);
    } else if (isInvertedDateSpan(role)) {
      invertedDates.push(label);
      invertedUnitIds.push(unitId);
      invertedSections.add(section);
    }
  }

  for (const edu of education) {
    const label = [edu.degree.trim(), edu.school.trim()].filter(Boolean).join(" at ") || "Untitled degree";
    const unitId = `education:${edu.id}`;
    const formatted = formatDateRange(edu, dates).trim();
    if ((!edu.startYear && !edu.current) || !formatted) {
      missingCoreDates.push(label);
      missingCoreUnitIds.push(unitId);
      missingCoreSections.add("education");
    } else if (isInvertedDateSpan(edu)) {
      invertedDates.push(label);
      invertedUnitIds.push(unitId);
      invertedSections.add("education");
    }
  }

  for (const project of projects) {
    const label = project.name.trim() || "Untitled project";
    const unitId = `project:${project.id}`;
    const formatted = formatDateRange(project, dates).trim();
    if ((!project.startYear && !project.current) || !formatted) {
      missingProjectDates.push(label);
      missingProjectUnitIds.push(unitId);
    } else if (isInvertedDateSpan(project)) {
      invertedDates.push(label);
      invertedUnitIds.push(unitId);
      invertedSections.add("projects");
    }
  }

  if (missingCoreDates.length > 0) {
    const sections = [...missingCoreSections];
    findings.push({
      id: "dates-missing-core",
      category: "dates",
      severity: "warning",
      title: "Missing start or current dates",
      explanation: `ATS parsers calculate tenure from dates. Missing dates on: ${missingCoreDates.join(", ")}.`,
      fix: "Add at least a start year (and end date or Current) in your Profile.",
      section: sections[0] ?? "experience",
      sections,
      unitIds: missingCoreUnitIds,
      owner: "user",
      autoFixable: false,
    });
  }

  if (invertedDates.length > 0) {
    const sections = [...invertedSections];
    findings.push({
      id: "dates-inverted",
      category: "dates",
      severity: "warning",
      title: "End date is earlier than start date",
      explanation: `Check the date range on: ${invertedDates.join(", ")}.`,
      fix: "Correct the start or end date in your Profile so tenure parses accurately.",
      section: sections[0] ?? "experience",
      sections,
      unitIds: invertedUnitIds,
      owner: "user",
      autoFixable: false,
    });
  }

  if (missingProjectDates.length > 0) {
    findings.push({
      id: "dates-missing-projects",
      category: "dates",
      severity: "info",
      title: "Projects without dates",
      explanation: `Adding dates helps clarify recency for: ${missingProjectDates.join(", ")}.`,
      fix: "Optional: add start/end dates to projects in Profile → Projects.",
      section: "projects",
      sections: ["projects"],
      unitIds: missingProjectUnitIds,
      owner: "user",
      autoFixable: false,
    });
  }

  const totalEntries = roles.length + projects.length + education.length;
  if (totalEntries > 0 && missingCoreDates.length === 0 && invertedDates.length === 0) {
    findings.push({
      id: "dates-complete",
      category: "dates",
      severity: "pass",
      title: "Timeline dates are complete",
      explanation: "Every active experience and education entry has a valid, non-empty date range.",
      fix: "No action needed.",
      section: "experience",
      owner: "user",
      autoFixable: false,
    });
  }

  return findings;
}

function checkLayout(theme: AtsReadinessInput["theme"], effectiveLayout: ThemeLayout): AtsFinding[] {
  const findings: AtsFinding[] = [];
  if (effectiveLayout === ThemeLayout.SPLIT || effectiveLayout === ThemeLayout.SPLIT_END) {
    findings.push({
      id: "layout-split",
      category: "layout",
      severity: "warning",
      title: "Multi-column sidebar layout",
      explanation: `The ${theme?.name ?? "current"} theme uses a two-column sidebar layout. Legacy ATS PDF extractors can interleave or scramble sidebar and main column text.`,
      fix: "Turn on ATS-safe single-column mode or pick a Single column theme (e.g. Editorial, Classic, Minimal).",
      section: "layout",
      owner: "layout",
      autoFixable: false,
    });
  } else if (effectiveLayout === ThemeLayout.SIDE_HEADINGS) {
    findings.push({
      id: "layout-side-headings",
      category: "layout",
      severity: "warning",
      title: "Floated side-heading layout",
      explanation: `The ${theme?.name ?? "current"} theme floats section headings beside their content, which can break linear reading order in older parsers.`,
      fix: "Turn on ATS-safe single-column mode for strict linear parsing.",
      section: "layout",
      owner: "layout",
      autoFixable: false,
    });
  } else {
    findings.push({
      id: "layout-single",
      category: "layout",
      severity: "pass",
      title: "Linear single-column layout",
      explanation: "Sections flow top-to-bottom in one column so PDF text extraction preserves exact reading order.",
      fix: "No action needed.",
      section: "layout",
      owner: "layout",
      autoFixable: false,
    });
  }

  if (theme?.dateStyle === DateStyle.TIMELINE) {
    findings.push({
      id: "layout-timeline-dates",
      category: "layout",
      severity: "info",
      title: "Timeline-style floated dates",
      explanation: "Timeline themes float dates ahead of role titles. Most parsers still read them cleanly, though inline dates are simplest.",
      fix: "Use a theme with inline dates if targeting very strict legacy career portals.",
      section: "layout",
      owner: "layout",
      autoFixable: false,
    });
  }

  return findings;
}

type UnitTextEntry = { unitId: string; section: string; text: string };

const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF]/;
const ZERO_WIDTH_GLOBAL_RE = /[\u200B-\u200D\u2060\uFEFF]/g;
const HTML_TAG_RE = /<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?>/i;
const HTML_TAG_GLOBAL_RE = /<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?>/gi;
const MARKDOWN_TABLE_ROW_RE = /^\s*\|[^\n]*\|\s*$/m;
const MARKDOWN_TABLE_SEP_RE = /^\s*\|(?:[\s:-]+\|)+\s*$/m;
const MULTI_TAB_RE = /\t{2,}/;
const LEADING_BULLET_GLYPH_RE = /^\s*(?:[-*•·▪◦]|\d+[.)])\s+/;
const CONSECUTIVE_REPEAT_RE = /\b([a-z0-9+#.]{2,})(?:[\s,/·•-]+\1){2,}\b/i;

function collectVisibleUnitEntries(
  profile: ProfileData,
  content: ReturnType<typeof resumeContent>,
  visibleSections: readonly string[],
  units?: readonly Unit[],
): UnitTextEntry[] {
  const visible = new Set(visibleSections);
  if (units && units.length > 0) {
    return units
      .filter((unit) => {
        const sec = sectionOfUnit(unit.id, profile);
        return sec === null || visible.has(sec);
      })
      .map((unit) => ({
        unitId: unit.id,
        section: sectionOfUnit(unit.id, profile) ?? "summary",
        text: unit.text,
      }));
  }

  const entries: UnitTextEntry[] = [];
  if (visible.has("summary") && content.summary) entries.push({ unitId: "summary", section: "summary", text: content.summary });
  if (visible.has("experience")) {
    for (const r of content.experience) entries.push({ unitId: `experience:${r.id}`, section: "experience", text: [r.role, r.company, r.descriptor, ...r.bullets].filter(Boolean).join("\n") });
  }
  if (visible.has("volunteering")) {
    for (const r of content.volunteering) entries.push({ unitId: `experience:${r.id}`, section: "volunteering", text: [r.role, r.company, r.descriptor, ...r.bullets].filter(Boolean).join("\n") });
  }
  if (visible.has("projects")) {
    for (const p of content.projects) entries.push({ unitId: `project:${p.id}`, section: "projects", text: [p.name, ...p.bullets].filter(Boolean).join("\n") });
  }
  if (visible.has("education")) {
    for (const e of content.education) entries.push({ unitId: `education:${e.id}`, section: "education", text: [e.degree, e.school, e.notes].filter(Boolean).join("\n") });
  }
  if (visible.has("skills") && content.skills) entries.push({ unitId: "skills", section: "skills", text: content.skills });
  if (visible.has("languages") && content.languages) entries.push({ unitId: "languages", section: "languages", text: content.languages });
  return entries;
}

function collectVisibleResumeText(content: ReturnType<typeof resumeContent>, visibleSections: readonly string[]): string {
  const visible = new Set(visibleSections);
  const parts: string[] = [content.name, content.headline];
  if (visible.has("summary") && content.summary) parts.push(content.summary);
  if (visible.has("experience")) {
    for (const r of content.experience) parts.push(r.role, r.company, r.descriptor, ...r.bullets, ...r.skills);
  }
  if (visible.has("volunteering")) {
    for (const r of content.volunteering) parts.push(r.role, r.company, r.descriptor, ...r.bullets, ...r.skills);
  }
  if (visible.has("projects")) {
    for (const p of content.projects) parts.push(p.name, ...p.bullets, ...p.skills);
  }
  if (visible.has("education")) {
    for (const e of content.education) parts.push(e.degree, e.school, e.notes);
  }
  if (visible.has("certifications")) {
    for (const c of content.certifications) parts.push(c.name, c.issuer, ...c.details);
  }
  if (visible.has("publications")) {
    for (const p of content.publications) parts.push(citationText(p.citation));
  }
  for (const s of content.customSections) {
    if (!visible.has(`custom:${s.id}`)) continue;
    parts.push(s.title);
    for (const item of s.items) parts.push(citationText(item.title), item.subtitle, ...item.bullets);
  }
  if (visible.has("skills") && content.skills) parts.push(content.skills);
  if (visible.has("languages") && content.languages) parts.push(content.languages);
  return parts.filter(Boolean).join("\n");
}

function collectFullProfileText(profile: ProfileData): string {
  return [
    profile.basics.headline,
    profile.basics.summary,
    ...profile.skills.map((s) => s.name),
    ...profile.languages.map((l) => l.name),
    ...profile.experience.flatMap((e) => [e.role, e.company, e.descriptor, citationText(e.bullets)]),
    ...profile.projects.flatMap((p) => [p.name, citationText(p.bullets)]),
    ...profile.education.flatMap((e) => [e.degree, e.school, e.notes]),
    ...profile.certifications.flatMap((c) => [c.name, c.issuer]),
    ...profile.publications.map((p) => citationText(p.citation)),
    ...profile.customSections.flatMap((s) => [s.title, ...s.items.flatMap((i) => [citationText(i.title), i.subtitle, i.details])]),
    ...profile.facts.map((f) => f.text),
  ]
    .filter(Boolean)
    .join("\n");
}

function checkAcronyms(
  resumeText: string,
  entries: readonly UnitTextEntry[] = [],
): { acronyms: AtsAcronymHint[]; findings: AtsFinding[] } {
  const acronyms: AtsAcronymHint[] = [];
  const affectedUnitIds = new Set<string>();
  const affectedSections = new Set<string>();

  for (const pair of ACRONYM_PAIRS) {
    const foundAcronym = hasAcronym(resumeText, pair);
    const foundLong = hasLongForm(resumeText, pair.longForm);
    if (foundAcronym && !foundLong) {
      acronyms.push({ acronym: pair.acronym, longForm: pair.longForm, missing: "long-form" });
      for (const entry of entries) {
        if (hasAcronym(entry.text, pair)) {
          affectedUnitIds.add(entry.unitId);
          affectedSections.add(entry.section);
        }
      }
    } else if (!foundAcronym && foundLong) {
      acronyms.push({ acronym: pair.acronym, longForm: pair.longForm, missing: "acronym" });
      for (const entry of entries) {
        if (hasLongForm(entry.text, pair.longForm)) {
          affectedUnitIds.add(entry.unitId);
          affectedSections.add(entry.section);
        }
      }
    }
  }

  if (acronyms.length > 0) {
    const examples = acronyms
      .slice(0, 4)
      .map((a) => (a.missing === "long-form" ? `${a.acronym} → ${a.longForm}` : `${a.longForm} → ${a.acronym}`))
      .join("; ");
    const sections = [...affectedSections];
    const unitIds = [...affectedUnitIds];
    return {
      acronyms,
      findings: [
        {
          id: "acronyms-counterpart",
          category: "acronyms",
          severity: "info",
          title: `${acronyms.length} acronym${acronyms.length === 1 ? "" : "s"} missing counterpart`,
          explanation: `Some ATS search engines do not expand abbreviations automatically (${examples}).`,
          fix: "Where natural and accurate, write both forms once—for example, “Search Engine Optimization (SEO)”.",
          section: sections[0] ?? "summary",
          ...(sections.length > 0 ? { sections } : {}),
          ...(unitIds.length > 0 ? { unitIds } : {}),
          owner: "user",
          autoFixable: false,
        },
      ],
    };
  }

  return {
    acronyms: [],
    findings: [
      {
        id: "acronyms-balanced",
        category: "acronyms",
        severity: "pass",
        title: "Acronyms and full terms align",
        explanation: "No tracked abbreviations are missing their long-form counterpart (or vice versa).",
        fix: "No action needed.",
        section: "summary",
        owner: "user",
        autoFixable: false,
      },
    ],
  };
}

function extractTargetTerms(target: AtsTarget): { term: string; supportedHint?: boolean; source?: string }[] {
  const byKey = new Map<string, { term: string; supportedHint?: boolean; source?: string }>();
  const add = (raw: string, supportedHint?: boolean, source?: string) => {
    const term = raw.trim();
    if (!term) return;
    const tokens = tokenizeAtsTerms(term).filter((t) => !KEYWORD_STOPWORDS.has(t));
    if (tokens.length === 0) return;
    const key = tokens.join(" ");
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { term, supportedHint, source });
    } else if (supportedHint === true && existing.supportedHint !== true) {
      existing.supportedHint = true;
    }
  };

  for (const req of target.requirements ?? []) {
    if (req.skill) add(req.skill, undefined, req.text);
    else if (req.language) add(req.language, undefined, req.text);
  }

  for (const item of target.match?.items ?? []) {
    const supported = item.result !== "gap";
    if (item.skill) add(item.skill, supported, item.requirement);
    else if (item.addable) add(item.addable, supported, item.requirement);
    else {
      const meaningful = tokenizeAtsTerms(item.requirement).filter((t) => !KEYWORD_STOPWORDS.has(t) && !/^\d+$/.test(t));
      if (meaningful.length > 0 && meaningful.length <= 4) {
        add(item.requirement, supported, item.requirement);
      }
    }
  }

  for (const term of target.terms ?? []) {
    add(term);
  }

  return [...byKey.values()].slice(0, 25);
}

function checkKeywords(
  target: AtsTarget | null | undefined,
  resumeText: string,
  profileText: string,
  hasUnits: boolean,
): { keywords: AtsKeywordCoverage | null; findings: AtsFinding[] } {
  if (!target) return { keywords: null, findings: [] };

  const terms = extractTargetTerms(target);
  if (terms.length === 0) {
    return {
      keywords: {
        targetLabel: target.label,
        matched: [],
        missingSupported: [],
        missingUnsupported: [],
        percent: 100,
        total: 0,
      },
      findings: [],
    };
  }

  const resumeTokens = tokenizeAtsTerms(resumeText);
  const profileTokens = tokenizeAtsTerms(profileText);

  const matched: AtsKeywordItem[] = [];
  const missingSupported: AtsKeywordItem[] = [];
  const missingUnsupported: AtsKeywordItem[] = [];

  for (const entry of terms) {
    const seq = tokenizeAtsTerms(entry.term);
    const inResume = containsTokenSequence(resumeTokens, seq);
    const supportedByProfile = inResume || entry.supportedHint === true || containsTokenSequence(profileTokens, seq);
    const item: AtsKeywordItem = {
      term: entry.term,
      matched: inResume,
      supportedByProfile,
      ...(entry.source ? { source: entry.source } : {}),
    };
    if (inResume) matched.push(item);
    else if (supportedByProfile) missingSupported.push(item);
    else missingUnsupported.push(item);
  }

  const total = terms.length;
  const percent = Math.round((matched.length / total) * 100);
  const keywords: AtsKeywordCoverage = {
    targetLabel: target.label,
    matched,
    missingSupported,
    missingUnsupported,
    percent,
    total,
  };

  const findings: AtsFinding[] = [];
  if (missingSupported.length > 0) {
    findings.push({
      id: "keywords-missing-supported",
      category: "keywords",
      severity: "warning",
      title: `${missingSupported.length} profile-supported keyword${missingSupported.length === 1 ? "" : "s"} missing from resume`,
      explanation: `Your profile supports ${missingSupported.map((k) => k.term).join(", ")}, which ${missingSupported.length === 1 ? "is" : "are"} requested for ${target.label} but missing from the visible resume text.`,
      fix: "Mirror those exact supported terms inside relevant experience bullets or your Skills section—never fabricate unsupported skills.",
      section: "skills",
      sections: ["skills", "summary"],
      unitIds: ["skills", "summary"],
      owner: hasUnits ? "ai" : "user",
      autoFixable: hasUnits,
    });
  } else if (percent >= 70) {
    findings.push({
      id: "keywords-strong",
      category: "keywords",
      severity: "pass",
      title: `Strong keyword alignment (${percent}%)`,
      explanation: `${matched.length} of ${total} extracted terms for ${target.label} appear verbatim in your resume.`,
      fix: "No action needed.",
      section: "skills",
      owner: "user",
      autoFixable: false,
    });
  } else {
    findings.push({
      id: "keywords-gaps-only",
      category: "keywords",
      severity: "info",
      title: `${matched.length} of ${total} target keywords matched (${percent}%)`,
      explanation: `Every profile-supported keyword is already present. Remaining gaps (${missingUnsupported.map((k) => k.term).join(", ")}) are not in your profile.`,
      fix: "Leave unsupported terms off your resume unless you genuinely have that experience and add it to your profile first.",
      section: "skills",
      owner: "user",
      autoFixable: false,
    });
  }

  return { keywords, findings };
}

function hasUnsafeAtsMarkup(text: string): boolean {
  return (
    HTML_TAG_RE.test(text) ||
    (MARKDOWN_TABLE_ROW_RE.test(text) && MARKDOWN_TABLE_SEP_RE.test(text)) ||
    MULTI_TAB_RE.test(text)
  );
}

function hasKeywordStuffing(entry: UnitTextEntry): boolean {
  if (entry.unitId === "skills") {
    const names = skillNamesIn(entry.text);
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        if (sameName(names[i], names[j])) return true;
      }
    }
    return false;
  }
  if (CONSECUTIVE_REPEAT_RE.test(entry.text)) return true;
  const counts = new Map<string, number>();
  for (const token of tokenizeAtsTerms(entry.text)) {
    if (token.length < 3 || KEYWORD_STOPWORDS.has(token)) continue;
    const next = (counts.get(token) ?? 0) + 1;
    if (next >= 6) return true;
    counts.set(token, next);
  }
  return false;
}

function checkContent(
  profile: ProfileData,
  entries: readonly UnitTextEntry[],
  units?: readonly Unit[],
): AtsFinding[] {
  const findings: AtsFinding[] = [];

  const hiddenUnits = entries.filter((e) => ZERO_WIDTH_RE.test(e.text));
  if (hiddenUnits.length > 0) {
    findings.push({
      id: "content-hidden-chars",
      category: "content",
      severity: "error",
      title: "Hidden zero-width characters detected",
      explanation: "Invisible zero-width Unicode characters can corrupt ATS tokenization or trigger spam filters.",
      fix: "Remove invisible characters so all resume text is plain, visible Unicode.",
      section: hiddenUnits[0].section,
      sections: [...new Set(hiddenUnits.map((u) => u.section))],
      unitIds: hiddenUnits.map((u) => u.unitId),
      owner: "ai",
      autoFixable: true,
    });
  }

  const unsafeUnits = entries.filter((e) => hasUnsafeAtsMarkup(e.text));
  if (unsafeUnits.length > 0) {
    findings.push({
      id: "content-unsafe-markup",
      category: "content",
      severity: "error",
      title: "ATS-unsafe HTML, table, or multi-tab formatting",
      explanation: "Raw HTML tags, Markdown tables, or multi-tab spacing can scramble reading order or render literally.",
      fix: "Replace tables, raw HTML, and multi-tab alignment with plain single-column lines.",
      section: unsafeUnits[0].section,
      sections: [...new Set(unsafeUnits.map((u) => u.section))],
      unitIds: unsafeUnits.map((u) => u.unitId),
      owner: "ai",
      autoFixable: true,
    });
  }

  if (units) {
    const bulletGlyphUnits = entries.filter(
      (e) =>
        isBulletUnit(e.unitId) &&
        e.text.split("\n").some((line) => LEADING_BULLET_GLYPH_RE.test(line)),
    );
    if (bulletGlyphUnits.length > 0) {
      findings.push({
        id: "content-leading-bullet-glyphs",
        category: "content",
        severity: "error",
        title: "Manual bullet symbols inside bullet lines",
        explanation: "Leading '-', '*', or '•' symbols inside bullet lines create double bullets in rendered HTML and PDF lists.",
        fix: "Keep one plain sentence per line without leading bullet characters.",
        section: bulletGlyphUnits[0].section,
        sections: [...new Set(bulletGlyphUnits.map((u) => u.section))],
        unitIds: bulletGlyphUnits.map((u) => u.unitId),
        owner: "ai",
        autoFixable: true,
      });
    }
  }

  const stuffedUnits = entries.filter(hasKeywordStuffing);
  if (stuffedUnits.length > 0) {
    findings.push({
      id: "content-keyword-stuffing",
      category: "content",
      severity: "error",
      title: "Repeated or stuffed keywords detected",
      explanation: "Unnatural keyword repetition or duplicate skill entries hurt readability and trigger ATS spam heuristics.",
      fix: "List each skill once and phrase accomplishments naturally without repeating terms.",
      section: stuffedUnits[0].section,
      sections: [...new Set(stuffedUnits.map((u) => u.section))],
      unitIds: stuffedUnits.map((u) => u.unitId),
      owner: "ai",
      autoFixable: true,
    });
  }

  if (units) {
    const hasProfileText = (unitId: string): boolean => {
      if (unitId === "summary") return profile.basics.summary.trim().length > 0;
      if (unitId === "skills") return profile.skills.length > 0;
      if (unitId.startsWith("experience:")) {
        const id = unitId.slice("experience:".length);
        return (profile.experience.find((e) => e.id === id)?.bullets.trim().length ?? 0) > 0;
      }
      if (unitId.startsWith("project:")) {
        const id = unitId.slice("project:".length);
        return (profile.projects.find((p) => p.id === id)?.bullets.trim().length ?? 0) > 0;
      }
      return false;
    };

    const emptied = units.filter((u) => u.text.trim() === "" && hasProfileText(u.id));
    if (emptied.length > 0) {
      const secs = emptied.map((u) => sectionOfUnit(u.id, profile) ?? "summary");
      findings.push({
        id: "content-empty-unit",
        category: "content",
        severity: "error",
        title: "Active resume section left empty",
        explanation: "A section present on the resume was generated empty even though your profile has content for it.",
        fix: "Populate the section from your profile or leave it out intentionally.",
        section: secs[0],
        sections: [...new Set(secs)],
        unitIds: emptied.map((u) => u.id),
        owner: "ai",
        autoFixable: true,
      });
    }
  }

  return findings;
}

/**
 * Builds a deterministic keyword target from a Resume Group's member applications
 * and/or shared role skills (no AI calls).
 */
export function atsTargetFromApplications(
  groupName: string,
  members: readonly { role?: string; title?: string; extracted?: unknown; match?: unknown }[],
  extraTerms: readonly string[] = [],
): AtsTarget | null {
  const requirements: Requirement[] = [];
  const matchItems: Match["items"] = [];
  const reqSeen = new Set<string>();
  const matchSeen = new Set<string>();

  for (const member of members) {
    const ext = extractedSchema.safeParse(member.extracted);
    if (ext.success) {
      for (const req of ext.data.requirements) {
        const key = req.text.trim().toLowerCase();
        if (key && !reqSeen.has(key)) {
          reqSeen.add(key);
          requirements.push(req);
        }
      }
    }
    const parsedMatch = matchSchema.safeParse(member.match);
    if (parsedMatch.success) {
      for (const item of parsedMatch.data.items) {
        const key = item.requirement.trim().toLowerCase();
        if (key && !matchSeen.has(key)) {
          matchSeen.add(key);
          matchItems.push(item);
        }
      }
    }
  }

  if (requirements.length === 0 && matchItems.length === 0 && extraTerms.length === 0) {
    return null;
  }

  return {
    label: groupName.trim() || "Resume group",
    requirements,
    match: matchItems.length > 0 ? { items: matchItems } : null,
    terms: extraTerms,
  };
}

/**
 * Partitions target posting terms deterministically into profile-supported vs unsupported gaps.
 * Strictly zero AI calls.
 */
export function extractSupportedTargetTerms(
  profile: ProfileData,
  target: AtsTarget | null | undefined,
): { supported: string[]; unsupported: string[] } {
  if (!target) return { supported: [], unsupported: [] };
  const terms = extractTargetTerms(target);
  if (terms.length === 0) return { supported: [], unsupported: [] };
  const profileTokens = tokenizeAtsTerms(collectFullProfileText(profile));
  const supported: string[] = [];
  const unsupported: string[] = [];
  for (const entry of terms) {
    const seq = tokenizeAtsTerms(entry.term);
    const isSupported = entry.supportedHint === true || containsTokenSequence(profileTokens, seq);
    if (isSupported) supported.push(entry.term);
    else unsupported.push(entry.term);
  }
  return { supported, unsupported };
}

/**
 * Shared deterministic ATS instructions fed directly into AI generation and editing prompts,
 * derived from the exact rules in `evaluateAtsReadiness`.
 */
export function atsRulesForPrompt({
  document,
  supportedTerms = [],
  unsupportedTerms = [],
  language = null,
}: {
  document: "resume" | "cover-letter";
  supportedTerms?: readonly string[];
  unsupportedTerms?: readonly string[];
  language?: string | null;
}): string {
  const sampleHeadings = [
    ...STANDARD_HEADING_ALIASES.summary.slice(0, 2),
    ...STANDARD_HEADING_ALIASES.experience.slice(0, 2),
    ...STANDARD_HEADING_ALIASES.education.slice(0, 1),
    ...STANDARD_HEADING_ALIASES.skills.slice(0, 2),
  ].join(", ");
  const sampleAcronyms = ACRONYM_PAIRS.slice(0, 4)
    .map((p) => `${p.longForm} (${p.acronym})`)
    .join(", ");

  const lines = [
    `ATS rules (must pass automated ATS readiness checks on ${document === "resume" ? "the generated resume" : "the cover letter"}):`,
    `- Standard headings: the renderer uses recognized ATS headings (${sampleHeadings}, etc.${language ? ` localized for ${language}` : ""}); never embed creative section headings or pseudo-headers inside text.`,
    "- Parseable contact block: the header outputs the candidate's name, email, phone, location, and https links separately from the profile; never invent, duplicate, or obfuscate contact details in body text.",
    "- Consistent dates: role, project, and education date spans are rendered from the profile; keep any tenure or timeline mentions strictly consistent with the profile dates and never invert or fabricate dates.",
    "- Layout-safe linear text: emit clean plain text only. Never emit HTML tags, Markdown tables, multi-column ASCII/tab layouts, decorative icons, or manual bullet symbols ('-', '*', '•') at the start of bullet lines.",
    `- Posting terminology & acronyms: mirror supported posting terms verbatim and include both the long-form and acronym once where genuinely supported (e.g. ${sampleAcronyms}). Never stuff or repeat keywords unnaturally, and never emit zero-width or hidden characters.`,
  ];

  if (supportedTerms.length > 0) {
    lines.push(`- Profile-supported posting terms to include verbatim where natural: ${supportedTerms.join(", ")}.`);
  }
  if (unsupportedTerms.length > 0) {
    lines.push(`- Posting terms NOT in the candidate's profile (NEVER fabricate, claim, or add as skills): ${unsupportedTerms.join(", ")}.`);
  }
  return lines.join("\n");
}

/**
 * Strips invisible zero-width characters, raw HTML tags, Markdown table formatting,
 * and multi-tab column hacks so text stays ATS-safe.
 */
export function stripUnsafeAtsMarkup(text: string): string {
  const withoutHidden = text.replace(ZERO_WIDTH_GLOBAL_RE, "");
  const withoutHtml = withoutHidden.replace(HTML_TAG_GLOBAL_RE, " ");
  const lines = withoutHtml
    .split("\n")
    .filter((line) => !MARKDOWN_TABLE_SEP_RE.test(line))
    .map((line) => {
      const noTablePipes = /^\s*\|.*\|\s*$/.test(line)
        ? line.replace(/^\s*\|/, "").replace(/\|\s*$/, "").replace(/\|/g, " · ")
        : line;
      return noTablePipes
        .replace(MULTI_TAB_RE, " ")
        .replace(/[ \t]{2,}/g, " ")
        .replace(/[ \t]+([.,;:!?])/g, "$1")
        .trim();
    });
  return lines.join("\n").trim();
}

const MAX_SANITIZED_SKILLS = 16;

/**
 * Deterministically fixes AI resume output errors before surfacing anything to the user:
 * strips hidden characters/unsafe markup/leading bullet glyphs, restores empty units from profile,
 * deduplicates skills, and ensures profile-supported skills requested by `target` appear in Skills.
 */
export function sanitizeResumeUnitsForAts({
  profile,
  units,
  target,
  keepSkillOrder = false,
  labels = ENGLISH_LABELS,
}: {
  profile: ProfileData;
  units: Unit[];
  target?: AtsTarget | null;
  keepSkillOrder?: boolean;
  labels?: DocumentLabels;
}): Unit[] {
  const cleaned = units.map((unit) => {
    if (isVerbatimUnit(unit.id)) return unit;
    let text = stripUnsafeAtsMarkup(unit.text);
    if (isBulletUnit(unit.id)) {
      text = bulletLines(text);
    }
    if (!text) {
      if (unit.id === "summary" && profile.basics.summary.trim()) {
        text = stripUnsafeAtsMarkup(profile.basics.summary);
      } else if (unit.id.startsWith("experience:")) {
        const id = unit.id.slice("experience:".length);
        const fallback = profile.experience.find((e) => e.id === id)?.bullets ?? "";
        if (fallback.trim()) text = bulletLines(stripUnsafeAtsMarkup(fallback));
      } else if (unit.id.startsWith("project:")) {
        const id = unit.id.slice("project:".length);
        const fallback = profile.projects.find((p) => p.id === id)?.bullets ?? "";
        if (fallback.trim()) text = bulletLines(stripUnsafeAtsMarkup(fallback));
      }
    }
    return text === unit.text ? unit : { ...unit, text };
  });

  const skillsUnitIndex = cleaned.findIndex((u) => u.id === "skills");
  if (skillsUnitIndex === -1) return cleaned;

  const existingNames = skillNamesIn(cleaned[skillsUnitIndex].text);
  const selectedSkills: typeof profile.skills = [];
  for (const name of existingNames) {
    const found = profile.skills.find((s) => sameName(s.name, name));
    if (found && !selectedSkills.some((s) => s.id === found.id)) {
      selectedSkills.push(found);
    }
  }

  if (selectedSkills.length === 0 && profile.skills.length > 0) {
    selectedSkills.push(...inEditorOrder(profile.skills).slice(0, MAX_SANITIZED_SKILLS));
  }

  if (target) {
    const content = resumeContent(profile, { units: cleaned }, labels);
    const visibleSections = shownSections(DEFAULT_SECTION_LAYOUT, sectionsWithContent(content));
    const resumeText = collectVisibleResumeText(content, visibleSections);
    const profileText = collectFullProfileText(profile);
    const { keywords } = checkKeywords(target, resumeText, profileText, true);
    const targetSeqs = extractTargetTerms(target).map((t) => tokenizeAtsTerms(t.term));

    for (const missing of keywords?.missingSupported ?? []) {
      const missingSeq = tokenizeAtsTerms(missing.term);
      const profileSkill = profile.skills.find((s) => {
        if (sameName(s.name, missing.term)) return true;
        const skillSeq = tokenizeAtsTerms(s.name);
        return (
          skillSeq.length > 0 &&
          missingSeq.length > 0 &&
          ((skillSeq.length === missingSeq.length && containsTokenSequence(skillSeq, missingSeq)) ||
            containsTokenSequence(skillSeq, missingSeq))
        );
      });
      if (!profileSkill || selectedSkills.some((s) => s.id === profileSkill.id)) continue;
      if (selectedSkills.length < MAX_SANITIZED_SKILLS) {
        selectedSkills.push(profileSkill);
      } else {
        // Evict the lowest-ranked skill that isn't itself a target term.
        let evictIdx = -1;
        for (let i = selectedSkills.length - 1; i >= 0; i--) {
          const seq = tokenizeAtsTerms(selectedSkills[i].name);
          const isTarget = targetSeqs.some((t) => containsTokenSequence(seq, t));
          if (!isTarget) {
            evictIdx = i;
            break;
          }
        }
        if (evictIdx >= 0) {
          selectedSkills.splice(evictIdx, 1, profileSkill);
        }
      }
    }
  }

  const ordered = keepSkillOrder
    ? inEditorOrder(profile.skills).filter((s) => selectedSkills.some((sel) => sel.id === s.id)).slice(0, MAX_SANITIZED_SKILLS)
    : selectedSkills.slice(0, MAX_SANITIZED_SKILLS);
  const nextSkillsText = skillsText(ordered);
  if (nextSkillsText === cleaned[skillsUnitIndex].text) return cleaned;
  return cleaned.map((unit, idx) => (idx === skillsUnitIndex ? { ...unit, text: nextSkillsText } : unit));
}

/** Deterministic ATS hygiene checks for cover letter units (zero AI calls). */
export function checkCoverLetterAts(units: readonly Unit[]): AtsFinding[] {
  const entries: UnitTextEntry[] = units.map((u) => ({ unitId: u.id, section: "letter", text: u.text }));
  const findings: AtsFinding[] = [];
  const hidden = entries.filter((e) => ZERO_WIDTH_RE.test(e.text));
  if (hidden.length > 0) {
    findings.push({
      id: "content-hidden-chars",
      category: "content",
      severity: "error",
      title: "Hidden zero-width characters detected",
      explanation: "Cover letter text contains invisible zero-width Unicode characters.",
      fix: "Strip hidden characters.",
      unitIds: hidden.map((u) => u.unitId),
      owner: "ai",
      autoFixable: true,
    });
  }
  const unsafe = entries.filter((e) => hasUnsafeAtsMarkup(e.text));
  if (unsafe.length > 0) {
    findings.push({
      id: "content-unsafe-markup",
      category: "content",
      severity: "error",
      title: "ATS-unsafe HTML or table formatting",
      explanation: "Cover letter text contains raw HTML tags, Markdown tables, or multi-tab hacks.",
      fix: "Keep cover letter paragraphs as plain text.",
      unitIds: unsafe.map((u) => u.unitId),
      owner: "ai",
      autoFixable: true,
    });
  }
  const stuffed = entries.filter(hasKeywordStuffing);
  if (stuffed.length > 0) {
    findings.push({
      id: "content-keyword-stuffing",
      category: "content",
      severity: "error",
      title: "Repeated or stuffed keywords detected",
      explanation: "Cover letter text repeats a term unnaturally.",
      fix: "Write concise, natural paragraphs without repeating keywords.",
      unitIds: stuffed.map((u) => u.unitId),
      owner: "ai",
      autoFixable: true,
    });
  }
  const paragraphs = units.filter((u) => u.id.startsWith("paragraph:"));
  if (paragraphs.length === 0 || paragraphs.every((p) => !p.text.trim())) {
    findings.push({
      id: "content-empty-unit",
      category: "content",
      severity: "error",
      title: "Cover letter has no body paragraphs",
      explanation: "The generated cover letter has no paragraph content.",
      fix: "Write 3–4 concise paragraphs.",
      owner: "ai",
      autoFixable: true,
    });
  }
  return findings;
}

/** Deterministically strips hidden characters and unsafe ATS markup from cover letter units. */
export function sanitizeCoverLetterUnits(units: Unit[]): Unit[] {
  return units.map((unit) => {
    const text = stripUnsafeAtsMarkup(unit.text);
    return text === unit.text ? unit : { ...unit, text };
  });
}

/** Returns AI-owned errors/warnings that post-generation auto-correction or retry must resolve. */
export function aiFixableAtsFindings(report: AtsReadinessReport): AtsFinding[] {
  return report.findings.filter((f) => f.owner === "ai" && (f.severity === "error" || f.severity === "warning"));
}

/** Returns actionable (`severity !== "pass"`) ATS findings relevant to a profile/resume section. */
export function findingsForSection(report: AtsReadinessReport | null | undefined, section: string): AtsFinding[] {
  if (!report) return [];
  return report.findings.filter(
    (f) => f.severity !== "pass" && (f.section === section || f.sections?.includes(section)),
  );
}

/** Returns actionable (`severity !== "pass"`) ATS findings relevant to a specific resume unit ID. */
export function findingsForUnit(report: AtsReadinessReport | null | undefined, unitId: string): AtsFinding[] {
  if (!report) return [];
  return report.findings.filter((f) => f.severity !== "pass" && f.unitIds?.includes(unitId));
}

/**
 * Evaluates ATS readiness deterministically from profile, resume units, theme/layout,
 * section config, and optional target job or group requirements.
 *
 * Strictly local: zero AI/LLM calls, zero network calls.
 */
export function evaluateAtsReadiness(input: AtsReadinessInput): AtsReadinessReport {
  const {
    profile,
    units,
    theme,
    sections = DEFAULT_SECTION_LAYOUT,
    language,
    includeReferences = false,
    target,
    today = new Date(),
  } = input;

  const labels = documentLabels(language);
  const linkStyle = theme?.linkStyle ?? LinkStyle.LABEL;
  const content = resumeContent(profile, { units, includeReferences, linkStyle, today }, labels);
  const visibleSections = shownSections(sections, sectionsWithContent(content));
  const effectiveLayout = input.effectiveLayout ?? theme?.layout ?? ThemeLayout.SINGLE;

  const unitEntries = collectVisibleUnitEntries(profile, content, visibleSections, units);
  const resumeText = collectVisibleResumeText(content, visibleSections);
  const profileText = collectFullProfileText(profile);

  const contactFindings = checkContact(profile, theme, labels, today);
  const headingFindings = checkHeadings(visibleSections, sections, labels);
  const dateFindings = checkDates(profile, content, visibleSections, labels);
  const layoutFindings = checkLayout(theme, effectiveLayout);
  const contentFindings = checkContent(profile, unitEntries, units);
  const { acronyms, findings: acronymFindings } = checkAcronyms(resumeText, unitEntries);
  const { keywords, findings: keywordFindings } = checkKeywords(target, resumeText, profileText, Boolean(units));

  const findings = [
    ...contactFindings,
    ...layoutFindings,
    ...headingFindings,
    ...dateFindings,
    ...contentFindings,
    ...keywordFindings,
    ...acronymFindings,
  ];

  const errorCount = findings.filter((f) => f.severity === "error").length;
  const warningCount = findings.filter((f) => f.severity === "warning").length;
  const infoCount = findings.filter((f) => f.severity === "info").length;
  const passedCount = findings.filter((f) => f.severity === "pass").length;

  const status: AtsReadinessReport["status"] = errorCount > 0 ? "issues" : warningCount > 0 ? "needs-attention" : "ready";

  return {
    status,
    passedCount,
    warningCount,
    errorCount,
    infoCount,
    findings,
    acronyms,
    keywords,
  };
}
