import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "a".repeat(32) } }));

import { json, stubFetch } from "@/lib/ai/test-http";
import { APOLLO_KEY, encryptSecret, HUNTER_KEY } from "@/lib/secrets";

import { apolloProvider, hunterProvider, loadByokKeys } from "./byok";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("hunterProvider", () => {
  it("calls Hunter v2 domain-search and maps found vs generated contacts", async () => {
    const requests = stubFetch(() =>
      json({
        data: {
          domain: "acme.de",
          organization: "Acme GmbH",
          emails: [
            { value: "Jane.Doe@acme.de", first_name: "Jane", last_name: "Doe", position: "Recruiter", source_type: "found" },
            { value: "max.m@acme.de", first_name: "Max", last_name: "Mustermann", position: "HR", source_type: "generated" },
            { value: null },
          ],
        },
      }),
    );

    const contacts = await hunterProvider.lookup("hunter-secret-123", { domain: "acme.de" });
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("GET");
    expect(requests[0].url.origin + requests[0].url.pathname).toBe("https://api.hunter.io/v2/domain-search");
    expect(requests[0].url.searchParams.get("domain")).toBe("acme.de");
    expect(requests[0].url.searchParams.get("api_key")).toBe("hunter-secret-123");
    expect(contacts).toEqual([
      { name: "Jane Doe", role: "Recruiter", email: "jane.doe@acme.de", company: "Acme GmbH", source: "hunter", sourceUrl: "https://hunter.io", confidence: "found", domain: "acme.de" },
      { name: "Max Mustermann", role: "HR", email: "max.m@acme.de", company: "Acme GmbH", source: "hunter", sourceUrl: "", confidence: "guess", domain: "acme.de" },
    ]);
  });

  it("throws without leaking the API key on HTTP errors", async () => {
    stubFetch(() => json({ errors: [{ details: "Invalid key" }] }, { status: 401 }));
    await expect(hunterProvider.lookup("hunter-secret-123", { domain: "acme.de" })).rejects.toThrow("Hunter API error (401)");
  });
});

describe("apolloProvider", () => {
  it("calls Apollo v1 mixed_people/api_search with X-Api-Key and filters placeholder emails", async () => {
    const requests = stubFetch(() =>
      json({
        people: [
          { name: "Clara Weber", title: "Talent Acquisition Lead", email: "Clara@acme.de", organization: { name: "Acme GmbH" } },
          { first_name: "Locked", last_name: "Person", title: "CTO", email: "email_not_unlocked@acme.de" },
          { first_name: "No", last_name: "Email", email: null },
        ],
      }),
    );

    const contacts = await apolloProvider.lookup("apollo-secret-456", { domain: "acme.de" });
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("POST");
    expect(requests[0].url.toString()).toBe("https://api.apollo.io/api/v1/mixed_people/api_search");
    expect(requests[0].headers.get("x-api-key")).toBe("apollo-secret-456");
    expect(requests[0].body).toEqual({ q_organization_domains_list: ["acme.de"], per_page: 10 });
    expect(contacts).toEqual([
      { name: "Clara Weber", role: "Talent Acquisition Lead", email: "clara@acme.de", company: "Acme GmbH", source: "apollo", sourceUrl: "https://app.apollo.io", confidence: "found", domain: "acme.de" },
    ]);
  });

  it("throws without leaking the API key on HTTP errors", async () => {
    stubFetch(() => json({ error: "rate limit" }, { status: 429 }));
    await expect(apolloProvider.lookup("apollo-secret-456", { domain: "acme.de" })).rejects.toThrow("Apollo API error (429)");
  });
});

describe("loadByokKeys", () => {
  it("decrypts valid keys and returns null for missing or unreadable ones", () => {
    const keys = loadByokKeys({
      hunterKeyEnc: encryptSecret(HUNTER_KEY, "h-key"),
      apolloKeyEnc: "v1.invalid.ciphertext",
    });
    expect(keys).toEqual({ hunter: "h-key", apollo: null });

    const both = loadByokKeys({
      hunterKeyEnc: null,
      apolloKeyEnc: encryptSecret(APOLLO_KEY, "a-key"),
    });
    expect(both).toEqual({ hunter: null, apollo: "a-key" });
  });
});
