"use client";

import Link from "next/link";
import { Dialog } from "radix-ui";

import { CopyableCodeBlock } from "@/components/copyable-code-block";
import { buttonClassName } from "@/components/ui/button";
import type { LocalHandoff } from "@/lib/connector/handoff";

/**
 * The desktop app's hand-off (#221): claude.ai can't reach this computer, so
 * the ready prompt is shown, to paste into the AI tool the user connected.
 */
export function AiToolPromptDialog({ handoff, onClose }: { handoff: LocalHandoff | null; onClose: () => void }) {
  return (
    <Dialog.Root open={handoff !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-32px)] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-dialog border border-line-popover bg-card p-6 shadow-menu"
        >
          <Dialog.Title className="font-serif text-[22px] leading-tight">Ask your AI tool</Dialog.Title>
          {handoff && !handoff.connected && (
            <p className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
              No app is connected yet. Connect one in{" "}
              <Link href="/settings?section=connector" className="font-medium underline underline-offset-2">
                Settings → MCP connector
              </Link>{" "}
              first.
            </p>
          )}
          <p className="text-sm text-muted">
            {handoff?.connected ? "Paste it into the AI tool you connected (Claude Code, Antigravity, opencode...)." : "Then paste this into it."}
          </p>
          {handoff && <CopyableCodeBlock code={handoff.prompt} copyLabel="Copy prompt" toastMessage="Prompt copied." />}
          {handoff && (
            <p className="text-sm text-muted">
              {handoff.kind === "score" ? "When it's done, reload Positions to see the score." : "When it's done, it appears under Applications as a Draft."}
            </p>
          )}
          <div className="mt-2 flex justify-end">
            <Dialog.Close className={buttonClassName("secondary", "sm")}>Close</Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
