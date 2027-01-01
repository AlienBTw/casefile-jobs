import type { Metadata } from "next";

import { isAiConfigured, loadAiConfig } from "@/lib/ai/config";
import { jobRetentionLabel } from "@/lib/settings";
import { compareImportedProfile } from "@/lib/profile-import-apply";
import { loadProfileProposal } from "@/lib/profile-proposals";
import { listProfiles, loadProfileLevels, openProfileId } from "@/lib/profiles";
import { prisma } from "@/lib/prisma";
import { loadSettings } from "@/lib/settings-data";

import { ProfileImport } from "./profile-import";
import { ProfileProposalReview } from "./profile-proposal";

export const metadata: Metadata = { title: "Import from a resume" };

/**
 * Starts the profile from an existing resume file (E4-10, PRO-12); `?job=` follows
 * a reading in progress, and `?proposal=` reviews what a connected app proposed.
 */
export default async function ProfileImportPage({ searchParams }: PageProps<"/profile/import">) {
  const { job, profile: asked, proposal: proposalId } = await searchParams;
  if (typeof proposalId === "string") {
    const proposal = await loadProfileProposal(proposalId);
    if (!proposal) return <ProfileProposalReview proposal={null} />;
    const [marks, profiles, levels] = await Promise.all([
      compareImportedProfile(prisma, proposal.profileId, proposal.profile),
      listProfiles(),
      loadProfileLevels(proposal.profileId),
    ]);
    return (
      <ProfileProposalReview
        key={proposal.id}
        proposal={{ ...proposal, profileName: profiles.length > 1 ? proposal.profileName : "" }}
        marks={marks}
        needsLevels={!levels}
      />
    );
  }
  // Into the profile asked for, or the one last opened (E24-2).
  const profileId = await openProfileId(typeof asked === "string" ? asked : null);
  const [aiReady, ai, settings, profiles, levels] = await Promise.all([isAiConfigured(), loadAiConfig(), loadSettings(), listProfiles(), loadProfileLevels(profileId)]);
  return (
    <ProfileImport
      profileId={profileId}
      profileName={profiles.length > 1 ? profiles.find((entry) => entry.id === profileId)?.name : undefined}
      needsLevels={!levels}
      aiReady={aiReady}
      provider={ai.provider}
      initialJobId={typeof job === "string" ? job : null}
      keptFor={jobRetentionLabel(settings.jobRetentionHours)}
    />
  );
}
