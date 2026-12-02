import { randomUUID } from "node:crypto";

import { SignJWT } from "jose";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { passwordFingerprint } from "@/lib/auth/session";
import { deriveKey } from "@/lib/keys";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase } from "@/test/db";

import { challengeOf, exchangeCode, issueCode, OAuthError, refresh, registerClient, verifyAccessToken } from "./oauth";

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
    expect(await verifyAccessToken(rotated.access_token)).toEqual({ clientId, scope: "dossier" });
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
    expect(await verifyAccessToken(rotated.access_token)).toEqual({ clientId, scope: "dossier" });
    const again = await refresh({ refreshToken: rotated.refresh_token, clientId });
    expect(await verifyAccessToken(again.access_token)).toEqual({ clientId, scope: "dossier" });
    await invalidGrant(refresh({ refreshToken: legacy, clientId }));
    await invalidGrant(refresh({ refreshToken: again.refresh_token, clientId }));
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
