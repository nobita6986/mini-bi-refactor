import { createHash } from "node:crypto";

import { checkSameOriginRequest } from "../ai/gateway/http-guards.mjs";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import {
  failJson,
  noStoreJson,
  resolveTrustedSessionActor,
  type TrustedSessionActor,
} from "../http/direct-entry-api-guard.ts";
import {
  WORKER_IDENTITY_MAX_BODY_BYTES,
  parseAttachProjectRequest,
  parseCreateWorkerProfileRequest,
  parseIdempotencyKeyHeader,
  parseIncludeRevisionsParam,
  parseIntakeUpdateProfileRequest,
  parsePrivilegedEditProfileRequest,
  parseWorkerIdParam,
  parseWorkerLookupRequest,
  parseWorkerSearchRequest,
  type WorkerActiveOtherProject,
  type WorkerIdentityErrorCode,
  type WorkerLoanHomeCandidate,
} from "./worker-identity-contract.ts";
import type { WorkerIdentityRepository } from "./worker-identity-repository.ts";

export type WorkerIdentityApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: WorkerIdentityRepository;
  temporaryLoanEnabled?: boolean;
};

/**
 * Temporary Loan ("Điều động tăng cường") intake gate.
 * Default OFF (`false`) until explicitly re-enabled via `DIRECT_ENTRY_TEMPORARY_LOAN_ENABLED=true`.
 * When OFF:
 *  - Profile lookup/detail/create/edit responses emit `loan_home_candidates: []` so Web, Android,
 *    and iOS immediately hide the Temporary Loan option without requiring a mobile app release.
 *  - Minimal active-project hints are preserved in `active_other_projects` so Web still renders
 *    the cross-project transfer warning ("Lưu ý chuyển dự án").
 *  - Attach-project requests with `assignment_kind = "TEMPORARY_LOAN"` are rejected with 400.
 */
export function isTemporaryLoanEnabled(
  dependencies?: Pick<WorkerIdentityApiDependencies, "temporaryLoanEnabled">,
): boolean {
  if (typeof dependencies?.temporaryLoanEnabled === "boolean") {
    return dependencies.temporaryLoanEnabled;
  }
  return process.env.DIRECT_ENTRY_TEMPORARY_LOAN_ENABLED === "true";
}

function applyTemporaryLoanPolicyToProfile<
  T extends {
    loan_home_candidates?: WorkerLoanHomeCandidate[];
    active_other_projects?: WorkerActiveOtherProject[];
  },
>(profile: T, temporaryLoanEnabled: boolean): T {
  if (temporaryLoanEnabled) return profile;
  const rawCandidates = profile.loan_home_candidates ?? [];
  const activeOtherProjects: WorkerActiveOtherProject[] = rawCandidates.map((cand) => ({
    entry_id: cand.entry_id,
    project_id: cand.project_id,
    project_name: cand.project_name,
    first_work_date: cand.first_work_date,
  }));
  return {
    ...profile,
    loan_home_candidates: [],
    ...(activeOtherProjects.length > 0 ? { active_other_projects: activeOtherProjects } : {}),
  };
}

type OpaqueLogRecord = {
  action: string;
  status: number;
  code?: WorkerIdentityErrorCode;
  worker_id?: string | null;
  worker_code?: string | null;
  cccd_ref?: string | null;
  sqlstate?: string;
  error_fingerprint?: string;
};

function opaqueCccdRef(cccd12: string): string {
  return `CCCD#${createHash("sha256").update(cccd12, "utf8").digest("hex").slice(0, 8)}`;
}

function logWorkerIdentityFailure(record: OpaqueLogRecord): void {
  const payload = {
    action: record.action,
    status: record.status,
    ...(record.code ? { code: record.code } : {}),
    ...(record.worker_id !== undefined ? { worker_id: record.worker_id } : {}),
    ...(record.worker_code !== undefined ? { worker_code: record.worker_code } : {}),
    ...(record.cccd_ref !== undefined ? { cccd_ref: record.cccd_ref } : {}),
    ...(record.sqlstate ? { sqlstate: record.sqlstate } : {}),
    ...(record.error_fingerprint ? { error_fingerprint: record.error_fingerprint } : {}),
  };
  if (record.status >= 500) {
    console.error("[direct-entry][worker-identity] service error", payload);
  } else if (record.status === 403 || record.status === 409) {
    console.warn("[direct-entry][worker-identity] rejected", payload);
  }
}

function checkSameOrigin(request: Request): Response | null {
  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  return origin.ok ? null : failJson("CSRF_REJECTED", 403);
}

function checkJsonContentType(request: Request): Response | null {
  const mediaType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json" ? null : failJson("CONTENT_TYPE_INVALID", 400);
}

async function readBoundedWorkerIdentityJson(
  request: Request,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, response: failJson("INVALID_JSON", 400) };
    }
    if (Number(trimmed) > WORKER_IDENTITY_MAX_BODY_BYTES) {
      return { ok: false, response: failJson("PAYLOAD_TOO_LARGE", 400) };
    }
  }
  if (!request.body) {
    return { ok: false, response: failJson("INVALID_JSON", 400) };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > WORKER_IDENTITY_MAX_BODY_BYTES) {
        await reader.cancel();
        return { ok: false, response: failJson("PAYLOAD_TOO_LARGE", 400) };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: failJson("INVALID_JSON", 400) };
  } finally {
    reader.releaseLock();
  }
}

async function resolveWorkerIdentityActor(
  action: string,
  dependencies: Pick<WorkerIdentityApiDependencies, "resolveSession">,
): Promise<{ ok: true; actor: TrustedSessionActor } | { ok: false; response: Response }> {
  const resolved = await resolveTrustedSessionActor(dependencies.resolveSession, {
    unavailableCode: "WORKER_IDENTITY_SERVICE_UNAVAILABLE",
    logLabel: `worker-identity ${action}`,
  });
  if (!resolved.ok) {
    if (resolved.response.status >= 500) {
      logWorkerIdentityFailure({
        action,
        status: 503,
        code: "WORKER_IDENTITY_SERVICE_UNAVAILABLE",
      });
      return {
        ok: false,
        response: failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503),
      };
    }
    return resolved;
  }
  return resolved;
}

/* ---------- 1. POST /api/direct-entry/worker-profiles/lookup ---------- */

export async function postWorkerProfileLookup(
  request: Request,
  flag: string | undefined,
  dependencies: WorkerIdentityApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);
  const csrf = checkSameOrigin(request);
  if (csrf) return csrf;
  const ct = checkJsonContentType(request);
  if (ct) return ct;

  const body = await readBoundedWorkerIdentityJson(request);
  if (!body.ok) return body.response;

  const parsed = parseWorkerLookupRequest(body.value);
  if (!parsed.ok) return failJson(parsed.code, 400);

  const session = await resolveWorkerIdentityActor("lookup", dependencies);
  if (!session.ok) return session.response;

  const cccdRef = parsed.value.national_id ? opaqueCccdRef(parsed.value.national_id) : "NO_CCCD";
  const outcome = await dependencies.repository.lookupByCccd({
    ...session.actor,
    national_id: parsed.value.national_id,
  });
  if (!outcome.ok) {
    logWorkerIdentityFailure({
      action: "lookup",
      status: outcome.status,
      code: outcome.code,
      cccd_ref: cccdRef,
      sqlstate: outcome.sqlstate,
      error_fingerprint: outcome.error_fingerprint,
    });
    return failJson(outcome.code, outcome.status);
  }
  const loanEnabled = isTemporaryLoanEnabled(dependencies);
  const data = outcome.data.profile
    ? {
        ...outcome.data,
        profile: applyTemporaryLoanPolicyToProfile(outcome.data.profile, loanEnabled),
      }
    : outcome.data;
  return noStoreJson({ ok: true, ...data }, 200);
}

/* ---------- 2. POST /api/direct-entry/worker-profiles/search ---------- */

export async function postWorkerProfileSearch(
  request: Request,
  flag: string | undefined,
  dependencies: WorkerIdentityApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);
  const csrf = checkSameOrigin(request);
  if (csrf) return csrf;
  const ct = checkJsonContentType(request);
  if (ct) return ct;

  const body = await readBoundedWorkerIdentityJson(request);
  if (!body.ok) return body.response;

  const parsed = parseWorkerSearchRequest(body.value);
  if (!parsed.ok) return failJson(parsed.code, 400);

  const session = await resolveWorkerIdentityActor("search", dependencies);
  if (!session.ok) return session.response;

  const cccdRef = parsed.value.national_id ? opaqueCccdRef(parsed.value.national_id) : null;
  const outcome = await dependencies.repository.searchProfiles({
    ...session.actor,
    ...parsed.value,
  });
  if (!outcome.ok) {
    logWorkerIdentityFailure({
      action: "search",
      status: outcome.status,
      code: outcome.code,
      cccd_ref: cccdRef,
      sqlstate: outcome.sqlstate,
      error_fingerprint: outcome.error_fingerprint,
    });
    return failJson(outcome.code, outcome.status);
  }
  return noStoreJson({ ok: true, ...outcome.data }, 200);
}

/* ---------- 3. POST /api/direct-entry/worker-profiles ---------- */

export async function postCreateWorkerProfile(
  request: Request,
  flag: string | undefined,
  dependencies: WorkerIdentityApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);
  const csrf = checkSameOrigin(request);
  if (csrf) return csrf;
  const ct = checkJsonContentType(request);
  if (ct) return ct;

  const idempotencyKey = parseIdempotencyKeyHeader(request.headers.get("idempotency-key"));
  if (!idempotencyKey) return failJson("IDEMPOTENCY_KEY_INVALID", 400);

  const body = await readBoundedWorkerIdentityJson(request);
  if (!body.ok) return body.response;

  const parsed = parseCreateWorkerProfileRequest(body.value);
  if (!parsed.ok) return failJson(parsed.code, 400);

  const session = await resolveWorkerIdentityActor("create", dependencies);
  if (!session.ok) return session.response;

  const cccdRef = parsed.value.national_id ? opaqueCccdRef(parsed.value.national_id) : "NO_CCCD";
  const outcome = await dependencies.repository.createProfile({
    ...session.actor,
    payload: parsed.value,
    idempotency_key: idempotencyKey,
  });
  if (!outcome.ok) {
    logWorkerIdentityFailure({
      action: "create",
      status: outcome.status,
      code: outcome.code,
      cccd_ref: cccdRef,
      sqlstate: outcome.sqlstate,
      error_fingerprint: outcome.error_fingerprint,
    });
    return failJson(outcome.code, outcome.status);
  }
  const status = outcome.data.outcome === "CREATED" && !outcome.data.replayed ? 201 : 200;
  const loanEnabled = isTemporaryLoanEnabled(dependencies);
  const data = {
    ...outcome.data,
    profile: applyTemporaryLoanPolicyToProfile(outcome.data.profile, loanEnabled),
  };
  return noStoreJson({ ok: true, ...data }, status);
}

/* ---------- 4. GET /api/direct-entry/worker-profiles/[workerId] ---------- */

export async function getWorkerProfileDetail(
  request: Request,
  workerIdRaw: string,
  flag: string | undefined,
  dependencies: WorkerIdentityApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);
  const workerId = parseWorkerIdParam(workerIdRaw);
  if (!workerId) return failJson("WORKER_PROFILE_ID_REQUIRED", 400);

  let includeRevisions = false;
  try {
    const url = new URL(request.url);
    const parsedRev = parseIncludeRevisionsParam(url.searchParams.get("include_revisions"));
    if (!parsedRev.ok) return failJson(parsedRev.code, 400);
    includeRevisions = parsedRev.value;
  } catch {
    return failJson("WORKER_PROFILE_PAYLOAD_INVALID", 400);
  }

  const session = await resolveWorkerIdentityActor("get_profile", dependencies);
  if (!session.ok) return session.response;

  const outcome = await dependencies.repository.getProfile({
    ...session.actor,
    worker_id: workerId,
    include_revisions: includeRevisions,
  });
  if (!outcome.ok) {
    logWorkerIdentityFailure({
      action: "get_profile",
      status: outcome.status,
      code: outcome.code,
      worker_id: workerId,
      sqlstate: outcome.sqlstate,
      error_fingerprint: outcome.error_fingerprint,
    });
    return failJson(outcome.code, outcome.status);
  }
  const loanEnabled = isTemporaryLoanEnabled(dependencies);
  return noStoreJson(
    { ok: true, profile: applyTemporaryLoanPolicyToProfile(outcome.data, loanEnabled) },
    200,
  );
}

/* ---------- 5. PATCH /api/direct-entry/worker-profiles/[workerId] ---------- */

export async function patchWorkerProfileIntake(
  request: Request,
  workerIdRaw: string,
  flag: string | undefined,
  dependencies: WorkerIdentityApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);
  const workerId = parseWorkerIdParam(workerIdRaw);
  if (!workerId) return failJson("WORKER_PROFILE_ID_REQUIRED", 400);

  const csrf = checkSameOrigin(request);
  if (csrf) return csrf;
  const ct = checkJsonContentType(request);
  if (ct) return ct;

  const idempotencyKey = parseIdempotencyKeyHeader(request.headers.get("idempotency-key"));
  if (!idempotencyKey) return failJson("IDEMPOTENCY_KEY_INVALID", 400);

  const body = await readBoundedWorkerIdentityJson(request);
  if (!body.ok) return body.response;

  const parsed = parseIntakeUpdateProfileRequest(body.value);
  if (!parsed.ok) return failJson(parsed.code, 400);

  const session = await resolveWorkerIdentityActor("intake_update", dependencies);
  if (!session.ok) return session.response;

  const outcome = await dependencies.repository.updateProfileIntake({
    ...session.actor,
    worker_id: workerId,
    expected_version: parsed.value.expected_version,
    patch: parsed.value.patch,
    idempotency_key: idempotencyKey,
  });
  if (!outcome.ok) {
    logWorkerIdentityFailure({
      action: "intake_update",
      status: outcome.status,
      code: outcome.code,
      worker_id: workerId,
      sqlstate: outcome.sqlstate,
      error_fingerprint: outcome.error_fingerprint,
    });
    return failJson(outcome.code, outcome.status);
  }
  const loanEnabled = isTemporaryLoanEnabled(dependencies);
  const data = {
    ...outcome.data,
    profile: applyTemporaryLoanPolicyToProfile(outcome.data.profile, loanEnabled),
  };
  return noStoreJson({ ok: true, ...data }, 200);
}

/* ---------- 6. POST /api/direct-entry/worker-profiles/[workerId]/privileged-edit ---------- */

export async function postWorkerProfilePrivilegedEdit(
  request: Request,
  workerIdRaw: string,
  flag: string | undefined,
  dependencies: WorkerIdentityApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);
  const workerId = parseWorkerIdParam(workerIdRaw);
  if (!workerId) return failJson("WORKER_PROFILE_ID_REQUIRED", 400);

  const csrf = checkSameOrigin(request);
  if (csrf) return csrf;
  const ct = checkJsonContentType(request);
  if (ct) return ct;

  const idempotencyKey = parseIdempotencyKeyHeader(request.headers.get("idempotency-key"));
  if (!idempotencyKey) return failJson("IDEMPOTENCY_KEY_INVALID", 400);

  const body = await readBoundedWorkerIdentityJson(request);
  if (!body.ok) return body.response;

  const parsed = parsePrivilegedEditProfileRequest(body.value);
  if (!parsed.ok) return failJson(parsed.code, 400);

  const session = await resolveWorkerIdentityActor("privileged_edit", dependencies);
  if (!session.ok) return session.response;

  const cccdRef =
    typeof parsed.value.patch.national_id === "string"
      ? opaqueCccdRef(parsed.value.patch.national_id)
      : null;
  const outcome = await dependencies.repository.privilegedEditProfile({
    ...session.actor,
    worker_id: workerId,
    expected_version: parsed.value.expected_version,
    patch: parsed.value.patch,
    reason: parsed.value.reason,
    idempotency_key: idempotencyKey,
  });
  if (!outcome.ok) {
    logWorkerIdentityFailure({
      action: "privileged_edit",
      status: outcome.status,
      code: outcome.code,
      worker_id: workerId,
      cccd_ref: cccdRef,
      sqlstate: outcome.sqlstate,
      error_fingerprint: outcome.error_fingerprint,
    });
    return failJson(outcome.code, outcome.status);
  }
  const loanEnabled = isTemporaryLoanEnabled(dependencies);
  const data = {
    ...outcome.data,
    profile: applyTemporaryLoanPolicyToProfile(outcome.data.profile, loanEnabled),
  };
  return noStoreJson({ ok: true, ...data }, 200);
}

/* ---------- 7. POST /api/direct-entry/worker-profiles/[workerId]/projects ---------- */

export async function postAttachWorkerProject(
  request: Request,
  workerIdRaw: string,
  flag: string | undefined,
  dependencies: WorkerIdentityApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);
  const workerId = parseWorkerIdParam(workerIdRaw);
  if (!workerId) return failJson("WORKER_PROFILE_ID_REQUIRED", 400);

  const csrf = checkSameOrigin(request);
  if (csrf) return csrf;
  const ct = checkJsonContentType(request);
  if (ct) return ct;

  const idempotencyKey = parseIdempotencyKeyHeader(request.headers.get("idempotency-key"));
  if (!idempotencyKey) return failJson("IDEMPOTENCY_KEY_INVALID", 400);

  const body = await readBoundedWorkerIdentityJson(request);
  if (!body.ok) return body.response;

  const parsed = parseAttachProjectRequest(body.value);
  if (!parsed.ok) return failJson(parsed.code, 400);
  if (!isTemporaryLoanEnabled(dependencies) && parsed.value.assignment_kind === "TEMPORARY_LOAN") {
    return failJson("ASSIGNMENT_KIND_INVALID", 400);
  }

  const session = await resolveWorkerIdentityActor("attach_project", dependencies);
  if (!session.ok) return session.response;

  const outcome = await dependencies.repository.attachProject({
    ...session.actor,
    worker_id: workerId,
    payload: parsed.value,
    idempotency_key: idempotencyKey,
  });
  if (!outcome.ok) {
    logWorkerIdentityFailure({
      action: "attach_project",
      status: outcome.status,
      code: outcome.code,
      worker_id: workerId,
      sqlstate: outcome.sqlstate,
      error_fingerprint: outcome.error_fingerprint,
    });
    return failJson(outcome.code, outcome.status);
  }
  const status = outcome.data.outcome === "CREATED" && !outcome.data.replayed ? 201 : 200;
  return noStoreJson({ ok: true, ...outcome.data }, status);
}
