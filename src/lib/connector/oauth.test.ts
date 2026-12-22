import { SignJWT } from "jose";
import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ DOSSIER_SECRET: "s".repeat(40), DOSSIER_PASSWORD: "argon2id:m=19456,t=2,p=1:c2FsdA:aGFzaA" }));
vi.mock("@/lib/env", () => ({ env }));
const settings = vi.hoisted(() => ({ connectorEnabledAt: "2026-10-23T09:00:00.000Z" as string | null, connectorRedirects: ["https://n8n.example/rest/oauth2-credential/callback"] }));
vi.mock("@/lib/settings-data", () => ({ loadSettings: async () => settings }));
const oauthDb = vi.hoisted(() => ({ reset: () => {} }));
vi.mock("@/lib/prisma", async () => {
  const { memoryConnectorOauth } = await import("@/test/memory-connector-oauth");
  const store = memoryConnectorOauth();
  oauthDb.reset = () => store.reset();
  return { prisma: store };
});

const dnsMock = vi.hoisted(() => ({
  lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));
vi.mock("node:dns/promises", () => ({ lookup: dnsMock.lookup }));
const undiciMock = vi.hoisted(() => ({
  fetch: vi.fn(),
}));
vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal<typeof import("undici")>();
  return { ...actual, fetch: undiciMock.fetch };
});

import { checkAuthorizeRequest } from "@/app/oauth/authorize/request";
import { clearCimdCache } from "@/lib/connector/cimd";
import { deriveKey } from "@/lib/keys";

import {
  addedRedirects,
  allowedRedirect,
  authorizationServerMetadata,
  challengeOf,
  clientAllows,
  exchangeCode,
  formatRedirectDestination,
  grantScope,
  inferClientName,
  isClaudeRedirect,
  issueCode,
  knownCallbacks,
  protectedResourceMetadata,
  readClient,
  redirectProblem,
  refresh,
  registerClient,
  verifyAccessToken,
} from "./oauth";

const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(50);

async function signIn(redirectUri = CLAUDE) {
  const clientId = await registerClient({ name: "Claude", redirectUris: [redirectUri] });
  const code = await issueCode({ clientId, redirectUri, codeChallenge: challengeOf(VERIFIER), resource: "https://dossier.example/api/mcp" });
  return { clientId, code };
}

beforeEach(() => {
  settings.connectorEnabledAt = "2026-10-23T09:00:00.000Z";
  env.DOSSIER_PASSWORD = "argon2id:m=19456,t=2,p=1:c2FsdA:aGFzaA";
  oauthDb.reset();
  clearCimdCache();
  dnsMock.lookup.mockReset().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  undiciMock.fetch.mockReset();
});

describe("the Claude connector's sign-in (#221)", () => {
  it("only sends Claude back to its own callbacks, or a loopback address for Claude's command-line app", () => {
    expect(allowedRedirect(CLAUDE)).toBe(true);
    expect(allowedRedirect("https://claude.com/api/mcp/auth_callback")).toBe(true);
    expect(allowedRedirect("http://localhost:33418/callback")).toBe(true);
    expect(allowedRedirect("http://127.0.0.1:9/callback")).toBe(true);
    expect(allowedRedirect("https://evil.example/api/mcp/auth_callback")).toBe(false);
    expect(allowedRedirect("https://claude.ai/api/mcp/auth_callback/../evil")).toBe(false);
    expect(allowedRedirect("http://localhost:33418/other")).toBe(false);
    expect(allowedRedirect("https://localhost/callback")).toBe(false);
    expect(allowedRedirect("not a url")).toBe(false);
  });

  it("sends another app back to an address added in Settings → MCP connector, exactly (#281)", async () => {
    const added = await addedRedirects();
    expect(added).toEqual(["https://n8n.example/rest/oauth2-credential/callback"]);
    expect(allowedRedirect("https://n8n.example/rest/oauth2-credential/callback", added)).toBe(true);
    expect(allowedRedirect("https://n8n.example/rest/oauth2-credential/callback/", added)).toBe(false);
    expect(allowedRedirect("https://n8n.example/rest/oauth2-credential/callback?x=1", added)).toBe(false);
    expect(allowedRedirect("https://n8n.example/rest/oauth2-credential/callback")).toBe(false);
  });

  it("takes an https callback address, or http on this computer or a private network (#281)", () => {
    for (const ok of [
      "https://n8n.example/rest/oauth2-credential/callback",
      "http://localhost:5678/rest/oauth2-credential/callback",
      "http://192.168.1.20:5678/callback",
      "http://10.0.0.5/callback",
      "http://172.20.1.1/callback",
      "http://n8n:5678/callback",
      "http://n8n.local/callback",
      "http://n8n.home.arpa/callback",
    ]) {
      expect(redirectProblem(ok), ok).toBeNull();
    }
    expect(redirectProblem("http://n8n.example/callback")).toBe("Use an https:// address, or http:// only for an app on this computer or your own network.");
    expect(redirectProblem("http://10.example.com/callback")).toBe("Use an https:// address, or http:// only for an app on this computer or your own network.");
    expect(redirectProblem("http://172.32.0.1/callback")).toBe("Use an https:// address, or http:// only for an app on this computer or your own network.");
    expect(redirectProblem("https://n8n.example/callback#done")).toBe("A callback address can't have a # part or a user name in it.");
    expect(redirectProblem("https://me@n8n.example/callback")).toBe("A callback address can't have a # part or a user name in it.");
    expect(redirectProblem("javascript:alert(1)")).toBe("That isn't a web address. Copy it from the app, starting with https://.");
    expect(redirectProblem("n8n.example/callback")).toBe("That isn't a web address. Copy it from the app, starting with https://.");
  });

  it("keeps a client's redirects in its id, ignoring a loopback port that changes", async () => {
    const clientId = await registerClient({ name: "Claude CLI", redirectUris: ["http://localhost:1234/callback"] });
    const client = await readClient(clientId);
    expect(client).toEqual({ name: "Claude CLI", redirectUris: ["http://localhost:1234/callback"] });
    expect(clientAllows(client!, "http://localhost:5678/callback")).toBe(true);
    expect(clientAllows(client!, CLAUDE)).toBe(false);
    expect(await readClient("forged")).toBeNull();
  });

  it("trades a code for tokens with the PKCE verifier, and refreshes them", async () => {
    const { clientId, code } = await signIn();
    const tokens = await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "dossier" });
    expect(await verifyAccessToken(tokens.access_token)).toEqual({ clientId, scope: "dossier", profileIds: "all", familyId: expect.any(String) });
    // A refresh token isn't an access token.
    expect(await verifyAccessToken(tokens.refresh_token)).toBeNull();

    const renewed = await refresh({ refreshToken: tokens.refresh_token, clientId });
    expect(await verifyAccessToken(renewed.access_token)).toEqual({ clientId, scope: "dossier", profileIds: "all", familyId: expect.any(String) });
    await expect(refresh({ refreshToken: tokens.refresh_token, clientId: "someone else" })).rejects.toThrow("The refresh token is invalid or has expired.");
  });

  it("refuses a wrong verifier, another client or another redirect", async () => {
    const { clientId, code } = await signIn();
    await expect(exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: "w".repeat(50) })).rejects.toThrow("The code verifier doesn't match.");
    await expect(exchangeCode({ code, clientId: "other", redirectUri: CLAUDE, verifier: VERIFIER })).rejects.toThrow("The code was issued to another client.");
    await expect(exchangeCode({ code, clientId, redirectUri: "https://claude.com/api/mcp/auth_callback", verifier: VERIFIER })).rejects.toThrow(
      "The redirect URI doesn't match.",
    );
    await expect(exchangeCode({ code: "forged", clientId, redirectUri: CLAUDE, verifier: VERIFIER })).rejects.toThrow("The code is invalid or has expired.");
  });

  it("signs Claude out on Disconnect Claude, when the connector goes off, and with a new password", async () => {
    const { clientId, code } = await signIn();
    const tokens = await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });

    // Disconnect Claude: a new time on the connector.
    settings.connectorEnabledAt = "2026-10-23T10:00:00.000Z";
    expect(await verifyAccessToken(tokens.access_token)).toBeNull();
    await expect(refresh({ refreshToken: tokens.refresh_token, clientId })).rejects.toThrow("invalid or has expired");
    await expect(exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER })).rejects.toThrow("invalid or has expired");

    // Off: nothing is issued or accepted.
    const fresh = await signIn();
    const freshTokens = await exchangeCode({ code: fresh.code, clientId: fresh.clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    settings.connectorEnabledAt = null;
    expect(await verifyAccessToken(freshTokens.access_token)).toBeNull();
    await expect(signIn()).rejects.toThrow("The MCP connector is off.");

    // A new password, like every browser session.
    settings.connectorEnabledAt = "2026-10-23T11:00:00.000Z";
    const again = await signIn();
    const againTokens = await exchangeCode({ code: again.code, clientId: again.clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    env.DOSSIER_PASSWORD = "argon2id:m=19456,t=2,p=1:c2FsdA:bmV3";
    expect(await verifyAccessToken(againTokens.access_token)).toBeNull();
  });

  it("rejects a refresh token from a sign-in whose row is gone", async () => {
    const { clientId, code } = await signIn();
    const tokens = await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    oauthDb.reset();
    await expect(refresh({ refreshToken: tokens.refresh_token, clientId })).rejects.toThrow("The refresh token is invalid or has expired.");
  });

  it("describes itself at the addresses Claude looks for", () => {
    expect(authorizationServerMetadata("https://dossier.example")).toMatchObject({
      issuer: "https://dossier.example",
      authorization_endpoint: "https://dossier.example/oauth/authorize",
      token_endpoint: "https://dossier.example/api/oauth/token",
      registration_endpoint: "https://dossier.example/api/oauth/register",
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["dossier", "dossier:read", "dossier:write"],
    });
    expect(protectedResourceMetadata("https://dossier.example")).toMatchObject({
      resource: "https://dossier.example/api/mcp",
      authorization_servers: ["https://dossier.example"],
      scopes_supported: ["dossier", "dossier:read", "dossier:write"],
    });
  });

  it("grants a read scope when asked, keeps it on refresh, and treats no scope as full access", async () => {
    expect(grantScope("")).toEqual({ scope: "dossier" });
    expect(grantScope("dossier:write dossier:read")).toEqual({ scope: "dossier:read dossier:write" });
    expect(grantScope("dossier dossier:read")).toEqual({ scope: "dossier" });
    expect(grantScope("admin")).toMatchObject({ error: expect.stringContaining("doesn't offer") });

    const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
    const code = await issueCode({ clientId, redirectUri: CLAUDE, codeChallenge: challengeOf(VERIFIER), resource: "https://dossier.example/api/mcp", scope: "dossier:read" });
    const tokens = await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier: VERIFIER });
    expect(tokens.scope).toBe("dossier:read");
    expect(await verifyAccessToken(tokens.access_token)).toEqual({ clientId, scope: "dossier:read", profileIds: "all", familyId: expect.any(String) });
    const renewed = await refresh({ refreshToken: tokens.refresh_token, clientId });
    expect(renewed.scope).toBe("dossier:read");
    expect(await verifyAccessToken(renewed.access_token)).toEqual({ clientId, scope: "dossier:read", profileIds: "all", familyId: expect.any(String) });
  });

  it("accepts verified multi-client callbacks and known loopback paths, and rejects near misses", () => {
    // Verified hosted + custom-scheme callbacks
    for (const ok of [
      "https://claude.ai/api/mcp/auth_callback",
      "https://claude.com/api/mcp/auth_callback",
      "cursor://anysphere.cursor-mcp/oauth/callback",
      "https://www.cursor.com/agents/mcp/oauth/callback",
      "https://vscode.dev/redirect",
      "https://insiders.vscode.dev/redirect",
      "https://antigravity.google/oauth-callback",
      "https://antigravity.google.com/oauth/callback",
      "https://chatgpt.com/connector_platform_oauth_redirect",
      // Loopback known paths + hosts
      "http://localhost:8787/callback",
      "http://127.0.0.1/",
      "http://127.0.0.1:33418/",
      "http://127.0.0.1:54321/callback/cb_123-abc.XYZ~1",
      "http://localhost:4321/oauth/callback",
      "http://[::1]:8080/callback",
      "http://[::1]:8080/",
      "http://[::1]:8080/oauth/callback",
      "http://[::1]:8080/callback/codex_1",
    ]) {
      expect(allowedRedirect(ok), ok).toBe(true);
    }

    // cursor:// near misses & arbitrary custom schemes
    for (const bad of [
      "cursor://anysphere.cursor-mcp/oauth/callback/extra",
      "cursor://anysphere.cursor-mcp/oauth/callback/",
      "cursor://anysphere.cursor-mcp/oauth/callback?x=1",
      "cursor://anysphere.cursor-mcp/oauth/callback#frag",
      "cursor://anysphere.cursor-mcp/other",
      "cursor://ANYSPHERE.CURSOR-MCP/oauth/callback",
      "cursor://evil/oauth/callback",
      "cursor://evil.example/callback",
      // Arbitrary loopback paths & query/fragment/userinfo
      "http://localhost:33418/admin",
      "http://127.0.0.1:33418/callback/",
      "http://127.0.0.1:33418/callback/a/b",
      "http://127.0.0.1:33418/callback/bad!id",
      "http://localhost:33418/callback?x=1",
      "http://localhost:33418/callback?",
      "http://localhost:33418/callback#frag",
      "http://user@localhost:33418/callback",
      "http://user:pass@127.0.0.1:33418/callback",
      "http://[::1]:8080/admin",
      // Unverified or private-network without manual allowlist
      "http://192.168.1.20:5678/callback",
      "https://t3.codes/oauth/callback",
      "https://windsurf.com/oauth/callback",
      "https://vscode.dev/redirect?foo=1",
      "https://antigravity.google/oauth-callback/",
    ]) {
      expect(allowedRedirect(bad), bad).toBe(false);
    }

    // Private-network http still allowed when manually added
    expect(allowedRedirect("http://192.168.1.20:5678/callback", ["http://192.168.1.20:5678/callback"])).toBe(true);
  });

  it("requires matching query strings in sameRedirect for loopback URIs", async () => {
    const clientId = await registerClient({ name: "Codex", redirectUris: ["http://127.0.0.1:4000/callback/abc?v=1"] });
    const client = await readClient(clientId);
    expect(clientAllows(client!, "http://127.0.0.1:5000/callback/abc?v=1")).toBe(true);
    expect(clientAllows(client!, "http://127.0.0.1:5000/callback/abc?v=2")).toBe(false);
    expect(clientAllows(client!, "http://127.0.0.1:5000/callback/abc")).toBe(false);
  });

  it("attributes client names accurately and never defaults non-Claude clients to Claude", async () => {
    expect(isClaudeRedirect("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isClaudeRedirect("https://claude.com/api/mcp/auth_callback")).toBe(true);
    expect(isClaudeRedirect("http://localhost:8787/callback")).toBe(false);
    expect(isClaudeRedirect("cursor://anysphere.cursor-mcp/oauth/callback")).toBe(false);
    expect(isClaudeRedirect("https://vscode.dev/redirect")).toBe(false);

    expect(inferClientName(["https://claude.ai/api/mcp/auth_callback"])).toBe("Claude");
    expect(inferClientName(["cursor://anysphere.cursor-mcp/oauth/callback", "https://www.cursor.com/agents/mcp/oauth/callback"])).toBe("Cursor");
    expect(inferClientName(["https://vscode.dev/redirect", "https://insiders.vscode.dev/redirect"])).toBe("VS Code");
    expect(inferClientName(["http://localhost:8787/callback"])).toBe("An MCP app");
    expect(inferClientName(["https://vscode.dev/redirect", "http://127.0.0.1/"])).toBe("An MCP app");

    const unnamedToken = await new SignJWT({ redirect_uris: ["http://localhost:8787/callback"] })
      .setProtectedHeader({ alg: "HS256" })
      .setAudience("dossier-connector-client")
      .setIssuedAt()
      .sign(deriveKey("connector-client"));
    expect(await readClient(unnamedToken)).toEqual({ name: "Connected app", redirectUris: ["http://localhost:8787/callback"] });
  });

  it("formats redirect destinations for consent display including custom schemes", () => {
    expect(formatRedirectDestination("https://claude.ai/api/mcp/auth_callback")).toBe("claude.ai");
    expect(formatRedirectDestination("http://127.0.0.1:8787/callback")).toBe("127.0.0.1:8787");
    expect(formatRedirectDestination("cursor://anysphere.cursor-mcp/oauth/callback")).toBe("cursor://anysphere.cursor-mcp");
  });

  it("pins the exact set of verified non-loopback callbacks and rejects unverified clients", () => {
    expect(knownCallbacks()).toEqual([
      "https://claude.ai/api/mcp/auth_callback",
      "https://claude.com/api/mcp/auth_callback",
      "cursor://anysphere.cursor-mcp/oauth/callback",
      "https://www.cursor.com/agents/mcp/oauth/callback",
      "https://vscode.dev/redirect",
      "https://insiders.vscode.dev/redirect",
      "https://antigravity.google/oauth-callback",
      "https://antigravity.google.com/oauth/callback",
      "https://chatgpt.com/connector_platform_oauth_redirect",
    ]);

    for (const unverified of [
      "https://t3.codes/oauth/callback",
      "https://t3.chat/api/mcp/oauth/callback",
      "https://windsurf.com/oauth/callback",
      "https://codeium.com/windsurf/mcp/oauth/callback",
    ]) {
      expect(allowedRedirect(unverified), unverified).toBe(false);
    }
  });

  it("rejects non-canonical numeric loopback hosts and authority tricks while accepting canonical forms", async () => {
    for (const ok of [
      "http://localhost/callback",
      "http://LOCALHOST:8787/callback",
      "http://127.0.0.1/callback",
      "http://127.0.0.1:8787/callback",
      "http://[::1]/callback",
      "http://[::1]:8787/callback",
    ]) {
      expect(allowedRedirect(ok), ok).toBe(true);
    }

    for (const bad of [
      "http://2130706433/callback",
      "http://2130706433:8080/callback",
      "http://0x7f000001/callback",
      "http://0177.0.0.1/callback",
      "http://127.1/callback",
      "http://0x7f.0.0.1/callback",
      "http://127.0.01/callback",
      "http://[::ffff:127.0.0.1]/callback",
      "http://[::ffff:7f00:1]/callback",
      "http://[0:0:0:0:0:0:0:1]/callback",
      "http://%6cocalhost/callback",
      "http://127.0.0.%31/callback",
      "http://localhost\\callback",
      "http://localhost@2130706433/callback",
      "http://127.0.0.1\\@evil.com/callback",
      "http://127.0.0.1:/callback",
    ]) {
      expect(allowedRedirect(bad), bad).toBe(false);
    }

    const ipv4Client = await readClient(await registerClient({ name: "Codex", redirectUris: ["http://127.0.0.1:4000/callback/abc?v=1"] }));
    expect(clientAllows(ipv4Client!, "http://127.0.0.1:5000/callback/abc?v=1")).toBe(true);
    for (const badGiven of [
      "http://2130706433:5000/callback/abc?v=1",
      "http://0x7f000001:5000/callback/abc?v=1",
      "http://0177.0.0.1:5000/callback/abc?v=1",
      "http://[::ffff:127.0.0.1]:5000/callback/abc?v=1",
      "http://user@127.0.0.1:5000/callback/abc?v=1",
    ]) {
      expect(clientAllows(ipv4Client!, badGiven), badGiven).toBe(false);
    }

    const localhostClient = await readClient(await registerClient({ name: "Codex", redirectUris: ["http://localhost:4000/callback"] }));
    expect(clientAllows(localhostClient!, "http://LOCALHOST:5000/callback")).toBe(true);
    expect(clientAllows(localhostClient!, "http://%6cocalhost:5000/callback")).toBe(false);
  });

  it("advertises client_id_metadata_document_supported in authorization server metadata", () => {
    const meta = authorizationServerMetadata("https://dossier.example");
    expect(meta.client_id_metadata_document_supported).toBe(true);
  });

  it("resolves a CIMD client_id, validates authorize requests, and exchanges/refreshes tokens even if CIMD host goes down", async () => {
    const cimdUrl = "https://vscode.dev/oauth/client-metadata.json";
    undiciMock.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          client_id: cimdUrl,
          client_name: "Visual Studio Code",
          redirect_uris: ["https://vscode.dev/redirect", "http://127.0.0.1/"],
          token_endpoint_auth_method: "none",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const client = await readClient(cimdUrl);
    expect(client).toEqual({
      name: "Visual Studio Code",
      redirectUris: ["https://vscode.dev/redirect", "http://127.0.0.1/"],
    });

    // Authorize request with a redirect_uri allowed by both CIMD document and allowedRedirect
    const checked = await checkAuthorizeRequest({
      client_id: cimdUrl,
      redirect_uri: "http://127.0.0.1:54321/",
      response_type: "code",
      code_challenge: challengeOf(VERIFIER),
      code_challenge_method: "S256",
      state: "xyz",
      resource: "https://dossier.example/api/mcp",
    });
    expect(checked).toEqual({
      clientId: cimdUrl,
      clientName: "Visual Studio Code",
      redirectUri: "http://127.0.0.1:54321/",
      codeChallenge: challengeOf(VERIFIER),
      state: "xyz",
      resource: "https://dossier.example/api/mcp",
      scope: "dossier",
    });

    // CIMD redirect_uris do NOT override allowedRedirect (e.g. a disallowed custom path on loopback or unknown https)
    clearCimdCache();
    undiciMock.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          client_id: cimdUrl,
          client_name: "Visual Studio Code",
          redirect_uris: ["https://evil.example/cb", "http://127.0.0.1:5000/admin"],
          token_endpoint_auth_method: "none",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const blockedAuth = await checkAuthorizeRequest({
      client_id: cimdUrl,
      redirect_uri: "https://evil.example/cb",
      response_type: "code",
      code_challenge: challengeOf(VERIFIER),
      code_challenge_method: "S256",
    });
    expect("error" in blockedAuth).toBe(true);

    // Code exchange + refresh work with CIMD client_id even when CIMD host is down
    const code = await issueCode({
      clientId: cimdUrl,
      redirectUri: "http://127.0.0.1:54321/",
      codeChallenge: challengeOf(VERIFIER),
      resource: "https://dossier.example/api/mcp",
    });
    const tokens = await exchangeCode({
      code,
      clientId: cimdUrl,
      redirectUri: "http://127.0.0.1:54321/",
      verifier: VERIFIER,
    });
    expect(await verifyAccessToken(tokens.access_token)).toMatchObject({ clientId: cimdUrl, scope: "dossier" });

    clearCimdCache();
    undiciMock.fetch.mockRejectedValue(new Error("CIMD host unreachable"));
    const refreshed = await refresh({ refreshToken: tokens.refresh_token, clientId: cimdUrl });
    expect(await verifyAccessToken(refreshed.access_token)).toMatchObject({ clientId: cimdUrl, scope: "dossier" });
  });
});
