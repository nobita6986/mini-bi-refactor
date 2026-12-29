import "server-only";

import type { OrgBrandingIdentity } from "../appearance/contract.ts";
import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  accountingKpiErrorMessage,
  accountingKpiHttpStatusForError,
  parseAccountingKpiComputeBody,
  parseAccountingKpiListQuery,
  parseAccountingKpiLockBody,
  type AccountingKpiErrorCode,
} from "./contract.ts";
import {
  buildAccountingKpiExportDownloadHeaders,
  buildAccountingKpiExportXlsx,
} from "./export-xlsx.ts";
import type {
  AccountingKpiActorRef,
  AccountingKpiRepository,
} from "./repository.ts";

const MAX_JSON_BYTES = 32 * 1024;
const DISALLOWED_AUTHORITY_HEADERS = [
  "x-app-user-id",
  "x-actor-id",
  "x-auth-subject",
  "x-user-id",
  "x-capabilities",
  "x-scope",
  "x-authority-source",
  "x-department-id",
  "x-department-key",
  "x-approver-id",
] as const;

export type AccountingKpiApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: AccountingKpiRepository;
  resolveBranding?(): Promise<Partial<OrgBrandingIdentity> | null>;
  now?: () => Date;
};

function kpiError(code: AccountingKpiErrorCode): Response {
  return noStoreJson(
    { ok: false, code, message: accountingKpiErrorMessage(code) },
    accountingKpiHttpStatusForError(code),
  );
}

function kpiOk<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  return DISALLOWED_AUTHORITY_HEADERS.some((h) => request.headers.get(h) !== null);
}

function parseUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

async function resolveActor(
  request: Request,
  dependencies: AccountingKpiApiDependencies,
): Promise<
  { ok: true; actor: AccountingKpiActorRef } | { ok: false; response: Response }
> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return { ok: false, response: kpiError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
  }

  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: kpiError("ACCOUNTING_KPI_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? kpiError("UNAUTHENTICATED")
          : kpiError("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled !== true ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return { ok: false, response: kpiError("ACTOR_NOT_AVAILABLE") };
  }
  if (actor.partner_account != null || actor.worker_account != null) {
    return { ok: false, response: kpiError("ACCOUNTING_KPI_FORBIDDEN") };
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
  if (!isSameOriginAuthRequest(request)) {
    return { ok: false, response: kpiError("CSRF_REJECTED") };
  }
  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return { ok: false, response: kpiError("CONTENT_TYPE_INVALID") };
  }
  const bounded = await readBoundedMultipartBody(request, MAX_JSON_BYTES);
  if (!bounded.ok) {
    return { ok: false, response: kpiError("BODY_INVALID") };
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bounded.bytes)) as unknown;
  } catch {
    return { ok: false, response: kpiError("BODY_INVALID") };
  }
  try {
    if (!validateClientBusinessPayload(body).ok) {
      return { ok: false, response: kpiError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
    }
  } catch {
    return { ok: false, response: kpiError("ACCOUNTING_KPI_INVALID_INPUT") };
  }
  return { ok: true, body };
}

export async function handleListAccountingKpi(
  request: Request,
  dependencies: AccountingKpiApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return kpiError("ACCOUNTING_KPI_INVALID_QUERY");
  const parsed = parseAccountingKpiListQuery(url, dependencies.now?.());
  if (!parsed.ok) return kpiError(parsed.code);

  const res = await dependencies.repository.listSnapshots({
    ...actorRes.actor,
    period_code: parsed.value.period_code,
    role_kind: parsed.value.role_kind,
  });
  if (!res.ok) return kpiError(res.code);
  return kpiOk(res.data);
}

export async function handleRecomputeAccountingKpi(
  request: Request,
  dependencies: AccountingKpiApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseAccountingKpiComputeBody(raw.body);
  if (!parsed.ok) return kpiError(parsed.code);

  const res = await dependencies.repository.computePeriod({
    ...actorRes.actor,
    period_code: parsed.value.period_code,
    force_recompute: parsed.value.force_recompute,
  });
  if (!res.ok) return kpiError(res.code);
  return kpiOk(res.data);
}

export async function handleLockAccountingKpi(
  request: Request,
  dependencies: AccountingKpiApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseAccountingKpiLockBody(raw.body);
  if (!parsed.ok) return kpiError(parsed.code);

  const res = await dependencies.repository.setLock({
    ...actorRes.actor,
    period_code: parsed.value.period_code,
    locked: parsed.value.locked,
    reason: parsed.value.reason,
  });
  if (!res.ok) return kpiError(res.code);
  return kpiOk(res.data);
}

export async function handleExportAccountingKpi(
  request: Request,
  dependencies: AccountingKpiApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return kpiError("ACCOUNTING_KPI_INVALID_QUERY");
  const parsed = parseAccountingKpiListQuery(url, dependencies.now?.());
  if (!parsed.ok) return kpiError(parsed.code);

  const res = await dependencies.repository.listSnapshots({
    ...actorRes.actor,
    period_code: parsed.value.period_code,
    role_kind: parsed.value.role_kind,
  });
  if (!res.ok) return kpiError(res.code);

  const branding = dependencies.resolveBranding
    ? await dependencies.resolveBranding().catch(() => null)
    : null;
  const bytes = await buildAccountingKpiExportXlsx(res.data, branding);
  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: buildAccountingKpiExportDownloadHeaders(
      bytes.byteLength,
      res.data.period_code,
    ),
  });
}
