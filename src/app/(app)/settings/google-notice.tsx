"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { useInDesktopApp } from "@/components/desktop-context";
import { toast } from "@/components/toast";

import { callbackMessage } from "./google-section";

/** Says how connecting Google went, once, then tidies `?google=` out of the address. */
export function GoogleNotice({ outcome }: { outcome: string | null }) {
  const router = useRouter();
  const desktop = useInDesktopApp();
  useEffect(() => {
    if (!outcome) return;
    const message = callbackMessage(outcome, desktop);
    if (message) toast(message);
    router.replace("/settings?section=google", { scroll: false });
  }, [outcome, router, desktop]);
  return null;
}
