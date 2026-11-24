import { describe, expect, it, vi } from "vitest";

import { atsTargetFromApplications, evaluateAtsReadiness, tokenizeAtsTerms } from "@/lib/ats-readiness";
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
});
