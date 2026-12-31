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
  workdayErrorMessage,
  workdayHttpStatusForError,
  type WorkdayActorAccess,
  type WorkdayErrorCode,
  type WorkdayPayslipBatch,
} from "./contract.ts";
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

const MAX_JSON_BYTES = 64 * 1024;
const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
const MULTIPART_OVERHEAD_BYTES = 256 * 1024;
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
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

  if (contentType === "multipart/form-data") {
    const bounded = await readBoundedMultipartBody(
      request,
      MAX_EVIDENCE_BYTES + MULTIPART_OVERHEAD_BYTES,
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

    const fileEntry = formData.get("file");
    if (fileEntry !== null) {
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

      const storage = dependencies.storage;
      if (
        !storage ||
        !storage.available() ||
        !storage.buildPayslipEvidenceKey ||
        !storage.putObject
      ) {
        return payslipError("WORKDAY_STORAGE_UNAVAILABLE");
      }

      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const uploadId = randomUUID();
      try {
        evidenceKey = storage.buildPayslipEvidenceKey(
          payslipBatchId,
          uploadId,
          detected.ext,
        );
        await storage.putObject({
          objectKey: evidenceKey,
          bytes,
          contentType: detected.mimeType,
          sha256,
        });
      } catch {
        return payslipError("WORKDAY_STORAGE_UNAVAILABLE");
      }
      evidenceFileName = safeFilename(fileEntry.name || `unc.${detected.ext}`, detected.ext);
      evidenceMimeType = detected.mimeType;
      evidenceByteSize = bytes.byteLength;
      evidenceSha256 = sha256;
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
    return payslipError(res.code);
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
