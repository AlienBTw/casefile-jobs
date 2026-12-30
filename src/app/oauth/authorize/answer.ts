import "server-only";

import { ActionError } from "@/lib/action";
import { parseGrantChoice } from "@/lib/connector/grant";
import { issueCode } from "@/lib/connector/oauth";
import { listProfiles } from "@/lib/profiles";

import type { AuthorizeRequest } from "./request";

export type Answer = { allow: boolean; grantMode?: string; profileIds?: string[] };

/** Where an answered request sends the browser: the app's address, with a code or with "access_denied". */
export async function redirectBack(checked: AuthorizeRequest, { allow, grantMode, profileIds }: Answer): Promise<string> {
  const back = new URL(checked.redirectUri);
  if (!allow) {
    back.searchParams.set("error", "access_denied");
    if (checked.state) back.searchParams.set("state", checked.state);
    return back.toString();
  }
  const existingIds = (await listProfiles()).map((profile) => profile.id);
  const mode = grantMode === "chosen" ? "fixed" : grantMode === "all" ? "all" : undefined;
  const choice = parseGrantChoice({ mode, profileIds }, existingIds);
  if ("error" in choice) throw new ActionError(choice.error);
  back.searchParams.set("code", await issueCode({ ...checked, profileIds: choice.profileIds }));
  if (checked.state) back.searchParams.set("state", checked.state);
  return back.toString();
}
