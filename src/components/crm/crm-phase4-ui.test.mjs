import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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
    if (specifier === "react") {
      return {
        url: pathToFileURL(path.join(reactPkgDir, "index.js")).href,
        shortCircuit: true,
      };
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
      const target = resolveCandidatePath(
        path.join(repoRoot, "src", specifier.slice(2)),
      );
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
export function usePathname() { return "/crm/management"; }
export function useSearchParams() { return new URLSearchParams(globalThis.__CRM_TEST_SEARCH_PARAMS__ ?? ""); }`,
        shortCircuit: true,
      };
    }
    if (url === "mock:lucide-react") {
      return {
        format: "module",
        source: `import { createElement } from "react";
const makeIcon = (name) => function Icon(props) { return createElement("svg", { "data-icon": name, ...props }); };
const names = [
  "AlertCircle","AlertTriangle","ArrowLeft","ArrowRight","BarChart3","Bookmark","Bot","Calendar","CalendarCheck","CalendarClock","Check","CheckCircle2",
  "CheckSquare","ChevronDown","ChevronLeft","ChevronRight","ChevronUp","Clock","Copy","ExternalLink","Filter","Headset","Inbox","LayoutGrid","ListFilter","Lock","Megaphone","MessageSquare",
  "MessageSquarePlus","PenLine","Phone","Plug","Plus","RefreshCw","RotateCcw","Save","Search","Send",
  "ShieldAlert","ShieldCheck","Sparkles","Table2","Tag","Trash2","User","UserCheck","UserPlus","Users","X","XCircle"
];
const map = Object.fromEntries(names.map((n) => [n, makeIcon(n)]));
export const AlertCircle = map.AlertCircle;
export const AlertTriangle = map.AlertTriangle;
export const ArrowLeft = map.ArrowLeft;
export const ArrowRight = map.ArrowRight;
export const BarChart3 = map.BarChart3;
export const Bookmark = map.Bookmark;
export const Bot = map.Bot;
export const Calendar = map.Calendar;
export const CalendarCheck = map.CalendarCheck;
export const CalendarClock = map.CalendarClock;
export const Check = map.Check;
export const CheckCircle2 = map.CheckCircle2;
export const CheckSquare = map.CheckSquare;
export const ChevronDown = map.ChevronDown;
export const ChevronLeft = map.ChevronLeft;
export const ChevronRight = map.ChevronRight;
export const ChevronUp = map.ChevronUp;
export const Clock = map.Clock;
export const Copy = map.Copy;
export const ExternalLink = map.ExternalLink;
export const Filter = map.Filter;
export const Headset = map.Headset;
export const Inbox = map.Inbox;
export const LayoutGrid = map.LayoutGrid;
export const ListFilter = map.ListFilter;
export const Lock = map.Lock;
export const Megaphone = map.Megaphone;
export const MessageSquare = map.MessageSquare;
export const MessageSquarePlus = map.MessageSquarePlus;
export const PenLine = map.PenLine;
export const Phone = map.Phone;
export const Plug = map.Plug;
export const Plus = map.Plus;
export const RefreshCw = map.RefreshCw;
export const RotateCcw = map.RotateCcw;
export const Save = map.Save;
export const Search = map.Search;
export const Send = map.Send;
export const ShieldAlert = map.ShieldAlert;
export const ShieldCheck = map.ShieldCheck;
export const Sparkles = map.Sparkles;
export const Table2 = map.Table2;
export const Tag = map.Tag;
export const Trash2 = map.Trash2;
export const User = map.User;
export const UserCheck = map.UserCheck;
export const UserPlus = map.UserPlus;
export const Users = map.Users;
export const X = map.X;
export const XCircle = map.XCircle;`,
        shortCircuit: true,
      };
    }
    if (url === "mock:radix-ui") {
      return {
        format: "module",
        source: `import { createElement, Fragment } from "react";
export const Dialog = {
  Root: ({ open, children }) => (open ? createElement(Fragment, null, children) : null),
  Trigger: ({ children }) => createElement(Fragment, null, children),
  Portal: ({ children }) => createElement(Fragment, null, children),
  Overlay: (props) => createElement("div", props),
  Content: ({ children, ...props }) => createElement("div", { role: "dialog", ...props }, children),
  Title: (props) => createElement("h2", props),
  Description: (props) => createElement("p", props),
  Close: ({ children }) => createElement(Fragment, null, children),
};
export const Popover = {
  Root: ({ children }) => createElement(Fragment, null, children),
  Trigger: ({ children }) => createElement(Fragment, null, children),
  Portal: ({ children }) => createElement(Fragment, null, children),
  Content: ({
    children,
    side,
    sideOffset: _s,
    align,
    collisionPadding: _cp,
    avoidCollisions: _ac,
    onOpenAutoFocus: _oaf,
    onCloseAutoFocus: _caf,
    onEscapeKeyDown: _ekd,
    ...props
  }) => createElement("div", { "data-side": side, "data-align": align, ...props }, children),
};`,
        shortCircuit: true,
      };
    }
    if (url.endsWith(".module.css")) {
      return {
        format: "module",
        source: "export default new Proxy({}, { get: (_, prop) => String(prop) });",
        shortCircuit: true,
      };
    }
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      const sourceText = readFileSync(filePath, "utf8");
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

const ReactMod = await import("react");
const { createElement } = ReactMod.default ?? ReactMod;
const ReactDomServerMod = await import("react-dom/server");
const { renderToStaticMarkup } = ReactDomServerMod.default ?? ReactDomServerMod;

const { NotifyProvider } = await import("@/components/ui/notify-provider");
const {
  crmUiErrorMessage,
  formatCrmChatSenderVi,
  formatCrmIntakeStatusVi,
  formatCrmMatchNoteVi,
  getOffboardingOriginBadge,
} = await import("@/components/crm/crm-client-helpers");
const {
  CrmManagementWorkspace,
  QUEUE_PAGE_SIZE_OPTIONS,
  WEIGHTS_PAGE_SIZE,
  WEIGHTS_UNASSIGNED_DEPT_VALUE,
  buildCleanupStandardPoolBody,
  buildCommonPoolAssignLastProjectPmBody,
  buildCommonPoolAutoDispatchBody,
  buildMoveToStopCareBody,
  extractWeightDepartmentOptions,
  filterAndPaginateWeights,
  hasActiveQueueFilters,
  isOffboardingSubfilterDisabled,
  isWeightDraftDirty,
  normalizeQueuePageSize,
  parseAllocationWeightInput,
  parseMinOffDaysInput,
  resolveManagementVisibleTabs,
} = await import("@/components/crm/crm-management-workspace");
const {
  CrmProjectFilterCombobox,
  filterCrmProjectOptions,
  sortCrmProjectsVi,
} = await import("@/components/crm/crm-project-filter-combobox");
const { moveTypeaheadIndex, typeaheadKeyAction } = await import(
  "@/lib/direct-entry/typeahead"
);
const { CrmLeadDrawer } = await import("@/components/crm/crm-lead-drawer");
const { CrmNewLeadDrawer } = await import("@/components/crm/crm-new-lead-drawer");
const {
  CrmInboxWorkspace,
  crmInboxErrorMessage,
  formatPriorityCountdownBadge,
  formatReclaimReasonLabel,
} = await import("@/components/crm/crm-inbox-workspace");
const { CrmReEngagementWorkspace } = await import(
  "@/components/crm/crm-re-engagement-workspace"
);
const { CrmTodayWorkspace } = await import(
  "@/components/crm/crm-today-workspace"
);
const {
  CRM_LEADS_VIEW_STORAGE_KEY,
  CrmLeadsWorkspace,
  buildLeadsListQueryString,
  parseLeadsPoolBucketParam,
  readInitialLeadsFilters,
  readInitialLeadsViewMode,
} = await import("@/components/crm/crm-leads-workspace");
const { CrmDisputeDialog, disputeStatusBadge } = await import(
  "@/components/crm/crm-dispute-dialog"
);
const { CRM_KANBAN_STAGES, CRM_STAGE_LABELS, CrmQuickLogPopover } = await import(
  "@/components/crm/crm-quick-log-popover"
);

function renderWithNotify(element) {
  return renderToStaticMarkup(createElement(NotifyProvider, null, element));
}

const AGENT_A_ID = "10000000-0000-4000-8000-000000000001";
const AGENT_B_ID = "10000000-0000-4000-8000-000000000002";
const CYCLE_ID = "50000000-0000-4000-8000-000000000001";
const CONTACT_ID = "60000000-0000-4000-8000-000000000001";
const CONV_ID = "40000000-0000-4000-8000-000000000001";

const SAMPLE_WEIGHTS_ITEMS = [
  {
    app_user_id: AGENT_A_ID,
    employee_code: "HRP001",
    display_name: "Nguyễn Thị Hoa",
    department_name: "Phòng Tuyển dụng MKT",
    allocation_weight: 1.5,
    auto_dispatch_enabled: true,
    max_open_assigned: 40,
    weight_source: "MANUAL_BOD",
    note: null,
    version: 2,
    open_assigned_count: 14,
    overdue_open_count: 2,
    assigned_last_7d_count: 30,
    converted_last_7d_count: 9,
  },
  {
    app_user_id: AGENT_B_ID,
    employee_code: "HRP002",
    display_name: "Trần Văn Nam",
    department_name: "Phòng Dự án Bắc Ninh",
    allocation_weight: 1,
    auto_dispatch_enabled: true,
    max_open_assigned: null,
    weight_source: "MANUAL_BOD",
    note: null,
    version: 0,
    open_assigned_count: 8,
    overdue_open_count: 0,
    assigned_last_7d_count: 18,
    converted_last_7d_count: 5,
  },
];

const SAMPLE_POLICY = {
  policy_key: "DEFAULT",
  lead_protection_window_days: 14,
  appointment_protection_grace_days: 3,
  handoff_auto_match_days: 7,
  unworked_reclaim_hours: 24,
  default_offboarding_cooldown_days: 30,
  recare_cooldown_after_closed_cycle_days: 30,
  excluded_leave_reason_keywords: ["sa thải", "kỷ luật"],
  allow_agent_self_claim_queue: true,
  auto_assign_offboarding_to_recruiter: true,
  recruiter_offboarding_priority_days: 7,
  auto_assign_web_lead_to_pm: true,
  web_lead_pm_priority_days: 3,
  auto_weighted_dispatch_enabled: true,
  auto_assign_vendor_offboarding_to_pm: true,
  vendor_offboarding_pm_priority_days: 7,
  vendor_offboarding_pm_daily_cap: 15,
  version: 5,
  updated_by_app_user_id: null,
  updated_at: "2026-12-10T02:00:00.000Z",
};

const SAMPLE_CATALOGS = {
  projects: [
    { project_id: "prj-a", display_name: "Dự án Luxshare Bắc Giang" },
    { project_id: "prj-b", display_name: "Dự án Goertek Bắc Ninh" },
    { project_id: "prj-c", display_name: "Dự án Samsung Thái Nguyên" },
  ],
  industrial_parks: [
    { industrial_park_id: "ip-1", display_name: "KCN Vân Trung", province_id: "p-1" },
  ],
  active_campaigns: [],
  crm_assignees: [
    { app_user_id: AGENT_A_ID, display_name: "Nguyễn Thị Hoa" },
    { app_user_id: AGENT_B_ID, display_name: "Trần Văn Nam" },
  ],
  tags: [],
};

describe("CRM Phase 4 UI — Dispatch Weights, Policy, Priority & Release", () => {
  it("grants CRM_BOD_VIEWER-only access to analytics & weights (0-PII, editable) while hiding PII tabs", () => {
    const bodAccess = {
      canAccess: true,
      canOperateLeads: false,
      canManageCrm: false,
      canViewBodAnalytics: true,
    };

    const tabs = resolveManagementVisibleTabs(bodAccess);
    assert.deepEqual(
      tabs.map((t) => t.key),
      ["weights", "analytics"],
    );
    assert.deepEqual(
      tabs.map((t) => t.label),
      ["Trọng số chia Lead", "Báo cáo hiệu suất"],
    );

    const html = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: bodAccess,
        initialTab: "weights",
        initialWeightsData: {
          items: SAMPLE_WEIGHTS_ITEMS,
          can_edit_weights: true,
          auto_weighted_dispatch_enabled: true,
        },
      }),
    );

    // BoD sees ONLY weights & analytics tabs (no "0-PII" in tab labels); queue/reconcile/settings/campaigns are hidden
    assert.match(html, /data-testid="crm-tab-weights"/);
    assert.match(html, /data-testid="crm-tab-analytics"/);
    assert.doesNotMatch(html, /data-testid="crm-tab-queue"/);
    assert.doesNotMatch(html, /data-testid="crm-tab-reconcile"/);
    assert.doesNotMatch(html, /data-testid="crm-tab-settings"/);
    assert.doesNotMatch(html, /data-testid="crm-tab-campaigns"/);
    assert.doesNotMatch(html, /0-PII/);

    // Weights panel renders strictly internal 0-PII 8-column compact table (with Telesale toggle) and editable controls
    assert.match(html, /data-testid="crm-weights-panel"/);
    assert.match(html, /Nhân viên · Mã NV · Phòng ban/);
    assert.match(html, /<th[^>]*>Telesale<\/th>/);
    assert.match(html, /Trọng số \(0–10\)/);
    assert.match(html, /Nhận tự động/);
    assert.match(html, /Giới hạn mở/);
    assert.match(html, /Đang giữ \/ Quá hạn/);
    assert.match(html, /7 ngày \(Chia \/ Chốt\)/);
    assert.match(html, /<th[^>]*>Lưu<\/th>/);
    const weightHeaders = html.match(/<th\b[^>]*>/g) ?? [];
    assert.equal(weightHeaders.length, 8, "Weights table must have exactly 8 compact columns (including Telesale)");
    assert.match(html, /HRP001/);
    assert.match(html, /Nguyễn Thị Hoa/);
    assert.match(html, /Phòng Tuyển dụng MKT/);
    // BoD Viewer cannot toggle Telesale (can_manage_telesale = false)
    const telesaleBodCheckbox = html.match(
      new RegExp(`<input[^>]*data-testid="crm-weight-telesale-${AGENT_A_ID}"[^>]*>`),
    );
    assert.ok(telesaleBodCheckbox, "Telesale toggle must render");
    assert.match(telesaleBodCheckbox[0], /\bdisabled\b/, "BoD Viewer must not toggle Telesale");

    // Editable inputs & save buttons exist and are NOT disabled (clean row starts with outline variant)
    const inputTagMatch = html.match(
      new RegExp(`<input[^>]*data-testid="crm-weight-input-${AGENT_A_ID}"[^>]*>`),
    );
    assert.ok(inputTagMatch, "weight input for Agent A should exist");
    assert.doesNotMatch(inputTagMatch[0], /\bdisabled\b/);
    const saveBtnMatch = html.match(
      new RegExp(`<button[^>]*data-testid="crm-weight-save-${AGENT_A_ID}"[^>]*>`),
    );
    assert.ok(saveBtnMatch, "save button for Agent A should exist");
    assert.match(saveBtnMatch[0], /data-dirty="false"/);
    assert.doesNotMatch(saveBtnMatch[0], /\bbg-primary\b/);
    assert.doesNotMatch(html, /data-testid="crm-weights-readonly-banner"/);

    // Strict 0-PII: no applicant phone/CCCD column or PII endpoints in page route
    assert.doesNotMatch(html, /Số điện thoại/);
    assert.doesNotMatch(html, /CCCD/);

    const pageSrc = readRel("src/app/crm/management/page.tsx");
    assert.match(pageSrc, /title:\s*"Quản lý CRM"/);
    assert.match(pageSrc, /"weights"/);
    assert.doesNotMatch(pageSrc, /"campaigns"/);
    assert.match(pageSrc, /requestedTab === "weights" \? "weights" : "analytics"/);
    assert.match(pageSrc, /else if \(requestedTab === "weights"\)/);
    assert.match(pageSrc, /focusWeights = true/);

    // Weight input validation rejects empty/blank strings instead of coercing to 0
    assert.equal(parseAllocationWeightInput(""), null);
    assert.equal(parseAllocationWeightInput("   "), null);
    assert.equal(parseAllocationWeightInput("-0.5"), null);
    assert.equal(parseAllocationWeightInput("10.01"), null);
    assert.equal(parseAllocationWeightInput("abc"), null);
    assert.equal(parseAllocationWeightInput("0"), 0);
    assert.equal(parseAllocationWeightInput("1.5"), 1.5);
    assert.equal(parseAllocationWeightInput(" 2.345 "), 2.35);
    assert.equal(parseAllocationWeightInput("10"), 10);
  });

  it("renders CRM_MANAGER weights tab in strict read-only mode (can_edit_weights = false)", () => {
    const managerAccess = {
      canAccess: true,
      canOperateLeads: true,
      canManageCrm: true,
      canViewBodAnalytics: true,
    };

    const html = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "weights",
        initialWeightsData: {
          items: SAMPLE_WEIGHTS_ITEMS,
          can_edit_weights: false,
          auto_weighted_dispatch_enabled: false,
        },
      }),
    );

    assert.match(html, /data-testid="crm-weights-panel"/);
    assert.match(html, /data-testid="crm-weights-readonly-banner"/);
    assert.match(html, /Chỉ xem/);

    const inputTagMatch = html.match(
      new RegExp(`<input[^>]*data-testid="crm-weight-input-${AGENT_A_ID}"[^>]*>`),
    );
    assert.ok(inputTagMatch, "weight input for Agent A should render");
    assert.match(inputTagMatch[0], /\bdisabled\b/);
    assert.doesNotMatch(
      html,
      new RegExp(`data-testid="crm-weight-save-${AGENT_A_ID}"`),
    );
  });

  it("renders all 5 new Phase 4 policy fields in Settings tab (editable for Admin, disabled for Manager)", () => {
    const managerAccess = {
      canAccess: true,
      canOperateLeads: true,
      canManageCrm: true,
      canViewBodAnalytics: true,
    };

    const adminHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "settings",
        initialPolicyData: SAMPLE_POLICY,
        initialFullAccess: {
          can_access: true,
          is_full_admin: false,
          roles: ["CRM_ADMIN"],
          can_operate_leads: true,
          can_self_claim_queue: true,
          can_manage_crm: true,
          can_admin_crm: true,
          can_view_bod_analytics: true,
          actor_person_id: null,
        },
      }),
    );

    assert.match(adminHtml, /data-testid="crm-policy-auto-offboarding"/);
    assert.match(adminHtml, /Tự giao NLĐ .* \/ CTV nghỉ việc cho Người tuyển gốc/);
    assert.match(adminHtml, /data-testid="crm-policy-x1-days"/);
    assert.match(adminHtml, /data-testid="crm-policy-auto-web-pm"/);
    assert.match(adminHtml, /Tự giao đơn ứng tuyển Web cho QLDA dự án/);
    assert.match(adminHtml, /data-testid="crm-policy-x2-days"/);
    assert.match(adminHtml, /data-testid="crm-policy-auto-ads-telesale"/);
    assert.match(adminHtml, /Tự động giao Lead Quảng cáo \(Zalo OA \/ Fanpage\) cho đội Telesale/);
    assert.match(adminHtml, /data-testid="crm-policy-auto-weighted"/);
    assert.match(
      adminHtml,
      /Tự động chia tiếp Lead rơi về Kho chung cho đội Telesale theo Trọng số/,
    );
    assert.match(adminHtml, /data-testid="crm-policy-vendor-pool-note"/);
    assert.match(adminHtml, /data-testid="crm-policy-advanced-section"/);
    // Retired controls: default excluded leave-reason keywords & obsolete Vendor PM auto-assign (X3)
    assert.doesNotMatch(adminHtml, /Từ khóa loại trừ lý do nghỉ việc mặc định/);
    assert.doesNotMatch(adminHtml, /data-testid="crm-policy-auto-vendor-pm"/);
    assert.doesNotMatch(adminHtml, /data-testid="crm-policy-x3-days"/);
    assert.doesNotMatch(adminHtml, /data-testid="crm-policy-x3-daily-cap"/);

    const x1Admin = adminHtml.match(/<input[^>]*data-testid="crm-policy-x1-days"[^>]*>/);
    assert.ok(x1Admin);
    assert.doesNotMatch(x1Admin[0], /\bdisabled\b/);
    assert.match(x1Admin[0], /value="7"/);

    const x2Admin = adminHtml.match(/<input[^>]*data-testid="crm-policy-x2-days"[^>]*>/);
    assert.ok(x2Admin);
    assert.doesNotMatch(x2Admin[0], /\bdisabled\b/);
    assert.match(x2Admin[0], /value="3"/);

    // Non-admin manager sees disabled inputs
    const managerHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "settings",
        initialPolicyData: SAMPLE_POLICY,
        initialFullAccess: {
          can_access: true,
          is_full_admin: false,
          roles: ["CRM_MANAGER"],
          can_operate_leads: true,
          can_self_claim_queue: true,
          can_manage_crm: true,
          can_admin_crm: false,
          can_view_bod_analytics: true,
          actor_person_id: null,
        },
      }),
    );
    const x1Manager = managerHtml.match(/<input[^>]*data-testid="crm-policy-x1-days"[^>]*>/);
    assert.ok(x1Manager);
    assert.match(x1Manager[0], /\bdisabled\b/);
    const x2Manager = managerHtml.match(/<input[^>]*data-testid="crm-policy-x2-days"[^>]*>/);
    assert.ok(x2Manager);
    assert.match(x2Manager[0], /\bdisabled\b/);

    // Verify PATCH payload includes all backend policy fields & forces excluded keywords [] + vendor PM auto false
    const mgmtSrc = readRel("src/components/crm/crm-management-workspace.tsx");
    assert.match(mgmtSrc, /excluded_leave_reason_keywords:\s*\[\]/);
    assert.match(mgmtSrc, /auto_assign_offboarding_to_recruiter:/);
    assert.match(mgmtSrc, /recruiter_offboarding_priority_days:/);
    assert.match(mgmtSrc, /auto_assign_web_lead_to_pm:/);
    assert.match(mgmtSrc, /web_lead_pm_priority_days:/);
    assert.match(mgmtSrc, /auto_assign_vendor_offboarding_to_pm:\s*false/);
    assert.match(mgmtSrc, /vendor_offboarding_pm_priority_days:/);
    assert.match(mgmtSrc, /vendor_offboarding_pm_daily_cap:/);
    assert.match(mgmtSrc, /auto_weighted_dispatch_enabled:/);
  });

  it("renders Queue tab Chia tự động theo Trọng số (default 20, 1..200) forwarding all active Kho Lead chung filters to AUTO_DISPATCH_WEIGHTED", () => {
    const html = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialTab: "queue",
        initialQueueItems: [],
      }),
    );

    assert.match(html, /data-testid="crm-auto-dispatch-weighted-btn"/);
    assert.match(html, /Chia cho đội Telesale/);
    assert.doesNotMatch(html, /data-testid="crm-cleanup-standard-btn"/);
    assert.doesNotMatch(html, /data-testid="crm-assign-last-project-pm-btn"/);
    assert.doesNotMatch(html, /data-testid="crm-pool-bulk-assign-last-project-pm-btn"/);
    const countInput = html.match(
      /<input[^>]*data-testid="crm-auto-dispatch-count-input"[^>]*>/,
    );
    assert.ok(countInput, "Expected auto-dispatch count input");
    assert.match(countInput[0], /value="20"/);
    assert.match(countInput[0], /min="1"/);
    assert.match(countInput[0], /max="200"/);

    assert.equal(parseMinOffDaysInput(""), null);
    assert.equal(parseMinOffDaysInput("0"), 0);
    assert.equal(parseMinOffDaysInput("365"), 365);
    assert.equal(parseMinOffDaysInput("366"), "invalid");
    assert.equal(parseMinOffDaysInput("-1"), "invalid");

    const payload = buildCommonPoolAutoDispatchBody({
      filters: {
        source_channel: "OFFBOARDING",
        offboarding_origin_kind: "VENDOR",
        project_id: "prj-a",
        industrial_park_id: "ip-1",
        min_off_days: "30",
        only_with_phone: true,
        search: "Thành Công",
      },
      claimCount: 25,
      selectedCycleIds: [],
      idempotencyKey: "autodispatch_test_1",
    });
    assert.deepEqual(payload, {
      action: "AUTO_DISPATCH_WEIGHTED",
      care_cycle_ids: null,
      claim_count: 25,
      pool_bucket: "GENERAL",
      source_channel: "OFFBOARDING",
      offboarding_origin_kind: "VENDOR",
      project_id: "prj-a",
      industrial_park_id: "ip-1",
      min_off_days: 30,
      only_with_phone: true,
      search: "Thành Công",
      idempotency_key: "autodispatch_test_1",
    });

    const lastPmPayload = buildCommonPoolAssignLastProjectPmBody({
      filters: {
        source_channel: "OFFBOARDING",
        offboarding_origin_kind: "VENDOR",
        project_id: "prj-a",
        industrial_park_id: "ip-1",
        min_off_days: "30",
        only_with_phone: true,
        search: "Thành Công",
      },
      claimCount: 25,
      selectedCycleIds: [],
      idempotencyKey: "assign_last_pm_test_1",
    });
    assert.deepEqual(lastPmPayload, {
      action: "ASSIGN_TO_LAST_PROJECT_PM",
      care_cycle_ids: null,
      claim_count: 25,
      pool_bucket: "GENERAL",
      source_channel: "OFFBOARDING",
      offboarding_origin_kind: "VENDOR",
      project_id: "prj-a",
      industrial_park_id: "ip-1",
      min_off_days: 30,
      only_with_phone: true,
      search: "Thành Công",
      idempotency_key: "assign_last_pm_test_1",
    });

    const lastPmSelectedPayload = buildCommonPoolAssignLastProjectPmBody({
      filters: {
        source_channel: "",
        offboarding_origin_kind: "",
        project_id: "",
        industrial_park_id: "",
        min_off_days: "",
        only_with_phone: true,
        search: "",
      },
      claimCount: 20,
      selectedCycleIds: [CYCLE_ID],
      idempotencyKey: "assign_last_pm_test_2",
    });
    assert.deepEqual(lastPmSelectedPayload.care_cycle_ids, [CYCLE_ID]);
    assert.equal(lastPmSelectedPayload.action, "ASSIGN_TO_LAST_PROJECT_PM");

    const mgmtSrc = readRel("src/components/crm/crm-management-workspace.tsx");
    assert.match(mgmtSrc, /action:\s*"AUTO_DISPATCH_WEIGHTED"/);
    assert.match(mgmtSrc, /action:\s*"ASSIGN_TO_LAST_PROJECT_PM"/);
    assert.match(mgmtSrc, /skipped_no_pm_count/);
    assert.match(mgmtSrc, /dispatched_count/);
    assert.match(mgmtSrc, /skipped_count/);
  });

  it("formats priority countdown badge, reclaim reasons, and CRM_SELF_RECLAIM_FORBIDDEN Vietnamese error", () => {
    const nowMs = Date.parse("2026-12-10T02:00:00.000Z");

    const recBadge = formatPriorityCountdownBadge(
      {
        assignment_origin: "PRIORITY_OFFBOARDING_RECRUITER",
        priority_reclaim_due_at: "2026-12-13T08:00:00.000Z",
      },
      nowMs,
    );
    assert.ok(recBadge);
    assert.equal(recBadge.tone, "info");
    assert.equal(recBadge.label, "Ưu tiên Người tuyển gốc · còn 3 ngày 6 giờ");

    const pmBadge = formatPriorityCountdownBadge(
      {
        assignment_origin: "PRIORITY_WEB_PROJECT_PM",
        priority_reclaim_due_at: "2026-12-10T14:00:00.000Z",
      },
      nowMs,
    );
    assert.ok(pmBadge);
    assert.equal(pmBadge.tone, "warning");
    assert.equal(pmBadge.label, "Ưu tiên QLDA dự án · còn 12 giờ");

    const expiredBadge = formatPriorityCountdownBadge(
      {
        assignment_origin: "PRIORITY_WEB_PROJECT_PM",
        priority_reclaim_due_at: "2026-12-09T02:00:00.000Z",
      },
      nowMs,
    );
    assert.ok(expiredBadge);
    assert.equal(expiredBadge.tone, "danger");
    assert.match(expiredBadge.label, /Ưu tiên QLDA dự án · Quá hạn ưu tiên/);

    const vendorPmBadge = formatPriorityCountdownBadge(
      {
        assignment_origin: "PRIORITY_OFFBOARDING_VENDOR_PM",
        priority_reclaim_due_at: "2026-12-17T02:00:00.000Z",
      },
      nowMs,
    );
    assert.ok(vendorPmBadge);
    assert.equal(vendorPmBadge.tone, "info");
    assert.equal(
      vendorPmBadge.label,
      "Ưu tiên QLDA dự án gần nhất (NLĐ Vendor nghỉ) · còn 7 ngày",
    );

    assert.equal(formatPriorityCountdownBadge({ priority_reclaim_due_at: null }, nowMs), null);

    assert.match(
      formatReclaimReasonLabel("PRIORITY_WINDOW_EXPIRED:PRIORITY_OFFBOARDING_RECRUITER") ?? "",
      /Hết hạn ưu tiên Người tuyển gốc \(tự động chuyển về Kho chung\)/,
    );
    assert.match(
      formatReclaimReasonLabel("RECLAIMED_TO_VENDOR_POOL") ?? "",
      /Thu hồi NLĐ Vendor.*Kho Vendor/,
    );
    assert.match(
      formatReclaimReasonLabel("PRIORITY_WINDOW_EXPIRED:PRIORITY_WEB_PROJECT_PM") ?? "",
      /Hết hạn ưu tiên QLDA dự án/,
    );
    assert.match(
      formatReclaimReasonLabel("PRIORITY_WINDOW_EXPIRED:PRIORITY_OFFBOARDING_VENDOR_PM") ?? "",
      /Hết hạn ưu tiên QLDA dự án gần nhất \(NLĐ Vendor nghỉ/,
    );
    assert.equal(
      formatReclaimReasonLabel("Ứng viên đổi ý sang dự án Bắc Ninh"),
      "Ứng viên đổi ý sang dự án Bắc Ninh",
    );

    assert.match(
      crmUiErrorMessage("CRM_SELF_RECLAIM_FORBIDDEN"),
      /Kho chung.*không thể tự nhận lại/,
    );
    assert.match(
      crmInboxErrorMessage("CRM_SELF_RECLAIM_FORBIDDEN"),
      /Kho chung.*không thể tự nhận lại/,
    );
  });

  it("renders CrmLeadDrawer & CrmInboxWorkspace Col 3 with priority badge, reclaim banner, release flow, and unrestricted project dropdowns", () => {
    const sampleDetail = {
      cycle: {
        care_cycle_id: CYCLE_ID,
        contact_id: CONTACT_ID,
        queue_state: "ASSIGNED",
        stage: "CONTACTING",
        phone_masked: false,
        tags: [],
        assigned_app_user_id: AGENT_A_ID,
        assigned_display_name: "Nguyễn Thị Hoa",
        assigned_person_id: null,
        assigned_at: "2026-12-10T01:00:00.000Z",
        assignment_origin: "PRIORITY_OFFBOARDING_RECRUITER",
        priority_reclaim_due_at: "2099-12-15T02:00:00.000Z",
        previous_assigned_app_user_id: AGENT_B_ID,
        previous_assigned_display_name: "Trần Văn Nam",
        last_reclaim_reason: "Ứng viên muốn chuyển sang KCN Bắc Ninh",
        reclaimed_to_pool_count: 1,
        first_attempt_at: null,
        last_attempt_at: null,
        last_meaningful_touch_at: null,
        last_outcome_code: null,
        next_action_due_at: null,
        latest_source_channel: "OFFBOARDING",
        latest_source_at: "2026-12-10T00:00:00.000Z",
        target_project_id: "prj-a",
        target_project_name: "Dự án Luxshare Bắc Giang",
        target_industrial_park_id: "ip-1",
        target_industrial_park_name: "KCN Vân Trung",
        target_brief_id: null,
        has_new_inbound_touch: false,
        reapplied_after_dnc: false,
        close_reason_code: null,
        close_note: null,
        closed_at: null,
        version: 2,
        created_at: "2026-12-10T00:00:00.000Z",
        updated_at: "2026-12-10T01:00:00.000Z",
      },
      protection_expires_at: "2099-12-24T01:00:00.000Z",
      contact: {
        contact_id: CONTACT_ID,
        full_name: "Lê Minh Hoàng",
        birth_year: 1998,
        gender: "Nam",
        desired_province_id: null,
        desired_industrial_park_id: "ip-1",
        desired_project_id: "prj-a",
        area_text: "Bắc Giang",
        demand_note: null,
        do_not_contact: false,
        dnc_reason: null,
        dnc_marked_at: null,
        worker_id: null,
        worker_code: null,
        version: 1,
      },
      phones: [
        {
          contact_phone_id: "ph-1",
          phone_normalized: "0912345678",
          is_primary: true,
          is_shared_phone: false,
          active: true,
        },
      ],
      lead_sources: [],
      attempts: [],
      appointments: [],
      conversions: [],
    };

    const drawerHtml = renderWithNotify(
      createElement(CrmLeadDrawer, {
        careCycleId: CYCLE_ID,
        catalogs: SAMPLE_CATALOGS,
        access: {
          can_access: true,
          is_full_admin: false,
          roles: ["CRM_AGENT"],
          can_operate_leads: true,
          can_self_claim_queue: true,
          can_manage_crm: false,
          can_admin_crm: false,
          can_view_bod_analytics: false,
          actor_person_id: null,
        },
        initialDetail: sampleDetail,
        initialReleaseOpen: true,
        onClose() {},
        onMutated() {},
      }),
    );

    assert.match(drawerHtml, /data-testid="crm-priority-badge"/);
    assert.match(drawerHtml, /Ưu tiên Người tuyển gốc · còn/);
    assert.match(drawerHtml, /data-testid="crm-reclaim-reason-banner"/);
    assert.match(drawerHtml, /Người phụ trách trước đó:.*Trần Văn Nam/);
    assert.match(drawerHtml, /Ứng viên muốn chuyển sang KCN Bắc Ninh/);
    assert.match(drawerHtml, /data-testid="crm-release-to-queue-btn"/);
    assert.match(drawerHtml, /Trả về Kho chung/);
    assert.match(drawerHtml, /data-testid="crm-release-reason-input"/);
    assert.match(drawerHtml, /minLength="3"/i);
    assert.match(drawerHtml, /data-testid="crm-release-confirm-btn"/);

    // Cross-project recruitment invariant: ALL projects appear unrestricted
    assert.match(drawerHtml, /Dự án Luxshare Bắc Giang/);
    assert.match(drawerHtml, /Dự án Goertek Bắc Ninh/);
    assert.match(drawerHtml, /Dự án Samsung Thái Nguyên/);

    // QUEUED cycle must NOT show Release to Queue button
    const queuedDrawerHtml = renderWithNotify(
      createElement(CrmLeadDrawer, {
        careCycleId: CYCLE_ID,
        catalogs: SAMPLE_CATALOGS,
        access: null,
        initialDetail: {
          ...sampleDetail,
          cycle: {
            ...sampleDetail.cycle,
            queue_state: "QUEUED",
            priority_reclaim_due_at: null,
          },
        },
        onClose() {},
        onMutated() {},
      }),
    );
    assert.doesNotMatch(queuedDrawerHtml, /data-testid="crm-release-to-queue-btn"/);
    assert.doesNotMatch(queuedDrawerHtml, /data-testid="crm-priority-badge"/);

    // CrmInboxWorkspace Col 3 check
    const inboxHtml = renderWithNotify(
      createElement(CrmInboxWorkspace, {
        initialAccess: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: false,
          canViewBodAnalytics: false,
        },
        initialConversations: [],
        initialThread: {
          conversation: {
            conversation_id: CONV_ID,
            channel_account_id: "70000000-0000-4000-8000-000000000001",
            channel_kind: "ZALO_OA",
            channel_display_name: "HRPartner Zalo OA",
            external_account_id: "oa_999",
            oa_public_url: null,
            has_zns_template: true,
            external_user_id: "zalo_u_1",
            external_display_name: "Lê Minh Hoàng",
            external_avatar_url: null,
            contact_id: CONTACT_ID,
            care_cycle_id: CYCLE_ID,
            has_phone: true,
            inbound_turn_count: 1,
            needs_human_attention: false,
            handover_mode: "HUMAN_TALKING",
            effective_handover_mode: "HUMAN_TALKING",
            human_active_until: "2099-12-10T03:00:00.000Z",
            window_free_until: "2099-12-12T02:00:00.000Z",
            window_api_until: "2099-12-17T02:00:00.000Z",
            unread_count: 0,
            last_customer_message_at: "2026-12-10T02:00:00.000Z",
            last_outbound_at: null,
            first_agent_reply_at: null,
            waiting_agent_reply_since: null,
            last_message_preview: "Em xin tư vấn ạ",
            last_message_at: "2026-12-10T02:00:00.000Z",
            version: 1,
          },
          messages: [],
          contact: {
            contact_id: CONTACT_ID,
            full_name: "Lê Minh Hoàng",
            desired_project_id: "prj-a",
            desired_industrial_park_id: "ip-1",
            do_not_contact: false,
            worker_id: null,
            phones: [],
            primary_phone: "0912345678",
          },
          cycle: {
            care_cycle_id: CYCLE_ID,
            queue_state: "ASSIGNED",
            stage: "CONTACTING",
            assigned_app_user_id: AGENT_A_ID,
            assigned_display_name: "Nguyễn Thị Hoa",
            assignment_origin: "PRIORITY_WEB_PROJECT_PM",
            priority_reclaim_due_at: "2099-12-15T02:00:00.000Z",
            previous_assigned_app_user_id: AGENT_B_ID,
            last_reclaim_reason: "PRIORITY_WINDOW_EXPIRED:PRIORITY_WEB_PROJECT_PM",
            reclaimed_to_pool_count: 2,
            target_project_id: "prj-a",
            target_project_name: "Dự án Luxshare Bắc Giang",
            next_action_due_at: null,
            has_new_inbound_touch: false,
            version: 2,
            tags: [],
          },
          free_window_open: true,
          api_window_open: true,
          human_active: true,
          sla_breached: false,
          phone_masked: false,
        },
        initialReleaseOpen: true,
        initialCatalogs: SAMPLE_CATALOGS,
        initialFullAccess: null,
      }),
    );

    assert.match(inboxHtml, /data-testid="crm-priority-badge"/);
    assert.match(inboxHtml, /Ưu tiên QLDA dự án · còn/);
    assert.match(inboxHtml, /data-testid="crm-reclaim-reason-banner"/);
    assert.match(inboxHtml, /Hết hạn ưu tiên QLDA dự án/);
    assert.match(inboxHtml, /\(2 lần\)/);
    assert.match(inboxHtml, /data-testid="crm-release-to-queue-btn"/);
    assert.match(inboxHtml, /data-testid="crm-release-reason-input"/);
    assert.match(inboxHtml, /data-testid="crm-release-confirm-btn"/);
    assert.match(inboxHtml, /Dự án Goertek Bắc Ninh/);
    assert.match(inboxHtml, /Dự án Samsung Thái Nguyên/);

    // Responsive 0px overflow, 44px mobile touch targets & glass skin tokens check
    const mgmtCss = readRel("src/components/crm/crm-management.module.css");
    assert.match(mgmtCss, /overflow-x:\s*clip/);
    assert.match(mgmtCss, /min-height:\s*2\.75rem/);
    assert.match(mgmtCss, /html\[data-theme="hrpartner-glass"\]/);
    assert.match(mgmtCss, /\.inputControl\.inputControlWithIcon/);
    assert.match(mgmtCss, /padding-left:\s*2\.25rem/);
    assert.match(mgmtCss, /\.weightNumberInput\s*\{[\s\S]*?width:\s*4\.75rem/);
    assert.match(
      mgmtCss,
      /\.weightCapInput\s*\{[\s\S]*?width:\s*6\.5rem[\s\S]*?padding-left:\s*0\.5rem/,
    );
    assert.match(mgmtCss, /\.poolOverviewCard\[aria-pressed="true"\]/);
    assert.match(mgmtCss, /color-mix\(in srgb, var\(--primary\) 6%, var\(--surface\)\)/);
    // Reviewer regression guards: :focus-visible wins over [aria-pressed="true"], dark badge uses prefers-color-scheme, dead .bulkGroup deleted
    assert.ok(
      mgmtCss.indexOf(".poolOverviewCard:focus-visible") >
        mgmtCss.indexOf('.poolOverviewCard[aria-pressed="true"]'),
      ".poolOverviewCard:focus-visible must appear after [aria-pressed=\"true\"] so active card retains keyboard focus ring",
    );
    assert.match(
      mgmtCss,
      /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{[\s\S]*?\.poolProposedBadge\s*\{[\s\S]*?color:\s*#fed7aa/,
    );
    assert.doesNotMatch(mgmtCss, /:global\(\.dark\)\s*\.poolProposedBadge/);
    assert.doesNotMatch(mgmtCss, /\.bulkGroup\b/);
  });

  it("Pillar 4: streamlines /crm/management to 4 Manager/Admin tabs and 2 BOD tabs with clean labels, ?tab=campaigns fallback, and consolidated Cấu hình & Trọng số", () => {
    const managerTabs = resolveManagementVisibleTabs({
      canManageCrm: true,
      canViewBodAnalytics: true,
    });
    assert.deepEqual(
      managerTabs.map((t) => t.key),
      ["queue", "reconcile", "analytics", "settings"],
    );
    assert.deepEqual(
      managerTabs.map((t) => t.label),
      [
        "Điều phối Kho Lead",
        "Đối soát & Khiếu nại",
        "Báo cáo hiệu suất",
        "Cấu hình & Đội Telesale",
      ],
    );

    const managerNoAnalyticsTabs = resolveManagementVisibleTabs({
      canManageCrm: true,
      canViewBodAnalytics: false,
    });
    assert.deepEqual(
      managerNoAnalyticsTabs.map((t) => t.key),
      ["queue", "reconcile", "settings"],
    );

    const bodTabs = resolveManagementVisibleTabs({
      canManageCrm: false,
      canViewBodAnalytics: true,
    });
    assert.deepEqual(
      bodTabs.map((t) => t.key),
      ["weights", "analytics"],
    );
    assert.deepEqual(
      bodTabs.map((t) => t.label),
      ["Trọng số chia Lead", "Báo cáo hiệu suất"],
    );

    for (const tab of [...managerTabs, ...bodTabs]) {
      assert.doesNotMatch(tab.label, /Chiến dịch|Đang phụ trách|Nhân sự MKT|0-PII/);
    }

    // ?tab=campaigns falls back cleanly to queue for Manager/Admin and analytics for BOD
    const mgrFallbackHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialTab: "campaigns",
        initialQueueItems: [],
      }),
    );
    assert.match(mgrFallbackHtml, /Quản lý CRM/);
    assert.match(mgrFallbackHtml, /data-testid="crm-pool-view-common"/);
    assert.doesNotMatch(mgrFallbackHtml, /data-testid="crm-tab-campaigns"/);
    assert.doesNotMatch(mgrFallbackHtml, /Chiến dịch/);
    assert.doesNotMatch(mgrFallbackHtml, /Đang phụ trách/);
    assert.doesNotMatch(mgrFallbackHtml, /Nhân sự MKT/);

    const bodFallbackHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: false,
          canManageCrm: false,
          canViewBodAnalytics: true,
        },
        initialTab: "campaigns",
      }),
    );
    assert.doesNotMatch(bodFallbackHtml, /data-testid="crm-tab-campaigns"/);
    assert.doesNotMatch(bodFallbackHtml, /data-testid="crm-tab-queue"/);
    assert.match(bodFallbackHtml, /aria-selected="true"[^>]*data-testid="crm-tab-analytics"/);

    // ?tab=weights for Manager/Admin opens consolidated Cấu hình & Trọng số (Weights + Tags + Policy, no obsolete self-claim switch)
    const mgrConsolidatedSettingsHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialTab: "weights",
        initialWeightsData: {
          items: SAMPLE_WEIGHTS_ITEMS,
          can_edit_weights: false,
          auto_weighted_dispatch_enabled: true,
        },
        initialPolicyData: SAMPLE_POLICY,
        initialFullAccess: {
          can_access: true,
          is_full_admin: false,
          roles: ["CRM_MANAGER"],
          can_operate_leads: true,
          can_self_claim_queue: false,
          can_manage_crm: true,
          can_admin_crm: false,
          can_view_bod_analytics: true,
          actor_person_id: null,
        },
      }),
    );
    assert.match(
      mgrConsolidatedSettingsHtml,
      /aria-selected="true"[^>]*data-testid="crm-tab-settings"/,
    );
    assert.match(mgrConsolidatedSettingsHtml, /data-testid="crm-weights-panel"/);
    assert.match(mgrConsolidatedSettingsHtml, /Danh mục Tag Chăm sóc Phân màu/);
    assert.match(mgrConsolidatedSettingsHtml, /Chính sách Bảo hộ/);
    assert.doesNotMatch(mgrConsolidatedSettingsHtml, /Cho phép nhân sự MKT tự nhận việc/);
    assert.doesNotMatch(mgrConsolidatedSettingsHtml, /Cho phép nhân viên tự nhận việc/);

    // Analytics tab hides Campaign filter & breakdown
    const analyticsHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialTab: "analytics",
        initialCatalogs: SAMPLE_CATALOGS,
      }),
    );
    assert.doesNotMatch(analyticsHtml, /Chiến dịch/);
    assert.doesNotMatch(analyticsHtml, /an-campaign/);
  });

  it("Pillar 4: renders all 3 Điều phối Kho Lead sub-views (COMMON_POOL, ASSIGNED, STOP_CARE) with unified filters, Có số điện thoại default true, and Stop-Care actions", () => {
    const managerAccess = {
      canAccess: true,
      canOperateLeads: true,
      canManageCrm: true,
      canViewBodAnalytics: true,
    };
    const poolCounts = {
      common_pool_queued: 16,
      general_queued: 12,
      vendor_offboarding_queued: 4,
      assigned_active: 23,
      stop_care_proposed_count: 5,
      stop_care_archived: 9,
    };
    const commonPoolItems = [
      {
        care_cycle_id: "50000000-0000-4000-8000-000000000011",
        contact_id: "60000000-0000-4000-8000-000000000011",
        full_name: "Phạm Thị Lan",
        worker_code: "NLD-00888",
        primary_phone: "0987654321",
        queue_state: "QUEUED",
        stage: "NEW",
        assigned_app_user_id: null,
        assigned_display_name: null,
        latest_source_channel: "OFFBOARDING",
        target_project_id: null,
        target_project_name: null,
        target_industrial_park_id: null,
        target_industrial_park_name: null,
        offboarding_origin_kind: "VENDOR",
        offboarding_partner_name: "Vendor An Phát",
        offboarding_last_project_name: "Dự án Goertek Bắc Ninh",
        offboarding_last_off_date: "2026-10-05",
        days_since_off: 66,
        offboarding_leave_reason: "Về quê chăm con",
        has_new_inbound_touch: false,
        reapplied_after_dnc: false,
        tags: [],
        version: 1,
      },
      {
        care_cycle_id: "50000000-0000-4000-8000-000000000012",
        contact_id: "60000000-0000-4000-8000-000000000012",
        full_name: "Nguyễn Văn Hùng",
        worker_code: "NLD-00999",
        primary_phone: "0911222333",
        queue_state: "QUEUED",
        stage: "NEW",
        assigned_app_user_id: null,
        assigned_display_name: null,
        latest_source_channel: "OFFBOARDING",
        target_project_id: "prj-a",
        target_project_name: "Dự án Luxshare Bắc Giang",
        target_industrial_park_id: null,
        target_industrial_park_name: null,
        offboarding_origin_kind: "HRP_CTV",
        offboarding_partner_name: "CTV Trần Bình",
        offboarding_last_project_name: "Dự án Luxshare Bắc Giang",
        offboarding_last_off_date: "2026-11-01",
        days_since_off: 39,
        offboarding_leave_reason: "Hết thời vụ",
        has_new_inbound_touch: false,
        reapplied_after_dnc: false,
        tags: [],
        version: 1,
      },
    ];

    // Sub-view 1: COMMON_POOL (3 Pool Overview KPI Cards + Full-Width Form Filter Card + hidden bulk bar at 0 selected)
    const commonHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialPoolView: "COMMON_POOL",
        initialPoolCounts: poolCounts,
        initialQueueItems: commonPoolItems,
        initialCatalogs: SAMPLE_CATALOGS,
      }),
    );

    const commonCardBtn = commonHtml.match(
      /<button[^>]*data-testid="crm-pool-view-common"[^>]*>/,
    );
    assert.ok(commonCardBtn, "Expected Kho Lead chung interactive KPI card");
    assert.match(commonCardBtn[0], /aria-pressed="true"/);
    assert.match(commonCardBtn[0], /rounded-2xl/);
    assert.doesNotMatch(commonCardBtn[0], /rounded-full/);
    assert.doesNotMatch(commonCardBtn[0], /\bbg-primary\b/);

    assert.match(commonHtml, /data-testid="crm-pool-view-vendor"/);
    assert.match(commonHtml, /data-testid="crm-pool-view-assigned"/);
    assert.match(commonHtml, /data-testid="crm-pool-view-stop-care"/);
    assert.match(commonHtml, /Kho Lead chung/);
    assert.match(commonHtml, /Kho Vendor/);
    assert.match(commonHtml, /Chưa giao · sẵn sàng điều phối/);
    assert.match(commonHtml, /Đã giao nhân viên/);
    assert.match(commonHtml, /Đội ngũ đang tư vấn/);
    assert.match(commonHtml, /data-testid="crm-pool-card-stop-care-proposed-badge"/);
    assert.match(commonHtml, /đề xuất ngừng CS/);
    assert.match(commonHtml, /Kho Ngừng chăm sóc/);
    assert.match(commonHtml, /Lưu trữ không liên lạc \/ loại trừ/);
    assert.match(commonHtml, />12</);
    assert.match(commonHtml, />4</);
    assert.match(commonHtml, />23</);
    assert.match(commonHtml, />9</);

    // Full-width Bộ lọc danh sách card with native <select> filters (ZERO stacked pill rows)
    assert.match(commonHtml, /Bộ lọc danh sách/);
    assert.deepEqual([...QUEUE_PAGE_SIZE_OPTIONS], [20, 50, 100]);
    assert.equal(normalizeQueuePageSize(20), 20);
    assert.equal(normalizeQueuePageSize(50), 50);
    assert.equal(normalizeQueuePageSize(100), 100);
    assert.equal(normalizeQueuePageSize("50"), 50);
    assert.equal(normalizeQueuePageSize("100"), 100);
    assert.equal(normalizeQueuePageSize("25"), 20);
    assert.equal(normalizeQueuePageSize(undefined), 20);
    assert.match(
      commonHtml,
      /<select[^>]*data-testid="crm-queue-page-size-select"[^>]*>/,
    );
    assert.match(commonHtml, /20 hồ sơ \/ trang/);
    assert.match(commonHtml, /50 hồ sơ \/ trang/);
    assert.match(commonHtml, /100 hồ sơ \/ trang/);
    assert.match(
      commonHtml,
      /<select[^>]*data-testid="crm-queue-pager-page-size-select"[^>]*>/,
    );
    // E2E mobile 390px regression guard: filter card header actions must wrap (min-w-0 max-w-full, never shrink-0)
    assert.match(
      commonHtml,
      /data-testid="crm-queue-filter-card"[\s\S]*?class="flex flex-wrap items-center gap-2 min-w-0 max-w-full"/,
    );
    assert.doesNotMatch(
      commonHtml,
      /class="flex flex-wrap items-center gap-2 shrink-0"[^>]*>[\s\S]{0,600}crm-auto-dispatch-weighted-btn/,
    );
    assert.match(commonHtml, /data-icon="SlidersHorizontal"/);
    assert.doesNotMatch(commonHtml, /data-testid="crm-queue-reset-filters-btn"/);
    assert.match(commonHtml, /<select[^>]*data-testid="crm-pool-source-filter"[^>]*>/);
    assert.match(commonHtml, /Tất cả nguồn kênh/);
    assert.match(commonHtml, /Web việc làm/);
    assert.match(commonHtml, /Zalo OA/);
    assert.match(commonHtml, /Fanpage/);
    assert.match(commonHtml, /NLĐ cũ nghỉ/);
    assert.match(commonHtml, /Nhập tay/);
    assert.match(commonHtml, /<select[^>]*data-testid="crm-pool-origin-filter"[^>]*>/);
    assert.match(commonHtml, /Tất cả nguồn nội bộ/);
    assert.match(commonHtml, /HRP trực tiếp/);
    assert.match(commonHtml, /Cộng tác viên \(CTV\)/);
    assert.match(commonHtml, /data-testid="crm-pool-project-filter"/);
    assert.match(commonHtml, /data-testid="crm-pool-kcn-filter"/);
    assert.match(commonHtml, /data-testid="crm-pool-min-off-days"/);
    assert.match(commonHtml, /placeholder="VD: 14 ngày"/);
    assert.match(
      commonHtml,
      /placeholder="Tìm theo họ tên, SĐT, mã NLD-, tên Vendor\/CTV, lý do nghỉ\.\.\."/,
    );
    const phoneCb = commonHtml.match(
      /<input[^>]*data-testid="crm-pool-only-with-phone"[^>]*>/,
    );
    assert.ok(phoneCb, "Expected Có số điện thoại checkbox in Kho Lead chung");
    assert.match(phoneCb[0], /\bchecked\b/);

    // Unified Vendor + CTV rows with offboarding history (dd/mm/yyyy)
    assert.match(commonHtml, /Vendor An Phát/);
    assert.match(commonHtml, /Dự án Goertek Bắc Ninh/);
    assert.match(commonHtml, /05\/10\/2026/);
    assert.match(commonHtml, /Về quê chăm con/);
    assert.match(commonHtml, /NLĐ nghỉ · CTV/);
    assert.match(commonHtml, /CTV Trần Bình/);

    // Pool-level auto-dispatch CTA always visible; bulkActionBar HIDDEN when 0 rows selected
    assert.match(commonHtml, /data-testid="crm-auto-dispatch-weighted-btn"/);
    assert.doesNotMatch(commonHtml, /data-testid="crm-queue-bulk-bar"/);
    assert.doesNotMatch(commonHtml, /data-testid="crm-pool-assign-btn"/);
    assert.doesNotMatch(commonHtml, /data-testid="crm-pool-move-stop-care-btn"/);
    assert.doesNotMatch(commonHtml, /Kho NLĐ Vendor nghỉ/);
    assert.doesNotMatch(commonHtml, /Đang phụ trách/);
    assert.doesNotMatch(commonHtml, /Nhân sự MKT/);

    // Sub-view 2: ASSIGNED (Đã giao nhân viên — standard checkbox filter, hidden bulkActionBar at 0 selected)
    const assignedProposedItem = {
      ...commonPoolItems[0],
      queue_state: "ASSIGNED",
      assigned_app_user_id: AGENT_A_ID,
      assigned_display_name: "Nguyễn Thị Hoa",
      stop_care_proposed_at: "2026-12-10T04:00:00.000Z",
      stop_care_proposed_reason_code: "HAS_STABLE_JOB",
      stop_care_proposed_note: "Ứng viên đã ổn định công việc mới",
    };
    const assignedHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialPoolView: "ASSIGNED",
        initialPoolCounts: poolCounts,
        initialCatalogs: SAMPLE_CATALOGS,
        initialQueueItems: [assignedProposedItem],
      }),
    );
    assert.match(
      assignedHtml,
      /<input[^>]*type="checkbox"[^>]*data-testid="crm-assigned-stop-care-proposed-chip"[^>]*>/,
    );
    assert.match(assignedHtml, /Chỉ hiện có đề xuất ngừng chăm sóc/);
    assert.match(assignedHtml, />5</);
    assert.match(assignedHtml, /data-testid="crm-queue-stop-care-proposed-badge"/);
    assert.match(assignedHtml, /Đã có việc ổn định/);
    assert.match(assignedHtml, /data-testid="crm-reclaim-expired-btn"/);
    assert.match(assignedHtml, /Thu hồi đầu việc quá hạn/);
    assert.doesNotMatch(assignedHtml, /data-testid="crm-queue-bulk-bar"/);

    // Review #1 guard: bulk-approve with blank reason sends reason_code: null & note: null so SQL preserves each agent's proposed reason & note
    assert.deepEqual(
      buildMoveToStopCareBody({
        careCycleIds: [CYCLE_ID],
        reasonCode: "",
        note: null,
        idempotencyKey: "move_test_1",
      }),
      {
        action: "MOVE_TO_STOP_CARE",
        care_cycle_ids: [CYCLE_ID],
        reason_code: null,
        note: null,
        idempotency_key: "move_test_1",
      },
    );
    assert.deepEqual(
      buildMoveToStopCareBody({
        careCycleIds: [CYCLE_ID],
        reasonCode: "HAS_STABLE_JOB",
        note: "  Đã có việc  ",
        idempotencyKey: "move_test_2",
      }),
      {
        action: "MOVE_TO_STOP_CARE",
        care_cycle_ids: [CYCLE_ID],
        reason_code: "HAS_STABLE_JOB",
        note: "Đã có việc",
        idempotency_key: "move_test_2",
      },
    );

    // Sub-view 3: STOP_CARE (Kho Ngừng chăm sóc — hidden bulk bar at 0 selected, per-row restore intact)
    const stopCareHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialPoolView: "STOP_CARE",
        initialPoolCounts: poolCounts,
        initialCatalogs: SAMPLE_CATALOGS,
        initialQueueItems: [
          {
            ...commonPoolItems[0],
            queue_state: "CLOSED",
            stage: "CLOSED_NO_CONVERT",
            archived_to_stop_care: true,
            stop_care_at: "2026-12-10T05:00:00.000Z",
            stop_care_by_display_name: "Quản lý Lan",
            stop_care_reason_code: "DISCIPLINARY_OR_INELIGIBLE",
            stop_care_note: "Không tuyển lại theo lý do nghỉ",
          },
        ],
      }),
    );
    assert.match(stopCareHtml, /data-testid="crm-stop-care-reason-filter"/);
    assert.match(stopCareHtml, /Không liên lạc được \/ Sai số/);
    assert.match(stopCareHtml, /Không còn nhu cầu/);
    assert.match(stopCareHtml, /Đã có việc ổn định/);
    assert.match(stopCareHtml, /Lý do nghỉ không tuyển lại/);
    assert.match(stopCareHtml, /Không tuyển lại theo lý do nghỉ/);
    assert.match(
      stopCareHtml,
      /data-testid="crm-stop-care-restore-50000000-0000-4000-8000-000000000011"/,
    );
    assert.doesNotMatch(stopCareHtml, /data-testid="crm-queue-bulk-bar"/);
    assert.doesNotMatch(stopCareHtml, /data-testid="crm-stop-care-bulk-restore-btn"/);
  });

  it("UX Polish Items 1-3: enforces smart offboarding disable, bulk bar + FormDialog Stop-Care modal, 7-col paginated Weights + dirty Save, and Tags scroll cap", () => {
    const managerAccess = {
      canAccess: true,
      canOperateLeads: true,
      canManageCrm: true,
      canViewBodAnalytics: true,
    };
    const bodAccess = {
      canAccess: true,
      canOperateLeads: false,
      canManageCrm: false,
      canViewBodAnalytics: true,
    };
    const id1 = "50000000-0000-4000-8000-000000000011";
    const id2 = "50000000-0000-4000-8000-000000000012";
    const baseQueueItem = {
      care_cycle_id: id1,
      contact_id: "60000000-0000-4000-8000-000000000011",
      full_name: "Phạm Thị Lan",
      worker_code: "NLD-00888",
      primary_phone: "0987654321",
      queue_state: "QUEUED",
      stage: "NEW",
      assigned_app_user_id: null,
      assigned_display_name: null,
      latest_source_channel: "WEB_PORTAL",
      target_project_id: "prj-a",
      target_project_name: "Dự án Luxshare Bắc Giang",
      target_industrial_park_id: null,
      target_industrial_park_name: null,
      has_new_inbound_touch: false,
      reapplied_after_dnc: false,
      tags: [],
      version: 1,
    };

    // 1. Smart Offboarding sub-filter disable logic & Reset button visibility
    assert.equal(isOffboardingSubfilterDisabled(""), false);
    assert.equal(isOffboardingSubfilterDisabled("OFFBOARDING"), false);
    assert.equal(isOffboardingSubfilterDisabled("WEB_PORTAL"), true);
    assert.equal(isOffboardingSubfilterDisabled("ZALO_OA"), true);
    assert.equal(isOffboardingSubfilterDisabled("FACEBOOK"), true);
    assert.equal(isOffboardingSubfilterDisabled("MANUAL"), true);

    assert.equal(
      hasActiveQueueFilters("COMMON_POOL", {
        source_channel: "",
        offboarding_origin_kind: "",
        project_id: "",
        industrial_park_id: "",
        min_off_days: "",
        only_with_phone: true,
        assignee_id: "",
        only_stop_care_proposed: false,
        stop_care_reason: "",
        search: "",
        applied_search: "",
      }),
      false,
    );
    assert.equal(
      hasActiveQueueFilters("COMMON_POOL", {
        source_channel: "WEB_PORTAL",
        offboarding_origin_kind: "",
        project_id: "",
        industrial_park_id: "",
        min_off_days: "",
        only_with_phone: true,
        assignee_id: "",
        only_stop_care_proposed: false,
        stop_care_reason: "",
        search: "",
        applied_search: "",
      }),
      true,
    );

    const webAutoDispatchPayload = buildCommonPoolAutoDispatchBody({
      filters: {
        source_channel: "WEB_PORTAL",
        offboarding_origin_kind: "VENDOR",
        project_id: "prj-a",
        industrial_park_id: "",
        min_off_days: "14",
        only_with_phone: true,
        search: "",
      },
      claimCount: 10,
      selectedCycleIds: [],
      idempotencyKey: "autodispatch_web_1",
    });
    assert.equal(webAutoDispatchPayload.offboarding_origin_kind, null);
    assert.equal(webAutoDispatchPayload.min_off_days, null);

    const webFilteredHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialPoolView: "COMMON_POOL",
        initialPoolSourceChannel: "WEB_PORTAL",
        initialQueueItems: [baseQueueItem],
        initialCatalogs: SAMPLE_CATALOGS,
      }),
    );
    const originSelect = webFilteredHtml.match(
      /<select[^>]*data-testid="crm-pool-origin-filter"[^>]*>/,
    );
    const minOffInput = webFilteredHtml.match(
      /<input[^>]*data-testid="crm-pool-min-off-days"[^>]*>/,
    );
    assert.ok(originSelect && minOffInput);
    assert.match(originSelect[0], /\bdisabled\b/);
    assert.match(originSelect[0], /title="Chỉ áp dụng khi lọc nguồn NLĐ cũ nghỉ"/);
    assert.match(minOffInput[0], /\bdisabled\b/);
    assert.match(minOffInput[0], /title="Chỉ áp dụng khi lọc nguồn NLĐ cũ nghỉ"/);
    assert.match(webFilteredHtml, /data-testid="crm-queue-reset-filters-btn"/);
    assert.match(webFilteredHtml, /Đặt lại bộ lọc/);

    // 2. Bulk Action Bar visible on selection + ZERO inline Stop-Care reason/note + FormDialog modal
    const commonSelectedHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialPoolView: "COMMON_POOL",
        initialQueueItems: [baseQueueItem],
        initialSelectedCycleIds: [id1],
        initialCatalogs: SAMPLE_CATALOGS,
      }),
    );
    assert.match(commonSelectedHtml, /data-testid="crm-queue-bulk-bar"/);
    assert.match(commonSelectedHtml, /data-testid="crm-bulk-clear-selection-btn"/);
    assert.match(commonSelectedHtml, /Bỏ chọn/);
    assert.match(commonSelectedHtml, /data-testid="crm-pool-assign-target"/);
    assert.match(commonSelectedHtml, /data-testid="crm-pool-assign-target-search"/);
    assert.match(
      commonSelectedHtml,
      /data-side="top"[^>]*data-testid="crm-pool-assign-target-popover"|data-testid="crm-pool-assign-target-popover"[^>]*data-side="top"/,
    );
    assert.match(commonSelectedHtml, /data-bi-overlay="true"/);
    assert.match(commonSelectedHtml, /data-testid="crm-pool-assign-btn"/);
    assert.match(commonSelectedHtml, /border-l border-border pl-3/);
    assert.match(commonSelectedHtml, /data-testid="crm-pool-move-stop-care-btn"/);
    assert.match(commonSelectedHtml, /Đưa vào Kho ngừng chăm sóc…/);
    assert.doesNotMatch(commonSelectedHtml, /data-testid="crm-pool-stop-care-reason"/);
    assert.doesNotMatch(commonSelectedHtml, /data-testid="crm-pool-stop-care-note"/);

    // COMMON_POOL Stop-Care FormDialog open + in-flight double-submit & reset guards
    const mgmtSrc = readRel("src/components/crm/crm-management-workspace.tsx");
    assert.match(mgmtSrc, /stopCareInFlightRef\.current/);
    assert.match(mgmtSrc, /resetStopCareModalState/);
    assert.match(
      mgmtSrc,
      /if \(!stopCareDialogMode \|\| stopCareBusy \|\| stopCareInFlightRef\.current\) return;/,
    );
    const commonDialogHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialPoolView: "COMMON_POOL",
        initialQueueItems: [baseQueueItem],
        initialSelectedCycleIds: [id1],
        initialStopCareDialogMode: "COMMON_POOL",
        initialCatalogs: SAMPLE_CATALOGS,
      }),
    );
    assert.match(commonDialogHtml, /data-testid="crm-stop-care-dialog"/);
    assert.match(commonDialogHtml, /Đưa hồ sơ vào Kho Ngừng chăm sóc/);
    assert.match(commonDialogHtml, /data-testid="crm-pool-stop-care-reason"/);
    assert.match(commonDialogHtml, /data-testid="crm-pool-stop-care-note"/);
    assert.match(commonDialogHtml, /data-testid="crm-stop-care-confirm-btn"/);
    assert.match(commonDialogHtml, /Xác nhận đưa vào Kho ngừng chăm sóc/);

    // ASSIGNED bulk bar: hides Bác đề xuất when no selected row has stop_care_proposed_at
    const assignedNoProposalHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialPoolView: "ASSIGNED",
        initialQueueItems: [
          {
            ...baseQueueItem,
            care_cycle_id: id1,
            queue_state: "ASSIGNED",
            assigned_app_user_id: AGENT_A_ID,
            assigned_display_name: "Nguyễn Thị Hoa",
            stop_care_proposed_at: null,
          },
        ],
        initialSelectedCycleIds: [id1],
        initialCatalogs: SAMPLE_CATALOGS,
      }),
    );
    assert.match(assignedNoProposalHtml, /data-testid="crm-assigned-assignee-filter"/);
    assert.match(assignedNoProposalHtml, /data-testid="crm-assigned-reassign-target"/);
    assert.match(
      assignedNoProposalHtml,
      /data-side="top"[^>]*data-testid="crm-assigned-reassign-target-popover"|data-testid="crm-assigned-reassign-target-popover"[^>]*data-side="top"/,
    );
    assert.match(assignedNoProposalHtml, /data-testid="crm-assigned-reassign-btn"/);
    assert.match(assignedNoProposalHtml, /data-testid="crm-assigned-approve-stop-care-btn"/);
    assert.doesNotMatch(
      assignedNoProposalHtml,
      /data-testid="crm-assigned-reject-stop-care-btn"/,
    );
    assert.doesNotMatch(
      assignedNoProposalHtml,
      /data-testid="crm-assigned-stop-care-reason"/,
    );

    // ASSIGNED bulk bar with proposal + ASSIGNED Stop-Care FormDialog open
    const assignedProposalDialogHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialPoolView: "ASSIGNED",
        initialQueueItems: [
          {
            ...baseQueueItem,
            care_cycle_id: id2,
            queue_state: "ASSIGNED",
            assigned_app_user_id: AGENT_A_ID,
            assigned_display_name: "Nguyễn Thị Hoa",
            stop_care_proposed_at: "2026-12-10T04:00:00.000Z",
            stop_care_proposed_reason_code: "HAS_STABLE_JOB",
          },
        ],
        initialSelectedCycleIds: [id2],
        initialStopCareDialogMode: "ASSIGNED",
        initialCatalogs: SAMPLE_CATALOGS,
      }),
    );
    assert.match(
      assignedProposalDialogHtml,
      /data-testid="crm-assigned-reject-stop-care-btn"/,
    );
    assert.match(assignedProposalDialogHtml, /data-testid="crm-stop-care-dialog"/);
    assert.match(
      assignedProposalDialogHtml,
      /data-testid="crm-assigned-stop-care-reason"/,
    );
    assert.match(
      assignedProposalDialogHtml,
      /<option value="" selected="">Giữ theo lý do đề xuất \(hoặc Khác\)<\/option>/,
    );
    assert.match(
      assignedProposalDialogHtml,
      /data-testid="crm-assigned-stop-care-note"/,
    );

    // STOP_CARE bulk bar + phone re-care filter & badges visible when selected
    const stopCareSelectedHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialPoolView: "STOP_CARE",
        initialQueueItems: [
          {
            ...baseQueueItem,
            care_cycle_id: id1,
            queue_state: "CLOSED",
            stage: "CLOSED_NO_CONVERT",
            archived_to_stop_care: true,
            do_not_contact: false,
            primary_phone: "0912345678",
            stop_care_reason_code: "NO_LONGER_INTERESTED",
          },
          {
            ...baseQueueItem,
            care_cycle_id: id2,
            full_name: "Trần Vi Phạm",
            queue_state: "CLOSED",
            stage: "CLOSED_NO_CONVERT",
            archived_to_stop_care: true,
            do_not_contact: true,
            primary_phone: "0988777666",
            stop_care_reason_code: "DISCIPLINARY_OR_INELIGIBLE",
          },
        ],
        initialSelectedCycleIds: [id1],
        initialCatalogs: SAMPLE_CATALOGS,
      }),
    );
    assert.match(stopCareSelectedHtml, /data-testid="crm-stop-care-bulk-restore-btn"/);
    assert.match(stopCareSelectedHtml, /data-testid="crm-bulk-clear-selection-btn"/);
    assert.match(stopCareSelectedHtml, /data-testid="crm-stop-care-only-with-phone"/);
    assert.match(stopCareSelectedHtml, /Chỉ hiện có SĐT \(Tái chăm sóc\)/);
    assert.match(stopCareSelectedHtml, /data-testid="crm-stop-care-recare-eligible-badge"/);
    assert.match(stopCareSelectedHtml, /Có SĐT · Tái chăm sóc được/);
    assert.match(stopCareSelectedHtml, /data-testid="crm-stop-care-dnc-badge"/);
    assert.match(stopCareSelectedHtml, /Chặn liên hệ vĩnh viễn/);

    // COMMON_POOL row shows previous_assigned_display_name + Day-4 handover context
    const commonReclaimedHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialPoolView: "COMMON_POOL",
        initialQueueItems: [
          {
            ...baseQueueItem,
            care_cycle_id: id1,
            queue_state: "QUEUED",
            assigned_app_user_id: null,
            assigned_display_name: null,
            previous_assigned_app_user_id: AGENT_B_ID,
            previous_assigned_display_name: "Nguyễn Tuyển Gốc",
            last_reclaim_reason: "PRIORITY_WINDOW_EXPIRED:PRIORITY_OFFBOARDING_RECRUITER",
            reclaimed_to_pool_count: 1,
          },
        ],
        initialCatalogs: SAMPLE_CATALOGS,
      }),
    );
    assert.match(commonReclaimedHtml, /data-testid="crm-queue-reclaim-context"/);
    assert.match(commonReclaimedHtml, /Trước đó: Nguyễn Tuyển Gốc/);
    assert.match(commonReclaimedHtml, /Hết hạn ưu tiên Người tuyển gốc \(tự động chuyển về Kho chung\)/);

    // 3. Weights: Department options, 10-row pagination, clamping, isWeightDraftDirty & BoD/Settings SSR
    const twelveWeights = Array.from({ length: 12 }, (_, idx) => ({
      app_user_id: `10000000-0000-4000-8000-0000000000${String(idx + 1).padStart(2, "0")}`,
      employee_code: `HRP${String(idx + 1).padStart(3, "0")}`,
      display_name: `Nhân sự ${String(idx + 1).padStart(2, "0")}`,
      department_name:
        idx === 11
          ? null
          : idx % 2 === 0
            ? "Phòng Tuyển dụng MKT"
            : "Phòng Dự án Bắc Ninh",
      allocation_weight: 1 + (idx % 3) * 0.5,
      auto_dispatch_enabled: idx % 3 !== 0,
      max_open_assigned: idx % 2 === 0 ? 30 : null,
      weight_source: "MANUAL_BOD",
      note: null,
      version: 1,
      open_assigned_count: idx,
      overdue_open_count: idx === 0 ? 2 : 0,
      assigned_last_7d_count: idx * 2,
      converted_last_7d_count: idx,
    }));

    assert.equal(WEIGHTS_PAGE_SIZE, 10);
    const deptMeta = extractWeightDepartmentOptions(twelveWeights);
    assert.deepEqual(deptMeta.departments, [
      "Phòng Dự án Bắc Ninh",
      "Phòng Tuyển dụng MKT",
    ]);
    assert.equal(deptMeta.hasUnassigned, true);

    const p1 = filterAndPaginateWeights(twelveWeights, {
      search: "",
      department: "",
      onlyEnabled: false,
      page: 1,
    });
    assert.equal(p1.total, 12);
    assert.equal(p1.pageCount, 2);
    assert.equal(p1.page, 1);
    assert.equal(p1.pageItems.length, 10);

    const pClamped = filterAndPaginateWeights(twelveWeights, {
      search: "",
      department: "",
      onlyEnabled: false,
      page: 9,
    });
    assert.equal(pClamped.page, 2);
    assert.equal(pClamped.pageItems.length, 2);

    const unassignedOnly = filterAndPaginateWeights(twelveWeights, {
      search: "",
      department: WEIGHTS_UNASSIGNED_DEPT_VALUE,
      onlyEnabled: false,
      page: 2,
    });
    assert.equal(unassignedOnly.total, 1);
    assert.equal(unassignedOnly.page, 1);
    assert.equal(unassignedOnly.pageItems[0].employee_code, "HRP012");

    const enabledOnly = filterAndPaginateWeights(twelveWeights, {
      search: "",
      department: "",
      onlyEnabled: true,
      page: 1,
    });
    assert.equal(enabledOnly.total, 8);
    assert.equal(enabledOnly.pageCount, 1);

    // Vietnamese collation sorting in Weights table (Đào/Đỗ sort before Vũ)
    const viSortedWeights = filterAndPaginateWeights(
      [
        { ...twelveWeights[0], app_user_id: "w-vu", display_name: "Vũ Văn Chi", is_telesale: false },
        { ...twelveWeights[1], app_user_id: "w-thuan", display_name: "Đỗ Đức Thuận", is_telesale: false },
        { ...twelveWeights[2], app_user_id: "w-hai", display_name: "Đào Xuân Hải", is_telesale: false },
      ],
      { search: "", department: "", onlyEnabled: false, page: 1 },
    );
    assert.deepEqual(
      viSortedWeights.pageItems.map((item) => item.display_name),
      ["Đào Xuân Hải", "Đỗ Đức Thuận", "Vũ Văn Chi"],
    );

    // Telesale staff sort to the top of Weights table ahead of non-Telesale
    const tlsFirstWeights = filterAndPaginateWeights(
      [
        { ...twelveWeights[0], app_user_id: "w-an", display_name: "An Nội Bộ", is_telesale: false },
        { ...twelveWeights[1], app_user_id: "w-vu", display_name: "Vũ Quang Huy", is_telesale: true },
        { ...twelveWeights[2], app_user_id: "w-may", display_name: "maynt.td", is_telesale: true },
      ],
      { search: "", department: "", onlyEnabled: false, page: 1 },
    );
    assert.deepEqual(
      tlsFirstWeights.pageItems.map((item) => item.display_name),
      ["maynt.td", "Vũ Quang Huy", "An Nội Bộ"],
    );

    // Guard: ZERO native <select> elements render crm_assignees across all CRM UI workspaces
    for (const crmRel of [
      "src/components/crm/crm-inbox-workspace.tsx",
      "src/components/crm/crm-leads-workspace.tsx",
      "src/components/crm/crm-management-workspace.tsx",
    ]) {
      const src = readRel(crmRel);
      const selectBlocks = src.match(/<select[\s\S]*?<\/select>/g) ?? [];
      for (const block of selectBlocks) {
        assert.doesNotMatch(
          block,
          /crm_assignees|sortedAssignees/,
          `${crmRel} must use searchable CrmStaffFilterCombobox instead of native <select> for staff`,
        );
      }
    }

    // isWeightDraftDirty checks
    const sampleRow = SAMPLE_WEIGHTS_ITEMS[0];
    assert.equal(
      isWeightDraftDirty(sampleRow, {
        allocation_weight: "1.5",
        auto_dispatch_enabled: true,
        max_open_assigned: "40",
      }),
      false,
    );
    assert.equal(
      isWeightDraftDirty(sampleRow, {
        allocation_weight: "1.50",
        auto_dispatch_enabled: true,
        max_open_assigned: "40",
      }),
      false,
    );
    assert.equal(
      isWeightDraftDirty(sampleRow, {
        allocation_weight: "2.0",
        auto_dispatch_enabled: true,
        max_open_assigned: "40",
      }),
      true,
    );
    assert.equal(
      isWeightDraftDirty(sampleRow, {
        allocation_weight: "1.5",
        auto_dispatch_enabled: false,
        max_open_assigned: "40",
      }),
      true,
    );
    assert.equal(
      isWeightDraftDirty(sampleRow, {
        allocation_weight: "1.5",
        auto_dispatch_enabled: true,
        max_open_assigned: "",
      }),
      true,
    );

    // Both BoD ?tab=weights and Manager ?tab=settings paginate 10 rows/page with filters & Tags scroll cap
    for (const [label, tabAccess, tabKey] of [
      ["BoD weights", bodAccess, "weights"],
      ["Manager settings", managerAccess, "settings"],
    ]) {
      const weightsHtml = renderWithNotify(
        createElement(CrmManagementWorkspace, {
          access: tabAccess,
          initialTab: tabKey,
          initialWeightsData: {
            items: twelveWeights,
            can_edit_weights: true,
            auto_weighted_dispatch_enabled: true,
          },
          initialPolicyData: SAMPLE_POLICY,
          initialTags: [
            {
              tag_id: "tag-1",
              code: "HOT_LEAD",
              label: "Lead nóng",
              color_key: "rose",
              stage_hint: "CONTACTING",
              sort_order: 1,
              is_system_seed: true,
              active: true,
              version: 1,
            },
          ],
        }),
      );
      assert.match(weightsHtml, /data-testid="crm-weights-dept-filter"/, label);
      assert.match(
        weightsHtml,
        /value="__UNASSIGNED__">Chưa gắn phòng ban<\/option>/,
        label,
      );
      assert.match(weightsHtml, /data-testid="crm-weights-only-telesale-filter"/, label);
      assert.match(weightsHtml, /data-testid="crm-weights-only-enabled-filter"/, label);
      assert.match(
        weightsHtml,
        /placeholder="Tìm nhân sự nội bộ theo mã NV \(HRP\.\.\.\), họ tên hoặc phòng ban\.\.\."/,
        label,
      );
      assert.match(weightsHtml, /placeholder="Không GH"/, label);
      const renderedWeightRows =
        weightsHtml.match(/data-testid="crm-weight-row-[^"]+"/g) ?? [];
      assert.equal(
        renderedWeightRows.length,
        10,
        `${label} must paginate to 10 staff rows on page 1`,
      );
      assert.match(weightsHtml, /Trang 1 \/ 2 · 12 kết quả/, label);
      if (tabKey === "settings") {
        const tagScrollMatch = weightsHtml.match(
          /<div[^>]*data-testid="crm-tags-list-scroll"[^>]*>/,
        );
        assert.ok(tagScrollMatch, "Expected crm-tags-list-scroll wrapper");
        assert.match(tagScrollMatch[0], /max-h-72/);
        assert.match(tagScrollMatch[0], /overflow-y-auto/);
        assert.match(tagScrollMatch[0], /pr-1/);
      }
    }
  });

  it("renders Nguồn đợt cũ filter options and origin badges next to last_project_name in CrmReEngagementWorkspace", () => {
    const html = renderWithNotify(
      createElement(CrmReEngagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: false,
        },
        initialPolicyData: {
          policy: SAMPLE_POLICY,
          presets: [],
        },
        initialCatalogs: SAMPLE_CATALOGS,
        initialCandidates: [
          {
            entry_id: "ent-1",
            worker_id: "wrk-1",
            worker_code: "NLD-001",
            employee_code: "HRP001",
            full_name: "Lê Văn Tám",
            phone_normalized: "0901000111",
            last_project_id: "prj-a",
            last_project_name: "Dự án Luxshare Bắc Giang",
            last_industrial_park_id: "ip-1",
            last_industrial_park_name: "KCN Vân Trung",
            last_off_date: "2026-10-01",
            days_since_off: 70,
            leave_reason_text: "Việc gia đình",
            offboarding_origin_kind: "HRP_DIRECT",
            provider_type: "hrp",
            collaborator_id: null,
            collaborator_name: null,
            vendor_id: null,
            vendor_name: null,
          },
          {
            entry_id: "ent-2",
            worker_id: "wrk-2",
            worker_code: "NLD-002",
            employee_code: "HRP002",
            full_name: "Hoàng Thị Mai",
            phone_normalized: "0902000222",
            last_project_id: "prj-b",
            last_project_name: "Dự án Goertek Bắc Ninh",
            last_industrial_park_id: null,
            last_industrial_park_name: null,
            last_off_date: "2026-09-15",
            days_since_off: 86,
            leave_reason_text: "Chuyển chỗ ở",
            offboarding_origin_kind: "HRP_CTV",
            provider_type: "hrp",
            collaborator_id: "ctv-1",
            collaborator_name: "CTV Minh Anh",
            vendor_id: null,
            vendor_name: null,
          },
          {
            entry_id: "ent-3",
            worker_id: "wrk-3",
            worker_code: "NLD-003",
            employee_code: "VND003",
            full_name: "Đỗ Văn Cường",
            phone_normalized: "0903000333",
            last_project_id: "prj-c",
            last_project_name: "Dự án Samsung Thái Nguyên",
            last_industrial_park_id: null,
            last_industrial_park_name: null,
            last_off_date: "2026-09-01",
            days_since_off: 100,
            leave_reason_text: "Hết hợp đồng thời vụ",
            offboarding_origin_kind: "VENDOR",
            provider_type: "vendor",
            collaborator_id: null,
            collaborator_name: null,
            vendor_id: "vnd-1",
            vendor_name: "Vendor Thành Công",
          },
        ],
      }),
    );

    assert.match(html, /data-testid="crm-reengage-origin-filter"/);
    assert.match(html, /Nguồn đợt cũ/);
    assert.match(html, /<option value=""[^>]*>Tất cả<\/option>/);
    assert.match(html, /<option value="HRP_DIRECT"[^>]*>HRP trực tiếp<\/option>/);
    assert.match(html, /<option value="HRP_CTV"[^>]*>CTV<\/option>/);
    assert.match(html, /<option value="VENDOR"[^>]*>Vendor<\/option>/);

    assert.match(html, /Dự án Luxshare Bắc Giang/);
    assert.match(html, /HRP trực tiếp/);
    assert.match(html, /Dự án Goertek Bắc Ninh/);
    assert.match(html, /NLĐ nghỉ · CTV · CTV Minh Anh/);
    assert.match(html, /Dự án Samsung Thái Nguyên/);
    assert.match(html, /Nguồn Vendor · Vendor Thành Công/);
    assert.doesNotMatch(html, /id="enq-project"/);
    assert.doesNotMatch(html, /id="enq-kcn"/);
    assert.match(html, /data-testid="crm-reengage-manage-campaigns-link"/);

    // Must fix #1 guard: HRP_CTV with stale vendor_name must still show collaborator_name, not vendor_name
    const ctvWithVendorLeakHtml = renderWithNotify(
      createElement(CrmReEngagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: false,
        },
        initialPolicyData: {
          policy: SAMPLE_POLICY,
          presets: [],
        },
        initialCatalogs: SAMPLE_CATALOGS,
        initialCandidates: [
          {
            entry_id: "ent-leak",
            worker_id: "wrk-leak",
            worker_code: "NLD-004",
            employee_code: "HRP004",
            full_name: "Nguyễn Thị Lan",
            phone_normalized: "0904000444",
            last_project_id: "prj-a",
            last_project_name: "Dự án Luxshare Bắc Giang",
            last_industrial_park_id: null,
            last_industrial_park_name: null,
            last_off_date: "2026-09-10",
            days_since_off: 91,
            leave_reason_text: "Nghỉ phép",
            offboarding_origin_kind: "HRP_CTV",
            provider_type: "hrp",
            collaborator_id: "ctv-2",
            collaborator_name: "CTV Đúng Chuẩn",
            vendor_id: "vnd-old",
            vendor_name: "Vendor Không Được Lộ",
          },
        ],
      }),
    );
    assert.match(ctvWithVendorLeakHtml, /NLĐ nghỉ · CTV · CTV Đúng Chuẩn/);
    assert.doesNotMatch(ctvWithVendorLeakHtml, /Vendor Không Được Lộ/);
  });

  it("Pillar 2 & 3: enforces Agent MINE-only across /crm & /crm/leads, hides Agent CLOSED_NO_CONVERT/DNC, and enables Đề xuất ngừng chăm sóc & offboarding display", () => {
    const agentAccess = {
      canAccess: true,
      canOperateLeads: true,
      canManageCrm: false,
      canViewBodAnalytics: false,
    };
    const managerAccess = {
      canAccess: true,
      canOperateLeads: true,
      canManageCrm: true,
      canViewBodAnalytics: true,
    };

    // 1. /crm Today workspace: Agent hides Kho chờ / Nhận việc ngay / Kho NLĐ Vendor nghỉ & sees orange Đề xuất ngừng chăm sóc badge
    const baseToday = {
      today_vn: "2026-12-10",
      counts: {
        overdue_callbacks: 1,
        due_today_callbacks: 1,
        new_inbound_touches: 0,
        today_interviews: 0,
        today_joinings: 0,
        my_assigned_open: 2,
        common_pool_queued: 18,
        queued_available: 18,
        vendor_queued_available: 4,
        pending_reconcile: 0,
      },
      due_cycles: [
        {
          care_cycle_id: CYCLE_ID,
          contact_id: CONTACT_ID,
          full_name: "Đỗ Văn Cường",
          primary_phone: "0903000333",
          stage: "NEW",
          assignment_origin: "MANUAL_ASSIGN",
          priority_reclaim_due_at: null,
          previous_assigned_app_user_id: null,
          last_reclaim_reason: null,
          reclaimed_to_pool_count: 0,
          last_outcome_code: null,
          next_action_due_at: null,
          has_new_inbound_touch: false,
          reapplied_after_dnc: false,
          target_project_id: "prj-a",
          target_project_name: "Dự án Luxshare Bắc Giang",
          offboarding_origin_kind: null,
          offboarding_partner_name: null,
          stop_care_proposed_at: "2026-12-10T03:00:00.000Z",
          stop_care_proposed_reason_code: "NO_LONGER_INTERESTED",
          tags: [],
          version: 1,
        },
      ],
      today_appointments: [],
    };

    const agentTodayHtml = renderWithNotify(
      createElement(CrmTodayWorkspace, {
        access: agentAccess,
        initialToday: baseToday,
      }),
    );
    assert.doesNotMatch(agentTodayHtml, /data-testid="crm-today-common-pool-card"/);
    assert.doesNotMatch(agentTodayHtml, /data-testid="crm-today-vendor-pool-card"/);
    assert.doesNotMatch(agentTodayHtml, /Nhận việc ngay/);
    assert.doesNotMatch(agentTodayHtml, /Kho chờ/);
    assert.doesNotMatch(agentTodayHtml, /Kho NLĐ Vendor nghỉ/);
    assert.doesNotMatch(agentTodayHtml, /Kho Lead chung/);
    assert.doesNotMatch(agentTodayHtml, /Nguồn Vendor/);
    assert.match(agentTodayHtml, /data-testid="crm-today-stop-care-proposed-badge"/);
    assert.match(agentTodayHtml, /Đề xuất ngừng chăm sóc/);

    // Manager on Today sees separated "Kho Lead chung" (general) and "Kho Vendor" (vendor_queued_available)
    const mgrTodayHtml = renderWithNotify(
      createElement(CrmTodayWorkspace, {
        access: managerAccess,
        initialToday: baseToday,
      }),
    );
    assert.match(mgrTodayHtml, /data-testid="crm-today-common-pool-card"/);
    assert.match(mgrTodayHtml, /Kho Lead chung/);
    assert.match(mgrTodayHtml, />14</);
    assert.match(mgrTodayHtml, /href="\/crm\/management\?tab=queue"/);
    assert.match(mgrTodayHtml, /data-testid="crm-today-vendor-pool-card"/);
    assert.match(mgrTodayHtml, /Kho Vendor/);
    assert.match(mgrTodayHtml, /href="\/crm\/management\?tab=queue&amp;pool_view=VENDOR_POOL"/);
    assert.match(mgrTodayHtml, />4</);

    // 2. /crm/leads: Agent is MINE-only, hides Kho chờ / Kho NLĐ Vendor nghỉ / self-claim / Chiến dịch
    const agentInitialFilters = readInitialLeadsFilters(
      new URLSearchParams("queue_state=QUEUED&pool_bucket=VENDOR_OFFBOARDING&campaign_id=c1"),
      false,
    );
    assert.equal(agentInitialFilters.queue_state, "");
    assert.equal(parseLeadsPoolBucketParam("VENDOR_OFFBOARDING", false), "ALL");
    const agentQuery = buildLeadsListQueryString(agentInitialFilters, {
      canManageCrm: false,
      page: 1,
      viewMode: "table",
    });
    assert.match(agentQuery, /(?:^|&)pool_view=MINE(?:&|$)/);
    assert.doesNotMatch(agentQuery, /VENDOR_OFFBOARDING/);
    assert.doesNotMatch(agentQuery, /campaign_id/);

    const sampleAssignedItem = {
      care_cycle_id: CYCLE_ID,
      contact_id: CONTACT_ID,
      full_name: "Đỗ Văn Cường",
      worker_code: "NLD-003",
      primary_phone: "0903000333",
      phone_masked: false,
      do_not_contact: false,
      queue_state: "ASSIGNED",
      stage: "NEW",
      assigned_app_user_id: AGENT_A_ID,
      assigned_display_name: "Nguyễn Thị Hoa",
      assigned_person_id: null,
      assigned_at: "2026-12-10T01:00:00.000Z",
      assignment_origin: "MANUAL_ASSIGN",
      priority_reclaim_due_at: null,
      previous_assigned_app_user_id: null,
      last_reclaim_reason: null,
      reclaimed_to_pool_count: 0,
      first_attempt_at: null,
      last_attempt_at: null,
      last_meaningful_touch_at: null,
      last_outcome_code: null,
      next_action_due_at: null,
      latest_source_channel: "OFFBOARDING",
      latest_source_at: "2026-12-10T00:00:00.000Z",
      target_project_id: "prj-a",
      target_project_name: "Dự án Luxshare Bắc Giang",
      target_industrial_park_id: null,
      target_industrial_park_name: null,
      target_brief_id: null,
      offboarding_origin_kind: null,
      offboarding_partner_name: null,
      stop_care_proposed_at: "2026-12-10T03:00:00.000Z",
      stop_care_proposed_reason_code: "NO_LONGER_INTERESTED",
      has_new_inbound_touch: false,
      reapplied_after_dnc: false,
      close_reason_code: null,
      closed_at: null,
      tags: [],
      version: 2,
      created_at: "2026-12-10T00:00:00.000Z",
    };

    const agentLeadsHtml = renderWithNotify(
      createElement(CrmLeadsWorkspace, {
        access: agentAccess,
        initialItems: [sampleAssignedItem],
        initialPoolCounts: { common_pool_queued: 18, general_queued: 14, vendor_offboarding_queued: 4 },
      }),
    );
    assert.match(agentLeadsHtml, /data-testid="crm-chip-mine"/);
    assert.doesNotMatch(agentLeadsHtml, /data-testid="crm-chip-common-pool"/);
    assert.doesNotMatch(agentLeadsHtml, /data-testid="crm-chip-vendor-pool"/);
    assert.doesNotMatch(agentLeadsHtml, /Kho chờ/);
    assert.doesNotMatch(agentLeadsHtml, /Kho NLĐ Vendor nghỉ/);
    assert.doesNotMatch(agentLeadsHtml, /Nhận chăm sóc/);
    assert.doesNotMatch(agentLeadsHtml, /Chiến dịch/);
    assert.doesNotMatch(agentLeadsHtml, /Nhân sự MKT/);
    assert.doesNotMatch(agentLeadsHtml, /Nguồn Vendor/);
    assert.match(agentLeadsHtml, /data-testid="crm-leads-stop-care-proposed-badge"/);
    assert.equal(
      (agentLeadsHtml.match(/data-testid="crm-leads-stop-care-proposed-badge"/g) ?? []).length,
      1,
      "Table row must render exactly 1 Đề xuất ngừng chăm sóc badge per proposed lead",
    );
    assert.match(agentLeadsHtml, /Đề xuất ngừng chăm sóc/);

    // Manager on /crm/leads sees separate "Kho Lead chung" & "Kho Vendor" chips
    const mgrLeadsHtml = renderWithNotify(
      createElement(CrmLeadsWorkspace, {
        access: managerAccess,
        initialItems: [sampleAssignedItem],
        initialPoolCounts: { common_pool_queued: 18, general_queued: 14, vendor_offboarding_queued: 4 },
      }),
    );
    assert.match(mgrLeadsHtml, /data-testid="crm-chip-common-pool"/);
    assert.match(mgrLeadsHtml, /Kho Lead chung/);
    assert.match(mgrLeadsHtml, /data-testid="crm-chip-vendor-pool"/);
    assert.match(mgrLeadsHtml, /Kho Vendor/);
    assert.doesNotMatch(mgrLeadsHtml, /Chiến dịch/);

    // 3. Pillar 3: CrmLeadDrawer blocks Agent CLOSED_NO_CONVERT & DNC, enables Đề xuất ngừng chăm sóc + Hủy đề xuất + offboarding info
    assert.equal(getOffboardingOriginBadge(null, null), null);
    assert.equal(getOffboardingOriginBadge(null, "VD Mạnh Hải"), null);

    const baseDrawerDetail = {
      cycle: {
        care_cycle_id: CYCLE_ID,
        contact_id: CONTACT_ID,
        queue_state: "ASSIGNED",
        stage: "CONTACTING",
        phone_masked: false,
        tags: [],
        assigned_app_user_id: AGENT_A_ID,
        assigned_display_name: "Nguyễn Thị Hoa",
        assigned_person_id: null,
        assigned_at: "2026-12-10T01:00:00.000Z",
        assignment_origin: "MANUAL_ASSIGN",
        priority_reclaim_due_at: null,
        previous_assigned_app_user_id: null,
        last_reclaim_reason: null,
        reclaimed_to_pool_count: 0,
        first_attempt_at: null,
        last_attempt_at: null,
        last_meaningful_touch_at: null,
        last_outcome_code: null,
        next_action_due_at: null,
        latest_source_channel: "OFFBOARDING",
        latest_source_at: "2026-12-10T00:00:00.000Z",
        target_project_id: null,
        target_project_name: null,
        target_industrial_park_id: null,
        target_industrial_park_name: null,
        target_brief_id: null,
        offboarding_origin_kind: null,
        offboarding_partner_name: null,
        offboarding_last_project_name: "Dự án Samsung Thái Nguyên",
        offboarding_last_off_date: "2026-09-20",
        days_since_off: 81,
        offboarding_leave_reason: "Chuyển về gần nhà",
        has_new_inbound_touch: false,
        reapplied_after_dnc: false,
        close_reason_code: null,
        close_note: null,
        closed_at: null,
        version: 2,
        created_at: "2026-12-10T00:00:00.000Z",
        updated_at: "2026-12-10T01:00:00.000Z",
      },
      protection_expires_at: "2099-12-24T01:00:00.000Z",
      contact: {
        contact_id: CONTACT_ID,
        full_name: "Đỗ Văn Cường",
        birth_year: 1995,
        gender: "Nam",
        desired_province_id: null,
        desired_industrial_park_id: null,
        desired_project_id: null,
        area_text: "Bắc Ninh",
        demand_note: null,
        do_not_contact: false,
        dnc_reason: null,
        dnc_marked_at: null,
        worker_id: null,
        worker_code: "NLD-003",
        version: 1,
      },
      phones: [
        {
          contact_phone_id: "ph-v",
          phone_normalized: "0903000333",
          is_primary: true,
          is_shared_phone: false,
          active: true,
        },
      ],
      lead_sources: [
        {
          lead_source_id: "src-off-1",
          source_channel: "OFFBOARDING",
          campaign_id: null,
          campaign_code: null,
          campaign_name: null,
          brief_id: null,
          application_id: null,
          offboarding_entry_id: null,
          external_ref: null,
          captured_at: "2026-12-10T00:00:00.000Z",
          raw_context: {},
        },
      ],
      attempts: [],
      appointments: [],
      conversions: [],
    };

    const agentDrawerHtml = renderWithNotify(
      createElement(CrmLeadDrawer, {
        careCycleId: CYCLE_ID,
        catalogs: SAMPLE_CATALOGS,
        access: {
          can_access: true,
          is_full_admin: false,
          roles: ["CRM_AGENT"],
          can_operate_leads: true,
          can_self_claim_queue: false,
          can_manage_crm: false,
          can_admin_crm: false,
          can_view_bod_analytics: false,
          actor_person_id: null,
        },
        initialDetail: baseDrawerDetail,
        initialStopCareOpen: true,
        onClose() {},
        onMutated() {},
      }),
    );
    // Agent cannot select CLOSED_NO_CONVERT or mark_do_not_contact
    assert.doesNotMatch(agentDrawerHtml, /value="CLOSED_NO_CONVERT"/);
    assert.doesNotMatch(agentDrawerHtml, /value="CONNECTED_DO_NOT_CONTACT"/);
    assert.doesNotMatch(agentDrawerHtml, /data-testid="crm-drawer-mark-dnc-checkbox"/);
    assert.doesNotMatch(agentDrawerHtml, /Đánh dấu Ngừng liên hệ/);
    // Agent sees Đề xuất ngừng chăm sóc with 4 agent reasons (excluding DISCIPLINARY_OR_INELIGIBLE)
    assert.match(agentDrawerHtml, /data-testid="crm-drawer-propose-stop-care-toggle"/);
    assert.match(agentDrawerHtml, /data-testid="crm-drawer-propose-stop-care-form"/);
    assert.match(agentDrawerHtml, /data-testid="crm-drawer-stop-care-reason"/);
    assert.match(agentDrawerHtml, /value="UNREACHABLE_OR_WRONG_NUMBER"/);
    assert.match(agentDrawerHtml, /value="NO_LONGER_INTERESTED"/);
    assert.match(agentDrawerHtml, /value="HAS_STABLE_JOB"/);
    assert.match(agentDrawerHtml, /value="OTHER"/);
    assert.doesNotMatch(agentDrawerHtml, /value="DISCIPLINARY_OR_INELIGIBLE"/);
    assert.match(
      agentDrawerHtml,
      /<textarea[^>]*maxLength="500"[^>]*data-testid="crm-drawer-stop-care-note"/i,
    );
    // Offboarding info displayed cleanly (dd/mm/yyyy) with Vendor partner redacted
    assert.match(agentDrawerHtml, /data-testid="crm-drawer-offboarding-info"/);
    assert.match(agentDrawerHtml, /Dự án Samsung Thái Nguyên/);
    assert.match(agentDrawerHtml, /20\/09\/2026/);
    assert.match(agentDrawerHtml, /Chuyển về gần nhà/);
    assert.doesNotMatch(agentDrawerHtml, /Nguồn Vendor/);
    assert.doesNotMatch(agentDrawerHtml, /VD Mạnh Hải/);

    // When stop_care_proposed_at is set: orange banner + Hủy đề xuất button appear
    const proposedDrawerHtml = renderWithNotify(
      createElement(CrmLeadDrawer, {
        careCycleId: CYCLE_ID,
        catalogs: SAMPLE_CATALOGS,
        access: {
          can_access: true,
          is_full_admin: false,
          roles: ["CRM_AGENT"],
          can_operate_leads: true,
          can_self_claim_queue: false,
          can_manage_crm: false,
          can_admin_crm: false,
          can_view_bod_analytics: false,
          actor_person_id: null,
        },
        initialDetail: {
          ...baseDrawerDetail,
          cycle: {
            ...baseDrawerDetail.cycle,
            stop_care_proposed_at: "2026-12-10T04:15:00.000Z",
            stop_care_proposed_by_display_name: "Nguyễn Thị Hoa",
            stop_care_proposed_reason_code: "HAS_STABLE_JOB",
            stop_care_proposed_note: "Khách đã làm công ty khác",
          },
        },
        onClose() {},
        onMutated() {},
      }),
    );
    assert.match(proposedDrawerHtml, /data-testid="crm-drawer-stop-care-proposed-badge"/);
    assert.match(proposedDrawerHtml, /data-testid="crm-drawer-stop-care-banner"/);
    assert.match(proposedDrawerHtml, /Đã có việc ổn định/);
    assert.match(proposedDrawerHtml, /Khách đã làm công ty khác/);
    assert.match(proposedDrawerHtml, /data-testid="crm-drawer-cancel-stop-care-btn"/);
    assert.match(proposedDrawerHtml, /Hủy đề xuất/);

    // Manager retains CLOSED_NO_CONVERT & mark_do_not_contact checkbox
    const mgrDrawerHtml = renderWithNotify(
      createElement(CrmLeadDrawer, {
        careCycleId: CYCLE_ID,
        catalogs: SAMPLE_CATALOGS,
        access: {
          can_access: true,
          is_full_admin: false,
          roles: ["CRM_MANAGER"],
          can_operate_leads: true,
          can_self_claim_queue: false,
          can_manage_crm: true,
          can_admin_crm: false,
          can_view_bod_analytics: true,
          actor_person_id: null,
        },
        initialDetail: {
          ...baseDrawerDetail,
          cycle: {
            ...baseDrawerDetail.cycle,
            offboarding_origin_kind: "VENDOR",
            offboarding_partner_name: "VD Mạnh Hải",
          },
        },
        onClose() {},
        onMutated() {},
      }),
    );
    assert.match(mgrDrawerHtml, /value="CLOSED_NO_CONVERT"/);
    assert.match(mgrDrawerHtml, /data-testid="crm-drawer-mark-dnc-checkbox"/);
    assert.doesNotMatch(mgrDrawerHtml, /data-testid="crm-drawer-propose-stop-care-toggle"/);
    assert.doesNotMatch(mgrDrawerHtml, /data-testid="crm-drawer-propose-stop-care-form"/);
    assert.match(mgrDrawerHtml, /Nguồn Vendor/);
    assert.match(mgrDrawerHtml, /VD Mạnh Hải/);

    // Quick-log hides DNC outcome for Agent and keeps it for Manager
    const agentQuickLogHtml = renderWithNotify(
      createElement(CrmQuickLogPopover, {
        careCycleId: CYCLE_ID,
        version: 1,
        currentStage: "CONTACTING",
        canManageCrm: false,
        availableTags: [],
        selectedTagIds: [],
        onSaved() {},
      }),
    );
    assert.doesNotMatch(agentQuickLogHtml, /Yêu cầu ngừng liên hệ/);

    const mgrQuickLogHtml = renderWithNotify(
      createElement(CrmQuickLogPopover, {
        careCycleId: CYCLE_ID,
        version: 1,
        currentStage: "CONTACTING",
        canManageCrm: true,
        availableTags: [],
        selectedTagIds: [],
        onSaved() {},
      }),
    );
    assert.match(mgrQuickLogHtml, /Yêu cầu ngừng liên hệ/);

    // New Lead Drawer hides Chiến dịch field completely
    const newLeadHtml = renderWithNotify(
      createElement(CrmNewLeadDrawer, {
        open: true,
        catalogs: SAMPLE_CATALOGS,
        onClose() {},
        onCreated() {},
      }),
    );
    assert.doesNotMatch(newLeadHtml, /Chiến dịch/i);
  });

  it("enforces Vietnamese UI copy hygiene across all CRM workspace components", () => {
    const crmDir = path.join(repoRoot, "src/components/crm");
    const tsxFiles = readdirSync(crmDir)
      .filter((name) => name.endsWith(".tsx"))
      .sort();
    assert.ok(tsxFiles.length >= 8, "Expected at least 8 CRM .tsx files");

    const forbiddenPatterns = [
      /tầng/i,
      /\(APPROVE\)/,
      /\(REJECT\)/,
      /Kho chờ QUEUED/,
      /\(QUEUED\)/,
      /Đưa vào QUEUED/,
      /\(ASSIGNED\)/,
      /\(RECLAIM_EXPIRED\)/,
      /\(ASSIGN\)/,
      /\(REASSIGN\)/,
      /\(DNC\)/,
      /sau DNC/,
      /\(10 màu\)/,
    ];

    for (const file of tsxFiles) {
      const content = readFileSync(path.join(crmDir, file), "utf8");
      for (const pattern of forbiddenPatterns) {
        assert.doesNotMatch(
          content,
          pattern,
          `Found forbidden internal jargon ${pattern} in src/components/crm/${file}`,
        );
      }
    }
  });
});

describe("CRM Hotfix 2 UI — Retire Joining, 4-Col Kanban, Re-engagement Phone, Today PM & Disputes", () => {
  it("retires WAITING_INTAKE/JOINING/CONNECTED_SCHEDULED_JOINING & 'Hẹn ra cổng' across all CRM UI files and enforces 4-col responsive Kanban CSS", () => {
    assert.deepEqual(
      [...CRM_KANBAN_STAGES],
      ["NEW", "CONTACTING", "INTERVIEW_SCHEDULED", "PENDING_INTAKE"],
    );
    assert.deepEqual(Object.keys(CRM_STAGE_LABELS), [
      "NEW",
      "CONTACTING",
      "INTERVIEW_SCHEDULED",
      "PENDING_INTAKE",
      "CONVERTED",
      "CLOSED_NO_CONVERT",
    ]);

    const crmDir = path.join(repoRoot, "src/components/crm");
    const uiFiles = readdirSync(crmDir)
      .filter((name) => /\.(tsx|ts|css)$/.test(name))
      .sort();
    const retiredPatterns = [
      /WAITING_INTAKE/,
      /["']JOINING["']/,
      /CONNECTED_SCHEDULED_JOINING/,
      /Hẹn ra cổng/i,
      /Phiếu hẹn ra cổng/i,
      /Ra cổng nhận việc/i,
      /Kanban 5 cột/i,
    ];
    for (const file of uiFiles) {
      const content = readFileSync(path.join(crmDir, file), "utf8");
      for (const pattern of retiredPatterns) {
        assert.doesNotMatch(
          content,
          pattern,
          `Found retired joining symbol/label ${pattern} in src/components/crm/${file}`,
        );
      }
    }

    // Responsive 4-col Kanban CSS guard (no min-width: 1320px; 4/2/1 col breakpoints; min-width: 0; glass skin)
    const sharedCss = readRel("src/components/crm/crm-shared.module.css");
    assert.doesNotMatch(sharedCss, /min-width:\s*1320px/);
    assert.match(sharedCss, /\.kanbanBoard\s*\{[\s\S]*?repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(
      sharedCss,
      /@media\s*\(max-width:\s*1279\.98px\)\s*\{[\s\S]*?\.kanbanBoard\s*\{[\s\S]*?repeat\(2,\s*minmax\(0,\s*1fr\)\)/,
    );
    assert.match(
      sharedCss,
      /@media\s*\(max-width:\s*767\.98px\)\s*\{[\s\S]*?\.kanbanBoard\s*\{[\s\S]*?minmax\(0,\s*1fr\)/,
    );
    assert.match(sharedCss, /\.kanbanColumn\s*\{[\s\S]*?min-width:\s*0[\s\S]*?overflow:\s*hidden/);
    assert.match(
      sharedCss,
      /\.kanbanColumnBody\s*\{[\s\S]*?min-height:\s*0[\s\S]*?overflow-y:\s*auto/,
    );
    assert.match(sharedCss, /\.kanbanCard\s*\{[\s\S]*?min-width:\s*0/);
    assert.match(sharedCss, /\.kanbanStageSelect\s*\{[\s\S]*?width:\s*100%[\s\S]*?min-width:\s*0[\s\S]*?max-width:\s*100%/);
    assert.match(sharedCss, /\.kanbanCardActions\s*\{[\s\S]*?flex-wrap:\s*nowrap/);
    assert.match(sharedCss, /html\[data-theme="hrpartner-glass"\]\)\s*\.kanbanColumn/);
    assert.match(sharedCss, /html\[data-theme="hrpartner-glass"\]\)\s*\.kanbanCard/);

    // Drawer SSR: historical CONNECTED_SCHEDULED_JOINING maps to "Chốt lịch phỏng vấn", CCCD-only convert block, INTERVIEW appointment form + bell event
    const drawerHtml = renderWithNotify(
      createElement(CrmLeadDrawer, {
        careCycleId: CYCLE_ID,
        catalogs: SAMPLE_CATALOGS,
        access: {
          can_access: true,
          is_full_admin: false,
          roles: ["CRM_AGENT"],
          can_operate_leads: true,
          can_self_claim_queue: true,
          can_manage_crm: false,
          can_admin_crm: false,
          can_view_bod_analytics: false,
          actor_person_id: null,
        },
        initialDetail: {
          cycle: {
            care_cycle_id: CYCLE_ID,
            contact_id: CONTACT_ID,
            queue_state: "ASSIGNED",
            stage: "INTERVIEW_SCHEDULED",
            phone_masked: false,
            tags: [],
            assigned_app_user_id: AGENT_A_ID,
            assigned_display_name: "Nguyễn Thị Hoa",
            assigned_person_id: null,
            assigned_at: "2026-12-10T01:00:00.000Z",
            assignment_origin: "MANUAL_ASSIGN",
            priority_reclaim_due_at: null,
            previous_assigned_app_user_id: null,
            last_reclaim_reason: null,
            reclaimed_to_pool_count: 0,
            first_attempt_at: "2026-12-10T01:05:00.000Z",
            last_attempt_at: "2026-12-10T01:05:00.000Z",
            last_meaningful_touch_at: "2026-12-10T01:05:00.000Z",
            last_outcome_code: "CONNECTED_SCHEDULED_JOINING",
            next_action_due_at: null,
            latest_source_channel: "WEB_PORTAL",
            latest_source_at: "2026-12-10T00:00:00.000Z",
            target_project_id: "prj-a",
            target_project_name: "Dự án Luxshare Bắc Giang",
            target_industrial_park_id: "ip-1",
            target_industrial_park_name: "KCN Vân Trung",
            target_brief_id: null,
            has_new_inbound_touch: false,
            reapplied_after_dnc: false,
            close_reason_code: null,
            close_note: null,
            closed_at: null,
            version: 2,
            created_at: "2026-12-10T00:00:00.000Z",
            updated_at: "2026-12-10T01:05:00.000Z",
          },
          protection_expires_at: "2099-12-24T01:00:00.000Z",
          contact: {
            contact_id: CONTACT_ID,
            full_name: "Lê Minh Hoàng",
            birth_year: 1998,
            gender: "Nam",
            desired_province_id: null,
            desired_industrial_park_id: "ip-1",
            desired_project_id: "prj-a",
            area_text: "Bắc Giang",
            demand_note: null,
            do_not_contact: false,
            dnc_reason: null,
            dnc_marked_at: null,
            worker_id: null,
            worker_code: null,
            version: 1,
          },
          phones: [
            {
              contact_phone_id: "ph-1",
              phone_normalized: "0912345678",
              is_primary: true,
              is_shared_phone: false,
              active: true,
            },
          ],
          lead_sources: [],
          attempts: [
            {
              attempt_id: "att-hist-1",
              actor_app_user_id: AGENT_A_ID,
              actor_display_name: "Nguyễn Thị Hoa",
              channel: "CALL",
              direction: "OUTBOUND",
              outcome_code: "CONNECTED_SCHEDULED_JOINING",
              is_meaningful_two_way: true,
              summary_note: "Lịch hẹn cũ trước Hotfix 2",
              next_action_due_at: null,
              created_at: "2026-12-10T01:05:00.000Z",
            },
          ],
          appointments: [],
          conversions: [],
        },
        onClose() {},
        onMutated() {},
      }),
    );

    assert.match(drawerHtml, /Chốt nhận việc theo CCCD \(12 số\)/);
    assert.doesNotMatch(drawerHtml, /Hẹn ra cổng/);
    assert.match(drawerHtml, /Đặt lịch gọi lại &amp; Hẹn phỏng vấn/);
    assert.match(drawerHtml, /Chốt lịch phỏng vấn/);
    assert.match(drawerHtml, /SĐT liên hệ tại dự án/);
    assert.match(drawerHtml, /data-testid="crm-drawer-open-dispute-btn"/);

    const drawerSrc = readRel("src/components/crm/crm-lead-drawer.tsx");
    assert.match(drawerSrc, /bi:crm-notifications-changed/);
    assert.match(
      drawerSrc,
      /initialPhone=\{detail\.cycle\.phone_masked \? "" : \(primaryPhone \?\? ""\)\}/,
    );
    assert.match(
      drawerSrc,
      /initialCareCycleId=\{\s*detail\.cycle\.phone_masked \? null : detail\.cycle\.care_cycle_id\s*\}/,
    );
    const inboxSrc = readRel("src/components/crm/crm-inbox-workspace.tsx");
    assert.match(inboxSrc, /bi:crm-notifications-changed/);
    assert.match(inboxSrc, /Đặt lịch gọi lại &amp; Hẹn phỏng vấn/);

    // Leads workspace SSR: Kanban 4 cột + Khiếu nại ghi công toolbar CTA
    const leadsHtml = renderWithNotify(
      createElement(CrmLeadsWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: false,
          canViewBodAnalytics: false,
        },
      }),
    );
    assert.match(leadsHtml, /Kanban 4 cột/);
    assert.match(leadsHtml, /data-testid="crm-leads-open-dispute-btn"/);
    assert.match(leadsHtml, /Khiếu nại ghi công/);
  });

  it("renders 'Có số điện thoại' checked by default and Vietnamese wait-time labels in Re-engagement & Settings", () => {
    const htmlWithPhone = renderWithNotify(
      createElement(CrmReEngagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: false,
        },
        initialPolicyData: {
          policy: SAMPLE_POLICY,
          presets: [],
        },
        initialCatalogs: SAMPLE_CATALOGS,
        initialCandidates: [],
        initialAppliedPolicy: {
          min_off_days: 30,
          recare_cooldown_days: 15,
          excluded_keywords: ["sa thải"],
          only_with_phone: true,
        },
      }),
    );

    const cbMatch = htmlWithPhone.match(
      /<input[^>]*data-testid="crm-reengagement-only-with-phone"[^>]*>/,
    );
    assert.ok(cbMatch, "Expected crm-reengagement-only-with-phone checkbox");
    assert.match(cbMatch[0], /\bchecked\b/);
    assert.match(htmlWithPhone, /Có số điện thoại/);
    assert.match(htmlWithPhone, /Thời gian chờ gọi lại \(ngày\)/);
    assert.match(
      htmlWithPhone,
      /Số ngày tạm ẩn NLĐ sau khi vừa kết thúc một đợt chăm sóc để tránh gọi lặp lại/,
    );
    assert.match(htmlWithPhone, /chờ gọi lại <strong[^>]*>15<\/strong> ngày/);
    assert.match(htmlWithPhone, /chỉ hồ sơ có SĐT/);
    assert.doesNotMatch(htmlWithPhone.replace(/<[^>]+>/g, " "), /Cooldown/i);

    const htmlAllPhones = renderWithNotify(
      createElement(CrmReEngagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: false,
          canViewBodAnalytics: false,
        },
        initialPolicyData: {
          policy: SAMPLE_POLICY,
          presets: [],
        },
        initialCatalogs: SAMPLE_CATALOGS,
        initialCandidates: [],
        initialAppliedPolicy: {
          min_off_days: 30,
          recare_cooldown_days: 15,
          excluded_keywords: [],
          only_with_phone: false,
        },
      }),
    );
    assert.doesNotMatch(htmlAllPhones, /chỉ hồ sơ có SĐT/);

    const reengageSrc = readRel("src/components/crm/crm-re-engagement-workspace.tsx");
    assert.match(reengageSrc, /params\.set\("only_with_phone"/);
    assert.match(
      reengageSrc,
      /typeof p\.only_with_phone === "boolean" \? p\.only_with_phone : true/,
    );

    // Settings tab Vietnamese labels (no raw "Cooldown")
    const settingsHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialTab: "settings",
        initialPolicyData: SAMPLE_POLICY,
        initialFullAccess: {
          can_access: true,
          is_full_admin: false,
          roles: ["CRM_ADMIN"],
          can_operate_leads: true,
          can_self_claim_queue: true,
          can_manage_crm: true,
          can_admin_crm: true,
          can_view_bod_analytics: true,
          actor_person_id: null,
        },
      }),
    );
    assert.match(settingsHtml, /Chính sách Bảo hộ (&|&amp;) Phân phối Lead/);
    assert.doesNotMatch(settingsHtml, /Thời gian chờ gọi lại sau nghỉ việc/);
    assert.doesNotMatch(settingsHtml, /pol-off-days/);
    assert.match(
      settingsHtml,
      /Thời gian chờ mở lại đợt chăm sóc mới sau khi đóng \(ngày, 0\.\.365\)/,
    );
    assert.doesNotMatch(settingsHtml, /Cooldown/i);
  });

  it("renders 'Ứng viên hẹn đến dự án tôi quản lý' on CrmTodayWorkspace when non-empty and hides when empty", () => {
    const baseToday = {
      today_vn: "2026-12-10",
      counts: {
        overdue_callbacks: 1,
        due_today_callbacks: 2,
        new_inbound_touches: 3,
        today_interviews: 2,
        today_joinings: 0,
        my_assigned_open: 5,
        queued_available: 10,
        vendor_queued_available: 2,
        pending_reconcile: 1,
      },
      due_cycles: [],
      today_appointments: [],
    };

    const withPmApptsHtml = renderWithNotify(
      createElement(CrmTodayWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: false,
          canViewBodAnalytics: false,
        },
        initialToday: {
          ...baseToday,
          today_appointments: [
            {
              appointment_id: "my-own-appt-2",
              care_cycle_id: "50000000-0000-4000-8000-000000000099",
              contact_id: "60000000-0000-4000-8000-000000000099",
              full_name: "Trần Thị Mai",
              appointment_kind: "INTERVIEW",
              status: "SCHEDULED",
              scheduled_at: "2026-12-11T01:00:00.000Z",
              scheduled_date_vn: "2026-12-11",
              target_project_id: "prj-b",
              target_project_name: "Dự án Goertek Bắc Ninh",
              handoff_phone_normalized: "0977333444",
              note: "Đã xác nhận đi sáng mai",
              version: 1,
            },
          ],
          managed_project_appointments: [
            {
              appointment_id: "pm-appt-1",
              care_cycle_id: CYCLE_ID,
              contact_id: CONTACT_ID,
              full_name: "Nguyễn Văn Minh",
              phone_normalized: "0988111222",
              worker_code: "NLD-00777",
              scheduled_at: "2026-12-10T02:30:00.000Z",
              project_id: "prj-a",
              project_name: "Dự án Luxshare Bắc Giang",
              assigned_app_user_id: AGENT_A_ID,
              assigned_display_name: "Nguyễn Thị Hoa",
              location_text: "Cổng B khu công nghiệp",
              note: "Mang theo CCCD gốc",
            },
            {
              appointment_id: "pm-appt-2",
              care_cycle_id: "50000000-0000-4000-8000-000000000099",
              contact_id: "60000000-0000-4000-8000-000000000099",
              full_name: "Trần Thị Mai",
              phone_normalized: "0977333444",
              worker_code: null,
              scheduled_at: "2026-12-11T01:00:00.000Z",
              project_id: "prj-b",
              project_name: "Dự án Goertek Bắc Ninh",
              assigned_app_user_id: AGENT_B_ID,
              assigned_display_name: "Trần Văn Nam",
              location_text: null,
              note: "Đã xác nhận đi sáng mai",
            },
          ],
        },
      }),
    );

    assert.match(withPmApptsHtml, /data-testid="crm-today-managed-project-appointments"/);
    assert.match(withPmApptsHtml, /Ứng viên hẹn đến dự án tôi quản lý/);
    assert.match(withPmApptsHtml, /Nguyễn Văn Minh/);
    // Non-manager PM cannot click another advisor's cycle into CrmLeadDrawer (avoids 403), but CAN click own cycle
    const pmSection = withPmApptsHtml.slice(
      withPmApptsHtml.indexOf('data-testid="crm-today-managed-project-appointments"'),
    );
    assert.match(pmSection, /<span[^>]*>Nguyễn Văn Minh<\/span>/);
    assert.doesNotMatch(pmSection, /<button[^>]*>Nguyễn Văn Minh<\/button>/);
    assert.match(pmSection, /<button[^>]*>Trần Thị Mai<\/button>/);
    // Manager CAN click any managed-project appointment into CrmLeadDrawer
    const managerPmHtml = renderWithNotify(
      createElement(CrmTodayWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialToday: {
          ...baseToday,
          managed_project_appointments: [
            {
              appointment_id: "pm-appt-1",
              care_cycle_id: CYCLE_ID,
              contact_id: CONTACT_ID,
              full_name: "Nguyễn Văn Minh",
              phone_normalized: "0988111222",
              worker_code: "NLD-00777",
              scheduled_at: "2026-12-10T02:30:00.000Z",
              project_id: "prj-a",
              project_name: "Dự án Luxshare Bắc Giang",
              assigned_app_user_id: AGENT_A_ID,
              assigned_display_name: "Nguyễn Thị Hoa",
              location_text: null,
              note: null,
            },
          ],
        },
      }),
    );
    assert.match(managerPmHtml, /<button[^>]*>Nguyễn Văn Minh<\/button>/);
    assert.match(withPmApptsHtml, /0988111222/);
    assert.match(withPmApptsHtml, /NLD-00777/);
    assert.match(withPmApptsHtml, /Dự án Luxshare Bắc Giang/);
    assert.match(withPmApptsHtml, /Nguyễn Thị Hoa/);
    assert.match(withPmApptsHtml, /Cổng B khu công nghiệp/);
    assert.match(withPmApptsHtml, /Mang theo CCCD gốc/);
    assert.match(withPmApptsHtml, /href="tel:0988111222"/);
    assert.match(withPmApptsHtml, /href="https:\/\/zalo\.me\/0988111222"/);
    assert.match(withPmApptsHtml, /href="\/direct-entry\/workers\?search=NLD-00777"/);
    assert.match(withPmApptsHtml, /href="\/direct-entry\/workers\?search=0977333444"/);
    assert.match(withPmApptsHtml, /Nhập hồ sơ NLĐ/);
    assert.doesNotMatch(withPmApptsHtml, /Hẹn ra cổng/);

    const emptyPmApptsHtml = renderWithNotify(
      createElement(CrmTodayWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: false,
          canViewBodAnalytics: false,
        },
        initialToday: {
          ...baseToday,
          managed_project_appointments: [],
        },
      }),
    );
    assert.doesNotMatch(
      emptyPmApptsHtml,
      /data-testid="crm-today-managed-project-appointments"/,
    );
  });

  it("renders CrmDisputeDialog for Agents and Manager Attribution Disputes panel in 'Đối soát & Khiếu nại' tab", () => {
    assert.match(crmUiErrorMessage("DISPUTE_NOT_FOUND"), /khiếu nại/i);
    assert.match(crmUiErrorMessage("DISPUTE_ALREADY_OPEN"), /đang chờ duyệt/i);
    assert.match(crmUiErrorMessage("DISPUTE_NOT_OPEN"), /đã được xử lý/i);
    assert.equal(disputeStatusBadge("OPEN").tone, "warning");
    assert.equal(disputeStatusBadge("APPROVED_FOR_CLAIMANT").tone, "success");
    assert.equal(disputeStatusBadge("REJECTED").tone, "danger");

    // Agent Dispute Modal SSR
    const dialogHtml = renderWithNotify(
      createElement(CrmDisputeDialog, {
        open: true,
        onOpenChange() {},
        initialPhone: "0912345678",
        initialCareCycleId: CYCLE_ID,
        initialCandidateName: "Lê Minh Hoàng",
        initialLookupItems: [
          {
            entry_id: "ent-dispute-1",
            worker_code: "NLD-00555",
            employee_code: "NV-555",
            worker_name: "Lê Minh Hoàng",
            project_id: "prj-a",
            project_name: "Dự án Luxshare Bắc Giang",
            first_work_date: "2026-12-08",
            entry_recruiter_id: AGENT_B_ID,
            entry_recruiter_name: "Trần Văn Nam",
            crm_conversion_id: "conv-1",
            crm_conversion_status: "CONFIRMED",
            crm_owner_app_user_id: AGENT_B_ID,
            crm_owner_name: "Trần Văn Nam",
            has_open_dispute_by_me: false,
          },
          {
            entry_id: "ent-dispute-2",
            worker_code: "NLD-00556",
            employee_code: "NV-556",
            worker_name: "Lê Minh Hoàng",
            project_id: "prj-b",
            project_name: "Dự án Goertek Bắc Ninh",
            first_work_date: "2026-12-01",
            entry_recruiter_id: AGENT_B_ID,
            entry_recruiter_name: "Trần Văn Nam",
            crm_conversion_id: null,
            crm_conversion_status: null,
            crm_owner_app_user_id: null,
            crm_owner_name: null,
            has_open_dispute_by_me: true,
          },
        ],
        initialDisputes: [
          {
            dispute_id: "disp-hist-1",
            entry_id: "ent-dispute-2",
            worker_code: "NLD-00556",
            employee_code: "NV-556",
            worker_name: "Lê Minh Hoàng",
            project_id: "prj-b",
            project_name: "Dự án Goertek Bắc Ninh",
            first_work_date: "2026-12-01",
            care_cycle_id: CYCLE_ID,
            conversion_id: null,
            claimant_app_user_id: AGENT_A_ID,
            claimant_display_name: "Nguyễn Thị Hoa",
            current_entry_recruiter_id: AGENT_B_ID,
            current_entry_recruiter_name: "Trần Văn Nam",
            current_crm_owner_app_user_id: AGENT_A_ID,
            current_crm_owner_display_name: "Nguyễn Thị Hoa",
            status: "APPROVED_FOR_CLAIMANT",
            reason: "Tôi đã gọi và hẹn ứng viên phỏng vấn từ 05/12",
            evidence_snapshot: {},
            resolution_note: "Đã kiểm tra lịch sử cuộc gọi và chấp nhận chuyển ghi công",
            resolved_by_app_user_id: "90000000-0000-4000-8000-000000000001",
            resolved_by_display_name: "Quản lý Lan",
            resolved_at: "2026-12-09T09:00:00.000Z",
            version: 2,
            created_at: "2026-12-09T02:00:00.000Z",
            updated_at: "2026-12-09T09:00:00.000Z",
          },
        ],
      }),
    );

    assert.match(dialogHtml, /data-testid="crm-dispute-dialog"/);
    assert.match(dialogHtml, /data-testid="crm-dispute-lookup-input"/);
    assert.match(dialogHtml, /data-testid="crm-dispute-lookup-results"/);
    assert.match(dialogHtml, /NLD-00555/);
    assert.match(dialogHtml, /NV-555/);
    assert.match(dialogHtml, /Dự án Luxshare Bắc Giang/);
    assert.match(dialogHtml, /Trần Văn Nam/);
    assert.match(dialogHtml, /Bạn đã gửi khiếu nại đang chờ duyệt/);
    assert.match(dialogHtml, /data-testid="crm-dispute-reason-input"/);
    assert.match(dialogHtml, /minLength="10"/i);
    assert.match(dialogHtml, /maxLength="1500"/i);
    assert.match(dialogHtml, /data-testid="crm-dispute-my-list"/);
    assert.match(dialogHtml, /Khiếu nại của tôi/);
    assert.match(dialogHtml, /Đã chấp nhận ghi công/);
    assert.match(dialogHtml, /Đã kiểm tra lịch sử cuộc gọi và chấp nhận chuyển ghi công/);

    const disputeSrc = readRel("src/components/crm/crm-dispute-dialog.tsx");
    assert.match(disputeSrc, /idempotencyKey:/);
    assert.match(disputeSrc, /bi:crm-notifications-changed/);

    // Manager tab rename + Attribution Disputes panel SSR
    const managerTabs = resolveManagementVisibleTabs({
      canManageCrm: true,
      canViewBodAnalytics: true,
    });
    const reconcileTab = managerTabs.find((t) => t.key === "reconcile");
    assert.equal(reconcileTab?.label, "Đối soát & Khiếu nại");

    const openDispute = {
      dispute_id: "disp-open-1",
      entry_id: "ent-dispute-1",
      worker_code: "NLD-00555",
      employee_code: "NV-555",
      worker_name: "Lê Minh Hoàng",
      project_id: "prj-a",
      project_name: "Dự án Luxshare Bắc Giang",
      first_work_date: "2026-12-08",
      care_cycle_id: CYCLE_ID,
      conversion_id: "conv-1",
      claimant_app_user_id: AGENT_A_ID,
      claimant_display_name: "Nguyễn Thị Hoa",
      current_entry_recruiter_id: AGENT_B_ID,
      current_entry_recruiter_name: "Trần Văn Nam",
      current_crm_owner_app_user_id: AGENT_B_ID,
      current_crm_owner_display_name: "Trần Văn Nam",
      status: "OPEN",
      reason: "Tôi đã chăm sóc ứng viên qua Zalo OA và đặt lịch phỏng vấn trước ngày vào làm",
      evidence_snapshot: {
        contact_attempts_count: 3,
        recent_attempts: [
          {
            attempt_id: "att-1",
            actor_app_user_id: AGENT_A_ID,
            actor_display_name: "Nguyễn Thị Hoa",
            channel: "CALL",
            direction: "OUTBOUND",
            outcome_code: "CONNECTED_SCHEDULED_INTERVIEW",
            is_meaningful_two_way: true,
            summary_note: "Chốt lịch phỏng vấn sáng 08/12",
            created_at: "2026-12-07T03:00:00.000Z",
          },
        ],
        appointments_count: 1,
        appointments: [
          {
            appointment_id: "ap-1",
            appointment_kind: "INTERVIEW",
            status: "SCHEDULED",
            scheduled_at: "2026-12-08T01:30:00.000Z",
            target_project_id: "prj-a",
            handoff_phone_normalized: "0912345678",
            note: "Hẹn cổng 2",
            created_by_app_user_id: AGENT_A_ID,
          },
        ],
        chat_messages_count: 2,
        recent_chat_messages: [
          {
            message_id: "m-1",
            conversation_id: CONV_ID,
            sender_kind: "OUTBOUND_AGENT",
            sender_app_user_id: AGENT_A_ID,
            sender_display_name: "Nguyễn Thị Hoa",
            content_type: "TEXT",
            body_text: "Em qua phỏng vấn sáng mai nhé",
            created_at: "2026-12-07T04:00:00.000Z",
          },
        ],
      },
      resolution_note: null,
      resolved_by_app_user_id: null,
      resolved_by_display_name: null,
      resolved_at: null,
      version: 1,
      created_at: "2026-12-09T02:00:00.000Z",
      updated_at: "2026-12-09T02:00:00.000Z",
    };

    const mgrReconcileHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialTab: "reconcile",
        initialDisputes: [openDispute],
      }),
    );

    assert.match(mgrReconcileHtml, /Đối soát &amp; Khiếu nại/);
    assert.match(mgrReconcileHtml, /data-testid="crm-disputes-manager-section"/);
    assert.match(mgrReconcileHtml, /data-testid="crm-disputes-filter-OPEN"/);
    assert.match(mgrReconcileHtml, /data-testid="crm-disputes-filter-ALL"/);
    assert.match(mgrReconcileHtml, /data-testid="crm-disputes-filter-APPROVED_FOR_CLAIMANT"/);
    assert.match(mgrReconcileHtml, /data-testid="crm-disputes-filter-REJECTED"/);
    assert.match(mgrReconcileHtml, /Chốt lịch phỏng vấn/);
    assert.match(mgrReconcileHtml, /Em qua phỏng vấn sáng mai nhé/);
    assert.match(mgrReconcileHtml, /NLD-00555/);
    assert.match(mgrReconcileHtml, /NV-555/);
    assert.match(mgrReconcileHtml, /Dự án Luxshare Bắc Giang/);
    assert.match(mgrReconcileHtml, /data-testid="crm-dispute-note-disp-open-1"/);
    assert.match(mgrReconcileHtml, /data-testid="crm-dispute-approve-disp-open-1"/);
    assert.match(mgrReconcileHtml, /Đồng ý &amp; Tự động cập nhật/);
    assert.match(mgrReconcileHtml, /data-testid="crm-dispute-reject-disp-open-1"/);
    assert.match(mgrReconcileHtml, /Bác khiếu nại/);
    assert.match(mgrReconcileHtml, /Mở hồ sơ NLĐ/);
    assert.match(mgrReconcileHtml, /href="\/direct-entry\/workers\?search=NLD-00555"/);
    assert.doesNotMatch(mgrReconcileHtml, /direct_entries/);

    const mgmtSrc = readRel("src/components/crm/crm-management-workspace.tsx");
    assert.match(mgmtSrc, /\/api\/crm\/disputes\/\$\{dispute\.dispute_id\}\/resolve/);
    assert.match(mgmtSrc, /expected_version:\s*dispute\.version/);
    assert.match(mgmtSrc, /bi:crm-notifications-changed/);
  });

  it("Pillar 1.3 & UI hygiene: redirects /crm/re-engagement cleanly via 4-way matrix, keeps zero dead links, and enforces zero retired labels & responsive overflow CSS", () => {
    const pageSrc = readRel("src/app/crm/re-engagement/page.tsx");
    assert.match(pageSrc, /DIRECT_ENTRY_API_ENABLED !== "true"/);
    assert.match(pageSrc, /resolveActorForRequest/);
    assert.match(pageSrc, /decideSessionPageAccess/);
    assert.match(pageSrc, /crmAccess\?\.canManageCrm\s*\?\s*"\/crm\/management\?tab=queue"/);
    assert.match(pageSrc, /crmAccess\?\.canOperateLeads\s*\?\s*"\/crm\/leads"/);
    assert.match(pageSrc, /crmAccess\?\.canViewBodAnalytics\s*\?\s*"\/crm\/management\?tab=analytics"/);
    assert.match(pageSrc, /:\s*"\/dashboard"/);

    // Verify no CRM component renders an ungated link to /crm/re-engagement
    const crmDir = path.join(repoRoot, "src/components/crm");
    for (const file of readdirSync(crmDir).filter((name) => name.endsWith(".tsx"))) {
      const src = readFileSync(path.join(crmDir, file), "utf8");
      assert.doesNotMatch(
        src,
        /\/crm\/re-engagement/,
        `${file} must not expose dead /crm/re-engagement links to CRM_AGENT`,
      );
    }

    // Active CRM workspace files must have zero retired "Nhân sự MKT" / "Đang phụ trách" / "Chiến dịch" UI copy
    const activeFiles = [
      "src/app/crm/management/page.tsx",
      "src/components/crm/crm-today-workspace.tsx",
      "src/components/crm/crm-leads-workspace.tsx",
      "src/components/crm/crm-inbox-workspace.tsx",
      "src/components/crm/crm-lead-drawer.tsx",
      "src/components/crm/crm-quick-log-popover.tsx",
      "src/components/crm/crm-new-lead-drawer.tsx",
      "src/components/crm/crm-management-workspace.tsx",
    ];
    for (const relPath of activeFiles) {
      const src = readRel(relPath);
      assert.doesNotMatch(src, /Nhân sự MKT|Nhân viên MKT|NV MKT/, `${relPath} must use Nhân viên phụ trách`);
      assert.doesNotMatch(src, /Đang phụ trách/, `${relPath} must use Đã giao nhân viên`);
      assert.doesNotMatch(src, /Chiến dịch|chiến dịch/, `${relPath} must hide Campaign UI`);
    }

    // Responsive zero-overflow CSS guards across all CRM stylesheets
    for (const cssRel of [
      "src/components/crm/crm-management.module.css",
      "src/components/crm/crm-shared.module.css",
      "src/components/crm/crm-inbox.module.css",
    ]) {
      const css = readRel(cssRel);
      assert.match(css, /overflow-x:\s*clip/);
      assert.match(css, /min-width:\s*0/);
      assert.match(css, /min-height:\s*2\.75rem/);
    }
  });

  it("Item 2 & Item 3: CrmLeadDrawer hides CCCD/name/DOB inputs for linked CCCD_12 profiles, requires Dự án bàn giao vào làm *, maps handoff errors, and dispatches notification refresh", () => {
    const baseDetail = {
      cycle: {
        care_cycle_id: CYCLE_ID,
        contact_id: "ct-handoff-1",
        queue_state: "ASSIGNED",
        stage: "CONTACTING",
        phone_masked: false,
        tags: [],
        assigned_app_user_id: AGENT_A_ID,
        assigned_display_name: "Nguyễn Thị Hoa",
        assigned_person_id: null,
        assigned_at: "2026-12-10T01:00:00.000Z",
        assignment_origin: "PRIORITY_OFFBOARDING_RECRUITER",
        priority_reclaim_due_at: null,
        previous_assigned_app_user_id: null,
        last_reclaim_reason: null,
        reclaimed_to_pool_count: 0,
        first_attempt_at: null,
        last_attempt_at: null,
        last_meaningful_touch_at: null,
        last_outcome_code: null,
        next_action_due_at: null,
        latest_source_channel: "OFFBOARDING",
        latest_source_at: "2026-12-10T01:00:00.000Z",
        target_project_id: null,
        target_project_name: null,
        target_industrial_park_id: null,
        target_industrial_park_name: null,
        target_brief_id: null,
        has_new_inbound_touch: false,
        reapplied_after_dnc: false,
        close_reason_code: null,
        close_note: null,
        closed_at: null,
        version: 1,
        created_at: "2026-12-10T01:00:00.000Z",
        updated_at: "2026-12-10T01:00:00.000Z",
      },
      protection_expires_at: "2027-01-10T01:00:00.000Z",
      contact: {
        contact_id: "ct-handoff-1",
        full_name: "Nguyễn Văn A",
        birth_year: 1995,
        gender: "Nam",
        desired_province_id: null,
        desired_industrial_park_id: null,
        desired_project_id: null,
        area_text: "Bắc Ninh",
        demand_note: null,
        do_not_contact: false,
        dnc_reason: null,
        dnc_marked_at: null,
        worker_id: "wk-2947",
        worker_code: "NLD-0002947",
        version: 1,
      },
      linked_worker_profile: {
        worker_id: "wk-2947",
        worker_code: "NLD-0002947",
        has_cccd_12: true,
        national_id_12: "001200012345",
        display_name: "Nguyễn Văn A",
        date_of_birth: "1995-03-15",
        gender: "Nam",
        address: "Bắc Ninh",
      },
      phones: [
        {
          contact_phone_id: "ph-1",
          phone_normalized: "0912345678",
          is_primary: true,
          is_shared_phone: false,
          active: true,
        },
      ],
      lead_sources: [],
      attempts: [],
      appointments: [],
      conversions: [],
    };

    const linkedDrawerHtml = renderWithNotify(
      createElement(CrmLeadDrawer, {
        careCycleId: CYCLE_ID,
        catalogs: SAMPLE_CATALOGS,
        access: {
          can_access: true,
          can_operate_leads: true,
          can_manage_crm: false,
          can_view_bod_analytics: false,
          can_admin_policy: false,
          can_manage_campaigns: false,
          can_manage_tags: false,
          can_view_all_leads: false,
          can_manage_reconcile: false,
          can_enqueue_offboarding: false,
          can_self_claim_queue: false,
          roles: ["CRM_AGENT"],
        },
        initialDetail: baseDetail,
        onClose() {},
        onMutated() {},
      }),
    );

    assert.match(linkedDrawerHtml, /data-testid="crm-linked-cccd-summary"/);
    assert.match(linkedDrawerHtml, /Đã gắn hồ sơ gốc/);
    assert.match(linkedDrawerHtml, /NLD-0002947/);
    assert.match(linkedDrawerHtml, /001200012345/);
    assert.match(linkedDrawerHtml, /Nguyễn Văn A/);
    assert.doesNotMatch(linkedDrawerHtml, /data-testid="crm-drawer-tier1-cccd"/);
    assert.doesNotMatch(linkedDrawerHtml, /data-testid="crm-drawer-tier1-name"/);
    assert.doesNotMatch(linkedDrawerHtml, /\+ Thêm ngày sinh, giới tính, địa chỉ/);
    assert.match(linkedDrawerHtml, /Dự án bàn giao vào làm \*/);
    assert.match(linkedDrawerHtml, /data-testid="crm-drawer-tier1-project-hint"/);
    assert.match(linkedDrawerHtml, /Bàn giao QLDA tiếp nhận/);
    assert.match(linkedDrawerHtml, /disabled=""[^>]*data-testid="crm-drawer-tier1-submit"/);

    // Unlinked lead keeps CCCD + name inputs AND still requires Dự án bàn giao vào làm *
    const unlinkedDrawerHtml = renderWithNotify(
      createElement(CrmLeadDrawer, {
        careCycleId: CYCLE_ID,
        catalogs: SAMPLE_CATALOGS,
        access: {
          can_access: true,
          can_operate_leads: true,
          can_manage_crm: false,
          can_view_bod_analytics: false,
          can_admin_policy: false,
          can_manage_campaigns: false,
          can_manage_tags: false,
          can_view_all_leads: false,
          can_manage_reconcile: false,
          can_enqueue_offboarding: false,
          can_self_claim_queue: false,
          roles: ["CRM_AGENT"],
        },
        initialDetail: {
          ...baseDetail,
          cycle: {
            ...baseDetail.cycle,
            target_project_id: "prj-a",
            target_project_name: "Dự án A",
          },
          contact: {
            ...baseDetail.contact,
            worker_id: null,
            worker_code: null,
          },
          linked_worker_profile: null,
        },
        onClose() {},
        onMutated() {},
      }),
    );

    assert.doesNotMatch(unlinkedDrawerHtml, /data-testid="crm-linked-cccd-summary"/);
    assert.match(unlinkedDrawerHtml, /data-testid="crm-drawer-tier1-cccd"/);
    assert.match(unlinkedDrawerHtml, /data-testid="crm-drawer-tier1-name"/);
    assert.match(unlinkedDrawerHtml, /Dự án bàn giao vào làm \*/);
    assert.match(unlinkedDrawerHtml, /Chốt nhận việc &amp; Bàn giao QLDA/);
    assert.doesNotMatch(unlinkedDrawerHtml, /disabled=""[^>]*data-testid="crm-drawer-tier1-submit"/);

    const drawerSrc = readRel("src/components/crm/crm-lead-drawer.tsx");
    assert.match(drawerSrc, /use_linked_worker_cccd:\s*true/);
    assert.match(
      drawerSrc,
      /handleSaveTier1[\s\S]*window\.dispatchEvent\(new Event\("bi:crm-notifications-changed"\)\)/,
    );

    const helpersSrc = readRel("src/components/crm/crm-client-helpers.ts");
    assert.match(helpersSrc, /TARGET_PROJECT_REQUIRED:/);
    assert.match(helpersSrc, /HANDOFF_NOT_PENDING:/);
    assert.match(helpersSrc, /MISMATCH_NOT_PENDING:/);
    assert.match(helpersSrc, /DISPUTE_OPEN_CANNOT_ACKNOWLEDGE:/);
  });

  it("Column 4 PENDING_INTAKE ('Chờ dự án tiếp nhận') filters queue_state=OPEN by default, suppresses false overdue, and renders dual-parameter mismatch alert + Đồng ý kết quả / Khiếu nại ghi công", () => {
    const baseFilters = readInitialLeadsFilters(new URLSearchParams());
    const defaultQuery = buildLeadsListQueryString(baseFilters, {
      canManageCrm: true,
      page: 1,
      viewMode: "kanban",
    });
    assert.match(defaultQuery, /(?:^|&)queue_state=OPEN(?:&|$)/);

    const convertedQuery = buildLeadsListQueryString(
      { ...baseFilters, stage: "CONVERTED" },
      { canManageCrm: true, page: 1, viewMode: "table" },
    );
    assert.doesNotMatch(convertedQuery, /queue_state=OPEN/);

    const agentAccess = {
      can_access: true,
      can_operate_leads: true,
      can_manage_crm: false,
      can_view_bod_analytics: false,
      can_admin_policy: false,
      can_manage_campaigns: false,
      can_manage_tags: false,
      can_view_all_leads: false,
      can_manage_reconcile: false,
      can_enqueue_offboarding: false,
      can_self_claim_queue: false,
      roles: ["CRM_AGENT"],
    };

    const waitingCardItem = {
      care_cycle_id: CYCLE_ID,
      contact_id: CONTACT_ID,
      full_name: "Chu Hải Thuận",
      worker_code: "NLD-0002947",
      primary_phone: "0868282626",
      phone_masked: false,
      do_not_contact: false,
      queue_state: "ASSIGNED",
      stage: "PENDING_INTAKE",
      assigned_app_user_id: AGENT_A_ID,
      assigned_display_name: "Nguyễn Kim Tú",
      assigned_person_id: null,
      assigned_at: "2026-12-11T03:00:00.000Z",
      assignment_origin: "PRIORITY_OFFBOARDING_RECRUITER",
      priority_reclaim_due_at: null,
      previous_assigned_app_user_id: null,
      last_reclaim_reason: null,
      reclaimed_to_pool_count: 0,
      first_attempt_at: null,
      last_attempt_at: null,
      last_meaningful_touch_at: null,
      last_outcome_code: null,
      next_action_due_at: "2020-01-01T00:00:00.000Z",
      latest_source_channel: "OFFBOARDING",
      latest_source_at: "2026-12-11T02:00:00.000Z",
      target_project_id: "prj-coasia",
      target_project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
      target_industrial_park_id: null,
      target_industrial_park_name: null,
      target_brief_id: null,
      has_new_inbound_touch: false,
      reapplied_after_dnc: false,
      close_reason_code: null,
      closed_at: null,
      tags: [],
      version: 2,
      created_at: "2026-12-11T02:00:00.000Z",
      intake_status: {
        conversion_id: CONV_ID,
        conversion_status: "WAITING_ENTRY",
        match_tier: "TIER1_WORKER_ID",
        target_project_id: "prj-coasia",
        target_project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
        advisor_app_user_id: AGENT_A_ID,
        advisor_display_name: "Nguyễn Kim Tú",
        advisor_recruiter_id: AGENT_B_ID,
        handoff_note: "Đi làm sáng mai",
        candidate_entry_id: null,
        actual_employee_code: null,
        actual_project_id: null,
        actual_project_name: null,
        actual_provider_type: null,
        actual_recruiter_id: null,
        actual_recruiter_name: null,
        intake_confirmation_status: null,
        first_work_date: null,
        project_mismatch: false,
        source_mismatch: false,
        has_mismatch: false,
        match_confidence_note: null,
        open_dispute_id: null,
        can_acknowledge_or_dispute: false,
      },
    };

    const mismatchCardItem = {
      ...waitingCardItem,
      care_cycle_id: "50000000-0000-4000-8000-000000000002",
      full_name: "Hoàng Thị Dung",
      worker_code: "NLD-0001186",
      primary_phone: "0974294318",
      intake_status: {
        ...waitingCardItem.intake_status,
        conversion_status: "PENDING_RECONCILE",
        match_tier: "TIER3_MANAGER_RECONCILED",
        candidate_entry_id: "70000000-0000-4000-8000-000000000001",
        actual_employee_code: "hrp-2026-00999",
        actual_project_id: "prj-coasia",
        actual_project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
        actual_provider_type: "hrp",
        actual_recruiter_id: "80000000-0000-4000-8000-000000000001",
        actual_recruiter_name: "Đỗ Đức Thuận",
        intake_confirmation_status: "CONFIRMED",
        first_work_date: "2026-12-11",
        project_mismatch: false,
        source_mismatch: true,
        has_mismatch: true,
        can_acknowledge_or_dispute: true,
      },
    };

    const openDisputeCardItem = {
      ...mismatchCardItem,
      care_cycle_id: "50000000-0000-4000-8000-000000000003",
      full_name: "Lê Văn Đang Khiếu Nại",
      intake_status: {
        ...mismatchCardItem.intake_status,
        open_dispute_id: "90000000-0000-4000-8000-000000000001",
        can_acknowledge_or_dispute: false,
      },
    };

    const tableHtml = renderWithNotify(
      createElement(CrmLeadsWorkspace, {
        access: agentAccess,
        initialItems: [waitingCardItem, mismatchCardItem, openDisputeCardItem],
      }),
    );
    assert.match(tableHtml, /Chờ dự án tiếp nhận/);
    assert.match(tableHtml, /data-testid="crm-intake-waiting-banner"/);
    assert.match(tableHtml, /data-testid="crm-intake-mismatch-alert"/);
    assert.match(tableHtml, /Lệch thông tin tiếp nhận tại dự án/);
    assert.match(tableHtml, /Nguồn tuyển ghi nhận:/);
    assert.match(tableHtml, /Đỗ Đức Thuận/);
    assert.match(tableHtml, /data-testid="crm-acknowledge-mismatch-btn"/);
    assert.match(tableHtml, /Đồng ý kết quả/);
    assert.match(tableHtml, /data-testid="crm-mismatch-dispute-btn"/);
    assert.match(tableHtml, /Khiếu nại ghi công/);
    assert.match(tableHtml, /data-testid="crm-intake-dispute-open-badge"/);
    assert.match(tableHtml, /Đang chờ giải quyết khiếu nại/);
    assert.doesNotMatch(tableHtml, /Quá hạn:/, "PENDING_INTAKE must never show false red overdue badge");

    // Drawer mismatch alert SSR
    const mismatchDrawerHtml = renderWithNotify(
      createElement(CrmLeadDrawer, {
        careCycleId: mismatchCardItem.care_cycle_id,
        catalogs: SAMPLE_CATALOGS,
        access: agentAccess,
        initialDetail: {
          cycle: {
            ...mismatchCardItem,
            close_note: null,
            updated_at: "2026-12-11T03:10:00.000Z",
          },
          protection_expires_at: "2027-01-10T03:00:00.000Z",
          contact: {
            contact_id: CONTACT_ID,
            full_name: "Hoàng Thị Dung",
            birth_year: 1996,
            gender: "Nữ",
            desired_province_id: null,
            desired_industrial_park_id: null,
            desired_project_id: "prj-coasia",
            area_text: null,
            demand_note: null,
            do_not_contact: false,
            dnc_reason: null,
            dnc_marked_at: null,
            worker_id: "wk-1186",
            worker_code: "NLD-0001186",
            version: 1,
          },
          linked_worker_profile: null,
          intake_status: mismatchCardItem.intake_status,
          phones: [],
          lead_sources: [],
          attempts: [],
          appointments: [],
          conversions: [],
        },
        onClose() {},
        onMutated() {},
      }),
    );
    assert.match(mismatchDrawerHtml, /data-testid="crm-drawer-intake-mismatch-alert"/);
    assert.match(mismatchDrawerHtml, /data-testid="crm-drawer-acknowledge-mismatch-btn"/);
    assert.match(mismatchDrawerHtml, /data-testid="crm-drawer-mismatch-dispute-btn"/);
  });

  it("PR #99 UAT Polish: Vietnamese localization, Mã NLĐ + live Người tuyển on Reconcile/Dispute cards, highlighted dispute deep-link, and Kanban view persistence across F5", () => {
    assert.equal(formatCrmIntakeStatusVi("CONFIRMED"), "Đã xác nhận tiếp nhận");
    assert.equal(formatCrmIntakeStatusVi("PENDING"), "Chờ xác nhận đầu vào");
    assert.equal(
      formatCrmMatchNoteVi("Approved via attribution dispute"),
      "Đã duyệt theo khiếu nại ghi công",
    );
    assert.equal(formatCrmChatSenderVi("OUTBOUND_AGENT"), "Chuyên viên tư vấn");
    assert.equal(CRM_LEADS_VIEW_STORAGE_KEY, "bi.crm.leads.view_mode");
    assert.equal(readInitialLeadsViewMode(new URLSearchParams("")), "kanban");
    assert.equal(readInitialLeadsViewMode(new URLSearchParams("view=table")), "table");
    assert.equal(readInitialLeadsViewMode(new URLSearchParams("view=kanban")), "kanban");

    // 1. Reconcile & Dispute cards render Mã NLĐ (NLD-0002947), live Người tuyển, and 100% Vietnamese labels (zero direct_entries / CONFIRMED / Approved via)
    const reconcileHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialTab: "reconcile",
        initialReconcileItems: [
          {
            conversion_id: "conv-thuan-1",
            care_cycle_id: CYCLE_ID,
            contact_id: CONTACT_ID,
            contact_full_name: "Chu Hải Thuận",
            contact_primary_phone: "0868282626",
            marketing_owner_app_user_id: AGENT_A_ID,
            marketing_owner_display_name: "Nguyễn Kim Tú",
            match_tier: "TIER3_MANAGER_RECONCILED",
            status: "CONFIRMED",
            protection_expires_at: "2027-01-10T03:04:00.000Z",
            worker_id: "wk-2947",
            worker_code: "NLD-0002947",
            entry_id: "ent-4915",
            candidate_entry_id: null,
            candidate_worker_code: "NLD-0002947",
            candidate_employee_code: "hrp-2026-004915",
            candidate_worker_name: "Chu Hải Thuận",
            candidate_project_id: "prj-coasia",
            candidate_project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
            candidate_first_work_date: "2026-12-11",
            candidate_intake_status: "CONFIRMED",
            candidate_provider_type: "hrp",
            candidate_recruiter_id: "rec-tu",
            candidate_recruiter_name: "Nguyễn Kim Tú",
            target_project_id: "prj-coasia",
            target_project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
            match_confidence_note: "Approved via attribution dispute",
            reconciled_by_app_user_id: "mgr-1",
            reconcile_reason: "ok nhé",
            reconciled_at: "2026-12-11T08:19:00.000Z",
            confirmed_at: "2026-12-11T03:07:00.000Z",
            version: 2,
            created_at: "2026-12-11T03:07:00.000Z",
          },
        ],
        initialDisputes: [
          {
            dispute_id: "disp-thuan-1",
            entry_id: "ent-4915",
            worker_code: "NLD-0002947",
            employee_code: "hrp-2026-004915",
            worker_name: "Chu Hải Thuận",
            project_id: "prj-coasia",
            project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
            first_work_date: "2026-12-11",
            care_cycle_id: CYCLE_ID,
            conversion_id: "conv-thuan-1",
            claimant_app_user_id: AGENT_A_ID,
            claimant_display_name: "Nguyễn Kim Tú",
            current_entry_recruiter_id: "rec-huy",
            current_entry_recruiter_name: "Nguyễn Quang Huy",
            live_entry_recruiter_id: "rec-tu",
            live_entry_recruiter_name: "Nguyễn Kim Tú",
            current_crm_owner_app_user_id: AGENT_A_ID,
            current_crm_owner_display_name: "Nguyễn Kim Tú",
            status: "APPROVED_FOR_CLAIMANT",
            reason: "Em tư vấn trực tiếp và bàn giao NLĐ vào Coasia.",
            evidence_snapshot: {},
            resolution_note: "ok nhé",
            resolved_by_app_user_id: "mgr-1",
            resolved_by_display_name: "Phạm Thành Luân",
            resolved_at: "2026-12-11T08:19:00.000Z",
            version: 2,
            created_at: "2026-12-11T08:10:00.000Z",
            updated_at: "2026-12-11T08:19:00.000Z",
          },
        ],
      }),
    );
    assert.match(reconcileHtml, /NLD-0002947/);
    assert.match(reconcileHtml, /hrp-2026-004915/);
    assert.match(reconcileHtml, /Đã xác nhận tiếp nhận/);
    assert.match(reconcileHtml, /Đã duyệt theo khiếu nại ghi công/);
    assert.match(reconcileHtml, /Người tuyển đang ghi nhận/);
    assert.match(reconcileHtml, /trước khi duyệt: Nguyễn Quang Huy/);
    assert.match(reconcileHtml, /href="\/direct-entry\/workers\?search=NLD-0002947"/);
    assert.doesNotMatch(reconcileHtml, /direct_entries/);
    assert.doesNotMatch(reconcileHtml, /Approved via attribution dispute/);
    assert.doesNotMatch(reconcileHtml, /· CONFIRMED/);

    // 2. Notification deep-link into CrmDisputeDialog pins highlighted dispute to top with care cycle action
    const highlightedDisputeHtml = renderWithNotify(
      createElement(CrmDisputeDialog, {
        open: true,
        onOpenChange() {},
        highlightDisputeId: "disp-thuan-1",
        onOpenCareCycle() {},
        initialLookupItems: [],
        initialDisputes: [
          {
            dispute_id: "disp-other",
            entry_id: "ent-other",
            worker_code: "NLD-0001001",
            employee_code: "hrp-2026-001001",
            worker_name: "Ứng Viên Cũ",
            project_id: "prj-other",
            project_name: "Dự án Khác",
            first_work_date: "2026-12-01",
            care_cycle_id: null,
            conversion_id: null,
            claimant_app_user_id: AGENT_A_ID,
            claimant_display_name: "Nguyễn Kim Tú",
            current_entry_recruiter_id: null,
            current_entry_recruiter_name: null,
            status: "REJECTED",
            reason: "Lý do cũ",
            evidence_snapshot: {},
            resolution_note: "Không đủ căn cứ",
            resolved_by_app_user_id: "mgr-1",
            resolved_by_display_name: "Quản lý",
            resolved_at: "2026-12-02T08:00:00.000Z",
            version: 2,
            created_at: "2026-12-01T08:00:00.000Z",
            updated_at: "2026-12-02T08:00:00.000Z",
          },
          {
            dispute_id: "disp-thuan-1",
            entry_id: "ent-4915",
            worker_code: "NLD-0002947",
            employee_code: "hrp-2026-004915",
            worker_name: "Chu Hải Thuận",
            project_id: "prj-coasia",
            project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
            first_work_date: "2026-12-11",
            care_cycle_id: CYCLE_ID,
            conversion_id: "conv-thuan-1",
            claimant_app_user_id: AGENT_A_ID,
            claimant_display_name: "Nguyễn Kim Tú",
            current_entry_recruiter_id: "rec-huy",
            current_entry_recruiter_name: "Nguyễn Quang Huy",
            live_entry_recruiter_id: "rec-tu",
            live_entry_recruiter_name: "Nguyễn Kim Tú",
            current_crm_owner_app_user_id: AGENT_A_ID,
            current_crm_owner_display_name: "Nguyễn Kim Tú",
            status: "APPROVED_FOR_CLAIMANT",
            reason: "Em tư vấn trực tiếp NLĐ.",
            evidence_snapshot: {},
            resolution_note: "ok nhé",
            resolved_by_app_user_id: "mgr-1",
            resolved_by_display_name: "Phạm Thành Luân",
            resolved_at: "2026-12-11T08:19:00.000Z",
            version: 2,
            created_at: "2026-12-11T08:10:00.000Z",
            updated_at: "2026-12-11T08:19:00.000Z",
          },
        ],
      }),
    );
    assert.match(highlightedDisputeHtml, /1\. Kết quả &amp; Lịch sử khiếu nại của tôi/);
    assert.match(highlightedDisputeHtml, /Thông báo vừa chọn/);
    assert.match(highlightedDisputeHtml, /Người tuyển hiện tại:/);
    assert.match(highlightedDisputeHtml, /Xem hồ sơ chăm sóc/);
    assert.match(highlightedDisputeHtml, /Xem đợt làm việc NLĐ/);
    assert.ok(
      highlightedDisputeHtml.indexOf("disp-thuan-1") <
        highlightedDisputeHtml.indexOf("disp-other"),
      "Highlighted dispute from notification must be pinned first",
    );

    // 3. ?view=kanban renders 4-column Kanban directly on F5 reload
    const prevSearch = globalThis.__CRM_TEST_SEARCH_PARAMS__;
    try {
      globalThis.__CRM_TEST_SEARCH_PARAMS__ = "view=kanban";
      const kanbanReloadHtml = renderWithNotify(
        createElement(CrmLeadsWorkspace, {
          access: {
            canAccess: true,
            canOperateLeads: true,
            canManageCrm: false,
            canViewBodAnalytics: false,
          },
          initialItems: [
            {
              care_cycle_id: CYCLE_ID,
              contact_id: CONTACT_ID,
              full_name: "Chu Hải Thuận",
              primary_phone: "0868282626",
              phone_masked: false,
              do_not_contact: false,
              worker_id: "wk-2947",
              worker_code: "NLD-0002947",
              queue_state: "ASSIGNED",
              stage: "CONTACTING",
              assigned_app_user_id: AGENT_A_ID,
              assigned_display_name: "Nguyễn Kim Tú",
              assigned_person_id: null,
              assigned_at: "2026-12-11T01:00:00.000Z",
              assignment_origin: "MANUAL_ASSIGN",
              priority_reclaim_due_at: null,
              previous_assigned_app_user_id: null,
              last_reclaim_reason: null,
              reclaimed_to_pool_count: 0,
              first_attempt_at: null,
              last_attempt_at: null,
              last_meaningful_touch_at: null,
              last_outcome_code: null,
              next_action_due_at: null,
              latest_source_channel: "OFFBOARDING",
              latest_source_at: "2026-12-11T01:00:00.000Z",
              target_project_id: "prj-coasia",
              target_project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
              target_industrial_park_id: null,
              target_industrial_park_name: null,
              target_brief_id: null,
              has_new_inbound_touch: false,
              reapplied_after_dnc: false,
              close_reason_code: null,
              closed_at: null,
              tags: [],
              version: 1,
              created_at: "2026-12-11T01:00:00.000Z",
            },
          ],
        }),
      );
      assert.match(kanbanReloadHtml, /kanbanBoard/);
      assert.match(kanbanReloadHtml, /NLĐ cũ nghỉ/);
      assert.doesNotMatch(kanbanReloadHtml, /NLĐ cũ OFF/);
      assert.doesNotMatch(kanbanReloadHtml, /Lưu preset/);
      assert.match(kanbanReloadHtml, /Lưu bộ lọc/);
    } finally {
      globalThis.__CRM_TEST_SEARCH_PARAMS__ = prevSearch;
    }
  });

  it("supports delegated CRM_DISPUTE_RESOLVER tab visibility, QLDA response badges, and refresh icon button on CRM mismatch/dispute boxes", () => {
    // 1. Delegated CRM_DISPUTE_RESOLVER (without canManageCrm / canViewBodAnalytics) sees ONLY Đối soát & Khiếu nại
    assert.deepEqual(
      resolveManagementVisibleTabs({
        canManageCrm: false,
        canResolveDisputes: true,
        canViewBodAnalytics: false,
      }),
      [{ key: "reconcile", label: "Đối soát & Khiếu nại" }],
    );

    const delegatedMgmtHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: false,
          canManageCrm: false,
          canResolveDisputes: true,
          canViewBodAnalytics: false,
        },
        initialTab: "reconcile",
        initialReconcileItems: [],
        initialDisputes: [
          {
            dispute_id: "disp-del-1",
            entry_id: "entry-del-1",
            worker_code: "NLD-0002947",
            employee_code: "hrp-2026-004915",
            worker_name: "Chu Hải Thuận",
            project_id: "prj-coasia",
            project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
            first_work_date: "2026-12-11",
            care_cycle_id: CYCLE_ID,
            conversion_id: "conv-del-1",
            claimant_app_user_id: AGENT_A_ID,
            claimant_display_name: "Nguyễn Kim Tú",
            current_entry_recruiter_id: "rec-huy",
            current_entry_recruiter_name: "Nguyễn Quang Huy",
            live_entry_recruiter_id: "rec-huy",
            live_entry_recruiter_name: "Nguyễn Quang Huy",
            entry_created_by_display_name: "Trần QLDA Cổng",
            current_crm_owner_app_user_id: null,
            current_crm_owner_display_name: null,
            status: "OPEN",
            reason: "Đã chăm sóc và hẹn ứng viên tới dự án",
            evidence_snapshot: {},
            qlda_response_status: "DECLINED",
            qlda_response_note: "Nguồn trực tiếp tại cổng bảo vệ",
            qlda_responded_by_display_name: "Trần QLDA Cổng",
            qlda_responded_at: "2026-12-11T10:00:00.000Z",
            resolution_note: null,
            resolved_by_app_user_id: null,
            resolved_by_display_name: null,
            resolved_at: null,
            version: 2,
            created_at: "2026-12-11T09:00:00.000Z",
            updated_at: "2026-12-11T10:00:00.000Z",
          },
        ],
      }),
    );
    assert.match(delegatedMgmtHtml, /Ủy quyền giải quyết khiếu nại/);
    assert.doesNotMatch(delegatedMgmtHtml, /data-testid="crm-tab-queue"/);
    assert.doesNotMatch(delegatedMgmtHtml, /data-testid="crm-tab-settings"/);
    assert.match(delegatedMgmtHtml, /data-testid="crm-tab-reconcile"/);
    assert.match(delegatedMgmtHtml, /QLDA từ chối xử lý/);
    assert.match(delegatedMgmtHtml, /Nguồn trực tiếp tại cổng bảo vệ/);
    assert.match(delegatedMgmtHtml, /Trần QLDA Cổng/);

    // 2. Refresh icon button on Kanban Column 4 mismatch/dispute card
    const prevSearch = globalThis.__CRM_TEST_SEARCH_PARAMS__;
    try {
      globalThis.__CRM_TEST_SEARCH_PARAMS__ = "view=kanban";
      const mismatchKanbanHtml = renderWithNotify(
        createElement(CrmLeadsWorkspace, {
          access: {
            canAccess: true,
            canOperateLeads: true,
            canManageCrm: false,
            canViewBodAnalytics: false,
          },
          initialItems: [
            {
              care_cycle_id: CYCLE_ID,
              contact_id: CONTACT_ID,
              full_name: "Chu Hải Thuận",
              primary_phone: "0868282626",
              phone_masked: false,
              do_not_contact: false,
              worker_id: "wk-2947",
              worker_code: "NLD-0002947",
              queue_state: "ASSIGNED",
              stage: "PENDING_INTAKE",
              assigned_app_user_id: AGENT_A_ID,
              assigned_display_name: "Nguyễn Kim Tú",
              assigned_person_id: null,
              assigned_at: "2026-12-11T01:00:00.000Z",
              assignment_origin: "MANUAL_ASSIGN",
              priority_reclaim_due_at: null,
              previous_assigned_app_user_id: null,
              last_reclaim_reason: null,
              reclaimed_to_pool_count: 0,
              first_attempt_at: null,
              last_attempt_at: null,
              last_meaningful_touch_at: null,
              last_outcome_code: null,
              next_action_due_at: null,
              latest_source_channel: "OFFBOARDING",
              latest_source_at: "2026-12-11T01:00:00.000Z",
              target_project_id: "prj-coasia",
              target_project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
              target_industrial_park_id: null,
              target_industrial_park_name: null,
              target_brief_id: null,
              has_new_inbound_touch: false,
              reapplied_after_dnc: false,
              close_reason_code: null,
              closed_at: null,
              intake_status: {
                conversion_id: "conv-del-1",
                conversion_status: "PENDING_RECONCILE",
                match_tier: "TIER1_WORKER_ID",
                target_project_id: "prj-coasia",
                target_project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
                advisor_app_user_id: AGENT_A_ID,
                advisor_display_name: "Nguyễn Kim Tú",
                handoff_note: null,
                candidate_entry_id: "entry-del-1",
                actual_employee_code: "hrp-2026-004915",
                actual_project_id: "prj-coasia",
                actual_project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
                actual_provider_type: "hrp",
                actual_recruiter_id: "rec-huy",
                actual_recruiter_name: "Nguyễn Quang Huy",
                intake_confirmation_status: "CONFIRMED",
                first_work_date: "2026-12-11",
                project_mismatch: false,
                source_mismatch: true,
                has_mismatch: true,
                match_confidence_note: null,
                open_dispute_id: "disp-del-1",
                open_dispute_qlda_status: "DECLINED",
                open_dispute_qlda_note: "Nguồn trực tiếp tại cổng bảo vệ",
                can_acknowledge_or_dispute: false,
              },
              tags: [],
              version: 1,
              created_at: "2026-12-11T01:00:00.000Z",
            },
          ],
        }),
      );
      assert.match(mismatchKanbanHtml, /data-testid="crm-recheck-dispute-btn"/);
      assert.match(mismatchKanbanHtml, /data-testid="crm-intake-dispute-qlda-declined-badge"/);
      assert.match(mismatchKanbanHtml, /Nguồn trực tiếp tại cổng bảo vệ/);
    } finally {
      globalThis.__CRM_TEST_SEARCH_PARAMS__ = prevSearch;
    }
  });

  it("renders 1-row Kanban actions without + prefix, COMPLETED appointment badge instead of stale overdue, and TIER2 vs TIER1 drawer banners", () => {
    const prevSearch = globalThis.__CRM_TEST_SEARCH_PARAMS__;
    try {
      globalThis.__CRM_TEST_SEARCH_PARAMS__ = "view=kanban";
      const html = renderWithNotify(
        createElement(CrmLeadsWorkspace, {
          access: {
            canAccess: true,
            canOperateLeads: true,
            canManageCrm: false,
            canViewBodAnalytics: false,
          },
          initialItems: [
            {
              care_cycle_id: CYCLE_ID,
              contact_id: CONTACT_ID,
              full_name: "Nguyễn Thị Hoàn Thành",
              primary_phone: "0988777666",
              phone_masked: false,
              do_not_contact: false,
              worker_id: "wk-done-1",
              worker_code: "NLD-0005111",
              queue_state: "ASSIGNED",
              stage: "INTERVIEW_SCHEDULED",
              assigned_app_user_id: AGENT_A_ID,
              assigned_display_name: "Nguyễn Kim Tú",
              assigned_person_id: null,
              assigned_at: "2026-12-10T01:00:00.000Z",
              assignment_origin: "MANUAL_ASSIGN",
              priority_reclaim_due_at: null,
              previous_assigned_app_user_id: null,
              last_reclaim_reason: null,
              reclaimed_to_pool_count: 0,
              first_attempt_at: "2026-12-10T02:00:00.000Z",
              last_attempt_at: "2026-12-10T02:00:00.000Z",
              last_meaningful_touch_at: "2026-12-10T02:00:00.000Z",
              last_outcome_code: "CONNECTED_INTERESTED",
              next_action_due_at: null,
              latest_appointment_kind: "INTERVIEW",
              latest_appointment_status: "COMPLETED",
              latest_appointment_at: "2026-12-11T02:00:00.000Z",
              latest_source_channel: "FACEBOOK",
              latest_source_at: "2026-12-10T01:00:00.000Z",
              target_project_id: "prj-coasia",
              target_project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
              target_industrial_park_id: null,
              target_industrial_park_name: null,
              target_brief_id: null,
              has_new_inbound_touch: false,
              reapplied_after_dnc: false,
              close_reason_code: null,
              closed_at: null,
              intake_status: null,
              tags: [],
              version: 2,
              created_at: "2026-12-10T01:00:00.000Z",
            },
          ],
        }),
      );
      assert.match(html, /data-testid="crm-kanban-card-actions"/);
      assert.match(html, /Đã hoàn thành:/);
      const cardIdx = html.indexOf("Nguyễn Thị Hoàn Thành");
      assert.ok(cardIdx !== -1);
      assert.equal(html.slice(cardIdx).includes("Chưa đặt lịch"), false);
      assert.match(html, />Ghi nhanh</);
      assert.match(html, /<svg[^>]*>[\s\S]*?<span>Ghi nhanh<\/span>/);
      assert.doesNotMatch(html, /\+ Ghi nhanh/);

      // Drawer TIER2_HANDOFF_PHONE protection banner vs TIER1_WORKER_ID handoff banner + localized legacy note
      const baseDrawerDetail = {
        cycle: {
          care_cycle_id: CYCLE_ID,
          contact_id: CONTACT_ID,
          queue_state: "ASSIGNED",
          stage: "INTERVIEW_SCHEDULED",
          phone_masked: false,
          tags: [],
          assigned_app_user_id: AGENT_A_ID,
          assigned_display_name: "Nguyễn Kim Tú",
          assigned_person_id: null,
          assigned_at: "2026-12-10T01:00:00.000Z",
          assignment_origin: "MANUAL_ASSIGN",
          priority_reclaim_due_at: null,
          previous_assigned_app_user_id: null,
          last_reclaim_reason: null,
          reclaimed_to_pool_count: 0,
          first_attempt_at: null,
          last_attempt_at: null,
          last_meaningful_touch_at: null,
          last_outcome_code: null,
          next_action_due_at: null,
          latest_source_channel: "FACEBOOK",
          latest_source_at: "2026-12-10T01:00:00.000Z",
          target_project_id: "prj-a",
          target_project_name: "Dự án Luxshare Bắc Giang",
          target_industrial_park_id: "ip-1",
          target_industrial_park_name: "KCN Vân Trung",
          target_brief_id: null,
          has_new_inbound_touch: false,
          reapplied_after_dnc: false,
          close_reason_code: null,
          close_note: null,
          closed_at: null,
          version: 2,
          created_at: "2026-12-10T01:00:00.000Z",
          updated_at: "2026-12-10T01:00:00.000Z",
        },
        protection_expires_at: "2099-12-24T01:00:00.000Z",
        contact: {
          contact_id: CONTACT_ID,
          full_name: "Nguyễn Thị Hoàn Thành",
          birth_year: 1998,
          gender: "Nữ",
          desired_province_id: null,
          desired_industrial_park_id: "ip-1",
          desired_project_id: "prj-a",
          area_text: "Bắc Giang",
          demand_note: null,
          do_not_contact: false,
          dnc_reason: null,
          dnc_marked_at: null,
          worker_id: "wk-done-1",
          worker_code: "NLD-0005111",
          version: 1,
        },
        phones: [
          {
            contact_phone_id: "ph-done-1",
            phone_normalized: "0988777666",
            is_primary: true,
            is_shared_phone: false,
            active: true,
          },
        ],
        lead_sources: [],
        attempts: [],
        appointments: [],
        conversions: [],
      };
      const agentAccess = {
        can_access: true,
        is_full_admin: false,
        roles: ["CRM_AGENT"],
        can_operate_leads: true,
        can_self_claim_queue: true,
        can_manage_crm: false,
        can_admin_crm: false,
        can_view_bod_analytics: false,
        actor_person_id: null,
      };

      const tier2DrawerHtml = renderWithNotify(
        createElement(CrmLeadDrawer, {
          careCycleId: CYCLE_ID,
          catalogs: SAMPLE_CATALOGS,
          access: agentAccess,
          initialDetail: {
            ...baseDrawerDetail,
            conversions: [
              {
                conversion_id: "conv-t2",
                match_tier: "TIER2_HANDOFF_PHONE",
                status: "WAITING_ENTRY",
                target_project_id: "prj-a",
                worker_id: "wk-done-1",
                created_at: "2026-12-10T01:05:00.000Z",
              },
            ],
            intake_status: {
              conversion_id: "conv-t2",
              conversion_status: "PENDING_RECONCILE",
              match_tier: "TIER2_HANDOFF_PHONE",
              target_project_id: "prj-a",
              target_project_name: "Dự án Luxshare Bắc Giang",
              advisor_app_user_id: AGENT_A_ID,
              advisor_display_name: "Nguyễn Kim Tú",
              handoff_note: "Hẹn sáng mai",
              candidate_entry_id: "entry-t2",
              actual_employee_code: "hrp-2026-009999",
              actual_project_id: "prj-a",
              actual_project_name: "Dự án Luxshare Bắc Giang",
              actual_provider_type: "hrp",
              actual_recruiter_id: "rec-a",
              actual_recruiter_name: "Nguyễn Kim Tú",
              intake_confirmation_status: "CONFIRMED",
              first_work_date: "2026-12-11",
              project_mismatch: false,
              source_mismatch: false,
              has_mismatch: false,
              match_confidence_note: "Opened via INTERVIEW appointment",
              open_dispute_id: null,
              open_dispute_qlda_status: null,
              open_dispute_qlda_note: null,
              can_acknowledge_or_dispute: false,
            },
          },
          onClose() {},
          onMutated() {},
        }),
      );
      assert.match(tier2DrawerHtml, /data-testid="crm-drawer-tier2-protection-banner"/);
      assert.match(tier2DrawerHtml, /Mở bảo hộ theo lịch hẹn phỏng vấn/);
      assert.doesNotMatch(tier2DrawerHtml, /Opened via INTERVIEW appointment/);
      assert.match(tier2DrawerHtml, /<button[^>]*(?:disabled=""[^>]*data-testid="crm-drawer-open-dispute-btn"|data-testid="crm-drawer-open-dispute-btn"[^>]*disabled)/);
      assert.match(tier2DrawerHtml, /data-testid="crm-drawer-dispute-step4-note"/);

      const tier1DrawerHtml = renderWithNotify(
        createElement(CrmLeadDrawer, {
          careCycleId: CYCLE_ID,
          catalogs: SAMPLE_CATALOGS,
          access: agentAccess,
          initialDetail: {
            ...baseDrawerDetail,
            cycle: {
              ...baseDrawerDetail.cycle,
              stage: "PENDING_INTAKE",
            },
            conversions: [
              {
                conversion_id: "conv-t1",
                match_tier: "TIER1_WORKER_ID",
                status: "WAITING_ENTRY",
                target_project_id: "prj-a",
                worker_id: "wk-done-1",
                created_at: "2026-12-10T01:05:00.000Z",
              },
            ],
            intake_status: {
              conversion_id: "conv-t1",
              conversion_status: "WAITING_ENTRY",
              match_tier: "TIER1_WORKER_ID",
              target_project_id: "prj-a",
              target_project_name: "Dự án Luxshare Bắc Giang",
              advisor_app_user_id: AGENT_A_ID,
              advisor_display_name: "Nguyễn Kim Tú",
              handoff_note: "Đã chốt nhận việc",
              candidate_entry_id: null,
              actual_employee_code: null,
              actual_project_id: null,
              actual_project_name: null,
              actual_provider_type: null,
              actual_recruiter_id: null,
              actual_recruiter_name: null,
              intake_confirmation_status: null,
              first_work_date: null,
              project_mismatch: false,
              source_mismatch: false,
              has_mismatch: false,
              match_confidence_note: null,
              open_dispute_id: null,
              open_dispute_qlda_status: null,
              open_dispute_qlda_note: null,
              can_acknowledge_or_dispute: false,
            },
          },
          onClose() {},
          onMutated() {},
        }),
      );
      assert.match(tier1DrawerHtml, /data-testid="crm-drawer-tier1-handoff-banner"/);
      assert.match(tier1DrawerHtml, /Đã gắn NLĐ/);
      assert.doesNotMatch(tier1DrawerHtml, /<button[^>]*(?:disabled=""[^>]*data-testid="crm-drawer-open-dispute-btn"|data-testid="crm-drawer-open-dispute-btn"[^>]*disabled)/);
      assert.doesNotMatch(tier1DrawerHtml, /data-testid="crm-drawer-dispute-step4-note"/);
    } finally {
      globalThis.__CRM_TEST_SEARCH_PARAMS__ = prevSearch;
    }
  });

  it("Item 2: CrmProjectFilterCombobox searches Vietnamese diacritic-insensitive by name & code, supports keyboard navigation, and replaces ALL project <select> in CRM", () => {
    const projects = [
      { project_id: "M-TECH-BN", display_name: "Nhà máy M-Tech Bắc Ninh" },
      { project_id: "FULIAN-BG", display_name: "Công ty Fulian Quang Châu" },
      { project_id: "DONG-A", display_name: "Đông Á Điện Tử" },
    ];
    const sorted = sortCrmProjectsVi(projects);
    assert.deepEqual(
      sorted.map((p) => p.project_id),
      ["FULIAN-BG", "DONG-A", "M-TECH-BN"],
    );

    // Direct filterCrmProjectOptions test: diacritic-insensitive search by code & Vietnamese name
    assert.deepEqual(
      filterCrmProjectOptions(projects, "m-tech", null).map((o) => o.project_id),
      ["M-TECH-BN"],
    );
    assert.deepEqual(
      filterCrmProjectOptions(projects, "fulian", null).map((o) => o.project_id),
      ["FULIAN-BG"],
    );
    assert.deepEqual(
      filterCrmProjectOptions(projects, "dong a dien tu", null).map((o) => o.project_id),
      ["DONG-A"],
    );
    assert.deepEqual(
      filterCrmProjectOptions(projects, "bac ninh", null).map((o) => o.project_id),
      ["M-TECH-BN"],
    );
    assert.equal(
      filterCrmProjectOptions(projects, "", "Tất cả dự án")[0]?.project_id,
      "",
    );

    // Keyboard navigation & IME guard
    assert.equal(moveTypeaheadIndex(0, 3, "down"), 1);
    assert.equal(moveTypeaheadIndex(2, 3, "down"), 0);
    assert.equal(moveTypeaheadIndex(0, 3, "up"), 2);
    assert.equal(typeaheadKeyAction("ArrowDown", false), "down");
    assert.equal(typeaheadKeyAction("ArrowUp", false), "up");
    assert.equal(typeaheadKeyAction("Enter", false), "commit");
    assert.equal(typeaheadKeyAction("Escape", false), "close");
    assert.equal(typeaheadKeyAction("Enter", true), "ignore");

    // SSR output preserves data-testid, aria-label, required, and clear button
    const filterHtml = renderToStaticMarkup(
      createElement(CrmProjectFilterCombobox, {
        id: "test-proj-filter",
        dataTestId: "crm-pool-project-filter",
        ariaLabel: "Lọc theo dự án",
        projects,
        value: "M-TECH-BN",
        onChange() {},
      }),
    );
    assert.match(filterHtml, /data-testid="crm-pool-project-filter"/);
    assert.match(filterHtml, /Nhà máy M-Tech Bắc Ninh/);
    assert.match(filterHtml, /data-testid="crm-pool-project-filter-clear"/);

    const requiredHtml = renderToStaticMarkup(
      createElement(CrmProjectFilterCombobox, {
        id: "test-proj-req",
        dataTestId: "crm-drawer-tier1-project",
        ariaLabel: "Dự án bàn giao vào làm",
        includeEmptyOption: false,
        allowClear: false,
        required: true,
        projects,
        value: "",
        onChange() {},
      }),
    );
    const reqTriggerBtn = requiredHtml.match(
      /<button[^>]*data-testid="crm-drawer-tier1-project"[^>]*>/,
    );
    assert.ok(reqTriggerBtn, "Expected trigger button for required project combobox");
    assert.match(reqTriggerBtn[0], /role="combobox"/);
    assert.match(reqTriggerBtn[0], /aria-required="true"/);
    assert.doesNotMatch(requiredHtml, /data-testid="crm-drawer-tier1-project-clear"/);

    // Guard: ZERO native <select> elements render catalogs?.projects across ALL 6 CRM files!
    for (const crmRel of [
      "src/components/crm/crm-management-workspace.tsx",
      "src/components/crm/crm-leads-workspace.tsx",
      "src/components/crm/crm-new-lead-drawer.tsx",
      "src/components/crm/crm-lead-drawer.tsx",
      "src/components/crm/crm-inbox-workspace.tsx",
      "src/components/crm/crm-re-engagement-workspace.tsx",
    ]) {
      const src = readRel(crmRel);
      const selectBlocks = src.match(/<select[\s\S]*?<\/select>/g) ?? [];
      for (const block of selectBlocks) {
        assert.doesNotMatch(
          block,
          /catalogs\?\.projects|projects\.map/,
          `${crmRel} must use searchable CrmProjectFilterCombobox instead of native <select> for projects`,
        );
      }
      assert.match(src, /CrmProjectFilterCombobox/, `${crmRel} must render CrmProjectFilterCombobox`);
    }
  });

  it("Items 3 & 4: renders Telesale toggle for Manager/Admin, onlyTelesale filter, buildCleanupStandardPoolBody, and Cleanup Preview Dialog", () => {
    const itemsWithTelesale = [
      { ...SAMPLE_WEIGHTS_ITEMS[0], is_telesale: true },
      { ...SAMPLE_WEIGHTS_ITEMS[1], is_telesale: false },
    ];
    assert.equal(
      isWeightDraftDirty(itemsWithTelesale[0], {
        allocation_weight: "1.5",
        auto_dispatch_enabled: true,
        is_telesale: false,
        max_open_assigned: "40",
      }),
      true,
      "Toggling is_telesale must mark row dirty",
    );
    const onlyTls = filterAndPaginateWeights(itemsWithTelesale, {
      search: "",
      department: "",
      onlyEnabled: false,
      onlyTelesale: true,
      page: 1,
    });
    assert.equal(onlyTls.total, 1);
    assert.equal(onlyTls.pageItems[0].app_user_id, AGENT_A_ID);

    // Diacritic-insensitive search on weights table
    const asciiSearch = filterAndPaginateWeights(itemsWithTelesale, {
      search: "nguyen thi hoa",
      department: "",
      onlyEnabled: false,
      page: 1,
    });
    assert.equal(asciiSearch.total, 1);
    assert.equal(asciiSearch.pageItems[0].app_user_id, AGENT_A_ID);

    // Manager with can_manage_telesale = true sees ENABLED Telesale checkboxes
    const mgrTlsHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialTab: "settings",
        initialWeightsData: {
          items: itemsWithTelesale,
          can_edit_weights: true,
          can_manage_telesale: true,
          auto_weighted_dispatch_enabled: true,
          active_telesale_count: 1,
        },
        initialPolicyData: SAMPLE_POLICY,
      }),
    );
    assert.match(mgrTlsHtml, /Đội Telesale hoạt động: 1 người/);
    const tlsMgrInput = mgrTlsHtml.match(
      new RegExp(`<input[^>]*data-testid="crm-weight-telesale-${AGENT_A_ID}"[^>]*>`),
    );
    assert.ok(tlsMgrInput);
    assert.doesNotMatch(tlsMgrInput[0], /\bdisabled\b/);
    assert.match(tlsMgrInput[0], /\bchecked\b/);

    // buildCleanupStandardPoolBody helper
    assert.deepEqual(
      buildCleanupStandardPoolBody({
        filters: {
          source_channel: "OFFBOARDING",
          offboarding_origin_kind: "VENDOR",
          project_id: "prj-a",
          industrial_park_id: "ip-1",
          min_off_days: "14",
          search: "Fulian",
        },
        dryRun: true,
        dispatchResidualToTelesale: true,
        archiveNoPhone: true,
        batchLimit: 500,
      }),
      {
        dry_run: true,
        dispatch_residual_to_telesale: true,
        archive_no_phone: true,
        batch_limit: 500,
        idempotency_key: null,
        pool_bucket: "GENERAL",
        source_channel: "OFFBOARDING",
        offboarding_origin_kind: "VENDOR",
        project_id: "prj-a",
        industrial_park_id: "ip-1",
        min_off_days: 14,
        search: "Fulian",
      },
    );

    // Cleanup Preview Dialog renders exact 5-bucket counts & warning when active_telesale_count === 0
    const dialogHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialTab: "queue",
        initialQueueItems: [],
        initialCleanupDialogOpen: true,
        initialCleanupPreview: {
          dry_run: true,
          replayed: false,
          total_matching: 25,
          processed_count: 0,
          to_original_recruiter_count: 6,
          to_vendor_pm_count: 8,
          to_web_pm_count: 2,
          to_telesale_count: 0,
          archive_no_phone_count: 4,
          skipped_no_phone_count: 0,
          remaining_queued_count: 5,
          remaining_actionable_count: 20,
          has_more: false,
          active_telesale_count: 0,
        },
      }),
    );
    assert.match(dialogHtml, /data-testid="crm-cleanup-standard-dialog"/);
    assert.match(dialogHtml, /data-testid="crm-cleanup-opt-telesale"/);
    assert.match(dialogHtml, /data-testid="crm-cleanup-opt-no-phone"/);
    assert.match(dialogHtml, /data-testid="crm-cleanup-no-telesale-warning"/);
    assert.match(dialogHtml, /data-testid="crm-cleanup-preview-summary"/);
    assert.match(dialogHtml, /data-testid="crm-cleanup-confirm-btn"/);
    assert.match(dialogHtml, /Xác nhận chạy 1 lần/);
  });

  it("Kho Vendor sub-view renders proactive manual batch dispatch without Telesale/cleanup controls", async () => {
    const { buildVendorPoolBatchAssignBody } = await import(
      "@/components/crm/crm-management-workspace"
    );
    assert.deepEqual(
      buildVendorPoolBatchAssignBody({
        targetAppUserId: AGENT_A_ID,
        claimCount: 15,
        selectedCycleIds: [],
        projectId: "prj-a",
        industrialParkId: "ip-1",
        minOffDays: "7",
        onlyWithPhone: true,
        search: "Vendor ABC",
        idempotencyKey: "vnd_batch_1",
      }),
      {
        action: "ASSIGN",
        care_cycle_ids: null,
        target_app_user_id: AGENT_A_ID,
        claim_count: 15,
        pool_bucket: "VENDOR_OFFBOARDING",
        source_channel: null,
        offboarding_origin_kind: "VENDOR",
        project_id: "prj-a",
        industrial_park_id: "ip-1",
        min_off_days: 7,
        only_with_phone: true,
        search: "Vendor ABC",
        idempotency_key: "vnd_batch_1",
      },
    );

    const vendorPoolHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialTab: "queue",
        initialPoolView: "VENDOR_POOL",
        initialPoolCounts: {
          common_pool_queued: 45,
          general_queued: 12,
          vendor_offboarding_queued: 33,
          assigned_active: 20,
          stop_care_proposed_count: 1,
          stop_care_archived: 5,
        },
        initialQueueItems: [],
      }),
    );
    assert.match(vendorPoolHtml, /data-testid="crm-pool-view-vendor"/);
    assert.match(vendorPoolHtml, /Kho Vendor/);
    assert.match(vendorPoolHtml, /Cấp phát chủ động/);
    assert.match(vendorPoolHtml, /data-testid="crm-vendor-batch-assign-target"/);
    assert.match(vendorPoolHtml, /data-testid="crm-vendor-assign-count-input"/);
    assert.match(vendorPoolHtml, /data-testid="crm-vendor-batch-assign-btn"/);
    assert.doesNotMatch(vendorPoolHtml, /data-testid="crm-auto-dispatch-weighted-btn"/);
    assert.doesNotMatch(vendorPoolHtml, /data-testid="crm-cleanup-standard-btn"/);
  });

  it("Facebook Ads campaign/ad attribution helper formats Phase 1 and legacy raw_context sources cleanly", async () => {
    const { formatCrmAdsSummary, formatCrmEntryTypeLabel } = await import(
      "@/components/crm/crm-client-helpers"
    );

    assert.equal(formatCrmEntryTypeLabel("LEAD_FORM"), "Lead Form");
    assert.equal(
      formatCrmEntryTypeLabel("CLICK_TO_MESSENGER"),
      "Click-to-Messenger",
    );
    assert.equal(formatCrmEntryTypeLabel("COMMENT"), "Bình luận Ads");
    assert.equal(formatCrmEntryTypeLabel("ORGANIC_INBOX"), "Nhắn tin tự nhiên");
    assert.equal(formatCrmEntryTypeLabel(null), null);

    // Phase 1 enriched fields (campaign + distinct ad name)
    assert.deepEqual(
      formatCrmAdsSummary({
        entryType: "CLICK_TO_MESSENGER",
        fbCampaignName: "Tuyển dụng MINDA Q4",
        adName: "MINDA ca ngày",
        adId: "52573670376025",
      }),
      {
        entryTypeLabel: "Click-to-Messenger",
        campaignName: "Tuyển dụng MINDA Q4",
        adName: "MINDA ca ngày",
        pageName: null,
        headline: "Tuyển dụng MINDA Q4 · MINDA ca ngày",
      },
    );

    // Legacy raw_context fallback (quang_cao + page_ten)
    assert.deepEqual(
      formatCrmAdsSummary({
        rawContext: {
          page_ten: "HRP Việt Nam",
          quang_cao: "ANYDO thưởng 1 (ad_id: 52578039514225)",
          quang_cao_id: "52578039514225",
        },
      }),
      {
        entryTypeLabel: null,
        campaignName: null,
        adName: "ANYDO thưởng 1 (ad_id: 52578039514225)",
        pageName: "HRP Việt Nam",
        headline: "ANYDO thưởng 1 (ad_id: 52578039514225)",
      },
    );

    // ID-only fallback when ad title is absent
    assert.equal(
      formatCrmAdsSummary({
        entryType: "LEAD_FORM",
        adId: "52583268583025",
      })?.headline,
      "Quảng cáo #52583268583025",
    );

    // Empty source returns null
    assert.equal(formatCrmAdsSummary({ rawContext: { quang_cao: "" } }), null);
  });

  it("Manager bulk and full-assignee Recall to Kho chung helper & SSR controls render cleanly", async () => {
    const React = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { CrmManagementWorkspace, buildManagerRecallToPoolBody } = await import(
      "@/components/crm/crm-management-workspace"
    );

    const assigneeId = "83044abf-cc62-4611-9f8d-34f63bd3f2d1";
    const cycleId = "b4b2e7f1-02ef-42e4-af07-58652768b49e";

    assert.deepEqual(
      buildManagerRecallToPoolBody({
        mode: "SELECTED",
        careCycleIds: [cycleId],
        reason: "  Rút 1 số chọn về Kho chung  ",
        idempotencyKey: "idem-sel-1",
      }),
      {
        action: "RECALL_TO_POOL",
        care_cycle_ids: [cycleId],
        target_app_user_id: null,
        reason: "Rút 1 số chọn về Kho chung",
        idempotency_key: "idem-sel-1",
      },
    );

    assert.deepEqual(
      buildManagerRecallToPoolBody({
        mode: "ASSIGNEE",
        assigneeUserId: assigneeId,
        reason: "  Nhân sự nghỉ việc riêng  ",
        idempotencyKey: "idem-asg-1",
      }),
      {
        action: "RECALL_TO_POOL",
        care_cycle_ids: [],
        target_app_user_id: assigneeId,
        reason: "Nhân sự nghỉ việc riêng",
        idempotency_key: "idem-asg-1",
      },
    );

    const managerAccess = {
      canAccess: true,
      isFullAdmin: true,
      roles: ["CRM_ADMIN"],
      canOperateLeads: true,
      canSelfClaimQueue: false,
      canManageCrm: true,
      canAdminCrm: true,
      canViewBodAnalytics: true,
      canResolveDisputes: true,
      actorPersonId: null,
    };

    const mockCatalogs = {
      projects: [],
      industrial_parks: [],
      provinces: [],
      active_campaigns: [],
      tags: [],
      crm_assignees: [
        {
          app_user_id: assigneeId,
          display_name: "Dương Văn Thông",
          roles: ["CRM_AGENT"],
          is_telesale: true,
        },
      ],
    };

    const mockWeights = {
      can_edit_weights: true,
      can_manage_telesale: true,
      auto_weighted_dispatch_enabled: true,
      auto_assign_ads_lead_to_telesale: true,
      active_telesale_count: 2,
      items: [
        {
          app_user_id: assigneeId,
          employee_code: "HRP0012",
          display_name: "Dương Văn Thông",
          department_name: "Phòng Marketing",
          allocation_weight: 1,
          auto_dispatch_enabled: true,
          is_telesale: true,
          has_base_crm_role: true,
          max_open_assigned: null,
          weight_source: "MANUAL_BOD",
          note: null,
          version: 1,
          open_assigned_count: 91,
          overdue_open_count: 0,
          assigned_last_7d_count: 30,
          converted_last_7d_count: 2,
        },
      ],
    };

    // 1. ASSIGNED view with filtered assignee + selected row shows BOTH recall buttons
    const assignedHtml = renderToStaticMarkup(
      React.createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialPoolView: "ASSIGNED",
        initialQueueAssigneeFilter: assigneeId,
        initialSelectedCycleIds: [cycleId],
        initialCatalogs: mockCatalogs,
        initialWeightsData: mockWeights,
        initialQueueItems: [],
      }),
    );
    assert.match(assignedHtml, /data-testid="crm-assigned-recall-assignee-btn"/);
    assert.match(assignedHtml, /Rút toàn bộ của Dương Văn Thông về Kho chung/);
    assert.match(assignedHtml, /data-testid="crm-assigned-release-to-queue-btn"/);
    assert.match(assignedHtml, /Rút về Kho chung/);

    // 2. ASSIGNEE recall dialog renders pause-auto-dispatch checkbox for active Telesale
    const assigneeDialogHtml = renderToStaticMarkup(
      React.createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialPoolView: "ASSIGNED",
        initialQueueAssigneeFilter: assigneeId,
        initialRecallDialogMode: "ASSIGNEE",
        initialCatalogs: mockCatalogs,
        initialWeightsData: mockWeights,
        initialQueueItems: [],
      }),
    );
    assert.match(assigneeDialogHtml, /data-testid="crm-recall-to-pool-dialog"/);
    assert.match(assigneeDialogHtml, /data-testid="crm-recall-to-pool-reason"/);
    assert.match(assigneeDialogHtml, /data-testid="crm-recall-pause-auto-dispatch"/);
    assert.match(assigneeDialogHtml, /data-testid="crm-recall-to-pool-confirm-btn"/);
    assert.match(assigneeDialogHtml, /91/);

    // 3. SELECTED recall dialog does NOT render pause-auto-dispatch checkbox
    const selectedDialogHtml = renderToStaticMarkup(
      React.createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialPoolView: "ASSIGNED",
        initialSelectedCycleIds: [cycleId],
        initialRecallDialogMode: "SELECTED",
        initialCatalogs: mockCatalogs,
        initialWeightsData: mockWeights,
        initialQueueItems: [],
      }),
    );
    assert.match(selectedDialogHtml, /data-testid="crm-recall-to-pool-dialog"/);
    assert.doesNotMatch(
      selectedDialogHtml,
      /data-testid="crm-recall-pause-auto-dispatch"/,
    );
  });

  it("renders Branch Leader scope badge, scoped settings tab, and Admin branch-leader assignment card", async () => {
    const React = (await import("react")).default;
    const { renderToStaticMarkup } = await import("react-dom/server");
    const {
      CrmManagementWorkspace,
      formatBranchLeaderScopeBadge,
    } = await import("./crm-management-workspace.tsx");

    assert.equal(
      formatBranchLeaderScopeBadge([
        { branch_code: "BN", display_name: "Bắc Ninh" },
      ]),
      "CRM Leader · Bắc Ninh",
    );
    assert.equal(
      formatBranchLeaderScopeBadge([
        { branch_code: "BN", display_name: "Bắc Ninh" },
        { branch_code: "VP", display_name: "Vĩnh Phúc" },
        { branch_code: "HY", display_name: "Hưng Yên" },
      ]),
      "CRM Leader · 3 chi nhánh",
    );

    const branchWeights = {
      can_edit_weights: true,
      can_manage_telesale: false,
      auto_weighted_dispatch_enabled: true,
      auto_assign_ads_lead_to_telesale: true,
      active_telesale_count: 1,
      items: [
        {
          app_user_id: "11111111-1111-4111-8111-111111111111",
          employee_code: "HRP0099",
          display_name: "Telesale Bắc Ninh",
          department_name: "Telesale",
          branch_ids: ["b1"],
          branch_names: ["Bắc Ninh"],
          allocation_weight: 2,
          auto_dispatch_enabled: true,
          is_telesale: true,
          has_base_crm_role: false,
          max_open_assigned: 100,
          weight_source: "MANUAL_BOD",
          note: null,
          version: 1,
          open_assigned_count: 5,
          overdue_open_count: 0,
          assigned_last_7d_count: 10,
          converted_last_7d_count: 2,
        },
      ],
    };

    // Branch Leader settings: shows scope badge + scoped weights + branch tag; hides global cards
    const leaderHtml = renderToStaticMarkup(
      React.createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canAdminCrm: false,
          canViewBodAnalytics: true,
          isBranchScopedManager: true,
          managedBranchIds: ["b1"],
          managedBranches: [
            { branch_id: "b1", branch_code: "BN", display_name: "Bắc Ninh" },
          ],
        },
        initialTab: "settings",
        initialWeightsData: branchWeights,
      }),
    );
    assert.match(leaderHtml, /data-testid="crm-branch-leader-scope-badge"/);
    assert.match(leaderHtml, /CRM Leader · Bắc Ninh/);
    assert.match(leaderHtml, /data-testid="crm-weights-panel"/);
    assert.match(leaderHtml, /data-testid="crm-weight-branch-badge"/);
    assert.doesNotMatch(leaderHtml, /data-testid="crm-branch-leader-admin-card"/);
    assert.doesNotMatch(leaderHtml, /Danh mục Tag Chăm sóc Phân màu/);

    // Global Admin settings: renders Branch Leader admin card
    const adminHtml = renderToStaticMarkup(
      React.createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canAdminCrm: true,
          canViewBodAnalytics: true,
        },
        initialTab: "settings",
        initialWeightsData: branchWeights,
        initialBranchLeaderData: {
          branches: [
            {
              branch_id: "b1",
              branch_code: "BN",
              display_name: "Bắc Ninh",
              branch_kind: "BRANCH",
            },
          ],
          leaders: [
            {
              app_user_id: "22222222-2222-4222-8222-222222222222",
              employee_code: "HRP0010",
              display_name: "Leader BN",
              department_name: "Vận hành",
              branch_ids: ["b1"],
              branches: [
                { branch_id: "b1", branch_code: "BN", display_name: "Bắc Ninh" },
              ],
            },
          ],
          eligible_staff: [],
        },
      }),
    );
    assert.match(adminHtml, /data-testid="crm-branch-leader-admin-card"/);
    assert.match(adminHtml, /Phân quyền CRM Leader theo Chi nhánh/);
    assert.match(adminHtml, /Leader BN/);

    // Transfer branch pool action is Admin-only (hidden from branch-scoped leaders)
    const mgmtSource = readRel("src/components/crm/crm-management-workspace.tsx");
    assert.match(mgmtSource, /canAdminCrm && !isBranchScopedManager/);
    assert.match(mgmtSource, /data-testid="crm-pool-transfer-branch-btn"/);
    assert.match(mgmtSource, /data-testid="crm-transfer-branch-dialog"/);
  });

  it("supports analytics date presets, telesale-default matrix, agent popup metrics, and lead freshness timestamps", async () => {
    const React = (await import("react")).default;
    const { renderToStaticMarkup } = await import("react-dom/server");
    const {
      CRM_ANALYTICS_DATE_PRESETS,
      computeCrmAnalyticsDatePreset,
      matchCrmAnalyticsDatePreset,
      formatHcmRelativeAge,
      formatHcmDateTimeFull,
    } = await import("./crm-client-helpers.ts");
    const {
      CrmManagementWorkspace,
      filterAnalyticsStaffMatrix,
      buildAgentQuickReportMetrics,
    } = await import("./crm-management-workspace.tsx");

    // 1. Date presets across VN calendar boundaries (2026-12-30 is Wednesday)
    assert.equal(CRM_ANALYTICS_DATE_PRESETS.length, 7);
    assert.deepEqual(computeCrmAnalyticsDatePreset("TODAY", "2026-12-30"), {
      date_from: "2026-12-30",
      date_to: "2026-12-30",
    });
    assert.deepEqual(computeCrmAnalyticsDatePreset("YESTERDAY", "2026-01-01"), {
      date_from: "2025-12-31",
      date_to: "2025-12-31",
    });
    assert.deepEqual(computeCrmAnalyticsDatePreset("THIS_WEEK", "2026-12-30"), {
      date_from: "2026-12-28",
      date_to: "2026-12-30",
    });
    assert.deepEqual(computeCrmAnalyticsDatePreset("LAST_7_DAYS", "2026-12-30"), {
      date_from: "2026-12-24",
      date_to: "2026-12-30",
    });
    assert.deepEqual(computeCrmAnalyticsDatePreset("THIS_MONTH", "2026-12-30"), {
      date_from: "2026-12-01",
      date_to: "2026-12-30",
    });
    assert.deepEqual(computeCrmAnalyticsDatePreset("LAST_MONTH", "2026-01-15"), {
      date_from: "2025-12-01",
      date_to: "2025-12-31",
    });
    assert.deepEqual(computeCrmAnalyticsDatePreset("LAST_30_DAYS", "2026-12-30"), {
      date_from: "2026-12-01",
      date_to: "2026-12-30",
    });
    assert.equal(
      matchCrmAnalyticsDatePreset("2026-12-28", "2026-12-30", "2026-12-30"),
      "THIS_WEEK",
    );
    assert.equal(
      matchCrmAnalyticsDatePreset("2026-12-05", "2026-12-10", "2026-12-30"),
      null,
    );

    // 2. Relative age & freshness tiers in Asia/Ho_Chi_Minh
    const nowMs = Date.parse("2026-12-30T10:00:00.000Z"); // 17:00 VN
    assert.equal(formatHcmRelativeAge("2026-12-30T09:59:30.000Z", nowMs).tier, "fresh");
    assert.equal(formatHcmRelativeAge("2026-12-30T09:30:00.000Z", nowMs).label, "30 phút trước");
    assert.equal(formatHcmRelativeAge("2026-12-30T05:00:00.000Z", nowMs).shortLabel, "Mới hôm nay");
    assert.equal(formatHcmRelativeAge("2026-12-28T05:00:00.000Z", nowMs).tier, "warm");
    assert.equal(formatHcmRelativeAge("2026-12-20T05:00:00.000Z", nowMs).tier, "aging");
    assert.equal(formatHcmRelativeAge("2026-12-01T05:00:00.000Z", nowMs).tier, "stale");
    assert.equal(formatHcmRelativeAge(null, nowMs), null);
    assert.match(formatHcmDateTimeFull("2026-12-30T09:30:00.000Z"), /30\/12\/2026/);

    // 3. Matrix filter defaults to Telesale (supports both flag & fallback Set)
    const rows = [
      {
        app_user_id: "u1",
        display_name: "Telesale 1",
        is_telesale: true,
        assigned_cycle_count: 10,
        meaningful_touched_count: 5,
        converted_count: 2,
        conversion_rate_pct: 20,
        first_contacted_count: 8,
        total_attempts_count: 16,
      },
      {
        app_user_id: "u2",
        display_name: "Telesale 2",
        assigned_cycle_count: 6,
        meaningful_touched_count: 2,
        converted_count: 1,
        conversion_rate_pct: 16.67,
      },
      {
        app_user_id: "u3",
        display_name: "Other Staff",
        is_telesale: false,
        assigned_cycle_count: 4,
        meaningful_touched_count: 1,
        converted_count: 0,
        conversion_rate_pct: 0,
      },
    ];
    const teleOnly = filterAnalyticsStaffMatrix(rows, {
      scope: "TELESALE",
      telesaleUserIds: new Set(["u2"]),
    });
    assert.equal(teleOnly.telesaleCount, 2);
    assert.equal(teleOnly.allCount, 3);
    assert.deepEqual(
      teleOnly.visibleRows.map((r) => r.app_user_id),
      ["u1", "u2"],
    );
    const allStaff = filterAnalyticsStaffMatrix(rows, {
      scope: "ALL",
      telesaleUserIds: new Set(["u2"]),
    });
    assert.equal(allStaff.visibleRows.length, 3);

    // 4. Per-agent quick report metrics & zero-division safety
    const m = buildAgentQuickReportMetrics(rows[0], 20);
    assert.equal(m.firstContactRatePct, 80);
    assert.equal(m.uncontactedCount, 2);
    assert.equal(m.meaningfulRatePct, 50);
    assert.equal(m.avgAttemptsPerContacted, 2);
    assert.equal(m.shareOfAssignedPct, 50);
    const zero = buildAgentQuickReportMetrics(
      {
        app_user_id: "u0",
        display_name: "Empty",
        assigned_cycle_count: 0,
        meaningful_touched_count: 0,
        converted_count: 0,
        conversion_rate_pct: 0,
      },
      0,
    );
    assert.equal(zero.firstContactRatePct, 0);
    assert.equal(zero.avgAttemptsPerContacted, 0);
    assert.equal(zero.shareOfAssignedPct, 0);

    // 5. Render verification: Analytics tab calendar button + presets, Queue row timestamps
    const mgmtSource = readRel("src/components/crm/crm-management-workspace.tsx");
    assert.match(mgmtSource, /id="an-from"[\s\S]{0,120}showCalendarButton/);
    assert.match(mgmtSource, /id="an-to"[\s\S]{0,120}showCalendarButton/);
    assert.match(mgmtSource, /data-testid="crm-analytics-date-presets"/);
    assert.match(mgmtSource, /data-testid="crm-analytics-matrix-scope-toggle"/);
    assert.match(mgmtSource, /dataTestId="crm-analytics-staff-popup"/);
    assert.match(mgmtSource, /dataTestId="crm-queue-lead-freshness"/);
    assert.match(mgmtSource, /data-testid="crm-queue-lead-source-time"/);
    assert.match(mgmtSource, /data-testid="crm-queue-lead-activity-times"/);

    const analyticsHtml = renderToStaticMarkup(
      React.createElement(CrmManagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialTab: "analytics",
      }),
    );
    assert.match(analyticsHtml, /data-testid="crm-analytics-date-presets"/);
    assert.match(analyticsHtml, /Hôm nay/);
    assert.match(analyticsHtml, /Hôm qua/);
    assert.match(analyticsHtml, /Tuần này/);
    assert.match(analyticsHtml, /Tháng này/);
    assert.match(analyticsHtml, /Chọn ngày từ lịch/);

    const leadsSource = readRel("src/components/crm/crm-leads-workspace.tsx");
    assert.match(leadsSource, /data-testid="crm-leads-source-time"/);
    assert.match(leadsSource, /data-testid="crm-leads-activity-times"/);
    assert.match(leadsSource, /data-testid="crm-kanban-lead-times"/);

    // Regression: loadWeights useEffect must NOT depend on weightsData (infinite fetch loop)
    assert.match(mgmtSource, /activeTab === "analytics" && !hasLoadedWeightsRef\.current/);
    assert.match(mgmtSource, /\}, \[activeTab, canManageCrm, loadWeights\]\);/);
    assert.doesNotMatch(mgmtSource, /\}, \[activeTab, canManageCrm, loadWeights, weightsData\]\);/);
  });

  it("renders CrmBotPerformanceSection (KPIs, 0-lead channel health, FB campaigns) and defaults /crm/leads to 4-col Kanban", async () => {
    const React = (await import("react")).default;
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { CrmBotPerformanceSection } = await import(
      "@/components/crm/crm-management-workspace"
    );

    const botHtml = renderToStaticMarkup(
      React.createElement(CrmBotPerformanceSection, {
        botPerformance: {
          total_captures: 29,
          unique_cycles_count: 13,
          new_cycles_count: 10,
          reengaged_cycles_count: 3,
          facebook_captures: 26,
          zalo_oa_captures: 3,
          click_to_messenger_count: 4,
          lead_form_count: 1,
          comment_count: 2,
          organic_inbox_count: 19,
          full_ads_metadata_count: 3,
          id_only_ads_metadata_count: 1,
          first_contacted_count: 9,
          scheduled_appointments_count: 2,
          converted_count: 1,
          conversion_rate_pct: 7.69,
          latest_captured_at: "2026-12-30T12:02:02.000Z",
        },
        botByChannelAccount: [
          {
            channel_account_id: "ca-1",
            channel_kind: "FACEBOOK_PAGE",
            external_account_id: "1232087196665410",
            channel_name: "HRP Việt Nam",
            branch_id: "br-ho",
            branch_code: "HO",
            branch_name: "Trụ sở HO",
            capture_count: 26,
            unique_cycles_count: 11,
            new_cycles_count: 9,
            click_to_messenger_count: 4,
            lead_form_count: 1,
            comment_count: 2,
            organic_inbox_count: 19,
            full_ads_metadata_count: 3,
            id_only_ads_metadata_count: 1,
            first_contacted_count: 8,
            scheduled_appointments_count: 2,
            converted_count: 1,
            conversion_rate_pct: 9.09,
            period_latest_captured_at: "2026-12-30T12:02:02.000Z",
            latest_captured_at: "2026-12-30T12:02:02.000Z",
          },
          {
            channel_account_id: "ca-2",
            channel_kind: "ZALO_OA",
            external_account_id: "513711630796103098",
            channel_name: "Zalo OA – HRP Việt Nam",
            branch_id: "br-ho",
            branch_code: "HO",
            branch_name: "Trụ sở HO",
            capture_count: 0,
            unique_cycles_count: 0,
            new_cycles_count: 0,
            click_to_messenger_count: 0,
            lead_form_count: 0,
            comment_count: 0,
            organic_inbox_count: 0,
            full_ads_metadata_count: 0,
            id_only_ads_metadata_count: 0,
            first_contacted_count: 0,
            scheduled_appointments_count: 0,
            converted_count: 0,
            conversion_rate_pct: 0,
            period_latest_captured_at: null,
            latest_captured_at: "2026-12-26T16:21:56.000Z",
          },
          {
            channel_account_id: "ca-3",
            channel_kind: "FACEBOOK_PAGE",
            external_account_id: "1347522398435456",
            channel_name: "Hr Partner Bắc Giang - Quang Châu",
            branch_id: "br-bn",
            branch_code: "BACNINH",
            branch_name: "Chi nhánh Bắc Ninh",
            capture_count: 0,
            unique_cycles_count: 0,
            new_cycles_count: 0,
            click_to_messenger_count: 0,
            lead_form_count: 0,
            comment_count: 0,
            organic_inbox_count: 0,
            full_ads_metadata_count: 0,
            id_only_ads_metadata_count: 0,
            first_contacted_count: 0,
            scheduled_appointments_count: 0,
            converted_count: 0,
            conversion_rate_pct: 0,
            period_latest_captured_at: null,
            latest_captured_at: null,
          },
        ],
        botByFbCampaign: [
          {
            campaign_label: "Piagio - Bản sao 3",
            fb_campaign_name: "Piagio - Bản sao 3",
            adset_name: "Piagio - Bản sao 1",
            ad_name: "Piagio",
            metadata_confidence: "FULL",
            capture_count: 3,
            unique_cycles_count: 2,
            first_contacted_count: 2,
            scheduled_appointments_count: 1,
            converted_count: 1,
            conversion_rate_pct: 50,
            latest_captured_at: "2026-12-30T05:18:08.000Z",
          },
        ],
      }),
    );

    assert.match(botHtml, /data-testid="crm-bot-performance-section"/);
    assert.match(botHtml, /Hiệu suất Bot &amp; Nguồn Tự động/);
    assert.match(botHtml, /data-testid="bot-kpi-total"/);
    assert.match(botHtml, /10 chu kỳ mới · 3 tái tương tác/);
    assert.match(botHtml, /FB: 26 · Zalo: 3/);
    assert.match(botHtml, /data-testid="crm-bot-channel-health-table"/);
    assert.match(botHtml, /Đang đổ số/);
    assert.match(botHtml, /Im ắng/);
    assert.match(botHtml, /Chưa có số/);
    assert.match(botHtml, /Hr Partner Bắc Giang - Quang Châu/);
    assert.match(botHtml, /data-testid="crm-bot-fb-campaigns-table"/);
    assert.match(botHtml, /Piagio - Bản sao 3/);
    assert.match(botHtml, /FULL/);

    // Verify default /crm/leads view is Kanban 4 cột when ?view= is absent
    const prevParams = globalThis.__CRM_TEST_SEARCH_PARAMS__;
    try {
      globalThis.__CRM_TEST_SEARCH_PARAMS__ = "";
      const defaultLeadsHtml = renderWithNotify(
        createElement(CrmLeadsWorkspace, {
          access: {
            canAccess: true,
            canOperateLeads: true,
            canManageCrm: false,
            canViewBodAnalytics: false,
          },
          initialItems: [
            {
              care_cycle_id: CYCLE_ID,
              contact_id: "30000000-0000-4000-8000-000000000001",
              display_name: "Nguyễn Văn Mẫu",
              primary_phone: "0901234567",
              queue_state: "ASSIGNED",
              stage: "NEW",
              latest_source_channel: "FACEBOOK",
              created_at: "2026-12-30T08:00:00.000Z",
              assigned_at: "2026-12-30T08:05:00.000Z",
              latest_source_at: "2026-12-30T08:00:00.000Z",
              version: 1,
              tags: [],
            },
          ],
        }),
      );
      assert.match(defaultLeadsHtml, /data-testid="crm-kanban-column-body-NEW"/);
    } finally {
      globalThis.__CRM_TEST_SEARCH_PARAMS__ = prevParams;
    }

    // Verify URL sync preserves clean URL for default kanban and writes ?view=table for table
    const leadsSource = readRel("src/components/crm/crm-leads-workspace.tsx");
    assert.match(leadsSource, /syncParam\("view", viewMode === "table" \? "table" : null\);/);
    assert.match(leadsSource, /if \(saved !== "table"\) return;/);
  });

  it("renders offboarding last worked project on both Kanban cards and Table rows (HRP & Vendor)", () => {
    const prevParams = globalThis.__CRM_TEST_SEARCH_PARAMS__;
    const offItems = [
      {
        care_cycle_id: "40000000-0000-4000-8000-000000000001",
        contact_id: "30000000-0000-4000-8000-000000000011",
        full_name: "Trần Offboarding Vendor",
        primary_phone: "0901234568",
        queue_state: "QUEUED",
        stage: "NEW",
        latest_source_channel: "OFFBOARDING",
        offboarding_origin_kind: "VENDOR",
        offboarding_partner_name: "VD HƯNG TD",
        offboarding_last_project_name: "Luxshare Bắc Giang",
        offboarding_last_off_date: "2026-12-20",
        days_since_off: 11,
        created_at: "2026-12-31T06:00:00.000Z",
        latest_source_at: "2026-12-31T06:00:00.000Z",
        version: 1,
        tags: [],
      },
      {
        care_cycle_id: "40000000-0000-4000-8000-000000000002",
        contact_id: "30000000-0000-4000-8000-000000000012",
        full_name: "Lê Offboarding HRP",
        primary_phone: "0901234569",
        queue_state: "ASSIGNED",
        stage: "NEW",
        latest_source_channel: "OFFBOARDING",
        offboarding_origin_kind: "HRP_DIRECT",
        offboarding_last_project_name: "Anydo Vĩnh Phúc",
        offboarding_last_off_date: "2026-12-25",
        days_since_off: 6,
        created_at: "2026-12-31T07:00:00.000Z",
        latest_source_at: "2026-12-31T07:00:00.000Z",
        version: 1,
        tags: [],
      },
    ];
    try {
      globalThis.__CRM_TEST_SEARCH_PARAMS__ = "";
      const kanbanHtml = renderWithNotify(
        createElement(CrmLeadsWorkspace, {
          access: {
            canAccess: true,
            canOperateLeads: true,
            canManageCrm: true,
            canViewBodAnalytics: false,
          },
          initialItems: offItems,
        }),
      );
      assert.match(kanbanHtml, /data-testid="crm-leads-kanban-offboarding-project"/);
      assert.match(kanbanHtml, /Dự án gần nhất: Luxshare Bắc Giang · Nghỉ 20\/12\/2026 \(11 ngày\)/);
      assert.match(kanbanHtml, /Dự án gần nhất: Anydo Vĩnh Phúc · Nghỉ 25\/12\/2026 \(6 ngày\)/);

      globalThis.__CRM_TEST_SEARCH_PARAMS__ = "view=table";
      const tableHtml = renderWithNotify(
        createElement(CrmLeadsWorkspace, {
          access: {
            canAccess: true,
            canOperateLeads: true,
            canManageCrm: true,
            canViewBodAnalytics: false,
          },
          initialItems: offItems,
        }),
      );
      assert.match(tableHtml, /data-testid="crm-leads-table-offboarding-project"/);
      assert.match(tableHtml, /Dự án gần nhất: Luxshare Bắc Giang · Nghỉ 20\/12\/2026 \(11 ngày\)/);
      assert.match(tableHtml, /Dự án gần nhất: Anydo Vĩnh Phúc · Nghỉ 25\/12\/2026 \(6 ngày\)/);
    } finally {
      globalThis.__CRM_TEST_SEARCH_PARAMS__ = prevParams;
    }
  });
});
