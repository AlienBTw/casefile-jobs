"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { PageHeader } from "@/components/page-header";
import { toast, toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { ImportedProfile } from "@/lib/profile-import";
import type { ImportMarks } from "@/lib/profile-import-apply";
import { levelRange } from "@/lib/profile-levels";

import { applyProposal, discardProposal } from "../actions";
import { LevelsPicker, type LevelChoice } from "../levels-field";

import { Preview } from "./profile-import";

/**
 * Reviews what a connected app proposed for a profile, on the resume import's
 * preview. It's added by merging, or discarded; there's no Replace, as a
 * proposal holds only some of a profile.
 */
export function ProfileProposalReview({
  proposal,
  marks,
  needsLevels = false,
}: {
  /** Null once it was added, discarded or replaced by a newer one. `profileName` is empty with one profile. */
  proposal: { id: string; profileId: string; profileName: string; profile: ImportedProfile } | null;
  marks?: ImportMarks;
  needsLevels?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [levels, setLevels] = useState<LevelChoice>({ from: "", to: "" });
  const back = proposal ? `/profile?profile=${proposal.profileId}` : "/profile";
  // A profile without levels can set them here; adding doesn't wait for them.
  const range = levelRange(levels.from, levels.to);
  // Every part is there already, or can't be added: there's only dismissing it.
  const nothingToAdd =
    !!marks &&
    [Object.values(marks.basics), marks.links, marks.skills, marks.languages, marks.experience, marks.projects, marks.education, marks.certifications, marks.publications, marks.references]
      .flat()
      .every((mark) => mark.status === "same" || mark.status === "full");

  async function decide(add: boolean) {
    if (!proposal || busy) return;
    setBusy(true);
    try {
      const result = toastResult(
        await (add ? applyProposal({ proposalId: proposal.id, ...(range ? { levels: range } : {}) }) : discardProposal({ proposalId: proposal.id })),
      );
      if (result.ok) router.push(back);
    } catch {
      toast("That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        breadcrumb={[{ label: "Profile", href: back }, { label: "Proposed changes" }]}
        title="Proposed changes"
        description={`A connected app proposed these${proposal?.profileName ? ` for “${proposal.profileName}”` : " for your profile"}. Nothing goes into your profile until you add it.`}
        actions={
          <Link href={back} className={buttonClassName("secondary")}>
            Back to your profile
          </Link>
        }
      />
      <div className="flex max-w-[816px] flex-col gap-6 px-10 pb-20">
        {!proposal ? (
          <Card className="text-sm">
            <p role="status">This proposal is no longer waiting: it was added or discarded, a newer one replaced it, or it was kept too long.</p>
          </Card>
        ) : (
          <>
            <Preview profile={proposal.profile} marks={marks} />
            {needsLevels && !nothingToAdd && (
              <Card className="flex flex-col gap-3">
                <h3 className="text-[15px] font-medium">The levels this profile is for (optional)</h3>
                <LevelsPicker value={levels} onChange={setLevels} />
              </Card>
            )}
            {nothingToAdd ? (
              <Card className="flex flex-col items-start gap-4">
                <p role="status" className="text-sm">
                  There&apos;s nothing to add: nothing here is new to your profile or changes it.
                </p>
                <Button aria-disabled={busy || undefined} onClick={() => void decide(false)}>
                  Dismiss
                </Button>
              </Card>
            ) : (
              <Card className="flex flex-col gap-4">
                <p className="text-sm text-muted">
                  Adding puts what&apos;s new into your profile. Lines under a role, project or degree are added after the ones there. Where it changes anything else you already have,
                  the proposal wins; everything else is kept. Contact details, links and languages are shared by all your profiles, so changes to those show in each of them.
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <Button aria-disabled={busy || undefined} onClick={() => void decide(true)}>
                    Add to my profile
                  </Button>
                  <Button variant="secondary" aria-disabled={busy || undefined} onClick={() => void decide(false)}>
                    Discard
                  </Button>
                </div>
              </Card>
            )}
          </>
        )}
      </div>
    </>
  );
}
