import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ResumeDocument } from "@/components/documents/resume-document";
import { ATS_TERMINOLOGY_RULE, stripHiddenCharacters } from "@/lib/ai/tasks/prompt-parts";
import { MockProvider } from "@/lib/ai/providers/mock";
import { tailorResume, writeCoverLetter, type TaskOptions } from "@/lib/ai/tasks";
import type { Extracted, Match } from "@/lib/application-data";
import { demoProfile, demoResumeUnits } from "@/lib/demo-profile";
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
