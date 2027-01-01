import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadProfile } from "@/lib/profile-data";
import { levelsProblem } from "@/lib/profiles";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { POST } from "@/app/api/mcp/route";

import { challengeOf, exchangeCode, issueCode, registerClient } from "./oauth";

// What a narrowed connector grant may see (JH-13). The Allow screen is not
// part of this slice; tests create the grant directly.

const searchStub = vi.hoisted(() => ({ postings: [] as Record<string, unknown>[] }));
const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(40), DOSSIER_PASSWORD: "argon2id:m=19456,t=2,p=1:c2FsdA:aGFzaA" } }));
vi.mock("@/lib/ai/config", () => ({ isAiUsable: async () => false }));
vi.mock("@/lib/posting-searches", () => ({
  runSearch: async () => ({ ok: true, id: "search-1" }),
  loadSearch: async () => ({ id: "search-1", postings: searchStub.postings, next: null, portals: [] }),
  showMoreFor: async () => ({ ok: true, postings: searchStub.postings, next: null }),
}));

const prisma = () => db.client!;
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const WRITE_DENIAL = "This connection can only read Casefile Jobs. It can't search, save, or change anything. Connect again and allow changes to use this.";
const READ_DENIAL = "This connection isn't allowed to read Casefile Jobs.";
const MISSING = "That application no longer exists.";

const TOOLS: { name: string; need: "read" | "write"; args: Record<string, unknown> }[] = [
  { name: "get_profile", need: "read", args: {} },
  { name: "propose_profile_changes", need: "write", args: { skills: ["Figma"] } },
  { name: "search_jobs", need: "write", args: { keywords: "designer", country: "Germany" } },
  { name: "more_jobs", need: "write", args: { search_id: "missing-search" } },
  { name: "list_agent_candidates", need: "read", args: {} },
  { name: "save_job_scores", need: "write", args: { scores: [{ score: 10, reasons: ["A reason"] }] } },
  { name: "list_applications", need: "read", args: {} },
  { name: "get_application", need: "read", args: { id: "missing-application" } },
  { name: "get_posting", need: "read", args: {} },
  {
    name: "save_application",
    need: "write",
    args: {
      profile: "Nobody",
      posting_text: "Designer at Acme",
      details: { company: "Acme", role: "Designer" },
      resume: { summary: "Ships products.", roles: [], skills: [] },
      cover_letter: { paragraphs: [{ text: "Hello." }] },
    },
  },
  { name: "update_application", need: "write", args: { application_id: "missing-application", change: "Shorter" } },
  { name: "draft_application", need: "write", args: { posting_text: "Designer at Acme" } },
  { name: "check_draft", need: "read", args: { draft_id: "missing-draft" } },
  { name: "set_application_status", need: "write", args: { id: "missing-application", status: "SENT" } },
];

async function token(profileIds: string[] | "all", scope: string) {
  const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
  const verifier = "v".repeat(50);
  const code = await issueCode({
    clientId,
    redirectUri: CLAUDE,
    codeChallenge: challengeOf(verifier),
    resource: "",
    scope,
    ...(profileIds === "all" ? {} : { profileIds }),
  });
  return (await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier })).access_token;
}

async function call(method: string, params: unknown, access: string) {
  const response = await POST(
    new Request("https://dossier.example/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${access}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const body = await response.text();
  const data = JSON.parse(body.trimStart().startsWith("{") ? body : body.split("\n").find((line) => line.startsWith("data: "))!.slice(6)) as {
    result?: { content?: { text: string }[]; isError?: boolean; tools?: { name: string }[] };
  };
  return data.result!;
}

async function tool(name: string, args: Record<string, unknown>, access: string) {
  const result = await call("tools/call", { name, arguments: args }, access);
  const text = result.content?.[0]?.text ?? "";
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // A sentence, not JSON.
  }
  return { isError: result.isError ?? false, text, json };
}

beforeEach(async () => {
  searchStub.postings = [];
  await resetDatabase(prisma());
  await saveSettings({ connectorEnabledAt: "2026-10-23T09:00:00.000Z" });
});
afterAll(() => prisma().$disconnect());

describe("connector profile grants", () => {
  it("does not substitute a deleted profile, and the levels message cannot name another profile", async () => {
    await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    await expect(loadProfile("gone", prisma())).resolves.toBeTruthy();
    await expect(loadProfile("gone", prisma(), true)).rejects.toThrow("That profile was deleted, so this draft was not written.");
    expect(await levelsProblem("gone", prisma())).toBeNull();
    await expect(levelsProblem("gone", prisma(), true)).rejects.toThrow("That profile was deleted, so this draft was not written.");
  });

  it("covers every registered tool for a grant of A, of B, and of all, on a read and a write connection", async () => {
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    const all = await token("all", "dossier");
    const names = (await call("tools/list", {}, all)).tools?.map((entry) => entry.name) ?? [];
    expect(names.slice().sort()).toEqual(TOOLS.map((entry) => entry.name).slice().sort());

    const grants = {
      A: await token([TEST_PROFILE_ID], "dossier:write"),
      B: await token([backend.id], "dossier:write"),
      all,
      "A-read": await token([TEST_PROFILE_ID], "dossier:read"),
      "B-read": await token([backend.id], "dossier:read"),
      "all-read": await token("all", "dossier:read"),
    };
    for (const entry of TOOLS) {
      for (const [label, access] of Object.entries(grants)) {
        const answer = await tool(entry.name, entry.args, access);
        const readOnly = label.endsWith("read");
        if (readOnly && entry.need === "write") expect(answer.text, `${entry.name} ${label}`).toBe(WRITE_DENIAL);
        else expect(answer.text, `${entry.name} ${label}`).not.toBe(readOnly ? READ_DENIAL : WRITE_DENIAL);
      }
    }
  });

  it("uses the same sentence for a missing application and one outside the grant, and does not approve a hidden draft", async () => {
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    const hidden = await prisma().application.create({
      data: { profileId: backend.id, company: "Hidden Co", role: "Engineer", title: "Hidden", status: "DRAFT", awaitingReview: true },
    });
    await prisma().agentCandidate.create({ data: { source: "JSEARCH", externalId: "hidden", dedupeKey: "hidden", status: "DRAFTED", applicationId: hidden.id } });
    const granted = await token([TEST_PROFILE_ID], "dossier");
    const missing = await tool("get_application", { id: "missing-application" }, granted);
    const forbidden = await tool("get_application", { id: hidden.id }, granted);
    expect(missing.text).toBe(MISSING);
    expect(forbidden.text).toBe(missing.text);
    expect(forbidden.text).not.toContain("Backend");
    expect(forbidden.text).not.toContain("Hidden");

    const statusMissing = await tool("set_application_status", { id: "missing-application", status: "SENT" }, granted);
    const statusHidden = await tool("set_application_status", { id: hidden.id, status: "SENT" }, granted);
    expect(statusHidden.text).toBe(statusMissing.text);
    expect(statusHidden.text).toBe(MISSING);
    expect(await prisma().application.findUnique({ where: { id: hidden.id } })).toMatchObject({ status: "DRAFT", awaitingReview: true });
    expect(await prisma().agentCandidate.findFirst({ where: { applicationId: hidden.id } })).toMatchObject({ status: "DRAFTED" });

    const own = await token([backend.id], "dossier");
    expect((await tool("set_application_status", { id: hidden.id, status: "SENT" }, own)).json).toMatchObject({ status: "Sent", changed: true });
    expect(await prisma().application.findUnique({ where: { id: hidden.id } })).toMatchObject({ status: "SENT", awaitingReview: false });
  });

  it("resolves an omitted profile inside the grant, and names only those profiles", async () => {
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1, headline: "Backend engineer" } });
    const onlyA = await token([TEST_PROFILE_ID], "dossier");
    const onlyB = await token([backend.id], "dossier");
    const everyone = await token("all", "dossier");
    expect((await tool("get_profile", {}, onlyA)).json).toMatchObject({ profile: "My profile" });
    expect((await tool("get_profile", {}, onlyB)).json).toMatchObject({ profile: "Backend", headline: "Backend engineer" });
    expect((await tool("get_profile", {}, everyone)).json).toMatchObject({ profile: "My profile", profiles: ["My profile", "Backend"] });
    const hint = "This connection may not be allowed to see it: the person can reconnect this app with all profiles.";
    expect((await tool("get_profile", { profile: "Backend" }, onlyA)).text).toBe(`There's no profile called "Backend". The profiles are: "My profile". ${hint}`);
    expect((await tool("get_profile", { profile: backend.id }, onlyA)).text).toBe(`There's no profile called "${backend.id}". The profiles are: "My profile". ${hint}`);
  });

  it("returns fit as an integer from granted profiles only", async () => {
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    const posting = {
      source: "JSEARCH",
      externalId: "scored",
      title: "Product Designer",
      company: "Acme",
      place: "Berlin",
      remote: null,
      salary: "",
      postedAt: null,
      url: "https://jobs.example/scored",
      via: "",
      description: "Figma and design systems.",
      complete: true,
      state: { saved: true, applicationId: "not-a-real-application", score: { score: 99, reasons: ["only backend knows this"], profileName: "Backend" } },
    };
    const other = { ...posting, externalId: "backend-only", title: "Platform role", url: "https://jobs.example/platform", state: { saved: false, applicationId: null, score: null } };
    await prisma().posting.create({ data: { source: "JSEARCH", externalId: "scored", title: "Product Designer", company: "Acme", url: posting.url } });
    await prisma().posting.create({ data: { source: "JSEARCH", externalId: "backend-only", title: "Platform role", company: "Acme", url: other.url } });
    await prisma().postingScore.createMany({
      data: [
        { source: "JSEARCH", externalId: "scored", profileId: TEST_PROFILE_ID, score: 40, reasons: ["Figma"], redFlags: [], breakdown: { factors: [], cap: null, requirements: [{ text: "Figma", mustHave: true, covered: true, evidence: null }] }, scoredWith: "test" },
        { source: "JSEARCH", externalId: "scored", profileId: backend.id, score: 99, reasons: ["only backend knows this"], redFlags: [], breakdown: { factors: [], cap: null, requirements: [{ text: "Go", mustHave: true, covered: false, evidence: null }] }, scoredWith: "test" },
        { source: "JSEARCH", externalId: "backend-only", profileId: backend.id, score: 99, reasons: ["only backend knows this"], redFlags: [], breakdown: { factors: [], cap: null, requirements: [] }, scoredWith: "test" },
      ],
    });
    await prisma().application.create({ data: { profileId: backend.id, company: "Acme", role: "Designer", title: "Hidden apply", postingUrl: posting.url, status: "SENT" } });
    searchStub.postings = [posting, other];
    const onlyA = await token([TEST_PROFILE_ID], "dossier:write");
    const answer = await tool("search_jobs", { keywords: "designer", country: "Germany" }, onlyA);
    const lines = (answer.json as { postings: Record<string, unknown>[] }).postings;
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ title: "Product Designer", fit: 40, saved: true });
    expect(lines[0]).not.toHaveProperty("applied");
    expect(lines[0]).not.toHaveProperty("reasons");
    expect(lines[1]).not.toHaveProperty("fit");
    expect(answer.text).not.toContain("only backend knows this");
    expect(answer.text).not.toContain("Backend");
    expect(answer.text).not.toContain("99");
    expect(JSON.stringify(lines[0]?.fit)).toBe("40");

    const onlyB = await token([backend.id], "dossier:write");
    const seenByB = await tool("search_jobs", { keywords: "designer", country: "Germany" }, onlyB);
    expect((seenByB.json as { postings: Record<string, unknown>[] }).postings[0]).toMatchObject({ fit: 99, applied: true });
  });

  it("leaves out a group resume owned by another profile, and will not write it", async () => {
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    const group = await prisma().groupResume.create({
      data: { name: "Backend resume", profileId: backend.id, units: [{ id: "summary", label: "Summary", text: "SECRET BACKEND RESUME" }] },
    });
    const application = await prisma().application.create({
      data: {
        profileId: TEST_PROFILE_ID,
        company: "Acme",
        role: "Designer",
        title: "Designer",
        status: "DRAFT",
        postingText: "A posting",
        groupResumeId: group.id,
        documents: { create: [{ kind: "RESUME", units: [{ id: "summary", label: "Summary", text: "Own resume" }] }, { kind: "COVER_LETTER", units: [{ id: "paragraph:1", label: "Opening", text: "Own letter" }] }] },
      },
    });
    const onlyA = await token([TEST_PROFILE_ID], "dossier");
    const read = await tool("get_application", { id: application.id }, onlyA);
    expect(read.json).toMatchObject({ resume: expect.stringContaining("Own resume") });
    expect(read.json).not.toHaveProperty("group_resume_id");
    expect(read.json).not.toHaveProperty("group_resume_name");
    expect(read.text).not.toContain("SECRET BACKEND RESUME");
    expect(read.text).not.toContain("Backend resume");

    const blocked = await tool("update_application", { application_id: application.id, change: "Shorter", resume: { summary: "SECRET NEW RESUME", roles: [], skills: [] } }, onlyA);
    expect(blocked).toMatchObject({ isError: true, text: "This application's resume can't be changed by this app." });
    expect(await prisma().groupResumeVersion.count()).toBe(0);
    const mixed = await tool(
      "update_application",
      {
        application_id: application.id,
        change: "Shorter letter",
        resume: { summary: "SECRET NEW RESUME", roles: [], skills: [] },
        cover_letter: { paragraphs: [{ text: "A shorter letter about the role." }] },
      },
      onlyA,
    );
    expect(mixed.isError).toBe(false);
    expect(mixed.json).toMatchObject({ resume_unchanged: "This application's resume can't be changed by this app." });
    // Nothing left the group, and its name isn't this connection's to see.
    expect(mixed.json).not.toHaveProperty("left_group");
    expect(mixed.text).not.toContain("Backend resume");
    expect(JSON.stringify(await prisma().groupResume.findUnique({ where: { id: group.id } }))).toContain("SECRET BACKEND RESUME");
    expect(await prisma().groupResumeVersion.count()).toBe(0);
  });

  it("hides a draft whose stored profile and application disagree, and a draft outside the grant", async () => {
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    const hidden = await prisma().application.create({ data: { profileId: backend.id, company: "Hidden", role: "Engineer", title: "Hidden", status: "DRAFT" } });
    const job = await prisma().job.create({
      data: {
        type: "connector-draft",
        status: "DONE",
        input: { posting: "A posting", postingUrl: "", note: "", postingId: null, profileId: TEST_PROFILE_ID, familyId: null },
        result: { applicationId: hidden.id },
      },
    });
    const everyone = await token("all", "dossier");
    const onlyB = await token([backend.id], "dossier");
    expect(await tool("check_draft", { draft_id: job.id }, everyone)).toMatchObject({ isError: true, text: "There's no such draft." });
    expect(await tool("check_draft", { draft_id: job.id }, onlyB)).toMatchObject({ isError: true, text: "There's no such draft." });

    const running = await prisma().job.create({ data: { type: "connector-draft", status: "RUNNING", step: "Reading the posting", input: {} } });
    expect(await tool("check_draft", { draft_id: running.id }, onlyB)).toMatchObject({ isError: true, text: "There's no such draft." });
    expect((await tool("check_draft", { draft_id: running.id }, everyone)).json).toMatchObject({ status: "working", step: "Reading the posting" });
  });

  it("lists an agent find by the granted score only, and leaves one scored by another profile out", async () => {
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    const searchA = await prisma().agentSearch.create({ data: { name: "Design roles", profileId: TEST_PROFILE_ID, query: {} } });
    const searchB = await prisma().agentSearch.create({ data: { name: "Backend roles", profileId: backend.id, query: {} } });
    const runA = await prisma().postingSearch.create({ data: { source: "JSEARCH", agentSearchName: "Design roles", agentSearchId: searchA.id, query: {}, portals: [], found: 1 } });
    const runB = await prisma().postingSearch.create({ data: { source: "JSEARCH", agentSearchName: "Backend roles", agentSearchId: searchB.id, query: {}, portals: [], found: 1 } });
    const visible = await prisma().posting.create({ data: { source: "JSEARCH", externalId: "visible", title: "Visible role", company: "Acme", lastFoundAt: new Date("2026-10-23T09:00:00Z") } });
    const secret = await prisma().posting.create({ data: { source: "JSEARCH", externalId: "secret", title: "Secret role", company: "Acme", lastFoundAt: new Date("2026-10-23T10:00:00Z") } });
    await prisma().postingFind.createMany({
      data: [
        { postingId: visible.id, searchId: runA.id, portal: "JSEARCH" },
        { postingId: secret.id, searchId: runB.id, portal: "JSEARCH" },
      ],
    });
    await prisma().postingScore.createMany({
      data: [
        { source: "JSEARCH", externalId: "visible", profileId: TEST_PROFILE_ID, score: 70, reasons: ["Figma"], redFlags: [], breakdown: { factors: [], cap: null, requirements: [{ text: "Figma", mustHave: true, covered: true, evidence: null }] }, scoredWith: "test" },
        { source: "JSEARCH", externalId: "secret", profileId: backend.id, score: 99, reasons: ["only backend knows this"], redFlags: [], breakdown: { factors: [], cap: null, requirements: [{ text: "Go", mustHave: true, covered: true, evidence: null }] }, scoredWith: "test" },
      ],
    });
    const onlyA = await token([TEST_PROFILE_ID], "dossier");
    const listed = await tool("list_agent_candidates", {}, onlyA);
    expect(listed.json).toMatchObject({ total: 1, candidates: [{ title: "Visible role", score: 70, reasons: ["Figma"], searches: ["Design roles"] }] });
    expect(listed.text).not.toContain("Secret role");
    expect(listed.text).not.toContain("only backend knows this");
    expect(listed.text).not.toContain("Backend");
    const everyone = await token("all", "dossier");
    expect((await tool("list_agent_candidates", {}, everyone)).json).toMatchObject({ total: 2 });
  });
});
