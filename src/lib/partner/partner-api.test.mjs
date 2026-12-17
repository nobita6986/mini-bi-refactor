/**
 * Partner Accounts & Vendor Portal — API, Auth, Session, Isolation & Provisioning Suite.
 *
 * Pure ESM (`node --conditions=react-server --test src/lib/partner/partner-api.test.mjs`).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { getAttendanceTime } from "../attendance/attendance-api.ts";
import { parseResetPassword } from "../admin/account-operation-contract.ts";
import {
  createAuthLoginResponse,
  createAuthSessionResponse,
} from "../auth/auth-session-core.ts";
import { createChangePasswordResponse } from "../auth/change-password-core.ts";
import { resolveDirectEntrySession } from "../auth/direct-entry-session-core.ts";
import { resolveActor } from "../auth/direct-entry-v2.ts";
import {
  handleAdminBulletinList,
  handleBulletinMobileFeed,
} from "../bulletins/api.ts";
import { createDirectEntrySessionResponse } from "../direct-entry/session-bootstrap.ts";
import {
  handleGetApprovalInbox,
  handleGetMyLeaveSummary,
} from "../leave/leave-api.ts";
import {
  handleRecruitmentPostContext,
  handleRecruitmentPostList,
} from "../recruitment-posts/api.ts";
import {
  handleGetSalaryAdvanceContext,
  handleGetSalaryAdvanceRequests,
} from "../salary-advance/salary-advance-api.ts";
import {
  handleGetProjectAccountantsAdmin,
  handleGetVendorFinanceContext,
  handleGetVendorFinanceVendors,
} from "../vendor-finance/vendor-finance-api.ts";
import { listMyWorkReportObligations } from "../work-reports/submission-api.ts";
import {
  handleActivatePartner,
  handleAdminPartnerConflicts,
  handleAdminProvisionPartner,
  handleAdminResetPartnerPassword,
  handleAdminRotatePartnerActivationCode,
  handleGetPartnerProfile,
  handleGetPartnerRecruitmentSummary,
  handleGetPartnerWorkers,
  handlePatchPartnerProfile,
} from "./api.ts";
import {
  FORBIDDEN_INITIAL_PARTNER_PASSWORD as PARTNER_INITIAL_PASSWORD,
  parsePartnerProfilePatchBody,
  projectPartnerProfile,
} from "./contract.ts";
import {
  generateInitialAccountPassword,
  provisionPartnerAccount,
} from "./provisioning.ts";

const UUID_ADMIN_AUTH = "11111111-1111-4111-8111-111111111111";
const UUID_ADMIN_APP = "22222222-2222-4222-8222-222222222222";
const UUID_VENDOR_AUTH = "33333333-3333-4333-8333-333333333333";
const UUID_VENDOR_APP = "44444444-4444-4444-8444-444444444444";
const UUID_VENDOR_PA = "55555555-5555-4555-8555-555555555555";
const UUID_CTV_AUTH = "66666666-6666-4666-8666-666666666666";
const UUID_CTV_APP = "77777777-7777-4777-8777-777777777777";
const UUID_CTV_PA = "88888888-8888-4888-8888-888888888888";
const UUID_BI_AUTH = "99999999-9999-4999-8999-999999999999";
const UUID_BI_APP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UUID_INTENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UUID_TOKEN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const UUID_REV = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const UUID_REC = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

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

function makePartnerRawRecord({
  auth_subject,
  app_user_id,
  partner_account_id,
  partner_kind,
  partner_id,
  canonical_code,
  display_name,
  enabled,
  partner_active,
  account_state,
  must_change_password,
  activated_at = null,
  password_changed_at = null,
}) {
  return {
    auth_subject,
    app_user_id,
    display_name,
    enabled,
    capabilities: [],
    recruiter_links: [],
    teams: [],
    team_scope_grants: [],
    all_scope_grants: [],
    effective_grants: [],
    assigned_roles: [],
    allowed_worker_tabs: [],
    partner_account: {
      partner_account_id,
      partner_kind,
      vendor_id: partner_kind === "VENDOR" ? partner_id : null,
      collaborator_id: partner_kind === "COLLABORATOR" ? partner_id : null,
      partner_id,
      partner_display_name: display_name,
      partner_active,
      canonical_code,
      username: canonical_code,
      account_state,
      activated_at,
      must_change_password,
      password_changed_at,
    },
  };
}

function makeAdminActor() {
  return {
    auth_subject: UUID_ADMIN_AUTH,
    app_user_id: UUID_ADMIN_APP,
    display_name: "System Admin",
    enabled: true,
    capabilities: ["entry_admin", "catalog_master_manage"],
    scopes: [{ kind: "all", reference: "all", valid_from: "2025-01-01", valid_to: null }],
    self_recruiter_suggestion: null,
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };
}

function makeVendorActor({ mustChangePassword = false } = {}) {
  return {
    auth_subject: UUID_VENDOR_AUTH,
    app_user_id: UUID_VENDOR_APP,
    display_name: "Vendor One",
    enabled: true,
    capabilities: [],
    scopes: [{ kind: "own", reference: UUID_VENDOR_APP, valid_from: "0001-01-01", valid_to: null }],
    self_recruiter_suggestion: null,
    partner_account: {
      partner_account_id: UUID_VENDOR_PA,
      partner_kind: "VENDOR",
      vendor_id: "V1",
      collaborator_id: null,
      partner_id: "V1",
      partner_display_name: "Vendor One",
      partner_active: true,
      canonical_code: "v1",
      username: "v1",
      account_state: mustChangePassword ? "ACTIVE_MUST_CHANGE_PASSWORD" : "ACTIVE",
      activated_at: "2026-11-28T00:00:00Z",
      must_change_password: mustChangePassword,
      password_changed_at: mustChangePassword ? null : "2026-11-28T01:00:00Z",
    },
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };
}

function makeCtvActor({ mustChangePassword = false } = {}) {
  return {
    auth_subject: UUID_CTV_AUTH,
    app_user_id: UUID_CTV_APP,
    display_name: "CTV One",
    enabled: true,
    capabilities: [],
    scopes: [{ kind: "own", reference: UUID_CTV_APP, valid_from: "0001-01-01", valid_to: null }],
    self_recruiter_suggestion: null,
    partner_account: {
      partner_account_id: UUID_CTV_PA,
      partner_kind: "COLLABORATOR",
      vendor_id: null,
      collaborator_id: "ctv1",
      partner_id: "ctv1",
      partner_display_name: "CTV One",
      partner_active: true,
      canonical_code: "ctv1",
      username: "ctv1",
      account_state: mustChangePassword ? "ACTIVE_MUST_CHANGE_PASSWORD" : "ACTIVE",
      activated_at: "2026-11-28T00:00:00Z",
      must_change_password: mustChangePassword,
      password_changed_at: mustChangePassword ? null : "2026-11-28T01:00:00Z",
    },
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };
}

function makeStubRepo(overrides = {}) {
  return {
    preflightConflicts: async () => ({
      ok: true,
      data: {
        checked_at: "2026-11-28T10:00:00Z",
        has_conflicts: false,
        conflict_count: 0,
        intra_catalog_duplicates: [],
        cross_catalog_duplicates: [],
        unregistered_catalog_rows: [],
        auth_email_collisions: [],
      },
    }),
    getPartnerAccountRef: async () => ({ ok: true, data: { app_user_id: UUID_VENDOR_APP } }),
    provisionBegin: async () => ({
      ok: true,
      data: {
        intent_id: UUID_INTENT,
        intent_token: UUID_TOKEN,
        state: "IN_FLIGHT",
        resumed: false,
        partner_account_id: UUID_VENDOR_PA,
        partner_kind: "VENDOR",
        partner_id: "V1",
        canonical_code: "v1",
        username: "v1",
        auth_email: "v1@hrpartner.vn",
        display_name: "Vendor One",
      },
    }),
    provisionFinalize: async () => ({
      ok: true,
      data: {
        partner_account_id: UUID_VENDOR_PA,
        partner_kind: "VENDOR",
        partner_id: "V1",
        canonical_code: "v1",
        username: "v1",
        app_user_id: UUID_VENDOR_APP,
        auth_subject: UUID_VENDOR_AUTH,
        account_state: "ACTIVE",
        activated_at: "2026-11-28T10:00:00Z",
        activation_expires_at: null,
        must_change_password: false,
        version: 2,
        revision_id: UUID_REV,
        intent_id: UUID_INTENT,
      },
    }),
    rotateActivation: async () => ({
      ok: true,
      data: {
        partner_account_id: UUID_VENDOR_PA,
        partner_kind: "VENDOR",
        vendor_id: "V1",
        collaborator_id: null,
        partner_id: "V1",
        canonical_code: "v1",
        account_state: "PENDING_ACTIVATION",
        app_user_id: UUID_VENDOR_APP,
        username: "v1",
        activated_at: null,
        must_change_password: true,
        password_changed_at: null,
        activation_expires_at: "2026-12-05T10:00:00Z",
        activation_attempts: 0,
        version: 3,
      },
    }),
    activateBegin: async () => ({
      ok: true,
      data: {
        ok: true,
        partner_account_id: UUID_VENDOR_PA,
        partner_kind: "VENDOR",
        vendor_id: "V1",
        collaborator_id: null,
        partner_id: "V1",
        canonical_code: "v1",
        username: "v1",
        app_user_id: UUID_VENDOR_APP,
        auth_subject: UUID_VENDOR_AUTH,
        claim_id: UUID_TOKEN,
      },
    }),
    activateFinalize: async () => ({
      ok: true,
      data: {
        ok: true,
        partner_account_id: UUID_VENDOR_PA,
        partner_kind: "VENDOR",
        vendor_id: "V1",
        collaborator_id: null,
        partner_id: "V1",
        canonical_code: "v1",
        username: "v1",
        app_user_id: UUID_VENDOR_APP,
        auth_subject: UUID_VENDOR_AUTH,
        account_state: "ACTIVE",
        must_change_password: false,
        activated_at: "2026-11-28T10:10:00Z",
        password_changed_at: "2026-11-28T10:10:00Z",
      },
    }),
    activateRelease: async (input) => ({
      ok: true,
      data: { ok: true, outcome: input.outcome },
    }),
    markPasswordChanged: async () => ({ ok: true, data: { ok: true } }),
    getProfile: async () => ({
      ok: true,
      data: {
        partner_account_id: UUID_VENDOR_PA,
        partner_kind: "VENDOR",
        partner_id: "V1",
        code: "V1",
        canonical_code: "v1",
        username: "v1",
        display_name: "Vendor One",
        address: "123 Đường A",
        phone: "0901234567",
        active: true,
        version: 1,
        account_state: "ACTIVE",
        must_change_password: false,
        activated_at: "2026-11-28T00:00:00Z",
        password_changed_at: "2026-11-28T01:00:00Z",
      },
    }),
    updateProfile: async (input) => ({
      ok: true,
      data: {
        partner_account_id: UUID_VENDOR_PA,
        partner_kind: "VENDOR",
        partner_id: "V1",
        code: "V1",
        canonical_code: "v1",
        username: "v1",
        display_name: input.display_name,
        address: input.address,
        phone: input.phone,
        active: true,
        version: input.expected_version + 1,
        account_state: "ACTIVE",
        must_change_password: false,
        activated_at: "2026-11-28T00:00:00Z",
        password_changed_at: "2026-11-28T01:00:00Z",
      },
    }),
    getVendorRecruitmentSummary: async () => ({
      ok: true,
      data: {
        vendor_id: "V1",
        vendor_name: "Vendor One",
        date_from: null,
        date_to: null,
        project_id: null,
        group_by: "month",
        total_workers: 2,
        on_count: 1,
        off_count: 1,
        unconfirmed_count: 0,
        by_project: [
          { project_id: "prj-1", project_name: "Dự án 1", total_workers: 2, on_count: 1, off_count: 1, unconfirmed_count: 0 },
        ],
        by_period: [
          { period_key: "2026-11", total_workers: 2, on_count: 1, off_count: 1, unconfirmed_count: 0 },
        ],
        available_projects: [
          { project_id: "prj-1", project_name: "Dự án 1", worker_count: 2 },
        ],
      },
    }),
    listVendorWorkers: async () => ({
      ok: true,
      data: {
        items: [
          {
            entry_id: UUID_REV,
            full_name: "Nguyễn Văn A",
            employee_code: "hrp-2026-100001",
            project_id: "prj-1",
            project_name: "Dự án 1",
            first_work_date: "2026-11-10",
            employment_status: "ON",
          },
        ],
        total: 1,
        page: 1,
        page_size: 25,
        available_projects: [{ project_id: "prj-1", project_name: "Dự án 1", worker_count: 2 }],
      },
    }),
    ...overrides,
  };
}

test("1. Closed-loop activation, pre-activation session blocking, replay defense & legacy password-change gate", async () => {
  let state = "PENDING_ACTIVATION";
  let mustChange = false;
  let enabled = false;
  let activatedAt = null;
  let passwordChangedAt = null;
  let activePassword = PARTNER_INITIAL_PASSWORD;
  let activationConsumed = false;
  let signOutCalls = 0;
  let lastSignInEmail = null;

  const preActivationSessionId = "10101010-1010-4010-8010-101010101010";
  const postActivationSessionId = "20202020-2020-4020-8020-202020202020";
  const ctvSessionId = "30303030-3030-4030-8030-303030303030";
  const sessionRows = new Map([
    [preActivationSessionId, { userId: UUID_VENDOR_AUTH, createdAt: "2026-11-28T09:55:00.000Z" }],
    [ctvSessionId, { userId: UUID_CTV_AUTH, createdAt: "2026-11-28T00:05:00.000Z" }],
  ]);

  const repository = {
    async verifyPartnerSession(authSubject, sessionId) {
      const s = sessionRows.get(sessionId);
      if (!s || s.userId !== authSubject) {
        return { ok: false, reason: "UNAUTHENTICATED" };
      }
      if (authSubject === UUID_VENDOR_AUTH) {
        if (state === "PENDING_ACTIVATION" || !activatedAt) {
          return { ok: false, reason: "ACTOR_PENDING_ACTIVATION" };
        }
        return Date.parse(s.createdAt) >= Date.parse(activatedAt)
          ? { ok: true }
          : { ok: false, reason: "UNAUTHENTICATED" };
      }
      if (authSubject === UUID_CTV_AUTH) {
        return { ok: true };
      }
      return { ok: false, reason: "UNAUTHENTICATED" };
    },
    async loadByAuthSubject(authSubject) {
      if (authSubject === UUID_VENDOR_AUTH) {
        return makePartnerRawRecord({
          auth_subject: UUID_VENDOR_AUTH,
          app_user_id: UUID_VENDOR_APP,
          partner_account_id: UUID_VENDOR_PA,
          partner_kind: "VENDOR",
          partner_id: "V1",
          canonical_code: "v1",
          display_name: "Vendor One",
          enabled,
          partner_active: state !== "SUSPENDED",
          account_state: state,
          must_change_password: mustChange,
          activated_at: activatedAt,
          password_changed_at: passwordChangedAt,
        });
      }
      if (authSubject === UUID_CTV_AUTH) {
        return makePartnerRawRecord({
          auth_subject: UUID_CTV_AUTH,
          app_user_id: UUID_CTV_APP,
          partner_account_id: UUID_CTV_PA,
          partner_kind: "COLLABORATOR",
          partner_id: "ctv1",
          canonical_code: "ctv1",
          display_name: "CTV One",
          enabled: true,
          partner_active: true,
          account_state: "ACTIVE_MUST_CHANGE_PASSWORD",
          must_change_password: true,
          activated_at: "2026-11-28T00:00:00Z",
        });
      }
      return null;
    },
  };

  // 1a. Attacker knowing (V1, hrp@123) is blocked (403 ACCOUNT_PENDING_ACTIVATION + local signOut)
  //     BEFORE activation AND even if enabled were somehow true while PENDING_ACTIVATION
  for (const simEnabled of [false, true]) {
    enabled = simEnabled;
    const pendingRes = await createAuthLoginResponse(
      jsonReq("/api/auth/login", "POST", { email: "V1", password: PARTNER_INITIAL_PASSWORD, login_mode: "partner" }),
      {
        createClient: async () => ({
          auth: {
            signInWithPassword: async (input) => {
              lastSignInEmail = input.email;
              return { data: { user: { id: UUID_VENDOR_AUTH } }, error: null };
            },
            getUser: async () => ({ data: { user: { id: UUID_VENDOR_AUTH } }, error: null }),
            signOut: async (opts) => {
              assert.deepEqual(opts, { scope: "local" });
              signOutCalls += 1;
              return { error: null };
            },
          },
        }),
        repository,
        resolveActor,
        now: () => "2026-11-28T10:00:00.000Z",
      },
    );
    assert.equal(lastSignInEmail, "v1@hrpartner.vn");
    assert.equal(pendingRes.status, 403);
    assert.deepEqual(await pendingRes.json(), { ok: false, code: "ACCOUNT_PENDING_ACTIVATION" });
  }
  assert.equal(signOutCalls, 2);
  enabled = false;

  // 1b. Pre-activation session (PENDING_ACTIVATION) is rejected (403 ACCOUNT_PENDING_ACTIVATION)
  //     on /api/partner/profile, /api/auth/change-password, /api/partner/recruitment/summary, /api/partner/workers
  const pendingPortalDeps = {
    resolveSession: async () =>
      resolveDirectEntrySession({
        createClient: () => ({
          auth: {
            getUser: async () => ({
              data: { user: { id: UUID_VENDOR_AUTH, last_sign_in_at: "2026-11-28T09:55:00.000Z" } },
              error: null,
            }),
          },
        }),
        resolveActor,
        supabaseUrl: "https://sb.example",
        publishableKey: "pub",
        cookieStore: { getAll: () => [], set: () => {} },
        repository,
        at: "2026-11-28T10:00:00.000Z",
      }),
    repository: makeStubRepo(),
  };
  for (const res of [
    await handleGetPartnerProfile(jsonReq("/api/partner/profile"), "true", pendingPortalDeps),
    await handlePatchPartnerProfile(
      jsonReq("/api/partner/profile", "PATCH", {
        display_name: "Pre Act",
        expected_version: 1,
        idempotency_key: "k-pre-act",
      }),
      "true",
      pendingPortalDeps,
    ),
    await handleGetPartnerRecruitmentSummary(jsonReq("/api/partner/recruitment/summary"), "true", pendingPortalDeps),
    await handleGetPartnerWorkers(jsonReq("/api/partner/workers"), "true", pendingPortalDeps),
  ]) {
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { ok: false, code: "ACCOUNT_PENDING_ACTIVATION" });
  }
  const pendingCpRes = await createChangePasswordResponse(
    jsonReq("/api/auth/change-password", "POST", {
      currentPassword: PARTNER_INITIAL_PASSWORD,
      newPassword: "NewStrongPassword!99",
      confirmPassword: "NewStrongPassword!99",
    }),
    {
      createClient: async () => ({
        auth: {
          getUser: async () => ({ data: { user: { id: UUID_VENDOR_AUTH, email: "v1@hrpartner.vn" } }, error: null }),
          signInWithPassword: async () => {
            throw new Error("must not reach signInWithPassword for pending partner");
          },
          updateUser: async () => {
            throw new Error("must not reach updateUser for pending partner");
          },
        },
      }),
      now: () => "2026-11-28T10:00:00.000Z",
      repository,
      resolveActor,
    },
  );
  assert.equal(pendingCpRes.status, 403);
  assert.deepEqual(await pendingCpRes.json(), { ok: false, code: "ACCOUNT_PENDING_ACTIVATION" });

  // 1c. Closed-loop activation validation: reject legacy 2-key body, weak password, and hrp@123 BEFORE calling DB/Auth
  let beginCalls = 0;
  let authResetCalls = 0;
  const untouchedRepo = makeStubRepo({
    activateBegin: async () => {
      beginCalls += 1;
      return { ok: false, code: "PARTNER_UNAVAILABLE" };
    },
  });
  const untouchedAuth = {
    resetAuthPassword: async () => {
      authResetCalls += 1;
      return { kind: "applied" };
    },
  };
  const legacyTwoKey = await handleActivatePartner(
    jsonReq("/api/auth/activate-partner", "POST", { code: "V1", activation_code: "SECRET-ACT-1234" }),
    "true",
    { repository: untouchedRepo, auth: untouchedAuth },
  );
  assert.equal(legacyTwoKey.status, 400);
  assert.deepEqual(await legacyTwoKey.json(), { ok: false, code: "PARTNER_ACTIVATION_INVALID" });

  for (const badBody of [
    { code: "V1", activation_code: "SECRET-ACT-1234", new_password: "short", confirm_password: "short" },
    { code: "V1", activation_code: "SECRET-ACT-1234", new_password: "ValidPassword!1", confirm_password: "DifferentPassword!1" },
    { code: "V1", activation_code: "SECRET-ACT-1234", new_password: PARTNER_INITIAL_PASSWORD, confirm_password: PARTNER_INITIAL_PASSWORD },
    { code: "V1", activation_code: "SECRET-ACT-1234", new_password: " HRP@123 ", confirm_password: " HRP@123 " },
  ]) {
    const badPwRes = await handleActivatePartner(
      jsonReq("/api/auth/activate-partner", "POST", badBody),
      "true",
      { repository: untouchedRepo, auth: untouchedAuth },
    );
    assert.equal(badPwRes.status, 400);
    assert.deepEqual(await badPwRes.json(), { ok: false, code: "PARTNER_PASSWORD_INVALID" });
  }
  assert.equal(beginCalls, 0);
  assert.equal(authResetCalls, 0);

  // Auth deterministic 4xx password failure calls activateRelease(AUTH_FAILED) and returns 400 PARTNER_PASSWORD_INVALID
  const authRejectSteps = [];
  const authRejectRes = await handleActivatePartner(
    jsonReq("/api/auth/activate-partner", "POST", {
      code: "V1",
      activation_code: "SECRET-ACT-1234",
      new_password: "PasswordRejectedBySupabase!1",
      confirm_password: "PasswordRejectedBySupabase!1",
    }),
    "true",
    {
      repository: makeStubRepo({
        activateBegin: async () => {
          authRejectSteps.push("begin");
          return {
            ok: true,
            data: {
              ok: true,
              partner_account_id: UUID_VENDOR_PA,
              partner_kind: "VENDOR",
              vendor_id: "V1",
              collaborator_id: null,
              partner_id: "V1",
              canonical_code: "v1",
              username: "v1",
              app_user_id: UUID_VENDOR_APP,
              auth_subject: UUID_VENDOR_AUTH,
              claim_id: UUID_TOKEN,
            },
          };
        },
        activateFinalize: async () => {
          authRejectSteps.push("finalize");
          throw new Error("Must not finalize when Auth failed");
        },
        activateRelease: async (arg) => {
          authRejectSteps.push(`release:${arg.outcome}`);
          return { ok: true, data: { ok: true, outcome: arg.outcome } };
        },
      }),
      auth: {
        resetAuthPassword: async () => {
          authRejectSteps.push("auth_reset");
          return { kind: "failure", code: "AUTH_PASSWORD_REJECTED" };
        },
      },
    },
  );
  assert.equal(authRejectRes.status, 400);
  assert.deepEqual(await authRejectRes.json(), { ok: false, code: "PARTNER_PASSWORD_INVALID" });
  assert.deepEqual(authRejectSteps, ["begin", "auth_reset", "release:AUTH_FAILED"]);

  // Valid closed-loop activation: saves personal password in Auth BEFORE finalizing DB
  const personalPassword = "VendorPersonalPass!2026";
  const secretActivationCode = "SECRET-ACT-1234";
  const sagaOrder = [];
  const logs = [];
  const origInfo = console.info;
  console.info = (...args) => logs.push(args.join(" "));
  let actRes;
  try {
    actRes = await handleActivatePartner(
      jsonReq("/api/auth/activate-partner", "POST", {
        code: "V1",
        activation_code: secretActivationCode,
        new_password: personalPassword,
        confirm_password: personalPassword,
      }),
      "true",
      {
        repository: makeStubRepo({
          activateBegin: async () => {
            sagaOrder.push("activateBegin");
            if (activationConsumed) {
              return { ok: true, data: { ok: false, error_code: "PARTNER_ACTIVATION_INVALID" } };
            }
            return {
              ok: true,
              data: {
                ok: true,
                partner_account_id: UUID_VENDOR_PA,
                partner_kind: "VENDOR",
                vendor_id: "V1",
                collaborator_id: null,
                partner_id: "V1",
                canonical_code: "v1",
                username: "v1",
                app_user_id: UUID_VENDOR_APP,
                auth_subject: UUID_VENDOR_AUTH,
                claim_id: UUID_TOKEN,
              },
            };
          },
          activateFinalize: async () => {
            sagaOrder.push("activateFinalize");
            assert.equal(activePassword, personalPassword, "Auth password MUST already be saved before DB finalize");
            activationConsumed = true;
            enabled = true;
            state = "ACTIVE";
            mustChange = false;
            activatedAt = "2026-11-28T10:10:00.000Z";
            passwordChangedAt = "2026-11-28T10:10:00.000Z";
            return {
              ok: true,
              data: {
                ok: true,
                partner_account_id: UUID_VENDOR_PA,
                partner_kind: "VENDOR",
                vendor_id: "V1",
                collaborator_id: null,
                partner_id: "V1",
                canonical_code: "v1",
                username: "v1",
                app_user_id: UUID_VENDOR_APP,
                auth_subject: UUID_VENDOR_AUTH,
                account_state: "ACTIVE",
                must_change_password: false,
                activated_at: activatedAt,
                password_changed_at: passwordChangedAt,
              },
            };
          },
        }),
        auth: {
          resetAuthPassword: async (input) => {
            sagaOrder.push("resetAuthPassword");
            assert.equal(input.auth_subject, UUID_VENDOR_AUTH);
            assert.equal(input.password, personalPassword);
            activePassword = input.password;
            return { kind: "applied" };
          },
        },
      },
    );
  } finally {
    console.info = origInfo;
  }
  assert.equal(actRes.status, 200);
  const actText = await actRes.text();
  assert.equal(actText.includes(personalPassword), false);
  assert.equal(actText.includes(secretActivationCode), false);
  assert.equal(logs.join("\n").includes(personalPassword), false);
  assert.deepEqual(JSON.parse(actText), {
    ok: true,
    partner_kind: "VENDOR",
    partner_code: "V1",
    account_state: "ACTIVE",
    must_change_password: false,
  });
  assert.deepEqual(sagaOrder, ["activateBegin", "resetAuthPassword", "activateFinalize"]);

  // 1d. Replay of used activation code after completion is rejected BEFORE calling Auth
  let replayAuthCalls = 0;
  const replayRes = await handleActivatePartner(
    jsonReq("/api/auth/activate-partner", "POST", {
      code: "V1",
      activation_code: secretActivationCode,
      new_password: "AnotherPassword!2026",
      confirm_password: "AnotherPassword!2026",
    }),
    "true",
    {
      repository: makeStubRepo({
        activateBegin: async () => ({
          ok: true,
          data: { ok: false, error_code: "PARTNER_ACTIVATION_INVALID" },
        }),
      }),
      auth: {
        resetAuthPassword: async () => {
          replayAuthCalls += 1;
          return { kind: "applied" };
        },
      },
    },
  );
  assert.equal(replayRes.status, 403);
  assert.deepEqual(await replayRes.json(), { ok: false, code: "PARTNER_ACTIVATION_INVALID" });
  assert.equal(replayAuthCalls, 0, "Replay must be rejected BEFORE calling Auth");

  // Create a newer post-activation session AND prove the OLD pre-activation session is STILL rejected
  // even when user.last_sign_in_at reflects the newer login timestamp!
  sessionRows.set(postActivationSessionId, {
    userId: UUID_VENDOR_AUTH,
    createdAt: "2026-11-28T10:15:00.000Z",
  });

  // 1e. Pre-activation session_id is STILL rejected (401 UNAUTHENTICATED) even AFTER activation & re-login
  const staleSessionDeps = {
    resolveSession: async () =>
      resolveDirectEntrySession({
        createClient: () => ({
          auth: {
            getUser: async () => ({
              data: { user: { id: UUID_VENDOR_AUTH, last_sign_in_at: "2026-11-28T10:15:00.000Z" } },
              error: null,
            }),
            getClaims: async () => ({
              data: { claims: { sub: UUID_VENDOR_AUTH, session_id: preActivationSessionId } },
              error: null,
            }),
          },
        }),
        resolveActor,
        supabaseUrl: "https://sb.example",
        publishableKey: "pub",
        cookieStore: { getAll: () => [], set: () => {} },
        repository,
        at: "2026-11-28T10:15:00.000Z",
      }),
    repository: makeStubRepo(),
  };
  for (const res of [
    await createAuthSessionResponse(staleSessionDeps.resolveSession),
    await handleGetPartnerProfile(jsonReq("/api/partner/profile"), "true", staleSessionDeps),
    await handlePatchPartnerProfile(
      jsonReq("/api/partner/profile", "PATCH", {
        display_name: "Stale Token",
        expected_version: 1,
        idempotency_key: "k-stale",
      }),
      "true",
      staleSessionDeps,
    ),
    await handleGetPartnerRecruitmentSummary(jsonReq("/api/partner/recruitment/summary"), "true", staleSessionDeps),
    await handleGetPartnerWorkers(jsonReq("/api/partner/workers"), "true", staleSessionDeps),
  ]) {
    assert.equal(res.status, 401);
  }
  let staleSignInCalls = 0;
  const staleChangePwRes = await createChangePasswordResponse(
    jsonReq("/api/auth/change-password", "POST", {
      currentPassword: personalPassword,
      newPassword: "NewStrongPassword!99",
      confirmPassword: "NewStrongPassword!99",
    }),
    {
      createClient: async () => ({
        auth: {
          getUser: async () => ({
            data: {
              user: {
                id: UUID_VENDOR_AUTH,
                email: "v1@hrpartner.vn",
                last_sign_in_at: "2026-11-28T10:15:00.000Z",
              },
            },
            error: null,
          }),
          getClaims: async () => ({
            data: { claims: { sub: UUID_VENDOR_AUTH, session_id: preActivationSessionId } },
            error: null,
          }),
          signInWithPassword: async () => {
            staleSignInCalls += 1;
            return { data: { user: null }, error: { status: 400 } };
          },
          updateUser: async () => {
            throw new Error("must not reach updateUser for pre-activation session");
          },
        },
      }),
      now: () => "2026-11-28T10:15:00.000Z",
      repository,
      resolveActor,
    },
  );
  assert.equal(staleChangePwRes.status, 401);
  assert.deepEqual(await staleChangePwRes.json(), { ok: false, code: "AUTH_UNAUTHENTICATED" });
  assert.equal(staleSignInCalls, 0);

  // 1f. After closed-loop activation: hrp@123 login fails (401), custom personal password logs in directly (ACTIVE, must_change_password: false)
  const oldPwLoginRes = await createAuthLoginResponse(
    jsonReq("/api/auth/login", "POST", { email: "V1", password: PARTNER_INITIAL_PASSWORD, login_mode: "partner" }),
    {
      createClient: async () => ({
        auth: {
          signInWithPassword: async (input) =>
            input.password === activePassword
              ? {
                  data: { user: { id: UUID_VENDOR_AUTH }, session: { access_token: "jwt-v1" } },
                  error: null,
                }
              : { data: { user: null }, error: { status: 400 } },
          getUser: async () => ({ data: { user: null }, error: null }),
          getClaims: async () => ({
            data: { claims: { sub: UUID_VENDOR_AUTH, session_id: postActivationSessionId } },
            error: null,
          }),
          signOut: async () => ({ error: null }),
        },
      }),
      repository,
      resolveActor,
      now: () => "2026-11-28T10:15:00.000Z",
    },
  );
  assert.equal(oldPwLoginRes.status, 401);
  assert.deepEqual(await oldPwLoginRes.json(), { ok: false, code: "AUTH_INVALID_CREDENTIALS" });

  const loginActiveRes = await createAuthLoginResponse(
    jsonReq("/api/auth/login", "POST", { email: "V1", password: personalPassword, login_mode: "partner" }),
    {
      createClient: async () => ({
        auth: {
          signInWithPassword: async (input) =>
            input.password === activePassword
              ? {
                  data: { user: { id: UUID_VENDOR_AUTH }, session: { access_token: "jwt-v1" } },
                  error: null,
                }
              : { data: { user: null }, error: { status: 400 } },
          getUser: async () => ({ data: { user: { id: UUID_VENDOR_AUTH } }, error: null }),
          getClaims: async () => ({
            data: { claims: { sub: UUID_VENDOR_AUTH, session_id: postActivationSessionId } },
            error: null,
          }),
          signOut: async () => ({ error: null }),
        },
      }),
      repository,
      resolveActor,
      now: () => "2026-11-28T10:15:00.000Z",
    },
  );
  assert.equal(loginActiveRes.status, 200);
  const loginBody = await loginActiveRes.json();
  assert.deepEqual(loginBody.actor.partner_account, {
    partner_kind: "VENDOR",
    partner_code: "V1",
    account_state: "ACTIVE",
    must_change_password: false,
  });

  // Portal endpoints immediately return 200 after closed-loop activation (with fresh post-activation session)
  const activeDeps = {
    resolveSession: async () =>
      resolveDirectEntrySession({
        createClient: () => ({
          auth: {
            getUser: async () => ({
              data: { user: { id: UUID_VENDOR_AUTH, last_sign_in_at: "2026-11-28T10:15:00.000Z" } },
              error: null,
            }),
            getClaims: async () => ({
              data: { claims: { sub: UUID_VENDOR_AUTH, session_id: postActivationSessionId } },
              error: null,
            }),
          },
        }),
        resolveActor,
        supabaseUrl: "https://sb.example",
        publishableKey: "pub",
        cookieStore: { getAll: () => [], set: () => {} },
        repository,
        at: "2026-11-28T10:16:00.000Z",
      }),
    repository: makeStubRepo(),
  };
  assert.equal((await createAuthSessionResponse(activeDeps.resolveSession)).status, 200);
  assert.equal((await handleGetPartnerProfile(jsonReq("/api/partner/profile"), "true", activeDeps)).status, 200);
  assert.equal((await handleGetPartnerRecruitmentSummary(jsonReq("/api/partner/recruitment/summary"), "true", activeDeps)).status, 200);
  assert.equal((await handleGetPartnerWorkers(jsonReq("/api/partner/workers"), "true", activeDeps)).status, 200);

  // 1g. CTV login with code only (ctv1) maps to ctv1@hrpartner.vn and voluntary password change allows immediate portal access
  let ctvEmailUsed = null;
  const ctvLoginRes = await createAuthLoginResponse(
    jsonReq("/api/auth/login", "POST", { email: "ctv1", password: PARTNER_INITIAL_PASSWORD, login_mode: "partner" }),
    {
      createClient: async () => ({
        auth: {
          signInWithPassword: async (input) => {
            ctvEmailUsed = input.email;
            return {
              data: { user: { id: UUID_CTV_AUTH }, session: { access_token: "jwt-ctv" } },
              error: null,
            };
          },
          getUser: async () => ({ data: { user: { id: UUID_CTV_AUTH } }, error: null }),
          getClaims: async () => ({
            data: { claims: { sub: UUID_CTV_AUTH, session_id: ctvSessionId } },
            error: null,
          }),
          signOut: async () => ({ error: null }),
        },
      }),
      repository,
      resolveActor,
      now: () => "2026-11-28T10:15:00.000Z",
    },
  );
  assert.equal(ctvLoginRes.status, 200);
  assert.equal(ctvEmailUsed, "ctv1@hrpartner.vn");

  const unchDeps = {
    resolveSession: async () => ({
      actor: { ok: true, actor: makeVendorActor({ mustChangePassword: true }) },
      response_headers: {},
    }),
    repository: makeStubRepo(),
  };
  const immediatePatch = await handlePatchPartnerProfile(
    jsonReq("/api/partner/profile", "PATCH", {
      display_name: "New Name",
      expected_version: 1,
      idempotency_key: "k-pre-1",
    }),
    "true",
    unchDeps,
  );
  assert.equal(immediatePatch.status, 200);

  // Self change-password also rejects changing TO hrp@123 (422 AUTH_PASSWORD_TOO_WEAK)
  const changeToDefaultRes = await createChangePasswordResponse(
    jsonReq("/api/auth/change-password", "POST", {
      currentPassword: personalPassword,
      newPassword: PARTNER_INITIAL_PASSWORD,
      confirmPassword: PARTNER_INITIAL_PASSWORD,
    }),
    {
      createClient: async () => ({
        auth: {
          getUser: async () => ({ data: { user: { id: UUID_VENDOR_AUTH, email: "v1@hrpartner.vn" } }, error: null }),
          signInWithPassword: async () => ({ data: { user: null }, error: null }),
          updateUser: async () => ({ data: { user: null }, error: null }),
        },
      }),
      now: () => "2026-11-28T10:20:00.000Z",
      repository,
      resolveActor,
    },
  );
  assert.equal(changeToDefaultRes.status, 422);
  assert.deepEqual(await changeToDefaultRes.json(), { ok: false, code: "AUTH_PASSWORD_TOO_WEAK" });
});

test("2. Admin reset partner password delegates safely and NEVER exposes password in response, audit, or logs", async () => {
  const secretNewPw = "UltraSecretResetPw!2026";
  const logs = [];
  const origInfo = console.info;
  console.info = (...args) => logs.push(args.join(" "));

  try {
    const repoCalls = [];
    const res = await handleAdminResetPartnerPassword(
      jsonReq("/api/admin/partners/vendor/V1/reset-password", "POST", {
        new_password: secretNewPw,
        new_password_confirm: secretNewPw,
        reason: "Partner lost password",
        idempotency_key: "12121212-1212-4121-8121-121212121212",
      }),
      "vendor",
      "V1",
      "true",
      {
        resolveSession: async () => ({
          actor: { ok: true, actor: makeAdminActor() },
          response_headers: {},
        }),
        repository: makeStubRepo(),
        accountOperations: {
          repository: {
            begin: async (input) => {
              repoCalls.push(["begin", input]);
              return { ok: true, data: { intent_id: UUID_INTENT, intent_token: UUID_TOKEN } };
            },
            claim: async (input) => {
              repoCalls.push(["claim", input]);
              return { ok: true, data: { claimed: true } };
            },
            readIntent: async (input) => {
              repoCalls.push(["readIntent", input]);
              return {
                ok: true,
                data: {
                  intent_id: UUID_INTENT,
                  intent_token: UUID_TOKEN,
                  kind: "RESET_PASSWORD",
                  state: "IN_FLIGHT",
                  login_id: null,
                  account_ref: UUID_VENDOR_APP,
                  auth_subject: UUID_VENDOR_AUTH,
                },
              };
            },
            finalizeCreate: async () => ({ ok: true, data: {} }),
            finish: async (input) => {
              repoCalls.push(["finish", input]);
              return { ok: true, data: {} };
            },
            updateDisplayName: async () => ({ ok: true, data: {} }),
            createPersonnelFromAccount: async () => ({ ok: true, data: {} }),
            listEligibleAccounts: async () => ({ ok: true, data: {} }),
            reclassify: async () => ({ ok: true, data: {} }),
            readRecruiterLinkStatus: async () => ({ ok: true, data: {} }),
            readRecruiterLinkCandidates: async () => ({ ok: true, data: {} }),
            linkRecruiterToAccount: async () => ({ ok: true, data: {} }),
          },
          auth: {
            createAuthAccount: async () => ({ kind: "failure", code: "unused" }),
            findAuthUserByLoginId: async () => ({ kind: "missing" }),
            readAuthUserProvenance: async () => ({ kind: "missing" }),
            resetAuthPassword: async (input) => {
              assert.equal(input.auth_subject, UUID_VENDOR_AUTH);
              assert.equal(input.password, secretNewPw);
              return { kind: "applied" };
            },
          },
        },
      },
    );

    assert.equal(res.status, 200);
    const bodyText = await res.text();
    assert.deepEqual(JSON.parse(bodyText), { ok: true });
    assert.equal(bodyText.includes(secretNewPw), false);
    assert.equal(JSON.stringify(repoCalls).includes(secretNewPw), false);
    assert.equal(logs.join("\n").includes(secretNewPw), false);
  } finally {
    console.info = origInfo;
  }

  // Unprovisioned partner returns 409 PARTNER_NOT_PROVISIONED
  const unprovRes = await handleAdminResetPartnerPassword(
    jsonReq("/api/admin/partners/collaborator/ctv_new/reset-password", "POST", {
      new_password: secretNewPw,
      new_password_confirm: secretNewPw,
      idempotency_key: "13131313-1313-4131-8131-131313131313",
    }),
    "collaborator",
    "ctv_new",
    "true",
    {
      resolveSession: async () => ({
        actor: { ok: true, actor: makeAdminActor() },
        response_headers: {},
      }),
      repository: makeStubRepo({
        getPartnerAccountRef: async () => ({ ok: true, data: { app_user_id: null } }),
      }),
      accountOperations: {
        repository: {},
        auth: {},
      },
    },
  );
  assert.equal(unprovRes.status, 409);
  assert.deepEqual(await unprovRes.json(), { ok: false, code: "PARTNER_NOT_PROVISIONED" });

  // Admin reset password rejects hrp@123 (400 PARTNER_PASSWORD_INVALID on partner endpoint & ACCOUNT_OPERATION_INVALID in parseResetPassword)
  for (const forbiddenPw of [PARTNER_INITIAL_PASSWORD, " HRP@123 "]) {
    let resetCalled = 0;
    const forbiddenPartnerResetRes = await handleAdminResetPartnerPassword(
      jsonReq("/api/admin/partners/vendor/V1/reset-password", "POST", {
        new_password: forbiddenPw,
        new_password_confirm: forbiddenPw,
        idempotency_key: "14141414-1414-4141-8141-141414141414",
      }),
      "vendor",
      "V1",
      "true",
      {
        resolveSession: async () => ({
          actor: { ok: true, actor: makeAdminActor() },
          response_headers: {},
        }),
        repository: makeStubRepo(),
        accountOperations: {
          repository: {},
          auth: {
            resetAuthPassword: async () => {
              resetCalled += 1;
              return { kind: "applied" };
            },
          },
        },
      },
    );
    assert.equal(forbiddenPartnerResetRes.status, 400);
    assert.deepEqual(await forbiddenPartnerResetRes.json(), { ok: false, code: "PARTNER_PASSWORD_INVALID" });
    assert.equal(resetCalled, 0);

    assert.deepEqual(
      parseResetPassword({
        password: forbiddenPw,
        password_confirm: forbiddenPw,
        idempotency_key: "15151515-1515-4151-8151-151515151515",
      }),
      { ok: false, code: "ACCOUNT_OPERATION_INVALID" },
    );
  }
});

test("3. Self-edit profile succeeds for Vendor & CTV and rejects code/extra keys/authority overrides", async () => {
  for (const [kind, actorFn] of [
    ["VENDOR", () => makeVendorActor()],
    ["COLLABORATOR", () => makeCtvActor()],
  ]) {
    const deps = {
      resolveSession: async () => ({
        actor: { ok: true, actor: actorFn() },
        response_headers: {},
      }),
      repository: makeStubRepo({
        updateProfile: async (input) => ({
          ok: true,
          data: {
            partner_account_id: UUID_VENDOR_PA,
            partner_kind: kind,
            partner_id: kind === "VENDOR" ? "V1" : "ctv1",
            code: kind === "VENDOR" ? "V1" : "ctv1",
            canonical_code: kind === "VENDOR" ? "v1" : "ctv1",
            username: kind === "VENDOR" ? "v1" : "ctv1",
            display_name: input.display_name,
            address: input.address,
            phone: input.phone,
            active: true,
            version: input.expected_version + 1,
            account_state: "ACTIVE",
            must_change_password: false,
            activated_at: "2026-11-28T00:00:00Z",
            password_changed_at: "2026-11-28T01:00:00Z",
          },
        }),
      }),
    };

    const okRes = await handlePatchPartnerProfile(
      jsonReq("/api/partner/profile", "PATCH", {
        display_name: `${kind} Renamed`,
        address: "100 Lê Lợi",
        phone: "0912345678",
        expected_version: 1,
        idempotency_key: `k-prof-${kind}`,
      }),
      "true",
      deps,
    );
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.profile.display_name, `${kind} Renamed`);

    // Reject code change / extra key
    const codeChangeRes = await handlePatchPartnerProfile(
      jsonReq("/api/partner/profile", "PATCH", {
        code: "HACKED",
        display_name: "Name",
        expected_version: 1,
        idempotency_key: "k-bad-code",
      }),
      "true",
      deps,
    );
    assert.equal(codeChangeRes.status, 400);
    assert.deepEqual(await codeChangeRes.json(), { ok: false, code: "PARTNER_INVALID" });

    // Reject client authority override fields & headers
    const authFieldRes = await handlePatchPartnerProfile(
      jsonReq("/api/partner/profile", "PATCH", {
        display_name: "Name",
        vendor_id: "V2",
        expected_version: 1,
        idempotency_key: "k-bad-auth",
      }),
      "true",
      deps,
    );
    assert.equal(authFieldRes.status, 400);
    assert.deepEqual(await authFieldRes.json(), { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" });

    const authHeaderRes = await handlePatchPartnerProfile(
      jsonReq(
        "/api/partner/profile",
        "PATCH",
        { display_name: "Name", expected_version: 1, idempotency_key: "k-bad-hdr" },
        { "x-vendor-id": "V2" },
      ),
      "true",
      deps,
    );
    assert.equal(authHeaderRes.status, 400);
    assert.deepEqual(await authHeaderRes.json(), { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" });
  }
});

test("4. Open session is blocked immediately (403) when parent Vendor/CTV is deactivated", async () => {
  const suspendedRepo = {
    loadByAuthSubject: async () =>
      makePartnerRawRecord({
        auth_subject: UUID_VENDOR_AUTH,
        app_user_id: UUID_VENDOR_APP,
        partner_account_id: UUID_VENDOR_PA,
        partner_kind: "VENDOR",
        partner_id: "V1",
        canonical_code: "v1",
        display_name: "Vendor One",
        enabled: false,
        partner_active: false,
        account_state: "SUSPENDED",
        must_change_password: false,
        activated_at: "2026-11-28T00:00:00Z",
        password_changed_at: "2026-11-28T01:00:00Z",
      }),
  };

  const resolution = await resolveActor({
    session: { auth_subject: UUID_VENDOR_AUTH, provider: "supabase", authenticated_at: null },
    repository: suspendedRepo,
    at: "2026-11-28T11:00:00.000Z",
  });
  assert.deepEqual(resolution, { ok: false, reason: "ACTOR_DISABLED" });

  const sessionRes = await createAuthSessionResponse(async () => ({ actor: resolution }));
  assert.equal(sessionRes.status, 403);
  assert.deepEqual(await sessionRes.json(), { ok: false, code: "ACCOUNT_NOT_AVAILABLE" });

  const portalDeps = {
    resolveSession: async () => ({ actor: resolution, response_headers: {} }),
    repository: makeStubRepo(),
  };
  assert.equal((await handleGetPartnerProfile(jsonReq("/api/partner/profile"), "true", portalDeps)).status, 403);
  assert.equal((await handleGetPartnerRecruitmentSummary(jsonReq("/api/partner/recruitment/summary"), "true", portalDeps)).status, 403);
  assert.equal((await handleGetPartnerWorkers(jsonReq("/api/partner/workers"), "true", portalDeps)).status, 403);
});

test("5. Cross-access isolation: CTV, BI employees, internal BI routes, and vendor_id spoofing are all denied", async () => {
  const ctvDeps = {
    resolveSession: async () => ({ actor: { ok: true, actor: makeCtvActor() }, response_headers: {} }),
    repository: makeStubRepo(),
  };
  const biDeps = {
    resolveSession: async () => ({ actor: { ok: true, actor: makeAdminActor() }, response_headers: {} }),
    repository: makeStubRepo(),
  };
  const vendorDeps = {
    resolveSession: async () => ({ actor: { ok: true, actor: makeVendorActor() }, response_headers: {} }),
    repository: makeStubRepo(),
  };

  // CTV cannot call vendor recruitment summary or workers
  assert.equal((await handleGetPartnerRecruitmentSummary(jsonReq("/api/partner/recruitment/summary"), "true", ctvDeps)).status, 403);
  assert.equal((await handleGetPartnerWorkers(jsonReq("/api/partner/workers"), "true", ctvDeps)).status, 403);

  // BI employee cannot call partner portal routes
  assert.equal((await handleGetPartnerProfile(jsonReq("/api/partner/profile"), "true", biDeps)).status, 403);
  assert.equal((await handleGetPartnerRecruitmentSummary(jsonReq("/api/partner/recruitment/summary"), "true", biDeps)).status, 403);
  assert.equal((await handleGetPartnerWorkers(jsonReq("/api/partner/workers"), "true", biDeps)).status, 403);

  // Partner cannot call admin partner endpoints
  assert.equal((await handleAdminPartnerConflicts(jsonReq("/api/admin/partners/conflicts"), "true", vendorDeps)).status, 403);
  assert.equal(
    (
      await handleAdminProvisionPartner(
        jsonReq("/api/admin/partners/vendor/V1/provision", "POST", { idempotency_key: "k-p1" }),
        "vendor",
        "V1",
        "true",
        { ...vendorDeps, auth: {} },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handleAdminRotatePartnerActivationCode(
        jsonReq("/api/admin/partners/vendor/V1/activation-code", "POST", { idempotency_key: "k-r1" }),
        "vendor",
        "V1",
        "true",
        vendorDeps,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handleAdminResetPartnerPassword(
        jsonReq("/api/admin/partners/vendor/V1/reset-password", "POST", {
          new_password: "Password!234",
          new_password_confirm: "Password!234",
          idempotency_key: "k-rst1",
        }),
        "vendor",
        "V1",
        "true",
        { ...vendorDeps, accountOperations: { repository: {}, auth: {} } },
      )
    ).status,
    403,
  );

  // Partner spoofing vendor_id in query param or header is rejected
  const spoofQuerySum = await handleGetPartnerRecruitmentSummary(
    jsonReq("/api/partner/recruitment/summary?vendor_id=V2"),
    "true",
    vendorDeps,
  );
  assert.equal(spoofQuerySum.status, 400);
  assert.deepEqual(await spoofQuerySum.json(), { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" });

  const spoofQueryWorkers = await handleGetPartnerWorkers(
    jsonReq("/api/partner/workers?vendor_id=V2"),
    "true",
    vendorDeps,
  );
  assert.equal(spoofQueryWorkers.status, 400);
  assert.deepEqual(await spoofQueryWorkers.json(), { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" });

  const spoofHeaderWorkers = await handleGetPartnerWorkers(
    jsonReq("/api/partner/workers", "GET", undefined, { "x-vendor-id": "V2" }),
    "true",
    vendorDeps,
  );
  assert.equal(spoofHeaderWorkers.status, 400);

  // Vendor & CTV are denied across ALL internal BI API domains
  for (const partnerActor of [makeVendorActor(), makeCtvActor()]) {
    const resolveSession = async () => ({ actor: { ok: true, actor: partnerActor }, response_headers: {} });
    const dummyRepo = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "getActorAccess") {
            return async () => ({
              ok: true,
              data: {
                can_view: false,
                can_view_shared_advance: false,
                can_record: false,
                can_reconcile: false,
                can_fund_vendor_advance: false,
                can_record_vendor_refund: false,
                can_apply_vendor_advance: false,
              },
            });
          }
          return async () => {
            throw new Error(`Partner must never reach repository.${String(prop)}`);
          };
        },
      },
    );

    const b1 = await handleBulletinMobileFeed(jsonReq("/api/bulletins"), "true", { resolveSession, repository: dummyRepo });
    const b2 = await handleAdminBulletinList(jsonReq("/api/admin/bulletins"), "true", { resolveSession, repository: dummyRepo });
    assert.equal(b1.status, 403);
    assert.equal(b2.status, 403);

    const r1 = await handleRecruitmentPostContext(jsonReq("/api/recruitment-posts/context"), "true", { resolveSession, repository: dummyRepo });
    const r2 = await handleRecruitmentPostList(jsonReq("/api/recruitment-posts"), "true", { resolveSession, repository: dummyRepo });
    assert.equal(r1.status, 403);
    assert.equal(r2.status, 403);

    const l1 = await handleGetMyLeaveSummary(jsonReq("/api/leave/my"), "true", { resolveSession, repository: dummyRepo });
    const l2 = await handleGetApprovalInbox(jsonReq("/api/leave/inbox"), "true", { resolveSession, repository: dummyRepo });
    assert.equal(l1.status, 403);
    assert.equal(l2.status, 403);

    const sa1 = await handleGetSalaryAdvanceContext(jsonReq("/api/salary-advances/context"), "true", { resolveSession, repository: dummyRepo });
    const sa2 = await handleGetSalaryAdvanceRequests(jsonReq("/api/salary-advances"), "true", { resolveSession, repository: dummyRepo });
    assert.equal(sa1.status, 403);
    assert.equal(sa2.status, 403);

    const vf1 = await handleGetVendorFinanceContext(jsonReq("/api/vendor-finance/context"), "true", { resolveSession, repository: dummyRepo });
    const vf2 = await handleGetVendorFinanceVendors(jsonReq("/api/vendor-finance/vendors"), "true", { resolveSession, repository: dummyRepo });
    const vf3 = await handleGetProjectAccountantsAdmin(jsonReq("/api/vendor-finance/accountants"), "true", { resolveSession, repository: dummyRepo });
    assert.equal(vf1.status, 403);
    assert.equal(vf2.status, 403);
    assert.equal(vf3.status, 403);

    const wr1 = await listMyWorkReportObligations(
      jsonReq("/api/work-reports/obligations"),
      "true",
      { resolveSession, repository: dummyRepo },
    );
    assert.equal(wr1.status, 403);
    assert.deepEqual(await wr1.json(), { ok: false, code: "ACTOR_NOT_AVAILABLE" });

    const att1 = await getAttendanceTime(
      jsonReq("/api/attendance/time"),
      {
        ATTENDANCE_ENABLED: "true",
        ATTENDANCE_TIME_TOKEN_SECRET: "att-partner-isolation-test-secret-0123456789abcdef",
        SUPABASE_SECRET_KEY: "sb-secret-distinct-key-for-test",
      },
      { resolveSession },
    );
    assert.equal(att1.status, 403);
    assert.deepEqual(await att1.json(), { ok: false, code: "ACTOR_NOT_AVAILABLE" });

    const de1 = await createDirectEntrySessionResponse("true", resolveSession);
    assert.equal(de1.status, 403);
    assert.deepEqual(await de1.json(), { ok: false, code: "ACTOR_NOT_AVAILABLE" });
  }

  // Reporting route handlers explicitly deny partner_account !== undefined with 403 ACTOR_NOT_AVAILABLE
  for (const routeRel of [
    "../../app/api/reporting/detailed-matrix/route.ts",
    "../../app/api/reporting/team-drill-down/route.ts",
    "../../app/api/reporting/team-report/route.ts",
    "../../app/api/reporting/workforce-deep/route.ts",
  ]) {
    const source = readFileSync(new URL(routeRel, import.meta.url), "utf8");
    assert.match(source, /guard\.actor\.partner_account !== undefined/);
    assert.match(source, /apiSessionError\("ACTOR_NOT_AVAILABLE", 403\)/);
  }
});

test("6. Provisioning resume links matching Auth provenance without duplicate create, and rejects mismatched provenance", async () => {
  // 6a. Resume when Auth user already exists with matching account_intent -> no createAuthAccount call
  let createCalls = 0;
  let finalizeArgs = null;
  const resumeRes = await handleAdminProvisionPartner(
    jsonReq("/api/admin/partners/vendor/V1/provision", "POST", {
      reason: "Resume incomplete provision",
      idempotency_key: "k-resume-ok",
    }),
    "vendor",
    "V1",
    "true",
    {
      resolveSession: async () => ({
        actor: { ok: true, actor: makeAdminActor() },
        response_headers: {},
      }),
      repository: makeStubRepo({
        provisionBegin: async () => ({
          ok: true,
          data: {
            intent_id: UUID_INTENT,
            intent_token: UUID_TOKEN,
            state: "IN_FLIGHT",
            resumed: true,
            partner_account_id: UUID_VENDOR_PA,
            partner_kind: "VENDOR",
            partner_id: "V1",
            canonical_code: "v1",
            username: "v1",
            auth_email: "v1@hrpartner.vn",
            display_name: "Vendor One",
          },
        }),
        provisionFinalize: async (args) => {
          finalizeArgs = args;
          return {
            ok: true,
            data: {
              partner_account_id: UUID_VENDOR_PA,
              partner_kind: "VENDOR",
              partner_id: "V1",
              canonical_code: "v1",
              username: "v1",
              app_user_id: UUID_VENDOR_APP,
              auth_subject: UUID_VENDOR_AUTH,
              account_state: "ACTIVE",
              activated_at: "2026-11-28T10:00:00Z",
              activation_expires_at: null,
              must_change_password: false,
              version: 2,
              revision_id: UUID_REV,
              intent_id: UUID_INTENT,
            },
          };
        },
      }),
      auth: {
        createAuthAccount: async () => {
          createCalls += 1;
          return { kind: "created", auth_subject: UUID_VENDOR_AUTH };
        },
        findAuthUserByLoginId: async (q) => {
          assert.deepEqual(q, { login_id: "v1", intent_token: UUID_TOKEN });
          return { kind: "match", auth_subject: UUID_VENDOR_AUTH };
        },
        readAuthUserProvenance: async () => ({ kind: "match" }),
      },
      nowMs: () => Date.parse("2026-11-28T10:00:00.000Z"),
    },
  );
  assert.equal(resumeRes.status, 200);
  assert.equal(createCalls, 0, "Resumed provision must NOT create a duplicate Auth user");
  assert.equal(finalizeArgs.created_auth_subject, UUID_VENDOR_AUTH);
  assert.equal(finalizeArgs.activation_code_hash, null);
  assert.equal(finalizeArgs.activation_expires_at, null);
  const resumeBody = await resumeRes.json();
  assert.equal(resumeBody.provision.resumed, true);
  assert.equal(resumeBody.provision.account_state, "ACTIVE");
  assert.equal(resumeBody.provision.must_change_password, false);
  assert.equal(resumeBody.provision.activation_code, undefined);
  assert.equal(resumeBody.provision.initial_password, undefined);
  assert.equal(JSON.stringify(resumeBody).includes(PARTNER_INITIAL_PASSWORD), false);

  // 6b. Mismatched provenance fails closed (409 PARTNER_CONFLICT)
  const mismatchRes = await handleAdminProvisionPartner(
    jsonReq("/api/admin/partners/vendor/V1/provision", "POST", {
      idempotency_key: "k-resume-mismatch",
    }),
    "vendor",
    "V1",
    "true",
    {
      resolveSession: async () => ({
        actor: { ok: true, actor: makeAdminActor() },
        response_headers: {},
      }),
      repository: makeStubRepo({
        provisionBegin: async () => ({
          ok: true,
          data: {
            intent_id: UUID_INTENT,
            intent_token: UUID_TOKEN,
            state: "IN_FLIGHT",
            resumed: true,
            partner_account_id: UUID_VENDOR_PA,
            partner_kind: "VENDOR",
            partner_id: "V1",
            canonical_code: "v1",
            username: "v1",
            auth_email: "v1@hrpartner.vn",
            display_name: "Vendor One",
          },
        }),
      }),
      auth: {
        createAuthAccount: async () => ({ kind: "failure", code: "already_exists" }),
        findAuthUserByLoginId: async () => ({ kind: "mismatch", auth_subject: UUID_BI_AUTH }),
        readAuthUserProvenance: async () => ({ kind: "mismatch" }),
      },
    },
  );
  assert.equal(mismatchRes.status, 409);
  assert.deepEqual(await mismatchRes.json(), { ok: false, code: "PARTNER_CONFLICT" });
});

test("7. BI employee regression: login with username or email yields exact 5-key actorProjection without partner_account", async () => {
  const biRawRecord = {
    auth_subject: UUID_BI_AUTH,
    app_user_id: UUID_BI_APP,
    display_name: "Nguyễn Văn BI",
    enabled: true,
    capabilities: ["entry_create", "entry_own"],
    recruiter_links: [{ app_user_id: UUID_BI_APP, recruiter_id: UUID_REC, verified: true }],
    teams: [],
    team_scope_grants: [],
    all_scope_grants: [],
  };

  for (const identifier of ["vinhnt.td", "vinhnt.td@hrpartner.vn"]) {
    let seenEmail = null;
    const res = await createAuthLoginResponse(
      jsonReq("/api/auth/login", "POST", { email: identifier, password: "EmployeePassword!1" }),
      {
        createClient: async () => ({
          auth: {
            signInWithPassword: async (input) => {
              seenEmail = input.email;
              return { data: { user: { id: UUID_BI_AUTH } }, error: null };
            },
            getUser: async () => ({ data: { user: { id: UUID_BI_AUTH } }, error: null }),
            signOut: async () => ({ error: null }),
          },
        }),
        repository: { loadByAuthSubject: async () => biRawRecord },
        resolveActor,
        now: () => "2026-11-28T12:00:00.000Z",
      },
    );
    assert.equal(res.status, 200);
    assert.equal(seenEmail, "vinhnt.td@hrpartner.vn");
    const json = await res.json();
    assert.deepEqual(Object.keys(json.actor).sort(), [
      "app_user_id",
      "capabilities",
      "display_name",
      "scopes",
      "self_recruiter_suggestion",
    ]);
    assert.equal(JSON.stringify(json.actor).includes("partner_account"), false);
  }
});

test("8. Concurrent API activation acquires one lease without calling Auth twice, and mid-flight expired/rotated finalize rejects", async () => {
  let leaseHolder = null;
  let authResetCount = 0;
  let releaseBarrier;
  const barrier = new Promise((resolve) => {
    releaseBarrier = resolve;
  });
  let enterBarrier;
  const enteredBarrier = new Promise((resolve) => {
    enterBarrier = resolve;
  });

  const concurrentRepo = makeStubRepo({
    activateBegin: async () => {
      if (leaseHolder !== null) {
        return { ok: true, data: { ok: false, error_code: "PARTNER_ACTIVATION_IN_PROGRESS" } };
      }
      leaseHolder = UUID_TOKEN;
      return {
        ok: true,
        data: {
          ok: true,
          partner_account_id: UUID_VENDOR_PA,
          partner_kind: "VENDOR",
          vendor_id: "V1",
          collaborator_id: null,
          partner_id: "V1",
          canonical_code: "v1",
          username: "v1",
          app_user_id: UUID_VENDOR_APP,
          auth_subject: UUID_VENDOR_AUTH,
          claim_id: UUID_TOKEN,
        },
      };
    },
    activateFinalize: async () => {
      leaseHolder = null;
      return {
        ok: true,
        data: {
          ok: true,
          partner_account_id: UUID_VENDOR_PA,
          partner_kind: "VENDOR",
          vendor_id: "V1",
          collaborator_id: null,
          partner_id: "V1",
          canonical_code: "v1",
          username: "v1",
          app_user_id: UUID_VENDOR_APP,
          auth_subject: UUID_VENDOR_AUTH,
          account_state: "ACTIVE",
          must_change_password: false,
          activated_at: "2026-11-28T10:30:00Z",
          password_changed_at: "2026-11-28T10:30:00Z",
        },
      };
    },
  });

  const concurrentAuth = {
    resetAuthPassword: async () => {
      authResetCount += 1;
      enterBarrier();
      await barrier;
      return { kind: "applied" };
    },
  };

  const p1 = handleActivatePartner(
    jsonReq("/api/auth/activate-partner", "POST", {
      code: "V1",
      activation_code: "CONCURRENT-ACT-1",
      new_password: "ConcurrentPassword!1",
      confirm_password: "ConcurrentPassword!1",
    }),
    "true",
    { repository: concurrentRepo, auth: concurrentAuth },
  );
  await enteredBarrier;

  const p2 = handleActivatePartner(
    jsonReq("/api/auth/activate-partner", "POST", {
      code: "V1",
      activation_code: "CONCURRENT-ACT-1",
      new_password: "ConcurrentPassword!2",
      confirm_password: "ConcurrentPassword!2",
    }),
    "true",
    { repository: concurrentRepo, auth: concurrentAuth },
  );

  const res2 = await p2;
  releaseBarrier();
  const res1 = await p1;

  assert.equal(res1.status, 200);
  assert.equal(res2.status, 409);
  assert.deepEqual(await res2.json(), { ok: false, code: "PARTNER_ACTIVATION_IN_PROGRESS" });
  assert.equal(authResetCount, 1, "Auth resetAuthPassword must only be called once");

  // Mid-flight expired or admin-rotated activation code returns 403 PARTNER_ACTIVATION_INVALID
  const midFlightInvalidRes = await handleActivatePartner(
    jsonReq("/api/auth/activate-partner", "POST", {
      code: "V1",
      activation_code: "ROTATED-MID-FLIGHT",
      new_password: "NewPassword!2026",
      confirm_password: "NewPassword!2026",
    }),
    "true",
    {
      repository: makeStubRepo({
        activateFinalize: async () => ({
          ok: true,
          data: { ok: false, error_code: "PARTNER_ACTIVATION_INVALID" },
        }),
      }),
      auth: { resetAuthPassword: async () => ({ kind: "applied" }) },
    },
  );
  assert.equal(midFlightInvalidRes.status, 403);
  assert.deepEqual(await midFlightInvalidRes.json(), { ok: false, code: "PARTNER_ACTIVATION_INVALID" });
});

test("9. Simulated DB timeout on activateFinalize retries once, releases to INDETERMINATE keeping account locked, and safe retry completes", async () => {
  let state = "PENDING_ACTIVATION";
  let enabled = false;
  let activatedAt = null;
  let finalizeCalls = 0;
  let failFinalizeCount = 2;
  const releases = [];
  let claimCounter = 0;

  const statefulRepo = makeStubRepo({
    activateBegin: async () => {
      claimCounter += 1;
      return {
        ok: true,
        data: {
          ok: true,
          partner_account_id: UUID_VENDOR_PA,
          partner_kind: "VENDOR",
          vendor_id: "V1",
          collaborator_id: null,
          partner_id: "V1",
          canonical_code: "v1",
          username: "v1",
          app_user_id: UUID_VENDOR_APP,
          auth_subject: UUID_VENDOR_AUTH,
          claim_id: `00000000-0000-4000-8000-${String(claimCounter).padStart(12, "0")}`,
        },
      };
    },
    activateFinalize: async () => {
      finalizeCalls += 1;
      if (failFinalizeCount > 0) {
        failFinalizeCount -= 1;
        return { ok: false, code: "PARTNER_UNAVAILABLE" };
      }
      state = "ACTIVE";
      enabled = true;
      activatedAt = "2026-11-28T10:40:00Z";
      return {
        ok: true,
        data: {
          ok: true,
          partner_account_id: UUID_VENDOR_PA,
          partner_kind: "VENDOR",
          vendor_id: "V1",
          collaborator_id: null,
          partner_id: "V1",
          canonical_code: "v1",
          username: "v1",
          app_user_id: UUID_VENDOR_APP,
          auth_subject: UUID_VENDOR_AUTH,
          account_state: "ACTIVE",
          must_change_password: false,
          activated_at: activatedAt,
          password_changed_at: activatedAt,
        },
      };
    },
    activateRelease: async (input) => {
      releases.push(input);
      return { ok: true, data: { ok: true, outcome: input.outcome } };
    },
  });

  // 9a. 2 consecutive PARTNER_UNAVAILABLE -> retries once (2 finalize calls), releases to INDETERMINATE, returns 503
  const indetRes = await handleActivatePartner(
    jsonReq("/api/auth/activate-partner", "POST", {
      code: "V1",
      activation_code: "INDET-ACT-123",
      new_password: "IndetPassword!1",
      confirm_password: "IndetPassword!1",
    }),
    "true",
    {
      repository: statefulRepo,
      auth: { resetAuthPassword: async () => ({ kind: "applied" }) },
    },
  );
  assert.equal(indetRes.status, 503);
  assert.deepEqual(await indetRes.json(), { ok: false, code: "PARTNER_ACTIVATION_INDETERMINATE" });
  assert.equal(finalizeCalls, 2);
  assert.equal(releases.length, 1);
  assert.equal(releases[0].outcome, "INDETERMINATE");
  assert.equal(state, "PENDING_ACTIVATION");
  assert.equal(enabled, false);

  // During INDETERMINATE, login with hrp@123 is STILL blocked (403 ACCOUNT_PENDING_ACTIVATION + local signOut)
  let indetSignOuts = 0;
  const indetLoginRes = await createAuthLoginResponse(
    jsonReq("/api/auth/login", "POST", { email: "V1", password: PARTNER_INITIAL_PASSWORD, login_mode: "partner" }),
    {
      createClient: async () => ({
        auth: {
          signInWithPassword: async () => ({ data: { user: { id: UUID_VENDOR_AUTH } }, error: null }),
          getUser: async () => ({ data: { user: { id: UUID_VENDOR_AUTH } }, error: null }),
          signOut: async () => {
            indetSignOuts += 1;
            return { error: null };
          },
        },
      }),
      repository: {
        loadByAuthSubject: async () =>
          makePartnerRawRecord({
            auth_subject: UUID_VENDOR_AUTH,
            app_user_id: UUID_VENDOR_APP,
            partner_account_id: UUID_VENDOR_PA,
            partner_kind: "VENDOR",
            partner_id: "V1",
            canonical_code: "v1",
            display_name: "Vendor One",
            enabled,
            partner_active: true,
            account_state: state,
            must_change_password: false,
            activated_at: activatedAt,
          }),
      },
      resolveActor,
      now: () => "2026-11-28T10:39:00.000Z",
    },
  );
  assert.equal(indetLoginRes.status, 403);
  assert.deepEqual(await indetLoginRes.json(), { ok: false, code: "ACCOUNT_PENDING_ACTIVATION" });
  assert.equal(indetSignOuts, 1);

  // 9b. 1 transient PARTNER_UNAVAILABLE on safe retry -> bounded retry succeeds (200 ACTIVE)
  finalizeCalls = 0;
  failFinalizeCount = 1;
  const retryRes = await handleActivatePartner(
    jsonReq("/api/auth/activate-partner", "POST", {
      code: "V1",
      activation_code: "INDET-ACT-123",
      new_password: "IndetPassword!1",
      confirm_password: "IndetPassword!1",
    }),
    "true",
    {
      repository: statefulRepo,
      auth: { resetAuthPassword: async () => ({ kind: "applied" }) },
    },
  );
  assert.equal(retryRes.status, 200);
  assert.equal(finalizeCalls, 2);
  assert.deepEqual(await retryRes.json(), {
    ok: true,
    partner_kind: "VENDOR",
    partner_code: "V1",
    account_state: "ACTIVE",
    must_change_password: false,
  });
  assert.equal(state, "ACTIVE");
  assert.equal(enabled, true);
});

test("10. P1 slow-Auth (>60s) concurrent activation blocks second Auth write until prior write finishes (same process & cross-instance)", async () => {
  // 10a. Same-process slow resetAuthPassword even after DB claim_expired=true (>60s elapsed):
  //      second attempt MUST NOT call resetAuthPassword with P2; final password stays P1.
  const firstPassword = "FirstUserPass!2026";
  const secondPassword = "SecondAttemptPass!99";
  let authPasswordInStore = PARTNER_INITIAL_PASSWORD;
  let authClaimInStore = null;
  let resetCalls = 0;
  let activeClaimId = null;

  let signalAuthStarted;
  const authStarted = new Promise((resolve) => {
    signalAuthStarted = resolve;
  });
  let finishSlowAuth;
  const slowAuthGate = new Promise((resolve) => {
    finishSlowAuth = resolve;
  });

  const slowSameProcessRepo = makeStubRepo({
    activateBegin: async () => {
      if (activeClaimId !== null) {
        return {
          ok: true,
          data: {
            ok: false,
            error_code: "PARTNER_ACTIVATION_IN_PROGRESS",
            pending_claim: {
              partner_account_id: UUID_VENDOR_PA,
              claim_id: activeClaimId,
              auth_subject: UUID_VENDOR_AUTH,
              claim_status: "IN_FLIGHT",
              claim_expired: true,
            },
          },
        };
      }
      activeClaimId = "61616161-6161-4161-8161-616161616161";
      return {
        ok: true,
        data: {
          ok: true,
          partner_account_id: UUID_VENDOR_PA,
          partner_kind: "VENDOR",
          vendor_id: "V1",
          collaborator_id: null,
          partner_id: "V1",
          canonical_code: "v1",
          username: "v1",
          app_user_id: UUID_VENDOR_APP,
          auth_subject: UUID_VENDOR_AUTH,
          claim_id: activeClaimId,
        },
      };
    },
    activateFinalize: async (input) => {
      assert.equal(input.claim_id, activeClaimId);
      activeClaimId = null;
      return {
        ok: true,
        data: {
          ok: true,
          partner_account_id: UUID_VENDOR_PA,
          partner_kind: "VENDOR",
          vendor_id: "V1",
          collaborator_id: null,
          partner_id: "V1",
          canonical_code: "v1",
          username: "v1",
          app_user_id: UUID_VENDOR_APP,
          auth_subject: UUID_VENDOR_AUTH,
          account_state: "ACTIVE",
          must_change_password: false,
          activated_at: "2026-11-28T11:02:00Z",
          password_changed_at: "2026-11-28T11:02:00Z",
        },
      };
    },
  });

  const slowAuthDeps = {
    repository: slowSameProcessRepo,
    auth: {
      resetAuthPassword: async (input) => {
        resetCalls += 1;
        if (resetCalls === 1) {
          signalAuthStarted();
          await slowAuthGate;
        }
        authPasswordInStore = input.password;
        authClaimInStore = input.activation_claim_id ?? null;
        return { kind: "applied" };
      },
      readPartnerActivationClaim: async ({ claim_id }) =>
        authClaimInStore === claim_id ? { kind: "applied" } : { kind: "not_applied" },
    },
  };

  const req1 = handleActivatePartner(
    jsonReq("/api/auth/activate-partner", "POST", {
      code: "V1",
      activation_code: "SLOW-ACT-CODE-1",
      new_password: firstPassword,
      confirm_password: firstPassword,
    }),
    "true",
    slowAuthDeps,
  );
  await authStarted;

  const req2 = await handleActivatePartner(
    jsonReq("/api/auth/activate-partner", "POST", {
      code: "V1",
      activation_code: "SLOW-ACT-CODE-1",
      new_password: secondPassword,
      confirm_password: secondPassword,
    }),
    "true",
    slowAuthDeps,
  );
  assert.equal(req2.status, 409);
  const req2Body = await req2.text();
  assert.deepEqual(JSON.parse(req2Body), { ok: false, code: "PARTNER_ACTIVATION_IN_PROGRESS" });
  assert.equal(req2Body.includes("pending_claim"), false, "pending_claim must never leak in HTTP response");
  assert.equal(req2Body.includes(UUID_VENDOR_AUTH), false, "auth_subject must never leak in HTTP response");
  assert.equal(resetCalls, 1, "Second request past 60s MUST NOT issue a second Auth password write");

  finishSlowAuth();
  const res1 = await req1;
  assert.equal(res1.status, 200);
  assert.equal(authPasswordInStore, firstPassword, "User's first password must survive without P2 overwrite");
  assert.equal(resetCalls, 1);

  // 10b. Cross-instance simulation (local inFlight set empty) while DB claim_expired=true & Auth still has NOT written claim:
  //      readPartnerActivationClaim returns not_applied -> still blocked, zero second Auth write!
  const remoteClaimId = "71717171-7171-4171-8171-717171717171";
  let crossInstanceResetCalls = 0;
  let crossInstanceClaimReads = 0;
  const crossInstanceRes = await handleActivatePartner(
    jsonReq("/api/auth/activate-partner", "POST", {
      code: "V1",
      activation_code: "SLOW-ACT-CODE-1",
      new_password: secondPassword,
      confirm_password: secondPassword,
    }),
    "true",
    {
      repository: makeStubRepo({
        activateBegin: async () => ({
          ok: true,
          data: {
            ok: false,
            error_code: "PARTNER_ACTIVATION_IN_PROGRESS",
            pending_claim: {
              partner_account_id: UUID_VENDOR_PA,
              claim_id: remoteClaimId,
              auth_subject: UUID_VENDOR_AUTH,
              claim_status: "IN_FLIGHT",
              claim_expired: true,
            },
          },
        }),
      }),
      auth: {
        resetAuthPassword: async () => {
          crossInstanceResetCalls += 1;
          return { kind: "applied" };
        },
        readPartnerActivationClaim: async ({ auth_subject, claim_id }) => {
          crossInstanceClaimReads += 1;
          assert.equal(auth_subject, UUID_VENDOR_AUTH);
          assert.equal(claim_id, remoteClaimId);
          return { kind: "not_applied" };
        },
      },
    },
  );
  assert.equal(crossInstanceClaimReads, 1);
  assert.equal(crossInstanceRes.status, 409);
  assert.deepEqual(await crossInstanceRes.json(), { ok: false, code: "PARTNER_ACTIVATION_IN_PROGRESS" });
  assert.equal(crossInstanceResetCalls, 0);
});

test("11. INDETERMINATE recovery requires proven Auth completion (AUTH_CONFIRMED_FINISHED) before retry", async () => {
  const claim1 = "81818181-8181-4181-8181-818181818181";
  const claim2 = "82828282-8282-4282-8282-828282828282";
  let pendingClaim = {
    partner_account_id: UUID_VENDOR_PA,
    claim_id: claim1,
    auth_subject: UUID_VENDOR_AUTH,
    claim_status: "INDETERMINATE",
    claim_expired: false,
  };
  let authClaimStatus = "not_applied";
  const order = [];

  const repo = makeStubRepo({
    activateBegin: async () => {
      if (pendingClaim) {
        return {
          ok: true,
          data: {
            ok: false,
            error_code: "PARTNER_ACTIVATION_INDETERMINATE",
            pending_claim: pendingClaim,
          },
        };
      }
      order.push("begin:claim2");
      return {
        ok: true,
        data: {
          ok: true,
          partner_account_id: UUID_VENDOR_PA,
          partner_kind: "VENDOR",
          vendor_id: "V1",
          collaborator_id: null,
          partner_id: "V1",
          canonical_code: "v1",
          username: "v1",
          app_user_id: UUID_VENDOR_APP,
          auth_subject: UUID_VENDOR_AUTH,
          claim_id: claim2,
        },
      };
    },
    activateRelease: async (input) => {
      order.push(`release:${input.outcome}:${input.claim_id}`);
      if (input.outcome === "AUTH_CONFIRMED_FINISHED" && input.claim_id === claim1) {
        pendingClaim = null;
      }
      return { ok: true, data: { ok: true, outcome: input.outcome } };
    },
    activateFinalize: async (input) => {
      order.push(`finalize:${input.claim_id}`);
      return {
        ok: true,
        data: {
          ok: true,
          partner_account_id: UUID_VENDOR_PA,
          partner_kind: "VENDOR",
          vendor_id: "V1",
          collaborator_id: null,
          partner_id: "V1",
          canonical_code: "v1",
          username: "v1",
          app_user_id: UUID_VENDOR_APP,
          auth_subject: UUID_VENDOR_AUTH,
          account_state: "ACTIVE",
          must_change_password: false,
          activated_at: "2026-11-28T11:10:00Z",
          password_changed_at: "2026-11-28T11:10:00Z",
        },
      };
    },
  });

  let resetCalls = 0;
  const auth = {
    resetAuthPassword: async (input) => {
      resetCalls += 1;
      order.push(`reset:${input.activation_claim_id}`);
      return { kind: "applied" };
    },
    readPartnerActivationClaim: async () => ({ kind: authClaimStatus }),
  };

  // While Auth write is not yet confirmed applied (or check is unknown), retry MUST remain blocked
  for (const probeKind of ["not_applied", "unknown"]) {
    authClaimStatus = probeKind;
    const blocked = await handleActivatePartner(
      jsonReq("/api/auth/activate-partner", "POST", {
        code: "V1",
        activation_code: "INDET-ACT-RECOVERY",
        new_password: "RecoveredPassword!1",
        confirm_password: "RecoveredPassword!1",
      }),
      "true",
      { repository: repo, auth },
    );
    assert.equal(blocked.status, 503);
    assert.deepEqual(await blocked.json(), { ok: false, code: "PARTNER_ACTIVATION_INDETERMINATE" });
    assert.equal(resetCalls, 0);
  }

  // Once Auth confirms claim1 landed, retry releases claim1 with AUTH_CONFIRMED_FINISHED and completes on claim2
  authClaimStatus = "applied";
  const okRes = await handleActivatePartner(
    jsonReq("/api/auth/activate-partner", "POST", {
      code: "V1",
      activation_code: "INDET-ACT-RECOVERY",
      new_password: "RecoveredPassword!1",
      confirm_password: "RecoveredPassword!1",
    }),
    "true",
    { repository: repo, auth },
  );
  assert.equal(okRes.status, 200);
  assert.deepEqual(order, [
    `release:AUTH_CONFIRMED_FINISHED:${claim1}`,
    "begin:claim2",
    `reset:${claim2}`,
    `finalize:${claim2}`,
  ]);
  assert.equal(resetCalls, 1);
});

test("12. Admin rotate & deactivate preserve slow-Auth activation lock until Auth finishes", async () => {
  const firstPassword = "SlowUserPass!2026";
  const claimId = "91919191-9191-4191-8191-919191919191";
  let parentActive = true;
  let activeClaimId = null;
  let claimStatus = null;
  const releases = [];

  let signalAuthStarted;
  const authStarted = new Promise((resolve) => {
    signalAuthStarted = resolve;
  });
  let finishSlowAuth;
  const slowAuthGate = new Promise((resolve) => {
    finishSlowAuth = resolve;
  });

  const adminRotateRepo = makeStubRepo({
    activateBegin: async () => {
      activeClaimId = claimId;
      claimStatus = "IN_FLIGHT";
      return {
        ok: true,
        data: {
          ok: true,
          partner_account_id: UUID_VENDOR_PA,
          partner_kind: "VENDOR",
          vendor_id: "V1",
          collaborator_id: null,
          partner_id: "V1",
          canonical_code: "v1",
          username: "v1",
          app_user_id: UUID_VENDOR_APP,
          auth_subject: UUID_VENDOR_AUTH,
          claim_id: claimId,
        },
      };
    },
    rotateActivation: async () => {
      if (activeClaimId !== null) {
        return {
          ok: false,
          code: "PARTNER_ACTIVATION_IN_PROGRESS",
          pending_claim: {
            partner_account_id: UUID_VENDOR_PA,
            claim_id: activeClaimId,
            auth_subject: UUID_VENDOR_AUTH,
            claim_status: claimStatus ?? "IN_FLIGHT",
            claim_expired: false,
          },
        };
      }
      return {
        ok: true,
        data: {
          partner_account_id: UUID_VENDOR_PA,
          partner_kind: "VENDOR",
          vendor_id: "V1",
          collaborator_id: null,
          partner_id: "V1",
          canonical_code: "v1",
          account_state: "PENDING_ACTIVATION",
          app_user_id: UUID_VENDOR_APP,
          username: "v1",
          activated_at: null,
          must_change_password: true,
          password_changed_at: null,
          activation_expires_at: "2026-12-05T10:00:00Z",
          activation_attempts: 0,
          version: 4,
        },
      };
    },
    activateFinalize: async () => {
      if (!parentActive) {
        return { ok: true, data: { ok: false, error_code: "PARTNER_ACTIVATION_INVALID" } };
      }
      activeClaimId = null;
      claimStatus = null;
      return {
        ok: true,
        data: {
          ok: true,
          partner_account_id: UUID_VENDOR_PA,
          partner_kind: "VENDOR",
          vendor_id: "V1",
          collaborator_id: null,
          partner_id: "V1",
          canonical_code: "v1",
          username: "v1",
          app_user_id: UUID_VENDOR_APP,
          auth_subject: UUID_VENDOR_AUTH,
          account_state: "ACTIVE",
          must_change_password: false,
          activated_at: "2026-11-28T11:20:00Z",
          password_changed_at: "2026-11-28T11:20:00Z",
        },
      };
    },
    activateRelease: async (input) => {
      releases.push(input);
      if (input.outcome === "AUTH_CONFIRMED_FINISHED" && input.claim_id === activeClaimId) {
        activeClaimId = null;
        claimStatus = null;
      }
      return { ok: true, data: { ok: true, outcome: input.outcome } };
    },
  });

  let readClaimCalls = 0;
  const reqAct = handleActivatePartner(
    jsonReq("/api/auth/activate-partner", "POST", {
      code: "V1",
      activation_code: "ADMIN-LOCK-ACT-1",
      new_password: firstPassword,
      confirm_password: firstPassword,
    }),
    "true",
    {
      repository: adminRotateRepo,
      auth: {
        resetAuthPassword: async () => {
          signalAuthStarted();
          await slowAuthGate;
          return { kind: "applied" };
        },
        readPartnerActivationClaim: async () => ({ kind: "not_applied" }),
      },
    },
  );
  await authStarted;

  // 12a. While slow Auth write is running in-process, admin rotate MUST be rejected (409) without releasing claim or calling readPartnerActivationClaim
  const rotateDuringInFlight = await handleAdminRotatePartnerActivationCode(
    jsonReq("/api/admin/partners/vendor/V1/activation-code", "POST", {
      reason: "Try rotate during slow Auth",
      idempotency_key: "15151515-1515-4151-8151-151515151515",
    }),
    "vendor",
    "V1",
    "true",
    {
      resolveSession: async () => ({
        actor: { ok: true, actor: makeAdminActor() },
        response_headers: {},
      }),
      repository: adminRotateRepo,
      activationAuth: {
        readPartnerActivationClaim: async () => {
          readClaimCalls += 1;
          return { kind: "not_applied" };
        },
      },
    },
  );
  assert.equal(rotateDuringInFlight.status, 409);
  const rotateBodyText = await rotateDuringInFlight.text();
  assert.deepEqual(JSON.parse(rotateBodyText), { ok: false, code: "PARTNER_ACTIVATION_IN_PROGRESS" });
  assert.equal(rotateBodyText.includes("pending_claim"), false);
  assert.equal(rotateBodyText.includes(UUID_VENDOR_AUTH), false);
  assert.equal(readClaimCalls, 0);
  assert.equal(releases.length, 0);

  // Simulate admin deactivating V1 mid-flight (parentActive = false, claim STILL preserved), then Auth finishes:
  // activateFinalize rejects with PARTNER_ACTIVATION_INVALID AND releases claim via AUTH_CONFIRMED_FINISHED!
  parentActive = false;
  finishSlowAuth();
  const actAfterDeactRes = await reqAct;
  assert.equal(actAfterDeactRes.status, 403);
  assert.deepEqual(await actAfterDeactRes.json(), { ok: false, code: "PARTNER_ACTIVATION_INVALID" });
  assert.equal(releases.length, 1);
  assert.equal(releases[0].outcome, "AUTH_CONFIRMED_FINISHED");
  assert.equal(releases[0].claim_id, claimId);

  // Now admin reactivates V1 and rotates cleanly -> 200
  parentActive = true;
  const rotateAfterFinish = await handleAdminRotatePartnerActivationCode(
    jsonReq("/api/admin/partners/vendor/V1/activation-code", "POST", {
      reason: "Rotate after Auth finished",
      idempotency_key: "16161616-1616-4161-8161-161616161616",
    }),
    "vendor",
    "V1",
    "true",
    {
      resolveSession: async () => ({
        actor: { ok: true, actor: makeAdminActor() },
        response_headers: {},
      }),
      repository: adminRotateRepo,
      activationAuth: {
        readPartnerActivationClaim: async () => ({ kind: "not_applied" }),
      },
    },
  );
  assert.equal(rotateAfterFinish.status, 200);

  // 12b. Cross-instance expired/INDETERMINATE claim: admin rotate stays blocked on not_applied/unknown,
  //      and ONLY succeeds after readPartnerActivationClaim returns applied + AUTH_CONFIRMED_FINISHED release
  const remoteClaimId = "92929292-9292-4292-8292-929292929292";
  let remotePending = {
    partner_account_id: UUID_VENDOR_PA,
    claim_id: remoteClaimId,
    auth_subject: UUID_VENDOR_AUTH,
    claim_status: "INDETERMINATE",
    claim_expired: true,
  };
  let remoteAuthState = "not_applied";
  const remoteReleases = [];
  const remoteRepo = makeStubRepo({
    rotateActivation: async () =>
      remotePending
        ? {
            ok: false,
            code: "PARTNER_ACTIVATION_IN_PROGRESS",
            pending_claim: remotePending,
          }
        : {
            ok: true,
            data: {
              partner_account_id: UUID_VENDOR_PA,
              partner_kind: "VENDOR",
              vendor_id: "V1",
              collaborator_id: null,
              partner_id: "V1",
              canonical_code: "v1",
              account_state: "PENDING_ACTIVATION",
              app_user_id: UUID_VENDOR_APP,
              username: "v1",
              activated_at: null,
              must_change_password: true,
              password_changed_at: null,
              activation_expires_at: "2026-12-05T10:00:00Z",
              activation_attempts: 0,
              version: 5,
            },
          },
    activateRelease: async (input) => {
      remoteReleases.push(input);
      if (input.outcome === "AUTH_CONFIRMED_FINISHED" && input.claim_id === remoteClaimId) {
        remotePending = null;
      }
      return { ok: true, data: { ok: true, outcome: input.outcome } };
    },
  });

  for (const probe of ["not_applied", "unknown"]) {
    remoteAuthState = probe;
    const blockedRotate = await handleAdminRotatePartnerActivationCode(
      jsonReq("/api/admin/partners/vendor/V1/activation-code", "POST", {
        idempotency_key: `17171717-1717-4171-8171-${probe === "unknown" ? "171717171718" : "171717171717"}`,
      }),
      "vendor",
      "V1",
      "true",
      {
        resolveSession: async () => ({
          actor: { ok: true, actor: makeAdminActor() },
          response_headers: {},
        }),
        repository: remoteRepo,
        activationAuth: { readPartnerActivationClaim: async () => ({ kind: remoteAuthState }) },
      },
    );
    assert.equal(blockedRotate.status, 409);
    assert.deepEqual(await blockedRotate.json(), { ok: false, code: "PARTNER_ACTIVATION_IN_PROGRESS" });
    assert.equal(remoteReleases.length, 0);
  }

  remoteAuthState = "applied";
  const okRemoteRotate = await handleAdminRotatePartnerActivationCode(
    jsonReq("/api/admin/partners/vendor/V1/activation-code", "POST", {
      idempotency_key: "18181818-1818-4181-8181-181818181818",
    }),
    "vendor",
    "V1",
    "true",
    {
      resolveSession: async () => ({
        actor: { ok: true, actor: makeAdminActor() },
        response_headers: {},
      }),
      repository: remoteRepo,
      activationAuth: { readPartnerActivationClaim: async () => ({ kind: remoteAuthState }) },
    },
  );
  assert.equal(okRemoteRotate.status, 200);
  assert.equal(remoteReleases.length, 1);
  assert.equal(remoteReleases[0].outcome, "AUTH_CONFIRMED_FINISHED");
  assert.equal(remoteReleases[0].claim_id, remoteClaimId);
});

test("9. Worker 4-way isolation & non-admin shared external provisioning access", async () => {
  const workerActor = {
    auth_subject: "12121212-1212-4121-8121-121212121212",
    app_user_id: "13131313-1313-4131-8131-131313131313",
    display_name: "Worker Portal User",
    enabled: true,
    capabilities: [],
    scopes: [{ kind: "own", reference: "13131313-1313-4131-8131-131313131313", valid_from: "0001-01-01", valid_to: null }],
    effective_grants: [],
    self_recruiter_suggestion: null,
    worker_account: {
      worker_account_id: "14141414-1414-4141-8141-141414141414",
      cccd_masked: "********1234",
      cccd_last4: "1234",
      account_state: "ACTIVE",
      activated_at: "2026-12-01T00:00:00Z",
      must_change_password: true,
      password_changed_at: null,
      verified_episode_count: 1,
    },
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };
  const workerSession = async () => ({ actor: { ok: true, actor: workerActor }, response_headers: {} });

  // Worker rejected on Partner admin & portal surfaces
  assert.equal(
    (await handleAdminPartnerConflicts(jsonReq("/api/admin/partners/conflicts"), "true", {
      resolveSession: workerSession,
      repository: makeStubRepo(),
    })).status,
    403,
  );
  assert.equal(
    (await handleAdminProvisionPartner(
      jsonReq("/api/admin/partners/vendor/V1/provision", "POST", { idempotency_key: "k-w-deny" }),
      "vendor",
      "V1",
      "true",
      {
        resolveSession: workerSession,
        repository: makeStubRepo(),
        auth: {
          createAuthAccount: async () => ({ kind: "created", auth_subject: UUID_VENDOR_AUTH }),
          findAuthUserByLoginId: async () => ({ kind: "missing" }),
          readAuthUserProvenance: async () => ({ kind: "match" }),
        },
      },
    )).status,
    403,
  );
  assert.equal(
    (await handleGetPartnerProfile(jsonReq("/api/partner/profile"), "true", {
      resolveSession: workerSession,
      repository: makeStubRepo(),
    })).status,
    403,
  );
  assert.equal(
    (await handleGetPartnerRecruitmentSummary(jsonReq("/api/partner/recruitment/summary"), "true", {
      resolveSession: workerSession,
      repository: makeStubRepo(),
    })).status,
    403,
  );
  assert.equal(
    (await handleGetPartnerWorkers(jsonReq("/api/partner/workers"), "true", {
      resolveSession: workerSession,
      repository: makeStubRepo(),
    })).status,
    403,
  );

  // Worker rejected on all internal BI API surfaces
  assert.equal(
    (await createDirectEntrySessionResponse("true", workerSession)).status,
    403,
  );
  assert.equal(
    (await handleBulletinMobileFeed(jsonReq("/api/bulletins"), "true", {
      resolveSession: workerSession,
      repository: {},
    })).status,
    403,
  );
  assert.equal(
    (await getAttendanceTime(
      jsonReq("/api/attendance/time"),
      {
        ATTENDANCE_ENABLED: "true",
        ATTENDANCE_TIME_TOKEN_SECRET: "att-worker-isolation-test-secret-0123456789abcdef",
        SUPABASE_SECRET_KEY: "sb-secret-distinct-key-for-test",
      },
      {
        resolveSession: workerSession,
      },
    )).status,
    403,
  );
  assert.equal(
    (await handleGetMyLeaveSummary(jsonReq("/api/leave/summary"), "true", {
      resolveSession: workerSession,
      repository: {},
    })).status,
    403,
  );
  assert.equal(
    (await handleRecruitmentPostList(jsonReq("/api/recruitment-posts"), "true", {
      resolveSession: workerSession,
      repository: {},
    })).status,
    403,
  );
  assert.equal(
    (await handleGetSalaryAdvanceContext(jsonReq("/api/salary-advances/context"), "true", {
      resolveSession: workerSession,
      repository: {},
    })).status,
    403,
  );
  assert.equal(
    (await listMyWorkReportObligations(
      jsonReq("/api/work-reports/obligations"),
      "true",
      {
        resolveSession: workerSession,
        repository: {},
      },
    )).status,
    403,
  );

  // Reporting route handlers also deny worker_account !== undefined
  for (const routeRel of [
    "../../app/api/reporting/detailed-matrix/route.ts",
    "../../app/api/reporting/team-drill-down/route.ts",
    "../../app/api/reporting/team-report/route.ts",
    "../../app/api/reporting/workforce-deep/route.ts",
  ]) {
    const source = readFileSync(new URL(routeRel, import.meta.url), "utf8");
    assert.match(source, /guard\.actor\.worker_account !== undefined/);
  }

  // Non-admin with vendor_account_provision / worker_account_provision passes handleAdminPartnerConflicts & handleAdminProvisionPartner cleanly
  const nonAdminProvisionerSession = async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: UUID_BI_AUTH,
        app_user_id: UUID_BI_APP,
        display_name: "HR Provisioner",
        enabled: true,
        capabilities: ["worker_account_provision", "vendor_account_provision"],
        scopes: [{ kind: "all", reference: "all", valid_from: "2026-01-01", valid_to: null }],
        effective_grants: [
          { capability: "worker_account_provision", scope_kind: "ALL", scope_id: null, source_type: "DIRECT_GRANT", source_id: null },
          { capability: "vendor_account_provision", scope_kind: "ALL", scope_id: null, source_type: "DIRECT_GRANT", source_id: null },
        ],
        self_recruiter_suggestion: null,
        session: { provider: "supabase", verification: "getUser", authenticated_at: null },
      },
    },
    response_headers: {},
  });

  const conflictRes = await handleAdminPartnerConflicts(
    jsonReq("/api/admin/partners/conflicts"),
    "true",
    { resolveSession: nonAdminProvisionerSession, repository: makeStubRepo() },
  );
  assert.equal(conflictRes.status, 200);

  const provisionRes = await handleAdminProvisionPartner(
    jsonReq("/api/admin/partners/vendor/V1/provision", "POST", {
      reason: "HR provisioner grants Vendor portal access",
      idempotency_key: "k-non-admin-prov",
    }),
    "vendor",
    "V1",
    "true",
    {
      resolveSession: nonAdminProvisionerSession,
      repository: makeStubRepo(),
      auth: {
        createAuthAccount: async () => ({ kind: "created", auth_subject: UUID_VENDOR_AUTH }),
        findAuthUserByLoginId: async () => ({ kind: "missing" }),
        readAuthUserProvenance: async () => ({ kind: "match" }),
      },
    },
  );
  assert.equal(provisionRes.status, 200);
});

test("vendor portal filter cards enforce explicit mobile single-column track and min-w-0 w-full controls", () => {
  const sharedUiSource = readFileSync(
    new URL("../../components/partner/partner-ui-shared.tsx", import.meta.url),
    "utf8",
  );
  const classMatch = sharedUiSource.match(
    /export const PARTNER_FILTER_CONTROL_CLASS\s*=\s*"([^"]+)";/,
  );
  assert.ok(classMatch, "PARTNER_FILTER_CONTROL_CLASS should be exported");
  const controlTokens = new Set(classMatch[1].split(/\s+/));
  for (const requiredToken of ["block", "w-full", "min-w-0", "max-w-full"]) {
    assert.ok(
      controlTokens.has(requiredToken),
      `PARTNER_FILTER_CONTROL_CLASS missing ${requiredToken}`,
    );
  }

  for (const [relPath, expectedGridCount, expectedControlCount] of [
    ["../../components/partner/vendor-recruitment-view.tsx", 1, 4],
    ["../../components/partner/vendor-workers-view.tsx", 1, 4],
    ["../../components/partner/vendor-finance-portal-view.tsx", 3, 12],
  ]) {
    const source = readFileSync(new URL(relPath, import.meta.url), "utf8");
    const gridMatches = source.match(/grid grid-cols-1 gap-3 sm:grid-cols-/g) ?? [];
    assert.equal(
      gridMatches.length,
      expectedGridCount,
      `${relPath} should declare grid-cols-1 on all ${expectedGridCount} filter grids`,
    );
    assert.ok(
      source.includes('className="flex min-w-0 flex-col gap-1"'),
      `${relPath} should keep min-w-0 on filter field wrappers`,
    );
    const controlMatches = source.match(/className=\{PARTNER_FILTER_CONTROL_CLASS\}/g) ?? [];
    assert.equal(
      controlMatches.length,
      expectedControlCount,
      `${relPath} should bind PARTNER_FILTER_CONTROL_CLASS on all ${expectedControlCount} filter controls`,
    );
  }

  const periodControlsSource = readFileSync(
    new URL(
      "../../components/vendor-finance/finance-accounting-periods-controls.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    periodControlsSource,
    /const PERIOD_FILTER_CONTROL_CLASS\s*=\s*"block w-full min-w-0 max-w-full\b/,
    "FinancePeriodFilterControls should constrain period inputs with block w-full min-w-0 max-w-full",
  );
  assert.match(
    periodControlsSource,
    /grid w-full min-w-0 max-w-full grid-cols-1/,
    "FinancePeriodFilterControls outer container should use mobile single-column grid with min-w-0 max-w-full",
  );
  assert.match(
    periodControlsSource,
    /className="flex min-w-0 max-w-full flex-col gap-1"/,
    "FinancePeriodFilterControls field wrappers should include min-w-0 max-w-full",
  );
});

test("partner profile sanitizes literal 'null' strings on PATCH & GET and exposes partner_code alias", async () => {
  for (const nullToken of ["null", "NULL", "  Null  "]) {
    const parsed = parsePartnerProfilePatchBody({
      display_name: "Vendor Alpha",
      address: nullToken,
      phone: nullToken,
      expected_version: 2,
      idempotency_key: "idem-null-norm",
    });
    assert.equal(parsed.ok, true, nullToken);
    if (parsed.ok) {
      assert.equal(parsed.value.address, null, nullToken);
      assert.equal(parsed.value.phone, null, nullToken);
    }
  }

  let capturedUpdateInput = null;
  const deps = {
    resolveSession: async () => ({
      actor: { ok: true, actor: makeVendorActor() },
      response_headers: {},
    }),
    repository: makeStubRepo({
      getProfile: async () => ({
        ok: true,
        data: {
          partner_account_id: UUID_VENDOR_PA,
          partner_kind: "VENDOR",
          partner_id: "V1",
          code: "V1",
          canonical_code: "v1",
          username: "v1",
          display_name: "Vendor One",
          address: " null ",
          phone: "NULL",
          active: true,
          version: 1,
          account_state: "ACTIVE",
          must_change_password: false,
          activated_at: "2026-11-28T00:00:00Z",
          password_changed_at: "2026-11-28T01:00:00Z",
        },
      }),
      updateProfile: async (input) => {
        capturedUpdateInput = input;
        return {
          ok: true,
          data: {
            partner_account_id: UUID_VENDOR_PA,
            partner_kind: "VENDOR",
            partner_id: "V1",
            code: "V1",
            canonical_code: "v1",
            username: "v1",
            display_name: input.display_name,
            address: input.address,
            phone: input.phone,
            active: true,
            version: input.expected_version + 1,
            account_state: "ACTIVE",
            must_change_password: false,
            activated_at: "2026-11-28T00:00:00Z",
            password_changed_at: "2026-11-28T01:00:00Z",
          },
        };
      },
    }),
  };

  const getRes = await handleGetPartnerProfile(jsonReq("/api/partner/profile"), "true", deps);
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.profile.code, "V1");
  assert.equal(getBody.profile.partner_code, "V1");
  assert.equal(getBody.profile.address, null);
  assert.equal(getBody.profile.phone, null);
  const projectedGet = projectPartnerProfile(getBody.profile);
  assert.ok(projectedGet);
  assert.equal(projectedGet.partner_code, "V1");
  assert.equal(projectedGet.address, null);
  assert.equal(projectedGet.phone, null);

  const patchRes = await handlePatchPartnerProfile(
    jsonReq("/api/partner/profile", "PATCH", {
      display_name: "Vendor One Updated",
      address: "null",
      phone: " NULL ",
      expected_version: 1,
      idempotency_key: "idem-patch-null",
    }),
    "true",
    deps,
  );
  assert.equal(patchRes.status, 200);
  assert.equal(capturedUpdateInput.address, null);
  assert.equal(capturedUpdateInput.phone, null);
  const patchBody = await patchRes.json();
  assert.equal(patchBody.profile.code, "V1");
  assert.equal(patchBody.profile.partner_code, "V1");
  assert.equal(patchBody.profile.address, null);
  assert.equal(patchBody.profile.phone, null);
});

test("SEC-07 & SEC-08: partner provisioning generates distinct cryptographic random passwords (>=14 chars) and reset-password route wires invalidateAuthSessions", async () => {
  const passwords = [];
  for (let i = 0; i < 2; i += 1) {
    const out = await provisionPartnerAccount(
      {
        auth_subject: UUID_ADMIN_AUTH,
        actor_app_user_id: UUID_ADMIN_APP,
        partner_kind: "VENDOR",
        partner_id: `V${i + 10}`,
        reason: "SEC-08 test",
        idempotency_key: `idem-sec08-${i}`,
      },
      {
        repository: {
          async provisionBegin() {
            return {
              ok: true,
              data: {
                intent_id: UUID_INTENT,
                intent_token: UUID_TOKEN,
                state: "IN_FLIGHT",
                resumed: false,
                partner_account_id: UUID_VENDOR_PA,
                partner_kind: "VENDOR",
                partner_id: `V${i + 10}`,
                canonical_code: `v${i + 10}`,
                username: `v${i + 10}`,
                auth_email: `v${i + 10}@hrpartner.vn`,
                display_name: `Vendor ${i + 10}`,
              },
            };
          },
          async provisionFinalize() {
            return {
              ok: true,
              data: {
                partner_account_id: UUID_VENDOR_PA,
                partner_kind: "VENDOR",
                partner_id: `V${i + 10}`,
                canonical_code: `v${i + 10}`,
                username: `v${i + 10}`,
                app_user_id: UUID_VENDOR_APP,
                auth_subject: UUID_VENDOR_AUTH,
                account_state: "ACTIVE",
                activated_at: "2026-12-14T00:00:00.000Z",
                activation_expires_at: null,
                must_change_password: false,
                version: 1,
                revision_id: UUID_REV,
                intent_id: UUID_INTENT,
              },
            };
          },
        },
        auth: {
          async createAuthAccount({ password }) {
            passwords.push(password);
            return { kind: "created", auth_subject: UUID_VENDOR_AUTH };
          },
          async findAuthUserByLoginId() {
            return { kind: "missing" };
          },
          async readAuthUserProvenance() {
            return { kind: "match", auth_subject: UUID_VENDOR_AUTH };
          },
        },
      },
    );
    assert.equal(out.ok, true);
    assert.equal(out.provision.initial_password, passwords[passwords.length - 1]);
  }
  assert.equal(passwords.length, 2);
  assert.notEqual(passwords[0], passwords[1]);
  for (const pw of passwords) {
    assert.ok(pw.length >= 14);
    assert.notEqual(pw.toLowerCase(), "hrp@123");
    assert.match(pw, /[A-Z]/);
    assert.match(pw, /[a-z]/);
    assert.match(pw, /[0-9]/);
    assert.match(pw, /[!@#$%^&*\-_]/);
  }
  const directGen1 = generateInitialAccountPassword();
  const directGen2 = generateInitialAccountPassword();
  assert.notEqual(directGen1, directGen2);
  assert.ok(directGen1.length >= 14);

  // Verify partner reset-password route wires invalidateAuthSessions (SEC-07)
  const routeSrc = readFileSync(
    new URL("../../app/api/admin/partners/[kind]/[code]/reset-password/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(routeSrc, /\binvalidateAuthSessions\b/);

  // SEC-08 UX polish: partner provisioning UI drops obsolete "mật khẩu mặc định" copy and offers immediate reset-password CTA
  const partnerControlsSrc = readFileSync(
    new URL("../../components/admin/partner-account-admin-controls.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(partnerControlsSrc, /mật khẩu mặc định/i);
  assert.match(partnerControlsSrc, /Đặt lại mật khẩu ngay/);
  assert.match(
    partnerControlsSrc,
    /dialog\?\.kind === "provisioned"[\s\S]*setDialog\(\{ kind: "reset-password" \}\)[\s\S]*Đặt lại mật khẩu ngay/,
  );
  assert.match(
    partnerControlsSrc,
    /dialog\?\.kind === "provisioned"[\s\S]*variant="secondary" onClick=\{closeDialog\}>[\s\S]*Đóng/,
  );

  // Item 6: reconciled pre-existing Auth user (created.kind !== "created") MUST omit initial_password
  const reconciledOut = await provisionPartnerAccount(
    {
      auth_subject: UUID_ADMIN_AUTH,
      actor_app_user_id: UUID_ADMIN_APP,
      partner_kind: "VENDOR",
      partner_id: "V1",
      reason: "Reconcile existing auth user",
      idempotency_key: "k-reconcile-no-pw-1",
    },
    {
      repository: makeStubRepo({
        provisionBegin: async () => ({
          ok: true,
          data: {
            intent_id: UUID_INTENT,
            intent_token: UUID_TOKEN,
            state: "IN_FLIGHT",
            resumed: false,
            partner_account_id: UUID_VENDOR_PA,
            partner_kind: "VENDOR",
            partner_id: "V1",
            canonical_code: "v1",
            username: "v1",
            auth_email: "v1@hrpartner.vn",
            display_name: "Vendor One",
          },
        }),
        provisionFinalize: async () => ({
          ok: true,
          data: {
            partner_account_id: UUID_VENDOR_PA,
            partner_kind: "VENDOR",
            partner_id: "V1",
            canonical_code: "v1",
            username: "v1",
            app_user_id: UUID_VENDOR_APP,
            auth_subject: UUID_VENDOR_AUTH,
            account_state: "ACTIVE",
            activated_at: "2026-12-14T00:00:00.000Z",
            activation_expires_at: null,
            must_change_password: false,
            version: 1,
            revision_id: UUID_REV,
            intent_id: UUID_INTENT,
          },
        }),
      }),
      auth: {
        createAuthAccount: async () => ({ kind: "failure", code: "already_exists" }),
        findAuthUserByLoginId: async () => ({ kind: "match", auth_subject: UUID_VENDOR_AUTH }),
        readAuthUserProvenance: async () => ({ kind: "match", auth_subject: UUID_VENDOR_AUTH }),
      },
    },
  );
  assert.equal(reconciledOut.ok, true);
  assert.equal(reconciledOut.provision.initial_password, undefined);
  assert.equal("initial_password" in reconciledOut.provision, false);

  const makeBeginOk = (resumed) => ({
    ok: true,
    data: {
      intent_id: UUID_INTENT,
      intent_token: UUID_TOKEN,
      state: "IN_FLIGHT",
      resumed,
      partner_account_id: UUID_VENDOR_PA,
      partner_kind: "VENDOR",
      partner_id: "V1",
      canonical_code: "v1",
      username: "v1",
      auth_email: "v1@hrpartner.vn",
      display_name: "Vendor One",
    },
  });
  const finalizeOk = {
    ok: true,
    data: {
      partner_account_id: UUID_VENDOR_PA,
      partner_kind: "VENDOR",
      partner_id: "V1",
      canonical_code: "v1",
      username: "v1",
      app_user_id: UUID_VENDOR_APP,
      auth_subject: UUID_VENDOR_AUTH,
      account_state: "ACTIVE",
      activated_at: "2026-12-14T00:00:00.000Z",
      activation_expires_at: null,
      must_change_password: false,
      version: 1,
      revision_id: UUID_REV,
      intent_id: UUID_INTENT,
    },
  };
  const baseInput = {
    auth_subject: UUID_ADMIN_AUTH,
    actor_app_user_id: UUID_ADMIN_APP,
    partner_kind: "VENDOR",
    partner_id: "V1",
    reason: "Edge case check",
    idempotency_key: "k-edge-no-pw",
  };

  // provenance.kind !== "match" omits initial_password
  const mismatchOut = await provisionPartnerAccount(baseInput, {
    repository: makeStubRepo({ provisionBegin: async () => makeBeginOk(false) }),
    auth: {
      createAuthAccount: async () => ({ kind: "created", auth_subject: UUID_VENDOR_AUTH }),
      findAuthUserByLoginId: async () => ({ kind: "missing" }),
      readAuthUserProvenance: async () => ({ kind: "mismatch" }),
    },
  });
  assert.equal(mismatchOut.ok, false);
  assert.equal(JSON.stringify(mismatchOut).includes("initial_password"), false);

  // provisionFinalize returning !ok omits initial_password
  const finalizeFailOut = await provisionPartnerAccount(baseInput, {
    repository: makeStubRepo({
      provisionBegin: async () => makeBeginOk(false),
      provisionFinalize: async () => ({ ok: false, code: "PARTNER_CONFLICT" }),
    }),
    auth: {
      createAuthAccount: async () => ({ kind: "created", auth_subject: UUID_VENDOR_AUTH }),
      findAuthUserByLoginId: async () => ({ kind: "missing" }),
      readAuthUserProvenance: async () => ({ kind: "match", auth_subject: UUID_VENDOR_AUTH }),
    },
  });
  assert.equal(finalizeFailOut.ok, false);
  assert.equal(JSON.stringify(finalizeFailOut).includes("initial_password"), false);

  // resumed: true + findAuthUserByLoginId returning missing omits initial_password even when createAuthAccount creates a user
  const resumedMissingOut = await provisionPartnerAccount(baseInput, {
    repository: makeStubRepo({
      provisionBegin: async () => makeBeginOk(true),
      provisionFinalize: async () => finalizeOk,
    }),
    auth: {
      createAuthAccount: async () => ({ kind: "created", auth_subject: UUID_VENDOR_AUTH }),
      findAuthUserByLoginId: async () => ({ kind: "missing" }),
      readAuthUserProvenance: async () => ({ kind: "match", auth_subject: UUID_VENDOR_AUTH }),
    },
  });
  assert.equal(resumedMissingOut.ok, true);
  assert.equal(resumedMissingOut.provision.resumed, true);
  assert.equal(resumedMissingOut.provision.initial_password, undefined);
  assert.equal("initial_password" in resumedMissingOut.provision, false);

  // Regression: PartnerAccountCatalogCell must defer onMutated() until dialog closes
  // so VendorCatalogManager/CollaboratorCatalogManager reloadList() does not unmount
  // the row and destroy the one-time initial password or activation code dialog.
  const provisionBranch = partnerControlsSrc.match(
    /mode === "provision" &&[\s\S]*?return;/,
  );
  assert.ok(provisionBranch, "provision success branch must exist");
  assert.doesNotMatch(provisionBranch[0], /\bonMutated\s*\(/);
  assert.match(provisionBranch[0], /pendingRefreshRef\.current\s*=\s*true/);
  const rotateBranch = partnerControlsSrc.match(
    /mode === "rotate" &&[\s\S]*?return;/,
  );
  assert.ok(rotateBranch, "rotate success branch must exist");
  assert.doesNotMatch(rotateBranch[0], /\bonMutated\s*\(/);
  assert.match(rotateBranch[0], /pendingRefreshRef\.current\s*=\s*true/);
  assert.match(
    partnerControlsSrc,
    /function closeDialog\(\)[\s\S]*?pendingRefreshRef\.current[\s\S]*?onMutated\(\)/,
  );
});
