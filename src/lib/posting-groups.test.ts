import { describe, expect, it } from "vitest";

import {
  compareOffers,
  coreTitleTokens,
  extractSeniority,
  offerFromApplication,
  offerFromPosting,
  suggestOfferGroups,
  suggestOffersForGroup,
  type GroupableOffer,
} from "./posting-groups";

const offer = (overrides: Partial<GroupableOffer> & { id: string; title: string }): GroupableOffer => ({
  kind: "posting",
  company: "Acme Corp",
  place: "Berlin",
  profileId: "profile-1",
  skills: [],
  requirements: [],
  ...overrides,
});

describe("posting-groups", () => {
  it("extracts seniority buckets and normalizes role tokens", () => {
    expect(extractSeniority("Junior AI Engineer (m/w/d)")).toBe("junior");
    expect(extractSeniority("Senior Backend Developer")).toBe("senior");
    expect(extractSeniority("Working Student Machine Learning")).toBe("intern");
    expect(extractSeniority("Staff Software Architect")).toBe("lead");
    expect(extractSeniority("Backend Engineer")).toBeNull();

    expect(coreTitleTokens("Junior GenAI Developer (m/w/d) - Remote")).toEqual(["ai", "engineer"]);
  });

  it("clusters comparable offers ACROSS DIFFERENT COMPANIES and DIFFERENT CITIES", () => {
    const a = offer({
      id: "p1",
      title: "Junior AI Engineer",
      company: "Acme AI",
      place: "Berlin, Germany",
      skills: ["Python", "PyTorch", "FastAPI", "Docker"],
      requirements: ["Build LLM pipelines in Python", "Experience with PyTorch and FastAPI"],
    });
    const b = offer({
      id: "p2",
      title: "Junior GenAI Developer (m/w/d)",
      company: "Globex Robotics",
      place: "Munich, Germany",
      skills: ["Python", "PyTorch", "FastAPI", "LangChain"],
      requirements: ["Develop AI services with Python, PyTorch, and FastAPI"],
    });
    const c = offer({
      id: "p3",
      title: "Entry Level AI Engineer",
      company: "Initech Labs",
      place: "Remote, Amsterdam",
      skills: ["Python", "PyTorch", "FastAPI"],
      requirements: ["Python backend with FastAPI and PyTorch"],
    });

    const sim = compareOffers(a, b);
    expect(sim).not.toBeNull();
    expect(sim!.sharedSkills).toEqual(expect.arrayContaining(["Python", "PyTorch", "FastAPI"]));

    const groups = suggestOfferGroups([a, b, c]);
    expect(groups).toHaveLength(1);
    expect(groups[0].members.map((m) => m.id).toSorted()).toEqual(["p1", "p2", "p3"]);
    expect(groups[0].reason).toContain("Shared requirements:");
  });

  it("groups unscored/title-only multi-word roles across companies", () => {
    const a = offer({ id: "u1", title: "Fullstack TypeScript Developer", company: "Alpha GmbH", place: "Hamburg" });
    const b = offer({ id: "u2", title: "Full Stack TypeScript Engineer", company: "Beta BV", place: "Utrecht" });

    const groups = suggestOfferGroups([a, b]);
    expect(groups).toHaveLength(1);
    expect(groups[0].members).toHaveLength(2);
    expect(groups[0].reason).toContain("2 companies");
  });

  it("refuses to group offers with incompatible seniority levels", () => {
    const junior = offer({
      id: "j1",
      title: "Junior AI Engineer",
      company: "Acme AI",
      skills: ["Python", "PyTorch", "FastAPI"],
      requirements: ["Python and PyTorch"],
    });
    const senior = offer({
      id: "s1",
      title: "Senior AI Engineer",
      company: "Globex Robotics",
      skills: ["Python", "PyTorch", "FastAPI"],
      requirements: ["Python and PyTorch"],
    });
    const unspecified = offer({
      id: "m1",
      title: "AI Engineer",
      company: "Initech Labs",
      skills: ["Python", "PyTorch", "FastAPI"],
      requirements: ["Python and PyTorch"],
    });

    expect(compareOffers(junior, senior)).toBeNull();
    expect(compareOffers(junior, unspecified)).toBeNull();
    expect(suggestOfferGroups([junior, senior, unspecified])).toEqual([]);
  });

  it("refuses to group offers across different profiles", () => {
    const a = offer({ id: "p1", profileId: "ai", title: "Junior AI Engineer", company: "Acme", skills: ["Python"] });
    const b = offer({ id: "p2", profileId: "web", title: "Junior AI Engineer", company: "Globex", skills: ["Python"] });

    expect(compareOffers(a, b)).toBeNull();
    expect(suggestOfferGroups([a, b])).toEqual([]);
  });

  it("refuses to group unrelated roles even if they share a generic word or tool", () => {
    const backend = offer({
      id: "r1",
      title: "Senior Backend Engineer",
      company: "Acme",
      skills: ["Go", "PostgreSQL", "Kubernetes"],
      requirements: ["Distributed Go microservices"],
    });
    const designer = offer({
      id: "r2",
      title: "Senior Product Designer",
      company: "Globex",
      skills: ["Figma", "Design Systems", "Prototyping"],
      requirements: ["Lead product design in Figma"],
    });
    const dataAnalyst = offer({
      id: "r3",
      title: "Senior Data Analyst",
      company: "Initech",
      skills: ["SQL", "Tableau", "PostgreSQL"],
      requirements: ["BI dashboards in Tableau"],
    });

    expect(compareOffers(backend, designer)).toBeNull();
    expect(compareOffers(backend, dataAnalyst)).toBeNull();
    expect(suggestOfferGroups([backend, designer, dataAnalyst])).toEqual([]);
  });

  it("suggests matching offers for an existing group across companies without including existing members", () => {
    const existingMember = offer({
      id: "app-1",
      kind: "application",
      title: "Junior AI Engineer",
      company: "Acme AI",
      place: "Berlin",
      skills: ["Python", "PyTorch", "FastAPI"],
      requirements: ["Python, PyTorch, FastAPI"],
    });
    const candidateGood = offer({
      id: "post-1",
      kind: "posting",
      title: "Junior GenAI Engineer",
      company: "Northwind AI",
      place: "London",
      skills: ["Python", "PyTorch", "FastAPI"],
      requirements: ["Build GenAI apps with Python and PyTorch"],
    });
    const candidateSenior = offer({
      id: "post-2",
      kind: "posting",
      title: "Senior AI Engineer",
      company: "Northwind AI",
      place: "London",
      skills: ["Python", "PyTorch", "FastAPI"],
      requirements: ["Lead GenAI architecture"],
    });
    const candidateUnrelated = offer({
      id: "post-3",
      kind: "posting",
      title: "Junior Frontend Engineer",
      company: "Southwind",
      place: "Paris",
      skills: ["React", "TypeScript", "CSS"],
      requirements: ["Build UI in React"],
    });

    const suggestions = suggestOffersForGroup(
      { name: "Junior AI Engineer", profileId: "profile-1", members: [existingMember] },
      [existingMember, candidateGood, candidateSenior, candidateUnrelated],
    );

    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].offer.id).toBe("post-1");
    expect(suggestions[0].sharedSkills).toEqual(expect.arrayContaining(["Python", "PyTorch", "FastAPI"]));
  });

  it("extracts structured offers from Posting breakdowns and Application extracted JSON", () => {
    const fromPosting = offerFromPosting({
      id: "p1",
      title: "Junior AI Engineer",
      company: "Acme",
      place: "Berlin",
      description: "Build AI apps",
      profileId: "prof-1",
      breakdown: {
        factors: [],
        cap: null,
        requirements: [{ text: "Python & PyTorch", mustHave: true, covered: true, evidence: "Used at X", skill: "Python" }],
      },
    });
    expect(fromPosting.skills).toEqual(["Python"]);
    expect(fromPosting.requirements).toEqual(["Python & PyTorch"]);

    const fromApp = offerFromApplication({
      id: "a1",
      role: "Junior AI Engineer",
      title: "Junior AI Engineer · Globex",
      company: "Globex",
      location: "Munich",
      profileId: "prof-1",
      postingText: "Build AI apps",
      extracted: {
        title: "Junior AI Engineer",
        company: "Globex",
        role: "Junior AI Engineer",
        location: "Munich",
        mode: "Hybrid",
        salary: null,
        deadline: null,
        requirements: [{ text: "FastAPI experience", kind: "skill", skill: "FastAPI", years: null, language: null }],
        asksForReferences: false,
        language: "English",
      },
    });
    expect(fromApp.skills).toEqual(["FastAPI"]);
    expect(fromApp.requirements).toEqual(["FastAPI experience"]);
  });

  it("keeps C++, C#, .NET and the JS frameworks distinct, and leaves a different role out", () => {
    const cpp = offer({
      id: "cpp",
      title: "Senior C++ Engineer (m/w/d)",
      company: "Alpha",
      skills: ["C++", "C#", ".NET", "Node.js", "Next.js", "Vue.js", "React.js", ""],
      requirements: ["Ship services in C++ and .NET", "12"],
    });
    const twin = offer({
      id: "twin",
      title: "Senior C++ Engineer",
      company: "Beta",
      skills: ["C++", "C#", ".NET"],
      requirements: ["C++ services"],
    });
    const florist = offer({ id: "flowers", title: "Florist", company: "Gamma", skills: ["Bouquets"] });
    const blank = offer({ id: "blank", title: "   ", company: "  " });

    const groups = suggestOfferGroups([cpp, twin, florist, blank]);
    const clustered = groups.flatMap((group) => group.members.map((member) => member.id));
    expect(clustered).toEqual(expect.arrayContaining(["cpp", "twin"]));
    expect(clustered).not.toContain("flowers");
    expect(groups.every((group) => group.suggestedName.length > 0)).toBe(true);
  });

  it("rejects a different profile, a seniority clash, and a weak requirement overlap", () => {
    const base = offer({
      id: "base",
      title: "Senior Backend Engineer",
      skills: ["Go"],
      requirements: ["Design Go services"],
      description: "Go services for payments",
    });
    expect(compareOffers(base, offer({ id: "other-profile", title: base.title, profileId: "profile-2" }))).toBeNull();
    expect(compareOffers(base, offer({ id: "intern", title: "Intern Backend Engineer", skills: ["Go"], requirements: ["Design Go services"] }))).toBeNull();
    expect(
      compareOffers(base, offer({ id: "unrelated", title: "Senior Florist", skills: ["Bouquets"], requirements: ["Arrange flowers for events"] })),
    ).toBeNull();

    const titled = offer({ id: "d1", title: "Payments Backend Engineer", description: "Go services for payments and ledgers" });
    const titledTwin = offer({ id: "d2", title: "Payments Backend Engineer", company: "Other", description: "Go services for payments and refunds" });
    expect(compareOffers(titled, titledTwin)?.reason).toBe("Similar role title across companies");
    const described = suggestOfferGroups([titled, titledTwin]);
    expect(described).toHaveLength(1);
    expect(described[0].reason).toContain("2 companies");
  });
});
