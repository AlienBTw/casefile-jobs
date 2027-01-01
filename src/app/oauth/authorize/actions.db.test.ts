import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/mcp/route";
import { challengeOf, exchangeCode, issueCode, registerClient } from "@/lib/connector/oauth";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { answerConnector } from "./actions";
import { checkAuthorizeRequest } from "./request";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(40), DOSSIER_PASSWORD: "argon2id:m=19456,t=2,p=1:c2FsdA:aGFzaA" } }));
vi.mock("@/lib/auth/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/session")>()),
  getSession: vi.fn(async () => ({ userId: "owner" })),
}));

const prisma = () => db.client!;
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(50);

async function makeRequest(clientId: string) {
  return {
    client_id: clientId,
    redirect_uri: CLAUDE,
    code_challenge: challengeOf(VERIFIER),
    code_challenge_method: "S256",
    state: "xyz",
    resource: "https://dossier.example/api/mcp",
    scope: "dossier",
  };
}

async function isProfileIdsSqlNull(jti: string): Promise<boolean> {
  const rows = await prisma().$queryRaw<{ sqlNull?: number | boolean | bigint | string; sqlnull?: number | boolean | bigint | string }[]>`
    SELECT CASE WHEN "profileIds" IS NULL THEN 1 ELSE 0 END AS "sqlNull" FROM "ConnectorRefreshToken" WHERE "jti" = ${jti}
  `;
  const flag = rows[0]?.sqlNull ?? rows[0]?.sqlnull;
  return flag === true || flag === 1 || flag === "1" || (typeof flag === "bigint" && flag === BigInt(1));
}

async function mcpText(accessToken: string, name: string, args: Record<string, unknown> = {}) {
  const response = await POST(
    new Request("https://dossier.example/api/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  const body = await response.text();
  const payload = JSON.parse(body.trimStart().startsWith("{") ? body : body.split("\n").find((line) => line.startsWith("data: "))!.slice(6));
  return payload.result.content[0].text as string;
}

async function mcpCall(accessToken: string, name: string, args: Record<string, unknown> = {}) {
  return JSON.parse(await mcpText(accessToken, name, args)) as Record<string, unknown>;
}

beforeEach(async () => {
  await resetDatabase(prisma());
  await saveSettings({ connectorEnabledAt: "2026-10-23T09:00:00.000Z" });
});
afterAll(() => prisma().$disconnect());

describe("answerConnector and consent grant wiring", () => {
  it("stores a chosen subset on the refresh row and enforces it end-to-end across MCP tools", async () => {
    const profileB = await prisma().profile.create({ data: { name: "Product Manager", sort: 1 } });
    await prisma().application.create({
      data: { profile: { connect: { id: TEST_PROFILE_ID } }, company: "AlphaCo", role: "Designer", status: "DRAFT" },
    });
    await prisma().application.create({
      data: { profile: { connect: { id: profileB.id } }, company: "BetaCo", role: "PM", status: "DRAFT" },
    });

    const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
    const req = await makeRequest(clientId);
    const result = await answerConnector({ ...req, allow: true, grantMode: "chosen", profileIds: [TEST_PROFILE_ID] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const code = new URL(result.data.url).searchParams.get("code")!;
    const tokens = await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    const rows = await prisma().connectorRefreshToken.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].profileIds).toEqual([TEST_PROFILE_ID]);
    expect(await isProfileIdsSqlNull(rows[0].jti)).toBe(false);

    const profileData = await mcpCall(tokens.access_token, "get_profile");
    expect(profileData).toMatchObject({ profile: "My profile" });
    const hiddenProfile = await mcpText(tokens.access_token, "get_profile", { profile: "Product Manager" });
    expect(hiddenProfile).toBe('There\'s no profile called "Product Manager". The profiles are: "My profile". This connection may not be allowed to see it: the person can reconnect this app with all profiles.');

    const apps = (await mcpCall(tokens.access_token, "list_applications")) as unknown as Record<string, unknown>[];
    expect(apps).toHaveLength(1);
    expect(JSON.stringify(apps)).toContain("AlphaCo");
    expect(JSON.stringify(apps)).not.toContain("BetaCo");
  });

  it("stores an array (not SQL NULL) when chosen ticks every current profile", async () => {
    const profileB = await prisma().profile.create({ data: { name: "Product Manager", sort: 1 } });
    const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
    const req = await makeRequest(clientId);
    const result = await answerConnector({ ...req, allow: true, grantMode: "chosen", profileIds: [TEST_PROFILE_ID, profileB.id] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const code = new URL(result.data.url).searchParams.get("code")!;
    await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    const rows = await prisma().connectorRefreshToken.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].profileIds).toEqual([TEST_PROFILE_ID, profileB.id]);
    expect(await isProfileIdsSqlNull(rows[0].jti)).toBe(false);
  });

  it("stores SQL NULL when grantMode is all", async () => {
    const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
    const req = await makeRequest(clientId);
    const result = await answerConnector({ ...req, allow: true, grantMode: "all", profileIds: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const code = new URL(result.data.url).searchParams.get("code")!;
    await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    const rows = await prisma().connectorRefreshToken.findMany();
    expect(rows).toHaveLength(1);
    expect(await isProfileIdsSqlNull(rows[0].jti)).toBe(true);
  });

  it("rejects mode tampering, empty chosen lists, unknown-only ids, and invalid grantMode", async () => {
    const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
    const req = await makeRequest(clientId);

    const allWithIds = await answerConnector({ ...req, allow: true, grantMode: "all", profileIds: [TEST_PROFILE_ID] });
    expect(allWithIds).toEqual({ ok: false, error: "Choose all profiles or tick profiles, not both." });

    const chosenEmpty = await answerConnector({ ...req, allow: true, grantMode: "chosen", profileIds: [] });
    expect(chosenEmpty).toEqual({ ok: false, error: "Tick at least one profile, or choose all profiles." });

    const unknownOnly = await answerConnector({ ...req, allow: true, grantMode: "chosen", profileIds: ["does-not-exist"] });
    expect(unknownOnly).toEqual({ ok: false, error: "Tick at least one profile, or choose all profiles." });

    const badMode = await answerConnector({ ...req, allow: true, grantMode: "fixed", profileIds: [TEST_PROFILE_ID] });
    expect(badMode).toEqual({ ok: false, error: "Choose which profiles this app may use." });

    const droppedUnknown = await answerConnector({
      ...req,
      allow: true,
      grantMode: "chosen",
      profileIds: ["does-not-exist", TEST_PROFILE_ID],
    });
    expect(droppedUnknown.ok).toBe(true);
    if (droppedUnknown.ok) {
      const code = new URL(droppedUnknown.data.url).searchParams.get("code")!;
      await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
      const rows = await prisma().connectorRefreshToken.findMany();
      expect(rows.at(-1)?.profileIds).toEqual([TEST_PROFILE_ID]);
    }
  });

  it("ignores authorize query parameters like profileIds, grantMode, and all", async () => {
    const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
    const checked = await checkAuthorizeRequest({
      response_type: "code",
      client_id: clientId,
      redirect_uri: CLAUDE,
      code_challenge: challengeOf(VERIFIER),
      code_challenge_method: "S256",
      state: "xyz",
      resource: "https://dossier.example/api/mcp",
      profileIds: [TEST_PROFILE_ID],
      grantMode: "all",
      all: "true",
    });
    expect("error" in checked).toBe(false);
    expect(checked).not.toHaveProperty("profileIds");
    expect(checked).not.toHaveProperty("grantMode");
    expect(checked).not.toHaveProperty("all");

    const req = await makeRequest(clientId);
    const result = await answerConnector({
      ...req,
      allow: true,
      grantMode: "chosen",
      profileIds: [TEST_PROFILE_ID],
      all: "true",
    } as Parameters<typeof answerConnector>[0]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const code = new URL(result.data.url).searchParams.get("code")!;
    await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    const rows = await prisma().connectorRefreshToken.findMany();
    expect(rows[0].profileIds).toEqual([TEST_PROFILE_ID]);
    expect(await isProfileIdsSqlNull(rows[0].jti)).toBe(false);
  });

  it("stores SQL NULL when a code has no profile claim", async () => {
    const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
    const code = await issueCode({
      clientId,
      redirectUri: CLAUDE,
      codeChallenge: challengeOf(VERIFIER),
      resource: "https://dossier.example/api/mcp",
    });
    await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    const rows = await prisma().connectorRefreshToken.findMany();
    expect(rows).toHaveLength(1);
    expect(await isProfileIdsSqlNull(rows[0].jti)).toBe(true);
  });

  it("allows Deny even when grantMode is chosen and profileIds is empty", async () => {
    const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
    const req = await makeRequest(clientId);
    const result = await answerConnector({ ...req, allow: false, grantMode: "chosen", profileIds: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(new URL(result.data.url).searchParams.get("error")).toBe("access_denied");
  });
});
