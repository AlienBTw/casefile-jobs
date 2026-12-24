import { beforeEach, describe, expect, it, vi } from "vitest";

const httpMock = vi.hoisted(() => ({
  getSitePage: vi.fn(),
  robotsAllowed: vi.fn(),
}));

vi.mock("@/lib/startups/http", () => ({
  getSitePage: httpMock.getSitePage,
}));
vi.mock("@/lib/startups/robots", () => ({
  robotsAllowed: httpMock.robotsAllowed,
}));

import { discoverSameDomainLinks, extractContactsFromHtml, lookUpCompanySite } from "./site-lookup";

beforeEach(() => {
  httpMock.getSitePage.mockReset();
  httpMock.robotsAllowed.mockReset();
  httpMock.robotsAllowed.mockResolvedValue(true);
});

describe("extractContactsFromHtml", () => {
  it("extracts mailto links, visible text, obfuscated [at] addresses, and JSON-LD contacts on domain", () => {
    const html = `
      <html>
        <head>
          <script type="application/ld+json">
            {
              "@type": "Organization",
              "name": "Acme GmbH",
              "contactPoint": {
                "@type": "ContactPoint",
                "email": "talent@acme.de",
                "contactType": "Recruiting"
              }
            }
          </script>
        </head>
        <body>
          <a href="mailto:Jane.Doe@acme.de?subject=Hi">Jane Doe</a>
          <p>Reach our team at careers [at] acme [dot] de or jobs@acme.de</p>
          <a href="mailto:noreply@acme.de">No reply</a>
          <a href="mailto:datenschutz@acme.de">Datenschutz</a>
          <a href="mailto:privacy@acme.de">Privacy</a>
          <a href="mailto:legal@acme.de">Legal</a>
          <a href="mailto:partner@other.com">External</a>
        </body>
      </html>
    `;
    const contacts = extractContactsFromHtml(html, "https://acme.de/contact", "acme.de");
    expect(contacts.map((c) => c.email).sort()).toEqual([
      "careers@acme.de",
      "jane.doe@acme.de",
      "jobs@acme.de",
      "talent@acme.de",
    ]);
    expect(contacts.find((c) => c.email === "jane.doe@acme.de")).toMatchObject({
      name: "Jane Doe",
      source: "site",
      sourceUrl: "https://acme.de/contact",
      domain: "acme.de",
    });
    expect(contacts.find((c) => c.email === "talent@acme.de")).toMatchObject({
      role: "Recruiting",
      source: "site",
      sourceUrl: "https://acme.de/contact",
    });
  });
});

describe("names on a company page", () => {
  it("takes them only from a Person or a link the mailbox matches", () => {
    const html = `
      <a href="mailto:hr@acme.de">Our Team</a>
      <a href="mailto:careers@acme.de">View Openings</a>
      <a href="mailto:anna.roth@acme.de">Anna Roth</a>
      <script type="application/ld+json">[
        {"@type": "Organization", "name": "Acme Berlin", "email": "info@acme.de"},
        {"@type": "Person", "name": "Ben Kurz", "email": "bk@acme.de"}
      ]</script>
    `;
    const names = Object.fromEntries(extractContactsFromHtml(html, "https://acme.de/", "acme.de").map((c) => [c.email, c.name]));
    expect(names).toEqual({ "hr@acme.de": "", "careers@acme.de": "", "anna.roth@acme.de": "Anna Roth", "info@acme.de": "", "bk@acme.de": "Ben Kurz" });
  });
});

describe("discoverSameDomainLinks", () => {
  it("discovers same-domain contact/careers links and skips external, login, and binary links", () => {
    const html = `
      <a href="/impressum">Impressum</a>
      <a href="https://acme.de/join-our-team">Careers</a>
      <a href="https://acme.de/login">Login</a>
      <a href="https://acme.de/brochure.pdf">Contact PDF</a>
      <a href="https://external.example/contact">External</a>
    `;
    expect(discoverSameDomainLinks(html, "https://acme.de/", "acme.de")).toEqual([
      "https://acme.de/impressum",
      "https://acme.de/join-our-team",
    ]);
  });
});

describe("lookUpCompanySite", () => {
  it("respects robots.txt disallow and never fetches disallowed URLs", async () => {
    httpMock.robotsAllowed.mockImplementation(async (url: string) => !url.endsWith("/contact"));
    httpMock.getSitePage.mockImplementation(async (url: string) => ({
      ok: true,
      url,
      status: 200,
      html: "<html><head><title>Acme GmbH</title></head><body>jobs@acme.de</body></html>",
    }));

    const result = await lookUpCompanySite({ domain: "acme.de", company: "Acme GmbH", requireBrandMatch: true });
    expect(result.verified).toBe(true);
    expect(httpMock.getSitePage).not.toHaveBeenCalledWith("https://acme.de/contact", expect.anything());
  });

  it("stops immediately on HTTP 403 or 429", async () => {
    httpMock.getSitePage
      .mockResolvedValueOnce({
        ok: true,
        url: "https://acme.de/",
        status: 200,
        html: "<html><head><title>Acme GmbH</title></head></html>",
      })
      .mockResolvedValueOnce({ ok: false, status: 429, error: "Too Many Requests" });

    const result = await lookUpCompanySite({ domain: "acme.de", company: "Acme GmbH", requireBrandMatch: true });
    expect(result.refused).toBe(true);
    expect(httpMock.getSitePage).toHaveBeenCalledTimes(2);
  });

  it("blocks private hosts and platform hosts without making network calls", async () => {
    const priv = await lookUpCompanySite({ domain: "127.0.0.1", company: "Local" });
    expect(priv).toEqual({ verified: false, domain: "127.0.0.1", contacts: [], refused: false, pagesScanned: 0 });
    expect(httpMock.getSitePage).not.toHaveBeenCalled();

    const ats = await lookUpCompanySite({ domain: "boards.greenhouse.io", company: "Acme" });
    expect(ats.verified).toBe(false);
    expect(httpMock.getSitePage).not.toHaveBeenCalled();
  });

  it("rejects slug-guessed domains whose HTML title does not belong to the company", async () => {
    httpMock.getSitePage.mockResolvedValue({
      ok: true,
      url: "https://acme.de/",
      status: 200,
      html: "<html><head><title>Unrelated Bakery</title></head><body>info@acme.de</body></html>",
    });

    const result = await lookUpCompanySite({ domain: "acme.de", company: "Acme Cloud GmbH", requireBrandMatch: true });
    expect(result.verified).toBe(false);
    expect(result.contacts).toEqual([]);
    expect(httpMock.getSitePage).toHaveBeenCalledTimes(1);
  });

  it("crawls same-domain links discovered from / even when all default paths are allowed and 404", async () => {
    httpMock.getSitePage.mockImplementation(async (url: string) => {
      if (url === "https://acme.de/") {
        return {
          ok: true,
          url,
          status: 200,
          html: '<html><head><title>Acme GmbH</title></head><body><a href="/en/contact-us">Contact Us</a></body></html>',
        };
      }
      if (url === "https://acme.de/en/contact-us") {
        return {
          ok: true,
          url,
          status: 200,
          html: '<html><body><a href="mailto:talent@acme.de">Talent</a></body></html>',
        };
      }
      return { ok: false, status: 404, error: "Not found" };
    });

    const result = await lookUpCompanySite({ domain: "acme.de", company: "Acme GmbH", requireBrandMatch: true });
    expect(result.verified).toBe(true);
    expect(result.contacts.map((c) => c.email)).toEqual(["talent@acme.de"]);
    expect(httpMock.getSitePage).toHaveBeenCalledWith("https://acme.de/en/contact-us", expect.anything());
  });

  it("keeps apex-domain emails when scanning a careers subdomain and propagates AbortSignal", async () => {
    const controller = new AbortController();
    httpMock.getSitePage.mockImplementation(async (url: string) => {
      if (url === "https://jobs.acme.de/") {
        return {
          ok: true,
          url,
          status: 200,
          html: '<html><head><title>Acme Jobs</title></head><body><a href="mailto:jobs@acme.de">Apply</a></body></html>',
        };
      }
      return { ok: false, status: 404, error: "Not found" };
    });

    const result = await lookUpCompanySite({
      domain: "jobs.acme.de",
      company: "Acme",
      origin: "posting-url",
      signal: controller.signal,
    });
    expect(result.verified).toBe(true);
    expect(result.contacts.map((c) => c.email)).toEqual(["jobs@acme.de"]);
    expect(httpMock.robotsAllowed).toHaveBeenCalledWith("https://jobs.acme.de/", { signal: controller.signal });
    expect(httpMock.getSitePage).toHaveBeenCalledWith("https://jobs.acme.de/", expect.objectContaining({ signal: controller.signal }));
  });

  it("does not mark posting-url as verified when robots.txt blocks all pages or site refuses with 403/429", async () => {
    httpMock.robotsAllowed.mockResolvedValue(false);
    const blocked = await lookUpCompanySite({ domain: "board.example", company: "Acme", origin: "posting-url" });
    expect(blocked.verified).toBe(false);

    httpMock.robotsAllowed.mockResolvedValue(true);
    httpMock.getSitePage.mockResolvedValue({ ok: false, status: 403, error: "Forbidden" });
    const refused = await lookUpCompanySite({ domain: "board.example", company: "Acme", origin: "posting-url" });
    expect(refused.verified).toBe(false);
    expect(refused.refused).toBe(true);
  });

  it("does not mark posting-url as verified when all probed pages return 404 or redirect off-domain", async () => {
    httpMock.robotsAllowed.mockResolvedValue(true);
    httpMock.getSitePage.mockResolvedValue({ ok: false, status: 404, error: "Not found" });
    const all404 = await lookUpCompanySite({ domain: "acme.de", company: "Acme", origin: "posting-url" });
    expect(all404.verified).toBe(false);
    expect(all404.refused).toBe(false);
    expect(all404.pagesScanned).toBeGreaterThan(0);

    httpMock.getSitePage.mockResolvedValue({
      ok: true,
      url: "https://boards.greenhouse.io/acme",
      status: 200,
      html: "<html><head><title>Acme</title></head></html>",
    });
    const offDomain = await lookUpCompanySite({ domain: "acme.de", company: "Acme", origin: "posting-url" });
    expect(offDomain.verified).toBe(false);
    expect(offDomain.refused).toBe(false);
    expect(offDomain.pagesScanned).toBeGreaterThan(0);
  });

  it("keeps user and posting-email origins verified when brand match is not required and posting-url verified when a same-domain page returns 200", async () => {
    httpMock.robotsAllowed.mockResolvedValue(true);
    httpMock.getSitePage.mockResolvedValue({ ok: false, status: 404, error: "Not found" });

    const userOrigin = await lookUpCompanySite({ domain: "acme.de", company: "Acme", origin: "user" });
    expect(userOrigin.verified).toBe(true);

    const emailOrigin = await lookUpCompanySite({ domain: "acme.de", company: "Acme", origin: "posting-email" });
    expect(emailOrigin.verified).toBe(true);

    httpMock.getSitePage.mockImplementation(async (url: string) =>
      url === "https://acme.de/contact"
        ? { ok: true, url, status: 200, html: "<html><head><title>Acme</title></head></html>" }
        : { ok: false, status: 404, error: "Not found" },
    );
    const postingWith200 = await lookUpCompanySite({ domain: "acme.de", company: "Acme", origin: "posting-url" });
    expect(postingWith200.verified).toBe(true);
  });
});
