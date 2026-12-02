import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { lockForTransaction } from "@/lib/db-lock";

/** Serialize all search writes, including imports, without introducing a lock table. */
export async function lockAgentSearches(tx: Prisma.TransactionClient): Promise<void> {
  await lockForTransaction(tx, 621746001);
}
