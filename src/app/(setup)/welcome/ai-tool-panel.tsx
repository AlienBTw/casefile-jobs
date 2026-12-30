"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { CopyableCodeBlock } from "@/components/copyable-code-block";
import { Card } from "@/components/ui/card";
import { ANTIGRAVITY_CONFIG_FILE, antigravityConfig, CLAUDE_CODE_LOGIN, claudeCodeAdd, CODEX_LOGIN, codexAdd, OPENCODE_LOGIN, opencodeAdd } from "@/lib/connector/clients";
import { AI_TOOLS, type AiToolId } from "@/lib/setup/ai-choices";

import { connectedAiApps } from "./actions";
import { ChoiceCards } from "./choice-cards";

/** What the desktop app's "An AI tool you already have" starts from: the connector's address and the apps connected. */
export type AiToolView = { address: string; apps: string[] };

/** How often the status is checked again while the step is open. */
export const APPS_CHECK_MS = 3000;

function commandsFor(tool: AiToolId, address: string): { how: string; code: string; label: string }[] {
  const run = (code: string) => ({ how: "Run this in your terminal:", code, label: "Copy command" });
  const signIn = (code: string) => ({ how: "Then sign in:", code, label: "Copy sign-in command" });
  switch (tool) {
    case "claude-code":
      return [run(claudeCodeAdd(address)), signIn(CLAUDE_CODE_LOGIN)];
    case "opencode":
      return [run(opencodeAdd(address)), signIn(OPENCODE_LOGIN)];
    case "codex":
      return [run(codexAdd(address)), signIn(CODEX_LOGIN)];
    case "antigravity":
      return [{ how: `Add this to ${ANTIGRAVITY_CONFIG_FILE}:`, code: antigravityConfig(address), label: "Copy config" }];
    case "other":
      return [{ how: "Add this address as an MCP server in the app (Streamable HTTP, with OAuth):", code: address, label: "Copy address" }];
  }
}

/**
 * The AI step's panel for an MCP app: which one, the command or config to
 * copy, and whether one is connected yet, checked again while it's open.
 */
export function AiToolPanel({ view }: { view: AiToolView }) {
  const router = useRouter();
  const [tool, setTool] = useState<AiToolId>("claude-code");
  const [apps, setApps] = useState(view.apps);
  const connected = [...new Set(apps)].join(", ");

  useEffect(() => {
    let open = true;
    let known = view.apps.join("\n");
    const timer = setInterval(() => {
      void connectedAiApps({}).then((result) => {
        if (!open || !result.ok) return;
        const next = result.data.join("\n");
        if (next === known) return;
        known = next;
        setApps(result.data);
        // The step is done, or isn't any more: Continue follows.
        router.refresh();
      });
    }, APPS_CHECK_MS);
    return () => {
      open = false;
      clearInterval(timer);
    };
    // The first props only: the panel keeps its own list from there.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lead font-medium">Which one?</h2>
      <ChoiceCards label="Pick a tool" options={AI_TOOLS} value={tool} onChange={setTool} />
      <Card className="flex flex-col gap-4 text-sm">
        {commandsFor(tool, view.address).map((step) => (
          <div key={step.code} className="flex flex-col gap-2">
            <p>{step.how}</p>
            <CopyableCodeBlock code={step.code} copyLabel={step.label} />
          </div>
        ))}
        <p>When it asks to connect, this window asks you to allow it.</p>
        <p className="text-muted">
          You ask the tool, and it scores and writes into Casefile Jobs. The app&apos;s own buttons and the job agent&apos;s automatic scoring and
          drafting still need an AI provider.
        </p>
        <p role="status" className={connected ? "font-medium text-success" : "text-muted"}>
          {connected ? `Connected: ${connected}.` : "Waiting for a tool to connect…"}
        </p>
      </Card>
    </section>
  );
}
