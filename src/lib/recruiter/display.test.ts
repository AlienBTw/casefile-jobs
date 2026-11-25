import { describe, expect, it } from "vitest";

import { contactDisplayName, isGeneralInboxEmail } from "./display";

describe("isGeneralInboxEmail", () => {
  it.each([
    "jobs@acme.de",
    "careers@acme.de",
    "hr@acme.de",
    "recruiting@acme.de",
    "talent@acme.de",
    "hiring@acme.de",
    "info@acme.de",
    "contact@acme.de",
    "talent-acquisition@acme.de",
    "people.ops@acme.de",
    "JOBS@acme.de",
  ])("identifies %s as a general inbox", (email) => {
    expect(isGeneralInboxEmail(email)).toBe(true);
  });

  it.each(["jane.doe@acme.de", "jdoe@acme.de", "max@acme.de", ""])("does not treat %s as a general inbox", (email) => {
    expect(isGeneralInboxEmail(email)).toBe(false);
  });
});

describe("contactDisplayName", () => {
  it("preserves real person names", () => {
    expect(contactDisplayName({ name: "Jane Doe", email: "jane@acme.de" })).toBe("Jane Doe");
    expect(contactDisplayName({ name: "  Max Mustermann  ", email: "jobs@acme.de" })).toBe("Max Mustermann");
  });

  it("labels unnamed role or general inboxes as 'General inbox'", () => {
    expect(contactDisplayName({ name: "", email: "jobs@acme.de" })).toBe("General inbox");
    expect(contactDisplayName({ name: "   ", email: "careers@acme.de" })).toBe("General inbox");
    expect(contactDisplayName({ name: "", email: "hr@acme.de" })).toBe("General inbox");
    expect(contactDisplayName({ name: "", email: "recruiting@acme.de" })).toBe("General inbox");
    expect(contactDisplayName({ name: "", email: "talent@acme.de" })).toBe("General inbox");
    expect(contactDisplayName({ name: "", email: "hiring@acme.de" })).toBe("General inbox");
    expect(contactDisplayName({ name: "", email: "info@acme.de" })).toBe("General inbox");
    expect(contactDisplayName({ name: "", email: "contact@acme.de" })).toBe("General inbox");
  });

  it("labels role/general inboxes with non-person placeholder names as 'General inbox'", () => {
    expect(contactDisplayName({ name: "jobs", email: "jobs@acme.de" })).toBe("General inbox");
    expect(contactDisplayName({ name: "HR Team", email: "hr@acme.de" })).toBe("General inbox");
    expect(contactDisplayName({ name: "Talent Acquisition", email: "talent@acme.de" })).toBe("General inbox");
  });

  it("falls back to mailbox local part for unnamed personal addresses", () => {
    expect(contactDisplayName({ name: "", email: "jane.doe@acme.de" })).toBe("jane.doe");
  });
});
