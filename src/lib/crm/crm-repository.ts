import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import {
  crmAccessSchema,
  type AcknowledgeIntakeMismatchInput,
  type AcknowledgeIntakeMismatchResult,
  type AnalyticsSummaryQuery,
  type AssignOrClaimCyclesInput,
  type AuditReturnedToWorkInput,
  type CleanupStandardPoolInput,
  type ConvertTier1ByCccdInput,
  type CreateAttributionDisputeInput,
  type CreateManualLeadInput,
  type CrmAccess,
  type CrmAnalyticsSummary,
  type CrmAttributionDisputeListResponse,
  type CrmAuditReturnedToWorkResult,
  type CrmCampaignItem,
  type CrmCareCycleDetail,
  type CrmCareCycleItem,
  type CrmCatalogs,
  type CrmCleanupStandardPoolResult,
  type CrmCreateAttributionDisputeResult,
  type CrmBranchLeaderScopesResponse,
  type CrmDispatchWeightsResponse,
  type SetBranchLeaderScopesInput,
  type CrmTransferBranchInput,
  type CrmTransferBranchResult,
  type CrmDisputeLookupResponse,
  type CrmErrorCode,
  type CrmMarkNotificationsReadResult,
  type CrmNotificationsListResponse,
  type CrmOffboardingListResponse,
  type CrmPagination,
  type CrmPhoneCheckResult,
  type CrmPmPendingHandoffsListResponse,
  type CrmPolicyAndPresets,
  type CrmPolicySettings,
  type CrmPoolCounts,
  type CrmPriorityReclaimCronResult,
  type CrmReconcileItem,
  type CrmReconcileStatus,
  type CrmResolveAttributionDisputeResult,
  type CrmTag,
  type CrmTier1CccdConvertResult,
  type CrmTodayWorkspace,
  type CrmUpsertDispatchWeightResult,
  type EnqueueOffboardingInput,
  type ListAttributionDisputesQuery,
  type ListCareCyclesQuery,
  type ListOffboardingQuery,
  type ListPmPendingHandoffsQuery,
  type LookupEntriesForDisputeInput,
  type ManageStopCareInput,
  type ManageStopCareResult,
  type MarkNotificationsReadInput,
  type RecheckCycleDisputeInput,
  type RecheckCycleDisputeResult,
  type RecordContactAttemptInput,
  type RejectPmHandoffInput,
  type RejectPmHandoffResult,
  type ResolveAttributionDisputeInput,
  type ResolveReconcileInput,
  type RespondQldaAttributionDisputeInput,
  type RespondQldaAttributionDisputeResult,
  type SetCareCycleTagsInput,
  type UpdatePolicyInput,
  type UpsertAppointmentInput,
  type UpsertCampaignInput,
  type UpsertDispatchWeightInput,
  type UpsertFilterPresetInput,
  type UpsertTagInput,
} from "./crm-contract.ts";

export type CrmActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type CrmRepoResult<T = Record<string, unknown>> =
  | { ok: true; data: T }
  | { ok: false; code: CrmErrorCode };

export type CrmRpcCaller = (
  fn: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string; message?: string; details?: string } | null;
}>;

const KNOWN_SQL_ERROR_TOKENS: ReadonlyArray<readonly [string, CrmErrorCode]> = [
  ["IDEMPOTENCY_KEY_INVALID", "IDEMPOTENCY_KEY_INVALID"],
  ["IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT"],
  ["VERSION_CONFLICT", "VERSION_CONFLICT"],
  ["CAMPAIGN_CODE_CONFLICT", "CAMPAIGN_CODE_CONFLICT"],
  ["TAG_CODE_CONFLICT", "TAG_CODE_CONFLICT"],
  ["CYCLE_ALREADY_CLOSED", "CYCLE_ALREADY_CLOSED"],
  ["CYCLE_MUST_BE_ASSIGNED", "CYCLE_MUST_BE_ASSIGNED"],
  ["CONVERSION_NOT_PENDING_RECONCILE", "CONVERSION_NOT_PENDING_RECONCILE"],
  ["HANDOFF_NOT_PENDING", "HANDOFF_NOT_PENDING"],
  ["MISMATCH_NOT_PENDING", "MISMATCH_NOT_PENDING"],
  ["DISPUTE_OPEN_CANNOT_ACKNOWLEDGE", "DISPUTE_OPEN_CANNOT_ACKNOWLEDGE"],
  ["ENTRY_NOT_ELIGIBLE", "ENTRY_NOT_ELIGIBLE"],
  ["ENTRY_ALREADY_CONFIRMED", "ENTRY_ALREADY_CONFIRMED"],
  ["DISPUTE_ALREADY_OPEN", "DISPUTE_ALREADY_OPEN"],
  ["DISPUTE_NOT_OPEN", "DISPUTE_NOT_OPEN"],
  ["DISPUTE_QLDA_ALREADY_RESPONDED", "DISPUTE_QLDA_ALREADY_RESPONDED"],
  ["DISPUTE_REQUIRES_STEP4_HANDOFF", "DISPUTE_REQUIRES_STEP4_HANDOFF"],
  ["CONTACT_ALREADY_LINKED_TO_OTHER_WORKER", "CONTACT_ALREADY_LINKED_TO_OTHER_WORKER"],
  ["WORKER_ALREADY_LINKED_TO_OTHER_CONTACT", "WORKER_ALREADY_LINKED_TO_OTHER_CONTACT"],
  ["WORKER_IDENTITY_REVIEW_REQUIRED", "WORKER_IDENTITY_REVIEW_REQUIRED"],
  ["WORKER_IDENTITY_DUPLICATE_CCCD", "WORKER_IDENTITY_DUPLICATE_CCCD"],
  ["CARE_CYCLE_NOT_FOUND", "CARE_CYCLE_NOT_FOUND"],
  ["CONVERSION_NOT_FOUND", "CONVERSION_NOT_FOUND"],
  ["APPOINTMENT_NOT_FOUND", "APPOINTMENT_NOT_FOUND"],
  ["PRESET_NOT_FOUND", "PRESET_NOT_FOUND"],
  ["CAMPAIGN_NOT_FOUND", "CAMPAIGN_NOT_FOUND"],
  ["TAG_NOT_FOUND", "TAG_NOT_FOUND"],
  ["WORKER_NOT_FOUND", "WORKER_NOT_FOUND"],
  ["ENTRY_NOT_FOUND", "ENTRY_NOT_FOUND"],
  ["DISPUTE_NOT_FOUND", "DISPUTE_NOT_FOUND"],
  ["CRM_SELF_RECLAIM_FORBIDDEN", "CRM_SELF_RECLAIM_FORBIDDEN"],
  ["CRM_SELF_CLAIM_DISABLED", "CRM_SELF_CLAIM_DISABLED"],
  ["CRM_FORBIDDEN", "CRM_FORBIDDEN"],
  ["CRM_TARGET_USER_INVALID", "CRM_TARGET_USER_INVALID"],
  ["SYSTEM_TAG_CODE_IMMUTABLE", "SYSTEM_TAG_CODE_IMMUTABLE"],
  ["WORKER_CCCD_12_INVALID", "WORKER_CCCD_12_INVALID"],
  ["WORKER_DISPLAY_NAME_INVALID", "WORKER_DISPLAY_NAME_INVALID"],
  ["TARGET_PROJECT_REQUIRED", "TARGET_PROJECT_REQUIRED"],
  ["CRM_VALIDATION_ERROR", "CRM_VALIDATION_ERROR"],
];

export function mapCrmRpcError(error: {
  code?: string | null;
  message?: string | null;
}): CrmErrorCode {
  const message = (error.message ?? "").trim();
  const sqlstate = (error.code ?? "").trim();

  if (
    sqlstate === "42501" ||
    message.includes("Direct entry actor mapping is not active")
  ) {
    return "ACTOR_NOT_AVAILABLE";
  }

  for (const [token, mapped] of KNOWN_SQL_ERROR_TOKENS) {
    if (message.includes(token)) {
      return mapped;
    }
  }

  if (sqlstate === "PT400" || sqlstate === "22023") {
    return "CRM_VALIDATION_ERROR";
  }
  if (sqlstate === "PT403") {
    return "CRM_FORBIDDEN";
  }
  if (sqlstate === "P0002") {
    return "CRM_NOT_FOUND";
  }
  if (sqlstate === "PT409" || sqlstate === "40001" || sqlstate === "23505") {
    return "CRM_CONFLICT";
  }
  return "CRM_UNAVAILABLE";
}

function defaultServiceRpc(): CrmRpcCaller {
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

async function callCrmRpc<T>(
  rpc: CrmRpcCaller,
  fn: string,
  args: Record<string, unknown>,
): Promise<CrmRepoResult<T>> {
  try {
    const { data, error } = await rpc(fn, args);
    if (error) {
      return { ok: false, code: mapCrmRpcError(error) };
    }
    if (data === null || data === undefined) {
      return { ok: false, code: "CRM_UNAVAILABLE" };
    }
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, code: "CRM_UNAVAILABLE" };
  }
}

export type CrmRepository = {
  getActorAccess(input: CrmActorRef): Promise<CrmRepoResult<CrmAccess>>;
  getCatalogs(input: CrmActorRef): Promise<CrmRepoResult<CrmCatalogs>>;
  getTodayWorkspace(input: CrmActorRef): Promise<CrmRepoResult<CrmTodayWorkspace>>;
  listCareCycles(
    input: CrmActorRef & ListCareCyclesQuery,
  ): Promise<
    CrmRepoResult<{
      items: CrmCareCycleItem[];
      pagination: CrmPagination;
      pool_counts?: CrmPoolCounts;
    }>
  >;
  createManualLead(
    input: CrmActorRef & CreateManualLeadInput,
  ): Promise<CrmRepoResult<Record<string, unknown>>>;
  checkPhoneLive(
    input: CrmActorRef & { phone: string },
  ): Promise<CrmRepoResult<CrmPhoneCheckResult>>;
  assignOrClaimCycles(
    input: CrmActorRef & AssignOrClaimCyclesInput,
  ): Promise<CrmRepoResult<Record<string, unknown>>>;
  cleanupPoolByStandardRules(
    input: CrmActorRef & CleanupStandardPoolInput,
  ): Promise<CrmRepoResult<CrmCleanupStandardPoolResult>>;
  auditReturnedToWorkLeads(
    input: CrmActorRef & AuditReturnedToWorkInput,
  ): Promise<CrmRepoResult<CrmAuditReturnedToWorkResult>>;
  manageStopCare(
    input: CrmActorRef & ManageStopCareInput,
  ): Promise<CrmRepoResult<ManageStopCareResult>>;
  setCareCycleTags(
    input: CrmActorRef & SetCareCycleTagsInput,
  ): Promise<CrmRepoResult<{ updated_count: number; care_cycle_ids: string[]; replayed?: boolean }>>;
  getCareCycleDetail(
    input: CrmActorRef & { care_cycle_id: string },
  ): Promise<CrmRepoResult<CrmCareCycleDetail>>;
  recordContactAttempt(
    input: CrmActorRef & RecordContactAttemptInput,
  ): Promise<CrmRepoResult<Record<string, unknown>>>;
  upsertAppointment(
    input: CrmActorRef & UpsertAppointmentInput,
  ): Promise<CrmRepoResult<Record<string, unknown>>>;
  convertTier1ByCccd(
    input: CrmActorRef & ConvertTier1ByCccdInput,
  ): Promise<CrmRepoResult<CrmTier1CccdConvertResult>>;
  listOffboardingCandidates(
    input: CrmActorRef & ListOffboardingQuery,
  ): Promise<CrmRepoResult<CrmOffboardingListResponse>>;
  enqueueOffboardingCandidates(
    input: CrmActorRef & EnqueueOffboardingInput,
  ): Promise<CrmRepoResult<Record<string, unknown>>>;
  listReconcileQueue(
    input: CrmActorRef & { status: CrmReconcileStatus; page: number; page_size: number },
  ): Promise<CrmRepoResult<{ items: CrmReconcileItem[]; pagination: CrmPagination }>>;
  resolveReconcileConversion(
    input: CrmActorRef & ResolveReconcileInput,
  ): Promise<CrmRepoResult<Record<string, unknown>>>;
  getPolicyAndPresets(input: CrmActorRef): Promise<CrmRepoResult<CrmPolicyAndPresets>>;
  updatePolicySettings(
    input: CrmActorRef & UpdatePolicyInput,
  ): Promise<CrmRepoResult<{ policy: CrmPolicySettings; replayed?: boolean }>>;
  upsertFilterPreset(
    input: CrmActorRef & UpsertFilterPresetInput,
  ): Promise<CrmRepoResult<Record<string, unknown>>>;
  deleteFilterPreset(
    input: CrmActorRef & { preset_id: string; expected_version: number; idempotency_key: string },
  ): Promise<CrmRepoResult<Record<string, unknown>>>;
  listCampaigns(
    input: CrmActorRef & { include_inactive: boolean; search: string | null },
  ): Promise<CrmRepoResult<{ items: CrmCampaignItem[] }>>;
  upsertCampaign(
    input: CrmActorRef & UpsertCampaignInput,
  ): Promise<CrmRepoResult<CrmCampaignItem & { replayed?: boolean }>>;
  listTags(
    input: CrmActorRef & { include_inactive: boolean },
  ): Promise<CrmRepoResult<{ items: CrmTag[] }>>;
  upsertTag(
    input: CrmActorRef & UpsertTagInput,
  ): Promise<CrmRepoResult<{ tag: CrmTag; replayed?: boolean }>>;
  getAnalyticsSummary(
    input: CrmActorRef & AnalyticsSummaryQuery,
  ): Promise<CrmRepoResult<CrmAnalyticsSummary>>;
  listDispatchWeights(
    input: CrmActorRef,
  ): Promise<CrmRepoResult<CrmDispatchWeightsResponse>>;
  upsertDispatchWeight(
    input: CrmActorRef & UpsertDispatchWeightInput,
  ): Promise<CrmRepoResult<CrmUpsertDispatchWeightResult>>;
  listBranchLeaderScopes?(
    input: CrmActorRef,
  ): Promise<CrmRepoResult<CrmBranchLeaderScopesResponse>>;
  setBranchLeaderScopes?(
    input: CrmActorRef & SetBranchLeaderScopesInput,
  ): Promise<CrmRepoResult<Record<string, unknown>>>;
  transferCyclesToBranch?(
    input: CrmActorRef & CrmTransferBranchInput,
  ): Promise<CrmRepoResult<CrmTransferBranchResult>>;
  reclaimExpiredPriorityCyclesInternal(
    input: { limit: number },
  ): Promise<CrmRepoResult<CrmPriorityReclaimCronResult>>;
  listNotifications(
    input: CrmActorRef & { limit: number },
  ): Promise<CrmRepoResult<CrmNotificationsListResponse>>;
  markNotificationsRead(
    input: CrmActorRef & MarkNotificationsReadInput,
  ): Promise<CrmRepoResult<CrmMarkNotificationsReadResult>>;
  lookupEntriesForDispute(
    input: CrmActorRef & LookupEntriesForDisputeInput,
  ): Promise<CrmRepoResult<CrmDisputeLookupResponse>>;
  listAttributionDisputes(
    input: CrmActorRef & ListAttributionDisputesQuery,
  ): Promise<CrmRepoResult<CrmAttributionDisputeListResponse>>;
  createAttributionDispute(
    input: CrmActorRef & CreateAttributionDisputeInput,
  ): Promise<CrmRepoResult<CrmCreateAttributionDisputeResult>>;
  resolveAttributionDispute(
    input: CrmActorRef & ResolveAttributionDisputeInput,
  ): Promise<CrmRepoResult<CrmResolveAttributionDisputeResult>>;
  listPmPendingHandoffs(
    input: CrmActorRef & ListPmPendingHandoffsQuery,
  ): Promise<CrmRepoResult<CrmPmPendingHandoffsListResponse>>;
  rejectPmHandoff(
    input: CrmActorRef & RejectPmHandoffInput,
  ): Promise<CrmRepoResult<RejectPmHandoffResult>>;
  acknowledgeIntakeMismatch(
    input: CrmActorRef & AcknowledgeIntakeMismatchInput,
  ): Promise<CrmRepoResult<AcknowledgeIntakeMismatchResult>>;
  recheckCycleDisputeStatus(
    input: CrmActorRef & RecheckCycleDisputeInput,
  ): Promise<CrmRepoResult<RecheckCycleDisputeResult>>;
  respondQldaAttributionDispute(
    input: CrmActorRef & RespondQldaAttributionDisputeInput,
  ): Promise<CrmRepoResult<RespondQldaAttributionDisputeResult>>;
};

export function createCrmRepository(
  rpc: CrmRpcCaller = defaultServiceRpc(),
): CrmRepository {
  return {
    async getActorAccess(input) {
      const outcome = await callCrmRpc<unknown>(rpc, "crm_resolve_actor_access", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
      });
      if (!outcome.ok) return outcome;
      const parsed = crmAccessSchema.safeParse(outcome.data);
      if (!parsed.success) return { ok: false, code: "CRM_UNAVAILABLE" };
      return { ok: true, data: parsed.data };
    },

    getCatalogs(input) {
      return callCrmRpc(rpc, "crm_get_reference_catalogs_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
      });
    },

    getTodayWorkspace(input) {
      return callCrmRpc(rpc, "crm_get_today_workspace_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
      });
    },

    listCareCycles(input) {
      return callCrmRpc(rpc, "crm_list_care_cycles_v5", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_queue_state: input.queue_state,
        p_stage: input.stage,
        p_source_channel: input.source_channel,
        p_assigned_app_user_id: input.assigned_app_user_id,
        p_target_project_id: input.target_project_id,
        p_target_industrial_park_id: input.target_industrial_park_id,
        p_campaign_id: input.campaign_id,
        p_search: input.search,
        p_only_overdue: input.only_overdue,
        p_only_new_inbound: input.only_new_inbound,
        p_only_reapplied_dnc: input.only_reapplied_dnc,
        p_page: input.page,
        p_page_size: input.page_size,
        p_tag_ids: input.tag_ids,
        p_schedule_filter: input.schedule_filter,
        p_pool_bucket: input.pool_bucket,
        p_pool_view: input.pool_view,
        p_offboarding_origin_kind: input.offboarding_origin_kind,
        p_min_off_days: input.min_off_days,
        p_only_with_phone: input.only_with_phone,
        p_only_stop_care_proposed: input.only_stop_care_proposed,
        p_stop_care_reason_code: input.stop_care_reason_code,
        p_source_branch_id: input.source_branch_id ?? null,
        p_source_channel_account_id: input.source_channel_account_id ?? null,
      });
    },

    createManualLead(input) {
      return callCrmRpc(rpc, "crm_create_manual_lead_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_full_name: input.full_name,
        p_phone: input.phone,
        p_source_channel: input.source_channel,
        p_campaign_id: input.campaign_id,
        p_desired_project_id: input.desired_project_id,
        p_desired_industrial_park_id: input.desired_industrial_park_id,
        p_desired_province_id: input.desired_province_id,
        p_area_text: input.area_text,
        p_demand_note: input.demand_note,
        p_birth_year: input.birth_year,
        p_gender: input.gender,
        p_assign_to_self: input.assign_to_self,
        p_is_shared_phone: input.is_shared_phone,
        p_idempotency_key: input.idempotency_key,
      });
    },

    checkPhoneLive(input) {
      return callCrmRpc(rpc, "crm_check_phone_live_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_phone: input.phone,
      });
    },

    assignOrClaimCycles(input) {
      return callCrmRpc(rpc, "crm_assign_or_claim_cycles_v3", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_action: input.action,
        p_care_cycle_ids: input.care_cycle_ids,
        p_target_app_user_id: input.target_app_user_id,
        p_claim_count: input.claim_count,
        p_reason: input.reason,
        p_idempotency_key: input.idempotency_key,
        p_pool_bucket: input.pool_bucket,
        p_source_channel: input.source_channel,
        p_offboarding_origin_kind: input.offboarding_origin_kind,
        p_project_id: input.project_id,
        p_industrial_park_id: input.industrial_park_id,
        p_min_off_days: input.min_off_days,
        p_only_with_phone: input.only_with_phone,
        p_search: input.search,
      });
    },

    manageStopCare(input) {
      return callCrmRpc(rpc, "crm_manage_stop_care_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_action: input.action,
        p_care_cycle_ids: input.care_cycle_ids,
        p_reason_code: input.reason_code,
        p_note: input.note,
        p_idempotency_key: input.idempotency_key,
      });
    },

    cleanupPoolByStandardRules(input) {
      return callCrmRpc(rpc, "crm_cleanup_pool_by_standard_rules_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_dry_run: input.dry_run,
        p_dispatch_residual_to_telesale: input.dispatch_residual_to_telesale,
        p_archive_no_phone: input.archive_no_phone,
        p_batch_limit: input.batch_limit,
        p_idempotency_key: input.idempotency_key,
        p_pool_bucket: input.pool_bucket,
        p_source_channel: input.source_channel,
        p_offboarding_origin_kind: input.offboarding_origin_kind,
        p_project_id: input.project_id,
        p_industrial_park_id: input.industrial_park_id,
        p_min_off_days: input.min_off_days,
        p_search: input.search,
      });
    },

    auditReturnedToWorkLeads(input) {
      return callCrmRpc(rpc, "crm_audit_returned_to_work_leads_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_dry_run: input.dry_run,
        p_include_common_pool: input.include_common_pool,
        p_include_vendor_pool: input.include_vendor_pool,
        p_include_assigned_unworked: input.include_assigned_unworked,
        p_include_assigned_worked: input.include_assigned_worked,
        p_include_phone_match: input.include_phone_match,
        p_batch_limit: input.batch_limit,
        p_idempotency_key: input.idempotency_key,
      });
    },

    setCareCycleTags(input) {
      return callCrmRpc(rpc, "crm_set_care_cycle_tags_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_care_cycle_ids: input.care_cycle_ids,
        p_tag_ids: input.tag_ids,
        p_mode: input.mode,
        p_idempotency_key: input.idempotency_key,
      });
    },

    getCareCycleDetail(input) {
      return callCrmRpc(rpc, "crm_get_care_cycle_detail_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_care_cycle_id: input.care_cycle_id,
      });
    },

    recordContactAttempt(input) {
      return callCrmRpc(rpc, "crm_record_contact_attempt_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_care_cycle_id: input.care_cycle_id,
        p_expected_version: input.expected_version,
        p_channel: input.channel,
        p_direction: input.direction,
        p_outcome_code: input.outcome_code,
        p_is_meaningful_two_way: input.is_meaningful_two_way,
        p_summary_note: input.summary_note,
        p_next_action_due_at: input.next_action_due_at,
        p_new_stage: input.new_stage,
        p_close_reason_code: input.close_reason_code,
        p_close_note: input.close_note,
        p_mark_do_not_contact: input.mark_do_not_contact,
        p_dnc_reason: input.dnc_reason,
        p_idempotency_key: input.idempotency_key,
      });
    },

    upsertAppointment(input) {
      return callCrmRpc(rpc, "crm_upsert_appointment_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_care_cycle_id: input.care_cycle_id,
        p_appointment_id: input.appointment_id,
        p_expected_version: input.expected_version,
        p_appointment_kind: input.appointment_kind,
        p_status: input.status,
        p_scheduled_at: input.scheduled_at,
        p_target_project_id: input.target_project_id,
        p_target_industrial_park_id: input.target_industrial_park_id,
        p_handoff_phone: input.handoff_phone,
        p_note: input.note,
        p_idempotency_key: input.idempotency_key,
      });
    },

    convertTier1ByCccd(input) {
      return callCrmRpc(rpc, "crm_convert_tier1_by_cccd_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_care_cycle_id: input.care_cycle_id,
        p_cccd: input.cccd,
        p_display_name: input.display_name,
        p_date_of_birth: input.date_of_birth,
        p_gender: input.gender,
        p_phone: input.phone,
        p_address: input.address,
        p_target_project_id: input.target_project_id,
        p_note: input.note,
        p_idempotency_key: input.idempotency_key,
      });
    },

    listOffboardingCandidates(input) {
      return callCrmRpc(rpc, "crm_list_offboarding_candidates_v3", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_min_off_days: input.min_off_days,
        p_recare_cooldown_days: input.recare_cooldown_days,
        p_excluded_keywords: input.excluded_keywords,
        p_project_id: input.project_id,
        p_industrial_park_id: input.industrial_park_id,
        p_search: input.search,
        p_page: input.page,
        p_page_size: input.page_size,
        p_origin_kind: input.origin_kind,
        p_only_with_phone: input.only_with_phone,
      });
    },

    enqueueOffboardingCandidates(input) {
      return callCrmRpc(rpc, "crm_enqueue_offboarding_candidates_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_entry_ids: input.entry_ids,
        p_assign_to_self: input.assign_to_self,
        p_target_project_id: input.target_project_id,
        p_target_industrial_park_id: input.target_industrial_park_id,
        p_campaign_id: input.campaign_id,
        p_idempotency_key: input.idempotency_key,
      });
    },

    listReconcileQueue(input) {
      return callCrmRpc(rpc, "crm_list_reconcile_queue_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_status: input.status,
        p_page: input.page,
        p_page_size: input.page_size,
      });
    },

    resolveReconcileConversion(input) {
      return callCrmRpc(rpc, "crm_resolve_reconcile_conversion_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_conversion_id: input.conversion_id,
        p_expected_version: input.expected_version,
        p_decision: input.decision,
        p_reason: input.reason,
        p_entry_id: input.entry_id,
        p_idempotency_key: input.idempotency_key,
      });
    },

    getPolicyAndPresets(input) {
      return callCrmRpc(rpc, "crm_get_policy_and_presets_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
      });
    },

    updatePolicySettings(input) {
      return callCrmRpc(rpc, "crm_update_policy_settings_v3", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_expected_version: input.expected_version,
        p_lead_protection_window_days: input.lead_protection_window_days,
        p_appointment_protection_grace_days: input.appointment_protection_grace_days,
        p_handoff_auto_match_days: input.handoff_auto_match_days,
        p_unworked_reclaim_hours: input.unworked_reclaim_hours,
        p_default_offboarding_cooldown_days: input.default_offboarding_cooldown_days,
        p_recare_cooldown_after_closed_cycle_days: input.recare_cooldown_after_closed_cycle_days,
        p_excluded_leave_reason_keywords: input.excluded_leave_reason_keywords,
        p_allow_agent_self_claim_queue: input.allow_agent_self_claim_queue,
        p_reason: input.reason,
        p_idempotency_key: input.idempotency_key,
        p_auto_assign_offboarding_to_recruiter: input.auto_assign_offboarding_to_recruiter,
        p_recruiter_offboarding_priority_days: input.recruiter_offboarding_priority_days,
        p_auto_assign_web_lead_to_pm: input.auto_assign_web_lead_to_pm,
        p_web_lead_pm_priority_days: input.web_lead_pm_priority_days,
        p_auto_weighted_dispatch_enabled: input.auto_weighted_dispatch_enabled,
        p_auto_assign_vendor_offboarding_to_pm:
          input.auto_assign_vendor_offboarding_to_pm ?? null,
        p_vendor_offboarding_pm_priority_days:
          input.vendor_offboarding_pm_priority_days ?? null,
        p_vendor_offboarding_pm_daily_cap:
          input.vendor_offboarding_pm_daily_cap ?? null,
        p_auto_assign_ads_lead_to_telesale:
          input.auto_assign_ads_lead_to_telesale ?? null,
      });
    },

    upsertFilterPreset(input) {
      return callCrmRpc(rpc, "crm_upsert_filter_preset_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_preset_id: input.preset_id,
        p_expected_version: input.expected_version,
        p_name: input.name,
        p_scope_kind: input.scope_kind,
        p_filter_payload: input.filter_payload,
        p_idempotency_key: input.idempotency_key,
      });
    },

    deleteFilterPreset(input) {
      return callCrmRpc(rpc, "crm_delete_filter_preset_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_preset_id: input.preset_id,
        p_expected_version: input.expected_version,
        p_idempotency_key: input.idempotency_key,
      });
    },

    listCampaigns(input) {
      return callCrmRpc(rpc, "crm_list_campaigns_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_include_inactive: input.include_inactive,
        p_search: input.search,
      });
    },

    upsertCampaign(input) {
      return callCrmRpc(rpc, "crm_upsert_campaign_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_campaign_id: input.campaign_id,
        p_expected_version: input.expected_version,
        p_code: input.code,
        p_name: input.name,
        p_channel_hint: input.channel_hint,
        p_target_project_id: input.target_project_id,
        p_target_industrial_park_id: input.target_industrial_park_id,
        p_manager_app_user_id: input.manager_app_user_id,
        p_active: input.active,
        p_idempotency_key: input.idempotency_key,
      });
    },

    listTags(input) {
      return callCrmRpc(rpc, "crm_list_tags_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_include_inactive: input.include_inactive,
      });
    },

    upsertTag(input) {
      return callCrmRpc(rpc, "crm_upsert_tag_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_tag_id: input.tag_id,
        p_expected_version: input.expected_version,
        p_code: input.code,
        p_label: input.label,
        p_color_key: input.color_key,
        p_stage_hint: input.stage_hint,
        p_sort_order: input.sort_order,
        p_active: input.active,
        p_idempotency_key: input.idempotency_key,
      });
    },

    getAnalyticsSummary(input) {
      return callCrmRpc(rpc, "crm_get_analytics_summary_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_date_from: input.date_from,
        p_date_to: input.date_to,
        p_source_channel: input.source_channel,
        p_campaign_id: input.campaign_id,
        p_project_id: input.project_id,
      });
    },

    listDispatchWeights(input) {
      return callCrmRpc(rpc, "crm_list_dispatch_weights_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
      });
    },

    upsertDispatchWeight(input) {
      return callCrmRpc(rpc, "crm_upsert_dispatch_weight_v2", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_target_app_user_id: input.target_app_user_id,
        p_allocation_weight: input.allocation_weight,
        p_auto_dispatch_enabled: input.auto_dispatch_enabled,
        p_max_open_assigned: input.max_open_assigned,
        p_note: input.note,
        p_expected_version: input.expected_version,
        p_idempotency_key: input.idempotency_key,
        p_is_telesale: input.is_telesale ?? null,
      });
    },

    reclaimExpiredPriorityCyclesInternal(input) {
      return callCrmRpc(rpc, "crm_reclaim_expired_priority_cycles_internal_v1", {
        p_limit: input.limit,
      });
    },

    listNotifications(input) {
      return callCrmRpc(rpc, "crm_list_notifications_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_limit: input.limit,
      });
    },

    markNotificationsRead(input) {
      return callCrmRpc(rpc, "crm_mark_notifications_read_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_notification_ids: input.notification_ids,
        p_mark_all: input.mark_all,
      });
    },

    lookupEntriesForDispute(input) {
      return callCrmRpc(rpc, "crm_lookup_entries_for_dispute_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_phone_or_cccd: input.phone_or_cccd,
        p_care_cycle_id: input.care_cycle_id,
      });
    },

    listAttributionDisputes(input) {
      return callCrmRpc(rpc, "crm_list_attribution_disputes_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_status: input.status,
        p_page: input.page,
        p_page_size: input.page_size,
      });
    },

    createAttributionDispute(input) {
      return callCrmRpc(rpc, "crm_create_attribution_dispute_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_entry_id: input.entry_id,
        p_reason: input.reason,
        p_care_cycle_id: input.care_cycle_id,
        p_idempotency_key: input.idempotency_key,
      });
    },

    resolveAttributionDispute(input) {
      return callCrmRpc(rpc, "crm_resolve_attribution_dispute_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_dispute_id: input.dispute_id,
        p_expected_version: input.expected_version,
        p_decision: input.decision,
        p_resolution_note: input.resolution_note,
        p_idempotency_key: input.idempotency_key,
      });
    },

    listPmPendingHandoffs(input) {
      return callCrmRpc(rpc, "crm_list_pm_pending_handoffs_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_project_id: input.project_id,
      });
    },

    rejectPmHandoff(input) {
      return callCrmRpc(rpc, "crm_reject_pm_handoff_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_conversion_id: input.conversion_id,
        p_reason: input.reason,
        p_idempotency_key: input.idempotency_key,
      });
    },

    acknowledgeIntakeMismatch(input) {
      return callCrmRpc(rpc, "crm_acknowledge_intake_mismatch_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_care_cycle_id: input.care_cycle_id,
        p_note: input.note,
        p_idempotency_key: input.idempotency_key,
      });
    },

    recheckCycleDisputeStatus(input) {
      return callCrmRpc(rpc, "crm_recheck_cycle_dispute_status_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_care_cycle_id: input.care_cycle_id,
        p_idempotency_key: input.idempotency_key,
      });
    },

    respondQldaAttributionDispute(input) {
      return callCrmRpc(rpc, "crm_respond_qlda_attribution_dispute_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_dispute_id: input.dispute_id,
        p_decision: input.decision,
        p_note: input.note,
        p_idempotency_key: input.idempotency_key,
      });
    },

    listBranchLeaderScopes(input) {
      return callCrmRpc(rpc, "crm_list_branch_leader_scopes_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
      });
    },

    setBranchLeaderScopes(input) {
      return callCrmRpc(rpc, "crm_set_branch_leader_scopes_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_target_app_user_id: input.target_app_user_id,
        p_branch_ids: input.branch_ids,
        p_idempotency_key: input.idempotency_key,
      });
    },

    transferCyclesToBranch(input) {
      return callCrmRpc(rpc, "crm_transfer_cycles_to_branch_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_care_cycle_ids: input.care_cycle_ids,
        p_target_branch_id: input.target_branch_id,
        p_reason: input.reason,
        p_idempotency_key: input.idempotency_key,
      });
    },
  };
}
