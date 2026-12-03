"use client";

import { useId } from "react";

import { Checkbox } from "@/components/ui/checkbox";

export type GrantMode = "chosen" | "all";

export type GrantProfile = {
  id: string;
  name: string;
};

/**
 * Shared two-mode profile grant selector used on both the OAuth Allow screen
 * and Settings → MCP connector → Edit profiles.
 */
export function ConnectorGrantFieldset({
  profiles,
  grantMode,
  selectedIds,
  onModeChange,
  onToggleProfile,
  disabled = false,
  radioName = "grantMode",
  emptyMessage = "No profiles yet. Choose \u201cAll profiles, including ones I create later\u201d to continue.",
}: {
  profiles: readonly GrantProfile[];
  grantMode: GrantMode;
  selectedIds: readonly string[];
  onModeChange: (mode: GrantMode) => void;
  onToggleProfile: (id: string, checked: boolean) => void;
  disabled?: boolean;
  radioName?: string;
  emptyMessage?: string;
}) {
  const descriptionId = useId();

  return (
    <>
      <div className="flex flex-col gap-2">
        <div role="radiogroup" aria-label="Profile access" aria-describedby={descriptionId} className="flex flex-col gap-2">
          <label className="flex min-h-6 w-fit cursor-pointer items-center gap-2.5 py-0.5 text-sm">
            <input
              type="radio"
              name={radioName}
              value="chosen"
              checked={grantMode === "chosen"}
              disabled={disabled}
              onChange={() => onModeChange("chosen")}
              className="m-0 size-4 shrink-0 cursor-[inherit] accent-primary"
            />
            Only the profiles I tick
          </label>
          <label className="flex min-h-6 w-fit cursor-pointer items-center gap-2.5 py-0.5 text-sm">
            <input
              type="radio"
              name={radioName}
              value="all"
              checked={grantMode === "all"}
              disabled={disabled}
              onChange={() => onModeChange("all")}
              className="m-0 size-4 shrink-0 cursor-[inherit] accent-primary"
            />
            All profiles, including ones I create later
          </label>
        </div>
        <p id={descriptionId} className="text-label text-muted">
          Only the profiles you tick are included, and a profile you create later is not. All profiles includes profiles you create later.
        </p>
      </div>

      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 text-sm font-medium text-ink">Profiles this app may use</legend>
        {profiles.length === 0 ? (
          <p className="text-label text-muted">{emptyMessage}</p>
        ) : (
          profiles.map((profile) => (
            <Checkbox
              key={profile.id}
              label={profile.name}
              checked={selectedIds.includes(profile.id)}
              disabled={grantMode === "all" || disabled}
              onChange={(event) => onToggleProfile(profile.id, event.target.checked)}
              className="min-h-6 justify-center"
            />
          ))
        )}
      </fieldset>
    </>
  );
}
