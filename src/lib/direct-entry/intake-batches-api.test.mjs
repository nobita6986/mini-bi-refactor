import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  cancelPendingIntake,
  getIntakeBatchEntries,
  listIntakeBatches,
} from "./intake-batches-api.ts";
import {
  projectCancelPendingIntakeRequest,
  projectCancelPendingIntakeResult,
  projectIntakeBatchDetail,
  projectIntakeBatchListPage,
  projectIntakeBatchListQuery,
} from "./intake-batches-contract.ts";
import { createIntakeBatchesRepository } from "./intake-batches-repository.ts";
import { projectWorkerDirectoryRow } from "./worker-directory-contract.ts";
import {
  intakeBatchesQuery,
  parseIntakeBatchPageResponse,
} from "./worker-operations-model.ts";

const AUTH_ID = "11111111-1111-4111-8111-111111111111";
const APP_ID = "22222222-2222-4222-8222-222222222222";
const SUB_ID = "33333333-3333-4333-8333-333333333333";
const ENTRY_1 = "44444444-4444-4444-8444-444444444444";
const REC_ID = "55555555-5555-4555-8555-555555555555";
const WORKER_ID = "66666666-6666-4666-8666-666666666666";

function okSession() {
  return Promise.resolve({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_ID,
        app_user_id: APP_ID,
      },
    },
  });
}

test("projectIntakeBatchListQuery validates scope, only_pending, search, page_size, and cursor", () => {
  const def = projectIntakeBatchListQuery(new URLSearchParams());
  assert.equal(def.ok, true);
  assert.deepEqual(def.value, {
    scope: "own",
    only_pending: false,
    search: null,
    page_size: 25,
    cursor: null,
  });

  const full = projectIntakeBatchListQuery(
    new URLSearchParams(
      `scope=all&only_pending=true&search=%20#33333333%20&page_size=20&cursor=20261212080000123456:${SUB_ID}`,
    ),
  );
  assert.equal(full.ok, true);
  assert.equal(full.value.scope, "all");
  assert.equal(full.value.only_pending, true);
  assert.equal(full.value.search, "#33333333");
  assert.equal(full.value.page_size, 20);

  assert.equal(
    projectIntakeBatchListQuery(new URLSearchParams("scope=team")).ok,
    false,
  );
  assert.equal(
    projectIntakeBatchListQuery(new URLSearchParams("unknown=1")).ok,
    false,
  );
  assert.equal(
    projectIntakeBatchListQuery(new URLSearchParams("page_size=100")).ok,
    false,
  );
});

test("intakeBatchesQuery and parseIntakeBatchPageResponse project server batch pages strictly", () => {
  assert.equal(
    intakeBatchesQuery({ scope: "own", cursor: null }),
    "?scope=own&page_size=25",
  );
  assert.equal(
    intakeBatchesQuery({
      scope: "all",
      onlyPending: true,
      search: "Lò Hải Đăng",
      cursor: `20261212080000123456:${SUB_ID}`,
    }),
    `?scope=all&page_size=25&only_pending=true&search=${encodeURIComponent("Lò Hải Đăng")}&cursor=${encodeURIComponent(`20261212080000123456:${SUB_ID}`)}`,
  );

  const rawPage = {
    ok: true,
    items: [
      {
        submission_id: SUB_ID,
        state: "SUBMITTED",
        version: 1,
        created_at: "2026-12-12T08:00:00.000000Z",
        updated_at: "2026-12-12T08:00:00.000000Z",
        submitted_at: "2026-12-12T08:00:00.000000Z",
        creator_user_id: APP_ID,
        creator_display_name: "Nguyễn Thế Việt",
        project_scoped: false,
        total_entry_count: 2,
        active_entry_count: 2,
        pending_confirmation_count: 1,
        voided_entry_count: 0,
        project_names: ["Công Ty Tnhh Valuetronics Việt Nam"],
        sample_worker_names: ["Lò Hải Đăng", "Hà Việt Quân"],
        can_cancel_pending: true,
        allowed_transitions: [],
      },
    ],
    scope: "own",
    is_full_admin: false,
    page_size: 25,
    has_more: false,
    next_cursor: null,
  };

  const parsed = parseIntakeBatchPageResponse(rawPage, { page_size: 25 });
  assert.ok(parsed);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].creator_display_name, "Nguyễn Thế Việt");
  assert.equal(parsed.items[0].can_cancel_pending, true);
  assert.equal(parsed.items[0].pending_confirmation_count, 1);

  assert.equal(
    projectIntakeBatchListPage({ ...rawPage, extra_key: true }, { page_size: 25 }),
    null,
  );
});

test("projectIntakeBatchDetail projects historical and pending workers with masked CCCD only", () => {
  const rawDetail = {
    submission_id: SUB_ID,
    state: "SUBMITTED",
    version: 1,
    created_at: "2026-12-12T08:00:00.000000Z",
    updated_at: "2026-12-12T08:00:00.000000Z",
    submitted_at: "2026-12-12T08:00:00.000000Z",
    creator_user_id: APP_ID,
    creator_display_name: "Nguyễn Thế Việt",
    project_scoped: false,
    total_entry_count: 1,
    active_entry_count: 1,
    pending_confirmation_count: 1,
    voided_entry_count: 0,
    can_cancel_pending: true,
    entries: [
      {
        entry_id: ENTRY_1,
        employee_code: "hrp-2026-005030",
        worker_id: WORKER_ID,
        worker_code: "NLD-0001711",
        worker_profile_voided: false,
        display_name: "Lò Hải Đăng",
        cccd_masked: "********1234",
        project_id: "valuetronics",
        project_display: "Công Ty Tnhh Valuetronics Việt Nam",
        first_work_date: "2026-12-11",
        labor_type: "TEMPORARY",
        labor_type_display: "Thời vụ",
        recruiter_id: REC_ID,
        recruiter_display: "Nguyễn Thế Việt",
        provider_type: "hrp",
        collaborator_display_name: null,
        vendor_display_name: null,
        employment_status: "ON",
        intake_confirmation_status: "PENDING",
        assignment_kind: "STANDARD",
        loan_home_project_name: null,
        voided_at: null,
        voided_by_display_name: null,
        void_reason_text: null,
        can_cancel_pending_entry: true,
      },
    ],
  };

  const projected = projectIntakeBatchDetail(rawDetail, { submission_id: SUB_ID });
  assert.ok(projected);
  assert.equal(projected.entries.length, 1);
  assert.equal(projected.entries[0].worker_code, "NLD-0001711");
  assert.equal(projected.entries[0].can_cancel_pending_entry, true);
  assert.equal(
    projectIntakeBatchDetail(rawDetail, { submission_id: ENTRY_1 }),
    null,
  );
});

test("projectWorkerDirectoryRow accepts optional submission_id, can_cancel_pending_intake, and sibling_pending_intake_count", () => {
  const baseRow = {
    entry_id: ENTRY_1,
    entry_version: 1,
    submission_state: "SUBMITTED",
    employee_code: "hrp-2026-005030",
    display_name: "Lò Hải Đăng",
    project_id: "valuetronics",
    project_display: "Công Ty Tnhh Valuetronics Việt Nam",
    first_work_date: "2026-12-11",
    labor_type: "TEMPORARY",
    labor_type_display: "Thời vụ",
    employment_status: "ON",
    recruiter_id: REC_ID,
    recruiter_display: "Nguyễn Thế Việt",
    payment: null,
    pending_request: null,
    last_decision: null,
    is_project_manager: true,
    allowed_actions: {
      view: true,
      view_pii: true,
      view_payment: true,
      propose_change: true,
      propose_change_code: null,
      direct_edit: false,
    },
  };

  const withCancelFields = projectWorkerDirectoryRow({
    ...baseRow,
    submission_id: SUB_ID,
    can_cancel_pending_intake: true,
    sibling_pending_intake_count: 2,
  });
  assert.ok(withCancelFields);
  assert.equal(withCancelFields.submission_id, SUB_ID);
  assert.equal(withCancelFields.can_cancel_pending_intake, true);
  assert.equal(withCancelFields.sibling_pending_intake_count, 2);

  assert.equal(
    projectWorkerDirectoryRow({
      ...baseRow,
      sibling_pending_intake_count: -1,
    }),
    null,
  );
});

test("intake-batches API routes enforce flag, CSRF, authority guard, idempotency header match, and safe conflict codes", async () => {
  // 1. Flag disabled => 404 before reading session
  const offRes = await listIntakeBatches(
    new Request("https://bi.x-ai.click/api/direct-entry/intake-batches"),
    "false",
    {
      resolveSession: () => {
        throw new Error("must not call session when flag disabled");
      },
      repository: createIntakeBatchesRepository(),
    },
  );
  assert.equal(offRes.status, 404);

  // 2. Cross-origin POST => 403 CSRF_REJECTED
  const csrfRes = await cancelPendingIntake(
    new Request(`https://bi.x-ai.click/api/direct-entry/intake-batches/${SUB_ID}/cancel-pending`, {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        host: "bi.x-ai.click",
        "content-type": "application/json",
      },
      body: JSON.stringify({ reason: "Nhập nhầm dự án", idempotency_key: "idem-1" }),
    }),
    SUB_ID,
    "true",
    {
      resolveSession: okSession,
      repository: createIntakeBatchesRepository(),
    },
  );
  assert.equal(csrfRes.status, 403);
  assert.equal((await csrfRes.json()).code, "CSRF_REJECTED");

  // 3. Client authority field injection => 400 CLIENT_AUTHORITY_FIELD_FORBIDDEN
  const authFieldRes = await cancelPendingIntake(
    new Request(`https://bi.x-ai.click/api/direct-entry/intake-batches/${SUB_ID}/cancel-pending`, {
      method: "POST",
      headers: {
        origin: "https://bi.x-ai.click",
        host: "bi.x-ai.click",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        app_user_id: APP_ID,
        reason: "Nhập nhầm dự án",
        idempotency_key: "idem-1",
      }),
    }),
    SUB_ID,
    "true",
    {
      resolveSession: okSession,
      repository: createIntakeBatchesRepository(),
    },
  );
  assert.equal(authFieldRes.status, 400);
  assert.equal((await authFieldRes.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  // 4. Safe PT409 conflict code pass-through & successful cancel projection
  const repoConflict = createIntakeBatchesRepository(async (fnName) => {
    assert.equal(fnName, "direct_entry_cancel_pending_intake");
    return {
      data: null,
      error: { code: "PT409", message: "INTAKE_NOT_PENDING_CONFIRMATION" },
    };
  });
  const conflictRes = await cancelPendingIntake(
    new Request(`https://bi.x-ai.click/api/direct-entry/intake-batches/${SUB_ID}/cancel-pending`, {
      method: "POST",
      headers: {
        origin: "https://bi.x-ai.click",
        host: "bi.x-ai.click",
        "content-type": "application/json",
        "idempotency-key": "idem-2",
      },
      body: JSON.stringify({
        entry_id: ENTRY_1,
        reason: "NLĐ báo không sang dự án nữa",
        idempotency_key: "idem-2",
      }),
    }),
    SUB_ID,
    "true",
    {
      resolveSession: okSession,
      repository: repoConflict,
    },
  );
  assert.equal(conflictRes.status, 409);
  assert.equal((await conflictRes.json()).code, "INTAKE_NOT_PENDING_CONFIRMATION");

  const repoOk = createIntakeBatchesRepository(async (fnName, args) => {
    assert.equal(fnName, "direct_entry_cancel_pending_intake");
    assert.equal(args.p_submission_id, SUB_ID);
    assert.equal(args.p_entry_id, null);
    assert.equal(args.p_reason, "Hủy toàn bộ đợt chờ nhập nhầm");
    return {
      data: {
        ok: true,
        replayed: false,
        submission_id: SUB_ID,
        cancelled_entry_ids: [ENTRY_1],
        cancelled_count: 1,
        remaining_pending_count: 0,
        archived_profile_count: 1,
        reverted_profile_count: 0,
      },
      error: null,
    };
  });
  const okRes = await cancelPendingIntake(
    new Request(`https://bi.x-ai.click/api/direct-entry/intake-batches/${SUB_ID}/cancel-pending`, {
      method: "POST",
      headers: {
        origin: "https://bi.x-ai.click",
        host: "bi.x-ai.click",
        "content-type": "application/json",
        "idempotency-key": "idem-3",
      },
      body: JSON.stringify({
        entry_id: null,
        reason: "  Hủy toàn bộ đợt chờ nhập nhầm  ",
        idempotency_key: "idem-3",
      }),
    }),
    SUB_ID,
    "true",
    {
      resolveSession: okSession,
      repository: repoOk,
    },
  );
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.ok, true);
  assert.equal(okBody.cancelled_count, 1);
  assert.equal(okBody.archived_profile_count, 1);

  // 4b. Reusing idempotency key with different input (SQLSTATE 22023) => 409 conflict
  const repoIdemMismatch = createIntakeBatchesRepository(async () => ({
    data: null,
    error: { code: "22023", message: "idempotency key reused with different input" },
  }));
  const idemMismatchRes = await cancelPendingIntake(
    new Request(`https://bi.x-ai.click/api/direct-entry/intake-batches/${SUB_ID}/cancel-pending`, {
      method: "POST",
      headers: {
        origin: "https://bi.x-ai.click",
        host: "bi.x-ai.click",
        "content-type": "application/json",
        "idempotency-key": "idem-3",
      },
      body: JSON.stringify({
        entry_id: ENTRY_1,
        reason: "Thử gửi lại cùng idempotency key với payload khác",
        idempotency_key: "idem-3",
      }),
    }),
    SUB_ID,
    "true",
    {
      resolveSession: okSession,
      repository: repoIdemMismatch,
    },
  );
  assert.equal(idemMismatchRes.status, 409);

  // 5. Detail endpoint rejects extra query params
  const badDetailQuery = await getIntakeBatchEntries(
    new Request(`https://bi.x-ai.click/api/direct-entry/intake-batches/${SUB_ID}?foo=1`),
    SUB_ID,
    "true",
    {
      resolveSession: okSession,
      repository: repoOk,
    },
  );
  assert.equal(badDetailQuery.status, 400);

  // 6. Contract helpers reject short reason and bad cancel shape
  assert.equal(
    projectCancelPendingIntakeRequest({ reason: "ab", idempotency_key: "k1" }).ok,
    false,
  );
  assert.equal(
    projectCancelPendingIntakeResult({ ok: true }, { submission_id: SUB_ID }),
    null,
  );
});

test("UI components wire clickable batch detail, cancel-pending actions, and 1-column status badge layout", () => {
  const dialogsSrc = readFileSync(
    new URL("../../components/direct-entry/intake-batch-dialogs.tsx", import.meta.url),
    "utf8",
  );
  const opsSrc = readFileSync(
    new URL("../../components/direct-entry/worker-operations.tsx", import.meta.url),
    "utf8",
  );
  const cssSrc = readFileSync(
    new URL("../../components/direct-entry/worker-operations.module.css", import.meta.url),
    "utf8",
  );

  assert.match(dialogsSrc, /data-testid="intake-batch-detail-dialog"/);
  assert.match(dialogsSrc, /data-testid="cancel-pending-intake-dialog"/);
  assert.match(dialogsSrc, /data-testid="cancel-pending-scope-single"/);
  assert.match(dialogsSrc, /data-testid="cancel-pending-scope-batch"/);
  assert.match(dialogsSrc, /WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT/);

  assert.match(opsSrc, /data-testid="intake-batch-scope-all"/);
  assert.match(opsSrc, /data-testid="intake-batch-view-btn"/);
  assert.match(opsSrc, /data-testid="intake-batch-cancel-pending-btn"/);
  assert.match(opsSrc, /data-testid="worker-row-cancel-pending-btn"/);

  assert.match(cssSrc, /\.statusBadgeGroup\s*\{[\s\S]*flex-direction:\s*column;/);
});
