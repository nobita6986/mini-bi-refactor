/**
 * API boundary for Permanent (Chính thức) > 90 continuous days ON audit (GET)
 * and ON -> OFF transition (POST).
 *
 * Security invariants:
 * - Feature flag checked first (404 when disabled).
 * - POST requires same-origin CSRF check, application/json content-type, Idempotency-Key,
 *   strict payload projection (no client authority fields).
 * - Actor resolved strictly from server session; scope & eligibility re-checked in DB RPC.
 * - All responses carry Cache-Control: private, no-store.
 */
import { checkSameOriginRequest } from "../ai/gateway/http-guards.mjs";
import { isRealCalendarDate } from "../analytics/identity/identity-shared.mjs";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import {
  failJson as fail,
  noStoreJson as respond,
  resolveTrustedSessionActor,
  UUID_REGEX as UUID,
} from "../http/direct-entry-api-guard.ts";
import { readBoundedJson } from "./write-api.ts";
import type { PermanentOver90dRepository } from "./permanent-over-90d-repository.ts";

const ISO_DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const ALLOWED_POST_KEYS = new Set([
  "entry_id",
  "expected_entry_version",
  "effective_date",
  "reason",
  "suppress_crm",
]);

export type PermanentOver90dDependencies = {
  resolveSession: () => Promise<DirectEntrySessionResult>;
  repository: PermanentOver90dRepository;
};

type ParsedApplyRequest = {
  entry_id: string;
  expected_entry_version: number;
  effective_date: string;
  reason: string;
  suppress_crm: boolean;
};

export function projectPermanentOver90dApplyRequest(value: unknown): ParsedApplyRequest | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 0 || !keys.every((k) => ALLOWED_POST_KEYS.has(k))) return null;

  if (typeof record.entry_id !== "string" || !UUID.test(record.entry_id)) return null;
  if (
    typeof record.expected_entry_version !== "number" ||
    !Number.isInteger(record.expected_entry_version) ||
    record.expected_entry_version < 1
  ) {
    return null;
  }
  if (
    typeof record.effective_date !== "string" ||
    !ISO_DATE.test(record.effective_date) ||
    !isRealCalendarDate(record.effective_date)
  ) {
    return null;
  }
  if (typeof record.reason !== "string") return null;
  const reason = record.reason.trim();
  if (reason.length === 0 || reason.length > 1000) return null;

  let suppressCrm = true;
  if (Object.hasOwn(record, "suppress_crm")) {
    if (typeof record.suppress_crm !== "boolean") return null;
    suppressCrm = record.suppress_crm;
  }

  return {
    entry_id: record.entry_id,
    expected_entry_version: record.expected_entry_version,
    effective_date: record.effective_date,
    reason,
    suppress_crm: suppressCrm,
  };
}

export async function listPermanentOver90dCandidates(
  request: Request,
  flag: string | undefined,
  dependencies: PermanentOver90dDependencies,
): Promise<Response> {
  if (flag !== "true") return fail("NOT_FOUND", 404);

  let minDays = 90;
  try {
    const url = new URL(request.url);
    const rawMinDays = url.searchParams.get("min_days");
    if (rawMinDays !== null && rawMinDays.trim() !== "") {
      if (!/^[0-9]{1,4}$/.test(rawMinDays.trim())) {
        return fail("PERMANENT_OVER_90D_INPUT_INVALID", 400);
      }
      const parsedDays = Number.parseInt(rawMinDays.trim(), 10);
      if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 3650) {
        return fail("PERMANENT_OVER_90D_INPUT_INVALID", 400);
      }
      minDays = parsedDays;
    }
  } catch {
    return fail("PERMANENT_OVER_90D_INPUT_INVALID", 400);
  }

  const session = await resolveTrustedSessionActor(dependencies.resolveSession, {
    unavailableCode: "PERMANENT_OVER_90D_UNAVAILABLE",
    logLabel: "permanent over 90d list",
  });
  if (!session.ok) return session.response;
  const actor = session.actor;

  let result: Awaited<ReturnType<PermanentOver90dRepository["listCandidates"]>>;
  try {
    result = await dependencies.repository.listCandidates({
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      min_days: minDays,
    });
  } catch {
    console.error("[direct-entry] permanent over 90d list failed");
    return fail("PERMANENT_OVER_90D_UNAVAILABLE", 500);
  }

  if (!result.ok) {
    if (result.kind === "denied") return fail(result.code, 403);
    if (result.kind === "invalid") return fail(result.code, 400);
    if (result.kind === "not-found") return fail(result.code, 404);
    if (result.kind === "conflict") return fail(result.code, 409);
    console.error("[direct-entry] permanent over 90d list unavailable");
    return fail(result.code, 500);
  }

  return respond({ ok: true, ...result.data }, 200);
}

export async function applyPermanentOver90dOff(
  request: Request,
  flag: string | undefined,
  dependencies: PermanentOver90dDependencies,
): Promise<Response> {
  if (flag !== "true") return fail("NOT_FOUND", 404);

  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return fail("CSRF_REJECTED", 403);

  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  ) {
    return fail("CONTENT_TYPE_INVALID", 400);
  }

  const idempotencyKey = request.headers.get("idempotency-key");
  if (idempotencyKey === null || idempotencyKey.trim() === "" || idempotencyKey.length > 128) {
    return fail("IDEMPOTENCY_KEY_INVALID", 400);
  }

  const body = await readBoundedJson(request);
  if (body === null) return fail("BODY_INVALID", 400);
  if (!validateClientBusinessPayload(body).ok) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }

  const parsed = projectPermanentOver90dApplyRequest(body);
  if (!parsed) return fail("PERMANENT_OVER_90D_INPUT_INVALID", 400);

  const session = await resolveTrustedSessionActor(dependencies.resolveSession, {
    unavailableCode: "PERMANENT_OVER_90D_UNAVAILABLE",
    logLabel: "permanent over 90d apply",
  });
  if (!session.ok) return session.response;
  const actor = session.actor;

  let result: Awaited<ReturnType<PermanentOver90dRepository["applyOff"]>>;
  try {
    result = await dependencies.repository.applyOff({
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      entry_id: parsed.entry_id,
      expected_entry_version: parsed.expected_entry_version,
      effective_date: parsed.effective_date,
      reason: parsed.reason,
      suppress_crm: parsed.suppress_crm,
      idempotency_key: idempotencyKey.trim(),
    });
  } catch {
    console.error("[direct-entry] permanent over 90d apply failed");
    return fail("PERMANENT_OVER_90D_UNAVAILABLE", 500);
  }

  if (!result.ok) {
    if (result.kind === "conflict") return fail(result.code, 409);
    if (result.kind === "denied") return fail(result.code, 403);
    if (result.kind === "invalid") return fail(result.code, 400);
    if (result.kind === "not-found") return fail(result.code, 404);
    console.error("[direct-entry] permanent over 90d apply unavailable");
    return fail(result.code, 500);
  }

  return respond({ ok: true, entry_id: result.data.entry_id, version: result.data.version }, 200);
}
