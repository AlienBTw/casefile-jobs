import type { NextRequest } from "next/server";

import { isDesktopApp } from "@/lib/desktop";
import { collectApproval } from "@/lib/desktop-approval";
import { isLoopbackHost } from "@/lib/desktop-window";

/**
 * The waiting page asking whether the window has answered (start/route.ts).
 * Only the browser holding the request's secret, in an HttpOnly cookie, gets
 * the answer, and once.
 */
export async function POST(request: NextRequest) {
  if (!isDesktopApp() || !isLoopbackHost(request)) return new Response(null, { status: 404 });
  const id = request.nextUrl.searchParams.get("request") ?? "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return new Response(null, { status: 404 });
  const collected = collectApproval(id, request.cookies.get(`casefile_approval_${id}`)?.value);
  return Response.json(collected, { headers: { "cache-control": "no-store" } });
}
