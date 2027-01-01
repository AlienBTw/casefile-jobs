import "server-only";

import { z } from "zod";

import { JobStatus } from "@/generated/prisma/enums";
import { importedProfileSchema, type ImportedProfile } from "@/lib/profile-import";
import { prisma } from "@/lib/prisma";

// Changes a connected app proposed for a profile (propose_profile_changes).
// Like a resume reading, a proposal waits in a finished Job until the user
// merges or discards it, and the job sweep deletes it after "Keep task data
// for". Nothing is in the profile until then. One waits per profile.

const TYPE = "profile-proposal";
const keyOf = (profileId: string) => `${TYPE}:${profileId}`;
const resultSchema = z.object({ profileId: z.string(), profile: importedProfileSchema });

export type ProfileProposal = z.infer<typeof resultSchema> & { id: string; profileName: string };

/** Keeps a proposal for a profile, in place of the one waiting for it. */
export async function saveProfileProposal(profileId: string, profile: ImportedProfile): Promise<string> {
  const key = keyOf(profileId);
  const [, job] = await prisma.$transaction([
    prisma.job.deleteMany({ where: { type: TYPE, key } }),
    prisma.job.create({
      data: { type: TYPE, key, status: JobStatus.DONE, finishedAt: new Date(), input: {}, result: { profileId, profile } },
      select: { id: true },
    }),
  ]);
  return job.id;
}

/** The waiting proposals, newest first; one whose profile was deleted is left out. */
export async function listProfileProposals(id?: string): Promise<ProfileProposal[]> {
  const jobs = await prisma.job.findMany({
    where: { type: TYPE, status: JobStatus.DONE, ...(id ? { id } : {}) },
    orderBy: { createdAt: "desc" },
    select: { id: true, result: true },
  });
  if (jobs.length === 0) return [];
  const names = new Map((await prisma.profile.findMany({ select: { id: true, name: true } })).map((profile) => [profile.id, profile.name]));
  return jobs.flatMap((job) => {
    const parsed = resultSchema.safeParse(job.result);
    const profileName = parsed.success ? names.get(parsed.data.profileId) : undefined;
    return parsed.success && profileName !== undefined ? [{ ...parsed.data, id: job.id, profileName }] : [];
  });
}

export async function loadProfileProposal(id: string): Promise<ProfileProposal | null> {
  return (await listProfileProposals(id))[0] ?? null;
}

export async function deleteProfileProposal(id: string): Promise<void> {
  await prisma.job.deleteMany({ where: { id, type: TYPE } });
}
