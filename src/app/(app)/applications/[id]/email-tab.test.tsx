import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
    expect(dialog).toHaveTextContent("referral.pdf");
  });
});
