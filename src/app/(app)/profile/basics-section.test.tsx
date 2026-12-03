import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "@/components/toast";
import type { ProfilePhoto } from "@/lib/photo";
import type { Basics, ProfileLinkItem } from "@/lib/profile";

import {
  createProfileLink,
  removeProfileLink,
  reorderProfileLinks,
  restoreProfileLink,
  saveBasics,
  saveProfileLink,
} from "./actions";
import { BasicsSection } from "./basics-section";

vi.mock("./actions", () => ({
  saveBasics: vi.fn(async () => ({ ok: true, data: null })),
  createProfileLink: vi.fn(async ({ label, url }: { label: string; url: string }) => ({
    ok: true,
    data: { id: `link-${label.toLowerCase()}`, label, url },
  })),
  saveProfileLink: vi.fn(async () => ({ ok: true, data: null })),
  removeProfileLink: vi.fn(async () => ({ ok: true, data: { sort: 0 } })),
  restoreProfileLink: vi.fn(async ({ id, label, url }: { id: string; label: string; url: string }) => ({
    ok: true,
    data: { id, label, url },
  })),
  reorderProfileLinks: vi.fn(async () => ({ ok: true, data: null })),
}));
vi.mock("@/components/toast", () => ({ toast: vi.fn() }));

const empty: Basics = {
  name: "", headline: "", email: "", phone: "", dob: "",
  address: "", city: "", country: "", summary: "", showAge: false,
};

function Harness({ initial = empty, initialLinks = [] }: { initial?: Basics; initialLinks?: ProfileLinkItem[] }) {
  const [basics, setBasics] = useState(initial);
  const [links, setLinks] = useState(initialLinks);
  const [photo, setPhoto] = useState<ProfilePhoto | null>(null);
  return (
    <BasicsSection
      basics={basics}
      onChange={setBasics}
      links={links}
      onLinksChange={setLinks}
      photo={photo}
      onPhotoChange={setPhoto}
    />
  );
}

describe("BasicsSection", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(saveBasics).mockClear();
    vi.mocked(createProfileLink).mockClear();
    vi.mocked(saveProfileLink).mockClear();
    vi.mocked(removeProfileLink).mockClear();
    vi.mocked(restoreProfileLink).mockClear();
    vi.mocked(reorderProfileLinks).mockClear();
    vi.mocked(toast).mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("has every Basics field, labelled, with the optional ones marked (#216)", () => {
    render(<Harness />);
    for (const label of [
      "Full name", "Email", "Phone (optional)", "Date of birth (optional)",
      "Street address (optional)", "City", "Country",
    ]) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
    expect(screen.getByLabelText("Date of birth (optional)")).toHaveAttribute("type", "date");
    expect(screen.getByText(/No links yet/)).toBeInTheDocument();
  });

  it("autosaves 500 ms after typing stops", async () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Jane Doe" } });
    await act(async () => vi.advanceTimersByTimeAsync(499));
    expect(saveBasics).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(saveBasics).toHaveBeenCalledWith({ profileId: "", ...empty, name: "Jane Doe" });
  });

  it("saves right away when leaving a field", async () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText("City"), { target: { value: "Rotterdam" } });
    await act(async () => fireEvent.blur(screen.getByLabelText("City")));
    expect(saveBasics).toHaveBeenCalledWith({ profileId: "", ...empty, city: "Rotterdam" });
  });

  it("explains the age option, with the computed age once there's a date of birth", () => {
    render(<Harness />);
    const option = screen.getByRole("checkbox", { name: /Show my age on resumes/ });
    expect(option).not.toBeChecked();
    expect(option).toHaveAccessibleName("Show my age on resumes (add your date of birth first)");

    fireEvent.change(screen.getByLabelText("Date of birth (optional)"), { target: { value: "1992-04-18" } });
    expect(option).toHaveAccessibleName(/^Show my age on resumes \(you're \d+; off by default, as many places advise leaving it out\)$/);
  });

  it("hints at a malformed email address once you leave the field, without blocking the save", async () => {
    render(<Harness />);
    const email = screen.getByLabelText("Email");
    fireEvent.change(email, { target: { value: "jane@" } });
    expect(email).not.toHaveAccessibleDescription();

    await act(async () => fireEvent.blur(email));
    expect(email).toHaveAccessibleDescription("That doesn't look like an email address yet.");
    expect(saveBasics).toHaveBeenCalledWith({ profileId: "", ...empty, email: "jane@" });

    fireEvent.change(email, { target: { value: "jane.doe@example.com" } });
    expect(email).not.toHaveAccessibleDescription();
  });

  it("saves the age option", async () => {
    render(<Harness initial={{ ...empty, dob: "1992-04-18" }} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Show my age/ }));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(saveBasics).toHaveBeenCalledWith({ profileId: "", ...empty, dob: "1992-04-18", showAge: true });
  });

  it("adds a labelled link, rejects javascript: URLs inline, and clears errors once fixed (#87, #140)", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "+ Add a link" }));

    const labelInput = screen.getByLabelText("Label");
    const urlInput = screen.getByLabelText("URL");
    fireEvent.change(labelInput, { target: { value: "GitHub" } });
    fireEvent.change(urlInput, { target: { value: "javascript:alert(1)" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Add link" })));

    expect(createProfileLink).not.toHaveBeenCalled();
    expect(urlInput).toHaveAccessibleDescription(/Only http:\/\/ and https:\/\/ web addresses work here/);

    fireEvent.change(urlInput, { target: { value: "https://github.com/janedoe" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Add link" })));

    expect(createProfileLink).toHaveBeenCalledWith({ label: "GitHub", url: "https://github.com/janedoe" });
    expect(screen.getByText("1 added")).toBeInTheDocument();
  });

  it("edits, reorders via keyboard buttons, and removes a link with Undo", async () => {
    render(
      <Harness
        initialLinks={[
          { id: "l1", label: "Portfolio", url: "https://example.com" },
          { id: "l2", label: "GitHub", url: "https://github.com/jane" },
        ]}
      />,
    );

    const list = screen.getByRole("list", { name: "Profile links" });
    const rows = within(list).getAllByRole("listitem");
    fireEvent.change(within(rows[0]).getByLabelText("Label"), { target: { value: "Website" } });
    await act(async () => fireEvent.blur(within(rows[0]).getByLabelText("Label")));
    expect(saveProfileLink).toHaveBeenCalledWith({ id: "l1", label: "Website", url: "https://example.com" });

    // Reorder second item up via keyboard button
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Move “GitHub” up" })));
    expect(reorderProfileLinks).toHaveBeenCalledWith({ ids: ["l2", "l1"] });

    // Remove and Undo
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Remove GitHub" })));
    expect(removeProfileLink).toHaveBeenCalledWith({ id: "l2" });
    expect(screen.getByText("1 added")).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith("Removed “GitHub”.", {
      action: expect.objectContaining({ label: "Undo" }),
    });

    const undo = vi.mocked(toast).mock.calls[0][1]?.action?.onClick;
    await act(async () => undo?.());
    expect(restoreProfileLink).toHaveBeenCalledWith({ id: "l2", label: "GitHub", url: "https://github.com/jane", sort: 0 });
    expect(screen.getByText("2 added")).toBeInTheDocument();
  });
});
