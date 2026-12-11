import { app, dialog, shell, type BrowserWindow } from "electron";
import { autoUpdater } from "electron-updater";

import type { RunningServer } from "./local-server";

// Updates for the app on this computer. The server asks GitHub once a day (the
// update check in Casefile Jobs itself); this only asks the server what it found,
// which costs nothing, and goes to GitHub for the download once there is one.
// Nothing is downloaded or installed without a click: the app holds a person's
// job search.

const DESKTOP_TOKEN_HEADER = "x-dossier-desktop-token";
const FIRST_LOOK_MS = 30_000;
const LOOK_EVERY_MS = 30 * 60_000;

type Answer = { version: string | null; url: string | null; beta: boolean; check: boolean };

/** The release page, when there's no way to update from inside the app. */
const FALLBACK = "https://github.com/AlienBTw/casefile-jobs/releases/latest";

/** Windows' installer and the AppImage can update themselves; a .deb, or a build from source, can't. */
function canUpdateInPlace(platform: NodeJS.Platform = process.platform, appImage = process.env.APPIMAGE, packaged = app.isPackaged): boolean {
  return packaged && (platform === "win32" || (platform === "linux" && Boolean(appImage)));
}

/** Whether a version is newer than the running one (1.10.0 over 1.9.2; 1.17.0 over 1.17.0-beta.1). */
function isNewerVersion(candidate: string, current: string): boolean {
  const parse = (version: string) => {
    const [core, ...rest] = version.replace(/^v/i, "").split("-");
    return { numbers: core.split(".").map((part) => Number(part) || 0), pre: rest.length ? rest.join("-") : null };
  };
  const [a, b] = [parse(candidate), parse(current)];
  for (let index = 0; index < Math.max(a.numbers.length, b.numbers.length); index++) {
    const difference = (a.numbers[index] ?? 0) - (b.numbers[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  if (a.pre === b.pre) return false;
  if (a.pre === null) return true;
  if (b.pre === null) return false;
  return a.pre.localeCompare(b.pre, "en", { numeric: true }) > 0;
}

export type UpdaterOptions = {
  server: () => RunningServer | null;
  window: () => BrowserWindow | null;
  log: (message: string) => void;
};

/** Starts asking the local server about updates; returns a way to stop. Does nothing in a build from source. */
export function startUpdater({ server, window, log }: UpdaterOptions): () => void {
  if (!app.isPackaged) return () => {};

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.logger = { info: log, warn: log, error: log, debug: () => {} };

  let offered: string | null = null;
  let busy = false;

  const ask = async (options: Electron.MessageBoxOptions) => {
    const parent = window();
    return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
  };

  async function offer(answer: Answer & { version: string }) {
    const current = app.getVersion();
    if (!canUpdateInPlace()) {
      const { response } = await ask({
        type: "info",
        title: "Casefile Jobs update",
        message: `Casefile Jobs ${answer.version} is out`,
        detail: `You have ${current}. Download the new one and install it over this one: your data stays as it is.`,
        buttons: ["Open the download page", "Later"],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) void shell.openExternal(answer.url ?? FALLBACK);
      return;
    }

    autoUpdater.allowPrerelease = answer.beta;
    const found = await autoUpdater.checkForUpdates();
    if (!found?.updateInfo || !isNewerVersion(found.updateInfo.version, current)) return;
    const { response } = await ask({
      type: "info",
      title: "Casefile Jobs update",
      message: `Casefile Jobs ${found.updateInfo.version} is out`,
      detail: `You have ${current}. It downloads now and installs when you restart; your data stays as it is.`,
      buttons: ["Download and restart", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return;
    await autoUpdater.downloadUpdate();
    const ready = await ask({
      type: "info",
      title: "Casefile Jobs update",
      message: `Casefile Jobs ${found.updateInfo.version} is ready`,
      detail: "Restart to finish. If you'd rather wait, it installs the next time you quit.",
      buttons: ["Restart now", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (ready.response === 0) autoUpdater.quitAndInstall();
  }

  async function look() {
    const running = server();
    if (!running || busy) return;
    busy = true;
    try {
      const response = await fetch(`${running.origin}/api/desktop/update`, { headers: { [DESKTOP_TOKEN_HEADER]: running.token }, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) return;
      const answer = (await response.json()) as Answer;
      if (!answer.version || !isNewerVersion(answer.version, app.getVersion()) || offered === answer.version) return;
      offered = answer.version;
      await offer({ ...answer, version: answer.version });
    } catch (error) {
      log(`update: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      busy = false;
    }
  }

  const first = setTimeout(() => void look(), FIRST_LOOK_MS);
  const every = setInterval(() => void look(), LOOK_EVERY_MS);
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
