import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import {
  formatDocumentBytes,
  PROFILE_DOCUMENT_MAX_BYTES,
  PROFILE_DOCUMENT_MAX_FILES,
  PROFILE_DOCUMENT_QUOTA_BYTES,
  profileDocumentCategorySchema,
  profileDocumentTitleSchema,
} from "@/lib/profile-documents/constants";
import { getProfileDocumentQuota, listProfileDocuments } from "@/lib/profile-documents/data";
import {
  defaultTitleFromFileName,
  sanitizeOriginalFileName,
  sniffProfileDocument,
} from "@/lib/profile-documents/sniffer";
import { removeDocumentBytes, saveDocumentBytes } from "@/lib/profile-documents/storage";
import { route } from "@/lib/route";

/** Lists all uploaded supporting documents and quota usage. */
export const GET = route(async () => {
  const [documents, quota] = await Promise.all([listProfileDocuments(), getProfileDocumentQuota()]);
  return NextResponse.json({ documents, quota });
});

/**
 * Uploads a supporting document (PDF, PNG, JPEG, or DOCX, max 8 MB) via
 * multipart/form-data. A Route Handler is used because Server Actions cap at 1 MB.
 */
export const POST = route(async (request) => {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  // Multipart overhead is small; reject anything clearly over 9 MB before buffering.
  if (Number.isFinite(contentLength) && contentLength > PROFILE_DOCUMENT_MAX_BYTES + 1024 * 1024) {
    return NextResponse.json(
      { error: "That file is over 8 MB. Compress or split it first, then try uploading again." },
      { status: 413 },
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Choose a file to upload first." },
      { status: 400 },
    );
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Choose a file to upload first." }, { status: 400 });
  }

  const rawBytes = new Uint8Array(await file.arrayBuffer());
  const sniffed = sniffProfileDocument(rawBytes);
  if (!sniffed.ok) {
    const status = rawBytes.length > PROFILE_DOCUMENT_MAX_BYTES ? 413 : 400;
    return NextResponse.json({ error: sniffed.error }, { status });
  }

  const quota = await getProfileDocumentQuota();
  if (quota.count >= PROFILE_DOCUMENT_MAX_FILES) {
    return NextResponse.json(
      {
        error: `You already have ${PROFILE_DOCUMENT_MAX_FILES} uploaded documents. Delete one you no longer need before uploading another.`,
      },
      { status: 409 },
    );
  }
  if (quota.totalBytes + rawBytes.byteLength > PROFILE_DOCUMENT_QUOTA_BYTES) {
    return NextResponse.json(
      {
        error: `That would exceed the ${formatDocumentBytes(PROFILE_DOCUMENT_QUOTA_BYTES)} document storage limit. Delete an older document first.`,
      },
      { status: 409 },
    );
  }

  const rawCategory = formData.get("category");
  const parsedCategory = profileDocumentCategorySchema.safeParse(
    typeof rawCategory === "string" && rawCategory.trim() ? rawCategory.trim() : "other",
  );
  if (!parsedCategory.success) {
    return NextResponse.json({ error: "Choose a valid document category." }, { status: 400 });
  }

  const originalName = sanitizeOriginalFileName(file.name || "", sniffed.type.ext);
  const rawTitle = formData.get("title");
  const candidateTitle =
    typeof rawTitle === "string" && rawTitle.trim()
      ? rawTitle.trim()
      : defaultTitleFromFileName(originalName);
  const parsedTitle = profileDocumentTitleSchema.safeParse(candidateTitle);
  if (!parsedTitle.success) {
    return NextResponse.json(
      { error: parsedTitle.error.issues[0]?.message ?? "Give the document a shorter name." },
      { status: 400 },
    );
  }

  const stored = await saveDocumentBytes(rawBytes, sniffed.type.ext);
  try {
    const created = await prisma.profileDocument.create({
      data: {
        title: parsedTitle.data,
        category: parsedCategory.data,
        originalName,
        mimeType: sniffed.type.mimeType,
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
        storageKey: stored.storageKey,
      },
      select: {
        id: true,
        title: true,
        category: true,
        originalName: true,
        mimeType: true,
        sizeBytes: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    revalidatePath("/profile");
    revalidatePath("/applications");
    const nextQuota = await getProfileDocumentQuota();
    return NextResponse.json(
      {
        document: {
          ...created,
          category: parsedCategory.data,
          applicationCount: 0,
          createdAt: created.createdAt.toISOString(),
          updatedAt: created.updatedAt.toISOString(),
        },
        quota: nextQuota,
      },
      { status: 201 },
    );
  } catch (error) {
    await removeDocumentBytes(stored.storageKey);
    throw error;
  }
});
