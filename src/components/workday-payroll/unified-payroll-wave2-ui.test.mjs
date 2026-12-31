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
    if (specifier === "next/link") return { url: "mock:next-link", shortCircuit: true };
    if (specifier === "next/navigation") return { url: "mock:next-navigation", shortCircuit: true };
    if (specifier === "lucide-react") return { url: "mock:lucide-react", shortCircuit: true };
    if (specifier === "radix-ui") return { url: "mock:radix-ui", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const target = resolveCandidatePath(path.join(repoRoot, "src", specifier.slice(2)));
      if (target) return { url: pathToFileURL(target).href, shortCircuit: true };
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:") &&
      !context.parentURL.includes("/node_modules/") &&
      !context.parentURL.includes("\\node_modules\\")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const target = resolveCandidatePath(path.resolve(parentDir, specifier));
      if (target) return { url: pathToFileURL(target).href, shortCircuit: true };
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
export const CalendarClock = makeIcon("CalendarClock");
export const CheckCircle2 = makeIcon("CheckCircle2");
export const Download = makeIcon("Download");
export const Eye = makeIcon("Eye");
export const FileImage = makeIcon("FileImage");
export const FileSpreadsheet = makeIcon("FileSpreadsheet");
export const History = makeIcon("History");
export const Lock = makeIcon("Lock");
export const Plus = makeIcon("Plus");
export const Printer = makeIcon("Printer");
export const Receipt = makeIcon("Receipt");
export const RefreshCw = makeIcon("RefreshCw");
export const RotateCcw = makeIcon("RotateCcw");
export const RotateCw = makeIcon("RotateCw");
export const Send = makeIcon("Send");
export const ShieldAlert = makeIcon("ShieldAlert");
export const ShieldCheck = makeIcon("ShieldCheck");
export const Upload = makeIcon("Upload");
export const UserCheck = makeIcon("UserCheck");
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
const Passthrough = ({ children, ...props }) => createElement("div", props, children);
export const Dialog = {
  Root: ({ open, children }) => (open ? createElement(Fragment, null, children) : null),
  Portal: ({ children }) => createElement(Fragment, null, children),
  Overlay: Passthrough,
  Content: Passthrough,
  Title: ({ children, ...props }) => createElement("h2", props, children),
  Description: ({ children, ...props }) => createElement("p", props, children),
  Close: ({ children, ...props }) => createElement("button", props, children),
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
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      const source = readFileSync(filePath, "utf8");
      const transpiled = ts.transpileModule(source, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
        },
      });
      return { format: "module", source: transpiled.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { NotifyProvider } = await import("../ui/notify-provider.tsx");
const {
  canViewWeeklyPayrollTab,
  clampLightboxZoom,
  filterPayslipBatchesForQueue,
  formatProofProgressLabel,
  getVisibleWorkdayTabs,
  rotateLightboxDegrees,
} = await import("./workday-payroll-ui-model.ts");
const {
  describeWorkerEligibility,
  filterSelectableProjectWorkers,
  salaryAdvanceErrorMessage,
} = await import("../../lib/salary-advance/salary-advance-ui-model.ts");
const { WorkerPayrollModeSwitchDialog } = await import(
  "./worker-payroll-mode-switch-dialog.tsx"
);
const { WorkdayPayrollEvidencePanel } = await import(
  "./workday-payroll-evidence-panel.tsx"
);
const { WorkdayPayrollWeeklyTab } = await import(
  "./workday-payroll-weekly-tab.tsx"
);

const BRAND_LEAK_RE = /hr\s*partner|\bHRP\b|0366[\s.-]?060[\s.-]?116|0366060116/i;

const ACCOUNTANT_ACCESS = {
  app_user_id: "22222222-2222-4222-8222-222222222222",
  display_name: "Kế toán Dự án A",
  employee_code: "KT-01",
  is_full_admin: false,
  can_manage_payroll: false,
  can_manage_scoped_payroll: true,
  can_read_all_projects: false,
  is_project_scoped_readonly: false,
  is_disbursing_accountant: true,
  managed_project_ids: [],
  accountant_project_ids: ["PRJ_ALPHA"],
  manageable_project_ids: ["PRJ_ALPHA"],
  allowed_project_ids: ["PRJ_ALPHA"],
};

const PM_ACCESS = {
  ...ACCOUNTANT_ACCESS,
  app_user_id: "22222222-2222-4222-8222-222222222221",
  can_manage_scoped_payroll: false,
  is_project_scoped_readonly: true,
  is_disbursing_accountant: false,
  managed_project_ids: ["PRJ_ALPHA"],
  accountant_project_ids: [],
  manageable_project_ids: [],
};

function renderWithNotify(element) {
  return renderToStaticMarkup(React.createElement(NotifyProvider, null, element));
}

describe("Wave 2 Payroll UI models & SSR components", () => {
  it("supports weekly tab visibility, queue filtering, and lightbox zoom/rotate helpers", () => {
    assert.equal(canViewWeeklyPayrollTab(PM_ACCESS), true);
    assert.equal(
      getVisibleWorkdayTabs(PM_ACCESS).some((t) => t.id === "weekly-payroll"),
      true,
    );
    assert.equal(rotateLightboxDegrees(0), 90);
    assert.equal(rotateLightboxDegrees(270), 0);
    assert.equal(clampLightboxZoom(0.1), 0.5);
    assert.equal(clampLightboxZoom(4.5), 3);
    assert.equal(
      formatProofProgressLabel({
        total_rows: 10,
        total_pm_handover_rows: 8,
        not_required_count: 2,
        pending_proof_count: 2,
        pending_review_count: 3,
        reviewed_count: 3,
        needs_reupload_count: 0,
        uploaded_count: 6,
        disbursement_bill_count: 2,
      }),
      "Đã có ảnh 6/8 · Đã đối chiếu 3/8",
    );

    const batches = [
      {
        payslip_batch_id: "b1",
        project_id: "PRJ_ALPHA",
        batch_kind: "WEEKLY",
        status: "PAID",
        is_stale: false,
        proof_progress: { pending_proof_count: 1, pending_review_count: 0, needs_reupload_count: 0 },
      },
      {
        payslip_batch_id: "b2",
        project_id: "PRJ_ALPHA",
        batch_kind: "MONTHLY",
        status: "PAID",
        is_stale: false,
        proof_progress: { pending_proof_count: 0, pending_review_count: 0, needs_reupload_count: 0 },
      },
    ];
    const needsAction = filterPayslipBatchesForQueue(batches, {
      onlyNeedsAction: true,
      batchKind: "ALL",
      projectId: "",
      status: "",
    });
    assert.deepEqual(
      needsAction.map((b) => b.payslip_batch_id),
      ["b1"],
    );
  });

  it("explains WEEKLY_PAYROLL_WORKER clearly in Salary Advance UI without hiding the worker", () => {
    const weeklyWorker = {
      worker_entry_id: "77777777-7777-4777-8777-777777777771",
      employee_code: "EMP-01",
      display_name: "Nguyễn Văn Tuần",
      first_work_date: "2026-11-01",
      employment_status: "ON",
      is_eligible: false,
      eligible: false,
      ineligible_reasons: ["WEEKLY_PAYROLL_WORKER"],
      ineligible_reason_code: "WEEKLY_PAYROLL_WORKER",
      ineligible_detail:
        "Không thể ứng lương — NLĐ đang hưởng Lương tuần (Tuần 1). Nếu cần đổi sang Lương tháng, vui lòng báo Kế toán dự án chuyển chế độ.",
      payroll_mode: "WEEKLY_PAYROLL",
    };

    const visible = filterSelectableProjectWorkers([weeklyWorker], {
      includeIneligibleOnSearch: true,
    });
    assert.equal(visible.length, 1);

    const view = describeWorkerEligibility(weeklyWorker);
    assert.equal(view.isEligible, false);
    assert.equal(view.statusLabel, "Đang hưởng Lương tuần");
    assert.match(view.blockingMessage ?? "", /Lương tuần/);
    assert.match(
      salaryAdvanceErrorMessage("SALARY_ADVANCE_BLOCKED_WEEKLY_WORKER"),
      /Kế toán dự án chuyển chế độ/,
    );
  });

  it("renders WorkerPayrollModeSwitchDialog with snapshot, blockers, and transition log (zero brand leaks)", () => {
    const html = renderWithNotify(
      React.createElement(WorkerPayrollModeSwitchDialog, {
        open: true,
        onOpenChange: () => {},
        workerEntryId: "77777777-7777-4777-8777-777777777771",
        initialSnapshot: {
          worker_entry_id: "77777777-7777-4777-8777-777777777771",
          worker_id: null,
          worker_code: "NLD-0001",
          employee_code: "EMP-01",
          display_name: "Nguyễn Văn Mẫu",
          project_id: "PRJ_ALPHA",
          project_name: "Nhà máy Alpha",
          first_work_date: "2026-11-01",
          employment_status: "ON",
          current_mode: "WEEKLY_PAYROLL",
          payroll_mode_effective_from: "2026-11-01",
          payroll_mode_updated_at: "2026-11-01T00:00:00Z",
          open_salary_advances_count: 1,
          open_salary_advances: [],
          approved_unpaid_advances_count: 1,
          approved_unpaid_advances_vnd: "500000",
          approved_advances_recent_45d_vnd: "500000",
          open_weekly_nominations_count: 0,
          open_weekly_nominations: [],
          open_weekly_payslips_count: 0,
          latest_weekly_paid_period_label: "Tháng 11/2026 · Tuần 1",
          latest_weekly_paid_subperiod_end_date: "2026-11-07",
          latest_weekly_paid_at: "2026-11-08T10:00:00Z",
          weekly_paid_total_vnd: "1700000",
          can_switch: false,
          blockers: [
            { code: "OPEN_ADVANCE", message: "Còn 1 đơn ứng lương đang mở cần xử lý trước." },
          ],
          suggested_target_mode: "MONTHLY_ADVANCE",
          suggested_effective_from_date: "2026-11-08",
          captured_at: "2026-11-09T02:00:00Z",
        },
        initialTransitions: [
          {
            transition_id: "t1",
            worker_entry_id: "77777777-7777-4777-8777-777777777771",
            project_id: "PRJ_ALPHA",
            from_mode: "AUTO",
            to_mode: "WEEKLY_PAYROLL",
            effective_from_date: "2026-11-01",
            reason_note: "Đăng ký nhận lương tuần",
            status_snapshot_json: {},
            changed_by_app_user_id: ACCOUNTANT_ACCESS.app_user_id,
            changed_by_name: "Kế toán A",
            created_at: "2026-11-01T08:00:00Z",
          },
        ],
      }),
    );

    assert.match(html, /Chuyển chế độ lương/);
    assert.match(html, /Tháng 11\/2026 · Tuần 1/);
    assert.match(html, /Còn 1 đơn ứng lương đang mở/);
    assert.match(html, /Đăng ký nhận lương tuần/);
    assert.equal(BRAND_LEAK_RE.test(html), false);
  });

  it("renders WorkdayPayrollEvidencePanel with progress bar, tier buttons, and 1-click sheet approval", () => {
    const html = renderWithNotify(
      React.createElement(WorkdayPayrollEvidencePanel, {
        access: ACCOUNTANT_ACCESS,
        batch: {
          payslip_batch_id: "55555555-5555-4555-8555-555555555551",
          period_id: "33333333-3333-4333-8333-333333333333",
          project_id: "PRJ_ALPHA",
          project_name: "Nhà máy Alpha",
          revision: 1,
          batch_kind: "WEEKLY",
          status: "PAID",
          is_stale: false,
          file_name: "weekly.json",
          file_sha256: "a".repeat(64),
          file_size_bytes: 0,
          summary_json: {
            total_rows: 1,
            matched_worker_count: 1,
            unmatched_worker_count: 0,
            advance_mismatch_count: 0,
            unpaid_advance_warning_count: 0,
            total_gross_vnd: "1700000",
            total_system_advance_vnd: "0",
            total_imported_advance_vnd: "0",
            total_other_deduction_vnd: "0",
            total_net_pay_vnd: "1700000",
          },
          can_publish: false,
          can_reject: false,
          can_mark_paid: false,
          can_add_disbursement_bill: true,
        },
        rows: [
          {
            payslip_row_id: "66666666-6666-4666-8666-666666666661",
            payslip_batch_id: "55555555-5555-4555-8555-555555555551",
            period_id: "33333333-3333-4333-8333-333333333333",
            project_id: "PRJ_ALPHA",
            row_index: 1,
            worker_name_raw: "Nguyễn Văn Mẫu",
            employee_code_raw: "EMP-01",
            payout_channel: "PM_HANDOVER",
            pm_proof_status: "PENDING_REVIEW",
            net_pay_vnd: "1700000",
          },
        ],
        initialProgress: {
          total_rows: 1,
          total_pm_handover_rows: 1,
          not_required_count: 0,
          pending_proof_count: 0,
          pending_review_count: 1,
          reviewed_count: 0,
          needs_reupload_count: 0,
          uploaded_count: 1,
          disbursement_bill_count: 1,
        },
        initialEvidences: [
          {
            evidence_id: "88888888-8888-4888-8888-888888888881",
            payslip_batch_id: "55555555-5555-4555-8555-555555555551",
            project_id: "PRJ_ALPHA",
            evidence_role: "PM_GROUP_SHEET",
            visibility: "INTERNAL_ONLY",
            file_name: "ky_nhan_tuan1.jpg",
            mime_type: "image/jpeg",
            byte_size: 2048,
            sha256: null,
            note: "Trang 1",
            uploaded_by_app_user_id: PM_ACCESS.app_user_id,
            uploaded_by_name: "QLDA A",
            created_at: "2026-11-08T12:00:00Z",
            linked_rows: [
              {
                payslip_row_id: "66666666-6666-4666-8666-666666666661",
                worker_name_raw: "Nguyễn Văn Mẫu",
                employee_code_raw: "EMP-01",
                net_pay_vnd: "1700000",
                pm_proof_status: "PENDING_REVIEW",
                pm_proof_review_note: null,
              },
            ],
          },
        ],
      }),
    );

    assert.match(html, /Đã có ảnh 1\/1 · Đã đối chiếu 0\/1/);
    assert.match(html, /Bổ sung ảnh UNC tổng/);
    assert.match(html, /Tải Giấy ký nhận chung/);
    assert.match(html, /Nội bộ \(INTERNAL_ONLY\)/);
    assert.match(html, /Duyệt hợp lệ cả trang \(1 NLĐ\)/);
    assert.match(html, /Tải bill lẻ/);
    assert.match(html, /Yêu cầu gửi lại ảnh/);
    assert.equal(BRAND_LEAK_RE.test(html), false);

    // Strict #405 Disburser gating: non-disburser Finance/Admin manager must NOT see "Bổ sung ảnh UNC tổng" when batch.can_add_disbursement_bill is false
    const nonDisburserHtml = renderWithNotify(
      React.createElement(WorkdayPayrollEvidencePanel, {
        access: {
          ...ACCOUNTANT_ACCESS,
          can_manage_payroll: true,
          is_full_admin: true,
          is_disbursing_accountant: false,
          can_disburse_payslip: false,
        },
        batch: {
          payslip_batch_id: "55555555-5555-4555-8555-555555555551",
          period_id: "33333333-3333-4333-8333-333333333333",
          project_id: "PRJ_ALPHA",
          project_name: "Nhà máy Alpha",
          revision: 1,
          batch_kind: "WEEKLY",
          status: "PAID",
          is_stale: false,
          file_name: "weekly.json",
          file_sha256: "a".repeat(64),
          file_size_bytes: 0,
          summary_json: {
            total_rows: 1,
            matched_worker_count: 1,
            unmatched_worker_count: 0,
            advance_mismatch_count: 0,
            unpaid_advance_warning_count: 0,
            total_gross_vnd: "1700000",
            total_system_advance_vnd: "0",
            total_imported_advance_vnd: "0",
            total_other_deduction_vnd: "0",
            total_net_pay_vnd: "1700000",
          },
          can_publish: false,
          can_reject: false,
          can_mark_paid: false,
          can_add_disbursement_bill: false,
        },
        rows: [],
        initialEvidences: [],
      }),
    );
    assert.doesNotMatch(nonDisburserHtml, /Bổ sung ảnh UNC tổng/);
  });

  it("renders WorkdayPayrollWeeklyTab with 3 candidate groups, weekday warning, and sign-sheet links", () => {
    const html = renderWithNotify(
      React.createElement(WorkdayPayrollWeeklyTab, {
        access: PM_ACCESS,
        periods: [
          {
            period_id: "33333333-3333-4333-8333-333333333333",
            period_code: "2026-11",
            label: "Tháng 11/2026",
            default_start_date: "2026-11-01",
            default_end_date: "2026-11-30",
            status: "OPEN",
          },
        ],
        selectedPeriodId: "33333333-3333-4333-8333-333333333333",
        onSelectPeriodId: () => {},
        projects: [{ project_id: "PRJ_ALPHA", project_name: "Nhà máy Alpha" }],
        initialNominations: [
          {
            nomination_id: "44444444-4444-4444-8444-444444444441",
            nomination_code: "LT-202611-W1-01",
            subperiod_id: "33333333-3333-4333-8333-333333333331",
            subperiod_label: "Tuần 1 (01/11–07/11)",
            project_pay_period_id: "33333333-3333-4333-8333-333333333332",
            project_id: "PRJ_ALPHA",
            project_name: "Nhà máy Alpha",
            status: "SUBMITTED_TO_ACCOUNTANT",
            pm_accuracy_confirmed: true,
            timesheet_attachments_json: [],
            pm_note: null,
            submitted_by_app_user_id: PM_ACCESS.app_user_id,
            submitted_by_name: "QLDA A",
            submitted_at: "2026-11-08T06:00:00Z",
            row_count: 2,
            guaranteed_row_count: 1,
            total_work_hours: 96,
            total_workdays: 12,
          },
        ],
        initialCandidates: {
          project: {
            project_id: "PRJ_ALPHA",
            display_name: "Nhà máy Alpha",
            weekly_payroll_enabled: true,
            weekly_holdback_workdays: 3,
            weekly_payroll_allowed_weekdays: [3, 5],
          },
          pay_period: {
            project_pay_period_id: "33333333-3333-4333-8333-333333333332",
            period_id: "33333333-3333-4333-8333-333333333333",
            labor_track: "TEMPORARY",
            period_month: "2026-11",
            cycle_start_date: "2026-11-01",
            cycle_end_date: "2026-11-30",
            status: "OPEN",
          },
          subperiod: {
            subperiod_id: "33333333-3333-4333-8333-333333333331",
            week_index: 1,
            label: "Tuần 1",
            start_date: "2026-11-01",
            end_date: "2026-11-07",
            status: "OPEN",
          },
          can_submit_nomination: true,
          weekday_warning: true,
          weekday_warning_message: "Hôm nay không phải Thứ 4 / Thứ 6 theo lịch dự án.",
          counts: { eligible_count: 1, warning_holdback_count: 1, blocked_count: 1, total_count: 3 },
          candidates: [
            {
              worker_entry_id: "77777777-7777-4777-8777-777777777771",
              worker_id: null,
              worker_code: "NLD-01",
              employee_code: "E01",
              display_name: "NLĐ Đủ Điều Kiện",
              first_work_date: "2026-10-15",
              recruiter_display_name: "NV Tuyển A",
              provider_type: "hrp",
              employment_status: "ON",
              payroll_mode: "WEEKLY_PAYROLL",
              payroll_mode_effective_from: "2026-11-01",
              eligibility_group: "ELIGIBLE",
              block_reason_codes: [],
              block_reason_messages: [],
              holdback_warning_codes: [],
              holdback_warning_messages: [],
              bcc_subperiod_hours: 48,
              bcc_subperiod_workdays: 6,
              bcc_post_subperiod_workdays: 4,
              unpaid_advance_vnd: 0,
            },
            {
              worker_entry_id: "77777777-7777-4777-8777-777777777772",
              worker_id: null,
              worker_code: "NLD-02",
              employee_code: "E02",
              display_name: "NLĐ Thiếu Gối 3 Công",
              first_work_date: "2026-11-04",
              recruiter_display_name: "NV Tuyển A",
              provider_type: "hrp",
              employment_status: "ON",
              payroll_mode: "AUTO",
              payroll_mode_effective_from: null,
              eligibility_group: "WARNING_HOLDBACK",
              block_reason_codes: [],
              block_reason_messages: [],
              holdback_warning_codes: ["HOLDBACK_INSUFFICIENT_3D"],
              holdback_warning_messages: ["Chưa đủ 3 công gối sau tuần chi"],
              bcc_subperiod_hours: 32,
              bcc_subperiod_workdays: 4,
              bcc_post_subperiod_workdays: 1,
              unpaid_advance_vnd: 0,
            },
            {
              worker_entry_id: "77777777-7777-4777-8777-777777777773",
              worker_id: null,
              worker_code: "NLD-03",
              employee_code: "E03",
              display_name: "NLĐ Đã Ứng Lương",
              first_work_date: "2026-10-10",
              recruiter_display_name: "NV Tuyển A",
              provider_type: "hrp",
              employment_status: "ON",
              payroll_mode: "MONTHLY_ADVANCE",
              payroll_mode_effective_from: "2026-11-01",
              eligibility_group: "BLOCKED",
              block_reason_codes: ["MONTHLY_ADVANCE_WORKER"],
              block_reason_messages: ["NLĐ đang thuộc chế độ Lương tháng / đã ứng lương"],
              holdback_warning_codes: [],
              holdback_warning_messages: [],
              bcc_subperiod_hours: 48,
              bcc_subperiod_workdays: 6,
              bcc_post_subperiod_workdays: 3,
              unpaid_advance_vnd: 500000,
            },
          ],
        },
        initialBatches: [
          {
            payslip_batch_id: "55555555-5555-4555-8555-555555555551",
            period_id: "33333333-3333-4333-8333-333333333333",
            project_id: "PRJ_ALPHA",
            project_name: "Nhà máy Alpha",
            revision: 1,
            batch_kind: "WEEKLY",
            subperiod_label: "Tuần 1 (01/11–07/11)",
            status: "PUBLISHED",
            is_stale: false,
            file_name: "weekly.json",
            file_sha256: "a".repeat(64),
            file_size_bytes: 0,
            summary_json: {
              total_rows: 2,
              matched_worker_count: 2,
              unmatched_worker_count: 0,
              advance_mismatch_count: 0,
              unpaid_advance_warning_count: 0,
              total_gross_vnd: "3200000",
              total_system_advance_vnd: "0",
              total_imported_advance_vnd: "0",
              total_other_deduction_vnd: "100000",
              total_net_pay_vnd: "3100000",
            },
            can_publish: false,
            can_reject: false,
            can_mark_paid: false,
          },
        ],
      }),
    );

    assert.match(html, /Cần xử lý/);
    assert.match(html, /Hôm nay không phải Thứ 4/);
    assert.match(html, /NLĐ Đủ Điều Kiện/);
    assert.match(html, /Chưa đủ 3 công gối/);
    assert.match(html, /NLĐ đang thuộc chế độ Lương tháng/);
    assert.match(html, /1 ca QLDA bảo lãnh gối công/);
    assert.match(html, /Xuất Excel Bảng kê/);
    assert.match(html, /In Giấy ký nhận A4/);
    assert.match(html, /\/api\/workday-payroll\/payslips\/55555555-5555-4555-8555-555555555551\/sign-sheet/);
    assert.match(html, /\/finance\/workday-payroll\/payslips\/55555555-5555-4555-8555-555555555551\/print/);
    assert.equal(BRAND_LEAK_RE.test(html), false);
  });
});
