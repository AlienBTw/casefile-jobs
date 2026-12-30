"use client";

import { useTransition } from "react";

import { Button } from "@/components/ui/button";

import { answerPendingApproval } from "./actions";

/** Drops a request that stopped being valid while it waited. */
export function Dismiss({ pendingId }: { pendingId: string }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button type="button" variant="secondary" disabled={pending} onClick={() => startTransition(async () => void (await answerPendingApproval({ request: pendingId, allow: false })))}>
      Dismiss
    </Button>
  );
}
