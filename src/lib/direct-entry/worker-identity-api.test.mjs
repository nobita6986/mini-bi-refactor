import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import {
  classifyWorkerIdentityRpcError,
  normalizeWorkerCccd12,
  parseAttachProjectRequest,
  parseCreateWorkerProfileRequest,
  parseIntakeUpdateProfileRequest,
  parsePrivilegedEditProfileRequest,
  parseWorkerSearchRequest,
  workerIdentityHttpStatusForError,
} from "./worker-identity-contract.ts";
import {
  WORKER_IDENTITY_RPC_NAMES,
  createWorkerIdentityRepository,
} from "./worker-identity-repository.ts";
import {
  getWorkerProfileDetail,
  patchWorkerProfileIntake,
  postAttachWorkerProject,
  postCreateWorkerProfile,
  postWorkerProfileLookup,
  postWorkerProfilePrivilegedEdit,
  postWorkerProfileSearch,
} from "./worker-identity-api.ts";

// Legacy error-mapping regression imports
import { createFullProfileRepository } from "./full-profile-repository.ts";
import { postFullProfileBatch } from "./full-profile-api.ts";
import { createDirectEntryWriteRepository } from "./write-repository.ts";
import { postDirectEntryBatch } from "./write-api.ts";
import { patchDraftEntry } from "./draft-api.ts";
import { createSubmissionTransitionRepository } from "./submission-transition-repository.ts";
import { transitionSubmission } from "./submission-transition-api.ts";
import {
  classifyPrivilegedEditError,
  createPrivilegedEditRepository,
} from "./privileged-edit-repository.ts";
import { privilegedEditEntry } from "./privileged-edit-api.ts";
import { createChangeRequestRepository } from "./change-request-repository.ts";
import { createChangeRequest, decideChangeRequest } from "./change-request-api.ts";
import { createCccdReviewRepository } from "./cccd-review-repository.ts";
import { postDirectEntryCccdReviewResolution } from "./cccd-review-api.ts";
import {
  classifyWorkerPortalRpcError,
  createWorkerPortalRepository,
} from "../worker-portal/repository.ts";
import { handleAdminCorrectWorkerCccd } from "../worker-portal/api.ts";

const AUTH_SUB = "91000000-0000-4000-8000-000000000001";
const APP_USER_ID = "92000000-0000-4000-8000-000000000001";
const WORKER_ID = "a1000000-0000-4000-8000-000000000001";
const MERGED_WORKER_ID = "a1000000-0000-4000-8000-000000000099";
const ENTRY_ID = "b1000000-0000-4000-8000-000000000001";
const SUBMISSION_ID = "c1000000-0000-4000-8000-000000000001";
const REQUEST_ID = "d1000000-0000-4000-8000-000000000001";
const RECRUITER_ID = "e1000000-0000-4000-8000-000000000001";
const TEAM_ID = "f1000000-0000-4000-8000-000000000001";
const HOLD_ID = "a2000000-0000-4000-8000-000000000001";
const REVISION_ID = "a3000000-0000-4000-8000-000000000001";
const WORKER_ACCOUNT_ID = "a4000000-0000-4000-8000-000000000001";
const LEADING_ZERO_CCCD = "001095000123";
const OTHER_CCCD = "002095000456";

function makeActor(overrides = {}) {
  return {
    auth_subject: AUTH_SUB,
    app_user_id: APP_USER_ID,
    enabled: true,
    capabilities: ["entry_create", "entry_privileged_edit", "change_review"],
    effective_grants: [
      { capability: "entry_create", scope_kind: "OWN", scope_id: null },
      { capability: "entry_privileged_edit", scope_kind: "ALL", scope_id: null },
    ],
    contextual_roles: [],
    self_recruiter_suggestion: null,
    allowed_worker_tabs: ["all"],
    ...overrides,
  };
}

function okSession(actorOverrides = {}) {
  return async () => ({
    actor: { ok: true, actor: makeActor(actorOverrides) },
    response_headers: {},
  });
}

function makeProfileSummary(overrides = {}) {
  return {
    worker_id: WORKER_ID,
    worker_code: "NLD-0000001",
    identity_status: "PENDING_VERIFICATION",
    display_name: "Nguyễn Văn An",
    date_of_birth: "1995-08-15",
    gender: "MALE",
    phone: "0901234567",
    address: "Hà Nội",
    national_id_kind: "CCCD_12",
    national_id: LEADING_ZERO_CCCD,
    national_id_masked: "001******123",
    cccd_ref: "CCCD#deadbeef",
    national_id_issued_at: "2021-05-01",
    national_id_issued_place: "Cục CSQLHC về TTXH",
    version: 1,
    cccd_locked: false,
    created_at: "2026-12-05T10:00:00Z",
    updated_at: "2026-12-05T10:00:00Z",
    allowed_actions: {
      can_intake_edit: true,
      can_privileged_edit: true,
      can_privileged_edit_cccd: true,
      can_attach_project: true,
    },
    episode_count: 1,
    active_episodes: [
      {
        entry_id: ENTRY_ID,
        employee_code: "hrp-2026-000001",
        project_id: "proj_alpha",
        project_name: "Dự Án Alpha",
        first_work_date: "2026-12-01",
        submission_id: SUBMISSION_ID,
        submission_state: "SUBMITTED",
        employment_status: "ON",
        labor_type: "TEMPORARY",
        provider_type: "hrp",
        recruiter_id: RECRUITER_ID,
        team_id: TEAM_ID,
        version: 1,
        created_at: "2026-12-01T08:00:00Z",
      },
    ],
    ...overrides,
  };
}

function makeProfileDetail(overrides = {}) {
  const { active_episodes, ...rest } = makeProfileSummary();
  return {
    ...rest,
    requested_worker_id: WORKER_ID,
    merged_from_worker_id: null,
    episodes: active_episodes,
    revisions: null,
    ...overrides,
  };
}

function makeRequest(urlPath, { method = "POST", body, headers = {} } = {}) {
  const mergedHeaders = {
    origin: "https://app.example",
    host: "app.example",
    ...(body !== undefined ? { "content-type": "application/json" } : {}),
    ...headers,
  };
  return new Request(`https://app.example${urlPath}`, {
    method,
    headers: mergedHeaders,
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
}

function makeDeps(rpcImpl, sessionImpl = okSession()) {
  const calls = [];
  const repository = createWorkerIdentityRepository(async (name, args) => {
    calls.push({ name, args });
    return rpcImpl(name, args);
  });
  return {
    calls,
    resolveSession: sessionImpl,
    repository,
  };
}

test("1. DIRECT_ENTRY_API_ENABLED flag gate returns 404 NOT_FOUND across all 7 handlers without touching session or RPC", async () => {
  let sessionCalled = 0;
  let rpcCalled = 0;
  const deps = {
    resolveSession: async () => {
      sessionCalled += 1;
      return okSession()();
    },
    repository: createWorkerIdentityRepository(async () => {
      rpcCalled += 1;
      return { data: null, error: null };
    }),
  };

  const responses = await Promise.all([
    postWorkerProfileLookup(makeRequest("/api/direct-entry/worker-profiles/lookup", { body: { national_id: LEADING_ZERO_CCCD } }), undefined, deps),
    postWorkerProfileSearch(makeRequest("/api/direct-entry/worker-profiles/search", { body: {} }), "false", deps),
    postCreateWorkerProfile(makeRequest("/api/direct-entry/worker-profiles", { body: { national_id: LEADING_ZERO_CCCD, display_name: "An" }, headers: { "idempotency-key": "k1" } }), undefined, deps),
    getWorkerProfileDetail(makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}`, { method: "GET" }), WORKER_ID, undefined, deps),
    patchWorkerProfileIntake(makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}`, { method: "PATCH", body: { expected_version: 1, patch: { phone: "090" } }, headers: { "idempotency-key": "k2" } }), WORKER_ID, undefined, deps),
    postWorkerProfilePrivilegedEdit(makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}/privileged-edit`, { body: { expected_version: 1, patch: { national_id: OTHER_CCCD }, reason: "fix" }, headers: { "idempotency-key": "k3" } }), WORKER_ID, undefined, deps),
    postAttachWorkerProject(makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}/projects`, { body: { project_id: "proj_a", first_work_date: "2026-12-01", recruiter_id: RECRUITER_ID, labor_type: "TEMPORARY" }, headers: { "idempotency-key": "k4" } }), WORKER_ID, undefined, deps),
  ]);

  for (const res of responses) {
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await res.json(), { ok: false, code: "NOT_FOUND" });
  }
  assert.equal(sessionCalled, 0);
  assert.equal(rpcCalled, 0);
});

test("2. Distinct auth/CSRF/service failures: 401 UNAUTHENTICATED, 403 ACTOR_NOT_AVAILABLE/CSRF_REJECTED, 503 WORKER_IDENTITY_SERVICE_UNAVAILABLE", async () => {
  // CSRF rejected -> 403
  const csrfDeps = makeDeps(async () => ({ data: null, error: null }));
  const csrfRes = await postWorkerProfileLookup(
    makeRequest("/api/direct-entry/worker-profiles/lookup", {
      body: { national_id: LEADING_ZERO_CCCD },
      headers: { origin: "https://evil.example" },
    }),
    "true",
    csrfDeps,
  );
  assert.equal(csrfRes.status, 403);
  assert.deepEqual(await csrfRes.json(), { ok: false, code: "CSRF_REJECTED" });
  assert.equal(csrfDeps.calls.length, 0);

  // Unauthenticated -> 401
  const unauthDeps = makeDeps(
    async () => ({ data: null, error: null }),
    async () => ({ actor: { ok: false, reason: "UNAUTHENTICATED" }, response_headers: {} }),
  );
  const unauthRes = await getWorkerProfileDetail(
    makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}`, { method: "GET" }),
    WORKER_ID,
    "true",
    unauthDeps,
  );
  assert.equal(unauthRes.status, 401);
  assert.deepEqual(await unauthRes.json(), { ok: false, code: "UNAUTHENTICATED" });

  // Disabled actor -> 403 ACTOR_NOT_AVAILABLE
  const disabledDeps = makeDeps(
    async () => ({ data: null, error: null }),
    async () => ({ actor: { ok: false, reason: "ACTOR_DISABLED" }, response_headers: {} }),
  );
  const disabledRes = await getWorkerProfileDetail(
    makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}`, { method: "GET" }),
    WORKER_ID,
    "true",
    disabledDeps,
  );
  assert.equal(disabledRes.status, 403);
  assert.deepEqual(await disabledRes.json(), { ok: false, code: "ACTOR_NOT_AVAILABLE" });

  // Session throws -> 503 WORKER_IDENTITY_SERVICE_UNAVAILABLE (distinct from 401/403)
  const originalError = console.error;
  console.error = () => {};
  try {
    const sessErrDeps = makeDeps(
      async () => ({ data: null, error: null }),
      async () => {
        throw new Error(`supabase timeout for cccd=${LEADING_ZERO_CCCD}`);
      },
    );
    const sessErrRes = await postWorkerProfileLookup(
      makeRequest("/api/direct-entry/worker-profiles/lookup", {
        body: { national_id: LEADING_ZERO_CCCD },
      }),
      "true",
      sessErrDeps,
    );
    assert.equal(sessErrRes.status, 503);
    assert.deepEqual(await sessErrRes.json(), {
      ok: false,
      code: "WORKER_IDENTITY_SERVICE_UNAVAILABLE",
    });

    // DB XX000 -> 503 WORKER_IDENTITY_SERVICE_UNAVAILABLE
    const dbErrDeps = makeDeps(async () => ({
      data: null,
      error: { code: "XX000", message: `relation boom ${LEADING_ZERO_CCCD}` },
    }));
    const dbErrRes = await postWorkerProfileLookup(
      makeRequest("/api/direct-entry/worker-profiles/lookup", {
        body: { national_id: LEADING_ZERO_CCCD },
      }),
      "true",
      dbErrDeps,
    );
    assert.equal(dbErrRes.status, 503);
    const dbErrBody = await dbErrRes.json();
    assert.deepEqual(dbErrBody, { ok: false, code: "WORKER_IDENTITY_SERVICE_UNAVAILABLE" });
    assert.equal(JSON.stringify(dbErrBody).includes(LEADING_ZERO_CCCD), false);

    // Malformed RPC projection -> 503 WORKER_IDENTITY_SERVICE_UNAVAILABLE
    const malformedDeps = makeDeps(async () => ({
      data: { unexpected: true },
      error: null,
    }));
    const malformedRes = await getWorkerProfileDetail(
      makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}`, { method: "GET" }),
      WORKER_ID,
      "true",
      malformedDeps,
    );
    assert.equal(malformedRes.status, 503);
    assert.deepEqual(await malformedRes.json(), {
      ok: false,
      code: "WORKER_IDENTITY_SERVICE_UNAVAILABLE",
    });
  } finally {
    console.error = originalError;
  }
});

test("3. Leading-zero CCCD preservation, validation guards (400), authority rejection, and bounded pagination", async () => {
  assert.equal(normalizeWorkerCccd12("001095000123"), "001095000123");
  assert.equal(normalizeWorkerCccd12("001-095.000 123"), "001095000123");
  assert.equal(normalizeWorkerCccd12(1095000123), null);
  assert.equal(normalizeWorkerCccd12("000000000000"), null);
  assert.equal(normalizeWorkerCccd12("123456789"), null);
  assert.equal(normalizeWorkerCccd12("abc123456789"), null);

  assert.deepEqual(parseCreateWorkerProfileRequest({
    national_id: "001095000123",
    display_name: "  Nguyễn   Văn  An ",
    date_of_birth: "1995-08-15",
    gender: "MALE",
  }), {
    ok: true,
    value: {
      national_id: "001095000123",
      display_name: "Nguyễn Văn An",
      date_of_birth: "1995-08-15",
      gender: "MALE",
      phone: null,
      address: null,
      national_id_issued_at: null,
      national_id_issued_place: null,
    },
  });

  // Forbidden authority & server-owned profile fields
  assert.deepEqual(
    parseCreateWorkerProfileRequest({
      national_id: LEADING_ZERO_CCCD,
      display_name: "An",
      app_user_id: APP_USER_ID,
    }),
    { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" },
  );
  assert.deepEqual(
    parseCreateWorkerProfileRequest({
      national_id: LEADING_ZERO_CCCD,
      display_name: "An",
      worker_code: "NLD-9999999",
    }),
    { ok: false, code: "WORKER_PROFILE_FIELD_FORBIDDEN" },
  );

  // Bounded search pagination
  assert.deepEqual(parseWorkerSearchRequest({ page_size: 51 }), {
    ok: false,
    code: "WORKER_SEARCH_PAGE_INVALID",
  });
  assert.deepEqual(parseWorkerSearchRequest({ offset: 5001 }), {
    ok: false,
    code: "WORKER_SEARCH_PAGE_INVALID",
  });
  assert.deepEqual(parseWorkerSearchRequest({ national_id: "12345" }), {
    ok: false,
    code: "WORKER_NATIONAL_ID_INVALID",
  });
  assert.deepEqual(parseWorkerSearchRequest({}), {
    ok: true,
    value: { query: null, national_id: null, code: null, page_size: 20, offset: 0 },
  });
  assert.deepEqual(parseWorkerSearchRequest({ only_unattached: true }), {
    ok: true,
    value: { query: null, national_id: null, code: null, page_size: 20, offset: 0, only_unattached: true },
  });
  assert.deepEqual(parseWorkerSearchRequest({ only_unattached: "true" }), {
    ok: false,
    code: "WORKER_SEARCH_QUERY_INVALID",
  });

  // HTTP-level validation: Content-Type, invalid JSON, payload too large, missing Idempotency-Key
  const deps = makeDeps(async () => ({ data: null, error: null }));
  const badCt = await postWorkerProfileLookup(
    makeRequest("/api/direct-entry/worker-profiles/lookup", {
      body: JSON.stringify({ national_id: LEADING_ZERO_CCCD }),
      headers: { "content-type": "text/plain" },
    }),
    "true",
    deps,
  );
  assert.equal(badCt.status, 400);
  assert.deepEqual(await badCt.json(), { ok: false, code: "CONTENT_TYPE_INVALID" });

  const badJson = await postWorkerProfileLookup(
    makeRequest("/api/direct-entry/worker-profiles/lookup", { body: "{broken" }),
    "true",
    deps,
  );
  assert.equal(badJson.status, 400);
  assert.deepEqual(await badJson.json(), { ok: false, code: "INVALID_JSON" });

  const tooLarge = await postWorkerProfileLookup(
    makeRequest("/api/direct-entry/worker-profiles/lookup", {
      body: JSON.stringify({ national_id: "x".repeat(70 * 1024) }),
    }),
    "true",
    deps,
  );
  assert.equal(tooLarge.status, 400);
  assert.deepEqual(await tooLarge.json(), { ok: false, code: "PAYLOAD_TOO_LARGE" });

  const missingIdem = await postCreateWorkerProfile(
    makeRequest("/api/direct-entry/worker-profiles", {
      body: { national_id: LEADING_ZERO_CCCD, display_name: "Nguyễn Văn An" },
    }),
    "true",
    deps,
  );
  assert.equal(missingIdem.status, 400);
  assert.deepEqual(await missingIdem.json(), { ok: false, code: "IDEMPOTENCY_KEY_INVALID" });

  const badUuid = await getWorkerProfileDetail(
    makeRequest("/api/direct-entry/worker-profiles/not-a-uuid", { method: "GET" }),
    "not-a-uuid",
    "true",
    deps,
  );
  assert.equal(badUuid.status, 400);
  assert.deepEqual(await badUuid.json(), { ok: false, code: "WORKER_PROFILE_ID_REQUIRED" });
  assert.equal(deps.calls.length, 0);
});

test("4. Lookup tri-state, role-based CCCD visibility, and zero raw PII in structured logs", async () => {
  // EXISTING_PROFILE (intake actor sees full leading-zero CCCD)
  const existingDeps = makeDeps(async () => ({
    data: {
      status: "EXISTING_PROFILE",
      cccd_ref: "CCCD#deadbeef",
      national_id: LEADING_ZERO_CCCD,
      national_id_masked: "001******123",
      profile: makeProfileSummary(),
      reconciliation: null,
    },
    error: null,
  }));
  const existingRes = await postWorkerProfileLookup(
    makeRequest("/api/direct-entry/worker-profiles/lookup", {
      body: { national_id: "001 095 000 123" },
    }),
    "true",
    existingDeps,
  );
  assert.equal(existingRes.status, 200);
  const existingBody = await existingRes.json();
  assert.equal(existingBody.ok, true);
  assert.equal(existingBody.status, "EXISTING_PROFILE");
  assert.equal(existingBody.national_id, LEADING_ZERO_CCCD);
  assert.equal(existingBody.profile.national_id, LEADING_ZERO_CCCD);
  assert.equal(existingDeps.calls[0].args.p_national_id, LEADING_ZERO_CCCD);

  // Non-intake view-only actor gets national_id: null + masked + cccd_ref
  const maskedDeps = makeDeps(async () => ({
    data: {
      status: "EXISTING_PROFILE",
      cccd_ref: "CCCD#deadbeef",
      national_id: null,
      national_id_masked: "001******123",
      profile: makeProfileSummary({ national_id: null }),
      reconciliation: null,
    },
    error: null,
  }));
  const maskedRes = await postWorkerProfileLookup(
    makeRequest("/api/direct-entry/worker-profiles/lookup", {
      body: { national_id: LEADING_ZERO_CCCD },
    }),
    "true",
    maskedDeps,
  );
  assert.equal(maskedRes.status, 200);
  const maskedBody = await maskedRes.json();
  assert.equal(maskedBody.national_id, null);
  assert.equal(maskedBody.national_id_masked, "001******123");
  assert.equal(maskedBody.profile.national_id, null);

  // Out-of-scope view-only role -> 403 WORKER_PROFILE_ACCESS_DENIED (zero raw CCCD/PII in response or logs)
  const deniedLogged = [];
  const origWarnDenied = console.warn;
  const origErrDenied = console.error;
  console.warn = (...args) => deniedLogged.push(JSON.stringify(args));
  console.error = (...args) => deniedLogged.push(JSON.stringify(args));
  try {
    const outOfScopeDeps = makeDeps(
      async () => ({
        data: null,
        error: { code: "42501", message: "WORKER_PROFILE_ACCESS_DENIED" },
      }),
      okSession({
        capabilities: [],
        effective_grants: [{ capability: "entry_team", scope_kind: "TEAM", scope_id: TEAM_ID }],
      }),
    );
    const outOfScopeRes = await postWorkerProfileLookup(
      makeRequest("/api/direct-entry/worker-profiles/lookup", {
        body: { national_id: LEADING_ZERO_CCCD },
      }),
      "true",
      outOfScopeDeps,
    );
    assert.equal(outOfScopeRes.status, 403);
    assert.equal(outOfScopeRes.headers.get("cache-control"), "private, no-store");
    const outOfScopeBody = await outOfScopeRes.json();
    assert.deepEqual(outOfScopeBody, { ok: false, code: "WORKER_PROFILE_ACCESS_DENIED" });
    assert.equal(JSON.stringify(outOfScopeBody).includes(LEADING_ZERO_CCCD), false);
    assert.equal(JSON.stringify(outOfScopeBody).includes(WORKER_ID), false);
    assert.equal(deniedLogged.length, 1);
    assert.match(deniedLogged[0], /CCCD#[a-f0-9]{8}/);
    assert.match(deniedLogged[0], /error_fingerprint/);
    assert.equal(deniedLogged[0].includes(LEADING_ZERO_CCCD), false);
    assert.equal(deniedLogged[0].includes(WORKER_ID), false);
  } finally {
    console.warn = origWarnDenied;
    console.error = origErrDenied;
  }

  // NOT_FOUND
  const notFoundDeps = makeDeps(async () => ({
    data: {
      status: "NOT_FOUND",
      cccd_ref: "CCCD#deadbeef",
      national_id: LEADING_ZERO_CCCD,
      national_id_masked: "001******123",
      profile: null,
      reconciliation: null,
    },
    error: null,
  }));
  const notFoundRes = await postWorkerProfileLookup(
    makeRequest("/api/direct-entry/worker-profiles/lookup", {
      body: { national_id: LEADING_ZERO_CCCD },
    }),
    "true",
    notFoundDeps,
  );
  assert.equal(notFoundRes.status, 200);
  assert.equal((await notFoundRes.json()).status, "NOT_FOUND");

  // NEEDS_RECONCILIATION (HOLD_OPEN & UNMAPPED_LEGACY_ENTRIES)
  const holdOpenDeps = makeDeps(async () => ({
    data: {
      status: "NEEDS_RECONCILIATION",
      cccd_ref: "CCCD#deadbeef",
      national_id: LEADING_ZERO_CCCD,
      national_id_masked: "001******123",
      profile: null,
      reconciliation: {
        reason: "HOLD_OPEN",
        hold_id: HOLD_ID,
        hold_reason: "LEGACY_IDENTITY_CONFLICT",
        unmapped_entry_count: 1,
      },
    },
    error: null,
  }));
  const holdOpenRes = await postWorkerProfileLookup(
    makeRequest("/api/direct-entry/worker-profiles/lookup", {
      body: { national_id: LEADING_ZERO_CCCD },
    }),
    "true",
    holdOpenDeps,
  );
  assert.equal(holdOpenRes.status, 200);
  const holdOpenBody = await holdOpenRes.json();
  assert.equal(holdOpenBody.status, "NEEDS_RECONCILIATION");
  assert.equal(holdOpenBody.reconciliation.reason, "HOLD_OPEN");
  assert.equal(holdOpenBody.reconciliation.hold_id, HOLD_ID);

  const reconDeps = makeDeps(async () => ({
    data: {
      status: "NEEDS_RECONCILIATION",
      cccd_ref: "CCCD#deadbeef",
      national_id: LEADING_ZERO_CCCD,
      national_id_masked: "001******123",
      profile: null,
      reconciliation: {
        reason: "UNMAPPED_LEGACY_ENTRIES",
        hold_id: null,
        hold_reason: null,
        unmapped_entry_count: 2,
      },
    },
    error: null,
  }));
  const reconRes = await postWorkerProfileLookup(
    makeRequest("/api/direct-entry/worker-profiles/lookup", {
      body: { national_id: LEADING_ZERO_CCCD },
    }),
    "true",
    reconDeps,
  );
  assert.equal(reconRes.status, 200);
  const reconBody = await reconRes.json();
  assert.equal(reconBody.status, "NEEDS_RECONCILIATION");
  assert.equal(reconBody.reconciliation.reason, "UNMAPPED_LEGACY_ENTRIES");
  assert.equal(reconBody.reconciliation.unmapped_entry_count, 2);

  // PII-safe logging check: raw CCCD, name, phone, DOB, raw DB message NEVER appear in logs
  const logged = [];
  const origWarn = console.warn;
  const origErr = console.error;
  console.warn = (...args) => logged.push(JSON.stringify(args));
  console.error = (...args) => logged.push(JSON.stringify(args));
  try {
    const piiDeps = makeDeps(async () => ({
      data: null,
      error: {
        code: "PT409",
        message: "WORKER_IDENTITY_REVIEW_REQUIRED",
      },
    }));
    const res = await postCreateWorkerProfile(
      makeRequest("/api/direct-entry/worker-profiles", {
        body: {
          national_id: LEADING_ZERO_CCCD,
          display_name: "Trần Thị Bảo Mật",
          phone: "0988777666",
          date_of_birth: "1992-03-14",
        },
        headers: { "idempotency-key": "idem-pii-check" },
      }),
      "true",
      piiDeps,
    );
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { ok: false, code: "WORKER_IDENTITY_REVIEW_REQUIRED" });
    assert.equal(logged.length, 1);
    const serialized = logged[0];
    assert.match(serialized, /CCCD#[a-f0-9]{8}/);
    assert.match(serialized, /error_fingerprint/);
    for (const secret of [LEADING_ZERO_CCCD, "Trần Thị Bảo Mật", "0988777666", "1992-03-14"]) {
      assert.equal(serialized.includes(secret), false, `log leaked ${secret}`);
    }
  } finally {
    console.warn = origWarn;
    console.error = origErr;
  }
});

test("5. Search profiles (POST /search) & Get profile detail (GET /[workerId]?include_revisions=true)", async () => {
  const searchDeps = makeDeps(async () => ({
    data: {
      items: [
        {
          worker_id: WORKER_ID,
          worker_code: "NLD-0000001",
          identity_status: "VERIFIED",
          display_name: "Nguyễn Văn An",
          date_of_birth: "1995-08-15",
          gender: "MALE",
          phone: "0901234567",
          address: "Hà Nội",
          national_id_kind: "CCCD_12",
          national_id_masked: "001******123",
          national_id: LEADING_ZERO_CCCD,
          cccd_ref: "CCCD#deadbeef",
          version: 2,
          cccd_locked: false,
          episode_count: 2,
          active_episode_count: 1,
          off_episode_count: 1,
          matched_via: "CODE",
          matched_entry_id: ENTRY_ID,
          created_at: "2026-12-05T10:00:00Z",
          updated_at: "2026-12-05T10:00:00Z",
        },
      ],
      total: 1,
      page_size: 10,
      offset: 0,
    },
    error: null,
  }));
  const searchRes = await postWorkerProfileSearch(
    makeRequest("/api/direct-entry/worker-profiles/search", {
      body: { code: "hrp-2026-000001", page_size: 10, offset: 0 },
    }),
    "true",
    searchDeps,
  );
  assert.equal(searchRes.status, 200);
  const searchBody = await searchRes.json();
  assert.equal(searchBody.ok, true);
  assert.equal(searchBody.items.length, 1);
  assert.equal(searchBody.items[0].matched_via, "CODE");
  assert.equal(searchBody.items[0].active_episode_count, 1);
  assert.equal(searchBody.items[0].off_episode_count, 1);
  assert.equal(searchDeps.calls[0].name, "worker_identity_search_profiles_v2");
  assert.equal(searchDeps.calls[0].args.p_only_unattached, false);

  // Search with only_unattached=true and empty query/code/national_id
  const unattachedDeps = makeDeps(async () => ({
    data: {
      items: [
        {
          worker_id: WORKER_ID,
          worker_code: "NLD-0000002",
          identity_status: "PENDING_VERIFICATION",
          display_name: "Nguyễn Văn Chưa Vào Dự Án",
          date_of_birth: null,
          gender: null,
          phone: null,
          address: null,
          national_id_kind: "CCCD_12",
          national_id_masked: "001******123",
          national_id: LEADING_ZERO_CCCD,
          cccd_ref: "CCCD#deadbeef",
          version: 1,
          cccd_locked: false,
          episode_count: 0,
          active_episode_count: 0,
          off_episode_count: 0,
          matched_via: "LIST",
          matched_entry_id: null,
          created_at: "2026-12-05T10:00:00Z",
          updated_at: "2026-12-05T10:00:00Z",
        },
      ],
      total: 1,
      page_size: 25,
      offset: 25,
    },
    error: null,
  }));
  const unattachedRes = await postWorkerProfileSearch(
    makeRequest("/api/direct-entry/worker-profiles/search", {
      body: { only_unattached: true, page_size: 25, offset: 25 },
    }),
    "true",
    unattachedDeps,
  );
  assert.equal(unattachedRes.status, 200);
  const unattachedBody = await unattachedRes.json();
  assert.equal(unattachedBody.items[0].active_episode_count, 0);
  assert.equal(unattachedBody.items[0].off_episode_count, 0);
  assert.equal(unattachedDeps.calls[0].args.p_only_unattached, true);
  assert.equal(unattachedDeps.calls[0].args.p_query, null);
  assert.equal(unattachedDeps.calls[0].args.p_offset, 25);

  // Malformed active_episode_count fails closed (503)
  const origErr = console.error;
  console.error = () => {};
  try {
    const badCountRes = await postWorkerProfileSearch(
      makeRequest("/api/direct-entry/worker-profiles/search", {
        body: { only_unattached: true },
      }),
      "true",
      makeDeps(async () => ({
        data: {
          items: [
            {
              worker_id: WORKER_ID,
              worker_code: "NLD-0000002",
              identity_status: "VERIFIED",
              display_name: "Bad Count",
              date_of_birth: null,
              gender: null,
              phone: null,
              address: null,
              national_id_kind: "CCCD_12",
              national_id_masked: "001******123",
              national_id: LEADING_ZERO_CCCD,
              cccd_ref: "CCCD#deadbeef",
              version: 1,
              cccd_locked: false,
              episode_count: 1,
              active_episode_count: -1,
              off_episode_count: 0,
              matched_via: "LIST",
              matched_entry_id: null,
              created_at: "2026-12-05T10:00:00Z",
              updated_at: "2026-12-05T10:00:00Z",
            },
          ],
          total: 1,
          page_size: 20,
          offset: 0,
        },
        error: null,
      })),
    );
    assert.equal(badCountRes.status, 503);

    const badAccountStateRes = await postWorkerProfileSearch(
      makeRequest("/api/direct-entry/worker-profiles/search", { body: {} }),
      "true",
      makeDeps(async () => ({
        data: {
          items: [
            {
              worker_id: WORKER_ID,
              worker_code: "NLD-0000002",
              identity_status: "VERIFIED",
              display_name: "Bad Account State",
              date_of_birth: null,
              gender: null,
              phone: null,
              address: null,
              national_id_kind: "CCCD_12",
              national_id_masked: "001******123",
              national_id: LEADING_ZERO_CCCD,
              cccd_ref: "CCCD#deadbeef",
              version: 1,
              cccd_locked: false,
              worker_account_id: null,
              worker_account_linked: false,
              can_reset_worker_password: false,
              worker_account_state: "BOGUS_STATE",
              episode_count: 0,
              matched_via: "LIST",
              matched_entry_id: null,
              created_at: "2026-12-05T10:00:00Z",
              updated_at: "2026-12-05T10:00:00Z",
            },
          ],
          total: 1,
          page_size: 20,
          offset: 0,
        },
        error: null,
      })),
    );
    assert.equal(badAccountStateRes.status, 503);
  } finally {
    console.error = origErr;
  }

  // R3 additive account fields on search_profiles_v2
  const searchAccountRes = await postWorkerProfileSearch(
    makeRequest("/api/direct-entry/worker-profiles/search", { body: {} }),
    "true",
    makeDeps(async () => ({
      data: {
        items: [
          {
            worker_id: WORKER_ID,
            worker_code: "NLD-0000002",
            identity_status: "LEGACY_UNVERIFIED",
            display_name: "Legacy Worker",
            date_of_birth: null,
            gender: null,
            phone: null,
            address: null,
            national_id_kind: "CCCD_12",
            national_id_masked: "001******123",
            national_id: LEADING_ZERO_CCCD,
            cccd_ref: "CCCD#deadbeef",
            version: 1,
            cccd_locked: false,
            worker_account_id: "55555555-5555-4555-8555-555555555555",
            worker_account_linked: true,
            can_reset_worker_password: true,
            worker_account_state: "NEEDS_VERIFICATION",
            episode_count: 0,
            matched_via: "LIST",
            matched_entry_id: null,
            created_at: "2026-12-05T10:00:00Z",
            updated_at: "2026-12-05T10:00:00Z",
          },
        ],
        total: 1,
        page_size: 20,
        offset: 0,
      },
      error: null,
    })),
  );
  assert.equal(searchAccountRes.status, 200);
  const searchAccountBody = await searchAccountRes.json();
  assert.equal(searchAccountBody.items[0].worker_account_id, "55555555-5555-4555-8555-555555555555");
  assert.equal(searchAccountBody.items[0].worker_account_linked, true);
  assert.equal(searchAccountBody.items[0].can_reset_worker_password, true);
  assert.equal(searchAccountBody.items[0].worker_account_state, "NEEDS_VERIFICATION");

  // Get detail with include_revisions=true & merged_from_worker_id
  const detailDeps = makeDeps(async () => ({
    data: makeProfileDetail({
      requested_worker_id: MERGED_WORKER_ID,
      merged_from_worker_id: MERGED_WORKER_ID,
      revisions: [
        {
          revision_id: REVISION_ID,
          version: 1,
          source_flow: "INTAKE_CREATE",
          actor_user_id: APP_USER_ID,
          actor_display_name: "Operator A",
          changed_fields: ["display_name"],
          before_snapshot: null,
          after_snapshot: { display_name: "Nguyễn Văn An" },
          reason_id: null,
          reason_note: null,
          created_at: "2026-12-05T10:00:00Z",
        },
      ],
    }),
    error: null,
  }));
  const detailRes = await getWorkerProfileDetail(
    makeRequest(`/api/direct-entry/worker-profiles/${MERGED_WORKER_ID}?include_revisions=true`, {
      method: "GET",
    }),
    MERGED_WORKER_ID,
    "true",
    detailDeps,
  );
  assert.equal(detailRes.status, 200);
  const detailBody = await detailRes.json();
  assert.equal(detailBody.ok, true);
  assert.equal(detailBody.profile.worker_id, WORKER_ID);
  assert.equal(detailBody.profile.merged_from_worker_id, MERGED_WORKER_ID);
  assert.equal(detailBody.profile.revisions.length, 1);
  assert.equal(detailDeps.calls[0].args.p_include_revisions, true);

  // Not found -> 404 WORKER_PROFILE_NOT_FOUND
  const missingDeps = makeDeps(async () => ({
    data: null,
    error: { code: "P0002", message: "WORKER_PROFILE_NOT_FOUND" },
  }));
  const missingRes = await getWorkerProfileDetail(
    makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}`, { method: "GET" }),
    WORKER_ID,
    "true",
    missingDeps,
  );
  assert.equal(missingRes.status, 404);
  assert.deepEqual(await missingRes.json(), { ok: false, code: "WORKER_PROFILE_NOT_FOUND" });
});

test("6. Create profile: 201 CREATED vs 200 EXISTING_PROFILE vs 200 replay vs 409 conflict/reconciliation", async () => {
  const createReq = (key) =>
    makeRequest("/api/direct-entry/worker-profiles", {
      body: { national_id: LEADING_ZERO_CCCD, display_name: "Nguyễn Văn An" },
      headers: { "idempotency-key": key },
    });

  // 201 CREATED
  const createdRes = await postCreateWorkerProfile(
    createReq("create-key-1"),
    "true",
    makeDeps(async () => ({
      data: { outcome: "CREATED", created: true, replayed: false, profile: makeProfileSummary() },
      error: null,
    })),
  );
  assert.equal(createdRes.status, 201);
  assert.equal((await createdRes.json()).outcome, "CREATED");

  // 200 EXISTING_PROFILE (concurrent creation race)
  const existingRes = await postCreateWorkerProfile(
    createReq("create-key-2"),
    "true",
    makeDeps(async () => ({
      data: { outcome: "EXISTING_PROFILE", created: false, replayed: false, profile: makeProfileSummary() },
      error: null,
    })),
  );
  assert.equal(existingRes.status, 200);
  assert.equal((await existingRes.json()).outcome, "EXISTING_PROFILE");

  // 200 idempotent replay
  const replayedRes = await postCreateWorkerProfile(
    createReq("create-key-1"),
    "true",
    makeDeps(async () => ({
      data: { outcome: "CREATED", created: true, replayed: true, profile: makeProfileSummary() },
      error: null,
    })),
  );
  assert.equal(replayedRes.status, 200);
  assert.equal((await replayedRes.json()).replayed, true);

  // 409 IDEMPOTENCY_CONFLICT & 409 WORKER_IDENTITY_REVIEW_REQUIRED
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    const idemConflictRes = await postCreateWorkerProfile(
      createReq("create-key-1"),
      "true",
      makeDeps(async () => ({
        data: null,
        error: { code: "22023", message: "idempotency key reused with different input" },
      })),
    );
    assert.equal(idemConflictRes.status, 409);
    assert.deepEqual(await idemConflictRes.json(), { ok: false, code: "IDEMPOTENCY_CONFLICT" });

    const holdRes = await postCreateWorkerProfile(
      createReq("create-key-3"),
      "true",
      makeDeps(async () => ({
        data: null,
        error: { code: "PT409", message: "WORKER_IDENTITY_REVIEW_REQUIRED" },
      })),
    );
    assert.equal(holdRes.status, 409);
    assert.deepEqual(await holdRes.json(), { ok: false, code: "WORKER_IDENTITY_REVIEW_REQUIRED" });
  } finally {
    console.warn = origWarn;
  }
});

test("7. Intake PATCH: personal info 200 vs CCCD edit 403 WORKER_CCCD_IMMUTABLE_IN_INTAKE vs OCC 409 VERSION_CONFLICT", async () => {
  const okRes = await patchWorkerProfileIntake(
    makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}`, {
      method: "PATCH",
      body: { expected_version: 1, patch: { phone: "0911222333", address: "TP.HCM" } },
      headers: { "idempotency-key": "patch-key-1" },
    }),
    WORKER_ID,
    "true",
    makeDeps(async () => ({
      data: {
        worker_id: WORKER_ID,
        version: 2,
        changed_fields: ["phone", "address"],
        replayed: false,
        profile: makeProfileSummary({ version: 2, phone: "0911222333", address: "TP.HCM" }),
      },
      error: null,
    })),
  );
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.version, 2);
  assert.deepEqual(okBody.changed_fields, ["phone", "address"]);

  const origWarn = console.warn;
  console.warn = () => {};
  try {
    // Changing saved CCCD -> 403 WORKER_CCCD_IMMUTABLE_IN_INTAKE
    const cccdDeps = makeDeps(async () => ({
      data: null,
      error: { code: "42501", message: "WORKER_CCCD_IMMUTABLE_IN_INTAKE" },
    }));
    const cccdRes = await patchWorkerProfileIntake(
      makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}`, {
        method: "PATCH",
        body: { expected_version: 2, patch: { national_id: OTHER_CCCD } },
        headers: { "idempotency-key": "patch-key-2" },
      }),
      WORKER_ID,
      "true",
      cccdDeps,
    );
    assert.equal(cccdRes.status, 403);
    assert.deepEqual(await cccdRes.json(), { ok: false, code: "WORKER_CCCD_IMMUTABLE_IN_INTAKE" });
    assert.equal(cccdDeps.calls[0].args.p_patch.national_id, OTHER_CCCD);

    // OCC conflict -> 409 VERSION_CONFLICT
    const occRes = await patchWorkerProfileIntake(
      makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}`, {
        method: "PATCH",
        body: { expected_version: 1, patch: { display_name: "Stale Update" } },
        headers: { "idempotency-key": "patch-key-3" },
      }),
      WORKER_ID,
      "true",
      makeDeps(async () => ({
        data: null,
        error: { code: "40001", message: "VERSION_CONFLICT" },
      })),
    );
    assert.equal(occRes.status, 409);
    assert.deepEqual(await occRes.json(), { ok: false, code: "VERSION_CONFLICT" });
  } finally {
    console.warn = origWarn;
  }
});

test("8. Privileged edit: 200 vs account lock / duplicate CCCD / review required / multi-episode denial", async () => {
  const privReq = (key, overrides = {}) =>
    makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}/privileged-edit`, {
      body: {
        expected_version: 2,
        patch: { national_id: OTHER_CCCD },
        reason: "Đối chiếu CCCD bản gốc",
        ...overrides,
      },
      headers: { "idempotency-key": key },
    });

  // Missing reason -> 400 WORKER_EDIT_REASON_REQUIRED
  const noReason = await postWorkerProfilePrivilegedEdit(
    privReq("priv-0", { reason: "   " }),
    WORKER_ID,
    "true",
    makeDeps(async () => ({ data: null, error: null })),
  );
  assert.equal(noReason.status, 400);
  assert.deepEqual(await noReason.json(), { ok: false, code: "WORKER_EDIT_REASON_REQUIRED" });

  // Success -> 200
  const okRes = await postWorkerProfilePrivilegedEdit(
    privReq("priv-1"),
    WORKER_ID,
    "true",
    makeDeps(async () => ({
      data: {
        worker_id: WORKER_ID,
        version: 3,
        changed_fields: ["national_id_normalized"],
        synced_entry_count: 2,
        replayed: false,
        profile: makeProfileSummary({ version: 3, national_id: OTHER_CCCD }),
      },
      error: null,
    })),
  );
  assert.equal(okRes.status, 200);
  assert.equal((await okRes.json()).synced_entry_count, 2);

  const origWarn = console.warn;
  console.warn = () => {};
  try {
    for (const [sqlError, expectedStatus, expectedCode] of [
      [{ code: "PT409", message: "WORKER_CCCD_LOCKED_BY_ACCOUNT" }, 409, "WORKER_CCCD_LOCKED_BY_ACCOUNT"],
      [{ code: "23505", message: "WORKER_IDENTITY_DUPLICATE_CCCD" }, 409, "WORKER_IDENTITY_DUPLICATE_CCCD"],
      [{ code: "PT409", message: "WORKER_IDENTITY_REVIEW_REQUIRED" }, 409, "WORKER_IDENTITY_REVIEW_REQUIRED"],
      [{ code: "42501", message: "WORKER_PRIVILEGED_EDIT_DENIED" }, 403, "WORKER_PRIVILEGED_EDIT_DENIED"],
      [{ code: "42501", message: "WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED" }, 403, "WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED"],
    ]) {
      const res = await postWorkerProfilePrivilegedEdit(
        privReq(`priv-${expectedCode}`),
        WORKER_ID,
        "true",
        makeDeps(async () => ({ data: null, error: sqlError })),
      );
      assert.equal(res.status, expectedStatus, expectedCode);
      assert.deepEqual(await res.json(), { ok: false, code: expectedCode });
    }
  } finally {
    console.warn = origWarn;
  }
});

test("9. Attach project: 201 CREATED vs 200 EXISTING_EPISODE (incl. visible:false) vs separate replay vs conflict & authority checks", async () => {
  const validPayload = {
    project_id: "proj_beta",
    first_work_date: "2026-12-05",
    recruiter_id: RECRUITER_ID,
    team_id: TEAM_ID,
    provider_type: "ctv",
    collaborator_id: "ctv_01",
    labor_type: "OUTSOURCED",
    submission_state: "SUBMITTED",
  };
  assert.equal(parseAttachProjectRequest(validPayload).ok, true);
  // CTV without collaborator_id rejected
  assert.deepEqual(
    parseAttachProjectRequest({ ...validPayload, collaborator_id: null }),
    { ok: false, code: "COLLABORATOR_REQUIRED" },
  );
  // Authority field still rejected (even nested inside payment)
  assert.deepEqual(
    parseAttachProjectRequest({ ...validPayload, app_user_id: APP_USER_ID }),
    { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" },
  );
  assert.deepEqual(
    parseAttachProjectRequest({ ...validPayload, payment: { state: "omitted", team_id: TEAM_ID } }),
    { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" },
  );

  const attachReq = (key) =>
    makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}/projects`, {
      body: validPayload,
      headers: { "idempotency-key": key },
    });

  // 201 CREATED
  const createdRes = await postAttachWorkerProject(
    attachReq("attach-key-1"),
    WORKER_ID,
    "true",
    makeDeps(async () => ({
      data: {
        outcome: "CREATED",
        created: true,
        replayed: false,
        worker_id: WORKER_ID,
        worker_code: "NLD-0000001",
        entry_id: ENTRY_ID,
        employee_code: "hrp-2026-000009",
        submission_id: SUBMISSION_ID,
        submission_state: "SUBMITTED",
        project_id: "proj_beta",
        first_work_date: "2026-12-05",
        visible: true,
      },
      error: null,
    })),
  );
  assert.equal(createdRes.status, 201);
  assert.equal((await createdRes.json()).employee_code, "hrp-2026-000009");

  // 201 CREATED with Phase 3 additive transfer confirmation fields
  const transferSourceEntryId = "b1000000-0000-4000-8000-000000000099";
  const pendingTransferRes = await postAttachWorkerProject(
    attachReq("attach-key-transfer-1"),
    WORKER_ID,
    "true",
    makeDeps(async () => ({
      data: {
        outcome: "CREATED",
        created: true,
        replayed: false,
        worker_id: WORKER_ID,
        worker_code: "NLD-0000001",
        entry_id: ENTRY_ID,
        employee_code: "hrp-2026-000010",
        submission_id: SUBMISSION_ID,
        submission_state: "SUBMITTED",
        project_id: "proj_beta",
        first_work_date: "2026-12-05",
        visible: true,
        intake_confirmation_status: "PENDING",
        intake_confirmed_at: null,
        transfer_source_entry_id: transferSourceEntryId,
        conflicting_episode: {
          entry_id: transferSourceEntryId,
          project_id: "proj_alpha",
          project_name: "Dự án Alpha",
        },
        reconciliation_hold_id: null,
      },
      error: null,
    })),
  );
  assert.equal(pendingTransferRes.status, 201);
  const pendingTransferBody = await pendingTransferRes.json();
  assert.equal(pendingTransferBody.intake_confirmation_status, "PENDING");
  assert.equal(pendingTransferBody.intake_confirmed_at, null);
  assert.equal(pendingTransferBody.transfer_source_entry_id, transferSourceEntryId);
  assert.deepEqual(pendingTransferBody.conflicting_episode, {
    entry_id: transferSourceEntryId,
    project_id: "proj_alpha",
    project_name: "Dự án Alpha",
  });
  assert.equal(pendingTransferBody.reconciliation_hold_id, null);

  // Ambiguous multi-source hold with reconciliation_hold_id
  const holdTransferRes = await postAttachWorkerProject(
    attachReq("attach-key-transfer-hold"),
    WORKER_ID,
    "true",
    makeDeps(async () => ({
      data: {
        outcome: "CREATED",
        created: true,
        replayed: false,
        worker_id: WORKER_ID,
        worker_code: "NLD-0000001",
        entry_id: ENTRY_ID,
        employee_code: "hrp-2026-000011",
        submission_id: SUBMISSION_ID,
        submission_state: "SUBMITTED",
        project_id: "proj_gamma",
        first_work_date: "2026-12-05",
        visible: true,
        intake_confirmation_status: "PENDING",
        intake_confirmed_at: null,
        transfer_source_entry_id: null,
        conflicting_episode: null,
        reconciliation_hold_id: HOLD_ID,
      },
      error: null,
    })),
  );
  assert.equal(holdTransferRes.status, 201);
  assert.equal((await holdTransferRes.json()).reconciliation_hold_id, HOLD_ID);

  // 200 EXISTING_EPISODE (hidden draft owned by another user: visible: false, null ids & Phase 3 null fields)
  const existingHiddenRes = await postAttachWorkerProject(
    attachReq("attach-key-2"),
    WORKER_ID,
    "true",
    makeDeps(async () => ({
      data: {
        outcome: "EXISTING_EPISODE",
        created: false,
        replayed: false,
        worker_id: WORKER_ID,
        worker_code: "NLD-0000001",
        entry_id: null,
        employee_code: null,
        submission_id: null,
        submission_state: "DRAFT",
        project_id: "proj_beta",
        first_work_date: "2026-12-05",
        visible: false,
        intake_confirmation_status: null,
        intake_confirmed_at: null,
        transfer_source_entry_id: null,
        conflicting_episode: null,
        reconciliation_hold_id: null,
      },
      error: null,
    })),
  );
  assert.equal(existingHiddenRes.status, 200);
  const existingHiddenBody = await existingHiddenRes.json();
  assert.equal(existingHiddenBody.outcome, "EXISTING_EPISODE");
  assert.equal(existingHiddenBody.visible, false);
  assert.equal(existingHiddenBody.entry_id, null);
  assert.equal(existingHiddenBody.intake_confirmation_status, null);
  assert.equal(existingHiddenBody.intake_confirmed_at, null);
  assert.equal(existingHiddenBody.transfer_source_entry_id, null);
  assert.equal(existingHiddenBody.conflicting_episode, null);
  assert.equal(existingHiddenBody.reconciliation_hold_id, null);

  // 200 idempotent replay (same attach key)
  const replayRes = await postAttachWorkerProject(
    attachReq("attach-key-1"),
    WORKER_ID,
    "true",
    makeDeps(async () => ({
      data: {
        outcome: "CREATED",
        created: true,
        replayed: true,
        worker_id: WORKER_ID,
        worker_code: "NLD-0000001",
        entry_id: ENTRY_ID,
        employee_code: "hrp-2026-000009",
        submission_id: SUBMISSION_ID,
        submission_state: "SUBMITTED",
        project_id: "proj_beta",
        first_work_date: "2026-12-05",
        visible: true,
      },
      error: null,
    })),
  );
  assert.equal(replayRes.status, 200);
  assert.equal((await replayRes.json()).replayed, true);

  // 409 IDEMPOTENCY_CONFLICT & 403 PROJECT_SCOPE_DENIED
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    const conflictRes = await postAttachWorkerProject(
      attachReq("attach-key-1"),
      WORKER_ID,
      "true",
      makeDeps(async () => ({
        data: null,
        error: { code: "22023", message: "idempotency key reused with different input" },
      })),
    );
    assert.equal(conflictRes.status, 409);
    assert.deepEqual(await conflictRes.json(), { ok: false, code: "IDEMPOTENCY_CONFLICT" });

    const scopeRes = await postAttachWorkerProject(
      attachReq("attach-key-3"),
      WORKER_ID,
      "true",
      makeDeps(async () => ({
        data: null,
        error: { code: "42501", message: "PROJECT_SCOPE_DENIED" },
      })),
    );
    assert.equal(scopeRes.status, 403);
    assert.deepEqual(await scopeRes.json(), { ok: false, code: "PROJECT_SCOPE_DENIED" });
  } finally {
    console.warn = origWarn;
  }
});

test("10. SQL error classifier maps every Phase 2 SQLSTATE/message token without leaking raw errors", () => {
  const matrix = [
    [{ code: "42501", message: "WORKER_IDENTITY_ACCESS_DENIED" }, 403, "WORKER_IDENTITY_ACCESS_DENIED"],
    [{ code: "42501", message: "WORKER_IDENTITY_INTAKE_DENIED" }, 403, "WORKER_IDENTITY_INTAKE_DENIED"],
    [{ code: "42501", message: "WORKER_PROFILE_ACCESS_DENIED" }, 403, "WORKER_PROFILE_ACCESS_DENIED"],
    [{ code: "42501", message: "WORKER_CCCD_IMMUTABLE_IN_INTAKE" }, 403, "WORKER_CCCD_IMMUTABLE_IN_INTAKE"],
    [{ code: "42501", message: "WORKER_PRIVILEGED_EDIT_DENIED" }, 403, "WORKER_PRIVILEGED_EDIT_DENIED"],
    [{ code: "42501", message: "WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED" }, 403, "WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED"],
    [{ code: "42501", message: "PROJECT_SCOPE_DENIED" }, 403, "PROJECT_SCOPE_DENIED"],
    [{ code: "42501", message: "CAPABILITY_DENIED" }, 403, "CAPABILITY_DENIED"],
    [{ code: "42501", message: "actor mapping denied" }, 403, "FORBIDDEN"],
    [{ code: "P0002", message: "WORKER_PROFILE_NOT_FOUND" }, 404, "WORKER_PROFILE_NOT_FOUND"],
    [{ code: "40001", message: "VERSION_CONFLICT" }, 409, "VERSION_CONFLICT"],
    [{ code: "PT409", message: "WORKER_IDENTITY_REVIEW_REQUIRED" }, 409, "WORKER_IDENTITY_REVIEW_REQUIRED"],
    [{ code: "PT409", message: "WORKER_CCCD_LOCKED_BY_ACCOUNT" }, 409, "WORKER_CCCD_LOCKED_BY_ACCOUNT"],
    [{ code: "PT409", message: "WORKER_DUPLICATE_EPISODE" }, 409, "WORKER_DUPLICATE_EPISODE"],
    [{ code: "PT409", message: "WORKER_CLOSED_EPISODE_OVERLAP" }, 409, "WORKER_CLOSED_EPISODE_OVERLAP"],
    [{ code: "23P01", message: "worker_closed_episode_overlap" }, 409, "WORKER_CLOSED_EPISODE_OVERLAP"],
    [{ code: "23505", message: "WORKER_IDENTITY_DUPLICATE_CCCD" }, 409, "WORKER_IDENTITY_DUPLICATE_CCCD"],
    [{ code: "22023", message: "idempotency key reused with different input" }, 409, "IDEMPOTENCY_CONFLICT"],
    [{ code: "22023", message: "WORKER_NATIONAL_ID_INVALID" }, 400, "WORKER_NATIONAL_ID_INVALID"],
    [{ code: "22023", message: "LABOR_TYPE_INVALID" }, 400, "LABOR_TYPE_INVALID"],
    [{ code: "22023", message: "EMPLOYEE_CODE_SEQUENCE_EXHAUSTED" }, 400, "EMPLOYEE_CODE_SEQUENCE_EXHAUSTED"],
    [{ code: "22023", message: "WORKER_PROFILE_SNAPSHOT_INVALID" }, 400, "WORKER_PROFILE_SNAPSHOT_INVALID"],
    [{ code: "22023", message: "unrecognized internal detail" }, 400, "WORKER_PROFILE_PAYLOAD_INVALID"],
    [{ code: "XX000", message: "internal pg panic" }, 503, "WORKER_IDENTITY_SERVICE_UNAVAILABLE"],
  ];

  for (const [sqlError, expectedStatus, expectedCode] of matrix) {
    const classified = classifyWorkerIdentityRpcError(sqlError);
    assert.deepEqual(classified, { status: expectedStatus, code: expectedCode }, JSON.stringify(sqlError));
    assert.equal(workerIdentityHttpStatusForError(classified.code), expectedStatus);
  }
});

test("11. Legacy write-path error allowlist regression: Phase 2.2 identity errors are never swallowed", async () => {
  // (a) full-profile-repository + full-profile-api: 409 exact codes & NO v1.2->v1.1 fallback on identity errors
  const fpCalls = [];
  const fpRepo = createFullProfileRepository(async (name, args) => {
    fpCalls.push({ name, version: args.p_contract_version });
    return { data: null, error: { code: "PT409", message: "WORKER_IDENTITY_REVIEW_REQUIRED" } };
  });
  const fpPayload = {
    contract_version: "worker-profile/1.2",
    rows: [
      {
        project_id: "proj_alpha",
        first_work_date: "2026-12-01",
        provider_type: "hrp",
        recruiter_id: RECRUITER_ID,
        labor_type: "TEMPORARY",
        display_name: "Nguyễn Văn An",
        worker: {
          gender: { state: "omitted" },
          date_of_birth: { state: "omitted" },
          national_id: { state: "provided", value: LEADING_ZERO_CCCD },
          national_id_issued_at: { state: "omitted" },
          national_id_issued_place: { state: "omitted" },
          address: { state: "omitted" },
          phone: { state: "omitted" },
        },
        general_note: { state: "omitted" },
        payment: { state: "omitted" },
        employment: { initial_status: "ON" },
      },
    ],
  };
  const fpRes = await postFullProfileBatch(
    makeRequest("/api/direct-entry/batches/full-profile", {
      body: fpPayload,
      headers: { "idempotency-key": "11111111-1111-4111-8111-111111111111" },
    }),
    "true",
    { resolveSession: okSession(), repository: fpRepo },
  );
  assert.equal(fpRes.status, 409);
  assert.deepEqual(await fpRes.json(), { ok: false, code: "WORKER_IDENTITY_REVIEW_REQUIRED" });
  assert.equal(fpCalls.length, 1, "must NOT fallback v1.2 -> v1.1 on WORKER_IDENTITY_REVIEW_REQUIRED");

  for (const [sqlError, expectedCode] of [
    [{ code: "23505", message: "WORKER_IDENTITY_DUPLICATE_CCCD" }, "WORKER_IDENTITY_DUPLICATE_CCCD"],
    [{ code: "PT409", message: "WORKER_CCCD_LOCKED_BY_ACCOUNT" }, "WORKER_CCCD_LOCKED_BY_ACCOUNT"],
    [{ code: "PT409", message: "WORKER_DUPLICATE_EPISODE" }, "WORKER_DUPLICATE_EPISODE"],
  ]) {
    const calls = [];
    const repo = createFullProfileRepository(async (name, args) => {
      calls.push({ name, version: args.p_contract_version });
      return { data: null, error: sqlError };
    });
    const res = await postFullProfileBatch(
      makeRequest("/api/direct-entry/batches/full-profile", {
        body: fpPayload,
        headers: { "idempotency-key": "11111111-1111-4111-8111-111111111112" },
      }),
      "true",
      { resolveSession: okSession(), repository: repo },
    );
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { ok: false, code: expectedCode });
    assert.equal(calls.length, 1, `must NOT fallback v1.2 -> v1.1 on ${expectedCode}`);
  }

  // (b) write-repository + write-api: PT409 identity & duplicate-episode codes -> 409 (not 500 or IDEMPOTENCY_CONFLICT!)
  for (const expectedCode of ["WORKER_IDENTITY_REVIEW_REQUIRED", "WORKER_DUPLICATE_EPISODE"]) {
    const writeRepo = createDirectEntryWriteRepository(async (name) => {
      if (name === "direct_entry_input_catalog") {
        return {
          data: {
            effective_date: "2026-12-01",
            projects: [{ project_id: "proj_alpha", display_name: "Alpha" }],
            recruiters: [
              {
                recruiter_id: RECRUITER_ID,
                display_name: "Recruiter",
                personnel_code: "hrp.td",
                provider_type: "hrp",
                vendor_id: null,
                team_id: TEAM_ID,
                team_display_name: "Team 1",
                label: "Recruiter · hrp.td · Team 1",
              },
            ],
            banks: [],
          },
          error: null,
        };
      }
      return { data: null, error: { code: "PT409", message: expectedCode } };
    });
    const batchRes = await postDirectEntryBatch(
      makeRequest("/api/direct-entry/batches", {
        body: {
          rows: [
            {
              project_id: "proj_alpha",
              first_work_date: "2026-12-01",
              employee_code: "hrp-2026-000001",
              recruiter_id: RECRUITER_ID,
              labor_type: "TEMPORARY",
              worker: {
                display_name: "Nguyễn Văn An",
                date_of_birth: { state: "omitted" },
                national_id: { state: "provided", value: LEADING_ZERO_CCCD },
                address: { state: "omitted" },
                phone: { state: "omitted" },
              },
            },
          ],
        },
        headers: { "idempotency-key": `batch-idem-${expectedCode}` },
      }),
      "true",
      { resolveSession: okSession(), repository: writeRepo },
    );
    assert.equal(batchRes.status, 409, expectedCode);
    assert.deepEqual(await batchRes.json(), { ok: false, code: expectedCode });
  }

  // (c) write-repository + draft-api: 42501 WORKER_CCCD_IMMUTABLE_IN_INTAKE -> 403, PT409 codes -> 409
  for (const [sqlError, expectedStatus, expectedCode] of [
    [{ code: "42501", message: "WORKER_CCCD_IMMUTABLE_IN_INTAKE" }, 403, "WORKER_CCCD_IMMUTABLE_IN_INTAKE"],
    [{ code: "PT409", message: "WORKER_CCCD_LOCKED_BY_ACCOUNT" }, 409, "WORKER_CCCD_LOCKED_BY_ACCOUNT"],
    [{ code: "PT409", message: "WORKER_IDENTITY_REVIEW_REQUIRED" }, 409, "WORKER_IDENTITY_REVIEW_REQUIRED"],
    [{ code: "PT409", message: "WORKER_DUPLICATE_EPISODE" }, 409, "WORKER_DUPLICATE_EPISODE"],
  ]) {
    const draftRepo = createDirectEntryWriteRepository(async () => ({ data: null, error: sqlError }));
    const draftRes = await patchDraftEntry(
      makeRequest(`/api/direct-entry/entries/${ENTRY_ID}`, {
        method: "PATCH",
        body: {
          expected_version: 1,
          patch: { worker_details: { national_id: { state: "provided", value: OTHER_CCCD } } },
        },
        headers: { "idempotency-key": `draft-idem-${expectedCode}` },
      }),
      ENTRY_ID,
      "true",
      { resolveSession: okSession(), repository: draftRepo },
    );
    assert.equal(draftRes.status, expectedStatus, expectedCode);
    assert.deepEqual(await draftRes.json(), { ok: false, code: expectedCode });
  }

  // (d) submission-transition-repository + submission-transition-api: PT409 codes (standard + duplicate_cccd_confirmed) -> 409
  for (const [expectedCode, extraBody] of [
    ["WORKER_IDENTITY_REVIEW_REQUIRED", {}],
    ["WORKER_DUPLICATE_EPISODE", {}],
    [
      "WORKER_DUPLICATE_EPISODE",
      { duplicate_cccd_fingerprint: "a".repeat(64), duplicate_cccd_count: 1 },
    ],
  ]) {
    const subRepo = createSubmissionTransitionRepository(async () => ({
      data: null,
      error: { code: "PT409", message: expectedCode },
    }));
    const subRes = await transitionSubmission(
      makeRequest(`/api/direct-entry/submissions/${SUBMISSION_ID}/transition`, {
        body: {
          expected_version: 1,
          target_state: "SUBMITTED",
          idempotency_key: `sub-idem-${expectedCode}`,
          ...extraBody,
        },
      }),
      SUBMISSION_ID,
      "true",
      { resolveSession: okSession(), repository: subRepo },
    );
    assert.equal(subRes.status, 409, expectedCode);
    assert.deepEqual(await subRes.json(), { ok: false, code: expectedCode });
  }

  // (e) privileged-edit-repository + privileged-edit-api
  assert.deepEqual(
    classifyPrivilegedEditError({ code: "PT409", message: "WORKER_IDENTITY_REVIEW_REQUIRED" }),
    { ok: false, kind: "conflict", code: "WORKER_IDENTITY_REVIEW_REQUIRED" },
  );
  assert.deepEqual(
    classifyPrivilegedEditError({ code: "PT409", message: "WORKER_DUPLICATE_EPISODE" }),
    { ok: false, kind: "conflict", code: "WORKER_DUPLICATE_EPISODE" },
  );
  assert.deepEqual(
    classifyPrivilegedEditError({ code: "23505", message: "WORKER_IDENTITY_DUPLICATE_CCCD" }),
    { ok: false, kind: "conflict", code: "WORKER_IDENTITY_DUPLICATE_CCCD" },
  );
  assert.deepEqual(
    classifyPrivilegedEditError({ code: "42501", message: "WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED" }),
    { ok: false, kind: "denied", code: "WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED" },
  );
  for (const [sqlError, expectedStatus, expectedCode] of [
    [{ code: "42501", message: "WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED" }, 403, "WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED"],
    [{ code: "PT409", message: "WORKER_DUPLICATE_EPISODE" }, 409, "WORKER_DUPLICATE_EPISODE"],
  ]) {
    const privEntryRes = await privilegedEditEntry(
      makeRequest(`/api/direct-entry/entries/${ENTRY_ID}/privileged-edit`, {
        body: {
          expected_entry_version: 1,
          patch: { worker_details: { national_id: { state: "provided", value: OTHER_CCCD } } },
          reason: "fix cccd",
        },
        headers: { "idempotency-key": `priv-entry-${expectedCode}` },
      }),
      ENTRY_ID,
      "true",
      {
        resolveSession: okSession(),
        repository: createPrivilegedEditRepository(async () => ({
          data: null,
          error: sqlError,
        })),
      },
    );
    assert.equal(privEntryRes.status, expectedStatus, expectedCode);
    assert.deepEqual(await privEntryRes.json(), {
      ok: false,
      code: expectedCode,
    });
  }

  // (f) change-request-repository + change-request-api
  for (const [sqlError, expectedCode] of [
    [{ code: "PT409", message: "WORKER_IDENTITY_REVIEW_REQUIRED" }, "WORKER_IDENTITY_REVIEW_REQUIRED"],
    [{ code: "23505", message: "WORKER_IDENTITY_DUPLICATE_CCCD" }, "WORKER_IDENTITY_DUPLICATE_CCCD"],
    [{ code: "PT409", message: "WORKER_CCCD_LOCKED_BY_ACCOUNT" }, "WORKER_CCCD_LOCKED_BY_ACCOUNT"],
    [{ code: "PT409", message: "WORKER_DUPLICATE_EPISODE" }, "WORKER_DUPLICATE_EPISODE"],
  ]) {
    const crRepo = createChangeRequestRepository(async () => ({ data: null, error: sqlError }));
    const createCrRes = await createChangeRequest(
      makeRequest("/api/direct-entry/change-requests", {
        body: {
          items: [
            {
              entry_id: ENTRY_ID,
              target_kind: "ENTRY_FIELD",
              expected_version: 1,
              proposal: { labor_type: "PERMANENT" },
            },
          ],
          reason: "update",
          idempotency_key: `cr-create-${expectedCode}`,
        },
      }),
      "true",
      { resolveSession: okSession(), repository: crRepo },
    );
    assert.equal(createCrRes.status, 409);
    assert.deepEqual(await createCrRes.json(), { ok: false, code: expectedCode });

    const approveCrRes = await decideChangeRequest(
      makeRequest(`/api/direct-entry/change-requests/${REQUEST_ID}/decision`, {
        body: {
          decision: "approve",
          expected_version: 1,
          reason: "ok",
          idempotency_key: `cr-approve-${expectedCode}`,
        },
      }),
      REQUEST_ID,
      "true",
      { resolveSession: okSession(), repository: crRepo },
    );
    assert.equal(approveCrRes.status, 409);
    assert.deepEqual(await approveCrRes.json(), { ok: false, code: expectedCode });
  }

  // (g) cccd-review-repository + cccd-review-api: 409 exact codes + 42501 -> 403 (NOT 404!)
  for (const [sqlError, expectedStatus, expectedCode] of [
    [{ code: "PT409", message: "WORKER_IDENTITY_REVIEW_REQUIRED" }, 409, "WORKER_IDENTITY_REVIEW_REQUIRED"],
    [{ code: "23505", message: "WORKER_IDENTITY_DUPLICATE_CCCD" }, 409, "WORKER_IDENTITY_DUPLICATE_CCCD"],
    [{ code: "PT409", message: "WORKER_CCCD_LOCKED_BY_ACCOUNT" }, 409, "WORKER_CCCD_LOCKED_BY_ACCOUNT"],
    [{ code: "PT409", message: "WORKER_DUPLICATE_EPISODE" }, 409, "WORKER_DUPLICATE_EPISODE"],
    [{ code: "22023", message: "idempotency key reused with different input" }, 409, "IDEMPOTENCY_CONFLICT"],
    [{ code: "42501", message: "CCCD_REVIEW_DENIED" }, 403, "CCCD_REVIEW_DENIED"],
    [{ code: "42501", message: "WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED" }, 403, "WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED"],
  ]) {
    const revRepo = createCccdReviewRepository(async () => ({ data: null, error: sqlError }));
    const revRes = await postDirectEntryCccdReviewResolution(
      makeRequest(`/api/direct-entry/entries/${ENTRY_ID}/cccd-review`, {
        body: {
          expected_entry_version: 1,
          action: "UPDATE_ENTERED_CCCD",
          national_id: OTHER_CCCD,
          apply_blank_fields: false,
          reason: "fix",
        },
        headers: { "idempotency-key": `rev-${expectedCode}` },
      }),
      ENTRY_ID,
      "true",
      { resolveSession: okSession(), reviewRepository: revRepo },
    );
    assert.equal(revRes.status, expectedStatus, expectedCode);
    assert.deepEqual(await revRes.json(), { ok: false, code: expectedCode });
  }
  const manualRevRes = await postDirectEntryCccdReviewResolution(
    makeRequest(`/api/direct-entry/entries/${ENTRY_ID}/cccd-review`, {
      body: {
        expected_entry_version: 1,
        action: "MANUAL_UPDATE_DETAILS",
        national_id: OTHER_CCCD,
        display_name: "Nguyễn Văn An",
        reason: "manual fix",
      },
      headers: { "idempotency-key": "rev-manual-dup-episode" },
    }),
    ENTRY_ID,
    "true",
    {
      resolveSession: okSession(),
      reviewRepository: createCccdReviewRepository(async () => ({
        data: null,
        error: { code: "PT409", message: "WORKER_DUPLICATE_EPISODE" },
      })),
    },
  );
  assert.equal(manualRevRes.status, 409);
  assert.deepEqual(await manualRevRes.json(), { ok: false, code: "WORKER_DUPLICATE_EPISODE" });

  // (h) worker-portal/repository + worker-portal/api: PT409 WORKER_IDENTITY_REVIEW_REQUIRED -> 409
  assert.deepEqual(
    classifyWorkerPortalRpcError({ code: "PT409", message: "WORKER_IDENTITY_REVIEW_REQUIRED" }),
    { code: "WORKER_IDENTITY_REVIEW_REQUIRED" },
  );
  const wpRepo = createWorkerPortalRepository(async () => ({
    data: null,
    error: { code: "PT409", message: "WORKER_IDENTITY_REVIEW_REQUIRED" },
  }));
  const wpRes = await handleAdminCorrectWorkerCccd(
    makeRequest(`/api/admin/worker-accounts/${WORKER_ACCOUNT_ID}/correct-cccd`, {
      body: {
        new_cccd: OTHER_CCCD,
        reason: "Admin correction",
        idempotency_key: "wp-cccd-1",
      },
    }),
    WORKER_ACCOUNT_ID,
    "true",
    { resolveSession: okSession(), repository: wpRepo },
  );
  assert.equal(wpRes.status, 409);
  assert.deepEqual(await wpRes.json(), { ok: false, code: "WORKER_IDENTITY_REVIEW_REQUIRED" });
});

test("12. Source hygiene: repository uses only the 7 worker_identity_* RPCs and all 6 routes enforce nodejs/force-dynamic", async () => {
  assert.equal(WORKER_IDENTITY_RPC_NAMES.length, 7);
  const repoSource = await readFile(
    new URL("./worker-identity-repository.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(repoSource, /\.from\s*\(/);
  assert.doesNotMatch(repoSource, /select\s+.+from|insert\s+into|update\s+\w+|delete\s+from/i);
  for (const rpc of WORKER_IDENTITY_RPC_NAMES) {
    assert.ok(repoSource.includes(rpc), `missing RPC ${rpc}`);
  }

  const routeFiles = [
    "src/app/api/direct-entry/worker-profiles/lookup/route.ts",
    "src/app/api/direct-entry/worker-profiles/search/route.ts",
    "src/app/api/direct-entry/worker-profiles/route.ts",
    "src/app/api/direct-entry/worker-profiles/[workerId]/route.ts",
    "src/app/api/direct-entry/worker-profiles/[workerId]/privileged-edit/route.ts",
    "src/app/api/direct-entry/worker-profiles/[workerId]/projects/route.ts",
  ];
  for (const relPath of routeFiles) {
    const src = await readFile(path.resolve(relPath), "utf8");
    assert.match(src, /export const runtime = "nodejs";/, relPath);
    assert.match(src, /export const dynamic = "force-dynamic";/, relPath);
    assert.match(src, /DIRECT_ENTRY_API_ENABLED !== "true"/, relPath);
  }
});

test("13. Temporary Loan contract: parseAttachProjectRequest validates assignment_kind, HRP-only, ON status, and loan_home_entry_id", () => {
  const baseAttach = {
    project_id: "proj_b",
    first_work_date: "2026-12-11",
    recruiter_id: RECRUITER_ID,
    labor_type: "TEMPORARY",
    provider_type: "hrp",
    employment_status: "ON",
    submission_state: "SUBMITTED",
  };
  const okLoan = parseAttachProjectRequest({
    ...baseAttach,
    assignment_kind: "TEMPORARY_LOAN",
    loan_home_entry_id: ENTRY_ID,
  });
  assert.equal(okLoan.ok, true);
  assert.equal(okLoan.value.assignment_kind, "TEMPORARY_LOAN");
  assert.equal(okLoan.value.loan_home_entry_id, ENTRY_ID);

  // Vendor rejected
  assert.deepEqual(
    parseAttachProjectRequest({
      ...baseAttach,
      provider_type: "vendor",
      assignment_kind: "TEMPORARY_LOAN",
      loan_home_entry_id: ENTRY_ID,
    }),
    { ok: false, code: "LOAN_INTERNAL_HRP_ONLY" },
  );
  // CTV rejected
  assert.deepEqual(
    parseAttachProjectRequest({
      ...baseAttach,
      provider_type: "ctv",
      collaborator_id: "CTV_01",
      assignment_kind: "TEMPORARY_LOAN",
      loan_home_entry_id: ENTRY_ID,
    }),
    { ok: false, code: "LOAN_INTERNAL_HRP_ONLY" },
  );
  // UNCONFIRMED rejected
  assert.deepEqual(
    parseAttachProjectRequest({
      ...baseAttach,
      employment_status: "UNCONFIRMED",
      assignment_kind: "TEMPORARY_LOAN",
      loan_home_entry_id: ENTRY_ID,
    }),
    { ok: false, code: "LOAN_REQUIRES_ACTIVE_STATUS" },
  );
  // Bad assignment_kind rejected
  assert.deepEqual(
    parseAttachProjectRequest({ ...baseAttach, assignment_kind: "SECONDMENT" }),
    { ok: false, code: "ASSIGNMENT_KIND_INVALID" },
  );
  // Bad loan_home_entry_id rejected
  assert.deepEqual(
    parseAttachProjectRequest({
      ...baseAttach,
      assignment_kind: "TEMPORARY_LOAN",
      loan_home_entry_id: "not-uuid",
    }),
    { ok: false, code: "LOAN_HOME_ENTRY_INVALID" },
  );
});

test("14. PR #104 HF: global search PHONE/in_my_scope/phone_masked, loan_counts_for_recruitment_kpi contract, and INTAKE_PENDING_CANNOT_OFFBOARD mapping", async () => {
  // Search API projects PHONE matched_via + in_my_scope + phone_masked
  const searchDeps = {
    resolveSession: async () => ({
      actor: { ok: true, actor: { auth_subject: "91000000-0000-4000-8000-000000000001", app_user_id: "92000000-0000-4000-8000-000000000001" } },
      response_headers: {},
    }),
    repository: createWorkerIdentityRepository(async () => ({
      data: {
        items: [
          {
            worker_id: "11000000-0000-4000-8000-000000000001",
            worker_code: "NLD-0000101",
            display_name: "Nguyễn Thị Lan",
            date_of_birth: "1996-03-15",
            gender: "FEMALE",
            phone: "09****3456",
            phone_masked: true,
            in_my_scope: false,
            national_id_kind: "CCCD_12",
            national_id: null,
            national_id_masked: "001******789",
            cccd_ref: "CCCD#12345678",
            version: 1,
            cccd_locked: false,
            address: null,
            identity_status: "VERIFIED",
            episode_count: 1,
            active_episode_count: 1,
            off_episode_count: 0,
            matched_via: "PHONE",
            matched_entry_id: null,
            created_at: "2026-12-01T00:00:00.000000Z",
            updated_at: "2026-12-01T00:00:00.000000Z",
          },
        ],
        total: 1,
        page_size: 20,
        offset: 0,
      },
      error: null,
    })),
  };
  const searchRes = await postWorkerProfileSearch(
    new Request("https://example.test/api/direct-entry/worker-profiles/search", {
      method: "POST",
      headers: {
        origin: "https://example.test",
        host: "example.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({ query: "0912343456" }),
    }),
    "true",
    searchDeps,
  );
  assert.equal(searchRes.status, 200);
  const searchJson = await searchRes.json();
  assert.equal(searchJson.items[0].matched_via, "PHONE");
  assert.equal(searchJson.items[0].in_my_scope, false);
  assert.equal(searchJson.items[0].phone_masked, true);
  assert.equal(searchJson.items[0].phone, "09****3456");

  // loan_counts_for_recruitment_kpi accepted on TEMPORARY_LOAN, rejected non-boolean or false on STANDARD
  const baseAttach = {
    project_id: "proj_b",
    first_work_date: "2026-12-11",
    recruiter_id: RECRUITER_ID,
    labor_type: "TEMPORARY",
    provider_type: "hrp",
    employment_status: "ON",
    submission_state: "SUBMITTED",
  };
  const okNoKpiLoan = parseAttachProjectRequest({
    ...baseAttach,
    assignment_kind: "TEMPORARY_LOAN",
    loan_home_entry_id: ENTRY_ID,
    loan_counts_for_recruitment_kpi: false,
  });
  assert.equal(okNoKpiLoan.ok, true);
  assert.equal(okNoKpiLoan.value.loan_counts_for_recruitment_kpi, false);

  assert.equal(
    parseAttachProjectRequest({
      ...baseAttach,
      assignment_kind: "STANDARD",
      loan_counts_for_recruitment_kpi: false,
    }).ok,
    false,
  );
  assert.equal(
    parseAttachProjectRequest({
      ...baseAttach,
      assignment_kind: "TEMPORARY_LOAN",
      loan_home_entry_id: ENTRY_ID,
      loan_counts_for_recruitment_kpi: "false",
    }).ok,
    false,
  );

  // INTAKE_PENDING_CANNOT_OFFBOARD maps to 409
  assert.deepEqual(
    classifyWorkerIdentityRpcError({ code: "PT409", message: "INTAKE_PENDING_CANNOT_OFFBOARD" }),
    { status: 409, code: "INTAKE_PENDING_CANNOT_OFFBOARD" },
  );
  assert.equal(workerIdentityHttpStatusForError("INTAKE_PENDING_CANNOT_OFFBOARD"), 409);
});

test("15. 0-KPI loan lock: vendor/CTV home attribution allowed only for 0-KPI loans, loan_home_candidates attribution projection, LOAN_ZERO_KPI_RECRUITER_LOCKED -> 400", async () => {
  const baseLoan = {
    project_id: "proj_b",
    first_work_date: "2026-12-11",
    recruiter_id: RECRUITER_ID,
    labor_type: "TEMPORARY",
    employment_status: "ON",
    submission_state: "SUBMITTED",
    assignment_kind: "TEMPORARY_LOAN",
    loan_home_entry_id: ENTRY_ID,
  };

  // 0-KPI loan copied from a vendor home entry is accepted.
  const zeroKpiVendor = parseAttachProjectRequest({
    ...baseLoan,
    provider_type: "vendor",
    loan_counts_for_recruitment_kpi: false,
  });
  assert.equal(zeroKpiVendor.ok, true);
  assert.equal(zeroKpiVendor.value.provider_type, "vendor");
  assert.equal(zeroKpiVendor.value.loan_counts_for_recruitment_kpi, false);

  // 0-KPI loan copied from a CTV home entry is accepted.
  const zeroKpiCtv = parseAttachProjectRequest({
    ...baseLoan,
    provider_type: "ctv",
    collaborator_id: "CTV_01",
    loan_counts_for_recruitment_kpi: false,
  });
  assert.equal(zeroKpiCtv.ok, true);
  assert.equal(zeroKpiCtv.value.collaborator_id, "CTV_01");

  // +1-KPI loans (explicit true or omitted) stay HRP-only.
  for (const kpi of [true, undefined]) {
    assert.deepEqual(
      parseAttachProjectRequest({
        ...baseLoan,
        provider_type: "vendor",
        ...(kpi === undefined ? {} : { loan_counts_for_recruitment_kpi: kpi }),
      }),
      { ok: false, code: "LOAN_INTERNAL_HRP_ONLY" },
    );
    assert.deepEqual(
      parseAttachProjectRequest({
        ...baseLoan,
        provider_type: "ctv",
        collaborator_id: "CTV_01",
        ...(kpi === undefined ? {} : { loan_counts_for_recruitment_kpi: kpi }),
      }),
      { ok: false, code: "LOAN_INTERNAL_HRP_ONLY" },
    );
  }
  // 0-KPI loan still requires ON.
  assert.deepEqual(
    parseAttachProjectRequest({
      ...baseLoan,
      provider_type: "vendor",
      employment_status: "UNCONFIRMED",
      loan_counts_for_recruitment_kpi: false,
    }),
    { ok: false, code: "LOAN_REQUIRES_ACTIVE_STATUS" },
  );

  // loan_home_candidates preserves the 8 attribution fields and nulls them when absent.
  const VENDOR_HOME_ENTRY = "b1000000-0000-4000-8000-000000000002";
  const detailDeps = {
    ...makeDeps(async () => ({
      data: makeProfileDetail({
        loan_home_candidates: [
          {
            entry_id: ENTRY_ID,
            project_id: "proj_alpha",
            project_name: "Dự Án Alpha",
            first_work_date: "2026-12-01",
            recruiter_id: RECRUITER_ID,
            recruiter_display_name: "CTV Trần B",
            provider_type: "hrp",
            team_id: TEAM_ID,
            collaborator_id: "CTV_01",
            collaborator_display_name: "Trần B",
            vendor_id: null,
            vendor_display_name: null,
          },
          {
            entry_id: VENDOR_HOME_ENTRY,
            project_id: "proj_gamma",
            project_name: "Dự Án Gamma",
            first_work_date: "2026-11-01",
          },
        ],
      }),
      error: null,
    })),
    temporaryLoanEnabled: true,
  };
  const detailRes = await getWorkerProfileDetail(
    makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}`, { method: "GET" }),
    WORKER_ID,
    "true",
    detailDeps,
  );
  assert.equal(detailRes.status, 200);
  const detailBody = await detailRes.json();
  assert.deepEqual(detailBody.profile.loan_home_candidates, [
    {
      entry_id: ENTRY_ID,
      project_id: "proj_alpha",
      project_name: "Dự Án Alpha",
      first_work_date: "2026-12-01",
      recruiter_id: RECRUITER_ID,
      recruiter_display_name: "CTV Trần B",
      provider_type: "hrp",
      team_id: TEAM_ID,
      collaborator_id: "CTV_01",
      collaborator_display_name: "Trần B",
      vendor_id: null,
      vendor_display_name: null,
    },
    {
      entry_id: VENDOR_HOME_ENTRY,
      project_id: "proj_gamma",
      project_name: "Dự Án Gamma",
      first_work_date: "2026-11-01",
      recruiter_id: null,
      recruiter_display_name: null,
      provider_type: null,
      team_id: null,
      collaborator_id: null,
      collaborator_display_name: null,
      vendor_id: null,
      vendor_display_name: null,
    },
  ]);
  // Never leaks phone/CCCD-like extras placed on a candidate.
  const leakyDeps = {
    ...makeDeps(async () => ({
      data: makeProfileDetail({
        loan_home_candidates: [
          {
            entry_id: ENTRY_ID,
            project_id: "proj_alpha",
            project_name: "Dự Án Alpha",
            first_work_date: "2026-12-01",
            provider_type: "ctv",
            recruiter_phone: "0901234567",
            national_id: LEADING_ZERO_CCCD,
          },
        ],
      }),
      error: null,
    })),
    temporaryLoanEnabled: true,
  };
  const leakyRes = await getWorkerProfileDetail(
    makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}`, { method: "GET" }),
    WORKER_ID,
    "true",
    leakyDeps,
  );
  assert.equal(leakyRes.status, 200);
  const leakyCandidate = (await leakyRes.json()).profile.loan_home_candidates[0];
  assert.equal(leakyCandidate.provider_type, null);
  assert.equal("recruiter_phone" in leakyCandidate, false);
  assert.equal("national_id" in leakyCandidate, false);

  // LOAN_ZERO_KPI_RECRUITER_LOCKED maps to 400 with its public code.
  assert.deepEqual(
    classifyWorkerIdentityRpcError({ code: "22023", message: "LOAN_ZERO_KPI_RECRUITER_LOCKED" }),
    { status: 400, code: "LOAN_ZERO_KPI_RECRUITER_LOCKED" },
  );
  assert.equal(workerIdentityHttpStatusForError("LOAN_ZERO_KPI_RECRUITER_LOCKED"), 400);

  const lockedRes = await postAttachWorkerProject(
    makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}/projects`, {
      body: { ...baseLoan, provider_type: "vendor", loan_counts_for_recruitment_kpi: false },
      headers: { "idempotency-key": "zero-kpi-locked-1" },
    }),
    WORKER_ID,
    "true",
    {
      ...makeDeps(async () => ({
        data: null,
        error: { code: "22023", message: "LOAN_ZERO_KPI_RECRUITER_LOCKED" },
      })),
      temporaryLoanEnabled: true,
    },
  );
  assert.equal(lockedRes.status, 400);
  assert.deepEqual(await lockedRes.json(), { ok: false, code: "LOAN_ZERO_KPI_RECRUITER_LOCKED" });
});

test("16. P1 #065: PATCH /worker-profiles/[workerId] forwards masked '*', empty/null, and 3-4 digit stub phones to SQL without 400 rejection", async () => {
  for (const [rawPhone, expectedForwarded] of [
    ["098***123", "098***123"],
    ["***1234", "***1234"],
    ["09****3456", "09****3456"],
    ["****", "****"],
    ["", null],
    ["   ", null],
    [null, null],
    ["098", "098"],
    ["1234", "1234"],
  ]) {
    const parsed = parseIntakeUpdateProfileRequest({
      expected_version: 1,
      patch: { display_name: "Nguyễn Văn An", phone: rawPhone },
    });
    assert.equal(parsed.ok, true, JSON.stringify(rawPhone));
    assert.equal(parsed.value.patch.phone, expectedForwarded, JSON.stringify(rawPhone));

    const deps = makeDeps(async () => ({
      data: {
        worker_id: WORKER_ID,
        version: 2,
        changed_fields: ["display_name"],
        replayed: false,
        profile: makeProfileSummary({ version: 2, phone: "09****3456", phone_masked: true }),
      },
      error: null,
    }));
    const res = await patchWorkerProfileIntake(
      makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}`, {
        method: "PATCH",
        body: { expected_version: 1, patch: { display_name: "Nguyễn Văn An", phone: rawPhone } },
        headers: { "idempotency-key": `mask-phone-${String(rawPhone)}` },
      }),
      WORKER_ID,
      "true",
      deps,
    );
    assert.equal(res.status, 200, JSON.stringify(rawPhone));
    assert.equal(deps.calls.length, 1);
    assert.equal(deps.calls[0].args.p_patch.phone, expectedForwarded);
  }

  // Invalid phone types / oversized / control chars still fail closed with 400 WORKER_PHONE_INVALID
  for (const invalidPhone of [12345, "9".repeat(65), "090\u0000123"]) {
    assert.deepEqual(
      parseIntakeUpdateProfileRequest({
        expected_version: 1,
        patch: { phone: invalidPhone },
      }),
      { ok: false, code: "WORKER_PHONE_INVALID" },
    );
  }

  // Privileged edit continues rejecting '*' in phone with WORKER_PHONE_INVALID
  assert.deepEqual(
    parsePrivilegedEditProfileRequest({
      expected_version: 1,
      patch: { phone: "098***123" },
      reason: "Cập nhật SĐT",
    }),
    { ok: false, code: "WORKER_PHONE_INVALID" },
  );
});

test("PR #132 Borrowed CCCD: create profile allows null national_id only with allow_without_national_id and attach validates borrowed holder fields", async () => {
  // Without flag, null national_id stays rejected
  assert.deepEqual(
    parseCreateWorkerProfileRequest({ display_name: "Trần Văn B", national_id: null }),
    { ok: false, code: "WORKER_NATIONAL_ID_INVALID" },
  );

  // With allow_without_national_id: true, null/empty national_id is accepted cleanly
  const noIdParsed = parseCreateWorkerProfileRequest({
    display_name: "Trần Văn B",
    national_id: null,
    allow_without_national_id: true,
    phone: "0912345678",
  });
  assert.equal(noIdParsed.ok, true);
  if (noIdParsed.ok) {
    assert.equal(noIdParsed.value.national_id, null);
    assert.equal(noIdParsed.value.allow_without_national_id, true);
  }

  // Attach with is_borrowed_id=true enforces holder name + valid 12-digit CCCD (rejects all-zero & missing)
  assert.deepEqual(
    parseAttachProjectRequest({
      project_id: "proj_a",
      first_work_date: "2026-12-20",
      recruiter_id: RECRUITER_ID,
      labor_type: "TEMPORARY",
      is_borrowed_id: true,
      borrowed_holder_full_name: "   ",
      borrowed_holder_cccd: LEADING_ZERO_CCCD,
    }),
    { ok: false, code: "BORROWED_HOLDER_NAME_REQUIRED" },
  );
  assert.deepEqual(
    parseAttachProjectRequest({
      project_id: "proj_a",
      first_work_date: "2026-12-20",
      recruiter_id: RECRUITER_ID,
      labor_type: "TEMPORARY",
      is_borrowed_id: true,
      borrowed_holder_full_name: "Nguyễn Văn A",
      borrowed_holder_cccd: "000000000000",
    }),
    { ok: false, code: "BORROWED_HOLDER_CCCD_INVALID" },
  );

  // Valid borrowed attach parses & forwards borrowed fields without borrowed_reason
  const attachParsed = parseAttachProjectRequest({
    project_id: "proj_a",
    first_work_date: "2026-12-20",
    recruiter_id: RECRUITER_ID,
    labor_type: "TEMPORARY",
    is_borrowed_id: true,
    borrowed_holder_full_name: "  Nguyễn Văn A  ",
    borrowed_holder_cccd: "0010 9500 0123",
  });
  assert.equal(attachParsed.ok, true);
  if (attachParsed.ok) {
    assert.equal(attachParsed.value.is_borrowed_id, true);
    assert.equal(attachParsed.value.borrowed_holder_full_name, "Nguyễn Văn A");
    assert.equal(attachParsed.value.borrowed_holder_cccd, "001095000123");
    assert.equal("borrowed_reason" in attachParsed.value, false);
  }

  // Error classifier maps borrowed CCCD errors to 400
  assert.equal(classifyWorkerIdentityRpcError({ code: "22023", message: "BORROWED_HOLDER_NAME_REQUIRED" }).code, "BORROWED_HOLDER_NAME_REQUIRED");
  assert.equal(classifyWorkerIdentityRpcError({ code: "22023", message: "BORROWED_HOLDER_CCCD_INVALID" }).code, "BORROWED_HOLDER_CCCD_INVALID");
  assert.equal(workerIdentityHttpStatusForError("BORROWED_HOLDER_NAME_REQUIRED"), 400);
  assert.equal(workerIdentityHttpStatusForError("BORROWED_HOLDER_CCCD_INVALID"), 400);

  // End-to-end postCreateWorkerProfile with allow_without_national_id=true (null national_id must not throw)
  const createDeps = makeDeps(async () => ({
    data: {
      outcome: "CREATED",
      created: true,
      replayed: false,
      profile: makeProfileSummary({
        identity_status: "LEGACY_UNVERIFIED",
        national_id_kind: null,
        national_id: null,
        national_id_masked: null,
        cccd_ref: null,
      }),
    },
    error: null,
  }));
  const createRes = await postCreateWorkerProfile(
    makeRequest("/api/direct-entry/worker-profiles", {
      method: "POST",
      body: {
        display_name: "Trần Văn B",
        national_id: null,
        allow_without_national_id: true,
      },
      headers: { "idempotency-key": "borrowed-create-no-id-1" },
    }),
    "true",
    createDeps,
  );
  assert.equal(createRes.status, 201);

  // End-to-end postAttachWorkerProject projects borrowed metadata from RPC
  const deps = makeDeps(async () => ({
    data: {
      outcome: "CREATED",
      created: true,
      replayed: false,
      worker_id: WORKER_ID,
      worker_code: "NLD-0000001",
      entry_id: ENTRY_ID,
      employee_code: "hrp-2026-000132",
      submission_id: SUBMISSION_ID,
      submission_state: "SUBMITTED",
      project_id: "proj_a",
      first_work_date: "2026-12-20",
      visible: true,
      is_borrowed_id: true,
      borrowed_holder_full_name: "Nguyễn Văn A",
      borrowed_holder_cccd_masked: "***0123",
    },
    error: null,
  }));
  const res = await postAttachWorkerProject(
    makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}/projects`, {
      method: "POST",
      body: {
        project_id: "proj_a",
        first_work_date: "2026-12-20",
        recruiter_id: RECRUITER_ID,
        labor_type: "TEMPORARY",
        is_borrowed_id: true,
        borrowed_holder_full_name: "Nguyễn Văn A",
        borrowed_holder_cccd: LEADING_ZERO_CCCD,
      },
      headers: { "idempotency-key": "borrowed-attach-1" },
    }),
    WORKER_ID,
    "true",
    deps,
  );
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.is_borrowed_id, true);
  assert.equal(body.borrowed_holder_full_name, "Nguyễn Văn A");
  assert.equal(body.borrowed_holder_cccd_masked, "***0123");
});

test("PR #134: lookup projects pii_redacted and can_intake_edit=false for out-of-scope cross-project profiles", async () => {
  const deps = makeDeps(async () => ({
    data: {
      status: "EXISTING_PROFILE",
      cccd_ref: "CCCD#deadbeef",
      national_id: LEADING_ZERO_CCCD,
      national_id_masked: "001******123",
      profile: makeProfileSummary({
        date_of_birth: null,
        phone: "09****567",
        phone_masked: true,
        pii_redacted: true,
        address: null,
        national_id_issued_at: null,
        national_id_issued_place: null,
        allowed_actions: {
          can_intake_edit: false,
          can_privileged_edit: false,
          can_privileged_edit_cccd: false,
          can_attach_project: true,
        },
        episode_count: 0,
        active_episodes: [],
      }),
      reconciliation: null,
    },
    error: null,
  }));

  const res = await postWorkerProfileLookup(
    makeRequest("/api/direct-entry/worker-profiles/lookup", {
      method: "POST",
      body: { national_id: LEADING_ZERO_CCCD },
    }),
    "true",
    deps,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "EXISTING_PROFILE");
  assert.equal(body.profile.pii_redacted, true);
  assert.equal(body.profile.allowed_actions.can_intake_edit, false);
  assert.equal(body.profile.allowed_actions.can_attach_project, true);
});

test("PR #134: Temporary Loan is disabled by default — hides loan_home_candidates, keeps active_other_projects, and blocks TEMPORARY_LOAN attach", async () => {
  const deps = makeDeps(async () => ({
    data: {
      status: "EXISTING_PROFILE",
      cccd_ref: "CCCD#deadbeef",
      national_id: LEADING_ZERO_CCCD,
      national_id_masked: "001******123",
      profile: makeProfileSummary({
        loan_home_candidates: [
          {
            entry_id: ENTRY_ID,
            project_id: "proj_val",
            project_name: "Công Ty Tnhh Valuetronics Việt Nam",
            first_work_date: "2026-12-01",
            recruiter_id: RECRUITER_ID,
            recruiter_display_name: "Đỗ Tuấn Anh",
            provider_type: "hrp",
            team_id: TEAM_ID,
            collaborator_id: null,
            collaborator_display_name: null,
            vendor_id: null,
            vendor_display_name: null,
          },
        ],
      }),
      reconciliation: null,
    },
    error: null,
  }));

  const lookupRes = await postWorkerProfileLookup(
    makeRequest("/api/direct-entry/worker-profiles/lookup", {
      method: "POST",
      body: { national_id: LEADING_ZERO_CCCD },
    }),
    "true",
    deps,
  );
  assert.equal(lookupRes.status, 200);
  const lookupBody = await lookupRes.json();
  assert.deepEqual(lookupBody.profile.loan_home_candidates, []);
  assert.deepEqual(lookupBody.profile.active_other_projects, [
    {
      entry_id: ENTRY_ID,
      project_id: "proj_val",
      project_name: "Công Ty Tnhh Valuetronics Việt Nam",
      first_work_date: "2026-12-01",
    },
  ]);

  // Reject TEMPORARY_LOAN attach when disabled (without calling RPC)
  const callsBeforeAttach = deps.calls.length;
  const attachRes = await postAttachWorkerProject(
    makeRequest(`/api/direct-entry/worker-profiles/${WORKER_ID}/projects`, {
      method: "POST",
      body: {
        project_id: "proj_target",
        first_work_date: "2026-12-21",
        recruiter_id: RECRUITER_ID,
        labor_type: "TEMPORARY",
        employment_status: "ON",
        assignment_kind: "TEMPORARY_LOAN",
        loan_home_entry_id: ENTRY_ID,
      },
      headers: { "idempotency-key": "loan-disabled-1" },
    }),
    WORKER_ID,
    "true",
    deps,
  );
  assert.equal(attachRes.status, 400);
  assert.deepEqual(await attachRes.json(), { ok: false, code: "ASSIGNMENT_KIND_INVALID" });
  assert.equal(deps.calls.length, callsBeforeAttach);
});
