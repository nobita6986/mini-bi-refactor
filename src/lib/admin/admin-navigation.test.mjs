import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import path from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import {
  adminAreaNavPredicate,
  adminSecurityNavPredicate,
  catalogOperatorNavPredicate,
  decideNavEntryVisibility,
} from "../navigation/registry-capability.ts";
import { CURRENT_NAV_ENTRIES, findEntryByPath } from "../navigation/registry.ts";
import {
  ADMIN_SECTIONS,
  isAdminSectionActive,
  resolveAdminBreadcrumbs,
  visibleAdminSections,
} from "./admin-navigation.ts";

function makeNavActor(capabilities, scopes) {
  const effective_grants = [];
  for (const s of scopes) {
    const scope_kind = s.kind === "all" ? "ALL" : s.kind === "team" ? "CONTEXT_TEAM" : "OWN";
    const scope_id = s.kind === "team" ? (s.reference ?? "team-1") : null;
    for (const cap of capabilities) {
      effective_grants.push({
        capability: cap,
        scope_kind,
        scope_id,
        source_type: "LEGACY_BRIDGE",
        source_id: "00000000-0000-4000-8000-000000000001",
      });
    }
  }
  return { capabilities, scopes, effective_grants };
}

const fullAdmin = makeNavActor(
  ["entry_admin", "recruiter_master_manage", "team_master_manage"],
  [{ kind: "all" }],
);
const accountingCatalog = makeNavActor(["catalog_master_manage"], [{ kind: "all" }]);

test("Admin authority predicate: Full Admin and Accounting catalog operator allow", () => {
  assert.equal(adminSecurityNavPredicate(fullAdmin), true);
  assert.equal(catalogOperatorNavPredicate(accountingCatalog), true);
  assert.equal(adminAreaNavPredicate(fullAdmin), true);
  assert.equal(adminAreaNavPredicate(accountingCatalog), true);
});

test("Admin authority predicate fails closed without effective all or canonical capability", () => {
  assert.equal(adminAreaNavPredicate(makeNavActor(["catalog_master_manage"], [{ kind: "team" }])), false);
  assert.equal(adminAreaNavPredicate(makeNavActor(["entry_admin"], [{ kind: "all" }])), false);
  assert.equal(adminAreaNavPredicate(makeNavActor(["team_manager_assign"], [{ kind: "all" }])), false);
  assert.equal(adminAreaNavPredicate(makeNavActor([], [{ kind: "all" }])), false);
  // Cross-grant without paired @ ALL must fail closed (WP5B-2 Group A)
  assert.equal(
    adminAreaNavPredicate({
      capabilities: ["catalog_master_manage", "entry_own"],
      scopes: [{ kind: "own" }, { kind: "team" }],
      effective_grants: [
        {
          capability: "catalog_master_manage",
          scope_kind: "OWN",
          scope_id: null,
          source_type: "LEGACY_BRIDGE",
          source_id: "00000000-0000-4000-8000-000000000001",
        },
      ],
    }),
    false,
  );
});

test("Admin Level-2 catalog and security entries are independently authorized and are not Direct Entry routes", () => {
  const catalogPersonnel = CURRENT_NAV_ENTRIES.find((entry) => entry.id === "catalog-personnel");
  const adminUsers = CURRENT_NAV_ENTRIES.find((entry) => entry.id === "admin-users");
  assert.ok(catalogPersonnel && adminUsers);
  assert.equal(catalogPersonnel.path, "/admin/catalog/personnel");
  assert.equal(adminUsers.path, "/admin/organization/persons");
  assert.equal(decideNavEntryVisibility({
    capabilityKey: catalogPersonnel.capability,
    actor: accountingCatalog,
    viewport: "desktop",
    entryVisibleInViewport: true,
  }), true);
  assert.equal(decideNavEntryVisibility({
    capabilityKey: adminUsers.capability,
    actor: accountingCatalog,
    viewport: "desktop",
    entryVisibleInViewport: true,
  }), false);
  assert.equal(decideNavEntryVisibility({
    capabilityKey: adminUsers.capability,
    actor: fullAdmin,
    viewport: "desktop",
    entryVisibleInViewport: true,
  }), true);
  assert.equal(decideNavEntryVisibility({
    capabilityKey: catalogPersonnel.capability,
    actor: null,
    viewport: "desktop",
    entryVisibleInViewport: true,
  }), false);
});

test("Admin internal navigation exposes mapping, departments, organization persons, and worker edit history only to authorized Admin actors", () => {
  assert.deepEqual(ADMIN_SECTIONS.map(({ id, href }) => ({ id, href })), [
    { id: "organization-persons", href: "/admin/organization/persons" },
    { id: "permission-groups", href: "/admin/access/groups" },
    { id: "departments", href: "/admin/departments" },
    { id: "personnel", href: "/admin/catalog/personnel" },
    { id: "teams", href: "/admin/catalog/teams" },
    { id: "labor-types", href: "/admin/catalog/labor-types" },
    { id: "provinces", href: "/admin/catalog/provinces" },
    { id: "industrial-parks", href: "/admin/catalog/industrial-parks" },
    { id: "project-team-scopes", href: "/admin/catalog/project-team-scopes" },
    { id: "vendors", href: "/admin/catalog/vendors" },
    { id: "collaborators", href: "/admin/catalog/collaborators" },
    { id: "attendance", href: "/admin/attendance" },
    { id: "worker-edit-history", href: "/admin/worker-edit-history" },
    { id: "settings-appearance", href: "/admin/settings/appearance" },
  ]);
  assert.deepEqual(ADMIN_SECTIONS.map(({ id, label }) => ({ id, label })), [
    { id: "organization-persons", label: "Người dùng" },
    { id: "permission-groups", label: "Nhóm quyền" },
    { id: "departments", label: "Phòng ban" },
    { id: "personnel", label: "Hồ sơ tính công tuyển dụng" },
    { id: "teams", label: "Tổ đội tuyển dụng" },
    { id: "labor-types", label: "Loại hình lao động" },
    { id: "provinces", label: "Tỉnh/Thành" },
    { id: "industrial-parks", label: "Khu công nghiệp" },
    { id: "project-team-scopes", label: "Phân công Dự án ↔ Tổ đội" },
    { id: "vendors", label: "Vendor (NCC)" },
    { id: "collaborators", label: "Cộng tác viên" },
    { id: "attendance", label: "Báo cáo chấm công" },
    { id: "worker-edit-history", label: "Lịch sử chỉnh sửa NLĐ" },
    { id: "settings-appearance", label: "Cài đặt" },
  ]);
  const serializableSections = ADMIN_SECTIONS.map(({ id, label, href }) => ({ id, label, href }));
  const catalogOnly = serializableSections.filter(({ id }) => !["organization-persons", "permission-groups", "provinces", "industrial-parks", "departments", "project-team-scopes", "attendance", "worker-edit-history", "settings-appearance"].includes(id));
  const bodSections = serializableSections.filter(({ id }) => ["provinces", "industrial-parks", "attendance"].includes(id));
  const departmentAdmin = serializableSections.filter(({ id }) => id !== "teams");
  const fullAdminWithoutHistory = departmentAdmin.filter(({ id }) => id !== "worker-edit-history");
  const allowlistedAdmin = makeNavActor(
    [...fullAdmin.capabilities, "worker_edit_history_view"],
    [{ kind: "all" }],
  );
  // Accounting (catalog operator) sees catalog sections, never provinces, industrial-parks, departments, accounts, project mappings, attendance, or worker edit history.
  assert.deepEqual(visibleAdminSections(accountingCatalog), catalogOnly);
  // Canonical BoD (entry_privileged_edit @ all or report_analytics_view + report_view @ all) sees Provinces, Industrial Parks, and Attendance Report.
  assert.deepEqual(visibleAdminSections(makeNavActor(["entry_privileged_edit"], [{ kind: "all" }])), bodSections);
  assert.deepEqual(visibleAdminSections(makeNavActor(["report_analytics_view", "report_view"], [{ kind: "all" }])), bodSections);
  // Canonical Team Leader (team_manager_assign + report_view + report_analytics_view @ team) sees ONLY Attendance Report, never Provinces or Industrial Parks.
  assert.deepEqual(
    visibleAdminSections({
      capabilities: ["team_manager_assign", "report_view", "report_analytics_view"],
      scopes: [{ kind: "team" }],
    }),
    [{ id: "attendance", label: "Báo cáo chấm công", href: "/admin/attendance" }],
  );
  // Incomplete Team Leader bundles or wrong scopes see nothing.
  assert.deepEqual(
    visibleAdminSections({
      capabilities: ["team_manager_assign", "report_view"],
      scopes: [{ kind: "team" }],
    }),
    [],
  );
  assert.deepEqual(
    visibleAdminSections({
      capabilities: ["report_view", "report_analytics_view"],
      scopes: [{ kind: "team" }],
    }),
    [],
  );
  assert.deepEqual(
    visibleAdminSections({
      capabilities: ["team_manager_assign"],
      scopes: [{ kind: "team" }],
    }),
    [],
  );
  assert.deepEqual(
    visibleAdminSections({
      capabilities: ["team_manager_assign", "report_view", "report_analytics_view"],
      scopes: [{ kind: "own" }],
    }),
    [],
  );
  // Aggregate-only or submission-only report viewers do not receive Attendance Report access.
  assert.deepEqual(visibleAdminSections({ capabilities: ["report_analytics_view"], scopes: [{ kind: "all" }] }), []);
  assert.deepEqual(visibleAdminSections({ capabilities: ["report_view"], scopes: [{ kind: "all" }] }), []);
  // Department admins manage teams inside the recruitment department.
  assert.deepEqual(visibleAdminSections(fullAdmin), fullAdminWithoutHistory);
  assert.deepEqual(visibleAdminSections(allowlistedAdmin), departmentAdmin);
  assert.equal(visibleAdminSections(allowlistedAdmin).some((section) => Object.values(section).some((value) => typeof value === "function")), false);
  // Project Admin (entry_admin@all without the triple) and unresolved actors see nothing.
  assert.deepEqual(visibleAdminSections({ capabilities: ["entry_admin"], scopes: [{ kind: "all" }] }), []);
  assert.deepEqual(visibleAdminSections(null), []);
});

test("catalog and access paths highlight exactly one internal tab", () => {
  for (const [pathname, activeId] of [
    ["/admin/catalog/personnel", "personnel"],
    ["/admin/catalog/personnel/record", "personnel"],
    ["/admin/organization/persons", "organization-persons"],
    ["/admin/organization/persons/40000000-0000-4000-8000-000000000009", "organization-persons"],
    ["/admin/organization/persons/account/40000000-0000-4000-8000-000000000010", "organization-persons"],
    ["/admin/access/groups", "permission-groups"],
    ["/admin/catalog/teams", "teams"],
    ["/admin/catalog/teams/record", "teams"],
    ["/admin/catalog/vendors", "vendors"],
    ["/admin/catalog/vendors/record", "vendors"],
    ["/admin/catalog/labor-types", "labor-types"],
    ["/admin/catalog/labor-types/record", "labor-types"],
    ["/admin/catalog/provinces", "provinces"],
    ["/admin/catalog/industrial-parks", "industrial-parks"],
    ["/admin/departments", "departments"],
    ["/admin/departments/40000000-0000-4000-8000-000000000003", "departments"],
    ["/admin/catalog/project-team-scopes", "project-team-scopes"],
    ["/admin/settings/appearance", "settings-appearance"],
  ]) {
    assert.deepEqual(
      ADMIN_SECTIONS.filter((section) => isAdminSectionActive(pathname, section.href)).map(({ id }) => id),
      [activeId],
      pathname,
    );
  }
});

test("findEntryByPath resolves the exact Level-2 registry entry across catalog and access routes", () => {
  assert.equal(findEntryByPath("/admin/catalog/personnel")?.id, "catalog-personnel");
  assert.equal(findEntryByPath("/admin/organization/persons")?.id, "admin-users");
  assert.equal(findEntryByPath("/admin/organization/persons/40000000-0000-4000-8000-000000000009")?.id, "admin-users");
  assert.equal(findEntryByPath("/admin/catalog/teams")?.id, "catalog-teams");
  assert.equal(findEntryByPath("/admin/catalog/teams/nested")?.id, "catalog-teams");
  assert.equal(findEntryByPath("/admin/catalog/vendors")?.id, "catalog-vendors");
  assert.equal(findEntryByPath("/admin/catalog/labor-types")?.id, "catalog-labor-types");
  assert.equal(findEntryByPath("/admin/catalog/provinces")?.id, "catalog-provinces");
  assert.equal(findEntryByPath("/admin/catalog/industrial-parks")?.id, "catalog-industrial-parks");
  assert.equal(findEntryByPath("/admin/departments")?.id, "admin-departments");
  assert.equal(findEntryByPath("/admin/departments/40000000-0000-4000-8000-000000000003")?.id, "admin-departments");
  assert.equal(findEntryByPath("/admin/access/accounts")?.id, "admin-users");
  assert.equal(findEntryByPath("/admin/access/effective")?.id, "admin-permission-groups");
  assert.equal(findEntryByPath("/admin/catalog/project-team-scopes")?.id, "catalog-project-team-scopes");
  assert.equal(findEntryByPath("/admin/settings")?.id, "admin-settings-appearance");
  assert.equal(findEntryByPath("/admin/settings/appearance")?.id, "admin-settings-appearance");
});

test("permission-groups section fails closed on unpaired/cross-paired grants when effective_grants is present", () => {
  const crossPairedActor = {
    capabilities: ["entry_admin", "recruiter_master_manage", "team_master_manage"],
    scopes: [{ kind: "all" }],
    effective_grants: [
      { capability: "entry_admin", scope_kind: "CONTEXT_TEAM", scope_id: "t-1", source_type: "DIRECT_GRANT", source_id: null },
      { capability: "recruiter_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
      { capability: "team_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
    ],
  };
  assert.equal(
    visibleAdminSections(crossPairedActor).some((s) => s.id === "permission-groups"),
    false,
  );
  const hrOperator = {
    capabilities: ["recruiter_master_manage", "team_master_manage", "catalog_master_manage", "audit_view", "document_view"],
    scopes: [{ kind: "all" }],
    effective_grants: [
      { capability: "recruiter_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
      { capability: "team_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
      { capability: "catalog_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
    ],
  };
  assert.equal(
    visibleAdminSections(hrOperator).some((s) => s.id === "permission-groups"),
    false,
  );
  const validPairedAdmin = {
    capabilities: ["entry_admin", "recruiter_master_manage", "team_master_manage"],
    scopes: [{ kind: "all" }],
    effective_grants: [
      { capability: "entry_admin", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
      { capability: "recruiter_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
      { capability: "team_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
    ],
  };
  assert.equal(
    visibleAdminSections(validPairedAdmin).some((s) => s.id === "permission-groups"),
    true,
  );
  assert.equal(
    visibleAdminSections(validPairedAdmin).some((s) => s.id === "settings-appearance"),
    true,
  );
  assert.equal(
    visibleAdminSections(crossPairedActor).some((s) => s.id === "settings-appearance"),
    false,
  );
  assert.equal(
    visibleAdminSections(hrOperator).some((s) => s.id === "settings-appearance"),
    false,
  );
  // Technical effective-access menu entry is completely removed in PR #28
  assert.equal(
    visibleAdminSections(validPairedAdmin).some((s) => s.id === "effective-access"),
    false,
  );
});

test("resolveAdminBreadcrumbs maps every /admin route to contextual Level-1 -> Level-2 (-> Level-3) trail", () => {
  assert.deepEqual(resolveAdminBreadcrumbs("/admin/organization/persons"), [
    { label: "Quản trị" },
    { label: "Người dùng" },
  ]);
  assert.deepEqual(
    resolveAdminBreadcrumbs("/admin/organization/persons/40000000-0000-4000-8000-000000000009"),
    [
      { label: "Quản trị" },
      { label: "Người dùng", href: "/admin/organization/persons" },
      { label: "Chi tiết nhân sự" },
    ],
  );
  assert.deepEqual(
    resolveAdminBreadcrumbs("/admin/organization/persons/account/40000000-0000-4000-8000-000000000010"),
    [
      { label: "Quản trị" },
      { label: "Người dùng", href: "/admin/organization/persons" },
      { label: "Tài khoản" },
    ],
  );
  assert.deepEqual(resolveAdminBreadcrumbs("/admin/access/groups"), [
    { label: "Quản trị" },
    { label: "Nhóm quyền" },
  ]);
  assert.deepEqual(resolveAdminBreadcrumbs("/admin/access/effective"), [
    { label: "Quản trị" },
    { label: "Nhóm quyền", href: "/admin/access/groups" },
    { label: "Ma trận quyền hiệu lực" },
  ]);
  assert.deepEqual(resolveAdminBreadcrumbs("/admin/access/accounts"), [
    { label: "Quản trị" },
    { label: "Người dùng", href: "/admin/organization/persons" },
    { label: "Tài khoản hệ thống" },
  ]);
  assert.deepEqual(resolveAdminBreadcrumbs("/admin/departments"), [
    { label: "Quản trị" },
    { label: "Phòng ban" },
  ]);
  assert.deepEqual(
    resolveAdminBreadcrumbs("/admin/departments/40000000-0000-4000-8000-000000000003"),
    [
      { label: "Quản trị" },
      { label: "Phòng ban", href: "/admin/departments" },
      { label: "Chi tiết phòng ban" },
    ],
  );
  assert.deepEqual(
    resolveAdminBreadcrumbs("/admin/departments/40000000-0000-4000-8000-000000000003", "view=teams"),
    [
      { label: "Quản trị" },
      { label: "Phòng ban", href: "/admin/departments" },
      { label: "Tổ đội" },
    ],
  );
  assert.deepEqual(
    resolveAdminBreadcrumbs(
      "/admin/departments/40000000-0000-4000-8000-000000000003",
      "view=teams&from=catalog-teams",
    ),
    [
      { label: "Tuyển dụng" },
      { label: "Danh mục tuyển dụng" },
      { label: "Tổ đội" },
    ],
  );
  for (const [slug, label] of [
    ["personnel", "Hồ sơ tính công tuyển dụng"],
    ["teams", "Tổ đội"],
    ["labor-types", "Loại hình lao động"],
    ["provinces", "Tỉnh/Thành"],
    ["industrial-parks", "Khu công nghiệp"],
    ["project-team-scopes", "Phân công Dự án ↔ Tổ đội"],
    ["vendors", "Vendor"],
    ["collaborators", "CTV"],
  ]) {
    assert.deepEqual(resolveAdminBreadcrumbs(`/admin/catalog/${slug}`), [
      { label: "Tuyển dụng" },
      { label: "Danh mục tuyển dụng" },
      { label },
    ]);
  }
  assert.deepEqual(resolveAdminBreadcrumbs("/admin/worker-edit-history"), [
    { label: "Tuyển dụng" },
    { label: "Lịch sử chỉnh sửa NLĐ" },
  ]);
  assert.deepEqual(resolveAdminBreadcrumbs("/admin/attendance"), [
    { label: "Công & Phép" },
    { label: "Báo cáo chấm công HRP" },
  ]);
  assert.deepEqual(resolveAdminBreadcrumbs("/admin/attendance/config"), [
    { label: "Công & Phép" },
    { label: "Cấu hình chấm công" },
  ]);
  assert.deepEqual(resolveAdminBreadcrumbs("/admin/settings"), [
    { label: "Quản trị" },
    { label: "Cài đặt", href: "/admin/settings/appearance" },
    { label: "Giao diện & thương hiệu" },
  ]);
  assert.deepEqual(resolveAdminBreadcrumbs("/admin/settings/appearance"), [
    { label: "Quản trị" },
    { label: "Cài đặt", href: "/admin/settings/appearance" },
    { label: "Giao diện & thương hiệu" },
  ]);
});

test("AdminBreadcrumb renders semantic <nav aria-label='Đường dẫn ngữ cảnh'><ol> with aria-hidden '/' and aria-current='page'", () => {
  const fullPath = path.resolve("src/components/admin/admin-breadcrumb.tsx");
  const source = readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  });
  let mockedPathname = "/admin/departments/dept-1";
  let mockedQuery = "view=teams";
  const mod = { exports: {} };
  const localRequire = Module.createRequire(fullPath);
  const overrides = {
    "next/navigation": {
      usePathname: () => mockedPathname,
      useSearchParams: () => new URLSearchParams(mockedQuery),
    },
    "next/link": {
      __esModule: true,
      default: ({ href, children, ...props }) => React.createElement("a", { href, ...props }, children),
    },
    "@/lib/admin/admin-navigation": { resolveAdminBreadcrumbs },
    "@/lib/appearance/branding-context": {
      useOrgBranding: () => ({
        brandName: "HRPartner",
        shortName: "HRP",
        companyLegalName: "HRPartner",
        supportHotline: "0366 060 116",
      }),
    },
  };
  const customRequire = (specifier) =>
    Object.prototype.hasOwnProperty.call(overrides, specifier)
      ? overrides[specifier]
      : localRequire(specifier);
  new Function("exports", "require", "module", "__filename", "__dirname", outputText)(
    mod.exports,
    customRequire,
    mod,
    fullPath,
    path.dirname(fullPath),
  );

  const html = renderToStaticMarkup(React.createElement(mod.exports.AdminBreadcrumb));
  assert.match(html, /<nav aria-label="Đường dẫn ngữ cảnh" data-admin-subnav="true"/);
  assert.match(html, /<ol[^>]*>/);
  assert.match(html, /<span>Quản trị<\/span>/);
  assert.match(html, /<span aria-hidden="true"[^>]*>\/<\/span>/);
  assert.match(html, /<a href="\/admin\/departments"[^>]*>Phòng ban<\/a>/);
  assert.match(html, /<span aria-current="page"[^>]*>Tổ đội<\/span>/);
});
