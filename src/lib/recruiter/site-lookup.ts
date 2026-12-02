import "server-only";

import { parse } from "node-html-parser";

import { getSitePage } from "@/lib/startups/http";
import { robotsAllowed } from "@/lib/startups/robots";
import { emailOnDomain, htmlToText } from "@/lib/startups/text";

import { apexDomainOf, cleanHost, domainBelongsToCompany, isPlatformHost, type RankedDomainCandidate } from "./domain";
import { extractContacts, normaliseEmail } from "./find-contacts";

const DEFAULT_PATHS = ["/", "/contact", "/careers", "/jobs", "/team", "/about", "/imprint", "/impressum"] as const;
const MAX_PAGES = 11;
const MAX_DISCOVERED_LINKS = 3;
const PAGE_TIMEOUT_MS = 8_000;

const IGNORED_EMAIL_RE =
  /\.(png|jpe?g|gif|svg|webp|css|js)$|@(example|sentry|wixpress|sentry-next|domain|email)\.|^(no-?reply|donotreply|mailer-daemon|privacy|dpo|gdpr|datenschutz|abuse|legal|security|dmca|unsubscribe|support|help|billing|invoices?|accounts?|sales|press|media|partners?|marketing)@/i;

const RELEVANT_LINK_RE = /contact|kontakt|career|karriere|jobs?|team|about|ueber|imprint|impressum|people|recruit|talent/i;
const SKIP_LINK_RE = /\/(login|signin|sign-in|auth|oauth|sso|account|register|signup|wp-login|wp-admin)\b|\.(pdf|png|jpe?g|gif|svg|webp|zip|docx?|xlsx?)$/i;

const OBFUSCATED_EMAIL_RE =
  /\b([a-z0-9._%+-]{1,64})\s*(?:\[\s*at\s*\]|\(\s*at\s*\)|\{\s*at\s*\})\s*([a-z0-9-]+(?:\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\}|\.)\s*[a-z0-9-]+)+)\b/gi;

export type SiteContact = {
  name: string;
  role: string;
  email: string;
  source: "site";
  sourceUrl: string;
  domain: string;
};

export type SiteLookupResult = {
  verified: boolean;
  domain: string;
  contacts: SiteContact[];
  refused: boolean;
  pagesScanned: number;
};

function isUsableEmail(email: string, domain: string): boolean {
  if (!email || !email.includes("@")) return false;
  if (IGNORED_EMAIL_RE.test(email)) return false;
  if (emailOnDomain(email, domain)) return true;
  const apex = apexDomainOf(domain);
  return Boolean(apex && apex !== domain && emailOnDomain(email, apex));
}

function looksLikePersonName(text: string, email: string): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > 80) return "";
  if (cleaned.includes("@") || /^https?:\/\//i.test(cleaned)) return "";
  if (cleaned.toLowerCase() === email.toLowerCase()) return "";
  if (/^(email|mail|contact|apply|write|send|click|here|careers?|jobs?|hr|info)$/i.test(cleaned)) return "";
  return cleaned;
}

function collectJsonLdContacts(value: unknown, pageUrl: string, domain: string, out: SiteContact[]): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectJsonLdContacts(item, pageUrl, domain, out);
    return;
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.email === "string") {
    const email = normaliseEmail(obj.email);
    if (isUsableEmail(email, domain)) {
      const name = typeof obj.name === "string" ? looksLikePersonName(obj.name, email) : "";
      const role =
        typeof obj.jobTitle === "string"
          ? obj.jobTitle.trim()
          : typeof obj.contactType === "string"
            ? obj.contactType.trim()
            : "";
      out.push({ name, role, email, source: "site", sourceUrl: pageUrl, domain });
    }
  }
  for (const nested of Object.values(obj)) {
    if (nested && typeof nested === "object") {
      collectJsonLdContacts(nested, pageUrl, domain, out);
    }
  }
}

function extractObfuscatedEmails(text: string): string[] {
  const results: string[] = [];
  for (const match of text.matchAll(OBFUSCATED_EMAIL_RE)) {
    const local = match[1]?.trim();
    const host = match[2]
      ?.replace(/\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\})\s*/gi, ".")
      .replace(/\s*\.\s*/g, ".")
      .trim();
    if (local && host) {
      results.push(`${local}@${host}`.toLowerCase());
    }
  }
  return results;
}

/**
 * Extracts published emails and contact metadata from a single HTML page:
 * `mailto:` links, JSON-LD structured data, visible text, and `[at]`/`[dot]`
 * obfuscated addresses on `domain`.
 */
export function extractContactsFromHtml(html: string, pageUrl: string, domain: string): SiteContact[] {
  const byEmail = new Map<string, SiteContact>();
  const add = (candidate: SiteContact) => {
    const email = normaliseEmail(candidate.email);
    if (!isUsableEmail(email, domain)) return;
    const existing = byEmail.get(email);
    if (!existing) {
      byEmail.set(email, { ...candidate, email });
      return;
    }
    if (!existing.name && candidate.name) existing.name = candidate.name;
    if (!existing.role && candidate.role) existing.role = candidate.role;
  };

  const root = parse(html);

  for (const anchor of root.querySelectorAll('a[href^="mailto:"], a[href^="MAILTO:"]')) {
    const href = anchor.getAttribute("href") ?? "";
    const rawAddress = href.slice("mailto:".length).split("?")[0] ?? "";
    let decoded = rawAddress;
    try {
      decoded = decodeURIComponent(rawAddress);
    } catch {
      // Keep raw address if percent-decoding fails
    }
    const email = normaliseEmail(decoded);
    const name = looksLikePersonName(anchor.text, email);
    add({ name, role: "", email, source: "site", sourceUrl: pageUrl, domain });
  }

  for (const script of root.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const parsed = JSON.parse(script.text) as unknown;
      const jsonLdContacts: SiteContact[] = [];
      collectJsonLdContacts(parsed, pageUrl, domain, jsonLdContacts);
      for (const c of jsonLdContacts) add(c);
    } catch {
      // Ignore malformed JSON-LD
    }
  }

  const plainText = htmlToText(html);
  const extracted = extractContacts(plainText);
  for (const c of extracted.contacts) {
    add({ name: c.name, role: c.role, email: c.email, source: "site", sourceUrl: pageUrl, domain });
  }

  for (const obfuscated of extractObfuscatedEmails(plainText)) {
    add({ name: "", role: "", email: obfuscated, source: "site", sourceUrl: pageUrl, domain });
  }

  return Array.from(byEmail.values());
}

/**
 * Discovers up to `MAX_DISCOVERED_LINKS` same-domain contact, careers, team,
 * or imprint links from a page's HTML.
 */
export function discoverSameDomainLinks(html: string, baseUrl: string, domain: string): string[] {
  const root = parse(html);
  const found: string[] = [];
  const seen = new Set<string>();

  for (const anchor of root.querySelectorAll("a[href]")) {
    if (found.length >= MAX_DISCOVERED_LINKS) break;
    const href = anchor.getAttribute("href")?.trim();
    if (!href || href.startsWith("#") || /^(mailto:|tel:|javascript:)/i.test(href)) continue;

    let resolved: URL;
    try {
      resolved = new URL(href, baseUrl);
    } catch {
      continue;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;

    const host = cleanHost(resolved.hostname);
    if (!host || (host !== domain && !host.endsWith(`.${domain}`))) continue;

    resolved.hash = "";
    const normalised = resolved.toString();
    if (seen.has(normalised) || SKIP_LINK_RE.test(resolved.pathname)) continue;

    const linkText = anchor.text.replace(/\s+/g, " ").trim();
    if (RELEVANT_LINK_RE.test(resolved.pathname) || RELEVANT_LINK_RE.test(linkText)) {
      seen.add(normalised);
      found.push(normalised);
    }
  }

  return found;
}

/**
 * Politely scans public pages of `domain` for published recruiter/hiring emails:
 * - SSRF-safe (`cleanHost` + `getSitePage` / `guardedLookup`)
 * - Respects `robots.txt` (`robotsAllowed`)
 * - Caps pages fetched at `MAX_PAGES` and aborts on HTTP 403/429
 * - When `requireBrandMatch` is true, verifies the site belongs to `company`
 *   before trusting it or scanning further pages.
 */
export async function lookUpCompanySite({
  domain,
  company,
  requireBrandMatch = false,
  origin: candidateOrigin,
  signal,
}: {
  domain: string;
  company: string;
  requireBrandMatch?: boolean;
  origin?: RankedDomainCandidate["origin"];
  signal?: AbortSignal;
}): Promise<SiteLookupResult> {
  const host = cleanHost(domain);
  if (!host || isPlatformHost(host)) {
    return { verified: false, domain: host ?? domain, contacts: [], refused: false, pagesScanned: 0 };
  }

  const origin = `https://${host}`;
  const queue: string[] = DEFAULT_PATHS.map((p) => `${origin}${p}`);
  const visited = new Set<string>();
  const byEmail = new Map<string, SiteContact>();

  let brandVerified = !requireBrandMatch;
  let refused = false;
  let pagesScanned = 0;
  let okPages = 0;

  while (queue.length > 0 && pagesScanned < MAX_PAGES) {
    signal?.throwIfAborted();
    const url = queue.shift()!;
    if (visited.has(url)) continue;
    visited.add(url);

    if (!(await robotsAllowed(url, { signal }))) {
      continue;
    }

    pagesScanned += 1;
    const page = await getSitePage(url, { timeoutMs: PAGE_TIMEOUT_MS, signal });
    if (!page.ok) {
      if (page.status === 403 || page.status === 429) {
        refused = true;
        break;
      }
      if (requireBrandMatch && !brandVerified && url === `${origin}/`) {
        break;
      }
      continue;
    }

    const landedHost = cleanHost(page.url);
    if (!landedHost || isPlatformHost(landedHost) || (landedHost !== host && !landedHost.endsWith(`.${host}`))) {
      if (requireBrandMatch && !brandVerified && url === `${origin}/`) {
        break;
      }
      continue;
    }

    okPages += 1;

    if (requireBrandMatch && !brandVerified) {
      brandVerified = domainBelongsToCompany(page.html, page.url, company);
      if (!brandVerified) {
        return { verified: false, domain: host, contacts: [], refused: false, pagesScanned };
      }
    }

    for (const contact of extractContactsFromHtml(page.html, page.url, host)) {
      const existing = byEmail.get(contact.email);
      if (!existing) {
        byEmail.set(contact.email, contact);
      } else {
        if (!existing.name && contact.name) existing.name = contact.name;
        if (!existing.role && contact.role) existing.role = contact.role;
      }
    }

    if (url === `${origin}/`) {
      const discoveredToQueue = discoverSameDomainLinks(page.html, page.url, host).filter(
        (discovered) => !visited.has(discovered) && !queue.includes(discovered),
      );
      if (discoveredToQueue.length > 0) {
        queue.unshift(...discoveredToQueue);
      }
    }
  }

  const verified =
    candidateOrigin === "posting-url" && (pagesScanned === 0 || (refused && okPages === 0)) ? false : brandVerified;

  return {
    verified,
    domain: host,
    contacts: Array.from(byEmail.values()),
    refused,
    pagesScanned,
  };
}
