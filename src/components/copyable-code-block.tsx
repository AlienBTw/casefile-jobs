"use client";

import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/copy-text";

/** A command, config or prompt to copy, with its Copy button. */
export function CopyableCodeBlock({
  code,
  copyLabel = "Copy",
  toastMessage = "Copied to clipboard.",
}: {
  code: string;
  copyLabel?: string;
  toastMessage?: string;
}) {
  const handleCopy = async () => {
    const ok = await copyText(code);
    toast(ok ? toastMessage : "Couldn't copy — select the text and copy it.");
  };

  return (
    <div className="flex flex-wrap items-start gap-3">
      <pre className="min-w-0 flex-1 overflow-x-auto rounded-control border border-line-input bg-input px-3 py-2 font-mono text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere]">
        <code>{code}</code>
      </pre>
      <Button variant="secondary" size="sm" className="min-h-6 min-w-6" aria-label={copyLabel} onClick={() => void handleCopy()}>
        Copy
      </Button>
    </div>
  );
}
