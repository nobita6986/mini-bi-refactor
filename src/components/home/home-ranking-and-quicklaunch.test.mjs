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
export function usePathname() { return "/"; }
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
export const ArrowLeft = makeIcon("ArrowLeft");
export const ArrowRight = makeIcon("ArrowRight");
export const Banknote = makeIcon("Banknote");
export const BarChart3 = makeIcon("BarChart3");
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
export const X = makeIcon("X");`,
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
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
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

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const {
  computeQuickLaunchDecayedScore,
  rankHomeCards,
  recordQuickLaunchVisit,
  resolveQuickLaunchSlots,
  splitRankedCardsForDesktop,
} = await import("@/lib/home/home-contract");
const {
  HOME_QUICK_LAUNCH_MAX_PINS,
  HOME_QUICK_LAUNCH_MAX_SLOTS,
  buildQuickLaunchStorageKey,
  filterZeroLeakEntries,
  parseQuickLaunchStoredState,
  toggleQuickLaunchPin,
} = await import("@/components/home/smart-quick-launch");
const { OverviewModeSwitcher } = await import("@/components/home/overview-mode-switcher");
const { HomeWorkspace } = await import("@/components/home/home-workspace");

const FORBIDDEN_STRINGS = [
  "Tầng 1",
  "Tầng 2",
  "Tầng 3",
  "(DNC)",
  "QUEUED",
  "(ASSIGNED)",
  "(OPEN)",
  "(PENDING_REVIEW)",
  "Hẹn ra cổng",
  "/finance/opening-balance",
  "/crm/re-engagement",
];

function assertNoForbiddenStrings(text, contextLabel) {
  for (const token of FORBIDDEN_STRINGS) {
    assert.equal(
      text.includes(token),
      false,
      `Forbidden string ${JSON.stringify(token)} found in ${contextLabel}`,
    );
  }
}

function makeCapabilities(overrides = {}) {
  return {
    has_recruitment_reporting_scope: false,
    recruitment_reporting_audience: null,
    is_full_admin: false,
    is_bod: false,
    can_operate_crm: false,
    can_manage_crm: false,
    can_view_crm_bod_analytics: false,
    can_direct_entry: false,
    is_project_manager: false,
    is_project_accountant: false,
    can_approve_leave_and_explanations: false,
    can_review_work_reports: false,
    can_view_attendance_report: false,
    can_view_leave_admin: false,
    can_view_vendor_finance: false,
    can_record_vendor_finance: false,
    can_reconcile_vendor_finance: false,
    can_view_bod_0pii: false,
    can_view_admin: false,
    has_work_report_obligations: false,
    can_access_leave: true,
    allowed_worker_tabs: [],
    ...overrides,
  };
}

function makeBaseSummary(overrides = {}) {
  return {
    generated_at: "2026-12-10T10:00:00.000Z",
    today_vn: "2026-12-10",
    actor: {
      app_user_id: "22222222-2222-4222-8222-222222222222",
      display_name: "Nguyễn Minh Anh",
      person_id: "33333333-3333-4333-8333-333333333333",
      recruiter_id: null,
      employee_code: "hrp-2026-000101",
    },
    capabilities: makeCapabilities(),
    cards_status: {
      profile_banner: "ok",
      card_crm_operate: "disabled",
      card_crm_manage: "disabled",
      card_recruit_ops: "disabled",
      card_manager_people: "disabled",
      card_attendance_self: "ok",
      card_partner_finance: "disabled",
      card_admin: "disabled",
      card_bod_0pii: "disabled",
    },
    profile_banner: {
      profile_state: "LINKED",
      read_only: true,
      href: "/profile",
      missing_fields: ["phone", "job_title"],
      missing_count: 2,
      is_complete: false,
      person_id: "33333333-3333-4333-8333-333333333333",
      employee_code: "hrp-2026-000101",
      job_title: "Chuyên viên",
    },
    card_crm_operate: null,
    card_crm_manage: null,
    card_recruit_ops: null,
    card_manager_people: null,
    card_attendance_self: {
      today_vn: "2026-12-10",
      today_checkin: {
        checked_in: true,
        checkin_count: 1,
        first_checkin_at: "2026-12-10T01:15:00Z",
        last_checkin_at: "2026-12-10T01:15:00Z",
      },
      month_attendance: {
        year_month: "2026-12",
        checked_in_days: 9,
        total_checkins: 18,
        approved_leave_days_units: 2,
        approved_explanations_count: 0,
      },
      leave: {
        profile_configured: true,
        employment_status: "OFFICIAL",
        available_units: 15,
        reserved_units: 0,
        pending_requests_count: 0,
        carry_over_units: 0,
        carry_over_expires_after_date: null,
      },
      my_explanations: {
        pending_count: 0,
        today_eligible_missing_or_late_count: 0,
      },
      my_work_reports: {
        has_obligations: false,
        active_count: 0,
        overdue_count: 0,
        rejected_count: 0,
        items: [],
      },
      bulletins: {
        unread_count: 1,
        items: [
          {
            bulletin_id: "b1111111-1111-4111-8111-111111111111",
            title: "Thông báo lịch làm việc tháng 12",
            category: "GENERAL",
            is_pinned: true,
            is_unread: true,
            published_at: "2026-12-10T02:00:00Z",
          },
        ],
      },
    },
    card_partner_finance: null,
    card_admin: null,
    card_bod_0pii: null,
    ...overrides,
  };
}

describe("SmartQuickLaunch & Zero-Leak RBAC", () => {
  it("enforces max 5 slots, max 2 pins, 14-day half-life decay, 30s dedupe & actor scope key", () => {
    const caps = makeCapabilities({
      can_operate_crm: true,
      can_direct_entry: true,
      is_project_manager: true,
      can_access_leave: true,
    });
    const allowedEntries = filterZeroLeakEntries(caps);
    const allowedIds = new Set(allowedEntries.map((e) => e.id));

    assert.equal(HOME_QUICK_LAUNCH_MAX_SLOTS, 5);
    assert.equal(HOME_QUICK_LAUNCH_MAX_PINS, 2);

    // Pin up to 2 items max; 3rd pin is ignored
    let pinned = [];
    pinned = toggleQuickLaunchPin(pinned, "crm-leads", allowedIds);
    pinned = toggleQuickLaunchPin(pinned, "direct-entry", allowedIds);
    pinned = toggleQuickLaunchPin(pinned, "crm-inbox", allowedIds);
    assert.deepEqual(pinned, ["crm-leads", "direct-entry"]);

    // Unpin 1, then pin another
    pinned = toggleQuickLaunchPin(pinned, "crm-leads", allowedIds);
    pinned = toggleQuickLaunchPin(pinned, "crm-inbox", allowedIds);
    assert.deepEqual(pinned, ["direct-entry", "crm-inbox"]);

    // 30s dedupe & 14-day half-life
    const t0 = Date.UTC(2026, 11, 1, 8, 0, 0);
    let usage = recordQuickLaunchVisit({}, "salary-advances", t0);
    assert.equal(usage["salary-advances"].s, 1);
    const deduped = recordQuickLaunchVisit(usage, "salary-advances", t0 + 15_000);
    assert.equal(deduped, usage);

    const halfLifeLater = computeQuickLaunchDecayedScore(1, 14 * 86_400_000, 14);
    assert.ok(Math.abs(halfLifeLater - 0.5) < 0.0001);

    usage = recordQuickLaunchVisit(usage, "salary-advances", t0 + 14 * 86_400_000);
    assert.ok(Math.abs(usage["salary-advances"].s - 1.5) < 0.001);

    const slots = resolveQuickLaunchSlots({
      allowedEntries,
      activeCardIds: ["card_crm_operate", "card_recruit_ops"],
      pinnedIds: pinned,
      usageMap: usage,
      nowMs: t0 + 14 * 86_400_000,
      maxSlots: HOME_QUICK_LAUNCH_MAX_SLOTS,
    });
    assert.equal(slots.length, 5);
    assert.equal(slots[0].entryId, "direct-entry");
    assert.equal(slots[0].pinned, true);
    assert.equal(slots[1].entryId, "crm-inbox");
    assert.equal(slots[1].pinned, true);
    assert.equal(slots[2].entryId, "salary-advances");
    assert.equal(slots[2].source, "recent");

    // Actor-scoped storage key isolation without leaking raw UUID
    const keyA = buildQuickLaunchStorageKey("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    const keyB = buildQuickLaunchStorageKey("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
    assert.notEqual(keyA, keyB);
    assert.equal(keyA.includes("aaaaaaaa"), false);

    // Invalid JSON in localStorage safely falls back
    assert.deepEqual(parseQuickLaunchStoredState("{broken-json"), {
      pinnedIds: [],
      usageMap: {},
    });
  });

  it("drops revoked permissions & forbids retired routes in Zero-Leak filter", () => {
    const serverEntriesWithForbidden = [
      { id: "dashboard", label: "Tổng quan", path: "/" },
      { id: "crm-today", label: "Hôm nay", path: "/crm" },
      { id: "crm-re-engagement", label: "Tái CS", path: "/crm/re-engagement" },
      { id: "opening-balance", label: "Số dư đầu kỳ", path: "/finance/opening-balance" },
      { id: "crm-leads", label: "Hồ sơ & CS", path: "/crm/leads" },
      { id: "crm-management", label: "Quản lý CRM", path: "/crm/management" },
      { id: "bulletins", label: "Bản tin", path: "/bulletins" },
    ];

    const revokedCaps = makeCapabilities({
      can_operate_crm: false,
      can_manage_crm: false,
      can_access_leave: true,
    });

    const filtered = filterZeroLeakEntries(revokedCaps, serverEntriesWithForbidden);
    assert.deepEqual(
      filtered.map((e) => e.id),
      ["bulletins"],
    );

    const slots = resolveQuickLaunchSlots({
      allowedEntries: filtered,
      activeCardIds: ["card_attendance_self"],
      pinnedIds: ["crm-leads", "crm-management"],
      usageMap: { "crm-leads": { s: 10, t: Date.now() } },
      maxSlots: HOME_QUICK_LAUNCH_MAX_SLOTS,
    });
    assert.deepEqual(
      slots.map((s) => s.entryId),
      ["bulletins"],
    );
  });
});

describe("HomeWorkspace 8+1 Cards, Ranking & Hygiene", () => {
  it("renders OverviewModeSwitcher cleanly for reporting vs non-reporting users", () => {
    const htmlWithDashboard = renderToStaticMarkup(
      React.createElement(OverviewModeSwitcher, {
        activeMode: "home",
        canViewDashboard: true,
      }),
    );
    assert.ok(htmlWithDashboard.includes("Không gian của tôi"));
    assert.ok(htmlWithDashboard.includes("Báo cáo chuyên sâu"));
    assert.ok(htmlWithDashboard.includes('href="/dashboard"'));

    const htmlWithoutDashboard = renderToStaticMarkup(
      React.createElement(OverviewModeSwitcher, {
        activeMode: "home",
        canViewDashboard: false,
      }),
    );
    assert.equal(htmlWithoutDashboard, "");
  });

  it("renders Office Employee (0 business cards) in balanced 2-column layout with read-only Card 0", () => {
    const office = makeBaseSummary();
    const ranked = rankHomeCards(office);
    const cols = splitRankedCardsForDesktop(ranked);
    assert.equal(cols.isOfficePersonalOnly, true);

    const html = renderToStaticMarkup(
      React.createElement(HomeWorkspace, { initialSummary: office }),
    );
    assert.ok(html.includes('data-testid="home-office-layout"'));
    assert.ok(html.includes("Chế độ chỉ đọc — liên hệ Quản trị viên để cập nhật"));
    assert.ok(html.includes("Hồ sơ còn thiếu 2 mục (Số điện thoại, Bio)."));
    assert.ok(html.includes('href="/profile"'));
    assert.ok(html.includes("Xem hồ sơ"));
    assert.ok(html.includes('title="Nhấn để chỉnh sửa Bio cá nhân"'));
    assert.ok(html.includes("Chuyên viên"));
    assert.equal(html.includes("Ngày 10/12/2026"), false);
    assert.equal(html.includes("Báo cáo chuyên sâu"), false);
    assertNoForbiddenStrings(html, "office-employee");

    // Editable incomplete profile -> hides Chỉ đọc, shows Cập nhật hồ sơ + "+ Thêm Bio cá nhân…"
    const editableIncomplete = makeBaseSummary({
      profile_banner: {
        profile_state: "LINKED",
        read_only: false,
        href: "/profile",
        missing_fields: ["phone", "job_title"],
        missing_count: 2,
        is_complete: false,
        person_id: "33333333-3333-4333-8333-333333333333",
        employee_code: "hrp-2026-000101",
        job_title: null,
      },
    });
    const editableHtml = renderToStaticMarkup(
      React.createElement(HomeWorkspace, { initialSummary: editableIncomplete }),
    );
    assert.ok(editableHtml.includes('data-testid="home-card-profile-banner"'));
    assert.ok(
      editableHtml.includes(
        "Hồ sơ còn thiếu 2 mục (Số điện thoại, Bio). Cập nhật để hoàn tất hồ sơ cá nhân.",
      ),
    );
    assert.ok(editableHtml.includes("Cập nhật hồ sơ"));
    assert.ok(editableHtml.includes("+ Thêm Bio cá nhân…"));
    assert.equal(editableHtml.includes("Chỉ đọc"), false);

    // Complete profile -> ProfileBannerCard auto-hides, Bio shown in heroSub
    const completeProfile = makeBaseSummary({
      profile_banner: {
        profile_state: "LINKED",
        read_only: false,
        href: "/profile",
        missing_fields: [],
        missing_count: 0,
        is_complete: true,
        person_id: "33333333-3333-4333-8333-333333333333",
        employee_code: "hrp-2026-000101",
        job_title: "Tổng tư lệnh hạm đội diệt mồi",
      },
    });
    const completeHtml = renderToStaticMarkup(
      React.createElement(HomeWorkspace, { initialSummary: completeProfile }),
    );
    assert.equal(completeHtml.includes('data-testid="home-card-profile-banner"'), false);
    assert.ok(completeHtml.includes("Tổng tư lệnh hạm đội diệt mồi"));
    assert.ok(completeHtml.includes('title="Nhấn để chỉnh sửa Bio cá nhân"'));
  });

  it("enforces CRM_AGENT MINE-only Card 1 with protection & stop_care_proposed badges and zero pool", () => {
    const crmAgentSummary = makeBaseSummary({
      capabilities: makeCapabilities({
        has_recruitment_reporting_scope: true,
        recruitment_reporting_audience: "own",
        can_operate_crm: true,
        can_manage_crm: false,
        can_direct_entry: true,
      }),
      cards_status: {
        profile_banner: "ok",
        card_crm_operate: "ok",
        card_crm_manage: "disabled",
        card_recruit_ops: "ok",
        card_manager_people: "disabled",
        card_attendance_self: "ok",
        card_partner_finance: "disabled",
        card_admin: "disabled",
        card_bod_0pii: "disabled",
      },
      card_crm_operate: {
        scope_mode: "MINE",
        overdue_count: 1,
        due_today_count: 2,
        today_appointments_count: 1,
        sla_breached_count: 1,
        total_active_count: 4,
        items: [
          {
            care_cycle_id: "c1",
            contact_id: "ct1",
            full_name: "Trần Văn Bình",
            primary_phone: "0912345678",
            stage: "CONTACTING",
            latest_source_channel: "OFFBOARDING",
            assignment_origin: "OFFBOARDING_PROTECTED",
            protection_kind: "OFFBOARDING",
            protection_expires_at: "2026-12-17T00:00:00Z",
            stop_care_proposed: true,
            stop_care_proposed_at: "2026-12-10T08:00:00Z",
            last_contact_at: "2026-12-09T09:00:00Z",
            next_action_due_at: "2026-12-10T09:00:00Z",
            has_new_inbound_touch: true,
            target_project_id: "p1",
            target_project_name: "Dự án Bắc Ninh",
            version: 1,
          },
          {
            care_cycle_id: "c2",
            contact_id: "ct2",
            full_name: "Lê Thị Hoa",
            primary_phone: "0987654321",
            stage: "NEW",
            latest_source_channel: "WEB_PORTAL",
            assignment_origin: "WEB_PROTECTED",
            protection_kind: "WEB",
            protection_expires_at: "2026-12-13T00:00:00Z",
            stop_care_proposed: false,
            stop_care_proposed_at: null,
            last_contact_at: null,
            next_action_due_at: null,
            has_new_inbound_touch: false,
            target_project_id: "p1",
            target_project_name: "Dự án Bắc Ninh",
            version: 1,
          },
        ],
        inbox_items: [
          {
            conversation_id: "conv1",
            channel_kind: "ZALO_OA",
            external_display_name: "Zalo User",
            contact_full_name: null,
            primary_phone: "09****1234",
            sla_breached: true,
            unread_count: 2,
            waiting_agent_reply_since: "2026-12-10T08:00:00Z",
            last_message_preview: "Em muốn hỏi việc làm ạ",
            last_message_at: "2026-12-10T08:00:00Z",
            care_cycle_id: null,
          },
        ],
        managed_project_appointments: [],
      },
      card_recruit_ops: {
        is_project_manager: false,
        my_hired_week_count: 3,
        my_hired_month_count: 11,
        pending_confirmation_count: 0,
        cccd_needs_review_count: 0,
        open_posts_count: 2,
        my_open_posts_count: 0,
        transfer_unread_count: 0,
        pending_items: [],
        qlda_salary_advance_attention: null,
        worker_attendance_anomalies: null,
      },
    });

    const html = renderToStaticMarkup(
      React.createElement(HomeWorkspace, {
        initialSummary: crmAgentSummary,
        initialFocus: "crm",
      }),
    );

    assert.ok(html.includes("Hồ sơ &amp; hội thoại của tôi") || html.includes("Hồ sơ & hội thoại của tôi"));
    assert.ok(html.includes("Bảo hộ NLĐ nghỉ"));
    assert.ok(html.includes("Bảo hộ đơn Web"));
    assert.ok(html.includes("Đề xuất ngừng chăm sóc"));
    assert.ok(html.includes("homeCardFocused"));
    assert.equal(html.includes("Kho chờ"), false);
    assert.equal(html.includes("Tự nhận việc"), false);
    assertNoForbiddenStrings(html, "crm-agent");
  });

  it("caps Card 4 hot lists to max 4 items and links to /leave, /admin/attendance, /work-reports", () => {
    const manyLeaves = Array.from({ length: 6 }, (_, idx) => ({
      request_id: `lr-${idx}`,
      employee_name: `Nhân viên ${idx + 1}`,
      employee_code: `hrp-2026-00001${idx}`,
      requested_units: 2,
      pay_treatment: "PAID",
      start_date: "2026-12-12",
      end_date: "2026-12-12",
      submitted_at: "2026-12-10T08:00:00Z",
      row_version: 1,
    }));

    const managerSummary = makeBaseSummary({
      capabilities: makeCapabilities({
        can_approve_leave_and_explanations: true,
        can_review_work_reports: true,
        can_view_attendance_report: true,
      }),
      cards_status: {
        profile_banner: "ok",
        card_crm_operate: "disabled",
        card_crm_manage: "disabled",
        card_recruit_ops: "disabled",
        card_manager_people: "ok",
        card_attendance_self: "ok",
        card_partner_finance: "disabled",
        card_admin: "disabled",
        card_bod_0pii: "disabled",
      },
      card_manager_people: {
        can_approve_leave: true,
        can_approve_explanations: true,
        can_review_work_reports: true,
        can_view_attendance_report: true,
        can_view_leave_admin: false,
        leave_pending_count: 6,
        leave_pending_items: manyLeaves,
        explanation_pending_count: 1,
        explanation_pending_items: [],
        work_report_pending_count: 1,
        work_report_pending_items: [],
        today_attendance: {
          business_date: "2026-12-10",
          scope_kind: "CONTEXT_TEAM",
          checked_in_employees_count: 8,
          total_checkins_count: 8,
          approved_leave_today_count: 1,
          pending_leave_today_count: 1,
          preview_items: [],
        },
      },
    });

    const html = renderToStaticMarkup(
      React.createElement(HomeWorkspace, { initialSummary: managerSummary }),
    );
    const leaveRowMatches = html.match(/data-testid="manager-leave-row"/g) ?? [];
    assert.equal(leaveRowMatches.length, 4);
    assert.ok(html.includes('href="/leave?tab=approvals"'));
    assert.ok(html.includes('href="/admin/attendance"'));
    assertNoForbiddenStrings(html, "manager-people");
  });

  it("elevates card_recruit_ops to P0 urgent (never quiet) when QLDA has crm_pending_handoffs and renders 1-click Tiếp nhận with advisor_recruiter_id", () => {
    const qldaSummary = makeBaseSummary({
      capabilities: makeCapabilities({
        can_direct_entry: true,
        is_project_manager: true,
      }),
      cards_status: {
        profile_banner: "ok",
        card_crm_operate: "disabled",
        card_crm_manage: "disabled",
        card_recruit_ops: "ok",
        card_manager_people: "disabled",
        card_attendance_self: "ok",
        card_partner_finance: "disabled",
        card_admin: "disabled",
        card_bod_0pii: "disabled",
      },
      card_recruit_ops: {
        is_project_manager: true,
        my_hired_week_count: 0,
        my_hired_month_count: 0,
        pending_confirmation_count: 0,
        cccd_needs_review_count: 0,
        open_posts_count: 0,
        my_open_posts_count: 0,
        transfer_unread_count: 0,
        pending_items: [],
        qlda_salary_advance_attention: null,
        worker_attendance_anomalies: null,
        crm_pending_handoffs: {
          total_count: 1,
          items: [
            {
              conversion_id: "11111111-1111-4111-8111-111111111111",
              care_cycle_id: "22222222-2222-4222-8222-222222222222",
              worker_id: "33333333-3333-4333-8333-333333333333",
              worker_code: "NLD-0002947",
              full_name: "Chu Hải Thuận",
              phone: "0868282626",
              target_project_id: "prj-coasia",
              target_project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
              advisor_app_user_id: "44444444-4444-4444-8444-444444444444",
              advisor_display_name: "Nguyễn Kim Tú",
              advisor_recruiter_id: "55555555-5555-4555-8555-555555555555",
              handoff_note: "Đi làm sáng mai",
              created_at: "2026-12-11T03:07:00.000Z",
            },
          ],
        },
      },
    });

    const ranked = rankHomeCards(qldaSummary);
    const recruitRanked = ranked.find((c) => c.id === "card_recruit_ops");
    assert.ok(recruitRanked);
    assert.equal(recruitRanked.tier, "P0");
    assert.equal(recruitRanked.quiet, false);
    assert.ok(recruitRanked.urgentCount >= 1);

    const html = renderToStaticMarkup(
      React.createElement(HomeWorkspace, { initialSummary: qldaSummary }),
    );
    assert.match(html, /Chờ tiếp nhận CRM/);
    assert.match(html, /data-testid="home-recruit-crm-handoff-row"/);
    assert.match(html, /Chu Hải Thuận/);
    assert.match(html, /Nguyễn Kim Tú/);
    assert.match(
      html,
      /href="\/direct-entry\?worker_id=33333333-3333-4333-8333-333333333333&amp;project_id=prj-coasia&amp;recruiter_id=55555555-5555-4555-8555-555555555555"/,
    );
    assert.match(html, /href="\/direct-entry\/workers\?tab=crm-handoff"/);
    assertNoForbiddenStrings(html, "qlda-crm-handoff");
  });

  it("renders BoD 0-PII card with zero PII leaks, plus degraded & unavailable states", () => {
    const bodSummary = makeBaseSummary({
      capabilities: makeCapabilities({
        has_recruitment_reporting_scope: true,
        recruitment_reporting_audience: "all",
        is_bod: true,
        can_view_bod_0pii: true,
        can_view_crm_bod_analytics: true,
        can_view_vendor_finance: true,
      }),
      cards_status: {
        profile_banner: "ok",
        card_crm_operate: "disabled",
        card_crm_manage: "disabled",
        card_recruit_ops: "disabled",
        card_manager_people: "degraded",
        card_attendance_self: "ok",
        card_partner_finance: "disabled",
        card_admin: "disabled",
        card_bod_0pii: "ok",
      },
      card_bod_0pii: {
        strict_zero_pii: true,
        workforce_3_channels: {
          hired_30d_total: 42,
          working_on_count: 180,
          waiting_pending_count: 5,
          off_total_count: 12,
          d7_retention_pct: 91,
          channels: [
            { channel_key: "hrp_direct", hired_30d: 25, working_on: 110 },
            { channel_key: "hrp_ctv", hired_30d: 10, working_on: 45 },
            { channel_key: "vendor", hired_30d: 7, working_on: 25 },
          ],
        },
        crm_30d_and_omnichannel: {
          total_cycles_30d: 120,
          contacted_30d: 98,
          interview_scheduled_30d: 44,
          converted_30d: 24,
          conversion_rate_pct: 20,
          pending_reconcile_count: 3,
          can_edit_dispatch_weights: true,
          omnichannel: {
            total_conversations_30d: 75,
            zalo_conversations_30d: 45,
            facebook_conversations_30d: 30,
            phone_captured_30d: 51,
            sla_breached_open_count: 2,
            avg_first_response_seconds: 180,
          },
        },
        salary_advance_supervisory: {
          read_only: true,
          open_count: 3,
          needs_info_count: 1,
          pending_review_count: 2,
          approved_month_amount_vnd: 12000000,
          reviewed_month_amount_vnd: 8000000,
        },
        vendor_finance_overdue: {
          total_overdue_payable_minor: 25000000,
          overdue_entry_count: 4,
          partners_with_overdue_count: 2,
        },
      },
    });

    const bodHtml = renderToStaticMarkup(
      React.createElement(HomeWorkspace, { initialSummary: bodSummary }),
    );
    assert.ok(bodHtml.includes('data-testid="home-card-bod-0pii"'));
    assert.ok(bodHtml.includes('data-testid="home-degraded-card_manager_people"'));
    assert.equal(/\b0\d{8,10}\b/.test(bodHtml), false, "No phone digits in BoD HTML");
    assert.equal(/\b\d{12}\b/.test(bodHtml), false, "No 12-digit CCCD in BoD HTML");
    assertNoForbiddenStrings(bodHtml, "bod-0pii");

    const unavailableHtml = renderToStaticMarkup(
      React.createElement(HomeWorkspace, {
        initialSummary: null,
        initialErrorCode: "HOME_UNAVAILABLE",
      }),
    );
    assert.ok(unavailableHtml.includes('data-testid="home-unavailable-alert"'));
    assert.ok(unavailableHtml.includes("Tải lại ngay"));
    assertNoForbiddenStrings(unavailableHtml, "unavailable");
  });

  it("enforces Zero-Empty-Column invariant across UAT Case A/B/C and exhaustive P0/P1/P2 role combinations", () => {
    // Empty input
    assert.deepEqual(splitRankedCardsForDesktop([]), {
      main: [],
      side: [],
      quiet: [],
      isOfficePersonalOnly: false,
    });

    // Case A (UAT Đỗ Đức Thuận): card_attendance_self = P0 (29 overdue reports) + card_crm_operate = P2 + card_recruit_ops = P2
    const caseASummary = makeBaseSummary({
      actor: {
        app_user_id: "44444444-4444-4222-8222-222222222222",
        display_name: "Đỗ Đức Thuận",
        person_id: "55555555-5555-4333-8333-333333333333",
        recruiter_id: "66666666-6666-4333-8333-333333333333",
        employee_code: "hrp-2026-000209",
      },
      capabilities: makeCapabilities({
        can_operate_crm: true,
        can_direct_entry: true,
        has_work_report_obligations: true,
      }),
      cards_status: {
        profile_banner: "ok",
        card_crm_operate: "ok",
        card_crm_manage: "disabled",
        card_recruit_ops: "ok",
        card_manager_people: "disabled",
        card_attendance_self: "ok",
        card_partner_finance: "disabled",
        card_admin: "disabled",
        card_bod_0pii: "disabled",
      },
      card_crm_operate: {
        scope_mode: "MINE",
        overdue_count: 0,
        due_today_count: 0,
        today_appointments_count: 0,
        sla_breached_count: 0,
        total_active_count: 0,
        items: [],
        inbox_items: [],
        managed_project_appointments: [],
      },
      card_recruit_ops: {
        is_project_manager: false,
        my_hired_week_count: 0,
        my_hired_month_count: 0,
        pending_confirmation_count: 0,
        cccd_needs_review_count: 0,
        open_posts_count: 0,
        my_open_posts_count: 0,
        transfer_unread_count: 0,
        pending_items: [],
        qlda_salary_advance_attention: null,
        worker_attendance_anomalies: null,
      },
      card_attendance_self: {
        ...makeBaseSummary().card_attendance_self,
        my_work_reports: {
          has_obligations: true,
          active_count: 29,
          overdue_count: 29,
          rejected_count: 0,
          items: [],
        },
        bulletins: { unread_count: 0, items: [] },
      },
    });

    const rankedA = rankHomeCards(caseASummary);
    assert.deepEqual(
      rankedA.map((c) => [c.id, c.tier, c.quiet]),
      [
        ["card_attendance_self", "P0", false],
        ["card_crm_operate", "P2", true],
        ["card_recruit_ops", "P2", true],
      ],
    );
    const colsA = splitRankedCardsForDesktop(rankedA);
    assert.equal(colsA.isOfficePersonalOnly, false);
    assert.deepEqual(
      colsA.main.map((c) => [c.id, c.quiet]),
      [
        ["card_crm_operate", false],
        ["card_recruit_ops", false],
      ],
    );
    assert.deepEqual(
      colsA.side.map((c) => [c.id, c.quiet]),
      [["card_attendance_self", false]],
    );
    assert.equal(colsA.quiet.length, 0);
    // Input must never be mutated
    assert.equal(rankedA[1].quiet, true);
    assert.equal(rankedA[2].quiet, true);

    const htmlA = renderToStaticMarkup(
      React.createElement(HomeWorkspace, { initialSummary: caseASummary }),
    );
    assert.ok(htmlA.includes('data-testid="home-two-column-layout"'));
    assert.ok(htmlA.includes('data-testid="home-main-column"'));
    assert.ok(htmlA.includes('data-testid="home-side-column"'));
    assert.equal(htmlA.includes('data-testid="home-quiet-section"'), false);
    const mainIdx = htmlA.indexOf('data-testid="home-main-column"');
    const sideIdx = htmlA.indexOf('data-testid="home-side-column"');
    const crmIdx = htmlA.indexOf('id="home-card-crm-operate"');
    const recruitIdx = htmlA.indexOf('data-testid="home-card-recruit-ops"');
    const selfIdx = htmlA.indexOf('data-testid="home-card-attendance-self"');
    assert.ok(mainIdx !== -1 && sideIdx !== -1 && mainIdx < sideIdx);
    assert.ok(crmIdx > mainIdx && crmIdx < sideIdx);
    assert.ok(recruitIdx > mainIdx && recruitIdx < sideIdx);
    assert.ok(selfIdx > sideIdx);

    // Case B: All 3 cards (card_crm_operate, card_recruit_ops, card_attendance_self) are P2
    const caseBSummary = makeBaseSummary({
      capabilities: caseASummary.capabilities,
      cards_status: caseASummary.cards_status,
      card_crm_operate: caseASummary.card_crm_operate,
      card_recruit_ops: caseASummary.card_recruit_ops,
      card_attendance_self: {
        ...caseASummary.card_attendance_self,
        my_work_reports: {
          has_obligations: false,
          active_count: 0,
          overdue_count: 0,
          rejected_count: 0,
          items: [],
        },
      },
    });
    const rankedB = rankHomeCards(caseBSummary);
    const colsB = splitRankedCardsForDesktop(rankedB);
    assert.equal(colsB.isOfficePersonalOnly, false);
    assert.deepEqual(
      colsB.main.map((c) => [c.id, c.quiet]),
      [
        ["card_crm_operate", false],
        ["card_recruit_ops", false],
      ],
    );
    assert.deepEqual(
      colsB.side.map((c) => [c.id, c.quiet]),
      [["card_attendance_self", false]],
    );
    assert.equal(colsB.quiet.length, 0);

    // Case C: Office employee only has card_attendance_self at both P0 and P2
    for (const tier of ["P0", "P2"]) {
      const inputCard = {
        id: "card_attendance_self",
        tier,
        priorityScore: tier === "P0" ? 50 : 0,
        urgentCount: tier === "P0" ? 1 : 0,
        activeCount: 0,
        status: "ok",
        quiet: tier === "P2",
      };
      const colsC = splitRankedCardsForDesktop([inputCard]);
      assert.equal(colsC.isOfficePersonalOnly, true);
      assert.equal(colsC.main.length, 1);
      assert.equal(colsC.main[0].quiet, false);
      assert.equal(colsC.side.length, 0);
      assert.equal(colsC.quiet.length, 0);
      assert.equal(inputCard.quiet, tier === "P2");
    }

    // Balanced 2-column & single-column fallback when right rail is empty
    const balancedTwoHtml = renderToStaticMarkup(
      React.createElement(HomeWorkspace, {
        initialSummary: makeBaseSummary({
          cards_status: {
            ...makeBaseSummary().cards_status,
            card_crm_operate: "ok",
            card_recruit_ops: "ok",
            card_attendance_self: "disabled",
          },
          card_crm_operate: caseASummary.card_crm_operate,
          card_recruit_ops: caseASummary.card_recruit_ops,
          card_attendance_self: null,
        }),
      }),
    );
    assert.ok(balancedTwoHtml.includes('data-testid="home-balanced-two-column-layout"'));
    assert.equal(balancedTwoHtml.includes('data-testid="home-two-column-layout"'), false);

    const singleColHtml = renderToStaticMarkup(
      React.createElement(HomeWorkspace, {
        initialSummary: makeBaseSummary({
          cards_status: {
            ...makeBaseSummary().cards_status,
            card_crm_operate: "ok",
            card_attendance_self: "disabled",
          },
          card_crm_operate: caseASummary.card_crm_operate,
          card_attendance_self: null,
        }),
      }),
    );
    assert.ok(singleColHtml.includes('data-testid="home-single-column-layout"'));
    assert.equal(singleColHtml.includes('data-testid="home-two-column-layout"'), false);

    // Exhaustive P0/P1/P2 combinations across all 7 staff role groups & full card matrix
    const STAFF_ROLE_GROUPS = [
      ["card_attendance_self"],
      ["card_recruit_ops", "card_attendance_self"],
      ["card_crm_operate", "card_recruit_ops", "card_attendance_self"],
      ["card_crm_manage", "card_crm_operate", "card_attendance_self"],
      ["card_manager_people", "card_attendance_self"],
      ["card_partner_finance", "card_attendance_self"],
      ["card_admin", "card_manager_people", "card_attendance_self"],
    ];
    const TIERS = ["P0", "P1", "P2"];
    const TIER_ORDER = { P0: 0, P1: 1, P2: 2 };
    const CANONICAL_ORDER = {
      card_bod_0pii: 0,
      card_manager_people: 1,
      card_crm_manage: 2,
      card_crm_operate: 3,
      card_recruit_ops: 4,
      card_partner_finance: 5,
      card_admin: 6,
      card_attendance_self: 7,
    };

    const verifyCols = (rankedCards) => {
      const beforeQuiet = rankedCards.map((c) => c.quiet);
      const cols = splitRankedCardsForDesktop(rankedCards);
      // Caller immutability
      rankedCards.forEach((c, i) => assert.equal(c.quiet, beforeQuiet[i]));
      // Conservation of cards
      assert.equal(cols.main.length + cols.side.length + cols.quiet.length, rankedCards.length);
      if (rankedCards.length > 0) {
        assert.ok(cols.main.length >= 1, "Zero-Empty-Column: main.length must be >= 1");
      }
      const hasTwoColumnContent =
        cols.main.length > 0 && (cols.side.length > 0 || cols.quiet.length > 0);
      if (hasTwoColumnContent) {
        assert.ok(cols.main.length >= 1 && cols.side.length + cols.quiet.length >= 1);
      }
      assert.ok(cols.main.every((c) => c.quiet === false));
      assert.ok(cols.side.every((c) => c.quiet === false));
      assert.ok(cols.quiet.every((c) => c.quiet === true));
    };

    for (const groupCards of STAFF_ROLE_GROUPS) {
      const totalCombos = 3 ** groupCards.length;
      for (let mask = 0; mask < totalCombos; mask++) {
        let tmp = mask;
        const rankedCards = groupCards
          .map((id) => {
            const tier = TIERS[tmp % 3];
            tmp = Math.floor(tmp / 3);
            return {
              id,
              tier,
              priorityScore: tier === "P0" ? 100 : tier === "P1" ? 10 : 0,
              urgentCount: tier === "P0" ? 1 : 0,
              activeCount: tier === "P1" ? 1 : 0,
              status: "ok",
              quiet: tier === "P2",
            };
          })
          .sort((a, b) => {
            const td = TIER_ORDER[a.tier] - TIER_ORDER[b.tier];
            return td !== 0 ? td : CANONICAL_ORDER[a.id] - CANONICAL_ORDER[b.id];
          });
        verifyCols(rankedCards);
      }
    }

    // Full 2 * 4^7 matrix over all 7 non-BoD cards (disabled/P0/P1/P2) x BoD (disabled/P1)
    const NON_BOD_CARDS = [
      "card_manager_people",
      "card_crm_manage",
      "card_crm_operate",
      "card_recruit_ops",
      "card_partner_finance",
      "card_admin",
      "card_attendance_self",
    ];
    for (const hasBod of [false, true]) {
      const total = 4 ** NON_BOD_CARDS.length;
      for (let mask = 0; mask < total; mask++) {
        let tmp = mask;
        const rankedCards = [];
        if (hasBod) {
          rankedCards.push({
            id: "card_bod_0pii",
            tier: "P1",
            priorityScore: 10_000,
            urgentCount: 0,
            activeCount: 1,
            status: "ok",
            quiet: false,
          });
        }
        for (const id of NON_BOD_CARDS) {
          const state = tmp % 4;
          tmp = Math.floor(tmp / 4);
          if (state === 0) continue;
          const tier = TIERS[state - 1];
          rankedCards.push({
            id,
            tier,
            priorityScore: tier === "P0" ? 100 : tier === "P1" ? 10 : 0,
            urgentCount: tier === "P0" ? 1 : 0,
            activeCount: tier === "P1" ? 1 : 0,
            status: "ok",
            quiet: tier === "P2",
          });
        }
        rankedCards.sort((a, b) => {
          if (a.id === "card_bod_0pii" && b.id !== "card_bod_0pii" && b.tier !== "P0") return -1;
          if (b.id === "card_bod_0pii" && a.id !== "card_bod_0pii" && a.tier !== "P0") return 1;
          const td = TIER_ORDER[a.tier] - TIER_ORDER[b.tier];
          if (td !== 0) return td;
          if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
          return CANONICAL_ORDER[a.id] - CANONICAL_ORDER[b.id];
        });
        verifyCols(rankedCards);
      }
    }
  });

  it("keeps all src/components/home/* source files free of forbidden strings", () => {
    const homeFiles = [
      "src/components/home/home-workspace.module.css",
      "src/components/home/overview-mode-switcher.tsx",
      "src/components/home/smart-quick-launch.tsx",
      "src/components/home/home-cards-ops.tsx",
      "src/components/home/home-cards-mgmt.tsx",
      "src/components/home/home-workspace.tsx",
    ];
    for (const rel of homeFiles) {
      const text = readFileSync(path.join(repoRoot, rel), "utf8");
      assertNoForbiddenStrings(text, rel);
    }
  });

  it("surfaces CRM attribution disputes directly on Homepage cards for CRM advisor, QLDA (1-click Đồng ý / Từ chối), and delegated resolver", () => {
    const disputeHomeSummary = makeBaseSummary({
      capabilities: makeCapabilities({
        can_operate_crm: true,
        can_direct_entry: true,
        is_project_manager: true,
        can_resolve_crm_disputes: true,
      }),
      cards_status: {
        profile_banner: "ok",
        card_crm_operate: "ok",
        card_crm_manage: "ok",
        card_recruit_ops: "ok",
        card_manager_people: "disabled",
        card_attendance_self: "disabled",
        card_partner_finance: "disabled",
        card_admin: "disabled",
        card_bod_0pii: "disabled",
      },
      card_crm_operate: {
        scope_mode: "MINE",
        overdue_count: 0,
        due_today_count: 0,
        today_appointments_count: 0,
        sla_breached_count: 0,
        total_active_count: 1,
        mismatch_or_dispute_count: 1,
        items: [],
        inbox_items: [],
        managed_project_appointments: [],
        dispute_attention_items: [
          {
            item_kind: "OPEN_DISPUTE",
            dispute_id: "disp-advisor-1",
            care_cycle_id: "cycle-advisor-1",
            entry_id: "entry-advisor-1",
            worker_code: "NLD-0003180",
            employee_code: "hrp-2026-004917",
            full_name: "Đặng Quốc Khánh",
            project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
            target_project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
            actual_recruiter_name: "Nguyễn Minh Thái",
            qlda_response_status: "PENDING",
            qlda_response_note: null,
            reason: "Em đã hẹn đi làm trực tiếp",
            created_at: "2026-12-11T10:00:00.000Z",
          },
        ],
      },
      card_recruit_ops: {
        is_project_manager: true,
        my_hired_week_count: 1,
        my_hired_month_count: 4,
        pending_confirmation_count: 0,
        cccd_needs_review_count: 0,
        open_posts_count: 1,
        my_open_posts_count: 1,
        transfer_unread_count: 0,
        pending_items: [],
        qlda_salary_advance_attention: null,
        worker_attendance_anomalies: null,
        crm_pending_handoffs: {
          total_count: 0,
          items: [],
          qlda_disputes_count: 1,
          actionable_total_count: 1,
          qlda_disputes: [
            {
              dispute_id: "disp-qlda-1",
              entry_id: "entry-qlda-1",
              care_cycle_id: "cycle-qlda-1",
              worker_id: "wk-qlda-1",
              worker_code: "NLD-0003180",
              employee_code: "hrp-2026-004917",
              full_name: "Đặng Quốc Khánh",
              worker_name: "Đặng Quốc Khánh",
              project_id: "prj-other",
              project_name: "Dự án Đang Ghi",
              target_project_id: "prj-coasia",
              target_project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
              first_work_date: "2026-12-11",
              live_entry_recruiter_name: "Nguyễn Minh Thái",
              claimant_app_user_id: "user-tu",
              claimant_display_name: "Nguyễn Kim Tú",
              reason: "Chăm sóc & bàn giao từ CRM",
              qlda_response_status: "PENDING",
              version: 1,
              created_at: "2026-12-11T10:00:00.000Z",
            },
          ],
        },
      },
      card_crm_manage: {
        resolver_only_mode: true,
        common_pool_queued: 0,
        vendor_queued_available: 0,
        stop_care_proposed_count: 0,
        pending_reconcile_count: 0,
        open_disputes_count: 1,
        inbox_needs_assignment_count: 0,
        inbox_sla_breached_count: 0,
        reconcile_items: [],
        open_dispute_items: [
          {
            dispute_id: "disp-mgmt-1",
            care_cycle_id: "cycle-mgmt-1",
            entry_id: "entry-mgmt-1",
            worker_code: "NLD-0003180",
            employee_code: "hrp-2026-004917",
            full_name: "Đặng Quốc Khánh",
            project_name: "CÔNG TY CỔ PHẦN COASIA CM VINA",
            claimant_display_name: "Nguyễn Kim Tú",
            live_entry_recruiter_name: "Nguyễn Minh Thái",
            qlda_response_status: "DECLINED",
            qlda_response_note: "NLĐ tự đến cổng",
            reason: "Chăm sóc & bàn giao từ CRM",
            version: 2,
            created_at: "2026-12-11T10:00:00.000Z",
          },
        ],
        unassigned_inbox_items: [],
      },
    });

    const ranked = rankHomeCards(disputeHomeSummary);
    assert.equal(ranked.find((c) => c.id === "card_crm_operate")?.tier, "P0");
    assert.equal(ranked.find((c) => c.id === "card_recruit_ops")?.tier, "P0");
    assert.equal(ranked.find((c) => c.id === "card_crm_manage")?.tier, "P0");

    const html = renderToStaticMarkup(
      React.createElement(HomeWorkspace, { initialSummary: disputeHomeSummary }),
    );
    assert.ok(html.includes('href="/crm/leads?open_dispute=1"'));
    assert.ok(html.includes("Lệch &amp; Khiếu nại") || html.includes("Lệch & Khiếu nại"));
    assert.ok(html.includes('data-testid="crm-operate-dispute-row"'));
    assert.ok(html.includes('data-testid="home-recruit-crm-dispute-row"'));
    assert.ok(html.includes('data-testid="home-recruit-dispute-approve-disp-qlda-1"'));
    assert.ok(html.includes('data-testid="home-recruit-dispute-decline-disp-qlda-1"'));
    assert.ok(html.includes('data-testid="home-crm-manage-dispute-row"'));
    assert.ok(html.includes("Khiếu nại ghi công CRM"));
    assert.equal(html.includes("Điều phối kho"), false);
    assert.equal(html.includes("Hộp thư chưa phân công"), false);
    assertNoForbiddenStrings(html, "home-crm-disputes-all-roles");
  });

  it("PR #101 HF1: RecruitOpsCard renders TEMPORARY_LOAN_NOTIFICATION approve/reject/Mở & Xác nhận and TRANSFER_NOTIFICATION pointing to Home Project A", () => {
    const loanAndTransferSummary = makeBaseSummary({
      capabilities: makeCapabilities({
        can_direct_entry: true,
        is_project_manager: true,
        can_salary_advance: true,
      }),
      cards_status: {
        profile_banner: "ok",
        card_crm_operate: "disabled",
        card_crm_manage: "disabled",
        card_recruit_ops: "ok",
        card_manager_people: "disabled",
        card_attendance_self: "disabled",
        card_partner_finance: "disabled",
        card_admin: "disabled",
        card_bod_0pii: "disabled",
      },
      card_recruit_ops: {
        is_project_manager: true,
        my_hired_week_count: 1,
        my_hired_month_count: 1,
        pending_confirmation_count: 0,
        cccd_needs_review_count: 0,
        open_posts_count: 2,
        my_open_posts_count: 1,
        transfer_unread_count: 2,
        pending_items: [
          {
            entry_id: "8b15ad6c-4390-4d00-95a5-521e19bc1321",
            employee_code: "hrp-2026-004455",
            worker_name: "Dương Trung Thành",
            project_id: "Dongyang",
            project_name: "Công Ty Tnhh Công Nghệ Lens Việt Nam",
            source_project_name: "Công Ty Tnhh Dongyang Electronics Việt Nam",
            target_entry_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            target_project_id: "LENS",
            target_project_name: "Công Ty Tnhh Công Nghệ Lens Việt Nam",
            notification_kind: "TEMPORARY_LOAN",
            deep_link_path: "/direct-entry/workers?scope=managed&project_id=Dongyang&entry_id=8b15ad6c-4390-4d00-95a5-521e19bc1321",
            issue_kind: "TEMPORARY_LOAN_NOTIFICATION",
            notification_id: "notif-loan-1",
            first_work_date: "2026-12-11",
          },
          {
            entry_id: "77777777-7777-4777-8777-777777777777",
            employee_code: "hrp-2026-004400",
            worker_name: "Nguyễn Văn Chuyển",
            project_id: "Dongyang",
            project_name: "Dự án Đích C",
            source_project_name: "Công Ty Tnhh Dongyang Electronics Việt Nam",
            target_entry_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            target_project_id: "PRJ_C",
            target_project_name: "Dự án Đích C",
            notification_kind: "PERMANENT_TRANSFER",
            deep_link_path: "/direct-entry/workers?scope=managed&project_id=Dongyang&entry_id=77777777-7777-4777-8777-777777777777",
            issue_kind: "TRANSFER_NOTIFICATION",
            notification_id: "notif-xfer-1",
            first_work_date: "2026-12-11",
          },
        ],
      },
    });

    const html = renderToStaticMarkup(
      React.createElement(HomeWorkspace, { initialSummary: loanAndTransferSummary }),
    );
    assert.ok(html.includes("Tăng cường &amp; Điều chuyển") || html.includes("Tăng cường & Điều chuyển"));
    assert.ok(html.includes("Tăng cường chờ xác nhận"));
    assert.ok(html.includes("Điều chuyển cần cho nghỉ"));
    assert.ok(html.includes('data-testid="home-loan-approve-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"'));
    assert.ok(html.includes('data-testid="home-loan-reject-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"'));
    assert.ok(html.includes('data-testid="home-loan-open-8b15ad6c-4390-4d00-95a5-521e19bc1321"'));
    assert.ok(html.includes("Mở &amp; Xác nhận") || html.includes("Mở & Xác nhận"));
    assert.ok(html.includes("Mở &amp; Cho nghỉ") || html.includes("Mở & Cho nghỉ"));
    assert.ok(html.includes("project_id=Dongyang"));
    assert.equal(html.includes("project_id=LENS"), false, "Must NEVER link Home PM to Target Project B");
    assertNoForbiddenStrings(html, "home-temporary-loan-actions");
  });

  it("prevents PartnerFinanceCard KPI money values from overflowing narrow 2-column home cards", async () => {
    const cssText = readFileSync(
      path.join(repoRoot, "src/components/home/home-workspace.module.css"),
      "utf8",
    );
    assert.match(cssText, /\.homeCard\s*\{[\s\S]*?container-type:\s*inline-size;[\s\S]*?container-name:\s*home-card;/);
    assert.match(cssText, /@container\s+home-card\s*\(min-width:\s*680px\)/);
    assert.match(cssText, /\.kpiBox\s*\{[\s\S]*?container-type:\s*inline-size;[\s\S]*?overflow:\s*hidden;/);
    assert.match(cssText, /\.kpiValue\[data-money="true"\]/);

    const { PartnerFinanceCard, formatVnd } = await import("./home-cards-ops.tsx");
    assert.equal(formatVnd(912748224), "912.748.224\u00A0₫");

    const html = renderToStaticMarkup(
      React.createElement(PartnerFinanceCard, {
        status: "ok",
        onRefresh: () => {},
        data: {
          visibility_scope: "ALL",
          salary_advance_accountant: null,
          vendor_finance: {
            overdue_entry_count: 58,
            overdue_payable_minor: 912748224,
            due_today_entry_count: 0,
            due_today_payable_minor: 0,
            shared_advance_balance_minor: 0,
            uninitialized_vendor_count: 36,
            hot_subledgers: [],
          },
        },
      }),
    );
    assert.match(html, /data-cols="4"\s+data-money="true"|data-money="true"\s+data-cols="4"/);
    assert.match(html, /912\.748\.224\u00A0₫/);
  });
});
