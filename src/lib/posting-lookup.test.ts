import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FETCH_MESSAGES } from "./posting-fetch";
import {
  checkLookupRateLimit,
  extractCandidateUrlsFromDescription,
  LOOKUP_MESSAGES,
  lookupPostingUrl,
  rankCandidateUrls,
  resetLookupRateLimit,
  verifyPostingPage,
} from "./posting-lookup";

function jsonLdHtml({ title, company, extra = "" }: { title: string; company: string; extra?: string }) {
  return `<!doctype html>
<html>
<head>
  <title>${title} - ${company}</title>
  <script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title,
    hiringOrganization: { "@type": "Organization", name: company },
  })}</script>
</head>
<body><h1>${title}</h1>${extra}</body>
</html>`;
}

describe("rankCandidateUrls", () => {
  it("prefers known ATS hosts, then company site, then job boards, and rejects non-https", () => {
    const ranked = rankCandidateUrls(
      [
        "http://insecure.example.com/job/1",
        "https://user:pass@acme.de/jobs/1",
        "https://www.google.com/search?q=acme",
        "https://www.linkedin.com/jobs/view/123",
        "https://other-agency.com/jobs/1",
        "https://careers.acme.de/jobs/senior-engineer",
        "https://boards.greenhouse.io/acme/jobs/42",
        "https://jobs.lever.co/acme/99",
        "https://boards.greenhouse.io/acme/jobs/42",
      ],
      "Acme GmbH",
    );

    expect(ranked).toEqual([
      "https://boards.greenhouse.io/acme/jobs/42",
      "https://jobs.lever.co/acme/99",
      "https://careers.acme.de/jobs/senior-engineer",
      "https://other-agency.com/jobs/1",
      "https://www.linkedin.com/jobs/view/123",
    ]);
  });
});

describe("extractCandidateUrlsFromDescription", () => {
  it("extracts https posting links and skips non-posting assets", () => {
    const urls = extractCandidateUrlsFromDescription(
      "Apply at https://jobs.ashbyhq.com/acme/123, or read https://acme.de/privacy. Image: https://acme.de/logo.png. Insecure http://acme.de/job",
    );
    expect(urls).toEqual(["https://jobs.ashbyhq.com/acme/123"]);
  });
});

describe("verifyPostingPage", () => {
  const target = { title: "Senior Frontend Engineer", company: "Acme GmbH" };

  it("matches a page with JobPosting JSON-LD when title and company match", () => {
    const html = jsonLdHtml({ title: "Senior Frontend Engineer", company: "Acme GmbH" });
    expect(verifyPostingPage(html, "https://boards.greenhouse.io/acme/jobs/1", target)).toEqual({
      ok: true,
      url: "https://boards.greenhouse.io/acme/jobs/1",
    });
  });

  it("normalizes case, punctuation, gender tags, and legal suffixes (near-match)", () => {
    const html = jsonLdHtml({ title: "Sr. Front-End Engineer (m/w/d)", company: "ACME Germany Inc." });
    expect(verifyPostingPage(html, "https://careers.acme.de/roles/frontend", target)).toEqual({
      ok: true,
      url: "https://careers.acme.de/roles/frontend",
    });
  });

  it("rejects http final URLs (https-only)", () => {
    const html = jsonLdHtml({ title: "Senior Frontend Engineer", company: "Acme GmbH" });
    expect(verifyPostingPage(html, "http://careers.acme.de/roles/1", target)).toEqual({
      ok: false,
      reason: "not-https",
    });
  });

  it("rejects mismatched title or conflicting role/level", () => {
    const wrongRole = jsonLdHtml({ title: "Senior Backend Engineer", company: "Acme GmbH" });
    expect(verifyPostingPage(wrongRole, "https://careers.acme.de/roles/2", target)).toEqual({
      ok: false,
      reason: "mismatch",
    });

    const wrongLevel = jsonLdHtml({ title: "Junior Frontend Engineer", company: "Acme GmbH" });
    expect(verifyPostingPage(wrongLevel, "https://careers.acme.de/roles/3", target)).toEqual({
      ok: false,
      reason: "mismatch",
    });

    const wrongCompany = jsonLdHtml({ title: "Senior Frontend Engineer", company: "Beta Corp" });
    expect(verifyPostingPage(wrongCompany, "https://careers.beta.com/roles/1", target)).toEqual({
      ok: false,
      reason: "mismatch",
    });
  });

  it("rejects search results and multi-job listing pages", () => {
    const multiJsonLd = `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify([
      { "@type": "JobPosting", title: "Senior Frontend Engineer", hiringOrganization: { name: "Acme" } },
      { "@type": "JobPosting", title: "Backend Engineer", hiringOrganization: { name: "Acme" } },
    ])}</script></head><body>Jobs</body></html>`;
    expect(verifyPostingPage(multiJsonLd, "https://careers.acme.de/jobs", target)).toEqual({
      ok: false,
      reason: "search-or-listing",
    });

    const searchHtml = `<!doctype html><html><head><title>Jobs at Acme</title></head><body><p>Showing 1-20 of 54 jobs</p></body></html>`;
    expect(verifyPostingPage(searchHtml, "https://careers.acme.de/search?q=frontend", target)).toEqual({
      ok: false,
      reason: "search-or-listing",
    });
  });

  it("rejects expired or unavailable postings", () => {
    const expiredEn = jsonLdHtml({
      title: "Senior Frontend Engineer",
      company: "Acme GmbH",
      extra: "<p>This job is no longer available.</p>",
    });
    expect(verifyPostingPage(expiredEn, "https://careers.acme.de/roles/1", target)).toEqual({
      ok: false,
      reason: "expired",
    });

    const expiredDe = jsonLdHtml({
      title: "Senior Frontend Engineer",
      company: "Acme GmbH",
      extra: "<p>Diese Stellenanzeige ist nicht mehr verfügbar.</p>",
    });
    expect(verifyPostingPage(expiredDe, "https://careers.acme.de/roles/1", target)).toEqual({
      ok: false,
      reason: "expired",
    });
  });
});

describe("lookupPostingUrl", () => {
  beforeEach(() => {
    resetLookupRateLimit();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("skips SSRF/private candidates and saves only the first verified https ATS/company link", async () => {
    const fetched: string[] = [];
    const result = await lookupPostingUrl(
      {
        title: "Senior Frontend Engineer",
        company: "Acme GmbH",
        place: "Berlin",
        description: "See https://127.0.0.1/internal and https://boards.greenhouse.io/acme/jobs/1",
      },
      {
        searchPortals: async () => ["https://www.linkedin.com/jobs/view/999", "http://insecure.acme.de/job"],
        fetchPage: async (url) => {
          fetched.push(url);
          if (url.includes("127.0.0.1")) {
            return { ok: false, error: FETCH_MESSAGES.privateAddress };
          }
          if (url.includes("greenhouse.io")) {
            return {
              ok: true,
              url: "https://boards.greenhouse.io/acme/jobs/1",
              html: jsonLdHtml({ title: "Senior Frontend Engineer", company: "Acme" }),
            };
          }
          return { ok: false, error: FETCH_MESSAGES.unreachable };
        },
      },
    );

    expect(result).toEqual({ ok: true, url: "https://boards.greenhouse.io/acme/jobs/1" });
    // Greenhouse (ATS) is ranked ahead of 127.0.0.1 and LinkedIn, so it is fetched first and succeeds immediately.
    expect(fetched).toEqual(["https://boards.greenhouse.io/acme/jobs/1"]);
  });

  it("rejects SSRF private addresses when returned by guarded fetch", async () => {
    const result = await lookupPostingUrl(
      {
        title: "Senior Frontend Engineer",
        company: "Acme GmbH",
        place: "Berlin",
        description: "",
      },
      {
        searchPortals: async () => ["https://internal.acme.test/jobs/1"],
        fetchPage: async () => ({ ok: false, error: FETCH_MESSAGES.privateAddress }),
      },
    );

    expect(result).toEqual({ ok: false, reason: "network", message: LOOKUP_MESSAGES.network });
  });

  it("returns not-found when no candidate verifies", async () => {
    const result = await lookupPostingUrl(
      {
        title: "Senior Frontend Engineer",
        company: "Acme GmbH",
        place: "Berlin",
        description: "",
      },
      {
        searchPortals: async () => ["https://careers.acme.de/jobs/other"],
        fetchPage: async () => ({
          ok: true,
          url: "https://careers.acme.de/jobs/other",
          html: jsonLdHtml({ title: "Office Manager", company: "Acme GmbH" }),
        }),
      },
    );

    expect(result).toEqual({ ok: false, reason: "not-found", message: LOOKUP_MESSAGES.notFound });
  });

  it("enforces per-user rate limiting", async () => {
    const now = Date.now();
    for (let i = 0; i < 10; i++) {
      expect(checkLookupRateLimit(now)).toBe(true);
    }
    expect(checkLookupRateLimit(now)).toBe(false);

    const result = await lookupPostingUrl({
      title: "Senior Frontend Engineer",
      company: "Acme GmbH",
      place: "Berlin",
      description: "",
    });
    expect(result).toEqual({ ok: false, reason: "rate-limited", message: LOOKUP_MESSAGES.rateLimited });
  });
});
