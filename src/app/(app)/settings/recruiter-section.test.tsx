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
  it("renders Hunter and Apollo key fields and saved contacts count", () => {
    render(<RecruiterSection initial={{ hunter: "none", apollo: "set" }} savedCount={3} />);
    expect(screen.getByLabelText("Hunter API key")).toBeInTheDocument();
    expect(screen.getByLabelText("Apollo API key")).toBeInTheDocument();
    expect(screen.getByText("Saved contacts: 3")).toBeInTheDocument();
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
