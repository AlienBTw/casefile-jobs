// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { explainGroup, offerFromPosting } from "@/lib/posting-groups";
import { postingLines } from "@/lib/scoring/posting-lines";

import { GroupMembers, GroupReasons } from "./group-why";

const description = (company: string) =>
  [
    `${company} is hiring a Product Designer.`,
    "",
    "What you'll do",
    "- Design checkout flows",
    "- Work with research",
    "",
    "What we're looking for",
    "- 5+ years of product design",
    "- Strong prototyping skills in Figma",
  ].join("\n");

/** Scored as the engine does it: a requirement per line, every third one not covered, no skills named. */
const listing = (company: string) =>
  offerFromPosting({
    id: company,
    title: "Product Designer",
    company,
    place: "Amsterdam",
    profileId: "p1",
    description: description(company),
    breakdown: {
      factors: [],
      cap: null,
      requirements: postingLines(description(company)).map((text, index) => ({ text, mustHave: true, covered: index % 3 !== 2, evidence: null, skill: null })),
    },
  });

describe("why three Product Designer listings share a resume", () => {
  it("reads as whole requirements, with no headings, intros or employer names", () => {
    const offers = ["Ledgerly", "Northwind", "Globex"].map(listing);
    const why = explainGroup(offers);
    render(
      <>
        <GroupReasons reasons={why.reasons} />
        <GroupMembers why={why} rows={offers.map((offer) => ({ id: offer.id, label: offer.company }))} />
      </>,
    );

    const items = (name: string) => Array.from(screen.getByRole("list", { name }).children, (item) => item.textContent);
    expect(items("Why they're grouped")).toEqual([
      "All 3 ask for Design checkout flows, Work with research, 5+ years of product design and Strong prototyping skills in Figma.",
      "Their titles name the same role.",
      "None of the titles names a seniority level.",
    ]);
    const lines =
      "Shares Design checkout flows, Work with research, 5+ years of product design, Strong prototyping skills in Figma. " +
      "Your profile doesn't cover Design checkout flows, 5+ years of product design.";
    expect(items("Listings sharing the resume")).toEqual([`Ledgerly${lines}`, `Northwind${lines}`, `Globex${lines}`]);
  });
});
