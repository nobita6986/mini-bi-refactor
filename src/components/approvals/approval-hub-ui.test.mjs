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
export const ArrowLeftRight = makeIcon("ArrowLeftRight");
export const ArrowRight = makeIcon("ArrowRight");
export const Banknote = makeIcon("Banknote");
export const BarChart3 = makeIcon("BarChart3");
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
export const ClipboardCheck = makeIcon("ClipboardCheck");
export const ClipboardList = makeIcon("ClipboardList");
export const Clock = makeIcon("Clock");
export const Copy = makeIcon("Copy");
export const ExternalLink = makeIcon("ExternalLink");
export const Factory = makeIcon("Factory");
export const FileCheck2 = makeIcon("FileCheck2");
export const FileDiff = makeIcon("FileDiff");
export const FileSpreadsheet = makeIcon("FileSpreadsheet");
export const FileWarning = makeIcon("FileWarning");
export const GitCompareArrows = makeIcon("GitCompareArrows");
export const GitMerge = makeIcon("GitMerge");
export const HeartHandshake = makeIcon("HeartHandshake");
export const History = makeIcon("History");
export const KeyRound = makeIcon("KeyRound");
export const LayoutDashboard = makeIcon("LayoutDashboard");
export const LayoutGrid = makeIcon("LayoutGrid");
export const LayoutTemplate = makeIcon("LayoutTemplate");
export const ListChecks = makeIcon("ListChecks");
export const Lock = makeIcon("Lock");
export const MapPin = makeIcon("MapPin");
export const MessageSquare = makeIcon("MessageSquare");
export const MessageSquarePlus = makeIcon("MessageSquarePlus");
export const MessageSquareWarning = makeIcon("MessageSquareWarning");
export const MessagesSquare = makeIcon("MessagesSquare");
export const Network = makeIcon("Network");
export const Newspaper = makeIcon("Newspaper");
export const NotebookPen = makeIcon("NotebookPen");
export const Palette = makeIcon("Palette");
export const PenLine = makeIcon("PenLine");
export const Phone = makeIcon("Phone");
export const PhoneCall = makeIcon("PhoneCall");
export const Pin = makeIcon("Pin");
export const PinOff = makeIcon("PinOff");
export const Plus = makeIcon("Plus");
export const Receipt = makeIcon("Receipt");
export const RefreshCw = makeIcon("RefreshCw");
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
const {
  buildApprovalHubPageHref,
  buildApprovalInboxApiUrl,
  buildQuickActionRequest,
  collectProjectFilterOptions,
  extractMetaDisplayRows,
  formatApprovalAmountVnd,
  parseApprovalHubTabParam,
  resolveApprovalStatusTone,
  resolveAvailableQuickActions,
} = await import("@/components/approvals/approval-hub-ui-model");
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

    // 3. SALARY_ADVANCE (reject requires note; empty quick_actions blocks inline action)
    const salItem = makeSampleItem({
      source_kind: "SALARY_ADVANCE",
      source_id: "33333333-3333-4333-8333-333333333333",
      version: 5,
      amount_vnd: "2000000",
    });
    assert.equal(buildQuickActionRequest(salItem, "REJECT", "   ", "idem-3").ok, false);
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
    assert.equal(navEntry.label, "Phê duyệt");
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
