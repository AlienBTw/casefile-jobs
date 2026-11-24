import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { DocumentKind } from "@/generated/prisma/enums";
import { unitsSchema, type Unit } from "@/lib/application-data";
import { saveVersion, type VersionNote } from "@/lib/document-versions";
import { saveGroupVersion } from "@/lib/group-resumes";
import { prisma } from "@/lib/prisma";

// Changes to a tailored document's units: an edit by hand (E8-3), a
// regenerated unit (E8-4), the refine chat's edits and their undo (E8-5,
// E8-6). They can overlap, since AI work runs in the background, so every
// change reads, edits and writes in one go, and starts over if a document
// changed in between. Nothing is overwritten unseen.

/** An application's documents by kind; a missing document is absent. */
export type DocumentUnits = Partial<Record<DocumentKind, Unit[]>>;

class ChangedMeanwhile extends Error {}

const ATTEMPTS = 3;

/**
 * Lets `change` edit the application's units (in place) and make other
 * writes with `tx`, then saves the documents whose units changed, all in one
 * transaction. With `version`, each changed document also gets a version
 * (E8-10): AI changes pass one, edits by hand don't. Returns what `change`
 * returns.
 */
export async function updateDocuments<T>(
  applicationId: string,
  change: (documents: DocumentUnits, tx: Prisma.TransactionClient) => Promise<T>,
  { version }: { version?: VersionNote } = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const [rows, app] = await Promise.all([
          tx.document.findMany({ where: { applicationId } }),
          tx.application.findUnique({ where: { id: applicationId }, select: { groupResumeId: true, sentAt: true, frozenGroupResume: true } }),
        ]);
        const isFrozenGroup = app?.frozenGroupResume !== null && app?.frozenGroupResume !== undefined;
        const groupRow =
          app?.groupResumeId && app.sentAt === null && !isFrozenGroup
            ? await tx.groupResume.findUnique({ where: { id: app.groupResumeId } })
            : null;

        const documents: DocumentUnits = {};
        for (const row of rows) {
          if (row.kind === DocumentKind.RESUME && (groupRow || isFrozenGroup)) continue;
          documents[row.kind] = unitsSchema.parse(row.units);
        }
        if (groupRow) {
          documents[DocumentKind.RESUME] = unitsSchema.parse(groupRow.units);
        }
        const before = new Map(rows.map((row) => [row.kind, JSON.stringify(documents[row.kind])]));
        const beforeGroup = groupRow ? JSON.stringify(documents[DocumentKind.RESUME]) : null;

        const result = await change(documents, tx);

        if (groupRow) {
          const units = unitsSchema.parse(documents[DocumentKind.RESUME]);
          if (JSON.stringify(units) !== beforeGroup) {
            const { count } = await tx.groupResume.updateMany({
              where: { id: groupRow.id, updatedAt: groupRow.updatedAt },
              data: { units: units as Prisma.InputJsonValue },
            });
            if (count === 0) throw new ChangedMeanwhile();
            if (version) await saveGroupVersion(tx, groupRow.id, units, version);
          }
        }

        for (const row of rows) {
          if (row.kind === DocumentKind.RESUME && (groupRow || isFrozenGroup)) continue;
          const units = unitsSchema.parse(documents[row.kind]);
          if (JSON.stringify(units) === before.get(row.kind)) continue;
          // Only if nobody else saved it since it was read.
          const { count } = await tx.document.updateMany({
            where: { id: row.id, updatedAt: row.updatedAt },
            data: { units },
          });
          if (count === 0) throw new ChangedMeanwhile();
          if (version) await saveVersion(tx, row.id, units, version);
        }
        return result;
      });
    } catch (error) {
      if (!(error instanceof ChangedMeanwhile) || attempt === ATTEMPTS) throw error;
    }
  }
}
