"use client";

import { Layers, Plus, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { GroupMembers, GroupReasons, MemberWhyLines, removeWithUndo } from "@/components/group-why";
import { PageHeader } from "@/components/page-header";
import { toast, toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import type { GroupResumeSummary, SharedGroup } from "@/lib/group-resumes";
import { explainGroup, type OfferGroupSuggestion } from "@/lib/posting-groups";

import { createGroup, deleteGroup, putBackInGroup, removeMemberFromGroup, renameGroup, setSuggestionMember } from "./actions";

export type GroupsScreenProps = {
  groups: GroupResumeSummary[];
  /** By group id: who shares its resume now, and why. */
  shared?: Record<string, SharedGroup>;
  suggestions: OfferGroupSuggestion[];
  profiles: { id: string; name: string }[];
  defaultProfileId: string;
  seedApplications: { id: string; label: string; profileId: string | null }[];
};

export function GroupsScreen({ groups, shared = {}, suggestions, profiles, defaultProfileId, seedApplications }: GroupsScreenProps) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [profileId, setProfileId] = useState(defaultProfileId);
  const [seedId, setSeedId] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleting, setDeleting] = useState<GroupResumeSummary | null>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [creatingSuggestionKey, setCreatingSuggestionKey] = useState<string | null>(null);

  const severalProfiles = profiles.length > 1;
  const matchingSeeds = seedApplications.filter((app) => !app.profileId || app.profileId === profileId);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || submitting) return;
    setSubmitting(true);
    const res = toastResult(
      await createGroup({
        name: name.trim(),
        profileId,
        ...(seedId ? { fromApplicationId: seedId } : {}),
      }),
    );
    setSubmitting(false);
    if (!res.ok) return;
    setName("");
    setSeedId("");
    setCreating(false);
    toast(`Created resume group “${name.trim()}”.`);
    router.push(`/groups/${res.data.id}`);
  };

  const handleRename = async (id: string) => {
    if (!renameValue.trim()) return;
    const res = toastResult(await renameGroup({ id, name: renameValue.trim() }));
    if (!res.ok) return;
    setRenamingId(null);
    toast("Group renamed.");
    router.refresh();
  };

  const handleDelete = async () => {
    if (!deleting) return;
    const target = deleting;
    setDeleting(null);
    const res = toastResult(await deleteGroup({ id: target.id }));
    if (!res.ok) return;
    toast(`Deleted “${target.name}”. ${res.data.detachedDrafts} draft resume${res.data.detachedDrafts === 1 ? "" : "s"} kept as editable copies.`);
    router.refresh();
  };

  const handleCreateFromSuggestion = async (suggestion: OfferGroupSuggestion) => {
    if (creatingSuggestionKey) return;
    setCreatingSuggestionKey(suggestion.key);
    const appIds = suggestion.members.filter((m) => m.kind === "application").map((m) => m.id);
    const res = toastResult(
      await createGroup({
        name: suggestion.suggestedName,
        profileId: suggestion.profileId ?? defaultProfileId,
        ...(appIds.length > 0 ? { fromApplicationId: appIds[0], memberApplicationIds: appIds } : {}),
      }),
    );
    setCreatingSuggestionKey(null);
    if (!res.ok) return;
    toast(`Created group “${suggestion.suggestedName}”.`);
    router.push(`/groups/${res.data.id}`);
  };

  const removeFromGroup = (groupResumeId: string, member: { id: string; label: string }) =>
    void removeWithUndo({
      remove: () => removeMemberFromGroup({ applicationId: member.id }),
      undo: () => putBackInGroup({ groupResumeId, applicationId: member.id }),
      message: `Removed ${member.label} — it kept its own editable copy.`,
      changed: () => router.refresh(),
    });

  const removeFromSuggestion = (member: OfferGroupSuggestion["members"][number]) => {
    const offer = { kind: member.kind, id: member.id };
    void removeWithUndo({
      remove: () => setSuggestionMember({ ...offer, out: true }),
      undo: () => setSuggestionMember({ ...offer, out: false }),
      message: `Removed ${[member.title, member.company].filter(Boolean).join(" · ")}. It gets a resume of its own from now on.`,
      changed: () => router.refresh(),
    });
  };

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader
        title="Resume groups"
        description="Group comparable roles across different companies so they share one tailored resume, while each application keeps its own cover letter and notes."
        actions={
          <Button onClick={() => setCreating((v) => !v)} aria-expanded={creating}>
            <Plus size={15} aria-hidden="true" />
            New group
          </Button>
        }
      />

      <div className="mx-10 mb-16 flex max-w-[1040px] flex-col gap-8">
        {creating && (
          <Card>
            <form onSubmit={(e) => void handleCreate(e)} className="flex flex-col gap-4">
              <h2 className="font-serif text-section">Create a resume group</h2>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Input
                  label="Group name"
                  placeholder="e.g. Junior AI Engineer"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
                {severalProfiles && (
                  <Select
                    label="Profile"
                    value={profileId}
                    onChange={(e) => {
                      setProfileId(e.target.value);
                      setSeedId("");
                    }}
                  >
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
              {matchingSeeds.length > 0 && (
                <Select
                  label="Start from an existing resume (optional)"
                  value={seedId}
                  onChange={(e) => setSeedId(e.target.value)}
                >
                  <option value="">Start from your base profile</option>
                  {matchingSeeds.map((app) => (
                    <option key={app.id} value={app.id}>
                      {app.label}
                    </option>
                  ))}
                </Select>
              )}
              <div className="flex items-center gap-2">
                <Button type="submit" disabled={submitting || !name.trim()}>
                  {submitting ? "Creating…" : "Create group"}
                </Button>
                <Button type="button" variant="secondary" onClick={() => setCreating(false)}>
                  Cancel
                </Button>
              </div>
            </form>
          </Card>
        )}

        <section aria-labelledby="groups-list-heading" className="flex flex-col gap-4">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="groups-list-heading" className="font-serif text-section">
              Your groups
            </h2>
            <span className="text-meta text-muted">
              {groups.length} {groups.length === 1 ? "group" : "groups"}
            </span>
          </div>

          {groups.length === 0 ? (
            <Card className="flex flex-col items-start gap-3">
              <div className="flex items-center gap-2 text-ink">
                <Layers size={18} aria-hidden="true" className="text-muted" />
                <p className="font-medium">No resume groups yet</p>
              </div>
              <p className="max-w-[540px] text-sm text-muted">
                New drafts from similar listings are grouped automatically. You can also create a group yourself. Edits to the shared resume apply to all unsent members; sent applications keep a frozen snapshot.
              </p>
              <Button variant="secondary" onClick={() => setCreating(true)}>
                <Plus size={14} aria-hidden="true" />
                Create your first group
              </Button>
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {groups.map((group) => {
                const isRenaming = renamingId === group.id;
                return (
                  <Card key={group.id} className="flex flex-col justify-between gap-4">
                    <div className="flex flex-col gap-2">
                      <div className="flex items-start justify-between gap-2">
                        {isRenaming ? (
                          <div className="flex flex-1 items-center gap-2">
                            <Input
                              label={<span className="sr-only">Group name</span>}
                              value={renameValue}
                              onChange={(e) => setRenameValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  void handleRename(group.id);
                                }
                                if (e.key === "Escape") setRenamingId(null);
                              }}
                            />
                            <Button size="sm" onClick={() => void handleRename(group.id)}>
                              Save
                            </Button>
                            <Button size="sm" variant="secondary" onClick={() => setRenamingId(null)}>
                              Cancel
                            </Button>
                          </div>
                        ) : (
                          <Link href={`/groups/${group.id}`} className="font-serif text-[20px] leading-snug text-ink hover:underline">
                            {group.name}
                          </Link>
                        )}
                        {severalProfiles && group.profileName && (
                          <span className="shrink-0 rounded-full border border-line-field bg-input px-2.5 py-0.5 text-xs text-muted">
                            {group.profileName}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-meta text-muted">
                        <span>
                          {group.liveCount} live {group.liveCount === 1 ? "draft" : "drafts"}
                        </span>
                        {Boolean(group.waitingCount) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{group.waitingCount} waiting for your review</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>
                          {group.frozenCount} frozen {group.frozenCount === 1 ? "snapshot" : "snapshots"}
                        </span>
                        {group.fitToPage && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Fit to one page</span>
                          </>
                        )}
                      </div>

                      {group.companies.length > 0 && (
                        <p className="text-meta text-ink">
                          Companies: {group.companies.slice(0, 5).join(", ")}
                          {group.companies.length > 5 ? ` +${group.companies.length - 5} more` : ""}
                        </p>
                      )}
                      {shared[group.id] && shared[group.id].members.length > 0 && (
                        <div className="flex flex-col gap-2 text-meta">
                          <GroupReasons reasons={shared[group.id].why.reasons} />
                          <GroupMembers
                            why={shared[group.id].why}
                            label={`Sharing “${group.name}”`}
                            rows={shared[group.id].members.map((member) => ({
                              id: member.id,
                              label: member.label,
                              onRemove: () => removeFromGroup(group.id, member),
                            }))}
                          />
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                      <Link href={`/groups/${group.id}`} className={buttonClassName("primary", "sm")}>
                        Open group
                      </Link>
                      {!isRenaming && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setRenamingId(group.id);
                            setRenameValue(group.name);
                          }}
                        >
                          Rename
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="text"
                        className="ml-auto text-danger hover:text-error-strong"
                        onClick={(e) => {
                          deleteTriggerRef.current = e.currentTarget;
                          setDeleting(group);
                        }}
                      >
                        Delete…
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </section>

        <section aria-labelledby="suggested-groups-heading" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h2 id="suggested-groups-heading" className="font-serif text-section">
              Suggested groups across companies
            </h2>
            {/* Automatic grouping is for new drafts; what's offered here waits for the click. */}
            <span className="text-meta text-muted">These drafts and listings are left alone until you create the group</span>
          </div>

          {suggestions.length === 0 ? (
            <Card className="text-sm text-muted">
              No cross-company clusters detected yet among your open postings and unassigned draft applications.
            </Card>
          ) : (
            <div className="flex flex-col gap-3">
              {suggestions.map((suggestion) => {
                const profileName = severalProfiles ? profiles.find((p) => p.id === suggestion.profileId)?.name : "";
                const busy = creatingSuggestionKey === suggestion.key;
                const why = explainGroup(suggestion.members);
                return (
                  <Card key={suggestion.key} className="flex flex-col gap-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center gap-2">
                          <h3 className="text-[16px] font-medium text-ink">{suggestion.suggestedName}</h3>
                          <span className="rounded-full bg-selected px-2 py-0.5 text-xs font-medium text-primary-text">
                            {suggestion.members.length} offers
                          </span>
                          {profileName && (
                            <span className="rounded-full border border-line-field px-2 py-0.5 text-xs text-muted">
                              {profileName}
                            </span>
                          )}
                        </div>
                        <div className="text-meta text-muted">
                          <GroupReasons reasons={why.reasons} />
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => void handleCreateFromSuggestion(suggestion)}
                      >
                        <Sparkles size={14} aria-hidden="true" />
                        {busy ? "Creating…" : "Create group"}
                      </Button>
                    </div>

                    <ul aria-label={`Offers in ${suggestion.suggestedName}`} className="flex flex-col gap-2">
                      {suggestion.members.map((member) => (
                        <li
                          key={`${member.kind}-${member.id}`}
                          className="flex items-start justify-between gap-3 rounded-control border border-line-card bg-surface px-2.5 py-1 text-meta text-ink"
                        >
                          <span className="min-w-0">
                            <span className="font-medium">{member.company || "Company"}</span>
                            <span className="text-muted"> · {member.title}</span>
                            {member.place && <span className="text-muted"> ({member.place})</span>}
                            {why.members
                              .filter((entry) => entry.id === member.id)
                              .map((entry) => (
                                <MemberWhyLines key={entry.id} member={entry} against={why.against} />
                              ))}
                          </span>
                          <button
                            type="button"
                            aria-label={`Remove ${member.title} · ${member.company || "Company"} from the suggested group`}
                            onClick={() => removeFromSuggestion(member)}
                            className="shrink-0 text-muted underline underline-offset-2 hover:text-ink"
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  </Card>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={deleting ? `Delete “${deleting.name}”?` : "Delete group?"}
        description="Unsent member applications will receive their own editable copy of this resume. Submitted applications keep their frozen snapshot. No resume content will be lost."
        confirmLabel="Delete group"
        onConfirm={() => void handleDelete()}
        returnFocusTo={deleteTriggerRef}
      />
    </div>
  );
}
