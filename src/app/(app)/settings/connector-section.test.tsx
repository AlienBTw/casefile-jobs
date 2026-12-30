import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "@/components/toast";
import { copyText } from "@/lib/copy-text";

import {
  addConnectorRedirect,
  disconnectApps,
  disconnectConnectorApp,
  dismissConnectorAllProfilesNote,
  editConnectorAppProfiles,
  removeConnectorRedirect,
  setConnector,
} from "./actions";
import { ConnectorSection } from "./connector-section";

vi.mock("./actions", () => ({
  setConnector: vi.fn(async ({ on }: { on: boolean }) => ({ ok: true, data: { on } })),
  disconnectApps: vi.fn(async () => ({ ok: true, data: null, toast: "Every app is disconnected." })),
  addConnectorRedirect: vi.fn(async ({ uri }: { uri: string }) => ({ ok: true, data: { redirects: [uri] } })),
  removeConnectorRedirect: vi.fn(async () => ({ ok: true, data: { redirects: [] } })),
  editConnectorAppProfiles: vi.fn(async () => ({ ok: true, data: { apps: [] }, toast: "Updated profile access." })),
  disconnectConnectorApp: vi.fn(async () => ({ ok: true, data: { apps: [] }, toast: "App disconnected." })),
  dismissConnectorAllProfilesNote: vi.fn(async () => ({ ok: true, data: null })),
}));
vi.mock("@/components/toast", () => ({ toast: vi.fn(), toastResult: (result: unknown) => result }));
vi.mock("@/lib/copy-text", () => ({ copyText: vi.fn(async () => true) }));

const ADDRESS = "https://dossier.example/api/mcp";

function expectMinHeight24(element: HTMLElement) {
  expect(element.className).toMatch(/\bmin-h-(?:[6-9]|[1-9]\d+)\b/);
}

function expectMinTarget24(element: HTMLElement) {
  expectMinHeight24(element);
  expect(element.className).toMatch(/\bmin-w-(?:[6-9]|[1-9]\d+)\b/);
}

beforeEach(() => vi.clearAllMocks());

describe("Settings → MCP connector (#221, #281)", () => {
  it("is off until it's turned on, and then shows the address to add in an app", async () => {
    const user = userEvent.setup();
    render(<ConnectorSection initial={{ on: false, redirects: [] }} address={ADDRESS} />);
    expect(screen.getByRole("heading", { name: "MCP connector" })).toBeInTheDocument();
    const toggle = screen.getByRole("switch", { name: "Let apps connect" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toHaveAccessibleDescription("Off. The connector's addresses aren't open on this server.");
    expect(screen.queryByText(ADDRESS)).not.toBeInTheDocument();

    await user.click(toggle);
    expect(setConnector).toHaveBeenCalledWith({ on: true });
    expect(screen.getByText(ADDRESS)).toBeInTheDocument();
    expect(screen.getByText(/claude mcp add --transport http --scope user casefile-jobs https:\/\/dossier\.example\/api\/mcp/)).toBeInTheDocument();
    // A public HTTPS address needs no warning.
    expect(screen.queryByRole("note")).not.toBeInTheDocument();

    const addressCopyButton = screen.getByRole("button", { name: /^Copy$/ });
    expectMinTarget24(addressCopyButton);
    await user.click(addressCopyButton);
    expect(copyText).toHaveBeenCalledWith(ADDRESS);
    expect(toast).toHaveBeenCalledWith("Address copied.");
  });

  it("turns it off again, and puts the switch back when that fails", async () => {
    const user = userEvent.setup();
    render(<ConnectorSection initial={{ on: true, redirects: [] }} address={ADDRESS} />);
    vi.mocked(setConnector).mockResolvedValueOnce({ ok: false, error: "Something went wrong on the server. Please try again." });
    await user.click(screen.getByRole("switch", { name: "Let apps connect" }));
    expect(setConnector).toHaveBeenCalledWith({ on: false });
    expect(screen.getByRole("switch", { name: "Let apps connect" })).toHaveAttribute("aria-checked", "true");
  });

  it("says cloud-hosted MCP clients need a public HTTPS address, which a local one isn't", () => {
    render(<ConnectorSection initial={{ on: true, redirects: [] }} address="http://localhost:3000/api/mcp" />);
    expect(screen.getByRole("note")).toHaveTextContent(
      /This is a local address\. Cloud-hosted MCP clients and web or mobile apps reach Casefile Jobs from their own servers.*DOSSIER_PUBLIC_URL if Casefile Jobs is reached at another one/,
    );
  });

  it("leaves out the web apps' steps in the desktop app, which they can't reach", async () => {
    const user = userEvent.setup();
    render(<ConnectorSection initial={{ on: true, redirects: [] }} address="http://127.0.0.1:4000/api/mcp" inDesktopApp />);
    expect(screen.queryByRole("tab", { name: "ChatGPT" })).not.toBeInTheDocument();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.getByText("Web apps such as claude.ai and ChatGPT can't reach this computer.")).toBeInTheDocument();

    const claude = screen.getByRole("tabpanel");
    expect(claude).toHaveTextContent("claude mcp add --transport http --scope user casefile-jobs http://127.0.0.1:4000/api/mcp");
    expect(claude).toHaveTextContent("claude mcp login casefile-jobs");
    expect(claude).not.toHaveTextContent("claude.ai");

    await user.click(screen.getByRole("tab", { name: "opencode" }));
    expect(screen.getByRole("tabpanel")).toHaveTextContent("opencode mcp add casefile-jobs --url http://127.0.0.1:4000/api/mcp");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("opencode mcp auth casefile-jobs");
    expect(document.body).not.toHaveTextContent(/DOSSIER_|your server|this server/);
  });

  it("renders all 11 client tabs in order with keyboard navigation, snippets, copy buttons, and encoded deeplinks", async () => {
    const user = userEvent.setup();
    render(<ConnectorSection initial={{ on: true, redirects: [] }} address={ADDRESS} />);

    const tablist = screen.getByRole("tablist", { name: "MCP clients" });
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual([
      "Claude",
      "Cursor",
      "VS Code",
      "T3 Code",
      "Codex",
      "opencode",
      "Gemini CLI",
      "Antigravity",
      "Windsurf",
      "ChatGPT",
      "Other",
    ]);

    // Keyboard navigation: ArrowRight, End, Home
    tabs[0].focus();
    await user.keyboard("{ArrowRight}");
    expect(tabs[1]).toHaveFocus();
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");

    // Cursor deeplink encoding & >=24px target size
    const cursorLink = screen.getByRole("link", { name: "Install in Cursor" });
    expectMinHeight24(cursorLink);
    const expectedCursorConfig = encodeURIComponent(btoa(JSON.stringify({ url: ADDRESS })));
    expect(cursorLink).toHaveAttribute(
      "href",
      `cursor://anysphere.cursor-deeplink/mcp/install?name=casefile-jobs&config=${expectedCursorConfig}`,
    );

    // Copy button inside Cursor tab
    await user.click(screen.getByRole("button", { name: "Copy Cursor config" }));
    expect(copyText).toHaveBeenCalledWith(JSON.stringify({ mcpServers: { "casefile-jobs": { url: ADDRESS } } }, null, 2));
    expect(toast).toHaveBeenCalledWith("Cursor config copied.");

    // VS Code deeplink encoding & >=24px target size
    tabs[1].focus();
    await user.keyboard("{ArrowRight}");
    expect(tabs[2]).toHaveFocus();
    const vscodeLink = screen.getByRole("link", { name: "Install in VS Code" });
    expectMinHeight24(vscodeLink);
    const expectedVscodeUri = `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: "casefile-jobs", type: "http", url: ADDRESS }))}`;
    expect(vscodeLink).toHaveAttribute("href", `https://vscode.dev/redirect?url=${encodeURIComponent(expectedVscodeUri)}`);

    // End -> Other, Home -> Claude
    await user.keyboard("{End}");
    expect(tabs[10]).toHaveFocus();
    expect(screen.getByRole("tabpanel")).toHaveTextContent(/Streamable HTTP/);
    await user.keyboard("{Home}");
    expect(tabs[0]).toHaveFocus();

    // Verify each tab's trigger target size, panel address/guidance, and copy button target sizes
    for (const tab of tabs) {
      expectMinHeight24(tab);
      await user.click(tab);
      const panel = screen.getByRole("tabpanel");
      expect(panel).toBeVisible();
      if (tab.textContent !== "ChatGPT" && tab.textContent !== "Other") {
        expect(panel.textContent).toContain(ADDRESS);
      }
      for (const copyButton of within(panel).queryAllByRole("button", { name: /^Copy/ })) {
        expectMinTarget24(copyButton);
      }
      if (tab.textContent === "T3 Code" || tab.textContent === "Windsurf") {
        expect(panel).toHaveTextContent(/shows a callback or redirect URL when signing in, add it under Other apps below/i);
        const forbiddenCallbackUrl = /t3\.codes|windsurf\.com|https?:\/\/\S*callback|\/callback|\/oauth-callback/i;
        expect(panel.textContent).not.toMatch(forbiddenCallbackUrl);
        for (const link of within(panel).queryAllByRole("link")) {
          expect(link.getAttribute("href") ?? "").not.toMatch(forbiddenCallbackUrl);
        }
      }
    }
  });

  it("adds and removes other apps' callback addresses", async () => {
    const user = userEvent.setup();
    const n8n = "https://n8n.example/rest/oauth2-credential/callback";
    render(<ConnectorSection initial={{ on: true, redirects: [] }} address={ADDRESS} />);
    await user.type(screen.getByLabelText("Callback address"), `${n8n}{Enter}`);
    expect(addConnectorRedirect).toHaveBeenCalledWith({ uri: n8n });
    expect(screen.getByRole("list", { name: "Apps' callback addresses" })).toHaveTextContent(n8n);
    expect(screen.getByLabelText("Callback address")).toHaveValue("");

    await user.click(screen.getByRole("button", { name: `Remove ${n8n}` }));
    expect(removeConnectorRedirect).toHaveBeenCalledWith({ uri: n8n });
    expect(screen.queryByRole("list", { name: "Apps' callback addresses" })).not.toBeInTheDocument();
  });

  it("disconnects every app", async () => {
    const user = userEvent.setup();
    render(<ConnectorSection initial={{ on: true, redirects: [] }} address={ADDRESS} />);
    await user.click(screen.getByRole("button", { name: "Disconnect all apps" }));
    expect(disconnectApps).toHaveBeenCalledWith({});
  });

  it("shows an empty state when no apps are connected", () => {
    render(<ConnectorSection initial={{ on: true, redirects: [] }} address={ADDRESS} apps={[]} profiles={[]} upgradeNote={false} />);
    expect(screen.getByRole("heading", { name: "Connected apps" })).toBeInTheDocument();
    expect(screen.getByText("No apps are connected right now.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Connected apps" })).not.toBeInTheDocument();
  });

  it("renders connected apps in profile order without raw ids, edits grants, confirms disconnect, and dismisses the upgrade note", async () => {
    const user = userEvent.setup();
    const profiles = [
      { id: "prof-1", name: "Designer" },
      { id: "prof-2", name: "Backend" },
    ];
    const initialApps = [
      { familyId: "fam-all", clientName: "Claude", scope: "dossier:read", grantMode: "all" as const, profileIds: [] },
      { familyId: "fam-fixed", clientName: "n8n", scope: "dossier:write", grantMode: "chosen" as const, profileIds: ["prof-2", "prof-1"] },
    ];

    render(
      <ConnectorSection
        initial={{ on: true, redirects: [] }}
        address={ADDRESS}
        apps={initialApps}
        profiles={profiles}
        upgradeNote={true}
      />,
    );

    // Upgrade note is shown because fam-all is on all profiles, and never lists profile names
    const note = screen.getByRole("note");
    expect(note).toHaveTextContent(/Apps you already allowed can still see every profile, including profiles you create later/);
    expect(note).not.toHaveTextContent("Designer");
    expect(note).not.toHaveTextContent("Backend");

    // Connected apps list renders both rows cleanly, in profile order, no raw ids, and SQL NULL never lists profile names
    const list = screen.getByRole("list", { name: "Connected apps" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Claude");
    expect(items[0]).toHaveTextContent("Read only");
    expect(within(items[0]!).getByText("All profiles, including ones you create later", { exact: true })).toBeInTheDocument();
    expect(items[0]).not.toHaveTextContent("Designer");
    expect(items[0]).not.toHaveTextContent("Backend");
    expect(items[1]).toHaveTextContent("n8n");
    expect(items[1]).toHaveTextContent("Read and change");
    expect(items[1]).toHaveTextContent("Only the profiles I tick: Designer, Backend");
    expect(list).not.toHaveTextContent("prof-1");
    expect(list).not.toHaveTextContent("prof-2");

    // Opening Edit profiles on an all-profiles app pre-fills "all" with all checkboxes unchecked and disabled
    await user.click(within(items[0]!).getByRole("button", { name: "Edit profiles" }));
    expect(screen.getByRole("radio", { name: "All profiles, including ones I create later" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Designer" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Designer" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Backend" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Backend" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    // Dismiss upgrade note
    await user.click(within(note).getByRole("button", { name: "Dismiss" }));
    expect(dismissConnectorAllProfilesNote).toHaveBeenCalledWith({});
    expect(screen.queryByText(/Apps you already allowed/)).not.toBeInTheDocument();

    // Open Edit profiles for n8n (pre-filled with chosen + both boxes)
    const editBtn = within(items[1]!).getByRole("button", { name: "Edit profiles" });
    await user.click(editBtn);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Only the profiles I tick" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Designer" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Backend" })).toBeChecked();

    // Unticking all boxes disables Save
    await user.click(screen.getByRole("checkbox", { name: "Designer" }));
    await user.click(screen.getByRole("checkbox", { name: "Backend" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    // Re-tick Designer and save; mock an error first to verify role="alert"
    await user.click(screen.getByRole("checkbox", { name: "Designer" }));
    vi.mocked(editConnectorAppProfiles).mockResolvedValueOnce({ ok: false, error: "That app is not connected." });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert")).toHaveTextContent("That app is not connected.");

    // Save succeeds and updates list
    vi.mocked(editConnectorAppProfiles).mockResolvedValueOnce({
      ok: true,
      data: {
        apps: [
          initialApps[0]!,
          { familyId: "fam-fixed", clientName: "n8n", scope: "dossier:write", grantMode: "chosen", profileIds: ["prof-1"] },
        ],
      },
      toast: "Updated profile access.",
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(editConnectorAppProfiles).toHaveBeenLastCalledWith({
      familyId: "fam-fixed",
      grantMode: "chosen",
      profileIds: ["prof-1"],
    });
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();

    // Disconnect flow with ConfirmDialog
    await user.click(within(items[0]!).getByRole("button", { name: "Disconnect" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("Disconnect Claude?");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(disconnectConnectorApp).not.toHaveBeenCalled();

    vi.mocked(disconnectConnectorApp).mockResolvedValueOnce({
      ok: true,
      data: {
        apps: [{ familyId: "fam-fixed", clientName: "n8n", scope: "dossier:write", grantMode: "chosen", profileIds: ["prof-1"] }],
      },
      toast: "App disconnected.",
    });
    await user.click(within(items[0]!).getByRole("button", { name: "Disconnect" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    expect(disconnectConnectorApp).toHaveBeenCalledWith({ familyId: "fam-all" });
    expect(within(screen.getByRole("list", { name: "Connected apps" })).getAllByRole("listitem")).toHaveLength(1);
  });
});
