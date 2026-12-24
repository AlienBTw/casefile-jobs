import { resolveMx } from "node:dns/promises";

import { parse } from "node-html-parser";

import { isBoardLink } from "@/lib/dedupe";
import { isPrivateHost } from "@/lib/private-host";
import { companySite } from "@/lib/startups/text";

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

/** Additional ATS and remote-catalog hosts not already in `dedupe.BOARDS` or `startups/text.HOSTING`. */
const EXTRA_PLATFORM_HOSTS = new Set([
  "remoteok.com",
  "remotive.com",
  "jobicy.com",
  "workday.com",
  "myworkdayjobs.com",
  "join.com",
]);

const CAREERS_SUBDOMAIN_RE = /^(?:jobs|careers?|karriere|recruiting|recruitment|talent|apply|hr|people|work|hiring)\./i;

const PARKED_DOMAIN_RE =
  /\b(?:(?:this\s+)?(?:domain|website|site|page|name)\s+(?:(?:is|may\s+be)\s+)?for\s+sale|buy\s+this\s+domain|domain\s+(?:available|parking)|parked\s+(?:domain|page)|(?:is|may\s+be)\s+for\s+sale|[a-z0-9-]+\.[a-z]{2,}\s*(?:[—–|:-]\s*|\s+(?:is|may\s+be)\s+)for\s+sale|sedo|hugedomains|godaddy|dan\.com|afternic)\b/i;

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
  const clean = host.trim().toLowerCase().replace(/^www\./, "");
  if (!clean) return false;
  for (const extra of EXTRA_PLATFORM_HOSTS) {
    if (clean === extra || clean.endsWith(`.${extra}`)) return true;
  }
  const url = `https://${clean}/`;
  return isBoardLink(url) || companySite(url) === "";
}

/**
 * Strips known careers/recruiting subdomains (e.g. `jobs.acme.de` -> `acme.de`)
 * when the remaining host still has at least two labels.
 */
export function apexDomainOf(host: string): string {
  const clean = cleanHost(host);
  if (!clean) return "";
  const stripped = clean.replace(CAREERS_SUBDOMAIN_RE, "");
  const parts = stripped.split(".");
  if (parts.length >= 2 && parts.every(Boolean)) {
    return stripped;
  }
  return clean;
}

function isFreemailHost(host: string): boolean {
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
 * 4. Company slug + common TLDs
 * All but the first MUST pass `domainBelongsToCompany`: an unlisted job board
 * or agency hosts postings and prints its own addresses too.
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
      const apex = apexDomainOf(host);
      if (apex && apex !== host && !isPlatformHost(apex) && !isFreemailHost(apex)) {
        add(apex, "posting-url", true);
      }
      add(host, "posting-url", true);
    }
  }

  for (const email of input.emails ?? []) {
    const at = email.lastIndexOf("@");
    if (at < 0) continue;
    const host = cleanHost(email.slice(at + 1));
    if (host && !isFreemailHost(host) && !isPlatformHost(host)) {
      add(host, "posting-email", true);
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
  if (PARKED_DOMAIN_RE.test(combinedText)) return false;

  const siteTokens = new Set(normaliseBrandTokens(combinedText));

  if (companyTokens.every((token) => siteTokens.has(token))) {
    return true;
  }

  return slug.length >= 3 && siteTokens.has(slug);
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
