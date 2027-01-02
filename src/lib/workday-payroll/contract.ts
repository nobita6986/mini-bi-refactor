/**
 * Pure TypeScript contracts & constants for Workday Payroll & Reconciliation
 * (Phase 3 & Phase 4A).
 *
 * Intentionally free of `node:*` or `server-only` imports so both Server APIs
 * and Client UI components can import these types & constants directly.
 */

export const WORKDAY_SCHEMA_VERSION = "schema_v1" as const;
export const WORKDAY_UNIVERSAL_BCC_SCHEMA_VERSION = "bcc_universal_v2" as const;
export const WORKDAY_TEMPLATE_FILENAME = "workday_payroll_template_v1.xlsx" as const;
export const WORKDAY_TEMPLATE_SHEET_NAME = "Bang_Cong_Chuan" as const;
export const WORKDAY_TEMPLATE_GUIDE_SHEET_NAME = "Huong_Dan" as const;

export const WORKDAY_MAX_IMPORT_XLSX_BYTES = 10 * 1024 * 1024;
export const WORKDAY_MAX_UNIVERSAL_BCC_BYTES = 15 * 1024 * 1024;
export const WORKDAY_MAX_HOURS_WARNING_THRESHOLD = 450;
export const WORKDAY_JOIN_LEAVE_TOLERANCE_DAYS = 3;
export const WORKDAY_TIER1_AUTO_THRESHOLD = 75;
export const WORKDAY_TIER1_MARGIN_THRESHOLD = 15;
export const WORKDAY_TIER1_MAX_CANDIDATES = 5;

export type WorkdayTemplateColumnKey =
  | "stt"
  | "company"
  | "worker_name"
  | "join_date"
  | "leave_date"
  | "prev_month_workdays"
  | "hc_workdays"
  | "cn_workdays"
  | "holiday_workdays"
  | "total_workdays"
  | "total_hours"
  | "recruiter"
  | "note";

export type WorkdayTemplateColumnDef = Readonly<{
  index: number; // 1-based Excel column (1..13)
  col: "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "K" | "L" | "M";
  key: WorkdayTemplateColumnKey;
  header: string;
  required: boolean;
  aliases: readonly string[];
}>;

/** Exact 13 fixed columns A:M for `schema_v1` (zero CCCD column). */
export const WORKDAY_TEMPLATE_COLUMNS: readonly WorkdayTemplateColumnDef[] = Object.freeze([
  {
    index: 1,
    col: "A",
    key: "stt",
    header: "STT",
    required: false,
    aliases: ["stt", "so thu tu", "no"],
  },
  {
    index: 2,
    col: "B",
    key: "company",
    header: "Công ty",
    required: true,
    aliases: ["cong ty", "company", "nha may", "ten cong ty"],
  },
  {
    index: 3,
    col: "C",
    key: "worker_name",
    header: "HỌ TÊN CÔNG NHÂN",
    required: true,
    aliases: ["ho ten cong nhan", "ho va ten", "ho ten", "ten cong nhan", "worker name"],
  },
  {
    index: 4,
    col: "D",
    key: "join_date",
    header: "NGÀY VÀO",
    required: false,
    aliases: ["ngay vao", "ngay vao lam", "join date", "start date"],
  },
  {
    index: 5,
    col: "E",
    key: "leave_date",
    header: "NGÀY NGHỈ",
    required: false,
    aliases: ["ngay nghi", "ngay nghi viec", "leave date", "end date"],
  },
  {
    index: 6,
    col: "F",
    key: "prev_month_workdays",
    header: "CÔNG tháng trước",
    required: false,
    aliases: ["cong thang truoc", "cong t truoc", "cong thang 9", "prev month workdays"],
  },
  {
    index: 7,
    col: "G",
    key: "hc_workdays",
    header: "CÔNG HC",
    required: false,
    aliases: ["cong hc", "cong hanh chinh", "hc"],
  },
  {
    index: 8,
    col: "H",
    key: "cn_workdays",
    header: "CÔNG CN",
    required: false,
    aliases: ["cong cn", "cong chu nhat", "cn"],
  },
  {
    index: 9,
    col: "I",
    key: "holiday_workdays",
    header: "Công lễ",
    required: false,
    aliases: ["cong le", "ngay le", "holiday"],
  },
  {
    index: 10,
    col: "J",
    key: "total_workdays",
    header: "TỔNG CÔNG",
    required: true,
    aliases: ["tong cong", "total workdays"],
  },
  {
    index: 11,
    col: "K",
    key: "total_hours",
    header: "Tổng số giờ (thực tế)",
    required: false,
    aliases: ["tong so gio thuc te", "tong so gio", "so gio thuc te", "tong gio", "total hours"],
  },
  {
    index: 12,
    col: "L",
    key: "recruiter",
    header: "NHÂN VIÊN",
    required: false,
    aliases: ["nhan vien", "nv tuyen dung", "nguoi tuyen", "tuyen dung", "recruiter"],
  },
  {
    index: 13,
    col: "M",
    key: "note",
    header: "Ghi chú / Hệ số quy đổi",
    required: false,
    aliases: ["ghi chu he so quy doi", "ghi chu", "he so quy doi", "note"],
  },
]);

export const WORKDAY_PARSE_ISSUE_CODES = [
  "HOURS_FORMULA_MULTIPLIER",
  "HOURS_ANOMALY_OVER_450",
  "DATE_FORMAT_AMBIGUOUS",
  "DATE_INVALID",
  "FORMULA_ERROR_CELL",
  "WORKDAY_SUM_MISMATCH",
  "ZERO_WORKDAY_NONZERO_HOURS",
  "DUPLICATE_NAME_IN_PROJECT_BATCH",
  "MISSING_REQUIRED_FIELD",
] as const;

export type WorkdayParseIssueCode = (typeof WORKDAY_PARSE_ISSUE_CODES)[number];
export type WorkdayParseIssueSeverity = "INFO" | "WARNING" | "ERROR";

export type WorkdayParseIssue = {
  code: WorkdayParseIssueCode;
  severity: WorkdayParseIssueSeverity;
  column: WorkdayTemplateColumnDef["col"] | null;
  message: string;
  detail?: Record<string, unknown>;
};

export const WORKDAY_MATCH_TIERS = [
  "AUTO_DETERMINISTIC",
  "AI_SUGGESTED",
  "CONFIRMED_MANUAL",
  "AMBIGUOUS",
  "UNMATCHED",
] as const;

export type WorkdayMatchTier = (typeof WORKDAY_MATCH_TIERS)[number];

export const SYSTEM_POOL_RECRUITER_KEYS = new Set(["", "hr", "mkt", "ctv", "vendor"]);

export type PayrollCompanyAlias = {
  alias_id?: string;
  normalized_alias: string;
  raw_alias: string;
  project_id: string;
  project_name?: string | null;
  active?: boolean;
};

export type PayrollRecruiterAlias = {
  alias_id?: string;
  normalized_alias: string;
  raw_alias: string;
  app_user_id: string | null;
  recruiter_id?: string | null;
  target_recruiter_id?: string | null;
  target_vendor_id?: string | null;
  alias_source?: "SEED_EXACT" | "MANUAL" | "IMPORT_QUICK_MAP" | string | null;
  provider_type?: "hrp" | "vendor" | string | null;
  recruiter_display_name?: string | null;
  vendor_display_name?: string | null;
  personnel_code?: string | null;
  pool_code?: "SYSTEM_POOL" | null;
  display_name?: string | null;
  active?: boolean;
};

// ---------------------------------------------------------------------------
// Wave 1: Project Pay Cycles, Subperiods, BCC Profiles & Recruiter Aliases v2
// ---------------------------------------------------------------------------

export const PROJECT_CYCLE_TYPES = ["CALENDAR_MONTH", "CUSTOM_ANCHOR_DAY"] as const;
export type ProjectCycleType = (typeof PROJECT_CYCLE_TYPES)[number];

export const PROJECT_PAY_TRACKS = ["TEMPORARY", "PERMANENT"] as const;
export type ProjectPayTrack = (typeof PROJECT_PAY_TRACKS)[number];

export const PROJECT_PAY_PERIOD_STATUSES = ["OPEN", "LOCKED", "CLOSED"] as const;
export type ProjectPayPeriodStatus = (typeof PROJECT_PAY_PERIOD_STATUSES)[number];

export const PROJECT_PAY_SUBPERIOD_STATUSES = ["OPEN", "CLOSED"] as const;
export type ProjectPaySubperiodStatus = (typeof PROJECT_PAY_SUBPERIOD_STATUSES)[number];

export const BCC_PROFILE_ARCHETYPES = [
  "MULTI_ROW_SHIFT_MATRIX",
  "DAILY_PUNCH_LOG",
  "DAILY_TRIPLE_COL_MATRIX",
  "FLAT_SUMMARY_ROW",
] as const;
export type BccProfileArchetype = (typeof BCC_PROFILE_ARCHETYPES)[number];

export type ProjectPayCycleConfig = {
  project_id?: string;
  version?: number;
  temp_cycle_type: ProjectCycleType;
  temp_cycle_anchor_day: number;
  perm_cycle_type: ProjectCycleType;
  perm_cycle_anchor_day: number;
  perm_fee_duration_days: number;
  weekly_payroll_enabled: boolean;
  weekly_holdback_workdays: number;
  advance_allowed_weekdays: number[] | null;
  weekly_payroll_allowed_weekdays: number[] | null;
  updated_at?: string | null;
};

export type ProjectPaySubperiod = {
  subperiod_id: string;
  project_pay_period_id: string;
  week_index: number;
  label: string;
  start_date: string;
  end_date: string;
  status: ProjectPaySubperiodStatus;
  created_at?: string | null;
  updated_at?: string | null;
};

export type ProjectPayPeriod = {
  project_pay_period_id: string;
  period_id: string;
  period_code: string;
  project_id: string;
  project_name: string | null;
  labor_track: ProjectPayTrack;
  period_month: string; // YYYY-MM
  cycle_start_date: string;
  cycle_end_date: string;
  status: ProjectPayPeriodStatus;
  subperiods: ProjectPaySubperiod[];
  project_cycle_config: ProjectPayCycleConfig | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type ProjectPayPeriodsListResult = {
  periods: ProjectPayPeriod[];
  can_manage_scoped_payroll: boolean;
};

export type ProjectBccProfile = {
  profile_id: string;
  project_id: string;
  project_name?: string | null;
  labor_track: "TEMPORARY" | "PERMANENT" | "ALL";
  profile_name: string;
  archetype: BccProfileArchetype;
  config_json: Record<string, unknown>;
  is_default: boolean;
  active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
};

export type RecruiterAliasSuggestion = {
  recruiter_id: string;
  display_name: string;
  recruiter_display_name: string;
  personnel_code: string | null;
  provider_type: "hrp" | "vendor" | string;
  vendor_id: string | null;
  vendor_display_name: string | null;
  app_user_id: string | null;
  project_entry_count: number;
  match_score: number;
  active: boolean;
};

export type RecruiterAliasResolutionItem = {
  raw_alias: string;
  normalized_alias: string;
  status: "MAPPED" | "SYSTEM_POOL_DEFAULT" | "UNMAPPED";
  alias_id: string | null;
  target_recruiter_id: string | null;
  target_vendor_id: string | null;
  app_user_id: string | null;
  pool_code: "SYSTEM_POOL" | null;
  alias_source: string | null;
  display_name: string | null;
  provider_type: string | null;
  personnel_code: string | null;
  vendor_display_name: string | null;
  suggestions: RecruiterAliasSuggestion[];
};

export type RecruiterDirectoryOption = {
  recruiter_id: string;
  display_name: string;
  recruiter_display_name?: string | null;
  personnel_code: string | null;
  provider_type: "hrp" | "vendor" | string;
  vendor_id: string | null;
  vendor_display_name: string | null;
  app_user_id: string | null;
  active: boolean;
};

export type RecruiterAliasResolveResult = {
  results: RecruiterAliasResolutionItem[];
  mapped_count: number;
  unmapped_count: number;
  recruiter_options: RecruiterDirectoryOption[];
};

export type WorkdayDailyBreakdownEntry = {
  regular_day: number;
  regular_night: number;
  ot_150: number;
  ot_200: number;
  sunday: number;
  holiday: number;
  leave_code: string | null;
};

export const WORKDAY_POLICY_OPERATORS = [">", ">=", "<", "<="] as const;
export type WorkdayPolicyOperator = (typeof WORKDAY_POLICY_OPERATORS)[number];

export type WorkdayPolicyMetricKey =
  | "total_workdays"
  | "hc_workdays"
  | "cn_workdays"
  | "holiday_workdays"
  | "prev_month_workdays"
  | "total_hours";

export type WorkdayReconPolicyRule = {
  rule_code: string;
  label: string;
  metric: WorkdayPolicyMetricKey;
  operator: WorkdayPolicyOperator;
  threshold: number;
  required?: boolean;
};

export type WorkdayReconPolicy = {
  policy_id: string;
  project_id: string;
  labor_type: string;
  version: number;
  effective_from: string;
  effective_to: string | null;
  cutoff_start_day: number; // default 1 (1..28)
  carryover_prev_month_days: number; // e.g. 6 for 25..30 prev month into current month
  daily_standard_rate_vnd?: number | null;
  rules: readonly WorkdayReconPolicyRule[];
};

export type WorkdayReconPeriod = {
  period_id: string;
  period_code: string; // e.g. "2026-10"
  label: string;
  default_start_date: string;
  default_end_date: string;
  status: "OPEN" | "CLOSED";
};

export const WORKDAY_SCENARIO_CODES = [
  "FILE-01",
  "FILE-02",
  "FILE-03",
  "FILE-04",
  "FILE-05",
  "FILE-06",
  "FILE-07",
  "FILE-08",
  "ID-01",
  "ID-02",
  "ID-03",
  "ID-04",
  "ID-05",
  "ID-06",
  "ID-07",
  "ID-08",
  "ID-09",
  "ID-10",
  "ID-11",
  "ID-12",
  "JOB-01",
  "JOB-02",
  "JOB-03",
  "JOB-04",
  "JOB-05",
  "JOB-06",
  "PAY-01",
  "PAY-02",
  "PAY-03",
  "PAY-04",
  "PAY-05",
  "PAY-06",
  "RULE-01",
  "RULE-02",
  "RULE-03",
  "RULE-04",
  "RULE-05",
] as const;

export type WorkdayScenarioCode = (typeof WORKDAY_SCENARIO_CODES)[number];

export const WORKDAY_ITEM_DECISIONS = [
  "REJECT",
  "FORWARD_PARTNER",
  "COMPENSATE",
  "NEED_INFO",
] as const;

export type WorkdayItemDecision = (typeof WORKDAY_ITEM_DECISIONS)[number];

export type ParsedPayrollMetricCode =
  | "PREV_MONTH_WORKDAYS"
  | "HC_WORKDAYS"
  | "CN_WORKDAYS"
  | "HOLIDAY_WORKDAYS"
  | "TOTAL_WORKDAYS"
  | "TOTAL_HOURS";

export type ParsedPayrollMetric = {
  metric_code: ParsedPayrollMetricCode;
  numeric_value: number;
  unit: "days" | "hours";
  source_column: WorkdayTemplateColumnDef["col"];
};

export type ParsedPayrollRow = {
  row_index: number; // 1-based data row index
  excel_row_number: number; // 1-based worksheet row number
  stt_raw: string;
  company_raw: string;
  company_norm: string;
  project_id: string | null;
  /** Masked raw name: any 12-digit CCCD token is redacted before output. */
  worker_name_raw: string;
  worker_name_clean: string;
  worker_name_norm: string;
  factory_worker_code_raw: string | null;
  team_leader_raw: string | null;
  duplicate_marker: string | null;
  extracted_cccd_hash: string | null;
  has_embedded_cccd: boolean;
  join_date: string | null;
  join_date_raw: string;
  leave_date: string | null;
  leave_date_raw: string;
  is_currently_working: boolean;
  prev_month_workdays: number | null;
  hc_workdays: number | null;
  cn_workdays: number | null;
  holiday_workdays: number | null;
  total_workdays: number | null;
  total_hours: number | null;
  total_hours_formula: string | null;
  recruiter_raw: string;
  recruiter_norm: string;
  resolved_recruiter_user_id: string | null;
  recruiter_pool_code: "SYSTEM_POOL" | null;
  note_raw: string;
  parse_issues: WorkdayParseIssue[];
  metrics: ParsedPayrollMetric[];
  raw_row: Record<string, string | number | null>;
};

export type UnmappedAliasSummary = {
  normalized_alias: string;
  raw_samples: string[];
  row_count: number;
  row_indices: number[];
};

export type ParsedPayrollWorkbookSuccess = {
  ok: true;
  schema_version: typeof WORKDAY_SCHEMA_VERSION;
  sheet_name: string;
  header_row_number: number;
  total_data_rows: number;
  trailing_blank_rows_stripped: number;
  template_guide_rows_skipped: number;
  file_audit_flags: WorkdayScenarioCode[];
  rows: ParsedPayrollRow[];
  unmapped_companies: UnmappedAliasSummary[];
  unmapped_recruiters: UnmappedAliasSummary[];
  issue_counts: Record<WorkdayParseIssueCode, number>;
};

export type ParsedPayrollWorkbookFailure = {
  ok: false;
  schema_version: typeof WORKDAY_SCHEMA_VERSION;
  scenario_code: "FILE-02" | "FILE-03";
  error: string;
  details?: Record<string, unknown>;
};

export type ParsedPayrollWorkbook =
  | ParsedPayrollWorkbookSuccess
  | ParsedPayrollWorkbookFailure;

export type Tier1WorkerEpisode = {
  episode_id: string;
  project_id: string;
  episode_type?: "PRIMARY" | "TEMPORARY_LOAN" | string;
  home_project_id?: string | null;
  loan_to_project_id?: string | null;
  join_date: string | null;
  leave_date: string | null;
  recruiter_user_id?: string | null;
  recruiter_id?: string | null;
  status?: string | null;
  is_borrowed_id?: boolean;
  borrowed_holder_full_name?: string | null;
  /** SHA-256 hex digest of borrowed holder canonical CCCD (never raw CCCD). */
  borrowed_holder_cccd_hash?: string | null;
  /** Safe masked suffix such as `***8901` (never raw CCCD). */
  borrowed_holder_cccd_masked?: string | null;
};

export type Tier1WorkerCandidate = {
  worker_id: string;
  worker_code: string;
  full_name: string;
  /** SHA-256 hex digest of canonical CCCD (never raw CCCD). */
  national_id_hash?: string | null;
  /** Safe masked suffix such as `***8901` (never raw CCCD). */
  masked_cccd?: string | null;
  episodes: readonly Tier1WorkerEpisode[];
  attendance_dates?: readonly string[];
  checkin_dates_by_project?: Readonly<Record<string, readonly string[]>>;
};

export type Tier1MatchSignal =
  | "CCCD_HASH_MATCH"
  | "CCCD_NAME_MISMATCH"
  | "BORROWED_ID_MATCH"
  | "NAME_EXACT"
  | "NAME_TOKEN_EXACT"
  | "NAME_FUZZY"
  | "PROJECT_EPISODE_MATCH"
  | "TEMPORARY_LOAN_MATCH"
  | "RECRUITER_MATCH"
  | "RECRUITER_MISMATCH"
  | "JOIN_DATE_MATCH"
  | "LEAVE_DATE_MATCH"
  | "ATTENDANCE_MATCH";

export type Tier1MatchCandidateSummary = {
  worker_id: string;
  worker_code: string;
  score: number;
  signals: Tier1MatchSignal[];
  masked_summary: string;
  is_borrowed_id?: boolean;
  borrowed_holder_full_name?: string | null;
  borrowed_holder_cccd_masked?: string | null;
};

export type Tier1RowMatchResult = {
  row_index: number;
  resolved_worker_id: string | null;
  match_tier: WorkdayMatchTier;
  match_score: number;
  candidates: Tier1MatchCandidateSummary[];
  has_cccd_name_mismatch: boolean;
  matched_via_temporary_loan: boolean;
  matched_via_borrowed_id?: boolean;
};

// ---------------------------------------------------------------------------
// Phase 3 Repository & API Contracts (pure TS, no server-only / node:* imports)
// ---------------------------------------------------------------------------

export const WORKDAY_LABOR_TYPES = ["TEMPORARY", "PERMANENT", "ALL"] as const;
export type WorkdayLaborType = (typeof WORKDAY_LABOR_TYPES)[number];

export const WORKDAY_BATCH_STATUSES = [
  "RECEIVED",
  "VALIDATED",
  "NEEDS_REVIEW",
  "PUBLISHED",
  "REJECTED",
] as const;
export type WorkdayBatchStatus = (typeof WORKDAY_BATCH_STATUSES)[number];

export const WORKDAY_ERROR_CODES = [
  "UNAUTHENTICATED",
  "ACTOR_NOT_AVAILABLE",
  "CSRF_REJECTED",
  "CONTENT_TYPE_INVALID",
  "BODY_INVALID",
  "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  "WORKDAY_FORBIDDEN",
  "WORKDAY_DISBURSE_FORBIDDEN",
  "WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN",
  "WORKDAY_INVALID_INPUT",
  "WORKDAY_INVALID_POLICY",
  "WORKDAY_INVALID_QUERY",
  "WORKDAY_PERIOD_CLOSED",
  "WORKDAY_PERIOD_NOT_FOUND",
  "WORKDAY_PROJECT_NOT_FOUND",
  "PROJECT_PAY_PERIOD_NOT_FOUND",
  "SUBPERIOD_OUT_OF_PARENT_BOUNDS",
  "SUBPERIOD_DATE_OVERLAP",
  "WORKDAY_SUBPERIOD_CLOSED_LOCKED",
  "WORKDAY_BCC_PROFILE_NOT_FOUND",
  "WORKDAY_RECRUITER_NOT_FOUND",
  "WORKDAY_VENDOR_NOT_FOUND",
  "PROJECT_PAY_CYCLE_CONFIG_INVALID",
  "VERSION_CONFLICT",
  "WORKDAY_ALIAS_NOT_FOUND",
  "WORKDAY_BATCH_NOT_FOUND",
  "WORKDAY_BATCH_NOT_PUBLISHED",
  "WORKDAY_BATCH_STALE",
  "WORKDAY_BATCH_REJECTED",
  "WORKDAY_BATCH_ALREADY_PUBLISHED",
  "WORKDAY_BATCH_ALREADY_FINALIZED",
  "WORKDAY_CHECK_WINDOW_ACTIVE",
  "WORKDAY_PAYSLIP_BATCH_NOT_FOUND",
  "WORKDAY_PAYSLIP_NOT_PUBLISHED",
  "WORKDAY_PAYSLIP_ALREADY_PAID",
  "WORKDAY_PAYSLIP_STALE",
  "WORKDAY_EVIDENCE_NOT_FOUND",
  "WORKDAY_EVIDENCE_INVALID",
  "WORKDAY_EVIDENCE_VISIBILITY_FORBIDDEN",
  "WORKDAY_INDIVIDUAL_PROOF_SINGLE_ROW_ONLY",
  "WEEKLY_NOMINATION_PM_ONLY",
  "WEEKLY_NOMINATION_NOT_FOUND",
  "WEEKLY_NOMINATION_ACCURACY_CONFIRM_REQUIRED",
  "WEEKLY_NOMINATION_PM_GUARANTEE_REQUIRED",
  "WEEKLY_NOMINATION_VENDOR_BLOCKED",
  "WEEKLY_NOMINATION_MONTHLY_WORKER_BLOCKED",
  "WEEKLY_NOMINATION_DUPLICATE_SUBPERIOD",
  "WEEKLY_NOMINATION_OVERLAPPING_SUBPERIOD",
  "WEEKLY_PAYROLL_DISABLED",
  "WEEKLY_SUBPERIOD_CLOSED",
  "PAYROLL_MODE_SWITCH_FORBIDDEN",
  "PAYROLL_MODE_ALREADY_TARGET",
  "PAYROLL_MODE_SWITCH_BLOCKED_OPEN_ADVANCE",
  "PAYROLL_MODE_SWITCH_BLOCKED_OPEN_WEEKLY_NOMINATION",
  "WORKDAY_ROW_NOT_FOUND",
  "WORKDAY_ROW_DISPUTED",
  "WORKDAY_CHECK_FINALIZED",
  "WORKDAY_WORKER_NOT_FOUND",
  "WORKDAY_WORKER_ENTRY_NOT_FOUND",
  "WORKDAY_DEDUCTION_ITEM_NOT_FOUND",
  "SALARY_ADVANCE_NOT_FOUND",
  "SALARY_ADVANCE_NOT_APPROVED",
  "WORKDAY_PAYSLIP_ROW_NOT_FOUND",
  "WORKDAY_ROW_NOT_NEGATIVE",
  "WORKDAY_ROW_UNMATCHED_WORKER",
  "WORKDAY_POLICY_IMMUTABLE",
  "WORKDAY_FILE_INVALID",
  "WORKDAY_STORAGE_UNAVAILABLE",
  "WORKDAY_UNAVAILABLE",
] as const;

export type WorkdayErrorCode = (typeof WORKDAY_ERROR_CODES)[number];

const WORKDAY_ERROR_MESSAGES: Record<WorkdayErrorCode, string> = {
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  ACTOR_NOT_AVAILABLE: "Không xác định được tài khoản nội bộ hợp lệ.",
  CSRF_REJECTED: "Yêu cầu không hợp lệ (kiểm tra nguồn gốc truy cập thất bại).",
  CONTENT_TYPE_INVALID: "Định dạng dữ liệu gửi lên không đúng chuẩn.",
  BODY_INVALID: "Dữ liệu gửi lên không hợp lệ hoặc vượt quá kích thước cho phép.",
  CLIENT_AUTHORITY_FIELD_FORBIDDEN: "Yêu cầu chứa trường phân quyền không được phép.",
  WORKDAY_FORBIDDEN: "Bạn không có quyền thực hiện thao tác này trên Kho bảng công.",
  WORKDAY_DISBURSE_FORBIDDEN:
    "Chỉ Kế toán chi tiền được phân công mới có quyền xác nhận chi lương và tải chứng từ UNC.",
  WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN:
    "Tệp bảng công chứa dòng thuộc dự án khác ngoài dự án đang chọn.",
  WORKDAY_INVALID_INPUT: "Thông tin đầu vào không hợp lệ. Vui lòng kiểm tra lại.",
  WORKDAY_INVALID_POLICY: "Cấu hình chính sách công không hợp lệ (kiểm tra ngày chốt, toán tử, ngưỡng).",
  WORKDAY_INVALID_QUERY: "Tham số truy vấn không hợp lệ.",
  WORKDAY_PERIOD_CLOSED: "Kỳ đối soát công đã đóng; không thể tải mới hoặc phát hành.",
  WORKDAY_PERIOD_NOT_FOUND: "Không tìm thấy kỳ đối soát công.",
  WORKDAY_PROJECT_NOT_FOUND: "Không tìm thấy dự án được chọn.",
  PROJECT_PAY_PERIOD_NOT_FOUND: "Không tìm thấy chu kỳ công–lương của dự án.",
  SUBPERIOD_OUT_OF_PARENT_BOUNDS:
    "Ngày bắt đầu/kết thúc tuần con phải nằm gọn hoàn toàn bên trong chu kỳ tháng của dự án.",
  SUBPERIOD_DATE_OVERLAP:
    "Khoảng ngày giữa các tuần con trong cùng kỳ không được chồng lấn nhau.",
  WORKDAY_SUBPERIOD_CLOSED_LOCKED:
    "Tuần con đã đóng không thể chỉnh sửa khoảng ngày.",
  WORKDAY_BCC_PROFILE_NOT_FOUND: "Không tìm thấy mẫu ánh xạ BCC nhà máy đã lưu.",
  WORKDAY_RECRUITER_NOT_FOUND: "Không tìm thấy hồ sơ người tuyển được chọn.",
  WORKDAY_VENDOR_NOT_FOUND: "Không tìm thấy nhà cung cấp (Vendor) được chọn.",
  PROJECT_PAY_CYCLE_CONFIG_INVALID:
    "Cấu hình chu kỳ công–lương dự án không hợp lệ (kiểm tra ngày chốt 1..28, hạn phí 30..365, ngày trong tuần 1..7).",
  VERSION_CONFLICT:
    "Cấu hình dự án vừa được người khác cập nhật. Vui lòng tải lại trước khi lưu.",
  WORKDAY_ALIAS_NOT_FOUND: "Không tìm thấy bản ghi ánh xạ.",
  WORKDAY_BATCH_NOT_FOUND: "Không tìm thấy lô bảng công.",
  WORKDAY_BATCH_NOT_PUBLISHED: "Chỉ có thể chốt công cho lô bảng công đã phát hành.",
  WORKDAY_BATCH_STALE: "Lô bảng công đã cũ (stale), vui lòng thao tác trên phiên bản mới nhất.",
  WORKDAY_BATCH_REJECTED: "Lô bảng công đã bị từ chối.",
  WORKDAY_BATCH_ALREADY_PUBLISHED: "Lô bảng công đã được phát hành trước đó.",
  WORKDAY_BATCH_ALREADY_FINALIZED: "Lô bảng công này đã được chốt công sang làm lương trước đó.",
  WORKDAY_CHECK_WINDOW_ACTIVE:
    "Cửa sổ check công của người lao động vẫn đang mở và còn dòng chưa xác nhận.",
  WORKDAY_PAYSLIP_BATCH_NOT_FOUND: "Không tìm thấy đợt bảng lương dự án.",
  WORKDAY_PAYSLIP_NOT_PUBLISHED: "Chỉ có thể xác nhận thanh toán cho bảng lương đã phát hành.",
  WORKDAY_PAYSLIP_ALREADY_PAID: "Bảng lương dự án kỳ này đã được xác nhận thanh toán.",
  WORKDAY_PAYSLIP_STALE: "Đợt bảng lương này đã cũ (stale), vui lòng thao tác trên phiên bản mới nhất.",
  WORKDAY_EVIDENCE_NOT_FOUND: "Chưa có chứng từ chi lương / phát lương cho đợt này.",
  WORKDAY_EVIDENCE_INVALID:
    "Tệp chứng từ không hợp lệ (chỉ chấp nhận ảnh JPEG/PNG/WebP hoặc PDF, tối đa 10MB).",
  WORKDAY_EVIDENCE_VISIBILITY_FORBIDDEN:
    "Chứng từ tổng hoặc Giấy ký nhận chung bắt buộc là nội bộ (INTERNAL_ONLY), không được hiển thị công khai cho NLĐ.",
  WORKDAY_INDIVIDUAL_PROOF_SINGLE_ROW_ONLY:
    "Ảnh chứng từ lẻ (PM_INDIVIDUAL_PROOF) chỉ được gắn cho đúng 1 người lao động để bảo mật thông tin.",
  WEEKLY_NOMINATION_PM_ONLY:
    "Chỉ Quản lý dự án được phân công mới có quyền lập và gửi danh sách đề xuất Lương tuần.",
  WEEKLY_NOMINATION_NOT_FOUND: "Không tìm thấy danh sách đề xuất Lương tuần.",
  WEEKLY_NOMINATION_ACCURACY_CONFIRM_REQUIRED:
    "Quản lý dự án bắt buộc xác nhận cam kết tính chính xác của bảng công trước khi gửi Kế toán.",
  WEEKLY_NOMINATION_PM_GUARANTEE_REQUIRED:
    "NLĐ có cảnh báo gối công bắt buộc phải được Quản lý dự án tích bảo lãnh và ghi chú trước khi gửi.",
  WEEKLY_NOMINATION_VENDOR_BLOCKED:
    "Người lao động do Vendor tuyển dụng không thuộc diện chi Lương tuần trực tiếp trên hệ thống.",
  WEEKLY_NOMINATION_MONTHLY_WORKER_BLOCKED:
    "NLĐ đang thuộc chế độ Lương tháng / Ứng lương. Nếu muốn chuyển sang Lương tuần, vui lòng báo Kế toán dự án chuyển chế độ.",
  WEEKLY_NOMINATION_DUPLICATE_SUBPERIOD:
    "NLĐ đã nằm trong danh sách đề xuất hoặc bảng lương tuần của kỳ tuần này (chống chi trùng kỳ).",
  WEEKLY_NOMINATION_OVERLAPPING_SUBPERIOD:
    "NLĐ đã có đợt Lương tuần có khoảng ngày chồng lấn với kỳ tuần đang chọn.",
  WEEKLY_PAYROLL_DISABLED:
    "Dự án này hiện đang tắt chế độ Lương tuần trong cấu hình chu kỳ.",
  WEEKLY_SUBPERIOD_CLOSED:
    "Kỳ tuần đã đóng, không thể gửi đề xuất hoặc lập bảng lương tuần mới.",
  PAYROLL_MODE_SWITCH_FORBIDDEN:
    "Chỉ Kế toán dự án trong phạm vi, Tài chính hoặc Ban Giám đốc mới có quyền chuyển chế độ lương (Tuần ↔ Tháng).",
  PAYROLL_MODE_ALREADY_TARGET:
    "Người lao động hiện đã ở đúng chế độ lương mục tiêu.",
  PAYROLL_MODE_SWITCH_BLOCKED_OPEN_ADVANCE:
    "Không thể chuyển chế độ vì NLĐ đang có đơn ứng lương chưa xử lý dứt điểm (OPEN / NEEDS_INFO).",
  PAYROLL_MODE_SWITCH_BLOCKED_OPEN_WEEKLY_NOMINATION:
    "Không thể chuyển chế độ vì NLĐ đang nằm trong danh sách đề xuất hoặc bảng lương tuần chưa hoàn tất.",
  WORKDAY_ROW_NOT_FOUND: "Không tìm thấy dòng bảng công.",
  WORKDAY_ROW_DISPUTED: "Dòng công này đang có khiếu nại, không thể xác nhận đúng.",
  WORKDAY_CHECK_FINALIZED: "Bảng công kỳ này đã được kế toán chốt sang làm lương.",
  WORKDAY_WORKER_NOT_FOUND: "Không tìm thấy hồ sơ công nhân được chọn.",
  WORKDAY_WORKER_ENTRY_NOT_FOUND: "Không tìm thấy hồ sơ vào làm của NLĐ trong dự án.",
  WORKDAY_DEDUCTION_ITEM_NOT_FOUND: "Không tìm thấy khoản khấu trừ đồ/thẻ/phạt yêu cầu.",
  SALARY_ADVANCE_NOT_FOUND: "Không tìm thấy phiếu ứng lương yêu cầu.",
  SALARY_ADVANCE_NOT_APPROVED: "Chỉ có thể điều chỉnh kỳ khấu trừ cho phiếu ứng lương đã duyệt.",
  WORKDAY_PAYSLIP_ROW_NOT_FOUND: "Không tìm thấy dòng phiếu lương yêu cầu.",
  WORKDAY_ROW_NOT_NEGATIVE: "Dòng phiếu lương này không có số dư âm để phân loại xử lý.",
  WORKDAY_ROW_UNMATCHED_WORKER: "Dòng phiếu lương chưa khớp hồ sơ NLĐ trên hệ thống.",
  WORKDAY_POLICY_IMMUTABLE: "Phiên bản chính sách đã phát hành là bất biến; hãy tạo phiên bản mới.",
  WORKDAY_FILE_INVALID: "Tệp bảng công Excel không hợp lệ hoặc sai cấu trúc 13 cột A:M.",
  WORKDAY_STORAGE_UNAVAILABLE: "Kho lưu trữ tệp bảng công tạm thời không khả dụng.",
  WORKDAY_UNAVAILABLE: "Hệ thống Kho bảng công đang tạm thời gián đoạn.",
};

export function workdayErrorMessage(code: WorkdayErrorCode): string {
  return WORKDAY_ERROR_MESSAGES[code] ?? WORKDAY_ERROR_MESSAGES.WORKDAY_UNAVAILABLE;
}

export function workdayHttpStatusForError(code: WorkdayErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "CSRF_REJECTED":
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "WORKDAY_FORBIDDEN":
    case "WORKDAY_DISBURSE_FORBIDDEN":
    case "WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN":
    case "WEEKLY_NOMINATION_PM_ONLY":
    case "PAYROLL_MODE_SWITCH_FORBIDDEN":
    case "WORKDAY_EVIDENCE_VISIBILITY_FORBIDDEN":
      return 403;
    case "WORKDAY_PAYSLIP_BATCH_NOT_FOUND":
    case "WORKDAY_EVIDENCE_NOT_FOUND":
    case "PROJECT_PAY_PERIOD_NOT_FOUND":
    case "WORKDAY_BCC_PROFILE_NOT_FOUND":
    case "WEEKLY_NOMINATION_NOT_FOUND":
    case "WORKDAY_DEDUCTION_ITEM_NOT_FOUND":
    case "SALARY_ADVANCE_NOT_FOUND":
    case "WORKDAY_PAYSLIP_ROW_NOT_FOUND":
    case "WORKDAY_WORKER_ENTRY_NOT_FOUND":
      return 404;
    case "SALARY_ADVANCE_NOT_APPROVED":
      return 409;
    case "WORKDAY_POLICY_IMMUTABLE":
    case "WORKDAY_BATCH_ALREADY_PUBLISHED":
    case "WORKDAY_BATCH_STALE":
    case "WORKDAY_BATCH_ALREADY_FINALIZED":
    case "WORKDAY_CHECK_WINDOW_ACTIVE":
    case "WORKDAY_PAYSLIP_ALREADY_PAID":
    case "WORKDAY_PAYSLIP_STALE":
    case "WORKDAY_ROW_DISPUTED":
    case "WORKDAY_CHECK_FINALIZED":
    case "WORKDAY_SUBPERIOD_CLOSED_LOCKED":
    case "WEEKLY_NOMINATION_DUPLICATE_SUBPERIOD":
    case "WEEKLY_NOMINATION_OVERLAPPING_SUBPERIOD":
    case "WEEKLY_NOMINATION_MONTHLY_WORKER_BLOCKED":
    case "WEEKLY_NOMINATION_VENDOR_BLOCKED":
    case "WEEKLY_PAYROLL_DISABLED":
    case "WEEKLY_SUBPERIOD_CLOSED":
    case "PAYROLL_MODE_ALREADY_TARGET":
    case "PAYROLL_MODE_SWITCH_BLOCKED_OPEN_ADVANCE":
    case "PAYROLL_MODE_SWITCH_BLOCKED_OPEN_WEEKLY_NOMINATION":
    case "VERSION_CONFLICT":
      return 409;
    case "CONTENT_TYPE_INVALID":
      return 415;
    case "WORKDAY_STORAGE_UNAVAILABLE":
    case "WORKDAY_UNAVAILABLE":
      return 503;
    default:
      return 400;
  }
}

export const WORKDAY_CONFIRMATION_STATES = [
  "CONFIRMED_BY_WORKER",
  "DISPUTED",
  "AUTO_CONFIRMED",
] as const;
export type WorkdayConfirmationState = (typeof WORKDAY_CONFIRMATION_STATES)[number];

export const WORKDAY_CYCLE_STATUSES = [
  "NOT_STARTED",
  "WORKDAY_CHECKING",
  "WORKDAY_FINALIZED",
  "PAYSLIP_PUBLISHED",
  "PAID",
] as const;
export type WorkdayCycleStatus = (typeof WORKDAY_CYCLE_STATUSES)[number];

export const WORKDAY_MILESTONE_STATUSES = [
  "DONE_ON_TIME",
  "DONE_LATE",
  "DONE",
  "OVERDUE",
  "DUE_SOON",
  "UPCOMING",
  "UNCONFIGURED",
] as const;
export type WorkdayMilestoneStatus = (typeof WORKDAY_MILESTONE_STATUSES)[number];

export type WorkdayConfirmationStats = {
  total_verified_rows: number;
  confirmed_by_worker_count: number;
  auto_confirmed_count: number;
  disputed_count: number;
  pending_count: number;
};

export type WorkdayProjectCycleSchedule = {
  workday_cutoff_day: number | null;
  workday_check_window_days: number | null;
  payroll_publish_day: number | null;
  payroll_publish_month_offset: 0 | 1;
  payroll_payout_day: number | null;
  payroll_payout_month_offset: 0 | 1;
};

export type WorkdayProjectCycleSummary = {
  cycle_id: string;
  period_id: string;
  project_id: string;
  cycle_status: WorkdayCycleStatus;
  cutoff_due_date: string | null;
  check_deadline_at: string | null;
  payslip_due_date: string | null;
  payout_due_date: string | null;
  workday_published_at: string | null;
  workday_finalized_at?: string | null;
  latest_workday_batch_id: string | null;
};

export type WorkdayProjectCycleMatrixItem = {
  cycle_id: string | null;
  period_id: string;
  project_id: string;
  project_name: string;
  lifecycle_status: string;
  schedule: WorkdayProjectCycleSchedule;
  cutoff_due_date: string | null;
  check_deadline_at: string | null;
  payslip_due_date: string | null;
  payout_due_date: string | null;
  assigned_accountant_user_id: string | null;
  assigned_accountant_name: string | null;
  cycle_status: WorkdayCycleStatus;
  workday_published_at: string | null;
  workday_finalized_at: string | null;
  payslip_published_at: string | null;
  payroll_paid_at: string | null;
  latest_workday_batch_id: string | null;
  latest_workday_batch_revision: number | null;
  latest_workday_batch_status: WorkdayBatchStatus | null;
  latest_payslip_batch_id: string | null;
  latest_payslip_batch_revision?: number | null;
  latest_payslip_batch_status?: WorkdayPayslipBatchStatus | null;
  confirmation_stats: WorkdayConfirmationStats;
  milestone_statuses: {
    cutoff: WorkdayMilestoneStatus;
    check: WorkdayMilestoneStatus;
    payslip: WorkdayMilestoneStatus;
    payout: WorkdayMilestoneStatus;
  };
  can_manage_project: boolean;
  can_finalize_workday: boolean;
  can_mark_payslip_paid?: boolean;
};

export const WORKDAY_PAYSLIP_BATCH_STATUSES = [
  "DRAFT",
  "VALIDATED",
  "PUBLISHED",
  "PAID",
  "REJECTED",
] as const;
export type WorkdayPayslipBatchStatus = (typeof WORKDAY_PAYSLIP_BATCH_STATUSES)[number];
export type WorkdayPayslipPaymentStatus = "UNPAID" | "PAID";
export type WorkdayPayslipConfirmationState = "CONFIRMED_BY_WORKER" | "DISPUTED";

export type WorkdayPayslipFrameRow = {
  row_index: number;
  source_workday_row_id: string | null;
  worker_id: string;
  worker_code: string;
  employee_code: string | null;
  full_name: string;
  total_workdays: number | null;
  hc_workdays: number | null;
  cn_workdays: number | null;
  holiday_workdays: number | null;
  prev_month_workdays: number | null;
  total_hours: number | null;
  confirmation_state: WorkdayConfirmationState | null;
  system_advance_deduction_vnd: number | string;
  system_advance_disbursed_vnd: number | string;
  system_advance_approved_unpaid_vnd: number | string;
  approved_advance_count: number;
};

export type WorkdayPayslipFrameResult = {
  period: WorkdayReconPeriod;
  project: {
    project_id: string;
    display_name: string;
  };
  source_workday_batch_id: string | null;
  workday_finalized_at: string | null;
  rows: WorkdayPayslipFrameRow[];
};

export type WorkdayPayslipBatchSummary = {
  total_rows: number;
  matched_worker_count: number;
  unmatched_worker_count: number;
  advance_mismatch_count: number;
  unpaid_advance_warning_count: number;
  total_gross_vnd: string;
  total_system_advance_vnd: string;
  total_imported_advance_vnd: string;
  total_other_deduction_vnd: string;
  total_net_pay_vnd: string;
};

export type WorkdayPayslipBatch = {
  payslip_batch_id: string;
  period_id: string;
  project_id: string;
  project_name: string | null;
  revision: number;
  batch_kind?: PayslipBatchKind;
  project_pay_period_id?: string | null;
  subperiod_id?: string | null;
  subperiod_label?: string | null;
  subperiod_start_date?: string | null;
  subperiod_end_date?: string | null;
  nomination_id?: string | null;
  nomination_code?: string | null;
  submitted_by_name?: string | null;
  payout_scope?: PayslipPayoutScope;
  source_workday_batch_id: string | null;
  status: WorkdayPayslipBatchStatus;
  is_stale: boolean;
  file_name: string;
  file_sha256: string;
  file_size_bytes: number;
  summary_json: WorkdayPayslipBatchSummary;
  uploaded_by_app_user_id: string | null;
  uploaded_by_name: string | null;
  published_by_app_user_id: string | null;
  published_by_name: string | null;
  published_at: string | null;
  paid_by_app_user_id: string | null;
  paid_by_name: string | null;
  paid_at: string | null;
  has_payment_evidence: boolean;
  payment_evidence_file_name: string | null;
  payment_evidence_mime_type: string | null;
  payment_evidence_byte_size: number | null;
  payment_note: string | null;
  rejected_by_app_user_id: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  can_publish: boolean;
  can_reject: boolean;
  can_mark_paid: boolean;
  can_add_disbursement_bill?: boolean;
  proof_progress?: BatchProofProgress | null;
  created_at: string | null;
  updated_at: string | null;
};

export type WorkdayPayslipRowRecord = {
  payslip_row_id: string;
  payslip_batch_id: string;
  period_id: string;
  project_id: string;
  row_index: number;
  source_workday_row_id: string | null;
  worker_entry_id?: string | null;
  resolved_worker_id: string | null;
  resolved_worker_code: string | null;
  resolved_worker_name: string | null;
  worker_code_raw: string | null;
  employee_code_raw: string | null;
  worker_name_raw: string;
  total_workdays: number | string;
  total_work_hours?: number | string | null;
  recruiter_name_snapshot?: string | null;
  hire_date_snapshot?: string | null;
  payout_channel?: PayslipPayoutChannel;
  holdback_warning_codes?: string[];
  pm_guaranteed?: boolean;
  pm_guarantee_note?: string | null;
  mode_transition_note?: string | null;
  pm_proof_status?: PmProofStatus;
  pm_proof_reviewed_at?: string | null;
  pm_proof_reviewed_by?: string | null;
  pm_proof_review_note?: string | null;
  base_salary_vnd: string;
  overtime_salary_vnd: string;
  allowance_bonus_vnd: string;
  gross_income_vnd: string;
  system_advance_deduction_vnd: string;
  system_advance_disbursed_vnd: string;
  system_advance_approved_unpaid_vnd: string;
  imported_advance_deduction_vnd: string;
  advance_reconcile_diff_vnd: string;
  other_deduction_vnd: string;
  net_pay_vnd: string;
  carryover_prev_hours?: number | string;
  carryover_prev_pay_vnd?: string;
  weekly_paid_w1_vnd?: string;
  weekly_paid_w2_vnd?: string;
  weekly_paid_w3_vnd?: string;
  weekly_paid_w4_vnd?: string;
  weekly_paid_w5_vnd?: string;
  system_weekly_paid_total_vnd?: string;
  uniform_gear_deduction_vnd?: string;
  late_penalty_deduction_vnd?: string;
  prev_negative_carryover_vnd?: string;
  weekly_vs_bcc_diff_hours?: number | string | null;
  overpaid_weekly_warning?: boolean;
  net_disposition?: PayrollNetDisposition;
  provider_type_snapshot?: "hrp" | "vendor";
  vendor_id_snapshot?: string | null;
  vendor_name_snapshot?: string | null;
  negative_carryover_id?: string | null;
  negative_carryover_disposition?: NegativeCarryoverDisposition | null;
  negative_carryover_note?: string | null;
  payment_status: WorkdayPayslipPaymentStatus;
  note_raw: string | null;
  is_stale: boolean;
  confirmation_state: WorkdayPayslipConfirmationState | null;
  worker_confirmed_at: string | null;
  dispute_request_id: string | null;
};

// ---------------------------------------------------------------------------
// Wave 2: Weekly Payroll Nominations, Mode Switch & Two-Tier Evidence Contracts
// ---------------------------------------------------------------------------

export const WORKER_PAYROLL_MODES = [
  "AUTO",
  "MONTHLY_ADVANCE",
  "WEEKLY_PAYROLL",
] as const;
export type WorkerPayrollMode = (typeof WORKER_PAYROLL_MODES)[number];

export const PAYSLIP_BATCH_KINDS = ["MONTHLY", "WEEKLY"] as const;
export type PayslipBatchKind = (typeof PAYSLIP_BATCH_KINDS)[number];

export const PAYSLIP_PAYOUT_SCOPES = [
  "PM_HANDOVER",
  "COMPANY_DIRECT_TRANSFER",
  "MIXED",
] as const;
export type PayslipPayoutScope = (typeof PAYSLIP_PAYOUT_SCOPES)[number];

export const PAYSLIP_PAYOUT_CHANNELS = [
  "PM_HANDOVER",
  "COMPANY_DIRECT_TRANSFER",
] as const;
export type PayslipPayoutChannel = (typeof PAYSLIP_PAYOUT_CHANNELS)[number];

export const PM_PROOF_STATUSES = [
  "NOT_REQUIRED",
  "PENDING_PROOF",
  "PENDING_REVIEW",
  "REVIEWED",
  "NEEDS_REUPLOAD",
] as const;
export type PmProofStatus = (typeof PM_PROOF_STATUSES)[number];

export const PAYMENT_EVIDENCE_ROLES = [
  "DISBURSEMENT_BILL",
  "PM_GROUP_SHEET",
  "PM_INDIVIDUAL_PROOF",
] as const;
export type PaymentEvidenceRole = (typeof PAYMENT_EVIDENCE_ROLES)[number];

export const PAYMENT_EVIDENCE_VISIBILITIES = [
  "INTERNAL_ONLY",
  "WORKER_VISIBLE",
] as const;
export type PaymentEvidenceVisibility = (typeof PAYMENT_EVIDENCE_VISIBILITIES)[number];

export const WEEKLY_NOMINATION_STATUSES = [
  "SUBMITTED_TO_ACCOUNTANT",
  "RETURNED_TO_PM",
  "CONVERTED_TO_PAYSLIP",
  "CANCELLED",
] as const;
export type WeeklyNominationStatus = (typeof WEEKLY_NOMINATION_STATUSES)[number];

export type WeeklyCandidateEligibilityGroup =
  | "ELIGIBLE"
  | "WARNING_HOLDBACK"
  | "BLOCKED";

export type WeeklyCandidateItem = {
  worker_entry_id: string;
  worker_id: string | null;
  worker_code: string | null;
  employee_code: string | null;
  display_name: string;
  first_work_date: string | null;
  recruiter_display_name: string | null;
  provider_type: string | null;
  employment_status: string | null;
  payroll_mode: WorkerPayrollMode;
  payroll_mode_effective_from: string | null;
  eligibility_group: WeeklyCandidateEligibilityGroup;
  block_reason_codes: string[];
  block_reason_messages: string[];
  holdback_warning_codes: string[];
  holdback_warning_messages: string[];
  bcc_subperiod_hours: number | null;
  bcc_subperiod_workdays: number | null;
  bcc_post_subperiod_workdays: number | null;
  unpaid_advance_vnd: string | number;
};

export type WeeklyCandidatesListResult = {
  project: {
    project_id: string;
    display_name: string;
    weekly_payroll_enabled: boolean;
    weekly_holdback_workdays: number;
    weekly_payroll_allowed_weekdays: number[] | null;
  };
  pay_period: {
    project_pay_period_id: string;
    period_id: string;
    labor_track: ProjectPayTrack;
    period_month: string;
    cycle_start_date: string;
    cycle_end_date: string;
    status: ProjectPayPeriodStatus;
  };
  subperiod: {
    subperiod_id: string;
    week_index: number;
    label: string;
    start_date: string;
    end_date: string;
    status: ProjectPaySubperiodStatus;
  };
  can_submit_nomination: boolean;
  weekday_warning: boolean;
  weekday_warning_message: string | null;
  counts: {
    eligible_count: number;
    warning_holdback_count: number;
    blocked_count: number;
    total_count: number;
  };
  candidates: WeeklyCandidateItem[];
};

export type WeeklyNominationTimesheetAttachment = {
  r2_object_key?: string;
  file_name: string;
  mime_type: string;
  byte_size: number;
  sha256?: string | null;
};

export type WeeklyNominationRowRecord = {
  nomination_row_id: string;
  nomination_id: string;
  subperiod_id: string;
  project_id: string;
  worker_entry_id: string;
  worker_id: string | null;
  worker_code?: string | null;
  employee_code?: string | null;
  display_name?: string | null;
  recruiter_display_name?: string | null;
  first_work_date?: string | null;
  submitted_work_hours: number | string;
  submitted_workdays: number | string;
  holdback_warning_codes: string[];
  pm_guaranteed: boolean;
  pm_guarantee_note: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type WeeklyNominationRecord = {
  nomination_id: string;
  nomination_code: string;
  subperiod_id: string;
  subperiod_label: string;
  subperiod_start_date?: string | null;
  subperiod_end_date?: string | null;
  week_index?: number | null;
  project_pay_period_id: string;
  period_id?: string | null;
  period_month?: string | null;
  project_id: string;
  project_name: string | null;
  status: WeeklyNominationStatus;
  pm_accuracy_confirmed: boolean;
  timesheet_attachments_json: WeeklyNominationTimesheetAttachment[];
  pm_note: string | null;
  submitted_by_app_user_id: string | null;
  submitted_by_name: string | null;
  submitted_at: string | null;
  reviewed_by_app_user_id?: string | null;
  reviewed_by_name?: string | null;
  reviewed_at?: string | null;
  return_reason?: string | null;
  payslip_batch_id?: string | null;
  can_review?: boolean;
  row_count: number;
  guaranteed_row_count?: number;
  total_work_hours?: number | string;
  total_workdays?: number | string;
  rows?: WeeklyNominationRowRecord[];
  created_at?: string | null;
  updated_at?: string | null;
};

export type WeeklyNominationsListResult = {
  nominations: WeeklyNominationRecord[];
};

export type WeeklyNominationSubmitResult = {
  nomination: WeeklyNominationRecord;
  rows: WeeklyNominationRowRecord[];
};

export type WeeklyNominationReturnResult = {
  nomination: {
    nomination_id: string;
    nomination_code: string;
    subperiod_id: string;
    project_id: string;
    status: "RETURNED_TO_PM";
    reviewed_by_app_user_id: string | null;
    reviewed_at: string | null;
    return_reason: string;
  };
};

export type WorkerPayrollModeSwitchBlocker = {
  code: string;
  message: string;
};

export type WorkerPayrollModeSwitchSnapshot = {
  worker_entry_id: string;
  worker_id: string | null;
  worker_code: string | null;
  employee_code: string | null;
  display_name: string;
  project_id: string;
  project_name: string | null;
  first_work_date: string | null;
  employment_status: string | null;
  current_mode: WorkerPayrollMode;
  payroll_mode_effective_from: string | null;
  payroll_mode_updated_at: string | null;
  open_salary_advances_count: number;
  open_salary_advances: Array<Record<string, unknown>>;
  approved_unpaid_advances_count: number;
  approved_unpaid_advances_vnd: string | number;
  approved_advances_recent_45d_vnd: string | number;
  open_weekly_nominations_count: number;
  open_weekly_nominations: Array<Record<string, unknown>>;
  open_weekly_payslips_count: number;
  latest_weekly_paid_period_label: string | null;
  latest_weekly_paid_subperiod_end_date: string | null;
  latest_weekly_paid_at: string | null;
  weekly_paid_total_vnd: string | number;
  can_switch: boolean;
  blockers: WorkerPayrollModeSwitchBlocker[];
  suggested_target_mode: "MONTHLY_ADVANCE" | "WEEKLY_PAYROLL";
  suggested_effective_from_date: string;
  captured_at: string;
};

export type WorkerPayrollModeTransitionRecord = {
  transition_id: string;
  worker_entry_id: string;
  employee_code?: string | null;
  worker_code?: string | null;
  display_name?: string | null;
  project_id: string;
  project_name?: string | null;
  from_mode: WorkerPayrollMode | string;
  to_mode: "MONTHLY_ADVANCE" | "WEEKLY_PAYROLL";
  effective_from_date: string;
  reason_note: string;
  status_snapshot_json: Record<string, unknown>;
  changed_by_app_user_id: string;
  changed_by_name: string | null;
  created_at: string;
};

export type WorkerPayrollModeSnapshotResult = {
  snapshot: WorkerPayrollModeSwitchSnapshot;
  recent_transitions: WorkerPayrollModeTransitionRecord[];
};

export type WorkerPayrollModeSwitchResult = {
  transition: WorkerPayrollModeTransitionRecord;
  worker_entry: {
    worker_entry_id: string;
    project_id: string;
    payroll_mode: "MONTHLY_ADVANCE" | "WEEKLY_PAYROLL";
    payroll_mode_effective_from: string;
    payroll_mode_updated_at: string;
    payroll_mode_updated_by: string;
  };
};

export type BatchProofProgress = {
  total_rows: number;
  total_pm_handover_rows: number;
  not_required_count: number;
  pending_proof_count: number;
  pending_review_count: number;
  reviewed_count: number;
  needs_reupload_count: number;
  uploaded_count: number;
  disbursement_bill_count: number;
};

export type PaymentEvidenceLinkedRow = {
  payslip_row_id: string;
  worker_name_raw: string;
  employee_code_raw: string | null;
  net_pay_vnd: string;
  pm_proof_status: PmProofStatus;
  pm_proof_review_note: string | null;
};

export type PaymentEvidenceRecord = {
  evidence_id: string;
  payslip_batch_id: string;
  project_id: string;
  evidence_role: PaymentEvidenceRole;
  visibility: PaymentEvidenceVisibility;
  file_name: string;
  mime_type: string;
  byte_size: number;
  sha256: string | null;
  note: string | null;
  uploaded_by_app_user_id: string | null;
  uploaded_by_name: string | null;
  created_at: string;
  linked_rows?: PaymentEvidenceLinkedRow[];
};

export type PaymentEvidenceListResult = {
  payslip_batch_id: string;
  project_id: string;
  batch_proof_progress: BatchProofProgress;
  evidences: PaymentEvidenceRecord[];
};

export type PaymentEvidenceAddResult = {
  evidence: PaymentEvidenceRecord;
  linked_row_ids: string[];
  batch_proof_progress: BatchProofProgress;
};

export type PaymentEvidenceContextRecord = {
  evidence_id: string;
  payslip_batch_id: string;
  project_id: string;
  evidence_role: PaymentEvidenceRole;
  visibility: PaymentEvidenceVisibility;
  storage_key: string;
  file_name: string;
  mime_type: string;
  byte_size: number;
  sha256: string | null;
};

export type PmProofReviewResult = {
  payslip_batch_id: string;
  decision: "APPROVE" | "NEEDS_REUPLOAD";
  pm_proof_status: PmProofStatus;
  updated_row_ids: string[];
  updated_count: number;
  batch_proof_progress: BatchProofProgress;
};

export type WorkdayPayslipCycleSummary = {
  cycle_id: string;
  period_id: string;
  project_id: string;
  cycle_status: WorkdayCycleStatus;
  payslip_published_at: string | null;
  payroll_paid_at: string | null;
  latest_payslip_batch_id: string | null;
};

export type WorkdayPayslipBatchDetailResult = {
  batch: WorkdayPayslipBatch;
  period: WorkdayReconPeriod;
  rows: WorkdayPayslipRowRecord[];
};

export type WorkdayPayslipPublishResult = {
  batch: WorkdayPayslipBatch;
  stale_batch_count: number;
  cycle: WorkdayPayslipCycleSummary | null;
};

export type WorkdayPayslipMarkPaidResult = {
  batch: WorkdayPayslipBatch;
  paid_row_count: number;
  cycle: WorkdayPayslipCycleSummary | null;
};

export type WorkdayPayslipEvidenceContext = {
  payslip_batch_id: string;
  storage_key: string;
  file_name: string | null;
  mime_type: string | null;
  byte_size: number | null;
  sha256: string | null;
};

export type WorkdayProjectCyclesResult = {
  period: WorkdayReconPeriod;
  cycles: WorkdayProjectCycleMatrixItem[];
};

export type WorkdayFinalizeBatchResult = {
  batch: WorkdayImportBatch;
  auto_confirmed_now_count: number;
  confirmation_summary: WorkdayConfirmationStats;
  cycle: WorkdayProjectCycleSummary | null;
};

export type WorkdayActorAccess = {
  app_user_id: string;
  display_name: string | null;
  employee_code: string | null;
  is_full_admin: boolean;
  can_manage_payroll: boolean;
  can_manage_scoped_payroll?: boolean;
  can_read_all_projects: boolean;
  is_project_scoped_readonly: boolean;
  is_disbursing_accountant?: boolean;
  has_active_disbursers?: boolean;
  can_disburse_payslip?: boolean;
  managed_project_ids: string[];
  accountant_project_ids: string[];
  manageable_project_ids?: string[];
  disbursable_project_ids?: string[];
  recruiter_project_ids?: string[];
  recruited_project_ids?: string[];
  allowed_project_ids: string[];
};

export type WorkdayBatchSummary = {
  scope_project_id?: string | null;
  total_rows?: number;
  auto_deterministic_count?: number;
  confirmed_manual_count?: number;
  ai_suggested_count?: number;
  ambiguous_count?: number;
  unmatched_count?: number;
  unmapped_company_count?: number;
  unmapped_recruiter_count?: number;
  error_issue_count?: number;
  trailing_blank_rows_stripped?: number;
  template_guide_rows_skipped?: number;
  file_audit_flags?: WorkdayScenarioCode[];
  issue_counts?: Record<WorkdayParseIssueCode, number>;
  unmapped_companies?: UnmappedAliasSummary[];
  unmapped_recruiters?: UnmappedAliasSummary[];
};

export type WorkdayImportBatch = {
  batch_id: string;
  period_id: string;
  project_pay_period_id?: string | null;
  bcc_profile_id?: string | null;
  source_file_ext?: "xlsx" | "xls" | "csv" | null;
  invoice_split_label?: string | null;
  scope_project_id?: string | null;
  scope_project_name?: string | null;
  revision: number;
  file_name: string;
  file_sha256: string;
  file_size_bytes: number;
  schema_version: typeof WORKDAY_SCHEMA_VERSION | typeof WORKDAY_UNIVERSAL_BCC_SCHEMA_VERSION | string;
  status: WorkdayBatchStatus;
  is_stale: boolean;
  summary_json: WorkdayBatchSummary;
  uploaded_by_app_user_id: string | null;
  published_by_app_user_id: string | null;
  published_at: string | null;
  check_opened_at?: string | null;
  check_deadline_at?: string | null;
  workday_finalized_at?: string | null;
  workday_finalized_by_app_user_id?: string | null;
  rejected_by_app_user_id: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type WorkdayImportRowRecord = {
  row_id: string;
  batch_id: string;
  period_id: string;
  sheet_name: string;
  row_index: number;
  company_raw: string;
  project_id: string | null;
  project_name: string | null;
  worker_name_raw: string;
  worker_name_norm: string;
  employee_code_raw?: string | null;
  factory_worker_code_raw: string | null;
  has_extracted_cccd: boolean;
  join_date: string | null;
  leave_date: string | null;
  recruiter_raw: string;
  resolved_recruiter_user_id: string | null;
  resolved_recruiter_name: string | null;
  resolved_recruiter_id?: string | null;
  resolved_recruiter_display_name?: string | null;
  resolved_entry_id?: string | null;
  bcc_recruiter_id?: string | null;
  bcc_recruiter_name?: string | null;
  bcc_recruiter_display_name?: string | null;
  recruiter_mismatch?: boolean;
  matched_via_borrowed_cccd?: boolean;
  recruiter_pool_code: "SYSTEM_POOL" | null;
  prev_month_workdays: number | null;
  hc_workdays: number | null;
  cn_workdays: number | null;
  holiday_workdays: number | null;
  total_workdays: number | null;
  total_hours: number | null;
  regular_day_100_h?: number | null;
  regular_night_130_h?: number | null;
  ot_day_150_h?: number | null;
  ot_night_150_h?: number | null;
  ot_night_200_h?: number | null;
  sunday_day_200_h?: number | null;
  sunday_night_270_h?: number | null;
  holiday_day_300_h?: number | null;
  holiday_night_390_h?: number | null;
  night_allowance_30_h?: number | null;
  paid_leave_h?: number | null;
  unpaid_leave_h?: number | null;
  absent_h?: number | null;
  late_minutes?: number | null;
  early_leave_minutes?: number | null;
  meal_count?: number | null;
  daily_breakdown_json?: Record<string, WorkdayDailyBreakdownEntry> | null;
  note_raw: string | null;
  resolved_worker_id: string | null;
  resolved_worker_code: string | null;
  resolved_worker_name: string | null;
  is_borrowed_id?: boolean;
  borrowed_holder_full_name?: string | null;
  borrowed_holder_cccd_masked?: string | null;
  match_tier: WorkdayMatchTier;
  match_score: number | null;
  match_candidates_json: Tier1MatchCandidateSummary[];
  ai_match_candidates: unknown[];
  has_duplicate_name_in_project: boolean;
  parse_issues: WorkdayParseIssue[];
  is_stale: boolean;
  confirmed_by_app_user_id: string | null;
  confirmed_at: string | null;
  confirmation_state?: WorkdayConfirmationState | null;
  worker_confirmed_at?: string | null;
  dispute_request_id?: string | null;
  metrics: Array<{
    metric_code: string;
    business_month: string;
    numeric_value: number;
    unit: string;
    source_column: string;
  }>;
  created_at: string | null;
  updated_at: string | null;
};

export type WorkdayMatchingContext = {
  period: WorkdayReconPeriod;
  project_ids: string[];
  candidates: Tier1WorkerCandidate[];
  company_aliases: PayrollCompanyAlias[];
  recruiter_aliases: PayrollRecruiterAlias[];
};

export type WorkdayRowListResult = {
  total_count: number;
  limit: number;
  offset: number;
  has_more: boolean;
  read_only: boolean;
  rows: WorkdayImportRowRecord[];
};

export type WorkdayWorkerSearchItem = {
  worker_id: string;
  worker_code: string;
  full_name: string;
  entry_id: string;
  assignment_kind: string;
  join_date: string | null;
  leave_date: string | null;
  is_borrowed_id?: boolean;
  borrowed_holder_full_name?: string | null;
  borrowed_holder_cccd_masked?: string | null;
};

export type WorkdayWorkerSearchResult = {
  project_id: string;
  workers: WorkdayWorkerSearchItem[];
};

// ---------------------------------------------------------------------------
// Wave 3: Unified Ledger, Template 2.0, Deductions, Carryover, Bank & Vendor
// ---------------------------------------------------------------------------

export const PAYROLL_NET_DISPOSITIONS = [
  "PAYABLE",
  "ZERO_SETTLED",
  "NEGATIVE_CARRYOVER_NEXT",
  "PM_RECOVERY",
] as const;
export type PayrollNetDisposition = (typeof PAYROLL_NET_DISPOSITIONS)[number];

export const PAYROLL_DEDUCTION_ITEM_TYPES = [
  "UNIFORM",
  "IC_CARD",
  "LOCKER_KEY",
  "UNDER_3_DAYS_PENALTY",
  "LATE_EARLY",
  "OTHER",
] as const;
export type PayrollDeductionItemType = (typeof PAYROLL_DEDUCTION_ITEM_TYPES)[number];

export const PAYROLL_DEDUCTION_ROUTING_TARGETS = [
  "WORKER_PAYSLIP_HRP",
  "VENDOR_SETTLEMENT_DEDUCTION",
] as const;
export type PayrollDeductionRoutingTarget = (typeof PAYROLL_DEDUCTION_ROUTING_TARGETS)[number];

export const ADVANCE_RECOVERY_DISPOSITIONS = [
  "NORMAL_DEDUCT",
  "CARRYOVER_NEXT_PERIOD",
  "PM_RECOVERY",
] as const;
export type AdvanceRecoveryDisposition = (typeof ADVANCE_RECOVERY_DISPOSITIONS)[number];

export const NEGATIVE_CARRYOVER_DISPOSITIONS = [
  "CARRYOVER_NEXT_PERIOD",
  "PM_RECOVERY",
  "SETTLED",
] as const;
export type NegativeCarryoverDisposition = (typeof NEGATIVE_CARRYOVER_DISPOSITIONS)[number];

export type UnifiedLedgerAdvanceItem = {
  request_id: string;
  worker_entry_id: string;
  requested_amount_vnd: string;
  deduct_in_period_month: string | null;
  recovery_disposition: AdvanceRecoveryDisposition;
  deduct_period_note: string | null;
  is_disbursed: boolean;
  disbursed_at: string | null;
  decided_at: string | null;
};

export type UnifiedLedgerFrameRow = {
  row_index: number;
  worker_id: string | null;
  worker_entry_id: string;
  source_workday_row_id: string | null;
  worker_code: string | null;
  employee_code: string | null;
  factory_employee_code?: string | null;
  factory_employee_code_history?: string[];
  full_name: string;
  recruiter_id: string | null;
  recruiter_name: string | null;
  provider_type: "hrp" | "vendor";
  vendor_id: string | null;
  vendor_name: string | null;
  hire_date: string | null;
  leave_date: string | null;
  employment_status: string | null;
  bank_account_number: string | null;
  bank_name: string | null;
  bank_account_holder_name: string | null;
  has_valid_bank: boolean;
  bcc_total_workdays: number | null;
  bcc_total_hours: number | null;
  bcc_hc_workdays: number | null;
  bcc_cn_workdays: number | null;
  bcc_holiday_workdays: number | null;
  bcc_prev_month_workdays: number | null;
  bcc_shift_hours: Record<string, number | null> | null;
  bcc_confirmation_state: WorkdayConfirmationState | null;
  system_advance_deduction_vnd: string;
  system_advance_disbursed_vnd: string;
  system_advance_approved_unpaid_vnd: string;
  approved_advance_count: number;
  advances: UnifiedLedgerAdvanceItem[];
  weekly_paid_w1_vnd: string;
  weekly_paid_w2_vnd: string;
  weekly_paid_w3_vnd: string;
  weekly_paid_w4_vnd: string;
  weekly_paid_w5_vnd: string;
  system_weekly_paid_total_vnd: string;
  weekly_published_unpaid_vnd: string;
  weekly_paid_hours: number;
  weekly_vs_bcc_diff_hours: number | null;
  overpaid_weekly_warning: boolean;
  prev_negative_carryover_vnd: string;
  prev_negative_carryover_ids: string[];
  uniform_gear_deduction_vnd: string;
  late_penalty_deduction_vnd: string;
  vendor_routed_deduction_vnd: string;
};

export type UnifiedLedgerFrameResult = {
  project_pay_period: {
    project_pay_period_id: string;
    period_id: string;
    project_id: string;
    project_name: string | null;
    labor_track: ProjectPayTrack;
    period_month: string;
    cycle_start_date: string;
    cycle_end_date: string;
    status: ProjectPayPeriodStatus;
  };
  period: WorkdayReconPeriod;
  subperiods: ProjectPaySubperiod[];
  source_workday_batch_id: string | null;
  latest_monthly_payslip_batch_id: string | null;
  latest_monthly_payslip_status: WorkdayPayslipBatchStatus | null;
  rows: UnifiedLedgerFrameRow[];
  vendor_deductions_summary: Array<{
    vendor_id: string | null;
    vendor_name: string;
    item_count: number;
    total_amount_vnd: string;
  }>;
  totals: {
    total_workers: number;
    hrp_workers: number;
    vendor_workers: number;
    missing_bank_count: number;
    overpaid_weekly_warning_count: number;
    total_system_advance_vnd: string;
    total_weekly_paid_vnd: string;
    total_prev_negative_carryover_vnd: string;
    total_hrp_deductions_vnd: string;
    total_vendor_deductions_vnd: string;
  };
};

export type PayrollDeductionItemRecord = {
  deduction_item_id: string;
  project_pay_period_id: string;
  project_id: string;
  worker_entry_id: string;
  resolved_worker_id: string | null;
  worker_code: string | null;
  employee_code: string | null;
  worker_name: string | null;
  item_type: PayrollDeductionItemType;
  amount_vnd: string;
  routing_target: PayrollDeductionRoutingTarget;
  provider_type_snapshot: "hrp" | "vendor";
  vendor_id_snapshot: string | null;
  vendor_name_snapshot: string | null;
  note: string | null;
  created_by_app_user_id: string | null;
  created_by_name: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type PayrollDeductionItemsSummary = {
  hrp_total_vnd: string;
  hrp_count: number;
  vendor_total_vnd: string;
  vendor_count: number;
  by_vendor: Array<{
    vendor_id: string | null;
    vendor_name: string;
    item_count: number;
    total_amount_vnd: string;
  }>;
};

export type PayrollDeductionItemsListResult = {
  project_pay_period_id: string;
  project_id: string;
  items: PayrollDeductionItemRecord[];
  summary: PayrollDeductionItemsSummary;
};

export type PayrollDeductionItemsUpsertResult = {
  upserted_count: number;
  project_pay_period_id: string;
  items: PayrollDeductionItemRecord[];
  summary: PayrollDeductionItemsSummary;
};

export type SetAdvanceDeductPeriodResult = {
  request_id: string;
  project_id: string;
  worker_entry_id: string;
  requested_amount_vnd: string;
  deduct_in_period_month: string | null;
  recovery_disposition: AdvanceRecoveryDisposition;
  deduct_period_note: string | null;
  deduct_period_updated_at: string | null;
};

export type SaveNegativeCarryoverDispositionResult = {
  carryover_id: string;
  payslip_row_id: string;
  payslip_batch_id: string;
  project_id: string;
  source_period_month: string;
  amount_vnd: string;
  disposition: NegativeCarryoverDisposition;
  net_disposition: PayrollNetDisposition;
  settled_at: string | null;
  note: string | null;
};

export type BankPayoutPayableItem = {
  stt: number;
  payslip_row_id: string;
  worker_id: string | null;
  worker_entry_id: string | null;
  worker_code: string | null;
  employee_code: string | null;
  factory_employee_code?: string | null;
  factory_employee_code_history?: string[];
  full_name: string;
  account_holder_name: string | null;
  account_number: string;
  bank_name: string;
  amount_vnd: string;
  transfer_content: string;
  provider_type_snapshot: "hrp" | "vendor";
};

export type BankPayoutMissingWarningItem = {
  payslip_row_id: string;
  worker_id: string | null;
  worker_entry_id: string | null;
  worker_code: string | null;
  employee_code: string | null;
  factory_employee_code?: string | null;
  factory_employee_code_history?: string[];
  full_name: string;
  recruiter_name: string | null;
  amount_vnd: string;
  account_number: string | null;
  bank_name: string | null;
  missing_fields: string[];
  provider_type_snapshot: "hrp" | "vendor";
};

export type BankPayoutListResult = {
  payslip_batch_id: string;
  project_id: string;
  project_name: string | null;
  period_id: string;
  period_code: string;
  period_label: string;
  batch_status: WorkdayPayslipBatchStatus;
  revision: number;
  payable_with_bank: BankPayoutPayableItem[];
  missing_bank_warnings: BankPayoutMissingWarningItem[];
  excluded_non_payable_count: number;
  excluded_vendor_count: number;
  totals: {
    payable_with_bank_count: number;
    payable_with_bank_vnd: string;
    missing_bank_count: number;
    missing_bank_vnd: string;
  };
};

export type VendorSettlementRowItem = {
  payslip_row_id: string;
  worker_id: string | null;
  worker_entry_id: string | null;
  worker_code: string | null;
  employee_code: string | null;
  factory_employee_code?: string | null;
  factory_employee_code_history?: string[];
  full_name: string;
  total_work_hours: number;
  total_workdays: number;
  gross_income_vnd: string;
  advances_and_weekly_vnd: string;
  other_deduction_vnd: string;
  net_pay_vnd: string;
  vendor_deduction_vnd?: string;
  note_raw: string | null;
};

export type VendorSettlementVendorSummary = {
  vendor_id: string | null;
  vendor_name: string;
  worker_count: number;
  total_work_hours: number;
  total_workdays: number;
  gross_lcn_vnd: string;
  vendor_deduction_items_vnd: string;
  vendor_deduction_item_count: number;
  advances_and_weekly_vnd: string;
  row_other_deduction_vnd: string;
  net_payable_vnd: string;
  deduction_items: Array<{
    deduction_item_id: string;
    worker_entry_id: string;
    worker_name: string | null;
    item_type: PayrollDeductionItemType;
    amount_vnd: string;
    note: string | null;
  }>;
  rows: VendorSettlementRowItem[];
};

export type VendorSettlementSummaryResult = {
  project_pay_period: {
    project_pay_period_id: string;
    period_id: string;
    project_id: string;
    project_name: string | null;
    labor_track: ProjectPayTrack;
    period_month: string;
    cycle_start_date: string;
    cycle_end_date: string;
    status: ProjectPayPeriodStatus;
  };
  payslip_batch: {
    payslip_batch_id: string;
    revision: number;
    status: WorkdayPayslipBatchStatus;
  } | null;
  vendors: VendorSettlementVendorSummary[];
  totals: {
    vendor_count: number;
    worker_count: number;
    total_work_hours: number;
    gross_lcn_vnd: string;
    vendor_deduction_items_vnd: string;
    advances_and_weekly_vnd: string;
    net_payable_vnd: string;
  };
};

// ---------------------------------------------------------------------------
// Wave 4: Factory Employee Code, BCC Reconciliation & Bulk Bank STK Backfill
// ---------------------------------------------------------------------------

export type BccFactoryCodeChangeKind = "FILL_NULL" | "OVERWRITE_CHANGED";

export type BccFactoryCodeCandidate = {
  row_id: string;
  entry_id: string;
  worker_id: string | null;
  employee_code: string | null;
  worker_name: string;
  current_factory_code: string | null;
  candidate_factory_code: string;
  change_kind: BccFactoryCodeChangeKind;
  has_duplicate_name_in_project: boolean;
  match_tier: string;
  match_score: number | null;
  factory_code_history: string[];
};

export type BccLeftButBiStillOnItem = {
  row_id: string;
  entry_id: string;
  worker_id: string | null;
  employee_code: string | null;
  factory_employee_code: string | null;
  worker_name: string;
  labor_type: string | null;
  bcc_leave_date: string;
  bi_status: string;
  bi_first_work_date: string | null;
  total_hours: number | null;
  total_workdays: number | null;
};

export type BiOffBeforePeriodButWorkedItem = {
  row_id: string;
  entry_id: string;
  worker_id: string | null;
  employee_code: string | null;
  factory_employee_code: string | null;
  worker_name: string;
  labor_type: string | null;
  bi_status: string;
  bi_leave_date: string | null;
  bi_effective_date: string | null;
  total_hours: number | null;
  total_workdays: number | null;
};

export type GhostOnInBiItem = {
  entry_id: string;
  worker_id: string | null;
  employee_code: string | null;
  factory_employee_code: string | null;
  worker_name: string;
  labor_type: string | null;
  provider_type: string | null;
  first_work_date: string | null;
  bi_status: string;
  has_valid_bank: boolean;
};

export type UnmatchedBccOtherProjectMatch = {
  entry_id: string;
  project_id: string;
  project_name: string | null;
  latest_status: string | null;
  match_by: string;
};

export type UnmatchedBccRowItem = {
  row_id: string;
  row_index: number;
  sheet_name: string | null;
  worker_name_raw: string;
  factory_worker_code_raw: string | null;
  employee_code_raw: string | null;
  join_date: string | null;
  leave_date: string | null;
  total_hours: number | null;
  total_workdays: number | null;
  match_tier: string;
  has_duplicate_name_in_project: boolean;
  other_project_match: UnmatchedBccOtherProjectMatch | null;
  is_legacy_pre_bi_hint: boolean;
};

export type BccReconciliationSummary = {
  factory_code_candidates_count: number;
  factory_code_fill_null_count: number;
  factory_code_overwrite_count: number;
  bcc_left_but_bi_still_on_count: number;
  bi_off_before_period_but_worked_count: number;
  ghost_on_in_bi_count: number;
  unmatched_bcc_rows_count: number;
  unmatched_other_project_count: number;
  unmatched_legacy_pre_bi_count: number;
  missing_bank_count: number;
};

export type BccReconciliationDiffResult = {
  batch_id: string;
  project_id: string;
  period_start: string;
  period_end: string;
  summary: BccReconciliationSummary;
  factory_code_candidates: BccFactoryCodeCandidate[];
  bcc_left_but_bi_still_on: BccLeftButBiStillOnItem[];
  bi_off_before_period_but_worked: BiOffBeforePeriodButWorkedItem[];
  ghost_on_in_bi: GhostOnInBiItem[];
  unmatched_bcc_rows: UnmatchedBccRowItem[];
};

export type BackfillFactoryCodesInputItem = {
  row_id?: string;
  entry_id?: string;
  factory_employee_code?: string;
  overwrite?: boolean;
};

export type BackfillFactoryCodesResult = {
  batch_id: string;
  filled_count: number;
  overwritten_count: number;
  unchanged_count: number;
  skipped_existing_count: number;
  skipped_invalid_count: number;
  skipped_ambiguous_count: number;
  results: Array<Record<string, unknown>>;
};

export type BccOffboardingInputItem = {
  entry_id: string;
  leave_date?: string | null;
  reason?: string | null;
};

export type BccOffboardingResult = {
  batch_id: string;
  applied_count: number;
  already_off_count: number;
  skipped_count: number;
  results: Array<Record<string, unknown>>;
};

export const BANK_BACKFILL_CLASSIFICATIONS = [
  "WILL_FILL",
  "ALREADY_MATCHES",
  "CONFLICT_EXISTING_BANK",
  "AMBIGUOUS_NAME",
  "UNMATCHED",
] as const;
export type BankBackfillClassification =
  (typeof BANK_BACKFILL_CLASSIFICATIONS)[number];

export type BankBackfillPreviewRow = {
  row_index: number;
  classification: BankBackfillClassification;
  match_by: string | null;
  match_count: number;
  entry_id: string | null;
  worker_id: string | null;
  employee_code: string | null;
  factory_employee_code: string | null;
  worker_name: string | null;
  input_worker_name: string;
  account_number: string;
  account_holder_name: string | null;
  bank_raw: string;
  resolved_bank_id: string | null;
  resolved_bank_name: string | null;
  existing_account_masked: string | null;
  existing_bank_name: string | null;
};

export type BankBackfillPreviewSummary = {
  total_rows: number;
  will_fill_count: number;
  already_matches_count: number;
  conflict_existing_bank_count: number;
  ambiguous_name_count: number;
  unmatched_count: number;
};

export type BankBackfillPreviewResult = {
  project_id: string;
  summary: BankBackfillPreviewSummary;
  rows: BankBackfillPreviewRow[];
};

export type BankBackfillApplyInputItem = {
  entry_id: string;
  account_number: string;
  bank_id?: string | null;
  bank_name?: string | null;
  account_holder_name?: string | null;
  overwrite?: boolean;
};

export type BankBackfillApplyResult = {
  project_id: string;
  filled_count: number;
  overwritten_count: number;
  skipped_conflict_count: number;
  skipped_invalid_count: number;
  unchanged_count: number;
  results: Array<Record<string, unknown>>;
};

/**
 * Normalizes Vietnamese text into a deterministic ASCII lowercase matching key
 * (NFC -> NFD -> strip combining marks -> đ/Đ -> punctuation collapsed).
 */
export function normalizePayrollAliasKey(value: string): string {
  return value
    .normalize("NFC")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}
