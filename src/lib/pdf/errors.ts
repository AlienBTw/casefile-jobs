export type PdfBrowserErrorKind = "missing-browser" | "missing-deps" | "missing-executable";

const MISSING_BROWSER_MESSAGE =
  "PDF export needs headless Chromium, which isn't installed on this server yet. Run corepack yarn install (or node node_modules/playwright-core/cli.js install --only-shell chromium) and try again.";

const MISSING_DEPS_MESSAGE =
  "Headless Chromium couldn't start because system libraries are missing. Run node node_modules/playwright-core/cli.js install --with-deps --only-shell chromium on the server and try again.";

const MISSING_EXECUTABLE_MESSAGE =
  "PDF export couldn't start the browser at PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH. Check that the file exists and is executable, or unset it to use Playwright's Chromium.";

/**
 * Raised when server-side PDF rendering cannot launch headless Chromium.
 * The message is written for people, with a concrete next step.
 */
export class PdfBrowserError extends Error {
  override name = "PdfBrowserError";

  constructor(
    readonly kind: PdfBrowserErrorKind,
    message: string,
    /** Short diagnostic detail for server logs (never user data). */
    readonly detail?: string,
  ) {
    super(message);
  }

  static missingBrowser(detail?: string): PdfBrowserError {
    return new PdfBrowserError("missing-browser", MISSING_BROWSER_MESSAGE, detail);
  }

  static missingDeps(detail?: string): PdfBrowserError {
    return new PdfBrowserError("missing-deps", MISSING_DEPS_MESSAGE, detail);
  }

  static missingExecutable(detail?: string): PdfBrowserError {
    return new PdfBrowserError("missing-executable", MISSING_EXECUTABLE_MESSAGE, detail);
  }
}

const MISSING_BROWSER_PATTERNS = [
  /Executable doesn't exist/i,
  /Looks like Playwright was just installed or updated/i,
  /Please run the following command to download new browser/i,
];

const MISSING_DEPS_PATTERNS = [
  /Host system is missing dependencies/i,
  /error while loading shared libraries/i,
  /cannot open shared object file/i,
  /install-deps/i,
];

/** Converts Playwright's missing-browser or missing-deps launch error into a PdfBrowserError. */
export function toPdfBrowserError(error: unknown, customExecutable = false): PdfBrowserError | null {
  if (error instanceof PdfBrowserError) return error;
  const message = error instanceof Error ? error.message : String(error ?? "");
  const firstLine = message.split("\n", 1)[0];
  if (customExecutable && /ENOENT|Executable doesn't exist|Failed to launch/i.test(message)) {
    return PdfBrowserError.missingExecutable(firstLine);
  }
  if (MISSING_DEPS_PATTERNS.some((pattern) => pattern.test(message))) {
    return PdfBrowserError.missingDeps(firstLine);
  }
  if (MISSING_BROWSER_PATTERNS.some((pattern) => pattern.test(message))) {
    return PdfBrowserError.missingBrowser(firstLine);
  }
  return null;
}
