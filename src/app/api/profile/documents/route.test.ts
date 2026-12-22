import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSessionMock, prismaMock, saveDocumentBytesMock, readDocumentBytesMock, removeDocumentBytesMock } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  prismaMock: {
    profileDocument: {
      findMany: vi.fn(),
      aggregate: vi.fn(),
      create: vi.fn(),
      findUnique: vi.fn(),
      delete: vi.fn(),
    },
    // The upload creates its row in a transaction; here that's the same mock.
    $transaction: vi.fn(),
  },
  saveDocumentBytesMock: vi.fn(),
  readDocumentBytesMock: vi.fn(),
  removeDocumentBytesMock: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/db-lock", () => ({ lockForTransaction: vi.fn() }));
vi.mock("@/lib/profile-documents/storage", () => ({
  saveDocumentBytes: saveDocumentBytesMock,
  readDocumentBytes: readDocumentBytesMock,
  removeDocumentBytes: removeDocumentBytesMock,
}));

import { GET as listRoute, POST as uploadRoute } from "./route";
import { DELETE as deleteRoute, GET as downloadRoute } from "./[id]/route";
import { GET as zipRoute } from "./zip/route";

function postFormRequest(formData: FormData): NextRequest {
  return new NextRequest("http://localhost:3000/api/profile/documents", {
    method: "POST",
    headers: {
      host: "localhost:3000",
      origin: "http://localhost:3000",
    },
    body: formData,
  });
}

describe("/api/profile/documents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionMock.mockResolvedValue({ user: "owner" });
    prismaMock.$transaction.mockImplementation((run: (tx: unknown) => unknown) => run(prismaMock));
    prismaMock.profileDocument.aggregate.mockResolvedValue({
      _count: { _all: 0 },
      _sum: { sizeBytes: 0 },
    });
  });

  it("returns 401 when signed out", async () => {
    getSessionMock.mockResolvedValueOnce(null);
    const res = await listRoute(new NextRequest("http://localhost:3000/api/profile/documents"), {});
    expect(res.status).toBe(401);
  });

  it("rejects spoofed SVG/HTML disguised as .pdf", async () => {
    const formData = new FormData();
    formData.set("file", new File(["<svg><script>alert(1)</script></svg>"], "evil.pdf", { type: "application/pdf" }));
    const res = await uploadRoute(postFormRequest(formData), {});
    expect(res.status).toBe(400);
    expect(saveDocumentBytesMock).not.toHaveBeenCalled();
  });

  it("uploads a valid PDF with sanitized filename and returns 201", async () => {
    const now = new Date("2026-12-02T10:00:00.000Z");
    saveDocumentBytesMock.mockResolvedValue({
      storageKey: "11111111-1111-4111-8111-111111111111.pdf",
      sha256: "deadbeef",
      sizeBytes: 12,
    });
    prismaMock.profileDocument.create.mockResolvedValue({
      id: "doc-1",
      title: "Referral Letter",
      category: "referral",
      originalName: "passwd.pdf",
      mimeType: "application/pdf",
      sizeBytes: 12,
      createdAt: now,
      updatedAt: now,
    });

    const formData = new FormData();
    formData.set("file", new File(["%PDF-1.7\n..."], "../../etc/passwd.pdf", { type: "application/pdf" }));
    formData.set("title", "Referral Letter");
    formData.set("category", "referral");

    const res = await uploadRoute(postFormRequest(formData), {});
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.document.title).toBe("Referral Letter");
    expect(body.document.originalName).toBe("passwd.pdf");
    expect(body.document.storageKey).toBeUndefined();
  });

  it("serves downloads with Content-Disposition attachment and nosniff", async () => {
    prismaMock.profileDocument.findUnique.mockResolvedValue({
      title: "My Diploma",
      originalName: "diploma.pdf",
      mimeType: "application/pdf",
      storageKey: "11111111-1111-4111-8111-111111111111.pdf",
    });
    readDocumentBytesMock.mockResolvedValue(new TextEncoder().encode("%PDF-1.7\n"));

    const res = await downloadRoute(
      new NextRequest("http://localhost:3000/api/profile/documents/doc-1"),
      { params: Promise.resolve({ id: "doc-1" }) },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("attachment;");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-type")).toBe("application/pdf");
  });

  it("returns 410 when the file is missing from disk", async () => {
    prismaMock.profileDocument.findUnique.mockResolvedValue({
      title: "My Diploma",
      originalName: "diploma.pdf",
      mimeType: "application/pdf",
      storageKey: "11111111-1111-4111-8111-111111111111.pdf",
    });
    readDocumentBytesMock.mockResolvedValue(null);

    const res = await downloadRoute(
      new NextRequest("http://localhost:3000/api/profile/documents/doc-1"),
      { params: Promise.resolve({ id: "doc-1" }) },
    );
    expect(res.status).toBe(410);
  });

  it("deletes DB row and disk file on DELETE", async () => {
    prismaMock.profileDocument.findUnique.mockResolvedValue({
      id: "doc-1",
      storageKey: "11111111-1111-4111-8111-111111111111.pdf",
    });
    prismaMock.profileDocument.delete.mockResolvedValue({ id: "doc-1" });

    const res = await deleteRoute(
      new NextRequest("http://localhost:3000/api/profile/documents/doc-1", {
        method: "DELETE",
        headers: { host: "localhost:3000", origin: "http://localhost:3000" },
      }),
      { params: Promise.resolve({ id: "doc-1" }) },
    );
    expect(res.status).toBe(200);
    expect(removeDocumentBytesMock).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111.pdf");
  });

  it("rejects uploads over 8 MB with 413", async () => {
    const req = new NextRequest("http://localhost:3000/api/profile/documents", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-length": String(10 * 1024 * 1024),
      },
      body: new FormData(),
    });
    const res = await uploadRoute(req, {});
    expect(res.status).toBe(413);
    expect(saveDocumentBytesMock).not.toHaveBeenCalled();
  });

  it("enforces the 50-file quota with 409", async () => {
    prismaMock.profileDocument.aggregate.mockResolvedValueOnce({
      _count: { _all: 50 },
      _sum: { sizeBytes: 1024 },
    });
    const formData = new FormData();
    formData.set("file", new File(["%PDF-1.7\n..."], "doc.pdf", { type: "application/pdf" }));
    const res = await uploadRoute(postFormRequest(formData), {});
    expect(res.status).toBe(409);
    expect(saveDocumentBytesMock).not.toHaveBeenCalled();
  });

  it("enforces the 100 MB total storage quota with 409", async () => {
    prismaMock.profileDocument.aggregate.mockResolvedValueOnce({
      _count: { _all: 1 },
      _sum: { sizeBytes: 100 * 1024 * 1024 },
    });
    const formData = new FormData();
    formData.set("file", new File(["%PDF-1.7\n..."], "doc.pdf", { type: "application/pdf" }));
    const res = await uploadRoute(postFormRequest(formData), {});
    expect(res.status).toBe(409);
    expect(saveDocumentBytesMock).not.toHaveBeenCalled();
  });

  it("serves ZIP downloads with attachment + nosniff and explains missing files", async () => {
    getSessionMock.mockResolvedValueOnce(null);
    const unauth = await zipRoute(new NextRequest("http://localhost:3000/api/profile/documents/zip"), {});
    expect(unauth.status).toBe(401);

    prismaMock.profileDocument.findMany.mockResolvedValueOnce([]);
    const empty = await zipRoute(new NextRequest("http://localhost:3000/api/profile/documents/zip"), {});
    expect(empty.status).toBe(404);
    expect((await empty.json()).error).toContain("No uploaded profile documents");

    prismaMock.profileDocument.findMany.mockResolvedValueOnce([
      {
        title: "Missing",
        originalName: "missing.pdf",
        mimeType: "application/pdf",
        storageKey: "11111111-1111-4111-8111-111111111111.pdf",
      },
    ]);
    readDocumentBytesMock.mockResolvedValueOnce(null);
    const missing = await zipRoute(new NextRequest("http://localhost:3000/api/profile/documents/zip"), {});
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toContain("missing from the server's data directory");

    prismaMock.profileDocument.findMany.mockResolvedValueOnce([
      {
        title: "Diploma",
        originalName: "diploma.pdf",
        mimeType: "application/pdf",
        storageKey: "11111111-1111-4111-8111-111111111111.pdf",
      },
    ]);
    readDocumentBytesMock.mockResolvedValueOnce(new TextEncoder().encode("%PDF-1.7\nok"));
    const ok = await zipRoute(new NextRequest("http://localhost:3000/api/profile/documents/zip"), {});
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/zip");
    expect(ok.headers.get("content-disposition")).toContain("attachment;");
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
  });
});
