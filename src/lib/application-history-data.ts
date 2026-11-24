import "server-only";

import { DocumentKind } from "@/generated/prisma/enums";
import { editsSchema } from "@/lib/application-data";
import { historyFeed, type HistoryEntry } from "@/lib/application-history";
import { prisma } from "@/lib/prisma";

/** An application's history (E30-11): its documents' versions and the questions answered, newest first. */
export async function loadHistory(applicationId: string, messages: readonly { id: string; role: "USER" | "AI"; text: string; edits: unknown; writtenWith: string | null; createdAt: Date; undone: boolean }[]): Promise<HistoryEntry[]> {
  const [versions, app] = await Promise.all([
    prisma.documentVersion.findMany({
      where: { document: { applicationId } },
      select: { id: true, cause: true, detail: true, createdAt: true, document: { select: { kind: true } } },
    }),
    prisma.application.findUnique({
      where: { id: applicationId },
      select: { groupResumeId: true, sentAt: true, frozenGroupResume: true },
    }),
  ]);
  const groupVersions =
    app?.groupResumeId && app.sentAt === null && app.frozenGroupResume === null
      ? await prisma.groupResumeVersion.findMany({
          where: { groupResumeId: app.groupResumeId },
          select: { id: true, cause: true, detail: true, createdAt: true },
        })
      : [];
  return historyFeed({
    versions: [
      ...versions.map(({ document, ...version }) => ({ ...version, document: document.kind })),
      ...groupVersions.map((version) => ({ ...version, document: DocumentKind.RESUME })),
    ],
    messages: messages.map(({ edits, ...message }) => {
      const parsed = editsSchema.safeParse(edits);
      return { ...message, hasEdits: parsed.success && parsed.data.length > 0 };
    }),
  });
}
