import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import type {
  AudienceEstimateDto,
  CreateCampaignInput,
  DeleteWorkerPushDeviceInput,
  HotJobPickerItemDto,
  PublicNotificationFeedResponse,
  UpdateCampaignInput,
  UpsertWorkerPushDeviceInput,
  WorkerAppPushDeviceDto,
  WorkerInboxResponse,
  WorkerNotifApnsEnv,
  WorkerNotifErrorCode,
  WorkerNotifFilterOptionsDto,
  WorkerNotifPlatform,
  WorkerNotifTargetAudience,
  WorkerNotificationCampaignDto,
  WorkerNotificationCampaignSummary,
  WorkerPersonalEventType,
} from "./contract.ts";

export type RepoResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: WorkerNotifErrorCode };

export type DeliveryChunkDevice = {
  delivery_id: string;
  device_registration_id: string;
  platform: WorkerNotifPlatform;
  device_id: string;
  push_token: string;
  apns_environment: WorkerNotifApnsEnv;
};

export type PersonalPushTarget = {
  notification_id: string;
  event_type: WorkerPersonalEventType;
  title: string;
  body: string;
  deep_link_path: string;
  unread_count: number;
  device_registration_id: string;
  platform: WorkerNotifPlatform;
  device_id: string;
  push_token: string;
  apns_environment: WorkerNotifApnsEnv;
};

export type TestDeviceRow = {
  device_registration_id: string;
  platform: WorkerNotifPlatform;
  device_id: string;
  push_token: string;
  apns_environment: WorkerNotifApnsEnv;
};

export type WorkerNotificationsRepository = {
  upsertDevice(
    input: UpsertWorkerPushDeviceInput & { auth_subject: string | null },
  ): Promise<RepoResult<WorkerAppPushDeviceDto>>;
  deleteDevice(
    input: DeleteWorkerPushDeviceInput,
  ): Promise<RepoResult<{ updated: boolean; keep_guest: boolean; platform: WorkerNotifPlatform; device_id: string }>>;
  deactivateTokens(tokens: string[]): Promise<RepoResult<number>>;
  listPublicFeed(input: {
    province_id?: string | null;
    province_code?: string | null;
    category?: string | null;
    limit?: number;
    offset?: number;
  }): Promise<RepoResult<PublicNotificationFeedResponse>>;
  trackOpen(input: {
    campaign_id: string;
    device_id: string;
  }): Promise<RepoResult<{ campaign_id: string; tracked: boolean; open_count: number }>>;
  trackApply(input: {
    campaign_id: string;
    application_id: string;
  }): Promise<RepoResult<{ tracked: boolean; apply_count?: number }>>;
  listWorkerInbox(input: {
    auth_subject: string;
    unread_only?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<RepoResult<WorkerInboxResponse>>;
  markRead(input: {
    auth_subject: string;
    notification_id: string;
  }): Promise<RepoResult<{ notification_id: string; read_at: string; unread_count: number }>>;
  markAllRead(input: {
    auth_subject: string;
  }): Promise<RepoResult<{ marked_count: number; unread_count: number; read_at: string }>>;
  adminListCampaigns(input: {
    auth_subject: string;
    app_user_id: string;
    q?: string | null;
    status?: string | null;
    category?: string | null;
    limit?: number;
    offset?: number;
  }): Promise<
    RepoResult<{
      items: WorkerNotificationCampaignDto[];
      summary: WorkerNotificationCampaignSummary;
      total: number;
      limit: number;
      offset: number;
    }>
  >;
  adminGetCampaign(input: {
    auth_subject: string;
    app_user_id: string;
    campaign_id: string;
  }): Promise<RepoResult<WorkerNotificationCampaignDto>>;
  adminCreateCampaign(input: {
    auth_subject: string;
    app_user_id: string;
    payload: CreateCampaignInput;
  }): Promise<RepoResult<{ replayed: boolean; campaign: WorkerNotificationCampaignDto }>>;
  adminUpdateCampaign(input: {
    auth_subject: string;
    app_user_id: string;
    campaign_id: string;
    payload: UpdateCampaignInput;
  }): Promise<RepoResult<WorkerNotificationCampaignDto>>;
  adminEstimateAudience(input: {
    auth_subject: string;
    app_user_id: string;
    target_audience: WorkerNotifTargetAudience;
  }): Promise<RepoResult<AudienceEstimateDto>>;
  adminPublishCampaign(input: {
    auth_subject: string;
    app_user_id: string;
    campaign_id: string;
    expected_version: number;
    scheduled_at: string | null;
  }): Promise<
    RepoResult<{
      mode: "SCHEDULED" | "SENDING" | "SENT_ZERO_TARGETS";
      enqueued_count: number;
      skipped_cap_count: number;
      campaign: WorkerNotificationCampaignDto;
    }>
  >;
  adminCancelCampaign(input: {
    auth_subject: string;
    app_user_id: string;
    campaign_id: string;
    expected_version: number;
  }): Promise<RepoResult<WorkerNotificationCampaignDto>>;
  adminSearchHotJobs(input: {
    auth_subject: string;
    app_user_id: string;
    q?: string | null;
    province_id?: string | null;
    limit?: number;
  }): Promise<RepoResult<{ items: HotJobPickerItemDto[] }>>;
  adminListFilterOptions(input: {
    auth_subject: string;
    app_user_id: string;
  }): Promise<RepoResult<WorkerNotifFilterOptionsDto>>;
  listTestDevices(input: {
    auth_subject: string;
    app_user_id: string;
    device_id?: string | null;
  }): Promise<RepoResult<{ devices: TestDeviceRow[] }>>;
  claimDeliveryChunk(input: {
    campaign_id: string;
    chunk_size?: number;
  }): Promise<
    RepoResult<{
      campaign: WorkerNotificationCampaignDto;
      deliveries: DeliveryChunkDevice[];
      remaining_pending: number;
    }>
  >;
  recordDeliveryResults(input: {
    campaign_id: string;
    results: Array<{
      delivery_id: string;
      status: "SENT" | "FAILED" | "INVALID_TOKEN";
      provider_status?: number | null;
      error_reason?: string | null;
      push_token?: string | null;
    }>;
    finalize_if_done?: boolean;
  }): Promise<
    RepoResult<{
      remaining_pending: number;
      sent_count: number;
      failed_count: number;
      deactivated_tokens: number;
      campaign: WorkerNotificationCampaignDto;
    }>
  >;
  createPersonalNotifications(
    items: Array<{
      worker_account_id?: string | null;
      worker_id?: string | null;
      event_type: WorkerPersonalEventType;
      title: string;
      body: string;
      deep_link_path: string;
      metadata?: Record<string, unknown>;
      dedupe_key?: string | null;
    }>,
  ): Promise<RepoResult<{ created_count: number; targets: PersonalPushTarget[] }>>;
  resolveEventRecipients(input: {
    event_kind:
      | "WORKDAY_BATCH_PUBLISHED"
      | "PAYSLIP_BATCH_PUBLISHED"
      | "PAYSLIP_BATCH_PAID"
      | "SALARY_ADVANCE_EVENT"
      | "COMPLAINT_EVENT"
      | "WORKDAY_DISPUTE_EVENT"
      | "REFERRAL_EVENT"
      | "APPLICATION_EVENT"
      | "CRM_APPOINTMENT_EVENT";
    ref_id: string;
  }): Promise<
    RepoResult<{
      recipients: Array<{ worker_account_id?: string | null; worker_id?: string | null }>;
      context: Record<string, unknown>;
    }>
  >;
  claimDueScheduledCampaigns(limit?: number): Promise<RepoResult<{ claimed_campaign_ids: string[] }>>;
};

function mapRpcError(error: { code?: string; message?: string } | null): WorkerNotifErrorCode {
  const msg = typeof error?.message === "string" ? error.message : "";
  const code = typeof error?.code === "string" ? error.code : "";

  if (msg.includes("WORKER_NOTIF_FORBIDDEN")) return "WORKER_NOTIF_FORBIDDEN";
  if (msg.includes("WORKER_PORTAL_FORBIDDEN") || code === "42501") return "WORKER_FORBIDDEN";
  if (msg.includes("WORKER_NOTIF_NOT_FOUND") || code === "P0002") return "WORKER_NOTIF_NOT_FOUND";
  if (msg.includes("WORKER_NOTIF_VERSION_CONFLICT")) return "WORKER_NOTIF_VERSION_CONFLICT";
  if (msg.includes("WORKER_NOTIF_STATE_CONFLICT") || code === "PT409") return "WORKER_NOTIF_STATE_CONFLICT";
  if (msg.includes("WORKER_NOTIF_INVALID_DEEP_LINK")) return "WORKER_NOTIF_INVALID_DEEP_LINK";
  if (msg.includes("WORKER_NOTIF_INVALID_IDEMPOTENCY")) return "WORKER_NOTIF_INVALID_IDEMPOTENCY";
  if (msg.includes("WORKER_NOTIF_INVALID_INPUT") || code === "22023") return "WORKER_NOTIF_INVALID_INPUT";
  return "WORKER_NOTIF_UNAVAILABLE";
}

export function createWorkerNotificationsRepository(): WorkerNotificationsRepository {
  async function callRpc<T>(
    name: string,
    args: Record<string, unknown>,
  ): Promise<RepoResult<T>> {
    try {
      const client = createServiceSupabaseClient({
        fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }),
      });
      const { data, error } = await client.rpc(name, args);
      if (error) {
        return { ok: false, code: mapRpcError(error) };
      }
      return { ok: true, data: data as T };
    } catch {
      return { ok: false, code: "WORKER_NOTIF_UNAVAILABLE" };
    }
  }

  return {
    upsertDevice: (input) =>
      callRpc("worker_notification_upsert_device_v1", {
        p_platform: input.platform,
        p_device_id: input.device_id,
        p_push_token: input.push_token,
        p_apns_environment: input.apns_environment,
        p_app_bundle_id: input.app_bundle_id,
        p_app_version: input.app_version,
        p_preferred_province_id: input.preferred_province_id,
        p_preferred_province_code: input.preferred_province_code,
        p_opt_in_promo: input.opt_in_promo ?? null,
        p_opt_in_personal: input.opt_in_personal ?? null,
        p_auth_subject: input.auth_subject,
      }),

    deleteDevice: (input) =>
      callRpc("worker_notification_delete_device_v1", {
        p_platform: input.platform,
        p_device_id: input.device_id,
        p_keep_guest: input.keep_guest,
      }),

    deactivateTokens: (tokens) =>
      callRpc("worker_notification_deactivate_tokens_internal_v1", {
        p_push_tokens: tokens,
      }),

    listPublicFeed: (input) =>
      callRpc("worker_notification_list_public_feed_v1", {
        p_province_id: input.province_id ?? null,
        p_province_code: input.province_code ?? null,
        p_category: input.category ?? null,
        p_limit: input.limit ?? 20,
        p_offset: input.offset ?? 0,
      }),

    trackOpen: (input) =>
      callRpc("worker_notification_track_open_v1", {
        p_campaign_id: input.campaign_id,
        p_device_id: input.device_id,
      }),

    trackApply: (input) =>
      callRpc("worker_notification_track_apply_v1", {
        p_campaign_id: input.campaign_id,
        p_application_id: input.application_id,
      }),

    listWorkerInbox: (input) =>
      callRpc("worker_notification_list_worker_inbox_v1", {
        p_auth_subject: input.auth_subject,
        p_unread_only: input.unread_only ?? false,
        p_limit: input.limit ?? 20,
        p_offset: input.offset ?? 0,
      }),

    markRead: (input) =>
      callRpc("worker_notification_mark_read_v1", {
        p_auth_subject: input.auth_subject,
        p_notification_id: input.notification_id,
      }),

    markAllRead: (input) =>
      callRpc("worker_notification_mark_all_read_v1", {
        p_auth_subject: input.auth_subject,
      }),

    adminListCampaigns: (input) =>
      callRpc("worker_notification_admin_list_campaigns_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_q: input.q ?? null,
        p_status: input.status ?? null,
        p_category: input.category ?? null,
        p_limit: input.limit ?? 20,
        p_offset: input.offset ?? 0,
      }),

    adminGetCampaign: (input) =>
      callRpc("worker_notification_admin_get_campaign_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_campaign_id: input.campaign_id,
      }),

    adminCreateCampaign: (input) =>
      callRpc("worker_notification_admin_create_campaign_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_payload: {
          title: input.payload.title,
          body: input.payload.body,
          category: input.payload.category,
          image_url: input.payload.image_url,
          cta_label: input.payload.cta_label,
          deep_link_path: input.payload.deep_link_path,
          linked_post_id: input.payload.linked_post_id,
          target_audience: input.payload.target_audience,
          scheduled_at: input.payload.scheduled_at,
          expires_at: input.payload.expires_at,
        },
        p_idempotency_key: input.payload.idempotency_key,
      }),

    adminUpdateCampaign: (input) =>
      callRpc("worker_notification_admin_update_campaign_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_campaign_id: input.campaign_id,
        p_expected_version: input.payload.expected_version,
        p_payload: input.payload,
      }),

    adminEstimateAudience: (input) =>
      callRpc("worker_notification_admin_estimate_audience_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_target_audience: input.target_audience,
      }),

    adminPublishCampaign: (input) =>
      callRpc("worker_notification_admin_publish_campaign_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_campaign_id: input.campaign_id,
        p_expected_version: input.expected_version,
        p_scheduled_at: input.scheduled_at,
      }),

    adminCancelCampaign: (input) =>
      callRpc("worker_notification_admin_cancel_campaign_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_campaign_id: input.campaign_id,
        p_expected_version: input.expected_version,
      }),

    adminSearchHotJobs: (input) =>
      callRpc("worker_notification_admin_search_hot_jobs_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_q: input.q ?? null,
        p_province_id: input.province_id ?? null,
        p_limit: input.limit ?? 20,
      }),

    adminListFilterOptions: (input) =>
      callRpc("worker_notification_admin_list_filter_options_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
      }),

    listTestDevices: (input) =>
      callRpc("worker_notification_list_test_devices_internal_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_device_id: input.device_id ?? null,
      }),

    claimDeliveryChunk: (input) =>
      callRpc("worker_notification_claim_delivery_chunk_internal_v1", {
        p_campaign_id: input.campaign_id,
        p_chunk_size: input.chunk_size ?? 500,
      }),

    recordDeliveryResults: (input) =>
      callRpc("worker_notification_record_delivery_results_internal_v1", {
        p_campaign_id: input.campaign_id,
        p_results: input.results,
        p_finalize_if_done: input.finalize_if_done ?? true,
      }),

    createPersonalNotifications: (items) =>
      callRpc("worker_notification_create_personal_internal_v1", {
        p_items: items,
      }),

    resolveEventRecipients: (input) =>
      callRpc("worker_notification_resolve_event_recipients_internal_v1", {
        p_event_kind: input.event_kind,
        p_ref_id: input.ref_id,
      }),

    claimDueScheduledCampaigns: (limit = 10) =>
      callRpc("worker_notification_claim_due_scheduled_campaigns_internal_v1", {
        p_limit: limit,
      }),
  };
}
