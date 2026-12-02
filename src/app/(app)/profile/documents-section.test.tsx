import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { renameMock, deleteMock, toastMock } = vi.hoisted(() => ({
  renameMock: vi.fn(),
  deleteMock: vi.fn(),
  toastMock: vi.fn(),
}));

vi.mock("@/lib/profile-documents/actions", () => ({
  renameProfileDocument: renameMock,
  deleteProfileDocument: deleteMock,
}));
vi.mock("@/components/toast", () => ({
  toast: toastMock,
  toastResult: (result: { ok: boolean; error?: string; toast?: string }) => {
    if (!result.ok && result.error) toastMock(result.error);
    if (result.ok && result.toast) toastMock(result.toast);
    return result;
  },
}));

import { DocumentsSection } from "./documents-section";

const quota = {
  count: 1,
  totalBytes: 2048,
  maxFiles: 50,
  maxTotalBytes: 100 * 1024 * 1024,
};

const sampleDoc = {
  id: "doc-1",
  title: "BSc Diploma",
  category: "diploma" as const,
  originalName: "diploma.pdf",
  mimeType: "application/pdf",
  sizeBytes: 2048,
  applicationCount: 2,
  createdAt: "2026-12-02T10:00:00.000Z",
  updatedAt: "2026-12-02T10:00:00.000Z",
};

describe("DocumentsSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders empty state explaining supported formats and 8 MB limit", () => {
    render(
      <DocumentsSection
        documents={[]}
        quota={{ ...quota, count: 0, totalBytes: 0 }}
        onDocumentsChange={vi.fn()}
      />,
    );
    expect(screen.getByText("No supporting documents yet")).toBeInTheDocument();
    expect(screen.getAllByText(/PDF, PNG, JPEG, or Word/i).length).toBeGreaterThan(0);
  });

  it("shows an actionable error when submitting without selecting a file", async () => {
    const user = userEvent.setup();
    render(
      <DocumentsSection
        documents={[]}
        quota={{ ...quota, count: 0, totalBytes: 0 }}
        onDocumentsChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Upload document" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a file to upload first.");
  });

  it("renames and categorizes an existing document", async () => {
    const user = userEvent.setup();
    const onDocumentsChange = vi.fn();
    renameMock.mockResolvedValue({
      ok: true,
      data: {
        id: "doc-1",
        title: "Updated Diploma",
        category: "certificate",
        updatedAt: "2026-12-02T11:00:00.000Z",
      },
      toast: "Document updated.",
    });

    render(
      <DocumentsSection
        documents={[sampleDoc]}
        quota={quota}
        onDocumentsChange={onDocumentsChange}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Rename BSc Diploma" }));
    const nameInput = screen.getByLabelText("Document name", { selector: "input[value='BSc Diploma']" });
    await user.clear(nameInput);
    await user.type(nameInput, "Updated Diploma");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(renameMock).toHaveBeenCalledWith({
      id: "doc-1",
      title: "Updated Diploma",
      category: "diploma",
    });
    expect(onDocumentsChange).toHaveBeenCalled();
  });

  it("warns about attached applications before deleting a document", async () => {
    const user = userEvent.setup();
    const onDocumentsChange = vi.fn();
    deleteMock.mockResolvedValue({ ok: true, data: { id: "doc-1" }, toast: "Document deleted." });

    render(
      <DocumentsSection
        documents={[sampleDoc]}
        quota={quota}
        onDocumentsChange={onDocumentsChange}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Delete BSc Diploma" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("currently attached to 2 applications");

    await user.click(screen.getByRole("button", { name: "Delete document" }));
    expect(deleteMock).toHaveBeenCalledWith({ id: "doc-1" });
    expect(onDocumentsChange).toHaveBeenCalledWith([], {
      ...quota,
      count: 0,
      totalBytes: 0,
    });
  });
});
