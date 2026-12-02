import { NextResponse } from "next/server";

import { contentDisposition } from "@/lib/file-name";
import { buildProfileDocumentsZip } from "@/lib/profile-documents/data";
import { route } from "@/lib/route";

/** Downloads all uploaded profile documents as a single ZIP archive. */
export const GET = route(async () => {
  const { bytes, fileName, count } = await buildProfileDocumentsZip();
  if (count === 0) {
    return NextResponse.json(
      { error: "No uploaded profile documents to download yet." },
      { status: 404 },
    );
  }
  return new Response(Buffer.from(bytes), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": contentDisposition(fileName),
      "x-content-type-options": "nosniff",
      "content-length": String(bytes.byteLength),
    },
  });
});
