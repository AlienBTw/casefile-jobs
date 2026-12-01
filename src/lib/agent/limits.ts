/** Browser-safe product limits shared by the engine and management UI. */
export const MAX_AGENT_SEARCHES = 3;
/** Default requests to each portal in a rolling 24 hours (E22-8: per portal, not in total). */
export const AGENT_DEFAULT_SOURCE_REQUESTS_PER_DAY = 24;
/** Minimum and maximum configurable per-portal daily request caps. */
export const AGENT_PORTAL_DAILY_CAP_MIN = 1;
export const AGENT_PORTAL_DAILY_CAP_MAX = 144;
/** Slots one run can reserve: three searches on every portal it may ask. */
export const AGENT_MAX_SLOTS_PER_RUN = 60;

export const AGENT_SCHEDULE_MODES = ["daily", "interval"] as const;
export type AgentScheduleMode = (typeof AGENT_SCHEDULE_MODES)[number];

/** Preset interval options in minutes (1h, 2h, 4h, 6h, 12h). */
export const AGENT_INTERVAL_PRESETS = [60, 120, 240, 360, 720] as const;
export const AGENT_INTERVAL_MIN_MINUTES = 30;
export const AGENT_INTERVAL_MAX_MINUTES = 1440;
export const AGENT_INTERVAL_DEFAULT_MINUTES = 60;

/** Short anti-double-click cooldown for manual "Run all now" clicks, in minutes. */
export const AGENT_MANUAL_COOLDOWN_MINUTES = 5;

const MINUTES_PER_DAY = 1440;

/** Human-readable interval label, e.g. "1 hour", "30 minutes", "90 minutes". */
export function formatAgentInterval(minutes: number): string {
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

/** Estimated scheduled runs in 24 hours for the given schedule settings. */
export function runsPerDayForSchedule(mode: AgentScheduleMode, intervalMinutes: number): number {
  if (mode === "daily") return 1;
  return Math.max(1, Math.floor(MINUTES_PER_DAY / Math.max(AGENT_INTERVAL_MIN_MINUTES, intervalMinutes)));
}

/** Estimated portal requests per day for each enabled portal. */
export function estimateDailyRequestsPerPortal(enabledSearchCount: number, mode: AgentScheduleMode, intervalMinutes: number): number {
  return Math.max(0, enabledSearchCount) * runsPerDayForSchedule(mode, intervalMinutes);
}
