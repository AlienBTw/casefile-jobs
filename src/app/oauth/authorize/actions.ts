"use server";

import { z } from "zod";

import { action, ActionError } from "@/lib/action";
import { parseGrantChoice } from "@/lib/connector/grant";
import { issueCode } from "@/lib/connector/oauth";
import { listProfiles } from "@/lib/profiles";

import { checkAuthorizeRequest } from "./request";

const request = z.object({
  client_id: z.string().max(4000),
  redirect_uri: z.string().max(2000),
  code_challenge: z.string().max(200),
  code_challenge_method: z.string().max(20),
  state: z.string().max(2000),
  resource: z.string().max(2000),
  scope: z.string().max(200).optional(),
  allow: z.boolean(),
  grantMode: z.string().max(20).optional(),
  profileIds: z.array(z.string().min(1).max(100)).max(100).optional(),
});

/**
 * Allow or Deny on the consent page (#221): where to send the browser back
 * to Claude, with a code or with "access_denied". The page navigates there
 * itself, since the page's form-action policy keeps forms on this site.
 */
export const answerConnector = action(request, async (input) => {
  const { allow, grantMode, profileIds, ...params } = input;
  const checked = await checkAuthorizeRequest({ ...params, response_type: "code" });
  if ("error" in checked) throw new ActionError(checked.error);
  const back = new URL(checked.redirectUri);
  if (!allow) {
    back.searchParams.set("error", "access_denied");
    if (checked.state) back.searchParams.set("state", checked.state);
    return { url: back.toString() };
  }
  const existingIds = (await listProfiles()).map((profile) => profile.id);
  const mode = grantMode === "chosen" ? "fixed" : grantMode === "all" ? "all" : undefined;
  const choice = parseGrantChoice({ mode, profileIds }, existingIds);
  if ("error" in choice) throw new ActionError(choice.error);
  back.searchParams.set("code", await issueCode({ ...checked, profileIds: choice.profileIds }));
  if (checked.state) back.searchParams.set("state", checked.state);
  return { url: back.toString() };
});
