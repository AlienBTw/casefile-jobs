import { DateStyle, LinkStyle, ThemeLayout } from "@/generated/prisma/enums";
import { extractedSchema, matchSchema, type Match, type Requirement, type Unit } from "@/lib/application-data";
import { citationText } from "@/lib/citation";
import { documentLabels, ENGLISH_LABELS, type DocumentLabels } from "@/lib/document-labels";
import { formatDateRange, type DateSpan, type ProfileData } from "@/lib/profile";
import { contactItems, resumeContent, sectionsWithContent } from "@/lib/resume-content";
import {
  BUILT_IN_SECTIONS,
  DEFAULT_SECTION_LAYOUT,
  isCustomKey,
  sectionHeading,
  shownSections,
  type BuiltInSection,
  type SectionLayout,
} from "@/lib/resume-sections";
import type { ThemeData } from "@/lib/themes";
import { contactHref, validateProfileLinkUrl } from "@/lib/web-link";

export type AtsSeverity = "pass" | "info" | "warning" | "error";
export type AtsCategory = "contact" | "headings" | "dates" | "layout" | "acronyms" | "keywords";

export type AtsFinding = {
  id: string;
  category: AtsCategory;
  severity: AtsSeverity;
  title: string;
  explanation: string;
  fix: string;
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
    });
  } else if (!emailHref || !emailHref.startsWith("mailto:")) {
    findings.push({
      id: "contact-invalid-email",
      category: "contact",
      severity: "error",
      title: "Email address may not parse",
      explanation: `“${email}” does not look like a standard email address, so ATS extractors may drop it.`,
      fix: "Update the email field in Profile → Basics to a valid address such as name@example.com.",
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
  const missingProjectDates: string[] = [];
  const invertedDates: string[] = [];

  for (const role of roles) {
    const label = [role.role.trim(), role.company.trim()].filter(Boolean).join(" at ") || "Untitled role";
    const formatted = formatDateRange(role, dates).trim();
    if ((!role.startYear && !role.current) || !formatted) {
      missingCoreDates.push(label);
    } else if (isInvertedDateSpan(role)) {
      invertedDates.push(label);
    }
  }

  for (const edu of education) {
    const label = [edu.degree.trim(), edu.school.trim()].filter(Boolean).join(" at ") || "Untitled degree";
    const formatted = formatDateRange(edu, dates).trim();
    if ((!edu.startYear && !edu.current) || !formatted) {
      missingCoreDates.push(label);
    } else if (isInvertedDateSpan(edu)) {
      invertedDates.push(label);
    }
  }

  for (const project of projects) {
    const label = project.name.trim() || "Untitled project";
    const formatted = formatDateRange(project, dates).trim();
    if ((!project.startYear && !project.current) || !formatted) {
      missingProjectDates.push(label);
    } else if (isInvertedDateSpan(project)) {
      invertedDates.push(label);
    }
  }

  if (missingCoreDates.length > 0) {
    findings.push({
      id: "dates-missing-core",
      category: "dates",
      severity: "warning",
      title: "Missing start or current dates",
      explanation: `ATS parsers calculate tenure from dates. Missing dates on: ${missingCoreDates.join(", ")}.`,
      fix: "Add at least a start year (and end date or Current) in your Profile.",
    });
  }

  if (invertedDates.length > 0) {
    findings.push({
      id: "dates-inverted",
      category: "dates",
      severity: "warning",
      title: "End date is earlier than start date",
      explanation: `Check the date range on: ${invertedDates.join(", ")}.`,
      fix: "Correct the start or end date in your Profile so tenure parses accurately.",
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
    });
  } else if (effectiveLayout === ThemeLayout.SIDE_HEADINGS) {
    findings.push({
      id: "layout-side-headings",
      category: "layout",
      severity: "warning",
      title: "Floated side-heading layout",
      explanation: `The ${theme?.name ?? "current"} theme floats section headings beside their content, which can break linear reading order in older parsers.`,
      fix: "Turn on ATS-safe single-column mode for strict linear parsing.",
    });
  } else {
    findings.push({
      id: "layout-single",
      category: "layout",
      severity: "pass",
      title: "Linear single-column layout",
      explanation: "Sections flow top-to-bottom in one column so PDF text extraction preserves exact reading order.",
      fix: "No action needed.",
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
    });
  }

  return findings;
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

function checkAcronyms(resumeText: string): { acronyms: AtsAcronymHint[]; findings: AtsFinding[] } {
  const acronyms: AtsAcronymHint[] = [];
  for (const pair of ACRONYM_PAIRS) {
    const foundAcronym = hasAcronym(resumeText, pair);
    const foundLong = hasLongForm(resumeText, pair.longForm);
    if (foundAcronym && !foundLong) {
      acronyms.push({ acronym: pair.acronym, longForm: pair.longForm, missing: "long-form" });
    } else if (!foundAcronym && foundLong) {
      acronyms.push({ acronym: pair.acronym, longForm: pair.longForm, missing: "acronym" });
    }
  }

  if (acronyms.length > 0) {
    const examples = acronyms
      .slice(0, 4)
      .map((a) => (a.missing === "long-form" ? `${a.acronym} → ${a.longForm}` : `${a.longForm} → ${a.acronym}`))
      .join("; ");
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
    });
  } else if (percent >= 70) {
    findings.push({
      id: "keywords-strong",
      category: "keywords",
      severity: "pass",
      title: `Strong keyword alignment (${percent}%)`,
      explanation: `${matched.length} of ${total} extracted terms for ${target.label} appear verbatim in your resume.`,
      fix: "No action needed.",
    });
  } else {
    findings.push({
      id: "keywords-gaps-only",
      category: "keywords",
      severity: "info",
      title: `${matched.length} of ${total} target keywords matched (${percent}%)`,
      explanation: `Every profile-supported keyword is already present. Remaining gaps (${missingUnsupported.map((k) => k.term).join(", ")}) are not in your profile.`,
      fix: "Leave unsupported terms off your resume unless you genuinely have that experience and add it to your profile first.",
    });
  }

  return { keywords, findings };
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

  const resumeText = collectVisibleResumeText(content, visibleSections);
  const profileText = collectFullProfileText(profile);

  const contactFindings = checkContact(profile, theme, labels, today);
  const headingFindings = checkHeadings(visibleSections, sections, labels);
  const dateFindings = checkDates(profile, content, visibleSections, labels);
  const layoutFindings = checkLayout(theme, effectiveLayout);
  const { acronyms, findings: acronymFindings } = checkAcronyms(resumeText);
  const { keywords, findings: keywordFindings } = checkKeywords(target, resumeText, profileText);

  const findings = [
    ...contactFindings,
    ...layoutFindings,
    ...headingFindings,
    ...dateFindings,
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
