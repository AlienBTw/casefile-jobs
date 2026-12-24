"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { VersionCause } from "@/generated/prisma/enums";
import { action, ActionError } from "@/lib/action";
import { isAiConfigured } from "@/lib/ai/config";
import { trimmedSchema, unitsSchema } from "@/lib/application-data";
import {
  assignApplicationToGroup,
  createGroupResume,
  deleteGroupResume,
  leaveGroupResume,
  rejoinGroupResume,
  renameGroupResume,
  saveGroupVersion,
  setOfferOptOut,
  updateGroupResumeUnits,
} from "@/lib/group-resumes";
import { findUnfinishedJobs, startJob } from "@/lib/jobs/runner";
import { tailorGroupJobKey, tailorGroupResumeJob } from "@/lib/jobs/tailor-group-resume";
import { prisma } from "@/lib/prisma";
import { cleanUnitText } from "@/lib/unit-text";

const refreshAll = (id?: string) => {
  revalidatePath("/groups");
  if (id) revalidatePath(`/groups/${id}`);
  revalidatePath("/applications");
};

export const createGroup = action(
  z.object({
    name: z.string().trim().min(1, "Give the resume group a name.").max(120),
    profileId: z.string().min(1).optional(),
    fromApplicationId: z.string().min(1).optional(),
    memberApplicationIds: z.array(z.string().min(1)).max(50).optional(),
  }),
  async ({ name, profileId, fromApplicationId, memberApplicationIds }) => {
    const created = await createGroupResume({ name, profileId, fromApplicationId });
    for (const appId of memberApplicationIds ?? []) {
      await assignApplicationToGroup(appId, created.id);
    }
    refreshAll(created.id);
    return created;
  },
);

export const renameGroup = action(
  z.object({ id: z.string().min(1), name: z.string().trim().min(1, "Give the resume group a name.").max(120) }),
  async ({ id, name }) => {
    await renameGroupResume(id, name);
    refreshAll(id);
    return null;
  },
);

export const deleteGroup = action(z.object({ id: z.string().min(1) }), async ({ id }) => {
  const result = await deleteGroupResume(id);
  refreshAll();
  return result;
});

export const addMemberToGroup = action(
  z.object({ groupResumeId: z.string().min(1), applicationId: z.string().min(1) }),
  async ({ groupResumeId, applicationId }) => {
    const result = await assignApplicationToGroup(applicationId, groupResumeId);
    refreshAll(groupResumeId);
    revalidatePath(`/applications/${applicationId}`);
    return result;
  },
);

export const removeMemberFromGroup = action(
  z.object({ applicationId: z.string().min(1) }),
  async ({ applicationId }) => {
    const result = await leaveGroupResume(applicationId);
    refreshAll(result.previousGroupResumeId);
    revalidatePath(`/applications/${applicationId}`);
    return result;
  },
);

/** Undo of taking a member out. */
export const putBackInGroup = action(
  z.object({ groupResumeId: z.string().min(1), applicationId: z.string().min(1) }),
  async ({ groupResumeId, applicationId }) => {
    await rejoinGroupResume(applicationId, groupResumeId);
    refreshAll(groupResumeId);
    revalidatePath("/agent");
    revalidatePath(`/applications/${applicationId}`);
    return null;
  },
);

/** Takes a listing or draft out of a suggested group, before anything is drafted; `out: false` undoes it. */
export const setSuggestionMember = action(
  z.object({ kind: z.enum(["posting", "application"]), id: z.string().min(1), out: z.boolean() }),
  async ({ out, ...offer }) => {
    await setOfferOptOut(offer, out);
    refreshAll();
    revalidatePath("/jobs");
    revalidatePath("/agent");
    return null;
  },
);

export const startTailoringGroup = action(
  z.object({ id: z.string().min(1), focusNote: z.string().trim().max(2000).optional() }),
  async ({ id, focusNote }) => {
    const exists = await prisma.groupResume.count({ where: { id } });
    if (!exists) throw new ActionError("That group resume no longer exists.");
    if (!(await isAiConfigured())) {
      throw new ActionError("That needs an AI provider. Choose one in Settings → AI provider.");
    }
    const key = tailorGroupJobKey(id);
    const [running] = await findUnfinishedJobs(key);
    return running?.id ?? startJob(tailorGroupResumeJob, { groupResumeId: id, focusNote }, { key });
  },
);

export const saveGroupUnit = action(
  z.object({
    id: z.string().min(1),
    unitId: z.string().min(1),
    text: z.string().max(10_000),
    expected: z.string(),
  }),
  async ({ id, unitId, text, expected }) => {
    const clean = cleanUnitText(unitId, text);
    if (!clean) throw new ActionError("Write something first, or cancel to keep it as it was.");
    await updateGroupResumeUnits(id, async (units) => {
      const unit = units.find((entry) => entry.id === unitId);
      if (!unit) throw new ActionError("That part of the resume no longer exists.");
      if (unit.text !== expected) {
        throw new ActionError("This part changed while you were editing it. Copy your text, cancel, and edit the new version.");
      }
      unit.text = clean;
      delete unit.unverified;
    });
    refreshAll(id);
    return { text: clean };
  },
);

export const leaveOutGroupUnit = action(
  z.object({ id: z.string().min(1), unitId: z.string().min(1) }),
  async ({ id, unitId }) => {
    const cut = await updateGroupResumeUnits(id, async (units) => {
      const index = units.findIndex((unit) => unit.id === unitId);
      if (index < 0) throw new ActionError("That part of the resume no longer exists.");
      const [unit] = units.splice(index, 1);
      return { kind: "unit" as const, unit, index, byHand: true as const };
    });
    const row = await prisma.groupResume.findUniqueOrThrow({ where: { id }, select: { trimmed: true } });
    const earlier = trimmedSchema.safeParse(row.trimmed);
    const trimmed = [...(earlier.success ? earlier.data : []), cut];
    await prisma.groupResume.update({ where: { id }, data: { trimmed } });
    refreshAll(id);
    return { index: trimmed.length - 1 };
  },
);

export const putBackGroupTrimmed = action(
  z.object({ id: z.string().min(1), index: z.number().int().min(0) }),
  async ({ id, index }) => {
    const row = await prisma.groupResume.findUnique({ where: { id }, select: { trimmed: true } });
    const trimmed = row ? trimmedSchema.safeParse(row.trimmed) : null;
    const item = trimmed?.success ? trimmed.data[index] : undefined;
    if (!row || !trimmed?.success || !item) {
      throw new ActionError("That's already back. Reload the page to see the resume as it is.");
    }
    await updateGroupResumeUnits(id, async (units) => {
      if (item.kind === "unit") {
        if (!units.some((unit) => unit.id === item.unit.id)) units.splice(Math.min(item.index, units.length), 0, item.unit);
        return;
      }
      const unit = units.find((entry) => entry.id === item.unitId);
      if (!unit) throw new ActionError("That part of the resume no longer exists.");
      const lines = unit.text.split("\n");
      unit.text = [...lines, ...item.lines.filter((line) => !lines.includes(line))].filter(Boolean).join("\n");
    });
    const rest = trimmed.data.filter((_, position) => position !== index);
    await prisma.groupResume.update({ where: { id }, data: { trimmed: rest.length > 0 ? rest : Prisma.DbNull } });
    refreshAll(id);
    return null;
  },
);

export const setGroupTheme = action(
  z.object({ id: z.string().min(1), themeId: z.string().min(1) }),
  async ({ id, themeId }) => {
    if (!(await prisma.theme.count({ where: { id: themeId } }))) {
      throw new ActionError("That theme doesn't exist anymore. Reload the page to see your themes.");
    }
    const { count } = await prisma.groupResume.updateMany({ where: { id }, data: { themeId } });
    if (count === 0) throw new ActionError("That group resume no longer exists.");
    refreshAll(id);
    return null;
  },
);

export const setGroupFollowThemeLayout = action(
  z.object({ id: z.string().min(1), follow: z.boolean() }),
  async ({ id, follow }) => {
    const { count } = await prisma.groupResume.updateMany({ where: { id }, data: { followThemeLayout: follow } });
    if (count === 0) throw new ActionError("That group resume no longer exists.");
    refreshAll(id);
    return null;
  },
);

export const setGroupShowPhoto = action(
  z.object({ id: z.string().min(1), show: z.boolean() }),
  async ({ id, show }) => {
    const { count } = await prisma.groupResume.updateMany({ where: { id }, data: { showPhoto: show } });
    if (count === 0) throw new ActionError("That group resume no longer exists.");
    refreshAll(id);
    return null;
  },
);

export const setGroupFitToPage = action(
  z.object({ id: z.string().min(1), fit: z.boolean() }),
  async ({ id, fit }) => {
    const { count } = await prisma.groupResume.updateMany({ where: { id }, data: { fitToPage: fit } });
    if (count === 0) throw new ActionError("That group resume no longer exists.");
    refreshAll(id);
    return null;
  },
);

export const restoreGroupVersion = action(
  z.object({ id: z.string().min(1), versionId: z.string().min(1) }),
  async ({ id, versionId }) => {
    const version = await prisma.groupResumeVersion.findFirst({
      where: { id: versionId, groupResumeId: id },
      select: { units: true, createdAt: true },
    });
    if (!version) throw new ActionError("That version no longer exists.");
    const units = unitsSchema.parse(version.units);
    const stillLeftOut = await updateGroupResumeUnits(
      id,
      async (current, tx, meta) => {
        if (JSON.stringify(current) === JSON.stringify(units)) {
          throw new ActionError("That's the version you have now.");
        }
        const newest = await tx.groupResumeVersion.findFirst({
          where: { groupResumeId: id },
          orderBy: { createdAt: "desc" },
          select: { units: true },
        });
        if (!newest || JSON.stringify(unitsSchema.parse(newest.units)) !== JSON.stringify(current)) {
          await saveGroupVersion(tx, id, current, { cause: VersionCause.BEFORE_RESTORE });
        }
        current.splice(0, current.length, ...units);
        const trimmed = trimmedSchema.safeParse(meta.trimmed);
        if (!trimmed.success) return null;
        return trimmed.data.filter((cut) =>
          cut.kind === "unit"
            ? !units.some((unit) => unit.id === cut.unit.id)
            : !cut.lines.every((line) => units.find((unit) => unit.id === cut.unitId)?.text.includes(line)),
        );
      },
      { version: { cause: VersionCause.RESTORED, detail: version.createdAt.toISOString() } },
    );
    if (stillLeftOut) {
      await prisma.groupResume.update({
        where: { id },
        data: { trimmed: stillLeftOut.length > 0 ? stillLeftOut : Prisma.DbNull },
      });
    }
    refreshAll(id);
    return null;
  },
);
