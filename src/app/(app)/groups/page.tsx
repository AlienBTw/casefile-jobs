import type { Metadata } from "next";

import { Prisma } from "@/generated/prisma/client";
import { listGroupResumes, loadGroupSuggestions, loadSharedGroups } from "@/lib/group-resumes";
import { prisma } from "@/lib/prisma";
import { listProfiles, openProfileId } from "@/lib/profiles";

import { GroupsScreen } from "./groups-screen";

export const metadata: Metadata = { title: "Resume groups" };

export default async function GroupsPage() {
  const [groups, suggestions, profiles, defaultProfileId, draftApps] = await Promise.all([
    listGroupResumes(),
    loadGroupSuggestions(),
    listProfiles(),
    openProfileId(),
    prisma.application.findMany({
      where: { awaitingReview: false, sentAt: null, frozenGroupResume: { equals: Prisma.DbNull }, documents: { some: { kind: "RESUME" } } },
      orderBy: { updatedAt: "desc" },
      take: 40,
      select: { id: true, title: true, company: true, role: true, profileId: true },
    }),
  ]);

  const shared = await loadSharedGroups(groups.map((group) => group.id));

  return (
    <GroupsScreen
      shared={Object.fromEntries(shared)}
      groups={groups}
      suggestions={suggestions}
      profiles={profiles}
      defaultProfileId={defaultProfileId}
      seedApplications={draftApps.map((app) => ({
        id: app.id,
        label: [app.role || app.title, app.company].filter(Boolean).join(" · "),
        profileId: app.profileId,
      }))}
    />
  );
}
