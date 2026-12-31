import "server-only";

import { createHash, randomUUID } from "node:crypto";
import type { OrgBrandingIdentity } from "../appearance/contract.ts";
import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  normalizePayrollAliasKey,
  SYSTEM_POOL_RECRUITER_KEYS,
  WORKDAY_LABOR_TYPES,
  WORKDAY_MATCH_TIERS,
  WORKDAY_MAX_IMPORT_XLSX_BYTES,
  WORKDAY_POLICY_OPERATORS,
  WORKDAY_SCHEMA_VERSION,
  workdayErrorMessage,
  workdayHttpStatusForError,
  type ParsedPayrollRow,
  type WorkdayActorAccess,
  type WorkdayErrorCode,
  type WorkdayImportBatch,
  type WorkdayImportRowRecord,
  type WorkdayLaborType,
  type WorkdayPolicyMetricKey,
  type WorkdayReconPolicyRule,
  type WorkdayRowListResult,
} from "./contract.ts";
import { matchPayrollRowsTier1 } from "./matcher-tier1.ts";
import { parseWorkdayPayrollWorkbook } from "./parser.ts";
import {
  WorkdayStorageError,
  type WorkdayPayrollStorage,
} from "./r2-storage.ts";
import type {
  WorkdayActorRef,
  WorkdayPayrollRepository,
} from "./repository.ts";
import {
  buildWorkdayPayrollTemplateXlsx,
  buildWorkdayTemplateDownloadHeaders,
} from "./template-xlsx.ts";
import { notifyWorkdayCheckOpened } from "../worker-notifications/push-bridge.ts";

const MAX_JSON_BYTES = 64 * 1024;
const MULTIPART_OVERHEAD_BYTES = 256 * 1024;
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

const POLICY_METRICS = new Set<WorkdayPolicyMetricKey>([
  "total_workdays",
  "hc_workdays",
  "cn_workdays",
  "holiday_workdays",
  "prev_month_workdays",
  "total_hours",
]);

const PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

function resolveManageableProjectIds(access: WorkdayActorAccess): string[] {
  if (Array.isArray(access.manageable_project_ids)) {
    return access.manageable_project_ids;
  }
  return Array.isArray(access.accountant_project_ids)
    ? access.accountant_project_ids
    : [];
}

function canManageAnyPayroll(access: WorkdayActorAccess): boolean {
  return (
    access.can_manage_payroll === true ||
    access.can_manage_scoped_payroll === true ||
    resolveManageableProjectIds(access).length > 0
  );
}

function canManageScopeProject(
  access: WorkdayActorAccess,
  scopeProjectId: string | null,
): boolean {
  if (access.can_manage_payroll === true) return true;
  if (!scopeProjectId) return false;
  return resolveManageableProjectIds(access).includes(scopeProjectId);
}

export type WorkdayPayrollApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: WorkdayPayrollRepository;
  storage?: WorkdayPayrollStorage;
  resolveBranding?(): Promise<Partial<OrgBrandingIdentity> | null>;
};

function workdayError(
  code: WorkdayErrorCode,
  extra?: Record<string, unknown>,
): Response {
  return noStoreJson(
    {
      ok: false,
      code,
      message: workdayErrorMessage(code),
      ...(extra ?? {}),
    },
    workdayHttpStatusForError(code),
  );
}

function workdayOk<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  for (const headerName of DISALLOWED_AUTHORITY_HEADERS) {
    if (request.headers.get(headerName) !== null) return true;
  }
  return false;
}

function parseUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

function sanitizeBatch<T extends WorkdayImportBatch>(batch: T): T {
  const clone = { ...batch } as Record<string, unknown>;
  delete clone.r2_object_key;
  return clone as T;
}

function sanitizeRow(row: WorkdayImportRowRecord): WorkdayImportRowRecord {
  const clone = { ...row } as Record<string, unknown>;
  delete clone.extracted_cccd_hash;
  delete clone.borrowed_holder_cccd_hash;
  return clone as WorkdayImportRowRecord;
}

function sanitizeRowList(result: WorkdayRowListResult): WorkdayRowListResult {
  return {
    ...result,
    rows: (result.rows ?? []).map(sanitizeRow),
  };
}

async function resolveActor(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
): Promise<{ ok: true; actor: WorkdayActorRef } | { ok: false; response: Response }> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return { ok: false, response: workdayError("WORKDAY_FORBIDDEN") };
  }

  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: workdayError("WORKDAY_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? workdayError("UNAUTHENTICATED")
          : workdayError("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled !== true ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return { ok: false, response: workdayError("ACTOR_NOT_AVAILABLE") };
  }

  if (actor.partner_account != null || actor.worker_account != null) {
    return { ok: false, response: workdayError("WORKDAY_FORBIDDEN") };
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
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
  if (!isSameOriginAuthRequest(request)) {
    return { ok: false, response: workdayError("CSRF_REJECTED") };
  }

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return { ok: false, response: workdayError("CONTENT_TYPE_INVALID") };
  }

  const rawBytes = await readBoundedMultipartBody(request, MAX_JSON_BYTES);
  if (!rawBytes.ok) {
    return { ok: false, response: workdayError("BODY_INVALID") };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(rawBytes.bytes)) as unknown;
  } catch {
    return { ok: false, response: workdayError("BODY_INVALID") };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, response: workdayError("BODY_INVALID") };
  }

  try {
    if (!validateClientBusinessPayload(parsed).ok) {
      return { ok: false, response: workdayError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
    }
  } catch {
    return { ok: false, response: workdayError("WORKDAY_INVALID_INPUT") };
  }

  return { ok: true, body: parsed as Record<string, unknown> };
}

function asTrimmedString(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const t = val.trim();
  return t.length > 0 ? t : null;
}

function asIsoDate(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const t = val.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null;
}

// ---------------------------------------------------------------------------
// Actor Access & Template
// ---------------------------------------------------------------------------

export async function handleGetWorkdayActorAccess(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  const access = await dependencies.repository.getActorAccess(actorRes.actor);
  if (!access.ok) return workdayError(access.code);
  return workdayOk(access.data);
}

export async function handleDownloadWorkdayTemplate(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const access = await dependencies.repository.getActorAccess(actorRes.actor);
  if (!access.ok) return workdayError(access.code);

  const url = parseUrl(request);
  const periodCode = url?.searchParams.get("period_code")?.trim() || undefined;
  const branding = dependencies.resolveBranding
    ? await dependencies.resolveBranding().catch(() => null)
    : null;
  const bytes = await buildWorkdayPayrollTemplateXlsx(
    { period_code: periodCode },
    branding,
  );
  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: buildWorkdayTemplateDownloadHeaders(bytes.byteLength),
  });
}

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

export async function handleListWorkdayPeriods(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  const rawStatus = url?.searchParams.get("status")?.trim().toUpperCase() ?? "";
  let status: "OPEN" | "CLOSED" | null = null;
  if (rawStatus !== "") {
    if (rawStatus !== "OPEN" && rawStatus !== "CLOSED") {
      return workdayError("WORKDAY_INVALID_QUERY");
    }
    status = rawStatus;
  }

  const res = await dependencies.repository.listPeriods({
    ...actorRes.actor,
    status,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk({ periods: res.data });
}

export async function handleUpsertWorkdayPeriod(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
  periodId?: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (periodId !== undefined && !isUuid(periodId)) {
    return workdayError("WORKDAY_INVALID_INPUT");
  }

  const parsed = await parseMutationJson(request);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;

  const rawStatus = asTrimmedString(body.status)?.toUpperCase() ?? "OPEN";
  if (rawStatus !== "OPEN" && rawStatus !== "CLOSED") {
    return workdayError("WORKDAY_INVALID_INPUT");
  }

  const periodCode = asTrimmedString(body.period_code);
  const label = asTrimmedString(body.label);
  const startDate = body.default_start_date === undefined ? null : asIsoDate(body.default_start_date);
  const endDate = body.default_end_date === undefined ? null : asIsoDate(body.default_end_date);

  if (body.default_start_date !== undefined && startDate === null) {
    return workdayError("WORKDAY_INVALID_INPUT");
  }
  if (body.default_end_date !== undefined && endDate === null) {
    return workdayError("WORKDAY_INVALID_INPUT");
  }
  if (!periodId && (!periodCode || !label || !startDate || !endDate)) {
    return workdayError("WORKDAY_INVALID_INPUT");
  }

  const res = await dependencies.repository.upsertPeriod({
    ...actorRes.actor,
    period_id: periodId ?? null,
    period_code: periodCode,
    label,
    default_start_date: startDate,
    default_end_date: endDate,
    status: rawStatus,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk({ period: res.data }, periodId ? 200 : 201);
}

// ---------------------------------------------------------------------------
// Company & Recruiter Aliases
// ---------------------------------------------------------------------------

export async function handleListCompanyAliases(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  const includeInactive = url?.searchParams.get("include_inactive") === "true";
  const res = await dependencies.repository.listCompanyAliases({
    ...actorRes.actor,
    include_inactive: includeInactive,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk({ aliases: res.data });
}

export async function handleUpsertCompanyAlias(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
  aliasId?: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (aliasId !== undefined && !isUuid(aliasId)) {
    return workdayError("WORKDAY_INVALID_INPUT");
  }

  const parsed = await parseMutationJson(request);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;

  const rawAlias = asTrimmedString(body.raw_alias);
  const projectId = asTrimmedString(body.project_id);
  const normalizedAlias = asTrimmedString(body.normalized_alias);
  const active = typeof body.active === "boolean" ? body.active : true;
  if (!rawAlias || !projectId) {
    return workdayError("WORKDAY_INVALID_INPUT");
  }

  const res = await dependencies.repository.upsertCompanyAlias({
    ...actorRes.actor,
    alias_id: aliasId ?? null,
    raw_alias: rawAlias,
    normalized_alias: normalizedAlias,
    project_id: projectId,
    active,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk({ alias: res.data }, aliasId ? 200 : 201);
}

export async function handleDeleteCompanyAlias(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
  aliasId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return workdayError("CSRF_REJECTED");
  if (!isUuid(aliasId)) return workdayError("WORKDAY_INVALID_INPUT");

  const res = await dependencies.repository.deleteCompanyAlias({
    ...actorRes.actor,
    alias_id: aliasId,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk(res.data);
}

export async function handleListRecruiterAliases(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  const includeInactive = url?.searchParams.get("include_inactive") === "true";
  const res = await dependencies.repository.listRecruiterAliases({
    ...actorRes.actor,
    include_inactive: includeInactive,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk({ aliases: res.data });
}

export async function handleUpsertRecruiterAlias(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
  aliasId?: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (aliasId !== undefined && !isUuid(aliasId)) {
    return workdayError("WORKDAY_INVALID_INPUT");
  }

  const parsed = await parseMutationJson(request);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;

  const rawAlias = asTrimmedString(body.raw_alias);
  const normalizedAlias = asTrimmedString(body.normalized_alias);
  const targetAppUserId = asTrimmedString(body.target_app_user_id ?? body.app_user_id);
  const recruiterId = asTrimmedString(body.recruiter_id);
  const rawPool = asTrimmedString(body.pool_code)?.toUpperCase() ?? null;
  const active = typeof body.active === "boolean" ? body.active : true;

  if (!rawAlias) return workdayError("WORKDAY_INVALID_INPUT");
  if (rawPool !== null && rawPool !== "SYSTEM_POOL") {
    return workdayError("WORKDAY_INVALID_INPUT");
  }
  if (targetAppUserId !== null && !isUuid(targetAppUserId)) {
    return workdayError("WORKDAY_INVALID_INPUT");
  }
  if (targetAppUserId === null && rawPool !== "SYSTEM_POOL") {
    return workdayError("WORKDAY_INVALID_INPUT");
  }

  const res = await dependencies.repository.upsertRecruiterAlias({
    ...actorRes.actor,
    alias_id: aliasId ?? null,
    raw_alias: rawAlias,
    normalized_alias: normalizedAlias,
    target_app_user_id: targetAppUserId,
    recruiter_id: recruiterId,
    pool_code: rawPool,
    active,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk({ alias: res.data }, aliasId ? 200 : 201);
}

export async function handleDeleteRecruiterAlias(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
  aliasId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return workdayError("CSRF_REJECTED");
  if (!isUuid(aliasId)) return workdayError("WORKDAY_INVALID_INPUT");

  const res = await dependencies.repository.deleteRecruiterAlias({
    ...actorRes.actor,
    alias_id: aliasId,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk(res.data);
}

// ---------------------------------------------------------------------------
// Policies
// ---------------------------------------------------------------------------

export async function handleListWorkdayPolicies(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  const projectId = url?.searchParams.get("project_id")?.trim() || null;
  const activeOnlyParam = url?.searchParams.get("active_only");
  const activeOnly = activeOnlyParam === null ? true : activeOnlyParam !== "false";

  const res = await dependencies.repository.listPolicies({
    ...actorRes.actor,
    project_id: projectId,
    active_only: activeOnly,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk({ policies: res.data });
}

export async function handleCreateWorkdayPolicyVersion(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const parsed = await parseMutationJson(request);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;

  const projectId = asTrimmedString(body.project_id);
  const rawLabor = asTrimmedString(body.labor_type)?.toUpperCase() ?? "";
  const effectiveFrom = asIsoDate(body.effective_from);
  const effectiveTo =
    body.effective_to === undefined || body.effective_to === null
      ? null
      : asIsoDate(body.effective_to);

  if (!projectId || !WORKDAY_LABOR_TYPES.includes(rawLabor as WorkdayLaborType) || !effectiveFrom) {
    return workdayError("WORKDAY_INVALID_POLICY");
  }
  if (body.effective_to !== undefined && body.effective_to !== null && effectiveTo === null) {
    return workdayError("WORKDAY_INVALID_POLICY");
  }

  const cutoffStartDay =
    body.cutoff_start_day === undefined ? 1 : Number(body.cutoff_start_day);
  const carryoverDays =
    body.carryover_prev_month_days === undefined ? 0 : Number(body.carryover_prev_month_days);
  const dailyRate =
    body.daily_standard_rate_vnd === undefined || body.daily_standard_rate_vnd === null
      ? null
      : Number(body.daily_standard_rate_vnd);

  if (
    !Number.isInteger(cutoffStartDay) ||
    cutoffStartDay < 1 ||
    cutoffStartDay > 28 ||
    !Number.isInteger(carryoverDays) ||
    carryoverDays < 0 ||
    carryoverDays > 15 ||
    (dailyRate !== null && (!Number.isFinite(dailyRate) || dailyRate < 0))
  ) {
    return workdayError("WORKDAY_INVALID_POLICY");
  }

  const rawRules = body.rules ?? [];
  if (!Array.isArray(rawRules)) return workdayError("WORKDAY_INVALID_POLICY");
  const rules: WorkdayReconPolicyRule[] = [];
  for (const item of rawRules) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return workdayError("WORKDAY_INVALID_POLICY");
    }
    const r = item as Record<string, unknown>;
    const ruleCode = asTrimmedString(r.rule_code);
    const label = asTrimmedString(r.label);
    const metric = asTrimmedString(r.metric) as WorkdayPolicyMetricKey | null;
    const operator = asTrimmedString(r.operator) as WorkdayReconPolicyRule["operator"] | null;
    const threshold = Number(r.threshold);
    if (
      !ruleCode ||
      !label ||
      !metric ||
      !POLICY_METRICS.has(metric) ||
      !operator ||
      !WORKDAY_POLICY_OPERATORS.includes(operator) ||
      !Number.isFinite(threshold)
    ) {
      return workdayError("WORKDAY_INVALID_POLICY");
    }
    rules.push({
      rule_code: ruleCode,
      label,
      metric,
      operator,
      threshold,
      required: typeof r.required === "boolean" ? r.required : true,
    });
  }

  const res = await dependencies.repository.createPolicyVersion({
    ...actorRes.actor,
    project_id: projectId,
    labor_type: rawLabor as WorkdayLaborType,
    effective_from: effectiveFrom,
    effective_to: effectiveTo,
    cutoff_start_day: cutoffStartDay,
    carryover_prev_month_days: carryoverDays,
    daily_standard_rate_vnd: dailyRate,
    rules,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk({ policy: res.data }, 201);
}

// ---------------------------------------------------------------------------
// Batches & Upload
// ---------------------------------------------------------------------------

export async function handleListWorkdayBatches(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  const periodId = url?.searchParams.get("period_id")?.trim() || null;
  if (periodId !== null && !isUuid(periodId)) {
    return workdayError("WORKDAY_INVALID_QUERY");
  }

  const res = await dependencies.repository.listBatches({
    ...actorRes.actor,
    period_id: periodId,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk({ batches: res.data.map(sanitizeBatch) });
}

export async function handleGetWorkdayBatch(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
  batchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isUuid(batchId)) return workdayError("WORKDAY_INVALID_INPUT");

  const res = await dependencies.repository.getBatch({
    ...actorRes.actor,
    batch_id: batchId,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk({
    batch: sanitizeBatch(res.data.batch),
    period: res.data.period,
  });
}

export async function handleUploadWorkdayBatch(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return workdayError("CSRF_REJECTED");

  const accessRes = await dependencies.repository.getActorAccess(actorRes.actor);
  if (!accessRes.ok) return workdayError(accessRes.code);
  if (!canManageAnyPayroll(accessRes.data)) {
    return workdayError("WORKDAY_FORBIDDEN");
  }

  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("multipart/form-data")) {
    return workdayError("CONTENT_TYPE_INVALID");
  }

  const bounded = await readBoundedMultipartBody(
    request,
    WORKDAY_MAX_IMPORT_XLSX_BYTES + MULTIPART_OVERHEAD_BYTES,
  );
  if (!bounded.ok) {
    return workdayError("BODY_INVALID");
  }

  let formData: FormData;
  try {
    const reconstructed = new Request(request.url, {
      method: "POST",
      headers: { "content-type": contentType },
      body: Buffer.from(bounded.bytes),
    });
    formData = await reconstructed.formData();
  } catch {
    return workdayError("BODY_INVALID");
  }

  const periodIdRaw = formData.get("period_id");
  const periodId = typeof periodIdRaw === "string" ? periodIdRaw.trim() : "";
  const rawScopeProject = formData.get("scope_project_id");
  let scopeProjectId: string | null = null;
  if (rawScopeProject !== null) {
    if (typeof rawScopeProject !== "string") {
      return workdayError("WORKDAY_INVALID_INPUT");
    }
    const trimmedScope = rawScopeProject.trim();
    if (trimmedScope.length > 0) {
      if (!PROJECT_ID_PATTERN.test(trimmedScope)) {
        return workdayError("WORKDAY_INVALID_INPUT");
      }
      scopeProjectId = trimmedScope;
    }
  }

  if (!canManageScopeProject(accessRes.data, scopeProjectId)) {
    return workdayError("WORKDAY_FORBIDDEN");
  }

  const fileEntry = formData.get("file");
  if (!isUuid(periodId) || !(fileEntry instanceof File)) {
    return workdayError("WORKDAY_INVALID_INPUT");
  }
  if (fileEntry.size === 0 || fileEntry.size > WORKDAY_MAX_IMPORT_XLSX_BYTES) {
    return workdayError("WORKDAY_FILE_INVALID");
  }

  const fileBytes = new Uint8Array(await fileEntry.arrayBuffer());
  const fileName = (fileEntry.name || "workday_payroll.xlsx").trim().slice(0, 180);
  const fileSha256 = createHash("sha256").update(fileBytes).digest("hex");

  const ctxRes = await dependencies.repository.getMatchingContext({
    ...actorRes.actor,
    period_id: periodId,
    project_ids: scopeProjectId ? [scopeProjectId] : null,
  });
  if (!ctxRes.ok) return workdayError(ctxRes.code);

  const parsed = await parseWorkdayPayrollWorkbook(fileBytes, {
    companyAliases: ctxRes.data.company_aliases,
    recruiterAliases: ctxRes.data.recruiter_aliases,
  });
  if (!parsed.ok) {
    return workdayError("WORKDAY_FILE_INVALID", {
      scenario_code: parsed.scenario_code,
      message: parsed.error,
      details: parsed.details ?? null,
    });
  }

  if (scopeProjectId !== null) {
    const hasCrossProjectRow = parsed.rows.some(
      (row) => row.project_id !== null && row.project_id !== scopeProjectId,
    );
    if (hasCrossProjectRow) {
      return workdayError("WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN");
    }
  }

  const rowsForMatching =
    scopeProjectId !== null
      ? parsed.rows.map((row) =>
          row.project_id ? row : { ...row, project_id: scopeProjectId },
        )
      : parsed.rows;

  const matchResults = matchPayrollRowsTier1(rowsForMatching, ctxRes.data.candidates);
  const matchByRowIndex = new Map(matchResults.map((m) => [m.row_index, m]));

  const storage = dependencies.storage;
  if (!storage || !storage.available()) {
    return workdayError("WORKDAY_STORAGE_UNAVAILABLE");
  }

  const batchRef = randomUUID();
  let objectKey: string;
  try {
    objectKey = storage.buildObjectKey(periodId, batchRef, fileSha256);
    await storage.putWorkbook({
      objectKey,
      bytes: fileBytes,
      sha256: fileSha256,
    });
  } catch (err) {
    if (err instanceof WorkdayStorageError) {
      return workdayError("WORKDAY_STORAGE_UNAVAILABLE");
    }
    return workdayError("WORKDAY_STORAGE_UNAVAILABLE");
  }

  const rpcRows = parsed.rows.map((row) => {
    const match = matchByRowIndex.get(row.row_index);
    return {
      sheet_name: parsed.sheet_name,
      row_index: row.row_index,
      company_raw: row.company_raw,
      project_id: row.project_id,
      worker_name_raw: row.worker_name_raw,
      worker_name_norm: row.worker_name_norm,
      factory_worker_code_raw: row.factory_worker_code_raw,
      extracted_cccd_hash: row.extracted_cccd_hash,
      join_date: row.join_date,
      leave_date: row.leave_date,
      recruiter_raw: row.recruiter_raw,
      resolved_recruiter_user_id: row.resolved_recruiter_user_id,
      recruiter_pool_code: row.recruiter_pool_code,
      prev_month_workdays: row.prev_month_workdays,
      hc_workdays: row.hc_workdays,
      cn_workdays: row.cn_workdays,
      holiday_workdays: row.holiday_workdays,
      total_workdays: row.total_workdays,
      total_hours: row.total_hours,
      note_raw: row.note_raw,
      resolved_worker_id: match?.resolved_worker_id ?? null,
      match_tier: match?.match_tier ?? "UNMATCHED",
      match_score: match?.match_score ?? 0,
      match_candidates_json: match?.candidates ?? [],
      ai_match_candidates: [],
      parse_issues: row.parse_issues,
      raw_row: row.raw_row,
      metrics: row.metrics,
    };
  });

  const summaryJson = {
    ...(scopeProjectId ? { scope_project_id: scopeProjectId } : {}),
    trailing_blank_rows_stripped: parsed.trailing_blank_rows_stripped,
    template_guide_rows_skipped: parsed.template_guide_rows_skipped,
    file_audit_flags: parsed.file_audit_flags,
    issue_counts: parsed.issue_counts,
    unmapped_companies: parsed.unmapped_companies,
    unmapped_recruiters: parsed.unmapped_recruiters,
  };

  const created = await dependencies.repository.createBatch({
    ...actorRes.actor,
    period_id: periodId,
    file_name: fileName,
    file_sha256: fileSha256,
    r2_object_key: objectKey,
    file_size_bytes: fileBytes.byteLength,
    schema_version: WORKDAY_SCHEMA_VERSION,
    summary_json: summaryJson,
    rows: rpcRows,
  });

  if (!created.ok) {
    await storage.deleteWorkbook(objectKey).catch(() => undefined);
    return workdayError(created.code);
  }

  return workdayOk(
    {
      batch: sanitizeBatch(created.data),
      preview: {
        sheet_name: parsed.sheet_name,
        total_data_rows: parsed.total_data_rows,
        trailing_blank_rows_stripped: parsed.trailing_blank_rows_stripped,
        file_audit_flags: parsed.file_audit_flags,
        issue_counts: parsed.issue_counts,
        unmapped_companies: parsed.unmapped_companies,
        unmapped_recruiters: parsed.unmapped_recruiters,
      },
    },
    201,
  );
}

export async function handleRematchWorkdayBatch(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
  batchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return workdayError("CSRF_REJECTED");
  if (!isUuid(batchId)) return workdayError("WORKDAY_INVALID_INPUT");

  const accessRes = await dependencies.repository.getActorAccess(actorRes.actor);
  if (!accessRes.ok) return workdayError(accessRes.code);
  if (!canManageAnyPayroll(accessRes.data)) {
    return workdayError("WORKDAY_FORBIDDEN");
  }

  const batchRes = await dependencies.repository.getBatch({
    ...actorRes.actor,
    batch_id: batchId,
  });
  if (!batchRes.ok) return workdayError(batchRes.code);

  const batchScopeProjectId = batchRes.data.batch.scope_project_id ?? null;
  if (!canManageScopeProject(accessRes.data, batchScopeProjectId)) {
    return workdayError("WORKDAY_FORBIDDEN");
  }

  const periodId = batchRes.data.batch.period_id;
  const ctxRes = await dependencies.repository.getMatchingContext({
    ...actorRes.actor,
    period_id: periodId,
    project_ids: batchScopeProjectId ? [batchScopeProjectId] : null,
  });
  if (!ctxRes.ok) return workdayError(ctxRes.code);

  // Collect all rows across pages to rematch non-confirmed rows accurately
  const allRows: WorkdayImportRowRecord[] = [];
  let offset = 0;
  const limit = 500;
  while (true) {
    const page = await dependencies.repository.listRows({
      ...actorRes.actor,
      batch_id: batchId,
      limit,
      offset,
    });
    if (!page.ok) return workdayError(page.code);
    allRows.push(...page.data.rows);
    if (!page.data.has_more || page.data.rows.length === 0) break;
    offset += page.data.rows.length;
  }

  const compMap = new Map(
    ctxRes.data.company_aliases
      .filter((a) => a.active !== false)
      .map((a) => [normalizePayrollAliasKey(a.normalized_alias || a.raw_alias), a.project_id]),
  );
  const recMap = new Map(
    ctxRes.data.recruiter_aliases
      .filter((a) => a.active !== false)
      .map((a) => [normalizePayrollAliasKey(a.normalized_alias || a.raw_alias), a]),
  );

  const mutableRows = allRows.filter(
    (r) => r.match_tier !== "CONFIRMED_MANUAL" && r.match_tier !== "AUTO_DETERMINISTIC",
  );
  const syntheticParsedRows: ParsedPayrollRow[] = mutableRows.map((row) => {
    const compKey = normalizePayrollAliasKey(row.company_raw);
    const recKey = normalizePayrollAliasKey(row.recruiter_raw);
    const mappedProj = compMap.get(compKey) ?? row.project_id;
    let resolvedRecUid = row.resolved_recruiter_user_id;
    let poolCode = row.recruiter_pool_code;
    if (SYSTEM_POOL_RECRUITER_KEYS.has(recKey)) {
      resolvedRecUid = null;
      poolCode = "SYSTEM_POOL";
    } else {
      const ra = recMap.get(recKey);
      if (ra) {
        resolvedRecUid = ra.app_user_id;
        poolCode = ra.pool_code ?? (ra.app_user_id ? null : "SYSTEM_POOL");
      }
    }

    return {
      row_index: row.row_index,
      excel_row_number: row.row_index + 1,
      stt_raw: String(row.row_index),
      company_raw: row.company_raw,
      company_norm: compKey,
      project_id: mappedProj,
      worker_name_raw: row.worker_name_raw,
      worker_name_clean: row.worker_name_norm,
      worker_name_norm: row.worker_name_norm,
      factory_worker_code_raw: row.factory_worker_code_raw,
      team_leader_raw: null,
      duplicate_marker: null,
      extracted_cccd_hash: null,
      has_embedded_cccd: row.has_extracted_cccd,
      join_date: row.join_date,
      join_date_raw: row.join_date ?? "",
      leave_date: row.leave_date,
      leave_date_raw: row.leave_date ?? "",
      is_currently_working: row.leave_date === null,
      prev_month_workdays: row.prev_month_workdays,
      hc_workdays: row.hc_workdays,
      cn_workdays: row.cn_workdays,
      holiday_workdays: row.holiday_workdays,
      total_workdays: row.total_workdays,
      total_hours: row.total_hours,
      total_hours_formula: null,
      recruiter_raw: row.recruiter_raw,
      recruiter_norm: recKey,
      resolved_recruiter_user_id: resolvedRecUid,
      recruiter_pool_code: poolCode,
      note_raw: row.note_raw ?? "",
      parse_issues: row.parse_issues ?? [],
      metrics: [],
      raw_row: {},
    };
  });

  const matchResults = matchPayrollRowsTier1(syntheticParsedRows, ctxRes.data.candidates);
  const byIndex = new Map(mutableRows.map((r) => [r.row_index, r]));
  const rowUpdates = matchResults.map((m) => ({
    row_id: byIndex.get(m.row_index)?.row_id ?? null,
    row_index: m.row_index,
    resolved_worker_id: m.resolved_worker_id,
    match_tier: m.match_tier,
    match_score: m.match_score,
    match_candidates_json: m.candidates,
  }));

  const rematched = await dependencies.repository.rematchBatch({
    ...actorRes.actor,
    batch_id: batchId,
    row_updates: rowUpdates,
  });
  if (!rematched.ok) return workdayError(rematched.code);
  return workdayOk({ batch: sanitizeBatch(rematched.data) });
}

export async function handlePublishWorkdayBatch(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
  batchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return workdayError("CSRF_REJECTED");
  if (!isUuid(batchId)) return workdayError("WORKDAY_INVALID_INPUT");

  const res = await dependencies.repository.publishBatch({
    ...actorRes.actor,
    batch_id: batchId,
  });
  if (!res.ok) return workdayError(res.code);

  // Trigger #1 (fail-open): notify workers that workday check window is open
  void notifyWorkdayCheckOpened({ batch_id: batchId }).catch(() => undefined);

  return workdayOk({
    batch: sanitizeBatch(res.data.batch),
    stale_batch_count: res.data.stale_batch_count,
    ...(res.data.cycle !== undefined ? { cycle: res.data.cycle } : {}),
  });
}

export async function handleFinalizeWorkdayBatch(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
  batchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return workdayError("CSRF_REJECTED");
  if (!isUuid(batchId)) return workdayError("WORKDAY_INVALID_INPUT");

  let forceBeforeDeadline = false;
  const rawContentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (rawContentType !== "") {
    if (rawContentType !== "application/json") {
      return workdayError("CONTENT_TYPE_INVALID");
    }
    const parsed = await parseMutationJson(request);
    if (!parsed.ok) return parsed.response;
    const keys = Object.keys(parsed.body);
    if (keys.some((k) => k !== "force_before_deadline")) {
      return workdayError("WORKDAY_INVALID_INPUT");
    }
    if ("force_before_deadline" in parsed.body) {
      if (typeof parsed.body.force_before_deadline !== "boolean") {
        return workdayError("WORKDAY_INVALID_INPUT");
      }
      forceBeforeDeadline = parsed.body.force_before_deadline;
    }
  } else if (request.body) {
    const rawBytes = await readBoundedMultipartBody(request, MAX_JSON_BYTES);
    if (!rawBytes.ok) return workdayError("BODY_INVALID");
    if (rawBytes.bytes.byteLength > 0) {
      return workdayError("CONTENT_TYPE_INVALID");
    }
  }

  const res = await dependencies.repository.finalizeWorkdayBatch({
    ...actorRes.actor,
    batch_id: batchId,
    force_before_deadline: forceBeforeDeadline,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk({
    batch: sanitizeBatch(res.data.batch),
    auto_confirmed_now_count: res.data.auto_confirmed_now_count,
    confirmation_summary: res.data.confirmation_summary,
    cycle: res.data.cycle,
  });
}

export async function handleListWorkdayProjectCycles(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return workdayError("WORKDAY_INVALID_QUERY");

  const allowedParams = new Set(["period_id", "project_id"]);
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!allowedParams.has(key) || seen.has(key)) {
      return workdayError("WORKDAY_INVALID_QUERY");
    }
    seen.add(key);
  }

  const periodId = url.searchParams.get("period_id")?.trim() ?? "";
  if (!isUuid(periodId)) {
    return workdayError("WORKDAY_INVALID_QUERY");
  }

  const rawProjectId = url.searchParams.get("project_id");
  let projectId: string | null = null;
  if (rawProjectId !== null && rawProjectId.trim() !== "") {
    const trimmed = rawProjectId.trim();
    if (!PROJECT_ID_PATTERN.test(trimmed)) {
      return workdayError("WORKDAY_INVALID_QUERY");
    }
    projectId = trimmed;
  }

  const res = await dependencies.repository.listProjectCycles({
    ...actorRes.actor,
    period_id: periodId,
    project_id: projectId,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk(res.data);
}

export async function handleRejectWorkdayBatch(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
  batchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isUuid(batchId)) return workdayError("WORKDAY_INVALID_INPUT");

  const parsed = await parseMutationJson(request);
  if (!parsed.ok) return parsed.response;
  const reason = asTrimmedString(parsed.body.reason);
  if (!reason || reason.length > 500) return workdayError("WORKDAY_INVALID_INPUT");

  const res = await dependencies.repository.rejectBatch({
    ...actorRes.actor,
    batch_id: batchId,
    reason,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk({ batch: sanitizeBatch(res.data) });
}

// ---------------------------------------------------------------------------
// Rows & Manual Match Confirmation
// ---------------------------------------------------------------------------

export async function handleListWorkdayRows(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  const batchId = url?.searchParams.get("batch_id")?.trim() ?? "";
  if (!isUuid(batchId)) return workdayError("WORKDAY_INVALID_QUERY");

  const projectId = url?.searchParams.get("project_id")?.trim() || null;
  const rawTier = url?.searchParams.get("match_tier")?.trim().toUpperCase() ?? "";
  if (rawTier !== "" && !WORKDAY_MATCH_TIERS.includes(rawTier as (typeof WORKDAY_MATCH_TIERS)[number])) {
    return workdayError("WORKDAY_INVALID_QUERY");
  }

  const search = url?.searchParams.get("search")?.trim() || null;
  const limitRaw = url?.searchParams.get("limit");
  const offsetRaw = url?.searchParams.get("offset");
  const limit = limitRaw ? Number(limitRaw) : 100;
  const offset = offsetRaw ? Number(offsetRaw) : 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500 || !Number.isInteger(offset) || offset < 0) {
    return workdayError("WORKDAY_INVALID_QUERY");
  }

  const res = await dependencies.repository.listRows({
    ...actorRes.actor,
    batch_id: batchId,
    project_id: projectId,
    match_tier: rawTier || null,
    search,
    limit,
    offset,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk(sanitizeRowList(res.data));
}

export async function handleConfirmWorkdayRowMatch(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
  rowId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isUuid(rowId)) return workdayError("WORKDAY_INVALID_INPUT");

  const parsed = await parseMutationJson(request);
  if (!parsed.ok) return parsed.response;
  const workerId = asTrimmedString(parsed.body.worker_id);
  if (!workerId || !isUuid(workerId)) return workdayError("WORKDAY_INVALID_INPUT");

  const res = await dependencies.repository.confirmRowMatch({
    ...actorRes.actor,
    row_id: rowId,
    worker_id: workerId,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk({
    row: res.data.row,
    batch: sanitizeBatch(res.data.batch),
  });
}

export async function handleSearchWorkdayWorkers(
  request: Request,
  dependencies: WorkdayPayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  const projectId = (
    url?.searchParams.get("projectId") ??
    url?.searchParams.get("project_id") ??
    ""
  ).trim();
  if (!projectId) {
    return workdayError("WORKDAY_INVALID_QUERY");
  }

  const search = url?.searchParams.get("search")?.trim() || null;
  const limitRaw = url?.searchParams.get("limit");
  const limit = limitRaw ? Number(limitRaw) : 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    return workdayError("WORKDAY_INVALID_QUERY");
  }

  const res = await dependencies.repository.searchWorkers({
    ...actorRes.actor,
    project_id: projectId,
    search,
    limit,
  });
  if (!res.ok) return workdayError(res.code);
  return workdayOk(res.data);
}
