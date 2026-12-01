import "server-only";

import { keyGuardedFetch } from "@/lib/ai/providers/guarded-fetch";
import { APOLLO_KEY, decryptSecret, HUNTER_KEY } from "@/lib/secrets";
import type { SettingsData } from "@/lib/settings";

import { normaliseEmail } from "./find-contacts";

/**
 * Bring-your-own-key (BYOK) recruiter contact providers (Feature 5).
 * Only calls documented public APIs (Hunter v2 domain-search, Apollo v1
 * mixed_people/api_search); never scrapes behind logins.
 */

export type ByokContact = {
  name: string;
  role: string;
  email: string;
  company: string;
  source: "hunter" | "apollo";
  sourceUrl: string;
  confidence: "found" | "guess";
  domain: string;
};

export type ByokProvider = {
  id: "hunter" | "apollo";
  name: string;
  settingsKey: "hunterKeyEnc" | "apolloKeyEnc";
  lookup(key: string, input: { domain: string }, signal?: AbortSignal): Promise<ByokContact[]>;
};

const REQUEST_TIMEOUT_MS = 5_000;

function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

type HunterResponse = {
  data?: {
    organization?: string | null;
    emails?: Array<{
      value?: string | null;
      source_type?: string | null;
      first_name?: string | null;
      last_name?: string | null;
      position?: string | null;
    }> | null;
  } | null;
};

type ApolloResponse = {
  people?: Array<{
    first_name?: string | null;
    last_name?: string | null;
    name?: string | null;
    title?: string | null;
    email?: string | null;
    organization?: { name?: string | null } | null;
  }> | null;
};

export const hunterProvider: ByokProvider = {
  id: "hunter",
  name: "Hunter",
  settingsKey: "hunterKeyEnc",
  async lookup(key, { domain }, signal) {
    const url = new URL("https://api.hunter.io/v2/domain-search");
    url.searchParams.set("domain", domain);
    url.searchParams.set("api_key", key);

    const response = await keyGuardedFetch(fetch)(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: requestSignal(signal),
    });
    if (!response.ok) {
      throw new Error(`Hunter API error (${response.status})`);
    }
    const payload = (await response.json()) as HunterResponse;
    const org = payload.data?.organization?.trim() ?? "";
    const emails = payload.data?.emails ?? [];
    const results: ByokContact[] = [];
    for (const item of emails) {
      const email = item.value ? normaliseEmail(item.value) : "";
      if (!email || !email.includes("@")) continue;
      const name = [item.first_name?.trim(), item.last_name?.trim()].filter(Boolean).join(" ");
      const isGuess = item.source_type === "generated";
      results.push({
        name,
        role: item.position?.trim() ?? "",
        email,
        company: org,
        source: "hunter",
        sourceUrl: isGuess ? "" : "https://hunter.io",
        confidence: isGuess ? "guess" : "found",
        domain,
      });
    }
    return results;
  },
};

export const apolloProvider: ByokProvider = {
  id: "apollo",
  name: "Apollo",
  settingsKey: "apolloKeyEnc",
  async lookup(key, { domain }, signal) {
    const response = await keyGuardedFetch(fetch)("https://api.apollo.io/api/v1/mixed_people/api_search", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Api-Key": key,
      },
      body: JSON.stringify({
        q_organization_domains_list: [domain],
        per_page: 10,
      }),
      signal: requestSignal(signal),
    });
    if (!response.ok) {
      throw new Error(`Apollo API error (${response.status})`);
    }
    const payload = (await response.json()) as ApolloResponse;
    const people = payload.people ?? [];
    const results: ByokContact[] = [];
    for (const person of people) {
      const email = person.email ? normaliseEmail(person.email) : "";
      if (!email || !email.includes("@") || email.startsWith("email_not_unlocked@")) continue;
      const name = person.name?.trim() || [person.first_name?.trim(), person.last_name?.trim()].filter(Boolean).join(" ");
      results.push({
        name,
        role: person.title?.trim() ?? "",
        email,
        company: person.organization?.name?.trim() ?? "",
        source: "apollo",
        sourceUrl: "https://app.apollo.io",
        confidence: "found",
        domain,
      });
    }
    return results;
  },
};

export const BYOK_PROVIDERS: readonly ByokProvider[] = [hunterProvider, apolloProvider];

function tryDecrypt(kind: typeof HUNTER_KEY | typeof APOLLO_KEY, stored: string | null): string | null {
  if (!stored) return null;
  try {
    return decryptSecret(kind, stored);
  } catch {
    return null;
  }
}

export function loadByokKeys(settings: Pick<SettingsData, "hunterKeyEnc" | "apolloKeyEnc">): Record<"hunter" | "apollo", string | null> {
  return {
    hunter: tryDecrypt(HUNTER_KEY, settings.hunterKeyEnc),
    apollo: tryDecrypt(APOLLO_KEY, settings.apolloKeyEnc),
  };
}
