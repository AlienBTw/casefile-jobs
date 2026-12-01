import { resolveMx } from "node:dns/promises";

import { parse } from "node-html-parser";

import { isPrivateHost } from "@/lib/private-host";

/**
 * Company domain inference, ownership verification, and DNS MX signal (Feature 5).
 * Only checks DNS MX records via `node:dns/promises.resolveMx` — never
 * opens SMTP connections or probes individual mailboxes.
 */

export type MxStatus = "valid" | "none" | "unknown";

export type RankedDomainCandidate = {
  domain: string;
  origin: "user" | "posting-url" | "posting-email" | "slug";
  requireBrandMatch: boolean;
};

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

export function cleanHost(raw: string): string | null {
  let candidate = raw.trim().toLowerCase();
  if (candidate.startsWith("http://") || candidate.startsWith("https://")) {
    try {
      candidate = new URL(candidate).hostname.toLowerCase();
    } catch {
      return null;
    }
  }
  const host = candidate.replace(/^www\./, "").replace(/\.+$/, "");
  if (!host || !host.includes(".") || isPrivateHost(host)) return null;
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return null;
  return host;
}

export function isPlatformHost(host: string): boolean {
  if (PLATFORM_HOSTS.has(host)) return true;
  for (const platform of PLATFORM_HOSTS) {
    if (host.endsWith(`.${platform}`)) return true;
  }
  return false;
}

export function isFreemailHost(host: string): boolean {
  return FREEMAIL_HOSTS.has(host);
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

function normaliseBrandTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(COMPANY_SUFFIXES, " ")
    .split(/[^a-z0-9]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

/**
 * Ranks company domain candidates with provenance and whether HTML brand
 * ownership verification is required before trusting the domain:
 * 1. Explicit user-supplied domain (trusted without brand match, still SSRF-checked)
 * 2. Non-platform posting URL host
 * 3. Non-freemail, non-platform email domains from the posting text
 * 4. Company slug + common TLDs (MUST pass `domainBelongsToCompany`)
 */
export function rankCompanyDomainCandidates(input: {
  company: string;
  explicitDomain?: string;
  urls?: readonly string[];
  emails?: readonly string[];
}): RankedDomainCandidate[] {
  const byDomain = new Map<string, RankedDomainCandidate>();
  const add = (rawHost: string | null, origin: RankedDomainCandidate["origin"], requireBrandMatch: boolean) => {
    if (!rawHost || byDomain.has(rawHost)) return;
    byDomain.set(rawHost, { domain: rawHost, origin, requireBrandMatch });
  };

  if (input.explicitDomain) {
    const host = cleanHost(input.explicitDomain);
    if (host && !isPlatformHost(host) && !isFreemailHost(host)) {
      add(host, "user", false);
    }
  }

  for (const rawUrl of input.urls ?? []) {
    if (!rawUrl || !URL.canParse(rawUrl)) continue;
    const host = cleanHost(new URL(rawUrl).hostname);
    if (host && !isPlatformHost(host) && !isFreemailHost(host)) {
      add(host, "posting-url", false);
    }
  }

  for (const email of input.emails ?? []) {
    const at = email.lastIndexOf("@");
    if (at < 0) continue;
    const host = cleanHost(email.slice(at + 1));
    if (host && !isFreemailHost(host) && !isPlatformHost(host)) {
      add(host, "posting-email", false);
    }
  }

  const slug = companySlug(input.company);
  if (slug.length >= 2) {
    for (const tld of TOP_TLDS) {
      add(`${slug}.${tld}`, "slug", true);
    }
  }

  return Array.from(byDomain.values());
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
  return rankCompanyDomainCandidates({ company, urls, emails }).map((c) => c.domain);
}

function collectJsonLdNames(value: unknown, out: string[]): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectJsonLdNames(item, out);
    return;
  }
  const obj = value as Record<string, unknown>;
  const type = typeof obj["@type"] === "string" ? obj["@type"].toLowerCase() : "";
  if (
    typeof obj.name === "string" &&
    obj.name.trim() &&
    (!type || type.includes("organization") || type.includes("website") || type.includes("corporation") || type.includes("localbusiness"))
  ) {
    out.push(obj.name.trim());
  }
  if (Array.isArray(obj["@graph"])) {
    collectJsonLdNames(obj["@graph"], out);
  }
}

/**
 * Checks whether a fetched HTML page appears to belong to `company` by
 * comparing normalised company name tokens against `<title>`, `og:site_name`,
 * `application-name`, `<h1>`, and JSON-LD `Organization`/`WebSite` names.
 */
export function domainBelongsToCompany(html: string, _pageUrl: string, company: string): boolean {
  const companyTokens = normaliseBrandTokens(company);
  const slug = companySlug(company);
  if (companyTokens.length === 0 || slug.length < 2) return false;

  const root = parse(html);
  const candidates: string[] = [];

  const title = root.querySelector("title")?.text?.trim();
  if (title) candidates.push(title);

  for (const selector of ['meta[property="og:site_name"]', 'meta[name="application-name"]', 'meta[name="author"]']) {
    const content = root.querySelector(selector)?.getAttribute("content")?.trim();
    if (content) candidates.push(content);
  }

  for (const h1 of root.querySelectorAll("h1").slice(0, 3)) {
    const text = h1.text.trim();
    if (text) candidates.push(text);
  }

  for (const script of root.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const parsed = JSON.parse(script.text) as unknown;
      collectJsonLdNames(parsed, candidates);
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  if (candidates.length === 0) return false;

  const combinedText = candidates.join(" ");
  const siteTokens = new Set(normaliseBrandTokens(combinedText));
  const compactSite = normaliseBrandTokens(combinedText).join("");

  if (slug.length >= 3 && compactSite.includes(slug)) {
    return true;
  }

  return companyTokens.every((token) => siteTokens.has(token));
}

/**
 * Checks DNS MX records for `domain` as a confidence signal only (never proof
 * that any mailbox exists, and never opens SMTP connections).
 */
export async function checkMxStatus(domain: string): Promise<MxStatus> {
  const host = cleanHost(domain);
  if (!host) return "unknown";
  try {
    const records = await resolveMx(host);
    return records && records.length > 0 ? "valid" : "none";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOTFOUND" || code === "ENODATA" || code === "NXDOMAIN") {
      return "none";
    }
    return "unknown";
  }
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
