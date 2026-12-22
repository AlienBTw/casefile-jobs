import { isTransientBatchError, safeBatchErrorMessage } from "./types";

export type QueueTask<T> = {
  itemKey: string;
  data: T;
};

export type QueueOptions<T, R> = {
  concurrency: number;
  /** Optional shared pool key (e.g. "local") to enforce the concurrency cap across overlapping runs. */
  poolKey?: string;
  maxAttempts?: number;
  baseDelayMs?: number;
  signal?: AbortSignal;
  runItem: (item: T, signal: AbortSignal, attempt: number) => Promise<R>;
  onItemStart?: (itemKey: string, attempt: number) => Promise<void> | void;
  onItemSuccess?: (itemKey: string, result: R, attempts: number) => Promise<void> | void;
  onItemFailure?: (itemKey: string, error: string, attempts: number) => Promise<void> | void;
  onItemCancel?: (itemKey: string) => Promise<void> | void;
};

export type QueueSummary = {
  total: number;
  succeeded: number;
  failed: number;
  cancelled: number;
};

type PoolState = { active: number; waking: number; waiters: Array<() => void> };
const globalForPools = globalThis as unknown as { aiBatchQueuePools?: Map<string, PoolState> };

function getPool(poolKey: string): PoolState {
  const pools = (globalForPools.aiBatchQueuePools ??= new Map());
  let pool = pools.get(poolKey);
  if (!pool) {
    pool = { active: 0, waking: 0, waiters: [] };
    pools.set(poolKey, pool);
  }
  return pool;
}

function wakeNextWaiter(pool: PoolState): void {
  const next = pool.waiters.shift();
  if (next) {
    pool.waking++;
    next();
  }
}

/**
 * Acquires a concurrency slot for `poolKey` (up to `limit`) while respecting `signal`,
 * preventing microtask-gap barging, starvation, and abort-on-wakeup deadlocks.
 */
export async function withConcurrencyGate<T>(
  poolKey: string | undefined,
  limit: number,
  signal: AbortSignal,
  fn: () => Promise<T>,
): Promise<T> {
  if (signal.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  if (!poolKey) return fn();
  // Comparisons with NaN are always false, and Infinity never saturates, so a
  // non-finite limit would skip the cap entirely. Treat those as one slot.
  const floored = Math.floor(limit);
  const safeLimit = Number.isFinite(floored) ? Math.max(1, floored) : 1;
  const pool = getPool(poolKey);
  let waited = false;
  while (pool.active + pool.waking >= safeLimit) {
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      const wake = () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        const idx = pool.waiters.indexOf(wake);
        if (idx >= 0) pool.waiters.splice(idx, 1);
        reject(new DOMException("Aborted", "AbortError"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (waited) {
        pool.waiters.unshift(wake);
      } else {
        pool.waiters.push(wake);
      }
    });
    pool.waking--;
    waited = true;
    if (signal.aborted) {
      if (pool.active + pool.waking < safeLimit) {
        wakeNextWaiter(pool);
      }
      throw new DOMException("Aborted", "AbortError");
    }
  }
  pool.active++;
  try {
    return await fn();
  } finally {
    pool.active--;
    wakeNextWaiter(pool);
  }
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Concurrency-limited queue with per-item exponential backoff retries,
 * abort handling, and strict deduplication by `itemKey`.
 */
export async function runConcurrentQueue<T, R>(items: readonly QueueTask<T>[], options: QueueOptions<T, R>): Promise<QueueSummary> {
  const concurrency = Math.max(1, Math.floor(options.concurrency));
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 3));
  const baseDelayMs = options.baseDelayMs ?? 1_000;

  // Deduplicate by itemKey so the same item is never dispatched twice in one run.
  const seen = new Set<string>();
  const queue: QueueTask<T>[] = [];
  for (const item of items) {
    if (seen.has(item.itemKey)) continue;
    seen.add(item.itemKey);
    queue.push(item);
  }

  let cursor = 0;
  let succeeded = 0;
  let failed = 0;
  let cancelled = 0;

  // The AI call is paid for by now, so only the save is tried again, never runItem.
  const save = async (itemKey: string, result: R, attempts: number) => {
    for (let saveAttempt = 1; ; saveAttempt++) {
      try {
        await options.onItemSuccess?.(itemKey, result, attempts);
        succeeded++;
        return;
      } catch (error) {
        if (!options.signal?.aborted) {
          if (saveAttempt >= maxAttempts) {
            failed++;
            await options.onItemFailure?.(itemKey, safeBatchErrorMessage(error), attempts);
            return;
          }
          try {
            await sleepWithSignal(baseDelayMs * 2 ** (saveAttempt - 1), options.signal);
            continue;
          } catch {
            // Aborted while waiting: cancelled, below.
          }
        }
        cancelled++;
        await options.onItemCancel?.(itemKey);
        return;
      }
    }
  };

  const worker = async () => {
    for (;;) {
      if (options.signal?.aborted) return;
      const index = cursor++;
      if (index >= queue.length) return;
      const task = queue[index];

      let attempt = 0;
      let finished = false;
      let done: { result: R } | undefined;
      while (attempt < maxAttempts && !finished) {
        if (options.signal?.aborted) {
          cancelled++;
          await options.onItemCancel?.(task.itemKey);
          finished = true;
          break;
        }
        attempt++;
        const itemController = new AbortController();
        const onParentAbort = () => itemController.abort();
        options.signal?.addEventListener("abort", onParentAbort, { once: true });
        try {
          await options.onItemStart?.(task.itemKey, attempt);
          const result = await withConcurrencyGate(options.poolKey, concurrency, itemController.signal, () =>
            options.runItem(task.data, itemController.signal, attempt),
          );
          done = { result };
          finished = true;
        } catch (error) {
          if (options.signal?.aborted || itemController.signal.aborted) {
            cancelled++;
            await options.onItemCancel?.(task.itemKey);
            finished = true;
            break;
          }
          const canRetry = attempt < maxAttempts && isTransientBatchError(error);
          if (!canRetry) {
            failed++;
            await options.onItemFailure?.(task.itemKey, safeBatchErrorMessage(error), attempt);
            finished = true;
            break;
          }
          const delayMs = baseDelayMs * 2 ** (attempt - 1);
          try {
            await sleepWithSignal(delayMs, options.signal);
          } catch {
            cancelled++;
            await options.onItemCancel?.(task.itemKey);
            finished = true;
            break;
          }
        } finally {
          options.signal?.removeEventListener("abort", onParentAbort);
        }
      }
      if (done) await save(task.itemKey, done.result, attempt);
    }
  };

  const workerCount = Math.min(concurrency, queue.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  // Any remaining items not yet picked up when aborted are marked cancelled.
  if (options.signal?.aborted) {
    while (cursor < queue.length) {
      const task = queue[cursor++];
      cancelled++;
      await options.onItemCancel?.(task.itemKey);
    }
  }

  return { total: queue.length, succeeded, failed, cancelled };
}
