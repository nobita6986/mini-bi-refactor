import "server-only";

import { checkSameOriginRequest } from "../ai/gateway/http-guards.mjs";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import type { DirectEntryActor } from "../auth/direct-entry-v2.ts";
import { isUuid } from "../http/direct-entry-api-guard.ts";
import {
  inspectSalaryAdvanceEvidenceContent,
  type SalaryAdvanceEvidenceStorage,
} from "../salary-advance/r2-salary-advance-evidence-storage.ts";
import type { WorkdayPayrollStorage } from "../workday-payroll/r2-storage.ts";
import {
  WORKER_DISALLOWED_AUTHORITY_HEADERS,
  WORKER_MAX_BODY_BYTES,
  containsForbiddenWorkerPayloadKey,
  parseAdminCorrectWorkerCccdBody,
  parseAdminResetWorkerPasswordBody,
  parseAdminSetWorkerUsernameBody,
  parseAdminWorkerReasonIdempotencyBody,
  parseProvisionWorkerBody,
  parseProvisionWorkerProfileBody,
  parseReconcileWorkerLinkBody,
  parseWorkerEpisodesQuery,
  parseWorkerPortalConfirmPayslipBody,
  parseWorkerPortalConfirmWorkdayBody,
  parseWorkerPortalEvidenceVersionParam,
  parseWorkerPortalPayslipsQuery,
  parseWorkerPortalSalaryAdvancesQuery,
  parseWorkerPortalWorkdayCheckQuery,
  workerPortalHttpStatusForError,
  type WorkerErrorDetails,
  type WorkerParseResult,
  type WorkerPortalErrorCode,
} from "./contract.ts";
import {
  provisionWorkerAccount,
  provisionWorkerProfileAccount,
  type WorkerProvisionAuth,
  type WorkerProvisioningDeps,
} from "./provisioning.ts";
import type { WorkerPortalRepository } from "./repository.ts";
import {
  resolveWorkerPortalSession,
  type WorkerPortalSessionActor,
} from "./session-context.ts";

const WORKER_SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

export type WorkerPortalApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: WorkerPortalRepository;
  auth?: Partial<WorkerProvisionAuth>;
};

function workerJson(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: WORKER_SECURITY_HEADERS });
}

function workerFail(
  code: WorkerPortalErrorCode,
  status?: number,
  details?: WorkerErrorDetails,
): Response {
  const body: Record<string, unknown> = { ok: false, code };
  if (details?.current_version !== undefined) {
    body.current_version = details.current_version;
  }
  if (details?.reasons !== undefined) {
    body.reasons = details.reasons;
  }
  return workerJson(body, status ?? workerPortalHttpStatusForError(code));
}

function workerOk<T extends Record<string, unknown>>(
  payload: T,
  status = 200,
): Response {
  return workerJson({ ok: true, ...payload }, status);
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  return WORKER_DISALLOWED_AUTHORITY_HEADERS.some(
    (name) => request.headers.get(name) !== null,
  );
}

function checkGuards(
  request: Request,
  enabledFlag: string | undefined,
  options: { requireSameOrigin?: boolean } = {},
): Response | null {
  if (enabledFlag !== "true") {
    return workerFail("NOT_FOUND", 404);
  }
  if (options.requireSameOrigin) {
    const origin = checkSameOriginRequest({
      origin: request.headers.get("origin"),
      host: request.headers.get("host"),
      secFetchSite: request.headers.get("sec-fetch-site"),
    });
    if (!origin.ok) {
      return workerFail("CSRF_REJECTED", 403);
    }
  }
  if (hasDisallowedAuthorityHeaders(request)) {
    return workerFail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  return null;
}

async function readBoundedWorkerJson(
  request: Request,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    return { ok: false, response: workerFail("WORKER_INVALID", 400) };
  }
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim();
    if (!/^\d+$/.test(trimmed) || Number(trimmed) > WORKER_MAX_BODY_BYTES) {
      return { ok: false, response: workerFail("WORKER_INVALID", 400) };
    }
  }
  if (!request.body) {
    return { ok: false, response: workerFail("WORKER_INVALID", 400) };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > WORKER_MAX_BODY_BYTES) {
        await reader.cancel();
        return { ok: false, response: workerFail("WORKER_INVALID", 400) };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return {
      ok: true,
      value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    };
  } catch {
    return { ok: false, response: workerFail("WORKER_INVALID", 400) };
  } finally {
    reader.releaseLock();
  }
}

function parseRequestUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

function checkIdempotencyHeaderMismatch(
  request: Request,
  bodyKey: string,
): Response | null {
  const header = request.headers.get("idempotency-key");
  if (header !== null && header !== bodyKey) {
    return workerFail("IDEMPOTENCY_KEY_MISMATCH", 400);
  }
  return null;
}

async function resolveOperatorOrAdminActor(
  deps: Pick<WorkerPortalApiDependencies, "resolveSession">,
): Promise<
  | { ok: true; actor: DirectEntryActor }
  | { ok: false; response: Response }
> {
  let session: DirectEntrySessionResult;
  try {
    session = await deps.resolveSession();
  } catch {
    return { ok: false, response: workerFail("WORKER_UNAVAILABLE", 503) };
  }

  if (!session.actor.ok) {
    if (session.actor.reason === "UNAUTHENTICATED") {
      return { ok: false, response: workerFail("UNAUTHENTICATED", 401) };
    }
    if (session.actor.reason === "ACTOR_DISABLED") {
      return { ok: false, response: workerFail("ACTOR_DISABLED", 403) };
    }
    if (session.actor.reason === "ACTOR_PENDING_ACTIVATION") {
      return { ok: false, response: workerFail("PARTNER_FORBIDDEN", 403) };
    }
    return { ok: false, response: workerFail("ACTOR_NOT_AVAILABLE", 403) };
  }

  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled !== true ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return { ok: false, response: workerFail("ACTOR_NOT_AVAILABLE", 403) };
  }
  if (actor.worker_account !== undefined) {
    return { ok: false, response: workerFail("WORKER_FORBIDDEN", 403) };
  }
  if (actor.partner_account !== undefined) {
    return { ok: false, response: workerFail("PARTNER_FORBIDDEN", 403) };
  }
  return { ok: true, actor };
}

async function resolvePortalWorker(
  deps: Pick<WorkerPortalApiDependencies, "resolveSession">,
  enabledFlag: string | undefined,
): Promise<
  | { ok: true; worker: WorkerPortalSessionActor }
  | { ok: false; response: Response }
> {
  const resolved = await resolveWorkerPortalSession({
    resolveSession: deps.resolveSession,
    enabledFlag,
  });
  if (!resolved.ok) {
    return {
      ok: false,
      response: workerFail(resolved.code, resolved.status),
    };
  }
  return { ok: true, worker: resolved.worker };
}

/* ---------- 1. Entry & Root-Profile Worker Account Status (T1B / R3) ---------- */

export async function handleGetEntryWorkerAccountStatus(
  request: Request,
  entryId: string,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag);
  if (guard) return guard;

  if (!isUuid(entryId)) {
    return workerFail("WORKER_INVALID", 400);
  }

  const operator = await resolveOperatorOrAdminActor(deps);
  if (!operator.ok) return operator.response;

  const outcome = await deps.repository.getEntryWorkerAccountStatus({
    auth_subject: operator.actor.auth_subject,
    actor_app_user_id: operator.actor.app_user_id,
    entry_id: entryId,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }
  return workerOk({ status: outcome.data });
}

export async function handleGetProfileWorkerAccountStatus(
  request: Request,
  workerId: string,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag);
  if (guard) return guard;

  if (!isUuid(workerId)) {
    return workerFail("WORKER_INVALID", 400);
  }

  const operator = await resolveOperatorOrAdminActor(deps);
  if (!operator.ok) return operator.response;

  const outcome = await deps.repository.getProfileWorkerAccountStatus({
    auth_subject: operator.actor.auth_subject,
    actor_app_user_id: operator.actor.app_user_id,
    worker_id: workerId,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }
  return workerOk({ status: outcome.data });
}

/* ---------- 2. Provision Worker Account (Entry & Root Profile) ---------- */

async function readValidatedProvisionContext<T extends { idempotency_key: string }>(
  request: Request,
  targetId: string,
  enabledFlag: string | undefined,
  deps: WorkerPortalApiDependencies,
  parseBody: (raw: unknown) => WorkerParseResult<T>,
): Promise<
  | {
      ok: true;
      parsed: T;
      actor: DirectEntryActor;
      auth: WorkerProvisioningDeps["auth"];
    }
  | { ok: false; response: Response }
> {
  const guard = checkGuards(request, enabledFlag, { requireSameOrigin: true });
  if (guard) return { ok: false, response: guard };

  if (!isUuid(targetId)) {
    return { ok: false, response: workerFail("WORKER_INVALID", 400) };
  }

  const body = await readBoundedWorkerJson(request);
  if (!body.ok) return { ok: false, response: body.response };
  if (containsForbiddenWorkerPayloadKey(body.value)) {
    return {
      ok: false,
      response: workerFail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400),
    };
  }

  const parsed = parseBody(body.value);
  if (!parsed.ok) {
    return { ok: false, response: workerFail(parsed.code, parsed.status) };
  }

  const mismatch = checkIdempotencyHeaderMismatch(
    request,
    parsed.value.idempotency_key,
  );
  if (mismatch) return { ok: false, response: mismatch };

  if (
    !deps.auth?.createAuthAccount ||
    !deps.auth?.findAuthUserByLoginId ||
    !deps.auth?.readAuthUserProvenance
  ) {
    return { ok: false, response: workerFail("WORKER_UNAVAILABLE", 503) };
  }

  const operator = await resolveOperatorOrAdminActor(deps);
  if (!operator.ok) return { ok: false, response: operator.response };

  return {
    ok: true,
    parsed: parsed.value,
    actor: operator.actor,
    auth: {
      createAuthAccount: deps.auth.createAuthAccount,
      findAuthUserByLoginId: deps.auth.findAuthUserByLoginId,
      readAuthUserProvenance: deps.auth.readAuthUserProvenance,
    },
  };
}

export async function handleProvisionEntryWorkerAccount(
  request: Request,
  entryId: string,
  enabledFlag: string | undefined,
  deps: WorkerPortalApiDependencies,
): Promise<Response> {
  const ctx = await readValidatedProvisionContext(
    request,
    entryId,
    enabledFlag,
    deps,
    parseProvisionWorkerBody,
  );
  if (!ctx.ok) return ctx.response;

  if (ctx.parsed.username !== null) {
    if (
      typeof deps.repository.checkUsernameAvailableAdmin !== "function" ||
      typeof deps.repository.setUsernameAdmin !== "function"
    ) {
      return workerFail("WORKER_UNAVAILABLE", 503);
    }
    const avail = await deps.repository.checkUsernameAvailableAdmin({
      actor_app_user_id: ctx.actor.app_user_id,
      username: ctx.parsed.username,
    });
    if (!avail.ok) {
      return workerFail(avail.code, undefined, avail.details);
    }
  }

  const outcome = await provisionWorkerAccount(
    {
      auth_subject: ctx.actor.auth_subject,
      actor_app_user_id: ctx.actor.app_user_id,
      entry_id: entryId,
      expected_entry_version: ctx.parsed.expected_entry_version,
      reason: ctx.parsed.reason,
      idempotency_key: ctx.parsed.idempotency_key,
    },
    {
      repository: deps.repository,
      auth: ctx.auth,
      ...(ctx.parsed.initial_password !== null
        ? { generateInitialPassword: () => ctx.parsed.initial_password! }
        : {}),
    },
  );
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }

  if (ctx.parsed.username !== null && deps.repository.setUsernameAdmin) {
    const usernameRes = await deps.repository.setUsernameAdmin({
      actor_app_user_id: ctx.actor.app_user_id,
      worker_account_id: outcome.provision.worker_account_id,
      username: ctx.parsed.username,
    });
    if (!usernameRes.ok) {
      return workerFail(usernameRes.code, undefined, usernameRes.details);
    }
    outcome.provision.login_username = usernameRes.data.login_username;
  }

  return workerOk({ provision: outcome.provision });
}

export async function handleProvisionProfileWorkerAccount(
  request: Request,
  workerId: string,
  enabledFlag: string | undefined,
  deps: WorkerPortalApiDependencies,
): Promise<Response> {
  const ctx = await readValidatedProvisionContext(
    request,
    workerId,
    enabledFlag,
    deps,
    parseProvisionWorkerProfileBody,
  );
  if (!ctx.ok) return ctx.response;

  if (ctx.parsed.username !== null) {
    if (
      typeof deps.repository.checkUsernameAvailableAdmin !== "function" ||
      typeof deps.repository.setUsernameAdmin !== "function"
    ) {
      return workerFail("WORKER_UNAVAILABLE", 503);
    }
    const avail = await deps.repository.checkUsernameAvailableAdmin({
      actor_app_user_id: ctx.actor.app_user_id,
      username: ctx.parsed.username,
      exclude_worker_id: workerId,
    });
    if (!avail.ok) {
      return workerFail(avail.code, undefined, avail.details);
    }
  }

  const outcome = await provisionWorkerProfileAccount(
    {
      auth_subject: ctx.actor.auth_subject,
      actor_app_user_id: ctx.actor.app_user_id,
      worker_id: workerId,
      expected_profile_version: ctx.parsed.expected_profile_version,
      reason: ctx.parsed.reason,
      idempotency_key: ctx.parsed.idempotency_key,
    },
    {
      repository: deps.repository,
      auth: ctx.auth,
      ...(ctx.parsed.initial_password !== null
        ? { generateInitialPassword: () => ctx.parsed.initial_password! }
        : {}),
    },
  );
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }

  if (ctx.parsed.username !== null && deps.repository.setUsernameAdmin) {
    const usernameRes = await deps.repository.setUsernameAdmin({
      actor_app_user_id: ctx.actor.app_user_id,
      worker_account_id: outcome.provision.worker_account_id,
      username: ctx.parsed.username,
    });
    if (!usernameRes.ok) {
      return workerFail(usernameRes.code, undefined, usernameRes.details);
    }
    outcome.provision.login_username = usernameRes.data.login_username;
  }

  return workerOk({ provision: outcome.provision });
}

/* ---------- 3. Reconcile Entry Link (T1B) ---------- */

export async function handleReconcileEntryWorkerAccountLink(
  request: Request,
  entryId: string,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag, { requireSameOrigin: true });
  if (guard) return guard;

  if (!isUuid(entryId)) {
    return workerFail("WORKER_INVALID", 400);
  }

  const body = await readBoundedWorkerJson(request);
  if (!body.ok) return body.response;
  if (containsForbiddenWorkerPayloadKey(body.value)) {
    return workerFail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }

  const parsed = parseReconcileWorkerLinkBody(body.value);
  if (!parsed.ok) return workerFail(parsed.code, parsed.status);

  const mismatch = checkIdempotencyHeaderMismatch(
    request,
    parsed.value.idempotency_key,
  );
  if (mismatch) return mismatch;

  const operator = await resolveOperatorOrAdminActor(deps);
  if (!operator.ok) return operator.response;

  const outcome = await deps.repository.reconcileEntryLink({
    auth_subject: operator.actor.auth_subject,
    actor_app_user_id: operator.actor.app_user_id,
    entry_id: entryId,
    action: parsed.value.action,
    expected_entry_version: parsed.value.expected_entry_version,
    cccd_confirmed: parsed.value.cccd_confirmed,
    worker_account_id: parsed.value.worker_account_id,
    reason: parsed.value.reason,
    idempotency_key: parsed.value.idempotency_key,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }
  return workerOk({ reconciliation: outcome.data });
}

/* ---------- 4. Admin Lock / Unlock Worker Account ---------- */

async function handleAdminSetWorkerAccountLocked(
  request: Request,
  workerAccountId: string,
  locked: boolean,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag, { requireSameOrigin: true });
  if (guard) return guard;

  if (!isUuid(workerAccountId)) {
    return workerFail("WORKER_INVALID", 400);
  }

  const body = await readBoundedWorkerJson(request);
  if (!body.ok) return body.response;
  if (containsForbiddenWorkerPayloadKey(body.value)) {
    return workerFail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }

  const parsed = parseAdminWorkerReasonIdempotencyBody(body.value, 500);
  if (!parsed.ok) return workerFail(parsed.code, parsed.status);

  const mismatch = checkIdempotencyHeaderMismatch(
    request,
    parsed.value.idempotency_key,
  );
  if (mismatch) return mismatch;

  const admin = await resolveOperatorOrAdminActor(deps);
  if (!admin.ok) return admin.response;

  const outcome = await deps.repository.setLockedAdmin({
    auth_subject: admin.actor.auth_subject,
    actor_app_user_id: admin.actor.app_user_id,
    worker_account_id: workerAccountId,
    locked,
    reason: parsed.value.reason,
    idempotency_key: parsed.value.idempotency_key,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }
  return workerOk({ account: outcome.data });
}

export async function handleAdminLockWorkerAccount(
  request: Request,
  workerAccountId: string,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  return handleAdminSetWorkerAccountLocked(
    request,
    workerAccountId,
    true,
    enabledFlag,
    deps,
  );
}

export async function handleAdminUnlockWorkerAccount(
  request: Request,
  workerAccountId: string,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  return handleAdminSetWorkerAccountLocked(
    request,
    workerAccountId,
    false,
    enabledFlag,
    deps,
  );
}

/* ---------- 5. Admin Reset Worker Password ---------- */

function sanitizeResetFailureCode(code: string | undefined): string {
  const normalized = typeof code === "string"
    ? code.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 64)
    : "";
  return normalized && /^[a-z0-9_]{1,64}$/.test(normalized)
    ? normalized
    : "auth_rejected";
}

function projectResetResponsePayload(data: {
  worker_account_id: string;
  app_user_id: string;
  cccd_masked: string | null;
  cccd_last4: string | null;
  account_state: string;
  session_revoked_before: string;
  version: number;
}) {
  return {
    worker_account_id: data.worker_account_id,
    app_user_id: data.app_user_id,
    cccd_masked: data.cccd_masked ?? null,
    cccd_last4: data.cccd_last4 ?? null,
    account_state: data.account_state,
    session_revoked_before: data.session_revoked_before,
    version: data.version,
  };
}

async function tryInvalidateAuthSessionsBestEffort(
  auth: Partial<WorkerProvisionAuth> | undefined,
  authSubject: string,
): Promise<void> {
  if (typeof auth?.invalidateAuthSessions !== "function") return;
  try {
    await auth.invalidateAuthSessions({ auth_subject: authSubject });
  } catch {
    // Deterministic revocation is already enforced by session_revoked_before in DB.
  }
}

export async function handleAdminResetWorkerPassword(
  request: Request,
  workerAccountId: string,
  enabledFlag: string | undefined,
  deps: WorkerPortalApiDependencies,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag, { requireSameOrigin: true });
  if (guard) return guard;

  if (!isUuid(workerAccountId)) {
    return workerFail("WORKER_INVALID", 400);
  }

  const body = await readBoundedWorkerJson(request);
  if (!body.ok) return body.response;
  if (containsForbiddenWorkerPayloadKey(body.value)) {
    return workerFail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }

  const parsed = parseAdminResetWorkerPasswordBody(body.value);
  if (!parsed.ok) return workerFail(parsed.code, parsed.status);

  const mismatch = checkIdempotencyHeaderMismatch(
    request,
    parsed.value.idempotency_key,
  );
  if (mismatch) return mismatch;

  if (!deps.auth?.resetAuthPassword) {
    return workerFail("WORKER_UNAVAILABLE", 503);
  }

  const admin = await resolveOperatorOrAdminActor(deps);
  if (!admin.ok) return admin.response;

  let began = await deps.repository.beginPasswordResetAdmin({
    auth_subject: admin.actor.auth_subject,
    actor_app_user_id: admin.actor.app_user_id,
    worker_account_id: workerAccountId,
    reason: parsed.value.reason,
    idempotency_key: parsed.value.idempotency_key,
  });

  // If the account holds an INDETERMINATE reset, check Auth provenance first.
  // Only reconcile & lift the lock if Auth proves the prior reset token actually landed.
  if (!began.ok && began.code === "WORKER_PROVISION_INDETERMINATE" && began.pending_reset) {
    const pending = began.pending_reset;
    if (typeof deps.auth.readWorkerPasswordResetToken !== "function") {
      return workerFail("WORKER_PROVISION_INDETERMINATE", 409);
    }
    let check: { kind: "applied" } | { kind: "not_applied" } | { kind: "unknown" };
    try {
      check = await deps.auth.readWorkerPasswordResetToken({
        auth_subject: pending.auth_subject,
        intent_token: pending.intent_token,
      });
    } catch {
      check = { kind: "unknown" };
    }
    if (check.kind !== "applied") {
      return workerFail("WORKER_PROVISION_INDETERMINATE", 409);
    }

    const reconciled = await deps.repository.finalizePasswordResetAdmin({
      auth_subject: admin.actor.auth_subject,
      actor_app_user_id: admin.actor.app_user_id,
      worker_account_id: workerAccountId,
      intent_id: pending.intent_id,
      intent_token: pending.intent_token,
      outcome: "APPLIED",
      failure_code: null,
      idempotency_key: pending.idempotency_key,
    });
    if (!reconciled.ok) {
      return workerFail("WORKER_PROVISION_INDETERMINATE", 409);
    }
    await tryInvalidateAuthSessionsBestEffort(deps.auth, pending.auth_subject);

    if (pending.idempotency_key === parsed.value.idempotency_key) {
      return workerOk({
        replayed: true,
        reset: projectResetResponsePayload(reconciled.data),
      });
    }

    began = await deps.repository.beginPasswordResetAdmin({
      auth_subject: admin.actor.auth_subject,
      actor_app_user_id: admin.actor.app_user_id,
      worker_account_id: workerAccountId,
      reason: parsed.value.reason,
      idempotency_key: parsed.value.idempotency_key,
    });
  }

  if (!began.ok) {
    return workerFail(began.code, undefined, began.details);
  }

  // Idempotent replay of an already-finalized reset: return prior snapshot WITHOUT calling Auth again.
  if (began.data.mode === "ALREADY_APPLIED") {
    return workerOk({
      replayed: true,
      reset: projectResetResponsePayload(began.data),
    });
  }

  let reset: { kind: "applied" } | { kind: "failure"; code: string } | { kind: "unknown" };
  try {
    reset = await deps.auth.resetAuthPassword({
      auth_subject: began.data.auth_subject,
      password: parsed.value.password,
      reset_intent_token: began.data.intent_token,
    });
  } catch {
    reset = { kind: "unknown" };
  }

  if (reset.kind === "applied") {
    const finalized = await deps.repository.finalizePasswordResetAdmin({
      auth_subject: admin.actor.auth_subject,
      actor_app_user_id: admin.actor.app_user_id,
      worker_account_id: workerAccountId,
      intent_id: began.data.intent_id,
      intent_token: began.data.intent_token,
      outcome: "APPLIED",
      failure_code: null,
      idempotency_key: parsed.value.idempotency_key,
    });
    if (!finalized.ok) {
      return workerFail(finalized.code, undefined, finalized.details);
    }

    await tryInvalidateAuthSessionsBestEffort(deps.auth, began.data.auth_subject);

    return workerOk({
      reset: projectResetResponsePayload(finalized.data),
    });
  }

  if (reset.kind === "failure") {
    await deps.repository.finalizePasswordResetAdmin({
      auth_subject: admin.actor.auth_subject,
      actor_app_user_id: admin.actor.app_user_id,
      worker_account_id: workerAccountId,
      intent_id: began.data.intent_id,
      intent_token: began.data.intent_token,
      outcome: "FAILED",
      failure_code: sanitizeResetFailureCode(reset.code),
      idempotency_key: parsed.value.idempotency_key,
    });
    return workerFail("WORKER_PASSWORD_INVALID", 400);
  }

  await deps.repository.finalizePasswordResetAdmin({
    auth_subject: admin.actor.auth_subject,
    actor_app_user_id: admin.actor.app_user_id,
    worker_account_id: workerAccountId,
    intent_id: began.data.intent_id,
    intent_token: began.data.intent_token,
    outcome: "INDETERMINATE",
    failure_code: "auth_unknown",
    idempotency_key: parsed.value.idempotency_key,
  });
  return workerFail("WORKER_PROVISION_INDETERMINATE", 409);
}

/* ---------- 6. Admin Correct Worker CCCD ---------- */

export async function handleAdminCorrectWorkerCccd(
  request: Request,
  workerAccountId: string,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag, { requireSameOrigin: true });
  if (guard) return guard;

  if (!isUuid(workerAccountId)) {
    return workerFail("WORKER_INVALID", 400);
  }

  const body = await readBoundedWorkerJson(request);
  if (!body.ok) return body.response;
  if (containsForbiddenWorkerPayloadKey(body.value)) {
    return workerFail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }

  const parsed = parseAdminCorrectWorkerCccdBody(body.value);
  if (!parsed.ok) return workerFail(parsed.code, parsed.status);

  const mismatch = checkIdempotencyHeaderMismatch(
    request,
    parsed.value.idempotency_key,
  );
  if (mismatch) return mismatch;

  const admin = await resolveOperatorOrAdminActor(deps);
  if (!admin.ok) return admin.response;

  const outcome = await deps.repository.correctCccdAdmin({
    auth_subject: admin.actor.auth_subject,
    actor_app_user_id: admin.actor.app_user_id,
    worker_account_id: workerAccountId,
    new_cccd: parsed.value.new_cccd,
    reason: parsed.value.reason,
    idempotency_key: parsed.value.idempotency_key,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }
  return workerOk({ correction: outcome.data });
}

/* ---------- 6b. Admin Set / Clear Worker Custom Username ---------- */

export async function handleAdminSetWorkerUsername(
  request: Request,
  workerAccountId: string,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag, { requireSameOrigin: true });
  if (guard) return guard;

  if (!isUuid(workerAccountId)) {
    return workerFail("WORKER_INVALID", 400);
  }

  const body = await readBoundedWorkerJson(request);
  if (!body.ok) return body.response;
  if (containsForbiddenWorkerPayloadKey(body.value)) {
    return workerFail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }

  const parsed = parseAdminSetWorkerUsernameBody(body.value);
  if (!parsed.ok) return workerFail(parsed.code, parsed.status);

  const admin = await resolveOperatorOrAdminActor(deps);
  if (!admin.ok) return admin.response;

  if (typeof deps.repository.setUsernameAdmin !== "function") {
    return workerFail("WORKER_UNAVAILABLE", 503);
  }

  const outcome = await deps.repository.setUsernameAdmin({
    actor_app_user_id: admin.actor.app_user_id,
    worker_account_id: workerAccountId,
    username: parsed.value.username,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }
  return workerOk({
    worker_account_id: outcome.data.worker_account_id,
    login_username: outcome.data.login_username,
  });
}

/* ---------- 7. Worker Portal: Profile (T1C) ---------- */

export async function handleWorkerPortalGetProfile(
  request: Request,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag);
  if (guard) return guard;

  const worker = await resolvePortalWorker(deps, enabledFlag);
  if (!worker.ok) return worker.response;

  const outcome = await deps.repository.getPortalProfile({
    auth_subject: worker.worker.auth_subject,
    app_user_id: worker.worker.app_user_id,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }
  return workerOk({ profile: outcome.data });
}

/* ---------- 8. Worker Portal: List Verified Episodes (T1C) ---------- */

export async function handleWorkerPortalListEpisodes(
  request: Request,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag);
  if (guard) return guard;

  const url = parseRequestUrl(request);
  if (!url) {
    return workerFail("WORKER_INVALID", 400);
  }
  const query = parseWorkerEpisodesQuery(url);
  if (!query.ok) return workerFail(query.code, query.status);

  const worker = await resolvePortalWorker(deps, enabledFlag);
  if (!worker.ok) return worker.response;

  const outcome = await deps.repository.listPortalEpisodes({
    auth_subject: worker.worker.auth_subject,
    app_user_id: worker.worker.app_user_id,
    page: query.value.page,
    page_size: query.value.page_size,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }
  return workerOk({
    worker_account_id: outcome.data.worker_account_id,
    page: outcome.data.page,
    page_size: outcome.data.page_size,
    total: outcome.data.total,
    episodes: outcome.data.episodes,
  });
}

/* ---------- 9. Worker Portal: Episode Detail (T1C) ---------- */

export async function handleWorkerPortalGetEpisodeDetail(
  request: Request,
  entryId: string,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag);
  if (guard) return guard;

  if (!isUuid(entryId)) {
    return workerFail("WORKER_INVALID", 400);
  }

  const worker = await resolvePortalWorker(deps, enabledFlag);
  if (!worker.ok) return worker.response;

  const outcome = await deps.repository.getPortalEpisodeDetail({
    auth_subject: worker.worker.auth_subject,
    app_user_id: worker.worker.app_user_id,
    entry_id: entryId,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }
  return workerOk({ episode: { ...outcome.data, team_name: null } });
}

/* ---------- 10. Worker Portal: Salary Advance History & Evidence ---------- */

export async function handleWorkerPortalListSalaryAdvances(
  request: Request,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag);
  if (guard) return guard;

  const url = parseRequestUrl(request);
  if (!url) {
    return workerFail("WORKER_INVALID", 400);
  }
  const query = parseWorkerPortalSalaryAdvancesQuery(url);
  if (!query.ok) return workerFail(query.code, query.status);

  const worker = await resolvePortalWorker(deps, enabledFlag);
  if (!worker.ok) return worker.response;

  const outcome = await deps.repository.listPortalSalaryAdvances({
    auth_subject: worker.worker.auth_subject,
    app_user_id: worker.worker.app_user_id,
    month: query.value.month,
    page: query.value.page,
    page_size: query.value.page_size,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }

  return workerOk({
    worker_account_id: outcome.data.worker_account_id,
    page: outcome.data.page,
    page_size: outcome.data.page_size,
    total: outcome.data.total,
    month: outcome.data.month,
    available_months: outcome.data.available_months,
    summary: outcome.data.summary,
    items: outcome.data.items,
  });
}

export async function handleWorkerPortalPreviewSalaryAdvanceEvidence(
  request: Request,
  requestId: string,
  versionParam: string,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository"> & {
    storage?: SalaryAdvanceEvidenceStorage;
  },
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag);
  if (guard) return guard;

  const url = parseRequestUrl(request);
  if (!url || url.searchParams.size > 0) {
    return workerFail("WORKER_INVALID", 400);
  }

  if (!isUuid(requestId)) {
    return workerFail("WORKER_INVALID", 400);
  }

  const parsedVersion = parseWorkerPortalEvidenceVersionParam(versionParam);
  if (!parsedVersion.ok) {
    return workerFail(parsedVersion.code, parsedVersion.status);
  }

  const worker = await resolvePortalWorker(deps, enabledFlag);
  if (!worker.ok) return worker.response;

  if (!deps.storage || !deps.storage.available()) {
    return workerFail("WORKER_UNAVAILABLE", 503);
  }

  const contextResult =
    await deps.repository.getPortalSalaryAdvanceEvidencePreviewContext({
      auth_subject: worker.worker.auth_subject,
      app_user_id: worker.worker.app_user_id,
      request_id: requestId,
      evidence_version: parsedVersion.value,
    });
  if (!contextResult.ok) {
    return workerFail(contextResult.code, undefined, contextResult.details);
  }

  const previewMeta = contextResult.data;

  try {
    const finalRead = await deps.storage.readFinalBounded(
      previewMeta.storage_key,
    );
    if (finalRead.kind !== "found") {
      console.error("[worker-portal] salary advance evidence object missing or oversized");
      return workerFail("WORKER_UNAVAILABLE", 503);
    }

    const inspection = inspectSalaryAdvanceEvidenceContent({
      mime_type: previewMeta.mime_type,
      expected_size_bytes: previewMeta.size_bytes,
      expected_checksum_sha256: previewMeta.checksum_sha256,
      bytes: finalRead.bytes,
    });
    if (!inspection.ok) {
      console.error("[worker-portal] salary advance evidence integrity check failed");
      return workerFail("WORKER_UNAVAILABLE", 503);
    }

    return new Response(Buffer.from(finalRead.bytes), {
      status: 200,
      headers: {
        ...WORKER_SECURITY_HEADERS,
        "Content-Type": previewMeta.mime_type,
        "Content-Length": String(finalRead.bytes.byteLength),
        "Content-Disposition": "inline",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch {
    console.error("[worker-portal] salary advance evidence preview failed");
    return workerFail("WORKER_UNAVAILABLE", 503);
  }
}

/* ---------- 11. Worker Portal: Workday Check List & Confirm (PR 1) ---------- */

export async function handleWorkerPortalListWorkdayChecks(
  request: Request,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag);
  if (guard) return guard;

  const url = parseRequestUrl(request);
  if (!url) {
    return workerFail("WORKER_INVALID", 400);
  }
  const query = parseWorkerPortalWorkdayCheckQuery(url);
  if (!query.ok) return workerFail(query.code, query.status);

  const worker = await resolvePortalWorker(deps, enabledFlag);
  if (!worker.ok) return worker.response;

  const outcome = await deps.repository.listPortalWorkdayChecks({
    auth_subject: worker.worker.auth_subject,
    period_id: query.value.period_id,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }

  return workerOk({
    worker: outcome.data.worker,
    periods: outcome.data.periods,
    items: outcome.data.items,
  });
}

export async function handleWorkerPortalConfirmWorkday(
  request: Request,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag, { requireSameOrigin: true });
  if (guard) return guard;

  const body = await readBoundedWorkerJson(request);
  if (!body.ok) return body.response;
  if (containsForbiddenWorkerPayloadKey(body.value)) {
    return workerFail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }

  const parsed = parseWorkerPortalConfirmWorkdayBody(body.value);
  if (!parsed.ok) return workerFail(parsed.code, parsed.status);

  const worker = await resolvePortalWorker(deps, enabledFlag);
  if (!worker.ok) return worker.response;

  const outcome = await deps.repository.confirmPortalWorkday({
    auth_subject: worker.worker.auth_subject,
    row_id: parsed.value.row_id,
    worker_note: parsed.value.worker_note,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }

  return workerOk({
    confirmation: outcome.data.confirmation,
    already_confirmed: outcome.data.already_confirmed,
  });
}

/* ---------- 12. Worker Portal: Payslips List & Confirm/Dispute (PR 2) ---------- */

export async function handleWorkerPortalListPayslips(
  request: Request,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag);
  if (guard) return guard;

  const url = parseRequestUrl(request);
  if (!url) {
    return workerFail("WORKER_INVALID", 400);
  }
  const query = parseWorkerPortalPayslipsQuery(url);
  if (!query.ok) return workerFail(query.code, query.status);

  const worker = await resolvePortalWorker(deps, enabledFlag);
  if (!worker.ok) return worker.response;

  if (!deps.repository.listPortalPayslips) {
    return workerFail("WORKER_UNAVAILABLE", 503);
  }

  const outcome = await deps.repository.listPortalPayslips({
    auth_subject: worker.worker.auth_subject,
    period_id: query.value.period_id,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }

  // Apply Wave 3 filters (batch_kind: ALL|WEEKLY|MONTHLY, period_month: YYYY-MM)
  // while preserving 100% backward compatibility with unfiltered callers.
  let filteredItems = outcome.data.items;
  if (query.value.batch_kind !== "ALL") {
    filteredItems = filteredItems.filter(
      (item) => (item.batch_kind ?? "MONTHLY") === query.value.batch_kind,
    );
  }
  if (query.value.period_month !== null) {
    filteredItems = filteredItems.filter((item) => {
      const itemMonth =
        item.period_month ??
        (/^\d{4}-(0[1-9]|1[0-2])/.test(item.period_code)
          ? item.period_code.slice(0, 7)
          : null);
      return itemMonth === query.value.period_month;
    });
  }

  return workerOk({
    worker: outcome.data.worker,
    periods: outcome.data.periods,
    items: filteredItems,
  });
}

const WORKER_PAYSLIP_EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;

function detectSafePayslipEvidenceMime(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return "application/pdf";
  }
  return null;
}

/**
 * Ironclad Worker Payslip Evidence Preview Handler:
 * Streams ONLY `visibility === 'WORKER_VISIBLE' && evidence_role === 'PM_INDIVIDUAL_PROOF'`
 * owned by the authenticated worker. NEVER serves `PM_GROUP_SHEET` or `DISBURSEMENT_BILL`.
 */
export async function handleWorkerPortalPreviewPayslipEvidence(
  request: Request,
  rowId: string,
  evidenceId: string,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository"> & {
    storage?: WorkdayPayrollStorage;
  },
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag);
  if (guard) return guard;

  const url = parseRequestUrl(request);
  if (!url || url.searchParams.size > 0) {
    return workerFail("WORKER_INVALID", 400);
  }

  if (!isUuid(rowId) || !isUuid(evidenceId)) {
    return workerFail("WORKER_INVALID", 400);
  }

  const worker = await resolvePortalWorker(deps, enabledFlag);
  if (!worker.ok) return worker.response;

  if (!deps.repository.getPortalPayslipEvidenceContext) {
    return workerFail("WORKER_UNAVAILABLE", 503);
  }

  const contextResult = await deps.repository.getPortalPayslipEvidenceContext({
    auth_subject: worker.worker.auth_subject,
    payslip_row_id: rowId,
    evidence_id: evidenceId,
  });
  if (!contextResult.ok) {
    return workerFail(contextResult.code, undefined, contextResult.details);
  }

  const meta = contextResult.data;
  // Defense-in-depth PII isolation check (mirrors DB RPC & CHECK constraint)
  if (
    meta.visibility !== "WORKER_VISIBLE" ||
    meta.evidence_role !== "PM_INDIVIDUAL_PROOF" ||
    meta.payslip_row_id !== rowId ||
    meta.evidence_id !== evidenceId
  ) {
    return workerFail("WORKER_FORBIDDEN", 403);
  }

  if (
    !deps.storage ||
    !deps.storage.available() ||
    !deps.storage.getObjectBounded
  ) {
    return workerFail("WORKER_UNAVAILABLE", 503);
  }

  try {
    const bytes = await deps.storage.getObjectBounded(
      meta.storage_key,
      WORKER_PAYSLIP_EVIDENCE_MAX_BYTES,
    );
    if (!bytes) {
      return workerFail("NOT_FOUND", 404);
    }

    const detectedMime = detectSafePayslipEvidenceMime(bytes);
    if (!detectedMime) {
      return workerFail("WORKER_UNAVAILABLE", 503);
    }

    return new Response(Buffer.from(bytes), {
      status: 200,
      headers: {
        ...WORKER_SECURITY_HEADERS,
        "Content-Type": detectedMime,
        "Content-Length": String(bytes.byteLength),
        "Content-Disposition": "inline",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch {
    console.error("[worker-portal] payslip evidence preview failed");
    return workerFail("WORKER_UNAVAILABLE", 503);
  }
}

export async function handleWorkerPortalConfirmPayslip(
  request: Request,
  rowId: string,
  enabledFlag: string | undefined,
  deps: Pick<WorkerPortalApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkGuards(request, enabledFlag, { requireSameOrigin: true });
  if (guard) return guard;

  if (!isUuid(rowId)) {
    return workerFail("WORKER_INVALID", 400);
  }

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  let rawBody: unknown = {};
  if (contentType !== "") {
    const bodyRes = await readBoundedWorkerJson(request);
    if (!bodyRes.ok) return bodyRes.response;
    rawBody = bodyRes.value;
  }

  if (containsForbiddenWorkerPayloadKey(rawBody)) {
    return workerFail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }

  const parsed = parseWorkerPortalConfirmPayslipBody(rawBody);
  if (!parsed.ok) return workerFail(parsed.code, parsed.status);

  if (parsed.value.idempotency_key) {
    const mismatch = checkIdempotencyHeaderMismatch(
      request,
      parsed.value.idempotency_key,
    );
    if (mismatch) return mismatch;
  }

  const worker = await resolvePortalWorker(deps, enabledFlag);
  if (!worker.ok) return worker.response;

  if (!deps.repository.confirmPortalPayslip) {
    return workerFail("WORKER_UNAVAILABLE", 503);
  }

  const outcome = await deps.repository.confirmPortalPayslip({
    auth_subject: worker.worker.auth_subject,
    payslip_row_id: rowId,
    action: parsed.value.action,
    worker_note: parsed.value.worker_note,
    reason_text: parsed.value.reason_text,
    idempotency_key: parsed.value.idempotency_key,
  });
  if (!outcome.ok) {
    return workerFail(outcome.code, undefined, outcome.details);
  }

  return workerOk({
    confirmation: outcome.data.confirmation,
    already_confirmed: outcome.data.already_confirmed,
    dispute: outcome.data.dispute,
  });
}
