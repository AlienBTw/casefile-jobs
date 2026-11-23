"use client";

import { DndContext } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useEffect, useRef, useState } from "react";

import { DragHandle, MoveButton, useRowSorting } from "@/components/reorder-controls";
import { useTrackSave } from "@/components/save-tracker";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import type { ProfileLinkItem } from "@/lib/profile";
import {
  MAX_PROFILE_LINKS,
  PROFILE_LINK_LABEL_MAX,
  PROFILE_LINK_URL_MAX,
  validateProfileLinkLabel,
  validateProfileLinkUrl,
} from "@/lib/web-link";

import {
  createProfileLink,
  removeProfileLink,
  reorderProfileLinks,
  restoreProfileLink,
  saveProfileLink,
} from "./actions";

type LinkErrors = { label?: string; url?: string };

/**
 * Labelled web links for Basics (#87, #140): GitHub, LinkedIn, portfolio,
 * or any URL. Links can be added, edited inline with http/https validation,
 * reordered by drag or ↑/↓ buttons, and removed with Undo.
 */
export function LinksCard({
  links,
  onChange,
}: {
  links: ProfileLinkItem[];
  onChange: (change: (links: ProfileLinkItem[]) => ProfileLinkItem[]) => void;
}) {
  const track = useTrackSave();
  const [adding, setAdding] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newErrors, setNewErrors] = useState<LinkErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  // For the toast's Undo, which runs after later changes.
  const latest = useRef(links);
  useEffect(() => {
    latest.current = links;
  });

  const keys = links.map((link) => link.id);
  const { move, context } = useRowSorting({
    keys,
    nameOf: (key) => links.find((link) => link.id === key)?.label || "link",
    onMove: (nextKeys) => void persistOrder(nextKeys),
    announce: setAnnouncement,
  });

  async function persistOrder(nextKeys: string[]) {
    const before = links;
    const position = new Map(nextKeys.map((id, index) => [id, index]));
    onChange((current) => current.toSorted((a, b) => (position.get(a.id) ?? Infinity) - (position.get(b.id) ?? Infinity)));
    const result = await track(reorderProfileLinks({ ids: nextKeys }));
    if (!result.ok) {
      onChange(() => before);
      toast(result.error);
    }
  }

  function startAdding() {
    setNewLabel("");
    setNewUrl("");
    setNewErrors({});
    setAdding(true);
  }

  function cancelAdding() {
    setAdding(false);
    setNewLabel("");
    setNewUrl("");
    setNewErrors({});
  }

  async function submitNew(event: React.FormEvent) {
    event.preventDefault();
    const labelCheck = validateProfileLinkLabel(newLabel);
    const urlCheck = validateProfileLinkUrl(newUrl);
    if (!labelCheck.ok || !urlCheck.ok) {
      setNewErrors({
        label: labelCheck.ok ? undefined : labelCheck.error,
        url: urlCheck.ok ? undefined : urlCheck.error,
      });
      return;
    }

    setSubmitting(true);
    const result = await track(createProfileLink({ label: labelCheck.value, url: urlCheck.value }));
    setSubmitting(false);

    if (!result.ok) {
      if (result.fieldErrors) {
        setNewErrors({
          label: result.fieldErrors.label?.[0],
          url: result.fieldErrors.url?.[0],
        });
      } else {
        toast(result.error);
      }
      return;
    }

    onChange((current) => [...current, result.data]);
    cancelAdding();
  }

  async function removeLink(link: ProfileLinkItem) {
    const index = links.findIndex((entry) => entry.id === link.id);
    const putBack = (restored: ProfileLinkItem) =>
      onChange(() => latest.current.toSpliced(Math.min(index, latest.current.length), 0, restored));

    onChange((current) => current.filter((entry) => entry.id !== link.id));
    const result = await track(removeProfileLink({ id: link.id }));
    if (!result.ok) {
      putBack(link);
      return toast(result.error);
    }

    const title = link.label.trim() || link.url;
    toast(`Removed “${title}”.`, {
      action: {
        label: "Undo",
        onClick: async () => {
          const restored = await track(
            restoreProfileLink({ id: link.id, label: link.label, url: link.url, sort: result.data.sort }),
          );
          if (!restored.ok) return toast(restored.error);
          putBack(restored.data);
          toast(`Put back “${title}”.`);
        },
      },
    });
  }

  const atLimit = links.length >= MAX_PROFILE_LINKS;

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-lead font-medium">Links</h3>
          <p className="text-sm text-pretty text-muted">
            GitHub, LinkedIn, a portfolio, or any page you want linked on resumes. Show their labels by default, or short addresses in your theme.
          </p>
        </div>
        <span className="shrink-0 text-meta text-muted">{links.length} added</span>
      </div>

      {links.length === 0 && !adding && (
        <p className="rounded-control border border-dashed border-line px-4 py-3 text-sm text-muted">
          No links yet. Add GitHub, LinkedIn, a portfolio, or any web address.
        </p>
      )}

      {links.length > 0 && (
        <DndContext {...context}>
          <SortableContext items={keys} strategy={verticalListSortingStrategy}>
            <ol aria-label="Profile links" className="flex flex-col gap-3">
              {links.map((link, index) => (
                <LinkRow
                  key={link.id}
                  link={link}
                  index={index}
                  first={index === 0}
                  last={index === links.length - 1}
                  moveUp={() => move(index, index - 1)}
                  moveDown={() => move(index, index + 1)}
                  onSaved={(updated) =>
                    onChange((current) => current.map((entry) => (entry.id === updated.id ? updated : entry)))
                  }
                  onRemove={() => void removeLink(link)}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}

      {adding ? (
        <form
          onSubmit={(event) => void submitNew(event)}
          noValidate
          className="flex flex-col gap-3 rounded-control border border-line bg-bg/50 p-4"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(150px,1fr)_minmax(220px,2fr)]">
            <Input
              label="Label"
              placeholder="GitHub, LinkedIn, Portfolio"
              maxLength={PROFILE_LINK_LABEL_MAX}
              autoFocus
              value={newLabel}
              onChange={(event) => {
                setNewLabel(event.target.value);
                if (newErrors.label) setNewErrors((prev) => ({ ...prev, label: undefined }));
              }}
              error={newErrors.label}
            />
            <Input
              label="URL"
              type="url"
              placeholder="https://github.com/name"
              maxLength={PROFILE_LINK_URL_MAX}
              value={newUrl}
              onChange={(event) => {
                setNewUrl(event.target.value);
                if (newErrors.url) setNewErrors((prev) => ({ ...prev, url: undefined }));
              }}
              error={newErrors.url}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting ? "Adding…" : "Add link"}
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={cancelAdding}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="secondary" size="sm" onClick={startAdding} disabled={atLimit}>
            + Add a link
          </Button>
          {atLimit && <span className="text-meta text-muted">Up to {MAX_PROFILE_LINKS} links can be added.</span>}
        </div>
      )}

      <span role="status" className="sr-only">
        {announcement}
      </span>
    </Card>
  );
}

function LinkRow({
  link,
  index,
  first,
  last,
  moveUp,
  moveDown,
  onSaved,
  onRemove,
}: {
  link: ProfileLinkItem;
  index: number;
  first: boolean;
  last: boolean;
  moveUp: () => void;
  moveDown: () => void;
  onSaved: (link: ProfileLinkItem) => void;
  onRemove: () => void;
}) {
  const track = useTrackSave();
  const [label, setLabel] = useState(link.label);
  const [url, setUrl] = useState(link.url);
  const [errors, setErrors] = useState<LinkErrors>({});
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition, isDragging } = useSortable({ id: link.id });

  async function saveIfValid(nextLabel = label, nextUrl = url) {
    const labelCheck = validateProfileLinkLabel(nextLabel);
    const urlCheck = validateProfileLinkUrl(nextUrl);
    if (!labelCheck.ok || !urlCheck.ok) {
      setErrors({
        label: labelCheck.ok ? undefined : labelCheck.error,
        url: urlCheck.ok ? undefined : urlCheck.error,
      });
      return;
    }

    setErrors({});
    if (labelCheck.value === link.label && urlCheck.value === link.url) return;

    const result = await track(saveProfileLink({ id: link.id, label: labelCheck.value, url: urlCheck.value }));
    if (!result.ok) {
      if (result.fieldErrors) {
        setErrors({
          label: result.fieldErrors.label?.[0],
          url: result.fieldErrors.url?.[0],
        });
      } else {
        toast(result.error);
      }
      return;
    }
    setLabel(labelCheck.value);
    setUrl(urlCheck.value);
    onSaved({ id: link.id, label: labelCheck.value, url: urlCheck.value });
  }

  const name = link.label.trim() || `link ${index + 1}`;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      aria-label={link.label.trim() || `Link ${index + 1}`}
      className={cn(
        "group flex flex-wrap items-start gap-2 rounded-control border border-line bg-card p-3 sm:flex-nowrap",
        isDragging && "relative z-10 opacity-90 shadow-menu",
      )}
    >
      <div className="pt-8">
        <DragHandle ref={setActivatorNodeRef} {...listeners} />
      </div>
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-3 sm:grid-cols-[minmax(140px,1fr)_minmax(220px,2fr)]">
        <Input
          label="Label"
          placeholder="GitHub, LinkedIn, Portfolio"
          maxLength={PROFILE_LINK_LABEL_MAX}
          value={label}
          onChange={(event) => {
            setLabel(event.target.value);
            if (errors.label) setErrors((prev) => ({ ...prev, label: undefined }));
          }}
          onBlur={() => void saveIfValid()}
          error={errors.label}
        />
        <Input
          label="URL"
          type="url"
          placeholder="https://github.com/name"
          maxLength={PROFILE_LINK_URL_MAX}
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            if (errors.url) setErrors((prev) => ({ ...prev, url: undefined }));
          }}
          onBlur={() => void saveIfValid()}
          error={errors.url}
        />
      </div>
      <div className="flex flex-none items-center gap-1 pt-7">
        <MoveButton label={`Move “${name}” up`} disabled={first} onClick={moveUp}>
          ↑
        </MoveButton>
        <MoveButton label={`Move “${name}” down`} disabled={last} onClick={moveDown}>
          ↓
        </MoveButton>
        <Button
          type="button"
          variant="danger-text"
          size="sm"
          aria-label={`Remove ${name}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      </div>
    </li>
  );
}
