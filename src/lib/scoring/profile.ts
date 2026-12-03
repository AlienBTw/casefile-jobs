import "server-only";

import { AiError } from "@/lib/ai/errors";
import { requireLiveProfile } from "@/lib/connector/grant";
import { prisma } from "@/lib/prisma";
import type { ProfileData } from "@/lib/profile";
import { loadProfile } from "@/lib/profile-data";
import { levelsProblem, loadProfileLevels, loadProfileWorkplace, profileIdOr } from "@/lib/profiles";

import type { ScoringProfile } from "./questions";

/**
 * A profile as scoring models read it (E25-1): its sections (or `data`, such
 * as a tailored resume read as a profile), the levels it's for and where it
 * wants to work; the first profile when `profileId` is missing or gone.
 * Fails as an AiError while its levels aren't chosen: nothing guesses them.
 */
export async function loadScoringProfile(profileId?: string | null, data?: ProfileData, strict = false): Promise<ScoringProfile> {
  const id = strict ? await requireLiveProfile(profileId, prisma) : await profileIdOr(profileId);
  const [levels, { workplace }, profile] = await Promise.all([
    loadProfileLevels(id, prisma, strict),
    loadProfileWorkplace(id, prisma, strict),
    data ?? loadProfile(id, prisma, strict),
  ]);
  if (!levels) {
    const problem = await levelsProblem(id, prisma, strict);
    throw AiError.config(`${problem?.message ?? "Set this profile's levels first."} Choose them in Profile → Jobs it's for.`);
  }
  return { data: profile, levels, workplace };
}
