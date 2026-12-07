import "server-only";

import { parse } from "node-html-parser";

import { companyKey, isBoardLink, titleKey } from "@/lib/dedupe";
import { credentialsFor, enabledPortals, loadJobSearchConfig, requestContext } from "@/lib/job-search/config";
import { searchPostings } from "@/lib/job-search/index";
import type { SearchQuery } from "@/lib/job-search/search";
import { sourceInfo } from "@/lib/job-search/sources";
import { jobPostingsIn } from "@/lib/portals/jobposting";
import { fetchHtml, type FetchedPage } from "@/lib/posting-fetch";

// On-demand posting link lookup (JH-17 Slice 2):
// Discovers candidate URLs using existing job-search portals and URLs already
// in the posting text, ranks company careers / known ATS links above job
// boards, fetches each candidate through the SSRF-guarded `fetchHtml`, and
// verifies both title and company before saving `https://` links only.

const MAX_PORTALS_TO_QUERY = 3;
const MAX_CANDIDATES_TO_FETCH = 5;
const LOOKUP_DEADLINE_MS = 15_000;
const PORTAL_DISCOVERY_TIMEOUT_MS = 8_000;
const PER_CANDIDATE_TIMEOUT_MS = 7_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_LOOKUPS = 10;

const KNOWN_ATS_HOSTS = [
  "greenhouse.io",
  "lever.co",
  "workable.com",
  "ashbyhq.com",
  "smartrecruiters.com",
  "personio.de",
  "personio.com",
  "myworkdayjobs.com",
  "recruitee.com",
  "bamboohr.com",
  "breezy.hr",
  "jobvite.com",
  "icims.com",
  "taleo.net",
  "successfactors.com",
  "rippling.com",
  "pinpointhq.com",
  "teamtailor.com",
] as const;

const SEARCH_ENGINE_HOSTS = new Set(["google.com", "www.google.com", "bing.com", "www.bing.com", "duckduckgo.com", "search.yahoo.com"]);

const EXPIRED_RE =
  /\b(?:(?:this\s+)?(?:job|position|posting|role|listing)\s+(?:is\s+|has\s+(?:been\s+)?)?(?:no\s+longer\s+available|expired|closed|filled)|no\s+longer\s+accepting\s+applications|stellenanzeige\s+(?:ist\s+)?(?:abgelaufen|nicht\s+mehr\s+(?:verf[üu]gbar|aktiv))|stelle\s+(?:ist\s+)?nicht\s+mehr\s+verf[üu]gbar)\b/i;

const SEARCH_PATH_RE = /\/(?:search|suche|jobs\/search)(?:[/?#]|$)/i;
const SEARCH_QUERY_KEYS = ["q", "query", "keywords", "k", "was", "search"];

const NON_POSTING_URL_RE = /\.(?:png|jpe?g|gif|svg|webp|css|js|pdf|zip|docx?)(?:[?#]|$)|\/(?:privacy|datenschutz|imprint|impressum|cookie|terms|agb|login|signin)(?:[/?#]|$)/i;

const LEVEL_WORDS = new Set([
  "intern",
  "trainee",
  "workingstudent",
  "apprentice",
  "junior",
  "entry",
  "graduate",
  "associate",
  "mid",
  "intermediate",
  "senior",
  "lead",
  "principal",
  "staff",
  "head",
  "director",
  "chief",
  "vp",
  "manager",
]);

const ROLE_CONFLICTS: readonly [string, string][] = [
  ["frontend", "backend"],
  ["frontend", "fullstack"],
  ["backend", "fullstack"],
  ["ios", "android"],
  ["designer", "engineer"],
  ["designer", "developer"],
  ["data", "frontend"],
  ["data", "backend"],
  ["devops", "frontend"],
  ["devops", "backend"],
  ["qa", "frontend"],
  ["qa", "backend"],
  ["sales", "engineer"],
  ["marketing", "finance"],
  ["java", "python"],
  ["react", "angular"],
  ["react", "vue"],
];

export const LOOKUP_MESSAGES = {
  notFound: "Casefile couldn't find a verified posting link for this role. You can use Find posting to search the web.",
  network: "Casefile couldn't reach the job sites right now. Try again in a moment, or use Find posting to search the web.",
  rateLimited: "You've checked several postings just now. Wait a moment and try again, or use Find posting.",
  missingInfo: "This posting doesn't have enough title or company details to look up a link. Use Find posting instead.",
} as const;

export type LookupResult =
  | { ok: true; url: string }
  | { ok: false; reason: "not-found" | "network" | "rate-limited" | "missing-info"; message: string };

const recentLookups: number[] = [];

/** Cheap per-user sliding-window rate limit; returns true if allowed. */
export function checkLookupRateLimit(now = Date.now()): boolean {
  while (recentLookups.length > 0 && now - recentLookups[0]! >= RATE_LIMIT_WINDOW_MS) {
    recentLookups.shift();
  }
  if (recentLookups.length >= RATE_LIMIT_MAX_LOOKUPS) return false;
  recentLookups.push(now);
  return true;
}

/** Clears the in-memory rate-limit window (for unit tests). */
export function resetLookupRateLimit(): void {
  recentLookups.length = 0;
}

/** Whether `url` is a valid `https:` URL without embedded credentials or search-engine pages. */
export function isAllowedCandidateUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (SEARCH_ENGINE_HOSTS.has(host)) return false;
  if (NON_POSTING_URL_RE.test(parsed.pathname)) return false;
  return true;
}

export function isKnownAtsUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return KNOWN_ATS_HOSTS.some((ats) => host === ats || host.endsWith(`.${ats}`));
  } catch {
    return false;
  }
}

function hostMatchesCompany(url: string, company: string): boolean {
  const key = companyKey(company).replace(/\s+/g, "");
  if (key.length < 3) return false;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/[^a-z0-9]/g, "");
    return host.includes(key);
  } catch {
    return false;
  }
}

/**
 * Ranks candidate URLs:
 * 1. Known ATS (Greenhouse, Lever, Workable, Ashby, SmartRecruiters, Personio, etc.)
 * 2. Company's own site / non-board careers page (preferring hostnames matching company)
 * 3. Job boards / aggregators
 * Rejects non-https URLs and deduplicates.
 */
export function rankCandidateUrls(urls: readonly string[], company: string): string[] {
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const raw of urls) {
    const trimmed = raw.trim();
    if (!isAllowedCandidateUrl(trimmed)) continue;
    const normalized = new URL(trimmed).toString();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    deduped.push(normalized);
  }

  const tier = (url: string): number => {
    if (isKnownAtsUrl(url)) return 0;
    if (!isBoardLink(url)) return hostMatchesCompany(url, company) ? 1 : 2;
    return 3;
  };

  return deduped
    .map((url, index) => ({ url, tier: tier(url), index }))
    .sort((a, b) => a.tier - b.tier || a.index - b.index)
    .map((entry) => entry.url);
}

/** Extracts plausible `https:` URLs from posting description text. */
export function extractCandidateUrlsFromDescription(description: string): string[] {
  if (!description) return [];
  const matches = description.match(/https:\/\/[^\s<>"')\]]+/gi) ?? [];
  return matches
    .map((raw) => raw.replace(/[.,;:!?)]+$/, ""))
    .filter((url) => isAllowedCandidateUrl(url));
}

function tokensOf(normalized: string): string[] {
  return normalized.split(" ").filter(Boolean);
}

function hasConflictingRoleOrLevel(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  for (const [x, y] of ROLE_CONFLICTS) {
    if ((setA.has(x) && !setB.has(x) && setB.has(y) && !setA.has(y)) || (setA.has(y) && !setB.has(y) && setB.has(x) && !setA.has(x))) {
      return true;
    }
  }
  const levelsA = [...setA].filter((w) => LEVEL_WORDS.has(w)).sort().join(" ");
  const levelsB = [...setB].filter((w) => LEVEL_WORDS.has(w)).sort().join(" ");
  if (levelsA && levelsB && levelsA !== levelsB) return true;
  return false;
}

/**
 * Matches target title against candidate page title using normalized tokens
 * (`titleKey`: case-insensitive, strips gender tags like `(m/w/d)` and punctuation,
 * normalizes `Sr.` -> `senior`, `Front-End` -> `frontend`).
 * Requires either exact normalized match, full subset match, or >= 0.7 Jaccard
 * with >= 2 shared tokens, and rejects conflicting roles/levels.
 */
export function titlesMatch(targetTitle: string, candidateTitle: string): boolean {
  const a = titleKey(targetTitle);
  const b = titleKey(candidateTitle);
  if (!a || !b) return false;
  if (a === b) return true;
  const tokensA = tokensOf(a);
  const tokensB = tokensOf(b);
  if (tokensA.length === 0 || tokensB.length === 0) return false;
  if (hasConflictingRoleOrLevel(tokensA, tokensB)) return false;

  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  const [shorter, longer] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  let shared = 0;
  for (const token of shorter) {
    if (longer.has(token)) shared++;
  }
  if (shared === shorter.size) return true;
  const jaccard = shared / (setA.size + setB.size - shared);
  return shared >= 2 && jaccard >= 0.7;
}

/**
 * Matches target company against candidate company/metadata using `companyKey`
 * (strips legal suffixes like GmbH, SE, AG, Inc, LLC, Ltd, Corp, punctuation, case).
 */
export function companiesMatch(targetCompany: string, candidateSources: readonly string[], pageUrl: string): boolean {
  const target = companyKey(targetCompany);
  if (!target) return false;
  const targetTokens = tokensOf(target);
  if (targetTokens.length === 0) return false;

  for (const source of candidateSources) {
    const candidate = companyKey(source);
    if (!candidate) continue;
    if (candidate === target) return true;
    const candidateTokens = new Set(tokensOf(candidate));
    if (targetTokens.every((token) => candidateTokens.has(token))) return true;
    const targetSet = new Set(targetTokens);
    const sourceTokens = tokensOf(candidate);
    if (sourceTokens.length > 0 && sourceTokens.every((token) => targetSet.has(token))) return true;
  }

  return hostMatchesCompany(pageUrl, targetCompany);
}

function looksLikeSearchOrListing(html: string, finalUrl: string, jobPostingCount: number): boolean {
  if (jobPostingCount > 1) return true;
  if (jobPostingCount === 1) return false;
  try {
    const parsed = new URL(finalUrl);
    if (SEARCH_PATH_RE.test(parsed.pathname)) return true;
    if (SEARCH_QUERY_KEYS.some((key) => parsed.searchParams.has(key))) return true;
  } catch {
    return true;
  }
  const root = parse(html);
  const bodyText = root.text.replace(/\s+/g, " ").slice(0, 6000);
  if (/\b(?:showing\s+\d+\s*[–-]\s*\d+\s+of\s+\d+|\d+\s+jobs?\s+found|\d+\s+open\s+positions|\d+\s+offene\s+stellen)\b/i.test(bodyText)) {
    return true;
  }
  return false;
}

export type VerificationOutcome =
  | { ok: true; url: string }
  | { ok: false; reason: "not-https" | "search-or-listing" | "expired" | "mismatch" };

/**
 * Verifies a fetched HTML page against the target posting's title and company.
 * Rejects non-https final URLs, search/listing pages, expired postings, and
 * pages that do not match both title and company.
 */
export function verifyPostingPage(
  html: string,
  finalUrl: string,
  target: { title: string; company: string },
): VerificationOutcome {
  if (!isAllowedCandidateUrl(finalUrl)) {
    return { ok: false, reason: "not-https" };
  }

  const jobPostings = jobPostingsIn(html);
  if (looksLikeSearchOrListing(html, finalUrl, jobPostings.length)) {
    return { ok: false, reason: "search-or-listing" };
  }

  const root = parse(html);
  const docTitle = root.querySelector("title")?.text?.trim() ?? "";
  const h1Text = root.querySelector("h1")?.text?.trim() ?? "";
  const ogTitle = root.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim() ?? "";
  const ogSiteName = root.querySelector('meta[property="og:site_name"]')?.getAttribute("content")?.trim() ?? "";
  const author = root.querySelector('meta[name="author"]')?.getAttribute("content")?.trim() ?? "";

  const headerSample = [docTitle, h1Text, root.querySelector("h2")?.text?.trim() ?? "", root.text.replace(/\s+/g, " ").slice(0, 1500)].join(" ");
  if (EXPIRED_RE.test(headerSample)) {
    return { ok: false, reason: "expired" };
  }

  const candidateTitles: string[] = [];
  const candidateCompanies: string[] = [];

  if (jobPostings.length === 1) {
    const jp = jobPostings[0]!;
    if (typeof jp.title === "string" && jp.title.trim()) candidateTitles.push(jp.title.trim());
    const org = jp.hiringOrganization;
    if (typeof org === "string" && org.trim()) {
      candidateCompanies.push(org.trim());
    } else if (org && typeof org === "object" && typeof (org as Record<string, unknown>).name === "string") {
      candidateCompanies.push(((org as Record<string, unknown>).name as string).trim());
    }
  }

  if (h1Text) candidateTitles.push(h1Text);
  if (ogTitle) candidateTitles.push(ogTitle);
  if (docTitle) {
    candidateTitles.push(docTitle);
    // Common `<title>` patterns: "Senior Engineer - Acme GmbH" or "Senior Engineer at Acme"
    for (const part of docTitle.split(/\s+(?:[-|–—@]|at|bei)\s+/i)) {
      const cleaned = part.trim();
      if (cleaned) {
        candidateTitles.push(cleaned);
        candidateCompanies.push(cleaned);
      }
    }
  }

  if (ogSiteName) candidateCompanies.push(ogSiteName);
  if (author) candidateCompanies.push(author);

  const titleMatched = candidateTitles.some((candidate) => titlesMatch(target.title, candidate));
  const companyMatched = companiesMatch(target.company, candidateCompanies, finalUrl);

  if (!titleMatched || !companyMatched) {
    return { ok: false, reason: "mismatch" };
  }

  return { ok: true, url: new URL(finalUrl).toString() };
}

export type LookupDeps = {
  searchPortals?: (
    input: { title: string; company: string; place: string; countryHint?: string },
    options?: { timeoutMs: number; signal?: AbortSignal },
  ) => Promise<string[]>;
  fetchPage?: (url: string, options: { timeoutMs: number; signal?: AbortSignal }) => Promise<FetchedPage>;
  checkRateLimit?: () => boolean;
};

async function runWithBudget<T>(
  work: () => Promise<T>,
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<{ timedOut: false; value: T } | { timedOut: true }> {
  if (options.signal?.aborted || options.timeoutMs <= 0) {
    return { timedOut: true };
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ timedOut: true });
    };
    const timer = setTimeout(onAbort, options.timeoutMs);
    timer.unref?.();
    options.signal?.addEventListener("abort", onAbort, { once: true });

    Promise.resolve()
      .then(work)
      .then(
        (value) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve({ timedOut: false, value });
        },
        (error) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (options.signal?.aborted) {
            resolve({ timedOut: true });
          } else {
            reject(error);
          }
        },
      );
  });
}

async function discoverUrlsFromPortals(
  input: { title: string; company: string; place: string; countryHint?: string },
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<string[]> {
  if (options?.signal?.aborted) return [];
  const config = await loadJobSearchConfig();
  if (options?.signal?.aborted) return [];
  const portals = enabledPortals(config)
    .filter((id) => id !== "ARBEITSAGENTUR")
    .slice(0, MAX_PORTALS_TO_QUERY);
  if (portals.length === 0) return [];

  const keywords = [input.title, input.company].filter(Boolean).join(" ").slice(0, 200);
  const urls: string[] = [];
  const portalTasks = portals.map(async (source) => {
    const countries = sourceInfo(source).countries;
    const country =
      input.countryHint && (countries === null || countries.includes(input.countryHint))
        ? input.countryHint
        : countries === null
          ? ""
          : countries.includes("de")
            ? "de"
            : (countries[0] ?? "");
    if (countries !== null && !country) return;
    const query: SearchQuery = {
      keywords,
      place: input.place.slice(0, 200),
      country,
      radiusKm: null,
      remoteOnly: false,
      postedWithin: "any",
      excludeKeywords: [],
    };
    const page = await searchPostings(source, credentialsFor(config, source), query, null, {
      ...requestContext(source),
      signal: options?.signal,
    });
    for (const item of page.postings) {
      if (!item.url) continue;
      if (item.company && !companiesMatch(input.company, [item.company], item.url)) continue;
      urls.push(item.url);
    }
  });

  await runWithBudget(() => Promise.allSettled(portalTasks), {
    timeoutMs: options?.timeoutMs ?? PORTAL_DISCOVERY_TIMEOUT_MS,
    signal: options?.signal,
  });
  return urls;
}

/**
 * Looks up a real, verified `https://` posting URL on demand.
 * Reuses enabled job-search portals and description URLs, ranks ATS/company
 * pages first, fetches through `fetchHtml` (SSRF-guarded), and verifies
 * title + company before returning.
 */
export async function lookupPostingUrl(
  input: {
    title: string;
    company: string;
    place: string;
    description: string;
    countryHint?: string;
  },
  deps: LookupDeps = {},
): Promise<LookupResult> {
  if (!input.title.trim() || !input.company.trim()) {
    return { ok: false, reason: "missing-info", message: LOOKUP_MESSAGES.missingInfo };
  }

  const allowed = (deps.checkRateLimit ?? checkLookupRateLimit)();
  if (!allowed) {
    return { ok: false, reason: "rate-limited", message: LOOKUP_MESSAGES.rateLimited };
  }

  const deadline = Date.now() + LOOKUP_DEADLINE_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOOKUP_DEADLINE_MS);
  timer.unref?.();

  try {
    const descriptionUrls = extractCandidateUrlsFromDescription(input.description);
    const discoveryBudgetMs = Math.max(0, Math.min(PORTAL_DISCOVERY_TIMEOUT_MS, deadline - Date.now()));
    const discoveryController = new AbortController();
    const onOverallAbort = () => discoveryController.abort();
    controller.signal.addEventListener("abort", onOverallAbort, { once: true });
    const discoveryTimer = setTimeout(() => discoveryController.abort(), discoveryBudgetMs);
    discoveryTimer.unref?.();

    let portalUrls: string[] = [];
    let discoveryTimedOut = false;
    try {
      const searchPortals = deps.searchPortals ?? discoverUrlsFromPortals;
      // Allow a brief microtask/scheduler grace beyond discoveryBudgetMs so
      // discoverUrlsFromPortals can return partial URLs on discoveryController abort
      // before the outer safety race forcefully cuts off an unresponsive injected dep.
      const outerGraceMs = Math.max(0, Math.min(discoveryBudgetMs + 50, deadline - Date.now()));
      const discoveryResult = await runWithBudget(
        () => searchPortals(input, { timeoutMs: discoveryBudgetMs, signal: discoveryController.signal }),
        { timeoutMs: outerGraceMs, signal: controller.signal },
      );
      if (discoveryResult.timedOut) {
        discoveryTimedOut = true;
      } else {
        portalUrls = discoveryResult.value;
        if (discoveryController.signal.aborted) {
          discoveryTimedOut = true;
        }
      }
    } catch {
      discoveryTimedOut = true;
    } finally {
      clearTimeout(discoveryTimer);
      controller.signal.removeEventListener("abort", onOverallAbort);
    }

    const candidates = rankCandidateUrls([...descriptionUrls, ...portalUrls], input.company).slice(0, MAX_CANDIDATES_TO_FETCH);

    if (candidates.length === 0) {
      return discoveryTimedOut
        ? { ok: false, reason: "network", message: LOOKUP_MESSAGES.network }
        : { ok: false, reason: "not-found", message: LOOKUP_MESSAGES.notFound };
    }

    const fetchPage = deps.fetchPage ?? ((url, opts) => fetchHtml(url, opts));
    let hadNetworkFailure = false;
    let hadVerificationAttempt = false;

    for (const candidateUrl of candidates) {
      const remaining = deadline - Date.now();
      if (remaining <= 200) {
        hadNetworkFailure = true;
        break;
      }
      let page: FetchedPage;
      try {
        page = await fetchPage(candidateUrl, {
          timeoutMs: Math.min(PER_CANDIDATE_TIMEOUT_MS, remaining),
          signal: controller.signal,
        });
      } catch {
        hadNetworkFailure = true;
        continue;
      }

      if (!page.ok) {
        if (page.status === undefined) hadNetworkFailure = true;
        else hadVerificationAttempt = true;
        continue;
      }

      hadVerificationAttempt = true;
      const verified = verifyPostingPage(page.html, page.url, {
        title: input.title,
        company: input.company,
      });
      if (verified.ok) {
        return { ok: true, url: verified.url };
      }
    }

    if (hadNetworkFailure && !hadVerificationAttempt) {
      return { ok: false, reason: "network", message: LOOKUP_MESSAGES.network };
    }
    return { ok: false, reason: "not-found", message: LOOKUP_MESSAGES.notFound };
  } finally {
    clearTimeout(timer);
  }
}
