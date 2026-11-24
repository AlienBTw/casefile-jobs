import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { chromium, type Browser } from "playwright-core";
import { extractText, getDocumentProxy } from "unpdf";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CoverLetterDocument } from "@/components/documents/cover-letter-document";
import { ResumeDocument } from "@/components/documents/resume-document";
import { demoLetterUnits, demoProfile } from "@/lib/demo-profile";
import { BUILT_IN_THEMES } from "@/lib/themes";

function findChromiumExecutable(): string | undefined {
  const fromEnv = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const defaultPath = chromium.executablePath();
  if (defaultPath && existsSync(defaultPath)) return defaultPath;

  const cacheRoot = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "ms-playwright") : "";
  if (cacheRoot && existsSync(cacheRoot)) {
    for (const dir of readdirSync(cacheRoot).filter((name) => name.startsWith("chromium_headless_shell-")).sort().reverse()) {
      const candidate = join(cacheRoot, dir, "chrome-headless-shell-win64", "chrome-headless-shell.exe");
      if (existsSync(candidate)) return candidate;
    }
    for (const dir of readdirSync(cacheRoot).filter((name) => name.startsWith("chromium-")).sort().reverse()) {
      const candidate = join(cacheRoot, dir, "chrome-win64", "chrome.exe");
      if (existsSync(candidate)) return candidate;
    }
  }

  for (const systemPath of [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ]) {
    if (existsSync(systemPath)) return systemPath;
  }
  return undefined;
}

const executablePath = findChromiumExecutable();

async function printHtmlAndInspect(browser: Browser, html: string): Promise<{ text: string; linkUrls: string[] }> {
  const page = await browser.newPage();
  try {
    await page.setContent(`<!doctype html><html><body>${html}</body></html>`, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    const pdf = new Uint8Array(await page.pdf({ printBackground: true }));
    const doc = await getDocumentProxy(pdf);
    const { text } = await extractText(doc, { mergePages: true });
    const linkUrls: string[] = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const pdfPage = await doc.getPage(i);
      const annotations = await pdfPage.getAnnotations();
      for (const annotation of annotations) {
        if (annotation.subtype === "Link" && typeof annotation.url === "string") {
          linkUrls.push(annotation.url);
        }
      }
    }
    return { text, linkUrls };
  } finally {
    await page.close();
  }
}

describe.skipIf(!executablePath)("PDF profile link annotations (#87, #140)", () => {
  let active = true;
  let browser: Browser | undefined;

  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath,
      args: ["--disable-dev-shm-usage"],
      timeout: 60_000,
    });
  }, 60_000);

  afterAll(async () => {
    active = false;
    await browser?.close();
    browser = undefined;
  }, 30_000);

  it("embeds clickable link annotations with readable labels in exported resume PDFs", async () => {
    expect(active).toBe(true);
    const editorial = BUILT_IN_THEMES[0];
    const base = demoProfile();
    const profile = {
      ...base,
      links: [...base.links, { id: "gh", label: "GitHub", url: "https://github.com/janedoe" }],
    };

    const labelHtml = renderToStaticMarkup(
      createElement(ResumeDocument, {
        theme: { ...editorial, linkStyle: "LABEL" },
        profile,
        paper: "A4",
        today: new Date(2026, 8, 28),
      }),
    );
    const labelPdf = await printHtmlAndInspect(browser!, labelHtml);
    const labelText = labelPdf.text.replace(/\s+/g, " ");
    expect(labelText).toContain("Rotterdam, Netherlands · Website · LinkedIn · GitHub");
    expect(labelText).not.toContain("linkedin.com/in/janedoe-example");
    expect(labelPdf.linkUrls).toEqual(
      expect.arrayContaining([
        "https://example.com/",
        "https://linkedin.com/in/janedoe-example",
        "https://github.com/janedoe",
      ]),
    );

    const addressHtml = renderToStaticMarkup(
      createElement(ResumeDocument, {
        theme: { ...editorial, linkStyle: "ADDRESS" },
        profile,
        paper: "A4",
        today: new Date(2026, 8, 28),
      }),
    );
    const addressPdf = await printHtmlAndInspect(browser!, addressHtml);
    const addressText = addressPdf.text.replace(/\s+/g, " ");
    expect(addressText).toContain("example.com · linkedin.com/in/janedoe-example · github.com/janedoe");
    expect(addressPdf.linkUrls).toContain("https://github.com/janedoe");
  }, 60_000);

  it("embeds clickable link annotations in exported cover letter PDFs", async () => {
    const editorial = BUILT_IN_THEMES[0];
    const base = demoProfile();
    const html = renderToStaticMarkup(
      createElement(CoverLetterDocument, {
        theme: editorial,
        paper: "A4",
        basics: base.basics,
        links: [...base.links, { id: "gh", label: "GitHub", url: "https://github.com/janedoe" }],
        units: demoLetterUnits(),
        company: "Ledgerly",
        location: "Amsterdam",
        tone: "WARM",
        date: new Date(Date.UTC(2026, 8, 27)),
        dateFormat: "DAY_MONTH_YEAR",
      }),
    );
    const pdf = await printHtmlAndInspect(browser!, html);
    expect(pdf.text).toContain("GitHub");
    expect(pdf.text).toContain("Website");
    expect(pdf.linkUrls).toEqual(
      expect.arrayContaining([
        "https://example.com/",
        "https://linkedin.com/in/janedoe-example",
        "https://github.com/janedoe",
      ]),
    );
  }, 60_000);
});
