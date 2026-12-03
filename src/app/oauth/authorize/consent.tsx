"use client";

import { useId, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";

import { answerConnector } from "./actions";

export type ConsentRequest = {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  state: string;
  resource: string;
  scope: string;
};

export type ConsentProfile = {
  id: string;
  name: string;
};

type GrantMode = "chosen" | "all";

/** Allow and Deny: lets the user choose which profiles an app may use, then sends the browser back. */
export function Consent({ request, profiles }: { request: ConsentRequest; profiles: ConsentProfile[] }) {
  const [grantMode, setGrantMode] = useState<GrantMode>("chosen");
  const [selectedIds, setSelectedIds] = useState<string[]>(() => profiles.map((profile) => profile.id));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const descriptionId = useId();

  const chooseMode = (nextMode: GrantMode) => {
    setGrantMode(nextMode);
    if (nextMode === "all") setSelectedIds([]);
  };

  const toggleProfile = (id: string, checked: boolean) => {
    setSelectedIds((prev) => (checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((item) => item !== id)));
  };

  const allowDisabled = pending || (grantMode === "chosen" && selectedIds.length === 0);

  const answer = (allow: boolean) =>
    startTransition(async () => {
      setError(null);
      const result = await answerConnector({
        ...request,
        allow,
        grantMode,
        profileIds: grantMode === "all" ? [] : selectedIds,
      });
      if (!result.ok) return setError(result.error);
      window.location.assign(result.data.url);
    });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div role="radiogroup" aria-label="Profile access" aria-describedby={descriptionId} className="flex flex-col gap-2">
          <label className="flex min-h-6 w-fit cursor-pointer items-center gap-2.5 py-0.5 text-sm">
            <input
              type="radio"
              name="grantMode"
              value="chosen"
              checked={grantMode === "chosen"}
              disabled={pending}
              onChange={() => chooseMode("chosen")}
              className="m-0 size-4 shrink-0 cursor-[inherit] accent-primary"
            />
            Only the profiles I tick
          </label>
          <label className="flex min-h-6 w-fit cursor-pointer items-center gap-2.5 py-0.5 text-sm">
            <input
              type="radio"
              name="grantMode"
              value="all"
              checked={grantMode === "all"}
              disabled={pending}
              onChange={() => chooseMode("all")}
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
          <p className="text-label text-muted">No profiles yet. Choose &ldquo;All profiles, including ones I create later&rdquo; to connect now.</p>
        ) : (
          profiles.map((profile) => (
            <Checkbox
              key={profile.id}
              label={profile.name}
              checked={selectedIds.includes(profile.id)}
              disabled={grantMode === "all" || pending}
              onChange={(event) => toggleProfile(profile.id, event.target.checked)}
              className="min-h-6 justify-center"
            />
          ))
        )}
      </fieldset>

      {error && (
        <p role="alert" className="rounded-control bg-danger-surface px-3 py-2 text-meta text-error">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="button" disabled={allowDisabled} onClick={() => !allowDisabled && answer(true)}>
          {pending ? "Connecting…" : "Allow"}
        </Button>
        <Button type="button" variant="secondary" disabled={pending} onClick={() => !pending && answer(false)}>
          Deny
        </Button>
      </div>
    </div>
  );
}
