import { globSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// E11-5: every way into the server checks the session itself, so a proxy
// matcher mistake can't expose data. Server Actions go through action(),
// route handlers through route(); these are the only exceptions.
const SIGNED_OUT_ACTIONS = new Map([
  // publicAction: signing in, and the same through the form's own submit (#187)
  ["src/app/login/actions.ts", ["signIn", "signInWithForm"]],
  ["src/lib/auth/actions.ts", ["signOut"]], // only clears the cookie
]);
const OPEN_ROUTES = new Set([
  "src/app/api/health/route.ts", // for health checks; says nothing private
  // Google's redirect comes from Google's site, so route()'s same-origin check
  // would refuse it; it checks the session and its signed state itself (E15-1).
  "src/app/api/google/callback/route.ts",
  // The Claude connector (#221) is called by Claude, not the browser: it
  // checks its OAuth token instead, and answers 404 while it's off.
  "src/app/api/mcp/route.ts",
  "src/app/api/oauth/metadata/route.ts",
  "src/app/api/oauth/protected-resource/route.ts",
  "src/app/api/oauth/register/route.ts",
  "src/app/api/oauth/token/route.ts",
  // How the desktop app signs in, on a server it started: it starts a session, so
  // there's none to check yet. It checks its launch's token, and answers 404 without it.
  "src/app/api/desktop/sign-in/route.ts",
  // Signing the system browser in from the desktop app (#365, #327): the app asks
  // with its launch token, and the browser opens the one-time link, before it
  // has a session. Both answer 404 on a server the desktop app didn't start.
  "src/app/api/desktop/browser-link/route.ts",
  "src/app/api/desktop/browser-sign-in/route.ts",
  // What the daily update check found, for the desktop app's updater: it asks with
  // its launch token before it has a session, and only reads. 404 without the token.
  "src/app/api/desktop/update/route.ts",
  // Allowing an MCP app in the desktop window, on a server it started. The app
  // asks what to show with its launch token, and may only deny; 404 without it.
  "src/app/api/desktop/approval/pending/route.ts",
  // The signed-out browser that waits for that answer: both answer 404 unless the
  // desktop app started the server and the host is loopback. Collecting the
  // answer also takes the one-time secret that start gave this browser.
  "src/app/api/desktop/approval/start/route.ts",
  "src/app/api/desktop/approval/result/route.ts",
]);

/** `globSync` uses backslashes on Windows; the allowlists are written with `/`. */
const posix = (file: string) => file.replaceAll("\\", "/");
const files = (pattern: string) => globSync(pattern).map(posix);

const sources = files("src/**/*.{ts,tsx}").filter((file) => !/\.test\.tsx?$/.test(file) && !file.startsWith("src/generated/"));
const read = (file: string) => readFileSync(file, "utf8");
const isActionFile = (source: string) => /^\s*["']use server["'];?/.test(source);
const exportsOf = (source: string) => [...source.matchAll(/^export\s+(?:async\s+)?(?:const|function|let|var|default)\s*(\w*)\s*(?:=\s*(\w+))?/gm)];

describe("session checks (E11-5)", () => {
  const actionFiles = sources.filter((file) => isActionFile(read(file)));

  it("finds the Server Action files and route handlers", () => {
    expect(actionFiles.length).toBeGreaterThan(10);
    expect(files("src/app/**/route.ts").length).toBeGreaterThan(5);
  });

  it("defines every Server Action with action()", () => {
    const unchecked = actionFiles.flatMap((file) =>
      exportsOf(read(file))
        .filter(([, name, wrapper]) => wrapper !== "action" && !SIGNED_OUT_ACTIONS.get(file)?.includes(name))
        .map(([line]) => `${file}: ${line}`),
    );
    expect(unchecked).toEqual([]);
  });

  it("marks whole files only, never single functions, as Server Actions", () => {
    const inline = sources.filter((file) => {
      const source = read(file);
      return source.match(/^\s*["']use server["'];?\s*$/gm)?.length !== (isActionFile(source) ? 1 : undefined);
    });
    expect(inline).toEqual([]);
  });

  it("checks the session on every page but the sign-in page", () => {
    // The (app) layout checks for everything inside it; print pages take the renderer's token too.
    expect(read("src/app/(app)/layout.tsx")).toContain("await verifySession()");
    const unchecked = files("src/app/**/page.tsx").filter(
      (file) =>
        !file.startsWith("src/app/(app)/") &&
        !file.startsWith("src/app/login/") &&
        // A signed-out browser waits here for the desktop window's answer. It shows
        // nothing private, and is a 404 on a server the desktop app didn't start.
        file !== "src/app/oauth/waiting/page.tsx" &&
        !/await (verifySession|verifyPrintAccess)\(/.test(read(file)),
    );
    expect(unchecked).toEqual([]);
  });

  it("checks the session in Google's callback itself", () => {
    const source = read("src/app/api/google/callback/route.ts");
    expect(source).toContain("await getSession()");
    expect(source).toContain("await verifyState(");
  });

  it("checks the token and the switch in the Claude connector itself (#221)", () => {
    const mcp = read("src/app/api/mcp/route.ts");
    expect(mcp).toContain("await verifyAccessToken(");
    for (const file of [...OPEN_ROUTES].filter((entry) => /\/api\/(mcp|oauth)\//.test(entry))) {
      expect(read(file), file).toContain("if (!(await connectorSince())) return new Response(null, { status: 404 });");
    }
  });

  it("checks the desktop app's approval routes and pages themselves", () => {
    // Each exported handler's name and first line, so a check can't be dropped or run late.
    const expectFirst = (file: string, names: string[], check: string) => {
      const source = read(file);
      const handlers = [...source.matchAll(/^export async function (\w+)\(.*\{\r?\n[ \t]*(.*?)\r?$/gm)];
      expect(exportsOf(source), file).toHaveLength(names.length);
      expect(handlers.map(([, name, first]) => [name, first]), file).toEqual(names.map((name) => [name, check]));
    };
    const notFound = "return new Response(null, { status: 404 });";

    const pending = "src/app/api/desktop/approval/pending/route.ts";
    expect(read(pending)).toContain("const fromApp = (request: Request) => isDesktopToken(request.headers.get(DESKTOP_TOKEN_HEADER));");
    expectFirst(pending, ["GET", "DELETE"], `if (!fromApp(request)) ${notFound}`);

    const local = `if (!isDesktopApp() || !isLoopbackHost(request)) ${notFound}`;
    expectFirst("src/app/api/desktop/approval/start/route.ts", ["GET"], local);
    expectFirst("src/app/api/desktop/approval/result/route.ts", ["POST"], local);
    expect(read("src/app/api/desktop/approval/result/route.ts")).toContain(
      "collectApproval(id, request.cookies.get(`casefile_approval_${id}`)?.value)",
    );

    expect(read("src/app/oauth/waiting/page.tsx")).toContain("if (!isDesktopApp()) notFound();");
    expect(read("src/app/oauth/approve/page.tsx")).toContain("if (!isDesktopApp() || !(await isDesktopWindow())) notFound();");
    expect(read("src/app/oauth/approve/actions.ts")).toContain("if (!isDesktopApp() || !(await isDesktopWindow())) throw new ActionError(");
  });

  it("defines every route handler with route()", () => {
    const unchecked = files("src/app/**/route.ts")
      .filter((file) => !OPEN_ROUTES.has(file))
      .flatMap((file) =>
        exportsOf(read(file))
          .filter(([, name, wrapper]) => /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(name) && wrapper !== "route")
          .map(([line]) => `${file}: ${line}`),
      );
    expect(unchecked).toEqual([]);
  });
});
