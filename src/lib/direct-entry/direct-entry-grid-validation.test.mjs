import assert from "node:assert/strict";
import test from "node:test";

import {
  buildServerGeneratedFullProfileRequestBody,
} from "./full-profile-batch.ts";
import {
  SPREADSHEET_WRITE_COLUMNS,
  buildSpreadsheetValidation,
  serializeSpreadsheetRows,
  spreadsheetCellIssuesFor,
} from "./direct-entry-grid-validation.ts";
import {
  createSpreadsheetRowModel,
  updateSpreadsheetRowCells,
  updateSpreadsheetRowProviderType,
} from "./spreadsheet-row-model.ts";

const REFERENCE_DATE = "2026-10-16";
const PROJECT = { id: "11111111-1111-4111-8111-111111111111", label: "Dự án Giả Bắc" };
const RECRUITER = {
  id: "22222222-2222-4222-8222-222222222222",
  label: "Tuyển Dụng Giả 1",
  provider_type: "hrp",
};
const VENDOR_RECRUITER = {
  id: "33333333-3333-4333-8333-333333333333",
  label: "Vendor Giả 1",
  provider_type: "vendor",
};

const catalogFor = () => ({
  projects: [PROJECT],
  recruiters: [RECRUITER, VENDOR_RECRUITER],
  labor_types: [{ id: "TEMPORARY", label: "Thời vụ" }],
  collaborators: [
    { id: "CTV001", label: "Trần CTV Một (CTV001)", active: true },
    { id: "CTV002", label: "Lê CTV Ngừng (CTV002)", active: false },
  ],
});

function withRow(model, index, patch, providerType = "hrp") {
  const row = model.rows[index];
  assert.ok(row);
  const withProvider = providerType === undefined
    ? model
    : updateSpreadsheetRowProviderType(model, row.clientRowId, providerType);
  return updateSpreadsheetRowCells(withProvider, row.clientRowId, patch);
}
function rowIdAt(model, index) {
  const row = model.rows[index];
  assert.ok(row);
  return row.clientRowId;
}

test("dong trong khong duoc validate va khong tao issue nao", () => {
  const model = createSpreadsheetRowModel();
  const validation = buildSpreadsheetValidation({
    rows: model.rows, referenceDate: REFERENCE_DATE, catalogFor,
  });
  assert.equal(validation.rows.length, 0);
  assert.equal(validation.cellIssues.length, 0);
  assert.equal(validation.errorCount, 0);
  assert.equal(validation.canSave, false);
  assert.equal(validation.firstError, null);
});

test("regression: chi cot pasteMode write moi vao payload, dung thu tu vat ly", () => {
  const headers = SPREADSHEET_WRITE_COLUMNS.map((column) => column.contractField?.canonicalHeader);
  assert.equal(SPREADSHEET_WRITE_COLUMNS.length, 19, "employee code is server-generated");
  assert.equal(headers.includes(undefined), false);
  assert.equal(SPREADSHEET_WRITE_COLUMNS.some((column) => column.pasteMode !== "write"), false);
  // Thu tu vat ly phai khop registry (STT dung truoc Dự án, va STT khong phai cot write).
  assert.equal(SPREADSHEET_WRITE_COLUMNS[0]?.key, "project_id");
  assert.equal(SPREADSHEET_WRITE_COLUMNS[1]?.key, "first_work_date");
});

test("serialize giu nguyen so 0 dau, Unicode va o trong noi bo", () => {
  let model = createSpreadsheetRowModel();
  model = withRow(model, 4, {
    project_id: PROJECT.label,
    first_work_date: REFERENCE_DATE,
    display_name: "Nguyễn Văn Giả A",
    recruiter_id: RECRUITER.label,
    labor_type: "Thời vụ",
    national_id: "099006000001",
    phone: "",
    account_number: "0001234567890",
  });
  const row = model.rows[4];
  assert.ok(row);
  const tsv = serializeSpreadsheetRows([row]);
  const dataLine = tsv.split("\n")[1] ?? "";
  const cells = dataLine.split("\t");
  assert.equal(cells[0], PROJECT.label);
  assert.equal(cells[1], REFERENCE_DATE);
  assert.equal(cells[2], "");
  assert.equal(cells[3], "Nguyễn Văn Giả A");
  assert.ok(cells.includes("099006000001"), "CCCD giu so 0 dau");
  assert.ok(cells.includes("0001234567890"), "STK giu so 0 dau");
  assert.ok(cells.includes(""), "o trong noi bo van duoc giu");
});

test("dong hop le duoc resolve catalog va khong co issue", () => {
  let model = createSpreadsheetRowModel();
  model = withRow(model, 0, {
    project_id: PROJECT.label,
    first_work_date: REFERENCE_DATE,
    display_name: "Nguyễn Văn Giả A",
    recruiter_id: RECRUITER.label,
    labor_type: "Thời vụ",
    national_id: "079095008811",
  });
  const validation = buildSpreadsheetValidation({
    rows: model.rows, referenceDate: REFERENCE_DATE, catalogFor,
  });
  assert.equal(validation.rowOrder.length, 1);
  assert.equal(validation.rowOrder[0], rowIdAt(model, 0));
  assert.equal(validation.validRowCount, 1);
  assert.equal(validation.canSave, true);
  assert.equal(validation.rows[0]?.projectLabel, PROJECT.label);
  assert.equal(validation.rows[0]?.recruiterLabel, RECRUITER.label);
});

test("issue duoc gan dung clientRowId va column key; dong hop le van duoc phep luu rieng", () => {
  let model = createSpreadsheetRowModel();
  model = withRow(model, 0, {
    project_id: PROJECT.label,
    first_work_date: REFERENCE_DATE,
    display_name: "Nguyễn Văn Giả A",
    recruiter_id: RECRUITER.label,
    labor_type: "Thời vụ",
    national_id: "079095008811",
  });
  model = withRow(model, 3, {
    project_id: PROJECT.label,
    first_work_date: REFERENCE_DATE,
    display_name: "Nguyễn Văn Giả D",
    recruiter_id: RECRUITER.label,
    labor_type: "Thời vụ",
    national_id: "12345",
  });
  const validation = buildSpreadsheetValidation({
    rows: model.rows, referenceDate: REFERENCE_DATE, catalogFor,
  });
  const targetId = rowIdAt(model, 3);
  const issues = spreadsheetCellIssuesFor(validation, targetId, "national_id");
  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.severity, "error");
  assert.equal(issues[0]?.code, "PASTE_NATIONAL_ID_INVALID");
  assert.equal(issues[0]?.message.includes("12345"), false, "message khong echo gia tri");
  assert.equal(validation.firstError?.clientRowId, targetId);
  assert.equal(validation.firstError?.columnKey, "national_id");
  assert.equal(validation.validRowCount, 1);
  assert.equal(validation.canSave, true, "chi submit row hop le; row loi van o lai de sua");
  // Dong hop le khong bi gan loi va dong sai CCCD van duoc giu lai.
  assert.equal(spreadsheetCellIssuesFor(validation, rowIdAt(model, 0), "national_id").length, 0);
});

test("employee code is omitted from client-side validation because server assigns it", () => {
  let model = createSpreadsheetRowModel();
  for (const index of [0, 1]) {
    model = withRow(model, index, {
      project_id: PROJECT.label,
      first_work_date: REFERENCE_DATE,
      display_name: "Nguyễn Văn Giả " + index,
      recruiter_id: RECRUITER.label,
      labor_type: "Thời vụ",
      national_id: `07909500881${index}`,
    });
  }
  const validation = buildSpreadsheetValidation({
    rows: model.rows, referenceDate: REFERENCE_DATE, catalogFor,
  });
  assert.equal(validation.errorCount, 0);
  assert.equal(validation.canSave, true);
  assert.equal(validation.rows[0]?.employeeCode, "");
  assert.equal(validation.rows[1]?.employeeCode, "");
});

test("catalog missing duoc bao tai dung cot va chan save", () => {
  let model = createSpreadsheetRowModel();
  model = withRow(model, 0, {
    project_id: "Dự án Không Tồn Tại",
    first_work_date: REFERENCE_DATE,
    display_name: "Nguyễn Văn Giả A",
    recruiter_id: RECRUITER.label,
    labor_type: "Thời vụ",
    national_id: "079095008811",
  });
  const validation = buildSpreadsheetValidation({
    rows: model.rows, referenceDate: REFERENCE_DATE, catalogFor,
  });
  assert.equal(validation.canSave, false);
  assert.ok(validation.cellIssues.some((issue) => issue.columnKey === "project_id"));
});

test("strict 12-digit CCCD, Nguồn required, and CTV HRP-first rules apply to grid validation", () => {
  let model = createSpreadsheetRowModel();
  model = withRow(model, 0, {
    project_id: PROJECT.label,
    first_work_date: REFERENCE_DATE,
    display_name: "Nguyễn Văn Thiếu Nguồn",
    recruiter_id: RECRUITER.label,
    labor_type: "Thời vụ",
    national_id: "079095008811",
  }, "");
  const missingProvider = buildSpreadsheetValidation({
    rows: model.rows, referenceDate: REFERENCE_DATE, catalogFor,
  });
  assert.equal(missingProvider.canSave, false);
  assert.ok(missingProvider.cellIssues.some(
    (issue) => issue.columnKey === "provider_type" && issue.code === "PROVIDER_REQUIRED",
  ));

  let missingCccdModel = createSpreadsheetRowModel();
  missingCccdModel = withRow(missingCccdModel, 0, {
    project_id: PROJECT.label,
    first_work_date: REFERENCE_DATE,
    display_name: "Nguyễn Văn Thiếu CCCD",
    recruiter_id: RECRUITER.label,
    labor_type: "Thời vụ",
    national_id: "",
  });
  const missingCccd = buildSpreadsheetValidation({
    rows: missingCccdModel.rows, referenceDate: REFERENCE_DATE, catalogFor,
  });
  assert.equal(missingCccd.canSave, false);
  assert.ok(missingCccd.cellIssues.some(
    (issue) => issue.columnKey === "national_id" && issue.code === "PASTE_VALUE_REQUIRED",
  ));

  for (const badCccd of ["123456789", "000000000000", "07909500881A"]) {
    let badModel = createSpreadsheetRowModel();
    badModel = withRow(badModel, 0, {
      project_id: PROJECT.label,
      first_work_date: REFERENCE_DATE,
      display_name: "Nguyễn Văn Sai CCCD",
      recruiter_id: RECRUITER.label,
      labor_type: "Thời vụ",
      national_id: badCccd,
    });
    const badRes = buildSpreadsheetValidation({
      rows: badModel.rows, referenceDate: REFERENCE_DATE, catalogFor,
    });
    assert.equal(badRes.canSave, false, badCccd);
    assert.ok(badRes.cellIssues.some(
      (issue) => issue.columnKey === "national_id" && issue.code === "PASTE_NATIONAL_ID_INVALID",
    ), badCccd);
  }

  // CTV with vendor recruiter fails on recruiter_id AND missing CTV fails on collaborator_id (not remapped)
  let ctvBadModel = createSpreadsheetRowModel();
  ctvBadModel = withRow(ctvBadModel, 0, {
    project_id: PROJECT.label,
    first_work_date: REFERENCE_DATE,
    display_name: "Nguyễn Văn CTV",
    recruiter_id: VENDOR_RECRUITER.label,
    labor_type: "Thời vụ",
    national_id: "012345678901",
  }, "ctv");
  const ctvBad = buildSpreadsheetValidation({
    rows: ctvBadModel.rows, referenceDate: REFERENCE_DATE, catalogFor,
  });
  assert.equal(ctvBad.canSave, false);
  assert.ok(ctvBad.cellIssues.some(
    (issue) => issue.columnKey === "recruiter_id" && issue.code === "PASTE_CATALOG_MISSING",
  ));
  assert.ok(ctvBad.cellIssues.some(
    (issue) => issue.columnKey === "collaborator_id" && issue.code === "CTV_REQUIRED",
  ));

  // Valid CTV row preserves collaborator_id and keeps leading-zero national_id
  let ctvOkModel = createSpreadsheetRowModel();
  ctvOkModel = withRow(ctvOkModel, 0, {
    project_id: PROJECT.label,
    first_work_date: REFERENCE_DATE,
    display_name: "Nguyễn Văn CTV Hợp Lệ",
    recruiter_id: RECRUITER.label,
    collaborator_id: "CTV001",
    labor_type: "Thời vụ",
    national_id: "012345678901",
  }, "ctv");
  const ctvOk = buildSpreadsheetValidation({
    rows: ctvOkModel.rows, referenceDate: REFERENCE_DATE, catalogFor,
  });
  assert.equal(ctvOk.canSave, true);
  assert.equal(ctvOk.preview?.rows[0]?.resolved.collaborator_id, "CTV001");
  assert.equal(ctvOk.preview?.rows[0]?.row.worker.national_id.value, "012345678901");
});

test("batch grid supports Borrowed CCCD: waives own national_id, requires holder name + 12-digit CCCD, serializes payload, and clears on disable", () => {
  // 1. Missing borrowed holder name & invalid CCCD block save even though own national_id is omitted
  let missingBorrowedModel = createSpreadsheetRowModel();
  missingBorrowedModel = withRow(missingBorrowedModel, 0, {
    project_id: PROJECT.label,
    first_work_date: REFERENCE_DATE,
    display_name: "Trần Thực Tế B",
    recruiter_id: RECRUITER.label,
    labor_type: "Thời vụ",
    national_id: "",
    is_borrowed_id: "true",
    borrowed_holder_full_name: "",
    borrowed_holder_cccd: "12345",
  });
  const missingBorrowed = buildSpreadsheetValidation({
    rows: missingBorrowedModel.rows, referenceDate: REFERENCE_DATE, catalogFor,
  });
  assert.equal(missingBorrowed.canSave, false);
  assert.equal(
    missingBorrowed.cellIssues.some((issue) => issue.columnKey === "national_id"),
    false,
    "Borrowed CCCD row must NOT require worker B's own national_id",
  );
  assert.ok(missingBorrowed.cellIssues.some(
    (issue) => issue.columnKey === "borrowed_holder_full_name" && issue.code === "BORROWED_HOLDER_NAME_REQUIRED",
  ));
  assert.ok(missingBorrowed.cellIssues.some(
    (issue) => issue.columnKey === "borrowed_holder_cccd" && issue.code === "BORROWED_HOLDER_CCCD_INVALID",
  ));

  // 2. Valid borrowed CCCD row passes validation and serializes borrowed fields in full-profile batch body
  let validBorrowedModel = createSpreadsheetRowModel();
  validBorrowedModel = withRow(validBorrowedModel, 0, {
    project_id: PROJECT.label,
    first_work_date: REFERENCE_DATE,
    display_name: "Trần Thực Tế B",
    recruiter_id: RECRUITER.label,
    labor_type: "Thời vụ",
    national_id: "",
    is_borrowed_id: "true",
    borrowed_holder_full_name: "Nguyễn Cho Mượn A",
    borrowed_holder_cccd: "001095001234",
  });
  const validBorrowed = buildSpreadsheetValidation({
    rows: validBorrowedModel.rows, referenceDate: REFERENCE_DATE, catalogFor,
  });
  assert.equal(validBorrowed.canSave, true);
  assert.equal(validBorrowed.preview?.rows[0]?.resolved.is_borrowed_id, true);
  assert.equal(validBorrowed.preview?.rows[0]?.resolved.borrowed_holder_full_name, "Nguyễn Cho Mượn A");
  assert.equal(validBorrowed.preview?.rows[0]?.resolved.borrowed_holder_cccd, "001095001234");

  const body = buildServerGeneratedFullProfileRequestBody(validBorrowed.preview.rows);
  assert.ok(body);
  assert.equal(body.rows.length, 1);
  assert.equal(body.rows[0].display_name, "Trần Thực Tế B");
  assert.deepEqual(body.rows[0].worker.national_id, { state: "omitted" });
  assert.equal(body.rows[0].is_borrowed_id, true);
  assert.equal(body.rows[0].borrowed_holder_full_name, "Nguyễn Cho Mượn A");
  assert.equal(body.rows[0].borrowed_holder_cccd, "001095001234");

  // 3. Turning off is_borrowed_id clears holder name & CCCD automatically
  const clearedModel = updateSpreadsheetRowCells(
    validBorrowedModel,
    validBorrowedModel.rows[0].clientRowId,
    { is_borrowed_id: "" },
  );
  assert.equal(clearedModel.rows[0].cells.is_borrowed_id, "");
  assert.equal(clearedModel.rows[0].cells.borrowed_holder_full_name, "");
  assert.equal(clearedModel.rows[0].cells.borrowed_holder_cccd, "");
});
