"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { useInDesktopApp } from "@/components/desktop-context";
import { ScreenMessage } from "@/components/screen-message";
import { Button, buttonClassName } from "@/components/ui/button";

/** What Next.js passes to an `error.tsx`. */
export type ErrorPageProps = {
  error: Error & { digest?: string };
  /** Fetches and renders the screen again. */
  retry: () => void;
};

/**
 * A screen that failed to load (E11-4), with Try again and a way elsewhere.
 * The error itself stays on the server; its digest points to the log entry.
 */
export function ScreenError({
  error,
  retry,
  title,
  children,
  elsewhere = { href: "/", label: "Go to the dashboard" },
  standalone,
  neutral,
}: ErrorPageProps & {
  /** Outside the app's shell: see ScreenMessage. */
  standalone?: boolean;
  /** Where the mode isn't known (global-error.tsx): words that are true in both. */
  neutral?: boolean;
  title: string;
  /** Extra reassurance for this screen, e.g. that a draft is kept. */
  children?: ReactNode;
  elsewhere?: { href: string; label: string };
}) {
  const desktop = useInDesktopApp();
  return (
    <ScreenMessage
      title={title}
      standalone={standalone}
      actions={
        <>
          <Button onClick={() => retry()}>Try again</Button>
          <Link href={elsewhere.href} className={buttonClassName("secondary")}>
            {elsewhere.label}
          </Link>
        </>
      }
    >
      <p>Something went wrong{desktop || neutral ? "" : " on the server"}. Nothing you saved is lost, and trying again usually sorts it out.</p>
      {children}
      {error.digest && (
        <p className="text-meta">
          If it keeps happening, the {neutral ? "" : desktop ? "app's " : "server "}log has the details under <code className="font-mono">{error.digest}</code>.
        </p>
      )}
    </ScreenMessage>
  );
}
