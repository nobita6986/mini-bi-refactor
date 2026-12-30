/**
 * Targeted tests cho navigation registry.
 * Style: node:test + pure assertions trên module exports.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

const mod = await import("./registry.ts");
const {
  CURRENT_NAV_ENTRIES,
  NAV_ENTRIES,
  NAV_SUBGROUP_LABELS,
  entriesForViewport,
  findActiveNavEntry,
  findEntryByPath,
  groupNavEntries,
  projectNavMenuEntries,
} = mod;
const { isDirectEntryUiEnabled } = await import("../direct-entry/ui-model.ts");

const EXPECTED_CURRENT_IDS = [
  "admin-approvals",
  "admin-branches",
  "admin-departments",
  "admin-permission-groups",
  "admin-settings-appearance",
  "admin-users",
  "approvals",
  "assets",
  "attendance-config",
  "attendance-explanations",
  "attendance-report",
  "branch-finance",
  "bulletins",
  "catalog-collaborators",
  "catalog-industrial-parks",
  "catalog-labor-types",
  "catalog-personnel",
  "catalog-project-team-scopes",
  "catalog-provinces",
  "catalog-teams",
  "catalog-vendors",
  "cccd-review",
  "change-requests",
  "crm-inbox",
  "crm-leads",
  "crm-management",
  "dashboard",
  "direct-entry",
  "finance",
  "finance-reports",
  "leave",
  "leave-admin",
  "leave-approvals",
  "partner-finance",
  "partner-profile",
  "partner-public-jobs",
  "partner-recruitment",
  "partner-workers",
  "project-operations",
  "recruitment-posts",
  "salary-advances",
  "work-report-analytics",
  "work-report-assignments",
  "work-report-delegations",
  "work-report-reviews",
  "work-report-templates",
  "work-reports",
  "workday-payroll",
  "worker-account",
  "worker-attendance",
  "worker-attendance-report",
  "worker-complaints",
  "worker-edit-history",
  "worker-history",
  "worker-notifications",
  "worker-operations",
  "worker-profile",
  "worker-referrals",
];

test("CURRENT_NAV_ENTRIES chứa đầy đủ các entry hiện hành trong một registry", () => {
  assert.equal(CURRENT_NAV_ENTRIES.length, EXPECTED_CURRENT_IDS.length);
  const ids = CURRENT_NAV_ENTRIES.map((e) => e.id).sort();
  assert.deepEqual(ids, EXPECTED_CURRENT_IDS, `got ids: ${ids.join(",")}`);
});

test("Global IA nav groups enforce 6-item internal hierarchy and preserve external portals while omitting empty groups", () => {
  const menu = groupNavEntries(
    entriesForViewport("desktop", true).map(({ id, label, path, group, subGroup }) => ({
      id,
      label,
      path,
      group,
      ...(subGroup ? { subGroup } : {}),
    })),
  );
  assert.deepEqual(
    menu
      .filter((item) => item.type === "group")
      .map((item) => ({
        id: item.id,
        label: item.label,
        children: item.entries.map((entry) => entry.id),
      })),
    [
      {
        id: "recruitment",
        label: "Tuyển dụng",
        children: [
          "direct-entry",
          "worker-operations",
          "project-operations",
          "recruitment-posts",
          "cccd-review",
          "worker-edit-history",
          "worker-complaints",
          "worker-referrals",
          "worker-notifications",
          "catalog-personnel",
          "catalog-teams",
          "catalog-labor-types",
          "catalog-provinces",
          "catalog-industrial-parks",
          "catalog-project-team-scopes",
          "catalog-vendors",
          "catalog-collaborators",
        ],
      },
      {
        id: "crm",
        label: "CRM",
        children: ["crm-leads", "crm-inbox", "crm-management"],
      },
      {
        id: "attendance-leave",
        label: "Công & Phép",
        children: [
          "leave",
          "leave-approvals",
          "attendance-explanations",
          "attendance-report",
          "worker-attendance-report",
          "leave-admin",
          "attendance-config",
        ],
      },
      {
        id: "work",
        label: "Công việc",
        children: [
          "work-reports",
          "work-report-assignments",
          "work-report-reviews",
          "work-report-analytics",
          "work-report-templates",
          "work-report-delegations",
          "bulletins",
          "approvals",
        ],
      },
      {
        id: "finance",
        label: "Tài chính",
        children: ["finance", "finance-reports", "salary-advances", "workday-payroll", "branch-finance"],
      },
      {
        id: "admin",
        label: "Quản trị",
        children: [
          "admin-users",
          "admin-permission-groups",
          "admin-departments",
          "admin-branches",
          "assets",
          "admin-settings-appearance",
          "admin-approvals",
        ],
      },
      {
        id: "my-work",
        label: "Công việc của tôi",
        children: ["partner-profile"],
      },
    ],
  );
  assert.equal(NAV_SUBGROUP_LABELS["recruitment-catalog"], "Danh mục tuyển dụng");
  assert.deepEqual(
    menu.map((item) => (item.type === "entry" ? item.entry.id : `group:${item.id}`)),
    [
      "dashboard",
      "group:recruitment",
      "group:crm",
      "group:attendance-leave",
      "group:work",
      "group:finance",
      "group:admin",
      "partner-public-jobs",
      "partner-recruitment",
      "partner-workers",
      "partner-finance",
      "group:my-work",
      "worker-profile",
      "worker-history",
      "worker-account",
      "worker-attendance",
    ],
  );
  const dashboardOnly = CURRENT_NAV_ENTRIES.filter((entry) => entry.id === "dashboard").map(
    ({ id, label, path, group }) => ({ id, label, path, group }),
  );
  assert.deepEqual(
    groupNavEntries(dashboardOnly).map((item) => (item.type === "entry" ? item.entry.id : item.id)),
    ["dashboard"],
  );
});

test("Dashboard label là 'Tổng quan', path '/', exactPaths ['/', '/crm'] và matchPaths ['/dashboard']", () => {
  const dashboard = CURRENT_NAV_ENTRIES.find((e) => e.id === "dashboard");
  assert.ok(dashboard);
  assert.equal(dashboard?.label, "Tổng quan");
  assert.equal(dashboard?.path, "/");
  assert.deepEqual(dashboard?.exactPaths, ["/", "/crm"]);
  assert.deepEqual(dashboard?.matchPaths, ["/dashboard"]);
  const adminSettings = CURRENT_NAV_ENTRIES.find((e) => e.id === "admin-settings-appearance");
  assert.ok(adminSettings);
  assert.equal(adminSettings?.label, "Cài đặt");
  assert.equal(adminSettings?.path, "/admin/settings/appearance");
  assert.equal(adminSettings?.group, "admin");
});

test("Direct Entry status current, label 'Nhập hồ sơ', desktop + mobile visible", () => {
  const direct = CURRENT_NAV_ENTRIES.find((e) => e.id === "direct-entry");
  assert.ok(direct);
  assert.equal(direct?.status, "current");
  assert.equal(direct?.label, "Nhập hồ sơ");
  assert.equal(direct?.group, "recruitment");
  assert.equal(direct?.visibility.desktop, true);
  assert.equal(direct?.visibility.mobile, true);
  assert.equal(direct?.path, "/direct-entry");
});

test("Pipeline Check đã bị loại khỏi CURRENT_NAV_ENTRIES và toàn bộ NAV_ENTRIES", () => {
  const all = NAV_ENTRIES.map((e) => e.id);
  assert.ok(!all.includes("pipeline-check"), "NAV_ENTRIES không còn 'pipeline-check'");
  const currentIds = CURRENT_NAV_ENTRIES.map((e) => e.id);
  assert.ok(!currentIds.includes("pipeline-check"), "CURRENT_NAV_ENTRIES không còn 'pipeline-check'");
});

test("Work Reports hiện trong nhóm Công việc với đủ 6 mục riêng biệt", () => {
  const myReports = CURRENT_NAV_ENTRIES.find((item) => item.id === "work-reports");
  assert.ok(myReports);
  assert.equal(myReports?.status, "current");
  assert.equal(myReports?.label, "Báo cáo của tôi");
  assert.equal(myReports?.path, "/work-reports");
  assert.equal(myReports?.group, "work");

  for (const [id, label, path] of [
    ["work-report-assignments", "Giao báo cáo", "/work-reports/assignments"],
    ["work-report-reviews", "Duyệt báo cáo", "/work-reports/reviews"],
    ["work-report-analytics", "Theo dõi báo cáo", "/work-reports/analytics"],
    ["work-report-templates", "Mẫu báo cáo", "/work-reports/templates"],
    ["work-report-delegations", "Ủy quyền", "/work-reports/delegations"],
  ]) {
    const entry = CURRENT_NAV_ENTRIES.find((item) => item.id === id);
    assert.ok(entry, `missing ${id}`);
    assert.equal(entry.label, label);
    assert.equal(entry.path, path);
    assert.equal(entry.group, "work");
    assert.deepEqual(entry.visibility, { desktop: true, mobile: true });
  }
});

test("Change Requests giữ route nhưng ẩn khỏi menu desktop và mobile", () => {
  const entry = CURRENT_NAV_ENTRIES.find((item) => item.id === "change-requests");
  assert.ok(entry);
  assert.equal(entry?.label, "Yêu cầu chỉnh sửa hồ sơ");
  assert.equal(entry?.path, "/direct-entry/change-requests");
  assert.equal(entry?.group, "recruitment");
  assert.deepEqual(entry?.visibility, { desktop: false, mobile: false });
  assert.equal(entriesForViewport("desktop", true).some((item) => item.id === "change-requests"), false);
  assert.equal(entriesForViewport("mobile", true).some((item) => item.id === "change-requests"), false);
  assert.equal(findEntryByPath("/direct-entry/change-requests")?.id, "change-requests");
  assert.equal(
    findActiveNavEntry("/direct-entry/change-requests", [{ id: "dashboard" }, { id: "direct-entry" }]),
    undefined,
  );
});

test("Attendance & Leave group contains personal leave, approvals, explanations, HRP attendance report, worker attendance, leave admin & attendance config", () => {
  const expected = [
    ["leave", "Nghỉ phép của tôi", "/leave", "leave"],
    ["leave-approvals", "Duyệt phép", "/leave?tab=approvals", "leave_approvals"],
    ["attendance-explanations", "Giải trình chấm công", "/leave?tab=explanations", "attendance_explanations"],
    ["attendance-report", "Báo cáo chấm công HRP", "/admin/attendance", "attendance_report"],
    ["worker-attendance-report", "Chấm công NLĐ", "/attendance/workers", "worker_attendance_report"],
    ["leave-admin", "Quản trị nghỉ phép", "/leave/admin", "leave_admin"],
    ["attendance-config", "Cấu hình chấm công", "/admin/attendance/config", "attendance_config"],
  ];
  for (const [id, label, path, capability] of expected) {
    const entry = CURRENT_NAV_ENTRIES.find((item) => item.id === id);
    assert.ok(entry, id);
    assert.equal(entry.label, label);
    assert.equal(entry.path, path);
    assert.equal(entry.capability, capability);
    assert.equal(entry.group, "attendance-leave");
    assert.deepEqual(entry.visibility, { desktop: true, mobile: true });
  }
});

test("Finance group entries Công nợ đối tác (/finance/vendors), Báo cáo công nợ (/finance/reports) and Ứng lương (/salary-advances) belong to 'finance' and highlight child routes", () => {
  const entry = CURRENT_NAV_ENTRIES.find((item) => item.id === "finance");
  assert.ok(entry);
  assert.equal(entry?.label, "Công nợ đối tác");
  assert.equal(entry?.path, "/finance/vendors");
  assert.equal(entry?.group, "finance");
  assert.equal(entry?.capability, "vendor_finance");
  assert.deepEqual(entry?.visibility, { desktop: true, mobile: true });
  for (const childPath of [
    "/finance",
    "/finance/vendors",
    "/finance/vendors/vendor_1",
    "/finance/opening-balance",
    "/finance/project-assignments",
    "/finance/documents/00000000-0000-4000-8000-000000000001",
  ]) {
    assert.equal(findEntryByPath(childPath)?.id, "finance", childPath);
  }
  const financeReports = CURRENT_NAV_ENTRIES.find((item) => item.id === "finance-reports");
  assert.ok(financeReports);
  assert.equal(financeReports?.label, "Báo cáo công nợ");
  assert.equal(financeReports?.path, "/finance/reports");
  assert.equal(financeReports?.group, "finance");
  assert.equal(findEntryByPath("/finance/reports")?.id, "finance-reports");

  const salaryAdvances = CURRENT_NAV_ENTRIES.find((item) => item.id === "salary-advances");
  assert.ok(salaryAdvances);
  assert.equal(salaryAdvances?.label, "Ứng lương NLĐ");
  assert.equal(salaryAdvances?.path, "/salary-advances");
  assert.equal(salaryAdvances?.group, "finance");
  assert.equal(salaryAdvances?.capability, "salary_advances");
});

test("projectNavMenuEntries attaches badgeCount on Duyệt phép only when pendingLeaveApprovalCount > 0 and preserves subGroup", () => {
  const entries = CURRENT_NAV_ENTRIES.filter(
    (entry) => entry.id === "leave-approvals" || entry.id === "catalog-personnel" || entry.id === "dashboard",
  );
  const withPending = projectNavMenuEntries(entries, {
    capabilities: [],
    scopes: [],
    hasLeaveApprovalAccess: true,
    pendingLeaveApprovalCount: 4,
  });
  assert.equal(withPending.find((e) => e.id === "leave-approvals")?.badgeCount, 4);
  assert.equal(withPending.find((e) => e.id === "catalog-personnel")?.subGroup, "recruitment-catalog");
  assert.equal("badgeCount" in (withPending.find((e) => e.id === "dashboard") ?? {}), false);

  const zeroPending = projectNavMenuEntries(entries, {
    capabilities: [],
    scopes: [],
    hasLeaveApprovalAccess: true,
    pendingLeaveApprovalCount: 0,
  });
  assert.equal("badgeCount" in (zeroPending.find((e) => e.id === "leave-approvals") ?? {}), false);
});

const EXPECTED_WITHOUT_DIRECT_ENTRY = EXPECTED_CURRENT_IDS.filter(
  (id) => !["direct-entry", "worker-operations", "change-requests"].includes(id),
);

test("Desktop viewport theo feature flag, luôn giữ Dashboard và ẩn 3 mục /direct-entry* khi flag off", () => {
  const desktop = entriesForViewport("desktop", true);
  assert.ok(!desktop.some((e) => e.id === "pipeline-check"));
  assert.ok(desktop.some((e) => e.id === "dashboard"));
  assert.ok(desktop.some((e) => e.id === "direct-entry"));
  assert.deepEqual(
    entriesForViewport("desktop", false).map((entry) => entry.id).sort(),
    EXPECTED_WITHOUT_DIRECT_ENTRY,
  );
});

test("Mobile viewport theo feature flag, luôn giữ Dashboard và ẩn 3 mục /direct-entry* khi flag off", () => {
  const mobile = entriesForViewport("mobile", true);
  assert.ok(!mobile.some((e) => e.id === "pipeline-check"));
  assert.ok(mobile.some((e) => e.id === "dashboard"));
  assert.ok(mobile.some((e) => e.id === "direct-entry"));
  assert.deepEqual(
    entriesForViewport("mobile", false).map((entry) => entry.id).sort(),
    EXPECTED_WITHOUT_DIRECT_ENTRY,
  );
});

test("feature flag Direct Entry chỉ mở với giá trị chính xác true", () => {
  assert.equal(isDirectEntryUiEnabled("true"), true);
  for (const flag of [undefined, "", "false", "TRUE", "1", " true "]) {
    assert.equal(isDirectEntryUiEnabled(flag), false, String(flag));
    assert.deepEqual(
      entriesForViewport("desktop", isDirectEntryUiEnabled(flag)).map((entry) => entry.id).sort(),
      EXPECTED_WITHOUT_DIRECT_ENTRY,
    );
    assert.deepEqual(
      entriesForViewport("mobile", isDirectEntryUiEnabled(flag)).map((entry) => entry.id).sort(),
      EXPECTED_WITHOUT_DIRECT_ENTRY,
    );
  }
});

test("Direct Entry capability metadata biểu diễn 'một trong entry_own | entry_team | entry_admin'", () => {
  const direct = CURRENT_NAV_ENTRIES.find((e) => e.id === "direct-entry");
  assert.ok(direct);
  assert.ok(
    ["entry_own", "entry_team", "entry_admin"].includes(direct?.capability ?? ""),
    `capability phải là một trong entry_own | entry_team | entry_admin, got '${direct?.capability}'`,
  );
});

test("registry: mỗi entry có id ổn định, label, path, icon, status, capability, visibility", () => {
  const validCapabilities = [
    "any",
    "owner",
    "finance",
    "vendor_finance",
    "hrp",
    "entry_own",
    "entry_team",
    "entry_admin",
    "project_admin",
    "project_hub",
    "worker_operations",
    "change_requests",
    "admin_area",
    "admin_security",
    "admin_permission_groups",
    "admin_approvals",
    "branches",
    "assets",
    "branch_finance",
    "catalog_admin_area",
    "recruitment_location_catalog",
    "vendor_catalog",
    "worker_edit_history",
    "recruitment_posts",
    "bulletins",
    "cccd_review",
    "attendance_report",
    "attendance_config",
    "worker_attendance_report",
    "work_reports",
    "work_report_management",
    "work_report_assignments",
    "work_report_reviews",
    "work_report_analytics",
    "work_report_templates",
    "work_report_delegations",
    "approvals",
    "workforce_offboarding",
    "crm_operate",
    "crm_manage",
    "crm_management_or_bod",
    "leave",
    "leave_approvals",
    "attendance_explanations",
    "leave_admin",
    "salary_advances",
    "workday_payroll",
    "worker_complaints",
    "worker_referrals",
    "worker_notifications",
    "partner_vendor",
    "partner_collaborator",
    "partner_portal",
    "worker_portal",
    "worker_attendance",
  ];
  for (const entry of NAV_ENTRIES) {
    assert.ok(entry.id.length > 0, `entry phải có id hợp lệ (got '${entry.id}')`);
    assert.ok(entry.label.length > 0, `entry '${entry.id}' phải có label`);
    assert.ok(entry.path.startsWith("/"), `entry '${entry.id}' path phải bắt đầu bằng '/'`);
    assert.ok(
      typeof entry.icon === "function" || typeof entry.icon === "object",
      `entry '${entry.id}' phải có icon component`,
    );
    assert.ok(
      entry.status === "current" || entry.status === "planned",
      `entry '${entry.id}' status không hợp lệ: ${entry.status}`,
    );
    assert.ok(typeof entry.description === "string" && entry.description.length > 0);
    assert.ok(
      validCapabilities.includes(entry.capability),
      `entry '${entry.id}' capability không hợp lệ: ${entry.capability}`,
    );
    assert.ok(typeof entry.visibility.desktop === "boolean");
    assert.ok(typeof entry.visibility.mobile === "boolean");
  }
});

test("id của các entry là duy nhất", () => {
  const ids = NAV_ENTRIES.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, `id trùng lặp: ${ids.join(", ")}`);
});

test("path của các entry là duy nhất (tránh collision khi active match)", () => {
  const paths = NAV_ENTRIES.map((e) => e.path);
  assert.equal(new Set(paths).size, paths.length, `path trùng lặp: ${paths.join(", ")}`);
});

test("CURRENT_NAV_ENTRIES chỉ chứa status = 'current'", () => {
  for (const entry of CURRENT_NAV_ENTRIES) {
    assert.equal(entry.status, "current");
  }
});

test("entriesForViewport('desktop') trả về entry có visibility.desktop = true", () => {
  const desktop = entriesForViewport("desktop", true);
  assert.ok(desktop.length > 0);
  for (const entry of desktop) {
    assert.equal(entry.visibility.desktop, true);
  }
});

test("entriesForViewport('mobile') trả về entry có visibility.mobile = true", () => {
  const mobile = entriesForViewport("mobile", true);
  assert.ok(mobile.length > 0);
  for (const entry of mobile) {
    assert.equal(entry.visibility.mobile, true);
  }
});

test("findEntryByPath & findActiveNavEntry hỗ trợ query params, matchPaths và prefix dài nhất", () => {
  assert.equal(findEntryByPath("/dashboard")?.id, "dashboard");
  assert.equal(findEntryByPath("/dashboard", new URLSearchParams("tab=general"))?.id, "dashboard");
  assert.equal(findEntryByPath("/dashboard", new URLSearchParams("tab=team"))?.id, "dashboard");
  assert.equal(findEntryByPath("/dashboard?tab=cccd-review")?.id, "cccd-review");
  assert.equal(findEntryByPath("/dashboard", new URLSearchParams("tab=cccd-review"))?.id, "cccd-review");
  assert.equal(findEntryByPath("/dashboard?tab=duplicate-cccd")?.id, "dashboard");
  assert.equal(findEntryByPath("/dashboard?tab=offboarding")?.id, "dashboard");
  assert.equal(findEntryByPath("/workforce/offboarding"), undefined);
  assert.equal(findEntryByPath("/direct-entry")?.id, "direct-entry");
  assert.equal(findEntryByPath("/direct-entry/workers")?.id, "worker-operations");
  assert.equal(findEntryByPath("/direct-entry/change-requests")?.id, "change-requests");
  assert.equal(findEntryByPath("/projects")?.id, "project-operations");
  assert.equal(findEntryByPath("/projects/PROJ_1")?.id, "project-operations");
  assert.equal(findEntryByPath("/direct-entry/projects")?.id, "project-operations");
  assert.equal(findEntryByPath("/work-reports")?.id, "work-reports");
  assert.equal(findEntryByPath("/work-reports/my-reports")?.id, "work-reports");
  assert.equal(findEntryByPath("/work-reports/assignments")?.id, "work-report-assignments");
  assert.equal(findEntryByPath("/work-reports/assignments", "tab=groups")?.id, "work-report-assignments");
  assert.equal(findEntryByPath("/work-reports/assignments/detail")?.id, "work-report-assignments");
  assert.equal(findEntryByPath("/work-reports/reviews")?.id, "work-report-reviews");
  assert.equal(findEntryByPath("/work-reports/reviews/obligation-1")?.id, "work-report-reviews");
  assert.equal(findEntryByPath("/work-reports/analytics")?.id, "work-report-analytics");
  assert.equal(findEntryByPath("/work-reports/analytics", "tab=submissions")?.id, "work-report-analytics");
  assert.equal(findEntryByPath("/work-reports/templates")?.id, "work-report-templates");
  assert.equal(findEntryByPath("/work-reports/delegations")?.id, "work-report-delegations");
  assert.equal(findEntryByPath("/leave")?.id, "leave");
  assert.equal(findEntryByPath("/leave", new URLSearchParams("tab=personal"))?.id, "leave");
  assert.equal(findEntryByPath("/leave?tab=approvals")?.id, "leave-approvals");
  assert.equal(findEntryByPath("/leave", new URLSearchParams("tab=approvals"))?.id, "leave-approvals");
  assert.equal(findEntryByPath("/leave?tab=explanations")?.id, "attendance-explanations");
  assert.equal(findEntryByPath("/leave", new URLSearchParams("tab=explanations"))?.id, "attendance-explanations");
  assert.equal(findEntryByPath("/leave/admin")?.id, "leave-admin");
  assert.equal(findEntryByPath("/admin/attendance")?.id, "attendance-report");
  assert.equal(findEntryByPath("/admin/attendance/config")?.id, "attendance-config");
  assert.equal(findEntryByPath("/attendance/workers")?.id, "worker-attendance-report");
  assert.equal(findEntryByPath("/admin/worker-edit-history")?.id, "worker-edit-history");
  assert.equal(findEntryByPath("/worker-complaints")?.id, "worker-complaints");
  assert.equal(findEntryByPath("/worker-referrals")?.id, "worker-referrals");
  assert.equal(findEntryByPath("/worker-notifications")?.id, "worker-notifications");
  assert.equal(findEntryByPath("/admin/catalog/personnel")?.id, "catalog-personnel");
  assert.equal(findEntryByPath("/admin/catalog/teams")?.id, "catalog-teams");
  assert.equal(findEntryByPath("/admin/catalog/labor-types")?.id, "catalog-labor-types");
  assert.equal(findEntryByPath("/admin/catalog/provinces")?.id, "catalog-provinces");
  assert.equal(findEntryByPath("/admin/catalog/industrial-parks")?.id, "catalog-industrial-parks");
  assert.equal(findEntryByPath("/admin/catalog/project-team-scopes")?.id, "catalog-project-team-scopes");
  assert.equal(findEntryByPath("/admin/catalog/vendors")?.id, "catalog-vendors");
  assert.equal(findEntryByPath("/admin/catalog/collaborators")?.id, "catalog-collaborators");
  assert.equal(findEntryByPath("/admin/organization/persons")?.id, "admin-users");
  assert.equal(findEntryByPath("/admin/organization/persons/40000000-0000-4000-8000-000000000009")?.id, "admin-users");
  assert.equal(findEntryByPath("/admin/access/accounts")?.id, "admin-users");
  assert.equal(findEntryByPath("/admin/access/groups")?.id, "admin-permission-groups");
  assert.equal(findEntryByPath("/admin/access/effective")?.id, "admin-permission-groups");
  assert.equal(findEntryByPath("/admin/settings")?.id, "admin-settings-appearance");
  assert.equal(findEntryByPath("/admin/settings/appearance")?.id, "admin-settings-appearance");
  assert.equal(findEntryByPath("/admin/approvals")?.id, "admin-approvals");
  assert.equal(findEntryByPath("/branches")?.id, "admin-branches");
  assert.equal(findEntryByPath("/branches/11111111-1111-4111-8111-111111111111")?.id, "admin-branches");
  assert.equal(findEntryByPath("/assets")?.id, "assets");
  assert.equal(findEntryByPath("/assets/TS-HO-0001")?.id, "assets");
  assert.equal(findEntryByPath("/finance/branches")?.id, "branch-finance");
  assert.equal(findEntryByPath("/admin/departments")?.id, "admin-departments");
  assert.equal(findEntryByPath("/admin/departments/40000000-0000-4000-8000-000000000003")?.id, "admin-departments");
  assert.equal(
    findEntryByPath("/admin/departments/40000000-0000-4000-8000-000000000003?view=teams")?.id,
    "admin-departments",
  );
  assert.equal(
    findEntryByPath("/admin/departments/40000000-0000-4000-8000-000000000003?view=teams&from=catalog-teams")?.id,
    "catalog-teams",
  );
  assert.equal(
    findEntryByPath(
      "/admin/departments/40000000-0000-4000-8000-000000000003",
      new URLSearchParams("view=teams&from=catalog-teams"),
    )?.id,
    "catalog-teams",
  );
  assert.equal(
    findEntryByPath("/admin/departments", new URLSearchParams("from=catalog-teams"))?.id,
    "admin-departments",
    "base /admin/departments without child segment remains admin-departments",
  );
  assert.equal(
    findEntryByPath("/dashboard/sub?tab=cccd-review")?.id,
    "dashboard",
    "exact query paths remain strict on /dashboard",
  );
  assert.equal(findEntryByPath("/salary-advances")?.id, "salary-advances");
  assert.equal(findEntryByPath("/finance/workday-payroll")?.id, "workday-payroll");
  assert.equal(findEntryByPath("/recruitment-posts")?.id, "recruitment-posts");
  assert.equal(findEntryByPath("/")?.id, "dashboard");
  assert.equal(findEntryByPath("/crm")?.id, "dashboard");
  assert.equal(findEntryByPath("/crm/unknown"), undefined);
  assert.equal(findEntryByPath("/crm/leads")?.id, "crm-leads");
  assert.equal(findEntryByPath("/crm/leads/11111111-1111-4111-8111-111111111111")?.id, "crm-leads");
  assert.equal(findEntryByPath("/crm/inbox")?.id, "crm-inbox");
  assert.equal(findEntryByPath("/crm/inbox", "conversationId=11111111-1111-4111-8111-111111111111")?.id, "crm-inbox");
  assert.equal(findEntryByPath("/crm/re-engagement"), undefined);
  assert.equal(NAV_ENTRIES.some((entry) => entry.id === "crm-re-engagement"), false);
  assert.equal(findEntryByPath("/crm/management")?.id, "crm-management");
  assert.equal(findEntryByPath("/crm/management")?.label, "Quản lý CRM");
  assert.equal(findEntryByPath("/crm/management", "tab=analytics")?.id, "crm-management");
  assert.equal(findEntryByPath("/bulletins")?.id, "bulletins");
  assert.equal(findEntryByPath("/approvals")?.id, "approvals");
  assert.equal(findEntryByPath("/approvals?tab=MY_SUBMITTED")?.id, "approvals");
  assert.equal(findEntryByPath("/partner/recruitment")?.id, "partner-recruitment");
  assert.equal(findEntryByPath("/partner/workers")?.id, "partner-workers");
  assert.equal(findEntryByPath("/partner/finance")?.id, "partner-finance");
  assert.equal(findEntryByPath("/partner/profile")?.id, "partner-profile");
  assert.equal(findEntryByPath("/partner/change-password")?.id, "partner-profile");
  assert.equal(findEntryByPath("/worker/profile")?.id, "worker-profile");
  assert.equal(findEntryByPath("/worker/history")?.id, "worker-history");
  assert.equal(findEntryByPath("/worker/account")?.id, "worker-account");
  assert.equal(findEntryByPath("/worker/attendance")?.id, "worker-attendance");

  const visibleSubset = [
    { id: "dashboard" },
    { id: "cccd-review" },
    { id: "leave" },
  ];
  assert.equal(
    findActiveNavEntry("/dashboard", visibleSubset, new URLSearchParams("tab=cccd-review"))?.id,
    "cccd-review",
  );
  assert.equal(
    findActiveNavEntry("/leave", visibleSubset, new URLSearchParams("tab=approvals")),
    undefined,
    "hidden leave-approvals must not fall back to leave",
  );
});

test("findEntryByPath('/pipeline-check') trả về undefined và '/' trả về 'dashboard'", () => {
  assert.equal(findEntryByPath("/pipeline-check"), undefined);
  assert.equal(findEntryByPath("/")?.id, "dashboard");
});

test("registry: KHÔNG có chuỗi 'Google Sheets' hay 'n8n' trong description của entry current", () => {
  for (const entry of CURRENT_NAV_ENTRIES) {
    assert.ok(!/Google Sheets/i.test(entry.description));
    assert.ok(!/\bn8n\b/i.test(entry.description));
  }
});

// ===== P3-W06A R2 — Side-effect registration into full `pnpm test` =====
import "./registry-capability.test.mjs";
import "./resolve-nav-actor.test.mjs";
