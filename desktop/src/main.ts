import { existsSync, mkdirSync } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, session, shell, WebContentsView, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from "electron";

import { checkServer, parseAddress } from "./address";
import { barColors, fallbackColors, READ_PAGE_COLORS, type BarColors } from "./bar-colors";
import { localBundle, LocalServerError, startLocalServer, type LocalProblem, type RunningServer } from "./local-server";
import { loadLocalSecrets } from "./local-secrets";
import { addPerson, FIRST, loadPeople, personFolder, personPartition, removePerson, renamePerson, savePeople, type People, type Person } from "./people";
import { readPreferences, writePreferences, type Preferences } from "./preferences";
import { startPrintService, type PrintService } from "./print-service";
import { startUpdater } from "./updater";
import { googleConnectPath, mayOpenExternally, navigationFor, permissionAllowed, redirectAllowed } from "./window-rules";

// The desktop app: one window with the app's own top bar, and below it either
// its start screen or Casefile Jobs, from the user's server or from a server the app
// starts on this computer. Casefile Jobs is the same either way, as a web page in a view.

const RELEASES_URL = "https://github.com/AlienBTw/casefile-jobs/releases/latest";
const REPOSITORY_URL = "https://github.com/AlienBTw/casefile-jobs";
const SERVER_SESSION = "persist:dossier";
/** Added to the user agent, so a sign-in from this window keeps its session across launches (#359; isDesktopClient in src/lib/desktop-client.ts). */
const DESKTOP_CLIENT = "DossierDesktop";
const DESKTOP_TOKEN_HEADER = "x-dossier-desktop-token";
/** Where the server and Node that come with the app are. */
const RESOURCES = app.isPackaged ? process.resourcesPath : path.join(__dirname, "..", "build-server");
/** The cookie the sidebar's light/dark switch sets on the server's page. */
const THEME_COOKIE = "dossier_theme";
const ICON = path.join(__dirname, "icon.png");
const BAR_PAGE = path.join(__dirname, "bar", "index.html");
const START_PAGE = path.join(__dirname, "start", "index.html");
/** The same as the height in bar/bar.css. */
const BAR_HEIGHT = 32;

/** Errors Chromium reports for a certificate it won't accept. */
const isCertificateError = (code: number) => code <= -200 && code > -300;
/** Reported when a navigation is replaced or becomes a download: nothing went wrong. */
const ABORTED = -3;

type StartScreen =
  | { screen: "choose" }
  | { screen: "server"; address: string }
  | { screen: "unreachable"; address: string; certificate: boolean }
  | { screen: "starting" }
  | { screen: "who" }
  | ({ screen: "local-problem" } & LocalProblem);

/** The small screen for a name: a new person's, or `id`'s new one. */
type NameScreen = { screen: "name"; id: string | null; name: string; first: string | null };

/** The server on this computer, and whose data it has open. */
type LocalRunning = RunningServer & { person: string };

let window: BrowserWindow | null = null;
/** What the window shows below the bar. */
let content: WebContentsView | null = null;
let startScreen: StartScreen = { screen: "choose" };
let preferences: Preferences = { mode: null, serverOrigin: null };
/** The server on this computer, while it's running. */
let local: LocalRunning | null = null;
let people: People = { people: [{ id: FIRST, name: "Me" }], last: FIRST };
/** Who is using the app on this computer; null until someone is picked. */
let openId: string | null = null;
/** The name screen, laid over what was there, so cancelling leaves that as it was. */
let form: { view: WebContentsView; state: NameScreen } | null = null;
// Servers start and stop one at a time, in turn, so there are never two.
let turns: Promise<void> = Promise.resolve();
/** Counts the calls to start or stop: only the latest one gets to start a server. */
let latestTurn = 0;
let starting: AbortController | null = null;
/** People being removed, who can't be opened meanwhile. */
const removing = new Set<string>();
let stopUpdater: () => void = () => {};
let printService: PrintService | null = null;
/** The consent screen for an MCP app, laid over the page. `view` is null once dismissed. */
let approval: { id: string; view: WebContentsView | null } | null = null;
let stopApprovals: () => void = () => {};

const preferencesFile = () => path.join(app.getPath("userData"), "desktop.json");

function savePreferences(next: Preferences) {
  preferences = next;
  writePreferences(preferencesFile(), next);
  refresh();
}

const userData = () => app.getPath("userData");
const personNamed = (id: string | null) => people.people.find((person) => person.id === id);

/** The open person's folder; the app's own when nobody is picked. */
const openFolder = () => personFolder(userData(), openId ?? FIRST);

/** Their name for the bar, on this computer only. */
function paintPerson() {
  window?.webContents.send("bar:person", preferences.mode === "local" ? (personNamed(openId)?.name ?? null) : null);
}

/** The menu and the bar, after a change of mode or people. */
function refresh() {
  buildMenu();
  paintPerson();
}

/** Keeps the list. A list that can't be saved is an error to show, not one to carry on with. */
function keepPeople(next: People) {
  savePeople(userData(), next);
  people = next;
}

/** The bar and the window's own buttons, in these colours. */
function paintBar(colors: BarColors) {
  if (!window) return;
  window.webContents.send("bar:colors", colors);
  window.setBackgroundColor(colors.background);
  window.setTitleBarOverlay({ color: colors.background, symbolColor: colors.ink });
}

/** Paints the bar like the page below it. What the page answers is only ever used as colours. */
async function matchBarToPage() {
  const shown = content;
  if (!shown || shown.webContents.isDestroyed()) return;
  const answer: unknown = await shown.webContents.executeJavaScriptInIsolatedWorld(1000, [{ code: READ_PAGE_COLORS }]).catch(() => null);
  if (shown === content) paintBar(barColors(answer, nativeTheme.shouldUseDarkColors));
}

function layoutContent() {
  if (!window) return;
  const { width, height } = window.getContentBounds();
  const bounds = { x: 0, y: BAR_HEIGHT, width, height: Math.max(0, height - BAR_HEIGHT) };
  content?.setBounds(bounds);
  form?.view.setBounds(bounds);
  approval?.view?.setBounds(bounds);
}

/** The view on top, which is the one to have the keyboard. */
const topView = () => approval?.view ?? form?.view ?? content;

/** Takes the consent screen off the window, leaving the page below as it was. */
function hideApproval() {
  const view = approval?.view;
  if (!approval || !view) return;
  approval.view = null;
  if (!window) return;
  window.contentView.removeChildView(view);
  view.webContents.close();
  topView()?.webContents.focus();
}

/**
 * Closes a consent screen that can't or won't be used and ends its request on
 * the server, as Deny would. The id stays until the server stops naming it.
 */
function dismissApproval(server: RunningServer) {
  if (!approval) return;
  const { id } = approval;
  hideApproval();
  void fetch(`${server.origin}/api/desktop/approval/pending?request=${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { [DESKTOP_TOKEN_HEADER]: server.token },
    signal: AbortSignal.timeout(5_000),
  }).catch(() => {
    // The next check asks again.
  });
}

function bringForward() {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  // Windows won't give focus to a program in the background just for asking.
  window.setAlwaysOnTop(true);
  window.setAlwaysOnTop(false);
  app.focus({ steal: true });
  window.focus();
  // Should it stay behind all the same, the taskbar says so until it's focused.
  if (!window.isFocused()) window.flashFrame(true);
}

/**
 * Shows the consent screen for the request the server names, or takes it away
 * once there's none. It's a view over the page, so nothing typed below is lost.
 */
function showApproval(server: LocalRunning, id: string | null) {
  if (id === (approval?.id ?? null)) {
    // Dismissed, yet still named: the server didn't hear.
    if (approval && !approval.view) dismissApproval(server);
    return;
  }
  hideApproval();
  approval = null;
  if (!id || !window) return;
  const view = new WebContentsView({
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, partition: personPartition(server.person) },
  });
  const contents = view.webContents;
  // The consent screen never goes anywhere: the waiting browser does.
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  // Only while this screen is the one up: a closed one has nothing to end.
  const giveUp = () => {
    if (approval?.view === view) dismissApproval(server);
  };
  contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== ABORTED) giveUp();
  });
  // An error status loads a page of its own, which did-fail-load doesn't report.
  contents.on("did-navigate", (_event, _url, status) => {
    if (status >= 400) giveUp();
  });
  // A way out if the screen itself can't be used.
  contents.on("before-input-event", (_event, input) => {
    if (input.type === "keyDown" && input.key === "Escape") giveUp();
  });
  approval = { id, view };
  window.contentView.addChildView(view);
  layoutContent();
  void contents.loadURL(`${server.origin}/api/desktop/sign-in?approval=${encodeURIComponent(id)}`, { extraHeaders: `${DESKTOP_TOKEN_HEADER}: ${server.token}\n` });
  bringForward();
  contents.focus();
}

/** Asks the server on this computer, about once a second, whether an MCP app is waiting to be allowed. */
function watchApprovals(server: LocalRunning): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const check = async () => {
    try {
      const response = await fetch(`${server.origin}/api/desktop/approval/pending`, { headers: { [DESKTOP_TOKEN_HEADER]: server.token }, signal: AbortSignal.timeout(5_000) });
      if (response.ok) {
        const { request } = (await response.json()) as { request: string | null };
        if (!stopped) showApproval(server, request);
      }
    } catch {
      // The server may be busy or stopping; ask again.
    }
    if (!stopped) timer = setTimeout(() => void check(), 1_000);
  };
  void check();
  return () => {
    stopped = true;
    clearTimeout(timer);
    hideApproval();
    approval = null;
  };
}

/** Takes the name screen away. */
function closeForm() {
  const view = form?.view;
  form = null;
  if (!view || !window || view.webContents.isDestroyed()) return;
  window.contentView.removeChildView(view);
  view.webContents.close();
  topView()?.webContents.focus();
}

/** A view of the app's own start page. */
function startView(): WebContentsView {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: "start",
    },
  });
  // The start screen never goes anywhere by itself.
  view.webContents.on("will-navigate", (event) => event.preventDefault());
  view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  return view;
}

/** Asks for a name over what's shown: for a new person, or a new one for `id`. */
function showNameForm(id: string | null) {
  if (!window) return;
  closeForm();
  const view = startView();
  // Said when the second person is added: the first one is still called "Me".
  const first = id === null && people.people.length === 1 ? people.people[0].name : null;
  form = { view, state: { screen: "name", id, name: personNamed(id)?.name ?? "", first } };
  window.contentView.addChildView(view);
  if (approval?.view) window.contentView.addChildView(approval.view);
  layoutContent();
  void view.webContents.loadFile(START_PAGE);
  topView()?.webContents.focus();
}

/** Shows this view below the bar, in place of the one before. */
function showContent(view: WebContentsView) {
  if (!window) return;
  const previous = content;
  content = view;
  window.contentView.addChildView(view);
  // A name being typed, and a consent screen, stay on top of the new page.
  if (form) window.contentView.addChildView(form.view);
  if (approval?.view) window.contentView.addChildView(approval.view);
  layoutContent();
  if (previous) {
    window.contentView.removeChildView(previous);
    previous.webContents.close();
  }
  view.webContents.on("did-finish-load", () => void matchBarToPage());
  view.webContents.on("did-navigate-in-page", () => void matchBarToPage());
  // What the page calls itself is the window's name, as the taskbar shows it.
  view.webContents.on("page-title-updated", (_event, title) => window?.setTitle(title));
  topView()?.webContents.focus();
}

function showStart(screen: StartScreen) {
  startScreen = screen;
  const view = startView();
  showContent(view);
  void view.webContents.loadFile(START_PAGE);
}

/** Shows Casefile Jobs from this address. With `own`, it's the server on this computer, which the app signs in to by itself. */
function showServer(origin: string, own?: LocalRunning) {
  const signInToken = own?.token;
  const partition = own ? personPartition(own.person) : SERVER_SESSION;
  prepareSession(partition);
  const view = new WebContentsView({
    webPreferences: {
      // No preload: the page comes from elsewhere, so it's treated as any web page.
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      partition,
    },
  });
  const contents = view.webContents;

  contents.setWindowOpenHandler(({ url }) => {
    if (mayOpenExternally(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event) => {
    // Google refuses its sign-in inside an app: Connect Google goes to the browser,
    // signed in by the app on this computer, as it is on a server (#327).
    const connect = googleConnectPath(event.url, origin);
    if (connect !== null) {
      event.preventDefault();
      void (signInToken ? openSignedIn(origin, signInToken, connect) : shell.openExternal(event.url));
      return;
    }
    const navigation = navigationFor(event.url, { server: origin, current: contents.getURL() });
    if (navigation === "stay") return;
    event.preventDefault();
    if (navigation === "external") void shell.openExternal(event.url);
  });
  contents.on("will-redirect", (event) => {
    if (!redirectAllowed(event.url)) event.preventDefault();
  });
  contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
    if (!isMainFrame || code === ABORTED || content !== view) return;
    if (signInToken) showStart({ screen: "local-problem", kind: "failed", detail: "The window couldn't reach the server on this computer.", log: logFile() });
    else showStart({ screen: "unreachable", address: origin, certificate: isCertificateError(code) });
  });

  const load = () => (signInToken ? contents.loadURL(`${origin}/api/desktop/sign-in`, { extraHeaders: `${DESKTOP_TOKEN_HEADER}: ${signInToken}\n` }) : contents.loadURL(origin));
  if (signInToken) {
    // A long-open window can outlive its session, and there's no password to ask for.
    let signedInAt = Date.now();
    contents.on("did-navigate", (_event, url) => {
      if (new URL(url).pathname !== "/login" || Date.now() - signedInAt < 60_000) return;
      signedInAt = Date.now();
      void load();
    });
  }

  showContent(view);
  void load();
}

const logFile = () => path.join(openFolder(), "logs", "server.log");

/** What the updater says, kept next to the server's log. */
function logUpdate(message: unknown) {
  const file = path.join(openFolder(), "logs", "updater.log");
  void mkdir(path.dirname(file), { recursive: true }).then(() => appendFile(file, `${new Date().toISOString()} ${String(message)}\n`)).catch(() => {});
}

/**
 * Opens `next` on the server on this computer in the system browser, signed
 * in (#365, #327): the server gives the app a one-time link for its token,
 * which signs the browser in for its session. For Connect Google, and for using
 * Casefile Jobs in a browser.
 */
async function openSignedIn(origin: string, token: string, next: string) {
  try {
    const response = await fetch(`${origin}/api/desktop/browser-link`, {
      method: "POST",
      headers: { [DESKTOP_TOKEN_HEADER]: token, "content-type": "application/json" },
      body: JSON.stringify({ next }),
    });
    if (!response.ok) throw new Error(`The server answered ${response.status}.`);
    const { path: link } = (await response.json()) as { path: string };
    await shell.openExternal(new URL(link, origin).href);
  } catch (error) {
    dialog.showErrorBox("Couldn't open your browser", error instanceof Error ? error.message : String(error));
  }
}

/** Does this after what's already under way. A failure mustn't hold up what comes next. */
function takeTurn(job: () => Promise<void> | undefined) {
  turns = turns.then(job).catch((error: unknown) => console.error(error));
}

/**
 * Stops the approval watcher, any consent screen and the server, and calls off
 * one that's starting. Answers once no server process is left.
 */
function stopLocal(): Promise<void> {
  latestTurn += 1;
  starting?.abort();
  stopApprovals();
  stopApprovals = () => {};
  const stopped = local?.stop();
  local = null;
  takeTurn(() => stopped);
  return turns;
}

/**
 * Shows the open person's Casefile Jobs, starting their server if it isn't the
 * one running; with nobody picked, asks who it is.
 */
function openLocal() {
  const bundle = localBundle(RESOURCES);
  if (!bundle) return showStart({ screen: "choose" });
  const person = openId;
  if (!person) return showStart({ screen: "who" });
  if (local?.person === person) return showServer(local.origin, local);
  showStart({ screen: "starting" });
  void stopLocal();
  const turn = latestTurn;
  takeTurn(async () => {
    // Something else was asked for while the one before was stopping.
    if (turn !== latestTurn) return;
    const abort = (starting = new AbortController());
    try {
      printService ??= await startPrintService();
      const server = await startLocalServer({
        bundle,
        dataDir: personFolder(userData(), person),
        version: app.getVersion(),
        printUrl: printService.url,
        // Everyone at the first person's address, which MCP apps are set up with.
        port: loadLocalSecrets(path.join(userData(), "secrets.json")).port,
        signal: abort.signal,
        isHealthy: async (origin) => (await checkServer(origin, fetchHealth)) === "ok",
      });
      if (turn !== latestTurn) return await server.stop();
      local = { ...server, person };
      printService.useOrigin(local.origin, local.token);
      stopApprovals = watchApprovals(local);
      showServer(local.origin, local);
    } catch (error) {
      if (turn !== latestTurn) return;
      const problem: LocalProblem = error instanceof LocalServerError ? error.problem : { kind: "failed", detail: error instanceof Error ? error.message : "Casefile Jobs couldn't start.", log: logFile() };
      showStart({ screen: "local-problem", ...problem });
    }
  });
}

/** Switches to this person. */
function openPerson(id: string) {
  if (!personNamed(id) || removing.has(id)) return refresh();
  closeForm();
  // Picked again while their page is up: leave it as it is.
  if (id === openId && local?.person === id) return refresh();
  openId = id;
  try {
    keepPeople({ ...people, last: id });
  } catch {
    // Only which one was open last is lost.
  }
  refresh();
  openLocal();
}

/** Takes the name from the name screen. Answers with what's wrong with it, if anything. */
function saveName(name: string): { status: "ok" } | { status: "error"; message: string } {
  if (!form) return { status: "ok" };
  const { id } = form.state;
  try {
    if (id === null) {
      const added = addPerson(people, name);
      mkdirSync(personFolder(userData(), added.person.id), { recursive: true });
      keepPeople(added.list);
      openPerson(added.person.id);
    } else {
      keepPeople(renamePerson(people, id, name));
      refresh();
      closeForm();
      if (startScreen.screen === "who") showStart(startScreen);
    }
    return { status: "ok" };
  } catch (error) {
    return { status: "error", message: error instanceof Error ? error.message : "That couldn't be saved." };
  }
}

/** Removes a person once they've been told what that does; their folder goes to the Recycle Bin. */
async function askToRemove({ id, name }: Person) {
  if (!window || id === FIRST || removing.has(id)) return;
  const bin = process.platform === "win32" ? "Recycle Bin" : "Trash";
  removing.add(id);
  try {
    const { response } = await dialog.showMessageBox(window, {
      type: "warning",
      title: "Remove a person",
      message: `Remove ${name}?`,
      detail: `${name}'s applications, profiles, settings, AI keys and connected apps go to the ${bin}.`,
      buttons: ["Remove", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return;
    closeForm();
    // Their server has to be gone before their folder can be.
    if (openId === id) openPerson(FIRST);
    await turns;
    const folder = personFolder(userData(), id);
    try {
      if (existsSync(folder)) await shell.trashItem(folder);
    } catch (error) {
      dialog.showErrorBox(`${name} wasn't removed`, `Their data couldn't be moved to the ${bin}, so it's still here.\n\n${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    keepPeople(removePerson(people, id));
    // Their cookies and drafts are kept by the window, not in their folder.
    const theirs = session.fromPartition(personPartition(id));
    await Promise.all([theirs.clearStorageData(), theirs.clearCache()]);
  } catch (error) {
    dialog.showErrorBox(`Couldn't finish removing ${name}`, error instanceof Error ? error.message : String(error));
  } finally {
    removing.delete(id);
    refresh();
    if (startScreen.screen === "who" && openId === null) showStart(startScreen);
  }
}

/** The people, and what can be done about them; for the bar's button and the File menu. */
function peopleItems(): MenuItemConstructorOptions[] {
  // A "&" in a menu marks a shortcut key, so a name's is doubled.
  const label = (name: string) => name.replaceAll("&", "&&");
  const others = people.people.filter((person) => person.id !== FIRST);
  const rename = (person: Person) => () => showNameForm(person.id);
  return [
    // With nobody picked there's nothing to check, and a radio group would check one by itself.
    ...people.people.map((person): MenuItemConstructorOptions => ({ label: label(person.name), type: openId ? "radio" : "normal", checked: person.id === openId, click: () => openPerson(person.id) })),
    { type: "separator" },
    { label: "Add a person…", click: () => showNameForm(null) },
    others.length
      ? { label: "Rename", submenu: people.people.map((person) => ({ label: `${label(person.name)}…`, click: rename(person) })) }
      : { label: "Rename…", click: rename(people.people[0]) },
    ...(others.length ? [{ label: "Remove", submenu: others.map((person) => ({ label: `${label(person.name)}…`, click: () => void askToRemove(person) })) }] : []),
  ];
}

const prepared = new Set<string>();

/** Only what's asked for is allowed in a session that shows Casefile Jobs, and the bar follows its light/dark switch. */
function prepareSession(partition: string) {
  if (prepared.has(partition)) return;
  prepared.add(partition);
  const serverSession = session.fromPartition(partition);
  serverSession.setUserAgent(`${serverSession.getUserAgent()} ${DESKTOP_CLIENT}/${app.getVersion()}`);
  serverSession.setPermissionRequestHandler((_contents, permission, callback) => callback(permissionAllowed(permission)));
  serverSession.setPermissionCheckHandler((_contents, permission) => permissionAllowed(permission));
  serverSession.cookies.on("changed", (_event, cookie) => {
    if (cookie.name === THEME_COOKIE) void matchBarToPage();
  });
}

/** The health check, through the session that shows the server, so it trusts what that does. */
const fetchHealth: typeof fetch = (url, init) => session.fromPartition(SERVER_SESSION).fetch(url as string, init);

/** Handles a call only from the app's own start screen. */
function fromStartScreen<A extends unknown[], R>(handler: (...args: A) => R) {
  const page = pathToFileURL(START_PAGE).href;
  return (event: IpcMainInvokeEvent, ...args: A): R => {
    if (!event.senderFrame?.url.startsWith(page)) throw new Error("Not the start screen.");
    return handler(...args);
  };
}

function registerCalls() {
  // The name screen and the screen below it are the same page, told apart by who asks.
  ipcMain.handle("start:state", (event) => {
    const screen = form && event.sender === form.view.webContents ? form.state : startScreen;
    return fromStartScreen(() => ({
      ...screen,
      version: app.getVersion(),
      localAvailable: localBundle(RESOURCES) !== null,
      people: people.people,
      last: people.last,
    }))(event);
  });

  ipcMain.handle(
    "start:local",
    fromStartScreen(() => {
      if (people.people.length === 1) openId = FIRST;
      savePreferences({ ...preferences, mode: "local" });
      openLocal();
    }),
  );

  ipcMain.handle(
    "start:open-person",
    fromStartScreen((id: string) => openPerson(String(id))),
  );
  ipcMain.handle(
    "start:add-person",
    fromStartScreen(() => showNameForm(null)),
  );
  ipcMain.handle(
    "start:save-name",
    fromStartScreen((name: string) => saveName(String(name))),
  );
  ipcMain.handle(
    "start:cancel-name",
    fromStartScreen(() => closeForm()),
  );

  ipcMain.handle(
    "start:releases",
    fromStartScreen(() => void shell.openExternal(RELEASES_URL)),
  );

  ipcMain.handle(
    "start:connect",
    fromStartScreen(async (input: string, confirmedUnencrypted: boolean) => {
      const address = parseAddress(String(input));
      if (!address) return { status: "invalid" };
      const check = await checkServer(address.origin, fetchHealth);
      if (check !== "ok") return { status: check };
      if (!address.encrypted && !confirmedUnencrypted) return { status: "unencrypted" };
      // Back on this computer later, it asks again who it is.
      openId = people.people.length === 1 ? FIRST : null;
      savePreferences({ mode: "server", serverOrigin: address.origin });
      void stopLocal();
      showServer(address.origin);
      return { status: "ok" };
    }),
  );

  // The view only changes once the server answers, so trying again while it's down doesn't flicker.
  ipcMain.handle(
    "start:retry",
    fromStartScreen(async () => {
      if (preferences.mode === "local") {
        openLocal();
        return { status: "ok" };
      }
      const origin = preferences.serverOrigin;
      if (!origin) return { status: "unreachable" };
      const check = await checkServer(origin, fetchHealth);
      if (check === "ok") showServer(origin);
      return { status: check };
    }),
  );

  ipcMain.on("bar:menu", (event, index: number, x: number, y: number) => {
    if (!window || event.sender !== window.webContents) return;
    const menu = Menu.getApplicationMenu()?.items[index]?.submenu;
    // Back to the page first, so Edit's Copy and Paste act on it and not on the bar.
    topView()?.webContents.focus();
    menu?.popup({ window, x, y });
  });

  ipcMain.on("bar:people", (event, x: number, y: number) => {
    if (!window || event.sender !== window.webContents || preferences.mode !== "local") return;
    topView()?.webContents.focus();
    Menu.buildFromTemplate(peopleItems()).popup({ window, x, y });
  });
}

const changeZoom = (by: number) => {
  const contents = content?.webContents;
  if (contents) contents.setZoomLevel(contents.getZoomLevel() + by);
};

function buildMenu() {
  const template: MenuItemConstructorOptions[] = [
    {
      label: "File",
      submenu: [
        {
          label: "Where to keep your data…",
          click: () => {
            closeForm();
            showStart({ screen: "choose" });
          },
        },
        ...(preferences.mode === "server"
          ? [{ label: "Change server…", click: () => showStart({ screen: "server", address: preferences.serverOrigin ?? "" }) }]
          : []),
        ...(preferences.mode === "local" && localBundle(RESOURCES) ? [{ label: "Who's using Casefile Jobs", submenu: peopleItems() }] : []),
        ...(preferences.mode === "local" ? [{ label: "Open the data folder", click: () => void shell.openPath(openFolder()) }] : []),
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      // Not the built-in roles: they'd act on the bar, not on the page below it.
      label: "View",
      submenu: [
        { label: "Reload", accelerator: "CmdOrCtrl+R", click: () => content?.webContents.reload() },
        { label: "Force reload", accelerator: "CmdOrCtrl+Shift+R", click: () => content?.webContents.reloadIgnoringCache() },
        { type: "separator" },
        { label: "Actual size", accelerator: "CmdOrCtrl+0", click: () => content?.webContents.setZoomLevel(0) },
        { label: "Zoom in", accelerator: "CmdOrCtrl+=", click: () => changeZoom(0.5) },
        { label: "Zoom out", accelerator: "CmdOrCtrl+-", click: () => changeZoom(-0.5) },
        { type: "separator" },
        { role: "togglefullscreen" },
        { label: "Developer tools", accelerator: "CmdOrCtrl+Shift+I", click: () => content?.webContents.toggleDevTools() },
      ],
    },
    {
      label: "Help",
      submenu: [
        // For using Casefile Jobs in a browser (#365). MCP apps are allowed in this window.
        ...(preferences.mode === "local"
          ? [{ label: "Sign in my browser", click: () => void (local ? openSignedIn(local.origin, local.token, "/") : undefined) }, { type: "separator" as const }]
          : []),
        { label: "Download the latest version", click: () => void shell.openExternal(RELEASES_URL) },
        { label: "Casefile Jobs on GitHub", click: () => void shell.openExternal(REPOSITORY_URL) },
        { type: "separator" },
        { role: "about" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const colors = fallbackColors(nativeTheme.shouldUseDarkColors);
  const next = new BrowserWindow({
    width: 1280,
    height: 880,
    minWidth: 480,
    minHeight: 480,
    show: false,
    title: "Casefile Jobs",
    icon: ICON,
    backgroundColor: colors.background,
    autoHideMenuBar: true,
    // No title bar or menu row of the system's: the bar is the app's own, in
    // the page's colours, with the system's window buttons drawn over it.
    titleBarStyle: "hidden",
    titleBarOverlay: { color: colors.background, symbolColor: colors.ink, height: BAR_HEIGHT },
    webPreferences: {
      preload: path.join(__dirname, "bar-preload.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window = next;
  next.on("resize", layoutContent);
  next.on("focus", () => {
    next.flashFrame(false);
    topView()?.webContents.focus();
  });
  next.once("ready-to-show", () => next.show());
  next.on("closed", () => {
    if (content && !content.webContents.isDestroyed()) content.webContents.close();
    if (approval?.view && !approval.view.webContents.isDestroyed()) approval.view.webContents.close();
    if (form && !form.view.webContents.isDestroyed()) form.view.webContents.close();
    approval = null;
    form = null;
    content = null;
    window = null;
  });
  // What the bar was told before it had loaded is told again.
  next.webContents.on("did-finish-load", () => {
    paintPerson();
    void matchBarToPage();
  });
  next.webContents.on("will-navigate", (event) => event.preventDefault());
  next.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  void next.loadFile(BAR_PAGE);
}

function start() {
  preferences = readPreferences(preferencesFile());
  app.setAboutPanelOptions({ applicationName: "Casefile Jobs", applicationVersion: app.getVersion(), copyright: "Free software under the AGPL-3.0", website: REPOSITORY_URL, iconPath: ICON });
  try {
    people = loadPeople(userData());
  } catch (error) {
    // Better not to open than to write over a list that couldn't be read.
    dialog.showErrorBox("Casefile Jobs couldn't start", `The list of people couldn't be read.\n\n${error instanceof Error ? error.message : String(error)}`);
    app.quit();
    return;
  }
  // With more than one person, nobody is open until they're picked.
  openId = people.people.length === 1 ? FIRST : null;
  prepareSession(SERVER_SESSION);
  registerCalls();
  buildMenu();
  createWindow();
  nativeTheme.on("updated", () => void matchBarToPage());
  stopUpdater = startUpdater({ server: () => local, window: () => window, log: logUpdate });
  if (preferences.mode === "server" && preferences.serverOrigin) showServer(preferences.serverOrigin);
  else if (preferences.mode === "local" && localBundle(RESOURCES)) openLocal();
  else showStart({ screen: "choose" });
}

app.setName("Casefile Jobs");
// %LOCALAPPDATA%, not Roaming: a database doesn't belong in a folder that follows a person between computers.
if (process.platform === "win32" && process.env.LOCALAPPDATA) app.setPath("userData", path.join(process.env.LOCALAPPDATA, "Casefile Jobs"));

// One app at a time: a second launch brings the running one forward.
if (app.requestSingleInstanceLock()) {
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  // Closing the window quits, on every system (decided 5 November 2026).
  app.on("window-all-closed", () => app.quit());
  // Quitting waits for the server to go, even one still starting, so none is left behind.
  let stoppedForQuit = false;
  app.on("will-quit", (event) => {
    if (stoppedForQuit) return;
    event.preventDefault();
    stopUpdater();
    const finish = () => {
      if (stoppedForQuit) return;
      stoppedForQuit = true;
      printService?.close();
      app.quit();
    };
    // Should a setup step hang, the app still quits.
    setTimeout(finish, 30_000);
    void stopLocal().then(finish, finish);
  });
  void app.whenReady().then(start);
} else {
  app.quit();
}
