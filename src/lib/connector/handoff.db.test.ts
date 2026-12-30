import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { sweepFinishedJobs } from "@/lib/jobs/retention";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase } from "@/test/db";

import { handOffFoundPosting, handOffPastedPosting, handsOffToClaude, PASTE_DAYS, readPastedPosting } from "./handoff";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const env = vi.hoisted(() => ({ DOSSIER_SECRET: "a".repeat(32), DOSSIER_DESKTOP_TOKEN: undefined as string | undefined }));
vi.mock("@/lib/env", () => ({ env }));
vi.mock("@/lib/job-search/find", () => ({ fullText: vi.fn(async () => "The whole text") }));
vi.mock("@/lib/jobs/zip-pdfs", () => ({ removeOldZips: async () => {} }));

const prisma = () => db.client!;
const promptOf = (url: string) => new URL(url).searchParams.get("q")!;
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  env.DOSSIER_DESKTOP_TOKEN = undefined;
  return resetDatabase(prisma());
});
afterAll(() => prisma().$disconnect());

describe("handing work to Claude chat (#221)", () => {
  it("only happens with the connector on and no AI model of Dossier's own", async () => {
    expect(await handsOffToClaude(false)).toBe(false);
    await saveSettings({ connectorEnabledAt: "2026-10-23T09:00:00.000Z" });
    expect(await handsOffToClaude(false)).toBe(true);
    expect(await handsOffToClaude(true)).toBe(false);
  });

  it("names a Find jobs posting by its id, kept with its whole text, for the connector's tools", async () => {
    const posting = {
      source: "JSEARCH",
      externalId: "j1",
      title: "Product Designer",
      company: "Acme",
      place: "Berlin",
      remote: null,
      salary: "",
      postedAt: null,
      url: "",
      via: "",
      description: "Figma",
      complete: false,
    } as const;
    const write = (await handOffFoundPosting(posting, "write")) as string;
    const stored = await prisma().posting.findFirstOrThrow({ where: { externalId: "j1" } });
    expect(stored).toMatchObject({ description: "The whole text", complete: true });
    expect(write).toMatch(/^https:\/\/claude\.ai\/new\?q=/);
    expect(promptOf(write)).toContain(`posting_id "${stored.id}" (Product Designer at Acme)`);
    expect(promptOf(write)).toContain("save_application");
    const score = promptOf((await handOffFoundPosting(posting, "score")) as string);
    expect(score).toContain("save_job_scores");
    expect(score).toContain("requirements, marking one covered only with evidence from my profile");
    expect(write.length).toBeLessThan(2000);
  });

  it("gives the desktop app the prompt to paste, not a claude.ai chat, and says whether an app is connected", async () => {
    env.DOSSIER_DESKTOP_TOKEN = "launch-token";
    const handoff = await handOffPastedPosting({ text: "Senior Designer", url: "" });
    const paste = await prisma().claudePaste.findFirstOrThrow();
    expect(handoff).toEqual({ prompt: expect.stringContaining(`paste_id "${paste.id}"`), kind: "write", connected: false });
    expect((handoff as { prompt: string }).prompt).toMatch(/^Using my Casefile Jobs connector: write/);
  });

  it("keeps a pasted posting for Claude for 14 days, however long, then the sweep deletes it", async () => {
    const text = "Senior Product Designer. ".repeat(500);
    const now = new Date("2026-10-23T09:00:00Z");
    const url = (await handOffPastedPosting({ text, url: "https://jobs.example/1" }, now)) as string;
    const id = /paste_id "([^"]+)"/.exec(promptOf(url))![1];
    expect(url.length).toBeLessThan(2000);
    expect(await readPastedPosting(id, now)).toEqual({ text, url: "https://jobs.example/1" });
    expect(await readPastedPosting("../nope", now)).toBeNull();

    // One of several profiles chosen in New application (E24-6) is named for get_profile and save_application.
    const backend = promptOf((await handOffPastedPosting({ text, url: "", profile: "Backend" }, now)) as string);
    expect(backend).toContain('get_profile (profile "Backend")');
    expect(backend).toContain('save_application (profile "Backend")');
    expect(promptOf(url)).not.toContain("profile \"");

    const later = new Date(now.getTime() + PASTE_DAYS * DAY + 1);
    expect(await readPastedPosting(id, later)).toBeNull();
    await sweepFinishedJobs(later, 24);
    expect(await prisma().claudePaste.count()).toBe(0);
  });
});
