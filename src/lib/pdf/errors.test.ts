import { describe, expect, it } from "vitest";

import { PdfBrowserError, toPdfBrowserError } from "./errors";

describe("toPdfBrowserError", () => {
  it("turns Playwright's missing-browser error into a clear message with next step", () => {
    const raw = new Error("browserType.launch: Executable doesn't exist at /ms-playwright/chromium_headless_shell-1255/chrome-headless-shell\nLooks like Playwright was just installed or updated.");
    const converted = toPdfBrowserError(raw);
    expect(converted).toBeInstanceOf(PdfBrowserError);
    expect(converted?.kind).toBe("missing-browser");
    expect(converted?.message).toContain("corepack yarn install");
    expect(converted?.message).toContain("install --only-shell chromium");
  });

  it("turns missing Linux shared libraries into a clear --with-deps instruction", () => {
    const raw = new Error("Host system is missing dependencies to run browsers.\nMissing libraries: libnss3.so");
    const converted = toPdfBrowserError(raw);
    expect(converted).toBeInstanceOf(PdfBrowserError);
    expect(converted?.kind).toBe("missing-deps");
    expect(converted?.message).toContain("install --with-deps --only-shell chromium");
  });

  it("recognizes custom executable failures when PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH is set", () => {
    const raw = new Error("browserType.launch: Failed to launch: spawn /bad/chrome ENOENT");
    const converted = toPdfBrowserError(raw, true);
    expect(converted).toBeInstanceOf(PdfBrowserError);
    expect(converted?.kind).toBe("missing-executable");
    expect(converted?.message).toContain("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH");
  });

  it("returns null for unrelated errors", () => {
    expect(toPdfBrowserError(new Error("Chromium crashed"))).toBeNull();
  });
});
