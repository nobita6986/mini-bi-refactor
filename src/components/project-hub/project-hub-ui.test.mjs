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

const { ProjectHubListWorkspace } = await import("./project-hub-list-workspace.tsx");
const { ProjectHubDetailWorkspace } = await import("./project-hub-detail-workspace.tsx");
const { ProjectMediaGalleryViewer } = await import("./project-media-gallery-viewer.tsx");
const { ProjectMediaLightbox } = await import("./project-media-lightbox.tsx");
const {
  EMPTY_PROJECT_HUB_FILTERS,
  PROJECT_HUB_DETAIL_TABS,
  buildCreateProjectPayload,
  buildProjectHubListUrl,
  buildUpdateLocationPayload,
  buildUpdatePayrollSchedulePayload,
  buildUpdateProfilePayload,
  classifyProjectHubApiFailure,
  filterIndustrialParksByProvince,
  formatPayrollCheckWindowLabel,
  formatPayrollScheduleDayLabel,
  formatVndAmountText,
  payrollCycleStatusBadgeMeta,
  profileToPayrollScheduleDraft,
  resolveProjectHubDetailTab,
  resolveTeamPairExpectedVersion,
} = await import("./project-hub-ui-model.ts");

const PERMS_FULL = {
  can_create_project: true,
  can_edit_master: true,
  can_edit_gps: true,
  can_manage_pms: true,
  can_manage_team_scopes: true,
  can_manage_accountants: true,
  can_view_workforce_stats: true,
  can_view_finance_summary: true,
  can_create_recruitment_brief: true,
  can_manage_media: true,
  can_edit_payroll_schedule: true,
};

const PERMS_RESTRICTED = {
  can_create_project: false,
  can_edit_master: false,
  can_edit_gps: false,
  can_manage_pms: false,
  can_manage_team_scopes: false,
  can_manage_accountants: false,
  can_view_workforce_stats: false,
  can_view_finance_summary: false,
  can_create_recruitment_brief: false,
  can_manage_media: false,
  can_edit_payroll_schedule: false,
};

const SAMPLE_CATALOGS = {
  provinces: [
    {
      province_id: "11111111-1111-4111-8111-111111111111",
      province_code: "BN",
      display_name: "Bắc Ninh",
      active: true,
    },
    {
      province_id: "22222222-2222-4222-8222-222222222222",
      province_code: "BG",
      display_name: "Bắc Giang",
      active: true,
    },
  ],
  industrial_parks: [
    {
      industrial_park_id: "33333333-3333-4333-8333-333333333333",
      industrial_park_code: "KCN_YP",
      province_id: "11111111-1111-4111-8111-111111111111",
      display_name: "KCN Yên Phong",
      active: true,
    },
    {
      industrial_park_id: "44444444-4444-4444-8444-444444444444",
      industrial_park_code: "KCN_VT",
      province_id: "22222222-2222-4222-8222-222222222222",
      display_name: "KCN Vân Trung",
      active: true,
    },
  ],
  manager_candidates: [
    {
      recruiter_id: "55555555-5555-4555-8555-555555555555",
      display_name: "Nguyễn Văn A",
      personnel_code: "HRP001",
      personnel_position: "QLDA",
    },
  ],
  accountant_candidates: [
    {
      app_user_id: "66666666-6666-4666-8666-666666666666",
      display_name: "Trần Thị Kế Toán",
      employee_code: "KT001",
      in_accounting_department: true,
    },
  ],
  teams: [
    {
      team_id: "77777777-7777-4777-8777-777777777777",
      code: "TEAM_BAC",
      display_name: "Tổ Tuyển Dụng Bắc",
      active: true,
    },
  ],
  permissions: PERMS_FULL,
};

const SAMPLE_LIST_DATA = {
  facets: {
    total_count: 4,
    active_count: 2,
    preparing_count: 1,
    paused_count: 1,
    closed_count: 0,
    inactive_or_closed_count: 1,
    my_projects_count: 2,
    missing_gps_count: 1,
    filtered_count: 1,
    limit: 25,
    offset: 0,
    has_more: false,
  },
  permissions: PERMS_FULL,
  items: [
    {
      project_id: "PRJ_SAMSUNG_BN",
      display_name: "Samsung Electronics Bắc Ninh",
      active: true,
      version: 3,
      lifecycle_status: "ACTIVE",
      priority_level: "URGENT",
      customer_name: "Samsung Electronics",
      manufacturing_industry: "Linh kiện điện tử",
      default_province_id: "11111111-1111-4111-8111-111111111111",
      default_province_name: "Bắc Ninh",
      default_industrial_park_id: "33333333-3333-4333-8333-333333333333",
      default_industrial_park_name: "KCN Yên Phong",
      rehire_policy: "AFTER_COOLDOWN",
      rehire_cooldown_days: 30,
      has_gps: true,
      location_address: "KCN Yên Phong, Bắc Ninh",
      location_radius_meters: 250,
      location_confirmed_at: "2026-12-10T03:00:00.000Z",
      active_managers: [
        {
          recruiter_id: "55555555-5555-4555-8555-555555555555",
          display_name: "Nguyễn Văn A",
        },
      ],
      active_accountants: [
        {
          app_user_id: "66666666-6666-4666-8666-666666666666",
          display_name: "Trần Thị Kế Toán",
        },
      ],
      active_team_count: 2,
      active_on_worker_count: 145,
      published_brief_count: 3,
      is_my_project: true,
      updated_at: "2026-12-13T05:00:00.000Z",
    },
  ],
};

function makeDetail(overrides = {}) {
  return {
    profile: {
      project_id: "PRJ_SAMSUNG_BN",
      display_name: "Samsung Electronics Bắc Ninh",
      active: true,
      version: 5,
      lifecycle_status: "ACTIVE",
      priority_level: "URGENT",
      customer_name: "Samsung Electronics",
      manufacturing_industry: "Linh kiện điện tử",
      default_province_id: "11111111-1111-4111-8111-111111111111",
      default_province_code: "BN",
      default_province_name: "Bắc Ninh",
      default_industrial_park_id: "33333333-3333-4333-8333-333333333333",
      default_industrial_park_code: "KCN_YP",
      default_industrial_park_name: "KCN Yên Phong",
      rehire_policy: "AFTER_COOLDOWN",
      rehire_cooldown_days: 30,
      operational_notes: "Khám sức khỏe bắt buộc trước nhận việc.",
      location: {
        address: "Cổng A KCN Yên Phong",
        latitude: 21.18608,
        longitude: 106.07631,
        radius_meters: 250,
        confirmed_at: "2026-12-10T03:00:00.000Z",
        confirmed_by_user_id: "55555555-5555-4555-8555-555555555555",
        confirmed_by_display_name: "Nguyễn Văn A",
      },
      created_at: "2026-10-01T01:00:00.000Z",
      updated_at: "2026-12-13T05:00:00.000Z",
    },
    permissions: PERMS_FULL,
    organization: {
      managers: [
        {
          assignment_id: "aaaa1111-1111-4111-8111-111111111111",
          project_id: "PRJ_SAMSUNG_BN",
          project_version: 5,
          manager_recruiter_id: "55555555-5555-4555-8555-555555555555",
          display_name: "Nguyễn Văn A",
          personnel_code: "HRP001",
          personnel_position: "QLDA",
          valid_from: "2026-10-01",
          valid_to: null,
          effective: true,
          version: 1,
          revoked_at: null,
          created_at: "2026-10-01T01:00:00.000Z",
          updated_at: "2026-10-01T01:00:00.000Z",
        },
      ],
      accountants: [
        {
          assignment_id: "bbbb1111-1111-4111-8111-111111111111",
          project_id: "PRJ_SAMSUNG_BN",
          version: 2,
          accountant_user_id: "66666666-6666-4666-8666-666666666666",
          display_name: "Trần Thị Kế Toán",
          employee_code: "KT001",
          in_accounting_department: true,
          valid_from: "2026-10-01",
          valid_to: null,
          state: "ACTIVE",
          ended_at: null,
          created_at: "2026-10-01T01:00:00.000Z",
          updated_at: "2026-10-01T01:00:00.000Z",
        },
      ],
      next_accountant_version: 3,
      team_scopes: [
        {
          mapping_id: "cccc1111-1111-4111-8111-111111111111",
          project_id: "PRJ_SAMSUNG_BN",
          team_id: "77777777-7777-4777-8777-777777777777",
          team_code: "TEAM_BAC",
          team_display_name: "Tổ Tuyển Dụng Bắc",
          team_active: true,
          valid_from: "2026-10-01",
          valid_to: null,
          is_current: true,
          effective: true,
          version: 2,
          revoked_at: null,
          created_at: "2026-10-01T01:00:00.000Z",
          updated_at: "2026-10-01T01:00:00.000Z",
        },
      ],
    },
    workforce_summary: {
      active_on_count: 145,
      unconfirmed_count: 4,
      off_count: 18,
      pending_confirm_count: 6,
      channel_split: {
        hrp_self_on: 50,
        hrp_ads_on: 30,
        hrp_ctv_on: 25,
        vendor_on: 30,
        temp_loan_in_on: 10,
        temp_loan_out_on: 3,
      },
      hired_30d_count: 42,
      off_30d_count: 9,
      early_off_lt_7d_30d_count: 2,
      avg_off_reporting_lag_days_60d: 1.5,
      attendance_anomalies_7d: 3,
      attendance_anomalies_breakdown: {
        missing_checkout_count: 1,
        project_changed_mid_shift_count: 1,
        out_of_radius_count: 1,
        open_shift_count: 0,
      },
    },
    recruitment_crm_summary: {
      published_brief_count: 2,
      withdrawn_brief_count: 1,
      total_applications_count: 19,
      unread_applications_count: 4,
      crm_funnel: {
        open_total: 12,
        new_count: 5,
        contacting_count: 4,
        interview_scheduled_count: 3,
        converted_count: 8,
        closed_no_convert_count: 2,
        waiting_entry_handoffs_count: 3,
        pending_reconcile_conversions: 1,
        active_desired_leads_count: 6,
        open_attribution_disputes_count: 1,
      },
      briefs: [
        {
          brief_id: "dddd1111-1111-4111-8111-111111111111",
          status: "PUBLISHED",
          version: 1,
          customer_name: "Samsung Electronics",
          shift_pattern: "2 ca ngày/đêm",
          expected_headcount: 100,
          base_salary_vnd: "5500000",
          average_income_min_vnd: "9000000",
          average_income_max_vnd: "13000000",
          industrial_park_id: "33333333-3333-4333-8333-333333333333",
          industrial_park_name: "KCN Yên Phong",
          published_at: "2026-12-01T02:00:00.000Z",
          updated_at: "2026-12-05T02:00:00.000Z",
          withdrawn_at: null,
          application_count: 14,
          unread_application_count: 3,
        },
      ],
    },
    finance_summary: {
      total_payable_minor: "150000000",
      total_advance_minor: "20000000",
      net_balance_minor: "130000000",
      overdue_payable_minor: "15000000",
      overdue_entry_count: 2,
      due_today_payable_minor: "5000000",
      due_today_entry_count: 1,
      open_periods: [
        {
          period_id: "eeee1111-1111-4111-8111-111111111111",
          period_code: "2026-12",
          label: "Kỳ tháng 12/2026",
          start_date: "2026-12-01",
          end_date: "2026-12-31",
          status: "OPEN",
        },
      ],
      salary_advance_summary: {
        open_count: 3,
        open_amount_vnd: "6000000",
        approved_count: 5,
        approved_amount_vnd: "10000000",
        pending_evidence_count: 2,
      },
    },
    ...overrides,
  };
}

const SAMPLE_TIMELINE = {
  project_id: "PRJ_SAMSUNG_BN",
  total_count: 1,
  limit: 30,
  offset: 0,
  has_more: false,
  items: [
    {
      event_id: "ffff1111-1111-4111-8111-111111111111",
      event_kind: "PROJECT_REVISION",
      occurred_at: "2026-12-13T05:00:00.000Z",
      actor_user_id: "55555555-5555-4555-8555-555555555555",
      actor_display_name: "Nguyễn Văn A",
      reason: "Cập nhật ghi chú vận hành",
      summary: "Cập nhật hồ sơ dự án v5",
      metadata: null,
    },
  ],
};

const SAMPLE_MEDIA = {
  project_id: "PRJ_SAMSUNG_BN",
  project_name: "Samsung Electronics Bắc Ninh",
  can_manage_media: true,
  total_photo_count: 2,
  cover_photo_id: "99991111-1111-4111-8111-111111111111",
  albums: [
    {
      album_id: "88881111-1111-4111-8111-111111111111",
      project_id: "PRJ_SAMSUNG_BN",
      title: "Khu vực sản xuất",
      description: "Hình ảnh dây chuyền sạch",
      is_public: true,
      sort_order: 0,
      version: 1,
      photo_count: 1,
      cover_photo_id: "99991111-1111-4111-8111-111111111111",
      created_at: "2026-12-13T05:00:00.000Z",
      updated_at: "2026-12-13T05:00:00.000Z",
      photos: [
        {
          photo_id: "99991111-1111-4111-8111-111111111111",
          project_id: "PRJ_SAMSUNG_BN",
          album_id: "88881111-1111-4111-8111-111111111111",
          mime_type: "image/webp",
          byte_size: 120000,
          width: 1280,
          height: 960,
          sha256: "a".repeat(64),
          caption: "Xưởng lắp ráp A1",
          is_cover: true,
          sort_order: 0,
          uploaded_by_user_id: "55555555-5555-4555-8555-555555555555",
          uploaded_by_display_name: "Nguyễn Văn A",
          created_at: "2026-12-13T05:00:00.000Z",
          updated_at: "2026-12-13T05:00:00.000Z",
        },
      ],
    },
    {
      album_id: "88882222-2222-4222-8222-222222222222",
      project_id: "PRJ_SAMSUNG_BN",
      title: "Hồ sơ nội bộ cổng bảo vệ",
      description: null,
      is_public: false,
      sort_order: 1,
      version: 2,
      photo_count: 1,
      cover_photo_id: null,
      created_at: "2026-12-13T05:10:00.000Z",
      updated_at: "2026-12-13T05:10:00.000Z",
      photos: [
        {
          photo_id: "99992222-2222-4222-8222-222222222222",
          project_id: "PRJ_SAMSUNG_BN",
          album_id: "88882222-2222-4222-8222-222222222222",
          mime_type: "image/webp",
          byte_size: 98000,
          width: 1280,
          height: 960,
          sha256: "b".repeat(64),
          caption: "Lối vào kiểm tra an ninh",
          is_cover: false,
          sort_order: 0,
          uploaded_by_user_id: "55555555-5555-4555-8555-555555555555",
          uploaded_by_display_name: "Nguyễn Văn A",
          created_at: "2026-12-13T05:10:00.000Z",
          updated_at: "2026-12-13T05:10:00.000Z",
        },
      ],
    },
  ],
};

describe("Project Hub 360 UI & Model", () => {
  it("renders list workspace with 4 interactive KPI cards, filter card, 5-col table, and gated create button", () => {
    const htmlAllowed = renderToStaticMarkup(
      createElement(ProjectHubListWorkspace, {
        initialTestState: {
          catalogs: SAMPLE_CATALOGS,
          listData: SAMPLE_LIST_DATA,
          createDialogOpen: true,
        },
      }),
    );

    assert.match(htmlAllowed, /data-testid="project-hub-kpi-active"/);
    assert.match(htmlAllowed, /data-testid="project-hub-kpi-preparing"/);
    assert.match(htmlAllowed, /data-testid="project-hub-kpi-inactive"/);
    assert.match(htmlAllowed, /data-testid="project-hub-kpi-mine"/);
    assert.match(htmlAllowed, /Đang hoạt động/);
    assert.match(htmlAllowed, /Sắp triển khai/);
    assert.match(htmlAllowed, /Tạm ngưng \/ Đã đóng/);
    assert.match(htmlAllowed, /Dự án của tôi/);

    assert.match(htmlAllowed, /data-testid="project-hub-filter-province"/);
    assert.match(htmlAllowed, /data-testid="project-hub-filter-park"/);
    assert.match(htmlAllowed, /data-testid="project-hub-filter-manager"/);
    assert.match(htmlAllowed, /data-testid="project-hub-filter-priority"/);
    assert.match(htmlAllowed, /data-testid="project-hub-filter-missing-gps"/);
    assert.match(htmlAllowed, /Đặt lại bộ lọc/);
    assert.match(htmlAllowed, /data-testid="project-hub-create-btn"/);
    assert.match(htmlAllowed, /data-testid="project-hub-create-dialog"/);
    assert.match(htmlAllowed, /Samsung Electronics Bắc Ninh/);
    assert.match(htmlAllowed, /r22-card-table/);

    const htmlDenied = renderToStaticMarkup(
      createElement(ProjectHubListWorkspace, {
        initialTestState: {
          catalogs: { ...SAMPLE_CATALOGS, permissions: PERMS_RESTRICTED },
          listData: { ...SAMPLE_LIST_DATA, permissions: PERMS_RESTRICTED },
        },
      }),
    );
    assert.doesNotMatch(htmlDenied, /data-testid="project-hub-create-btn"/);
    assert.doesNotMatch(htmlDenied, /data-testid="project-hub-filter-create-btn"/);
  });

  it("renders all 7 tabs cleanly when full permissions are granted", () => {
    assert.equal(PROJECT_HUB_DETAIL_TABS[0]?.id, "overview");
    assert.equal(PROJECT_HUB_DETAIL_TABS[1]?.id, "media");
    assert.equal(PROJECT_HUB_DETAIL_TABS[1]?.label, "Thư viện ảnh");
    assert.equal(resolveProjectHubDetailTab("media", false).tab, "media");

    const detail = makeDetail();
    const tabsToCheck = [
      { tab: "overview", marker: 'data-testid="project-hub-tab-overview"' },
      { tab: "media", marker: 'data-testid="project-hub-tab-media"' },
      { tab: "organization", marker: 'data-testid="project-hub-tab-organization"' },
      { tab: "workforce", marker: 'data-testid="project-hub-tab-workforce"' },
      { tab: "recruitment", marker: 'data-testid="project-hub-tab-recruitment"' },
      { tab: "finance", marker: 'data-testid="project-hub-tab-finance"' },
      { tab: "history", marker: 'data-testid="project-hub-tab-history"' },
    ];

    for (const { tab, marker } of tabsToCheck) {
      const html = renderToStaticMarkup(
        createElement(ProjectHubDetailWorkspace, {
          projectId: "PRJ_SAMSUNG_BN",
          initialTab: tab,
          initialTestState: {
            detail,
            catalogs: SAMPLE_CATALOGS,
            initialTab: tab,
            initialTimeline: SAMPLE_TIMELINE,
            initialMedia: SAMPLE_MEDIA,
          },
        }),
      );
      assert.ok(html.includes(marker), `Expected tab ${tab} to render ${marker}`);
      assert.match(html, /data-testid="project-hub-tab-finance"/);
    }

    const overviewHtml = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "overview",
        initialTestState: { detail, catalogs: SAMPLE_CATALOGS, initialTab: "overview" },
      }),
    );
    assert.match(overviewHtml, /Khám sức khỏe bắt buộc trước nhận việc\./);
    assert.match(overviewHtml, /data-testid="project-hub-edit-profile-btn"/);
    assert.match(overviewHtml, /\/recruitment-posts\/new\?project_id=PRJ_SAMSUNG_BN/);
    assert.match(overviewHtml, /data-testid="project-hub-edit-gps-btn"/);

    const workforceHtml = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "workforce",
        initialTestState: { detail, catalogs: SAMPLE_CATALOGS, initialTab: "workforce" },
      }),
    );
    assert.match(workforceHtml, /\/direct-entry\/workers\?project_id=PRJ_SAMSUNG_BN/);
    assert.match(workforceHtml, /\/attendance\/workers\?project_id=PRJ_SAMSUNG_BN/);
    assert.match(workforceHtml, /1\.5 ngày/);

    const financeHtml = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "finance",
        initialTestState: { detail, catalogs: SAMPLE_CATALOGS, initialTab: "finance" },
      }),
    );
    assert.match(financeHtml, /150\.000\.000 ₫/);
    assert.match(financeHtml, /Kỳ tháng 12\/2026/);
    assert.match(financeHtml, /\/finance\/vendors/);
    assert.match(financeHtml, /\/salary-advances/);

    const historyHtml = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "history",
        initialTestState: {
          detail,
          catalogs: SAMPLE_CATALOGS,
          initialTab: "history",
          initialTimeline: SAMPLE_TIMELINE,
        },
      }),
    );
    assert.match(historyHtml, /Cập nhật hồ sơ dự án v5/);
  });

  it("strictly hides finance tab & falls back ?tab=finance -> overview when can_view_finance_summary=false", () => {
    const restrictedDetail = makeDetail({
      permissions: PERMS_RESTRICTED,
      workforce_summary: null,
      finance_summary: null,
    });

    const resolved = resolveProjectHubDetailTab("finance", false);
    assert.equal(resolved.tab, "overview");
    assert.equal(resolved.redirectedFromFinance, true);
    assert.equal(
      resolved.visibleTabs.some((t) => t.id === "finance"),
      false,
    );

    const html = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "finance",
        initialTestState: {
          detail: restrictedDetail,
          catalogs: SAMPLE_CATALOGS,
          initialTab: "finance",
        },
      }),
    );
    assert.doesNotMatch(html, /project-hub-tab-finance/);
    assert.doesNotMatch(html, /Tài chính &amp; Công nợ dự án/);
    assert.match(html, /data-testid="project-hub-tab-overview"/);
    assert.doesNotMatch(html, /data-testid="project-hub-edit-gps-btn"/);
    assert.doesNotMatch(html, /data-testid="project-hub-edit-profile-btn"/);
    assert.doesNotMatch(html, /data-testid="project-hub-create-brief-link"/);
  });

  it("renders GPS editor dialog when permitted and OCC conflict reload prompt when conflicted", () => {
    const detail = makeDetail();
    const html = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "overview",
        initialTestState: {
          detail,
          catalogs: SAMPLE_CATALOGS,
          initialTab: "overview",
          gpsDialogOpen: true,
          conflictMessage: "Dữ liệu dự án đã được người khác cập nhật.",
        },
      }),
    );
    assert.match(html, /data-testid="project-hub-occ-banner"/);
    assert.match(html, /data-testid="project-hub-occ-reload-btn"/);
    assert.match(html, /Tải lại dữ liệu/);
    assert.match(html, /data-testid="project-hub-gps-dialog"/);
    assert.match(html, /data-testid="gps-geolocate-btn"/);
    assert.match(html, /data-testid="gps-clear-btn"/);
  });

  it("enforces single-active-accountant and active-project gating in organization tab", () => {
    const withActiveAcctHtml = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "organization",
        initialTestState: {
          detail: makeDetail(),
          catalogs: SAMPLE_CATALOGS,
          initialTab: "organization",
        },
      }),
    );
    assert.doesNotMatch(withActiveAcctHtml, /data-testid="org-assign-accountant-btn"/);
    assert.match(withActiveAcctHtml, /Kết thúc phân công hiện tại trước khi gán kế toán mới\./);
    assert.match(withActiveAcctHtml, /data-testid="org-end-accountant-/);

    const noAcctActiveDetail = makeDetail();
    noAcctActiveDetail.organization.accountants = [];
    const noAcctActiveHtml = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "organization",
        initialTestState: {
          detail: noAcctActiveDetail,
          catalogs: SAMPLE_CATALOGS,
          initialTab: "organization",
        },
      }),
    );
    assert.match(noAcctActiveHtml, /data-testid="org-assign-accountant-btn"/);

    const noAcctInactiveDetail = makeDetail();
    noAcctInactiveDetail.organization.accountants = [];
    noAcctInactiveDetail.profile.active = false;
    noAcctInactiveDetail.profile.lifecycle_status = "PAUSED";
    const noAcctInactiveHtml = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "organization",
        initialTestState: {
          detail: noAcctInactiveDetail,
          catalogs: SAMPLE_CATALOGS,
          initialTab: "organization",
        },
      }),
    );
    assert.doesNotMatch(noAcctInactiveHtml, /data-testid="org-assign-accountant-btn"/);
    assert.match(noAcctInactiveHtml, /Chỉ phân công kế toán cho dự án Đang hoạt động\./);
  });

  it("validates create/edit/GPS payloads, province-park cascade, pair version, and 409 OCC classification", () => {
    const parksForBn = filterIndustrialParksByProvince(
      SAMPLE_CATALOGS.industrial_parks,
      "11111111-1111-4111-8111-111111111111",
    );
    assert.equal(parksForBn.length, 1);
    assert.equal(parksForBn[0].display_name, "KCN Yên Phong");

    const url = buildProjectHubListUrl({
      ...EMPTY_PROJECT_HUB_FILTERS,
      search: "bac ninh",
      lifecycleGroup: "ACTIVE",
      missingGpsOnly: true,
      onlyMyProjects: true,
      page: 2,
    });
    assert.match(url, /search=bac\+ninh/);
    assert.match(url, /lifecycle_group=ACTIVE/);
    assert.match(url, /missing_gps_only=true/);
    assert.match(url, /only_my_projects=true/);
    assert.match(url, /offset=25/);

    const missingReason = buildCreateProjectPayload(
      {
        projectId: "PRJ_NEW",
        displayName: "Dự án mới",
        lifecycleStatus: "PREPARING",
        priorityLevel: "HIGH",
        customerName: "",
        manufacturingIndustry: "",
        defaultProvinceId: "",
        defaultIndustrialParkId: "",
        rehirePolicy: "AFTER_COOLDOWN",
        rehireCooldownDays: "30",
        operationalNotes: "",
        reason: "   ",
      },
      "11111111-1111-4111-8111-111111111111",
    );
    assert.equal(missingReason.ok, false);

    const validCreate = buildCreateProjectPayload(
      {
        projectId: "PRJ_NEW",
        displayName: "Dự án mới",
        lifecycleStatus: "PREPARING",
        priorityLevel: "HIGH",
        customerName: "KH A",
        manufacturingIndustry: "Điện tử",
        defaultProvinceId: "",
        defaultIndustrialParkId: "",
        rehirePolicy: "AFTER_COOLDOWN",
        rehireCooldownDays: "30",
        operationalNotes: "Ghi chú",
        reason: "Mở dự án mới",
      },
      "11111111-1111-4111-8111-111111111111",
    );
    assert.equal(validCreate.ok, true);
    assert.equal(validCreate.body.rehire_cooldown_days, 30);

    const badRadius = buildUpdateLocationPayload({
      expectedVersion: 5,
      draft: { address: "ABC", latitude: "21.1", longitude: "106.0", radiusMeters: "10", reason: "Test" },
      clear: false,
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
    });
    assert.equal(badRadius.ok, false);

    const clearLoc = buildUpdateLocationPayload({
      expectedVersion: 5,
      draft: { address: "", latitude: "", longitude: "", radiusMeters: "200", reason: "Xóa tọa độ" },
      clear: true,
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
    });
    assert.equal(clearLoc.ok, true);
    assert.equal(clearLoc.body.clear, true);

    const unchanged = buildUpdateProfilePayload(
      makeDetail().profile,
      {
        displayName: "Samsung Electronics Bắc Ninh",
        lifecycleStatus: "ACTIVE",
        priorityLevel: "URGENT",
        customerName: "Samsung Electronics",
        manufacturingIndustry: "Linh kiện điện tử",
        defaultProvinceId: "11111111-1111-4111-8111-111111111111",
        defaultIndustrialParkId: "33333333-3333-4333-8333-333333333333",
        rehirePolicy: "AFTER_COOLDOWN",
        rehireCooldownDays: "30",
        operationalNotes: "Khám sức khỏe bắt buộc trước nhận việc.",
        reason: "No change",
      },
      "11111111-1111-4111-8111-111111111111",
    );
    assert.equal(unchanged.ok, false);

    assert.equal(
      resolveTeamPairExpectedVersion(
        makeDetail().organization.team_scopes,
        "77777777-7777-4777-8777-777777777777",
      ),
      2,
    );
    assert.equal(formatVndAmountText("150000000"), "150.000.000 ₫");

    const occFailure = classifyProjectHubApiFailure(409, {
      ok: false,
      code: "VERSION_CONFLICT",
      message: "Conflict",
    });
    assert.equal(occFailure.kind, "conflict");
    assert.equal(occFailure.isVersionConflict, true);
  });

  it("enforces server-side partner/worker block on /projects pages and dual-skin CSS module support", () => {
    const listPageSrc = readRel("src/app/projects/page.tsx");
    const detailPageSrc = readRel("src/app/projects/[projectId]/page.tsx");
    const layoutSrc = readRel("src/app/projects/layout.tsx");
    const cssSrc = readRel("src/components/project-hub/project-hub.module.css");

    for (const src of [listPageSrc, detailPageSrc]) {
      assert.match(src, /export const dynamic = "force-dynamic"/);
      assert.match(src, /resolveActorForRequest\(/);
      assert.match(src, /resolveInternalBiPartnerBlock\(/);
      assert.match(src, /redirect\(["'`]\/login\?next=/);
      assert.match(src, /<AccessDenied \/>/);
    }
    assert.match(detailPageSrc, /params:\s*Promise<\{\s*projectId:\s*string\s*\}>/);
    assert.match(layoutSrc, /<AppShell actor=\{actor\}>/);
    assert.match(cssSrc, /:global\(html\[data-theme="hrpartner-glass"\]\)/);
    assert.match(cssSrc, /\.mediaDropzone/);
  });

  it("renders media tab manager controls vs non-manager read-only viewer with internal privacy badges", () => {
    const managerHtml = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "media",
        initialTestState: {
          detail: makeDetail(),
          catalogs: SAMPLE_CATALOGS,
          initialTab: "media",
          initialMedia: SAMPLE_MEDIA,
        },
      }),
    );
    assert.match(managerHtml, /data-testid="project-hub-media-tab"/);
    assert.match(managerHtml, /data-testid="project-media-upload-btn"/);
    assert.match(managerHtml, /data-testid="project-media-create-album-btn"/);
    assert.match(
      managerHtml,
      /data-testid="project-media-album-public-switch-88882222-2222-4222-8222-222222222222"/,
    );
    assert.match(
      managerHtml,
      /data-testid="project-media-edit-album-88881111-1111-4111-8111-111111111111"/,
    );
    assert.match(
      managerHtml,
      /data-testid="project-media-delete-album-88881111-1111-4111-8111-111111111111"/,
    );
    assert.match(
      managerHtml,
      /data-testid="project-media-set-cover-99992222-2222-4222-8222-222222222222"/,
    );
    assert.match(
      managerHtml,
      /data-testid="project-media-edit-caption-99991111-1111-4111-8111-111111111111"/,
    );
    assert.match(
      managerHtml,
      /data-testid="project-media-move-photo-99991111-1111-4111-8111-111111111111"/,
    );
    assert.match(
      managerHtml,
      /data-testid="project-media-delete-photo-99991111-1111-4111-8111-111111111111"/,
    );
    assert.match(managerHtml, /Chỉ nội bộ/);

    const viewerHtml = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "media",
        initialTestState: {
          detail: makeDetail({
            permissions: PERMS_RESTRICTED,
            workforce_summary: null,
            finance_summary: null,
          }),
          catalogs: SAMPLE_CATALOGS,
          initialTab: "media",
          initialMedia: { ...SAMPLE_MEDIA, can_manage_media: false },
        },
      }),
    );
    assert.match(viewerHtml, /data-testid="project-hub-media-gallery-viewer"/);
    assert.match(viewerHtml, /Tất cả \(2\)/);
    assert.match(viewerHtml, /Khu vực sản xuất \(1\)/);
    assert.match(viewerHtml, /Hồ sơ nội bộ cổng bảo vệ \(1\)/);
    assert.match(viewerHtml, /Nội bộ/);
    assert.match(viewerHtml, /Chỉ nội bộ/);
    assert.doesNotMatch(viewerHtml, /data-testid="project-media-upload-btn"/);
    assert.doesNotMatch(viewerHtml, /data-testid="project-media-create-album-btn"/);
    assert.doesNotMatch(viewerHtml, /data-testid="project-media-set-cover-/);
    assert.doesNotMatch(viewerHtml, /data-testid="project-media-delete-photo-/);
  });

  it("renders ProjectMediaGalleryViewer for portal without cover/privacy badges and renders ProjectMediaLightbox", () => {
    const portalHtml = renderToStaticMarkup(
      createElement(ProjectMediaGalleryViewer, {
        variant: "portal",
        showPrivacyBadge: false,
        dataTestIdPrefix: "portal-media",
        albums: [
          {
            album_id: "88881111-1111-4111-8111-111111111111",
            title: "Nhà xưởng",
            description: null,
            sort_order: 0,
            photo_count: 1,
            photos: [
              {
                photo_id: "99991111-1111-4111-8111-111111111111",
                album_id: "88881111-1111-4111-8111-111111111111",
                caption: "Cổng chính",
                width: 1200,
                height: 900,
                is_cover: true,
                sort_order: 0,
                url: "/api/public/project-photos/99991111-1111-4111-8111-111111111111",
              },
            ],
          },
        ],
      }),
    );
    assert.match(portalHtml, /data-testid="portal-media-gallery-viewer"/);
    assert.match(portalHtml, /\/api\/public\/project-photos\/99991111-1111-4111-8111-111111111111/);
    assert.doesNotMatch(portalHtml, /Ảnh bìa/);
    assert.doesNotMatch(portalHtml, /Chỉ nội bộ/);

    const lightboxHtml = renderToStaticMarkup(
      createElement(ProjectMediaLightbox, {
        open: true,
        currentIndex: 1,
        onIndexChange: () => {},
        onClose: () => {},
        dataTestIdPrefix: "test-media",
        items: [
          {
            photoId: "99991111-1111-4111-8111-111111111111",
            url: "/api/projects/PRJ_SAMSUNG_BN/media/photos/99991111-1111-4111-8111-111111111111",
            albumTitle: "Khu vực sản xuất",
            caption: "Ảnh 1",
            isPublic: true,
          },
          {
            photoId: "99992222-2222-4222-8222-222222222222",
            url: "/api/projects/PRJ_SAMSUNG_BN/media/photos/99992222-2222-4222-8222-222222222222",
            albumTitle: "Hồ sơ nội bộ",
            caption: "Ảnh nội bộ",
            isPublic: false,
          },
        ],
      }),
    );
    assert.match(lightboxHtml, /data-testid="test-media-lightbox"/);
    assert.match(lightboxHtml, /pointer-events-auto/);
    assert.match(lightboxHtml, /z-\[80\]/);
    assert.match(lightboxHtml, /max-w-\[90vw\]/);
    assert.match(lightboxHtml, /max-h-\[75dvh\]/);
    assert.match(lightboxHtml, /Hồ sơ nội bộ/);
    assert.match(lightboxHtml, /Chỉ nội bộ/);
    assert.match(lightboxHtml, /Ảnh nội bộ/);
    assert.match(lightboxHtml, /2 \/ 2/);
    assert.match(lightboxHtml, /data-testid="test-media-lightbox-prev"/);
    assert.match(lightboxHtml, /data-testid="test-media-lightbox-next"/);
    assert.match(lightboxHtml, /data-testid="test-media-lightbox-close"/);
  });

  it("validates & formats Project Payroll Schedule 4 milestones and renders Overview summary, Finance card, and Edit Dialog", () => {
    assert.equal(formatPayrollScheduleDayLabel(31, 0), "Cuối tháng (Tháng T)");
    assert.equal(formatPayrollScheduleDayLabel(5, 1), "Ngày 05 (Tháng T+1)");
    assert.equal(formatPayrollScheduleDayLabel(null, 1), "Chưa thiết lập");
    assert.equal(formatPayrollCheckWindowLabel(3), "3 ngày");
    assert.equal(formatPayrollCheckWindowLabel(null), "Chưa thiết lập");
    assert.equal(payrollCycleStatusBadgeMeta("WORKDAY_CHECKING").tone, "warning");
    assert.equal(payrollCycleStatusBadgeMeta("PAID").tone, "success");

    const baseProfile = {
      version: 5,
      workday_cutoff_day: 31,
      workday_check_window_days: 3,
      payroll_publish_day: 5,
      payroll_publish_month_offset: 1,
      payroll_payout_day: 10,
      payroll_payout_month_offset: 1,
    };
    const draft = profileToPayrollScheduleDraft(baseProfile);
    const unchangedRes = buildUpdatePayrollSchedulePayload({
      profile: baseProfile,
      draft: { ...draft, reason: "Cập nhật lịch" },
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
    });
    assert.equal(unchangedRes.ok, false);

    const invalidOrderRes = buildUpdatePayrollSchedulePayload({
      profile: baseProfile,
      draft: {
        ...draft,
        payrollPublishDay: "12",
        payrollPublishMonthOffset: 1,
        payrollPayoutDay: "10",
        payrollPayoutMonthOffset: 1,
        reason: "Đổi ngày",
      },
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
    });
    assert.equal(invalidOrderRes.ok, false);

    const validRes = buildUpdatePayrollSchedulePayload({
      profile: baseProfile,
      draft: {
        ...draft,
        workdayCheckWindowDays: "4",
        payrollPayoutDay: "12",
        reason: "Điều chỉnh theo phụ lục hợp đồng",
      },
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
    });
    assert.equal(validRes.ok, true);
    if (validRes.ok) {
      assert.equal(validRes.body.expected_version, 5);
      assert.equal(validRes.body.workday_check_window_days, 4);
      assert.equal(validRes.body.payroll_payout_day, 12);
      assert.equal(validRes.body.payroll_payout_month_offset, 1);
      assert.equal(validRes.body.reason, "Điều chỉnh theo phụ lục hợp đồng");
    }

    const scheduledDetail = makeDetail();
    scheduledDetail.profile = {
      ...scheduledDetail.profile,
      workday_cutoff_day: 31,
      workday_check_window_days: 3,
      payroll_publish_day: 5,
      payroll_publish_month_offset: 1,
      payroll_payout_day: 10,
      payroll_payout_month_offset: 1,
      latest_payroll_cycle: {
        cycle_id: "dddd1111-1111-4111-8111-111111111111",
        period_id: "eeee1111-1111-4111-8111-111111111111",
        period_code: "2026-12",
        period_label: "Tháng 12/2026",
        cycle_status: "WORKDAY_CHECKING",
        cutoff_due_date: "2026-12-31",
        check_deadline_at: "2027-01-03T10:00:00.000Z",
        payslip_due_date: "2027-01-05",
        payout_due_date: "2027-01-10",
        workday_published_at: "2026-12-31T08:00:00.000Z",
        workday_finalized_at: null,
        payslip_published_at: null,
        payroll_paid_at: null,
        latest_workday_batch_id: null,
        latest_payslip_batch_id: null,
      },
    };
    scheduledDetail.finance_summary = {
      ...scheduledDetail.finance_summary,
      latest_payroll_cycle: scheduledDetail.profile.latest_payroll_cycle,
    };

    const overviewHtml = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "overview",
        initialTestState: { detail: scheduledDetail, catalogs: SAMPLE_CATALOGS, initialTab: "overview" },
      }),
    );
    assert.match(overviewHtml, /data-testid="project-hub-overview-payroll-schedule"/);
    assert.match(overviewHtml, /Lịch Chốt công &amp; Thanh toán lương/);
    assert.match(overviewHtml, /Cuối tháng \(Tháng T\)/);
    assert.match(overviewHtml, /3 ngày/);
    assert.match(overviewHtml, /Ngày 05 \(Tháng T\+1\)/);
    assert.match(overviewHtml, /Ngày 10 \(Tháng T\+1\)/);
    assert.match(overviewHtml, /data-testid="overview-edit-payroll-schedule-btn"/);

    const financeHtml = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "finance",
        initialTestState: {
          detail: scheduledDetail,
          catalogs: SAMPLE_CATALOGS,
          initialTab: "finance",
          payrollScheduleDialogOpen: true,
        },
      }),
    );
    assert.match(financeHtml, /data-testid="project-hub-finance-payroll-schedule"/);
    assert.match(financeHtml, /data-testid="project-hub-edit-payroll-schedule-btn"/);
    assert.match(financeHtml, /Đang check công/);
    assert.match(financeHtml, /data-testid="project-hub-payroll-schedule-dialog"/);
    assert.match(financeHtml, /data-testid="payroll-schedule-submit-btn"/);
    assert.match(financeHtml, /Cùng tháng \(T\)/);
    assert.match(financeHtml, /Tháng sau \(T\+1\)/);

    const restrictedOverviewHtml = renderToStaticMarkup(
      createElement(ProjectHubDetailWorkspace, {
        projectId: "PRJ_SAMSUNG_BN",
        initialTab: "overview",
        initialTestState: {
          detail: { ...scheduledDetail, permissions: PERMS_RESTRICTED, finance_summary: null },
          catalogs: SAMPLE_CATALOGS,
          initialTab: "overview",
        },
      }),
    );
    assert.doesNotMatch(restrictedOverviewHtml, /overview-edit-payroll-schedule-btn/);
  });
});
