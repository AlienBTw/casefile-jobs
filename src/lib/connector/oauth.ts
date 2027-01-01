import "server-only";

import { createHash, randomUUID } from "node:crypto";

import { jwtVerify, SignJWT } from "jose";

import { Prisma } from "@/generated/prisma/client";
import { passwordFingerprint } from "@/lib/auth/session";
import { fetchClientMetadata } from "@/lib/connector/cimd";
import { parseStoredGrant } from "@/lib/connector/grant";
import { lockForTransaction } from "@/lib/db-lock";
import { isDesktopApp } from "@/lib/desktop";
import { deriveKey } from "@/lib/keys";
import { prisma } from "@/lib/prisma";
import { isPrivateHost } from "@/lib/private-host";
import { loadSettings } from "@/lib/settings-data";

// Sign-in for the Claude connector (#221, src/app/api/mcp): a small OAuth 2.1
// authorization server, as Claude's custom connectors expect it, with
// Dynamic Client Registration and PKCE (S256 only). Adapted from Anirudh
// Sharma's fork of Dossier. Clients and tokens are signed with keys derived
// from DOSSIER_SECRET, and every one carries a fingerprint of DOSSIER_PASSWORD
// and the time the connector was turned on (connectorEnabledAt). So a new
// password, a new secret, Disconnect all apps, or turning the connector off
// and on signs every app out. A code's id is kept until the code would have
// expired, so the same code can be exchanged only once. A refresh token's id
// is kept too: using it issues a new one and the old one stops working. Using
// an already-rotated refresh token again revokes that whole sign-in. A refresh
// token from before this was stored still works for its first rotation.

/**
 * Exact-match hosted and custom-scheme callback URLs for verified MCP apps,
 * mapped to their display name. No wildcards, no prefix matching.
 */
const KNOWN_CALLBACKS = new Map<string, string>([
  ["https://claude.ai/api/mcp/auth_callback", "Claude"],
  ["https://claude.com/api/mcp/auth_callback", "Claude"],
  ["cursor://anysphere.cursor-mcp/oauth/callback", "Cursor"],
  ["https://www.cursor.com/agents/mcp/oauth/callback", "Cursor"],
  ["https://vscode.dev/redirect", "VS Code"],
  ["https://insiders.vscode.dev/redirect", "VS Code"],
  ["https://antigravity.google/oauth-callback", "Antigravity"],
  ["https://antigravity.google.com/oauth/callback", "Antigravity"],
  ["https://chatgpt.com/connector_platform_oauth_redirect", "ChatGPT"],
]);

/** Verified hosted and custom-scheme callback URLs pre-allowed by the connector. */
export function knownCallbacks(): readonly string[] {
  return Array.from(KNOWN_CALLBACKS.keys());
}

const CLAUDE_HOSTED_CALLBACKS = new Set(["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"]);

const LOOPBACK_CALLBACK_PATHS = new Set(["/", "/callback", "/oauth/callback"]);
const LOOPBACK_CALLBACK_ID_PATH = /^\/callback\/[A-Za-z0-9._~-]{1,128}$/;

/** Legacy full access. An app that asks for no scope still gets this, so existing clients keep working. */
const SCOPE = "dossier";
/** Read profiles, applications and postings. A write token includes this. */
const SCOPE_READ = "dossier:read";
/** Search, score, save and change status. Includes reading. */
const SCOPE_WRITE = "dossier:write";
export const SCOPES_SUPPORTED = [SCOPE, SCOPE_READ, SCOPE_WRITE] as const;
const KNOWN_SCOPES = new Set<string>(SCOPES_SUPPORTED);

/**
 * The scope an authorization request is granted. Asking for nothing grants
 * `dossier` (full access), which is what clients did before read and write existed.
 */
export function grantScope(requested: string | null | undefined): { scope: string } | { error: string } {
  const parts = [...new Set((requested ?? "").trim().split(/\s+/).filter(Boolean))];
  if (parts.length === 0) return { scope: SCOPE };
  const unknown = parts.filter((part) => !KNOWN_SCOPES.has(part));
  if (unknown.length > 0) return { error: `Casefile Jobs doesn't offer ${unknown.join(" ")}. Ask for dossier:read, dossier:write, or dossier.` };
  if (parts.includes(SCOPE)) return { scope: SCOPE };
  return { scope: [SCOPE_READ, SCOPE_WRITE].filter((part) => parts.includes(part)).join(" ") };
}

/** Scope stored on a token. A missing or unknown scope is not full access. */
function tokenScope(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const granted = grantScope(value);
  return "error" in granted ? null : granted.scope;
}

/** Whether `granted` may read, or may change. `dossier:write` may read. `dossier` may do both. */
export function scopeAllows(granted: string, need: "read" | "write"): boolean {
  const parts = new Set(granted.split(/\s+/).filter(Boolean));
  if (parts.has(SCOPE)) return true;
  if (need === "read") return parts.has(SCOPE_READ) || parts.has(SCOPE_WRITE);
  return parts.has(SCOPE_WRITE);
}

/** What the consent page says the app will be able to do. */
export function connectionSummary(scope: string): { lead: string; can: string[]; limit: string | null } {
  if (scopeAllows(scope, "write")) {
    return {
      lead: scope === SCOPE ? "It didn't ask for a narrower permission, so Allow lets it read and change your job search." : "It asked to read and change your job search.",
      can: [
        "search for jobs on the portals you've switched on, and score postings against your profile",
        "read your profile and your applications, with their resumes and cover letters, but not your contact details or notes",
        "save applications it writes for you as drafts, and change their status",
        "suggest additions to your profile, which change nothing until you confirm them in Casefile Jobs",
      ],
      limit: null,
    };
  }
  return {
    lead: "It asked to only read.",
    can: [
      "read your profile and your applications, with their resumes and cover letters, but not your contact details or notes",
      "read job postings already in Casefile Jobs",
    ],
    limit: "It can't search for jobs, save anything, or change a status.",
  };
}

const ACCESS_TOKEN_SECONDS = 60 * 60;
const REFRESH_TOKEN_SECONDS = 30 * 24 * 60 * 60;
const CODE_SECONDS = 5 * 60;

const AUDIENCE = { client: "dossier-connector-client", code: "dossier-connector-code", access: "dossier-mcp", refresh: "dossier-connector-refresh" } as const;
type TokenKind = keyof typeof AUDIENCE;
const key = (kind: TokenKind) => deriveKey(`connector-${kind}`);

/**
 * Inside the desktop app the connector is always on, as the app's own MCP
 * server. Until someone disconnects the apps, tokens carry this fixed stamp, so
 * they outlive a restart.
 */
const DESKTOP_SINCE = "2000-01-01T00:00:00.000Z";

/** When the connector was turned on, or Claude last disconnected; null while it's off (never, in the desktop app). */
export async function connectorSince(): Promise<string | null> {
  return (await loadSettings()).connectorEnabledAt ?? (isDesktopApp() ? DESKTOP_SINCE : null);
}

/**
 * Whether an app may be sent back to `uri` after sign-in: a verified app's
 * exact callback, a loopback `http:` address on a known callback path (without
 * query, fragment, or userinfo), or another app's address added in Settings →
 * MCP connector, exactly as added (#281).
 */
export function allowedRedirect(uri: string, added: readonly string[] = []): boolean {
  if (KNOWN_CALLBACKS.has(uri) || added.includes(uri)) return true;
  if (uri.includes("?") || uri.includes("#")) return false;
  try {
    const url = new URL(uri);
    if (url.protocol !== "http:" || !isLoopback(url, uri)) return false;
    if (url.search || url.hash || url.username || url.password) return false;
    return LOOPBACK_CALLBACK_PATHS.has(url.pathname) || LOOPBACK_CALLBACK_ID_PATH.test(url.pathname);
  } catch {
    return false;
  }
}

const CANONICAL_LOOPBACK_AUTHORITY = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$|\?|#)/i;

const isLoopback = (url: URL, rawUri: string) =>
  CANONICAL_LOOPBACK_AUTHORITY.test(rawUri) &&
  (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");

/**
 * Whether signing in sends the user back to a verified app's own website, which
 * no other app can receive. A custom scheme such as `cursor://` doesn't count:
 * any program on the computer can register it.
 */
export function isVerifiedHostedCallback(redirectUri: string): boolean {
  return KNOWN_CALLBACKS.has(redirectUri) && redirectUri.startsWith("https://");
}

/** Whether `redirectUri` is one of Claude's hosted callbacks. */
export function isClaudeRedirect(redirectUri: string): boolean {
  return CLAUDE_HOSTED_CALLBACKS.has(redirectUri);
}

/**
 * Infers a client name from registered `redirectUris` when every URI maps to
 * the same verified app in `KNOWN_CALLBACKS`, otherwise `"An MCP app"`.
 */
export function inferClientName(redirectUris: readonly string[]): string {
  const names = new Set(redirectUris.map((uri) => KNOWN_CALLBACKS.get(uri)));
  if (names.size === 1) {
    const [only] = names;
    if (only) return only;
  }
  return "An MCP app";
}

/**
 * Formats a redirect URI's destination for display on the consent page:
 * `host` for http(s), or `scheme://host` for custom schemes such as `cursor://`.
 */
export function formatRedirectDestination(uri: string): string {
  try {
    const url = new URL(uri);
    if (url.protocol === "http:" || url.protocol === "https:") return url.host;
    if (url.host) return `${url.protocol}//${url.host}`;
    const authority = url.pathname.replace(/^\/+/, "").split("/")[0];
    return authority ? `${url.protocol}//${authority}` : uri;
  } catch {
    return uri;
  }
}

/** Other apps' callback addresses, added in Settings → MCP connector (#281). */
export async function addedRedirects(): Promise<string[]> {
  return (await loadSettings()).connectorRedirects;
}

/**
 * Why `uri` can't be another app's callback, or null (#281): https, or http
 * only on this computer or a private network, without a fragment or a
 * user name in it.
 */
export function redirectProblem(uri: string): string | null {
  const url = URL.canParse(uri) ? new URL(uri) : null;
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return "That isn't a web address. Copy it from the app, starting with https://.";
  if (url.hash || url.username || url.password) return "A callback address can't have a # part or a user name in it.";
  if (url.protocol === "http:" && !isPrivateHost(url.hostname)) return "Use an https:// address, or http:// only for an app on this computer or your own network.";
  return null;
}

/** The same redirect, ignoring a loopback address's port, which changes each time. */
function sameRedirect(registered: string, given: string): boolean {
  if (registered === given) return true;
  try {
    const a = new URL(registered);
    const b = new URL(given);
    return (
      isLoopback(a, registered) &&
      isLoopback(b, given) &&
      a.protocol === b.protocol &&
      a.hostname === b.hostname &&
      a.pathname === b.pathname &&
      a.search === b.search
    );
  } catch {
    return false;
  }
}

async function sign(kind: TokenKind, claims: Record<string, unknown>, seconds: number | null, jti = randomUUID()): Promise<string> {
  const jwt = new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).setAudience(AUDIENCE[kind]).setIssuedAt().setJti(jti);
  return (seconds === null ? jwt : jwt.setExpirationTime(`${seconds}s`)).sign(key(kind));
}

/** Advisory-lock key. PostgreSQL serializes refreshes of one token; SQLite already runs one transaction at a time. */
function lockKey(name: string): number {
  return createHash("sha256").update(name).digest().readInt32BE(0);
}

/** The same family lock refresh takes, so a later edit can share it. */
export function connectorFamilyLockKey(familyId: string): number {
  return lockKey(`connector-family:${familyId}`);
}

/**
 * Runs inside a refresh, after the family lock is held and the current row
 * re-read, before that row is rotated. Left null except while a test holds
 * the lock open. It does not change the grant.
 */
export const connectorRefreshBarrier: { wait: (() => Promise<void>) | null } = { wait: null };

async function verify(kind: TokenKind, token: string | null | undefined): Promise<Record<string, unknown> | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(kind), { audience: AUDIENCE[kind], algorithms: ["HS256"] });
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The password and the connector's time a token was signed for: both must still hold. */
async function stamp(): Promise<{ pwd: string; gen: string } | null> {
  const since = await connectorSince();
  return since ? { pwd: passwordFingerprint(), gen: since } : null;
}

const stillValid = (claims: Record<string, unknown>, current: { pwd: string; gen: string } | null) =>
  current !== null && claims.pwd === current.pwd && claims.gen === current.gen;

// ─── Clients ─────────────────────────────────────────────────────────────────

export type Client = { name: string; redirectUris: string[] };

/** Registers a client (RFC 7591): its id is a signed note of its name and redirects. */
export async function registerClient(client: Client): Promise<string> {
  // Client ids don't expire: Claude keeps the one it registered.
  return sign("client", { name: client.name, redirect_uris: client.redirectUris }, null);
}

export async function readClient(clientId: string | null | undefined): Promise<Client | null> {
  if (typeof clientId === "string" && clientId.startsWith("https://")) {
    return fetchClientMetadata(clientId);
  }
  const claims = await verify("client", clientId);
  const uris = claims?.redirect_uris;
  if (!claims || !Array.isArray(uris) || !uris.every((uri) => typeof uri === "string")) return null;
  return { name: typeof claims.name === "string" && claims.name.trim() ? claims.name : "Connected app", redirectUris: uris };
}

/** Whether a client registered `redirectUri`. */
export const clientAllows = (client: Client, redirectUri: string) => client.redirectUris.some((uri) => sameRedirect(uri, redirectUri));

// ─── Codes and tokens ────────────────────────────────────────────────────────

export class OAuthError extends Error {
  constructor(
    readonly code: "invalid_request" | "invalid_grant" | "invalid_client" | "unsupported_grant_type",
    message: string,
  ) {
    super(message);
  }
}

/** The one-time code handed back once the user allows an app in, valid for five minutes. No scope asked means full access. */
export async function issueCode(grant: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
  scope?: string;
  /** A fixed profile list. Omitted, null, or empty stays off the code, which is every profile. The Allow screen passes a fixed list when "Only the profiles I tick" is chosen. */
  profileIds?: string[] | null;
}): Promise<string> {
  const current = await stamp();
  if (!current) throw new OAuthError("invalid_request", "The MCP connector is off.");
  const granted = grantScope(grant.scope ?? "");
  if ("error" in granted) throw new OAuthError("invalid_request", granted.error);
  const ids = [...new Set((grant.profileIds ?? []).filter((id) => typeof id === "string" && id.length > 0 && id.length <= 100))];
  // NULL is an omitted claim, not the JSON value null.
  const profileClaim = ids.length > 0 ? { pids: ids } : {};
  return sign(
    "code",
    { cid: grant.clientId, uri: grant.redirectUri, chl: grant.codeChallenge, res: grant.resource, scope: granted.scope, ...profileClaim, ...current },
    CODE_SECONDS,
  );
}

/** S256: the challenge is the verifier's SHA-256, base64url-encoded. */
export function challengeOf(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export type TokenPair = { access_token: string; refresh_token: string; token_type: "Bearer"; expires_in: number; scope: string };

type Stamp = { pwd: string; gen: string };
type TokenDb = Prisma.TransactionClient | typeof prisma;
type StoredProfiles = { sqlNull: true } | { sqlNull: false; value: unknown };

/**
 * Issues the current refresh token in `familyId` and the access token that goes with it.
 * The refresh row is written before the token is returned, so a replay can find it.
 * SQL NULL profile ids are omitted. A JSON array is copied as that array.
 */
async function issueTokens(
  db: TokenDb,
  clientId: string,
  resource: string,
  current: Stamp,
  familyId: string,
  scope = SCOPE,
  stored: StoredProfiles = { sqlNull: true },
): Promise<TokenPair> {
  const refreshJti = randomUUID();
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_SECONDS * 1000);
  await db.connectorRefreshToken.create({
    data: {
      jti: refreshJti,
      familyId,
      clientId,
      resource,
      scope,
      expiresAt,
      ...(stored.sqlNull ? {} : { profileIds: stored.value === null ? Prisma.JsonNull : (stored.value as Prisma.InputJsonValue) }),
    },
  });
  const hint =
    !stored.sqlNull && Array.isArray(stored.value) && stored.value.every((id) => typeof id === "string") ? { pids: stored.value } : {};
  return {
    access_token: await sign("access", { cid: clientId, res: resource, scope, fam: familyId, ...hint, ...current }, ACCESS_TOKEN_SECONDS),
    refresh_token: await sign("refresh", { cid: clientId, res: resource, scope, fam: familyId, ...current }, REFRESH_TOKEN_SECONDS, refreshJti),
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_SECONDS,
    scope,
  };
}

/** A code's profile claim. Missing means every profile. Anything else that is not a non-empty id list is rejected, not widened. */
function profileIdsFromCodeClaim(value: unknown): StoredProfiles | "reject" {
  if (value === undefined) return { sqlNull: true };
  if (Array.isArray(value) && value.length > 0 && value.every((id) => typeof id === "string" && id.length > 0 && id.length <= 100)) {
    return { sqlNull: false, value: [...new Set(value)] };
  }
  return "reject";
}

/** SQL NULL and JSON null both arrive as JavaScript null. The column itself tells them apart. */
async function interpretProfileIds(db: TokenDb, jti: string, value: unknown): Promise<StoredProfiles | null> {
  if (value != null) return { sqlNull: false, value: typeof value === "string" ? jsonOr(value) : value };
  const rows = await db.$queryRaw<{ sqlNull?: number | boolean | bigint | string; sqlnull?: number | boolean | bigint | string }[]>(
    Prisma.sql`SELECT CASE WHEN "profileIds" IS NULL THEN 1 ELSE 0 END AS "sqlNull" FROM "ConnectorRefreshToken" WHERE "jti" = ${jti}`,
  );
  const row = rows[0];
  if (!row) return null;
  const flag = row.sqlNull ?? row.sqlnull;
  const sqlNull = flag === true || flag === 1 || flag === "1" || (typeof flag === "bigint" && flag === BigInt(1));
  return sqlNull ? { sqlNull: true } : { sqlNull: false, value: null };
}

function jsonOr(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

async function profileIdList(db: TokenDb): Promise<string[]> {
  const rows = await db.profile.findMany({ select: { id: true } });
  return rows.map((row) => row.id);
}

async function revokeFamily(db: TokenDb, familyId: string): Promise<void> {
  await db.connectorRefreshToken.updateMany({ where: { familyId }, data: { revokedAt: new Date() } });
}

/** Inserts one row, or zero when the primary key is already taken. `ON CONFLICT` does not abort a transaction. */
async function insertOnce(db: TokenDb, sql: Prisma.Sql): Promise<boolean> {
  const inserted = await db.$executeRaw(sql);
  return inserted === 1;
}

/**
 * Records a code's jti so only one exchange can win. A duplicate insert loses
 * the primary key and comes back as zero rows. Rows whose code would already
 * have expired are dropped first; a replay after that still fails, because the
 * JWT itself has expired.
 */
async function consumeCode(jti: string, expiresAt: Date): Promise<boolean> {
  await prisma.connectorAuthCode.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  return insertOnce(
    prisma,
    Prisma.sql`INSERT INTO "ConnectorAuthCode" ("jti", "expiresAt") VALUES (${jti}, ${expiresAt}) ON CONFLICT ("jti") DO NOTHING`,
  );
}

/** Trades a code for tokens, checking the client, the redirect and the PKCE verifier. The code works once. */
export async function exchangeCode({ code, clientId, redirectUri, verifier }: { code: string; clientId: string; redirectUri: string; verifier: string }): Promise<TokenPair> {
  const [claims, current] = await Promise.all([verify("code", code), stamp()]);
  if (!claims || !stillValid(claims, current)) throw new OAuthError("invalid_grant", "The code is invalid or has expired.");
  if (claims.cid !== clientId) throw new OAuthError("invalid_grant", "The code was issued to another client.");
  if (typeof claims.uri !== "string" || !sameRedirect(claims.uri, redirectUri)) throw new OAuthError("invalid_grant", "The redirect URI doesn't match.");
  if (!verifier || challengeOf(verifier) !== claims.chl) throw new OAuthError("invalid_grant", "The code verifier doesn't match.");
  const jti = typeof claims.jti === "string" ? claims.jti : "";
  if (!jti) throw new OAuthError("invalid_grant", "The code is invalid or has expired.");
  const expiresAt = typeof claims.exp === "number" ? new Date(claims.exp * 1000) : new Date(Date.now() + CODE_SECONDS * 1000);
  // After the checks, so a wrong verifier doesn't burn the code. The insert is the single-use gate.
  if (!(await consumeCode(jti, expiresAt))) throw new OAuthError("invalid_grant", "The code is invalid or has expired.");
  // A code issued before scopes were stored carries full access.
  const scope = tokenScope(claims.scope) ?? SCOPE;
  const stored = profileIdsFromCodeClaim(claims.pids);
  if (stored === "reject") throw new OAuthError("invalid_grant", "The code is invalid or has expired.");
  return issueTokens(prisma, clientId, String(claims.res ?? ""), current!, randomUUID(), scope, stored);
}

const REFRESH_INVALID = "The refresh token is invalid or has expired.";

/**
 * New tokens for a refresh token. The presented token is marked rotated in the
 * same transaction that stores its replacement, so only one caller can win.
 * Presenting a token that was already rotated revokes the family: the replacement
 * stops working too. A token with no row and no family (issued before rotation
 * was stored) is claimed on first use and still rotates.
 */
export async function refresh({ refreshToken, clientId }: { refreshToken: string; clientId: string }): Promise<TokenPair> {
  const [claims, current] = await Promise.all([verify("refresh", refreshToken), stamp()]);
  if (!claims || !stillValid(claims, current) || claims.cid !== clientId) throw new OAuthError("invalid_grant", REFRESH_INVALID);
  const jti = typeof claims.jti === "string" ? claims.jti : "";
  if (!jti || !current) throw new OAuthError("invalid_grant", REFRESH_INVALID);
  const resource = String(claims.res ?? "");
  // No scope claim: a refresh token from before read and write existed. Anything else must be a known scope.
  const scope = claims.scope === undefined ? SCOPE : tokenScope(claims.scope);
  if (!scope) throw new OAuthError("invalid_grant", REFRESH_INVALID);
  const expiresAt = typeof claims.exp === "number" ? new Date(claims.exp * 1000) : new Date(Date.now() + REFRESH_TOKEN_SECONDS * 1000);

  const issued = await prisma.$transaction(async (tx) => {
    await lockForTransaction(tx, lockKey(`connector-refresh:${jti}`));
    await tx.connectorRefreshToken.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    const row = await tx.connectorRefreshToken.findUnique({ where: { jti } });
    if (!row) {
      // Only a token from before rows were stored may be claimed, and those have no family. One with a family had its row deleted.
      if (claims.fam !== undefined) return null;
      const familyId = randomUUID();
      const claimed = await insertOnce(
        tx,
        Prisma.sql`INSERT INTO "ConnectorRefreshToken" ("jti", "familyId", "clientId", "resource", "scope", "rotatedAt", "expiresAt") VALUES (${jti}, ${familyId}, ${clientId}, ${resource}, ${scope}, ${new Date()}, ${expiresAt}) ON CONFLICT ("jti") DO NOTHING`,
      );
      if (!claimed) {
        const lost = await tx.connectorRefreshToken.findUnique({ where: { jti } });
        if (lost) {
          await lockForTransaction(tx, connectorFamilyLockKey(lost.familyId));
          await revokeFamily(tx, lost.familyId);
        }
        return null;
      }
      // The column list omits profileIds, so a token from before the column stays SQL NULL.
      return issueTokens(tx, clientId, resource, current, familyId, scope, { sqlNull: true });
    }
    if (row.clientId !== clientId) return null;
    await lockForTransaction(tx, connectorFamilyLockKey(row.familyId));
    const fresh = await tx.connectorRefreshToken.findUnique({ where: { jti } });
    if (!fresh || fresh.revokedAt) return null;
    if (fresh.rotatedAt) {
      await revokeFamily(tx, fresh.familyId);
      return null;
    }
    const stored = await interpretProfileIds(tx, fresh.jti, fresh.profileIds);
    if (!stored) return null;
    const won = await tx.connectorRefreshToken.updateMany({
      where: { jti, rotatedAt: null, revokedAt: null },
      data: { rotatedAt: new Date() },
    });
    if (won.count !== 1) {
      await revokeFamily(tx, fresh.familyId);
      return null;
    }
    // After the row is rotated and before its replacement is stored, so a test can
    // start an edit that has to wait for this lock.
    if (connectorRefreshBarrier.wait) await connectorRefreshBarrier.wait();
    return issueTokens(tx, clientId, resource, current, fresh.familyId, fresh.scope || scope, stored);
  });
  if (!issued) throw new OAuthError("invalid_grant", REFRESH_INVALID);
  return issued;
}

/** Whether a bearer token lets an app use Casefile Jobs now, which scope it carries, and which profiles. */
export async function verifyAccessToken(
  token: string | null | undefined,
): Promise<{ clientId: string; scope: string; profileIds: string[] | "all"; familyId: string | null } | null> {
  const [claims, current] = await Promise.all([verify("access", token), stamp()]);
  if (!claims || !stillValid(claims, current)) return null;
  const fam = typeof claims.fam === "string" && claims.fam ? claims.fam : null;
  // A token from before families were stored is every profile. It does not look up a row.
  if (!fam) {
    const scope = claims.scope === undefined ? SCOPE : tokenScope(claims.scope);
    if (!scope) return null;
    return { clientId: String(claims.cid ?? ""), scope, profileIds: "all", familyId: null };
  }
  const grant = await currentFamilyGrant(fam);
  if (!grant) return null;
  return { clientId: grant.clientId, scope: grant.scope, profileIds: grant.profileIds, familyId: fam };
}

/** The one unrotated, non-revoked row of a family, or null when it is missing, revoked, ambiguous, or not a grant. */
export async function currentFamilyGrant(familyId: string): Promise<{ clientId: string; scope: string; profileIds: string[] | "all" } | null> {
  const rows = await prisma.connectorRefreshToken.findMany({ where: { familyId, rotatedAt: null, revokedAt: null } });
  if (rows.length !== 1) return null;
  const row = rows[0]!;
  const scope = tokenScope(row.scope);
  if (!scope) return null;
  const stored = await interpretProfileIds(prisma, row.jti, row.profileIds);
  if (!stored) return null;
  if (stored.sqlNull) return { clientId: row.clientId, scope, profileIds: "all" };
  const parsed = parseStoredGrant(stored.value, false, await profileIdList(prisma));
  if (!parsed.ok) return null;
  return { clientId: row.clientId, scope, profileIds: parsed.profileIds };
}

/**
 * Writes the current grant of one family. Not a route: Settings and the race
 * test call it. `null` is SQL NULL (every profile). An array that names no
 * current profile is rejected and the row is left as it was. Exactly one
 * unrotated, non-revoked row is required.
 */
export async function limitConnectorProfiles(familyId: string, profileIds: string[] | null): Promise<{ ok: true } | { ok: false; error: string }> {
  return prisma.$transaction(async (tx) => {
    await lockForTransaction(tx, connectorFamilyLockKey(familyId));
    const rows = await tx.connectorRefreshToken.findMany({
      where: { familyId, rotatedAt: null, revokedAt: null },
      select: { jti: true },
    });
    if (rows.length !== 1) return { ok: false, error: "That app is not connected." };
    const jti = rows[0]!.jti;
    if (profileIds === null) {
      await tx.connectorRefreshToken.update({ where: { jti }, data: { profileIds: Prisma.DbNull } });
      return { ok: true };
    }
    const existing = await tx.profile.findMany({ where: { id: { in: profileIds } }, select: { id: true } });
    const known = new Set(existing.map((row) => row.id));
    const kept: string[] = [];
    for (const id of profileIds) {
      if (known.has(id) && !kept.includes(id)) kept.push(id);
    }
    if (kept.length === 0) return { ok: false, error: "Tick at least one profile, or choose all profiles." };
    await tx.connectorRefreshToken.update({ where: { jti }, data: { profileIds: kept } });
    return { ok: true };
  });
}

export type ConnectedApp = {
  familyId: string;
  clientName: string;
  scope: string;
  grantMode: "all" | "chosen";
  profileIds: string[];
};

/** The names of the connected apps, each once: an app connected twice is listed once. */
export async function connectedAppNames(): Promise<string[]> {
  return [...new Set((await listConnectedApps()).map((app) => app.clientName))];
}

/**
 * Live connected apps for Settings → MCP connector: one entry per refresh
 * family with a single unrotated, non-revoked, unexpired row. Profile ids are
 * returned in profile order and never include deleted profiles.
 */
export async function listConnectedApps(orderedProfileIds?: readonly string[]): Promise<ConnectedApp[]> {
  const currentIds =
    orderedProfileIds ??
    (await prisma.profile.findMany({ orderBy: [{ sort: "asc" }, { createdAt: "asc" }], select: { id: true } })).map((row) => row.id);
  const now = new Date();
  const rows = await prisma.connectorRefreshToken.findMany({
    where: { rotatedAt: null, revokedAt: null },
    orderBy: { createdAt: "desc" },
  });
  const byFamily = new Map<string, typeof rows>();
  for (const row of rows) {
    const group = byFamily.get(row.familyId) ?? [];
    group.push(row);
    byFamily.set(row.familyId, group);
  }
  const apps: ConnectedApp[] = [];
  for (const [familyId, group] of byFamily) {
    if (group.length !== 1) continue;
    const row = group[0]!;
    if (row.expiresAt <= now) continue;
    const scope = tokenScope(row.scope);
    if (!scope) continue;
    const stored = await interpretProfileIds(prisma, row.jti, row.profileIds);
    if (!stored) continue;
    let grantMode: "all" | "chosen" = "all";
    let profileIds: string[] = [];
    if (!stored.sqlNull) {
      const parsed = parseStoredGrant(stored.value, false, currentIds);
      if (!parsed.ok || parsed.profileIds === "all") continue;
      const allowed = new Set(parsed.profileIds);
      grantMode = "chosen";
      profileIds = currentIds.filter((id) => allowed.has(id));
    }
    const client = await readClient(row.clientId);
    const clientName = client?.name.trim() || "Connected app";
    apps.push({ familyId, clientName, scope, grantMode, profileIds });
  }
  return apps;
}

/** Revokes one connected app's refresh family under the family lock so its access and refresh tokens stop working immediately. */
export async function disconnectConnectorApp(familyId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  return prisma.$transaction(async (tx) => {
    await lockForTransaction(tx, connectorFamilyLockKey(familyId));
    const rows = await tx.connectorRefreshToken.findMany({
      where: { familyId, rotatedAt: null, revokedAt: null },
      select: { jti: true },
    });
    if (rows.length !== 1) return { ok: false, error: "That app is not connected." };
    await revokeFamily(tx, familyId);
    return { ok: true };
  });
}

// ─── Addresses ───────────────────────────────────────────────────────────────

/** The MCP endpoint, as Claude is given it. */
export const mcpUrl = (origin: string) => `${origin}/api/mcp`;

/** RFC 8414 metadata: where Claude registers, signs in and gets tokens. */
export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...SCOPES_SUPPORTED],
    client_id_metadata_document_supported: true,
  };
}

/** RFC 9728 metadata: which server protects the MCP endpoint. */
export function protectedResourceMetadata(origin: string) {
  return {
    resource: mcpUrl(origin),
    authorization_servers: [origin],
    scopes_supported: [...SCOPES_SUPPORTED],
    bearer_methods_supported: ["header"],
    resource_name: "Casefile Jobs",
  };
}
