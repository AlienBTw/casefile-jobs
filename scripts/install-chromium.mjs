import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const skip = process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD?.trim().toLowerCase();
if (skip === "1" || skip === "true") {
  process.exit(0);
}

const cli = path.join(process.cwd(), "node_modules", "playwright-core", "cli.js");
if (!existsSync(cli)) {
  process.exit(0);
}

// Only the headless shell is needed for PDF rendering (and E2E tests), saving ~450 MB over full Chromium.
const result = spawnSync(process.execPath, [cli, "install", "--only-shell", "chromium"], { stdio: "inherit" });
if (result.error) {
  console.error(`Failed to run Playwright browser installer: ${result.error.message}`);
  console.error("Retry with: node node_modules/playwright-core/cli.js install --only-shell chromium (or set PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 to skip).");
  process.exit(1);
}
if (result.status !== 0) {
  console.error("Failed to install Playwright's headless Chromium for PDF export.");
  console.error("Retry with: node node_modules/playwright-core/cli.js install --only-shell chromium (or set PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 to skip).");
  process.exit(result.status ?? 1);
}
