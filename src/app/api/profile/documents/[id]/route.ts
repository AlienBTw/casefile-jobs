import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

import { isDesktopApp } from "@/lib/desktop";
import { contentDisposition } from "@/lib/file-name";
import { prisma } from "@/lib/prisma";
import { documentDownloadFileName } from "@/lib/profile-documents/data";
import { readDocumentBytes, removeDocumentBytes } from "@/lib/profile-documents/storage";
import { route } from "@/lib/route";

/** Downloads a single uploaded profile document as an attachment with nosniff. */
export const GET = route<RouteContext<"/api/profile/documents/[id]">>(async (_request, { params }) => {
  const { id } = await params;
  const doc = await prisma.profileDocument.findUnique({
    where: { id },
    select: { title: true, originalName: true, mimeType: true, storageKey: true },
  });
  if (!doc) {
    return NextResponse.json({ error: "That document no longer exists." }, { status: 404 });
  }

  const bytes = await readDocumentBytes(doc.storageKey);
  if (!bytes) {
    return NextResponse.json(
      { error: `That file is missing from ${isDesktopApp() ? "the data folder on this computer" : "the server's data directory"}. Re-upload it on your profile.` },
      { status: 410 },
    );
  }

  const fileName = documentDownloadFileName(doc);
  return new Response(Buffer.from(bytes), {
    headers: {
      "content-type": doc.mimeType || "application/octet-stream",
      "content-disposition": contentDisposition(fileName),
      "x-content-type-options": "nosniff",
      "content-length": String(bytes.byteLength),
    },
  });
});

/** Deletes one uploaded profile document from the database and disk. */
export const DELETE = route<RouteContext<"/api/profile/documents/[id]">>(async (_request, { params }) => {
  const { id } = await params;
  const doc = await prisma.profileDocument.findUnique({
    where: { id },
    select: { id: true, storageKey: true },
  });
  if (!doc) {
    return NextResponse.json({ error: "That document was already deleted." }, { status: 404 });
  }

  await prisma.profileDocument.delete({ where: { id: doc.id } });
  await removeDocumentBytes(doc.storageKey);
  revalidatePath("/profile");
  revalidatePath("/applications");
  return NextResponse.json({ ok: true, id: doc.id });
});
