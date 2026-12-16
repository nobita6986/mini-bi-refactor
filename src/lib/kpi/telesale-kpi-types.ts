import type { TelesaleKpiErrorCode } from "./telesale-kpi-contract.ts";

export type TelesaleKpiRolloutStage =
  | "SHADOW_TRIAL"
  | "PARALLEL_PAYROLL"
  | "SEMI_AUTO_LOCK"
  | "FULL_AUTO_PAYROLL";

export type TelesaleKpiLeadHandlingMode = "PROPORTIONAL" | "ALL_OR_NOTHING";
export type TelesaleKpiLaborCalcMode = "FLAT_ALL" | "PROGRESSIVE";
export type TelesaleKpiSnapshotStatus = "OPEN" | "LOCKED" | "APPROVED";
export type TelesaleKpiLaborSource = "ESTIMATED_ON_DAYS" | "PAYROLL_VERIFIED";
export type PostHireMilestoneCode = "D1" | "D3" | "D7" | "D10";
export type PostHireTaskStatus =
  | "PENDING"
  | "COMPLETED"
  | "OVERDUE_COMPLETED"
  | "AUTO_CANCELLED";
export type PostHireWorkerHealth = "STABLE" | "AT_RISK" | "ISSUE" | "LEFT_JOB";
export type TelesaleAdjustmentKind =
  | "DISCIPLINE_PENALTY"
  | "MANUAL_SCORE_DELTA"
  | "BONUS_FORFEITED_VIOLATION"
  | "BONUS_FORFEIT_REVERSAL";
export type TelesaleViolationClause =
  | "CLAUSE_A_ETHICS_HARM"
  | "CLAUSE_B_CONFLICT_INTEREST"
  | "CLAUSE_C_NDA_NONCOMPETE"
  | "CLAUSE_D_ABUSE_AUTHORITY";

export type TelesaleKpiAccess = {
  app_user_id: string;
  can_access: boolean;
  is_telesale: boolean;
  can_view_all: boolean;
  can_manage_kpi: boolean;
  can_admin_policy: boolean;
};

export type ConversionRateTier = {
  min_rate: number;
  points: number;
};

export type DailyHireBonusTier = {
  min_hires_exclusive: number;
  bonus_vnd: number;
  bonus_points: number;
};

export type LaborCommissionTier = {
  tier: number;
  min_workers: number;
  max_workers: number | null;
  rate_vnd: number;
};

export type WorkKpiGradeTier = {
  grade: string;
  label: string;
  min_score: number;
  can_raise?: boolean;
  monthly_bonus_vnd?: number;
  quarterly_bonus_vnd?: number;
  annual_bonus_vnd?: number;
};

export type BaseSalaryTier = {
  level: number;
  min_workers: number;
  max_workers: number | null;
  base_salary_vnd: number;
};

export type ThirteenthMonthTier = {
  level: number;
  label: string;
  min_workers: number;
  multiplier: number;
};

export type TelesaleKpiPolicy = {
  version: number;
  is_active: boolean;
  rollout_stage: TelesaleKpiRolloutStage;
  lead_handling_mode: TelesaleKpiLeadHandlingMode;
  labor_tier_calc_mode: TelesaleKpiLaborCalcMode;
  interview_confirm_deadline_vn: string;
  attendance_checkin_deadline_vn: string;
  attendance_checkout_min_vn: string;
  default_min_workdays_for_kpi: number;
  standard_monthly_workdays: number;
  discipline_penalty_per_incident: number;
  weights_json: {
    lead_handling: number;
    conversion_rate: number;
    interview_confirm: number;
    post_hire_d1: number;
    post_hire_10d: number;
    discipline: number;
    [key: string]: number;
  };
  conversion_rate_tiers_json: ConversionRateTier[];
  daily_hire_bonus_tiers_json: DailyHireBonusTier[];
  labor_commission_tiers_json: LaborCommissionTier[];
  work_kpi_grade_tiers_json: WorkKpiGradeTier[];
  base_salary_tiers_json: BaseSalaryTier[];
  thirteenth_month_tiers_json: ThirteenthMonthTier[];
  allowance_defaults_json: {
    base_salary_vnd?: number;
    attendance_bonus_vnd?: number;
    transport_allowance_vnd?: number;
    housing_allowance_vnd?: number;
    meal_per_day_vnd?: number;
    seniority_per_year_vnd?: number;
    [key: string]: number | undefined;
  };
  change_note?: string | null;
  created_at?: string;
};

export type TelesaleKpiMonthlySnapshot = {
  snapshot_id: string;
  app_user_id: string;
  display_name?: string | null;
  employee_code?: string | null;
  period_month: string;
  policy_version: number;
  rollout_stage: TelesaleKpiRolloutStage;
  status: TelesaleKpiSnapshotStatus;
  labor_kpi_source: TelesaleKpiLaborSource;
  working_days_elapsed: number;
  month_assigned_leads: number;
  month_handled_leads: number;
  month_hired_count: number;
  month_conversion_rate: number;
  score_lead_handling: number;
  score_conversion_rate: number;
  score_interview_confirm: number;
  score_post_hire_d1: number;
  score_post_hire_10d: number;
  score_discipline: number;
  daily_bonus_points_sum: number;
  daily_bonus_vnd_sum: number;
  manual_score_delta_sum: number;
  final_work_kpi_score: number;
  work_kpi_grade: string;
  work_kpi_grade_label: string;
  can_raise_salary: boolean;
  work_kpi_monthly_bonus_vnd: number;
  estimated_eligible_workers: number;
  payroll_eligible_workers: number | null;
  effective_eligible_workers: number;
  labor_commission_tier: number;
  labor_commission_rate_vnd: number;
  labor_commission_bonus_vnd: number;
  actual_workdays: number;
  paid_leave_days: number;
  full_attendance_eligible: boolean;
  salary_level: number;
  base_salary_full_vnd: number;
  base_salary_prorated_vnd: number;
  attendance_bonus_vnd: number;
  transport_allowance_vnd: number;
  housing_allowance_vnd: number;
  meal_allowance_vnd: number;
  seniority_years: number;
  seniority_allowance_vnd: number;
  bonus_forfeited: boolean;
  total_bonus_vnd: number;
  total_estimated_income_vnd: number;
  next_tier_workers_needed: number | null;
  next_tier_rate_vnd: number | null;
  breakdown_json?: {
    as_of_date?: string | null;
    joined_on?: string | null;
    interview_confirmed_days?: number;
    d1_tasks_due?: number;
    d1_tasks_completed_on_time?: number;
    d10_tasks_due?: number;
    d10_tasks_completed_on_time?: number;
    month_discipline_penalty?: number;
  };
  locked_at?: string | null;
  approved_at?: string | null;
  computed_at?: string | null;
};

export type TelesaleKpiDailySnapshot = {
  snapshot_id: string;
  app_user_id: string;
  business_date: string;
  period_month: string;
  policy_version: number;
  is_working_day: boolean;
  assigned_leads_count: number;
  handled_leads_count: number;
  score_lead_handling: number;
  mtd_leads_count: number;
  mtd_hired_count: number;
  mtd_conversion_rate: number;
  score_conversion_rate: number;
  interview_confirmed_on_time: boolean;
  score_interview_confirm: number;
  d1_tasks_due: number;
  d1_tasks_completed_on_time: number;
  score_post_hire_d1: number;
  d10_tasks_due: number;
  d10_tasks_completed_on_time: number;
  score_post_hire_10d: number;
  late_arrival_flag: boolean;
  early_leave_flag: boolean;
  report_missed_or_late_flag: boolean;
  manual_discipline_penalty: number;
  score_discipline: number;
  daily_hires_count: number;
  daily_bonus_points: number;
  daily_bonus_vnd: number;
  manual_score_delta: number;
  total_score: number;
  breakdown_json?: {
    first_punch_vn?: string | null;
    last_punch_vn?: string | null;
    punch_count?: number;
    has_full_leave?: boolean;
    has_am_excuse?: boolean;
    has_pm_excuse?: boolean;
    unhandled_cycle_ids?: string[];
  };
  computed_at?: string | null;
};

export type TelesaleKpiAdjustment = {
  adjustment_id: string;
  app_user_id: string;
  target_name?: string | null;
  period_month: string;
  business_date?: string | null;
  adjustment_kind: TelesaleAdjustmentKind;
  points_delta: number;
  violation_clause?: TelesaleViolationClause | null;
  reason: string;
  reference_code?: string | null;
  created_by_app_user_id: string;
  created_by_name?: string | null;
  created_at: string;
};

export type TelesaleKpiMonthlyDashboardPayload = {
  period_month: string;
  as_of_date: string;
  access: TelesaleKpiAccess;
  policy: TelesaleKpiPolicy;
  monthly_snapshots: TelesaleKpiMonthlySnapshot[];
  daily_snapshots: TelesaleKpiDailySnapshot[];
  adjustments: TelesaleKpiAdjustment[];
};

export type TelesaleKpiDailyDetailPayload = {
  app_user_id: string;
  business_date: string;
  snapshot: TelesaleKpiDailySnapshot | null;
  post_hire_tasks_due: PostHireCareTaskItem[];
};

export type TelesaleKpiQuarterlyAnnualItem = {
  app_user_id: string;
  display_name: string;
  employee_code: string | null;
  joined_on: string | null;
  current_salary_level: number;
  current_base_salary_vnd: number;
  quarterly: {
    year: number;
    quarter: number;
    months_evaluated: number;
    avg_work_kpi_score: number;
    avg_eligible_workers: number;
    grade: string;
    grade_label: string;
    bonus_forfeited: boolean;
    quarterly_work_kpi_bonus_vnd: number;
    lcb_raw_level: number | null;
    lcb_recommended_level: number;
    lcb_recommended_salary_vnd: number;
    lcb_stepped_down_due_to_low_kpi: boolean;
  };
  annual: {
    year: number;
    months_evaluated: number;
    avg_work_kpi_score: number;
    avg_eligible_workers: number;
    grade: string;
    grade_label: string;
    bonus_forfeited: boolean;
    annual_work_kpi_bonus_vnd: number;
    months_worked_in_year: number;
    n_factor: number;
    t13_raw_level: number;
    t13_effective_level: number;
    t13_level_label: string;
    t13_k_multiplier: number;
    t13_stepped_down_due_to_low_kpi: boolean;
    thirteenth_month_bonus_vnd: number;
  };
};

export type TelesaleKpiQuarterlyAnnualPayload = {
  year: number;
  quarter: number;
  policy_version: number;
  items: TelesaleKpiQuarterlyAnnualItem[];
};

export type PostHireCareTaskItem = {
  task_id: string;
  entry_id: string;
  worker_id: string | null;
  worker_code: string | null;
  worker_name: string | null;
  worker_phone: string | null;
  project_id: string;
  project_name: string | null;
  assignee_app_user_id: string;
  assignee_name: string | null;
  milestone_code: PostHireMilestoneCode;
  first_work_date: string;
  due_date: string;
  status: PostHireTaskStatus;
  worker_health: PostHireWorkerHealth | null;
  review_rating: number | null;
  checkin_note: string | null;
  completed_at: string | null;
  cancelled_reason: string | null;
  version: number;
};

export type TomorrowInterviewAppointment = {
  appointment_id: string;
  care_cycle_id: string;
  contact_name: string;
  target_project_id: string | null;
  project_name: string | null;
  scheduled_at: string;
  scheduled_date_vn: string;
  status: string;
};

export type InterviewConfirmationRecord = {
  confirmation_id: string;
  app_user_id: string;
  business_date: string;
  target_interview_date: string;
  expected_appointment_count: number;
  confirmed_appointment_count: number;
  confirmed_appointment_ids: string[];
  confirmed_at: string;
  on_time: boolean;
  note: string | null;
};

export type InterviewConfirmationPayload = {
  app_user_id: string;
  business_date: string;
  target_interview_date: string;
  deadline_vn: string;
  confirmation: InterviewConfirmationRecord | null;
  tomorrow_appointments: TomorrowInterviewAppointment[];
};

export type StatusTone = "neutral" | "info" | "primary" | "success" | "warning" | "danger";

export function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function formatKpiVnd(amount: unknown): string {
  const num = toNumber(amount, Number.NaN);
  if (!Number.isFinite(num)) return "—";
  return `${Math.round(num).toLocaleString("vi-VN")}\u00A0₫`;
}

export function formatKpiScore(score: unknown): string {
  const num = toNumber(score, Number.NaN);
  if (!Number.isFinite(num)) return "—";
  return num.toLocaleString("vi-VN", {
    minimumFractionDigits: Number.isInteger(num) ? 0 : 1,
    maximumFractionDigits: 2,
  });
}

export function formatKpiPercent(rate: unknown): string {
  const num = toNumber(rate, Number.NaN);
  if (!Number.isFinite(num)) return "—";
  return `${(num * 100).toLocaleString("vi-VN", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })}%`;
}

export function getCurrentVnYearMonth(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? String(now.getUTCFullYear());
  const month =
    parts.find((p) => p.type === "month")?.value ?? String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function parseYearAndQuarterFromMonth(periodMonth: string): {
  year: number;
  quarter: number;
} {
  const match = /^(\d{4})-(\d{2})/.exec(periodMonth.trim());
  if (!match) {
    const fallback = getCurrentVnYearMonth();
    return parseYearAndQuarterFromMonth(fallback);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const quarter = Math.min(4, Math.max(1, Math.ceil(month / 3)));
  return { year, quarter };
}

export function getRolloutStageMeta(stage: TelesaleKpiRolloutStage | string): {
  stepBadge: string;
  label: string;
  description: string;
  tone: StatusTone;
} {
  switch (stage) {
    case "SHADOW_TRIAL":
      return {
        stepBadge: "Bước 1/4",
        label: "Chạy thử đối chiếu (Shadow)",
        description:
          "Hệ thống tự chấm hàng ngày và tạm tính KPI LĐ theo ngày ON/OFF để đối soát công thức trước khi gắn lương.",
        tone: "info",
      };
    case "PARALLEL_PAYROLL":
      return {
        stepBadge: "Bước 2/4",
        label: "Song song với bảng công nhà máy",
        description:
          "Ưu tiên số LĐ đạt công từ Bảng công nhà máy (Workday Payroll) khi đã công bố; giữ tạm tính ON/OFF cho ngày chưa có bảng công.",
        tone: "primary",
      };
    case "SEMI_AUTO_LOCK":
      return {
        stepBadge: "Bước 3/4",
        label: "Bán tự động & Chốt kỳ duyệt",
        description:
          "Số liệu tự động điền bảng chấm KPI tháng, Quản lý kiểm tra và bấm Chốt kỳ -> Ban Giám đốc phê duyệt.",
        tone: "warning",
      };
    case "FULL_AUTO_PAYROLL":
      return {
        stepBadge: "Bước 4/4",
        label: "Tự động hoàn toàn gắn bảng lương",
        description:
          "Điểm KPI công việc, hoa hồng LĐ và phụ cấp được khóa tự động làm đầu vào chính thức cho kỳ lương.",
        tone: "success",
      };
    default:
      return {
        stepBadge: "Bước 1/4",
        label: String(stage || "Chạy thử"),
        description: "Theo dõi đánh giá KPI Telesale tự động.",
        tone: "neutral",
      };
  }
}

export function getWorkKpiGradeMeta(
  grade: string | null | undefined,
  label?: string | null,
): { label: string; tone: StatusTone } {
  switch ((grade ?? "").toUpperCase()) {
    case "EXCELLENT":
      return { label: label || "Xuất sắc", tone: "success" };
    case "GOOD":
      return { label: label || "Tốt", tone: "primary" };
    case "PASS":
      return { label: label || "Đạt", tone: "info" };
    case "AVERAGE":
      return { label: label || "Trung bình", tone: "warning" };
    default:
      return { label: label || "Không đạt", tone: "danger" };
  }
}

export function getSnapshotStatusMeta(status: TelesaleKpiSnapshotStatus | string): {
  label: string;
  tone: StatusTone;
} {
  switch (status) {
    case "APPROVED":
      return { label: "Đã phê duyệt", tone: "success" };
    case "LOCKED":
      return { label: "Đã chốt kỳ", tone: "warning" };
    default:
      return { label: "Đang mở (tự cập nhật)", tone: "info" };
  }
}

export function getLaborSourceMeta(source: TelesaleKpiLaborSource | string): {
  label: string;
  shortLabel: string;
  tone: StatusTone;
} {
  if (source === "PAYROLL_VERIFIED") {
    return {
      label: "Bảng công nhà máy đã đối soát",
      shortLabel: "Bảng công nhà máy",
      tone: "success",
    };
  }
  return {
    label: "Tạm tính theo ngày ON/OFF thực tế",
    shortLabel: "Tạm tính ON/OFF",
    tone: "info",
  };
}

export function getViolationClauseLabel(clause: string | null | undefined): string {
  switch (clause) {
    case "CLAUSE_A_ETHICS_HARM":
      return "Mục a — Vi phạm đạo đức nghề nghiệp, gây tổn hại uy tín công ty";
    case "CLAUSE_B_CONFLICT_INTEREST":
      return "Mục b — Xung đột lợi ích / tuyển dụng cho đơn vị khác";
    case "CLAUSE_C_NDA_NONCOMPETE":
      return "Mục c — Vi phạm bảo mật dữ liệu (NDA) hoặc thỏa thuận không cạnh tranh";
    case "CLAUSE_D_ABUSE_AUTHORITY":
      return "Mục d — Lợi dụng chức vụ/quyền hạn trục lợi hoặc thu phí trái quy định";
    default:
      return "—";
  }
}

export function getAdjustmentKindMeta(kind: TelesaleAdjustmentKind | string): {
  label: string;
  tone: StatusTone;
} {
  switch (kind) {
    case "DISCIPLINE_PENALTY":
      return { label: "Trừ điểm kỷ luật / tác phong", tone: "warning" };
    case "MANUAL_SCORE_DELTA":
      return { label: "Điều chỉnh điểm minh bạch", tone: "info" };
    case "BONUS_FORFEITED_VIOLATION":
      return { label: "Cắt thưởng do vi phạm nghiêm trọng", tone: "danger" };
    case "BONUS_FORFEIT_REVERSAL":
      return { label: "Gỡ quyết định cắt thưởng", tone: "success" };
    default:
      return { label: String(kind), tone: "neutral" };
  }
}

export function getMilestoneMeta(code: PostHireMilestoneCode | string): {
  badge: string;
  title: string;
  tone: StatusTone;
} {
  switch (code) {
    case "D1":
      return { badge: "D+1", title: "Hỏi thăm & đánh giá sau 1 ngày đi làm", tone: "primary" };
    case "D3":
      return { badge: "D+3", title: "Chăm sóc giữ chân mốc ngày thứ 3", tone: "info" };
    case "D7":
      return { badge: "D+7", title: "Chăm sóc giữ chân mốc ngày thứ 7", tone: "info" };
    case "D10":
      return { badge: "D+10", title: "Chăm sóc chốt mốc 10 ngày công KPI", tone: "success" };
    default:
      return { badge: String(code), title: "Chăm sóc sau nhận việc", tone: "neutral" };
  }
}

export function getWorkerHealthMeta(health: PostHireWorkerHealth | string | null): {
  label: string;
  tone: StatusTone;
} {
  switch (health) {
    case "STABLE":
      return { label: "Ổn định, đi làm đều", tone: "success" };
    case "AT_RISK":
      return { label: "Có nguy cơ nghỉ (Cảnh báo QLDA)", tone: "warning" };
    case "ISSUE":
      return { label: "Đang gặp vấn đề (Cảnh báo QLDA)", tone: "danger" };
    case "LEFT_JOB":
      return { label: "Đã nghỉ việc", tone: "neutral" };
    default:
      return { label: "Chưa ghi nhận", tone: "neutral" };
  }
}

export type NextTierProgressView = {
  currentWorkers: number;
  currentTier: number;
  currentRateVnd: number;
  nextWorkersTarget: number | null;
  workersNeeded: number | null;
  nextRateVnd: number | null;
  progressPercent: number;
  message: string;
};

export function computeNextTierProgress(
  snapshot: Pick<
    TelesaleKpiMonthlySnapshot,
    | "effective_eligible_workers"
    | "labor_commission_tier"
    | "labor_commission_rate_vnd"
    | "next_tier_workers_needed"
    | "next_tier_rate_vnd"
  >,
): NextTierProgressView {
  const currentWorkers = Math.max(0, toNumber(snapshot.effective_eligible_workers, 0));
  const currentTier = Math.max(0, toNumber(snapshot.labor_commission_tier, 0));
  const currentRateVnd = Math.max(0, toNumber(snapshot.labor_commission_rate_vnd, 0));
  const workersNeeded =
    snapshot.next_tier_workers_needed === null || snapshot.next_tier_workers_needed === undefined
      ? null
      : Math.max(0, toNumber(snapshot.next_tier_workers_needed, 0));
  const nextRateVnd =
    snapshot.next_tier_rate_vnd === null || snapshot.next_tier_rate_vnd === undefined
      ? null
      : Math.max(0, toNumber(snapshot.next_tier_rate_vnd, 0));

  if (workersNeeded === null || workersNeeded <= 0 || nextRateVnd === null) {
    return {
      currentWorkers,
      currentTier,
      currentRateVnd,
      nextWorkersTarget: null,
      workersNeeded: null,
      nextRateVnd: null,
      progressPercent: 100,
      message:
        currentTier > 0
          ? `Đã đạt mốc hoa hồng cao nhất (Mốc ${currentTier} · ${formatKpiVnd(currentRateVnd)}/LĐ).`
          : "Chưa đủ dữ liệu mốc hoa hồng.",
    };
  }

  const nextWorkersTarget = currentWorkers + workersNeeded;
  const progressPercent =
    nextWorkersTarget > 0
      ? Math.min(100, Math.max(0, Math.round((currentWorkers / nextWorkersTarget) * 100)))
      : 0;

  return {
    currentWorkers,
    currentTier,
    currentRateVnd,
    nextWorkersTarget,
    workersNeeded,
    nextRateVnd,
    progressPercent,
    message: `Còn thiếu ${workersNeeded} LĐ đạt công để lên Mốc ${currentTier + 1} (${formatKpiVnd(nextRateVnd)}/LĐ).`,
  };
}

const KPI_ERROR_MESSAGES_VI: Readonly<Record<string, string>> = {
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  ACTOR_NOT_AVAILABLE: "Tài khoản không khả dụng cho phân hệ KPI Telesale.",
  CSRF_REJECTED: "Yêu cầu bị từ chối vì nguồn truy cập không hợp lệ.",
  VALIDATION_ERROR: "Dữ liệu nhập chưa hợp lệ. Vui lòng kiểm tra lại các trường bắt buộc.",
  KPI_FORBIDDEN: "Bạn không có quyền xem hoặc thao tác dữ liệu KPI này.",
  KPI_POLICY_FORBIDDEN: "Chỉ Ban Giám đốc hoặc Quản trị hệ thống mới được thao tác mục này.",
  KPI_TARGET_USER_NOT_FOUND: "Không tìm thấy nhân sự Telesale được chọn.",
  KPI_SNAPSHOT_NOT_FOUND: "Chưa có bảng điểm KPI cho kỳ này. Hãy bấm Tính lại KPI trước.",
  POST_HIRE_TASK_NOT_FOUND: "Không tìm thấy lịch chăm sóc sau nhận việc này.",
  POST_HIRE_TASK_NOT_PENDING: "Mốc chăm sóc này đã được xử lý hoặc tự động hủy.",
  KPI_PERIOD_LOCKED: "Kỳ KPI đã được chốt hoặc phê duyệt nên không thể chỉnh sửa.",
  KPI_SNAPSHOT_ALREADY_APPROVED: "Bảng điểm tháng này đã được phê duyệt chính thức và khóa vĩnh viễn.",
  KPI_MUST_LOCK_BEFORE_APPROVE: "Cần bấm Chốt kỳ trước khi Phê duyệt chính thức.",
  VERSION_CONFLICT: "Dữ liệu vừa được cập nhật ở phiên khác. Vui lòng tải lại trang.",
  DIRECT_ENTRY_DISABLED: "Tính năng này hiện đang tạm tắt trên hệ thống.",
  KPI_UNAVAILABLE: "Hệ thống KPI tạm thời gián đoạn. Vui lòng thử lại sau ít giây.",
};

export function resolveTelesaleKpiErrorMessage(
  code: TelesaleKpiErrorCode | string | null | undefined,
): string {
  if (!code) return KPI_ERROR_MESSAGES_VI.KPI_UNAVAILABLE;
  return KPI_ERROR_MESSAGES_VI[code] ?? KPI_ERROR_MESSAGES_VI.KPI_UNAVAILABLE;
}
