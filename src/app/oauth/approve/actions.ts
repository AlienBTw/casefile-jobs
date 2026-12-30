"use server";

import { z } from "zod";

import { action, ActionError } from "@/lib/action";
import { isDesktopApp } from "@/lib/desktop";
import { answerApproval, pendingApproval } from "@/lib/desktop-approval";
import { isDesktopWindow } from "@/lib/desktop-window";

import { redirectBack } from "../authorize/answer";
import { checkAuthorizeRequest } from "../authorize/request";

const answer = z.object({
  request: z.string().min(1).max(64),
  allow: z.boolean(),
  grantMode: z.string().max(20).optional(),
  profileIds: z.array(z.string().min(1).max(100)).max(100).optional(),
});

const GONE = "This request isn't waiting any more. Connect again from the app.";

/**
 * Allow or Deny in the desktop app's window. What's being allowed comes from
 * the server's copy of the request, never from the page, and the code goes only
 * to the browser that's waiting for it.
 */
export const answerPendingApproval = action(answer, async ({ request, ...choice }) => {
  if (!isDesktopApp() || !(await isDesktopWindow())) throw new ActionError("Approve this in the Casefile Jobs window.");
  const params = pendingApproval(request);
  if (!params) throw new ActionError(GONE);
  const checked = await checkAuthorizeRequest(params);
  if ("error" in checked) {
    // It stopped being valid while it waited. Deny only drops it.
    if (choice.allow) throw new ActionError(checked.error);
    answerApproval(request, null, false);
    return {};
  }
  const url = await redirectBack(checked, choice);
  if (!answerApproval(request, url, choice.allow)) throw new ActionError(GONE);
  return {};
});
