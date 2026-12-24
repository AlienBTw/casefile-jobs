import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { AtsReadinessReport } from "@/lib/ats-readiness";

import { AtsReadinessPanel } from "./ats-readiness-panel";

vi.mock("next/link", () => ({
  default: (props: React.ComponentProps<"a">) => <a {...props} />,
}));

const sampleReport: AtsReadinessReport = {
  status: "needs-attention",
  passedCount: 2,
  warningCount: 2,
  errorCount: 0,
  infoCount: 1,
  findings: [
    {
      id: "layout-split",
      category: "layout",
      severity: "warning",
      title: "Multi-column sidebar layout",
      explanation: "Sidebars can scramble text extraction.",
      fix: "Turn on ATS-safe single-column mode.",
    },
    {
      id: "keywords-missing-supported",
      category: "keywords",
      severity: "warning",
      title: "1 profile-supported keyword missing from resume",
      explanation: "Your profile supports TypeScript.",
      fix: "Mirror TypeScript where relevant.",
    },
    {
      id: "acronyms-counterpart",
      category: "acronyms",
      severity: "info",
      title: "1 acronym missing counterpart",
      explanation: "SEO appears without Search Engine Optimization.",
      fix: "Write Search Engine Optimization (SEO) once.",
    },
    {
      id: "contact-complete",
      category: "contact",
      severity: "pass",
      title: "Contact details are ATS-parseable",
      explanation: "Name, email, phone, and location are present.",
      fix: "No action needed.",
    },
    {
      id: "headings-standard",
      category: "headings",
      severity: "pass",
      title: "Standard ATS section headings",
      explanation: "All headings are standard.",
      fix: "No action needed.",
    },
  ],
  acronyms: [{ acronym: "SEO", longForm: "Search Engine Optimization", missing: "long-form" }],
  keywords: {
    targetLabel: "Frontend Engineer",
    matched: [{ term: "React", matched: true, supportedByProfile: true }],
    missingSupported: [{ term: "TypeScript", matched: false, supportedByProfile: true }],
    missingUnsupported: [{ term: "Kubernetes", matched: false, supportedByProfile: false }],
    percent: 33,
    total: 3,
  },
};

describe("AtsReadinessPanel", () => {
  it("renders explicit loading state with polite status", () => {
    render(<AtsReadinessPanel report={null} loading />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-busy", "true");
    expect(status).toHaveTextContent("Checking ATS readiness…");
  });

  it("renders explicit error state with keyboard-accessible retry", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(<AtsReadinessPanel report={null} error="Could not evaluate resume." onRetry={onRetry} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("ATS readiness check failed");
    expect(alert).toHaveTextContent("Could not evaluate resume.");
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    await user.keyboard("{Enter}");
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("renders explicit empty state with profile link", () => {
    render(<AtsReadinessPanel report={null} empty emptyActionHref="/profile" emptyActionLabel="Go to profile" />);
    expect(screen.getByRole("heading", { name: "ATS readiness" })).toBeInTheDocument();
    expect(screen.getByText(/Add your contact details and experience/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to profile" })).toHaveAttribute("href", "/profile");
  });

  it("shows no score when there is nothing to compare", () => {
    const keywords = { targetLabel: "Role", matched: [], missingSupported: [], missingUnsupported: [], percent: 0, total: 0 };
    render(<AtsReadinessPanel report={{ ...sampleReport, keywords }} />);
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByText(/0\/0/)).not.toBeInTheDocument();
    expect(screen.getByText(/No target skill keywords extracted yet/)).toBeInTheDocument();
  });

  it("displays findings, acronym hints, and keyword coverage, and filters via keyboard", async () => {
    const user = userEvent.setup();
    const onAtsModeChange = vi.fn();
    render(
      <AtsReadinessPanel
        report={sampleReport}
        atsMode={false}
        onAtsModeChange={onAtsModeChange}
      />,
    );

    expect(screen.getByText("Needs attention")).toBeInTheDocument();
    expect(screen.getByText(/2 passed · 2 warnings · 0 errors · 1 tip · Local check \(no AI calls\)/)).toBeInTheDocument();

    const list = screen.getByRole("list", { name: "ATS readiness findings" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    expect(screen.getByText("Multi-column sidebar layout")).toBeInTheDocument();
    expect(screen.getByText(/Turn on ATS-safe single-column mode\./)).toBeInTheDocument();

    // Keyword progressbar & truthfulness buckets
    const progress = screen.getByRole("progressbar", { name: "Keyword coverage for Frontend Engineer" });
    expect(progress).toHaveAttribute("aria-valuenow", "33");
    expect(screen.getByText("Matched in resume (1)")).toBeInTheDocument();
    expect(screen.getByText("Missing — supported by your profile (1)")).toBeInTheDocument();
    expect(screen.getByText("Not in your profile (1 gap)")).toBeInTheDocument();
    expect(screen.getByText("SEO — add “Search Engine Optimization”")).toBeInTheDocument();

    // Keyboard navigation: toggle ATS-safe switch with Space, filter findings with Enter
    const toggle = screen.getByRole("switch", { name: "ATS-safe single-column mode" });
    toggle.focus();
    await user.keyboard(" ");
    expect(onAtsModeChange).toHaveBeenCalledWith(true);

    const actionChip = screen.getByRole("button", { name: "Needs action (3)" });
    actionChip.focus();
    await user.keyboard("{Enter}");
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);

    const passedChip = screen.getByRole("button", { name: "Passed (2)" });
    await user.click(passedChip);
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  });
});
