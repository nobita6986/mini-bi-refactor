import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";
import { verifyCronSecret } from "../auth/cron-auth.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { failJson, isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  notifyJobApplicationUpdate,
  notifyWorkerReferralMilestone,
} from "../worker-notifications/push-bridge.ts";
import {
  crmHttpStatusForError,
  crmUuidSchema,
  parseAcknowledgeIntakeMismatchBody,
  parseAnalyticsSummaryQuery,
  parseAssignOrClaimCyclesBody,
  parseAuditReturnedToWorkBody,
  parseCleanupStandardPoolBody,
  parseConvertTier1ByCccdBody,
  parseCreateAttributionDisputeBody,
  parseCreateManualLeadBody,
  parseDeleteFilterPresetRequest,
  parseEnqueueOffboardingBody,
  parseListAttributionDisputesQuery,
  parseListCampaignsQuery,
  parseListCareCyclesQuery,
  parseListNotificationsQuery,
  parseListOffboardingQuery,
  parseListPmPendingHandoffsQuery,
  parseListReconcileQuery,
  parseListTagsQuery,
  parseLookupEntriesForDisputeBody,
  parseManageStopCareBody,
  parseMarkNotificationsReadBody,
  parsePhoneCheckBody,
  parseRecheckCycleDisputeBody,
  parseRecordContactAttemptBody,
  parseRejectPmHandoffBody,
  parseResolveAttributionDisputeBody,
  parseResolveReconcileBody,
  parseRespondQldaAttributionDisputeBody,
  parseSetCareCycleTagsBody,
  parseSetBranchLeaderScopesBody,
  parseTransferBranchBody,
  parseUpdatePolicyBody,
  parseUpsertAppointmentBody,
  parseUpsertCampaignBody,
  parseUpsertDispatchWeightBody,
  parseUpsertFilterPresetBody,
  parseUpsertTagBody,
  type CrmErrorCode,
  type ParseOutcome,
} from "./crm-contract.ts";
import type { CrmActorRef, CrmRepoResult, CrmRepository } from "./crm-repository.ts";

export const MAX_CRM_JSON_BYTES = 32_768;
export const MAX_CRM_PRIORITY_RECLAIM_CRON_BODY_BYTES = 4_096;
export const DEFAULT_PRIORITY_RECLAIM_LIMIT = 200;
export const MAX_PRIORITY_RECLAIM_LIMIT = 500;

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

export type CrmApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: CrmRepository;
};

export type CrmPriorityReclaimCronDependencies = {
  repository: Pick<CrmRepository, "reclaimExpiredPriorityCyclesInternal">;
  env?: NodeJS.ProcessEnv;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function constantTimeStringEqual(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function verifyCrmCronAuth(
  request: Pick<Request, "headers">,
  env: NodeJS.ProcessEnv,
): { ok: true } | { ok: false; status: 401 | 503; code: "CRON_NOT_CONFIGURED" | "UNAUTHORIZED" } {
  const secret = env.CRON_SECRET;
  if (!secret || secret.trim().length === 0) {
    return { ok: false, status: 503, code: "CRON_NOT_CONFIGURED" };
  }

  const hasCronHeader = request.headers.get("x-cron-secret") !== null;
  const authHeader = request.headers.get("authorization");
  const hasAuthHeader = authHeader !== null;

  if (!hasCronHeader && !hasAuthHeader) {
    return { ok: false, status: 401, code: "UNAUTHORIZED" };
  }

  if (hasCronHeader) {
    const cronCheck = verifyCronSecret(request, env);
    if (!cronCheck.ok) {
      return { ok: false, status: cronCheck.status, code: cronCheck.code };
    }
  }

  if (hasAuthHeader) {
    const match = /^Bearer ([\x21-\x7E]+)$/i.exec(authHeader.trim());
    if (!match || !constantTimeStringEqual(match[1], secret)) {
      return { ok: false, status: 401, code: "UNAUTHORIZED" };
    }
  }

  return { ok: true };
}

function crmError(code: CrmErrorCode): Response {
  return failJson(code, crmHttpStatusForError(code));
}

function crmOk<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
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

async function resolveCrmActor(
  dependencies: CrmApiDependencies,
): Promise<{ ok: true; actor: CrmActorRef } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: crmError("CRM_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? crmError("UNAUTHENTICATED")
          : crmError("ACTOR_NOT_AVAILABLE"),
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
    return { ok: false, response: crmError("ACTOR_NOT_AVAILABLE") };
  }

  return {
    ok: true,
    actor: {
      auth_subject: actor.auth_subject.toLowerCase(),
      app_user_id: actor.app_user_id.toLowerCase(),
    },
  };
}

async function readBoundedJsonBody(
  request: Request,
  options: { allowEmpty?: boolean; maxBytes?: number } = {},
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const maxBytes = options.maxBytes ?? MAX_CRM_JSON_BYTES;
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (!Number.isFinite(declared) || declared < 0 || declared > maxBytes) {
      return {
        ok: false,
        response: crmError(declared > maxBytes ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON"),
      };
    }
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return { ok: false, response: crmError("INVALID_JSON") };
  }

  if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
    return { ok: false, response: crmError("PAYLOAD_TOO_LARGE") };
  }

  if (rawText.trim().length === 0) {
    if (options.allowEmpty) {
      return { ok: true, value: undefined };
    }
    return { ok: false, response: crmError("INVALID_JSON") };
  }

  try {
    return { ok: true, value: JSON.parse(rawText) as unknown };
  } catch {
    return { ok: false, response: crmError("INVALID_JSON") };
  }
}

function checkBaseGuards(
  request: Request,
  enabledFlag: string | undefined,
  requireSameOrigin: boolean,
): Response | null {
  if (enabledFlag !== "true") return crmError("NOT_FOUND");
  if (hasDisallowedAuthorityHeaders(request)) {
    return crmError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (requireSameOrigin && !isSameOriginAuthRequest(request)) {
    return crmError("CSRF_ORIGIN_MISMATCH");
  }
  return null;
}

async function runCrmGet<Q, R>(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
  parseQuery: (url: URL) => ParseOutcome<Q>,
  execute: (actor: CrmActorRef, query: Q) => Promise<CrmRepoResult<R>>,
): Promise<Response> {
  const guardError = checkBaseGuards(request, enabledFlag, false);
  if (guardError) return guardError;

  const url = parseRequestUrl(request);
  if (!url) return crmError("INVALID_QUERY");
  const parsed = parseQuery(url);
  if (!parsed.ok) return crmError(parsed.code);

  const resolvedActor = await resolveCrmActor(dependencies);
  if (!resolvedActor.ok) return resolvedActor.response;

  const outcome = await execute(resolvedActor.actor, parsed.data);
  if (!outcome.ok) return crmError(outcome.code);
  return crmOk(outcome.data);
}

async function runCrmMutation<B, R extends Record<string, unknown>>(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
  parseBody: (url: URL, rawBody: unknown, headerIdempotencyKey: string | null) => ParseOutcome<B>,
  execute: (actor: CrmActorRef, input: B) => Promise<CrmRepoResult<R>>,
  options: { createdStatus?: number; allowEmptyBody?: boolean } = {},
): Promise<Response> {
  const guardError = checkBaseGuards(request, enabledFlag, true);
  if (guardError) return guardError;

  const url = parseRequestUrl(request);
  if (!url) return crmError("INVALID_QUERY");

  const resolvedActor = await resolveCrmActor(dependencies);
  if (!resolvedActor.ok) return resolvedActor.response;

  const bodyResult = await readBoundedJsonBody(request, {
    allowEmpty: options.allowEmptyBody,
  });
  if (!bodyResult.ok) return bodyResult.response;

  const parsed = parseBody(
    url,
    bodyResult.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsed.ok) return crmError(parsed.code);

  const outcome = await execute(resolvedActor.actor, parsed.data);
  if (!outcome.ok) return crmError(outcome.code);

  const isCreated =
    options.createdStatus === 201 && outcome.data.replayed !== true;
  return crmOk(outcome.data, isCreated ? 201 : 200);
}

const NO_PARAMS_PARSE = (url: URL): ParseOutcome<null> =>
  url.searchParams.keys().next().done
    ? { ok: true, data: null }
    : { ok: false, code: "INVALID_QUERY" };

export function handleGetCrmAccess(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(request, enabledFlag, dependencies, NO_PARAMS_PARSE, (actor) =>
    dependencies.repository.getActorAccess(actor),
  );
}

export function handleGetCrmCatalogs(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(request, enabledFlag, dependencies, NO_PARAMS_PARSE, (actor) =>
    dependencies.repository.getCatalogs(actor),
  );
}

export function handleGetCrmToday(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(request, enabledFlag, dependencies, NO_PARAMS_PARSE, (actor) =>
    dependencies.repository.getTodayWorkspace(actor),
  );
}

export function handleGetCrmLeads(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseListCareCyclesQuery(url.searchParams),
    (actor, query) => dependencies.repository.listCareCycles({ ...actor, ...query }),
  );
}

export function handlePostCrmLeads(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (_url, rawBody, headerKey) => parseCreateManualLeadBody(rawBody, headerKey),
    (actor, body) => dependencies.repository.createManualLead({ ...actor, ...body }),
    { createdStatus: 201 },
  );
}

export function handlePostCrmPhoneCheck(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parsePhoneCheckBody(rawBody);
    },
    (actor, body) => dependencies.repository.checkPhoneLive({ ...actor, ...body }),
  );
}

export function handlePostCrmAssign(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (_url, rawBody, headerKey) => parseAssignOrClaimCyclesBody(rawBody, headerKey),
    (actor, body) => dependencies.repository.assignOrClaimCycles({ ...actor, ...body }),
  );
}

export function handleManageStopCare(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody, headerKey) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseManageStopCareBody(rawBody, headerKey);
    },
    (actor, body) => dependencies.repository.manageStopCare({ ...actor, ...body }),
  );
}

export function handlePostCrmLeadTags(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (_url, rawBody, headerKey) => parseSetCareCycleTagsBody(rawBody, headerKey),
    (actor, body) => dependencies.repository.setCareCycleTags({ ...actor, ...body }),
  );
}

export function handleGetCrmLeadDetail(
  request: Request,
  careCycleId: string,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(
    request,
    enabledFlag,
    dependencies,
    (url) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      const parsed = crmUuidSchema.safeParse(careCycleId);
      return parsed.success
        ? { ok: true, data: parsed.data }
        : { ok: false, code: "CRM_VALIDATION_ERROR" };
    },
    (actor, normalizedId) =>
      dependencies.repository.getCareCycleDetail({
        ...actor,
        care_cycle_id: normalizedId,
      }),
  );
}

export function handlePostCrmAttempt(
  request: Request,
  careCycleId: string,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (_url, rawBody, headerKey) =>
      parseRecordContactAttemptBody(careCycleId, rawBody, headerKey),
    (actor, body) =>
      dependencies.repository.recordContactAttempt({ ...actor, ...body }),
    { createdStatus: 201 },
  );
}

export function handlePostCrmAppointment(
  request: Request,
  careCycleId: string,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (_url, rawBody, headerKey) =>
      parseUpsertAppointmentBody(careCycleId, rawBody, headerKey),
    async (actor, body) => {
      const outcome = await dependencies.repository.upsertAppointment({ ...actor, ...body });
      if (outcome.ok) {
        // Trigger #7b (fail-open): interview appointment scheduled
        void notifyJobApplicationUpdate({
          care_cycle_id: careCycleId,
          kind: "INTERVIEW_SCHEDULED",
        }).catch(() => undefined);
      }
      return outcome;
    },
  );
}

export function handlePostCrmConvertTier1(
  request: Request,
  careCycleId: string,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (_url, rawBody, headerKey) =>
      parseConvertTier1ByCccdBody(careCycleId, rawBody, headerKey),
    async (actor, body) => {
      const outcome = await dependencies.repository.convertTier1ByCccd({ ...actor, ...body });
      if (outcome.ok) {
        // Trigger #6 (fail-open): referred candidate entered work
        void notifyWorkerReferralMilestone({
          ref_id: careCycleId,
          milestone: "ENTERED_WORK",
        }).catch(() => undefined);
      }
      return outcome;
    },
  );
}

export function handleGetCrmOffboarding(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseListOffboardingQuery(url.searchParams),
    (actor, query) =>
      dependencies.repository.listOffboardingCandidates({ ...actor, ...query }),
  );
}

export function handlePostCrmOffboardingEnqueue(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (_url, rawBody, headerKey) => parseEnqueueOffboardingBody(rawBody, headerKey),
    (actor, body) =>
      dependencies.repository.enqueueOffboardingCandidates({ ...actor, ...body }),
  );
}

export function handleGetCrmReconcile(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseListReconcileQuery(url.searchParams),
    (actor, query) =>
      dependencies.repository.listReconcileQueue({ ...actor, ...query }),
  );
}

export function handlePostCrmResolveReconcile(
  request: Request,
  conversionId: string,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (_url, rawBody, headerKey) =>
      parseResolveReconcileBody(conversionId, rawBody, headerKey),
    (actor, body) =>
      dependencies.repository.resolveReconcileConversion({ ...actor, ...body }),
  );
}

export function handleGetCrmPolicy(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(request, enabledFlag, dependencies, NO_PARAMS_PARSE, (actor) =>
    dependencies.repository.getPolicyAndPresets(actor),
  );
}

export function handlePatchCrmPolicy(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (_url, rawBody, headerKey) => parseUpdatePolicyBody(rawBody, headerKey),
    (actor, body) =>
      dependencies.repository.updatePolicySettings({ ...actor, ...body }),
  );
}

export function handlePostCrmPresets(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (_url, rawBody, headerKey) => parseUpsertFilterPresetBody(rawBody, headerKey),
    (actor, body) =>
      dependencies.repository.upsertFilterPreset({ ...actor, ...body }),
  );
}

export function handleDeleteCrmPreset(
  request: Request,
  presetId: string,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody, headerKey) =>
      parseDeleteFilterPresetRequest(presetId, url.searchParams, rawBody, headerKey),
    (actor, body) =>
      dependencies.repository.deleteFilterPreset({ ...actor, ...body }),
    { allowEmptyBody: true },
  );
}

export function handleGetCrmCampaigns(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseListCampaignsQuery(url.searchParams),
    (actor, query) => dependencies.repository.listCampaigns({ ...actor, ...query }),
  );
}

export function handlePostCrmCampaigns(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (_url, rawBody, headerKey) => parseUpsertCampaignBody(rawBody, headerKey),
    (actor, body) => dependencies.repository.upsertCampaign({ ...actor, ...body }),
  );
}

export function handleGetCrmTags(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseListTagsQuery(url.searchParams),
    (actor, query) => dependencies.repository.listTags({ ...actor, ...query }),
  );
}

export function handlePostCrmTags(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (_url, rawBody, headerKey) => parseUpsertTagBody(rawBody, headerKey),
    (actor, body) => dependencies.repository.upsertTag({ ...actor, ...body }),
  );
}

export function handleGetCrmAnalytics(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseAnalyticsSummaryQuery(url.searchParams),
    async (actor, query) => {
      const outcome = await dependencies.repository.getAnalyticsSummary({
        ...actor,
        ...query,
      });
      if (!outcome.ok) return outcome;

      const summary = outcome.data;
      if (
        !Array.isArray(summary?.by_mkt_staff) ||
        summary.by_mkt_staff.length === 0 ||
        typeof dependencies.repository.listDispatchWeights !== "function"
      ) {
        return outcome;
      }

      try {
        const weightsOutcome = await dependencies.repository.listDispatchWeights(actor);
        if (!weightsOutcome.ok) return outcome;
        const payload = weightsOutcome.data as {
          items?: Array<{ app_user_id?: string; is_telesale?: boolean }>;
        };
        if (!Array.isArray(payload?.items)) return outcome;

        const telesaleIds = new Set<string>();
        for (const item of payload.items) {
          if (item?.app_user_id && item.is_telesale === true) {
            telesaleIds.add(item.app_user_id);
          }
        }
        return {
          ok: true,
          data: {
            ...summary,
            by_mkt_staff: summary.by_mkt_staff.map((row) => ({
              ...row,
              is_telesale:
                row.is_telesale === true || telesaleIds.has(row.app_user_id),
            })),
          },
        };
      } catch {
        return outcome;
      }
    },
  );
}

export function handleGetCrmDispatchWeights(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(request, enabledFlag, dependencies, NO_PARAMS_PARSE, (actor) =>
    dependencies.repository.listDispatchWeights(actor),
  );
}

export function handlePostCrmDispatchWeights(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody, headerKey) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseUpsertDispatchWeightBody(rawBody, headerKey);
    },
    (actor, body) => dependencies.repository.upsertDispatchWeight({ ...actor, ...body }),
  );
}

export function handleGetCrmBranchLeaders(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(request, enabledFlag, dependencies, NO_PARAMS_PARSE, (actor) => {
    if (typeof dependencies.repository.listBranchLeaderScopes !== "function") {
      return Promise.resolve({ ok: false, code: "CRM_UNAVAILABLE" as CrmErrorCode });
    }
    return dependencies.repository.listBranchLeaderScopes(actor);
  });
}

export function handlePutCrmBranchLeaderScopes(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody, headerKey) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseSetBranchLeaderScopesBody(rawBody, headerKey);
    },
    (actor, body) => {
      if (typeof dependencies.repository.setBranchLeaderScopes !== "function") {
        return Promise.resolve({ ok: false, code: "CRM_UNAVAILABLE" as CrmErrorCode });
      }
      return dependencies.repository.setBranchLeaderScopes({ ...actor, ...body });
    },
  );
}

export function handleTransferCrmLeadsToBranch(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody, headerKey) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseTransferBranchBody(rawBody, headerKey);
    },
    (actor, body) => {
      if (typeof dependencies.repository.transferCyclesToBranch !== "function") {
        return Promise.resolve({ ok: false, code: "CRM_UNAVAILABLE" as CrmErrorCode });
      }
      return dependencies.repository.transferCyclesToBranch({ ...actor, ...body });
    },
  );
}

export async function handlePostCrmPriorityReclaimCron(
  request: Request,
  dependencies: CrmPriorityReclaimCronDependencies,
): Promise<Response> {
  const env = dependencies.env ?? process.env;
  const auth = verifyCrmCronAuth(request, env);
  if (!auth.ok) {
    return failJson(auth.code, auth.status);
  }

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== undefined && contentType !== "" && contentType !== "application/json") {
    return failJson("CONTENT_TYPE_INVALID", 400);
  }

  const body = await readBoundedJsonBody(request, {
    allowEmpty: true,
    maxBytes: MAX_CRM_PRIORITY_RECLAIM_CRON_BODY_BYTES,
  });
  if (!body.ok) return body.response;

  let limit = DEFAULT_PRIORITY_RECLAIM_LIMIT;
  if (body.value !== undefined) {
    if (!isRecord(body.value)) {
      return failJson("INVALID_CRON_PAYLOAD", 400);
    }
    for (const key of Object.keys(body.value)) {
      if (key !== "limit") {
        return failJson("INVALID_CRON_PAYLOAD", 400);
      }
    }
    const rawLimit = body.value.limit;
    if (rawLimit !== undefined && rawLimit !== null) {
      if (
        typeof rawLimit !== "number" ||
        !Number.isSafeInteger(rawLimit) ||
        rawLimit < 1 ||
        rawLimit > MAX_PRIORITY_RECLAIM_LIMIT
      ) {
        return failJson("INVALID_CRON_PAYLOAD", 400);
      }
      limit = rawLimit;
    }
  }

  const outcome = await dependencies.repository.reclaimExpiredPriorityCyclesInternal({
    limit,
  });
  if (!outcome.ok) {
    return failJson("CRM_UNAVAILABLE", 500);
  }
  return crmOk(outcome.data, 200);
}

// Notifications intentionally skip crm_resolve_actor_access so pure internal
// Project Managers (without CRM roles) can receive PROJECT_APPOINTMENT alerts;
// the RPC itself returns 0-PII empty data for BOD-only/non-CRM/non-PM actors.
export function handleGetCrmNotifications(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseListNotificationsQuery(url.searchParams),
    (actor, query) =>
      dependencies.repository.listNotifications({ ...actor, ...query }),
  );
}

export function handlePostCrmNotificationsRead(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseMarkNotificationsReadBody(rawBody);
    },
    (actor, body) =>
      dependencies.repository.markNotificationsRead({ ...actor, ...body }),
  );
}

export function handlePostCrmDisputesLookup(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseLookupEntriesForDisputeBody(rawBody);
    },
    (actor, body) =>
      dependencies.repository.lookupEntriesForDispute({ ...actor, ...body }),
  );
}

export function handleGetCrmDisputes(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseListAttributionDisputesQuery(url.searchParams),
    (actor, query) =>
      dependencies.repository.listAttributionDisputes({ ...actor, ...query }),
  );
}

export function handlePostCrmDisputes(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody, headerKey) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseCreateAttributionDisputeBody(rawBody, headerKey);
    },
    (actor, body) =>
      dependencies.repository.createAttributionDispute({ ...actor, ...body }),
    { createdStatus: 201 },
  );
}

export function handlePostCrmResolveDispute(
  request: Request,
  disputeId: string,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody, headerKey) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseResolveAttributionDisputeBody(disputeId, rawBody, headerKey);
    },
    (actor, body) =>
      dependencies.repository.resolveAttributionDispute({ ...actor, ...body }),
  );
}

// PM pending handoffs intentionally skip crm_resolve_actor_access so pure internal
// Project Managers (without CRM roles) can list and reject handoffs for their
// managed projects; SQL RPC enforces PM / global entry_admin / Full Admin scope
// and rejects external / disabled / BOD-only actors with 403.
export function handleGetCrmHandoffs(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseListPmPendingHandoffsQuery(url.searchParams),
    (actor, query) =>
      dependencies.repository.listPmPendingHandoffs({ ...actor, ...query }),
  );
}

export function handlePostCrmRejectHandoff(
  request: Request,
  conversionId: string,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody, headerKey) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseRejectPmHandoffBody(conversionId, rawBody, headerKey);
    },
    (actor, body) =>
      dependencies.repository.rejectPmHandoff({ ...actor, ...body }),
  );
}

export function handlePostCrmAcknowledgeIntakeMismatch(
  request: Request,
  careCycleId: string,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody, headerKey) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseAcknowledgeIntakeMismatchBody(careCycleId, rawBody, headerKey);
    },
    (actor, body) =>
      dependencies.repository.acknowledgeIntakeMismatch({ ...actor, ...body }),
    { allowEmptyBody: true },
  );
}

export function handlePostCrmRecheckCycleDispute(
  request: Request,
  careCycleId: string,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody, headerKey) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseRecheckCycleDisputeBody(careCycleId, rawBody, headerKey);
    },
    (actor, body) =>
      dependencies.repository.recheckCycleDisputeStatus({ ...actor, ...body }),
    { allowEmptyBody: true },
  );
}

export function handlePostCrmRespondQldaDispute(
  request: Request,
  disputeId: string,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody, headerKey) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseRespondQldaAttributionDisputeBody(disputeId, rawBody, headerKey);
    },
    (actor, body) =>
      dependencies.repository.respondQldaAttributionDispute({ ...actor, ...body }),
  );
}

export function handlePostCrmLeadsCleanupStandard(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody, headerKey) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseCleanupStandardPoolBody(rawBody, headerKey);
    },
    (actor, body) =>
      dependencies.repository.cleanupPoolByStandardRules({ ...actor, ...body }),
    { allowEmptyBody: true },
  );
}

export function handlePostCrmLeadsAuditReturnedToWork(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmApiDependencies,
): Promise<Response> {
  return runCrmMutation(
    request,
    enabledFlag,
    dependencies,
    (url, rawBody, headerKey) => {
      if (!url.searchParams.keys().next().done) {
        return { ok: false, code: "INVALID_QUERY" };
      }
      return parseAuditReturnedToWorkBody(rawBody, headerKey);
    },
    (actor, body) =>
      dependencies.repository.auditReturnedToWorkLeads({ ...actor, ...body }),
    { allowEmptyBody: true },
  );
}
