import { describe, expect, it } from "vitest";

import { recipient } from "./write-email";

describe("recipient", () => {
  it("takes only an address the posting gives in full", () => {
    const posting = "Send your CV to jane.doe@acme.de.com or (mailto:Jobs@acme.de).";
    expect(recipient(null, "jobs@acme.de", posting)).toBe("jobs@acme.de");
    expect(recipient(null, "jane.doe@acme.de.com", posting)).toBe("jane.doe@acme.de.com");
    // Pieces of a printed address are addresses nobody gave.
    expect(recipient("Doe", "doe@acme.de.com", posting)).toBe("");
    expect(recipient(null, "jane.doe@acme.de", posting)).toBe("");
  });
});
