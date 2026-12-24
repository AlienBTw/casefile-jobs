import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { demoResumeUnits } from "@/lib/demo-profile";
import { readPostingJob } from "@/lib/jobs/read-posting";
import { startJob } from "@/lib/jobs/runner";
import { sharedResumeFor } from "@/lib/jobs/tailor-group-resume";
import { writeDocumentsJob } from "@/lib/jobs/write-documents";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { seedBuiltIns } from "../../../prisma/seed/built-ins";

import { connectorDraftJob } from "./draft";
import { ConnectorProfileError } from "./grant";
import { challengeOf, exchangeCode, issueCode, limitConnectorProfiles, registerClient } from "./oauth";

vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(40), DOSSIER_PASSWORD: "argon2id:m=19456,t=2,p=1:c2FsdA:aGFzaA" } }));

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/profile-data", async () => {
  const { demoProfile } = await import("@/lib/demo-profile");
  return { loadProfile: async () => demoProfile() };
});
// Dossier's own model reads the posting and writes the documents; here they're done.
const extracted = {
  title: "Product Designer · Acme",
  company: "Acme",
  role: "Product Designer",
  location: "Berlin",
  mode: "Hybrid",
  salary: null,
  deadline: "2026-11-15",
  requirements: [],
  asksForReferences: false,
  language: "English",
};
vi.mock("@/lib/jobs/read-posting", () => ({
  readPostingJob: { run: vi.fn(async () => ({ extracted, extractedWith: "extract-posting@1", match: { items: [] }, matchedWith: "match-requirements@1" })) },
}));
vi.mock("@/lib/jobs/write-documents", async () => {
  const { demoLetterUnits, demoResumeUnits } = await import("@/lib/demo-profile");
  return {
    writeDocumentsJob: {
      run: vi.fn(async ({ write }: { write: string }) => ({
        // A resume that wasn't asked for comes back empty, as the real writer's does.
        resume: write === "letter" ? [] : demoResumeUnits(),
        resumeWith: write === "letter" ? "" : "tailor-resume@6",
        letter: [...demoLetterUnits(), { id: "sign-off", label: "Sign-off", text: "Warm regards," }],
        letterWith: "write-cover-letter@5",
      })),
    },
  };
});

// Which group fits is the grouping's own tests' business.
vi.mock("@/lib/jobs/tailor-group-resume", () => ({ sharedResumeFor: vi.fn(async () => null) }));

const prisma = () => db.client!;

beforeEach(async () => {
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
});
afterAll(() => prisma().$disconnect());

describe("a draft asked for from Claude chat (#221)", () => {
  it("reads the posting, writes the documents and makes one Draft application, linked to its posting", async () => {
    const posting = await prisma().posting.create({ data: { source: "JSEARCH", externalId: "p1", title: "Product Designer", company: "Acme" } });
    const job = await prisma().job.create({ data: { type: "connector-draft", status: "RUNNING", input: {} } });
    const context = { id: job.id, step: async () => {}, signal: new AbortController().signal };
    const input = {
      posting: "Product Designer at Acme, Berlin.",
      postingUrl: "https://jobs.example/p1",
      note: "Stress Figma",
      postingId: posting.id,
      profileId: TEST_PROFILE_ID,
      familyId: null,
    };

    const { applicationId } = await connectorDraftJob.run(input, context);
    const application = await prisma().application.findUniqueOrThrow({ where: { id: applicationId }, include: { documents: true, facts: true } });
    expect(application).toMatchObject({ title: "Product Designer · Acme", company: "Acme", location: "Berlin", status: "DRAFT", postingUrl: "https://jobs.example/p1" });
    expect(application.deadline?.toISOString().slice(0, 10)).toBe("2026-11-15");
    expect(application.facts.map((fact) => fact.text)).toEqual(["Stress Figma"]);
    expect(vi.mocked(readPostingJob.run)).toHaveBeenCalledWith(expect.objectContaining({ profileId: TEST_PROFILE_ID, strict: true }), expect.anything());
    expect(vi.mocked(writeDocumentsJob.run)).toHaveBeenCalledWith(expect.objectContaining({ profileId: TEST_PROFILE_ID, strict: true }), expect.anything());
    expect(application.documents.map((document) => document.kind).sort()).toEqual(["COVER_LETTER", "RESUME"]);
    expect((application.documents.find((document) => document.kind === "RESUME")!.units as unknown[]).length).toBe(demoResumeUnits().length);
    expect((await prisma().posting.findUniqueOrThrow({ where: { id: posting.id } })).applicationId).toBe(applicationId);

    // A retry finds the application it made rather than making a second.
    expect(await connectorDraftJob.run(input, context)).toEqual({ applicationId });
    expect(await prisma().application.count()).toBe(1);
  });

  it("shares a similar group's resume and writes only the letter, unless a note asks for its own", async () => {
    await prisma().groupResume.create({ data: { id: "shared", name: "Product Designer", profileId: TEST_PROFILE_ID, units: demoResumeUnits() } });
    const run = async (note: string) => {
      const job = await prisma().job.create({ data: { type: "connector-draft", status: "RUNNING", input: {} } });
      const { applicationId } = await connectorDraftJob.run(
        { posting: "Product Designer at Acme", postingUrl: "", note, postingId: null, profileId: TEST_PROFILE_ID, familyId: null },
        { id: job.id, step: async () => {}, signal: new AbortController().signal },
      );
      return prisma().application.findUniqueOrThrow({ where: { id: applicationId }, include: { documents: true } });
    };
    vi.mocked(sharedResumeFor).mockResolvedValueOnce("shared");

    const grouped = await run("");
    expect(grouped.groupResumeId).toBe("shared");
    expect(grouped.documents.map((document) => document.kind)).toEqual(["COVER_LETTER"]);
    expect(vi.mocked(writeDocumentsJob.run)).toHaveBeenLastCalledWith(expect.objectContaining({ write: "letter" }), expect.anything());

    const own = await run("Stress Figma");
    expect(own.groupResumeId).toBeNull();
    expect(vi.mocked(sharedResumeFor)).toHaveBeenCalledTimes(1);
  });

  it("writes it from the profile asked for, and does not substitute another when that one is gone", async () => {
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    const run = async (id: string, profileId: string) => {
      const job = await prisma().job.create({ data: { type: "connector-draft", status: "RUNNING", input: {} } });
      const context = { id: job.id, step: async () => {}, signal: new AbortController().signal };
      const { applicationId } = await connectorDraftJob.run(
        { posting: `Posting ${id}`, postingUrl: "", note: "", postingId: null, profileId, familyId: null },
        context,
      );
      return prisma().application.findUniqueOrThrow({ where: { id: applicationId }, select: { profileId: true } });
    };

    expect(await run("a", backend.id)).toEqual({ profileId: backend.id });
    expect(vi.mocked(readPostingJob.run)).toHaveBeenLastCalledWith(expect.objectContaining({ profileId: backend.id, strict: true }), expect.anything());
    expect(vi.mocked(writeDocumentsJob.run)).toHaveBeenLastCalledWith(expect.objectContaining({ profileId: backend.id, strict: true }), expect.anything());

    const job = await prisma().job.create({ data: { type: "connector-draft", status: "RUNNING", input: {} } });
    const context = { id: job.id, step: async () => {}, signal: new AbortController().signal };
    await expect(
      connectorDraftJob.run({ posting: "Gone", postingUrl: "", note: "", postingId: null, profileId: "deleted", familyId: null }, context),
    ).rejects.toBeInstanceOf(ConnectorProfileError);
    expect(await prisma().application.count()).toBe(1);
    expect(await prisma().application.findFirst()).toMatchObject({ profileId: backend.id, postingText: "Posting a" });
  });

  it("fails the draft when the profile disappears after it starts, instead of writing it for another profile", async () => {
    await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    vi.mocked(readPostingJob.run).mockImplementationOnce(async () => {
      await prisma().profile.delete({ where: { id: TEST_PROFILE_ID } });
      return { extracted, extractedWith: "extract-posting@1", match: { items: [] }, matchedWith: "match-requirements@1" };
    });
    const job = await prisma().job.create({ data: { type: "connector-draft", status: "RUNNING", input: {} } });
    await expect(
      connectorDraftJob.run(
        { posting: "Designer at Acme", postingUrl: "", note: "", postingId: null, profileId: TEST_PROFILE_ID, familyId: null },
        { id: job.id, step: async () => {}, signal: new AbortController().signal },
      ),
    ).rejects.toThrow("That profile was deleted, so this draft was not written.");
    expect(await prisma().application.count()).toBe(0);
    expect(await prisma().postingScore.count()).toBe(0);
  });

  it("fails the draft when the grant no longer includes the profile, and when the app is disconnected", async () => {
    await saveSettings({ connectorEnabledAt: "2026-10-23T09:00:00.000Z" });
    const backend = await prisma().profile.create({ data: { name: "Backend", sort: 1 } });
    const clientId = await registerClient({ name: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"] });
    const verifier = "v".repeat(50);
    const code = await issueCode({
      clientId,
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
      codeChallenge: challengeOf(verifier),
      resource: "",
      profileIds: [TEST_PROFILE_ID],
    });
    await exchangeCode({ code, clientId, redirectUri: "https://claude.ai/api/mcp/auth_callback", verifier });
    const familyId = (await prisma().connectorRefreshToken.findFirstOrThrow({ where: { rotatedAt: null } })).familyId;
    vi.mocked(readPostingJob.run).mockImplementationOnce(async () => {
      expect(await limitConnectorProfiles(familyId, [backend.id])).toEqual({ ok: true });
      return { extracted, extractedWith: "extract-posting@1", match: { items: [] }, matchedWith: "match-requirements@1" };
    });
    const job = await prisma().job.create({ data: { type: "connector-draft", status: "RUNNING", input: {} } });
    const context = { id: job.id, step: async () => {}, signal: new AbortController().signal };
    await expect(
      connectorDraftJob.run(
        { posting: "Designer at Acme", postingUrl: "", note: "", postingId: null, profileId: TEST_PROFILE_ID, familyId },
        context,
      ),
    ).rejects.toThrow("This app is no longer allowed to use that profile, so this draft was not written.");
    expect(await prisma().application.count()).toBe(0);

    await expect(
      connectorDraftJob.run(
        { posting: "Designer at Acme", postingUrl: "", note: "", postingId: null, profileId: TEST_PROFILE_ID, familyId: "missing-family" },
        context,
      ),
    ).rejects.toThrow("This app is no longer connected, so this draft was not written.");
  });

  it("stores the profile failure on the job, not the vague runner sentence", async () => {
    const id = await startJob(connectorDraftJob, {
      posting: "Designer at Acme",
      postingUrl: "",
      note: "",
      postingId: null,
      profileId: "deleted",
      familyId: null,
    });
    let finished: { status: string; error: string | null } | null = null;
    for (let attempt = 0; attempt < 100; attempt++) {
      const job = await prisma().job.findUnique({ where: { id } });
      if (job && job.status !== "QUEUED" && job.status !== "RUNNING") {
        finished = { status: job.status, error: job.error };
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(finished).toEqual({ status: "FAILED", error: "That profile was deleted, so this draft was not written." });
    expect(await prisma().application.count()).toBe(0);
  });
});
