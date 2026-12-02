import "server-only";

import { zipSync, type Zippable } from "fflate";

import { prisma } from "@/lib/prisma";

import {
  isProfileDocumentCategory,
  PROFILE_DOCUMENT_MAX_FILES,
  PROFILE_DOCUMENT_QUOTA_BYTES,
  type ProfileDocumentCategory,
} from "./constants";
import { sanitizeOriginalFileName } from "./sniffer";
import { readDocumentBytes } from "./storage";

export type ProfileDocumentView = {
  id: string;
  title: string;
  category: ProfileDocumentCategory;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  applicationCount: number;
  createdAt: string;
  updatedAt: string;
};

export type ProfileDocumentQuota = {
  count: number;
  totalBytes: number;
  maxFiles: number;
  maxTotalBytes: number;
};

export type ApplicationDocumentAttachment = {
  id: string;
  title: string;
  category: ProfileDocumentCategory;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  attached: boolean;
};

const MIME_TO_EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

export function documentDownloadFileName(doc: { title: string; originalName: string; mimeType: string }): string {
  const ext = MIME_TO_EXT[doc.mimeType] ?? "bin";
  const base = doc.title.trim() || doc.originalName.trim() || "document";
  const hasExt = base.toLowerCase().endsWith(`.${ext}`);
  return sanitizeOriginalFileName(hasExt ? base : `${base}.${ext}`, ext);
}

/** Lists all uploaded supporting documents (without exposing server storage keys). */
export async function listProfileDocuments(): Promise<ProfileDocumentView[]> {
  const rows = await prisma.profileDocument.findMany({
    orderBy: [{ createdAt: "desc" }],
    select: {
      id: true,
      title: true,
      category: true,
      originalName: true,
      mimeType: true,
      sizeBytes: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { applications: true } },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    category: isProfileDocumentCategory(row.category) ? row.category : "other",
    originalName: row.originalName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    applicationCount: row._count.applications,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/** Current count and byte usage against the profile documents quota. */
export async function getProfileDocumentQuota(): Promise<ProfileDocumentQuota> {
  const agg = await prisma.profileDocument.aggregate({
    _count: { _all: true },
    _sum: { sizeBytes: true },
  });
  return {
    count: agg._count._all,
    totalBytes: agg._sum.sizeBytes ?? 0,
    maxFiles: PROFILE_DOCUMENT_MAX_FILES,
    maxTotalBytes: PROFILE_DOCUMENT_QUOTA_BYTES,
  };
}

/** Lists all profile documents with whether each is attached to `applicationId`. */
export async function listDocumentsForApplication(applicationId: string): Promise<ApplicationDocumentAttachment[]> {
  const [docs, attached] = await Promise.all([
    prisma.profileDocument.findMany({
      orderBy: [{ createdAt: "desc" }],
      select: {
        id: true,
        title: true,
        category: true,
        originalName: true,
        mimeType: true,
        sizeBytes: true,
      },
    }),
    prisma.applicationAttachment.findMany({
      where: { applicationId },
      select: { documentId: true },
    }),
  ]);
  const attachedSet = new Set(attached.map((row) => row.documentId));
  return docs.map((doc) => ({
    id: doc.id,
    title: doc.title,
    category: isProfileDocumentCategory(doc.category) ? doc.category : "other",
    originalName: doc.originalName,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    attached: attachedSet.has(doc.id),
  }));
}

function uniqueZipName(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
    candidate = `${stem} (${n})${ext}`;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

/** Builds a ZIP archive of all uploaded profile documents on disk. */
export async function buildProfileDocumentsZip(now = new Date()): Promise<{
  bytes: Uint8Array;
  fileName: string;
  count: number;
  missing: number;
}> {
  const docs = await prisma.profileDocument.findMany({
    orderBy: [{ createdAt: "asc" }],
    select: { title: true, originalName: true, mimeType: true, storageKey: true },
  });
  const entries: Zippable = {};
  const taken = new Set<string>();
  let count = 0;
  let missing = 0;
  for (const doc of docs) {
    const data = await readDocumentBytes(doc.storageKey);
    if (!data) {
      missing++;
      continue;
    }
    const name = uniqueZipName(documentDownloadFileName(doc), taken);
    entries[name] = [data, { level: 0 }];
    count++;
  }
  const pad = (v: number) => String(v).padStart(2, "0");
  const fileName = `casefile-jobs-profile-documents-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.zip`;
  return { bytes: zipSync(entries), fileName, count, missing };
}
