import { z } from "zod";

import { addedRedirects, allowedRedirect, connectorSince, inferClientName, registerClient } from "@/lib/connector/oauth";

const registration = z.object({
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  client_name: z.string().max(200).optional(),
});

/**
 * Dynamic Client Registration (RFC 7591), which MCP apps use the first time
 * they connect (#221). Only verified app callbacks, known loopback callback
 * paths, and addresses added in Settings → MCP connector (#281) are kept,
 * so no other site can use a registration to get a code.
 */
export async function POST(request: Request) {
  if (!(await connectorSince())) return new Response(null, { status: 404 });
  const body = registration.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "invalid_client_metadata", error_description: "Send redirect_uris." }, { status: 400 });
  const added = await addedRedirects();
  const allowedUris = body.data.redirect_uris.filter((uri) => allowedRedirect(uri, added));
  if (allowedUris.length === 0) {
    return Response.json(
      {
        error: "invalid_redirect_uri",
        error_description:
          "None of the redirect_uris are allowed. Use a supported app callback, a loopback callback, or add the address in Casefile Jobs' Settings → MCP connector.",
      },
      { status: 400 },
    );
  }
  const name = body.data.client_name?.trim() || inferClientName(allowedUris);
  const clientId = await registerClient({ name, redirectUris: allowedUris });
  return Response.json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: allowedUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
}
