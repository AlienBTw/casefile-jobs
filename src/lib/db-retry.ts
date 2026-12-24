import { createHash } from "node:crypto";

// Saving what an AI call returned: the call is paid for by then, so a database
// that's busy or restarting for a moment must not cost it. Only for writes that
// are safe to run twice (an update, an upsert, or one transaction), as the
// first try may have landed before the error came back.

/** How long to wait before each further try, in milliseconds. */
export const DB_RETRY_DELAYS = [200, 1_000, 3_000];

export async function withDbRetry<T>(write: () => Promise<T>, delays: readonly number[] = DB_RETRY_DELAYS): Promise<T> {
  for (const delay of delays) {
    try {
      return await write();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  // The last try, whose error is the caller's.
  return write();
}

// When every try fails, the answer is kept in memory, so doing the same work
// again saves it instead of asking the AI again. In memory, not the database:
// that's what just failed. A restart loses it. On globalThis, so the dev
// server's hot reloads keep it.
const globalForAnswers = globalThis as unknown as { unsavedAiAnswers?: Map<string, unknown> };
const kept = (globalForAnswers.unsavedAiAnswers ??= new Map());

/** A key from everything the AI was asked with, so changed input is asked afresh. */
export const answerKey = (kind: string, ...asked: unknown[]): string => `${kind}:${createHash("sha256").update(JSON.stringify(asked)).digest("hex")}`;

/** The answer still waiting to be saved under `key`, if any. */
export const unsavedAnswer = <T>(key: string): T | undefined => kept.get(key) as T | undefined;

/** The answer kept under `key`, else a new one from `ask`, kept until `forgetAnswer`. */
export async function keptAnswer<T>(key: string, ask: () => Promise<T>): Promise<T> {
  if (kept.has(key)) return kept.get(key) as T;
  const answer = await ask();
  kept.set(key, answer);
  return answer;
}

/** Call once the answer is saved. */
export function forgetAnswer(key: string): void {
  kept.delete(key);
}

/** For tests. */
export function forgetAllAnswers(): void {
  kept.clear();
}
