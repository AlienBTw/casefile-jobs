"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";

import { AiToolPromptDialog } from "@/components/ai-tool-prompt-dialog";
import { useInDesktopApp } from "@/components/desktop-context";
import { FitDetails } from "@/components/fit-details";
import { GroupMembers, GroupReasons, removeWithUndo, type GroupRow } from "@/components/group-why";
import { ScoreMenu } from "@/components/score-menu";
import { listingList, listingPreview, ListingRow, listingSplit, PreviewBody, PreviewCard, PreviewFacts, PreviewHeader, RowTag } from "@/components/listing";
import { ScoreRing } from "@/components/score-ring";
import { coverageOf } from "@/lib/posting-coverage";
import { fitBand } from "@/lib/fit";
import { linksAttribution, SourceAttribution } from "@/components/source-attribution";
import { toast, toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useJob } from "@/hooks/use-job";
import { openPendingTab, sendPendingTab } from "@/lib/claude-tab";
import { cn } from "@/lib/cn";
import { isBoardLink } from "@/lib/dedupe";
import { postingSearchUrl } from "@/lib/posting-search-url";
import type { BatchView } from "@/lib/ai/batch/runner";
import type { LocalHandoff } from "@/lib/connector/handoff";
import type { ListingGroup, ListingGrouping } from "@/lib/group-resumes";
import type { JobView } from "@/lib/jobs/runner";
import { postedAgo, postingKey, type FoundPosting, type LibraryFilters, type PostingState, type ProfileFit, type ShownPosting } from "@/lib/job-search/search";
import { portalNames, postingPage, sourceInfo } from "@/lib/job-search/sources";

import {
  dismissFoundPosting,
  loadFullText,
  loadLibraryPage,
  lookupPostingLink,
  markPostingsSeen,
  moveBackPostings,
  removeAllArchived,
  removeArchivedPostings,
  restorePosting,
  savePostingForLater,
  setListingGrouping,
  splitSameJob,
  startBatchScore,
  startBatchTailor,
  startScoringPosting,
  unsavePosting,
} from "./actions";
import { putBackInGroup, removeMemberFromGroup } from "../groups/actions";
import { AgentDraft } from "./agent-draft";
import { useStartApplication } from "./use-start-application";

/** Narrow windows show the posting above the list. */
const NARROW = "(max-width: 1023px)";

export type PostingResultsProps = {
  today: string;
  /** Score opens a Claude chat, which scores through the connector: it's on, and Casefile Jobs has no AI model of its own (#221). */
  scoreInClaude?: boolean;
  /** The library's first page through its filters (E22-5). */
  postings: ShownPosting[];
  /** The filters, for the next pages and for which postings belong in the list. */
  filters: LibraryFilters;
  /** How many postings the filters show in all, and whether there are more to load. */
  total: number;
  more: boolean;
  /** What the list says when nothing fits. */
  empty: string;
  /** The profiles, for Score to ask which (E25-5); it asks nothing with one. */
  profiles?: { id: string; name: string }[];
  /** Called when a batch job starts so the parent screen can track and render it across filter changes. */
  onBatchStarted?: (batch: BatchView) => void;
  /** Called once a Save, unsave, Dismiss or restore is kept, so the parent's counts can follow. */
  onStateChanged?: () => void;
  /** Which listings get one resume between them, and which the user took out. */
  grouping?: ListingGrouping;
};

/** A listing's share of a resume: with whom, or that the user took it out. */
type Sharing = { group: ListingGroup | null; optedOut: boolean };

const sharingOf = (grouping: ListingGrouping | undefined, key: string): Sharing => ({
  group: grouping?.groups.find((group) => group.members.some((member) => member.key === key)) ?? null,
  optedOut: grouping?.optedOut.includes(key) ?? false,
});

/** The row's tag: how many listings the one resume is for, or that it's an existing group's. */
const sharingTag = ({ group }: Sharing) => (!group ? "" : group.groupResume ? "Shared resume" : `One resume for ${group.members.length}`);

/** A postingKey taken apart again: source ids have no colon. */
const refOf = (key: string) => ({ source: key.slice(0, key.indexOf(":")), externalId: key.slice(key.indexOf(":") + 1) });

/** What a score job gives: the posting's best score and all its scores (E25-5). */
type Scored = { score: ProfileFit | null; scores: ProfileFit[] };

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** "Found by the agent · Frontend Berlin" (E22-8), or "" when the agent didn't find it. */
const foundByAgent = ({ agentSearches }: PostingState) =>
  agentSearches.length === 0 ? "" : ["Found by the agent", agentSearches.filter(Boolean).join(", ")].filter(Boolean).join(" · ");

/** The posting's link, or the employer's own when it's on a job board and a portal that found the same job has that (E22-6). */
const bestLink = (posting: ShownPosting) =>
  posting.url && !isBoardLink(posting.url) ? posting.url : (posting.state.foundOn.find((entry) => entry.url && !isBoardLink(entry.url))?.url ?? posting.url);

/**
 * Postings in a list, and the selected one's whole text beside it, or above
 * it on narrow windows: the positions library through its filters (E22-5).
 * A posting that stops fitting (unsaved in Saved, brought back in
 * Dismissed, dismissed anywhere else) leaves the list; opening one makes it
 * no longer new. In the Archive (E22-7), postings can be selected, moved
 * back or removed.
 */
export function PostingResults(props: PostingResultsProps) {
  const { show } = props.filters;
  const archive = props.filters.tab === "archive";
  const [postings, setPostings] = useState(props.postings);
  const [more, setMore] = useState(props.more);
  // A refresh brings the library as it is now (a portal answered, Mark all as seen): take it, keeping
  // what's under way here, such as a score being worked out.
  const [given, setGiven] = useState(props.postings);
  if (props.postings !== given) {
    setGiven(props.postings);
    setPostings(props.postings);
    setMore(props.more);
  }
  const [loadingMore, setLoadingMore] = useState(false);
  const inView = ({ state }: ShownPosting) =>
    archive ? state.archived : show === "saved" ? state.saved : show === "dismissed" ? state.dismissed : !state.dismissed;
  const visible = postings.filter(inView);
  // Jump to opens a posting with ?focus=<its key> (E27-6).
  const focus = useSearchParams().get("focus");
  const focused = focus && visible.some((posting) => postingKey(posting) === focus) ? focus : null;
  const [selectedKey, setSelectedKey] = useState(focused ?? (visible[0] ? postingKey(visible[0]) : null));
  const [focusSeen, setFocusSeen] = useState(focus);
  if (focus !== focusSeen) {
    setFocusSeen(focus);
    if (focused) setSelectedKey(focused);
  }
  const selected = visible.find((posting) => postingKey(posting) === selectedKey) ?? visible[0] ?? null;
  const detail = useRef<HTMLElement>(null);
  const now = new Date(props.today);
  const { starting, start } = useStartApplication();
  const router = useRouter();
  // Postings selected in the Archive, by postingKey, and whether "Remove all" is asking.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [confirmingRemoveAll, setConfirmingRemoveAll] = useState(false);
  // Postings being scored (#208), with the step under way, by postingKey.
  const [scoring, setScoring] = useState<Record<string, { jobId: string; step: string | null }>>({});
  const [lookingUp, setLookingUp] = useState<Record<string, boolean>>({});
  const [lookupNote, setLookupNote] = useState<Record<string, string>>({});
  // Batch start pending state (JH-5 F5).
  const [startingBatch, setStartingBatch] = useState<"score" | "tailor" | null>(null);

  const updateState = (key: string, change: Partial<PostingState>) =>
    setPostings((list) => list.map((posting) => (postingKey(posting) === key ? { ...posting, state: { ...posting.state, ...change } } : posting)));

  /** Opening a posting: shown beside the list, and no longer new. */
  const select = (key: string, { reveal = false } = {}) => {
    setSelectedKey(key);
    if (reveal && window.matchMedia?.(NARROW).matches) detail.current?.scrollIntoView({ block: "start" });
    const posting = postings.find((entry) => postingKey(entry) === key);
    if (posting?.state.new && posting.state.postingId) {
      updateState(key, { new: false });
      void markPostingsSeen({ postingIds: [posting.state.postingId] });
    }
  };

  /** Changes a posting's state; when that takes it out of the list, the next one takes its place. */
  const change = (posting: ShownPosting, state: Partial<PostingState>) => {
    const key = postingKey(posting);
    const index = visible.findIndex((entry) => postingKey(entry) === key);
    const after = visible[index + 1] ?? visible[index - 1];
    updateState(key, state);
    if (!inView({ ...posting, state: { ...posting.state, ...state } }) && after) setSelectedKey(postingKey(after));
  };

  const save = async (posting: ShownPosting) => {
    const result = toastResult(await savePostingForLater({ posting: withoutState(posting) }));
    if (!result.ok) return;
    change(posting, { saved: true, dismissed: false, new: false, archived: false, postingId: result.data.postingId });
    setSelectedKey(postingKey(posting));
    props.onStateChanged?.();
  };

  const unsave = async (posting: ShownPosting) => {
    const result = await unsavePosting({ source: posting.source, externalId: posting.externalId });
    if (!result.ok) return void toast(result.error);
    change(posting, { saved: false });
    props.onStateChanged?.();
    // In Saved, the posting leaves the list: Undo puts it back.
    if (show === "saved") toast("Removed from Saved.", { action: { label: "Undo", onClick: () => void save(posting) } });
    else toastResult(result);
  };

  const restore = async (posting: ShownPosting, saved: boolean) => {
    const result = toastResult(await restorePosting({ source: posting.source, externalId: posting.externalId, saved }));
    if (!result.ok) return;
    change(posting, { dismissed: false, saved });
    props.onStateChanged?.();
    if (show === "dismissed") toast("Brought back. It's in Positions again.");
  };

  const dismiss = async (posting: ShownPosting) => {
    const result = await dismissFoundPosting({ posting: withoutState(posting) });
    if (!result.ok) return void toast(result.error);
    change(posting, { dismissed: true, saved: false, new: false, archived: false });
    props.onStateChanged?.();
    toast("Dismissed. It won't come back, from any search.", {
      action: {
        label: "Undo",
        onClick: () => {
          void restore(posting, result.data.wasSaved);
          setSelectedKey(postingKey(posting));
        },
      },
    });
  };

  // The desktop app's hand-off: the prompt to paste instead of a claude.ai chat.
  const desktop = useInDesktopApp();
  const [handoff, setHandoff] = useState<LocalHandoff | null>(null);

  const score = async (posting: ShownPosting, profiles?: string) => {
    const key = postingKey(posting);
    if (scoring[key]) return;
    setScoring((current) => ({ ...current, [key]: { jobId: "", step: null } }));
    // Opened now, while the click still counts: a tab opened after waiting is blocked as a pop-up (#221).
    const chat = props.scoreInClaude && !desktop ? openPendingTab() : null;
    const result = toastResult(await startScoringPosting({ posting: withoutState(posting), profiles }));
    if (result.ok && "setLevels" in result.data) {
      // The profile's levels aren't chosen yet (E24-3): where to choose them.
      const { message, href } = result.data.setLevels;
      chat?.close();
      setScoring((current) => without(current, key));
      toast(message, { action: { label: "Choose levels", onClick: () => window.location.assign(href) } });
      return;
    }
    if (result.ok && "handoff" in result.data) {
      setScoring((current) => without(current, key));
      if (typeof result.data.handoff !== "string") {
        chat?.close();
        setHandoff(result.data.handoff);
        return;
      }
      sendPendingTab(chat, result.data.handoff);
      toast("Scoring it in Claude. Reload this page once Claude has saved the score.");
      return;
    }
    chat?.close();
    setScoring((current) => (result.ok && "jobId" in result.data ? { ...current, [key]: { jobId: result.data.jobId, step: null } } : without(current, key)));
  };

  const scoringChanged = (key: string, job: JobView<Scored>) => {
    if (job.status === "DONE" || job.status === "FAILED") {
      setScoring((current) => without(current, key));
      if (job.status === "DONE" && job.result) {
        updateState(key, job.result);
        // The new score can put it with similar listings, or take it out.
        router.refresh();
      } else toast(job.error ?? "The posting couldn't be scored. Try again.");
      return;
    }
    setScoring((current) => (current[key] ? { ...current, [key]: { ...current[key], step: job.step } } : current));
  };

  /** Out of the Archive (Move back, Remove): out of this list, and the counts change. */
  const leaveArchive = (gone: readonly ShownPosting[]) => {
    const keys = new Set(gone.map(postingKey));
    const next = visible.find((posting) => !keys.has(postingKey(posting)));
    setPostings((list) => list.map((posting) => (keys.has(postingKey(posting)) ? { ...posting, state: { ...posting.state, archived: false } } : posting)));
    setChosen((current) => new Set([...current].filter((key) => !keys.has(key))));
    if (selected && keys.has(postingKey(selected)) && next) setSelectedKey(postingKey(next));
    router.refresh();
  };

  const rowsOf = (list: readonly ShownPosting[]) => list.flatMap((posting) => (posting.state.postingId ? [posting.state.postingId] : []));

  const moveBackFromArchive = async (list: readonly ShownPosting[]) => {
    if (toastResult(await moveBackPostings({ postingIds: rowsOf(list) })).ok) leaveArchive(list);
  };

  const removeFromArchive = async (list: readonly ShownPosting[]) => {
    if (toastResult(await removeArchivedPostings({ postingIds: rowsOf(list) })).ok) leaveArchive(list);
  };

  const removeAll = async () => {
    if (toastResult(await removeAllArchived({ filters: props.filters })).ok) {
      setChosen(new Set());
      router.refresh();
    }
  };

  const chosenPostings = visible.filter((posting) => chosen.has(postingKey(posting)));
  const toggle = (key: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const toastBatchError = (message: string) => {
    if (message.includes("Settings")) {
      toast(message, { action: { label: "AI settings", onClick: () => router.push("/settings#ai") } });
      return;
    }
    toast(message);
  };

  const runBatchScore = async (profiles?: string) => {
    if (chosenPostings.length === 0 || startingBatch) return;
    setStartingBatch("score");
    const result = await startBatchScore({ postings: chosenPostings.map(withoutState), profiles });
    setStartingBatch(null);
    if (!result.ok) {
      toastBatchError(result.error);
      return;
    }
    if ("setLevels" in result.data) {
      const { message, href } = result.data.setLevels;
      toast(message, { action: { label: "Choose levels", onClick: () => window.location.assign(href) } });
      return;
    }
    props.onBatchStarted?.(result.data.batch);
    setChosen(new Set());
  };

  const runBatchTailor = async () => {
    if (chosenPostings.length === 0 || startingBatch) return;
    setStartingBatch("tailor");
    const result = await startBatchTailor({ postings: chosenPostings.map(withoutState) });
    setStartingBatch(null);
    if (!result.ok) {
      toastBatchError(result.error);
      return;
    }
    props.onBatchStarted?.(result.data.batch);
    setChosen(new Set());
  };

  /** "Not the same job" (E22-6): the postings merged into this one show on their own again. */
  const split = async (posting: ShownPosting) => {
    if (!posting.state.postingId) return;
    const result = toastResult(await splitSameJob({ postingId: posting.state.postingId }));
    if (result.ok) router.refresh();
  };

  /** One click takes a listing (by its key) out of its group, with Undo. */
  const ungroup = (key: string) => {
    const ref = refOf(key);
    void removeWithUndo({
      remove: () => setListingGrouping({ ...ref, grouped: false }),
      undo: () => setListingGrouping({ ...ref, grouped: true }),
      message: "It gets a resume of its own from now on.",
      changed: () => router.refresh(),
    });
  };

  const regroup = async (posting: ShownPosting) => {
    const result = toastResult(await setListingGrouping({ source: posting.source, externalId: posting.externalId, grouped: true }));
    if (!result.ok) return;
    toast("It can share a resume with similar listings again.");
    router.refresh();
  };

  /** Takes an application already using the group's resume out of it. */
  const leaveGroupWith = (applicationId: string, groupResumeId: string) =>
    void removeWithUndo({
      remove: () => removeMemberFromGroup({ applicationId }),
      undo: () => putBackInGroup({ applicationId, groupResumeId }),
      message: "Removed from the group. It kept its own editable copy of the resume.",
      changed: () => router.refresh(),
    });

  const lookupLink = async (posting: ShownPosting) => {
    const key = postingKey(posting);
    if (lookingUp[key]) return;
    setLookingUp((current) => ({ ...current, [key]: true }));
    setLookupNote((current) => without(current, key));
    const result = await lookupPostingLink({ source: posting.source, externalId: posting.externalId });
    setLookingUp((current) => without(current, key));
    if (!result.ok) {
      const errorMessage = result.error;
      setLookupNote((current) => ({ ...current, [key]: errorMessage }));
      return;
    }
    if (result.data.found) {
      const savedUrl = result.data.url;
      setPostings((list) => list.map((item) => (postingKey(item) === key ? { ...item, url: savedUrl } : item)));
      toastResult(result);
      router.refresh();
      return;
    }
    const noteMessage = result.data.message;
    setLookupNote((current) => ({ ...current, [key]: noteMessage }));
  };

  /** The library's next page, through the same filters. */
  const showMore = async () => {
    if (!more || loadingMore) return;
    setLoadingMore(true);
    const result = await loadLibraryPage({ filters: props.filters, offset: postings.length });
    setLoadingMore(false);
    if (!result.ok) return void toast(result.error);
    const seen = new Set(postings.map(postingKey));
    setPostings([...postings, ...result.data.postings.filter((posting) => !seen.has(postingKey(posting)))]);
    setMore(result.data.more);
  };

  const counted = archive
    ? `${plural(props.total, "posting", "postings")} in the Archive${more ? `, showing ${postings.length}` : ""}`
    : show === "saved"
      ? plural(visible.length, "saved posting", "saved postings")
      : show === "dismissed"
        ? `${plural(visible.length, "dismissed posting", "dismissed postings")}, kept out of every search`
        : `${plural(props.total, "posting", "postings")}${more ? `, showing ${postings.length}` : ""}`;

  return (
    <div className={listingSplit}>
      <AiToolPromptDialog handoff={handoff} onClose={() => setHandoff(null)} />
      {Object.entries(scoring).map(([key, { jobId }]) =>
        jobId ? <ScoreWatcher key={jobId} jobId={jobId} onChange={(job) => scoringChanged(key, job)} /> : null,
      )}
      {/* The 600 px list (E32-1), beside the preview on wide windows. */}
      <div className={listingList}>
        <p className={cn("px-5 pt-3 pb-1 text-meta text-muted", visible.length === 0 && "hidden")}>{counted}</p>
        {visible.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 px-5 py-2">
            <Checkbox
              label={chosenPostings.length > 0 ? `${chosenPostings.length} selected` : "Select all"}
              checked={chosenPostings.length > 0 && chosenPostings.length === visible.length}
              ref={(input) => {
                if (input) input.indeterminate = chosenPostings.length > 0 && chosenPostings.length < visible.length;
              }}
              onChange={() => setChosen(chosenPostings.length === visible.length ? new Set() : new Set(visible.map(postingKey)))}
              className="mr-2"
            />
            {archive ? (
              <>
                {chosenPostings.length > 0 && (
                  <>
                    <Button variant="secondary" size="sm" onClick={() => void moveBackFromArchive(chosenPostings)}>
                      Move back
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => void removeFromArchive(chosenPostings)}>
                      Remove
                    </Button>
                  </>
                )}
                <Button variant="secondary" size="sm" className="ml-auto" onClick={() => setConfirmingRemoveAll(true)}>
                  Remove all
                </Button>
                <ConfirmDialog
                  open={confirmingRemoveAll}
                  onOpenChange={setConfirmingRemoveAll}
                  title={props.total === 1 ? "Remove the posting in the Archive?" : `Remove all ${props.total} postings in the Archive?`}
                  description="They leave Casefile Jobs for good, and no search brings them back. Saved postings and applications aren't touched."
                  confirmLabel="Remove all"
                  onConfirm={() => void removeAll()}
                />
              </>
            ) : show !== "dismissed" ? (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={chosenPostings.length === 0 || startingBatch !== null}
                  title={chosenPostings.length === 0 ? "Select one or more postings first" : "Score selected postings in a batch"}
                  onClick={() => void runBatchScore((props.profiles?.length ?? 0) > 1 ? "all" : undefined)}
                >
                  {startingBatch === "score" ? "Starting…" : "Batch score"}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={chosenPostings.length === 0 || startingBatch !== null}
                  title={chosenPostings.length === 0 ? "Select one or more postings first" : "Prepare reviewable draft applications for selected postings"}
                  onClick={() => void runBatchTailor()}
                >
                  {startingBatch === "tailor" ? "Starting…" : "Batch prepare drafts"}
                </Button>
              </>
            ) : null}
          </div>
        )}

        {visible.length === 0 ? (
          <div className="mx-5 my-4 rounded-panel border border-line-card bg-card px-5 py-9 text-center text-sm text-muted">{props.empty}</div>
        ) : (
          <PostingList
            postings={visible}
            chosen={chosen}
            onChoose={toggle}
            selectedKey={selected ? postingKey(selected) : null}
            now={now}
            onSelect={select}
            scoring={scoring}
            grouping={props.grouping}
          />
        )}

        {more && (
          <Button variant="secondary" className="mx-5 my-3 self-start" onClick={() => void showMore()} aria-disabled={loadingMore || undefined}>
            {loadingMore ? "Loading more…" : "Show more"}
          </Button>
        )}
      </div>

      {selected && (
        <PostingDetail
          key={postingKey(selected)}
          ref={detail}
          posting={selected}
          now={now}
          onSave={() => void save(selected)}
          onUnsave={() => void unsave(selected)}
          onDismiss={() => void dismiss(selected)}
          onRestore={() => void restore(selected, false)}
          scoring={scoring[postingKey(selected)] ?? null}
          onScore={(profiles) => void score(selected, profiles)}
          profiles={props.profiles ?? []}
          onSplit={() => void split(selected)}
          onMoveBack={() => void moveBackFromArchive([selected])}
          onRemove={() => void removeFromArchive([selected])}
          lookingUp={Boolean(lookingUp[postingKey(selected)])}
          lookupNote={lookupNote[postingKey(selected)] ?? null}
          onLookupLink={() => void lookupLink(selected)}
          sharing={sharingOf(props.grouping, postingKey(selected))}
          shownKeys={new Set(visible.map(postingKey))}
          onShow={(key) => select(key)}
          onUngroup={ungroup}
          onRegroup={() => void regroup(selected)}
          onLeaveGroup={leaveGroupWith}
        >
          {!selected.state.dismissed && (
            <StartButton starting={starting === postingKey(selected)} onClick={() => void start(withoutState(selected), postingKey(selected))} />
          )}
          {!selected.state.dismissed && selected.state.agent && <AgentDraft agent={selected.state.agent} />}
        </PostingDetail>
      )}
    </div>
  );
}

/** A copy of `record` without `key`. */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const copy = { ...record };
  delete copy[key];
  return copy;
}

/** Follows a posting's scoring job (#208) or a batch job. */
function ScoreWatcher<T = Scored>({ jobId, onChange }: { jobId: string; onChange: (job: JobView<T>) => void }) {
  useJob<T>(jobId, 0, onChange);
  return null;
}

/** "Start application →" on a posting (E14-8). */
function StartButton({ starting, onClick }: { starting: boolean; onClick: () => void }) {
  return (
    <Button size="sm" aria-disabled={starting || undefined} onClick={starting ? undefined : onClick}>
      {starting ? "Starting…" : "Start application →"}
    </Button>
  );
}

/** The posting as the server takes it back: without where it stands. */
function withoutState(posting: ShownPosting): FoundPosting {
  const { state, ...found } = posting;
  void state;
  return found;
}

function PostingList({
  postings,
  chosen,
  onChoose,
  selectedKey,
  now,
  onSelect,
  scoring,
  grouping,
}: {
  grouping?: ListingGrouping;
  postings: ShownPosting[];
  /** In the Archive: the postings selected, by postingKey; null elsewhere. */
  chosen: ReadonlySet<string> | null;
  onChoose: (key: string) => void;
  selectedKey: string | null;
  now: Date;
  onSelect: (key: string, options?: { reveal?: boolean }) => void;
  /** Postings being scored, by postingKey. */
  scoring: Record<string, unknown>;
}) {
  // Up and down move through the list, as in a mail inbox.
  const move = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-posting]")];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const target = buttons[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (!target) return;
    event.preventDefault();
    target.focus();
    onSelect(target.dataset.posting!);
  };

  return (
    <ul aria-label="Postings" className="flex flex-col border-t border-line" onKeyDown={move}>
      {postings.map((posting) => {
        const key = postingKey(posting);
        const title = posting.title || "Untitled posting";
        const fit = posting.state.score;
        return (
          <li key={key} className="relative flex w-full min-w-0 items-start">
            {chosen && (
              <Checkbox
                aria-label={`Select “${title}”`}
                checked={chosen.has(key)}
                onChange={() => onChoose(key)}
                className="mt-5 ml-5"
              />
            )}
            <ListingRow
              data-posting={key}
              selected={key === selectedKey}
              dimmed={posting.state.dismissed}
              onClick={() => onSelect(key, { reveal: true })}
              // The coverage ring (E32-2); an empty one until it's scored. A score without a list of
              // requirements has nothing to fill it with, and mustn't say the posting has none.
              lead={
                fit?.breakdown ? (
                  <ScoreRing {...coverageOf(fit)} />
                ) : fit ? (
                  <span role="img" aria-label="Scored without a list of requirements" className="grid h-7 w-11 flex-none place-items-center rounded-full border border-line-field bg-card font-mono text-xs text-muted">
                    –
                  </span>
                ) : (
                  <span aria-hidden="true" className={cn("block h-7 w-11 rounded-full border border-dashed border-line-strong", Boolean(scoring[key]) && "motion-safe:animate-pulse")} />
                )
              }
              title={title}
              tag={<StateBadges state={posting.state} now={now} shared={sharingTag(sharingOf(grouping, key))} />}
              sub={[posting.company, posting.place, posting.remote ? "Remote" : ""].filter(Boolean).join(" · ")}
              meta={[
                postedAgo(posting.postedAt, now),
                // Where it was listed: every portal that found it, else the board its portal found it on.
                posting.state.foundOn.length > 1
                  ? (() => {
                      const portals = [...new Set(posting.state.foundOn.map((entry) => entry.portal))];
                      return portals.length > 1 ? portalNames(portals) : `${portalNames(portals)} (${posting.state.foundOn.length} listings)`;
                    })()
                  : posting.via || portalNames([posting.source]),
                posting.salary,
                foundByAgent(posting.state),
                fit && !fit.breakdown ? fitBand(fit.score) : "",
                fit ? (fit.profileName ? `fits ${fit.profileName} best` : "") : scoring[key] ? "scoring…" : "not scored yet",
              ]
                .filter(Boolean)
                .join(" · ")}
            />
            {/* Adzuna's label is a link, so it lies over the row's corner (E14-2). */}
            {linksAttribution(posting.source) && (
              <span className="pointer-events-none absolute right-5 bottom-3">
                <SourceAttribution source={posting.source} url={posting.url} className="pointer-events-auto" />
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function StateBadges({ state, now, shared }: { state: PostingState; now: Date; shared: string }) {
  const badges = [
    shared,
    // In the Archive, nothing is new; one a search found again there is "Still listed" (E22-7).
    state.archived ? state.stillListedAt && `Still listed · ${postedAgo(state.stillListedAt, now)}` : state.new && "New",
    state.applicationId && "Applied",
    state.saved && "Saved",
    state.dismissed && "Dismissed",
    state.foundOn.length > 1 &&
      (() => {
        const sites = new Set(state.foundOn.map((entry) => entry.portal)).size;
        return sites > 1 ? `${sites} sites` : `${state.foundOn.length} listings`;
      })(),
    state.duplicateOf && "Duplicate",
  ].filter(Boolean) as string[];
  if (badges.length === 0) return null;
  return (
    <span className="flex shrink-0 gap-1">
      {badges.map((badge) => (
        <RowTag key={badge}>{badge}</RowTag>
      ))}
    </span>
  );
}

/** Says which listings get one resume with this one and why, with a way out for each and back. */
function SharedResumeNote({
  sharing: { group, optedOut },
  own,
  shownKeys,
  onShow,
  onUngroup,
  onRegroup,
  onLeaveGroup,
}: {
  sharing: Sharing;
  own: string;
  shownKeys: ReadonlySet<string>;
  onShow: (key: string) => void;
  onUngroup: (key: string) => void;
  onRegroup: () => void;
  onLeaveGroup: (applicationId: string, groupResumeId: string) => void;
}) {
  if (optedOut) {
    return (
      <p role="note" className="rounded-card bg-track px-4 py-3 text-meta text-muted">
        This listing gets a resume of its own.{" "}
        <button type="button" onClick={onRegroup} className="underline underline-offset-2 hover:text-ink">
          Group it with similar listings again
        </button>
      </p>
    );
  }
  if (!group) return null;
  // This one first, then the others, then what already uses the resume.
  const listings = [...group.members].sort((a, b) => Number(b.key === own) - Number(a.key === own));
  const rows: GroupRow[] = [
    ...listings.map((member) => {
      const label = [member.title || "Untitled posting", member.company].filter(Boolean).join(" · ");
      return {
        id: member.key,
        label,
        ...(member.key === own
          ? { note: "This one", remove: { text: "Give this one its own resume", name: `Give this one its own resume: ${label}` } }
          : { onShow: shownKeys.has(member.key) ? () => onShow(member.key) : undefined }),
        onRemove: () => onUngroup(member.key),
      };
    }),
    ...(group.applications ?? []).map((application) => ({
      id: application.id,
      label: application.label,
      note: "Already drafted",
      onRemove: () => onLeaveGroup(application.id, group.groupResume!.id),
    })),
  ];
  return (
    <div role="note" className="flex flex-col items-start gap-2 rounded-card bg-track px-4 py-3 text-meta">
      <p className="font-medium">
        {group.groupResume ? `Uses the resume of “${group.groupResume.name}”` : `One resume for ${group.members.length} similar listings`}
      </p>
      <GroupReasons reasons={group.why?.reasons ?? []} />
      <GroupMembers why={group.why} rows={rows} />
      <p className="text-muted">Preparing drafts writes one resume for them, without any company&apos;s name, and a cover letter for each.</p>
    </div>
  );
}

type Text = { status: "ready"; text: string } | { status: "loading" } | { status: "partial"; text: string };

/** The selected posting: its facts, what to do with it, and its whole text. */
function PostingDetail({
  ref,
  posting,
  now,
  onSave,
  onUnsave,
  onDismiss,
  onRestore,
  scoring,
  onScore,
  profiles,
  onSplit,
  onMoveBack,
  onRemove,
  lookingUp,
  lookupNote,
  onLookupLink,
  sharing,
  shownKeys,
  onShow,
  onUngroup,
  onRegroup,
  onLeaveGroup,
  children,
}: {
  sharing: Sharing;
  /** The postings in the list now: a member among them can be opened from here. */
  shownKeys: ReadonlySet<string>;
  onShow: (key: string) => void;
  /** Takes a listing out of automatic grouping; lets this one back in. */
  onUngroup: (key: string) => void;
  onRegroup: () => void;
  onLeaveGroup: (applicationId: string, groupResumeId: string) => void;
  ref: Ref<HTMLElement>;
  posting: ShownPosting;
  now: Date;
  onSave: () => void;
  onUnsave: () => void;
  onDismiss: () => void;
  onRestore: () => void;
  /** While it's being scored (#208): the step under way. */
  scoring: { step: string | null } | null;
  onScore: (profiles?: string) => void;
  profiles: { id: string; name: string }[];
  /** "Not the same job", for one found on more than one portal (E22-6). */
  onSplit: () => void;
  /** In the Archive (E22-7): Move back and Remove, in place of Save and Dismiss. */
  onMoveBack: () => void;
  onRemove: () => void;
  lookingUp: boolean;
  lookupNote: string | null;
  onLookupLink: () => void;
  /** More actions, before Save (E14-8). */
  children?: ReactNode;
}) {
  const headingId = useId();
  const sourcePage = postingPage(posting);
  // The posting as first shown; the component is keyed by it.
  const [initial] = useState(posting);
  const [text, setText] = useState<Text>(initial.complete ? { status: "ready", text: initial.description } : { status: "loading" });

  // A source that only sent the start: ask for the rest (E14-2, E14-3).
  useEffect(() => {
    if (initial.complete) return;
    let current = true;
    void loadFullText({ posting: withoutState(initial) }).then((result) => {
      if (!current) return;
      const full = result.ok ? result.data.text : null;
      setText(full ? { status: "ready", text: full } : { status: "partial", text: initial.description });
    });
    return () => {
      current = false;
    };
  }, [initial]);

  const { state } = posting;
  const ago = postedAgo(posting.postedAt, now);
  const link = bestLink(posting);
  const portals = portalNames([...new Set(state.foundOn.length > 0 ? state.foundOn.map((entry) => entry.portal) : [posting.source])]);
  const when = ago === "Today" || ago === "Yesterday" ? ago.toLowerCase() : ago;
  const kicker = [
    state.archived ? "In the Archive" : state.dismissed ? "Dismissed" : state.applicationId ? "Applied for" : state.saved ? "Saved" : state.new ? "New" : "",
    when ? `posted ${when}` : "",
    portals ? `on ${portals}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const otherPortals = [...new Set(state.foundOn.map((entry) => entry.portal))].filter((portal) => portal !== posting.source);
  const searchUrl = link ? null : postingSearchUrl({ title: posting.title, company: posting.company, place: posting.place });
  // Only what the portal gave (U2): nothing is read into the posting for these.
  const facts = [
    { label: "Posted", value: ago },
    { label: "Where", value: [posting.place, posting.remote ? "Remote" : posting.remote === false ? "On-site or hybrid" : ""].filter(Boolean).join(" · ") },
    { label: "Salary", value: posting.salary },
    { label: "Via", value: posting.via },
    { label: "Also on", value: otherPortals.length > 0 ? portalNames(otherPortals) : "" },
  ].filter((fact) => fact.value);
  const scoreButton = (
    <ScoreMenu profiles={profiles} disabled={Boolean(scoring)} onScore={onScore}>
      <Button variant="secondary" size="sm" aria-disabled={scoring ? true : undefined} onClick={scoring || profiles.length > 1 ? undefined : () => onScore()}>
        {scoring ? "Scoring…" : state.score ? "Score again" : "Score"}
      </Button>
    </ScoreMenu>
  );

  return (
    <section
      ref={ref}
      aria-labelledby={headingId}
      className={cn(listingPreview, "scroll-mt-[121px] max-lg:max-h-[75vh] max-lg:overflow-y-auto")}
    >
      <PreviewHeader
        id={headingId}
        kicker={kicker}
        title={posting.title || "Untitled posting"}
        sub={[posting.company, posting.place, posting.remote ? "Remote" : "", posting.salary].filter(Boolean).join(" · ")}
        actions={
          <>
            {children}
            {state.archived ? (
              <Button variant="secondary" size="sm" onClick={onMoveBack}>
                Move back
              </Button>
            ) : state.dismissed ? (
              <Button variant="secondary" size="sm" onClick={onRestore}>
                Bring back
              </Button>
            ) : (
              <Button variant="secondary" size="sm" aria-pressed={state.saved} onClick={state.saved ? onUnsave : onSave}>
                {state.saved ? (
                  <>
                    Saved <span aria-hidden="true">✓</span>
                  </>
                ) : (
                  "Save"
                )}
              </Button>
            )}
            {link ? (
              <a href={link} target="_blank" rel="noopener noreferrer" className={buttonClassName("secondary", "sm")}>
                Open posting<span aria-hidden>↗</span>
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : (
              <>
                <Button variant="secondary" size="sm" aria-disabled={lookingUp || undefined} onClick={() => !lookingUp && onLookupLink()}>
                  {lookingUp ? "Looking up link…" : "Look up posting link"}
                </Button>
                {searchUrl && (
                  <a href={searchUrl} target="_blank" rel="noopener noreferrer" className={buttonClassName("secondary", "sm")}>
                    Find posting<span aria-hidden>↗</span>
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                )}
              </>
            )}
            {/* A BA posting with a link of its own still links to its ad on arbeitsagentur.de (#223). */}
            {sourcePage && sourcePage !== link && (
              <a href={sourcePage} target="_blank" rel="noopener noreferrer" className={buttonClassName("secondary", "sm")}>
                On arbeitsagentur.de<span aria-hidden>↗</span>
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            )}
            {state.score && scoreButton}
          </>
        }
        quiet={
          state.archived ? (
            <Button variant="text" size="sm" onClick={onRemove}>
              Remove
            </Button>
          ) : (
            !state.dismissed && (
              <Button variant="text" size="sm" onClick={onDismiss}>
                Dismiss
              </Button>
            )
          )
        }
      />

      {!link && lookupNote && (
        <p role="note" className="rounded-card bg-track px-4 py-3 text-meta">
          {lookupNote}
        </p>
      )}

      {state.applicationId && (
        <p role="note" className="rounded-card bg-track px-4 py-3 text-meta">
          You&apos;ve applied for this.{" "}
          <Link href={`/applications/${state.applicationId}`} className="underline underline-offset-2">
            Open the application
          </Link>
        </p>
      )}
      {state.foundOn.length > 1 && (() => {
        const portalTotals = new Map<string, number>();
        for (const entry of state.foundOn) portalTotals.set(entry.portal, (portalTotals.get(entry.portal) ?? 0) + 1);
        const portalSeen = new Map<string, number>();
        return (
          <p className="rounded-card bg-track px-4 py-3 text-meta text-muted">
            Found on{" "}
            {state.foundOn.map((entry, index) => {
              const seenCount = (portalSeen.get(entry.portal) ?? 0) + 1;
              portalSeen.set(entry.portal, seenCount);
              const name = sourceInfo(entry.portal).name;
              const label = (portalTotals.get(entry.portal) ?? 1) > 1 ? `${name} (${seenCount})` : name;
              return (
                <span key={`${entry.portal}-${entry.url}-${index}`}>
                  {index > 0 && (index === state.foundOn.length - 1 ? " and " : ", ")}
                  {entry.url ? (
                    <a href={entry.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-ink">
                      {label}
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  ) : (
                    label
                  )}
                </span>
              );
            })}
            , as the same job.{" "}
            <button type="button" onClick={onSplit} className="underline underline-offset-2 hover:text-ink">
              Not the same job
            </button>
          </p>
        );
      })()}
      {state.duplicateOf && (
        <p role="note" className="rounded-card bg-track px-4 py-3 text-meta text-muted">
          Duplicate of “{state.duplicateOf.title || "Untitled posting"}” on {sourceInfo(state.duplicateOf.portal).name}.{" "}
          <button type="button" onClick={onSplit} className="underline underline-offset-2 hover:text-ink">
            Not the same job
          </button>
        </p>
      )}

      {!state.applicationId && !state.dismissed && !state.archived && (
        <SharedResumeNote
          sharing={sharing}
          own={postingKey(posting)}
          shownKeys={shownKeys}
          onShow={onShow}
          onUngroup={onUngroup}
          onRegroup={onRegroup}
          onLeaveGroup={onLeaveGroup}
        />
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <PreviewCard label="How it fits">
          {scoring && state.scores.length > 0 ? (
            <p role="status" className="text-meta text-muted">
              {scoring.step ?? "Starting…"}
            </p>
          ) : state.scores.length > 0 ? (
            // Every profile's (E25-5), each under its name when there are several.
            state.scores.map((fit) => (
              <section key={fit.profileId} aria-label={fit.profileName ? `Score for “${fit.profileName}”` : undefined}>
                <FitDetails fit={fit} older={fit.older} note={fit.profileName ? `For ${fit.profileName}` : undefined} />
              </section>
            ))
          ) : (
            <div className="flex flex-col items-start gap-3">
              {scoring ? (
                <p role="status" className="text-meta text-muted">
                  {scoring.step ?? "Starting…"}
                </p>
              ) : (
                <p className="text-sm text-muted">Not scored yet. Scoring checks each requirement against your profile.</p>
              )}
              {scoreButton}
            </div>
          )}
        </PreviewCard>
        {facts.length > 0 && (
          <PreviewCard label="Facts">
            <PreviewFacts facts={facts} />
          </PreviewCard>
        )}
      </div>

      <div role="region" aria-label="Posting text" className="border-t border-line pt-5">
        {text.status === "loading" ? (
          <p role="status" className="text-sm text-muted">
            Getting the whole posting…
          </p>
        ) : (
          <>
            {text.status === "partial" && (
              <p className="mb-3 rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
                This is only the start of the posting. When you start an application, you can paste the rest from the posting&apos;s page.
              </p>
            )}
            <PreviewBody>{text.text || "The source didn't send a description."}</PreviewBody>
          </>
        )}
      </div>
      {/* As each portal's terms ask (E14-2, E14-3), for each that found it (E22-6). */}
      {[{ portal: posting.source, url: posting.url }, ...state.foundOn.filter((entry) => entry.portal !== posting.source)]
        .filter((entry, index, all) => all.findIndex((first) => first.portal === entry.portal) === index)
        .map((entry) => (
          <SourceAttribution key={entry.portal} source={entry.portal} url={entry.url || posting.url} className="self-start" />
        ))}
    </section>
  );
}
