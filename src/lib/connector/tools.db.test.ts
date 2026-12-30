import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DocumentKind } from "@/generated/prisma/enums";
import { trimmedSchema, unitsSchema } from "@/lib/application-data";
import { updateDocuments } from "@/lib/document-units";
import { askSource } from "@/lib/job-search/find";
import type { FoundPosting } from "@/lib/job-search/search";
import { startJob } from "@/lib/jobs/runner";
import { keepFound } from "@/lib/library";
import { FETCH_MESSAGES } from "@/lib/posting-fetch";
import { copyProfile } from "@/lib/profiles";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { seedBuiltIns } from "../../../prisma/seed/built-ins";
import { seedDemo } from "../../../prisma/seed/demo";

import { handOffPastedPosting } from "./handoff";
import { challengeOf, exchangeCode, issueCode, registerClient } from "./oauth";

// The Claude connector's tools (#221), called as Claude calls them, through
// /api/mcp, against the test database with the demo data.

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
// Passed through, so one test can make the write fail.
vi.mock("@/lib/document-units", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/document-units")>();
  return { ...actual, updateDocuments: vi.fn(actual.updateDocuments) };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(40), DOSSIER_PASSWORD: "argon2id:m=19456,t=2,p=1:c2FsdA:aGFzaA" } }));
const fake = vi.hoisted(() => ({ aiUsable: false, fetched: { ok: true, text: "Fetched posting text", url: "https://jobs.example/fetched" } as Record<string, unknown> }));
vi.mock("@/lib/ai/config", () => ({ isAiUsable: async () => fake.aiUsable }));
vi.mock("@/lib/posting-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/posting-fetch")>()),
  fetchPosting: vi.fn(async () => fake.fetched),
}));
vi.mock("@/lib/job-search/find", () => ({
  fullText: vi.fn(async () => "The whole posting from its source"),
  askSource: vi.fn(async () => ({ ok: true, source: "JSEARCH", postings: [found("p3", "Page two posting")], next: null })),
}));
vi.mock("@/lib/jobs/runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jobs/runner")>()),
  startJob: vi.fn(async () => "draft-job"),
}));

import { POST } from "@/app/api/mcp/route";

const prisma = () => db.client!;
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";

function found(id: string, title: string, complete = true) {
  return {
    source: "JSEARCH" as const,
    externalId: id,
    title,
    company: "Acme",
    place: "Berlin",
    remote: null,
    salary: "",
    postedAt: null,
    url: `https://jobs.example/${id}`,
    via: "",
    description: complete ? `${title}: Figma, design systems.` : "The start",
    complete,
  };
}

let token = "";
beforeEach(async () => {
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await seedDemo(prisma(), { now: new Date("2026-10-23T09:00:00Z") });
  await saveSettings({ connectorEnabledAt: "2026-10-23T09:00:00.000Z", strict: false });
  fake.aiUsable = false;
  fake.fetched = { ok: true, text: "Fetched posting text", url: "https://jobs.example/fetched" };
  const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
  const verifier = "v".repeat(50);
  const code = await issueCode({ clientId, redirectUri: CLAUDE, codeChallenge: challengeOf(verifier), resource: "" });
  token = (await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier })).access_token;
});
afterAll(() => prisma().$disconnect());

async function bearer(scope?: string) {
  const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
  const verifier = "v".repeat(50);
  const code = await issueCode({ clientId, redirectUri: CLAUDE, codeChallenge: challengeOf(verifier), resource: "", scope });
  return (await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier })).access_token;
}

/** Calls a tool; its text answer, parsed when it's JSON, and whether it's an error. */
async function tool(name: string, args: Record<string, unknown> = {}, access = token): Promise<{ isError: boolean; text: string; json: Record<string, unknown> & unknown[] }> {
  const response = await POST(
    new Request("https://dossier.example/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${access}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  const body = await response.text();
  const { result } = JSON.parse(body.trimStart().startsWith("{") ? body : body.split("\n").find((line) => line.startsWith("data: "))!.slice(6));
  const text = result.content[0].text as string;
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // A plain message.
  }
  return { isError: result.isError ?? false, text, json: json as Record<string, unknown> & unknown[] };
}

/** A kept search with what it found, in the library as a search keeps it (E22-5). */
const storeSearch = async (postings: unknown[]) => {
  const search = await prisma().postingSearch.create({
    data: {
      source: "JSEARCH",
      query: { keywords: "designer", place: "Berlin", country: "de", radiusKm: 25, remoteOnly: false, postedWithin: "any" },
      portals: [{ id: "JSEARCH", status: "done", found: postings.length, next: "page:2", message: null }],
      found: postings.length,
    },
  });
  await keepFound(search.id, "JSEARCH", postings as FoundPosting[]);
  return search;
};

describe("the Claude connector's tools (#221)", () => {
  it("lists the applications, newest first, by status, and reads one without notes, sender or signature", async () => {
    const all = await tool("list_applications");
    expect(all.json.length).toBeGreaterThan(3);
    expect(all.json[0]).toMatchObject({ status: expect.any(String), link: expect.stringMatching(/^https:\/\/dossier\.example\/applications\//) });
    const drafts = await tool("list_applications", { status: "DRAFT", limit: 2 });
    expect(drafts.json.every((row) => (row as { status: string }).status === "Draft")).toBe(true);
    const skipped = await tool("list_applications", { limit: 1, offset: 1 });
    expect(skipped.json).toHaveLength(1);
    expect(skipped.json[0]).not.toEqual((await tool("list_applications", { limit: 1, offset: 0 })).json[0]);
    expect((await tool("list_applications", { offset: 10_001 })).isError).toBe(true);

    const ledgerly = await prisma().application.findFirstOrThrow({ where: { company: "Ledgerly" }, include: { documents: true } });
    await prisma().note.create({ data: { applicationId: ledgerly.id, body: "Private: salary floor 80k" } });
    const one = await tool("get_application", { id: ledgerly.id });
    expect(one.json).toMatchObject({ id: ledgerly.id, company: "Ledgerly", link: `https://dossier.example/applications/${ledgerly.id}` });
    expect(one.json.resume).toContain("## Summary");
    expect(one.text).not.toContain("Private: salary floor");
    expect(one.json.cover_letter).not.toContain("## Sender");
    expect(one.json.cover_letter).not.toContain("## Signature");
    expect(await tool("get_application", { id: "gone" })).toMatchObject({ isError: true, text: "That application no longer exists." });
  });

  it("moves an application along, approving a job agent draft first", async () => {
    const ledgerly = await prisma().application.findFirstOrThrow({ where: { company: "Ledgerly" } });
    await prisma().application.update({ where: { id: ledgerly.id }, data: { status: "DRAFT", awaitingReview: true } });
    await prisma().agentCandidate.create({ data: { source: "JSEARCH", externalId: "agent-1", dedupeKey: "agent-1", status: "DRAFTED", applicationId: ledgerly.id } });
    expect((await tool("set_application_status", { id: ledgerly.id, status: "SENT" })).json).toEqual({ id: ledgerly.id, status: "Sent", changed: true });
    expect(await prisma().application.findUniqueOrThrow({ where: { id: ledgerly.id } })).toMatchObject({ status: "SENT", awaitingReview: false });
    expect((await tool("set_application_status", { id: ledgerly.id, status: "SENT" })).json).toMatchObject({ changed: false });
    expect(await tool("set_application_status", { id: "gone", status: "SENT" })).toMatchObject({ isError: true });
  });

  it("reads a posting from wherever Claude got it", async () => {
    const search = await storeSearch([found("p1", "Product Designer"), found("p2", "Brand Designer", false)]);
    expect((await tool("get_posting", { search_id: search.id, number: 1 })).json).toMatchObject({ title: "Product Designer", url: "https://jobs.example/p1" });
    expect((await tool("get_posting", { search_id: search.id, number: 2 })).json.text).toContain("The whole posting from its source");
    expect(await tool("get_posting", { search_id: search.id, number: 9 })).toMatchObject({ isError: true });

    const row = await prisma().posting.create({ data: { source: "JSEARCH", externalId: "p9", title: "UX Writer", company: "Acme", description: "The start", complete: false } });
    expect((await tool("get_posting", { posting_id: row.id })).json).toMatchObject({ title: "UX Writer", text: expect.stringContaining("The whole posting from its source") });
    expect(await tool("get_posting", { posting_id: "gone" })).toMatchObject({ isError: true, text: "That posting is no longer in Casefile Jobs. Open it again from Find jobs." });

    const chat = (await handOffPastedPosting({ text: "Pasted: Senior Designer at Acme", url: "https://jobs.example/pasted" })) as string;
    const pasteId = /paste_id "([^"]+)"/.exec(new URL(chat).searchParams.get("q")!)![1];
    expect((await tool("get_posting", { paste_id: pasteId })).json).toMatchObject({ text: "Pasted: Senior Designer at Acme", url: "https://jobs.example/pasted" });
    expect(await tool("get_posting", { paste_id: "00000000-0000-0000-0000-000000000000" })).toMatchObject({ isError: true });

    expect((await tool("get_posting", { posting_url: "https://jobs.example/fetched" })).json).toMatchObject({ text: "Fetched posting text" });
    fake.fetched = { ok: false, error: "That page couldn't be reached." };
    expect((await tool("get_posting", { posting_url: "https://jobs.example/broken" })).text).toBe(
      "That page couldn't be reached. Ask the user for the posting's text, and pass it as posting_text to save_application or draft_application.",
    );
    expect(await tool("get_posting")).toMatchObject({ isError: true, text: "Give posting_id, paste_id, search_id and number, or posting_url." });
  });

  it("names only inputs get_posting has when it can't read a posting, and keeps the other tools' messages", async () => {
    const ask = "Ask the user for the posting's text, and pass it as posting_text to save_application or draft_application.";
    const gone = "00000000-0000-0000-0000-000000000000";
    const url = "https://jobs.example/broken";
    const written = {
      details: { company: "Acme", role: "Designer" },
      resume: { summary: "", roles: [], skills: [] },
      cover_letter: { paragraphs: [{ text: "Hi" }] },
    };
    expect((await tool("get_posting", { paste_id: gone })).text).toBe(`That pasted posting is no longer kept. ${ask}`);
    expect((await tool("save_application", { ...written, paste_id: gone })).text).toBe("That pasted posting is no longer kept. Paste it into New application again, or here as posting_text.");
    // get_posting drops a posting_text it's sent, so it must not ask for one.
    expect((await tool("get_posting", { posting_text: "Designer at Acme" })).text).toBe("Give posting_id, paste_id, search_id and number, or posting_url.");
    expect((await tool("save_application", written)).text).toBe("Give posting_id, paste_id, search_id and number, posting_url, or posting_text.");

    fake.fetched = { ok: true, text: "Home About", url, doubtful: true };
    expect((await tool("get_posting", { posting_url: url })).text).toBe(`${FETCH_MESSAGES.doubtful} ${ask}`);
    expect((await tool("save_application", { ...written, posting_url: url })).text).toBe(`${FETCH_MESSAGES.doubtful} Paste the posting's text as posting_text instead.`);
  });

  it("says what a score is missing when there's nothing to look it up by, and saves the rest", async () => {
    const search = await storeSearch([found("p1", "Product Designer")]);
    const score = { score: 70, reasons: ["Figma."] };
    const needsSearch = "Not saved: number 1. A numbered posting needs the search_id it came from.";
    const needsPosting = "Not saved: 1 score with no posting named. Each needs number with search_id, or posting_id.";

    expect(await tool("save_job_scores", { scores: [{ number: 1, ...score }] })).toMatchObject({ isError: true, text: needsSearch });
    expect(await tool("save_job_scores", { scores: [score] })).toMatchObject({ isError: true, text: needsPosting });
    expect(await tool("save_job_scores", { search_id: search.id, scores: [score] })).toMatchObject({ isError: true, text: needsPosting });
    expect(await prisma().postingScore.count()).toBe(0);

    const row = await prisma().posting.findFirstOrThrow({ where: { externalId: "p1" } });
    const mixed = await tool("save_job_scores", { scores: [{ posting_id: row.id, ...score }, { number: 1, ...score }, score, { posting_id: "gone", ...score }] });
    expect(mixed.isError).toBe(false);
    expect(mixed.json).toMatchObject({ saved: [{ posting_id: row.id, score: 70 }], not_found: ["gone"], not_looked_up: `${needsSearch} ${needsPosting}` });
    expect(await prisma().postingScore.count()).toBe(1);

    // A posting that really isn't there is still answered as not found.
    const absent = await tool("save_job_scores", { search_id: search.id, scores: [{ number: 9, ...score }] });
    expect(absent).toMatchObject({ isError: false, json: { saved: [], not_found: [9] } });
    expect(absent.json).not.toHaveProperty("not_looked_up");
  });

  it("keeps the requirements with a score, so it counts as coverage, and takes a score without them", async () => {
    const search = await storeSearch([found("p1", "Product Designer"), found("p2", "Brand Designer")]);
    const saved = await tool("save_job_scores", {
      search_id: search.id,
      scores: [
        {
          number: 1,
          score: 88,
          reasons: ["Figma at Northwind."],
          requirements: [
            { text: "Figma", must_have: true, covered: true, evidence: "Figma (skill)" },
            { text: "Dutch", must_have: false, covered: false },
          ],
        },
        { number: 2, score: 60, reasons: ["Some brand work."] },
      ],
    });
    expect(saved.isError).toBe(false);
    const rows = await prisma().postingScore.findMany({ orderBy: { externalId: "asc" }, select: { breakdown: true } });
    expect(rows[0].breakdown).toEqual({
      factors: [],
      cap: null,
      requirements: [
        { text: "Figma", mustHave: true, covered: true, evidence: "Figma (skill)" },
        { text: "Dutch", mustHave: false, covered: false, evidence: null },
      ],
    });
    expect(rows[1].breakdown).toBeNull();
    const many = Array.from({ length: 31 }, (_, index) => ({ text: `R${index}`, must_have: false, covered: false }));
    expect((await tool("save_job_scores", { search_id: search.id, scores: [{ number: 1, score: 1, reasons: ["?"], requirements: many }] })).isError).toBe(true);
  });

  it("says when the posting already had an application, and never names one outside the grant", async () => {
    const args = {
      posting_url: "https://jobs.example/fetched",
      details: { company: "Acme", role: "Product Designer" },
      resume: { summary: "Designer who ships calm products.", roles: [], skills: ["Figma"] },
      cover_letter: { paragraphs: [{ text: "I'd like to help Acme." }] },
    };
    const first = await tool("save_application", args);
    expect(first.json).not.toHaveProperty("earlier_application");
    const id = first.json.application_id as string;

    const again = await tool("save_application", args);
    expect(again.json).toMatchObject({ status: "Draft", earlier_application: { application_id: id, link: `https://dossier.example/applications/${id}`, note: expect.stringContaining("update_application") } });
    expect(again.json.application_id).not.toBe(id);

    // Pasted text, which has no address, is known by the text.
    const pasted = { ...args, posting_url: undefined, posting_text: "Brand Designer at Acme" };
    const one = await tool("save_application", pasted);
    expect((await tool("save_application", pasted)).json).toMatchObject({ earlier_application: { application_id: one.json.application_id } });

    // A connection limited to another profile sees none of them.
    const backend = await copyProfile(TEST_PROFILE_ID, "Backend");
    const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
    const verifier = "v".repeat(50);
    const code = await issueCode({ clientId, redirectUri: CLAUDE, codeChallenge: challengeOf(verifier), resource: "", profileIds: [backend] });
    const limited = (await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier })).access_token;
    const hidden = await tool("save_application", args, limited);
    expect(hidden.json).toMatchObject({ status: "Draft" });
    expect(hidden.json).not.toHaveProperty("earlier_application");
  });

  it("gives one instruction when an address can't be read", async () => {
    for (const error of [FETCH_MESSAGES.unreadable, FETCH_MESSAGES.unreachable, FETCH_MESSAGES.failed(403)]) {
      fake.fetched = { ok: false, error };
      // A tool that takes posting_text; get_posting's wording is tested above.
      const { text } = await tool("save_application", {
        posting_url: "https://jobs.example/broken",
        details: { company: "Acme", role: "Designer" },
        resume: { summary: "", roles: [], skills: [] },
        cover_letter: { paragraphs: [{ text: "Hi" }] },
      });
      expect(text.match(/paste/gi), text).toHaveLength(1);
      expect(text).toMatch(/\. Paste the posting's text as posting_text instead\.$/);
    }
  });

  it("saves an application Claude wrote, linked to the posting it came from", async () => {
    const search = await storeSearch([found("p1", "Product Designer")]);
    const profile = await prisma().experience.findFirstOrThrow({ orderBy: { sort: "asc" } });
    const saved = await tool("save_application", {
      search_id: search.id,
      number: 1,
      details: { company: "Acme", role: "Product Designer", location: "Berlin" },
      resume: { summary: "Designer who ships calm products.", roles: [{ id: profile.id, bullets: ["Led the payments redesign"] }], skills: ["Figma"] },
      cover_letter: { paragraphs: [{ text: "I'd like to help Acme." }] },
      match: [{ requirement: "Figma", result: "covered" }],
    });
    expect(saved.json).toMatchObject({ status: "Draft", application_id: expect.any(String) });
    const id = saved.json.application_id as string;
    expect(await prisma().application.findUniqueOrThrow({ where: { id } })).toMatchObject({ company: "Acme", status: "DRAFT", postingUrl: "https://jobs.example/p1" });
    expect((await prisma().posting.findFirstOrThrow({ where: { externalId: "p1" } })).applicationId).toBe(id);

    // A link Dossier can't read doesn't stop pasted text, and the link is kept.
    fake.fetched = { ok: false, error: "That page couldn't be reached." };
    const pasted = await tool("save_application", {
      posting_url: "https://jobs.example/sign-in-only",
      posting_text: "Product Designer at Acme",
      details: { company: "Acme", role: "Product Designer" },
      resume: { summary: "Designer who ships calm products.", roles: [], skills: ["Figma"] },
      cover_letter: { paragraphs: [{ text: "I'd like to help Acme." }] },
    });
    expect(pasted.json).toMatchObject({ status: "Draft" });
    expect(await prisma().application.findUniqueOrThrow({ where: { id: pasted.json.application_id as string } })).toMatchObject({
      postingUrl: "https://jobs.example/sign-in-only",
    });

    expect(await tool("save_application", { details: { company: "Acme", role: "Designer" }, resume: { summary: "", roles: [], skills: [] }, cover_letter: { paragraphs: [{ text: "Hi" }] } })).toMatchObject({
      isError: true,
    });
  });

  it("changes a saved Draft in place, and refuses one that was sent", async () => {
    const saved = await tool("save_application", {
      posting_text: "Product Designer at Acme",
      details: { company: "Acme", role: "Product Designer" },
      resume: { summary: "Designer who ships calm products.", roles: [], skills: ["Figma"] },
      cover_letter: { paragraphs: [{ text: "I'd like to help Acme." }] },
      match: [{ requirement: "Figma", result: "covered" }],
    });
    const id = saved.json.application_id as string;

    const updated = await tool("update_application", { application_id: id, change: "Warmer summary", resume: { summary: "Designer who ships warm products.", roles: [], skills: ["Figma"] } });
    expect(updated.json).toMatchObject({ application_id: id, status: "Draft" });
    expect((await tool("get_application", { id })).json.resume).toContain("Designer who ships warm products.");
    expect(await prisma().application.count({ where: { company: "Acme" } })).toBe(1);
    // A part left out stays as it was.
    expect((await prisma().application.findUniqueOrThrow({ where: { id } })).match).toMatchObject({ items: [{ requirement: "Figma" }] });

    expect(await tool("update_application", { application_id: id, change: "Nothing" })).toMatchObject({ isError: true });
    await tool("set_application_status", { id, status: "SENT" });
    expect((await tool("update_application", { application_id: id, change: "Too late", match: [] })).text).toContain("Only a Draft");
  });

  it("keeps what was left out of the resume out when it changes a Draft", async () => {
    const saved = await tool("save_application", {
      posting_text: "Product Designer at Acme",
      details: { company: "Acme", role: "Product Designer" },
      resume: { summary: "Designer who ships calm products.", roles: [], skills: ["Figma"] },
      cover_letter: { paragraphs: [{ text: "I'd like to help Acme." }] },
    });
    const id = saved.json.application_id as string;
    const where = { applicationId_kind: { applicationId: id, kind: DocumentKind.RESUME } };
    // "Leave out" on a project, as the application page does it.
    const units = unitsSchema.parse((await prisma().document.findUniqueOrThrow({ where })).units);
    const index = units.findIndex((unit) => unit.id.startsWith("project:"));
    expect(index).toBeGreaterThanOrEqual(0);
    const [project] = units.splice(index, 1);
    await prisma().document.update({ where, data: { units, trimmed: [{ kind: "unit", unit: project, index, byHand: true }] } });

    const projectId = project.id.slice("project:".length);
    await tool("update_application", {
      application_id: id,
      change: "Warmer summary",
      resume: { summary: "Designer who ships warm products.", roles: [], projects: [{ id: projectId, bullets: ["Rewrote the checkout."] }], skills: ["Figma"] },
    });

    const after = await prisma().document.findUniqueOrThrow({ where });
    expect(unitsSchema.parse(after.units).map((unit) => unit.id)).not.toContain(project.id);
    // Listed once, and Put back brings the revised part.
    expect(trimmedSchema.parse(after.trimmed)).toEqual([{ kind: "unit", unit: expect.objectContaining({ id: project.id, text: expect.stringContaining("Rewrote the checkout.") }), index, byHand: true }]);
  });

  it("no longer lists bullets taken off to fit the page once the changed resume has them again", async () => {
    const saved = await tool("save_application", {
      posting_text: "Product Designer at Acme",
      details: { company: "Acme", role: "Product Designer" },
      resume: { summary: "Designer who ships calm products.", roles: [], skills: ["Figma"] },
      cover_letter: { paragraphs: [{ text: "I'd like to help Acme." }] },
    });
    const id = saved.json.application_id as string;
    const where = { applicationId_kind: { applicationId: id, kind: DocumentKind.RESUME } };
    // Fit to one page took a role's last line off, and a line no role has any more.
    const units = unitsSchema.parse((await prisma().document.findUniqueOrThrow({ where })).units);
    const role = units.find((unit) => unit.id.startsWith("experience:") && unit.text.includes("\n"))!;
    const last = role.text.split("\n").at(-1)!;
    role.text = role.text.split("\n").slice(0, -1).join("\n");
    const gone = { kind: "bullets" as const, unitId: role.id, label: role.label, lines: ["A line from an older profile."] };
    await prisma().document.update({ where, data: { units, trimmed: [{ kind: "bullets", unitId: role.id, label: role.label, lines: [last] }, gone] } });

    // The role keeps its profile lines, so the line is back on the resume: Put back would add it twice.
    const resume = { summary: "Designer who ships warm products.", roles: [], skills: ["Figma"] };
    await tool("update_application", { application_id: id, change: "Warmer summary", resume });
    const after = await prisma().document.findUniqueOrThrow({ where });
    expect(unitsSchema.parse(after.units).find((unit) => unit.id === role.id)?.text).toContain(last);
    expect(trimmedSchema.parse(after.trimmed)).toEqual([gone]);

    await prisma().document.update({ where, data: { trimmed: [{ kind: "bullets", unitId: role.id, label: role.label, lines: [last] }] } });
    await tool("update_application", { application_id: id, change: "Warmer still", resume });
    expect((await prisma().document.findUniqueOrThrow({ where })).trimmed).toBeNull();
  });

  it("has Casefile Jobs' own model draft one only when there is one, and says how it's coming along", async () => {
    expect((await tool("draft_application", { posting_text: "Designer at Acme" })).text).toContain("save_application");
    fake.aiUsable = true;
    expect((await tool("draft_application", { posting_text: "Designer at Acme", note: "Stress Figma" })).json).toMatchObject({ draft_id: "draft-job", status: "started" });
    expect(await tool("draft_application", {})).toMatchObject({ isError: true });

    expect(await tool("check_draft", { draft_id: "nope" })).toMatchObject({ isError: true, text: "There's no such draft." });
    const job = await prisma().job.create({ data: { type: "connector-draft", status: "RUNNING", step: "Writing the cover letter", input: {} } });
    expect((await tool("check_draft", { draft_id: job.id })).json).toMatchObject({ status: "working", step: "Writing the cover letter" });
    await prisma().job.update({ where: { id: job.id }, data: { status: "FAILED", error: "The model didn't answer." } });
    expect(await tool("check_draft", { draft_id: job.id })).toMatchObject({ isError: true, text: "The model didn't answer." });
    const ledgerly = await prisma().application.findFirstOrThrow({ where: { company: "Ledgerly" } });
    await prisma().job.update({ where: { id: job.id }, data: { status: "DONE", error: null, result: { applicationId: ledgerly.id } } });
    expect((await tool("check_draft", { draft_id: job.id })).json).toMatchObject({ status: "done", application_id: ledgerly.id });
  });

  it("reads and writes from the profile asked for by name, or the first (E24-6)", async () => {
    const backend = await copyProfile(TEST_PROFILE_ID, "Backend");
    const first = await prisma().profile.findUniqueOrThrow({ where: { id: TEST_PROFILE_ID } });
    await prisma().profile.update({ where: { id: backend }, data: { headline: "Backend engineer" } });

    await prisma().profileLink.create({ data: { label: "GitHub", url: "https://github.com/secret-handle", sort: 9 } });
    const defaultProfile = await tool("get_profile");
    expect(defaultProfile.json).toMatchObject({ profile: first.name, profiles: [first.name, "Backend"], link: `https://dossier.example/profile?profile=${TEST_PROFILE_ID}` });
    expect(defaultProfile.text).not.toContain("https://github.com/secret-handle");
    expect((await tool("get_profile", { profile: "backend" })).json).toMatchObject({ profile: "Backend", headline: "Backend engineer", link: `https://dossier.example/profile?profile=${backend}` });
    expect((await tool("get_profile", { profile: backend })).json).toMatchObject({ profile: "Backend" });
    expect(await tool("get_profile", { profile: "Frontend" })).toMatchObject({ isError: true, text: `There's no profile called "Frontend". The profiles are: "${first.name}", "Backend".` });

    const role = await prisma().experience.findFirstOrThrow({ where: { profileId: backend }, orderBy: { sort: "asc" } });
    const saved = await tool("save_application", {
      posting_text: "Backend Engineer at Acme",
      details: { company: "Acme", role: "Backend Engineer" },
      resume: { summary: "Engineer who ships calm systems.", roles: [{ id: role.id, bullets: ["Ran the payments platform"] }], skills: [] },
      cover_letter: { paragraphs: [{ text: "I'd like to help Acme." }] },
      profile: "Backend",
    });
    expect(await prisma().application.findUniqueOrThrow({ where: { id: saved.json.application_id as string } })).toMatchObject({ profileId: backend });
    expect(await tool("save_application", { posting_text: "x", details: { company: "A", role: "B" }, resume: { summary: "", roles: [], skills: [] }, cover_letter: { paragraphs: [{ text: "Hi" }] }, profile: "Frontend" })).toMatchObject({
      isError: true,
    });

    // Scores are kept per profile (E25-5).
    const search = await storeSearch([found("p1", "Backend Engineer")]);
    expect((await tool("save_job_scores", { search_id: search.id, scores: [{ number: 1, score: 81, reasons: ["Go at Northwind."] }], profile: "Backend" })).isError).toBe(false);
    expect(await prisma().postingScore.findMany({ select: { externalId: true, profileId: true, score: true } })).toEqual([{ externalId: "p1", profileId: backend, score: 81 }]);

    fake.aiUsable = true;
    await tool("draft_application", { posting_text: "Backend Engineer at Acme", profile: "Backend" });
    expect(vi.mocked(startJob)).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ profileId: backend }));
    await tool("draft_application", { posting_text: "Backend Engineer at Acme" });
    expect(vi.mocked(startJob)).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ profileId: TEST_PROFILE_ID }));
  });

  it("shows more of a search, and scores postings handed over by id", async () => {
    const search = await storeSearch([found("p1", "Product Designer"), found("p2", "Brand Designer")]);
    expect((await tool("more_jobs", { search_id: search.id })).json).toMatchObject({ added: 1, postings: [{ number: 3, title: "Page two posting" }] });
    expect(await tool("more_jobs", { search_id: "gone" })).toMatchObject({ isError: true, text: "That search is no longer kept. Search again." });

    const row = await prisma().posting.create({ data: { source: "JSEARCH", externalId: "p7", title: "Design Lead", company: "Acme" } });
    expect((await tool("save_job_scores", { scores: [{ posting_id: row.id, score: 91, reasons: ["Led a design system"] }] })).json).toMatchObject({
      saved: [{ posting_id: row.id, score: 91 }],
      link: "https://dossier.example/jobs?view=saved",
    });
    expect(await tool("save_job_scores", { search_id: "gone", scores: [{ number: 1, score: 1, reasons: ["?"] }] })).toMatchObject({ isError: true });
  });

  it("lists job agent candidates from Positions, best fit first, with search name and draft id (#117)", async () => {
    const agentSearch = await prisma().postingSearch.create({
      data: {
        source: "JSEARCH",
        agentSearchName: "Design roles",
        query: { keywords: "designer", place: "Berlin", country: "de", radiusKm: 25, remoteOnly: false, postedWithin: "any" },
        portals: [{ id: "JSEARCH", status: "done", found: 2, next: null, message: null }],
        found: 2,
      },
    });
    await keepFound(agentSearch.id, "JSEARCH", [found("a1", "Junior Designer"), found("a2", "Staff Designer")]);
    await storeSearch([found("m1", "Manual Search Role")]);

    const [p1, p2] = await Promise.all([
      prisma().posting.findUniqueOrThrow({ where: { source_externalId: { source: "JSEARCH", externalId: "a1" } } }),
      prisma().posting.findUniqueOrThrow({ where: { source_externalId: { source: "JSEARCH", externalId: "a2" } } }),
    ]);
    await prisma().postingScore.createMany({
      data: [
        {
          source: "JSEARCH",
          externalId: "a1",
          profileId: TEST_PROFILE_ID,
          score: 72,
          reasons: ["Figma"],
          redFlags: ["Junior"],
          breakdown: {
            factors: [],
            cap: null,
            requirements: [
              { text: "Figma", mustHave: true, covered: true, evidence: null },
              { text: "Design systems", mustHave: true, covered: false, evidence: null },
            ],
          },
          scoredWith: "test",
        },
        {
          source: "JSEARCH",
          externalId: "a2",
          profileId: TEST_PROFILE_ID,
          score: 92,
          reasons: ["Design systems"],
          redFlags: [],
          breakdown: {
            factors: [],
            cap: null,
            requirements: [
              { text: "Figma", mustHave: true, covered: true, evidence: null },
              { text: "Design systems", mustHave: true, covered: true, evidence: null },
            ],
          },
          scoredWith: "test",
        },
      ],
    });
    const draft = await prisma().application.findFirstOrThrow({ where: { company: "Ledgerly" } });
    await prisma().agentCandidate.create({
      data: { source: "JSEARCH", externalId: "a2", dedupeKey: "a2-key", status: "DRAFTED", applicationId: draft.id },
    });

    const listed = await tool("list_agent_candidates", { limit: 10 });
    expect(listed.isError).toBe(false);
    expect(listed.json).toMatchObject({
      total: 2,
      link: "https://dossier.example/jobs?found=agent",
      candidates: [
        {
          posting_id: p2.id,
          title: "Staff Designer",
          company: "Acme",
          place: "Berlin",
          score: 92,
          reasons: ["Design systems"],
          searches: ["Design roles"],
          status: "DRAFTED",
          application_id: draft.id,
          application_link: `https://dossier.example/applications/${draft.id}`,
        },
        {
          posting_id: p1.id,
          title: "Junior Designer",
          score: 72,
          reasons: ["Figma"],
          red_flags: ["Junior"],
          searches: ["Design roles"],
          status: "OPEN",
        },
      ],
    });

    // Returned posting_id works directly with get_posting.
    expect((await tool("get_posting", { posting_id: p1.id })).json).toMatchObject({ title: "Junior Designer" });
  });

  it("handles list_agent_candidates pagination, input limits, status exclusions, and secret redaction (#117)", async () => {
    // Empty state: only a manual search exists.
    await storeSearch([found("m1", "Manual Only")]);
    expect((await tool("list_agent_candidates")).json).toEqual({
      total: 0,
      candidates: [],
      link: "https://dossier.example/jobs?found=agent",
    });

    const agentSearch = await prisma().postingSearch.create({
      data: {
        source: "JSEARCH",
        agentSearchName: "Platform roles",
        query: { keywords: "engineer", place: "Berlin", country: "de", radiusKm: 25, remoteOnly: false, postedWithin: "any" },
        portals: [{ id: "JSEARCH", status: "done", found: 5, next: null, message: null }],
        found: 5,
      },
    });
    await keepFound(agentSearch.id, "JSEARCH", [
      found("c1", "Principal Engineer"),
      found("c2", "Saved Engineer"),
      found("c3", "Unscored Engineer"),
      found("c4", "Dismissed Engineer"),
      found("c5", "Archived Engineer"),
    ]);

    await prisma().posting.update({ where: { source_externalId: { source: "JSEARCH", externalId: "c2" } }, data: { savedAt: new Date("2026-10-23T08:00:00Z") } });
    await prisma().posting.update({ where: { source_externalId: { source: "JSEARCH", externalId: "c4" } }, data: { dismissedAt: new Date("2026-10-23T08:00:00Z") } });
    await prisma().posting.update({ where: { source_externalId: { source: "JSEARCH", externalId: "c5" } }, data: { archivedAt: new Date("2026-10-23T08:00:00Z") } });

    await prisma().postingScore.createMany({
      data: [
        {
          source: "JSEARCH",
          externalId: "c1",
          profileId: TEST_PROFILE_ID,
          score: 95,
          reasons: ["Distributed systems"],
          redFlags: [],
          breakdown: { factors: [], cap: null, requirements: [{ text: "Go", mustHave: true, covered: true, evidence: null }] },
          scoredWith: "test",
        },
        {
          source: "JSEARCH",
          externalId: "c2",
          profileId: TEST_PROFILE_ID,
          score: 70,
          reasons: ["API design"],
          redFlags: [],
          breakdown: {
            factors: [],
            cap: null,
            requirements: [
              { text: "Go", mustHave: true, covered: true, evidence: null },
              { text: "Rust", mustHave: true, covered: false, evidence: null },
            ],
          },
          scoredWith: "test",
        },
      ],
    });

    const draft = await prisma().application.findFirstOrThrow({ where: { company: "Ledgerly" } });
    await prisma().note.create({ data: { applicationId: draft.id, body: "Private: salary floor 95k" } });
    await prisma().profileField.upsert({ where: { key: "email" }, create: { key: "email", value: "secret-candidate@example.com" }, update: { value: "secret-candidate@example.com" } });
    await prisma().profileField.upsert({ where: { key: "phone" }, create: { key: "phone", value: "+49123456789" }, update: { value: "+49123456789" } });
    await prisma().agentCandidate.createMany({
      data: [
        { source: "JSEARCH", externalId: "c1", dedupeKey: "c1-key", status: "DRAFTED", applicationId: draft.id },
        { source: "JSEARCH", externalId: "c3", dedupeKey: "c3-key", status: "SCORED", skipReason: "Too junior" },
      ],
    });

    // Default limit returns all 3 open candidates (dismissed and archived excluded), best fit first, unscored last.
    const all = await tool("list_agent_candidates", {});
    expect(all.isError).toBe(false);
    expect(all.json).toMatchObject({
      total: 3,
      candidates: [
        { title: "Principal Engineer", score: 95, status: "DRAFTED", application_id: draft.id },
        { title: "Saved Engineer", score: 70, status: "SAVED" },
        { title: "Unscored Engineer", status: "OPEN" },
      ],
    });
    expect((all.json.candidates as Record<string, unknown>[])[2]).not.toHaveProperty("score");
    expect((all.json.candidates as Record<string, unknown>[])[2]).not.toHaveProperty("skipReason");

    // No private notes, contact details, or env secrets in output.
    expect(all.text).not.toContain("Private: salary floor 95k");
    expect(all.text).not.toContain("secret-candidate@example.com");
    expect(all.text).not.toContain("+49123456789");
    expect(all.text).not.toContain("argon2id");
    expect(all.text).not.toContain("s".repeat(40));

    // Pagination with limit and offset preserves total.
    expect((await tool("list_agent_candidates", { limit: 1 })).json).toMatchObject({
      total: 3,
      candidates: [{ title: "Principal Engineer" }],
    });
    expect((await tool("list_agent_candidates", { limit: 1, offset: 1 })).json).toMatchObject({
      total: 3,
      candidates: [{ title: "Saved Engineer" }],
    });
    expect((await tool("list_agent_candidates", { limit: 10, offset: 10 })).json).toMatchObject({
      total: 3,
      candidates: [],
    });

    // Input validation rejects out-of-range or non-integer limits/offsets.
    expect(await tool("list_agent_candidates", { limit: 0 })).toMatchObject({ isError: true });
    expect(await tool("list_agent_candidates", { limit: 51 })).toMatchObject({ isError: true });
    expect(await tool("list_agent_candidates", { limit: 1.5 })).toMatchObject({ isError: true });
    expect(await tool("list_agent_candidates", { offset: -1 })).toMatchObject({ isError: true });
  });

  it("filters search_jobs results using exclude_keywords and records them on the stored search", async () => {
    await saveSettings({ portals: { JSEARCH: { on: true, fields: {}, acceptedAt: null } } });
    vi.mocked(askSource).mockResolvedValueOnce({
      ok: true,
      source: "JSEARCH",
      postings: [
        found("keep-1", "Product Designer"),
        found("drop-1", "Senior Manager, Design"),
        found("drop-2", "C++ Graphics Engineer"),
      ],
      next: null,
    });

    const res = await tool("search_jobs", {
      keywords: "designer",
      place: "Berlin",
      country: "de",
      exclude_keywords: ["senior manager", "C++"],
    });
    expect(res.isError).toBe(false);
    expect(res.json).toMatchObject({
      searched: "designer in Berlin (minus senior manager, C++)",
      found: 1,
      filtered_out: 2,
      postings: [expect.objectContaining({ title: "Product Designer" })],
    });
    const stored = await prisma().postingSearch.findUniqueOrThrow({ where: { id: res.json.search_id as string } });
    expect(stored.query).toMatchObject({ excludeKeywords: ["senior manager", "C++"] });
    expect(stored.portals).toMatchObject([{ id: "JSEARCH", status: "done", found: 1, filtered: 2 }]);
  });

  it("fails search_jobs, saying why, when no portal answered and nothing was found", async () => {
    await saveSettings({ portals: { JSEARCH: { on: true, fields: {}, acceptedAt: null } } });
    vi.mocked(askSource).mockResolvedValueOnce({ ok: false, problem: "unavailable", message: "JSearch isn't answering right now." });
    expect(await tool("search_jobs", { keywords: "designer", country: "de" })).toMatchObject({ isError: true, text: "JSearch: JSearch isn't answering right now." });
  });

  it("says which portals search_jobs couldn't search when others answered", async () => {
    await saveSettings({
      portals: { JSEARCH: { on: true, fields: {}, acceptedAt: null }, ARBEITSAGENTUR: { on: true, fields: {}, acceptedAt: "2026-10-23T09:00:00.000Z" } },
    });
    vi.mocked(askSource).mockImplementation(async (_query, options) =>
      options?.source === "JSEARCH"
        ? { ok: true, source: "JSEARCH", postings: [], next: null }
        : { ok: false, problem: "unavailable", message: "It isn't answering right now." },
    );
    const res = await tool("search_jobs", { keywords: "designer", country: "de" });
    expect(res.isError).toBe(false);
    expect(res.json).toMatchObject({ found: 0, not_searched: [{ portal: "Bundesagentur für Arbeit", why: "It isn't answering right now." }] });
    vi.mocked(askSource).mockImplementation(async () => ({ ok: true, source: "JSEARCH", postings: [found("p3", "Page two posting")], next: null }));
  });

  it("exposes read-only group resume fields on list_applications and get_application when grouped", async () => {
    const group = await prisma().groupResume.create({
      data: {
        id: "mcp-grp",
        name: "Product Designer Group",
        profileId: TEST_PROFILE_ID,
        units: [{ id: "summary", label: "Summary", text: "Shared group summary text." }],
      },
    });
    const app = await prisma().application.create({
      data: {
        id: "mcp-grouped-app",
        profileId: TEST_PROFILE_ID,
        groupResumeId: group.id,
        company: "Northwind",
        role: "Product Designer",
        title: "Product Designer · Northwind",
      },
    });

    const listRes = await tool("list_applications", { limit: 20 });
    const listed = (listRes.json as { id: string; group_resume_id?: string; group_resume_name?: string }[]).find((a) => a.id === app.id);
    expect(listed).toMatchObject({ group_resume_id: group.id, group_resume_name: "Product Designer Group" });

    const getRes = await tool("get_application", { id: app.id });
    expect(getRes.json).toMatchObject({
      id: app.id,
      group_resume_id: group.id,
      group_resume_name: "Product Designer Group",
      group_resume_frozen: false,
    });
    expect(getRes.json.resume).toContain("Shared group summary text.");

    // How many others a change to the resume would reach: the unsent ones only.
    expect(getRes.json).toMatchObject({ resume_shared_with: 0 });
    await prisma().application.create({
      data: { id: "mcp-grouped-other", profileId: TEST_PROFILE_ID, groupResumeId: group.id, company: "Contoso", role: "Product Designer", title: "Product Designer · Contoso" },
    });
    expect((await tool("get_application", { id: app.id })).json).toMatchObject({ resume_shared_with: 1, grouped_because: expect.any(Array) });
    const again = (await tool("list_applications", { limit: 20 })).json as { id: string; resume_shared_with?: number }[];
    expect(again.find((row) => row.id === app.id)).toMatchObject({ resume_shared_with: 1 });
  });

  const simple = {
    details: { company: "Acme", role: "Product Designer" },
    resume: { summary: "Designer who ships calm products.", roles: [], skills: ["Figma"] },
    cover_letter: { paragraphs: [{ text: "I'd like to help Acme." }] },
  };

  /** A saved Draft whose resume is moved into a group of its own, as grouping leaves it. */
  const grouped = async () => {
    const id = (await tool("save_application", { ...simple, posting_text: "Product Designer at Acme" })).json.application_id as string;
    const where = { applicationId_kind: { applicationId: id, kind: DocumentKind.RESUME } };
    const { units } = await prisma().document.findUniqueOrThrow({ where });
    const group = await prisma().groupResume.create({ data: { name: "Designers", profileId: TEST_PROFILE_ID, units: units! } });
    await prisma().document.delete({ where });
    await prisma().application.update({ where: { id }, data: { groupResumeId: group.id } });
    return { id, group };
  };

  it("says a sent shared resume stays as it was sent, back in Draft, and changes the rest", async () => {
    const { id } = await grouped();
    await tool("set_application_status", { id, status: "SENT" });
    await tool("set_application_status", { id, status: "DRAFT" });
    const before = await prisma().application.findUniqueOrThrow({ where: { id } });
    expect((await tool("get_application", { id })).json).toMatchObject({ group_resume_frozen: true });

    const resume = { ...simple.resume, summary: "Something new." };
    const alone = await tool("update_application", { application_id: id, change: "New summary", resume });
    expect(alone).toMatchObject({ isError: true, text: expect.stringContaining("stays as it was sent") });

    const both = await tool("update_application", { application_id: id, change: "Both", resume, cover_letter: { paragraphs: [{ text: "A new line." }] } });
    expect(both.json).toMatchObject({ resume_unchanged: expect.stringContaining("stays as it was sent") });
    const read = (await tool("get_application", { id })).json;
    expect(read.cover_letter).toContain("A new line.");
    expect(read.resume).not.toContain("Something new.");
    expect((await prisma().application.findUniqueOrThrow({ where: { id } })).frozenGroupResume).toEqual(before.frozenGroupResume);
  });

  it("only says the other applications are unchanged when others share the resume", async () => {
    const change = { change: "New summary", resume: { ...simple.resume, summary: "Something new." } };
    const alone = await grouped();
    expect((await tool("update_application", { application_id: alone.id, ...change })).json).not.toHaveProperty("resume_note");

    const { id, group } = await grouped();
    await prisma().application.create({ data: { profileId: TEST_PROFILE_ID, groupResumeId: group.id, company: "Contoso", role: "Designer", title: "Designer · Contoso" } });
    expect((await tool("update_application", { application_id: id, ...change })).json).toMatchObject({ resume_note: expect.stringContaining("others are unchanged") });
  });

  it("says which resume group a new resume took the application out of, shared or not", async () => {
    const change = { change: "New summary", resume: { ...simple.resume, summary: "Something new." } };
    const alone = await grouped();
    const first = await tool("update_application", { application_id: alone.id, ...change });
    expect(first.json).toMatchObject({ left_group: expect.stringContaining('left the resume group "Designers"') });
    expect((await tool("get_application", { id: alone.id })).json).not.toHaveProperty("group_resume_name");
    // Already out of it, so there's nothing to leave the second time.
    expect((await tool("update_application", { application_id: alone.id, ...change })).json).not.toHaveProperty("left_group");

    const { id, group } = await grouped();
    await prisma().application.create({ data: { profileId: TEST_PROFILE_ID, groupResumeId: group.id, company: "Contoso", role: "Designer", title: "Designer · Contoso" } });
    expect((await tool("update_application", { application_id: id, ...change })).json).toMatchObject({ left_group: expect.stringContaining('"Designers"') });
  });

  it("still says the application left its group when saving the change then fails", async () => {
    const { id } = await grouped();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    // The later line stands for the query arguments Prisma prints, which mustn't reach the log.
    const broken = new Error("connection reset by 10.0.0.5\n  data: Something new.");
    vi.mocked(updateDocuments).mockRejectedValueOnce(broken);
    const reply = await tool("update_application", { application_id: id, change: "New summary", resume: { ...simple.resume, summary: "Something new." } });
    expect(reply).toMatchObject({ isError: true, text: expect.stringContaining('left the resume group "Designers"') });
    expect(reply.text).not.toContain("10.0.0.5");
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("connection reset by 10.0.0.5"));
    expect(logged.mock.calls.flat().join("\n")).not.toContain("Something new.");
    logged.mockRestore();
    // It did leave, with the resume it had there.
    const read = (await tool("get_application", { id })).json;
    expect(read).not.toHaveProperty("group_resume_name");
    expect(read.resume).toContain("Designer who ships calm products.");
  });

  it("says nothing about leaving a group when the application stays in it", async () => {
    const { id, group } = await grouped();
    const letter = await tool("update_application", { application_id: id, change: "Shorter", cover_letter: { paragraphs: [{ text: "A new line." }] } });
    const match = await tool("update_application", { application_id: id, change: "Match", match: [] });
    for (const reply of [letter, match]) {
      expect(reply.isError).toBeFalsy();
      expect(reply.json).not.toHaveProperty("left_group");
    }
    expect((await tool("get_application", { id })).json).toMatchObject({ group_resume_id: group.id });

    // A sent shared resume is frozen, so the application doesn't leave with it.
    await tool("set_application_status", { id, status: "SENT" });
    await tool("set_application_status", { id, status: "DRAFT" });
    const frozen = await tool("update_application", { application_id: id, change: "Both", resume: simple.resume, cover_letter: { paragraphs: [{ text: "Another." }] } });
    expect(frozen.json).toHaveProperty("resume_unchanged");
    expect(frozen.json).not.toHaveProperty("left_group");
  });

  it("lists what it left off a resume, and keeps no empty Skills part", async () => {
    const resume = {
      summary: "Designer.",
      roles: [{ id: "no-such-role", bullets: ["x"] }],
      projects: [{ id: "no-such-project", bullets: ["x"] }],
      education: [{ id: "no-such-degree", notes: "x" }],
      skills: ["Juggling"],
    };
    const left = { roles: ["no-such-role"], projects: ["no-such-project"], education: ["no-such-degree"], skills: ["Juggling"] };
    const saved = await tool("save_application", { ...simple, posting_text: "Designer at Acme", resume });
    expect(saved.json).toMatchObject({ left_off_resume: left });
    const id = saved.json.application_id as string;
    expect((await tool("get_application", { id })).json.resume).not.toContain("## Skills");

    const updated = await tool("update_application", { application_id: id, change: "Again", resume });
    expect(updated.json).toMatchObject({ left_off_resume: left });

    const clean = await tool("update_application", { application_id: id, change: "Figma", resume: simple.resume });
    expect(clean.json).not.toHaveProperty("left_off_resume");
    expect((await tool("get_application", { id })).json.resume).toContain("## Skills\nFigma");
  });

  it("shows the parts to check when an application is read again", async () => {
    await saveSettings({ strict: true });
    const saved = await tool("save_application", { ...simple, posting_text: "Designer at Acme", resume: { ...simple.resume, summary: "Led 40 engineers at Google." } });
    expect(saved.json.check_these).toEqual(expect.any(Array));
    const read = await tool("get_application", { id: saved.json.application_id as string });
    expect(read.json.check_these).toEqual(saved.json.check_these);
    expect(read.json.next).toContain("check them");
  });

  it("warns that drafting a posting with an application makes a second one", async () => {
    fake.aiUsable = true;
    const args = { posting_text: "Product Designer at Acme" };
    expect((await tool("draft_application", args)).json).not.toHaveProperty("earlier_application");
    const id = (await tool("save_application", { ...simple, ...args })).json.application_id as string;
    expect((await tool("draft_application", args)).json).toMatchObject({ status: "started", earlier_application: { application_id: id, note: expect.stringContaining("will make another") } });
  });

  it("says whether the search or the number is what's wrong", async () => {
    const search = await storeSearch([found("p1", "Product Designer")]);
    expect(await tool("get_posting", { search_id: "gone", number: 1 })).toMatchObject({ isError: true, text: "That search is no longer kept. Search again." });
    expect(await tool("get_posting", { search_id: search.id })).toMatchObject({ isError: true, text: "Give the posting's number in that search too, as search_jobs listed it." });
    expect(await tool("get_posting", { search_id: search.id, number: 9 })).toMatchObject({ isError: true, text: "There's no such posting in that search. Use a number from search_jobs." });
  });

  it("says only http and https links work", async () => {
    expect((await tool("get_posting", { posting_url: "ftp://jobs.example/1" })).text).toContain("only http and https links work");
  });

  it("does not write when get_posting reads a posting from a search", async () => {
    const search = await storeSearch([found("p-read", "Quiet Designer")]);
    const before = await prisma().posting.findMany({ orderBy: { id: "asc" } });
    const finds = await prisma().postingFind.count();
    const read = await tool("get_posting", { search_id: search.id, number: 1 });
    expect(read.isError).toBe(false);
    expect(read.json).toMatchObject({ title: "Quiet Designer" });
    expect(await prisma().posting.findMany({ orderBy: { id: "asc" } })).toEqual(before);
    expect(await prisma().postingFind.count()).toBe(finds);
  });

  it("lets a read token list and get, and refuses every write, including approving an agent draft", async () => {
    const read = await bearer("dossier:read");
    const ledgerly = await prisma().application.findFirstOrThrow({ where: { company: "Ledgerly" } });
    expect((await tool("list_applications", {}, read)).isError).toBe(false);
    expect((await tool("get_application", { id: ledgerly.id }, read)).isError).toBe(false);
    expect((await tool("get_profile", {}, read)).isError).toBe(false);
    expect((await tool("list_agent_candidates", {}, read)).isError).toBe(false);
    await prisma().application.update({ where: { id: ledgerly.id }, data: { status: "DRAFT", awaitingReview: true } });
    await prisma().agentCandidate.create({ data: { source: "JSEARCH", externalId: "scope-agent", dedupeKey: "scope-agent", status: "DRAFTED", applicationId: ledgerly.id } });

    const apps = await prisma().application.count();
    const postings = await prisma().posting.count();
    const writes: [string, Record<string, unknown>][] = [
      ["search_jobs", { keywords: "designer" }],
      ["more_jobs", { search_id: "missing-search" }],
      ["save_job_scores", { scores: [{ score: 10, reasons: ["A real reason"] }] }],
      [
        "save_application",
        {
          posting_text: "Designer at Acme",
          details: { company: "Acme", role: "Designer" },
          resume: { summary: "Ships calm products.", roles: [], skills: ["Figma"] },
          cover_letter: { paragraphs: [{ text: "Hello." }] },
          match: [],
        },
      ],
      ["update_application", { application_id: ledgerly.id, change: "Shorter", cover_letter: { paragraphs: [{ text: "Shorter." }] } }],
      ["draft_application", { posting_text: "Designer at Acme" }],
      ["set_application_status", { id: ledgerly.id, status: "SENT" }],
    ];
    for (const [name, args] of writes) {
      const result = await tool(name, args, read);
      expect(result.isError, name).toBe(true);
      expect(result.text, name).toContain("This connection can only read Casefile Jobs");
    }
    expect(await prisma().application.findUnique({ where: { id: ledgerly.id } })).toMatchObject({ status: "DRAFT", awaitingReview: true });
    expect(await prisma().application.count()).toBe(apps);
    expect(await prisma().posting.count()).toBe(postings);

    const write = await bearer("dossier:write");
    expect((await tool("get_profile", {}, write)).isError).toBe(false);
    expect((await tool("set_application_status", { id: ledgerly.id, status: "SENT" }, write)).json).toMatchObject({ changed: true, status: "Sent" });
    expect(await prisma().application.findUnique({ where: { id: ledgerly.id } })).toMatchObject({ status: "SENT", awaitingReview: false });
    expect((await tool("set_application_status", { id: ledgerly.id, status: "INTERVIEW" })).json).toMatchObject({ changed: true, status: "Interview" });
  });
});

