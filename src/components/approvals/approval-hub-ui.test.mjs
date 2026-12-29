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
export function usePathname() { return "/approvals"; }
export function useSearchParams() { return new URLSearchParams(); }`,
        shortCircuit: true,
      };
    }
    if (url === "mock:lucide-react") {
      return {
        format: "module",
        source: `import { createElement } from "react";
const makeIcon = (name) => function Icon(props) { return createElement("svg", { "data-icon": name, ...props }); };
export const AlertCircle = makeIcon("AlertCircle");
export const AlertTriangle = makeIcon("AlertTriangle");
export const ArrowDown = makeIcon("ArrowDown");
export const ArrowLeft = makeIcon("ArrowLeft");
export const ArrowLeftRight = makeIcon("ArrowLeftRight");
export const ArrowRight = makeIcon("ArrowRight");
export const ArrowUp = makeIcon("ArrowUp");
export const Ban = makeIcon("Ban");
export const Banknote = makeIcon("Banknote");
export const BarChart3 = makeIcon("BarChart3");
export const BellRing = makeIcon("BellRing");
export const Boxes = makeIcon("Boxes");
export const Briefcase = makeIcon("Briefcase");
export const Building2 = makeIcon("Building2");
export const Calendar = makeIcon("Calendar");
export const CalendarCheck = makeIcon("CalendarCheck");
export const CalendarClock = makeIcon("CalendarClock");
export const CalendarDays = makeIcon("CalendarDays");
export const Check = makeIcon("Check");
export const CheckCheck = makeIcon("CheckCheck");
export const CheckCircle2 = makeIcon("CheckCircle2");
export const ChevronDown = makeIcon("ChevronDown");
export const ChevronLeft = makeIcon("ChevronLeft");
export const ChevronRight = makeIcon("ChevronRight");
export const ChevronsUpDown = makeIcon("ChevronsUpDown");
export const ClipboardCheck = makeIcon("ClipboardCheck");
export const ClipboardList = makeIcon("ClipboardList");
export const Clock = makeIcon("Clock");
export const Copy = makeIcon("Copy");
export const Download = makeIcon("Download");
export const Edit3 = makeIcon("Edit3");
export const ExternalLink = makeIcon("ExternalLink");
export const Factory = makeIcon("Factory");
export const FileCheck2 = makeIcon("FileCheck2");
export const FileDiff = makeIcon("FileDiff");
export const FileSpreadsheet = makeIcon("FileSpreadsheet");
export const FileText = makeIcon("FileText");
export const FileWarning = makeIcon("FileWarning");
export const GitCompareArrows = makeIcon("GitCompareArrows");
export const GitMerge = makeIcon("GitMerge");
export const HeartHandshake = makeIcon("HeartHandshake");
export const History = makeIcon("History");
export const KeyRound = makeIcon("KeyRound");
export const Landmark = makeIcon("Landmark");
export const LayoutDashboard = makeIcon("LayoutDashboard");
export const LayoutGrid = makeIcon("LayoutGrid");
export const LayoutTemplate = makeIcon("LayoutTemplate");
export const ListChecks = makeIcon("ListChecks");
export const Lock = makeIcon("Lock");
export const LogIn = makeIcon("LogIn");
export const MapPin = makeIcon("MapPin");
export const MessageSquare = makeIcon("MessageSquare");
export const MessageSquarePlus = makeIcon("MessageSquarePlus");
export const MessageSquareWarning = makeIcon("MessageSquareWarning");
export const MessagesSquare = makeIcon("MessagesSquare");
export const Network = makeIcon("Network");
export const Newspaper = makeIcon("Newspaper");
export const NotebookPen = makeIcon("NotebookPen");
export const Palette = makeIcon("Palette");
export const Paperclip = makeIcon("Paperclip");
export const PenLine = makeIcon("PenLine");
export const Phone = makeIcon("Phone");
export const PhoneCall = makeIcon("PhoneCall");
export const Pin = makeIcon("Pin");
export const PinOff = makeIcon("PinOff");
export const Play = makeIcon("Play");
export const Plus = makeIcon("Plus");
export const Receipt = makeIcon("Receipt");
export const RefreshCw = makeIcon("RefreshCw");
export const Rocket = makeIcon("Rocket");
export const RotateCcw = makeIcon("RotateCcw");
export const Save = makeIcon("Save");
export const ScanSearch = makeIcon("ScanSearch");
export const Search = makeIcon("Search");
export const Send = makeIcon("Send");
export const Settings = makeIcon("Settings");
export const ShieldAlert = makeIcon("ShieldAlert");
export const ShieldCheck = makeIcon("ShieldCheck");
export const SlidersHorizontal = makeIcon("SlidersHorizontal");
export const Sparkles = makeIcon("Sparkles");
export const Store = makeIcon("Store");
export const Tag = makeIcon("Tag");
export const Trash2 = makeIcon("Trash2");
export const User = makeIcon("User");
export const UserCheck = makeIcon("UserCheck");
export const UserPlus = makeIcon("UserPlus");
export const Users = makeIcon("Users");
export const Wallet = makeIcon("Wallet");
export const X = makeIcon("X");
export const XCircle = makeIcon("XCircle");`,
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
};
export const Popover = {
  Root: ({ children }) => createElement(Fragment, null, children),
  Trigger: ({ children }) => children,
  Portal: ({ children }) => createElement(Fragment, null, children),
  Content: ({ children, ...props }) => createElement("div", props, children),
};
export const DropdownMenu = {
  Root: ({ children }) => createElement(Fragment, null, children),
  Trigger: ({ children }) => children,
  Portal: ({ children }) => createElement(Fragment, null, children),
  Content: ({ children, ...props }) => createElement("div", props, children),
  Item: ({ children }) => createElement(Fragment, null, children),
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
const { ApprovalHubWorkspace } = await import("@/components/approvals/approval-hub-workspace");
const { ApprovalCreateDialog } = await import("@/components/approvals/approval-create-dialog");
const { ApprovalDelegationsDialog } = await import("@/components/approvals/approval-delegations-dialog");
const { ApprovalDynamicDetailDrawer } = await import(
  "@/components/approvals/approval-dynamic-detail-drawer"
);
const { ApprovalWorkflowBuilder } = await import(
  "@/components/approvals/approval-workflow-builder"
);
const { ApprovalReconCreateDialog } = await import(
  "@/components/approvals/approval-recon-create-dialog"
);
const { WorkerDisputesPanel } = await import(
  "@/components/worker-portal/worker-disputes-panel"
);
const {
  APPROVAL_COST_CATEGORY_CODES,
  APPROVAL_COST_CATEGORY_LABELS,
  PROCUREMENT_ITEM_KIND_LABELS,
  PROCUREMENT_STANDARD_ITEM_PRESETS,
  buildApprovalHubPageHref,
  buildApprovalInboxApiUrl,
  buildPartnerMessageDraftFallback,
  buildQuickActionRequest,
  buildRunIfExpression,
  buildWorkdayReconBatchPayload,
  collectProjectFilterOptions,
  computeProcurementItemsTotal,
  computeSettlementDelta,
  createEmptyWorkflowNode,
  defaultItemKindForCostCategory,
  extractAiPrecheckCardData,
  extractDynamicBlueprintSteps,
  extractMetaDisplayRows,
  extractScenarioBadgesFromReconItem,
  formatApprovalAmountVnd,
  formatReconBatchStatusLabel,
  isDynamicEngineInboxItem,
  isWorkdayReconTemplate,
  matchesVietnameseSearch,
  parseApprovalHubTabParam,
  parseSimpleRunIfExpression,
  resolveProcurementScopeSummary,
  resolveApprovalSourceLabel,
  resolveApprovalStatusTone,
  resolveAvailableQuickActions,
  resolveReconItemBiSummary,
  resolveTemplateBranchScopeRule,
  summarizePartnerRowsForWorker,
  unwrapSavedWorkflowVersion,
  ASSET_DISPOSAL_KINDS,
  PROCUREMENT_ITEM_KINDS,
  UI_APPROVAL_ASSIGNEE_SOURCES,
  extractPendingAssetIntakeLines,
  normalizeApprovalBranchSpendContext,
} = await import("@/components/approvals/approval-hub-ui-model");
const { validateWorkflowNodes } = await import("@/lib/approvals/workflow-validator");
const { CURRENT_NAV_ENTRIES } = await import("@/lib/navigation/registry");
const { decideNavEntryVisibility } = await import("@/lib/navigation/registry-capability");
const { HomeWorkspace } = await import("@/components/home/home-workspace");

function makeSampleItem(overrides = {}) {
  return {
    item_uid: "LEAVE_REQUEST:11111111-1111-4111-8111-111111111111",
    source_kind: "LEAVE_REQUEST",
    source_id: "11111111-1111-4111-8111-111111111111",
    title: "Đơn nghỉ phép năm · Nguyễn Văn A",
    subtitle: "Nghỉ 1 ngày (20/12/2026)",
    requester_name: "Nguyễn Văn A",
    requester_code: "hrp-2026-000101",
    project_id: "PRJ_ALPHA",
    project_name: "Dự án Alpha",
    status_code: "PENDING",
    status_label: "Chờ duyệt",
    amount_vnd: null,
    action_required: true,
    deep_link_path: "/leave?tab=approvals",
    quick_actions: ["APPROVE", "REJECT"],
    version: 3,
    created_at: "2026-12-15T01:00:00.000Z",
    updated_at: "2026-12-15T02:30:00.000Z",
    meta: {
      leave_type: "ANNUAL",
      total_days: 1,
      reason: "Việc gia đình",
    },
    ...overrides,
  };
}

function makeSampleCounts(overrides = {}) {
  return {
    action_required_total: 4,
    my_submitted_open: 2,
    monitoring_total: 9,
    by_source: {
      SALARY_ADVANCE: 1,
      LEAVE_REQUEST: 1,
      ATTENDANCE_EXPLANATION: 1,
      CRM_DISPUTE: 0,
      CHANGE_REQUEST: 1,
      WORK_REPORT: 0,
    },
    ...overrides,
  };
}

describe("Approval Hub Phase 1 UI Model", () => {
  it("parses tab params, builds page & API URLs, formats VND, and extracts project options & meta", () => {
    assert.equal(parseApprovalHubTabParam(undefined), "ACTION_REQUIRED");
    assert.equal(parseApprovalHubTabParam("my_submitted"), "MY_SUBMITTED");
    assert.equal(parseApprovalHubTabParam(["MONITORING"]), "MONITORING");
    assert.equal(parseApprovalHubTabParam("unknown"), "ACTION_REQUIRED");

    assert.equal(
      buildApprovalHubPageHref({
        tab: "MY_SUBMITTED",
        source_kind: "SALARY_ADVANCE",
        project_id: "PRJ_1",
        search: "Minh",
      }),
      "/approvals?tab=MY_SUBMITTED&source_kind=SALARY_ADVANCE&project_id=PRJ_1&search=Minh",
    );

    assert.equal(
      buildApprovalInboxApiUrl({
        tab: "MONITORING",
        source_kind: "WORK_REPORT",
        project_id: "PRJ_2",
        search: "báo cáo",
        limit: 25,
        offset: 50,
      }),
      "/api/approvals/inbox?tab=MONITORING&source_kind=WORK_REPORT&project_id=PRJ_2&search=b%C3%A1o+c%C3%A1o&limit=25&offset=50",
    );

    assert.equal(formatApprovalAmountVnd("1500000"), "1.500.000\u00A0₫");
    assert.equal(formatApprovalAmountVnd(null), null);
    assert.equal(formatApprovalAmountVnd("not-a-number"), null);

    assert.equal(resolveApprovalStatusTone("APPROVED"), "success");
    assert.equal(resolveApprovalStatusTone("REJECTED"), "danger");
    assert.equal(resolveApprovalStatusTone("PENDING"), "warning");
    assert.equal(resolveApprovalStatusTone("IN_PROGRESS"), "info");

    const projects = collectProjectFilterOptions(
      [
        makeSampleItem({ project_id: "PRJ_B", project_name: "Beta" }),
        makeSampleItem({ project_id: "PRJ_A", project_name: "Alpha" }),
        makeSampleItem({ project_id: "PRJ_A", project_name: "Alpha" }),
      ],
      "PRJ_C",
    );
    assert.deepEqual(projects, [
      { project_id: "PRJ_A", project_name: "Alpha" },
      { project_id: "PRJ_B", project_name: "Beta" },
      { project_id: "PRJ_C", project_name: "PRJ_C" },
    ]);

    const metaRows = extractMetaDisplayRows({
      leave_type: "ANNUAL",
      total_days: 2,
      ignored_nested: { foo: 1 },
      empty: "",
    });
    assert.deepEqual(metaRows, [
      { key: "leave_type", label: "Loại nghỉ phép", value: "ANNUAL" },
      { key: "total_days", label: "Số ngày", value: "2" },
    ]);
  });

  it("builds valid quick-action payloads for all 6 legacy modules and enforces required reject notes", () => {
    // 1. LEAVE_REQUEST
    const leaveReq = buildQuickActionRequest(
      makeSampleItem(),
      "APPROVE",
      "Đồng ý",
      "idem-1",
    );
    assert.equal(leaveReq.ok, true);
    if (leaveReq.ok) {
      assert.equal(leaveReq.endpoint, "/api/leave/approvals/11111111-1111-4111-8111-111111111111/decision");
      assert.deepEqual(leaveReq.body, {
        decision: "APPROVE",
        expected_row_version: 3,
        reason: "Đồng ý",
        idempotency_key: "idem-1",
      });
    }

    // 2. ATTENDANCE_EXPLANATION
    const expReq = buildQuickActionRequest(
      makeSampleItem({
        source_kind: "ATTENDANCE_EXPLANATION",
        source_id: "22222222-2222-4222-8222-222222222222",
        version: 2,
      }),
      "REJECT",
      "Thiếu ảnh",
      "idem-2",
    );
    assert.equal(expReq.ok, true);
    if (expReq.ok) {
      assert.equal(
        expReq.endpoint,
        "/api/attendance/explanations/approvals/22222222-2222-4222-8222-222222222222/decision",
      );
      assert.deepEqual(expReq.body, {
        decision: "REJECT",
        expected_row_version: 2,
        decision_note: "Thiếu ảnh",
        idempotency_key: "idem-2",
      });
    }

    // 3. SALARY_ADVANCE (reject note is optional; empty quick_actions blocks inline action)
    const salItem = makeSampleItem({
      source_kind: "SALARY_ADVANCE",
      source_id: "33333333-3333-4333-8333-333333333333",
      version: 5,
      amount_vnd: "2000000",
    });
    const salRejectBlank = buildQuickActionRequest(salItem, "REJECT", "   ", "idem-3");
    assert.equal(salRejectBlank.ok, true);
    if (salRejectBlank.ok) {
      assert.deepEqual(salRejectBlank.body, {
        action: "REJECT",
        expected_version: 5,
        message_text: null,
        idempotency_key: "idem-3",
      });
    }
    const salApprove = buildQuickActionRequest(salItem, "APPROVE", "", "idem-3");
    assert.equal(salApprove.ok, true);
    if (salApprove.ok) {
      assert.equal(
        salApprove.endpoint,
        "/api/salary-advance/requests/33333333-3333-4333-8333-333333333333/actions",
      );
      assert.deepEqual(salApprove.body, {
        action: "APPROVE",
        expected_version: 5,
        message_text: null,
        idempotency_key: "idem-3",
      });
    }
    const salEvidenceOnly = resolveAvailableQuickActions(
      makeSampleItem({ source_kind: "SALARY_ADVANCE", quick_actions: [] }),
    );
    assert.equal(salEvidenceOnly.canApprove, false);
    assert.equal(salEvidenceOnly.canReject, false);

    // 4. WORK_REPORT (reject requires reason)
    const wrItem = makeSampleItem({
      source_kind: "WORK_REPORT",
      source_id: "44444444-4444-4444-8444-444444444444",
      version: 1,
    });
    assert.equal(buildQuickActionRequest(wrItem, "REJECT", "", "idem-4").ok, false);
    const wrReject = buildQuickActionRequest(wrItem, "REJECT", "Bổ sung số liệu", "idem-4");
    assert.equal(wrReject.ok, true);
    if (wrReject.ok) {
      assert.equal(
        wrReject.endpoint,
        "/api/work-reports/reviews/44444444-4444-4444-8444-444444444444/decision",
      );
      assert.deepEqual(wrReject.body, {
        decision: "REJECT",
        expected_version: 1,
        reason: "Bổ sung số liệu",
        idempotency_key: "idem-4",
      });
    }

    // 5. CHANGE_REQUEST (uses lowercase approve/reject)
    const crReq = buildQuickActionRequest(
      makeSampleItem({
        source_kind: "CHANGE_REQUEST",
        source_id: "55555555-5555-4555-8555-555555555555",
        version: 4,
      }),
      "APPROVE",
      "OK",
      "idem-5",
    );
    assert.equal(crReq.ok, true);
    if (crReq.ok) {
      assert.equal(
        crReq.endpoint,
        "/api/direct-entry/change-requests/55555555-5555-4555-8555-555555555555/decision",
      );
      assert.deepEqual(crReq.body, {
        decision: "approve",
        expected_version: 4,
        reason: "OK",
        idempotency_key: "idem-5",
      });
    }

    // 6. CRM_DISPUTE (HANDLED / DECLINED; DECLINED requires >= 3 chars)
    const crmItem = makeSampleItem({
      source_kind: "CRM_DISPUTE",
      source_id: "66666666-6666-4666-8666-666666666666",
      quick_actions: ["HANDLED", "DECLINED"],
      version: null,
    });
    assert.equal(buildQuickActionRequest(crmItem, "REJECT", "ab", "idem-6").ok, false);
    const crmDecline = buildQuickActionRequest(crmItem, "REJECT", "NLĐ tự đến", "idem-6");
    assert.equal(crmDecline.ok, true);
    if (crmDecline.ok) {
      assert.equal(
        crmDecline.endpoint,
        "/api/crm/disputes/66666666-6666-4666-8666-666666666666/qlda-respond",
      );
      assert.deepEqual(crmDecline.body, {
        decision: "DECLINED",
        note: "NLĐ tự đến",
        idempotency_key: "idem-6",
      });
    }
  });
});

describe("Approval Hub Phase 1 SSR & Home Integration", () => {
  it("renders SSR HTML across ACTION_REQUIRED, MY_SUBMITTED, and MONITORING tabs", () => {
    const counts = makeSampleCounts();
    const inbox = {
      total_count: 1,
      limit: 50,
      offset: 0,
      has_more: false,
      items: [
        makeSampleItem({
          source_kind: "SALARY_ADVANCE",
          amount_vnd: "1500000",
          title: "Ứng lương · Trần Văn B",
        }),
      ],
    };

    for (const tab of ["ACTION_REQUIRED", "MY_SUBMITTED", "MONITORING"]) {
      const html = renderToStaticMarkup(
        React.createElement(ApprovalHubWorkspace, {
          initialTab: tab,
          initialInbox: tab === "MONITORING" ? { ...inbox, total_count: 0, items: [] } : inbox,
          initialCounts: counts,
        }),
      );
      assert.ok(html.includes('data-testid="approval-hub-workspace"'));
      assert.ok(html.includes("Cần tôi duyệt"));
      assert.ok(html.includes("Phiếu tôi gửi"));
      assert.ok(html.includes("Theo dõi"));
      assert.ok(html.includes(`data-testid="approval-hub-tab-${tab}"`));
      assert.ok(html.includes("Tất cả loại phiếu"));
      assert.ok(html.includes("Tất cả dự án"));
      if (tab !== "MONITORING") {
        assert.ok(html.includes("Ứng lương · Trần Văn B"));
        assert.ok(html.includes("1.500.000\u00A0₫"));
      } else {
        assert.ok(html.includes('data-testid="approval-hub-empty"'));
      }
    }
  });

  it("renders fail-open approval_counts CTA on HomeWorkspace when present and stays silent when null", () => {
    const baseSummary = {
      generated_at: "2026-12-15T05:00:00.000Z",
      today_vn: "2026-12-15",
      actor: {
        app_user_id: "22222222-2222-4222-8222-222222222222",
        display_name: "Staff User",
        person_id: "33333333-3333-4333-8333-333333333333",
        recruiter_id: null,
        employee_code: "hrp-2026-000001",
      },
      capabilities: {
        has_recruitment_reporting_scope: false,
        recruitment_reporting_audience: null,
        is_full_admin: false,
        is_bod: false,
        can_operate_crm: false,
        can_manage_crm: false,
        can_admin_crm: false,
        can_view_crm_bod_analytics: false,
        can_direct_entry: false,
        is_project_manager: false,
        is_project_accountant: false,
        can_approve_leave_and_explanations: false,
        can_review_work_reports: false,
        can_view_attendance_report: false,
        can_view_leave_admin: false,
        can_view_vendor_finance: false,
        can_view_vendor_finance_all: false,
        can_record_vendor_finance: false,
        can_reconcile_vendor_finance: false,
        can_view_bod_0pii: false,
        can_view_admin: false,
        has_work_report_obligations: false,
        can_access_leave: true,
        allowed_worker_tabs: [],
      },
      cards_status: {
        profile_banner: "ok",
        card_crm_operate: "disabled",
        card_crm_manage: "disabled",
        card_recruit_ops: "disabled",
        card_manager_people: "disabled",
        card_attendance_self: "disabled",
        card_partner_finance: "disabled",
        card_admin: "disabled",
        card_bod_0pii: "disabled",
      },
      profile_banner: null,
      card_crm_operate: null,
      card_crm_manage: null,
      card_recruit_ops: null,
      card_manager_people: null,
      card_attendance_self: null,
      card_partner_finance: null,
      card_admin: null,
      card_bod_0pii: null,
    };

    const withCountsHtml = renderToStaticMarkup(
      React.createElement(HomeWorkspace, {
        initialSummary: {
          ...baseSummary,
          approval_counts: {
            action_required_total: 5,
            my_submitted_open: 2,
            monitoring_total: 8,
          },
        },
      }),
    );
    assert.ok(withCountsHtml.includes('data-testid="home-approval-counts-banner"'));
    assert.ok(withCountsHtml.includes("5 cần tôi duyệt"));
    assert.ok(withCountsHtml.includes("2 phiếu đã gửi"));
    assert.ok(withCountsHtml.includes('href="/approvals"'));

    const failOpenHtml = renderToStaticMarkup(
      React.createElement(HomeWorkspace, {
        initialSummary: { ...baseSummary, approval_counts: null },
      }),
    );
    assert.equal(failOpenHtml.includes('data-testid="home-approval-counts-banner"'), false);
  });

  it("enforces navigation visibility, AppShell server gate, and UI/CSS hygiene", () => {
    const navEntry = CURRENT_NAV_ENTRIES.find((item) => item.id === "approvals");
    assert.ok(navEntry);
    assert.equal(navEntry.label, "Đề xuất & Phê duyệt");
    assert.equal(navEntry.path, "/approvals");
    assert.equal(navEntry.group, "work");

    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: navEntry.capability,
        actor: { capabilities: [], scopes: [] },
        viewport: "desktop",
        entryVisibleInViewport: true,
      }),
      true,
    );
    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: navEntry.capability,
        actor: {
          capabilities: [],
          scopes: [],
          partner_account: { partner_kind: "VENDOR", must_change_password: false },
        },
        viewport: "desktop",
        entryVisibleInViewport: true,
      }),
      false,
    );
    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: navEntry.capability,
        actor: {
          capabilities: [],
          scopes: [],
          worker_account: { account_state: "ACTIVE", must_change_password: false },
        },
        viewport: "mobile",
        entryVisibleInViewport: true,
      }),
      false,
    );

    const pageSource = readFileSync(
      new URL("../../app/approvals/page.tsx", import.meta.url),
      "utf8",
    );
    const workspaceSource = readFileSync(
      new URL("./approval-hub-workspace.tsx", import.meta.url),
      "utf8",
    );
    const cssSource = readFileSync(
      new URL("./approval-hub.module.css", import.meta.url),
      "utf8",
    );

    assert.ok(pageSource.includes("AppShell"));
    assert.ok(pageSource.includes("resolveActorForRequest"));
    assert.ok(pageSource.includes("resolveInternalBiPartnerBlock"));
    assert.ok(pageSource.includes("/login?next="));

    for (const required of [
      "PageShell",
      "PageHeader",
      "FilterToolbar",
      "DataTableContainer",
      "FormDialog",
      "StatusBadge",
      "StatusBanner",
      "useNotify",
    ]) {
      assert.ok(workspaceSource.includes(required), `Missing ${required}`);
    }

    for (const forbidden of [
      "localStorage",
      "sessionStorage",
      "window.confirm",
      "transition-all",
      "animate-spin",
      "animate-bounce",
      "animate-ping",
    ]) {
      assert.equal(workspaceSource.includes(forbidden), false, `Forbidden ${forbidden}`);
    }

    assert.equal(cssSource.includes("transition-all"), false);
    assert.ok(cssSource.includes("var(--surface)"));
    assert.ok(cssSource.includes("var(--navy)"));
    assert.ok(cssSource.includes("var(--primary)"));
  });
});

describe("Approval Hub Phase 2 Dynamic Engine, Builder & Admin Nav", () => {
  it("computes procurement totals, settlement deltas, dynamic stepper steps, and run_if expressions", () => {
    assert.equal(
      computeProcurementItemsTotal([
        { title: "Laptop", qty: 2, unit_price_vnd: 15000000 },
        { title: "Màn hình", qty: 1, unit_price_vnd: 4500000 },
      ]),
      34500000,
    );

    assert.deepEqual(computeSettlementDelta(5000000, 6200000), {
      deltaVnd: 1200000,
      kind: "SUPPLEMENT",
    });
    assert.deepEqual(computeSettlementDelta(5000000, 4200000), {
      deltaVnd: -800000,
      kind: "REFUND",
    });
    assert.deepEqual(computeSettlementDelta(5000000, 5000000), {
      deltaVnd: 0,
      kind: "BALANCED",
    });

    const expr = buildRunIfExpression("amount_vnd", ">", "5000000");
    assert.deepEqual(expr, { ">": [{ var: "amount_vnd" }, 5000000] });
    assert.deepEqual(parseSimpleRunIfExpression(expr), {
      field: "amount_vnd",
      op: ">",
      value: "5000000",
    });
    assert.equal(parseSimpleRunIfExpression(null), null);

    assert.equal(
      isDynamicEngineInboxItem(makeSampleItem({ source_kind: "PROCUREMENT_EXPENSE" })),
      true,
    );
    assert.equal(
      isDynamicEngineInboxItem(makeSampleItem({ source_kind: "STAFF_SALARY_ADVANCE" })),
      true,
    );
    assert.equal(
      isDynamicEngineInboxItem(makeSampleItem({ source_kind: "LEAVE_REQUEST" })),
      false,
    );
    assert.equal(resolveApprovalSourceLabel("PROCUREMENT_EXPENSE"), "Mua sắm & Chi tiêu");

    const steps = extractDynamicBlueprintSteps(
      {
        request_id: "88888888-8888-4888-8888-888888888888",
        request_code: "REQ-2026-009",
        template_id: "11111111-1111-4111-8111-111111111111",
        template_code: "PROCUREMENT_EXPENSE",
        template_name: "Mua sắm & Chi tiêu",
        workflow_version_id: "22222222-2222-4222-8222-222222222222",
        title: "Mua sắm",
        description: null,
        project_id: "PRJ_ALPHA",
        project_name: "Dự án Alpha",
        requester_app_user_id: "44444444-4444-4444-8444-444444444444",
        requester_name: "Nguyễn Văn A",
        requester_employee_code: "HRP-001",
        amount_vnd: "18000000",
        disbursed_amount_vnd: null,
        settled_amount_vnd: null,
        settlement_delta_vnd: null,
        settlement_mode: "RECEIPT_SETTLEMENT",
        compensation_amount_vnd: null,
        early_close_on_disburse: false,
        parent_request_id: null,
        status: "IN_PROGRESS",
        current_iteration: 1,
        current_node_key: "node_2",
        version: 2,
        payload_json: {},
        blueprint_snapshot: [
          {
            node_key: "node_1",
            node_position: 1,
            title: "Trưởng bộ phận",
            node_type: "APPROVAL",
            requires_bod_role: false,
            consensus_mode: "PARALLEL_ANY",
          },
          {
            node_key: "node_2",
            node_position: 2,
            title: "Giám đốc duyệt chi",
            node_type: "APPROVAL",
            requires_bod_role: true,
            consensus_mode: "PARALLEL_ANY",
          },
          {
            node_key: "node_3",
            node_position: 3,
            title: "Kế toán giải ngân",
            node_type: "ACTION_DISBURSE",
            requires_bod_role: false,
            consensus_mode: "PARALLEL_ANY",
          },
        ],
        submitted_at: "2026-12-15T01:00:00.000Z",
        disbursed_at: null,
        closed_at: null,
        created_at: "2026-12-15T01:00:00.000Z",
        updated_at: "2026-12-15T03:00:00.000Z",
      },
      [
        {
          task_id: "77777777-7777-4777-8777-777777777777",
          request_id: "88888888-8888-4888-8888-888888888888",
          iteration_no: 1,
          node_key: "node_1",
          node_position: 1,
          node_title: "Trưởng bộ phận",
          node_type: "APPROVAL",
          consensus_mode: "PARALLEL_ANY",
          assignee_app_user_id: "99999999-9999-4999-8999-999999999999",
          assignee_name: "Nguyễn Quản Lý",
          delegated_from_app_user_id: null,
          delegated_from_name: null,
          status: "APPROVED",
          decision_note: "Đồng ý",
          decided_at: "2026-12-15T03:00:00.000Z",
          can_act: false,
          allowed_actions: [],
        },
        {
          task_id: "77777777-7777-4777-8777-777777777778",
          request_id: "88888888-8888-4888-8888-888888888888",
          iteration_no: 1,
          node_key: "node_2",
          node_position: 2,
          node_title: "Giám đốc duyệt chi",
          node_type: "APPROVAL",
          consensus_mode: "PARALLEL_ANY",
          assignee_app_user_id: "99999999-9999-4999-8999-999999999998",
          assignee_name: "Giám đốc A",
          delegated_from_app_user_id: null,
          delegated_from_name: null,
          status: "PENDING",
          decision_note: null,
          decided_at: null,
          can_act: true,
          allowed_actions: ["APPROVE", "RETURN", "REJECT"],
        },
      ],
    );

    assert.equal(steps.length, 3);
    assert.equal(steps[0].isCurrent, false);
    assert.equal(steps[0].tasks.length, 1);
    assert.equal(steps[1].isCurrent, true);
    assert.equal(steps[1].requires_bod_role, true);
    assert.equal(steps[2].isCurrent, false);
  });

  it("validates BoD spending guardrail in workflow-validator before builder publish", () => {
    const nodeWithoutBod = createEmptyWorkflowNode(1);
    nodeWithoutBod.title = "Kế toán trưởng";
    nodeWithoutBod.requires_bod_role = false;

    const bad = validateWorkflowNodes([nodeWithoutBod], { isSpendingFlow: true });
    assert.equal(bad.ok, false);
    if (!bad.ok) {
      assert.equal(bad.code, "APPROVAL_SPENDING_REQUIRES_BOD");
    }

    const bodNode = createEmptyWorkflowNode(2);
    bodNode.title = "Ban Giám đốc duyệt";
    bodNode.requires_bod_role = true;
    const good = validateWorkflowNodes([nodeWithoutBod, bodNode], {
      isSpendingFlow: true,
    });
    assert.equal(good.ok, true);
  });

  it("renders SSR Create dialog, Dynamic Detail Drawer (disburse + settlement + parent link), Delegations, and Workflow Builder with Dry-run", () => {
    const sampleTemplates = [
      {
        template_id: "11111111-1111-4111-8111-111111111111",
        template_code: "PROCUREMENT_EXPENSE",
        name: "Đề xuất mua sắm / chi phí",
        description: "Mua sắm tài sản và chi phí vận hành",
        is_spending_flow: true,
        supports_settlement: true,
        supports_disbursement: true,
        is_system_legacy: false,
        is_active: true,
        active_version_id: "22222222-2222-4222-8222-222222222222",
      },
    ];

    const workspaceHtml = renderToStaticMarkup(
      React.createElement(ApprovalHubWorkspace, {
        initialTab: "ACTION_REQUIRED",
        initialInbox: {
          total_count: 1,
          limit: 50,
          offset: 0,
          has_more: false,
          items: [
            makeSampleItem({
              source_kind: "PROCUREMENT_EXPENSE",
              source_id: "33333333-3333-4333-8333-333333333333",
              title: "Mua sắm laptop · REQ-001",
              amount_vnd: "18000000",
            }),
          ],
        },
        initialCounts: makeSampleCounts(),
        initialTemplates: sampleTemplates,
      }),
    );
    assert.ok(workspaceHtml.includes("Tạo đề xuất mới"));
    assert.ok(workspaceHtml.includes("Ủy quyền duyệt"));
    assert.ok(workspaceHtml.includes("Mua sắm laptop"));
    assert.ok(workspaceHtml.includes("Mua sắm &amp; Chi tiêu"));

    const createHtml = renderToStaticMarkup(
      React.createElement(ApprovalCreateDialog, {
        open: true,
        onOpenChange: () => {},
        templates: sampleTemplates,
        onCompleted: () => {},
      }),
    );
    assert.ok(createHtml.includes("Tạo đề xuất phê duyệt mới"));
    assert.ok(createHtml.includes("Bảng hạng mục mua sắm / chi tiêu"));
    assert.ok(createHtml.includes("Gửi phê duyệt"));

    const detailHtml = renderToStaticMarkup(
      React.createElement(ApprovalDynamicDetailDrawer, {
        requestId: "33333333-3333-4333-8333-333333333333",
        open: true,
        onOpenChange: () => {},
        onMutated: () => {},
        onOpenRelatedRequest: () => {},
        initialDetail: {
          request: {
            request_id: "33333333-3333-4333-8333-333333333333",
            request_code: "REQ-2026-009",
            template_id: "11111111-1111-4111-8111-111111111111",
            template_code: "PROCUREMENT_EXPENSE",
            template_name: "Đề xuất mua sắm / chi phí",
            workflow_version_id: "22222222-2222-4222-8222-222222222222",
            title: "Mua sắm thiết bị văn phòng",
            description: "Mua màn hình cho team",
            project_id: "PRJ_ALPHA",
            project_name: "Dự án Alpha",
            requester_app_user_id: "44444444-4444-4444-8444-444444444444",
            requester_name: "Nguyễn Văn A",
            requester_employee_code: "HRP-001",
            amount_vnd: "5000000",
            disbursed_amount_vnd: "5000000",
            settled_amount_vnd: "6200000",
            settlement_delta_vnd: "1200000",
            settlement_mode: "RECEIPT_SETTLEMENT",
            compensation_amount_vnd: null,
            early_close_on_disburse: false,
            parent_request_id: "33333333-3333-4333-8333-333333333330",
            status: "IN_PROGRESS",
            current_iteration: 1,
            current_node_key: "n2",
            version: 4,
            payload_json: {},
            form_data: {
              items: [
                {
                  title: "Màn hình 27 inch",
                  qty: 1,
                  unit_price_vnd: 5000000,
                },
              ],
            },
            blueprint_snapshot: [
              {
                node_key: "n1",
                node_position: 1,
                title: "BoD duyệt chi",
                node_type: "APPROVAL",
                requires_bod_role: true,
                consensus_mode: "PARALLEL_ANY",
                run_if: null,
              },
              {
                node_key: "n2",
                node_position: 2,
                title: "Nộp chứng từ quyết toán",
                node_type: "ACTION_SUBMIT_EVIDENCE",
                requires_bod_role: false,
                consensus_mode: "PARALLEL_ANY",
                run_if: null,
              },
            ],
            submitted_at: "2026-12-15T01:00:00.000Z",
            disbursed_at: "2026-12-15T05:00:00.000Z",
            closed_at: null,
            created_at: "2026-12-15T01:00:00.000Z",
            updated_at: "2026-12-15T05:00:00.000Z",
          },
          iterations: [
            {
              iteration_id: "12121212-1212-4121-8121-121212121212",
              iteration_no: 1,
              status: "IN_PROGRESS",
              submitted_at: "2026-12-15T01:00:00.000Z",
              completed_at: null,
              summary: null,
            },
          ],
          tasks: [
            {
              task_id: "55555555-5555-4555-8555-555555555551",
              request_id: "33333333-3333-4333-8333-333333333333",
              iteration_no: 1,
              node_key: "n2",
              node_position: 2,
              node_title: "Nộp chứng từ quyết toán",
              node_type: "ACTION_SUBMIT_EVIDENCE",
              consensus_mode: "PARALLEL_ANY",
              assignee_app_user_id: "44444444-4444-4444-8444-444444444444",
              assignee_name: "Nguyễn Văn A",
              assignee_code: "HRP-001",
              delegated_from_app_user_id: null,
              resolved_source_kind: "REQUESTER",
              status: "PENDING",
              skip_reason: null,
              due_at: null,
              decision_note: null,
              decided_at: null,
              ai_verdict: null,
              ai_review_summary: null,
            },
          ],
          events: [
            {
              event_id: "66666666-6666-4666-8666-666666666661",
              event_type: "COMMENT",
              actor_kind: "USER",
              actor_app_user_id: "44444444-4444-4444-8444-444444444444",
              actor_name: "Nguyễn Văn A",
              node_key: "n2",
              note: "Đã mua xong, chuẩn bị nộp hóa đơn",
              payload: {},
              created_at: "2026-12-15T06:00:00.000Z",
            },
          ],
          attachments: [
            {
              attachment_id: "77777777-7777-4777-8777-777777777771",
              request_id: "33333333-3333-4333-8333-333333333333",
              task_id: null,
              attachment_kind: "INVOICE_RECEIPT",
              file_name: "hoa-don-vat.pdf",
              mime_type: "application/pdf",
              byte_size: 20480,
              sha256: "abc",
              uploaded_by_app_user_id: "44444444-4444-4444-8444-444444444444",
              uploaded_by_name: "Nguyễn Văn A",
              created_at: "2026-12-15T06:05:00.000Z",
            },
          ],
          child_requests: [
            {
              request_id: "33333333-3333-4333-8333-333333333339",
              request_code: "REQ-2026-010",
              template_code: "PROCUREMENT_EXPENSE",
              title: "Đề xuất chi bổ sung chênh lệch",
              status: "IN_PROGRESS",
              amount_vnd: "1200000",
              created_at: "2026-12-15T07:00:00.000Z",
            },
          ],
          my_pending_task: {
            task_id: "55555555-5555-4555-8555-555555555551",
            request_id: "33333333-3333-4333-8333-333333333333",
            iteration_no: 1,
            node_key: "n2",
            node_position: 2,
            node_title: "Nộp chứng từ quyết toán",
            node_type: "ACTION_SUBMIT_EVIDENCE",
            consensus_mode: "PARALLEL_ANY",
            assignee_app_user_id: "44444444-4444-4444-8444-444444444444",
            assignee_name: "Nguyễn Văn A",
            assignee_code: "HRP-001",
            delegated_from_app_user_id: null,
            resolved_source_kind: "REQUESTER",
            status: "PENDING",
            skip_reason: null,
            due_at: null,
            decision_note: null,
            decided_at: null,
            ai_verdict: null,
            ai_review_summary: null,
          },
          allowed_actions: ["COMMENT", "UPLOAD_ATTACHMENT", "SUBMIT_EVIDENCE"],
        },
      }),
    );
    assert.ok(detailHtml.includes("REQ-2026-009"));
    assert.ok(detailHtml.includes("Xem phiếu gốc"));
    assert.ok(detailHtml.includes("REQ-2026-010"));
    assert.ok(detailHtml.includes("hoa-don-vat.pdf"));
    assert.ok(detailHtml.includes("Nộp chứng từ quyết toán"));
    assert.ok(detailHtml.includes("Quyết toán chứng từ"));

    const delegationsHtml = renderToStaticMarkup(
      React.createElement(ApprovalDelegationsDialog, {
        open: true,
        onOpenChange: () => {},
        templates: sampleTemplates,
      }),
    );
    assert.ok(delegationsHtml.includes("Ủy quyền phê duyệt"));

    const invalidNode = createEmptyWorkflowNode(1);
    invalidNode.requires_bod_role = false;
    const builderHtml = renderToStaticMarkup(
      React.createElement(ApprovalWorkflowBuilder, {
        initialTemplates: sampleTemplates,
        initialDirectory: {
          users: [
            {
              app_user_id: "44444444-4444-4444-8444-444444444444",
              display_name: "Giám đốc Nguyễn",
              employee_code: "HRP-001",
              department_name: "Ban Giám đốc",
            },
          ],
          groups: [{ group_id: "1", code: "BOD", name: "Ban Giám đốc" }],
          module_roles: [{ module_code: "approvals", role_code: "BOD", label: "Ban Giám đốc" }],
        },
        initialVersions: [
          {
            version_id: "22222222-2222-4222-8222-222222222222",
            template_id: "11111111-1111-4111-8111-111111111111",
            version_no: 1,
            title: "Bản nháp thiếu BoD",
            status: "DRAFT",
            nodes_json: [invalidNode],
            published_at: null,
            created_at: "2026-12-15T01:00:00.000Z",
            updated_at: "2026-12-15T01:00:00.000Z",
          },
        ],
        initialDryRun: {
          version_id: "22222222-2222-4222-8222-222222222222",
          template_code: "PROCUREMENT_EXPENSE",
          steps: [
            {
              node_key: "node_1",
              node_position: 1,
              title: "Bước 1",
              node_type: "APPROVE",
              requires_bod_role: true,
              consensus_mode: "ANY_ONE",
              will_run: true,
              skip_reason: null,
              assignees: [
                {
                  app_user_id: "44444444-4444-4444-8444-444444444444",
                  display_name: "Giám đốc Nguyễn",
                  employee_code: "HRP-001",
                  delegated_from_app_user_id: null,
                  resolved_source_kind: "SPECIFIC_USERS",
                },
              ],
            },
          ],
        },
      }),
    );
    assert.ok(builderHtml.includes("Cấu hình phê duyệt động"));
    assert.ok(builderHtml.includes("Rào chắn quy trình"));
    assert.ok(builderHtml.includes("Giám đốc Nguyễn"));

    // Verify DEPARTMENT_HEAD specific department picker, active-only default filter, and toast-standardized error handling
    const opsNode = createEmptyWorkflowNode(1);
    opsNode.node_key = "ops_department_review";
    opsNode.title = "Phòng Vận hành xác nhận";
    opsNode.requires_bod_role = true;
    opsNode.assignee_policy = { source: "DEPARTMENT_HEAD", department_code: "IT" };
    const builderOpsHtml = renderToStaticMarkup(
      React.createElement(ApprovalWorkflowBuilder, {
        initialTemplates: [
          ...sampleTemplates,
          {
            ...sampleTemplates[0],
            template_id: "99999999-9999-4999-8999-999999999999",
            template_code: "BUSINESS_TRIP_REQUEST",
            name: "Đề xuất công tác (đã ẩn)",
            is_active: false,
          },
        ],
        initialDirectory: {
          users: [],
          groups: [],
          module_roles: [],
          departments: [
            {
              department_id: "dac8601b-45f0-4f85-8a63-b7d45c52e66f",
              code: "IT",
              name: "Vận hành và Truyền thông",
            },
          ],
        },
        initialVersions: [
          {
            version_id: "22222222-2222-4222-8222-222222222223",
            template_id: "11111111-1111-4111-8111-111111111111",
            version_no: 3,
            title: "Quy trình mua sắm v3",
            status: "PUBLISHED",
            nodes_json: [opsNode],
            published_at: "2026-12-22T13:00:00.000Z",
            created_at: "2026-12-22T13:00:00.000Z",
            updated_at: "2026-12-22T13:00:00.000Z",
          },
        ],
      }),
    );
    assert.ok(builderOpsHtml.includes("Vận hành và Truyền thông"));
    assert.ok(builderOpsHtml.includes("Hiện mẫu đã ẩn (1)"));
    assert.equal(builderOpsHtml.includes("Đề xuất công tác (đã ẩn)"), false);
    assert.ok(builderOpsHtml.includes('data-testid="builder-advanced-options"'));
    assert.ok(builderOpsHtml.includes("Áp dụng quy trình"));
    assert.ok(builderOpsHtml.includes("Kiểm tra thử luồng duyệt"));
    // PROCUREMENT_EXPENSE without project/branch nodes hides Dry-run Project & Compensation inputs
    assert.equal(builderOpsHtml.includes('data-testid="dryrun-project-select"'), false);
    assert.equal(builderOpsHtml.includes('data-testid="dryrun-comp-input"'), false);

    // Dry-run fallback warning badge renders in plain Vietnamese when resolved via FALLBACK_ADMIN
    const fallbackDryRunHtml = renderToStaticMarkup(
      React.createElement(ApprovalWorkflowBuilder, {
        initialTemplates: sampleTemplates,
        initialDirectory: { users: [], groups: [], module_roles: [], departments: [] },
        initialVersions: [
          {
            version_id: "22222222-2222-4222-8222-222222222225",
            template_id: "11111111-1111-4111-8111-111111111111",
            version_no: 3,
            title: "v3",
            status: "PUBLISHED",
            nodes_json: [opsNode],
            published_at: "2026-12-22T13:00:00.000Z",
            created_at: "2026-12-22T13:00:00.000Z",
            updated_at: "2026-12-22T13:00:00.000Z",
          },
        ],
        initialDryRun: {
          version_id: "22222222-2222-4222-8222-222222222225",
          template_code: "PROCUREMENT_EXPENSE",
          steps: [
            {
              node_key: "ops_department_review",
              node_position: 2,
              title: "Phòng Vận hành xác nhận",
              node_type: "APPROVAL",
              requires_bod_role: false,
              consensus_mode: "PARALLEL_ANY",
              will_run: true,
              skip_reason: null,
              assignees: [
                {
                  app_user_id: "44444444-4444-4444-8444-444444444444",
                  display_name: "Admin",
                  employee_code: null,
                  delegated_from_app_user_id: null,
                  resolved_source_kind: "FALLBACK_ADMIN",
                },
              ],
            },
          ],
        },
      }),
    );
    assert.ok(fallbackDryRunHtml.includes("Đang dùng Admin dự phòng"));
    // Published version hides delete button; non-system active template shows toggle button
    assert.ok(fallbackDryRunHtml.includes('data-testid="builder-toggle-template-active-btn"'));
    assert.ok(fallbackDryRunHtml.includes("Ẩn mẫu này"));
    assert.equal(fallbackDryRunHtml.includes('data-testid="builder-delete-version-btn"'), false);

    // Draft + Archived versions: Archived hidden by default with toggle checkbox, Draft shows delete button
    const draftAndArchivedHtml = renderToStaticMarkup(
      React.createElement(ApprovalWorkflowBuilder, {
        initialTemplates: sampleTemplates,
        initialDirectory: { users: [], groups: [], module_roles: [], departments: [] },
        initialVersions: [
          {
            version_id: "22222222-2222-4222-8222-222222222226",
            template_id: "11111111-1111-4111-8111-111111111111",
            version_no: 4,
            title: "Bản nháp mới",
            status: "DRAFT",
            nodes_json: [opsNode],
            published_at: null,
            created_at: "2026-12-22T14:00:00.000Z",
            updated_at: "2026-12-22T14:00:00.000Z",
          },
          {
            version_id: "22222222-2222-4222-8222-222222222227",
            template_id: "11111111-1111-4111-8111-111111111111",
            version_no: 1,
            title: "Bản cũ đã lưu trữ",
            status: "ARCHIVED",
            nodes_json: [opsNode],
            published_at: "2026-12-15T00:00:00.000Z",
            created_at: "2026-12-15T00:00:00.000Z",
            updated_at: "2026-12-15T00:00:00.000Z",
          },
        ],
      }),
    );
    assert.ok(draftAndArchivedHtml.includes("Hiện bản lưu trữ (1)"));
    assert.equal(draftAndArchivedHtml.includes("Bản cũ đã lưu trữ"), false);
    assert.ok(draftAndArchivedHtml.includes('data-testid="builder-delete-version-btn"'));

    // Vietnamese accent-insensitive multi-token search
    assert.equal(matchesVietnameseSearch("quy", ["Nguyễn Quỳnh Dung", "HRP0049"]), true);
    assert.equal(matchesVietnameseSearch("quy", ["Nguyễn Thị Như Quỳnh", "HRP0045"]), true);
    assert.equal(matchesVietnameseSearch("quy", ["Hoàng Thị Lệ Quyên", "HRP0024"]), true);
    assert.equal(matchesVietnameseSearch("vu lien", ["Vũ Thị Liên", "HRP0068"]), true);
    assert.equal(matchesVietnameseSearch("0068", ["Vũ Thị Liên", "HRP0068"]), true);
    assert.equal(matchesVietnameseSearch("thuận", ["Nguyễn Đức Thuận", "HRP0063"]), true);
    assert.equal(matchesVietnameseSearch("thuan", ["Nguyễn Đức Thuận", "HRP0063"]), true);

    // 55+ users list does NOT truncate past 40, empty SPECIFIC_USERS does NOT flash top red banner,
    // selected users render in top chips bar with "Lưu ... thành nhóm để tái sử dụng",
    // and CUSTOM_GROUP renders group member chips + management buttons.
    const manyUsers = Array.from({ length: 55 }, (_, i) => ({
      app_user_id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      display_name: i === 54 ? "Vũ Thị Liên" : `An Nhân Sự ${String(i + 1).padStart(2, "0")}`,
      employee_code: i === 54 ? "HRP0068" : `HRP${String(i + 100)}`,
      department_name: i === 54 ? "Phòng Kế toán" : "Phòng Kinh doanh",
    }));
    const emptySpecificNode = createEmptyWorkflowNode(1);
    emptySpecificNode.node_key = "step_pick_users";
    emptySpecificNode.title = "Kế toán giải ngân chi phí";
    emptySpecificNode.requires_bod_role = true;
    emptySpecificNode.assignee_policy = { source: "SPECIFIC_USERS", user_ids: [] };

    const emptySpecificHtml = renderToStaticMarkup(
      React.createElement(ApprovalWorkflowBuilder, {
        initialTemplates: sampleTemplates,
        initialDirectory: { users: manyUsers, groups: [], module_roles: [], departments: [], custom_groups: [] },
        initialVersions: [
          {
            version_id: "22222222-2222-4222-8222-222222222228",
            template_id: "11111111-1111-4111-8111-111111111111",
            version_no: 5,
            title: "Nháp chọn nhân sự",
            status: "DRAFT",
            nodes_json: [emptySpecificNode],
            published_at: null,
            created_at: "2026-12-22T15:00:00.000Z",
            updated_at: "2026-12-22T15:00:00.000Z",
          },
        ],
      }),
    );
    assert.equal(emptySpecificHtml.includes('data-testid="builder-validation-banner"'), false);
    assert.ok(emptySpecificHtml.includes("Chưa chọn nhân sự"));
    assert.ok(emptySpecificHtml.includes("Vũ Thị Liên"));
    assert.ok(emptySpecificHtml.includes("Hiển thị tất cả 55 nhân sự"));

    const selectedSpecificNode = createEmptyWorkflowNode(1);
    selectedSpecificNode.node_key = "step_selected_users";
    selectedSpecificNode.title = "Kế toán giải ngân chi phí";
    selectedSpecificNode.requires_bod_role = true;
    selectedSpecificNode.assignee_policy = {
      source: "SPECIFIC_USERS",
      user_ids: [manyUsers[54].app_user_id, manyUsers[0].app_user_id],
    };
    const customGroupId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const customGroupNode = createEmptyWorkflowNode(2);
    customGroupNode.node_key = "step_custom_group";
    customGroupNode.title = "Tổ thẩm định mua sắm";
    customGroupNode.assignee_policy = {
      source: "CUSTOM_GROUP",
      custom_group_id: customGroupId,
    };
    const selectedUsersHtml = renderToStaticMarkup(
      React.createElement(ApprovalWorkflowBuilder, {
        initialTemplates: sampleTemplates,
        initialDirectory: {
          users: manyUsers,
          groups: [],
          module_roles: [],
          departments: [],
          custom_groups: [
            {
              custom_group_id: customGroupId,
              name: "Nhóm Kế toán chi",
              description: "Chuyên trách chi ngân",
              member_app_user_ids: [manyUsers[54].app_user_id],
              members: [
                {
                  app_user_id: manyUsers[54].app_user_id,
                  display_name: "Vũ Thị Liên",
                  employee_code: "HRP0068",
                },
              ],
              updated_at: "2026-12-22T15:00:00.000Z",
            },
          ],
        },
        initialVersions: [
          {
            version_id: "22222222-2222-4222-8222-222222222229",
            template_id: "11111111-1111-4111-8111-111111111111",
            version_no: 6,
            title: "Nháp chọn nhóm",
            status: "DRAFT",
            nodes_json: [selectedSpecificNode, customGroupNode],
            published_at: null,
            created_at: "2026-12-22T15:00:00.000Z",
            updated_at: "2026-12-22T15:00:00.000Z",
          },
        ],
      }),
    );
    assert.ok(selectedUsersHtml.includes('data-testid="node-0-primary-users-selected-chips"'));
    assert.ok(selectedUsersHtml.includes("Đã chọn (2)"));
    assert.ok(selectedUsersHtml.includes("Lưu 2 người này thành nhóm để tái sử dụng"));
    assert.ok(selectedUsersHtml.includes("Nhóm: Nhóm Kế toán chi (1 người)"));
    assert.ok(draftAndArchivedHtml.includes("Xóa phiên bản này"));

    // WORKDAY_RECONCILIATION shows Project dropdown (with project names) & Compensation input
    const reconHtml = renderToStaticMarkup(
      React.createElement(ApprovalWorkflowBuilder, {
        initialTemplates: [
          {
            ...sampleTemplates[0],
            template_id: "88888888-8888-4888-8888-888888888888",
            template_code: "WORKDAY_RECONCILIATION",
            name: "Đối soát & khiếu nại công dự án",
            is_spending_flow: false,
            is_active: true,
          },
        ],
        initialDirectory: { users: [], groups: [], module_roles: [], departments: [] },
        initialVersions: [
          {
            version_id: "22222222-2222-4222-8222-222222222224",
            template_id: "88888888-8888-4888-8888-888888888888",
            version_no: 1,
            title: "v1",
            status: "PUBLISHED",
            nodes_json: [opsNode],
            published_at: "2026-12-22T13:00:00.000Z",
            created_at: "2026-12-22T13:00:00.000Z",
            updated_at: "2026-12-22T13:00:00.000Z",
          },
        ],
        initialProjects: [{ project_id: "jh-vina", display_name: "Jh Vina" }],
      }),
    );
    assert.ok(reconHtml.includes('data-testid="dryrun-project-select"'));
    assert.ok(reconHtml.includes("Jh Vina (jh-vina)"));
    assert.ok(reconHtml.includes('data-testid="dryrun-comp-input"'));

    const builderSource = readFileSync(
      new URL("./approval-workflow-builder.tsx", import.meta.url),
      "utf8",
    );
    assert.equal(builderSource.includes("const [errorMsg, setErrorMsg]"), false);
    assert.ok(builderSource.includes("saveCurrentDraftVersion"));
    assert.ok(builderSource.includes("notify.error("));
  });

  it("gates admin-approvals nav entry and /admin/approvals page while staying free of forbidden APIs", () => {
    const adminApprovalsEntry = CURRENT_NAV_ENTRIES.find(
      (entry) => entry.id === "admin-approvals",
    );
    assert.ok(adminApprovalsEntry);
    assert.equal(adminApprovalsEntry.path, "/admin/approvals");
    assert.equal(adminApprovalsEntry.group, "admin");

    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: adminApprovalsEntry.capability,
        actor: { capabilities: [], scopes: [], hasApprovalConfigAdminAccess: true },
        viewport: "desktop",
        entryVisibleInViewport: true,
      }),
      true,
    );
    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: adminApprovalsEntry.capability,
        actor: { capabilities: [], scopes: [] },
        viewport: "desktop",
        entryVisibleInViewport: true,
      }),
      false,
    );
    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: adminApprovalsEntry.capability,
        actor: {
          capabilities: [],
          scopes: [],
          hasApprovalConfigAdminAccess: true,
          partner_account: { partner_kind: "VENDOR", must_change_password: false },
        },
        viewport: "desktop",
        entryVisibleInViewport: true,
      }),
      false,
    );

    const adminPageSource = readFileSync(
      new URL("../../app/admin/approvals/page.tsx", import.meta.url),
      "utf8",
    );
    assert.ok(adminPageSource.includes("can_config_workflows"));
    assert.ok(adminPageSource.includes("ApprovalWorkflowBuilder"));

    for (const relPath of [
      "./approval-create-dialog.tsx",
      "./approval-dynamic-detail-drawer.tsx",
      "./approval-delegations-dialog.tsx",
      "./approval-workflow-builder.tsx",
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
      ]) {
        assert.equal(src.includes(forbidden), false, `${relPath} has ${forbidden}`);
      }
    }
  });
});

describe("Approval Hub Phase 4A Reconciliation & Worker Portal Disputes", () => {
  it("validates recon batch payloads, detects WORKDAY_RECONCILIATION/WORKER_DISPUTE, and sums multi-row partner details", () => {
    assert.equal(isWorkdayReconTemplate("WORKDAY_RECONCILIATION"), true);
    assert.equal(isWorkdayReconTemplate("WORKER_DISPUTE"), true);
    assert.equal(isWorkdayReconTemplate("PROCUREMENT_EXPENSE"), false);

    const bad = buildWorkdayReconBatchPayload({
      periodId: "22222222-2222-4222-8222-222222222222",
      rows: [
        {
          project_id: "PRJ_ALPHA",
          worker_id: "",
          worker_label: "",
          entry_id: null,
          reason_code: "WORKDAY_MISMATCH",
          reason_text: "Thiếu 2 công",
          note: "",
        },
      ],
      idempotencyKey: "idem-recon-1",
    });
    assert.equal(bad.ok, false);

    const good = buildWorkdayReconBatchPayload({
      periodId: "22222222-2222-4222-8222-222222222222",
      rows: [
        {
          project_id: "PRJ_ALPHA",
          worker_id: "55555555-5555-4555-8555-555555555555",
          worker_label: "Nguyễn Văn Công",
          entry_id: "66666666-6666-4666-8666-666666666666",
          reason_code: "MISSING_WORKDAYS",
          reason_text: "Thiếu 2 ngày công HC",
          note: "Đã check chấm công",
        },
        {
          project_id: "PRJ_BETA",
          worker_id: "55555555-5555-4555-8555-555555555556",
          worker_label: "Trần Thị B",
          entry_id: null,
          reason_code: "OVERTIME_MISMATCH",
          reason_text: "Sai giờ tăng ca CN",
          note: "",
        },
      ],
      idempotencyKey: "idem-recon-2",
    });
    assert.equal(good.ok, true);
    if (good.ok) {
      assert.equal(good.body.rows.length, 2);
      assert.equal(good.body.rows[0].project_id, "PRJ_ALPHA");
      assert.equal(good.body.rows[1].project_id, "PRJ_BETA");
    }

    const summary = summarizePartnerRowsForWorker([
      {
        row_id: "r1",
        sheet_name: "To1",
        row_index: 5,
        prev_month_workdays: 2,
        hc_workdays: 10,
        cn_workdays: 1,
        holiday_workdays: 0,
        total_workdays: 13,
        total_hours: 104,
      },
      {
        row_id: "r2",
        sheet_name: "To2",
        row_index: 8,
        prev_month_workdays: 0,
        hc_workdays: 11,
        cn_workdays: 2,
        holiday_workdays: 1,
        total_workdays: 14,
        total_hours: 112,
      },
    ]);
    assert.equal(summary.rowCount, 2);
    assert.equal(summary.totalHcWorkdays, 21);
    assert.equal(summary.totalCnWorkdays, 3);
    assert.equal(summary.totalHolidayWorkdays, 1);
    assert.equal(summary.totalWorkdays, 27);
    assert.equal(summary.totalHours, 216);

    assert.deepEqual(
      extractScenarioBadgesFromReconItem({
        item_id: "i1",
        request_id: "r1",
        period_id: "p1",
        project_id: "PRJ_ALPHA",
        worker_id: "w1",
        reason_code: "WORKDAY_MISMATCH",
        reason_text: "Lệch công",
        decision_code: "PENDING",
        compensation_amount_vnd: 0,
        engine_result_json: { scenario_codes: ["JOB-02", "PAY-01"] },
      }),
      ["JOB-02", "PAY-01"],
    );
  });

  it("renders + Tạo yêu cầu đối soát công modal (0 file input) and 2-column comparison drawer with multi-row partner summary & partner export", () => {
    const wsHtml = renderToStaticMarkup(
      React.createElement(ApprovalHubWorkspace, {
        initialTab: "ACTION_REQUIRED",
        initialInbox: { total_count: 0, limit: 50, offset: 0, has_more: false, items: [] },
        initialCounts: makeSampleCounts(),
      }),
    );
    assert.ok(wsHtml.includes("Tạo yêu cầu đối soát công"));

    const reconCreateHtml = renderToStaticMarkup(
      React.createElement(ApprovalReconCreateDialog, {
        open: true,
        onOpenChange: () => {},
        initialPeriods: [
          {
            period_id: "22222222-2222-4222-8222-222222222222",
            period_code: "2026-10",
            label: "Kỳ công Tháng 10/2026",
            status: "OPEN",
          },
        ],
        initialProjects: [{ project_id: "PRJ_ALPHA", project_name: "Dự án Alpha" }],
        onCompleted: () => {},
      }),
    );
    assert.ok(reconCreateHtml.includes("Tạo yêu cầu đối soát công"));
    assert.ok(reconCreateHtml.includes("Kỳ công Tháng 10/2026"));
    assert.equal(reconCreateHtml.includes('type="file"'), false);

    const reqId = "99999999-9999-4999-8999-999999999991";
    const workerId = "55555555-5555-4555-8555-555555555555";
    const drawerHtml = renderToStaticMarkup(
      React.createElement(ApprovalDynamicDetailDrawer, {
        requestId: reqId,
        open: true,
        onOpenChange: () => {},
        onMutated: () => {},
        initialDetail: {
          request: {
            request_id: reqId,
            request_code: "DX-2026-401",
            template_id: "11111111-1111-4111-8111-111111111111",
            template_code: "WORKDAY_RECONCILIATION",
            template_name: "Đối soát công & lương",
            workflow_version_id: "22222222-2222-4222-8222-222222222222",
            title: "Đối soát công Dự án Alpha · Tháng 10",
            description: null,
            project_id: "PRJ_ALPHA",
            project_name: "Dự án Alpha",
            requester_app_user_id: "44444444-4444-4444-8444-444444444444",
            requester_name: "Trần QLDA",
            requester_employee_code: "QLDA-01",
            amount_vnd: "0",
            disbursed_amount_vnd: null,
            settled_amount_vnd: null,
            settlement_delta_vnd: null,
            settlement_mode: "NONE",
            compensation_amount_vnd: "350000",
            early_close_on_disburse: false,
            parent_request_id: null,
            status: "IN_PROGRESS",
            current_iteration: 1,
            current_node_key: "accountant_review",
            version: 1,
            payload_json: {},
            form_data: {},
            blueprint_snapshot: [],
            submitted_at: "2026-12-15T01:00:00.000Z",
            disbursed_at: null,
            closed_at: null,
            created_at: "2026-12-15T01:00:00.000Z",
            updated_at: "2026-12-15T01:00:00.000Z",
          },
          iterations: [],
          tasks: [],
          events: [],
          attachments: [],
          child_requests: [],
          my_pending_task: null,
          allowed_actions: ["COMMENT"],
        },
        initialReconData: {
          period: {
            period_id: "22222222-2222-4222-8222-222222222222",
            period_code: "2026-10",
            label: "Kỳ công Tháng 10/2026",
            status: "OPEN",
          },
          batch_status: "PUBLISHED",
          items: [
            {
              item_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              request_id: reqId,
              period_id: "22222222-2222-4222-8222-222222222222",
              project_id: "PRJ_ALPHA",
              worker_id: workerId,
              worker_code: "CN-001",
              worker_name: "Nguyễn Văn Công",
              reason_code: "WORKDAY_MISMATCH",
              reason_text: "Lệch 2 công HC so với chấm công BI",
              decision_code: "COMPENSATE",
              compensation_amount_vnd: "350000",
              engine_result_json: { scenario_codes: ["JOB-02", "PAY-01"] },
              policy_snapshot_json: {
                cutoff_start_day: 25,
                carryover_prev_month_days: 6,
                daily_standard_rate_vnd: 350000,
              },
            },
          ],
          partner_rows_by_worker: {
            [workerId]: [
              {
                row_id: "r1",
                sheet_name: "Bang_Cong_A",
                row_index: 3,
                prev_month_workdays: 2,
                hc_workdays: 10,
                cn_workdays: 1,
                holiday_workdays: 0,
                total_workdays: 13,
                total_hours: 104,
                match_tier: "CONFIRMED_MANUAL",
              },
              {
                row_id: "r2",
                sheet_name: "Bang_Cong_B",
                row_index: 9,
                prev_month_workdays: 0,
                hc_workdays: 9,
                cn_workdays: 2,
                holiday_workdays: 0,
                total_workdays: 11,
                total_hours: 88,
                match_tier: "AUTO_DETERMINISTIC",
              },
            ],
          },
          bi_context_by_worker: {
            [workerId]: {
              worker_id: workerId,
              worker_code: "CN-001",
              full_name: "Nguyễn Văn Công",
              assignment_kind: "TEMPORARY_LOAN",
              bi_join_date: "2026-10-01",
              bi_leave_date: null,
              bi_attendance_days: 26,
            },
          },
          can_review_items: true,
          can_export_partner: true,
        },
      }),
    );

    assert.ok(drawerHtml.includes("Đối chiếu chứng từ 2 cột"));
    assert.ok(drawerHtml.includes("TEMPORARY_LOAN"));
    assert.ok(drawerHtml.includes("Bang_Cong_A"));
    assert.ok(drawerHtml.includes("Bang_Cong_B"));
    assert.ok(drawerHtml.includes("Tổng hợp (2 dòng)"));
    assert.ok(drawerHtml.includes("JOB-02"));
    assert.ok(drawerHtml.includes("PAY-01"));
    assert.ok(drawerHtml.includes("Chốt từ ngày 25"));
    assert.ok(drawerHtml.includes("Lưu kết luận"));
    assert.ok(drawerHtml.includes(`/api/approvals/requests/${reqId}/partner-export`));
  });

  it("renders Worker Portal payroll view with strictly verified rows + unified complaint CTA, and keeps attendance dispute panel intact", () => {
    const sampleData = {
      worker: {
        worker_account_id: "wa-1",
        worker_id: "w-1",
        worker_code: "CN-001",
        display_name: "Nguyễn Văn Công",
      },
      periods: [
        {
          period_id: "22222222-2222-4222-8222-222222222222",
          period_code: "2026-10",
          label: "Kỳ công Tháng 10/2026",
          status: "OPEN",
        },
      ],
      episodes: [
        {
          entry_id: "e-1",
          employee_code: "NV-01",
          project_id: "PRJ_ALPHA",
          project_name: "Dự án Alpha",
          assignment_kind: "PRIMARY",
          first_work_date: "2026-10-01",
          verified_payroll_rows: [
            {
              row_id: "vr-1",
              period_code: "2026-10",
              period_label: "Tháng 10/2026",
              hc_workdays: 22,
              cn_workdays: 2,
              holiday_workdays: 0,
              total_workdays: 24,
              total_hours: 192,
              match_tier: "CONFIRMED_MANUAL",
            },
            {
              row_id: "unverified-should-hide",
              period_code: "2026-10",
              period_label: "Chưa xác minh",
              hc_workdays: 99,
              cn_workdays: 0,
              holiday_workdays: 0,
              total_workdays: 99,
              total_hours: 999,
              match_tier: "AMBIGUOUS",
            },
          ],
        },
      ],
      disputes: [
        {
          request_id: "d-1",
          request_code: "DX-2026-888",
          status: "COMPLETED",
          project_id: "PRJ_ALPHA",
          project_name: "Dự án Alpha",
          reason_text: "Thiếu 2 công tăng ca",
          compensation_amount_vnd: "500000",
          created_at: "2026-12-15T05:00:00.000Z",
        },
      ],
    };

    const payrollHtml = renderToStaticMarkup(
      React.createElement(WorkerDisputesPanel, {
        mode: "payroll",
        initialData: sampleData,
      }),
    );
    assert.ok(payrollHtml.includes("Bảng lương của tôi"));
    assert.ok(payrollHtml.includes("Tháng 10/2026"));
    assert.equal(payrollHtml.includes("999h"), false);
    assert.equal(payrollHtml.includes("DX-2026-888"), false);
    assert.equal(payrollHtml.includes("worker-dispute-submit-btn"), false);
    assert.ok(payrollHtml.includes("Báo sai công / lương"));
    assert.ok(
      payrollHtml.includes(
        "/worker/complaints?compose=1&amp;category=PAYROLL_ADVANCE&amp;entry_id=e-1",
      ),
    );

    const attendanceHtml = renderToStaticMarkup(
      React.createElement(WorkerDisputesPanel, {
        mode: "attendance",
        initialData: sampleData,
      }),
    );
    assert.ok(attendanceHtml.includes("Công đối chiếu đã xác minh"));
    assert.ok(attendanceHtml.includes("Tháng 10/2026"));
    assert.equal(attendanceHtml.includes("999h"), false);
    assert.ok(attendanceHtml.includes("DX-2026-888"));
    assert.ok(attendanceHtml.includes("500.000"));
    assert.ok(attendanceHtml.includes("Gửi khiếu nại"));

    for (const relPath of [
      "./approval-recon-create-dialog.tsx",
      "./approval-recon-comparison-section.tsx",
      "../worker-portal/worker-disputes-panel.tsx",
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
        assert.equal(src.includes(forbidden), false, `${relPath} has ${forbidden}`);
      }
    }
  });
});

describe("Approval Hub Phase 5 AI Precheck, Retry AI & Partner Message Draft", () => {
  it("extracts AI Precheck verdict/findings/partner_message_draft + fallback and renders Retry AI & Copy buttons", () => {
    const reqId = "99999999-9999-4999-8999-999999999992";
    const aiCard = extractAiPrecheckCardData({
      request: { request_code: "DX-2026-501", template_code: "WORKDAY_RECONCILIATION" },
      tasks: [
        {
          task_id: "t-ai-1",
          iteration_no: 1,
          node_key: "ai_precheck",
          node_position: 1,
          node_title: "AI Sơ duyệt",
          node_type: "AI_PRECHECK",
          consensus_mode: "PARALLEL_ANY",
          status: "COMPLETED",
          assignee_app_user_id: null,
          assignee_name: null,
          assignee_code: null,
          delegated_from_app_user_id: null,
          resolved_source_kind: null,
          skip_reason: null,
          due_at: null,
          decided_at: "2026-12-15T07:00:00.000Z",
          decision_note: null,
          ai_verdict: "WARNING",
          ai_review_summary: "Phát hiện chênh lệch 2 công HC cần đối chiếu đối tác.",
          ai_precheck_status: "WARNING",
          ai_precheck_result_json: {
            verdict: "WARNING",
            summary: "Phát hiện chênh lệch 2 công HC cần đối chiếu đối tác.",
            findings: [
              "BI chấm công 24 ngày, bảng công đối tác ghi 22 ngày.",
              "Không phát hiện dấu hiệu gian lận công thức.",
            ],
            partner_message_draft:
              "Kính gửi Quý Đối tác, vui lòng xác minh 2 ngày công thiếu cho CN-001.",
          },
        },
      ],
    });
    assert.ok(aiCard);
    assert.equal(aiCard.verdict, "WARNING");
    assert.equal(aiCard.findings.length, 2);
    assert.match(aiCard.partner_message_draft ?? "", /Quý Đối tác/);

    const fallbackDraft = buildPartnerMessageDraftFallback("DX-2026-502", {
      period: { label: "Tháng 10/2026" },
      items: [
        {
          item_id: "i1",
          request_id: reqId,
          period_id: "p1",
          project_id: "PRJ_ALPHA",
          worker_id: "w1",
          worker_code: "CN-001",
          worker_name: "Nguyễn Văn Công",
          reason_code: "WORKDAY_MISMATCH",
          reason_text: "Thiếu 2 ngày công",
          decision_code: "FORWARD_PARTNER",
          compensation_amount_vnd: 0,
        },
      ],
      partner_rows_by_worker: {},
      can_review_items: true,
      can_export_partner: true,
    });
    assert.ok(fallbackDraft);
    assert.match(fallbackDraft, /DX-2026-502/);
    assert.match(fallbackDraft, /CN-001/);

    const drawerHtml = renderToStaticMarkup(
      React.createElement(ApprovalDynamicDetailDrawer, {
        requestId: reqId,
        open: true,
        onOpenChange: () => {},
        onMutated: () => {},
        initialDetail: {
          request: {
            request_id: reqId,
            request_code: "DX-2026-501",
            template_id: "11111111-1111-4111-8111-111111111111",
            template_code: "WORKDAY_RECONCILIATION",
            template_name: "Đối soát công & lương",
            workflow_version_id: "22222222-2222-4222-8222-222222222222",
            title: "Đối soát AI Precheck",
            description: null,
            project_id: "PRJ_ALPHA",
            project_name: "Dự án Alpha",
            requester_app_user_id: "44444444-4444-4444-8444-444444444444",
            requester_name: "Trần QLDA",
            requester_employee_code: "QLDA-01",
            amount_vnd: "0",
            disbursed_amount_vnd: null,
            settled_amount_vnd: null,
            settlement_delta_vnd: null,
            settlement_mode: "NONE",
            compensation_amount_vnd: "0",
            early_close_on_disburse: false,
            parent_request_id: null,
            status: "IN_PROGRESS",
            current_iteration: 1,
            current_node_key: "review",
            version: 1,
            payload_json: {},
            form_data: {},
            blueprint_snapshot: [],
            submitted_at: "2026-12-15T01:00:00.000Z",
            disbursed_at: null,
            closed_at: null,
            created_at: "2026-12-15T01:00:00.000Z",
            updated_at: "2026-12-15T01:00:00.000Z",
          },
          iterations: [],
          tasks: [
            {
              task_id: "t-ai-1",
              iteration_no: 1,
              node_key: "ai_precheck",
              node_position: 1,
              node_title: "AI Sơ duyệt",
              node_type: "AI_PRECHECK",
              consensus_mode: "PARALLEL_ANY",
              status: "COMPLETED",
              assignee_app_user_id: null,
              assignee_name: null,
              assignee_code: null,
              delegated_from_app_user_id: null,
              resolved_source_kind: null,
              skip_reason: null,
              due_at: null,
              decided_at: "2026-12-15T07:00:00.000Z",
              decision_note: null,
              ai_verdict: "HIGH_RISK",
              ai_review_summary: "Phát hiện chênh lệch công cao bất thường.",
            },
          ],
          events: [],
          attachments: [],
          child_requests: [],
          my_pending_task: null,
          allowed_actions: ["COMMENT"],
        },
        initialReconData: {
          period: { label: "Tháng 10/2026" },
          items: [
            {
              item_id: "i1",
              request_id: reqId,
              period_id: "p1",
              project_id: "PRJ_ALPHA",
              worker_id: "w1",
              worker_code: "CN-001",
              worker_name: "Nguyễn Văn Công",
              reason_code: "WORKDAY_MISMATCH",
              reason_text: "Thiếu 2 ngày công",
              decision_code: "FORWARD_PARTNER",
              compensation_amount_vnd: 0,
            },
          ],
          partner_rows_by_worker: {},
          can_review_items: true,
          can_export_partner: true,
        },
      }),
    );

    assert.ok(drawerHtml.includes("approval-ai-precheck-card"));
    assert.ok(drawerHtml.includes("HIGH_RISK"));
    assert.ok(drawerHtml.includes("Gọi lại AI"));
    assert.ok(drawerHtml.includes("Sao chép mẫu tin nhắn đối tác"));
    assert.ok(drawerHtml.includes("Kính gửi Quý Đối tác"));
  });

  it("renders real batch_status object (never [object Object]) and nested BI episodes/attendance_dates + unwraps workflow version & snake_case worker query", () => {
    assert.equal(
      formatReconBatchStatusLabel({
        batch_id: "b1",
        revision: 3,
        status: "PUBLISHED",
        is_stale: true,
        published_at: "2026-12-15T06:00:00.000Z",
      }),
      "PUBLISHED · v3 · Đã thay thế (stale)",
    );

    const biSummary = resolveReconItemBiSummary(
      {
        entry_id: "e-loan",
        project_id: "PRJ_ALPHA",
        engine_result_json: { bi_summary: { bi_effective_workdays: 18 } },
      },
      {
        worker_id: "w-1",
        worker_code: "CN-001",
        full_name: "Nguyễn Văn Công",
        episodes: [
          {
            entry_id: "e-loan",
            project_id: "PRJ_ALPHA",
            assignment_kind: "TEMPORARY_LOAN",
            join_date: "2026-10-01",
            leave_date: null,
            status: "ON",
          },
        ],
        attendance_dates: ["2026-10-01", "2026-10-02"],
      },
    );
    assert.equal(biSummary.assignmentKind, "TEMPORARY_LOAN");
    assert.equal(biSummary.joinDate, "2026-10-01");
    assert.equal(biSummary.leaveDate, null);
    assert.equal(biSummary.attendanceDays, 18);

    const reqId = "99999999-9999-4999-8999-999999999993";
    const workerId = "55555555-5555-4555-8555-555555555556";
    const drawerHtml = renderToStaticMarkup(
      React.createElement(ApprovalDynamicDetailDrawer, {
        requestId: reqId,
        open: true,
        onOpenChange: () => {},
        onMutated: () => {},
        initialDetail: {
          request: {
            request_id: reqId,
            request_code: "DX-2026-599",
            template_id: "11111111-1111-4111-8111-111111111111",
            template_code: "WORKDAY_RECONCILIATION",
            template_name: "Đối soát công & lương",
            workflow_version_id: "22222222-2222-4222-8222-222222222222",
            title: "Đối soát thực tế",
            description: null,
            project_id: "PRJ_ALPHA",
            project_name: "Dự án Alpha",
            requester_app_user_id: "44444444-4444-4444-8444-444444444444",
            requester_name: "Trần QLDA",
            requester_employee_code: "QLDA-01",
            amount_vnd: "0",
            disbursed_amount_vnd: null,
            settled_amount_vnd: null,
            settlement_delta_vnd: null,
            settlement_mode: "NONE",
            compensation_amount_vnd: "0",
            early_close_on_disburse: false,
            parent_request_id: null,
            status: "IN_PROGRESS",
            current_iteration: 1,
            current_node_key: "review",
            version: 1,
            payload_json: {},
            form_data: {},
            blueprint_snapshot: [],
            submitted_at: "2026-12-15T01:00:00.000Z",
            disbursed_at: null,
            closed_at: null,
            created_at: "2026-12-15T01:00:00.000Z",
            updated_at: "2026-12-15T01:00:00.000Z",
          },
          iterations: [],
          tasks: [],
          events: [],
          attachments: [],
          child_requests: [],
          my_pending_task: null,
          allowed_actions: ["COMMENT"],
        },
        initialReconData: {
          period: {
            period_id: "22222222-2222-4222-8222-222222222222",
            period_code: "2026-10",
            label: "Kỳ công Tháng 10/2026",
            status: "OPEN",
          },
          batch_status: {
            batch_id: "33333333-3333-4333-8333-333333333333",
            revision: 2,
            status: "PUBLISHED",
            is_stale: true,
            published_at: "2026-12-15T05:00:00.000Z",
          },
          items: [
            {
              item_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              request_id: reqId,
              period_id: "22222222-2222-4222-8222-222222222222",
              project_id: "PRJ_ALPHA",
              worker_id: workerId,
              worker_code: "CN-009",
              worker_name: "Trần Thị C",
              entry_id: "e-1",
              reason_code: "WORKDAY_MISMATCH",
              reason_text: "Thiếu 2 ngày công",
              decision_code: "PENDING",
              compensation_amount_vnd: "0",
              engine_result_json: {
                bi_summary: { bi_effective_workdays: 19 },
              },
            },
          ],
          partner_rows_by_worker: {},
          bi_context_by_worker: {
            [workerId]: {
              worker_id: workerId,
              worker_code: "CN-009",
              full_name: "Trần Thị C",
              episodes: [
                {
                  entry_id: "e-1",
                  project_id: "PRJ_ALPHA",
                  assignment_kind: "PRIMARY",
                  join_date: "2026-10-03",
                  leave_date: null,
                  status: "ON",
                },
              ],
              attendance_dates: ["2026-10-03", "2026-10-04"],
            },
          },
          can_review_items: true,
          can_export_partner: true,
        },
      }),
    );

    assert.equal(drawerHtml.includes("[object Object]"), false);
    assert.ok(drawerHtml.includes("PUBLISHED · v2 · Đã thay thế (stale)"));
    assert.ok(drawerHtml.includes("PRIMARY"));
    assert.ok(drawerHtml.includes("03/10/2026"));
    assert.ok(drawerHtml.includes("19 ngày"));

    const unwrapped = unwrapSavedWorkflowVersion({
      version: {
        version_id: "ver-99",
        template_id: "tpl-1",
        version_no: 4,
        title: "v4",
        status: "DRAFT",
        nodes_json: [],
        created_at: "2026-12-15T00:00:00.000Z",
        updated_at: "2026-12-15T00:00:00.000Z",
        published_at: null,
      },
    });
    assert.equal(unwrapped?.version_id, "ver-99");
    assert.equal(unwrapped?.version_no, 4);

    const workerPanelSrc = readFileSync(
      new URL("../worker-portal/worker-disputes-panel.tsx", import.meta.url),
      "utf8",
    );
    assert.ok(workerPanelSrc.includes('sp.set("period_id"'));
    assert.equal(workerPanelSrc.includes('sp.set("periodId"'), false);
  });

  it("supports Branch Scope, BRANCH_MANAGER workflow assignee, ASSET_TRANSFER/ASSET_DISPOSAL forms, Spend Context + Duplicate Detector, and 1-click Asset Intake CTA", () => {
    // 1. UI Model: 15 cost categories, item kinds, disposal kinds, BRANCH_MANAGER assignee, branch_id URLs
    assert.equal(APPROVAL_COST_CATEGORY_CODES.length, 17);
    assert.deepEqual(PROCUREMENT_ITEM_KINDS, [
      "PHYSICAL_ASSET",
      "INTANGIBLE_ASSET",
      "CONSUMABLE_OR_SERVICE",
    ]);
    assert.deepEqual(ASSET_DISPOSAL_KINDS, ["LIQUIDATE", "SCRAP_DAMAGED", "LOST_WRITE_OFF"]);
    assert.ok(UI_APPROVAL_ASSIGNEE_SOURCES.includes("BRANCH_MANAGER"));
    assert.equal(resolveApprovalSourceLabel("ASSET_TRANSFER"), "Luân chuyển tài sản chi nhánh");
    assert.equal(resolveApprovalSourceLabel("ASSET_DISPOSAL"), "Thanh lý / Báo hỏng tài sản");
    assert.equal(resolveApprovalSourceLabel("BUSINESS_TRIP_REQUEST"), "Công tác & công tác phí");
    assert.equal(resolveApprovalSourceLabel("BRANCH_RECURRING_PAYMENT"), "Thanh toán định kỳ chi nhánh");
    assert.equal(resolveApprovalSourceLabel("ASSET_ALLOCATION_REQUEST"), "Cấp phát CCDC & thiết bị");
    assert.equal(resolveApprovalSourceLabel("RECRUITMENT_REQUEST"), "Tuyển dụng nhân sự nội bộ");
    assert.equal(resolveApprovalSourceLabel("CONTRACT_SIGNING_REQUEST"), "Trình ký hợp đồng / công văn");
    for (const code of [
      "BUSINESS_TRIP_REQUEST",
      "BRANCH_RECURRING_PAYMENT",
      "ASSET_ALLOCATION_REQUEST",
      "RECRUITMENT_REQUEST",
      "CONTRACT_SIGNING_REQUEST",
    ]) {
      assert.equal(isDynamicEngineInboxItem(makeSampleItem({ source_kind: code })), true);
    }
    assert.deepEqual(resolveTemplateBranchScopeRule("BRANCH_RECURRING_PAYMENT"), {
      supportsBranch: true,
      requiresBranch: true,
    });
    assert.deepEqual(resolveTemplateBranchScopeRule("ASSET_ALLOCATION_REQUEST"), {
      supportsBranch: true,
      requiresBranch: true,
    });
    assert.deepEqual(resolveTemplateBranchScopeRule("BUSINESS_TRIP_REQUEST"), {
      supportsBranch: true,
      requiresBranch: false,
    });
    assert.deepEqual(resolveTemplateBranchScopeRule("RECRUITMENT_REQUEST"), {
      supportsBranch: true,
      requiresBranch: false,
    });
    assert.deepEqual(resolveTemplateBranchScopeRule("CONTRACT_SIGNING_REQUEST"), {
      supportsBranch: true,
      requiresBranch: false,
    });

    assert.equal(
      buildApprovalHubPageHref({
        tab: "MONITORING",
        branch_id: "77777777-7777-4777-8777-777777777777",
      }),
      "/approvals?tab=MONITORING&branch_id=77777777-7777-4777-8777-777777777777",
    );
    assert.equal(
      buildApprovalInboxApiUrl({
        tab: "ACTION_REQUIRED",
        branch_id: "77777777-7777-4777-8777-777777777777",
        limit: 20,
        offset: 0,
      }),
      "/api/approvals/inbox?tab=ACTION_REQUIRED&branch_id=77777777-7777-4777-8777-777777777777&limit=20&offset=0",
    );

    assert.deepEqual(resolveTemplateBranchScopeRule("PROCUREMENT_EXPENSE"), {
      supportsBranch: true,
      requiresBranch: true,
    });
    assert.deepEqual(
      resolveTemplateBranchScopeRule("PROJECT_SMALL_EXPENSE", {
        template_code: "PROJECT_SMALL_EXPENSE",
        supports_branch_scope: true,
        requires_branch_scope: false,
      }),
      { supportsBranch: true, requiresBranch: false },
    );

    // 2. Workflow Builder renders BRANCH_MANAGER ("Trưởng chi nhánh của phiếu")
    const branchMgrNode = createEmptyWorkflowNode(1);
    branchMgrNode.node_key = "branch_mgr";
    branchMgrNode.title = "Trưởng CN duyệt";
    branchMgrNode.assignee_source = "BRANCH_MANAGER";
    const builderHtml = renderToStaticMarkup(
      React.createElement(ApprovalWorkflowBuilder, {
        initialTemplates: [
          {
            template_id: "tpl-proc",
            template_code: "PROCUREMENT_EXPENSE",
            name_vi: "Đề xuất mua sắm & chi phí",
            description_vi: null,
            category: "FINANCE",
            is_spending: true,
            default_settlement_mode: "RECEIPT_SETTLEMENT",
            early_close_on_disburse_default: false,
            is_active: true,
            active_version_id: "ver-proc-1",
            active_version_no: 1,
          },
        ],
        initialDirectory: { users: [], groups: [], module_roles: [] },
        initialVersions: [
          {
            version_id: "ver-proc-1",
            template_id: "tpl-proc",
            version_no: 1,
            title: "v1",
            status: "DRAFT",
            nodes_json: [branchMgrNode],
            created_at: "2026-12-17T00:00:00.000Z",
            updated_at: "2026-12-17T00:00:00.000Z",
            published_at: null,
          },
        ],
      }),
    );
    assert.ok(builderHtml.includes("Trưởng chi nhánh"));
    assert.ok(builderHtml.includes('value="BRANCH_MANAGER"'));

    // 3. ApprovalHubWorkspace renders searchable Branch filter combobox
    const sampleBranches = [
      {
        branch_id: "77777777-7777-4777-8777-777777777771",
        branch_code: "HO",
        display_name: "Trụ sở chính",
        branch_kind: "HO",
      },
      {
        branch_id: "77777777-7777-4777-8777-777777777772",
        branch_code: "CN-BN",
        display_name: "Chi nhánh Bắc Ninh",
        branch_kind: "BRANCH",
      },
    ];
    const hubWithBranchesHtml = renderToStaticMarkup(
      React.createElement(ApprovalHubWorkspace, {
        initialTab: "ACTION_REQUIRED",
        initialBranchId: "77777777-7777-4777-8777-777777777772",
        initialBranchesForTest: sampleBranches,
        initialInbox: { total_count: 0, limit: 50, offset: 0, has_more: false, items: [] },
        initialCounts: makeSampleCounts(),
      }),
    );
    assert.ok(hubWithBranchesHtml.includes('data-testid="approval-hub-filter-branch"'));

    // 4. ApprovalCreateDialog renders PROCUREMENT_EXPENSE line fields + ASSET_TRANSFER + ASSET_DISPOSAL
    const createTemplates = [
      {
        template_id: "tpl-proc",
        template_code: "PROCUREMENT_EXPENSE",
        name_vi: "Đề xuất mua sắm & chi phí",
        description_vi: null,
        category: "FINANCE",
        is_spending: true,
        default_settlement_mode: "RECEIPT_SETTLEMENT",
        early_close_on_disburse_default: false,
        is_active: true,
        active_version_id: "ver-1",
        active_version_no: 1,
      },
      {
        template_id: "tpl-transfer",
        template_code: "ASSET_TRANSFER",
        name_vi: "Luân chuyển tài sản",
        description_vi: null,
        category: "OPERATIONS",
        is_spending: false,
        default_settlement_mode: "NONE",
        early_close_on_disburse_default: false,
        is_active: true,
        active_version_id: "ver-2",
        active_version_no: 1,
      },
      {
        template_id: "tpl-disposal",
        template_code: "ASSET_DISPOSAL",
        name_vi: "Thanh lý / hủy tài sản",
        description_vi: null,
        category: "OPERATIONS",
        is_spending: false,
        default_settlement_mode: "NONE",
        early_close_on_disburse_default: false,
        is_active: true,
        active_version_id: "ver-3",
        active_version_no: 1,
      },
    ];

    const procDialogHtml = renderToStaticMarkup(
      React.createElement(ApprovalCreateDialog, {
        open: true,
        onOpenChange: () => {},
        templates: createTemplates,
        initialTemplateCode: "PROCUREMENT_EXPENSE",
        initialBranchId: "77777777-7777-4777-8777-777777777772",
        initialBranchesForTest: sampleBranches,
        initialPersonsForTest: [
          {
            person_id: "88888888-8888-4888-8888-888888888881",
            display_name: "Lê Nhân Viên",
            employee_code: "NV-101",
          },
        ],
        onCompleted: () => {},
      }),
    );
    assert.ok(procDialogHtml.includes('data-testid="approval-create-branch-combobox"'));
    assert.ok(procDialogHtml.includes("Dự kiến cấp cho cá nhân"));

    const transferDialogHtml = renderToStaticMarkup(
      React.createElement(ApprovalCreateDialog, {
        open: true,
        onOpenChange: () => {},
        templates: createTemplates,
        initialTemplateCode: "ASSET_TRANSFER",
        initialBranchesForTest: sampleBranches,
        onCompleted: () => {},
      }),
    );
    assert.ok(transferDialogHtml.includes('data-testid="approval-transfer-to-branch"'));
    assert.ok(transferDialogHtml.includes('data-testid="approval-transfer-asset-code"'));

    const disposalDialogHtml = renderToStaticMarkup(
      React.createElement(ApprovalCreateDialog, {
        open: true,
        onOpenChange: () => {},
        templates: createTemplates,
        initialTemplateCode: "ASSET_DISPOSAL",
        initialBranchesForTest: sampleBranches,
        onCompleted: () => {},
      }),
    );
    assert.ok(disposalDialogHtml.includes('data-testid="approval-disposal-kind"'));
    assert.ok(disposalDialogHtml.includes('data-testid="approval-disposal-asset-code"'));

    // 5. Spend Context & Duplicate Detector (FULL_FINANCE vs BRANCH_OPS) + 1-Click Asset Intake CTA
    const completedProcDetail = {
      request: {
        request_id: "99999999-9999-4999-8999-999999999998",
        request_code: "DX-2026-888",
        template_id: "tpl-proc",
        template_code: "PROCUREMENT_EXPENSE",
        template_name: "Đề xuất mua sắm & chi phí",
        workflow_version_id: "ver-1",
        title: "Mua 2 Laptop Dell Latitude cho CN Bắc Ninh",
        description: "Trang bị máy cho nhân sự tuyển dụng mới",
        project_id: null,
        project_name: null,
        branch_id: "77777777-7777-4777-8777-777777777772",
        branch_code: "CN-BN",
        branch_name: "Chi nhánh Bắc Ninh",
        requester_app_user_id: "44444444-4444-4444-8444-444444444444",
        requester_name: "Nguyễn Trưởng CN",
        requester_employee_code: "CN-01",
        amount_vnd: "32000000",
        disbursed_amount_vnd: "32000000",
        settled_amount_vnd: null,
        settlement_delta_vnd: null,
        settlement_mode: "RECEIPT_SETTLEMENT",
        compensation_amount_vnd: "0",
        early_close_on_disburse: false,
        parent_request_id: null,
        status: "COMPLETED",
        current_iteration: 1,
        current_node_key: null,
        version: 4,
        payload_json: {},
        form_data: {
          items: [
            {
              name: "Laptop Dell Latitude 5440",
              quantity: 2,
              unit_price_vnd: 16000000,
              item_kind: "PHYSICAL_ASSET",
              cost_category_code: "IT_HARDWARE",
              intended_recipient_person_id: "88888888-8888-4888-8888-888888888881",
              intended_recipient_name: "Lê Nhân Viên",
            },
          ],
        },
        blueprint_snapshot: [],
        submitted_at: "2026-12-16T02:00:00.000Z",
        disbursed_at: "2026-12-17T03:00:00.000Z",
        closed_at: "2026-12-17T04:00:00.000Z",
        created_at: "2026-12-16T01:00:00.000Z",
        updated_at: "2026-12-17T04:00:00.000Z",
      },
      iterations: [],
      tasks: [],
      events: [],
      attachments: [],
      child_requests: [],
      my_pending_task: null,
      allowed_actions: ["COMMENT"],
    };

    const pendingLines = extractPendingAssetIntakeLines(completedProcDetail.request);
    assert.equal(pendingLines.length, 1);
    assert.equal(pendingLines[0].item_name, "Laptop Dell Latitude 5440");
    assert.equal(pendingLines[0].quantity, 2);

    const fullFinanceSpendCtx = normalizeApprovalBranchSpendContext({
      access_tier: "FULL_FINANCE",
      branch_id: "77777777-7777-4777-8777-777777777772",
      branch_code: "CN-BN",
      branch_name: "Chi nhánh Bắc Ninh",
      branch_kind: "BRANCH",
      period_month: "2026-12",
      what_if: {
        baseline_ceiling_vnd: 100000000,
        baseline_label: "Hạn mức OPEX kỳ",
        spent_in_period_vnd: 55000000,
        other_pending_vnd: 10000000,
        current_request_vnd: 32000000,
        projected_total_vnd: 97000000,
        ratio_pct: 97,
        band: "AMBER",
      },
      period_requests: [
        {
          request_id: "req-other-1",
          request_code: "DX-2026-801",
          title: "Mua văn phòng phẩm tháng 12",
          status: "IN_PROGRESS",
          amount_vnd: 10000000,
          submitted_at: "2026-12-10T00:00:00.000Z",
        },
      ],
      six_month_spend: [
        { period_month: "2026-11", opex_vnd: 42000000, capex_vnd: 15000000 },
        { period_month: "2026-12", opex_vnd: 55000000, capex_vnd: 32000000 },
      ],
      stock_matches: [
        {
          asset_code: "TS-BN-LAP-01",
          display_name: "Laptop Dell Latitude dự phòng",
          cost_category_code: "IT_HARDWARE",
          branch_in_stock_qty: 1,
          branch_in_use_qty: 5,
          ho_in_stock_qty: 3,
        },
      ],
      duplicate_alerts: [
        {
          severity: "HIGH_MATCH",
          prior_request_id: "req-prior-1",
          prior_request_code: "DX-2026-410",
          prior_title: "Mua Laptop Dell cho CN Bắc Ninh",
          prior_item_name: "Laptop Dell Latitude 5430",
          cost_category_code: "IT_HARDWARE",
          amount_vnd: 30000000,
          submitted_at: "2026-09-12T00:00:00.000Z",
        },
      ],
    });
    assert.ok(fullFinanceSpendCtx);

    const fullFinanceDrawerHtml = renderToStaticMarkup(
      React.createElement(ApprovalDynamicDetailDrawer, {
        requestId: completedProcDetail.request.request_id,
        open: true,
        onOpenChange: () => {},
        onMutated: () => {},
        initialDetail: completedProcDetail,
        initialSpendContext: fullFinanceSpendCtx,
        initialAssetIntakeOpenForTest: true,
      }),
    );
    assert.ok(fullFinanceDrawerHtml.includes('data-testid="approval-asset-intake-cta"'));
    assert.ok(
      fullFinanceDrawerHtml.includes('data-testid="approval-open-intake-modal-btn"'),
    );
    assert.ok(
      fullFinanceDrawerHtml.includes('data-testid="approval-asset-intake-dialog"'),
    );
    assert.ok(
      fullFinanceDrawerHtml.includes("Ghi nhận vào Kho Chi nhánh / Giao cá nhân"),
    );
    assert.ok(
      fullFinanceDrawerHtml.includes(
        "/assets?tab=pending-intakes&amp;branch_id=77777777-7777-4777-8777-777777777772",
      ),
    );
    assert.ok(
      fullFinanceDrawerHtml.includes('data-testid="approval-branch-spend-context-panel"'),
    );
    assert.ok(fullFinanceDrawerHtml.includes("Hạn mức OPEX kỳ"));
    assert.ok(fullFinanceDrawerHtml.includes("100.000.000 ₫"));
    assert.ok(fullFinanceDrawerHtml.includes("Kho HO trống: 3 (có thể điều chuyển)"));
    assert.ok(fullFinanceDrawerHtml.includes("Trùng từ khóa cao"));
    assert.ok(fullFinanceDrawerHtml.includes("DX-2026-410"));

    // BRANCH_OPS tier strictly excludes ceiling / revenue numbers while showing OPEX+CAPEX, stock, and duplicates
    const branchOpsSpendCtx = normalizeApprovalBranchSpendContext({
      ...fullFinanceSpendCtx,
      access_tier: "BRANCH_OPS",
      what_if: {
        baseline_ceiling_vnd: null,
        baseline_label: null,
        spent_in_period_vnd: 55000000,
        other_pending_vnd: 10000000,
        current_request_vnd: 32000000,
        projected_total_vnd: 97000000,
        ratio_pct: null,
        band: "GREEN",
      },
    });
    const branchOpsDrawerHtml = renderToStaticMarkup(
      React.createElement(ApprovalDynamicDetailDrawer, {
        requestId: completedProcDetail.request.request_id,
        open: true,
        onOpenChange: () => {},
        onMutated: () => {},
        initialDetail: completedProcDetail,
        initialSpendContext: branchOpsSpendCtx,
      }),
    );
    assert.ok(branchOpsDrawerHtml.includes('data-testid="spend-context-branch-ops-summary"'));
    assert.equal(branchOpsDrawerHtml.includes("Hạn mức OPEX kỳ"), false);
    assert.equal(branchOpsDrawerHtml.includes("100.000.000 ₫"), false);
    assert.ok(branchOpsDrawerHtml.includes("Trùng từ khóa cao"));

    // 6. Navigation Registry checks for /assets and /finance/branches
    const assetsNav = CURRENT_NAV_ENTRIES.find((e) => e.id === "assets");
    const branchFinNav = CURRENT_NAV_ENTRIES.find((e) => e.id === "branch-finance");
    assert.ok(assetsNav);
    assert.ok(branchFinNav);
    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: assetsNav.capability,
        actor: { capabilities: [], scopes: [] },
        viewport: "desktop",
        entryVisibleInViewport: true,
      }),
      false,
    );
    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: assetsNav.capability,
        actor: { capabilities: [], scopes: [], hasBranchHubAccess: true },
        viewport: "desktop",
        entryVisibleInViewport: true,
      }),
      true,
    );
    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: assetsNav.capability,
        actor: {
          capabilities: [],
          scopes: [],
          partner_account: { partner_kind: "VENDOR", must_change_password: false },
        },
        viewport: "desktop",
        entryVisibleInViewport: true,
      }),
      false,
    );
    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: branchFinNav.capability,
        actor: { capabilities: [], scopes: [], hasBranchFinanceAccess: false },
        viewport: "desktop",
        entryVisibleInViewport: true,
      }),
      false,
    );
    assert.equal(
      decideNavEntryVisibility({
        capabilityKey: branchFinNav.capability,
        actor: { capabilities: [], scopes: [], hasBranchFinanceAccess: true },
        viewport: "desktop",
        entryVisibleInViewport: true,
      }),
      true,
    );
  });

  it("supports procurement scope pills, 2-layer presets, and welfare/project-worker cost categories", () => {
    // 1. New cost categories exist and map naturally to item kinds
    assert.ok(APPROVAL_COST_CATEGORY_CODES.includes("WELFARE_EVENT"));
    assert.ok(APPROVAL_COST_CATEGORY_CODES.includes("PROJECT_WORKER_SUPPORT"));
    assert.ok(APPROVAL_COST_CATEGORY_LABELS.WELFARE_EVENT.includes("sinh nhật"));
    assert.ok(APPROVAL_COST_CATEGORY_LABELS.PROJECT_WORKER_SUPPORT.includes("NLĐ"));

    assert.equal(defaultItemKindForCostCategory("IT_HARDWARE"), "PHYSICAL_ASSET");
    assert.equal(defaultItemKindForCostCategory("SOFTWARE_LICENSE"), "INTANGIBLE_ASSET");
    assert.equal(defaultItemKindForCostCategory("WELFARE_EVENT"), "CONSUMABLE_OR_SERVICE");
    assert.equal(
      defaultItemKindForCostCategory("PROJECT_WORKER_SUPPORT"),
      "CONSUMABLE_OR_SERVICE",
    );
    assert.equal(defaultItemKindForCostCategory("UNIFORM_PPE"), "CONSUMABLE_OR_SERVICE");
    assert.ok(PROCUREMENT_ITEM_KIND_LABELS.CONSUMABLE_OR_SERVICE.includes("không nhập kho"));

    // 2. Soft-standard item presets include PC, cleanroom coat, birthday welfare
    const pcPreset = PROCUREMENT_STANDARD_ITEM_PRESETS.find((p) => p.id === "pc_desktop");
    const cleanroomPreset = PROCUREMENT_STANDARD_ITEM_PRESETS.find(
      (p) => p.id === "cleanroom_coat",
    );
    const birthdayPreset = PROCUREMENT_STANDARD_ITEM_PRESETS.find(
      (p) => p.id === "birthday_welfare",
    );
    assert.ok(pcPreset && pcPreset.cost_category_code === "IT_HARDWARE" && pcPreset.item_kind === "PHYSICAL_ASSET");
    assert.ok(
      cleanroomPreset &&
        cleanroomPreset.cost_category_code === "PROJECT_WORKER_SUPPORT" &&
        cleanroomPreset.item_kind === "CONSUMABLE_OR_SERVICE",
    );
    assert.ok(
      birthdayPreset &&
        birthdayPreset.cost_category_code === "WELFARE_EVENT" &&
        birthdayPreset.item_kind === "CONSUMABLE_OR_SERVICE",
    );

    // 3. Scope summary resolution (BRANCH_HO / PROJECT / PERSONAL)
    assert.deepEqual(
      resolveProcurementScopeSummary({
        project_id: "prj_compal",
        project_name: "Compal Vĩnh Phúc",
        form_data: { procurement_scope: "PROJECT" },
      }),
      {
        scope: "PROJECT",
        scopeLabel: "Dự án",
        targetLabel: "Compal Vĩnh Phúc",
        beneficiaryPersonId: null,
        beneficiaryName: null,
      },
    );
    assert.deepEqual(
      resolveProcurementScopeSummary({
        project_id: null,
        form_data: {
          procurement_scope: "PERSONAL",
          beneficiary_person_id: "88888888-8888-4888-8888-888888888881",
          beneficiary_name: "Nguyễn Văn A",
        },
      }),
      {
        scope: "PERSONAL",
        scopeLabel: "Cá nhân nhân viên",
        targetLabel: "Nguyễn Văn A",
        beneficiaryPersonId: "88888888-8888-4888-8888-888888888881",
        beneficiaryName: "Nguyễn Văn A",
      },
    );

    // 4. ApprovalCreateDialog renders 3 scope pills + preset combobox + searchable project picker
    const tpl = {
      template_id: "tpl-proc",
      template_code: "PROCUREMENT_EXPENSE",
      name: "Mua sắm & Chi tiêu",
      description: null,
      category: "FINANCE_SPENDING",
      is_spending_flow: true,
      requires_bod_approval: true,
      supports_settlement: true,
      supports_project_scope: true,
      is_active: true,
      published_version: null,
      draft_version_count: 0,
      updated_at: "2026-12-23T00:00:00Z",
    };
    const projectScopeHtml = renderToStaticMarkup(
      React.createElement(ApprovalCreateDialog, {
        open: true,
        onOpenChange: () => {},
        templates: [tpl],
        editingRequest: {
          request_id: "99999999-9999-4999-8999-999999999901",
          request_code: "DX-2026-000101",
          template_id: "tpl-proc",
          template_code: "PROCUREMENT_EXPENSE",
          template_name: "Mua sắm & Chi tiêu",
          workflow_version_id: null,
          status: "DRAFT",
          title: "Mua áo phòng sạch dự phòng cho NLĐ Compal",
          summary: null,
          requester_app_user_id: null,
          requester_name: null,
          requester_code: null,
          department_id: null,
          department_name: null,
          project_id: "prj_compal",
          project_name: "Compal Vĩnh Phúc",
          amount_vnd: "1500000",
          disbursed_amount_vnd: null,
          settled_amount_vnd: null,
          settlement_delta_vnd: null,
          settlement_mode: "RECEIPT_SETTLEMENT",
          early_close_on_disburse: false,
          parent_request_id: null,
          batch_submission_id: null,
          period_id: null,
          compensation_amount_vnd: null,
          current_iteration: 1,
          current_node_key: null,
          current_node_title: null,
          current_node_type: null,
          blueprint_snapshot: [],
          form_data: {
            procurement_scope: "PROJECT",
            items: [
              {
                name: "Áo phòng sạch dự phòng NLĐ",
                quantity: 10,
                unit_price_vnd: 150000,
                item_kind: "CONSUMABLE_OR_SERVICE",
                cost_category_code: "PROJECT_WORKER_SUPPORT",
              },
            ],
          },
          version: 1,
          submitted_at: null,
          completed_at: null,
          created_at: "2026-12-23T00:00:00Z",
          updated_at: "2026-12-23T00:00:00Z",
        },
        initialBranchesForTest: [
          {
            branch_id: "77777777-7777-4777-8777-777777777771",
            branch_code: "HO",
            display_name: "Trụ sở chính HO",
            branch_kind: "HO",
            active: true,
          },
        ],
        initialProjectsForTest: [
          {
            project_id: "prj_compal",
            display_name: "Compal Vĩnh Phúc",
            branch_id: "77777777-7777-4777-8777-777777777771",
          },
        ],
        onCompleted: () => {},
      }),
    );
    assert.ok(projectScopeHtml.includes('data-testid="approval-procurement-scope-group"'));
    assert.ok(projectScopeHtml.includes('data-testid="procurement-scope-BRANCH_HO"'));
    assert.ok(projectScopeHtml.includes('data-testid="procurement-scope-PROJECT"'));
    assert.ok(projectScopeHtml.includes('data-testid="procurement-scope-PERSONAL"'));
    assert.ok(projectScopeHtml.includes('data-testid="approval-create-project-combobox"'));
    assert.ok(projectScopeHtml.includes('data-testid="proc-preset-0"'));
    assert.ok(projectScopeHtml.includes("Phúc lợi, sinh nhật, sự kiện"));
    assert.ok(projectScopeHtml.includes("Vật tư hỗ trợ NLĐ"));

    // 5. Detail drawer displays Phạm vi mua sắm clearly
    const drawerHtml = renderToStaticMarkup(
      React.createElement(ApprovalDynamicDetailDrawer, {
        requestId: "99999999-9999-4999-8999-999999999902",
        open: true,
        onOpenChange: () => {},
        onMutated: () => {},
        initialDetail: {
          request: {
            request_id: "99999999-9999-4999-8999-999999999902",
            request_code: "DX-2026-000102",
            template_id: "tpl-proc",
            template_code: "PROCUREMENT_EXPENSE",
            template_name: "Mua sắm & Chi tiêu",
            workflow_version_id: null,
            status: "IN_PROGRESS",
            title: "Mua PC cho nhân viên mới",
            summary: null,
            requester_app_user_id: null,
            requester_name: "Nguyễn Đức Thuận",
            requester_code: "HRP0001",
            department_id: null,
            department_name: null,
            project_id: null,
            project_name: null,
            amount_vnd: "12000000",
            disbursed_amount_vnd: null,
            settled_amount_vnd: null,
            settlement_delta_vnd: null,
            settlement_mode: "RECEIPT_SETTLEMENT",
            early_close_on_disburse: false,
            parent_request_id: null,
            batch_submission_id: null,
            period_id: null,
            compensation_amount_vnd: null,
            current_iteration: 1,
            current_node_key: null,
            current_node_title: null,
            current_node_type: null,
            blueprint_snapshot: [],
            form_data: {
              procurement_scope: "PERSONAL",
              beneficiary_person_id: "88888888-8888-4888-8888-888888888881",
              beneficiary_name: "Trần Thị Minh",
              items: [],
            },
            version: 1,
            submitted_at: "2026-12-23T00:00:00Z",
            completed_at: null,
            created_at: "2026-12-23T00:00:00Z",
            updated_at: "2026-12-23T00:00:00Z",
          },
          iterations: [],
          tasks: [],
          attachments: [],
          events: [],
          child_requests: [],
          my_pending_task: null,
          allowed_actions: [],
        },
      }),
    );
    assert.ok(drawerHtml.includes('data-testid="approval-detail-procurement-scope"'));
    assert.ok(drawerHtml.includes("Cá nhân nhân viên"));
    assert.ok(drawerHtml.includes("Trần Thị Minh"));
  });
});
