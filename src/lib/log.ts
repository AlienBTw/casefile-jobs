import "server-only";

import { describeDatabaseError } from "@/lib/database-error";

/**
 * Logs an unexpected server error without the data it was handling.
 *
 * Only the first line of the message is kept: some libraries put the call's
 * arguments on the following lines. A database error's message is not used at
 * all, only a description made without its data (src/lib/database-error.ts).
 */
export function logServerError(where: string, error: unknown): void {
  if (!(error instanceof Error)) {
    console.error(`[${where}] Unexpected error (${typeof error} thrown)`);
    return;
  }
  // Prisma's initialization errors call their code `errorCode`.
  const { code: ownCode, errorCode } = error as Error & { code?: unknown; errorCode?: unknown };
  const found = ownCode ?? errorCode;
  const code = typeof found === "string" ? ` (${found})` : "";
  const database = describeDatabaseError(error);
  const message = database ?? error.message.split("\n", 1)[0];
  // The stack starts with the whole message, so the frames are looked for after
  // it: a line of the message can look like one. Where a database error's stack
  // doesn't hold its message, there is no telling them apart.
  const stack = error.stack ?? "";
  const start = stack.indexOf(error.message);
  const trace = start >= 0 ? stack.slice(start + error.message.length) : database === null ? stack : "";
  const frames = trace
    .split("\n")
    .filter((line) => line.trimStart().startsWith("at "))
    .join("\n");
  console.error(
    `[${where}] ${error.name}${code}: ${message}${frames ? `\n${frames}` : ""}`,
  );
}

/** Logs something worth knowing that isn't an error, such as an AI answer that didn't fit. `message` must hold no user data. */
export function logServerWarning(where: string, message: string): void {
  console.warn(`[${where}] ${message}`);
}
