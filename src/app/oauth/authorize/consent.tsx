"use client";

import { useState, useTransition } from "react";

import { ConnectorGrantFieldset, type GrantMode, type GrantProfile } from "@/components/connector-grant-fieldset";
import { Button } from "@/components/ui/button";

import { answerPendingApproval } from "../approve/actions";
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

export type ConsentProfile = GrantProfile;

/**
 * Allow and Deny: lets the user choose which profiles an app may use. In a
 * browser (`request`) it then goes back to the app. In the desktop window
 * (`pendingId`) the browser that's waiting does that.
 */
export function Consent({ profiles, ...target }: { profiles: ConsentProfile[] } & ({ request: ConsentRequest } | { pendingId: string })) {
  const [answered, setAnswered] = useState(false);
  const [grantMode, setGrantMode] = useState<GrantMode>("chosen");
  const [selectedIds, setSelectedIds] = useState<string[]>(() => profiles.map((profile) => profile.id));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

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
      const choice = { allow, grantMode, profileIds: grantMode === "all" ? [] : selectedIds };
      if ("pendingId" in target) {
        const result = await answerPendingApproval({ request: target.pendingId, ...choice });
        if (!result.ok) return setError(result.error);
        return setAnswered(true);
      }
      const result = await answerConnector({ ...target.request, ...choice });
      if (!result.ok) return setError(result.error);
      window.location.assign(result.data.url);
    });

  if (answered) {
    return (
      <p role="status" className="text-sm text-muted">
        Done. Your browser carries on by itself.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <ConnectorGrantFieldset
        profiles={profiles}
        grantMode={grantMode}
        selectedIds={selectedIds}
        onModeChange={chooseMode}
        onToggleProfile={toggleProfile}
        disabled={pending}
        emptyMessage={"No profiles yet. Choose \u201cAll profiles, including ones I create later\u201d to connect now."}
      />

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
