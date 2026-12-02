import { describe, expect, it } from "vitest";

import { AiProvider } from "@/generated/prisma/enums";
import { AiError } from "@/lib/ai/errors";
import { runConcurrentQueue, withConcurrencyGate } from "@/lib/ai/batch/local-queue";
import { clampConcurrency, resolveBatchPlan } from "@/lib/ai/batch/types";

describe("runConcurrentQueue", () => {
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

describe("withConcurrencyGate", () => {
  it("never exceeds limit under deterministic microtask-gap races (limit 1 and 2)", async () => {
    for (const limit of [1, 2]) {
      const poolKey = `race-pool-${limit}-${Date.now()}-${Math.random()}`;
      const controller = new AbortController();
      let active = 0;
      let peak = 0;

      const holders = Array.from({ length: limit }, () => deferred());
      const holderPromises = holders.map((h) =>
        withConcurrencyGate(poolKey, limit, controller.signal, async () => {
          active++;
          peak = Math.max(peak, active);
          await h.promise;
          active--;
        }),
      );

      // Enqueue 10 waiters while the pool is saturated.
      const waiterPromises = Array.from({ length: 10 }, () =>
        withConcurrencyGate(poolKey, limit, controller.signal, async () => {
          active++;
          peak = Math.max(peak, active);
          await Promise.resolve();
          active--;
        }),
      );

      // Release the first holder and synchronously race newcomers into the gate
      // before the woken waiter's microtask resumes.
      holders[0].resolve();
      const racerPromises = Array.from({ length: 3 }, () =>
        withConcurrencyGate(poolKey, limit, controller.signal, async () => {
          active++;
          peak = Math.max(peak, active);
          await Promise.resolve();
          active--;
        }),
      );

      for (let i = 1; i < holders.length; i++) {
        holders[i].resolve();
      }

      await Promise.all([...holderPromises, ...waiterPromises, ...racerPromises]);
      expect(peak).toBe(limit);
      expect(active).toBe(0);
    }
  });

  it("preserves FIFO fairness and completes without starvation under contention", async () => {
    const poolKey = `fifo-pool-${Date.now()}-${Math.random()}`;
    const controller = new AbortController();
    const order: string[] = [];
    const holder = deferred();

    const p0 = withConcurrencyGate(poolKey, 1, controller.signal, async () => {
      order.push("holder");
      await holder.promise;
    });

    const waiters = Array.from({ length: 12 }, (_, idx) =>
      withConcurrencyGate(poolKey, 1, controller.signal, async () => {
        order.push(`w-${idx}`);
      }),
    );

    // Release holder, then immediately enqueue a newcomer that must wait behind queued waiters.
    holder.resolve();
    const newcomer = withConcurrencyGate(poolKey, 1, controller.signal, async () => {
      order.push("newcomer");
    });

    await Promise.all([p0, ...waiters, newcomer]);
    expect(order).toEqual(["holder", ...Array.from({ length: 12 }, (_, i) => `w-${i}`), "newcomer"]);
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

  it("wakes the next waiter when a woken waiter aborts in the same tick as holder release", async () => {
    const poolKey = `same-tick-abort-${Date.now()}-${Math.random()}`;
    const holderSignal = new AbortController().signal;
    const wokenAbortedController = new AbortController();
    const tailController = new AbortController();
    const holder = deferred();
    const ran: string[] = [];

    const pHolder = withConcurrencyGate(poolKey, 1, holderSignal, async () => {
      ran.push("holder");
      await holder.promise;
      // Queue abort right before fn() returns so it runs after finally's wake()
      // and before the woken waiter's microtask resumes.
      queueMicrotask(() => wokenAbortedController.abort());
    });
    const pWokenAborted = withConcurrencyGate(poolKey, 1, wokenAbortedController.signal, async () => {
      ran.push("woken-aborted");
    });
    const pTail = withConcurrencyGate(poolKey, 1, tailController.signal, async () => {
      ran.push("tail");
    });

    holder.resolve();
    await pHolder;

    await expect(pWokenAborted).rejects.toMatchObject({ name: "AbortError" });
    await pTail;
    expect(ran).toEqual(["holder", "tail"]);

    const pool = (globalThis as unknown as { aiBatchQueuePools?: Map<string, { active: number; waking: number; waiters: unknown[] }> })
      .aiBatchQueuePools?.get(poolKey);
    expect(pool?.active).toBe(0);
    expect(pool?.waking).toBe(0);
    expect(pool?.waiters).toHaveLength(0);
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
