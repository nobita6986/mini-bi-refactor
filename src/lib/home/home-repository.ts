import "server-only";

import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { failJson, isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import type { OrgMaintenanceState } from "../maintenance/contract.ts";
import { evaluateProxyMaintenance } from "../maintenance/maintenance-guard.ts";
import { getServerMaintenanceState } from "../maintenance/server-maintenance.ts";
import { createApprovalRepository } from "../approvals/repository.ts";
import { createAssetRepository } from "../assets/asset-repository.ts";
import { createServiceSupabaseClient } from "../supabase/server.ts";
import { createVendorFinanceRepository } from "../vendor-finance/vendor-finance-repository.ts";
import type {
  HomeApprovalCountsSummary,
  HomeCardBod0Pii,
  HomeMyAssetsSummary,
  HomeSummaryPayload,
} from "./home-contract.ts";

export const HOME_BOD_CACHE_TTL_MS = 30_000;
const HOME_BOD_CACHE_MAX_KEYS = 64;
const HOME_BOD_CACHE_SYMBOL = Symbol.for("mini-bi.home-bod-cache.v1");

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

export type HomeActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type HomeErrorCode =
  | "UNAUTHENTICATED"
  | "ACTOR_NOT_AVAILABLE"
  | "EXTERNAL_ACCOUNT_FORBIDDEN"
  | "HOME_FORBIDDEN"
  | "DISALLOWED_AUTHORITY_HEADER"
  | "INVALID_QUERY"
  | "HOME_UNAVAILABLE";

export type HomeRepoResult<T = HomeSummaryPayload> =
  | { ok: true; data: T }
  | { ok: false; code: HomeErrorCode };

export type HomeRpcCaller = (
  fn: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string; message?: string; details?: string } | null;
}>;

type BodCacheEntry = {
  value: HomeCardBod0Pii;
  expiresAt: number;
};

function getBodCacheMap(): Map<string, BodCacheEntry> {
  const globalStore = globalThis as Record<PropertyKey, unknown>;
  let store = globalStore[HOME_BOD_CACHE_SYMBOL] as Map<string, BodCacheEntry> | undefined;
  if (!store) {
    store = new Map<string, BodCacheEntry>();
    globalStore[HOME_BOD_CACHE_SYMBOL] = store;
  }
  return store;
}

export function invalidateHomeBodCache(): void {
  getBodCacheMap().clear();
}

export function buildBodPermissionCacheKey(payload: HomeSummaryPayload): string {
  const caps = payload.capabilities;
  const audience = caps?.recruitment_reporting_audience ?? "none";
  const isAdmin = Boolean(caps?.is_full_admin);
  const isBod = Boolean(caps?.is_bod);
  const canCrmBod = Boolean(caps?.can_view_crm_bod_analytics);
  const canCrmManage = Boolean(caps?.can_manage_crm);
  const canAdminCrm = Boolean(caps?.can_admin_crm);
  const canVendorFin = Boolean(caps?.can_view_vendor_finance);
  const canVendorFinAll = Boolean(caps?.can_view_vendor_finance_all);
  return `bod:aud=${audience}:adm=${isAdmin ? 1 : 0}:bod=${isBod ? 1 : 0}:crma=${canCrmBod ? 1 : 0}:crmm=${canCrmManage ? 1 : 0}:crmadm=${canAdminCrm ? 1 : 0}:vfin=${canVendorFin ? 1 : 0}:vfina=${canVendorFinAll ? 1 : 0}`;
}

function writeBodCacheEntry(
  cache: Map<string, BodCacheEntry>,
  key: string,
  value: HomeCardBod0Pii,
  nowMs: number,
): void {
  if (cache.has(key)) {
    cache.delete(key);
  }
  while (cache.size >= HOME_BOD_CACHE_MAX_KEYS) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
  cache.set(key, {
    value,
    expiresAt: nowMs + HOME_BOD_CACHE_TTL_MS,
  });
}

function defaultServiceRpc(): HomeRpcCaller {
  return async (fn, args) => {
    const client = createServiceSupabaseClient();
    const { data, error } = await client.rpc(fn, args);
    return {
      data,
      error: error
        ? { code: error.code, message: error.message, details: error.details }
        : null,
    };
  };
}

export function mapHomeRpcError(error: {
  code?: string | null;
  message?: string | null;
}): HomeErrorCode {
  const sqlstate = (error.code ?? "").trim();
  const message = (error.message ?? "").trim();
  if (
    sqlstate === "42501" ||
    message.includes("Direct entry actor mapping is not active")
  ) {
    return "ACTOR_NOT_AVAILABLE";
  }
  if (sqlstate === "PT403" || message.includes("BI_HOME_FORBIDDEN")) {
    return "HOME_FORBIDDEN";
  }
  return "HOME_UNAVAILABLE";
}

export type HomeRepository = {
  getSummary(
    actor: HomeActorRef,
    options?: { fresh?: boolean },
  ): Promise<HomeRepoResult<HomeSummaryPayload>>;
};

async function fetchApprovalCountsFailOpen(
  actor: HomeActorRef,
): Promise<HomeApprovalCountsSummary | null> {
  try {
    const outcome = await createApprovalRepository().getCounts(actor);
    if (!outcome.ok) return null;
    return {
      action_required_total: outcome.data.action_required_total,
      my_submitted_open: outcome.data.my_submitted_open,
      monitoring_total: outcome.data.monitoring_total,
    };
  } catch {
    return null;
  }
}

async function fetchMyAssetsSummaryFailOpen(
  actor: HomeActorRef,
): Promise<HomeMyAssetsSummary | null> {
  try {
    const outcome = await createAssetRepository().listPersonHoldings({
      ...actor,
      person_id: null,
    });
    if (!outcome.ok || !outcome.data) return null;
    const rawSummary =
      typeof outcome.data.summary === "object" &&
      outcome.data.summary !== null &&
      !Array.isArray(outcome.data.summary)
        ? (outcome.data.summary as Record<string, unknown>)
        : null;
    if (!rawSummary) return null;
    return {
      active_count:
        typeof rawSummary.active_count === "number" && Number.isFinite(rawSummary.active_count)
          ? Math.max(0, Math.trunc(rawSummary.active_count))
          : 0,
      unacknowledged_count:
        typeof rawSummary.unacknowledged_count === "number" &&
        Number.isFinite(rawSummary.unacknowledged_count)
          ? Math.max(0, Math.trunc(rawSummary.unacknowledged_count))
          : 0,
      total_estimated_value_vnd:
        typeof rawSummary.total_estimated_value_vnd === "number" &&
        Number.isFinite(rawSummary.total_estimated_value_vnd)
          ? Math.max(0, Math.trunc(rawSummary.total_estimated_value_vnd))
          : 0,
    };
  } catch {
    return null;
  }
}

async function fetchBodTaxBacklogFailOpen(
  actor: HomeActorRef,
): Promise<NonNullable<HomeCardBod0Pii["vendor_finance_tax_backlog"]> | null> {
  try {
    const outcome = await createVendorFinanceRepository().getBodTaxBacklog(actor);
    if (!outcome.ok || !outcome.data) return null;
    return {
      unpaid_tax_total_minor: outcome.data.unpaid_tax_total_minor,
      unpaid_vat_minor: outcome.data.unpaid_vat_minor,
      unpaid_tncn_minor: outcome.data.unpaid_tncn_minor,
      unpaid_entry_count: outcome.data.unpaid_entry_count,
      partners_with_unpaid_tax_count: outcome.data.partners_with_unpaid_tax_count,
    };
  } catch {
    return null;
  }
}

export function createHomeRepository(options?: {
  rpc?: HomeRpcCaller;
  now?: () => number;
  getApprovalCounts?: (actor: HomeActorRef) => Promise<HomeApprovalCountsSummary | null>;
  getMyAssetsSummary?: (actor: HomeActorRef) => Promise<HomeMyAssetsSummary | null>;
  getBodTaxBacklog?: (
    actor: HomeActorRef,
  ) => Promise<NonNullable<HomeCardBod0Pii["vendor_finance_tax_backlog"]> | null>;
}): HomeRepository {
  const rpc = options?.rpc ?? defaultServiceRpc();
  const now = options?.now ?? Date.now;
  const resolveApprovalCounts =
    options?.getApprovalCounts ??
    (options?.rpc ? null : fetchApprovalCountsFailOpen);
  const resolveMyAssetsSummary =
    options?.getMyAssetsSummary ??
    (options?.rpc ? null : fetchMyAssetsSummaryFailOpen);
  const resolveBodTaxBacklog =
    options?.getBodTaxBacklog ??
    (options?.rpc ? null : fetchBodTaxBacklogFailOpen);

  return {
    async getSummary(actor, callOptions) {
      const approvalPromise = resolveApprovalCounts
        ? resolveApprovalCounts(actor).catch(() => null)
        : Promise.resolve(null);
      const myAssetsPromise = resolveMyAssetsSummary
        ? resolveMyAssetsSummary(actor).catch(() => null)
        : Promise.resolve(null);

      let rpcResult: Awaited<ReturnType<HomeRpcCaller>>;
      try {
        rpcResult = await rpc("bi_home_get_summary_v1", {
          p_auth_subject: actor.auth_subject,
          p_app_user_id: actor.app_user_id,
        });
      } catch {
        return { ok: false, code: "HOME_UNAVAILABLE" };
      }

      if (rpcResult.error) {
        return { ok: false, code: mapHomeRpcError(rpcResult.error) };
      }
      if (!rpcResult.data || typeof rpcResult.data !== "object" || Array.isArray(rpcResult.data)) {
        return { ok: false, code: "HOME_UNAVAILABLE" };
      }

      const rawPayload = rpcResult.data as HomeSummaryPayload;
      const [approvalCounts, myAssetsSummary] = await Promise.all([
        rawPayload.approval_counts !== undefined
          ? Promise.resolve(rawPayload.approval_counts)
          : approvalPromise,
        rawPayload.my_assets_summary !== undefined
          ? Promise.resolve(rawPayload.my_assets_summary)
          : myAssetsPromise,
      ]);
      const payload: HomeSummaryPayload = {
        ...rawPayload,
        ...(approvalCounts !== null && approvalCounts !== undefined
          ? { approval_counts: approvalCounts }
          : {}),
        ...(myAssetsSummary !== null && myAssetsSummary !== undefined
          ? { my_assets_summary: myAssetsSummary }
          : {}),
      };
      const bodStatus = payload.cards_status?.card_bod_0pii;
      const bodAuthorized =
        Boolean(payload.capabilities?.can_view_bod_0pii) ||
        (bodStatus !== undefined && bodStatus !== "disabled");

      if (!bodAuthorized || bodStatus === "disabled") {
        return { ok: true, data: payload };
      }

      const cache = getBodCacheMap();
      const cacheKey = buildBodPermissionCacheKey(payload);
      const currentTime = now();
      const cached = cache.get(cacheKey);
      const fresh = callOptions?.fresh === true;

      if (!fresh && cached && currentTime < cached.expiresAt) {
        return {
          ok: true,
          data: {
            ...payload,
            card_bod_0pii: cached.value,
            cards_status: {
              ...payload.cards_status,
              card_bod_0pii: "ok",
            },
          },
        };
      }

      if (bodStatus === "ok" && payload.card_bod_0pii != null) {
        let enrichedBod = payload.card_bod_0pii;
        if (
          enrichedBod.vendor_finance_tax_backlog === undefined &&
          enrichedBod.vendor_finance_overdue != null &&
          resolveBodTaxBacklog
        ) {
          const taxBacklog = await resolveBodTaxBacklog(actor).catch(() => null);
          if (taxBacklog !== null) {
            enrichedBod = {
              ...enrichedBod,
              vendor_finance_tax_backlog: taxBacklog,
            };
          }
        }
        writeBodCacheEntry(cache, cacheKey, enrichedBod, currentTime);
        if (enrichedBod !== payload.card_bod_0pii) {
          return {
            ok: true,
            data: {
              ...payload,
              card_bod_0pii: enrichedBod,
            },
          };
        }
      }

      return { ok: true, data: payload };
    },
  };
}

export type HomeApiDependencies = {
  resolveSession: () => Promise<DirectEntrySessionResult>;
  repository: HomeRepository;
  getMaintenanceState?: () => Promise<OrgMaintenanceState>;
};

export function homeHttpStatusForError(code: HomeErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "EXTERNAL_ACCOUNT_FORBIDDEN":
    case "HOME_FORBIDDEN":
      return 403;
    case "DISALLOWED_AUTHORITY_HEADER":
    case "INVALID_QUERY":
      return 400;
    case "HOME_UNAVAILABLE":
      return 503;
  }
}

function homeError(code: HomeErrorCode): Response {
  return failJson(code, homeHttpStatusForError(code));
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  for (const headerName of DISALLOWED_AUTHORITY_HEADERS) {
    if (request.headers.get(headerName) !== null) {
      return true;
    }
  }
  return false;
}

function parseFreshQuery(request: Request): { ok: true; fresh: boolean } | { ok: false } {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return { ok: false };
  }
  const rawFresh = url.searchParams.get("fresh");
  if (rawFresh === null || rawFresh === "" || rawFresh === "0" || rawFresh === "false") {
    return { ok: true, fresh: false };
  }
  if (rawFresh === "1" || rawFresh === "true") {
    return { ok: true, fresh: true };
  }
  return { ok: false };
}

export async function handleGetHomeSummary(
  request: Request,
  dependencies: HomeApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return homeError("DISALLOWED_AUTHORITY_HEADER");
  }

  const getMaintenance = dependencies.getMaintenanceState ?? getServerMaintenanceState;
  const maintenance = await getMaintenance();
  const maintenanceBlock = evaluateProxyMaintenance({
    pathname: "/api/home/summary",
    hostRole: "bi",
    maintenance,
  });
  if (maintenanceBlock) {
    return maintenanceBlock;
  }

  const query = parseFreshQuery(request);
  if (!query.ok) {
    return homeError("INVALID_QUERY");
  }

  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return homeError("HOME_UNAVAILABLE");
  }

  if (!session.actor.ok) {
    return homeError(
      session.actor.reason === "UNAUTHENTICATED"
        ? "UNAUTHENTICATED"
        : "ACTOR_NOT_AVAILABLE",
    );
  }

  const actor = session.actor.actor;
  if (!actor) {
    return homeError("ACTOR_NOT_AVAILABLE");
  }

  if (actor.partner_account != null || actor.worker_account != null) {
    return homeError("EXTERNAL_ACCOUNT_FORBIDDEN");
  }

  if (
    actor.enabled !== true ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return homeError("ACTOR_NOT_AVAILABLE");
  }

  const result = await dependencies.repository.getSummary(
    {
      auth_subject: actor.auth_subject.toLowerCase(),
      app_user_id: actor.app_user_id.toLowerCase(),
    },
    { fresh: query.fresh },
  );

  if (!result.ok) {
    return homeError(result.code);
  }

  return noStoreJson({ ok: true, data: result.data }, 200);
}
