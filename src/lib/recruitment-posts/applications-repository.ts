import "server-only";

import {
  projectApplicationExportEnvelope,
  projectApplicationList,
  projectApplicationNotifications,
  projectApplicationOpen,
  type ApplicationErrorCode,
  type ApplicationExportEnvelope,
  type ApplicationFilterQuery,
  type ApplicationListQuery,
  type ApplicationListResponse,
  type ApplicationNotificationsResponse,
  type ApplicationOpenResponse,
} from "./applications-contract.ts";
import type {
  RecruitmentPostActorRef,
  RecruitmentPostRpc,
} from "./repository.ts";

export type ApplicationOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: ApplicationErrorCode };

export type RecruitmentJobApplicationsRepository = {
  getNotifications(
    input: RecruitmentPostActorRef & { limit: number },
  ): Promise<ApplicationOutcome<ApplicationNotificationsResponse>>;
  list(
    input: RecruitmentPostActorRef & ApplicationListQuery,
  ): Promise<ApplicationOutcome<ApplicationListResponse>>;
  open(
    input: RecruitmentPostActorRef & { application_id: string },
  ): Promise<ApplicationOutcome<ApplicationOpenResponse>>;
  exportApplications(
    input: RecruitmentPostActorRef & ApplicationFilterQuery,
  ): Promise<ApplicationOutcome<ApplicationExportEnvelope>>;
};

export function classifyApplicationError(
  error: { code?: string; message?: string } | null | undefined,
): ApplicationErrorCode {
  if (!error || typeof error !== "object") {
    return "APPLICATION_UNAVAILABLE";
  }
  const msg = typeof error.message === "string" ? error.message.trim() : "";
  if (msg.includes("APPLICATION_NOT_FOUND")) {
    return "APPLICATION_NOT_FOUND";
  }
  if (msg.includes("APPLICATION_INPUT_INVALID")) {
    return "APPLICATION_INPUT_INVALID";
  }
  switch (error.code) {
    case "42501":
      return "APPLICATION_ACCESS_DENIED";
    case "P0002":
      return "APPLICATION_NOT_FOUND";
    case "22023":
      return "APPLICATION_INPUT_INVALID";
    default:
      return "APPLICATION_UNAVAILABLE";
  }
}

function serviceRoleRpc(): RecruitmentPostRpc {
  const client = import("../supabase/server").then(
    ({ createServiceSupabaseClient }) => createServiceSupabaseClient(),
  );
  return async (name, args) => (await client).rpc(name, args);
}

export function createRecruitmentJobApplicationsRepository(
  rpc?: RecruitmentPostRpc,
): RecruitmentJobApplicationsRepository {
  let resolvedRpc: RecruitmentPostRpc | undefined = rpc;
  const callRpc: RecruitmentPostRpc = async (name, args) => {
    resolvedRpc ??= serviceRoleRpc();
    return resolvedRpc(name, args);
  };

  async function invoke<T>(
    rpcName: string,
    args: Record<string, unknown>,
    project: (raw: unknown) => T | null,
  ): Promise<ApplicationOutcome<T>> {
    try {
      const { data, error } = await callRpc(rpcName, args);
      if (error) {
        return { ok: false, code: classifyApplicationError(error) };
      }
      const projected = project(data);
      if (!projected) {
        return { ok: false, code: "APPLICATION_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      console.error("[recruitment-posts-applications] RPC execution failed");
      return { ok: false, code: "APPLICATION_UNAVAILABLE" };
    }
  }

  return {
    getNotifications(input) {
      return invoke(
        "recruitment_job_application_notifications_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_limit: input.limit,
        },
        projectApplicationNotifications,
      );
    },
    list(input) {
      return invoke(
        "recruitment_job_application_list_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_brief_id: input.brief_id,
          p_date_from: input.date_from,
          p_date_to: input.date_to,
          p_read_status: input.read_status,
          p_page: input.page,
          p_page_size: input.page_size,
        },
        projectApplicationList,
      );
    },
    open(input) {
      return invoke(
        "recruitment_job_application_open_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_application_id: input.application_id,
        },
        projectApplicationOpen,
      );
    },
    exportApplications(input) {
      return invoke(
        "recruitment_job_application_export_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_brief_id: input.brief_id,
          p_date_from: input.date_from,
          p_date_to: input.date_to,
          p_read_status: input.read_status,
        },
        projectApplicationExportEnvelope,
      );
    },
  };
}
