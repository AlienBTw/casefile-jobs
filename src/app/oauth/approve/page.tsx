import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { verifySession } from "@/lib/auth/session";
import { isDesktopApp } from "@/lib/desktop";
import { pendingApproval } from "@/lib/desktop-approval";
import { isDesktopWindow } from "@/lib/desktop-window";
import { listProfiles } from "@/lib/profiles";

import { Consent } from "../authorize/consent";
import { ConsentScreen } from "../authorize/consent-screen";
import { checkAuthorizeRequest } from "../authorize/request";
import { Dismiss } from "./dismiss";

export const metadata: Metadata = { title: "Connect an app" };

/**
 * The consent screen the desktop app lays over its window when an MCP app asks
 * to connect (src/lib/desktop-approval.ts). Only that window sees it.
 */
export default async function ApprovePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await verifySession();
  if (!isDesktopApp() || !(await isDesktopWindow())) notFound();
  const { request } = await searchParams;
  const id = typeof request === "string" ? request : "";
  const params = pendingApproval(id);
  if (!params) return <ConsentScreen checked={{ error: "This request isn't waiting any more. Connect again from the app." }} />;
  const checked = await checkAuthorizeRequest(params);
  const profiles = "error" in checked ? [] : await listProfiles();

  return (
    <ConsentScreen checked={checked}>
      {"error" in checked ? (
        <Dismiss pendingId={id} />
      ) : (
        <>
          <p className="text-sm font-medium">Didn&apos;t just connect an app yourself? Press Deny.</p>
          <Consent pendingId={id} profiles={profiles} />
        </>
      )}
    </ConsentScreen>
  );
}
