import { describe, expect, it } from "vitest";

import { guessEmailPatterns } from "./patterns";

describe("guessEmailPatterns", () => {
  it("generates common corporate patterns from names and transliterates umlauts", () => {
    const guesses = guessEmailPatterns("Acme.DE", ["Jürgen Müller"]);
    expect(guesses.slice(0, 6)).toEqual([
      "juergen.mueller@acme.de",
      "jmueller@acme.de",
      "j.mueller@acme.de",
      "juergen_mueller@acme.de",
      "juergenmueller@acme.de",
      "juergen@acme.de",
    ]);
    expect(guesses).toContain("jobs@acme.de");
  });

  it("falls back to generic recruiting addresses when no multi-word names are given", () => {
    expect(guessEmailPatterns("acme.com", ["", "Single"])).toEqual([
      "jobs@acme.com",
      "careers@acme.com",
      "recruiting@acme.com",
      "talent@acme.com",
      "hr@acme.com",
    ]);
  });

  it("caps guesses at 16 and rejects invalid domains", () => {
    expect(guessEmailPatterns("localhost", ["Jane Doe"])).toEqual([]);
    const many = guessEmailPatterns("acme.com", ["Jane Doe", "Max Mustermann", "Anna Schmidt"]);
    expect(many.length).toBeLessThanOrEqual(16);
    expect(new Set(many).size).toBe(many.length);
  });
});
