import "server-only";

import { zipSync, type Zippable } from "fflate";

import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

import {
  documentDownloadFileName,
  formatDocumentBytes,
  isProfileDocumentCategory,
  PROFILE_DOCUMENT_MAX_FILES,
  PROFILE_DOCUMENT_QUOTA_BYTES,
  type ProfileDocumentCategory,
} from "./constants";
import { readDocumentBytes } from "./storage";

export { documentDownloadFileName };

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
export async function getProfileDocumentQuota(db: Prisma.TransactionClient = prisma): Promise<ProfileDocumentQuota> {
  const agg = await db.profileDocument.aggregate({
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

/** Why a file of `bytes` doesn't fit in what's left, or null when it does. */
export function profileDocumentQuotaRefusal(quota: ProfileDocumentQuota, bytes: number): string | null {
  if (quota.count >= PROFILE_DOCUMENT_MAX_FILES) {
    return `You already have ${PROFILE_DOCUMENT_MAX_FILES} uploaded documents. Delete one you no longer need before uploading another.`;
  }
  if (quota.totalBytes + bytes > PROFILE_DOCUMENT_QUOTA_BYTES) {
    return `That would exceed the ${formatDocumentBytes(PROFILE_DOCUMENT_QUOTA_BYTES)} document storage limit. Delete an older document first.`;
  }
  return null;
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
