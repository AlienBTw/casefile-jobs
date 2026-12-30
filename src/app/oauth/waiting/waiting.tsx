"use client";

import { useEffect, useState } from "react";

import type { Collected } from "@/lib/desktop-approval";

const TEXT = {
  waiting: {
    title: "Approve this in the Casefile Jobs window",
    body: "The window comes to the front by itself. Choose Allow or Deny there, and this page carries on. If it doesn't show up, wait a few minutes and connect again from the app.",
  },
  paused: {
    title: "The Casefile Jobs window won't show this yet",
    body: "Several requests were denied or left unanswered, so the window has stopped showing them for a few minutes. Wait, then connect again from the app.",
  },
  done: { title: "Answered", body: "Going back to the app. You can close this tab." },
  gone: { title: "This request has ended", body: "It ran out or was already used. Connect again from the app." },
};

/** The system browser while the desktop window is asked (src/lib/desktop-approval.ts). */
export function Waiting({ request }: { request: string }) {
  const [status, setStatus] = useState<Collected["status"]>("waiting");

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const response = await fetch(`/api/desktop/approval/result?request=${encodeURIComponent(request)}`, { method: "POST", cache: "no-store" });
        if (response.ok) {
          const collected = (await response.json()) as Collected;
          if (stopped) return;
          setStatus(collected.status);
          if (collected.status === "done") window.location.assign(collected.url);
          if (collected.status === "done" || collected.status === "gone") return;
        }
      } catch {
        // The app may be restarting; ask again.
      }
      if (!stopped) timer = setTimeout(check, 1000);
    };
    timer = setTimeout(check, 1000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [request]);

  return (
    <div role="status" className="flex flex-col gap-3">
      <h1 className="font-serif text-section">{TEXT[status].title}</h1>
      <p className="text-sm leading-[1.6] text-muted">{TEXT[status].body}</p>
    </div>
  );
}
