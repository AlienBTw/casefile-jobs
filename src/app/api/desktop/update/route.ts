import { DESKTOP_TOKEN_HEADER, isDesktopToken } from "@/lib/desktop";
import { loadSettings } from "@/lib/settings-data";
import { availableUpdate } from "@/lib/update-check";

/**
 * The desktop app asking what the daily update check found, with its launch
 * token in a header: the newer release, if any, and whether the beta channel is
 * on. It only reads what this server already knows, so the app asks GitHub
 * for nothing of its own until there's something to download. Anywhere else,
 * and without the token, this address doesn't exist.
 */
export async function GET(request: Request) {
  if (!isDesktopToken(request.headers.get(DESKTOP_TOKEN_HEADER))) return new Response(null, { status: 404 });
  const settings = await loadSettings();
  const update = availableUpdate(settings);
  return Response.json(
    { version: update?.version ?? null, url: update?.url ?? null, beta: settings.updateChannel === "beta", check: settings.updateCheck },
    { headers: { "cache-control": "no-store" } },
  );
}
