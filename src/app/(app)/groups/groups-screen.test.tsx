import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "@/components/toast";

import { createGroup, deleteGroup, renameGroup } from "./actions";
import { GroupsScreen, type GroupsScreenProps } from "./groups-screen";

vi.mock("./actions", () => ({
  createGroup: vi.fn(async () => ({ ok: true, data: { id: "grp-new" } })),
  renameGroup: vi.fn(async () => ({ ok: true, data: null })),
  deleteGroup: vi.fn(async () => ({ ok: true, data: { detachedDrafts: 2, preservedSent: 1 } })),
}));
vi.mock("@/components/toast", () => ({ toast: vi.fn(), toastResult: (r: unknown) => r }));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/groups" }));

const baseProps: GroupsScreenProps = {
  groups: [],
  suggestions: [],
  profiles: [{ id: "p1", name: "AI & ML" }],
  defaultProfileId: "p1",
  seedApplications: [],
};

beforeEach(() => {
  vi.mocked(toast).mockReset();
  vi.mocked(createGroup).mockClear();
  vi.mocked(renameGroup).mockClear();
  vi.mocked(deleteGroup).mockClear();
  router.push.mockReset();
  router.refresh.mockReset();
});

describe("GroupsScreen", () => {
  it("renders empty state and creates a new group", async () => {
    const user = userEvent.setup();
    render(<GroupsScreen {...baseProps} />);
    expect(screen.getByText("No resume groups yet")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "New group" }));
    await user.type(screen.getByLabelText("Group name"), "Junior AI Engineer");
    await user.click(screen.getByRole("button", { name: "Create group" }));

    expect(createGroup).toHaveBeenCalledWith({ name: "Junior AI Engineer", profileId: "p1" });
    expect(router.push).toHaveBeenCalledWith("/groups/grp-new");
  });

  it("lists groups across companies, renames, and confirms before deleting", async () => {
    const user = userEvent.setup();
    render(
      <GroupsScreen
        {...baseProps}
        groups={[
          {
            id: "grp-1",
            name: "Junior AI Engineer",
            profileId: "p1",
            profileName: "AI & ML",
            themeId: "editorial",
            themeName: "Editorial",
            writtenWith: null,
            fitToPage: true,
            versionCount: 2,
            liveCount: 2,
            frozenCount: 1,
            companies: ["Acme AI", "Globex Robotics", "Initech Labs"],
            updatedAt: "2026-11-24T10:00:00.000Z",
          },
        ]}
      />,
    );

    expect(screen.getByText("2 live drafts")).toBeInTheDocument();
    expect(screen.getByText("1 frozen snapshot")).toBeInTheDocument();
    expect(screen.getByText(/Acme AI, Globex Robotics, Initech Labs/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Rename" }));
    const renameInput = screen.getByLabelText("Group name");
    await user.clear(renameInput);
    await user.type(renameInput, "Junior GenAI Engineer");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(renameGroup).toHaveBeenCalledWith({ id: "grp-1", name: "Junior GenAI Engineer" });

    await user.click(screen.getByRole("button", { name: "Delete…" }));
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText(/Unsent member applications will receive their own editable copy/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Delete group" }));
    expect(deleteGroup).toHaveBeenCalledWith({ id: "grp-1" });
  });

  it("shows cross-company suggestions that require an explicit Create group click", async () => {
    const user = userEvent.setup();
    render(
      <GroupsScreen
        {...baseProps}
        suggestions={[
          {
            key: "a1|a2",
            suggestedName: "Junior AI Engineer",
            profileId: "p1",
            overlapScore: 0.88,
            sharedSkills: ["Python", "PyTorch"],
            reason: "Shared requirements: Python, PyTorch",
            members: [
              { id: "a1", kind: "application", title: "Junior AI Engineer", company: "Acme AI", place: "Berlin", profileId: "p1", skills: ["Python"], requirements: [] },
              { id: "p2", kind: "posting", title: "Junior GenAI Engineer", company: "Globex Robotics", place: "Munich", profileId: "p1", skills: ["PyTorch"], requirements: [] },
            ],
          },
        ]}
      />,
    );

    expect(createGroup).not.toHaveBeenCalled();
    expect(screen.getByText("Shared requirements: Python, PyTorch")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create group" }));
    expect(createGroup).toHaveBeenCalledWith({
      name: "Junior AI Engineer",
      profileId: "p1",
      fromApplicationId: "a1",
      memberApplicationIds: ["a1"],
    });
  });
});
