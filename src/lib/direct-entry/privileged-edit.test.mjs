import assert from "node:assert/strict";
import test from "node:test";

import { privilegedEditEntry, projectPrivilegedEditRequest } from "./privileged-edit-api.ts";
import { classifyPrivilegedEditError, createPrivilegedEditRepository } from "./privileged-edit-repository.ts";

const actor = {
  auth_subject: "91000000-0000-4000-8000-000000000001",
  app_user_id: "92000000-0000-4000-8000-000000000001",
};
const entryId = "c1000000-0000-4000-8000-000000000001";
const validBody = {
  expected_entry_version: 3,
  patch: { labor_type: "PERMANENT" },
  reason: "R3 correction",
};

function request(body = validBody, headers = {}) {
  return new Request("https://example.test/api/direct-entry/entries/" + entryId + "/privileged-edit", {
    method: "POST",
    headers: {
      origin: "https://example.test",
      host: "example.test",
      "content-type": "application/json",
      "idempotency-key": "00000000-0000-4000-8000-000000000900",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function dependencies(overrides = {}) {
  const calls = [];
  let sessions = 0;
  return {
    calls,
    sessionCount: () => sessions,
    resolveSession: async () => {
      sessions += 1;
      return { actor: { ok: true, actor }, response_headers: {} };
    },
    repository: {
      async edit(input) {
        calls.push(input);
        return { ok: true, data: { entry_id: entryId, version: 4 } };
      },
      ...overrides,
    },
  };
}

test("R3: patch projection is strict and refuses authority keys and malformed CMT/CCCD", () => {
  assert.deepEqual(projectPrivilegedEditRequest(validBody), {
    expected_entry_version: 3, patch: { labor_type: "PERMANENT" }, reason: "R3 correction",
  });
  assert.deepEqual(projectPrivilegedEditRequest({ ...validBody, patch: {
    employment_status: { status: "OFF", effective_date: "2026-10-14", leave_reason: "Nghỉ" },
  } })?.patch, {
    employment_status: { status: "OFF", effective_date: "2026-10-14", leave_reason: "Nghỉ" },
  });
  for (const bad of [
    { ...validBody, expected_entry_version: 0 },
    { ...validBody, expected_entry_version: "3" },
    { ...validBody, reason: 1 },
    { ...validBody, reason: "x".repeat(1001) },
    { ...validBody, patch: {} },
    { ...validBody, patch: { team_id: "x" } },
    { ...validBody, patch: { provider_type: "vendor" } },
    { ...validBody, patch: { app_user_id: actor.app_user_id } },
    { ...validBody, patch: { version: 9 } },
    // P3.1-W02C-R1: the catalog owns existence; this layer owns the canonical key
    // SHAPE, so the rejected fixture is a malformed key, not an unknown one.
    { ...validBody, patch: { labor_type: "official" } },
    { ...validBody, patch: { project_id: "bad project" } },
    { ...validBody, patch: { first_work_date: "01/02/2026" } },
    { ...validBody, patch: { recruiter_id: "nope" } },
    { ...validBody, patch: { employment_status: { status: "OFF", effective_date: "2026-10-14" } } },
    { ...validBody, patch: { employment_status: { status: "ON", effective_date: "14/10/2026" } } },
    { ...validBody, patch: { employment_status: {
      status: "ON", effective_date: "2026-10-14", leave_reason: "không hợp lệ",
    } } },
    { ...validBody, extra: 1 },
    { patch: { labor_type: "PERMANENT" }, reason: "x" },
    null, [], "x",
  ]) {
    assert.equal(projectPrivilegedEditRequest(bad), null, JSON.stringify(bad));
  }
  for (const body of [
    { expected_entry_version: 3, patch: { labor_type: "PERMANENT" } },
    { ...validBody, reason: null },
    { ...validBody, reason: "  \t  " },
  ]) {
    assert.equal(projectPrivilegedEditRequest(body)?.reason, null);
  }
  assert.equal(projectPrivilegedEditRequest({ ...validBody, reason: "  Reviewed  " })?.reason,
    "Reviewed");
  // The canonical CMT/CCCD rule of P2.5-HF-R2 applies on this path too.
  assert.equal(projectPrivilegedEditRequest({ ...validBody,
    patch: { worker_details: { national_id: { state: "provided", value: "012345678901" } } } }) !== null,
  true);
  for (const bad of ["0123 456 78901", "NOT-REAL", "12345678"]) {
    assert.equal(projectPrivilegedEditRequest({ ...validBody,
      patch: { worker_details: { national_id: { state: "provided", value: bad } } } }), null, bad);
  }
});

test("R3: the API gate, CSRF, headers and session fail closed before the repository", async () => {
  const gated = dependencies();
  assert.equal((await privilegedEditEntry(request(), entryId, undefined, gated)).status, 404);
  assert.equal(gated.sessionCount(), 0);

  for (const [label, req, status, code] of [
    ["bad entry id", request(), 400, "ENTRY_ID_INVALID"],
    ["no origin", request(validBody, { origin: "" }), 403, "CSRF_REJECTED"],
    ["cross origin", request(validBody, { origin: "https://evil.test" }), 403, "CSRF_REJECTED"],
    ["bad content type", request(validBody, { "content-type": "text/plain" }), 400,
      "CONTENT_TYPE_INVALID"],
    ["missing idempotency key", request(validBody, { "idempotency-key": "" }), 400,
      "IDEMPOTENCY_KEY_INVALID"],
    ["invalid body", request({ expected_entry_version: 1 }), 400, "PRIVILEGED_EDIT_INVALID"],
    ["authority field", request({ ...validBody, patch: { team_id: "x" } }), 400,
      "CLIENT_AUTHORITY_FIELD_FORBIDDEN"],
  ]) {
    const deps = dependencies();
    const response = await privilegedEditEntry(req, label === "bad entry id" ? "nope" : entryId,
      "true", deps);
    assert.equal(response.status, status, label);
    assert.equal((await response.json()).code, code, label);
    assert.equal(deps.sessionCount(), 0, label);
    assert.equal(deps.calls.length, 0, label);
  }

  for (const [session, status, code] of [
    [{ actor: { ok: false, reason: "UNAUTHENTICATED" } }, 401, "UNAUTHENTICATED"],
    [{ actor: { ok: false, reason: "ACTOR_DISABLED" } }, 403, "ACTOR_NOT_AVAILABLE"],
    [{ actor: { ok: true, actor: null } }, 403, "ACTOR_NOT_AVAILABLE"],
  ]) {
    const deps = dependencies();
    deps.resolveSession = async () => ({ ...session, response_headers: {} });
    const response = await privilegedEditEntry(request(), entryId, "true", deps);
    assert.equal(response.status, status);
    assert.equal((await response.json()).code, code);
    assert.equal(deps.calls.length, 0);
  }
});

test("R3: repository classification and API mapping never forward the raw DB message", async () => {
  const cases = [
    ["42501", "PRIVILEGED_EDIT_DENIED", 403],
    ["40001", "VERSION_CONFLICT", 409],
    ["PT409", "VERSION_CONFLICT", 409],
    ["PT409", "WORKER_CCCD_LOCKED_BY_ACCOUNT", 409],
    ["22023", "PRIVILEGED_EDIT_INVALID", 400],
    ["23514", "PRIVILEGED_EDIT_INVALID", 400],
    ["P0002", "ENTRY_NOT_FOUND", 404],
    ["XX000", "PRIVILEGED_EDIT_UNAVAILABLE", 500],
  ];
  for (const [pgCode, code, status] of cases) {
    const classified = classifyPrivilegedEditError({
      code: pgCode,
      ...(code === "WORKER_CCCD_LOCKED_BY_ACCOUNT" ? { message: "WORKER_CCCD_LOCKED_BY_ACCOUNT" } : {}),
    });
    const deps = dependencies({
      async edit() { return { ok: false, kind: classified.kind, code }; },
    });
    const response = await privilegedEditEntry(request(), entryId, "true", deps);
    assert.equal(response.status, status, pgCode);
    assert.equal((await response.json()).code, code, pgCode);
  }
  const locked = dependencies({
    async edit() { return { ok: false, kind: "denied", code: "PRIVILEGED_EDIT_STATE_LOCKED" }; },
  });
  const lockedResponse = await privilegedEditEntry(request(), entryId, "true", locked);
  assert.equal(lockedResponse.status, 403);
  assert.equal((await lockedResponse.json()).code, "PRIVILEGED_EDIT_STATE_LOCKED");

  for (const [message, expected] of [
    ["worker_active_episode_exists", "WORKER_ACTIVE_EPISODE_EXISTS"],
    ["worker_episode_reopen_forbidden", "WORKER_EPISODE_REOPEN_FORBIDDEN"],
    ["some other unique violation", "PRIVILEGED_EDIT_CONFLICT"],
  ]) {
    const outcome = classifyPrivilegedEditError({ code: "23505", message });
    assert.deepEqual(outcome, { ok: false, kind: "conflict", code: expected });
    assert.equal(JSON.stringify(outcome).includes(message), false, "no raw message");
  }
  const stateLock = classifyPrivilegedEditError({
    code: "42501", message: "privileged edit requires a draft or submitted entry",
  });
  assert.deepEqual(stateLock, { ok: false, kind: "denied", code: "PRIVILEGED_EDIT_STATE_LOCKED" });
  assert.deepEqual(
    classifyPrivilegedEditError({ code: "23P01", message: "worker_closed_episode_overlap" }),
    { ok: false, kind: "conflict", code: "WORKER_CLOSED_EPISODE_OVERLAP" },
  );
  assert.deepEqual(
    classifyPrivilegedEditError({ code: "PT409", message: "WORKER_CLOSED_EPISODE_OVERLAP" }),
    { ok: false, kind: "conflict", code: "WORKER_CLOSED_EPISODE_OVERLAP" },
  );
  assert.deepEqual(
    classifyPrivilegedEditError({ code: "22023", message: "WORKER_EDIT_REASON_REQUIRED" }),
    { ok: false, kind: "invalid", code: "WORKER_EDIT_REASON_REQUIRED" },
  );
});

test("R3: the repository sends only server actor refs and validates the result shape", async () => {
  const calls = [];
  const repository = createPrivilegedEditRepository(async (name, args) => {
    calls.push({ name, args });
    return { data: { entry_id: entryId, version: 4 }, error: null };
  });
  const ok = await repository.edit({
    ...actor, entry_id: entryId, expected_version: 3, patch: { labor_type: "PERMANENT" },
    reason: "R3", idempotency_key: "00000000-0000-4000-8000-000000000900",
  });
  assert.deepEqual(ok, { ok: true, data: { entry_id: entryId, version: 4 } });
  assert.equal(calls[0].name, "direct_entry_privileged_edit");
  assert.deepEqual(calls[0].args, {
    p_auth_subject: actor.auth_subject, p_app_user_id: actor.app_user_id, p_entry_id: entryId,
    p_expected_version: 3, p_patch: { labor_type: "PERMANENT" }, p_reason: "R3",
    p_idempotency_key: "00000000-0000-4000-8000-000000000900",
  });
  await repository.edit({
    ...actor, entry_id: entryId, expected_version: 3, patch: { labor_type: "PERMANENT" },
    reason: null, idempotency_key: "00000000-0000-4000-8000-000000000901",
  });
  assert.equal(calls[1].args.p_reason, null);
  for (const data of [
    { entry_id: entryId },
    { entry_id: entryId, version: 4, extra: 1 },
    { entry_id: "d1000000-0000-4000-8000-000000000001", version: 4 },
    { entry_id: entryId, version: 0 },
    { entry_id: entryId, version: "4" },
    null,
  ]) {
    const broken = createPrivilegedEditRepository(async () => ({ data, error: null }));
    const outcome = await broken.edit({
      ...actor, entry_id: entryId, expected_version: 3, patch: { labor_type: "PERMANENT" },
      reason: "R3", idempotency_key: "00000000-0000-4000-8000-000000000900",
    });
    assert.deepEqual(outcome, { ok: false, kind: "unavailable", code: "PRIVILEGED_EDIT_UNAVAILABLE" },
      JSON.stringify(data));
  }
});

test("R3: a successful edit returns only the identity and the new version", async () => {
  const deps = dependencies();
  const response = await privilegedEditEntry(request(), entryId, "true", deps);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await response.json(), { ok: true, entry_id: entryId, version: 4 });
  assert.deepEqual(deps.calls[0], {
    auth_subject: actor.auth_subject, app_user_id: actor.app_user_id, entry_id: entryId,
    expected_version: 3, patch: { labor_type: "PERMANENT" }, reason: "R3 correction",
    idempotency_key: "00000000-0000-4000-8000-000000000900",
  });
});

test("R1.1: optional direct-edit action reason is normalized to null at the API boundary", async () => {
  for (const body of [
    { expected_entry_version: 3, patch: { labor_type: "PERMANENT" } },
    { ...validBody, reason: null },
    { ...validBody, reason: "   " },
  ]) {
    const deps = dependencies();
    const response = await privilegedEditEntry(request(body), entryId, "true", deps);
    assert.equal(response.status, 200);
    assert.equal(deps.calls[0].reason, null);
  }
});

test("R4: repository authorization denial remains an HTTP 403", async () => {
  const deps = dependencies({
    async edit() {
      return { ok: false, kind: "denied", code: "PRIVILEGED_EDIT_DENIED" };
    },
  });
  const response = await privilegedEditEntry(request(), entryId, "true", deps);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { ok: false, code: "PRIVILEGED_EDIT_DENIED" });
});

test("HF-Duplicate-CCCD: quick ON -> OFF payload requires non-empty leave_reason and preserves OCC/authority boundaries", async () => {
  const deps = dependencies();
  const markOffBody = {
    expected_entry_version: 5,
    patch: {
      employment_status: {
        status: "OFF",
        effective_date: "2026-10-23",
        leave_reason: "Nghỉ việc theo nguyện vọng cá nhân",
      },
    },
    reason: "   ",
  };
  const okResponse = await privilegedEditEntry(request(markOffBody), entryId, "true", deps);
  assert.equal(okResponse.status, 200);
  assert.deepEqual(deps.calls[0], {
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    entry_id: entryId,
    expected_version: 5,
    patch: {
      employment_status: {
        status: "OFF",
        effective_date: "2026-10-23",
        leave_reason: "Nghỉ việc theo nguyện vọng cá nhân",
      },
    },
    reason: null,
    idempotency_key: "00000000-0000-4000-8000-000000000900",
  });

  for (const [label, invalidBody, expectedCode] of [
    [
      "missing leave_reason",
      {
        expected_entry_version: 5,
        patch: { employment_status: { status: "OFF", effective_date: "2026-10-23" } },
      },
      "PRIVILEGED_EDIT_INVALID",
    ],
    [
      "blank leave_reason",
      {
        expected_entry_version: 5,
        patch: { employment_status: { status: "OFF", effective_date: "2026-10-23", leave_reason: " \t " } },
      },
      "PRIVILEGED_EDIT_INVALID",
    ],
    [
      "client authority injection alongside mark-off",
      {
        expected_entry_version: 5,
        patch: {
          employment_status: { status: "OFF", effective_date: "2026-10-23", leave_reason: "Nghỉ việc" },
          app_user_id: actor.app_user_id,
        },
      },
      "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
    ],
  ]) {
    const rejectedDeps = dependencies();
    const res = await privilegedEditEntry(request(invalidBody), entryId, "true", rejectedDeps);
    assert.equal(res.status, 400, label);
    assert.equal((await res.json()).code, expectedCode, label);
    assert.equal(rejectedDeps.sessionCount(), 0, label);
    assert.equal(rejectedDeps.calls.length, 0, label);
  }
});

test("HF-Worker-Profile: privileged edit accepts and validates banking payment patch", async () => {
  const providedPayment = {
    state: "provided",
    account_number: "1234567890",
    bank_id: "VCB",
    account_holder_name: "  NGUYEN VAN A  ",
  };
  assert.deepEqual(
    projectPrivilegedEditRequest({
      expected_entry_version: 2,
      patch: { payment: providedPayment },
    }),
    {
      expected_entry_version: 2,
      patch: {
        payment: {
          state: "provided",
          account_number: "1234567890",
          bank_id: "VCB",
          account_holder_name: "NGUYEN VAN A",
        },
      },
      reason: null,
    },
  );

  for (const state of ["omitted", "unknown", "intentionally_blank"]) {
    assert.deepEqual(
      projectPrivilegedEditRequest({
        expected_entry_version: 2,
        patch: {
          payment: {
            state,
            account_number: null,
            bank_id: null,
            account_holder_name: null,
          },
        },
      })?.patch,
      {
        payment: {
          state,
          account_number: null,
          bank_id: null,
          account_holder_name: null,
        },
      },
    );
  }

  assert.deepEqual(
    projectPrivilegedEditRequest({
      expected_entry_version: 2,
      patch: {
        payment: {
          state: "provided",
          account_number: "  99ZP26286M80196086  ",
          bank_id: "BVB",
          account_holder_name: "TRUONG THI TRA MY",
        },
      },
    }),
    {
      expected_entry_version: 2,
      patch: {
        payment: {
          state: "provided",
          account_number: "99ZP26286M80196086",
          bank_id: "BVB",
          account_holder_name: "TRUONG THI TRA MY",
        },
      },
      reason: null,
    },
  );

  for (const badPayment of [
    null,
    {},
    { state: "provided", account_number: "99ZP 26286", bank_id: "VCB", account_holder_name: "NGUYEN A" },
    { state: "provided", account_number: "99ZP-26286", bank_id: "VCB", account_holder_name: "NGUYEN A" },
    { state: "provided", account_number: "123456", bank_id: "bad bank", account_holder_name: "NGUYEN A" },
    { state: "provided", account_number: "123456", bank_id: "VCB", account_holder_name: "   " },
    { state: "provided", account_number: "123456", bank_id: "VCB", account_holder_name: "NGUYEN\u0000A" },
    { state: "omitted", account_number: "123456", bank_id: null, account_holder_name: null },
    { state: "provided", account_number: "123456", bank_id: "VCB", account_holder_name: "A", extra: 1 },
  ]) {
    assert.equal(
      projectPrivilegedEditRequest({
        expected_entry_version: 2,
        patch: { payment: badPayment },
      }),
      null,
      JSON.stringify(badPayment),
    );
  }

  // HF Edit Values: privileged edit supports partial provided banking fields (e.g. account_number + holder without bank_id, or custom reference bank_name) and gender intentionally_blank
  assert.deepEqual(
    projectPrivilegedEditRequest({
      expected_entry_version: 2,
      patch: {
        payment: {
          state: "provided",
          account_number: "19038889990001",
          bank_id: null,
          bank_name: "  Ngân hàng Nông thôn Xã A  ",
          account_holder_name: "  NGUYEN VAN A  ",
        },
      },
    })?.patch,
    {
      payment: {
        state: "provided",
        account_number: "19038889990001",
        bank_id: null,
        bank_name: "Ngân hàng Nông thôn Xã A",
        account_holder_name: "NGUYEN VAN A",
      },
    },
  );

  assert.deepEqual(
    projectPrivilegedEditRequest({
      expected_entry_version: 2,
      patch: {
        payment: {
          state: "provided",
          account_number: "19038889990001",
          bank_id: null,
          account_holder_name: "NGUYEN VAN A",
        },
      },
    })?.patch,
    {
      payment: {
        state: "provided",
        account_number: "19038889990001",
        bank_id: null,
        account_holder_name: "NGUYEN VAN A",
      },
    },
  );

  // provided with all null fields is rejected
  assert.equal(
    projectPrivilegedEditRequest({
      expected_entry_version: 2,
      patch: {
        payment: {
          state: "provided",
          account_number: null,
          bank_id: null,
          bank_name: null,
          account_holder_name: null,
        },
      },
    }),
    null,
  );
});

test("PR #104 HF: offboarding a PENDING intake entry maps PT409 INTAKE_PENDING_CANNOT_OFFBOARD to 409 conflict", async () => {
  assert.deepEqual(classifyPrivilegedEditError({ code: "PT409", message: "INTAKE_PENDING_CANNOT_OFFBOARD" }), {
    ok: false,
    kind: "conflict",
    code: "INTAKE_PENDING_CANNOT_OFFBOARD",
  });

  const repo = createPrivilegedEditRepository(async () => ({
    data: null,
    error: { code: "PT409", message: "INTAKE_PENDING_CANNOT_OFFBOARD" },
  }));
  const repoResult = await repo.edit({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    entry_id: entryId,
    expected_version: 3,
    patch: {
      employment_status: {
        status: "OFF",
        effective_date: "2026-12-12",
        leave_reason: "Nghỉ việc",
      },
    },
    reason: null,
    idempotency_key: "00000000-0000-4000-8000-000000000901",
  });
  assert.deepEqual(repoResult, {
    ok: false,
    kind: "conflict",
    code: "INTAKE_PENDING_CANNOT_OFFBOARD",
  });

  const deps = dependencies({
    async edit() {
      return repoResult;
    },
  });
  const res = await privilegedEditEntry(
    request({
      expected_entry_version: 3,
      patch: {
        employment_status: {
          status: "OFF",
          effective_date: "2026-12-12",
          leave_reason: "Nghỉ việc",
        },
      },
    }),
    entryId,
    "true",
    deps,
  );
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { ok: false, code: "INTAKE_PENDING_CANNOT_OFFBOARD" });
});

test("0-KPI loan lock: 22023 LOAN_ZERO_KPI_RECRUITER_LOCKED maps to 400 invalid with its public code", async () => {
  const lockedErr = { code: "22023", message: "LOAN_ZERO_KPI_RECRUITER_LOCKED" };
  assert.deepEqual(classifyPrivilegedEditError(lockedErr), {
    ok: false,
    kind: "invalid",
    code: "LOAN_ZERO_KPI_RECRUITER_LOCKED",
  });
  // Other 22023 messages stay generic.
  assert.deepEqual(classifyPrivilegedEditError({ code: "22023", message: "raw db text" }), {
    ok: false,
    kind: "invalid",
    code: "PRIVILEGED_EDIT_INVALID",
  });

  const repo = createPrivilegedEditRepository(async () => ({ data: null, error: lockedErr }));
  const repoResult = await repo.edit({
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    entry_id: entryId,
    expected_version: 3,
    patch: { recruiter_id: "e1000000-0000-4000-8000-000000000009" },
    reason: null,
    idempotency_key: "00000000-0000-4000-8000-000000000902",
  });
  assert.deepEqual(repoResult, { ok: false, kind: "invalid", code: "LOAN_ZERO_KPI_RECRUITER_LOCKED" });

  const deps = dependencies({
    async edit() {
      return repoResult;
    },
  });
  const res = await privilegedEditEntry(
    request({
      expected_entry_version: 3,
      patch: {
        employment_status: {
          status: "OFF",
          effective_date: "2026-12-12",
          leave_reason: "Nghỉ việc",
        },
      },
    }),
    entryId,
    "true",
    deps,
  );
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { ok: false, code: "LOAN_ZERO_KPI_RECRUITER_LOCKED" });
});

test("P0-2 #057: privileged edit accepts leave_reason: null when status !== OFF and strips leave_reason before RPC", async () => {
  for (const nonOffStatus of ["ON", "UNCONFIRMED"]) {
    const projected = projectPrivilegedEditRequest({
      expected_entry_version: 4,
      patch: {
        employment_status: {
          status: nonOffStatus,
          effective_date: "2026-12-10",
          leave_reason: null,
        },
      },
    });
    assert.notEqual(projected, null, nonOffStatus);
    assert.deepEqual(projected.patch, {
      employment_status: {
        status: nonOffStatus,
        effective_date: "2026-12-10",
      },
    });
    assert.equal(Object.hasOwn(projected.patch.employment_status, "leave_reason"), false);

    const deps = dependencies();
    const res = await privilegedEditEntry(
      request({
        expected_entry_version: 4,
        patch: {
          employment_status: {
            status: nonOffStatus,
            effective_date: "2026-12-10",
            leave_reason: null,
          },
        },
      }),
      entryId,
      "true",
      deps,
    );
    assert.equal(res.status, 200, nonOffStatus);
    assert.deepEqual(deps.calls[0].patch.employment_status, {
      status: nonOffStatus,
      effective_date: "2026-12-10",
    });
    assert.equal(Object.hasOwn(deps.calls[0].patch.employment_status, "leave_reason"), false);
  }

  // Non-null/non-undefined leave_reason on ON/UNCONFIRMED and null leave_reason on OFF still reject with 400
  for (const invalidStatus of [
    { status: "ON", effective_date: "2026-12-10", leave_reason: "" },
    { status: "ON", effective_date: "2026-12-10", leave_reason: "   " },
    { status: "UNCONFIRMED", effective_date: "2026-12-10", leave_reason: "Nghỉ" },
    { status: "ON", effective_date: "2026-12-10", leave_reason: 0 },
    { status: "ON", effective_date: "2026-12-10", leave_reason: false },
    { status: "ON", effective_date: "2026-12-10", leave_reason: {} },
    { status: "OFF", effective_date: "2026-12-10", leave_reason: null },
  ]) {
    assert.equal(
      projectPrivilegedEditRequest({
        expected_entry_version: 4,
        patch: { employment_status: invalidStatus },
      }),
      null,
      JSON.stringify(invalidStatus),
    );
    const deps = dependencies();
    const res = await privilegedEditEntry(
      request({
        expected_entry_version: 4,
        patch: { employment_status: invalidStatus },
      }),
      entryId,
      "true",
      deps,
    );
    assert.equal(res.status, 400, JSON.stringify(invalidStatus));
    assert.deepEqual(await res.json(), { ok: false, code: "PRIVILEGED_EDIT_INVALID" });
    assert.equal(deps.calls.length, 0);
  }
});

test("PR #132 Borrowed CCCD: privileged edit supports toggling, editing, clearing borrowed CCCD and maps validation errors", async () => {
  // Enable borrowed CCCD
  const enableProjected = projectPrivilegedEditRequest({
    expected_entry_version: 5,
    patch: {
      is_borrowed_id: true,
      borrowed_holder_full_name: "  Nguyễn Văn A  ",
      borrowed_holder_cccd: "0010 9500 1122",
    },
  });
  assert.deepEqual(enableProjected?.patch, {
    is_borrowed_id: true,
    borrowed_holder_full_name: "Nguyễn Văn A",
    borrowed_holder_cccd: "001095001122",
  });

  // Disable borrowed CCCD passes is_borrowed_id: false (RPC clears holder fields)
  const disableProjected = projectPrivilegedEditRequest({
    expected_entry_version: 5,
    patch: { is_borrowed_id: false },
  });
  assert.deepEqual(disableProjected?.patch, {
    is_borrowed_id: false,
  });

  // Invalid combinations rejected
  assert.equal(
    projectPrivilegedEditRequest({
      expected_entry_version: 5,
      patch: { is_borrowed_id: true, borrowed_holder_full_name: "   ", borrowed_holder_cccd: "001095001122" },
    }),
    null,
  );
  assert.equal(
    projectPrivilegedEditRequest({
      expected_entry_version: 5,
      patch: { is_borrowed_id: true, borrowed_holder_full_name: "Nguyễn Văn A", borrowed_holder_cccd: "000000000000" },
    }),
    null,
  );
  assert.equal(
    projectPrivilegedEditRequest({
      expected_entry_version: 5,
      patch: { is_borrowed_id: false, borrowed_holder_full_name: "Nguyễn Văn A" },
    }),
    null,
  );

  // RPC error codes map cleanly
  assert.deepEqual(classifyPrivilegedEditError({ code: "22023", message: "BORROWED_HOLDER_NAME_REQUIRED" }), {
    ok: false,
    kind: "invalid",
    code: "BORROWED_HOLDER_NAME_REQUIRED",
  });
  assert.deepEqual(classifyPrivilegedEditError({ code: "22023", message: "BORROWED_HOLDER_CCCD_INVALID" }), {
    ok: false,
    kind: "invalid",
    code: "BORROWED_HOLDER_CCCD_INVALID",
  });
});
