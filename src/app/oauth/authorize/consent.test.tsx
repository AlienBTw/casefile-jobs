import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { answerConnector } from "./actions";
import { Consent, type ConsentProfile, type ConsentRequest } from "./consent";

vi.mock("./actions", () => ({
  answerConnector: vi.fn(async () => ({ ok: true, data: { url: "https://claude.ai/api/mcp/auth_callback?code=c" } })),
}));

const REQUEST: ConsentRequest = {
  client_id: "client-id",
  redirect_uri: "https://claude.ai/api/mcp/auth_callback",
  code_challenge: "a".repeat(43),
  code_challenge_method: "S256",
  state: "xyz",
  resource: "https://dossier.example/api/mcp",
  scope: "dossier",
};

const PROFILES: ConsentProfile[] = [
  { id: "p1", name: "Designer" },
  { id: "p2", name: "Product Manager" },
];

beforeEach(() => vi.clearAllMocks());

describe("Consent", () => {
  it("starts with Only the profiles I tick selected, all boxes checked, and no alert", () => {
    render(<Consent request={REQUEST} profiles={PROFILES} />);

    const radiogroup = screen.getByRole("radiogroup");
    const chosenRadio = screen.getByRole("radio", { name: "Only the profiles I tick" });
    const allRadio = screen.getByRole("radio", { name: "All profiles, including ones I create later" });

    expect(chosenRadio).toBeChecked();
    expect(allRadio).not.toBeChecked();
    expect(radiogroup).toContainElement(chosenRadio);
    expect(radiogroup).toContainElement(allRadio);
    expect(radiogroup).toHaveAccessibleDescription(
      "Only the profiles you tick are included, and a profile you create later is not. All profiles includes profiles you create later.",
    );

    const group = screen.getByRole("group", { name: "Profiles this app may use" });
    const box1 = screen.getByRole("checkbox", { name: "Designer" });
    const box2 = screen.getByRole("checkbox", { name: "Product Manager" });
    expect(group).toContainElement(box1);
    expect(group).toContainElement(box2);
    expect(radiogroup).not.toContainElement(box1);
    expect(box1).toBeChecked();
    expect(box1).toBeEnabled();
    expect(box2).toBeChecked();
    expect(box2).toBeEnabled();

    expect(screen.getByRole("button", { name: "Allow" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Deny" })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("enforces mutual exclusion without restoring cleared ticks", async () => {
    const user = userEvent.setup();
    render(<Consent request={REQUEST} profiles={PROFILES} />);

    await user.click(screen.getByRole("radio", { name: "All profiles, including ones I create later" }));
    const box1 = screen.getByRole("checkbox", { name: "Designer" });
    const box2 = screen.getByRole("checkbox", { name: "Product Manager" });
    expect(box1).not.toBeChecked();
    expect(box1).toBeDisabled();
    expect(box2).not.toBeChecked();
    expect(box2).toBeDisabled();
    expect(screen.getByRole("button", { name: "Allow" })).toBeEnabled();

    await user.click(screen.getByRole("radio", { name: "Only the profiles I tick" }));
    expect(box1).toBeEnabled();
    expect(box1).not.toBeChecked();
    expect(box2).toBeEnabled();
    expect(box2).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Allow" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Deny" })).toBeEnabled();
  });

  it("disables Allow when all profiles are unticked while Deny still works", async () => {
    const user = userEvent.setup();
    render(<Consent request={REQUEST} profiles={PROFILES} />);

    await user.click(screen.getByRole("checkbox", { name: "Designer" }));
    expect(screen.getByRole("button", { name: "Allow" })).toBeEnabled();

    await user.click(screen.getByRole("checkbox", { name: "Product Manager" }));
    const allow = screen.getByRole("button", { name: "Allow" });
    expect(allow).toBeDisabled();
    expect(allow).toHaveAttribute("disabled");

    const deny = screen.getByRole("button", { name: "Deny" });
    expect(deny).toBeEnabled();
    await user.click(deny);
    expect(answerConnector).toHaveBeenCalledWith({
      ...REQUEST,
      allow: false,
      grantMode: "chosen",
      profileIds: [],
    });
  });

  it("submits chosen profile ids or all mode, and displays action errors in role=alert", async () => {
    const user = userEvent.setup();
    render(<Consent request={REQUEST} profiles={PROFILES} />);

    await user.click(screen.getByRole("checkbox", { name: "Product Manager" }));
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(answerConnector).toHaveBeenCalledWith({
      ...REQUEST,
      allow: true,
      grantMode: "chosen",
      profileIds: ["p1"],
    });

    vi.mocked(answerConnector).mockResolvedValueOnce({ ok: false, error: "Tick at least one profile, or choose all profiles." });
    await user.click(screen.getByRole("radio", { name: "All profiles, including ones I create later" }));
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(answerConnector).toHaveBeenLastCalledWith({
      ...REQUEST,
      allow: true,
      grantMode: "all",
      profileIds: [],
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Tick at least one profile, or choose all profiles.");
  });

  it("handles an empty profile list cleanly", () => {
    render(<Consent request={REQUEST} profiles={[]} />);

    expect(screen.getByText(/No profiles yet\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Allow" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Deny" })).toBeEnabled();
  });
});
