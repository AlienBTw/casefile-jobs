import { render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import { demoProfile } from "@/lib/demo-profile";

import WelcomePage from "./page";

// The setup guide's last screen: what it says about each step.

const fake = vi.hoisted(() => ({ profile: null as unknown }));
vi.mock("next/link", () => ({ default: (props: ComponentProps<"a">) => <a {...props} /> }));
vi.mock("./setup-frame", () => ({ SetupFrame: ({ children }: ComponentProps<"div">) => <div>{children}</div> }));
vi.mock("./ai-step", () => ({ AiStep: () => null }));
vi.mock("./google-step", () => ({ GoogleStep: () => null }));
vi.mock("./jobs-step", () => ({ JobsStep: () => null }));
vi.mock("./scoring-step", () => ({ ScoringStep: () => null }));
vi.mock("../../(app)/profile/import/profile-import", () => ({ ProfileImport: () => null }));
vi.mock("@/lib/auth/session", () => ({ verifySession: vi.fn() }));
vi.mock("@/lib/ai/config", () => ({ isAiConfigured: vi.fn(), isAiUsable: async () => false, loadAiConfig: vi.fn(), loadAiSettingsView: async () => ({ provider: "anthropic", baseUrl: "" }) }));
vi.mock("@/lib/connector/oauth", () => ({ connectedAppNames: async () => [], mcpUrl: vi.fn() }));
vi.mock("@/lib/desktop", () => ({ isDesktopApp: () => false }));
vi.mock("@/lib/job-search/config", () => ({ enabledPortals: () => [], jobSearchView: vi.fn(), loadJobSearchConfig: vi.fn() }));
vi.mock("@/lib/portals/catalog", () => ({ catalogView: vi.fn(), readCatalog: vi.fn() }));
vi.mock("@/lib/portals/installed", () => ({ loadInstalledPortals: vi.fn() }));
vi.mock("@/lib/profile-data", () => ({ loadProfile: async () => fake.profile, loadProfileCountry: vi.fn(), loadProfileName: async () => "" }));
vi.mock("@/lib/scoring/config", () => ({ loadScoringConfig: async () => ({ scorer: "AI" }), scoringView: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@/lib/google/oauth", () => ({ redirectUri: vi.fn() }));
vi.mock("@/lib/profiles", () => ({ firstProfileId: async () => "p1", loadProfileLevels: vi.fn() }));
vi.mock("@/lib/settings-data", () => ({ loadSettings: async () => ({ setupGuide: null }) }));
vi.mock("@/lib/settings-views", () => ({ googleClientView: vi.fn(), googleView: async () => ({ status: "off" }), requestOrigin: vi.fn() }));

/** The Profile row's value on the last screen. */
async function profileRow(profile: unknown) {
  fake.profile = profile;
  render(await WelcomePage({ params: Promise.resolve({}), searchParams: Promise.resolve({ step: "done" }) }));
  return screen.getByText("Profile", { selector: "dt" }).nextElementSibling;
}

describe("the setup guide's last screen", () => {
  const nameless = { ...demoProfile(), experience: [], skills: [] };

  it("doesn't call a profile with roles but no name not set up", async () => {
    expect(await profileRow({ ...nameless, experience: demoProfile().experience })).toHaveTextContent("Started, no name yet");
  });

  it("does with skills too", async () => {
    expect(await profileRow({ ...nameless, skills: demoProfile().skills })).toHaveTextContent("Started, no name yet");
  });

  it("says Not set up with neither", async () => {
    expect(await profileRow(nameless)).toHaveTextContent("Not set up");
  });
});
