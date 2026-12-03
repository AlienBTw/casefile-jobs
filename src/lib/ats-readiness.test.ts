import { describe, expect, it, vi } from "vitest";

import {
  aiFixableAtsFindings,
  atsRulesForPrompt,
  atsTargetFromApplications,
  checkCoverLetterAts,
  evaluateAtsReadiness,
  extractSupportedTargetTerms,
  findingsForSection,
  findingsForUnit,
  sanitizeCoverLetterUnits,
  sanitizeResumeUnitsForAts,
  stripUnsafeAtsMarkup,
  tokenizeAtsTerms,
} from "@/lib/ats-readiness";
import { demoProfile, demoResumeUnits } from "@/lib/demo-profile";
import { DEFAULT_SECTION_LAYOUT } from "@/lib/resume-sections";
import { BUILT_IN_THEMES } from "@/lib/themes";

const editorial = BUILT_IN_THEMES.find((t) => t.id === "editorial")!;
const modern = BUILT_IN_THEMES.find((t) => t.id === "modern")!;
const studio = BUILT_IN_THEMES.find((t) => t.id === "studio")!;
const folio = BUILT_IN_THEMES.find((t) => t.id === "folio")!;
const atlas = BUILT_IN_THEMES.find((t) => t.id === "atlas")!;

describe("evaluateAtsReadiness (deterministic, zero AI)", () => {
  it("makes zero network or AI calls", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("fetch must never be called by evaluateAtsReadiness");
    });
    try {
      const report = evaluateAtsReadiness({
        profile: demoProfile(),
        theme: editorial,
      });
      expect(report.status).toBe("ready");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("ensures every finding includes structured severity, explanation, and fix", () => {
    const report = evaluateAtsReadiness({
      profile: {
        ...demoProfile(),
        basics: { ...demoProfile().basics, name: "", email: "bad-email", phone: "", city: "", country: "" },
      },
      theme: modern,
      sections: { ...DEFAULT_SECTION_LAYOUT, titles: { experience: "Career Odyssey" } },
    });
    expect(report.findings.length).toBeGreaterThan(0);
    for (const finding of report.findings) {
      expect(["pass", "info", "warning", "error"]).toContain(finding.severity);
      expect(finding.explanation.trim().length).toBeGreaterThan(0);
      expect(finding.fix.trim().length).toBeGreaterThan(0);
    }
  });

  it("validates contact info: name, email, phone, location, and link URLs", () => {
    const base = demoProfile();
    const broken = {
      ...base,
      basics: { ...base.basics, name: " ", email: "not-an-email", phone: "", city: "", country: "" },
      links: [
        { id: "l1", label: "Broken Portfolio", url: "javascript:alert(1)" },
        { id: "l2", label: "GitHub", url: "https://github.com/janedoe" },
      ],
    };

    const report = evaluateAtsReadiness({ profile: broken, theme: editorial });
    expect(report.status).toBe("issues");
    expect(report.findings.map((f) => f.id)).toEqual(
      expect.arrayContaining([
        "contact-missing-name",
        "contact-invalid-email",
        "contact-missing-phone",
        "contact-missing-location",
        "contact-invalid-links",
        "contact-link-style-labels",
      ]),
    );

    const missingEmail = evaluateAtsReadiness({
      profile: { ...base, basics: { ...base.basics, email: "" } },
      theme: { ...editorial, linkStyle: "ADDRESS" },
    });
    expect(missingEmail.findings.some((f) => f.id === "contact-missing-email" && f.severity === "error")).toBe(true);
    expect(missingEmail.findings.some((f) => f.id === "contact-link-style-labels")).toBe(false);
  });

  it("passes built-in and localized headings and warns on custom renamed headings", () => {
    const profile = demoProfile();

    const localized = evaluateAtsReadiness({
      profile,
      theme: editorial,
      language: "German",
    });
    expect(localized.findings.some((f) => f.id === "headings-standard" && f.severity === "pass")).toBe(true);

    const renamed = evaluateAtsReadiness({
      profile,
      theme: editorial,
      sections: { ...DEFAULT_SECTION_LAYOUT, titles: { experience: "My Adventure", skills: "Superpowers" } },
    });
    expect(renamed.findings.some((f) => f.id === "heading-custom-experience" && f.severity === "warning")).toBe(true);
    expect(renamed.findings.some((f) => f.id === "heading-custom-skills" && f.severity === "warning")).toBe(true);
  });

  it("checks dates on experience, education, and projects", () => {
    const base = demoProfile();
    const missingDates = {
      ...base,
      experience: base.experience.map((e, idx) =>
        idx === 0 ? { ...e, startYear: null, startMonth: null, endYear: null, endMonth: null, current: false } : e,
      ),
      education: base.education.map((e, idx) =>
        idx === 0 ? { ...e, startYear: 2024, endYear: 2020, current: false } : e,
      ),
      projects: base.projects.map((p, idx) =>
        idx === 0 ? { ...p, startYear: null, startMonth: null, endYear: null, endMonth: null, current: false } : p,
      ),
    };

    const report = evaluateAtsReadiness({ profile: missingDates, theme: editorial });
    expect(report.findings.some((f) => f.id === "dates-missing-core" && f.severity === "warning")).toBe(true);
    expect(report.findings.some((f) => f.id === "dates-inverted" && f.severity === "warning")).toBe(true);
    expect(report.findings.some((f) => f.id === "dates-missing-projects" && f.severity === "info")).toBe(true);
  });

  it("warns on split/side-heading layouts and passes single-column mode", () => {
    const profile = demoProfile();

    expect(
      evaluateAtsReadiness({ profile, theme: modern }).findings.some(
        (f) => f.id === "layout-split" && f.severity === "warning",
      ),
    ).toBe(true);
    expect(
      evaluateAtsReadiness({ profile, theme: studio }).findings.some(
        (f) => f.id === "layout-split" && f.severity === "warning",
      ),
    ).toBe(true);
    expect(
      evaluateAtsReadiness({ profile, theme: folio }).findings.some(
        (f) => f.id === "layout-side-headings" && f.severity === "warning",
      ),
    ).toBe(true);
    expect(
      evaluateAtsReadiness({ profile, theme: atlas }).findings.some(
        (f) => f.id === "layout-timeline-dates" && f.severity === "info",
      ),
    ).toBe(true);

    // Effective SINGLE override clears the split layout warning
    const overridden = evaluateAtsReadiness({
      profile,
      theme: modern,
      effectiveLayout: "SINGLE",
    });
    expect(overridden.findings.some((f) => f.id === "layout-single" && f.severity === "pass")).toBe(true);
    expect(overridden.findings.some((f) => f.id === "layout-split")).toBe(false);
  });

  it("detects acronyms missing their long-form counterpart without false positives", () => {
    const base = demoProfile();
    const profile = {
      ...base,
      basics: {
        ...base.basics,
        summary: "Built SEO and Machine Learning pipelines; maintained Web Content Accessibility Guidelines (WCAG) compliance. Meeting at 3pm paid off.",
      },
    };

    const report = evaluateAtsReadiness({ profile, theme: editorial });
    expect(report.acronyms).toEqual(
      expect.arrayContaining([
        { acronym: "SEO", longForm: "Search Engine Optimization", missing: "long-form" },
        { acronym: "ML", longForm: "Machine Learning", missing: "acronym" },
      ]),
    );
    // Both WCAG and its long form are present -> must not warn
    expect(report.acronyms.some((a) => a.acronym === "WCAG")).toBe(false);
    // Lowercase "3pm" and "paid" must not trigger PM or AI
    expect(report.acronyms.some((a) => a.acronym === "PM")).toBe(false);
    expect(report.acronyms.some((a) => a.acronym === "AI")).toBe(false);
    expect(report.findings.some((f) => f.id === "acronyms-counterpart" && f.severity === "info")).toBe(true);
  });

  it("computes deterministic keyword coverage with symbol accuracy and truthfulness split", () => {
    const profile = {
      ...demoProfile(),
      skills: [
        { id: "s1", name: "JavaScript", group: "" },
        { id: "s2", name: "C++", group: "" },
        { id: "s3", name: ".NET", group: "" },
        { id: "s4", name: "Node.js", group: "" },
        { id: "s5", name: "Figma", group: "" },
      ],
    };

    // Tailored units omit .NET and Node.js even though profile has them; Java and Kubernetes are gaps.
    const units = demoResumeUnits().map((u) =>
      u.id === "skills" ? { ...u, text: "JavaScript · C++ · Figma" } : u,
    );

    const report = evaluateAtsReadiness({
      profile,
      units,
      theme: editorial,
      target: {
        label: "Backend & Design Engineer",
        requirements: [
          { text: "JavaScript", kind: "skill", skill: "JavaScript", years: null, language: null },
          { text: "Java", kind: "skill", skill: "Java", years: null, language: null },
          { text: "C++", kind: "skill", skill: "C++", years: null, language: null },
          { text: ".NET", kind: "skill", skill: ".NET", years: null, language: null },
          { text: "Node.js", kind: "skill", skill: "Node.js", years: null, language: null },
        ],
        match: {
          items: [
            { requirement: "JavaScript", result: "covered", skill: "JavaScript", experienceIds: [], note: null },
            { requirement: "Java", result: "gap", skill: null, experienceIds: [], note: null, addable: "Java" },
            { requirement: "Kubernetes", result: "gap", skill: null, experienceIds: [], note: null, addable: "Kubernetes" },
          ],
        },
      },
    });

    expect(report.keywords).not.toBeNull();
    // JavaScript must NOT satisfy "Java"
    expect(report.keywords!.matched.map((k) => k.term)).toEqual(["JavaScript", "C++"]);
    expect(report.keywords!.missingSupported.map((k) => k.term)).toEqual([".NET", "Node.js"]);
    expect(report.keywords!.missingUnsupported.map((k) => k.term)).toEqual(["Java", "Kubernetes"]);
    expect(report.findings.some((f) => f.id === "keywords-missing-supported" && f.severity === "warning")).toBe(true);
  });

  it("builds a group keyword target deterministically from group members and shared skills", () => {
    const target = atsTargetFromApplications(
      "AI Engineers",
      [
        {
          extracted: {
            title: "AI Engineer",
            company: "Acme",
            role: "AI Engineer",
            location: "Berlin",
            mode: null,
            salary: null,
            deadline: null,
            requirements: [{ text: "Python", kind: "skill", skill: "Python", years: null, language: null }],
            asksForReferences: false,
            language: "English",
          },
          match: {
            items: [{ requirement: "PyTorch", result: "gap", skill: null, experienceIds: [], note: null, addable: "PyTorch" }],
          },
        },
      ],
      ["FastAPI"],
    );
    expect(target).not.toBeNull();
    expect(target!.label).toBe("AI Engineers");

    const report = evaluateAtsReadiness({
      profile: demoProfile(),
      theme: editorial,
      target,
    });
    expect(report.keywords?.missingUnsupported.map((k) => k.term)).toEqual(
      expect.arrayContaining(["Python", "PyTorch", "FastAPI"]),
    );
    expect(report.findings.some((f) => f.id === "keywords-gaps-only" && f.severity === "info")).toBe(true);
  });

  it("tokenizes C#, C++, .NET, Node.js, and CI/CD cleanly", () => {
    expect(tokenizeAtsTerms("C++ C# .NET Node.js CI/CD")).toEqual(["cplusplus", "csharp", "dotnet", "nodejs", "cicd"]);
  });

  it("detects AI content hygiene errors and attaches section/unitId/owner metadata", () => {
    const profile = demoProfile();
    const brokenUnits = demoResumeUnits().map((u) => {
      if (u.id === "summary") return { ...u, text: "Design\u200B <span style='display:none'>hack</span> Figma Figma Figma" };
      if (u.id === "experience:e1") return { ...u, text: "- Led portal\n• Built system" };
      if (u.id === "skills") return { ...u, text: "Figma · figma" };
      if (u.id === "project:p1") return { ...u, text: "   " };
      return u;
    });

    const report = evaluateAtsReadiness({ profile, units: brokenUnits, theme: editorial });
    expect(report.status).toBe("issues");
    expect(report.findings.map((f) => f.id)).toEqual(
      expect.arrayContaining([
        "content-hidden-chars",
        "content-unsafe-markup",
        "content-leading-bullet-glyphs",
        "content-keyword-stuffing",
        "content-empty-unit",
      ]),
    );
    expect(findingsForUnit(report, "summary").map((f) => f.id)).toEqual(
      expect.arrayContaining(["content-hidden-chars", "content-unsafe-markup", "content-keyword-stuffing"]),
    );
    expect(findingsForUnit(report, "experience:e1").map((f) => f.id)).toContain("content-leading-bullet-glyphs");
    expect(findingsForSection(report, "projects").map((f) => f.id)).toContain("content-empty-unit");
    expect(aiFixableAtsFindings(report).length).toBeGreaterThanOrEqual(5);
  });

  it("builds shared prompt rules, partitions supported terms, and deterministically sanitizes resume and cover letter units", () => {
    const profile = {
      ...demoProfile(),
      skills: [...demoProfile().skills, { id: "skill-extra", name: "TypeScript", group: "" }],
    };
    const target = {
      label: "Senior Product Designer",
      requirements: [
        { text: "Strong Figma skills", kind: "skill" as const, skill: "Figma", years: null, language: null },
        { text: "Strong TypeScript skills", kind: "skill" as const, skill: "TypeScript", years: null, language: null },
        { text: "Kubernetes", kind: "skill" as const, skill: "Kubernetes", years: null, language: null },
      ],
    };

    const { supported, unsupported } = extractSupportedTargetTerms(profile, target);
    expect(supported).toEqual(["Figma", "TypeScript"]);
    expect(unsupported).toEqual(["Kubernetes"]);

    const promptText = atsRulesForPrompt({
      document: "resume",
      supportedTerms: supported,
      unsupportedTerms: unsupported,
      language: "English",
    });
    expect(promptText).toContain("Standard headings");
    expect(promptText).toContain("Parseable contact block");
    expect(promptText).toContain("Consistent dates");
    expect(promptText).toContain("Layout-safe linear text");
    expect(promptText).toContain("Profile-supported posting terms to include verbatim where natural: Figma, TypeScript.");
    expect(promptText).toContain("Posting terms NOT in the candidate's profile (NEVER fabricate, claim, or add as skills): Kubernetes.");

    expect(stripUnsafeAtsMarkup("<div>Hello\u200B</div>\n| A | B |\n| --- | --- |\n| 1 | 2 |\nfoo\t\tbar")).toBe(
      "Hello\nA · B\n1 · 2\nfoo bar",
    );

    const dirtyUnits = demoResumeUnits().map((u) => {
      if (u.id === "summary") return { ...u, text: "<b>Calm\u200B designer</b>" };
      if (u.id === "experience:e1") return { ...u, text: "- Led portal\n• Built tokens" };
      if (u.id === "skills") return { ...u, text: "Figma · figma" };
      if (u.id === "project:p1") return { ...u, text: "" };
      return u;
    });

    const sanitized = sanitizeResumeUnitsForAts({ profile, units: dirtyUnits, target });
    expect(sanitized.find((u) => u.id === "summary")?.text).toBe("Calm designer");
    expect(sanitized.find((u) => u.id === "experience:e1")?.text).toBe("Led portal\nBuilt tokens");
    expect(sanitized.find((u) => u.id === "skills")?.text).toBe("Figma · TypeScript");
    expect(sanitized.find((u) => u.id === "project:p1")?.text).toBe(profile.projects[0].bullets);

    const reportAfter = evaluateAtsReadiness({ profile, units: sanitized, theme: editorial, target });
    expect(reportAfter.errorCount).toBe(0);
    expect(aiFixableAtsFindings(reportAfter)).toEqual([]);

    const dirtyLetter = [
      { id: "paragraph:1", label: "Opening", text: "Hello\u200B <b>team</b>." },
      { id: "sign-off", label: "Sign-off", text: "Warm regards," },
    ];
    expect(checkCoverLetterAts(dirtyLetter).map((f) => f.id)).toEqual(
      expect.arrayContaining(["content-hidden-chars", "content-unsafe-markup"]),
    );
    const cleanLetter = sanitizeCoverLetterUnits(dirtyLetter);
    expect(cleanLetter[0].text).toBe("Hello team.");
    expect(checkCoverLetterAts(cleanLetter)).toEqual([]);
  });

  it("flags inverted volunteering and project dates, stuffed keywords, and a custom-section term", () => {
    const base = demoProfile();
    const profile = {
      ...base,
      experience: base.experience.map((entry, index) =>
        index === 0
          ? { ...entry, volunteering: true, startYear: 2024, startMonth: 6, endYear: 2024, endMonth: 1, current: false }
          : entry,
      ),
      education: base.education.map((entry, index) =>
        index === 0 ? { ...entry, startYear: null, startMonth: null, endYear: null, endMonth: null, current: false } : entry,
      ),
      projects: base.projects.map((entry, index) =>
        index === 0 ? { ...entry, startYear: 2023, endYear: 2021, current: false } : entry,
      ),
      customSections: [
        {
          id: "awards",
          title: "Awards",
          format: "LINES" as const,
          countsAs: "EXTRA_ACTIVITIES" as const,
          items: [
            {
              id: "a1",
              title: "Xylophone prize",
              subtitle: "",
              details: "",
              link: "",
              onResumes: true,
              startYear: 2022,
              startMonth: null,
              endYear: 2022,
              endMonth: null,
              current: false,
            },
          ],
        },
      ],
    };

    const dated = evaluateAtsReadiness({
      profile,
      theme: editorial,
      target: { label: "Awards", requirements: [{ text: "Xylophone", kind: "skill" as const, skill: "Xylophone", years: null, language: null }] },
    });
    expect(dated.findings.some((finding) => finding.id === "dates-inverted" && finding.sections?.includes("volunteering") && finding.sections?.includes("projects"))).toBe(true);
    expect(dated.findings.some((finding) => finding.id === "dates-missing-core" && finding.unitIds?.some((id) => id.startsWith("education:")))).toBe(true);
    expect(dated.findings.some((finding) => finding.id === "keywords-strong")).toBe(true);

    const stuffed = evaluateAtsReadiness({
      profile,
      theme: editorial,
      units: demoResumeUnits().map((unit) => {
        if (unit.id === "summary") return { ...unit, text: "design design design design design design" };
        if (unit.id === "skills") return { ...unit, text: "Figma · Figma" };
        return unit;
      }),
    });
    expect(stuffed.findings.some((finding) => finding.id === "content-keyword-stuffing")).toBe(true);

    const names = Array.from({ length: 16 }, (_, index) => `Skill ${index + 1}`);
    const crowded = {
      ...demoProfile(),
      skills: [...names.map((name) => ({ id: name, name, group: "" })), { id: "needed", name: "Needed Skill", group: "" }],
    };
    const sanitized = sanitizeResumeUnitsForAts({
      profile: crowded,
      units: [{ id: "skills", label: "Skills", text: names.join(" · ") }],
      target: { label: "Role", requirements: [{ text: "Needed Skill", kind: "skill" as const, skill: "Needed Skill", years: null, language: null }] },
    });
    expect(sanitized[0].text).toContain("Needed Skill");
    expect(sanitized[0].text.split(" · ")).toHaveLength(16);

    expect(findingsForSection(null, "skills")).toEqual([]);
    expect(findingsForUnit(undefined, "skills")).toEqual([]);
    expect(tokenizeAtsTerms("")).toEqual([]);
  });

  it("covers hidden sections, empty generated units, duplicate group terms, and a full skill list", () => {
    const base = demoProfile();
    const profile = {
      ...base,
      customSections: [
        {
          id: "awards",
          title: "Awards",
          format: "LINES" as const,
          countsAs: "EXTRA_ACTIVITIES" as const,
          items: [
            {
              id: "a1",
              title: "Prize",
              subtitle: "",
              details: "",
              link: "",
              onResumes: true,
              startYear: null,
              startMonth: null,
              endYear: null,
              endMonth: null,
              current: false,
            },
          ],
        },
      ],
    };
    const hidden = evaluateAtsReadiness({
      profile,
      theme: editorial,
      sections: { ...DEFAULT_SECTION_LAYOUT, off: ["summary", "languages", "custom:awards"] },
      target: { label: "Role", requirements: [], terms: ["a"] },
    });
    expect(hidden.findings.some((finding) => finding.id === "keywords-missing-supported" || finding.id === "keywords-strong")).toBe(false);

    const emptied = demoResumeUnits().map((unit) =>
      unit.id === "summary" || unit.id === "skills" || unit.id.startsWith("experience:") ? { ...unit, text: "" } : unit,
    );
    const restored = sanitizeResumeUnitsForAts({ profile: base, units: emptied });
    expect(restored.find((unit) => unit.id === "summary")?.text).toBe(base.basics.summary);
    expect(restored.find((unit) => unit.id.startsWith("experience:"))?.text.length).toBeGreaterThan(0);
    const noSkills = sanitizeResumeUnitsForAts({
      profile: { ...base, experience: base.experience.map((entry) => ({ ...entry, bullets: "" })) },
      units: [{ id: "experience:missing", label: "Role", text: "" }],
    });
    expect(noSkills).toEqual([{ id: "experience:missing", label: "Role", text: "" }]);

    const requirement = { text: "Python", kind: "skill" as const, skill: "Python", years: null, language: null };
    const blank = { text: "   ", kind: "skill" as const, skill: null, years: null, language: null };
    const extracted = {
      title: "Engineer",
      company: "Acme",
      role: "Engineer",
      location: "Berlin",
      mode: null,
      salary: null,
      deadline: null,
      asksForReferences: false,
      language: "English",
    };
    const matchItem = { requirement: "PyTorch", result: "gap" as const, skill: null, experienceIds: [], note: null, addable: "PyTorch" };
    expect(atsTargetFromApplications("  ", [{ extracted: { nope: true }, match: { bad: true } }])).toBeNull();
    const grouped = atsTargetFromApplications("Engineers", [
      { extracted: { ...extracted, requirements: [requirement, blank] }, match: { items: [matchItem, { ...matchItem, requirement: "  " }] } },
      { extracted: { ...extracted, requirements: [requirement] }, match: { items: [matchItem] } },
    ]);
    expect(grouped?.label).toBe("Engineers");
    expect(grouped?.requirements).toHaveLength(1);
    expect(extractSupportedTargetTerms(base, { label: "Role", requirements: [{ text: "a", kind: "skill", skill: "a", years: null, language: null }] })).toEqual({
      supported: [],
      unsupported: [],
    });

    const names = Array.from({ length: 16 }, (_, index) => `Kept ${index + 1}`);
    const crowded = {
      ...base,
      skills: [...names.map((name) => ({ id: name, name, group: "" })), { id: "extra", name: "Extra Skill", group: "" }],
    };
    const kept = sanitizeResumeUnitsForAts({
      profile: crowded,
      units: [{ id: "skills", label: "Skills", text: names.join(" · ") }],
      target: {
        label: "Role",
        requirements: [...names, "Extra Skill"].map((skill) => ({ text: skill, kind: "skill" as const, skill, years: null, language: null })),
      },
    });
    expect(kept[0].text).not.toContain("Extra Skill");

    expect(checkCoverLetterAts([{ id: "paragraph:1", label: "Body", text: "design and design and design and design and design and design" }]).map((f) => f.id)).toContain(
      "content-keyword-stuffing",
    );
    expect(checkCoverLetterAts([{ id: "sign-off", label: "Sign-off", text: "Warm regards," }]).some((finding) => finding.id === "content-empty-unit")).toBe(true);
  });
});
