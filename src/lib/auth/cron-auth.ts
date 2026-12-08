import { createHash, timingSafeEqual } from "node:crypto";

const HEADER = "x-cron-secret";

export type CronAuthResult =
  | { ok: true }
  | { ok: false; status: 503; code: "CRON_NOT_CONFIGURED" }
  | { ok: false; status: 401; code: "UNAUTHORIZED" };

function constantTimeEqual(a: string, b: string): boolean {
  const da = createHash("sha256").update(a, "utf8").digest();
  const db = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(da, db);
}

/**
 * Fail-closed cron secret verifier for `/api/cron/**` routes.
 * - Unset/blank `CRON_SECRET` -> 503 `CRON_NOT_CONFIGURED`
 * - Missing or mismatched `x-cron-secret` -> 401 `UNAUTHORIZED`
 * Uses SHA-256 + `timingSafeEqual` so comparison is constant-time and length-independent.
 */
export function verifyCronSecret(
  req: Pick<Request, "headers">,
  env: NodeJS.ProcessEnv = process.env,
): CronAuthResult {
  const secret = env.CRON_SECRET;
  if (!secret || secret.trim().length === 0) {
    return { ok: false, status: 503, code: "CRON_NOT_CONFIGURED" };
  }
  const provided = req.headers.get(HEADER);
  if (!provided || !constantTimeEqual(provided, secret)) {
    return { ok: false, status: 401, code: "UNAUTHORIZED" };
  }
  return { ok: true };
}
