import { beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ DOSSIER_DESKTOP_TOKEN: undefined as string | undefined }));
vi.mock("@/lib/env", () => ({ env: config }));
const settings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/lib/settings-data", () => ({ loadSettings: async () => settings.value }));
vi.mock("@/lib/version", () => ({ appVersion: "1.16.3" }));

const { GET } = await import("./route");

const ask = (token?: string) =>
  GET(new Request("http://127.0.0.1:47318/api/desktop/update", { headers: token ? { "x-dossier-desktop-token": token } : {} }));

beforeEach(() => {
  config.DOSSIER_DESKTOP_TOKEN = "launch-token";
  settings.value = {
    latestVersion: "1.17.0",
    latestVersionUrl: "https://github.com/AlienBTw/casefile-jobs/releases/tag/v1.17.0",
    latestVersionNotes: null,
    updateChannel: "stable",
    updateCheck: true,
  };
});

describe("the desktop app asking about updates", () => {
  it("tells the app about the newer release the daily check found", async () => {
    const response = await ask("launch-token");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      version: "1.17.0",
      url: "https://github.com/AlienBTw/casefile-jobs/releases/tag/v1.17.0",
      beta: false,
      check: true,
    });
  });

  it("says there's nothing when the install is up to date", async () => {
    settings.value = { ...settings.value, latestVersion: "1.16.3" };
    expect(await (await ask("launch-token")).json()).toMatchObject({ version: null, url: null });
  });

  it("reports the beta channel", async () => {
    settings.value = { ...settings.value, updateChannel: "beta" };
    expect(await (await ask("launch-token")).json()).toMatchObject({ beta: true });
  });

  it("doesn't exist without this launch's token, or on a server the app didn't start", async () => {
    expect((await ask()).status).toBe(404);
    expect((await ask("another-token")).status).toBe(404);
    config.DOSSIER_DESKTOP_TOKEN = undefined;
    expect((await ask("launch-token")).status).toBe(404);
  });
});
