import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { PROFILE_DOCUMENT_MAX_FILES, PROFILE_DOCUMENT_QUOTA_BYTES } from "@/lib/profile-documents/constants";
import { createTestClient, resetDatabase } from "@/test/db";

import { POST } from "./route";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSession: async () => ({ user: "owner" }) }));

const storage = vi.hoisted(() => ({ save: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/profile-documents/storage", () => ({
  saveDocumentBytes: storage.save,
  readDocumentBytes: vi.fn(),
  removeDocumentBytes: storage.remove,
}));

const prisma = () => db.client!;

function upload() {
  const body = new FormData();
  body.set("file", new File(["%PDF-1.7\n..."], "doc.pdf", { type: "application/pdf" }));
  return POST(
    new NextRequest("http://localhost:3000/api/profile/documents", {
      method: "POST",
      headers: { host: "localhost:3000", origin: "http://localhost:3000" },
      body,
    }),
    {},
  );
}

const row = (n: number, sizeBytes: number) => ({
  title: `Doc ${n}`,
  category: "other",
  originalName: `doc-${n}.pdf`,
  mimeType: "application/pdf",
  sizeBytes,
  sha256: "x",
  storageKey: `seed-${n}.pdf`,
});

beforeEach(async () => {
  await resetDatabase(prisma());
  vi.clearAllMocks();
  // Both uploads are held until each has passed the early check, as parallel ones can be.
  let waiting: (() => void) | undefined;
  let saved = 0;
  storage.save.mockImplementation(async (bytes: Uint8Array) => {
    const n = ++saved;
    if (n === 1) await new Promise<void>((resolve) => (waiting = resolve));
    else waiting?.();
    return { storageKey: `upload-${n}.pdf`, sha256: "x", sizeBytes: bytes.byteLength };
  });
});

afterAll(() => prisma().$disconnect());

describe("parallel uploads at the limit", () => {
  it("lets only one take the last place, and removes the other's bytes", async () => {
    await prisma().profileDocument.createMany({ data: Array.from({ length: PROFILE_DOCUMENT_MAX_FILES - 1 }, (_, n) => row(n, 1)) });

    const responses = await Promise.all([upload(), upload()]);

    expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma().profileDocument.count()).toBe(PROFILE_DOCUMENT_MAX_FILES);
    const refused = responses.find((r) => r.status === 409)!;
    expect((await refused.json()).error).toContain("uploaded documents");
    expect(storage.remove).toHaveBeenCalledTimes(1);
  });

  it("lets only one take the last of the storage", async () => {
    await prisma().profileDocument.create({ data: row(0, PROFILE_DOCUMENT_QUOTA_BYTES - 15) });

    const responses = await Promise.all([upload(), upload()]);

    expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma().profileDocument.count()).toBe(2);
    expect(storage.remove).toHaveBeenCalledTimes(1);
  });
});
