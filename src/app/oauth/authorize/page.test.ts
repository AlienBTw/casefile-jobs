import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import AuthorizePage from "./page";

// The page is a server component, so it's rendered to markup in the node project.
const request = vi.hoisted(() => ({ redirectUri: "" }));
vi.mock("./request", () => ({
  checkAuthorizeRequest: vi.fn(async () => ({ clientId: "c", clientName: "Claude", redirectUri: request.redirectUri, codeChallenge: "a".repeat(43), state: "", resource: "", scope: "dossier" })),
}));
vi.mock("./consent", () => ({ Consent: () => null }));
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(40), DOSSIER_PASSWORD: "argon2id:m=19456,t=2,p=1:c2FsdA:aGFzaA" } }));
vi.mock("@/lib/auth/session", () => ({ verifySession: vi.fn(), passwordFingerprint: () => "" }));
vi.mock("@/lib/profiles", () => ({ listProfiles: vi.fn(async () => []) }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const open = async (redirectUri: string) => {
  request.redirectUri = redirectUri;
  return renderToStaticMarkup(await AuthorizePage({ params: Promise.resolve({}), searchParams: Promise.resolve({}) }));
};

describe("the consent page's app name", () => {
  it.each(["http://127.0.0.1:5000/callback", "cursor://anysphere.cursor-mcp/oauth/callback", "https://n8n.example/callback"])(
    "says the app chose it itself when it goes back to %s",
    async (redirectUri) => {
      expect(await open(redirectUri)).toContain("This app chose the name “Claude” itself.");
    },
  );

  // "it can:" introduces the list, so nothing may come between them.
  it("keeps the list straight after its lead-in, with the name warning above both", async () => {
    const page = await open("https://n8n.example/callback");
    expect(page).toMatch(/Once you allow it, it can:<\/p><ul/);
    const warning = page.indexOf("This app chose the name “Claude” itself. Casefile Jobs can&#x27;t check it.");
    expect(warning).toBeGreaterThan(-1);
    expect(warning).toBeLessThan(page.indexOf("wants to use your Casefile Jobs"));
  });

  it("says nothing of it for a verified app's own website", async () => {
    const page = await open("https://claude.ai/api/mcp/auth_callback");
    expect(page).toContain("wants to use your Casefile Jobs");
    expect(page).not.toContain("chose the name");
  });
});
