import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyWorkerIdentityBatchRpcError,
  parseWorkerIdentityBatchCommitRequest,
  parseWorkerIdentityBatchPreviewRequest,
  projectWorkerIdentityBatchCommitResult,
  projectWorkerIdentityBatchPreviewResult,
} from "./worker-identity-batch-contract.ts";

const WORKER_ID = "a1000000-0000-4000-8000-000000000001";
const ENTRY_ID = "b1000000-0000-4000-8000-000000000001";
const SUBMISSION_ID = "c1000000-0000-4000-8000-000000000001";
const RECRUITER_ID = "d1000000-0000-4000-8000-000000000001";
const TEAM_ID = "e1000000-0000-4000-8000-000000000001";

function makeCommitRow(overrides = {}) {
  return {
    row_index: 0,
    national_id: "001095000123",
    display_name: "Nguyễn Văn An",
    project_id: "proj_alpha",
    first_work_date: "2026-12-06",
    recruiter_id: RECRUITER_ID,
    labor_type: "TEMPORARY",
    ...overrides,
  };
}

test("parseWorkerIdentityBatchPreviewRequest preserves leading-zero CCCD string and enforces bounds/types", () => {
  const valid = parseWorkerIdentityBatchPreviewRequest({
    rows: [
      {
        row_index: 0,
        national_id: "001095000123",
        project_id: "proj_alpha",
        first_work_date: "2026-12-06",
      },
      {
        row_index: 1,
        national_id: "not-12-digits",
        project_id: "proj_beta",
        first_work_date: "2026-12-07",
      },
    ],
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.value.rows[0].national_id, "001095000123");
  assert.equal(valid.value.rows[1].national_id, "not-12-digits");

  // Reject empty and >100 rows
  assert.deepEqual(parseWorkerIdentityBatchPreviewRequest({ rows: [] }), {
    ok: false,
    code: "BATCH_SIZE_INVALID",
  });
  const tooMany = Array.from({ length: 101 }, (_, i) => ({
    row_index: i,
    national_id: "001095000123",
    project_id: "proj_alpha",
    first_work_date: "2026-12-06",
  }));
  assert.deepEqual(parseWorkerIdentityBatchPreviewRequest({ rows: tooMany }), {
    ok: false,
    code: "BATCH_SIZE_INVALID",
  });

  // Reject numeric CCCD (would drop leading zeros)
  assert.deepEqual(
    parseWorkerIdentityBatchPreviewRequest({
      rows: [
        {
          row_index: 0,
          national_id: 1095000123,
          project_id: "proj_alpha",
          first_work_date: "2026-12-06",
        },
      ],
    }),
    { ok: false, code: "WORKER_NATIONAL_ID_INVALID", row_index: 0 },
  );

  // Reject invalid date, empty project_id, duplicate row_index, and client authority fields
  assert.deepEqual(
    parseWorkerIdentityBatchPreviewRequest({
      rows: [
        {
          row_index: 2,
          national_id: "001095000123",
          project_id: "proj_alpha",
          first_work_date: "2026-02-30",
        },
      ],
    }),
    { ok: false, code: "PROFILE_DATE_INVALID", row_index: 2 },
  );
  assert.deepEqual(
    parseWorkerIdentityBatchPreviewRequest({
      rows: [
        {
          row_index: 0,
          national_id: "001095000123",
          project_id: "   ",
          first_work_date: "2026-12-06",
        },
      ],
    }),
    { ok: false, code: "PROJECT_NOT_ACTIVE", row_index: 0 },
  );
  assert.deepEqual(
    parseWorkerIdentityBatchPreviewRequest({
      rows: [
        { row_index: 0, national_id: "001095000123", project_id: "p1", first_work_date: "2026-12-06" },
        { row_index: 0, national_id: "002095000456", project_id: "p1", first_work_date: "2026-12-06" },
      ],
    }),
    { ok: false, code: "BATCH_PREVIEW_PAYLOAD_INVALID", row_index: 1 },
  );
  assert.deepEqual(
    parseWorkerIdentityBatchPreviewRequest({
      rows: [{ row_index: 0, national_id: "001095000123", project_id: "p1", first_work_date: "2026-12-06" }],
      app_user_id: WORKER_ID,
    }),
    { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" },
  );
});

test("parseWorkerIdentityBatchCommitRequest validates submission_state, full row fields, and authority guards", () => {
  const valid = parseWorkerIdentityBatchCommitRequest({
    submission_state: "SUBMITTED",
    rows: [
      makeCommitRow({
        row_index: 0,
        national_id: "0010 9500 0123",
        date_of_birth: "1995-08-15",
        gender: "male",
        phone: "0901234567",
        address: "Hà Nội",
        national_id_issued_at: "2021-05-01",
        national_id_issued_place: "Cục CSQLHC",
        team_id: TEAM_ID,
        provider_type: "ctv",
        collaborator_id: "ctv_01",
        employment_status: "ON",
        general_note: "Ghi chú",
        payment: {
          state: "provided",
          account_number: "000123456789",
          bank_id: "bank_vcb",
          bank_name: "Vietcombank",
          account_holder_name: "NGUYEN VAN AN",
        },
      }),
    ],
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.value.submission_state, "SUBMITTED");
  assert.equal(valid.value.rows[0].national_id, "001095000123");
  assert.equal(valid.value.rows[0].gender, "MALE");
  assert.equal(valid.value.rows[0].provider_type, "ctv");
  assert.equal(valid.value.rows[0].collaborator_id, "ctv_01");

  // Reject invalid submission_state
  assert.deepEqual(
    parseWorkerIdentityBatchCommitRequest({ submission_state: "REVIEW", rows: [makeCommitRow()] }),
    { ok: false, code: "SUBMISSION_STATE_INVALID" },
  );

  // Reject all-zero or non-12-digit CCCD
  assert.deepEqual(
    parseWorkerIdentityBatchCommitRequest({
      submission_state: "DRAFT",
      rows: [makeCommitRow({ row_index: 3, national_id: "000000000000" })],
    }),
    { ok: false, code: "WORKER_NATIONAL_ID_INVALID", row_index: 3 },
  );

  // CTV requires collaborator_id
  assert.deepEqual(
    parseWorkerIdentityBatchCommitRequest({
      submission_state: "SUBMITTED",
      rows: [makeCommitRow({ row_index: 1, provider_type: "ctv", collaborator_id: null })],
    }),
    { ok: false, code: "COLLABORATOR_REQUIRED", row_index: 1 },
  );

  // OFF requires leave_date >= first_work_date and leave_reason_text
  assert.deepEqual(
    parseWorkerIdentityBatchCommitRequest({
      submission_state: "SUBMITTED",
      rows: [makeCommitRow({ row_index: 2, employment_status: "OFF", leave_date: "2026-12-01", leave_reason_text: "Nghỉ" })],
    }),
    { ok: false, code: "OFF_REQUIRES_DATE_AND_REASON", row_index: 2 },
  );

  // Reject authority fields nested inside row
  assert.deepEqual(
    parseWorkerIdentityBatchCommitRequest({
      submission_state: "DRAFT",
      rows: [makeCommitRow({ row_index: 4, actor_id: WORKER_ID })],
    }),
    { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN", row_index: 4 },
  );
});

test("preview and commit response projectors validate strict shapes and fail closed on drift", () => {
  const previewRow = {
    row_index: 0,
    national_id_normalized: "001095000123",
    status: "USE_EXISTING",
    worker_id: WORKER_ID,
    worker_code: "NLD-0000001",
    display_name: "Nguyễn Văn An",
    existing_entry_id: null,
    existing_employee_code: null,
    existing_visible: false,
    will_pend_confirmation: true,
    conflicting_project_name: "Dự Án A",
    in_batch_duplicate: false,
    reason_code: null,
  };
  assert.deepEqual(projectWorkerIdentityBatchPreviewResult({ ok: true, rows: [previewRow] }, 1), {
    rows: [previewRow],
  });
  assert.equal(projectWorkerIdentityBatchPreviewResult({ ok: true, rows: [previewRow] }, 2), null);
  assert.equal(
    projectWorkerIdentityBatchPreviewResult({ ok: true, rows: [{ ...previewRow, status: "UNKNOWN" }] }, 1),
    null,
  );

  const commitPayload = {
    ok: true,
    replayed: false,
    submission_id: SUBMISSION_ID,
    state: "SUBMITTED",
    version: 1,
    items: [
      {
        row_index: 0,
        worker_id: WORKER_ID,
        worker_code: "NLD-0000001",
        entry_id: ENTRY_ID,
        employee_code: "hrp-2026-000001",
        created_profile: false,
        intake_confirmation_status: "PENDING",
        transfer_source_entry_id: null,
        reconciliation_hold_id: null,
      },
    ],
  };
  const projected = projectWorkerIdentityBatchCommitResult(commitPayload, 1);
  assert.ok(projected);
  assert.equal(projected.submission_id, SUBMISSION_ID);
  assert.equal(projected.items[0].intake_confirmation_status, "PENDING");
  assert.equal(projectWorkerIdentityBatchCommitResult({ ...commitPayload, state: "REVIEW" }, 1), null);
  assert.equal(projectWorkerIdentityBatchCommitResult(commitPayload, 2), null);
});

test("classifyWorkerIdentityBatchRpcError maps SQL errors and optional row_index safely", () => {
  assert.deepEqual(
    classifyWorkerIdentityBatchRpcError({
      code: "PT409",
      message: "WORKER_DUPLICATE_EPISODE",
      details: JSON.stringify({ row_index: 2, code: "WORKER_DUPLICATE_EPISODE" }),
    }),
    { status: 409, code: "WORKER_DUPLICATE_EPISODE", row_index: 2 },
  );
  assert.deepEqual(
    classifyWorkerIdentityBatchRpcError({ code: "PT409", message: "IDEMPOTENCY_CONFLICT" }),
    { status: 409, code: "IDEMPOTENCY_CONFLICT" },
  );
  assert.deepEqual(
    classifyWorkerIdentityBatchRpcError({ code: "PT409", message: "ROW_ERROR:2:WORKER_DUPLICATE_EPISODE" }),
    { status: 409, code: "WORKER_DUPLICATE_EPISODE", row_index: 2 },
  );
  assert.deepEqual(
    classifyWorkerIdentityBatchRpcError({ code: "PT409", message: "WORKER_IDENTITY_REVIEW_REQUIRED:row_index=5" }),
    { status: 409, code: "WORKER_IDENTITY_REVIEW_REQUIRED", row_index: 5 },
  );
  assert.deepEqual(
    classifyWorkerIdentityBatchRpcError({ code: "22023", message: "idempotency key reused with different input" }),
    { status: 409, code: "IDEMPOTENCY_CONFLICT" },
  );
  assert.deepEqual(
    classifyWorkerIdentityBatchRpcError({ code: "42501", message: "WORKER_IDENTITY_INTAKE_DENIED" }),
    { status: 403, code: "WORKER_IDENTITY_INTAKE_DENIED" },
  );
  assert.deepEqual(
    classifyWorkerIdentityBatchRpcError({ code: "XX000", message: "secret db stack trace" }),
    { status: 503, code: "WORKER_IDENTITY_SERVICE_UNAVAILABLE" },
  );
});
