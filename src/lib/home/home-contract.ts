import {
  DEFAULT_BI_SHORT_NAME,
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../appearance/contract.ts";
import type { NavMenuEntry } from "../navigation/registry.ts";

export const HOME_BUSINESS_CARD_IDS = [
  "card_crm_operate",
  "card_crm_manage",
  "card_recruit_ops",
  "card_manager_people",
  "card_attendance_self",
  "card_partner_finance",
  "card_admin",
  "card_bod_0pii",
] as const;

export type HomeBusinessCardId = (typeof HOME_BUSINESS_CARD_IDS)[number];

export const HOME_PERSONAL_CARD_ID = "profile_banner" as const;

export const HOME_ALL_CARD_IDS = [
  HOME_PERSONAL_CARD_ID,
  ...HOME_BUSINESS_CARD_IDS,
] as const;

export type HomeCardId = (typeof HOME_ALL_CARD_IDS)[number];

export type HomeCardStatus = "ok" | "degraded" | "disabled";

export type HomeCardsStatusMap = Record<HomeCardId, HomeCardStatus>;

export type HomeActorSummary = {
  app_user_id: string;
  display_name: string;
  person_id: string | null;
  recruiter_id: string | null;
  employee_code: string | null;
};

export type HomeCapabilitiesSummary = {
  has_recruitment_reporting_scope: boolean;
  recruitment_reporting_audience: "all" | "team" | "own" | null;
  is_full_admin: boolean;
  is_bod: boolean;
  can_operate_crm: boolean;
  can_manage_crm: boolean;
  can_resolve_crm_disputes?: boolean;
  can_admin_crm: boolean;
  can_view_crm_bod_analytics: boolean;
  can_direct_entry: boolean;
  is_project_manager: boolean;
  is_project_accountant: boolean;
  can_approve_leave_and_explanations: boolean;
  can_review_work_reports: boolean;
  can_view_attendance_report: boolean;
  can_view_leave_admin: boolean;
  can_view_vendor_finance: boolean;
  can_view_vendor_finance_all: boolean;
  can_record_vendor_finance: boolean;
  can_reconcile_vendor_finance: boolean;
  can_view_bod_0pii: boolean;
  can_view_admin: boolean;
  has_work_report_obligations: boolean;
  can_access_leave: boolean;
  allowed_worker_tabs: string[];
};

export type HomeProfileBanner = {
  profile_state: "LINKED" | "UNLINKED_ACCOUNT";
  read_only: boolean;
  href: "/profile";
  missing_fields: string[];
  missing_count: number;
  is_complete: boolean;
  person_id: string | null;
  employee_code: string | null;
  job_title: string | null;
};

export type HomeCrmOperateItem = {
  care_cycle_id: string;
  contact_id: string;
  full_name: string;
  primary_phone: string | null;
  stage: string;
  latest_source_channel: string;
  assignment_origin: string | null;
  protection_kind: "OFFBOARDING" | "WEB" | null;
  protection_expires_at: string | null;
  stop_care_proposed: boolean;
  stop_care_proposed_at: string | null;
  last_contact_at: string | null;
  next_action_due_at: string | null;
  has_new_inbound_touch: boolean;
  target_project_id: string | null;
  target_project_name: string | null;
  version: number;
};

export type HomeCrmOperateInboxItem = {
  conversation_id: string;
  channel_kind: "ZALO_OA" | "FACEBOOK_PAGE";
  external_display_name: string | null;
  contact_full_name: string | null;
  primary_phone: string | null;
  sla_breached: boolean;
  unread_count: number;
  waiting_agent_reply_since: string | null;
  last_message_preview: string | null;
  last_message_at: string | null;
  care_cycle_id: string | null;
};

export type HomeCrmManagedProjectAppointment = {
  appointment_id: string;
  care_cycle_id: string;
  contact_id: string;
  full_name: string;
  phone_normalized: string | null;
  worker_code: string | null;
  scheduled_at: string;
  project_id: string | null;
  project_name: string | null;
  assigned_app_user_id: string | null;
  assigned_display_name: string | null;
  location_text: string | null;
};

export type HomeCrmAdvisorDisputeAttentionItem = {
  item_kind: "OPEN_DISPUTE" | "INTAKE_MISMATCH";
  dispute_id: string | null;
  care_cycle_id: string | null;
  entry_id: string | null;
  worker_code: string | null;
  employee_code: string | null;
  full_name: string;
  project_name: string | null;
  target_project_name: string | null;
  actual_recruiter_name: string | null;
  qlda_response_status: "PENDING" | "HANDLED" | "DECLINED" | null;
  qlda_response_note: string | null;
  reason: string | null;
  created_at: string;
};

export type HomeCardCrmOperate = {
  scope_mode: "MINE";
  overdue_count: number;
  due_today_count: number;
  today_appointments_count: number;
  sla_breached_count: number;
  total_active_count: number;
  mismatch_or_dispute_count?: number;
  items: HomeCrmOperateItem[];
  inbox_items: HomeCrmOperateInboxItem[];
  managed_project_appointments: HomeCrmManagedProjectAppointment[];
  dispute_attention_items?: HomeCrmAdvisorDisputeAttentionItem[];
};

export type HomeCrmManageReconcileItem = {
  conversion_id: string;
  care_cycle_id: string;
  full_name: string;
  worker_code?: string | null;
  target_project_id: string | null;
  target_project_name: string | null;
  match_tier: string;
  created_at: string;
};

export type HomeCrmManageOpenDisputeItem = {
  dispute_id: string;
  care_cycle_id: string | null;
  entry_id: string;
  worker_code: string | null;
  employee_code: string;
  full_name: string;
  project_name: string | null;
  claimant_display_name: string;
  live_entry_recruiter_name: string | null;
  qlda_response_status: "PENDING" | "HANDLED" | "DECLINED";
  qlda_response_note: string | null;
  reason: string;
  version: number;
  created_at: string;
};

export type HomeCrmManageUnassignedInboxItem = {
  conversation_id: string;
  channel_kind: "ZALO_OA" | "FACEBOOK_PAGE";
  external_display_name: string | null;
  contact_full_name: string | null;
  sla_breached: boolean;
  waiting_agent_reply_since: string | null;
  last_message_at: string | null;
};

export type HomeCardCrmManage = {
  resolver_only_mode?: boolean;
  common_pool_queued: number;
  vendor_queued_available: number;
  stop_care_proposed_count: number;
  pending_reconcile_count: number;
  open_disputes_count: number;
  inbox_needs_assignment_count: number;
  inbox_sla_breached_count: number;
  reconcile_items: HomeCrmManageReconcileItem[];
  open_dispute_items?: HomeCrmManageOpenDisputeItem[];
  unassigned_inbox_items: HomeCrmManageUnassignedInboxItem[];
};

export type HomeRecruitOpsPendingItem = {
  entry_id: string;
  employee_code: string;
  worker_name: string;
  project_id: string;
  project_name: string | null;
  source_project_name?: string | null;
  target_entry_id?: string | null;
  target_project_id?: string | null;
  target_project_name?: string | null;
  notification_kind?: "PERMANENT_TRANSFER" | "TEMPORARY_LOAN" | null;
  deep_link_path?: string | null;
  issue_kind:
    | "PENDING_CONFIRMATION"
    | "CCCD_MISMATCH"
    | "CCCD_QR_UNREADABLE"
    | "CCCD_PENDING"
    | "TRANSFER_NOTIFICATION"
    | "TEMPORARY_LOAN_NOTIFICATION";
  notification_id: string | null;
  first_work_date: string | null;
};

export type HomeQldaSalaryAdvanceAttentionItem = {
  request_id: string;
  project_id: string;
  project_name: string | null;
  worker_name: string;
  requested_amount_vnd: number;
  request_state: string;
  evidence_review_state: string;
  payment_method: string | null;
  version: number;
};

export type HomeCrmPendingHandoffItem = {
  conversion_id: string;
  care_cycle_id: string;
  worker_id: string;
  worker_code: string;
  full_name: string;
  phone: string | null;
  target_project_id: string;
  target_project_name: string;
  advisor_app_user_id: string | null;
  advisor_display_name: string;
  advisor_recruiter_id?: string | null;
  handoff_note: string | null;
  created_at: string;
};

const HOME_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function buildHomeCrmHandoffAcceptHref(
  workerId: string,
  targetProjectId: string,
  advisorRecruiterId?: string | null,
): string {
  const cleanRecruiterId =
    typeof advisorRecruiterId === "string" && HOME_UUID_RE.test(advisorRecruiterId.trim())
      ? advisorRecruiterId.trim().toLowerCase()
      : null;
  return (
    `/direct-entry?worker_id=${encodeURIComponent(workerId)}` +
    `&project_id=${encodeURIComponent(targetProjectId)}` +
    (cleanRecruiterId
      ? `&recruiter_id=${encodeURIComponent(cleanRecruiterId)}`
      : "")
  );
}

export type HomeQldaPendingDisputeItem = {
  dispute_id: string;
  entry_id: string;
  care_cycle_id: string | null;
  worker_id: string | null;
  worker_code: string | null;
  employee_code: string;
  full_name: string;
  worker_name?: string | null;
  project_id: string;
  project_name: string;
  target_project_id?: string | null;
  target_project_name?: string | null;
  first_work_date: string;
  live_entry_recruiter_name: string | null;
  claimant_app_user_id: string;
  claimant_display_name: string;
  reason: string;
  qlda_response_status: "PENDING" | "HANDLED" | "DECLINED";
  version: number;
  created_at: string;
};

export type HomeCardRecruitOps = {
  is_project_manager: boolean;
  my_hired_week_count: number;
  my_hired_month_count: number;
  pending_confirmation_count: number;
  cccd_needs_review_count: number;
  open_posts_count: number;
  my_open_posts_count: number;
  transfer_unread_count: number;
  pending_items: HomeRecruitOpsPendingItem[];
  qlda_salary_advance_attention: {
    needs_info_count: number;
    retake_required_count: number;
    not_uploaded_count: number;
    items: HomeQldaSalaryAdvanceAttentionItem[];
  } | null;
  worker_attendance_anomalies: {
    open_count: number;
    missing_checkout_count: number;
    project_changed_mid_shift_count: number;
  } | null;
  crm_pending_handoffs?: {
    total_count: number;
    items: HomeCrmPendingHandoffItem[];
    qlda_disputes_count?: number;
    qlda_disputes?: HomeQldaPendingDisputeItem[];
    actionable_total_count?: number;
  } | null;
};

export type HomeManagerLeaveItem = {
  request_id: string;
  employee_name: string;
  employee_code: string | null;
  requested_units: number;
  pay_treatment: string;
  start_date: string | null;
  end_date: string | null;
  submitted_at: string;
  row_version: number;
};

export type HomeManagerExplanationItem = {
  explanation_id: string;
  employee_name: string;
  employee_code: string | null;
  business_date: string;
  slot_code: string;
  slot_label: string;
  target_time: string;
  original_slot_status: string;
  submitted_at: string;
  row_version: number;
};

export type HomeManagerWorkReportItem = {
  obligation_id: string;
  submission_id: string;
  template_name: string;
  assignee_name: string;
  team_name: string | null;
  period_key: string;
  submitted_at: string;
  is_late: boolean;
  version: number;
};

export type HomeManagerTodayAttendancePreviewItem = {
  checkin_id: string;
  app_user_id: string;
  employee_name: string;
  employee_code: string | null;
  sequence_in_day: number;
  captured_at: string;
  distance_status: string | null;
};

export type HomeCardManagerPeople = {
  can_approve_leave: boolean;
  can_approve_explanations: boolean;
  can_review_work_reports: boolean;
  can_view_attendance_report: boolean;
  can_view_leave_admin: boolean;
  leave_pending_count: number;
  leave_pending_items: HomeManagerLeaveItem[];
  explanation_pending_count: number;
  explanation_pending_items: HomeManagerExplanationItem[];
  work_report_pending_count: number;
  work_report_pending_items: HomeManagerWorkReportItem[];
  today_attendance: {
    business_date: string;
    scope_kind: string;
    checked_in_employees_count: number;
    total_checkins_count: number;
    approved_leave_today_count: number;
    pending_leave_today_count: number;
    preview_items: HomeManagerTodayAttendancePreviewItem[];
  } | null;
};

export type HomeSelfWorkReportItem = {
  obligation_id: string;
  template_name: string;
  period_key: string;
  due_at: string;
  submission_state: string;
  is_overdue: boolean;
};

export type HomeSelfBulletinItem = {
  bulletin_id: string;
  title: string;
  category: string;
  is_pinned: boolean;
  is_unread: boolean;
  published_at: string | null;
};

export type HomeCardAttendanceSelf = {
  today_vn: string;
  today_checkin: {
    checked_in: boolean;
    checkin_count: number;
    first_checkin_at: string | null;
    last_checkin_at: string | null;
  };
  month_attendance: {
    year_month: string;
    checked_in_days: number;
    total_checkins: number;
    approved_leave_days_units: number;
    approved_explanations_count: number;
  };
  leave: {
    profile_configured: boolean;
    employment_status: string;
    available_units: number;
    reserved_units: number;
    pending_requests_count: number;
    carry_over_units: number;
    carry_over_expires_after_date: string | null;
  };
  my_explanations: {
    pending_count: number;
    today_eligible_missing_or_late_count: number;
  };
  my_work_reports: {
    has_obligations: boolean;
    active_count: number;
    overdue_count: number;
    rejected_count: number;
    items: HomeSelfWorkReportItem[];
  };
  bulletins: {
    unread_count: number;
    items: HomeSelfBulletinItem[];
  };
};

export type HomeHotSubledgerItem = {
  partner_kind: "VENDOR" | "COLLABORATOR";
  partner_id: string;
  partner_display_name: string;
  project_id: string | null;
  project_display_name: string | null;
  contract_type: string;
  current_balance_minor: number;
  overdue_payable_minor: number;
  due_today_payable_minor: number;
  due_status: "OVERDUE" | "DUE_TODAY" | "PAYABLE";
};

export type HomeAccountantSalaryAdvanceItem = {
  request_id: string;
  project_id: string;
  project_name: string | null;
  worker_name: string;
  pm_display_name: string | null;
  requested_amount_vnd: number;
  request_state: string;
  evidence_review_state: string;
  payment_method: string | null;
  has_validated_portrait: boolean;
  can_decide: boolean;
  version: number;
};

export type HomeCardPartnerFinance = {
  can_view_vendor_finance: boolean;
  can_record_vendor_finance: boolean;
  can_reconcile_vendor_finance: boolean;
  can_view_shared_advance: boolean;
  visibility_scope: "ALL" | "PROJECT_SCOPED" | null;
  vendor_finance: {
    overdue_payable_minor: number;
    overdue_entry_count: number;
    partners_with_overdue_count: number;
    due_today_payable_minor: number;
    due_today_entry_count: number;
    shared_advance_balance_minor: number;
    uninitialized_vendor_count: number;
    hot_subledgers: HomeHotSubledgerItem[];
  } | null;
  salary_advance_accountant: {
    open_count: number;
    open_amount_vnd: number;
    pending_review_count: number;
    waiting_pm_count: number;
    items: HomeAccountantSalaryAdvanceItem[];
  } | null;
};

export type HomeCardAdmin = {
  maintenance: {
    bi_enabled: boolean;
    bi_message: string;
    portal_enabled: boolean;
    portal_message: string;
    version: number;
  };
  open_review_holds_count: number;
  cccd_needs_review_count: number;
  total_users_count: number;
  active_users_count: number;
  disabled_users_count: number;
  active_persons_count: number;
  unlinked_active_users_count: number;
};

export type HomeCardBod0Pii = {
  strict_zero_pii: true;
  workforce_3_channels: {
    hired_30d_total: number;
    working_on_count: number;
    waiting_pending_count: number;
    off_total_count: number;
    d7_retention_pct: number | null;
    channels: Array<{
      channel_key: "hrp_direct" | "hrp_ctv" | "vendor";
      hired_30d: number;
      working_on: number;
    }>;
    hrp_direct_self_30d?: number;
    hrp_direct_ads_30d?: number;
    ads_zalo_oa_30d?: number;
    ads_facebook_30d?: number;
  } | null;
  crm_30d_and_omnichannel: {
    total_cycles_30d: number;
    contacted_30d: number;
    interview_scheduled_30d: number;
    converted_30d: number;
    conversion_rate_pct: number;
    pending_reconcile_count: number;
    can_edit_dispatch_weights: boolean;
    omnichannel: {
      total_conversations_30d: number;
      zalo_conversations_30d: number;
      facebook_conversations_30d: number;
      phone_captured_30d: number;
      sla_breached_open_count: number;
      avg_first_response_seconds: number | null;
    };
  } | null;
  salary_advance_supervisory: {
    read_only: true;
    open_count: number;
    needs_info_count: number;
    pending_review_count: number;
    approved_month_amount_vnd: number;
    reviewed_month_amount_vnd: number;
  } | null;
  vendor_finance_overdue: {
    total_overdue_payable_minor: number;
    overdue_entry_count: number;
    partners_with_overdue_count: number;
  } | null;
  vendor_finance_tax_backlog?: {
    unpaid_tax_total_minor: number;
    unpaid_vat_minor: number;
    unpaid_tncn_minor: number;
    unpaid_entry_count: number;
    partners_with_unpaid_tax_count: number;
  } | null;
};

export type HomeApprovalCountsSummary = {
  action_required_total: number;
  my_submitted_open: number;
  monitoring_total: number;
};

export type HomeMyAssetsSummary = {
  active_count: number;
  unacknowledged_count: number;
  total_estimated_value_vnd: number;
};

export type HomeSummaryPayload = {
  generated_at: string;
  today_vn: string;
  actor: HomeActorSummary;
  capabilities: HomeCapabilitiesSummary;
  cards_status: HomeCardsStatusMap;
  profile_banner: HomeProfileBanner | null;
  card_crm_operate: HomeCardCrmOperate | null;
  card_crm_manage: HomeCardCrmManage | null;
  card_recruit_ops: HomeCardRecruitOps | null;
  card_manager_people: HomeCardManagerPeople | null;
  card_attendance_self: HomeCardAttendanceSelf | null;
  card_partner_finance: HomeCardPartnerFinance | null;
  card_admin: HomeCardAdmin | null;
  card_bod_0pii: HomeCardBod0Pii | null;
  approval_counts?: HomeApprovalCountsSummary | null;
  my_assets_summary?: HomeMyAssetsSummary | null;
};

export type HomeUrgencyTier = "P0" | "P1" | "P2";

export type HomeRankedCard = {
  id: HomeBusinessCardId;
  tier: HomeUrgencyTier;
  priorityScore: number;
  urgentCount: number;
  activeCount: number;
  status: HomeCardStatus;
  quiet: boolean;
};

export type HomeCardColumns = {
  main: HomeRankedCard[];
  side: HomeRankedCard[];
  quiet: HomeRankedCard[];
  isOfficePersonalOnly: boolean;
};

function asSafeInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : 0;
}

function getCardStatus(summary: HomeSummaryPayload, cardId: HomeCardId): HomeCardStatus {
  const status = summary.cards_status?.[cardId];
  if (status === "ok" || status === "degraded" || status === "disabled") {
    return status;
  }
  return summary[cardId] != null ? "ok" : "disabled";
}

function evaluateBusinessCardSignals(
  summary: HomeSummaryPayload,
  cardId: HomeBusinessCardId,
): { urgentCount: number; activeCount: number; weight: number } {
  switch (cardId) {
    case "card_crm_operate": {
      const c = summary.card_crm_operate;
      if (!c) return { urgentCount: 0, activeCount: 0, weight: 0 };
      const sla = asSafeInt(c.sla_breached_count);
      const overdue = asSafeInt(c.overdue_count);
      const disputes = asSafeInt(c.mismatch_or_dispute_count);
      const active =
        asSafeInt(c.due_today_count) +
        asSafeInt(c.today_appointments_count) +
        asSafeInt(c.total_active_count);
      return {
        urgentCount: sla + overdue + disputes,
        activeCount: active,
        weight: sla * 100 + disputes * 85 + overdue * 60 + active,
      };
    }
    case "card_crm_manage": {
      const c = summary.card_crm_manage;
      if (!c) return { urgentCount: 0, activeCount: 0, weight: 0 };
      const needsAssign = asSafeInt(c.inbox_needs_assignment_count);
      const sla = asSafeInt(c.inbox_sla_breached_count);
      const reconcile = asSafeInt(c.pending_reconcile_count) + asSafeInt(c.open_disputes_count);
      const stopCare = asSafeInt(c.stop_care_proposed_count);
      const active = asSafeInt(c.common_pool_queued) + asSafeInt(c.vendor_queued_available);
      return {
        urgentCount: needsAssign + sla + reconcile + stopCare,
        activeCount: active,
        weight: needsAssign * 100 + sla * 95 + reconcile * 65 + stopCare * 45 + active,
      };
    }
    case "card_recruit_ops": {
      const c = summary.card_recruit_ops;
      if (!c) return { urgentCount: 0, activeCount: 0, weight: 0 };
      const transfer = asSafeInt(c.transfer_unread_count);
      const crmHandoffs = asSafeInt(c.crm_pending_handoffs?.total_count);
      const qldaDisputes = asSafeInt(c.crm_pending_handoffs?.qlda_disputes_count);
      const qlda = c.qlda_salary_advance_attention;
      const adv = qlda
        ? asSafeInt(qlda.needs_info_count) +
          asSafeInt(qlda.retake_required_count) +
          asSafeInt(qlda.not_uploaded_count)
        : 0;
      const cccd = asSafeInt(c.cccd_needs_review_count);
      const anomalies = asSafeInt(c.worker_attendance_anomalies?.open_count);
      const active =
        asSafeInt(c.pending_confirmation_count) + asSafeInt(c.my_open_posts_count);
      return {
        urgentCount: transfer + crmHandoffs + qldaDisputes + adv + cccd + anomalies,
        activeCount: active,
        weight:
          qldaDisputes * 95 +
          transfer * 90 +
          crmHandoffs * 85 +
          adv * 80 +
          cccd * 55 +
          anomalies * 40 +
          active,
      };
    }
    case "card_manager_people": {
      const c = summary.card_manager_people;
      if (!c) return { urgentCount: 0, activeCount: 0, weight: 0 };
      const leave = asSafeInt(c.leave_pending_count);
      const exp = asSafeInt(c.explanation_pending_count);
      const reports = asSafeInt(c.work_report_pending_count);
      const todayPendingLeave = asSafeInt(c.today_attendance?.pending_leave_today_count);
      return {
        urgentCount: leave + exp + reports,
        activeCount: todayPendingLeave,
        weight: leave * 75 + exp * 70 + reports * 55 + todayPendingLeave * 20,
      };
    }
    case "card_attendance_self": {
      const c = summary.card_attendance_self;
      if (!c) return { urgentCount: 0, activeCount: 0, weight: 0 };
      const rejectedOrOverdue =
        asSafeInt(c.my_work_reports?.rejected_count) +
        asSafeInt(c.my_work_reports?.overdue_count);
      const active =
        asSafeInt(c.my_explanations?.today_eligible_missing_or_late_count) +
        asSafeInt(c.my_work_reports?.active_count) +
        asSafeInt(c.bulletins?.unread_count) +
        asSafeInt(c.leave?.pending_requests_count);
      return {
        urgentCount: rejectedOrOverdue,
        activeCount: active,
        weight: rejectedOrOverdue * 50 + active,
      };
    }
    case "card_partner_finance": {
      const c = summary.card_partner_finance;
      if (!c) return { urgentCount: 0, activeCount: 0, weight: 0 };
      const advOpen = asSafeInt(c.salary_advance_accountant?.open_count);
      const advReview = asSafeInt(c.salary_advance_accountant?.pending_review_count);
      const overdue = asSafeInt(c.vendor_finance?.overdue_entry_count);
      const active =
        asSafeInt(c.vendor_finance?.due_today_entry_count) +
        asSafeInt(c.vendor_finance?.uninitialized_vendor_count) +
        asSafeInt(c.salary_advance_accountant?.waiting_pm_count);
      return {
        urgentCount: advOpen + advReview + overdue,
        activeCount: active,
        weight: (advOpen + advReview) * 80 + overdue * 60 + active,
      };
    }
    case "card_admin": {
      const c = summary.card_admin;
      if (!c) return { urgentCount: 0, activeCount: 0, weight: 0 };
      const maint = c.maintenance?.bi_enabled || c.maintenance?.portal_enabled ? 1 : 0;
      const holds = asSafeInt(c.open_review_holds_count);
      const cccd = asSafeInt(c.cccd_needs_review_count);
      const unlinked = asSafeInt(c.unlinked_active_users_count);
      return {
        urgentCount: maint + holds + cccd,
        activeCount: unlinked,
        weight: maint * 90 + holds * 55 + cccd * 40 + unlinked,
      };
    }
    case "card_bod_0pii": {
      return { urgentCount: 0, activeCount: 1, weight: 10_000 };
    }
  }
}

const TIER_ORDER: Readonly<Record<HomeUrgencyTier, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
};

const CANONICAL_CARD_ORDER: Readonly<Record<HomeBusinessCardId, number>> = {
  card_bod_0pii: 0,
  card_manager_people: 1,
  card_crm_manage: 2,
  card_crm_operate: 3,
  card_recruit_ops: 4,
  card_partner_finance: 5,
  card_admin: 6,
  card_attendance_self: 7,
};

/**
 * Pure P0 / P1 / P2 ranking engine for enabled business cards.
 * - `disabled` cards are omitted.
 * - `card_bod_0pii` never collapses to P2 and anchors executive main flow.
 * - `degraded` cards stay in P1 so users see the retry state instead of losing visibility.
 */
export function rankHomeCards(summary: HomeSummaryPayload): HomeRankedCard[] {
  const ranked: HomeRankedCard[] = [];

  for (const id of HOME_BUSINESS_CARD_IDS) {
    const status = getCardStatus(summary, id);
    if (status === "disabled") continue;

    if (status === "degraded") {
      ranked.push({
        id,
        tier: "P1",
        priorityScore: id === "card_bod_0pii" ? 10_000 : 10,
        urgentCount: 0,
        activeCount: 0,
        status,
        quiet: false,
      });
      continue;
    }

    if (summary[id] == null) continue;

    const signals = evaluateBusinessCardSignals(summary, id);
    let tier: HomeUrgencyTier;
    if (id === "card_bod_0pii") {
      tier = "P1";
    } else if (signals.urgentCount > 0) {
      tier = "P0";
    } else if (signals.activeCount > 0) {
      tier = "P1";
    } else {
      tier = "P2";
    }

    ranked.push({
      id,
      tier,
      priorityScore: signals.weight,
      urgentCount: signals.urgentCount,
      activeCount: signals.activeCount,
      status,
      quiet: tier === "P2",
    });
  }

  ranked.sort((a, b) => {
    if (a.id === "card_bod_0pii" && b.id !== "card_bod_0pii" && b.tier !== "P0") return -1;
    if (b.id === "card_bod_0pii" && a.id !== "card_bod_0pii" && a.tier !== "P0") return 1;
    const tierDiff = TIER_ORDER[a.tier] - TIER_ORDER[b.tier];
    if (tierDiff !== 0) return tierDiff;
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    return CANONICAL_CARD_ORDER[a.id] - CANONICAL_CARD_ORDER[b.id];
  });

  return ranked;
}

const PRIMARY_DESKTOP_PROMOTION_ORDER: readonly HomeBusinessCardId[] = [
  "card_manager_people",
  "card_crm_manage",
  "card_crm_operate",
  "card_recruit_ops",
  "card_partner_finance",
  "card_admin",
];

/**
 * Splits ranked cards into Desktop Main (`1.2fr`), Side Rail (`0.8fr`), and Quiet bars.
 */
export function splitRankedCardsForDesktop(rankedCards: readonly HomeRankedCard[]): HomeCardColumns {
  if (rankedCards.length === 0) {
    return { main: [], side: [], quiet: [], isOfficePersonalOnly: false };
  }

  if (rankedCards.every((c) => c.id === "card_attendance_self")) {
    return {
      main: rankedCards.map((c) => ({ ...c, quiet: false })),
      side: [],
      quiet: [],
      isOfficePersonalOnly: true,
    };
  }

  const active = rankedCards.filter((c) => !c.quiet);
  const quiet = rankedCards.filter((c) => c.quiet);

  const main: HomeRankedCard[] = [];
  const side: HomeRankedCard[] = [];

  for (const card of active) {
    if (card.id === "card_bod_0pii") {
      main.unshift(card);
    } else if (card.id === "card_attendance_self") {
      side.push(card);
    } else if (main.length < 3 && (card.tier === "P0" || main.length < 2)) {
      main.push(card);
    } else {
      side.push(card);
    }
  }

  // Zero-Empty-Column invariant (a): promote up to 2 primary operational cards from quiet to main
  if (main.length === 0) {
    for (const cardId of PRIMARY_DESKTOP_PROMOTION_ORDER) {
      if (main.length >= 2) break;
      const idx = quiet.findIndex((c) => c.id === cardId);
      if (idx !== -1) {
        const [promoted] = quiet.splice(idx, 1);
        main.push({ ...promoted, quiet: false });
      }
    }
  }

  // Zero-Empty-Column invariant (b): promote quiet card_attendance_self to full side card when side is empty
  if (side.length === 0 && main.length > 0) {
    const selfIdx = quiet.findIndex((c) => c.id === "card_attendance_self");
    if (selfIdx !== -1) {
      const [promotedSelf] = quiet.splice(selfIdx, 1);
      side.push({ ...promotedSelf, quiet: false });
    }
  }

  // Zero-Empty-Column invariant (c): final safety fallback so main is never empty when cards exist
  if (main.length === 0 && side.length > 0) {
    const moved = side.shift();
    if (moved) main.push(moved);
  }
  if (main.length === 0 && quiet.length > 0) {
    const promoted = quiet.shift();
    if (promoted) main.push({ ...promoted, quiet: false });
  }

  return {
    main,
    side,
    quiet,
    isOfficePersonalOnly: false,
  };
}

// ============================================================================
// Smart Quick-Launch Catalog Metadata & Ranking (3-tier Zero-Leak RBAC)
// ============================================================================

export const QUICK_LAUNCH_MAX_SLOTS = 6;
export const QUICK_LAUNCH_HALF_LIFE_DAYS = 14;
export const QUICK_LAUNCH_DEDUPE_WINDOW_MS = 30_000;
const MS_PER_DAY = 86_400_000;

export type QuickLaunchCatalogMeta = {
  entryId: string;
  cardId: HomeCardId;
  shortLabel: string;
  defaultOrder: number;
};

export const QUICK_LAUNCH_CATALOG_META: Readonly<Record<string, QuickLaunchCatalogMeta>> = {
  "direct-entry": {
    entryId: "direct-entry",
    cardId: "card_recruit_ops",
    shortLabel: "Nhập hồ sơ",
    defaultOrder: 1,
  },
  "crm-leads": {
    entryId: "crm-leads",
    cardId: "card_crm_operate",
    shortLabel: "Hồ sơ & CS",
    defaultOrder: 2,
  },
  "crm-inbox": {
    entryId: "crm-inbox",
    cardId: "card_crm_operate",
    shortLabel: "Hộp thư OA/FB",
    defaultOrder: 3,
  },
  "salary-advances": {
    entryId: "salary-advances",
    cardId: "card_partner_finance",
    shortLabel: "Ứng lương NLĐ",
    defaultOrder: 4,
  },
  "worker-operations": {
    entryId: "worker-operations",
    cardId: "card_recruit_ops",
    shortLabel: "Danh sách NLĐ",
    defaultOrder: 5,
  },
  "recruitment-posts": {
    entryId: "recruitment-posts",
    cardId: "card_recruit_ops",
    shortLabel: "Tin tuyển dụng",
    defaultOrder: 6,
  },
  "cccd-review": {
    entryId: "cccd-review",
    cardId: "card_recruit_ops",
    shortLabel: "Rà soát CCCD",
    defaultOrder: 7,
  },
  "worker-attendance-report": {
    entryId: "worker-attendance-report",
    cardId: "card_recruit_ops",
    shortLabel: "Chấm công NLĐ",
    defaultOrder: 8,
  },
  "crm-management": {
    entryId: "crm-management",
    cardId: "card_crm_manage",
    shortLabel: "Quản lý CRM",
    defaultOrder: 9,
  },
  "leave-approvals": {
    entryId: "leave-approvals",
    cardId: "card_manager_people",
    shortLabel: "Duyệt phép",
    defaultOrder: 10,
  },
  "attendance-report": {
    entryId: "attendance-report",
    cardId: "card_manager_people",
    shortLabel: `Chấm công ${DEFAULT_BI_SHORT_NAME}`,
    defaultOrder: 11,
  },
  "work-report-reviews": {
    entryId: "work-report-reviews",
    cardId: "card_manager_people",
    shortLabel: "Duyệt báo cáo",
    defaultOrder: 12,
  },
  finance: {
    entryId: "finance",
    cardId: "card_partner_finance",
    shortLabel: "Công nợ đối tác",
    defaultOrder: 13,
  },
  "finance-reports": {
    entryId: "finance-reports",
    cardId: "card_partner_finance",
    shortLabel: "Báo cáo công nợ",
    defaultOrder: 14,
  },
  dashboard: {
    entryId: "dashboard",
    cardId: "card_bod_0pii",
    shortLabel: "Báo cáo tuyển dụng",
    defaultOrder: 15,
  },
  "work-report-analytics": {
    entryId: "work-report-analytics",
    cardId: "card_bod_0pii",
    shortLabel: "Theo dõi báo cáo",
    defaultOrder: 16,
  },
  "work-reports": {
    entryId: "work-reports",
    cardId: "card_attendance_self",
    shortLabel: "Báo cáo của tôi",
    defaultOrder: 17,
  },
  leave: {
    entryId: "leave",
    cardId: "card_attendance_self",
    shortLabel: "Nghỉ phép của tôi",
    defaultOrder: 18,
  },
  "attendance-explanations": {
    entryId: "attendance-explanations",
    cardId: "card_attendance_self",
    shortLabel: "Giải trình công",
    defaultOrder: 19,
  },
  bulletins: {
    entryId: "bulletins",
    cardId: "profile_banner",
    shortLabel: `Bản tin ${DEFAULT_BI_SHORT_NAME}`,
    defaultOrder: 20,
  },
  "admin-users": {
    entryId: "admin-users",
    cardId: "card_admin",
    shortLabel: "Người dùng",
    defaultOrder: 21,
  },
  "admin-permission-groups": {
    entryId: "admin-permission-groups",
    cardId: "card_admin",
    shortLabel: "Nhóm quyền",
    defaultOrder: 22,
  },
  "admin-settings-appearance": {
    entryId: "admin-settings-appearance",
    cardId: "card_admin",
    shortLabel: "Cài đặt",
    defaultOrder: 23,
  },
  approvals: {
    entryId: "approvals",
    cardId: "card_attendance_self",
    shortLabel: "Phê duyệt",
    defaultOrder: 24,
  },
  "my-assets": {
    entryId: "my-assets",
    cardId: "card_attendance_self",
    shortLabel: "Tài sản của tôi",
    defaultOrder: 25,
  },
};

export const QUICK_LAUNCH_COLD_START_BY_CARD: Readonly<Record<HomeCardId, readonly string[]>> = {
  card_crm_operate: ["crm-leads", "crm-inbox"],
  card_crm_manage: ["crm-management", "crm-inbox"],
  card_recruit_ops: [
    "direct-entry",
    "worker-operations",
    "recruitment-posts",
    "cccd-review",
    "salary-advances",
    "worker-attendance-report",
  ],
  card_manager_people: ["leave-approvals", "attendance-report", "work-report-reviews"],
  card_attendance_self: ["my-assets", "work-reports", "leave", "attendance-explanations", "bulletins"],
  card_partner_finance: ["finance", "finance-reports", "salary-advances"],
  card_admin: ["admin-users", "admin-permission-groups", "admin-settings-appearance"],
  card_bod_0pii: ["dashboard", "crm-management", "work-report-analytics"],
  profile_banner: ["work-reports", "leave", "attendance-explanations", "bulletins"],
};

export type QuickLaunchUsageRecord = {
  /** Decayed visit score (`s`). */
  s: number;
  /** Epoch ms timestamp of last visit (`t`). */
  t: number;
};

export type QuickLaunchUsageMap = Record<string, QuickLaunchUsageRecord>;

export type QuickLaunchSlot = {
  entryId: string;
  label: string;
  shortLabel: string;
  path: string;
  source: "pinned" | "recent" | "cold_start";
  pinned: boolean;
  score: number;
};

export function computeQuickLaunchDecayedScore(
  score: number,
  elapsedMs: number,
  halfLifeDays = QUICK_LAUNCH_HALF_LIFE_DAYS,
): number {
  if (!Number.isFinite(score) || score <= 0) return 0;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return score;
  const daysElapsed = elapsedMs / MS_PER_DAY;
  return score * Math.pow(0.5, daysElapsed / halfLifeDays);
}

export function recordQuickLaunchVisit(
  usageMap: QuickLaunchUsageMap,
  entryId: string,
  nowMs: number,
): QuickLaunchUsageMap {
  const existing = usageMap[entryId];
  if (existing && Number.isFinite(existing.t) && nowMs - existing.t < QUICK_LAUNCH_DEDUPE_WINDOW_MS) {
    return usageMap;
  }
  const decayed = existing
    ? computeQuickLaunchDecayedScore(existing.s, Math.max(0, nowMs - existing.t))
    : 0;
  return {
    ...usageMap,
    [entryId]: {
      s: Number((decayed + 1).toFixed(4)),
      t: nowMs,
    },
  };
}

/**
 * Resolves Quick-Launch slots using the 3-tier hybrid ranking (Pinned -> Time-decayed -> Cold-start)
 * and enforces Zero-Leak RBAC by intersecting every candidate against server `allowedEntries`.
 */
export function resolveQuickLaunchShortLabel(
  entryId: string,
  fallbackLabel: string,
  branding: Partial<OrgBrandingIdentity> | null = null,
): string {
  const { shortName } = resolveBrandingIdentity(branding);
  if (entryId === "attendance-report") return `Chấm công ${shortName}`;
  if (entryId === "bulletins") return `Bản tin ${shortName}`;
  return QUICK_LAUNCH_CATALOG_META[entryId]?.shortLabel ?? fallbackLabel;
}

export function resolveQuickLaunchSlots(input: {
  allowedEntries: readonly NavMenuEntry[];
  activeCardIds: readonly HomeCardId[];
  pinnedIds?: readonly string[];
  usageMap?: QuickLaunchUsageMap;
  nowMs?: number;
  maxSlots?: number;
  branding?: Partial<OrgBrandingIdentity> | null;
}): QuickLaunchSlot[] {
  const maxSlots = Math.max(1, Math.min(input.maxSlots ?? QUICK_LAUNCH_MAX_SLOTS, 12));
  const nowMs = input.nowMs ?? Date.now();
  const allowedMap = new Map<string, NavMenuEntry>();
  for (const entry of input.allowedEntries) {
    allowedMap.set(entry.id, entry);
  }

  const picked = new Set<string>();
  const slots: QuickLaunchSlot[] = [];

  const pushSlot = (
    entryId: string,
    source: QuickLaunchSlot["source"],
    score: number,
  ): boolean => {
    if (slots.length >= maxSlots || picked.has(entryId)) return false;
    const entry = allowedMap.get(entryId);
    if (!entry) return false;
    picked.add(entryId);
    slots.push({
      entryId,
      label: entry.label,
      shortLabel: resolveQuickLaunchShortLabel(entryId, entry.label, input.branding),
      path: entry.path,
      source,
      pinned: source === "pinned",
      score,
    });
    return true;
  };

  for (const id of input.pinnedIds ?? []) {
    pushSlot(id, "pinned", 0);
    if (slots.length >= maxSlots) return slots;
  }

  const usageMap = input.usageMap ?? {};
  const recentCandidates = Object.entries(usageMap)
    .filter(([id]) => allowedMap.has(id) && !picked.has(id))
    .map(([id, rec]) => ({
      id,
      decayed: computeQuickLaunchDecayedScore(rec.s, Math.max(0, nowMs - rec.t)),
      lastTs: rec.t,
    }))
    .filter((item) => item.decayed > 0.01)
    .sort((a, b) => {
      if (b.decayed !== a.decayed) return b.decayed - a.decayed;
      if (b.lastTs !== a.lastTs) return b.lastTs - a.lastTs;
      return a.id.localeCompare(b.id);
    });

  for (const item of recentCandidates) {
    pushSlot(item.id, "recent", item.decayed);
    if (slots.length >= maxSlots) return slots;
  }

  for (const cardId of input.activeCardIds) {
    for (const candidateId of QUICK_LAUNCH_COLD_START_BY_CARD[cardId] ?? []) {
      pushSlot(candidateId, "cold_start", 0);
      if (slots.length >= maxSlots) return slots;
    }
  }

  const orderedCatalogIds = Object.values(QUICK_LAUNCH_CATALOG_META)
    .sort((a, b) => a.defaultOrder - b.defaultOrder)
    .map((m) => m.entryId);
  for (const id of orderedCatalogIds) {
    pushSlot(id, "cold_start", 0);
    if (slots.length >= maxSlots) return slots;
  }

  return slots;
}
