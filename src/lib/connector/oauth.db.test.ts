import { randomUUID } from "node:crypto";

import { SignJWT } from "jose";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "@/generated/prisma/client";
import { passwordFingerprint } from "@/lib/auth/session";
import { env } from "@/lib/env";
import { deriveKey } from "@/lib/keys";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase, TEST_PROFILE_ID, testsUseSqlite } from "@/test/db";

import { challengeOf, connectorRefreshBarrier, connectorSince, currentFamilyGrant, disconnectConnectorApp, exchangeCode, issueCode, limitConnectorProfiles, listConnectedApps, OAuthError, refresh, registerClient, verifyAccessToken } from "./oauth";

// Authorization codes against the real database: the unique jti insert is what
// makes a second exchange, including a concurrent one, lose.

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(40), DOSSIER_PASSWORD: "argon2id:m=19456,t=2,p=1:c2FsdA:aGFzaA" } }));

const prisma = () => db.client!;
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(50);

async function signIn() {
  const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
  const code = await issueCode({ clientId, redirectUri: CLAUDE, codeChallenge: challengeOf(VERIFIER), resource: "https://dossier.example/api/mcp" });
  return { clientId, code };
}

beforeEach(async () => {
  connectorRefreshBarrier.wait = null;
  await resetDatabase(prisma());
  await saveSettings({ connectorEnabledAt: "2026-10-23T09:00:00.000Z" });
});
afterAll(() => prisma().$disconnect());

const invalidGrant = async (promise: Promise<unknown>) => {
  await expect(promise).rejects.toBeInstanceOf(OAuthError);
  await expect(promise).rejects.toMatchObject({ code: "invalid_grant" });
};

describe("connector authorization codes", () => {
  it("exchanges a code once and rejects a replay with invalid_grant", async () => {
    const { clientId, code } = await signIn();
    const tokens = await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    expect(tokens.access_token).toEqual(expect.any(String));
    expect(await prisma().connectorAuthCode.count()).toBe(1);
    await invalidGrant(exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER }));
    expect(await prisma().connectorAuthCode.count()).toBe(1);
  });

  it("leaves a code usable when the verifier is wrong", async () => {
    const { clientId, code } = await signIn();
    await expect(exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: "w".repeat(50) })).rejects.toThrow("The code verifier doesn't match.");
    const tokens = await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    expect(tokens.scope).toBe("dossier");
  });

  it("lets exactly one of two concurrent exchanges succeed", async () => {
    const { clientId, code } = await signIn();
    const attempt = () => exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    const [first, second] = await Promise.allSettled([attempt(), attempt()]);
    const fulfilled = [first, second].filter((result) => result.status === "fulfilled");
    const rejected = [first, second].filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({ code: "invalid_grant" });
    expect(await prisma().connectorAuthCode.count()).toBe(1);
  });
});

describe("connector refresh tokens", () => {
  it("rotates a refresh token and rejects the old one, revoking the family when that old one is replayed", async () => {
    const { clientId, code } = await signIn();
    const original = await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    const rotated = await refresh({ refreshToken: original.refresh_token, clientId });
    expect(await verifyAccessToken(rotated.access_token)).toEqual({ clientId, scope: "dossier", profileIds: "all", familyId: expect.any(String) });
    await invalidGrant(refresh({ refreshToken: original.refresh_token, clientId }));
    // Reuse of the rotated token revokes the sign-in, so the replacement cannot be used either.
    await invalidGrant(refresh({ refreshToken: rotated.refresh_token, clientId }));
  });

  it("still rotates a refresh token issued before the ids were stored, once", async () => {
    const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
    const legacy = await new SignJWT({ cid: clientId, res: "https://dossier.example/api/mcp", pwd: passwordFingerprint(), gen: "2026-10-23T09:00:00.000Z" })
      .setProtectedHeader({ alg: "HS256" })
      .setAudience("dossier-connector-refresh")
      .setIssuedAt()
      .setJti(randomUUID())
      .setExpirationTime("30d")
      .sign(deriveKey("connector-refresh"));
    expect(await prisma().connectorRefreshToken.count()).toBe(0);

    const rotated = await refresh({ refreshToken: legacy, clientId });
    expect(rotated.scope).toBe("dossier");
    expect(await verifyAccessToken(rotated.access_token)).toEqual({ clientId, scope: "dossier", profileIds: "all", familyId: expect.any(String) });
    const again = await refresh({ refreshToken: rotated.refresh_token, clientId });
    expect(await verifyAccessToken(again.access_token)).toEqual({ clientId, scope: "dossier", profileIds: "all", familyId: expect.any(String) });
    await invalidGrant(refresh({ refreshToken: legacy, clientId }));
    await invalidGrant(refresh({ refreshToken: again.refresh_token, clientId }));
  });

  it("rejects a refresh token from a sign-in whose row is gone, instead of treating it as one from before rows were stored", async () => {
    const { clientId, tokens } = await signInWith([TEST_PROFILE_ID]);
    await prisma().connectorRefreshToken.deleteMany();
    await invalidGrant(refresh({ refreshToken: tokens.refresh_token, clientId }));
    expect(await prisma().connectorRefreshToken.count()).toBe(0);
  });

  it("lets exactly one of two concurrent refreshes succeed", async () => {
    const { clientId, code } = await signIn();
    const original = await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    const attempt = () => refresh({ refreshToken: original.refresh_token, clientId });
    const [first, second] = await Promise.allSettled([attempt(), attempt()]);
    const fulfilled = [first, second].filter((result) => result.status === "fulfilled");
    expect(fulfilled).toHaveLength(1);
    expect([first, second].filter((result) => result.status === "rejected")).toHaveLength(1);
  });
});

const sqlNull = (value: unknown) => value === true || value === 1 || value === "1" || (typeof value === "bigint" && value === BigInt(1));
const json = (value: unknown) => (typeof value === "string" ? (JSON.parse(value) as unknown) : value);

async function rowsOf(familyId: string) {
  return prisma().$queryRaw<{ rotated: unknown; sqlNull: unknown; profileIds: unknown }[]>`
    SELECT ("rotatedAt" IS NOT NULL) AS "rotated", CASE WHEN "profileIds" IS NULL THEN 1 ELSE 0 END AS "sqlNull", "profileIds"
    FROM "ConnectorRefreshToken" WHERE "familyId" = ${familyId}`;
}

async function signInWith(profileIds?: string[]) {
  const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
  const code = await issueCode({
    clientId,
    redirectUri: CLAUDE,
    codeChallenge: challengeOf(VERIFIER),
    resource: "https://dossier.example/api/mcp",
    ...(profileIds ? { profileIds } : {}),
  });
  const tokens = await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
  const familyId = (await prisma().connectorRefreshToken.findFirstOrThrow({ where: { clientId, rotatedAt: null } })).familyId;
  return { clientId, tokens, familyId };
}

describe("connector profile grants on the refresh token", () => {
  it("ignores a rotated row, and rejects a family that is missing, revoked, or ambiguous", async () => {
    const { clientId, tokens, familyId } = await signInWith([TEST_PROFILE_ID]);
    const rotated = await refresh({ refreshToken: tokens.refresh_token, clientId });
    await prisma().connectorRefreshToken.updateMany({ where: { familyId, rotatedAt: { not: null } }, data: { profileIds: ["wider"] } });
    expect(await verifyAccessToken(rotated.access_token)).toMatchObject({ profileIds: [TEST_PROFILE_ID], familyId });

    await prisma().connectorRefreshToken.updateMany({ where: { familyId, rotatedAt: null }, data: { revokedAt: new Date() } });
    expect(await verifyAccessToken(rotated.access_token)).toBeNull();

    const second = await signInWith([TEST_PROFILE_ID]);
    await prisma().connectorRefreshToken.create({
      data: {
        jti: randomUUID(),
        familyId: second.familyId,
        clientId: second.clientId,
        scope: "dossier",
        expiresAt: new Date(Date.now() + 60_000),
        profileIds: [TEST_PROFILE_ID],
      },
    });
    expect(await currentFamilyGrant(second.familyId)).toBeNull();
    expect(await verifyAccessToken(second.tokens.access_token)).toBeNull();
  });

  it("keeps a legacy token with no family as every profile, and does not trust the access token's profile hint", async () => {
    const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
    const legacy = await new SignJWT({ cid: clientId, scope: "dossier:read", pids: [TEST_PROFILE_ID], pwd: passwordFingerprint(), gen: "2026-10-23T09:00:00.000Z" })
      .setProtectedHeader({ alg: "HS256" })
      .setAudience("dossier-mcp")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(deriveKey("connector-access"));
    expect(await verifyAccessToken(legacy)).toEqual({ clientId, scope: "dossier:read", profileIds: "all", familyId: null });

    const { tokens, familyId } = await signInWith([TEST_PROFILE_ID]);
    const other = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    expect(await limitConnectorProfiles(familyId, [other.id])).toEqual({ ok: true });
    expect((await verifyAccessToken(tokens.access_token))?.profileIds).toEqual([other.id]);
  });

  it("rejects an empty, null, object, or unknown grant, and drops unknown ids that leave one real profile", async () => {
    const { tokens, familyId } = await signInWith([TEST_PROFILE_ID]);
    const current = () => prisma().connectorRefreshToken.findFirstOrThrow({ where: { familyId, rotatedAt: null } });
    for (const profileIds of [[], { bad: true }] as unknown[]) {
      await prisma().connectorRefreshToken.update({ where: { jti: (await current()).jti }, data: { profileIds: profileIds as never } });
      expect(await verifyAccessToken(tokens.access_token)).toBeNull();
    }
    await prisma().connectorRefreshToken.update({ where: { jti: (await current()).jti }, data: { profileIds: Prisma.JsonNull } });
    expect(await verifyAccessToken(tokens.access_token)).toBeNull();
    await prisma().connectorRefreshToken.update({ where: { jti: (await current()).jti }, data: { profileIds: ["missing", TEST_PROFILE_ID] } });
    expect((await verifyAccessToken(tokens.access_token))?.profileIds).toEqual([TEST_PROFILE_ID]);
    await prisma().connectorRefreshToken.update({ where: { jti: (await current()).jti }, data: { profileIds: ["missing"] } });
    expect(await verifyAccessToken(tokens.access_token)).toBeNull();
    expect(await limitConnectorProfiles(familyId, [])).toEqual({ ok: false, error: "Tick at least one profile, or choose all profiles." });
    expect(await limitConnectorProfiles("missing", null)).toEqual({ ok: false, error: "That app is not connected." });
  });

  it("copies the grant onto the replacement, including SQL NULL and JSON null", async () => {
    const all = await signInWith();
    const copiedAll = await refresh({ refreshToken: all.tokens.refresh_token, clientId: all.clientId });
    for (const row of await rowsOf(all.familyId)) expect(sqlNull(row.sqlNull)).toBe(true);
    expect((await verifyAccessToken(copiedAll.access_token))?.profileIds).toBe("all");

    const fixed = await signInWith([TEST_PROFILE_ID]);
    await refresh({ refreshToken: fixed.tokens.refresh_token, clientId: fixed.clientId });
    for (const row of await rowsOf(fixed.familyId)) expect(json(row.profileIds)).toEqual([TEST_PROFILE_ID]);

    const garbage = await signInWith([TEST_PROFILE_ID]);
    await prisma().connectorRefreshToken.updateMany({ where: { familyId: garbage.familyId, rotatedAt: null }, data: { profileIds: Prisma.JsonNull } });
    const narrowed = await refresh({ refreshToken: garbage.tokens.refresh_token, clientId: garbage.clientId });
    const fresh = (await rowsOf(garbage.familyId)).find((row) => !sqlNull(row.rotated));
    expect(sqlNull(fresh?.sqlNull)).toBe(false);
    expect(await verifyAccessToken(narrowed.access_token)).toBeNull();
  });

  it("copies a limit taken before a refresh, and a limit after a refresh changes only the current row", async () => {
    const first = await signInWith();
    expect(await limitConnectorProfiles(first.familyId, [TEST_PROFILE_ID])).toEqual({ ok: true });
    await refresh({ refreshToken: first.tokens.refresh_token, clientId: first.clientId });
    for (const row of await rowsOf(first.familyId)) expect(json(row.profileIds)).toEqual([TEST_PROFILE_ID]);

    const second = await signInWith();
    await refresh({ refreshToken: second.tokens.refresh_token, clientId: second.clientId });
    expect(await limitConnectorProfiles(second.familyId, [TEST_PROFILE_ID])).toEqual({ ok: true });
    const after = await rowsOf(second.familyId);
    expect(sqlNull(after.find((row) => sqlNull(row.rotated))?.sqlNull)).toBe(true);
    expect(json(after.find((row) => !sqlNull(row.rotated))?.profileIds)).toEqual([TEST_PROFILE_ID]);
  });

  it("applies a limit that starts while a refresh holds the family lock to the new row only", async () => {
    if (testsUseSqlite()) return;
    const { clientId, tokens, familyId } = await signInWith();
    let release: () => void = () => {};
    let entered: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    connectorRefreshBarrier.wait = async () => {
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    try {
      const refreshing = refresh({ refreshToken: tokens.refresh_token, clientId });
      await waiting;
      const limiting = limitConnectorProfiles(familyId, [TEST_PROFILE_ID]);
      await vi.waitFor(async () => {
        const locks = await prisma().$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`;
        expect(Number(locks[0]?.n)).toBeGreaterThan(0);
      });
      release();
      await refreshing;
      expect(await limiting).toEqual({ ok: true });
      const after = await rowsOf(familyId);
      expect(sqlNull(after.find((row) => sqlNull(row.rotated))?.sqlNull)).toBe(true);
      expect(json(after.find((row) => !sqlNull(row.rotated))?.profileIds)).toEqual([TEST_PROFILE_ID]);
    } finally {
      connectorRefreshBarrier.wait = null;
    }
  }, 15_000);

  it("lists only live connected apps in profile order with neutral fallback for unreadable client ids", async () => {
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    const frontend = await prisma().profile.create({ data: { name: "Frontend", sort: 2 } });

    const allApp = await signInWith();
    await prisma().connectorRefreshToken.updateMany({ where: { familyId: allApp.familyId }, data: { scope: "dossier:read" } });
    const fixedApp = await signInWith([frontend.id, "missing-id", TEST_PROFILE_ID]);
    await prisma().connectorRefreshToken.updateMany({ where: { familyId: fixedApp.familyId }, data: { scope: "dossier:write" } });
    const revokedApp = await signInWith([backend.id]);
    await prisma().connectorRefreshToken.updateMany({ where: { familyId: revokedApp.familyId }, data: { revokedAt: new Date() } });

    const expiredApp = await signInWith([backend.id]);
    await prisma().connectorRefreshToken.updateMany({
      where: { familyId: expiredApp.familyId },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    });

    const unreadableApp = await signInWith([TEST_PROFILE_ID]);
    await prisma().connectorRefreshToken.updateMany({
      where: { familyId: unreadableApp.familyId },
      data: { clientId: "not-a-valid-client-jwt" },
    });

    const apps = await listConnectedApps();
    expect(apps).toHaveLength(3);

    const byFamily = new Map(apps.map((app) => [app.familyId, app]));
    expect(byFamily.get(allApp.familyId)).toEqual({
      familyId: allApp.familyId,
      clientName: "Claude",
      scope: "dossier:read",
      grantMode: "all",
      profileIds: [],
    });
    // Profile ids are returned in profile order (TEST_PROFILE_ID sort 0 before frontend sort 2), with deleted ids hidden.
    expect(byFamily.get(fixedApp.familyId)).toEqual({
      familyId: fixedApp.familyId,
      clientName: "Claude",
      scope: "dossier:write",
      grantMode: "chosen",
      profileIds: [TEST_PROFILE_ID, frontend.id],
    });
    expect(byFamily.get(unreadableApp.familyId)).toEqual({
      familyId: unreadableApp.familyId,
      clientName: "Connected app",
      scope: "dossier",
      grantMode: "chosen",
      profileIds: [TEST_PROFILE_ID],
    });
  });

  it("disconnectConnectorApp revokes the family immediately so its access token is refused", async () => {
    const target = await signInWith([TEST_PROFILE_ID]);
    const other = await signInWith();
    expect(await verifyAccessToken(target.tokens.access_token)).not.toBeNull();
    expect(await verifyAccessToken(other.tokens.access_token)).not.toBeNull();

    expect(await disconnectConnectorApp(target.familyId)).toEqual({ ok: true });
    expect(await verifyAccessToken(target.tokens.access_token)).toBeNull();
    expect(await verifyAccessToken(other.tokens.access_token)).not.toBeNull();
    expect(await disconnectConnectorApp(target.familyId)).toEqual({ ok: false, error: "That app is not connected." });
    expect(await disconnectConnectorApp("missing-family")).toEqual({ ok: false, error: "That app is not connected." });
  });
});

describe("the connector in the desktop app", () => {
  const desktop = env as { DOSSIER_DESKTOP_TOKEN?: string };
  afterEach(() => {
    delete desktop.DOSSIER_DESKTOP_TOKEN;
  });

  it("is on without anyone turning it on, and its tokens survive a restart", async () => {
    await saveSettings({ connectorEnabledAt: null });
    expect(await connectorSince()).toBeNull();

    desktop.DOSSIER_DESKTOP_TOKEN = "launch-token";
    const since = await connectorSince();
    expect(since).not.toBeNull();
    const { tokens } = await signInWith();
    expect(await verifyAccessToken(tokens.access_token)).not.toBeNull();

    // The next launch has another desktop token, and the same stamp.
    desktop.DOSSIER_DESKTOP_TOKEN = "another-launch-token";
    expect(await connectorSince()).toBe(since);
    expect(await verifyAccessToken(tokens.access_token)).not.toBeNull();
  });

  it("signs apps out when they are disconnected, and stays on", async () => {
    await saveSettings({ connectorEnabledAt: null });
    desktop.DOSSIER_DESKTOP_TOKEN = "launch-token";
    const { tokens } = await signInWith();
    const since = await connectorSince();

    await saveSettings({ connectorEnabledAt: new Date().toISOString() });
    expect(await connectorSince()).not.toBe(since);
    expect(await verifyAccessToken(tokens.access_token)).toBeNull();
  });

  it("stays off on a server the desktop app didn't start", async () => {
    await saveSettings({ connectorEnabledAt: null });
    expect(await connectorSince()).toBeNull();
  });
});
