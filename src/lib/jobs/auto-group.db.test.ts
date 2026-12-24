import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DocumentKind } from "@/generated/prisma/enums";
import { createAiBatch, getBatchView } from "@/lib/ai/batch/runner";
import { MockProvider } from "@/lib/ai/providers/mock";
import { candidateData } from "@/lib/agent/candidates";
import { draftCandidate } from "@/lib/agent/draft";
import { unitsSchema } from "@/lib/application-data";
import { loadDocuments } from "@/lib/application-documents";
import { updateDocuments } from "@/lib/document-units";
import { leaveGroupResume, listGroupResumes, loadListingGroups, loadListingOptOuts, loadSharedGroups, rejoinGroupResume, setListingOptOut, setOfferOptOut, updateGroupResumeUnits } from "@/lib/group-resumes";
import type { FoundPosting } from "@/lib/job-search/search";
import { storePosting } from "@/lib/postings";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { seedBuiltIns } from "../../../prisma/seed/built-ins";
import { batchTailorJob } from "./batch-tailor";
import { tailorGroupResumeJob } from "./tailor-group-resume";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
}));
vi.mock("@/lib/env", () => ({ env: { DOSSIER_DATA_DIR: "", DOSSIER_SECRET: "a".repeat(32) } }));
vi.mock("@/lib/profile-data", async () => {
  const { demoProfile } = await import("@/lib/demo-profile");
  return { loadProfile: async () => demoProfile() };
});
vi.mock("@/lib/notifications/notify", () => ({ emit: vi.fn(async () => 0) }));

const ai = vi.hoisted(() => ({ calls: [] as string[], summary: "Backend developer who ships Java services." }));
vi.mock("@/lib/ai/task-options", () => ({ loadTaskOptions: async () => ({ creativity: "BALANCED", strict: false, language: null }) }));
vi.mock("@/lib/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai")>()),
  getAiProvider: async () =>
    new MockProvider({
      reply: (call) => {
        // A writer's own correction pass carries its first answer: not a second document.
        if (!call.messages.some((message) => message.role === "assistant")) ai.calls.push(call.json?.name ?? "unknown");
        if (call.json?.name === "tailored_resume") return { summary: ai.summary, roles: [], projects: [], skills: ["Figma"], education: [] };
        return { recipient: "Hiring team", greeting: "Dear team,", paragraphs: [{ label: "Opening", text: "Hello." }], signOff: "Regards," };
      },
    }),
}));

const requirements = ["Java", "Spring Boot", "SQL"].map((skill) => ({ text: `Experience with ${skill}`, kind: "skill" as const, skill, years: null, language: null }));
const reading = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("./read-posting", () => ({ readPostingJob: { run: reading.run } }));

const prisma = () => db.client!;

const found = (n: number, title = "Backend Developer"): FoundPosting => ({
  source: "JSEARCH",
  externalId: `backend-${n}`,
  title,
  company: `Company${n}`,
  place: "Berlin",
  remote: false,
  salary: "",
  postedAt: null,
  url: `https://jobs.example/backend-${n}`,
  via: "",
  description: `Company${n} needs a developer for Java services.`,
  complete: true,
});

/** A posting in the library, scored against the test profile. */
async function scored(posting: FoundPosting) {
  const stored = await storePosting(posting);
  await prisma().postingScore.create({
    data: {
      source: posting.source,
      externalId: posting.externalId,
      profileId: TEST_PROFILE_ID,
      score: 80,
      reasons: [],
      redFlags: [],
      scoredWith: "test",
      breakdown: { factors: [], cap: null, requirements: requirements.map((entry) => ({ text: entry.text, skill: entry.skill, mustHave: true, covered: true, evidence: null })) },
    },
  });
  return stored;
}

const context = () => ({ id: "job-batch", signal: new AbortController().signal, step: async () => {} });

async function batch(postings: FoundPosting[], write: "both" | "resume" = "both") {
  const batchId = await createAiBatch({
    kind: "tailor",
    provider: "LOCAL",
    mode: "queue",
    concurrency: 2,
    profileId: TEST_PROFILE_ID,
    items: postings.map((posting) => ({ itemKey: posting.externalId, input: { posting, profileId: TEST_PROFILE_ID, write } })),
  });
  await batchTailorJob.run({ batchId }, context());
  return getBatchView(batchId);
}

const calls = (name: string) => ai.calls.filter((call) => call === name).length;
const applications = () => prisma().application.findMany({ orderBy: { company: "asc" }, include: { documents: true } });

beforeEach(async () => {
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  ai.calls.length = 0;
  ai.summary = "Backend developer who ships Java services.";
  reading.run.mockReset();
  reading.run.mockImplementation(async ({ posting }: { posting: string }) => ({
    extracted: {
      title: null,
      company: /Company\d/.exec(posting)?.[0] ?? null,
      role: "Backend Developer",
      location: null,
      mode: null,
      salary: null,
      deadline: null,
      requirements,
      asksForReferences: false,
      language: "English",
    },
    extractedWith: "test",
    match: { items: [] },
    matchedWith: "test",
  }));
});
afterAll(() => prisma().$disconnect());

describe("similar listings, one resume", () => {
  it("shows them as one group, and lets one be taken out", async () => {
    await scored(found(1));
    await scored(found(2));
    await scored(found(3));
    await scored(found(4, "Sales Manager Backend"));
    await prisma().posting.update({ where: { source_externalId: { source: "JSEARCH", externalId: "backend-4" } }, data: { dismissedAt: new Date() } });

    const { groups } = await loadListingGroups();
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ name: "Backend Developer", groupResume: null });
    expect(groups[0].members.map((member) => member.company).sort()).toEqual(["Company1", "Company2", "Company3"]);

    await setListingOptOut("JSEARCH:backend-3", true);
    const after = await loadListingGroups();
    expect(after.optedOut).toEqual(["JSEARCH:backend-3"]);
    expect(after.groups[0].members.map((member) => member.company).sort()).toEqual(["Company1", "Company2"]);
  });

  it("writes one resume for a batch of them, and a letter each", async () => {
    for (const n of [1, 2, 3]) await scored(found(n));

    const view = await batch([found(1), found(2), found(3)]);

    expect(view).toMatchObject({ status: "DONE", succeeded: 3 });
    expect(calls("tailored_resume")).toBe(1);
    expect(calls("cover_letter")).toBe(3);
    const groups = await listGroupResumes(TEST_PROFILE_ID);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ name: "Backend Developer", liveCount: 3 });
    for (const application of await applications()) {
      expect(application.groupResumeId).toBe(groups[0].id);
      expect(application.documents.map((document) => document.kind)).toEqual([DocumentKind.COVER_LETTER]);
    }
  });

  it("keeps a company's name off the shared resume", async () => {
    for (const n of [1, 2]) await scored(found(n));
    ai.summary = "Backend developer. Excited to join Company2. Ships Java services.";

    await batch([found(1), found(2)], "resume");

    const group = await prisma().groupResume.findFirstOrThrow();
    expect(unitsSchema.parse(group.units)[0].text).toBe("Backend developer. Ships Java services.");
    expect(ai.calls).toEqual(["tailored_resume"]);
  });

  it("joins a later listing without touching what the user edited", async () => {
    for (const n of [1, 2]) await scored(found(n));
    await batch([found(1), found(2)]);
    const group = await prisma().groupResume.findFirstOrThrow();
    await updateGroupResumeUnits(group.id, async (units) => {
      units[0].text = "My own words.";
    });
    ai.calls.length = 0;
    await scored(found(3));

    expect((await loadListingGroups()).groups).toEqual([expect.objectContaining({ groupResume: { id: group.id, name: group.name } })]);
    await batch([found(3)]);

    expect(ai.calls).toEqual(["cover_letter"]);
    const after = await prisma().groupResume.findFirstOrThrow({ include: { applications: true } });
    expect(unitsSchema.parse(after.units)[0].text).toBe("My own words.");
    expect(after.applications).toHaveLength(3);
  });

  it("leaves a draft that exists, and a listing taken out, with their own resumes", async () => {
    await scored(found(1));
    await batch([found(1)]);
    for (const n of [2, 3]) await scored(found(n));
    await setListingOptOut("JSEARCH:backend-3", true);

    await batch([found(2), found(3)]);

    expect(await prisma().groupResume.count()).toBe(0);
    for (const application of await applications()) expect(application.documents.map((document) => document.kind).sort()).toEqual(["COVER_LETTER", "RESUME"]);
  });

  it("groups agent drafts prepared side by side, shows them the group resume, and tailors for them too", async () => {
    const ids: string[] = [];
    for (const n of [1, 2]) {
      await scored(found(n));
      ids.push((await prisma().agentCandidate.create({ data: candidateData(found(n), { score: 90, reasons: [], redFlags: [] }) })).id);
    }

    const drafts = await Promise.all(ids.map((id) => draftCandidate(id, context())));

    expect(calls("tailored_resume")).toBe(1);
    expect(calls("cover_letter")).toBe(2);
    const group = await prisma().groupResume.findFirstOrThrow();
    for (const id of drafts) {
      const documents = await loadDocuments(id);
      expect(documents.application).toMatchObject({ awaitingReview: true, groupResumeId: group.id });
      expect(documents.resumeSource.kind).toBe("group-live");
      expect(documents.resume?.units[0].text).toBe(ai.summary);
    }
    expect((await listGroupResumes(TEST_PROFILE_ID))[0]).toMatchObject({ liveCount: 0, waitingCount: 2 });
    expect(await tailorGroupResumeJob.run({ groupResumeId: group.id }, context())).toMatchObject({ memberCount: 2 });
  });
});

describe("taking a listing out of its group", () => {
  async function grouped() {
    for (const n of [1, 2, 3]) await scored(found(n));
    await batch([found(1), found(2), found(3)], "resume");
    const group = await prisma().groupResume.findFirstOrThrow({ include: { applications: { orderBy: { company: "asc" } } } });
    return { group, first: group.applications[0] };
  }

  it("says why they're together and what each one shares", async () => {
    const { group, first } = await grouped();

    const shared = (await loadSharedGroups([group.id])).get(group.id)!;

    expect(shared.members).toHaveLength(3);
    expect(shared.why.reasons[0]).toMatch(/^All 3 ask for .*Java/);
    expect(shared.why.members.find((member) => member.id === first.id)!.shares).toContain("Java");
  });

  it("keeps it out, with the resume text on its own copy and no AI call", async () => {
    const { group, first } = await grouped();
    ai.calls.length = 0;

    await leaveGroupResume(first.id);

    expect(ai.calls).toEqual([]);
    expect((await loadDocuments(first.id)).resume?.units[0].text).toBe(ai.summary);
    expect((await loadListingOptOuts()).has("JSEARCH:backend-1")).toBe(true);

    await rejoinGroupResume(first.id, group.id);
    expect((await prisma().application.findUniqueOrThrow({ where: { id: first.id } })).groupResumeId).toBe(group.id);
    expect((await loadListingOptOuts()).has("JSEARCH:backend-1")).toBe(false);
  });

  it("won't undo a removal over edits made to the copy since", async () => {
    const { group, first } = await grouped();
    await leaveGroupResume(first.id);
    await updateDocuments(first.id, async (documents) => {
      documents[DocumentKind.RESUME]![0].text = "Edited after leaving.";
    });

    await expect(rejoinGroupResume(first.id, group.id)).rejects.toThrow("has been edited since");
    expect((await loadDocuments(first.id)).resume?.units[0].text).toBe("Edited after leaving.");
  });

  it("removes a listing from a suggested group before any draft exists", async () => {
    for (const n of [1, 2, 3]) await scored(found(n));
    const posting = await prisma().posting.findFirstOrThrow({ where: { externalId: "backend-3" } });

    await setOfferOptOut({ kind: "posting", id: posting.id }, true);

    const { groups } = await loadListingGroups();
    expect(groups[0].members.map((member) => member.company).sort()).toEqual(["Company1", "Company2"]);
    expect(groups[0].why?.reasons[0]).toMatch(/^Both ask for /);
  });
});

describe("a database that fails for a moment", () => {
  /** Fails the next transaction that creates an application, as a restarting database would. */
  function failNextCreate() {
    const real = prisma().$transaction.bind(prisma());
    let left = 1;
    return vi.spyOn(prisma(), "$transaction").mockImplementation((async (work: never, options: never) => {
      if (left > 0 && String(work).includes("application.create")) {
        left -= 1;
        throw new Error("the database is restarting");
      }
      return real(work, options);
    }) as never);
  }

  it("saves a batch draft without paying for its documents again", async () => {
    await scored(found(1));
    const spy = failNextCreate();

    const view = await batch([found(1)]);
    spy.mockRestore();

    expect(view).toMatchObject({ status: "DONE", succeeded: 1 });
    expect([calls("tailored_resume"), calls("cover_letter"), reading.run.mock.calls.length]).toEqual([1, 1, 1]);
  });

  it("saves an agent draft without paying for its documents again", async () => {
    await scored(found(1));
    const { id } = await prisma().agentCandidate.create({ data: candidateData(found(1), { score: 90, reasons: [], redFlags: [] }) });
    const spy = failNextCreate();

    await draftCandidate(id, context());
    spy.mockRestore();

    expect(await prisma().application.count()).toBe(1);
    expect([calls("tailored_resume"), calls("cover_letter"), reading.run.mock.calls.length]).toEqual([1, 1, 1]);
  });
});
