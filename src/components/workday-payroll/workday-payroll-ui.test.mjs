import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const require = createRequire(import.meta.url);

const reactPkgDir = path.dirname(require.resolve("react/package.json"));
const reactDomPkgDir = path.dirname(require.resolve("react-dom/package.json"));

const Module = require("node:module");
const origResolveFilename = Module._resolveFilename;
const reactCjsOverrides = {
  react: path.join(reactPkgDir, "index.js"),
  "react/jsx-runtime": path.join(reactPkgDir, "jsx-runtime.js"),
  "react/jsx-dev-runtime": path.join(reactPkgDir, "jsx-dev-runtime.js"),
  "react-dom": path.join(reactDomPkgDir, "index.js"),
  "react-dom/server": path.join(reactDomPkgDir, "server.node.js"),
};
Module._resolveFilename = function patchedResolve(request, parent, isMain, options) {
  if (Object.prototype.hasOwnProperty.call(reactCjsOverrides, request)) {
    return reactCjsOverrides[request];
  }
  return origResolveFilename.call(this, request, parent, isMain, options);
};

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
    if (specifier === "react") {
      return { url: pathToFileURL(path.join(reactPkgDir, "index.js")).href, shortCircuit: true };
    }
    if (specifier === "react/jsx-runtime") {
      return {
        url: pathToFileURL(path.join(reactPkgDir, "jsx-runtime.js")).href,
        shortCircuit: true,
      };
    }
    if (specifier === "react/jsx-dev-runtime") {
      return {
        url: pathToFileURL(path.join(reactPkgDir, "jsx-dev-runtime.js")).href,
        shortCircuit: true,
      };
    }
    if (specifier === "react-dom") {
      return {
        url: pathToFileURL(path.join(reactDomPkgDir, "index.js")).href,
        shortCircuit: true,
      };
    }
    if (specifier === "react-dom/server") {
      return {
        url: pathToFileURL(path.join(reactDomPkgDir, "server.node.js")).href,
        shortCircuit: true,
      };
    }
    if (specifier === "next/link") {
      return { url: "mock:next-link", shortCircuit: true };
    }
    if (specifier === "next/navigation") {
      return { url: "mock:next-navigation", shortCircuit: true };
    }
    if (specifier === "lucide-react") {
      return { url: "mock:lucide-react", shortCircuit: true };
    }
    if (specifier === "radix-ui") {
      return { url: "mock:radix-ui", shortCircuit: true };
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
    if (url === "mock:next-link") {
      return {
        format: "module",
        source: `import { createElement } from "react";
export default function Link({ href, children, ...rest }) {
  return createElement("a", { href: typeof href === "string" ? href : String(href ?? ""), ...rest }, children);
}`,
        shortCircuit: true,
      };
    }
    if (url === "mock:next-navigation") {
      return {
        format: "module",
        source: `export function useRouter() { return { push() {}, replace() {}, refresh() {} }; }
export function usePathname() { return "/finance/workday-payroll"; }
export function useSearchParams() { return new URLSearchParams(); }`,
        shortCircuit: true,
      };
    }
    if (url === "mock:lucide-react") {
      return {
        format: "module",
        source: `import { createElement } from "react";
const makeIcon = (name) => function Icon(props) { return createElement("svg", { "data-icon": name, ...props }); };
export const AlertTriangle = makeIcon("AlertTriangle");
export const ArrowLeftRight = makeIcon("ArrowLeftRight");
export const Banknote = makeIcon("Banknote");
export const BarChart3 = makeIcon("BarChart3");
export const BellRing = makeIcon("BellRing");
export const Boxes = makeIcon("Boxes");
export const Briefcase = makeIcon("Briefcase");
export const Building2 = makeIcon("Building2");
export const Calendar = makeIcon("Calendar");
export const CalendarClock = makeIcon("CalendarClock");
export const CalendarDays = makeIcon("CalendarDays");
export const CheckCircle2 = makeIcon("CheckCircle2");
export const ChevronDown = makeIcon("ChevronDown");
export const ChevronLeft = makeIcon("ChevronLeft");
export const ChevronRight = makeIcon("ChevronRight");
export const ClipboardCheck = makeIcon("ClipboardCheck");
export const ClipboardList = makeIcon("ClipboardList");
export const Clock = makeIcon("Clock");
export const CreditCard = makeIcon("CreditCard");
export const Download = makeIcon("Download");
export const ExternalLink = makeIcon("ExternalLink");
export const Eye = makeIcon("Eye");
export const Factory = makeIcon("Factory");
export const FileCheck2 = makeIcon("FileCheck2");
export const FileDiff = makeIcon("FileDiff");
export const FileImage = makeIcon("FileImage");
export const Hash = makeIcon("Hash");
export const UserMinus = makeIcon("UserMinus");
export const FileSpreadsheet = makeIcon("FileSpreadsheet");
export const GitCompareArrows = makeIcon("GitCompareArrows");
export const HeartHandshake = makeIcon("HeartHandshake");
export const History = makeIcon("History");
export const KeyRound = makeIcon("KeyRound");
export const Landmark = makeIcon("Landmark");
export const LayoutDashboard = makeIcon("LayoutDashboard");
export const LayoutTemplate = makeIcon("LayoutTemplate");
export const ListChecks = makeIcon("ListChecks");
export const Lock = makeIcon("Lock");
export const MapPin = makeIcon("MapPin");
export const MessageSquareWarning = makeIcon("MessageSquareWarning");
export const MessagesSquare = makeIcon("MessagesSquare");
export const Network = makeIcon("Network");
export const Newspaper = makeIcon("Newspaper");
export const NotebookPen = makeIcon("NotebookPen");
export const Palette = makeIcon("Palette");
export const Pencil = makeIcon("Pencil");
export const PhoneCall = makeIcon("PhoneCall");
export const Plus = makeIcon("Plus");
export const Printer = makeIcon("Printer");
export const Receipt = makeIcon("Receipt");
export const Scissors = makeIcon("Scissors");
export const RefreshCw = makeIcon("RefreshCw");
export const RotateCcw = makeIcon("RotateCcw");
export const RotateCw = makeIcon("RotateCw");
export const ScanSearch = makeIcon("ScanSearch");
export const Search = makeIcon("Search");
export const Send = makeIcon("Send");
export const Settings = makeIcon("Settings");
export const ShieldAlert = makeIcon("ShieldAlert");
export const ShieldCheck = makeIcon("ShieldCheck");
export const SlidersHorizontal = makeIcon("SlidersHorizontal");
export const Sparkles = makeIcon("Sparkles");
export const StickyNote = makeIcon("StickyNote");
export const Store = makeIcon("Store");
export const Trash2 = makeIcon("Trash2");
export const Upload = makeIcon("Upload");
export const UserCheck = makeIcon("UserCheck");
export const UserPlus = makeIcon("UserPlus");
export const Users = makeIcon("Users");
export const X = makeIcon("X");
export const XCircle = makeIcon("XCircle");
export const ZoomIn = makeIcon("ZoomIn");
export const ZoomOut = makeIcon("ZoomOut");`,
        shortCircuit: true,
      };
    }
    if (url === "mock:radix-ui") {
      return {
        format: "module",
        source: `import { createElement, Fragment } from "react";
export const Dialog = {
  Root: ({ open, children }) => (open ? createElement(Fragment, null, children) : null),
  Trigger: ({ children }) => children,
  Portal: ({ children }) => createElement(Fragment, null, children),
  Overlay: (props) => createElement("div", props),
  Content: ({ children, ...props }) => createElement("div", props, children),
  Title: ({ children, ...props }) => createElement("h2", props, children),
  Description: ({ children, ...props }) => createElement("p", props, children),
  Close: ({ children }) => children,
};`,
        shortCircuit: true,
      };
    }
    if (url.endsWith(".module.css")) {
      return {
        format: "module",
        source: `export default new Proxy({}, { get: (_, prop) => String(prop) });`,
        shortCircuit: true,
      };
    }
    if (url.endsWith(".ts") || url.endsWith(".tsx")) {
      const filename = fileURLToPath(url);
      const source = readFileSync(filename, "utf8");
      const { outputText } = ts.transpileModule(source, {
        fileName: filename,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
        },
      });
      return { format: "module", source: outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const {
  batchStatusBadgeMeta,
  buildPayslipTemplateDownloadUrl,
  buildWorkdayRowsApiUrl,
  canUploadWorkdayBatch,
  canViewWorkdayKpiTab,
  canViewWorkdayPayslipsTab,
  cycleStatusBadgeMeta,
  extractAiMatchSuggestions,
  extractRowBorrowedIdInfo,
  filterProjectOptionsForActor,
  formatKpiRecruiterLabel,
  formatVndDecimalText,
  getManageableProjectOptionsForActor,
  getVisibleWorkdayTabs,
  hasHoursAnomalyWarning,
  isAdvanceReconcileMismatch,
  matchTierBadgeMeta,
  milestoneStatusBadgeMeta,
  parseWorkdayTabParam,
  payslipBatchStatusBadgeMeta,
  sanitizeRowForDisplay,
  summarizeBatchHighlights,
  summarizeProjectCyclesMatrix,
} = await import("@/components/workday-payroll/workday-payroll-ui-model");
const { WorkdayPayrollWorkspace } = await import(
  "@/components/workday-payroll/workday-payroll-workspace"
);
const { WorkdayPayrollUploadPanel } = await import(
  "@/components/workday-payroll/workday-payroll-upload-panel"
);
const {
  ProjectHubFinanceTab,
  ProjectHubWorkforceTab,
} = await import("@/components/project-hub/project-hub-detail-tabs");
const { CURRENT_NAV_ENTRIES } = await import("@/lib/navigation/registry");
const { decideNavEntryVisibility } = await import("@/lib/navigation/registry-capability");

function makeSampleManagerAccess(overrides = {}) {
  return {
    app_user_id: "11111111-1111-4111-8111-111111111111",
    display_name: "Kế toán Đối soát",
    employee_code: "HRP-ACC-01",
    is_full_admin: false,
    can_manage_payroll: true,
    can_read_all_projects: true,
    is_project_scoped_readonly: false,
    managed_project_ids: [],
    accountant_project_ids: [],
    recruiter_project_ids: [],
    allowed_project_ids: [],
    ...overrides,
  };
}

function makeSamplePeriods() {
  return [
    {
      period_id: "22222222-2222-4222-8222-222222222222",
      period_code: "2026-10",
      label: "Kỳ công Tháng 10/2026",
      default_start_date: "2026-10-01",
      default_end_date: "2026-10-31",
      status: "OPEN",
    },
  ];
}

function makeSampleBatch(overrides = {}) {
  return {
    batch_id: "33333333-3333-4333-8333-333333333333",
    period_id: "22222222-2222-4222-8222-222222222222",
    revision: 2,
    file_name: "bang-cong-t10-v2.xlsx",
    file_sha256: "abc123",
    file_size_bytes: 24576,
    schema_version: "schema_v1",
    status: "NEEDS_REVIEW",
    is_stale: false,
    summary_json: {
      total_rows: 12,
      auto_deterministic_count: 8,
      confirmed_manual_count: 1,
      ambiguous_count: 2,
      unmatched_count: 1,
      issue_counts: {
        HOURS_ANOMALY_OVER_450: 2,
        HOURS_FORMULA_MULTIPLIER: 1,
        DATE_FORMAT_AMBIGUOUS: 1,
        DATE_INVALID: 0,
        FORMULA_ERROR_CELL: 0,
        WORKDAY_SUM_MISMATCH: 0,
        ZERO_WORKDAY_NONZERO_HOURS: 0,
        DUPLICATE_NAME_IN_PROJECT_BATCH: 2,
        MISSING_REQUIRED_FIELD: 0,
      },
      unmapped_companies: [
        {
          normalized_alias: "cty foxconn bg",
          raw_samples: ["Cty Foxconn BG"],
          row_count: 5,
          row_indices: [1, 2, 3, 4, 5],
        },
      ],
      unmapped_recruiters: [
        {
          normalized_alias: "hr system",
          raw_samples: ["HR System"],
          row_count: 3,
          row_indices: [1, 2, 3],
        },
      ],
    },
    uploaded_by_app_user_id: "11111111-1111-4111-8111-111111111111",
    published_by_app_user_id: null,
    published_at: null,
    rejected_by_app_user_id: null,
    rejected_at: null,
    rejection_reason: null,
    created_at: "2026-12-15T06:00:00.000Z",
    updated_at: "2026-12-15T06:00:00.000Z",
    ...overrides,
  };
}

function makeSampleRow(overrides = {}) {
  return {
    row_id: "44444444-4444-4444-8444-444444444444",
    batch_id: "33333333-3333-4333-8333-333333333333",
    period_id: "22222222-2222-4222-8222-222222222222",
    sheet_name: "Bang_Cong_Chuan",
    row_index: 1,
    company_raw: "Cty Foxconn BG",
    project_id: "PRJ_ALPHA",
    project_name: "Dự án Alpha",
    worker_name_raw: "Nguyễn Văn Công (***8901)",
    worker_name_norm: "nguyen van cong",
    factory_worker_code_raw: "CN-001",
    has_extracted_cccd: true,
    join_date: "2026-10-01",
    leave_date: null,
    recruiter_raw: "HR",
    resolved_recruiter_user_id: null,
    resolved_recruiter_name: null,
    recruiter_pool_code: "SYSTEM_POOL",
    prev_month_workdays: 4,
    hc_workdays: 20,
    cn_workdays: 2,
    holiday_workdays: 0,
    total_workdays: 26,
    total_hours: 624,
    note_raw: "Công thức *3",
    resolved_worker_id: null,
    resolved_worker_code: null,
    resolved_worker_name: null,
    match_tier: "AMBIGUOUS",
    match_score: 68,
    match_candidates_json: [
      {
        worker_id: "55555555-5555-4555-8555-555555555555",
        worker_code: "HRP-W-009",
        score: 68,
        signals: ["NAME_EXACT", "PROJECT_EPISODE_MATCH"],
        masked_summary: "Nguyễn Văn Công · ***8901",
      },
    ],
    ai_match_candidates: [],
    has_duplicate_name_in_project: true,
    parse_issues: [
      {
        code: "HOURS_ANOMALY_OVER_450",
        severity: "WARNING",
        column: "K",
        message: "Tổng giờ 624h > 450h (nghi ngờ công thức *3)",
      },
    ],
    is_stale: false,
    confirmed_by_app_user_id: null,
    confirmed_at: null,
    metrics: [],
    created_at: "2026-12-15T06:00:00.000Z",
    updated_at: "2026-12-15T06:00:00.000Z",
    ...overrides,
  };
}

describe("Workday Payroll Phase 3 UI Model", () => {
  it("gates tabs & scoped project lists cleanly between managers and read-only Recruiter/QLDA", () => {
    const managerTabs = getVisibleWorkdayTabs(true);
    assert.equal(managerTabs.length, 10);
    assert.equal(parseWorkdayTabParam("policies", true), "policies");
    assert.equal(parseWorkdayTabParam("project-cycles", true), "project-cycles");
    assert.equal(parseWorkdayTabParam("weekly-payroll", true), "weekly-payroll");
    assert.equal(parseWorkdayTabParam("payslips", true), "payslips");

    const readonlyTabs = getVisibleWorkdayTabs(false);
    assert.deepEqual(
      readonlyTabs.map((t) => t.id),
      ["project-cycles", "rows"],
    );
    assert.equal(parseWorkdayTabParam("upload", false), "rows");
    assert.equal(parseWorkdayTabParam("periods", false), "rows");

    const scopedAccess = makeSampleManagerAccess({
      can_manage_payroll: false,
      can_read_all_projects: false,
      is_project_scoped_readonly: true,
      allowed_project_ids: ["PRJ_ALPHA"],
    });
    const scoped = filterProjectOptionsForActor(
      [
        { project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" },
        { project_id: "PRJ_BETA", project_name: "Dự án Beta" },
      ],
      scopedAccess,
    );
    assert.deepEqual(scoped, [{ project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" }]);

    assert.equal(batchStatusBadgeMeta("PUBLISHED", true).tone, "neutral");
    assert.equal(matchTierBadgeMeta("AUTO_DETERMINISTIC").tone, "success");
    assert.equal(
      buildWorkdayRowsApiUrl({
        batchId: "batch-1",
        projectId: "PRJ_ALPHA",
        matchTier: "AMBIGUOUS",
        search: "Cong",
      }),
      "/api/workday-payroll/rows?batch_id=batch-1&project_id=PRJ_ALPHA&match_tier=AMBIGUOUS&search=Cong&limit=50&offset=0",
    );
  });

  it("extracts PA 1A (>450h) highlights and formats SYSTEM_POOL without leaking CCCD", () => {
    const highlights = summarizeBatchHighlights(makeSampleBatch());
    assert.equal(highlights.hoursOver450Count, 2);
    assert.equal(highlights.hoursMultiplierCount, 1);
    assert.equal(highlights.unmappedCompanies.length, 1);
    assert.equal(highlights.unmappedRecruiters.length, 1);

    const row = makeSampleRow();
    assert.equal(hasHoursAnomalyWarning(row.parse_issues), true);
    const display = sanitizeRowForDisplay(row);
    assert.match(display.recruiterLabel, /Nguồn hệ thống/);
    assert.equal(display.hasHoursWarning, true);
  });
});

describe("Workday Payroll Phase 3 SSR, Read-only RBAC, Nav & Project 360", () => {
  it("renders Manager SSR across Upload (PA 1A + inline aliases + Publish), Lookup, Periods, Aliases, and Policies", () => {
    const access = makeSampleManagerAccess();
    const periods = makeSamplePeriods();
    const batches = [makeSampleBatch()];
    const projects = [{ project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" }];
    const users = [
      {
        app_user_id: "66666666-6666-4666-8666-666666666666",
        display_name: "Nguyễn Tuyển Dụng",
        employee_code: "TD-01",
      },
    ];

    const uploadHtml = renderToStaticMarkup(
      React.createElement(WorkdayPayrollWorkspace, {
        access,
        initialTab: "upload",
        initialPeriods: periods,
        initialBatches: batches,
        projects,
        users,
      }),
    );
    assert.ok(uploadHtml.includes("/api/workday-payroll/template"));
    assert.ok(uploadHtml.includes('href="/finance/accounting-kpi"'));
    assert.ok(uploadHtml.includes("Tải mẫu Excel chuẩn"));
    assert.ok(uploadHtml.includes("450h"));
    assert.ok(uploadHtml.includes("Mã Công ty &amp; Mã Nhân viên mới chưa ánh xạ"));
    assert.ok(uploadHtml.includes("Cty Foxconn BG"));
    assert.ok(uploadHtml.includes("HR System"));
    assert.ok(uploadHtml.includes("Phát hành bảng công"));
    assert.ok(uploadHtml.includes("Từ chối lô"));
    assert.equal(uploadHtml.includes("extracted_cccd_hash"), false);

    const periodsHtml = renderToStaticMarkup(
      React.createElement(WorkdayPayrollWorkspace, {
        access,
        initialTab: "periods",
        initialPeriods: periods,
        initialBatches: batches,
        projects,
        users,
      }),
    );
    assert.ok(periodsHtml.includes("finance_accounting_periods"));
    assert.ok(periodsHtml.includes("2026-10"));

    const aliasesHtml = renderToStaticMarkup(
      React.createElement(WorkdayPayrollWorkspace, {
        access,
        initialTab: "recruiter-aliases",
        initialPeriods: periods,
        initialRecruiterAliases: [
          {
            alias_id: "77777777-7777-4777-8777-777777777777",
            normalized_alias: "hr",
            raw_alias: "HR",
            app_user_id: null,
            pool_code: "SYSTEM_POOL",
            active: true,
          },
        ],
        projects,
        users,
      }),
    );
    assert.ok(aliasesHtml.includes("SYSTEM_POOL"));

    const policiesHtml = renderToStaticMarkup(
      React.createElement(WorkdayPayrollWorkspace, {
        access,
        initialTab: "policies",
        initialPeriods: periods,
        initialPolicies: [
          {
            policy_id: "88888888-8888-4888-8888-888888888888",
            project_id: "PRJ_ALPHA",
            labor_type: "TEMPORARY",
            version: 2,
            effective_from: "2026-10-01",
            effective_to: null,
            cutoff_start_day: 25,
            carryover_prev_month_days: 6,
            daily_standard_rate_vnd: 350000,
            rules: [
              {
                rule_code: "MIN_DAYS",
                label: "Đủ công tối thiểu",
                metric: "total_workdays",
                operator: ">=",
                threshold: 22,
              },
            ],
          },
        ],
        projects,
        users,
      }),
    );
    assert.ok(policiesHtml.includes("v2"));
    assert.ok(policiesHtml.includes("Ngày 25"));
    assert.ok(policiesHtml.includes("Gối 6 ngày"));
  });

  it("renders read-only Recruiter/QLDA view scoped to allowed_project_ids and hides all mutation tabs/buttons", () => {
    const readonlyAccess = makeSampleManagerAccess({
      can_manage_payroll: false,
      can_read_all_projects: false,
      is_project_scoped_readonly: true,
      allowed_project_ids: ["PRJ_ALPHA"],
    });
    const html = renderToStaticMarkup(
      React.createElement(WorkdayPayrollWorkspace, {
        access: readonlyAccess,
        initialTab: "upload", // coerced to "rows"
        initialProjectId: "PRJ_ALPHA",
        initialPeriods: makeSamplePeriods(),
        initialBatches: [makeSampleBatch({ status: "PUBLISHED" })],
        initialRows: [makeSampleRow()],
        initialRowsTotal: 1,
        projects: [
          { project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" },
          { project_id: "PRJ_OTHER", project_name: "Dự án Khác" },
        ],
      }),
    );

    assert.ok(html.includes('data-testid="wp-readonly-badge"'));
    assert.ok(html.includes("Chỉ đọc"));
    assert.equal(html.includes("Chế độ tra cứu chỉ đọc theo dự án"), false);
    assert.ok(html.includes("Dự án Alpha"));
    assert.equal(html.includes("Dự án Khác"), false);
    assert.equal(html.includes("Phát hành bảng công"), false);
    assert.equal(html.includes("Từ chối lô"), false);
    assert.equal(html.includes("Chọn ứng viên"), false);
    assert.equal(html.includes("Quản trị Kỳ công"), false);
    assert.equal(html.includes("extracted_cccd_hash"), false);
  });

  it("wires workday-payroll nav entry, Project 360 quick-links, and enforces UI hygiene", () => {
    const entry = CURRENT_NAV_ENTRIES.find((e) => e.id === "workday-payroll");
    assert.ok(entry);
    assert.equal(entry.path, "/finance/workday-payroll");
    assert.equal(entry.group, "finance");

    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: entry.capability,
        actor: { capabilities: [], scopes: [], hasWorkdayPayrollAccess: true },
        viewport: "desktop",
        entryVisibleInViewport: true,
      }),
      true,
    );
    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: entry.capability,
        actor: { capabilities: [], scopes: [] },
        viewport: "desktop",
        entryVisibleInViewport: true,
      }),
      false,
    );
    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: entry.capability,
        actor: {
          capabilities: [],
          scopes: [],
          hasWorkdayPayrollAccess: true,
          partner_account: { partner_kind: "VENDOR", must_change_password: false },
        },
        viewport: "desktop",
        entryVisibleInViewport: true,
      }),
      false,
    );

    const workforceHtml = renderToStaticMarkup(
      React.createElement(ProjectHubWorkforceTab, {
        projectId: "PRJ_ALPHA",
        workforceSummary: {
          active_on_count: 10,
          pending_confirm_count: 1,
          unconfirmed_count: 0,
          off_count: 2,
          channel_split: { recruiter: 8, vendor: 2, collaborator: 0 },
          attendance_anomalies_breakdown: { missing_checkout: 0, late_checkin: 0 },
        },
      }),
    );
    assert.ok(workforceHtml.includes("/finance/workday-payroll?projectId=PRJ_ALPHA"));

    const financeHtml = renderToStaticMarkup(
      React.createElement(ProjectHubFinanceTab, {
        projectId: "PRJ_ALPHA",
        financeSummary: {
          total_payable_minor: "1000000",
          total_advance_minor: "0",
          net_balance_minor: "1000000",
          overdue_payable_minor: "0",
          overdue_entry_count: 0,
          due_today_payable_minor: "0",
          due_today_entry_count: 0,
          open_periods: [],
          salary_advance_summary: {
            open_count: 0,
            open_amount_vnd: "0",
            approved_count: 0,
            approved_amount_vnd: "0",
            pending_evidence_count: 0,
          },
        },
      }),
    );
    assert.ok(financeHtml.includes("/finance/workday-payroll?projectId=PRJ_ALPHA"));

    for (const relPath of [
      "./workday-payroll-ui-model.ts",
      "./workday-payroll-workspace.tsx",
      "./workday-payroll-upload-panel.tsx",
      "./workday-payroll-cycles-tab.tsx",
      "./workday-payroll-payslips-tab.tsx",
      "./workday-payroll-admin-tabs.tsx",
      "./workday-payroll-kpi-tab.tsx",
      "./workday-payroll.module.css",
    ]) {
      const src = readFileSync(new URL(relPath, import.meta.url), "utf8");
      for (const forbidden of [
        "localStorage",
        "sessionStorage",
        "window.confirm",
        "transition-all",
        "animate-spin",
        "animate-bounce",
        "animate-ping",
        "extracted_cccd_hash",
      ]) {
        assert.equal(src.includes(forbidden), false, `${relPath} contains ${forbidden}`);
      }
    }
  });
});

describe("Workday Payroll Phase 5 AI Match & KPI Đạt công Tab", () => {
  it("projects AI_SUGGESTED candidates, gates KPI tab for managers/QLDA, and formats SYSTEM_POOL", () => {
    const suggestions = extractAiMatchSuggestions({
      ai_match_candidates: [
        {
          worker_id: "55555555-5555-4555-8555-555555555555",
          worker_code: "HRP-W-009",
          full_name: "Nguyễn Văn Công",
          score: 88,
          reason: "Khớp tên không dấu + cùng đợt dự án Alpha",
        },
      ],
    });
    assert.equal(suggestions.length, 1);
    assert.equal(suggestions[0].worker_code, "HRP-W-009");
    assert.equal(suggestions[0].score, 88);

    const qldaAccess = makeSampleManagerAccess({
      can_manage_payroll: false,
      managed_project_ids: ["PRJ_ALPHA"],
      allowed_project_ids: ["PRJ_ALPHA"],
    });
    assert.equal(canViewWorkdayKpiTab(qldaAccess), true);
    assert.equal(
      getVisibleWorkdayTabs(qldaAccess).some((t) => t.id === "kpi-snapshots"),
      true,
    );

    const plainRecruiterAccess = makeSampleManagerAccess({
      can_manage_payroll: false,
      managed_project_ids: [],
      recruiter_project_ids: ["PRJ_ALPHA"],
      allowed_project_ids: ["PRJ_ALPHA"],
    });
    assert.equal(canViewWorkdayKpiTab(plainRecruiterAccess), false);

    assert.equal(
      formatKpiRecruiterLabel({
        snapshot_id: "s1",
        period_id: "p1",
        project_id: "PRJ_ALPHA",
        recruiter_app_user_id: null,
        recruiter_pool_code: "SYSTEM_POOL",
        department_id: null,
        policy_id: null,
        policy_version: 1,
        total_payroll_rows: 3,
        eligible_worker_count: 2,
        ineligible_worker_count: 1,
        unmatched_row_count: 0,
        total_workdays_sum: 72,
        eligible_workdays_sum: 52,
        total_hours_sum: 576,
        is_stale: false,
        computed_at: null,
      }),
      "Pool hệ thống (HR/MKT/CTV/Vendor)",
    );
  });

  it("renders Gợi ý ghép AI (Tầng 2) button and KPI Đạt công tab with separation notice, is_stale banner, department history & SYSTEM_POOL", () => {
    const uploadHtml = renderToStaticMarkup(
      React.createElement(WorkdayPayrollUploadPanel, {
        periods: makeSamplePeriods(),
        selectedPeriodId: "22222222-2222-4222-8222-222222222222",
        onSelectPeriodId: () => {},
        batches: [makeSampleBatch()],
        selectedBatch: makeSampleBatch(),
        onSelectBatchId: () => {},
        projects: [{ project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" }],
        users: [],
        onReloadBatchesAndAliases: async () => {},
      }),
    );
    assert.ok(uploadHtml.includes("Gợi ý ghép AI (Tầng 2)"));

    const kpiHtml = renderToStaticMarkup(
      React.createElement(WorkdayPayrollWorkspace, {
        access: makeSampleManagerAccess(),
        initialTab: "kpi-snapshots",
        initialPeriods: makeSamplePeriods(),
        initialKpiSnapshots: [
          {
            snapshot_id: "k1",
            period_id: "22222222-2222-4222-8222-222222222222",
            project_id: "PRJ_ALPHA",
            project_name: "Dự án Alpha",
            recruiter_app_user_id: "66666666-6666-4666-8666-666666666666",
            recruiter_name: "Nguyễn Tuyển Dụng",
            recruiter_pool_code: null,
            department_id: "dept-1",
            department_name: "Phòng Tuyển dụng Bắc (chốt 31/10)",
            policy_id: "pol-1",
            policy_version: 2,
            total_payroll_rows: 10,
            eligible_worker_count: 8,
            ineligible_worker_count: 2,
            unmatched_row_count: 0,
            total_workdays_sum: 240,
            eligible_workdays_sum: 208,
            total_hours_sum: 1920,
            is_stale: true,
            computed_at: "2026-12-15T07:00:00.000Z",
          },
          {
            snapshot_id: "k2",
            period_id: "22222222-2222-4222-8222-222222222222",
            project_id: "PRJ_ALPHA",
            project_name: "Dự án Alpha",
            recruiter_app_user_id: null,
            recruiter_name: null,
            recruiter_pool_code: "SYSTEM_POOL",
            department_id: null,
            department_name: null,
            policy_id: "pol-1",
            policy_version: 2,
            total_payroll_rows: 4,
            eligible_worker_count: 3,
            ineligible_worker_count: 1,
            unmatched_row_count: 0,
            total_workdays_sum: 90,
            eligible_workdays_sum: 78,
            total_hours_sum: 720,
            is_stale: false,
            computed_at: "2026-12-15T07:00:00.000Z",
          },
        ],
        projects: [{ project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" }],
      }),
    );

    assert.ok(kpiHtml.includes("KPI Đạt công thanh toán tính từ Bảng công đã phát hành"));
    assert.ok(kpiHtml.includes("Dữ liệu KPI đã cũ (Stale)"));
    assert.ok(kpiHtml.includes("Chốt lại KPI"));
    assert.ok(kpiHtml.includes("Phòng Tuyển dụng Bắc (chốt 31/10)"));
    assert.ok(kpiHtml.includes("Pool hệ thống (HR/MKT/CTV/Vendor)"));

    const displayNameSuggestions = extractAiMatchSuggestions({
      ai_match_candidates: [
        {
          worker_id: "55555555-5555-4555-8555-555555555559",
          display_name: "Trần Thị B",
          confidence: 0.91,
          reason: "Khớp tên không dấu",
        },
      ],
    });
    assert.equal(displayNameSuggestions.length, 1);
    assert.equal(displayNameSuggestions[0].full_name, "Trần Thị B");
    assert.equal(displayNameSuggestions[0].score, 0.91);

    const kpiTabSrc = readFileSync(
      new URL("./workday-payroll-kpi-tab.tsx", import.meta.url),
      "utf8",
    );
    assert.ok(kpiTabSrc.includes('sp.set("period_id"'));
    assert.ok(kpiTabSrc.includes('sp.set("project_id"'));
    assert.equal(kpiTabSrc.includes('sp.set("periodId"'), false);
    assert.equal(kpiTabSrc.includes('sp.set("projectId"'), false);
  });

  it("renders compact Borrowed CCCD badge keeping worker B real name primary without leaking CCCD hash", () => {
    const borrowedRow = makeSampleRow({
      row_index: 7,
      worker_name_raw: "Nguyễn Văn A (***1111)",
      worker_name_norm: "nguyen van a",
      resolved_worker_id: "55555555-5555-4555-8555-555555555599",
      resolved_worker_code: "HRP-W-B01",
      resolved_worker_name: "Trần Thị B",
      match_tier: "AUTO_DETERMINISTIC",
      match_score: 100,
      match_candidates_json: [
        {
          worker_id: "55555555-5555-4555-8555-555555555599",
          worker_code: "HRP-W-B01",
          score: 100,
          signals: ["NAME_EXACT", "BORROWED_ID_MATCH", "CCCD_HASH_MATCH", "PROJECT_EPISODE_MATCH"],
          masked_summary: "HRP-W-B01 · Trần Thị B · Mượn CCCD: Nguyễn Văn A (***1111)",
          is_borrowed_id: true,
          borrowed_holder_full_name: "Nguyễn Văn A",
          borrowed_holder_cccd_masked: "***1111",
        },
      ],
    });

    const info = extractRowBorrowedIdInfo(borrowedRow);
    assert.equal(info.isBorrowedId, true);
    assert.equal(info.holderFullName, "Nguyễn Văn A");
    assert.equal(info.holderCccdMasked, "***1111");
    assert.equal(info.badgeLabel, "Mượn CCCD: Nguyễn Văn A (***1111)");

    const display = sanitizeRowForDisplay(borrowedRow);
    assert.equal(display.workerDisplayName, "Trần Thị B");
    assert.equal(display.isBorrowedId, true);
    assert.equal(display.borrowedIdBadgeLabel, "Mượn CCCD: Nguyễn Văn A (***1111)");

    const rowsHtml = renderToStaticMarkup(
      React.createElement(WorkdayPayrollWorkspace, {
        access: makeSampleManagerAccess({ can_manage_payroll: false, can_read_all_projects: true }),
        initialTab: "rows",
        initialPeriods: makeSamplePeriods(),
        initialBatches: [makeSampleBatch({ status: "PUBLISHED" })],
        initialRows: [borrowedRow],
        initialRowsTotal: 1,
        projects: [{ project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" }],
      }),
    );
    assert.ok(rowsHtml.includes("Trần Thị B"));
    assert.ok(rowsHtml.includes("Mượn CCCD: Nguyễn Văn A (***1111)"));
    assert.ok(rowsHtml.includes('data-testid="wp-row-borrowed-id-badge-7"'));
    assert.equal(rowsHtml.includes("borrowed_reason"), false);
  });
});

describe("PR 1 Project-Scoped Accountant Upload & Project Cycles Matrix", () => {
  it("opens Upload & Preview strictly locked to manageable_project_ids for PROJECT_ACCOUNTANT and allows company-wide for Admin/Finance", () => {
    const accountantAccess = makeSampleManagerAccess({
      can_manage_payroll: false,
      can_manage_scoped_payroll: true,
      can_read_all_projects: false,
      is_project_scoped_readonly: false,
      accountant_project_ids: ["PRJ_ALPHA"],
      manageable_project_ids: ["PRJ_ALPHA"],
      allowed_project_ids: ["PRJ_ALPHA"],
    });
    assert.equal(canUploadWorkdayBatch(accountantAccess), true);
    assert.deepEqual(
      getVisibleWorkdayTabs(accountantAccess).map((t) => t.id),
      ["upload", "project-cycles", "weekly-payroll", "payslips", "rows"],
    );
    assert.equal(parseWorkdayTabParam(undefined, accountantAccess), "upload");
    assert.deepEqual(
      getManageableProjectOptionsForActor(
        [
          { project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" },
          { project_id: "PRJ_BETA", project_name: "Dự án Beta" },
        ],
        accountantAccess,
      ),
      [{ project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" }],
    );

    const accountantHtml = renderToStaticMarkup(
      React.createElement(WorkdayPayrollWorkspace, {
        access: accountantAccess,
        initialTab: "upload",
        initialPeriods: makeSamplePeriods(),
        initialBatches: [
          makeSampleBatch({
            scope_project_id: "PRJ_ALPHA",
            scope_project_name: "Dự án Alpha",
          }),
        ],
        projects: [
          { project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" },
          { project_id: "PRJ_BETA", project_name: "Dự án Beta" },
        ],
      }),
    );
    assert.ok(accountantHtml.includes('data-testid="wp-project-accountant-badge"'));
    assert.ok(accountantHtml.includes('data-testid="wp-upload-scope-project-select"'));
    assert.ok(accountantHtml.includes("Dự án Alpha (PRJ_ALPHA)"));
    assert.equal(accountantHtml.includes("Dự án Beta"), false);
    assert.equal(accountantHtml.includes("Tổng hợp toàn công ty"), false);
    assert.equal(accountantHtml.includes("Quản trị Kỳ công"), false);

    const globalHtml = renderToStaticMarkup(
      React.createElement(WorkdayPayrollWorkspace, {
        access: makeSampleManagerAccess(),
        initialTab: "upload",
        initialPeriods: makeSamplePeriods(),
        initialBatches: [makeSampleBatch()],
        projects: [
          { project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" },
          { project_id: "PRJ_BETA", project_name: "Dự án Beta" },
        ],
      }),
    );
    assert.ok(globalHtml.includes("Tổng hợp toàn công ty"));
    assert.ok(globalHtml.includes("Dự án Alpha (PRJ_ALPHA)"));
    assert.ok(globalHtml.includes("Dự án Beta (PRJ_BETA)"));
  });

  it("renders Tiến độ Công–Lương theo Dự án matrix with 4 deadline colors, confirmation stats, and Finalize button", () => {
    assert.equal(milestoneStatusBadgeMeta("DONE_ON_TIME").tone, "success");
    assert.equal(milestoneStatusBadgeMeta("DUE_SOON").tone, "warning");
    assert.equal(milestoneStatusBadgeMeta("OVERDUE").tone, "danger");
    assert.equal(cycleStatusBadgeMeta("WORKDAY_FINALIZED").tone, "info");

    const sampleCycles = [
      {
        cycle_id: "c1111111-1111-4111-8111-111111111111",
        period_id: "22222222-2222-4222-8222-222222222222",
        project_id: "PRJ_ALPHA",
        project_name: "Dự án Alpha",
        lifecycle_status: "ACTIVE",
        schedule: {
          workday_cutoff_day: 31,
          workday_check_window_days: 3,
          payroll_publish_day: 5,
          payroll_publish_month_offset: 1,
          payroll_payout_day: 10,
          payroll_payout_month_offset: 1,
        },
        cutoff_due_date: "2026-10-31",
        check_deadline_at: "2026-11-03T10:00:00.000Z",
        payslip_due_date: "2026-11-05",
        payout_due_date: "2026-11-10",
        assigned_accountant_user_id: "11111111-1111-4111-8111-111111111111",
        assigned_accountant_name: "Trần Kế Toán",
        cycle_status: "WORKDAY_CHECKING",
        workday_published_at: "2026-10-31T08:00:00.000Z",
        workday_finalized_at: null,
        payslip_published_at: null,
        payroll_paid_at: null,
        latest_workday_batch_id: "33333333-3333-4333-8333-333333333333",
        latest_workday_batch_revision: 1,
        latest_workday_batch_status: "PUBLISHED",
        latest_payslip_batch_id: null,
        confirmation_stats: {
          total_verified_rows: 10,
          confirmed_by_worker_count: 6,
          auto_confirmed_count: 0,
          disputed_count: 1,
          pending_count: 3,
        },
        milestone_statuses: {
          cutoff: "DONE_ON_TIME",
          check: "DUE_SOON",
          payslip: "UPCOMING",
          payout: "UPCOMING",
        },
        can_manage_project: true,
        can_finalize_workday: true,
      },
      {
        cycle_id: "c2222222-2222-4222-8222-222222222222",
        period_id: "22222222-2222-4222-8222-222222222222",
        project_id: "PRJ_BETA",
        project_name: "Dự án Beta",
        lifecycle_status: "ACTIVE",
        schedule: {
          workday_cutoff_day: 25,
          workday_check_window_days: 3,
          payroll_publish_day: 5,
          payroll_publish_month_offset: 1,
          payroll_payout_day: 10,
          payroll_payout_month_offset: 1,
        },
        cutoff_due_date: "2026-10-25",
        check_deadline_at: "2026-10-28T10:00:00.000Z",
        payslip_due_date: "2026-11-05",
        payout_due_date: "2026-11-10",
        assigned_accountant_user_id: null,
        assigned_accountant_name: null,
        cycle_status: "WORKDAY_FINALIZED",
        workday_published_at: "2026-10-26T08:00:00.000Z",
        workday_finalized_at: "2026-10-28T11:00:00.000Z",
        payslip_published_at: null,
        payroll_paid_at: null,
        latest_workday_batch_id: "33333333-3333-4333-8333-333333333334",
        latest_workday_batch_revision: 1,
        latest_workday_batch_status: "PUBLISHED",
        latest_payslip_batch_id: null,
        confirmation_stats: {
          total_verified_rows: 5,
          confirmed_by_worker_count: 3,
          auto_confirmed_count: 2,
          disputed_count: 0,
          pending_count: 0,
        },
        milestone_statuses: {
          cutoff: "DONE_LATE",
          check: "DONE_ON_TIME",
          payslip: "OVERDUE",
          payout: "UPCOMING",
        },
        can_manage_project: true,
        can_finalize_workday: false,
      },
    ];

    const summary = summarizeProjectCyclesMatrix(sampleCycles);
    assert.equal(summary.totalProjects, 2);
    assert.equal(summary.overdueCount, 1);
    assert.equal(summary.dueSoonCount, 1);
    assert.equal(summary.finalizedOrLaterCount, 1);
    assert.equal(summary.totalDisputedRows, 1);

    const cyclesHtml = renderToStaticMarkup(
      React.createElement(WorkdayPayrollWorkspace, {
        access: makeSampleManagerAccess(),
        initialTab: "project-cycles",
        initialPeriods: makeSamplePeriods(),
        initialProjectCycles: sampleCycles,
        projects: [
          { project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" },
          { project_id: "PRJ_BETA", project_name: "Dự án Beta" },
        ],
      }),
    );

    assert.ok(cyclesHtml.includes('data-testid="workday-project-cycles-tab"'));
    assert.ok(cyclesHtml.includes("Dự án Alpha"));
    assert.ok(cyclesHtml.includes("Trần Kế Toán"));
    assert.ok(cyclesHtml.includes("Đúng hạn"));
    assert.ok(cyclesHtml.includes("Sắp đến hạn"));
    assert.ok(cyclesHtml.includes("Trễ hạn"));
    assert.ok(cyclesHtml.includes("Đã xác nhận: 6/10"));
    assert.ok(cyclesHtml.includes("Đang khiếu nại: 1"));
    assert.ok(cyclesHtml.includes("Chưa bấm: 3"));
    assert.ok(cyclesHtml.includes('data-testid="wp-finalize-cycle-PRJ_ALPHA"'));
    assert.ok(cyclesHtml.includes("Chốt công sang làm lương"));
    assert.ok(cyclesHtml.includes('data-testid="wp-cycle-finalized-badge-PRJ_BETA"'));
    assert.ok(cyclesHtml.includes("Đã xác nhận: 5/5 (TĐ: 2)"));
  });
});

describe("PR 2 Payslips Tab (Advance Reconcile Red Warning & Strict #405 Disburser Gating)", () => {
  it("formats VND, flags advance mismatches, and gates Mark-Paid strictly for DISBURSING_ACCOUNTANT", () => {
    assert.equal(formatVndDecimalText("12500000"), "12.500.000\u00A0₫");
    assert.equal(formatVndDecimalText("-500000"), "-500.000\u00A0₫");
    assert.equal(isAdvanceReconcileMismatch("0"), false);
    assert.equal(isAdvanceReconcileMismatch("500000"), true);
    assert.equal(isAdvanceReconcileMismatch("-200000"), true);
    assert.equal(payslipBatchStatusBadgeMeta("PAID", false).tone, "success");
    assert.equal(payslipBatchStatusBadgeMeta("DRAFT", false).tone, "warning");
    assert.equal(
      buildPayslipTemplateDownloadUrl("p-1", "PRJ_ALPHA"),
      "/api/workday-payroll/payslips/template?period_id=p-1&project_id=PRJ_ALPHA",
    );

    const sampleBatch = {
      payslip_batch_id: "pb-1",
      period_id: "22222222-2222-4222-8222-222222222222",
      project_id: "PRJ_ALPHA",
      project_name: "Dự án Alpha",
      revision: 1,
      source_workday_batch_id: "33333333-3333-4333-8333-333333333333",
      status: "PUBLISHED",
      is_stale: false,
      file_name: "bang-luong-alpha-t10.xlsx",
      file_sha256: "sha1",
      file_size_bytes: 12000,
      summary_json: {
        total_rows: 1,
        matched_worker_count: 1,
        unmatched_worker_count: 0,
        advance_mismatch_count: 1,
        unpaid_advance_warning_count: 1,
        total_gross_vnd: "10000000",
        total_system_advance_vnd: "2000000",
        total_imported_advance_vnd: "1500000",
        total_other_deduction_vnd: "0",
        total_net_pay_vnd: "8500000",
      },
      uploaded_by_app_user_id: "u1",
      uploaded_by_name: "KT Dự án",
      published_by_app_user_id: "u1",
      published_by_name: "KT Dự án",
      published_at: "2026-11-05T08:00:00.000Z",
      paid_by_app_user_id: null,
      paid_by_name: null,
      paid_at: null,
      has_payment_evidence: false,
      payment_evidence_file_name: null,
      payment_evidence_mime_type: null,
      payment_evidence_byte_size: null,
      payment_note: null,
      rejected_by_app_user_id: null,
      rejected_at: null,
      rejection_reason: null,
      can_publish: false,
      can_reject: false,
      can_mark_paid: false,
      created_at: "2026-11-05T07:00:00.000Z",
      updated_at: "2026-11-05T08:00:00.000Z",
    };

    const sampleRow = {
      payslip_row_id: "pr-1",
      payslip_batch_id: "pb-1",
      period_id: "22222222-2222-4222-8222-222222222222",
      project_id: "PRJ_ALPHA",
      row_index: 1,
      source_workday_row_id: "wr-1",
      resolved_worker_id: "w-1",
      resolved_worker_code: "NV-001",
      resolved_worker_name: "Nguyễn Văn Lương",
      worker_code_raw: "NV-001",
      employee_code_raw: "NV-001",
      worker_name_raw: "Nguyễn Văn Lương",
      total_workdays: 26,
      base_salary_vnd: "7000000",
      overtime_salary_vnd: "2000000",
      allowance_bonus_vnd: "1000000",
      gross_income_vnd: "10000000",
      system_advance_deduction_vnd: "2000000",
      system_advance_disbursed_vnd: "1500000",
      system_advance_approved_unpaid_vnd: "500000",
      imported_advance_deduction_vnd: "1500000",
      advance_reconcile_diff_vnd: "-500000",
      other_deduction_vnd: "0",
      net_pay_vnd: "8500000",
      payment_status: "UNPAID",
      note_raw: null,
      is_stale: false,
      confirmation_state: null,
      worker_confirmed_at: null,
      dispute_request_id: null,
    };

    // 1. PROJECT_ACCOUNTANT sees export frame, red advance mismatch alerts, and NO Mark-Paid button when active disbursers exist
    const paAccess = makeSampleManagerAccess({
      can_manage_payroll: false,
      can_manage_scoped_payroll: true,
      can_read_all_projects: false,
      is_project_scoped_readonly: false,
      is_disbursing_accountant: false,
      has_active_disbursers: true,
      can_disburse_payslip: false,
      accountant_project_ids: ["PRJ_ALPHA"],
      manageable_project_ids: ["PRJ_ALPHA"],
      allowed_project_ids: ["PRJ_ALPHA"],
    });
    const paHtml = renderToStaticMarkup(
      React.createElement(WorkdayPayrollWorkspace, {
        access: paAccess,
        initialTab: "payslips",
        initialPeriods: makeSamplePeriods(),
        initialPayslipBatches: [sampleBatch],
        initialPayslipDetail: {
          batch: sampleBatch,
          period: makeSamplePeriods()[0],
          rows: [sampleRow],
        },
        projects: [{ project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" }],
      }),
    );
    assert.ok(paHtml.includes('data-testid="workday-payslips-tab"'));
    assert.ok(paHtml.includes('data-testid="wp-payslip-export-frame-link"'));
    assert.ok(paHtml.includes('data-testid="wp-payslip-advance-mismatch-banner"'));
    assert.ok(paHtml.includes('data-testid="wp-payslip-unpaid-advance-banner"'));
    assert.ok(paHtml.includes('data-testid="wp-payslip-diff-alert-1"'));
    assert.ok(paHtml.includes("Nguyễn Văn Lương"));
    assert.ok(paHtml.includes('data-testid="wp-payslip-disburser-gated-note"'));
    assert.equal(paHtml.includes('data-testid="wp-payslip-mark-paid-btn"'), false);

    // 2. DISBURSING_ACCOUNTANT sees payslips tab + Mark-Paid button & UNC evidence link
    const disburserAccess = makeSampleManagerAccess({
      can_manage_payroll: false,
      can_manage_scoped_payroll: false,
      can_read_all_projects: true,
      is_project_scoped_readonly: false,
      is_disbursing_accountant: true,
      has_active_disbursers: true,
      can_disburse_payslip: true,
      accountant_project_ids: [],
      manageable_project_ids: [],
      allowed_project_ids: ["PRJ_ALPHA"],
    });
    assert.equal(canViewWorkdayPayslipsTab(disburserAccess), true);
    assert.equal(parseWorkdayTabParam(undefined, disburserAccess), "payslips");

    const disburserBatch = {
      ...sampleBatch,
      can_mark_paid: true,
      has_payment_evidence: true,
    };
    const disburserHtml = renderToStaticMarkup(
      React.createElement(WorkdayPayrollWorkspace, {
        access: disburserAccess,
        initialTab: "payslips",
        initialPeriods: makeSamplePeriods(),
        initialPayslipBatches: [disburserBatch],
        initialPayslipDetail: {
          batch: disburserBatch,
          period: makeSamplePeriods()[0],
          rows: [sampleRow],
        },
        projects: [{ project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" }],
      }),
    );
    assert.ok(disburserHtml.includes('data-testid="wp-disbursing-accountant-badge"'));
    assert.ok(disburserHtml.includes('data-testid="wp-payslip-mark-paid-btn"'));
    assert.ok(disburserHtml.includes("Xác nhận chi lương (PAID) &amp; đính kèm UNC"));
    assert.ok(disburserHtml.includes('data-testid="wp-payslip-evidence-link"'));
    assert.equal(disburserHtml.includes('data-testid="wp-payslip-upload-btn"'), false);
  });
});
