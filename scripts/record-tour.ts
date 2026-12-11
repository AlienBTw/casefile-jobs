/**
 * Records the Casefile Jobs product tour against a running production server
 * (default http://127.0.0.1:3100) with demo data and fake AI/Jobs/Google,
 * burns in on-screen chapter titles, and encodes `site/tour.mp4` (H.264) plus
 * `site/tour-poster.jpg`.
 *
 * Usage:
 *   DATABASE_URL="file:..." corepack yarn tsx scripts/record-tour.ts
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright-core";

import { createPrismaClient } from "../src/lib/database";

const BASE_URL = process.env.TOUR_BASE_URL ?? "http://127.0.0.1:3100";
const FAKE_GOOGLE_URL = process.env.FAKE_GOOGLE_URL ?? "http://127.0.0.1:3997";
const PASSWORD = process.env.TOUR_PASSWORD ?? "e2e-password";
const OUT_MP4 = path.resolve("site/tour.mp4");
const OUT_POSTER = path.resolve("site/tour-poster.jpg");
const OUT_CHAPTERS = path.resolve("scratch/tour-chapters.json");

const POSTING = `Ledgerly: Senior Product Designer, Payments
Amsterdam (hybrid, 3 days in office) · €75,000–€90,000

What we're looking for
- 5+ years of product design
- You've built or maintained a design system
- Strong prototyping skills in Figma
- Experience with Kubernetes
- Dutch is a plus`;

type Chapter = {
  title: string;
  label: string;
  startSec: number;
};

function findChromium(): string | undefined {
  const defaultPath = chromium.executablePath();
  if (fs.existsSync(defaultPath)) return defaultPath;
  const msPlaywright = path.join(os.homedir(), "AppData", "Local", "ms-playwright");
  if (!fs.existsSync(msPlaywright)) return undefined;
  const dirs = fs.readdirSync(msPlaywright).filter((d) => d.startsWith("chromium-")).sort().reverse();
  for (const dir of dirs) {
    const candidate = path.join(msPlaywright, dir, "chrome-win64", "chrome.exe");
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

const linger = (page: Page, ms = 1500) => page.waitForTimeout(ms);

async function smoothScroll(page: Page, y: number, steps = 12) {
  const startY = await page.evaluate(() => window.scrollY);
  for (let i = 1; i <= steps; i++) {
    const nextY = startY + ((y - startY) * i) / steps;
    await page.evaluate((pos) => window.scrollTo(0, pos), nextY);
    await page.waitForTimeout(45);
  }
}

const column = (page: Page, name: string) =>
  page.locator("section", { has: page.getByRole("heading", { name: new RegExp(`^${name}`) }) });

async function ensureDemoState(db: ReturnType<typeof createPrismaClient>) {
  // Ensure Kestrel Maps is in SENT so the board drag-and-drop works reliably.
  await db.application.updateMany({
    where: { company: "Kestrel Maps" },
    data: { status: "SENT" },
  });

  // Ensure Inbox has populated demo replies.
  const apps = await db.application.findMany({ select: { id: true, company: true } });
  const ids = Object.fromEntries(apps.map((a) => [a.company, a.id]));
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);
  const replies = [
    { app: "Kestrel Maps", from: ["Priya Raman", "priya.raman@kestrelmaps.example"], subject: "Re: Application: Product Designer, Mobile", hours: 2, kind: "INTERVIEW", summary: "Invites you to a 30-minute intro call and asks when you're free next week.", questions: ["Which times next week work for you?"], suggested: "INTERVIEW", handled: false },
    { app: "Tidewater Energy", from: ["Marco Lindqvist", "m.lindqvist@tidewater.example"], subject: "Re: Senior UX Designer", hours: 26, kind: "QUESTION", summary: "Asks for your salary expectations and when you could start.", questions: ["What are your salary expectations?", "When could you start?"], suggested: null, handled: false },
    { app: null, from: ["Harbour Freight Talent", "talent@harbourfreight.example"], subject: "Your profile caught our eye", hours: 30, kind: null, summary: "", questions: [], suggested: null, handled: false },
    { app: "Meridian Bank", from: ["Meridian Bank Careers", "no-reply@meridianbank.example"], subject: "We've received your application", hours: 50, kind: "ACKNOWLEDGEMENT", summary: "Confirms they received your application and will be in touch.", questions: [], suggested: null, handled: true },
  ] as const;
  for (const [index, reply] of replies.entries()) {
    await db.emailMessage.upsert({
      where: { id: `tour-${index}` },
      update: {},
      create: {
        id: `tour-${index}`,
        gmailId: `tour-${index}`,
        threadId: `tour-thread-${index}`,
        applicationId: reply.app ? ids[reply.app] : null,
        direction: "INCOMING",
        fromName: reply.from[0],
        fromAddress: reply.from[1],
        toAddress: "jane.doe@gmail.example",
        subject: reply.subject,
        body: `${reply.summary}\n\nBest,\n${reply.from[0]}`,
        sentAt: hoursAgo(reply.hours),
        kind: reply.kind,
        summary: reply.summary,
        questions: JSON.stringify(reply.questions),
        suggestedStatus: reply.suggested,
        classifiedWith: reply.kind ? "classify-reply@2" : null,
        handledAt: reply.handled ? hoursAgo(reply.hours) : null,
      },
    });
  }
  await db.googleAccount.updateMany({ data: { lastSyncAt: new Date() } });
}

function encodeWithChapters(rawWebm: string, chapters: Chapter[]) {
  // Build ffmpeg drawtext filter chain for sleek lower-left chapter pills (3.2s each).
  const filters = chapters.map((ch, idx) => {
    const safeText = ch.title.replace(/:/g, "\\:").replace(/'/g, "");
    const t0 = ch.startSec + 0.3;
    const t1 = t0 + 3.2;
    return [
      `drawtext=text='${String(idx + 1).padStart(2, "0")} · ${safeText}'`,
      `x=36:y=h-72`,
      `fontsize=24:fontcolor=0xf4f2ed`,
      `box=1:boxcolor=0x1d1c1a@0.88:boxborderw=14`,
      `enable='between(t,${t0.toFixed(2)},${t1.toFixed(2)})'`,
    ].join(":");
  });

  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      rawWebm,
      "-vf",
      filters.join(","),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-crf",
      "24",
      "-preset",
      "slow",
      "-movflags",
      "+faststart",
      "-an",
      OUT_MP4,
    ],
    { stdio: "inherit" },
  );

  // Extract poster frame from ~6s (or tailored resume chapter) so it shows the clean app UI.
  const posterSec = chapters[4]?.startSec ? chapters[4].startSec + 12 : 5;
  execFileSync(
    "ffmpeg",
    ["-y", "-ss", String(posterSec), "-i", OUT_MP4, "-frames:v", "1", "-q:v", "3", OUT_POSTER],
    { stdio: "inherit" },
  );
}

async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("DATABASE_URL is required");
  const db = createPrismaClient(dbUrl);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "casefile-tour-"));
  const browser = await chromium.launch({ executablePath: findChromium() });
  const chapters: Chapter[] = [];

  try {
    await ensureDemoState(db);

    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
      recordVideo: { dir: tmpDir, size: { width: 1280, height: 720 } },
    });
    const page = await context.newPage();
    const tStart = Date.now();
    const mark = (label: string, title: string) => {
      const startSec = Math.max(0, Math.round((Date.now() - tStart) / 1000));
      chapters.push({ label, title, startSec });
      console.log(`Chapter @ ${startSec}s: ${label} — ${title}`);
    };

    // Chapter 1: Sign in & Settings (AI model, search, Google)
    mark("Sign in & settings", "First run, AI model & settings");
    await page.goto(`${BASE_URL}/login`);
    await linger(page, 1200);
    await page.getByLabel("Password", { exact: true }).pressSequentially(PASSWORD, { delay: 45 });
    await linger(page, 500);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(`${BASE_URL}/`);
    await linger(page, 1600);

    // Connect fake Google if not already connected so Inbox & Calendar are live
    await page.goto(`${BASE_URL}/settings?section=google`);
    const connectedStatus = page.getByRole("status").filter({ hasText: "Connected as" });
    if (!(await connectedStatus.isVisible().catch(() => false))) {
      await page.getByLabel("Client ID").fill("e2e-google-client.apps.googleusercontent.com");
      await page.getByLabel("Client ID").press("Enter");
      await page.getByLabel("Client secret").fill("e2e-google-secret");
      await page.getByLabel("Client secret").press("Enter");
      await page.getByRole("link", { name: "Connect Google account" }).click();
      await connectedStatus.waitFor();
    }
    await page.goto(`${BASE_URL}/settings`);
    await page.getByRole("heading", { level: 1, name: "Settings" }).waitFor();
    await linger(page, 2800);

    // Chapter 2: Profile
    mark("Profile", "Your profile, written once");
    await page.goto(`${BASE_URL}/profile`);
    await page.getByLabel("Full name").waitFor();
    await linger(page, 2200);
    await smoothScroll(page, 420);
    await linger(page, 2200);
    await smoothScroll(page, 0);
    await linger(page, 1000);

    // Chapter 3: Base resume & ATS check
    mark("Resume & ATS", "Base resume, themes & ATS check");
    await page.goto(`${BASE_URL}/resume`);
    await page.getByRole("button", { name: "Editorial theme, in use" }).waitFor();
    await linger(page, 2200);
    for (const theme of ["Classic", "Modern", "Editorial"]) {
      await page.getByRole("button", { name: `${theme} theme` }).click();
      await page.getByRole("button", { name: `${theme} theme, in use` }).waitFor();
      await linger(page, 1800);
    }

    // Chapter 4: Find jobs
    mark("Find jobs", "Positions & job search");
    await page.goto(`${BASE_URL}/jobs`);
    const searchBtn = page.getByRole("search", { name: "Search postings" }).getByRole("button", { name: "Search" });
    if (await searchBtn.isVisible().catch(() => false)) {
      await searchBtn.click();
    }
    await page.getByRole("heading", { level: 2, name: "Senior Product Designer, Payments" }).first().waitFor({ timeout: 20_000 });
    await linger(page, 2500);
    await page.getByText("Product Designer, Logistics").first().click();
    await linger(page, 2200);

    // Chapter 5: New application (paste posting + match)
    mark("New application", "Paste a posting & check fit");
    await page.goto(`${BASE_URL}/new?fresh=1`);
    await linger(page, 1000);
    await page.getByLabel("Job posting").fill(POSTING);
    await linger(page, 1200);
    await page.getByRole("button", { name: "Read the posting" }).click();
    const match = page.getByRole("heading", { name: "What I read from the posting" });
    await match.waitFor({ timeout: 20_000 });
    await linger(page, 1800);
    await smoothScroll(page, 240);
    await linger(page, 2600);
    await page.getByRole("button", { name: "Write resume and letter" }).first().click();
    await page.waitForURL(/\/applications\/c/, { timeout: 30_000 });

    // Chapter 6: Tailored resume, chat & cover letter
    mark("Tailored documents", "Tailored resume, chat & cover letter");
    await page.getByRole("article", { name: "Resume" }).waitFor();
    await linger(page, 2500);
    const ask = page.getByRole("textbox", { name: "Ask for a change" });
    await ask.pressSequentially("Make the summary shorter", { delay: 45 });
    await linger(page, 700);
    await ask.press("Enter");
    await page.getByRole("log", { name: "Conversation" }).getByText("Done. I made the summary shorter.").waitFor({ timeout: 20_000 });
    await linger(page, 2500);
    await page.getByRole("tab", { name: "Cover letter" }).click();
    await page.locator('[data-unit="greeting"]').waitFor();
    await linger(page, 2800);

    // Chapter 7: Recruiter contacts
    mark("Recruiter contacts", "Recruiter & hiring contacts");
    await page.getByRole("tab", { name: "Job posting" }).click();
    await page.getByRole("heading", { name: /Recruiter/i }).waitFor();
    await linger(page, 2000);
    await smoothScroll(page, 320);
    await linger(page, 2500);

    // Chapter 8: Board, Inbox & Calendar
    mark("Board, inbox & calendar", "Board, Gmail inbox & calendar");
    await page.goto(`${BASE_URL}/applications?filter=active`);
    await page.getByText("Kestrel Maps", { exact: true }).first().waitFor();
    await linger(page, 1500);
    const card = column(page, "Sent").locator("li", { hasText: "Kestrel Maps" });
    const from = await card.boundingBox();
    const to = await column(page, "Screening").boundingBox();
    if (from && to) {
      await page.mouse.move(from.x + 60, from.y + 30);
      await page.mouse.down();
      await page.mouse.move(from.x + 80, from.y + 40, { steps: 6 });
      await page.mouse.move(to.x + 120, to.y + 200, { steps: 28 });
      await page.mouse.up();
    }
    await linger(page, 2000);

    await page.goto(`${BASE_URL}/inbox`);
    await page.getByRole("region", { name: "Needs an answer" }).waitFor();
    await linger(page, 3000);

    // Add a couple of calendar events if needed and view dashboard + calendar
    const northstar = await db.application.findFirst({ where: { company: "Northstar Health" }, select: { nextInterviewAt: true } });
    if (northstar?.nextInterviewAt) {
      const iv = northstar.nextInterviewAt;
      const start = new Date(iv.getFullYear(), iv.getMonth(), iv.getDate(), 9, 30).toISOString();
      const end = new Date(iv.getFullYear(), iv.getMonth(), iv.getDate(), 9, 45).toISOString();
      await fetch(`${FAKE_GOOGLE_URL}/test/events`, {
        method: "POST",
        body: JSON.stringify({ summary: "Stand-up", start: { dateTime: start }, end: { dateTime: end } }),
      }).catch(() => {});
    }
    await page.goto(`${BASE_URL}/`);
    await page.getByRole("heading", { level: 1, name: /^Good/ }).waitFor();
    await linger(page, 3500);

    const video = page.video();
    await context.close();
    const rawWebm = await video?.path();
    if (!rawWebm || !fs.existsSync(rawWebm)) throw new Error("Playwright did not produce a video file");

    fs.mkdirSync(path.dirname(OUT_CHAPTERS), { recursive: true });
    fs.writeFileSync(OUT_CHAPTERS, JSON.stringify(chapters, null, 2));

    encodeWithChapters(rawWebm, chapters);
    const stat = fs.statSync(OUT_MP4);
    console.log(`Generated ${OUT_MP4} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`);
    console.log(`Generated ${OUT_POSTER}`);
  } finally {
    await browser.close();
    await db.$disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
