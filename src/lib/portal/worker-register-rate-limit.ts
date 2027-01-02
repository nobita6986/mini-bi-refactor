export type WorkerRegisterRateLimitDecision =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number };

export type WorkerRegisterRateLimiter = {
  check(ip: string): WorkerRegisterRateLimitDecision;
};

export type WorkerRegisterRateLimitOptions = {
  now?: () => number;
  windowMs?: number;
  limit?: number;
};

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_LIMIT = 5;

function pruneTimestamps(timestamps: number[], cutoff: number): number[] {
  let firstValid = 0;
  while (firstValid < timestamps.length && timestamps[firstValid] <= cutoff) {
    firstValid += 1;
  }
  return firstValid === 0 ? timestamps : timestamps.slice(firstValid);
}

/**
 * Sliding-window IP rate limiter for `POST /api/public/worker-register`.
 * Defaults to max 5 registration attempts per 15 minutes per client IP.
 */
export function createWorkerRegisterRateLimiter(
  options: WorkerRegisterRateLimitOptions = {},
): WorkerRegisterRateLimiter {
  const now = options.now ?? (() => Date.now());
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const limit = options.limit ?? DEFAULT_LIMIT;
  const buckets = new Map<string, number[]>();

  return {
    check(rawIp: string): WorkerRegisterRateLimitDecision {
      const ip = rawIp.trim().slice(0, 64) || "unknown";
      const currentNow = now();
      const cutoff = currentNow - windowMs;

      if (buckets.size > 10_000) {
        for (const [key, list] of buckets.entries()) {
          const active = pruneTimestamps(list, cutoff);
          if (active.length === 0) {
            buckets.delete(key);
          } else if (active !== list) {
            buckets.set(key, active);
          }
        }
      }

      const active = pruneTimestamps(buckets.get(ip) ?? [], cutoff);
      if (active.length >= limit) {
        buckets.set(ip, active);
        const oldest = active[0] ?? currentNow;
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((oldest + windowMs - currentNow) / 1000),
        );
        return { allowed: false, retryAfterSeconds };
      }

      buckets.set(ip, [...active, currentNow]);
      return { allowed: true };
    },
  };
}

export const defaultWorkerRegisterRateLimiter = createWorkerRegisterRateLimiter();
