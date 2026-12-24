"use client";

import { useState } from "react";

import { KeyField } from "@/components/key-field";
import { useTrackSave } from "@/components/save-tracker";
import { toast, toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { forgetAllRecruiterContacts } from "@/lib/recruiter/actions";
import type { RecruiterKeysView } from "@/lib/recruiter/keys-view";

import { saveRecruiterKey } from "./actions";
import { SettingsSectionIntro } from "./settings-screen";

/**
 * Settings → Recruiter contacts (Feature 5): an optional BYOK key for Hunter
 * (stored encrypted, never exported) and a Forget all control.
 */
export function RecruiterSection({
  initial,
  savedCount: initialSavedCount,
}: {
  initial: RecruiterKeysView;
  savedCount: number;
}) {
  const track = useTrackSave();
  const [keys, setKeys] = useState(initial);
  const [savedCount, setSavedCount] = useState(initialSavedCount);
  const [forgetting, setForgetting] = useState(false);

  const saveKey = async (provider: "hunter" | "apollo", change: { action: "set"; value: string } | { action: "clear" }) => {
    const res = toastResult(await track(saveRecruiterKey({ provider, change })));
    if (res.ok) setKeys(res.data);
    return res.ok;
  };

  const handleForgetAll = async () => {
    if (forgetting || savedCount === 0) return;
    setForgetting(true);
    const res = toastResult(await forgetAllRecruiterContacts({}));
    setForgetting(false);
    if (res.ok) {
      setSavedCount(0);
      toast(`Forgot ${res.data.deleted} ${res.data.deleted === 1 ? "contact" : "contacts"}.`);
    }
  };

  return (
    <>
      <SettingsSectionIntro title="Recruiter contacts">
        An optional Hunter API key for looking up hiring contacts from an application&apos;s Job posting tab. Keys are encrypted at rest and never included in exports.
      </SettingsSectionIntro>

      <Card className="flex flex-col gap-5 p-6">
        <KeyField
          label="Hunter API key"
          keyState={keys.hunter}
          envName="HUNTER_API_KEY"
          getKey={{ href: "https://hunter.io/api-keys", text: "hunter.io" }}
          onSave={(change) => saveKey("hunter", change)}
        />
        {/* Apollo is no longer used; a key saved earlier can still be removed. */}
        {keys.apollo !== "none" && (
          <div className="flex flex-col gap-1">
            <p className="text-sm text-muted">
              Your saved Apollo key isn&apos;t used: Apollo&apos;s search doesn&apos;t return email addresses, so it can&apos;t find contacts.
            </p>
            <Button variant="text" size="sm" className="self-start" onClick={() => void saveKey("apollo", { action: "clear" })}>
              Remove Apollo key
            </Button>
          </div>
        )}
      </Card>

      <Card className="flex flex-wrap items-center justify-between gap-4 p-6">
        <div className="flex flex-col gap-1">
          <h3 className="text-[15px] font-medium">Saved contacts: {savedCount}</h3>
          <p className="text-sm text-muted">
            Contacts from postings, company websites and Hunter are saved here, including unverified older ones. Reuse or forget them anytime.
          </p>
        </div>
        <Button
          type="button"
          variant="danger"
          size="sm"
          disabled={savedCount === 0 || forgetting}
          onClick={() => void handleForgetAll()}
        >
          Forget all
        </Button>
      </Card>
    </>
  );
}
