import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportedProfile } from "@/lib/profile-import";
import type { ImportMarks } from "@/lib/profile-import-apply";

import { applyProposal, discardProposal } from "../actions";

import { ProfileProposalReview } from "./profile-proposal";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => null }));
vi.mock("../actions", () => ({
  applyProposal: vi.fn(async () => ({ ok: true, data: null })),
  discardProposal: vi.fn(async () => ({ ok: true, data: null })),
}));

const profile: ImportedProfile = {
  basics: { city: "Utrecht" },
  links: [],
  skills: [{ name: "Figma", found: true }],
  languages: [],
  experience: [
    { role: "Designer", company: "Acme", location: "", descriptor: "", volunteering: false, bullets: "Shipped payouts", skills: [], startYear: 2021, startMonth: null, endYear: null, endMonth: null, current: true, unverified: [] },
  ],
  projects: [],
  education: [],
  certifications: [],
  publications: [],
  references: [],
  leftOut: [],
  levels: null,
};
const marks: ImportMarks = {
  basics: { city: { status: "new" } },
  links: [],
  skills: [{ status: "same" }],
  languages: [],
  experience: [{ status: "changes", what: ["the lines under it"] }],
  projects: [],
  education: [],
  certifications: [],
  publications: [],
  references: [],
};
const proposal = { id: "prop-1", profileId: "p1", profileName: "", profile };

beforeEach(() => vi.clearAllMocks());

describe("ProfileProposalReview", () => {
  it("says what's new, there already and changed, offers no Replace, and adds", async () => {
    const user = userEvent.setup();
    render(<ProfileProposalReview proposal={proposal} marks={marks} />);
    expect(screen.getByText("Utrecht")).toHaveTextContent("New");
    expect(screen.getByText("Figma")).toHaveTextContent("Already there");
    expect(screen.getByText("Designer · Acme")).toHaveTextContent("Changes the lines under it");
    expect(screen.queryByRole("button", { name: /Replace/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add to my profile" }));
    expect(applyProposal).toHaveBeenCalledWith({ proposalId: "prop-1" });
    expect(router.push).toHaveBeenCalledWith("/profile?profile=p1");
  });

  it("says a link past the limit won't be added, and what all profiles share", () => {
    const linked = { ...profile, links: [{ label: "Blog", url: "https://blog.example.com" }] };
    render(<ProfileProposalReview proposal={{ ...proposal, profile: linked }} marks={{ ...marks, links: [{ status: "full" }] }} />);
    expect(screen.getByText("https://blog.example.com")).toHaveTextContent("Won't be added");
    expect(screen.getByText(/Contact details, links and languages\s+are shared by all your profiles/)).toBeInTheDocument();
  });

  it("discards", async () => {
    const user = userEvent.setup();
    render(<ProfileProposalReview proposal={proposal} marks={marks} />);
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(discardProposal).toHaveBeenCalledWith({ proposalId: "prop-1" });
    expect(applyProposal).not.toHaveBeenCalled();
  });

  it("shows entries as they will be, and which lines are new", () => {
    const shown = { ...profile, experience: [{ ...profile.experience[0]!, startMonth: 3, bullets: "Led research\nShipped payouts" }] };
    render(<ProfileProposalReview proposal={proposal} marks={{ ...marks, shown, experience: [{ status: "changes", what: ["the lines under it"], added: ["Shipped payouts"] }] }} />);
    expect(screen.getByText("Mar 2021 – Present", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("Shipped payouts")).toHaveTextContent("New");
    expect(screen.getByText("Led research")).not.toHaveTextContent("New");
  });

  it("wraps a long unbroken string", () => {
    render(<ProfileProposalReview proposal={proposal} marks={marks} />);
    expect(screen.getByText("Utrecht").closest("[class*='overflow-wrap:anywhere']")).not.toBeNull();
  });

  it("only offers to dismiss a proposal with nothing new", async () => {
    const user = userEvent.setup();
    const same: ImportMarks = { ...marks, basics: { city: { status: "same" } }, experience: [{ status: "same" }] };
    render(<ProfileProposalReview proposal={proposal} marks={same} needsLevels />);
    expect(screen.getByRole("status")).toHaveTextContent("nothing to add");
    expect(screen.queryByRole("button", { name: "Add to my profile" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(discardProposal).toHaveBeenCalledWith({ proposalId: "prop-1" });
    expect(applyProposal).not.toHaveBeenCalled();
  });

  it("says when the proposal is gone", () => {
    render(<ProfileProposalReview proposal={null} />);
    expect(screen.getByRole("status")).toHaveTextContent("no longer waiting");
    expect(screen.queryByRole("button", { name: "Add to my profile" })).not.toBeInTheDocument();
  });
});
