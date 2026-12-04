import { createHash, randomBytes } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIResponse, type Page } from "@playwright/test";

import { resetData, sql } from "./support";

// The MCP connector (#221, #281): off until it's turned on in Settings; then
// Claude registers, the user signs in and allows it on the consent page,
// Claude trades the code for tokens and uses Dossier's tools at /api/mcp,
// until Disconnect all apps or the switch goes off. Another app registers
// only once its callback address is added. The "Claude" here is a request
// context without Dossier's cookie, and claude.ai's callback is answered by
// the test.

const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

test.beforeAll(resetData);
// Other specs see the connector off.
test.afterAll(() => sql(`DELETE FROM "Setting" WHERE key IN ('connectorEnabledAt', 'connectorRedirects', 'connectorAllProfilesNoteDismissed')`));

/** No serious axe findings, in the light scheme and then the dark one. */
async function expectAccessible(page: Page) {
  for (const scheme of ["light", "dark"]) {
    await page.evaluate((chosen) => (document.documentElement.dataset.theme = chosen), scheme);
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    const serious = violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical");
    expect(serious.map((violation) => `${scheme}: ${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join("; ")}`)).toEqual([]);
  }
  await page.evaluate(() => delete document.documentElement.dataset.theme);
}

/** One JSON-RPC answer, sent as JSON or as one server-sent event. */
async function rpc(response: APIResponse): Promise<{ result: { tools?: { name: string }[]; content?: { text: string }[] } }> {
  const body = await response.text();
  return JSON.parse(body.trimStart().startsWith("{") ? body : body.split("\n").find((line) => line.startsWith("data: "))!.slice(6));
}

test("connects Claude through Settings and the consent page, serves its tools, and signs it out", async ({ page, baseURL, playwright }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const claude = await playwright.request.newContext({ baseURL });
  const address = `${baseURL}/api/mcp`;

  // Off: none of its addresses are there.
  expect((await claude.post("/api/mcp", { data: {} })).status()).toBe(404);
  expect((await claude.get("/.well-known/oauth-authorization-server")).status()).toBe(404);
  expect((await claude.post("/api/oauth/register", { data: { redirect_uris: [CALLBACK] } })).status()).toBe(404);

  // Its old name still finds the section.
  await page.goto("/settings?section=claude");
  await expect(page.getByRole("heading", { name: "MCP connector" })).toBeVisible();
  await page.getByRole("switch", { name: "Let apps connect" }).click();
  await expect(page.getByText(address, { exact: true })).toBeVisible();
  // A local address works for Claude's command-line app only, and the section says so.
  await expect(page.getByRole("note")).toContainText("This is a local address.");
  await expectAccessible(page);

  // Claude finds out how to sign in, and registers.
  const unauthorized = await claude.post("/api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  expect(unauthorized.status()).toBe(401);
  expect(unauthorized.headers()["www-authenticate"]).toContain(`resource_metadata="${baseURL}/.well-known/oauth-protected-resource/api/mcp"`);
  expect(await (await claude.get("/.well-known/oauth-protected-resource/api/mcp")).json()).toMatchObject({ resource: address, authorization_servers: [baseURL] });
  const metadata = await (await claude.get("/.well-known/oauth-authorization-server")).json();
  expect(metadata).toMatchObject({ authorization_endpoint: `${baseURL}/oauth/authorize`, code_challenge_methods_supported: ["S256"] });
  expect((await claude.post("/api/oauth/register", { data: { redirect_uris: ["https://evil.example/callback"] } })).status()).toBe(400);
  // Another app, once its callback address is added (#281).
  const n8n = "https://n8n.example/rest/oauth2-credential/callback";
  expect((await claude.post("/api/oauth/register", { data: { redirect_uris: [n8n], client_name: "n8n" } })).status()).toBe(400);
  await page.getByLabel("Callback address").fill(n8n);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("list", { name: "Apps' callback addresses" })).toContainText(n8n);
  const registered = await claude.post("/api/oauth/register", { data: { redirect_uris: [n8n], client_name: "n8n" } });
  expect(registered.status()).toBe(201);
  const n8nQuery = new URLSearchParams({ response_type: "code", client_id: (await registered.json()).client_id, redirect_uri: n8n, code_challenge: "a".repeat(43), code_challenge_method: "S256", state: "s" });
  await page.goto(`/oauth/authorize?${n8nQuery}`);
  await expect(page.getByRole("heading", { name: "Connect n8n to Casefile Jobs" })).toBeVisible();

  const { client_id: clientId } = await (await claude.post("/api/oauth/register", { data: { redirect_uris: [CALLBACK], client_name: "Claude" } })).json();

  // The user allows it, signed in, and goes back to Claude with a code.
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  await page.route("https://claude.ai/**", (route) => route.fulfill({ status: 200, contentType: "text/plain", body: "Back in Claude" }));
  const query = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: "S256", state: "xyz", resource: address });
  await page.goto(`/oauth/authorize?${query}`);
  await expect(page.getByRole("heading", { name: "Connect Claude to Casefile Jobs" })).toBeVisible();
  await expect(page.getByText("Once you allow it, it can:", { exact: false })).toBeVisible();
  await expect(page.getByText("It can never send an application or an email, or delete anything.", { exact: false })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Allow" }).click();
  await page.waitForURL((url) => url.href.startsWith(`${CALLBACK}?`));
  const back = new URL(page.url());
  expect(back.searchParams.get("state")).toBe("xyz");

  const tokens = await (
    await claude.post("/api/oauth/token", {
      form: { grant_type: "authorization_code", code: back.searchParams.get("code")!, client_id: clientId, redirect_uri: CALLBACK, code_verifier: verifier },
    })
  ).json();
  expect(tokens).toMatchObject({ token_type: "Bearer", scope: "dossier" });

  const mcp = (body: unknown) =>
    claude.post("/api/mcp", {
      data: body,
      headers: { authorization: `Bearer ${tokens.access_token}`, accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    });
  const list = await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  expect(list.status()).toBe(200);
  expect((await rpc(list)).result.tools?.map((tool) => tool.name)).toContain("save_application");
  const profile = await rpc(await mcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_profile", arguments: {} } }));
  expect(JSON.parse(profile.result.content![0].text)).toMatchObject({ name: "Jane Doe" });

  // Disconnect all apps signs Claude out; off closes the addresses.
  await page.goto("/settings?section=connector");
  await page.getByRole("button", { name: "Disconnect all apps" }).click();
  await expect(page.getByText("Every app is disconnected.", { exact: false })).toBeVisible();
  expect((await mcp({ jsonrpc: "2.0", id: 4, method: "tools/list" })).status()).toBe(401);
  await page.getByRole("switch", { name: "Let apps connect" }).click();
  await expect(page.getByRole("switch", { name: "Let apps connect" })).toHaveAttribute("aria-checked", "false");
  await expect.poll(async () => (await mcp({ jsonrpc: "2.0", id: 5, method: "tools/list" })).status()).toBe(404);
  await claude.dispose();
});

test("switches through all 10 Connect a client tabs, passes axe in light and dark, and captures screenshots", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/settings?section=connector");
  const toggle = page.getByRole("switch", { name: "Let apps connect" });
  if ((await toggle.getAttribute("aria-checked")) !== "true") {
    await toggle.click();
  }

  const clientTabs = [
    { name: "Claude", slug: "claude" },
    { name: "Cursor", slug: "cursor" },
    { name: "VS Code", slug: "vscode" },
    { name: "T3 Code", slug: "t3-code" },
    { name: "Codex", slug: "codex" },
    { name: "Gemini CLI", slug: "gemini-cli" },
    { name: "Antigravity", slug: "antigravity" },
    { name: "Windsurf", slug: "windsurf" },
    { name: "ChatGPT", slug: "chatgpt" },
    { name: "Other", slug: "other" },
  ];

  const rendersDir = "C:/Users/User/agent-tools/renders/jh16";
  const tablist = page.getByRole("tablist", { name: "MCP clients" });
  await expect(tablist).toBeVisible();

  for (const { name, slug } of clientTabs) {
    const tab = tablist.getByRole("tab", { name, exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel")).toBeVisible();
    await page.screenshot({ path: `${rendersDir}/jh16-s3-tab-${slug}.png`, fullPage: false });
  }

  // Dark theme example on Cursor tab
  await tablist.getByRole("tab", { name: "Cursor", exact: true }).click();
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.screenshot({ path: `${rendersDir}/jh16-s3-tab-cursor-dark.png`, fullPage: false });
  await page.evaluate(() => delete document.documentElement.dataset.theme);

  // Mobile width example on VS Code tab
  await page.setViewportSize({ width: 390, height: 844 });
  await tablist.getByRole("tab", { name: "VS Code", exact: true }).click();
  await page.screenshot({ path: `${rendersDir}/jh16-s3-tab-vscode-mobile.png`, fullPage: false });
  await page.setViewportSize({ width: 1280, height: 720 });

  await expectAccessible(page);
});

test("chooses profile grants on the consent page, ignores authorize query tampering, and enforces Deny on empty selection", async ({ page, baseURL, playwright }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await resetData();
  await sql(`INSERT INTO "Profile" (id, name, sort, "createdAt", "updatedAt") VALUES ('e2e-profile-2', 'Product Manager', 1, now(), now())`);

  const claude = await playwright.request.newContext({ baseURL });
  const address = `${baseURL}/api/mcp`;

  await page.goto("/settings?section=connector");
  const toggle = page.getByRole("switch", { name: "Let apps connect" });
  if ((await toggle.getAttribute("aria-checked")) !== "true") {
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(page.getByText(address, { exact: true })).toBeVisible();
  }

  let registeredClientId = "";
  await expect
    .poll(async () => {
      const response = await claude.post("/api/oauth/register", { data: { redirect_uris: [CALLBACK], client_name: "Claude" } });
      if (response.status() !== 201) return false;
      registeredClientId = ((await response.json()) as { client_id: string }).client_id;
      return true;
    })
    .toBe(true);
  const clientId = registeredClientId;
  await page.route("https://claude.ai/**", (route) => route.fulfill({ status: 200, contentType: "text/plain", body: "Back in Claude" }));

  const openAuthorize = async (extraParams: Record<string, string> = {}) => {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: CALLBACK,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "xyz",
      resource: address,
      ...extraParams,
    });
    await page.goto(`/oauth/authorize?${query}`);
    await expect(page.getByRole("heading", { name: "Connect Claude to Casefile Jobs" })).toBeVisible();
    return verifier;
  };

  // 1. Initial state, shared-data copy, radiogroup/checkbox accessibility, and query-param tamper resistance.
  const verifier1 = await openAuthorize({ grantMode: "all", all: "true", profileIds: "e2e-profile-2" });
  await expect(page.getByText("Either choice still lets this app see the shared name, city, country, facts, languages, and the posting library.")).toBeVisible();

  const radiogroup = page.getByRole("radiogroup");
  const chosenRadio = page.getByRole("radio", { name: "Only the profiles I tick" });
  const allRadio = page.getByRole("radio", { name: "All profiles, including ones I create later" });
  await expect(chosenRadio).toBeChecked();
  await expect(allRadio).not.toBeChecked();
  await expect(radiogroup).toHaveAccessibleDescription(
    "Only the profiles you tick are included, and a profile you create later is not. All profiles includes profiles you create later.",
  );

  const designerBox = page.getByRole("checkbox", { name: "Senior Product Designer" });
  const pmBox = page.getByRole("checkbox", { name: "Product Manager" });
  await expect(designerBox).toBeChecked();
  await expect(designerBox).toBeEnabled();
  await expect(pmBox).toBeChecked();
  await expect(pmBox).toBeEnabled();
  await expectAccessible(page);

  await pmBox.uncheck();
  await page.getByRole("button", { name: "Allow" }).click();
  await page.waitForURL((url) => url.href.startsWith(`${CALLBACK}?`));
  const code1 = new URL(page.url()).searchParams.get("code")!;
  const tokens1 = await (
    await claude.post("/api/oauth/token", {
      form: { grant_type: "authorization_code", code: code1, client_id: clientId, redirect_uri: CALLBACK, code_verifier: verifier1 },
    })
  ).json();

  const callMcp = (token: string, body: unknown) =>
    claude.post("/api/mcp", {
      data: body,
      headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    });

  const allowedProfile = await rpc(await callMcp(tokens1.access_token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_profile", arguments: {} } }));
  expect(JSON.parse(allowedProfile.result.content![0].text)).toMatchObject({ name: "Jane Doe" });
  const hiddenProfile = await rpc(
    await callMcp(tokens1.access_token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_profile", arguments: { profile: "Product Manager" } } }),
  );
  expect(hiddenProfile.result.content![0].text).toBe('There\'s no profile called "Product Manager". The profiles are: "Senior Product Designer".');

  // 2. Mutual exclusion, keyboard-only selection of All profiles, and verification that all profiles are accessible.
  const verifier2 = await openAuthorize();
  await allRadio.check();
  await expect(designerBox).not.toBeChecked();
  await expect(designerBox).toBeDisabled();
  await expect(pmBox).not.toBeChecked();
  await expect(pmBox).toBeDisabled();

  await chosenRadio.check();
  await expect(designerBox).toBeEnabled();
  await expect(designerBox).not.toBeChecked();
  await expect(pmBox).toBeEnabled();
  await expect(pmBox).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Allow" })).toBeDisabled();

  // Keyboard-only path: switch back to All profiles via ArrowDown, then Tab to Allow and press Enter.
  await chosenRadio.focus();
  await page.keyboard.press("ArrowDown");
  await expect(allRadio).toBeChecked();
  await expect(page.getByRole("button", { name: "Allow" })).toBeEnabled();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => url.href.startsWith(`${CALLBACK}?`));
  const code2 = new URL(page.url()).searchParams.get("code")!;
  const tokens2 = await (
    await claude.post("/api/oauth/token", {
      form: { grant_type: "authorization_code", code: code2, client_id: clientId, redirect_uri: CALLBACK, code_verifier: verifier2 },
    })
  ).json();
  const pmProfile = await rpc(
    await callMcp(tokens2.access_token, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_profile", arguments: { profile: "Product Manager" } } }),
  );
  expect(JSON.parse(pmProfile.result.content![0].text)).toMatchObject({ profile: "Product Manager" });

  // 3. Untick all -> Allow is disabled, Deny still works.
  await openAuthorize();
  await designerBox.uncheck();
  await pmBox.uncheck();
  await expect(page.getByRole("button", { name: "Allow" })).toBeDisabled();
  await page.getByRole("button", { name: "Deny" }).click();
  await page.waitForURL((url) => url.href.startsWith(`${CALLBACK}?`));
  expect(new URL(page.url()).searchParams.get("error")).toBe("access_denied");

  await claude.dispose();
});

test("switches through all 10 Connect a client tabs, passes axe in light and dark, and captures screenshots", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/settings?section=connector");
  const toggle = page.getByRole("switch", { name: "Let apps connect" });
  if ((await toggle.getAttribute("aria-checked")) !== "true") {
    await toggle.click();
  }

  const clientTabs = [
    { name: "Claude", slug: "claude" },
    { name: "Cursor", slug: "cursor" },
    { name: "VS Code", slug: "vscode" },
    { name: "T3 Code", slug: "t3-code" },
    { name: "Codex", slug: "codex" },
    { name: "Gemini CLI", slug: "gemini-cli" },
    { name: "Antigravity", slug: "antigravity" },
    { name: "Windsurf", slug: "windsurf" },
    { name: "ChatGPT", slug: "chatgpt" },
    { name: "Other", slug: "other" },
  ];

  const rendersDir = "C:/Users/User/agent-tools/renders/jh16";
  const tablist = page.getByRole("tablist", { name: "MCP clients" });
  await expect(tablist).toBeVisible();

  for (const { name, slug } of clientTabs) {
    const tab = tablist.getByRole("tab", { name, exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel")).toBeVisible();
    await page.screenshot({ path: `${rendersDir}/jh16-s3-tab-${slug}.png`, fullPage: false });
  }

  // Dark theme example on Cursor tab
  await tablist.getByRole("tab", { name: "Cursor", exact: true }).click();
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.screenshot({ path: `${rendersDir}/jh16-s3-tab-cursor-dark.png`, fullPage: false });
  await page.evaluate(() => delete document.documentElement.dataset.theme);

  // Mobile width example on VS Code tab
  await page.setViewportSize({ width: 390, height: 844 });
  await tablist.getByRole("tab", { name: "VS Code", exact: true }).click();
  await page.screenshot({ path: `${rendersDir}/jh16-s3-tab-vscode-mobile.png`, fullPage: false });
  await page.setViewportSize({ width: 1280, height: 720 });

  await expectAccessible(page);
});

test("manages connected apps in Settings, edits grants, disconnects immediately, and cleans up deleted profiles", async ({
  page,
  baseURL,
  playwright,
}) => {
  await resetData();
  await sql(`INSERT INTO "Profile" (id, name, sort, "createdAt", "updatedAt") VALUES ('e2e-profile-2', 'Product Manager', 1, now(), now())`);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const claude = await playwright.request.newContext({ baseURL });
  await page.route("https://claude.ai/**", (route) => route.fulfill({ status: 200, contentType: "text/plain", body: "Back in Claude" }));

  // Turn on the connector in Settings and verify the empty state.
  await page.goto("/settings?section=connector");
  await page.getByRole("switch", { name: "Let apps connect" }).click();
  await expect(page.getByRole("heading", { name: "Connected apps" })).toBeVisible();
  await expect(page.getByText("No apps are connected right now.")).toBeVisible();

  const connectApp = async (name: string, mode: "subset" | "all") => {
    let clientId = "";
    await expect
      .poll(async () => {
        const res = await claude.post("/api/oauth/register", { data: { redirect_uris: [CALLBACK], client_name: name } });
        if (res.status() !== 201) return false;
        clientId = ((await res.json()) as { client_id: string }).client_id;
        return true;
      })
      .toBe(true);
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: CALLBACK,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: `s-${name}`,
    });
    await page.goto(`/oauth/authorize?${query}`);
    await expect(page.getByRole("heading", { name: `Connect ${name} to Casefile Jobs` })).toBeVisible();
    await expect(page.getByText("It didn't ask for a narrower permission, so Allow lets it read and change your job search.")).toBeVisible();
    if (mode === "subset") {
      await page.getByRole("checkbox", { name: "Product Manager" }).uncheck();
    } else {
      await page.getByRole("radio", { name: "All profiles, including ones I create later" }).check();
    }
    await page.getByRole("button", { name: "Allow" }).click();
    await page.waitForURL((url) => url.href.startsWith(`${CALLBACK}?`));
    const code = new URL(page.url()).searchParams.get("code")!;
    return (
      await claude.post("/api/oauth/token", {
        form: { grant_type: "authorization_code", code, client_id: clientId, redirect_uri: CALLBACK, code_verifier: verifier },
      })
    ).json();
  };

  const claudeTokens = await connectApp("Claude", "subset");
  const cursorTokens = await connectApp("Cursor", "all");

  const callMcp = (token: string, body: unknown) =>
    claude.post("/api/mcp", {
      data: body,
      headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    });

  // Visit Settings → MCP connector: see both apps and the one-time upgrade note.
  await page.goto("/settings?section=connector");
  const appsList = page.getByRole("list", { name: "Connected apps" });
  const initialClaudeRow = appsList.getByRole("listitem").filter({ hasText: "Claude" });
  const initialCursorRow = appsList.getByRole("listitem").filter({ hasText: "Cursor" });
  await expect(initialClaudeRow).toContainText("Only the profiles I tick: Senior Product Designer");
  await expect(initialCursorRow.getByText("All profiles, including ones you create later", { exact: true })).toBeVisible();
  await expect(initialCursorRow).not.toContainText("Senior Product Designer");
  await expect(initialCursorRow).not.toContainText("Product Manager");

  const upgradeNote = page.getByRole("note").filter({ hasText: "Apps you already allowed can still see every profile" });
  await expect(upgradeNote).toBeVisible();
  await expect(upgradeNote).not.toContainText("Senior Product Designer");
  await expect(upgradeNote).not.toContainText("Product Manager");
  await expectAccessible(page);

  // Dismiss the upgrade note and verify it stays dismissed across reloads.
  await Promise.all([
    page.waitForResponse((res) => res.url().includes("/settings") && res.request().method() === "POST" && res.status() === 200),
    upgradeNote.getByRole("button", { name: "Dismiss" }).click(),
  ]);
  await expect(upgradeNote).not.toBeVisible();
  await page.reload();
  await expect(page.getByRole("note").filter({ hasText: "Apps you already allowed can still see every profile" })).not.toBeVisible();

  // Edit Claude via keyboard-only path to All profiles, then check accessibility with editor open.
  const claudeRow = appsList.getByRole("listitem").filter({ hasText: "Claude" });
  await claudeRow.getByRole("button", { name: "Edit profiles" }).click();
  await expectAccessible(page);
  await claudeRow.getByRole("radio", { name: "Only the profiles I tick" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(claudeRow.getByRole("radio", { name: "All profiles, including ones I create later" })).toBeChecked();
  await claudeRow.getByRole("button", { name: "Save" }).focus();
  await page.keyboard.press("Enter");
  await expect(claudeRow.getByText("All profiles, including ones you create later", { exact: true })).toBeVisible();
  await expect(claudeRow).not.toContainText("Senior Product Designer");
  await expect(claudeRow).not.toContainText("Product Manager");

  const pmViaClaude = await rpc(
    await callMcp(claudeTokens.access_token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_profile", arguments: { profile: "Product Manager" } } }),
  );
  expect(JSON.parse(pmViaClaude.result.content![0].text)).toMatchObject({ profile: "Product Manager" });

  // Edit Claude back to a fixed subset containing only Product Manager.
  await claudeRow.getByRole("button", { name: "Edit profiles" }).click();
  await claudeRow.getByRole("radio", { name: "Only the profiles I tick" }).check();
  await claudeRow.getByRole("checkbox", { name: "Product Manager" }).check();
  await claudeRow.getByRole("button", { name: "Save" }).click();
  await expect(claudeRow).toContainText("Only the profiles I tick: Product Manager");

  const designerBlocked = await rpc(
    await callMcp(claudeTokens.access_token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_profile", arguments: { profile: "Senior Product Designer" } } }),
  );
  expect(designerBlocked.result.content![0].text).toBe('There\'s no profile called "Senior Product Designer". The profiles are: "Product Manager".');

  // Disconnect Cursor and verify its access token stops working immediately.
  const cursorRow = appsList.getByRole("listitem").filter({ hasText: "Cursor" });
  await cursorRow.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();
  await expect(cursorRow).not.toBeVisible();
  expect((await callMcp(cursorTokens.access_token, { jsonrpc: "2.0", id: 3, method: "tools/list" })).status()).toBe(401);

  // Delete Product Manager profile and verify Claude (whose only profile was Product Manager) disappears and loses access.
  await page.goto("/profile?profile=e2e-profile-2");
  await page.getByRole("button", { name: "Profile: Product Manager" }).click();
  await page.getByRole("menuitem", { name: /Delete “Product Manager”/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete profile" }).click();
  await expect(page.getByRole("button", { name: "Profile: Senior Product Designer" })).toBeVisible();

  await page.goto("/settings?section=connector");
  await expect(page.getByText("No apps are connected right now.")).toBeVisible();
  expect((await callMcp(claudeTokens.access_token, { jsonrpc: "2.0", id: 4, method: "tools/list" })).status()).toBe(401);

  await claude.dispose();
});

test("switches through all 10 Connect a client tabs, passes axe in light and dark, and captures screenshots", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/settings?section=connector");
  const toggle = page.getByRole("switch", { name: "Let apps connect" });
  if ((await toggle.getAttribute("aria-checked")) !== "true") {
    await toggle.click();
  }

  const clientTabs = [
    { name: "Claude", slug: "claude" },
    { name: "Cursor", slug: "cursor" },
    { name: "VS Code", slug: "vscode" },
    { name: "T3 Code", slug: "t3-code" },
    { name: "Codex", slug: "codex" },
    { name: "Gemini CLI", slug: "gemini-cli" },
    { name: "Antigravity", slug: "antigravity" },
    { name: "Windsurf", slug: "windsurf" },
    { name: "ChatGPT", slug: "chatgpt" },
    { name: "Other", slug: "other" },
  ];

  const rendersDir = "C:/Users/User/agent-tools/renders/jh16";
  const tablist = page.getByRole("tablist", { name: "MCP clients" });
  await expect(tablist).toBeVisible();

  for (const { name, slug } of clientTabs) {
    const tab = tablist.getByRole("tab", { name, exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel")).toBeVisible();
    await page.screenshot({ path: `${rendersDir}/jh16-s3-tab-${slug}.png`, fullPage: false });
  }

  // Dark theme example on Cursor tab
  await tablist.getByRole("tab", { name: "Cursor", exact: true }).click();
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.screenshot({ path: `${rendersDir}/jh16-s3-tab-cursor-dark.png`, fullPage: false });
  await page.evaluate(() => delete document.documentElement.dataset.theme);

  // Mobile width example on VS Code tab
  await page.setViewportSize({ width: 390, height: 844 });
  await tablist.getByRole("tab", { name: "VS Code", exact: true }).click();
  await page.screenshot({ path: `${rendersDir}/jh16-s3-tab-vscode-mobile.png`, fullPage: false });
  await page.setViewportSize({ width: 1280, height: 720 });

  await expectAccessible(page);
});
