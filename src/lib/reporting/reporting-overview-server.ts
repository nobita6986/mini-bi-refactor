import "server-only";

import type { DirectEntryActor } from "../auth/direct-entry-v2.ts";
import { createServiceSupabaseClient } from "../supabase/server.ts";

import { INVALID_FILTER_CODE } from "./p1-filter.ts";
import { REPORTING_QUERY_FAILED_CODE } from "./p1-reporting.ts";
import {
  parseReportingOverviewQuery,
  projectReportingOverviewData,
  REPORTING_OVERVIEW_DENIED_CODE,
  type ReportingOverviewData,
  type ReportingOverviewProvider,
} from "./reporting-overview-contract.ts";

export type ReportingOverviewRpcArgs = {
  p_auth_subject: string;
  p_app_user_id: string;
  p_from_date: string | null;
  p_to_date: string | null;
  p_provider: ReportingOverviewProvider;
};

export type ReportingOverviewRpcResult = {
  data: unknown;
  error: { code?: string; message?: string } | null;
};

export type ReportingOverviewFetchResult =
  | { ok: true; data: ReportingOverviewData }
  | { ok: false; code: string; status: 400 | 403 | 503 };

export type ReportingOverviewGuardResult =
  | { ok: true; actor: DirectEntryActor }
  | { ok: false; response: Response };

export type ReportingOverviewOptions = {
  callOverviewRpc?: (args: ReportingOverviewRpcArgs) => PromiseLike<ReportingOverviewRpcResult>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
} as const;

function logSafeRpcError(error: unknown): void {
  const safeCode =
    error && typeof error === "object" && "code" in error && typeof (error as { code?: unknown }).code === "string"
      ? String((error as { code: string }).code)
      : "unknown";
  console.error("[reporting-overview] RPC failed. code=" + safeCode);
}

export function reportingOverviewJson(data: ReportingOverviewData): Response {
  return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: JSON_HEADERS });
}

export function reportingOverviewError(code: string, status: 400 | 403 | 503): Response {
  return new Response(JSON.stringify({ ok: false, code }), { status, headers: JSON_HEADERS });
}

export async function fetchReportingOverview(
  params: URLSearchParams | Record<string, string | string[] | undefined>,
  actor: DirectEntryActor,
  options?: ReportingOverviewOptions,
): Promise<ReportingOverviewFetchResult> {
  if (actor.partner_account !== undefined || actor.worker_account !== undefined) {
    return { ok: false, code: "ACTOR_NOT_AVAILABLE", status: 403 };
  }
  if (!UUID_RE.test(actor.auth_subject) || !UUID_RE.test(actor.app_user_id)) {
    return { ok: false, code: "ACTOR_NOT_AVAILABLE", status: 403 };
  }

  const parsed = parseReportingOverviewQuery(params);
  if (!parsed.ok) {
    return { ok: false, code: INVALID_FILTER_CODE, status: 400 };
  }

  const callRpc =
    options?.callOverviewRpc ??
    ((args: ReportingOverviewRpcArgs) =>
      createServiceSupabaseClient().rpc("direct_entry_reporting_overview", args));

  try {
    const rpcRes = await callRpc({
      p_auth_subject: actor.auth_subject,
      p_app_user_id: actor.app_user_id,
      p_from_date: parsed.value.from_date,
      p_to_date: parsed.value.to_date,
      p_provider: parsed.value.provider,
    });

    if (rpcRes.error) {
      if (rpcRes.error.code === "42501") {
        return { ok: false, code: REPORTING_OVERVIEW_DENIED_CODE, status: 403 };
      }
      if (rpcRes.error.code === "22023") {
        return { ok: false, code: INVALID_FILTER_CODE, status: 400 };
      }
      logSafeRpcError(rpcRes.error);
      return { ok: false, code: REPORTING_QUERY_FAILED_CODE, status: 503 };
    }

    const data = projectReportingOverviewData(rpcRes.data);
    if (data === null) {
      logSafeRpcError({ code: "MALFORMED_PAYLOAD" });
      return { ok: false, code: REPORTING_QUERY_FAILED_CODE, status: 503 };
    }

    return { ok: true, data };
  } catch (error) {
    logSafeRpcError(error);
    return { ok: false, code: REPORTING_QUERY_FAILED_CODE, status: 503 };
  }
}

export async function handleReportingOverviewGet(
  request: Request,
  deps: {
    guardSession: () => Promise<ReportingOverviewGuardResult>;
    callOverviewRpc?: ReportingOverviewOptions["callOverviewRpc"];
  },
): Promise<Response> {
  const guard = await deps.guardSession();
  if (!guard.ok) return guard.response;
  if (guard.actor.partner_account !== undefined || guard.actor.worker_account !== undefined) {
    return reportingOverviewError("ACTOR_NOT_AVAILABLE", 403);
  }

  const result = await fetchReportingOverview(new URL(request.url).searchParams, guard.actor, {
    callOverviewRpc: deps.callOverviewRpc,
  });
  return result.ok
    ? reportingOverviewJson(result.data)
    : reportingOverviewError(result.code, result.status);
}
