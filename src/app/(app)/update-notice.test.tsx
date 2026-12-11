import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "@/components/toast";
import { dismissUpdate } from "@/lib/update-actions";

import { SidebarFrame } from "./sidebar-frame";
import { UpdateNotice } from "./update-notice";

vi.mock("@/lib/update-actions", () => ({ dismissUpdate: vi.fn(async () => ({ ok: true, data: null })) }));
vi.mock("@/components/toast", () => ({ toast: vi.fn() }));

const release = { version: "1.6.0", url: "https://github.com/AlienBTw/casefile-jobs/releases/tag/v1.6.0" };
const renderNotice = () =>
  render(
    <aside>
      <UpdateNotice release={release} currentVersion="1.5.0" />
      <div>
        <button type="button">Sign out</button>
      </div>
    </aside>,
  );

beforeEach(() => vi.clearAllMocks());

describe("UpdateNotice", () => {
  it("says a newer release is out, with what's new and how to update", () => {
    renderNotice();
    const notice = screen.getByRole("region", { name: "Casefile Jobs 1.6.0 is out" });
    expect(notice).toHaveTextContent("You have 1.5.0. Update to get its fixes and features.");
    expect(screen.getByRole("link", { name: "What's new (opens in a new tab)" })).toHaveAttribute("href", release.url);
    expect(screen.getByRole("link", { name: "How to update (opens in a new tab)" })).toHaveAttribute("href", "https://github.com/AlienBTw/casefile-jobs/wiki/Upgrading");
  });

  it("offers the download in the desktop app on this computer, and no server guide (#326)", () => {
    render(<UpdateNotice release={release} currentVersion="1.5.0" desktop />);
    const notice = screen.getByRole("region", { name: "Casefile Jobs 1.6.0 is out" });
    expect(notice).toHaveTextContent("You have 1.5.0. Download the new one and install it over this one: your data stays as it is.");
    expect(screen.getByRole("link", { name: "Download 1.6.0 (opens in your browser)" })).toHaveAttribute("href", release.url);
    expect(screen.queryByRole("link", { name: /How to update/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Not now" })).toBeVisible();
  });

  it("offers this computer's installer in the desktop app, with its checksums", () => {
    const base = "https://github.com/AlienBTw/casefile-jobs/releases/download/v1.6.0";
    const windows = render(<UpdateNotice release={release} currentVersion="1.5.0" desktop platform="win32" />);
    expect(screen.getByRole("link", { name: "Download 1.6.0 for Windows (opens in your browser)" })).toHaveAttribute("href", `${base}/Casefile-Jobs-1.6.0-win-x64.exe`);
    expect(screen.getByRole("link", { name: "Checksums (opens in your browser)" })).toHaveAttribute("href", `${base}/SHA256SUMS.txt`);
    windows.unmount();
    render(<UpdateNotice release={release} currentVersion="1.5.0" desktop platform="linux" />);
    expect(screen.getByRole("link", { name: "Download 1.6.0 (AppImage) (opens in your browser)" })).toHaveAttribute("href", `${base}/Casefile-Jobs-1.6.0-linux-x86_64.AppImage`);
    expect(screen.getByRole("link", { name: ".deb (opens in your browser)" })).toHaveAttribute("href", `${base}/Casefile-Jobs-1.6.0-linux-amd64.deb`);
  });

  it("gives a server the Docker command to copy, and the desktop app none", async () => {
    const user = userEvent.setup();
    const server = renderNotice();
    expect(screen.getByText("docker compose pull && docker compose up -d")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Copy the Docker update command" }));
    expect(toast).toHaveBeenCalled();
    server.unmount();
    render(<UpdateNotice release={release} currentVersion="1.5.0" desktop />);
    expect(screen.queryByText("docker compose pull && docker compose up -d")).toBeNull();
  });

  it("shows what's new in the release when its notes are known", async () => {
    const user = userEvent.setup();
    render(<UpdateNotice release={{ ...release, notes: "- Faster search" }} currentVersion="1.5.0" />);
    await user.click(screen.getByText("What's new in 1.6.0"));
    expect(screen.getByText("- Faster search")).toBeVisible();
  });

  it("goes with Not now, until the next release, and focus moves on", async () => {
    const user = userEvent.setup();
    renderNotice();
    await user.click(screen.getByRole("button", { name: "Not now" }));
    expect(dismissUpdate).toHaveBeenCalledWith({ version: "1.6.0" });
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toHaveFocus();
  });

  it("comes back when that isn't saved", async () => {
    const user = userEvent.setup();
    vi.mocked(dismissUpdate).mockResolvedValueOnce({ ok: false, error: "You seem to be offline." });
    renderNotice();
    await user.click(screen.getByRole("button", { name: "Not now" }));
    expect(toast).toHaveBeenCalledWith("You seem to be offline.");
    expect(screen.getByRole("region", { name: "Casefile Jobs 1.6.0 is out" })).toBeInTheDocument();
  });

  it("is an icon with a dot in the collapsed sidebar, which opens it on the notice", async () => {
    const user = userEvent.setup();
    render(
      <SidebarFrame initialCollapsed brand={<span>Casefile Jobs</span>}>
        <UpdateNotice release={release} currentVersion="1.5.0" />
      </SidebarFrame>,
    );
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Casefile Jobs 1.6.0 is out" }));
    expect(screen.getByRole("button", { name: "Collapse sidebar" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Casefile Jobs 1.6.0 is out" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "What's new (opens in a new tab)" })).toHaveFocus();
    expect(document.cookie).toContain("dossier_sidebar=expanded");
    document.cookie = "dossier_sidebar=; max-age=0; path=/";
  });
});
