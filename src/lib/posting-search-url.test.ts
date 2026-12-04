import { describe, expect, it } from "vitest";

import { postingSearchUrl } from "./posting-search-url";

describe("postingSearchUrl", () => {
  it("builds a Google search URL with quoted title and company plus place", () => {
    const url = postingSearchUrl({
      title: "Senior Frontend Engineer",
      company: "Acme Corp",
      place: "Berlin",
    });
    expect(url).toBe("https://www.google.com/search?q=%22Senior+Frontend+Engineer%22+%22Acme+Corp%22+Berlin");
  });

  it("omits place when missing or blank", () => {
    const url = postingSearchUrl({
      title: "Backend Engineer",
      company: "Example GmbH",
      place: "   ",
    });
    expect(url).toBe("https://www.google.com/search?q=%22Backend+Engineer%22+%22Example+GmbH%22");
  });

  it("handles missing company or missing title sensibly", () => {
    expect(postingSearchUrl({ title: "Product Designer", company: null })).toBe(
      "https://www.google.com/search?q=%22Product+Designer%22",
    );
    expect(postingSearchUrl({ title: "", company: "OpenAI", place: "London" })).toBe(
      "https://www.google.com/search?q=%22OpenAI%22+London",
    );
  });

  it("returns null when nothing is known", () => {
    expect(postingSearchUrl({})).toBeNull();
    expect(postingSearchUrl({ title: "  ", company: "", place: null })).toBeNull();
  });

  it("encodes special characters, quotes, and non-ASCII text", () => {
    const url = postingSearchUrl({
      title: 'C++ & C# "Lead" Développeur',
      company: "Société Générale",
      place: "تونس",
    });
    expect(url).not.toBeNull();
    const parsed = new URL(url!);
    expect(parsed.origin).toBe("https://www.google.com");
    expect(parsed.pathname).toBe("/search");
    expect(parsed.searchParams.get("q")).toBe('"C++ & C# Lead Développeur" "Société Générale" تونس');
  });

  it("strips embedded double quotes in title and company so phrase quoting stays balanced", () => {
    const url = postingSearchUrl({
      title: 'Senior "Staff" Engineer',
      company: 'Acme "Tech" Corp',
      place: "Berlin",
    });
    expect(url).not.toBeNull();
    const parsed = new URL(url!);
    expect(parsed.searchParams.get("q")).toBe('"Senior Staff Engineer" "Acme Tech Corp" Berlin');
  });
});
