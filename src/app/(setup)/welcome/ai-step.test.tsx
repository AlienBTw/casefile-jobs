import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { DesktopProvider } from "@/components/desktop-context";

import { connectAi, connectedAiApps } from "./actions";
import { AiStep } from "./ai-step";
import { APPS_CHECK_MS } from "./ai-tool-panel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("./actions", () => ({ connectAi: vi.fn(), findLocalAi: vi.fn(), connectedAiApps: vi.fn() }));
vi.mock("../../(app)/settings/actions", () => ({ saveAiProvider: vi.fn() }));
vi.mock("@/components/toast", () => ({ toastResult: (result: unknown) => result }));

describe("the setup guide's AI step (E21-2)", () => {
  it("sends an account without the guide's models to Settings, where its key is saved and its models are listed", async () => {
    vi.mocked(connectAi).mockResolvedValue({
      ok: true,
      data: { connected: false, kind: "model", message: "Your OpenAI account doesn't offer the models Casefile Jobs uses: gpt-6.1-terra or gpt-6-luna." },
    });
    const user = userEvent.setup();
    render(<AiStep current={{ usable: false, name: "", model: "", choice: "openai", fromEnv: false }} />);
    await user.type(screen.getByLabelText("OpenAI API key"), "sk-test");
    await user.click(screen.getByRole("button", { name: "Check it" }));

    expect(await screen.findByText(/doesn't offer the models Casefile Jobs uses/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings → AI provider" })).toHaveAttribute("href", "/settings?section=ai");
    expect(screen.getByRole("status")).toHaveTextContent("where your key is already saved");
  });

  it("doesn't offer an AI tool of your own on a server", () => {
    render(<AiStep current={{ usable: false, name: "", model: "", choice: null, fromEnv: false }} />);
    expect(screen.queryByRole("radio", { name: /An AI tool you already have/ })).not.toBeInTheDocument();
  });

  it("in the desktop app gives the chosen tool's commands and says once an app has connected", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(connectedAiApps).mockResolvedValue({ ok: true, data: ["Claude Code"] });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(
      <DesktopProvider desktop>
        <AiStep current={{ usable: false, name: "", model: "", choice: null, fromEnv: false }} tool={{ address: "http://127.0.0.1:4000/api/mcp", apps: [] }} />
      </DesktopProvider>,
    );
    await user.click(screen.getByRole("radio", { name: /An AI tool you already have/ }));
    expect(screen.getByText("claude mcp add --transport http --scope user casefile-jobs http://127.0.0.1:4000/api/mcp")).toBeInTheDocument();
    expect(screen.getByText("claude mcp login casefile-jobs")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Waiting for a tool to connect");

    await user.click(screen.getByRole("radio", { name: /^opencode/ }));
    expect(screen.getByText("opencode mcp add casefile-jobs --url http://127.0.0.1:4000/api/mcp")).toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(APPS_CHECK_MS));
    expect(screen.getByRole("status")).toHaveTextContent("Connected: Claude Code.");
    vi.useRealTimers();
  });
});
