import { describe, expect, it, vi } from "vitest";

import { AiProvider } from "@/generated/prisma/enums";
import { AiError } from "@/lib/ai/errors";
import { runConcurrentQueue, withConcurrencyGate } from "@/lib/ai/batch/local-queue";
import { clampConcurrency, resolveBatchPlan } from "@/lib/ai/batch/types";

describe("runConcurrentQueue", () => {
  it("retries only the save when saving a result fails, counting the item once", async () => {
    let runs = 0;
    let saves = 0;
    const onItemFailure = vi.fn();

    const summary = await runConcurrentQueue([{ itemKey: "a", data: 1 }], {
      concurrency: 1,
      baseDelayMs: 1,
      runItem: async () => ++runs,
      onItemSuccess: () => {
        if (++saves === 1) throw new AiError("busy", "Database is busy.");
      },
      onItemFailure,
    });

    expect({ runs, saves }).toEqual({ runs: 1, saves: 2 });
    expect(summary).toEqual({ total: 1, succeeded: 1, failed: 0, cancelled: 0 });
    expect(onItemFailure).not.toHaveBeenCalled();
  });

  it("marks the item failed, not also succeeded, when saving keeps failing", async () => {
    const runItem = vi.fn(async () => "paid");
    const onItemSuccess = vi.fn(() => {
      throw new Error("disk full");
    });
    const onItemFailure = vi.fn();

    const summary = await runConcurrentQueue([{ itemKey: "a", data: 1 }], { concurrency: 1, maxAttempts: 3, baseDelayMs: 1, runItem, onItemSuccess, onItemFailure });

    expect(runItem).toHaveBeenCalledTimes(1);
    expect(onItemSuccess).toHaveBeenCalledTimes(3);
    expect(onItemFailure).toHaveBeenCalledTimes(1);
    expect(summary).toEqual({ total: 1, succeeded: 0, failed: 1, cancelled: 0 });
  });

  it("stops retrying a save once the run is aborted", async () => {
    const controller = new AbortController();
    const onItemSuccess = vi.fn(() => {
      setTimeout(() => controller.abort(), 5);
      throw new Error("locked");
    });
    const onItemCancel = vi.fn();

    const summary = await runConcurrentQueue([{ itemKey: "a", data: 1 }], {
      concurrency: 1,
      baseDelayMs: 60_000,
      signal: controller.signal,
      runItem: async () => "paid",
      onItemSuccess,
      onItemCancel,
    });

    expect(onItemSuccess).toHaveBeenCalledTimes(1);
    expect(onItemCancel).toHaveBeenCalledTimes(1);
    expect(summary).toEqual({ total: 1, succeeded: 0, failed: 0, cancelled: 1 });
  });

  it("never exceeds the configured concurrency (e.g. 1 for Ollama)", async () => {
    let active = 0;
    let maxActive = 0;
    const items = [1, 2, 3, 4, 5].map((n) => ({ itemKey: `k-${n}`, data: n }));

    const summary = await runConcurrentQueue(items, {
      concurrency: 1,
      baseDelayMs: 1,
      runItem: async (n) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
        return n * 2;
      },
    });

    expect(maxActive).toBe(1);
    expect(summary).toEqual({ total: 5, succeeded: 5, failed: 0, cancelled: 0 });
  });

  it("caps parallel workers at configured concurrency > 1", async () => {
    let active = 0;
    let maxActive = 0;
    const items = [1, 2, 3, 4, 5, 6].map((n) => ({ itemKey: `k-${n}`, data: n }));

    const summary = await runConcurrentQueue(items, {
      concurrency: 2,
      baseDelayMs: 1,
      runItem: async (n) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 15));
        active--;
        return n;
      },
    });

    expect(maxActive).toBeLessThanOrEqual(2);
    expect(maxActive).toBe(2);
    expect(summary).toEqual({ total: 6, succeeded: 6, failed: 0, cancelled: 0 });
  });

  it("retries transient 429/timeout failures with backoff and preserves partial successes", async () => {
    const attempts = new Map<string, number>();
    const succeeded: string[] = [];
    const failed: { key: string; error: string }[] = [];

    const summary = await runConcurrentQueue(
      [
        { itemKey: "ok", data: "ok" },
        { itemKey: "flaky", data: "flaky" },
        { itemKey: "bad-config", data: "bad-config" },
      ],
      {
        concurrency: 2,
        maxAttempts: 3,
        baseDelayMs: 5,
        runItem: async (key) => {
          const count = (attempts.get(key) ?? 0) + 1;
          attempts.set(key, count);
          if (key === "flaky" && count < 3) {
            throw AiError.of("rate-limited", "429");
          }
          if (key === "bad-config") {
            throw AiError.config("Missing API key.");
          }
          return key;
        },
        onItemSuccess: (key) => {
          succeeded.push(key);
        },
        onItemFailure: (key, error) => {
          failed.push({ key, error });
        },
      },
    );

    expect(attempts.get("flaky")).toBe(3);
    expect(attempts.get("bad-config")).toBe(1);
    expect(succeeded).toContain("ok");
    expect(succeeded).toContain("flaky");
    expect(failed).toEqual([{ key: "bad-config", error: "Missing API key." }]);
    expect(summary).toEqual({ total: 3, succeeded: 2, failed: 1, cancelled: 0 });
  });

  it("deduplicates by itemKey so the same item is never sent twice", async () => {
    const sent: string[] = [];
    const summary = await runConcurrentQueue(
      [
        { itemKey: "dup-1", data: "first" },
        { itemKey: "dup-1", data: "second" },
        { itemKey: "unique-2", data: "third" },
      ],
      {
        concurrency: 2,
        baseDelayMs: 1,
        runItem: async (val) => {
          sent.push(val);
          return val;
        },
      },
    );

    expect(sent).toEqual(["first", "third"]);
    expect(summary.total).toBe(2);
    expect(summary.succeeded).toBe(2);
  });

  it("cancels cleanly via AbortSignal and marks remaining items cancelled", async () => {
    const controller = new AbortController();
    const cancelled: string[] = [];
    const items = [1, 2, 3, 4].map((n) => ({ itemKey: `c-${n}`, data: n }));

    const summary = await runConcurrentQueue(items, {
      concurrency: 1,
      baseDelayMs: 1,
      signal: controller.signal,
      runItem: async (n) => {
        if (n === 2) controller.abort();
        if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
        return n;
      },
      onItemCancel: (key) => {
        cancelled.push(key);
      },
    });

    expect(summary.succeeded).toBe(1);
    expect(summary.cancelled).toBe(3);
    expect(cancelled).toEqual(["c-2", "c-3", "c-4"]);
  });

  it("enforces poolKey concurrency limit across overlapping queue runs", async () => {
    let active = 0;
    let peak = 0;
    const run = (prefix: string) =>
      runConcurrentQueue(
        [1, 2, 3].map((n) => ({ itemKey: `${prefix}-${n}`, data: n })),
        {
          concurrency: 1,
          poolKey: "test-local-pool",
          baseDelayMs: 1,
          runItem: async (n) => {
            active++;
            peak = Math.max(peak, active);
            await new Promise((r) => setTimeout(r, 15));
            active--;
            return n;
          },
        },
      );

    const [a, b] = await Promise.all([run("a"), run("b")]);
    expect(a.succeeded).toBe(3);
    expect(b.succeeded).toBe(3);
    expect(peak).toBe(1);
  });

  it("caps overlapping runConcurrentQueue stress runs at concurrency 1 and 2", async () => {
    for (const concurrency of [1, 2]) {
      let active = 0;
      let peak = 0;
      const poolKey = `stress-pool-${concurrency}-${Date.now()}`;
      const runs = Array.from({ length: 4 }, (_, batchIdx) =>
        runConcurrentQueue(
          Array.from({ length: 6 }, (__, itemIdx) => ({
            itemKey: `b-${batchIdx}-i-${itemIdx}`,
            data: itemIdx,
          })),
          {
            concurrency,
            poolKey,
            baseDelayMs: 1,
            runItem: async (n) => {
              active++;
              peak = Math.max(peak, active);
              await new Promise((r) => setTimeout(r, 3));
              active--;
              return n;
            },
          },
        ),
      );

      const summaries = await Promise.all(runs);
      expect(peak).toBeLessThanOrEqual(concurrency);
      expect(peak).toBe(concurrency);
      for (const s of summaries) {
        expect(s).toEqual({ total: 6, succeeded: 6, failed: 0, cancelled: 0 });
      }
    }
  });
});

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type PoolSnapshot = { active: number; waking: number; waiters: unknown[] };

function poolSnapshot(poolKey: string): PoolSnapshot | undefined {
  const pools = (globalThis as unknown as { aiBatchQueuePools?: Map<string, PoolSnapshot> }).aiBatchQueuePools;
  return pools?.get(poolKey);
}

function openSignal(): AbortSignal {
  return new AbortController().signal;
}

/**
 * Thenable adopted by `await`. `finish` resolves it and can queue work that
 * runs after the gate's `finally` (slot released, waiter woken) and before
 * the woken waiter's continuation.
 */
function releaseThenable(setup: (finish: () => void) => void): Promise<void> {
  return {
    then(onFulfilled?: (value: void) => void) {
      setup(() => {
        onFulfilled?.();
      });
    },
  } as Promise<void>;
}

async function untilAdopted(ready: () => boolean): Promise<void> {
  for (let tick = 0; tick < 8 && !ready(); tick++) await Promise.resolve();
  if (!ready()) throw new Error("release thenable was not adopted");
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout: ${label}`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

describe("withConcurrencyGate", () => {
  it("never exceeds limit when a newcomer arrives after release and before the woken waiter resumes", async () => {
    for (const limit of [1, 2]) {
      const poolKey = `race-pool-${limit}-${Date.now()}-${Math.random()}`;
      const order: string[] = [];
      let current = 0;
      let peak = 0;
      const extras: Promise<unknown>[] = [];
      let started = 0;
      const waiterCount = 8;
      const bargerCount = limit === 1 ? 1 : 3;
      const allStarted = deferred<void>();
      const expectedStarts = waiterCount + bargerCount;

      const track = async (id: string) => {
        current++;
        peak = Math.max(peak, current);
        order.push(id);
        started++;
        if (started === expectedStarts) allStarted.resolve();
        await Promise.resolve();
        current--;
      };

      let spawned = 0;
      let finish!: () => void;
      const holder = withConcurrencyGate(poolKey, limit, openSignal(), () =>
        releaseThenable((done) => {
          order.push("holder");
          finish = () => {
            done();
            queueMicrotask(() => {
              while (spawned < bargerCount) {
                const id = `b${spawned}`;
                spawned++;
                extras.push(withConcurrencyGate(poolKey, limit, openSignal(), () => track(id)));
              }
            });
          };
        }),
      );
      await untilAdopted(() => typeof finish === "function");

      const blockers: Promise<unknown>[] = [];
      if (limit > 1) {
        const releaseBlocker = deferred<void>();
        blockers.push(
          withConcurrencyGate(poolKey, limit, openSignal(), async () => {
            current++;
            peak = Math.max(peak, current);
            order.push("blocker");
            await releaseBlocker.promise;
            current--;
          }),
        );
        // Hold the other slot until every waiter and barger has entered, so a
        // barger that steals the woken waiter's reservation shows up as peak > limit.
        void allStarted.promise.then(() => releaseBlocker.resolve());
      }

      const waiters = Array.from({ length: waiterCount }, (_, index) =>
        withConcurrencyGate(poolKey, limit, openSignal(), () => track(`w${index}`)),
      );

      finish();
      await withTimeout(
        Promise.all([holder, ...blockers, ...waiters, allStarted.promise.then(async () => Promise.all(extras))]),
        3000,
        `post-release race limit ${limit}`,
      );

      expect(peak).toBeLessThanOrEqual(limit);
      expect(peak).toBe(limit);
      expect(current).toBe(0);
      const waiterOrder = order.filter((id) => /^w\d+$/.test(id));
      const bargerOrder = order.filter((id) => /^b\d+$/.test(id));
      expect(waiterOrder).toEqual(Array.from({ length: waiterCount }, (_, index) => `w${index}`));
      expect(bargerOrder).toHaveLength(bargerCount);
      expect(order.indexOf("w0")).toBeLessThan(order.indexOf("b0"));
      expect(order.indexOf(`w${waiterCount - 1}`)).toBeLessThan(order.indexOf("b0"));
      const pool = poolSnapshot(poolKey);
      expect(pool?.active).toBe(0);
      expect(pool?.waking).toBe(0);
      expect(pool?.waiters).toHaveLength(0);
    }
  });

  it("keeps FIFO when a newcomer arrives in the post-release gap", async () => {
    const poolKey = `fifo-pool-${Date.now()}-${Math.random()}`;
    const order: string[] = [];
    const extras: Promise<unknown>[] = [];
    let finish!: () => void;

    const holder = withConcurrencyGate(poolKey, 1, openSignal(), () =>
      releaseThenable((done) => {
        order.push("holder");
        finish = () => {
          done();
          queueMicrotask(() => {
            extras.push(
              withConcurrencyGate(poolKey, 1, openSignal(), async () => {
                order.push("newcomer");
              }),
            );
          });
        };
      }),
    );
    await untilAdopted(() => typeof finish === "function");

    const waiters = Array.from({ length: 12 }, (_, index) =>
      withConcurrencyGate(poolKey, 1, openSignal(), async () => {
        order.push(`w-${index}`);
      }),
    );

    finish();
    await withTimeout(
      Promise.all([holder, ...waiters, Promise.all(waiters).then(() => Promise.all(extras))]),
      3000,
      "post-release fifo",
    );

    expect(extras).toHaveLength(1);
    expect(order).toEqual(["holder", ...Array.from({ length: 12 }, (_, index) => `w-${index}`), "newcomer"]);
    const pool = poolSnapshot(poolKey);
    expect(pool?.active).toBe(0);
    expect(pool?.waking).toBe(0);
    expect(pool?.waiters).toHaveLength(0);
  });

  it("rejects pre-aborted signals immediately without acquiring a slot or running fn", async () => {
    const poolKey = `pre-abort-${Date.now()}-${Math.random()}`;
    const controller = new AbortController();
    controller.abort();
    let ran = false;

    await expect(
      withConcurrencyGate(poolKey, 1, controller.signal, async () => {
        ran = true;
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(ran).toBe(false);

    const pools = (globalThis as unknown as { aiBatchQueuePools?: Map<string, { active: number; waking: number; waiters: unknown[] }> })
      .aiBatchQueuePools;
    expect(pools?.get(poolKey)).toBeUndefined();
  });

  it("removes aborted queued waiters without stalling remaining waiters", async () => {
    const poolKey = `queued-abort-${Date.now()}-${Math.random()}`;
    const holderSignal = new AbortController().signal;
    const abortedController = new AbortController();
    const nextController = new AbortController();
    const holder = deferred();
    const ran: string[] = [];

    const pHolder = withConcurrencyGate(poolKey, 1, holderSignal, async () => {
      ran.push("holder");
      await holder.promise;
    });
    const pAborted = withConcurrencyGate(poolKey, 1, abortedController.signal, async () => {
      ran.push("aborted");
    });
    const pNext = withConcurrencyGate(poolKey, 1, nextController.signal, async () => {
      ran.push("next");
    });

    abortedController.abort();
    await expect(pAborted).rejects.toMatchObject({ name: "AbortError" });

    holder.resolve();
    await Promise.all([pHolder, pNext]);
    expect(ran).toEqual(["holder", "next"]);

    const pool = (globalThis as unknown as { aiBatchQueuePools?: Map<string, { active: number; waking: number; waiters: unknown[] }> })
      .aiBatchQueuePools?.get(poolKey);
    expect(pool?.active).toBe(0);
    expect(pool?.waking).toBe(0);
    expect(pool?.waiters).toHaveLength(0);
  });

  it("forwards the slot when a waiter aborts after wake and before it resumes", async () => {
    const poolKey = `post-wake-abort-${Date.now()}-${Math.random()}`;
    const aborted = new AbortController();
    const ran: string[] = [];
    let finish!: () => void;

    const holder = withConcurrencyGate(poolKey, 1, openSignal(), () =>
      releaseThenable((done) => {
        finish = () => {
          done();
          // After finally has removed the abort listener and resolved the waiter,
          // and before that waiter's continuation runs.
          queueMicrotask(() => aborted.abort());
        };
      }),
    );
    await untilAdopted(() => typeof finish === "function");

    const abortedTask = withConcurrencyGate(poolKey, 1, aborted.signal, async () => {
      ran.push("aborted");
    });
    const tailTask = withConcurrencyGate(poolKey, 1, openSignal(), async () => {
      ran.push("tail");
    });

    finish();
    await withTimeout(holder, 2000, "post-wake abort holder");
    await expect(abortedTask).rejects.toMatchObject({ name: "AbortError" });
    await withTimeout(tailTask, 2000, "post-wake abort tail");
    expect(ran).toEqual(["tail"]);

    const pool = poolSnapshot(poolKey);
    expect(pool?.active).toBe(0);
    expect(pool?.waking).toBe(0);
    expect(pool?.waiters).toHaveLength(0);
  });

  it("re-queues a tighter-limit waiter at the front when the pool is still saturated", async () => {
    const poolKey = `requeue-front-${Date.now()}-${Math.random()}`;
    const order: string[] = [];
    const extras: Promise<unknown>[] = [];
    const releaseWide2 = deferred<void>();
    let finish!: () => void;

    const wide1 = withConcurrencyGate(poolKey, 2, openSignal(), () =>
      releaseThenable((done) => {
        order.push("wide1-enter");
        finish = () => {
          order.push("wide1-release");
          done();
          queueMicrotask(() => {
            extras.push(
              withConcurrencyGate(poolKey, 1, openSignal(), async () => {
                order.push("late");
              }),
            );
          });
        };
      }),
    );
    await untilAdopted(() => typeof finish === "function");

    const wide2 = withConcurrencyGate(poolKey, 2, openSignal(), async () => {
      order.push("wide2-enter");
      await releaseWide2.promise;
      order.push("wide2-exit");
    });
    const tight = withConcurrencyGate(poolKey, 1, openSignal(), async () => {
      order.push("tight");
    });

    finish();
    for (let tick = 0; tick < 6; tick++) await Promise.resolve();

    // wide2 still holds the only slot a limit-1 caller can use. The woken
    // tight waiter must wait again, ahead of the newcomer that arrived in the gap.
    expect(order).toEqual(["wide1-enter", "wide2-enter", "wide1-release"]);
    expect(extras).toHaveLength(1);
    const mid = poolSnapshot(poolKey);
    expect(mid?.active).toBe(1);
    expect(mid?.waking).toBe(0);
    expect(mid?.waiters).toHaveLength(2);

    releaseWide2.resolve();
    await withTimeout(Promise.all([wide1, wide2, tight, ...extras]), 2000, "requeue front");
    expect(order).toEqual(["wide1-enter", "wide2-enter", "wide1-release", "wide2-exit", "tight", "late"]);

    const pool = poolSnapshot(poolKey);
    expect(pool?.active).toBe(0);
    expect(pool?.waking).toBe(0);
    expect(pool?.waiters).toHaveLength(0);
  });

  it("treats a non-finite limit as one slot", async () => {
    for (const limit of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const poolKey = `nonfinite-${limit}-${Date.now()}-${Math.random()}`;
      const release = deferred<void>();
      let current = 0;
      let peak = 0;
      let secondEntered = false;

      const first = withConcurrencyGate(poolKey, limit, openSignal(), async () => {
        current++;
        peak = Math.max(peak, current);
        await release.promise;
        current--;
      });
      const second = withConcurrencyGate(poolKey, limit, openSignal(), async () => {
        secondEntered = true;
        current++;
        peak = Math.max(peak, current);
        current--;
      });

      await Promise.resolve();
      expect(secondEntered).toBe(false);
      const waiting = poolSnapshot(poolKey);
      expect(waiting?.active).toBe(1);
      expect(waiting?.waiters).toHaveLength(1);

      release.resolve();
      await Promise.all([first, second]);
      expect(secondEntered).toBe(true);
      expect(peak).toBe(1);
      expect(current).toBe(0);
      const pool = poolSnapshot(poolKey);
      expect(pool?.active).toBe(0);
      expect(pool?.waking).toBe(0);
      expect(pool?.waiters).toHaveLength(0);
    }
  });
});

describe("resolveBatchPlan & clampConcurrency", () => {
  const settings = { aiBatchMode: "auto" as const, aiBatchLocalConcurrency: 1, aiBatchHostedConcurrency: 3 };

  it("always uses queue for Ollama / LM Studio and clamps concurrency", () => {
    const plan = resolveBatchPlan(
      { provider: AiProvider.LOCAL, baseUrl: "http://localhost:11434", apiKey: null, apiKeyProblem: null },
      { ...settings, aiBatchMode: "cloud_batch", aiBatchLocalConcurrency: 99 },
      20,
    );
    expect(plan.mode).toBe("queue");
    expect(plan.concurrency).toBe(4);
    expect(clampConcurrency(true, 0)).toBe(1);
  });

  it("uses cloud_batch for Anthropic/OpenAI/Mistral when >=5 items in auto mode", () => {
    const anthropic = resolveBatchPlan(
      { provider: AiProvider.ANTHROPIC, baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-123", apiKeyProblem: null },
      settings,
      5,
    );
    expect(anthropic.mode).toBe("cloud_batch");

    const openai = resolveBatchPlan(
      { provider: AiProvider.OPENAI, baseUrl: "https://api.openai.com/v1", apiKey: "sk-123", apiKeyProblem: null },
      settings,
      5,
    );
    expect(openai.mode).toBe("cloud_batch");

    const mistral = resolveBatchPlan(
      { provider: AiProvider.MISTRAL, baseUrl: "https://api.mistral.ai/v1", apiKey: "mis-123", apiKeyProblem: null },
      settings,
      5,
    );
    expect(mistral.mode).toBe("cloud_batch");
  });

  it("falls back to queue for custom OpenAI-compatible URLs and small batches in auto mode", () => {
    const customOpenAi = resolveBatchPlan(
      { provider: AiProvider.OPENAI, baseUrl: "https://openrouter.ai/api/v1", apiKey: "or-123", apiKeyProblem: null },
      settings,
      10,
    );
    expect(customOpenAi.mode).toBe("queue");
    expect(customOpenAi.concurrency).toBe(3);

    const smallAnthropic = resolveBatchPlan(
      { provider: AiProvider.ANTHROPIC, baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-123", apiKeyProblem: null },
      settings,
      3,
    );
    expect(smallAnthropic.mode).toBe("queue");
  });
});
