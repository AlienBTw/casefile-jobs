import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentRun } from "@/lib/settings";
import { saveSettings } from "@/lib/settings-data";
import { EMPTY_QUERY } from "@/lib/job-search/search";
import { createTestClient, resetDatabase } from "@/test/db";
import { watchSchedulerWakeups } from "@/test/scheduler-timers";

import { checkAgentSchedule, nextAgentRun, resetInterruptedDrafts, scheduledRunDue, startDueRun } from "./schedule";
import { nextSourceBudgetAt, runLimitProblem } from "./runs";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const zone = vi.hoisted(() => ({ value: "Europe/Berlin" }));
// The job search settings read the environment (E22-8: the budget counts each portal's requests).
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "a".repeat(32) } }));
vi.mock("@/lib/time-zone", () => ({ lastKnownTimeZone: async () => zone.value }));
vi.mock("@/lib/jobs/runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jobs/runner")>()),
  startJob: vi.fn(async () => "agent-job"),
}));

const prisma = () => db.client!;
const run = (at: string, manual = false): AgentRun => ({ at, manual, message: null });

beforeEach(async () => {
  zone.value = "Europe/Berlin";
  await resetDatabase(prisma());
});
afterAll(() => prisma().$disconnect());

describe("when the daily run is due (E16-4)", () => {
  it("reads the hour and the day in the user's time zone, not the server's", () => {
    // 05:30 UTC is 07:30 in Berlin: due at 7 there, though UTC hasn't reached 7.
    expect(scheduledRunDue(new Date("2026-10-20T05:30:00Z"), 7, "Europe/Berlin", [])).toBe(true);
    expect(scheduledRunDue(new Date("2026-10-20T04:30:00Z"), 7, "Europe/Berlin", [])).toBe(false);
    expect(scheduledRunDue(new Date("2026-10-20T05:30:00Z"), 7, "UTC", [])).toBe(false);
    // Kolkata is UTC+5:30, with no daylight saving.
    expect(scheduledRunDue(new Date("2026-10-20T01:30:00Z"), 7, "Asia/Kolkata", [])).toBe(true);
    expect(scheduledRunDue(new Date("2026-10-20T01:29:00Z"), 7, "Asia/Kolkata", [])).toBe(false);
  });

  it("runs once a day: any run that day in the user's zone, scheduled or not, counts", () => {
    // 23:30 UTC on the 19th is 01:30 on the 20th in Berlin.
    expect(scheduledRunDue(new Date("2026-10-20T06:00:00Z"), 7, "Europe/Berlin", [run("2026-10-19T23:30:00Z", true)])).toBe(false);
    expect(scheduledRunDue(new Date("2026-10-20T06:00:00Z"), 7, "UTC", [run("2026-10-19T23:30:00Z", true)])).toBe(false);
    expect(scheduledRunDue(new Date("2026-10-20T07:00:00Z"), 7, "UTC", [run("2026-10-19T23:30:00Z", true)])).toBe(true);
  });

  it("keeps the hour across daylight saving changes", () => {
    // Berlin leaves summer time on 25 October 2026: 07:00 is 05:00 UTC the day before, 06:00 UTC that day.
    const ranSaturday = [run("2026-10-24T05:00:00Z")];
    expect(nextAgentRun(new Date("2026-10-24T09:00:00Z"), 7, "Europe/Berlin", ranSaturday)?.toISOString()).toBe("2026-10-25T06:00:00.000Z");
    // New York leaves it on 1 November 2026.
    const ranOn31st = [run("2026-10-31T11:00:00Z")];
    expect(nextAgentRun(new Date("2026-10-31T15:00:00Z"), 7, "America/New_York", ranOn31st)?.toISOString()).toBe("2026-11-01T12:00:00.000Z");
    // And Berlin goes back to summer time on 28 March 2027.
    expect(nextAgentRun(new Date("2027-03-27T10:00:00Z"), 7, "Europe/Berlin", [run("2027-03-27T06:00:00Z")])?.toISOString()).toBe("2027-03-28T05:00:00.000Z");
  });

  it("says the next run is today's while it's still to come, and soon when it's overdue", () => {
    expect(nextAgentRun(new Date("2026-10-20T03:00:00Z"), 7, "Europe/Berlin", [])?.toISOString()).toBe("2026-10-20T05:00:00.000Z");
    expect(nextAgentRun(new Date("2026-10-20T05:07:01Z"), 7, "Europe/Berlin", [])?.toISOString()).toBe("2026-10-20T05:08:00.000Z");
  });
});

describe("interval schedule mode (JH5-F2)", () => {
  const hourly = { mode: "interval" as const, hour: 7, intervalMinutes: 60, maxRequestsPerPortalPerDay: 24 };

  it("is due immediately with no prior run and then after the configured interval", () => {
    const t0 = new Date("2026-10-20T08:00:00Z");
    expect(scheduledRunDue(t0, hourly, "Europe/Berlin", [])).toBe(true);
    expect(scheduledRunDue(new Date("2026-10-20T08:59:59Z"), hourly, "Europe/Berlin", [run("2026-10-20T08:00:00Z")])).toBe(false);
    expect(scheduledRunDue(new Date("2026-10-20T09:00:00Z"), hourly, "Europe/Berlin", [run("2026-10-20T08:00:00Z")])).toBe(true);
    expect(nextAgentRun(new Date("2026-10-20T08:15:00Z"), hourly, "Europe/Berlin", [run("2026-10-20T08:00:00Z")])?.toISOString()).toBe("2026-10-20T09:00:00.000Z");
  });

  it("preserves exact elapsed interval across DST fall-back and spring-forward transitions", () => {
    // Europe/Berlin falls back at 2026-10-25T01:00:00Z (03:00 CEST -> 02:00 CET).
    const beforeFallBack = [run("2026-10-25T00:30:00Z")];
    expect(nextAgentRun(new Date("2026-10-25T00:45:00Z"), hourly, "Europe/Berlin", beforeFallBack)?.toISOString()).toBe("2026-10-25T01:30:00.000Z");
    expect(scheduledRunDue(new Date("2026-10-25T01:30:00Z"), hourly, "Europe/Berlin", beforeFallBack)).toBe(true);

    // Europe/Berlin springs forward at 2027-03-28T01:00:00Z (02:00 CET -> 03:00 CEST).
    const beforeSpringForward = [run("2027-03-28T00:30:00Z")];
    expect(nextAgentRun(new Date("2027-03-28T00:45:00Z"), hourly, "Europe/Berlin", beforeSpringForward)?.toISOString()).toBe("2027-03-28T01:30:00.000Z");
    expect(scheduledRunDue(new Date("2027-03-28T01:30:00Z"), hourly, "Europe/Berlin", beforeSpringForward)).toBe(true);
  });

  it("defers interval runs when the rolling per-portal cap is reached", () => {
    const capped = { mode: "interval" as const, hour: 7, intervalMinutes: 60, maxRequestsPerPortalPerDay: 2 };
    const runs = [run("2026-10-20T09:00:00Z"), run("2026-10-20T08:00:00Z")];
    expect(nextAgentRun(new Date("2026-10-20T10:00:00Z"), capped, "UTC", runs, ["JSEARCH"])?.toISOString()).toBe("2026-10-21T08:00:00.000Z");
  });
});

describe("the limits (E16-4)", () => {
  const now = new Date("2026-10-20T12:00:00Z");

  it("lets Run now go 5 minutes after the previous run of either kind", () => {
    expect(runLimitProblem([], now, { manual: true })).toBeNull();
    expect(runLimitProblem([run("2026-10-20T11:57:00Z")], now, { manual: true })).toBe("The agent ran less than 5 minutes ago. Try again in 2 minutes.");
    expect(runLimitProblem([run("2026-10-20T11:54:00Z", true)], now, { manual: true })).toBeNull();
    // A scheduled run only minds the rolling portal cap.
    expect(runLimitProblem([run("2026-10-20T11:57:00Z")], now, { manual: false })).toBeNull();
  });

  it("allows up to maxRequestsPerDay requests to a portal in any 24 hours", () => {
    const three = [run("2026-10-20T11:00:00Z"), run("2026-10-20T08:00:00Z"), run("2026-10-19T13:00:00Z")];
    const one = { manual: false, slots: ["JSEARCH"], maxRequestsPerDay: 3 };
    expect(runLimitProblem(three, now, one)).toBe("The agent needs 1 request to JSearch this run, but may send each portal only 3 in 24 hours. Next eligible: Tue 20 Oct, 13:00 (UTC).");
    expect(runLimitProblem(three, new Date("2026-10-20T13:00:01Z"), one)).toBeNull();
    expect(runLimitProblem(three.slice(0, 2), now, one)).toBeNull();
  });
});

describe("the schedule (E16-4)", () => {
  it("starts the day's run when it's due and the agent is on, once", async () => {
    const { startJob } = await import("@/lib/jobs/runner");
    const due = new Date("2026-10-20T06:00:00Z");
    expect(await startDueRun(due)).toBeNull();
    await saveSettings({ agentEnabled: true, portals: { FREEHIRE: { on: true, fields: {}, acceptedAt: null } } });
    await prisma().agentSearch.create({ data: { name: "Designer", query: { ...EMPTY_QUERY, keywords: "Designer", country: "nl" } } });
    expect(await startDueRun(due)).toBe("agent-job");
    expect(startJob).toHaveBeenCalledWith(expect.objectContaining({ type: "agent-scan" }), { manual: false }, { key: "agent" });

    // Not while one is queued or running, nor before the hour, nor after today's.
    vi.mocked(startJob).mockClear();
    await prisma().job.create({ data: { type: "agent-scan", key: "agent", status: "RUNNING", input: { manual: false } } });
    expect(await startDueRun(due)).toBeNull();
    await prisma().job.deleteMany();
    expect(await startDueRun(new Date("2026-10-20T04:00:00Z"))).toBeNull();
    await saveSettings({ agentRuns: [run("2026-10-20T05:00:00Z")] });
    expect(await startDueRun(due)).toBeNull();
    expect(startJob).not.toHaveBeenCalled();
  });

  it("runs 4+ times within 24 hours when hourly interval mode is configured", async () => {
    const { startJob } = await import("@/lib/jobs/runner");
    vi.mocked(startJob).mockClear();
    await saveSettings({
      agentEnabled: true,
      agentScheduleMode: "interval",
      agentIntervalMinutes: 60,
      agentMaxRequestsPerPortalPerDay: 24,
      portals: { FREEHIRE: { on: true, fields: {}, acceptedAt: null } },
    });
    await prisma().agentSearch.create({ data: { name: "Designer", query: { ...EMPTY_QUERY, keywords: "Designer", country: "nl" } } });

    const start = new Date("2026-10-20T08:00:00Z");
    const recorded: AgentRun[] = [];
    for (let hour = 0; hour < 5; hour++) {
      const tick = new Date(start.getTime() + hour * 60 * 60 * 1000);
      expect(await startDueRun(tick)).toBe("agent-job");
      recorded.unshift({ at: tick.toISOString(), manual: false, message: "Done", sourceRequests: 1, sourceRequestAts: [tick.toISOString()], sourceRequestPortals: ["FREEHIRE"] });
      await saveSettings({ agentRuns: recorded });
    }
    expect(startJob).toHaveBeenCalledTimes(5);
  });

  it("does not schedule a run when the enabled batch exceeds the daily portal cap", async () => {
    const due = new Date("2026-10-20T06:00:00Z");
    const over = ["FREEHIRE", "FREEHIRE"];
    const blocked = { mode: "daily" as const, hour: 7, intervalMinutes: 60, maxRequestsPerPortalPerDay: 1 };
    expect(nextSourceBudgetAt([], due, over, 1)).toBeNull();
    expect(nextAgentRun(due, blocked, "Europe/Berlin", [], over)).toBeNull();
    expect(nextAgentRun(due, { ...blocked, mode: "interval" }, "Europe/Berlin", [], over)).toBeNull();

    await saveSettings({
      agentEnabled: true,
      agentHour: 7,
      agentMaxRequestsPerPortalPerDay: 1,
      portals: { FREEHIRE: { on: true, fields: {}, acceptedAt: null } },
    });
    await prisma().agentSearch.create({ data: { name: "One", query: { ...EMPTY_QUERY, keywords: "Designer", country: "nl" }, sort: 0, enabled: true } });
    await prisma().agentSearch.create({ data: { name: "Two", query: { ...EMPTY_QUERY, keywords: "Writer", country: "nl" }, sort: 1, enabled: true } });
    const { startJob } = await import("@/lib/jobs/runner");
    vi.mocked(startJob).mockClear();
    // 08:00 in Berlin, after the daily hour, so the cap branch runs at any wall-clock time. Only Date is faked; the driver still uses real timers.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(due);
    const timer = watchSchedulerWakeups();
    try {
      expect(scheduledRunDue(new Date(), blocked, "Europe/Berlin", [])).toBe(true);
      expect(nextSourceBudgetAt([], new Date(), over, 1)).toBeNull();
      expect(nextAgentRun(new Date(), blocked, "Europe/Berlin", [], over)).toBeNull();
      expect(await startDueRun(due)).toBeNull();
      await checkAgentSchedule();
      expect(startJob).not.toHaveBeenCalled();
      // The driver's 10s idle timers still fire; the scheduler must not arm its own wake-up.
      expect(timer.delays()).toEqual([]);
    } finally {
      timer.stop();
      vi.useRealTimers();
    }
  });

  it("sends drafts a restart interrupted back to the queue, saying so", async () => {
    await prisma().agentCandidate.create({ data: { source: "JSEARCH", externalId: "job-1", dedupeKey: "k1", status: "DRAFTING" } });
    await prisma().agentCandidate.create({ data: { source: "JSEARCH", externalId: "job-2", dedupeKey: "k2", status: "DRAFTED" } });
    expect(await resetInterruptedDrafts()).toBe(1);
    expect(await prisma().agentCandidate.findMany({ orderBy: { externalId: "asc" }, select: { status: true, error: true } })).toEqual([
      { status: "SCORED", error: "Drafting was interrupted. Try again." },
      { status: "DRAFTED", error: null },
    ]);
  });
});
