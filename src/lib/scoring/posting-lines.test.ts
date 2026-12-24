import { describe, expect, it } from "vitest";

import { MAX_LINES, postingLines } from "./posting-lines";

describe("postingLines (#274)", () => {
  it("joins the lines a source wrapped at a fixed width, under each bullet", () => {
    const text = [
      "-Ihre Aufgaben:-",
      "",
      "· Sie unterstützen Aufbau und Betrieb einer Kubernetes Infrastruktur in",
      "unseren Rechenzentren für air-gapped Environments und sorgen für",
      "Skalierung und Sicherheit",
      "· Infrastructure as Code und Automation liegen Ihnen im Blut",
    ].join("\n");
    expect(postingLines(text)).toEqual([
      "Sie unterstützen Aufbau und Betrieb einer Kubernetes Infrastruktur in unseren Rechenzentren für air-gapped Environments und sorgen für Skalierung und Sicherheit",
      "Infrastructure as Code und Automation liegen Ihnen im Blut",
    ]);
  });

  it("keeps short lines without bullets apart, as a list without markers", () => {
    expect(postingLines("What you bring\n5+ years of TypeScript\nExperience with PostgreSQL\nFluent English")).toEqual([
      "5+ years of TypeScript",
      "Experience with PostgreSQL",
      "Fluent English",
    ]);
  });

  it("splits a long paragraph into its sentences, and reads wrapped paragraphs as one", () => {
    const paragraph = [
      "We build software for logistics companies across Europe and have grown to forty people in",
      "three offices. You have five or more years of experience with TypeScript and React, and you",
      "have run PostgreSQL in production. A degree in computer science or similar experience is a",
      "plus. We offer a yearly learning budget, flexible hours, a company bike and thirty days of",
      "paid holiday, and we meet in Berlin once a quarter.",
    ].join("\n");
    expect(postingLines(paragraph)).toEqual([
      "We build software for logistics companies across Europe and have grown to forty people in three offices.",
      "You have five or more years of experience with TypeScript and React, and you have run PostgreSQL in production.",
      "A degree in computer science or similar experience is a plus.",
      "We offer a yearly learning budget, flexible hours, a company bike and thirty days of paid holiday, and we meet in Berlin once a quarter.",
    ]);
  });

  it("drops headings, markdown, invisible characters, repeats and lines too short to say anything", () => {
    const text = ["**Requirements:**", "- **Strong** Python skills\u200b", "* Strong Python skills", "1. Docker", "2) Experience with Kubernetes in production"].join("\n");
    expect(postingLines(text)).toEqual(["Strong Python skills", "Experience with Kubernetes in production"]);
  });

  it("cuts a line too long to quote at a word", () => {
    const text = "Experience with distributed systems ".repeat(12).trim();
    const [line] = postingLines(`- ${text}`);
    expect(line.length).toBeLessThanOrEqual(300);
    expect(line).toMatch(/[a-z]…$/);
    expect(text.startsWith(`${line.slice(0, -1)} `)).toBe(true);
  });

  it("past its limit, keeps bullets over sentences from paragraphs, in the posting's order", () => {
    const sentences = Array.from({ length: 30 }, (_, index) => `This is sentence number ${index} about the company.`).join(" ");
    const bullets = Array.from({ length: MAX_LINES }, (_, index) => `- Requirement number ${index} for this job`).join("\n");
    const lines = postingLines(`${sentences}\n\n${bullets}`);
    expect(lines).toHaveLength(MAX_LINES);
    expect(lines[0]).toBe("Requirement number 0 for this job");
    expect(lines.at(-1)).toBe(`Requirement number ${MAX_LINES - 1} for this job`);
  });

  it("drops headings written without a colon, in English and German", () => {
    const headings = ["What you'll do", "What we're looking for", "## Who you are", "Deine Aufgaben", "Was du mitbringst", "Das erwartet dich", "Wir bieten dir", "Aufgaben", "Vollzeit"];
    expect(postingLines(headings.join("\n\n"))).toEqual([]);
  });

  it("drops a line that only announces the job", () => {
    const about = { title: "Senior Product Designer", company: "Acme GmbH", place: "Berlin, Germany" };
    for (const line of ["Acme is hiring a Senior Product Designer.", "We are looking for a Product Designer in Berlin.", "Die Acme GmbH sucht einen Senior Product Designer (m/w/d)."]) {
      expect(postingLines(line, about), line).toEqual([]);
    }
  });

  it("keeps requirements that are short, or worded like an announcement", () => {
    const about = { title: "Product Designer", company: "Acme", place: "Berlin" };
    const lines = [
      "Fluent German",
      "Acme is hiring a Product Designer with 5 years of experience.",
      "We are looking for a Product Designer who knows Figma.",
      "Experience in a product designer role",
    ];
    expect(postingLines(lines.join("\n"), about)).toEqual(lines);
  });

  it.each([
    ["Python Developer", "We are looking for strong Python skills."],
    ["Java Developer", "Looking for someone with solid Java experience"],
    ["Kubernetes Engineer", "Seeking proficiency in Kubernetes"],
    ["React Native Developer", "We're looking for React Native experience."],
    ["React Native Developer", "We're looking for React Native"],
    ["Kubernetes Engineer", "Seeking someone for Kubernetes"],
    ["User Experience Designer", "Looking for a user experience designer with experience"],
    ["German Teacher", "Looking for a German speaking teacher"],
    ["Python Developer", "Wir suchen Python Kenntnisse"],
    ["Python Developer", "Wir suchen einen Python Developer mit Erfahrung"],
    ["Python Developer", "Wir suchen einen Python Developer mit Abschluss"],
    ["Product Designer", "We are looking for a Product Designer with a degree"],
    ["Product Designer", "We are looking for a Product Designer with knowledge of design"],
    ["Product Designer", "We are looking for a Product Designer, five years in"],
  ])("keeps what a %s posting asks in the title's words: %s", (title, line) => {
    expect(postingLines(line, { title, company: "Acme", place: "Berlin" })).toEqual([line]);
  });

  it.each([
    "Acme GmbH is hiring a Senior Product Designer in Berlin!",
    "We're looking for a Senior Product Designer to join our team.",
    "Acme is currently hiring a Senior Product Designer (m/f/d).",
    "Acme is hiring a Senior Product Designer (all genders)",
    "Die Acme GmbH sucht ab sofort einen Senior Product Designer (m/w/d).",
    "Die Acme GmbH sucht ab sofort einen Senior Product Designer (all genders).",
  ])("drops the announcement: %s", (line) => {
    for (const title of ["Senior Product Designer", "Senior Product Designer (all genders)"]) {
      expect(postingLines(line, { title, company: "Acme", place: "Berlin, Germany" }), title).toEqual([]);
    }
  });

  it("drops common headings, but only as whole lines", () => {
    const headings = [
      "Key Responsibilities",
      "Key Requirements",
      "Required Qualifications",
      "Preferred Skills",
      "What you will be doing",
      "Nice-to-Haves",
      "Perks & Benefits",
      "Job Description",
      "Our Tech Stack",
      "Deine Aufgaben bei uns",
      "Das zeichnet dich aus",
      "Unser Angebot",
    ];
    expect(postingLines(headings.join("\n\n"))).toEqual([]);

    const sentences = headings.map((heading) => `${heading} include Figma`);
    expect(postingLines(sentences.join("\n\n"))).toEqual(sentences);
  });

  it("counts a single word only when it is bulleted", () => {
    const bare = ["Compensation", "Amsterdam", "Ledgerly", "Technologies", "Marketing", "Anforderungsprofil", "Arbeitsort", "Kubernetes"];
    expect(postingLines(bare.join("\n\n"))).toEqual([]);
    expect(postingLines("- Kubernetes\n- Teamfähigkeit\n- Vollzeit")).toEqual(["Kubernetes", "Teamfähigkeit"]);
  });

  it.each([
    ["Senior Backend Engineer", "We are looking for a Senior Backend Engineer who is based in Munich."],
    ["Office Manager", "Seeking an office manager who is onsite."],
    ["Office Manager", "We are hiring an Office Manager, remote."],
    ["Office Manager", "We are hiring an Office Manager in the office."],
    ["Office Manager", "We are hiring an Office Manager in our Berlin office."],
    ["Developer", "We are seeking a developer who is in the office."],
    ["Developer", "We are seeking a developer who is in Berlin."],
    ["Developer", "We are hiring a Developer, on-site."],
    ["Developer", "Wir suchen einen Developer vor Ort."],
    ["Developer", "Wir suchen einen Developer im Büro."],
  ])("keeps where a %s has to work: %s", (title, line) => {
    for (const place of ["Berlin, Germany", "Remote"]) {
      expect(postingLines(line, { title, company: "Acme", place }), place).toEqual([line]);
    }
  });

  it("never lets a single word take the place of a longer line past the cap", () => {
    const sentences = Array.from({ length: 6 }, (_, index) => `You must hold certificate number ${index} for this work.`);
    const bullets = Array.from({ length: MAX_LINES - 6 }, (_, index) => `Requirement number ${index} for this job`);
    const words = ["Kubernetes", "Terraform", "Postgres", "Grafana", "Ansible", "Jenkins"];
    const list = (lines: string[]) => lines.map((line) => `- ${line}`).join("\n");

    expect(postingLines(`${sentences.join("\n\n")}\n\n${list([...words, ...bullets])}`)).toEqual([...sentences, ...bullets]);
    // With room left, the words fill it.
    expect(postingLines(`${sentences.join("\n\n")}\n\n${list([...words, ...bullets.slice(2)])}`)).toEqual([...sentences, ...words.slice(0, 2), ...bullets.slice(2)]);
  });

  it("finds nothing in an empty posting", () => {
    expect(postingLines("")).toEqual([]);
    expect(postingLines("\n \n")).toEqual([]);
  });
});
