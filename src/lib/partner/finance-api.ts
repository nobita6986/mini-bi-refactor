import "server-only";

import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import type { DirectEntryActor } from "../auth/direct-entry-v2.ts";
import { failJson, isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  PARTNER_DISALLOWED_AUTHORITY_HEADERS,
  partnerHttpStatusForError,
  type PartnerErrorCode,
} from "./contract.ts";
import {
  parsePartnerFinanceMonthlyQuery,
  parsePartnerFinanceOverviewQuery,
  parsePartnerFinanceTransactionsQuery,
} from "./finance-contract.ts";
import type { PartnerFinanceRepository } from "./finance-repository.ts";

export type PartnerFinanceApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: PartnerFinanceRepository;
};

function partnerFail(code: PartnerErrorCode, status?: number): Response {
  return failJson(code, status ?? partnerHttpStatusForError(code));
}

function partnerOk<T extends Record<string, unknown>>(payload: T): Response {
  return noStoreJson({ ok: true, ...payload }, 200);
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  return PARTNER_DISALLOWED_AUTHORITY_HEADERS.some(
    (name) => request.headers.get(name) !== null,
  );
}

function checkReadGuards(
  request: Request,
  enabledFlag: string | undefined,
): Response | null {
  if (enabledFlag !== "true") {
    return partnerFail("NOT_FOUND", 404);
  }
  if (hasDisallowedAuthorityHeaders(request)) {
    return partnerFail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  return null;
}

function parseRequestUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

async function resolvePartnerFinanceActor(
  deps: Pick<PartnerFinanceApiDependencies, "resolveSession">,
): Promise<
  | { ok: true; actor: DirectEntryActor }
  | { ok: false; response: Response }
> {
  let session: DirectEntrySessionResult;
  try {
    session = await deps.resolveSession();
  } catch {
    return { ok: false, response: partnerFail("PARTNER_UNAVAILABLE", 503) };
  }
  if (!session.actor.ok) {
    if (session.actor.reason === "UNAUTHENTICATED") {
      return { ok: false, response: partnerFail("UNAUTHENTICATED", 401) };
    }
    if (session.actor.reason === "ACTOR_PENDING_ACTIVATION") {
      return {
        ok: false,
        response: partnerFail("ACCOUNT_PENDING_ACTIVATION", 403),
      };
    }
    return { ok: false, response: partnerFail("ACTOR_NOT_AVAILABLE", 403) };
  }
  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled !== true ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return { ok: false, response: partnerFail("ACTOR_NOT_AVAILABLE", 403) };
  }
  if (
    actor.worker_account ||
    !actor.partner_account ||
    (actor.partner_account.partner_kind !== "VENDOR" &&
      actor.partner_account.partner_kind !== "COLLABORATOR")
  ) {
    return { ok: false, response: partnerFail("PARTNER_FORBIDDEN", 403) };
  }
  return { ok: true, actor };
}

/* ---------- 1. GET /api/partner/finance ---------- */

export async function handleGetPartnerFinanceOverview(
  request: Request,
  enabledFlag: string | undefined,
  deps: PartnerFinanceApiDependencies,
): Promise<Response> {
  const guard = checkReadGuards(request, enabledFlag);
  if (guard) return guard;

  const url = parseRequestUrl(request);
  if (!url) return partnerFail("PARTNER_INVALID", 400);

  const query = parsePartnerFinanceOverviewQuery(url);
  if (!query.ok) return partnerFail(query.code, query.status);

  const partner = await resolvePartnerFinanceActor(deps);
  if (!partner.ok) return partner.response;

  const outcome = await deps.repository.getOverview({
    auth_subject: partner.actor.auth_subject,
    app_user_id: partner.actor.app_user_id,
    project_id: query.value.project_id,
    contract_type: query.value.contract_type,
    period_mode: query.value.period_mode,
    period_id: query.value.period_id,
    month: query.value.month,
    from_date: query.value.from_date,
    to_date: query.value.to_date,
  });
  if (!outcome.ok) return partnerFail(outcome.code);
  return partnerOk({ overview: outcome.data });
}

/* ---------- 2. GET /api/partner/finance/transactions ---------- */

export async function handleGetPartnerFinanceTransactions(
  request: Request,
  enabledFlag: string | undefined,
  deps: PartnerFinanceApiDependencies,
): Promise<Response> {
  const guard = checkReadGuards(request, enabledFlag);
  if (guard) return guard;

  const url = parseRequestUrl(request);
  if (!url) return partnerFail("PARTNER_INVALID", 400);

  const query = parsePartnerFinanceTransactionsQuery(url);
  if (!query.ok) return partnerFail(query.code, query.status);

  const partner = await resolvePartnerFinanceActor(deps);
  if (!partner.ok) return partner.response;

  const outcome = await deps.repository.listTransactions({
    auth_subject: partner.actor.auth_subject,
    app_user_id: partner.actor.app_user_id,
    project_id: query.value.project_id,
    contract_type: query.value.contract_type,
    month: query.value.month,
    period_id: query.value.period_id,
    from_date: query.value.from_date,
    to_date: query.value.to_date,
    category: query.value.category,
    due_status: query.value.due_status,
    page: query.value.page,
    page_size: query.value.page_size,
  });
  if (!outcome.ok) return partnerFail(outcome.code);
  return partnerOk({ transactions: outcome.data });
}

/* ---------- 3. GET /api/partner/finance/monthly ---------- */

export async function handleGetPartnerFinanceMonthlyReport(
  request: Request,
  enabledFlag: string | undefined,
  deps: PartnerFinanceApiDependencies,
): Promise<Response> {
  const guard = checkReadGuards(request, enabledFlag);
  if (guard) return guard;

  const url = parseRequestUrl(request);
  if (!url) return partnerFail("PARTNER_INVALID", 400);

  const query = parsePartnerFinanceMonthlyQuery(url);
  if (!query.ok) return partnerFail(query.code, query.status);

  const partner = await resolvePartnerFinanceActor(deps);
  if (!partner.ok) return partner.response;

  const outcome = await deps.repository.getMonthlyReport({
    auth_subject: partner.actor.auth_subject,
    app_user_id: partner.actor.app_user_id,
    month: query.value.month,
    period_id: query.value.period_id,
    from_date: query.value.from_date,
    to_date: query.value.to_date,
    project_id: query.value.project_id,
    contract_type: query.value.contract_type,
  });
  if (!outcome.ok) return partnerFail(outcome.code);
  return partnerOk({ report: outcome.data });
}
