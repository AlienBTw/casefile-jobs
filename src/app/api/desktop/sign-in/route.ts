import { startSession } from "@/lib/auth/session";
import { DESKTOP_TOKEN_HEADER, isDesktopToken } from "@/lib/desktop";
import { markDesktopWindow } from "@/lib/desktop-window";

/**
 * How the desktop app signs itself in, on a server it started: with the token
 * it made for this launch, in a header, so it's never in a URL or a log. Anywhere
 * else this address doesn't exist. With `approval`, it goes on to that request's
 * consent screen, which only the app's window may answer.
 */
export async function GET(request: Request) {
  if (!isDesktopToken(request.headers.get(DESKTOP_TOKEN_HEADER))) return new Response(null, { status: 404 });
  await startSession({ persistent: true });
  const approval = new URL(request.url).searchParams.get("approval");
  if (!approval || !/^[A-Za-z0-9_-]{1,64}$/.test(approval)) return new Response(null, { status: 303, headers: { location: "/" } });
  await markDesktopWindow();
  return new Response(null, { status: 303, headers: { location: `/oauth/approve?request=${approval}` } });
}
