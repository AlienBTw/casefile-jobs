import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "a".repeat(32) } }));

import { json, stubFetch } from "@/lib/ai/test-http";
import { APOLLO_KEY, encryptSecret, HUNTER_KEY } from "@/lib/secrets";

import { BYOK_PROVIDERS, hunterProvider, loadByokKeys } from "./byok";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("hunterProvider", () => {
  it("calls Hunter v2 domain-search and counts only provenance 'found' as found", async () => {
    const requests = stubFetch(() =>
      json({
        data: {
          domain: "acme.de",
          organization: "Acme GmbH",
          emails: [
            {
              value: "Jane.Doe@acme.de",
              first_name: "Jane",
              last_name: "Doe",
              position: "Recruiter",
              provenance: "found",
              sources: [{ uri: "javascript:alert(1)" }, { uri: "not a url" }, { uri: "https://acme.de/team" }],
            },
            { value: "max.m@acme.de", first_name: "Max", last_name: "Mustermann", position: "HR", provenance: "inferred", sources: [{ uri: "https://acme.de/x" }] },
            { value: "later@acme.de", provenance: "something-new" },
            { value: "unsaid@acme.de" },
            { value: "nosource@acme.de", provenance: "found", sources: [] },
            { value: "stranger@elsewhere.com", provenance: "found" },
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
    expect(contacts.slice(0, 2)).toEqual([
      { name: "Jane Doe", role: "Recruiter", email: "jane.doe@acme.de", company: "Acme GmbH", source: "hunter", sourceUrl: "https://acme.de/team", confidence: "found", domain: "acme.de" },
      { name: "Max Mustermann", role: "HR", email: "max.m@acme.de", company: "Acme GmbH", source: "hunter", sourceUrl: "", confidence: "guess", domain: "acme.de" },
    ]);
    expect(contacts.slice(2).map((c) => [c.email, c.confidence, c.sourceUrl])).toEqual([
      ["later@acme.de", "guess", ""],
      ["unsaid@acme.de", "guess", ""],
      ["nosource@acme.de", "found", ""],
    ]);
  });

  it("throws without leaking the API key on HTTP errors", async () => {
    stubFetch(() => json({ errors: [{ details: "Invalid key" }] }, { status: 401 }));
    await expect(hunterProvider.lookup("hunter-secret-123", { domain: "acme.de" })).rejects.toThrow("Hunter API error (401)");
  });
});

describe("BYOK_PROVIDERS", () => {
  it("doesn't call Apollo, whose search never returns email addresses", () => {
    expect(BYOK_PROVIDERS.map((provider) => provider.id)).toEqual(["hunter"]);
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
