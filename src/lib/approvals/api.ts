import "server-only";

import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  approvalErrorMessage,
  approvalHttpStatusForError,
  parseApprovalCountsQuery,
  parseApprovalInboxQuery,
  type ApprovalErrorCode,
} from "./contract.ts";
import type { ApprovalActorRef, ApprovalRepository } from "./repository.ts";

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

export type ApprovalApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: ApprovalRepository;
};

function approvalError(code: ApprovalErrorCode): Response {
  return noStoreJson(
    { ok: false, code, message: approvalErrorMessage(code) },
    approvalHttpStatusForError(code),
  );
}

function approvalOk<T>(data: T, status = 200): Response {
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

async function resolveApprovalActor(
  dependencies: ApprovalApiDependencies,
): Promise<{ ok: true; actor: ApprovalActorRef } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: approvalError("APPROVAL_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? approvalError("UNAUTHENTICATED")
          : approvalError("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (!actor || actor.enabled !== true || !isUuid(actor.auth_subject) || !isUuid(actor.app_user_id)) {
    return { ok: false, response: approvalError("ACTOR_NOT_AVAILABLE") };
  }

  if (actor.partner_account != null || actor.worker_account != null) {
    return { ok: false, response: approvalError("APPROVAL_FORBIDDEN") };
  }

  return {
    ok: true,
    actor: {
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
    },
  };
}

async function executeWithActor<T>(
  dependencies: ApprovalApiDependencies,
  run: (actor: ApprovalActorRef) => Promise<{ ok: true; data: T } | { ok: false; code: ApprovalErrorCode }>,
): Promise<Response> {
  const actor = await resolveApprovalActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const outcome = await run(actor.actor);
    if (!outcome.ok) return approvalError(outcome.code);
    return approvalOk(outcome.data, 200);
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }
}

export async function handleGetApprovalInbox(
  request: Request,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const url = parseRequestUrl(request);
  if (!url) return approvalError("APPROVAL_INVALID_QUERY");
  const query = parseApprovalInboxQuery(url);
  if (!query.ok) return approvalError(query.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listInbox({ ...actor, ...query.value }),
  );
}

export async function handleGetApprovalCounts(
  request: Request,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const url = parseRequestUrl(request);
  if (!url) return approvalError("APPROVAL_INVALID_QUERY");
  const query = parseApprovalCountsQuery(url);
  if (!query.ok) return approvalError(query.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.getCounts(actor),
  );
}
