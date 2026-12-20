import assert from "node:assert/strict";
import test from "node:test";

import {
  FULL_PROFILE_MAX_ROWS,
  SERVER_GENERATED_EMPLOYEE_CODE_CONTRACT_VERSION,
  WORKER_PROFILE_CONTRACT_VERSION,
  parseFullProfilePayload,
} from "./full-profile-contract.ts";

const baseRow = {
  project_id: "project_synthetic_01",
  first_work_date: "2025-03-04",
  employee_code: "hrp-2025-000001",
  recruiter_id: "93000000-0000-4000-8000-000000000001",
  labor_type: "TEMPORARY",
  display_name: "Synthetic Worker",
};

function payload(rows = [baseRow]) {
  return { contract_version: WORKER_PROFILE_CONTRACT_VERSION, rows };
}

test("worker-profile/1.0 projects a minimal header-import row to the server DTO", () => {
  const parsed = parseFullProfilePayload(payload());
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.payload.contract_version, "worker-profile/1.0");
  assert.equal(parsed.payload.rows[0].display_name, "Synthetic Worker");
  assert.deepEqual(parsed.payload.rows[0].worker_details, {
    gender: { state: "omitted" },
    date_of_birth: { state: "omitted" },
    national_id: { state: "omitted" },
    national_id_issued_at: { state: "omitted" },
    national_id_issued_place: { state: "omitted" },
    address: { state: "omitted" },
    phone: { state: "omitted" },
  });
  assert.deepEqual(parsed.payload.rows[0].general_note, { state: "omitted" });
  assert.equal("age_years" in parsed.payload.rows[0], false);
  assert.equal("candidate_code" in parsed.payload.rows[0], false);
});

test("worker-profile/1.1 accepts provider assertion and omits client employee-code authority", () => {
  const { employee_code: _employeeCode, ...inputRow } = baseRow;
  void _employeeCode;
  assert.equal("employee_code" in inputRow, false);
  const parsed = parseFullProfilePayload({
    contract_version: SERVER_GENERATED_EMPLOYEE_CODE_CONTRACT_VERSION,
    rows: [{ ...inputRow, provider_type: "vendor" }],
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.payload.contract_version, "worker-profile/1.1");
  assert.equal(parsed.payload.rows[0].provider_type, "vendor");
  assert.equal("employee_code" in parsed.payload.rows[0], false);
  assert.equal(parseFullProfilePayload({
    contract_version: "worker-profile/1.1",
    rows: [{ ...inputRow, provider_type: "free-text" }],
  }).ok, false);
  assert.equal(parseFullProfilePayload({
    contract_version: "worker-profile/1.1",
    rows: [{ ...inputRow, provider_type: "hrp", employee_code: baseRow.employee_code }],
  }).ok, false);
});

test("preserves leading-zero identifier strings and accepts D11/D15 vocabulary", () => {
  const parsed = parseFullProfilePayload(payload([{
    ...baseRow,
    worker: {
      gender: { state: "provided", value: " female " },
      national_id: { state: "provided", value: "012345678901" },
      national_id_issued_at: { state: "provided", value: "2020-01-02" },
      national_id_issued_place: { state: "provided", value: "Synthetic place" },
    },
  }]));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.payload.rows[0].worker_details.gender, {
    state: "provided",
    value: "FEMALE",
  });
  assert.deepEqual(parsed.payload.rows[0].worker_details.national_id, {
    state: "provided",
    value: "012345678901",
  });
});

test("rejects recursive unknown/authority fields without projecting them", () => {
  for (const bad of [
    { ...baseRow, team_id: "94000000-0000-4000-8000-000000000001" },
    { ...baseRow, worker: { phone: { state: "omitted" }, audit: true } },
    { ...baseRow, payment: { state: "provided", bank_label: "Synthetic bank" } },
    { ...baseRow, "Mã số ứng viên": "candidate-alias-must-not-enter-server-contract" },
    { ...baseRow, sourceRow: 1 },
  ]) {
    const parsed = parseFullProfilePayload(payload([bad]));
    assert.equal(parsed.ok, false);
  }
});

test("rejects invalid calendar dates, gender, national ID, and non-canonical employee-code format while allowing cross-year canonical codes", () => {
  // P3-W07C-R2: date_of_birth va national_id_issued_at la TEXT thuan. Calendar-
  // invalid text ("31/02/1990", "garbage") van accepted; chi first_work_date
  // (contract ISO DATE) moi reject calendar-invalid. Pa do khong con trong
  // validator nua.
  assert.equal(parseFullProfilePayload(payload([
    { ...baseRow, employee_code: "hrp-2024-000001" },
  ])).ok, true);
  const cases = [
    { ...baseRow, first_work_date: "2025-02-30" },
    { ...baseRow, employee_code: "HRP-2025-000001" },
    { ...baseRow, worker: { gender: { state: "provided", value: "UNKNOWN" } } },
    { ...baseRow, worker: { national_id: { state: "provided", value: "12345678" } } },
    // DOB calendar-invalid o R2 duoc accept (pure text); bo khoi day.
  ];
  for (const row of cases) assert.equal(parseFullProfilePayload(payload([row])).ok, false);
});

test("P3-W07C-R2: date_of_birth/national_id_issued_at are bounded raw text, not dates", () => {
  // Raw text (ke ca calendar-invalid) duoc giu nguyen; chi reject empty/over 10.
  for (const value of ["07/10/1990", "07-10-1990", "7/10/1990", "7-10-1990",
    "1990-10-07", "31/02/1990", "31-02-1990", "garbage", "2026-13-01"]) {
    const parsed = parseFullProfilePayload(payload([{
      ...baseRow,
      worker: { date_of_birth: { state: "provided", value } },
    }]));
    assert.equal(parsed.ok, true, value);
    if (parsed.ok) assert.equal(parsed.payload.rows[0].worker_details.date_of_birth.value, value);
  }
  // Empty reject.
  const empty = parseFullProfilePayload(payload([{
    ...baseRow,
    worker: { date_of_birth: { state: "provided", value: "" } },
  }]));
  assert.equal(empty.ok, false);
  const whitespace = parseFullProfilePayload(payload([{
    ...baseRow,
    worker: { date_of_birth: { state: "provided", value: "   " } },
  }]));
  assert.equal(whitespace.ok, false);
  const oversized = parseFullProfilePayload(payload([{
    ...baseRow,
    worker: { national_id_issued_at: { state: "provided", value: "1".repeat(11) } },
  }]));
  assert.equal(oversized.ok, false);
});

test("accepts raw DD/MM/YYYY and DD-MM-YYYY for DOB and CCCD issue date", () => {
  // P3-W07C-R2: raw text DD/MM/YYYY va DD-MM-YYYY duoc phep (giu raw text
  // qua payload + DB). Calendar validity is intentionally not checked.
  for (const value of ["07/10/1990", "07-10-1990", "7/10/1990", "7-10-1990", "1990-10-07"]) {
    const parsed = parseFullProfilePayload(payload([{
      ...baseRow,
      worker: { date_of_birth: { state: "provided", value } },
    }]));
    assert.equal(parsed.ok, true, value);
    if (parsed.ok) assert.equal(parsed.payload.rows[0].worker_details.date_of_birth.value, value);
  }
  for (const value of ["15/06/2020", "15-06-2020", "2020-06-15"]) {
    const parsed = parseFullProfilePayload(payload([{
      ...baseRow,
      worker: { national_id_issued_at: { state: "provided", value } },
    }]));
    assert.equal(parsed.ok, true, value);
    if (parsed.ok) assert.equal(
      parsed.payload.rows[0].worker_details.national_id_issued_at.value, value);
  }
});

test("rejects duplicate codes and enforces the 100-row contract bound", () => {
  assert.equal(parseFullProfilePayload(payload([baseRow, baseRow])).ok, false);
  assert.equal(parseFullProfilePayload(payload(Array.from(
    { length: FULL_PROFILE_MAX_ROWS },
    (_, index) => ({ ...baseRow, employee_code: `hrp-2025-${String(index).padStart(6, "0")}` }),
  ))).ok, true);
  assert.equal(parseFullProfilePayload(payload(Array.from(
    { length: FULL_PROFILE_MAX_ROWS + 1 },
    (_, index) => ({ ...baseRow, employee_code: `hrp-2025-${String(index).padStart(6, "0")}` }),
  ))).ok, false);
});

test("account metadata supports partial text fields without requiring a bank catalog", () => {
  const valid = parseFullProfilePayload(payload([{
    ...baseRow,
    payment: {
      state: "provided",
      account_number: "\u00a000001234\u3000",
      bank_name: "\ufeff Ngân hàng Á Châu \u202f",
    },
  }]));
  assert.equal(valid.ok, true);
  if (valid.ok) assert.deepEqual(valid.payload.rows[0].payment, {
    state: "provided",
    account_number: "00001234",
    bank_name: "Ngân hàng Á Châu",
  });
  for (const field of ["account_number", "bank_name", "account_holder_name"]) {
    const partial = parseFullProfilePayload(payload([{
      ...baseRow,
      payment: { state: "provided", [field]: `  ${field}  ` },
    }]));
    assert.equal(partial.ok, true, field);
    if (partial.ok) assert.equal(partial.payload.rows[0].payment?.state, "provided");
  }
  const legacy = parseFullProfilePayload(payload([{
    ...baseRow,
    payment: {
      state: "provided",
      account_number: "00001234",
      bank_id: "synthetic-bank-01",
      account_holder_name: "Synthetic Holder",
    },
  }]));
  assert.equal(legacy.ok, true);
});

test("empty account metadata normalizes to omitted; unknown keys still fail closed", () => {
  const nullPayment = parseFullProfilePayload(payload([{ ...baseRow, payment: null }]));
  assert.equal(nullPayment.ok, true);
  if (nullPayment.ok) assert.equal(nullPayment.payload.rows[0].payment, null);
  for (const state of ["provided", "omitted"]) {
    const empty = parseFullProfilePayload(payload([{
      ...baseRow,
      payment: { state, account_number: " \t", bank_name: null, account_holder_name: "" },
    }]));
    assert.equal(empty.ok, true, state);
    if (empty.ok) assert.deepEqual(empty.payload.rows[0].payment, { state: "omitted" });
  }
  assert.equal(parseFullProfilePayload(payload([{
    ...baseRow,
    payment: { state: "provided", bank_name: "Synthetic Bank", unknown: true },
  }])).ok, false);
  assert.equal(parseFullProfilePayload(payload([{
    ...baseRow,
    payment: { state: "provided", bank_name: 5 },
  }])).ok, false);
  assert.equal(parseFullProfilePayload(payload([{
    ...baseRow,
    payment: { state: "provided", bank_id: "not-in-catalog" },
  }])).ok, false);
});

test("historical OFF requires a valid leave date and reason", () => {
  const valid = parseFullProfilePayload(payload([{
    ...baseRow,
    employment: {
      initial_status: "OFF",
      leave_date: "2025-03-04",
      leave_reason_text: "Synthetic historical record",
    },
  }]));
  assert.equal(valid.ok, true);
  assert.equal(parseFullProfilePayload(payload([{
    ...baseRow,
    employment: { initial_status: "OFF", leave_date: "2025-03-04", leave_reason_text: "" },
  }])).ok, false);
});

test("empty initial status defaults ON while ON and UNCONFIRMED survive every work-date boundary", () => {
  for (const first_work_date of ["2026-10-15", "2026-10-16", "2026-10-17"]) {
    for (const employment of [
      undefined,
      null,
      {},
      { initial_status: "" },
      { initial_status: null },
      { initial_status: "ON" },
      { initial_status: "UNCONFIRMED" },
    ]) {
      const row = {
        ...baseRow,
        employee_code: "hrp-2026-000001",
        first_work_date,
        ...(employment === undefined ? {} : { employment }),
      };
      const parsed = parseFullProfilePayload(payload([row]));
      assert.equal(parsed.ok, true, `${first_work_date}/${JSON.stringify(employment)}`);
      if (parsed.ok) {
        const expected = employment?.initial_status === "UNCONFIRMED" ? "UNCONFIRMED" : "ON";
        const normalized = parsed.payload.rows[0].employment;
        assert.equal(normalized?.initial_status ?? "ON", expected);
        if (normalized !== null) {
          assert.deepEqual(Object.keys(normalized).sort(), ["initial_status"]);
        }
      }
    }
  }
  assert.equal(parseFullProfilePayload(payload([{
    ...baseRow, employment: { initial_status: "OFF", leave_date: "2026-10-17", leave_reason_text: "Synthetic" },
  }])).ok, true);
  assert.equal(parseFullProfilePayload(payload([{
    ...baseRow, employment: { initial_status: "UNKNOWN" },
  }])).ok, false);
});

test("general note remains omitted unless explicitly provided and bounded", () => {
  const omitted = parseFullProfilePayload(payload());
  assert.equal(omitted.ok, true);
  if (omitted.ok) {
    assert.deepEqual(omitted.payload.rows[0].general_note, { state: "omitted" });
  }
  assert.equal(parseFullProfilePayload(payload([{
    ...baseRow,
    general_note: { state: "provided", value: "x".repeat(4001) },
  }])).ok, false);
  assert.equal(parseFullProfilePayload(payload([{
    ...baseRow,
    general_note: { state: "unknown" },
  }])).ok, false);
});

test("PR #132 Borrowed CCCD: full-profile allows omitted own national_id when is_borrowed_id=true with valid holder info", () => {
  const borrowedRow = {
    ...baseRow,
    worker: {
      ...baseRow.worker,
      national_id: { state: "omitted" },
    },
    is_borrowed_id: true,
    borrowed_holder_full_name: "  Nguyễn Văn A  ",
    borrowed_holder_cccd: "0010 9500 1122",
  };
  const parsed = parseFullProfilePayload(payload([borrowedRow]));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.payload.rows[0].is_borrowed_id, true);
    assert.equal(parsed.payload.rows[0].borrowed_holder_full_name, "Nguyễn Văn A");
    assert.equal(parsed.payload.rows[0].borrowed_holder_cccd, "001095001122");
  }

  // Missing holder name or bad holder CCCD fails closed
  assert.equal(
    parseFullProfilePayload(payload([{
      ...borrowedRow,
      borrowed_holder_full_name: "   ",
    }])).ok,
    false,
  );
  assert.equal(
    parseFullProfilePayload(payload([{
      ...borrowedRow,
      borrowed_holder_cccd: "000000000000",
    }])).ok,
    false,
  );
  // is_borrowed_id=false with holder fields set fails closed
  assert.equal(
    parseFullProfilePayload(payload([{
      ...baseRow,
      is_borrowed_id: false,
      borrowed_holder_full_name: "Nguyễn Văn A",
    }])).ok,
    false,
  );
});
