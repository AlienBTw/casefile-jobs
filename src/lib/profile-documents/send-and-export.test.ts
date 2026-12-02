import { beforeEach, describe, expect, it, vi } from "vitest";

const { loadGoogleAccountMock, prismaMock, sendMailMock, readDocumentBytesMock, renderPdfMock, loadProfileNameMock, loadSettingsMock, applyStatusChangeMock } =
  vi.hoisted(() => ({
    loadGoogleAccountMock: vi.fn(),
    prismaMock: {
      application: { findUnique: vi.fn(), update: vi.fn() },
      emailMessage: { upsert: vi.fn() },
      $transaction: vi.fn(),
    },
    sendMailMock: vi.fn(),
    readDocumentBytesMock: vi.fn(),
    renderPdfMock: vi.fn(),
    loadProfileNameMock: vi.fn(),
    loadSettingsMock: vi.fn(),
    applyStatusChangeMock: vi.fn(),
  }));

vi.mock("@/lib/google/account", () => ({ loadGoogleAccount: loadGoogleAccountMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/google/gmail", () => ({ sendMail: sendMailMock }));
vi.mock("@/lib/profile-documents/storage", () => ({ readDocumentBytes: readDocumentBytesMock }));
vi.mock("@/lib/pdf/render", () => ({ renderPdf: renderPdfMock }));
vi.mock("@/lib/profile-data", () => ({ loadProfileName: loadProfileNameMock }));
vi.mock("@/lib/settings-data", () => ({ loadSettings: loadSettingsMock }));
vi.mock("@/lib/status-changes", () => ({ applyStatusChange: applyStatusChangeMock }));

import { EXPORT_FORMAT, exportSchema } from "@/lib/data-export";
import { sendApplicationEmail } from "@/lib/google/send";

describe("sendApplicationEmail with profile documents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadGoogleAccountMock.mockResolvedValue({ email: "jane@gmail.com" });
    loadProfileNameMock.mockResolvedValue("Jane Doe");
    loadSettingsMock.mockResolvedValue({ fileNamePattern: "{name} – {company} – {doc}" });
    renderPdfMock.mockResolvedValue(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    sendMailMock.mockResolvedValue({ id: "g1", threadId: "t1" });
    prismaMock.$transaction.mockResolvedValue([]);
    applyStatusChangeMock.mockResolvedValue({ outcome: "changed", event: { id: "ev1" } });
  });

  it("attaches selected profile documents alongside tailored PDFs", async () => {
    prismaMock.application.findUnique.mockResolvedValue({
      id: "app1",
      company: "Acme",
      role: "Engineer",
      status: "DRAFT",
      groupResumeId: null,
      frozenGroupResume: null,
      documents: [
        { kind: "RESUME", units: [] },
        {
          kind: "EMAIL",
          units: [
            { id: "to", label: "To", text: "jobs@acme.example" },
            { id: "subject", label: "Subject", text: "Application" },
            { id: "body", label: "Body", text: "Hello!" },
          ],
        },
      ],
      attachments: [
        {
          document: {
            id: "doc1",
            title: "University Diploma",
            originalName: "diploma.pdf",
            mimeType: "application/pdf",
            storageKey: "11111111-1111-4111-8111-111111111111.pdf",
          },
        },
      ],
    });
    readDocumentBytesMock.mockResolvedValue(new TextEncoder().encode("%PDF-1.7\ndiploma"));

    const result = await sendApplicationEmail("app1");
    expect(result.attachments).toContain("University Diploma.pdf");
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const mailArg = sendMailMock.mock.calls[0][0];
    expect(mailArg.attachments).toHaveLength(2);
    expect(mailArg.attachments[1].fileName).toBe("University Diploma.pdf");
  });

  it("rejects sending when total MIME size exceeds Gmail's 25 MB limit", async () => {
    prismaMock.application.findUnique.mockResolvedValue({
      id: "app1",
      company: "Acme",
      role: "Engineer",
      status: "DRAFT",
      groupResumeId: null,
      frozenGroupResume: null,
      documents: [
        {
          kind: "EMAIL",
          units: [
            { id: "to", label: "To", text: "jobs@acme.example" },
            { id: "subject", label: "Subject", text: "Application" },
            { id: "body", label: "Body", text: "Hello!" },
          ],
        },
      ],
      attachments: [
        {
          document: {
            id: "doc1",
            title: "Huge Portfolio",
            originalName: "portfolio.pdf",
            mimeType: "application/pdf",
            storageKey: "11111111-1111-4111-8111-111111111111.pdf",
          },
        },
      ],
    });
    // 20 MB raw -> ~26.7 MB base64 encoded, exceeding 25 MB
    readDocumentBytesMock.mockResolvedValue(new Uint8Array(20 * 1024 * 1024));

    await expect(sendApplicationEmail("app1")).rejects.toThrow("25 MB");
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("throws a readable error when an attached document file is missing on disk", async () => {
    prismaMock.application.findUnique.mockResolvedValue({
      id: "app1",
      company: "Acme",
      role: "Engineer",
      status: "DRAFT",
      groupResumeId: null,
      frozenGroupResume: null,
      documents: [
        {
          kind: "EMAIL",
          units: [
            { id: "to", label: "To", text: "jobs@acme.example" },
            { id: "subject", label: "Subject", text: "Application" },
            { id: "body", label: "Body", text: "Hello!" },
          ],
        },
      ],
      attachments: [
        {
          document: {
            id: "doc1",
            title: "University Diploma",
            originalName: "diploma.pdf",
            mimeType: "application/pdf",
            storageKey: "11111111-1111-4111-8111-111111111111.pdf",
          },
        },
      ],
    });
    readDocumentBytesMock.mockResolvedValueOnce(null);

    await expect(sendApplicationEmail("app1")).rejects.toThrow(/missing from the server's data directory/i);
    expect(sendMailMock).not.toHaveBeenCalled();
  });
});

describe("exportSchema v21 backward compatibility", () => {
  it("parses a v20 export without profileDocuments or application attachments", () => {
    const now = "2026-12-01T10:00:00.000Z";
    const parsed = exportSchema.safeParse({
      format: EXPORT_FORMAT,
      schemaVersion: 20,
      appVersion: "1.15.0",
      exportedAt: now,
      profile: {
        fields: [],
        skills: [],
        languages: [],
        experience: [],
        education: [],
        references: [],
      },
      themes: [],
      settings: [],
      applications: [],
      postings: [],
      searches: [],
      agentCandidates: [],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.profileDocuments).toEqual([]);
    }
  });

  it("rejects invalid mimeType, category, or traversal storageKey in profileDocuments", () => {
    const now = "2026-12-01T10:00:00.000Z";
    const base = {
      format: EXPORT_FORMAT,
      schemaVersion: 21 as const,
      appVersion: "1.16.0",
      exportedAt: now,
      profile: {
        fields: [],
        skills: [],
        languages: [],
        experience: [],
        education: [],
        references: [],
      },
      themes: [],
      settings: [],
      applications: [],
      postings: [],
      searches: [],
      agentCandidates: [],
    };
    const badKey = exportSchema.safeParse({
      ...base,
      profileDocuments: [
        {
          id: "d1",
          title: "Bad",
          category: "diploma",
          originalName: "bad.pdf",
          mimeType: "application/pdf",
          sizeBytes: 100,
          sha256: "abc",
          storageKey: "../../etc/passwd",
          createdAt: now,
          updatedAt: now,
        },
      ],
    });
    expect(badKey.success).toBe(false);

    const badMime = exportSchema.safeParse({
      ...base,
      profileDocuments: [
        {
          id: "d1",
          title: "Bad",
          category: "diploma",
          originalName: "bad.html",
          mimeType: "text/html",
          sizeBytes: 100,
          sha256: "abc",
          storageKey: "11111111-1111-4111-8111-111111111111.pdf",
          createdAt: now,
          updatedAt: now,
        },
      ],
    });
    expect(badMime.success).toBe(false);
  });
});
