import "server-only";

import { createHash, randomUUID } from "node:crypto";
import type { OrgBrandingIdentity } from "../appearance/contract.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { failJson, isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import { notifySalaryAdvanceUpdate } from "../worker-notifications/push-bridge.ts";
import {
  buildSalaryAdvanceBatchBillStorageKey,
  buildSalaryAdvanceEvidenceStorageKey,
  inspectSalaryAdvanceEvidenceContent,
  type SalaryAdvanceEvidenceStorage,
} from "./r2-salary-advance-evidence-storage.ts";
import {
  MAX_SALARY_ADVANCE_EXPORT_ROWS,
  SALARY_ADVANCE_EVIDENCE_MAX_BYTES,
  SALARY_ADVANCE_EXPORT_PAGE_SIZE,
  computeAdminEditRequestFingerprint,
  computeCreateDisbursementBatchFingerprint,
  computeCreateRequestFingerprint,
  computeFinalizeEvidenceFingerprint,
  computePostMessageFingerprint,
  computeReserveEvidenceFingerprint,
  computeReviewEvidenceFingerprint,
  computeTransitionRequestFingerprint,
  formatIsoUtcToHcmDate,
  isSalaryAdvanceExecutedState,
  parseAdminEditSalaryAdvanceRequestBody,
  parseCreateDisbursementBatchBody,
  parseCreateSalaryAdvanceRequestBody,
  parseEvidenceVersionParam,
  parseExportSalaryAdvanceRequestsQuery,
  parseFinalizeSalaryAdvanceEvidenceBody,
  parseListDisbursementBatchesQuery,
  parseListProjectWorkersQuery,
  parseListSalaryAdvanceRequestsQuery,
  parseListWorkerHistoryQuery,
  parseManageDisbursingAccountantBody,
  parseNoQueryParams,
  parsePostSalaryAdvanceMessageBody,
  parseProjectIdParam,
  parseReserveSalaryAdvanceEvidenceBody,
  parseReviewSalaryAdvanceEvidenceBody,
  parseTransitionSalaryAdvanceRequestBody,
  parseUpdateDisbursementBatchBody,
  parseUuidParam,
  parseWorkerPortraitQuery,
  salaryAdvanceHttpStatusForError,
  type SalaryAdvanceErrorCode,
  type SalaryAdvanceEvidenceMimeType,
  type SalaryAdvanceEvidenceReserveResponse,
  type SalaryAdvanceEvidenceReviewState,
  type SalaryAdvanceQueue,
  type SalaryAdvanceRequestListResponse,
  type SalaryAdvanceRequestState,
  type SalaryAdvanceRequestSummary,
  type SalaryAdvanceWorkerOption,
} from "./salary-advance-contract.ts";
import {
  SALARY_ADVANCE_EXPORT_XLSX_CONTENT_TYPE,
  buildSalaryAdvanceExportFilename,
  buildSalaryAdvanceExportXlsx,
} from "./salary-advance-export.ts";
import type { SalaryAdvanceRepository } from "./salary-advance-repository.ts";
import {
  countActionableRequestsForTab,
  type SalaryAdvanceWorkspaceTabId,
} from "./salary-advance-ui-model.ts";

export const MAX_SALARY_ADVANCE_MUTATION_JSON_BYTES = 8_192;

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
] as const;

export type SalaryAdvanceApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: SalaryAdvanceRepository;
  storage?: SalaryAdvanceEvidenceStorage;
  resolveBranding?(): Promise<Partial<OrgBrandingIdentity> | null>;
};

function salAdvError(code: SalaryAdvanceErrorCode): Response {
  return failJson(code, salaryAdvanceHttpStatusForError(code));
}

function salAdvOk<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
}

function directEntryFeatureGate(enabledFlag: string | undefined): Response | null {
  return enabledFlag === "true" ? null : failJson("NOT_FOUND", 404);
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

async function resolveSalaryAdvanceActor(
  dependencies: SalaryAdvanceApiDependencies,
): Promise<
  | {
      ok: true;
      auth_subject: string;
      app_user_id: string;
    }
  | { ok: false; response: Response }
> {
  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    console.error("[salary-advance] session resolution failed");
    return { ok: false, response: salAdvError("SALARY_ADVANCE_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? salAdvError("UNAUTHENTICATED")
          : salAdvError("ACTOR_NOT_AVAILABLE"),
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
    return { ok: false, response: salAdvError("ACTOR_NOT_AVAILABLE") };
  }

  return {
    ok: true,
    auth_subject: actor.auth_subject.toLowerCase(),
    app_user_id: actor.app_user_id.toLowerCase(),
  };
}

async function readBoundedJsonBody(
  request: Request,
  limitBytes: number,
): Promise<
  | { ok: true; value: unknown }
  | { ok: false; code: "INVALID_JSON" | "REQUEST_BODY_TOO_LARGE" }
> {
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    return { ok: false, code: "INVALID_JSON" };
  }

  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, code: "INVALID_JSON" };
    }
    const parsedLength = Number(trimmed);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      return { ok: false, code: "INVALID_JSON" };
    }
    if (parsedLength > limitBytes) {
      return { ok: false, code: "REQUEST_BODY_TOO_LARGE" };
    }
  }

  if (!request.body) {
    return { ok: false, code: "INVALID_JSON" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > limitBytes) {
        await reader.cancel();
        return { ok: false, code: "REQUEST_BODY_TOO_LARGE" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, code: "INVALID_JSON" };
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: false, code: "INVALID_JSON" };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const rawText = new TextDecoder("utf-8", { fatal: true }).decode(combined);
    return { ok: true, value: JSON.parse(rawText) as unknown };
  } catch {
    return { ok: false, code: "INVALID_JSON" };
  }
}

async function safeDeleteStagedObject(
  storage: SalaryAdvanceEvidenceStorage,
  storageKey: string,
): Promise<boolean> {
  try {
    await storage.deleteStaged(storageKey);
    return true;
  } catch {
    console.error("[salary-advance] staged evidence cleanup failed");
    return false;
  }
}

function inlineBinaryImageResponse(
  bytes: Uint8Array,
  mimeType: "image/jpeg" | "image/png",
): Response {
  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: {
      "Content-Type": mimeType,
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

export const SERVER_BADGE_COUNT_PAGE_SIZE = 100;
export const MAX_SERVER_BADGE_SLICE_PAGES = 10;

export type ServerQueueBadgeCountResult = {
  count: number;
  capped: boolean;
};

type BadgeScanSlice = {
  request_state: SalaryAdvanceRequestState | null;
  evidence_review_state: SalaryAdvanceEvidenceReviewState | null;
};

function tabIdForQueue(
  queue: Extract<SalaryAdvanceQueue, "PM" | "ACCOUNTANT" | "SUPERVISORY">,
): SalaryAdvanceWorkspaceTabId {
  if (queue === "PM") return "pm";
  if (queue === "ACCOUNTANT") return "accountant";
  return "supervisory";
}

function resolveBadgeScanSlicesForQueue(
  queue: Extract<SalaryAdvanceQueue, "PM" | "ACCOUNTANT" | "SUPERVISORY">,
  options?: { isDisbursingOnly?: boolean },
): ReadonlyArray<BadgeScanSlice> {
  if (queue === "PM") {
    return [
      { request_state: "OPEN", evidence_review_state: null },
      { request_state: "NEEDS_INFO", evidence_review_state: null },
    ];
  }
  if (queue === "ACCOUNTANT") {
    if (options?.isDisbursingOnly) {
      return [{ request_state: "APPROVED", evidence_review_state: null }];
    }
    return [
      { request_state: "OPEN", evidence_review_state: null },
      { request_state: null, evidence_review_state: "PENDING_REVIEW" },
    ];
  }
  return [
    { request_state: "OPEN", evidence_review_state: null },
    { request_state: "NEEDS_INFO", evidence_review_state: null },
    { request_state: null, evidence_review_state: "PENDING_REVIEW" },
  ];
}

export async function computeServerQueueBadgeCount(params: {
  repository: SalaryAdvanceRepository;
  auth_subject: string;
  app_user_id: string;
  queue: Extract<SalaryAdvanceQueue, "PM" | "ACCOUNTANT" | "SUPERVISORY">;
  isDisbursingOnly?: boolean;
  initialUnfilteredFirstPage?: SalaryAdvanceRequestListResponse | null;
  pageSize?: number;
  maxPagesPerSlice?: number;
}): Promise<ServerQueueBadgeCountResult | null> {
  const tabId = tabIdForQueue(params.queue);
  const effectivePageSize =
    params.pageSize !== undefined &&
    Number.isSafeInteger(params.pageSize) &&
    params.pageSize >= 1 &&
    params.pageSize <= 100
      ? params.pageSize
      : SERVER_BADGE_COUNT_PAGE_SIZE;
  const maxPagesPerSlice =
    params.maxPagesPerSlice !== undefined &&
    Number.isSafeInteger(params.maxPagesPerSlice) &&
    params.maxPagesPerSlice >= 1
      ? params.maxPagesPerSlice
      : MAX_SERVER_BADGE_SLICE_PAGES;

  if (
    params.initialUnfilteredFirstPage &&
    !params.initialUnfilteredFirstPage.has_more
  ) {
    return {
      count: countActionableRequestsForTab(
        params.initialUnfilteredFirstPage.requests,
        tabId,
      ),
      capped: false,
    };
  }

  const slices = resolveBadgeScanSlicesForQueue(params.queue, {
    isDisbursingOnly: params.isDisbursingOnly,
  });
  const sliceResults = await Promise.all(
    slices.map(async (slice) => {
      const rows: SalaryAdvanceRequestSummary[] = [];
      const seenCursors = new Set<string>();
      let cursor: string | null = null;
      let capped = false;
      let anyPageOk = false;

      for (let pageIdx = 0; pageIdx < maxPagesPerSlice; pageIdx += 1) {
        const pageResult = await params.repository.listRequests({
          auth_subject: params.auth_subject,
          app_user_id: params.app_user_id,
          queue: params.queue,
          project_id: null,
          request_state: slice.request_state,
          evidence_review_state: slice.evidence_review_state,
          search: null,
          cursor,
          page_size: effectivePageSize,
        });
        if (!pageResult.ok) {
          if (anyPageOk) {
            capped = true;
          }
          break;
        }

        anyPageOk = true;
        const page = pageResult.data;
        rows.push(...page.requests);

        if (!page.has_more) {
          return { rows, capped: false, anyPageOk: true };
        }

        if (
          pageIdx + 1 >= maxPagesPerSlice ||
          page.requests.length === 0 ||
          !page.next_cursor ||
          seenCursors.has(page.next_cursor)
        ) {
          capped = true;
          break;
        }

        seenCursors.add(page.next_cursor);
        cursor = page.next_cursor;
      }

      return { rows, capped, anyPageOk };
    }),
  );

  const anySliceSucceeded = sliceResults.some((res) => res.anyPageOk);
  if (!anySliceSucceeded && !params.initialUnfilteredFirstPage) {
    return null;
  }

  const allRows: SalaryAdvanceRequestSummary[] = [];
  const seenRequestIds = new Set<string>();

  if (params.initialUnfilteredFirstPage) {
    for (const row of params.initialUnfilteredFirstPage.requests) {
      if (!seenRequestIds.has(row.request_id)) {
        seenRequestIds.add(row.request_id);
        allRows.push(row);
      }
    }
  }

  for (const sliceResult of sliceResults) {
    for (const row of sliceResult.rows) {
      if (!seenRequestIds.has(row.request_id)) {
        seenRequestIds.add(row.request_id);
        allRows.push(row);
      }
    }
  }

  const capped =
    !anySliceSucceeded ||
    sliceResults.some((res) => res.capped || !res.anyPageOk);

  return {
    count: countActionableRequestsForTab(allRows, tabId),
    capped,
  };
}

// -----------------------------------------------------------------------------
// 1. GET /api/salary-advance/context
// -----------------------------------------------------------------------------
export async function handleGetSalaryAdvanceContext(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const result = await dependencies.repository.getActorContext({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
  });
  if (!result.ok) return salAdvError(result.code);

  const badgeCounts: Partial<Record<SalaryAdvanceWorkspaceTabId, number>> = {};
  const badgeCountsCapped: Partial<
    Record<SalaryAdvanceWorkspaceTabId, boolean>
  > = {};

  const [pmBadge, accountantBadge, supervisoryBadge] = await Promise.all([
    result.data.is_project_manager && result.data.managed_projects.length > 0
      ? computeServerQueueBadgeCount({
          repository: dependencies.repository,
          auth_subject: actor.auth_subject,
          app_user_id: actor.app_user_id,
          queue: "PM",
        })
      : Promise.resolve(null),
    (result.data.is_project_accountant ||
      result.data.is_disbursing_accountant) &&
    result.data.accountant_projects.length > 0
      ? computeServerQueueBadgeCount({
          repository: dependencies.repository,
          auth_subject: actor.auth_subject,
          app_user_id: actor.app_user_id,
          queue: "ACCOUNTANT",
          isDisbursingOnly: Boolean(
            result.data.is_disbursing_accountant &&
              !result.data.is_project_accountant,
          ),
        })
      : Promise.resolve(null),
    result.data.is_supervisory_viewer
      ? computeServerQueueBadgeCount({
          repository: dependencies.repository,
          auth_subject: actor.auth_subject,
          app_user_id: actor.app_user_id,
          queue: "SUPERVISORY",
        })
      : Promise.resolve(null),
  ]);

  if (pmBadge !== null) {
    badgeCounts.pm = pmBadge.count;
    if (pmBadge.capped) {
      badgeCountsCapped.pm = true;
    }
  }
  if (accountantBadge !== null) {
    badgeCounts.accountant = accountantBadge.count;
    if (accountantBadge.capped) {
      badgeCountsCapped.accountant = true;
    }
  }
  if (supervisoryBadge !== null) {
    badgeCounts.supervisory = supervisoryBadge.count;
    if (supervisoryBadge.capped) {
      badgeCountsCapped.supervisory = true;
    }
  }

  const hasBadgeCounts = Object.keys(badgeCounts).length > 0;
  const hasCappedFlags = Object.keys(badgeCountsCapped).length > 0;

  return salAdvOk(
    {
      ...result.data,
      ...(hasBadgeCounts ? { badge_counts: badgeCounts } : {}),
      ...(hasCappedFlags ? { badge_counts_capped: badgeCountsCapped } : {}),
    },
    200,
  );
}

function isOffProjectWorkerOption(worker: SalaryAdvanceWorkerOption): boolean {
  if (worker.provider_type === "vendor") {
    return true;
  }
  if (
    Array.isArray(worker.ineligible_reasons) &&
    (worker.ineligible_reasons.includes("WORKER_STATUS_OFF") ||
      worker.ineligible_reasons.includes("WORKER_VENDOR_RECRUITED"))
  ) {
    return true;
  }
  if (
    worker.employment_status === "OFF" &&
    worker.is_recent_off_eligible !== true
  ) {
    return true;
  }
  return false;
}

// -----------------------------------------------------------------------------
// 2. GET /api/salary-advance/projects/[projectId]/workers
// -----------------------------------------------------------------------------
export async function handleGetSalaryAdvanceProjectWorkers(
  request: Request,
  projectId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url) return salAdvError("SALARY_ADVANCE_QUERY_INVALID");

  const parsedProjectId = parseProjectIdParam(projectId);
  if (!parsedProjectId.ok) return salAdvError(parsedProjectId.code);

  const query = parseListProjectWorkersQuery(url);
  if (!query.ok) return salAdvError(query.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const targetPageSize = query.value.page_size;
  const rpcFetchPageSize = Math.min(100, Math.max(targetPageSize, 100));
  const collected: SalaryAdvanceWorkerOption[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | null = query.value.cursor;
  let lastHasMore = false;
  let lastNextCursor: string | null = null;
  let iterations = 0;

  while (iterations < 40) {
    iterations += 1;
    const result = await dependencies.repository.listProjectWorkers({
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      project_id: parsedProjectId.project_id,
      search: query.value.search,
      cursor,
      page_size: rpcFetchPageSize,
    });
    if (!result.ok) return salAdvError(result.code);

    const visibleInPage = result.data.workers.filter(
      (worker) => !isOffProjectWorkerOption(worker),
    );
    collected.push(...visibleInPage);
    lastHasMore = result.data.has_more;
    lastNextCursor = result.data.next_cursor;

    if (
      collected.length >= targetPageSize ||
      !lastHasMore ||
      !lastNextCursor ||
      result.data.workers.length === 0 ||
      seenCursors.has(lastNextCursor)
    ) {
      break;
    }

    seenCursors.add(lastNextCursor);
    cursor = lastNextCursor;
  }

  if (collected.length > targetPageSize) {
    const trimmed = collected.slice(0, targetPageSize);
    const lastIncluded = trimmed[trimmed.length - 1];
    return salAdvOk(
      {
        project_id: parsedProjectId.project_id,
        workers: trimmed,
        has_more: true,
        next_cursor: `${lastIncluded.employee_code}|${lastIncluded.worker_entry_id}`,
      },
      200,
    );
  }

  return salAdvOk(
    {
      project_id: parsedProjectId.project_id,
      workers: collected,
      has_more: lastHasMore,
      next_cursor: lastHasMore ? lastNextCursor : null,
    },
    200,
  );
}

// -----------------------------------------------------------------------------
// 3. GET /api/salary-advance/requests
// -----------------------------------------------------------------------------
export async function handleGetSalaryAdvanceRequests(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url) return salAdvError("SALARY_ADVANCE_QUERY_INVALID");

  const query = parseListSalaryAdvanceRequestsQuery(url);
  if (!query.ok) return salAdvError(query.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  let responseData: SalaryAdvanceRequestListResponse;
  const hasSecondaryFilters =
    query.value.created_by_user_id !== null ||
    query.value.from_date !== null ||
    query.value.to_date !== null;

  if (!hasSecondaryFilters) {
    const result = await dependencies.repository.listRequests({
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      queue: query.value.queue,
      project_id: query.value.project_id,
      request_state: query.value.request_state,
      evidence_review_state: query.value.evidence_review_state,
      search: query.value.search,
      cursor: query.value.cursor,
      page_size: query.value.page_size,
    });
    if (!result.ok) return salAdvError(result.code);
    responseData = result.data;
  } else {
    const targetCreatorId = query.value.created_by_user_id
      ? query.value.created_by_user_id.toLowerCase()
      : null;
    const fromDate = query.value.from_date;
    const toDate = query.value.to_date;
    const collected: SalaryAdvanceRequestSummary[] = [];
    const seenIds = new Set<string>();
    const seenCursors = new Set<string>();
    const scanPageSize = Math.min(100, Math.max(query.value.page_size * 2, 50));
    let scanCursor = query.value.cursor;
    let hasMoreAfterScan = false;
    let lastScannedCursor: string | null = null;

    for (let pageIdx = 0; pageIdx < 40; pageIdx += 1) {
      const result = await dependencies.repository.listRequests({
        auth_subject: actor.auth_subject,
        app_user_id: actor.app_user_id,
        queue: query.value.queue,
        project_id: query.value.project_id,
        request_state: query.value.request_state,
        evidence_review_state: query.value.evidence_review_state,
        search: query.value.search,
        cursor: scanCursor,
        page_size: scanPageSize,
      });
      if (!result.ok) return salAdvError(result.code);

      let filledWithMoreInPage = false;
      for (const row of result.data.requests) {
        if (seenIds.has(row.request_id)) continue;
        seenIds.add(row.request_id);
        if (
          targetCreatorId !== null &&
          (row.created_by_user_id ?? "").toLowerCase() !== targetCreatorId
        ) {
          continue;
        }
        if (fromDate !== null || toDate !== null) {
          const rowHcmDate = formatIsoUtcToHcmDate(row.created_at);
          if (!rowHcmDate) continue;
          if (fromDate !== null && rowHcmDate < fromDate) continue;
          if (toDate !== null && rowHcmDate > toDate) continue;
        }
        if (collected.length < query.value.page_size) {
          collected.push(row);
        } else {
          filledWithMoreInPage = true;
          break;
        }
      }

      if (filledWithMoreInPage) {
        hasMoreAfterScan = true;
        const lastItem = collected[collected.length - 1];
        lastScannedCursor = lastItem
          ? `${lastItem.last_activity_at}|${lastItem.request_id}`
          : result.data.next_cursor;
        break;
      }

      if (!result.data.has_more || !result.data.next_cursor) {
        hasMoreAfterScan = false;
        lastScannedCursor = null;
        break;
      }

      if (collected.length >= query.value.page_size) {
        hasMoreAfterScan = true;
        const lastItem = collected[collected.length - 1];
        lastScannedCursor = lastItem
          ? `${lastItem.last_activity_at}|${lastItem.request_id}`
          : result.data.next_cursor;
        break;
      }

      if (seenCursors.has(result.data.next_cursor)) {
        hasMoreAfterScan = false;
        lastScannedCursor = null;
        break;
      }
      seenCursors.add(result.data.next_cursor);
      scanCursor = result.data.next_cursor;
      hasMoreAfterScan = true;
      lastScannedCursor = result.data.next_cursor;
    }

    responseData = {
      requests: collected,
      has_more: hasMoreAfterScan,
      next_cursor: hasMoreAfterScan ? lastScannedCursor : null,
    };
  }

  const isUnfilteredFirstPage =
    query.value.project_id === null &&
    query.value.created_by_user_id === null &&
    query.value.request_state === null &&
    query.value.evidence_review_state === null &&
    query.value.from_date === null &&
    query.value.to_date === null &&
    query.value.search === null &&
    query.value.cursor === null;

  const shouldComputeBadge =
    (query.value.queue === "PM" ||
      query.value.queue === "ACCOUNTANT" ||
      query.value.queue === "SUPERVISORY") &&
    (isUnfilteredFirstPage || query.value.include_badge);

  let badgeResult: ServerQueueBadgeCountResult | null = null;
  if (
    shouldComputeBadge &&
    (query.value.queue === "PM" ||
      query.value.queue === "ACCOUNTANT" ||
      query.value.queue === "SUPERVISORY")
  ) {
    badgeResult = await computeServerQueueBadgeCount({
      repository: dependencies.repository,
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      queue: query.value.queue,
      initialUnfilteredFirstPage: isUnfilteredFirstPage ? responseData : null,
    });
  }

  return salAdvOk(
    badgeResult !== null
      ? {
          ...responseData,
          badge_count: badgeResult.count,
          ...(badgeResult.capped ? { badge_count_capped: true } : {}),
        }
      : responseData,
    200,
  );
}

// -----------------------------------------------------------------------------
// 4. POST /api/salary-advance/requests
// -----------------------------------------------------------------------------
export async function handlePostCreateSalaryAdvanceRequest(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (!isSameOriginAuthRequest(request)) {
    return salAdvError("CSRF_ORIGIN_DENIED");
  }

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const boundedBody = await readBoundedJsonBody(
    request,
    MAX_SALARY_ADVANCE_MUTATION_JSON_BYTES,
  );
  if (!boundedBody.ok) return salAdvError(boundedBody.code);

  const parsedBody = parseCreateSalaryAdvanceRequestBody(
    boundedBody.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsedBody.ok) return salAdvError(parsedBody.code);

  const fingerprint = computeCreateRequestFingerprint({
    project_id: parsedBody.value.project_id,
    worker_entry_id: parsedBody.value.worker_entry_id,
    requested_amount_vnd: parsedBody.value.requested_amount_vnd,
    payment_method: parsedBody.value.payment_method,
    initial_content: parsedBody.value.initial_content,
  });

  const created = await dependencies.repository.createRequest({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    project_id: parsedBody.value.project_id,
    worker_entry_id: parsedBody.value.worker_entry_id,
    requested_amount_vnd: parsedBody.value.requested_amount_vnd,
    payment_method: parsedBody.value.payment_method,
    initial_content: parsedBody.value.initial_content,
    idempotency_key: parsedBody.value.idempotency_key,
    request_fingerprint: fingerprint,
  });
  if (!created.ok) return salAdvError(created.code);

  return salAdvOk(created.data, created.data.replayed ? 200 : 201);
}

// -----------------------------------------------------------------------------
// 5. GET /api/salary-advance/requests/[requestId]
// -----------------------------------------------------------------------------
export async function handleGetSalaryAdvanceRequestDetail(
  request: Request,
  requestId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const parsedRequestId = parseUuidParam(
    requestId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedRequestId.ok) return salAdvError(parsedRequestId.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const result = await dependencies.repository.getRequestDetail({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    request_id: parsedRequestId.id,
  });
  if (!result.ok) return salAdvError(result.code);

  return salAdvOk(result.data, 200);
}

// -----------------------------------------------------------------------------
// 1b. GET / POST /api/salary-advance/disbursing-accountants (Admin / BoD)
// -----------------------------------------------------------------------------
export async function handleGetSalaryAdvanceDisbursingAccountants(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  if (!dependencies.repository.listDisbursingAccountants) {
    return salAdvError("SALARY_ADVANCE_UNAVAILABLE");
  }

  const result = await dependencies.repository.listDisbursingAccountants({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
  });
  if (!result.ok) return salAdvError(result.code);

  return salAdvOk(result.data, 200);
}

export async function handlePostSalaryAdvanceDisbursingAccountant(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (!isSameOriginAuthRequest(request)) {
    return salAdvError("CSRF_ORIGIN_DENIED");
  }

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const boundedBody = await readBoundedJsonBody(
    request,
    MAX_SALARY_ADVANCE_MUTATION_JSON_BYTES,
  );
  if (!boundedBody.ok) return salAdvError(boundedBody.code);

  const parsed = parseManageDisbursingAccountantBody(boundedBody.value);
  if (!parsed.ok) return salAdvError(parsed.code);

  if (!dependencies.repository.manageDisbursingAccountant) {
    return salAdvError("SALARY_ADVANCE_UNAVAILABLE");
  }

  const saved = await dependencies.repository.manageDisbursingAccountant({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    action: parsed.value.action,
    target_user_id: parsed.value.target_user_id,
    note: parsed.value.note,
  });
  if (!saved.ok) return salAdvError(saved.code);

  return salAdvOk(saved.data, 200);
}

// -----------------------------------------------------------------------------
// 5b. PATCH /api/salary-advance/requests/[requestId] (Full Admin / BoD edit)
// -----------------------------------------------------------------------------
export async function handlePatchSalaryAdvanceRequest(
  request: Request,
  requestId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (!isSameOriginAuthRequest(request)) {
    return salAdvError("CSRF_ORIGIN_DENIED");
  }

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const parsedRequestId = parseUuidParam(
    requestId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedRequestId.ok) return salAdvError(parsedRequestId.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const boundedBody = await readBoundedJsonBody(
    request,
    MAX_SALARY_ADVANCE_MUTATION_JSON_BYTES,
  );
  if (!boundedBody.ok) return salAdvError(boundedBody.code);

  const parsedBody = parseAdminEditSalaryAdvanceRequestBody(
    boundedBody.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsedBody.ok) return salAdvError(parsedBody.code);

  if (!dependencies.repository.adminEditRequest) {
    return salAdvError("SALARY_ADVANCE_UNAVAILABLE");
  }

  const fingerprint = computeAdminEditRequestFingerprint({
    request_id: parsedRequestId.id,
    expected_version: parsedBody.value.expected_version,
    payment_method: parsedBody.value.payment_method,
    requested_amount_vnd: parsedBody.value.requested_amount_vnd,
    initial_content: parsedBody.value.initial_content,
    edit_reason: parsedBody.value.edit_reason,
    bank_institution_name: parsedBody.value.bank_institution_name,
    bank_account_number: parsedBody.value.bank_account_number,
    bank_account_holder_name: parsedBody.value.bank_account_holder_name,
  });

  const saved = await dependencies.repository.adminEditRequest({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    request_id: parsedRequestId.id,
    expected_version: parsedBody.value.expected_version,
    payment_method: parsedBody.value.payment_method,
    requested_amount_vnd: parsedBody.value.requested_amount_vnd,
    initial_content: parsedBody.value.initial_content,
    edit_reason: parsedBody.value.edit_reason,
    bank_institution_name: parsedBody.value.bank_institution_name,
    bank_account_number: parsedBody.value.bank_account_number,
    bank_account_holder_name: parsedBody.value.bank_account_holder_name,
    idempotency_key: parsedBody.value.idempotency_key,
    request_fingerprint: fingerprint,
  });
  if (!saved.ok) return salAdvError(saved.code);

  return salAdvOk(saved.data, 200);
}

// -----------------------------------------------------------------------------
// 6. POST /api/salary-advance/requests/[requestId]/messages
// -----------------------------------------------------------------------------
export async function handlePostSalaryAdvanceMessage(
  request: Request,
  requestId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (!isSameOriginAuthRequest(request)) {
    return salAdvError("CSRF_ORIGIN_DENIED");
  }

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const parsedRequestId = parseUuidParam(
    requestId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedRequestId.ok) return salAdvError(parsedRequestId.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const boundedBody = await readBoundedJsonBody(
    request,
    MAX_SALARY_ADVANCE_MUTATION_JSON_BYTES,
  );
  if (!boundedBody.ok) return salAdvError(boundedBody.code);

  const parsedBody = parsePostSalaryAdvanceMessageBody(
    boundedBody.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsedBody.ok) return salAdvError(parsedBody.code);

  const fingerprint = computePostMessageFingerprint({
    request_id: parsedRequestId.id,
    expected_version: parsedBody.value.expected_version,
    message_text: parsedBody.value.message_text,
  });

  const saved = await dependencies.repository.postMessage({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    request_id: parsedRequestId.id,
    expected_version: parsedBody.value.expected_version,
    message_text: parsedBody.value.message_text,
    idempotency_key: parsedBody.value.idempotency_key,
    request_fingerprint: fingerprint,
  });
  if (!saved.ok) return salAdvError(saved.code);

  return salAdvOk(saved.data, saved.data.replayed ? 200 : 201);
}

// -----------------------------------------------------------------------------
// 7. POST /api/salary-advance/requests/[requestId]/actions
// -----------------------------------------------------------------------------
export async function handlePostSalaryAdvanceAction(
  request: Request,
  requestId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (!isSameOriginAuthRequest(request)) {
    return salAdvError("CSRF_ORIGIN_DENIED");
  }

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const parsedRequestId = parseUuidParam(
    requestId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedRequestId.ok) return salAdvError(parsedRequestId.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const boundedBody = await readBoundedJsonBody(
    request,
    MAX_SALARY_ADVANCE_MUTATION_JSON_BYTES,
  );
  if (!boundedBody.ok) return salAdvError(boundedBody.code);

  const parsedBody = parseTransitionSalaryAdvanceRequestBody(
    boundedBody.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsedBody.ok) return salAdvError(parsedBody.code);

  const fingerprint = computeTransitionRequestFingerprint({
    request_id: parsedRequestId.id,
    action: parsedBody.value.action,
    expected_version: parsedBody.value.expected_version,
    message_text: parsedBody.value.message_text,
  });

  const transitioned = await dependencies.repository.transitionRequest({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    request_id: parsedRequestId.id,
    action: parsedBody.value.action,
    expected_version: parsedBody.value.expected_version,
    message_text: parsedBody.value.message_text,
    idempotency_key: parsedBody.value.idempotency_key,
    request_fingerprint: fingerprint,
  });
  if (!transitioned.ok) return salAdvError(transitioned.code);

  // Trigger #4a (fail-open): salary advance approved / confirmed disbursed (never promises bill unless present)
  if (!transitioned.data.replayed) {
    if (parsedBody.value.action === "APPROVE") {
      void notifySalaryAdvanceUpdate({
        request_id: parsedRequestId.id,
        kind: "APPROVED",
      }).catch(() => undefined);
    } else if (parsedBody.value.action === "CONFIRM_DISBURSED") {
      void notifySalaryAdvanceUpdate({
        request_id: parsedRequestId.id,
        kind: "DISBURSED",
      }).catch(() => undefined);
    }
  }

  return salAdvOk(transitioned.data, 200);
}

// -----------------------------------------------------------------------------
// 8. POST /api/salary-advance/requests/[requestId]/evidence/reserve
// -----------------------------------------------------------------------------
export async function handlePostReserveSalaryAdvanceEvidence(
  request: Request,
  requestId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (!isSameOriginAuthRequest(request)) {
    return salAdvError("CSRF_ORIGIN_DENIED");
  }

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const parsedRequestId = parseUuidParam(
    requestId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedRequestId.ok) return salAdvError(parsedRequestId.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const boundedBody = await readBoundedJsonBody(
    request,
    MAX_SALARY_ADVANCE_MUTATION_JSON_BYTES,
  );
  if (!boundedBody.ok) return salAdvError(boundedBody.code);

  const parsedBody = parseReserveSalaryAdvanceEvidenceBody(
    boundedBody.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsedBody.ok) return salAdvError(parsedBody.code);

  if (!dependencies.storage || !dependencies.storage.available()) {
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }

  const fingerprint = computeReserveEvidenceFingerprint({
    request_id: parsedRequestId.id,
    expected_version: parsedBody.value.expected_version,
    mime_type: parsedBody.value.mime_type,
    size_bytes: parsedBody.value.size_bytes,
    checksum_sha256: parsedBody.value.checksum_sha256,
    caption_note: parsedBody.value.caption_note,
  });

  const reserved = await dependencies.repository.reserveEvidence({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    request_id: parsedRequestId.id,
    expected_version: parsedBody.value.expected_version,
    mime_type: parsedBody.value.mime_type,
    size_bytes: parsedBody.value.size_bytes,
    checksum_sha256: parsedBody.value.checksum_sha256,
    caption_note: parsedBody.value.caption_note,
    idempotency_key: parsedBody.value.idempotency_key,
    request_fingerprint: fingerprint,
  });
  if (!reserved.ok) return salAdvError(reserved.code);

  // Best-effort cleanup of any superseded staged reservation object only.
  // Committed final objects are never touched.
  if (
    reserved.data.superseded_storage_key &&
    reserved.data.superseded_storage_key !== reserved.data.storage_key
  ) {
    await safeDeleteStagedObject(
      dependencies.storage,
      reserved.data.superseded_storage_key,
    );
  }

  let signedUpload: {
    url: string;
    expires_at: string;
    headers: Record<string, string>;
  };
  try {
    signedUpload = await dependencies.storage.createUploadUrl({
      storage_key: reserved.data.storage_key,
      mime_type: reserved.data.mime_type,
      size_bytes: reserved.data.size_bytes,
    });
  } catch {
    console.error("[salary-advance] evidence upload presign failed");
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }

  const responsePayload: SalaryAdvanceEvidenceReserveResponse = {
    request_id: reserved.data.request_id,
    upload_id: reserved.data.upload_id,
    expected_version: reserved.data.expected_version,
    mime_type: reserved.data.mime_type,
    size_bytes: reserved.data.size_bytes,
    checksum_sha256: reserved.data.checksum_sha256,
    expires_at: reserved.data.expires_at,
    upload: {
      method: "PUT",
      url: signedUpload.url,
      expires_at: signedUpload.expires_at,
      headers: signedUpload.headers,
    },
    replayed: reserved.data.replayed,
  };

  return salAdvOk(responsePayload, reserved.data.replayed ? 200 : 201);
}

// -----------------------------------------------------------------------------
// 9. POST /api/salary-advance/requests/[requestId]/evidence/[uploadId]/finalize
// -----------------------------------------------------------------------------
const STAGED_CONFLICT_CLEANUP_CODES: ReadonlySet<SalaryAdvanceErrorCode> =
  new Set([
    "SALARY_ADVANCE_VERSION_CONFLICT",
    "SALARY_ADVANCE_UPLOAD_SUPERSEDED",
    "SALARY_ADVANCE_UPLOAD_EXPIRED",
    "SALARY_ADVANCE_STATE_CONFLICT",
  ]);

export async function handlePostFinalizeSalaryAdvanceEvidence(
  request: Request,
  requestId: string,
  uploadId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (!isSameOriginAuthRequest(request)) {
    return salAdvError("CSRF_ORIGIN_DENIED");
  }

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const parsedRequestId = parseUuidParam(
    requestId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedRequestId.ok) return salAdvError(parsedRequestId.code);

  const parsedUploadId = parseUuidParam(
    uploadId,
    "SALARY_ADVANCE_UPLOAD_ID_INVALID",
  );
  if (!parsedUploadId.ok) return salAdvError(parsedUploadId.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const boundedBody = await readBoundedJsonBody(
    request,
    MAX_SALARY_ADVANCE_MUTATION_JSON_BYTES,
  );
  if (!boundedBody.ok) return salAdvError(boundedBody.code);

  const parsedBody = parseFinalizeSalaryAdvanceEvidenceBody(
    boundedBody.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsedBody.ok) return salAdvError(parsedBody.code);

  if (!dependencies.storage || !dependencies.storage.available()) {
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }

  const candidateStorageKey = buildSalaryAdvanceEvidenceStorageKey(
    parsedRequestId.id,
    parsedUploadId.id,
  );

  const fingerprint = computeFinalizeEvidenceFingerprint({
    request_id: parsedRequestId.id,
    upload_id: parsedUploadId.id,
    expected_version: parsedBody.value.expected_version,
  });

  const finalizeCtx =
    await dependencies.repository.getEvidenceFinalizeContext({
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      request_id: parsedRequestId.id,
      upload_id: parsedUploadId.id,
      expected_version: parsedBody.value.expected_version,
      idempotency_key: parsedBody.value.idempotency_key,
      request_fingerprint: fingerprint,
    });

  if (!finalizeCtx.ok) {
    // If this upload attempt lost an OCC race, was superseded by a newer reserve,
    // or expired, clean up ONLY this losing attempt's staged object in R2.
    // Committed final objects in `final/` are never touched.
    if (STAGED_CONFLICT_CLEANUP_CODES.has(finalizeCtx.code)) {
      await safeDeleteStagedObject(dependencies.storage, candidateStorageKey);
    }
    return salAdvError(finalizeCtx.code);
  }

  if (finalizeCtx.data.status === "REPLAYED") {
    await safeDeleteStagedObject(dependencies.storage, candidateStorageKey);
    return salAdvOk(finalizeCtx.data.result_payload, 200);
  }

  const readyInfo = finalizeCtx.data;

  let stagedRead: Awaited<
    ReturnType<SalaryAdvanceEvidenceStorage["readStagedBounded"]>
  >;
  try {
    stagedRead = await dependencies.storage.readStagedBounded(
      readyInfo.storage_key,
    );
  } catch {
    console.error("[salary-advance] staged evidence read failed");
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }

  if (stagedRead.kind === "missing") {
    return salAdvError("SALARY_ADVANCE_EVIDENCE_UPLOAD_MISSING");
  }

  if (stagedRead.kind === "too-large") {
    await safeDeleteStagedObject(dependencies.storage, readyInfo.storage_key);
    return salAdvError("SALARY_ADVANCE_EVIDENCE_SIZE_INVALID");
  }

  const inspection = inspectSalaryAdvanceEvidenceContent({
    mime_type: readyInfo.mime_type,
    expected_size_bytes: readyInfo.size_bytes,
    expected_checksum_sha256: readyInfo.checksum_sha256,
    bytes: stagedRead.bytes,
  });

  if (!inspection.ok) {
    console.warn("[salary-advance] evidence inspection rejected", {
      code: inspection.code,
      reason: inspection.reason ?? "unknown",
      mime_type: readyInfo.mime_type,
      size_bytes: readyInfo.size_bytes,
    });
    await safeDeleteStagedObject(dependencies.storage, readyInfo.storage_key);
    return salAdvError(inspection.code);
  }

  try {
    await dependencies.storage.promoteStagedToFinal({
      storage_key: readyInfo.storage_key,
      mime_type: readyInfo.mime_type,
    });
  } catch {
    console.error("[salary-advance] staged evidence promotion failed");
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }

  const finalized = await dependencies.repository.finalizeEvidence({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    request_id: parsedRequestId.id,
    upload_id: parsedUploadId.id,
    expected_version: parsedBody.value.expected_version,
    idempotency_key: parsedBody.value.idempotency_key,
    request_fingerprint: fingerprint,
  });

  // Always clean up this attempt's staged object (whether finalized or rejected
  // due to a concurrent race between pre-check and commit). Never delete final objects.
  await safeDeleteStagedObject(dependencies.storage, readyInfo.storage_key);

  if (!finalized.ok) {
    return salAdvError(finalized.code);
  }

  return salAdvOk(finalized.data, 200);
}

// -----------------------------------------------------------------------------
// 10. POST /api/salary-advance/requests/[requestId]/evidence/review
// -----------------------------------------------------------------------------
export async function handlePostReviewSalaryAdvanceEvidence(
  request: Request,
  requestId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (!isSameOriginAuthRequest(request)) {
    return salAdvError("CSRF_ORIGIN_DENIED");
  }

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const parsedRequestId = parseUuidParam(
    requestId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedRequestId.ok) return salAdvError(parsedRequestId.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const boundedBody = await readBoundedJsonBody(
    request,
    MAX_SALARY_ADVANCE_MUTATION_JSON_BYTES,
  );
  if (!boundedBody.ok) return salAdvError(boundedBody.code);

  const parsedBody = parseReviewSalaryAdvanceEvidenceBody(
    boundedBody.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsedBody.ok) return salAdvError(parsedBody.code);

  const fingerprint = computeReviewEvidenceFingerprint({
    request_id: parsedRequestId.id,
    expected_version: parsedBody.value.expected_version,
    evidence_version: parsedBody.value.evidence_version,
    decision: parsedBody.value.decision,
    expected_worker_portrait_document_id:
      parsedBody.value.expected_worker_portrait_document_id,
    expected_worker_portrait_version:
      parsedBody.value.expected_worker_portrait_version,
    note: parsedBody.value.note,
  });

  const reviewed = await dependencies.repository.reviewEvidence({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    request_id: parsedRequestId.id,
    expected_version: parsedBody.value.expected_version,
    evidence_version: parsedBody.value.evidence_version,
    decision: parsedBody.value.decision,
    expected_worker_portrait_document_id:
      parsedBody.value.expected_worker_portrait_document_id,
    expected_worker_portrait_version:
      parsedBody.value.expected_worker_portrait_version,
    note: parsedBody.value.note,
    idempotency_key: parsedBody.value.idempotency_key,
    request_fingerprint: fingerprint,
  });
  if (!reviewed.ok) return salAdvError(reviewed.code);

  return salAdvOk(reviewed.data, 200);
}

// -----------------------------------------------------------------------------
// 11. GET /api/salary-advance/requests/[requestId]/evidence/[version]/preview
// -----------------------------------------------------------------------------
export async function handleGetPreviewSalaryAdvanceEvidence(
  request: Request,
  requestId: string,
  versionParam: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const parsedRequestId = parseUuidParam(
    requestId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedRequestId.ok) return salAdvError(parsedRequestId.code);

  const parsedVersion = parseEvidenceVersionParam(versionParam);
  if (!parsedVersion.ok) return salAdvError(parsedVersion.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  if (!dependencies.storage || !dependencies.storage.available()) {
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }

  const contextResult =
    await dependencies.repository.getEvidencePreviewContext({
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      request_id: parsedRequestId.id,
      evidence_version: parsedVersion.version,
    });
  if (!contextResult.ok) return salAdvError(contextResult.code);

  const previewMeta = contextResult.data;

  try {
    const finalRead = await dependencies.storage.readFinalBounded(
      previewMeta.storage_key,
    );
    if (finalRead.kind !== "found") {
      console.error("[salary-advance] evidence object missing or oversized");
      return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    }

    const inspection = inspectSalaryAdvanceEvidenceContent({
      mime_type: previewMeta.mime_type,
      expected_size_bytes: previewMeta.size_bytes,
      expected_checksum_sha256: previewMeta.checksum_sha256,
      bytes: finalRead.bytes,
    });
    if (!inspection.ok) {
      console.error("[salary-advance] evidence object integrity check failed");
      return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    }

    return inlineBinaryImageResponse(finalRead.bytes, previewMeta.mime_type);
  } catch {
    console.error("[salary-advance] evidence preview failed");
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }
}

// -----------------------------------------------------------------------------
// 12. GET /api/salary-advance/requests/[requestId]/worker-portrait
// -----------------------------------------------------------------------------
export async function handleGetSalaryAdvanceWorkerPortrait(
  request: Request,
  requestId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url) return salAdvError("SALARY_ADVANCE_QUERY_INVALID");

  const parsedRequestId = parseUuidParam(
    requestId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedRequestId.ok) return salAdvError(parsedRequestId.code);

  const query = parseWorkerPortraitQuery(url);
  if (!query.ok) return salAdvError(query.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  if (!dependencies.storage || !dependencies.storage.available()) {
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }

  const portraitCtx = await dependencies.repository.getWorkerPortraitContext({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    request_id: parsedRequestId.id,
    expected_document_id: query.value.expected_document_id,
  });
  if (!portraitCtx.ok) return salAdvError(portraitCtx.code);

  const portraitMeta = portraitCtx.data;

  try {
    const finalRead = await dependencies.storage.readWorkerPortraitFinalBounded(
      portraitMeta.storage_key,
    );
    if (finalRead.kind !== "found") {
      console.error("[salary-advance] worker portrait object missing or oversized");
      return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    }

    const inspection = inspectSalaryAdvanceEvidenceContent({
      mime_type: portraitMeta.mime_type,
      expected_size_bytes: portraitMeta.size_bytes,
      expected_checksum_sha256: portraitMeta.checksum_sha256,
      bytes: finalRead.bytes,
    });
    if (!inspection.ok) {
      console.error("[salary-advance] worker portrait integrity check failed");
      return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    }

    return inlineBinaryImageResponse(finalRead.bytes, portraitMeta.mime_type);
  } catch {
    console.error("[salary-advance] worker portrait preview failed");
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }
}

// -----------------------------------------------------------------------------
// 12b. GET /api/salary-advance/requests/[requestId]/bank-qr
// -----------------------------------------------------------------------------
export async function handleGetSalaryAdvanceWorkerBankQr(
  request: Request,
  requestId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url) return salAdvError("SALARY_ADVANCE_QUERY_INVALID");

  const parsedRequestId = parseUuidParam(
    requestId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedRequestId.ok) return salAdvError(parsedRequestId.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  if (
    !dependencies.storage ||
    !dependencies.storage.available() ||
    typeof dependencies.storage.readWorkerBankQrFinalBounded !== "function"
  ) {
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }

  if (typeof dependencies.repository.getWorkerBankQrContext !== "function") {
    return salAdvError("SALARY_ADVANCE_UNAVAILABLE");
  }

  const qrCtx = await dependencies.repository.getWorkerBankQrContext({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    request_id: parsedRequestId.id,
  });
  if (!qrCtx.ok) return salAdvError(qrCtx.code);

  const qrMeta = qrCtx.data;

  try {
    const finalRead = await dependencies.storage.readWorkerBankQrFinalBounded(
      qrMeta.storage_key,
    );
    if (finalRead.kind !== "found") {
      console.error("[salary-advance] worker bank qr object missing or oversized");
      return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    }

    const inspection = inspectSalaryAdvanceEvidenceContent({
      mime_type: qrMeta.mime_type,
      expected_size_bytes: qrMeta.size_bytes,
      expected_checksum_sha256: qrMeta.checksum_sha256,
      bytes: finalRead.bytes,
    });
    if (!inspection.ok) {
      console.error("[salary-advance] worker bank qr integrity check failed");
      return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    }

    return inlineBinaryImageResponse(finalRead.bytes, qrMeta.mime_type);
  } catch {
    console.error("[salary-advance] worker bank qr preview failed");
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }
}

// -----------------------------------------------------------------------------
// 13. GET /api/salary-advance/requests/export
// -----------------------------------------------------------------------------
export async function handleGetExportSalaryAdvanceRequests(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
  options?: {
    maxExportRows?: number;
    pageSize?: number;
  },
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url) return salAdvError("SALARY_ADVANCE_QUERY_INVALID");

  const query = parseExportSalaryAdvanceRequestsQuery(url);
  if (!query.ok) return salAdvError(query.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const maxExportRows =
    options?.maxExportRows !== undefined &&
    Number.isSafeInteger(options.maxExportRows) &&
    options.maxExportRows >= 1
      ? options.maxExportRows
      : MAX_SALARY_ADVANCE_EXPORT_ROWS;
  const pageSize =
    options?.pageSize !== undefined &&
    Number.isSafeInteger(options.pageSize) &&
    options.pageSize >= 1 &&
    options.pageSize <= 100
      ? options.pageSize
      : SALARY_ADVANCE_EXPORT_PAGE_SIZE;

  const allRows: SalaryAdvanceRequestSummary[] = [];
  const seenRequestIds = new Set<string>();
  const seenCursors = new Set<string>();
  const targetQueue: SalaryAdvanceQueue = query.value.queue ?? "ACCOUNTANT";
  const maxScannedPages = Math.max(200, Math.ceil(maxExportRows / pageSize) * 4);
  let scannedPages = 0;
  let cursor: string | null = null;

  while (true) {
    scannedPages += 1;
    if (scannedPages > maxScannedPages) {
      return salAdvError("SALARY_ADVANCE_EXPORT_LIMIT_EXCEEDED");
    }

    const result = await dependencies.repository.listRequests({
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      queue: targetQueue,
      project_id: query.value.project_id,
      request_state: query.value.request_state,
      evidence_review_state: query.value.evidence_review_state,
      search: query.value.search,
      cursor,
      page_size: pageSize,
    });
    if (!result.ok) return salAdvError(result.code);

    const page = result.data;
    for (const row of page.requests) {
      if (seenRequestIds.has(row.request_id)) continue;
      seenRequestIds.add(row.request_id);

      if (
        query.value.created_by_user_id !== null &&
        (row.created_by_user_id ?? "").toLowerCase() !==
          query.value.created_by_user_id.toLowerCase()
      ) {
        continue;
      }
      if (
        query.value.executed_only &&
        !isSalaryAdvanceExecutedState(row.request_state)
      ) {
        continue;
      }
      if (
        query.value.payment_method !== null &&
        row.payment_method !== query.value.payment_method
      ) {
        continue;
      }
      if (query.value.from_date !== null || query.value.to_date !== null) {
        const rowHcmDate = formatIsoUtcToHcmDate(row.created_at);
        if (!rowHcmDate) continue;
        if (query.value.from_date !== null && rowHcmDate < query.value.from_date) {
          continue;
        }
        if (query.value.to_date !== null && rowHcmDate > query.value.to_date) {
          continue;
        }
      }

      allRows.push(row);
    }

    if (allRows.length > maxExportRows) {
      return salAdvError("SALARY_ADVANCE_EXPORT_LIMIT_EXCEEDED");
    }

    if (!page.has_more) {
      break;
    }

    if (
      page.requests.length === 0 ||
      !page.next_cursor ||
      seenCursors.has(page.next_cursor)
    ) {
      console.error("[salary-advance] export pagination terminated incompletely");
      return salAdvError("SALARY_ADVANCE_EXPORT_INCOMPLETE");
    }

    seenCursors.add(page.next_cursor);
    cursor = page.next_cursor;
  }

  try {
    const branding = dependencies.resolveBranding
      ? await dependencies.resolveBranding().catch(() => null)
      : null;
    const xlsxBytes = await buildSalaryAdvanceExportXlsx(allRows, branding);
    const filename = buildSalaryAdvanceExportFilename();
    return new Response(Buffer.from(xlsxBytes), {
      status: 200,
      headers: {
        "Content-Type": SALARY_ADVANCE_EXPORT_XLSX_CONTENT_TYPE,
        "Content-Length": String(xlsxBytes.byteLength),
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  } catch {
    console.error("[salary-advance] excel export generation failed");
    return salAdvError("SALARY_ADVANCE_UNAVAILABLE");
  }
}

// -----------------------------------------------------------------------------
// 14. GET /api/salary-advance/requests/[requestId]/worker-history
// -----------------------------------------------------------------------------
export async function handleGetSalaryAdvanceWorkerHistory(
  request: Request,
  requestId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url) return salAdvError("SALARY_ADVANCE_QUERY_INVALID");

  const parsedRequestId = parseUuidParam(
    requestId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedRequestId.ok) return salAdvError(parsedRequestId.code);

  const query = parseListWorkerHistoryQuery(url);
  if (!query.ok) return salAdvError(query.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const result = await dependencies.repository.listWorkerHistory({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    request_id: parsedRequestId.id,
    period_mode: query.value.period_mode,
    month: query.value.month,
    from_date: query.value.from_date,
    to_date: query.value.to_date,
    cursor: query.value.cursor,
    page_size: query.value.page_size,
  });
  if (!result.ok) return salAdvError(result.code);

  return salAdvOk(result.data, 200);
}

// -----------------------------------------------------------------------------
// 15. GET /api/salary-advance/projects/[projectId]/workers/[workerEntryId]/worker-history
// -----------------------------------------------------------------------------
export async function handleGetSalaryAdvanceProjectWorkerHistory(
  request: Request,
  projectId: string,
  workerEntryId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url) return salAdvError("SALARY_ADVANCE_QUERY_INVALID");

  const parsedProjectId = parseProjectIdParam(projectId);
  if (!parsedProjectId.ok) return salAdvError(parsedProjectId.code);

  const parsedWorkerEntryId = parseUuidParam(
    workerEntryId,
    "SALARY_ADVANCE_WORKER_INVALID",
  );
  if (!parsedWorkerEntryId.ok) return salAdvError(parsedWorkerEntryId.code);

  const query = parseListWorkerHistoryQuery(url);
  if (!query.ok) return salAdvError(query.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  const result = await dependencies.repository.listProjectWorkerHistory({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    project_id: parsedProjectId.project_id,
    worker_entry_id: parsedWorkerEntryId.id,
    period_mode: query.value.period_mode,
    month: query.value.month,
    from_date: query.value.from_date,
    to_date: query.value.to_date,
    cursor: query.value.cursor,
    page_size: query.value.page_size,
  });
  if (!result.ok) return salAdvError(result.code);

  return salAdvOk(result.data, 200);
}

// -----------------------------------------------------------------------------
// 16. Disbursement Batches (Gom chi & Gom bill)
// -----------------------------------------------------------------------------
async function readAndInspectBatchBillFile(file: File): Promise<
  | {
      ok: true;
      bytes: Uint8Array;
      mime_type: SalaryAdvanceEvidenceMimeType;
      size_bytes: number;
      checksum_sha256: string;
    }
  | { ok: false; code: SalaryAdvanceErrorCode }
> {
  const rawType = (file.type || "").trim().toLowerCase();
  const normalizedMime =
    rawType === "image/jpg" ? "image/jpeg" : rawType;
  if (normalizedMime !== "image/jpeg" && normalizedMime !== "image/png") {
    return { ok: false, code: "SALARY_ADVANCE_EVIDENCE_MIME_INVALID" };
  }
  if (
    !Number.isSafeInteger(file.size) ||
    file.size < 1 ||
    file.size > SALARY_ADVANCE_EVIDENCE_MAX_BYTES
  ) {
    return { ok: false, code: "SALARY_ADVANCE_EVIDENCE_SIZE_INVALID" };
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (
    bytes.byteLength < 1 ||
    bytes.byteLength > SALARY_ADVANCE_EVIDENCE_MAX_BYTES
  ) {
    return { ok: false, code: "SALARY_ADVANCE_EVIDENCE_SIZE_INVALID" };
  }
  const checksumSha256 = createHash("sha256").update(bytes).digest("hex");
  const inspection = inspectSalaryAdvanceEvidenceContent({
    mime_type: normalizedMime,
    expected_size_bytes: bytes.byteLength,
    expected_checksum_sha256: checksumSha256,
    bytes,
  });
  if (!inspection.ok) {
    return { ok: false, code: inspection.code };
  }
  return {
    ok: true,
    bytes,
    mime_type: normalizedMime,
    size_bytes: bytes.byteLength,
    checksum_sha256: checksumSha256,
  };
}

export async function handleGetSalaryAdvanceDisbursementBatches(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url) return salAdvError("SALARY_ADVANCE_QUERY_INVALID");

  const query = parseListDisbursementBatchesQuery(url);
  if (!query.ok) return salAdvError(query.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  if (typeof dependencies.repository.listDisbursementBatches !== "function") {
    return salAdvError("SALARY_ADVANCE_UNAVAILABLE");
  }

  const result = await dependencies.repository.listDisbursementBatches({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    search: query.value.search,
    limit: query.value.limit,
  });
  if (!result.ok) return salAdvError(result.code);

  return salAdvOk(result.data, 200);
}

export async function handlePostCreateSalaryAdvanceDisbursementBatch(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (!isSameOriginAuthRequest(request)) {
    return salAdvError("CSRF_ORIGIN_DENIED");
  }

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  if (typeof dependencies.repository.createDisbursementBatch !== "function") {
    return salAdvError("SALARY_ADVANCE_UNAVAILABLE");
  }

  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  let rawPayload: unknown;
  const billFiles: File[] = [];

  if (contentType.includes("multipart/form-data")) {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return salAdvError("SALARY_ADVANCE_REQUEST_INVALID");
    }
    const rawIdsField = formData.get("request_ids");
    let parsedRequestIds: unknown = null;
    if (typeof rawIdsField === "string") {
      try {
        parsedRequestIds = JSON.parse(rawIdsField);
      } catch {
        return salAdvError("SALARY_ADVANCE_REQUEST_INVALID");
      }
    }
    const rawRecipient = formData.get("recipient_display_name");
    const rawNote = formData.get("note");
    const rawIdem = formData.get("idempotency_key");
    for (const entry of [
      ...formData.getAll("bills"),
      ...formData.getAll("bill"),
    ]) {
      if (entry instanceof File && entry.size > 0) {
        billFiles.push(entry);
      }
    }
    if (billFiles.length > 10) {
      return salAdvError("SALARY_ADVANCE_STATE_CONFLICT");
    }

    rawPayload = {
      request_ids: parsedRequestIds,
      ...(typeof rawRecipient === "string" && rawRecipient.trim() !== ""
        ? { recipient_display_name: rawRecipient }
        : {}),
      ...(typeof rawNote === "string" && rawNote.trim() !== ""
        ? { note: rawNote }
        : {}),
      ...(typeof rawIdem === "string" && rawIdem.trim() !== ""
        ? { idempotency_key: rawIdem }
        : {}),
    };
  } else {
    const boundedBody = await readBoundedJsonBody(
      request,
      MAX_SALARY_ADVANCE_MUTATION_JSON_BYTES * 2,
    );
    if (!boundedBody.ok) return salAdvError(boundedBody.code);
    rawPayload = boundedBody.value;
  }

  const parsed = parseCreateDisbursementBatchBody(
    rawPayload,
    request.headers.get("idempotency-key"),
  );
  if (!parsed.ok) return salAdvError(parsed.code);

  let batchId: string | null = null;
  let billStorageKey: string | null = null;
  let billMimeType: SalaryAdvanceEvidenceMimeType | null = null;
  let billSizeBytes: number | null = null;
  let billChecksumSha256: string | null = null;
  const extraUploadedBills: Array<{
    storage_key: string;
    mime_type: SalaryAdvanceEvidenceMimeType;
    size_bytes: number;
    checksum_sha256: string;
  }> = [];

  if (billFiles.length > 0) {
    if (
      !dependencies.storage ||
      !dependencies.storage.available() ||
      typeof dependencies.storage.putBatchBillFinal !== "function"
    ) {
      return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    }

    // Fail-closed access pre-check before touching private R2 storage
    const access = await dependencies.repository.getActorAccess({
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
    });
    if (!access.ok) return salAdvError(access.code);
    if (
      !access.data.is_disbursing_accountant &&
      !access.data.is_project_accountant
    ) {
      return salAdvError("SALARY_ADVANCE_ACCESS_DENIED");
    }

    // Inspect ALL selected bill images before writing any object to R2
    const inspectedBills: Array<{
      bytes: Uint8Array;
      mime_type: SalaryAdvanceEvidenceMimeType;
      size_bytes: number;
      checksum_sha256: string;
    }> = [];
    for (const candidateFile of billFiles) {
      const inspected = await readAndInspectBatchBillFile(candidateFile);
      if (!inspected.ok) return salAdvError(inspected.code);
      inspectedBills.push(inspected);
    }

    batchId = randomUUID();
    for (let idx = 0; idx < inspectedBills.length; idx += 1) {
      const inspected = inspectedBills[idx]!;
      const uploadId = randomUUID();
      const storageKey = buildSalaryAdvanceBatchBillStorageKey(batchId, uploadId);
      try {
        await dependencies.storage.putBatchBillFinal({
          storage_key: storageKey,
          mime_type: inspected.mime_type,
          bytes: inspected.bytes,
        });
      } catch {
        console.error("[salary-advance] batch bill upload to R2 failed");
        return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
      }
      if (idx === 0) {
        billStorageKey = storageKey;
        billMimeType = inspected.mime_type;
        billSizeBytes = inspected.size_bytes;
        billChecksumSha256 = inspected.checksum_sha256;
      } else {
        extraUploadedBills.push({
          storage_key: storageKey,
          mime_type: inspected.mime_type,
          size_bytes: inspected.size_bytes,
          checksum_sha256: inspected.checksum_sha256,
        });
      }
    }
  }

  const fingerprint = computeCreateDisbursementBatchFingerprint({
    request_ids: parsed.value.request_ids,
    recipient_display_name: parsed.value.recipient_display_name,
    note: parsed.value.note,
    bill_checksum_sha256: billChecksumSha256,
  });

  const created = await dependencies.repository.createDisbursementBatch({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    batch_id: batchId,
    request_ids: parsed.value.request_ids,
    recipient_display_name: parsed.value.recipient_display_name,
    note: parsed.value.note,
    bill_storage_key: billStorageKey,
    bill_mime_type: billMimeType,
    bill_size_bytes: billSizeBytes,
    bill_checksum_sha256: billChecksumSha256,
    idempotency_key: parsed.value.idempotency_key,
    request_fingerprint: fingerprint,
  });
  if (!created.ok) return salAdvError(created.code);

  let finalBatch = created.data.batch;
  if (
    !created.data.replayed &&
    extraUploadedBills.length > 0 &&
    typeof dependencies.repository.attachDisbursementBatchBill === "function"
  ) {
    for (const extra of extraUploadedBills) {
      const attached = await dependencies.repository.attachDisbursementBatchBill({
        auth_subject: actor.auth_subject,
        app_user_id: actor.app_user_id,
        batch_id: finalBatch.batch_id,
        bill_storage_key: extra.storage_key,
        bill_mime_type: extra.mime_type,
        bill_size_bytes: extra.size_bytes,
        bill_checksum_sha256: extra.checksum_sha256,
      });
      if (!attached.ok) return salAdvError(attached.code);
      finalBatch = attached.data.batch;
    }
  }

  // Trigger #4b (fail-open): disbursement batch created -> notify each worker (has_bill strictly reflects actual upload!)
  if (!created.data.replayed) {
    const hasAttachedBill = Boolean(billStorageKey || extraUploadedBills.length > 0);
    for (const reqId of parsed.value.request_ids) {
      void notifySalaryAdvanceUpdate({
        request_id: reqId,
        kind: "DISBURSED",
        has_bill: hasAttachedBill,
      }).catch(() => undefined);
    }
  }

  return salAdvOk(
    { batch: finalBatch, replayed: created.data.replayed },
    created.data.replayed ? 200 : 201,
  );
}

export async function handleGetSalaryAdvanceDisbursementBatchDetail(
  request: Request,
  batchId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const parsedBatchId = parseUuidParam(
    batchId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedBatchId.ok) return salAdvError(parsedBatchId.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  if (typeof dependencies.repository.getDisbursementBatch !== "function") {
    return salAdvError("SALARY_ADVANCE_UNAVAILABLE");
  }

  const result = await dependencies.repository.getDisbursementBatch({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    batch_id: parsedBatchId.id,
  });
  if (!result.ok) return salAdvError(result.code);

  return salAdvOk(result.data, 200);
}

export async function handlePatchUpdateSalaryAdvanceDisbursementBatch(
  request: Request,
  batchId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (!isSameOriginAuthRequest(request)) {
    return salAdvError("CSRF_ORIGIN_DENIED");
  }

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const parsedBatchId = parseUuidParam(
    batchId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedBatchId.ok) return salAdvError(parsedBatchId.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  if (typeof dependencies.repository.updateDisbursementBatch !== "function") {
    return salAdvError("SALARY_ADVANCE_UNAVAILABLE");
  }

  const boundedBody = await readBoundedJsonBody(
    request,
    MAX_SALARY_ADVANCE_MUTATION_JSON_BYTES * 2,
  );
  if (!boundedBody.ok) return salAdvError(boundedBody.code);

  const parsed = parseUpdateDisbursementBatchBody(boundedBody.value);
  if (!parsed.ok) return salAdvError(parsed.code);

  const updated = await dependencies.repository.updateDisbursementBatch({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    batch_id: parsedBatchId.id,
    request_ids: parsed.value.request_ids,
    recipient_display_name: parsed.value.recipient_display_name,
    note: parsed.value.note,
  });
  if (!updated.ok) return salAdvError(updated.code);

  return salAdvOk(updated.data, 200);
}

export async function handleDeleteSalaryAdvanceDisbursementBatch(
  request: Request,
  batchId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (!isSameOriginAuthRequest(request)) {
    return salAdvError("CSRF_ORIGIN_DENIED");
  }

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const parsedBatchId = parseUuidParam(
    batchId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedBatchId.ok) return salAdvError(parsedBatchId.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  if (typeof dependencies.repository.deleteDisbursementBatch !== "function") {
    return salAdvError("SALARY_ADVANCE_UNAVAILABLE");
  }

  const deleted = await dependencies.repository.deleteDisbursementBatch({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    batch_id: parsedBatchId.id,
  });
  if (!deleted.ok) return salAdvError(deleted.code);

  return salAdvOk(deleted.data, 200);
}

export async function handleGetSalaryAdvanceDisbursementBatchBill(
  request: Request,
  batchId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }
  for (const key of url.searchParams.keys()) {
    if (key !== "v" && key !== "bill_id") {
      return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
    }
  }

  const rawBillIdParam = url.searchParams.get("bill_id");
  let requestedBillId: string | null = null;
  if (rawBillIdParam !== null) {
    const parsedBillId = parseUuidParam(
      rawBillIdParam,
      "SALARY_ADVANCE_QUERY_INVALID",
    );
    if (!parsedBillId.ok) return salAdvError(parsedBillId.code);
    requestedBillId = parsedBillId.id;
  }

  const parsedBatchId = parseUuidParam(
    batchId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedBatchId.ok) return salAdvError(parsedBatchId.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  if (
    !dependencies.storage ||
    !dependencies.storage.available() ||
    typeof dependencies.storage.readBatchBillFinalBounded !== "function"
  ) {
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }

  if (
    typeof dependencies.repository.getDisbursementBatchBillContext !==
    "function"
  ) {
    return salAdvError("SALARY_ADVANCE_UNAVAILABLE");
  }

  const billCtx = await dependencies.repository.getDisbursementBatchBillContext(
    {
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      batch_id: parsedBatchId.id,
    },
  );
  if (!billCtx.ok) return salAdvError(billCtx.code);

  let billMeta: {
    storage_key: string;
    mime_type: SalaryAdvanceEvidenceMimeType;
    size_bytes: number;
    checksum_sha256: string;
  } = billCtx.data;

  if (requestedBillId !== null) {
    const matched = (billCtx.data.bills ?? []).find(
      (b) => b.bill_id.toLowerCase() === requestedBillId.toLowerCase(),
    );
    if (!matched) {
      return salAdvError("SALARY_ADVANCE_EVIDENCE_NOT_FOUND");
    }
    billMeta = matched;
  }

  try {
    const finalRead = await dependencies.storage.readBatchBillFinalBounded(
      billMeta.storage_key,
    );
    if (finalRead.kind !== "found") {
      console.error("[salary-advance] batch bill object missing or oversized");
      return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    }

    const inspection = inspectSalaryAdvanceEvidenceContent({
      mime_type: billMeta.mime_type,
      expected_size_bytes: billMeta.size_bytes,
      expected_checksum_sha256: billMeta.checksum_sha256,
      bytes: finalRead.bytes,
    });
    if (!inspection.ok) {
      console.error("[salary-advance] batch bill integrity check failed");
      return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    }

    return inlineBinaryImageResponse(finalRead.bytes, billMeta.mime_type);
  } catch {
    console.error("[salary-advance] batch bill preview failed");
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }
}

export async function handlePostAttachSalaryAdvanceDisbursementBatchBill(
  request: Request,
  batchId: string,
  enabledFlag: string | undefined,
  dependencies: SalaryAdvanceApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (!isSameOriginAuthRequest(request)) {
    return salAdvError("CSRF_ORIGIN_DENIED");
  }

  if (hasDisallowedAuthorityHeaders(request)) {
    return salAdvError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return salAdvError("SALARY_ADVANCE_QUERY_INVALID");
  }

  const parsedBatchId = parseUuidParam(
    batchId,
    "SALARY_ADVANCE_REQUEST_INVALID",
  );
  if (!parsedBatchId.ok) return salAdvError(parsedBatchId.code);

  const actor = await resolveSalaryAdvanceActor(dependencies);
  if (!actor.ok) return actor.response;

  if (
    !dependencies.storage ||
    !dependencies.storage.available() ||
    typeof dependencies.storage.putBatchBillFinal !== "function"
  ) {
    return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
  }

  if (
    typeof dependencies.repository.attachDisbursementBatchBill !== "function" ||
    typeof dependencies.repository.getDisbursementBatch !== "function"
  ) {
    return salAdvError("SALARY_ADVANCE_UNAVAILABLE");
  }

  // Verify actor can manage this specific batch before writing to R2
  const existing = await dependencies.repository.getDisbursementBatch({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    batch_id: parsedBatchId.id,
  });
  if (!existing.ok) return salAdvError(existing.code);
  if (!existing.data.batch.can_manage) {
    return salAdvError("SALARY_ADVANCE_ACCESS_DENIED");
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return salAdvError("SALARY_ADVANCE_REQUEST_INVALID");
  }

  const rawBills: File[] = [];
  for (const entry of [
    ...formData.getAll("bills"),
    ...formData.getAll("bill"),
  ]) {
    if (entry instanceof File && entry.size >= 1) {
      rawBills.push(entry);
    }
  }
  if (rawBills.length === 0) {
    return salAdvError("SALARY_ADVANCE_EVIDENCE_UPLOAD_MISSING");
  }

  const existingBillCount =
    existing.data.batch.bill_count ??
    (existing.data.batch.bills?.length ??
      (existing.data.batch.has_bill ? 1 : 0));
  if (existingBillCount + rawBills.length > 10) {
    return salAdvError("SALARY_ADVANCE_STATE_CONFLICT");
  }

  // Inspect ALL files before uploading any to R2
  const inspectedBills: Array<{
    bytes: Uint8Array;
    mime_type: SalaryAdvanceEvidenceMimeType;
    size_bytes: number;
    checksum_sha256: string;
  }> = [];
  for (const file of rawBills) {
    const inspected = await readAndInspectBatchBillFile(file);
    if (!inspected.ok) return salAdvError(inspected.code);
    inspectedBills.push(inspected);
  }

  let latestAttachedData: { batch: unknown } | null = null;
  for (const inspected of inspectedBills) {
    const uploadId = randomUUID();
    const billStorageKey = buildSalaryAdvanceBatchBillStorageKey(
      parsedBatchId.id,
      uploadId,
    );

    try {
      await dependencies.storage.putBatchBillFinal({
        storage_key: billStorageKey,
        mime_type: inspected.mime_type,
        bytes: inspected.bytes,
      });
    } catch {
      console.error("[salary-advance] batch bill upload to R2 failed");
      return salAdvError("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    }

    const attached = await dependencies.repository.attachDisbursementBatchBill({
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      batch_id: parsedBatchId.id,
      bill_storage_key: billStorageKey,
      bill_mime_type: inspected.mime_type,
      bill_size_bytes: inspected.size_bytes,
      bill_checksum_sha256: inspected.checksum_sha256,
    });
    if (!attached.ok) return salAdvError(attached.code);
    latestAttachedData = attached.data;
  }

  return salAdvOk(latestAttachedData!, 200);
}
