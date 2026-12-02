import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { envState } = vi.hoisted(() => ({
  envState: { DOSSIER_DATA_DIR: "" },
}));

vi.mock("@/lib/env", () => ({ env: envState }));

import {
  deleteAllProfileDocuments,
  profileDocumentsDir,
  readDocumentBytes,
  removeDocumentBytes,
  resolveContainedDocumentPath,
  saveDocumentBytes,
} from "./storage";

describe("profile-documents storage", () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "cfj-storage-test-"));
    envState.DOSSIER_DATA_DIR = tempDir;
  });

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("rejects path traversal and non-UUID storage keys", () => {
    expect(() => resolveContainedDocumentPath("../secret.pdf")).toThrow(/Invalid/);
    expect(() => resolveContainedDocumentPath("..\\secret.pdf")).toThrow(/Invalid/);
    expect(() => resolveContainedDocumentPath("11111111-1111-4111-8111-111111111111.exe")).toThrow(/Invalid/);
    expect(() => resolveContainedDocumentPath("not-a-uuid.pdf")).toThrow(/Invalid/);
    expect(() => resolveContainedDocumentPath("11111111-1111-4111-8111-111111111111.pdf/../../etc/passwd")).toThrow(
      /Invalid/,
    );
  });

  it("resolves valid UUID keys inside profileDocumentsDir", () => {
    const key = "11111111-1111-4111-8111-111111111111.pdf";
    const resolved = resolveContainedDocumentPath(key);
    expect(resolved).toBe(path.join(path.resolve(profileDocumentsDir()), key));
  });

  it("saves, reads, removes a single file, and wipes all files", async () => {
    const payload = new TextEncoder().encode("%PDF-1.7\nhello");
    const saved = await saveDocumentBytes(payload, "pdf");
    expect(saved.sizeBytes).toBe(payload.byteLength);
    expect(saved.sha256).toMatch(/^[0-9a-f]{64}$/);

    const readBack = await readDocumentBytes(saved.storageKey);
    expect(readBack).toEqual(payload);

    await removeDocumentBytes(saved.storageKey);
    expect(await readDocumentBytes(saved.storageKey)).toBeNull();

    const saved2 = await saveDocumentBytes(payload, "pdf");
    expect(await readDocumentBytes(saved2.storageKey)).toEqual(payload);
    await deleteAllProfileDocuments();
    expect(await readDocumentBytes(saved2.storageKey)).toBeNull();
  });
});
