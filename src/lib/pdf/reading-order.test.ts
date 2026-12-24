import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { chromium, type Browser } from "playwright-core";
import { extractText, getDocumentProxy } from "unpdf";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import documentStyles from "@/components/documents/document.module.css";
import { ResumeDocument } from "@/components/documents/resume-document";
import { TailoredResume } from "@/components/documents/tailored-documents";
import { evaluateAtsReadiness } from "@/lib/ats-readiness";
import { demoProfile, demoResumeUnits } from "@/lib/demo-profile";
import { BUILT_IN_THEMES, DENSITIES, effectiveResumeLayout, printCss, squeeze, unitsToMm } from "@/lib/themes";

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

function compiledDocumentCss(): string {
  const raw = readFileSync("src/components/documents/document.module.css", "utf8");
  return raw.replace(/\.([a-zA-Z_][a-zA-Z0-9_-]*)/g, (full, name: string) =>
    // The module is a proxy without own keys, so ask it for the name.
    documentStyles[name] ? `.${documentStyles[name]}` : full,
  );
}

const executablePath = findChromiumExecutable();
const moduleCss = compiledDocumentCss();

/** `text` is in the PDF's own order; `visual` reads top to bottom, then across, as position-based parsers do. */
async function extractPdfText(browser: Browser, html: string, pageCss: string): Promise<{ text: string; visual: string; pages: number }> {
  const page = await browser.newPage();
  try {
    await page.setContent(
      `<!doctype html><html><head><style>${pageCss}\n${moduleCss}</style></head><body>${html}</body></html>`,
      { waitUntil: "domcontentloaded", timeout: 30_000 },
    );
    const pdf = new Uint8Array(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
    const doc = await getDocumentProxy(pdf);
    const { text } = await extractText(doc, { mergePages: true });
    const rows: string[] = [];
    for (let number = 1; number <= doc.numPages; number += 1) {
      const items = (await (await doc.getPage(number)).getTextContent()).items as { str: string; transform: number[] }[];
      const byRow = new Map<number, { x: number; str: string }[]>();
      for (const { str, transform } of items) {
        if (!str.trim()) continue;
        const y = Math.round(transform[5] / 3);
        byRow.set(y, [...(byRow.get(y) ?? []), { x: transform[4], str }]);
      }
      for (const [, row] of [...byRow].sort(([a], [b]) => b - a)) rows.push(row.sort((a, b) => a.x - b.x).map(({ str }) => str).join(" "));
    }
    return { text: text.replace(/\s+/g, " ").trim(), visual: rows.join(" ").replace(/\s+/g, " "), pages: doc.numPages };
  } finally {
    await page.close();
  }
}

describe.skipIf(!executablePath)("PDF text-extraction reading order & ATS mode", () => {
  let browser: Browser | undefined;

  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath,
      args: ["--disable-dev-shm-usage"],
      timeout: 60_000,
    });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    browser = undefined;
  }, 30_000);

  it("extracts linear non-scrambled text from ATS-safe single-column mode on a sidebar theme without ligature corruption", async () => {
    const modern = BUILT_IN_THEMES.find((t) => t.id === "modern")!;
    const profile = demoProfile();
    const html = renderToStaticMarkup(
      createElement(ResumeDocument, {
        theme: modern,
        profile,
        paper: "A4",
        layout: effectiveResumeLayout(modern.layout, { atsMode: true }),
        today: new Date(2026, 8, 28),
      }),
    );

    const { text } = await extractPdfText(browser!, html, printCss(modern, "A4"));

    // No fi/fl ligature corruption (e.g. U+FB01 in "first", "field", "Figma")
    expect(text).toContain("first year");
    expect(text).toContain("field researchers");
    expect(text).not.toMatch(/[\uFB00-\uFB06]/);

    // Strict linear top-to-bottom section order, Modern's spaced capitals
    // coming out as whole words, not letter by letter.
    const markers = [
      "Jane Doe",
      "jane.doe@example.com",
      "PROFILE",
      "EXPERIENCE",
      "Northwind Logistics",
      "PROJECTS",
      "EDUCATION",
      "CERTIFICATIONS",
      "PUBLICATIONS",
      "SKILLS",
      "LANGUAGES",
    ];
    let prevIndex = -1;
    for (const marker of markers) {
      const idx = text.indexOf(marker, prevIndex + 1);
      expect(idx, `Expected "${marker}" after index ${prevIndex} in extracted PDF text`).toBeGreaterThan(prevIndex);
      prevIndex = idx;
    }
  }, 60_000);

  it("extracts linear text from SIDE_HEADINGS (Folio) in ATS-safe mode and preserves Fit-to-one-page margins", async () => {
    const folio = BUILT_IN_THEMES.find((t) => t.id === "folio")!;
    const profile = demoProfile();
    const pageCss = printCss(folio, "A4", 2);

    // Theme margins + squeeze preserved (never forced 1in / 18mm)
    const squeezedPaddingY = squeeze(DENSITIES[folio.density], 2).paddingY;
    expect(pageCss).toContain(`margin: ${unitsToMm(squeezedPaddingY, "A4")}mm`);
    expect(pageCss).not.toContain("1in");
    expect(pageCss).not.toContain("18mm");

    const html = renderToStaticMarkup(
      createElement(TailoredResume, {
        resume: { units: demoResumeUnits(), theme: folio },
        profile,
        paper: "A4",
        followThemeLayout: true,
        atsMode: true,
        showPhoto: false,
        language: "English",
        includeReferences: false,
        sections: { order: ["summary", "experience", "projects", "education", "skills", "languages"], off: [] },
        fit: 2,
      }),
    );

    const { text } = await extractPdfText(browser!, html, pageCss);
    expect(text).toContain("workflow");
    expect(text).not.toMatch(/[\uFB00-\uFB06]/);
    const ordered = ["Jane Doe", "Profile", "Experience", "Projects", "Education", "Skills Design systems", "Languages"];
    let prev = -1;
    for (const label of ordered) {
      const idx = text.indexOf(label, prev + 1);
      expect(idx, `Expected "${label}" after index ${prev} in Folio ATS PDF`).toBeGreaterThan(prev);
      prev = idx;
    }
    expect(text).not.toContain("References");
  }, 60_000);

  it("never calls a layout ready when its printed text extracts broken", async () => {
    const profile = demoProfile();
    const summary = demoResumeUnits().find((unit) => unit.id === "summary")!.text;
    const sections = { order: ["summary", "experience", "projects", "education", "skills", "languages"], off: [] };

    for (const theme of BUILT_IN_THEMES) {
      for (const atsMode of [false, true]) {
        const html = renderToStaticMarkup(
          createElement(TailoredResume, {
            resume: { units: demoResumeUnits(), theme },
            profile,
            paper: "A4",
            followThemeLayout: true,
            atsMode,
            showPhoto: false,
            language: "English",
            includeReferences: false,
            sections,
          }),
        );
        const { text, visual } = await extractPdfText(browser!, html, printCss(theme, "A4"));
        // Headings must come out as words, and a position-based reader must get the summary in one piece.
        const broken = !/profile/i.test(text) || !visual.includes(summary);
        const report = evaluateAtsReadiness({
          profile,
          units: demoResumeUnits(),
          theme,
          effectiveLayout: effectiveResumeLayout(theme.layout, { atsMode }),
          sections,
        });
        const warned = report.findings.some((f) => f.category === "layout" && f.severity === "warning");
        expect(warned, `${theme.id}, ATS mode ${atsMode ? "on" : "off"}`).toBe(broken);
      }
    }
  }, 180_000);

  it("prints references in linear order in PDF when enabled, and omits when profile has none", async () => {
    const editorial = BUILT_IN_THEMES.find((t) => t.id === "editorial")!;
    const base = demoProfile();
    const withRefs = {
      ...base,
      references: [
        ...base.references,
        { id: "r2", name: "Maria Rossi", relation: "Design Director", company: "Fieldnote", email: "maria@example.com", phone: "+31 6 5555 0101" },
      ],
    };

    const withRefsHtml = renderToStaticMarkup(
      createElement(TailoredResume, {
        resume: { units: demoResumeUnits(), theme: editorial },
        profile: withRefs,
        paper: "A4",
        followThemeLayout: false,
        atsMode: true,
        showPhoto: false,
        language: "English",
        includeReferences: true,
        sections: { order: ["summary", "experience", "projects", "education", "references", "skills", "languages"], off: [] },
        fit: 2,
      }),
    );
    const { text: withText } = await extractPdfText(browser!, withRefsHtml, printCss(editorial, "A4", 2));
    const markers = [
      "References",
      "John Doe",
      "Former manager, Northwind Logistics",
      "john.doe@example.com",
      "Maria Rossi",
      "Design Director, Fieldnote",
      "maria@example.com",
    ];
    let prev = -1;
    for (const marker of markers) {
      const idx = withText.indexOf(marker, prev + 1);
      expect(idx, `Expected "${marker}" after index ${prev} in PDF text`).toBeGreaterThan(prev);
      prev = idx;
    }

    const withoutRefsHtml = renderToStaticMarkup(
      createElement(TailoredResume, {
        resume: { units: demoResumeUnits(), theme: editorial },
        profile: { ...base, references: [] },
        paper: "A4",
        followThemeLayout: false,
        atsMode: true,
        showPhoto: false,
        language: "English",
        includeReferences: true,
        sections: { order: ["summary", "experience", "projects", "education", "references", "skills", "languages"], off: [] },
        fit: 2,
      }),
    );
    const { text: withoutText } = await extractPdfText(browser!, withoutRefsHtml, printCss(editorial, "A4", 2));
    expect(withoutText).not.toContain("References");
  }, 60_000);
});
