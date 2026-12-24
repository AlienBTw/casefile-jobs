import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { setAtsMode } from "@/app/(app)/actions";
import { toast } from "@/components/toast";
import { demoProfile, demoResumeUnits } from "@/lib/demo-profile";
import { DEFAULT_SECTION_LAYOUT } from "@/lib/resume-sections";
import { BUILT_IN_THEMES } from "@/lib/themes";

import { addMemberToGroup, putBackInGroup, removeMemberFromGroup, setGroupFitToPage } from "../actions";
import { GroupDetail } from "./group-detail";

vi.mock("@/app/(app)/actions", () => ({ setAtsMode: vi.fn(async () => ({ ok: true, data: null })) }));
vi.mock("../actions", () => ({
  addMemberToGroup: vi.fn(async () => ({ ok: true, data: { previousGroupResumeId: null } })),
  deleteGroup: vi.fn(async () => ({ ok: true, data: { detachedDrafts: 1, preservedSent: 1 } })),
  leaveOutGroupUnit: vi.fn(async () => ({ ok: true, data: { index: 0 } })),
  putBackGroupTrimmed: vi.fn(async () => ({ ok: true, data: null })),
  putBackInGroup: vi.fn(async () => ({ ok: true, data: null })),
  removeMemberFromGroup: vi.fn(async () => ({ ok: true, data: { previousGroupResumeId: "grp-1", groupName: "Junior AI Engineer" } })),
  renameGroup: vi.fn(async () => ({ ok: true, data: null })),
  restoreGroupVersion: vi.fn(async () => ({ ok: true, data: null })),
  saveGroupUnit: vi.fn(async ({ text }: { text: string }) => ({ ok: true, data: { text } })),
  setGroupFitToPage: vi.fn(async () => ({ ok: true, data: null })),
  setGroupFollowThemeLayout: vi.fn(async () => ({ ok: true, data: null })),
  setGroupShowPhoto: vi.fn(async () => ({ ok: true, data: null })),
  setGroupTheme: vi.fn(async () => ({ ok: true, data: null })),
  startTailoringGroup: vi.fn(async () => ({ ok: true, data: "job-1" })),
}));
vi.mock("@/components/toast", () => ({ toast: vi.fn(), toastResult: (r: unknown) => r }));
vi.mock("@/hooks/use-job", () => ({ useJob: () => null }));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/groups/grp-1" }));

beforeEach(() => {
  vi.mocked(toast).mockReset();
  vi.mocked(removeMemberFromGroup).mockClear();
  vi.mocked(addMemberToGroup).mockClear();
  vi.mocked(setGroupFitToPage).mockClear();
});

describe("GroupDetail", () => {
  const props = {
    group: {
      id: "grp-1",
      name: "Junior AI Engineer",
      profileName: "AI",
      units: demoResumeUnits(),
      trimmed: null,
      theme: BUILT_IN_THEMES[0],
      baseThemeId: BUILT_IN_THEMES[0].id,
      language: "English",
      followThemeLayout: false,
      showPhoto: null,
      fitToPage: false,
    },
    liveMembers: [
      { id: "app-1", role: "Junior AI Engineer", company: "Acme AI", location: "Berlin", status: "DRAFT" as const },
    ],
    frozenMembers: [
      { id: "app-2", role: "Junior AI Engineer", company: "Globex Robotics", location: "Munich", status: "SENT" as const, sentAt: "2026-11-20T10:00:00.000Z" },
    ],
    suggestions: [
      {
        offer: { id: "post-1", kind: "posting" as const, title: "Junior GenAI Engineer", company: "Initech Labs", place: "Amsterdam", profileId: "p1", skills: ["Python"], requirements: [] },
        score: 0.86,
        sharedSkills: ["Python"],
        reason: "Shared requirements: Python",
      },
    ],
    availableDrafts: [{ id: "app-3", label: "AI Engineer · Northwind" }],
    profile: demoProfile(),
    paper: "A4" as const,
    sections: DEFAULT_SECTION_LAYOUT,
    themes: BUILT_IN_THEMES,
    versions: [],
    aiReady: true,
    tailoringJobId: null,
  };

  it("displays live members, frozen snapshots, cross-company suggestions, and allows removing a draft with undo", async () => {
    const user = userEvent.setup();
    render(<GroupDetail {...props} />);

    expect(screen.getByText("Acme AI · Berlin · Draft")).toBeInTheDocument();
    expect(screen.getByText("Live")).toBeInTheDocument();
    expect(screen.getByText("Frozen snapshot")).toBeInTheDocument();
    expect(screen.getByText(/Globex Robotics · Munich · Sent/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start with group resume" })).toHaveAttribute(
      "href",
      "/new?posting=post-1&group=grp-1",
    );

    await user.click(screen.getByRole("button", { name: "Remove from group: Junior AI Engineer · Acme AI" }));
    expect(removeMemberFromGroup).toHaveBeenCalledWith({ applicationId: "app-1" });
    expect(toast).toHaveBeenCalledWith(
      expect.stringContaining("kept its own editable copy"),
      expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) }),
    );
    // Undo goes through the call that refuses to drop an edited copy.
    vi.mocked(toast).mock.calls.at(-1)![1]!.action!.onClick();
    await waitFor(() => expect(putBackInGroup).toHaveBeenCalledWith({ groupResumeId: "grp-1", applicationId: "app-1" }));
    expect(addMemberToGroup).not.toHaveBeenCalled();
  });

  it("counts the agent drafts waiting for review that use the resume", () => {
    render(<GroupDetail {...props} waitingCount={2} />);
    expect(screen.getByText(/also used by 2 agent drafts waiting for your review/)).toBeInTheDocument();
  });

  it("renders Shared resume tab with Fit to one page toggle", async () => {
    const user = userEvent.setup();
    render(<GroupDetail {...props} initialTab="resume" />);
    const toggle = screen.getByRole("switch", { name: "Fit to one page" });
    await user.click(toggle);
    expect(setGroupFitToPage).toHaveBeenCalledWith({ id: "grp-1", fit: true });
  });

  it("toggles ATS readiness panel with group keyword coverage and ATS-safe mode", async () => {
    const user = userEvent.setup();
    render(
      <GroupDetail
        {...props}
        initialTab="resume"
        atsTarget={{ label: "Junior AI Engineer", terms: ["Figma", "Python"] }}
      />,
    );
    const btn = screen.getByRole("button", { name: /ATS ·/ });
    await user.click(btn);
    expect(screen.getByRole("heading", { name: "ATS readiness" })).toBeInTheDocument();
    expect(screen.getByText("Keyword coverage · Junior AI Engineer")).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "ATS-safe single-column mode" }));
    expect(setAtsMode).toHaveBeenCalledWith({ enabled: true });
  });

  it("renders inline ATS suggestion indicator on an affected shared resume unit", async () => {
    const user = userEvent.setup();
    const badUnits = demoResumeUnits().map((u) =>
      u.id === "summary" ? { ...u, text: "- <b>Stuffed\u200B summary</b>" } : u,
    );
    render(
      <GroupDetail
        {...props}
        group={{ ...props.group, units: badUnits }}
        initialTab="resume"
      />,
    );

    const trigger = screen.getByRole("button", { name: /ATS .* for Summary/ });
    await user.click(trigger);
    expect(screen.getByText("ATS check · Summary")).toBeInTheDocument();
    expect(screen.getByText("Hidden zero-width characters detected")).toBeInTheDocument();
  });
});
