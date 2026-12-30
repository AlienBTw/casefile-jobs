import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { answerPendingApproval } from "@/app/oauth/approve/actions";
import ApprovePage from "@/app/oauth/approve/page";
import { resetApprovals } from "@/lib/desktop-approval";
import { challengeOf, exchangeCode, registerClient } from "@/lib/connector/oauth";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { DELETE as dismissed, GET as pending } from "./pending/route";
import { POST as result } from "./result/route";
import { GET as start } from "./start/route";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const env = vi.hoisted(() => ({
  DOSSIER_SECRET: "s".repeat(40),
  DOSSIER_PASSWORD: "argon2id:m=19456,t=2,p=1:c2FsdA:aGFzaA",
  DOSSIER_DESKTOP_TOKEN: undefined as string | undefined,
}));
vi.mock("@/lib/env", () => ({ env }));
const signedIn = vi.hoisted(() => ({ value: true }));
vi.mock("@/lib/auth/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/session")>()),
  getSession: vi.fn(async () => (signedIn.value ? { persistent: true } : null)),
  verifySession: vi.fn(async () => ({ persistent: true })),
}));
vi.mock("@/app/oauth/authorize/consent", () => ({ Consent: () => null }));
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
  }),
}));

const { markDesktopWindow } = await import("@/lib/desktop-window");

const ORIGIN = "http://127.0.0.1:47318";
const HOST = "127.0.0.1:47318";
const CALLBACK = "http://127.0.0.1:5000/callback";
const VERIFIER = "v".repeat(50);

let clientId = "";

const query = (change: Record<string, string> = {}) =>
  new URLSearchParams({
    client_id: clientId,
    redirect_uri: CALLBACK,
    response_type: "code",
    code_challenge: challengeOf(VERIFIER),
    code_challenge_method: "S256",
    state: "xyz",
    ...change,
  }).toString();

const open = (search = query(), headers: Record<string, string> = {}) => start(new Request(`${ORIGIN}/api/desktop/approval/start?${search}`, { headers: { host: HOST, ...headers } }));

async function begin() {
  const response = await open();
  const id = new URL(response.headers.get("location")!, ORIGIN).searchParams.get("request")!;
  return { response, id, cookie: response.headers.get("set-cookie")!.split(";")[0]! };
}

const collect = async (id: string, cookie?: string, host = HOST) => {
  const response = await result(new NextRequest(`${ORIGIN}/api/desktop/approval/result?request=${id}`, { method: "POST", headers: { host, ...(cookie ? { cookie } : {}) } }));
  return response.status === 200 ? ((await response.json()) as { status: string; url?: string }) : response.status;
};

const shown = async (token?: string) => {
  const response = await pending(new Request(`${ORIGIN}/api/desktop/approval/pending`, { headers: token ? { "x-dossier-desktop-token": token } : {} }));
  return response.status === 200 ? ((await response.json()) as { request: string | null }).request : response.status;
};

beforeEach(async () => {
  await resetDatabase(db.client!);
  resetApprovals();
  jar.clear();
  signedIn.value = true;
  env.DOSSIER_DESKTOP_TOKEN = "launch-token";
  clientId = await registerClient({ name: "Claude Code", redirectUris: [CALLBACK] });
});
afterAll(() => db.client!.$disconnect());

describe("approving an MCP app in the desktop window", () => {
  it("queues the browser's request without signing it in, and the window's Allow sends it on once", async () => {
    const { response, id, cookie } = await begin();
    expect(response.status).toBe(303);
    const setCookie = response.headers.get("set-cookie")!;
    expect(setCookie).toContain("HttpOnly; SameSite=Strict");
    expect(setCookie).not.toContain("dossier_session");
    expect(response.headers.get("location")).not.toContain(cookie.split("=")[1]);
    expect(await shown("launch-token")).toBe(id);
    expect(await collect(id, cookie)).toEqual({ status: "waiting" });

    await markDesktopWindow();
    expect(await answerPendingApproval({ request: id, allow: true, grantMode: "chosen", profileIds: [TEST_PROFILE_ID] })).toEqual({ ok: true, data: {} });

    expect(await collect(id)).toEqual({ status: "gone" });
    const collected = await collect(id, cookie);
    expect(collected).toMatchObject({ status: "done" });
    const back = new URL((collected as { url: string }).url);
    expect(back.origin + back.pathname).toBe(CALLBACK);
    expect(back.searchParams.get("state")).toBe("xyz");
    await expect(exchangeCode({ code: back.searchParams.get("code")!, clientId, redirectUri: CALLBACK, verifier: VERIFIER })).resolves.toHaveProperty("access_token");
    expect(await collect(id, cookie)).toEqual({ status: "gone" });
  });

  it("sends the browser back with access_denied on Deny", async () => {
    const { id, cookie } = await begin();
    await markDesktopWindow();
    await answerPendingApproval({ request: id, allow: false });
    const collected = (await collect(id, cookie)) as { url: string };
    expect(new URL(collected.url).searchParams.get("error")).toBe("access_denied");
  });

  it("ends a dismissed request as Deny would, only with the token", async () => {
    const { id, cookie } = await begin();
    const dismiss = async (token: string) =>
      (await dismissed(new Request(`${ORIGIN}/api/desktop/approval/pending?request=${id}`, { method: "DELETE", headers: { "x-dossier-desktop-token": token } }))).status;
    expect(await dismiss("wrong")).toBe(404);
    expect(await collect(id, cookie)).toEqual({ status: "waiting" });
    expect(await dismiss("launch-token")).toBe(204);
    expect(await shown("launch-token")).toBeNull();
    const collected = (await collect(id, cookie)) as { url: string };
    expect(new URL(collected.url).searchParams.get("error")).toBe("access_denied");
  });

  it("lets nothing but the desktop window see or decide a request", async () => {
    const { id, cookie } = await begin();
    for (const token of [undefined, "wrong"]) expect(await shown(token)).toBe(404);
    const allow = { request: id, allow: true, grantMode: "all", profileIds: [] };
    const refused = { ok: false, error: "Approve this in the Casefile Jobs window." };
    // A signed-in browser, one with a made-up window cookie, one from an earlier launch, and no session.
    expect(await answerPendingApproval(allow)).toEqual(refused);
    jar.set("casefile_window", "made-up");
    expect(await answerPendingApproval(allow)).toEqual(refused);
    await markDesktopWindow();
    env.DOSSIER_DESKTOP_TOKEN = "next-launch";
    expect(await answerPendingApproval(allow)).toEqual(refused);
    env.DOSSIER_DESKTOP_TOKEN = "launch-token";
    signedIn.value = false;
    expect((await answerPendingApproval(allow)).ok).toBe(false);
    expect(await collect(id, cookie)).toEqual({ status: "waiting" });
  });

  it("shows what's asking only to the desktop window", async () => {
    const { id } = await begin();
    const view = async () => renderToStaticMarkup(await ApprovePage({ searchParams: Promise.resolve({ request: id }) }));
    await expect(view()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    await markDesktopWindow();
    const page = await view();
    expect(page).toContain("Claude Code");
    expect(page).toContain("127.0.0.1:5000");
    expect(page).toContain("Press Deny");
  });

  it.each<[string, Record<string, string>]>([
    ["client", { client_id: "made-up" }],
    ["redirect", { redirect_uri: "https://evil.example/cb" }],
    ["response type", { response_type: "token" }],
    ["PKCE method", { code_challenge_method: "plain" }],
    ["PKCE challenge", { code_challenge: "short" }],
    ["scope", { scope: "everything" }],
  ])("never queues a request with a bad %s", async (_name, change) => {
    const response = await open(query(change));
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("location")).toMatch(/^\/oauth\/waiting\?client_id=/);
    expect(await shown("launch-token")).toBeNull();
  });

  it("is not there for another host name, a subresource, or a server the desktop app didn't start", async () => {
    expect((await open(query(), { host: "rebound.example:47318" })).status).toBe(404);
    for (const destination of ["image", "iframe", "empty"]) expect((await open(query(), { "sec-fetch-dest": destination })).status).toBe(404);
    const { id, cookie } = await begin();
    expect(await collect(id, cookie, "rebound.example")).toBe(404);
    env.DOSSIER_DESKTOP_TOKEN = undefined;
    expect((await open()).status).toBe(404);
    expect(await collect(id, cookie)).toBe(404);
    expect(await shown("launch-token")).toBe(404);
  });

  it("says so in the browser when too many requests are waiting", async () => {
    for (let i = 0; i < 5; i++) await begin();
    const response = await open();
    expect(response.headers.get("location")).toBe("/oauth/waiting?busy=1");
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});
