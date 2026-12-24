import { describe, expect, it } from "vitest";

import { autoGroupOffers, compareForAutoGroup, explainGroup, mentionsCompany, postingLanguageOf, withoutCompanyNames, type GroupableOffer } from "./posting-groups";

/** A scored listing: its title, and the skills its requirements name. */
const listing = (id: string, title: string, skills: string[], extra: Partial<GroupableOffer> = {}): GroupableOffer => ({
  id,
  kind: "posting",
  title,
  company: `${id} GmbH`,
  profileId: "profile-1",
  skills,
  requirements: skills.map((skill) => `Experience with ${skill}`),
  ...extra,
});

type Side = [title: string, skills: string[]];
const javaWeb = ["Java", "Spring Boot", "SQL", "Docker", "Git"];
const pythonWeb = ["Python", "Django", "SQL", "Docker", "Git"];
const react = ["React", "TypeScript", "CSS", "Git"];

const table: [name: string, a: Side, b: Side, together: boolean][] = [
  ["German and English title, same stack", ["Junior Softwareentwickler (m/w/d)", javaWeb], ["Junior Software Developer", javaWeb], true],
  ["German frontend title with gender colon", ["Frontend-Entwickler:in React", react], ["Frontend Engineer (React)", react], true],
  ["German compound for data analyst", ["Datenanalyst (m/w/d)", ["SQL", "Tableau", "Excel"]], ["Data Analyst", ["SQL", "Tableau", "Python"]], true],
  ["Java developer under two wordings", ["Software Engineer Java", javaWeb], ["Java Developer", javaWeb], true],
  ["same skills, neighbouring title", ["DevOps Engineer", ["Kubernetes", "Terraform", "AWS"]], ["Cloud Engineer", ["Kubernetes", "Terraform", "AWS"]], true],
  ["same company twice, same role", ["Data Engineer", ["Python", "Spark", "Airflow"]], ["Data Engineer (Platform)", ["Python", "Spark", "Kafka"]], true],
  ["same title, Java against Python", ["Backend Developer", javaWeb], ["Backend Developer", pythonWeb], false],
  ["same title, web against embedded", ["Software Engineer", react], ["Software Engineer", ["C++", "RTOS", "CAN", "Git"]], false],
  ["React against Angular", ["Frontend Developer", react], ["Frontend Developer", ["Angular", "TypeScript", "CSS", "Git"]], false],
  ["frontend against backend sharing tools", ["Frontend Developer", ["TypeScript", "Git", "Docker"]], ["Backend Developer", ["TypeScript", "Git", "Docker"]], false],
  ["iOS against Android", ["iOS Developer", ["REST", "Git", "CI/CD"]], ["Android Developer", ["REST", "Git", "CI/CD"]], false],
  ["product against project manager", ["Product Manager", ["Jira", "Scrum", "Roadmaps"]], ["Project Manager", ["Jira", "Scrum", "Roadmaps"]], false],
  ["DevOps against QA", ["DevOps Engineer", ["Docker", "Jenkins", "Git"]], ["QA Engineer", ["Docker", "Jenkins", "Git"]], false],
  ["same title, nothing in common", ["Marketing Manager", ["SEO", "Google Ads", "Analytics"]], ["Marketing Manager", ["Events", "PR", "Budgeting"]], false],
  ["junior against senior", ["Junior Data Engineer", ["Python", "Spark"]], ["Senior Data Engineer", ["Python", "Spark"]], false],
  ["working student against a full role", ["Werkstudent Softwareentwicklung", javaWeb], ["Software Developer", javaWeb], false],
  ["no seniority against senior", ["Backend Engineer", javaWeb], ["Senior Backend Engineer", javaWeb], false],
  ["unrelated roles at one company", ["Data Engineer", ["Python", "SQL"]], ["Sales Manager", ["CRM", "Negotiation"]], false],
];

describe("why listings are grouped", () => {
  const offer = (id: string, title: string, skills: string[], uncovered?: string[]): GroupableOffer => ({
    id,
    kind: "posting",
    title,
    company: `Company ${id}`,
    place: "Berlin",
    profileId: "p1",
    skills,
    requirements: skills,
    ...(uncovered ? { uncovered } : {}),
  });

  it("names what all of them ask for, and what only one asks for or the profile lacks", () => {
    const why = explainGroup([offer("a", "Senior Java Developer", ["Java", "SQL"]), offer("b", "Senior Java Developer", ["Java", "Kafka"], ["Kafka"])]);

    expect(why.reasons).toContain("Both ask for Java.");
    expect(why.reasons).toContain("Their titles name the same role.");
    expect(why.reasons).toContain("All are senior roles.");
    expect(why.members[1]).toEqual({ id: "b", shares: ["Java"], only: ["Kafka"], missing: ["Kafka"] });
    expect(why.against).toBe("profile");
  });

  it("claims nothing shared when there is nothing", () => {
    expect(explainGroup([offer("a", "Developer", ["Java"]), offer("b", "Developer", ["Go"])]).reasons).toContain("They have no requirement in common.");
  });

  it("reports what the shared resume's text leaves out", () => {
    const why = explainGroup([offer("a", "Developer", ["Java", "Kafka"]), offer("b", "Developer", ["Java"])], "Ships Java services.");
    expect(why.against).toBe("resume");
    expect(why.members[0].missing).toEqual(["Kafka"]);
  });
});

describe("what counts as a shared requirement", () => {
  const listing = (id: string, requirements: string[], skills: string[] = []): GroupableOffer => ({
    id,
    kind: "posting",
    title: "Product Designer",
    company: `${id} GmbH`,
    place: "Berlin",
    profileId: "p1",
    skills,
    requirements,
  });

  it("doesn't count headings, intros or the employer's name towards similarity", () => {
    const boilerplate = (company: string) => [`${company} is hiring a Product Designer.`, "What you'll do", "What we're looking for", "Based in Berlin"];
    const a = listing("Acme", [...boilerplate("Acme"), "Illustration for packaging"]);
    const b = listing("Globex", [...boilerplate("Globex"), "Accessibility audits"]);
    expect(compareForAutoGroup(a, b)).toBeNull();
    expect(explainGroup([a, b]).reasons).toEqual(["Their titles name the same role.", "None of the titles names a seniority level."]);
  });

  it("matches lines that say the same thing, and tells different years apart", () => {
    const why = explainGroup([
      listing("Acme", ["Experience with Figma.", "5+ years of product design"]),
      listing("Globex", ["Figma experience", "3+ years of product design"]),
    ]);
    expect(why.reasons[0]).toBe("Both ask for Figma experience.");
    expect(why.members.map((member) => member.only)).toEqual([["5+ years of product design"], ["3+ years of product design"]]);
  });

  it("names a skill one lists and the other only mentions in a line", () => {
    const why = explainGroup([listing("Acme", ["Strong prototyping skills in Figma"], ["Figma"]), listing("Globex", ["You design in Figma daily"])]);
    expect(why.reasons[0]).toBe("Both ask for Figma.");
  });

  it("never asks for the listing's own employer", () => {
    const why = explainGroup([listing("Figma", ["Figma", "Research"], ["Figma", "Research"]), listing("Acme", ["Figma", "Research"], ["Figma", "Research"])]);
    expect(why.members[0]).toMatchObject({ shares: ["Research"], only: [] });
  });
});

describe("which listings share one resume", () => {
  it.each(table)("%s", (_name, a, b, together) => {
    expect(compareForAutoGroup(listing("a", ...a), listing("b", ...b)) !== null).toBe(together);
  });

  it("needs scored requirements, the same profile and the same document language", () => {
    const a = listing("a", "Backend Developer", javaWeb);
    expect(compareForAutoGroup(a, listing("b", "Backend Developer", [], { description: "Java and Spring" }))).toBeNull();
    expect(compareForAutoGroup(a, listing("b", "Backend Developer", javaWeb, { profileId: "profile-2" }))).toBeNull();
    expect(compareForAutoGroup({ ...a, language: "German" }, listing("b", "Backend Developer", javaWeb, { language: "English" }))).toBeNull();
  });

  it("leaves a single listing on its own", () => {
    const groups = autoGroupOffers([listing("a", "Backend Developer", javaWeb), listing("b", "Backend Developer", javaWeb), listing("c", "Backend Developer", pythonWeb)]);
    expect(groups.map((group) => group.members.map((member) => member.id).sort())).toEqual([["a", "b"]]);
  });

  it("names a group after the role, never a company", () => {
    const [group] = autoGroupOffers([
      listing("a", "Backend Developer at Acme", javaWeb, { company: "Acme GmbH" }),
      listing("b", "Backend Developer at Acme", javaWeb, { company: "Acme GmbH" }),
    ]);
    expect(group.suggestedName).toBe("Backend Developer");
  });

  it("finds and removes a company's name, with or without its legal form", () => {
    expect(mentionsCompany("Excited to join Acme.", ["Acme GmbH"])).toBe(true);
    expect(mentionsCompany("Ran an acmeist reading group.", ["Acme GmbH"])).toBe(false);
    expect(withoutCompanyNames("We at Müller AG build shops. Müller is hiring.", ["Müller AG"])).toBe("We at the company build shops. the company is hiring.");
  });

  it("tells a German posting from an English one", () => {
    expect(postingLanguageOf("Wir suchen dich für unser Team und die Entwicklung der Plattform mit Java.")).toBe("German");
    expect(postingLanguageOf("We are looking for you to build the platform with our team and Java.")).toBe("English");
    expect(postingLanguageOf("Java, Spring")).toBeUndefined();
  });
});
