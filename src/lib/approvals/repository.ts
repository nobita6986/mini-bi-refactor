import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import {
  projectApprovalActorAccess,
  projectApprovalAiOutboxEnqueueResult,
  projectApprovalAiOutboxListResult,
  projectApprovalAiOutboxRecord,
  projectApprovalAiPrecheckResult,
  projectApprovalAssigneeDirectory,
  projectApprovalAttachmentInternalMeta,
  projectApprovalCountsResult,
  projectApprovalCustomGroupEnvelope,
  projectApprovalDecideTaskResult,
  projectApprovalDelegationRecord,
  projectApprovalDelegationsListResult,
  projectApprovalDeleteAttachmentResult,
  projectApprovalDeleteCustomGroupResult,
  projectApprovalDeleteVersionResult,
  projectApprovalDryRunResult,
  projectApprovalEventEnvelope,
  projectApprovalInboxResult,
  projectApprovalMarkNotificationsReadResult,
  projectApprovalNotificationsResult,
  projectApprovalPushTargetsResult,
  projectApprovalRequestDetailResult,
  projectApprovalRequestEnvelope,
  projectApprovalSlaEscalationScanResult,
  projectApprovalSubmitResult,
  projectApprovalTemplateEnvelope,
  projectApprovalTemplatesResult,
  projectApprovalTemplateVersionsResult,
  projectApprovalVersionEnvelope,
  projectWorkdayAiMatchSuggestionResult,
  projectWorkdayPartnerExportPayload,
  projectWorkdayPayrollKpiComputeResult,
  projectWorkdayPayrollKpiListResult,
  projectWorkdayReconBatchSubmitResult,
  projectWorkdayReconItemsResult,
  projectWorkdayReconReviewResult,
  projectWorkerPortalDisputeCreateResult,
  projectWorkerPortalDisputeDetailResult,
  projectWorkerPortalDisputesListResult,
  type ApprovalActorAccess,
  type ApprovalAiOutboxEnqueueResult,
  type ApprovalAiOutboxKind,
  type ApprovalAiOutboxListResult,
  type ApprovalAiOutboxRecord,
  type ApprovalAiOutboxStatus,
  type ApprovalAiPrecheckCallbackBody,
  type ApprovalAiPrecheckRecordResult,
  type ApprovalAssigneeDirectory,
  type ApprovalAttachmentInternalMeta,
  type ApprovalCountsResult,
  type ApprovalDecideTaskResult,
  type ApprovalDelegationRecord,
  type ApprovalDirectoryCustomGroup,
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
  type ApprovalSlaEscalationScanResult,
  type ApprovalSubmitResult,
  type ApprovalTemplate,
  type ApprovalTemplateVersionsResult,
  type ApprovalWorkflowVersion,
  type CreateOrUpdateRequestBody,
  type DecideTaskBody,
  type MarkNotificationsReadBody,
  type SubmitRequestBody,
  type UpsertCustomGroupBody,
  type UpsertDelegationBody,
  type UpsertWorkflowVersionBody,
  type WithdrawRequestBody,
  type WorkdayAiMatchCallbackBody,
  type WorkdayAiMatchRecordResult,
  type WorkdayPartnerExportPayload,
  type WorkdayPayrollKpiComputeResult,
  type WorkdayPayrollKpiListResult,
  type WorkdayReconBatchSubmitResult,
  type WorkdayReconItemsResult,
  type WorkdayReconReviewResult,
  type WorkerPortalCreateDisputeBody,
  type WorkerPortalDisputeCreateResult,
  type WorkerPortalDisputeDetailResult,
  type WorkerPortalDisputesListResult,
  type SubmitWorkdayReconBody,
  type ReviewWorkdayReconItemBody,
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
  setTemplateActive?(
    input: ApprovalActorRef & { template_id: string; is_active: boolean },
  ): Promise<ApprovalOutcome<ApprovalTemplate>>;
  deleteVersion?(
    input: ApprovalActorRef & { template_id: string; version_id: string },
  ): Promise<ApprovalOutcome<{ deleted: boolean; version_id: string; version_no: number }>>;
  upsertCustomGroup?(
    input: ApprovalActorRef & { custom_group_id: string | null } & UpsertCustomGroupBody,
  ): Promise<ApprovalOutcome<ApprovalDirectoryCustomGroup>>;
  deleteCustomGroup?(
    input: ApprovalActorRef & { custom_group_id: string },
  ): Promise<ApprovalOutcome<{ deleted: boolean; custom_group_id: string }>>;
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
  submitWorkdayReconciliationBatch(
    input: ApprovalActorRef & SubmitWorkdayReconBody,
  ): Promise<ApprovalOutcome<WorkdayReconBatchSubmitResult>>;
  listWorkdayReconItems(
    input: ApprovalActorRef & { request_id: string },
  ): Promise<ApprovalOutcome<WorkdayReconItemsResult>>;
  reviewWorkdayReconItem(
    input: ApprovalActorRef & {
      item_id: string;
      engine_result_json?: Record<string, unknown> | null;
      policy_snapshot_json?: Record<string, unknown> | null;
      policy_id?: string | null;
      policy_version?: number | null;
    } & ReviewWorkdayReconItemBody,
  ): Promise<ApprovalOutcome<WorkdayReconReviewResult>>;
  getWorkdayPartnerExport(
    input: ApprovalActorRef & { request_id: string },
  ): Promise<ApprovalOutcome<WorkdayPartnerExportPayload>>;
  enqueueAiOutbox(
    input: ApprovalActorRef & {
      outbox_kind: ApprovalAiOutboxKind;
      request_id?: string | null;
      task_id?: string | null;
      row_id?: string | null;
      payload_json?: Record<string, unknown>;
      idempotency_key?: string | null;
    },
  ): Promise<ApprovalOutcome<ApprovalAiOutboxEnqueueResult>>;
  listAiOutbox(
    input: ApprovalActorRef & {
      request_id?: string | null;
      row_id?: string | null;
    },
  ): Promise<ApprovalOutcome<ApprovalAiOutboxListResult>>;
  updateAiOutboxStatus(input: {
    outbox_id: string;
    status: ApprovalAiOutboxStatus;
    response_json?: Record<string, unknown> | null;
    last_error?: string | null;
  }): Promise<ApprovalOutcome<ApprovalAiOutboxRecord>>;
  recordAiPrecheckResult(
    input: {
      task_id: string;
      idempotency_key: string;
    } & ApprovalAiPrecheckCallbackBody,
  ): Promise<ApprovalOutcome<ApprovalAiPrecheckRecordResult>>;
  recordWorkdayAiMatchSuggestion(
    input: {
      row_id: string;
      idempotency_key: string;
    } & WorkdayAiMatchCallbackBody,
  ): Promise<ApprovalOutcome<WorkdayAiMatchRecordResult>>;
  scanSlaEscalations(limit?: number): Promise<ApprovalOutcome<ApprovalSlaEscalationScanResult>>;
  getBranchSpendContext?(
    input: ApprovalActorRef & { request_id: string; period_month: string | null },
  ): Promise<ApprovalOutcome<Record<string, unknown>>>;
  scanBranchAndAssetExpirations?(input?: {
    days_ahead?: number[];
    limit?: number;
  }): Promise<ApprovalOutcome<Record<string, unknown>>>;
  computeWorkdayKpiSnapshots(
    input: ApprovalActorRef & { period_id: string; project_id: string | null },
  ): Promise<ApprovalOutcome<WorkdayPayrollKpiComputeResult>>;
  listWorkdayKpiSnapshots(
    input: ApprovalActorRef & { period_id: string; project_id: string | null },
  ): Promise<ApprovalOutcome<WorkdayPayrollKpiListResult>>;
  listWorkdayBatchRows(
    input: ApprovalActorRef & {
      batch_id: string;
      match_tier?: string | null;
      limit?: number;
      offset?: number;
    },
  ): Promise<
    ApprovalOutcome<{
      items: Array<{ row_id: string; match_tier: string; project_id: string | null }>;
    }>
  >;
};

export type WorkerDisputesRepository = {
  listWorkerPortalDisputes(input: {
    auth_subject: string;
    period_id: string | null;
  }): Promise<ApprovalOutcome<WorkerPortalDisputesListResult>>;
  getWorkerPortalDispute(input: {
    auth_subject: string;
    request_id: string;
  }): Promise<ApprovalOutcome<WorkerPortalDisputeDetailResult>>;
  createWorkerPortalDispute(
    input: { auth_subject: string } & WorkerPortalCreateDisputeBody,
  ): Promise<ApprovalOutcome<WorkerPortalDisputeCreateResult>>;
  registerWorkerDisputeAttachment(input: {
    auth_subject: string;
    request_id: string;
    attachment_kind: string;
    file_name: string;
    mime_type: string;
    storage_key: string;
    byte_size: number;
    sha256: string;
  }): Promise<ApprovalOutcome<ApprovalAttachmentInternalMeta>>;
};

const MESSAGE_TOKENS: ReadonlyArray<readonly [string, ApprovalErrorCode]> = [
  ["APPROVAL_FORBIDDEN", "APPROVAL_FORBIDDEN"],
  ["ASSET_SECRET_FORBIDDEN", "ASSET_SECRET_FORBIDDEN"],
  ["APPROVAL_BRANCH_REQUIRED", "APPROVAL_BRANCH_REQUIRED"],
  ["WORKDAY_FORBIDDEN", "APPROVAL_FORBIDDEN"],
  ["WORKER_PORTAL_FORBIDDEN", "APPROVAL_FORBIDDEN"],
  ["Direct entry actor mapping", "ACTOR_NOT_AVAILABLE"],
  ["ACTOR_NOT_AVAILABLE", "ACTOR_NOT_AVAILABLE"],
  ["APPROVAL_INVALID_QUERY", "APPROVAL_INVALID_QUERY"],
  ["APPROVAL_SPENDING_REQUIRES_BOD", "APPROVAL_SPENDING_REQUIRES_BOD"],
  ["APPROVAL_NODE_UNRESOLVED", "APPROVAL_NODE_UNRESOLVED"],
  ["APPROVAL_INVALID_WORKFLOW", "APPROVAL_INVALID_WORKFLOW"],
  ["APPROVAL_VERSION_NOT_DRAFT", "APPROVAL_VERSION_NOT_DRAFT"],
  ["APPROVAL_TEMPLATE_SYSTEM_LOCKED", "APPROVAL_TEMPLATE_SYSTEM_LOCKED"],
  ["APPROVAL_VERSION_PUBLISHED_CANNOT_DELETE", "APPROVAL_VERSION_PUBLISHED_CANNOT_DELETE"],
  ["APPROVAL_VERSION_IN_USE", "APPROVAL_VERSION_IN_USE"],
  ["APPROVAL_CUSTOM_GROUP_NAME_TAKEN", "APPROVAL_CUSTOM_GROUP_NAME_TAKEN"],
  ["APPROVAL_CUSTOM_GROUP_IN_USE", "APPROVAL_CUSTOM_GROUP_IN_USE"],
  ["APPROVAL_CUSTOM_GROUP_NOT_FOUND", "APPROVAL_NOT_FOUND"],
  ["APPROVAL_DELEGATION_CYCLE", "APPROVAL_DELEGATION_CYCLE"],
  ["VERSION_CONFLICT", "VERSION_CONFLICT"],
  ["APPROVAL_IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT"],
  ["IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT"],
  ["APPROVAL_NOT_FOUND", "APPROVAL_NOT_FOUND"],
  ["APPROVAL_TEMPLATE_NOT_FOUND", "APPROVAL_NOT_FOUND"],
  ["APPROVAL_VERSION_NOT_FOUND", "APPROVAL_NOT_FOUND"],
  ["APPROVAL_REQUEST_NOT_FOUND", "APPROVAL_NOT_FOUND"],
  ["APPROVAL_TASK_NOT_FOUND", "APPROVAL_NOT_FOUND"],
  ["APPROVAL_OUTBOX_NOT_FOUND", "APPROVAL_NOT_FOUND"],
  ["WORKDAY_ROW_NOT_FOUND", "APPROVAL_NOT_FOUND"],
  ["WORKDAY_PROJECT_NOT_FOUND", "APPROVAL_NOT_FOUND"],
  ["WORKDAY_BATCH_NOT_FOUND", "APPROVAL_NOT_FOUND"],
  ["WORKER_DISPUTE_NOT_FOUND", "APPROVAL_NOT_FOUND"],
  ["APPROVAL_INPUT_INVALID", "APPROVAL_INPUT_INVALID"],
  ["APPROVAL_INVALID_INPUT", "APPROVAL_INPUT_INVALID"],
  ["WORKDAY_INVALID_INPUT", "APPROVAL_INPUT_INVALID"],
  ["WORKDAY_PERIOD_NOT_FOUND", "APPROVAL_INPUT_INVALID"],
  ["WORKER_DISPUTE_INVALID_INPUT", "APPROVAL_INPUT_INVALID"],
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
  if (sqlstate === "40001" || sqlstate === "PT409") return "VERSION_CONFLICT";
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

function serializeWorkflowNodesForDb(
  nodes: UpsertWorkflowVersionBody["nodes_json"],
): Record<string, unknown> {
  const firstResubmit = nodes.find((n) => n.resubmit_mode)?.resubmit_mode ?? "RESUME_AT_NODE";
  const dbNodes = nodes.map((node, index) => {
    const configMeta =
      node.config_json && typeof node.config_json === "object" ? node.config_json : {};
    let assigneeSpec: Record<string, unknown>;
    if (node.node_type === "AI_PRECHECK") {
      assigneeSpec = {
        source: "AI_AGENT",
        agent_key:
          typeof configMeta.agent_key === "string" && configMeta.agent_key.trim()
            ? configMeta.agent_key.trim()
            : "APPROVAL_PRECHECK",
      };
    } else {
      const policy = node.assignee_policy;
      assigneeSpec = {
        source: policy?.source ?? "MODULE_ROLE",
        ...(policy?.user_ids?.length ? { user_ids: policy.user_ids } : {}),
        ...(policy?.group_code ? { group_code: policy.group_code } : {}),
        ...(policy?.group_id ? { group_id: policy.group_id } : {}),
        ...(policy?.module_code ? { module_code: policy.module_code } : {}),
        ...(policy?.role_code ? { role_code: policy.role_code } : {}),
        ...(policy?.department_code ? { department_code: policy.department_code } : {}),
        ...(policy?.department_id ? { department_id: policy.department_id } : {}),
        ...(policy?.custom_group_id ? { custom_group_id: policy.custom_group_id } : {}),
      };
      if (
        node.fallback_assignee_policy?.source === "SPECIFIC_USERS" &&
        node.fallback_assignee_policy.user_ids?.length
      ) {
        assigneeSpec.fallback_policy = "SPECIFIC_USERS";
        assigneeSpec.fallback_user_ids = node.fallback_assignee_policy.user_ids;
      } else if (
        node.fallback_assignee_policy?.source === "CUSTOM_GROUP" &&
        node.fallback_assignee_policy.custom_group_id
      ) {
        assigneeSpec.fallback_policy = "CUSTOM_GROUP";
        assigneeSpec.fallback_custom_group_id = node.fallback_assignee_policy.custom_group_id;
      } else if (
        typeof configMeta.fallback_policy === "string" &&
        configMeta.fallback_policy.trim()
      ) {
        assigneeSpec.fallback_policy = configMeta.fallback_policy.trim().toUpperCase();
      } else if (policy?.source !== "REQUESTER") {
        assigneeSpec.fallback_policy = "ADMIN_FALLBACK";
      }
      if (Array.isArray(configMeta.fallback_chain)) {
        assigneeSpec.fallback_chain = configMeta.fallback_chain;
      }
    }

    const allowSelf =
      node.node_type === "ACTION_SUBMIT_EVIDENCE" || node.assignee_policy?.source === "REQUESTER"
        ? true
        : typeof node.forbid_self_approval === "boolean"
          ? !node.forbid_self_approval
          : false;

    return {
      node_position: index + 1,
      node_key: node.node_key,
      title: node.title,
      node_type: node.node_type,
      consensus_mode: node.consensus_mode,
      requires_bod_role: Boolean(node.requires_bod_role),
      allow_self_approve: allowSelf,
      skip_if_requester_is_approver:
        Boolean(node.skip_if_requester_is_approver) &&
        !Boolean(node.requires_bod_role) &&
        (node.node_type === "APPROVAL" || node.node_type === "REVIEW"),
      run_if_json: node.run_if_json ?? null,
      assignee_spec: assigneeSpec,
    };
  });

  return {
    nodes: dbNodes,
    settings: {
      resubmit_mode: firstResubmit,
    },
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
          ...(input.branch_id !== undefined ? { p_branch_id: input.branch_id } : {}),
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
          p_nodes_json: serializeWorkflowNodesForDb(input.nodes_json),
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

    setTemplateActive(input) {
      return call(
        "approval_admin_set_template_active_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_template_id: input.template_id,
          p_active: input.is_active,
        },
        projectApprovalTemplateEnvelope,
      );
    },

    deleteVersion(input) {
      return call(
        "approval_admin_delete_version_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_template_id: input.template_id,
          p_version_id: input.version_id,
        },
        projectApprovalDeleteVersionResult,
      );
    },

    upsertCustomGroup(input) {
      return call(
        "approval_admin_upsert_custom_group_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_custom_group_id: input.custom_group_id,
          p_name: input.name,
          p_description: input.description,
          p_member_app_user_ids: input.member_app_user_ids,
        },
        projectApprovalCustomGroupEnvelope,
      );
    },

    deleteCustomGroup(input) {
      return call(
        "approval_admin_delete_custom_group_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_custom_group_id: input.custom_group_id,
        },
        projectApprovalDeleteCustomGroupResult,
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
          ...(input.branch_id !== undefined ? { p_branch_id: input.branch_id } : {}),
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

    submitWorkdayReconciliationBatch(input) {
      return call(
        "approval_submit_workday_reconciliation_batch_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id,
          p_rows: input.rows,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkdayReconBatchSubmitResult,
      );
    },

    listWorkdayReconItems(input) {
      return call(
        "approval_list_workday_recon_items_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_request_id: input.request_id,
        },
        projectWorkdayReconItemsResult,
      );
    },

    reviewWorkdayReconItem(input) {
      return call(
        "approval_review_workday_recon_item_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_item_id: input.item_id,
          p_decision_code: input.decision_code,
          p_compensation_amount_vnd: input.compensation_amount_vnd,
          p_decision_note: input.decision_note,
          p_engine_result_json: input.engine_result_json ?? null,
          p_policy_snapshot_json: input.policy_snapshot_json ?? null,
          p_policy_id: input.policy_id ?? null,
          p_policy_version: input.policy_version ?? null,
        },
        projectWorkdayReconReviewResult,
      );
    },

    getWorkdayPartnerExport(input) {
      return call(
        "approval_get_workday_partner_export_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_request_id: input.request_id,
        },
        projectWorkdayPartnerExportPayload,
      );
    },

    enqueueAiOutbox(input) {
      return call(
        "approval_enqueue_ai_outbox_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_outbox_kind: input.outbox_kind,
          p_request_id: input.request_id ?? null,
          p_task_id: input.task_id ?? null,
          p_row_id: input.row_id ?? null,
          p_payload_json: input.payload_json ?? {},
          p_idempotency_key: input.idempotency_key ?? null,
        },
        projectApprovalAiOutboxEnqueueResult,
      );
    },

    listAiOutbox(input) {
      return call(
        "approval_list_ai_outbox_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_request_id: input.request_id ?? null,
          p_row_id: input.row_id ?? null,
        },
        projectApprovalAiOutboxListResult,
      );
    },

    updateAiOutboxStatus(input) {
      return call(
        "approval_update_ai_outbox_status_v1",
        {
          p_outbox_id: input.outbox_id,
          p_status: input.status,
          p_response_json: input.response_json ?? null,
          p_last_error: input.last_error ?? null,
        },
        (data) => {
          if (!data || typeof data !== "object" || Array.isArray(data)) return null;
          return projectApprovalAiOutboxRecord((data as Record<string, unknown>).outbox);
        },
      );
    },

    recordAiPrecheckResult(input) {
      return call(
        "approval_record_ai_precheck_result_v1",
        {
          p_task_id: input.task_id,
          p_verdict: input.verdict,
          p_summary: input.summary,
          p_findings_json: input.findings,
          p_partner_message_draft: input.partner_message_draft,
          p_raw_metadata: input.raw_metadata,
          p_idempotency_key: input.idempotency_key,
        },
        projectApprovalAiPrecheckResult,
      );
    },

    recordWorkdayAiMatchSuggestion(input) {
      return call(
        "workday_payroll_record_ai_match_suggestion_v1",
        {
          p_row_id: input.row_id,
          p_candidates_json: input.candidates,
          p_summary: input.summary,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkdayAiMatchSuggestionResult,
      );
    },

    scanSlaEscalations(limit = 100) {
      return call(
        "approval_scan_sla_escalations_v1",
        { p_limit: limit },
        projectApprovalSlaEscalationScanResult,
      );
    },

    getBranchSpendContext(input) {
      return call(
        "approval_get_branch_spend_context_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_request_id: input.request_id,
          p_period_month: input.period_month,
        },
        (data) =>
          typeof data === "object" && data !== null && !Array.isArray(data)
            ? (data as Record<string, unknown>)
            : null,
      );
    },

    scanBranchAndAssetExpirations(input) {
      const daysAhead =
        Array.isArray(input?.days_ahead) && input.days_ahead.length > 0
          ? input.days_ahead
          : [30, 14, 7, 1];
      const limit =
        typeof input?.limit === "number" && Number.isInteger(input.limit) && input.limit >= 1
          ? Math.min(500, input.limit)
          : 200;
      return call(
        "branch_and_asset_scan_expirations_v1",
        {
          p_days_ahead: daysAhead,
          p_limit: limit,
        },
        (data) =>
          typeof data === "object" && data !== null && !Array.isArray(data)
            ? (data as Record<string, unknown>)
            : null,
      );
    },

    computeWorkdayKpiSnapshots(input) {
      return call(
        "workday_payroll_compute_kpi_snapshots_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id,
          p_project_id: input.project_id,
        },
        projectWorkdayPayrollKpiComputeResult,
      );
    },

    listWorkdayKpiSnapshots(input) {
      return call(
        "workday_payroll_list_kpi_snapshots_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id,
          p_project_id: input.project_id,
        },
        projectWorkdayPayrollKpiListResult,
      );
    },

    listWorkdayBatchRows(input) {
      return call(
        "workday_payroll_list_rows_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_batch_id: input.batch_id,
          p_project_id: null,
          p_match_tier: input.match_tier ?? null,
          p_search: null,
          p_limit: input.limit ?? 500,
          p_offset: input.offset ?? 0,
        },
        (data) => {
          if (!data || typeof data !== "object" || Array.isArray(data)) return null;
          const rec = data as Record<string, unknown>;
          const rawItems = rec.rows ?? rec.items;
          if (!Array.isArray(rawItems)) return null;
          const items: Array<{ row_id: string; match_tier: string; project_id: string | null }> = [];
          for (const raw of rawItems) {
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
            const rec = raw as Record<string, unknown>;
            if (typeof rec.row_id !== "string" || typeof rec.match_tier !== "string") return null;
            items.push({
              row_id: rec.row_id,
              match_tier: rec.match_tier,
              project_id: typeof rec.project_id === "string" ? rec.project_id : null,
            });
          }
          return { items };
        },
      );
    },
  };
}

export function createWorkerDisputesRepository(rpc?: ApprovalRpc): WorkerDisputesRepository {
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
    listWorkerPortalDisputes(input) {
      return call(
        "worker_portal_list_disputes_v1",
        {
          p_auth_subject: input.auth_subject,
          p_period_id: input.period_id,
        },
        projectWorkerPortalDisputesListResult,
      );
    },

    getWorkerPortalDispute(input) {
      return call(
        "worker_portal_get_dispute_v1",
        {
          p_auth_subject: input.auth_subject,
          p_request_id: input.request_id,
        },
        projectWorkerPortalDisputeDetailResult,
      );
    },

    createWorkerPortalDispute(input) {
      return call(
        "worker_portal_create_dispute_v1",
        {
          p_auth_subject: input.auth_subject,
          p_entry_id: input.entry_id,
          p_period_id: input.period_id,
          p_reason_code: input.reason_code,
          p_reason_text: input.reason_text,
          p_expected_workdays: input.expected_workdays,
          p_note: input.note,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerPortalDisputeCreateResult,
      );
    },

    registerWorkerDisputeAttachment(input) {
      return call(
        "worker_portal_register_dispute_attachment_v1",
        {
          p_auth_subject: input.auth_subject,
          p_request_id: input.request_id,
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
  };
}
