import { z } from "zod";

export const PROFILE_DOCUMENT_CATEGORIES = [
  "referral",
  "certificate",
  "diploma",
  "transcript",
  "portfolio",
  "other",
] as const;

export type ProfileDocumentCategory = (typeof PROFILE_DOCUMENT_CATEGORIES)[number];

export const PROFILE_DOCUMENT_CATEGORY_LABELS: Record<ProfileDocumentCategory, string> = {
  referral: "Referral letter",
  certificate: "Certificate",
  diploma: "Diploma",
  transcript: "Transcript",
  portfolio: "Portfolio",
  other: "Other",
};

/** Max size per uploaded supporting document (8 MB, safely under Next.js 10 MB body limit). */
export const PROFILE_DOCUMENT_MAX_BYTES = 8 * 1024 * 1024;
/** Max number of stored supporting documents across the profile. */
export const PROFILE_DOCUMENT_MAX_FILES = 50;
/** Max total bytes across all stored supporting documents (100 MB). */
export const PROFILE_DOCUMENT_QUOTA_BYTES = 100 * 1024 * 1024;
/** Gmail's total raw/MIME message size limit (25 MB). */
export const GMAIL_MAX_MESSAGE_BYTES = 25 * 1024 * 1024;

export const PROFILE_DOCUMENT_ACCEPT =
  ".pdf,.png,.jpg,.jpeg,.docx,application/pdf,image/png,image/jpeg,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const PROFILE_DOCUMENT_ACCEPTED_LABEL = "PDF, PNG, JPEG, or Word (.docx) up to 8 MB";

export const ALLOWED_DOCUMENT_MIME_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;

export const PROFILE_DOCUMENT_STORAGE_KEY_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|png|jpg|docx)$/;

export const profileDocumentCategorySchema = z.enum(PROFILE_DOCUMENT_CATEGORIES);

export const profileDocumentTitleSchema = z
  .string()
  .trim()
  .min(1, "Give the document a name.")
  .max(120, "Keep the name under 120 characters.");

export function isProfileDocumentCategory(value: string): value is ProfileDocumentCategory {
  return (PROFILE_DOCUMENT_CATEGORIES as readonly string[]).includes(value);
}

export function formatDocumentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, "")} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

const MIME_TO_EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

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
    .replace(/^[.\s]+/, "")
    .trim();

  if (!cleaned) return `document.${fallbackExt}`;
  if (cleaned.length <= 120) return cleaned;

  const dot = cleaned.lastIndexOf(".");
  if (dot > 0 && cleaned.length - dot <= 10) {
    const ext = cleaned.slice(dot);
    return `${cleaned.slice(0, 120 - ext.length)}${ext}`;
  }
  return cleaned.slice(0, 120);
}

/** Returns the user-facing download/attachment filename for a supporting document. */
export function documentDownloadFileName(doc: { title: string; originalName: string; mimeType: string }): string {
  const ext = MIME_TO_EXT[doc.mimeType] ?? "bin";
  const base = doc.title.trim() || doc.originalName.trim() || "document";
  const hasExt = base.toLowerCase().endsWith(`.${ext}`);
  return sanitizeOriginalFileName(hasExt ? base : `${base}.${ext}`, ext);
}
