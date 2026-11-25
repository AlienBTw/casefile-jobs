import { resolveMx } from "node:dns/promises";

import { isPrivateHost } from "@/lib/private-host";

/**
 * Company domain inference and DNS MX verification (Feature 5).
 * Only checks DNS MX records via `node:dns/promises.resolveMx` — never
 * opens SMTP connections or probes individual mailboxes.
 */

const TOP_TLDS = ["de", "com", "io", "co", "net", "org", "uk", "nl", "at", "ch"] as const;

const COMPANY_SUFFIXES =
  /\b(gmbh\s*&\s*co\.?\s*kg|gmbh|ag|e\.k\.|kg|ug|ohg|mbh|ltd|limited|llc|inc|incorporated|corp|corporation|group|technologies|technology|bv|sarl|sas|se|plc)\b/gi;

/** Job boards and ATS hosts whose domain belongs to the platform, not the hiring company. */
const PLATFORM_HOSTS = new Set([
  "linkedin.com",
  "indeed.com",
  "indeed.de",
  "stepstone.de",
  "stepstone.com",
  "glassdoor.com",
  "glassdoor.de",
  "xing.com",
  "arbeitsagentur.de",
  "greenhouse.io",
  "boards.greenhouse.io",
  "job-boards.greenhouse.io",
  "lever.co",
  "jobs.lever.co",
  "ashbyhq.com",
  "jobs.ashbyhq.com",
  "workday.com",
  "myworkdayjobs.com",
  "smartrecruiters.com",
  "jobs.smartrecruiters.com",
  "personio.de",
  "personio.com",
  "jobs.personio.de",
  "join.com",
  "wellfound.com",
]);

/** Common consumer webmail domains that shouldn't be treated as a company domain. */
const FREEMAIL_HOSTS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.de",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "icloud.com",
  "me.com",
  "gmx.de",
  "gmx.net",
  "web.de",
  "t-online.de",
  "proton.me",
  "protonmail.com",
  "aol.com",
]);

function cleanHost(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
  if (!host || !host.includes(".") || isPrivateHost(host)) return null;
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return null;
  return host;
}

function isPlatformHost(host: string): boolean {
  if (PLATFORM_HOSTS.has(host)) return true;
  for (const platform of PLATFORM_HOSTS) {
    if (host.endsWith(`.${platform}`)) return true;
  }
  return false;
}

function companySlug(company: string): string {
  return company
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(COMPANY_SUFFIXES, " ")
    .replace(/[^a-z0-9]+/g, "")
    .trim();
}

/**
 * Infers ranked company domain candidates from:
 * 1. Posting / company URLs (excluding private hosts and known ATS/job boards)
 * 2. Domains of extracted emails (excluding freemail providers)
 * 3. Normalised company name slug + common TLDs (`de`, `com`, `io`, …)
 */
export function inferCompanyDomainCandidates(
  company: string,
  urls: readonly string[] = [],
  emails: readonly string[] = [],
): string[] {
  const candidates = new Set<string>();

  for (const rawUrl of urls) {
    if (!rawUrl || !URL.canParse(rawUrl)) continue;
    const host = cleanHost(new URL(rawUrl).hostname);
    if (host && !isPlatformHost(host)) candidates.add(host);
  }

  for (const email of emails) {
    const at = email.lastIndexOf("@");
    if (at < 0) continue;
    const host = cleanHost(email.slice(at + 1));
    if (host && !FREEMAIL_HOSTS.has(host) && !isPlatformHost(host)) candidates.add(host);
  }

  const slug = companySlug(company);
  if (slug.length >= 2) {
    for (const tld of TOP_TLDS) {
      candidates.add(`${slug}.${tld}`);
    }
  }

  return Array.from(candidates);
}

/**
 * Verifies that `domain` has DNS MX records via `node:dns/promises.resolveMx`.
 * Returns sorted MX exchange hostnames, or `null` if none exist or lookup fails.
 */
export async function mxRecordsOf(domain: string): Promise<string[] | null> {
  const host = cleanHost(domain);
  if (!host) return null;
  try {
    const records = await resolveMx(host);
    if (!records || records.length === 0) return null;
    const exchanges = records
      .slice()
      .sort((a, b) => a.priority - b.priority)
      .map((r) => r.exchange.trim().toLowerCase().replace(/\.+$/, ""))
      .filter(Boolean);
    return exchanges.length > 0 ? exchanges : null;
  } catch {
    return null;
  }
}
