import { z } from "zod";

export const KPI_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const KPI_ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
export const KPI_YEAR_MONTH_REGEX = /^\d{4}-\d{2}(?:-\d{2})?$/;
export const KPI_HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;

export const kpiUuidSchema = z.string().regex(KPI_UUID_REGEX, "Invalid UUID");
export const kpiIsoDateSchema = z.string().regex(KPI_ISO_DATE_REGEX, "Invalid ISO date (YYYY-MM-DD)");

export type TelesaleKpiErrorCode =
  | "UNAUTHENTICATED"
  | "ACTOR_NOT_AVAILABLE"
  | "CSRF_REJECTED"
  | "CLIENT_AUTHORITY_FIELD_FORBIDDEN"
  | "INVALID_JSON"
  | "PAYLOAD_TOO_LARGE"
  | "VALIDATION_ERROR"
  | "KPI_FORBIDDEN"
  | "KPI_POLICY_FORBIDDEN"
  | "KPI_TARGET_USER_NOT_FOUND"
  | "KPI_SNAPSHOT_NOT_FOUND"
  | "POST_HIRE_TASK_NOT_FOUND"
  | "POST_HIRE_TASK_NOT_PENDING"
  | "KPI_PERIOD_LOCKED"
  | "KPI_SNAPSHOT_ALREADY_APPROVED"
  | "KPI_MUST_LOCK_BEFORE_APPROVE"
  | "VERSION_CONFLICT"
  | "CRON_NOT_CONFIGURED"
  | "UNAUTHORIZED"
  | "DIRECT_ENTRY_DISABLED"
  | "KPI_UNAVAILABLE";

export function telesaleKpiHttpStatusForError(code: TelesaleKpiErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
    case "UNAUTHORIZED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "CSRF_REJECTED":
    case "KPI_FORBIDDEN":
    case "KPI_POLICY_FORBIDDEN":
      return 403;
    case "KPI_TARGET_USER_NOT_FOUND":
    case "KPI_SNAPSHOT_NOT_FOUND":
    case "POST_HIRE_TASK_NOT_FOUND":
      return 404;
    case "POST_HIRE_TASK_NOT_PENDING":
    case "KPI_PERIOD_LOCKED":
    case "KPI_SNAPSHOT_ALREADY_APPROVED":
    case "KPI_MUST_LOCK_BEFORE_APPROVE":
    case "VERSION_CONFLICT":
      return 409;
    case "PAYLOAD_TOO_LARGE":
      return 413;
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "INVALID_JSON":
    case "VALIDATION_ERROR":
      return 400;
    case "DIRECT_ENTRY_DISABLED":
    case "CRON_NOT_CONFIGURED":
      return 503;
    case "KPI_UNAVAILABLE":
    default:
      return 500;
  }
}

export type ParseOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: TelesaleKpiErrorCode };

export function normalizePeriodMonthParam(raw: string | null | undefined): string | null | undefined {
  if (raw === null || raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (!KPI_YEAR_MONTH_REGEX.test(trimmed)) return null;
  if (trimmed.length === 7) return `${trimmed}-01`;
  return `${trimmed.slice(0, 7)}-01`;
}

export const listMonthlyQuerySchema = z.object({
  period_month: z.string().regex(KPI_ISO_DATE_REGEX).optional(),
  target_app_user_id: kpiUuidSchema.optional(),
});

export type ListMonthlyQuery = z.infer<typeof listMonthlyQuerySchema>;

export function parseListMonthlyQuery(searchParams: URLSearchParams): ParseOutcome<ListMonthlyQuery> {
  const rawMonth = searchParams.get("period_month");
  const normalizedMonth = normalizePeriodMonthParam(rawMonth);
  if (normalizedMonth === null) {
    return { ok: false, code: "VALIDATION_ERROR" };
  }
  const rawTarget = searchParams.get("target_app_user_id")?.trim() || undefined;
  const parsed = listMonthlyQuerySchema.safeParse({
    period_month: normalizedMonth,
    target_app_user_id: rawTarget,
  });
  if (!parsed.success) return { ok: false, code: "VALIDATION_ERROR" };
  return { ok: true, data: parsed.data };
}

export const getDailyDetailQuerySchema = z.object({
  business_date: kpiIsoDateSchema,
  target_app_user_id: kpiUuidSchema.optional(),
});

export type GetDailyDetailQuery = z.infer<typeof getDailyDetailQuerySchema>;

export function parseGetDailyDetailQuery(
  searchParams: URLSearchParams,
): ParseOutcome<GetDailyDetailQuery> {
  const parsed = getDailyDetailQuerySchema.safeParse({
    business_date: searchParams.get("business_date")?.trim() ?? "",
    target_app_user_id: searchParams.get("target_app_user_id")?.trim() || undefined,
  });
  if (!parsed.success) return { ok: false, code: "VALIDATION_ERROR" };
  return { ok: true, data: parsed.data };
}

export const getQuarterlyAnnualQuerySchema = z.object({
  year: z.coerce.number().int().min(2024).max(2100).optional(),
  quarter: z.coerce.number().int().min(1).max(4).optional(),
  target_app_user_id: kpiUuidSchema.optional(),
});

export type GetQuarterlyAnnualQuery = z.infer<typeof getQuarterlyAnnualQuerySchema>;

export function parseGetQuarterlyAnnualQuery(
  searchParams: URLSearchParams,
): ParseOutcome<GetQuarterlyAnnualQuery> {
  const rawYear = searchParams.get("year")?.trim();
  const rawQuarter = searchParams.get("quarter")?.trim();
  const parsed = getQuarterlyAnnualQuerySchema.safeParse({
    year: rawYear ? Number(rawYear) : undefined,
    quarter: rawQuarter ? Number(rawQuarter) : undefined,
    target_app_user_id: searchParams.get("target_app_user_id")?.trim() || undefined,
  });
  if (!parsed.success) return { ok: false, code: "VALIDATION_ERROR" };
  return { ok: true, data: parsed.data };
}

export const createPolicyVersionBodySchema = z
  .object({
    policy: z
      .object({
        rollout_stage: z
          .enum(["SHADOW_TRIAL", "PARALLEL_PAYROLL", "SEMI_AUTO_LOCK", "FULL_AUTO_PAYROLL"])
          .optional(),
        lead_handling_mode: z.enum(["PROPORTIONAL", "ALL_OR_NOTHING"]).optional(),
        labor_tier_calc_mode: z.enum(["FLAT_ALL", "PROGRESSIVE"]).optional(),
        interview_confirm_deadline_vn: z.string().regex(KPI_HHMM_REGEX).optional(),
        attendance_checkin_deadline_vn: z.string().regex(KPI_HHMM_REGEX).optional(),
        attendance_checkout_min_vn: z.string().regex(KPI_HHMM_REGEX).optional(),
        default_min_workdays_for_kpi: z.number().int().min(1).max(31).optional(),
        standard_monthly_workdays: z.number().int().min(20).max(31).optional(),
        discipline_penalty_per_incident: z.number().min(0).max(100).optional(),
        weights_json: z.record(z.string(), z.number().min(0).max(100)).optional(),
        conversion_rate_tiers_json: z
          .array(z.object({ min_rate: z.number().min(0).max(1), points: z.number().min(0).max(100) }))
          .optional(),
        daily_hire_bonus_tiers_json: z
          .array(
            z.object({
              min_hires_exclusive: z.number().int().min(0),
              bonus_vnd: z.number().int().min(0),
              bonus_points: z.number().min(0).max(100),
            }),
          )
          .optional(),
        labor_commission_tiers_json: z
          .array(
            z.object({
              tier: z.number().int().min(1),
              min_workers: z.number().int().min(0),
              max_workers: z.number().int().min(0).nullable(),
              rate_vnd: z.number().int().min(0),
            }),
          )
          .optional(),
        work_kpi_grade_tiers_json: z.array(z.record(z.string(), z.unknown())).optional(),
        base_salary_tiers_json: z.array(z.record(z.string(), z.unknown())).optional(),
        thirteenth_month_tiers_json: z.array(z.record(z.string(), z.unknown())).optional(),
        allowance_defaults_json: z.record(z.string(), z.number().min(0)).optional(),
      })
      .strict(),
    change_note: z.string().trim().max(1000).optional(),
  })
  .strict();

export type CreatePolicyVersionInput = z.infer<typeof createPolicyVersionBodySchema>;

export function parseCreatePolicyVersionBody(body: unknown): ParseOutcome<CreatePolicyVersionInput> {
  const parsed = createPolicyVersionBodySchema.safeParse(body);
  if (!parsed.success) return { ok: false, code: "VALIDATION_ERROR" };
  return { ok: true, data: parsed.data };
}

export const upsertCompensationProfileBodySchema = z
  .object({
    target_app_user_id: kpiUuidSchema,
    salary_level: z.number().int().min(1).max(8),
    base_salary_vnd: z.number().int().min(0).max(500_000_000),
    effective_from: kpiIsoDateSchema,
    allowances: z
      .object({
        attendance_bonus_vnd: z.number().int().min(0).optional(),
        transport_allowance_vnd: z.number().int().min(0).optional(),
        housing_allowance_vnd: z.number().int().min(0).optional(),
        meal_per_day_vnd: z.number().int().min(0).optional(),
        seniority_per_year_vnd: z.number().int().min(0).optional(),
      })
      .strict()
      .optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();

export type UpsertCompensationProfileInput = z.infer<typeof upsertCompensationProfileBodySchema>;

export function parseUpsertCompensationProfileBody(
  body: unknown,
): ParseOutcome<UpsertCompensationProfileInput> {
  const parsed = upsertCompensationProfileBodySchema.safeParse(body);
  if (!parsed.success) return { ok: false, code: "VALIDATION_ERROR" };
  return { ok: true, data: parsed.data };
}

export const recomputePeriodBodySchema = z
  .object({
    period_month: z.string().regex(KPI_YEAR_MONTH_REGEX).optional(),
    as_of_date: kpiIsoDateSchema.optional(),
    target_app_user_id: kpiUuidSchema.optional(),
  })
  .strict();

export type RecomputePeriodInput = {
  period_month?: string;
  as_of_date?: string;
  target_app_user_id?: string;
};

export function parseRecomputePeriodBody(body: unknown): ParseOutcome<RecomputePeriodInput> {
  const parsed = recomputePeriodBodySchema.safeParse(body ?? {});
  if (!parsed.success) return { ok: false, code: "VALIDATION_ERROR" };
  const normalizedMonth = normalizePeriodMonthParam(parsed.data.period_month);
  if (normalizedMonth === null) return { ok: false, code: "VALIDATION_ERROR" };
  return {
    ok: true,
    data: {
      period_month: normalizedMonth,
      as_of_date: parsed.data.as_of_date,
      target_app_user_id: parsed.data.target_app_user_id,
    },
  };
}

export const recordAdjustmentBodySchema = z
  .object({
    target_app_user_id: kpiUuidSchema,
    period_month: z.string().regex(KPI_YEAR_MONTH_REGEX),
    business_date: kpiIsoDateSchema.nullable().optional(),
    adjustment_kind: z.enum([
      "DISCIPLINE_PENALTY",
      "MANUAL_SCORE_DELTA",
      "BONUS_FORFEITED_VIOLATION",
      "BONUS_FORFEIT_REVERSAL",
    ]),
    points_delta: z.number().min(-100).max(100).optional(),
    violation_clause: z
      .enum([
        "CLAUSE_A_ETHICS_HARM",
        "CLAUSE_B_CONFLICT_INTEREST",
        "CLAUSE_C_NDA_NONCOMPETE",
        "CLAUSE_D_ABUSE_AUTHORITY",
      ])
      .nullable()
      .optional(),
    reason: z.string().trim().min(3).max(1000),
    reference_code: z.string().trim().max(120).nullable().optional(),
  })
  .strict();

export type RecordAdjustmentInput = {
  target_app_user_id: string;
  period_month: string;
  business_date: string | null;
  adjustment_kind:
    | "DISCIPLINE_PENALTY"
    | "MANUAL_SCORE_DELTA"
    | "BONUS_FORFEITED_VIOLATION"
    | "BONUS_FORFEIT_REVERSAL";
  points_delta: number;
  violation_clause:
    | "CLAUSE_A_ETHICS_HARM"
    | "CLAUSE_B_CONFLICT_INTEREST"
    | "CLAUSE_C_NDA_NONCOMPETE"
    | "CLAUSE_D_ABUSE_AUTHORITY"
    | null;
  reason: string;
  reference_code: string | null;
};

export function parseRecordAdjustmentBody(body: unknown): ParseOutcome<RecordAdjustmentInput> {
  const parsed = recordAdjustmentBodySchema.safeParse(body);
  if (!parsed.success) return { ok: false, code: "VALIDATION_ERROR" };
  const normalizedMonth = normalizePeriodMonthParam(parsed.data.period_month);
  if (!normalizedMonth) return { ok: false, code: "VALIDATION_ERROR" };
  if (
    parsed.data.adjustment_kind === "BONUS_FORFEITED_VIOLATION" &&
    !parsed.data.violation_clause
  ) {
    return { ok: false, code: "VALIDATION_ERROR" };
  }
  return {
    ok: true,
    data: {
      target_app_user_id: parsed.data.target_app_user_id,
      period_month: normalizedMonth,
      business_date: parsed.data.business_date ?? null,
      adjustment_kind: parsed.data.adjustment_kind,
      points_delta: parsed.data.points_delta ?? (parsed.data.adjustment_kind === "DISCIPLINE_PENALTY" ? -5 : 0),
      violation_clause: parsed.data.violation_clause ?? null,
      reason: parsed.data.reason,
      reference_code: parsed.data.reference_code ?? null,
    },
  };
}

export const transitionMonthStatusBodySchema = z
  .object({
    target_app_user_id: kpiUuidSchema,
    period_month: z.string().regex(KPI_YEAR_MONTH_REGEX),
    next_status: z.enum(["OPEN", "LOCKED", "APPROVED"]),
    approval_request_id: kpiUuidSchema.nullable().optional(),
  })
  .strict();

export type TransitionMonthStatusInput = {
  target_app_user_id: string;
  period_month: string;
  next_status: "OPEN" | "LOCKED" | "APPROVED";
  approval_request_id: string | null;
};

export function parseTransitionMonthStatusBody(
  body: unknown,
): ParseOutcome<TransitionMonthStatusInput> {
  const parsed = transitionMonthStatusBodySchema.safeParse(body);
  if (!parsed.success) return { ok: false, code: "VALIDATION_ERROR" };
  const normalizedMonth = normalizePeriodMonthParam(parsed.data.period_month);
  if (!normalizedMonth) return { ok: false, code: "VALIDATION_ERROR" };
  return {
    ok: true,
    data: {
      target_app_user_id: parsed.data.target_app_user_id,
      period_month: normalizedMonth,
      next_status: parsed.data.next_status,
      approval_request_id: parsed.data.approval_request_id ?? null,
    },
  };
}

export const listPostHireTasksQuerySchema = z.object({
  assignee_app_user_id: kpiUuidSchema.optional(),
  status: z.enum(["ALL", "PENDING", "COMPLETED", "OVERDUE_COMPLETED", "AUTO_CANCELLED"]).default("ALL"),
  due_from: kpiIsoDateSchema.optional(),
  due_to: kpiIsoDateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export type ListPostHireTasksQuery = z.infer<typeof listPostHireTasksQuerySchema>;

export function parseListPostHireTasksQuery(
  searchParams: URLSearchParams,
): ParseOutcome<ListPostHireTasksQuery> {
  const rawLimit = searchParams.get("limit")?.trim();
  const parsed = listPostHireTasksQuerySchema.safeParse({
    assignee_app_user_id: searchParams.get("assignee_app_user_id")?.trim() || undefined,
    status: (searchParams.get("status")?.trim().toUpperCase() || "ALL"),
    due_from: searchParams.get("due_from")?.trim() || undefined,
    due_to: searchParams.get("due_to")?.trim() || undefined,
    limit: rawLimit ? Number(rawLimit) : 100,
  });
  if (!parsed.success) return { ok: false, code: "VALIDATION_ERROR" };
  return { ok: true, data: parsed.data };
}

export const completePostHireTaskBodySchema = z
  .object({
    worker_health: z.enum(["STABLE", "AT_RISK", "ISSUE", "LEFT_JOB"]),
    review_rating: z.number().int().min(1).max(5).nullable().optional(),
    checkin_note: z.string().trim().max(1000).nullable().optional(),
    expected_version: z.number().int().min(1).optional(),
  })
  .strict();

export type CompletePostHireTaskInput = z.infer<typeof completePostHireTaskBodySchema>;

export function parseCompletePostHireTaskBody(
  body: unknown,
): ParseOutcome<CompletePostHireTaskInput> {
  const parsed = completePostHireTaskBodySchema.safeParse(body);
  if (!parsed.success) return { ok: false, code: "VALIDATION_ERROR" };
  return { ok: true, data: parsed.data };
}

export const getInterviewConfirmationQuerySchema = z.object({
  business_date: kpiIsoDateSchema.optional(),
  target_app_user_id: kpiUuidSchema.optional(),
});

export type GetInterviewConfirmationQuery = z.infer<typeof getInterviewConfirmationQuerySchema>;

export function parseGetInterviewConfirmationQuery(
  searchParams: URLSearchParams,
): ParseOutcome<GetInterviewConfirmationQuery> {
  const parsed = getInterviewConfirmationQuerySchema.safeParse({
    business_date: searchParams.get("business_date")?.trim() || undefined,
    target_app_user_id: searchParams.get("target_app_user_id")?.trim() || undefined,
  });
  if (!parsed.success) return { ok: false, code: "VALIDATION_ERROR" };
  return { ok: true, data: parsed.data };
}

export const submitInterviewConfirmationBodySchema = z
  .object({
    business_date: kpiIsoDateSchema.optional(),
    confirmed_appointment_ids: z.array(kpiUuidSchema).max(200).default([]),
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

export type SubmitInterviewConfirmationInput = z.infer<typeof submitInterviewConfirmationBodySchema>;

export function parseSubmitInterviewConfirmationBody(
  body: unknown,
): ParseOutcome<SubmitInterviewConfirmationInput> {
  const parsed = submitInterviewConfirmationBodySchema.safeParse(body ?? {});
  if (!parsed.success) return { ok: false, code: "VALIDATION_ERROR" };
  return { ok: true, data: parsed.data };
}

export const cronRecomputeBodySchema = z
  .object({
    business_date: kpiIsoDateSchema.optional(),
  })
  .strict();

export type CronRecomputeInput = z.infer<typeof cronRecomputeBodySchema>;

export function parseCronRecomputeBody(body: unknown): ParseOutcome<CronRecomputeInput> {
  const parsed = cronRecomputeBodySchema.safeParse(body ?? {});
  if (!parsed.success) return { ok: false, code: "VALIDATION_ERROR" };
  return { ok: true, data: parsed.data };
}
