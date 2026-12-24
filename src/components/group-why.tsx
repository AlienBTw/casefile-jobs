"use client";

import { toast, toastResult } from "@/components/toast";
import type { ActionResult } from "@/lib/action";
import { cn } from "@/lib/cn";
import { separatorFor, type GroupWhy, type MemberWhy } from "@/lib/posting-groups";

// Why listings share a resume, and the one click that takes each out. Used
// wherever a group shows, so they all say it the same way.

const link = "underline underline-offset-2 hover:text-ink";

export type GroupRow = {
  id: string;
  /** Role and company. */
  label: string;
  /** "This listing", before the label. */
  note?: string;
  onShow?: () => void;
  /** Takes it out of the group at once. */
  onRemove?: () => void;
  /** What the button says and is called, when "Remove" won't do. */
  remove?: { text: string; name: string };
};

export function GroupReasons({ reasons }: { reasons: readonly string[] }) {
  if (reasons.length === 0) return null;
  return (
    <ul aria-label="Why they're grouped" className="flex flex-col gap-0.5">
      {reasons.map((reason) => (
        <li key={reason}>{reason}</li>
      ))}
    </ul>
  );
}

export function MemberWhyLines({ member, against }: { member: MemberWhy; against: GroupWhy["against"] }) {
  const list = (items: readonly string[]) => items.join(separatorFor(items));
  const lines = [
    member.shares.length > 0 ? `Shares ${list(member.shares)}.` : "",
    member.only.length > 0 ? `Only this one asks for ${list(member.only)}.` : "",
    member.missing.length > 0 ? `${against === "resume" ? "The shared resume doesn't mention" : "Your profile doesn't cover"} ${list(member.missing)}.` : "",
  ].filter(Boolean);
  return lines.length > 0 ? <span className="block text-muted">{lines.join(" ")}</span> : null;
}

export function GroupMembers({ why, rows, label = "Listings sharing the resume" }: { why?: GroupWhy; rows: readonly GroupRow[]; label?: string }) {
  if (rows.length === 0) return null;
  return (
    <ul aria-label={label} className="flex w-full flex-col gap-1.5">
      {rows.map((row) => {
        const member = why?.members.find((entry) => entry.id === row.id);
        return (
          <li key={row.id} className="flex items-start justify-between gap-3">
            <span className="min-w-0">
              {row.note && <span className="text-muted">{row.note}: </span>}
              {row.onShow ? (
                <button type="button" onClick={row.onShow} className={cn(link, "text-left")}>
                  {row.label}
                </button>
              ) : (
                <span>{row.label}</span>
              )}
              {why && member && <MemberWhyLines member={member} against={why.against} />}
            </span>
            {row.onRemove && (
              <button type="button" aria-label={row.remove?.name ?? `Remove ${row.label} from the group`} onClick={row.onRemove} className={cn(link, "shrink-0 text-muted")}>
                {row.remove?.text ?? "Remove"}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Takes one out at once, then offers Undo in the toast. `changed` reloads what's on screen. */
export async function removeWithUndo({
  remove,
  undo,
  message,
  changed,
}: {
  remove: () => Promise<ActionResult<unknown>>;
  undo: () => Promise<ActionResult<unknown>>;
  message: string;
  changed: () => void;
}): Promise<void> {
  if (!toastResult(await remove()).ok) return;
  toast(message, {
    action: {
      label: "Undo",
      onClick: () =>
        void undo().then((result) => {
          if (toastResult(result).ok) changed();
        }),
    },
  });
  changed();
}
