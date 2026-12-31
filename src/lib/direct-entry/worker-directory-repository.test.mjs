import assert from "node:assert/strict";
import test from "node:test";

import {
  WORKER_DIRECTORY_RPC_NAMES,
  classifyWorkerDirectoryError,
  createWorkerDirectoryRepository,
} from "./worker-directory-repository.ts";

const actor = {
  auth_subject: "91000000-0000-4000-8000-000000000001",
  app_user_id: "92000000-0000-4000-8000-000000000001",
};
const entryId = "c1000000-0000-4000-8000-000000000001";
const recruiterId = "d1000000-0000-4000-8000-000000000001";

const row = {
  entry_id: entryId,
  entry_version: 1,
  submission_state: "SUBMITTED",
  employee_code: "hrp-2026-300001",
  display_name: "Worker One",
  project_id: "proj_a",
  project_display: "Project A",
  first_work_date: "2026-10-01",
  labor_type: "TEMPORARY",
  labor_type_display: "Thời vụ",
  employment_status: null,
  recruiter_id: recruiterId,
  recruiter_display: "Recruiter A",
  payment: null,
  pending_request: null,
  last_decision: null,
  is_project_manager: false,
  allowed_actions: {
    view: true, view_pii: true, view_payment: true,
    propose_change: false, propose_change_code: "PROPOSE_PENDING_W04_POLICY",
    direct_edit: false,
  },
};
const payload = {
  items: [row], scope: "managed", page_size: 25, has_more: false, next_cursor: null,
  authorization_date: "2026-10-08",
  summary: { total_workers: 1, project_count: 1, recruiter_count: 1 },
};
const query = {
  scope: "managed", project_id: null, recruiter_id: null,
  employment_status: null, search: null,
  first_work_date_from: null, first_work_date_to: null, provider_type: null, labor_type: null,
  cursor: null, page_size: 25,
};

test("the worker directory repository exposes only paginated read RPCs", () => {
  assert.deepEqual([...WORKER_DIRECTORY_RPC_NAMES], [
    "direct_entry_list_workers",
    "direct_entry_list_workers_with_account_state",
    "worker_identity_get_worker_directory_by_entry",
    "worker_identity_list_workers_filtered",
  ]);
  for (const forbidden of [
    "direct_entry_assign_project_manager",
    "direct_entry_actor_can_access_project",
    "direct_entry_read_projection",
    "direct_entry_list_own_submissions",
    "direct_entry_create_project",
  ]) {
    assert.equal(WORKER_DIRECTORY_RPC_NAMES.includes(forbidden), false, forbidden);
  }
});

test("listWorkers calls only its RPC with the server actor and exact query", async () => {
  const calls = [];
  let data = payload;
  const repository = createWorkerDirectoryRepository(async (name, args) => {
    calls.push({ name, args });
    return { data, error: null };
  });
  // The RPC echoes the requested scope; the projector refuses a mismatch.
  data = { ...payload, scope: "recruited" };
  const requested = {
    ...actor, ...query, scope: "recruited", project_id: "proj_a",
    recruiter_id: recruiterId, employment_status: "ON", search: "000021",
    first_work_date_from: "2026-10-01", first_work_date_to: "2026-10-31",
    provider_type: "hrp", labor_type: "TEMPORARY",
    cursor: "2026-10-08T09:00:00.000000Z|" + entryId,
  };
  const result = await repository.listWorkers(requested);
  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { ...payload, scope: "recruited" });
  assert.deepEqual(calls, [{
    name: "worker_identity_list_workers_filtered",
    args: {
      p_actor_app_user_id: actor.app_user_id,
      p_scope: "recruited",
      p_worker_id: null,
      p_intake_confirmation_status: null,
      p_project_id: "proj_a",
      p_search: "000021",
      p_page_size: 25,
      p_authorization_date: null,
      p_recruiter_id: recruiterId,
      p_employment_status: "ON",
      p_cursor: "2026-10-08T09:00:00.000000Z|" + entryId,
      p_first_work_date_from: "2026-10-01",
      p_first_work_date_to: "2026-10-31",
      p_provider_type: "hrp",
      p_labor_type: "TEMPORARY",
      p_include_worker_account_state: false,
    },
  }]);

  const teamCalls = [];
  const teamRepository = createWorkerDirectoryRepository(async (name, args) => {
    teamCalls.push({ name, args });
    return { data: { ...payload, scope: "team" }, error: null };
  });
  const teamResult = await teamRepository.listWorkers({ ...actor, ...query, scope: "team" });
  assert.equal(teamResult.ok, true);
  assert.equal(teamCalls[0].args.p_scope, "team");
});

test("the enabled worker portal lists account states with one directory RPC", async () => {
  const calls = [];
  const items = [{ ...payload.items[0], worker_account_state: "MISSING_CCCD" }];
  const repository = createWorkerDirectoryRepository(async (name) => {
    calls.push(name);
    return { data: { ...payload, items }, error: null };
  }, true);
  const result = await repository.listWorkers({ ...actor, ...query, scope: payload.scope });
  assert.deepEqual(calls, ["worker_identity_list_workers_filtered"]);
  assert.equal(result.ok, true);
  assert.equal(result.data.items[0].worker_account_state, "MISSING_CCCD");
});

test("SQLSTATE classification reuses the shared read/mutation table", () => {
  assert.equal(classifyWorkerDirectoryError({ code: "42501" }), "denied");
  assert.equal(classifyWorkerDirectoryError({ code: "22023" }), "invalid");
  assert.equal(classifyWorkerDirectoryError({ code: "P0002" }), "not-found");
  assert.equal(classifyWorkerDirectoryError({ code: "40001" }), "conflict");
  assert.equal(classifyWorkerDirectoryError({ code: "PT409" }), "conflict");
  assert.equal(classifyWorkerDirectoryError({ code: "XX000" }), "unavailable");
  assert.equal(classifyWorkerDirectoryError({}), "unavailable");
});

test("errors and malformed payloads never produce a success", async () => {
  for (const [error, kind] of [
    [{ code: "42501" }, "denied"],
    [{ code: "22023" }, "invalid"],
    [{ code: "P0002" }, "not-found"],
    [{ code: "40001" }, "unavailable"],
    [{ code: "XX000" }, "unavailable"],
  ]) {
    const repository = createWorkerDirectoryRepository(async () => ({ data: null, error }));
    const result = await repository.listWorkers({ ...actor, ...query });
    assert.deepEqual(result, { ok: false, kind }, JSON.stringify(error));
  }

  for (const data of [
    null,
    {},
    { ...payload, scope: "recruited" },
    { ...payload, page_size: 50 },
    { ...payload, items: [{ ...row, national_id: "012345678901" }] },
    { ...payload, next_cursor: "nope", has_more: true },
  ]) {
    const repository = createWorkerDirectoryRepository(async () => ({ data, error: null }));
    const result = await repository.listWorkers({ ...actor, ...query });
    assert.deepEqual(result, { ok: false, kind: "unavailable" });
  }

  const throwing = createWorkerDirectoryRepository(async () => {
    throw new Error("boom");
  });
  assert.deepEqual(await throwing.listWorkers({ ...actor, ...query }),
    { ok: false, kind: "unavailable" });
});

test("entry_id query delegates to worker_identity_get_worker_directory_by_entry and preserves OFF / 0-row / page_size shape", async () => {
  const calls = [];
  const offRow = {
    ...row,
    employment_status: "OFF",
    worker_id: "a1000000-0000-4000-8000-000000000001",
    worker_code: "NLD-0000001",
    intake_confirmation_status: "CONFIRMED",
    intake_confirmed_at: null,
    transfer_source_entry_id: null,
  };
  const repository = createWorkerDirectoryRepository(async (name, args) => {
    calls.push({ name, args });
    return {
      data: {
        items: [offRow],
        scope: "managed",
        page_size: 1,
        has_more: false,
        next_cursor: null,
        authorization_date: "2026-12-06",
        summary: { total_workers: 1, project_count: 1, recruiter_count: 1 },
      },
      error: null,
    };
  });

  const res = await repository.listWorkers({
    ...actor,
    ...query,
    scope: "managed",
    project_id: "proj_a",
    entry_id: entryId,
    page_size: 25,
  });
  assert.equal(res.ok, true);
  assert.equal(res.data.page_size, 25);
  assert.equal(res.data.has_more, false);
  assert.equal(res.data.next_cursor, null);
  assert.equal(res.data.items.length, 1);
  assert.equal(res.data.items[0].employment_status, "OFF");
  assert.equal(res.data.items[0].worker_code, "NLD-0000001");
  assert.deepEqual(calls, [
    {
      name: "worker_identity_get_worker_directory_by_entry",
      args: {
        p_actor_app_user_id: actor.app_user_id,
        p_scope: "managed",
        p_entry_id: entryId,
        p_project_id: "proj_a",
        p_authorization_date: null,
      },
    },
  ]);

  // 0 rows when not in actor's live managed scope
  const emptyRepo = createWorkerDirectoryRepository(async () => ({
    data: {
      items: [],
      scope: "managed",
      page_size: 1,
      has_more: false,
      next_cursor: null,
      authorization_date: "2026-12-06",
      summary: { total_workers: 0, project_count: 0, recruiter_count: 0 },
    },
    error: null,
  }));
  const emptyRes = await emptyRepo.listWorkers({
    ...actor,
    ...query,
    scope: "managed",
    entry_id: entryId,
  });
  assert.equal(emptyRes.ok, true);
  assert.equal(emptyRes.data.items.length, 0);
  assert.equal(emptyRes.data.summary.total_workers, 0);

  // Malformed response (has_more: true or >1 row) fails closed
  const malformedRepo = createWorkerDirectoryRepository(async () => ({
    data: {
      items: [offRow, offRow],
      scope: "managed",
      page_size: 25,
      has_more: false,
      next_cursor: null,
      authorization_date: "2026-12-06",
      summary: { total_workers: 2, project_count: 1, recruiter_count: 1 },
    },
    error: null,
  }));
  assert.deepEqual(
    await malformedRepo.listWorkers({ ...actor, ...query, scope: "managed", entry_id: entryId }),
    { ok: false, kind: "unavailable" },
  );
});

test("worker_id and intake_confirmation_status delegate to worker_identity_list_workers_filtered SQL RPC", async () => {
  const workerId = "a1000000-0000-4000-8000-000000000001";
  const calls = [];
  const pendingRow = {
    ...row,
    worker_id: workerId,
    worker_code: "NLD-0000001",
    intake_confirmation_status: "PENDING",
    intake_confirmed_at: null,
    transfer_source_entry_id: "c1000000-0000-4000-8000-000000000099",
  };
  const filteredPage = {
    items: [pendingRow],
    scope: "managed",
    page_size: 25,
    has_more: false,
    next_cursor: null,
    authorization_date: "2026-12-06",
    summary: { total_workers: 1, project_count: 1, recruiter_count: 1 },
  };
  const repository = createWorkerDirectoryRepository(async (name, args) => {
    calls.push({ name, args });
    return { data: filteredPage, error: null };
  }, true);

  const res = await repository.listWorkers({
    ...actor,
    ...query,
    scope: "managed",
    project_id: "proj_a",
    recruiter_id: recruiterId,
    employment_status: "ON",
    search: "NLD-0000001",
    worker_id: workerId,
    intake_confirmation_status: "PENDING",
    first_work_date_from: "2026-12-01",
    first_work_date_to: "2026-12-31",
    provider_type: "hrp",
    labor_type: "TEMPORARY",
    page_size: 25,
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.data, filteredPage);
  assert.deepEqual(calls, [
    {
      name: "worker_identity_list_workers_filtered",
      args: {
        p_actor_app_user_id: actor.app_user_id,
        p_scope: "managed",
        p_worker_id: workerId,
        p_intake_confirmation_status: "PENDING",
        p_project_id: "proj_a",
        p_search: "NLD-0000001",
        p_page_size: 25,
        p_authorization_date: null,
        p_recruiter_id: recruiterId,
        p_employment_status: "ON",
        p_cursor: null,
        p_first_work_date_from: "2026-12-01",
        p_first_work_date_to: "2026-12-31",
        p_provider_type: "hrp",
        p_labor_type: "TEMPORARY",
        p_include_worker_account_state: true,
      },
    },
  ]);

  // Error classification and malformed projection still fail closed
  const deniedRepo = createWorkerDirectoryRepository(async () => ({
    data: null,
    error: { code: "42501" },
  }));
  assert.deepEqual(
    await deniedRepo.listWorkers({ ...actor, ...query, intake_confirmation_status: "PENDING" }),
    { ok: false, kind: "denied" },
  );
  const malformedRepo = createWorkerDirectoryRepository(async () => ({
    data: { ...filteredPage, ok: true },
    error: null,
  }));
  assert.deepEqual(
    await malformedRepo.listWorkers({ ...actor, ...query, worker_id: workerId }),
    { ok: false, kind: "unavailable" },
  );
});

test("falls back to legacy directory RPCs only on missing filtered RPC error without Phase 3 filters", async () => {
  const calls = [];
  const legacyRepo = createWorkerDirectoryRepository(async (name, args) => {
    calls.push({ name, args });
    if (name === "worker_identity_list_workers_filtered") {
      return { data: null, error: { code: "42883", message: "function does not exist" } };
    }
    return { data: payload, error: null };
  });
  const okLegacy = await legacyRepo.listWorkers({ ...actor, ...query, scope: payload.scope });
  assert.equal(okLegacy.ok, true);
  assert.deepEqual(calls.map((c) => c.name), [
    "worker_identity_list_workers_filtered",
    "direct_entry_list_workers",
  ]);

  const portalCalls = [];
  const portalLegacyRepo = createWorkerDirectoryRepository(async (name) => {
    portalCalls.push(name);
    if (name === "worker_identity_list_workers_filtered") {
      return { data: null, error: { code: "PGRST202", message: "Could not find the function in the schema cache" } };
    }
    return { data: payload, error: null };
  }, true);
  const okPortalLegacy = await portalLegacyRepo.listWorkers({ ...actor, ...query, scope: payload.scope });
  assert.equal(okPortalLegacy.ok, true);
  assert.deepEqual(portalCalls, [
    "worker_identity_list_workers_filtered",
    "direct_entry_list_workers_with_account_state",
  ]);

  // Does NOT fall back when Phase 3 worker_id filter is supplied
  const noFallbackCalls = [];
  const filteredRepo = createWorkerDirectoryRepository(async (name) => {
    noFallbackCalls.push(name);
    return { data: null, error: { code: "42883", message: "function does not exist" } };
  });
  const workerId = "b1000000-0000-4000-8000-000000000001";
  const failFiltered = await filteredRepo.listWorkers({ ...actor, ...query, worker_id: workerId });
  assert.deepEqual(failFiltered, { ok: false, kind: "unavailable" });
  assert.deepEqual(noFallbackCalls, ["worker_identity_list_workers_filtered"]);
});

test("PR #132 Borrowed CCCD: forwards p_borrowed_id_only=true and does not fall back to legacy RPC when borrowed_id_only is active", async () => {
  const calls = [];
  const repo = createWorkerDirectoryRepository(async (name, args) => {
    calls.push({ name, args });
    return {
      data: {
        ...payload,
        items: [
          {
            ...payload.items[0],
            is_borrowed_id: true,
            borrowed_holder_full_name: "Nguyễn Văn A",
            borrowed_holder_cccd_masked: "***1122",
          },
        ],
      },
      error: null,
    };
  });
  const ok = await repo.listWorkers({ ...actor, ...query, scope: payload.scope, borrowed_id_only: true });
  assert.equal(ok.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "worker_identity_list_workers_filtered");
  assert.equal(calls[0].args.p_borrowed_id_only, true);
  if (ok.ok) {
    assert.equal(ok.data.items[0].is_borrowed_id, true);
    assert.equal(ok.data.items[0].borrowed_holder_full_name, "Nguyễn Văn A");
    assert.equal(ok.data.items[0].borrowed_holder_cccd_masked, "***1122");
  }

  // Must not fall back to legacy RPC when borrowed_id_only=true
  const noFallbackCalls = [];
  const missingRepo = createWorkerDirectoryRepository(async (name) => {
    noFallbackCalls.push(name);
    return { data: null, error: { code: "42883", message: "function does not exist" } };
  });
  const failed = await missingRepo.listWorkers({ ...actor, ...query, scope: payload.scope, borrowed_id_only: true });
  assert.deepEqual(failed, { ok: false, kind: "unavailable" });
  assert.deepEqual(noFallbackCalls, ["worker_identity_list_workers_filtered"]);
});

test("PR #165: forwards p_has_worker_account_only=true and does not fall back to legacy RPC when active", async () => {
  const calls = [];
  const repo = createWorkerDirectoryRepository(async (name, args) => {
    calls.push({ name, args });
    return { data: payload, error: null };
  }, true);
  const ok = await repo.listWorkers({
    ...actor,
    ...query,
    scope: payload.scope,
    has_worker_account_only: true,
  });
  assert.equal(ok.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "worker_identity_list_workers_filtered");
  assert.equal(calls[0].args.p_has_worker_account_only, true);

  const noFallbackCalls = [];
  const missingRepo = createWorkerDirectoryRepository(async (name) => {
    noFallbackCalls.push(name);
    return { data: null, error: { code: "42883", message: "function does not exist" } };
  }, true);
  const failed = await missingRepo.listWorkers({
    ...actor,
    ...query,
    scope: payload.scope,
    has_worker_account_only: true,
  });
  assert.deepEqual(failed, { ok: false, kind: "unavailable" });
  assert.deepEqual(noFallbackCalls, ["worker_identity_list_workers_filtered"]);
});
