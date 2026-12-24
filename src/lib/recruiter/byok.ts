import "server-only";

import { keyGuardedFetch } from "@/lib/ai/providers/guarded-fetch";
import { APOLLO_KEY, decryptSecret, HUNTER_KEY } from "@/lib/secrets";
import type { SettingsData } from "@/lib/settings";
import { emailOnDomain } from "@/lib/startups/text";

import { normaliseEmail } from "./find-contacts";

/**
 * Bring-your-own-key (BYOK) recruiter contact providers (Feature 5).
 * Only calls documented public APIs (Hunter v2 domain-search); never scrapes
 * behind logins. Apollo isn't called: its people search never returns email
 * addresses, so it can't produce a contact.
 */

type ByokContact = {
  name: string;
  role: string;
  email: string;
  company: string;
  source: "hunter";
  sourceUrl: string;
  confidence: "found" | "guess";
  domain: string;
};

export type ByokProvider = {
  id: "hunter";
  name: string;
  settingsKey: "hunterKeyEnc";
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
      /** "found" (seen on a public page) or "inferred" (worked out from a name and the company's pattern). */
      provenance?: string | null;
      sources?: Array<{ uri?: string | null }> | null;
      first_name?: string | null;
      last_name?: string | null;
      position?: string | null;
    }> | null;
  } | null;
};

/** The first page Hunter says it saw the address on, or "" when it names none. */
function firstWebSource(sources: Array<{ uri?: string | null }> | null | undefined): string {
  for (const source of sources ?? []) {
    const uri = source?.uri?.trim() ?? "";
    if (URL.canParse(uri) && /^https?:$/.test(new URL(uri).protocol)) return uri;
  }
  return "";
}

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
      // An address on another domain isn't this employer's.
      if (!emailOnDomain(email, domain)) continue;
      const name = [item.first_name?.trim(), item.last_name?.trim()].filter(Boolean).join(" ");
      // Anything but "found", including values Hunter adds later, is a guess.
      const isFound = item.provenance === "found";
      results.push({
        name,
        role: item.position?.trim() ?? "",
        email,
        company: org,
        source: "hunter",
        sourceUrl: isFound ? firstWebSource(item.sources) : "",
        confidence: isFound ? "found" : "guess",
        domain,
      });
    }
    return results;
  },
};

export const BYOK_PROVIDERS: readonly ByokProvider[] = [hunterProvider];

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
