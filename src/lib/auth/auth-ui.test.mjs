import assert from "node:assert/strict";
import test from "node:test";

import {
  BI_MAINTENANCE_ADMIN_PATH,
  SAFE_PARTNER_DESTINATIONS,
  SAFE_WORKER_DESTINATIONS,
  authUiErrorMessage,
  authUiLoginErrorMessage,
  parseWorkerOperationsDeepLink,
  resolvePostLoginDestination,
  resolveSafeAdminLoginNext,
  resolveSafeAuthDestination,
  resolveSafeWorkersLoginNext,
} from "./auth-ui.ts";

test("safe destination allowlist: static routes, allowlisted tabs, and canonical /admin/departments/<uuid>", () => {
  assert.equal(resolveSafeAuthDestination(null), "/");
  assert.equal(resolveSafeAuthDestination(undefined), "/");
  assert.equal(resolveSafeAuthDestination(""), "/");
  assert.equal(resolveSafeAuthDestination("/"), "/");
  assert.equal(resolveSafeAuthDestination("/?focus=crm"), "/?focus=crm");
  assert.equal(resolveSafeAuthDestination("/?focus=crm&evil=1"), "/?focus=crm");
  assert.equal(resolveSafeAuthDestination("/?focus=other&evil=1"), "/");
  assert.equal(resolveSafeAuthDestination("/#top"), "/");
  assert.equal(resolveSafeAuthDestination("/?focus=crm#top"), "/?focus=crm");
  assert.equal(resolveSafeAuthDestination("/profile"), "/profile");
  assert.equal(resolveSafeAuthDestination("/profile?evil=1"), "/profile");
  assert.equal(resolveSafeAuthDestination("/dashboard"), "/dashboard");
  assert.equal(resolveSafeAuthDestination("/direct-entry"), "/direct-entry");
  assert.equal(resolveSafeAuthDestination("/dashboard?tab=1"), "/dashboard");
  assert.equal(resolveSafeAuthDestination("/dashboard?tab=cccd-review"), "/dashboard?tab=cccd-review");
  assert.equal(resolveSafeAuthDestination("/dashboard?tab=duplicate-cccd&evil=1"), "/dashboard");
  assert.equal(resolveSafeAuthDestination("/dashboard?tab=offboarding"), "/dashboard?tab=offboarding");
  assert.equal(resolveSafeAuthDestination("/direct-entry#top"), "/direct-entry");

  assert.equal(resolveSafeAuthDestination("/leave?tab=approvals"), "/leave?tab=approvals");
  assert.equal(resolveSafeAuthDestination("/leave?tab=explanations"), "/leave?tab=explanations");
  assert.equal(resolveSafeAuthDestination("/crm"), "/crm");
  assert.equal(resolveSafeAuthDestination("/crm/leads"), "/crm/leads");
  assert.equal(resolveSafeAuthDestination("/crm/inbox"), "/crm/inbox");
  assert.equal(
    resolveSafeAuthDestination("/crm/inbox?conversationId=11111111-1111-4111-8111-111111111111&evil=1"),
    "/crm/inbox?conversationId=11111111-1111-4111-8111-111111111111",
  );
  assert.equal(resolveSafeAuthDestination("/crm/inbox?conversationId=not-a-uuid"), "/crm/inbox");
  assert.equal(resolveSafeAuthDestination("/crm/re-engagement"), "/crm/re-engagement");
  assert.equal(resolveSafeAuthDestination("/workforce/offboarding"), "/workforce/offboarding");
  assert.equal(resolveSafeAuthDestination("/crm/management"), "/crm/management");
  for (const tab of ["queue", "reconcile", "settings", "analytics", "weights"]) {
    assert.equal(
      resolveSafeAuthDestination(`/crm/management?tab=${tab}&evil=1`),
      `/crm/management?tab=${tab}`,
    );
  }
  assert.equal(resolveSafeAuthDestination("/crm/management?tab=bad"), "/crm/management");
  assert.equal(resolveSafeAuthDestination("/leave?tab=personal"), "/leave");
  assert.equal(resolveSafeAuthDestination("/leave/admin?tab=reports"), "/leave/admin?tab=reports");
  assert.equal(resolveSafeAuthDestination("/work-reports/assignments?tab=groups"), "/work-reports/assignments?tab=groups");
  assert.equal(resolveSafeAuthDestination("/work-reports/analytics?tab=summary"), "/work-reports/analytics?tab=summary");
  assert.equal(resolveSafeAuthDestination("/work-reports/analytics?tab=bad"), "/work-reports/analytics");

  assert.equal(resolveSafeAuthDestination("/admin"), "/admin");
  assert.equal(resolveSafeAuthDestination("/admin/organization/persons"), "/admin/organization/persons");
  assert.equal(resolveSafeAuthDestination("/admin/attendance?tab=monthly-matrix"), "/admin/attendance?tab=monthly-matrix");
  assert.equal(resolveSafeAuthDestination("/admin/attendance/config?tab=branches"), "/admin/attendance/config?tab=branches");
  assert.equal(
    resolveSafeAuthDestination("/admin/departments/40000000-0000-4000-8000-000000000003?from=catalog-teams&view=teams&foo=bar"),
    "/admin/departments/40000000-0000-4000-8000-000000000003?view=teams&from=catalog-teams",
  );
  assert.equal(
    resolveSafeAuthDestination("/admin/departments/40000000-0000-4000-8000-000000000003"),
    "/admin/departments/40000000-0000-4000-8000-000000000003",
  );

  assert.equal(resolveSafeAdminLoginNext("/admin/catalog/provinces"), "/admin/catalog/provinces");
  assert.equal(
    resolveSafeAdminLoginNext("/admin/departments/40000000-0000-4000-8000-000000000003?view=teams&from=catalog-teams"),
    "/admin/departments/40000000-0000-4000-8000-000000000003?view=teams&from=catalog-teams",
  );
  assert.equal(resolveSafeAdminLoginNext("/dashboard"), "/admin");
  assert.equal(resolveSafeAdminLoginNext("/admin/foo"), "/admin");
  assert.equal(resolveSafeAdminLoginNext("/admin/departments/bad"), "/admin");
  assert.equal(resolveSafeAdminLoginNext("//evil.example"), "/admin");
});

test("reject absolute, protocol-relative, encoded and out-of-allowlist destinations", () => {
  for (const next of [
    "https://evil.example/", "http://evil.example", "//evil.example",
    "%2F%2Fevil.example", "%2Fdashboard", "/admin/foo", "/admin/departments/bad",
    "/direct-entry-extra", "/dashboard/../direct-entry", "javascript:alert(1)",
    "/dashboard%00", "/partner", "/worker/profile",
  ]) {
    assert.equal(resolveSafeAuthDestination(next), "/", next);
  }
});

test("error-code mapping is sanitized and never echoes raw codes", () => {
  assert.equal(authUiErrorMessage("AUTH_REQUEST_INVALID"), "Thông tin đăng nhập chưa hợp lệ.");
  assert.equal(authUiErrorMessage("AUTH_INVALID_CREDENTIALS"), "Email hoặc mật khẩu không đúng.");
  assert.equal(authUiErrorMessage("ACCOUNT_NOT_AVAILABLE"), "Tài khoản chưa được cấp quyền sử dụng hệ thống.");
  assert.equal(authUiErrorMessage("AUTH_UNAVAILABLE"), "Hệ thống xác thực tạm thời không khả dụng.");
  assert.equal(authUiErrorMessage("UNKNOWN_CODE"), authUiErrorMessage("AUTH_UNAVAILABLE"));
  assert.equal(authUiErrorMessage("CSRF_REJECTED"), "Phiên hoặc yêu cầu không hợp lệ. Vui lòng tải lại trang.");
  assert.equal(authUiErrorMessage("CSRF_REJECTED").includes("CSRF_REJECTED"), false);

  for (const code of [
    "AUTH_LOGIN_MODE_MISMATCH",
    "AUTH_RATE_LIMITED",
    "ACCOUNT_PENDING_ACTIVATION",
    "PARTNER_ACTIVATION_INVALID",
    "PARTNER_ACTIVATION_IN_PROGRESS",
    "PARTNER_ACTIVATION_INDETERMINATE",
    "PARTNER_PASSWORD_INVALID",
    "PASSWORD_CHANGE_REQUIRED",
    "PARTNER_FORBIDDEN",
    "PARTNER_CODE_CONFLICT",
  ]) {
    const msg = authUiErrorMessage(code);
    assert.ok(msg.length > 0, code);
    assert.equal(msg.includes(code), false, code);
    assert.notEqual(msg, authUiErrorMessage("AUTH_UNAVAILABLE"), code);
  }
  assert.equal(
    authUiErrorMessage("PARTNER_PASSWORD_INVALID"),
    "Không được đặt mật khẩu mới trùng mật khẩu khởi tạo mặc định.",
  );
  assert.equal(
    authUiLoginErrorMessage("AUTH_INVALID_CREDENTIALS", "hrp"),
    "Email hoặc mật khẩu không đúng.",
  );
  assert.equal(
    authUiLoginErrorMessage("AUTH_INVALID_CREDENTIALS", "partner"),
    "Mã Vendor/CTV hoặc mật khẩu không đúng.",
  );
});

test("resolvePostLoginDestination separates BI employees and partner accounts safely", () => {
  assert.deepEqual(SAFE_PARTNER_DESTINATIONS, [
    "/partner",
    "/partner/recruitment",
    "/partner/workers",
    "/partner/finance",
    "/partner/profile",
    "/partner/change-password",
  ]);

  // Regular BI employee stays on BI allowlist and defaults to /
  assert.equal(resolvePostLoginDestination({ partner_account: undefined }, "/direct-entry"), "/direct-entry");
  assert.equal(resolvePostLoginDestination({ partner_account: undefined }, "/"), "/");
  assert.equal(resolvePostLoginDestination({ partner_account: undefined }, "/?focus=crm"), "/?focus=crm");
  assert.equal(resolvePostLoginDestination({ partner_account: undefined }, "/profile"), "/profile");
  assert.equal(resolvePostLoginDestination({ partner_account: undefined }, "/partner"), "/");
  assert.equal(resolvePostLoginDestination({ partner_account: undefined }, "/partner/recruitment"), "/");
  assert.equal(resolvePostLoginDestination({ ok: true, actor: {} }, "//evil.example"), "/");

  // Voluntary password change: even legacy ACTIVE_MUST_CHANGE_PASSWORD routes directly to portal
  assert.equal(
    resolvePostLoginDestination(
      {
        partner_account: {
          partner_kind: "VENDOR",
          account_state: "ACTIVE_MUST_CHANGE_PASSWORD",
          must_change_password: true,
        },
      },
      "/partner",
    ),
    "/partner",
  );
  assert.equal(
    resolvePostLoginDestination(
      {
        partner_account: {
          partner_kind: "VENDOR",
          account_state: "ACTIVE_MUST_CHANGE_PASSWORD",
          must_change_password: true,
        },
      },
      null,
    ),
    "/partner/recruitment",
  );

  // Active VENDOR defaults to /partner/recruitment and allows vendor portal destinations
  const activeVendor = {
    ok: true,
    actor: {
      partner_account: {
        partner_kind: "VENDOR",
        account_state: "ACTIVE",
        must_change_password: false,
      },
    },
  };
  assert.equal(resolvePostLoginDestination(activeVendor, null), "/partner/recruitment");
  assert.equal(resolvePostLoginDestination(activeVendor, "/partner/workers?page=2"), "/partner/workers");
  assert.equal(resolvePostLoginDestination(activeVendor, "/partner/finance?month=2026-11"), "/partner/finance");
  assert.equal(resolvePostLoginDestination(activeVendor, "/partner/profile"), "/partner/profile");
  assert.equal(resolvePostLoginDestination(activeVendor, "/dashboard"), "/partner/recruitment");

  // Active COLLABORATOR defaults to /partner/profile and rejects BI/vendor-only/external routes
  const activeCollab = {
    actor: {
      partner_account: {
        partner_kind: "COLLABORATOR",
        account_state: "ACTIVE",
        must_change_password: false,
      },
    },
  };
  assert.equal(resolvePostLoginDestination(activeCollab, null), "/partner/profile");
  assert.equal(resolvePostLoginDestination(activeCollab, "/partner/profile?tab=1"), "/partner/profile");
  assert.equal(resolvePostLoginDestination(activeCollab, "/partner/recruitment"), "/partner/profile");
  assert.equal(resolvePostLoginDestination(activeCollab, "/partner/workers"), "/partner/profile");
  assert.equal(resolvePostLoginDestination(activeCollab, "/partner/finance"), "/partner/finance");
  assert.equal(resolvePostLoginDestination(activeCollab, "/dashboard"), "/partner/profile");
  assert.equal(resolvePostLoginDestination(activeCollab, "/direct-entry"), "/partner/profile");
  assert.equal(resolvePostLoginDestination(activeCollab, "https://evil.example"), "/partner/profile");
});

test("worker portal destinations & worker login error messages stay isolated and safe", () => {
  assert.deepEqual(SAFE_WORKER_DESTINATIONS, [
    "/worker",
    "/worker/profile",
    "/worker/history",
    "/worker/account",
    "/worker/attendance",
    "/worker/complaints",
    "/worker/referrals",
  ]);

  assert.equal(
    authUiLoginErrorMessage("AUTH_INVALID_CREDENTIALS", "worker"),
    "CCCD, SĐT, mã NLĐ, username hoặc mật khẩu không đúng.",
  );
  assert.equal(
    authUiLoginErrorMessage("AUTH_REQUEST_INVALID", "worker"),
    "CCCD, SĐT, mã NLĐ hoặc username chưa hợp lệ (không dấu, không khoảng trắng).",
  );
  for (const code of [
    "WORKER_PORTAL_DISABLED",
    "WORKER_ACCOUNT_NOT_AVAILABLE",
    "WORKER_CCCD_INVALID",
    "WORKER_FORBIDDEN",
    "WORKER_PASSWORD_INVALID",
  ]) {
    const msg = authUiLoginErrorMessage(code, "worker");
    assert.ok(msg.length > 0, code);
    assert.equal(msg.includes(code), false, code);
    assert.notEqual(msg, authUiErrorMessage("AUTH_UNAVAILABLE"), code);
  }

  // First-time login worker (ACTIVE_MUST_CHANGE_PASSWORD) goes straight to /worker/profile
  const firstLoginWorker = {
    ok: true,
    actor: {
      worker_account: {
        account_state: "ACTIVE_MUST_CHANGE_PASSWORD",
        must_change_password: true,
      },
    },
  };
  assert.equal(resolvePostLoginDestination(firstLoginWorker, null), "/worker/profile");
  assert.equal(resolvePostLoginDestination(firstLoginWorker, "/worker/history?page=1"), "/worker/history");
  assert.equal(resolvePostLoginDestination(firstLoginWorker, "/worker/account"), "/worker/account");
  assert.equal(resolvePostLoginDestination(firstLoginWorker, "/dashboard"), "/worker/profile");
  assert.equal(resolvePostLoginDestination(firstLoginWorker, "/partner"), "/worker/profile");
  assert.equal(resolvePostLoginDestination(firstLoginWorker, "//evil.example"), "/worker/profile");

  // Wave 2 attendance route only allowed when caller/flag permits
  assert.equal(resolvePostLoginDestination(firstLoginWorker, "/worker/attendance"), "/worker/profile");
  assert.equal(
    resolvePostLoginDestination(firstLoginWorker, "/worker/attendance", {
      workerAttendanceEnabled: true,
    }),
    "/worker/attendance",
  );

  // Non-worker employees cannot be redirected into /worker/*
  assert.equal(resolvePostLoginDestination({ partner_account: undefined }, "/worker/profile"), "/");
});

test("resolvePostLoginDestination only routes Full Admin BI staff to maintenance recovery when biMaintenanceActive is true", () => {
  assert.equal(BI_MAINTENANCE_ADMIN_PATH, "/admin/settings/maintenance");

  const fullAdmin = {
    ok: true,
    actor: {
      capabilities: ["entry_admin", "recruiter_master_manage", "team_master_manage"],
      scopes: [{ kind: "all", reference: "all" }],
    },
  };
  const missingCapStaff = {
    ok: true,
    actor: {
      capabilities: ["recruiter_master_manage", "team_master_manage"],
      scopes: [{ kind: "all", reference: "all" }],
    },
  };
  const teamScopedStaff = {
    ok: true,
    actor: {
      capabilities: ["entry_admin", "recruiter_master_manage", "team_master_manage"],
      scopes: [{ kind: "team", reference: "team-1" }],
    },
  };
  const activeVendor = {
    ok: true,
    actor: {
      capabilities: [],
      scopes: [],
      partner_account: { partner_kind: "VENDOR", account_state: "ACTIVE", must_change_password: false },
    },
  };
  const activeCollab = {
    ok: true,
    actor: {
      capabilities: [],
      scopes: [],
      partner_account: { partner_kind: "COLLABORATOR", account_state: "ACTIVE", must_change_password: false },
    },
  };
  const activeWorker = {
    ok: true,
    actor: {
      capabilities: [],
      scopes: [],
      worker_account: { account_state: "ACTIVE", must_change_password: false },
    },
  };

  // Full Admin: redirected to maintenance recovery ONLY when biMaintenanceActive === true
  assert.equal(
    resolvePostLoginDestination(fullAdmin, null, { biMaintenanceActive: true }),
    "/admin/settings/maintenance",
  );
  assert.equal(
    resolvePostLoginDestination(fullAdmin, "/dashboard", { biMaintenanceActive: true }),
    "/admin/settings/maintenance",
  );
  assert.equal(
    resolvePostLoginDestination(fullAdmin, "/direct-entry", { biMaintenanceActive: true }),
    "/admin/settings/maintenance",
  );
  assert.equal(
    resolvePostLoginDestination(fullAdmin, null, { biMaintenanceActive: false }),
    "/",
  );
  assert.equal(
    resolvePostLoginDestination(fullAdmin, "/direct-entry", { biMaintenanceActive: false }),
    "/direct-entry",
  );

  // Non-Full-Admin staff: never redirected to maintenance recovery
  assert.equal(
    resolvePostLoginDestination(missingCapStaff, null, { biMaintenanceActive: true }),
    "/",
  );
  assert.equal(
    resolvePostLoginDestination(missingCapStaff, "/direct-entry", { biMaintenanceActive: true }),
    "/direct-entry",
  );
  assert.equal(
    resolvePostLoginDestination(teamScopedStaff, null, { biMaintenanceActive: true }),
    "/",
  );
  assert.equal(
    resolvePostLoginDestination({ ok: true, actor: {} }, null, { biMaintenanceActive: true }),
    "/",
  );

  // Vendor & CTV: never overridden to /admin/settings/maintenance when BI maintenance is active
  assert.equal(
    resolvePostLoginDestination(activeVendor, null, { biMaintenanceActive: true }),
    "/partner/recruitment",
  );
  assert.equal(
    resolvePostLoginDestination(activeVendor, "/partner/finance", { biMaintenanceActive: true }),
    "/partner/finance",
  );
  assert.equal(
    resolvePostLoginDestination(activeVendor, "/admin/settings/maintenance", { biMaintenanceActive: true }),
    "/partner/recruitment",
  );
  assert.equal(
    resolvePostLoginDestination(activeCollab, null, { biMaintenanceActive: true }),
    "/partner/profile",
  );
  assert.equal(
    resolvePostLoginDestination(activeCollab, "/partner/finance", { biMaintenanceActive: true }),
    "/partner/finance",
  );
  assert.equal(
    resolvePostLoginDestination(activeCollab, "/partner/recruitment", { biMaintenanceActive: true }),
    "/partner/profile",
  );
  assert.equal(
    resolvePostLoginDestination(activeCollab, "/admin/settings/maintenance", { biMaintenanceActive: true }),
    "/partner/profile",
  );

  // Worker: never overridden to /admin/settings/maintenance
  assert.equal(
    resolvePostLoginDestination(activeWorker, null, { biMaintenanceActive: true }),
    "/worker/profile",
  );
  assert.equal(
    resolvePostLoginDestination(activeWorker, "/worker/attendance", {
      workerAttendanceEnabled: true,
      biMaintenanceActive: true,
    }),
    "/worker/attendance",
  );
});

test("PM deep-link preservation on /direct-entry/workers and /direct-entry rejects raw CCCD and unknown params", () => {
  const entryId = "c1000000-0000-4000-8000-000000000001";
  const workerId = "a1000000-0000-4000-8000-000000000001";
  const projUuid = "40000000-0000-4000-8000-000000000002";

  // Preserves allowlisted params on /direct-entry/workers (both catalog ID and UUID project_id)
  assert.equal(
    resolveSafeAuthDestination(
      `/direct-entry/workers?scope=managed&project_id=proj_a&entry_id=${entryId.toUpperCase()}&worker_id=${workerId}&intake_confirmation_status=PENDING&cccd=001095000123&evil=1`,
    ),
    `/direct-entry/workers?scope=managed&project_id=proj_a&entry_id=${entryId}&worker_id=${workerId}&intake_confirmation_status=PENDING`,
  );
  assert.equal(
    resolveSafeAuthDestination(
      `/direct-entry/workers?scope=all&project_id=${projUuid.toUpperCase()}&intake_confirmation_status=CONFIRMED`,
    ),
    `/direct-entry/workers?scope=all&project_id=${projUuid}&intake_confirmation_status=CONFIRMED`,
  );

  // Rejects raw CCCD disguised as project_id, invalid scope, invalid UUID, invalid confirmation status
  assert.equal(
    resolveSafeAuthDestination(
      "/direct-entry/workers?scope=uploader&project_id=001095000123&entry_id=not-uuid&worker_id=001095000123&intake_confirmation_status=DRAFT&national_id=001095000123",
    ),
    "/direct-entry/workers",
  );

  // Preserves project_id & worker_id on /direct-entry and strips everything else
  assert.equal(
    resolveSafeAuthDestination(
      `/direct-entry?project_id=proj_alpha&worker_id=${workerId}&scope=managed&cccd=001095000123`,
    ),
    `/direct-entry?project_id=proj_alpha&worker_id=${workerId}`,
  );
  assert.equal(
    resolveSafeAuthDestination("/direct-entry?project_id=001095000123&worker_id=bad"),
    "/direct-entry",
  );

  // resolveSafeWorkersLoginNext prefers sanitized header path, falls back to searchParams, rejects external paths
  assert.equal(
    resolveSafeWorkersLoginNext(
      `/direct-entry/workers?scope=managed&project_id=proj_a&entry_id=${entryId}&cccd=001095000123`,
    ),
    `/direct-entry/workers?scope=managed&project_id=proj_a&entry_id=${entryId}`,
  );
  assert.equal(
    resolveSafeWorkersLoginNext(null, {
      scope: "managed",
      project_id: "proj_a",
      entry_id: entryId,
      cccd: "001095000123",
    }),
    `/direct-entry/workers?scope=managed&project_id=proj_a&entry_id=${entryId}`,
  );
  assert.equal(resolveSafeWorkersLoginNext("//evil.example/direct-entry/workers"), "/direct-entry/workers");
  assert.equal(resolveSafeWorkersLoginNext("/dashboard?tab=general"), "/direct-entry/workers");

  assert.deepEqual(
    parseWorkerOperationsDeepLink({
      scope: "managed",
      project_id: "proj_a",
      entry_id: entryId.toUpperCase(),
      worker_id: workerId,
      intake_confirmation_status: "PENDING",
      national_id: "001095000123",
    }),
    {
      initialScope: "managed",
      initialProjectId: "proj_a",
      initialEntryId: entryId,
      initialWorkerId: workerId,
      initialIntakeConfirmationStatus: "PENDING",
    },
  );

  // Preserves tab=profiles and tab=review-holds across auth destinations and login next, strips invalid/default tab
  assert.equal(
    resolveSafeAuthDestination(
      `/direct-entry/workers?scope=managed&project_id=proj_a&entry_id=${entryId}&intake_confirmation_status=PENDING&tab=profiles&evil=1`,
    ),
    `/direct-entry/workers?scope=managed&project_id=proj_a&entry_id=${entryId}&intake_confirmation_status=PENDING&tab=profiles`,
  );
  assert.equal(
    resolveSafeAuthDestination("/direct-entry/workers?tab=review-holds"),
    "/direct-entry/workers?tab=review-holds",
  );
  assert.equal(
    resolveSafeAuthDestination("/direct-entry/workers?tab=crm-handoff&project_id=proj_a&evil=1"),
    "/direct-entry/workers?project_id=proj_a&tab=crm-handoff",
  );
  assert.equal(
    resolveSafeAuthDestination("/direct-entry/workers?tab=workers"),
    "/direct-entry/workers",
  );
  assert.equal(
    resolveSafeAuthDestination("/direct-entry/workers?tab=invalid"),
    "/direct-entry/workers",
  );
  assert.equal(
    resolveSafeWorkersLoginNext("/direct-entry/workers?tab=review-holds&cccd=001095000123"),
    "/direct-entry/workers?tab=review-holds",
  );
  assert.equal(
    resolveSafeWorkersLoginNext("/direct-entry/workers?tab=crm-handoff&cccd=001095000123"),
    "/direct-entry/workers?tab=crm-handoff",
  );
  assert.equal(
    resolveSafeWorkersLoginNext(null, {
      tab: "crm-handoff",
      project_id: "proj_a",
    }),
    "/direct-entry/workers?project_id=proj_a&tab=crm-handoff",
  );
  assert.equal(
    resolveSafeWorkersLoginNext(null, {
      tab: "profiles",
      scope: "all",
      intake_confirmation_status: "CONFIRMED",
    }),
    "/direct-entry/workers?scope=all&intake_confirmation_status=CONFIRMED&tab=profiles",
  );
  assert.deepEqual(
    parseWorkerOperationsDeepLink({
      tab: "review-holds",
      intake_confirmation_status: "CONFIRMED",
    }),
    {
      initialPageTab: "review-holds",
      initialIntakeConfirmationStatus: "CONFIRMED",
    },
  );
  assert.deepEqual(parseWorkerOperationsDeepLink({ tab: "profiles" }), {
    initialPageTab: "profiles",
  });
  assert.deepEqual(parseWorkerOperationsDeepLink({ page_tab: "profiles" }), {
    initialPageTab: "profiles",
  });
  assert.deepEqual(parseWorkerOperationsDeepLink({ only_unattached: "true" }), {
    initialPageTab: "profiles",
  });
  assert.equal(
    resolveSafeWorkersLoginNext(null, { page_tab: "profiles" }),
    "/direct-entry/workers?tab=profiles",
  );
  assert.deepEqual(parseWorkerOperationsDeepLink({ tab: "crm-handoff" }), {
    initialPageTab: "crm-handoff",
  });
  assert.deepEqual(parseWorkerOperationsDeepLink({ tab: "unknown" }), {});

  assert.equal(
    resolveSafeAuthDestination(
      "/direct-entry/workers?scope=all&first_work_date_from=2026-12-05&first_work_date_to=2026-12-05&evil=1",
    ),
    "/direct-entry/workers?scope=all&first_work_date_from=2026-12-05&first_work_date_to=2026-12-05",
  );
  assert.equal(
    resolveSafeAuthDestination(
      "/direct-entry/workers?scope=all&first_work_date_from=2026-02-31&first_work_date_to=invalid",
    ),
    "/direct-entry/workers?scope=all",
  );
  assert.deepEqual(
    parseWorkerOperationsDeepLink({
      scope: "all",
      first_work_date_from: "2026-12-05",
      first_work_date_to: "2026-12-05",
    }),
    {
      initialScope: "all",
      initialFirstWorkDateFrom: "2026-12-05",
      initialFirstWorkDateTo: "2026-12-05",
    },
  );
  assert.equal(
    resolveSafeAuthDestination(
      `/direct-entry?worker_id=${workerId}&project_id=proj_a&recruiter_id=${entryId}&evil=1`,
    ),
    `/direct-entry?project_id=proj_a&worker_id=${workerId}&recruiter_id=${entryId}`,
  );
});
