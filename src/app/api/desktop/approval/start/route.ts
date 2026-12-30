import { checkAuthorizeRequest } from "@/app/oauth/authorize/request";
import { isDesktopApp } from "@/lib/desktop";
import { APPROVAL_LIFETIME_MS, queueApproval } from "@/lib/desktop-approval";
import { isLoopbackHost } from "@/lib/desktop-window";

const PARAMS = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "resource", "scope"];
const MAX_QUERY = 10_000;

const go = (location: string, cookie?: string) =>
  new Response(null, { status: 303, headers: { location, "cache-control": "no-store", ...(cookie ? { "set-cookie": cookie } : {}) } });

/**
 * Where the proxy sends a signed-out browser that opens an MCP app's sign-in
 * request, on a server the desktop app started. A request that passes the
 * authorize checks waits for the desktop window, and this browser gets the
 * secret that collects the answer. It gets no session.
 */
export async function GET(request: Request) {
  if (!isDesktopApp() || !isLoopbackHost(request)) return new Response(null, { status: 404 });
  // Only a page the browser opens, not some website's image, frame or script.
  const destination = request.headers.get("sec-fetch-dest");
  if (destination && destination !== "document") return new Response(null, { status: 404 });
  const { search, searchParams } = new URL(request.url);
  if (search.length > MAX_QUERY) return new Response(null, { status: 414 });
  const params: Record<string, string> = {};
  for (const name of PARAMS) {
    const value = searchParams.get(name);
    if (value !== null) params[name] = value;
  }
  // What's wrong with a request is shown in the browser; the window never sees it.
  if ("error" in (await checkAuthorizeRequest(params))) return go(`/oauth/waiting${search}`);
  const queued = queueApproval(params);
  if (!queued) return go("/oauth/waiting?busy=1");
  return go(
    `/oauth/waiting?request=${queued.id}`,
    `casefile_approval_${queued.id}=${queued.secret}; Path=/api/desktop/approval/result; HttpOnly; SameSite=Strict; Max-Age=${APPROVAL_LIFETIME_MS / 1000 + 60}`,
  );
}
