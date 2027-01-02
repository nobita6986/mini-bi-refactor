import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { authUiErrorMessage } from "../auth/auth-ui.ts";
import { extractClientIp } from "./apply-rate-limit.ts";
import { type WorkerRegisterRateLimiter } from "./worker-register-rate-limit.ts";

export const WORKER_REGISTER_MAX_BODY_BYTES = 4096;
export const WORKER_REGISTER_MAX_PASSWORD_BYTES = 1024;
export const WORKER_REGISTER_MIN_PASSWORD_LENGTH = 8;

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const VN_PHONE_10_RE = /^0[0-9]{9}$/;
const CCCD_12_RE = /^[0-9]{12}$/;
const USERNAME_UID_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const ALLOWED_BODY_KEYS = new Set([
  "display_name",
  "phone",
  "username",
  "password",
  "cccd",
]);

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Pragma": "no-cache",
  "Expires": "0",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
} as const;

export type WorkerRegisterErrorCode =
  | "WORKER_DISPLAY_NAME_INVALID"
  | "WORKER_PHONE_INVALID"
  | "WORKER_PHONE_TAKEN"
  | "WORKER_USERNAME_INVALID"
  | "WORKER_USERNAME_TAKEN"
  | "WORKER_PASSWORD_WEAK"
  | "WORKER_CCCD_INVALID"
  | "WORKER_CCCD_TAKEN"
  | "RATE_LIMITED"
  | "REGISTRATION_UNAVAILABLE"
  | "CSRF_REJECTED";

export type WorkerRegisterRpcError = {
  code?: string | null;
  message?: string | null;
};

export type WorkerSelfRegisterBeginResult = {
  intent_id: string;
  intent_token: string;
  internal_login_code: string;
  internal_email: string;
  display_name: string;
  registration_phone: string;
  login_username: string;
  cccd_normalized: string | null;
  expires_at: string;
};

export type WorkerSelfRegisterFinalizeResult = {
  worker_account_id: string;
  app_user_id: string;
  worker_id: string;
  worker_code: string;
  login_username: string;
  registration_phone: string;
  referral_code: string;
  account_origin: "SELF_REGISTERED";
  cccd_masked: string | null;
  cccd_last4: string | null;
};

export type WorkerRegisterInput = {
  display_name: string;
  phone: string;
  username: string;
  password: string;
  cccd: string | null;
};

export type WorkerRegisterDependencies = {
  workerPortalEnabled: boolean;
  isPublicJobsHost: boolean;
  rateLimiter: WorkerRegisterRateLimiter;
  begin(input: {
    display_name: string;
    phone: string;
    username: string;
    cccd: string | null;
    idempotency_key: string | null;
  }): Promise<
    | { ok: true; data: WorkerSelfRegisterBeginResult }
    | { ok: false; code: WorkerRegisterErrorCode }
  >;
  createAuthUser(input: {
    email: string;
    password: string;
    intent_token: string;
  }): Promise<
    | { ok: true; auth_subject: string }
    | { ok: false; code: WorkerRegisterErrorCode; error_code: string }
  >;
  deleteAuthUser(authSubject: string): Promise<void>;
  finalize(input: {
    intent_id: string;
    intent_token: string;
    created_auth_subject: string;
  }): Promise<
    | { ok: true; data: WorkerSelfRegisterFinalizeResult }
    | { ok: false; code: WorkerRegisterErrorCode }
  >;
  fail(input: {
    intent_id: string;
    intent_token: string;
    error_code: string;
  }): Promise<void>;
  signInAndProjectActor(input: {
    email: string;
    password: string;
    display_name: string;
    finalized: WorkerSelfRegisterFinalizeResult;
  }): Promise<
    | { ok: true; actor: Record<string, unknown> }
    | { ok: false }
  >;
};

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return Response.json(body, {
    status,
    headers: { ...NO_STORE_HEADERS, ...extraHeaders },
  });
}

function errorResponse(
  code: WorkerRegisterErrorCode,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return jsonResponse(
    {
      ok: false,
      code,
      error: code,
      message: authUiErrorMessage(code),
    },
    status,
    extraHeaders,
  );
}

export function httpStatusForWorkerRegisterError(
  code: WorkerRegisterErrorCode,
): number {
  switch (code) {
    case "WORKER_DISPLAY_NAME_INVALID":
    case "WORKER_PHONE_INVALID":
    case "WORKER_USERNAME_INVALID":
    case "WORKER_PASSWORD_WEAK":
    case "WORKER_CCCD_INVALID":
      return 400;
    case "CSRF_REJECTED":
      return 403;
    case "WORKER_PHONE_TAKEN":
    case "WORKER_USERNAME_TAKEN":
    case "WORKER_CCCD_TAKEN":
      return 409;
    case "RATE_LIMITED":
      return 429;
    case "REGISTRATION_UNAVAILABLE":
    default:
      return 503;
  }
}

export function mapWorkerRegisterRpcError(
  error: WorkerRegisterRpcError | null | undefined,
): WorkerRegisterErrorCode {
  const msg = typeof error?.message === "string" ? error.message : "";
  if (msg.includes("WORKER_DISPLAY_NAME_INVALID")) return "WORKER_DISPLAY_NAME_INVALID";
  if (msg.includes("WORKER_PHONE_TAKEN")) return "WORKER_PHONE_TAKEN";
  if (msg.includes("WORKER_PHONE_INVALID")) return "WORKER_PHONE_INVALID";
  if (msg.includes("WORKER_USERNAME_TAKEN")) return "WORKER_USERNAME_TAKEN";
  if (msg.includes("WORKER_USERNAME_INVALID")) return "WORKER_USERNAME_INVALID";
  if (msg.includes("WORKER_CCCD_TAKEN")) return "WORKER_CCCD_TAKEN";
  if (msg.includes("WORKER_CCCD_INVALID")) return "WORKER_CCCD_INVALID";
  if (msg.includes("WORKER_LOGIN_CONFLICT")) return "WORKER_USERNAME_TAKEN";
  return "REGISTRATION_UNAVAILABLE";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function normalizePhone10(raw: string): string | null {
  if (CONTROL_CHAR_RE.test(raw)) return null;
  let cleaned = raw.trim().replace(/[\s.-]+/g, "");
  if (cleaned.startsWith("+84")) {
    cleaned = `0${cleaned.slice(3)}`;
  } else if (/^84[0-9]{9}$/.test(cleaned)) {
    cleaned = `0${cleaned.slice(2)}`;
  }
  return VN_PHONE_10_RE.test(cleaned) ? cleaned : null;
}

function normalizeOptionalCccd(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false };
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: true, value: null };
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false };
  }
  const cleaned = trimmed.replace(/[\s.-]+/g, "");
  if (!CCCD_12_RE.test(cleaned) || cleaned === "000000000000") {
    return { ok: false };
  }
  return { ok: true, value: cleaned };
}

export function parseWorkerRegisterBody(
  raw: unknown,
): { ok: true; value: WorkerRegisterInput } | { ok: false; code: WorkerRegisterErrorCode } {
  if (!isPlainObject(raw)) {
    return { ok: false, code: "WORKER_DISPLAY_NAME_INVALID" };
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_BODY_KEYS.has(key)) {
      return { ok: false, code: "REGISTRATION_UNAVAILABLE" };
    }
  }

  if (typeof raw.display_name !== "string" || CONTROL_CHAR_RE.test(raw.display_name)) {
    return { ok: false, code: "WORKER_DISPLAY_NAME_INVALID" };
  }
  const displayName = raw.display_name.trim().replace(/\s{2,}/g, " ");
  if (displayName.length < 2 || displayName.length > 120) {
    return { ok: false, code: "WORKER_DISPLAY_NAME_INVALID" };
  }

  if (typeof raw.phone !== "string") {
    return { ok: false, code: "WORKER_PHONE_INVALID" };
  }
  const phone = normalizePhone10(raw.phone);
  if (!phone) {
    return { ok: false, code: "WORKER_PHONE_INVALID" };
  }

  if (typeof raw.username !== "string" || CONTROL_CHAR_RE.test(raw.username)) {
    return { ok: false, code: "WORKER_USERNAME_INVALID" };
  }
  const username = raw.username.trim().toLowerCase();
  if (
    !USERNAME_UID_RE.test(username) ||
    CCCD_12_RE.test(username) ||
    VN_PHONE_10_RE.test(username) ||
    username.startsWith("nld_") ||
    username === "__system_vendor__"
  ) {
    return { ok: false, code: "WORKER_USERNAME_INVALID" };
  }

  if (typeof raw.password !== "string") {
    return { ok: false, code: "WORKER_PASSWORD_WEAK" };
  }
  if (
    raw.password.length < WORKER_REGISTER_MIN_PASSWORD_LENGTH ||
    new TextEncoder().encode(raw.password).byteLength > WORKER_REGISTER_MAX_PASSWORD_BYTES
  ) {
    return { ok: false, code: "WORKER_PASSWORD_WEAK" };
  }

  const cccdRes = normalizeOptionalCccd(raw.cccd);
  if (!cccdRes.ok) {
    return { ok: false, code: "WORKER_CCCD_INVALID" };
  }

  return {
    ok: true,
    value: {
      display_name: displayName,
      phone,
      username,
      password: raw.password,
      cccd: cccdRes.value,
    },
  };
}

async function readBoundedJson(request: Request): Promise<unknown | null> {
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    return null;
  }
  const contentLength = request.headers.get("content-length");
  if (
    contentLength !== null &&
    (!/^\d+$/.test(contentLength.trim()) ||
      Number(contentLength.trim()) > WORKER_REGISTER_MAX_BODY_BYTES)
  ) {
    return null;
  }
  if (!request.body) return null;

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > WORKER_REGISTER_MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export function buildFallbackSelfRegisteredActor(
  finalized: WorkerSelfRegisterFinalizeResult,
  displayName: string,
): Record<string, unknown> {
  return {
    app_user_id: finalized.app_user_id,
    display_name: displayName,
    capabilities: [],
    scopes: [
      {
        kind: "own",
        reference: finalized.app_user_id,
        valid_from: "0001-01-01",
        valid_to: null,
      },
    ],
    self_recruiter_suggestion: null,
    worker_account: {
      cccd_masked: finalized.cccd_masked ?? null,
      cccd_last4: finalized.cccd_last4 ?? null,
      login_username: finalized.login_username,
      account_origin: "SELF_REGISTERED",
      registration_phone: finalized.registration_phone,
      referral_code: finalized.referral_code,
      account_state: "ACTIVE",
      must_change_password: false,
      verified_episode_count: 0,
    },
  };
}

export async function handlePublicWorkerRegister(
  request: Request,
  deps: WorkerRegisterDependencies,
): Promise<Response> {
  // Strictly isolated to public-jobs host when Worker Portal is enabled.
  if (!deps.isPublicJobsHost || !deps.workerPortalEnabled) {
    return new Response(null, { status: 404, headers: NO_STORE_HEADERS });
  }

  // Same-origin / CSRF guard matching /api/auth/login.
  if (!isSameOriginAuthRequest(request)) {
    return errorResponse("CSRF_REJECTED", 403);
  }

  // Rate limit: max 5 attempts per 15 min per IP.
  const clientIp = extractClientIp(request);
  const limitDecision = deps.rateLimiter.check(clientIp);
  if (!limitDecision.allowed) {
    return errorResponse("RATE_LIMITED", 429, {
      "Retry-After": String(limitDecision.retryAfterSeconds),
    });
  }

  const rawBody = await readBoundedJson(request);
  if (rawBody === null) {
    return errorResponse("REGISTRATION_UNAVAILABLE", 400);
  }

  const parsed = parseWorkerRegisterBody(rawBody);
  if (!parsed.ok) {
    return errorResponse(parsed.code, httpStatusForWorkerRegisterError(parsed.code));
  }

  const headerIdem = request.headers.get("idempotency-key")?.trim() || null;

  const began = await deps.begin({
    display_name: parsed.value.display_name,
    phone: parsed.value.phone,
    username: parsed.value.username,
    cccd: parsed.value.cccd,
    idempotency_key: headerIdem,
  });
  if (!began.ok) {
    return errorResponse(began.code, httpStatusForWorkerRegisterError(began.code));
  }

  const intent = began.data;
  let createdAuthSubject: string | null = null;

  try {
    const authRes = await deps.createAuthUser({
      email: intent.internal_email,
      password: parsed.value.password,
      intent_token: intent.intent_token,
    });
    if (!authRes.ok) {
      await deps
        .fail({
          intent_id: intent.intent_id,
          intent_token: intent.intent_token,
          error_code: authRes.error_code,
        })
        .catch(() => undefined);
      return errorResponse(authRes.code, httpStatusForWorkerRegisterError(authRes.code));
    }

    createdAuthSubject = authRes.auth_subject;

    const finalizedRes = await deps.finalize({
      intent_id: intent.intent_id,
      intent_token: intent.intent_token,
      created_auth_subject: createdAuthSubject,
    });
    if (!finalizedRes.ok) {
      await deps.deleteAuthUser(createdAuthSubject).catch(() => undefined);
      await deps
        .fail({
          intent_id: intent.intent_id,
          intent_token: intent.intent_token,
          error_code: finalizedRes.code,
        })
        .catch(() => undefined);
      return errorResponse(
        finalizedRes.code,
        httpStatusForWorkerRegisterError(finalizedRes.code),
      );
    }

    const finalized = finalizedRes.data;

    // Auto-login via Supabase password grant to set standard HttpOnly auth cookies.
    const signInRes = await deps
      .signInAndProjectActor({
        email: intent.internal_email,
        password: parsed.value.password,
        display_name: parsed.value.display_name,
        finalized,
      })
      .catch(() => ({ ok: false as const }));

    const actor = signInRes.ok
      ? signInRes.actor
      : buildFallbackSelfRegisteredActor(finalized, parsed.value.display_name);

    return jsonResponse(
      {
        ok: true,
        actor,
        worker_account_id: finalized.worker_account_id,
        worker_code: finalized.worker_code,
        login_username: finalized.login_username,
        registration_phone: finalized.registration_phone,
        referral_code: finalized.referral_code,
        account_origin: "SELF_REGISTERED",
        cccd_masked: finalized.cccd_masked ?? null,
        cccd_last4: finalized.cccd_last4 ?? null,
      },
      201,
    );
  } catch {
    if (createdAuthSubject) {
      await deps.deleteAuthUser(createdAuthSubject).catch(() => undefined);
    }
    await deps
      .fail({
        intent_id: intent.intent_id,
        intent_token: intent.intent_token,
        error_code: "UNEXPECTED_ERROR",
      })
      .catch(() => undefined);
    return errorResponse("REGISTRATION_UNAVAILABLE", 503);
  }
}
