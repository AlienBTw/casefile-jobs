import type { Metadata } from "next";

import { verifySession } from "@/lib/auth/session";
import { listProfiles } from "@/lib/profiles";

import { Consent } from "./consent";
import { ConsentScreen } from "./consent-screen";
import { checkAuthorizeRequest } from "./request";

export const metadata: Metadata = { title: "Connect an app" };

/**
 * Claude, or another MCP app (#281), asks to use Casefile Jobs through the connector (#221, src/app/api/mcp).
 * Signed-out visitors sign in first: the proxy sends them to /login and back. In
 * the desktop app the proxy sends them to the app's window instead
 * (/api/desktop/approval/start).
 */
export default async function AuthorizePage({ searchParams }: PageProps<"/oauth/authorize">) {
  await verifySession();
  const params = await searchParams;
  const checked = await checkAuthorizeRequest(params);
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";
  const profiles = "error" in checked ? [] : await listProfiles();

  return (
    <ConsentScreen checked={checked}>
      {"error" in checked ? null : (
        <Consent
          request={{
            client_id: checked.clientId,
            redirect_uri: checked.redirectUri,
            code_challenge: checked.codeChallenge,
            code_challenge_method: one(params.code_challenge_method),
            state: checked.state,
            resource: checked.resource,
            scope: checked.scope,
          }}
          profiles={profiles}
        />
      )}
    </ConsentScreen>
  );
}
