import "server-only";

import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import {
  approvalError,
  approvalOk,
  executeWithActor,
  hasDisallowedAuthorityHeaders,
  parseMutationJson,
  parseRequestUrl,
  resolveApprovalActor,
  resolveIdempotencyKey,
} from "./api.ts";
import {
  isApprovalUuid,
  parseRecomputeWorkdayKpiBody,
  parseRetryApprovalAiBody,
  parseTriggerBatchAiMatchBody,
  parseWorkdayKpiQuery,
} from "./contract.ts";
import {
  triggerApprovalPrecheckOutbox,
  triggerWorkdayAiMatchOutbox,
  type N8nOutboxDependencies,
  type OutboundDispatchResult,
} from "./n8n-outbox.ts";
import type { ApprovalRepository } from "./repository.ts";

export type WorkdayKpiApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: ApprovalRepository;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  timeoutMs?: number;
};

function toOutboxDeps(deps: WorkdayKpiApiDependencies): N8nOutboxDependencies {
  return {
    repository: deps.repository,
    env: deps.env,
    fetchImpl: deps.fetchImpl,
    nowMs: deps.nowMs,
    timeoutMs: deps.timeoutMs,
  };
}

export async function handleListWorkdayKpiSnapshots(
  request: Request,
  dependencies: WorkdayKpiApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const url = parseRequestUrl(request);
  if (!url) {
    return approvalError("APPROVAL_INVALID_QUERY");
  }
  const parsed = parseWorkdayKpiQuery(url.searchParams);
  if (!parsed.ok) {
    return approvalError(parsed.code);
  }

  return executeWithActor(dependencies, async (actor) =>
    dependencies.repository.listWorkdayKpiSnapshots({
      ...actor,
      ...parsed.value,
    }),
  );
}

export async function handleRecomputeWorkdayKpiSnapshots(
  request: Request,
  dependencies: WorkdayKpiApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseRecomputeWorkdayKpiBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);

  return executeWithActor(dependencies, async (actor) =>
    dependencies.repository.computeWorkdayKpiSnapshots({
      ...actor,
      ...parsed.value,
    }),
  );
}

export async function handleRetryApprovalAi(
  request: Request,
  requestId: string,
  dependencies: WorkdayKpiApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(requestId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const raw = await parseMutationJson(request, { optionalEmpty: true });
  if (!raw.ok) return raw.response;
  const parsed = parseRetryApprovalAiBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);
  const idem = resolveIdempotencyKey(request, parsed.value.idempotency_key);
  if (!idem.ok) return idem.response;

  const actor = await resolveApprovalActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const res = await triggerApprovalPrecheckOutbox(
      {
        ...actor.actor,
        request_id: requestId.toLowerCase(),
        task_id: parsed.value.task_id,
        idempotency_key: idem.key,
      },
      toOutboxDeps(dependencies),
    );
    if (!res.ok) return approvalError(res.code);
    return approvalOk(res.data, 200);
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }
}

export async function handleTriggerBatchAiMatch(
  request: Request,
  batchId: string,
  dependencies: WorkdayKpiApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(batchId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const raw = await parseMutationJson(request, { optionalEmpty: true });
  if (!raw.ok) return raw.response;
  const parsed = parseTriggerBatchAiMatchBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);
  const idem = resolveIdempotencyKey(request, parsed.value.idempotency_key);
  if (!idem.ok) return idem.response;

  const actor = await resolveApprovalActor(dependencies);
  if (!actor.ok) return actor.response;

  let targetRowIds = parsed.value.row_ids;
  if (!targetRowIds) {
    const rowsOutcome = await dependencies.repository.listWorkdayBatchRows({
      ...actor.actor,
      batch_id: batchId.toLowerCase(),
      match_tier: null,
      limit: 500,
      offset: 0,
    });
    if (!rowsOutcome.ok) return approvalError(rowsOutcome.code);
    targetRowIds = rowsOutcome.data.items
      .filter((r) => r.match_tier === "AMBIGUOUS" || r.match_tier === "UNMATCHED")
      .map((r) => r.row_id)
      .slice(0, 100);
  }

  const outboxDeps = toOutboxDeps(dependencies);
  const items: Array<{
    row_id: string;
    outbox_id: string;
    status: string;
    replayed: boolean;
    dispatch: OutboundDispatchResult;
  }> = [];

  for (const rowId of targetRowIds) {
    const rowKey = idem.key ? `${idem.key}:${rowId}` : null;
    const triggered = await triggerWorkdayAiMatchOutbox(
      {
        ...actor.actor,
        row_id: rowId,
        idempotency_key: rowKey,
      },
      outboxDeps,
    );
    if (!triggered.ok) {
      if (items.length === 0 && (triggered.code === "APPROVAL_FORBIDDEN" || triggered.code === "APPROVAL_NOT_FOUND")) {
        return approvalError(triggered.code);
      }
      continue;
    }
    items.push({
      row_id: rowId,
      outbox_id: triggered.data.outbox.outbox_id,
      status: triggered.data.outbox.status,
      replayed: triggered.data.replayed,
      dispatch: triggered.data.dispatch,
    });
  }

  return approvalOk(
    {
      batch_id: batchId.toLowerCase(),
      targeted_count: targetRowIds.length,
      queued_count: items.length,
      items,
    },
    200,
  );
}
