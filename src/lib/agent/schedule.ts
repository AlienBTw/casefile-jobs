import "server-only";

import { AgentCandidateStatus } from "@/generated/prisma/enums";
import { findUnfinishedJobs, startJob } from "@/lib/jobs/runner";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import type { SettingsData } from "@/lib/settings";
import { loadSettings } from "@/lib/settings-data";
import { lastKnownTimeZone } from "@/lib/time-zone";

import { AGENT_JOB_KEY, agentScanJob } from "./jobs";
import { agentSlots } from "./run";
import { nextSourceBudgetAt, runLimitProblem } from "./runs";
import {
  AGENT_SCHEDULE_POLL_MS,
  nextAgentRun,
  scheduledRunDue,
  type AgentScheduleConfig,
} from "./schedule-calc";

export { nextAgentRun, scheduledRunDue, type AgentScheduleConfig };

// The job agent's schedule (E16-4, JH5-F2): a timer in this process, like the
// nightly backups and the inbox check, so it's only right with one instance.
// Every minute it checks whether the configured daily or interval run is due
// in the user's time zone, not the server's (usually UTC in Docker).

const EVERY_MS = AGENT_SCHEDULE_POLL_MS;

export const scheduleConfigOf = (
  settings: Pick<SettingsData, "agentScheduleMode" | "agentHour" | "agentIntervalMinutes" | "agentMaxRequestsPerPortalPerDay">,
): AgentScheduleConfig => ({
  mode: settings.agentScheduleMode,
  hour: settings.agentHour,
  intervalMinutes: settings.agentIntervalMinutes,
  maxRequestsPerPortalPerDay: settings.agentMaxRequestsPerPortalPerDay,
});

/** Starts the scheduled run when it's due and none is queued or running. */
export async function startDueRun(now = new Date()): Promise<string | null> {
  const settings = await loadSettings();
  if (!settings.agentEnabled) return null;
  const schedule = scheduleConfigOf(settings);
  if (!scheduledRunDue(now, schedule, await lastKnownTimeZone(), settings.agentRuns)) return null;
  const slots = await agentSlots();
  if (
    slots.length === 0 ||
    runLimitProblem(settings.agentRuns, now, {
      manual: false,
      slots,
      maxRequestsPerDay: settings.agentMaxRequestsPerPortalPerDay,
    })
  ) {
    return null;
  }
  if ((await findUnfinishedJobs(AGENT_JOB_KEY)).length > 0) return null;
  return startJob(agentScanJob, { manual: false }, { key: AGENT_JOB_KEY });
}

/** After a restart, a candidate left DRAFTING has no job to finish it. */
export async function resetInterruptedDrafts(): Promise<number> {
  const { count } = await prisma.agentCandidate.updateMany({
    where: { status: AgentCandidateStatus.DRAFTING },
    data: { status: AgentCandidateStatus.SCORED, error: "Drafting was interrupted. Try again." },
  });
  return count;
}

const globalForAgent = globalThis as unknown as {
  agentTimer?: ReturnType<typeof setInterval>;
  agentBudgetTimer?: ReturnType<typeof setTimeout>;
};

/** Wake at quota expiry too: a run starting seconds after yesterday's tick
 * must not push every subsequent run another tick later.
 */
export async function checkAgentSchedule(): Promise<void> {
  await startDueRun();
  if (globalForAgent.agentBudgetTimer) clearTimeout(globalForAgent.agentBudgetTimer);
  globalForAgent.agentBudgetTimer = undefined;
  const now = new Date();
  const settings = await loadSettings();
  if (!settings.agentEnabled || !scheduledRunDue(now, scheduleConfigOf(settings), await lastKnownTimeZone(), settings.agentRuns)) return;
  // A batch that can never fit the cap has no expiry to wake for. The minute
  // poll still notices once the user raises the cap or disables a search.
  const eligible = nextSourceBudgetAt(settings.agentRuns, now, await agentSlots(), settings.agentMaxRequestsPerPortalPerDay);
  if (eligible === null) return;
  const wait = eligible.getTime() - now.getTime();
  if (wait > 0 && wait <= EVERY_MS) {
    globalForAgent.agentBudgetTimer = setTimeout(
      () => void checkAgentSchedule().catch((error: unknown) => logServerError("job agent schedule", error)),
      wait,
    );
    globalForAgent.agentBudgetTimer.unref?.();
  }
}

/** Starts the timer, once per process (dev reloads keep the one they have). */
export function startAgentSchedule(): void {
  if (globalForAgent.agentTimer) return;
  void resetInterruptedDrafts().catch((error: unknown) => logServerError("job agent", error));
  const check = () => void checkAgentSchedule().catch((error: unknown) => logServerError("job agent schedule", error));
  globalForAgent.agentTimer = setInterval(check, EVERY_MS);
  // Don't keep the process alive just for this.
  globalForAgent.agentTimer.unref?.();
  check();
}
