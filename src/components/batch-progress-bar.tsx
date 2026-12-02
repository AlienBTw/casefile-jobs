"use client";

import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import type { BatchView } from "@/lib/ai/batch/runner";
import { cn } from "@/lib/cn";

type Props = {
  batch: BatchView;
  stepText?: string | null;
  onCancel: () => void;
  onRetryFailed: () => void;
  onDismiss: () => void;
};

const ACTIVE_STATUSES = new Set(["QUEUED", "SUBMITTED", "RUNNING"]);

export function BatchProgressBar({ batch, stepText, onCancel, onRetryFailed, onDismiss }: Props) {
  const [showFailures, setShowFailures] = useState(false);
  const [cancellingBatchId, setCancellingBatchId] = useState<string | null>(null);

  const active = ACTIVE_STATUSES.has(batch.status);
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (!active && cancellingBatchId !== null) setCancellingBatchId(null);
  }

  const cancelling = active && cancellingBatchId === batch.id;
  const completed = batch.succeeded + batch.failed;
  const pct = batch.total > 0 ? Math.min(100, Math.round((completed / batch.total) * 100)) : 0;
  const failedItems = batch.items.filter((item) => item.status === "FAILED" || item.status === "CANCELLED");

  const title = batch.kind === "score" ? "Batch scoring" : "Batch draft preparation";
  const modeLabel =
    batch.mode === "cloud_batch"
      ? `${batch.provider} Batch API (50% off, async · up to 24h)`
      : `Concurrency queue (${batch.concurrency} at a time)`;

  const statusLine = active
    ? stepText || (batch.status === "SUBMITTED" ? `Waiting for ${batch.provider} Batch API…` : `Processing ${completed} of ${batch.total}…`)
    : batch.status === "DONE"
      ? `Finished ${batch.succeeded} of ${batch.total}.`
      : batch.status === "PARTIAL"
        ? `Finished ${batch.succeeded} of ${batch.total} (${batch.failed} failed). Successful items were saved.`
        : batch.status === "CANCELLED"
          ? `Cancelled (${batch.succeeded} succeeded before cancellation).`
          : batch.error || `Failed (${batch.failed} of ${batch.total} failed).`;

  return (
    <section
      aria-label={title}
      className="mx-5 my-2 flex flex-col gap-2.5 rounded-card border border-line-card bg-card px-4 py-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <span className="font-medium">{title}</span>
            <span className="text-label text-muted">{modeLabel}</span>
          </div>
          <p aria-live="polite" className="text-label text-muted">
            {statusLine}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="tabular-nums text-label text-muted">
            {completed} / {batch.total}
            {batch.failed > 0 ? ` (${batch.failed} failed)` : ""}
          </span>
          {active ? (
            <Button
              variant="secondary"
              size="sm"
              aria-disabled={cancelling || undefined}
              onClick={() => {
                if (cancelling) return;
                setCancellingBatchId(batch.id);
                onCancel();
              }}
            >
              {cancelling ? "Cancelling…" : "Cancel"}
            </Button>
          ) : (
            <>
              {failedItems.length > 0 && (
                <Button variant="secondary" size="sm" onClick={onRetryFailed}>
                  Retry failed ({failedItems.length})
                </Button>
              )}
              <Button variant="text" size="sm" onClick={onDismiss}>
                Dismiss
              </Button>
            </>
          )}
        </div>
      </div>

      <div
        role="progressbar"
        aria-label={`${title} progress`}
        aria-valuemin={0}
        aria-valuemax={batch.total}
        aria-valuenow={completed}
        className="h-1.5 w-full overflow-hidden rounded-full bg-input"
      >
        <div
          className={cn(
            "h-full transition-all duration-300",
            batch.status === "FAILED" || batch.status === "CANCELLED"
              ? "bg-warning"
              : batch.failed > 0
                ? "bg-warning"
                : "bg-primary",
          )}
          style={{ width: `${active && pct === 0 ? 6 : pct}%` }}
        />
      </div>

      {batch.kind === "tailor" && batch.succeeded > 0 && !active && (
        <p className="text-label text-muted">
          Prepared {batch.succeeded} {batch.succeeded === 1 ? "draft" : "drafts"} for review in{" "}
          <Link href="/applications" className="underline underline-offset-2">
            Applications
          </Link>
          . Nothing was sent.
        </p>
      )}

      {failedItems.length > 0 && !active && (
        <div className="flex flex-col gap-1.5 border-t border-line pt-2">
          <button
            type="button"
            aria-expanded={showFailures}
            className="self-start text-label font-medium text-muted underline underline-offset-2 hover:text-ink"
            onClick={() => setShowFailures((open) => !open)}
          >
            {showFailures ? "Hide item details" : `Show ${failedItems.length} failed/cancelled ${failedItems.length === 1 ? "item" : "items"}`}
          </button>
          {showFailures && (
            <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto text-label text-muted">
              {failedItems.map((item) => (
                <li key={item.id} className="flex flex-wrap justify-between gap-2">
                  <span className="font-medium text-ink">{item.label}</span>
                  <span>{item.error ?? "Failed"}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
