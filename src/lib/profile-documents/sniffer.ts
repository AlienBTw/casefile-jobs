import { unzipSync } from "fflate";

import { PROFILE_DOCUMENT_MAX_BYTES } from "./constants";

export type AllowedDocumentType = {
  mimeType: "application/pdf" | "image/png" | "image/jpeg" | "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  ext: "pdf" | "png" | "jpg" | "docx";
};

export type SniffResult =
  | { ok: true; type: AllowedDocumentType }
  | { ok: false; error: string };

const PDF_SIG = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]; // \x89PNG\r\n\x1a\n
const JPEG_SIG = [0xff, 0xd8, 0xff]; // SOI + marker
const ZIP_SIG = [0x50, 0x4b, 0x03, 0x04]; // PK\x03\x04

const UNSUPPORTED_TYPE_ERROR =
  "Only PDF, PNG, JPEG, and Word (.docx) files are supported. Choose one of those file types.";

function startsWith(bytes: Uint8Array, sig: readonly number[]): boolean {
  if (bytes.length < sig.length) return false;
  return sig.every((byte, index) => bytes[index] === byte);
}

function isDocxArchive(bytes: Uint8Array): boolean {
  try {
    let hasContentTypes = false;
    let hasWordPart = false;
    unzipSync(bytes, {
      filter: (file) => {
        if (file.name === "[Content_Types].xml") hasContentTypes = true;
        if (file.name.startsWith("word/")) hasWordPart = true;
        return false;
      },
    });
    return hasContentTypes && hasWordPart;
  } catch {
    return false;
  }
}

/**
 * Validates file size and content magic bytes. Rejects empty files, oversized
 * files, and anything outside the PDF/PNG/JPEG/DOCX allowlist (including
 * spoofed HTML, SVG, scripts, and executables).
 */
export function sniffProfileDocument(bytes: Uint8Array): SniffResult {
  if (bytes.length === 0) {
    return {
      ok: false,
      error: "That file is empty. Choose a non-empty PDF, PNG, JPEG, or Word (.docx) file.",
    };
  }
  if (bytes.length > PROFILE_DOCUMENT_MAX_BYTES) {
    return {
      ok: false,
      error: "That file is over 8 MB. Compress or split it first, then try uploading again.",
    };
  }

  if (startsWith(bytes, PDF_SIG)) {
    return { ok: true, type: { mimeType: "application/pdf", ext: "pdf" } };
  }
  if (startsWith(bytes, PNG_SIG)) {
    return { ok: true, type: { mimeType: "image/png", ext: "png" } };
  }
  if (startsWith(bytes, JPEG_SIG)) {
    return { ok: true, type: { mimeType: "image/jpeg", ext: "jpg" } };
  }
  if (startsWith(bytes, ZIP_SIG) && isDocxArchive(bytes)) {
    return {
      ok: true,
      type: {
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ext: "docx",
      },
    };
  }

  return { ok: false, error: UNSUPPORTED_TYPE_ERROR };
}

/**
 * Strips directory traversal, NUL bytes, control characters, and reserved
 * filesystem characters from an uploaded filename.
 */
export function sanitizeOriginalFileName(raw: string, fallbackExt: string): string {
  const withoutNul = raw.replace(/\0/g, "");
  const base = withoutNul.split(/[/\\]/).pop() ?? "";
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");

  if (!cleaned) return `document.${fallbackExt}`;
  if (cleaned.length <= 120) return cleaned;

  const dot = cleaned.lastIndexOf(".");
  if (dot > 0 && cleaned.length - dot <= 10) {
    const ext = cleaned.slice(dot);
    return `${cleaned.slice(0, 120 - ext.length)}${ext}`;
  }
  return cleaned.slice(0, 120);
}

/** Derives a human-readable default title from a sanitized filename. */
export function defaultTitleFromFileName(safeName: string): string {
  const stripped = safeName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!stripped) return "Supporting document";
  return stripped.slice(0, 120);
}
