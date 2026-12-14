import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createAuthLoginResponse,
  createAuthSessionResponse,
} from "../auth/auth-session-core.ts";
import {
  BI_MAINTENANCE_ADMIN_PATH,
  resolvePostLoginDestination,
  resolveSafeAuthDestination,
} from "../auth/auth-ui.ts";
import { createChangePasswordResponse } from "../auth/change-password-core.ts";
import { checkSameOriginRequest } from "../ai/gateway/http-guards.mjs";
import { DEFAULT_ORG_MAINTENANCE_STATE } from "./contract.ts";
import {
  evaluateProxyMaintenance,
  isMaintenanceExemptPath,
  resolveMaintenanceScopeForPath,
} from "./maintenance-guard.ts";

const FULL_ADMIN_ACTOR = {
  auth_subject: "11111111-1111-4111-8111-111111111111",
  app_user_id: "22222222-2222-4222-8222-222222222222",
  display_name: "System Owner",
  enabled: true,
  capabilities: ["entry_admin", "recruiter_master_manage", "team_master_manage"],
  scopes: [{ kind: "all", reference: "all", valid_from: "2026-01-01", valid_to: null }],
  effective_grants: [
    { capability: "entry_admin", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
    { capability: "recruiter_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
    { capability: "team_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
  ],
  self_recruiter_suggestion: null,
  session: { provider: "supabase", verification: "getUser", authenticated_at: null },
};

const STAFF_NON_ADMIN_ACTOR = {
  auth_subject: "33333333-3333-4333-8333-333333333333",
  app_user_id: "44444444-4444-4444-8444-444444444444",
  display_name: "HR Staff",
  enabled: true,
  capabilities: ["entry_create", "recruiter_master_manage"],
  scopes: [{ kind: "all", reference: "all", valid_from: "2026-01-01", valid_to: null }],
  effective_grants: [
    { capability: "entry_create", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
  ],
  self_recruiter_suggestion: null,
  session: { provider: "supabase", verification: "getUser", authenticated_at: null },
};

const PARTNER_ACTOR = {
  auth_subject: "55555555-5555-4555-8555-555555555555",
  app_user_id: "66666666-6666-4666-8666-666666666666",
  display_name: "Vendor A",
  enabled: true,
  capabilities: [],
  scopes: [],
  self_recruiter_suggestion: null,
  partner_account: {
    partner_kind: "VENDOR",
    partner_id: "vendor_a",
    account_state: "ACTIVE",
    must_change_password: false,
  },
  session: { provider: "supabase", verification: "getUser", authenticated_at: null },
};

const WORKER_ACTOR = {
  auth_subject: "77777777-7777-4777-8777-777777777777",
  app_user_id: "88888888-8888-4888-8888-888888888888",
  display_name: "Worker One",
  enabled: true,
  capabilities: [],
  scopes: [],
  self_recruiter_suggestion: null,
  worker_account: {
    cccd_masked: "********1234",
    cccd_last4: "1234",
    account_state: "ACTIVE",
    must_change_password: false,
    verified_episode_count: 1,
  },
  session: { provider: "supabase", verification: "getUser", authenticated_at: null },
};

test("proxy maintenance guard enforces independent BI and Portal scopes + exemptions", async () => {
  // 1. Disabled -> all pass
  for (const [pathname, hostRole] of [
    ["/", "bi"],
    ["/dashboard", "bi"],
    ["/api/reporting/overview", "bi"],
    ["/", "public-jobs"],
    ["/api/public/jobs", "public-jobs"],
  ]) {
    assert.equal(
      evaluateProxyMaintenance({
        pathname,
        hostRole,
        maintenance: DEFAULT_ORG_MAINTENANCE_STATE,
      }),
      null,
    );
  }

  // 2. Exemptions
  for (const exempt of [
    "/_next/static/chunk.js",
    "/favicon.ico",
    "/brand/hrpartner-logo.png",
    "/skins/christmas-2006/snow.svg",
    "/api/branding/assets/11111111-1111-4111-8111-111111111111",
    "/api/cron/worker-identity",
    "/api/webhooks/zalo-oa",
    "/api/webhooks/facebook",
    "/api/auth/logout",
    "/admin/settings/maintenance",
    "/api/admin/settings/maintenance",
    "/api/auth/login",
    "/api/auth/session",
    "/api/auth/change-password",
  ]) {
    assert.equal(isMaintenanceExemptPath(exempt, "bi"), true, `${exempt} exempt on bi`);
  }
  assert.equal(isMaintenanceExemptPath("/login", "bi"), true);
  assert.equal(isMaintenanceExemptPath("/login", "public-jobs"), false);

  // 3. BI maintenance enabled -> blocks BI pages (HTML) & BI APIs (JSON), leaves Portal open
  const biOnly = {
    ...DEFAULT_ORG_MAINTENANCE_STATE,
    biEnabled: true,
    biMessage: "Bảo trì Web BI <script>alert(1)</script>",
  };

  for (const biPage of [
    "/",
    "/dashboard",
    "/profile",
    "/direct-entry/workers",
    "/finance/reports",
    "/attendance/workers",
    "/leave",
    "/recruitment-posts",
    "/crm",
    "/crm/leads",
    "/crm/re-engagement",
    "/crm/management",
    "/work-reports/my-reports",
    "/salary-advances",
    "/bulletins",
    "/workforce/offboarding",
    "/projects",
    "/projects/PRJ-01",
    "/admin",
    "/admin/settings/appearance",
  ]) {
    const res = evaluateProxyMaintenance({
      pathname: biPage,
      hostRole: "bi",
      maintenance: biOnly,
    });
    assert.ok(res, `${biPage} must return 503`);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("retry-after"), "300");
    assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
    const html = await res.text();
    assert.match(html, /Tải lại/);
    assert.match(html, /href="\/login\?next=\/admin\/settings\/maintenance"/);
    assert.match(html, /Đăng nhập Quản trị/);
    assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  }

  for (const biApi of [
    "/api/admin/catalog/teams",
    "/api/reporting/overview",
    "/api/direct-entry/workers",
    "/api/attendance/check-in",
    "/api/leave/requests",
    "/api/recruitment-posts",
    "/api/salary-advance/requests",
    "/api/vendor-finance/ledgers",
    "/api/work-reports/obligations",
    "/api/worker-attendance/reconciliation",
    "/api/workforce/offboarding",
    "/api/bulletins",
    "/api/crm/today",
    "/api/crm/leads",
    "/api/home/summary",
    "/api/hrp-profiles/me",
    "/api/projects",
    "/api/projects/PRJ-01/media",
  ]) {
    const res = evaluateProxyMaintenance({
      pathname: biApi,
      hostRole: "bi",
      maintenance: biOnly,
    });
    assert.ok(res, `${biApi} must return 503`);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("retry-after"), "300");
    const json = await res.json();
    assert.deepEqual(json, {
      ok: false,
      code: "MAINTENANCE_MODE",
      error: "MAINTENANCE_MODE",
      scope: "bi",
      message: "Bảo trì Web BI <script>alert(1)</script>",
    });
  }

  // Public Jobs host (including / rewrite) stays open when only BI maintenance is ON
  assert.equal(
    evaluateProxyMaintenance({
      pathname: "/",
      hostRole: "public-jobs",
      maintenance: biOnly,
    }),
    null,
  );
  assert.equal(
    evaluateProxyMaintenance({
      pathname: "/viec-lam",
      hostRole: "public-jobs",
      maintenance: biOnly,
    }),
    null,
  );
  assert.equal(
    evaluateProxyMaintenance({
      pathname: "/api/public/jobs",
      hostRole: "public-jobs",
      maintenance: biOnly,
    }),
    null,
  );

  // 4. Portal maintenance enabled -> blocks Public Jobs pages/APIs & /worker/** & /partner/**, leaves BI open
  const portalOnly = {
    ...DEFAULT_ORG_MAINTENANCE_STATE,
    portalEnabled: true,
    portalMessage: "Bảo trì cổng Việc làm.",
  };

  for (const portalPage of [
    "/",
    "/viec-lam",
    "/viec-lam/cong-nhan-lap-rap",
    "/gioi-thieu",
    "/lien-he",
    "/login",
    "/worker/profile",
    "/partner/finance",
  ]) {
    const res = evaluateProxyMaintenance({
      pathname: portalPage,
      hostRole: "public-jobs",
      maintenance: portalOnly,
    });
    assert.ok(res, `${portalPage} on public-jobs must return 503`);
    assert.equal(res.status, 503);
    const html = await res.text();
    assert.match(html, /Bảo trì cổng Việc làm\./);
    assert.doesNotMatch(html, /Đăng nhập Quản trị/);
  }

  for (const portalApi of [
    ["/api/public/jobs", "public-jobs"],
    ["/api/worker/attendance/punch", "public-jobs"],
    ["/api/partner/finance", "public-jobs"],
    ["/api/partner/profile", "bi"],
    ["/api/auth/activate-partner", "bi"],
  ]) {
    const res = evaluateProxyMaintenance({
      pathname: portalApi[0],
      hostRole: portalApi[1],
      maintenance: portalOnly,
    });
    assert.ok(res, `${portalApi[0]} must return 503`);
    assert.equal(res.status, 503);
    const json = await res.json();
    assert.equal(json.ok, false);
    assert.equal(json.code, "MAINTENANCE_MODE");
    assert.equal(json.error, "MAINTENANCE_MODE");
    assert.equal(json.scope, "portal");
    assert.equal(json.message, "Bảo trì cổng Việc làm.");
  }

  assert.equal(
    evaluateProxyMaintenance({
      pathname: "/dashboard",
      hostRole: "bi",
      maintenance: portalOnly,
    }),
    null,
  );
  assert.equal(
    resolveMaintenanceScopeForPath("/admin/settings/maintenance", "bi"),
    null,
  );
});

test("webhook endpoints (/api/webhooks/zalo-oa, /api/webhooks/facebook) are maintenance-exempt on both bi and public-jobs hosts", () => {
  const fullMaintenance = {
    ...DEFAULT_ORG_MAINTENANCE_STATE,
    biEnabled: true,
    portalEnabled: true,
    biMessage: "Bảo trì Web BI.",
    portalMessage: "Bảo trì cổng Việc làm.",
  };

  for (const hostRole of ["bi", "public-jobs"]) {
    for (const webhookPath of [
      "/api/webhooks",
      "/api/webhooks/zalo-oa",
      "/api/webhooks/facebook",
    ]) {
      assert.equal(
        isMaintenanceExemptPath(webhookPath, hostRole),
        true,
        `${webhookPath} must be maintenance-exempt on ${hostRole}`,
      );
      assert.equal(
        resolveMaintenanceScopeForPath(webhookPath, hostRole),
        null,
        `${webhookPath} must resolve to null scope on ${hostRole}`,
      );
      assert.equal(
        evaluateProxyMaintenance({
          pathname: webhookPath,
          hostRole,
          maintenance: fullMaintenance,
        }),
        null,
        `${webhookPath} must pass through maintenance guard on ${hostRole}`,
      );
    }
  }
});

test("auth routes enforce maintenance scopes and Full Admin recovery path", async () => {
  assert.equal(
    resolveSafeAuthDestination("/admin/settings/maintenance"),
    "/admin/settings/maintenance",
  );

  const biMaintenance = {
    ...DEFAULT_ORG_MAINTENANCE_STATE,
    biEnabled: true,
    biMessage: "Web BI đang bảo trì.",
  };
  const portalMaintenance = {
    ...DEFAULT_ORG_MAINTENANCE_STATE,
    portalEnabled: true,
    portalMessage: "Cổng Việc làm đang bảo trì.",
  };

  function makeAuthReq(pathname, body) {
    return new Request(`https://bi.hrpartner.vn${pathname}`, {
      method: "POST",
      headers: {
        Origin: "https://bi.hrpartner.vn",
        Host: "bi.hrpartner.vn",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }

  // 1. Public jobs host login blocked immediately when portalEnabled=true
  let clientCalls = 0;
  const publicLoginBlocked = await createAuthLoginResponse(
    makeAuthReq("/api/auth/login", {
      email: "036198001234",
      password: "secret",
      login_mode: "worker",
    }),
    {
      createClient: async () => {
        clientCalls += 1;
        throw new Error("should not run");
      },
      repository: { loadByAuthSubject: async () => null },
      resolveActor: async () => ({ ok: false, reason: "UNAUTHENTICATED" }),
      now: () => "2026-12-08T00:00:00Z",
      hostScope: "public-jobs",
      workerPortalEnabled: true,
      getMaintenanceState: async () => portalMaintenance,
    },
  );
  assert.equal(publicLoginBlocked.status, 503);
  assert.equal(clientCalls, 0);
  assert.equal((await publicLoginBlocked.json()).scope, "portal");

  // 2. Public-jobs host partner login blocked with 503 when portalEnabled=true; BI host partner login rejected 403
  const publicPartnerLoginBlocked = await createAuthLoginResponse(
    makeAuthReq("/api/auth/login", {
      email: "vendor_a",
      password: "secret",
      login_mode: "partner",
    }),
    {
      createClient: async () => {
        clientCalls += 1;
        throw new Error("should not run");
      },
      repository: { loadByAuthSubject: async () => null },
      resolveActor: async () => ({ ok: false, reason: "UNAUTHENTICATED" }),
      now: () => "2026-12-08T00:00:00Z",
      hostScope: "public-jobs",
      partnerPortalEnabled: true,
      getMaintenanceState: async () => portalMaintenance,
    },
  );
  assert.equal(publicPartnerLoginBlocked.status, 503);
  assert.equal(clientCalls, 0);
  assert.equal((await publicPartnerLoginBlocked.json()).scope, "portal");

  const biPartnerLoginDenied = await createAuthLoginResponse(
    makeAuthReq("/api/auth/login", {
      email: "vendor_a",
      password: "secret",
      login_mode: "partner",
    }),
    {
      createClient: async () => {
        clientCalls += 1;
        throw new Error("should not run");
      },
      repository: { loadByAuthSubject: async () => null },
      resolveActor: async () => ({ ok: false, reason: "UNAUTHENTICATED" }),
      now: () => "2026-12-08T00:00:00Z",
      hostScope: "bi",
      partnerPortalEnabled: true,
      getMaintenanceState: async () => portalMaintenance,
    },
  );
  assert.equal(biPartnerLoginDenied.status, 403);
  assert.equal(clientCalls, 0);
  assert.equal((await biPartnerLoginDenied.json()).code, "AUTH_LOGIN_MODE_MISMATCH");

  // 3. BI host staff login with biEnabled=true: Full Admin succeeds, non-Full-Admin is signed out & gets 503
  let signOutCount = 0;
  const makeClient = (userId) => async () => ({
    auth: {
      signInWithPassword: async () => ({
        data: { user: { id: userId }, session: { access_token: "tok" } },
        error: null,
      }),
      getUser: async () => ({ data: { user: { id: userId } }, error: null }),
      signOut: async () => {
        signOutCount += 1;
        return { error: null };
      },
    },
  });

  const nonAdminLogin = await createAuthLoginResponse(
    makeAuthReq("/api/auth/login", {
      email: "hr@hrpartner.vn",
      password: "secret",
      login_mode: "hrp",
    }),
    {
      createClient: makeClient(STAFF_NON_ADMIN_ACTOR.auth_subject),
      repository: { loadByAuthSubject: async () => null },
      resolveActor: async () => ({ ok: true, actor: STAFF_NON_ADMIN_ACTOR }),
      now: () => "2026-12-08T00:00:00Z",
      hostScope: "bi",
      getMaintenanceState: async () => biMaintenance,
    },
  );
  assert.equal(nonAdminLogin.status, 503);
  assert.equal(signOutCount, 1);
  const nonAdminJson = await nonAdminLogin.json();
  assert.equal(nonAdminJson.code, "MAINTENANCE_MODE");
  assert.equal(nonAdminJson.scope, "bi");

  const fullAdminLogin = await createAuthLoginResponse(
    makeAuthReq("/api/auth/login", {
      email: "admin@hrpartner.vn",
      password: "secret",
      login_mode: "hrp",
    }),
    {
      createClient: makeClient(FULL_ADMIN_ACTOR.auth_subject),
      repository: { loadByAuthSubject: async () => null },
      resolveActor: async () => ({ ok: true, actor: FULL_ADMIN_ACTOR }),
      now: () => "2026-12-08T00:00:00Z",
      hostScope: "bi",
      getMaintenanceState: async () => biMaintenance,
    },
  );
  assert.equal(fullAdminLogin.status, 200);
  assert.equal((await fullAdminLogin.json()).ok, true);

  // 4. GET /api/auth/session enforcement
  assert.equal(
    (
      await createAuthSessionResponse(
        async () => ({ actor: { ok: false, reason: "UNAUTHENTICATED" } }),
        { hostScope: "bi", getMaintenanceState: async () => biMaintenance },
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await createAuthSessionResponse(
        async () => ({ actor: { ok: true, actor: STAFF_NON_ADMIN_ACTOR } }),
        { hostScope: "bi", getMaintenanceState: async () => biMaintenance },
      )
    ).status,
    503,
  );
  assert.equal(
    (
      await createAuthSessionResponse(
        async () => ({ actor: { ok: true, actor: FULL_ADMIN_ACTOR } }),
        { hostScope: "bi", getMaintenanceState: async () => biMaintenance },
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await createAuthSessionResponse(
        async () => ({ actor: { ok: true, actor: WORKER_ACTOR } }),
        { hostScope: "public-jobs", getMaintenanceState: async () => portalMaintenance },
      )
    ).status,
    503,
  );
  assert.equal(
    (
      await createAuthSessionResponse(
        async () => ({ actor: { ok: true, actor: PARTNER_ACTOR } }),
        { hostScope: "public-jobs", getMaintenanceState: async () => portalMaintenance },
      )
    ).status,
    503,
  );
  assert.equal(
    (
      await createAuthSessionResponse(
        async () => ({ actor: { ok: true, actor: PARTNER_ACTOR } }),
        { hostScope: "bi", getMaintenanceState: async () => portalMaintenance },
      )
    ).status,
    403,
  );

  const CTV_ACTOR = {
    auth_subject: "99999999-9999-4999-8999-999999999999",
    app_user_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    display_name: "CTV One",
    enabled: true,
    capabilities: [],
    scopes: [],
    self_recruiter_suggestion: null,
    partner_account: {
      partner_kind: "COLLABORATOR",
      partner_id: "ctv_one",
      account_state: "ACTIVE",
      must_change_password: false,
    },
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };

  // 4b. BI maintenance ON, Portal OFF: Vendor & CTV succeed on public-jobs host and resolve to portal routes (never admin maintenance),
  // while BI host rejects partner actors 403; Full Admin resolves to BI_MAINTENANCE_ADMIN_PATH, and non-Full-Admin staff receives 503.
  for (const [label, partnerActor, code, defaultPath] of [
    ["Vendor", PARTNER_ACTOR, "vendor_a", "/partner/recruitment"],
    ["CTV", CTV_ACTOR, "ctv_one", "/partner/profile"],
  ]) {
    const partnerLogin = await createAuthLoginResponse(
      makeAuthReq("/api/auth/login", { email: code, password: "secret", login_mode: "partner" }),
      {
        createClient: makeClient(partnerActor.auth_subject),
        repository: { loadByAuthSubject: async () => null },
        resolveActor: async () => ({ ok: true, actor: partnerActor }),
        now: () => "2026-12-08T00:00:00Z",
        hostScope: "public-jobs",
        partnerPortalEnabled: true,
        getMaintenanceState: async () => biMaintenance,
      },
    );
    assert.equal(partnerLogin.status, 200, `${label} login allowed on public-jobs during BI-only maintenance`);
    const partnerLoginJson = await partnerLogin.json();
    assert.equal(
      resolvePostLoginDestination(partnerLoginJson, null, { biMaintenanceActive: true }),
      defaultPath,
    );
    assert.equal(
      resolvePostLoginDestination(partnerLoginJson, "/partner/finance", { biMaintenanceActive: true }),
      "/partner/finance",
    );

    const partnerSession = await createAuthSessionResponse(
      async () => ({ actor: { ok: true, actor: partnerActor } }),
      { hostScope: "public-jobs", getMaintenanceState: async () => biMaintenance },
    );
    assert.equal(partnerSession.status, 200, `${label} session allowed on public-jobs during BI-only maintenance`);
    const partnerSessionJson = await partnerSession.json();
    assert.equal(
      resolvePostLoginDestination(partnerSessionJson, null, { biMaintenanceActive: true }),
      defaultPath,
    );

    const biRejectedSession = await createAuthSessionResponse(
      async () => ({ actor: { ok: true, actor: partnerActor } }),
      { hostScope: "bi", getMaintenanceState: async () => biMaintenance },
    );
    assert.equal(biRejectedSession.status, 403, `${label} session rejected on BI host`);
  }

  assert.equal(
    resolvePostLoginDestination(
      { ok: true, actor: FULL_ADMIN_ACTOR },
      null,
      { biMaintenanceActive: true },
    ),
    BI_MAINTENANCE_ADMIN_PATH,
  );
  assert.equal(
    resolvePostLoginDestination(
      { ok: true, actor: STAFF_NON_ADMIN_ACTOR },
      null,
      { biMaintenanceActive: true },
    ),
    "/",
  );

  // 4c. Both BI & Portal maintenance ON: Full Admin allowed (200 -> maintenance path); normal HRP staff -> 503 (bi);
  // Vendor & CTV -> 503 (portal).
  const bothMaintenance = {
    ...DEFAULT_ORG_MAINTENANCE_STATE,
    biEnabled: true,
    biMessage: "Web BI đang bảo trì.",
    portalEnabled: true,
    portalMessage: "Cổng Việc làm đang bảo trì.",
  };

  const bothAdminLogin = await createAuthLoginResponse(
    makeAuthReq("/api/auth/login", { email: "admin@hrpartner.vn", password: "secret", login_mode: "hrp" }),
    {
      createClient: makeClient(FULL_ADMIN_ACTOR.auth_subject),
      repository: { loadByAuthSubject: async () => null },
      resolveActor: async () => ({ ok: true, actor: FULL_ADMIN_ACTOR }),
      now: () => "2026-12-08T00:00:00Z",
      hostScope: "bi",
      getMaintenanceState: async () => bothMaintenance,
    },
  );
  assert.equal(bothAdminLogin.status, 200);
  assert.equal(
    resolvePostLoginDestination(await bothAdminLogin.json(), null, { biMaintenanceActive: true }),
    BI_MAINTENANCE_ADMIN_PATH,
  );

  const bothAdminSession = await createAuthSessionResponse(
    async () => ({ actor: { ok: true, actor: FULL_ADMIN_ACTOR } }),
    { hostScope: "bi", getMaintenanceState: async () => bothMaintenance },
  );
  assert.equal(bothAdminSession.status, 200);
  assert.equal(
    resolvePostLoginDestination(await bothAdminSession.json(), null, { biMaintenanceActive: true }),
    BI_MAINTENANCE_ADMIN_PATH,
  );

  const bothStaffLogin = await createAuthLoginResponse(
    makeAuthReq("/api/auth/login", { email: "hr@hrpartner.vn", password: "secret", login_mode: "hrp" }),
    {
      createClient: makeClient(STAFF_NON_ADMIN_ACTOR.auth_subject),
      repository: { loadByAuthSubject: async () => null },
      resolveActor: async () => ({ ok: true, actor: STAFF_NON_ADMIN_ACTOR }),
      now: () => "2026-12-08T00:00:00Z",
      hostScope: "bi",
      getMaintenanceState: async () => bothMaintenance,
    },
  );
  assert.equal(bothStaffLogin.status, 503);
  assert.equal((await bothStaffLogin.json()).scope, "bi");

  const bothStaffSession = await createAuthSessionResponse(
    async () => ({ actor: { ok: true, actor: STAFF_NON_ADMIN_ACTOR } }),
    { hostScope: "bi", getMaintenanceState: async () => bothMaintenance },
  );
  assert.equal(bothStaffSession.status, 503);
  assert.equal((await bothStaffSession.json()).scope, "bi");

  const ctvPortalBlocked = await createAuthLoginResponse(
    makeAuthReq("/api/auth/login", { email: "ctv_one", password: "secret", login_mode: "partner" }),
    {
      createClient: makeClient(CTV_ACTOR.auth_subject),
      repository: { loadByAuthSubject: async () => null },
      resolveActor: async () => ({ ok: true, actor: CTV_ACTOR }),
      now: () => "2026-12-08T00:00:00Z",
      hostScope: "public-jobs",
      partnerPortalEnabled: true,
      getMaintenanceState: async () => portalMaintenance,
    },
  );
  assert.equal(ctvPortalBlocked.status, 503);
  assert.equal((await ctvPortalBlocked.json()).scope, "portal");

  // 5. POST /api/auth/change-password enforcement
  const makePwClient = (authSubject, email) => async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: authSubject, email } }, error: null }),
      signInWithPassword: async () => ({
        data: { user: { id: authSubject, email } },
        error: null,
      }),
      updateUser: async () => ({
        data: { user: { id: authSubject, email } },
        error: null,
      }),
    },
  });
  const pwBody = {
    currentPassword: "old-password-1",
    newPassword: "new-password-2",
    confirmPassword: "new-password-2",
  };

  assert.equal(
    (
      await createChangePasswordResponse(makeAuthReq("/api/auth/change-password", pwBody), {
        createClient: makePwClient(STAFF_NON_ADMIN_ACTOR.auth_subject, "hr@hrpartner.vn"),
        now: () => "2026-12-08T00:00:00Z",
        hostScope: "bi",
        resolveActor: async () => ({ ok: true, actor: STAFF_NON_ADMIN_ACTOR }),
        getMaintenanceState: async () => biMaintenance,
      })
    ).status,
    503,
  );
  assert.equal(
    (
      await createChangePasswordResponse(makeAuthReq("/api/auth/change-password", pwBody), {
        createClient: makePwClient(FULL_ADMIN_ACTOR.auth_subject, "admin@hrpartner.vn"),
        now: () => "2026-12-08T00:00:00Z",
        hostScope: "bi",
        resolveActor: async () => ({ ok: true, actor: FULL_ADMIN_ACTOR }),
        getMaintenanceState: async () => biMaintenance,
      })
    ).status,
    200,
  );
});

test("SEC-30: checkSameOriginRequest enforces scheme parity and HTTPS in production", () => {
  // Same HTTPS scheme & host -> ok
  assert.equal(
    checkSameOriginRequest({
      origin: "https://bi.hrpartner.vn",
      host: "bi.hrpartner.vn",
      secFetchSite: "same-origin",
      forwardedProto: "https",
      nodeEnv: "production",
    }).ok,
    true,
  );

  // HTTP Origin downgraded against HTTPS x-forwarded-proto or requestUrl -> rejected
  assert.equal(
    checkSameOriginRequest({
      origin: "http://bi.hrpartner.vn",
      host: "bi.hrpartner.vn",
      secFetchSite: "same-origin",
      forwardedProto: "https",
      nodeEnv: "production",
    }).ok,
    false,
  );
  assert.equal(
    checkSameOriginRequest({
      origin: "http://bi.hrpartner.vn",
      host: "bi.hrpartner.vn",
      secFetchSite: "same-origin",
      requestUrl: "https://bi.hrpartner.vn/api/projects",
      nodeEnv: "development",
    }).ok,
    false,
  );

  // Legacy 3-arg call in production rejects http: Origin even when forwardedProto/requestUrl omitted
  assert.equal(
    checkSameOriginRequest({
      origin: "http://bi.hrpartner.vn",
      host: "bi.hrpartner.vn",
      secFetchSite: "same-origin",
      nodeEnv: "production",
    }).ok,
    false,
  );
  assert.equal(
    checkSameOriginRequest({
      origin: "https://bi.hrpartner.vn",
      host: "bi.hrpartner.vn",
      secFetchSite: "same-origin",
      nodeEnv: "production",
    }).ok,
    true,
  );

  // Non-http(s) scheme and malicious Host header rejected
  assert.equal(
    checkSameOriginRequest({
      origin: "ftp://bi.hrpartner.vn",
      host: "bi.hrpartner.vn",
      secFetchSite: "same-origin",
    }).ok,
    false,
  );
  assert.equal(
    checkSameOriginRequest({
      origin: "https://bi.hrpartner.vn",
      host: "evil.com@bi.hrpartner.vn",
      secFetchSite: "same-origin",
    }).ok,
    false,
  );
});
