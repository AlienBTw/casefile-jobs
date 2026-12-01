import { describe, expect, it } from "vitest";

import { cityKey, companyKey, isBoardLink, sameJob, textOverlap, titleKey, wordJaccard, type Comparable } from "./dedupe";

const text = (topic: string) =>
  `We are looking for someone to build ${topic} with us. You will work in a small team, ship often and talk to the people who use what we make. ` +
  "You know your way around TypeScript and React, care about accessibility and like to explain what you did. We offer a yearly budget for learning and four weeks of holidays.";

const posting = (extra: Partial<Comparable> = {}): Comparable => ({
  url: "https://careers.northwind.example/jobs/123",
  company: "Northwind GmbH",
  title: "Senior Frontend Engineer (m/w/d)",
  place: "10115 Berlin, Germany",
  remote: false,
  description: text("our shop"),
  ...extra,
});

describe("what postings are compared by (E22-6)", () => {
  it("knows a company without its legal form", () => {
    expect(companyKey("Zalando SE")).toBe("zalando");
    expect(companyKey("Acme GmbH & Co. KG")).toBe("acme");
    expect(companyKey("ACME Holding GmbH")).toBe("acme");
    expect(companyKey("Ernst & Young GmbH")).toBe("ernst and young");
    expect(companyKey("Société Générale SA")).toBe("societe generale");
    // A name that is only a legal form keeps it.
    expect(companyKey("AG")).toBe("ag");
  });

  it("knows a title without its gender tag", () => {
    for (const title of ["Senior Frontend Engineer (m/w/d)", "Senior Frontend Engineer (f/m/x)", "Senior Frontend Engineer m/f/d", "Senior Frontend Engineer (all genders)", "senior frontend engineer"]) {
      expect(titleKey(title)).toBe("senior frontend engineer");
    }
    expect(titleKey("Softwareentwickler*in")).toBe("softwareentwickler");
  });

  it("knows a city by the place's first part, without a postcode", () => {
    expect(cityKey("10115 Berlin, Germany")).toBe("berlin");
    expect(cityKey("Berlin / Hybrid")).toBe("berlin");
    expect(cityKey("Berlin (Mitte)")).toBe("berlin");
    expect(cityKey("Düsseldorf")).toBe("dusseldorf");
    expect(cityKey("")).toBe("");
  });

  it("tells a job board's link from the employer's", () => {
    for (const url of ["https://www.linkedin.com/jobs/view/1", "https://de.indeed.com/viewjob?jk=2", "https://www.adzuna.de/details/3", "https://www.stepstone.de/stellenangebote--x.html"]) expect(isBoardLink(url)).toBe(true);
    for (const url of ["https://careers.northwind.example/jobs/1", "https://jobs.lever.co/northwind/2", "https://boards.greenhouse.io/northwind/jobs/3", "not a link"]) expect(isBoardLink(url)).toBe(false);
  });

  it("measures how much two texts share", () => {
    expect(textOverlap(text("our shop"), text("our shop"))).toBe(1);
    expect(textOverlap(text("our shop"), "Something else entirely, about bread and baking.")).toBe(0);
    expect(wordJaccard("TypeScript React team shop", "React TypeScript shop team")).toBe(1);
    expect(wordJaccard("", "something")).toBe(0);
    expect(wordJaccard("alpha beta", "gamma delta")).toBe(0);
  });
});

describe("the same job (E22-6)", () => {
  it("is the same apply link, tracking aside, for a title alike (layer 2)", () => {
    expect(sameJob(posting(), posting({ url: "https://careers.northwind.example/jobs/123?utm_source=linkedin", title: "Frontend Engineer, Senior", description: "" }))).toBe(2);
    expect(sameJob(posting(), posting({ title: "Senior Frontend Engineer (React)", description: "" }))).toBe(2);
    expect(
      sameJob(
        posting({ url: "https://boards.greenhouse.io/northwind/jobs?gh_jid=42&gh_src=linkedin", title: "Senior Frontend Engineer" }),
        posting({ url: "https://boards.greenhouse.io/northwind/jobs?gh_jid=42&utm_source=indeed", title: "Senior Frontend Engineer (React)", description: "" }),
      ),
    ).toBe(2);
  });

  it("isn't one careers page for every job", () => {
    expect(sameJob(posting({ url: "https://northwind.example/careers" }), posting({ url: "https://northwind.example/careers", title: "Senior Backend Engineer", description: text("payments") }))).toBeNull();
  });

  it("is the same title in the same city or both remote (layer 3)", () => {
    expect(sameJob(posting(), posting({ url: "https://www.adzuna.de/details/1", company: "Northwind", title: "Senior Frontend Engineer", place: "Berlin", description: "Short." }))).toBe(3);
    const remote = { place: "", remote: true };
    expect(sameJob(posting({ ...remote }), posting({ ...remote, url: "" }))).toBe(3);
    expect(sameJob(posting({ url: "", place: "Remote", remote: true }), posting({ url: "https://adzuna.de/1", place: "", remote: true }))).toBe(3);
  });

  it("merges short portal snippets when title, company, city, and level match (layer 4)", () => {
    const full = text("our shop");
    const snippet = "We are looking for someone to build our shop with us. You will work in a small team, ship often";
    expect(sameJob(posting({ url: "", description: full }), posting({ url: "https://adzuna.de/1", title: "Senior Frontend Engineer – React", description: snippet }))).toBe(4);
    // Too little text to tell.
    expect(sameJob(posting({ url: "", description: "Join us." }), posting({ url: "", title: "Senior Frontend Engineer – React", description: "Join us." }))).toBeNull();
  });

  it("merges lightly reordered descriptions via word-Jaccard when guards match (layer 5)", () => {
    const a = "Build our storefront web application with TypeScript React GraphQL automated testing accessibility reviews and product design collaboration in Berlin";
    const b = "In Berlin build our storefront web application with React TypeScript automated testing GraphQL product design collaboration and accessibility reviews";
    expect(textOverlap(a, b)).toBeLessThan(0.6);
    expect(wordJaccard(a, b)).toBeGreaterThanOrEqual(0.7);
    expect(sameJob(posting({ url: "", description: a }), posting({ url: "https://adzuna.de/2", title: "Senior Frontend Engineer – React", description: b }))).toBe(5);
  });

  it("normalizes company suffixes, compound tech terms, levels, and localized cities", () => {
    expect(companyKey("Acme Germany GmbH")).toBe("acme");
    expect(companyKey("Acme Technologies")).toBe("acme");
    expect(companyKey("SAP Deutschland SE & Co. KG")).toBe("sap");
    expect(companyKey("Deutsche Bank AG")).toBe("deutsche bank");
    expect(companyKey("Apex Consulting")).toBe("apex consulting");
    expect(companyKey("Apex Media")).toBe("apex media");
    expect(titleKey("Sr. Full-Stack Engineer (m/w/d)")).toBe("senior fullstack engineer");
    expect(titleKey("Working Student Machine Learning")).toBe("working student machine learning");
    expect(titleKey("Front-End Developer")).toBe("frontend developer");
    expect(titleKey("Back-End Engineer")).toBe("backend engineer");
    expect(cityKey("München")).toBe("munich");
    expect(cityKey("Köln")).toBe("cologne");
    expect(cityKey("Frankfurt am Main")).toBe("frankfurt");
    expect(cityKey("Wien")).toBe("vienna");
    expect(cityKey("Zürich")).toBe("zurich");
    expect(cityKey("Remote, Berlin")).toBe("berlin");
    expect(cityKey("(Remote) Berlin")).toBe("berlin");
    expect(cityKey("Remote")).toBe("");
  });

  it("groups real-world cross-board and same-board variants", () => {
    const full = text("our checkout platform");
    expect(sameJob(posting({ url: "", title: "Sr. Frontend Engineer", description: "Short." }), posting({ url: "", title: "Senior Frontend Engineer", description: "Other." }))).toBe(3);
    expect(sameJob(posting({ url: "", title: "Jr. Backend Developer", description: "Short." }), posting({ url: "", title: "Junior Backend Developer", description: "Other." }))).toBe(3);
    expect(sameJob(posting({ url: "", title: "Praktikum Software", description: "Short." }), posting({ url: "", title: "Internship Software", description: "Other." }))).toBe(3);
    expect(sameJob(posting({ url: "", title: "Working Student Frontend", description: "Short." }), posting({ url: "", title: "Werkstudentin Frontend", description: "Other." }))).toBe(3);
    expect(sameJob(posting({ url: "", title: "Full-Stack Engineer", description: "Short." }), posting({ url: "", title: "Fullstack Engineer", description: "Other." }))).toBe(3);
    expect(sameJob(posting({ url: "", company: "Acme Germany GmbH", description: "Short." }), posting({ url: "", company: "Acme", description: "Other." }))).toBe(3);
    expect(sameJob(posting({ url: "", place: "München", description: "Short." }), posting({ url: "", place: "Munich", description: "Other." }))).toBe(3);
    expect(sameJob(posting({ url: "", place: "Köln", description: "Short." }), posting({ url: "", place: "Cologne", description: "Other." }))).toBe(3);
    expect(sameJob(posting({ url: "", place: "Frankfurt am Main", description: "Short." }), posting({ url: "", place: "Frankfurt", description: "Other." }))).toBe(3);
    expect(sameJob(posting({ url: "", place: "Wien", description: "Short." }), posting({ url: "", place: "Vienna", description: "Other." }))).toBe(3);
    expect(sameJob(posting({ url: "", place: "Remote, Berlin", remote: true, description: "Short." }), posting({ url: "", place: "Berlin (Remote)", remote: null, description: "Other." }))).toBe(3);
    // Title variant + high description overlap.
    expect(
      sameJob(
        posting({ url: "", title: "Senior Frontend Engineer (React)", description: full }),
        posting({ url: "https://adzuna.de/1", title: "Senior Frontend Engineer - Web Platform", description: full }),
      ),
    ).toBe(4);
    // Missing-place repost with >= 0.75 description overlap.
    expect(sameJob(posting({ url: "", description: full }), posting({ url: "", place: "", remote: null, description: full }))).toBe(4);
  });

  it("never merges distinct roles, levels, cities, companies, or board links", () => {
    const boilerplate = text("our platform");
    expect(sameJob(posting({ url: "", description: boilerplate }), posting({ url: "", title: "Senior Backend Engineer (m/w/d)", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", title: "Frontend Engineer", description: boilerplate }), posting({ url: "", title: "Backend Engineer", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", title: "Senior Fullstack Frontend Engineer", description: boilerplate }), posting({ url: "", title: "Senior Fullstack Backend Engineer", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", title: "iOS Engineer", description: boilerplate }), posting({ url: "", title: "Android Engineer", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", title: "Product Manager", description: boilerplate }), posting({ url: "", title: "Project Manager", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", title: "Senior Java Engineer", description: boilerplate }), posting({ url: "", title: "Senior Python Engineer", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", title: "Senior Frontend Engineer", description: boilerplate }), posting({ url: "", title: "Senior Fullstack Engineer", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", title: "Senior Data Engineer", description: boilerplate }), posting({ url: "", title: "Senior Security Engineer", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", title: "Senior Marketing Manager", description: boilerplate }), posting({ url: "", title: "Senior Finance Manager", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", title: "Senior Product Designer", description: boilerplate }), posting({ url: "", title: "Senior Brand Designer", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", title: "Senior Sales Engineer", description: boilerplate }), posting({ url: "", title: "Senior Solutions Engineer", description: boilerplate }))).toBeNull();
    // Reused employer careers URL must NOT merge distinct roles at Layer 2.
    expect(
      sameJob(
        posting({ url: "https://careers.northwind.example/apply", title: "Senior Java Engineer", description: "" }),
        posting({ url: "https://careers.northwind.example/apply", title: "Senior Python Engineer", description: "" }),
      ),
    ).toBeNull();
    expect(sameJob(posting({ description: boilerplate }), posting({ company: "Contoso GmbH", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", company: "Deutsche Bank AG", description: boilerplate }), posting({ url: "", company: "Deutsche Post AG", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ description: boilerplate }), posting({ place: "Hamburg", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", place: "München", description: boilerplate }), posting({ url: "", place: "Berlin", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", place: "Berlin", remote: false }), posting({ url: "", place: "Remote", remote: true }))).toBeNull();
    expect(sameJob(posting({ url: "", place: "Remote", remote: null, description: boilerplate }), posting({ url: "", place: "", remote: false, description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ description: boilerplate }), posting({ title: "Junior Frontend Engineer (m/w/d)", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ description: boilerplate }), posting({ title: "Frontend Engineer (m/w/d)", description: boilerplate }))).toBeNull();
    expect(sameJob(posting({ url: "", title: "Intern Frontend", description: boilerplate }), posting({ url: "", title: "Working Student Frontend", description: boilerplate }))).toBeNull();
    // Board links never match via Layer 2 alone when description/location don't match.
    expect(
      sameJob(
        posting({ url: "https://www.linkedin.com/jobs/search", title: "Senior Frontend Engineer", description: "Short." }),
        posting({ url: "https://www.linkedin.com/jobs/search", title: "Senior Frontend Engineer (React)", description: "Other." }),
      ),
    ).toBeNull();
    // Different job-ID params on the same host must NOT collide via Layer 2 when descriptions or cities/titles differ.
    expect(
      sameJob(
        posting({ url: "https://de.indeed.com/viewjob?jk=111", title: "Frontend Engineer", description: "Build checkout interfaces and payment widgets for our German storefront." }),
        posting({ url: "https://de.indeed.com/viewjob?jk=222", title: "Frontend Engineer React", description: "Maintain internal warehouse reporting dashboards and logistics tables." }),
      ),
    ).toBeNull();
    expect(
      sameJob(
        posting({ url: "https://boards.greenhouse.io/northwind/jobs?gh_jid=1", place: "Berlin" }),
        posting({ url: "https://boards.greenhouse.io/northwind/jobs?gh_jid=2", place: "Munich" }),
      ),
    ).toBeNull();
    expect(
      sameJob(
        posting({ url: "https://careers.northwind.example/apply?jobId=a", title: "Senior Frontend Engineer" }),
        posting({ url: "https://careers.northwind.example/apply?jobId=b", title: "Senior Backend Engineer" }),
      ),
    ).toBeNull();
  });

  it("needs a city for the same title when description is short, unless both are remote", () => {
    expect(sameJob(posting({ url: "", description: "Short." }), posting({ url: "", place: "", description: "Short." }))).toBeNull();
    expect(sameJob(posting({ url: "", place: "", remote: true }), posting({ url: "", place: "", remote: false }))).toBeNull();
  });
});
