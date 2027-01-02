import "server-only";

import { isAssetUuid } from "../assets/asset-contract.ts";
import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { hasDisallowedAuthorityHeaders } from "../branches/branch-api.ts";
import { isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  BRANCH_FINANCE_MAX_JSON_BYTES,
  branchFinanceErrorMessage,
  branchFinanceHttpStatusForError,
  parseCopyRecurringBody,
  parseCreateFinanceEntryBody,
  parsePeriodMonthQuery,
  parseSavePeriodPlanBody,
  parseSyncPayrollPeriodBody,
  parseVoidFinanceEntryBody,
  resolveBranchFinanceIdempotencyKey,
  type BranchFinanceErrorCode,
} from "./branch-finance-contract.ts";
import type {
  BranchFinanceActorRef,
  BranchFinanceOutcome,
  BranchFinanceRepository,
} from "./branch-finance-repository.ts";

export type BranchFinanceApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: BranchFinanceRepository;
};

export function branchFinanceError(code: BranchFinanceErrorCode): Response {
  const message = branchFinanceErrorMessage(code);
  return noStoreJson(
    {
      ok: false,
      code,
      message,
      error: {
        code,
        message,
      },
    },
    branchFinanceHttpStatusForError(code),
  );
}

export function branchFinanceOk<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
}

function parseRequestUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

export async function resolveVerifiedBranchFinanceActor(
  dependencies: BranchFinanceApiDependencies,
): Promise<{ ok: true; actor: BranchFinanceActorRef } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: branchFinanceError("BRANCH_FINANCE_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? branchFinanceError("UNAUTHENTICATED")
          : branchFinanceError("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (!actor || actor.enabled !== true || !isUuid(actor.auth_subject) || !isUuid(actor.app_user_id)) {
    return { ok: false, response: branchFinanceError("ACTOR_NOT_AVAILABLE") };
  }

  if (actor.partner_account != null || actor.worker_account != null) {
    return { ok: false, response: branchFinanceError("BRANCH_FINANCE_FORBIDDEN") };
  }

  return {
    ok: true,
    actor: {
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
    },
  };
}

async function parseMutationJson(
  request: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return { ok: false, response: branchFinanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
  }
  if (!isSameOriginAuthRequest(request)) {
    return { ok: false, response: branchFinanceError("CSRF_REJECTED") };
  }

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return { ok: false, response: branchFinanceError("CONTENT_TYPE_INVALID") };
  }

  const rawBytes = await readBoundedMultipartBody(request, BRANCH_FINANCE_MAX_JSON_BYTES);
  if (!rawBytes.ok) {
    return { ok: false, response: branchFinanceError("BODY_INVALID") };
  }

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(rawBytes.bytes)) as unknown;
  } catch {
    return { ok: false, response: branchFinanceError("BODY_INVALID") };
  }

  try {
    if (!validateClientBusinessPayload(body).ok) {
      return { ok: false, response: branchFinanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
    }
  } catch {
    return { ok: false, response: branchFinanceError("BRANCH_FINANCE_INPUT_INVALID") };
  }

  return { ok: true, body };
}

async function executeWithActor<T>(
  dependencies: BranchFinanceApiDependencies,
  run: (actor: BranchFinanceActorRef) => Promise<BranchFinanceOutcome<T>>,
  successStatus: number | ((data: T) => number) = 200,
): Promise<Response> {
  const actor = await resolveVerifiedBranchFinanceActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const outcome = await run(actor.actor);
    if (!outcome.ok) return branchFinanceError(outcome.code);
    const status = typeof successStatus === "function" ? successStatus(outcome.data) : successStatus;
    return branchFinanceOk(outcome.data, status);
  } catch {
    return branchFinanceError("BRANCH_FINANCE_UNAVAILABLE");
  }
}

// ---------------------------------------------------------------------------
// 1. GET /api/branch-finance/overview (?period_month=YYYY-MM)
// ---------------------------------------------------------------------------

export async function handleGetBranchFinanceOverview(
  request: Request,
  dependencies: BranchFinanceApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchFinanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const url = parseRequestUrl(request);
  if (!url) return branchFinanceError("BRANCH_FINANCE_INPUT_INVALID");

  const periodRes = parsePeriodMonthQuery(url.searchParams);
  if (!periodRes.ok) return branchFinanceError(periodRes.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listOverview({
      ...actor,
      period_month: periodRes.value,
    }),
  );
}

// ---------------------------------------------------------------------------
// 2. GET /api/branch-finance/branches/[branchId] (?period_month=YYYY-MM)
// ---------------------------------------------------------------------------

export async function handleGetBranchPeriodPnl(
  request: Request,
  branchId: string,
  dependencies: BranchFinanceApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchFinanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isAssetUuid(branchId)) {
    return branchFinanceError("BRANCH_NOT_FOUND");
  }
  const url = parseRequestUrl(request);
  if (!url) return branchFinanceError("BRANCH_FINANCE_INPUT_INVALID");

  const periodRes = parsePeriodMonthQuery(url.searchParams);
  if (!periodRes.ok) return branchFinanceError(periodRes.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.getPeriodPnl({
      ...actor,
      branch_id: branchId.trim().toLowerCase(),
      period_month: periodRes.value,
    }),
  );
}

// ---------------------------------------------------------------------------
// 3. PUT /api/branch-finance/plans
// ---------------------------------------------------------------------------

export async function handleSaveBranchPeriodPlan(
  request: Request,
  dependencies: BranchFinanceApiDependencies,
): Promise<Response> {
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const rawRec = json.body as Record<string, unknown> | null;
  const idem = resolveBranchFinanceIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawRec?.idempotency_key,
  );
  if (!idem.ok) return branchFinanceError(idem.code);

  const parsed = parseSavePeriodPlanBody(json.body);
  if (!parsed.ok) return branchFinanceError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.savePeriodPlan({
      ...actor,
      payload: parsed.value,
      idempotency_key: idem.key,
    }),
  );
}

// ---------------------------------------------------------------------------
// 4. POST /api/branch-finance/entries & POST /api/branch-finance/entries/[entryId]/void
// ---------------------------------------------------------------------------

export async function handleCreateBranchFinanceEntry(
  request: Request,
  dependencies: BranchFinanceApiDependencies,
): Promise<Response> {
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const rawRec = json.body as Record<string, unknown> | null;
  const idem = resolveBranchFinanceIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawRec?.idempotency_key,
  );
  if (!idem.ok) return branchFinanceError(idem.code);

  const parsed = parseCreateFinanceEntryBody(json.body);
  if (!parsed.ok) return branchFinanceError(parsed.code);

  return executeWithActor(
    dependencies,
    (actor) =>
      dependencies.repository.createEntry({
        ...actor,
        payload: parsed.value,
        idempotency_key: idem.key,
      }),
    (data) => (data.replayed === true ? 200 : 201),
  );
}

export async function handleVoidBranchFinanceEntry(
  request: Request,
  entryId: string,
  dependencies: BranchFinanceApiDependencies,
): Promise<Response> {
  if (!isAssetUuid(entryId)) {
    return branchFinanceError("BRANCH_FINANCE_ENTRY_NOT_FOUND");
  }
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const rawRec = json.body as Record<string, unknown> | null;
  const idem = resolveBranchFinanceIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawRec?.idempotency_key,
  );
  if (!idem.ok) return branchFinanceError(idem.code);

  const parsed = parseVoidFinanceEntryBody(json.body, entryId);
  if (!parsed.ok) return branchFinanceError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.voidEntry({
      ...actor,
      payload: parsed.value,
      idempotency_key: idem.key,
    }),
  );
}

// ---------------------------------------------------------------------------
// 5. POST /api/branch-finance/copy-recurring
// ---------------------------------------------------------------------------

export async function handleCopyBranchRecurringEntries(
  request: Request,
  dependencies: BranchFinanceApiDependencies,
): Promise<Response> {
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const rawRec = json.body as Record<string, unknown> | null;
  const idem = resolveBranchFinanceIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawRec?.idempotency_key,
  );
  if (!idem.ok) return branchFinanceError(idem.code);

  const parsed = parseCopyRecurringBody(json.body);
  if (!parsed.ok) return branchFinanceError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.copyRecurringFromPrev({
      ...actor,
      payload: parsed.value,
      idempotency_key: idem.key,
    }),
  );
}

// ---------------------------------------------------------------------------
// 6. GET /api/branch-finance/payroll-cashout (?branch_id=&period_month=)
//    & POST /api/branch-finance/payroll-sync
// ---------------------------------------------------------------------------

export async function handleGetBranchPayrollCashout(
  request: Request,
  dependencies: BranchFinanceApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchFinanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const url = parseRequestUrl(request);
  if (!url) return branchFinanceError("BRANCH_FINANCE_INPUT_INVALID");

  const periodRes = parsePeriodMonthQuery(url.searchParams);
  if (!periodRes.ok) return branchFinanceError(periodRes.code);

  const rawBranchId = url.searchParams.get("branch_id")?.trim() || null;
  if (rawBranchId !== null && !isAssetUuid(rawBranchId)) {
    return branchFinanceError("BRANCH_NOT_FOUND");
  }

  if (!dependencies.repository.getPayrollCashoutSummary) {
    return branchFinanceError("BRANCH_FINANCE_UNAVAILABLE");
  }

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.getPayrollCashoutSummary!({
      ...actor,
      branch_id: rawBranchId ? rawBranchId.toLowerCase() : null,
      period_month: periodRes.value,
    }),
  );
}

export async function handleSyncBranchPayrollPeriod(
  request: Request,
  dependencies: BranchFinanceApiDependencies,
): Promise<Response> {
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const parsed = parseSyncPayrollPeriodBody(json.body);
  if (!parsed.ok) return branchFinanceError(parsed.code);

  if (!dependencies.repository.syncPayrollPeriod) {
    return branchFinanceError("BRANCH_FINANCE_UNAVAILABLE");
  }

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.syncPayrollPeriod!({
      ...actor,
      project_pay_period_id: parsed.value.project_pay_period_id,
      note: parsed.value.note,
    }),
  );
}
