import { z } from "zod";
import { UUID_REGEX } from "../http/direct-entry-api-guard.ts";
import { normalizeVietnamPhone } from "../portal/jobs-contract.ts";
import { PROJECT_ID_PATTERN } from "../recruitment-posts/contract.ts";

export const CRM_ROLE_CODES = [
  "CRM_AGENT",
  "CRM_MANAGER",
  "CRM_ADMIN",
  "CRM_BOD_VIEWER",
  "CRM_DISPUTE_RESOLVER",
] as const;
export type CrmRoleCode = (typeof CRM_ROLE_CODES)[number];

export const CRM_QUEUE_STATES = ["QUEUED", "ASSIGNED", "CLOSED"] as const;
export type CrmQueueState = (typeof CRM_QUEUE_STATES)[number];

export const CRM_LIST_QUEUE_STATE_FILTERS = [
  "QUEUED",
  "ASSIGNED",
  "CLOSED",
  "OPEN",
] as const;
export type CrmListQueueStateFilter = (typeof CRM_LIST_QUEUE_STATE_FILTERS)[number];

export const CRM_OFFBOARDING_ORIGIN_KINDS = ["HRP_DIRECT", "HRP_CTV", "VENDOR"] as const;
export type CrmOffboardingOriginKind = (typeof CRM_OFFBOARDING_ORIGIN_KINDS)[number];

export const CRM_POOL_BUCKETS = ["GENERAL", "VENDOR_OFFBOARDING", "ALL"] as const;
export type CrmPoolBucket = (typeof CRM_POOL_BUCKETS)[number];

export const CRM_POOL_VIEWS = ["COMMON_POOL", "ASSIGNED", "STOP_CARE", "MINE"] as const;
export type CrmPoolView = (typeof CRM_POOL_VIEWS)[number];

export const CRM_STOP_CARE_REASON_CODES = [
  "UNREACHABLE_OR_WRONG_NUMBER",
  "NO_LONGER_INTERESTED",
  "HAS_STABLE_JOB",
  "DISCIPLINARY_OR_INELIGIBLE",
  "OTHER",
] as const;
export type CrmStopCareReasonCode = (typeof CRM_STOP_CARE_REASON_CODES)[number];

export const CRM_AGENT_STOP_CARE_REASON_CODES = [
  "UNREACHABLE_OR_WRONG_NUMBER",
  "NO_LONGER_INTERESTED",
  "HAS_STABLE_JOB",
  "OTHER",
] as const;
export type CrmAgentStopCareReasonCode =
  (typeof CRM_AGENT_STOP_CARE_REASON_CODES)[number];

export const CRM_STOP_CARE_REASON_LABELS: Readonly<Record<CrmStopCareReasonCode, string>> = {
  UNREACHABLE_OR_WRONG_NUMBER: "Không liên lạc được / Sai số",
  NO_LONGER_INTERESTED: "Không còn nhu cầu",
  HAS_STABLE_JOB: "Đã có việc ổn định",
  DISCIPLINARY_OR_INELIGIBLE: "Lý do nghỉ không tuyển lại",
  OTHER: "Khác",
};

export const CRM_STOP_CARE_ACTIONS = [
  "PROPOSE_STOP_CARE",
  "CANCEL_STOP_CARE_PROPOSAL",
  "MOVE_TO_STOP_CARE",
  "REJECT_STOP_CARE_PROPOSAL",
  "RESTORE_TO_POOL",
] as const;
export type CrmStopCareAction = (typeof CRM_STOP_CARE_ACTIONS)[number];

export const CRM_ASSIGN_POOL_BUCKETS = ["GENERAL", "VENDOR_OFFBOARDING"] as const;
export type CrmAssignPoolBucket = (typeof CRM_ASSIGN_POOL_BUCKETS)[number];

export type CrmPoolCounts = {
  common_pool_queued: number;
  general_queued: number;
  vendor_offboarding_queued: number;
  assigned_active: number;
  stop_care_proposed_count: number;
  stop_care_archived: number;
};

export const CRM_STAGES = [
  "NEW",
  "CONTACTING",
  "INTERVIEW_SCHEDULED",
  "PENDING_INTAKE",
  "CONVERTED",
  "CLOSED_NO_CONVERT",
] as const;
export type CrmStage = (typeof CRM_STAGES)[number];

export const CRM_MUTABLE_STAGES = [
  "NEW",
  "CONTACTING",
  "INTERVIEW_SCHEDULED",
  "CLOSED_NO_CONVERT",
] as const;
export type CrmMutableStage = (typeof CRM_MUTABLE_STAGES)[number];

export const CRM_KANBAN_STAGES = [
  "NEW",
  "CONTACTING",
  "INTERVIEW_SCHEDULED",
  "PENDING_INTAKE",
] as const;
export type CrmKanbanStage = (typeof CRM_KANBAN_STAGES)[number];

export const CRM_SOURCE_CHANNELS = [
  "MANUAL",
  "WEB_PORTAL",
  "ZALO_OA",
  "FACEBOOK",
  "OFFBOARDING",
  "OTHER",
] as const;
export type CrmSourceChannel = (typeof CRM_SOURCE_CHANNELS)[number];

export const CRM_MANUAL_SOURCE_CHANNELS = [
  "MANUAL",
  "ZALO_OA",
  "FACEBOOK",
  "OTHER",
] as const;
export type CrmManualSourceChannel = (typeof CRM_MANUAL_SOURCE_CHANNELS)[number];

export const CRM_ATTEMPT_CHANNELS = [
  "CALL",
  "ZALO",
  "SMS",
  "FACEBOOK",
  "IN_PERSON",
  "OTHER",
] as const;
export type CrmAttemptChannel = (typeof CRM_ATTEMPT_CHANNELS)[number];

export const CRM_ATTEMPT_DIRECTIONS = ["OUTBOUND", "INBOUND"] as const;
export type CrmAttemptDirection = (typeof CRM_ATTEMPT_DIRECTIONS)[number];

export const CRM_ATTEMPT_OUTCOMES = [
  "CONNECTED_INTERESTED",
  "CONNECTED_CALLBACK",
  "CONNECTED_SCHEDULED_INTERVIEW",
  "CONNECTED_NOT_INTERESTED",
  "CONNECTED_DO_NOT_CONTACT",
  "NO_ANSWER",
  "BUSY",
  "UNREACHABLE",
  "WRONG_NUMBER",
  "INBOUND_MESSAGE",
  "OTHER",
] as const;
export type CrmAttemptOutcome = (typeof CRM_ATTEMPT_OUTCOMES)[number];

export const CRM_LEGACY_ATTEMPT_OUTCOMES = [
  "CONNECTED_SCHEDULED_JOINING",
] as const;
export type CrmLegacyAttemptOutcome = (typeof CRM_LEGACY_ATTEMPT_OUTCOMES)[number];
export type CrmReadableAttemptOutcome = CrmAttemptOutcome | CrmLegacyAttemptOutcome;

export const CRM_ATTEMPT_OUTCOME_LABELS: Readonly<Record<CrmAttemptOutcome, string>> = {
  CONNECTED_INTERESTED: "Nghe máy - Quan tâm",
  CONNECTED_CALLBACK: "Nghe máy - Hẹn gọi lại",
  CONNECTED_SCHEDULED_INTERVIEW: "Chốt lịch phỏng vấn",
  CONNECTED_NOT_INTERESTED: "Không có nhu cầu",
  CONNECTED_DO_NOT_CONTACT: "Từ chối / Chặn liên hệ",
  NO_ANSWER: "Không nghe máy",
  BUSY: "Máy bận",
  UNREACHABLE: "Thuê bao / Không liên lạc được",
  WRONG_NUMBER: "Sai số",
  INBOUND_MESSAGE: "Khách chủ động nhắn",
  OTHER: "Ghi chú khác",
};

const CRM_LEGACY_ATTEMPT_OUTCOME_LABELS: Readonly<Record<CrmLegacyAttemptOutcome, string>> = {
  CONNECTED_SCHEDULED_JOINING: "Chốt lịch phỏng vấn",
};

export function formatCrmAttemptOutcomeLabel(code: string | null | undefined): string {
  if (!code) return "";
  if (Object.prototype.hasOwnProperty.call(CRM_ATTEMPT_OUTCOME_LABELS, code)) {
    return CRM_ATTEMPT_OUTCOME_LABELS[code as CrmAttemptOutcome];
  }
  if (Object.prototype.hasOwnProperty.call(CRM_LEGACY_ATTEMPT_OUTCOME_LABELS, code)) {
    return CRM_LEGACY_ATTEMPT_OUTCOME_LABELS[code as CrmLegacyAttemptOutcome];
  }
  return code;
}

export const CRM_APPOINTMENT_KINDS = ["CALLBACK", "INTERVIEW"] as const;
export type CrmAppointmentKind = (typeof CRM_APPOINTMENT_KINDS)[number];

export const CRM_APPOINTMENT_STATUSES = [
  "SCHEDULED",
  "COMPLETED",
  "NO_SHOW",
  "CANCELLED",
] as const;
export type CrmAppointmentStatus = (typeof CRM_APPOINTMENT_STATUSES)[number];

export const CRM_SCHEDULE_FILTERS = [
  "OVERDUE",
  "TODAY",
  "TOMORROW",
  "NEXT_7_DAYS",
  "SCHEDULED",
  "UNSCHEDULED",
  "UNWORKED",
] as const;
export type CrmScheduleFilter = (typeof CRM_SCHEDULE_FILTERS)[number];

export const CRM_TAG_COLOR_KEYS = [
  "sky",
  "teal",
  "blue",
  "indigo",
  "amber",
  "emerald",
  "orange",
  "rose",
  "violet",
  "slate",
] as const;
export type CrmTagColorKey = (typeof CRM_TAG_COLOR_KEYS)[number];

export const CRM_TAG_MODES = ["SET", "ADD", "REMOVE"] as const;
export type CrmTagMode = (typeof CRM_TAG_MODES)[number];

export const CRM_ASSIGNMENT_ORIGINS = [
  "MANUAL_ASSIGN",
  "SELF_CLAIM",
  "PRIORITY_OFFBOARDING_RECRUITER",
  "PRIORITY_WEB_PROJECT_PM",
  "PRIORITY_OFFBOARDING_VENDOR_PM",
  "WEIGHTED_AUTO_DISPATCH",
  "MANUAL_CREATE",
  "INBOX_ASSIGN",
] as const;
export type CrmAssignmentOrigin = (typeof CRM_ASSIGNMENT_ORIGINS)[number];

export const CRM_ASSIGNMENT_ORIGIN_LABELS: Readonly<Record<CrmAssignmentOrigin, string>> = {
  MANUAL_ASSIGN: "Quản lý giao thủ công",
  SELF_CLAIM: "Tự nhận từ Kho Lead",
  PRIORITY_OFFBOARDING_RECRUITER: "Ưu tiên Người tuyển gốc",
  PRIORITY_WEB_PROJECT_PM: "Ưu tiên QLDA dự án (Web)",
  PRIORITY_OFFBOARDING_VENDOR_PM: "Ưu tiên QLDA dự án gần nhất (NLĐ Vendor nghỉ)",
  WEIGHTED_AUTO_DISPATCH: "Chia tự động theo Trọng số",
  MANUAL_CREATE: "Tạo thủ công",
  INBOX_ASSIGN: "Phân công từ Hộp thư",
};

export function formatCrmAssignmentOriginLabel(
  origin: string | null | undefined,
): string | null {
  if (!origin) return null;
  if (Object.prototype.hasOwnProperty.call(CRM_ASSIGNMENT_ORIGIN_LABELS, origin)) {
    return CRM_ASSIGNMENT_ORIGIN_LABELS[origin as CrmAssignmentOrigin];
  }
  return origin;
}

export const CRM_DISPATCH_WEIGHT_SOURCES = [
  "MANUAL_BOD",
  "KPI_AUTO",
  "AI_SCORED",
] as const;
export type CrmDispatchWeightSource = (typeof CRM_DISPATCH_WEIGHT_SOURCES)[number];

export const CRM_ASSIGN_ACTIONS = [
  "CLAIM",
  "ASSIGN",
  "REASSIGN",
  "RECLAIM_EXPIRED",
  "RELEASE_TO_QUEUE",
  "RECALL_TO_POOL",
  "AUTO_DISPATCH_WEIGHTED",
  "ASSIGN_TO_LAST_PROJECT_PM",
] as const;
export type CrmAssignAction = (typeof CRM_ASSIGN_ACTIONS)[number];

export const CRM_RECONCILE_STATUSES = [
  "PENDING_RECONCILE",
  "CONFIRMED",
  "REJECTED",
  "ALL",
] as const;
export type CrmReconcileStatus = (typeof CRM_RECONCILE_STATUSES)[number];

export const CRM_RECONCILE_DECISIONS = ["APPROVE", "REJECT"] as const;
export type CrmReconcileDecision = (typeof CRM_RECONCILE_DECISIONS)[number];

export const CRM_PRESET_SCOPES = ["SHARED", "PERSONAL"] as const;
export type CrmPresetScope = (typeof CRM_PRESET_SCOPES)[number];

export const CRM_NOTIFICATION_KINDS = [
  "PROJECT_APPOINTMENT",
  "PROJECT_HANDOFF",
  "PROJECT_HANDOFF_REJECTED",
  "INTAKE_MISMATCH_ALERT",
  "ATTRIBUTION_DISPUTE_OPENED",
  "ATTRIBUTION_DISPUTE_RESOLVED",
  "WORKER_RETURNED_TO_WORK",
] as const;
export type CrmNotificationKind = (typeof CRM_NOTIFICATION_KINDS)[number];

export const CRM_ATTRIBUTION_DISPUTE_STATUSES = [
  "OPEN",
  "APPROVED_FOR_CLAIMANT",
  "REJECTED",
  "CANCELLED",
] as const;
export type CrmAttributionDisputeStatus =
  (typeof CRM_ATTRIBUTION_DISPUTE_STATUSES)[number];

export const CRM_ATTRIBUTION_DISPUTE_FILTER_STATUSES = [
  "OPEN",
  "APPROVED_FOR_CLAIMANT",
  "REJECTED",
  "CANCELLED",
  "ALL",
] as const;
export type CrmAttributionDisputeFilterStatus =
  (typeof CRM_ATTRIBUTION_DISPUTE_FILTER_STATUSES)[number];

export const CRM_ATTRIBUTION_DISPUTE_DECISIONS = [
  "APPROVE_CLAIMANT",
  "REJECT",
] as const;
export type CrmAttributionDisputeDecision =
  (typeof CRM_ATTRIBUTION_DISPUTE_DECISIONS)[number];

export const CRM_QLDA_DISPUTE_RESPONSE_STATUSES = [
  "PENDING",
  "HANDLED",
  "DECLINED",
] as const;
export type CrmQldaDisputeResponseStatus =
  (typeof CRM_QLDA_DISPUTE_RESPONSE_STATUSES)[number];

export const CRM_QLDA_DISPUTE_DECISIONS = ["HANDLED", "DECLINED"] as const;
export type CrmQldaDisputeDecision = (typeof CRM_QLDA_DISPUTE_DECISIONS)[number];

export type CrmErrorCode =
  | "NOT_FOUND"
  | "UNAUTHENTICATED"
  | "ACTOR_NOT_AVAILABLE"
  | "CSRF_ORIGIN_MISMATCH"
  | "DISALLOWED_AUTHORITY_HEADER"
  | "PAYLOAD_TOO_LARGE"
  | "INVALID_JSON"
  | "INVALID_QUERY"
  | "CRM_VALIDATION_ERROR"
  | "TARGET_PROJECT_REQUIRED"
  | "SYSTEM_TAG_CODE_IMMUTABLE"
  | "WORKER_CCCD_12_INVALID"
  | "WORKER_DISPLAY_NAME_INVALID"
  | "IDEMPOTENCY_KEY_INVALID"
  | "CRM_TARGET_USER_INVALID"
  | "CRM_FORBIDDEN"
  | "CRM_SELF_CLAIM_DISABLED"
  | "CRM_SELF_RECLAIM_FORBIDDEN"
  | "CRM_NOT_FOUND"
  | "CARE_CYCLE_NOT_FOUND"
  | "CONVERSION_NOT_FOUND"
  | "APPOINTMENT_NOT_FOUND"
  | "PRESET_NOT_FOUND"
  | "CAMPAIGN_NOT_FOUND"
  | "TAG_NOT_FOUND"
  | "WORKER_NOT_FOUND"
  | "ENTRY_NOT_FOUND"
  | "DISPUTE_NOT_FOUND"
  | "CRM_CONFLICT"
  | "VERSION_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "CAMPAIGN_CODE_CONFLICT"
  | "TAG_CODE_CONFLICT"
  | "CYCLE_ALREADY_CLOSED"
  | "CYCLE_MUST_BE_ASSIGNED"
  | "CONVERSION_NOT_PENDING_RECONCILE"
  | "HANDOFF_NOT_PENDING"
  | "MISMATCH_NOT_PENDING"
  | "DISPUTE_OPEN_CANNOT_ACKNOWLEDGE"
  | "ENTRY_NOT_ELIGIBLE"
  | "ENTRY_ALREADY_CONFIRMED"
  | "DISPUTE_ALREADY_OPEN"
  | "DISPUTE_NOT_OPEN"
  | "DISPUTE_QLDA_ALREADY_RESPONDED"
  | "DISPUTE_REQUIRES_STEP4_HANDOFF"
  | "CONTACT_ALREADY_LINKED_TO_OTHER_WORKER"
  | "WORKER_ALREADY_LINKED_TO_OTHER_CONTACT"
  | "WORKER_IDENTITY_REVIEW_REQUIRED"
  | "WORKER_IDENTITY_DUPLICATE_CCCD"
  | "CRM_UNAVAILABLE";

export function crmHttpStatusForError(code: CrmErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "CSRF_ORIGIN_MISMATCH":
    case "DISALLOWED_AUTHORITY_HEADER":
    case "CRM_FORBIDDEN":
    case "CRM_SELF_CLAIM_DISABLED":
    case "CRM_SELF_RECLAIM_FORBIDDEN":
      return 403;
    case "NOT_FOUND":
    case "CRM_NOT_FOUND":
    case "CARE_CYCLE_NOT_FOUND":
    case "CONVERSION_NOT_FOUND":
    case "APPOINTMENT_NOT_FOUND":
    case "PRESET_NOT_FOUND":
    case "CAMPAIGN_NOT_FOUND":
    case "TAG_NOT_FOUND":
    case "WORKER_NOT_FOUND":
    case "ENTRY_NOT_FOUND":
    case "DISPUTE_NOT_FOUND":
      return 404;
    case "CRM_CONFLICT":
    case "VERSION_CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
    case "CAMPAIGN_CODE_CONFLICT":
    case "TAG_CODE_CONFLICT":
    case "CYCLE_ALREADY_CLOSED":
    case "CYCLE_MUST_BE_ASSIGNED":
    case "CONVERSION_NOT_PENDING_RECONCILE":
    case "HANDOFF_NOT_PENDING":
    case "MISMATCH_NOT_PENDING":
    case "DISPUTE_OPEN_CANNOT_ACKNOWLEDGE":
    case "ENTRY_NOT_ELIGIBLE":
    case "ENTRY_ALREADY_CONFIRMED":
    case "DISPUTE_ALREADY_OPEN":
    case "DISPUTE_NOT_OPEN":
    case "DISPUTE_QLDA_ALREADY_RESPONDED":
    case "DISPUTE_REQUIRES_STEP4_HANDOFF":
    case "CONTACT_ALREADY_LINKED_TO_OTHER_WORKER":
    case "WORKER_ALREADY_LINKED_TO_OTHER_CONTACT":
    case "WORKER_IDENTITY_REVIEW_REQUIRED":
    case "WORKER_IDENTITY_DUPLICATE_CCCD":
      return 409;
    case "PAYLOAD_TOO_LARGE":
      return 413;
    case "CRM_UNAVAILABLE":
      return 500;
    case "INVALID_JSON":
    case "INVALID_QUERY":
    case "CRM_VALIDATION_ERROR":
    case "TARGET_PROJECT_REQUIRED":
    case "SYSTEM_TAG_CODE_IMMUTABLE":
    case "WORKER_CCCD_12_INVALID":
    case "WORKER_DISPLAY_NAME_INVALID":
    case "IDEMPOTENCY_KEY_INVALID":
    case "CRM_TARGET_USER_INVALID":
      return 400;
  }
}

export const crmUuidSchema = z
  .string()
  .trim()
  .regex(UUID_REGEX, "Invalid UUID")
  .transform((value) => value.toLowerCase());

const SINGLE_LINE_CONTROL_CHARS = /[\x00-\x1F\x7F]/;
const MULTILINE_CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CAMPAIGN_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const TAG_CODE_RE = /^[A-Z0-9][A-Z0-9_]{0,63}$/;

export function normalizeCrmPhone(raw: string): string | null {
  if (typeof raw !== "string") return null;
  return normalizeVietnamPhone(raw.replace(/[()]/g, ""));
}

export function normalizeCrmCccd12(raw: string): string | null {
  if (typeof raw !== "string" || SINGLE_LINE_CONTROL_CHARS.test(raw)) return null;
  const cleaned = raw.replace(/[\s.-]+/g, "");
  if (!/^[0-9]{12}$/.test(cleaned) || cleaned === "000000000000") return null;
  return cleaned;
}

export function normalizeCrmDisputeLookupKey(raw: string): string | null {
  if (typeof raw !== "string" || SINGLE_LINE_CONTROL_CHARS.test(raw) || /[%_*]/.test(raw)) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const cccd = normalizeCrmCccd12(trimmed);
  if (cccd) return cccd;
  return normalizeCrmPhone(trimmed);
}

export function isValidIsoDateOnly(raw: string): boolean {
  const match = ISO_DATE_RE.exec(raw);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() + 1 === month &&
    dt.getUTCDate() === day
  );
}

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

const optionalMultilineText = (maxLength: number) =>
  z
    .union([z.string(), z.null(), z.undefined()])
    .optional()
    .transform((val, ctx) => {
      if (val === undefined || val === null) return null;
      if (MULTILINE_CONTROL_CHARS.test(val)) {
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

const optionalUuid = z
  .union([crmUuidSchema, z.literal(""), z.null(), z.undefined()])
  .optional()
  .transform((val) => (val === undefined || val === null || val === "" ? null : val));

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

const optionalIsoDateOnly = z
  .union([z.string(), z.null(), z.undefined()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null) return null;
    const trimmed = val.trim();
    if (trimmed.length === 0) return null;
    if (!isValidIsoDateOnly(trimmed)) {
      ctx.addIssue({ code: "custom", message: "Invalid YYYY-MM-DD date" });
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

export const crmRoleCodeSchema = z.enum(CRM_ROLE_CODES);

export const crmBranchRefSchema = z.object({
  branch_id: z.string(),
  branch_code: z.string(),
  display_name: z.string(),
});
export type CrmBranchRef = z.output<typeof crmBranchRefSchema>;

export const crmAccessSchema = z
  .object({
    can_access: z.boolean(),
    is_full_admin: z.boolean(),
    roles: z.array(crmRoleCodeSchema),
    can_operate_leads: z.boolean(),
    can_self_claim_queue: z.boolean(),
    can_manage_crm: z.boolean(),
    can_resolve_disputes: z.boolean().optional(),
    can_admin_crm: z.boolean(),
    can_view_bod_analytics: z.boolean(),
    is_telesale: z.boolean().optional(),
    is_branch_scoped_manager: z.boolean().optional(),
    managed_branch_ids: z.array(z.string()).optional(),
    managed_branches: z.array(crmBranchRefSchema).optional(),
    actor_person_id: z.string().nullable(),
  })
  .transform((val) => ({
    ...val,
    can_resolve_disputes: Boolean(val.can_resolve_disputes ?? val.can_manage_crm),
    is_telesale: Boolean(val.is_telesale ?? false),
    is_branch_scoped_manager: Boolean(val.is_branch_scoped_manager ?? false),
    managed_branch_ids: val.managed_branch_ids ?? [],
    managed_branches: val.managed_branches ?? [],
  }));
export type CrmAccess = z.output<typeof crmAccessSchema>;

export const crmTagRefSchema = z.object({
  tag_id: z.string(),
  code: z.string(),
  label: z.string(),
  color_key: z.enum(CRM_TAG_COLOR_KEYS),
  stage_hint: z.enum(CRM_STAGES).nullable(),
});
export type CrmTagRef = z.output<typeof crmTagRefSchema>;

export const crmTagSchema = crmTagRefSchema.extend({
  sort_order: z.number().int(),
  is_system_seed: z.boolean(),
  active: z.boolean(),
  version: z.number().int(),
  created_at: z.string().nullable().optional(),
  updated_at: z.string().nullable().optional(),
});
export type CrmTag = z.output<typeof crmTagSchema>;

export const crmCatalogTagSchema = crmTagRefSchema.extend({
  sort_order: z.number().int(),
  is_system_seed: z.boolean(),
  active: z.boolean().optional(),
});
export type CrmCatalogTag = z.output<typeof crmCatalogTagSchema>;

export const crmLinkedWorkerProfileSchema = z.object({
  worker_id: z.string(),
  worker_code: z.string().nullable(),
  has_cccd_12: z.boolean(),
  national_id_12: z.string().nullable(),
  display_name: z.string().nullable(),
  date_of_birth: z.string().nullable(),
  gender: z.string().nullable(),
  address: z.string().nullable(),
});

export const crmCycleIntakeStatusSchema = z.object({
  conversion_id: z.string(),
  conversion_status: z.enum([
    "WAITING_ENTRY",
    "PENDING_RECONCILE",
    "CONFIRMED",
    "REJECTED",
  ]),
  match_tier: z.enum([
    "TIER1_WORKER_ID",
    "TIER2_HANDOFF_PHONE",
    "TIER3_MANAGER_RECONCILED",
  ]),
  target_project_id: z.string().nullable(),
  target_project_name: z.string().nullable(),
  advisor_app_user_id: z.string().nullable(),
  advisor_display_name: z.string().nullable(),
  advisor_recruiter_id: z.string().nullable().optional(),
  handoff_note: z.string().nullable(),
  candidate_entry_id: z.string().nullable(),
  actual_employee_code: z.string().nullable(),
  actual_project_id: z.string().nullable(),
  actual_project_name: z.string().nullable(),
  actual_provider_type: z.string().nullable(),
  actual_recruiter_id: z.string().nullable(),
  actual_recruiter_name: z.string().nullable(),
  intake_confirmation_status: z.string().nullable(),
  first_work_date: z.string().nullable(),
  project_mismatch: z.boolean(),
  source_mismatch: z.boolean(),
  has_mismatch: z.boolean(),
  match_confidence_note: z.string().nullable(),
  open_dispute_id: z.string().nullable(),
  open_dispute_qlda_status: z.enum(CRM_QLDA_DISPUTE_RESPONSE_STATUSES).nullable().optional(),
  open_dispute_qlda_note: z.string().nullable().optional(),
  open_dispute_qlda_responder_name: z.string().nullable().optional(),
  can_acknowledge_or_dispute: z.boolean(),
});
export type CrmCycleIntakeStatus = z.output<typeof crmCycleIntakeStatusSchema>;

export const crmCareCycleDetailSchema = z.object({
  cycle: z.object({
    care_cycle_id: z.string(),
    contact_id: z.string(),
    queue_state: z.enum(CRM_QUEUE_STATES),
    stage: z.enum(CRM_STAGES),
    phone_masked: z.boolean(),
    tags: z.array(crmTagRefSchema),
    assigned_app_user_id: z.string().nullable(),
    assigned_display_name: z.string().nullable(),
    assigned_person_id: z.string().nullable(),
    assigned_at: z.string().nullable(),
    assignment_origin: z.enum(CRM_ASSIGNMENT_ORIGINS).nullable(),
    priority_reclaim_due_at: z.string().nullable(),
    previous_assigned_app_user_id: z.string().nullable(),
    previous_assigned_display_name: z.string().nullable().optional(),
    last_reclaim_reason: z.string().nullable(),
    reclaimed_to_pool_count: z.number().int(),
    first_attempt_at: z.string().nullable(),
    last_attempt_at: z.string().nullable(),
    last_meaningful_touch_at: z.string().nullable(),
    last_outcome_code: z.string().nullable(),
    next_action_due_at: z.string().nullable(),
    latest_source_channel: z.enum(CRM_SOURCE_CHANNELS).nullable(),
    latest_source_at: z.string().nullable(),
    target_project_id: z.string().nullable(),
    target_project_name: z.string().nullable(),
    target_industrial_park_id: z.string().nullable(),
    target_industrial_park_name: z.string().nullable(),
    target_brief_id: z.string().nullable(),
    has_new_inbound_touch: z.boolean(),
    reapplied_after_dnc: z.boolean(),
    close_reason_code: z.string().nullable(),
    close_note: z.string().nullable(),
    closed_at: z.string().nullable(),
    offboarding_origin_kind: z.enum(CRM_OFFBOARDING_ORIGIN_KINDS).nullable().optional(),
    offboarding_partner_name: z.string().nullable().optional(),
    offboarding_last_project_id: z.string().nullable().optional(),
    offboarding_last_project_name: z.string().nullable().optional(),
    offboarding_last_off_date: z.string().nullable().optional(),
    days_since_off: z.number().int().nullable().optional(),
    offboarding_leave_reason: z.string().nullable().optional(),
    stop_care_proposed_at: z.string().nullable().optional(),
    stop_care_proposed_by_app_user_id: z.string().nullable().optional(),
    stop_care_proposed_by_display_name: z.string().nullable().optional(),
    stop_care_proposed_reason_code: z.enum(CRM_STOP_CARE_REASON_CODES).nullable().optional(),
    stop_care_proposed_note: z.string().nullable().optional(),
    archived_to_stop_care: z.boolean().optional(),
    stop_care_at: z.string().nullable().optional(),
    stop_care_by_app_user_id: z.string().nullable().optional(),
    stop_care_by_display_name: z.string().nullable().optional(),
    stop_care_reason_code: z.enum(CRM_STOP_CARE_REASON_CODES).nullable().optional(),
    stop_care_note: z.string().nullable().optional(),
    version: z.number().int(),
    created_at: z.string(),
    updated_at: z.string(),
  }),
  protection_expires_at: z.string().nullable(),
  contact: z.object({
    contact_id: z.string(),
    full_name: z.string(),
    birth_year: z.number().int().nullable(),
    gender: z.string().nullable(),
    desired_province_id: z.string().nullable(),
    desired_industrial_park_id: z.string().nullable(),
    desired_project_id: z.string().nullable(),
    area_text: z.string().nullable(),
    demand_note: z.string().nullable(),
    do_not_contact: z.boolean(),
    dnc_reason: z.string().nullable(),
    dnc_marked_at: z.string().nullable(),
    worker_id: z.string().nullable(),
    worker_code: z.string().nullable(),
    version: z.number().int(),
  }),
  linked_worker_profile: crmLinkedWorkerProfileSchema.nullable().optional(),
  intake_status: crmCycleIntakeStatusSchema.nullable().optional(),
  phones: z.array(
    z.object({
      contact_phone_id: z.string(),
      phone_normalized: z.string(),
      is_primary: z.boolean(),
      is_shared_phone: z.boolean(),
      active: z.boolean(),
    }),
  ),
  lead_sources: z.array(
    z.object({
      lead_source_id: z.string(),
      source_channel: z.enum(CRM_SOURCE_CHANNELS),
      campaign_id: z.string().nullable(),
      campaign_code: z.string().nullable(),
      campaign_name: z.string().nullable(),
      brief_id: z.string().nullable(),
      application_id: z.string().nullable(),
      offboarding_entry_id: z.string().nullable(),
      external_ref: z.string().nullable(),
      raw_context: z.record(z.string(), z.unknown()),
      captured_at: z.string(),
    }),
  ),
  attempts: z.array(
    z.object({
      attempt_id: z.string(),
      actor_app_user_id: z.string(),
      actor_display_name: z.string(),
      channel: z.enum(CRM_ATTEMPT_CHANNELS),
      direction: z.enum(CRM_ATTEMPT_DIRECTIONS),
      outcome_code: z.enum([...CRM_ATTEMPT_OUTCOMES, ...CRM_LEGACY_ATTEMPT_OUTCOMES]),
      is_meaningful_two_way: z.boolean(),
      summary_note: z.string().nullable(),
      next_action_due_at: z.string().nullable(),
      created_at: z.string(),
    }),
  ),
  appointments: z.array(
    z.object({
      appointment_id: z.string(),
      appointment_kind: z.enum(CRM_APPOINTMENT_KINDS),
      status: z.enum(CRM_APPOINTMENT_STATUSES),
      scheduled_at: z.string(),
      scheduled_date_vn: z.string(),
      target_project_id: z.string().nullable(),
      target_industrial_park_id: z.string().nullable(),
      handoff_phone_normalized: z.string().nullable(),
      note: z.string().nullable(),
      version: z.number().int(),
    }),
  ),
  conversions: z.array(
    z.object({
      conversion_id: z.string(),
      marketing_owner_app_user_id: z.string(),
      marketing_owner_person_id: z.string().nullable(),
      match_tier: z.enum([
        "TIER1_WORKER_ID",
        "TIER2_HANDOFF_PHONE",
        "TIER3_MANAGER_RECONCILED",
      ]),
      status: z.enum([
        "WAITING_ENTRY",
        "PENDING_RECONCILE",
        "CONFIRMED",
        "REJECTED",
      ]),
      protection_expires_at: z.string(),
      worker_id: z.string().nullable(),
      entry_id: z.string().nullable(),
      candidate_entry_id: z.string().nullable(),
      target_project_id: z.string().nullable(),
      handoff_note: z.string().nullable().optional(),
      match_confidence_note: z.string().nullable(),
      reconcile_reason: z.string().nullable(),
      reconciled_at: z.string().nullable(),
      confirmed_at: z.string().nullable(),
      version: z.number().int(),
    }),
  ),
});

export const crmManagedProjectAppointmentSchema = z.object({
  appointment_id: z.string(),
  care_cycle_id: z.string(),
  contact_id: z.string(),
  full_name: z.string(),
  phone_normalized: z.string().nullable(),
  worker_code: z.string().nullable(),
  scheduled_at: z.string(),
  project_id: z.string().nullable(),
  project_name: z.string().nullable(),
  assigned_app_user_id: z.string().nullable(),
  assigned_display_name: z.string().nullable(),
  location_text: z.string().nullable(),
  note: z.string().nullable(),
});
export type CrmManagedProjectAppointment = z.output<typeof crmManagedProjectAppointmentSchema>;

export const crmTodayWorkspaceSchema = z.object({
  today_vn: z.string(),
  counts: z.object({
    overdue_callbacks: z.number().int(),
    due_today_callbacks: z.number().int(),
    new_inbound_touches: z.number().int(),
    today_interviews: z.number().int(),
    today_joinings: z.number().int(),
    my_assigned_open: z.number().int(),
    common_pool_queued: z.number().int().optional(),
    queued_available: z.number().int(),
    vendor_queued_available: z.number().int().optional(),
    stop_care_proposed_count: z.number().int().optional(),
    stop_care_archived: z.number().int().optional(),
    pending_reconcile: z.number().int(),
  }),
  due_cycles: z.array(
    z.object({
      care_cycle_id: z.string(),
      contact_id: z.string(),
      full_name: z.string(),
      primary_phone: z.string().nullable(),
      stage: z.enum(CRM_STAGES),
      assignment_origin: z.enum(CRM_ASSIGNMENT_ORIGINS).nullable(),
      priority_reclaim_due_at: z.string().nullable(),
      previous_assigned_app_user_id: z.string().nullable(),
      previous_assigned_display_name: z.string().nullable().optional(),
      last_reclaim_reason: z.string().nullable(),
      reclaimed_to_pool_count: z.number().int(),
      last_outcome_code: z.string().nullable(),
      next_action_due_at: z.string().nullable(),
      has_new_inbound_touch: z.boolean(),
      reapplied_after_dnc: z.boolean(),
      target_project_id: z.string().nullable(),
      target_project_name: z.string().nullable(),
      offboarding_origin_kind: z.enum(CRM_OFFBOARDING_ORIGIN_KINDS).nullable().optional(),
      offboarding_partner_name: z.string().nullable().optional(),
      offboarding_last_project_id: z.string().nullable().optional(),
      offboarding_last_project_name: z.string().nullable().optional(),
      offboarding_last_off_date: z.string().nullable().optional(),
      offboarding_leave_reason: z.string().nullable().optional(),
      stop_care_proposed_at: z.string().nullable().optional(),
      stop_care_proposed_reason_code: z.enum(CRM_STOP_CARE_REASON_CODES).nullable().optional(),
      tags: z.array(crmTagRefSchema),
      version: z.number().int(),
    }),
  ),
  today_appointments: z.array(
    z.object({
      appointment_id: z.string(),
      care_cycle_id: z.string(),
      contact_id: z.string(),
      full_name: z.string(),
      appointment_kind: z.enum(CRM_APPOINTMENT_KINDS),
      status: z.enum(CRM_APPOINTMENT_STATUSES),
      scheduled_at: z.string(),
      scheduled_date_vn: z.string(),
      target_project_id: z.string().nullable(),
      target_project_name: z.string().nullable(),
      handoff_phone_normalized: z.string().nullable(),
      note: z.string().nullable(),
      version: z.number().int(),
    }),
  ),
  managed_project_appointments: z.array(crmManagedProjectAppointmentSchema).optional(),
});

export const crmCatalogsSchema = z.object({
  projects: z.array(
    z.object({
      project_id: z.string(),
      display_name: z.string(),
      active: z.boolean().optional(),
    }),
  ),
  industrial_parks: z.array(
    z.object({
      industrial_park_id: z.string(),
      industrial_park_code: z.string().optional(),
      display_name: z.string(),
      province_id: z.string().nullable(),
      province_name: z.string().nullable().optional(),
      active: z.boolean().optional(),
    }),
  ),
  provinces: z.array(
    z.object({
      province_id: z.string(),
      province_code: z.string().optional(),
      display_name: z.string(),
      active: z.boolean().optional(),
    }),
  ),
  active_campaigns: z.array(
    z.object({
      campaign_id: z.string(),
      code: z.string(),
      name: z.string(),
      channel_hint: z.enum(CRM_SOURCE_CHANNELS).nullable(),
      target_project_id: z.string().nullable(),
      target_industrial_park_id: z.string().nullable(),
      active: z.boolean().optional(),
      version: z.number().int().optional(),
      updated_at: z.string().optional(),
    }),
  ),
  tags: z.array(crmCatalogTagSchema),
  crm_assignees: z.array(
    z.object({
      app_user_id: z.string(),
      display_name: z.string(),
      roles: z.array(crmRoleCodeSchema),
      is_telesale: z.boolean().optional(),
    }),
  ),
});

export type CrmPagination = {
  page: number;
  page_size: number;
  total_count: number;
  total_pages: number;
};

export type CrmCareCycleItem = {
  care_cycle_id: string;
  contact_id: string;
  full_name: string;
  primary_phone: string | null;
  phone_masked: boolean;
  do_not_contact: boolean;
  worker_id: string | null;
  worker_code?: string | null;
  queue_state: CrmQueueState;
  stage: CrmStage;
  assigned_app_user_id: string | null;
  assigned_display_name: string | null;
  assigned_person_id: string | null;
  assigned_at: string | null;
  assignment_origin: CrmAssignmentOrigin | null;
  priority_reclaim_due_at: string | null;
  previous_assigned_app_user_id: string | null;
  previous_assigned_display_name?: string | null;
  last_reclaim_reason: string | null;
  reclaimed_to_pool_count: number;
  first_attempt_at: string | null;
  last_attempt_at: string | null;
  last_meaningful_touch_at: string | null;
  last_outcome_code: CrmAttemptOutcome | string | null;
  next_action_due_at: string | null;
  latest_appointment_kind?: CrmAppointmentKind | null;
  latest_appointment_status?: CrmAppointmentStatus | null;
  latest_appointment_at?: string | null;
  latest_source_channel: CrmSourceChannel | null;
  latest_source_at: string | null;
  source_channel_account_id?: string | null;
  source_channel_name?: string | null;
  source_external_account_id?: string | null;
  source_branch_id?: string | null;
  source_branch_code?: string | null;
  source_branch_name?: string | null;
  latest_entry_type?: string | null;
  latest_ad_id?: string | null;
  latest_ad_name?: string | null;
  latest_fb_campaign_name?: string | null;
  unconfigured_facebook_page?: boolean;
  target_project_id: string | null;
  target_project_name: string | null;
  target_industrial_park_id: string | null;
  target_industrial_park_name: string | null;
  target_brief_id: string | null;
  has_new_inbound_touch: boolean;
  reapplied_after_dnc: boolean;
  close_reason_code: string | null;
  closed_at: string | null;
  offboarding_origin_kind?: CrmOffboardingOriginKind | null;
  offboarding_partner_name?: string | null;
  offboarding_last_project_id?: string | null;
  offboarding_last_project_name?: string | null;
  offboarding_last_off_date?: string | null;
  days_since_off?: number | null;
  offboarding_leave_reason?: string | null;
  stop_care_proposed_at?: string | null;
  stop_care_proposed_by_app_user_id?: string | null;
  stop_care_proposed_by_display_name?: string | null;
  stop_care_proposed_reason_code?: CrmStopCareReasonCode | null;
  stop_care_proposed_note?: string | null;
  archived_to_stop_care?: boolean;
  stop_care_at?: string | null;
  stop_care_by_app_user_id?: string | null;
  stop_care_by_display_name?: string | null;
  stop_care_reason_code?: CrmStopCareReasonCode | null;
  stop_care_note?: string | null;
  intake_status?: CrmCycleIntakeStatus | null;
  tags: CrmTagRef[];
  version: number;
  created_at: string;
};

export type CrmContactPhone = {
  contact_phone_id: string;
  phone_normalized: string;
  is_primary: boolean;
  is_shared_phone: boolean;
  active: boolean;
};

export type CrmLeadSource = {
  lead_source_id: string;
  source_channel: CrmSourceChannel;
  campaign_id: string | null;
  campaign_code: string | null;
  campaign_name: string | null;
  brief_id: string | null;
  application_id: string | null;
  offboarding_entry_id: string | null;
  external_ref: string | null;
  raw_context: Record<string, unknown>;
  captured_at: string;
};

export type CrmContactAttempt = {
  attempt_id: string;
  actor_app_user_id: string;
  actor_display_name: string;
  channel: CrmAttemptChannel;
  direction: CrmAttemptDirection;
  outcome_code: CrmReadableAttemptOutcome;
  is_meaningful_two_way: boolean;
  summary_note: string | null;
  next_action_due_at: string | null;
  created_at: string;
};

export type CrmAppointment = {
  appointment_id: string;
  appointment_kind: CrmAppointmentKind;
  status: CrmAppointmentStatus;
  scheduled_at: string;
  scheduled_date_vn: string;
  target_project_id: string | null;
  target_industrial_park_id: string | null;
  handoff_phone_normalized: string | null;
  note: string | null;
  version: number;
};

export type CrmLinkedWorkerProfile = {
  worker_id: string;
  worker_code: string | null;
  has_cccd_12: boolean;
  national_id_12: string | null;
  display_name: string | null;
  date_of_birth: string | null;
  gender: string | null;
  address: string | null;
};

export type CrmConversionRecord = {
  conversion_id: string;
  marketing_owner_app_user_id: string;
  marketing_owner_person_id: string | null;
  match_tier: "TIER1_WORKER_ID" | "TIER2_HANDOFF_PHONE" | "TIER3_MANAGER_RECONCILED";
  status: "WAITING_ENTRY" | "PENDING_RECONCILE" | "CONFIRMED" | "REJECTED";
  protection_expires_at: string;
  worker_id: string | null;
  entry_id: string | null;
  candidate_entry_id: string | null;
  target_project_id: string | null;
  handoff_note?: string | null;
  match_confidence_note: string | null;
  reconcile_reason: string | null;
  reconciled_at: string | null;
  confirmed_at: string | null;
  version: number;
};

export type CrmCareCycleDetail = {
  cycle: {
    care_cycle_id: string;
    contact_id: string;
    queue_state: CrmQueueState;
    stage: CrmStage;
    phone_masked: boolean;
    tags: CrmTagRef[];
    assigned_app_user_id: string | null;
    assigned_display_name: string | null;
    assigned_person_id: string | null;
    assigned_at: string | null;
    assignment_origin: CrmAssignmentOrigin | null;
    priority_reclaim_due_at: string | null;
    previous_assigned_app_user_id: string | null;
    last_reclaim_reason: string | null;
    reclaimed_to_pool_count: number;
    first_attempt_at: string | null;
    last_attempt_at: string | null;
    last_meaningful_touch_at: string | null;
    last_outcome_code: string | null;
    next_action_due_at: string | null;
    latest_source_channel: CrmSourceChannel | null;
    latest_source_at: string | null;
    target_project_id: string | null;
    target_project_name: string | null;
    target_industrial_park_id: string | null;
    target_industrial_park_name: string | null;
    target_brief_id: string | null;
    has_new_inbound_touch: boolean;
    reapplied_after_dnc: boolean;
    close_reason_code: string | null;
    close_note: string | null;
    closed_at: string | null;
    offboarding_origin_kind?: CrmOffboardingOriginKind | null;
    offboarding_partner_name?: string | null;
    offboarding_last_project_id?: string | null;
    offboarding_last_project_name?: string | null;
    offboarding_last_off_date?: string | null;
    days_since_off?: number | null;
    offboarding_leave_reason?: string | null;
    stop_care_proposed_at?: string | null;
    stop_care_proposed_by_app_user_id?: string | null;
    stop_care_proposed_by_display_name?: string | null;
    stop_care_proposed_reason_code?: CrmStopCareReasonCode | null;
    stop_care_proposed_note?: string | null;
    archived_to_stop_care?: boolean;
    stop_care_at?: string | null;
    stop_care_by_app_user_id?: string | null;
    stop_care_by_display_name?: string | null;
    stop_care_reason_code?: CrmStopCareReasonCode | null;
    stop_care_note?: string | null;
    version: number;
    created_at: string;
    updated_at: string;
  };
  protection_expires_at: string | null;
  contact: {
    contact_id: string;
    full_name: string;
    birth_year: number | null;
    gender: string | null;
    desired_province_id: string | null;
    desired_industrial_park_id: string | null;
    desired_project_id: string | null;
    area_text: string | null;
    demand_note: string | null;
    do_not_contact: boolean;
    dnc_reason: string | null;
    dnc_marked_at: string | null;
    worker_id: string | null;
    worker_code: string | null;
    version: number;
  };
  linked_worker_profile?: CrmLinkedWorkerProfile | null;
  intake_status?: CrmCycleIntakeStatus | null;
  phones: CrmContactPhone[];
  lead_sources: CrmLeadSource[];
  attempts: CrmContactAttempt[];
  appointments: CrmAppointment[];
  conversions: CrmConversionRecord[];
};

export type CrmTodayWorkspace = {
  today_vn: string;
  counts: {
    overdue_callbacks: number;
    due_today_callbacks: number;
    new_inbound_touches: number;
    today_interviews: number;
    today_joinings: number;
    my_assigned_open: number;
    common_pool_queued?: number;
    queued_available: number;
    vendor_queued_available?: number;
    stop_care_proposed_count?: number;
    stop_care_archived?: number;
    pending_reconcile: number;
  };
  due_cycles: Array<{
    care_cycle_id: string;
    contact_id: string;
    full_name: string;
    primary_phone: string | null;
    stage: CrmStage;
    assignment_origin: CrmAssignmentOrigin | null;
    priority_reclaim_due_at: string | null;
    previous_assigned_app_user_id: string | null;
    last_reclaim_reason: string | null;
    reclaimed_to_pool_count: number;
    last_outcome_code: string | null;
    next_action_due_at: string | null;
    has_new_inbound_touch: boolean;
    reapplied_after_dnc: boolean;
    target_project_id: string | null;
    target_project_name: string | null;
    offboarding_origin_kind?: CrmOffboardingOriginKind | null;
    offboarding_partner_name?: string | null;
    offboarding_last_project_id?: string | null;
    offboarding_last_project_name?: string | null;
    offboarding_last_off_date?: string | null;
    offboarding_leave_reason?: string | null;
    stop_care_proposed_at?: string | null;
    stop_care_proposed_reason_code?: CrmStopCareReasonCode | null;
    tags: CrmTagRef[];
    version: number;
  }>;
  today_appointments: Array<{
    appointment_id: string;
    care_cycle_id: string;
    contact_id: string;
    full_name: string;
    appointment_kind: CrmAppointmentKind;
    status: CrmAppointmentStatus;
    scheduled_at: string;
    scheduled_date_vn: string;
    target_project_id: string | null;
    target_project_name: string | null;
    handoff_phone_normalized: string | null;
    note: string | null;
    version: number;
  }>;
  managed_project_appointments?: CrmManagedProjectAppointment[];
};

export type CrmCampaignItem = {
  campaign_id: string;
  code: string;
  name: string;
  channel_hint: CrmSourceChannel | null;
  target_project_id: string | null;
  target_project_name?: string | null;
  target_industrial_park_id: string | null;
  target_industrial_park_name?: string | null;
  manager_app_user_id: string | null;
  manager_display_name?: string | null;
  active: boolean;
  version: number;
  updated_at: string;
};

export type CrmReferenceProject = {
  project_id: string;
  display_name: string;
  active?: boolean;
};

export type CrmReferenceIndustrialPark = {
  industrial_park_id: string;
  industrial_park_code?: string;
  display_name: string;
  province_id: string | null;
  province_name?: string | null;
  active?: boolean;
};

export type CrmReferenceProvince = {
  province_id: string;
  province_code?: string;
  display_name: string;
  active?: boolean;
};

export type CrmAssignee = {
  app_user_id: string;
  display_name: string;
  roles: CrmRoleCode[];
  is_telesale?: boolean;
};

export type CrmCatalogBranch = {
  branch_id: string;
  branch_code: string;
  display_name: string;
  branch_kind: "HO" | "BRANCH";
};

export type CrmCatalogChannel = {
  channel_account_id: string;
  channel_kind: "ZALO_OA" | "FACEBOOK_PAGE";
  external_account_id: string;
  display_name: string;
  branch_id: string | null;
  branch_code: string | null;
  branch_name: string | null;
  routing_mode: string;
  active: boolean;
};

export type CrmCatalogs = {
  projects: CrmReferenceProject[];
  industrial_parks: CrmReferenceIndustrialPark[];
  provinces: CrmReferenceProvince[];
  active_campaigns: CrmCampaignItem[];
  tags: CrmCatalogTag[];
  crm_assignees: CrmAssignee[];
  branches?: CrmCatalogBranch[];
  channels?: CrmCatalogChannel[];
};

export type CrmPhoneCheckResult = {
  phone_normalized: string;
  existing_crm: {
    exists: boolean;
    is_shared_phone: boolean;
    do_not_contact: boolean;
    open_queue_state: CrmQueueState | null;
    is_protected: boolean;
    assigned_display_name: string | null;
    protection_expires_at: string | null;
  } | null;
  former_worker: {
    worker_id: string;
    worker_code: string | null;
    display_name: string;
    current_status: string | null;
    last_project_name: string | null;
    last_off_date: string | null;
    days_since_off: number | null;
  } | null;
};

export type CrmTier1CccdConvertResult = {
  conversion: Record<string, unknown>;
  worker_id: string;
  worker_code: string | null;
  created_new_worker: boolean;
  replayed?: boolean;
};

export type CrmPolicySettings = {
  policy_key: "DEFAULT";
  lead_protection_window_days: number;
  appointment_protection_grace_days: number;
  handoff_auto_match_days: number;
  unworked_reclaim_hours: number;
  default_offboarding_cooldown_days: number;
  recare_cooldown_after_closed_cycle_days: number;
  excluded_leave_reason_keywords: string[];
  allow_agent_self_claim_queue: boolean;
  auto_assign_offboarding_to_recruiter: boolean;
  recruiter_offboarding_priority_days: number;
  auto_assign_web_lead_to_pm: boolean;
  web_lead_pm_priority_days: number;
  auto_weighted_dispatch_enabled: boolean;
  auto_assign_vendor_offboarding_to_pm: boolean;
  vendor_offboarding_pm_priority_days: number;
  vendor_offboarding_pm_daily_cap: number;
  auto_assign_ads_lead_to_telesale?: boolean;
  version: number;
  updated_by_app_user_id: string | null;
  updated_at: string;
};

export type CrmDispatchWeightItem = {
  app_user_id: string;
  employee_code: string | null;
  display_name: string;
  department_name: string | null;
  is_telesale?: boolean;
  has_base_crm_role?: boolean;
  allocation_weight: number;
  auto_dispatch_enabled: boolean;
  max_open_assigned: number | null;
  weight_source: CrmDispatchWeightSource;
  note: string | null;
  version: number;
  open_assigned_count: number;
  overdue_open_count: number;
  assigned_last_7d_count: number;
  converted_last_7d_count: number;
};

export type CrmDispatchWeightsResponse = {
  items: CrmDispatchWeightItem[];
  can_edit_weights: boolean;
  can_manage_telesale?: boolean;
  auto_weighted_dispatch_enabled: boolean;
  auto_assign_ads_lead_to_telesale?: boolean;
  active_telesale_count?: number;
};

export type CrmSavedDispatchWeight = {
  app_user_id: string;
  is_telesale?: boolean;
  allocation_weight: number;
  auto_dispatch_enabled: boolean;
  max_open_assigned: number | null;
  weight_source: CrmDispatchWeightSource;
  note: string | null;
  updated_by_app_user_id: string | null;
  version: number;
  created_at: string;
  updated_at: string;
};

export type CrmCleanupStandardPoolResult = {
  dry_run: boolean;
  total_matching: number;
  processed_count: number;
  to_original_recruiter_count: number;
  to_vendor_pm_count: number;
  to_web_pm_count: number;
  to_telesale_count: number;
  archive_no_phone_count: number;
  skipped_no_phone_count: number;
  remaining_queued_count: number;
  remaining_actionable_count: number;
  has_more: boolean;
  active_telesale_count: number;
  replayed?: boolean;
};

export const CRM_RETURNED_TO_WORK_AUDIT_BUCKETS = [
  "COMMON_POOL",
  "VENDOR_POOL",
  "ASSIGNED_UNWORKED",
  "ASSIGNED_WORKED",
] as const;
export type CrmReturnedToWorkAuditBucket =
  (typeof CRM_RETURNED_TO_WORK_AUDIT_BUCKETS)[number];

export type CrmReturnedToWorkAuditMatchKind = "WORKER_ID" | "PHONE";

export type CrmReturnedToWorkPreviewItem = {
  care_cycle_id: string;
  contact_id: string;
  full_name: string;
  worker_code: string | null;
  bucket: CrmReturnedToWorkAuditBucket;
  match_kind: CrmReturnedToWorkAuditMatchKind;
  queue_state: CrmQueueState;
  stage: CrmStage;
  latest_source_channel: CrmSourceChannel | null;
  assigned_display_name: string | null;
  on_project_id: string;
  on_project_name: string;
  on_employee_code: string;
  on_first_work_date: string | null;
  lead_created_at: string;
};

export type CrmAuditReturnedToWorkResult = {
  dry_run: boolean;
  total_detected_count: number;
  total_selected_count: number;
  common_pool_count: number;
  vendor_pool_count: number;
  assigned_unworked_count: number;
  assigned_worked_count: number;
  worker_id_match_count: number;
  phone_match_count: number;
  closed_count: number;
  closed_common_pool_count: number;
  closed_vendor_pool_count: number;
  closed_assigned_unworked_count: number;
  closed_assigned_worked_count: number;
  remaining_selected_count: number;
  has_more: boolean;
  preview_items: CrmReturnedToWorkPreviewItem[];
  replayed?: boolean;
};

export type CrmUpsertDispatchWeightResult = {
  weight: CrmSavedDispatchWeight;
  replayed?: boolean;
};

export type CrmPriorityReclaimCronResult = {
  reclaimed_count: number;
  dispatched_count: number;
  reclaimed_cycle_ids: string[];
  assignments: Array<{
    care_cycle_id: string;
    from_app_user_id: string | null;
    assigned_app_user_id: string;
  }>;
};

export type CrmFilterPreset = {
  preset_id: string;
  name: string;
  scope_kind: CrmPresetScope;
  owner_app_user_id: string;
  filter_payload: Record<string, unknown>;
  version: number;
  updated_at: string;
};

export type CrmPolicyAndPresets = {
  policy: CrmPolicySettings;
  presets: CrmFilterPreset[];
};

export type CrmOffboardingCandidate = {
  entry_id: string;
  worker_id: string | null;
  worker_code: string | null;
  employee_code: string;
  full_name: string;
  phone_normalized: string | null;
  last_project_id: string;
  last_project_name: string;
  last_off_date: string;
  days_since_off: number;
  leave_reason_text: string | null;
  offboarding_origin_kind?: CrmOffboardingOriginKind;
  provider_type?: "hrp" | "vendor";
  collaborator_id?: string | null;
  collaborator_name?: string | null;
  vendor_id?: string | null;
  vendor_name?: string | null;
};

export type CrmOffboardingAppliedPolicy = {
  min_off_days: number;
  recare_cooldown_days: number;
  excluded_keywords: string[];
  only_with_phone: boolean;
};

export type CrmOffboardingListResponse = {
  items: CrmOffboardingCandidate[];
  pagination: CrmPagination;
  applied_policy: CrmOffboardingAppliedPolicy;
};

export type CrmOffboardingPresetFilterPayload = {
  kind?: "OFFBOARDING_FILTER";
  min_off_days?: number | null;
  recare_cooldown_days?: number | null;
  excluded_keywords?: string[] | null;
  project_id?: string | null;
  industrial_park_id?: string | null;
  origin_kind?: CrmOffboardingOriginKind | null;
  search?: string | null;
  only_with_phone?: boolean;
};

export const crmNotificationItemSchema = z.object({
  notification_id: z.string(),
  kind: z.enum(CRM_NOTIFICATION_KINDS),
  care_cycle_id: z.string().nullable(),
  appointment_id: z.string().nullable(),
  dispute_id: z.string().nullable(),
  project_id: z.string().nullable(),
  title: z.string(),
  body: z.string(),
  deep_link_path: z.string(),
  is_read: z.boolean(),
  read_at: z.string().nullable(),
  created_at: z.string(),
});
export type CrmNotificationItem = z.output<typeof crmNotificationItemSchema>;

export const crmNotificationsListResponseSchema = z.object({
  unread_count: z.number().int().min(0),
  items: z.array(crmNotificationItemSchema),
});
export type CrmNotificationsListResponse = z.output<
  typeof crmNotificationsListResponseSchema
>;

export type CrmMarkNotificationsReadResult = {
  updated_count: number;
  unread_count: number;
};

export const crmPmPendingHandoffItemSchema = z.object({
  conversion_id: z.string(),
  care_cycle_id: z.string(),
  worker_id: z.string(),
  worker_code: z.string(),
  full_name: z.string(),
  national_id: z.string().nullable(),
  national_id_masked: z.string().nullable(),
  phone: z.string().nullable(),
  target_project_id: z.string(),
  target_project_name: z.string(),
  advisor_app_user_id: z.string().nullable(),
  advisor_display_name: z.string(),
  advisor_recruiter_id: z.string().nullable().optional(),
  handoff_note: z.string().nullable(),
  created_at: z.string(),
  protection_expires_at: z.string().nullable(),
});
export type CrmPmPendingHandoffItem = z.output<typeof crmPmPendingHandoffItemSchema>;

export const crmQldaPendingDisputeItemSchema = z.object({
  dispute_id: z.string(),
  entry_id: z.string(),
  care_cycle_id: z.string().nullable(),
  worker_id: z.string().nullable(),
  worker_code: z.string().nullable(),
  employee_code: z.string(),
  full_name: z.string(),
  national_id_masked: z.string().nullable(),
  phone: z.string().nullable(),
  project_id: z.string(),
  project_name: z.string(),
  first_work_date: z.string().nullable(),
  live_entry_recruiter_name: z.string().nullable(),
  entry_created_by_display_name: z.string().nullable().optional(),
  claimant_app_user_id: z.string(),
  claimant_display_name: z.string(),
  reason: z.string(),
  qlda_response_status: z.enum(CRM_QLDA_DISPUTE_RESPONSE_STATUSES),
  version: z.number().int(),
  created_at: z.string(),
});
export type CrmQldaPendingDisputeItem = z.output<typeof crmQldaPendingDisputeItemSchema>;

export const crmPmPendingHandoffsListResponseSchema = z.object({
  total_count: z.number().int().min(0),
  items: z.array(crmPmPendingHandoffItemSchema),
  qlda_disputes_count: z.number().int().min(0).optional(),
  qlda_disputes: z.array(crmQldaPendingDisputeItemSchema).optional(),
  actionable_total_count: z.number().int().min(0).optional(),
});
export type CrmPmPendingHandoffsListResponse = z.output<
  typeof crmPmPendingHandoffsListResponseSchema
>;

export type RejectPmHandoffResult = {
  conversion_id: string;
  care_cycle_id: string;
  status: "REJECTED";
  reason: string;
  cycle_stage: CrmStage;
  replayed?: boolean;
};

export const crmDisputeLookupItemSchema = z.object({
  entry_id: z.string(),
  worker_code: z.string().nullable(),
  employee_code: z.string(),
  worker_name: z.string().nullable(),
  project_id: z.string(),
  project_name: z.string(),
  first_work_date: z.string(),
  entry_recruiter_id: z.string(),
  entry_recruiter_name: z.string(),
  crm_conversion_id: z.string().nullable(),
  crm_conversion_status: z.string().nullable(),
  crm_owner_app_user_id: z.string().nullable(),
  crm_owner_name: z.string().nullable(),
  has_open_dispute_by_me: z.boolean(),
});
export type CrmDisputeLookupItem = z.output<typeof crmDisputeLookupItemSchema>;

export type CrmDisputeLookupResponse = {
  items: CrmDisputeLookupItem[];
};

export type CrmAttributionDisputeEvidenceSnapshot = {
  captured_at?: string;
  entry_summary?: {
    entry_id: string;
    employee_code: string;
    worker_code: string | null;
    worker_name: string | null;
    project_id: string;
    project_name: string;
    first_work_date: string;
    recruiter_id: string | null;
    recruiter_name: string | null;
  };
  cycle?: {
    care_cycle_id: string;
    contact_id: string;
    queue_state: CrmQueueState;
    stage: CrmStage;
    assigned_app_user_id: string | null;
    previous_assigned_app_user_id: string | null;
    target_project_id: string | null;
    latest_source_channel: CrmSourceChannel | null;
    first_attempt_at: string | null;
    last_meaningful_touch_at: string | null;
    created_at: string;
  } | null;
  contact_attempts_count?: number;
  recent_attempts?: Array<{
    attempt_id: string;
    actor_app_user_id: string;
    actor_display_name: string;
    channel: CrmAttemptChannel;
    direction: CrmAttemptDirection;
    outcome_code: CrmReadableAttemptOutcome | string;
    is_meaningful_two_way: boolean;
    summary_note: string | null;
    created_at: string;
  }>;
  appointments_count?: number;
  appointments?: Array<{
    appointment_id: string;
    appointment_kind: CrmAppointmentKind | string;
    status: CrmAppointmentStatus;
    scheduled_at: string;
    target_project_id: string | null;
    handoff_phone_normalized: string | null;
    note: string | null;
    created_by_app_user_id: string | null;
  }>;
  chat_messages_count?: number;
  recent_chat_messages?: Array<{
    message_id: string;
    conversation_id: string;
    sender_kind: string;
    sender_app_user_id: string | null;
    sender_display_name: string | null;
    content_type: string;
    body_text: string | null;
    created_at: string;
  }>;
};

export type CrmAttributionDisputeItem = {
  dispute_id: string;
  entry_id: string;
  worker_code: string | null;
  employee_code: string;
  worker_name: string | null;
  project_id: string;
  project_name: string;
  first_work_date: string;
  care_cycle_id: string | null;
  conversion_id: string | null;
  claimant_app_user_id: string;
  claimant_display_name: string;
  current_entry_recruiter_id: string | null;
  current_entry_recruiter_name: string | null;
  live_entry_recruiter_id?: string | null;
  live_entry_recruiter_name?: string | null;
  entry_created_by_app_user_id?: string | null;
  entry_created_by_display_name?: string | null;
  current_crm_owner_app_user_id: string | null;
  current_crm_owner_display_name: string | null;
  status: CrmAttributionDisputeStatus;
  reason: string;
  evidence_snapshot: CrmAttributionDisputeEvidenceSnapshot;
  qlda_response_status?: CrmQldaDisputeResponseStatus;
  qlda_response_note?: string | null;
  qlda_responded_by_app_user_id?: string | null;
  qlda_responded_by_display_name?: string | null;
  qlda_responded_at?: string | null;
  resolution_note: string | null;
  resolved_by_app_user_id: string | null;
  resolved_by_display_name: string | null;
  resolved_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
};

export type CrmAttributionDisputeListResponse = {
  page: number;
  page_size: number;
  total: number;
  items: CrmAttributionDisputeItem[];
};

export type CrmCreateAttributionDisputeResult = {
  dispute_id: string;
  entry_id: string;
  care_cycle_id: string | null;
  conversion_id: string | null;
  claimant_app_user_id: string;
  current_entry_recruiter_id: string | null;
  current_crm_owner_app_user_id: string | null;
  status: CrmAttributionDisputeStatus;
  reason: string;
  evidence_snapshot: CrmAttributionDisputeEvidenceSnapshot;
  version: number;
  created_at: string;
  replayed?: boolean;
};

export type CrmResolveAttributionDisputeResult = {
  dispute_id: string;
  entry_id: string;
  care_cycle_id: string | null;
  conversion_id: string | null;
  claimant_app_user_id: string;
  previous_crm_owner_app_user_id: string | null;
  status: CrmAttributionDisputeStatus;
  resolution_note: string | null;
  resolved_by_app_user_id: string | null;
  resolved_at: string | null;
  entry_recruiter_updated?: boolean;
  updated_recruiter_id?: string | null;
  version: number;
  replayed?: boolean;
};

export type CrmReconcileItem = {
  conversion_id: string;
  care_cycle_id: string;
  contact_id: string;
  contact_full_name: string;
  contact_primary_phone: string | null;
  marketing_owner_app_user_id: string;
  marketing_owner_display_name: string;
  match_tier: string;
  status: string;
  protection_expires_at: string;
  worker_id: string | null;
  worker_code?: string | null;
  entry_id: string | null;
  candidate_entry_id: string | null;
  candidate_worker_code?: string | null;
  candidate_employee_code: string | null;
  candidate_worker_name: string | null;
  candidate_project_id: string | null;
  candidate_project_name: string | null;
  candidate_first_work_date: string | null;
  candidate_intake_status: string | null;
  candidate_provider_type?: string | null;
  candidate_recruiter_id?: string | null;
  candidate_recruiter_name?: string | null;
  target_project_id: string | null;
  target_project_name?: string | null;
  match_confidence_note: string | null;
  reconciled_by_app_user_id: string | null;
  reconcile_reason: string | null;
  reconciled_at: string | null;
  confirmed_at: string | null;
  version: number;
  created_at: string;
};

export type CrmBotPerformanceSummary = {
  total_captures: number;
  unique_cycles_count: number;
  new_cycles_count: number;
  reengaged_cycles_count: number;
  facebook_captures: number;
  zalo_oa_captures: number;
  click_to_messenger_count: number;
  lead_form_count: number;
  comment_count: number;
  organic_inbox_count: number;
  full_ads_metadata_count: number;
  id_only_ads_metadata_count: number;
  first_contacted_count: number;
  scheduled_appointments_count: number;
  converted_count: number;
  conversion_rate_pct: number;
  latest_captured_at: string | null;
};

export type CrmBotChannelAccountRow = {
  channel_account_id: string;
  channel_kind: "ZALO_OA" | "FACEBOOK_PAGE";
  external_account_id: string;
  channel_name: string;
  branch_id: string | null;
  branch_code: string | null;
  branch_name: string | null;
  capture_count: number;
  unique_cycles_count: number;
  new_cycles_count: number;
  click_to_messenger_count: number;
  lead_form_count: number;
  comment_count: number;
  organic_inbox_count: number;
  full_ads_metadata_count: number;
  id_only_ads_metadata_count: number;
  first_contacted_count: number;
  scheduled_appointments_count: number;
  converted_count: number;
  conversion_rate_pct: number;
  period_latest_captured_at: string | null;
  latest_captured_at: string | null;
};

export type CrmBotFbCampaignRow = {
  campaign_label: string;
  fb_campaign_name: string | null;
  adset_name: string | null;
  ad_name: string | null;
  metadata_confidence: "FULL" | "ID_ONLY" | "NONE";
  capture_count: number;
  unique_cycles_count: number;
  first_contacted_count: number;
  scheduled_appointments_count: number;
  converted_count: number;
  conversion_rate_pct: number;
  latest_captured_at: string | null;
};

export type CrmAnalyticsSummary = {
  date_from: string;
  date_to: string;
  funnel: {
    total_cycles: number;
    queued_count: number;
    assigned_count: number;
    contacting_count: number;
    interview_scheduled_count: number;
    pending_intake_count?: number;
    waiting_intake_count: number;
    converted_count: number;
    closed_no_convert_count: number;
    pending_reconcile_count: number;
    conversion_rate_pct: number;
    first_contacted_count?: number;
    total_attempts_count?: number;
    scheduled_appointments_count?: number;
    overdue_open_count?: number;
    converted_new_lead_count?: number;
    converted_recare_off_count?: number;
  };
  by_source_channel: Array<{
    source_channel: CrmSourceChannel;
    lead_source_count: number;
    cycle_count: number;
    converted_count: number;
    conversion_rate_pct: number;
  }>;
  by_campaign: Array<{
    campaign_id: string;
    campaign_code: string;
    campaign_name: string;
    lead_source_count: number;
    cycle_count: number;
    converted_count: number;
    conversion_rate_pct: number;
  }>;
  by_mkt_staff: Array<{
    app_user_id: string;
    display_name: string;
    is_telesale?: boolean;
    assigned_cycle_count: number;
    meaningful_touched_count: number;
    converted_count: number;
    conversion_rate_pct: number;
    first_contacted_count?: number;
    total_attempts_count?: number;
    scheduled_appointments_count?: number;
    overdue_open_count?: number;
    converted_new_lead_count?: number;
    converted_recare_off_count?: number;
  }>;
  by_project: Array<{
    project_id: string;
    project_name: string;
    cycle_count: number;
    converted_count: number;
    conversion_rate_pct: number;
  }>;
  by_tag?: Array<{
    tag_id: string;
    code: string;
    label: string;
    color_key: CrmTagColorKey;
    cycle_count: number;
    converted_count: number;
    conversion_rate_pct: number;
  }>;
  by_channel_account?: Array<{
    channel_account_id: string | null;
    external_account_id: string | null;
    channel_name: string;
    branch_id: string | null;
    branch_name: string | null;
    lead_source_count: number;
    cycle_count: number;
    converted_count: number;
    conversion_rate_pct: number;
  }>;
  by_branch?: Array<{
    branch_id: string | null;
    branch_code: string | null;
    branch_name: string;
    cycle_count: number;
    converted_count: number;
    conversion_rate_pct: number;
  }>;
  omnichannel?: {
    total_conversations: number;
    zalo_conversations: number;
    facebook_conversations: number;
    phone_captured_count: number;
    sla_breached_open_count: number;
    avg_first_response_seconds: number | null;
  };
  bot_performance?: CrmBotPerformanceSummary | null;
  bot_by_channel_account?: CrmBotChannelAccountRow[];
  bot_by_fb_campaign?: CrmBotFbCampaignRow[];
};

// =============================================================================
// Query & Body Parsers (Strict Validation at API Boundaries)
// =============================================================================

export type ParseOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: CrmErrorCode };

function parseQueryBoolean(raw: string | null, defaultValue = false): boolean | null {
  if (raw === null) return defaultValue;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return null;
}

function parseOptionalQueryBoolean(raw: string | null): boolean | null | "invalid" {
  if (raw === null) return null;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return "invalid";
}

function parseQueryPositiveInt(
  raw: string | null,
  fallback: number,
  max: number,
): number | null {
  if (raw === null || raw.trim() === "") return fallback;
  if (!/^[1-9]\d{0,9}$/.test(raw.trim())) return null;
  const num = Number(raw.trim());
  return Number.isSafeInteger(num) && num >= 1 && num <= max ? num : null;
}

function parseQueryNonNegativeInt(
  raw: string | null,
  max: number,
): number | null | "invalid" {
  if (raw === null || raw.trim() === "") return null;
  if (!/^(0|[1-9]\d{0,9})$/.test(raw.trim())) return "invalid";
  const num = Number(raw.trim());
  return Number.isSafeInteger(num) && num >= 0 && num <= max ? num : "invalid";
}

function parseTagIdsQuery(params: URLSearchParams): string[] | null | "invalid" {
  const rawValues = params.getAll("tag_ids");
  if (rawValues.length === 0) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of rawValues) {
    const trimmedItem = item.trim();
    if (trimmedItem.startsWith("[") && trimmedItem.endsWith("]")) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(trimmedItem);
      } catch {
        return "invalid";
      }
      if (!Array.isArray(parsedJson)) return "invalid";
      for (const element of parsedJson) {
        if (typeof element !== "string") return "invalid";
        const parsed = crmUuidSchema.safeParse(element.trim());
        if (!parsed.success) return "invalid";
        if (!seen.has(parsed.data)) {
          seen.add(parsed.data);
          out.push(parsed.data);
        }
      }
      continue;
    }
    for (const part of item.split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const parsed = crmUuidSchema.safeParse(trimmed);
      if (!parsed.success) return "invalid";
      if (!seen.has(parsed.data)) {
        seen.add(parsed.data);
        out.push(parsed.data);
      }
    }
  }
  if (out.length > 50) return "invalid";
  return out.length > 0 ? out : null;
}

export function resolveIdempotencyKey(
  headerValue: string | null,
  bodyValue: unknown,
): ParseOutcome<string> {
  if (bodyValue !== undefined && bodyValue !== null && typeof bodyValue !== "string") {
    return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
  }
  const headerTrimmed = typeof headerValue === "string" ? headerValue.trim() : "";
  const bodyTrimmed = typeof bodyValue === "string" ? bodyValue.trim() : "";
  if (headerTrimmed && bodyTrimmed && headerTrimmed !== bodyTrimmed) {
    return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
  }
  const resolved = headerTrimmed || bodyTrimmed;
  if (
    resolved.length < 1 ||
    resolved.length > 128 ||
    SINGLE_LINE_CONTROL_CHARS.test(resolved)
  ) {
    return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
  }
  return { ok: true, data: resolved };
}

export type ListCareCyclesQuery = {
  queue_state: CrmListQueueStateFilter | null;
  stage: CrmStage | null;
  source_channel: CrmSourceChannel | null;
  assigned_app_user_id: string | null;
  target_project_id: string | null;
  target_industrial_park_id: string | null;
  campaign_id: string | null;
  search: string | null;
  only_overdue: boolean;
  only_new_inbound: boolean;
  only_reapplied_dnc: boolean;
  page: number;
  page_size: number;
  tag_ids: string[] | null;
  schedule_filter: CrmScheduleFilter | null;
  pool_bucket: CrmPoolBucket;
  pool_view: CrmPoolView | null;
  offboarding_origin_kind: CrmOffboardingOriginKind | null;
  min_off_days: number | null;
  only_with_phone: boolean | null;
  only_stop_care_proposed: boolean;
  stop_care_reason_code: CrmStopCareReasonCode | null;
  source_branch_id?: string | null;
  source_channel_account_id?: string | null;
};

const LIST_CARE_CYCLES_ALLOWED_KEYS = new Set([
  "queue_state",
  "stage",
  "source_channel",
  "assigned_app_user_id",
  "target_project_id",
  "target_industrial_park_id",
  "campaign_id",
  "search",
  "only_overdue",
  "only_new_inbound",
  "only_reapplied_dnc",
  "page",
  "page_size",
  "tag_ids",
  "schedule_filter",
  "pool_bucket",
  "pool_view",
  "offboarding_origin_kind",
  "min_off_days",
  "only_with_phone",
  "only_stop_care_proposed",
  "stop_care_reason_code",
  "source_branch_id",
  "source_channel_account_id",
]);

export function parseListCareCyclesQuery(
  params: URLSearchParams,
): ParseOutcome<ListCareCyclesQuery> {
  for (const key of params.keys()) {
    if (!LIST_CARE_CYCLES_ALLOWED_KEYS.has(key)) {
      return { ok: false, code: "INVALID_QUERY" };
    }
    if (key !== "tag_ids" && params.getAll(key).length > 1) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }

  const tagIds = parseTagIdsQuery(params);
  if (tagIds === "invalid") return { ok: false, code: "INVALID_QUERY" };

  const onlyOverdue = parseQueryBoolean(params.get("only_overdue"));
  const onlyNewInbound = parseQueryBoolean(params.get("only_new_inbound"));
  const onlyReappliedDnc = parseQueryBoolean(params.get("only_reapplied_dnc"));
  const onlyStopCareProposed = parseQueryBoolean(params.get("only_stop_care_proposed"));
  const onlyWithPhone = parseOptionalQueryBoolean(params.get("only_with_phone"));
  const minOffDays = parseQueryNonNegativeInt(params.get("min_off_days"), 3650);
  const page = parseQueryPositiveInt(params.get("page"), 1, 10_000);
  const pageSize = parseQueryPositiveInt(params.get("page_size"), 20, 100);
  if (
    onlyOverdue === null ||
    onlyNewInbound === null ||
    onlyReappliedDnc === null ||
    onlyStopCareProposed === null ||
    onlyWithPhone === "invalid" ||
    minOffDays === "invalid" ||
    page === null ||
    pageSize === null
  ) {
    return { ok: false, code: "INVALID_QUERY" };
  }

  const schema = z.strictObject({
    queue_state: z.enum(CRM_LIST_QUEUE_STATE_FILTERS).nullable(),
    stage: z.enum(CRM_STAGES).nullable(),
    source_channel: z.enum(CRM_SOURCE_CHANNELS).nullable(),
    assigned_app_user_id: optionalUuid,
    target_project_id: optionalProjectId,
    target_industrial_park_id: optionalUuid,
    campaign_id: optionalUuid,
    search: optionalSingleLineText(120),
    schedule_filter: z.enum(CRM_SCHEDULE_FILTERS).nullable(),
    pool_bucket: z.enum(CRM_POOL_BUCKETS),
    pool_view: z.enum(CRM_POOL_VIEWS).nullable(),
    offboarding_origin_kind: z.enum(CRM_OFFBOARDING_ORIGIN_KINDS).nullable(),
    stop_care_reason_code: z.enum(CRM_STOP_CARE_REASON_CODES).nullable(),
    source_branch_id: optionalUuid,
    source_channel_account_id: optionalUuid,
  });

  const nonEmpty = (key: string) => {
    const raw = params.get(key);
    return raw && raw.trim().length > 0 ? raw.trim() : null;
  };

  const parsed = schema.safeParse({
    queue_state: nonEmpty("queue_state")?.toUpperCase() ?? null,
    stage: nonEmpty("stage")?.toUpperCase() ?? null,
    source_channel: nonEmpty("source_channel")?.toUpperCase() ?? null,
    assigned_app_user_id: nonEmpty("assigned_app_user_id"),
    target_project_id: nonEmpty("target_project_id"),
    target_industrial_park_id: nonEmpty("target_industrial_park_id"),
    campaign_id: nonEmpty("campaign_id"),
    search: params.get("search"),
    schedule_filter: nonEmpty("schedule_filter")?.toUpperCase() ?? null,
    pool_bucket: nonEmpty("pool_bucket")?.toUpperCase() ?? "ALL",
    pool_view: nonEmpty("pool_view")?.toUpperCase() ?? null,
    offboarding_origin_kind: nonEmpty("offboarding_origin_kind")?.toUpperCase() ?? null,
    stop_care_reason_code: nonEmpty("stop_care_reason_code")?.toUpperCase() ?? null,
    source_branch_id: nonEmpty("source_branch_id"),
    source_channel_account_id: nonEmpty("source_channel_account_id"),
  });

  if (!parsed.success) {
    return { ok: false, code: "INVALID_QUERY" };
  }

  return {
    ok: true,
    data: {
      ...parsed.data,
      only_overdue: onlyOverdue,
      only_new_inbound: onlyNewInbound,
      only_reapplied_dnc: onlyReappliedDnc,
      page,
      page_size: pageSize,
      tag_ids: tagIds,
      min_off_days: minOffDays,
      only_with_phone: onlyWithPhone,
      only_stop_care_proposed: onlyStopCareProposed,
    },
  };
}

export const phoneCheckBodySchema = z.strictObject({
  phone: z.string().transform((v, ctx) => {
    const normalized = normalizeCrmPhone(v);
    if (!normalized) {
      ctx.addIssue({ code: "custom", message: "Invalid VN phone" });
      return z.NEVER;
    }
    return normalized;
  }),
});

export function parsePhoneCheckBody(
  raw: unknown,
): ParseOutcome<{ phone: string }> {
  const parsed = phoneCheckBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  return { ok: true, data: parsed.data };
}

export const createManualLeadBodySchema = z.strictObject({
  full_name: z
    .string()
    .refine((v) => !SINGLE_LINE_CONTROL_CHARS.test(v))
    .transform((v) => v.trim().replace(/\s+/g, " "))
    .refine((v) => v.length >= 1 && v.length <= 160),
  phone: z.string().transform((v, ctx) => {
    const normalized = normalizeCrmPhone(v);
    if (!normalized) {
      ctx.addIssue({ code: "custom", message: "Invalid VN phone" });
      return z.NEVER;
    }
    return normalized;
  }),
  source_channel: z.enum(CRM_MANUAL_SOURCE_CHANNELS).default("MANUAL"),
  campaign_id: optionalUuid,
  desired_project_id: optionalProjectId,
  desired_industrial_park_id: optionalUuid,
  desired_province_id: optionalUuid,
  area_text: optionalSingleLineText(200),
  demand_note: optionalMultilineText(1000),
  birth_year: z
    .union([z.number().int().min(1940).max(2020), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
  gender: optionalSingleLineText(32),
  assign_to_self: z.boolean().default(true),
  is_shared_phone: z.boolean().default(false),
  idempotency_key: z.string().optional(),
});
export type CreateManualLeadInput = Omit<
  z.output<typeof createManualLeadBodySchema>,
  "idempotency_key"
> & { idempotency_key: string };

export function parseCreateManualLeadBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<CreateManualLeadInput> {
  const parsed = createManualLeadBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: { ...parsed.data, idempotency_key: idem.data },
  };
}

export const assignOrClaimCyclesBodySchema = z
  .strictObject({
    action: z.enum(CRM_ASSIGN_ACTIONS),
    care_cycle_ids: z
      .union([z.array(crmUuidSchema).max(200), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined ? null : v)),
    target_app_user_id: optionalUuid,
    claim_count: z
      .union([z.number().int().min(1).max(200), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined ? null : v)),
    pool_bucket: z.enum(CRM_POOL_BUCKETS).default("ALL"),
    source_channel: z
      .union([z.enum(CRM_SOURCE_CHANNELS), z.literal(""), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined || v === null || v === "" ? null : v)),
    offboarding_origin_kind: z
      .union([z.enum(CRM_OFFBOARDING_ORIGIN_KINDS), z.literal(""), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined || v === null || v === "" ? null : v)),
    project_id: optionalProjectId,
    industrial_park_id: optionalUuid,
    min_off_days: z
      .union([z.number().int().min(0).max(3650), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined ? null : v)),
    only_with_phone: z
      .union([z.boolean(), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined ? null : v)),
    search: optionalSingleLineText(120),
    reason: optionalSingleLineText(500),
    idempotency_key: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    const idsLen = val.care_cycle_ids?.length ?? 0;
    if (val.action === "CLAIM") {
      if (idsLen > 50) {
        ctx.addIssue({ code: "custom", message: "Max 50 cycles on CLAIM" });
      }
      if (val.claim_count !== null && val.claim_count > 20) {
        ctx.addIssue({ code: "custom", message: "claim_count max 20 on CLAIM" });
      }
    } else if (val.action === "ASSIGN") {
      const hasIds = idsLen >= 1 && idsLen <= 100;
      const hasBatchCount =
        idsLen === 0 &&
        val.claim_count !== null &&
        val.claim_count >= 1 &&
        val.claim_count <= 100;
      if (!val.target_app_user_id || (!hasIds && !hasBatchCount)) {
        ctx.addIssue({
          code: "custom",
          message:
            "target_app_user_id and either care_cycle_ids (1..100) or claim_count (1..100) required",
        });
      }
      if (hasIds && val.claim_count !== null && val.claim_count > 20) {
        ctx.addIssue({ code: "custom", message: "Invalid claim_count" });
      }
    } else if (val.action === "REASSIGN") {
      if (!val.target_app_user_id || idsLen < 1 || idsLen > 100) {
        ctx.addIssue({
          code: "custom",
          message: "target_app_user_id and non-empty care_cycle_ids (1..100) required",
        });
      }
      if (val.claim_count !== null && val.claim_count > 20) {
        ctx.addIssue({ code: "custom", message: "Invalid claim_count" });
      }
    } else if (val.action === "RELEASE_TO_QUEUE") {
      if (idsLen < 1 || idsLen > 50) {
        ctx.addIssue({
          code: "custom",
          message: "care_cycle_ids (1..50) required on RELEASE_TO_QUEUE",
        });
      }
      if (!val.reason || val.reason.length < 3) {
        ctx.addIssue({
          code: "custom",
          message: "reason (min 3 chars) required on RELEASE_TO_QUEUE",
        });
      }
    } else if (val.action === "RECALL_TO_POOL") {
      const hasSelectedIds =
        idsLen >= 1 && idsLen <= 200 && !val.target_app_user_id;
      const hasAssigneeRecall = idsLen === 0 && Boolean(val.target_app_user_id);
      if (!hasSelectedIds && !hasAssigneeRecall) {
        ctx.addIssue({
          code: "custom",
          message:
            "Either care_cycle_ids (1..200) or target_app_user_id required on RECALL_TO_POOL",
        });
      }
      if (!val.reason || val.reason.length < 3) {
        ctx.addIssue({
          code: "custom",
          message: "reason (min 3 chars) required on RECALL_TO_POOL",
        });
      }
    } else if (val.action === "RECLAIM_EXPIRED") {
      if (idsLen > 100) {
        ctx.addIssue({ code: "custom", message: "Max 100 cycles on RECLAIM_EXPIRED" });
      }
    }
  });
export type AssignOrClaimCyclesInput = Omit<
  z.output<typeof assignOrClaimCyclesBodySchema>,
  "idempotency_key"
> & { idempotency_key: string };

export function parseAssignOrClaimCyclesBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<AssignOrClaimCyclesInput> {
  const parsed = assignOrClaimCyclesBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  const isBatchDispatchAction =
    parsed.data.action === "AUTO_DISPATCH_WEIGHTED" ||
    parsed.data.action === "ASSIGN_TO_LAST_PROJECT_PM";
  const isBatchManualAssign =
    parsed.data.action === "ASSIGN" &&
    (parsed.data.care_cycle_ids?.length ?? 0) === 0;
  const claimCount = isBatchDispatchAction || isBatchManualAssign
    ? (parsed.data.claim_count ?? 20)
    : (parsed.data.claim_count ?? 1);
  const onlyWithPhone = isBatchDispatchAction || isBatchManualAssign
    ? (parsed.data.only_with_phone ?? true)
    : parsed.data.only_with_phone;
  return {
    ok: true,
    data: {
      ...parsed.data,
      claim_count: claimCount,
      only_with_phone: onlyWithPhone,
      idempotency_key: idem.data,
    },
  };
}

export const manageStopCareBodySchema = z
  .strictObject({
    action: z.enum(CRM_STOP_CARE_ACTIONS),
    care_cycle_ids: z.array(crmUuidSchema).min(1).max(100),
    reason_code: z
      .union([z.enum(CRM_STOP_CARE_REASON_CODES), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined ? null : v)),
    note: optionalMultilineText(500),
    idempotency_key: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.action === "PROPOSE_STOP_CARE") {
      if (val.care_cycle_ids.length > 20) {
        ctx.addIssue({
          code: "custom",
          message: "Max 20 cycles on PROPOSE_STOP_CARE",
        });
      }
      if (!val.reason_code) {
        ctx.addIssue({
          code: "custom",
          message: "reason_code required on PROPOSE_STOP_CARE",
        });
      }
    }
  });
export type ManageStopCareInput = Omit<
  z.output<typeof manageStopCareBodySchema>,
  "idempotency_key"
> & { idempotency_key: string };

export type ManageStopCareResult = {
  action: CrmStopCareAction;
  processed_count: number;
  processed_cycle_ids: string[];
  skipped_count: number;
  skipped_cycle_ids: string[];
  replayed?: boolean;
};

export function parseManageStopCareBody(
  raw: unknown,
  headerIdempotencyKey: string | null = null,
): ParseOutcome<ManageStopCareInput> {
  const parsed = manageStopCareBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: { ...parsed.data, idempotency_key: idem.data },
  };
}

export const setCareCycleTagsBodySchema = z.strictObject({
  care_cycle_ids: z.array(crmUuidSchema).min(1).max(100),
  tag_ids: z.array(crmUuidSchema).max(50),
  mode: z.enum(CRM_TAG_MODES).default("SET"),
  idempotency_key: z.string().optional(),
});
export type SetCareCycleTagsInput = Omit<
  z.output<typeof setCareCycleTagsBodySchema>,
  "idempotency_key"
> & { idempotency_key: string };

export function parseSetCareCycleTagsBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<SetCareCycleTagsInput> {
  const parsed = setCareCycleTagsBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return { ok: true, data: { ...parsed.data, idempotency_key: idem.data } };
}

export const recordContactAttemptBodySchema = z.strictObject({
  expected_version: z.number().int().min(1),
  channel: z.enum(CRM_ATTEMPT_CHANNELS),
  direction: z.enum(CRM_ATTEMPT_DIRECTIONS).default("OUTBOUND"),
  outcome_code: z.enum(CRM_ATTEMPT_OUTCOMES).default("OTHER"),
  is_meaningful_two_way: z.boolean().default(false),
  summary_note: optionalMultilineText(2000),
  next_action_due_at: optionalIsoDatetime,
  new_stage: z
    .union([z.enum(CRM_MUTABLE_STAGES), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
  close_reason_code: optionalSingleLineText(64),
  close_note: optionalMultilineText(1000),
  mark_do_not_contact: z.boolean().default(false),
  dnc_reason: optionalSingleLineText(500),
  idempotency_key: z.string().optional(),
});
export type RecordContactAttemptInput = Omit<
  z.output<typeof recordContactAttemptBodySchema>,
  "idempotency_key"
> & { care_cycle_id: string; idempotency_key: string };

export function parseRecordContactAttemptBody(
  careCycleId: string,
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<RecordContactAttemptInput> {
  const idParsed = crmUuidSchema.safeParse(careCycleId);
  if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const parsed = recordContactAttemptBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: {
      ...parsed.data,
      care_cycle_id: idParsed.data,
      idempotency_key: idem.data,
    },
  };
}

export const upsertAppointmentBodySchema = z
  .strictObject({
    appointment_id: optionalUuid,
    expected_version: z
      .union([z.number().int().min(1), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined ? null : v)),
    appointment_kind: z.enum(CRM_APPOINTMENT_KINDS).default("CALLBACK"),
    status: z.enum(CRM_APPOINTMENT_STATUSES).default("SCHEDULED"),
    scheduled_at: z.string().transform((val, ctx) => {
      const trimmed = val.trim();
      if (!trimmed || Number.isNaN(Date.parse(trimmed))) {
        ctx.addIssue({ code: "custom", message: "Invalid scheduled_at" });
        return z.NEVER;
      }
      return new Date(trimmed).toISOString();
    }),
    target_project_id: optionalProjectId,
    target_industrial_park_id: optionalUuid,
    handoff_phone: z
      .union([z.string(), z.null(), z.undefined()])
      .optional()
      .transform((val, ctx) => {
        if (val === undefined || val === null || val.trim() === "") return null;
        const normalized = normalizeCrmPhone(val);
        if (!normalized) {
          ctx.addIssue({ code: "custom", message: "Invalid handoff_phone" });
          return z.NEVER;
        }
        return normalized;
      }),
    note: optionalMultilineText(1000),
    idempotency_key: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.appointment_id && (!val.expected_version || val.expected_version < 1)) {
      ctx.addIssue({
        code: "custom",
        message: "expected_version required when updating appointment",
      });
    }
  });
export type UpsertAppointmentInput = Omit<
  z.output<typeof upsertAppointmentBodySchema>,
  "idempotency_key"
> & { care_cycle_id: string; idempotency_key: string };

export function parseUpsertAppointmentBody(
  careCycleId: string,
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<UpsertAppointmentInput> {
  const idParsed = crmUuidSchema.safeParse(careCycleId);
  if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const parsed = upsertAppointmentBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: {
      ...parsed.data,
      care_cycle_id: idParsed.data,
      idempotency_key: idem.data,
    },
  };
}

export const convertTier1ByCccdBodySchema = z
  .strictObject({
    cccd: z
      .union([z.string(), z.null(), z.undefined()])
      .optional()
      .transform((val, ctx) => {
        if (val === undefined || val === null || val.trim() === "") return null;
        const normalized = normalizeCrmCccd12(val);
        if (!normalized) {
          ctx.addIssue({ code: "custom", message: "Invalid 12-digit CCCD" });
          return z.NEVER;
        }
        return normalized;
      }),
    display_name: z
      .union([z.string(), z.null(), z.undefined()])
      .optional()
      .transform((val, ctx) => {
        if (val === undefined || val === null) return null;
        if (SINGLE_LINE_CONTROL_CHARS.test(val)) {
          ctx.addIssue({ code: "custom", message: "Invalid display_name" });
          return z.NEVER;
        }
        const normalized = val.trim().replace(/\s+/g, " ");
        if (normalized.length === 0) return null;
        if (normalized.length > 160) {
          ctx.addIssue({ code: "custom", message: "Invalid display_name" });
          return z.NEVER;
        }
        return normalized;
      }),
    use_linked_worker_cccd: z.boolean().optional(),
    date_of_birth: optionalIsoDateOnly,
    gender: optionalSingleLineText(32),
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
    address: optionalSingleLineText(500),
    target_project_id: optionalProjectId,
    note: optionalMultilineText(1000),
    idempotency_key: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    if (!val.target_project_id) {
      ctx.addIssue({
        code: "custom",
        path: ["target_project_id"],
        message: "TARGET_PROJECT_REQUIRED",
      });
    }
    if (val.cccd !== null) {
      if (!val.display_name) {
        ctx.addIssue({
          code: "custom",
          path: ["display_name"],
          message: "display_name required when cccd is provided",
        });
      }
    } else if (val.use_linked_worker_cccd === false) {
      ctx.addIssue({
        code: "custom",
        path: ["cccd"],
        message: "cccd required when use_linked_worker_cccd is false",
      });
    }
  });
export type ConvertTier1ByCccdInput = Omit<
  z.output<typeof convertTier1ByCccdBodySchema>,
  "idempotency_key" | "target_project_id"
> & { care_cycle_id: string; target_project_id: string; idempotency_key: string };

export function parseConvertTier1ByCccdBody(
  careCycleId: string,
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<ConvertTier1ByCccdInput> {
  const idParsed = crmUuidSchema.safeParse(careCycleId);
  if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const parsed = convertTier1ByCccdBodySchema.safeParse(raw);
  if (!parsed.success) {
    const missingProjectOnly =
      parsed.error.issues.length > 0 &&
      parsed.error.issues.every((issue) => issue.message === "TARGET_PROJECT_REQUIRED");
    return {
      ok: false,
      code: missingProjectOnly ? "TARGET_PROJECT_REQUIRED" : "CRM_VALIDATION_ERROR",
    };
  }
  if (!parsed.data.target_project_id) {
    return { ok: false, code: "TARGET_PROJECT_REQUIRED" };
  }
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: {
      ...parsed.data,
      target_project_id: parsed.data.target_project_id,
      care_cycle_id: idParsed.data,
      idempotency_key: idem.data,
    },
  };
}

export type ListOffboardingQuery = {
  min_off_days: number | null;
  recare_cooldown_days: number | null;
  excluded_keywords: string[] | null;
  project_id: string | null;
  industrial_park_id: string | null;
  origin_kind: CrmOffboardingOriginKind | null;
  only_with_phone: boolean;
  search: string | null;
  page: number;
  page_size: number;
};

const OFFBOARDING_ALLOWED_KEYS = new Set([
  "min_off_days",
  "recare_cooldown_days",
  "excluded_keywords",
  "project_id",
  "industrial_park_id",
  "origin_kind",
  "only_with_phone",
  "search",
  "page",
  "page_size",
]);

export function parseListOffboardingQuery(
  params: URLSearchParams,
): ParseOutcome<ListOffboardingQuery> {
  for (const key of params.keys()) {
    if (!OFFBOARDING_ALLOWED_KEYS.has(key)) {
      return { ok: false, code: "INVALID_QUERY" };
    }
    if (key !== "excluded_keywords" && params.getAll(key).length > 1) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }
  const minOffDays = parseQueryNonNegativeInt(params.get("min_off_days"), 365);
  const recareCooldownDays = parseQueryNonNegativeInt(
    params.get("recare_cooldown_days"),
    365,
  );
  const onlyWithPhone = parseQueryBoolean(params.get("only_with_phone"), true);
  const page = parseQueryPositiveInt(params.get("page"), 1, 10_000);
  const pageSize = parseQueryPositiveInt(params.get("page_size"), 20, 100);
  if (
    minOffDays === "invalid" ||
    recareCooldownDays === "invalid" ||
    onlyWithPhone === null ||
    page === null ||
    pageSize === null
  ) {
    return { ok: false, code: "INVALID_QUERY" };
  }

  let excludedKeywords: string[] | null = null;
  const rawKeywords = params.getAll("excluded_keywords");
  if (rawKeywords.length > 0) {
    const kws: string[] = [];
    for (const rawItem of rawKeywords) {
      for (const part of rawItem.split(",")) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        if (SINGLE_LINE_CONTROL_CHARS.test(trimmed) || trimmed.length > 80) {
          return { ok: false, code: "INVALID_QUERY" };
        }
        kws.push(trimmed);
      }
    }
    if (kws.length > 50) return { ok: false, code: "INVALID_QUERY" };
    if (kws.length > 0) excludedKeywords = kws;
  }

  const nonEmpty = (key: string) => {
    const raw = params.get(key);
    return raw && raw.trim().length > 0 ? raw.trim() : null;
  };

  const parsed = z
    .strictObject({
      project_id: optionalProjectId,
      industrial_park_id: optionalUuid,
      origin_kind: z.enum(CRM_OFFBOARDING_ORIGIN_KINDS).nullable(),
      search: optionalSingleLineText(120),
    })
    .safeParse({
      project_id: params.get("project_id"),
      industrial_park_id: params.get("industrial_park_id"),
      origin_kind: nonEmpty("origin_kind")?.toUpperCase() ?? null,
      search: params.get("search"),
    });
  if (!parsed.success) return { ok: false, code: "INVALID_QUERY" };

  return {
    ok: true,
    data: {
      min_off_days: minOffDays,
      recare_cooldown_days: recareCooldownDays,
      excluded_keywords: excludedKeywords,
      project_id: parsed.data.project_id,
      industrial_park_id: parsed.data.industrial_park_id,
      origin_kind: parsed.data.origin_kind,
      only_with_phone: onlyWithPhone,
      search: parsed.data.search,
      page,
      page_size: pageSize,
    },
  };
}

export const enqueueOffboardingBodySchema = z.strictObject({
  entry_ids: z.array(crmUuidSchema).min(1).max(50),
  assign_to_self: z.boolean().default(false),
  target_project_id: optionalProjectId,
  target_industrial_park_id: optionalUuid,
  campaign_id: optionalUuid,
  idempotency_key: z.string().optional(),
});
export type EnqueueOffboardingInput = Omit<
  z.output<typeof enqueueOffboardingBodySchema>,
  "idempotency_key"
> & { idempotency_key: string };

export function parseEnqueueOffboardingBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<EnqueueOffboardingInput> {
  const parsed = enqueueOffboardingBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return { ok: true, data: { ...parsed.data, idempotency_key: idem.data } };
}

export function parseListReconcileQuery(
  params: URLSearchParams,
): ParseOutcome<{ status: CrmReconcileStatus; page: number; page_size: number }> {
  for (const key of params.keys()) {
    if (!["status", "page", "page_size"].includes(key) || params.getAll(key).length > 1) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }
  const page = parseQueryPositiveInt(params.get("page"), 1, 10_000);
  const pageSize = parseQueryPositiveInt(params.get("page_size"), 20, 100);
  if (page === null || pageSize === null) return { ok: false, code: "INVALID_QUERY" };
  const rawStatus = params.get("status")?.trim().toUpperCase() || "PENDING_RECONCILE";
  const statusParsed = z.enum(CRM_RECONCILE_STATUSES).safeParse(rawStatus);
  if (!statusParsed.success) return { ok: false, code: "INVALID_QUERY" };
  return {
    ok: true,
    data: { status: statusParsed.data, page, page_size: pageSize },
  };
}

export const resolveReconcileBodySchema = z.strictObject({
  expected_version: z.number().int().min(1),
  decision: z.enum(CRM_RECONCILE_DECISIONS),
  reason: z
    .string()
    .refine((v) => !MULTILINE_CONTROL_CHARS.test(v))
    .transform((v) => v.trim())
    .refine((v) => v.length >= 3 && v.length <= 1000),
  entry_id: optionalUuid,
  idempotency_key: z.string().optional(),
});
export type ResolveReconcileInput = Omit<
  z.output<typeof resolveReconcileBodySchema>,
  "idempotency_key"
> & { conversion_id: string; idempotency_key: string };

export function parseResolveReconcileBody(
  conversionId: string,
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<ResolveReconcileInput> {
  const idParsed = crmUuidSchema.safeParse(conversionId);
  if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const parsed = resolveReconcileBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: {
      ...parsed.data,
      conversion_id: idParsed.data,
      idempotency_key: idem.data,
    },
  };
}

export const updatePolicyBodySchema = z.strictObject({
  expected_version: z.number().int().min(1),
  lead_protection_window_days: z.number().int().min(1).max(365),
  appointment_protection_grace_days: z.number().int().min(0).max(90),
  handoff_auto_match_days: z.number().int().min(1).max(60),
  unworked_reclaim_hours: z.number().int().min(1).max(720),
  default_offboarding_cooldown_days: z.number().int().min(0).max(365),
  recare_cooldown_after_closed_cycle_days: z.number().int().min(0).max(365),
  excluded_leave_reason_keywords: z
    .array(
      z
        .string()
        .refine((v) => !SINGLE_LINE_CONTROL_CHARS.test(v))
        .transform((v) => v.trim())
        .refine((v) => v.length >= 1 && v.length <= 80),
    )
    .max(50),
  allow_agent_self_claim_queue: z.boolean(),
  auto_assign_offboarding_to_recruiter: z.boolean().default(true),
  recruiter_offboarding_priority_days: z.number().int().min(1).max(90).default(7),
  auto_assign_web_lead_to_pm: z.boolean().default(true),
  web_lead_pm_priority_days: z.number().int().min(1).max(90).default(3),
  auto_weighted_dispatch_enabled: z.boolean().default(false),
  auto_assign_vendor_offboarding_to_pm: z
    .union([z.boolean(), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
  vendor_offboarding_pm_priority_days: z
    .union([z.number().int().min(1).max(90), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
  vendor_offboarding_pm_daily_cap: z
    .union([z.number().int().min(1).max(200), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
  auto_assign_ads_lead_to_telesale: z
    .union([z.boolean(), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
  reason: optionalSingleLineText(500),
  idempotency_key: z.string().optional(),
});
export type UpdatePolicyInput = Omit<
  z.output<typeof updatePolicyBodySchema>,
  "idempotency_key"
> & { idempotency_key: string };
export type PatchCrmPolicyBody = UpdatePolicyInput;

export function parseUpdatePolicyBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<UpdatePolicyInput> {
  const parsed = updatePolicyBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return { ok: true, data: { ...parsed.data, idempotency_key: idem.data } };
}

function hasAtMostTwoDecimals(value: number): boolean {
  if (!Number.isFinite(value)) return false;
  const scaled = Math.round(value * 100);
  return Math.abs(value * 100 - scaled) < 1e-9;
}

export const upsertDispatchWeightBodySchema = z.strictObject({
  target_app_user_id: crmUuidSchema,
  allocation_weight: z
    .number()
    .finite()
    .min(0)
    .max(10)
    .refine(hasAtMostTwoDecimals, "Max 2 decimal places")
    .transform((v) => Math.round(v * 100) / 100),
  auto_dispatch_enabled: z.boolean(),
  max_open_assigned: z
    .union([z.number().int().min(1).max(5000), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
  note: optionalSingleLineText(300),
  expected_version: z
    .union([z.number().int().min(0), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
  is_telesale: z
    .union([z.boolean(), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
  idempotency_key: z.string().optional(),
});
export type UpsertDispatchWeightInput = Omit<
  z.output<typeof upsertDispatchWeightBodySchema>,
  "idempotency_key"
> & { idempotency_key: string };

export function parseUpsertDispatchWeightBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<UpsertDispatchWeightInput> {
  const parsed = upsertDispatchWeightBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return { ok: true, data: { ...parsed.data, idempotency_key: idem.data } };
}

export const cleanupStandardPoolBodySchema = z.strictObject({
  dry_run: z.boolean().default(true),
  dispatch_residual_to_telesale: z.boolean().default(true),
  archive_no_phone: z.boolean().default(true),
  batch_limit: z.number().int().min(1).max(1000).default(500),
  pool_bucket: z.enum(CRM_POOL_BUCKETS).default("ALL"),
  source_channel: z
    .union([z.enum(CRM_SOURCE_CHANNELS), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
  offboarding_origin_kind: z
    .union([z.enum(CRM_OFFBOARDING_ORIGIN_KINDS), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
  project_id: optionalSingleLineText(128),
  industrial_park_id: optionalUuid,
  min_off_days: z
    .union([z.number().int().min(0).max(3650), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
  search: optionalSingleLineText(120),
  idempotency_key: z
    .union([z.string(), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
});
export type CleanupStandardPoolInput = Omit<
  z.output<typeof cleanupStandardPoolBodySchema>,
  "idempotency_key"
> & { idempotency_key: string | null };

export function parseCleanupStandardPoolBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<CleanupStandardPoolInput> {
  const parsed = cleanupStandardPoolBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const normalizedHeader =
    headerIdempotencyKey !== null && headerIdempotencyKey.trim() !== ""
      ? headerIdempotencyKey
      : null;
  const normalizedBody =
    parsed.data.idempotency_key !== null && parsed.data.idempotency_key.trim() !== ""
      ? parsed.data.idempotency_key
      : undefined;
  if (parsed.data.dry_run) {
    if (normalizedHeader !== null || normalizedBody !== undefined) {
      const idem = resolveIdempotencyKey(normalizedHeader, normalizedBody);
      if (!idem.ok) return idem;
      return { ok: true, data: { ...parsed.data, idempotency_key: idem.data } };
    }
    return { ok: true, data: { ...parsed.data, idempotency_key: null } };
  }
  const idem = resolveIdempotencyKey(normalizedHeader, normalizedBody);
  if (!idem.ok) return idem;
  return { ok: true, data: { ...parsed.data, idempotency_key: idem.data } };
}

export const auditReturnedToWorkBodySchema = z.strictObject({
  dry_run: z.boolean().default(true),
  include_common_pool: z.boolean().default(true),
  include_vendor_pool: z.boolean().default(true),
  include_assigned_unworked: z.boolean().default(true),
  include_assigned_worked: z.boolean().default(false),
  include_phone_match: z.boolean().default(false),
  batch_limit: z.number().int().min(1).max(500).default(500),
  idempotency_key: z
    .union([z.string(), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? null : v)),
});
export type AuditReturnedToWorkInput = Omit<
  z.output<typeof auditReturnedToWorkBodySchema>,
  "idempotency_key"
> & { idempotency_key: string | null };

export function parseAuditReturnedToWorkBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<AuditReturnedToWorkInput> {
  const parsed = auditReturnedToWorkBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const normalizedHeader =
    headerIdempotencyKey !== null && headerIdempotencyKey.trim() !== ""
      ? headerIdempotencyKey
      : null;
  const normalizedBody =
    parsed.data.idempotency_key !== null && parsed.data.idempotency_key.trim() !== ""
      ? parsed.data.idempotency_key
      : undefined;
  if (parsed.data.dry_run) {
    if (normalizedHeader !== null || normalizedBody !== undefined) {
      const idem = resolveIdempotencyKey(normalizedHeader, normalizedBody);
      if (!idem.ok) return idem;
      return { ok: true, data: { ...parsed.data, idempotency_key: idem.data } };
    }
    return { ok: true, data: { ...parsed.data, idempotency_key: null } };
  }
  const idem = resolveIdempotencyKey(normalizedHeader, normalizedBody);
  if (!idem.ok) return idem;
  return { ok: true, data: { ...parsed.data, idempotency_key: idem.data } };
}

export const upsertFilterPresetBodySchema = z
  .strictObject({
    preset_id: optionalUuid,
    expected_version: z
      .union([z.number().int().min(1), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined ? null : v)),
    name: z
      .string()
      .refine((v) => !SINGLE_LINE_CONTROL_CHARS.test(v))
      .transform((v) => v.trim())
      .refine((v) => v.length >= 1 && v.length <= 120),
    scope_kind: z.enum(CRM_PRESET_SCOPES).default("PERSONAL"),
    filter_payload: z.record(z.string(), z.unknown()),
    idempotency_key: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.preset_id && (!val.expected_version || val.expected_version < 1)) {
      ctx.addIssue({
        code: "custom",
        message: "expected_version required on preset update",
      });
    }
  });
export type UpsertFilterPresetInput = Omit<
  z.output<typeof upsertFilterPresetBodySchema>,
  "idempotency_key"
> & { idempotency_key: string };

export function parseUpsertFilterPresetBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<UpsertFilterPresetInput> {
  const parsed = upsertFilterPresetBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return { ok: true, data: { ...parsed.data, idempotency_key: idem.data } };
}

export const deleteFilterPresetBodySchema = z.strictObject({
  expected_version: z.number().int().min(1),
  idempotency_key: z.string().optional(),
});

export function parseDeleteFilterPresetRequest(
  presetId: string,
  params: URLSearchParams,
  rawBody: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<{ preset_id: string; expected_version: number; idempotency_key: string }> {
  const idParsed = crmUuidSchema.safeParse(presetId);
  if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  let candidateBody = rawBody;
  if (candidateBody === undefined) {
    const versionParam = parseQueryPositiveInt(params.get("expected_version"), 0, 1_000_000_000);
    if (versionParam === null || versionParam < 1) {
      return { ok: false, code: "CRM_VALIDATION_ERROR" };
    }
    candidateBody = { expected_version: versionParam };
  }

  const parsed = deleteFilterPresetBodySchema.safeParse(candidateBody);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: {
      preset_id: idParsed.data,
      expected_version: parsed.data.expected_version,
      idempotency_key: idem.data,
    },
  };
}

export function parseListCampaignsQuery(
  params: URLSearchParams,
): ParseOutcome<{ include_inactive: boolean; search: string | null }> {
  for (const key of params.keys()) {
    if (!["include_inactive", "search"].includes(key) || params.getAll(key).length > 1) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }
  const includeInactive = parseQueryBoolean(params.get("include_inactive"));
  if (includeInactive === null) return { ok: false, code: "INVALID_QUERY" };
  const search = optionalSingleLineText(120).safeParse(params.get("search"));
  if (!search.success) return { ok: false, code: "INVALID_QUERY" };
  return { ok: true, data: { include_inactive: includeInactive, search: search.data } };
}

export const upsertCampaignBodySchema = z
  .strictObject({
    campaign_id: optionalUuid,
    expected_version: z
      .union([z.number().int().min(1), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined ? null : v)),
    code: z
      .string()
      .transform((v) => v.trim())
      .refine((v) => CAMPAIGN_CODE_RE.test(v)),
    name: z
      .string()
      .refine((v) => !SINGLE_LINE_CONTROL_CHARS.test(v))
      .transform((v) => v.trim())
      .refine((v) => v.length >= 1 && v.length <= 160),
    channel_hint: z
      .union([z.enum(CRM_SOURCE_CHANNELS), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined ? null : v)),
    target_project_id: optionalProjectId,
    target_industrial_park_id: optionalUuid,
    manager_app_user_id: optionalUuid,
    active: z.boolean().default(true),
    idempotency_key: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.campaign_id && (!val.expected_version || val.expected_version < 1)) {
      ctx.addIssue({
        code: "custom",
        message: "expected_version required on campaign update",
      });
    }
  });
export type UpsertCampaignInput = Omit<
  z.output<typeof upsertCampaignBodySchema>,
  "idempotency_key"
> & { idempotency_key: string };

export function parseUpsertCampaignBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<UpsertCampaignInput> {
  const parsed = upsertCampaignBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return { ok: true, data: { ...parsed.data, idempotency_key: idem.data } };
}

export function parseListTagsQuery(
  params: URLSearchParams,
): ParseOutcome<{ include_inactive: boolean }> {
  for (const key of params.keys()) {
    if (key !== "include_inactive" || params.getAll(key).length > 1) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }
  const includeInactive = parseQueryBoolean(params.get("include_inactive"));
  if (includeInactive === null) return { ok: false, code: "INVALID_QUERY" };
  return { ok: true, data: { include_inactive: includeInactive } };
}

export const upsertTagBodySchema = z
  .strictObject({
    tag_id: optionalUuid,
    expected_version: z
      .union([z.number().int().min(1), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined ? null : v)),
    code: z
      .string()
      .transform((v) => v.trim().toUpperCase())
      .refine((v) => TAG_CODE_RE.test(v)),
    label: z
      .string()
      .refine((v) => !SINGLE_LINE_CONTROL_CHARS.test(v))
      .transform((v) => v.trim())
      .refine((v) => v.length >= 1 && v.length <= 80),
    color_key: z.enum(CRM_TAG_COLOR_KEYS).default("blue"),
    stage_hint: z
      .union([z.enum(CRM_STAGES), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined ? null : v)),
    sort_order: z.number().int().min(-10_000).max(10_000).default(100),
    active: z.boolean().default(true),
    idempotency_key: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.tag_id && (!val.expected_version || val.expected_version < 1)) {
      ctx.addIssue({
        code: "custom",
        message: "expected_version required on tag update",
      });
    }
  });
export type UpsertTagInput = Omit<
  z.output<typeof upsertTagBodySchema>,
  "idempotency_key"
> & { idempotency_key: string };

export function parseUpsertTagBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<UpsertTagInput> {
  const parsed = upsertTagBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return { ok: true, data: { ...parsed.data, idempotency_key: idem.data } };
}

export type AnalyticsSummaryQuery = {
  date_from: string | null;
  date_to: string | null;
  source_channel: CrmSourceChannel | null;
  campaign_id: string | null;
  project_id: string | null;
};

export function parseAnalyticsSummaryQuery(
  params: URLSearchParams,
): ParseOutcome<AnalyticsSummaryQuery> {
  for (const key of params.keys()) {
    if (
      !["date_from", "date_to", "source_channel", "campaign_id", "project_id"].includes(key) ||
      params.getAll(key).length > 1
    ) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }

  const nonEmpty = (key: string) => {
    const raw = params.get(key);
    return raw && raw.trim().length > 0 ? raw.trim() : null;
  };

  const parsed = z
    .strictObject({
      date_from: optionalIsoDateOnly,
      date_to: optionalIsoDateOnly,
      source_channel: z.enum(CRM_SOURCE_CHANNELS).nullable(),
      campaign_id: optionalUuid,
      project_id: optionalProjectId,
    })
    .safeParse({
      date_from: nonEmpty("date_from"),
      date_to: nonEmpty("date_to"),
      source_channel: nonEmpty("source_channel")?.toUpperCase() ?? null,
      campaign_id: nonEmpty("campaign_id"),
      project_id: nonEmpty("project_id"),
    });

  if (!parsed.success) return { ok: false, code: "INVALID_QUERY" };
  if (
    parsed.data.date_from &&
    parsed.data.date_to &&
    parsed.data.date_from > parsed.data.date_to
  ) {
    return { ok: false, code: "CRM_VALIDATION_ERROR" };
  }
  return { ok: true, data: parsed.data };
}

export function parseListNotificationsQuery(
  params: URLSearchParams,
): ParseOutcome<{ limit: number }> {
  for (const key of params.keys()) {
    if (key !== "limit" || params.getAll(key).length > 1) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }
  const limit = parseQueryPositiveInt(params.get("limit"), 30, 100);
  if (limit === null) return { ok: false, code: "INVALID_QUERY" };
  return { ok: true, data: { limit } };
}

export const markNotificationsReadBodySchema = z
  .strictObject({
    notification_ids: z
      .union([z.array(crmUuidSchema).max(200), z.null(), z.undefined()])
      .optional()
      .transform((v) => (v === undefined ? null : v)),
    mark_all: z.boolean().default(false),
  })
  .superRefine((val, ctx) => {
    const hasIds = Array.isArray(val.notification_ids) && val.notification_ids.length > 0;
    if (!val.mark_all && !hasIds) {
      ctx.addIssue({
        code: "custom",
        message: "Either mark_all=true or non-empty notification_ids is required",
      });
    }
  });
export type MarkNotificationsReadInput = z.output<typeof markNotificationsReadBodySchema>;

export function parseMarkNotificationsReadBody(
  raw: unknown,
): ParseOutcome<MarkNotificationsReadInput> {
  const parsed = markNotificationsReadBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  return { ok: true, data: parsed.data };
}

export const lookupEntriesForDisputeBodySchema = z
  .strictObject({
    phone_or_cccd: z
      .union([z.string(), z.null(), z.undefined()])
      .optional()
      .transform((val, ctx) => {
        if (val === undefined || val === null) return null;
        if (val.trim().length === 0) return null;
        const normalized = normalizeCrmDisputeLookupKey(val);
        if (!normalized) {
          ctx.addIssue({ code: "custom", message: "Exact VN phone or 12-digit CCCD required" });
          return z.NEVER;
        }
        return normalized;
      }),
    care_cycle_id: optionalUuid,
  })
  .superRefine((val, ctx) => {
    if (!val.phone_or_cccd && !val.care_cycle_id) {
      ctx.addIssue({
        code: "custom",
        message: "phone_or_cccd or care_cycle_id is required",
      });
    }
  });
export type LookupEntriesForDisputeInput = z.output<typeof lookupEntriesForDisputeBodySchema>;

export function parseLookupEntriesForDisputeBody(
  raw: unknown,
): ParseOutcome<LookupEntriesForDisputeInput> {
  const parsed = lookupEntriesForDisputeBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  return { ok: true, data: parsed.data };
}

export type ListAttributionDisputesQuery = {
  status: CrmAttributionDisputeFilterStatus | null;
  page: number;
  page_size: number;
};

export function parseListAttributionDisputesQuery(
  params: URLSearchParams,
): ParseOutcome<ListAttributionDisputesQuery> {
  for (const key of params.keys()) {
    if (!["status", "page", "page_size"].includes(key) || params.getAll(key).length > 1) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }
  const page = parseQueryPositiveInt(params.get("page"), 1, 10_000);
  const pageSize = parseQueryPositiveInt(params.get("page_size"), 20, 100);
  if (page === null || pageSize === null) return { ok: false, code: "INVALID_QUERY" };

  const rawStatus = params.get("status")?.trim();
  if (!rawStatus) {
    return { ok: true, data: { status: null, page, page_size: pageSize } };
  }
  const statusParsed = z
    .enum(CRM_ATTRIBUTION_DISPUTE_FILTER_STATUSES)
    .safeParse(rawStatus.toUpperCase());
  if (!statusParsed.success) return { ok: false, code: "INVALID_QUERY" };
  return {
    ok: true,
    data: { status: statusParsed.data, page, page_size: pageSize },
  };
}

export const createAttributionDisputeBodySchema = z.strictObject({
  entry_id: crmUuidSchema,
  reason: z
    .string()
    .refine((v) => !MULTILINE_CONTROL_CHARS.test(v))
    .transform((v) => v.trim())
    .refine((v) => v.length >= 10 && v.length <= 1500),
  care_cycle_id: optionalUuid,
  idempotency_key: z.string().optional(),
});
export type CreateAttributionDisputeInput = Omit<
  z.output<typeof createAttributionDisputeBodySchema>,
  "idempotency_key"
> & { idempotency_key: string };

export function parseCreateAttributionDisputeBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<CreateAttributionDisputeInput> {
  const parsed = createAttributionDisputeBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return { ok: true, data: { ...parsed.data, idempotency_key: idem.data } };
}

export const resolveAttributionDisputeBodySchema = z.strictObject({
  expected_version: z.number().int().min(1),
  decision: z.enum(CRM_ATTRIBUTION_DISPUTE_DECISIONS),
  resolution_note: z
    .string()
    .refine((v) => !MULTILINE_CONTROL_CHARS.test(v))
    .transform((v) => v.trim())
    .refine((v) => v.length >= 3 && v.length <= 1500),
  idempotency_key: z.string().optional(),
});
export type ResolveAttributionDisputeInput = Omit<
  z.output<typeof resolveAttributionDisputeBodySchema>,
  "idempotency_key"
> & { dispute_id: string; idempotency_key: string };

export function parseResolveAttributionDisputeBody(
  disputeId: string,
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<ResolveAttributionDisputeInput> {
  const idParsed = crmUuidSchema.safeParse(disputeId);
  if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const parsed = resolveAttributionDisputeBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: {
      ...parsed.data,
      dispute_id: idParsed.data,
      idempotency_key: idem.data,
    },
  };
}

export type ListPmPendingHandoffsQuery = {
  project_id: string | null;
};

export function parseListPmPendingHandoffsQuery(
  params: URLSearchParams,
): ParseOutcome<ListPmPendingHandoffsQuery> {
  for (const key of params.keys()) {
    if (key !== "project_id" || params.getAll(key).length > 1) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }
  const parsed = optionalProjectId.safeParse(params.get("project_id"));
  if (!parsed.success) return { ok: false, code: "INVALID_QUERY" };
  return { ok: true, data: { project_id: parsed.data } };
}

export const rejectPmHandoffBodySchema = z.strictObject({
  reason: z
    .string()
    .refine((v) => !MULTILINE_CONTROL_CHARS.test(v))
    .transform((v) => v.trim())
    .refine((v) => v.length >= 3 && v.length <= 500),
  idempotency_key: z.string().optional(),
});
export type RejectPmHandoffInput = Omit<
  z.output<typeof rejectPmHandoffBodySchema>,
  "idempotency_key"
> & { conversion_id: string; idempotency_key: string };

export function parseRejectPmHandoffBody(
  conversionId: string,
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<RejectPmHandoffInput> {
  const idParsed = crmUuidSchema.safeParse(conversionId);
  if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const parsed = rejectPmHandoffBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
    return {
      ok: true,
      data: {
        ...parsed.data,
        conversion_id: idParsed.data,
        idempotency_key: idem.data,
      },
    };
}

export const acknowledgeIntakeMismatchBodySchema = z.strictObject({
  note: optionalMultilineText(500),
  idempotency_key: z.string().optional(),
});
export type AcknowledgeIntakeMismatchInput = {
  care_cycle_id: string;
  note: string | null;
  idempotency_key: string;
};
export type AcknowledgeIntakeMismatchResult = {
  conversion_id: string;
  care_cycle_id: string;
  entry_id: string | null;
  conversion_status: "CONFIRMED" | "REJECTED";
  cycle_queue_state: "CLOSED";
  cycle_stage: CrmStage;
  acknowledged_by_app_user_id: string;
  replayed?: boolean;
};

export function parseAcknowledgeIntakeMismatchBody(
  careCycleId: string,
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<AcknowledgeIntakeMismatchInput> {
  const idParsed = crmUuidSchema.safeParse(careCycleId);
  if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const candidate = raw === undefined ? {} : raw;
  const parsed = acknowledgeIntakeMismatchBodySchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: {
      care_cycle_id: idParsed.data,
      note: parsed.data.note ?? null,
      idempotency_key: idem.data,
    },
  };
}

export const recheckCycleDisputeBodySchema = z.strictObject({
  idempotency_key: z.string().optional(),
});
export type RecheckCycleDisputeInput = {
  care_cycle_id: string;
  idempotency_key: string;
};
export type RecheckCycleDisputeResult = {
  settled: boolean;
  outcome: "CONFIRMED_FOR_ADVISOR" | "CLOSED_NO_CONVERT" | "STILL_PENDING";
  auto_fixed: boolean;
  care_cycle_id: string;
  queue_state: CrmQueueState;
  stage: CrmStage;
  intake_status: CrmCycleIntakeStatus | null;
  replayed?: boolean;
};

export function parseRecheckCycleDisputeBody(
  careCycleId: string,
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<RecheckCycleDisputeInput> {
  const idParsed = crmUuidSchema.safeParse(careCycleId);
  if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const candidate = raw === undefined ? {} : raw;
  const parsed = recheckCycleDisputeBodySchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: {
      care_cycle_id: idParsed.data,
      idempotency_key: idem.data,
    },
  };
}

export const respondQldaAttributionDisputeBodySchema = z
  .strictObject({
    decision: z.enum(CRM_QLDA_DISPUTE_DECISIONS),
    note: optionalMultilineText(1000),
    idempotency_key: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.decision === "DECLINED" && (!val.note || val.note.length < 3)) {
      ctx.addIssue({
        code: "custom",
        message: "Decline note must be between 3 and 1000 characters",
      });
    }
  });

export type RespondQldaAttributionDisputeInput = {
  dispute_id: string;
  decision: CrmQldaDisputeDecision;
  note: string | null;
  idempotency_key: string;
};

export type RespondQldaAttributionDisputeResult = {
  dispute_id: string;
  entry_id: string;
  care_cycle_id: string | null;
  conversion_id: string | null;
  status: CrmAttributionDisputeStatus;
  qlda_response_status: CrmQldaDisputeResponseStatus;
  qlda_response_note: string | null;
  qlda_responded_by_app_user_id: string | null;
  qlda_responded_at: string | null;
  entry_recruiter_updated: boolean;
  updated_recruiter_id: string | null;
  version: number;
  replayed?: boolean;
};

export type CrmRecheckCycleDisputeResult = RecheckCycleDisputeResult;
export type CrmRespondQldaAttributionDisputeResult = RespondQldaAttributionDisputeResult;

export function parseRespondQldaAttributionDisputeBody(
  disputeId: string,
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<RespondQldaAttributionDisputeInput> {
  const idParsed = crmUuidSchema.safeParse(disputeId);
  if (!idParsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const parsed = respondQldaAttributionDisputeBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  const idem = resolveIdempotencyKey(headerIdempotencyKey, parsed.data.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    data: {
      dispute_id: idParsed.data,
      decision: parsed.data.decision,
      note: parsed.data.note ?? null,
      idempotency_key: idem.data,
    },
  };
}

export type CrmBranchLeaderItem = {
  app_user_id: string;
  employee_code: string | null;
  display_name: string;
  department_name: string | null;
  branch_ids: string[];
  branches: CrmBranchRef[];
};

export type CrmBranchLeaderEligibleStaff = {
  app_user_id: string;
  employee_code: string | null;
  display_name: string;
  department_name: string | null;
  is_telesale: boolean;
};

export type CrmBranchLeaderScopesResponse = {
  branches: Array<CrmBranchRef & { branch_kind?: string | null }>;
  leaders: CrmBranchLeaderItem[];
  eligible_staff: CrmBranchLeaderEligibleStaff[];
};

export type SetBranchLeaderScopesInput = {
  target_app_user_id: string;
  branch_ids: string[];
  idempotency_key: string | null;
};

const setBranchLeaderScopesBodySchema = z
  .object({
    target_app_user_id: crmUuidSchema,
    branch_ids: z.array(crmUuidSchema).max(50),
    idempotency_key: z.string().optional(),
  })
  .strict();

export function parseSetBranchLeaderScopesBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<SetBranchLeaderScopesInput> {
  const parsed = setBranchLeaderScopesBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  let idempotencyKey: string | null = null;
  if (headerIdempotencyKey?.trim() || parsed.data.idempotency_key?.trim()) {
    const idem = resolveIdempotencyKey(
      headerIdempotencyKey,
      parsed.data.idempotency_key,
    );
    if (!idem.ok) return idem;
    idempotencyKey = idem.data;
  }
  const uniqueBranchIds = Array.from(new Set(parsed.data.branch_ids)).sort();
  return {
    ok: true,
    data: {
      target_app_user_id: parsed.data.target_app_user_id,
      branch_ids: uniqueBranchIds,
      idempotency_key: idempotencyKey,
    },
  };
}

export type CrmTransferBranchInput = {
  care_cycle_ids: string[];
  target_branch_id: string;
  reason: string | null;
  idempotency_key: string | null;
};

export type CrmTransferBranchResult = {
  affected_count: number;
  affected_cycle_ids: string[];
  skipped_cycle_ids: string[];
  target_branch_id: string;
  target_branch_code: string;
  target_branch_name: string;
};

const transferBranchBodySchema = z
  .object({
    care_cycle_ids: z.array(crmUuidSchema).min(1).max(200),
    target_branch_id: crmUuidSchema,
    reason: z.string().max(300).nullable().optional(),
    idempotency_key: z.string().optional(),
  })
  .strict();

export function parseTransferBranchBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseOutcome<CrmTransferBranchInput> {
  const parsed = transferBranchBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "CRM_VALIDATION_ERROR" };
  let idempotencyKey: string | null = null;
  if (headerIdempotencyKey?.trim() || parsed.data.idempotency_key?.trim()) {
    const idem = resolveIdempotencyKey(
      headerIdempotencyKey,
      parsed.data.idempotency_key,
    );
    if (!idem.ok) return idem;
    idempotencyKey = idem.data;
  }
  const reasonTrimmed = parsed.data.reason?.trim() ?? "";
  if (reasonTrimmed && /[\x00-\x1F\x7F]/.test(reasonTrimmed)) {
    return { ok: false, code: "CRM_VALIDATION_ERROR" };
  }
  const uniqueCycleIds = Array.from(new Set(parsed.data.care_cycle_ids)).sort();
  return {
    ok: true,
    data: {
      care_cycle_ids: uniqueCycleIds,
      target_branch_id: parsed.data.target_branch_id,
      reason: reasonTrimmed || null,
      idempotency_key: idempotencyKey,
    },
  };
}

export function canActorMutateCycleTags(input: {
  canManageCrm: boolean;
  queueState: CrmQueueState;
  phoneMasked: boolean;
}): boolean {
  if (input.canManageCrm) return true;
  return !input.phoneMasked && input.queueState === "ASSIGNED";
}

export function canActorQuickMoveCycleStage(input: {
  canManageCrm: boolean;
  queueState: CrmQueueState;
  phoneMasked: boolean;
  stage?: CrmStage;
}): boolean {
  if (input.queueState === "CLOSED") return false;
  if (
    input.stage === "PENDING_INTAKE" ||
    input.stage === "CONVERTED" ||
    input.stage === "CLOSED_NO_CONVERT"
  ) {
    return false;
  }
  if (input.canManageCrm) return true;
  return !input.phoneMasked && input.queueState === "ASSIGNED";
}
