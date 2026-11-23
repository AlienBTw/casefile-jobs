import { describe, expect, it } from "vitest";

import {
  contactHref,
  displayLink,
  PROFILE_LINK_LABEL_MAX,
  PROFILE_LINK_URL_MAX,
  validateProfileLinkLabel,
  validateProfileLinkUrl,
  webHref,
} from "./web-link";

describe("contactHref (#369)", () => {
  it("writes to an email address and opens a web address", () => {
    expect(contactHref("jane.doe@example.com")).toBe("mailto:jane.doe@example.com");
    expect(contactHref("example.com")).toBe("https://example.com/");
    expect(contactHref("linkedin.com/in/jane-doe")).toBe("https://linkedin.com/in/jane-doe");
    expect(contactHref("https://www.jane.design/work")).toBe("https://www.jane.design/work");
    expect(contactHref("münchen.de")).toBe("https://xn--mnchen-3ya.de/");
  });

  it("leaves a phone number, a place or an age as text", () => {
    for (const item of ["+31 6 1234 5678", "Rotterdam, Netherlands", "Amsterdam", "Age 34", "St. Gallen", "Washington D.C.", ""]) {
      expect(contactHref(item)).toBeNull();
    }
  });

  it("never links another scheme", () => {
    expect(contactHref("javascript:alert(1)")).toBeNull();
    expect(webHref("ftp://example.com")).toBeNull();
  });
});

describe("displayLink", () => {
  it("strips scheme, leading www. and trailing slashes", () => {
    expect(displayLink(" https://www.github.com/janedoe/ ")).toBe("github.com/janedoe");
    expect(displayLink("http://example.com/")).toBe("example.com");
    expect(displayLink("linkedin.com/in/jane")).toBe("linkedin.com/in/jane");
  });
});

describe("profile link validation (#87, #140)", () => {
  it("validates labels with trimming and max length", () => {
    expect(validateProfileLinkLabel("  GitHub  ")).toEqual({ ok: true, value: "GitHub" });
    expect(validateProfileLinkLabel("   ")).toMatchObject({ ok: false });
    expect(validateProfileLinkLabel("a".repeat(PROFILE_LINK_LABEL_MAX + 1))).toMatchObject({ ok: false });
  });

  it("accepts http/https and bare domain URLs", () => {
    expect(validateProfileLinkUrl("https://github.com/janedoe")).toEqual({
      ok: true,
      value: "https://github.com/janedoe",
      href: "https://github.com/janedoe",
    });
    expect(validateProfileLinkUrl("http://example.com/work?tab=1#top")).toEqual({
      ok: true,
      value: "http://example.com/work?tab=1#top",
      href: "http://example.com/work?tab=1#top",
    });
    expect(validateProfileLinkUrl("  github.com/janedoe  ")).toEqual({
      ok: true,
      value: "github.com/janedoe",
      href: "https://github.com/janedoe",
    });
  });

  it("rejects dangerous schemes, credentials, spaces, dotless hosts and overlong URLs", () => {
    for (const bad of [
      "",
      "   ",
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "ftp://example.com/file",
      "file:///etc/passwd",
      "https://user:pass@example.com",
      "https://github.com/my profile",
      "localhost:3000",
      "my site",
      "https://example.com/" + "a".repeat(PROFILE_LINK_URL_MAX),
    ]) {
      expect(validateProfileLinkUrl(bad), `expected "${bad}" to be rejected`).toMatchObject({ ok: false });
    }
  });
});
