import { z } from "zod";
import { PROJECT_ID_PATTERN } from "../recruitment-posts/contract.ts";
import {
  crmHttpStatusForError,
  crmUuidSchema,
  normalizeCrmPhone,
  resolveIdempotencyKey,
  type CrmAssignmentOrigin,
  type CrmContactPhone,
  type CrmErrorCode,
  type CrmLinkedWorkerProfile,
  type CrmPagination,
  type CrmQueueState,
  type CrmStage,
  type CrmTagRef,
} from "./crm-contract.ts";

export const CRM_INBOX_CHANNEL_KINDS = ["ZALO_OA", "FACEBOOK_PAGE"] as const;
export type CrmInboxChannelKind = (typeof CRM_INBOX_CHANNEL_KINDS)[number];

export const CRM_CHANNEL_ROUTING_MODES = [
  "BRANCH_WEIGHTED_POOL",
  "CUSTOM_AGENT_POOL",
  "BRANCH_QUEUE_ONLY",
] as const;
export type CrmChannelRoutingMode = (typeof CRM_CHANNEL_ROUTING_MODES)[number];

export const CRM_INBOX_BUCKETS = [
  "ALL",
  "NEEDS_ASSIGNMENT",
  "BOT_ACTIVE",
  "HUMAN_ACTIVE",
  "CAPTURED_OR_CONVERTED",
  "MY_ASSIGNED",
  "CLAIMABLE_QUEUE",
] as const;
export type CrmInboxBucket = (typeof CRM_INBOX_BUCKETS)[number];

export const CRM_HANDOVER_MODES = ["BOT_ACTIVE", "HUMAN_TALKING"] as const;
export type CrmHandoverMode = (typeof CRM_HANDOVER_MODES)[number];

export const CRM_CONVERSATION_SENDER_KINDS = [
  "INBOUND_CUSTOMER",
  "OUTBOUND_AGENT",
  "OUTBOUND_BOT",
  "OUTBOUND_ZNS",
  "SYSTEM_EVENT",
] as const;
export type CrmConversationSenderKind = (typeof CRM_CONVERSATION_SENDER_KINDS)[number];

export const CRM_CONVERSATION_CONTENT_TYPES = [
  "TEXT",
  "IMAGE",
  "FILE",
  "STICKER",
  "ZNS_INVITE",
  "POSTBACK",
] as const;
export type CrmConversationContentType = (typeof CRM_CONVERSATION_CONTENT_TYPES)[number];

export const CRM_CONVERSATION_DELIVERY_STATUSES = [
  "SENT",
  "DELIVERED",
  "FAILED",
] as const;
export type CrmConversationDeliveryStatus =
  (typeof CRM_CONVERSATION_DELIVERY_STATUSES)[number];

export const CRM_CONVERSATION_ASSIGN_ACTIONS = [
  "CLAIM",
  "ASSIGN",
  "REASSIGN",
] as const;
export type CrmConversationAssignAction =
  (typeof CRM_CONVERSATION_ASSIGN_ACTIONS)[number];

export type CrmInboxErrorCode =
  | CrmErrorCode
  | "CHANNEL_ACCOUNT_NOT_FOUND"
  | "CHANNEL_ACCOUNT_CONFLICT"
  | "CONVERSATION_NOT_FOUND"
  | "CONTACT_NOT_FOUND"
  | "CONVERSATION_ALREADY_CLAIMED"
  | "CONVERSATION_ALREADY_ASSIGNED"
  | "CRM_CONVERSATION_MESSAGE_IMMUTABLE"
  | "CRM_WINDOW_EXPIRED"
  | "CHANNEL_INACTIVE"
  | "ZNS_TEMPLATE_NOT_CONFIGURED"
  | "ZNS_PHONE_NOT_AVAILABLE"
  | "CRM_TOKEN_CRYPTO_NOT_CONFIGURED"
  | "CRM_TOKEN_DECRYPT_FAILED"
  | "CHANNEL_TOKEN_MISSING"
  | "ZALO_CS_SEND_FAILED"
  | "ZALO_ZNS_SEND_FAILED"
  | "FACEBOOK_SEND_FAILED"
  | "CHANNEL_TRANSPORT_ERROR"
  | "CHANNEL_SEND_FAILED"
  | "WEBHOOK_NOT_CONFIGURED"
  | "WEBHOOK_SIGNATURE_INVALID"
  | "WEBHOOK_TIMESTAMP_STALE"
  | "WEBHOOK_VERIFY_FAILED"
  | "CONTENT_TYPE_INVALID"
  | "CRON_NOT_CONFIGURED"
  | "UNAUTHORIZED"
  | "INVALID_CRON_PAYLOAD"
  | "CRM_CHANNEL_TOKEN_REFRESH_FAILED";

export function crmInboxHttpStatusForError(code: CrmInboxErrorCode): number {
  switch (code) {
    case "UNAUTHORIZED":
    case "WEBHOOK_SIGNATURE_INVALID":
    case "WEBHOOK_TIMESTAMP_STALE":
      return 401;
    case "CRM_CONVERSATION_MESSAGE_IMMUTABLE":
    case "CRM_SELF_RECLAIM_FORBIDDEN":
    case "WEBHOOK_VERIFY_FAILED":
      return 403;
    case "CHANNEL_ACCOUNT_NOT_FOUND":
    case "CONVERSATION_NOT_FOUND":
    case "CONTACT_NOT_FOUND":
      return 404;
    case "CHANNEL_ACCOUNT_CONFLICT":
    case "CONVERSATION_ALREADY_CLAIMED":
    case "CONVERSATION_ALREADY_ASSIGNED":
    case "CHANNEL_INACTIVE":
      return 409;
    case "CRM_WINDOW_EXPIRED":
    case "ZNS_TEMPLATE_NOT_CONFIGURED":
    case "ZNS_PHONE_NOT_AVAILABLE":
    case "CONTENT_TYPE_INVALID":
    case "INVALID_CRON_PAYLOAD":
      return 400;
    case "ZALO_CS_SEND_FAILED":
    case "ZALO_ZNS_SEND_FAILED":
    case "FACEBOOK_SEND_FAILED":
    case "CHANNEL_TRANSPORT_ERROR":
    case "CHANNEL_SEND_FAILED":
      return 502;
    case "CRM_TOKEN_CRYPTO_NOT_CONFIGURED":
    case "CRM_TOKEN_DECRYPT_FAILED":
    case "CHANNEL_TOKEN_MISSING":
    case "WEBHOOK_NOT_CONFIGURED":
    case "CRON_NOT_CONFIGURED":
      return 503;
    case "CRM_CHANNEL_TOKEN_REFRESH_FAILED":
      return 500;
    default:
      return crmHttpStatusForError(code);
  }
}

// =============================================================================
// SQL RPC Projection Types (1:1 with 20261210120000_crm_v1_phase3_omnichannel_inbox.sql)
// =============================================================================

export type CrmChannelAccountItem = {
  channel_account_id: string;
  channel_kind: CrmInboxChannelKind;
  external_account_id: string;
  display_name: string;
  app_id: string | null;
  bot_app_id: string | null;
  has_access_token: boolean | null;
  has_refresh_token: boolean | null;
  token_expires_at: string | null;
  refresh_expires_at: string | null;
  last_refreshed_at: string | null;
  last_refresh_error: string | null;
  zns_invite_template_id: string | null;
  has_zns_template: boolean;
  oa_public_url: string | null;
  branch_id?: string | null;
  branch_code?: string | null;
  branch_name?: string | null;
  routing_mode?: CrmChannelRoutingMode;
  custom_pool_user_ids?: string[];
  route_by_project_branch?: boolean;
  default_project_id?: string | null;
  default_project_name?: string | null;
  active: boolean;
  version: number;
  created_at: string;
  updated_at: string;
};

export type CrmChannelAccountListResponse = {
  items: CrmChannelAccountItem[];
  is_admin_view: boolean;
};

export type CrmUpsertChannelAccountResult = {
  channel_account: CrmChannelAccountItem;
  replayed?: boolean;
};

export type CrmChannelCredentialInternal = {
  channel_account_id: string;
  channel_kind: CrmInboxChannelKind;
  external_account_id: string;
  display_name: string;
  app_id: string;
  bot_app_id: string | null;
  encrypted_access_token: string | null;
  encrypted_refresh_token: string | null;
  token_expires_at: string | null;
  refresh_expires_at: string | null;
  last_refreshed_at: string | null;
  last_refresh_error: string | null;
  zns_invite_template_id: string | null;
  oa_public_url: string | null;
  active: boolean;
  version: number;
};

export type CrmChannelCredentialsInternalResponse = {
  items: CrmChannelCredentialInternal[];
};

export type CrmChannelTokenRefreshUpdateResult = {
  channel_account_id: string;
  has_access_token: boolean;
  has_refresh_token: boolean;
  token_expires_at: string | null;
  refresh_expires_at: string | null;
  last_refreshed_at: string | null;
  last_refresh_error: string | null;
  version: number;
};

export type CrmWebhookIngestResult = {
  deduplicated: boolean;
  ignored?: boolean;
  reason?: string;
  echo_upgraded?: boolean;
  channel_account_id?: string;
  conversation_id?: string;
  contact_id?: string;
  care_cycle_id?: string | null;
  assigned_app_user_id?: string | null;
  message_id?: string;
  sender_kind?: CrmConversationSenderKind;
  has_phone?: boolean;
  phone_captured?: boolean;
  extracted_phone_normalized?: string | null;
  merged_contact?: boolean;
  needs_human_attention?: boolean;
  handover_mode?: CrmHandoverMode;
  effective_handover_mode?: CrmHandoverMode;
};

export type CrmInboxBucketCounts = {
  all?: number;
  needs_assignment?: number;
  bot_active?: number;
  human_active?: number;
  captured_or_converted?: number;
  my_assigned: number;
  claimable_queue: number;
  sla_breached: number;
};

export type CrmConversationListItem = {
  conversation_id: string;
  channel_account_id: string;
  channel_kind: CrmInboxChannelKind;
  channel_display_name: string;
  external_account_id: string;
  external_user_id: string;
  external_display_name: string;
  external_avatar_url: string | null;
  contact_id: string;
  contact_full_name: string;
  primary_phone: string | null;
  phone_masked: boolean;
  has_phone: boolean;
  do_not_contact: boolean;
  care_cycle_id: string | null;
  queue_state: CrmQueueState | null;
  stage: CrmStage | null;
  assigned_app_user_id: string | null;
  assigned_display_name: string | null;
  assignment_origin: CrmAssignmentOrigin | null;
  priority_reclaim_due_at: string | null;
  previous_assigned_app_user_id: string | null;
  previous_assigned_display_name?: string | null;
  last_reclaim_reason: string | null;
  reclaimed_to_pool_count: number | null;
  target_project_id: string | null;
  target_project_name: string | null;
  inbound_turn_count: number;
  needs_human_attention: boolean;
  handover_mode: CrmHandoverMode;
  effective_handover_mode: CrmHandoverMode;
  human_active_until: string | null;
  window_free_until: string | null;
  window_api_until: string | null;
  free_window_open: boolean;
  api_window_open: boolean;
  unread_count: number;
  last_customer_message_at: string | null;
  last_outbound_at: string | null;
  first_agent_reply_at: string | null;
  waiting_agent_reply_since: string | null;
  sla_breached: boolean;
  last_message_preview: string | null;
  last_message_at: string;
  version: number;
  tags: CrmTagRef[];
};

export type CrmConversationListResponse = {
  bucket: CrmInboxBucket;
  bucket_counts: CrmInboxBucketCounts;
  items: CrmConversationListItem[];
  pagination: CrmPagination;
};

export type CrmConversationDetail = {
  conversation_id: string;
  channel_account_id: string;
  channel_kind: CrmInboxChannelKind;
  channel_display_name: string;
  external_account_id: string;
  oa_public_url: string | null;
  has_zns_template: boolean;
  external_user_id: string;
  external_display_name: string;
  external_avatar_url: string | null;
  contact_id: string;
  care_cycle_id: string | null;
  has_phone: boolean;
  inbound_turn_count: number;
  needs_human_attention: boolean;
  handover_mode: CrmHandoverMode;
  effective_handover_mode: CrmHandoverMode;
  human_active_until: string | null;
  window_free_until: string | null;
  window_api_until: string | null;
  unread_count: number;
  last_customer_message_at: string | null;
  last_outbound_at: string | null;
  first_agent_reply_at: string | null;
  waiting_agent_reply_since: string | null;
  last_message_preview: string | null;
  last_message_at: string;
  version: number;
};

export type CrmConversationMessage = {
  message_id: string;
  conversation_id: string;
  provider_msg_id: string | null;
  sender_kind: CrmConversationSenderKind;
  sender_app_user_id: string | null;
  sender_display_name: string | null;
  content_type: CrmConversationContentType;
  body_text: string | null;
  attachment_meta: Record<string, unknown>;
  extracted_phone_normalized: string | null;
  delivery_status: CrmConversationDeliveryStatus;
  error_code: string | null;
  created_at: string;
};

export type CrmThreadContact = {
  contact_id: string;
  full_name: string;
  desired_project_id: string | null;
  desired_industrial_park_id: string | null;
  do_not_contact: boolean;
  worker_id: string | null;
  phones: CrmContactPhone[];
  primary_phone: string | null;
};

export type CrmThreadCycle = {
  care_cycle_id: string;
  queue_state: CrmQueueState;
  stage: CrmStage;
  assigned_app_user_id: string | null;
  assigned_display_name: string | null;
  assignment_origin: CrmAssignmentOrigin | null;
  priority_reclaim_due_at: string | null;
  previous_assigned_app_user_id: string | null;
  previous_assigned_display_name?: string | null;
  last_reclaim_reason: string | null;
  reclaimed_to_pool_count: number;
  target_project_id: string | null;
  target_project_name: string | null;
  next_action_due_at: string | null;
  has_new_inbound_touch: boolean;
  version: number;
  tags: CrmTagRef[];
};

export type CrmConversationThreadResponse = {
  conversation: CrmConversationDetail | null;
  messages: CrmConversationMessage[];
  contact: CrmThreadContact;
  linked_worker_profile?: CrmLinkedWorkerProfile | null;
  cycle: CrmThreadCycle | null;
  free_window_open: boolean;
  api_window_open: boolean;
  human_active: boolean;
  sla_breached: boolean;
  phone_masked: boolean;
};

export type CrmConversationThread = CrmConversationThreadResponse;

export type CrmAssignConversationResult = {
  claimed: boolean;
  action: CrmConversationAssignAction;
  conversation_id: string | null;
  contact_id?: string;
  care_cycle_id: string | null;
  assigned_app_user_id?: string | null;
  assigned_display_name?: string | null;
  queue_state?: CrmQueueState;
  stage?: CrmStage;
  has_phone?: boolean;
  handover_mode?: CrmHandoverMode;
  human_active_until?: string | null;
  version?: number;
  replayed?: boolean;
};

export type CrmRecordOutboundMessageResult = {
  message_id: string | null;
  attempt_id: string | null;
  conversation_id: string | null;
  care_cycle_id: string | null;
  contact_id: string | null;
  sender_kind: "OUTBOUND_AGENT" | "OUTBOUND_ZNS";
  content_type: CrmConversationContentType;
  delivery_status: CrmConversationDeliveryStatus;
  error_code: string | null;
  handover_mode: CrmHandoverMode | null;
  human_active_until: string | null;
  created_at: string;
  replayed?: boolean;
};

export type CrmAttachPhoneResult = {
  conversation_id: string;
  contact_id: string;
  care_cycle_id: string;
  phone_normalized: string;
  is_shared_phone: boolean;
  has_phone: boolean;
  merged_contact: boolean;
  reassigned_to_protected_owner: boolean;
  assigned_app_user_id: string | null;
  queue_state: CrmQueueState;
  stage: CrmStage;
  replayed?: boolean;
};

export type CrmQuickReplySnippet = {
  command: string;
  title: string;
  body: string;
};

export type CrmQuickReplyProjectGroup = {
  project_id: string;
  project_name: string;
  brief_id: string;
  customer_name: string;
  industrial_park_name: string;
  province_name: string;
  snippets: CrmQuickReplySnippet[];
};

export type CrmQuickReplyListResponse = {
  items: CrmQuickReplyProjectGroup[];
};

export type CrmPeekIdempotencyOperationName =
  | "RECORD_OUTBOUND_MESSAGE"
  | "crm_record_outbound_message_v1";

export type CrmPeekIdempotencyResult =
  | { found: false }
  | {
      found: true;
      request_hash: string;
      response_payload: Record<string, unknown>;
      message_body_text?: string | null;
    };

// =============================================================================
// Strict Boundary Parsers (Query & Body)
// =============================================================================

export type InboxParseOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: CrmInboxErrorCode };

const SINGLE_LINE_CONTROL_CHARS = /[\x00-\x1F\x7F]/;
const MULTILINE_CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

function parseQueryBoolean(raw: string | null): boolean | null {
  if (raw === null) return false;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return null;
}

function parseQueryPositiveInt(
  raw: string | null,
  fallback: number,
  max: number,
): number | null {
  if (raw === null || raw.trim() === "") return fallback;
  const trimmed = raw.trim();
  if (!/^[1-9]\d{0,9}$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isSafeInteger(num) && num >= 1 && num <= max ? num : null;
}

const optionalUuid = z
  .union([crmUuidSchema, z.literal(""), z.null(), z.undefined()])
  .optional()
  .transform((val) => (val === undefined || val === null || val === "" ? null : val));

const optionalSingleLineText = (maxLength: number) =>
  z
    .union([z.string(), z.null(), z.undefined()])
    .optional()
    .transform((val, ctx) => {
      if (val === undefined || val === null) return null;
      if (SINGLE_LINE_CONTROL_CHARS.test(val)) {
        ctx.addIssue({ code: "custom", message: "Control characters not allowed" });
        return z.NEVER;
      }
      const trimmed = val.trim();
      if (trimmed.length === 0) return null;
      if (trimmed.length > maxLength) {
        ctx.addIssue({ code: "custom", message: `Max length ${maxLength}` });
        return z.NEVER;
      }
      return trimmed;
    });

const optionalIsoDatetime = z
  .union([z.string(), z.null(), z.undefined()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null) return null;
    const trimmed = val.trim();
    if (trimmed.length === 0) return null;
    if (Number.isNaN(Date.parse(trimmed))) {
      ctx.addIssue({ code: "custom", message: "Invalid ISO timestamp" });
      return z.NEVER;
    }
    return new Date(trimmed).toISOString();
  });

const optionalHttpsUrl = z
  .union([z.string(), z.null(), z.undefined()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null) return null;
    if (SINGLE_LINE_CONTROL_CHARS.test(val)) {
      ctx.addIssue({ code: "custom", message: "Control characters not allowed" });
      return z.NEVER;
    }
    const trimmed = val.trim();
    if (trimmed.length === 0) return null;
    if (trimmed.length > 500 || !trimmed.startsWith("https://")) {
      ctx.addIssue({ code: "custom", message: "Must be an https:// URL <= 500 chars" });
      return z.NEVER;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:") {
        ctx.addIssue({ code: "custom", message: "Invalid https URL" });
        return z.NEVER;
      }
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid URL" });
      return z.NEVER;
    }
    return trimmed;
  });

const optionalProjectId = z
  .union([z.string(), z.null(), z.undefined()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null) return null;
    const trimmed = val.trim();
    if (trimmed.length === 0) return null;
    if (!PROJECT_ID_PATTERN.test(trimmed)) {
      ctx.addIssue({ code: "custom", message: "Invalid project_id" });
      return z.NEVER;
    }
    return trimmed;
  });

export function parseListChannelsQuery(
  params: URLSearchParams,
): InboxParseOutcome<{ include_inactive: boolean }> {
  for (const key of params.keys()) {
    if (key !== "include_inactive" || params.getAll(key).length > 1) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }
  const includeInactive = parseQueryBoolean(params.get("include_inactive"));
  if (includeInactive === null) return { ok: false, code: "INVALID_QUERY" };
  return { ok: true, data: { include_inactive: includeInactive } };
}

export const upsertChannelAccountBodySchema = z
  .strictObject({
    channel_account_id: optionalUuid,
    expected_version: z
      .union([z.number().int().min(1), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined ? null : v)),
    channel_kind: z
      .union([z.string(), z.null(), z.undefined()])
      .optional()
      .transform((val, ctx) => {
        if (val === undefined || val === null) return null;
        const normalized = val.trim().toUpperCase();
        if (normalized.length === 0) return null;
        if (normalized !== "ZALO_OA" && normalized !== "FACEBOOK_PAGE") {
          ctx.addIssue({ code: "custom", message: "Invalid channel_kind" });
          return z.NEVER;
        }
        return normalized as CrmInboxChannelKind;
      }),
    external_account_id: optionalSingleLineText(128),
    display_name: optionalSingleLineText(160),
    app_id: optionalSingleLineText(128),
    bot_app_id: optionalSingleLineText(128),
    access_token: optionalSingleLineText(2048),
    refresh_token: optionalSingleLineText(2048),
    token_expires_at: optionalIsoDatetime,
    refresh_expires_at: optionalIsoDatetime,
    zns_invite_template_id: optionalSingleLineText(128),
    oa_public_url: optionalHttpsUrl,
    branch_id: optionalUuid,
    routing_mode: z
      .union([z.string(), z.null(), z.undefined()])
      .optional()
      .transform((val, ctx) => {
        if (val === undefined || val === null || val.trim() === "") {
          return "BRANCH_WEIGHTED_POOL" as CrmChannelRoutingMode;
        }
        const normalized = val.trim().toUpperCase();
        if (!(CRM_CHANNEL_ROUTING_MODES as readonly string[]).includes(normalized)) {
          ctx.addIssue({ code: "custom", message: "Invalid routing_mode" });
          return z.NEVER;
        }
        return normalized as CrmChannelRoutingMode;
      }),
    custom_pool_user_ids: z
      .union([z.array(crmUuidSchema).max(100), z.null(), z.undefined()])
      .optional()
      .transform((v) => (Array.isArray(v) ? Array.from(new Set(v)) : [])),
    route_by_project_branch: z.boolean().optional().default(false),
    default_project_id: optionalProjectId,
    active: z.boolean().default(true),
    idempotency_key: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.channel_account_id) {
      if (!val.expected_version || val.expected_version < 1) {
        ctx.addIssue({
          code: "custom",
          message: "expected_version required when updating channel account",
        });
      }
    } else if (
      !val.channel_kind ||
      !val.external_account_id ||
      !val.display_name ||
      (val.channel_kind === "ZALO_OA" && !val.app_id)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "channel_kind, external_account_id, display_name, and app_id (for Zalo OA) required on create",
      });
    }
  });

export type UpsertChannelAccountInput = Omit<
  z.output<typeof upsertChannelAccountBodySchema>,
  "idempotency_key"
> & { idempotency_key: string };

export function parseUpsertChannelAccountBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): InboxParseOutcome<UpsertChannelAccountInput> {
  const parsed = upsertChannelAccountBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return { ok: true, data: { ...parsed.data, idempotency_key: idem.data } };
}

export type ListConversationsQuery = {
  bucket: CrmInboxBucket | null;
  channel_kind: CrmInboxChannelKind | null;
  assigned_app_user_id: string | null;
  only_sla_breached: boolean;
  search: string | null;
  page: number;
  page_size: number;
};

const LIST_CONVERSATIONS_ALLOWED_KEYS = new Set([
  "bucket",
  "channel_kind",
  "assigned_app_user_id",
  "only_sla_breached",
  "search",
  "page",
  "page_size",
]);

export function parseListConversationsQuery(
  params: URLSearchParams,
): InboxParseOutcome<ListConversationsQuery> {
  for (const key of params.keys()) {
    if (
      !LIST_CONVERSATIONS_ALLOWED_KEYS.has(key) ||
      params.getAll(key).length > 1
    ) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }

  const onlySlaBreached = parseQueryBoolean(params.get("only_sla_breached"));
  const page = parseQueryPositiveInt(params.get("page"), 1, 10_000);
  const pageSize = parseQueryPositiveInt(params.get("page_size"), 20, 100);
  if (onlySlaBreached === null || page === null || pageSize === null) {
    return { ok: false, code: "INVALID_QUERY" };
  }

  const nonEmpty = (key: string) => {
    const raw = params.get(key);
    return raw && raw.trim().length > 0 ? raw.trim() : null;
  };

  const parsed = z
    .strictObject({
      bucket: z.enum(CRM_INBOX_BUCKETS).nullable(),
      channel_kind: z.enum(CRM_INBOX_CHANNEL_KINDS).nullable(),
      assigned_app_user_id: optionalUuid,
      search: optionalSingleLineText(120),
    })
    .safeParse({
      bucket: nonEmpty("bucket")?.toUpperCase() ?? null,
      channel_kind: nonEmpty("channel_kind")?.toUpperCase() ?? null,
      assigned_app_user_id: nonEmpty("assigned_app_user_id"),
      search: params.get("search"),
    });

  if (!parsed.success) {
    return { ok: false, code: "INVALID_QUERY" };
  }

  return {
    ok: true,
    data: {
      ...parsed.data,
      only_sla_breached: onlySlaBreached,
      page,
      page_size: pageSize,
    },
  };
}

export function parseConversationThreadByIdRequest(
  conversationId: string,
  params: URLSearchParams,
): InboxParseOutcome<{ conversation_id: string; limit: number }> {
  for (const key of params.keys()) {
    if (key !== "limit" || params.getAll(key).length > 1) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }
  const limit = parseQueryPositiveInt(params.get("limit"), 60, 200);
  if (limit === null) return { ok: false, code: "INVALID_QUERY" };

  const idParsed = crmUuidSchema.safeParse(conversationId);
  if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  return { ok: true, data: { conversation_id: idParsed.data, limit } };
}

export function parseConversationThreadQuery(
  params: URLSearchParams,
): InboxParseOutcome<{ care_cycle_id: string | null; contact_id: string | null; limit: number }> {
  for (const key of params.keys()) {
    if (
      !["care_cycle_id", "contact_id", "limit"].includes(key) ||
      params.getAll(key).length > 1
    ) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }
  const limit = parseQueryPositiveInt(params.get("limit"), 60, 200);
  if (limit === null) return { ok: false, code: "INVALID_QUERY" };

  const parsed = z
    .strictObject({
      care_cycle_id: optionalUuid,
      contact_id: optionalUuid,
    })
    .safeParse({
      care_cycle_id: params.get("care_cycle_id"),
      contact_id: params.get("contact_id"),
    });
  if (!parsed.success || (!parsed.data.care_cycle_id && !parsed.data.contact_id)) {
    return { ok: false, code: "INVALID_QUERY" };
  }
  return { ok: true, data: { ...parsed.data, limit } };
}

export const sendConversationMessageBodySchema = z.strictObject({
  body_text: z
    .string()
    .refine((v) => !MULTILINE_CONTROL_CHARS.test(v))
    .transform((v) => v.trim())
    .refine((v) => v.length >= 1 && v.length <= 4000),
  content_type: z.enum(["TEXT"]).default("TEXT"),
  idempotency_key: z.string().optional(),
});

export type SendConversationMessageInput = {
  conversation_id: string;
  body_text: string;
  content_type: "TEXT";
  idempotency_key: string;
};

export function parseSendConversationMessageBody(
  conversationId: string,
  raw: unknown,
  headerIdempotencyKey: string | null,
): InboxParseOutcome<SendConversationMessageInput> {
  const idParsed = crmUuidSchema.safeParse(conversationId);
  if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const parsed = sendConversationMessageBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: {
      conversation_id: idParsed.data,
      body_text: parsed.data.body_text,
      content_type: parsed.data.content_type,
      idempotency_key: idem.data,
    },
  };
}

export const assignConversationBodySchema = z.strictObject({
  action: z
    .string()
    .transform((v) => v.trim().toUpperCase())
    .pipe(z.enum(CRM_CONVERSATION_ASSIGN_ACTIONS)),
  target_app_user_id: optionalUuid,
  reason: optionalSingleLineText(500),
  idempotency_key: z.string().optional(),
});

export type AssignConversationInput = {
  conversation_id: string | null;
  action: CrmConversationAssignAction;
  target_app_user_id: string | null;
  reason: string | null;
  idempotency_key: string;
};

export function parseAssignConversationBody(
  conversationIdParam: string,
  raw: unknown,
  headerIdempotencyKey: string | null,
): InboxParseOutcome<AssignConversationInput> {
  const parsed = assignConversationBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const isNextClaim = conversationIdParam.trim().toLowerCase() === "next";
  let conversationId: string | null = null;
  if (isNextClaim) {
    if (parsed.data.action !== "CLAIM") {
      return { ok: false, code: "CRM_VALIDATION_ERROR" };
    }
  } else {
    const idParsed = crmUuidSchema.safeParse(conversationIdParam);
    if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
    conversationId = idParsed.data;
  }

  if (
    (parsed.data.action === "ASSIGN" || parsed.data.action === "REASSIGN") &&
    !parsed.data.target_app_user_id
  ) {
    return { ok: false, code: "CRM_VALIDATION_ERROR" };
  }

  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    data: {
      conversation_id: conversationId,
      action: parsed.data.action,
      target_app_user_id:
        parsed.data.action === "CLAIM" ? null : parsed.data.target_app_user_id,
      reason: parsed.data.reason,
      idempotency_key: idem.data,
    },
  };
}

export const attachPhoneBodySchema = z.strictObject({
  phone: z.string().transform((val, ctx) => {
    const normalized = normalizeCrmPhone(val);
    if (!normalized) {
      ctx.addIssue({ code: "custom", message: "Invalid VN phone" });
      return z.NEVER;
    }
    return normalized;
  }),
  is_shared_phone: z.boolean().default(false),
  idempotency_key: z.string().optional(),
});

export type AttachPhoneInput = {
  conversation_id: string;
  phone: string;
  is_shared_phone: boolean;
  idempotency_key: string;
};

export function parseAttachPhoneBody(
  conversationId: string,
  raw: unknown,
  headerIdempotencyKey: string | null,
): InboxParseOutcome<AttachPhoneInput> {
  const idParsed = crmUuidSchema.safeParse(conversationId);
  if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const parsed = attachPhoneBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: {
      conversation_id: idParsed.data,
      phone: parsed.data.phone,
      is_shared_phone: parsed.data.is_shared_phone,
      idempotency_key: idem.data,
    },
  };
}

const znsTemplateValueSchema = z.union([
  z
    .string()
    .refine((v) => !MULTILINE_CONTROL_CHARS.test(v))
    .transform((v) => v.trim())
    .refine((v) => v.length <= 500),
  z.number().finite(),
  z.boolean(),
]);

export const znsInviteBodySchema = z
  .strictObject({
    care_cycle_id: optionalUuid,
    contact_id: optionalUuid,
    channel_account_id: optionalUuid,
    phone: z
      .union([z.string(), z.null(), z.undefined()])
      .optional()
      .transform((val, ctx) => {
        if (val === undefined || val === null || val.trim() === "") return null;
        const normalized = normalizeCrmPhone(val);
        if (!normalized) {
          ctx.addIssue({ code: "custom", message: "Invalid VN phone" });
          return z.NEVER;
        }
        return normalized;
      }),
    template_data: z
      .record(
        z
          .string()
          .refine((k) => k.length >= 1 && k.length <= 64 && !SINGLE_LINE_CONTROL_CHARS.test(k)),
        znsTemplateValueSchema,
      )
      .refine((obj) => Object.keys(obj).length <= 20)
      .optional(),
    idempotency_key: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    if (!val.care_cycle_id && !val.contact_id) {
      ctx.addIssue({
        code: "custom",
        message: "care_cycle_id or contact_id is required",
      });
    }
  });

export type ZnsInviteInput = {
  care_cycle_id: string | null;
  contact_id: string | null;
  channel_account_id: string | null;
  phone: string | null;
  template_data: Record<string, string | number | boolean>;
  idempotency_key: string;
};

export function parseZnsInviteBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): InboxParseOutcome<ZnsInviteInput> {
  const parsed = znsInviteBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: {
      care_cycle_id: parsed.data.care_cycle_id,
      contact_id: parsed.data.contact_id,
      channel_account_id: parsed.data.channel_account_id,
      phone: parsed.data.phone,
      template_data: parsed.data.template_data ?? {},
      idempotency_key: idem.data,
    },
  };
}

export function parseListQuickRepliesQuery(
  params: URLSearchParams,
): InboxParseOutcome<{ project_id: string | null }> {
  for (const key of params.keys()) {
    if (key !== "project_id" || params.getAll(key).length > 1) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }
  const parsed = optionalProjectId.safeParse(params.get("project_id"));
  if (!parsed.success) return { ok: false, code: "INVALID_QUERY" };
  return { ok: true, data: { project_id: parsed.data } };
}
