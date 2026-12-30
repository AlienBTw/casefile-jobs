import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});

vi.mock("@/lib/env", () => ({
  env: { DOSSIER_SECRET: "a".repeat(32), DOSSIER_PASSWORD: "argon2id:m=19456,t=2,p=1:salt:hash" },
}));

const {
  applicationProfileId,
  copyProfile,
  createProfile,
  deleteProfile,
  listProfiles,
  loadProfileSettings,
  loadSidebarProfiles,
  loadProfileWorkplace,
  markWorkplaceSeen,
  openProfileId,
  profileNamed,
  profileSearchDefaults,
  saveProfileSettings,
  saveProfileWorkplace,
} = await import("./profiles");
const { DEFAULT_WORKPLACE } = await import("./profile-workplace");
const { loadProfile } = await import("./profile-data");
const { loadSettings, saveSettings } = await import("./settings-data");
const { challengeOf, connectorRefreshBarrier, exchangeCode, issueCode, refresh, registerClient, verifyAccessToken } = await import("@/lib/connector/oauth");

const prisma = () => db.client!;

beforeEach(() => resetDatabase(prisma()));
afterAll(() => prisma().$disconnect());

describe("profiles (E24-2)", () => {
  it("copies a profile with everything that's its own, each row anew, skills still attached", async () => {
    await prisma().profile.update({ where: { id: TEST_PROFILE_ID }, data: { headline: "Product Designer", summary: "Calm tools." } });
    const figma = await prisma().skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Figma", group: "Tools" } });
    await prisma().experience.create({ data: { profileId: TEST_PROFILE_ID, role: "Designer", skills: { create: [{ skillId: figma.id }] } } });
    await prisma().project.create({ data: { profileId: TEST_PROFILE_ID, name: "Tokens", skills: { create: [{ skillId: figma.id }] } } });
    await prisma().education.create({ data: { profileId: TEST_PROFILE_ID, degree: "BA" } });
    await prisma().certification.create({ data: { profileId: TEST_PROFILE_ID, name: "CPACC" } });
    await prisma().publication.create({ data: { profileId: TEST_PROFILE_ID, citation: "Calm payouts" } });
    await prisma().reference.create({ data: { profileId: TEST_PROFILE_ID, name: "Jane" } });
    const awards = await prisma().customSection.create({
      data: { profileId: TEST_PROFILE_ID, title: "Freelance", format: "ENTRIES", countsAs: "WORK_EXPERIENCE", items: { create: { title: "Acme", startYear: 2020 } } },
    });
    await saveProfileSettings(TEST_PROFILE_ID, {
      fitBaseResume: true,
      resumeSections: { order: [`custom:${awards.id}`, "summary"], off: [`custom:${awards.id}`], titles: { [`custom:${awards.id}`]: "Freelance work" } },
    });

    const copyId = await copyProfile(TEST_PROFILE_ID, "Copy");
    const [original, copy] = await Promise.all([loadProfile(TEST_PROFILE_ID), loadProfile(copyId)]);
    expect(copy.basics).toMatchObject({ headline: "Product Designer", summary: "Calm tools." });
    expect(copy.skills.map(({ name, group }) => ({ name, group }))).toEqual([{ name: "Figma", group: "Tools" }]);
    expect(copy.skills[0].id).not.toBe(original.skills[0].id);
    expect(copy.experience[0].skillIds).toEqual([copy.skills[0].id]);
    expect(copy.projects[0].skillIds).toEqual([copy.skills[0].id]);
    expect([copy.education.length, copy.certifications.length, copy.publications.length, copy.references.length]).toEqual([1, 1, 1, 1]);
    expect(copy.customSections).toEqual([expect.objectContaining({ title: "Freelance", countsAs: "WORK_EXPERIENCE", items: [expect.objectContaining({ title: "Acme", startYear: 2020 })] })]);
    const copiedSection = copy.customSections[0].id;
    expect(copiedSection).not.toBe(awards.id);
    // Its Base resume's order and headings point at its own sections.
    expect(await loadProfileSettings(copyId)).toMatchObject({
      fitBaseResume: true,
      resumeSections: { order: [`custom:${copiedSection}`, "summary"], off: [`custom:${copiedSection}`], titles: { [`custom:${copiedSection}`]: "Freelance work" } },
    });
    // Changing the copy leaves the original alone.
    await prisma().experience.updateMany({ where: { profileId: copyId }, data: { role: "Lead Designer" } });
    expect((await loadProfile(TEST_PROFILE_ID)).experience[0].role).toBe("Designer");
    expect((await listProfiles()).map((profile) => profile.name)).toEqual(["My profile", "Copy"]);
  });

  it("starts where to work at the defaults, unseen, and keeps the answers and that they were seen (E24-4)", async () => {
    const { DEFAULT_WORKPLACE } = await import("./profile-workplace");
    expect(await loadProfileWorkplace(TEST_PROFILE_ID)).toEqual({ workplace: DEFAULT_WORKPLACE, seen: false });
    await markWorkplaceSeen(TEST_PROFILE_ID);
    expect((await loadProfileWorkplace(TEST_PROFILE_ID)).seen).toBe(true);
    const remote = { ...DEFAULT_WORKPLACE, modes: ["REMOTE" as const], remoteOpenTo: "anywhere" as const, relocate: true, relocatePlaces: ["Canada"] };
    expect(await saveProfileWorkplace(TEST_PROFILE_ID, remote)).toBe(true);
    const copyId = await copyProfile(TEST_PROFILE_ID, "Copy");
    expect(await loadProfileWorkplace(copyId)).toEqual({ workplace: remote, seen: true });
  });

  it("deletes a profile with its own rows, but never the last one", async () => {
    expect(await deleteProfile(TEST_PROFILE_ID)).toBe("last");
    const other = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    await prisma().skill.create({ data: { profileId: other.id, name: "Go" } });
    expect(await deleteProfile(other.id)).toBe("deleted");
    expect(await deleteProfile(other.id)).toBe("gone");
    expect(await prisma().skill.count()).toBe(0);
  });

  it("opens the profile asked for and remembers it, else the last one opened, else the first", async () => {
    const other = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    expect(await openProfileId()).toBe(TEST_PROFILE_ID);
    expect(await openProfileId(other.id)).toBe(other.id);
    expect((await loadSettings()).openProfileId).toBe(other.id);
    expect(await openProfileId()).toBe(other.id);
    expect(await openProfileId("gone")).toBe(other.id);
    await prisma().profile.delete({ where: { id: other.id } });
    expect(await openProfileId()).toBe(TEST_PROFILE_ID);
  });

  it("moves a deleted profile's agent searches to the first of the others, and leaves its applications without one (E24-6)", async () => {
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    const search = await prisma().agentSearch.create({ data: { name: "Go", query: {}, profileId: backend.id } });
    const application = await prisma().application.create({ data: { title: "Go at Acme", profileId: backend.id } });
    expect(await applicationProfileId(application.id)).toBe(backend.id);

    expect(await deleteProfile(backend.id)).toBe("deleted");
    expect((await prisma().agentSearch.findUniqueOrThrow({ where: { id: search.id } })).profileId).toBe(TEST_PROFILE_ID);
    expect((await prisma().application.findUniqueOrThrow({ where: { id: application.id } })).profileId).toBeNull();
    expect(await applicationProfileId(application.id)).toBe(TEST_PROFILE_ID);
  });

  it("strips deleted profile from every connector refresh row, revokes empty fixed grants, and keeps SQL NULL", async () => {
    await saveSettings({ connectorEnabledAt: "2026-10-23T09:00:00.000Z" });
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    const clientId = await registerClient({ name: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"] });

    const signIn = async (profileIds?: string[]) => {
      const verifier = "v".repeat(43);
      const code = await issueCode({
        clientId,
        redirectUri: "https://claude.ai/api/mcp/auth_callback",
        codeChallenge: challengeOf(verifier),
        resource: "https://dossier.example/api/mcp",
        profileIds,
      });
      return exchangeCode({ code, clientId, redirectUri: "https://claude.ai/api/mcp/auth_callback", verifier });
    };

    const allTokens = await signIn();
    const sharedTokens = await signIn([TEST_PROFILE_ID, backend.id]);
    const rotatedShared = await refresh({ refreshToken: sharedTokens.refresh_token, clientId });
    const onlyBackendTokens = await signIn([backend.id]);

    const sharedFamily = (await verifyAccessToken(rotatedShared.access_token))!.familyId!;
    const onlyBackendFamily = (await verifyAccessToken(onlyBackendTokens.access_token))!.familyId!;
    const allFamily = (await verifyAccessToken(allTokens.access_token))!.familyId!;

    expect(await deleteProfile(backend.id)).toBe("deleted");

    // Rotated and unrotated rows of sharedFamily both had backend.id stripped.
    const sharedRows = await prisma().connectorRefreshToken.findMany({ where: { familyId: sharedFamily } });
    expect(sharedRows).toHaveLength(2);
    for (const row of sharedRows) {
      expect(row.profileIds).toEqual([TEST_PROFILE_ID]);
      expect(row.revokedAt).toBeNull();
    }
    expect((await verifyAccessToken(rotatedShared.access_token))?.profileIds).toEqual([TEST_PROFILE_ID]);

    // onlyBackendFamily became empty and was revoked (and did not store []).
    const revokedRows = await prisma().connectorRefreshToken.findMany({ where: { familyId: onlyBackendFamily } });
    expect(revokedRows).toHaveLength(1);
    expect(revokedRows[0]!.revokedAt).not.toBeNull();
    expect(revokedRows[0]!.profileIds).not.toEqual([]);
    expect(await verifyAccessToken(onlyBackendTokens.access_token)).toBeNull();

    // SQL NULL (all profiles) stays SQL NULL.
    const allRaw = await prisma().$queryRaw<{ sqlNull?: number | boolean | bigint; sqlnull?: number | boolean | bigint }[]>`
      SELECT CASE WHEN "profileIds" IS NULL THEN 1 ELSE 0 END AS "sqlNull" FROM "ConnectorRefreshToken" WHERE "familyId" = ${allFamily}
    `;
    const flag = allRaw[0]?.sqlNull ?? allRaw[0]?.sqlnull;
    expect(flag === true || flag === 1 || flag === BigInt(1)).toBe(true);
    expect((await verifyAccessToken(allTokens.access_token))?.profileIds).toBe("all");

    // Creating a new profile afterwards does not add it to fixed lists, while "all" sees it.
    const createdId = await createProfile("Mobile");
    expect((await verifyAccessToken(rotatedShared.access_token))?.profileIds).toEqual([TEST_PROFILE_ID]);
    expect((await verifyAccessToken(allTokens.access_token))?.profileIds).toBe("all");
    expect(createdId).toBeTruthy();
  });

  it("serializes deleteProfile with refresh under the family lock so a rotated copy cannot resurrect the deleted id", async () => {
    if (process.env.DATABASE_URL?.startsWith("file:")) return;
    await saveSettings({ connectorEnabledAt: "2026-10-23T09:00:00.000Z" });
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    const clientId = await registerClient({ name: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"] });
    const verifier = "v".repeat(43);
    const code = await issueCode({
      clientId,
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
      codeChallenge: challengeOf(verifier),
      resource: "https://dossier.example/api/mcp",
      profileIds: [TEST_PROFILE_ID, backend.id],
    });
    const tokens = await exchangeCode({ code, clientId, redirectUri: "https://claude.ai/api/mcp/auth_callback", verifier });
    const familyId = (await verifyAccessToken(tokens.access_token))!.familyId!;

    let release: () => void = () => {};
    let entered: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    connectorRefreshBarrier.wait = async () => {
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    try {
      const refreshing = refresh({ refreshToken: tokens.refresh_token, clientId });
      await waiting;
      const deleting = deleteProfile(backend.id);
      await vi.waitFor(async () => {
        const locks = await prisma().$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`;
        expect(Number(locks[0]?.n)).toBeGreaterThan(0);
      });
      release();
      const nextTokens = await refreshing;
      expect(await deleting).toBe("deleted");
      const rows = await prisma().connectorRefreshToken.findMany({ where: { familyId } });
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.profileIds).toEqual([TEST_PROFILE_ID]);
      }
      expect((await verifyAccessToken(nextTokens.access_token))?.profileIds).toEqual([TEST_PROFILE_ID]);
    } finally {
      connectorRefreshBarrier.wait = null;
    }
  }, 15_000);
});

describe("a profile for the connector and agent searches (E24-6)", () => {
  it("finds a profile by id or by name in any case, the first when none is asked for", async () => {
    const backend = await prisma().profile.create({ data: { name: "Backend ", sort: 1 } });
    expect(await profileNamed(undefined)).toEqual({ id: TEST_PROFILE_ID, name: "My profile" });
    expect(await profileNamed(" ")).toEqual({ id: TEST_PROFILE_ID, name: "My profile" });
    expect(await profileNamed("BACKEND")).toEqual({ id: backend.id, name: "Backend " });
    expect(await profileNamed(backend.id)).toEqual({ id: backend.id, name: "Backend " });
    expect(await profileNamed("Frontend")).toEqual({ error: `There's no profile called "Frontend". The profiles are: "My profile", "Backend ".` });
  });

  it("starts an agent search with the profile's levels, the shared city and country, its radius and Remote only", async () => {
    await prisma().profileField.createMany({
      data: [
        { key: "city", value: "Berlin" },
        { key: "country", value: "Germany" },
      ],
    });
    expect(await profileSearchDefaults(TEST_PROFILE_ID)).toEqual({ experience: "mid", experienceTo: "senior", place: "Berlin", country: "de", radiusKm: 50, remoteOnly: false });

    await prisma().profile.update({ where: { id: TEST_PROFILE_ID }, data: { levelFrom: "lead", levelTo: "lead" } });
    await saveProfileWorkplace(TEST_PROFILE_ID, { ...DEFAULT_WORKPLACE, modes: ["HYBRID"], radiusKm: 25 });
    expect(await profileSearchDefaults(TEST_PROFILE_ID)).toEqual({ experience: "lead", experienceTo: undefined, place: "Berlin", country: "de", radiusKm: 25, remoteOnly: false });

    await saveProfileWorkplace(TEST_PROFILE_ID, { ...DEFAULT_WORKPLACE, modes: ["REMOTE"] });
    await prisma().profile.update({ where: { id: TEST_PROFILE_ID }, data: { levelFrom: null, levelTo: null } });
    expect(await profileSearchDefaults(TEST_PROFILE_ID)).toEqual({ experience: "any", experienceTo: undefined, place: "", country: "de", radiusKm: null, remoteOnly: true });
  });
});

describe("the sidebar's profiles (E27-5)", () => {
  it("gives each profile its own strength, over the shared basics", async () => {
    for (const [key, value] of Object.entries({ name: "Jane Doe", email: "jane@example.com", city: "Rotterdam", country: "Netherlands" })) {
      await prisma().profileField.create({ data: { key, value } });
    }
    await prisma().profile.update({ where: { id: TEST_PROFILE_ID }, data: { name: "Product design", headline: "Designer", summary: "Calm tools." } });
    await prisma().experience.create({ data: { profileId: TEST_PROFILE_ID, role: "Designer" } });
    await prisma().education.create({ data: { profileId: TEST_PROFILE_ID, degree: "BA" } });
    await prisma().skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Figma" } });
    const other = await prisma().profile.create({ data: { name: "Service design", sort: 1 } });
    // Volunteering alone isn't a paid role (#294).
    await prisma().experience.create({ data: { profileId: other.id, role: "Helper", volunteering: true } });
    // Nor do entries added and left empty.
    await prisma().experience.create({ data: { profileId: other.id } });
    await prisma().education.create({ data: { profileId: other.id } });

    expect(await loadSidebarProfiles()).toEqual([
      { id: TEST_PROFILE_ID, name: "Product design", strength: 100 },
      // Four of six basics (no headline or summary of its own): 4 / 6 × 40.
      { id: other.id, name: "Service design", strength: 27 },
    ]);
  });
});
