import "server-only";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// An MCP app's approval while Casefile Jobs runs in the desktop app: the system
// browser opens the app's sign-in request, but has no session and gets none.
// The request waits here; the desktop window shows it and answers it, and the
// browser that started it collects where to go next, once, with a secret only
// it holds. The server the desktop app starts is a single process, so memory is
// enough: after a restart the browser is told to start again.

/** How long a request waits for an answer. */
export const APPROVAL_LIFETIME_MS = 5 * 60_000;
/**
 * A request whose browser hasn't asked for this long is dropped: its tab is
 * closed. The page asks every second, but a background tab's timers may run only
 * once a minute.
 */
export const ABANDONED_MS = 2 * 60_000;
/** After an Allow, how long before the next request shows, so a second click can't land on it. */
export const ALLOW_PAUSE_MS = 3_000;
/** How long the browser has to collect an answer. */
const RESULT_LIFETIME_MS = 60_000;
/** Unanswered requests at once. A new one is refused, so it can't push out one that's waiting. */
export const MAX_WAITING = 5;
/** After a request is denied or runs out, how long before the next one may show. */
export const QUIET_MS = 30_000;
/** This many denied or unanswered requests within the window, and no more show until they age out. */
export const MAX_REFUSALS = 3;
export const REFUSAL_WINDOW_MS = 5 * 60_000;

type Entry = {
  params: Record<string, string>;
  secret: Buffer;
  expires: number;
  /** When the browser last asked. */
  seen: number;
  /** Set once answered. A null url: dropped without sending the browser anywhere. */
  result?: { url: string | null };
};

type State = { entries: Map<string, Entry>; shown: string | null; quietUntil: number; refusals: number[] };

// On globalThis: route handlers, pages and actions are bundled apart.
const globalForApprovals = globalThis as unknown as { desktopApprovals?: State };
const state: State = (globalForApprovals.desktopApprovals ??={ entries: new Map(), shown: null, quietUntil: 0, refusals: [] });

const digest = (value: string) => createHash("sha256").update(value).digest();

/** The request on screen closed without being allowed. */
function refused(now: number) {
  state.shown = null;
  state.quietUntil = now + QUIET_MS;
  state.refusals.push(now);
}

function sweep(now: number) {
  for (const [id, entry] of state.entries) {
    if (entry.expires <= now || (!entry.result && entry.seen + ABANDONED_MS <= now)) state.entries.delete(id);
  }
  if (state.shown && !state.entries.has(state.shown)) refused(now);
  state.refusals = state.refusals.filter((at) => at > now - REFUSAL_WINDOW_MS);
}

/** Queues a checked request; null when too many are waiting. The secret is for the browser that asked. */
export function queueApproval(params: Record<string, string>, now = Date.now()): { id: string; secret: string } | null {
  sweep(now);
  if ([...state.entries.values()].filter((entry) => !entry.result).length >= MAX_WAITING) return null;
  const id = randomBytes(16).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  state.entries.set(id, { params, secret: digest(secret), expires: now + APPROVAL_LIFETIME_MS, seen: now });
  return { id, secret };
}

/** The request still waiting for an answer under `id`. */
export function pendingApproval(id: string, now = Date.now()): Record<string, string> | null {
  sweep(now);
  const entry = state.entries.get(id);
  return entry && !entry.result ? entry.params : null;
}

/**
 * The request the window should be showing: the one it shows until that's
 * answered or runs out, so a later one never replaces it, else the oldest
 * waiting one unless it's too soon after refusals.
 */
export function approvalToShow(now = Date.now()): string | null {
  sweep(now);
  if (state.shown) return state.shown;
  if (now < state.quietUntil || state.refusals.length >= MAX_REFUSALS) return null;
  state.shown = [...state.entries].find(([, entry]) => !entry.result)?.[0] ?? null;
  return state.shown;
}

/** Records the window's answer; false when the request is gone or already answered. */
export function answerApproval(id: string, url: string | null, allowed: boolean, now = Date.now()): boolean {
  sweep(now);
  const entry = state.entries.get(id);
  if (!entry || entry.result) return false;
  entry.result = { url };
  entry.expires = now + RESULT_LIFETIME_MS;
  if (state.shown === id) {
    if (allowed) {
      state.shown = null;
      state.quietUntil = now + ALLOW_PAUSE_MS;
    } else refused(now);
  }
  return true;
}

/** "paused": still waiting, but the window shows nothing more until refusals age out. */
export type Collected = { status: "waiting" } | { status: "paused" } | { status: "done"; url: string } | { status: "gone" };

/** What the browser that started a request gets; an answer is handed out once. */
export function collectApproval(id: string, secret: string | undefined, now = Date.now()): Collected {
  sweep(now);
  const entry = state.entries.get(id);
  if (!entry || !secret || !timingSafeEqual(digest(secret), entry.secret)) return { status: "gone" };
  if (!entry.result) {
    entry.seen = now;
    return { status: state.shown !== id && state.refusals.length >= MAX_REFUSALS ? "paused" : "waiting" };
  }
  state.entries.delete(id);
  return entry.result.url ? { status: "done", url: entry.result.url } : { status: "gone" };
}

/** Forgets everything (tests). */
export function resetApprovals(): void {
  state.entries.clear();
  state.shown = null;
  state.quietUntil = 0;
  state.refusals = [];
}
