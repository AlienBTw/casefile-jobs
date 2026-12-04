import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ DOSSIER_SECRET: "s".repeat(40), DOSSIER_PASSWORD: "argon2id:m=19456,t=2,p=1:c2FsdA:aGFzaA" }));
vi.mock("@/lib/env", () => ({ env }));
const settings = vi.hoisted(() => ({
  connectorEnabledAt: "2026-10-23T09:00:00.000Z" as string | null,
  connectorRedirects: [] as string[],
}));
vi.mock("@/lib/settings-data", () => ({ loadSettings: async () => settings }));

import { readClient } from "@/lib/connector/oauth";

import { POST } from "./route";

function post(body: unknown) {
  return POST(new Request("https://dossier.example/api/oauth/register", { method: "POST", body: JSON.stringify(body) }));
}

beforeEach(() => {
  settings.connectorEnabledAt = "2026-10-23T09:00:00.000Z";
  settings.connectorRedirects = [];
});

describe("POST /api/oauth/register", () => {
  it("registers only the allowed subset of redirect_uris and never stores or echoes disallowed ones", async () => {
    const response = await post({
      redirect_uris: [
        "cursor://anysphere.cursor-mcp/oauth/callback",
        "https://evil.example/steal",
        "https://www.cursor.com/agents/mcp/oauth/callback",
        "http://localhost:8787/callback",
        "http://localhost:8787/admin",
      ],
    });
    expect(response.status).toBe(201);
    const json = await response.json();
    expect(json.redirect_uris).toEqual([
      "cursor://anysphere.cursor-mcp/oauth/callback",
      "https://www.cursor.com/agents/mcp/oauth/callback",
      "http://localhost:8787/callback",
    ]);
    expect(json.client_name).toBe("An MCP app");
    expect(await readClient(json.client_id)).toEqual({
      name: "An MCP app",
      redirectUris: [
        "cursor://anysphere.cursor-mcp/oauth/callback",
        "https://www.cursor.com/agents/mcp/oauth/callback",
        "http://localhost:8787/callback",
      ],
    });
  });

  it("rejects with 400 invalid_redirect_uri when zero redirect_uris are allowed", async () => {
    const response = await post({
      redirect_uris: ["https://evil.example/callback", "http://localhost:8787/admin", "cursor://evil/oauth/callback"],
    });
    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.error).toBe("invalid_redirect_uri");
    expect(json.error_description).not.toContain("Only Claude");
  });

  it("infers client_name from KNOWN_CALLBACKS or falls back to An MCP app for loopback-only", async () => {
    const cursorRes = await post({
      redirect_uris: ["cursor://anysphere.cursor-mcp/oauth/callback", "https://www.cursor.com/agents/mcp/oauth/callback"],
    });
    expect(cursorRes.status).toBe(201);
    expect((await cursorRes.json()).client_name).toBe("Cursor");

    const vscodeRes = await post({
      redirect_uris: ["https://vscode.dev/redirect", "https://insiders.vscode.dev/redirect"],
    });
    expect(vscodeRes.status).toBe(201);
    expect((await vscodeRes.json()).client_name).toBe("VS Code");

    const loopbackRes = await post({
      redirect_uris: ["http://127.0.0.1:4321/callback/tok_123"],
    });
    expect(loopbackRes.status).toBe(201);
    const loopbackJson = await loopbackRes.json();
    expect(loopbackJson.client_name).toBe("An MCP app");
    expect(loopbackJson.client_name).not.toBe("Claude");

    const namedRes = await post({
      client_name: "Codex CLI",
      redirect_uris: ["http://127.0.0.1:4321/callback/tok_123"],
    });
    expect(namedRes.status).toBe(201);
    expect((await namedRes.json()).client_name).toBe("Codex CLI");
  });
});
