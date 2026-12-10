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
export function useSearchParams() { return new URLSearchParams(); }`,
        shortCircuit: true,
      };
    }
    if (url === "mock:lucide-react") {
      return {
        format: "module",
        source: `import { createElement } from "react";
const makeIcon = (name) => function Icon(props) { return createElement("svg", { "data-icon": name, ...props }); };
const names = [
  "AlertTriangle","ArrowLeft","ArrowRight","BarChart3","Bookmark","Bot","Calendar","Check","CheckCircle2",
  "CheckSquare","ChevronLeft","ChevronRight","Clock","Copy","ExternalLink","Filter","Lock","Megaphone","MessageSquare",
  "MessageSquarePlus","Phone","Plug","Plus","RefreshCw","RotateCcw","Save","Search","Send",
  "ShieldAlert","Sparkles","Tag","Trash2","User","UserCheck","UserPlus","Users","X","XCircle"
];
const map = Object.fromEntries(names.map((n) => [n, makeIcon(n)]));
export const AlertTriangle = map.AlertTriangle;
export const ArrowLeft = map.ArrowLeft;
export const ArrowRight = map.ArrowRight;
export const BarChart3 = map.BarChart3;
export const Bookmark = map.Bookmark;
export const Bot = map.Bot;
export const Calendar = map.Calendar;
export const Check = map.Check;
export const CheckCircle2 = map.CheckCircle2;
export const CheckSquare = map.CheckSquare;
export const ChevronLeft = map.ChevronLeft;
export const ChevronRight = map.ChevronRight;
export const Clock = map.Clock;
export const Copy = map.Copy;
export const ExternalLink = map.ExternalLink;
export const Filter = map.Filter;
export const Lock = map.Lock;
export const Megaphone = map.Megaphone;
export const MessageSquare = map.MessageSquare;
export const MessageSquarePlus = map.MessageSquarePlus;
export const Phone = map.Phone;
export const Plug = map.Plug;
export const Plus = map.Plus;
export const RefreshCw = map.RefreshCw;
export const RotateCcw = map.RotateCcw;
export const Save = map.Save;
export const Search = map.Search;
export const Send = map.Send;
export const ShieldAlert = map.ShieldAlert;
export const Sparkles = map.Sparkles;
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
  Content: ({ children, sideOffset: _s, align: _a, ...props }) => createElement("div", props, children),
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
const { crmUiErrorMessage } = await import("@/components/crm/crm-client-helpers");
const {
  CrmManagementWorkspace,
  parseAllocationWeightInput,
  resolveManagementVisibleTabs,
} = await import("@/components/crm/crm-management-workspace");
const { CrmLeadDrawer } = await import("@/components/crm/crm-lead-drawer");
const {
  CrmInboxWorkspace,
  crmInboxErrorMessage,
  formatPriorityCountdownBadge,
  formatReclaimReasonLabel,
} = await import("@/components/crm/crm-inbox-workspace");
const { CrmReEngagementWorkspace } = await import(
  "@/components/crm/crm-re-engagement-workspace"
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
      ["analytics", "weights"],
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

    // BoD sees ONLY analytics & weights tabs; queue/reconcile/settings are hidden
    assert.match(html, /data-testid="crm-tab-analytics"/);
    assert.match(html, /data-testid="crm-tab-weights"/);
    assert.doesNotMatch(html, /data-testid="crm-tab-queue"/);
    assert.doesNotMatch(html, /data-testid="crm-tab-reconcile"/);
    assert.doesNotMatch(html, /data-testid="crm-tab-settings"/);

    // Weights panel renders strictly internal 0-PII columns and editable controls
    assert.match(html, /data-testid="crm-weights-panel"/);
    assert.match(html, /Mã NV/);
    assert.match(html, /Nhân sự/);
    assert.match(html, /Phòng ban/);
    assert.match(html, /Trọng số \(0–10\)/);
    assert.match(html, /Nhận tự động/);
    assert.match(html, /Giới hạn đang mở/);
    assert.match(html, /Đang giữ \/ Quá hạn/);
    assert.match(html, /Đã chia \/ Convert 7 ngày/);
    assert.match(html, /HRP001/);
    assert.match(html, /Nguyễn Thị Hoa/);
    assert.match(html, /Phòng Tuyển dụng MKT/);

    // Editable inputs & save buttons exist and are NOT disabled
    const inputTagMatch = html.match(
      new RegExp(`<input[^>]*data-testid="crm-weight-input-${AGENT_A_ID}"[^>]*>`),
    );
    assert.ok(inputTagMatch, "weight input for Agent A should exist");
    assert.doesNotMatch(inputTagMatch[0], /\bdisabled\b/);
    assert.match(
      html,
      new RegExp(`data-testid="crm-weight-save-${AGENT_A_ID}"`),
    );
    assert.doesNotMatch(html, /data-testid="crm-weights-readonly-banner"/);

    // Strict 0-PII: no applicant phone/CCCD column or PII endpoints in page route
    assert.doesNotMatch(html, /Số điện thoại/);
    assert.doesNotMatch(html, /CCCD/);

    const pageSrc = readRel("src/app/crm/management/page.tsx");
    assert.match(pageSrc, /"weights"/);
    assert.match(pageSrc, /requestedTab === "weights" \? "weights" : "analytics"/);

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
    assert.match(adminHtml, /Tự giao NLĐ nghỉ việc cho Người tuyển gốc/);
    assert.match(adminHtml, /data-testid="crm-policy-x1-days"/);
    assert.match(adminHtml, /data-testid="crm-policy-auto-web-pm"/);
    assert.match(adminHtml, /Tự giao đơn Web cho QLDA dự án/);
    assert.match(adminHtml, /data-testid="crm-policy-x2-days"/);
    assert.match(adminHtml, /data-testid="crm-policy-auto-weighted"/);
    assert.match(adminHtml, /Tự động chia Lead rơi về Kho chung theo Trọng số/);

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

    // Verify PATCH payload includes all 5 new fields
    const mgmtSrc = readRel("src/components/crm/crm-management-workspace.tsx");
    assert.match(mgmtSrc, /auto_assign_offboarding_to_recruiter:/);
    assert.match(mgmtSrc, /recruiter_offboarding_priority_days:/);
    assert.match(mgmtSrc, /auto_assign_web_lead_to_pm:/);
    assert.match(mgmtSrc, /web_lead_pm_priority_days:/);
    assert.match(mgmtSrc, /auto_weighted_dispatch_enabled:/);
  });

  it("renders Queue tab Chia tự động theo Trọng số button wired to AUTO_DISPATCH_WEIGHTED", () => {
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
    assert.match(html, /Chia tự động theo Trọng số/);

    const mgmtSrc = readRel("src/components/crm/crm-management-workspace.tsx");
    assert.match(mgmtSrc, /action:\s*"AUTO_DISPATCH_WEIGHTED"/);
    assert.match(mgmtSrc, /claim_count:\s*50/);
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

    assert.equal(formatPriorityCountdownBadge({ priority_reclaim_due_at: null }, nowMs), null);

    assert.match(
      formatReclaimReasonLabel("PRIORITY_WINDOW_EXPIRED:PRIORITY_OFFBOARDING_RECRUITER") ?? "",
      /Hết hạn ưu tiên Người tuyển gốc/,
    );
    assert.match(
      formatReclaimReasonLabel("PRIORITY_WINDOW_EXPIRED:PRIORITY_WEB_PROJECT_PM") ?? "",
      /Hết hạn ưu tiên QLDA dự án/,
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
    assert.match(mgmtCss, /\.weightCapInput\s*\{[\s\S]*?width:\s*9\.75rem/);
  });

  it("places Chiến dịch tab #2 for Manager/Admin, excludes it for BoD, and falls back ?tab=campaigns to analytics for BoD", () => {
    const managerTabs = resolveManagementVisibleTabs({
      canManageCrm: true,
      canViewBodAnalytics: true,
    });
    assert.deepEqual(
      managerTabs.map((t) => t.key),
      ["queue", "campaigns", "reconcile", "weights", "settings", "analytics"],
    );
    assert.equal(managerTabs[1].label, "Chiến dịch");

    const managerNoAnalyticsTabs = resolveManagementVisibleTabs({
      canManageCrm: true,
      canViewBodAnalytics: false,
    });
    assert.deepEqual(
      managerNoAnalyticsTabs.map((t) => t.key),
      ["queue", "campaigns", "reconcile", "weights", "settings"],
    );

    const bodTabs = resolveManagementVisibleTabs({
      canManageCrm: false,
      canViewBodAnalytics: true,
    });
    assert.deepEqual(
      bodTabs.map((t) => t.key),
      ["analytics", "weights"],
    );

    const pageSrc = readRel("src/app/crm/management/page.tsx");
    assert.match(pageSrc, /"campaigns"/);
    assert.match(
      pageSrc,
      /if\s*\(!access\.canManageCrm\)\s*\{\s*initialTab\s*=\s*requestedTab === "weights"\s*\?\s*"weights"\s*:\s*"analytics";/,
    );

    // BoD-only forced to initialTab="campaigns" must still fall back to analytics and hide campaigns tab/panel
    const bodCampaignHtml = renderWithNotify(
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
    assert.doesNotMatch(bodCampaignHtml, /data-testid="crm-tab-campaigns"/);
    assert.doesNotMatch(bodCampaignHtml, /data-testid="crm-campaigns-panel"/);
  });

  it("renders standalone Chiến dịch tab panel with search, active count pill, and removes campaign card from Queue tab", () => {
    const managerAccess = {
      canAccess: true,
      canOperateLeads: true,
      canManageCrm: true,
      canViewBodAnalytics: true,
    };
    const sampleCampaigns = [
      {
        campaign_id: "camp-1",
        code: "RECARE-Q4",
        name: "Tái chăm sóc miền Bắc Q4",
        channel_hint: "ZALO_OA",
        target_project_id: "prj-a",
        target_project_name: "Dự án Luxshare Bắc Giang",
        target_industrial_park_id: null,
        target_industrial_park_name: null,
        manager_app_user_id: null,
        active: true,
        version: 1,
      },
      {
        campaign_id: "camp-2",
        code: "OFF-OLD",
        name: "Chiến dịch đã tạm dừng",
        channel_hint: null,
        target_project_id: null,
        target_project_name: null,
        target_industrial_park_id: null,
        target_industrial_park_name: null,
        manager_app_user_id: null,
        active: false,
        version: 2,
      },
    ];

    const campaignsHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "campaigns",
        initialCampaigns: sampleCampaigns,
      }),
    );

    assert.match(campaignsHtml, /data-testid="crm-campaigns-panel"/);
    assert.match(campaignsHtml, /data-testid="crm-campaigns-search"/);
    assert.match(campaignsHtml, /Tạo chiến dịch/);
    assert.match(campaignsHtml, /Quản lý Chiến dịch tuyển dụng &amp; Tái chăm sóc/);
    assert.match(campaignsHtml, /RECARE-Q4/);
    assert.match(campaignsHtml, /Tái chăm sóc miền Bắc Q4/);
    // Active count pill on crm-tab-campaigns shows 1 (only active campaigns)
    assert.match(
      campaignsHtml,
      /data-testid="crm-tab-campaigns"[^>]*>[\s\S]*?<span class="tabCountPill">1<\/span>/,
    );

    const queueHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialQueueItems: [],
        initialCampaigns: sampleCampaigns,
      }),
    );

    assert.doesNotMatch(queueHtml, /data-testid="crm-campaigns-panel"/);
    assert.doesNotMatch(queueHtml, /Quản lý Chiến dịch tuyển dụng &amp; Tái chăm sóc/);
    // Active count pill still displays on tab strip when viewing Queue tab
    assert.match(
      queueHtml,
      /data-testid="crm-tab-campaigns"[^>]*>[\s\S]*?<span class="tabCountPill">1<\/span>/,
    );

    // Campaigns panel renders <ErrorState> instead of empty state when loadCampaigns fails
    const mgmtSrc = readRel("src/components/crm/crm-management-workspace.tsx");
    assert.match(mgmtSrc, /setCampaignsError\(res\.message\)/);
    assert.match(
      mgmtSrc,
      /\{campaignsError \? <ErrorState detail=\{campaignsError\} \/> : null\}[\s\S]*?\{!campaignsError \? \(\s*<Card>/,
    );
  });

  it("verifies CrmReEngagementWorkspace removes #enq-project/#enq-kcn and shows manage-campaigns link only for managers", () => {
    const reengageSrc = readRel("src/components/crm/crm-re-engagement-workspace.tsx");
    assert.doesNotMatch(reengageSrc, /id="enq-project"/);
    assert.doesNotMatch(reengageSrc, /id="enq-kcn"/);
    assert.match(
      reengageSrc,
      /\{canManage \? \(\s*<Link\s+href="\/crm\/management\?tab=campaigns"\s+data-testid="crm-reengage-manage-campaigns-link"/,
    );

    // Smoke-render both manager and non-manager access without throwing
    const mgrRender = renderWithNotify(
      createElement(CrmReEngagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: false,
        },
      }),
    );
    const agentRender = renderWithNotify(
      createElement(CrmReEngagementWorkspace, {
        access: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: false,
          canViewBodAnalytics: false,
        },
      }),
    );
    assert.match(mgrRender, /Tái chăm sóc NLĐ nghỉ/);
    assert.match(agentRender, /Tái chăm sóc NLĐ nghỉ/);
  });

  it("renders 3 Queue modes (general, vendor, assigned) and offboarding origin badges on CrmManagementWorkspace", () => {
    const managerAccess = {
      canAccess: true,
      canOperateLeads: true,
      canManageCrm: true,
      canViewBodAnalytics: true,
    };
    const sampleQueueItems = [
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
        has_new_inbound_touch: false,
        reapplied_after_dnc: false,
        tags: [],
        version: 1,
      },
    ];

    const generalHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialQueueMode: "QUEUED_GENERAL",
        initialPoolCounts: { general_queued: 12, vendor_offboarding_queued: 4 },
        initialQueueItems: sampleQueueItems,
      }),
    );

    assert.match(generalHtml, /data-testid="crm-queue-mode-general"/);
    assert.match(generalHtml, /data-testid="crm-queue-mode-vendor"/);
    assert.match(generalHtml, /data-testid="crm-queue-mode-assigned"/);
    assert.match(generalHtml, /Kho chờ/);
    assert.match(generalHtml, /Kho NLĐ Vendor nghỉ/);
    assert.match(generalHtml, /Đang phụ trách/);
    assert.match(generalHtml, />12</);
    assert.match(generalHtml, />4</);
    assert.match(generalHtml, /Nguồn Vendor/);
    assert.match(generalHtml, /Vendor An Phát/);
    assert.match(generalHtml, /NLĐ nghỉ · CTV/);
    assert.match(generalHtml, /CTV Trần Bình/);
    assert.match(generalHtml, /data-testid="crm-auto-dispatch-weighted-btn"/);

    const vendorEmptyHtml = renderWithNotify(
      createElement(CrmManagementWorkspace, {
        access: managerAccess,
        initialTab: "queue",
        initialQueueMode: "QUEUED_VENDOR",
        initialPoolCounts: { general_queued: 12, vendor_offboarding_queued: 0 },
        initialQueueItems: [],
      }),
    );

    assert.doesNotMatch(vendorEmptyHtml, /data-testid="crm-auto-dispatch-weighted-btn"/);
    assert.match(vendorEmptyHtml, /data-testid="crm-queue-vendor-banner"/);
    assert.match(vendorEmptyHtml, /Kho NLĐ Vendor nghỉ hiện đang trống/);
    assert.match(vendorEmptyHtml, /Giao việc/);

    const mgmtSrc = readRel("src/components/crm/crm-management-workspace.tsx");
    assert.match(mgmtSrc, /pool_bucket/);
    assert.match(mgmtSrc, /VENDOR_OFFBOARDING/);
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

  it("verifies agent-side Vendor pool UI paths on CrmTodayWorkspace, CrmLeadsWorkspace, and CrmLeadDrawer", () => {
    const todaySrc = readRel("src/components/crm/crm-today-workspace.tsx");
    assert.match(todaySrc, /data-testid="crm-today-vendor-pool-card"/);
    assert.match(todaySrc, /today\.counts\.vendor_queued_available/);
    assert.match(todaySrc, /\/crm\/leads\?queue_state=QUEUED&pool_bucket=VENDOR_OFFBOARDING/);

    const leadsSrc = readRel("src/components/crm/crm-leads-workspace.tsx");
    assert.match(leadsSrc, /data-testid="crm-chip-vendor-pool"/);
    assert.match(leadsSrc, /VENDOR_OFFBOARDING/);

    const drawerSrc = readRel("src/components/crm/crm-lead-drawer.tsx");
    assert.match(
      drawerSrc,
      /detail\.cycle\.offboarding_origin_kind === "VENDOR"\s*\?\s*"VENDOR_OFFBOARDING"\s*:\s*"GENERAL"/,
    );

    const vendorDrawerHtml = renderWithNotify(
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
            queue_state: "QUEUED",
            stage: "NEW",
            phone_masked: true,
            tags: [],
            assigned_app_user_id: null,
            assigned_display_name: null,
            assigned_person_id: null,
            assigned_at: null,
            assignment_origin: null,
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
            offboarding_origin_kind: "VENDOR",
            offboarding_partner_name: "Vendor An Phát",
            has_new_inbound_touch: false,
            reapplied_after_dnc: false,
            close_reason_code: null,
            close_note: null,
            closed_at: null,
            version: 1,
            created_at: "2026-12-10T00:00:00.000Z",
            updated_at: "2026-12-10T00:00:00.000Z",
          },
          protection_expires_at: null,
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
              phone_normalized: "09****33",
              is_primary: true,
              is_shared_phone: false,
              active: true,
            },
          ],
          lead_sources: [],
          attempts: [],
          appointments: [],
          conversions: [],
        },
        onClose() {},
        onMutated() {},
      }),
    );
    assert.match(vendorDrawerHtml, /Nguồn Vendor/);
    assert.match(vendorDrawerHtml, /Vendor An Phát/);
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
