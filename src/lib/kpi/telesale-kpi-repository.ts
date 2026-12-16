import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import type {
  CompletePostHireTaskInput,
  CreatePolicyVersionInput,
  GetDailyDetailQuery,
  GetInterviewConfirmationQuery,
  GetQuarterlyAnnualQuery,
  ListMonthlyQuery,
  ListPostHireTasksQuery,
  RecomputePeriodInput,
  RecordAdjustmentInput,
  SubmitInterviewConfirmationInput,
  TelesaleKpiErrorCode,
  TransitionMonthStatusInput,
  UpsertCompensationProfileInput,
} from "./telesale-kpi-contract.ts";

export type TelesaleKpiActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type TelesaleKpiRepoResult<T = Record<string, unknown>> =
  | { ok: true; data: T }
  | { ok: false; code: TelesaleKpiErrorCode };

export type TelesaleKpiRpcCaller = (
  fn: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string; message?: string; details?: string } | null;
}>;

const KNOWN_SQL_ERROR_TOKENS: ReadonlyArray<readonly [string, TelesaleKpiErrorCode]> = [
  ["KPI_POLICY_FORBIDDEN", "KPI_POLICY_FORBIDDEN"],
  ["KPI_FORBIDDEN", "KPI_FORBIDDEN"],
  ["KPI_TARGET_USER_NOT_FOUND", "KPI_TARGET_USER_NOT_FOUND"],
  ["KPI_SNAPSHOT_NOT_FOUND", "KPI_SNAPSHOT_NOT_FOUND"],
  ["POST_HIRE_TASK_NOT_FOUND", "POST_HIRE_TASK_NOT_FOUND"],
  ["POST_HIRE_TASK_NOT_PENDING", "POST_HIRE_TASK_NOT_PENDING"],
  ["KPI_PERIOD_LOCKED", "KPI_PERIOD_LOCKED"],
  ["KPI_SNAPSHOT_ALREADY_APPROVED", "KPI_SNAPSHOT_ALREADY_APPROVED"],
  ["KPI_MUST_LOCK_BEFORE_APPROVE", "KPI_MUST_LOCK_BEFORE_APPROVE"],
  ["VERSION_CONFLICT", "VERSION_CONFLICT"],
  ["KPI_VALIDATION_ERROR", "VALIDATION_ERROR"],
];

function mapSqlError(error: { code?: string; message?: string; details?: string }): TelesaleKpiErrorCode {
  const combined = `${error.message ?? ""} ${error.details ?? ""}`;
  for (const [token, mapped] of KNOWN_SQL_ERROR_TOKENS) {
    if (combined.includes(token)) {
      return mapped;
    }
  }
  if (error.code === "42501") return "KPI_FORBIDDEN";
  if (error.code === "PT400" || error.code === "22023" || error.code === "23514") return "VALIDATION_ERROR";
  if (error.code === "PT404") return "KPI_SNAPSHOT_NOT_FOUND";
  if (error.code === "PT409") return "VERSION_CONFLICT";
  return "KPI_UNAVAILABLE";
}

export type TelesaleKpiRepository = {
  resolveActorAccess(actor: TelesaleKpiActorRef): Promise<TelesaleKpiRepoResult>;
  getPolicy(actor: TelesaleKpiActorRef): Promise<TelesaleKpiRepoResult>;
  createPolicyVersion(
    actor: TelesaleKpiActorRef,
    input: CreatePolicyVersionInput,
  ): Promise<TelesaleKpiRepoResult>;
  upsertCompensationProfile(
    actor: TelesaleKpiActorRef,
    input: UpsertCompensationProfileInput,
  ): Promise<TelesaleKpiRepoResult>;
  listPostHireTasks(
    actor: TelesaleKpiActorRef,
    query: ListPostHireTasksQuery,
  ): Promise<TelesaleKpiRepoResult>;
  completePostHireTask(
    actor: TelesaleKpiActorRef,
    taskId: string,
    input: CompletePostHireTaskInput,
  ): Promise<TelesaleKpiRepoResult>;
  getInterviewConfirmation(
    actor: TelesaleKpiActorRef,
    query: GetInterviewConfirmationQuery,
  ): Promise<TelesaleKpiRepoResult>;
  submitInterviewConfirmation(
    actor: TelesaleKpiActorRef,
    input: SubmitInterviewConfirmationInput,
  ): Promise<TelesaleKpiRepoResult>;
  recomputePeriod(
    actor: TelesaleKpiActorRef,
    input: RecomputePeriodInput,
  ): Promise<TelesaleKpiRepoResult>;
  recomputeCronInternal(businessDate?: string): Promise<TelesaleKpiRepoResult>;
  getMonthlyDashboard(
    actor: TelesaleKpiActorRef,
    query: ListMonthlyQuery,
  ): Promise<TelesaleKpiRepoResult>;
  getDailyDetail(
    actor: TelesaleKpiActorRef,
    query: GetDailyDetailQuery,
  ): Promise<TelesaleKpiRepoResult>;
  recordAdjustment(
    actor: TelesaleKpiActorRef,
    input: RecordAdjustmentInput,
  ): Promise<TelesaleKpiRepoResult>;
  transitionMonthStatus(
    actor: TelesaleKpiActorRef,
    input: TransitionMonthStatusInput,
  ): Promise<TelesaleKpiRepoResult>;
  getQuarterlyAndAnnual(
    actor: TelesaleKpiActorRef,
    query: GetQuarterlyAnnualQuery,
  ): Promise<TelesaleKpiRepoResult>;
};

export function createTelesaleKpiRepository(
  customRpc?: TelesaleKpiRpcCaller,
): TelesaleKpiRepository {
  const invokeRpc: TelesaleKpiRpcCaller =
    customRpc ??
    (async (fn, args) => {
      const client = createServiceSupabaseClient();
      const { data, error } = await client.rpc(fn, args);
      return { data, error };
    });

  async function call(
    fn: string,
    args: Record<string, unknown>,
  ): Promise<TelesaleKpiRepoResult> {
    try {
      const { data, error } = await invokeRpc(fn, args);
      if (error) {
        return { ok: false, code: mapSqlError(error) };
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        return { ok: false, code: "KPI_UNAVAILABLE" };
      }
      return { ok: true, data: data as Record<string, unknown> };
    } catch {
      return { ok: false, code: "KPI_UNAVAILABLE" };
    }
  }

  return {
    resolveActorAccess(actor) {
      return call("kpi_telesale_resolve_actor_access_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
      });
    },
    getPolicy(actor) {
      return call("kpi_telesale_get_policy_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
      });
    },
    createPolicyVersion(actor, input) {
      return call("kpi_telesale_create_policy_version_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
        p_policy: input.policy,
        p_change_note: input.change_note ?? null,
      });
    },
    upsertCompensationProfile(actor, input) {
      return call("kpi_telesale_upsert_compensation_profile_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
        p_target_app_user_id: input.target_app_user_id,
        p_salary_level: input.salary_level,
        p_base_salary_vnd: input.base_salary_vnd,
        p_effective_from: input.effective_from,
        p_allowances: input.allowances ?? {},
        p_note: input.note ?? null,
      });
    },
    listPostHireTasks(actor, query) {
      return call("crm_post_hire_list_tasks_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
        p_assignee_app_user_id: query.assignee_app_user_id ?? null,
        p_status: query.status,
        p_due_from: query.due_from ?? null,
        p_due_to: query.due_to ?? null,
        p_limit: query.limit,
      });
    },
    completePostHireTask(actor, taskId, input) {
      return call("crm_post_hire_complete_task_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
        p_task_id: taskId,
        p_worker_health: input.worker_health,
        p_review_rating: input.review_rating ?? null,
        p_checkin_note: input.checkin_note ?? null,
        p_expected_version: input.expected_version ?? null,
      });
    },
    getInterviewConfirmation(actor, query) {
      return call("crm_daily_interview_get_confirmation_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
        p_business_date: query.business_date ?? null,
        p_target_app_user_id: query.target_app_user_id ?? null,
      });
    },
    submitInterviewConfirmation(actor, input) {
      return call("crm_daily_interview_submit_confirmation_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
        p_business_date: input.business_date ?? null,
        p_confirmed_appointment_ids: input.confirmed_appointment_ids,
        p_note: input.note ?? null,
      });
    },
    recomputePeriod(actor, input) {
      return call("kpi_telesale_recompute_period_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
        p_period_month: input.period_month ?? null,
        p_as_of_date: input.as_of_date ?? null,
        p_target_app_user_id: input.target_app_user_id ?? null,
      });
    },
    recomputeCronInternal(businessDate) {
      return call("kpi_telesale_recompute_cron_internal_v1", {
        p_business_date: businessDate ?? null,
      });
    },
    getMonthlyDashboard(actor, query) {
      return call("kpi_telesale_get_monthly_dashboard_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
        p_period_month: query.period_month ?? null,
        p_target_app_user_id: query.target_app_user_id ?? null,
      });
    },
    getDailyDetail(actor, query) {
      return call("kpi_telesale_get_daily_detail_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
        p_business_date: query.business_date,
        p_target_app_user_id: query.target_app_user_id ?? null,
      });
    },
    recordAdjustment(actor, input) {
      return call("kpi_telesale_record_adjustment_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
        p_target_app_user_id: input.target_app_user_id,
        p_period_month: input.period_month,
        p_business_date: input.business_date,
        p_adjustment_kind: input.adjustment_kind,
        p_points_delta: input.points_delta,
        p_violation_clause: input.violation_clause,
        p_reason: input.reason,
        p_reference_code: input.reference_code,
      });
    },
    transitionMonthStatus(actor, input) {
      return call("kpi_telesale_transition_month_status_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
        p_target_app_user_id: input.target_app_user_id,
        p_period_month: input.period_month,
        p_next_status: input.next_status,
        p_approval_request_id: input.approval_request_id,
      });
    },
    getQuarterlyAndAnnual(actor, query) {
      return call("kpi_telesale_get_quarterly_and_annual_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
        p_year: query.year ?? null,
        p_quarter: query.quarter ?? null,
        p_target_app_user_id: query.target_app_user_id ?? null,
      });
    },
  };
}
