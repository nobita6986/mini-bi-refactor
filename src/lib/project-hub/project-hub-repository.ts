import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import {
  projectProjectHubCreateResult,
  projectProjectHubDetail,
  projectProjectHubFilterCatalogs,
  projectProjectHubListResult,
  projectProjectHubLocationResult,
  projectProjectHubPayrollScheduleResult,
  projectProjectHubTeamScopeGrantResult,
  projectProjectHubTimelineResult,
  projectProjectHubUpdateProfileResult,
  type CreateProjectHubBody,
  type GrantTeamScopeBody,
  type ProjectHubCreateResult,
  type ProjectHubDetail,
  type ProjectHubErrorCode,
  type ProjectHubFilterCatalogs,
  type ProjectHubListQuery,
  type ProjectHubListResult,
  type ProjectHubLocationMutationResult,
  type ProjectHubPayrollScheduleMutationResult,
  type ProjectHubProfileMutationResult,
  type ProjectHubTeamScopeGrantResult,
  type ProjectHubTimelineQuery,
  type ProjectHubTimelineResult,
  type UpdateProjectLocationBody,
  type UpdateProjectPayrollScheduleBody,
  type UpdateProjectProfileBody,
} from "./project-hub-contract.ts";

export type ProjectHubActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type ProjectHubRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string | null; message?: string | null; details?: string | null } | null;
}>;

export type ProjectHubOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: ProjectHubErrorCode };

export type ProjectHubRepository = {
  getFilterCatalogs(actor: ProjectHubActorRef): Promise<ProjectHubOutcome<ProjectHubFilterCatalogs>>;
  listProjects(
    input: ProjectHubActorRef & ProjectHubListQuery,
  ): Promise<ProjectHubOutcome<ProjectHubListResult>>;
  getProjectDetail(
    input: ProjectHubActorRef & { project_id: string },
  ): Promise<ProjectHubOutcome<ProjectHubDetail>>;
  createProject(
    input: ProjectHubActorRef & CreateProjectHubBody,
  ): Promise<ProjectHubOutcome<ProjectHubCreateResult>>;
  updateProfile(
    input: ProjectHubActorRef & { project_id: string } & UpdateProjectProfileBody,
  ): Promise<ProjectHubOutcome<ProjectHubProfileMutationResult>>;
  updateLocation(
    input: ProjectHubActorRef & { project_id: string } & UpdateProjectLocationBody,
  ): Promise<ProjectHubOutcome<ProjectHubLocationMutationResult>>;
  updatePayrollSchedule(
    input: ProjectHubActorRef & { project_id: string } & UpdateProjectPayrollScheduleBody,
  ): Promise<ProjectHubOutcome<ProjectHubPayrollScheduleMutationResult>>;
  grantTeamScope(
    input: ProjectHubActorRef & { project_id: string } & GrantTeamScopeBody,
  ): Promise<ProjectHubOutcome<ProjectHubTeamScopeGrantResult>>;
  listTimeline(
    input: ProjectHubActorRef & { project_id: string } & ProjectHubTimelineQuery,
  ): Promise<ProjectHubOutcome<ProjectHubTimelineResult>>;
};

const MESSAGE_TOKENS: ReadonlyArray<readonly [string, ProjectHubErrorCode]> = [
  ["PROJECT_HUB_FORBIDDEN", "PROJECT_HUB_FORBIDDEN"],
  ["PROJECT_GPS_DENIED", "PROJECT_GPS_DENIED"],
  ["PROJECT_TEAM_SCOPE_DENIED", "PROJECT_TEAM_SCOPE_DENIED"],
  ["PROJECT_PAYROLL_SCHEDULE_DENIED", "PROJECT_PAYROLL_SCHEDULE_DENIED"],
  ["PROJECT_ADMIN_DENIED", "PROJECT_ADMIN_DENIED"],
  ["Direct entry actor mapping", "ACTOR_NOT_AVAILABLE"],
  ["PROVINCE_NOT_FOUND", "PROVINCE_NOT_FOUND"],
  ["INDUSTRIAL_PARK_NOT_FOUND", "INDUSTRIAL_PARK_NOT_FOUND"],
  ["TEAM_NOT_FOUND", "TEAM_NOT_FOUND"],
  ["PROJECT_NOT_FOUND", "PROJECT_NOT_FOUND"],
  ["PROJECT_ALREADY_EXISTS", "PROJECT_ALREADY_EXISTS"],
  ["VERSION_CONFLICT", "VERSION_CONFLICT"],
  ["PROJECT_TEAM_MAPPING_CONFLICT", "PROJECT_TEAM_MAPPING_CONFLICT"],
  ["IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT"],
  ["idempotency key reused with different input", "IDEMPOTENCY_CONFLICT"],
  ["PROJECT_INDUSTRIAL_PARK_PROVINCE_MISMATCH", "PROJECT_INDUSTRIAL_PARK_PROVINCE_MISMATCH"],
  ["PROJECT_TEAM_SCOPE_STATUS_FORBIDDEN", "PROJECT_TEAM_SCOPE_STATUS_FORBIDDEN"],
  ["PROJECT_REHIRE_COOLDOWN_INVALID", "PROJECT_REHIRE_COOLDOWN_INVALID"],
  ["PROJECT_PROFILE_UNCHANGED", "PROJECT_PROFILE_UNCHANGED"],
  ["PROJECT_LOCATION_INVALID", "PROJECT_LOCATION_INVALID"],
  ["PROJECT_PAYROLL_SCHEDULE_ORDER_INVALID", "PROJECT_PAYROLL_SCHEDULE_ORDER_INVALID"],
  ["PROJECT_PAYROLL_SCHEDULE_INVALID", "PROJECT_PAYROLL_SCHEDULE_INVALID"],
  ["PROJECT_HUB_FILTER_INVALID", "PROJECT_HUB_FILTER_INVALID"],
];

export function classifyProjectHubError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): ProjectHubErrorCode {
  if (!error || typeof error !== "object") return "PROJECT_UNAVAILABLE";

  const message = typeof error.message === "string" ? error.message.trim() : "";
  if (message.length > 0) {
    for (const [token, mapped] of MESSAGE_TOKENS) {
      if (message.includes(token)) return mapped;
    }
  }

  const sqlstate = typeof error.code === "string" ? error.code.trim() : "";
  if (sqlstate === "PT403") return "PROJECT_HUB_FORBIDDEN";
  if (sqlstate === "42501") return "PROJECT_ADMIN_DENIED";
  if (sqlstate === "P0002") return "PROJECT_NOT_FOUND";
  if (sqlstate === "23505") return "PROJECT_ALREADY_EXISTS";
  if (sqlstate === "40001" || sqlstate === "PT409") return "VERSION_CONFLICT";
  if (sqlstate === "22023" || sqlstate === "23514" || sqlstate === "23503") {
    return "PROJECT_INPUT_INVALID";
  }

  return "PROJECT_UNAVAILABLE";
}

function serviceRoleRpc(): ProjectHubRpc {
  return async (name, args) => {
    const client = createServiceSupabaseClient();
    const { data, error } = await client.rpc(name, args);
    return {
      data,
      error: error
        ? { code: error.code, message: error.message, details: error.details }
        : null,
    };
  };
}

export function createProjectHubRepository(rpc?: ProjectHubRpc): ProjectHubRepository {
  const callRpc = rpc ?? serviceRoleRpc();

  async function call<T>(
    name: string,
    args: Record<string, unknown>,
    project: (data: unknown) => T | null,
  ): Promise<ProjectHubOutcome<T>> {
    try {
      const { data, error } = await callRpc(name, args);
      if (error) {
        return { ok: false, code: classifyProjectHubError(error) };
      }
      const projected = project(data);
      if (projected === null) {
        return { ok: false, code: "PROJECT_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      return { ok: false, code: "PROJECT_UNAVAILABLE" };
    }
  }

  return {
    getFilterCatalogs(actor) {
      return call(
        "project_hub_get_filter_catalogs_v1",
        {
          p_auth_subject: actor.auth_subject,
          p_app_user_id: actor.app_user_id,
        },
        projectProjectHubFilterCatalogs,
      );
    },

    listProjects(input) {
      return call(
        "project_hub_list_projects_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_search: input.search,
          p_lifecycle_group: input.lifecycle_group,
          p_priority_level: input.priority_level,
          p_province_id: input.province_id,
          p_industrial_park_id: input.industrial_park_id,
          p_manager_recruiter_id: input.manager_recruiter_id,
          p_accountant_user_id: input.accountant_user_id,
          p_missing_gps_only: input.missing_gps_only,
          p_only_my_projects: input.only_my_projects,
          p_limit: input.limit,
          p_offset: input.offset,
        },
        projectProjectHubListResult,
      );
    },

    getProjectDetail(input) {
      return call(
        "project_hub_get_project_detail_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
        },
        projectProjectHubDetail,
      );
    },

    createProject(input) {
      return call(
        "project_hub_create_project_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_display_name: input.display_name,
          p_lifecycle_status: input.lifecycle_status,
          p_priority_level: input.priority_level,
          p_customer_name: input.customer_name,
          p_manufacturing_industry: input.manufacturing_industry,
          p_default_province_id: input.default_province_id,
          p_default_industrial_park_id: input.default_industrial_park_id,
          p_rehire_policy: input.rehire_policy,
          p_rehire_cooldown_days: input.rehire_cooldown_days,
          p_operational_notes: input.operational_notes,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        projectProjectHubCreateResult,
      );
    },

    updateProfile(input) {
      return call(
        "project_hub_update_profile_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_expected_version: input.expected_version,
          p_patch: input.patch,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        projectProjectHubUpdateProfileResult,
      );
    },

    updateLocation(input) {
      return call(
        "project_hub_update_location_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_expected_version: input.expected_version,
          p_address: input.address,
          p_latitude: input.latitude,
          p_longitude: input.longitude,
          p_radius_meters: input.radius_meters,
          p_clear: input.clear,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        projectProjectHubLocationResult,
      );
    },

    updatePayrollSchedule(input) {
      return call(
        "project_hub_update_payroll_schedule_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_expected_version: input.expected_version,
          p_workday_cutoff_day: input.workday_cutoff_day,
          p_workday_check_window_days: input.workday_check_window_days,
          p_payroll_publish_day: input.payroll_publish_day,
          p_payroll_publish_month_offset: input.payroll_publish_month_offset,
          p_payroll_payout_day: input.payroll_payout_day,
          p_payroll_payout_month_offset: input.payroll_payout_month_offset,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        projectProjectHubPayrollScheduleResult,
      );
    },

    grantTeamScope(input) {
      return call(
        "project_hub_grant_team_scope_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_team_id: input.team_id,
          p_expected_pair_version: input.expected_pair_version,
          p_effective_from: input.effective_from,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        projectProjectHubTeamScopeGrantResult,
      );
    },

    listTimeline(input) {
      return call(
        "project_hub_list_timeline_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_limit: input.limit,
          p_offset: input.offset,
        },
        projectProjectHubTimelineResult,
      );
    },
  };
}
