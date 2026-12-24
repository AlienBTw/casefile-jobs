import { describe, expect, it } from "vitest";

import { extractContacts, normaliseEmail } from "./find-contacts";

describe("normaliseEmail", () => {
  it("strips mailto:, trailing punctuation, whitespace, and lowercases", () => {
    expect(normaliseEmail("  mailto:Jane.Doe@Acme.DE.,  ")).toBe("jane.doe@acme.de");
  });
});

describe("extractContacts", () => {
  it("extracts Name <email> pairs", () => {
    const res = extractContacts("Send your CV to Jane Doe <Jane.Doe@acme.de>.");
    expect(res.contacts).toEqual([{ name: "Jane Doe", email: "jane.doe@acme.de", role: "" }]);
    expect(res.emails).toEqual(["jane.doe@acme.de"]);
  });

  it("extracts action-phrased contacts and role-labelled contacts", () => {
    const text = [
      "Recruiter: Max Mustermann - max.mustermann@example.de",
      "Please reach out to Anna Schmidt at anna@example.de for questions.",
    ].join("\n");
    const res = extractContacts(text);
    expect(res.contacts).toEqual([
      { name: "Max Mustermann", email: "max.mustermann@example.de", role: "Recruiter" },
      { name: "Anna Schmidt", email: "anna@example.de", role: "" },
    ]);
  });

  it("deduplicates by normalised email and prefers entries with a name", () => {
    const text = "Email jobs@acme.de or contact Clara Weber at Clara.Weber@acme.de or clara.weber@acme.de.";
    const res = extractContacts(text);
    expect(res.contacts).toEqual([
      { name: "Clara Weber", email: "clara.weber@acme.de", role: "" },
      { name: "", email: "jobs@acme.de", role: "" },
    ]);
  });

  it("doesn't turn headings, job titles or nearby words into a person's name", () => {
    for (const text of [
      "Our Team <team@acme.de>",
      "Contact Our Team at team@acme.de",
      "Senior Designer jane@acme.de",
      "New York jane@acme.de",
      "Kind Regards, jobs@acme.de",
    ]) {
      expect(extractContacts(text).contacts.map((c) => c.name), text).toEqual([""]);
    }
    // Next to a mailbox spelled like it, a name is still read.
    expect(extractContacts("Jane Doe, jdoe@acme.de").contacts[0]?.name).toBe("Jane Doe");
  });

  it("caps extracted contacts at 25", () => {
    const lines = Array.from({ length: 35 }, (_, i) => `person${i}@acme.de`).join("\n");
    const res = extractContacts(lines);
    expect(res.contacts).toHaveLength(25);
  });

  it("returns empty arrays for blank text", () => {
    expect(extractContacts("   ")).toEqual({ contacts: [], emails: [] });
  });
});
