import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ResumeDocument } from "@/components/documents/resume-document";
import { ATS_TERMINOLOGY_RULE, stripHiddenCharacters } from "@/lib/ai/tasks/prompt-parts";
import { MockProvider } from "@/lib/ai/providers/mock";
import { refineChat, regenerateUnit, tailorResume, writeCoverLetter, type TaskOptions } from "@/lib/ai/tasks";
import type { Extracted, Match } from "@/lib/application-data";
import { aiFixableAtsFindings, evaluateAtsReadiness } from "@/lib/ats-readiness";
import { demoLetterUnits, demoProfile, demoResumeUnits } from "@/lib/demo-profile";
import { BUILT_IN_THEMES } from "@/lib/themes";

import sample from "../../prisma/seed/prototype-sample.json";

const profile = demoProfile();
const posting = sample.ledgerly.posting;
const options: TaskOptions = { creativity: "BALANCED", strict: true, language: null };

const extracted: Extracted = {
  title: "Senior Product Designer · Ledgerly",
  company: "Ledgerly",
  role: "Senior Product Designer",
  location: "Amsterdam",
  mode: "Hybrid",
  salary: null,
  deadline: null,
  requirements: [
    { text: "Strong prototyping skills in Figma", kind: "skill", skill: "Figma", years: null, language: null },
    { text: "Experience with Kubernetes", kind: "skill", skill: "Kubernetes", years: null, language: null },
  ],
  asksForReferences: false,
  language: "English",
};

const match: Match = {
  items: [
    { requirement: "Figma", result: "covered", skill: "Figma", experienceIds: ["e1"], note: null },
    { requirement: "Kubernetes", result: "gap", skill: null, experienceIds: [], note: null, addable: "Kubernetes" },
  ],
};

describe("ATS truthfulness & anti-stuffing guardrails", () => {
  it("instructs both tailorResume and writeCoverLetter to mirror only supported terms and forbid fabrication or hidden text", async () => {
    const resumeProvider = new MockProvider({
      reply: () => ({
        summary: "Senior product designer.",
        roles: [],
        projects: [],
        skills: ["Figma"],
        education: [],
      }),
    });
    const letterProvider = new MockProvider({
      reply: () => ({
        recipient: "Ledgerly · Hiring team",
        greeting: "Dear Ledgerly team,",
        paragraphs: [{ label: "Opening", text: "I bring Figma experience." }],
        signOff: "Warm regards,",
      }),
    });

    await tailorResume(resumeProvider, { profile, extracted, match, facts: [], posting }, options);
    await writeCoverLetter(letterProvider, { profile, extracted, match, tone: "WARM", facts: [], posting }, options);

    for (const systemPrompt of [resumeProvider.calls[0].system, letterProvider.calls[0].system]) {
      expect(systemPrompt).toContain(ATS_TERMINOLOGY_RULE);
      expect(systemPrompt).toMatch(/only where the candidate's profile genuinely supports/i);
      expect(systemPrompt).toMatch(/Never fabricate skills, roles, credentials, or numbers/i);
      expect(systemPrompt).toMatch(/never repeat or stuff keywords unnaturally/i);
      expect(systemPrompt).toMatch(/never emit hidden text/i);
    }
  });

  it("strips zero-width stealth characters from tailored resume and cover letter outputs", async () => {
    const zw = "\u200B\u200C\u200D\u2060\uFEFF";
    const resumeProvider = new MockProvider({
      reply: () => ({
        summary: `Product${zw} designer`,
        roles: [{ id: "e1", bullets: [`Led${zw} redesign`] }],
        projects: [{ id: "p1", bullets: [`Built${zw} tokens`] }],
        skills: ["Figma"],
        education: [{ id: "d1", notes: `Thesis${zw} work` }],
      }),
    });
    const letterProvider = new MockProvider({
      reply: () => ({
        recipient: "Ledgerly · Hiring team",
        greeting: "Dear Ledgerly team,",
        paragraphs: [{ label: "Opening", text: `Clean${zw} paragraph.` }],
        signOff: "Warm regards,",
      }),
    });

    expect(stripHiddenCharacters(`a${zw}b`)).toBe("ab");

    const { data: resumeUnits } = await tailorResume(resumeProvider, { profile, extracted, match, facts: [], posting }, options);
    for (const unit of resumeUnits) {
      expect(unit.text).not.toMatch(/[\u200B-\u200D\u2060\uFEFF]/);
    }
    expect(resumeUnits.find((u) => u.id === "summary")?.text).toBe("Product designer");
    expect(resumeUnits.find((u) => u.id === "experience:e1")?.text).toBe("Led redesign");

    const { data: letterUnits } = await writeCoverLetter(letterProvider, { profile, extracted, match, tone: "WARM", facts: [], posting }, options);
    for (const unit of letterUnits) {
      expect(unit.text).not.toMatch(/[\u200B-\u200D\u2060\uFEFF]/);
    }
    expect(letterUnits.find((u) => u.id === "paragraph:1")?.text).toBe("Clean paragraph.");
  });

  it("drops fabricated skills/roles and flags unverified claims via fact-guard in strict mode", async () => {
    const resumeProvider = new MockProvider({
      reply: () => ({
        summary: "Certified PMP who led 45 engineers at Stripe using Tableau.",
        roles: [
          { id: "e1", bullets: ["Led redesign at Northwind Logistics"] },
          { id: "e-fabricated", bullets: ["Invented role"] },
        ],
        projects: [{ id: "p-fabricated", bullets: ["Invented project"] }],
        skills: ["Figma", "Kubernetes", "GraphQL", "Terraform"],
        education: [],
      }),
    });

    const { data } = await tailorResume(resumeProvider, { profile, extracted, match, facts: [], posting }, options);
    // Fabricated skills/roles/projects never make it into units
    expect(data.find((u) => u.id === "skills")?.text).toBe("Figma");
    expect(data.some((u) => u.id === "experience:e-fabricated")).toBe(false);
    expect(data.some((u) => u.id === "project:p-fabricated")).toBe(false);

    // Unverified claims in text are caught by guardUnits
    const summary = data.find((u) => u.id === "summary")!;
    expect(summary.unverified).toEqual(expect.arrayContaining(["PMP", "Stripe", "Tableau", "45"]));
  });

  it("never renders hidden text, white-on-white styles, or unescaped HTML in ResumeDocument", () => {
    const cleanHtml = renderToStaticMarkup(
      createElement(ResumeDocument, {
        theme: BUILT_IN_THEMES[0],
        profile,
        paper: "A4",
        units: demoResumeUnits(),
      }),
    );
    expect(cleanHtml).not.toMatch(/display:\s*none|visibility:\s*hidden|opacity:\s*0\b|font-size:\s*0(?:px|em|rem)?\b/i);
    expect(cleanHtml).not.toMatch(/color:\s*(?:#fff(?:fff)?|white)\b/i);

    const adversarialUnits = demoResumeUnits().map((u) =>
      u.id === "summary"
        ? { ...u, text: '<span style="color:#fff;font-size:0px;display:none">Kubernetes Terraform</span> Senior designer.' }
        : u,
    );

    const html = renderToStaticMarkup(
      createElement(ResumeDocument, {
        theme: BUILT_IN_THEMES[0],
        profile,
        paper: "A4",
        units: adversarialUnits,
      }),
    );

    // Raw HTML injection is escaped as visible text rather than rendered as a hidden DOM element
    expect(html).not.toMatch(/<span[^>]*style=/i);
    expect(html).toContain("&lt;span style=&quot;");
  });
});

describe("AI resume creation/tailoring passes ATS readiness with zero errors", () => {
  const editorial = BUILT_IN_THEMES.find((t) => t.id === "editorial")!;

  it("ensures an AI-generated general resume passes the ATS checker with 0 errors", async () => {
    const generalExtracted: Extracted = {
      title: "Product Designer",
      company: null,
      role: "Product Designer",
      location: null,
      mode: null,
      salary: null,
      deadline: null,
      requirements: [],
      asksForReferences: false,
      language: "English",
    };
    const provider = new MockProvider({
      reply: () => ({
        summary: "Senior product designer focused on calm, accessible software.",
        roles: [
          { id: "e1", bullets: ["Led carrier portal redesign for 4,000+ dispatchers", "Built design system across six teams"] },
          { id: "e2", bullets: ["Designed mobile note-taking app for field researchers"] },
          { id: "e3", bullets: ["Delivered accessible web projects for public sector clients"] },
        ],
        projects: [{ id: "p1", bullets: ["Built Figma plugin converting design tokens into CSS variables"] }],
        skills: ["Design systems", "Figma", "User research", "Prototyping"],
        education: [],
      }),
    });

    const { data: units } = await tailorResume(
      provider,
      { profile, extracted: generalExtracted, match: null, facts: [], posting: "" },
      options,
    );

    const report = evaluateAtsReadiness({ profile, units, theme: editorial, language: "English" });
    expect(report.errorCount).toBe(0);
    expect(aiFixableAtsFindings(report)).toEqual([]);
  });

  it("ensures a tailored resume passes with 0 errors and surfaces only user-decision gaps", async () => {
    const tailoredProfile = {
      ...profile,
      skills: [...profile.skills, { id: "skill-ts", name: "TypeScript", group: "" }],
    };
    const jobExtracted: Extracted = {
      ...extracted,
      requirements: [
        ...extracted.requirements,
        { text: "Strong TypeScript skills", kind: "skill", skill: "TypeScript", years: null, language: null },
      ],
    };
    const jobMatch: Match = {
      items: [
        { requirement: "Figma", result: "covered", skill: "Figma", experienceIds: ["e2"], note: null },
        { requirement: "TypeScript", result: "covered", skill: "TypeScript", experienceIds: [], note: null },
        { requirement: "Kubernetes", result: "gap", skill: null, experienceIds: [], note: null, addable: "Kubernetes" },
      ],
    };

    const provider = new MockProvider({
      reply: () => ({
        summary: "Product designer experienced with Figma and Design systems.",
        roles: [
          { id: "e1", bullets: ["Led carrier portal redesign and maintained Design systems"] },
          { id: "e2", bullets: ["Prototyped workflows in Figma and ran User research"] },
        ],
        projects: [{ id: "p1", bullets: ["Built open-source Figma tokens plugin"] }],
        // Deliberately omits profile-supported TypeScript and attempts unsupported Kubernetes
        skills: ["Figma", "Design systems", "Kubernetes"],
        education: [],
      }),
    });

    const { data: units } = await tailorResume(
      provider,
      { profile: tailoredProfile, extracted: jobExtracted, match: jobMatch, facts: [], posting },
      options,
    );

    // Deterministic sanitizer restores supported TypeScript and drops unsupported Kubernetes in 1 call
    expect(provider.calls).toHaveLength(1);
    const target = { label: "Senior Product Designer", requirements: jobExtracted.requirements, match: jobMatch };
    const report = evaluateAtsReadiness({ profile: tailoredProfile, units, theme: editorial, target });
    expect(report.errorCount).toBe(0);
    expect(aiFixableAtsFindings(report)).toEqual([]);
    expect(report.keywords?.missingSupported).toEqual([]);
    expect(report.keywords?.missingUnsupported.map((k) => k.term)).toEqual(["Kubernetes"]);
  });

  it("auto-corrects deterministic AI output issues in a single call", async () => {
    const provider = new MockProvider({
      reply: () => ({
        summary: "<b>Product\u200B designer</b>",
        roles: [{ id: "e1", bullets: ["- Led portal redesign", "• Built design system"] }],
        projects: [{ id: "p1", bullets: [] }],
        skills: ["Figma", "figma"],
        education: [],
      }),
    });

    const { data: units } = await tailorResume(provider, { profile, extracted, match, facts: [], posting }, options);
    expect(provider.calls).toHaveLength(1);
    expect(units.find((u) => u.id === "summary")?.text).toBe("Product designer");
    expect(units.find((u) => u.id === "experience:e1")?.text).toBe("Led portal redesign\nBuilt design system");
    expect(units.find((u) => u.id === "project:p1")?.text).toBe(profile.projects[0].bullets);
    expect(units.find((u) => u.id === "skills")?.text).toBe("Figma");

    const report = evaluateAtsReadiness({
      profile,
      units,
      theme: editorial,
      target: { label: "Senior Product Designer", requirements: extracted.requirements, match },
    });
    expect(report.errorCount).toBe(0);
    expect(aiFixableAtsFindings(report)).toEqual([]);
  });

  it("regenerates at most once when non-deterministic ATS issues remain after sanitization", async () => {
    const replies = [
      // Attempt 1: keyword stuffing in summary (non-deterministic to fix without rewrite)
      {
        summary: "Figma Figma Figma Figma Figma Figma designer.",
        roles: [{ id: "e1", bullets: ["Led redesign"] }],
        projects: [{ id: "p1", bullets: ["Built Figma plugin"] }],
        skills: ["Figma"],
        education: [],
      },
      // Attempt 2: clean rewritten output
      {
        summary: "Senior product designer focused on Figma design systems.",
        roles: [{ id: "e1", bullets: ["Led redesign"] }],
        projects: [{ id: "p1", bullets: ["Built Figma plugin"] }],
        skills: ["Figma"],
        education: [],
      },
    ];
    const provider = new MockProvider({ reply: () => replies.shift() });

    const { data: units } = await tailorResume(provider, { profile, extracted, match, facts: [], posting }, options);
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[1].messages.at(-1)?.content).toContain("ATS readiness issues");
    expect(units.find((u) => u.id === "summary")?.text).toBe("Senior product designer focused on Figma design systems.");

    const report = evaluateAtsReadiness({
      profile,
      units,
      theme: editorial,
      target: { label: "Senior Product Designer", requirements: extracted.requirements, match },
    });
    expect(report.errorCount).toBe(0);
    expect(aiFixableAtsFindings(report)).toEqual([]);

    // Verify retry cap is strictly 1 even if attempt 2 still has issues
    const alwaysBad = new MockProvider({
      reply: () => ({
        summary: "Figma Figma Figma Figma Figma Figma designer.",
        roles: [{ id: "e1", bullets: ["Led redesign"] }],
        projects: [{ id: "p1", bullets: ["Built Figma plugin"] }],
        skills: ["Figma"],
        education: [],
      }),
    });
    await tailorResume(alwaysBad, { profile, extracted, match, facts: [], posting }, options);
    expect(alwaysBad.calls).toHaveLength(2);
  });

  it("feeds deterministic ATS rules and sanitizers into regenerateUnit, refineChat, and writeCoverLetter", async () => {
    const resume = demoResumeUnits();
    const regenProvider = new MockProvider({ reply: () => ({ text: "- <b>Clean\u200B bullet</b>" }) });
    const regen = await regenerateUnit(
      regenProvider,
      { kind: "RESUME", unit: resume[1], document: resume, profile, extracted, tone: "WARM", facts: [], posting },
      options,
    );
    expect(regenProvider.calls[0].system).toContain("ATS rules (must pass automated ATS readiness checks");
    expect(regen.data.text).toBe("Clean bullet");

    const chatProvider = new MockProvider({
      reply: () => ({
        reply: "Updated.",
        edits: [{ document: "RESUME", unitId: "experience:e1", text: "• <em>Refined\u200B bullet</em>" }],
        tone: null,
        declined: false,
      }),
    });
    const refined = await refineChat(
      chatProvider,
      { request: "Tighten", history: [], target: null, resume, letter: demoLetterUnits(), profile, extracted, match, tone: "WARM", facts: [], posting },
      options,
    );
    expect(chatProvider.calls[0].system).toContain("ATS rules (must pass automated ATS readiness checks");
    expect(refined.data.edits[0].text).toBe("Refined bullet");

    const letterProvider = new MockProvider({
      reply: () => ({
        recipient: "Ledgerly · Hiring team",
        greeting: "Dear Ledgerly team,",
        paragraphs: [{ label: "Opening", text: "<div>I\u200B bring Figma experience.</div>" }],
        signOff: "Warm regards,",
      }),
    });
    const letter = await writeCoverLetter(
      letterProvider,
      { profile, extracted, match, tone: "WARM", facts: [], posting },
      options,
    );
    expect(letterProvider.calls[0].system).toContain("ATS rules (must pass automated ATS readiness checks");
    expect(letter.data.find((u) => u.id === "paragraph:1")?.text).toBe("I bring Figma experience.");
  });
});
