import "server-only";

import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { readBoundedJson } from "../direct-entry/write-api.ts";
import { isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  parseCreateProjectBody,
  parseGrantTeamScopeBody,
  parseProjectHubListQuery,
  parseProjectHubTimelineQuery,
  parseProjectIdParam,
  parseUpdateProjectLocationBody,
  parseUpdateProjectPayrollScheduleBody,
  parseUpdateProjectProfileBody,
  projectHubErrorMessage,
  projectHubHttpStatusForError,
  type ProjectHubErrorCode,
} from "./project-hub-contract.ts";
import type { ProjectHubActorRef, ProjectHubRepository } from "./project-hub-repository.ts";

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

export type ProjectHubApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: ProjectHubRepository;
};

function projectHubError(code: ProjectHubErrorCode): Response {
  return noStoreJson(
    { ok: false, code, message: projectHubErrorMessage(code) },
    projectHubHttpStatusForError(code),
  );
}

function projectHubOk<T>(data: T, status = 200): Response {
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

async function resolveProjectHubActor(
  dependencies: ProjectHubApiDependencies,
): Promise<{ ok: true; actor: ProjectHubActorRef } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: projectHubError("PROJECT_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? projectHubError("UNAUTHENTICATED")
          : projectHubError("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (!actor || actor.enabled !== true || !isUuid(actor.auth_subject) || !isUuid(actor.app_user_id)) {
    return { ok: false, response: projectHubError("ACTOR_NOT_AVAILABLE") };
  }

  if (actor.partner_account != null || actor.worker_account != null) {
    return { ok: false, response: projectHubError("PROJECT_HUB_FORBIDDEN") };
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
  options: { allowTeamId?: boolean } = {},
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  if (!isSameOriginAuthRequest(request)) {
    return { ok: false, response: projectHubError("CSRF_REJECTED") };
  }
  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return { ok: false, response: projectHubError("CONTENT_TYPE_INVALID") };
  }
  const body = await readBoundedJson(request);
  if (body === null) {
    return { ok: false, response: projectHubError("BODY_INVALID") };
  }
  // `team_id` is the target business key on team-scope grant (top-level only);
  // strip it before the generic authority-key scan while strict parsing validates it.
  const authorityTarget =
    options.allowTeamId &&
    typeof body === "object" &&
    body !== null &&
    !Array.isArray(body)
      ? Object.fromEntries(Object.entries(body).filter(([k]) => k !== "team_id"))
      : body;
  try {
    if (!validateClientBusinessPayload(authorityTarget).ok) {
      return { ok: false, response: projectHubError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
    }
  } catch {
    return { ok: false, response: projectHubError("PROJECT_INPUT_INVALID") };
  }
  return { ok: true, body };
}

function checkIdempotencyHeader(request: Request, bodyKey: string): Response | null {
  const headerKey = request.headers.get("idempotency-key");
  if (headerKey !== null && headerKey !== bodyKey) {
    return projectHubError("IDEMPOTENCY_KEY_MISMATCH");
  }
  return null;
}

async function executeWithActor<T>(
  dependencies: ProjectHubApiDependencies,
  run: (actor: ProjectHubActorRef) => Promise<{ ok: true; data: T } | { ok: false; code: ProjectHubErrorCode }>,
  successStatus: number | ((data: T) => number) = 200,
): Promise<Response> {
  const actor = await resolveProjectHubActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const outcome = await run(actor.actor);
    if (!outcome.ok) return projectHubError(outcome.code);
    const status = typeof successStatus === "function" ? successStatus(outcome.data) : successStatus;
    return projectHubOk(outcome.data, status);
  } catch {
    return projectHubError("PROJECT_UNAVAILABLE");
  }
}

export async function handleGetProjectCatalogs(
  request: Request,
  dependencies: ProjectHubApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectHubError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const url = parseRequestUrl(request);
  if (!url || !url.searchParams.keys().next().done) {
    return projectHubError("PROJECT_HUB_FILTER_INVALID");
  }
  return executeWithActor(dependencies, (actor) => dependencies.repository.getFilterCatalogs(actor));
}

export async function handleListProjects(
  request: Request,
  dependencies: ProjectHubApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectHubError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const url = parseRequestUrl(request);
  if (!url) return projectHubError("PROJECT_HUB_FILTER_INVALID");
  const query = parseProjectHubListQuery(url);
  if (!query.ok) return projectHubError(query.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listProjects({ ...actor, ...query.value }),
  );
}

export async function handleCreateProject(
  request: Request,
  dependencies: ProjectHubApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectHubError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseCreateProjectBody(raw.body);
  if (!parsed.ok) return projectHubError(parsed.code);
  const mismatch = checkIdempotencyHeader(request, parsed.value.idempotency_key);
  if (mismatch) return mismatch;

  return executeWithActor(
    dependencies,
    (actor) => dependencies.repository.createProject({ ...actor, ...parsed.value }),
    (data) => (data.created ? 201 : 200),
  );
}

export async function handleGetProjectDetail(
  request: Request,
  projectId: string,
  dependencies: ProjectHubApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectHubError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const id = parseProjectIdParam(projectId);
  if (!id.ok) return projectHubError(id.code);
  const url = parseRequestUrl(request);
  if (!url || !url.searchParams.keys().next().done) {
    return projectHubError("PROJECT_HUB_FILTER_INVALID");
  }

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.getProjectDetail({ ...actor, project_id: id.value }),
  );
}

export async function handleUpdateProjectProfile(
  request: Request,
  projectId: string,
  dependencies: ProjectHubApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectHubError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const id = parseProjectIdParam(projectId);
  if (!id.ok) return projectHubError(id.code);

  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseUpdateProjectProfileBody(raw.body);
  if (!parsed.ok) return projectHubError(parsed.code);
  const mismatch = checkIdempotencyHeader(request, parsed.value.idempotency_key);
  if (mismatch) return mismatch;

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.updateProfile({
      ...actor,
      project_id: id.value,
      ...parsed.value,
    }),
  );
}

export async function handleUpdateProjectLocation(
  request: Request,
  projectId: string,
  dependencies: ProjectHubApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectHubError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const id = parseProjectIdParam(projectId);
  if (!id.ok) return projectHubError(id.code);

  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseUpdateProjectLocationBody(raw.body);
  if (!parsed.ok) return projectHubError(parsed.code);
  const mismatch = checkIdempotencyHeader(request, parsed.value.idempotency_key);
  if (mismatch) return mismatch;

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.updateLocation({
      ...actor,
      project_id: id.value,
      ...parsed.value,
    }),
  );
}

export async function handleUpdateProjectPayrollSchedule(
  request: Request,
  projectId: string,
  dependencies: ProjectHubApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectHubError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const id = parseProjectIdParam(projectId);
  if (!id.ok) return projectHubError(id.code);

  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseUpdateProjectPayrollScheduleBody(raw.body);
  if (!parsed.ok) return projectHubError(parsed.code);
  const mismatch = checkIdempotencyHeader(request, parsed.value.idempotency_key);
  if (mismatch) return mismatch;

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.updatePayrollSchedule({
      ...actor,
      project_id: id.value,
      ...parsed.value,
    }),
  );
}

export async function handleGrantProjectTeamScope(
  request: Request,
  projectId: string,
  dependencies: ProjectHubApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectHubError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const id = parseProjectIdParam(projectId);
  if (!id.ok) return projectHubError(id.code);

  const raw = await parseMutationJson(request, { allowTeamId: true });
  if (!raw.ok) return raw.response;
  const parsed = parseGrantTeamScopeBody(raw.body);
  if (!parsed.ok) return projectHubError(parsed.code);
  const mismatch = checkIdempotencyHeader(request, parsed.value.idempotency_key);
  if (mismatch) return mismatch;

  return executeWithActor(
    dependencies,
    (actor) =>
      dependencies.repository.grantTeamScope({
        ...actor,
        project_id: id.value,
        ...parsed.value,
      }),
    201,
  );
}

export async function handleListProjectTimeline(
  request: Request,
  projectId: string,
  dependencies: ProjectHubApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectHubError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const id = parseProjectIdParam(projectId);
  if (!id.ok) return projectHubError(id.code);

  const url = parseRequestUrl(request);
  if (!url) return projectHubError("PROJECT_HUB_FILTER_INVALID");
  const query = parseProjectHubTimelineQuery(url);
  if (!query.ok) return projectHubError(query.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listTimeline({
      ...actor,
      project_id: id.value,
      ...query.value,
    }),
  );
}
