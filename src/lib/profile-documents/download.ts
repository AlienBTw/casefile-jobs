"use client";

import { fileNameFrom } from "@/components/documents/download-pdf-button";
import { messages } from "@/lib/messages";
import { saveFile } from "@/lib/save-file";

/**
 * Fetches a profile supporting document and saves it via Blob URL so error
 * responses (e.g., 410 missing file on disk or 401 session expired) surface as
 * readable messages instead of navigating to raw JSON.
 */
export async function fetchAndSaveProfileDocument(
  id: string,
  fallbackFileName: string,
  desktop: boolean,
):Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const response = await fetch(`/api/profile/documents/${id}`);
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      const error =
        body?.error ??
        (response.status === 401
          ? "Your session expired. Sign in again, then try downloading."
          : desktop ? messages.unexpectedHere : messages.unexpected);
      return { ok: false, error };
    }
    const blob = await response.blob();
    const fileName = fileNameFrom(response.headers.get("content-disposition")) ?? fallbackFileName;
    saveFile(blob, fileName);
    return { ok: true };
  } catch {
    return { ok: false, error: messages.offline };
  }
}
