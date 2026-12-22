import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockSearchPostings } = vi.hoisted(() => ({
  mockSearchPostings: vi.fn(),
}));

vi.mock("@/lib/job-search/config", () => ({
  loadJobSearchConfig: vi.fn(async () => ({ portals: [], saved: true, freehire: { url: "https://freehire.me" } })),
  enabledPortals: vi.fn(() => ["FREEHIRE", "JSEARCH"]),
  credentialsFor: vi.fn(() => ({})),
  requestContext: vi.fn(() => ({})),
}));

vi.mock("@/lib/job-search/sources", () => ({
  sourceInfo: vi.fn(() => ({ countries: null })),
}));

vi.mock("@/lib/job-search/index", () => ({
  searchPostings: mockSearchPostings,
}));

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

  it.each([
    ["Product Designer", "Senior Product Designer"],
    ["Product Designer", "Lead Product Designer"],
    ["Senior Product Designer", "Product Designer"],
    ["Software Engineer", "Software Engineer, Payments"],
    ["Software Engineer", "Software Engineer - Payments"],
    ["Senior Machine Learning Platform Engineer", "Senior Machine Learning Engineer"],
  ])("rejects %s against a page for %s", (title, pageTitle) => {
    const html = jsonLdHtml({ title: pageTitle, company: "Acme GmbH" });
    expect(verifyPostingPage(html, "https://careers.acme.de/roles/4", { title, company: "Acme GmbH" })).toEqual({
      ok: false,
      reason: "mismatch",
    });
  });

  it.each([
    ["Remote Sensing Engineer", "Sensing Engineer"],
    ["Career Coach", "Coach"],
    ["Job Coach", "Coach"],
    ["Hybrid Cloud Engineer", "Cloud Engineer"],
    ["Onsite Support Engineer", "Support Engineer"],
    ["Full-time Recruiter", "Recruiter"],
    ["Advisor", "Advisor, Careers"],
  ])("keeps words that name the job: %s is not %s", (first, second) => {
    for (const [title, pageTitle] of [[first, second], [second, first]] as const) {
      const html = jsonLdHtml({ title: pageTitle, company: "Acme GmbH" });
      expect(verifyPostingPage(html, "https://careers.acme.de/roles/6", { title, company: "Acme GmbH" }).ok).toBe(false);
    }
  });

  it.each([
    "Senior Frontend Engineer (Remote)",
    "Frontend Engineer, Senior, Full-time",
    "Senior Frontend Engineer (m/w/d) - Remote",
    "Senior Frontend Engineer [Hybrid / On-site]",
    "Senior Frontend Engineer | Careers",
  ])("ignores decoration and word order in %s", (pageTitle) => {
    const html = jsonLdHtml({ title: pageTitle, company: "Acme GmbH" });
    expect(verifyPostingPage(html, "https://careers.acme.de/roles/5", target).ok).toBe(true);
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
    vi.useRealTimers();
    vi.restoreAllMocks();
    mockSearchPostings.mockReset();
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

  it("bounds a hanging injected searchPortals by the lookup deadline and returns a friendly result", async () => {
    vi.useFakeTimers();
    const start = Date.now();
    let settled = false;

    const promise = lookupPostingUrl(
      {
        title: "Senior Frontend Engineer",
        company: "Acme GmbH",
        place: "Berlin",
        description: "",
      },
      {
        searchPortals: () => new Promise(() => {}),
      },
    ).then((res) => {
      settled = true;
      return res;
    });

    await vi.advanceTimersByTimeAsync(15_000);
    const result = await promise;
    const elapsed = Date.now() - start;

    expect(settled).toBe(true);
    expect(elapsed).toBeLessThanOrEqual(15_000);
    expect(result).toEqual({ ok: false, reason: "network", message: LOOKUP_MESSAGES.network });
  });

  it("still verifies description URLs when portal discovery times out", async () => {
    vi.useFakeTimers();

    const promise = lookupPostingUrl(
      {
        title: "Senior Frontend Engineer",
        company: "Acme GmbH",
        place: "Berlin",
        description: "Apply at https://boards.greenhouse.io/acme/jobs/55",
      },
      {
        searchPortals: () => new Promise(() => {}),
        fetchPage: async (url) => ({
          ok: true,
          url,
          html: jsonLdHtml({ title: "Senior Frontend Engineer", company: "Acme GmbH" }),
        }),
      },
    );

    await vi.advanceTimersByTimeAsync(15_000);
    const result = await promise;
    expect(result).toEqual({ ok: true, url: "https://boards.greenhouse.io/acme/jobs/55" });
  });

  it("passes abort signal to default searchPortals and keeps URLs found before a hung portal times out", async () => {
    vi.useFakeTimers();
    let hungSignal: AbortSignal | undefined;

    mockSearchPostings.mockImplementation(async (source, _creds, _query, _next, context) => {
      if (source === "FREEHIRE") {
        return {
          postings: [
            {
              title: "Senior Frontend Engineer",
              company: "Acme GmbH",
              url: "https://boards.greenhouse.io/acme/jobs/77",
            },
          ],
          next: null,
        };
      }
      hungSignal = context?.signal;
      return new Promise(() => {});
    });

    const promise = lookupPostingUrl(
      {
        title: "Senior Frontend Engineer",
        company: "Acme GmbH",
        place: "Berlin",
        description: "",
      },
      {
        fetchPage: async (url) => ({
          ok: true,
          url,
          html: jsonLdHtml({ title: "Senior Frontend Engineer", company: "Acme GmbH" }),
        }),
      },
    );

    await vi.advanceTimersByTimeAsync(15_000);
    const result = await promise;

    expect(hungSignal).toBeDefined();
    expect(hungSignal?.aborted).toBe(true);
    expect(result).toEqual({ ok: true, url: "https://boards.greenhouse.io/acme/jobs/77" });
  });
});
