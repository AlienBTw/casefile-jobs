import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { AtsFinding } from "@/lib/ats-readiness";

import { AtsInlineBanner, AtsUnitBadge } from "./ats-inline-hint";

vi.mock("next/link", () => ({
  default: (props: React.ComponentProps<"a">) => <a {...props} />,
}));

const sampleFindings: AtsFinding[] = [
  {
    id: "contact-missing-email",
    category: "contact",
    severity: "error",
    title: "Missing email address",
    explanation: "ATS parsers require an email address.",
    fix: "Add a reachable email address in Profile → Basics.",
  },
  {
    id: "contact-missing-phone",
    category: "contact",
    severity: "warning",
    title: "Phone number is missing",
    explanation: "Many ATS forms auto-populate a phone field.",
    fix: "Add a phone number with country code.",
  },
  {
    id: "headings-standard",
    category: "headings",
    severity: "pass",
    title: "Standard ATS section headings",
    explanation: "Recognized headings.",
    fix: "No action needed.",
  },
];

describe("AtsInlineBanner & AtsUnitBadge", () => {
  it("renders nothing when there are no actionable findings", () => {
    const { container } = render(
      <AtsInlineBanner findings={[sampleFindings[2]]} contextLabel="Headings" />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders actionable findings with severity badges, fixes, and keyboard actions", async () => {
    const user = userEvent.setup();
    const onOpenSummary = vi.fn();
    render(
      <AtsInlineBanner
        findings={sampleFindings}
        contextLabel="Basics"
        onOpenSummary={onOpenSummary}
        summaryHref="/resume?panel=ats"
      />,
    );

    const region = screen.getByRole("region", { name: "ATS suggestions for Basics" });
    expect(region).toHaveTextContent("ATS 2 notes");
    expect(region).toHaveTextContent("Missing email address");
    expect(region).toHaveTextContent("Phone number is missing");
    expect(region).not.toHaveTextContent("Standard ATS section headings");

    const summaryBtn = screen.getByRole("button", { name: "Open ATS summary" });
    summaryBtn.focus();
    await user.keyboard("{Enter}");
    expect(onOpenSummary).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Open ATS summary" })).toHaveAttribute("href", "/resume?panel=ats");
  });

  it("opens and closes AtsUnitBadge popover via keyboard", async () => {
    const user = userEvent.setup();
    render(<AtsUnitBadge findings={[sampleFindings[0]]} unitLabel="Summary" />);
    const trigger = screen.getByRole("button", { name: "ATS suggestion for Summary" });
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByText("ATS check · Summary")).toBeInTheDocument();
    expect(screen.getByText("Missing email address")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByText("ATS check · Summary")).not.toBeInTheDocument();
  });
});
