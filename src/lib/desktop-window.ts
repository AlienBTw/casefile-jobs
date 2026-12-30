import "server-only";

import { createHmac } from "node:crypto";

import { cookies } from "next/headers";

import { isDesktopToken } from "@/lib/desktop";
import { env } from "@/lib/env";

// Telling the desktop app's own window from a browser that's signed in: only
// the app has the launch token, so only its window gets this cookie
// (/api/desktop/sign-in). The user agent the window adds proves nothing.

export const DESKTOP_WINDOW_COOKIE = "casefile_window";

const marker = (token: string) => createHmac("sha256", token).update("desktop-window").digest("base64url");

/** Marks the window that just signed in with the launch token. */
export async function markDesktopWindow(): Promise<void> {
  const token = env.DOSSIER_DESKTOP_TOKEN;
  if (!token) return;
  // Only the approval page reads it: cookies on this computer are shared by every port.
  (await cookies()).set(DESKTOP_WINDOW_COOKIE, marker(token), { httpOnly: true, sameSite: "strict", path: "/oauth/approve" });
}

/** Whether this request comes from the desktop app's window of this launch. */
export async function isDesktopWindow(): Promise<boolean> {
  const token = env.DOSSIER_DESKTOP_TOKEN;
  if (!token) return false;
  return isDesktopToken((await cookies()).get(DESKTOP_WINDOW_COOKIE)?.value ?? null, marker(token));
}

/**
 * Whether the request was addressed to this computer by a loopback name. A
 * website can point its own name at 127.0.0.1 (DNS rebinding) and read the
 * answers as its own.
 */
export function isLoopbackHost(request: Request): boolean {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(request.headers.get("host") ?? "");
}
