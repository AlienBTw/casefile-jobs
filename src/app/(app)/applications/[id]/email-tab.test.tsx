import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { setAttachmentsMock, sendWithGmailMock } = vi.hoisted(() => ({
  setAttachmentsMock: vi.fn(),
  sendWithGmailMock: vi.fn(),
}));

vi.mock("@/lib/profile-documents/actions", () => ({
  setApplicationAttachments: setAttachmentsMock,
}));
vi.mock("@/lib/google/actions", () => ({
  sendWithGmail: sendWithGmailMock,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/toast", () => ({
  toast: vi.fn(),
  toastResult: (result: { ok: boolean }) => result,
}));
vi.mock("@/components/change-status", () => ({ toastWithUndo: vi.fn() }));

import { plainUnit } from "@/components/documents/document-page";

import { EmailTab } from "./email-tab";

describe("EmailTab supporting documents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAttachmentsMock.mockResolvedValue({ ok: true, data: { documentIds: ["doc-1"] } });
  });

  it("toggles supporting documents and lists them in SendWithGmail confirmation", async () => {
    const user = userEvent.setup();
    render(
      <EmailTab
        applicationId="app-1"
        units={[
          { id: "to", label: "To", text: "jobs@acme.example" },
          { id: "subject", label: "Subject", text: "Application" },
          { id: "body", label: "Body", text: "Hello!" },
        ]}
        renderUnit={plainUnit}
        history={null}
        writing={false}
        onWrite={vi.fn()}
        attachments={{ resume: "Jane – Resume.pdf", letter: null }}
        profileDocuments={[
          {
            id: "doc-1",
            title: "Referral Letter",
            category: "referral",
            originalName: "referral.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1024,
            attached: false,
          },
        ]}
        gmail={{ sender: { from: "jane@gmail.com" }, sentBefore: false }}
      />,
    );

    const checkbox = screen.getByRole("checkbox", { name: /Referral Letter/i });
    await user.click(checkbox);
    expect(setAttachmentsMock).toHaveBeenCalledWith({
      applicationId: "app-1",
      documentIds: ["doc-1"],
    });

    await user.click(screen.getByRole("button", { name: "Send with Gmail" }));
    const dialog = screen.getByRole("alertdialog", { name: "Send this application?" });
    expect(dialog).toHaveTextContent("Jane – Resume.pdf");
    expect(dialog).toHaveTextContent("Referral Letter.pdf");
    expect(screen.getByRole("status")).toHaveTextContent("Attached Referral Letter.");
  });

  it("shows a readable toast when downloading an attached document that is missing on disk", async () => {
    const user = userEvent.setup();
    const { toast } = await import("@/components/toast");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: "That file is missing from the server's data directory. Re-upload it on your profile." }),
        { status: 410, headers: { "content-type": "application/json" } },
      ),
    );

    render(
      <EmailTab
        applicationId="app-1"
        units={[
          { id: "to", label: "To", text: "jobs@acme.example" },
          { id: "subject", label: "Subject", text: "Application" },
          { id: "body", label: "Body", text: "Hello!" },
        ]}
        renderUnit={plainUnit}
        history={null}
        writing={false}
        onWrite={vi.fn()}
        attachments={{ resume: null, letter: null }}
        profileDocuments={[
          {
            id: "doc-1",
            title: "Referral Letter",
            category: "referral",
            originalName: "referral.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1024,
            attached: true,
          },
        ]}
      />,
    );

    await user.click(screen.getByRole("link", { name: "Download Referral Letter" }));
    expect(fetchSpy).toHaveBeenCalledWith("/api/profile/documents/doc-1");
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/missing from the server's data directory/i));
    fetchSpy.mockRestore();
  });

  it("renders safely and handles state updates without an infinite loop when profileDocuments is omitted", async () => {
    const user = userEvent.setup();
    const { toast } = await import("@/components/toast");

    function Probe() {
      const [tick, setTick] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setTick((n) => n + 1)}>
            Refresh view
          </button>
          <span>tick {tick}</span>
          <EmailTab
            applicationId="app-1"
            units={[
              { id: "to", label: "To", text: "jobs@acme.example" },
              { id: "subject", label: "Subject", text: "Application" },
              { id: "body", label: "Body", text: "Hello!" },
            ]}
            renderUnit={plainUnit}
            history={null}
            writing={false}
            onWrite={vi.fn()}
            attachments={{ resume: null, letter: null }}
          />
        </>
      );
    }

    render(<Probe />);
    expect(screen.getByText(/No supporting documents uploaded yet/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh view" }));
    expect(screen.getByText("tick 1")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy the recipient" }));
    expect(toast).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Copy the recipient" })).toBeInTheDocument();
  });
});
