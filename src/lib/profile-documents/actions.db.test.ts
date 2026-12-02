import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase } from "@/test/db";

import { deleteProfileDocument, renameProfileDocument, setApplicationAttachments } from "./actions";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({ persistent: false, issuedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const dataDir = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/env", () => ({
  env: {
    get DOSSIER_DATA_DIR() {
      return dataDir.path;
    },
  },
}));

const prisma = () => db.client!;

beforeEach(async () => {
  dataDir.path = await mkdtemp(path.join(tmpdir(), "dossier-profile-docs-"));
  await resetDatabase(prisma());
});

afterAll(async () => {
  await rm(dataDir.path, { recursive: true, force: true });
  await prisma().$disconnect();
});

describe("profile document actions (DB)", () => {
  it("renameProfileDocument updates title and category, and rejects missing ID or invalid input", async () => {
    await prisma().profileDocument.create({
      data: {
        id: "doc-1",
        title: "Old Name",
        category: "other",
        originalName: "doc.pdf",
        mimeType: "application/pdf",
        sizeBytes: 100,
        sha256: "a".repeat(64),
        storageKey: "11111111-1111-4111-8111-111111111111.pdf",
      },
    });

    const renamed = await renameProfileDocument({ id: "doc-1", title: "Master Diploma", category: "diploma" });
    expect(renamed).toMatchObject({
      ok: true,
      data: { id: "doc-1", title: "Master Diploma", category: "diploma" },
    });
    const row = await prisma().profileDocument.findUniqueOrThrow({ where: { id: "doc-1" } });
    expect(row.title).toBe("Master Diploma");
    expect(row.category).toBe("diploma");

    const missing = await renameProfileDocument({ id: "missing-id", title: "Valid", category: "other" });
    expect(missing).toEqual({ ok: false, error: "That document no longer exists." });

    const invalid = await renameProfileDocument({ id: "doc-1", title: "   ", category: "other" });
    expect(invalid.ok).toBe(false);
  });

  it("deleteProfileDocument deletes the DB row, cascades attachments, unlinks the disk file, and rejects already-deleted IDs", async () => {
    const key = "22222222-2222-4222-8222-222222222222.pdf";
    const filePath = path.join(dataDir.path, "profile-documents", key);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, new Uint8Array([1, 2, 3]));

    await prisma().profileDocument.create({
      data: {
        id: "doc-del",
        title: "Transcript",
        category: "transcript",
        originalName: "transcript.pdf",
        mimeType: "application/pdf",
        sizeBytes: 3,
        sha256: "b".repeat(64),
        storageKey: key,
      },
    });
    await prisma().application.create({ data: { id: "app-1", company: "Acme" } });
    await prisma().applicationAttachment.create({ data: { applicationId: "app-1", documentId: "doc-del" } });

    const result = await deleteProfileDocument({ id: "doc-del" });
    expect(result).toMatchObject({ ok: true, data: { id: "doc-del" } });
    expect(await prisma().profileDocument.findUnique({ where: { id: "doc-del" } })).toBeNull();
    expect(await prisma().applicationAttachment.count({ where: { documentId: "doc-del" } })).toBe(0);
    await expect(access(filePath)).rejects.toThrow();

    const again = await deleteProfileDocument({ id: "doc-del" });
    expect(again).toEqual({ ok: false, error: "That document was already deleted." });
  });

  it("setApplicationAttachments replaces attachments, deduplicates documentIds, and rejects missing application or document", async () => {
    await prisma().application.create({ data: { id: "app-1", company: "Acme" } });
    await prisma().profileDocument.createMany({
      data: [
        {
          id: "doc-a",
          title: "Doc A",
          category: "referral",
          originalName: "a.pdf",
          mimeType: "application/pdf",
          sizeBytes: 10,
          sha256: "c".repeat(64),
          storageKey: "33333333-3333-4333-8333-333333333333.pdf",
        },
        {
          id: "doc-b",
          title: "Doc B",
          category: "certificate",
          originalName: "b.pdf",
          mimeType: "application/pdf",
          sizeBytes: 10,
          sha256: "d".repeat(64),
          storageKey: "44444444-4444-4444-8444-444444444444.pdf",
        },
      ],
    });

    const first = await setApplicationAttachments({ applicationId: "app-1", documentIds: ["doc-a", "doc-a", "doc-b"] });
    expect(first).toEqual({ ok: true, data: { documentIds: ["doc-a", "doc-b"] } });
    expect((await prisma().applicationAttachment.findMany({ where: { applicationId: "app-1" }, orderBy: { documentId: "asc" } })).map((r) => r.documentId)).toEqual([
      "doc-a",
      "doc-b",
    ]);

    const replaced = await setApplicationAttachments({ applicationId: "app-1", documentIds: ["doc-b"] });
    expect(replaced).toEqual({ ok: true, data: { documentIds: ["doc-b"] } });
    expect((await prisma().applicationAttachment.findMany({ where: { applicationId: "app-1" } })).map((r) => r.documentId)).toEqual(["doc-b"]);

    const badApp = await setApplicationAttachments({ applicationId: "missing-app", documentIds: ["doc-b"] });
    expect(badApp).toEqual({ ok: false, error: "That application no longer exists." });

    const badDoc = await setApplicationAttachments({ applicationId: "app-1", documentIds: ["missing-doc"] });
    expect(badDoc).toEqual({ ok: false, error: "One of the selected documents no longer exists. Refresh and try again." });
  });
});
