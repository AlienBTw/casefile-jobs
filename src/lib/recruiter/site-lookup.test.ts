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
});
