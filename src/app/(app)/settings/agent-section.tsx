"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { useTrackSave } from "@/components/save-tracker";
import { toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { controlClassName, FieldShell, useField } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import { cn } from "@/lib/cn";
import {
  AGENT_INTERVAL_MAX_MINUTES,
  AGENT_INTERVAL_MIN_MINUTES,
  AGENT_INTERVAL_PRESETS,
  AGENT_PORTAL_DAILY_CAP_MAX,
  AGENT_PORTAL_DAILY_CAP_MIN,
  estimateDailyRequestsPerPortal,
  formatAgentInterval,
  runsPerDayForSchedule,
  type AgentScheduleMode,
} from "@/lib/agent/limits";
import type { SavedAgentSearch } from "@/lib/agent/search";
import type { Country } from "@/lib/job-search/countries";
import type { JobSource, SearchQuery } from "@/lib/job-search/search";
import type { Scorer } from "@/lib/scoring/scorers";

import { saveAgentSettings } from "../agent/actions";
import { RecurringSearches, type SearchProfile } from "./recurring-searches";
import { SETTINGS_SECTIONS, settingsSectionHref, type SettingsSectionId } from "./sections";
import { SettingsSectionIntro } from "./settings-screen";
import { COVERS, COVERS_LABELS, type Covers } from "@/lib/posting-coverage";

export type AgentSettings = {
  enabled: boolean;
  scheduleMode: AgentScheduleMode;
  hour: number;
  intervalMinutes: number;
  maxRequestsPerPortalPerDay: number;
  /** The queue's cut-off (E32-2). */
  covers: Covers;
  maxScores: number;
  maxDrafts: number;
  autoDraft: boolean;
};

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const SCORE_COUNTS = Array.from({ length: 30 }, (_, index) => index + 1);
const DRAFT_COUNTS = Array.from({ length: 11 }, (_, index) => index);
const clock = (hour: number) => `${String(hour).padStart(2, "0")}:00`;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const isPresetInterval = (minutes: number) => (AGENT_INTERVAL_PRESETS as readonly number[]).includes(minutes);

/** This screen is already Job agent, so point at the cap field below and the searches above. */
function capBlockedNote(problem: string): string {
  const detail = problem.replace(/\s*Raise the cap or disable a search in Settings → Job agent\.$/, "").trim();
  const instruction = "Raise the daily cap below, or disable a search above.";
  if (!detail) return instruction;
  return `${detail.endsWith(".") ? detail : `${detail}.`} ${instruction}`;
}

function parseStrictInt(raw: string, min: number, max: number, rangeMessage: string): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return { ok: false, error: rangeMessage };
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return { ok: false, error: rangeMessage };
  return { ok: true, value: parsed };
}

/**
 * Shared schedule and AI limits, with explicit saved-search management.
 */
export function AgentSection({
  initial,
  nextRun = null,
  capProblem = null,
  source,
  sources,
  scoring,
  countries,
  timeZone,
  onlyWhileOpen = false,
  searches,
  suggestedQuery,
  profiles = [],
}: {
  initial: AgentSettings;
  /** Formatted next scheduled run in `timeZone`, or null when off or blocked by the daily cap. */
  nextRun?: string | null;
  /**
   * Set when the enabled batch needs more requests to one portal than the daily cap allows.
   * Null while a save is still refreshing, so turning the agent on can show "Updating...".
   */
  capProblem?: string | null;
  /** The source in Settings → Job search; null while job search is off. */
  source: JobSource | null;
  /** The portals the agent asks, which its search form follows (#517). */
  sources: readonly JobSource[];
  /** What scores the postings (Settings → Scoring), and whether it's set up. */
  scoring: { scorer: Scorer; ready: boolean };
  countries: readonly Country[];
  /** The user's time zone, which the hour is in. */
  timeZone: string;
  /** In the desktop app on this computer, where it only runs while the app is open (#325). */
  onlyWhileOpen?: boolean;
  searches: SavedAgentSearch[];
  suggestedQuery?: SearchQuery;
  /** Every profile, with what a search tied to it starts with (E24-6). */
  profiles?: SearchProfile[];
}) {
  const router = useRouter();
  const track = useTrackSave();
  const scheduleLabelId = useId();
  const [settings, setSettings] = useState(initial);
  const [customMode, setCustomMode] = useState(!isPresetInterval(initial.intervalMinutes));
  const [customIntervalInput, setCustomIntervalInput] = useState(String(initial.intervalMinutes));
  const [intervalError, setIntervalError] = useState<string | null>(null);
  const [capInput, setCapInput] = useState(String(initial.maxRequestsPerPortalPerDay));
  const [capError, setCapError] = useState<string | null>(null);

  const change = (next: Partial<AgentSettings>, onRollback?: () => void) => {
    const previous = settings;
    setSettings({ ...settings, ...next });
    void track(saveAgentSettings(next)).then((result) => {
      if (!toastResult(result).ok) {
        setSettings(previous);
        onRollback?.();
        return;
      }
      router.refresh();
    });
  };

  const applyCustomInterval = () => {
    const parsed = parseStrictInt(
      customIntervalInput,
      AGENT_INTERVAL_MIN_MINUTES,
      AGENT_INTERVAL_MAX_MINUTES,
      `Enter a whole number between ${AGENT_INTERVAL_MIN_MINUTES} and ${AGENT_INTERVAL_MAX_MINUTES} minutes.`,
    );
    if (!parsed.ok) {
      setIntervalError(parsed.error);
      return;
    }
    setIntervalError(null);
    const prevInput = String(settings.intervalMinutes);
    change({ scheduleMode: "interval", intervalMinutes: parsed.value }, () => {
      setCustomIntervalInput(prevInput);
    });
  };

  const applyDailyCap = () => {
    const parsed = parseStrictInt(
      capInput,
      AGENT_PORTAL_DAILY_CAP_MIN,
      AGENT_PORTAL_DAILY_CAP_MAX,
      `Enter a whole number between ${AGENT_PORTAL_DAILY_CAP_MIN} and ${AGENT_PORTAL_DAILY_CAP_MAX}.`,
    );
    if (!parsed.ok) {
      setCapError(parsed.error);
      return;
    }
    setCapError(null);
    const prevCap = String(settings.maxRequestsPerPortalPerDay);
    change({ maxRequestsPerPortalPerDay: parsed.value }, () => {
      setCapInput(prevCap);
    });
  };

  const enabledSearchCount = searches.filter((search) => search.enabled).length;
  const runsPerDay = runsPerDayForSchedule(settings.scheduleMode, settings.intervalMinutes);
  const estimatedDailyRequests = estimateDailyRequestsPerPortal(enabledSearchCount, settings.scheduleMode, settings.intervalMinutes);
  const scheduleDescription =
    settings.scheduleMode === "interval"
      ? `On. It runs every ${formatAgentInterval(settings.intervalMinutes)}, and you can run it now and then on the Agent screen.`
      : `On. It runs once a day after ${clock(settings.hour)} your time (${timeZone}), and you can run it now and then on the Agent screen.`;

  return (
    <>
      <SettingsSectionIntro title="Job agent">
        On your schedule it runs all enabled searches, scores the new postings against your profile, and keeps the best on the Agent screen. It never sends or applies.
      </SettingsSectionIntro>

      {source === "ARBEITSAGENTUR" ? (
        // It searches on its own, which the BA's terms forbid most clearly (#223).
        <p role="note" className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
          The agent doesn&apos;t search the Bundesagentur für Arbeit. Choose JSearch, Adzuna or FreeHire in{" "}
          <Link href="/settings?section=jobs" className="font-medium text-warning underline underline-offset-2">
            Settings → Job search
          </Link>{" "}
          for it. Manual Find jobs searches are unaffected.
        </p>
      ) : !source ? (
        <SetupNote before="The agent searches the source you choose in " section="jobs" after=", which is off. Choose one first." />
      ) : scoring.ready ? null : scoring.scorer === "JEV" ? (
        <SetupNote before="The agent scores postings with Jev, which needs your TypeSafe key in " section="scoring" after="." />
      ) : (
        <SetupNote before="The agent scores postings with the AI provider in " section="ai" after=", which isn't set up yet. Choose one first." />
      )}

      <Card padding="none" className="px-7 py-4">
        <Toggle
          label="Run the job agent"
          description={
            settings.enabled
              ? `${scheduleDescription}${
                  onlyWhileOpen
                    ? settings.scheduleMode === "interval"
                      ? " On this computer, only while Casefile Jobs is open."
                      : " On this computer, only while Casefile Jobs is open: when it's closed at that hour, the run starts once you open it, the same day."
                    : ""
                }`
              : "Off. Nothing is searched or scored until it's on."
          }
          checked={settings.enabled}
          onCheckedChange={(enabled) => change({ enabled })}
        />
      </Card>

      <RecurringSearches initial={searches} suggestedQuery={suggestedQuery} sources={sources} countries={countries} profiles={profiles} />

      {settings.enabled && capProblem && (
        <p role="note" className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
          {capBlockedNote(capProblem)}
        </p>
      )}

      <Card padding="none" className="grid gap-x-[18px] gap-y-5 px-7 py-[26px] sm:grid-cols-2">
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <span id={scheduleLabelId} className="text-field font-medium text-ink">
            Schedule
          </span>
          <SegmentedControl<AgentScheduleMode>
            aria-labelledby={scheduleLabelId}
            value={settings.scheduleMode}
            options={[
              { value: "daily", label: "Daily" },
              { value: "interval", label: "Interval" },
            ]}
            onValueChange={(scheduleMode) => change({ scheduleMode })}
          />
        </div>

        {settings.scheduleMode === "daily" ? (
          <Select label="Runs after" hint={`Your time (${timeZone})`} value={String(settings.hour)} onChange={(event) => change({ hour: Number(event.target.value) })}>
            {HOURS.map((hour) => (
              <option key={hour} value={hour}>
                {clock(hour)}
              </option>
            ))}
          </Select>
        ) : (
          <Select
            label="Run every"
            hint="Time between runs (presets or custom minutes)"
            value={customMode ? "custom" : String(settings.intervalMinutes)}
            onChange={(event) => {
              const value = event.target.value;
              if (value === "custom") {
                setCustomMode(true);
                setCustomIntervalInput(String(settings.intervalMinutes));
                setIntervalError(null);
                return;
              }
              const minutes = Number(value);
              const prevCustomMode = customMode;
              const prevCustomInput = customIntervalInput;
              setCustomMode(false);
              setCustomIntervalInput(String(minutes));
              setIntervalError(null);
              change({ scheduleMode: "interval", intervalMinutes: minutes }, () => {
                setCustomMode(prevCustomMode);
                setCustomIntervalInput(prevCustomInput);
              });
            }}
          >
            {AGENT_INTERVAL_PRESETS.map((minutes) => (
              <option key={minutes} value={minutes}>
                {formatAgentInterval(minutes)}
              </option>
            ))}
            <option value="custom">Custom (minutes)</option>
          </Select>
        )}

        {settings.scheduleMode === "interval" && customMode && (
          <NumberWithApplyField
            label="Custom interval (minutes)"
            min={AGENT_INTERVAL_MIN_MINUTES}
            max={AGENT_INTERVAL_MAX_MINUTES}
            value={customIntervalInput}
            hint={`Between ${AGENT_INTERVAL_MIN_MINUTES} and ${AGENT_INTERVAL_MAX_MINUTES} minutes (24 hours).`}
            error={intervalError ?? undefined}
            applyLabel="Apply custom interval"
            onChange={(value) => {
              setCustomIntervalInput(value);
              if (intervalError) setIntervalError(null);
            }}
            onApply={applyCustomInterval}
          />
        )}

        <NumberWithApplyField
          label="Max requests per portal per day"
          min={AGENT_PORTAL_DAILY_CAP_MIN}
          max={AGENT_PORTAL_DAILY_CAP_MAX}
          value={capInput}
          hint={`Rolling 24-hour cap per portal (${AGENT_PORTAL_DAILY_CAP_MIN}–${AGENT_PORTAL_DAILY_CAP_MAX}, default 24).`}
          error={capError ?? undefined}
          applyLabel="Apply daily cap"
          onChange={(value) => {
            setCapInput(value);
            if (capError) setCapError(null);
          }}
          onApply={applyDailyCap}
        />

        <Select
          label="Keep postings that cover"
          hint="How much of what a posting asks for the profile must cover to wait in the queue. One that lists no requirements is never drafted on its own."
          value={settings.covers}
          onChange={(event) => change({ covers: event.target.value as Covers })}
        >
          {COVERS.map((value) => (
            <option key={value} value={value}>
              {value === "any" ? "Any amount" : `${COVERS_LABELS[value]} of the requirements`.replace("All of them of the requirements", "All of the requirements")}
            </option>
          ))}
        </Select>
        <Select label="Postings scored per run" value={String(settings.maxScores)} onChange={(event) => change({ maxScores: Number(event.target.value) })}>
          {SCORE_COUNTS.map((count) => (
            <option key={count} value={count}>
              {count}
            </option>
          ))}
        </Select>
        <Select
          label="Drafts per run, at most"
          value={String(settings.maxDrafts)}
          disabled={!settings.autoDraft}
          hint={settings.autoDraft ? undefined : "Turn on Prepare drafts on its own first"}
          onChange={(event) => change({ maxDrafts: Number(event.target.value) })}
        >
          {DRAFT_COUNTS.map((count) => (
            <option key={count} value={count}>
              {count}
            </option>
          ))}
        </Select>
        <Toggle
          className="sm:col-span-2"
          label="Prepare drafts on its own"
          description={
            settings.autoDraft
              ? `For the best new postings of each run, up to ${plural(settings.maxDrafts, "draft", "drafts")}: a tailored resume and cover letter, waiting for your review.`
              : "Off. You choose which postings get a draft with Prepare draft."
          }
          checked={settings.autoDraft}
          onCheckedChange={(autoDraft) => change({ autoDraft })}
        />

        <div aria-live="polite" className="flex flex-col gap-1 border-t border-line pt-4 text-meta text-muted sm:col-span-2">
          <p>
            <strong className="font-medium text-ink">Next scheduled run:</strong>{" "}
            {settings.enabled ? (capProblem ? "Blocked (cap too low)" : (nextRun ?? "Updating...")) : "Off"}
          </p>
          <p>
            <strong className="font-medium text-ink">Estimated daily requests:</strong>{" "}
            {estimatedDailyRequests} {plural(estimatedDailyRequests, "request", "requests")}/day per portal (
            {enabledSearchCount} enabled {plural(enabledSearchCount, "search", "searches")} × {runsPerDay}{" "}
            {plural(runsPerDay, "run", "runs")}/day)
          </p>
        </div>
      </Card>

      {settings.scheduleMode === "interval" && settings.intervalMinutes < 60 && (
        <p role="note" className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
          Short intervals under 60 minutes can quickly use up JSearch or Adzuna free-tier quotas or trigger HTTP 429 rate limits.
        </p>
      )}

      {estimatedDailyRequests > settings.maxRequestsPerPortalPerDay && (
        <p role="note" className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
          This schedule needs about {estimatedDailyRequests} requests/day per portal, which exceeds your cap of {settings.maxRequestsPerPortalPerDay}. Runs will wait once the 24-hour cap is reached.
        </p>
      )}

      <p className="text-meta text-muted">
        One shared {settings.scheduleMode === "interval" ? `every-${formatAgentInterval(settings.intervalMinutes)} schedule` : "daily schedule"} for all enabled searches, in {timeZone}. Each search asks every portal switched on in Settings → Job search that covers its country for the first page (never the Bundesagentur für Arbeit), and what it finds lands in Positions. At most {settings.maxRequestsPerPortalPerDay} requests to each portal in any rolling 24 hours, including failed attempts. A run waits until the whole batch fits. Across all searches, each run scores up to {plural(settings.maxScores, "posting", "postings")}
        {settings.autoDraft ? ` and prepares up to ${plural(settings.maxDrafts, "draft", "drafts")}` : ""}. Scoring uses the provider in Settings → Scoring; drafts use your AI provider. Both receive your profile; the portals only get the search.
      </p>
    </>
  );
}

/** Numeric field with an inline Apply button aligned to the input row regardless of hint/error height. */
function NumberWithApplyField({
  label,
  min,
  max,
  value,
  hint,
  error,
  applyLabel,
  onChange,
  onApply,
}: {
  label: string;
  min: number;
  max: number;
  value: string;
  hint: string;
  error?: string;
  applyLabel: string;
  onChange: (value: string) => void;
  onApply: () => void;
}) {
  const field = useField({ hint, error });
  return (
    <FieldShell {...field} label={label} hint={hint} error={error}>
      <div className="flex items-center gap-2">
        <input
          {...field.controlProps}
          type="number"
          min={min}
          max={max}
          step={1}
          value={value}
          className={cn(controlClassName, "h-10 flex-1 px-3")}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onApply();
            }
          }}
        />
        <Button type="button" variant="secondary" size="sm" className="h-10 shrink-0" aria-label={applyLabel} onClick={onApply}>
          Apply
        </Button>
      </div>
    </FieldShell>
  );
}

/** What the agent still needs, with a link to the section that sets it up. */
function SetupNote({ before, section, after }: { before: string; section: SettingsSectionId; after: string }) {
  return (
    <p role="note" className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
      {before}
      <Link href={settingsSectionHref(section)} className="font-medium text-warning underline underline-offset-2">
        Settings → {SETTINGS_SECTIONS.find((entry) => entry.id === section)?.label}
      </Link>
      {after}
    </p>
  );
}
