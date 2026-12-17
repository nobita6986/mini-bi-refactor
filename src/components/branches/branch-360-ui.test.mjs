import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

function readRel(relPath) {
  return readFileSync(path.join(repoRoot, relPath), "utf8");
}

function resolveCandidatePath(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.tsx"),
  ];
  return (
    candidates.find((candidate) => {
      try {
        return existsSync(candidate) && statSync(candidate).isFile();
      } catch {
        return false;
      }
    }) ?? null
  );
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/link") {
      return nextResolve("next/link.js", context);
    }
    if (specifier === "next/navigation") {
      return nextResolve("next/navigation.js", context);
    }
    if (specifier.startsWith("@/")) {
      const target = resolveCandidatePath(path.join(repoRoot, "src", specifier.slice(2)));
      if (target) {
        return { url: pathToFileURL(target).href, shortCircuit: true };
      }
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:") &&
      !context.parentURL.includes("/node_modules/") &&
      !context.parentURL.includes("\\node_modules\\")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const target = resolveCandidatePath(path.resolve(parentDir, specifier));
      if (target) {
        return { url: pathToFileURL(target).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".module.css")) {
      return {
        format: "module",
        source: "export default new Proxy({}, { get: (_, prop) => String(prop) });",
        shortCircuit: true,
      };
    }
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      let sourceText = readFileSync(filePath, "utf8");
      if (url.endsWith("/src/components/ui/form-dialog.tsx")) {
        sourceText = sourceText.replace(
          'import { Dialog } from "radix-ui";',
          `import { createElement, Fragment } from "react";
const Dialog = {
  Root: ({ open, children }: any) => (open ? createElement(Fragment, null, children) : null),
  Trigger: ({ children }: any) => createElement(Fragment, null, children),
  Portal: ({ children }: any) => createElement(Fragment, null, children),
  Overlay: (props: any) => createElement("div", props),
  Content: ({ onCloseAutoFocus, onEscapeKeyDown, onPointerDownOutside, onInteractOutside, ...props }: any) =>
    createElement("div", { role: "dialog", ...props }),
  Title: (props: any) => createElement("h2", props),
  Description: (props: any) => createElement("p", props),
  Close: ({ children }: any) => createElement(Fragment, null, children),
};`,
        );
      }
      const transpiled = ts.transpileModule(sourceText, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          jsx: ts.JsxEmit.ReactJSX,
          target: ts.ScriptTarget.ES2022,
        },
      });
      return {
        format: "module",
        source: transpiled.outputText,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const { BranchListWorkspace } = await import("./branch-list-workspace.tsx");
const { BranchDetailWorkspace } = await import("./branch-detail-workspace.tsx");
const {
  BRANCH_DETAIL_TABS,
  EMPTY_BRANCH_LIST_FILTERS,
  buildBranchListUrl,
  buildCreateBranchPayload,
  buildPatchBranchMasterPayload,
  buildPatchLeasePayload,
  classifyBranchApiFailure,
  evaluateLeaseExpiryWarning,
  formatBranchVnd,
  resolveAllowedAttachmentCategories,
  resolveBranchDetailTab,
} = await import("./branch-ui-model.ts");
const { branchesNavPredicate } = await import("@/lib/navigation/registry-capability");

const HO_BRANCH_ID = "11111111-1111-4111-8111-111111111111";
const CN_BRANCH_ID = "22222222-2222-4222-8222-222222222222";

const SAMPLE_PROVINCES = [
  {
    province_id: "aaaa1111-1111-4111-8111-111111111111",
    code: "HN",
    name: "Hà Nội",
  },
  {
    province_id: "bbbb2222-2222-4222-8222-222222222222",
    code: "BN",
    name: "Bắc Ninh",
  },
];

const SAMPLE_EMPLOYEES = [
  {
    app_user_id: "cccc1111-1111-4111-8111-111111111111",
    display_name: "Nguyễn Trưởng Chi Nhánh",
    personnel_code: "HRP001",
    phone: "0988111222",
  },
  {
    app_user_id: "dddd2222-2222-4222-8222-222222222222",
    display_name: "Trần Thủ Kho",
    personnel_code: "HRP002",
    phone: "0988333444",
  },
];

function makeListData(viewerOverrides = {}) {
  return {
    viewer: {
      tier: "EXECUTIVE",
      can_create_branch: true,
      can_view_lease: true,
      managed_branch_ids: [],
      ...viewerOverrides,
    },
    kpis: {
      total_branches: 2,
      active_branches: 2,
      total_assigned_staff: 38,
      total_linked_projects: 7,
      total_warehouses: 3,
    },
    provinces: SAMPLE_PROVINCES,
    employee_options: SAMPLE_EMPLOYEES,
    items: [
      {
        branch_id: HO_BRANCH_ID,
        branch_code: "HO",
        display_name: "Trụ sở chính HRPartner",
        branch_kind: "HO",
        lifecycle_status: "ACTIVE",
        active: true,
        address: "Tòa nhà Keangnam, Nam Từ Liêm",
        province_id: SAMPLE_PROVINCES[0].province_id,
        province_name: "Hà Nội",
        phone: "02438889999",
        email: "ho@hrpartner.vn",
        latitude: 21.0168,
        longitude: 105.784,
        geofence_radius_meters: 200,
        opened_on: "2024-01-01",
        closed_on: null,
        current_manager: SAMPLE_EMPLOYEES[0],
        assigned_staff_count: 26,
        warehouse_count: 2,
        linked_project_count: 3,
        lease_summary: {
          monthly_rent_vnd: 85000000,
          lease_end_date: "2027-06-30",
        },
        version: 4,
        updated_at: "2026-12-15T04:00:00.000Z",
      },
      {
        branch_id: CN_BRANCH_ID,
        branch_code: "CN-BN",
        display_name: "Chi nhánh Bắc Ninh",
        branch_kind: "BRANCH",
        lifecycle_status: "ACTIVE",
        active: true,
        address: "Số 18 Lý Thái Tổ, TP Bắc Ninh",
        province_id: SAMPLE_PROVINCES[1].province_id,
        province_name: "Bắc Ninh",
        phone: "02223666888",
        email: "bacninh@hrpartner.vn",
        latitude: 21.18608,
        longitude: 106.07631,
        geofence_radius_meters: 250,
        opened_on: "2025-03-10",
        closed_on: null,
        current_manager: SAMPLE_EMPLOYEES[0],
        assigned_staff_count: 12,
        warehouse_count: 1,
        linked_project_count: 4,
        lease_summary: {
          monthly_rent_vnd: 28000000,
          lease_end_date: "2026-12-30",
        },
        version: 2,
        updated_at: "2026-12-16T02:00:00.000Z",
      },
    ],
  };
}

const PERMS_EXECUTIVE = {
  tier: "EXECUTIVE",
  can_view_full_tabs: true,
  can_edit_branch_master: true,
  can_edit_lease: true,
  can_edit_operational_notes: true,
  can_view_lease: true,
  can_manage_leaders: true,
  can_manage_staff_assignments: true,
  can_create_warehouse: true,
  can_edit_warehouse: true,
  can_link_projects: true,
  can_manage_attachments: true,
};

const PERMS_FINANCE = {
  tier: "FINANCE",
  can_view_full_tabs: true,
  can_edit_branch_master: false,
  can_edit_lease: false,
  can_edit_operational_notes: false,
  can_view_lease: true,
  can_manage_leaders: false,
  can_manage_staff_assignments: false,
  can_create_warehouse: false,
  can_edit_warehouse: false,
  can_link_projects: false,
  can_manage_attachments: true,
};

const PERMS_BRANCH_MANAGER = {
  tier: "BRANCH_MANAGER",
  can_view_full_tabs: true,
  can_edit_branch_master: false,
  can_edit_lease: false,
  can_edit_operational_notes: true,
  can_view_lease: false,
  can_manage_leaders: false,
  can_manage_staff_assignments: false,
  can_create_warehouse: false,
  can_edit_warehouse: true,
  can_link_projects: false,
  can_manage_attachments: true,
};

const PERMS_STAFF_DIRECTORY = {
  tier: "STAFF_DIRECTORY",
  can_view_full_tabs: false,
  can_edit_branch_master: false,
  can_edit_lease: false,
  can_edit_operational_notes: false,
  can_view_lease: false,
  can_manage_leaders: false,
  can_manage_staff_assignments: false,
  can_create_warehouse: false,
  can_edit_warehouse: false,
  can_link_projects: false,
  can_manage_attachments: false,
};

function makeDetail(permissions = PERMS_EXECUTIVE, profileOverrides = {}) {
  return {
    permissions,
    profile: {
      branch_id: CN_BRANCH_ID,
      branch_code: "CN-BN",
      display_name: "Chi nhánh Bắc Ninh",
      branch_kind: "BRANCH",
      lifecycle_status: "ACTIVE",
      active: true,
      address: "Số 18 Lý Thái Tổ, TP Bắc Ninh",
      province_id: SAMPLE_PROVINCES[1].province_id,
      province_name: "Bắc Ninh",
      phone: "02223666888",
      email: "bacninh@hrpartner.vn",
      latitude: 21.18608,
      longitude: 106.07631,
      geofence_radius_meters: 250,
      opened_on: "2025-03-10",
      closed_on: null,
      operational_notes: "Giờ tiếp nhận ứng viên từ 07:30 đến 18:00 hàng ngày.",
      current_manager: SAMPLE_EMPLOYEES[0],
      lease: permissions.can_view_lease
        ? {
            landlord_name: "Công ty BĐS Kinh Bắc",
            landlord_phone: "0912000999",
            area_sqm: 145,
            monthly_rent_vnd: 28000000,
            deposit_vnd: 56000000,
            start_date: "2025-01-01",
            end_date: "2026-12-30",
            payment_day: 5,
          }
        : null,
      version: 3,
      created_at: "2025-03-01T01:00:00.000Z",
      updated_at: "2026-12-16T02:00:00.000Z",
      updated_by_display_name: "Admin HRP",
      ...profileOverrides,
    },
    provinces: SAMPLE_PROVINCES,
    employee_options: SAMPLE_EMPLOYEES,
    leaders: [
      {
        assignment_id: "eeee1111-1111-4111-8111-111111111111",
        branch_id: CN_BRANCH_ID,
        app_user_id: SAMPLE_EMPLOYEES[0].app_user_id,
        display_name: SAMPLE_EMPLOYEES[0].display_name,
        personnel_code: SAMPLE_EMPLOYEES[0].personnel_code,
        phone: SAMPLE_EMPLOYEES[0].phone,
        role_kind: "MANAGER",
        valid_from: "2025-03-10",
        valid_to: null,
        effective: true,
        note: "Quyết định bổ nhiệm số 12/QĐ-HRP",
        revoked_at: null,
        revoke_reason: null,
        assigned_by_display_name: "Admin HRP",
        version: 1,
        created_at: "2025-03-10T01:00:00.000Z",
      },
    ],
    staff: {
      active_assigned_count: 12,
      checked_in_today_count: 10,
      assignments: [
        {
          assignment_id: "ffff1111-1111-4111-8111-111111111111",
          app_user_id: SAMPLE_EMPLOYEES[1].app_user_id,
          display_name: SAMPLE_EMPLOYEES[1].display_name,
          personnel_code: SAMPLE_EMPLOYEES[1].personnel_code,
          phone: SAMPLE_EMPLOYEES[1].phone,
          valid_from: "2025-03-10",
          valid_to: null,
          effective: true,
          checked_in_today: true,
          version: 1,
        },
      ],
    },
    projects: {
      linked_projects: [
        {
          project_id: "PRJ_SAMSUNG_BN",
          project_code: "PRJ_SAMSUNG_BN",
          project_name: "Samsung Electronics Bắc Ninh",
          lifecycle_status: "ACTIVE",
          active_worker_count: 145,
          open_post_count: 3,
        },
      ],
      project_options: [
        {
          project_id: "PRJ_GOERTEK_BN",
          project_code: "PRJ_GOERTEK_BN",
          project_name: "Goertek Vina Bắc Ninh",
          lifecycle_status: "ACTIVE",
          current_branch_id: null,
          current_branch_name: null,
        },
      ],
    },
    warehouses: [
      {
        warehouse_id: "99991111-1111-4111-8111-111111111111",
        branch_id: CN_BRANCH_ID,
        warehouse_code: "KHO-CN-BN",
        display_name: "Kho mặc định Chi nhánh Bắc Ninh",
        warehouse_kind: "PHYSICAL",
        is_default: true,
        custodian_app_user_id: SAMPLE_EMPLOYEES[1].app_user_id,
        custodian_display_name: SAMPLE_EMPLOYEES[1].display_name,
        address_or_location: "Tầng 1 — Phòng hành chính kho",
        notes: "Lưu trữ đồng phục bảo hộ và thiết bị văn phòng",
        active: true,
        version: 1,
        updated_at: "2026-12-16T02:00:00.000Z",
      },
    ],
    attachments: [
      {
        attachment_id: "88881111-1111-4111-8111-111111111111",
        category: "EXTERIOR_PHOTO",
        title: "Biển hiệu mặt tiền CN Bắc Ninh",
        file_name: "bien-hieu-bn.webp",
        mime_type: "image/webp",
        byte_size: 148000,
        uploaded_by_display_name: "Admin HRP",
        created_at: "2026-12-15T03:00:00.000Z",
      },
      {
        attachment_id: "88882222-2222-4222-8222-222222222222",
        category: "LEASE_CONTRACT",
        title: "HĐ thuê tòa nhà Lý Thái Tổ 2025-2026",
        file_name: "hd-thue-bn.pdf",
        mime_type: "application/pdf",
        byte_size: 420000,
        uploaded_by_display_name: "Admin HRP",
        created_at: "2026-12-15T03:10:00.000Z",
      },
    ],
    events: [
      {
        event_id: "77771111-1111-4111-8111-111111111111",
        event_kind: "BRANCH_CREATED",
        summary: "Khởi tạo Chi nhánh Bắc Ninh và kho mặc định KHO-CN-BN",
        payload: {},
        actor_display_name: "Admin HRP",
        occurred_at: "2025-03-10T01:00:00.000Z",
      },
    ],
  };
}

describe("Branch 360° Hub UI & Model (Phase 1)", () => {
  it("renders /branches list workspace with 5 KPI tiles, HO badge, and strictly gates Create button & Lease column by viewer flags", () => {
    // 1. EXECUTIVE (can_create_branch=true, can_view_lease=true)
    const execHtml = renderToStaticMarkup(
      createElement(BranchListWorkspace, {
        initialTestState: {
          listData: makeListData({
            tier: "EXECUTIVE",
            can_create_branch: true,
            can_view_lease: true,
          }),
          createDialogOpen: true,
          todayIsoForTest: "2026-12-17",
        },
      }),
    );

    assert.match(execHtml, /Trung tâm Chi nhánh &amp; HO 360°/);
    assert.match(execHtml, /data-testid="branch-kpi-total"/);
    assert.match(execHtml, /data-testid="branch-kpi-active"/);
    assert.match(execHtml, /data-testid="branch-kpi-staff"/);
    assert.match(execHtml, /data-testid="branch-kpi-projects"/);
    assert.match(execHtml, /data-testid="branch-kpi-warehouses"/);
    assert.match(execHtml, /HO · Trụ sở chính/);
    assert.match(execHtml, /data-testid="branch-list-create-btn"/);
    assert.match(execHtml, /data-testid="branch-create-dialog"/);
    assert.match(execHtml, /data-testid="create-branch-province-combobox"/);
    assert.match(execHtml, /data-testid="branch-table-lease-header"/);
    assert.match(execHtml, /85\.000\.000 ₫\/tháng/);
    assert.match(execHtml, /28\.000\.000 ₫\/tháng/);
    // 2026-12-30 vs 2026-12-17 -> 13 days left (<= 30 days warning!)
    assert.match(execHtml, /data-testid="branch-lease-warning-CN-BN"/);
    assert.match(execHtml, /Còn 13 ngày hết hạn/);

    // 2. BRANCH_MANAGER / HR_OPERATOR on list (can_create_branch=false, can_view_lease=false)
    const noLeaseHtml = renderToStaticMarkup(
      createElement(BranchListWorkspace, {
        initialTestState: {
          listData: makeListData({
            tier: "BRANCH_MANAGER",
            can_create_branch: false,
            can_view_lease: false,
          }),
          todayIsoForTest: "2026-12-17",
        },
      }),
    );

    assert.doesNotMatch(noLeaseHtml, /data-testid="branch-list-create-btn"/);
    assert.doesNotMatch(noLeaseHtml, /data-testid="branch-create-dialog"/);
    assert.doesNotMatch(noLeaseHtml, /data-testid="branch-table-lease-header"/);
    assert.doesNotMatch(noLeaseHtml, /branch-lease-cell-/);
    assert.doesNotMatch(noLeaseHtml, /85\.000\.000 ₫/);
    assert.doesNotMatch(noLeaseHtml, /28\.000\.000 ₫/);
  });

  it("renders /branches/[branchId] for EXECUTIVE & FINANCE with full 8 tabs, Lease Contract block, HO GPS sync note, and LEASE_CONTRACT upload option", () => {
    assert.equal(BRANCH_DETAIL_TABS.length, 8);

    const execHoDetail = makeDetail(PERMS_EXECUTIVE, {
      branch_id: HO_BRANCH_ID,
      branch_code: "HO",
      display_name: "Trụ sở chính HRPartner",
      branch_kind: "HO",
    });

    const overviewHtml = renderToStaticMarkup(
      createElement(BranchDetailWorkspace, {
        branchId: HO_BRANCH_ID,
        initialTab: "overview",
        initialTestState: {
          detail: execHoDetail,
          initialTab: "overview",
          todayIsoForTest: "2026-12-17",
        },
      }),
    );

    // 8 tabs present
    for (const tab of BRANCH_DETAIL_TABS) {
      assert.ok(
        overviewHtml.includes(`data-testid="branch-tab-${tab.id}"`),
        `Missing tab button ${tab.id}`,
      );
    }
    // HO 2-way GPS sync note
    assert.match(overviewHtml, /data-testid="branch-ho-gps-sync-note"/);
    assert.match(
      overviewHtml,
      /Tọa độ GPS đồng bộ 2 chiều với Cấu hình chấm công Trụ sở chính/,
    );
    // Lease contract card + edit button visible for EXECUTIVE
    assert.match(overviewHtml, /data-testid="branch-lease-contract-card"/);
    assert.match(overviewHtml, /Công ty BĐS Kinh Bắc/);
    assert.match(overviewHtml, /28\.000\.000 ₫/);
    assert.match(overviewHtml, /data-testid="branch-edit-lease-btn"/);

    // FINANCE sees Lease Contract card (read-only: no edit lease button) & sees LEASE_CONTRACT option in docs tab
    const financeOverviewHtml = renderToStaticMarkup(
      createElement(BranchDetailWorkspace, {
        branchId: CN_BRANCH_ID,
        initialTab: "overview",
        initialTestState: {
          detail: makeDetail(PERMS_FINANCE),
          initialTab: "overview",
        },
      }),
    );
    assert.match(financeOverviewHtml, /data-testid="branch-lease-contract-card"/);
    assert.match(financeOverviewHtml, /28\.000\.000 ₫/);
    assert.doesNotMatch(financeOverviewHtml, /data-testid="branch-edit-lease-btn"/);

    const financeDocsHtml = renderToStaticMarkup(
      createElement(BranchDetailWorkspace, {
        branchId: CN_BRANCH_ID,
        initialTab: "docs",
        initialTestState: {
          detail: makeDetail(PERMS_FINANCE),
          initialTab: "docs",
        },
      }),
    );
    assert.match(financeDocsHtml, /value="LEASE_CONTRACT"/);
    assert.match(financeDocsHtml, /Hợp đồng thuê mặt bằng/);
    assert.match(financeDocsHtml, /HĐ thuê tòa nhà Lý Thái Tổ 2025-2026/);
  });

  it("renders /branches/[branchId] for BRANCH_MANAGER with all 8 tabs, Warehouses & Operational Notes, while strictly excluding Lease Contract & LEASE_CONTRACT option", () => {
    const bmDetail = makeDetail(PERMS_BRANCH_MANAGER);

    const bmOverviewHtml = renderToStaticMarkup(
      createElement(BranchDetailWorkspace, {
        branchId: CN_BRANCH_ID,
        initialTab: "overview",
        initialTestState: {
          detail: bmDetail,
          initialTab: "overview",
          editLeaseOpen: true, // Even if forced true in test state, must NEVER render lease dialog!
        },
      }),
    );

    // Sees all 8 tabs & operational notes (+ edit notes button)
    for (const tab of BRANCH_DETAIL_TABS) {
      assert.ok(bmOverviewHtml.includes(`data-testid="branch-tab-${tab.id}"`));
    }
    assert.match(bmOverviewHtml, /data-testid="branch-operational-notes-card"/);
    assert.match(bmOverviewHtml, /Giờ tiếp nhận ứng viên từ 07:30 đến 18:00 hàng ngày\./);
    assert.match(bmOverviewHtml, /data-testid="branch-edit-notes-btn"/);

    // STRICT ZERO LEASE LEAKAGE for BRANCH_MANAGER
    assert.doesNotMatch(bmOverviewHtml, /data-testid="branch-lease-contract-card"/);
    assert.doesNotMatch(bmOverviewHtml, /data-testid="branch-edit-lease-dialog"/);
    assert.doesNotMatch(bmOverviewHtml, /Hợp đồng thuê mặt bằng/);
    assert.doesNotMatch(bmOverviewHtml, /Công ty BĐS Kinh Bắc/);
    assert.doesNotMatch(bmOverviewHtml, /28\.000\.000 ₫/);

    // Warehouses tab visible with default warehouse KHO-CN-BN and Phase 3 assets roadmap callout
    const bmWarehousesHtml = renderToStaticMarkup(
      createElement(BranchDetailWorkspace, {
        branchId: CN_BRANCH_ID,
        initialTab: "warehouses",
        initialTestState: {
          detail: bmDetail,
          initialTab: "warehouses",
        },
      }),
    );
    assert.match(bmWarehousesHtml, /KHO-CN-BN/);
    assert.match(bmWarehousesHtml, /Kho mặc định/);
    assert.match(bmWarehousesHtml, /Sửa kho/);
    assert.doesNotMatch(bmWarehousesHtml, /data-testid="branch-create-warehouse-btn"/);
    assert.match(bmWarehousesHtml, /data-testid="branch-phase3-assets-callout"/);
    assert.match(bmWarehousesHtml, /data-testid="branch-assets-tab-panel"/);

    // Docs tab: can upload general photos/docs, but NEVER renders option LEASE_CONTRACT or lease attachment rows
    const bmDocsHtml = renderToStaticMarkup(
      createElement(BranchDetailWorkspace, {
        branchId: CN_BRANCH_ID,
        initialTab: "docs",
        initialTestState: {
          detail: bmDetail,
          initialTab: "docs",
        },
      }),
    );
    assert.match(bmDocsHtml, /data-testid="branch-attachment-category-select"/);
    assert.match(bmDocsHtml, /value="EXTERIOR_PHOTO"/);
    assert.doesNotMatch(bmDocsHtml, /value="LEASE_CONTRACT"/);
    assert.doesNotMatch(bmDocsHtml, /Hợp đồng thuê mặt bằng/);
    assert.doesNotMatch(bmDocsHtml, /HĐ thuê tòa nhà Lý Thái Tổ 2025-2026/);
  });

  it("renders /branches/[branchId] for STAFF_DIRECTORY in compact directory mode only, hiding internal 8-tab bar and management data", () => {
    const staffDetail = makeDetail(PERMS_STAFF_DIRECTORY);

    const staffHtml = renderToStaticMarkup(
      createElement(BranchDetailWorkspace, {
        branchId: CN_BRANCH_ID,
        initialTab: "warehouses", // Even if URL has ?tab=warehouses, must stay in compact directory view!
        initialTestState: {
          detail: staffDetail,
          initialTab: "warehouses",
        },
      }),
    );

    assert.match(staffHtml, /data-testid="branch-compact-directory-view"/);
    assert.match(staffHtml, /Chi nhánh Bắc Ninh/);
    assert.match(staffHtml, /Số 18 Lý Thái Tổ, TP Bắc Ninh/);
    assert.match(staffHtml, /Nguyễn Trưởng Chi Nhánh/);
    assert.match(staffHtml, /0988111222/);

    // Strictly hides 8-tab bar, operational notes, lease, warehouses, and edit controls
    assert.doesNotMatch(staffHtml, /data-testid="branch-detail-tab-bar"/);
    assert.doesNotMatch(staffHtml, /role="tablist"/);
    assert.doesNotMatch(staffHtml, /data-testid="branch-operational-notes-card"/);
    assert.doesNotMatch(staffHtml, /Giờ tiếp nhận ứng viên từ 07:30/);
    assert.doesNotMatch(staffHtml, /data-testid="branch-lease-contract-card"/);
    assert.doesNotMatch(staffHtml, /KHO-CN-BN/);
    assert.doesNotMatch(staffHtml, /data-testid="branch-header-edit-master-btn"/);
  });

  it("renders remaining tabs (organization, staff, projects, finance, approvals) and verifies pure model helpers, nav predicate & attendance config bridge banner", () => {
    const fullDetail = makeDetail(PERMS_EXECUTIVE);

    for (const [tab, expectedPattern] of [
      ["organization", /Quyết định bổ nhiệm số 12\/QĐ-HRP/],
      ["staff", /\/admin\/attendance/],
      ["projects", /\/projects\/PRJ_SAMSUNG_BN/],
      ["finance", /Tài chính &amp; P&amp;L theo Kỳ/],
      ["approvals", /Tạo đề xuất cho chi nhánh này/],
    ]) {
      const html = renderToStaticMarkup(
        createElement(BranchDetailWorkspace, {
          branchId: CN_BRANCH_ID,
          initialTab: tab,
          initialTestState: { detail: fullDetail, initialTab: tab },
        }),
      );
      assert.match(html, expectedPattern, `Expected pattern on tab ${tab}`);
    }

    // Pure helpers
    assert.equal(
      buildBranchListUrl({ ...EMPTY_BRANCH_LIST_FILTERS, q: "bac ninh", branchKind: "BRANCH" }),
      "/api/branches?q=bac+ninh&lifecycle_group=ALL&branch_kind=BRANCH",
    );
    assert.equal(resolveBranchDetailTab("warehouses", true).tab, "warehouses");
    assert.equal(resolveBranchDetailTab("unknown", true).tab, "overview");
    assert.equal(resolveBranchDetailTab("warehouses", false).visibleTabs.length, 0);
    assert.equal(resolveAllowedAttachmentCategories(true).includes("LEASE_CONTRACT"), true);
    assert.equal(resolveAllowedAttachmentCategories(false).includes("LEASE_CONTRACT"), false);
    assert.equal(formatBranchVnd(28500000), "28.500.000 ₫");
    assert.equal(evaluateLeaseExpiryWarning("2026-12-30", "2026-12-17").isWarning, true);
    assert.equal(evaluateLeaseExpiryWarning("2027-03-01", "2026-12-17").isWarning, false);

    assert.equal(
      buildCreateBranchPayload({
        branchCode: "cn-bn",
        displayName: "Chi nhánh Bắc Ninh",
        branchKind: "BRANCH",
        lifecycleStatus: "ACTIVE",
        provinceId: "",
        address: "",
        phone: "",
        email: "",
        latitude: "21.18",
        longitude: "106.07",
        geofenceRadiusMeters: "200",
        openedOn: "",
        operationalNotes: "",
      }).ok,
      true,
    );
    assert.equal(
      buildPatchLeasePayload(
        {
          landlordName: "Chủ nhà A",
          landlordPhone: "0909000111",
          areaSqm: "100",
          monthlyRentVnd: "25000000",
          depositVnd: "50000000",
          startDate: "2026-06-01",
          endDate: "2026-01-01",
          paymentDay: "5",
        },
        2,
      ).ok,
      false,
    );
    assert.equal(
      classifyBranchApiFailure(409, {
        ok: false,
        error: { code: "BRANCH_VERSION_CONFLICT", message: "OCC conflict" },
      }).isVersionConflict,
      true,
    );
    assert.equal(
      classifyBranchApiFailure(409, {
        ok: false,
        error: { code: "VERSION_CONFLICT", message: "OCC conflict" },
      }).isVersionConflict,
      true,
    );
    assert.equal(
      classifyBranchApiFailure(409, {
        ok: false,
        error: { code: "BRANCH_WAREHOUSE_CODE_CONFLICT", message: "Duplicate warehouse code" },
      }).isVersionConflict,
      false,
    );
    assert.equal(
      classifyBranchApiFailure(409, {
        ok: false,
        error: { code: "BRANCH_MANAGER_INTERVAL_OVERLAP", message: "Manager interval overlap" },
      }).isVersionConflict,
      false,
    );

    // 50..2000m geofence radius & HO GPS clearing guard
    assert.equal(
      buildCreateBranchPayload({
        branchCode: "CN-BN",
        displayName: "Chi nhánh Bắc Ninh",
        branchKind: "BRANCH",
        lifecycleStatus: "ACTIVE",
        provinceId: "",
        address: "",
        phone: "",
        email: "",
        latitude: "",
        longitude: "",
        geofenceRadiusMeters: "49",
        openedOn: "",
        operationalNotes: "",
      }).ok,
      false,
    );
    assert.equal(
      buildCreateBranchPayload({
        branchCode: "CN-BN",
        displayName: "Chi nhánh Bắc Ninh",
        branchKind: "BRANCH",
        lifecycleStatus: "ACTIVE",
        provinceId: "",
        address: "",
        phone: "",
        email: "",
        latitude: "",
        longitude: "",
        geofenceRadiusMeters: "2001",
        openedOn: "",
        operationalNotes: "",
      }).ok,
      false,
    );
    const hoClearGpsAttempt = buildPatchBranchMasterPayload(
      {
        branchCode: "HO",
        displayName: "Trụ sở chính HRPartner",
        lifecycleStatus: "ACTIVE",
        provinceId: "",
        address: "",
        phone: "",
        email: "",
        latitude: "",
        longitude: "",
        geofenceRadiusMeters: "200",
        openedOn: "",
        closedOn: "",
        operationalNotes: "",
      },
      2,
      { branchKind: "HO", hadExistingCoordinates: true },
    );
    assert.equal(hoClearGpsAttempt.ok, false);
    assert.match(
      hoClearGpsAttempt.message,
      /Trụ sở chính \(HO\) đã cấu hình GPS chấm công, chỉ được cập nhật sang tọa độ mới, không được xóa trắng/,
    );

    const hoEditModalHtml = renderToStaticMarkup(
      createElement(BranchDetailWorkspace, {
        branchId: HO_BRANCH_ID,
        initialTab: "overview",
        initialTestState: {
          detail: makeDetail(PERMS_EXECUTIVE, {
            branch_id: HO_BRANCH_ID,
            branch_code: "HO",
            display_name: "Trụ sở chính HRPartner",
            branch_kind: "HO",
          }),
          initialTab: "overview",
          editMasterOpen: true,
        },
      }),
    );
    assert.match(hoEditModalHtml, /id="edit-branch-status"[^>]*disabled/);
    assert.match(hoEditModalHtml, /id="edit-branch-phone"[^>]*maxLength="32"/);
    assert.match(hoEditModalHtml, /id="edit-branch-radius"[^>]*min="50"[^>]*max="2000"/);

    // Navigation predicate & Attendance Config bridge banner check
    assert.equal(
      branchesNavPredicate({ capabilities: [], scopes: [], hasBranchHubAccess: true }),
      true,
    );
    assert.equal(
      branchesNavPredicate({ capabilities: [], scopes: [], hasBranchHubAccess: false }),
      false,
    );
    assert.equal(
      branchesNavPredicate({
        capabilities: [],
        scopes: [],
        hasBranchHubAccess: true,
        partner_account: { partner_kind: "VENDOR", must_change_password: false },
      }),
      false,
    );

    const attendanceManagerSrc = readRel("src/components/admin/attendance-report-manager.tsx");
    assert.match(attendanceManagerSrc, /surface === "config"/);
    assert.match(attendanceManagerSrc, /href="\/branches"/);
    assert.match(attendanceManagerSrc, /Mở Trung tâm Chi nhánh/);
  });
});
