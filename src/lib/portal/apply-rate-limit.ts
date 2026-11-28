export type QuickApplyRateLimitScope = "ip" | "ip_slug" | "slug_phone";

export type QuickApplyRateLimitDecision =
  | { allowed: true; replayGrace: boolean }
  | { allowed: false; scope: QuickApplyRateLimitScope; retryAfterSeconds: number };

export type QuickApplyRateLimitOptions = {
  now?: () => number;
  windowMs?: number;
  ipLimit?: number;
  ipSlugLimit?: number;
  slugPhoneLimit?: number;
  replayGraceMs?: number;
  maxReplayEntries?: number;
};

type WindowRule = {
  scope: QuickApplyRateLimitScope;
  key: string;
  limit: number;
};

export type QuickApplyRateLimiter = {
  check(input: {
    ip: string;
    slug: string;
    phone: string;
    idempotencyKey: string;
  }): QuickApplyRateLimitDecision;
  recordAccepted(input: {
    ip: string;
    slug: string;
    idempotencyKey: string;
  }): void;
};

const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_IP_LIMIT = 20;
const DEFAULT_IP_SLUG_LIMIT = 5;
const DEFAULT_SLUG_PHONE_LIMIT = 3;
const DEFAULT_REPLAY_GRACE_MS = 10 * 60 * 1000;
const DEFAULT_MAX_REPLAY_ENTRIES = 5000;

function pruneTimestamps(timestamps: number[], cutoff: number): number[] {
  let firstValid = 0;
  while (firstValid < timestamps.length && timestamps[firstValid] <= cutoff) {
    firstValid += 1;
  }
  return firstValid === 0 ? timestamps : timestamps.slice(firstValid);
}

export function createQuickApplyRateLimiter(
  options: QuickApplyRateLimitOptions = {},
): QuickApplyRateLimiter {
  const now = options.now ?? (() => Date.now());
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const ipLimit = options.ipLimit ?? DEFAULT_IP_LIMIT;
  const ipSlugLimit = options.ipSlugLimit ?? DEFAULT_IP_SLUG_LIMIT;
  const slugPhoneLimit = options.slugPhoneLimit ?? DEFAULT_SLUG_PHONE_LIMIT;
  const replayGraceMs = options.replayGraceMs ?? DEFAULT_REPLAY_GRACE_MS;
  const maxReplayEntries = options.maxReplayEntries ?? DEFAULT_MAX_REPLAY_ENTRIES;

  const buckets = new Map<string, number[]>();
  const acceptedReplays = new Map<string, number>();

  function pruneExpiredReplays(currentNow: number): void {
    for (const [key, expiresAt] of acceptedReplays.entries()) {
      if (expiresAt <= currentNow) {
        acceptedReplays.delete(key);
      } else {
        // Insertion order is monotonic when TTL is constant; stop early.
        break;
      }
    }
  }

  function pruneStaleBuckets(cutoff: number): void {
    if (buckets.size <= 10_000) return;
    for (const [key, list] of buckets.entries()) {
      const active = pruneTimestamps(list, cutoff);
      if (active.length === 0) {
        buckets.delete(key);
      } else if (active !== list) {
        buckets.set(key, active);
      }
    }
  }

  return {
    check({ ip, slug, phone, idempotencyKey }) {
      const currentNow = now();
      pruneExpiredReplays(currentNow);

      const replayKey = `${ip}|${slug}|${idempotencyKey}`;
      const replayExpiresAt = acceptedReplays.get(replayKey);
      if (replayExpiresAt !== undefined && replayExpiresAt > currentNow) {
        return { allowed: true, replayGrace: true };
      }

      const cutoff = currentNow - windowMs;
      pruneStaleBuckets(cutoff);

      const rules: WindowRule[] = [
        { scope: "ip", key: `ip:${ip}`, limit: ipLimit },
        { scope: "ip_slug", key: `ip_slug:${ip}|${slug}`, limit: ipSlugLimit },
        { scope: "slug_phone", key: `slug_phone:${slug}|${phone}`, limit: slugPhoneLimit },
      ];

      const activeLists = new Map<string, number[]>();
      for (const rule of rules) {
        const existing = buckets.get(rule.key) ?? [];
        const active = pruneTimestamps(existing, cutoff);
        if (active.length === 0) {
          buckets.delete(rule.key);
        } else {
          buckets.set(rule.key, active);
        }
        activeLists.set(rule.key, active);

        if (active.length >= rule.limit) {
          const oldest = active[0] ?? currentNow;
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((oldest + windowMs - currentNow) / 1000),
          );
          return { allowed: false, scope: rule.scope, retryAfterSeconds };
        }
      }

      for (const rule of rules) {
        const list = activeLists.get(rule.key) ?? [];
        buckets.set(rule.key, [...list, currentNow]);
      }

      return { allowed: true, replayGrace: false };
    },

    recordAccepted({ ip, slug, idempotencyKey }) {
      const currentNow = now();
      pruneExpiredReplays(currentNow);
      const replayKey = `${ip}|${slug}|${idempotencyKey}`;
      acceptedReplays.delete(replayKey);
      acceptedReplays.set(replayKey, currentNow + replayGraceMs);
      while (acceptedReplays.size > maxReplayEntries) {
        const oldestKey = acceptedReplays.keys().next().value;
        if (oldestKey === undefined) break;
        acceptedReplays.delete(oldestKey);
      }
    },
  };
}

export function extractClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (typeof forwarded === "string" && forwarded.trim().length > 0) {
    const first = forwarded.split(",")[0]?.trim();
    if (first && first.length <= 64) {
      return first;
    }
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp && realIp.length <= 64) {
    return realIp;
  }
  return "unknown";
}

export const defaultQuickApplyRateLimiter = createQuickApplyRateLimiter();
