import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentCandidateStatus, DocumentKind } from "@/generated/prisma/enums";
import { unitsSchema } from "@/lib/application-data";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { seedBuiltIns } from "../../../prisma/seed/built-ins";
import { seedDemo } from "../../../prisma/seed/demo";

import { acknowledgeGrant, GRANT_ENFORCED_TOOLS } from "./grant";
import { challengeOf, exchangeCode, issueCode, registerClient } from "./oauth";

// What an MCP client is told when a tool fails, called through /api/mcp.

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(40), DOSSIER_PASSWORD: "argon2id:m=19456,t=2,p=1:c2FsdA:aGFzaA" } }));
vi.mock("@/lib/ai/config", () => ({ isAiUsable: async () => false }));
// Passed through, so a test can make any tool fail: each one calls this first.
vi.mock("./grant", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./grant")>();
  return { ...actual, acknowledgeGrant: vi.fn(actual.acknowledgeGrant) };
});

import { POST } from "@/app/api/mcp/route";

const prisma = () => db.client!;
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";

let token = "";
beforeEach(async () => {
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await seedDemo(prisma(), { now: new Date("2026-10-23T09:00:00Z") });
  await saveSettings({ connectorEnabledAt: "2026-10-23T09:00:00.000Z", strict: false });
  const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
  const verifier = "v".repeat(50);
  const code = await issueCode({ clientId, redirectUri: CLAUDE, codeChallenge: challengeOf(verifier), resource: "" });
  token = (await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier })).access_token;
});
afterAll(() => prisma().$disconnect());

async function rpc(method: string, params: Record<string, unknown>) {
  const response = await POST(
    new Request("https://dossier.example/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const body = await response.text();
  return JSON.parse(body.trimStart().startsWith("{") ? body : body.split("\n").find((line) => line.startsWith("data: "))!.slice(6)).result;
}

async function tool(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
  const result = await rpc("tools/call", { name, arguments: args });
  return { isError: result.isError ?? false, text: result.content[0].text };
}

const written = {
  details: { company: "Acme", role: "Designer" },
  resume: { summary: "Designer who ships calm products.", roles: [], skills: [] },
  cover_letter: { paragraphs: [{ text: "Hi" }] },
};

/** Arguments each tool accepts, so the call reaches its handler. */
const ARGUMENTS: Record<string, Record<string, unknown>> = {
  get_profile: {},
  propose_profile_changes: { skills: ["Figma"] },
  search_jobs: { keywords: "designer" },
  more_jobs: { search_id: "s" },
  list_agent_candidates: {},
  save_job_scores: { scores: [{ score: 70, reasons: ["Figma."] }] },
  list_applications: {},
  get_application: { id: "a" },
  get_posting: {},
  save_application: written,
  update_application: { application_id: "a", change: "Shorter" },
  draft_application: {},
  check_draft: { draft_id: "d" },
  set_application_status: { id: "a", status: "SENT" },
};

/** What Prisma throws: its own words, the file and the source lines around the call. */
const DATABASE_ERROR = [
  "",
  "Invalid `tx.document.create()` invocation in",
  "C:\\casefile\\src\\lib\\group-resumes.ts:289:36",
  "",
  "→ 289 const doc = await tx.document.create(",
  "Unique constraint failed on the constraint: `Document_applicationId_kind_key`",
].join("\n");

const READ_FAILED = "Casefile Jobs couldn't answer that because of a problem on its side. Try again.";
const WRITE_FAILED = "Casefile Jobs ran into a problem. Check whether the change was saved before trying again.";

describe("how a connector tool's failures reach the client", () => {
  it("answers an unexpected error in any tool in plain words, and logs it", async () => {
    const listed: { name: string; annotations: { readOnlyHint: boolean } }[] = (await rpc("tools/list", {})).tools;
    // A new tool has to be added here, so it's checked too.
    expect(listed.map((entry) => entry.name).sort()).toEqual(Object.keys(ARGUMENTS).sort());
    expect([...GRANT_ENFORCED_TOOLS].sort()).toEqual(Object.keys(ARGUMENTS).sort());

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [name, args] of Object.entries(ARGUMENTS)) {
      const broken = Object.assign(new Error(DATABASE_ERROR), { code: "P2002" });
      vi.mocked(acknowledgeGrant).mockImplementationOnce(() => {
        throw broken;
      });
      // search_jobs, get_posting and others that only read the outside world aren't marked read-only alike.
      const readOnly = listed.find((entry) => entry.name === name)!.annotations.readOnlyHint;
      const reply = await tool(name, args);
      expect(reply.isError, name).toBe(true);
      expect([READ_FAILED, WRITE_FAILED], name).toContain(reply.text);
      if (!readOnly) expect(reply.text, name).toBe(WRITE_FAILED);
      expect(logged, name).toHaveBeenLastCalledWith(expect.stringContaining(`[MCP tool ${name}] Error (P2002)`));
    }
    // The query and its data are on the message's later lines, which the log drops too.
    expect(logged.mock.calls.flat().join("\n")).not.toContain("tx.document.create");
    logged.mockRestore();
  });

  it("keeps the message of a failure meant for the user", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const application = await prisma().application.findFirstOrThrow({ where: { company: "Ledgerly" } });
    await prisma().application.update({ where: { id: application.id }, data: { status: "DRAFT", awaitingReview: true } });
    await prisma().agentCandidate.create({ data: { source: "JSEARCH", externalId: "agent-1", dedupeKey: "agent-1", status: AgentCandidateStatus.DRAFTING, applicationId: application.id } });
    expect(await tool("set_application_status", { id: application.id, status: "SENT" })).toEqual({ isError: true, text: "That draft isn't ready to approve." });
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it("makes the same resume change twice at once on a grouped application, both times", async () => {
    const saved = await tool("save_application", { ...written, posting_text: "Product Designer at Acme" });
    const id = JSON.parse(saved.text).application_id as string;
    const where = { applicationId_kind: { applicationId: id, kind: DocumentKind.RESUME } };
    const { units } = await prisma().document.findUniqueOrThrow({ where });
    const group = await prisma().groupResume.create({ data: { name: "Designers", profileId: TEST_PROFILE_ID, units: units! } });
    await prisma().document.delete({ where });
    await prisma().application.update({ where: { id }, data: { groupResumeId: group.id } });

    const change = { application_id: id, change: "New summary", resume: { ...written.resume, summary: "Something new." } };
    const replies = await Promise.all([tool("update_application", change), tool("update_application", change)]);

    expect(replies).toEqual([expect.objectContaining({ isError: false }), expect.objectContaining({ isError: false })]);
    expect(await prisma().application.findUniqueOrThrow({ where: { id } })).toMatchObject({ groupResumeId: null });
    const own = await prisma().document.findUniqueOrThrow({ where });
    expect(unitsSchema.parse(own.units).find((unit) => unit.id === "summary")?.text).toBe("Something new.");
  });
});
