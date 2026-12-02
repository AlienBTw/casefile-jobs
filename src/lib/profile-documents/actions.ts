"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { action, ActionError } from "@/lib/action";
import { prisma } from "@/lib/prisma";

import {
  PROFILE_DOCUMENT_MAX_FILES,
  profileDocumentCategorySchema,
  profileDocumentTitleSchema,
} from "./constants";
import { removeDocumentBytes } from "./storage";

/** Renames or re-categorizes a supporting document on the profile. */
export const renameProfileDocument = action(
  z.strictObject({
    id: z.string().min(1),
    title: profileDocumentTitleSchema,
    category: profileDocumentCategorySchema,
  }),
  async ({ id, title, category }, { toast }) => {
    const existing = await prisma.profileDocument.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new ActionError("That document no longer exists.");
    const updated = await prisma.profileDocument.update({
      where: { id },
      data: { title, category },
      select: { id: true, title: true, category: true, updatedAt: true },
    });
    revalidatePath("/profile");
    revalidatePath("/applications");
    toast("Document updated.");
    return { id: updated.id, title: updated.title, category: updated.category, updatedAt: updated.updatedAt.toISOString() };
  },
);

/** Deletes a supporting document from the database, any application attachments, and disk. */
export const deleteProfileDocument = action(
  z.strictObject({ id: z.string().min(1) }),
  async ({ id }, { toast }) => {
    const existing = await prisma.profileDocument.findUnique({
      where: { id },
      select: { id: true, storageKey: true },
    });
    if (!existing) throw new ActionError("That document was already deleted.");
    await prisma.profileDocument.delete({ where: { id } });
    await removeDocumentBytes(existing.storageKey);
    revalidatePath("/profile");
    revalidatePath("/applications");
    toast("Document deleted.");
    return { id };
  },
);

/** Replaces the set of profile supporting documents attached to an application. */
export const setApplicationAttachments = action(
  z.strictObject({
    applicationId: z.string().min(1),
    documentIds: z.array(z.string().min(1)).max(PROFILE_DOCUMENT_MAX_FILES),
  }),
  async ({ applicationId, documentIds }) => {
    const uniqueIds = [...new Set(documentIds)];
    await prisma.$transaction(async (tx) => {
      const app = await tx.application.findUnique({ where: { id: applicationId }, select: { id: true } });
      if (!app) throw new ActionError("That application no longer exists.");
      if (uniqueIds.length > 0) {
        const found = await tx.profileDocument.findMany({
          where: { id: { in: uniqueIds } },
          select: { id: true },
        });
        if (found.length !== uniqueIds.length) {
          throw new ActionError("One of the selected documents no longer exists. Refresh and try again.");
        }
      }
      await tx.applicationAttachment.deleteMany({ where: { applicationId } });
      if (uniqueIds.length > 0) {
        await tx.applicationAttachment.createMany({
          data: uniqueIds.map((documentId) => ({ applicationId, documentId })),
        });
      }
    });
    revalidatePath(`/applications/${applicationId}`);
    return { documentIds: uniqueIds };
  },
);
