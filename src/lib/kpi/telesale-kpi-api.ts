import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";
import { verifyCronSecret } from "../auth/cron-auth.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { failJson, isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  parseCompletePostHireTaskBody,
  parseCreatePolicyVersionBody,
  parseCronRecomputeBody,
  parseGetDailyDetailQuery,
  parseGetInterviewConfirmationQuery,
  parseGetQuarterlyAnnualQuery,
  parseListMonthlyQuery,
  parseListPostHireTasksQuery,
  parseRecomputePeriodBody,
  parseRecordAdjustmentBody,
  parseSubmitInterviewConfirmationBody,
  parseTransitionMonthStatusBody,
  parseUpsertCompensationProfileBody,
  telesaleKpiHttpStatusForError,
  type ParseOutcome,
  type TelesaleKpiErrorCode,
} from "./telesale-kpi-contract.ts";
import type {
  TelesaleKpiActorRef,
  TelesaleKpiRepoResult,
  TelesaleKpiRepository,
} from "./telesale-kpi-repository.ts";
import { buildTelesaleKpiExcelResponse } from "./telesale-kpi-export.ts";
import {
  parseYearAndQuarterFromMonth,
  type TelesaleKpiMonthlyDashboardPayload,
  type TelesaleKpiQuarterlyAnnualPayload,
} from "./telesale-kpi-types.ts";

export const MAX_KPI_JSON_BYTES = 65_536;
export const MAX_KPI_CRON_BODY_BYTES = 4_096;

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

export type TelesaleKpiApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: TelesaleKpiRepository;
};

export type TelesaleKpiCronDependencies = {
  repository: Pick<TelesaleKpiRepository, "recomputeCronInternal">;
  env?: NodeJS.ProcessEnv;
};

function kpiError(code: TelesaleKpiErrorCode): Response {
  return failJson(code, telesaleKpiHttpStatusForError(code));
}

function kpiOk<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
}

function constantTimeStringEqual(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function verifyKpiCronAuth(
  request: Pick<Request, "headers">,
  env: NodeJS.ProcessEnv,
): { ok: true } | { ok: false; code: "CRON_NOT_CONFIGURED" | "UNAUTHORIZED" } {
  const secret = env.CRON_SECRET;
  if (!secret || secret.trim().length === 0) {
    return { ok: false, code: "CRON_NOT_CONFIGURED" };
  }

  const hasCronHeader = request.headers.get("x-cron-secret") !== null;
  const authHeader = request.headers.get("authorization");
  const hasAuthHeader = authHeader !== null;

  if (!hasCronHeader && !hasAuthHeader) {
    return { ok: false, code: "UNAUTHORIZED" };
  }

  if (hasCronHeader) {
    const check = verifyCronSecret(request, env);
    if (!check.ok) return { ok: false, code: check.code };
  }

  if (hasAuthHeader) {
    const match = /^Bearer ([\x21-\x7E]+)$/i.exec(authHeader.trim());
    if (!match || !constantTimeStringEqual(match[1], secret)) {
      return { ok: false, code: "UNAUTHORIZED" };
    }
  }

  return { ok: true };
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  for (const headerName of DISALLOWED_AUTHORITY_HEADERS) {
    if (request.headers.get(headerName) !== null) {
      return true;
    }
  }
  return false;
}

function parseRequestUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

async function resolveKpiActor(
  dependencies: TelesaleKpiApiDependencies,
): Promise<{ ok: true; actor: TelesaleKpiActorRef } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: kpiError("KPI_UNAVAILABLE") };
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
    actor.partner_account !== undefined ||
    actor.worker_account !== undefined ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return { ok: false, response: kpiError("ACTOR_NOT_AVAILABLE") };
  }

  return {
    ok: true,
    actor: {
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
    },
  };
}

async function readJsonBody(
  request: Request,
  maxBytes = MAX_KPI_JSON_BYTES,
  allowEmpty = false,
): Promise<{ ok: true; body: unknown } | { ok: false; code: TelesaleKpiErrorCode }> {
  const rawLength = request.headers.get("content-length");
  if (rawLength !== null) {
    const parsedLength = Number(rawLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return { ok: false, code: "PAYLOAD_TOO_LARGE" };
    }
  }

  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, code: "INVALID_JSON" };
  }

  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    return { ok: false, code: "PAYLOAD_TOO_LARGE" };
  }

  if (text.trim().length === 0) {
    return allowEmpty ? { ok: true, body: {} } : { ok: false, code: "INVALID_JSON" };
  }

  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return { ok: false, code: "INVALID_JSON" };
  }
}

function respondRepoResult<T>(result: TelesaleKpiRepoResult<T>, okStatus = 200): Response {
  if (!result.ok) {
    return kpiError(result.code);
  }
  return kpiOk(result.data, okStatus);
}

async function guardGetRequest(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<
  | { ok: true; actor: TelesaleKpiActorRef; url: URL }
  | { ok: false; response: Response }
> {
  if (directEntryEnabled !== "true") {
    return { ok: false, response: kpiError("DIRECT_ENTRY_DISABLED") };
  }
  if (hasDisallowedAuthorityHeaders(request)) {
    return { ok: false, response: kpiError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
  }
  const url = parseRequestUrl(request);
  if (!url) {
    return { ok: false, response: kpiError("VALIDATION_ERROR") };
  }
  const actorRes = await resolveKpiActor(dependencies);
  if (!actorRes.ok) {
    return actorRes;
  }
  return { ok: true, actor: actorRes.actor, url };
}

async function guardPostRequest<T>(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
  parseBody: (body: unknown) => ParseOutcome<T>,
  allowEmptyBody = false,
): Promise<
  | { ok: true; actor: TelesaleKpiActorRef; input: T }
  | { ok: false; response: Response }
> {
  if (directEntryEnabled !== "true") {
    return { ok: false, response: kpiError("DIRECT_ENTRY_DISABLED") };
  }
  if (!isSameOriginAuthRequest(request)) {
    return { ok: false, response: kpiError("CSRF_REJECTED") };
  }
  if (hasDisallowedAuthorityHeaders(request)) {
    return { ok: false, response: kpiError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
  }
  const actorRes = await resolveKpiActor(dependencies);
  if (!actorRes.ok) {
    return actorRes;
  }
  const rawBody = await readJsonBody(request, MAX_KPI_JSON_BYTES, allowEmptyBody);
  if (!rawBody.ok) {
    return { ok: false, response: kpiError(rawBody.code) };
  }
  const parsed = parseBody(rawBody.body);
  if (!parsed.ok) {
    return { ok: false, response: kpiError(parsed.code) };
  }
  return { ok: true, actor: actorRes.actor, input: parsed.data };
}

export async function handleGetTelesaleKpiAccess(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardGetRequest(request, directEntryEnabled, dependencies);
  if (!guard.ok) return guard.response;
  return respondRepoResult(await dependencies.repository.resolveActorAccess(guard.actor));
}

export async function handleGetTelesaleKpiPolicy(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardGetRequest(request, directEntryEnabled, dependencies);
  if (!guard.ok) return guard.response;
  return respondRepoResult(await dependencies.repository.getPolicy(guard.actor));
}

export async function handlePostTelesaleKpiPolicy(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardPostRequest(
    request,
    directEntryEnabled,
    dependencies,
    parseCreatePolicyVersionBody,
  );
  if (!guard.ok) return guard.response;
  return respondRepoResult(
    await dependencies.repository.createPolicyVersion(guard.actor, guard.input),
    201,
  );
}

export async function handlePostTelesaleKpiCompensation(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardPostRequest(
    request,
    directEntryEnabled,
    dependencies,
    parseUpsertCompensationProfileBody,
  );
  if (!guard.ok) return guard.response;
  return respondRepoResult(
    await dependencies.repository.upsertCompensationProfile(guard.actor, guard.input),
    201,
  );
}

export async function handleGetTelesaleKpiMonthly(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardGetRequest(request, directEntryEnabled, dependencies);
  if (!guard.ok) return guard.response;
  const parsed = parseListMonthlyQuery(guard.url.searchParams);
  if (!parsed.ok) return kpiError(parsed.code);
  return respondRepoResult(
    await dependencies.repository.getMonthlyDashboard(guard.actor, parsed.data),
  );
}

export async function handleGetTelesaleKpiDaily(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardGetRequest(request, directEntryEnabled, dependencies);
  if (!guard.ok) return guard.response;
  const parsed = parseGetDailyDetailQuery(guard.url.searchParams);
  if (!parsed.ok) return kpiError(parsed.code);
  return respondRepoResult(await dependencies.repository.getDailyDetail(guard.actor, parsed.data));
}

export async function handlePostTelesaleKpiRecompute(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardPostRequest(
    request,
    directEntryEnabled,
    dependencies,
    parseRecomputePeriodBody,
    true,
  );
  if (!guard.ok) return guard.response;
  return respondRepoResult(await dependencies.repository.recomputePeriod(guard.actor, guard.input));
}

export async function handlePostTelesaleKpiAdjustment(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardPostRequest(
    request,
    directEntryEnabled,
    dependencies,
    parseRecordAdjustmentBody,
  );
  if (!guard.ok) return guard.response;
  return respondRepoResult(
    await dependencies.repository.recordAdjustment(guard.actor, guard.input),
    201,
  );
}

export async function handlePostTelesaleKpiMonthStatus(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardPostRequest(
    request,
    directEntryEnabled,
    dependencies,
    parseTransitionMonthStatusBody,
  );
  if (!guard.ok) return guard.response;
  return respondRepoResult(
    await dependencies.repository.transitionMonthStatus(guard.actor, guard.input),
  );
}

export async function handleGetTelesaleKpiQuarterlyAnnual(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardGetRequest(request, directEntryEnabled, dependencies);
  if (!guard.ok) return guard.response;
  const parsed = parseGetQuarterlyAnnualQuery(guard.url.searchParams);
  if (!parsed.ok) return kpiError(parsed.code);
  return respondRepoResult(
    await dependencies.repository.getQuarterlyAndAnnual(guard.actor, parsed.data),
  );
}

export async function handleExportTelesaleKpiExcel(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardGetRequest(request, directEntryEnabled, dependencies);
  if (!guard.ok) return guard.response;
  const parsed = parseListMonthlyQuery(guard.url.searchParams);
  if (!parsed.ok) return kpiError(parsed.code);

  const dashboardRes = await dependencies.repository.getMonthlyDashboard(guard.actor, parsed.data);
  if (!dashboardRes.ok) {
    return kpiError(dashboardRes.code);
  }
  const dashboard = dashboardRes.data as unknown as TelesaleKpiMonthlyDashboardPayload;
  const { year, quarter } = parseYearAndQuarterFromMonth(dashboard.period_month);

  const qaRes = await dependencies.repository
    .getQuarterlyAndAnnual(guard.actor, {
      year,
      quarter,
      target_app_user_id: parsed.data.target_app_user_id,
    })
    .catch(() => null);

  const quarterlyAnnual = qaRes?.ok
    ? (qaRes.data as unknown as TelesaleKpiQuarterlyAnnualPayload)
    : null;

  const targetEmployeeCode =
    parsed.data.target_app_user_id && dashboard.monthly_snapshots?.length === 1
      ? dashboard.monthly_snapshots[0]?.employee_code ?? null
      : null;

  try {
    return await buildTelesaleKpiExcelResponse({
      dashboard,
      quarterlyAnnual,
      targetEmployeeCode,
    });
  } catch {
    return kpiError("KPI_UNAVAILABLE");
  }
}

export async function handleGetCrmPostHireTasks(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardGetRequest(request, directEntryEnabled, dependencies);
  if (!guard.ok) return guard.response;
  const parsed = parseListPostHireTasksQuery(guard.url.searchParams);
  if (!parsed.ok) return kpiError(parsed.code);
  return respondRepoResult(await dependencies.repository.listPostHireTasks(guard.actor, parsed.data));
}

export async function handlePostCrmPostHireCompleteTask(
  request: Request,
  taskId: string,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  if (!isUuid(taskId)) {
    return kpiError("VALIDATION_ERROR");
  }
  const guard = await guardPostRequest(
    request,
    directEntryEnabled,
    dependencies,
    parseCompletePostHireTaskBody,
  );
  if (!guard.ok) return guard.response;
  return respondRepoResult(
    await dependencies.repository.completePostHireTask(guard.actor, taskId, guard.input),
  );
}

export async function handleGetCrmInterviewConfirmation(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardGetRequest(request, directEntryEnabled, dependencies);
  if (!guard.ok) return guard.response;
  const parsed = parseGetInterviewConfirmationQuery(guard.url.searchParams);
  if (!parsed.ok) return kpiError(parsed.code);
  return respondRepoResult(
    await dependencies.repository.getInterviewConfirmation(guard.actor, parsed.data),
  );
}

export async function handlePostCrmInterviewConfirmation(
  request: Request,
  directEntryEnabled: string | undefined,
  dependencies: TelesaleKpiApiDependencies,
): Promise<Response> {
  const guard = await guardPostRequest(
    request,
    directEntryEnabled,
    dependencies,
    parseSubmitInterviewConfirmationBody,
    true,
  );
  if (!guard.ok) return guard.response;
  return respondRepoResult(
    await dependencies.repository.submitInterviewConfirmation(guard.actor, guard.input),
  );
}

export async function handlePostTelesaleKpiRecomputeCron(
  request: Request,
  dependencies: TelesaleKpiCronDependencies,
): Promise<Response> {
  const env = dependencies.env ?? process.env;
  const auth = verifyKpiCronAuth(request, env);
  if (!auth.ok) {
    return kpiError(auth.code);
  }
  const rawBody = await readJsonBody(request, MAX_KPI_CRON_BODY_BYTES, true);
  if (!rawBody.ok) {
    return kpiError(rawBody.code);
  }
  const parsed = parseCronRecomputeBody(rawBody.body);
  if (!parsed.ok) {
    return kpiError(parsed.code);
  }
  return respondRepoResult(
    await dependencies.repository.recomputeCronInternal(parsed.data.business_date),
  );
}
