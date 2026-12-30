"use client";

import Link from "next/link";
import { useState } from "react";

import { useInDesktopApp } from "@/components/desktop-context";
import { useTrackSave } from "@/components/save-tracker";
import { toast } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Toggle } from "@/components/ui/toggle";
import { REPOSITORY_URL, UPGRADE_GUIDE_URL, type Release } from "@/lib/releases";

import { chooseUsagePing } from "../actions";
import { USAGE_PING_PRIVACY_URL } from "../usage-ping-dialog";
import { checkUpdates, updateSettings } from "./actions";
import { SettingsSectionIntro } from "./settings-screen";

export type AboutFacts = { label: string; value: string }[];

/** The update check as the server sees it. */
export type UpdatesView = {
  /** "Check for updates daily". */
  daily: boolean;
  /** "Include beta versions": pre-releases are offered too. */
  beta?: boolean;
  /** A newer release than this one, if a check has found one. */
  available: Release | null;
};

/** The usage ping as the server sees it (#172). */
export type UsagePingView = {
  host: string;
  /** Whether it's wanted; null until someone answers. */
  choice: "on" | "off" | null;
  /** Who decided: DOSSIER_TELEMETRY, or an answer in the app. */
  source: "env" | "app" | null;
  /** The install ID it sends, once the first ping has made one. */
  id: string | null;
  /** Development servers never send it. */
  production: boolean;
};

type Check = { status: "idle" } | { status: "checking" } | { status: "latest" } | ({ status: "newer" } & Release) | { status: "unknown" };

const LINK = "font-medium text-ink underline underline-offset-2";

/**
 * Settings → About (E10-9, SET-12): facts about this install, and the update
 * check: daily while it's on, and whenever asked.
 */
export function AboutSection({ facts, usagePing, updates }: { facts: AboutFacts; usagePing: UsagePingView; updates: UpdatesView }) {
  const [check, setCheck] = useState<Check>(updates.available ? { status: "newer", ...updates.available } : { status: "idle" });
  const [daily, setDaily] = useState(updates.daily);
  const [beta, setBeta] = useState(updates.beta ?? false);
  const [pinging, setPinging] = useState(usagePing.choice === "on");
  const [answered, setAnswered] = useState(usagePing.choice !== null);
  const track = useTrackSave();
  const desktop = useInDesktopApp();
  const sender = desktop ? "it" : "the server";

  // Withdrawing is as easy as agreeing (GDPR Art. 7(3)); a no forgets the install ID.
  const switchPing = (on: boolean) => {
    const before = { pinging, answered };
    setPinging(on);
    setAnswered(true);
    void track(chooseUsagePing({ send: on })).then((result) => {
      if (!result.ok) {
        setPinging(before.pinging);
        setAnswered(before.answered);
        toast(result.error);
      }
    });
  };
  const fromEnv = usagePing.source === "env";
  const pingDescription = !usagePing.host
    ? "Disabled in Casefile Jobs (no telemetry receiver is configured)."
    : !usagePing.production
      ? "Development servers never send it."
    : fromEnv
      ? desktop
        ? `Set ${usagePing.choice} by this computer's environment, which decides while it's set.`
        : `Set with DOSSIER_TELEMETRY=${usagePing.choice} on the server, which decides while it's set. Change it there.`
      : pinging
        ? `On. Once on each day Casefile Jobs is used, ${sender} sends ${usagePing.host} ${usagePing.id ? `this install's ID (${usagePing.id})` : "this install's ID, made with the first ping,"} and the version number. Nothing else.`
        : answered
          ? "Off. Nothing is sent, and this install's ID is forgotten."
          : "Not answered yet, so nothing is sent.";

  const run = async () => {
    setCheck({ status: "checking" });
    const result = await checkUpdates({});
    setCheck(result.ok ? result.data : { status: "unknown" });
  };

  const switchDaily = (on: boolean) => {
    setDaily(on);
    void track(updateSettings({ updateCheck: on })).then((result) => {
      if (!result.ok) {
        setDaily(!on);
        toast(result.error);
      }
    });
  };

  const switchBeta = (on: boolean) => {
    setBeta(on);
    if (on) setCheck({ status: "idle" });
    void track(updateSettings({ updateChannel: on ? "beta" : "stable" })).then((result) => {
      if (!result.ok) {
        setBeta(!on);
        toast(result.error);
      } else if (!on) setCheck({ status: "idle" });
    });
  };

  return (
    <>
      <SettingsSectionIntro title="About this install">
        Free software under the GNU AGPL-3.0, built on top of{" "}
        <a href="https://github.com/AienTech/dossier" target="_blank" rel="noopener noreferrer" className={LINK}>
          Dossier <span className="sr-only">(opens in a new tab)</span>
        </a>
        .{" "}
        <a href={REPOSITORY_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
          Source code <span className="sr-only">(opens in a new tab)</span>
        </a>
        .
      </SettingsSectionIntro>
      <Card padding="none" className="px-7 py-2">
        <dl>
          {facts.map(({ label, value }) => (
            <div key={label} className="flex justify-between gap-4 border-t border-line py-3.5 text-sm first:border-t-0">
              <dt className="text-muted">{label}</dt>
              <dd className="text-right font-mono text-[13px] [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <Card padding="none" className="flex flex-wrap items-center justify-between gap-3 px-7 py-4">
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">Setup guide</span>
          <span className="text-meta text-muted">Walks through the AI, job search, scoring, Gmail and Calendar, and your profile, one step at a time.</span>
        </div>
        <Link href="/welcome?step=start" className={buttonClassName("secondary", "sm")}>
          Open the setup guide
        </Link>
      </Card>
      <Card padding="none" className="px-7 py-4">
        <Toggle
          label="Send the daily usage ping"
          description={pingDescription}
          checked={Boolean(usagePing.host) && usagePing.production && (fromEnv ? usagePing.choice === "on" : pinging)}
          disabled={!usagePing.host || !usagePing.production || fromEnv}
          onCheckedChange={switchPing}
        />
      </Card>
      <Card padding="none" className="px-7 py-4">
        <Toggle
          label="Check for updates daily"
          description={
            daily
              ? `Once on each day Casefile Jobs is used, ${sender} asks GitHub for the latest release, and the sidebar says when a newer one is out.`
              : "Off. Casefile Jobs only checks when you press Check for updates."
          }
          checked={daily}
          onCheckedChange={switchDaily}
        />
      </Card>
      <Card padding="none" className="px-7 py-4">
        <Toggle
          label="Include beta versions"
          description={
            beta
              ? "On. The check also offers pre-releases, which are tried less than finished versions and may have bugs."
              : "Off. Only finished releases are offered."
          }
          checked={beta}
          onCheckedChange={switchBeta}
        />
      </Card>
      <div className="flex flex-wrap items-center gap-3.5">
        <Button variant="secondary" aria-disabled={check.status === "checking" || undefined} onClick={() => check.status !== "checking" && void run()}>
          {check.status === "checking" ? "Checking…" : "Check for updates"}
        </Button>
        <p role="status" className="text-control text-muted">
          {check.status === "latest" && "You're on the latest version."}
          {check.status === "unknown" && "Couldn't check for updates right now."}
          {check.status === "newer" && (
            <>
              Version {check.version} is available.{" "}
              <a href={check.url} target="_blank" rel="noopener noreferrer" className={LINK}>
                See what&apos;s new{" "}
                <span className="sr-only">(opens in a new tab)</span>
              </a>
              {" · "}
              <a href={UPGRADE_GUIDE_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
                How to update{" "}
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            </>
          )}
        </p>
      </div>
      <p className="text-meta text-muted">Checking asks GitHub for the latest release and sends nothing about you or this install, daily or when you press it.</p>
      <p className="text-meta text-muted">
        Casefile Jobs sends no usage ping by default. If a telemetry receiver is configured, it only sends a random install ID and the version number once you agree.{" "}
        <a href={USAGE_PING_PRIVACY_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
          More in Privacy <span className="sr-only">(opens in a new tab)</span>
        </a>
      </p>
    </>
  );
}
