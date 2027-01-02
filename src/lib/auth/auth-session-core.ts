import {
  projectClientCapabilities,
  projectClientScopes,
  type ActorRepository,
  type ActorResolution,
  type DirectEntryActor,
  type SessionIdentity,
} from "./direct-entry-v2.ts";
import {
  createMaintenanceApiResponse,
  evaluateAuthActorMaintenance,
} from "../maintenance/maintenance-guard.ts";
import type { OrgMaintenanceState } from "../maintenance/contract.ts";
import { readVerifiedSupabaseSessionId } from "./direct-entry-session-core.ts";
import { isSameOriginAuthRequest } from "./same-origin-auth-request.ts";
import {
  BI_COLOR_MODE_COOKIE,
  BI_LAYOUT_PREF_COOKIE,
  BI_PREF_SCOPE_COOKIE,
  BI_THEME_PREF_COOKIE,
} from "../theme/theme-registry.ts";
import { z } from "zod";

const MAX_BODY_BYTES = 4096;
const MAX_PASSWORD_BYTES = 1024;
const PARTNER_LOGIN_CODE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PARTNER_RESERVED_CODE = "__system_vendor__";
const WORKER_CCCD_PATTERN = /^[0-9]{12}$/;
const WORKER_PHONE_PATTERN = /^0[0-9]{9}$/;
const WORKER_LOGIN_IDENTIFIER_PATTERN = /^[a-z0-9][a-z0-9._-]{2,47}$/;
const WORKER_DUMMY_LOGIN_EMAIL =
  "nld_00000000000000000000000000000000@hrpartner.vn";
const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Pragma": "no-cache",
  "Expires": "0",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};
const emailSchema = z.email().max(254);

export type LoginMode = "hrp" | "partner" | "worker";
export type AuthHostScope = "bi" | "public-jobs";

type User = { id: string };

export type AuthClient = {
  auth: {
    signInWithPassword(input: { email: string; password: string }): Promise<{
      data: {
        user: User | null;
        session?: { access_token?: string | null } | null;
      };
      error: unknown;
    }>;
    getUser(): Promise<{ data: { user: User | null }; error: unknown }>;
    getClaims?(jwt?: string): Promise<{
      data: { claims?: Record<string, unknown> | null } | null;
      error: unknown;
    }>;
    signOut(options: { scope: "local" }): Promise<{ error: unknown }>;
  };
};

export type AuthDependencies = {
  createClient(): Promise<AuthClient>;
  repository: ActorRepository;
  resolveActor(input: {
    session: SessionIdentity;
    repository: ActorRepository;
    at: string;
  }): Promise<ActorResolution>;
  now(): string;
  hostScope?: AuthHostScope;
  workerPortalEnabled?: boolean;
  partnerPortalEnabled?: boolean;
  workerOnly?: boolean;
  getMaintenanceState?: () => Promise<OrgMaintenanceState>;
};

export const BI_PARTNER_LOGIN_MOVED_MESSAGE =
  "Tài khoản Đối tác (Vendor/CTV) đã chuyển sang ứng dụng Việc làm HRPartner (hrpartner.vn).";

function json(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE_HEADERS });
}

function failure(code: string, status: number, message?: string): Response {
  return json(
    message !== undefined ? { ok: false, code, message } : { ok: false, code },
    status,
  );
}

function actorProjection(actor: DirectEntryActor) {
  // P2.5-HF-R5: display_name is the only identity field added for the header.
  // Email, auth_subject, login metadata, raw CCCD, and raw effective_grants are never projected.
  const base = {
    app_user_id: actor.app_user_id,
    display_name: actor.display_name,
    capabilities: projectClientCapabilities(actor),
    scopes: projectClientScopes(actor),
    self_recruiter_suggestion: actor.self_recruiter_suggestion,
  };
  if (actor.worker_account) {
    return {
      ...base,
      worker_account: {
        cccd_masked: actor.worker_account.cccd_masked ?? null,
        cccd_last4: actor.worker_account.cccd_last4 ?? null,
        ...(actor.worker_account.login_username !== undefined
          ? { login_username: actor.worker_account.login_username }
          : {}),
        ...(actor.worker_account.account_origin !== undefined
          ? { account_origin: actor.worker_account.account_origin }
          : {}),
        ...(actor.worker_account.registration_phone !== undefined
          ? { registration_phone: actor.worker_account.registration_phone }
          : {}),
        ...(actor.worker_account.referral_code !== undefined
          ? { referral_code: actor.worker_account.referral_code }
          : {}),
        account_state: actor.worker_account.account_state,
        must_change_password: actor.worker_account.must_change_password,
        verified_episode_count: actor.worker_account.verified_episode_count,
      },
    };
  }
  if (!actor.partner_account) {
    return base;
  }
  return {
    ...base,
    partner_account: {
      partner_kind: actor.partner_account.partner_kind,
      partner_code: actor.partner_account.partner_id,
      account_state: actor.partner_account.account_state,
      must_change_password: actor.partner_account.must_change_password,
    },
  };
}

function sameOriginFailure(request: Request): Response | null {
  return isSameOriginAuthRequest(request) ? null : failure("CSRF_REJECTED", 403);
}

async function readBoundedJson(request: Request): Promise<unknown | null> {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return null;
  }
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null &&
      (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_BODY_BYTES)) {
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
      if (size > MAX_BODY_BYTES) {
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
  }
}

type ProjectedCredentials =
  | { kind: "email"; email: string; password: string; loginMode: "hrp" | "partner" }
  | { kind: "worker"; cccd: string; password: string; loginMode: "worker" };

function projectCredentials(value: unknown): ProjectedCredentials | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const hasLoginMode = Object.hasOwn(record, "login_mode");
  if (
    !(keys.length === 2 || (keys.length === 3 && hasLoginMode)) ||
    !Object.hasOwn(record, "email") ||
    !Object.hasOwn(record, "password") ||
    typeof record.email !== "string" ||
    typeof record.password !== "string"
  ) {
    return null;
  }

  let loginMode: LoginMode = "hrp";
  if (hasLoginMode) {
    if (
      record.login_mode !== "hrp" &&
      record.login_mode !== "partner" &&
      record.login_mode !== "worker"
    ) {
      return null;
    }
    loginMode = record.login_mode;
  }

  if (
    record.password.length === 0 ||
    new TextEncoder().encode(record.password).byteLength > MAX_PASSWORD_BYTES
  ) {
    return null;
  }

  if (loginMode === "worker") {
    const trimmed = record.email.trim();
    if (WORKER_CCCD_PATTERN.test(trimmed)) {
      return { kind: "worker", cccd: trimmed, password: record.password, loginMode: "worker" };
    }
    const strippedPhone = trimmed.replace(/[\s.-]+/g, "");
    if (strippedPhone.startsWith("+84") && WORKER_PHONE_PATTERN.test("0" + strippedPhone.slice(3))) {
      return {
        kind: "worker",
        cccd: "0" + strippedPhone.slice(3),
        password: record.password,
        loginMode: "worker",
      };
    }
    if (/^84[0-9]{9}$/.test(strippedPhone)) {
      return {
        kind: "worker",
        cccd: "0" + strippedPhone.slice(2),
        password: record.password,
        loginMode: "worker",
      };
    }
    if (WORKER_PHONE_PATTERN.test(strippedPhone)) {
      return { kind: "worker", cccd: strippedPhone, password: record.password, loginMode: "worker" };
    }
    const lowered = trimmed.toLowerCase();
    if (
      !WORKER_LOGIN_IDENTIFIER_PATTERN.test(lowered) ||
      lowered === PARTNER_RESERVED_CODE ||
      lowered.startsWith("nld_")
    ) {
      return null;
    }
    return { kind: "worker", cccd: lowered, password: record.password, loginMode: "worker" };
  }

  const identifier = record.email.trim().toLowerCase();
  let email: string;
  if (loginMode === "partner") {
    if (identifier === PARTNER_RESERVED_CODE || !PARTNER_LOGIN_CODE_PATTERN.test(identifier)) {
      return null;
    }
    email = `${identifier}@hrpartner.vn`;
  } else {
    email = PARTNER_LOGIN_CODE_PATTERN.test(identifier)
      ? `${identifier}@hrpartner.vn`
      : identifier;
  }

  if (!emailSchema.safeParse(email).success) {
    return null;
  }
  return { kind: "email", email, password: record.password, loginMode };
}

function isRateLimitRejection(error: unknown): boolean {
  return typeof error === "object" && error !== null && "status" in error && error.status === 429;
}

function isCredentialRejection(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("status" in error)) return true;
  const status = error.status;
  return typeof status !== "number" || status === 400 || status === 401;
}

async function resolveActor(
  dependencies: AuthDependencies,
  userId: string,
  readSessionId?: () => Promise<string | null>,
): Promise<ActorResolution> {
  return dependencies.resolveActor({
    session: {
      auth_subject: userId,
      provider: "supabase",
      authenticated_at: null,
      ...(readSessionId ? { read_session_id: readSessionId } : {}),
    },
    repository: dependencies.repository,
    at: dependencies.now(),
  });
}

export async function createAuthLoginResponse(
  request: Request,
  dependencies: AuthDependencies,
): Promise<Response> {
  const csrf = sameOriginFailure(request);
  if (csrf) return csrf;

  const credentials = projectCredentials(await readBoundedJson(request));
  if (!credentials) return failure("AUTH_REQUEST_INVALID", 400);
  if (dependencies.workerOnly && credentials.kind !== "worker") {
    return failure("AUTH_LOGIN_MODE_MISMATCH", 403);
  }
  if (dependencies.hostScope === "public-jobs") {
    if (credentials.loginMode === "hrp") {
      return failure("AUTH_LOGIN_MODE_MISMATCH", 403);
    }
    if (credentials.loginMode === "partner" && dependencies.partnerPortalEnabled !== true) {
      return failure("AUTH_LOGIN_MODE_MISMATCH", 403);
    }
  } else if (
    dependencies.hostScope === "bi" &&
    (credentials.loginMode === "worker" || credentials.loginMode === "partner")
  ) {
    return failure(
      "AUTH_LOGIN_MODE_MISMATCH",
      403,
      credentials.loginMode === "partner" ? BI_PARTNER_LOGIN_MOVED_MESSAGE : undefined,
    );
  }

  const maintenance = dependencies.getMaintenanceState
    ? await dependencies.getMaintenanceState().catch(() => null)
    : null;
  if (maintenance?.portalEnabled) {
    if (
      dependencies.hostScope === "public-jobs" ||
      credentials.loginMode === "partner" ||
      credentials.loginMode === "worker"
    ) {
      return createMaintenanceApiResponse("portal", maintenance.portalMessage);
    }
  }

  try {
    let loginEmail: string;
    let isDummyWorkerAuth = false;
    if (credentials.kind === "worker") {
      if (dependencies.workerPortalEnabled !== true) {
        return failure("WORKER_PORTAL_DISABLED", 403);
      }
      if (typeof dependencies.repository.resolveWorkerLoginIdentifier !== "function") {
        return failure("AUTH_UNAVAILABLE", 503);
      }
      const identifier = await dependencies.repository.resolveWorkerLoginIdentifier(
        credentials.cccd,
      );
      if (!identifier.ok) {
        if (identifier.reason === "LOCKED") {
          return failure("ACCOUNT_NOT_AVAILABLE", 403);
        }
        if (identifier.reason === "UNAVAILABLE") {
          return failure("AUTH_UNAVAILABLE", 503);
        }
        // SEC-29: run consistent dummy Auth path on NOT_FOUND to mitigate timing & rate-limit enumeration.
        isDummyWorkerAuth = true;
        loginEmail = WORKER_DUMMY_LOGIN_EMAIL;
      } else if (
        identifier.account_state === "PROVISIONING" ||
        !PARTNER_LOGIN_CODE_PATTERN.test(identifier.internal_login_code)
      ) {
        isDummyWorkerAuth = true;
        loginEmail = WORKER_DUMMY_LOGIN_EMAIL;
      } else {
        loginEmail = `${identifier.internal_login_code}@hrpartner.vn`;
      }
    } else {
      loginEmail = credentials.email;
    }

    const client = await dependencies.createClient();
    const signedIn = await client.auth.signInWithPassword({
      email: loginEmail,
      password: credentials.password,
    });
    if (isDummyWorkerAuth) {
      if (!signedIn.error && signedIn.data.user?.id) {
        await client.auth.signOut({ scope: "local" }).catch(() => null);
      }
      if (signedIn.error && isRateLimitRejection(signedIn.error)) {
        return failure("AUTH_RATE_LIMITED", 429);
      }
      return failure("AUTH_INVALID_CREDENTIALS", 401);
    }
    if (signedIn.error) {
      if (isRateLimitRejection(signedIn.error)) {
        return failure("AUTH_RATE_LIMITED", 429);
      }
      return isCredentialRejection(signedIn.error)
        ? failure("AUTH_INVALID_CREDENTIALS", 401)
        : failure("AUTH_UNAVAILABLE", 503);
    }
    if (!signedIn.data.user?.id) {
      return failure("AUTH_INVALID_CREDENTIALS", 401);
    }
    const signedInUserId = signedIn.data.user.id;
    const accessToken = signedIn.data.session?.access_token ?? undefined;

    const actor = await resolveActor(
      dependencies,
      signedInUserId,
      () => readVerifiedSupabaseSessionId(client, signedInUserId, accessToken),
    );
    if (!actor.ok) {
      const signedOut = await client.auth.signOut({ scope: "local" });
      if (signedOut.error) return failure("AUTH_UNAVAILABLE", 503);
      return actor.reason === "ACTOR_PENDING_ACTIVATION"
        ? failure("ACCOUNT_PENDING_ACTIVATION", 403)
        : failure("ACCOUNT_NOT_AVAILABLE", 403);
    }
    const isPartnerActor = Boolean(actor.actor.partner_account);
    const isWorkerActor = Boolean(actor.actor.worker_account);
    const hostActorMismatch =
      (dependencies.hostScope === "public-jobs" && !isPartnerActor && !isWorkerActor) ||
      (dependencies.hostScope === "bi" && (isWorkerActor || isPartnerActor));
    if (
      hostActorMismatch ||
      (credentials.loginMode === "hrp" && (isPartnerActor || isWorkerActor)) ||
      (credentials.loginMode === "partner" && (!isPartnerActor || isWorkerActor)) ||
      (credentials.loginMode === "worker" && (!isWorkerActor || isPartnerActor))
    ) {
      const signedOut = await client.auth.signOut({ scope: "local" });
      if (signedOut.error) return failure("AUTH_UNAVAILABLE", 503);
      return failure(
        "AUTH_LOGIN_MODE_MISMATCH",
        403,
        dependencies.hostScope === "bi" && isPartnerActor
          ? BI_PARTNER_LOGIN_MOVED_MESSAGE
          : undefined,
      );
    }
    if (maintenance) {
      const maintenanceResponse = evaluateAuthActorMaintenance({
        actor: actor.actor,
        hostScope: dependencies.hostScope ?? "bi",
        maintenance,
      });
      if (maintenanceResponse) {
        const signedOut = await client.auth.signOut({ scope: "local" });
        if (signedOut.error) return failure("AUTH_UNAVAILABLE", 503);
        return maintenanceResponse;
      }
    }
    return json({ ok: true, actor: actorProjection(actor.actor) }, 200);
  } catch {
    return failure("AUTH_UNAVAILABLE", 503);
  }
}

export async function createAuthLogoutResponse(
  request: Request,
  dependencies: Pick<AuthDependencies, "createClient">,
): Promise<Response> {
  const csrf = sameOriginFailure(request);
  if (csrf) return csrf;
  try {
    const client = await dependencies.createClient();
    const { error } = await client.auth.signOut({ scope: "local" });
    if (error) return failure("AUTH_UNAVAILABLE", 503);
    const forwardedProto = request.headers
      .get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    const secure = forwardedProto
      ? forwardedProto === "https"
      : request.url.startsWith("https://");
    const secureSuffix = secure ? "; Secure" : "";
    const headers = new Headers(NO_STORE_HEADERS);
    for (const cookieName of [
      BI_LAYOUT_PREF_COOKIE,
      BI_COLOR_MODE_COOKIE,
      BI_THEME_PREF_COOKIE,
      BI_PREF_SCOPE_COOKIE,
    ]) {
      headers.append(
        "Set-Cookie",
        `${cookieName}=; Path=/; Max-Age=0; SameSite=Lax${secureSuffix}`,
      );
    }
    return new Response(null, { status: 204, headers });
  } catch {
    return failure("AUTH_UNAVAILABLE", 503);
  }
}

export async function createAuthSessionResponse(
  resolveSession: () => Promise<{
    actor: ActorResolution;
  }>,
  options?: {
    hostScope?: AuthHostScope;
    getMaintenanceState?: () => Promise<OrgMaintenanceState>;
  },
): Promise<Response> {
  try {
    const maintenance = options?.getMaintenanceState
      ? await options.getMaintenanceState().catch(() => null)
      : null;
    if (options?.hostScope === "public-jobs" && maintenance?.portalEnabled) {
      return createMaintenanceApiResponse("portal", maintenance.portalMessage);
    }

    const result = await resolveSession();
    if (!result.actor.ok) {
      if (result.actor.reason === "UNAUTHENTICATED") {
        return failure("AUTH_UNAUTHENTICATED", 401);
      }
      if (result.actor.reason === "ACTOR_PENDING_ACTIVATION") {
        return failure("ACCOUNT_PENDING_ACTIVATION", 403);
      }
      return failure("ACCOUNT_NOT_AVAILABLE", 403);
    }
    const resolved = result.actor.actor;
    const isPartnerActor = Boolean(resolved.partner_account);
    const isWorkerActor = Boolean(resolved.worker_account);
    if (
      (options?.hostScope === "public-jobs" && !isPartnerActor && !isWorkerActor) ||
      (options?.hostScope === "bi" && (isWorkerActor || isPartnerActor))
    ) {
      return failure("ACCOUNT_NOT_AVAILABLE", 403);
    }
    if (maintenance) {
      const maintenanceResponse = evaluateAuthActorMaintenance({
        actor: resolved,
        hostScope: options?.hostScope ?? "bi",
        maintenance,
      });
      if (maintenanceResponse) {
        return maintenanceResponse;
      }
    }
    return json({ ok: true, actor: actorProjection(resolved) }, 200);
  } catch {
    return failure("AUTH_UNAVAILABLE", 503);
  }
}
