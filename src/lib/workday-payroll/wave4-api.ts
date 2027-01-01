import "server-only";

import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  BANK_STK_BACKFILL_MAX_FILE_BYTES,
  parseBankStkBackfillWorkbook,
} from "./bank-stk-backfill-xlsx.ts";
import {
  workdayErrorMessage,
  workdayHttpStatusForError,
  type BackfillFactoryCodesInputItem,
  type BankBackfillApplyInputItem,
  type BccOffboardingInputItem,
  type WorkdayErrorCode,
} from "./contract.ts";
import type { WorkdayActorRef, WorkdayPayrollRepository } from "./repository.ts";

const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MULTIPART_OVERHEAD_BYTES = 256 * 1024;
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ACCOUNT_NUMBER_PATTERN = /^[A-Z0-9]{4,32}$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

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

export type Wave4PayrollApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: WorkdayPayrollRepository;
};

function wave4Error(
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

function wave4Ok<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  return DISALLOWED_AUTHORITY_HEADERS.some((h) => request.headers.get(h) !== null);
}

async function resolveActor(
  request: Request,
  dependencies: Wave4PayrollApiDependencies,
): Promise<{ ok: true; actor: WorkdayActorRef } | { ok: false; response: Response }> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return { ok: false, response: wave4Error("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
  }

  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: wave4Error("WORKDAY_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? wave4Error("UNAUTHENTICATED")
          : wave4Error("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled !== true ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return { ok: false, response: wave4Error("ACTOR_NOT_AVAILABLE") };
  }
  if (actor.partner_account != null || actor.worker_account != null) {
    return { ok: false, response: wave4Error("WORKDAY_FORBIDDEN") };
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
    return { ok: false, response: wave4Error("BODY_INVALID") };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(rawBytes.bytes)) as unknown;
  } catch {
    return { ok: false, response: wave4Error("BODY_INVALID") };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, response: wave4Error("BODY_INVALID") };
  }
  try {
    if (!validateClientBusinessPayload(parsed).ok) {
      return { ok: false, response: wave4Error("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
    }
  } catch {
    return { ok: false, response: wave4Error("WORKDAY_INVALID_INPUT") };
  }
  return { ok: true, body: parsed as Record<string, unknown> };
}

function cleanOptionalText(
  raw: unknown,
  maxLen = 500,
): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string" || CONTROL_CHAR_PATTERN.test(raw)) {
    return { ok: false };
  }
  const trimmed = raw.trim();
  if (trimmed.length > maxLen) return { ok: false };
  return { ok: true, value: trimmed || null };
}

function normalizeAccountNumber(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const cleaned = String(raw).replace(/[\s\-–—.]/g, "").trim().toUpperCase();
  return ACCOUNT_NUMBER_PATTERN.test(cleaned) ? cleaned : null;
}

function stripRawCccdFromInputRow(raw: Record<string, unknown>): Record<string, unknown> {
  const clone: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const lower = k.toLowerCase();
    // Never forward raw national ID / CCCD fields to SQL RPCs
    if (
      lower === "cccd" ||
      lower === "cmnd" ||
      lower === "national_id" ||
      lower === "national_id_raw" ||
      lower === "cccd_raw"
    ) {
      continue;
    }
    clone[k] = v;
  }
  return clone;
}

// ---------------------------------------------------------------------------
// 1. GET /api/workday-payroll/batches/[batchId]/reconciliation
// ---------------------------------------------------------------------------

export async function handleGetBccReconciliationDiff(
  request: Request,
  dependencies: Wave4PayrollApiDependencies,
  batchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;

  const cleanBatchId = typeof batchId === "string" ? batchId.trim() : "";
  if (!isUuid(cleanBatchId)) return wave4Error("WORKDAY_INVALID_INPUT");

  if (!dependencies.repository.getBccReconciliationDiff) {
    return wave4Error("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.getBccReconciliationDiff({
    ...actorRes.actor,
    batch_id: cleanBatchId,
  });
  if (!res.ok) return wave4Error(res.code);
  return wave4Ok(res.data);
}

// ---------------------------------------------------------------------------
// 2. POST /api/workday-payroll/batches/[batchId]/reconciliation/backfill-factory-codes
// ---------------------------------------------------------------------------

export async function handleBackfillFactoryCodes(
  request: Request,
  dependencies: Wave4PayrollApiDependencies,
  batchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return wave4Error("CSRF_REJECTED");

  const cleanBatchId = typeof batchId === "string" ? batchId.trim() : "";
  if (!isUuid(cleanBatchId)) return wave4Error("WORKDAY_INVALID_INPUT");

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return wave4Error("CONTENT_TYPE_INVALID");
  }

  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return parsed.response;

  const overwriteExisting = parsed.body.overwrite_existing === true;
  let items: BackfillFactoryCodesInputItem[] | null = null;

  if (parsed.body.items !== undefined && parsed.body.items !== null) {
    if (!Array.isArray(parsed.body.items)) {
      return wave4Error("WORKDAY_INVALID_INPUT");
    }
    if (parsed.body.items.length > 0) {
      items = [];
      for (const raw of parsed.body.items) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          return wave4Error("WORKDAY_INVALID_INPUT");
        }
        const rec = raw as Record<string, unknown>;
        const item: BackfillFactoryCodesInputItem = {};

        if (rec.row_id !== undefined && rec.row_id !== null && rec.row_id !== "") {
          if (typeof rec.row_id !== "string" || !isUuid(rec.row_id.trim())) {
            return wave4Error("WORKDAY_INVALID_INPUT");
          }
          item.row_id = rec.row_id.trim();
        }
        if (rec.entry_id !== undefined && rec.entry_id !== null && rec.entry_id !== "") {
          if (typeof rec.entry_id !== "string" || !isUuid(rec.entry_id.trim())) {
            return wave4Error("WORKDAY_INVALID_INPUT");
          }
          item.entry_id = rec.entry_id.trim();
        }
        if (!item.row_id && !item.entry_id) {
          return wave4Error("WORKDAY_INVALID_INPUT");
        }
        if (
          rec.factory_employee_code !== undefined &&
          rec.factory_employee_code !== null &&
          rec.factory_employee_code !== ""
        ) {
          const codeRes = cleanOptionalText(rec.factory_employee_code, 64);
          if (!codeRes.ok) return wave4Error("WORKDAY_INVALID_INPUT");
          if (codeRes.value) item.factory_employee_code = codeRes.value;
        }
        if (typeof rec.overwrite === "boolean") {
          item.overwrite = overwriteExisting && rec.overwrite === true;
        } else if (!overwriteExisting) {
          item.overwrite = false;
        }
        items.push(item);
      }
    }
  }

  if (!dependencies.repository.backfillFactoryCodes) {
    return wave4Error("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.backfillFactoryCodes({
    ...actorRes.actor,
    batch_id: cleanBatchId,
    items,
    overwrite_existing: overwriteExisting,
  });
  if (!res.ok) return wave4Error(res.code);
  return wave4Ok(res.data);
}

// ---------------------------------------------------------------------------
// 3. POST /api/workday-payroll/batches/[batchId]/reconciliation/offboard
// ---------------------------------------------------------------------------

export async function handleApplyBccOffboarding(
  request: Request,
  dependencies: Wave4PayrollApiDependencies,
  batchId: string,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return wave4Error("CSRF_REJECTED");

  const cleanBatchId = typeof batchId === "string" ? batchId.trim() : "";
  if (!isUuid(cleanBatchId)) return wave4Error("WORKDAY_INVALID_INPUT");

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return wave4Error("CONTENT_TYPE_INVALID");
  }

  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return parsed.response;

  const defaultReasonRes = cleanOptionalText(parsed.body.default_reason, 1000);
  if (!defaultReasonRes.ok) return wave4Error("WORKDAY_INVALID_INPUT");

  if (!Array.isArray(parsed.body.items) || parsed.body.items.length === 0) {
    return wave4Error("WORKDAY_INVALID_INPUT");
  }
  if (parsed.body.items.length > 500) {
    return wave4Error("WORKDAY_INVALID_INPUT");
  }

  const cleanItems: BccOffboardingInputItem[] = [];
  for (const raw of parsed.body.items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return wave4Error("WORKDAY_INVALID_INPUT");
    }
    const rec = raw as Record<string, unknown>;
    const entryId = typeof rec.entry_id === "string" ? rec.entry_id.trim() : "";
    if (!isUuid(entryId)) return wave4Error("WORKDAY_INVALID_INPUT");

    let leaveDate: string | null = null;
    if (rec.leave_date !== undefined && rec.leave_date !== null && rec.leave_date !== "") {
      if (typeof rec.leave_date !== "string" || !ISO_DATE_PATTERN.test(rec.leave_date.trim())) {
        return wave4Error("WORKDAY_INVALID_INPUT");
      }
      leaveDate = rec.leave_date.trim();
    }

    const reasonRes = cleanOptionalText(rec.reason, 4000);
    if (!reasonRes.ok) return wave4Error("WORKDAY_INVALID_INPUT");

    cleanItems.push({
      entry_id: entryId,
      ...(leaveDate ? { leave_date: leaveDate } : {}),
      ...(reasonRes.value ? { reason: reasonRes.value } : {}),
    });
  }

  if (!dependencies.repository.applyBccOffboarding) {
    return wave4Error("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.applyBccOffboarding({
    ...actorRes.actor,
    batch_id: cleanBatchId,
    items: cleanItems,
    default_reason: defaultReasonRes.value ?? "Đồng bộ nghỉ việc theo BCC nhà máy",
  });
  if (!res.ok) return wave4Error(res.code);
  return wave4Ok(res.data);
}

// ---------------------------------------------------------------------------
// 4. POST /api/workday-payroll/bank-backfill/preview (multipart .xlsx/.xls or JSON)
// ---------------------------------------------------------------------------

export async function handlePreviewBankBackfill(
  request: Request,
  dependencies: Wave4PayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return wave4Error("CSRF_REJECTED");

  if (!dependencies.repository.previewBankBackfill) {
    return wave4Error("WORKDAY_UNAVAILABLE");
  }

  const rawContentType = request.headers.get("content-type") ?? "";
  const contentType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";

  if (contentType === "application/json") {
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) return parsed.response;

    const projectId =
      typeof parsed.body.project_id === "string" ? parsed.body.project_id.trim() : "";
    if (!projectId || !PROJECT_ID_PATTERN.test(projectId)) {
      return wave4Error("WORKDAY_INVALID_INPUT");
    }
    if (!Array.isArray(parsed.body.rows) || parsed.body.rows.length === 0) {
      return wave4Error("WORKDAY_INVALID_INPUT");
    }
    if (parsed.body.rows.length > 5000) {
      return wave4Error("WORKDAY_INVALID_INPUT");
    }

    const sanitizedRows: Record<string, unknown>[] = [];
    for (const item of parsed.body.rows) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return wave4Error("WORKDAY_INVALID_INPUT");
      }
      sanitizedRows.push(stripRawCccdFromInputRow(item as Record<string, unknown>));
    }

    const previewRes = await dependencies.repository.previewBankBackfill({
      ...actorRes.actor,
      project_id: projectId,
      rows: sanitizedRows,
    });
    if (!previewRes.ok) return wave4Error(previewRes.code);
    return wave4Ok({
      workbook: null,
      preview: previewRes.data,
    });
  }

  if (contentType !== "multipart/form-data") {
    return wave4Error("CONTENT_TYPE_INVALID");
  }

  const bounded = await readBoundedMultipartBody(
    request,
    BANK_STK_BACKFILL_MAX_FILE_BYTES + MULTIPART_OVERHEAD_BYTES,
  );
  if (!bounded.ok) return wave4Error("BODY_INVALID");

  let formData: FormData;
  try {
    const reconstructed = new Request(request.url, {
      method: "POST",
      headers: { "content-type": rawContentType },
      body: Buffer.from(bounded.bytes),
    });
    formData = await reconstructed.formData();
  } catch {
    return wave4Error("BODY_INVALID");
  }

  const projectId =
    typeof formData.get("project_id") === "string"
      ? String(formData.get("project_id")).trim()
      : "";
  const rawSheetName = formData.get("sheet_name");
  const sheetName =
    typeof rawSheetName === "string" && rawSheetName.trim() ? rawSheetName.trim() : null;
  const fileEntry = formData.get("file");

  if (!projectId || !PROJECT_ID_PATTERN.test(projectId) || !(fileEntry instanceof File)) {
    return wave4Error("WORKDAY_INVALID_INPUT");
  }
  if (fileEntry.size === 0 || fileEntry.size > BANK_STK_BACKFILL_MAX_FILE_BYTES) {
    return wave4Error("WORKDAY_FILE_INVALID");
  }

  const fileBytes = new Uint8Array(await fileEntry.arrayBuffer());
  const fileName = (fileEntry.name || "bank_backfill.xlsx").slice(0, 180);

  const parsedWb = await parseBankStkBackfillWorkbook(fileBytes, fileName, {
    sheet_name: sheetName,
  });
  if (!parsedWb.ok) {
    return wave4Error("WORKDAY_FILE_INVALID", {
      error_code: parsedWb.error_code,
      message: parsedWb.error,
    });
  }

  const rpcRows = parsedWb.rows.map((r) => ({
    row_index: r.row_number,
    worker_name_raw: r.worker_name_raw,
    account_number: r.bank_account_number,
    bank_raw: r.bank_name_normalized || r.bank_name_raw,
    bank_short_raw: r.bank_code_hint || null,
    account_holder_name: r.account_holder_name || null,
    employee_code: r.worker_code_raw || r.employee_code_raw || null,
    factory_employee_code: r.employee_code_raw || null,
    cccd_hash: r.extracted_cccd_hash || null,
  }));

  const previewRes = await dependencies.repository.previewBankBackfill({
    ...actorRes.actor,
    project_id: projectId,
    rows: rpcRows,
  });
  if (!previewRes.ok) return wave4Error(previewRes.code);

  return wave4Ok({
    workbook: {
      file_name: parsedWb.file_name,
      file_ext: parsedWb.file_ext,
      selected_sheet_name: parsedWb.selected_sheet_name,
      sheets: parsedWb.sheets,
      parsed_row_count: parsedWb.rows.length,
      skipped_rows: parsedWb.skipped_rows,
      warnings: parsedWb.warnings,
    },
    preview: previewRes.data,
  });
}

// ---------------------------------------------------------------------------
// 5. POST /api/workday-payroll/bank-backfill/apply
// ---------------------------------------------------------------------------

export async function handleApplyBankBackfill(
  request: Request,
  dependencies: Wave4PayrollApiDependencies,
): Promise<Response> {
  const actorRes = await resolveActor(request, dependencies);
  if (!actorRes.ok) return actorRes.response;
  if (!isSameOriginAuthRequest(request)) return wave4Error("CSRF_REJECTED");

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return wave4Error("CONTENT_TYPE_INVALID");
  }

  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return parsed.response;

  const projectId =
    typeof parsed.body.project_id === "string" ? parsed.body.project_id.trim() : "";
  if (!projectId || !PROJECT_ID_PATTERN.test(projectId)) {
    return wave4Error("WORKDAY_INVALID_INPUT");
  }
  if (!Array.isArray(parsed.body.items) || parsed.body.items.length === 0) {
    return wave4Error("WORKDAY_INVALID_INPUT");
  }
  if (parsed.body.items.length > 5000) {
    return wave4Error("WORKDAY_INVALID_INPUT");
  }

  const allowOverwrite = parsed.body.allow_overwrite === true;
  const cleanItems: BankBackfillApplyInputItem[] = [];

  for (const raw of parsed.body.items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return wave4Error("WORKDAY_INVALID_INPUT");
    }
    const rec = raw as Record<string, unknown>;
    const entryId = typeof rec.entry_id === "string" ? rec.entry_id.trim() : "";
    const accountNumber = normalizeAccountNumber(rec.account_number);
    const bankIdRes = cleanOptionalText(rec.bank_id, 64);
    const bankNameRes = cleanOptionalText(rec.bank_name ?? rec.bank_raw, 160);
    const holderRes = cleanOptionalText(rec.account_holder_name, 160);

    if (
      !isUuid(entryId) ||
      !accountNumber ||
      !bankIdRes.ok ||
      !bankNameRes.ok ||
      !holderRes.ok
    ) {
      return wave4Error("WORKDAY_INVALID_INPUT");
    }

    cleanItems.push({
      entry_id: entryId,
      account_number: accountNumber,
      ...(bankIdRes.value ? { bank_id: bankIdRes.value } : {}),
      ...(bankNameRes.value ? { bank_name: bankNameRes.value } : {}),
      ...(holderRes.value ? { account_holder_name: holderRes.value } : {}),
      overwrite: allowOverwrite && rec.overwrite === true,
    });
  }

  if (!dependencies.repository.applyBankBackfill) {
    return wave4Error("WORKDAY_UNAVAILABLE");
  }

  const res = await dependencies.repository.applyBankBackfill({
    ...actorRes.actor,
    project_id: projectId,
    items: cleanItems,
    allow_overwrite: allowOverwrite,
  });
  if (!res.ok) return wave4Error(res.code);
  return wave4Ok(res.data);
}
