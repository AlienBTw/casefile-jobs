import { describe, expect, it } from "vitest";

import { cached, CACHE_TTL_MS, clearJobSearchCache, remember } from "./cache";
import { countryCodeFor, countryName, COUNTRIES } from "./countries";
import { jobSearchError } from "./errors";
import {
  DEFAULT_FILTERS,
  defaultSearch,
  describeSearch,
  experienceRangeAskedFor,
  EMPTY_QUERY,
  foundPostingSchema,
  latestRole,
  libraryFromParams,
  libraryHref,
  linkKey,
  postedAgo,
  postingKey,
  postingText,
  queryFromParams,
  safeLink,
  searchChips,
  searchHref,
  searchPortalSchema,
  searchQuerySchema,
  viewFromParams,
  viewHref,
} from "./search";

describe("search in the URL", () => {
  it("round-trips a search", () => {
    const query = { keywords: "product designer", place: "Hamburg", country: "de", radiusKm: 50 as const, remoteOnly: true, postedWithin: "week" as const, excludeKeywords: [] };
    const href = searchHref(query);
    expect(href).toBe("/jobs?q=product+designer&where=Hamburg&country=de&radius=50&remote=1&posted=week");
    expect(queryFromParams(Object.fromEntries(new URL(href, "http://x").searchParams))).toEqual(query);
  });

  it("round-trips exclude keywords in search URLs, chips, descriptions, and library filters", () => {
    const query = { ...EMPTY_QUERY, keywords: "product designer", country: "de", excludeKeywords: ["senior manager", "C++"] };
    const href = searchHref(query);
    expect(href).toBe("/jobs?q=product+designer&country=de&not=senior+manager%2CC%2B%2B");
    expect(queryFromParams(Object.fromEntries(new URL(href, "http://x").searchParams))).toEqual(query);
    expect(searchChips(query, "Germany")).toEqual(["product designer", "Germany", "Any time", "minus senior manager, C++"]);
    expect(describeSearch(query, "Germany")).toBe("product designer · Germany · minus senior manager, C++");

    const libHref = libraryHref({ exclude: ["intern", ".NET"], showDuplicates: true });
    expect(libHref).toBe("/jobs?exclude=intern%2C.NET&duplicates=1");
    expect(libraryFromParams(Object.fromEntries(new URL(libHref, "http://x").searchParams))).toEqual({
      ...DEFAULT_FILTERS,
      exclude: ["intern", ".NET"],
      showDuplicates: true,
    });
    expect(libraryHref({ showDuplicates: false })).toBe("/jobs");
    expect(libraryFromParams({})).toEqual(DEFAULT_FILTERS);
    expect(searchPortalSchema.parse({ id: "JSEARCH", status: "done", found: 3, next: null, message: null })).toMatchObject({ filtered: 0 });
  });

  it("leaves defaults out of the URL", () => {
    expect(searchHref({ ...EMPTY_QUERY, keywords: "nurse" })).toBe("/jobs?q=nurse");
    // The level (public issue 59): in the address when it's asked for, and read back; "any" is the same as none.
    expect(searchHref({ ...EMPTY_QUERY, keywords: "nurse", experience: "senior" })).toBe("/jobs?q=nurse&level=senior");
    expect(searchHref({ ...EMPTY_QUERY, keywords: "nurse", experience: "any" })).toBe("/jobs?q=nurse");
    expect(queryFromParams({ q: "nurse", level: "senior" })).toMatchObject({ experience: "senior" });
    expect(queryFromParams({ q: "nurse", level: "boss" })).not.toHaveProperty("experience");
    expect(describeSearch({ ...EMPTY_QUERY, keywords: "nurse", experience: "intern" }, "Germany")).toBe("nurse · Germany · Internship");
  });

  it("keeps a range of levels in the URL and the line (E24-6)", () => {
    const range = { ...EMPTY_QUERY, keywords: "nurse", experience: "senior" as const, experienceTo: "lead" as const };
    expect(searchHref(range)).toBe("/jobs?q=nurse&level=senior&levelTo=lead");
    expect(queryFromParams({ q: "nurse", level: "senior", levelTo: "lead" })).toMatchObject({ experience: "senior", experienceTo: "lead" });
    // "Up to" the same level, or without a level, is no range.
    expect(queryFromParams({ q: "nurse", level: "senior", levelTo: "senior" })).not.toHaveProperty("experienceTo");
    expect(queryFromParams({ q: "nurse", levelTo: "lead" })).not.toHaveProperty("experienceTo");
    expect(describeSearch(range, "Germany")).toMatch(/^nurse · Germany · Senior to Lead/);
    // Either way round.
    expect(experienceRangeAskedFor({ experience: "lead", experienceTo: "mid" })).toEqual(["mid", "senior", "lead"]);
    expect(experienceRangeAskedFor({ experience: "any", experienceTo: "lead" })).toBeNull();
  });

  it("reads the view from the URL (E14-7)", () => {
    expect(viewFromParams({ view: "saved" })).toBe("saved");
    expect(viewFromParams({ view: "dismissed" })).toBe("dismissed");
    expect(viewFromParams({ view: "other" })).toBe("search");
    expect(viewFromParams({})).toBe("search");
    expect(viewHref("saved")).toBe("/jobs?view=saved");
  });

  it("has no search without keywords", () => {
    expect(queryFromParams({})).toBeNull();
    expect(queryFromParams({ q: "  ", where: "Berlin" })).toBeNull();
  });

  it("falls back to defaults for values it doesn't know", () => {
    expect(queryFromParams({ q: ["designer", "other"], radius: "33", posted: "year", country: "Germany", remote: "yes" })).toEqual({
      ...EMPTY_QUERY,
      keywords: "designer",
    });
  });

  it("validates a search from the screen", () => {
    expect(searchQuerySchema.parse({ ...EMPTY_QUERY, keywords: " designer ", country: "DE" })).toMatchObject({ keywords: "designer", country: "de" });
    expect(searchQuerySchema.safeParse({ ...EMPTY_QUERY, radiusKm: 30 }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ ...EMPTY_QUERY, country: "deu" }).success).toBe(false);
  });
});

describe("a search in a line", () => {
  it("names the radius only for a source that has one", () => {
    const query = { ...EMPTY_QUERY, keywords: "product designer", place: "Hamburg", country: "de", remoteOnly: true, postedWithin: "week" as const };
    expect(describeSearch(query, "Germany")).toBe("product designer · Hamburg, 25 km · Remote only · Past week");
    expect(describeSearch(query, "Germany", "ADZUNA")).toBe("product designer · Hamburg, 25 km · Remote only · Past week");
    expect(describeSearch(query, "Germany", "FREEHIRE")).toBe("product designer · Hamburg · Remote only · Past week");
    expect(describeSearch({ ...query, place: "" }, "Germany", "FREEHIRE")).toBe("product designer · Germany · Remote only · Past week");
  });
});

describe("postings", () => {
  const posting = {
    source: "JSEARCH" as const,
    externalId: "abc",
    title: "UX Researcher",
    company: "Northwind Studio",
    place: "Berlin",
    remote: true,
    salary: "EUR 60,000 a year",
    postedAt: null,
    url: "https://jobs.example/1",
    via: "Indeed",
    description: "  We're looking for a researcher.  ",
    complete: true,
  };

  it("lays a posting out as New application gets it", () => {
    expect(postingText(posting)).toBe("Northwind Studio: UX Researcher\n\nBerlin · Remote · EUR 60,000 a year\n\nWe're looking for a researcher.");
    expect(postingText({ ...posting, company: "", place: "", remote: false, salary: "" })).toBe("UX Researcher\n\nWe're looking for a researcher.");
  });

  it("keys postings by source and id", () => {
    expect(postingKey(posting)).toBe("JSEARCH:abc");
  });

  it("checks postings sent back from the screen", () => {
    expect(foundPostingSchema.parse(posting)).toEqual(posting);
    expect(foundPostingSchema.parse({ ...posting, url: "" }).url).toBe("");
    // A stored id from a source that's no longer listed still reads back (#269); one that isn't an id doesn't.
    expect(foundPostingSchema.safeParse({ ...posting, source: "MONSTER" }).success).toBe(true);
    expect(foundPostingSchema.safeParse({ ...posting, source: "monster board" }).success).toBe(false);
    expect(foundPostingSchema.safeParse({ ...posting, url: "javascript:alert(1)" }).success).toBe(false);
  });

  it("picks the role to search for first", () => {
    const role = (name: string, span: Partial<{ current: boolean; startYear: number; endYear: number; endMonth: number }>) => ({
      role: name,
      current: false,
      startYear: null,
      startMonth: null,
      endYear: null,
      endMonth: null,
      ...span,
    });
    expect(latestRole([role("Designer", { startYear: 2018, endYear: 2021 }), role("Lead Designer", { current: true, startYear: 2021 })])).toBe("Lead Designer");
    expect(latestRole([role("Junior", { endYear: 2019, endMonth: 3 }), role("Senior", { endYear: 2019, endMonth: 9 }), role(" ", { current: true })])).toBe("Senior");
    expect(latestRole([role("Older", { startYear: 2010 }), role("Newer", { startYear: 2015 })])).toBe("Newer");
    expect(latestRole([])).toBe("");
  });

  it("starts the first search from the profile", () => {
    expect(defaultSearch({ role: " Product Designer ", city: "Hamburg", country: "Deutschland" })).toEqual({
      ...EMPTY_QUERY,
      keywords: "Product Designer",
      place: "Hamburg",
      country: "de",
    });
    expect(defaultSearch({ role: "", city: "", country: "" })).toEqual(EMPTY_QUERY);
  });

  it("says how long ago a posting went up", () => {
    const now = new Date("2026-10-03T12:00:00Z");
    expect(postedAgo(null, now)).toBe("");
    expect(postedAgo("2026-10-03T01:00:00Z", now)).toBe("Today");
    expect(postedAgo("2026-10-04T01:00:00Z", now)).toBe("Today");
    expect(postedAgo("2026-10-02T23:00:00Z", now)).toBe("Yesterday");
    expect(postedAgo("2026-09-28T00:00:00Z", now)).toBe("5 days ago");
    expect(postedAgo("2026-09-24T00:00:00Z", now)).toBe("1 week ago");
    expect(postedAgo("2026-09-10T00:00:00Z", now)).toBe("3 weeks ago");
    expect(postedAgo("2026-08-01T00:00:00Z", now)).toBe("1 Aug");
    expect(postedAgo("2025-08-01T00:00:00Z", now)).toBe("1 Aug 2025");
  });

  it("reduces links to what identifies the page without dropping job ID query params", () => {
    expect(linkKey("https://www.linkedin.com/jobs/view/123/?trackingId=abc&refId=x&utm_source=google")).toBe("linkedin.com/jobs/view/123");
    expect(linkKey("https://de.indeed.com/viewjob?from=serp&jk=abc123")).toBe("de.indeed.com/viewjob?jk=abc123");
    expect(linkKey("https://jobs.example/a?b=2&a=1#apply")).toBe("jobs.example/a?a=1&b=2");
    expect(linkKey("not a link")).toBe("");
    expect(linkKey("javascript:alert(1)")).toBe("");

    // Different job-ID query params must NOT collide.
    expect(linkKey("https://de.indeed.com/viewjob?jk=111")).not.toBe(linkKey("https://de.indeed.com/viewjob?jk=222"));
    expect(linkKey("https://boards.greenhouse.io/acme/jobs?gh_jid=101")).not.toBe(linkKey("https://boards.greenhouse.io/acme/jobs?gh_jid=202"));
    expect(linkKey("https://careers.acme.example/apply?jobId=eng-1")).not.toBe(linkKey("https://careers.acme.example/apply?jobId=eng-2"));
    expect(linkKey("https://careers.acme.example/apply?job_id=eng-1")).not.toBe(linkKey("https://careers.acme.example/apply?job_id=eng-2"));
    expect(linkKey("https://jobs.ashbyhq.com/acme?ashby_jid=abc")).not.toBe(linkKey("https://jobs.ashbyhq.com/acme?ashby_jid=def"));
    expect(linkKey("https://www.linkedin.com/jobs/collections/?currentJobId=111")).not.toBe(linkKey("https://www.linkedin.com/jobs/collections/?currentJobId=222"));
    expect(linkKey("https://careers.acme.example/job?id=1")).not.toBe(linkKey("https://careers.acme.example/job?id=2"));

    // Tracking-only differences, host casing, www., trailing slashes, fragments, and param ordering MUST collide.
    expect(linkKey("HTTPS://WWW.Jobs.Lever.co/northwind/abc/?lever-source=Indeed&lever-via=board&utm_medium=cpc#apply")).toBe(
      linkKey("https://jobs.lever.co/northwind/abc?fbclid=123&gclid=456&msclkid=789&mc_cid=1&mc_eid=2&ref=home&trk=xyz"),
    );
    expect(linkKey("https://boards.greenhouse.io/northwind/jobs/42/?gh_src=linkedin&src=board&source=feed&campaign=q4")).toBe(
      linkKey("https://boards.greenhouse.io/northwind/jobs/42"),
    );
    expect(linkKey("https://de.indeed.com/viewjob?jk=abc123&ref=serp&utm_campaign=fall")).toBe(
      linkKey("https://de.indeed.com/viewjob?jk=abc123&trackingId=999"),
    );
  });

  it("keeps only web links", () => {
    expect(safeLink(" https://jobs.example/a?b=1 ")).toBe("https://jobs.example/a?b=1");
    expect(safeLink("http://jobs.example")).toBe("http://jobs.example/");
    expect(safeLink("javascript:alert(1)")).toBe("");
    expect(safeLink("not a link")).toBe("");
    expect(safeLink(null)).toBe("");
  });
});

describe("countries", () => {
  it("names countries in English", () => {
    expect(countryName("de")).toBe("Germany");
    expect(countryName("GB")).toBe("United Kingdom");
    expect(countryName("")).toBe("");
    expect(COUNTRIES.find((country) => country.code === "at")?.name).toBe("Austria");
    expect(COUNTRIES[0].name.localeCompare(COUNTRIES[1].name)).toBeLessThan(0);
  });

  it.each([
    ["Germany", "de"],
    ["Deutschland", "de"],
    ["  österreich ", "at"],
    ["DE", "de"],
    ["USA", "us"],
    ["United States", "us"],
    ["UK", "gb"],
    ["The Netherlands", "nl"],
    ["Schweiz", "ch"],
    ["Atlantis", ""],
    ["", ""],
  ])("matches %j to %j", (text, code) => {
    expect(countryCodeFor(text)).toBe(code);
  });
});

describe("errors", () => {
  it("words each problem for the screen", () => {
    expect(jobSearchError("no-key", "ADZUNA").message).toBe("Add your Adzuna app ID and key in Settings → Job search first.");
    expect(jobSearchError("no-key", "JSEARCH").message).toBe("Add your JSearch key in Settings → Job search first.");
    expect(jobSearchError("quota", "JSEARCH").message).toBe("You've used up your JSearch searches for this month. Try again then, or move to a bigger plan.");
    expect(jobSearchError("quota", "ARBEITSAGENTUR").message).toBe("Bundesagentur für Arbeit is limiting searches right now. Wait a minute and try again.");
    expect(jobSearchError("country", "ADZUNA", { country: "jp" }).message).toBe(
      "Adzuna doesn't list jobs in Japan. Choose another country, or another source in Settings → Job search.",
    );
    expect(jobSearchError("changed", "ARBEITSAGENTUR").message).toMatch(/^The Arbeitsagentur's job search has changed/);
    expect(jobSearchError("key", "JSEARCH", { detail: "HTTP 401" }).detail).toBe("JSEARCH: HTTP 401");
  });
});

describe("cache", () => {
  it("keeps answers for half an hour", () => {
    clearJobSearchCache();
    remember("a", { page: 1 }, 1000);
    expect(cached("a", 1000 + CACHE_TTL_MS - 1)).toEqual({ page: 1 });
    expect(cached("a", 1000 + CACHE_TTL_MS)).toBeUndefined();
    expect(cached("a", 1000)).toBeUndefined();
  });

  it("drops the oldest answers past 200", () => {
    clearJobSearchCache();
    for (let index = 0; index < 201; index++) remember(`k${index}`, index, 0);
    expect(cached("k0", 1)).toBeUndefined();
    expect(cached("k1", 1)).toBe(1);
    expect(cached("k200", 1)).toBe(200);
  });
});
