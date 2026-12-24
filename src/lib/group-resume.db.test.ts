import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ApplicationStatus, DocumentKind, VersionCause } from "@/generated/prisma/enums";
import { MockProvider } from "@/lib/ai/providers/mock";
import { trimmedSchema, unitsSchema } from "@/lib/application-data";
import { loadDocuments } from "@/lib/application-documents";
import { reviseWrittenApplication } from "@/lib/connector/write";
import { buildExport, EXPORT_SCHEMA_VERSION } from "@/lib/data-export";
import { importExport, parseExport } from "@/lib/data-import";
import { updateDocuments } from "@/lib/document-units";
import {
  assignApplicationToGroup,
  createGroupResume,
  deleteGroupResume,
  leaveGroupResume,
  listGroupResumes,
  loadGroupResume,
  loadGroupSuggestions,
  loadSuggestionsForGroup,
  renameGroupResume,
  updateGroupResumeUnits,
} from "@/lib/group-resumes";
import { tailorGroupResumeJob } from "@/lib/jobs/tailor-group-resume";
import { writeApplicationJob } from "@/lib/jobs/write-application";
import { applyStatusChange, undoStatusChange } from "@/lib/status-changes";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { seedBuiltIns } from "../../prisma/seed/built-ins";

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
const provider = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("@/lib/ai", () => ({ getAiProvider: async () => provider.current }));
vi.mock("@/lib/ai/task-options", () => ({ loadTaskOptions: async () => ({ creativity: "BALANCED", strict: false, language: null }) }));
vi.mock("@/lib/notifications/notify", () => ({ emit: vi.fn(async () => 1) }));
vi.mock("@/lib/jobs/runner", () => ({ defineJob: <T,>(definition: T) => definition }));

const prisma = () => db.client!;
afterAll(() => prisma().$disconnect());

const UNIT_SUMMARY = { id: "summary", label: "Summary", text: "AI Engineer focused on LLM pipelines and FastAPI." };
const UNIT_SKILLS = { id: "skills", label: "Skills", text: "Python, PyTorch, FastAPI" };

beforeEach(async () => {
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await prisma().profileField.create({ data: { key: "name", value: "Jane Doe" } });
  await prisma().profileLink.create({ data: { id: "lnk-1", label: "GitHub", url: "https://github.com/janedoe", sort: 0 } });
  await prisma().skill.create({ data: { id: "sk-py", profileId: TEST_PROFILE_ID, name: "Python", sort: 0 } });
  await prisma().experience.create({
    data: {
      id: "exp-1",
      profileId: TEST_PROFILE_ID,
      role: "ML Engineer",
      company: "OldCorp",
      bullets: "Built Python services",
      startYear: 2023,
      current: true,
    },
  });
});

describe("GroupResume lifecycle, freeze-on-Sent, AI cost, compatibility, and export v18", () => {
  it("shares live edits across unsent members and supports version history", async () => {
    const { id: groupId } = await createGroupResume({
      name: "Junior AI Engineer",
      profileId: TEST_PROFILE_ID,
      units: [UNIT_SUMMARY, UNIT_SKILLS],
    });
    await renameGroupResume(groupId, "Junior GenAI Engineer");

    const [appA, appB] = await Promise.all([
      prisma().application.create({ data: { id: "app-a", profileId: TEST_PROFILE_ID, company: "Acme AI", role: "Junior AI Engineer" } }),
      prisma().application.create({ data: { id: "app-b", profileId: TEST_PROFILE_ID, company: "Globex Robotics", role: "Junior GenAI Developer" } }),
    ]);

    await assignApplicationToGroup(appA.id, groupId);
    await assignApplicationToGroup(appB.id, groupId);

    const list = await listGroupResumes(TEST_PROFILE_ID);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: "Junior GenAI Engineer", liveCount: 2, frozenCount: 0 });

    // Edit through updateGroupResumeUnits -> both live applications immediately see the change and ProfileLinks stay intact.
    await updateGroupResumeUnits(
      groupId,
      async (units) => {
        units[0].text = "Updated shared summary for all AI Engineer drafts.";
      },
      { version: { cause: VersionCause.REFINED, detail: "Tightened summary" } },
    );

    const [docsA, docsB] = await Promise.all([loadDocuments(appA.id), loadDocuments(appB.id)]);
    expect(docsA.resume?.units[0].text).toBe("Updated shared summary for all AI Engineer drafts.");
    expect(docsB.resume?.units[0].text).toBe("Updated shared summary for all AI Engineer drafts.");
    expect(docsA.resumeSource).toMatchObject({ kind: "group-live", groupResumeId: groupId, liveMemberCount: 2 });
    expect(docsA.profile.links).toEqual([{ id: "lnk-1", label: "GitHub", url: "https://github.com/janedoe" }]);

    // Leave out / Put back compatibility via GroupResume trimmed + units.
    await prisma().groupResume.update({
      where: { id: groupId },
      data: {
        units: [UNIT_SUMMARY],
        trimmed: [{ kind: "unit", unit: UNIT_SKILLS, index: 1, byHand: true }],
      },
    });
    const docsAfterTrim = await loadDocuments(appA.id);
    expect(docsAfterTrim.resume?.trimmed).toHaveLength(1);

    const groupDetail = await loadGroupResume(groupId);
    expect(groupDetail?._count.versions).toBe(2);
  });

  it("freezes an immutable snapshot when marked Sent and keeps submitted resume unchanged on later group edits", async () => {
    const { id: groupId } = await createGroupResume({
      name: "Junior AI Engineer",
      profileId: TEST_PROFILE_ID,
      units: [UNIT_SUMMARY, UNIT_SKILLS],
    });
    await prisma().groupResume.update({ where: { id: groupId }, data: { fitToPage: true } });

    const [sentApp, liveApp] = await Promise.all([
      prisma().application.create({
        data: {
          id: "app-sent",
          profileId: TEST_PROFILE_ID,
          company: "Acme AI",
          role: "Junior AI Engineer",
          documents: { create: [{ kind: DocumentKind.COVER_LETTER, units: [{ id: "paragraph:1", label: "Paragraph 1", text: "Dear Acme" }] }] },
        },
      }),
      prisma().application.create({
        data: {
          id: "app-live",
          profileId: TEST_PROFILE_ID,
          company: "Globex Robotics",
          role: "Junior AI Engineer",
        },
      }),
    ]);
    await assignApplicationToGroup(sentApp.id, groupId);
    await assignApplicationToGroup(liveApp.id, groupId);

    // Mark sentApp as SENT (freezes snapshot + sets fitToPage in snapshot).
    const change = await applyStatusChange(prisma(), sentApp.id, ApplicationStatus.SENT, new Date("2026-11-24T10:00:00Z"));
    expect(change.outcome).toBe("changed");

    // Mutate the live GroupResume afterward.
    await updateGroupResumeUnits(groupId, async (units) => {
      units[0].text = "Completely new summary after Acme was sent.";
    });

    const [sentDocs, liveDocs] = await Promise.all([loadDocuments(sentApp.id), loadDocuments(liveApp.id)]);
    expect(sentDocs.resumeSource.kind).toBe("group-frozen");
    expect(sentDocs.resume?.units[0].text).toBe(UNIT_SUMMARY.text);
    expect(sentDocs.resume?.fitToPage).toBe(true);
    expect(liveDocs.resumeSource.kind).toBe("group-live");
    expect(liveDocs.resume?.units[0].text).toBe("Completely new summary after Acme was sent.");

    // Attempting to leave group or mutate frozen resume via updateDocuments leaves frozen snapshot intact.
    await expect(leaveGroupResume(sentApp.id)).rejects.toThrow(/frozen/i);
    await updateDocuments(sentApp.id, async (documents) => {
      expect(documents[DocumentKind.RESUME]).toBeUndefined();
    });

    // Undoing first send restores live group link.
    if (change.outcome === "changed") {
      await undoStatusChange(prisma(), change.event.id);
    }
    const afterUndo = await loadDocuments(sentApp.id);
    expect(afterUndo.resumeSource.kind).toBe("group-live");
    expect(afterUndo.resume?.units[0].text).toBe("Completely new summary after Acme was sent.");
  });

  it("detaches an application cleanly via leaveGroupResume while keeping its cover letter and notes", async () => {
    const { id: groupId } = await createGroupResume({
      name: "Junior AI Engineer",
      profileId: TEST_PROFILE_ID,
      units: [UNIT_SUMMARY, UNIT_SKILLS],
    });
    const app = await prisma().application.create({
      data: {
        id: "app-leave",
        profileId: TEST_PROFILE_ID,
        company: "Initech Labs",
        role: "Junior AI Engineer",
        documents: { create: [{ kind: DocumentKind.COVER_LETTER, units: [{ id: "paragraph:1", label: "Paragraph 1", text: "Specific Initech letter" }] }] },
        notes: { create: [{ body: "Mention Initech robotics paper" }] },
      },
    });
    await assignApplicationToGroup(app.id, groupId);

    await leaveGroupResume(app.id);

    // Edit group after leaving — detached app must keep its own copied resume and never see further group edits.
    await updateGroupResumeUnits(groupId, async (units) => {
      units[0].text = "Changed group summary";
    });

    const docs = await loadDocuments(app.id);
    expect(docs.resumeSource.kind).toBe("own");
    expect(docs.resume?.units[0].text).toBe(UNIT_SUMMARY.text);
    expect(docs.letter?.units[0].text).toBe("Specific Initech letter");
    expect(docs.application.notes.map((n) => n.body)).toEqual(["Mention Initech robotics paper"]);
  });

  it("deletes a group safely: detaches unsent drafts to editable copies and preserves frozen snapshots on sent apps", async () => {
    const { id: groupId } = await createGroupResume({
      name: "Junior AI Engineer",
      profileId: TEST_PROFILE_ID,
      units: [UNIT_SUMMARY, UNIT_SKILLS],
    });
    const [draftApp, sentApp] = await Promise.all([
      prisma().application.create({ data: { id: "del-draft", profileId: TEST_PROFILE_ID, company: "DraftCo", role: "AI Eng" } }),
      prisma().application.create({ data: { id: "del-sent", profileId: TEST_PROFILE_ID, company: "SentCo", role: "AI Eng" } }),
    ]);
    await assignApplicationToGroup(draftApp.id, groupId);
    await assignApplicationToGroup(sentApp.id, groupId);
    await applyStatusChange(prisma(), sentApp.id, ApplicationStatus.INTERVIEW, new Date("2026-11-24T12:00:00Z"));

    const result = await deleteGroupResume(groupId);
    expect(result).toEqual({ detachedDrafts: 1, preservedSent: 1 });
    expect(await prisma().groupResume.count()).toBe(0);

    const [draftDocs, sentDocs] = await Promise.all([loadDocuments(draftApp.id), loadDocuments(sentApp.id)]);
    expect(draftDocs.resumeSource.kind).toBe("own");
    expect(draftDocs.resume?.units[0].text).toBe(UNIT_SUMMARY.text);
    expect(sentDocs.resumeSource.kind).toBe("group-frozen");
    expect(sentDocs.resume?.units[0].text).toBe(UNIT_SUMMARY.text);
  });

  it("uses 0 resume AI calls in writeApplicationJob when grouped and 1 AI call in tailorGroupResumeJob for the whole group", async () => {
    const calls: string[] = [];
    provider.current = new MockProvider({
      reply: (call) => {
        calls.push(call.json?.name ?? "unknown");
        if (call.json?.name === "tailored_resume") {
          return {
            summary: "Tailored once for the entire Junior AI Engineer group.",
            roles: [{ id: "exp-1", bullets: ["Shipped Python AI pipelines"] }],
            projects: [],
            skills: ["Python"],
            education: [],
          };
        }
        return {
          recipient: "Acme AI · Hiring team\nBerlin",
          greeting: "Dear Acme AI team,",
          paragraphs: [{ label: "Opening", text: "Excited to join Acme AI." }],
          signOff: "Warm regards,",
        };
      },
    });

    const { id: groupId } = await createGroupResume({
      name: "Junior AI Engineer",
      profileId: TEST_PROFILE_ID,
      units: [UNIT_SUMMARY, UNIT_SKILLS],
    });
    const app1 = await prisma().application.create({
      data: {
        id: "ai-app-1",
        profileId: TEST_PROFILE_ID,
        groupResumeId: groupId,
        company: "Acme AI",
        role: "Junior AI Engineer",
        postingText: "Need Python and PyTorch",
      },
    });
    const app2 = await prisma().application.create({
      data: {
        id: "ai-app-2",
        profileId: TEST_PROFILE_ID,
        groupResumeId: groupId,
        company: "Globex Robotics",
        role: "Junior AI Engineer",
        postingText: "Need Python and FastAPI",
      },
    });

    // writeApplicationJob for app1: only writes cover letter, 0 tailored_resume calls!
    const ctx = { id: "j1", step: async () => {}, signal: new AbortController().signal };
    await writeApplicationJob.run({ applicationId: app1.id, write: "letter" }, ctx);
    expect(calls).toEqual(["cover_letter"]);

    // tailorGroupResumeJob for the group of 2 apps: exactly 1 tailored_resume call!
    calls.length = 0;
    const tailored = await tailorGroupResumeJob.run({ groupResumeId: groupId }, ctx);
    expect(tailored).toEqual({ groupResumeId: groupId, memberCount: 2 });
    expect(calls).toEqual(["tailored_resume"]);

    const [docs1, docs2] = await Promise.all([loadDocuments(app1.id), loadDocuments(app2.id)]);
    expect(docs1.resume?.units[0].text).toBe("Tailored once for the entire Junior AI Engineer group.");
    expect(docs2.resume?.units[0].text).toBe("Tailored once for the entire Junior AI Engineer group.");
  });

  it("gives a grouped draft its own copy on connector update_application, with #165 trimmed reconciliation, and refuses sent apps", async () => {
    const { id: groupId } = await createGroupResume({
      name: "Junior AI Engineer",
      profileId: TEST_PROFILE_ID,
      units: [
        UNIT_SUMMARY,
        { id: "experience:exp-1", label: "OldCorp role", text: "Built Python services\nLegacy bullet" },
        UNIT_SKILLS,
      ],
    });
    await prisma().groupResume.update({
      where: { id: groupId },
      data: {
        trimmed: [
          { kind: "unit", unit: UNIT_SKILLS, index: 2, byHand: true },
          { kind: "bullets", unitId: "experience:exp-1", label: "OldCorp role", lines: ["Built Python services"] },
        ],
      },
    });

    const app = await prisma().application.create({
      data: { id: "mcp-app", profileId: TEST_PROFILE_ID, groupResumeId: groupId, company: "Acme", role: "Junior AI Engineer" },
    });

    const before = await prisma().groupResume.findUniqueOrThrow({ where: { id: groupId } });
    const revised = await reviseWrittenApplication(app.id, {
      change: "Updated summary",
      resume: { summary: "Refined via MCP", roles: [], projects: [], education: [], skills: ["Python"] },
    });
    expect(revised).toMatchObject({ ownCopy: true });

    // The change is for this application only: the shared resume is left as it was.
    const group = await prisma().groupResume.findUniqueOrThrow({ where: { id: groupId } });
    expect(group.units).toEqual(before.units);
    expect(group.trimmed).toEqual(before.trimmed);
    expect((await prisma().application.findUniqueOrThrow({ where: { id: app.id } })).groupResumeId).toBeNull();

    // Bullets restored by profile lines are no longer in trimmed, while left-out unit stays out (#165).
    const own = await prisma().document.findUniqueOrThrow({ where: { applicationId_kind: { applicationId: app.id, kind: DocumentKind.RESUME } } });
    const units = unitsSchema.parse(own.units);
    expect(units.find((u) => u.id === "summary")?.text).toBe("Refined via MCP");
    expect(units.find((u) => u.id === "experience:exp-1")?.text).toBe("Built Python services");
    expect(units.map((u) => u.id)).not.toContain("skills");
    expect(trimmedSchema.parse(own.trimmed)).toEqual([{ kind: "unit", unit: expect.objectContaining({ id: "skills", text: "Python" }), index: 2, byHand: true }]);

    await applyStatusChange(prisma(), app.id, ApplicationStatus.SENT, new Date("2026-11-24T13:00:00Z"));
    const blocked = await reviseWrittenApplication(app.id, { change: "Too late", match: [] });
    expect(blocked).toMatchObject({ error: expect.stringContaining("Only a Draft") });
  });

  it("round-trips group resumes, versions, live assignments, and frozen snapshots in export v18 and imports v17 cleanly", async () => {
    const { id: groupId } = await createGroupResume({
      name: "Junior AI Engineer",
      profileId: TEST_PROFILE_ID,
      units: [UNIT_SUMMARY, UNIT_SKILLS],
    });
    const [liveApp, sentApp] = await Promise.all([
      prisma().application.create({ data: { id: "exp-live", profileId: TEST_PROFILE_ID, groupResumeId: groupId, company: "Acme", role: "AI Eng" } }),
      prisma().application.create({ data: { id: "exp-sent", profileId: TEST_PROFILE_ID, groupResumeId: groupId, company: "Globex", role: "AI Eng" } }),
    ]);
    await applyStatusChange(prisma(), sentApp.id, ApplicationStatus.SENT, new Date("2026-11-24T09:00:00Z"));
    await updateGroupResumeUnits(
      groupId,
      async (units) => {
        units[0].text = "Edited after Globex sent";
      },
      { version: { cause: VersionCause.REFINED, detail: "Post-send edit" } },
    );

    const exported = await buildExport(prisma(), { now: new Date("2026-11-24T12:00:00Z") });
    expect(exported.schemaVersion).toBe(EXPORT_SCHEMA_VERSION);
    expect(exported.groupResumes).toHaveLength(1);
    expect(exported.groupResumes[0].versions).toHaveLength(2);

    const parsed = parseExport(JSON.stringify(exported));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    await importExport(prisma(), parsed.data);
    const [restoredLive, restoredSent] = await Promise.all([loadDocuments(liveApp.id), loadDocuments(sentApp.id)]);
    expect(restoredLive.resumeSource.kind).toBe("group-live");
    expect(restoredLive.resume?.units[0].text).toBe("Edited after Globex sent");
    expect(restoredSent.resumeSource.kind).toBe("group-frozen");
    expect(restoredSent.resume?.units[0].text).toBe(UNIT_SUMMARY.text);

    // Legacy v17 compatibility: strip v18 fields and set schemaVersion = 17.
    const legacyV17 = {
      ...JSON.parse(JSON.stringify(exported)),
      schemaVersion: 17,
      groupResumes: undefined,
      applications: exported.applications.map((a) => ({
        ...JSON.parse(JSON.stringify(a)),
        groupResumeId: undefined,
        frozenGroupResume: undefined,
      })),
    };
    const parsedLegacy = parseExport(JSON.stringify(legacyV17));
    expect(parsedLegacy.ok).toBe(true);
    if (!parsedLegacy.ok) return;
    await importExport(prisma(), parsedLegacy.data);
    expect(await prisma().groupResume.count()).toBe(0);
    expect((await prisma().application.findUniqueOrThrow({ where: { id: liveApp.id } })).groupResumeId).toBeNull();
  });

  it("builds a group from an application's resume, its frozen snapshot, or the group it already shares", async () => {
    const app = await prisma().application.create({
      data: {
        id: "src-app",
        profileId: TEST_PROFILE_ID,
        company: "Acme",
        role: "Engineer",
        language: "English",
        followThemeLayout: true,
        showPhoto: true,
        sections: ["skills"],
        documents: { create: { kind: DocumentKind.RESUME, units: [UNIT_SUMMARY], writtenWith: "tailor@1" } },
      },
    });
    const fromDoc = await createGroupResume({ name: " From doc ", fromApplicationId: app.id });
    const stored = await prisma().groupResume.findUniqueOrThrow({ where: { id: fromDoc.id } });
    expect(stored.name).toBe("From doc");
    expect(stored.language).toBe("English");
    expect(stored.followThemeLayout).toBe(true);
    expect(stored.showPhoto).toBe(true);
    expect(unitsSchema.parse(stored.units)[0]?.id).toBe("summary");

    await prisma().application.update({
      where: { id: app.id },
      data: {
        frozenGroupResume: {
          groupResumeId: fromDoc.id,
          groupName: "Frozen",
          units: [UNIT_SKILLS],
          themeId: null,
          fitToPage: false,
          writtenWith: "frozen@1",
          frozenAt: "2026-11-01T00:00:00.000Z",
        },
      },
    });
    const fromFrozen = await createGroupResume({ name: "From frozen", fromApplicationId: app.id });
    expect(unitsSchema.parse((await prisma().groupResume.findUniqueOrThrow({ where: { id: fromFrozen.id } })).units)[0]?.id).toBe("skills");

    await prisma().application.create({ data: { id: "member", profileId: TEST_PROFILE_ID, company: "Beta", role: "Engineer", groupResumeId: fromDoc.id } });
    const fromGroup = await createGroupResume({ name: "From group", fromApplicationId: "member" });
    expect(unitsSchema.parse((await prisma().groupResume.findUniqueOrThrow({ where: { id: fromGroup.id } })).units)[0]?.id).toBe("summary");

    await expect(createGroupResume({ name: "   " })).rejects.toThrow(/name/);
    await expect(createGroupResume({ name: "Missing", fromApplicationId: "nope" })).rejects.toThrow(/no longer exists/);
    await expect(renameGroupResume(fromDoc.id, "  ")).rejects.toThrow(/name/);
    await expect(renameGroupResume("missing-group", "Name")).rejects.toThrow(/no longer exists/);

    const listed = await listGroupResumes(TEST_PROFILE_ID);
    expect(listed.find((row) => row.id === fromDoc.id)).toMatchObject({ liveCount: 1, companies: expect.arrayContaining(["Beta"]) });
    expect(await loadGroupResume("missing-group")).toBeNull();

    await prisma().posting.create({ data: { source: "JSEARCH", externalId: "g1", title: "Junior AI Engineer", company: "North", place: "Berlin", description: "Python and PyTorch" } });
    await prisma().posting.create({ data: { source: "JSEARCH", externalId: "g2", title: "Junior AI Engineer", company: "South", place: "Munich", description: "Python and FastAPI" } });
    await prisma().postingScore.create({ data: { source: "JSEARCH", externalId: "g1", profileId: TEST_PROFILE_ID, score: 90, reasons: ["Python"], redFlags: [], scoredWith: "score-posting@1", breakdown: { requirements: [{ text: "Python", mustHave: true, covered: true, evidence: "Used it", skill: "Python" }] } } });
    await prisma().postingScore.create({ data: { source: "JSEARCH", externalId: "g2", profileId: TEST_PROFILE_ID, score: 40, reasons: [], redFlags: [], scoredWith: "score-posting@1" } });

    await renameGroupResume(fromDoc.id, "Junior AI Engineer");
    await prisma().application.update({ where: { id: "member" }, data: { role: "Junior AI Engineer" } });

    const suggestions = await loadGroupSuggestions();
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]?.suggestedName).toBe("Junior AI Engineer");
    expect(suggestions[0]?.members).toHaveLength(2);
    expect(
      suggestions[0]?.members
        .map((member) => ({ title: member.title, company: member.company, place: member.place }))
        .sort((a, b) => a.company.localeCompare(b.company)),
    ).toEqual([
      { title: "Junior AI Engineer", company: "North", place: "Berlin" },
      { title: "Junior AI Engineer", company: "South", place: "Munich" },
    ]);

    const loaded = await loadGroupResume(fromDoc.id);
    expect(loaded?.name).toBe("Junior AI Engineer");
    expect(loaded?.units).toEqual([UNIT_SUMMARY]);

    const forGroup = await loadSuggestionsForGroup(fromDoc.id);
    expect(forGroup).toHaveLength(2);
    expect(
      forGroup
        .map((match) => ({
          title: match.offer.title,
          company: match.offer.company,
          place: match.offer.place,
          skills: match.offer.skills,
          score: match.score,
          sharedSkills: match.sharedSkills,
          reason: match.reason,
        }))
        .sort((a, b) => a.company.localeCompare(b.company)),
    ).toEqual([
      {
        title: "Junior AI Engineer",
        company: "North",
        place: "Berlin",
        skills: [],
        score: 0.85,
        sharedSkills: [],
        reason: "Similar role title across companies",
      },
      {
        title: "Junior AI Engineer",
        company: "South",
        place: "Munich",
        skills: [],
        score: 0.85,
        sharedSkills: [],
        reason: "Similar role title across companies",
      },
    ]);
    expect(await loadSuggestionsForGroup("missing-group")).toEqual([]);
  });
});
