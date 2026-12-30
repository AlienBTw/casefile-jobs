import { redirectBack } from "@/app/oauth/authorize/answer";
import { checkAuthorizeRequest } from "@/app/oauth/authorize/request";
import { DESKTOP_TOKEN_HEADER, isDesktopToken } from "@/lib/desktop";
import { answerApproval, approvalToShow, pendingApproval } from "@/lib/desktop-approval";

// For the desktop app, with its launch token in a header. Anywhere else, and
// without the token, this address doesn't exist.
const fromApp = (request: Request) => isDesktopToken(request.headers.get(DESKTOP_TOKEN_HEADER));

/** Which approval request the window should show. */
export async function GET(request: Request) {
  if (!fromApp(request)) return new Response(null, { status: 404 });
  return Response.json({ request: approvalToShow() }, { headers: { "cache-control": "no-store" } });
}

/** The window closed a request's screen without an answer: ends it as Deny would. It can never allow one. */
export async function DELETE(request: Request) {
  if (!fromApp(request)) return new Response(null, { status: 404 });
  const id = new URL(request.url).searchParams.get("request") ?? "";
  const params = pendingApproval(id);
  if (params) {
    const checked = await checkAuthorizeRequest(params);
    answerApproval(id, "error" in checked ? null : await redirectBack(checked, { allow: false }), false);
  }
  return new Response(null, { status: 204 });
}
