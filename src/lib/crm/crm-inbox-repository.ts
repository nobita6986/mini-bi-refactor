import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import { crmAccessSchema, type CrmAccess } from "./crm-contract.ts";
import {
  mapCrmRpcError,
  type CrmActorRef,
  type CrmRpcCaller,
} from "./crm-repository.ts";
import type {
  AssignConversationInput,
  AttachPhoneInput,
  CrmAssignConversationResult,
  CrmAttachPhoneResult,
  CrmChannelAccountListResponse,
  CrmChannelCredentialsInternalResponse,
  CrmChannelRoutingMode,
  CrmChannelTokenRefreshUpdateResult,
  CrmConversationContentType,
  CrmConversationDeliveryStatus,
  CrmConversationListResponse,
  CrmConversationThreadResponse,
  CrmInboxChannelKind,
  CrmInboxErrorCode,
  CrmPeekIdempotencyOperationName,
  CrmPeekIdempotencyResult,
  CrmQuickReplyListResponse,
  CrmRecordOutboundMessageResult,
  CrmUpsertChannelAccountResult,
  CrmWebhookIngestResult,
  ListConversationsQuery,
} from "./crm-inbox-contract.ts";

export type CrmInboxRepoResult<T = Record<string, unknown>> =
  | { ok: true; data: T }
  | { ok: false; code: CrmInboxErrorCode };

const INBOX_SQL_ERROR_TOKENS: ReadonlyArray<readonly [string, CrmInboxErrorCode]> = [
  ["CHANNEL_ACCOUNT_NOT_FOUND", "CHANNEL_ACCOUNT_NOT_FOUND"],
  ["CHANNEL_ACCOUNT_CONFLICT", "CHANNEL_ACCOUNT_CONFLICT"],
  ["CONVERSATION_NOT_FOUND", "CONVERSATION_NOT_FOUND"],
  ["CONTACT_NOT_FOUND", "CONTACT_NOT_FOUND"],
  ["CONVERSATION_ALREADY_CLAIMED", "CONVERSATION_ALREADY_CLAIMED"],
  ["CONVERSATION_ALREADY_ASSIGNED", "CONVERSATION_ALREADY_ASSIGNED"],
  ["CRM_CONVERSATION_MESSAGE_IMMUTABLE", "CRM_CONVERSATION_MESSAGE_IMMUTABLE"],
];

export function mapCrmInboxRpcError(error: {
  code?: string | null;
  message?: string | null;
}): CrmInboxErrorCode {
  const message = (error.message ?? "").trim();
  for (const [token, mapped] of INBOX_SQL_ERROR_TOKENS) {
    if (message.includes(token)) {
      return mapped;
    }
  }
  return mapCrmRpcError(error);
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

async function callInboxRpc<T>(
  rpc: CrmRpcCaller,
  fn: string,
  args: Record<string, unknown>,
): Promise<CrmInboxRepoResult<T>> {
  try {
    const { data, error } = await rpc(fn, args);
    if (error) {
      return { ok: false, code: mapCrmInboxRpcError(error) };
    }
    if (data === null || data === undefined) {
      return { ok: false, code: "CRM_UNAVAILABLE" };
    }
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, code: "CRM_UNAVAILABLE" };
  }
}

export type UpsertChannelAccountRepoInput = CrmActorRef & {
  channel_account_id: string | null;
  expected_version: number | null;
  channel_kind: CrmInboxChannelKind | null;
  external_account_id: string | null;
  display_name: string | null;
  app_id: string | null;
  bot_app_id: string | null;
  encrypted_access_token: string | null;
  encrypted_refresh_token: string | null;
  token_expires_at: string | null;
  refresh_expires_at: string | null;
  zns_invite_template_id: string | null;
  oa_public_url: string | null;
  branch_id?: string | null;
  routing_mode?: CrmChannelRoutingMode;
  custom_pool_user_ids?: string[];
  route_by_project_branch?: boolean;
  default_project_id?: string | null;
  active: boolean;
  idempotency_key: string;
};

export type GetChannelCredentialsInternalInput = {
  channel_account_id?: string | null;
  channel_kind?: CrmInboxChannelKind | null;
  external_account_id?: string | null;
  expiring_within_minutes?: number | null;
};

export type UpdateChannelTokenRefreshInput = {
  channel_account_id: string;
  encrypted_access_token?: string | null;
  encrypted_refresh_token?: string | null;
  token_expires_at?: string | null;
  refresh_expires_at?: string | null;
  error?: string | null;
};

export type IngestWebhookEventRepoInput = {
  channel_kind: CrmInboxChannelKind;
  external_account_id: string;
  external_user_id: string;
  sender_kind: "INBOUND_CUSTOMER" | "OUTBOUND_BOT" | "OUTBOUND_AGENT" | "SYSTEM_EVENT";
  content_type?: CrmConversationContentType;
  provider_msg_id?: string | null;
  body_text?: string | null;
  attachment_meta?: Record<string, unknown>;
  external_display_name?: string | null;
  external_avatar_url?: string | null;
  explicit_phone?: string | null;
  tracking_ref?: string | null;
  echo_app_id?: string | null;
  event_at?: string | null;
};

export type RecordOutboundMessageRepoInput = CrmActorRef & {
  conversation_id: string | null;
  care_cycle_id: string | null;
  contact_id: string | null;
  channel_account_id: string | null;
  sender_kind: "OUTBOUND_AGENT" | "OUTBOUND_ZNS";
  content_type: CrmConversationContentType;
  body_text: string | null;
  provider_msg_id: string | null;
  attachment_meta: Record<string, unknown>;
  delivery_status: CrmConversationDeliveryStatus;
  error_code: string | null;
  idempotency_key: string;
};

export type PeekIdempotencyRepoInput = {
  authSubject: string;
  appUserId: string;
  operationName: CrmPeekIdempotencyOperationName;
  idempotencyKey: string;
};

export type CrmInboxRepository = {
  getActorAccess(input: CrmActorRef): Promise<CrmInboxRepoResult<CrmAccess>>;
  listChannelAccounts(
    input: CrmActorRef & { include_inactive: boolean },
  ): Promise<CrmInboxRepoResult<CrmChannelAccountListResponse>>;
  upsertChannelAccount(
    input: UpsertChannelAccountRepoInput,
  ): Promise<CrmInboxRepoResult<CrmUpsertChannelAccountResult>>;
  getChannelCredentialsInternal(
    input: GetChannelCredentialsInternalInput,
  ): Promise<CrmInboxRepoResult<CrmChannelCredentialsInternalResponse>>;
  updateChannelTokenRefresh(
    input: UpdateChannelTokenRefreshInput,
  ): Promise<CrmInboxRepoResult<CrmChannelTokenRefreshUpdateResult>>;
  ingestWebhookEvent(
    input: IngestWebhookEventRepoInput,
  ): Promise<CrmInboxRepoResult<CrmWebhookIngestResult>>;
  listConversations(
    input: CrmActorRef & ListConversationsQuery,
  ): Promise<CrmInboxRepoResult<CrmConversationListResponse>>;
  getConversationThread(
    input: CrmActorRef & {
      conversation_id: string | null;
      care_cycle_id: string | null;
      contact_id: string | null;
      limit: number;
    },
  ): Promise<CrmInboxRepoResult<CrmConversationThreadResponse>>;
  assignOrClaimConversation(
    input: CrmActorRef & AssignConversationInput,
  ): Promise<CrmInboxRepoResult<CrmAssignConversationResult>>;
  recordOutboundMessage(
    input: RecordOutboundMessageRepoInput,
  ): Promise<CrmInboxRepoResult<CrmRecordOutboundMessageResult>>;
  peekIdempotency(
    input: PeekIdempotencyRepoInput,
  ): Promise<CrmInboxRepoResult<CrmPeekIdempotencyResult>>;
  attachPhoneToSocialContact(
    input: CrmActorRef & AttachPhoneInput,
  ): Promise<CrmInboxRepoResult<CrmAttachPhoneResult>>;
  listQuickReplies(
    input: CrmActorRef & { project_id: string | null },
  ): Promise<CrmInboxRepoResult<CrmQuickReplyListResponse>>;
};

export function createCrmInboxRepository(
  rpc: CrmRpcCaller = defaultServiceRpc(),
): CrmInboxRepository {
  return {
    async getActorAccess(input) {
      const outcome = await callInboxRpc<unknown>(rpc, "crm_resolve_actor_access", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
      });
      if (!outcome.ok) return outcome;
      const parsed = crmAccessSchema.safeParse(outcome.data);
      if (!parsed.success) return { ok: false, code: "CRM_UNAVAILABLE" };
      return { ok: true, data: parsed.data };
    },

    listChannelAccounts(input) {
      return callInboxRpc(rpc, "crm_list_channel_accounts_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_include_inactive: input.include_inactive,
      });
    },

    upsertChannelAccount(input) {
      return callInboxRpc(rpc, "crm_upsert_channel_account_v2", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_channel_account_id: input.channel_account_id,
        p_expected_version: input.expected_version,
        p_channel_kind: input.channel_kind,
        p_external_account_id: input.external_account_id,
        p_display_name: input.display_name,
        p_app_id: input.app_id,
        p_bot_app_id: input.bot_app_id,
        p_encrypted_access_token: input.encrypted_access_token,
        p_encrypted_refresh_token: input.encrypted_refresh_token,
        p_token_expires_at: input.token_expires_at,
        p_refresh_expires_at: input.refresh_expires_at,
        p_zns_invite_template_id: input.zns_invite_template_id,
        p_oa_public_url: input.oa_public_url,
        p_active: input.active,
        p_idempotency_key: input.idempotency_key,
        p_branch_id: input.branch_id ?? null,
        p_routing_mode: input.routing_mode ?? "BRANCH_WEIGHTED_POOL",
        p_custom_pool_user_ids: input.custom_pool_user_ids ?? [],
        p_route_by_project_branch: input.route_by_project_branch ?? false,
        p_default_project_id: input.default_project_id ?? null,
      });
    },

    getChannelCredentialsInternal(input) {
      return callInboxRpc(rpc, "crm_get_channel_credentials_internal_v1", {
        p_channel_account_id: input.channel_account_id ?? null,
        p_channel_kind: input.channel_kind ?? null,
        p_external_account_id: input.external_account_id ?? null,
        p_expiring_within_minutes: input.expiring_within_minutes ?? null,
      });
    },

    updateChannelTokenRefresh(input) {
      return callInboxRpc(rpc, "crm_update_channel_token_refresh_v1", {
        p_channel_account_id: input.channel_account_id,
        p_encrypted_access_token: input.encrypted_access_token ?? null,
        p_encrypted_refresh_token: input.encrypted_refresh_token ?? null,
        p_token_expires_at: input.token_expires_at ?? null,
        p_refresh_expires_at: input.refresh_expires_at ?? null,
        p_error: input.error ?? null,
      });
    },

    ingestWebhookEvent(input) {
      return callInboxRpc(rpc, "crm_ingest_webhook_event_v1", {
        p_channel_kind: input.channel_kind,
        p_external_account_id: input.external_account_id,
        p_external_user_id: input.external_user_id,
        p_sender_kind: input.sender_kind,
        p_content_type: input.content_type ?? "TEXT",
        p_provider_msg_id: input.provider_msg_id ?? null,
        p_body_text: input.body_text ?? null,
        p_attachment_meta: input.attachment_meta ?? {},
        p_external_display_name: input.external_display_name ?? null,
        p_external_avatar_url: input.external_avatar_url ?? null,
        p_explicit_phone: input.explicit_phone ?? null,
        p_tracking_ref: input.tracking_ref ?? null,
        p_echo_app_id: input.echo_app_id ?? null,
        p_event_at: input.event_at ?? null,
      });
    },

    listConversations(input) {
      return callInboxRpc(rpc, "crm_list_conversations_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_bucket: input.bucket,
        p_channel_kind: input.channel_kind,
        p_assigned_app_user_id: input.assigned_app_user_id,
        p_only_sla_breached: input.only_sla_breached,
        p_search: input.search,
        p_page: input.page,
        p_page_size: input.page_size,
      });
    },

    getConversationThread(input) {
      return callInboxRpc(rpc, "crm_get_conversation_thread_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_conversation_id: input.conversation_id,
        p_care_cycle_id: input.care_cycle_id,
        p_contact_id: input.contact_id,
        p_limit: input.limit,
      });
    },

    assignOrClaimConversation(input) {
      return callInboxRpc(rpc, "crm_assign_or_claim_conversation_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_action: input.action,
        p_conversation_id: input.conversation_id,
        p_target_app_user_id: input.target_app_user_id,
        p_reason: input.reason,
        p_idempotency_key: input.idempotency_key,
      });
    },

    recordOutboundMessage(input) {
      return callInboxRpc(rpc, "crm_record_outbound_message_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_conversation_id: input.conversation_id,
        p_care_cycle_id: input.care_cycle_id,
        p_contact_id: input.contact_id,
        p_channel_account_id: input.channel_account_id,
        p_sender_kind: input.sender_kind,
        p_content_type: input.content_type,
        p_body_text: input.body_text,
        p_provider_msg_id: input.provider_msg_id,
        p_attachment_meta: input.attachment_meta,
        p_delivery_status: input.delivery_status,
        p_error_code: input.error_code,
        p_idempotency_key: input.idempotency_key,
      });
    },

    peekIdempotency(input) {
      return callInboxRpc(rpc, "crm_peek_idempotency_v1", {
        p_auth_subject: input.authSubject,
        p_app_user_id: input.appUserId,
        p_operation_name: input.operationName,
        p_idempotency_key: input.idempotencyKey,
      });
    },

    attachPhoneToSocialContact(input) {
      return callInboxRpc(rpc, "crm_attach_phone_to_social_contact_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_conversation_id: input.conversation_id,
        p_phone: input.phone,
        p_is_shared_phone: input.is_shared_phone,
        p_idempotency_key: input.idempotency_key,
      });
    },

    listQuickReplies(input) {
      return callInboxRpc(rpc, "crm_list_quick_replies_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_project_id: input.project_id,
      });
    },
  };
}
