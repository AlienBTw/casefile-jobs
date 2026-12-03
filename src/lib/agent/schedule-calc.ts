import "server-only";

import { addDays, dayOf } from "@/lib/calendar-view";
import { zonedTime } from "@/lib/google/slots";
import type { AgentRun } from "@/lib/settings";

import {
  AGENT_DEFAULT_SOURCE_REQUESTS_PER_DAY,
  AGENT_INTERVAL_DEFAULT_MINUTES,
  type AgentScheduleMode,
} from "./limits";
import { nextSourceBudgetAt } from "./runs";

/** Scheduler poll interval: 1 minute keeps interval schedules responsive without heavy DB load. */
export const AGENT_SCHEDULE_POLL_MS = 60 * 1000;

export type AgentScheduleConfig = {
  mode: AgentScheduleMode;
  hour: number;
  intervalMinutes: number;
  maxRequestsPerPortalPerDay?: number;
};

const normalizeSchedule = (schedule: number | AgentScheduleConfig): AgentScheduleConfig =>
  typeof schedule === "number"
    ? { mode: "daily", hour: schedule, intervalMinutes: AGENT_INTERVAL_DEFAULT_MINUTES }
    : schedule;

/** The moment the run is due on `day`, at `hour` in `timeZone`. */
const dueOn = (day: string, hour: number, timeZone: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return zonedTime(year, month, date, hour, 0, timeZone);
};

/** Whether a run, of either kind, happened on `now`'s day in `timeZone`. */
const ranToday = (runs: readonly AgentRun[], now: Date, timeZone: string) =>
  runs.some((run) => dayOf(new Date(run.at), timeZone) === dayOf(now, timeZone));

/** Most recent run timestamp in ms, or null when no runs have been recorded. */
const lastRunMs = (runs: readonly AgentRun[]): number | null => {
  if (runs.length === 0) return null;
  let latest = -Infinity;
  for (const run of runs) {
    const ms = Date.parse(run.at);
    if (Number.isFinite(ms) && ms > latest) latest = ms;
  }
  return Number.isFinite(latest) ? latest : null;
};

const nextPollTick = (now: Date) => new Date(Math.ceil(now.getTime() / AGENT_SCHEDULE_POLL_MS) * AGENT_SCHEDULE_POLL_MS);

/** Whether a scheduled run should start now under `daily` or `interval` mode. */
export function scheduledRunDue(
  now: Date,
  schedule: number | AgentScheduleConfig,
  timeZone: string,
  runs: readonly AgentRun[],
): boolean {
  const config = normalizeSchedule(schedule);
  if (config.mode === "interval") {
    const last = lastRunMs(runs);
    if (last === null) return true;
    return now.getTime() >= last + config.intervalMinutes * 60_000;
  }
  return now >= dueOn(dayOf(now, timeZone), config.hour, timeZone) && !ranToday(runs, now, timeZone);
}

/**
 * Next scheduled run time, deferred until the whole enabled-search batch fits
 * the rolling per-portal budget. Null when the batch can never fit the daily
 * cap: waiting will not free a slot, so callers must not show an imminent run.
 * Daily mode uses `zonedTime` across DST transitions; interval mode adds
 * elapsed UTC milliseconds so DST shifts never stretch or skip an interval.
 */
export function nextAgentRun(
  now: Date,
  schedule: number | AgentScheduleConfig,
  timeZone: string,
  runs: readonly AgentRun[],
  slots: readonly string[] = [],
): Date | null {
  const config = normalizeSchedule(schedule);
  const maxRequestsPerDay = config.maxRequestsPerPortalPerDay ?? AGENT_DEFAULT_SOURCE_REQUESTS_PER_DAY;
  const eligibleAt = (at: Date) => nextSourceBudgetAt(runs, at, slots, maxRequestsPerDay);

  if (config.mode === "interval") {
    const last = lastRunMs(runs);
    const due = last === null ? now : new Date(last + config.intervalMinutes * 60_000);
    if (due <= now) {
      const eligible = eligibleAt(now);
      if (eligible === null) return null;
      return eligible > now ? eligible : nextPollTick(now);
    }
    const eligible = eligibleAt(due);
    if (eligible === null) return null;
    return new Date(Math.max(due.getTime(), eligible.getTime()));
  }

  const today = dayOf(now, timeZone);
  if (!ranToday(runs, now, timeZone)) {
    const due = dueOn(today, config.hour, timeZone);
    const eligible = eligibleAt(now);
    if (eligible === null) return null;
    if (eligible > now) return new Date(Math.max(due.getTime(), eligible.getTime()));
    return due > now ? due : nextPollTick(now);
  }
  const due = dueOn(addDays(today, 1), config.hour, timeZone);
  const eligible = eligibleAt(due);
  if (eligible === null) return null;
  return new Date(Math.max(due.getTime(), eligible.getTime()));
}
