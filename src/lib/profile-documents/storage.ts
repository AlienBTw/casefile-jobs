import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { env } from "@/lib/env";

import { PROFILE_DOCUMENT_STORAGE_KEY_RE } from "./constants";
import type { AllowedDocumentType } from "./sniffer";

/** Where uploaded profile documents live on disk, outside public/. */
export const profileDocumentsDir = () => path.join(env.DOSSIER_DATA_DIR, "profile-documents");

/**
 * Resolves a storageKey inside `profileDocumentsDir()` and verifies strict
 * path containment so traversal is impossible.
 */
export function resolveContainedDocumentPath(storageKey: string): string {
  if (!PROFILE_DOCUMENT_STORAGE_KEY_RE.test(storageKey)) {
    throw new Error("Invalid document storage key.");
  }
  const base = path.resolve(profileDocumentsDir());
  const resolved = path.resolve(base, storageKey);
  if (!resolved.startsWith(`${base}${path.sep}`)) {
    throw new Error("Document path escapes storage directory.");
  }
  return resolved;
}

/** Writes validated bytes under an opaque UUID filename and returns storage metadata. */
export async function saveDocumentBytes(
  bytes: Uint8Array,
  ext: AllowedDocumentType["ext"],
): Promise<{ storageKey: string; sha256: string; sizeBytes: number }> {
  const storageKey = `${randomUUID()}.${ext}`;
  const target = resolveContainedDocumentPath(storageKey);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await mkdir(profileDocumentsDir(), { recursive: true });
  await writeFile(target, bytes);
  return { storageKey, sha256, sizeBytes: bytes.byteLength };
}

/** Reads a stored document's bytes, or null if the file is missing on disk. */
export async function readDocumentBytes(storageKey: string): Promise<Uint8Array | null> {
  try {
    const target = resolveContainedDocumentPath(storageKey);
    return new Uint8Array(await readFile(target));
  } catch {
    return null;
  }
}

/** Returns how many of the given storage keys are missing from disk. */
export async function countMissingDocumentFiles(storageKeys: Iterable<string>): Promise<number> {
  let missing = 0;
  for (const storageKey of storageKeys) {
    try {
      await access(resolveContainedDocumentPath(storageKey));
    } catch {
      missing += 1;
    }
  }
  return missing;
}

/** Removes one stored document from disk if present. */
export async function removeDocumentBytes(storageKey: string): Promise<void> {
  try {
    const target = resolveContainedDocumentPath(storageKey);
    await unlink(target).catch(() => {});
  } catch {
    // Ignore invalid key on cleanup
  }
}

/** Removes the entire profile-documents directory (used by Delete everything). */
export async function deleteAllProfileDocuments(): Promise<void> {
  await rm(profileDocumentsDir(), { recursive: true, force: true });
}
