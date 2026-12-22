import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "@/generated/prisma/client";
import { challengeOf, connectorSince, exchangeCode, issueCode, refresh, registerClient, verifyAccessToken } from "@/lib/connector/oauth";
import { buildExport } from "@/lib/data-export";
import { importExport, parseExport } from "@/lib/data-import";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { seedBuiltIns } from "../../../../prisma/seed/built-ins";
import { seedDemo } from "../../../../prisma/seed/demo";

import { deleteEverything } from "./actions";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({ persistent: false, issuedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) }),
  passwordFingerprint: () => "fingerprint",
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const redirected = vi.hoisted(() => ({ to: "" }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    redirected.to = to;
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
  unstable_rethrow: (error: unknown) => {
    if ((error as { digest?: string }).digest?.startsWith("NEXT_REDIRECT")) throw error;
  },
}));
const dataDir = vi.hoisted(() => ({ path: "" }));
const desktop = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("@/lib/env", () => ({
  env: {
    get DOSSIER_DATA_DIR() { return dataDir.path; },
    get DOSSIER_DESKTOP_TOKEN() { return desktop.token; },
    DOSSIER_SECRET: "s".repeat(32),
  },
}));

const prisma = () => db.client!;
const now = new Date(2026, 8, 28, 12);
const snapshot = async () => JSON.stringify({ ...(await buildExport(prisma(), { now })), exportedAt: null });

beforeEach(async () => {
  dataDir.path = await mkdtemp(path.join(tmpdir(), "dossier-delete-"));
  await mkdir(path.join(dataDir.path, "backups"));
  await writeFile(path.join(dataDir.path, "backups", "dossier-backup-nightly-2026-09-27-030000.json"), "{}");
  redirected.to = "";
  desktop.token = undefined;
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await seedDemo(prisma(), { now });
  await prisma().theme.create({ data: { id: "mine", name: "Mine", headFont: "GEIST", bodyFont: "GEIST", accent: "#224466" } });
  await prisma().setting.create({ data: { key: "paper", value: "LETTER" } });
  await prisma().job.create({ data: { type: "refine", key: "refine:x", status: "DONE", input: {} } });
});
afterAll(async () => {
  await rm(dataDir.path, { recursive: true, force: true });
  await prisma().$disconnect();
});

/** One row in each of `missing`, the tables the demo data leaves empty. Parents come before their children. */
async function seedEveryTable(missing: string[]) {
  const db = prisma();
  const later = new Date(Date.now() + 60_000);
  const application = () => db.application.findFirstOrThrow();
  const seeds: Partial<Record<Prisma.ModelName, () => Promise<unknown>>> = {
    Document: async () => db.document.create({ data: { applicationId: (await application()).id, kind: "EMAIL", units: [] } }),
    DocumentVersion: async () => db.documentVersion.create({ data: { documentId: (await db.document.findFirstOrThrow()).id, units: [], cause: "WRITTEN" } }),
    ChatMessage: async () => db.chatMessage.create({ data: { applicationId: (await application()).id, role: "USER", text: "Shorter" } }),
    Note: async () => db.note.create({ data: { applicationId: (await application()).id, body: "Called" } }),
    Offer: async () => db.offer.create({ data: { applicationId: (await application()).id } }),
    Interview: async () => db.interview.create({ data: { applicationId: (await application()).id, round: 1 } }),
    KnownGap: async () => db.knownGap.create({ data: { applicationId: (await application()).id, requirement: "Go" } }),
    EmailMessage: () => db.emailMessage.create({ data: { gmailId: "g1", threadId: "t1", direction: "INCOMING", sentAt: new Date() } }),
    CustomSection: () => db.customSection.create({ data: { profileId: TEST_PROFILE_ID, title: "Awards" } }),
    CustomItem: async () => db.customItem.create({ data: { sectionId: (await db.customSection.findFirstOrThrow()).id, title: "Best Paper" } }),
    GroupResume: () => db.groupResume.create({ data: { name: "Shared", units: [] } }),
    GroupResumeVersion: async () => db.groupResumeVersion.create({ data: { groupResumeId: (await db.groupResume.findFirstOrThrow()).id, units: [], cause: "WRITTEN" } }),
    Posting: () => db.posting.create({ data: { source: "JSEARCH", externalId: "job-1" } }),
    PostingSearch: () => db.postingSearch.create({ data: { query: {} } }),
    PostingFind: async () => db.postingFind.create({ data: { postingId: (await db.posting.findFirstOrThrow()).id, searchId: (await db.postingSearch.findFirstOrThrow()).id, portal: "JSEARCH" } }),
    InstalledPortal: () => db.installedPortal.create({ data: { id: "mine", config: {}, version: "1.0.0", origin: "file" } }),
    ClaudePaste: () => db.claudePaste.create({ data: { text: "A posting", expiresAt: later } }),
    AgentSearch: () => db.agentSearch.create({ data: { name: "Design", query: {} } }),
    AgentSearchWatermark: async () => db.agentSearchWatermark.create({ data: { searchId: (await db.agentSearch.findFirstOrThrow()).id, portal: "JSEARCH", lastSuccessAt: new Date() } }),
    AgentCandidate: () => db.agentCandidate.create({ data: { source: "JSEARCH", externalId: "job-1", dedupeKey: "key-1" } }),
    AgentCandidateSearch: async () => db.agentCandidateSearch.create({ data: { candidateId: (await db.agentCandidate.findFirstOrThrow()).id, searchId: (await db.agentSearch.findFirstOrThrow()).id, searchName: "Design" } }),
    PostingScore: () => db.postingScore.create({ data: { source: "JSEARCH", externalId: "job-1", profileId: TEST_PROFILE_ID, score: 80, reasons: [], redFlags: [], scoredWith: "score-posting@1" } }),
    Startup: () => db.startup.create({ data: { source: "HN", externalId: "1", company: "Acme", roles: [], emails: [], links: [], reasons: [] } }),
    StartupBlock: () => db.startupBlock.create({ data: { hash: "a".repeat(64) } }),
    // Not a token this secret can read, so disconnecting removes it without asking Google.
    GoogleAccount: () => db.googleAccount.create({ data: { email: "me@example.com", refreshTokenEnc: "unreadable" } }),
    AiUsage: () => db.aiUsage.create({ data: { task: "extract-posting", provider: "ANTHROPIC", model: "claude-sonnet-5" } }),
    NotificationChannel: () => db.notificationChannel.create({ data: { type: "WEBHOOK", name: "Hook", config: { url: "https://example.com" } } }),
    NotificationDelivery: async () => db.notificationDelivery.create({ data: { channelId: (await db.notificationChannel.findFirstOrThrow()).id, event: "test", message: {} } }),
    ProfileDocument: () => db.profileDocument.create({ data: { storageKey: "key-1" } }),
    ApplicationAttachment: async () => db.applicationAttachment.create({ data: { applicationId: (await application()).id, documentId: (await db.profileDocument.findFirstOrThrow()).id } }),
    RecruiterContact: () => db.recruiterContact.create({ data: { company: "Acme", name: "Sam", email: "sam@acme.example" } }),
    AiBatch: () => db.aiBatch.create({ data: { kind: "score", provider: "LOCAL", mode: "queue" } }),
    AiBatchItem: async () => db.aiBatchItem.create({ data: { batchId: (await db.aiBatch.findFirstOrThrow()).id, itemKey: "k", customId: "c", input: {} } }),
    ConnectorAuthCode: () => db.connectorAuthCode.create({ data: { jti: "code-1", expiresAt: later } }),
    ConnectorRefreshToken: () => db.connectorRefreshToken.create({ data: { jti: "token-1", familyId: "family-1", clientId: "client", expiresAt: later } }),
  };
  for (const [model, seed] of Object.entries(seeds)) if (missing.includes(model)) await seed();
}

describe("deleteEverything (E10-8)", () => {
  it("wipes all user data and the backups, keeps the built-in themes, and lands on the dashboard", async () => {
    // A saved posting from Find jobs goes too (E14-9).
    await prisma().posting.create({ data: { source: "JSEARCH", externalId: "job-1", savedAt: new Date() } });
    await prisma().postingSearch.create({ data: { source: "JSEARCH", query: {}, postings: [] } });
    // And what the job agent found (E16).
    const candidate = await prisma().agentCandidate.create({ data: { source: "JSEARCH", externalId: "job-1", dedupeKey: "key-1" } });
    const search = await prisma().agentSearch.create({ data: { name: "Design", query: {} } });
    await prisma().agentCandidateSearch.create({ data: { candidateId: candidate.id, searchId: search.id, searchName: "Design" } });
    await prisma().postingScore.create({ data: { source: "JSEARCH", externalId: "job-1", profileId: TEST_PROFILE_ID, score: 80, reasons: [], redFlags: [], scoredWith: "score-posting@1" } });
    // And Startups, with the fingerprints of ones removed for good (#222).
    await prisma().startup.create({ data: { source: "HN", externalId: "1", company: "Acme", roles: [], emails: [], links: [], reasons: [] } });
    await prisma().startupBlock.create({ data: { hash: "a".repeat(64) } });
    // A posting pasted for Claude chat, and the connector, which goes off (#221).
    await prisma().claudePaste.create({ data: { text: "A posting", expiresAt: new Date(Date.now() + 60_000) } });
    await prisma().setting.create({ data: { key: "connectorEnabledAt", value: "2026-10-23T09:00:00.000Z" } });
    // And the tokens AI requests used (#290).
    await prisma().aiUsage.create({ data: { task: "extract-posting", provider: "ANTHROPIC", model: "claude-sonnet-5", inputTokens: 900, outputTokens: 300 } });
    // And the sections the user made (#298).
    await prisma().customSection.create({ data: { profileId: TEST_PROFILE_ID, title: "Awards", items: { create: { title: "Best Paper" } } } });
    await expect(deleteEverything({ confirm: "DELETE" })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirected.to).toBe("/");
    const counts = await Promise.all([
      prisma().posting.count(),
      prisma().postingSearch.count(),
      prisma().agentCandidate.count(),
      prisma().postingScore.count(),
      prisma().startup.count(),
      prisma().startupBlock.count(),
      prisma().claudePaste.count(),
      prisma().application.count(),
      prisma().document.count(),
      prisma().skill.count(),
      prisma().experience.count(),
      prisma().project.count(),
      prisma().certification.count(),
      prisma().publication.count(),
      prisma().customSection.count(),
      prisma().customItem.count(),
      prisma().profileField.count(),
      prisma().setting.count(),
      prisma().job.count(),
      prisma().aiUsage.count(),
      prisma().theme.count({ where: { builtIn: false } }),
    ]);
    expect(counts).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(await prisma().agentSearch.count()).toBe(0);
    expect(await prisma().agentCandidateSearch.count()).toBe(0);
    expect(await prisma().theme.count({ where: { builtIn: true } })).toBe(12);
    expect(await readdir(dataDir.path)).toEqual([]);
  });

  // A new table has to be seeded here and emptied by the wipe, or be listed as one that survives it.
  it("empties every table but the ones allowed to survive", async () => {
    /** The built-in themes and one empty profile are put back; sign-in throttling and the public portal catalog aren't the user's data. */
    const survivors = new Set<string>(["Profile", "Theme", "LoginThrottle", "PortalCatalog"]);
    const models = Object.values(Prisma.ModelName).filter((model) => !survivors.has(model));
    const count = (model: string) => prisma()[(model[0]!.toLowerCase() + model.slice(1)) as "setting"].count();
    const empty = async () => {
      const counts = await Promise.all(models.map(async (model) => [model, await count(model)] as const));
      return counts.filter(([, rows]) => rows === 0).map(([model]) => model);
    };
    await seedEveryTable(await empty());
    expect(await empty()).toEqual([]);

    await deleteEverything({ confirm: "DELETE" }).catch(() => {});

    expect(redirected.to).toBe("/");
    expect(await empty()).toEqual(models);
  });

  it("keeps old connector sign-ins out in the desktop app, where the connector stays on", async () => {
    desktop.token = "launch-token";
    const redirectUri = "https://claude.ai/api/mcp/auth_callback";
    const verifier = "v".repeat(50);
    const clientId = await registerClient({ name: "Claude", redirectUris: [redirectUri] });
    const code = await issueCode({ clientId, redirectUri, codeChallenge: challengeOf(verifier), resource: "https://dossier.example/api/mcp" });
    const tokens = await exchangeCode({ code, clientId, redirectUri, verifier });
    const before = await connectorSince();

    await deleteEverything({ confirm: "DELETE" }).catch(() => {});

    expect(redirected.to).toBe("/");
    expect(await connectorSince()).not.toBe(before);
    expect(await connectorSince()).not.toBeNull();
    expect(await verifyAccessToken(tokens.access_token)).toBeNull();
    await expect(refresh({ refreshToken: tokens.refresh_token, clientId })).rejects.toMatchObject({ code: "invalid_grant" });
    expect(await prisma().connectorRefreshToken.count()).toBe(0);
  });

  it("does nothing without DELETE typed exactly", async () => {
    expect(await deleteEverything({ confirm: "delete" as "DELETE" })).toMatchObject({ ok: false });
    expect(await prisma().application.count()).toBeGreaterThan(0);
  });

  it("comes back whole from an export (the epic's round trip)", async () => {
    const before = await snapshot();
    const file = parseExport(JSON.stringify(await buildExport(prisma(), { now })));
    await deleteEverything({ confirm: "DELETE" }).catch(() => {});
    expect(await prisma().application.count()).toBe(0);

    if (!file.ok) throw new Error(file.error);
    await importExport(prisma(), file.data);
    expect(await snapshot()).toBe(before);
  });
});
