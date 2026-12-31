import assert from "node:assert/strict";
import test from "node:test";

import {
  WORKER_DIRECTORY_DEFAULT_PAGE_SIZE,
  WORKER_DIRECTORY_MAX_PAGE_SIZE,
  WORKER_DIRECTORY_SEARCH_MAX_LENGTH,
  projectWorkerDirectoryPage,
  projectWorkerDirectoryQuery,
  projectWorkerDirectoryRow,
} from "./worker-directory-contract.ts";

const entryId = "c1000000-0000-4000-8000-000000000001";
const recruiterId = "d1000000-0000-4000-8000-000000000001";
const requestId = "e1000000-0000-4000-8000-000000000001";
const cursor = "2026-10-08T09:00:00.000000Z|" + entryId;
const decidedAt = "2026-10-08T09:00:00.000000Z";

const row = {
  entry_id: entryId,
  entry_version: 3,
  submission_state: "SUBMITTED",
  employee_code: "hrp-2026-300001",
  display_name: "Worker One",
  project_id: "proj_a",
  project_display: "Project A",
  first_work_date: "2026-10-01",
  labor_type: "TEMPORARY",
  labor_type_display: "Thời vụ",
  employment_status: "ON",
  recruiter_id: recruiterId,
  recruiter_display: "Recruiter A",
  payment: {
    state: "provided", account_number: "000012348901", bank_id: "bank_synthetic",
    account_holder_name: "Synthetic Holder", version: 1,
  },
  pending_request: { request_id: requestId, state: "PENDING", version: 1 },
  last_decision: { state: "REJECTED", decided_at: decidedAt },
  is_project_manager: true,
  allowed_actions: {
    view: true, view_pii: false, view_payment: true,
    propose_change: false, propose_change_code: "PROPOSE_PENDING_W04_POLICY",
    direct_edit: false,
  },
};
const page = {
  items: [row], scope: "managed", page_size: 25, has_more: false, next_cursor: null,
  authorization_date: "2026-10-08",
  summary: { total_workers: 1, project_count: 1, recruiter_count: 1 },
};

function query(search) {
  return projectWorkerDirectoryQuery(new URLSearchParams(search));
}

test("query accepts only the documented scope/filter/paging keys", () => {
  const parsed = query("scope=managed&project_id=proj_a&recruiter_id=" + recruiterId +
    "&employment_status=ON&search=hrp-2026-000021&first_work_date_from=2026-10-01" +
    "&first_work_date_to=2026-10-31&provider_type=hrp&labor_type=TEMPORARY&cursor=" + cursor + "&page_size=50");
  assert.deepEqual(parsed, {
    ok: true,
    value: {
      scope: "managed", project_id: "proj_a", recruiter_id: recruiterId,
      employment_status: "ON", search: "hrp-2026-000021",
      first_work_date_from: "2026-10-01", first_work_date_to: "2026-10-31",
      provider_type: "hrp", labor_type: "TEMPORARY", cursor, page_size: 50,
    },
  });

  const defaults = query("scope=recruited");
  assert.equal(defaults.ok, true);
  assert.deepEqual(defaults.value, {
    scope: "recruited", project_id: null, recruiter_id: null,
    employment_status: null, search: null,
    first_work_date_from: null, first_work_date_to: null, provider_type: null, labor_type: null,
    cursor: null,
    page_size: WORKER_DIRECTORY_DEFAULT_PAGE_SIZE,
  });

  assert.equal(query("scope=team").value.scope, "team");
  assert.equal(query("scope=all&search=%20Nguy%E1%BB%85n%20").value.search, "Nguyễn");
  assert.equal(query("scope=all&provider_type=vendor").value.provider_type, "vendor");
  assert.equal(query("scope=all&labor_type=SEASONAL_2").value.labor_type, "SEASONAL_2");
  assert.equal(query("scope=all&first_work_date_from=2026-10-01").value.first_work_date_from, "2026-10-01");
  assert.equal(query("scope=all&first_work_date_to=2026-10-31").value.first_work_date_to, "2026-10-31");

  for (const invalid of [
    "",                                            // scope bat buoc
    "scope=",
    "scope=everything",
    "scope=managed&scope=all",                     // trung key
    "scope=managed&order=first_work_date",         // client khong dieu khien sort
    "scope=managed&offset=10",
    "scope=managed&page_size=0",
    "scope=managed&page_size=101",
    "scope=managed&page_size=" + (WORKER_DIRECTORY_MAX_PAGE_SIZE + 1),
    "scope=managed&page_size=abc",
    "scope=managed&cursor=nope",
    "scope=managed&cursor=2026-10-08T09:00:00.000000Z|not-a-uuid",
    "scope=managed&project_id=bad project",
    "scope=managed&recruiter_id=not-a-uuid",
    "scope=managed&employment_status=MAYBE",
    "scope=managed&search=" + "x".repeat(WORKER_DIRECTORY_SEARCH_MAX_LENGTH + 1),
    "scope=managed&search=%0A",
    "scope=managed&first_work_date_from=2026-02-30",
    "scope=managed&first_work_date_to=08/10/2026",
    "scope=managed&first_work_date_from=2026-10-15&first_work_date_to=2026-10-01",
    "scope=managed&provider_type=other",
    "scope=managed&provider_type=HRP",
    "scope=managed&labor_type=",
    "scope=managed&labor_type=temporary",
    "scope=managed&labor_type=1BAD",
    "scope=managed&labor_type=" + "A".repeat(65),
  ]) {
    assert.deepEqual(query(invalid), { ok: false, code: "WORKER_QUERY_INVALID" }, invalid);
  }
});

test("row projection accepts the exact server shape and rejects drift", () => {
  const projected = projectWorkerDirectoryRow(row);
  assert.equal(projected.entry_id, entryId);
  assert.equal(projected.payment.account_number, "000012348901");
  assert.equal(projected.allowed_actions.view_pii, true,
    "legacy false is normalized to the authorized view result");
  assert.equal(projected.allowed_actions.view_payment, true,
    "legacy response flag is inert");
  assert.equal(projected.allowed_actions.propose_change, false);
  assert.equal(projected.allowed_actions.direct_edit, false);
  assert.equal(projectWorkerDirectoryRow({
    ...row, allowed_actions: { ...row.allowed_actions, direct_edit: true },
  }).allowed_actions.direct_edit, true, "the row-level server signal survives projection");

  const variants = {
    "extra key": { ...row, national_id: "012345678901" },
    "missing key": { ...row, allowed_actions: undefined },
    "unknown key in payment": { ...row, payment: { ...row.payment, iban: "x" } },
    "non submitted state": { ...row, submission_state: "DRAFT" },
    "bad employee code": { ...row, employee_code: "nope" },
    "bad entry version": { ...row, entry_version: 0 },
    "bad employment status": { ...row, employment_status: "MAYBE" },
    "bad project id": { ...row, project_id: "" },
    "bad payment state": { ...row, payment: { ...row.payment, state: "nope" } },
    "legacy masked payment": { ...row, payment: { ...row.payment, account_number: "••••8901" } },
    "pending not pending": {
      ...row, pending_request: { ...row.pending_request, state: "APPROVED" },
    },
    "decision without timestamp": {
      ...row, last_decision: { state: "REJECTED", decided_at: "2026-10-08" },
    },
    "actions view false": {
      ...row, allowed_actions: { ...row.allowed_actions, view: false },
    },
    "actions missing flag": {
      ...row, allowed_actions: { view: true, propose_change: false },
    },
    "actions direct_edit missing": {
      ...row, allowed_actions: Object.fromEntries(
        Object.entries(row.allowed_actions).filter(([key]) => key !== "direct_edit")),
    },
    "actions direct_edit wrong type": {
      ...row, allowed_actions: { ...row.allowed_actions, direct_edit: "true" },
    },
    "unknown action key": {
      ...row, allowed_actions: { ...row.allowed_actions, unknown_action: false },
    },
    "payment string": { ...row, payment: "0912345678" },
  };
  for (const [label, value] of Object.entries(variants)) {
    assert.equal(projectWorkerDirectoryRow(value), null, label);
  }
});

test("directory accepts partial R4 payment text without changing its exact shape", () => {
  const bankNameOnly = projectWorkerDirectoryRow({
    ...row,
    payment: {
      state: "provided", account_number: null, bank_id: null,
      account_holder_name: null, version: 2,
    },
  });
  assert.deepEqual(bankNameOnly.payment, {
    state: "provided", account_number: null, bank_id: null,
    account_holder_name: null, version: 2,
  }, "the frozen directory shape represents bank-name-only rows with nullable old fields");
  assert.equal("bank_name" in bankNameOnly.payment, false);

  const accountOnly = projectWorkerDirectoryRow({
    ...row,
    payment: {
      state: "provided", account_number: "ACCT-AB123", bank_id: null,
      account_holder_name: null, version: 2,
    },
  });
  assert.equal(accountOnly.payment.account_number, "ACCT-AB123");
  assert.equal(projectWorkerDirectoryRow({
    ...row,
    payment: { ...row.payment, account_number: "acct\u0001number" },
  }), null, "R4 control characters remain invalid");
  assert.equal(projectWorkerDirectoryRow({
    ...row,
    payment: { ...row.payment, bank_name: "Unexpected shape change" },
  }), null, "the directory does not acquire a bank_name field");
});

test("page projection enforces scope, page size and cursor consistency", () => {
  const projected = projectWorkerDirectoryPage(page, { scope: "managed", page_size: 25 });
  assert.equal(projected.items.length, 1);
  assert.deepEqual(projected.items[0], projectWorkerDirectoryRow(row));

  const variants = {
    "scope mismatch": { ...page, scope: "recruited" },
    "page size mismatch": { ...page, page_size: 50 },
    "extra page key": { ...page, total: 1 },
    "has_more without cursor": { ...page, has_more: true },
    "cursor without has_more": { ...page, next_cursor: cursor },
    "bad authorization date": { ...page, authorization_date: "08/10/2026" },
    "negative summary count": { ...page, summary: { ...page.summary, total_workers: -1 } },
    "unsafe summary count": { ...page, summary: { ...page.summary, project_count: Number.MAX_SAFE_INTEGER + 1 } },
    "extra summary key": { ...page, summary: { ...page.summary, leaked: 1 } },
    // P3.1-W02C-R1: an unknown but well-formed key is the database's business; this
    // projection only rejects a key that is not a canonical key at all.
    "bad item": { ...page, items: [{ ...row, labor_type: "contractor" }] },
  };
  for (const [label, value] of Object.entries(variants)) {
    assert.equal(projectWorkerDirectoryPage(value, { scope: "managed", page_size: 25 }), null, label);
  }
  assert.equal(
    projectWorkerDirectoryPage({ ...page, page_size: 1, items: [row, row] },
      { scope: "managed", page_size: 1 }),
    null, "a page may never carry more rows than the requested page size");
});

test("directory projects verified-link, reset-password, cccd_locked, and can_self_withdraw booleans strictly", () => {
  const projected = projectWorkerDirectoryRow({
    ...row,
    worker_account_state: "EXISTS",
    worker_account_linked: true,
    can_reset_worker_password: true,
    cccd_locked: true,
    can_self_withdraw: true,
  });
  assert.equal(projected?.worker_account_linked, true);
  assert.equal(projected?.can_reset_worker_password, true);
  assert.equal(projected?.cccd_locked, true);
  assert.equal(projected?.can_self_withdraw, true);

  for (const field of ["worker_account_linked", "can_reset_worker_password", "cccd_locked", "can_self_withdraw"]) {
    assert.equal(field in projectWorkerDirectoryRow(row), false, field);
    assert.equal(projectWorkerDirectoryRow({ ...row, [field]: false })?.[field], false, field);
    assert.equal(projectWorkerDirectoryRow({ ...row, [field]: "true" }), null, field);
    assert.equal(projectWorkerDirectoryRow({ ...row, [field]: null }), null, field);
  }
});

test("Phase 3: query accepts entry_id, worker_id, intake_confirmation_status and row projects additive identity/transfer fields", () => {
  const workerId = "a1000000-0000-4000-8000-000000000001";
  const sourceEntryId = "c1000000-0000-4000-8000-000000000099";

  const parsed = query(
    `scope=managed&project_id=proj_a&entry_id=${entryId}&worker_id=${workerId}&intake_confirmation_status=PENDING`,
  );
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.entry_id, entryId);
  assert.equal(parsed.value.worker_id, workerId);
  assert.equal(parsed.value.intake_confirmation_status, "PENDING");

  for (const invalid of [
    "scope=managed&entry_id=not-a-uuid",
    "scope=managed&worker_id=001095000123",
    "scope=managed&intake_confirmation_status=UNKNOWN",
    "scope=managed&intake_confirmation_status=pending",
  ]) {
    assert.deepEqual(query(invalid), { ok: false, code: "WORKER_QUERY_INVALID" }, invalid);
  }

  const projected = projectWorkerDirectoryRow({
    ...row,
    worker_id: workerId,
    worker_code: "NLD-0000042",
    intake_confirmation_status: "PENDING",
    intake_confirmed_at: null,
    transfer_source_entry_id: sourceEntryId,
  });
  assert.equal(projected?.worker_id, workerId);
  assert.equal(projected?.worker_code, "NLD-0000042");
  assert.equal(projected?.intake_confirmation_status, "PENDING");
  assert.equal(projected?.intake_confirmed_at, null);
  assert.equal(projected?.transfer_source_entry_id, sourceEntryId);
  assert.equal(projected?.employment_status, "ON");

  // Confirmed with timestamp + additive R3 worker_profile_version
  const confirmed = projectWorkerDirectoryRow({
    ...row,
    worker_id: workerId,
    worker_code: "NLD-0000042",
    worker_profile_version: 3,
    intake_confirmation_status: "CONFIRMED",
    intake_confirmed_at: "2026-12-06T08:00:00.000000Z",
    transfer_source_entry_id: null,
  });
  assert.equal(confirmed?.worker_profile_version, 3);
  assert.equal(confirmed?.intake_confirmation_status, "CONFIRMED");
  assert.equal(confirmed?.intake_confirmed_at, "2026-12-06T08:00:00.000000Z");

  // Malformed additive identity/transfer fields fail closed
  for (const [label, bad] of Object.entries({
    "bad worker_id": { ...row, worker_id: "not-uuid" },
    "bad worker_code": { ...row, worker_code: "hrp-2026-000001" },
    "bad worker_profile_version": { ...row, worker_profile_version: 0 },
    "bad intake_confirmation_status": { ...row, intake_confirmation_status: "WAITING" },
    "bad intake_confirmed_at": { ...row, intake_confirmed_at: "not-a-date" },
    "bad transfer_source_entry_id": { ...row, transfer_source_entry_id: "nope" },
    "employment_status must not become PENDING": { ...row, employment_status: "PENDING" },
  })) {
    assert.equal(projectWorkerDirectoryRow(bad), null, label);
  }
});

test("Temporary Loan: directory projects all 7 additive loan fields and fails closed on invalid values", () => {
  const loanHomeId = "d1000000-0000-4000-8000-000000000010";
  const pendingLoanTargetId = "d1000000-0000-4000-8000-000000000020";

  const loanRow = projectWorkerDirectoryRow({
    ...row,
    assignment_kind: "TEMPORARY_LOAN",
    loan_home_entry_id: loanHomeId,
    loan_home_project_name: "Dự án A",
    counts_for_recruitment_kpi: false,
    active_loan_out_project_name: null,
    pending_loan_target_entry_id: null,
    pending_loan_target_project_name: null,
  });
  assert.equal(loanRow?.assignment_kind, "TEMPORARY_LOAN");
  assert.equal(loanRow?.loan_home_entry_id, loanHomeId);
  assert.equal(loanRow?.loan_home_project_name, "Dự án A");
  assert.equal(loanRow?.counts_for_recruitment_kpi, false);

  const homeRow = projectWorkerDirectoryRow({
    ...row,
    assignment_kind: "STANDARD",
    loan_home_entry_id: null,
    loan_home_project_name: null,
    counts_for_recruitment_kpi: true,
    active_loan_out_project_name: "Dự án B",
    pending_loan_target_entry_id: pendingLoanTargetId,
    pending_loan_target_project_name: "Dự án C",
  });
  assert.equal(homeRow?.active_loan_out_project_name, "Dự án B");
  assert.equal(homeRow?.pending_loan_target_entry_id, pendingLoanTargetId);
  assert.equal(homeRow?.pending_loan_target_project_name, "Dự án C");

  for (const [label, bad] of Object.entries({
    "bad assignment_kind": { ...row, assignment_kind: "LOAN" },
    "bad loan_home_entry_id": { ...row, loan_home_entry_id: "not-uuid" },
    "bad counts_for_recruitment_kpi": { ...row, counts_for_recruitment_kpi: 1 },
    "bad loan_counts_for_recruitment_kpi": { ...row, loan_counts_for_recruitment_kpi: "false" },
    "null loan_counts_for_recruitment_kpi": { ...row, loan_counts_for_recruitment_kpi: null },
    "bad pending_loan_target_entry_id": { ...row, pending_loan_target_entry_id: "bad" },
  })) {
    assert.equal(projectWorkerDirectoryRow(bad), null, label);
  }

  const noKpiLoanRow = projectWorkerDirectoryRow({
    ...row,
    assignment_kind: "TEMPORARY_LOAN",
    loan_home_entry_id: loanHomeId,
    counts_for_recruitment_kpi: false,
    loan_counts_for_recruitment_kpi: false,
  });
  assert.equal(noKpiLoanRow?.loan_counts_for_recruitment_kpi, false);
});

test("PR #132 Borrowed CCCD: query parses borrowed_id_only and row projects borrowed fields strictly", () => {
  const parsedTrue = query("scope=managed&borrowed_id_only=true");
  assert.equal(parsedTrue.ok, true);
  assert.equal(parsedTrue.value.borrowed_id_only, true);

  const parsedFalse = query("scope=managed&borrowed_id_only=false");
  assert.equal(parsedFalse.ok, true);
  assert.equal(parsedFalse.value.borrowed_id_only, false);

  assert.deepEqual(query("scope=managed&borrowed_id_only=yes"), { ok: false, code: "WORKER_QUERY_INVALID" });

  const borrowedRow = projectWorkerDirectoryRow({
    ...row,
    is_borrowed_id: true,
    borrowed_holder_full_name: "Nguyễn Văn A",
    borrowed_holder_cccd_masked: "***1122",
  });
  assert.equal(borrowedRow?.is_borrowed_id, true);
  assert.equal(borrowedRow?.borrowed_holder_full_name, "Nguyễn Văn A");
  assert.equal(borrowedRow?.borrowed_holder_cccd_masked, "***1122");

  const normalRow = projectWorkerDirectoryRow({
    ...row,
    is_borrowed_id: false,
    borrowed_holder_full_name: null,
    borrowed_holder_cccd_masked: null,
  });
  assert.equal(normalRow?.is_borrowed_id, false);
  assert.equal(normalRow?.borrowed_holder_full_name, null);
  assert.equal(normalRow?.borrowed_holder_cccd_masked, null);

  assert.equal(projectWorkerDirectoryRow({ ...row, is_borrowed_id: "true" }), null);
  assert.equal(projectWorkerDirectoryRow({ ...row, borrowed_holder_full_name: 123 }), null);
  assert.equal(projectWorkerDirectoryRow({ ...row, borrowed_holder_cccd_masked: 456 }), null);
});

test("PR #165: query parses has_worker_account_only strictly", () => {
  const parsedTrue = query("scope=managed&has_worker_account_only=true");
  assert.equal(parsedTrue.ok, true);
  assert.equal(parsedTrue.value.has_worker_account_only, true);

  const parsedOne = query("scope=managed&has_worker_account_only=1");
  assert.equal(parsedOne.ok, true);
  assert.equal(parsedOne.value.has_worker_account_only, true);

  const parsedFalse = query("scope=managed&has_worker_account_only=false");
  assert.equal(parsedFalse.ok, true);
  assert.equal(parsedFalse.value.has_worker_account_only, false);

  assert.deepEqual(query("scope=managed&has_worker_account_only=yes"), {
    ok: false,
    code: "WORKER_QUERY_INVALID",
  });
});
