import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import {
  projectApprovalActorAccess,
  projectApprovalAssigneeDirectory,
  projectApprovalAttachmentInternalMeta,
  projectApprovalCountsResult,
  projectApprovalDecideTaskResult,
  projectApprovalDelegationRecord,
  projectApprovalDelegationsListResult,
  projectApprovalDeleteAttachmentResult,
  projectApprovalDryRunResult,
  projectApprovalEventEnvelope,
  projectApprovalInboxResult,
  projectApprovalMarkNotificationsReadResult,
  projectApprovalNotificationsResult,
  projectApprovalPushTargetsResult,
  projectApprovalRequestDetailResult,
  projectApprovalRequestEnvelope,
  projectApprovalSubmitResult,
  projectApprovalTemplatesResult,
  projectApprovalTemplateVersionsResult,
  projectApprovalVersionEnvelope,
  type ApprovalActorAccess,
  type ApprovalAssigneeDirectory,
  type ApprovalAttachmentInternalMeta,
  type ApprovalCountsResult,
  type ApprovalDecideTaskResult,
  type ApprovalDelegationRecord,
  type ApprovalDryRunResult,
  type ApprovalErrorCode,
  type ApprovalEventRecord,
  type ApprovalInboxQuery,
  type ApprovalInboxResult,
  type ApprovalMarkNotificationsReadResult,
  type ApprovalNotificationsResult,
  type ApprovalPushTarget,
  type ApprovalRequestDetailResult,
  type ApprovalRequestRecord,
  type ApprovalSubmitResult,
  type ApprovalTemplate,
  type ApprovalTemplateVersionsResult,
  type ApprovalWorkflowVersion,
  type CreateOrUpdateRequestBody,
  type DecideTaskBody,
  type MarkNotificationsReadBody,
  type SubmitRequestBody,
  type UpsertDelegationBody,
  type UpsertWorkflowVersionBody,
  type WithdrawRequestBody,
} from "./contract.ts";

export type ApprovalActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type ApprovalRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string | null; message?: string | null; details?: string | null } | null;
}>;

export type ApprovalOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: ApprovalErrorCode };

export type ApprovalRepository = {
  listInbox(
    input: ApprovalActorRef & ApprovalInboxQuery,
  ): Promise<ApprovalOutcome<ApprovalInboxResult>>;
  getCounts(actor: ApprovalActorRef): Promise<ApprovalOutcome<ApprovalCountsResult>>;
  getActorAccess(actor: ApprovalActorRef): Promise<ApprovalOutcome<ApprovalActorAccess>>;
  listTemplates(
    input: ApprovalActorRef & { include_inactive: boolean },
  ): Promise<ApprovalOutcome<ApprovalTemplate[]>>;
  listTemplateVersions(
    input: ApprovalActorRef & { template_id: string },
  ): Promise<ApprovalOutcome<ApprovalTemplateVersionsResult>>;
  upsertDraftVersion(
    input: ApprovalActorRef & { template_id: string } & UpsertWorkflowVersionBody,
  ): Promise<ApprovalOutcome<ApprovalWorkflowVersion>>;
  publishVersion(
    input: ApprovalActorRef & { version_id: string },
  ): Promise<ApprovalOutcome<ApprovalWorkflowVersion>>;
  dryRunVersion(
    input: ApprovalActorRef & { version_id: string; context: Record<string, unknown> },
  ): Promise<ApprovalOutcome<ApprovalDryRunResult>>;
  listAssigneeDirectory(
    actor: ApprovalActorRef,
  ): Promise<ApprovalOutcome<ApprovalAssigneeDirectory>>;
  createOrUpdateRequest(
    input: ApprovalActorRef & CreateOrUpdateRequestBody,
  ): Promise<ApprovalOutcome<ApprovalRequestRecord>>;
  submitRequest(
    input: ApprovalActorRef & { request_id: string } & SubmitRequestBody,
  ): Promise<ApprovalOutcome<ApprovalSubmitResult>>;
  withdrawRequest(
    input: ApprovalActorRef & { request_id: string } & WithdrawRequestBody,
  ): Promise<ApprovalOutcome<ApprovalRequestRecord>>;
  getRequestDetail(
    input: ApprovalActorRef & { request_id: string },
  ): Promise<ApprovalOutcome<ApprovalRequestDetailResult>>;
  decideTask(
    input: ApprovalActorRef & { request_id: string; task_id: string } & DecideTaskBody,
  ): Promise<ApprovalOutcome<ApprovalDecideTaskResult>>;
  addComment(
    input: ApprovalActorRef & { request_id: string; note: string },
  ): Promise<ApprovalOutcome<ApprovalEventRecord>>;
  registerAttachment(
    input: ApprovalActorRef & {
      request_id: string;
      task_id: string | null;
      attachment_kind: string;
      file_name: string;
      mime_type: string;
      storage_key: string;
      byte_size: number;
      sha256: string;
    },
  ): Promise<ApprovalOutcome<ApprovalAttachmentInternalMeta>>;
  getAttachmentMeta(
    input: ApprovalActorRef & { attachment_id: string },
  ): Promise<ApprovalOutcome<ApprovalAttachmentInternalMeta>>;
  deleteAttachment(
    input: ApprovalActorRef & { attachment_id: string },
  ): Promise<ApprovalOutcome<{ deleted: boolean; attachment_id: string; storage_key: string | null }>>;
  listDelegations(
    input: ApprovalActorRef & { include_inactive: boolean },
  ): Promise<ApprovalOutcome<ApprovalDelegationRecord[]>>;
  upsertDelegation(
    input: ApprovalActorRef & UpsertDelegationBody,
  ): Promise<ApprovalOutcome<ApprovalDelegationRecord>>;
  listNotifications(
    input: ApprovalActorRef & { limit: number },
  ): Promise<ApprovalOutcome<ApprovalNotificationsResult>>;
  markNotificationsRead(
    input: ApprovalActorRef & MarkNotificationsReadBody,
  ): Promise<ApprovalOutcome<ApprovalMarkNotificationsReadResult>>;
  resolvePushTargets(
    appUserIds: string[],
  ): Promise<ApprovalOutcome<ApprovalPushTarget[]>>;
};

const MESSAGE_TOKENS: ReadonlyArray<readonly [string, ApprovalErrorCode]> = [
  ["APPROVAL_FORBIDDEN", "APPROVAL_FORBIDDEN"],
  ["Direct entry actor mapping", "ACTOR_NOT_AVAILABLE"],
  ["ACTOR_NOT_AVAILABLE", "ACTOR_NOT_AVAILABLE"],
  ["APPROVAL_INVALID_QUERY", "APPROVAL_INVALID_QUERY"],
  ["APPROVAL_SPENDING_REQUIRES_BOD", "APPROVAL_SPENDING_REQUIRES_BOD"],
  ["APPROVAL_NODE_UNRESOLVED", "APPROVAL_NODE_UNRESOLVED"],
  ["APPROVAL_INVALID_WORKFLOW", "APPROVAL_INVALID_WORKFLOW"],
  ["APPROVAL_DELEGATION_CYCLE", "APPROVAL_DELEGATION_CYCLE"],
  ["VERSION_CONFLICT", "VERSION_CONFLICT"],
  ["IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT"],
  ["APPROVAL_NOT_FOUND", "APPROVAL_NOT_FOUND"],
  ["APPROVAL_INPUT_INVALID", "APPROVAL_INPUT_INVALID"],
];

export function classifyApprovalError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): ApprovalErrorCode {
  if (!error || typeof error !== "object") return "APPROVAL_UNAVAILABLE";

  const message = typeof error.message === "string" ? error.message.trim() : "";
  if (message.length > 0) {
    for (const [token, mapped] of MESSAGE_TOKENS) {
      if (message.includes(token)) return mapped;
    }
  }

  const sqlstate = typeof error.code === "string" ? error.code.trim() : "";
  if (sqlstate === "42501") return "APPROVAL_FORBIDDEN";
  if (sqlstate === "40001") return "VERSION_CONFLICT";
  if (sqlstate === "P0002") return "APPROVAL_NOT_FOUND";
  if (
    sqlstate === "22023" ||
    sqlstate === "22P02" ||
    sqlstate === "23514" ||
    sqlstate === "23503"
  ) {
    return "APPROVAL_INPUT_INVALID";
  }

  return "APPROVAL_UNAVAILABLE";
}

function serviceRoleRpc(): ApprovalRpc {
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

export function createApprovalRepository(rpc?: ApprovalRpc): ApprovalRepository {
  const callRpc = rpc ?? serviceRoleRpc();

  async function call<T>(
    name: string,
    args: Record<string, unknown>,
    project: (data: unknown) => T | null,
  ): Promise<ApprovalOutcome<T>> {
    try {
      const { data, error } = await callRpc(name, args);
      if (error) {
        return { ok: false, code: classifyApprovalError(error) };
      }
      const projected = project(data);
      if (projected === null) {
        return { ok: false, code: "APPROVAL_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      return { ok: false, code: "APPROVAL_UNAVAILABLE" };
    }
  }

  return {
    listInbox(input) {
      return call(
        "approval_hub_list_inbox_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_tab: input.tab,
          p_source_kind: input.source_kind,
          p_project_id: input.project_id,
          p_search: input.search,
          p_limit: input.limit,
          p_offset: input.offset,
        },
        projectApprovalInboxResult,
      );
    },

    getCounts(actor) {
      return call(
        "approval_hub_get_counts_v1",
        {
          p_auth_subject: actor.auth_subject,
          p_app_user_id: actor.app_user_id,
        },
        projectApprovalCountsResult,
      );
    },

    getActorAccess(actor) {
      return call(
        "approval_get_actor_access_v1",
        {
          p_auth_subject: actor.auth_subject,
          p_app_user_id: actor.app_user_id,
        },
        projectApprovalActorAccess,
      );
    },

    listTemplates(input) {
      return call(
        "approval_list_templates_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_include_inactive: input.include_inactive,
        },
        projectApprovalTemplatesResult,
      );
    },

    listTemplateVersions(input) {
      return call(
        "approval_admin_list_versions_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_template_id: input.template_id,
        },
        projectApprovalTemplateVersionsResult,
      );
    },

    upsertDraftVersion(input) {
      return call(
        "approval_admin_upsert_draft_version_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_template_id: input.template_id,
          p_version_id: input.version_id,
          p_title: input.title,
          p_nodes_json: input.nodes_json,
        },
        projectApprovalVersionEnvelope,
      );
    },

    publishVersion(input) {
      return call(
        "approval_admin_publish_version_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_version_id: input.version_id,
        },
        projectApprovalVersionEnvelope,
      );
    },

    dryRunVersion(input) {
      return call(
        "approval_admin_dry_run_version_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_version_id: input.version_id,
          p_context: input.context,
        },
        projectApprovalDryRunResult,
      );
    },

    listAssigneeDirectory(actor) {
      return call(
        "approval_admin_list_assignee_directory_v1",
        {
          p_auth_subject: actor.auth_subject,
          p_app_user_id: actor.app_user_id,
        },
        projectApprovalAssigneeDirectory,
      );
    },

    createOrUpdateRequest(input) {
      return call(
        "approval_create_or_update_request_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_request_id: input.request_id,
          p_expected_version: input.expected_version,
          p_template_code: input.template_code,
          p_title: input.title,
          p_summary: input.summary,
          p_department_id: input.department_id,
          p_amount_vnd: input.amount_vnd,
          p_project_id: input.project_id,
          p_form_data: input.form_data,
          p_idempotency_key: input.idempotency_key,
        },
        projectApprovalRequestEnvelope,
      );
    },

    submitRequest(input) {
      return call(
        "approval_submit_request_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_request_id: input.request_id,
          p_expected_version: input.expected_version,
          p_idempotency_key: input.idempotency_key,
        },
        projectApprovalSubmitResult,
      );
    },

    withdrawRequest(input) {
      return call(
        "approval_withdraw_request_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_request_id: input.request_id,
          p_expected_version: input.expected_version,
          p_note: input.note,
        },
        projectApprovalRequestEnvelope,
      );
    },

    getRequestDetail(input) {
      return call(
        "approval_get_request_detail_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_request_id: input.request_id,
        },
        projectApprovalRequestDetailResult,
      );
    },

    decideTask(input) {
      return call(
        "approval_decide_task_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_request_id: input.request_id,
          p_task_id: input.task_id,
          p_expected_version: input.expected_version,
          p_action: input.action,
          p_note: input.note,
          p_idempotency_key: input.idempotency_key,
          p_payload: input.payload,
        },
        projectApprovalDecideTaskResult,
      );
    },

    addComment(input) {
      return call(
        "approval_add_comment_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_request_id: input.request_id,
          p_note: input.note,
        },
        projectApprovalEventEnvelope,
      );
    },

    registerAttachment(input) {
      return call(
        "approval_register_attachment_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_request_id: input.request_id,
          p_task_id: input.task_id,
          p_attachment_kind: input.attachment_kind,
          p_file_name: input.file_name,
          p_mime_type: input.mime_type,
          p_storage_key: input.storage_key,
          p_byte_size: input.byte_size,
          p_sha256: input.sha256,
        },
        projectApprovalAttachmentInternalMeta,
      );
    },

    getAttachmentMeta(input) {
      return call(
        "approval_get_attachment_meta_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_attachment_id: input.attachment_id,
        },
        projectApprovalAttachmentInternalMeta,
      );
    },

    deleteAttachment(input) {
      return call(
        "approval_delete_attachment_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_attachment_id: input.attachment_id,
        },
        projectApprovalDeleteAttachmentResult,
      );
    },

    listDelegations(input) {
      return call(
        "approval_list_delegations_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_include_inactive: input.include_inactive,
        },
        projectApprovalDelegationsListResult,
      );
    },

    upsertDelegation(input) {
      return call(
        "approval_upsert_delegation_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_delegate_app_user_id: input.delegate_app_user_id,
          p_template_code: input.template_code,
          p_valid_from: input.valid_from,
          p_valid_to: input.valid_to,
          p_reason: input.reason,
          p_action: input.action,
        },
        projectApprovalDelegationRecord,
      );
    },

    listNotifications(input) {
      return call(
        "approval_list_notifications_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_limit: input.limit,
        },
        projectApprovalNotificationsResult,
      );
    },

    markNotificationsRead(input) {
      return call(
        "approval_mark_notifications_read_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_notification_id: input.notification_id,
          p_mark_all: input.mark_all,
        },
        projectApprovalMarkNotificationsReadResult,
      );
    },

    resolvePushTargets(appUserIds) {
      return call(
        "approval_resolve_push_targets_internal_v1",
        {
          p_app_user_ids: appUserIds,
        },
        projectApprovalPushTargetsResult,
      );
    },
  };
}
