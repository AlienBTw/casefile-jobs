// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actionsMock = vi.hoisted(() => ({
  saveRecruiterKey: vi.fn(),
}));
const recruiterActionsMock = vi.hoisted(() => ({
  forgetAllRecruiterContacts: vi.fn(),
}));

vi.mock("./actions", () => actionsMock);
vi.mock("@/lib/recruiter/actions", () => recruiterActionsMock);

import { RecruiterSection } from "./recruiter-section";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

beforeEach(() => {
  actionsMock.saveRecruiterKey.mockResolvedValue({ ok: true, data: { hunter: "set", apollo: "none" } });
  recruiterActionsMock.forgetAllRecruiterContacts.mockResolvedValue({ ok: true, data: { deleted: 3 } });
});

describe("RecruiterSection", () => {
  it("renders the Hunter key field and saved contacts count, and offers no Apollo key", () => {
    render(<RecruiterSection initial={{ hunter: "none", apollo: "none" }} savedCount={3} />);
    expect(screen.getByLabelText("Hunter API key")).toBeInTheDocument();
    expect(screen.queryByLabelText("Apollo API key")).not.toBeInTheDocument();
    expect(screen.queryByText(/Apollo/)).not.toBeInTheDocument();
    expect(screen.getByText("Saved contacts: 3")).toBeInTheDocument();
    // The count takes in older addresses nobody checked, so they aren't all called published.
    expect(screen.getByText(/including unverified older ones/)).toBeInTheDocument();
    expect(screen.queryByText(/Published contacts/)).not.toBeInTheDocument();
  });

  it.each(["set", "unreadable"] as const)("says a saved Apollo key (%s) isn't used, and lets it be removed", async (state) => {
    actionsMock.saveRecruiterKey.mockResolvedValue({ ok: true, data: { hunter: "none", apollo: "none" } });
    render(<RecruiterSection initial={{ hunter: "none", apollo: state }} savedCount={0} />);
    expect(screen.getByText(/Your saved Apollo key isn't used/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remove Apollo key" }));
    await waitFor(() => expect(actionsMock.saveRecruiterKey).toHaveBeenCalledWith({ provider: "apollo", change: { action: "clear" } }));
    await waitFor(() => expect(screen.queryByText(/Apollo/)).not.toBeInTheDocument());
  });

  it("saves Hunter key on blur and forgets all contacts on click", async () => {
    render(<RecruiterSection initial={{ hunter: "none", apollo: "none" }} savedCount={3} />);
    const hunterInput = screen.getByLabelText("Hunter API key");
    fireEvent.change(hunterInput, { target: { value: "h-key-123" } });
    fireEvent.blur(hunterInput);

    await waitFor(() =>
      expect(actionsMock.saveRecruiterKey).toHaveBeenCalledWith({
        provider: "hunter",
        change: { action: "set", value: "h-key-123" },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Forget all" }));
    await waitFor(() => expect(recruiterActionsMock.forgetAllRecruiterContacts).toHaveBeenCalledWith({}));
    await waitFor(() => expect(screen.getByText("Saved contacts: 0")).toBeInTheDocument());
  });
});
