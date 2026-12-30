import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { BrandMark } from "@/components/brand-mark";
import { isDesktopApp } from "@/lib/desktop";

import { checkAuthorizeRequest } from "../authorize/request";
import { Waiting } from "./waiting";

export const metadata: Metadata = { title: "Approve in Casefile Jobs" };

/**
 * What a signed-out browser shows while an MCP app waits to be allowed in the
 * desktop app's window (/api/desktop/approval/start). It holds nothing private.
 */
export default async function WaitingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isDesktopApp()) notFound();
  const params = await searchParams;
  const { request, busy } = params;

  let problem: string | null = null;
  if (typeof request !== "string") {
    // Without a queued request: what's wrong with the app's own, checked again rather than read from the address.
    const checked = busy ? null : await checkAuthorizeRequest(params);
    problem = checked && "error" in checked ? checked.error : "Too many apps are waiting to be allowed. Answer them in the Casefile Jobs window, or wait a few minutes, then connect again.";
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-surface px-8 py-12">
      <div className="flex w-full max-w-[460px] flex-col gap-6">
        <BrandMark className="size-10" />
        {typeof request === "string" ? (
          <Waiting request={request} />
        ) : (
          <p role="alert" className="rounded-control bg-danger-surface px-3 py-2 text-sm text-error">
            {problem}
          </p>
        )}
      </div>
    </main>
  );
}
