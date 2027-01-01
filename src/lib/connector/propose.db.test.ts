import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { LanguageLevel } from "@/generated/prisma/enums";
import { compareImportedProfile, applyImportedProfile } from "@/lib/profile-import-apply";
import { listProfileProposals, loadProfileProposal } from "@/lib/profile-proposals";
import { saveSettings } from "@/lib/settings-data";
import { MAX_PROFILE_LINKS } from "@/lib/web-link";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { POST } from "@/app/api/mcp/route";

import { challengeOf, exchangeCode, issueCode, registerClient } from "./oauth";

// propose_profile_changes, called through /api/mcp with no AI provider.

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(40), DOSSIER_PASSWORD: "argon2id:m=19456,t=2,p=1:c2FsdA:aGFzaA" } }));
vi.mock("@/lib/ai/config", () => ({ isAiUsable: async () => false, isAiConfigured: async () => false }));

const prisma = () => db.client!;
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";

async function token(profileIds: string[] | "all" = "all", scope = "dossier") {
  const clientId = await registerClient({ name: "Claude", redirectUris: [CLAUDE] });
  const verifier = "v".repeat(50);
  const code = await issueCode({ clientId, redirectUri: CLAUDE, codeChallenge: challengeOf(verifier), resource: "", scope, ...(profileIds === "all" ? {} : { profileIds }) });
  return (await exchangeCode({ code, clientId, redirectUri: CLAUDE, verifier })).access_token;
}

async function propose(args: Record<string, unknown>, access?: string) {
  const response = await POST(
    new Request("https://dossier.example/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${access ?? (await token())}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "propose_profile_changes", arguments: args } }),
    }),
  );
  const body = await response.text();
  const { result } = JSON.parse(body.trimStart().startsWith("{") ? body : body.split("\n").find((line) => line.startsWith("data: "))!.slice(6));
  return { isError: (result.isError ?? false) as boolean, text: result.content[0].text as string };
}

const cv = {
  basics: { headline: "Product designer", city: "Utrecht" },
  skills: ["Figma", "FIGMA", "Économie"],
  languages: [{ name: "Dutch", level: "NATIVE" }],
  experience: [{ role: "Designer", company: "Acme", startYear: 2021, current: true, bullets: ["Shipped payouts"], skills: ["figma"] }],
  education: [{ degree: "MSc Design", school: "TU Delft", startYear: 2015, endYear: 2017 }],
  projects: [{ name: "Tokens CLI" }],
  certifications: [{ name: "First aid" }],
  publications: [{ citation: "Doe, J. (2024). Calm *payouts*." }],
  references: [{ name: "Jane Roe" }],
};

const counts = async () =>
  Promise.all([prisma().skill.count(), prisma().experience.count(), prisma().education.count(), prisma().project.count(), prisma().certification.count(), prisma().publication.count(), prisma().reference.count(), prisma().language.count()]);

const apply = async () => {
  const [proposal] = await listProfileProposals();
  await applyImportedProfile(prisma(), proposal!.profileId, proposal!.profile, "merge", { addLines: true });
};

beforeEach(async () => {
  await resetDatabase(prisma());
  await saveSettings({ connectorEnabledAt: "2026-10-23T09:00:00.000Z" });
});
afterAll(() => prisma().$disconnect());

describe("propose_profile_changes", () => {
  it("keeps the proposal and changes nothing in the profile", async () => {
    const answer = await propose(cv);
    expect(answer.isError).toBe(false);
    const [proposal] = await listProfileProposals();
    expect(JSON.parse(answer.text)).toMatchObject({ link: `https://dossier.example/profile/import?proposal=${proposal!.id}` });
    expect(answer.text).toContain("Nothing in the profile has changed");
    expect(proposal).toMatchObject({ profileId: TEST_PROFILE_ID });
    expect(await counts()).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(await prisma().profileField.count()).toBe(0);
  });

  it("adds everything once, however often it's proposed and listed", async () => {
    await propose({ ...cv, experience: [...cv.experience, ...cv.experience], education: [...cv.education, ...cv.education], references: [...cv.references, ...cv.references] });
    await apply();
    const once = await counts();
    expect(once).toEqual([2, 1, 1, 1, 1, 1, 1, 1]);

    // Again, in other capitals and spacing.
    await propose({ ...cv, skills: ["figma", "économie"], experience: [{ role: "designer", company: " ACME ", startYear: 2021 }], education: [{ degree: "msc  design", school: "tu delft" }] });
    await apply();
    expect(await counts()).toEqual(once);
  });

  it("keeps two separate spells at one company apart", async () => {
    await prisma().experience.create({ data: { profileId: TEST_PROFILE_ID, role: "Designer", company: "Acme", startYear: 2012, endYear: 2014, bullets: "Old spell" } });
    await propose({ experience: [{ role: "Designer", company: "Acme", startYear: 2021, current: true, bullets: ["New spell"] }] });
    await apply();
    const roles = await prisma().experience.findMany({ orderBy: { startYear: "asc" } });
    expect(roles.map((role) => role.bullets)).toEqual(["Old spell", "New spell"]);
  });

  it("says what's new, already there and changed, as the merge will treat it", async () => {
    await prisma().profile.update({ where: { id: TEST_PROFILE_ID }, data: { headline: "Designer" } });
    await prisma().skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Figma" } });
    await prisma().language.create({ data: { name: "Dutch", level: LanguageLevel.C1 } });
    await prisma().experience.create({ data: { profileId: TEST_PROFILE_ID, role: "Designer", company: "Acme", startYear: 2021, current: true, bullets: "Mine" } });
    await propose(cv);
    const proposal = (await listProfileProposals())[0]!;
    const marks = await compareImportedProfile(prisma(), TEST_PROFILE_ID, proposal.profile);
    expect(marks.basics).toEqual({ headline: { status: "changes", what: ["“Designer”"] }, city: { status: "new" } });
    expect(marks.skills).toEqual([{ status: "same" }, { status: "new" }]);
    expect(marks.languages).toEqual([{ status: "changes", what: ["level"] }]);
    expect(marks.experience).toEqual([{ status: "changes", what: ["the lines under it", "skills"], added: ["Shipped payouts"] }]);
    expect(marks.education).toEqual([{ status: "new" }]);
    // Comparing writes nothing.
    expect(await prisma().experience.findFirstOrThrow()).toMatchObject({ bullets: "Mine" });

    await apply();
    const after = await compareImportedProfile(prisma(), TEST_PROFILE_ID, proposal.profile);
    const all = [...Object.values(after.basics), ...after.skills, ...after.languages, ...after.experience, ...after.projects, ...after.education, ...after.certifications, ...after.publications, ...after.references];
    expect(new Set(all.map((mark) => mark!.status))).toEqual(new Set(["same"]));
  });

  it("replaces the waiting proposal for the same profile only", async () => {
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    await propose({ skills: ["Go"], profile: "Backend" });
    await propose({ skills: ["Figma"] });
    const first = (await listProfileProposals()).find((proposal) => proposal.profileId === TEST_PROFILE_ID)!;
    await propose({ skills: ["Sketch"] });
    expect(await loadProfileProposal(first.id)).toBeNull();
    const waiting = await listProfileProposals();
    expect(waiting.map((proposal) => [proposal.profileId, proposal.profile.skills[0]!.name])).toEqual([
      [TEST_PROFILE_ID, "Sketch"],
      [backend.id, "Go"],
    ]);
  });

  const marksFor = async () => {
    const [proposal] = await listProfileProposals();
    return compareImportedProfile(prisma(), TEST_PROFILE_ID, proposal!.profile);
  };
  const statuses = (marks: { status: string }[]) => marks.map((mark) => mark.status);
  const own = { profileId: TEST_PROFILE_ID };

  it("keeps entries that share a name but not their dates, and adds an exact repeat once", async () => {
    const stint = (startYear: number, endYear: number) => ({ role: "Designer", company: "Acme", startYear, endYear });
    await propose({
      experience: [stint(2018, 2020), stint(2020, 2022), stint(2018, 2020)],
      projects: [{ name: "Site", startYear: 2019 }, { name: "Site", startYear: 2023 }],
      education: [{ degree: "MSc", school: "TU", endYear: 2012 }, { degree: "MSc", school: "TU", endYear: 2019 }],
      certifications: [{ name: "First aid", year: 2019 }, { name: "First aid", year: 2022 }],
      references: [{ name: "Sam Lee", email: "sam@a.example" }, { name: "Sam Lee", email: "sam@b.example" }],
    });
    const marks = await marksFor();
    expect(statuses(marks.experience)).toEqual(["new", "new", "same"]);
    for (const section of [marks.projects, marks.education, marks.certifications, marks.references]) expect(statuses(section)).toEqual(["new", "new"]);
    await apply();
    expect(await counts()).toEqual([0, 2, 2, 2, 2, 0, 2, 0]);
  });

  it("gives a stored role to the entry with its dates, and adds the other", async () => {
    await prisma().experience.create({ data: { ...own, role: "Designer", company: "Acme", startYear: 2020, endYear: 2022, bullets: "Mine" } });
    await propose({
      experience: [
        { role: "Designer", company: "Acme", startYear: 2018, endYear: 2020 },
        { role: "Designer", company: "Acme", startYear: 2020, endYear: 2022 },
      ],
    });
    expect(statuses((await marksFor()).experience)).toEqual(["new", "same"]);
    await apply();
    const roles = await prisma().experience.findMany({ orderBy: { startYear: "asc" } });
    expect(roles.map((role) => [role.startYear, role.endYear, role.bullets])).toEqual([
      [2018, 2020, ""],
      [2020, 2022, "Mine"],
    ]);
  });

  it("keeps the parts of a date that weren't sent", async () => {
    const ended = { startYear: 2020, startMonth: 3, endYear: 2022, endMonth: 6, current: false };
    const ongoing = { startYear: 2020, startMonth: 3, endYear: null, endMonth: null, current: true };
    await prisma().experience.create({ data: { ...own, role: "Ended", ...ended } });
    await prisma().experience.create({ data: { ...own, role: "Ongoing", ...ongoing } });
    await prisma().certification.create({ data: { ...own, name: "First aid", year: 2020, month: 4, expiryYear: 2030, expiryMonth: 5 } });
    await propose({
      experience: [{ role: "Ended", startYear: 2020 }, { role: "Ongoing", startYear: 2020 }],
      certifications: [{ name: "First aid", year: 2020, expiryYear: 2030 }],
    });
    const marks = await marksFor();
    expect(statuses([...marks.experience, ...marks.certifications])).toEqual(["same", "same", "same"]);
    await apply();
    expect(await prisma().experience.findFirstOrThrow({ where: { role: "Ended" } })).toMatchObject(ended);
    expect(await prisma().experience.findFirstOrThrow({ where: { role: "Ongoing" } })).toMatchObject(ongoing);
    expect(await prisma().certification.findFirstOrThrow()).toMatchObject({ year: 2020, month: 4, expiryYear: 2030, expiryMonth: 5 });

    // An end date does end a current role.
    await propose({ experience: [{ role: "Ongoing", endYear: 2024 }] });
    await apply();
    expect(await prisma().experience.findFirstOrThrow({ where: { role: "Ongoing" } })).toMatchObject({ ...ongoing, endYear: 2024, current: false });
  });

  it("leaves volunteering as it was when it isn't said", async () => {
    await prisma().experience.create({ data: { ...own, role: "Mentor", company: "Code Club", volunteering: true } });
    await propose({ experience: [{ role: "Mentor", company: "Code Club" }] });
    expect(statuses((await marksFor()).experience)).toEqual(["same"]);
    await apply();
    expect(await prisma().experience.findFirstOrThrow()).toMatchObject({ volunteering: true });
  });

  it("keeps the user's label on a link sent without one", async () => {
    await prisma().profileLink.create({ data: { label: "My writing", url: "https://blog.example.com" } });
    await propose({ links: [{ url: "https://blog.example.com" }] });
    expect(statuses((await marksFor()).links)).toEqual(["same"]);
    await apply();
    expect(await prisma().profileLink.findMany()).toMatchObject([{ label: "My writing" }]);
  });

  it("finds a formatted citation sent back with its asterisks", async () => {
    const citation = "**Doe, J.** (2024). *Calm payouts.*";
    await prisma().publication.create({ data: { ...own, citation } });
    await propose({ publications: [{ citation }] });
    expect(statuses((await marksFor()).publications)).toEqual(["same"]);
    await apply();
    expect(await prisma().publication.findMany()).toMatchObject([{ citation }]);
  });

  it("marks a link that won't fit", async () => {
    await prisma().profileLink.createMany({ data: Array.from({ length: MAX_PROFILE_LINKS }, (_, sort) => ({ label: "L", url: `https://example.com/${sort}`, sort })) });
    await propose({ links: [{ label: "Blog", url: "https://blog.example.com" }] });
    expect(statuses((await marksFor()).links)).toEqual(["full"]);
    await apply();
    expect(await prisma().profileLink.count()).toBe(MAX_PROFILE_LINKS);
  });

  it("respects the connection's profiles and read-only scope", async () => {
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    const narrowed = await token([backend.id]);
    const hint = "This connection may not be allowed to see it: the person can reconnect this app with all profiles.";
    // Said the same for a hidden profile and a made-up one.
    for (const asked of ["My profile", "Nothing"]) {
      expect(await propose({ skills: ["Go"], profile: asked }, narrowed)).toMatchObject({ isError: true, text: `There's no profile called "${asked}". The profiles are: "Backend". ${hint}` });
    }
    expect((await propose({ skills: ["Go"] }, narrowed)).isError).toBe(false);
    expect((await listProfileProposals()).map((proposal) => proposal.profileId)).toEqual([backend.id]);

    const readOnly = await propose({ skills: ["Rust"] }, await token("all", "dossier:read"));
    expect(readOnly).toMatchObject({ isError: true, text: expect.stringContaining("can only read") });
    expect(await listProfileProposals()).toHaveLength(1);
  });

  it("keeps the lines that are there and adds only new ones", async () => {
    await prisma().experience.create({ data: { ...own, role: "Designer", company: "Acme", bullets: "Shipped payouts.\nLed research" } });
    await prisma().project.create({ data: { ...own, name: "Site", bullets: "Built it" } });
    await prisma().education.create({ data: { ...own, degree: "MSc", school: "TU", notes: "Cum laude" } });
    await propose({
      experience: [
        { role: "Designer", company: "Acme", bullets: ["shipped   PAYOUTS", "Ran a guild", "ran a guild."] },
        { role: "Writer", company: "Acme", bullets: ["Wrote docs", "Wrote docs."] },
      ],
      projects: [{ name: "Site", bullets: ["Rebuilt it"] }],
      education: [{ degree: "MSc", school: "TU", notes: "Thesis on payments" }],
    });
    const marks = await marksFor();
    expect(marks.experience).toEqual([{ status: "changes", what: ["the lines under it"], added: ["Ran a guild"] }, { status: "new" }]);
    expect(marks.shown!.experience.map((role) => role.bullets)).toEqual(["Shipped payouts.\nLed research\nRan a guild", "Wrote docs"]);
    expect(marks.projects).toMatchObject([{ added: ["Rebuilt it"] }]);
    expect(marks.education).toMatchObject([{ added: ["Thesis on payments"] }]);
    await apply();
    expect((await prisma().experience.findMany({ orderBy: { role: "asc" } })).map((role) => role.bullets)).toEqual(["Shipped payouts.\nLed research\nRan a guild", "Wrote docs"]);
    expect(await prisma().project.findFirstOrThrow()).toMatchObject({ bullets: "Built it\nRebuilt it" });
    expect(await prisma().education.findFirstOrThrow()).toMatchObject({ notes: "Cum laude\nThesis on payments" });
    // Proposed again, there's nothing new.
    expect(statuses((await marksFor()).experience)).toEqual(["same", "same"]);
  });

  it("shows a matched entry as it will be", async () => {
    await prisma().experience.create({ data: { ...own, role: "Designer", company: "Acme", startYear: 2021, startMonth: 3, current: true, location: "Utrecht", volunteering: true } });
    await prisma().profileLink.create({ data: { label: "My writing", url: "https://blog.example.com" } });
    await propose({ experience: [{ role: "designer", company: "acme", startYear: 2021 }], links: [{ url: "https://blog.example.com" }] });
    const { shown } = await marksFor();
    expect(shown!.experience).toMatchObject([{ role: "Designer", company: "Acme", startYear: 2021, startMonth: 3, current: true, location: "Utrecht", volunteering: true }]);
    expect(shown!.links).toMatchObject([{ label: "My writing" }]);
    await apply();
    expect(await prisma().experience.findMany()).toMatchObject([{ role: "Designer", company: "Acme", startYear: 2021, startMonth: 3, current: true, location: "Utrecht", volunteering: true }]);
  });

  it("lists what it can't use under left out", async () => {
    const answer = await propose({
      skills: ["Go"],
      experience: [{ bullets: ["Did things"] }, { role: "Clerk", startYear: 1890 }],
      certifications: [{ name: "First aid", expiryYear: 2300 }],
    });
    const leftOut = ["A role with neither a title nor a company", "Role “Clerk”: 1890, not a usable year", "Certification “First aid”: 2300, not a usable year"];
    expect(JSON.parse(answer.text).left_out).toEqual(expect.arrayContaining(leftOut));
    expect((await listProfileProposals())[0]!.profile.leftOut).toHaveLength(3);
  });

  it("checks what it's given like the import does, and keeps nothing when nothing is left", async () => {
    const dropped = await propose({ basics: { country: "Oregon" } });
    expect(dropped).toMatchObject({ isError: true, text: expect.stringContaining("not a country") });
    expect((await propose({})).isError).toBe(true);
    expect((await propose({ skills: ["x".repeat(101)] })).isError).toBe(true);
    expect((await propose({ experience: Array.from({ length: 50 }, () => ({ role: "R", bullets: Array.from({ length: 30 }, () => "b".repeat(1000)) })) })).isError).toBe(true);
    expect(await listProfileProposals()).toEqual([]);
  });
});
