import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { BatchProgressBar } from "@/components/batch-progress-bar";
import type { BatchView } from "@/lib/ai/batch/runner";

const baseBatch: BatchView = {
  id: "batch-1",
  kind: "score",
  provider: "ANTHROPIC",
  mode: "cloud_batch",
  concurrency: 1,
  status: "SUBMITTED",
  total: 10,
  succeeded: 4,
  failed: 0,
  jobId: "job-1",
  error: null,
  createdAt: "2026-12-02T10:00:00.000Z",
  finishedAt: null,
  items: [],
};

describe("BatchProgressBar", () => {
  it("shows live progress, mode, and cancel button while active", async () => {
    const onCancel = vi.fn();
    render(
      <BatchProgressBar
        batch={baseBatch}
        stepText="Waiting for ANTHROPIC Batch API"
        onCancel={onCancel}
        onRetryFailed={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.getByText("Batch scoring")).toBeInTheDocument();
    expect(screen.getByText(/ANTHROPIC Batch API \(50% off/)).toBeInTheDocument();
    expect(screen.getByText("4 / 10")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "4");

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("shows partial failure summary, expandable item errors, and Retry failed", async () => {
    const onRetryFailed = vi.fn();
    const onDismiss = vi.fn();
    const partial: BatchView = {
      ...baseBatch,
      kind: "tailor",
      mode: "queue",
      concurrency: 2,
      status: "PARTIAL",
      total: 3,
      succeeded: 2,
      failed: 1,
      finishedAt: "2026-12-02T10:05:00.000Z",
      items: [
        { id: "i1", itemKey: "k1", label: "Role A · Acme", status: "SUCCEEDED", attempts: 1, error: null, result: { applicationId: "app-1" } },
        { id: "i2", itemKey: "k2", label: "Role B · Beta", status: "SUCCEEDED", attempts: 1, error: null, result: { applicationId: "app-2" } },
        { id: "i3", itemKey: "k3", label: "Role C · Gamma", status: "FAILED", attempts: 3, error: "The model took too long to answer.", result: null },
      ],
    };

    render(<BatchProgressBar batch={partial} onCancel={vi.fn()} onRetryFailed={onRetryFailed} onDismiss={onDismiss} />);

    expect(screen.getByText(/Finished 2 of 3 \(1 failed\)/)).toBeInTheDocument();
    expect(screen.getByText(/Prepared 2 drafts for review/)).toBeInTheDocument();

    const toggle = screen.getByRole("button", { name: /Show 1 failed\/cancelled item/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Role C · Gamma")).toBeInTheDocument();
    expect(screen.getByText("The model took too long to answer.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Retry failed (1)" }));
    expect(onRetryFailed).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("re-enables Cancel button after cancelling and retrying the same batch id", async () => {
    const onCancel = vi.fn();
    const onRetryFailed = vi.fn();
    const { rerender } = render(
      <BatchProgressBar batch={baseBatch} onCancel={onCancel} onRetryFailed={onRetryFailed} onDismiss={vi.fn()} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Cancelling…" })).toHaveAttribute("aria-disabled", "true");

    rerender(
      <BatchProgressBar
        batch={{
          ...baseBatch,
          status: "CANCELLED",
          finishedAt: "2026-12-02T10:02:00.000Z",
          items: [{ id: "i1", itemKey: "k1", label: "Role A", status: "CANCELLED", attempts: 0, error: "Cancelled.", result: null }],
        }}
        onCancel={onCancel}
        onRetryFailed={onRetryFailed}
        onDismiss={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry failed (1)" }));
    expect(onRetryFailed).toHaveBeenCalledTimes(1);

    rerender(
      <BatchProgressBar
        batch={{ ...baseBatch, status: "QUEUED", finishedAt: null }}
        onCancel={onCancel}
        onRetryFailed={onRetryFailed}
        onDismiss={vi.fn()}
      />,
    );
    const cancelBtn = screen.getByRole("button", { name: "Cancel" });
    expect(cancelBtn).not.toHaveAttribute("aria-disabled", "true");
    await userEvent.click(cancelBtn);
    expect(onCancel).toHaveBeenCalledTimes(2);
  });
});
