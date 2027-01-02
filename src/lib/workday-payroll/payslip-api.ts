import "server-only";

import { createHash, randomUUID } from "node:crypto";
import type { OrgBrandingIdentity } from "../appearance/contract.ts";
import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  normalizePayrollAliasKey,
  PAYSLIP_PAYOUT_SCOPES,
  PAYMENT_EVIDENCE_ROLES,
  WEEKLY_NOMINATION_STATUSES,
  workdayErrorMessage,
  workdayHttpStatusForError,
  type PaymentEvidenceRole,
  type PayslipPayoutScope,
  type WeeklyNominationRecord,
  type WeeklyNominationStatus,
  type WeeklyNominationTimesheetAttachment,
  type WorkdayActorAccess,
  type WorkdayErrorCode,
  type WorkdayPayslipBatch,
} from "./contract.ts";
import {
  buildPayoutSignSheetDownloadHeaders,
  buildPayoutSignSheetFilename,
  buildPayoutSignSheetInputFromBatchDetail,
  buildPayoutSignSheetXlsx,
} from "./weekly-payout-sheet-xlsx.ts";
import {
  buildPayslipTemplateDownloadHeaders,
  buildPayslipTemplateFilename,
  buildProjectPayslipTemplateXlsx,
  parseProjectPayslipWorkbook,
  PAYSLIP_MAX_IMPORT_XLSX_BYTES,
} from "./payslip-template-xlsx.ts";
import {
  WorkdayStorageError,
  type WorkdayPayrollStorage,
} from "./r2-storage.ts";
import type {
  WorkdayActorRef,
  WorkdayPayrollRepository,
} from "./repository.ts";
import {
  notifyPayslipPaid,
  notifyPayslipPublished,
} from "../worker-notifications/push-bridge.ts";

const MAX_JSON_BYTES = 256 * 1024;
const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
const MAX_MULTI_UPLOAD_FILES = 10;
const MAX_MULTI_UPLOAD_TOTAL_BYTES = 35 * 1024 * 1024;
const MULTIPART_OVERHEAD_BYTES = 256 * 1024;
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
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

export type WorkdayPayslipApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: WorkdayPayrollRepository;
  storage?: WorkdayPayrollStorage;
  resolveBranding?(): Promise<Partial<OrgBrandingIdentity> | null>;
};

function payslipError(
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

function payslipOk<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
}

function sanitizePayslipBatch(batch: WorkdayPayslipBatch): WorkdayPayslipBatch {
  const clone = { ...batch } as Record<string, unknown>;
  delete clone.r2_object_key;
  delete clone.payment_evidence_r2_key;
  return clone as WorkdayPayslipBatch;
}

function sanitizeWeeklyNomination(
  nomination: WeeklyNominationRecord,
): WeeklyNominationRecord {
  const attachments = Array.isArray(nomination.timesheet_attachments_json)
    ? nomination.timesheet_attachments_json.map((att) => {
        const clone = { ...att } as Record<string, unknown>;
        delete clone.r2_object_key;
        return clone as WeeklyNominationTimesheetAttachment;
      })
    : [];
  return {
    ...nomination,
    timesheet_attachments_json: attachments,
  };
}

function detectTimesheetAttachmentMimeAndExt(
  bytes: Uint8Array,
): { mimeType: string; ext: string } | null {
  const ev = detectEvidenceMimeAndExt(bytes);
  if (ev) return ev;
  if (bytes.byteLength < 8) return null;
  // ZIP / XLSX: PK\x03\x04
  if (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  ) {
    return {
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ext: "xlsx",
    };
  }
  // BIFF8 XLS: D0 CF 11 E0 A1 B1 1A E1
  if (
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  ) {
    return {
      mimeType: "application/vnd.ms-excel",
      ext: "xls",
    };
  }
  return null;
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
  dependencies: WorkdayPayslipApiDependencies,
): Promise<{ ok: true; actor: WorkdayActorRef } | { ok: false; response: Response }> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return { ok: false, response: payslipError("WORKDAY_FORBIDDEN") };
  }

  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: payslipError("WORKDAY_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? payslipError("UNAUTHENTICATED")
          : payslipError("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled !== true ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return { ok: false, response: payslipError("ACTOR_NOT_AVAILABLE") };
  }
  if (actor.partner_account != null || actor.worker_account != null) {
    return { ok: false, response: payslipError("WORKDAY_FORBIDDEN") };
  }

  return {
    ok: true,
    actor: {
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
    },
  };
}

function canManageProject(access: WorkdayActorAccess, projectId: string): boolean {
  if (access.can_manage_payroll === true) return true;
  const manageable = Array.isArray(access.manageable_project_ids)
    ? access.manageable_project_ids
    : (access.accountant_project_ids ?? []);
  return manageable.includes(projectId);
}

async function parseJsonBody(
  request: Request,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
  const rawBytes = await readBoundedMultipartBody(request, MAX_JSON_BYTES);
  if (!rawBytes.ok) {
    return { ok: false, response: payslipError("BODY_INVALID") };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(rawBytes.bytes)) as unknown;
  } catch {
    return { ok: false, response: payslipError("BODY_INVALID") };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, response: payslipError("BODY_INVALID") };
  }
  try {
    if (!validateClientBusinessPayload(parsed).ok) {
      return { ok: false, response: payslipError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
    }
  } catch {
    return { ok: false, response: payslipError("WORKDAY_INVALID_INPUT") };
  }
  return { ok: true, body: parsed as Record<string, unknown> };
}

function detectEvidenceMimeAndExt(
  bytes: Uint8Array,
): { mimeType: string; ext: string } | null {
  if (bytes.byteLength < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: "image/jpeg", ext: "jpg" };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: "image/png", ext: "png" };
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mimeType: "image/webp", ext: "webp" };
  }
  // PDF: %PDF-
  if (
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return { mimeType: "application/pdf", ext: "pdf" };
  }
  return null;
}

function safeFilename(rawName: string, fallbackExt: string): string {
  const cleaned = rawName
    .replace(/[\x00-\x1F\x7F"\\/;]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  const base = cleaned || `unc_chi_luong.${fallbackExt}`;
  return base.slice(0, 180);
}

// ---------------------------------------------------------------------------
// 1. Export Payslip Frame Excel & JSON Frame Preview
// ---------------------------------------------------------------------------

function parseRequiredPeriodProjectQuery(
  url: URL,
): { ok: true; periodId: string; projectId: string } | { ok: false; response: Response } {
  const allowed = new Set(["period_id", "project_id"]);
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || seen.has(key)) {
      return { ok: false, response: payslipError("WORKDAY_INVALID_QUERY") };
    }
    seen.add(key);
  }
  const periodId = url.searchParams.get("period_id")?.trim() ?? "";
  const projectId = url.searchParams.get("project_id")?.trim() ?? "";
  if (!isUuid(periodId) || !PROJECT_ID_PATTERN.test(projectId)) {
    return { ok: false, response: payslipError("WORKDAY_INVALID_QUERY") };
  }
  return { ok: true, periodId, projectId };
}

export async function handleDownloadPayslipTemplate(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return payslipError("WORKDAY_INVALID_QUERY");
  const q = parseRequiredPeriodProjectQuery(url);
  if (!q.ok) return q.response;

  if (!dependencies.repository.getPayslipFrame) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const frameRes = await dependencies.repository.getPayslipFrame({
    ...actorRes.actor,
    period_id: q.periodId,
    project_id: q.projectId,
  });
  if (!frameRes.ok) return payslipError(frameRes.code);

  const branding = dependencies.resolveBranding
    ? await dependencies.resolveBranding().catch(() => null)
    : null;

  const bytes = await buildProjectPayslipTemplateXlsx(
    {
      period_code: frameRes.data.period.period_code,
      period_label: frameRes.data.period.label,
      project_id: frameRes.data.project.project_id,
      project_name: frameRes.data.project.display_name,
      rows: frameRes.data.rows.map((r) => ({
        worker_id: r.worker_id,
        worker_code: r.worker_code,
        worker_name: r.full_name,
        employee_code: r.employee_code,
        total_workdays:
          r.total_workdays === null || r.total_workdays === undefined
            ? null
            : Number(r.total_workdays),
        system_advance_deduction_vnd: Number(r.system_advance_deduction_vnd) || 0,
        system_advance_disbursed_vnd: Number(r.system_advance_disbursed_vnd) || 0,
        system_advance_approved_unpaid_vnd:
          Number(r.system_advance_approved_unpaid_vnd) || 0,
      })),
    },
    branding,
  );

  const filename = buildPayslipTemplateFilename(
    frameRes.data.project.project_id,
    frameRes.data.period.period_code,
  );

  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: buildPayslipTemplateDownloadHeaders(bytes.byteLength, filename),
  });
}

export async function handleGetPayslipFrame(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return payslipError("WORKDAY_INVALID_QUERY");
  const q = parseRequiredPeriodProjectQuery(url);
  if (!q.ok) return q.response;

  if (!dependencies.repository.getPayslipFrame) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const frameRes = await dependencies.repository.getPayslipFrame({
    ...actorRes.actor,
    period_id: q.periodId,
    project_id: q.projectId,
  });
  if (!frameRes.ok) return payslipError(frameRes.code);
  return payslipOk(frameRes.data);
}

// ---------------------------------------------------------------------------
// 2. List, Upload, Detail, Publish & Reject Payslip Batches
// ---------------------------------------------------------------------------

export async function handleListPayslipBatches(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return payslipError("WORKDAY_INVALID_QUERY");

  const allowed = new Set(["period_id", "project_id"]);
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || seen.has(key)) {
      return payslipError("WORKDAY_INVALID_QUERY");
    }
    seen.add(key);
  }

  const rawPeriodId = url.searchParams.get("period_id")?.trim() || null;
  if (rawPeriodId !== null && !isUuid(rawPeriodId)) {
    return payslipError("WORKDAY_INVALID_QUERY");
  }
  const rawProjectId = url.searchParams.get("project_id")?.trim() || null;
  if (rawProjectId !== null && !PROJECT_ID_PATTERN.test(rawProjectId)) {
    return payslipError("WORKDAY_INVALID_QUERY");
  }

  if (!dependencies.repository.listPayslipBatches) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.listPayslipBatches({
    ...actorRes.actor,
    period_id: rawPeriodId,
    project_id: rawProjectId,
  });
  if (!res.ok) return payslipError(res.code);
  return payslipOk({ batches: res.data.map(sanitizePayslipBatch) });
}

export async function handleUploadPayslipBatch(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return payslipError("CSRF_REJECTED");

  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("multipart/form-data")) {
    return payslipError("CONTENT_TYPE_INVALID");
  }

  const bounded = await readBoundedMultipartBody(
    request,
    PAYSLIP_MAX_IMPORT_XLSX_BYTES + MULTIPART_OVERHEAD_BYTES,
  );
  if (!bounded.ok) {
    return payslipError("BODY_INVALID");
  }

  let formData: FormData;
  try {
    const reconstructed = new Request(request.url, {
      method: "POST",
      headers: { "content-type": contentType },
      body: Buffer.from(bounded.bytes),
    });
    formData = await reconstructed.formData();
  } catch {
    return payslipError("BODY_INVALID");
  }

  const periodId = typeof formData.get("period_id") === "string"
    ? String(formData.get("period_id")).trim()
    : "";
  const projectId = typeof formData.get("project_id") === "string"
    ? String(formData.get("project_id")).trim()
    : "";
  const rawSourceBatchId = formData.get("source_workday_batch_id");
  let sourceWorkdayBatchId: string | null = null;
  if (rawSourceBatchId !== null && rawSourceBatchId !== "") {
    if (typeof rawSourceBatchId !== "string" || !isUuid(rawSourceBatchId.trim())) {
      return payslipError("WORKDAY_INVALID_INPUT");
    }
    sourceWorkdayBatchId = rawSourceBatchId.trim();
  }

  const fileEntry = formData.get("file");
  if (!isUuid(periodId) || !PROJECT_ID_PATTERN.test(projectId) || !(fileEntry instanceof File)) {
    return payslipError("WORKDAY_INVALID_INPUT");
  }

  const accessRes = await dependencies.repository.getActorAccess(actorRes.actor);
  if (!accessRes.ok) return payslipError(accessRes.code);
  if (!canManageProject(accessRes.data, projectId)) {
    return payslipError("WORKDAY_FORBIDDEN");
  }

  if (fileEntry.size === 0 || fileEntry.size > PAYSLIP_MAX_IMPORT_XLSX_BYTES) {
    return payslipError("WORKDAY_FILE_INVALID");
  }

  const fileBytes = new Uint8Array(await fileEntry.arrayBuffer());
  const fileName = safeFilename(fileEntry.name || "bang_luong_du_an.xlsx", "xlsx");
  const fileSha256 = createHash("sha256").update(fileBytes).digest("hex");

  const parsed = await parseProjectPayslipWorkbook(fileBytes);
  if (!parsed.ok) {
    return payslipError("WORKDAY_FILE_INVALID", {
      message: parsed.error,
      details: parsed.details ?? null,
    });
  }

  if (!dependencies.repository.createPayslipBatch) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  // Pull frame to enrich exact worker_id & source_workday_row_id inheritance
  const frameByWorkerCode = new Map<
    string,
    { worker_id: string; source_workday_row_id: string | null; employee_code: string | null }
  >();
  const frameByEmployeeCode = new Map<
    string,
    { worker_id: string; source_workday_row_id: string | null; employee_code: string | null }
  >();
  const frameByNameNorm = new Map<
    string,
    Array<{ worker_id: string; source_workday_row_id: string | null; employee_code: string | null }>
  >();

  let resolvedSourceWorkdayBatchId = sourceWorkdayBatchId;
  if (dependencies.repository.getPayslipFrame) {
    const frameRes = await dependencies.repository.getPayslipFrame({
      ...actorRes.actor,
      period_id: periodId,
      project_id: projectId,
    });
    if (frameRes.ok) {
      if (!resolvedSourceWorkdayBatchId) {
        resolvedSourceWorkdayBatchId = frameRes.data.source_workday_batch_id;
      }
      for (const fr of frameRes.data.rows) {
        const entry = {
          worker_id: fr.worker_id,
          source_workday_row_id: fr.source_workday_row_id,
          employee_code: fr.employee_code,
        };
        if (fr.worker_code) {
          frameByWorkerCode.set(fr.worker_code.trim().toUpperCase(), entry);
        }
        if (fr.employee_code) {
          frameByEmployeeCode.set(fr.employee_code.trim().toLowerCase(), entry);
        }
        const nameKey = normalizePayrollAliasKey(fr.full_name);
        if (nameKey) {
          const list = frameByNameNorm.get(nameKey) ?? [];
          list.push(entry);
          frameByNameNorm.set(nameKey, list);
        }
      }
    }
  }

  const storage = dependencies.storage;
  if (!storage || !storage.available()) {
    return payslipError("WORKDAY_STORAGE_UNAVAILABLE");
  }

  const batchRef = randomUUID();
  let objectKey: string;
  try {
    objectKey = storage.buildObjectKey(periodId, batchRef, fileSha256);
    await storage.putWorkbook({
      objectKey,
      bytes: fileBytes,
      sha256: fileSha256,
    });
  } catch (err) {
    if (err instanceof WorkdayStorageError) {
      return payslipError("WORKDAY_STORAGE_UNAVAILABLE");
    }
    return payslipError("WORKDAY_STORAGE_UNAVAILABLE");
  }

  const rpcRows = parsed.rows.map((row) => {
    const byCode =
      (row.worker_code ? frameByWorkerCode.get(row.worker_code.trim().toUpperCase()) : undefined) ??
      (row.worker_code ? frameByEmployeeCode.get(row.worker_code.trim().toLowerCase()) : undefined);
    const byUniqueName =
      !byCode && row.worker_name_norm
        ? (() => {
            const matches = frameByNameNorm.get(row.worker_name_norm);
            return matches && matches.length === 1 ? matches[0] : undefined;
          })()
        : undefined;
    const inherited = byCode ?? byUniqueName;

    return {
      row_index: row.row_index,
      source_workday_row_id: inherited?.source_workday_row_id ?? null,
      resolved_worker_id: inherited?.worker_id ?? null,
      worker_code_raw: row.worker_code || null,
      employee_code_raw: inherited?.employee_code ?? null,
      worker_name_raw: row.worker_name || row.worker_code,
      total_workdays: row.total_workdays ?? 0,
      base_salary_vnd: row.base_salary_vnd,
      overtime_salary_vnd: row.overtime_salary_vnd,
      allowance_bonus_vnd: row.allowance_bonus_vnd,
      gross_income_vnd: row.gross_income_vnd,
      imported_advance_deduction_vnd: row.imported_advance_deduction_vnd,
      other_deduction_vnd: row.other_deduction_vnd,
      net_pay_vnd: row.net_pay_vnd,
      note_raw: row.note_raw,
    };
  });

  const created = await dependencies.repository.createPayslipBatch({
    ...actorRes.actor,
    period_id: periodId,
    project_id: projectId,
    source_workday_batch_id: resolvedSourceWorkdayBatchId,
    file_name: fileName,
    file_sha256: fileSha256,
    r2_object_key: objectKey,
    file_size_bytes: fileBytes.byteLength,
    rows: rpcRows,
  });

  if (!created.ok) {
    await storage.deleteWorkbook(objectKey).catch(() => undefined);
    return payslipError(created.code);
  }

  return payslipOk(
    {
      batch: sanitizePayslipBatch(created.data.batch),
      rows: created.data.rows,
    },
    201,
  );
}

export async function handleGetPayslipBatch(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
  payslipBatchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isUuid(payslipBatchId)) return payslipError("WORKDAY_INVALID_INPUT");

  if (!dependencies.repository.getPayslipBatch) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.getPayslipBatch({
    ...actorRes.actor,
    payslip_batch_id: payslipBatchId,
  });
  if (!res.ok) return payslipError(res.code);
  return payslipOk({
    batch: sanitizePayslipBatch(res.data.batch),
    period: res.data.period,
    rows: res.data.rows,
  });
}

export async function handlePublishPayslipBatch(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
  payslipBatchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return payslipError("CSRF_REJECTED");
  if (!isUuid(payslipBatchId)) return payslipError("WORKDAY_INVALID_INPUT");

  if (!dependencies.repository.publishPayslipBatch) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.publishPayslipBatch({
    ...actorRes.actor,
    payslip_batch_id: payslipBatchId,
  });
  if (!res.ok) return payslipError(res.code);

  // Trigger #2 (fail-open): notify workers that payslips are published
  void notifyPayslipPublished({ payslip_batch_id: payslipBatchId }).catch(() => undefined);

  return payslipOk({
    batch: sanitizePayslipBatch(res.data.batch),
    stale_batch_count: res.data.stale_batch_count,
    cycle: res.data.cycle,
  });
}

export async function handleRejectPayslipBatch(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
  payslipBatchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return payslipError("CSRF_REJECTED");
  if (!isUuid(payslipBatchId)) return payslipError("WORKDAY_INVALID_INPUT");

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return payslipError("CONTENT_TYPE_INVALID");
  }
  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return parsed.response;

  const rawReason = parsed.body.reason;
  const reason = typeof rawReason === "string" ? rawReason.trim() : "";
  if (!reason || reason.length > 500) {
    return payslipError("WORKDAY_INVALID_INPUT");
  }

  if (!dependencies.repository.rejectPayslipBatch) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.rejectPayslipBatch({
    ...actorRes.actor,
    payslip_batch_id: payslipBatchId,
    reason,
  });
  if (!res.ok) return payslipError(res.code);
  return payslipOk({ batch: sanitizePayslipBatch(res.data) });
}

// ---------------------------------------------------------------------------
// 3. Mark Payslip Batch PAID (Strict #405 Disbursing Separation) & UNC Preview
// ---------------------------------------------------------------------------

export async function handleMarkPayslipBatchPaid(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
  payslipBatchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return payslipError("CSRF_REJECTED");
  if (!isUuid(payslipBatchId)) return payslipError("WORKDAY_INVALID_INPUT");

  if (!dependencies.repository.markPayslipBatchPaid) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  // Verify disburser authorization BEFORE accepting file uploads / touching R2
  if (dependencies.repository.getPayslipBatch) {
    const existingRes = await dependencies.repository.getPayslipBatch({
      ...actorRes.actor,
      payslip_batch_id: payslipBatchId,
    });
    if (!existingRes.ok) return payslipError(existingRes.code);
    if (existingRes.data.batch.status === "PAID") {
      return payslipError("WORKDAY_PAYSLIP_ALREADY_PAID");
    }
    if (existingRes.data.batch.status !== "PUBLISHED") {
      return payslipError("WORKDAY_PAYSLIP_NOT_PUBLISHED");
    }
    if (existingRes.data.batch.is_stale) {
      return payslipError("WORKDAY_PAYSLIP_STALE");
    }
    if (!existingRes.data.batch.can_mark_paid) {
      return payslipError("WORKDAY_DISBURSE_FORBIDDEN");
    }
  }

  const rawContentType = request.headers.get("content-type") ?? "";
  const contentType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";

  let paymentNote: string | null = null;
  let evidenceKey: string | null = null;
  let evidenceFileName: string | null = null;
  let evidenceMimeType: string | null = null;
  let evidenceByteSize: number | null = null;
  let evidenceSha256: string | null = null;
  const extraUncUploads: Array<{
    r2_object_key: string;
    file_name: string;
    mime_type: string;
    byte_size: number;
    sha256: string;
  }> = [];

  if (contentType === "multipart/form-data") {
    const bounded = await readBoundedMultipartBody(
      request,
      MAX_MULTI_UPLOAD_TOTAL_BYTES + MULTIPART_OVERHEAD_BYTES,
    );
    if (!bounded.ok) {
      return payslipError("WORKDAY_EVIDENCE_INVALID");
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
      return payslipError("BODY_INVALID");
    }

    const rawNote = formData.get("payment_note");
    if (rawNote !== null) {
      if (typeof rawNote !== "string") return payslipError("WORKDAY_INVALID_INPUT");
      if (NOTE_CONTROL_CHAR_PATTERN.test(rawNote)) return payslipError("WORKDAY_INVALID_INPUT");
      const trimmed = rawNote.trim();
      if (trimmed.length > 1000) return payslipError("WORKDAY_INVALID_INPUT");
      paymentNote = trimmed.length > 0 ? trimmed : null;
    }

    const rawFiles = [
      ...formData.getAll("file"),
      ...formData.getAll("files"),
    ];
    if (rawFiles.length > MAX_MULTI_UPLOAD_FILES) {
      return payslipError("WORKDAY_EVIDENCE_INVALID");
    }
    const uploadedKeys: string[] = [];
    for (let idx = 0; idx < rawFiles.length; idx += 1) {
      const fileEntry = rawFiles[idx];
      if (!(fileEntry instanceof File)) {
        for (const k of uploadedKeys) {
          await dependencies.storage?.deleteWorkbook(k).catch(() => undefined);
        }
        return payslipError("WORKDAY_EVIDENCE_INVALID");
      }
      if (fileEntry.size < 12 || fileEntry.size > MAX_EVIDENCE_BYTES) {
        for (const k of uploadedKeys) {
          await dependencies.storage?.deleteWorkbook(k).catch(() => undefined);
        }
        return payslipError("WORKDAY_EVIDENCE_INVALID");
      }
      const bytes = new Uint8Array(await fileEntry.arrayBuffer());
      const detected = detectEvidenceMimeAndExt(bytes);
      if (!detected) {
        for (const k of uploadedKeys) {
          await dependencies.storage?.deleteWorkbook(k).catch(() => undefined);
        }
        return payslipError("WORKDAY_EVIDENCE_INVALID");
      }

      const storage = dependencies.storage;
      if (
        !storage ||
        !storage.available() ||
        !storage.buildPayslipEvidenceKey ||
        !storage.putObject
      ) {
        for (const k of uploadedKeys) {
          await dependencies.storage?.deleteWorkbook(k).catch(() => undefined);
        }
        return payslipError("WORKDAY_STORAGE_UNAVAILABLE");
      }

      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const uploadId = randomUUID();
      let key: string;
      try {
        key = storage.buildPayslipEvidenceKey(
          payslipBatchId,
          uploadId,
          detected.ext,
        );
        await storage.putObject({
          objectKey: key,
          bytes,
          contentType: detected.mimeType,
          sha256,
        });
        uploadedKeys.push(key);
      } catch {
        for (const k of uploadedKeys) {
          await storage.deleteWorkbook(k).catch(() => undefined);
        }
        return payslipError("WORKDAY_STORAGE_UNAVAILABLE");
      }
      const fileName = safeFilename(fileEntry.name || `unc.${detected.ext}`, detected.ext);
      if (idx === 0) {
        evidenceKey = key;
        evidenceFileName = fileName;
        evidenceMimeType = detected.mimeType;
        evidenceByteSize = bytes.byteLength;
        evidenceSha256 = sha256;
      } else {
        extraUncUploads.push({
          r2_object_key: key,
          file_name: fileName,
          mime_type: detected.mimeType,
          byte_size: bytes.byteLength,
          sha256,
        });
      }
    }
  } else if (contentType === "application/json") {
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) return parsed.response;
    const keys = Object.keys(parsed.body);
    if (keys.some((k) => k !== "payment_note")) {
      return payslipError("WORKDAY_INVALID_INPUT");
    }
    if ("payment_note" in parsed.body && parsed.body.payment_note !== null) {
      if (typeof parsed.body.payment_note !== "string") {
        return payslipError("WORKDAY_INVALID_INPUT");
      }
      if (NOTE_CONTROL_CHAR_PATTERN.test(parsed.body.payment_note)) {
        return payslipError("WORKDAY_INVALID_INPUT");
      }
      const trimmed = parsed.body.payment_note.trim();
      if (trimmed.length > 1000) return payslipError("WORKDAY_INVALID_INPUT");
      paymentNote = trimmed.length > 0 ? trimmed : null;
    }
  } else if (contentType !== "") {
    return payslipError("CONTENT_TYPE_INVALID");
  }

  const res = await dependencies.repository.markPayslipBatchPaid({
    ...actorRes.actor,
    payslip_batch_id: payslipBatchId,
    payment_evidence_r2_key: evidenceKey,
    payment_evidence_file_name: evidenceFileName,
    payment_evidence_mime_type: evidenceMimeType,
    payment_evidence_byte_size: evidenceByteSize,
    payment_evidence_sha256: evidenceSha256,
    payment_note: paymentNote,
  });

  if (!res.ok) {
    if (evidenceKey && dependencies.storage) {
      await dependencies.storage.deleteWorkbook(evidenceKey).catch(() => undefined);
    }
    for (const extra of extraUncUploads) {
      await dependencies.storage?.deleteWorkbook(extra.r2_object_key).catch(() => undefined);
    }
    return payslipError(res.code);
  }

  // Record any additional UNC images attached in the same mark-paid submission
  if (extraUncUploads.length > 0 && dependencies.repository.addPaymentEvidence) {
    for (const extra of extraUncUploads) {
      const addRes = await dependencies.repository.addPaymentEvidence({
        ...actorRes.actor,
        payslip_batch_id: payslipBatchId,
        evidence_role: "DISBURSEMENT_BILL",
        r2_object_key: extra.r2_object_key,
        file_name: extra.file_name,
        mime_type: extra.mime_type,
        byte_size: extra.byte_size,
        sha256: extra.sha256,
        note: paymentNote,
      });
      if (!addRes.ok) {
        await dependencies.storage?.deleteWorkbook(extra.r2_object_key).catch(() => undefined);
      }
    }
  }

  // Trigger #3 (fail-open): notify workers that payslip batch is marked PAID
  void notifyPayslipPaid({ payslip_batch_id: payslipBatchId }).catch(() => undefined);

  return payslipOk({
    batch: sanitizePayslipBatch(res.data.batch),
    paid_row_count: res.data.paid_row_count,
    cycle: res.data.cycle,
  });
}

export async function handlePreviewPayslipEvidence(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
  payslipBatchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isUuid(payslipBatchId)) return payslipError("WORKDAY_INVALID_INPUT");

  if (!dependencies.repository.getPayslipEvidenceContext) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const ctxRes = await dependencies.repository.getPayslipEvidenceContext({
    ...actorRes.actor,
    payslip_batch_id: payslipBatchId,
  });
  if (!ctxRes.ok) return payslipError(ctxRes.code);

  const storage = dependencies.storage;
  if (!storage || !storage.available() || !storage.getObjectBounded) {
    return payslipError("WORKDAY_STORAGE_UNAVAILABLE");
  }

  const bytes = await storage.getObjectBounded(
    ctxRes.data.storage_key,
    MAX_EVIDENCE_BYTES,
  );
  if (!bytes) {
    return payslipError("WORKDAY_EVIDENCE_NOT_FOUND");
  }

  const detected = detectEvidenceMimeAndExt(bytes);
  const safeMime = detected?.mimeType ?? "application/octet-stream";

  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Type": safeMime,
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": "inline",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

// ---------------------------------------------------------------------------
// Wave 2 — 4. Download Print-Ready Payout Sign Sheet Excel (.xlsx)
// ---------------------------------------------------------------------------

export async function handleDownloadPayslipSignSheet(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
  payslipBatchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isUuid(payslipBatchId)) return payslipError("WORKDAY_INVALID_INPUT");

  if (!dependencies.repository.getPayslipBatch) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.getPayslipBatch({
    ...actorRes.actor,
    payslip_batch_id: payslipBatchId,
  });
  if (!res.ok) return payslipError(res.code);

  const branding = dependencies.resolveBranding
    ? await dependencies.resolveBranding().catch(() => null)
    : null;

  const sheetInput = buildPayoutSignSheetInputFromBatchDetail(res.data);
  const bytes = await buildPayoutSignSheetXlsx(sheetInput, branding);
  const filename = buildPayoutSignSheetFilename(sheetInput);

  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: buildPayoutSignSheetDownloadHeaders(bytes.byteLength, filename),
  });
}

// ---------------------------------------------------------------------------
// Wave 2 — 5. Weekly Payroll Nominations (Candidates, Submit, List, Return, Create Payslip)
// ---------------------------------------------------------------------------

export async function handleListWeeklyCandidates(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return payslipError("WORKDAY_INVALID_QUERY");

  const allowed = new Set(["project_id", "subperiod_id", "search"]);
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || seen.has(key)) {
      return payslipError("WORKDAY_INVALID_QUERY");
    }
    seen.add(key);
  }

  const projectId = url.searchParams.get("project_id")?.trim() ?? "";
  const subperiodId = url.searchParams.get("subperiod_id")?.trim() ?? "";
  const rawSearch = url.searchParams.get("search")?.trim() ?? "";
  if (!PROJECT_ID_PATTERN.test(projectId) || !isUuid(subperiodId)) {
    return payslipError("WORKDAY_INVALID_QUERY");
  }
  if (rawSearch.length > 120 || NOTE_CONTROL_CHAR_PATTERN.test(rawSearch)) {
    return payslipError("WORKDAY_INVALID_QUERY");
  }

  if (!dependencies.repository.listWeeklyCandidates) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.listWeeklyCandidates({
    ...actorRes.actor,
    project_id: projectId,
    subperiod_id: subperiodId,
    search: rawSearch || null,
  });
  if (!res.ok) return payslipError(res.code);
  return payslipOk(res.data);
}

export async function handleListWeeklyNominations(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return payslipError("WORKDAY_INVALID_QUERY");

  const allowed = new Set([
    "project_id",
    "project_pay_period_id",
    "subperiod_id",
    "status",
  ]);
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || seen.has(key)) {
      return payslipError("WORKDAY_INVALID_QUERY");
    }
    seen.add(key);
  }

  const projectId = url.searchParams.get("project_id")?.trim() || null;
  if (projectId !== null && !PROJECT_ID_PATTERN.test(projectId)) {
    return payslipError("WORKDAY_INVALID_QUERY");
  }
  const projectPayPeriodId =
    url.searchParams.get("project_pay_period_id")?.trim() || null;
  if (projectPayPeriodId !== null && !isUuid(projectPayPeriodId)) {
    return payslipError("WORKDAY_INVALID_QUERY");
  }
  const subperiodId = url.searchParams.get("subperiod_id")?.trim() || null;
  if (subperiodId !== null && !isUuid(subperiodId)) {
    return payslipError("WORKDAY_INVALID_QUERY");
  }
  const rawStatus = url.searchParams.get("status")?.trim() || null;
  let status: WeeklyNominationStatus | null = null;
  if (rawStatus !== null) {
    if (!(WEEKLY_NOMINATION_STATUSES as readonly string[]).includes(rawStatus)) {
      return payslipError("WORKDAY_INVALID_QUERY");
    }
    status = rawStatus as WeeklyNominationStatus;
  }

  if (!dependencies.repository.listWeeklyNominations) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.listWeeklyNominations({
    ...actorRes.actor,
    project_id: projectId,
    project_pay_period_id: projectPayPeriodId,
    subperiod_id: subperiodId,
    status,
  });
  if (!res.ok) return payslipError(res.code);
  return payslipOk({
    nominations: res.data.nominations.map(sanitizeWeeklyNomination),
  });
}

function parseNominationRowsArray(
  rawRows: unknown,
):
  | {
      ok: true;
      rows: Array<{
        worker_entry_id: string;
        submitted_work_hours: number;
        submitted_workdays: number;
        pm_guaranteed?: boolean;
        pm_guarantee_note?: string | null;
      }>;
    }
  | { ok: false; code: WorkdayErrorCode } {
  if (!Array.isArray(rawRows) || rawRows.length === 0 || rawRows.length > 500) {
    return { ok: false, code: "WORKDAY_INVALID_INPUT" };
  }
  const out: Array<{
    worker_entry_id: string;
    submitted_work_hours: number;
    submitted_workdays: number;
    pm_guaranteed?: boolean;
    pm_guarantee_note?: string | null;
  }> = [];
  for (const item of rawRows) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, code: "WORKDAY_INVALID_INPUT" };
    }
    const obj = item as Record<string, unknown>;
    const workerEntryId =
      typeof obj.worker_entry_id === "string" ? obj.worker_entry_id.trim() : "";
    if (!isUuid(workerEntryId)) {
      return { ok: false, code: "WORKDAY_INVALID_INPUT" };
    }
    const hours = Number(obj.submitted_work_hours ?? 0);
    const workdays = Number(obj.submitted_workdays ?? 0);
    if (
      !Number.isFinite(hours) ||
      hours < 0 ||
      hours > 400 ||
      !Number.isFinite(workdays) ||
      workdays < 0 ||
      workdays > 31
    ) {
      return { ok: false, code: "WORKDAY_INVALID_INPUT" };
    }
    const pmGuaranteed = obj.pm_guaranteed === true;
    let pmGuaranteeNote: string | null = null;
    if (obj.pm_guarantee_note !== undefined && obj.pm_guarantee_note !== null) {
      if (typeof obj.pm_guarantee_note !== "string") {
        return { ok: false, code: "WORKDAY_INVALID_INPUT" };
      }
      if (NOTE_CONTROL_CHAR_PATTERN.test(obj.pm_guarantee_note)) {
        return { ok: false, code: "WORKDAY_INVALID_INPUT" };
      }
      const trimmed = obj.pm_guarantee_note.trim();
      if (trimmed.length > 500) {
        return { ok: false, code: "WORKDAY_INVALID_INPUT" };
      }
      pmGuaranteeNote = trimmed || null;
    }
    out.push({
      worker_entry_id: workerEntryId,
      submitted_work_hours: hours,
      submitted_workdays: workdays,
      pm_guaranteed: pmGuaranteed,
      pm_guarantee_note: pmGuaranteeNote,
    });
  }
  return { ok: true, rows: out };
}

export async function handleSubmitWeeklyNomination(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return payslipError("CSRF_REJECTED");

  if (!dependencies.repository.submitWeeklyNomination) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const rawContentType = request.headers.get("content-type") ?? "";
  const contentType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";

  let projectId = "";
  let subperiodId = "";
  let pmAccuracyConfirmed = false;
  let pmNote: string | null = null;
  let rawRows: unknown = null;
  const attachments: WeeklyNominationTimesheetAttachment[] = [];
  const uploadedKeys: string[] = [];

  if (contentType === "application/json") {
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) return parsed.response;
    projectId =
      typeof parsed.body.project_id === "string"
        ? parsed.body.project_id.trim()
        : "";
    subperiodId =
      typeof parsed.body.subperiod_id === "string"
        ? parsed.body.subperiod_id.trim()
        : "";
    pmAccuracyConfirmed = parsed.body.pm_accuracy_confirmed === true;
    rawRows = parsed.body.rows;
    if (parsed.body.pm_note !== undefined && parsed.body.pm_note !== null) {
      if (
        typeof parsed.body.pm_note !== "string" ||
        NOTE_CONTROL_CHAR_PATTERN.test(parsed.body.pm_note)
      ) {
        return payslipError("WORKDAY_INVALID_INPUT");
      }
      const trimmed = parsed.body.pm_note.trim();
      if (trimmed.length > 1000) return payslipError("WORKDAY_INVALID_INPUT");
      pmNote = trimmed || null;
    }
  } else if (contentType === "multipart/form-data") {
    const bounded = await readBoundedMultipartBody(
      request,
      MAX_MULTI_UPLOAD_TOTAL_BYTES + MULTIPART_OVERHEAD_BYTES,
    );
    if (!bounded.ok) return payslipError("BODY_INVALID");

    let formData: FormData;
    try {
      const reconstructed = new Request(request.url, {
        method: "POST",
        headers: { "content-type": rawContentType },
        body: Buffer.from(bounded.bytes),
      });
      formData = await reconstructed.formData();
    } catch {
      return payslipError("BODY_INVALID");
    }

    projectId =
      typeof formData.get("project_id") === "string"
        ? String(formData.get("project_id")).trim()
        : "";
    subperiodId =
      typeof formData.get("subperiod_id") === "string"
        ? String(formData.get("subperiod_id")).trim()
        : "";
    const rawConfirm = formData.get("pm_accuracy_confirmed");
    pmAccuracyConfirmed = rawConfirm === "true" || rawConfirm === "1";

    const rawNote = formData.get("pm_note");
    if (rawNote !== null) {
      if (typeof rawNote !== "string" || NOTE_CONTROL_CHAR_PATTERN.test(rawNote)) {
        return payslipError("WORKDAY_INVALID_INPUT");
      }
      const trimmed = rawNote.trim();
      if (trimmed.length > 1000) return payslipError("WORKDAY_INVALID_INPUT");
      pmNote = trimmed || null;
    }

    const rowsField = formData.get("rows");
    if (typeof rowsField !== "string") {
      return payslipError("WORKDAY_INVALID_INPUT");
    }
    try {
      rawRows = JSON.parse(rowsField) as unknown;
    } catch {
      return payslipError("BODY_INVALID");
    }

    if (!PROJECT_ID_PATTERN.test(projectId) || !isUuid(subperiodId)) {
      return payslipError("WORKDAY_INVALID_INPUT");
    }

    // Verify PM project scope before writing files to R2 (matches strict PM-only DB RPC)
    const accessRes = await dependencies.repository.getActorAccess(actorRes.actor);
    if (!accessRes.ok) return payslipError(accessRes.code);
    if (!accessRes.data.managed_project_ids.includes(projectId)) {
      return payslipError("WEEKLY_NOMINATION_PM_ONLY");
    }

    const rawFiles = [
      ...formData.getAll("attachments"),
      ...formData.getAll("files"),
      ...formData.getAll("file"),
    ];
    if (rawFiles.length > MAX_MULTI_UPLOAD_FILES) {
      return payslipError("WORKDAY_EVIDENCE_INVALID");
    }
    for (const fileEntry of rawFiles) {
      if (!(fileEntry instanceof File)) {
        for (const k of uploadedKeys) {
          await dependencies.storage?.deleteWorkbook(k).catch(() => undefined);
        }
        return payslipError("WORKDAY_EVIDENCE_INVALID");
      }
      if (fileEntry.size < 8 || fileEntry.size > MAX_EVIDENCE_BYTES) {
        for (const k of uploadedKeys) {
          await dependencies.storage?.deleteWorkbook(k).catch(() => undefined);
        }
        return payslipError("WORKDAY_EVIDENCE_INVALID");
      }
      const bytes = new Uint8Array(await fileEntry.arrayBuffer());
      const detected = detectTimesheetAttachmentMimeAndExt(bytes);
      if (!detected) {
        for (const k of uploadedKeys) {
          await dependencies.storage?.deleteWorkbook(k).catch(() => undefined);
        }
        return payslipError("WORKDAY_EVIDENCE_INVALID");
      }
      const storage = dependencies.storage;
      if (
        !storage ||
        !storage.available() ||
        !storage.buildWeeklyTimesheetKey ||
        !storage.putObject
      ) {
        for (const k of uploadedKeys) {
          await dependencies.storage?.deleteWorkbook(k).catch(() => undefined);
        }
        return payslipError("WORKDAY_STORAGE_UNAVAILABLE");
      }
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const uploadId = randomUUID();
      try {
        const key = storage.buildWeeklyTimesheetKey(
          subperiodId,
          uploadId,
          detected.ext,
        );
        await storage.putObject({
          objectKey: key,
          bytes,
          contentType: detected.mimeType,
          sha256,
        });
        uploadedKeys.push(key);
        attachments.push({
          r2_object_key: key,
          file_name: safeFilename(
            fileEntry.name || `bang_cong_tuan.${detected.ext}`,
            detected.ext,
          ),
          mime_type: detected.mimeType,
          byte_size: bytes.byteLength,
          sha256,
        });
      } catch {
        for (const k of uploadedKeys) {
          await storage.deleteWorkbook(k).catch(() => undefined);
        }
        return payslipError("WORKDAY_STORAGE_UNAVAILABLE");
      }
    }
  } else {
    return payslipError("CONTENT_TYPE_INVALID");
  }

  if (!PROJECT_ID_PATTERN.test(projectId) || !isUuid(subperiodId)) {
    for (const k of uploadedKeys) {
      await dependencies.storage?.deleteWorkbook(k).catch(() => undefined);
    }
    return payslipError("WORKDAY_INVALID_INPUT");
  }

  if (!pmAccuracyConfirmed) {
    for (const k of uploadedKeys) {
      await dependencies.storage?.deleteWorkbook(k).catch(() => undefined);
    }
    return payslipError("WEEKLY_NOMINATION_ACCURACY_CONFIRM_REQUIRED");
  }

  const parsedRows = parseNominationRowsArray(rawRows);
  if (!parsedRows.ok) {
    for (const k of uploadedKeys) {
      await dependencies.storage?.deleteWorkbook(k).catch(() => undefined);
    }
    return payslipError(parsedRows.code);
  }

  const res = await dependencies.repository.submitWeeklyNomination({
    ...actorRes.actor,
    project_id: projectId,
    subperiod_id: subperiodId,
    pm_accuracy_confirmed: pmAccuracyConfirmed,
    rows: parsedRows.rows,
    timesheet_attachments: attachments,
    pm_note: pmNote,
  });

  if (!res.ok) {
    for (const k of uploadedKeys) {
      await dependencies.storage?.deleteWorkbook(k).catch(() => undefined);
    }
    return payslipError(res.code);
  }

  return payslipOk(
    {
      nomination: sanitizeWeeklyNomination(res.data.nomination),
      rows: res.data.rows,
    },
    201,
  );
}

export async function handleReturnWeeklyNomination(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
  nominationId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return payslipError("CSRF_REJECTED");
  if (!isUuid(nominationId)) return payslipError("WORKDAY_INVALID_INPUT");

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return payslipError("CONTENT_TYPE_INVALID");
  }
  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return parsed.response;

  const rawReason = parsed.body.return_reason;
  const reason = typeof rawReason === "string" ? rawReason.trim() : "";
  if (
    reason.length < 3 ||
    reason.length > 500 ||
    NOTE_CONTROL_CHAR_PATTERN.test(reason)
  ) {
    return payslipError("WORKDAY_INVALID_INPUT");
  }

  if (!dependencies.repository.returnWeeklyNomination) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.returnWeeklyNomination({
    ...actorRes.actor,
    nomination_id: nominationId,
    return_reason: reason,
  });
  if (!res.ok) return payslipError(res.code);
  return payslipOk(res.data);
}

export async function handleCreateWeeklyPayslipFromNomination(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
  nominationId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return payslipError("CSRF_REJECTED");
  if (!isUuid(nominationId)) return payslipError("WORKDAY_INVALID_INPUT");

  if (!dependencies.repository.createWeeklyPayslipBatch) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return payslipError("CONTENT_TYPE_INVALID");
  }
  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return parsed.response;

  const projectId =
    typeof parsed.body.project_id === "string"
      ? parsed.body.project_id.trim()
      : "";
  const subperiodId =
    typeof parsed.body.subperiod_id === "string"
      ? parsed.body.subperiod_id.trim()
      : "";
  const rawScope =
    typeof parsed.body.payout_scope === "string"
      ? parsed.body.payout_scope.trim()
      : "PM_HANDOVER";

  if (
    !PROJECT_ID_PATTERN.test(projectId) ||
    !isUuid(subperiodId) ||
    !(PAYSLIP_PAYOUT_SCOPES as readonly string[]).includes(rawScope)
  ) {
    return payslipError("WORKDAY_INVALID_INPUT");
  }

  if (
    !Array.isArray(parsed.body.rows) ||
    parsed.body.rows.length === 0 ||
    parsed.body.rows.length > 500
  ) {
    return payslipError("WORKDAY_INVALID_INPUT");
  }

  const normalizedRows: Array<Record<string, unknown>> = [];
  for (const rawRow of parsed.body.rows) {
    if (!rawRow || typeof rawRow !== "object" || Array.isArray(rawRow)) {
      return payslipError("WORKDAY_INVALID_INPUT");
    }
    const r = rawRow as Record<string, unknown>;
    const workerEntryId =
      typeof r.worker_entry_id === "string" ? r.worker_entry_id.trim() : "";
    if (!isUuid(workerEntryId)) {
      return payslipError("WORKDAY_INVALID_INPUT");
    }
    const base = Number(r.base_salary_vnd ?? 0);
    const ot = Number(r.overtime_salary_vnd ?? 0);
    const allowance = Number(r.allowance_bonus_vnd ?? 0);
    const gross =
      r.gross_income_vnd !== undefined && r.gross_income_vnd !== null
        ? Number(r.gross_income_vnd)
        : base + ot + allowance;
    const otherDed = Number(r.other_deduction_vnd ?? 0);
    const net =
      r.net_pay_vnd !== undefined && r.net_pay_vnd !== null
        ? Number(r.net_pay_vnd)
        : Math.max(0, gross - otherDed);
    if (
      ![base, ot, allowance, gross, otherDed, net].every(
        (v) => Number.isFinite(v) && v >= 0,
      )
    ) {
      return payslipError("WORKDAY_INVALID_INPUT");
    }
    const hours =
      r.total_work_hours !== undefined && r.total_work_hours !== null
        ? Number(r.total_work_hours)
        : null;
    const days =
      r.total_workdays !== undefined && r.total_workdays !== null
        ? Number(r.total_workdays)
        : null;
    if (
      (hours !== null && (!Number.isFinite(hours) || hours < 0)) ||
      (days !== null && (!Number.isFinite(days) || days < 0))
    ) {
      return payslipError("WORKDAY_INVALID_INPUT");
    }
    const payoutChannel =
      r.payout_channel === "COMPANY_DIRECT_TRANSFER"
        ? "COMPANY_DIRECT_TRANSFER"
        : "PM_HANDOVER";

    normalizedRows.push({
      worker_entry_id: workerEntryId,
      ...(hours !== null ? { total_work_hours: hours } : {}),
      ...(days !== null ? { total_workdays: days } : {}),
      base_salary_vnd: Math.round(base),
      overtime_salary_vnd: Math.round(ot),
      allowance_bonus_vnd: Math.round(allowance),
      gross_income_vnd: Math.round(gross),
      other_deduction_vnd: Math.round(otherDed),
      net_pay_vnd: Math.round(net),
      payout_channel: payoutChannel,
      ...(typeof r.pm_guaranteed === "boolean"
        ? { pm_guaranteed: r.pm_guaranteed }
        : {}),
      ...(typeof r.pm_guarantee_note === "string"
        ? { pm_guarantee_note: r.pm_guarantee_note.trim() || null }
        : {}),
      ...(typeof r.note_raw === "string"
        ? { note_raw: r.note_raw.trim() || null }
        : {}),
    });
  }

  const res = await dependencies.repository.createWeeklyPayslipBatch({
    ...actorRes.actor,
    project_id: projectId,
    subperiod_id: subperiodId,
    nomination_id: nominationId,
    payout_scope: rawScope as PayslipPayoutScope,
    rows: normalizedRows,
  });
  if (!res.ok) return payslipError(res.code);

  return payslipOk(
    {
      batch: sanitizePayslipBatch(res.data.batch),
      rows: res.data.rows,
    },
    201,
  );
}

// ---------------------------------------------------------------------------
// Wave 2 — 6. Worker Payroll Mode Switch (Snapshot, Switch, Transitions)
// ---------------------------------------------------------------------------

export async function handleGetWorkerPayrollModeSnapshot(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return payslipError("WORKDAY_INVALID_QUERY");

  const allowed = new Set(["worker_entry_id"]);
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || seen.has(key)) {
      return payslipError("WORKDAY_INVALID_QUERY");
    }
    seen.add(key);
  }

  const workerEntryId = url.searchParams.get("worker_entry_id")?.trim() ?? "";
  if (!isUuid(workerEntryId)) return payslipError("WORKDAY_INVALID_QUERY");

  if (!dependencies.repository.getWorkerPayrollModeSwitchSnapshot) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.getWorkerPayrollModeSwitchSnapshot({
    ...actorRes.actor,
    worker_entry_id: workerEntryId,
  });
  if (!res.ok) return payslipError(res.code);
  return payslipOk(res.data);
}

export async function handleSwitchWorkerPayrollMode(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return payslipError("CSRF_REJECTED");

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return payslipError("CONTENT_TYPE_INVALID");
  }
  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return parsed.response;

  const workerEntryId =
    typeof parsed.body.worker_entry_id === "string"
      ? parsed.body.worker_entry_id.trim()
      : "";
  const toMode =
    typeof parsed.body.to_mode === "string" ? parsed.body.to_mode.trim() : "";
  const effectiveFromDate =
    typeof parsed.body.effective_from_date === "string"
      ? parsed.body.effective_from_date.trim()
      : "";
  const reasonNote =
    typeof parsed.body.reason_note === "string"
      ? parsed.body.reason_note.trim()
      : "";

  if (
    !isUuid(workerEntryId) ||
    (toMode !== "MONTHLY_ADVANCE" && toMode !== "WEEKLY_PAYROLL") ||
    !ISO_DATE_PATTERN.test(effectiveFromDate) ||
    reasonNote.length < 3 ||
    reasonNote.length > 500 ||
    NOTE_CONTROL_CHAR_PATTERN.test(reasonNote)
  ) {
    return payslipError("WORKDAY_INVALID_INPUT");
  }

  if (!dependencies.repository.switchWorkerPayrollMode) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.switchWorkerPayrollMode({
    ...actorRes.actor,
    worker_entry_id: workerEntryId,
    to_mode: toMode,
    effective_from_date: effectiveFromDate,
    reason_note: reasonNote,
  });
  if (!res.ok) return payslipError(res.code);
  return payslipOk(res.data, 200);
}

export async function handleListWorkerPayrollModeTransitions(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const url = parseUrl(request);
  if (!url) return payslipError("WORKDAY_INVALID_QUERY");

  const allowed = new Set(["project_id", "worker_entry_id", "limit"]);
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || seen.has(key)) {
      return payslipError("WORKDAY_INVALID_QUERY");
    }
    seen.add(key);
  }

  const projectId = url.searchParams.get("project_id")?.trim() || null;
  if (projectId !== null && !PROJECT_ID_PATTERN.test(projectId)) {
    return payslipError("WORKDAY_INVALID_QUERY");
  }
  const workerEntryId = url.searchParams.get("worker_entry_id")?.trim() || null;
  if (workerEntryId !== null && !isUuid(workerEntryId)) {
    return payslipError("WORKDAY_INVALID_QUERY");
  }
  const rawLimit = url.searchParams.get("limit")?.trim() || null;
  let limit = 50;
  if (rawLimit !== null) {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1 || n > 200) {
      return payslipError("WORKDAY_INVALID_QUERY");
    }
    limit = n;
  }

  if (!dependencies.repository.listWorkerPayrollModeTransitions) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.listWorkerPayrollModeTransitions({
    ...actorRes.actor,
    project_id: projectId,
    worker_entry_id: workerEntryId,
    limit,
  });
  if (!res.ok) return payslipError(res.code);
  return payslipOk(res.data);
}

// ---------------------------------------------------------------------------
// Wave 2 — 7. Two-Tier Payment Evidences (List, Multi-Upload, Preview, Review)
// ---------------------------------------------------------------------------

export async function handleListPayslipPaymentEvidences(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
  payslipBatchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isUuid(payslipBatchId)) return payslipError("WORKDAY_INVALID_INPUT");

  if (!dependencies.repository.listPaymentEvidences) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.listPaymentEvidences({
    ...actorRes.actor,
    payslip_batch_id: payslipBatchId,
  });
  if (!res.ok) return payslipError(res.code);
  return payslipOk(res.data);
}

function parseUuidArrayField(formData: FormData, fieldName: string): string[] | null {
  const allVals = formData.getAll(fieldName);
  if (allVals.length === 0) return [];
  const collected: string[] = [];
  for (const val of allVals) {
    if (typeof val !== "string") return null;
    const trimmed = val.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (!Array.isArray(parsed)) return null;
        for (const item of parsed) {
          if (typeof item !== "string" || !isUuid(item.trim())) return null;
          collected.push(item.trim());
        }
      } catch {
        return null;
      }
    } else if (trimmed.includes(",")) {
      for (const part of trimmed.split(",")) {
        const p = part.trim();
        if (!p) continue;
        if (!isUuid(p)) return null;
        collected.push(p);
      }
    } else {
      if (!isUuid(trimmed)) return null;
      collected.push(trimmed);
    }
  }
  return Array.from(new Set(collected));
}

export async function handleUploadPayslipPaymentEvidences(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
  payslipBatchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return payslipError("CSRF_REJECTED");
  if (!isUuid(payslipBatchId)) return payslipError("WORKDAY_INVALID_INPUT");

  if (!dependencies.repository.addPaymentEvidence) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const rawContentType = request.headers.get("content-type") ?? "";
  const contentType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "multipart/form-data") {
    return payslipError("CONTENT_TYPE_INVALID");
  }

  const bounded = await readBoundedMultipartBody(
    request,
    MAX_MULTI_UPLOAD_TOTAL_BYTES + MULTIPART_OVERHEAD_BYTES,
  );
  if (!bounded.ok) {
    return payslipError("WORKDAY_EVIDENCE_INVALID");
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
    return payslipError("BODY_INVALID");
  }

  const rawRole =
    typeof formData.get("evidence_role") === "string"
      ? String(formData.get("evidence_role")).trim()
      : "";
  if (!(PAYMENT_EVIDENCE_ROLES as readonly string[]).includes(rawRole)) {
    return payslipError("WORKDAY_INVALID_INPUT");
  }
  const evidenceRole = rawRole as PaymentEvidenceRole;

  // Ironclad API-layer PII visibility guard (mirrors DB CHECK constraint!)
  const rawVisibility = formData.get("visibility");
  if (rawVisibility !== null && rawVisibility !== "") {
    if (typeof rawVisibility !== "string") {
      return payslipError("WORKDAY_INVALID_INPUT");
    }
    const vis = rawVisibility.trim();
    if (vis !== "INTERNAL_ONLY" && vis !== "WORKER_VISIBLE") {
      return payslipError("WORKDAY_INVALID_INPUT");
    }
    if (vis === "WORKER_VISIBLE" && evidenceRole !== "PM_INDIVIDUAL_PROOF") {
      return payslipError("WORKDAY_EVIDENCE_VISIBILITY_FORBIDDEN");
    }
  }

  const rowIds = parseUuidArrayField(formData, "payslip_row_ids");
  if (rowIds === null) return payslipError("WORKDAY_INVALID_INPUT");

  if (evidenceRole === "PM_INDIVIDUAL_PROOF" && rowIds.length !== 1) {
    return payslipError("WORKDAY_INDIVIDUAL_PROOF_SINGLE_ROW_ONLY");
  }
  if (evidenceRole === "PM_GROUP_SHEET" && rowIds.length < 1) {
    return payslipError("WORKDAY_INVALID_INPUT");
  }

  const rawNote = formData.get("note");
  let note: string | null = null;
  if (rawNote !== null) {
    if (typeof rawNote !== "string" || NOTE_CONTROL_CHAR_PATTERN.test(rawNote)) {
      return payslipError("WORKDAY_INVALID_INPUT");
    }
    const trimmed = rawNote.trim();
    if (trimmed.length > 500) return payslipError("WORKDAY_INVALID_INPUT");
    note = trimmed || null;
  }

  const rawFiles = [
    ...formData.getAll("files"),
    ...formData.getAll("file"),
  ];
  if (rawFiles.length === 0 || rawFiles.length > MAX_MULTI_UPLOAD_FILES) {
    return payslipError("WORKDAY_EVIDENCE_INVALID");
  }

  // Pre-verify batch access before touching R2
  if (dependencies.repository.getPayslipBatch) {
    const batchRes = await dependencies.repository.getPayslipBatch({
      ...actorRes.actor,
      payslip_batch_id: payslipBatchId,
    });
    if (!batchRes.ok) return payslipError(batchRes.code);
    if (batchRes.data.batch.is_stale) {
      return payslipError("WORKDAY_PAYSLIP_STALE");
    }
    if (
      evidenceRole === "DISBURSEMENT_BILL" &&
      batchRes.data.batch.status !== "PUBLISHED" &&
      batchRes.data.batch.status !== "PAID"
    ) {
      return payslipError("WORKDAY_PAYSLIP_NOT_PUBLISHED");
    }
    if (
      evidenceRole === "DISBURSEMENT_BILL" &&
      batchRes.data.batch.can_add_disbursement_bill === false
    ) {
      return payslipError("WORKDAY_DISBURSE_FORBIDDEN");
    }
  }

  const storage = dependencies.storage;
  if (
    !storage ||
    !storage.available() ||
    !storage.buildPayslipEvidenceKey ||
    !storage.putObject
  ) {
    return payslipError("WORKDAY_STORAGE_UNAVAILABLE");
  }

  const prepared: Array<{
    bytes: Uint8Array;
    mimeType: string;
    ext: string;
    fileName: string;
    sha256: string;
  }> = [];
  for (const fileEntry of rawFiles) {
    if (!(fileEntry instanceof File)) {
      return payslipError("WORKDAY_EVIDENCE_INVALID");
    }
    if (fileEntry.size < 12 || fileEntry.size > MAX_EVIDENCE_BYTES) {
      return payslipError("WORKDAY_EVIDENCE_INVALID");
    }
    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    const detected = detectEvidenceMimeAndExt(bytes);
    if (!detected) {
      return payslipError("WORKDAY_EVIDENCE_INVALID");
    }
    prepared.push({
      bytes,
      mimeType: detected.mimeType,
      ext: detected.ext,
      fileName: safeFilename(
        fileEntry.name || `chung_tu.${detected.ext}`,
        detected.ext,
      ),
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }

  const createdEvidences: unknown[] = [];
  let latestProgress: unknown = null;

  for (const item of prepared) {
    const uploadId = randomUUID();
    let objectKey: string;
    try {
      objectKey = storage.buildPayslipEvidenceKey(
        payslipBatchId,
        uploadId,
        item.ext,
      );
      await storage.putObject({
        objectKey,
        bytes: item.bytes,
        contentType: item.mimeType,
        sha256: item.sha256,
      });
    } catch {
      return payslipError("WORKDAY_STORAGE_UNAVAILABLE");
    }

    const addRes = await dependencies.repository.addPaymentEvidence({
      ...actorRes.actor,
      payslip_batch_id: payslipBatchId,
      evidence_role: evidenceRole,
      r2_object_key: objectKey,
      file_name: item.fileName,
      mime_type: item.mimeType,
      byte_size: item.bytes.byteLength,
      sha256: item.sha256,
      note,
      payslip_row_ids: evidenceRole === "DISBURSEMENT_BILL" ? null : rowIds,
    });
    if (!addRes.ok) {
      await storage.deleteWorkbook(objectKey).catch(() => undefined);
      return payslipError(addRes.code);
    }
    createdEvidences.push(addRes.data.evidence);
    latestProgress = addRes.data.batch_proof_progress;
  }

  return payslipOk(
    {
      evidences: createdEvidences,
      batch_proof_progress: latestProgress,
    },
    201,
  );
}

export async function handlePreviewPayslipPaymentEvidence(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
  payslipBatchId: string,
  evidenceId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isUuid(payslipBatchId) || !isUuid(evidenceId)) {
    return payslipError("WORKDAY_INVALID_INPUT");
  }

  if (!dependencies.repository.getPaymentEvidenceContext) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const ctxRes = await dependencies.repository.getPaymentEvidenceContext({
    ...actorRes.actor,
    evidence_id: evidenceId,
  });
  if (!ctxRes.ok) return payslipError(ctxRes.code);

  // Prevent cross-batch IDOR
  if (ctxRes.data.payslip_batch_id !== payslipBatchId) {
    return payslipError("WORKDAY_EVIDENCE_NOT_FOUND");
  }

  const storage = dependencies.storage;
  if (!storage || !storage.available() || !storage.getObjectBounded) {
    return payslipError("WORKDAY_STORAGE_UNAVAILABLE");
  }

  const bytes = await storage.getObjectBounded(
    ctxRes.data.storage_key,
    MAX_EVIDENCE_BYTES,
  );
  if (!bytes) {
    return payslipError("WORKDAY_EVIDENCE_NOT_FOUND");
  }

  const detected = detectEvidenceMimeAndExt(bytes);
  const safeMime = detected?.mimeType ?? "application/octet-stream";

  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Type": safeMime,
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": "inline",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

export async function handleReviewPayslipPaymentEvidences(
  request: Request,
  dependencies: WorkdayPayslipApiDependencies,
  payslipBatchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return payslipError("CSRF_REJECTED");
  if (!isUuid(payslipBatchId)) return payslipError("WORKDAY_INVALID_INPUT");

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return payslipError("CONTENT_TYPE_INVALID");
  }
  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return parsed.response;

  const decision = parsed.body.decision;
  if (decision !== "APPROVE" && decision !== "NEEDS_REUPLOAD") {
    return payslipError("WORKDAY_INVALID_INPUT");
  }

  let evidenceId: string | null = null;
  if (parsed.body.evidence_id !== undefined && parsed.body.evidence_id !== null) {
    if (
      typeof parsed.body.evidence_id !== "string" ||
      !isUuid(parsed.body.evidence_id.trim())
    ) {
      return payslipError("WORKDAY_INVALID_INPUT");
    }
    evidenceId = parsed.body.evidence_id.trim();
  }

  let payslipRowIds: string[] | null = null;
  if (parsed.body.payslip_row_ids !== undefined && parsed.body.payslip_row_ids !== null) {
    if (!Array.isArray(parsed.body.payslip_row_ids)) {
      return payslipError("WORKDAY_INVALID_INPUT");
    }
    const validIds: string[] = [];
    for (const item of parsed.body.payslip_row_ids) {
      if (typeof item !== "string" || !isUuid(item.trim())) {
        return payslipError("WORKDAY_INVALID_INPUT");
      }
      validIds.push(item.trim());
    }
    payslipRowIds = Array.from(new Set(validIds));
  }

  if (!evidenceId && (!payslipRowIds || payslipRowIds.length === 0)) {
    return payslipError("WORKDAY_INVALID_INPUT");
  }

  let reviewNote: string | null = null;
  if (parsed.body.review_note !== undefined && parsed.body.review_note !== null) {
    if (
      typeof parsed.body.review_note !== "string" ||
      NOTE_CONTROL_CHAR_PATTERN.test(parsed.body.review_note)
    ) {
      return payslipError("WORKDAY_INVALID_INPUT");
    }
    const trimmed = parsed.body.review_note.trim();
    if (trimmed.length > 500) return payslipError("WORKDAY_INVALID_INPUT");
    reviewNote = trimmed || null;
  }

  if (decision === "NEEDS_REUPLOAD" && (!reviewNote || reviewNote.length < 3)) {
    return payslipError("WORKDAY_INVALID_INPUT");
  }

  if (!dependencies.repository.reviewPmProof) {
    return payslipError("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.reviewPmProof({
    ...actorRes.actor,
    payslip_batch_id: payslipBatchId,
    decision,
    payslip_row_ids: payslipRowIds,
    evidence_id: evidenceId,
    review_note: reviewNote,
  });
  if (!res.ok) return payslipError(res.code);
  return payslipOk(res.data);
}
