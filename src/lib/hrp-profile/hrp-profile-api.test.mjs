import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  getHrpProfileDetail,
  getMyHrpProfile,
  patchHrpProfileFields,
} from "./hrp-profile-api.ts";
import {
  parseHrpProfileQuery,
  parsePatchHrpProfileBody,
  projectHrpProfileResponse,
} from "./hrp-profile-contract.ts";
import {
  classifyHrpProfileRpcError,
  createServiceHrpProfileRepository,
} from "./hrp-profile-repository.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const PERSON_ID = "33333333-3333-4333-8333-333333333333";
const AUDIT_EVENT_ID = "44444444-4444-4444-8444-444444444444";

function makeActor({
  isAdmin = false,
  enabled = true,
  partner = false,
  worker = false,
} = {}) {
  const capabilities = isAdmin
    ? ["entry_admin", "recruiter_master_manage", "team_master_manage"]
    : ["entry_own"];
  const scopes = isAdmin
    ? [{ kind: "all", reference: "all", valid_from: "2026-01-01", valid_to: null }]
    : [{ kind: "own", reference: "own", valid_from: "2026-01-01", valid_to: null }];
  const effective_grants = isAdmin
    ? [
        { capability: "entry_admin", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
        { capability: "recruiter_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
        { capability: "team_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
      ]
    : [
        { capability: "entry_own", scope_kind: "OWN", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
      ];
  return {
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: APP_USER_ID,
        display_name: "Test HRP User",
        enabled,
        capabilities,
        scopes,
        effective_grants,
        ...(partner ? { partner_account: { partner_account_id: "55555555-5555-4555-8555-555555555555", partner_kind: "VENDOR" } } : {}),
        ...(worker ? { worker_account: { worker_account_id: "66666666-6666-4666-8666-666666666666" } } : {}),
      },
    },
  };
}

function makeSampleProfile(overrides = {}) {
  return {
    profile_state: "LINKED",
    viewer_mode: "SELF",
    can_edit_fields: false,
    guidance: null,
    period: { from_date: "2026-12-01", to_date: "2026-12-08", as_of_date: "2026-12-08" },
    person: {
      person_id: PERSON_ID,
      employee_code: "EMP-001",
      full_name: "Nguyen Van A",
      status: "ACTIVE",
      joined_on: "2025-01-01",
      phone: "0901234567",
      contact_email: "a@hrpartner.vn",
      address: "Ha Noi",
      job_title: "Recruiter",
      recruiter_id: null,
      deactivated_at: null,
      deactivate_reason: null,
      version: 2,
      updated_at: "2026-12-08T01:00:00.000000Z",
      missing_fields: [],
    },
    employment_dates: {
      joined_on: "2025-01-01",
      org_joined_on: "2025-01-01",
      leave_work_start_date: "2025-01-01",
      leave_official_effective_date: "2025-03-01",
      leave_employment_status: "OFFICIAL",
      date_sync_status: "MATCH",
    },
    account: {
      app_user_id: APP_USER_ID,
      login_id: "a.hrp",
      display_name: "Nguyen Van A",
      enabled: true,
      started_at: "2025-01-01T00:00:00.000000Z",
      source_kind: "ADMIN_MUTATION",
      evidence_date: null,
      account_created_at: "2025-01-01T00:00:00.000000Z",
      created_at: "2025-01-01T00:00:00.000000Z",
    },
    account_link_history: [],
    organization_and_projects: {
      active_department: null,
      department_history: [],
      department_head_assignments: [],
      recruiter: null,
      team_leader_assignments: [],
      project_manager_assignments: [],
      project_accountant_assignments: [],
      business_roles: [],
      app_authz_groups: [],
    },
    recruitment_kpi: {
      recruiter_id: null,
      has_recruiter_profile: false,
      hired_confirmed_count: 0,
      hired_direct_count: 0,
      hired_ctv_count: 0,
      proxy_entered_by_others_count: 0,
      entered_for_others_count: 0,
      pending_transfer_count: 0,
      by_project: [],
      by_team_snapshot: [],
      historical_account_recruiter_links: [],
    },
    attendance_leave_work: {
      leave: {
        profile_configured: true,
        employment_status: "OFFICIAL",
        work_start_date: "2025-01-01",
        official_effective_date: "2025-03-01",
        next_seniority_effective_date: null,
        next_seniority_units: 0,
        balance: {
          year: 2026,
          total_granted_units: 24,
          carry_over_units: 0,
          accrued_units: 24,
          seniority_units: 0,
          reserved_units: 0,
          consumed_units: 0,
          expired_units: 0,
          available_units: 24,
          unmaterialized_accrual_units: 0,
        },
        recent_requests: [],
        routing_summary: null,
        deep_link: "/leave",
        admin_deep_link: "/leave/admin",
      },
      attendance: {
        branch_name: "Trụ sở chính (HQ)",
        slot_policy_name: "Mặc định",
        period_checkin_days_count: 5,
        pending_explanations_count: 0,
        approved_explanations_count: 0,
        deep_link: "/leave?tab=explanations",
      },
      work_reports: {
        active_obligations_count: 1,
        overdue_obligations_count: 0,
        submitted_in_period_count: 1,
        active_delegations_count: 0,
        deep_link: "/work-reports/my-reports",
      },
      approval_responsibilities: [],
    },
    audit_history: [],
    ...overrides,
  };
}

function makePatchRequest(body, {
  origin = "https://bi.hrpartner.vn",
  host = "bi.hrpartner.vn",
  contentType = "application/json",
  extraHeaders = {},
  query = "",
} = {}) {
  const headers = new Headers({
    host,
    ...(origin !== null ? { origin } : {}),
    ...(contentType !== null ? { "content-type": contentType } : {}),
    ...extraHeaders,
  });
  return new Request(`https://${host}/api/hrp-profiles/${PERSON_ID}${query}`, {
    method: "PATCH",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("HRP Staff Profile Phase 2 — Contract, Repository & API Handlers", () => {
  it("validates query dates, rejects invalid calendar dates, reversed ranges, duplicates, and authority params", () => {
    const okEmpty = parseHrpProfileQuery(new URL("https://bi.hrpartner.vn/api/hrp-profiles/me"));
    assert.deepEqual(okEmpty, {
      ok: true,
      value: { from_date: null, to_date: null, as_of_date: null },
    });

    const okFull = parseHrpProfileQuery(
      new URL("https://bi.hrpartner.vn/api/hrp-profiles/me?from=2026-03-01&to=2026-03-31&as_of=2026-04-01"),
    );
    assert.deepEqual(okFull, {
      ok: true,
      value: { from_date: "2026-03-01", to_date: "2026-03-31", as_of_date: "2026-04-01" },
    });

    assert.deepEqual(
      parseHrpProfileQuery(new URL("https://bi.hrpartner.vn/api/hrp-profiles/me?from=2026-04-10&to=2026-04-01")),
      { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" },
    );
    assert.deepEqual(
      parseHrpProfileQuery(new URL("https://bi.hrpartner.vn/api/hrp-profiles/me?from=2026-02-30")),
      { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" },
    );
    assert.deepEqual(
      parseHrpProfileQuery(new URL("https://bi.hrpartner.vn/api/hrp-profiles/me?from=2026-01-01&from=2026-01-02")),
      { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" },
    );
    assert.deepEqual(
      parseHrpProfileQuery(new URL("https://bi.hrpartner.vn/api/hrp-profiles/me?unknown=1")),
      { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" },
    );
    assert.deepEqual(
      parseHrpProfileQuery(new URL(`https://bi.hrpartner.vn/api/hrp-profiles/me?app_user_id=${APP_USER_ID}`)),
      { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" },
    );
  });

  it("validates PATCH body strictly and rejects forbidden authority/schedule/immutable keys", () => {
    const valid = parsePatchHrpProfileBody(
      {
        expected_version: 2,
        phone: "  +84 (091) 234-5678  ",
        contact_email: "  user@hrpartner.vn  ",
        address: "  123 Le Loi  ",
        job_title: "  HR Lead  ",
        reason: "  Update contact  ",
        idempotency_key: "patch-idem-001",
      },
      null,
    );
    assert.deepEqual(valid, {
      ok: true,
      value: {
        expected_version: 2,
        phone: "+84 (091) 234-5678",
        contact_email: "user@hrpartner.vn",
        address: "123 Le Loi",
        job_title: "HR Lead",
        reason: "Update contact",
        idempotency_key: "patch-idem-001",
      },
    });

    // Clearing all 4 nullable fields via null or blank string works cleanly with header Idempotency-Key
    const cleared = parsePatchHrpProfileBody(
      {
        expected_version: 3,
        phone: null,
        contact_email: "   ",
        address: null,
        job_title: "",
        reason: "Clear fields",
      },
      "header-idem-002",
    );
    assert.deepEqual(cleared, {
      ok: true,
      value: {
        expected_version: 3,
        phone: null,
        contact_email: null,
        address: null,
        job_title: null,
        reason: "Clear fields",
        idempotency_key: "header-idem-002",
      },
    });

    const baseValid = {
      expected_version: 2,
      phone: "0912345678",
      contact_email: "user@hrpartner.vn",
      address: "Ha Noi",
      job_title: "Recruiter",
      reason: "Update",
      idempotency_key: "k-1",
    };

    // Forbidden authority keys -> CLIENT_AUTHORITY_FIELD_FORBIDDEN
    for (const key of ["app_user_id", "auth_subject", "capabilities", "roles", "viewer_mode", "is_admin"]) {
      assert.deepEqual(
        parsePatchHrpProfileBody({ ...baseValid, [key]: "injected" }, null),
        { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" },
        `Must reject authority key ${key}`,
      );
    }

    // Forbidden schedule / immutable domain keys -> HRP_PROFILE_VALIDATION_ERROR
    for (const key of ["joined_on", "work_start_date", "official_effective_date", "employee_code", "full_name", "status", "department_id"]) {
      assert.deepEqual(
        parsePatchHrpProfileBody({ ...baseValid, [key]: "2026-01-01" }, null),
        { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" },
        `Must reject non-editable key ${key}`,
      );
    }

    // Malformed field values & header/body idempotency mismatch
    assert.deepEqual(parsePatchHrpProfileBody({ ...baseValid, expected_version: 0 }, null), { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" });
    assert.deepEqual(parsePatchHrpProfileBody({ ...baseValid, phone: "123" }, null), { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" });
    assert.deepEqual(parsePatchHrpProfileBody({ ...baseValid, phone: "----1234" }, null), { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" });
    assert.deepEqual(parsePatchHrpProfileBody({ ...baseValid, contact_email: "bad-email" }, null), { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" });
    assert.deepEqual(parsePatchHrpProfileBody({ ...baseValid, address: "a".repeat(401) }, null), { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" });
    assert.deepEqual(parsePatchHrpProfileBody({ ...baseValid, job_title: "j".repeat(121) }, null), { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" });
    assert.deepEqual(parsePatchHrpProfileBody({ ...baseValid, reason: "   " }, null), { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" });
    assert.deepEqual(parsePatchHrpProfileBody(baseValid, "different-header-key"), { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" });

    // Self-edit mode can omit or send blank reason when allowEmptyReason is true
    const withoutReason = { ...baseValid };
    delete withoutReason.reason;
    const selfParsed = parsePatchHrpProfileBody(withoutReason, null, { allowEmptyReason: true });
    assert.deepEqual(selfParsed, {
      ok: true,
      value: {
        expected_version: 2,
        phone: "0912345678",
        contact_email: "user@hrpartner.vn",
        address: "Ha Noi",
        job_title: "Recruiter",
        reason: "Tự cập nhật thông tin cá nhân",
        idempotency_key: "k-1",
      },
    });
    const selfBlankReason = parsePatchHrpProfileBody({ ...baseValid, reason: "   " }, null, { allowEmptyReason: true });
    assert.equal(selfBlankReason.ok, true);
    if (selfBlankReason.ok) {
      assert.equal(selfBlankReason.value.reason, "Tự cập nhật thông tin cá nhân");
    }
  });

  it("enforces feature gate, authority headers, external account 403, self-vs-admin GET, and zero PII in error bodies", async () => {
    const calls = [];
    const repo = createServiceHrpProfileRepository(async (name, args) => {
      calls.push({ name, args });
      if (name === "hrp_profile_get_me") {
        return { data: makeSampleProfile(), error: null };
      }
      if (name === "hrp_profile_get_detail_admin") {
        return { data: makeSampleProfile({ viewer_mode: "ADMIN", can_edit_fields: true }), error: null };
      }
      return { data: null, error: { code: "55000", message: "unexpected" } };
    });

    // Feature gate disabled -> 404
    const gated = await getMyHrpProfile(
      new Request("https://bi.hrpartner.vn/api/hrp-profiles/me"),
      "false",
      { resolveSession: async () => makeActor(), repository: repo },
    );
    assert.equal(gated.status, 404);
    assert.equal(gated.headers.get("cache-control"), "private, no-store");

    // Disallowed authority header -> 400
    const badHeader = await getMyHrpProfile(
      new Request("https://bi.hrpartner.vn/api/hrp-profiles/me", {
        headers: { "x-app-user-id": APP_USER_ID },
      }),
      "true",
      { resolveSession: async () => makeActor(), repository: repo },
    );
    assert.equal(badHeader.status, 400);
    assert.deepEqual(await badHeader.json(), { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" });

    // Partner & Worker external sessions -> 403 EXTERNAL_ACCOUNT_FORBIDDEN without calling DB
    for (const [label, opts] of [["partner", { partner: true }], ["worker", { worker: true }]]) {
      const extRes = await getMyHrpProfile(
        new Request("https://bi.hrpartner.vn/api/hrp-profiles/me"),
        "true",
        { resolveSession: async () => makeActor(opts), repository: repo },
      );
      assert.equal(extRes.status, 403, `${label} must be 403`);
      assert.deepEqual(await extRes.json(), { ok: false, code: "EXTERNAL_ACCOUNT_FORBIDDEN" });
    }
    assert.equal(calls.length, 0);

    // Valid GET /me
    const meRes = await getMyHrpProfile(
      new Request("https://bi.hrpartner.vn/api/hrp-profiles/me?from=2026-12-01&to=2026-12-08"),
      "true",
      { resolveSession: async () => makeActor(), repository: repo },
    );
    assert.equal(meRes.status, 200);
    assert.equal(meRes.headers.get("cache-control"), "private, no-store");
    const meJson = await meRes.json();
    assert.equal(meJson.ok, true);
    assert.equal(meJson.profile.profile_state, "LINKED");
    assert.equal(meJson.profile.employment_dates.joined_on, "2025-01-01");
    assert.equal(calls[0].name, "hrp_profile_get_me");

    // projectHrpProfileResponse projects unified joined_on with legacy fallback and rejects invalid types
    const projectedExplicit = projectHrpProfileResponse(makeSampleProfile());
    assert.equal(projectedExplicit?.employment_dates.joined_on, "2025-01-01");

    const legacyOrgOnly = makeSampleProfile();
    delete legacyOrgOnly.employment_dates.joined_on;
    legacyOrgOnly.employment_dates.org_joined_on = "2024-06-15";
    legacyOrgOnly.employment_dates.leave_work_start_date = null;
    assert.equal(projectHrpProfileResponse(legacyOrgOnly)?.employment_dates.joined_on, "2024-06-15");

    const legacyLeaveOnly = makeSampleProfile();
    delete legacyLeaveOnly.employment_dates.joined_on;
    legacyLeaveOnly.employment_dates.org_joined_on = null;
    legacyLeaveOnly.employment_dates.leave_work_start_date = "2024-07-01";
    assert.equal(projectHrpProfileResponse(legacyLeaveOnly)?.employment_dates.joined_on, "2024-07-01");

    const invalidJoinedOn = makeSampleProfile();
    invalidJoinedOn.employment_dates.joined_on = 12345;
    assert.equal(projectHrpProfileResponse(invalidJoinedOn), null);

    // Non-admin GET /api/hrp-profiles/[personId] passes through to DB so SELF can read own personId
    const detailRes = await getHrpProfileDetail(
      new Request(`https://bi.hrpartner.vn/api/hrp-profiles/${PERSON_ID}`),
      PERSON_ID,
      "true",
      { resolveSession: async () => makeActor({ isAdmin: false }), repository: repo },
    );
    assert.equal(detailRes.status, 200);
    assert.equal(calls[1].name, "hrp_profile_get_detail_admin");

    // Invalid personId -> 400
    const badId = await getHrpProfileDetail(
      new Request("https://bi.hrpartner.vn/api/hrp-profiles/not-a-uuid"),
      "not-a-uuid",
      "true",
      { resolveSession: async () => makeActor({ isAdmin: true }), repository: repo },
    );
    assert.equal(badId.status, 400);

    // Raw DB error with PII never leaks into HTTP response body
    const piiRepo = createServiceHrpProfileRepository(async () => ({
      data: null,
      error: { code: "XX000", message: "secret_email=alice@hrpartner.vn phone=0909998888 raw sql detail" },
    }));
    const errRes = await getMyHrpProfile(
      new Request("https://bi.hrpartner.vn/api/hrp-profiles/me"),
      "true",
      { resolveSession: async () => makeActor(), repository: piiRepo },
    );
    assert.equal(errRes.status, 500);
    const errBody = await errRes.text();
    assert.deepEqual(JSON.parse(errBody), { ok: false, code: "HRP_PROFILE_UNAVAILABLE" });
    assert.equal(errBody.includes("alice@hrpartner.vn"), false);
    assert.equal(errBody.includes("0909998888"), false);
  });

  it("enforces CSRF 403, non-admin 403, content-type 415, OCC 409, and clean 200 on PATCH", async () => {
    const validBody = {
      expected_version: 2,
      phone: "0912345678",
      contact_email: "staff@hrpartner.vn",
      address: "Ha Noi",
      job_title: "HR Specialist",
      reason: "Update profile contact",
      idempotency_key: "patch-ok-1",
    };

    const okRepo = createServiceHrpProfileRepository(async () => ({
      data: {
        replayed: false,
        person_id: PERSON_ID,
        version: 3,
        phone: "0912345678",
        contact_email: "staff@hrpartner.vn",
        address: "Ha Noi",
        job_title: "HR Specialist",
        updated_at: "2026-12-08T02:00:00.000000Z",
        audit_event_id: AUDIT_EVENT_ID,
      },
      error: null,
    }));

    // Missing / cross-origin Origin -> CSRF 403
    const noOrigin = await patchHrpProfileFields(
      makePatchRequest(validBody, { origin: null }),
      PERSON_ID,
      "true",
      { resolveSession: async () => makeActor({ isAdmin: true }), repository: okRepo },
    );
    assert.equal(noOrigin.status, 403);
    assert.deepEqual(await noOrigin.json(), { ok: false, code: "CSRF_REJECTED" });

    const crossOrigin = await patchHrpProfileFields(
      makePatchRequest(validBody, { origin: "https://evil.example" }),
      PERSON_ID,
      "true",
      { resolveSession: async () => makeActor({ isAdmin: true }), repository: okRepo },
    );
    assert.equal(crossOrigin.status, 403);
    assert.deepEqual(await crossOrigin.json(), { ok: false, code: "CSRF_REJECTED" });

    // Non-JSON content-type -> 415
    const badCt = await patchHrpProfileFields(
      makePatchRequest(validBody, { contentType: "text/plain" }),
      PERSON_ID,
      "true",
      { resolveSession: async () => makeActor({ isAdmin: true }), repository: okRepo },
    );
    assert.equal(badCt.status, 415);
    assert.deepEqual(await badCt.json(), { ok: false, code: "CONTENT_TYPE_INVALID" });

    // Non-admin self-edit passes through to DB RPC (with empty reason defaulted) and DB enforces FORBIDDEN for others
    let capturedNonAdminArgs = null;
    const selfCaptureRepo = createServiceHrpProfileRepository(async (_name, args) => {
      capturedNonAdminArgs = args;
      return {
        data: {
          replayed: false,
          person_id: PERSON_ID,
          version: 3,
          phone: "0912345678",
          contact_email: "staff@hrpartner.vn",
          address: "Ha Noi",
          job_title: "Bio moi",
          updated_at: "2026-12-08T02:00:00.000000Z",
          audit_event_id: AUDIT_EVENT_ID,
        },
        error: null,
      };
    });
    const selfBodyWithoutReason = { ...validBody };
    delete selfBodyWithoutReason.reason;
    const nonAdminSelfOk = await patchHrpProfileFields(
      makePatchRequest({ ...selfBodyWithoutReason, job_title: "Bio moi" }),
      PERSON_ID,
      "true",
      { resolveSession: async () => makeActor({ isAdmin: false }), repository: selfCaptureRepo },
    );
    assert.equal(nonAdminSelfOk.status, 200);
    assert.equal(capturedNonAdminArgs?.p_reason, "Tự cập nhật thông tin cá nhân");

    const forbiddenRepo = createServiceHrpProfileRepository(async () => ({
      data: null,
      error: { code: "42501", message: "forbidden" },
    }));
    const nonAdminForbidden = await patchHrpProfileFields(
      makePatchRequest(validBody),
      PERSON_ID,
      "true",
      { resolveSession: async () => makeActor({ isAdmin: false }), repository: forbiddenRepo },
    );
    assert.equal(nonAdminForbidden.status, 403);
    assert.deepEqual(await nonAdminForbidden.json(), { ok: false, code: "FORBIDDEN" });

    // External account -> 403 EXTERNAL_ACCOUNT_FORBIDDEN
    const extPatch = await patchHrpProfileFields(
      makePatchRequest(validBody),
      PERSON_ID,
      "true",
      { resolveSession: async () => makeActor({ isAdmin: true, partner: true }), repository: okRepo },
    );
    assert.equal(extPatch.status, 403);
    assert.deepEqual(await extPatch.json(), { ok: false, code: "EXTERNAL_ACCOUNT_FORBIDDEN" });

    // OCC 409 from DB RPC
    const occRepo = createServiceHrpProfileRepository(async () => ({
      data: null,
      error: { code: "PT409", message: "VERSION_CONFLICT" },
    }));
    const occRes = await patchHrpProfileFields(
      makePatchRequest(validBody),
      PERSON_ID,
      "true",
      { resolveSession: async () => makeActor({ isAdmin: true }), repository: occRepo },
    );
    assert.equal(occRes.status, 409);
    assert.deepEqual(await occRes.json(), { ok: false, code: "VERSION_CONFLICT" });

    // Successful Admin PATCH -> 200
    const okRes = await patchHrpProfileFields(
      makePatchRequest(validBody),
      PERSON_ID,
      "true",
      { resolveSession: async () => makeActor({ isAdmin: true }), repository: okRepo },
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get("cache-control"), "private, no-store");
    const okJson = await okRes.json();
    assert.equal(okJson.ok, true);
    assert.equal(okJson.version, 3);
    assert.equal(okJson.audit_event_id, AUDIT_EVENT_ID);

    // RPC error classifier mapping checks
    assert.equal(classifyHrpProfileRpcError({ code: "PT403", message: "EXTERNAL_ACCOUNT_FORBIDDEN" }), "EXTERNAL_ACCOUNT_FORBIDDEN");
    assert.equal(classifyHrpProfileRpcError({ code: "PT404", message: "PERSON_NOT_FOUND" }), "PERSON_NOT_FOUND");
    assert.equal(classifyHrpProfileRpcError({ code: "PT409", message: "IDEMPOTENCY_CONFLICT" }), "IDEMPOTENCY_CONFLICT");
    assert.equal(classifyHrpProfileRpcError({ code: "42501", message: "actor is not a Full Admin" }), "FORBIDDEN");
  });
});
