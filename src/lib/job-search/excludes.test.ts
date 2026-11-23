import { describe, expect, it } from "vitest";

import {
  compileExcludes,
  excludeKeywordsSchema,
  filterExcludedPostings,
  matchesExcluded,
  MAX_EXCLUDE_TERM_LENGTH,
  MAX_EXCLUDE_TERMS,
  MAX_EXCLUDE_TOTAL_LENGTH,
  parseExcludeInput,
  parseExcludeParam,
  tokenizeExcludeTerm,
  validateExcludeKeywords,
  type ExcludablePosting,
} from "./excludes";

const posting = (overrides: Partial<ExcludablePosting> = {}): ExcludablePosting => ({
  title: "Product Designer",
  company: "Northwind",
  place: "Berlin",
  description: "Design calm interfaces.",
  ...overrides,
});

describe("symbol-preserving token-boundary matching", () => {
  it("matches java as a whole token without falsely matching JavaScript", () => {
    expect(matchesExcluded(posting({ title: "Java Developer" }), ["java"])).toBe(true);
    expect(matchesExcluded(posting({ title: "Senior Java/Kotlin Engineer" }), ["java"])).toBe(true);
    expect(matchesExcluded(posting({ title: "JavaScript Engineer" }), ["java"])).toBe(false);
    expect(matchesExcluded(posting({ description: "Modern JavaScript and TypeScript." }), ["java"])).toBe(false);
    expect(matchesExcluded(posting({ title: "JavaScript Engineer" }), ["javascript"])).toBe(true);
  });

  it("keeps C++, C#, and Series C / C distinct", () => {
    expect(matchesExcluded(posting({ title: "C++ Engineer" }), ["c++"])).toBe(true);
    expect(matchesExcluded(posting({ description: "Systems programming (C++) and Rust." }), ["c++"])).toBe(true);
    expect(matchesExcluded(posting({ title: "We use C++." }), ["C++"])).toBe(true);
    expect(matchesExcluded(posting({ title: "C# Developer" }), ["c++"])).toBe(false);
    expect(matchesExcluded(posting({ description: "Series C funded startup." }), ["c++"])).toBe(false);
    expect(matchesExcluded(posting({ title: "Embedded C Developer" }), ["c++"])).toBe(false);

    expect(matchesExcluded(posting({ title: "C# Developer" }), ["c#"])).toBe(true);
    expect(matchesExcluded(posting({ title: "C#.NET Backend Engineer" }), ["c#"])).toBe(true);
    expect(matchesExcluded(posting({ title: "C++ Engineer" }), ["c#"])).toBe(false);
    expect(matchesExcluded(posting({ description: "Series C funded startup." }), ["c#"])).toBe(false);
  });

  it("matches .NET and ASP.NET without matching net salary or internet", () => {
    expect(matchesExcluded(posting({ title: ".NET Developer" }), [".net"])).toBe(true);
    expect(matchesExcluded(posting({ title: "Senior ASP.NET Engineer" }), [".NET"])).toBe(true);
    expect(matchesExcluded(posting({ description: "Experience with C#.NET Core." }), [".net"])).toBe(true);
    expect(matchesExcluded(posting({ description: "Work in .NET!" }), [".net"])).toBe(true);
    expect(matchesExcluded(posting({ description: "Competitive net salary and benefits." }), [".net"])).toBe(false);
    expect(matchesExcluded(posting({ description: "High-speed internet stipend." }), [".net"])).toBe(false);
    expect(matchesExcluded(posting({ description: "salary..net" }), [".net"])).toBe(false);
  });

  it("handles dotted compound names like Node.js cleanly", () => {
    expect(matchesExcluded(posting({ title: "Node.js Engineer" }), ["node.js"])).toBe(true);
    expect(matchesExcluded(posting({ title: "Node Engineer" }), ["node.js"])).toBe(false);
    expect(matchesExcluded(posting({ title: "Node.js Engineer" }), ["node"])).toBe(true);
    expect(matchesExcluded(posting({ title: "Node Engineer" }), ["node"])).toBe(true);
    expect(matchesExcluded(posting({ title: "Nodes Platform" }), ["node"])).toBe(false);
  });

  it("matches multi-word phrases as contiguous token sequences only", () => {
    expect(matchesExcluded(posting({ title: "Senior Manager, Engineering" }), ["senior manager"])).toBe(true);
    expect(matchesExcluded(posting({ description: "Unpaid internship in Berlin." }), ["unpaid internship"])).toBe(true);
    expect(matchesExcluded(posting({ title: "Senior Engineering Manager" }), ["senior manager"])).toBe(false);
    expect(matchesExcluded(posting({ title: "Manager Senior" }), ["senior manager"])).toBe(false);
    expect(matchesExcluded(posting({ title: "Senior", company: "Manager Inc" }), ["senior manager"])).toBe(false);
  });

  it("is case- and accent-insensitive across title, company, place, and description", () => {
    expect(matchesExcluded(posting({ place: "Büro München" }), ["buro"])).toBe(true);
    expect(matchesExcluded(posting({ place: "München" }), ["munchen"])).toBe(true);
    expect(matchesExcluded(posting({ company: "Acme Staffing GmbH" }), ["staffing"])).toBe(true);
    expect(matchesExcluded(posting({ description: "Requires active security clearance." }), ["security clearance"])).toBe(true);
  });

  it("is ReDoS-safe and handles regex metacharacters as literal characters", () => {
    const compiled = compileExcludes(["c++", "node.js", "a+b", "(test)"]);
    expect(compiled).toEqual([["c++"], ["node.js"], ["a+b"], ["test"]]);
    expect(tokenizeExcludeTerm("---")).toEqual([]);
    expect(matchesExcluded(posting({ title: "C++" }), ["a".repeat(50)])).toBe(false);
  });

  it("filters posting arrays and reports filtered counts", () => {
    const items = [
      posting({ title: "Product Designer" }),
      posting({ title: "Java Developer" }),
      posting({ title: "C++ Engineer" }),
      posting({ title: "JavaScript Engineer" }),
    ];
    const result = filterExcludedPostings(items, ["java", "C++"]);
    expect(result.filtered).toBe(2);
    expect(result.kept.map((p) => p.title)).toEqual(["Product Designer", "JavaScript Engineer"]);
  });
});

describe("exclude keyword validation and parsing", () => {
  it("trims, collapses whitespace, and deduplicates case-insensitively", () => {
    expect(validateExcludeKeywords(["  senior   manager ", "Senior Manager", "C++"])).toEqual({
      ok: true,
      terms: ["senior manager", "C++"],
    });
  });

  it("enforces term count, per-term length, and total character limits", () => {
    const twentyFive = Array.from({ length: MAX_EXCLUDE_TERMS }, (_, i) => `term${i}`);
    expect(validateExcludeKeywords(twentyFive).ok).toBe(true);

    const twentySix = Array.from({ length: MAX_EXCLUDE_TERMS + 1 }, (_, i) => `term${i}`);
    expect(validateExcludeKeywords(twentySix)).toEqual({
      ok: false,
      error: "Use at most 25 exclude keywords. Remove extra terms and try again.",
    });

    const fiftyChars = "a".repeat(MAX_EXCLUDE_TERM_LENGTH);
    expect(validateExcludeKeywords([fiftyChars]).ok).toBe(true);

    const fiftyOneChars = "a".repeat(MAX_EXCLUDE_TERM_LENGTH + 1);
    expect(validateExcludeKeywords([fiftyOneChars])).toEqual({
      ok: false,
      error: "Each exclude keyword can be at most 50 characters. Shorten it and try again.",
    });

    // 25 terms of 45 chars = 1125 chars (> 1000 limit)
    const tooLongTotal = Array.from({ length: 25 }, (_, i) => `${String(i).padStart(2, "0")}${"x".repeat(43)}`);
    expect(tooLongTotal.reduce((s, t) => s + t.length, 0)).toBeGreaterThan(MAX_EXCLUDE_TOTAL_LENGTH);
    expect(validateExcludeKeywords(tooLongTotal)).toEqual({
      ok: false,
      error: "Exclude keywords can total at most 1,000 characters. Shorten or remove some terms.",
    });
  });

  it("rejects empty or punctuation-only entries via schema and validator", () => {
    expect(validateExcludeKeywords([""])).toEqual({
      ok: false,
      error: "Exclude keywords cannot be empty. Remove blank entries or enter a word or phrase.",
    });
    expect(validateExcludeKeywords(["+++"])).toEqual({
      ok: false,
      error: "Exclude keywords must include a letter or number. Edit or remove invalid entries.",
    });
    expect(excludeKeywordsSchema.safeParse(["   "]).success).toBe(false);
    expect(excludeKeywordsSchema.parse([" senior manager ", "C++"])).toEqual(["senior manager", "C++"]);
  });

  it("splits comma/newline input without splitting on spaces", () => {
    expect(parseExcludeInput("senior manager, unpaid internship, C++")).toEqual({
      ok: true,
      terms: ["senior manager", "unpaid internship", "C++"],
    });
    expect(parseExcludeInput("senior manager\n.NET", ["C++"])).toEqual({
      ok: true,
      terms: ["C++", "senior manager", ".NET"],
    });
    expect(parseExcludeInput("   ")).toEqual({
      ok: false,
      error: "Exclude keywords cannot be empty. Enter a word or phrase.",
    });
  });

  it("leniently parses URL parameters while dropping invalid entries", () => {
    expect(parseExcludeParam("senior manager, , +++, C++, c++, " + "x".repeat(51))).toEqual([
      "senior manager",
      "C++",
    ]);
    expect(parseExcludeParam(undefined)).toEqual([]);
  });
});
