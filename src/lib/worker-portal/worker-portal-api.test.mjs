/**
 * Worker Portal Phase 1 — Contract, Session, Repository, Provisioning & API Suite.
 *
 * Pure ESM (`node --conditions=react-server --test src/lib/worker-portal/worker-portal-api.test.mjs`).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  handleAdminCorrectWorkerCccd,
  handleAdminLockWorkerAccount,
  handleAdminResetWorkerPassword,
  handleAdminSetWorkerUsername,
  handleAdminUnlockWorkerAccount,
  handleGetEntryWorkerAccountStatus,
  handleGetProfileWorkerAccountStatus,
  handleProvisionEntryWorkerAccount,
  handleProvisionProfileWorkerAccount,
  handleReconcileEntryWorkerAccountLink,
  handleWorkerPortalGetEpisodeDetail,
  handleWorkerPortalGetProfile,
  handleWorkerPortalListEpisodes,
  handleWorkerPortalListSalaryAdvances,
  handleWorkerPortalPreviewSalaryAdvanceEvidence,
} from "./api.ts";
import {
  WORKER_INITIAL_PASSWORD,
  WORKER_PORTAL_T1B_FIXTURES,
  maskWorkerCccd,
  normalizeWorkerCccd,
  projectWorkerPortalEpisodeDetail,
  projectWorkerPortalSalaryAdvanceEvidencePreviewContext,
  projectWorkerPortalSalaryAdvanceList,
} from "./contract.ts";
import {
  DEFAULT_WORKER_INITIAL_PASSWORD,
  provisionWorkerAccount,
  provisionWorkerProfileAccount,
} from "./provisioning.ts";
import {
  classifyWorkerPortalRpcError,
  createWorkerPortalRepository,
} from "./repository.ts";
import { resolveWorkerPortalSession } from "./session-context.ts";

const UUID_ADMIN_AUTH = "11111111-1111-4111-8111-111111111111";
const UUID_ADMIN_APP = "22222222-2222-4222-8222-222222222222";
const UUID_WORKER_AUTH = "33333333-3333-4333-8333-333333333333";
const UUID_WORKER_APP = "44444444-4444-4444-8444-444444444444";
const UUID_WORKER_ACCOUNT = "55555555-5555-4555-8555-555555555555";
const UUID_VENDOR_AUTH = "66666666-6666-4666-8666-666666666666";
const UUID_VENDOR_APP = "77777777-7777-4777-8777-777777777777";
const UUID_VENDOR_PA = "88888888-8888-4888-8888-888888888888";
const UUID_CTV_AUTH = "99999999-9999-4999-8999-999999999999";
const UUID_CTV_APP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UUID_CTV_PA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UUID_ENTRY = "10000000-0000-4000-8000-000000000101";
const UUID_LINK = "40000000-0000-4000-8000-000000000401";
const UUID_INTENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const UUID_TOKEN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const UUID_REV = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const SECRET_CCCD_1 = "001095000123";
const SECRET_CCCD_2 = "079098000456";
const SECRET_RESET_PW = "WorkerReset#Secret99";
const SECRET_LOGIN_CODE = "nld_0123456789abcdef0123456789abcdef";

function jsonReq(path, method = "GET", body = undefined, headers = {}) {
  const init = {
    method,
    headers: {
      Origin: "https://app.example",
      Host: "app.example",
      ...headers,
    },
  };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return new Request(`https://app.example${path}`, init);
}

function assertSecurityHeaders(res) {
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
}

function makeOperatorSession(overrides = {}) {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: UUID_ADMIN_AUTH,
        app_user_id: UUID_ADMIN_APP,
        display_name: "HR Provisioner",
        enabled: true,
        capabilities: ["worker_account_provision", "vendor_account_provision"],
        scopes: [{ kind: "all", reference: "all", valid_from: "2025-01-01", valid_to: null }],
        self_recruiter_suggestion: null,
        session: { provider: "supabase", verification: "getUser", authenticated_at: null },
        ...overrides,
      },
    },
    response_headers: {},
  });
}

function makeWorkerSession(workerOverrides = {}, actorOverrides = {}) {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: UUID_WORKER_AUTH,
        app_user_id: UUID_WORKER_APP,
        display_name: "Nguyễn Văn An",
        enabled: true,
        capabilities: [],
        scopes: [{ kind: "own", reference: UUID_WORKER_APP, valid_from: "0001-01-01", valid_to: null }],
        self_recruiter_suggestion: null,
        worker_account: {
          worker_account_id: UUID_WORKER_ACCOUNT,
          cccd_masked: "********0123",
          cccd_last4: "0123",
          account_state: "ACTIVE",
          activated_at: "2026-12-01T08:00:00.000Z",
          must_change_password: false,
          password_changed_at: null,
          verified_episode_count: 2,
          ...workerOverrides,
        },
        session: { provider: "supabase", verification: "getUser", authenticated_at: null },
        ...actorOverrides,
      },
    },
    response_headers: {},
  });
}

function makePartnerSession(kind = "VENDOR") {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: kind === "VENDOR" ? UUID_VENDOR_AUTH : UUID_CTV_AUTH,
        app_user_id: kind === "VENDOR" ? UUID_VENDOR_APP : UUID_CTV_APP,
        display_name: kind === "VENDOR" ? "Vendor One" : "CTV One",
        enabled: true,
        capabilities: [],
        scopes: [],
        self_recruiter_suggestion: null,
        partner_account: {
          partner_account_id: kind === "VENDOR" ? UUID_VENDOR_PA : UUID_CTV_PA,
          partner_kind: kind,
          vendor_id: kind === "VENDOR" ? "V1" : null,
          collaborator_id: kind === "COLLABORATOR" ? "ctv1" : null,
          partner_id: kind === "VENDOR" ? "V1" : "ctv1",
          partner_display_name: kind === "VENDOR" ? "Vendor One" : "CTV One",
          partner_active: true,
          canonical_code: kind === "VENDOR" ? "v1" : "ctv1",
          username: kind === "VENDOR" ? "v1" : "ctv1",
          account_state: "ACTIVE",
          activated_at: "2026-11-28T00:00:00Z",
          must_change_password: false,
          password_changed_at: "2026-11-28T01:00:00Z",
        },
        session: { provider: "supabase", verification: "getUser", authenticated_at: null },
      },
    },
    response_headers: {},
  });
}

function makeStubRepo(overrides = {}) {
  const UUID_WORKER_PROFILE = "90000000-0000-4000-8000-000000000901";
  return {
    getEntryWorkerAccountStatus: async () => ({
      ok: true,
      data: WORKER_PORTAL_T1B_FIXTURES.NOT_CREATED.status,
    }),
    getProfileWorkerAccountStatus: async () => ({
      ok: true,
      data: {
        worker_id: UUID_WORKER_PROFILE,
        worker_code: "NLD-0003433",
        profile_version: 2,
        identity_status: "VERIFIED",
        display_name: "Nguyễn Văn An",
        cccd_masked: "********0123",
        cccd_last4: "0123",
        cccd_valid: true,
        ui_state: "NOT_CREATED",
        can_provision: true,
        account_linked: false,
        reconciliation_reasons: [],
        eligible_episode_count: 0,
        verified_episode_count: 0,
        existing_account: null,
      },
    }),
    provisionBegin: async () => ({
      ok: true,
      data: {
        mode: "PROVISION_AUTH",
        internal_login_code: SECRET_LOGIN_CODE,
        auth_email: `${SECRET_LOGIN_CODE}@hrpartner.vn`,
        intent_id: UUID_INTENT,
        intent_token: UUID_TOKEN,
        worker_account_id: UUID_WORKER_ACCOUNT,
        app_user_id: null,
        link_id: null,
        cccd_masked: "********0123",
        cccd_last4: "0123",
        display_name: "Nguyễn Văn An",
        account_state: "PROVISIONING",
        resumed: false,
      },
    }),
    provisionFinalize: async () => ({
      ok: true,
      data: {
        worker_account_id: UUID_WORKER_ACCOUNT,
        app_user_id: UUID_WORKER_APP,
        auth_subject: UUID_WORKER_AUTH,
        cccd_masked: "********0123",
        cccd_last4: "0123",
        display_name: "Nguyễn Văn An",
        account_state: "ACTIVE",
        must_change_password: false,
        activated_at: "2026-12-01T08:00:00.000Z",
        version: 2,
        link_id: UUID_LINK,
        entry_id: UUID_ENTRY,
        revision_id: UUID_REV,
        intent_id: UUID_INTENT,
      },
    }),
    provisionProfileBegin: async (input) => ({
      ok: true,
      data: {
        mode: "PROVISION_AUTH",
        internal_login_code: SECRET_LOGIN_CODE,
        auth_email: `${SECRET_LOGIN_CODE}@hrpartner.vn`,
        intent_id: UUID_INTENT,
        intent_token: UUID_TOKEN,
        worker_account_id: UUID_WORKER_ACCOUNT,
        worker_id: input.worker_id,
        worker_code: "NLD-0003433",
        profile_version: input.expected_profile_version,
        identity_status: "VERIFIED",
        app_user_id: null,
        link_id: null,
        cccd_masked: "********0123",
        cccd_last4: "0123",
        display_name: "Nguyễn Văn An",
        account_state: "PROVISIONING",
        resumed: false,
      },
    }),
    provisionProfileFinalize: async (input) => ({
      ok: true,
      data: {
        worker_account_id: UUID_WORKER_ACCOUNT,
        worker_id: input.worker_id,
        worker_code: "NLD-0003433",
        profile_version: 2,
        identity_status: "VERIFIED",
        app_user_id: UUID_WORKER_APP,
        auth_subject: UUID_WORKER_AUTH,
        cccd_masked: "********0123",
        cccd_last4: "0123",
        display_name: "Nguyễn Văn An",
        account_state: "ACTIVE",
        must_change_password: false,
        activated_at: "2026-12-07T08:00:00.000Z",
        version: 2,
        link_id: null,
        entry_id: null,
        revision_id: UUID_REV,
        intent_id: input.intent_id,
        auto_links_created_count: 0,
        resumed: false,
      },
    }),
    reconcileEntryLink: async (input) => ({
      ok: true,
      data:
        input.action === "VERIFY_LINK"
          ? {
              ok: true,
              action: "VERIFY_LINK",
              entry_id: input.entry_id,
              worker_account_id: UUID_WORKER_ACCOUNT,
              link_id: UUID_LINK,
              link_state: "VERIFIED",
              verified_entry_version: input.expected_entry_version,
              cccd_masked: "********0123",
            }
          : {
              ok: true,
              action: "REVOKE_LINK",
              entry_id: input.entry_id,
              worker_account_id: UUID_WORKER_ACCOUNT,
              link_id: UUID_LINK,
              link_state: "REVOKED",
              revoked_at: "2026-12-01T09:00:00.000Z",
              cccd_masked: "********0123",
            },
    }),
    setLockedAdmin: async (input) => ({
      ok: true,
      data: {
        ok: true,
        worker_account_id: input.worker_account_id,
        app_user_id: UUID_WORKER_APP,
        cccd_masked: "********0123",
        cccd_last4: "0123",
        account_state: input.locked ? "LOCKED" : "ACTIVE",
        enabled: !input.locked,
        locked_at: input.locked ? "2026-12-01T09:00:00.000Z" : null,
        lock_reason: input.locked ? input.reason ?? "LOCKED_BY_ADMIN" : null,
        session_revoked_before: "2026-12-01T09:00:00.000Z",
        version: 3,
      },
    }),
    beginPasswordResetAdmin: async (input) => ({
      ok: true,
      data: {
        ok: true,
        mode: "RESET_AUTH",
        replayed: false,
        intent_id: UUID_INTENT,
        intent_token: UUID_TOKEN,
        worker_account_id: input.worker_account_id,
        app_user_id: UUID_WORKER_APP,
        auth_subject: UUID_WORKER_AUTH,
        cccd_masked: "********0123",
        cccd_last4: "0123",
        account_state: "ACTIVE",
        session_revoked_before: "2026-12-01T09:04:00.000Z",
        version: 3,
      },
    }),
    finalizePasswordResetAdmin: async (input) => ({
      ok: true,
      data: {
        ok: true,
        outcome: input.outcome,
        intent_id: input.intent_id,
        worker_account_id: input.worker_account_id,
        app_user_id: UUID_WORKER_APP,
        auth_subject: UUID_WORKER_AUTH,
        cccd_masked: "********0123",
        cccd_last4: "0123",
        account_state: "ACTIVE",
        session_revoked_before: "2026-12-01T09:05:00.000Z",
        version: input.outcome === "APPLIED" ? 4 : 3,
      },
    }),
    correctCccdAdmin: async (input) => ({
      ok: true,
      data: {
        ok: true,
        worker_account_id: input.worker_account_id,
        cccd_masked: maskWorkerCccd(input.new_cccd),
        cccd_last4: input.new_cccd.slice(-4),
        previous_cccd_masked: "********0123",
        preserved_verified_link_count: 2,
        version: 5,
      },
    }),
    checkUsernameAvailableAdmin: async (input) => ({
      ok: true,
      data: {
        available: true,
        normalized_username: input.username,
      },
    }),
    setUsernameAdmin: async (input) => ({
      ok: true,
      data: {
        worker_account_id: input.worker_account_id,
        login_username: input.username,
      },
    }),
    getPortalProfile: async () => ({
      ok: true,
      data: {
        worker_account_id: UUID_WORKER_ACCOUNT,
        app_user_id: UUID_WORKER_APP,
        display_name: "Nguyễn Văn An",
        cccd_masked: "********0123",
        cccd_last4: "0123",
        account_state: "ACTIVE",
        activated_at: "2026-12-01T08:00:00.000Z",
        must_change_password: false,
        password_changed_at: null,
        verified_episode_count: 2,
        version: 1,
      },
    }),
    listPortalEpisodes: async (input) => ({
      ok: true,
      data: {
        worker_account_id: UUID_WORKER_ACCOUNT,
        page: input.page,
        page_size: input.page_size,
        total: 1,
        episodes: [
          {
            entry_id: UUID_ENTRY,
            link_id: UUID_LINK,
            employee_code: "hrp-2026-000101",
            project_id: "PRJ_ALPHA",
            project_name: "Dự án Alpha",
            first_work_date: "2026-11-01",
            labor_type: "OFFICIAL",
            labor_type_display: "Chính thức",
            provider_type: "hrp",
            employment_status: "ON",
            employment_status_effective_date: "2026-11-01",
            leave_date: null,
            verified_at: "2026-12-01T08:00:00.000Z",
            entry_version: 2,
          },
        ],
      },
    }),
    getPortalEpisodeDetail: async (input) => ({
      ok: true,
      data: {
        worker_account_id: UUID_WORKER_ACCOUNT,
        entry_id: input.entry_id,
        link_id: UUID_LINK,
        verified_at: "2026-12-01T08:00:00.000Z",
        employee_code: "hrp-2026-000101",
        project_id: "PRJ_ALPHA",
        project_name: "Dự án Alpha",
        first_work_date: "2026-11-01",
        labor_type: "OFFICIAL",
        labor_type_display: "Chính thức",
        provider_type: "hrp",
        team_name: "Nhóm A",
        recruiter_name: "Tuyển dụng 1",
        employment_status: "ON",
        employment_status_effective_date: "2026-11-01",
        leave_date: null,
        display_name: "Nguyễn Văn An",
        gender: "Nam",
        date_of_birth: "1995-05-10",
        cccd_masked: "********0123",
        cccd_last4: "0123",
        address_masked: "***, Hà Nội",
        phone_masked: "******0123",
        entry_version: 2,
        employment_status_history: [
          {
            event_id: UUID_REV,
            status: "ON",
            effective_date: "2026-11-01",
            leave_date: null,
            version: 1,
            applied_at: "2026-11-01T09:00:00.000Z",
          },
        ],
      },
    }),
    ...overrides,
  };
}

function makeStubAuth(overrides = {}) {
  return {
    createAuthAccount: async () => ({ kind: "created", auth_subject: UUID_WORKER_AUTH }),
    readAuthUserProvenance: async () => ({ kind: "match", auth_subject: UUID_WORKER_AUTH }),
    findAuthUserByLoginId: async () => ({ kind: "missing" }),
    resetAuthPassword: async () => ({ kind: "applied" }),
    readWorkerPasswordResetToken: async () => ({ kind: "not_applied" }),
    invalidateAuthSessions: async () => ({ kind: "applied" }),
    ...overrides,
  };
}

test("1. CCCD normalization preserves leading zeros & masks cleanly", () => {
  assert.equal(WORKER_INITIAL_PASSWORD, "hrp12345");
  assert.equal(normalizeWorkerCccd("001095000123"), "001095000123");
  assert.equal(normalizeWorkerCccd(" 001.095-000 123 "), "001095000123");
  assert.equal(normalizeWorkerCccd("079-098.000-456"), "079098000456");
  assert.equal(normalizeWorkerCccd("123456789"), null); // 9 digits rejected
  assert.equal(normalizeWorkerCccd("00109500012"), null); // 11 digits rejected
  assert.equal(normalizeWorkerCccd("0010950001234"), null); // 13 digits rejected
  assert.equal(normalizeWorkerCccd("00109500012a"), null); // non-digit rejected
  assert.equal(normalizeWorkerCccd(""), null);
  assert.equal(maskWorkerCccd("001095000123"), "********0123");
  assert.equal(maskWorkerCccd("bad"), "************");
});

test("2. All 4 T1B fixtures match API responses (NOT_CREATED, ALREADY_CREATED, NEEDS_RECONCILIATION, PROFILE_CHANGED 409)", async () => {
  for (const key of ["NOT_CREATED", "ALREADY_CREATED", "NEEDS_RECONCILIATION"]) {
    const fixture = WORKER_PORTAL_T1B_FIXTURES[key];
    const res = await handleGetEntryWorkerAccountStatus(
      jsonReq(`/api/direct-entry/entries/${fixture.status.entry_id}/worker-account`),
      fixture.status.entry_id,
      "true",
      {
        resolveSession: makeOperatorSession(),
        repository: makeStubRepo({
          getEntryWorkerAccountStatus: async () => ({ ok: true, data: fixture.status }),
        }),
      },
    );
    assert.equal(res.status, 200);
    assertSecurityHeaders(res);
    assert.deepEqual(await res.json(), fixture);
  }

  // PROFILE_CHANGED 409 fixture
  const staleRepo = createWorkerPortalRepository(async () => ({
    data: null,
    error: {
      code: "PT409",
      message: "WORKER_PROFILE_CHANGED",
      details: JSON.stringify({ current_version: 5 }),
    },
  }));
  const staleRes = await handleProvisionEntryWorkerAccount(
    jsonReq(
      `/api/direct-entry/entries/${UUID_ENTRY}/worker-account/provision`,
      "POST",
      {
        expected_entry_version: 2,
        reason: "Cấp tài khoản",
        idempotency_key: "idem-stale-1",
      },
    ),
    UUID_ENTRY,
    "true",
    {
      resolveSession: makeOperatorSession(),
      repository: staleRepo,
      auth: makeStubAuth(),
    },
  );
  assert.equal(staleRes.status, 409);
  assertSecurityHeaders(staleRes);
  assert.deepEqual(await staleRes.json(), WORKER_PORTAL_T1B_FIXTURES.PROFILE_CHANGED);
});

test("3. Provisioning omits cccd_confirmed (rejects extra cccd_confirmed key); reconcile VERIFY_LINK still requires cccd_confirmed === true", async () => {
  let repoCalled = false;
  let authCalled = false;
  const rejectedExtraRes = await handleProvisionEntryWorkerAccount(
    jsonReq(
      `/api/direct-entry/entries/${UUID_ENTRY}/worker-account/provision`,
      "POST",
      {
        expected_entry_version: 2,
        cccd_confirmed: false,
        idempotency_key: "idem-unconfirmed",
      },
    ),
    UUID_ENTRY,
    "true",
    {
      resolveSession: makeOperatorSession(),
      repository: makeStubRepo({
        provisionBegin: async () => {
          repoCalled = true;
          throw new Error("should not run");
        },
      }),
      auth: makeStubAuth({
        createAuthAccount: async () => {
          authCalled = true;
          return { kind: "created", auth_subject: UUID_WORKER_AUTH };
        },
      }),
    },
  );
  assert.equal(rejectedExtraRes.status, 400);
  assert.deepEqual(await rejectedExtraRes.json(), {
    ok: false,
    code: "WORKER_INVALID",
  });
  assert.equal(repoCalled, false);
  assert.equal(authCalled, false);

  // Reconcile VERIFY_LINK also requires cccd_confirmed === true
  const recRes = await handleReconcileEntryWorkerAccountLink(
    jsonReq(
      `/api/direct-entry/entries/${UUID_ENTRY}/worker-account/reconcile`,
      "POST",
      {
        action: "VERIFY_LINK",
        expected_entry_version: 2,
        cccd_confirmed: false,
        idempotency_key: "idem-rec-unconfirmed",
      },
    ),
    UUID_ENTRY,
    "true",
    { resolveSession: makeOperatorSession(), repository: makeStubRepo() },
  );
  assert.equal(recRes.status, 400);
  assert.deepEqual(await recRes.json(), {
    ok: false,
    code: "WORKER_CCCD_CONFIRMATION_REQUIRED",
  });
});

test("4. Provisioning saga: new Auth, ALREADY_ACTIVE fast-path, and Auth-succeeded + DB-interrupted recovery", async () => {
  // 4a. Normal PROVISION_AUTH creates Auth with WORKER_INITIAL_PASSWORD & never leaks internal_login_code
  let createdWithPassword = null;
  let createdWithLoginId = null;
  const provRes = await handleProvisionEntryWorkerAccount(
    jsonReq(
      `/api/direct-entry/entries/${UUID_ENTRY}/worker-account/provision`,
      "POST",
      {
        expected_entry_version: 2,
        reason: "Tạo tài khoản NLĐ",
        idempotency_key: "idem-prov-1",
      },
    ),
    UUID_ENTRY,
    "true",
    {
      resolveSession: makeOperatorSession(),
      repository: makeStubRepo(),
      auth: makeStubAuth({
        createAuthAccount: async (input) => {
          createdWithPassword = input.password;
          createdWithLoginId = input.login_id;
          return { kind: "created", auth_subject: UUID_WORKER_AUTH };
        },
      }),
    },
  );
  assert.equal(provRes.status, 200);
  assert.equal(createdWithPassword, DEFAULT_WORKER_INITIAL_PASSWORD);
  assert.equal(createdWithPassword, "hrp12345");
  assert.equal(createdWithLoginId, SECRET_LOGIN_CODE);
  const provJson = await provRes.json();
  assert.equal(provJson.ok, true);
  assert.equal(provJson.provision.mode, "PROVISION_AUTH");
  assert.equal(provJson.provision.initial_password, "hrp12345");
  assert.equal(provJson.provision.account_state, "ACTIVE");
  assert.equal(provJson.provision.cccd_masked, "********0123");
  assert.equal("internal_login_code" in provJson.provision, false);

  // 4b. ALREADY_ACTIVE links episode without touching Supabase Auth
  let authCreateCalls = 0;
  let finalizeCalls = 0;
  const activeOutcome = await provisionWorkerAccount(
    {
      auth_subject: UUID_ADMIN_AUTH,
      actor_app_user_id: UUID_ADMIN_APP,
      entry_id: UUID_ENTRY,
      expected_entry_version: 2,
      reason: "Rehire",
      idempotency_key: "idem-prov-active",
    },
    {
      repository: makeStubRepo({
        provisionBegin: async () => ({
          ok: true,
          data: {
            mode: "ALREADY_ACTIVE",
            internal_login_code: SECRET_LOGIN_CODE,
            auth_email: `${SECRET_LOGIN_CODE}@hrpartner.vn`,
            intent_id: UUID_INTENT,
            intent_token: null,
            worker_account_id: UUID_WORKER_ACCOUNT,
            app_user_id: UUID_WORKER_APP,
            link_id: UUID_LINK,
            cccd_masked: "********0123",
            cccd_last4: "0123",
            display_name: "Nguyễn Văn An",
            account_state: "ACTIVE",
            resumed: false,
          },
        }),
        provisionFinalize: async () => {
          finalizeCalls += 1;
          throw new Error("should not finalize");
        },
      }),
      auth: makeStubAuth({
        createAuthAccount: async () => {
          authCreateCalls += 1;
          return { kind: "created", auth_subject: UUID_WORKER_AUTH };
        },
      }),
    },
  );
  assert.equal(activeOutcome.ok, true);
  assert.equal(activeOutcome.provision.mode, "ALREADY_ACTIVE");
  assert.equal(activeOutcome.provision.link_id, UUID_LINK);
  assert.equal(authCreateCalls, 0);
  assert.equal(finalizeCalls, 0);

  // 4c. Auth-succeeded + DB-interrupted recovery (resumed: true -> findAuthUserByLoginId -> finalize)
  let findCalls = 0;
  let resumedCreateCalls = 0;
  let finalizedSubject = null;
  const resumedOutcome = await provisionWorkerAccount(
    {
      auth_subject: UUID_ADMIN_AUTH,
      actor_app_user_id: UUID_ADMIN_APP,
      entry_id: UUID_ENTRY,
      expected_entry_version: 2,
      reason: "Resume",
      idempotency_key: "idem-prov-resume",
    },
    {
      repository: makeStubRepo({
        provisionBegin: async () => ({
          ok: true,
          data: {
            mode: "PROVISION_AUTH",
            internal_login_code: SECRET_LOGIN_CODE,
            auth_email: `${SECRET_LOGIN_CODE}@hrpartner.vn`,
            intent_id: UUID_INTENT,
            intent_token: UUID_TOKEN,
            worker_account_id: UUID_WORKER_ACCOUNT,
            app_user_id: null,
            link_id: null,
            cccd_masked: "********0123",
            cccd_last4: "0123",
            display_name: "Nguyễn Văn An",
            account_state: "PROVISIONING",
            resumed: true,
          },
        }),
        provisionFinalize: async (input) => {
          finalizedSubject = input.created_auth_subject;
          return makeStubRepo().provisionFinalize(input);
        },
      }),
      auth: makeStubAuth({
        findAuthUserByLoginId: async ({ login_id, intent_token }) => {
          findCalls += 1;
          assert.equal(login_id, SECRET_LOGIN_CODE);
          assert.equal(intent_token, UUID_TOKEN);
          return { kind: "match", auth_subject: UUID_WORKER_AUTH };
        },
        createAuthAccount: async () => {
          resumedCreateCalls += 1;
          return { kind: "created", auth_subject: UUID_WORKER_AUTH };
        },
      }),
    },
  );
  assert.equal(resumedOutcome.ok, true);
  assert.equal(resumedOutcome.provision.resumed, true);
  assert.equal(findCalls, 1);
  assert.equal(resumedCreateCalls, 0);
  assert.equal(finalizedSubject, UUID_WORKER_AUTH);
});

test("5. 4-way isolation, WORKER_PORTAL_ENABLED gating & T1C resolveWorkerPortalSession", async () => {
  // Feature flag off -> resolveWorkerPortalSession fails closed with 404 NOT_FOUND before hitting session lookup
  let resolveCallsWhenDisabled = 0;
  const flagOff = await resolveWorkerPortalSession({
    enabledFlag: "false",
    resolveSession: async () => {
      resolveCallsWhenDisabled += 1;
      return makeWorkerSession()();
    },
  });
  assert.deepEqual(flagOff, { ok: false, status: 404, code: "NOT_FOUND" });
  assert.equal(resolveCallsWhenDisabled, 0);

  // Every Worker Portal route handler MUST gate on process.env.WORKER_PORTAL_ENABLED (never DIRECT_ENTRY_API_ENABLED)
  const routeFiles = [
    "src/app/api/direct-entry/entries/[entryId]/worker-account/route.ts",
    "src/app/api/direct-entry/entries/[entryId]/worker-account/provision/route.ts",
    "src/app/api/direct-entry/entries/[entryId]/worker-account/reconcile/route.ts",
    "src/app/api/admin/worker-accounts/[workerAccountId]/lock/route.ts",
    "src/app/api/admin/worker-accounts/[workerAccountId]/unlock/route.ts",
    "src/app/api/admin/worker-accounts/[workerAccountId]/reset-password/route.ts",
    "src/app/api/admin/worker-accounts/[workerAccountId]/correct-cccd/route.ts",
    "src/app/api/worker/profile/route.ts",
    "src/app/api/worker/episodes/route.ts",
    "src/app/api/worker/episodes/[entryId]/route.ts",
  ];
  for (const relPath of routeFiles) {
    const src = fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
    assert.equal(src.includes("process.env.WORKER_PORTAL_ENABLED"), true, `${relPath} must use WORKER_PORTAL_ENABLED`);
    assert.equal(src.includes("process.env.DIRECT_ENTRY_API_ENABLED"), false, `${relPath} must not use DIRECT_ENTRY_API_ENABLED`);
  }

  // T1C resolveWorkerPortalSession accepts ACTIVE worker when WORKER_PORTAL_ENABLED=true
  const okWorker = await resolveWorkerPortalSession({
    enabledFlag: "true",
    resolveSession: makeWorkerSession(),
  });
  assert.equal(okWorker.ok, true);
  assert.equal(okWorker.worker.worker_account_id, UUID_WORKER_ACCOUNT);
  assert.equal(okWorker.worker.cccd_masked, "********0123");
  assert.equal(okWorker.worker.verified_episode_count, 2);

  // T1C rejects unauthenticated / revoked (401), disabled/locked (403 ACTOR_DISABLED), HRP/Vendor/CTV (403 WORKER_FORBIDDEN)
  const unauth = await resolveWorkerPortalSession({
    enabledFlag: "true",
    resolveSession: async () => ({
      actor: { ok: false, reason: "UNAUTHENTICATED" },
      response_headers: {},
    }),
  });
  assert.deepEqual(unauth, { ok: false, status: 401, code: "UNAUTHENTICATED" });

  const disabled = await resolveWorkerPortalSession({
    enabledFlag: "true",
    resolveSession: async () => ({
      actor: { ok: false, reason: "ACTOR_DISABLED" },
      response_headers: {},
    }),
  });
  assert.deepEqual(disabled, { ok: false, status: 403, code: "ACTOR_DISABLED" });

  const lockedWorker = await resolveWorkerPortalSession({
    enabledFlag: "true",
    resolveSession: makeWorkerSession({ account_state: "LOCKED" }),
  });
  assert.deepEqual(lockedWorker, { ok: false, status: 403, code: "ACTOR_DISABLED" });

  const hrpSession = await resolveWorkerPortalSession({
    enabledFlag: "true",
    resolveSession: makeOperatorSession(),
  });
  assert.deepEqual(hrpSession, { ok: false, status: 403, code: "WORKER_FORBIDDEN" });

  const vendorSession = await resolveWorkerPortalSession({
    enabledFlag: "true",
    resolveSession: makePartnerSession("VENDOR"),
  });
  assert.deepEqual(vendorSession, { ok: false, status: 403, code: "WORKER_FORBIDDEN" });

  const ctvSession = await resolveWorkerPortalSession({
    enabledFlag: "true",
    resolveSession: makePartnerSession("COLLABORATOR"),
  });
  assert.deepEqual(ctvSession, { ok: false, status: 403, code: "WORKER_FORBIDDEN" });

  // Worker portal endpoints allow worker and deny HRP / Vendor / CTV with 403 WORKER_FORBIDDEN
  const repo = makeStubRepo();
  for (const [label, sess] of [
    ["HRP", makeOperatorSession()],
    ["VENDOR", makePartnerSession("VENDOR")],
    ["CTV", makePartnerSession("COLLABORATOR")],
  ]) {
    const pRes = await handleWorkerPortalGetProfile(jsonReq("/api/worker/profile"), "true", {
      resolveSession: sess,
      repository: repo,
    });
    assert.equal(pRes.status, 403, `${label} must be blocked from /api/worker/profile`);
    assert.deepEqual(await pRes.json(), { ok: false, code: "WORKER_FORBIDDEN" });

    const lRes = await handleWorkerPortalListEpisodes(jsonReq("/api/worker/episodes"), "true", {
      resolveSession: sess,
      repository: repo,
    });
    assert.equal(lRes.status, 403, `${label} must be blocked from /api/worker/episodes`);

    const dRes = await handleWorkerPortalGetEpisodeDetail(
      jsonReq(`/api/worker/episodes/${UUID_ENTRY}`),
      UUID_ENTRY,
      "true",
      { resolveSession: sess, repository: repo },
    );
    assert.equal(dRes.status, 403, `${label} must be blocked from /api/worker/episodes/[entryId]`);
  }

  // Worker CAN access own profile, episode list, and episode detail
  const wProfile = await handleWorkerPortalGetProfile(jsonReq("/api/worker/profile"), "true", {
    resolveSession: makeWorkerSession(),
    repository: repo,
  });
  assert.equal(wProfile.status, 200);
  const wProfileJson = await wProfile.json();
  assert.equal(wProfileJson.ok, true);
  assert.equal(wProfileJson.profile.cccd_masked, "********0123");

  const wEpisodes = await handleWorkerPortalListEpisodes(
    jsonReq("/api/worker/episodes?page=1&page_size=25"),
    "true",
    { resolveSession: makeWorkerSession(), repository: repo },
  );
  assert.equal(wEpisodes.status, 200);
  const wEpisodesJson = await wEpisodes.json();
  assert.equal(wEpisodesJson.episodes.length, 1);

  const wDetail = await handleWorkerPortalGetEpisodeDetail(
    jsonReq(`/api/worker/episodes/${UUID_ENTRY}`),
    UUID_ENTRY,
    "true",
    { resolveSession: makeWorkerSession(), repository: repo },
  );
  assert.equal(wDetail.status, 200);
  const wDetailJson = await wDetail.json();
  assert.equal(wDetailJson.episode.team_name, null);
  assert.equal(wDetailJson.episode.address_masked, "***, Hà Nội");
  assert.equal(wDetailJson.episode.phone_masked, "******0123");
  assert.equal(wDetailJson.episode.employment_status, "ON");
  assert.equal("payment" in wDetailJson.episode, false);
  assert.equal("documents" in wDetailJson.episode, false);
  assert.equal("phone" in wDetailJson.episode, false);
  assert.equal("address" in wDetailJson.episode, false);
  assert.equal("leave_reason_text" in wDetailJson.episode.employment_status_history[0], false);

  // Worker / Vendor / CTV are blocked from operator & admin worker-account endpoints
  for (const [sess, expectedCode] of [
    [makeWorkerSession(), "WORKER_FORBIDDEN"],
    [makePartnerSession("VENDOR"), "PARTNER_FORBIDDEN"],
    [makePartnerSession("COLLABORATOR"), "PARTNER_FORBIDDEN"],
  ]) {
    const getStatus = await handleGetEntryWorkerAccountStatus(
      jsonReq(`/api/direct-entry/entries/${UUID_ENTRY}/worker-account`),
      UUID_ENTRY,
      "true",
      { resolveSession: sess, repository: repo },
    );
    assert.equal(getStatus.status, 403);
    assert.deepEqual(await getStatus.json(), { ok: false, code: expectedCode });

    const lockRes = await handleAdminLockWorkerAccount(
      jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/lock`, "POST", {
        reason: "test",
        idempotency_key: "idem-lock-deny",
      }),
      UUID_WORKER_ACCOUNT,
      "true",
      { resolveSession: sess, repository: repo },
    );
    assert.equal(lockRes.status, 403);
    assert.deepEqual(await lockRes.json(), { ok: false, code: expectedCode });
  }
});

test("6. Guards, admin actions, RPC error mapping & zero leakage of full CCCD / passwords", async () => {
  const logs = [];
  const origError = console.error;
  const origWarn = console.warn;
  const origInfo = console.info;
  const origLog = console.log;
  const capture = (...args) => {
    logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
  console.error = capture;
  console.warn = capture;
  console.info = capture;
  console.log = capture;

  const bodies = [];
  try {
    // 6a. Feature gate disabled -> 404
    const gated = await handleWorkerPortalGetProfile(jsonReq("/api/worker/profile"), "false", {
      resolveSession: makeWorkerSession(),
      repository: makeStubRepo(),
    });
    assert.equal(gated.status, 404);
    bodies.push(await gated.text());

    // 6b. CSRF rejected on cross-origin POST
    const csrf = await handleAdminLockWorkerAccount(
      jsonReq(
        `/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/lock`,
        "POST",
        { reason: "lock", idempotency_key: "idem-csrf" },
        { Origin: "https://evil.example" },
      ),
      UUID_WORKER_ACCOUNT,
      "true",
      { resolveSession: makeOperatorSession(), repository: makeStubRepo() },
    );
    assert.equal(csrf.status, 403);
    bodies.push(await csrf.text());

    // 6c. Client authority field forbidden in query & body
    const spoofQuery = await handleWorkerPortalListEpisodes(
      jsonReq(`/api/worker/episodes?worker_account_id=${UUID_WORKER_ACCOUNT}`),
      "true",
      { resolveSession: makeWorkerSession(), repository: makeStubRepo() },
    );
    assert.equal(spoofQuery.status, 400);
    assert.deepEqual(await spoofQuery.json(), {
      ok: false,
      code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
    });

    // 6d. Admin reset password calls beginPasswordResetAdmin -> resetAuthPassword -> finalizePasswordResetAdmin -> invalidateAuthSessions
    let resetAuthArgs = null;
    let invalidatedSubject = null;
    const resetRes = await handleAdminResetWorkerPassword(
      jsonReq(
        `/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/reset-password`,
        "POST",
        {
          new_password: SECRET_RESET_PW,
          new_password_confirm: SECRET_RESET_PW,
          reason: "Quên mật khẩu",
          idempotency_key: "idem-reset-1",
        },
      ),
      UUID_WORKER_ACCOUNT,
      "true",
      {
        resolveSession: makeOperatorSession(),
        repository: makeStubRepo(),
        auth: makeStubAuth({
          resetAuthPassword: async (args) => {
            resetAuthArgs = args;
            return { kind: "applied" };
          },
          invalidateAuthSessions: async (args) => {
            invalidatedSubject = args.auth_subject;
            return { kind: "applied" };
          },
        }),
      },
    );
    assert.equal(resetRes.status, 200);
    assert.deepEqual(resetAuthArgs, {
      auth_subject: UUID_WORKER_AUTH,
      password: SECRET_RESET_PW,
      reset_intent_token: UUID_TOKEN,
    });
    assert.equal(invalidatedSubject, UUID_WORKER_AUTH);
    const resetText = await resetRes.text();
    bodies.push(resetText);
    const resetJson = JSON.parse(resetText);
    assert.equal("auth_subject" in resetJson.reset, false);

    // 6e. Admin correct CCCD preserves leading zero & masks output
    const correctRes = await handleAdminCorrectWorkerCccd(
      jsonReq(
        `/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/correct-cccd`,
        "POST",
        {
          new_cccd: ` ${SECRET_CCCD_2.slice(0, 3)}.${SECRET_CCCD_2.slice(3, 6)}-${SECRET_CCCD_2.slice(6)} `,
          reason: "Sửa CCCD sai nhập liệu",
          idempotency_key: "idem-cccd-1",
        },
      ),
      UUID_WORKER_ACCOUNT,
      "true",
      { resolveSession: makeOperatorSession(), repository: makeStubRepo() },
    );
    assert.equal(correctRes.status, 200);
    const correctText = await correctRes.text();
    bodies.push(correctText);
    const correctJson = JSON.parse(correctText);
    assert.equal(correctJson.correction.cccd_masked, "********0456");
    assert.equal(correctJson.correction.preserved_verified_link_count, 2);

    // 6f. Admin lock & unlock + RPC exception thrown (simulate DB error containing sensitive-looking message)
    const lockOk = await handleAdminLockWorkerAccount(
      jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/lock`, "POST", {
        reason: "Nghỉ việc",
        idempotency_key: "idem-lock-1",
      }),
      UUID_WORKER_ACCOUNT,
      "true",
      { resolveSession: makeOperatorSession(), repository: makeStubRepo() },
    );
    assert.equal(lockOk.status, 200);
    bodies.push(await lockOk.text());

    const unlockOk = await handleAdminUnlockWorkerAccount(
      jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/unlock`, "POST", {
        reason: "Mở lại",
        idempotency_key: "idem-unlock-1",
      }),
      UUID_WORKER_ACCOUNT,
      "true",
      { resolveSession: makeOperatorSession(), repository: makeStubRepo() },
    );
    assert.equal(unlockOk.status, 200);
    bodies.push(await unlockOk.text());

    // Simulate throwing RPC & PG error with sensitive text to verify repository never logs secrets
    const throwingRepo = createWorkerPortalRepository(async () => {
      throw new Error(`leak ${SECRET_CCCD_1} ${WORKER_INITIAL_PASSWORD} ${SECRET_RESET_PW}`);
    });
    const failProvision = await handleProvisionEntryWorkerAccount(
      jsonReq(
        `/api/direct-entry/entries/${UUID_ENTRY}/worker-account/provision`,
        "POST",
        {
          expected_entry_version: 2,
          idempotency_key: "idem-fail-1",
        },
      ),
      UUID_ENTRY,
      "true",
      {
        resolveSession: makeOperatorSession(),
        repository: throwingRepo,
        auth: makeStubAuth(),
      },
    );
    assert.equal(failProvision.status, 503);
    bodies.push(await failProvision.text());

    // Simulate PG error mapping
    assert.deepEqual(
      classifyWorkerPortalRpcError(
        { code: "PT409", message: "WORKER_RECONCILIATION_REQUIRED", details: '{"reasons":["CONFLICTING_BIRTH_DATE"]}' },
      ),
      { code: "WORKER_RECONCILIATION_REQUIRED", details: { reasons: ["CONFLICTING_BIRTH_DATE"] } },
    );
    assert.deepEqual(
      classifyWorkerPortalRpcError(
        { code: "PT409", message: "WORKER_ENTRY_NOT_SUBMITTED" },
      ),
      { code: "WORKER_RECONCILIATION_REQUIRED", details: { reasons: ["ENTRY_NOT_SUBMITTED"] } },
    );
    assert.deepEqual(
      classifyWorkerPortalRpcError({
        code: "PT409",
        message: "WORKER_PASSWORD_RESET_INDETERMINATE",
        details: JSON.stringify({
          intent_id: UUID_INTENT,
          intent_token: UUID_TOKEN,
          idempotency_key: "idem-indet-meta",
          auth_subject: UUID_WORKER_AUTH,
        }),
      }),
      {
        code: "WORKER_PROVISION_INDETERMINATE",
        pending_reset: {
          intent_id: UUID_INTENT,
          intent_token: UUID_TOKEN,
          idempotency_key: "idem-indet-meta",
          auth_subject: UUID_WORKER_AUTH,
        },
      },
    );
    assert.deepEqual(
      classifyWorkerPortalRpcError({ code: "P0002", message: "WORKER_EPISODE_NOT_FOUND" }),
      { code: "WORKER_EPISODE_NOT_FOUND" },
    );
    assert.deepEqual(
      classifyWorkerPortalRpcError({ code: "42501", message: "WORKER_PORTAL_FORBIDDEN" }, { portalContext: true }),
      { code: "WORKER_FORBIDDEN" },
    );
  } finally {
    console.error = origError;
    console.warn = origWarn;
    console.info = origInfo;
    console.log = origLog;
  }

  const combined = [...logs, ...bodies].join("\n");
  assert.equal(combined.includes(SECRET_CCCD_1), false, "Must NEVER log or return raw CCCD 1");
  assert.equal(combined.includes(SECRET_CCCD_2), false, "Must NEVER log or return raw CCCD 2");
  assert.equal(logs.join("\n").includes(WORKER_INITIAL_PASSWORD), false, "Must NEVER log initial password");
  assert.equal(combined.includes(SECRET_RESET_PW), false, "Must NEVER log or return reset password");
  assert.equal(combined.includes(SECRET_LOGIN_CODE), false, "Must NEVER log or return internal_login_code");
});

test("7. Two-phase password reset prevents delayed replay overwrite & episode detail fails closed on leaked Phase 1 out-of-scope fields", async () => {
  const intentsByKey = new Map();
  let version = 3;
  let lastAuthPassword = null;
  let resetAuthCalls = 0;
  let invalidateCalls = 0;
  let finalizeCalls = [];

  const statefulRepo = makeStubRepo({
    beginPasswordResetAdmin: async (input) => {
      const prior = intentsByKey.get(input.idempotency_key);
      if (prior) {
        if (prior.state === "APPLIED") {
          return {
            ok: true,
            data: {
              ok: true,
              mode: "ALREADY_APPLIED",
              replayed: true,
              intent_id: prior.intent_id,
              intent_token: prior.intent_token,
              worker_account_id: input.worker_account_id,
              app_user_id: UUID_WORKER_APP,
              auth_subject: UUID_WORKER_AUTH,
              cccd_masked: "********0123",
              cccd_last4: "0123",
              account_state: "ACTIVE",
              session_revoked_before: prior.snapshot.session_revoked_before,
              version: prior.snapshot.version,
            },
          };
        }
        return { ok: false, code: "WORKER_PROVISION_INDETERMINATE" };
      }
      const intentId =
        input.idempotency_key === "idem-r1" ? UUID_INTENT : "12121212-1212-4121-8121-121212121212";
      const intentToken =
        input.idempotency_key === "idem-r1" ? UUID_TOKEN : "34343434-3434-4343-8343-343434343434";
      intentsByKey.set(input.idempotency_key, {
        intent_id: intentId,
        intent_token: intentToken,
        state: "IN_FLIGHT",
        snapshot: null,
      });
      return {
        ok: true,
        data: {
          ok: true,
          mode: "RESET_AUTH",
          replayed: false,
          intent_id: intentId,
          intent_token: intentToken,
          worker_account_id: input.worker_account_id,
          app_user_id: UUID_WORKER_APP,
          auth_subject: UUID_WORKER_AUTH,
          cccd_masked: "********0123",
          cccd_last4: "0123",
          account_state: "ACTIVE",
          session_revoked_before: "2026-12-01T09:00:00.000Z",
          version,
        },
      };
    },
    finalizePasswordResetAdmin: async (input) => {
      finalizeCalls.push({ key: input.idempotency_key, outcome: input.outcome });
      const rec = intentsByKey.get(input.idempotency_key);
      rec.state = input.outcome;
      if (input.outcome === "APPLIED") {
        version += 1;
      }
      rec.snapshot = {
        session_revoked_before: `2026-12-01T09:0${version}:00.000Z`,
        version,
      };
      return {
        ok: true,
        data: {
          ok: true,
          outcome: input.outcome,
          intent_id: input.intent_id,
          worker_account_id: input.worker_account_id,
          app_user_id: UUID_WORKER_APP,
          auth_subject: UUID_WORKER_AUTH,
          cccd_masked: "********0123",
          cccd_last4: "0123",
          account_state: "ACTIVE",
          session_revoked_before: rec.snapshot.session_revoked_before,
          version: rec.snapshot.version,
        },
      };
    },
  });

  const deps = {
    resolveSession: makeOperatorSession(),
    repository: statefulRepo,
    auth: makeStubAuth({
      resetAuthPassword: async (args) => {
        resetAuthCalls += 1;
        lastAuthPassword = args.password;
        if (args.password === "WeakFail#1") {
          return { kind: "failure", code: "weak_password" };
        }
        if (args.password === "UnknownErr#1") {
          return { kind: "unknown" };
        }
        return { kind: "applied" };
      },
      invalidateAuthSessions: async () => {
        invalidateCalls += 1;
        return { kind: "applied" };
      },
    }),
  };

  // Reset #1
  const r1 = await handleAdminResetWorkerPassword(
    jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/reset-password`, "POST", {
      new_password: "PassFirst#111",
      new_password_confirm: "PassFirst#111",
      reason: "Reset #1",
      idempotency_key: "idem-r1",
    }),
    UUID_WORKER_ACCOUNT,
    "true",
    deps,
  );
  assert.equal(r1.status, 200);
  const r1Json = await r1.json();
  assert.equal(r1Json.reset.version, 4);
  assert.equal(r1Json.replayed, undefined);

  // Reset #2 sets newer password
  const r2 = await handleAdminResetWorkerPassword(
    jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/reset-password`, "POST", {
      new_password: "PassSecond#222",
      new_password_confirm: "PassSecond#222",
      reason: "Reset #2",
      idempotency_key: "idem-r2",
    }),
    UUID_WORKER_ACCOUNT,
    "true",
    deps,
  );
  assert.equal(r2.status, 200);
  const r2Json = await r2.json();
  assert.equal(r2Json.reset.version, 5);
  assert.equal(resetAuthCalls, 2);
  assert.equal(invalidateCalls, 2);
  assert.equal(lastAuthPassword, "PassSecond#222");

  // Delayed replay of Reset #1 returns cached result WITHOUT calling Auth or overwriting PassSecond#222!
  const r1Replay = await handleAdminResetWorkerPassword(
    jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/reset-password`, "POST", {
      new_password: "PassFirst#111",
      new_password_confirm: "PassFirst#111",
      reason: "Reset #1",
      idempotency_key: "idem-r1",
    }),
    UUID_WORKER_ACCOUNT,
    "true",
    deps,
  );
  assert.equal(r1Replay.status, 200);
  const r1ReplayJson = await r1Replay.json();
  assert.equal(r1ReplayJson.ok, true);
  assert.equal(r1ReplayJson.replayed, true);
  assert.equal(r1ReplayJson.reset.version, 4);
  assert.equal(resetAuthCalls, 2, "Replay must NEVER re-call resetAuthPassword");
  assert.equal(invalidateCalls, 2, "Replay must NEVER re-call invalidateAuthSessions");
  assert.equal(lastAuthPassword, "PassSecond#222", "Newer password must remain intact");

  // Auth deterministic failure -> finalize(FAILED) -> 400
  const rFail = await handleAdminResetWorkerPassword(
    jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/reset-password`, "POST", {
      new_password: "WeakFail#1",
      new_password_confirm: "WeakFail#1",
      reason: "Reset weak",
      idempotency_key: "idem-r-fail",
    }),
    UUID_WORKER_ACCOUNT,
    "true",
    deps,
  );
  assert.equal(rFail.status, 400);
  assert.equal(finalizeCalls.at(-1)?.outcome, "FAILED");

  // Auth unknown -> finalize(INDETERMINATE) -> 409
  const rIndet = await handleAdminResetWorkerPassword(
    jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/reset-password`, "POST", {
      new_password: "UnknownErr#1",
      new_password_confirm: "UnknownErr#1",
      reason: "Reset unknown",
      idempotency_key: "idem-r-indet",
    }),
    UUID_WORKER_ACCOUNT,
    "true",
    deps,
  );
  assert.equal(rIndet.status, 409);
  assert.equal(finalizeCalls.at(-1)?.outcome, "INDETERMINATE");

  // Fail-closed episode detail projection rejects any leaked payment / documents / phone / address / leave_reason_text
  const cleanDetail = (await statefulRepo.getPortalEpisodeDetail({
    auth_subject: UUID_WORKER_AUTH,
    app_user_id: UUID_WORKER_APP,
    entry_id: UUID_ENTRY,
  })).data;
  assert.notEqual(projectWorkerPortalEpisodeDetail(cleanDetail), null);
  assert.equal(projectWorkerPortalEpisodeDetail({ ...cleanDetail, payment: null }), null);
  assert.equal(projectWorkerPortalEpisodeDetail({ ...cleanDetail, documents: [] }), null);
  assert.equal(projectWorkerPortalEpisodeDetail({ ...cleanDetail, phone: "0900000123" }), null);
  assert.equal(projectWorkerPortalEpisodeDetail({ ...cleanDetail, address: "Raw Street" }), null);
  assert.equal(projectWorkerPortalEpisodeDetail({ ...cleanDetail, notes: "Internal note" }), null);
  assert.equal(projectWorkerPortalEpisodeDetail({ ...cleanDetail, internal_notes: "Internal note" }), null);
  assert.equal(projectWorkerPortalEpisodeDetail({ ...cleanDetail, leave_reason_text: "Resign reason" }), null);
  assert.equal(
    projectWorkerPortalEpisodeDetail({
      ...cleanDetail,
      employment_status_history: [
        { ...cleanDetail.employment_status_history[0], leave_reason_text: "Secret reason" },
      ],
    }),
    null,
  );
});

test("8. Per-account INDETERMINATE password-reset lock blocks competing keys until Auth provenance proves applied, never leaking tokens", async () => {
  const intentsByKey = new Map();
  let indetIntent = null;
  let version = 7;
  let authAppliedToken = null;
  let resetAuthCalls = 0;
  let invalidateCalls = 0;
  let authUnknownOnce = true;

  const repo = makeStubRepo({
    beginPasswordResetAdmin: async (input) => {
      if (indetIntent) {
        return {
          ok: false,
          code: "WORKER_PROVISION_INDETERMINATE",
          pending_reset: { ...indetIntent },
        };
      }
      const existing = intentsByKey.get(input.idempotency_key);
      if (existing?.state === "APPLIED") {
        return {
          ok: true,
          data: {
            ok: true,
            mode: "ALREADY_APPLIED",
            replayed: true,
            intent_id: existing.intent_id,
            intent_token: existing.intent_token,
            worker_account_id: input.worker_account_id,
            app_user_id: UUID_WORKER_APP,
            auth_subject: UUID_WORKER_AUTH,
            cccd_masked: "********0123",
            cccd_last4: "0123",
            account_state: "ACTIVE",
            session_revoked_before: existing.session_revoked_before,
            version: existing.version,
          },
        };
      }
      const intentId =
        input.idempotency_key === "idem-indet-1" ? UUID_INTENT : "56565656-5656-4565-8565-565656565656";
      const intentToken =
        input.idempotency_key === "idem-indet-1" ? UUID_TOKEN : "78787878-7878-4787-8787-787878787878";
      intentsByKey.set(input.idempotency_key, {
        intent_id: intentId,
        intent_token: intentToken,
        idempotency_key: input.idempotency_key,
        auth_subject: UUID_WORKER_AUTH,
        state: "IN_FLIGHT",
        version,
        session_revoked_before: "2026-12-01T10:00:00.000Z",
      });
      return {
        ok: true,
        data: {
          ok: true,
          mode: "RESET_AUTH",
          replayed: false,
          intent_id: intentId,
          intent_token: intentToken,
          worker_account_id: input.worker_account_id,
          app_user_id: UUID_WORKER_APP,
          auth_subject: UUID_WORKER_AUTH,
          cccd_masked: "********0123",
          cccd_last4: "0123",
          account_state: "ACTIVE",
          session_revoked_before: "2026-12-01T10:00:00.000Z",
          version,
        },
      };
    },
    finalizePasswordResetAdmin: async (input) => {
      const rec = intentsByKey.get(input.idempotency_key);
      rec.state = input.outcome;
      if (input.outcome === "INDETERMINATE") {
        indetIntent = {
          intent_id: rec.intent_id,
          intent_token: rec.intent_token,
          idempotency_key: rec.idempotency_key,
          auth_subject: rec.auth_subject,
        };
      } else {
        if (indetIntent?.intent_id === rec.intent_id) {
          indetIntent = null;
        }
        if (input.outcome === "APPLIED") {
          version += 1;
          rec.version = version;
          rec.session_revoked_before = `2026-12-01T10:0${version}:00.000Z`;
        }
      }
      return {
        ok: true,
        data: {
          ok: true,
          outcome: input.outcome,
          intent_id: input.intent_id,
          worker_account_id: input.worker_account_id,
          app_user_id: UUID_WORKER_APP,
          auth_subject: UUID_WORKER_AUTH,
          cccd_masked: "********0123",
          cccd_last4: "0123",
          account_state: "ACTIVE",
          session_revoked_before: rec.session_revoked_before,
          version: rec.version,
        },
      };
    },
  });

  const deps = {
    resolveSession: makeOperatorSession(),
    repository: repo,
    auth: makeStubAuth({
      resetAuthPassword: async (args) => {
        resetAuthCalls += 1;
        if (authUnknownOnce) {
          authUnknownOnce = false;
          return { kind: "unknown" };
        }
        authAppliedToken = args.reset_intent_token ?? null;
        return { kind: "applied" };
      },
      readWorkerPasswordResetToken: async ({ intent_token }) =>
        authAppliedToken && authAppliedToken === intent_token ? { kind: "applied" } : { kind: "not_applied" },
      invalidateAuthSessions: async () => {
        invalidateCalls += 1;
        return { kind: "applied" };
      },
    }),
  };

  // 1) Initial reset loses Auth response -> stored as INDETERMINATE -> 409
  const firstIndet = await handleAdminResetWorkerPassword(
    jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/reset-password`, "POST", {
      new_password: "LockFirst#111",
      new_password_confirm: "LockFirst#111",
      reason: "Timeout",
      idempotency_key: "idem-indet-1",
    }),
    UUID_WORKER_ACCOUNT,
    "true",
    deps,
  );
  assert.equal(firstIndet.status, 409);
  assert.equal(resetAuthCalls, 1);

  // 2) Different idempotency key while Auth provenance hasn't proved applied -> blocked 409, no Auth call, no token leak!
  const blockedRes = await handleAdminResetWorkerPassword(
    jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/reset-password`, "POST", {
      new_password: "LockSecond#222",
      new_password_confirm: "LockSecond#222",
      reason: "Competing reset",
      idempotency_key: "idem-indet-2",
    }),
    UUID_WORKER_ACCOUNT,
    "true",
    deps,
  );
  assert.equal(blockedRes.status, 409);
  const blockedText = await blockedRes.text();
  assert.deepEqual(JSON.parse(blockedText), { ok: false, code: "WORKER_PROVISION_INDETERMINATE" });
  assert.equal(blockedText.includes(UUID_TOKEN), false, "intent_token must never leak");
  assert.equal(blockedText.includes(UUID_INTENT), false, "intent_id must never leak");
  assert.equal(blockedText.includes(UUID_WORKER_AUTH), false, "auth_subject must never leak");
  assert.equal(resetAuthCalls, 1, "Must NOT issue a second Auth write while INDETERMINATE");

  // 3) Simulate late Auth completion of token #1; sending a new reset reconciles #1 -> APPLIED, invalidates sessions,
  //    then executes #2 cleanly with new intent_token!
  authAppliedToken = UUID_TOKEN;
  const reconciledAndApplied = await handleAdminResetWorkerPassword(
    jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/reset-password`, "POST", {
      new_password: "LockSecond#222",
      new_password_confirm: "LockSecond#222",
      reason: "After late auth completion",
      idempotency_key: "idem-indet-2",
    }),
    UUID_WORKER_ACCOUNT,
    "true",
    deps,
  );
  assert.equal(reconciledAndApplied.status, 200);
  const finalJson = await reconciledAndApplied.json();
  assert.equal(finalJson.ok, true);
  assert.equal(finalJson.reset.version, 9);
  assert.equal(resetAuthCalls, 2);
  assert.equal(invalidateCalls, 2, "Both reconciled #1 and applied #2 revoke sessions");
  assert.equal(authAppliedToken, "78787878-7878-4787-8787-787878787878");
});

test("9. R3 root-profile worker account status, provisioning API, repository RPCs, and timeout/ALREADY_ACTIVE idempotency", async () => {
  const UUID_WORKER_PROFILE = "90000000-0000-4000-8000-000000000901";

  // 9a. Feature flag off -> 404; invalid workerId -> 400; worker session -> 403; CSRF -> 403
  const flagOff = await handleGetProfileWorkerAccountStatus(
    jsonReq(`/api/direct-entry/worker-profiles/${UUID_WORKER_PROFILE}/worker-account`),
    UUID_WORKER_PROFILE,
    "false",
    { resolveSession: makeOperatorSession(), repository: makeStubRepo() },
  );
  assert.equal(flagOff.status, 404);

  const badId = await handleGetProfileWorkerAccountStatus(
    jsonReq(`/api/direct-entry/worker-profiles/not-a-uuid/worker-account`),
    "not-a-uuid",
    "true",
    { resolveSession: makeOperatorSession(), repository: makeStubRepo() },
  );
  assert.equal(badId.status, 400);

  const workerForbidden = await handleGetProfileWorkerAccountStatus(
    jsonReq(`/api/direct-entry/worker-profiles/${UUID_WORKER_PROFILE}/worker-account`),
    UUID_WORKER_PROFILE,
    "true",
    { resolveSession: makeWorkerSession(), repository: makeStubRepo() },
  );
  assert.equal(workerForbidden.status, 403);

  const csrfRejected = await handleProvisionProfileWorkerAccount(
    jsonReq(
      `/api/direct-entry/worker-profiles/${UUID_WORKER_PROFILE}/worker-account/provision`,
      "POST",
      { expected_profile_version: 2, idempotency_key: "root-csrf" },
      { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
    ),
    UUID_WORKER_PROFILE,
    "true",
    { resolveSession: makeOperatorSession(), repository: makeStubRepo(), auth: makeStubAuth() },
  );
  assert.equal(csrfRejected.status, 403);

  const badHeader = await handleProvisionProfileWorkerAccount(
    jsonReq(
      `/api/direct-entry/worker-profiles/${UUID_WORKER_PROFILE}/worker-account/provision`,
      "POST",
      { expected_profile_version: 2, idempotency_key: "root-hdr" },
      { "x-worker-account-id": UUID_WORKER_ACCOUNT },
    ),
    UUID_WORKER_PROFILE,
    "true",
    { resolveSession: makeOperatorSession(), repository: makeStubRepo(), auth: makeStubAuth() },
  );
  assert.equal(badHeader.status, 400);

  const idempMismatch = await handleProvisionProfileWorkerAccount(
    jsonReq(
      `/api/direct-entry/worker-profiles/${UUID_WORKER_PROFILE}/worker-account/provision`,
      "POST",
      { expected_profile_version: 2, idempotency_key: "root-idem-1" },
      { "Idempotency-Key": "root-idem-other" },
    ),
    UUID_WORKER_PROFILE,
    "true",
    { resolveSession: makeOperatorSession(), repository: makeStubRepo(), auth: makeStubAuth() },
  );
  assert.equal(idempMismatch.status, 400);

  // 9b. GET profile status (0 episodes)
  const getOk = await handleGetProfileWorkerAccountStatus(
    jsonReq(`/api/direct-entry/worker-profiles/${UUID_WORKER_PROFILE}/worker-account`),
    UUID_WORKER_PROFILE,
    "true",
    { resolveSession: makeOperatorSession(), repository: makeStubRepo() },
  );
  assert.equal(getOk.status, 200);
  assertSecurityHeaders(getOk);
  const getJson = await getOk.json();
  assert.equal(getJson.status.worker_code, "NLD-0003433");
  assert.equal(getJson.status.eligible_episode_count, 0);

  // 9c. POST root-profile provision (PROVISION_AUTH) -> creates Auth with WORKER_INITIAL_PASSWORD & never leaks login code
  let createdLoginId = null;
  let createdPw = null;
  const provOk = await handleProvisionProfileWorkerAccount(
    jsonReq(
      `/api/direct-entry/worker-profiles/${UUID_WORKER_PROFILE}/worker-account/provision`,
      "POST",
      { expected_profile_version: 2, reason: "Cấp từ hồ sơ gốc", idempotency_key: "root-prov-1" },
    ),
    UUID_WORKER_PROFILE,
    "true",
    {
      resolveSession: makeOperatorSession(),
      repository: makeStubRepo(),
      auth: makeStubAuth({
        createAuthAccount: async (input) => {
          createdLoginId = input.login_id;
          createdPw = input.password;
          return { kind: "created", auth_subject: UUID_WORKER_AUTH };
        },
      }),
    },
  );
  assert.equal(provOk.status, 200);
  assertSecurityHeaders(provOk);
  assert.equal(createdLoginId, SECRET_LOGIN_CODE);
  assert.equal(createdPw, DEFAULT_WORKER_INITIAL_PASSWORD);
  const provJson = await provOk.json();
  assert.equal(provJson.provision.mode, "PROVISION_AUTH");
  assert.equal(provJson.provision.initial_password, "hrp12345");
  assert.equal(provJson.provision.worker_id, UUID_WORKER_PROFILE);
  assert.equal(provJson.provision.entry_id, null);
  assert.equal(provJson.provision.link_id, null);
  assert.equal("internal_login_code" in provJson.provision, false);

  // 9d. ALREADY_ACTIVE on root profile (link_id: null, auto_links_created_count: 2) skips Auth & finalize
  let activeAuthCalls = 0;
  let activeFinalizeCalls = 0;
  const activeRes = await provisionWorkerProfileAccount(
    {
      auth_subject: UUID_ADMIN_AUTH,
      actor_app_user_id: UUID_ADMIN_APP,
      worker_id: UUID_WORKER_PROFILE,
      expected_profile_version: 2,
      reason: "Retry",
      idempotency_key: "root-active-1",
    },
    {
      repository: makeStubRepo({
        provisionProfileBegin: async () => ({
          ok: true,
          data: {
            mode: "ALREADY_ACTIVE",
            internal_login_code: SECRET_LOGIN_CODE,
            auth_email: `${SECRET_LOGIN_CODE}@hrpartner.vn`,
            intent_id: UUID_INTENT,
            intent_token: null,
            worker_account_id: UUID_WORKER_ACCOUNT,
            worker_id: UUID_WORKER_PROFILE,
            worker_code: "NLD-0003433",
            profile_version: 2,
            identity_status: "VERIFIED",
            app_user_id: UUID_WORKER_APP,
            link_id: null,
            cccd_masked: "********0123",
            cccd_last4: "0123",
            display_name: "Nguyễn Văn An",
            account_state: "ACTIVE",
            auto_links_created_count: 2,
            resumed: false,
          },
        }),
        provisionProfileFinalize: async () => {
          activeFinalizeCalls += 1;
          throw new Error("must not finalize");
        },
      }),
      auth: makeStubAuth({
        createAuthAccount: async () => {
          activeAuthCalls += 1;
          return { kind: "created", auth_subject: UUID_WORKER_AUTH };
        },
      }),
    },
  );
  assert.equal(activeRes.ok, true);
  if (activeRes.ok) {
    assert.equal(activeRes.provision.mode, "ALREADY_ACTIVE");
    assert.equal(activeRes.provision.link_id, null);
    assert.equal(activeRes.provision.auto_links_created_count, 2);
  }
  assert.equal(activeAuthCalls, 0);
  assert.equal(activeFinalizeCalls, 0);

  // 9e. Timeout retry convergence on provisionProfileFinalize (revision_id: null, resumed: true)
  const rpcCalls = [];
  const repo = createWorkerPortalRepository(async (name, args) => {
    rpcCalls.push({ name, args });
    if (name === "worker_account_get_profile_status") {
      return {
        data: {
          worker_id: UUID_WORKER_PROFILE,
          worker_code: "NLD-0003433",
          profile_version: 2,
          identity_status: "VERIFIED",
          display_name: "Nguyễn Văn An",
          cccd_masked: "********0123",
          cccd_last4: "0123",
          cccd_valid: true,
          ui_state: "NOT_CREATED",
          can_provision: true,
          account_linked: false,
          reconciliation_reasons: [],
          eligible_episode_count: 0,
          verified_episode_count: 0,
          existing_account: null,
        },
        error: null,
      };
    }
    if (name === "worker_account_provision_profile_begin") {
      return {
        data: {
          mode: "PROVISION_AUTH",
          internal_login_code: SECRET_LOGIN_CODE,
          auth_email: `${SECRET_LOGIN_CODE}@hrpartner.vn`,
          intent_id: UUID_INTENT,
          intent_token: UUID_TOKEN,
          worker_account_id: UUID_WORKER_ACCOUNT,
          worker_id: UUID_WORKER_PROFILE,
          worker_code: "NLD-0003433",
          profile_version: 2,
          identity_status: "VERIFIED",
          app_user_id: null,
          cccd_masked: "********0123",
          cccd_last4: "0123",
          display_name: "Nguyễn Văn An",
          account_state: "PROVISIONING",
          resumed: true,
        },
        error: null,
      };
    }
    if (name === "worker_account_provision_profile_finalize") {
      return {
        data: {
          worker_account_id: UUID_WORKER_ACCOUNT,
          worker_id: UUID_WORKER_PROFILE,
          worker_code: "NLD-0003433",
          profile_version: 2,
          identity_status: "VERIFIED",
          app_user_id: UUID_WORKER_APP,
          auth_subject: UUID_WORKER_AUTH,
          cccd_masked: "********0123",
          cccd_last4: "0123",
          display_name: "Nguyễn Văn An",
          account_state: "ACTIVE",
          must_change_password: false,
          activated_at: "2026-12-07T08:00:00.000Z",
          version: 2,
          revision_id: null,
          intent_id: UUID_INTENT,
          auto_links_created_count: 1,
          resumed: true,
        },
        error: null,
      };
    }
    return { data: null, error: { code: "P0002", message: "UNKNOWN" } };
  });

  const statusViaRepo = await repo.getProfileWorkerAccountStatus({
    auth_subject: UUID_ADMIN_AUTH,
    actor_app_user_id: UUID_ADMIN_APP,
    worker_id: UUID_WORKER_PROFILE,
  });
  assert.equal(statusViaRepo.ok, true);

  const resumedViaSaga = await provisionWorkerProfileAccount(
    {
      auth_subject: UUID_ADMIN_AUTH,
      actor_app_user_id: UUID_ADMIN_APP,
      worker_id: UUID_WORKER_PROFILE,
      expected_profile_version: 2,
      reason: "Timeout retry",
      idempotency_key: "root-resume-1",
    },
    {
      repository: repo,
      auth: makeStubAuth({
        findAuthUserByLoginId: async () => ({ kind: "match", auth_subject: UUID_WORKER_AUTH }),
      }),
    },
  );
  assert.equal(resumedViaSaga.ok, true);
  if (resumedViaSaga.ok) {
    assert.equal(resumedViaSaga.provision.resumed, true);
    assert.equal(resumedViaSaga.provision.auto_links_created_count, 1);
  }
  assert.deepEqual(
    rpcCalls.map((c) => c.name),
    [
      "worker_account_get_profile_status",
      "worker_account_provision_profile_begin",
      "worker_account_provision_profile_finalize",
    ],
  );
});

test("Worker default initial password (hrp12345), optional custom username on provision, and PATCH username admin API", async () => {
  const createdPasswords = [];
  for (let i = 0; i < 2; i += 1) {
    const out = await provisionWorkerAccount(
      {
        auth_subject: UUID_ADMIN_AUTH,
        actor_app_user_id: UUID_ADMIN_APP,
        entry_id: UUID_ENTRY,
        expected_entry_version: 2,
        reason: null,
        idempotency_key: `idem-default-pw-worker-${i}`,
      },
      {
        repository: makeStubRepo(),
        auth: makeStubAuth({
          createAuthAccount: async ({ password }) => {
            createdPasswords.push(password);
            return { kind: "created", auth_subject: UUID_WORKER_AUTH };
          },
        }),
      },
    );
    assert.equal(out.ok, true);
    assert.equal(out.provision.initial_password, "hrp12345");
  }
  assert.deepEqual(createdPasswords, ["hrp12345", "hrp12345"]);

  // Custom generator override in tests still works
  const customOut = await provisionWorkerAccount(
    {
      auth_subject: UUID_ADMIN_AUTH,
      actor_app_user_id: UUID_ADMIN_APP,
      entry_id: UUID_ENTRY,
      expected_entry_version: 2,
      reason: null,
      idempotency_key: "idem-custom-gen",
    },
    {
      repository: makeStubRepo(),
      auth: makeStubAuth(),
      generateInitialPassword: () => "CustomOverride#99",
    },
  );
  assert.equal(customOut.ok, true);
  assert.equal(customOut.provision.initial_password, "CustomOverride#99");

  // Optional username on provision: pre-check failure (409 WORKER_USERNAME_TAKEN) aborts BEFORE createAuthAccount
  let authCreateCalled = 0;
  const takenRes = await handleProvisionEntryWorkerAccount(
    jsonReq(`/api/direct-entry/entries/${UUID_ENTRY}/worker-account/provision`, "POST", {
      expected_entry_version: 2,
      idempotency_key: "idem-prov-taken-u",
      username: "Nguyen.An_01",
    }),
    UUID_ENTRY,
    "true",
    {
      resolveSession: makeOperatorSession(),
      repository: makeStubRepo({
        checkUsernameAvailableAdmin: async () => ({ ok: false, code: "WORKER_USERNAME_TAKEN" }),
      }),
      auth: makeStubAuth({
        createAuthAccount: async () => {
          authCreateCalled += 1;
          return { kind: "created", auth_subject: UUID_WORKER_AUTH };
        },
      }),
    },
  );
  assert.equal(takenRes.status, 409);
  assert.equal((await takenRes.json()).code, "WORKER_USERNAME_TAKEN");
  assert.equal(authCreateCalled, 0);

  // Invalid username rejected 400 before RPC/Auth
  for (const badUsername of ["ab", "nguyễn.an", "has space", "001095001234", "nld_abc", "__system_vendor__"]) {
    const badRes = await handleProvisionEntryWorkerAccount(
      jsonReq(`/api/direct-entry/entries/${UUID_ENTRY}/worker-account/provision`, "POST", {
        expected_entry_version: 2,
        idempotency_key: "idem-prov-bad-u",
        username: badUsername,
      }),
      UUID_ENTRY,
      "true",
      {
        resolveSession: makeOperatorSession(),
        repository: makeStubRepo(),
        auth: makeStubAuth(),
      },
    );
    assert.equal(badRes.status, 400, `expected 400 for "${badUsername}"`);
    assert.equal((await badRes.json()).code, "WORKER_USERNAME_INVALID");
  }

  // Valid custom username succeeds on provision and returns normalized login_username + initial_password
  let setUsernameCalledWith = null;
  const provWithUserRes = await handleProvisionEntryWorkerAccount(
    jsonReq(`/api/direct-entry/entries/${UUID_ENTRY}/worker-account/provision`, "POST", {
      expected_entry_version: 2,
      idempotency_key: "idem-prov-good-u",
      username: "  Nguyen.An_01  ",
    }),
    UUID_ENTRY,
    "true",
    {
      resolveSession: makeOperatorSession(),
      repository: makeStubRepo({
        setUsernameAdmin: async (input) => {
          setUsernameCalledWith = input;
          return {
            ok: true,
            data: { worker_account_id: input.worker_account_id, login_username: input.username },
          };
        },
      }),
      auth: makeStubAuth(),
    },
  );
  assert.equal(provWithUserRes.status, 200);
  const provWithUserJson = await provWithUserRes.json();
  assert.equal(provWithUserJson.provision.login_username, "nguyen.an_01");
  assert.equal(provWithUserJson.provision.initial_password, "hrp12345");
  assert.equal(setUsernameCalledWith.username, "nguyen.an_01");

  // PATCH /api/admin/worker-accounts/[workerAccountId]/username: CSRF, validation, set, clear, RBAC
  const csrfRes = await handleAdminSetWorkerUsername(
    new Request(`https://app.example/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/username`, {
      method: "PATCH",
      headers: { Host: "app.example", "Content-Type": "application/json" },
      body: JSON.stringify({ username: "nguyen.an_01" }),
    }),
    UUID_WORKER_ACCOUNT,
    "true",
    { resolveSession: makeOperatorSession(), repository: makeStubRepo() },
  );
  assert.equal(csrfRes.status, 403);

  const patchOk = await handleAdminSetWorkerUsername(
    jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/username`, "PATCH", {
      username: "  Tran.Binh-99 ",
    }),
    UUID_WORKER_ACCOUNT,
    "true",
    { resolveSession: makeOperatorSession(), repository: makeStubRepo() },
  );
  assert.equal(patchOk.status, 200);
  assert.deepEqual(await patchOk.json(), {
    ok: true,
    worker_account_id: UUID_WORKER_ACCOUNT,
    login_username: "tran.binh-99",
  });

  const patchClear = await handleAdminSetWorkerUsername(
    jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/username`, "PATCH", {
      username: "   ",
    }),
    UUID_WORKER_ACCOUNT,
    "true",
    { resolveSession: makeOperatorSession(), repository: makeStubRepo() },
  );
  assert.equal(patchClear.status, 200);
  assert.deepEqual(await patchClear.json(), {
    ok: true,
    worker_account_id: UUID_WORKER_ACCOUNT,
    login_username: null,
  });

  const patchForbidden = await handleAdminSetWorkerUsername(
    jsonReq(`/api/admin/worker-accounts/${UUID_WORKER_ACCOUNT}/username`, "PATCH", {
      username: "non.admin",
    }),
    UUID_WORKER_ACCOUNT,
    "true",
    {
      resolveSession: makeOperatorSession(),
      repository: makeStubRepo({
        setUsernameAdmin: async () => ({ ok: false, code: "DIRECT_ENTRY_FORBIDDEN" }),
      }),
    },
  );
  assert.equal(patchForbidden.status, 403);
});

test("10. Worker Portal Salary Advance History & Evidence Preview API (guards, schema parity, IDOR 404, R2 integrity, security headers)", async () => {
  const UUID_REQ = "1a2b3c4d-1111-4111-8111-000000000001";
  const UUID_UPLOAD = "2a2b3c4d-2222-4222-8222-000000000002";
  const STORAGE_KEY = `salary-advance/requests/${UUID_REQ}/evidence/${UUID_UPLOAD}`;
  // Minimal valid JPEG bytes (SOI + APP0 + EOI)
  const VALID_JPEG = Uint8Array.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
  ]);
  const VALID_SHA = createHash("sha256").update(VALID_JPEG).digest("hex");

  const rpcCalls = [];
  const rawListPayload = {
    worker_account_id: UUID_WORKER_ACCOUNT,
    page: 1,
    page_size: 25,
    total: 1,
    month: "2026-12",
    available_months: ["2026-12", "2026-11"],
    summary: {
      total_count: 4,
      approved_count: 3,
      approved_amount_vnd: "4500000",
      disbursed_count: 2,
      disbursed_amount_vnd: "3000000",
      pending_count: 1,
      this_month_amount_vnd: "3000000",
    },
    items: [
      {
        request_id: UUID_REQ,
        voucher_code: "UL-1A2B3C4D",
        worker_entry_id: UUID_ENTRY,
        employee_code: "NV001",
        project_id: "PROJ_A",
        project_name: "Dự án A",
        requested_amount_vnd: "1500000",
        payment_method: "CASH",
        request_state: "APPROVED",
        evidence_review_state: "REVIEWED",
        is_disbursed: true,
        disbursed_at: "2026-12-20T09:30:00.000000Z",
        decided_at: "2026-12-20T08:00:00.000000Z",
        created_at: "2026-12-20T07:15:00.000000Z",
        effective_date: "2026-12-20",
        // Extra internal note fields must be stripped by strict projection
        initial_content: "INTERNAL_SECRET_NOTE",
        decision_note: "INTERNAL_DECISION_NOTE",
        disbursed_note: "INTERNAL_DISBURSED_NOTE",
        evidence_review_note: "INTERNAL_REVIEW_NOTE",
        bill_storage_key: "salary-advance/disbursement-batches/secret",
        evidence_photos: [
          {
            version: 2,
            evidence_kind: "CASH_HANDOVER_PHOTO",
            mime_type: "image/jpeg",
            size_bytes: VALID_JPEG.byteLength,
            uploaded_at: "2026-12-20T09:20:00.000000Z",
            preview_url: `/api/worker/salary-advances/${UUID_REQ}/evidence/2/preview`,
          },
        ],
      },
    ],
  };

  let previewMode = "ok";
  const repo = createWorkerPortalRepository(async (name, args) => {
    rpcCalls.push({ name, args });
    if (name === "worker_portal_list_salary_advances") {
      return { data: rawListPayload, error: null };
    }
    if (name === "worker_portal_get_salary_advance_evidence_preview_context") {
      if (previewMode === "not_found") {
        return {
          data: null,
          error: { code: "P0002", message: "WORKER_NOT_FOUND" },
        };
      }
      return {
        data: {
          storage_key: STORAGE_KEY,
          mime_type: "image/jpeg",
          size_bytes: VALID_JPEG.byteLength,
          checksum_sha256: previewMode === "bad_checksum" ? "0".repeat(64) : VALID_SHA,
          evidence_version: 2,
          evidence_kind: "CASH_HANDOVER_PHOTO",
        },
        error: null,
      };
    }
    throw new Error(`Unexpected RPC: ${name}`);
  });

  const makeStorage = (mode = "found") => ({
    available: () => mode !== "unavailable",
    readFinalBounded: async () =>
      mode === "found"
        ? { kind: "found", bytes: VALID_JPEG }
        : { kind: "missing" },
  });

  // 10a. Feature flag off -> 404
  const flagOffList = await handleWorkerPortalListSalaryAdvances(
    jsonReq("/api/worker/salary-advances"),
    "false",
    { resolveSession: makeWorkerSession(), repository: repo },
  );
  assert.equal(flagOffList.status, 404);
  assert.equal(flagOffList.headers.get("cache-control"), "private, no-store");

  const flagOffPreview = await handleWorkerPortalPreviewSalaryAdvanceEvidence(
    jsonReq(`/api/worker/salary-advances/${UUID_REQ}/evidence/2/preview`),
    UUID_REQ,
    "2",
    "false",
    { resolveSession: makeWorkerSession(), repository: repo, storage: makeStorage() },
  );
  assert.equal(flagOffPreview.status, 404);

  // 10b. Disallowed authority header -> 400
  const badHeader = await handleWorkerPortalListSalaryAdvances(
    jsonReq("/api/worker/salary-advances", "GET", undefined, {
      "x-worker-account-id": UUID_WORKER_ACCOUNT,
    }),
    "true",
    { resolveSession: makeWorkerSession(), repository: repo },
  );
  assert.equal(badHeader.status, 400);
  assert.equal((await badHeader.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  // 10c. Unauthenticated -> 401; non-worker (operator) -> 403
  const unauth = await handleWorkerPortalListSalaryAdvances(
    jsonReq("/api/worker/salary-advances"),
    "true",
    {
      resolveSession: async () => ({
        actor: { ok: false, reason: "UNAUTHENTICATED" },
      }),
      repository: repo,
    },
  );
  assert.equal(unauth.status, 401);

  const nonWorker = await handleWorkerPortalListSalaryAdvances(
    jsonReq("/api/worker/salary-advances"),
    "true",
    { resolveSession: makeOperatorSession(), repository: repo },
  );
  assert.equal(nonWorker.status, 403);
  assert.equal((await nonWorker.json()).code, "WORKER_FORBIDDEN");

  // 10d. Invalid query params -> 400
  for (const qs of [
    "month=2026-13",
    "month=2026-00",
    "month=invalid",
    "page=0",
    "page=1001",
    "page_size=0",
    "page_size=101",
    "unknown=1",
    "month=2026-12&month=2026-11",
  ]) {
    const res = await handleWorkerPortalListSalaryAdvances(
      jsonReq(`/api/worker/salary-advances?${qs}`),
      "true",
      { resolveSession: makeWorkerSession(), repository: repo },
    );
    assert.equal(res.status, 400, `Expected 400 for query: ${qs}`);
  }

  // 10e. Disallowed authority query param -> 400 CLIENT_AUTHORITY_FIELD_FORBIDDEN
  const badQueryAuth = await handleWorkerPortalListSalaryAdvances(
    jsonReq(`/api/worker/salary-advances?worker_account_id=${UUID_WORKER_ACCOUNT}`),
    "true",
    { resolveSession: makeWorkerSession(), repository: repo },
  );
  assert.equal(badQueryAuth.status, 400);
  assert.equal((await badQueryAuth.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  // 10f. Valid list response with month=ALL -> p_month=null, strict schema parity, zero internal notes
  const allMonthRes = await handleWorkerPortalListSalaryAdvances(
    jsonReq("/api/worker/salary-advances?month=ALL&page=1&page_size=25"),
    "true",
    { resolveSession: makeWorkerSession(), repository: repo },
  );
  assert.equal(allMonthRes.status, 200);
  assert.equal(allMonthRes.headers.get("cache-control"), "private, no-store");
  assert.equal(allMonthRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(allMonthRes.headers.get("referrer-policy"), "no-referrer");
  const listText = await allMonthRes.text();
  assert.equal(listText.includes("INTERNAL_SECRET_NOTE"), false);
  assert.equal(listText.includes("INTERNAL_DECISION_NOTE"), false);
  assert.equal(listText.includes("INTERNAL_DISBURSED_NOTE"), false);
  assert.equal(listText.includes("INTERNAL_REVIEW_NOTE"), false);
  assert.equal(listText.includes("bill_storage_key"), false);
  const listJson = JSON.parse(listText);
  assert.equal(listJson.ok, true);
  assert.equal(listJson.worker_account_id, UUID_WORKER_ACCOUNT);
  assert.deepEqual(listJson.available_months, ["2026-12", "2026-11"]);
  assert.equal(listJson.summary.disbursed_amount_vnd, "3000000");
  assert.equal(listJson.items.length, 1);
  assert.equal(listJson.items[0].voucher_code, "UL-1A2B3C4D");
  assert.equal(
    listJson.items[0].evidence_photos[0].preview_url,
    `/api/worker/salary-advances/${UUID_REQ}/evidence/2/preview`,
  );
  assert.equal(rpcCalls.at(-1).name, "worker_portal_list_salary_advances");
  assert.equal(rpcCalls.at(-1).args.p_month, null);

  // 10g. Invalid requestId / version / query params on preview -> 400
  const badUuid = await handleWorkerPortalPreviewSalaryAdvanceEvidence(
    jsonReq("/api/worker/salary-advances/not-a-uuid/evidence/2/preview"),
    "not-a-uuid",
    "2",
    "true",
    { resolveSession: makeWorkerSession(), repository: repo, storage: makeStorage() },
  );
  assert.equal(badUuid.status, 400);

  for (const badVer of ["0", "-1", "1000001", "abc", "02"]) {
    const res = await handleWorkerPortalPreviewSalaryAdvanceEvidence(
      jsonReq(`/api/worker/salary-advances/${UUID_REQ}/evidence/${badVer}/preview`),
      UUID_REQ,
      badVer,
      "true",
      { resolveSession: makeWorkerSession(), repository: repo, storage: makeStorage() },
    );
    assert.equal(res.status, 400, `Expected 400 for version: ${badVer}`);
  }

  const previewWithQuery = await handleWorkerPortalPreviewSalaryAdvanceEvidence(
    jsonReq(`/api/worker/salary-advances/${UUID_REQ}/evidence/2/preview?foo=bar`),
    UUID_REQ,
    "2",
    "true",
    { resolveSession: makeWorkerSession(), repository: repo, storage: makeStorage() },
  );
  assert.equal(previewWithQuery.status, 400);

  // 10h. IDOR / non-owned / withdrawn / stale-cycle -> 404 NOT_FOUND
  previewMode = "not_found";
  const idorRes = await handleWorkerPortalPreviewSalaryAdvanceEvidence(
    jsonReq(`/api/worker/salary-advances/${UUID_REQ}/evidence/2/preview`),
    UUID_REQ,
    "2",
    "true",
    { resolveSession: makeWorkerSession(), repository: repo, storage: makeStorage() },
  );
  assert.equal(idorRes.status, 404);
  assert.equal((await idorRes.json()).code, "NOT_FOUND");

  // 10i. R2 missing object -> 503
  previewMode = "ok";
  const r2Missing = await handleWorkerPortalPreviewSalaryAdvanceEvidence(
    jsonReq(`/api/worker/salary-advances/${UUID_REQ}/evidence/2/preview`),
    UUID_REQ,
    "2",
    "true",
    { resolveSession: makeWorkerSession(), repository: repo, storage: makeStorage("missing") },
  );
  assert.equal(r2Missing.status, 503);

  // 10j. Checksum mismatch -> 503
  previewMode = "bad_checksum";
  const badSha = await handleWorkerPortalPreviewSalaryAdvanceEvidence(
    jsonReq(`/api/worker/salary-advances/${UUID_REQ}/evidence/2/preview`),
    UUID_REQ,
    "2",
    "true",
    { resolveSession: makeWorkerSession(), repository: repo, storage: makeStorage("found") },
  );
  assert.equal(badSha.status, 503);

  // 10k. Happy path binary inline image response with strict security headers
  previewMode = "ok";
  const imgRes = await handleWorkerPortalPreviewSalaryAdvanceEvidence(
    jsonReq(`/api/worker/salary-advances/${UUID_REQ}/evidence/2/preview`),
    UUID_REQ,
    "2",
    "true",
    { resolveSession: makeWorkerSession(), repository: repo, storage: makeStorage("found") },
  );
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get("content-type"), "image/jpeg");
  assert.equal(imgRes.headers.get("content-disposition"), "inline");
  assert.equal(imgRes.headers.get("cache-control"), "private, no-store");
  assert.equal(imgRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(imgRes.headers.get("referrer-policy"), "no-referrer");
  assert.equal(imgRes.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  const returnedBytes = new Uint8Array(await imgRes.arrayBuffer());
  assert.deepEqual(returnedBytes, VALID_JPEG);

  // 10l. Direct projector rejects tampered preview_url
  const tampered = structuredClone(rawListPayload);
  tampered.items[0].evidence_photos[0].preview_url = "/api/salary-advance/evil";
  assert.equal(projectWorkerPortalSalaryAdvanceList(tampered), null);
  assert.equal(
    projectWorkerPortalSalaryAdvanceEvidencePreviewContext({
      storage_key: STORAGE_KEY,
      mime_type: "image/svg+xml",
      size_bytes: 123,
      checksum_sha256: VALID_SHA,
      evidence_version: 2,
      evidence_kind: "CASH_HANDOVER_PHOTO",
    }),
    null,
  );
});

test("11. Worker Portal Salary Advances migration static safety checks (LF, zero 40001, ACL, search_path)", () => {
  const migrationPath = path.resolve(
    "supabase/migrations/20261226213000_worker_portal_salary_advances.sql",
  );
  const raw = fs.readFileSync(migrationPath);
  assert.equal(raw.includes(0x0d), false, "Migration must use strict LF (0 CR bytes)");
  const sql = raw.toString("utf8");
  assert.doesNotMatch(sql, /errcode\s*=\s*'40001'/i, "Migration must NEVER use errcode = '40001'");
  assert.match(sql, /public\.worker_portal_list_salary_advances\(/);
  assert.match(sql, /public\.worker_portal_get_salary_advance_evidence_preview_context\(/);
  assert.match(sql, /security definer/i);
  assert.match(sql, /set search_path = pg_catalog, public/i);
  assert.match(sql, /revoke all on function public\.worker_portal_list_salary_advances\(uuid, uuid, text, integer, integer\)\s+from public, anon, authenticated, service_role;/i);
  assert.match(sql, /grant execute on function public\.worker_portal_list_salary_advances\(uuid, uuid, text, integer, integer\)\s+to service_role;/i);
  assert.match(sql, /revoke all on function public\.worker_portal_get_salary_advance_evidence_preview_context\(uuid, uuid, uuid, integer\)\s+from public, anon, authenticated, service_role;/i);
  assert.match(sql, /grant execute on function public\.worker_portal_get_salary_advance_evidence_preview_context\(uuid, uuid, uuid, integer\)\s+to service_role;/i);
  assert.doesNotMatch(sql, /initial_content|decision_note|disbursed_note|evidence_review_note|bill_storage_key/i);
  assert.match(sql, /r\.request_state\s*<>\s*'WITHDRAWN'/i);
  assert.match(sql, /EVIDENCE_RETAKE_REQUESTED/);
  assert.match(sql, /raise exception 'WORKER_NOT_FOUND' using errcode = 'P0002'/i);
});
