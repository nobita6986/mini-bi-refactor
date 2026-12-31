import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  PROJECT_HUB_ERROR_CODES,
  parseCreateProjectBody,
  parseGrantTeamScopeBody,
  parseProjectHubListQuery,
  parseProjectHubTimelineQuery,
  parseProjectIdParam,
  parseUpdateProjectLocationBody,
  parseUpdateProjectProfileBody,
  projectHubErrorMessage,
  projectHubHttpStatusForError,
  projectProjectHubDetail,
} from "./project-hub-contract.ts";
import {
  classifyProjectHubError,
  createProjectHubRepository,
} from "./project-hub-repository.ts";
import {
  handleCreateProject,
  handleGetProjectCatalogs,
  handleGetProjectDetail,
  handleGrantProjectTeamScope,
  handleListProjectTimeline,
  handleListProjects,
  handleUpdateProjectLocation,
  handleUpdateProjectProfile,
} from "./project-hub-api.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const PROVINCE_ID = "33333333-3333-4333-8333-333333333333";
const PARK_ID = "44444444-4444-4444-8444-444444444444";
const TEAM_ID = "66666666-6666-4666-8666-666666666666";
const IDEM_KEY = "77777777-7777-4777-8777-777777777777";
const REVISION_ID = "88888888-8888-4888-8888-888888888888";
const MAPPING_ID = "99999999-9999-4999-8999-999999999999";
const TS = "2026-12-13T10:00:00.000Z";

function makePermissions(overrides = {}) {
  return {
    can_create_project: true,
    can_edit_master: true,
    can_edit_gps: true,
    can_manage_pms: true,
    can_manage_team_scopes: true,
    can_manage_accountants: true,
    can_view_workforce_stats: false,
    can_view_finance_summary: false,
    can_create_recruitment_brief: true,
    can_manage_media: true,
    ...overrides,
  };
}

function makeWorkforceSummary() {
  return {
    active_on_count: 120,
    unconfirmed_count: 4,
    off_count: 18,
    pending_confirm_count: 2,
    channel_split: {
      hrp_self_on: 40,
      hrp_ads_on: 30,
      hrp_ctv_on: 20,
      vendor_on: 25,
      temp_loan_in_on: 5,
      temp_loan_out_on: 2,
    },
    hired_30d_count: 25,
    off_30d_count: 6,
    early_off_lt_7d_30d_count: 1,
    avg_off_reporting_lag_days_60d: 1.5,
    attendance_anomalies_7d: 3,
    attendance_anomalies_breakdown: {
      missing_checkout_count: 1,
      project_changed_mid_shift_count: 0,
      out_of_radius_count: 1,
      open_shift_count: 1,
    },
  };
}

function makeFinanceSummary() {
  return {
    total_payable_minor: "15000000",
    total_advance_minor: "2000000",
    net_balance_minor: "13000000",
    overdue_payable_minor: "500000",
    overdue_entry_count: 1,
    due_today_payable_minor: "0",
    due_today_entry_count: 0,
    open_periods: [
      {
        period_id: PROVINCE_ID,
        period_code: "2026-12",
        label: "Tháng 12/2026",
        start_date: "2026-12-01",
        end_date: "2026-12-31",
        status: "OPEN",
      },
    ],
    salary_advance_summary: {
      open_count: 2,
      open_amount_vnd: "3000000",
      approved_count: 5,
      approved_amount_vnd: "10000000",
      pending_evidence_count: 1,
    },
  };
}

function makeDetailPayload(overrides = {}) {
  return {
    profile: {
      project_id: "proj-alpha",
      display_name: "Dự án Alpha",
      active: true,
      version: 3,
      lifecycle_status: "ACTIVE",
      priority_level: "HIGH",
      customer_name: "Alpha Corp",
      manufacturing_industry: "Điện tử",
      default_province_id: PROVINCE_ID,
      default_province_code: "BN",
      default_province_name: "Bắc Ninh",
      default_industrial_park_id: PARK_ID,
      default_industrial_park_code: "KCN_VSIP_BN",
      default_industrial_park_name: "KCN VSIP Bắc Ninh",
      rehire_policy: "AFTER_COOLDOWN",
      rehire_cooldown_days: 30,
      operational_notes: "Yêu cầu thẻ từ",
      location: {
        address: "Lô A1, VSIP",
        latitude: 21.0876543,
        longitude: 105.9876543,
        radius_meters: 250,
        confirmed_at: TS,
        confirmed_by_user_id: APP_USER_ID,
        confirmed_by_display_name: "Admin A",
      },
      created_at: TS,
      updated_at: TS,
    },
    permissions: makePermissions(),
    organization: {
      managers: [],
      accountants: [],
      next_accountant_version: 1,
      team_scopes: [],
    },
    workforce_summary: null,
    recruitment_crm_summary: {
      published_brief_count: 1,
      withdrawn_brief_count: 0,
      total_applications_count: 4,
      unread_applications_count: 1,
      crm_funnel: {
        open_total: 8,
        new_count: 3,
        contacting_count: 2,
        interview_scheduled_count: 3,
        converted_count: 5,
        closed_no_convert_count: 1,
        waiting_entry_handoffs_count: 2,
        pending_reconcile_conversions: 1,
        active_desired_leads_count: 4,
        open_attribution_disputes_count: 0,
      },
      briefs: [],
    },
    finance_summary: null,
    ...overrides,
  };
}

function makeInternalActor(overrides = {}) {
  return {
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    display_name: "Internal Staff",
    enabled: true,
    capabilities: [],
    scopes: [],
    self_recruiter_suggestion: null,
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
    ...overrides,
  };
}

function makeDeps(repositoryOverrides = {}, sessionResult) {
  const calls = { session: 0, repo: [] };
  const resolvedSession = sessionResult ?? {
    actor: { ok: true, actor: makeInternalActor() },
    response_headers: {},
  };
  return {
    calls,
    dependencies: {
      resolveSession: async () => {
        calls.session += 1;
        return resolvedSession;
      },
      repository: {
        getFilterCatalogs: async (a) => {
          calls.repo.push(["getFilterCatalogs", a]);
          return {
            ok: true,
            data: {
              provinces: [],
              industrial_parks: [],
              manager_candidates: [],
              accountant_candidates: [],
              teams: [],
              permissions: makePermissions(),
            },
          };
        },
        listProjects: async (i) => {
          calls.repo.push(["listProjects", i]);
          return {
            ok: true,
            data: {
              facets: {
                total_count: 0,
                active_count: 0,
                preparing_count: 0,
                paused_count: 0,
                closed_count: 0,
                inactive_or_closed_count: 0,
                my_projects_count: 0,
                missing_gps_count: 0,
                filtered_count: 0,
                limit: 50,
                offset: 0,
                has_more: false,
              },
              permissions: makePermissions(),
              items: [],
            },
          };
        },
        getProjectDetail: async (i) => {
          calls.repo.push(["getProjectDetail", i]);
          return { ok: true, data: makeDetailPayload() };
        },
        createProject: async (i) => {
          calls.repo.push(["createProject", i]);
          return {
            ok: true,
            data: {
              project_id: i.project_id,
              display_name: i.display_name,
              active: i.lifecycle_status === "ACTIVE",
              version: 1,
              revision_id: REVISION_ID,
              lifecycle_status: i.lifecycle_status,
              priority_level: i.priority_level,
              customer_name: i.customer_name,
              manufacturing_industry: i.manufacturing_industry,
              default_province_id: i.default_province_id,
              default_industrial_park_id: i.default_industrial_park_id,
              rehire_policy: i.rehire_policy,
              rehire_cooldown_days: i.rehire_cooldown_days,
              operational_notes: i.operational_notes,
              created: true,
            },
          };
        },
        updateProfile: async (i) => {
          calls.repo.push(["updateProfile", i]);
          return {
            ok: true,
            data: {
              project_id: i.project_id,
              display_name: "Updated",
              active: true,
              version: i.expected_version + 1,
              revision_id: REVISION_ID,
              lifecycle_status: "ACTIVE",
              priority_level: "NORMAL",
              customer_name: null,
              manufacturing_industry: null,
              default_province_id: null,
              default_industrial_park_id: null,
              rehire_policy: "ALLOWED",
              rehire_cooldown_days: null,
              operational_notes: null,
            },
          };
        },
        updateLocation: async (i) => {
          calls.repo.push(["updateLocation", i]);
          return {
            ok: true,
            data: {
              project_id: i.project_id,
              display_name: "Alpha",
              active: true,
              version: i.expected_version + 1,
              revision_id: REVISION_ID,
              location: i.clear
                ? null
                : {
                    address: i.address,
                    latitude: i.latitude,
                    longitude: i.longitude,
                    radius_meters: i.radius_meters,
                    confirmed_at: TS,
                    confirmed_by_user_id: APP_USER_ID,
                  },
            },
          };
        },
        grantTeamScope: async (i) => {
          calls.repo.push(["grantTeamScope", i]);
          return {
            ok: true,
            data: {
              mapping_id: MAPPING_ID,
              project_id: i.project_id,
              team_id: i.team_id,
              valid_from: "2026-12-13",
              valid_to: null,
              version: 1,
              is_current: true,
              created_at: TS,
            },
          };
        },
        listTimeline: async (i) => {
          calls.repo.push(["listTimeline", i]);
          return {
            ok: true,
            data: {
              project_id: i.project_id,
              total_count: 0,
              limit: i.limit,
              offset: i.offset,
              has_more: false,
              items: [],
            },
          };
        },
        ...repositoryOverrides,
      },
    },
  };
}

function mutationRequest(url, method, body, headers = {}) {
  return new Request(url, {
    method,
    headers: {
      "content-type": "application/json",
      origin: "https://bi.hrpartner.vn",
      host: "bi.hrpartner.vn",
      "sec-fetch-site": "same-origin",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

test("validators: list query, create, patch profile, location, team scope, and timeline", () => {
  const qOk = parseProjectHubListQuery(
    new URL(
      `https://bi.hrpartner.vn/api/projects?search=vsip&lifecycle_group=ACTIVE&priority_level=URGENT&province_id=${PROVINCE_ID}&missing_gps_only=1&only_my_projects=true&limit=25&offset=50`,
    ),
  );
  assert.equal(qOk.ok, true);
  if (qOk.ok) {
    assert.equal(qOk.value.missing_gps_only, true);
    assert.equal(qOk.value.only_my_projects, true);
    assert.equal(qOk.value.limit, 25);
    assert.equal(qOk.value.offset, 50);
  }

  assert.equal(
    parseProjectHubListQuery(new URL("https://bi.hrpartner.vn/api/projects?unknown=1")).ok,
    false,
  );
  assert.equal(
    parseProjectHubListQuery(new URL("https://bi.hrpartner.vn/api/projects?limit=101")).ok,
    false,
  );
  assert.equal(
    parseProjectHubListQuery(new URL("https://bi.hrpartner.vn/api/projects?province_id=bad")).ok,
    false,
  );

  // Create: rehire policy cross-validation + required reason
  const badCooldown = parseCreateProjectBody({
    project_id: "proj-1",
    display_name: "Dự án 1",
    rehire_policy: "AFTER_COOLDOWN",
    rehire_cooldown_days: null,
    reason: "Tạo dự án mới",
    idempotency_key: IDEM_KEY,
  });
  assert.deepEqual(badCooldown, { ok: false, code: "PROJECT_REHIRE_COOLDOWN_INVALID" });

  const mismatchCooldown = parseCreateProjectBody({
    project_id: "proj-1",
    display_name: "Dự án 1",
    rehire_policy: "ALLOWED",
    rehire_cooldown_days: 30,
    reason: "Tạo dự án mới",
    idempotency_key: IDEM_KEY,
  });
  assert.deepEqual(mismatchCooldown, { ok: false, code: "PROJECT_REHIRE_COOLDOWN_INVALID" });

  const missingReason = parseCreateProjectBody({
    project_id: "proj-1",
    display_name: "Dự án 1",
    reason: "   ",
    idempotency_key: IDEM_KEY,
  });
  assert.equal(missingReason.ok, false);

  // Update profile: nested patch & flat patch; empty patch -> PROJECT_PROFILE_UNCHANGED
  const nestedUpdate = parseUpdateProjectProfileBody({
    expected_version: 2,
    patch: { priority_level: "URGENT", operational_notes: "Cổng B" },
    reason: "Ưu tiên tuyển gấp",
    idempotency_key: IDEM_KEY,
  });
  assert.equal(nestedUpdate.ok, true);

  const flatUpdate = parseUpdateProjectProfileBody({
    expected_version: 2,
    priority_level: "HIGH",
    reason: "Cập nhật mức độ",
    idempotency_key: IDEM_KEY,
  });
  assert.equal(flatUpdate.ok, true);

  const emptyPatch = parseUpdateProjectProfileBody({
    expected_version: 2,
    patch: {},
    reason: "Không đổi gì",
    idempotency_key: IDEM_KEY,
  });
  assert.deepEqual(emptyPatch, { ok: false, code: "PROJECT_PROFILE_UNCHANGED" });

  // Location: radius bounds, -0 normalization, clear mode
  const locOk = parseUpdateProjectLocationBody({
    expected_version: 2,
    latitude: -0,
    longitude: 105.12345678,
    radius_meters: 150,
    address: "KCN Quế Võ",
    reason: "Ghim tọa độ",
    idempotency_key: IDEM_KEY,
  });
  assert.equal(locOk.ok, true);
  if (locOk.ok) {
    assert.equal(Object.is(locOk.value.latitude, 0), true);
    assert.equal(locOk.value.longitude, 105.1234568);
    assert.equal(locOk.value.clear, false);
  }
  assert.equal(
    parseUpdateProjectLocationBody({
      expected_version: 2,
      latitude: 21,
      longitude: 105,
      radius_meters: 49,
      reason: "Invalid",
      idempotency_key: IDEM_KEY,
    }).ok,
    false,
  );
  assert.equal(
    parseUpdateProjectLocationBody({
      expected_version: 2,
      clear: true,
      latitude: 21,
      reason: "Cannot send lat when clearing",
      idempotency_key: IDEM_KEY,
    }).ok,
    false,
  );

  // Team scope grant: real calendar date validation
  assert.equal(
    parseGrantTeamScopeBody({
      team_id: TEAM_ID,
      effective_from: "2026-02-30",
      reason: "Gán tổ",
      idempotency_key: IDEM_KEY,
    }).ok,
    false,
  );
  assert.equal(
    parseGrantTeamScopeBody({
      team_id: TEAM_ID,
      effective_from: "2026-12-15",
      reason: "Gán tổ",
      idempotency_key: IDEM_KEY,
    }).ok,
    true,
  );

  // Timeline & projectId
  assert.equal(
    parseProjectHubTimelineQuery(new URL("https://bi.hrpartner.vn/api/projects/p1/timeline?limit=30&offset=0"))
      .ok,
    true,
  );
  assert.equal(parseProjectIdParam("../bad").ok, false);
});

test("auth, CSRF, authority-field guard, and partner/worker isolation", async () => {
  // 1. Disallowed authority header blocked before session
  const d1 = makeDeps();
  const spoofed = await handleListProjects(
    new Request("https://bi.hrpartner.vn/api/projects", {
      headers: { "x-app-user-id": APP_USER_ID },
    }),
    d1.dependencies,
  );
  assert.equal(spoofed.status, 400);
  assert.equal((await spoofed.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  assert.equal(d1.calls.session, 0);

  // 2. CSRF blocked on POST/PATCH before session
  const d2 = makeDeps();
  const csrf = await handleCreateProject(
    mutationRequest(
      "https://bi.hrpartner.vn/api/projects",
      "POST",
      { project_id: "p1", display_name: "P1", reason: "r", idempotency_key: IDEM_KEY },
      { origin: "https://evil.example" },
    ),
    d2.dependencies,
  );
  assert.equal(csrf.status, 403);
  assert.equal((await csrf.json()).code, "CSRF_REJECTED");
  assert.equal(d2.calls.session, 0);

  // 3. Forbidden client authority key in body blocked, while top-level team_id allowed on team-scopes
  const d3 = makeDeps();
  const forbiddenBody = await handleCreateProject(
    mutationRequest("https://bi.hrpartner.vn/api/projects", "POST", {
      project_id: "p1",
      display_name: "P1",
      reason: "r",
      idempotency_key: IDEM_KEY,
      capabilities: ["entry_admin"],
    }),
    d3.dependencies,
  );
  assert.equal(forbiddenBody.status, 400);
  assert.equal((await forbiddenBody.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  const grantOk = await handleGrantProjectTeamScope(
    mutationRequest("https://bi.hrpartner.vn/api/projects/proj-alpha/team-scopes", "POST", {
      team_id: TEAM_ID,
      reason: "Gán tổ tuyển",
      idempotency_key: IDEM_KEY,
    }),
    "proj-alpha",
    d3.dependencies,
  );
  assert.equal(grantOk.status, 201);

  // 4. Idempotency-Key header mismatch -> 400
  const idemMismatch = await handleUpdateProjectProfile(
    mutationRequest(
      "https://bi.hrpartner.vn/api/projects/proj-alpha",
      "PATCH",
      { expected_version: 3, patch: { display_name: "Alpha 2" }, reason: "Đổi tên", idempotency_key: IDEM_KEY },
      { "idempotency-key": REVISION_ID },
    ),
    "proj-alpha",
    d3.dependencies,
  );
  assert.equal(idemMismatch.status, 400);
  assert.equal((await idemMismatch.json()).code, "IDEMPOTENCY_KEY_MISMATCH");

  // 5. Unauthenticated -> 401; Disabled -> 403 ACTOR_NOT_AVAILABLE; Partner/Worker -> 403 PROJECT_HUB_FORBIDDEN
  const unauth = await handleGetProjectCatalogs(
    new Request("https://bi.hrpartner.vn/api/projects/catalogs"),
    makeDeps({}, { actor: { ok: false, reason: "UNAUTHENTICATED" }, response_headers: {} }).dependencies,
  );
  assert.equal(unauth.status, 401);

  const disabled = await handleGetProjectCatalogs(
    new Request("https://bi.hrpartner.vn/api/projects/catalogs"),
    makeDeps(
      {},
      { actor: { ok: true, actor: makeInternalActor({ enabled: false }) }, response_headers: {} },
    ).dependencies,
  );
  assert.equal(disabled.status, 403);
  assert.equal((await disabled.json()).code, "ACTOR_NOT_AVAILABLE");

  for (const ext of [
    { partner_account: { partner_kind: "VENDOR", partner_id: "v1", account_state: "ACTIVE" } },
    { worker_account: { worker_account_id: REVISION_ID, account_state: "ACTIVE" } },
  ]) {
    const dExt = makeDeps(
      {},
      { actor: { ok: true, actor: makeInternalActor(ext) }, response_headers: {} },
    );
    const res = await handleGetProjectDetail(
      new Request("https://bi.hrpartner.vn/api/projects/proj-alpha"),
      "proj-alpha",
      dExt.dependencies,
    );
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "PROJECT_HUB_FORBIDDEN");
    assert.equal(dExt.calls.repo.length, 0);
  }
});

test("SQLSTATE/message error classification & sanitized Vietnamese responses", async () => {
  const cases = [
    [{ code: "PT403", message: "PROJECT_HUB_FORBIDDEN" }, "PROJECT_HUB_FORBIDDEN", 403],
    [{ code: "42501", message: "PROJECT_ADMIN_DENIED" }, "PROJECT_ADMIN_DENIED", 403],
    [{ code: "42501", message: "PROJECT_GPS_DENIED" }, "PROJECT_GPS_DENIED", 403],
    [{ code: "42501", message: "PROJECT_TEAM_SCOPE_DENIED" }, "PROJECT_TEAM_SCOPE_DENIED", 403],
    [{ code: "P0002", message: "PROJECT_NOT_FOUND" }, "PROJECT_NOT_FOUND", 404],
    [{ code: "P0002", message: "PROVINCE_NOT_FOUND" }, "PROVINCE_NOT_FOUND", 404],
    [{ code: "P0002", message: "INDUSTRIAL_PARK_NOT_FOUND" }, "INDUSTRIAL_PARK_NOT_FOUND", 404],
    [{ code: "P0002", message: "TEAM_NOT_FOUND" }, "TEAM_NOT_FOUND", 404],
    [{ code: "23505", message: "PROJECT_ALREADY_EXISTS" }, "PROJECT_ALREADY_EXISTS", 409],
    [{ code: "40001", message: "VERSION_CONFLICT" }, "VERSION_CONFLICT", 409],
    [{ code: "PT409", message: "project version conflict" }, "VERSION_CONFLICT", 409],
    [{ code: "PT409", message: "IDEMPOTENCY_CONFLICT" }, "IDEMPOTENCY_CONFLICT", 409],
    [{ code: "PT409", message: "PROJECT_TEAM_MAPPING_CONFLICT" }, "PROJECT_TEAM_MAPPING_CONFLICT", 409],
    [
      { code: "22023", message: "PROJECT_INDUSTRIAL_PARK_PROVINCE_MISMATCH" },
      "PROJECT_INDUSTRIAL_PARK_PROVINCE_MISMATCH",
      400,
    ],
    [
      { code: "22023", message: "PROJECT_TEAM_SCOPE_STATUS_FORBIDDEN" },
      "PROJECT_TEAM_SCOPE_STATUS_FORBIDDEN",
      400,
    ],
    [{ code: "XX000", message: "internal secret pg password" }, "PROJECT_UNAVAILABLE", 503],
  ];

  for (const [err, expectedCode, expectedStatus] of cases) {
    assert.equal(classifyProjectHubError(err), expectedCode);
    assert.equal(projectHubHttpStatusForError(expectedCode), expectedStatus);

    const repo = createProjectHubRepository(async () => ({ data: null, error: err }));
    const res = await handleGetProjectDetail(
      new Request("https://bi.hrpartner.vn/api/projects/proj-alpha"),
      "proj-alpha",
      makeDeps(repo).dependencies,
    );
    assert.equal(res.status, expectedStatus);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.code, expectedCode);
    assert.equal(body.message, projectHubErrorMessage(expectedCode));
    assert.equal(JSON.stringify(body).includes("secret pg password"), false);
  }

  for (const code of PROJECT_HUB_ERROR_CODES) {
    assert.ok(projectHubErrorMessage(code).length >= 10);
  }
});

test("fail-closed finance_summary & workforce_summary null projection", async () => {
  // Even if an upstream payload unexpectedly includes finance_summary/workforce_summary
  // while permissions are false, contract + repository fail-closed to null.
  const injectedDetail = makeDetailPayload({
    permissions: makePermissions({
      can_view_workforce_stats: false,
      can_view_finance_summary: false,
    }),
    workforce_summary: makeWorkforceSummary(),
    finance_summary: makeFinanceSummary(),
  });

  const projected = projectProjectHubDetail(injectedDetail);
  assert.ok(projected);
  assert.equal(projected.workforce_summary, null);
  assert.equal(projected.finance_summary, null);

  const repoDenied = createProjectHubRepository(async () => ({
    data: injectedDetail,
    error: null,
  }));
  const resDenied = await handleGetProjectDetail(
    new Request("https://bi.hrpartner.vn/api/projects/proj-alpha"),
    "proj-alpha",
    makeDeps(repoDenied).dependencies,
  );
  assert.equal(resDenied.status, 200);
  const bodyDenied = await resDenied.json();
  assert.equal(bodyDenied.data.workforce_summary, null);
  assert.equal(bodyDenied.data.finance_summary, null);

  // Authorized actor receives validated workforce_summary & finance_summary
  const authorizedDetail = makeDetailPayload({
    permissions: makePermissions({
      can_view_workforce_stats: true,
      can_view_finance_summary: true,
    }),
    workforce_summary: makeWorkforceSummary(),
    finance_summary: makeFinanceSummary(),
  });
  const repoAuthorized = createProjectHubRepository(async () => ({
    data: authorizedDetail,
    error: null,
  }));
  const resAuthorized = await handleGetProjectDetail(
    new Request("https://bi.hrpartner.vn/api/projects/proj-alpha"),
    "proj-alpha",
    makeDeps(repoAuthorized).dependencies,
  );
  assert.equal(resAuthorized.status, 200);
  const bodyAuthorized = await resAuthorized.json();
  assert.equal(bodyAuthorized.data.workforce_summary.active_on_count, 120);
  assert.equal(bodyAuthorized.data.finance_summary.net_balance_minor, "13000000");

  // Malformed finance_summary when authorized -> fail-closed 503 PROJECT_UNAVAILABLE
  const malformedFinance = makeDetailPayload({
    permissions: makePermissions({ can_view_finance_summary: true }),
    finance_summary: { bad: true },
  });
  const repoMalformed = createProjectHubRepository(async () => ({
    data: malformedFinance,
    error: null,
  }));
  const resMalformed = await handleGetProjectDetail(
    new Request("https://bi.hrpartner.vn/api/projects/proj-alpha"),
    "proj-alpha",
    makeDeps(repoMalformed).dependencies,
  );
  assert.equal(resMalformed.status, 503);

  // SEC-14: list projects projector accepts active_on_worker_count: null when can_view_workforce_stats is false
  const repoNullCount = createProjectHubRepository(async () => ({
    data: {
      facets: {
        total_count: 1,
        active_count: 1,
        preparing_count: 0,
        paused_count: 0,
        closed_count: 0,
        inactive_or_closed_count: 0,
        my_projects_count: 0,
        missing_gps_count: 0,
        filtered_count: 1,
        limit: 50,
        offset: 0,
        has_more: false,
      },
      permissions: makePermissions({ can_view_workforce_stats: false }),
      items: [
        {
          project_id: "proj-alpha",
          display_name: "Alpha Factory",
          active: true,
          version: 1,
          lifecycle_status: "ACTIVE",
          priority_level: "NORMAL",
          customer_name: null,
          manufacturing_industry: null,
          default_province_id: null,
          default_province_name: null,
          default_industrial_park_id: null,
          default_industrial_park_name: null,
          rehire_policy: "ALLOWED",
          rehire_cooldown_days: null,
          has_gps: false,
          location_address: null,
          location_radius_meters: null,
          location_confirmed_at: null,
          active_managers: [],
          active_accountants: [],
          active_team_count: 2,
          active_on_worker_count: null,
          published_brief_count: 0,
          is_my_project: false,
          updated_at: null,
        },
      ],
    },
    error: null,
  }));
  const listNullRes = await handleListProjects(
    new Request("https://bi.hrpartner.vn/api/projects"),
    makeDeps(repoNullCount).dependencies,
  );
  assert.equal(listNullRes.status, 200);
  const listNullBody = await listNullRes.json();
  assert.equal(listNullBody.data.items[0].active_on_worker_count, null);
});

test("repository invokes all 8 project_hub_*_v1 RPCs with exact parameter names", async () => {
  const rpcCalls = [];
  const repo = createProjectHubRepository(async (name, args) => {
    rpcCalls.push([name, args]);
    switch (name) {
      case "project_hub_get_filter_catalogs_v1":
        return {
          data: {
            provinces: [],
            industrial_parks: [],
            manager_candidates: [],
            accountant_candidates: [],
            teams: [],
            permissions: makePermissions(),
          },
          error: null,
        };
      case "project_hub_list_projects_v1":
        return {
          data: {
            facets: {
              total_count: 0,
              active_count: 0,
              preparing_count: 0,
              paused_count: 0,
              closed_count: 0,
              inactive_or_closed_count: 0,
              my_projects_count: 0,
              missing_gps_count: 0,
              filtered_count: 0,
              limit: 50,
              offset: 0,
              has_more: false,
            },
            permissions: makePermissions(),
            items: [],
          },
          error: null,
        };
      case "project_hub_get_project_detail_v1":
        return { data: makeDetailPayload(), error: null };
      case "project_hub_create_project_v1":
        return {
          data: {
            project_id: "p-new",
            display_name: "New Project",
            active: true,
            version: 1,
            revision_id: REVISION_ID,
            lifecycle_status: "ACTIVE",
            priority_level: "NORMAL",
            customer_name: null,
            manufacturing_industry: null,
            default_province_id: null,
            default_industrial_park_id: null,
            rehire_policy: "ALLOWED",
            rehire_cooldown_days: null,
            operational_notes: null,
            created: true,
          },
          error: null,
        };
      case "project_hub_update_profile_v1":
        return {
          data: {
            project_id: "p-new",
            display_name: "New Project 2",
            active: true,
            version: 2,
            revision_id: REVISION_ID,
            lifecycle_status: "ACTIVE",
            priority_level: "HIGH",
            customer_name: null,
            manufacturing_industry: null,
            default_province_id: null,
            default_industrial_park_id: null,
            rehire_policy: "ALLOWED",
            rehire_cooldown_days: null,
            operational_notes: null,
          },
          error: null,
        };
      case "project_hub_update_location_v1":
        return {
          data: {
            project_id: "p-new",
            display_name: "New Project 2",
            active: true,
            version: 3,
            revision_id: REVISION_ID,
            location: null,
          },
          error: null,
        };
      case "project_hub_grant_team_scope_v1":
        return {
          data: {
            mapping_id: MAPPING_ID,
            project_id: "p-new",
            team_id: TEAM_ID,
            valid_from: "2026-12-13",
            valid_to: null,
            version: 1,
            is_current: true,
            created_at: TS,
          },
          error: null,
        };
      case "project_hub_list_timeline_v1":
        return {
          data: {
            project_id: "p-new",
            total_count: 1,
            limit: 30,
            offset: 0,
            has_more: false,
            items: [
              {
                event_id: REVISION_ID,
                event_kind: "ACCOUNTANT_ASSIGNED",
                occurred_at: TS,
                actor_user_id: APP_USER_ID,
                actor_display_name: "Admin A",
                reason: null,
                summary: "Gán kế toán dự án",
                metadata: { project_id: "p-new" },
              },
            ],
          },
          error: null,
        };
      default:
        throw new Error(`Unexpected RPC ${name}`);
    }
  });

  const deps = makeDeps(repo).dependencies;
  assert.equal(
    (await handleGetProjectCatalogs(new Request("https://bi.hrpartner.vn/api/projects/catalogs"), deps)).status,
    200,
  );
  assert.equal(
    (await handleListProjects(new Request("https://bi.hrpartner.vn/api/projects"), deps)).status,
    200,
  );
  assert.equal(
    (
      await handleCreateProject(
        mutationRequest("https://bi.hrpartner.vn/api/projects", "POST", {
          project_id: "p-new",
          display_name: "New Project",
          reason: "Tạo mới",
          idempotency_key: IDEM_KEY,
        }),
        deps,
      )
    ).status,
    201,
  );
  assert.equal(
    (
      await handleGetProjectDetail(
        new Request("https://bi.hrpartner.vn/api/projects/p-new"),
        "p-new",
        deps,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handleUpdateProjectProfile(
        mutationRequest("https://bi.hrpartner.vn/api/projects/p-new", "PATCH", {
          expected_version: 1,
          patch: { priority_level: "HIGH" },
          reason: "Nâng ưu tiên",
          idempotency_key: IDEM_KEY,
        }),
        "p-new",
        deps,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handleUpdateProjectLocation(
        mutationRequest("https://bi.hrpartner.vn/api/projects/p-new/location", "PATCH", {
          expected_version: 2,
          clear: true,
          reason: "Xóa tọa độ",
          idempotency_key: IDEM_KEY,
        }),
        "p-new",
        deps,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handleGrantProjectTeamScope(
        mutationRequest("https://bi.hrpartner.vn/api/projects/p-new/team-scopes", "POST", {
          team_id: TEAM_ID,
          reason: "Gán tổ đội",
          idempotency_key: IDEM_KEY,
        }),
        "p-new",
        deps,
      )
    ).status,
    201,
  );
  assert.equal(
    (
      await handleListProjectTimeline(
        new Request("https://bi.hrpartner.vn/api/projects/p-new/timeline"),
        "p-new",
        deps,
      )
    ).status,
    200,
  );

  assert.deepEqual(
    rpcCalls.map(([name]) => name),
    [
      "project_hub_get_filter_catalogs_v1",
      "project_hub_list_projects_v1",
      "project_hub_create_project_v1",
      "project_hub_get_project_detail_v1",
      "project_hub_update_profile_v1",
      "project_hub_update_location_v1",
      "project_hub_grant_team_scope_v1",
      "project_hub_list_timeline_v1",
    ],
  );
  assert.equal(rpcCalls[1][1].p_manager_recruiter_id, null);
  assert.equal(rpcCalls[4][1].p_patch.priority_level, "HIGH");
});

test("route handlers & contract stay server-safe and free of direct table access", () => {
  const contractSource = readFileSync(new URL("./project-hub-contract.ts", import.meta.url), "utf8");
  const repoSource = readFileSync(new URL("./project-hub-repository.ts", import.meta.url), "utf8");
  assert.doesNotMatch(contractSource, /import\s+["']server-only["']/);
  assert.doesNotMatch(contractSource, /from\s+["']node:/);
  assert.match(repoSource, /import "server-only"/);
  assert.doesNotMatch(repoSource, /\.from\s*\(/);

  for (const routeFile of [
    "../../app/api/projects/route.ts",
    "../../app/api/projects/catalogs/route.ts",
    "../../app/api/projects/[projectId]/route.ts",
    "../../app/api/projects/[projectId]/location/route.ts",
    "../../app/api/projects/[projectId]/team-scopes/route.ts",
    "../../app/api/projects/[projectId]/timeline/route.ts",
  ]) {
    const src = readFileSync(new URL(routeFile, import.meta.url), "utf8");
    assert.match(src, /export const runtime = "nodejs"/, routeFile);
    assert.match(src, /export const dynamic = "force-dynamic"/, routeFile);
    assert.doesNotMatch(src, /\.from\s*\(/, routeFile);
  }
});

test("projectProjectHubDetail accepts and projects all 9 Wave 1 pay-cycle config fields from migration #421", async () => {
  const { projectProjectHubDetail } = await import("./project-hub-contract.ts");
  const base = makeDetailPayload();
  const withPayCycle = {
    ...base,
    profile: {
      ...base.profile,
      temp_cycle_type: "CALENDAR_MONTH",
      temp_cycle_anchor_day: 1,
      perm_cycle_type: "CUSTOM_ANCHOR_DAY",
      perm_cycle_anchor_day: 26,
      perm_fee_duration_days: 180,
      weekly_payroll_enabled: true,
      weekly_holdback_workdays: 3,
      advance_allowed_weekdays: [2, 4, 6],
      weekly_payroll_allowed_weekdays: [3, 5],
    },
  };
  const projected = projectProjectHubDetail(withPayCycle);
  assert.ok(projected, "Detail payload with #421 pay-cycle fields must project cleanly");
  assert.equal(projected.profile.temp_cycle_type, "CALENDAR_MONTH");
  assert.equal(projected.profile.temp_cycle_anchor_day, 1);
  assert.equal(projected.profile.perm_cycle_type, "CUSTOM_ANCHOR_DAY");
  assert.equal(projected.profile.perm_cycle_anchor_day, 26);
  assert.equal(projected.profile.perm_fee_duration_days, 180);
  assert.equal(projected.profile.weekly_payroll_enabled, true);
  assert.equal(projected.profile.weekly_holdback_workdays, 3);
  assert.deepEqual(projected.profile.advance_allowed_weekdays, [2, 4, 6]);
  assert.deepEqual(projected.profile.weekly_payroll_allowed_weekdays, [3, 5]);

  // Invalid weekday (>7) fails closed
  const invalid = {
    ...base,
    profile: {
      ...base.profile,
      advance_allowed_weekdays: [8],
    },
  };
  assert.equal(projectProjectHubDetail(invalid), null);
});
