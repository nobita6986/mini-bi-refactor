import { INVALID_FILTER_CODE, isRealCalendarDate } from "./p1-filter.ts";

export const REPORTING_OVERVIEW_PROVIDERS = ["all", "hrp_direct", "hrp_ctv", "vendor"] as const;
export type ReportingOverviewProvider = (typeof REPORTING_OVERVIEW_PROVIDERS)[number];

export const REPORTING_OVERVIEW_SCOPES = ["all", "team", "managed", "recruited"] as const;
export type ReportingOverviewScope = (typeof REPORTING_OVERVIEW_SCOPES)[number];

export const REPORTING_OVERVIEW_AUDIENCE_KINDS = ["all", "team", "own"] as const;
export type ReportingOverviewAudienceKind = (typeof REPORTING_OVERVIEW_AUDIENCE_KINDS)[number];

export const REPORTING_OVERVIEW_DENIED_CODE = "REPORTING_OVERVIEW_DENIED";

export type ReportingOverviewQuery = {
  from_date: string | null;
  to_date: string | null;
  provider: ReportingOverviewProvider;
};

export type ReportingOverviewQueryParseResult =
  | { ok: true; value: ReportingOverviewQuery }
  | { ok: false; code: typeof INVALID_FILTER_CODE; message: string };

export type ReportingOverviewScopeCounts = {
  all: number | null;
  team: number | null;
  managed: number | null;
  recruited: number | null;
};

export type ReportingOverviewRetention7d = {
  checkpoint_days: 7;
  cohort_episode_total: number;
  matured_count: number;
  immature_count: number;
  retained_count: number;
  exited_count: number;
  rate_pct: number | null;
};

export type ReportingOverviewStatusBalance = {
  opening_count: number;
  new_episode_inflow_count: number;
  transition_inflow_count: number;
  outflow_count: number;
  net_change: number;
  closing_count: number;
};

export type ReportingOverviewPeriodBalance =
  | {
      applicable: false;
      reason: "all_time";
      from_date: null;
      to_date: null;
    }
  | {
      applicable: true;
      reason: null;
      from_date: string;
      to_date: string;
      opening_as_of_date: string;
      closing_as_of_date: string;
      opening_eligible_total: number;
      new_episode_total: number;
      transition_inflow_total: number;
      transition_outflow_total: number;
      net_eligible_change: number;
      closing_eligible_total: number;
      by_status: {
        on: ReportingOverviewStatusBalance;
        unconfirmed: ReportingOverviewStatusBalance;
        off: ReportingOverviewStatusBalance;
        unknown: ReportingOverviewStatusBalance;
      };
    };

export type ReportingOverviewData = {
  meta: {
    as_of_date: string;
    from_date: string | null;
    to_date: string | null;
    is_period_filtered: boolean;
    provider: ReportingOverviewProvider;
    audience_kind: ReportingOverviewAudienceKind;
    granted_scopes: ReportingOverviewScope[];
  };
  kpi: {
    hired_in_period_count: number;
    scope_counts: ReportingOverviewScopeCounts;
    eligible_episode_total: number;
    working_count: number;
    waiting_count: number;
    left_count: number;
    unknown_count: number;
    future_episode_count: number;
    working_rate_pct: number | null;
    retention_7d: ReportingOverviewRetention7d;
    temporary_loan_active_count?: number;
    temporary_loan_hired_count?: number;
    hrp_direct_self_count?: number;
    hrp_direct_ads_count?: number;
    ads_zalo_oa_count?: number;
    ads_facebook_count?: number;
  };
  period_balance: ReportingOverviewPeriodBalance;
  hiring_pace: {
    total_hired: number;
    period_days: number | null;
    active_days_count: number;
    avg_daily_count: number | null;
    peak_daily_count: number;
    peak_date: string | null;
    daily_series: Array<{ date: string; count: number }>;
  };
  breakdowns: {
    by_channel: Array<{
      key: "hrp_direct" | "hrp_ctv" | "vendor";
      display: string;
      count: number;
      share_pct: number | null;
      self_count?: number;
      ads_count?: number;
      ads_zalo_oa_count?: number;
      ads_facebook_count?: number;
    }>;
    by_project: Array<{
      project_id: string;
      key: string;
      display: string;
      count: number;
      share_pct: number | null;
    }>;
    by_team: Array<{
      team_id: string | null;
      key: string;
      display: string;
      active: boolean | null;
      count: number;
      share_pct: number | null;
    }>;
    by_recruiter: Array<{
      recruiter_id: string;
      key: string;
      display: string;
      count: number;
      share_pct: number | null;
    }>;
    by_employment: Array<{
      key: string;
      display: string;
      count: number;
      share_pct: number | null;
    }>;
  };
};

export type ReportingOverviewResponse = { ok: true; data: ReportingOverviewData };

const ALLOWED_QUERY_KEYS = new Set(["from", "to", "provider"]);
const CHANNEL_KEYS = new Set(["hrp_direct", "hrp_ctv", "vendor"]);

const ROOT_KEYS = ["meta", "kpi", "period_balance", "hiring_pace", "breakdowns"] as const;
const META_KEYS = [
  "as_of_date",
  "from_date",
  "to_date",
  "is_period_filtered",
  "provider",
  "audience_kind",
  "granted_scopes",
] as const;
const KPI_KEYS = [
  "hired_in_period_count",
  "scope_counts",
  "eligible_episode_total",
  "working_count",
  "waiting_count",
  "left_count",
  "unknown_count",
  "future_episode_count",
  "working_rate_pct",
  "retention_7d",
] as const;
const KPI_OPTIONAL_KEYS = new Set([
  "temporary_loan_active_count",
  "temporary_loan_hired_count",
  "hrp_direct_self_count",
  "hrp_direct_ads_count",
  "ads_zalo_oa_count",
  "ads_facebook_count",
]);
const SCOPE_COUNT_KEYS = ["all", "team", "managed", "recruited"] as const;
const RETENTION_KEYS = [
  "checkpoint_days",
  "cohort_episode_total",
  "matured_count",
  "immature_count",
  "retained_count",
  "exited_count",
  "rate_pct",
] as const;
const BALANCE_INAPPLICABLE_KEYS = ["applicable", "reason", "from_date", "to_date"] as const;
const BALANCE_APPLICABLE_KEYS = [
  "applicable",
  "reason",
  "from_date",
  "to_date",
  "opening_as_of_date",
  "closing_as_of_date",
  "opening_eligible_total",
  "new_episode_total",
  "transition_inflow_total",
  "transition_outflow_total",
  "net_eligible_change",
  "closing_eligible_total",
  "by_status",
] as const;
const BALANCE_STATUS_KEYS = ["on", "unconfirmed", "off", "unknown"] as const;
const BALANCE_ROW_KEYS = [
  "opening_count",
  "new_episode_inflow_count",
  "transition_inflow_count",
  "outflow_count",
  "net_change",
  "closing_count",
] as const;
const HIRING_PACE_KEYS = [
  "total_hired",
  "period_days",
  "active_days_count",
  "avg_daily_count",
  "peak_daily_count",
  "peak_date",
  "daily_series",
] as const;
const DAILY_SERIES_KEYS = ["date", "count"] as const;
const BREAKDOWNS_KEYS = ["by_channel", "by_project", "by_team", "by_recruiter", "by_employment"] as const;
const CHANNEL_ROW_KEYS = ["key", "display", "count", "share_pct"] as const;
const CHANNEL_ROW_OPTIONAL_KEYS = new Set([
  "self_count",
  "ads_count",
  "ads_zalo_oa_count",
  "ads_facebook_count",
]);
const PROJECT_ROW_KEYS = ["project_id", "key", "display", "count", "share_pct"] as const;
const TEAM_ROW_KEYS = ["team_id", "key", "display", "active", "count", "share_pct"] as const;
const RECRUITER_ROW_KEYS = ["recruiter_id", "key", "display", "count", "share_pct"] as const;
const EMPLOYMENT_ROW_KEYS = ["key", "display", "count", "share_pct"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const present = Object.keys(value);
  return present.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function hasRequiredAndOptionalKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: ReadonlySet<string>,
): boolean {
  const requiredSet = new Set(required);
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) return false;
  }
  for (const key of Object.keys(value)) {
    if (!requiredSet.has(key) && !optional.has(key)) return false;
  }
  return true;
}

function readInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function readNonNegInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function readNullableNonNegInt(value: unknown): number | null | undefined {
  if (value === null) return null;
  const n = readNonNegInt(value);
  return n === null ? undefined : n;
}

function readNullableNumber(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readIsoDate(value: unknown): string | null {
  return typeof value === "string" && isRealCalendarDate(value) ? value : null;
}

function readNullableIsoDate(value: unknown): string | null | undefined {
  if (value === null) return null;
  return readIsoDate(value) ?? undefined;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function failQuery(message: string): ReportingOverviewQueryParseResult {
  return { ok: false, code: INVALID_FILTER_CODE, message };
}

/**
 * Strictly parses query parameters for GET /api/reporting/overview.
 * Rejects unknown/authority params, duplicates, non-calendar dates,
 * one-sided date bounds, reversed ranges, and unsupported providers.
 */
export function parseReportingOverviewQuery(
  input: URLSearchParams | Record<string, string | string[] | undefined>,
): ReportingOverviewQueryParseResult {
  const entries = new Map<string, string>();

  if (input instanceof URLSearchParams) {
    for (const [key, value] of input.entries()) {
      if (!ALLOWED_QUERY_KEYS.has(key)) return failQuery(`Unsupported parameter: ${key}`);
      if (entries.has(key)) return failQuery(`Duplicate parameter: ${key}`);
      entries.set(key, value.trim());
    }
  } else {
    for (const [key, raw] of Object.entries(input)) {
      if (raw === undefined) continue;
      if (!ALLOWED_QUERY_KEYS.has(key)) return failQuery(`Unsupported parameter: ${key}`);
      if (Array.isArray(raw)) {
        if (raw.length === 0) continue;
        if (raw.length > 1) return failQuery(`Duplicate parameter: ${key}`);
        entries.set(key, raw[0].trim());
      } else {
        entries.set(key, raw.trim());
      }
    }
  }

  const rawFrom = entries.get("from") ?? "";
  const rawTo = entries.get("to") ?? "";
  const rawProvider = entries.get("provider") ?? "";

  const fromDate = rawFrom === "" ? null : rawFrom;
  const toDate = rawTo === "" ? null : rawTo;

  if (fromDate !== null && !isRealCalendarDate(fromDate)) {
    return failQuery("from must be a valid YYYY-MM-DD date");
  }
  if (toDate !== null && !isRealCalendarDate(toDate)) {
    return failQuery("to must be a valid YYYY-MM-DD date");
  }
  if ((fromDate === null) !== (toDate === null)) {
    return failQuery("from and to must both be provided or both omitted");
  }
  if (fromDate !== null && toDate !== null && fromDate > toDate) {
    return failQuery("from must be less than or equal to to");
  }

  const provider = rawProvider === "" ? "all" : rawProvider;
  if (!(REPORTING_OVERVIEW_PROVIDERS as readonly string[]).includes(provider)) {
    return failQuery("provider must be one of all, hrp_direct, hrp_ctv, vendor");
  }

  return {
    ok: true,
    value: {
      from_date: fromDate,
      to_date: toDate,
      provider: provider as ReportingOverviewProvider,
    },
  };
}

function projectStatusBalanceRow(raw: unknown): ReportingOverviewStatusBalance | null {
  if (!isRecord(raw) || !hasExactKeys(raw, BALANCE_ROW_KEYS)) return null;
  const opening_count = readNonNegInt(raw.opening_count);
  const new_episode_inflow_count = readNonNegInt(raw.new_episode_inflow_count);
  const transition_inflow_count = readNonNegInt(raw.transition_inflow_count);
  const outflow_count = readNonNegInt(raw.outflow_count);
  const net_change = readInt(raw.net_change);
  const closing_count = readNonNegInt(raw.closing_count);
  if (
    opening_count === null ||
    new_episode_inflow_count === null ||
    transition_inflow_count === null ||
    outflow_count === null ||
    net_change === null ||
    closing_count === null
  ) {
    return null;
  }
  if (opening_count + new_episode_inflow_count + transition_inflow_count - outflow_count !== closing_count) {
    return null;
  }
  return {
    opening_count,
    new_episode_inflow_count,
    transition_inflow_count,
    outflow_count,
    net_change,
    closing_count,
  };
}

function projectPeriodBalance(raw: unknown): ReportingOverviewPeriodBalance | null {
  if (!isRecord(raw) || typeof raw.applicable !== "boolean") return null;

  if (!raw.applicable) {
    if (!hasExactKeys(raw, BALANCE_INAPPLICABLE_KEYS)) return null;
    if (raw.reason !== "all_time" || raw.from_date !== null || raw.to_date !== null) return null;
    return { applicable: false, reason: "all_time", from_date: null, to_date: null };
  }

  if (!hasExactKeys(raw, BALANCE_APPLICABLE_KEYS) || raw.reason !== null) return null;
  const from_date = readIsoDate(raw.from_date);
  const to_date = readIsoDate(raw.to_date);
  const opening_as_of_date = readIsoDate(raw.opening_as_of_date);
  const closing_as_of_date = readIsoDate(raw.closing_as_of_date);
  const opening_eligible_total = readNonNegInt(raw.opening_eligible_total);
  const new_episode_total = readNonNegInt(raw.new_episode_total);
  const transition_inflow_total = readNonNegInt(raw.transition_inflow_total);
  const transition_outflow_total = readNonNegInt(raw.transition_outflow_total);
  const net_eligible_change = readInt(raw.net_eligible_change);
  const closing_eligible_total = readNonNegInt(raw.closing_eligible_total);
  if (
    !from_date ||
    !to_date ||
    !opening_as_of_date ||
    !closing_as_of_date ||
    opening_eligible_total === null ||
    new_episode_total === null ||
    transition_inflow_total === null ||
    transition_outflow_total === null ||
    net_eligible_change === null ||
    closing_eligible_total === null ||
    !isRecord(raw.by_status) ||
    !hasExactKeys(raw.by_status, BALANCE_STATUS_KEYS)
  ) {
    return null;
  }

  const on = projectStatusBalanceRow(raw.by_status.on);
  const unconfirmed = projectStatusBalanceRow(raw.by_status.unconfirmed);
  const off = projectStatusBalanceRow(raw.by_status.off);
  const unknown = projectStatusBalanceRow(raw.by_status.unknown);
  if (!on || !unconfirmed || !off || !unknown) return null;

  return {
    applicable: true,
    reason: null,
    from_date,
    to_date,
    opening_as_of_date,
    closing_as_of_date,
    opening_eligible_total,
    new_episode_total,
    transition_inflow_total,
    transition_outflow_total,
    net_eligible_change,
    closing_eligible_total,
    by_status: { on, unconfirmed, off, unknown },
  };
}

function projectArray<T>(raw: unknown, mapItem: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(raw)) return null;
  const out: T[] = [];
  for (const item of raw) {
    const projected = mapItem(item);
    if (projected === null) return null;
    out.push(projected);
  }
  return out;
}

/**
 * Strictly validates and projects the raw RPC payload into `ReportingOverviewData`.
 * Returns `null` (fail closed) on missing, extra, mistyped, or inconsistent fields.
 */
export function projectReportingOverviewData(raw: unknown): ReportingOverviewData | null {
  if (!isRecord(raw) || !hasExactKeys(raw, ROOT_KEYS)) return null;
  if (
    !isRecord(raw.meta) ||
    !hasExactKeys(raw.meta, META_KEYS) ||
    !isRecord(raw.kpi) ||
    !hasRequiredAndOptionalKeys(raw.kpi, KPI_KEYS, KPI_OPTIONAL_KEYS) ||
    !isRecord(raw.hiring_pace) ||
    !hasExactKeys(raw.hiring_pace, HIRING_PACE_KEYS) ||
    !isRecord(raw.breakdowns) ||
    !hasExactKeys(raw.breakdowns, BREAKDOWNS_KEYS)
  ) {
    return null;
  }

  const m = raw.meta;
  const as_of_date = readIsoDate(m.as_of_date);
  const from_date = readNullableIsoDate(m.from_date);
  const to_date = readNullableIsoDate(m.to_date);
  if (
    !as_of_date ||
    from_date === undefined ||
    to_date === undefined ||
    typeof m.is_period_filtered !== "boolean" ||
    !(REPORTING_OVERVIEW_PROVIDERS as readonly string[]).includes(String(m.provider)) ||
    !(REPORTING_OVERVIEW_AUDIENCE_KINDS as readonly string[]).includes(String(m.audience_kind)) ||
    !Array.isArray(m.granted_scopes) ||
    m.granted_scopes.length === 0
  ) {
    return null;
  }
  const granted_scopes: ReportingOverviewScope[] = [];
  const seenScopes = new Set<string>();
  for (const s of m.granted_scopes) {
    if (typeof s !== "string" || !(REPORTING_OVERVIEW_SCOPES as readonly string[]).includes(s) || seenScopes.has(s)) {
      return null;
    }
    seenScopes.add(s);
    granted_scopes.push(s as ReportingOverviewScope);
  }

  const k = raw.kpi;
  if (
    !isRecord(k.scope_counts) ||
    !hasExactKeys(k.scope_counts, SCOPE_COUNT_KEYS) ||
    !isRecord(k.retention_7d) ||
    !hasExactKeys(k.retention_7d, RETENTION_KEYS)
  ) {
    return null;
  }
  const scAll = readNullableNonNegInt(k.scope_counts.all);
  const scTeam = readNullableNonNegInt(k.scope_counts.team);
  const scManaged = readNullableNonNegInt(k.scope_counts.managed);
  const scRecruited = readNullableNonNegInt(k.scope_counts.recruited);
  const hired_in_period_count = readNonNegInt(k.hired_in_period_count);
  const eligible_episode_total = readNonNegInt(k.eligible_episode_total);
  const working_count = readNonNegInt(k.working_count);
  const waiting_count = readNonNegInt(k.waiting_count);
  const left_count = readNonNegInt(k.left_count);
  const unknown_count = readNonNegInt(k.unknown_count);
  const future_episode_count = readNonNegInt(k.future_episode_count);
  const working_rate_pct = readNullableNumber(k.working_rate_pct);
  const temporary_loan_active_count =
    k.temporary_loan_active_count === undefined
      ? undefined
      : readNonNegInt(k.temporary_loan_active_count);
  const temporary_loan_hired_count =
    k.temporary_loan_hired_count === undefined
      ? undefined
      : readNonNegInt(k.temporary_loan_hired_count);
  const hrp_direct_self_count =
    k.hrp_direct_self_count === undefined ? undefined : readNonNegInt(k.hrp_direct_self_count);
  const hrp_direct_ads_count =
    k.hrp_direct_ads_count === undefined ? undefined : readNonNegInt(k.hrp_direct_ads_count);
  const ads_zalo_oa_count =
    k.ads_zalo_oa_count === undefined ? undefined : readNonNegInt(k.ads_zalo_oa_count);
  const ads_facebook_count =
    k.ads_facebook_count === undefined ? undefined : readNonNegInt(k.ads_facebook_count);
  const r = k.retention_7d;
  const cohort_episode_total = readNonNegInt(r.cohort_episode_total);
  const matured_count = readNonNegInt(r.matured_count);
  const immature_count = readNonNegInt(r.immature_count);
  const retained_count = readNonNegInt(r.retained_count);
  const exited_count = readNonNegInt(r.exited_count);
  const rate_pct = readNullableNumber(r.rate_pct);
  if (
    scAll === undefined ||
    scTeam === undefined ||
    scManaged === undefined ||
    scRecruited === undefined ||
    hired_in_period_count === null ||
    eligible_episode_total === null ||
    working_count === null ||
    waiting_count === null ||
    left_count === null ||
    unknown_count === null ||
    future_episode_count === null ||
    working_rate_pct === undefined ||
    temporary_loan_active_count === null ||
    temporary_loan_hired_count === null ||
    hrp_direct_self_count === null ||
    hrp_direct_ads_count === null ||
    ads_zalo_oa_count === null ||
    ads_facebook_count === null ||
    r.checkpoint_days !== 7 ||
    cohort_episode_total === null ||
    matured_count === null ||
    immature_count === null ||
    retained_count === null ||
    exited_count === null ||
    rate_pct === undefined
  ) {
    return null;
  }

  if (
    working_count + waiting_count + left_count + unknown_count !== eligible_episode_total ||
    matured_count + immature_count !== cohort_episode_total ||
    retained_count + exited_count !== matured_count
  ) {
    return null;
  }

  const period_balance = projectPeriodBalance(raw.period_balance);
  if (!period_balance || period_balance.applicable !== m.is_period_filtered) return null;

  const hp = raw.hiring_pace;
  const total_hired = readNonNegInt(hp.total_hired);
  const period_days = readNullableNonNegInt(hp.period_days);
  const active_days_count = readNonNegInt(hp.active_days_count);
  const avg_daily_count = readNullableNumber(hp.avg_daily_count);
  const peak_daily_count = readNonNegInt(hp.peak_daily_count);
  const peak_date = readNullableIsoDate(hp.peak_date);
  const daily_series = projectArray(hp.daily_series, (item) => {
    if (!isRecord(item) || !hasExactKeys(item, DAILY_SERIES_KEYS)) return null;
    const date = readIsoDate(item.date);
    const count = readNonNegInt(item.count);
    return date && count !== null ? { date, count } : null;
  });
  if (
    total_hired === null ||
    total_hired !== hired_in_period_count ||
    period_days === undefined ||
    active_days_count === null ||
    avg_daily_count === undefined ||
    peak_daily_count === null ||
    peak_date === undefined ||
    !daily_series
  ) {
    return null;
  }

  const b = raw.breakdowns;
  const by_channel = projectArray(b.by_channel, (item) => {
    if (!isRecord(item) || !hasRequiredAndOptionalKeys(item, CHANNEL_ROW_KEYS, CHANNEL_ROW_OPTIONAL_KEYS)) {
      return null;
    }
    const key = typeof item.key === "string" && CHANNEL_KEYS.has(item.key)
      ? (item.key as "hrp_direct" | "hrp_ctv" | "vendor")
      : null;
    const display = readNonEmptyString(item.display);
    const count = readNonNegInt(item.count);
    const share_pct = readNullableNumber(item.share_pct);
    const self_count = item.self_count === undefined ? undefined : readNonNegInt(item.self_count);
    const ads_count = item.ads_count === undefined ? undefined : readNonNegInt(item.ads_count);
    const ads_zalo_oa_count =
      item.ads_zalo_oa_count === undefined ? undefined : readNonNegInt(item.ads_zalo_oa_count);
    const ads_facebook_count =
      item.ads_facebook_count === undefined ? undefined : readNonNegInt(item.ads_facebook_count);
    if (
      !key ||
      !display ||
      count === null ||
      share_pct === undefined ||
      self_count === null ||
      ads_count === null ||
      ads_zalo_oa_count === null ||
      ads_facebook_count === null
    ) {
      return null;
    }
    return {
      key,
      display,
      count,
      share_pct,
      ...(self_count !== undefined ? { self_count } : {}),
      ...(ads_count !== undefined ? { ads_count } : {}),
      ...(ads_zalo_oa_count !== undefined ? { ads_zalo_oa_count } : {}),
      ...(ads_facebook_count !== undefined ? { ads_facebook_count } : {}),
    };
  });
  const by_project = projectArray(b.by_project, (item) => {
    if (!isRecord(item) || !hasExactKeys(item, PROJECT_ROW_KEYS)) return null;
    const project_id = readNonEmptyString(item.project_id);
    const key = readNonEmptyString(item.key);
    const display = readNonEmptyString(item.display);
    const count = readNonNegInt(item.count);
    const share_pct = readNullableNumber(item.share_pct);
    return project_id && key && display && count !== null && share_pct !== undefined
      ? { project_id, key, display, count, share_pct }
      : null;
  });
  const by_team = projectArray(b.by_team, (item) => {
    if (!isRecord(item) || !hasExactKeys(item, TEAM_ROW_KEYS)) return null;
    const team_id = item.team_id === null ? null : readNonEmptyString(item.team_id);
    const key = readNonEmptyString(item.key);
    const display = readNonEmptyString(item.display);
    const active = item.active === null || typeof item.active === "boolean" ? item.active : undefined;
    const count = readNonNegInt(item.count);
    const share_pct = readNullableNumber(item.share_pct);
    return team_id !== null || item.team_id === null
      ? key && display && active !== undefined && count !== null && share_pct !== undefined
        ? { team_id, key, display, active, count, share_pct }
        : null
      : null;
  });
  const by_recruiter = projectArray(b.by_recruiter, (item) => {
    if (!isRecord(item) || !hasExactKeys(item, RECRUITER_ROW_KEYS)) return null;
    const recruiter_id = readNonEmptyString(item.recruiter_id);
    const key = readNonEmptyString(item.key);
    const display = readNonEmptyString(item.display);
    const count = readNonNegInt(item.count);
    const share_pct = readNullableNumber(item.share_pct);
    return recruiter_id && key && display && count !== null && share_pct !== undefined
      ? { recruiter_id, key, display, count, share_pct }
      : null;
  });
  const by_employment = projectArray(b.by_employment, (item) => {
    if (!isRecord(item) || !hasExactKeys(item, EMPLOYMENT_ROW_KEYS)) return null;
    const key = readNonEmptyString(item.key);
    const display = readNonEmptyString(item.display);
    const count = readNonNegInt(item.count);
    const share_pct = readNullableNumber(item.share_pct);
    return key && display && count !== null && share_pct !== undefined
      ? { key, display, count, share_pct }
      : null;
  });

  if (!by_channel || !by_project || !by_team || !by_recruiter || !by_employment) return null;

  return {
    meta: {
      as_of_date,
      from_date,
      to_date,
      is_period_filtered: m.is_period_filtered,
      provider: m.provider as ReportingOverviewProvider,
      audience_kind: m.audience_kind as ReportingOverviewAudienceKind,
      granted_scopes,
    },
    kpi: {
      hired_in_period_count,
      scope_counts: { all: scAll, team: scTeam, managed: scManaged, recruited: scRecruited },
      eligible_episode_total,
      working_count,
      waiting_count,
      left_count,
      unknown_count,
      future_episode_count,
      working_rate_pct,
      retention_7d: {
        checkpoint_days: 7,
        cohort_episode_total,
        matured_count,
        immature_count,
        retained_count,
        exited_count,
        rate_pct,
      },
      ...(temporary_loan_active_count !== undefined
        ? { temporary_loan_active_count }
        : {}),
      ...(temporary_loan_hired_count !== undefined
        ? { temporary_loan_hired_count }
        : {}),
      ...(hrp_direct_self_count !== undefined ? { hrp_direct_self_count } : {}),
      ...(hrp_direct_ads_count !== undefined ? { hrp_direct_ads_count } : {}),
      ...(ads_zalo_oa_count !== undefined ? { ads_zalo_oa_count } : {}),
      ...(ads_facebook_count !== undefined ? { ads_facebook_count } : {}),
    },
    period_balance,
    hiring_pace: {
      total_hired,
      period_days,
      active_days_count,
      avg_daily_count,
      peak_daily_count,
      peak_date,
      daily_series,
    },
    breakdowns: {
      by_channel,
      by_project,
      by_team,
      by_recruiter,
      by_employment,
    },
  };
}
