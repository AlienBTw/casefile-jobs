"use client";

import { History, Lock, Pencil, Plus, ShieldCheck, Sparkles, Trash2, Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { setAtsMode } from "@/app/(app)/actions";
import { AtsReadinessPanel } from "@/components/ats-readiness-panel";
import { plainUnit, type UnitRenderer } from "@/components/documents/document-page";
import { DocumentPreview } from "@/components/documents/document-preview";
import { DownloadPdfButton } from "@/components/documents/download-pdf-button";
import { TailoredResume } from "@/components/documents/tailored-documents";
import { GroupMembers, GroupReasons, MemberWhyLines, removeWithUndo } from "@/components/group-why";
import { PageHeader } from "@/components/page-header";
import { toast, toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Toggle } from "@/components/ui/toggle";
import { type ApplicationStatus, type PaperSize, VersionCause } from "@/generated/prisma/enums";
import { useJob } from "@/hooks/use-job";
import type { Trimmed, Unit } from "@/lib/application-data";
import type { GroupWhy, SuggestedOfferMatch } from "@/lib/posting-groups";
import type { ProfileData } from "@/lib/profile";
import type { SectionLayout } from "@/lib/resume-sections";
import { evaluateAtsReadiness, findingsForUnit, type AtsTarget } from "@/lib/ats-readiness";
import { statusInfo } from "@/lib/status";
import { effectiveResumeLayout, FIT_LEVELS, hasSidebar, type ThemeData } from "@/lib/themes";

import { ThemeMenu } from "../../applications/[id]/theme-menu";
import { TrimmedNotice } from "../../applications/[id]/trimmed-notice";
import { UnitFrame } from "../../applications/[id]/unit-frame";
import {
  addMemberToGroup,
  deleteGroup,
  leaveOutGroupUnit,
  putBackGroupTrimmed,
  putBackInGroup,
  removeMemberFromGroup,
  renameGroup,
  restoreGroupVersion,
  saveGroupUnit,
  setGroupFitToPage,
  setGroupFollowThemeLayout,
  setGroupShowPhoto,
  setGroupTheme,
  startTailoringGroup,
} from "../actions";

type MemberRow = {
  id: string;
  role: string;
  company: string;
  location: string;
  status: ApplicationStatus;
  sentAt?: string | null;
};

type VersionEntry = {
  id: string;
  cause: VersionCause;
  detail: string;
  createdAt: string;
};

const CAUSE_LABELS: Record<VersionCause, string> = {
  WRITTEN: "Created",
  TRIMMED: "Trimmed",
  REGENERATED: "Tailored",
  REFINED: "Refined",
  UNDONE: "Undone",
  BEFORE_RESTORE: "Before restore",
  RESTORED: "Restored",
};

export function GroupDetail({
  group,
  liveMembers,
  frozenMembers,
  waitingCount = 0,
  why,
  waiting = [],
  suggestions,
  availableDrafts,
  profile,
  paper,
  atsMode: initialAtsMode = false,
  atsTarget = null,
  includeReferences,
  sections,
  themes,
  versions,
  aiReady,
  tailoringJobId: initialTailoringJobId,
  initialTab = "members",
}: {
  group: {
    id: string;
    name: string;
    profileName: string;
    units: Unit[];
    trimmed: Trimmed | null;
    theme: ThemeData;
    baseThemeId: string;
    language: string;
    followThemeLayout: boolean;
    showPhoto: boolean | null;
    fitToPage: boolean;
  };
  liveMembers: MemberRow[];
  frozenMembers: MemberRow[];
  /** Agent drafts waiting for review that use this resume too; not listed as members until approved. */
  waitingCount?: number;
  /** Why the members share the resume, and what each asks for. */
  why?: GroupWhy;
  waiting?: { id: string; label: string }[];
  suggestions: SuggestedOfferMatch[];
  availableDrafts: { id: string; label: string }[];
  profile: ProfileData;
  paper: PaperSize;
  atsMode?: boolean;
  atsTarget?: AtsTarget | null;
  includeReferences?: boolean;
  sections: SectionLayout;
  themes: ThemeData[];
  versions: VersionEntry[];
  aiReady: boolean;
  tailoringJobId: string | null;
  initialTab?: "members" | "resume";
}) {
  const router = useRouter();
  const [tab, setTab] = useState<"members" | "resume">(initialTab);
  const [renaming, setRenaming] = useState(false);
  const [groupName, setGroupName] = useState(group.name);
  const [deleting, setDeleting] = useState(false);
  const deleteTriggerRef = useRef<HTMLButtonElement>(null);

  const [selectedDraftId, setSelectedDraftId] = useState(availableDrafts[0]?.id ?? "");
  const [addingDraft, setAddingDraft] = useState(false);

  const [units, setUnits] = useState<Unit[]>(group.units);
  const [trimmed, setTrimmed] = useState<Trimmed | null>(group.trimmed);
  const [theme, setTheme] = useState<ThemeData>(group.theme);
  const [followLayout, setFollowLayout] = useState(group.followThemeLayout);
  const [showPhoto, setShowPhoto] = useState(group.showPhoto);
  const [fitToPage, setFitToPage] = useState(group.fitToPage);
  const [atsMode, setAtsModeState] = useState(initialAtsMode);
  const [atsModeBusy, setAtsModeBusy] = useState(false);
  const [atsOpen, setAtsOpen] = useState(false);
  const [fit, setFit] = useState(0);
  const [editingUnitId, setEditingUnitId] = useState<string | null>(null);
  const [savingUnitId, setSavingUnitId] = useState<string | null>(null);

  const [tailorJobId, setTailorJobId] = useState<string | null>(initialTailoringJobId);
  const tailorJob = useJob(tailorJobId, 0, (job) => {
    if (job.status === "DONE") {
      setTailorJobId(null);
      toast("Tailored shared resume for the group.");
      router.refresh();
    } else if (job.status === "FAILED") {
      setTailorJobId(null);
      toast(job.error ?? "Couldn't tailor the group resume.");
    }
  });
  const tailoring = Boolean(tailorJobId) && (!tailorJob || tailorJob.status === "QUEUED" || tailorJob.status === "RUNNING");

  const [lastSyncedUnits, setLastSyncedUnits] = useState(group.units);
  if (group.units !== lastSyncedUnits) {
    setLastSyncedUnits(group.units);
    setUnits(group.units);
    setTrimmed(group.trimmed);
    setFit(0);
  }

  const onPages = (counted: number) => {
    if (fitToPage && counted > 1 && fit < FIT_LEVELS) setFit(fit + 1);
  };

  const handleRename = async () => {
    if (!groupName.trim()) return;
    const res = toastResult(await renameGroup({ id: group.id, name: groupName.trim() }));
    if (!res.ok) return;
    setRenaming(false);
    toast("Group renamed.");
    router.refresh();
  };

  const handleDelete = async () => {
    setDeleting(false);
    const res = toastResult(await deleteGroup({ id: group.id }));
    if (!res.ok) return;
    toast(`Deleted “${group.name}”. ${res.data.detachedDrafts} draft copy${res.data.detachedDrafts === 1 ? "" : " copies"} preserved.`);
    router.push("/groups");
  };

  const handleTailor = async () => {
    if (tailoring) return;
    const res = toastResult(await startTailoringGroup({ id: group.id }));
    if (res.ok) setTailorJobId(res.data);
  };

  const handleAddDraft = async (applicationId: string) => {
    if (!applicationId || addingDraft) return;
    setAddingDraft(true);
    const res = toastResult(await addMemberToGroup({ groupResumeId: group.id, applicationId }));
    setAddingDraft(false);
    if (!res.ok) return;
    toast("Added application to group.");
    router.refresh();
  };

  const handleRemoveMember = (id: string, name: string) =>
    removeWithUndo({
      remove: () => removeMemberFromGroup({ applicationId: id }),
      undo: () => putBackInGroup({ groupResumeId: group.id, applicationId: id }),
      message: `Removed ${name} — it kept its own editable copy.`,
      changed: () => router.refresh(),
    });

  const saveUnitText = async (unit: Unit, text: string) => {
    setSavingUnitId(unit.id);
    const res = toastResult(await saveGroupUnit({ id: group.id, unitId: unit.id, text, expected: unit.text }));
    setSavingUnitId(null);
    if (!res.ok) return;
    setUnits((cur) => cur.map((u) => (u.id === unit.id ? { ...u, text: res.data.text, unverified: undefined } : u)));
    setEditingUnitId(null);
    toast(`Saved ${unit.label}. Updates apply to ${liveMembers.length} live draft${liveMembers.length === 1 ? "" : "s"}.`);
    router.refresh();
  };

  const leaveOut = async (unit: Unit) => {
    const res = toastResult(await leaveOutGroupUnit({ id: group.id, unitId: unit.id }));
    if (!res.ok) return;
    toast(`Left out: ${unit.label}.`, {
      action: {
        label: "Undo",
        onClick: () => {
          void putBackGroupTrimmed({ id: group.id, index: res.data.index }).then(() => router.refresh());
        },
      },
    });
    router.refresh();
  };

  const putBack = async (index: number) => {
    const res = toastResult(await putBackGroupTrimmed({ id: group.id, index }));
    if (!res.ok) return;
    toast("Put back.");
    router.refresh();
  };

  const changeTheme = async (themeId: string) => {
    const next = themes.find((t) => t.id === themeId);
    if (next) setTheme(next);
    const res = toastResult(await setGroupTheme({ id: group.id, themeId }));
    if (res.ok) router.refresh();
  };

  const toggleFitToPage = async (next: boolean) => {
    setFitToPage(next);
    setFit(0);
    const res = toastResult(await setGroupFitToPage({ id: group.id, fit: next }));
    if (!res.ok) setFitToPage(!next);
    else router.refresh();
  };

  const toggleAtsMode = async (next: boolean) => {
    const before = atsMode;
    setAtsModeState(next);
    setFit(0);
    setAtsModeBusy(true);
    try {
      const res = toastResult(await setAtsMode({ enabled: next }));
      if (!res.ok) setAtsModeState(before);
    } finally {
      setAtsModeBusy(false);
    }
  };

  const showReferences = includeReferences ?? sections.withReferences === true;

  const atsReport = evaluateAtsReadiness({
    profile,
    units,
    theme,
    effectiveLayout: effectiveResumeLayout(theme.layout, { atsMode, followThemeLayout: followLayout }),
    sections,
    language: group.language,
    includeReferences: showReferences,
    target: atsTarget,
  });
  const atsActionCount = atsReport.errorCount + atsReport.warningCount;

  const liveUnitAts = (unitId: string) => (draftText: string) => {
    const nextUnits = units.map((entry) => (entry.id === unitId ? { ...entry, text: draftText } : entry));
    const nextReport = evaluateAtsReadiness({
      profile,
      units: nextUnits,
      theme,
      effectiveLayout: effectiveResumeLayout(theme.layout, { atsMode, followThemeLayout: followLayout }),
      sections,
      language: group.language,
      includeReferences: showReferences,
      target: atsTarget,
    });
    return findingsForUnit(nextReport, unitId);
  };

  const renderUnit: UnitRenderer = ({ id, className, head, children }) => {
    const unit = units.find((entry) => entry.id === id);
    if (!unit) return plainUnit({ id, className, head, children });
    return (
      <UnitFrame
        id={id}
        className={className}
        head={head}
        unit={unit}
        editing={editingUnitId === id}
        saving={savingUnitId === id}
        busy={false}
        flashing={false}
        highlight={null}
        landing={null}
        atsFindings={findingsForUnit(atsReport, id)}
        liveAtsFindings={liveUnitAts(id)}
        onEdit={() => setEditingUnitId(id)}
        onCancel={() => setEditingUnitId(null)}
        onSave={(text) => saveUnitText(unit, text)}
        onLeaveOut={() => void leaveOut(unit)}
      >
        {children}
      </UnitFrame>
    );
  };

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader
        breadcrumb={[{ label: "Resume groups", href: "/groups" }]}
        title={
          renaming ? (
            <span className="inline-flex items-center gap-2">
              <Input
                label={<span className="sr-only">Group name</span>}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleRename();
                  }
                  if (e.key === "Escape") setRenaming(false);
                }}
              />
              <Button size="sm" onClick={() => void handleRename()}>
                Save
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setRenaming(false)}>
                Cancel
              </Button>
            </span>
          ) : (
            <span className="inline-flex items-center gap-2">
              <span>{group.name}</span>
              <button
                type="button"
                aria-label="Rename group"
                onClick={() => {
                  setGroupName(group.name);
                  setRenaming(true);
                }}
                className="grid size-7 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink"
              >
                <Pencil size={14} aria-hidden="true" />
              </button>
            </span>
          )
        }
        description={
          <span>
            {liveMembers.length} live {liveMembers.length === 1 ? "draft" : "drafts"} · {frozenMembers.length} frozen{" "}
            {frozenMembers.length === 1 ? "snapshot" : "snapshots"}
            {group.profileName ? ` · ${group.profileName}` : ""}
            {waitingCount > 0 && ` · also used by ${waitingCount} agent ${waitingCount === 1 ? "draft" : "drafts"} waiting for your review`}
          </span>
        }
        actions={
          <>
            <Button
              variant="primary"
              aria-disabled={!aiReady || tailoring || undefined}
              onClick={() =>
                aiReady
                  ? void handleTailor()
                  : toast("Choose an AI provider in Settings → AI provider to tailor with AI.")
              }
            >
              <Sparkles size={15} aria-hidden="true" />
              {tailoring ? tailorJob?.step || "Tailoring…" : "Tailor with AI (1 call)"}
            </Button>
            <Button
              ref={deleteTriggerRef}
              variant="secondary"
              onClick={() => setDeleting(true)}
            >
              <Trash2 size={14} aria-hidden="true" />
              Delete group
            </Button>
          </>
        }
      />

      <Tabs value={tab} onValueChange={(v) => setTab(v as "members" | "resume")} className="flex flex-1 flex-col">
        <div className="px-10 pb-5">
          <TabsList>
            <TabsTrigger value="members">
              <Users size={14} aria-hidden="true" />
              Members & suggestions ({liveMembers.length + frozenMembers.length})
            </TabsTrigger>
            <TabsTrigger value="resume">Shared resume</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="members" className="mx-10 mb-16 flex max-w-[1040px] flex-col gap-6">
          <Card className="flex flex-col gap-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="font-serif text-section">Live members (unsent)</h2>
                <p className="text-meta text-muted">Edits to the shared resume apply immediately to all live draft members.</p>
              </div>
              {availableDrafts.length > 0 && (
                <div className="flex items-end gap-2">
                  <Select
                    label={<span className="sr-only">Add draft application</span>}
                    value={selectedDraftId}
                    onChange={(e) => setSelectedDraftId(e.target.value)}
                  >
                    {availableDrafts.map((draft) => (
                      <option key={draft.id} value={draft.id}>
                        {draft.label}
                      </option>
                    ))}
                  </Select>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!selectedDraftId || addingDraft}
                    onClick={() => void handleAddDraft(selectedDraftId)}
                  >
                    <Plus size={14} aria-hidden="true" />
                    Add draft
                  </Button>
                </div>
              )}
            </div>

            {why && why.reasons.length > 0 && (
              <div className="rounded-card bg-track px-4 py-3 text-meta">
                <GroupReasons reasons={why.reasons} />
              </div>
            )}

            {waiting.length > 0 && (
              <div className="flex flex-col gap-2 text-meta">
                <h3 className="font-medium text-ink">Agent drafts waiting for your review</h3>
                <GroupMembers
                  why={why}
                  label="Drafts waiting for review"
                  rows={waiting.map((draft) => ({ id: draft.id, label: draft.label, onRemove: () => void handleRemoveMember(draft.id, draft.label) }))}
                />
              </div>
            )}

            {liveMembers.length === 0 ? (
              <p className="text-sm text-muted">
                No unsent draft applications in this group yet. Add a draft above or start an application from a suggested offer below.
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {liveMembers.map((member) => (
                  <li key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Link href={`/applications/${member.id}`} className="font-medium text-ink hover:underline">
                          {member.role}
                        </Link>
                        <span className="rounded-full bg-selected px-2 py-0.5 text-xs font-medium text-primary-text">
                          Live
                        </span>
                      </div>
                      <p className="text-meta text-muted">
                        {member.company}
                        {member.location ? ` · ${member.location}` : ""} · {statusInfo(member.status).label}
                      </p>
                      {why?.members
                        .filter((entry) => entry.id === member.id)
                        .map((entry) => (
                          <p key={entry.id} className="text-meta">
                            <MemberWhyLines member={entry} against={why.against} />
                          </p>
                        ))}
                    </div>
                    <div className="flex items-center gap-2">
                      <Link href={`/applications/${member.id}`} className={buttonClassName("secondary", "sm")}>
                        Open
                      </Link>
                      <Button
                        size="sm"
                        variant="text"
                        aria-label={`Remove from group: ${member.role} · ${member.company}`}
                        onClick={() => void handleRemoveMember(member.id, `${member.company} (${member.role})`)}
                      >
                        Remove from group
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <Lock size={16} aria-hidden="true" className="text-muted" />
              <h2 className="font-serif text-section">Submitted snapshots (frozen)</h2>
            </div>
            <p className="text-meta text-muted">
              Once an application is marked Sent (or later), its resume is frozen as a snapshot. Later edits to this group resume never alter what was sent.
            </p>
            {frozenMembers.length === 0 ? (
              <p className="text-sm text-muted">No submitted applications from this group yet.</p>
            ) : (
              <ul className="divide-y divide-line">
                {frozenMembers.map((member) => (
                  <li key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Link href={`/applications/${member.id}`} className="font-medium text-ink hover:underline">
                          {member.role}
                        </Link>
                        <span className="rounded-full border border-line-field bg-input px-2 py-0.5 text-xs text-muted">
                          Frozen snapshot
                        </span>
                      </div>
                      <p className="text-meta text-muted">
                        {member.company}
                        {member.location ? ` · ${member.location}` : ""} · {statusInfo(member.status).label}
                        {member.sentAt ? ` · Sent ${member.sentAt.slice(0, 10)}` : ""}
                      </p>
                    </div>
                    <Link href={`/applications/${member.id}`} className={buttonClassName("secondary", "sm")}>
                      View snapshot
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-serif text-section">Suggested similar offers across companies</h2>
              <span className="text-meta text-muted">Explicit action required</span>
            </div>
            {suggestions.length === 0 ? (
              <p className="text-sm text-muted">No additional matching offers found right now.</p>
            ) : (
              <ul className="divide-y divide-line">
                {suggestions.map(({ offer, reason }) => (
                  <li key={`${offer.kind}-${offer.id}`} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <p className="font-medium text-ink">
                        {offer.title} <span className="text-muted">at {offer.company || "Company"}</span>
                      </p>
                      <p className="text-meta text-muted">
                        {offer.place ? `${offer.place} · ` : ""}
                        {reason}
                      </p>
                    </div>
                    {offer.kind === "application" ? (
                      <Button size="sm" variant="secondary" onClick={() => void handleAddDraft(offer.id)}>
                        <Plus size={14} aria-hidden="true" />
                        Add to group
                      </Button>
                    ) : (
                      <Link
                        href={`/new?posting=${encodeURIComponent(offer.id)}&group=${encodeURIComponent(group.id)}`}
                        className={buttonClassName("secondary", "sm")}
                      >
                        Start with group resume
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="resume" className="flex flex-1 flex-col">
          <div className="mx-10 mb-4 rounded-card border border-line-card bg-card px-4 py-3 text-meta text-muted">
            <strong className="font-medium text-ink">Live shared resume:</strong> edits here immediately apply to{" "}
            {liveMembers.length} live draft{liveMembers.length === 1 ? "" : "s"}.{" "}
            {frozenMembers.length > 0 &&
              `${frozenMembers.length} submitted application${frozenMembers.length === 1 ? " keeps its" : "s keep their"} frozen snapshot unchanged.`}
          </div>

          <DocumentPreview
            maxWidth={820}
            onPages={onPages}
            meta={
              <span className="flex items-center gap-3">
                <Toggle
                  label="Fit to one page"
                  checked={fitToPage}
                  onCheckedChange={(checked) => void toggleFitToPage(checked)}
                />
                <DownloadPdfButton variant="secondary" size="sm" href={`/api/pdf?doc=group&group=${encodeURIComponent(group.id)}`}>
                  Download PDF
                </DownloadPdfButton>
              </span>
            }
            notice={
              atsOpen || trimmed?.length ? (
                <div className="flex flex-col gap-2">
                  {atsOpen && (
                    <AtsReadinessPanel
                      report={atsReport}
                      atsMode={atsMode}
                      onAtsModeChange={(next) => void toggleAtsMode(next)}
                      atsModeBusy={atsModeBusy}
                      compact
                    />
                  )}
                  {trimmed?.length ? <TrimmedNotice items={trimmed} onPutBack={(idx) => void putBack(idx)} /> : null}
                </div>
              ) : undefined
            }
            label={
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="text-[13.5px] font-medium text-ink">Shared resume</span>
                <ThemeMenu
                  themes={themes}
                  baseThemeId={group.baseThemeId}
                  current={theme}
                  onChange={(id) => void changeTheme(id)}
                  options={[
                    ...(hasSidebar(theme.layout)
                      ? [
                          {
                            label: "Sidebar layout",
                            checked: followLayout,
                            onChange: (checked: boolean) => {
                              setFollowLayout(checked);
                              void setGroupFollowThemeLayout({ id: group.id, follow: checked });
                            },
                          },
                        ]
                      : []),
                    ...(profile.photo
                      ? [
                          {
                            label: "Photo",
                            checked: showPhoto ?? profile.photo?.onResumes ?? false,
                            onChange: (checked: boolean) => {
                              setShowPhoto(checked);
                              void setGroupShowPhoto({ id: group.id, show: checked });
                            },
                          },
                        ]
                      : []),
                  ]}
                />
                {versions.length > 0 && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="text" size="sm">
                        <History size={13} aria-hidden="true" />
                        History · v{versions.length}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="max-h-72 overflow-y-auto">
                      <DropdownMenuLabel>Restore an earlier version</DropdownMenuLabel>
                      {versions.map((ver, idx) => (
                        <DropdownMenuItem
                          key={ver.id}
                          disabled={idx === 0}
                          onSelect={() => {
                            void restoreGroupVersion({ id: group.id, versionId: ver.id }).then((res) => {
                              if (res.ok) {
                                toast("Restored earlier group resume version.");
                                router.refresh();
                              } else {
                                toast(res.error);
                              }
                            });
                          }}
                        >
                          {CAUSE_LABELS[ver.cause]} · {ver.createdAt.slice(0, 10)}
                          {ver.detail ? ` — ${ver.detail}` : ""}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                <Button variant="text" size="sm" aria-expanded={atsOpen} onClick={() => setAtsOpen((open) => !open)}>
                  <ShieldCheck size={13} aria-hidden="true" />
                  {atsActionCount > 0 ? `ATS · ${atsActionCount} check${atsActionCount === 1 ? "" : "s"}` : "ATS · Ready"}
                </Button>
              </span>
            }
          >
            <TailoredResume
              resume={{ units, theme, ...(trimmed?.length ? { trimmed } : {}) }}
              profile={profile}
              paper={paper}
              followThemeLayout={followLayout}
              atsMode={atsMode}
              showPhoto={showPhoto}
              language={group.language}
              includeReferences={showReferences}
              sections={sections}
              fit={fit}
              renderUnit={renderUnit}
            />
          </DocumentPreview>
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete “${group.name}”?`}
        description="Unsent member applications will receive their own editable copy of this resume. Submitted applications keep their frozen snapshot. No resume content will be lost."
        confirmLabel="Delete group"
        onConfirm={() => void handleDelete()}
        returnFocusTo={deleteTriggerRef}
      />
    </div>
  );
}
