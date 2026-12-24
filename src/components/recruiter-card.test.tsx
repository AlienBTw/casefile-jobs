// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jobHook = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
const actionsMock = vi.hoisted(() => ({
  startFindRecruiterContacts: vi.fn(),
  fetchSavedRecruiterContacts: vi.fn(),
  forgetRecruiterContacts: vi.fn(),
}));
const jobActionsMock = vi.hoisted(() => ({
  cancel: vi.fn(),
  retry: vi.fn(),
}));

vi.mock("@/hooks/use-job", () => ({
  useJob: () => jobHook.current,
}));
vi.mock("@/lib/recruiter/actions", () => actionsMock);
vi.mock("@/lib/jobs/actions", () => jobActionsMock);

import { RecruiterCard } from "./recruiter-card";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  jobHook.current = null;
});

beforeEach(() => {
  actionsMock.startFindRecruiterContacts.mockResolvedValue({ ok: true, data: { jobId: "job-1" } });
  actionsMock.fetchSavedRecruiterContacts.mockResolvedValue({ ok: true, data: [] });
  actionsMock.forgetRecruiterContacts.mockResolvedValue({ ok: true, data: { deleted: 1 } });
  jobActionsMock.cancel.mockResolvedValue({ ok: true, data: null });
  jobActionsMock.retry.mockResolvedValue({ ok: true, data: null });
});

describe("RecruiterCard", () => {
  it("renders idle state and starts lookup only when clicked", async () => {
    render(<RecruiterCard posting="Senior Engineer at Acme" company="Acme GmbH" postingUrl="https://acme.de/jobs/1" />);
    expect(
      screen.getByText("Looks for published emails in the posting, on the verified company website, and via your configured services."),
    ).toBeInTheDocument();
    expect(actionsMock.startFindRecruiterContacts).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Find recruiter contacts" }));
    await waitFor(() =>
      expect(actionsMock.startFindRecruiterContacts).toHaveBeenCalledWith({
        posting: "Senior Engineer at Acme",
        company: "Acme GmbH",
        postingUrl: "https://acme.de/jobs/1",
      }),
    );
  });

  it("passes optional company domain when entered", async () => {
    render(<RecruiterCard posting="Senior Engineer at Acme" company="Acme GmbH" postingUrl="https://acme.de/jobs/1" />);
    fireEvent.change(screen.getByLabelText("Company domain (optional)"), { target: { value: "acme.de" } });
    fireEvent.click(screen.getByRole("button", { name: "Find recruiter contacts" }));
    await waitFor(() =>
      expect(actionsMock.startFindRecruiterContacts).toHaveBeenCalledWith({
        posting: "Senior Engineer at Acme",
        company: "Acme GmbH",
        postingUrl: "https://acme.de/jobs/1",
        domain: "acme.de",
      }),
    );
  });

  it("renders Found contacts with clickable sourceUrl and MX badge separately from Unverified guesses", async () => {
    render(
      <RecruiterCard
        posting="Hiring"
        company="Acme GmbH"
        initialContacts={[
          {
            id: "c1",
            company: "Acme GmbH",
            name: "Jane Doe",
            role: "Recruiter",
            email: "jane@acme.de",
            source: "site",
            sourceUrl: "https://acme.de/contact",
            confidence: "found",
            domain: "acme.de",
            mxStatus: "valid",
            foundAt: new Date("2026-11-25T12:00:00Z"),
          },
          {
            id: "c2",
            company: "Acme GmbH",
            name: "",
            role: "",
            email: "jobs@acme.de",
            source: "pattern",
            sourceUrl: "",
            confidence: "guess",
            domain: "acme.de",
            mxStatus: "valid",
            foundAt: new Date("2026-11-25T12:00:00Z"),
          },
        ]}
      />,
    );

    expect(screen.getByText("1 found contact saved")).toBeInTheDocument();
    expect(screen.getByText("Found")).toBeInTheDocument();
    expect(screen.getByText("Company site")).toBeInTheDocument();
    const sourceLink = screen.getByRole("link", { name: "Source for jane@acme.de" });
    expect(sourceLink).toHaveAttribute("href", "https://acme.de/contact");
    expect(sourceLink).toHaveAttribute("rel", "noopener noreferrer");

    expect(screen.getByText("Unverified guesses (not found)")).toBeInTheDocument();
    expect(screen.getByText("Unverified guess")).toBeInTheDocument();
    expect(screen.getAllByText("MX valid")).toHaveLength(2);
    expect(screen.getByText("jobs@acme.de")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Forget jane@acme.de" }));
    await waitFor(() => expect(actionsMock.forgetRecruiterContacts).toHaveBeenCalledWith({ ids: ["c1"] }));
    await waitFor(() => expect(screen.queryByText("jane@acme.de")).not.toBeInTheDocument());
  });

  it("never renders legacy source='pattern' rows as Found even if confidence='found', and hides forgotten guesses", async () => {
    jobHook.current = {
      id: "job-1",
      type: "find-recruiter-contacts",
      status: "DONE",
      step: null,
      error: null,
      result: {
        contacts: [],
        guesses: [{ name: "", role: "", email: "old@acme.de", source: "pattern", sourceUrl: "", confidence: "guess", domain: "acme.de", mxStatus: "valid" }],
        domain: "acme.de",
        mxStatus: "valid",
      },
    };
    actionsMock.fetchSavedRecruiterContacts.mockResolvedValue({
      ok: true,
      data: [
        {
          id: "legacy-1",
          company: "Acme GmbH",
          name: "",
          role: "",
          email: "old@acme.de",
          source: "pattern",
          sourceUrl: "",
          confidence: "found",
          domain: "acme.de",
          mxStatus: "",
          foundAt: new Date("2026-11-25T12:00:00Z"),
        },
      ],
    });

    render(
      <RecruiterCard
        posting="Hiring"
        company="Acme GmbH"
        initialJobId="job-1"
        initialContacts={[
          {
            id: "legacy-1",
            company: "Acme GmbH",
            name: "",
            role: "",
            email: "old@acme.de",
            source: "pattern",
            sourceUrl: "",
            confidence: "found",
            domain: "acme.de",
            mxStatus: "",
            foundAt: new Date("2026-11-25T12:00:00Z"),
          },
        ]}
      />,
    );

    expect(screen.queryByText("Found")).not.toBeInTheDocument();
    expect(screen.getByText("Unverified guesses (not found)")).toBeInTheDocument();
    expect(screen.getByText("old@acme.de")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Forget old@acme.de" }));
    await waitFor(() => expect(actionsMock.forgetRecruiterContacts).toHaveBeenCalledWith({ ids: ["legacy-1"] }));
    await waitFor(() => expect(screen.queryByText("old@acme.de")).not.toBeInTheDocument());
  });

  it("shows an untrusted saved row as unverified with its reason, not as found, and still forgettable", async () => {
    const row = { id: "old-1", company: "Acme", name: "", role: "", email: "old@acme.de", source: "hunter", sourceUrl: "https://hunter.io", confidence: "guess", domain: "acme.de", mxStatus: "", foundAt: new Date() };
    render(<RecruiterCard posting="Hiring" company="Acme" initialContacts={[{ ...row, unverifiedReason: "Saved without a check." }]} />);

    expect(screen.getByText("Unverified addresses")).toBeInTheDocument();
    expect(screen.getByText("Unverified")).toBeInTheDocument();
    expect(screen.getByText("Saved without a check.")).toBeInTheDocument();
    expect(screen.queryByText("Found")).not.toBeInTheDocument();
    expect(screen.queryByText(/found contact/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Email/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Forget old@acme.de" }));
    await waitFor(() => expect(screen.queryByText("old@acme.de")).not.toBeInTheDocument());
  });

  it("drops the old reason once a new lookup reports the address as a guess", () => {
    const row = { id: "old-1", company: "Acme", name: "", role: "", email: "old@acme.de", source: "hunter", sourceUrl: "https://hunter.io", confidence: "guess", domain: "acme.de", mxStatus: "", foundAt: new Date() };
    jobHook.current = { id: "job-1", status: "DONE", result: { contacts: [], guesses: [{ ...row, sourceUrl: "" }] } };
    render(<RecruiterCard posting="Hiring" company="Acme" initialJobId="job-1" initialContacts={[{ ...row, unverifiedReason: "Saved without a check." }]} />);

    expect(screen.getByText("Unverified guess")).toBeInTheDocument();
    expect(screen.queryByText("Saved without a check.")).not.toBeInTheDocument();
  });

  it("drops made-up pattern addresses left in an earlier lookup's result", () => {
    const guess = { name: "", role: "", sourceUrl: "", confidence: "guess", domain: "acme.de", mxStatus: "" };
    jobHook.current = {
      id: "job-1",
      status: "DONE",
      result: { contacts: [], guesses: [{ ...guess, email: "jobs@acme.de", source: "pattern" }, { ...guess, email: "max@acme.de", source: "hunter" }] },
    };
    render(<RecruiterCard posting="Hiring" company="Acme" initialJobId="job-1" />);
    expect(screen.getByText("max@acme.de")).toBeInTheDocument();
    expect(screen.queryByText("jobs@acme.de")).not.toBeInTheDocument();
  });

  it("shows only this lookup's contacts when the application has no company name", async () => {
    const row = { company: "", name: "", role: "", source: "text", sourceUrl: "", confidence: "found", domain: "acme.de", mxStatus: "", foundAt: new Date() };
    actionsMock.fetchSavedRecruiterContacts.mockResolvedValue({
      ok: true,
      data: [
        { ...row, id: "mine", email: "mine@acme.de" },
        { ...row, id: "other", company: "Other Co", email: "boss@other.com" },
      ],
    });
    jobHook.current = { id: "job-1", status: "DONE", result: { contacts: [{ email: "mine@acme.de" }], guesses: [] } };
    render(<RecruiterCard posting="Hiring" company="" initialJobId="job-1" />);
    await waitFor(() => expect(screen.getByText("mine@acme.de")).toBeInTheDocument());
    expect(screen.queryByText("boss@other.com")).not.toBeInTheDocument();
  });

  it("renders loading step checklist and Cancel button while job is running", async () => {
    jobHook.current = {
      id: "job-1",
      type: "find-recruiter-contacts",
      status: "RUNNING",
      step: "Scanning public company pages for published emails",
      error: null,
      result: null,
    };
    render(<RecruiterCard posting="Hiring" company="Acme" initialJobId="job-1" />);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.getByText("Checking DNS mail records")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(jobActionsMock.cancel).toHaveBeenCalledWith({ id: "job-1" }));
  });

  it("labels found general inboxes as 'General inbox' while keeping badges and actions", () => {
    render(
      <RecruiterCard
        posting="Apply at careers@acme.de"
        company="Acme GmbH"
        initialContacts={[
          {
            id: "c3",
            company: "Acme GmbH",
            name: "",
            role: "",
            email: "careers@acme.de",
            source: "text",
            sourceUrl: "",
            confidence: "found",
            domain: "acme.de",
            mxStatus: "",
            foundAt: new Date("2026-11-25T12:00:00Z"),
          },
        ]}
      />,
    );

    expect(screen.getByText("General inbox")).toBeInTheDocument();
    expect(screen.getByText("Found")).toBeInTheDocument();
    expect(screen.getByText("Posting")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Email General inbox" })).toHaveAttribute("href", "mailto:careers@acme.de");
  });

  it("renders error alert with Retry and Back buttons when job fails", () => {
    jobHook.current = { id: "job-1", type: "find-recruiter-contacts", status: "FAILED", step: null, error: "Hunter API error (401)", result: null };
    render(<RecruiterCard posting="Hiring" company="Acme" initialJobId="job-1" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Hunter API error (401)");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();
  });

  it("says Hunter couldn't be searched when the finished lookup carries that warning", () => {
    const hunterError = "Hunter couldn't be searched (error 401). The addresses here come from the posting and the company website only.";
    jobHook.current = { id: "job-1", status: "DONE", result: { contacts: [], guesses: [], hunterError } };
    render(<RecruiterCard posting="Hiring" company="Acme" initialJobId="job-1" />);
    // Inside the live region, so it is read out when the lookup finishes.
    expect(screen.getByRole("status")).toContainElement(screen.getByText(hunterError));
  });

  it("renders actionable empty message when job finishes with no published contacts", async () => {
    jobHook.current = {
      id: "job-1",
      type: "find-recruiter-contacts",
      status: "DONE",
      step: null,
      error: null,
      result: { contacts: [], guesses: [], domain: null, mxStatus: "unknown" },
    };
    render(<RecruiterCard posting="Hiring" company="Acme" initialJobId="job-1" />);
    await waitFor(() =>
      expect(screen.getByText("No published recruiter or hiring emails were found for Acme.")).toBeInTheDocument(),
    );
    expect(screen.getByRole("link", { name: "Settings → Recruiter contacts" })).toHaveAttribute("href", "/settings");
  });
});
