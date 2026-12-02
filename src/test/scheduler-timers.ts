import { vi } from "vitest";

// The budget wake-up is armed in src/lib/agent/schedule.ts. A spy on every
// setTimeout also sees the Postgres pool's idle timeout: @prisma/adapter-pg's
// pg-pool calls setTimeout(fn, 10000) from BoundPool._release on each
// connection return (idleTimeoutMillis defaults to 10s, min pool size is 0).
// SQLite has no such timer, which is why this assertion passed there and
// failed under CI's Postgres coverage run. The first caller outside this
// spy decides: schedule.ts is the wake-up, anything else (pg-pool, Prisma's
// transaction timers) is not. Walking past node_modules would follow an
// async stack back into the scheduler and count the driver's timer as ours.

const SCHEDULER_FRAME = /[\\/]agent[\\/]schedule\.ts(?:\?[^:)]*)?:\d+/;

function callerIsScheduler(stack: string): boolean {
  for (const frame of stack.split(/\r?\n/)) {
    const line = frame.trim();
    if (!line.startsWith("at ") || isSpyFrame(line)) continue;
    return SCHEDULER_FRAME.test(line);
  }
  return false;
}

function isSpyFrame(frame: string): boolean {
  return frame.includes("scheduler-timers.ts") || frame.includes("node_modules/vitest") || frame.includes("node_modules\\vitest") || frame.includes("node:internal");
}

/** Records setTimeout delays armed by the agent scheduler, and clears every timer the spy saw. */
export function watchSchedulerWakeups() {
  const original = globalThis.setTimeout;
  const delays: number[] = [];
  const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
    if (typeof delay === "number" && callerIsScheduler(new Error().stack ?? "")) delays.push(delay);
    return original(callback, delay as number, ...(args as never[]));
  }) as unknown as typeof setTimeout);
  return {
    delays: () => delays,
    stop() {
      for (const result of timer.mock.results) if (result.type === "return") clearTimeout(result.value);
      timer.mockRestore();
    },
  };
}
