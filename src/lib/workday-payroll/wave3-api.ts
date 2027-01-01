import "server-only";

import { createHash, randomUUID } from "node:crypto";
import type { OrgBrandingIdentity } from "../appearance/contract.ts";
import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  buildBankPayoutOrderDownloadHeaders,
  buildBankPayoutOrderFilename,
  buildBankPayoutOrderXlsx,
} from "./bank-payout-order-xlsx.ts";
import {
  buildCanonicalPayrollTemplateV2DownloadHeaders,
  buildCanonicalPayrollTemplateV2Filename,
  buildCanonicalPayrollTemplateV2Xlsx,
  CANONICAL_PAYROLL_TEMPLATE_V2_MAX_BYTES,
  parseCanonicalPayrollTemplateV2Xlsx,
} from "./canonical-payroll-template-v2-xlsx.ts";
import {
  ADVANCE_RECOVERY_DISPOSITIONS,
  NEGATIVE_CARRYOVER_DISPOSITIONS,
  normalizePayrollAliasKey,
  PAYROLL_DEDUCTION_ITEM_TYPES,
  PAYROLL_DEDUCTION_ROUTING_TARGETS,
  workdayErrorMessage,
  workdayHttpStatusForError,
  type AdvanceRecoveryDisposition,
  type NegativeCarryoverDisposition,
  type PayrollDeductionItemType,
  type PayrollDeductionRoutingTarget,
  type WorkdayErrorCode,
  type WorkdayPayslipBatch,
} from "./contract.ts";
import {
  WorkdayStorageError,
  type WorkdayPayrollStorage,
} from "./r2-storage.ts";
import type {
  UpsertDeductionItemInput,
  WorkdayActorRef,
  WorkdayPayrollRepository,
} from "./repository.ts";
import {
  buildVendorSettlementDownloadHeaders,
  buildVendorSettlementFilename,
  buildVendorSettlementXlsx,
} from "./vendor-settlement-xlsx.ts";

const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MULTIPART_OVERHEAD_BYTES = 256 * 1024;
const PERIOD_MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const NOTE_CONTROL_CHAR_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

const DISALLOWED_AUTHORITY_HEADERS = [
  "x-app-user-id",
  "x-actor-id",
  "x-auth-subject",
  "x-user-id",
  "x-capabilities",
  "x-scope",
  "x-authority-source",
  "x-department-id",
  "x-department-key",
  "x-approver-id",
] as const;

export type Wave3PayrollApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: WorkdayPayrollRepository;
  storage?: WorkdayPayrollStorage;
  resolveBranding?(): Promise<Partial<OrgBrandingIdentity> | null>;
};

function wave3Error(
  code: WorkdayErrorCode,
  extra?: Record<string, unknown>,
): Response {
  return noStoreJson(
    {
      ok: false,
      code,
      message: workdayErrorMessage(code),
      ...(extra ?? {}),
    },
    workdayHttpStatusForError(code),
  );
}

function wave3Ok<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
}

function sanitizeBatch(batch: WorkdayPayslipBatch): WorkdayPayslipBatch {
  const clone = { ...batch } as Record<string, unknown>;
  delete clone.r2_object_key;
  delete clone.payment_evidence_r2_key;
  return clone as WorkdayPayslipBatch;
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  return DISALLOWED_AUTHORITY_HEADERS.some((h) => request.headers.get(h) !== null);
}

function parseUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

async function resolveActor(
  request: Request,
  dependencies: Wave3PayrollApiDependencies,
): Promise<{ ok: true; actor: WorkdayActorRef } | { ok: false; response: Response }> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return { ok: false, response: wave3Error("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
  }

  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: wave3Error("WORKDAY_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? wave3Error("UNAUTHENTICATED")
          : wave3Error("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled !== true ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return { ok: false, response: wave3Error("ACTOR_NOT_AVAILABLE") };
  }
  if (actor.partner_account != null || actor.worker_account != null) {
    return { ok: false, response: wave3Error("WORKDAY_FORBIDDEN") };
  }

  return {
    ok: true,
    actor: {
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
    },
  };
}

async function parseJsonBody(
  request: Request,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
  const rawBytes = await readBoundedMultipartBody(request, MAX_JSON_BYTES);
  if (!rawBytes.ok) {
    return { ok: false, response: wave3Error("BODY_INVALID") };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(rawBytes.bytes)) as unknown;
  } catch {
    return { ok: false, response: wave3Error("BODY_INVALID") };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, response: wave3Error("BODY_INVALID") };
  }
  try {
    if (!validateClientBusinessPayload(parsed).ok) {
      return { ok: false, response: wave3Error("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
    }
  } catch {
    return { ok: false, response: wave3Error("WORKDAY_INVALID_INPUT") };
  }
  return { ok: true, body: parsed as Record<string, unknown> };
}

function safeFilename(rawName: string, fallbackExt: string): string {
  const cleaned = rawName
    .replace(/[\x00-\x1F\x7F"\\/;]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || `bang_luong_chuan_v2.${fallbackExt}`).slice(0, 180);
}

function cleanOptionalNote(raw: unknown, maxLen = 500): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string" || NOTE_CONTROL_CHAR_PATTERN.test(raw)) {
    return { ok: false };
  }
  const trimmed = raw.trim();
  if (trimmed.length > maxLen) return { ok: false };
  return { ok: true, value: trimmed || null };
}

// ---------------------------------------------------------------------------
// 1. GET /api/workday-payroll/unified-ledger
// ---------------------------------------------------------------------------

export async function handleGetUnifiedLedgerFrame(
  request: Request,
  dependencies: Wave3PayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return wave3Error("WORKDAY_INVALID_QUERY");

  const allowed = new Set(["project_pay_period_id"]);
  const seen = new Set<string>();
  for (const k of url.searchParams.keys()) {
    if (!allowed.has(k) || seen.has(k)) return wave3Error("WORKDAY_INVALID_QUERY");
    seen.add(k);
  }
  const projectPayPeriodId = url.searchParams.get("project_pay_period_id")?.trim() ?? "";
  if (!isUuid(projectPayPeriodId)) return wave3Error("WORKDAY_INVALID_QUERY");

  if (!dependencies.repository.getUnifiedLedgerFrameV2) {
    return wave3Error("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.getUnifiedLedgerFrameV2({
    ...actorRes.actor,
    project_pay_period_id: projectPayPeriodId,
  });
  if (!res.ok) return wave3Error(res.code);
  return wave3Ok(res.data);
}

// ---------------------------------------------------------------------------
// 2. GET /api/workday-payroll/unified-ledger/template-v2
// ---------------------------------------------------------------------------

export async function handleDownloadCanonicalTemplateV2(
  request: Request,
  dependencies: Wave3PayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return wave3Error("WORKDAY_INVALID_QUERY");

  const allowed = new Set(["project_pay_period_id"]);
  const seen = new Set<string>();
  for (const k of url.searchParams.keys()) {
    if (!allowed.has(k) || seen.has(k)) return wave3Error("WORKDAY_INVALID_QUERY");
    seen.add(k);
  }
  const projectPayPeriodId = url.searchParams.get("project_pay_period_id")?.trim() ?? "";
  if (!isUuid(projectPayPeriodId)) return wave3Error("WORKDAY_INVALID_QUERY");

  if (!dependencies.repository.getUnifiedLedgerFrameV2) {
    return wave3Error("WORKDAY_UNAVAILABLE");
  }

  const frameRes = await dependencies.repository.getUnifiedLedgerFrameV2({
    ...actorRes.actor,
    project_pay_period_id: projectPayPeriodId,
  });
  if (!frameRes.ok) return wave3Error(frameRes.code);

  const branding = dependencies.resolveBranding
    ? await dependencies.resolveBranding().catch(() => null)
    : null;

  const frame = frameRes.data;
  const bytes = await buildCanonicalPayrollTemplateV2Xlsx(
    {
      project_id: frame.project_pay_period.project_id,
      project_name: frame.project_pay_period.project_name,
      labor_track: frame.project_pay_period.labor_track,
      period_month: frame.project_pay_period.period_month,
      period_label: frame.period.label,
      cycle_start_date: frame.project_pay_period.cycle_start_date,
      cycle_end_date: frame.project_pay_period.cycle_end_date,
      rows: frame.rows.map((r) => ({
        stt: r.row_index,
        worker_id: r.worker_id,
        worker_entry_id: r.worker_entry_id,
        worker_code: r.worker_code,
        employee_code: r.factory_employee_code || r.employee_code,
        worker_name: r.full_name,
        recruiter_name: r.recruiter_name,
        provider_type: r.provider_type,
        vendor_id: r.vendor_id,
        vendor_name: r.vendor_name,
        join_date: r.hire_date,
        leave_date: r.leave_date,
        bank_account_number: r.bank_account_number,
        bank_name: r.bank_name,
        bcc_total_hours: r.bcc_total_hours ?? 0,
        carryover_prev_hours: 0,
        base_and_shift_salary_vnd: 0,
        allowance_bonus_vnd: 0,
        advance_deduction_vnd: Number(r.system_advance_deduction_vnd) || 0,
        system_advance_deduction_vnd: Number(r.system_advance_deduction_vnd) || 0,
        weekly_paid_w1_vnd: Number(r.weekly_paid_w1_vnd) || 0,
        weekly_paid_w2_vnd: Number(r.weekly_paid_w2_vnd) || 0,
        weekly_paid_w3_vnd: Number(r.weekly_paid_w3_vnd) || 0,
        weekly_paid_w4_vnd: Number(r.weekly_paid_w4_vnd) || 0,
        weekly_paid_w5_vnd: Number(r.weekly_paid_w5_vnd) || 0,
        uniform_gear_deduction_vnd: Number(r.uniform_gear_deduction_vnd) || 0,
        late_penalty_deduction_vnd: Number(r.late_penalty_deduction_vnd) || 0,
        prev_negative_carryover_vnd: Number(r.prev_negative_carryover_vnd) || 0,
        overpaid_weekly_warning: r.overpaid_weekly_warning,
        weekly_vs_bcc_diff_hours: r.weekly_vs_bcc_diff_hours,
      })),
    },
    branding,
  );

  const filename = buildCanonicalPayrollTemplateV2Filename({
    project_id: frame.project_pay_period.project_id,
    labor_track: frame.project_pay_period.labor_track,
    period_month: frame.project_pay_period.period_month,
  });

  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: buildCanonicalPayrollTemplateV2DownloadHeaders(bytes.byteLength, filename),
  });
}

// ---------------------------------------------------------------------------
// 3. POST /api/workday-payroll/payslips/import-v2 (XLSX Template 2.0 or JSON)
// ---------------------------------------------------------------------------

export async function handleImportUnifiedPayslipBatchV2(
  request: Request,
  dependencies: Wave3PayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return wave3Error("CSRF_REJECTED");

  if (!dependencies.repository.importUnifiedPayslipBatchV2) {
    return wave3Error("WORKDAY_UNAVAILABLE");
  }

  const rawContentType = request.headers.get("content-type") ?? "";
  const contentType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";

  if (contentType === "application/json") {
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) return parsed.response;

    const projectPayPeriodId =
      typeof parsed.body.project_pay_period_id === "string"
        ? parsed.body.project_pay_period_id.trim()
        : "";
    if (!isUuid(projectPayPeriodId)) return wave3Error("WORKDAY_INVALID_INPUT");

    let sourceWorkdayBatchId: string | null = null;
    if (
      parsed.body.source_workday_batch_id !== undefined &&
      parsed.body.source_workday_batch_id !== null &&
      parsed.body.source_workday_batch_id !== ""
    ) {
      if (
        typeof parsed.body.source_workday_batch_id !== "string" ||
        !isUuid(parsed.body.source_workday_batch_id.trim())
      ) {
        return wave3Error("WORKDAY_INVALID_INPUT");
      }
      sourceWorkdayBatchId = parsed.body.source_workday_batch_id.trim();
    }

    if (!Array.isArray(parsed.body.rows) || parsed.body.rows.length === 0) {
      return wave3Error("WORKDAY_INVALID_INPUT");
    }
    const rows: Record<string, unknown>[] = [];
    for (const item of parsed.body.rows) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return wave3Error("WORKDAY_INVALID_INPUT");
      }
      rows.push(item as Record<string, unknown>);
    }

    const fileName =
      typeof parsed.body.file_name === "string" && parsed.body.file_name.trim()
        ? safeFilename(parsed.body.file_name, "json")
        : null;

    const res = await dependencies.repository.importUnifiedPayslipBatchV2({
      ...actorRes.actor,
      project_pay_period_id: projectPayPeriodId,
      source_workday_batch_id: sourceWorkdayBatchId,
      file_name: fileName,
      rows,
    });
    if (!res.ok) return wave3Error(res.code);
    return wave3Ok(
      {
        batch: sanitizeBatch(res.data.batch),
        period: res.data.period,
        rows: res.data.rows,
      },
      201,
    );
  }

  if (contentType !== "multipart/form-data") {
    return wave3Error("CONTENT_TYPE_INVALID");
  }

  const bounded = await readBoundedMultipartBody(
    request,
    CANONICAL_PAYROLL_TEMPLATE_V2_MAX_BYTES + MULTIPART_OVERHEAD_BYTES,
  );
  if (!bounded.ok) {
    return wave3Error("BODY_INVALID");
  }

  let formData: FormData;
  try {
    const reconstructed = new Request(request.url, {
      method: "POST",
      headers: { "content-type": rawContentType },
      body: Buffer.from(bounded.bytes),
    });
    formData = await reconstructed.formData();
  } catch {
    return wave3Error("BODY_INVALID");
  }

  const projectPayPeriodId =
    typeof formData.get("project_pay_period_id") === "string"
      ? String(formData.get("project_pay_period_id")).trim()
      : "";
  const fileEntry = formData.get("file");
  if (!isUuid(projectPayPeriodId) || !(fileEntry instanceof File)) {
    return wave3Error("WORKDAY_INVALID_INPUT");
  }

  let sourceWorkdayBatchId: string | null = null;
  const rawSourceBatchId = formData.get("source_workday_batch_id");
  if (rawSourceBatchId !== null && rawSourceBatchId !== "") {
    if (typeof rawSourceBatchId !== "string" || !isUuid(rawSourceBatchId.trim())) {
      return wave3Error("WORKDAY_INVALID_INPUT");
    }
    sourceWorkdayBatchId = rawSourceBatchId.trim();
  }

  if (
    fileEntry.size === 0 ||
    fileEntry.size > CANONICAL_PAYROLL_TEMPLATE_V2_MAX_BYTES
  ) {
    return wave3Error("WORKDAY_FILE_INVALID");
  }

  const fileBytes = new Uint8Array(await fileEntry.arrayBuffer());
  const fileName = safeFilename(fileEntry.name || "bang_luong_chuan_v2.xlsx", "xlsx");
  const fileSha256 = createHash("sha256").update(fileBytes).digest("hex");

  const parsedWorkbook = await parseCanonicalPayrollTemplateV2Xlsx(fileBytes);
  if (!parsedWorkbook.ok || parsedWorkbook.rows.length === 0) {
    return wave3Error("WORKDAY_FILE_INVALID", {
      message:
        parsedWorkbook.fatal_error ??
        "Tệp Mẫu bảng lương chuẩn 2.0 chứa lỗi dữ liệu. Vui lòng kiểm tra chi tiết.",
      errors: parsedWorkbook.errors,
    });
  }

  // Enrich parsed rows with frame identities & BCC/weekly cross-check
  const frameByWorkerCode = new Map<
    string,
    {
      worker_id: string | null;
      worker_entry_id: string;
      source_workday_row_id: string | null;
      employee_code: string | null;
      bcc_total_workdays: number | null;
      weekly_vs_bcc_diff_hours: number | null;
      overpaid_weekly_warning: boolean;
    }
  >();
  const frameByEmployeeCode = new Map<
    string,
    {
      worker_id: string | null;
      worker_entry_id: string;
      source_workday_row_id: string | null;
      employee_code: string | null;
      bcc_total_workdays: number | null;
      weekly_vs_bcc_diff_hours: number | null;
      overpaid_weekly_warning: boolean;
    }
  >();
  const frameByNameNorm = new Map<
    string,
    Array<{
      worker_id: string | null;
      worker_entry_id: string;
      source_workday_row_id: string | null;
      employee_code: string | null;
      bcc_total_workdays: number | null;
      weekly_vs_bcc_diff_hours: number | null;
      overpaid_weekly_warning: boolean;
    }>
  >();

  let resolvedSourceBatchId = sourceWorkdayBatchId;
  let periodIdForStorage: string | null = null;

  if (dependencies.repository.getUnifiedLedgerFrameV2) {
    const frameRes = await dependencies.repository.getUnifiedLedgerFrameV2({
      ...actorRes.actor,
      project_pay_period_id: projectPayPeriodId,
    });
    if (!frameRes.ok) return wave3Error(frameRes.code);

    periodIdForStorage = frameRes.data.period.period_id;
    if (!resolvedSourceBatchId) {
      resolvedSourceBatchId = frameRes.data.source_workday_batch_id;
    }
    for (const fr of frameRes.data.rows) {
      const ref = {
        worker_id: fr.worker_id,
        worker_entry_id: fr.worker_entry_id,
        source_workday_row_id: fr.source_workday_row_id,
        employee_code: fr.employee_code,
        bcc_total_workdays: fr.bcc_total_workdays,
        weekly_vs_bcc_diff_hours: fr.weekly_vs_bcc_diff_hours,
        overpaid_weekly_warning: fr.overpaid_weekly_warning,
      };
      if (fr.worker_code) {
        frameByWorkerCode.set(fr.worker_code.trim().toUpperCase(), ref);
      }
      if (fr.employee_code) {
        frameByEmployeeCode.set(fr.employee_code.trim().toLowerCase(), ref);
      }
      if (fr.factory_employee_code) {
        frameByEmployeeCode.set(fr.factory_employee_code.trim().toLowerCase(), ref);
      }
      const normName = normalizePayrollAliasKey(fr.full_name);
      if (normName) {
        const list = frameByNameNorm.get(normName) ?? [];
        list.push(ref);
        frameByNameNorm.set(normName, list);
      }
    }
  }

  // Upload workbook to R2 if configured (graceful if storage omitted in unit/test context)
  let r2ObjectKey: string | null = null;
  if (dependencies.storage?.available() && periodIdForStorage) {
    try {
      r2ObjectKey = dependencies.storage.buildObjectKey(
        periodIdForStorage,
        randomUUID(),
        fileSha256,
        "xlsx",
      );
      await dependencies.storage.putWorkbook({
        objectKey: r2ObjectKey,
        bytes: fileBytes,
        sha256: fileSha256,
      });
    } catch (err) {
      if (err instanceof WorkdayStorageError) {
        return wave3Error("WORKDAY_STORAGE_UNAVAILABLE");
      }
      return wave3Error("WORKDAY_STORAGE_UNAVAILABLE");
    }
  }

  const rpcRows = parsedWorkbook.rows.map((row) => {
    const byWorkerCode = row.worker_code
      ? frameByWorkerCode.get(row.worker_code.trim().toUpperCase())
      : undefined;
    const byEmpCode =
      !byWorkerCode && row.employee_code
        ? frameByEmployeeCode.get(row.employee_code.trim().toLowerCase())
        : undefined;
    const byName =
      !byWorkerCode && !byEmpCode && row.worker_name_norm
        ? (() => {
            const list = frameByNameNorm.get(row.worker_name_norm);
            return list && list.length === 1 ? list[0] : undefined;
          })()
        : undefined;
    const matched = byWorkerCode ?? byEmpCode ?? byName;

    return {
      row_index: row.row_index,
      source_workday_row_id: matched?.source_workday_row_id ?? null,
      worker_entry_id: matched?.worker_entry_id ?? null,
      worker_id: matched?.worker_id ?? null,
      worker_code: row.worker_code || null,
      employee_code: row.employee_code || matched?.employee_code || null,
      full_name: row.worker_name || row.worker_code,
      total_work_hours: row.bcc_total_hours,
      total_workdays: matched?.bcc_total_workdays ?? 0,
      carryover_prev_hours: row.carryover_prev_hours,
      carryover_prev_pay_vnd: 0,
      base_salary_vnd: row.base_salary_vnd,
      overtime_salary_vnd: row.overtime_salary_vnd,
      allowance_bonus_vnd: row.allowance_bonus_vnd,
      gross_income_vnd: row.gross_income_vnd,
      imported_advance_deduction_vnd: row.imported_advance_deduction_vnd,
      weekly_paid_w1_vnd: row.weekly_paid_w1_vnd,
      weekly_paid_w2_vnd: row.weekly_paid_w2_vnd,
      weekly_paid_w3_vnd: row.weekly_paid_w3_vnd,
      weekly_paid_w4_vnd: row.weekly_paid_w4_vnd,
      weekly_paid_w5_vnd: row.weekly_paid_w5_vnd,
      system_weekly_paid_total_vnd: row.system_weekly_paid_total_vnd,
      uniform_gear_deduction_vnd: row.uniform_gear_deduction_vnd,
      late_penalty_deduction_vnd: row.late_penalty_deduction_vnd,
      prev_negative_carryover_vnd: row.prev_negative_carryover_vnd,
      // Template 2.0 separates uniform/late/prev_negative into dedicated columns;
      // passing 0 avoids double-counting against parseCanonicalPayrollTemplateV2Xlsx's compatibility sum.
      other_deduction_vnd: 0,
      net_pay_vnd: row.net_pay_vnd,
      weekly_vs_bcc_diff_hours: matched?.weekly_vs_bcc_diff_hours ?? null,
      overpaid_weekly_warning:
        row.overpaid_weekly_warning || Boolean(matched?.overpaid_weekly_warning),
      net_disposition: row.net_disposition,
      note: row.note_raw,
    };
  });

  const imported = await dependencies.repository.importUnifiedPayslipBatchV2({
    ...actorRes.actor,
    project_pay_period_id: projectPayPeriodId,
    source_workday_batch_id: resolvedSourceBatchId,
    file_name: fileName,
    file_sha256: fileSha256,
    r2_object_key: r2ObjectKey,
    file_size_bytes: fileBytes.byteLength,
    rows: rpcRows,
  });

  if (!imported.ok) {
    if (r2ObjectKey && dependencies.storage?.available()) {
      await dependencies.storage.deleteWorkbook(r2ObjectKey).catch(() => undefined);
    }
    return wave3Error(imported.code);
  }

  return wave3Ok(
    {
      batch: sanitizeBatch(imported.data.batch),
      period: imported.data.period,
      rows: imported.data.rows,
    },
    201,
  );
}

// ---------------------------------------------------------------------------
// 4. GET | POST | DELETE /api/workday-payroll/deduction-items
// ---------------------------------------------------------------------------

export async function handleListDeductionItems(
  request: Request,
  dependencies: Wave3PayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return wave3Error("WORKDAY_INVALID_QUERY");

  const allowed = new Set(["project_pay_period_id", "routing_target"]);
  const seen = new Set<string>();
  for (const k of url.searchParams.keys()) {
    if (!allowed.has(k) || seen.has(k)) return wave3Error("WORKDAY_INVALID_QUERY");
    seen.add(k);
  }
  const projectPayPeriodId = url.searchParams.get("project_pay_period_id")?.trim() ?? "";
  if (!isUuid(projectPayPeriodId)) return wave3Error("WORKDAY_INVALID_QUERY");

  let routingTarget: PayrollDeductionRoutingTarget | null = null;
  const rawRouting = url.searchParams.get("routing_target")?.trim() ?? "";
  if (rawRouting) {
    const upper = rawRouting.toUpperCase();
    if (!(PAYROLL_DEDUCTION_ROUTING_TARGETS as readonly string[]).includes(upper)) {
      return wave3Error("WORKDAY_INVALID_QUERY");
    }
    routingTarget = upper as PayrollDeductionRoutingTarget;
  }

  if (!dependencies.repository.listDeductionItems) {
    return wave3Error("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.listDeductionItems({
    ...actorRes.actor,
    project_pay_period_id: projectPayPeriodId,
    routing_target: routingTarget,
  });
  if (!res.ok) return wave3Error(res.code);
  return wave3Ok(res.data);
}

export async function handleUpsertDeductionItems(
  request: Request,
  dependencies: Wave3PayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return wave3Error("CSRF_REJECTED");

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return wave3Error("CONTENT_TYPE_INVALID");
  }

  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return parsed.response;

  const projectPayPeriodId =
    typeof parsed.body.project_pay_period_id === "string"
      ? parsed.body.project_pay_period_id.trim()
      : "";
  if (!isUuid(projectPayPeriodId) || !Array.isArray(parsed.body.items) || parsed.body.items.length === 0) {
    return wave3Error("WORKDAY_INVALID_INPUT");
  }

  const cleanItems: UpsertDeductionItemInput[] = [];
  for (const raw of parsed.body.items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return wave3Error("WORKDAY_INVALID_INPUT");
    }
    const rec = raw as Record<string, unknown>;
    const deductionItemId =
      rec.deduction_item_id === undefined || rec.deduction_item_id === null || rec.deduction_item_id === ""
        ? null
        : typeof rec.deduction_item_id === "string" && isUuid(rec.deduction_item_id.trim())
          ? rec.deduction_item_id.trim()
          : undefined;
    const workerEntryId =
      typeof rec.worker_entry_id === "string" ? rec.worker_entry_id.trim() : "";
    const itemType =
      typeof rec.item_type === "string" ? rec.item_type.trim().toUpperCase() : "";
    const amountVnd =
      typeof rec.amount_vnd === "number"
        ? Math.round(rec.amount_vnd)
        : typeof rec.amount_vnd === "string" && /^\d+$/.test(rec.amount_vnd.trim())
          ? Number(rec.amount_vnd.trim())
          : NaN;
    const noteRes = cleanOptionalNote(rec.note, 500);

    if (
      deductionItemId === undefined ||
      !isUuid(workerEntryId) ||
      !(PAYROLL_DEDUCTION_ITEM_TYPES as readonly string[]).includes(itemType) ||
      !Number.isSafeInteger(amountVnd) ||
      amountVnd <= 0 ||
      !noteRes.ok
    ) {
      return wave3Error("WORKDAY_INVALID_INPUT");
    }

    cleanItems.push({
      ...(deductionItemId ? { deduction_item_id: deductionItemId } : {}),
      worker_entry_id: workerEntryId,
      item_type: itemType as PayrollDeductionItemType,
      amount_vnd: amountVnd,
      note: noteRes.value,
    });
  }

  if (!dependencies.repository.upsertDeductionItems) {
    return wave3Error("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.upsertDeductionItems({
    ...actorRes.actor,
    project_pay_period_id: projectPayPeriodId,
    items: cleanItems,
  });
  if (!res.ok) return wave3Error(res.code);
  return wave3Ok(res.data, 200);
}

export async function handleDeleteDeductionItem(
  request: Request,
  dependencies: Wave3PayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return wave3Error("CSRF_REJECTED");

  const url = parseUrl(request);
  let deductionItemId = url?.searchParams.get("deduction_item_id")?.trim() ?? "";

  if (!deductionItemId) {
    const contentType =
      request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (contentType === "application/json") {
      const parsed = await parseJsonBody(request);
      if (!parsed.ok) return parsed.response;
      deductionItemId =
        typeof parsed.body.deduction_item_id === "string"
          ? parsed.body.deduction_item_id.trim()
          : "";
    }
  }

  if (!isUuid(deductionItemId)) {
    return wave3Error("WORKDAY_INVALID_INPUT");
  }

  if (!dependencies.repository.deleteDeductionItem) {
    return wave3Error("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.deleteDeductionItem({
    ...actorRes.actor,
    deduction_item_id: deductionItemId,
  });
  if (!res.ok) return wave3Error(res.code);
  return wave3Ok(res.data);
}

// ---------------------------------------------------------------------------
// 5. PATCH /api/workday-payroll/advances/[requestId]/deduct-period
// ---------------------------------------------------------------------------

export async function handleSetAdvanceDeductPeriod(
  request: Request,
  dependencies: Wave3PayrollApiDependencies,
  requestId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return wave3Error("CSRF_REJECTED");
  if (!isUuid(requestId)) return wave3Error("WORKDAY_INVALID_INPUT");

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return wave3Error("CONTENT_TYPE_INVALID");
  }

  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return parsed.response;

  let deductInPeriodMonth: string | null = null;
  if (
    parsed.body.deduct_in_period_month !== undefined &&
    parsed.body.deduct_in_period_month !== null &&
    parsed.body.deduct_in_period_month !== ""
  ) {
    if (
      typeof parsed.body.deduct_in_period_month !== "string" ||
      !PERIOD_MONTH_PATTERN.test(parsed.body.deduct_in_period_month.trim())
    ) {
      return wave3Error("WORKDAY_INVALID_INPUT");
    }
    deductInPeriodMonth = parsed.body.deduct_in_period_month.trim();
  }

  let recoveryDisposition: AdvanceRecoveryDisposition = "NORMAL_DEDUCT";
  if (
    parsed.body.recovery_disposition !== undefined &&
    parsed.body.recovery_disposition !== null &&
    parsed.body.recovery_disposition !== ""
  ) {
    if (typeof parsed.body.recovery_disposition !== "string") {
      return wave3Error("WORKDAY_INVALID_INPUT");
    }
    const upper = parsed.body.recovery_disposition.trim().toUpperCase();
    if (!(ADVANCE_RECOVERY_DISPOSITIONS as readonly string[]).includes(upper)) {
      return wave3Error("WORKDAY_INVALID_INPUT");
    }
    recoveryDisposition = upper as AdvanceRecoveryDisposition;
  }

  const noteRes = cleanOptionalNote(parsed.body.note, 500);
  if (!noteRes.ok) return wave3Error("WORKDAY_INVALID_INPUT");

  if (!dependencies.repository.setAdvanceDeductPeriod) {
    return wave3Error("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.setAdvanceDeductPeriod({
    ...actorRes.actor,
    request_id: requestId,
    deduct_in_period_month: deductInPeriodMonth,
    recovery_disposition: recoveryDisposition,
    note: noteRes.value,
  });
  if (!res.ok) return wave3Error(res.code);
  return wave3Ok(res.data);
}

// ---------------------------------------------------------------------------
// 6. PATCH /api/workday-payroll/payslips/[payslipBatchId]/rows/[rowId]/carryover-disposition
// ---------------------------------------------------------------------------

export async function handleSaveNegativeCarryoverDisposition(
  request: Request,
  dependencies: Wave3PayrollApiDependencies,
  payslipBatchId: string,
  rowId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return wave3Error("CSRF_REJECTED");
  if (!isUuid(payslipBatchId) || !isUuid(rowId)) {
    return wave3Error("WORKDAY_INVALID_INPUT");
  }

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return wave3Error("CONTENT_TYPE_INVALID");
  }

  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return parsed.response;

  const rawDisposition =
    typeof parsed.body.disposition === "string"
      ? parsed.body.disposition.trim().toUpperCase()
      : "";
  if (!(NEGATIVE_CARRYOVER_DISPOSITIONS as readonly string[]).includes(rawDisposition)) {
    return wave3Error("WORKDAY_INVALID_INPUT");
  }

  const noteRes = cleanOptionalNote(parsed.body.note, 1000);
  if (!noteRes.ok) return wave3Error("WORKDAY_INVALID_INPUT");

  if (!dependencies.repository.saveNegativeCarryoverDisposition) {
    return wave3Error("WORKDAY_UNAVAILABLE");
  }

  // Validate batch <-> row ownership BEFORE mutating DB to prevent check-after-mutate cross-batch updates
  if (dependencies.repository.getPayslipBatch) {
    const batchRes = await dependencies.repository.getPayslipBatch({
      ...actorRes.actor,
      payslip_batch_id: payslipBatchId,
    });
    if (!batchRes.ok) return wave3Error(batchRes.code);
    const belongsToBatch = Array.isArray(batchRes.data.rows)
      && batchRes.data.rows.some((r) => r.payslip_row_id === rowId);
    if (!belongsToBatch) {
      return wave3Error("WORKDAY_PAYSLIP_ROW_NOT_FOUND");
    }
  }

  const res = await dependencies.repository.saveNegativeCarryoverDisposition({
    ...actorRes.actor,
    payslip_row_id: rowId,
    disposition: rawDisposition as NegativeCarryoverDisposition,
    note: noteRes.value,
  });
  if (!res.ok) return wave3Error(res.code);

  if (res.data.payslip_batch_id && res.data.payslip_batch_id !== payslipBatchId) {
    return wave3Error("WORKDAY_PAYSLIP_ROW_NOT_FOUND");
  }

  return wave3Ok(res.data);
}

// ---------------------------------------------------------------------------
// 7. GET /api/workday-payroll/payslips/[payslipBatchId]/bank-payout-order
// ---------------------------------------------------------------------------

export async function handleGetBankPayoutOrder(
  request: Request,
  dependencies: Wave3PayrollApiDependencies,
  payslipBatchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isUuid(payslipBatchId)) return wave3Error("WORKDAY_INVALID_INPUT");

  const url = parseUrl(request);
  if (!url) return wave3Error("WORKDAY_INVALID_QUERY");

  const allowed = new Set(["format", "include_vendor"]);
  const seen = new Set<string>();
  for (const k of url.searchParams.keys()) {
    if (!allowed.has(k) || seen.has(k)) return wave3Error("WORKDAY_INVALID_QUERY");
    seen.add(k);
  }

  const rawFormat = (url.searchParams.get("format")?.trim() || "xlsx").toLowerCase();
  if (rawFormat !== "xlsx" && rawFormat !== "json") {
    return wave3Error("WORKDAY_INVALID_QUERY");
  }

  const rawIncludeVendor = url.searchParams.get("include_vendor")?.trim().toLowerCase() ?? "";
  if (rawIncludeVendor && rawIncludeVendor !== "true" && rawIncludeVendor !== "false") {
    return wave3Error("WORKDAY_INVALID_QUERY");
  }
  const includeVendor = rawIncludeVendor === "true";

  if (!dependencies.repository.getBankPayoutList) {
    return wave3Error("WORKDAY_UNAVAILABLE");
  }

  const listRes = await dependencies.repository.getBankPayoutList({
    ...actorRes.actor,
    payslip_batch_id: payslipBatchId,
    include_vendor: includeVendor,
  });
  if (!listRes.ok) return wave3Error(listRes.code);

  if (rawFormat === "json") {
    return wave3Ok(listRes.data);
  }

  const branding = dependencies.resolveBranding
    ? await dependencies.resolveBranding().catch(() => null)
    : null;

  const data = listRes.data;
  const bytes = await buildBankPayoutOrderXlsx(
    {
      payslip_batch_id: data.payslip_batch_id,
      project_id: data.project_id,
      project_name: data.project_name,
      period_code: data.period_code,
      period_label: data.period_label,
      rows: data.payable_with_bank.map((r) => ({
        payslip_row_id: r.payslip_row_id,
        worker_code: r.worker_code,
        employee_code: r.employee_code,
        worker_name: r.account_holder_name || r.full_name,
        bank_account_number: r.account_number,
        bank_name: r.bank_name,
        net_pay_vnd: r.amount_vnd,
        net_disposition: "PAYABLE",
        transfer_content: r.transfer_content,
      })),
      missing_bank_warnings: data.missing_bank_warnings.map((w) => ({
        payslip_row_id: w.payslip_row_id,
        worker_code: w.worker_code,
        employee_code: w.employee_code,
        worker_name: w.full_name,
        recruiter_name: w.recruiter_name,
        bank_account_number: w.account_number,
        bank_name: w.bank_name,
        net_pay_vnd: w.amount_vnd,
        missing_reason: Array.isArray(w.missing_fields) && w.missing_fields.length > 0
          ? w.missing_fields.join(", ")
          : "Thiếu thông tin ngân hàng",
      })),
    },
    branding,
  );

  const filename = buildBankPayoutOrderFilename({
    project_id: data.project_id,
    period_code: data.period_code,
  });

  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: buildBankPayoutOrderDownloadHeaders(bytes.byteLength, filename),
  });
}

// ---------------------------------------------------------------------------
// 8. GET /api/workday-payroll/vendor-settlement (?project_pay_period_id=&format=json|xlsx)
// ---------------------------------------------------------------------------

export async function handleGetVendorSettlement(
  request: Request,
  dependencies: Wave3PayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return wave3Error("WORKDAY_INVALID_QUERY");

  const allowed = new Set(["project_pay_period_id", "payslip_batch_id", "format"]);
  const seen = new Set<string>();
  for (const k of url.searchParams.keys()) {
    if (!allowed.has(k) || seen.has(k)) return wave3Error("WORKDAY_INVALID_QUERY");
    seen.add(k);
  }

  const projectPayPeriodId = url.searchParams.get("project_pay_period_id")?.trim() ?? "";
  if (!isUuid(projectPayPeriodId)) return wave3Error("WORKDAY_INVALID_QUERY");

  const rawBatchId = url.searchParams.get("payslip_batch_id")?.trim() || null;
  if (rawBatchId !== null && !isUuid(rawBatchId)) {
    return wave3Error("WORKDAY_INVALID_QUERY");
  }

  const rawFormat = (url.searchParams.get("format")?.trim() || "json").toLowerCase();
  if (rawFormat !== "json" && rawFormat !== "xlsx") {
    return wave3Error("WORKDAY_INVALID_QUERY");
  }

  if (!dependencies.repository.getVendorSettlementSummary) {
    return wave3Error("WORKDAY_UNAVAILABLE");
  }

  const summaryRes = await dependencies.repository.getVendorSettlementSummary({
    ...actorRes.actor,
    project_pay_period_id: projectPayPeriodId,
    payslip_batch_id: rawBatchId,
  });
  if (!summaryRes.ok) return wave3Error(summaryRes.code);

  if (rawFormat === "json") {
    return wave3Ok(summaryRes.data);
  }

  const branding = dependencies.resolveBranding
    ? await dependencies.resolveBranding().catch(() => null)
    : null;

  const data = summaryRes.data;
  const flatRows = data.vendors.flatMap((v) =>
    v.rows.map((r) => {
      const rawRec = r as Record<string, unknown>;
      const fallbackAdv = Number(rawRec.imported_advance_deduction_vnd ?? 0) || 0;
      const fallbackWk = Number(rawRec.system_weekly_paid_total_vnd ?? 0) || 0;
      return {
        vendor_id: v.vendor_id,
        vendor_code: v.vendor_id,
        vendor_name: v.vendor_name,
        worker_code: r.worker_code ?? (rawRec.worker_code_raw as string | null) ?? null,
        employee_code:
          r.employee_code ?? (rawRec.employee_code_raw as string | null) ?? null,
        worker_name: r.full_name || String(rawRec.worker_name_raw ?? ""),
        total_hours: r.total_work_hours,
        gross_income_vnd: r.gross_income_vnd,
        ...(r.vendor_deduction_vnd !== undefined
          ? { vendor_deduction_vnd: r.vendor_deduction_vnd }
          : {}),
        advance_and_weekly_paid_vnd:
          r.advances_and_weekly_vnd ?? String(fallbackAdv + fallbackWk),
        net_pay_vnd: r.net_pay_vnd,
        deduction_items: v.deduction_items
          .filter((d) => d.worker_entry_id === r.worker_entry_id)
          .map((d) => ({
            item_type: d.item_type,
            amount_vnd: d.amount_vnd,
            note: d.note,
          })),
        note: r.note_raw,
      };
    }),
  );

  const bytes = await buildVendorSettlementXlsx(
    {
      project_id: data.project_pay_period.project_id,
      project_name: data.project_pay_period.project_name,
      period_month: data.project_pay_period.period_month,
      vendors: data.vendors.map((v) => ({
        vendor_id: v.vendor_id,
        vendor_code: v.vendor_id,
        vendor_name: v.vendor_name,
        worker_count: v.worker_count,
        total_hours: v.total_work_hours,
        gross_vendor_payroll_vnd: v.gross_lcn_vnd,
        vendor_deduction_vnd: v.vendor_deduction_items_vnd,
        advance_and_weekly_paid_vnd: v.advances_and_weekly_vnd,
        management_fee_profit_vnd: 0,
        tax_pit_vat_vnd: 0,
        net_vendor_payable_vnd: v.net_payable_vnd,
      })),
      rows: flatRows,
    },
    branding,
  );

  const filename = buildVendorSettlementFilename({
    project_id: data.project_pay_period.project_id,
    period_month: data.project_pay_period.period_month,
  });

  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: buildVendorSettlementDownloadHeaders(bytes.byteLength, filename),
  });
}
