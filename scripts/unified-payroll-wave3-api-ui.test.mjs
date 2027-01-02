import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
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
    if (specifier === "server-only") {
      return { url: "mock:server-only", shortCircuit: true };
    }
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
    if (url === "mock:server-only") {
      return { format: "module", source: "export {};", shortCircuit: true };
    }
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
export const AlertCircle = makeIcon("AlertCircle");
export const AlertTriangle = makeIcon("AlertTriangle");
export const ArrowDownToLine = makeIcon("ArrowDownToLine");
export const ArrowLeft = makeIcon("ArrowLeft");
export const ArrowLeftRight = makeIcon("ArrowLeftRight");
export const ArrowRight = makeIcon("ArrowRight");
export const Banknote = makeIcon("Banknote");
export const Bell = makeIcon("Bell");
export const Briefcase = makeIcon("Briefcase");
export const Building2 = makeIcon("Building2");
export const CalendarClock = makeIcon("CalendarClock");
export const Check = makeIcon("Check");
export const CheckCircle2 = makeIcon("CheckCircle2");
export const ChevronDown = makeIcon("ChevronDown");
export const ChevronLeft = makeIcon("ChevronLeft");
export const ChevronRight = makeIcon("ChevronRight");
export const ChevronUp = makeIcon("ChevronUp");
export const Clock = makeIcon("Clock");
export const CreditCard = makeIcon("CreditCard");
export const Download = makeIcon("Download");
export const ExternalLink = makeIcon("ExternalLink");
export const Eye = makeIcon("Eye");
export const FileImage = makeIcon("FileImage");
export const FileSpreadsheet = makeIcon("FileSpreadsheet");
export const FileText = makeIcon("FileText");
export const HelpCircle = makeIcon("HelpCircle");
export const History = makeIcon("History");
export const Home = makeIcon("Home");
export const Image = makeIcon("Image");
export const Info = makeIcon("Info");
export const Landmark = makeIcon("Landmark");
export const Loader2 = makeIcon("Loader2");
export const Lock = makeIcon("Lock");
export const LogIn = makeIcon("LogIn");
export const LogOut = makeIcon("LogOut");
export const Menu = makeIcon("Menu");
export const MessageSquareWarning = makeIcon("MessageSquareWarning");
export const Paperclip = makeIcon("Paperclip");
export const Plus = makeIcon("Plus");
export const Printer = makeIcon("Printer");
export const Receipt = makeIcon("Receipt");
export const RefreshCw = makeIcon("RefreshCw");
export const RotateCcw = makeIcon("RotateCcw");
export const RotateCw = makeIcon("RotateCw");
export const Scissors = makeIcon("Scissors");
export const Search = makeIcon("Search");
export const Send = makeIcon("Send");
export const Settings = makeIcon("Settings");
export const ShieldAlert = makeIcon("ShieldAlert");
export const ShieldCheck = makeIcon("ShieldCheck");
export const Trash2 = makeIcon("Trash2");
export const Upload = makeIcon("Upload");
export const User = makeIcon("User");
export const UserCheck = makeIcon("UserCheck");
export const UserPlus = makeIcon("UserPlus");
export const Users = makeIcon("Users");
export const Wallet = makeIcon("Wallet");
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

const {
  createWorkdayPayrollRepository,
} = await import("../src/lib/workday-payroll/repository.ts");
const {
  handleDeleteDeductionItem,
  handleDownloadCanonicalTemplateV2,
  handleGetBankPayoutOrder,
  handleGetUnifiedLedgerFrame,
  handleGetVendorSettlement,
  handleImportUnifiedPayslipBatchV2,
  handleListDeductionItems,
  handleSaveNegativeCarryoverDisposition,
  handleSetAdvanceDeductPeriod,
  handleUpsertDeductionItems,
} = await import("../src/lib/workday-payroll/wave3-api.ts");
const {
  buildCanonicalPayrollTemplateV2Xlsx,
} = await import("../src/lib/workday-payroll/canonical-payroll-template-v2-xlsx.ts");
const {
  handleGetBranchPayrollCashout,
  handleSyncBranchPayrollPeriod,
} = await import("../src/lib/branch-finance/branch-finance-api.ts");
const {
  handleWorkerPortalListPayslips,
  handleWorkerPortalListWorkdayChecks,
  handleWorkerPortalPreviewPayslipEvidence,
} = await import("../src/lib/worker-portal/api.ts");
const {
  projectWorkerPortalPayslipEvidenceContext,
} = await import("../src/lib/worker-portal/contract.ts");
const { resolvePortalProxyDecision } = await import("../src/lib/portal/host.ts");
const { NotifyProvider } = await import("../src/components/ui/notify-provider.tsx");
const { WorkdayPayrollUnifiedLedgerPanel } = await import(
  "../src/components/workday-payroll/workday-payroll-unified-ledger-panel.tsx"
);
const { WorkdayPayrollPayslipsTab } = await import(
  "../src/components/workday-payroll/workday-payroll-payslips-tab.tsx"
);
const { BranchPayrollCashoutSyncCard } = await import(
  "../src/components/branch-finance/branch-payroll-cashout-sync-card.tsx"
);
const { WorkerPayslipsPanel } = await import(
  "../src/components/worker-portal/worker-payslips-panel.tsx"
);
const { WorkerWorkdayCheckPanel } = await import(
  "../src/components/worker-portal/worker-workday-check-panel.tsx"
);

const AUTH_SUB = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const WORKER_ACCT_ID = "33333333-3333-4333-8333-333333333333";
const WORKER_ID = "44444444-4444-4444-8444-444444444444";
const ENTRY_ID = "55555555-5555-4555-8555-555555555555";
const PAY_PERIOD_ID = "66666666-6666-4666-8666-666666666666";
const PERIOD_ID = "77777777-7777-4777-8777-777777777777";
const BATCH_ID = "88888888-8888-4888-8888-888888888888";
const ROW_ID = "99999999-9999-4999-8999-999999999999";
const ADV_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DED_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EVID_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const BRANCH_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function staffSession() {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUB,
        app_user_id: APP_USER_ID,
        display_name: "Kế toán Nga",
        enabled: true,
        capabilities: ["admin"],
        scopes: [],
        partner_account: null,
        worker_account: null,
      },
    },
  });
}

function workerSession() {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUB,
        app_user_id: APP_USER_ID,
        display_name: "Nguyễn Văn An",
        enabled: true,
        capabilities: [],
        scopes: [],
        partner_account: undefined,
        worker_account: {
          worker_account_id: WORKER_ACCT_ID,
          worker_id: WORKER_ID,
          account_state: "ACTIVE",
          activated_at: "2026-10-01T00:00:00.000Z",
          must_change_password: false,
          verified_episode_count: 1,
          cccd_masked: "********0123",
          cccd_last4: "0123",
        },
      },
    },
  });
}

function sampleLedgerFrame() {
  return {
    project_pay_period: {
      project_pay_period_id: PAY_PERIOD_ID,
      period_id: PERIOD_ID,
      project_id: "PRJ_VALUE",
      project_name: "Nhà máy Value",
      labor_track: "TEMPORARY",
      period_month: "2026-11",
      cycle_start_date: "2026-11-01",
      cycle_end_date: "2026-11-30",
      status: "OPEN",
    },
    period: {
      period_id: PERIOD_ID,
      period_code: "2026-11",
      label: "Tháng 11/2026",
      default_start_date: "2026-11-01",
      default_end_date: "2026-11-30",
      status: "OPEN",
    },
    subperiods: [],
    source_workday_batch_id: null,
    latest_monthly_payslip_batch_id: BATCH_ID,
    latest_monthly_payslip_status: "PUBLISHED",
    rows: [
      {
        row_index: 1,
        worker_id: WORKER_ID,
        worker_entry_id: ENTRY_ID,
        source_workday_row_id: null,
        worker_code: "NLD-001",
        employee_code: "VAL-001",
        full_name: "Nguyễn Văn An",
        recruiter_id: null,
        recruiter_name: "Đỗ Tuấn Anh 1",
        provider_type: "hrp",
        vendor_id: null,
        vendor_name: null,
        hire_date: "2026-10-01",
        leave_date: null,
        employment_status: "ON",
        bank_account_number: "001234567890",
        bank_name: "Vietcombank",
        bank_account_holder_name: "NGUYEN VAN AN",
        has_valid_bank: true,
        bcc_total_workdays: 24,
        bcc_total_hours: 192,
        bcc_hc_workdays: 22,
        bcc_cn_workdays: 2,
        bcc_holiday_workdays: 0,
        bcc_prev_month_workdays: 0,
        bcc_shift_hours: null,
        bcc_confirmation_state: "CONFIRMED_BY_WORKER",
        system_advance_deduction_vnd: "1500000",
        system_advance_disbursed_vnd: "1500000",
        system_advance_approved_unpaid_vnd: "0",
        approved_advance_count: 1,
        advances: [
          {
            request_id: ADV_ID,
            worker_entry_id: ENTRY_ID,
            requested_amount_vnd: "1500000",
            deduct_in_period_month: "2026-11",
            recovery_disposition: "NORMAL_DEDUCT",
            deduct_period_note: null,
            is_disbursed: true,
            disbursed_at: "2026-11-10T08:00:00Z",
            decided_at: "2026-11-09T08:00:00Z",
          },
        ],
        weekly_paid_w1_vnd: "1200000",
        weekly_paid_w2_vnd: "1300000",
        weekly_paid_w3_vnd: "0",
        weekly_paid_w4_vnd: "0",
        weekly_paid_w5_vnd: "0",
        system_weekly_paid_total_vnd: "2500000",
        weekly_published_unpaid_vnd: "0",
        weekly_paid_hours: 210,
        weekly_vs_bcc_diff_hours: 18,
        overpaid_weekly_warning: true,
        prev_negative_carryover_vnd: "500000",
        prev_negative_carryover_ids: [],
        uniform_gear_deduction_vnd: "150000",
        late_penalty_deduction_vnd: "50000",
        vendor_routed_deduction_vnd: "0",
      },
    ],
    vendor_deductions_summary: [],
    totals: {
      total_workers: 1,
      hrp_workers: 1,
      vendor_workers: 0,
      missing_bank_count: 0,
      overpaid_weekly_warning_count: 1,
      total_system_advance_vnd: "1500000",
      total_weekly_paid_vnd: "2500000",
      total_prev_negative_carryover_vnd: "500000",
      total_hrp_deductions_vnd: "200000",
      total_vendor_deductions_vnd: "0",
    },
  };
}

const PNG_MAGIC_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
  0x44, 0x52,
]);

describe("Wave 3 Unified Payroll APIs", () => {
  it("serves unified-ledger JSON and streams Canonical Template 2.0 XLSX", async () => {
    const repo = {
      getUnifiedLedgerFrameV2: async () => ({ ok: true, data: sampleLedgerFrame() }),
    };

    const jsonRes = await handleGetUnifiedLedgerFrame(
      new Request(
        `https://bi.example.test/api/workday-payroll/unified-ledger?project_pay_period_id=${PAY_PERIOD_ID}`,
      ),
      { resolveSession: staffSession(), repository: repo },
    );
    assert.equal(jsonRes.status, 200);
    const jsonBody = await jsonRes.json();
    assert.equal(jsonBody.ok, true);
    assert.equal(jsonBody.data.rows[0].overpaid_weekly_warning, true);

    const xlsxRes = await handleDownloadCanonicalTemplateV2(
      new Request(
        `https://bi.example.test/api/workday-payroll/unified-ledger/template-v2?project_pay_period_id=${PAY_PERIOD_ID}`,
      ),
      { resolveSession: staffSession(), repository: repo },
    );
    assert.equal(xlsxRes.status, 200);
    assert.match(xlsxRes.headers.get("content-disposition") ?? "", /\.xlsx/i);
    const buf = new Uint8Array(await xlsxRes.arrayBuffer());
    assert.equal(buf[0], 0x50);
    assert.equal(buf[1], 0x4b);
  });

  it("imports Canonical Template 2.0 XLSX and structured JSON via import-v2", async () => {
    let capturedRows = [];
    const repo = {
      getUnifiedLedgerFrameV2: async () => ({ ok: true, data: sampleLedgerFrame() }),
      importUnifiedPayslipBatchV2: async (input) => {
        capturedRows = input.rows;
        return {
          ok: true,
          data: {
            batch: {
              payslip_batch_id: BATCH_ID,
              revision: 2,
              status: "VALIDATED",
              r2_object_key: "secret-should-be-stripped",
            },
            period: sampleLedgerFrame().period,
            rows: input.rows,
          },
        };
      },
    };

    const xlsxBytes = await buildCanonicalPayrollTemplateV2Xlsx({
      project_id: "PRJ_VALUE",
      project_name: "Nhà máy Value",
      period_month: "2026-11",
      rows: [
        {
          worker_code: "NLD-001",
          employee_code: "VAL-001",
          worker_name: "Nguyễn Văn An",
          provider_type: "hrp",
          bcc_total_hours: 192,
          base_and_shift_salary_vnd: 9000000,
          allowance_bonus_vnd: 500000,
          advance_deduction_vnd: 1500000,
          weekly_paid_w1_vnd: 1200000,
          weekly_paid_w2_vnd: 1300000,
          uniform_gear_deduction_vnd: 150000,
          late_penalty_deduction_vnd: 50000,
          prev_negative_carryover_vnd: 500000,
        },
      ],
    });

    const fd = new FormData();
    fd.append("project_pay_period_id", PAY_PERIOD_ID);
    fd.append(
      "file",
      new File([Buffer.from(xlsxBytes)], "mau_v2.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );

    const res = await handleImportUnifiedPayslipBatchV2(
      new Request("https://bi.example.test/api/workday-payroll/payslips/import-v2", {
        method: "POST",
        headers: { origin: "https://bi.example.test", host: "bi.example.test" },
        body: fd,
      }),
      { resolveSession: staffSession(), repository: repo },
    );
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.data.batch.r2_object_key, undefined);
    assert.equal(capturedRows.length, 1);
    assert.equal(capturedRows[0].worker_entry_id, ENTRY_ID);
    assert.equal(capturedRows[0].overpaid_weekly_warning, true);
    assert.equal(capturedRows[0].uniform_gear_deduction_vnd, 150000);
    assert.equal(capturedRows[0].late_penalty_deduction_vnd, 50000);
    assert.equal(capturedRows[0].prev_negative_carryover_vnd, 500000);
    assert.equal(capturedRows[0].other_deduction_vnd, 0);
  });

  it("normalizes exact SQL #423 JSON shapes in repository and blocks cross-batch carryover mutation before DB write", async () => {
    const repo = createWorkdayPayrollRepository(async (name) => {
      if (name === "workday_payroll_get_unified_ledger_frame_v2") {
        return {
          error: null,
          data: {
            ...sampleLedgerFrame(),
            totals: {
              total_rows: 12,
              hrp_count: 9,
              vendor_count: 3,
              overpaid_weekly_count: 2,
              missing_bank_count: 1,
              sum_advance_vnd: "4500000",
              sum_weekly_paid_vnd: "6000000",
              sum_prev_negative_carryover_vnd: "800000",
              sum_hrp_uniform_gear_vnd: "300000",
              sum_hrp_late_penalty_vnd: "100000",
              sum_vendor_routed_deduction_vnd: "250000",
            },
          },
        };
      }
      if (name === "workday_payroll_get_bank_payout_list_v1") {
        return {
          error: null,
          data: {
            payslip_batch_id: BATCH_ID,
            project_id: "PRJ_VALUE",
            project_name: "Nhà máy Value",
            period_id: PERIOD_ID,
            period_code: "2026-11",
            period_label: "Tháng 11/2026",
            batch_status: "PUBLISHED",
            revision: 1,
            payable_with_bank: [],
            missing_bank_warnings: [],
            excluded_non_payable_count: 0,
            excluded_vendor_count: 0,
            totals: {
              payable_with_bank_count: 8,
              payable_with_bank_total_vnd: "32000000",
              missing_bank_count: 2,
              missing_bank_total_vnd: "7500000",
            },
          },
        };
      }
      if (name === "workday_payroll_get_vendor_settlement_summary_v1") {
        return {
          error: null,
          data: {
            project_pay_period: sampleLedgerFrame().project_pay_period,
            payslip_batch: { payslip_batch_id: BATCH_ID, revision: 1, status: "PUBLISHED" },
            vendors: [
              {
                vendor_id: "VND_ALPHA",
                vendor_name: "Vendor Alpha",
                worker_count: 1,
                total_work_hours: 180,
                total_workdays: 22,
                gross_lcn_vnd: "8000000",
                vendor_deduction_items_vnd: "150000",
                vendor_deduction_item_count: 1,
                advances_and_weekly_vnd: "2000000",
                row_other_deduction_vnd: "0",
                net_payable_vnd: "5850000",
                deduction_items: [
                  {
                    deduction_item_id: DED_ID,
                    worker_entry_id: ENTRY_ID,
                    worker_name: "Lê Văn Vendor",
                    item_type: "UNIFORM",
                    amount_vnd: "150000",
                    note: "Áo bảo hộ",
                  },
                ],
                rows: [
                  {
                    payslip_row_id: ROW_ID,
                    worker_entry_id: ENTRY_ID,
                    resolved_worker_id: WORKER_ID,
                    worker_code_raw: "NLD-V01",
                    employee_code_raw: "VAL-V01",
                    worker_name_raw: "Lê Văn Vendor",
                    total_work_hours: 180,
                    total_workdays: 22,
                    gross_income_vnd: "8000000",
                    imported_advance_deduction_vnd: "1200000",
                    system_weekly_paid_total_vnd: "800000",
                    other_deduction_vnd: "0",
                    net_pay_vnd: "6000000",
                    net_disposition: "PAYABLE",
                  },
                ],
              },
            ],
            totals: {
              vendor_count: 1,
              worker_count: 1,
              total_work_hours: 180,
              gross_lcn_vnd: "8000000",
              vendor_deduction_items_vnd: "150000",
              advances_and_weekly_vnd: "2000000",
              net_payable_vnd: "5850000",
            },
          },
        };
      }
      return { error: null, data: {} };
    });

    const ledgerRes = await repo.getUnifiedLedgerFrameV2({
      auth_subject: AUTH_SUB,
      app_user_id: APP_USER_ID,
      project_pay_period_id: PAY_PERIOD_ID,
    });
    assert.equal(ledgerRes.ok, true);
    assert.equal(ledgerRes.data.totals.total_workers, 12);
    assert.equal(ledgerRes.data.totals.hrp_workers, 9);
    assert.equal(ledgerRes.data.totals.vendor_workers, 3);
    assert.equal(ledgerRes.data.totals.overpaid_weekly_warning_count, 2);
    assert.equal(ledgerRes.data.totals.total_system_advance_vnd, "4500000");
    assert.equal(ledgerRes.data.totals.total_weekly_paid_vnd, "6000000");
    assert.equal(ledgerRes.data.totals.total_prev_negative_carryover_vnd, "800000");
    assert.equal(ledgerRes.data.totals.total_hrp_deductions_vnd, "400000");
    assert.equal(ledgerRes.data.totals.total_vendor_deductions_vnd, "250000");

    const bankRes = await repo.getBankPayoutList({
      auth_subject: AUTH_SUB,
      app_user_id: APP_USER_ID,
      payslip_batch_id: BATCH_ID,
    });
    assert.equal(bankRes.ok, true);
    assert.equal(bankRes.data.totals.payable_with_bank_vnd, "32000000");
    assert.equal(bankRes.data.totals.missing_bank_vnd, "7500000");

    const vendorRes = await repo.getVendorSettlementSummary({
      auth_subject: AUTH_SUB,
      app_user_id: APP_USER_ID,
      project_pay_period_id: PAY_PERIOD_ID,
    });
    assert.equal(vendorRes.ok, true);
    const vRow = vendorRes.data.vendors[0].rows[0];
    assert.equal(vRow.worker_code, "NLD-V01");
    assert.equal(vRow.employee_code, "VAL-V01");
    assert.equal(vRow.full_name, "Lê Văn Vendor");
    assert.equal(vRow.advances_and_weekly_vnd, "2000000");
    assert.equal(vRow.vendor_deduction_vnd, undefined);

    // Check-before-mutate guard on handleSaveNegativeCarryoverDisposition
    let mutated = false;
    const crossBatchRes = await handleSaveNegativeCarryoverDisposition(
      new Request(
        `https://bi.example.test/api/workday-payroll/payslips/${BATCH_ID}/rows/${ROW_ID}/carryover-disposition`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            origin: "https://bi.example.test",
            host: "bi.example.test",
          },
          body: JSON.stringify({ disposition: "PM_RECOVERY" }),
        },
      ),
      {
        resolveSession: staffSession(),
        repository: {
          getPayslipBatch: async () => ({
            ok: true,
            data: { batch: { payslip_batch_id: BATCH_ID }, period: {}, rows: [{ payslip_row_id: DED_ID }] },
          }),
          saveNegativeCarryoverDisposition: async () => {
            mutated = true;
            return { ok: true, data: {} };
          },
        },
      },
      BATCH_ID,
      ROW_ID,
    );
    assert.equal(crossBatchRes.status, 404);
    assert.equal(mutated, false, "Must NOT mutate DB when row does not belong to payslipBatchId");
  });

  it("manages deduction items, advance deduct-period, carryover disposition, bank order, and vendor settlement", async () => {
    const repo = {
      listDeductionItems: async () => ({
        ok: true,
        data: {
          project_pay_period_id: PAY_PERIOD_ID,
          project_id: "PRJ_VALUE",
          items: [
            {
              deduction_item_id: DED_ID,
              worker_entry_id: ENTRY_ID,
              item_type: "IC_CARD",
              amount_vnd: "100000",
              routing_target: "VENDOR_SETTLEMENT_DEDUCTION",
              provider_type_snapshot: "vendor",
              vendor_id_snapshot: "VND_ALPHA",
              vendor_name_snapshot: "Vendor Alpha",
            },
          ],
          summary: {
            hrp_total_vnd: "0",
            hrp_count: 0,
            vendor_total_vnd: "100000",
            vendor_count: 1,
            by_vendor: [],
          },
        },
      }),
      upsertDeductionItems: async () => ({
        ok: true,
        data: { upserted_count: 1, project_pay_period_id: PAY_PERIOD_ID, items: [], summary: {} },
      }),
      deleteDeductionItem: async () => ({
        ok: true,
        data: { deleted: true, deduction_item_id: DED_ID, project_pay_period_id: PAY_PERIOD_ID },
      }),
      setAdvanceDeductPeriod: async (input) => ({
        ok: true,
        data: {
          request_id: input.request_id,
          deduct_in_period_month: input.deduct_in_period_month,
          recovery_disposition: input.recovery_disposition,
        },
      }),
      saveNegativeCarryoverDisposition: async (input) => ({
        ok: true,
        data: {
          carryover_id: DED_ID,
          payslip_row_id: input.payslip_row_id,
          payslip_batch_id: BATCH_ID,
          disposition: input.disposition,
          net_disposition: input.disposition === "PM_RECOVERY" ? "PM_RECOVERY" : "NEGATIVE_CARRYOVER_NEXT",
        },
      }),
      getBankPayoutList: async () => ({
        ok: true,
        data: {
          payslip_batch_id: BATCH_ID,
          project_id: "PRJ_VALUE",
          project_name: "Nhà máy Value",
          period_id: PERIOD_ID,
          period_code: "2026-11",
          period_label: "Tháng 11/2026",
          batch_status: "PUBLISHED",
          revision: 1,
          payable_with_bank: [
            {
              stt: 1,
              payslip_row_id: ROW_ID,
              worker_id: WORKER_ID,
              worker_entry_id: ENTRY_ID,
              worker_code: "NLD-001",
              employee_code: "VAL-001",
              full_name: "Nguyễn Văn An",
              account_holder_name: "NGUYEN VAN AN",
              account_number: "001234567890",
              bank_name: "Vietcombank",
              amount_vnd: "4800000",
              transfer_content: "LUONG T11 PRJ_VALUE NGUYEN VAN AN",
              provider_type_snapshot: "hrp",
            },
          ],
          missing_bank_warnings: [
            {
              payslip_row_id: DED_ID,
              worker_id: null,
              worker_entry_id: null,
              worker_code: "NLD-002",
              employee_code: "VAL-002",
              full_name: "Trần Thiếu STK",
              recruiter_name: "Đỗ Tuấn Anh 1",
              amount_vnd: "3200000",
              account_number: null,
              bank_name: null,
              missing_fields: ["bank_account_number", "bank_name"],
              provider_type_snapshot: "hrp",
            },
          ],
          excluded_non_payable_count: 0,
          excluded_vendor_count: 0,
          totals: {
            payable_with_bank_count: 1,
            payable_with_bank_vnd: "4800000",
            missing_bank_count: 1,
            missing_bank_vnd: "3200000",
          },
        },
      }),
      getVendorSettlementSummary: async () => ({
        ok: true,
        data: {
          project_pay_period: sampleLedgerFrame().project_pay_period,
          payslip_batch: { payslip_batch_id: BATCH_ID, revision: 1, status: "PUBLISHED" },
          vendors: [
            {
              vendor_id: "VND_ALPHA",
              vendor_name: "Vendor Alpha",
              worker_count: 3,
              total_work_hours: 540,
              total_workdays: 68,
              gross_lcn_vnd: "24000000",
              vendor_deduction_items_vnd: "300000",
              vendor_deduction_item_count: 2,
              advances_and_weekly_vnd: "4000000",
              row_other_deduction_vnd: "0",
              net_payable_vnd: "19700000",
              deduction_items: [],
              rows: [],
            },
          ],
          totals: {
            vendor_count: 1,
            worker_count: 3,
            total_work_hours: 540,
            gross_lcn_vnd: "24000000",
            vendor_deduction_items_vnd: "300000",
            advances_and_weekly_vnd: "4000000",
            net_payable_vnd: "19700000",
          },
        },
      }),
    };

    const deps = { resolveSession: staffSession(), repository: repo };
    const sameOriginHeaders = {
      "content-type": "application/json",
      origin: "https://bi.example.test",
      host: "bi.example.test",
    };

    const dedListRes = await handleListDeductionItems(
      new Request(
        `https://bi.example.test/api/workday-payroll/deduction-items?project_pay_period_id=${PAY_PERIOD_ID}`,
      ),
      deps,
    );
    assert.equal(dedListRes.status, 200);

    const dedPostRes = await handleUpsertDeductionItems(
      new Request("https://bi.example.test/api/workday-payroll/deduction-items", {
        method: "POST",
        headers: sameOriginHeaders,
        body: JSON.stringify({
          project_pay_period_id: PAY_PERIOD_ID,
          items: [{ worker_entry_id: ENTRY_ID, item_type: "IC_CARD", amount_vnd: 100000 }],
        }),
      }),
      deps,
    );
    assert.equal(dedPostRes.status, 200);

    const dedDelRes = await handleDeleteDeductionItem(
      new Request(
        `https://bi.example.test/api/workday-payroll/deduction-items?deduction_item_id=${DED_ID}`,
        { method: "DELETE", headers: { origin: "https://bi.example.test", host: "bi.example.test" } },
      ),
      deps,
    );
    assert.equal(dedDelRes.status, 200);

    const advPatchRes = await handleSetAdvanceDeductPeriod(
      new Request(
        `https://bi.example.test/api/workday-payroll/advances/${ADV_ID}/deduct-period`,
        {
          method: "PATCH",
          headers: sameOriginHeaders,
          body: JSON.stringify({
            deduct_in_period_month: "2026-12",
            recovery_disposition: "PM_RECOVERY",
          }),
        },
      ),
      deps,
      ADV_ID,
    );
    assert.equal(advPatchRes.status, 200);
    assert.equal((await advPatchRes.json()).data.recovery_disposition, "PM_RECOVERY");

    const carryPatchRes = await handleSaveNegativeCarryoverDisposition(
      new Request(
        `https://bi.example.test/api/workday-payroll/payslips/${BATCH_ID}/rows/${ROW_ID}/carryover-disposition`,
        {
          method: "PATCH",
          headers: sameOriginHeaders,
          body: JSON.stringify({ disposition: "PM_RECOVERY" }),
        },
      ),
      deps,
      BATCH_ID,
      ROW_ID,
    );
    assert.equal(carryPatchRes.status, 200);

    const bankJsonRes = await handleGetBankPayoutOrder(
      new Request(
        `https://bi.example.test/api/workday-payroll/payslips/${BATCH_ID}/bank-payout-order?format=json`,
      ),
      deps,
      BATCH_ID,
    );
    assert.equal(bankJsonRes.status, 200);
    assert.equal((await bankJsonRes.json()).data.missing_bank_warnings.length, 1);

    const bankXlsxRes = await handleGetBankPayoutOrder(
      new Request(
        `https://bi.example.test/api/workday-payroll/payslips/${BATCH_ID}/bank-payout-order`,
      ),
      deps,
      BATCH_ID,
    );
    assert.equal(bankXlsxRes.status, 200);
    assert.equal(new Uint8Array(await bankXlsxRes.arrayBuffer())[0], 0x50);

    const vendorXlsxRes = await handleGetVendorSettlement(
      new Request(
        `https://bi.example.test/api/workday-payroll/vendor-settlement?project_pay_period_id=${PAY_PERIOD_ID}&format=xlsx`,
      ),
      deps,
    );
    assert.equal(vendorXlsxRes.status, 200);
    assert.equal(new Uint8Array(await vendorXlsxRes.arrayBuffer())[0], 0x50);
  });
});

describe("Wave 3 Branch Finance Cash Out & P&L AUTO_SYNC APIs", () => {
  it("returns non-P&L cashout summary and runs idempotent AUTO_SYNC", async () => {
    const repo = {
      getPayrollCashoutSummary: async () => ({
        ok: true,
        data: {
          period_month: "2026-11",
          branch_id: BRANCH_ID,
          is_pnl_included: false,
          totals: {
            advances_disbursed_vnd: "3000000",
            weekly_payroll_paid_vnd: "5000000",
            total_cashout_vnd: "8000000",
            pnl_synced_hrp_vnd: "20000000",
            syncable_hrp_accrued_vnd: "20000000",
          },
          syncable_periods: [],
        },
      }),
      syncPayrollPeriod: async (input) => ({
        ok: true,
        data: {
          action: "CREATED",
          project_pay_period_id: input.project_pay_period_id,
          source_kind: "AUTO_SYNC",
          source_ref: `payroll_period:${input.project_pay_period_id}`,
          line_kind: "WORKER_PAYROLL_HRP",
          hrp_accrued_vnd: "20000000",
        },
      }),
    };

    const cashRes = await handleGetBranchPayrollCashout(
      new Request(
        `https://bi.example.test/api/branch-finance/payroll-cashout?branch_id=${BRANCH_ID}&period_month=2026-11`,
      ),
      { resolveSession: staffSession(), repository: repo },
    );
    assert.equal(cashRes.status, 200);
    const cashJson = await cashRes.json();
    assert.equal(cashJson.data.is_pnl_included, false);
    assert.equal(cashJson.data.totals.total_cashout_vnd, "8000000");

    const syncRes = await handleSyncBranchPayrollPeriod(
      new Request("https://bi.example.test/api/branch-finance/payroll-sync", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://bi.example.test",
          host: "bi.example.test",
        },
        body: JSON.stringify({ project_pay_period_id: PAY_PERIOD_ID }),
      }),
      { resolveSession: staffSession(), repository: repo },
    );
    assert.equal(syncRes.status, 200);
    const syncJson = await syncRes.json();
    assert.equal(syncJson.data.source_kind, "AUTO_SYNC");
    assert.equal(syncJson.data.line_kind, "WORKER_PAYROLL_HRP");
  });
});

describe("Wave 3 Worker Portal APIs & IRONCLAD PII Evidence Guard", () => {
  it("filters payslips by batch_kind & period_month and exposes only WORKER_VISIBLE individual proofs", async () => {
    const repo = {
      listPortalPayslips: async () => ({
        ok: true,
        data: {
          worker: {
            worker_account_id: WORKER_ACCT_ID,
            worker_id: WORKER_ID,
            worker_code: "NLD-001",
            display_name: "Nguyễn Văn An",
          },
          periods: [],
          items: [
            {
              payslip_row_id: ROW_ID,
              payslip_batch_id: BATCH_ID,
              batch_kind: "WEEKLY",
              subperiod_label: "Tuần 1 (01/11–07/11)",
              period_id: PERIOD_ID,
              period_code: "2026-11",
              period_label: "Tháng 11/2026",
              period_month: "2026-11",
              project_id: "PRJ_VALUE",
              project_name: "Nhà máy Value",
              entry_id: ENTRY_ID,
              employee_code: "VAL-001",
              total_work_hours: 48,
              total_workdays: 6,
              base_salary_vnd: "1500000",
              overtime_salary_vnd: "0",
              allowance_bonus_vnd: "0",
              gross_income_vnd: "1500000",
              advance_deduction_vnd: "0",
              system_advance_deduction_vnd: "0",
              system_weekly_paid_total_vnd: "0",
              uniform_gear_deduction_vnd: "0",
              late_penalty_deduction_vnd: "0",
              prev_negative_carryover_vnd: "0",
              other_deduction_vnd: "0",
              net_pay_vnd: "1500000",
              payment_status: "PAID",
              published_at: null,
              paid_at: null,
              confirmation_state: null,
              confirmed_at: null,
              worker_note: null,
              dispute_request_id: null,
              dispute_request_code: null,
              dispute_status: null,
              can_confirm: true,
              can_dispute: true,
              worker_visible_evidences: [
                {
                  evidence_id: EVID_ID,
                  file_name: "bill_ca_nhan.png",
                  mime_type: "image/png",
                  byte_size: 16,
                  created_at: "2026-11-08T10:00:00Z",
                },
              ],
            },
            {
              payslip_row_id: DED_ID,
              payslip_batch_id: BATCH_ID,
              batch_kind: "MONTHLY",
              period_id: PERIOD_ID,
              period_code: "2026-10",
              period_label: "Tháng 10/2026",
              period_month: "2026-10",
              project_id: "PRJ_VALUE",
              project_name: "Nhà máy Value",
              entry_id: ENTRY_ID,
              employee_code: "VAL-001",
              total_work_hours: 192,
              total_workdays: 24,
              base_salary_vnd: "8000000",
              overtime_salary_vnd: "1000000",
              allowance_bonus_vnd: "500000",
              gross_income_vnd: "9500000",
              advance_deduction_vnd: "1500000",
              system_advance_deduction_vnd: "1500000",
              system_weekly_paid_total_vnd: "1500000",
              uniform_gear_deduction_vnd: "150000",
              late_penalty_deduction_vnd: "50000",
              prev_negative_carryover_vnd: "500000",
              other_deduction_vnd: "0",
              net_pay_vnd: "5800000",
              payment_status: "PAID",
              published_at: null,
              paid_at: null,
              confirmation_state: null,
              confirmed_at: null,
              worker_note: null,
              dispute_request_id: null,
              dispute_request_code: null,
              dispute_status: null,
              can_confirm: true,
              can_dispute: true,
              worker_visible_evidences: [],
            },
          ],
        },
      }),
    };

    const weeklyRes = await handleWorkerPortalListPayslips(
      new Request(
        "https://portal.example.test/api/worker/payslips?batch_kind=WEEKLY&period_month=2026-11",
      ),
      "true",
      { resolveSession: workerSession(), repository: repo },
    );
    assert.equal(weeklyRes.status, 200);
    const weeklyJson = await weeklyRes.json();
    assert.equal(weeklyJson.items.length, 1);
    assert.equal(weeklyJson.items[0].batch_kind, "WEEKLY");
    assert.equal(weeklyJson.items[0].worker_visible_evidences.length, 1);
  });

  it("enforces ironclad PII guard: streams ONLY PM_INDIVIDUAL_PROOF + WORKER_VISIBLE and blocks PM_GROUP_SHEET / DISBURSEMENT_BILL with 403", async () => {
    // 1. Contract projection rejects PM_GROUP_SHEET and DISBURSEMENT_BILL unconditionally
    assert.equal(
      projectWorkerPortalPayslipEvidenceContext({
        evidence_id: EVID_ID,
        payslip_row_id: ROW_ID,
        payslip_batch_id: BATCH_ID,
        project_id: "PRJ_VALUE",
        evidence_role: "PM_GROUP_SHEET",
        visibility: "WORKER_VISIBLE",
        storage_key: "prod/group.png",
        file_name: "group.png",
        mime_type: "image/png",
        byte_size: 16,
        sha256: null,
      }),
      null,
    );
    assert.equal(
      projectWorkerPortalPayslipEvidenceContext({
        evidence_id: EVID_ID,
        payslip_row_id: ROW_ID,
        payslip_batch_id: BATCH_ID,
        project_id: "PRJ_VALUE",
        evidence_role: "DISBURSEMENT_BILL",
        visibility: "INTERNAL_ONLY",
        storage_key: "prod/unc.png",
        file_name: "unc.png",
        mime_type: "image/png",
        byte_size: 16,
        sha256: null,
      }),
      null,
    );

    const mockStorage = {
      available: () => true,
      getObjectBounded: async () => PNG_MAGIC_BYTES,
    };

    // 2. Defense-in-depth API handler returns 403 if repo ever returned PM_GROUP_SHEET or DISBURSEMENT_BILL
    for (const forbiddenRole of ["PM_GROUP_SHEET", "DISBURSEMENT_BILL"]) {
      const blockedRes = await handleWorkerPortalPreviewPayslipEvidence(
        new Request(
          `https://portal.example.test/api/worker/payslips/${ROW_ID}/evidence/${EVID_ID}/preview`,
        ),
        ROW_ID,
        EVID_ID,
        "true",
        {
          resolveSession: workerSession(),
          repository: {
            getPortalPayslipEvidenceContext: async () => ({
              ok: true,
              data: {
                evidence_id: EVID_ID,
                payslip_row_id: ROW_ID,
                payslip_batch_id: BATCH_ID,
                project_id: "PRJ_VALUE",
                evidence_role: forbiddenRole,
                visibility: "INTERNAL_ONLY",
                storage_key: "prod/forbidden.png",
                file_name: "forbidden.png",
                mime_type: "image/png",
                byte_size: 16,
                sha256: null,
              },
            }),
          },
          storage: mockStorage,
        },
      );
      assert.equal(blockedRes.status, 403, `Must block ${forbiddenRole} with 403`);
    }

    // 3. RPC forbidden error maps to 403
    const rpcDeniedRes = await handleWorkerPortalPreviewPayslipEvidence(
      new Request(
        `https://portal.example.test/api/worker/payslips/${ROW_ID}/evidence/${EVID_ID}/preview`,
      ),
      ROW_ID,
      EVID_ID,
      "true",
      {
        resolveSession: workerSession(),
        repository: {
          getPortalPayslipEvidenceContext: async () => ({
            ok: false,
            code: "WORKER_FORBIDDEN",
          }),
        },
        storage: mockStorage,
      },
    );
    assert.equal(rpcDeniedRes.status, 403);

    // 4. Valid PM_INDIVIDUAL_PROOF + WORKER_VISIBLE streams with strict security headers
    const okRes = await handleWorkerPortalPreviewPayslipEvidence(
      new Request(
        `https://portal.example.test/api/worker/payslips/${ROW_ID}/evidence/${EVID_ID}/preview`,
      ),
      ROW_ID,
      EVID_ID,
      "true",
      {
        resolveSession: workerSession(),
        repository: {
          getPortalPayslipEvidenceContext: async () => ({
            ok: true,
            data: {
              evidence_id: EVID_ID,
              payslip_row_id: ROW_ID,
              payslip_batch_id: BATCH_ID,
              project_id: "PRJ_VALUE",
              evidence_role: "PM_INDIVIDUAL_PROOF",
              visibility: "WORKER_VISIBLE",
              storage_key: "prod/individual.png",
              file_name: "individual.png",
              mime_type: "image/png",
              byte_size: 16,
              sha256: null,
            },
          }),
        },
        storage: mockStorage,
      },
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get("cache-control"), "private, no-store");
    assert.equal(
      okRes.headers.get("content-security-policy"),
      "default-src 'none'; sandbox",
    );
    assert.equal(okRes.headers.get("content-type"), "image/png");

    // 5. Portal proxy allows the preview path on public portal host
    const proxyDecision = resolvePortalProxyDecision({
      host: "hrpartner.vn",
      canonicalHost: "hrpartner.vn",
      biHosts: "bi.hrpartner.vn",
      path: `/api/worker/payslips/${ROW_ID}/evidence/${EVID_ID}/preview`,
      method: "GET",
      workerPortalEnabled: true,
      partnerPortalEnabled: true,
    });
    assert.equal(proxyDecision.kind, "next");
  });

  it("surfaces daily_breakdown_json & shift_hours_json in workday-check API", async () => {
    const res = await handleWorkerPortalListWorkdayChecks(
      new Request("https://portal.example.test/api/worker/workday-check"),
      "true",
      {
        resolveSession: workerSession(),
        repository: {
          listPortalWorkdayChecks: async () => ({
            ok: true,
            data: {
              worker: {
                worker_account_id: WORKER_ACCT_ID,
                worker_id: WORKER_ID,
                worker_code: "NLD-001",
                display_name: "Nguyễn Văn An",
              },
              periods: [],
              items: [
                {
                  row_id: ROW_ID,
                  batch_id: BATCH_ID,
                  period_id: PERIOD_ID,
                  period_code: "2026-11",
                  period_label: "Tháng 11/2026",
                  project_id: "PRJ_VALUE",
                  project_name: "Nhà máy Value",
                  entry_id: ENTRY_ID,
                  employee_code: "VAL-001",
                  total_workdays: 24,
                  hc_workdays: 22,
                  cn_workdays: 2,
                  holiday_workdays: 0,
                  prev_month_workdays: 0,
                  total_hours: 192,
                  daily_breakdown_json: {
                    "2026-11-01": { regular_day: 8, ot_150: 2 },
                  },
                  shift_hours_json: {
                    regular_day_100_h: 176,
                    ot_day_150_h: 16,
                  },
                  match_tier: "AUTO_DETERMINISTIC",
                  published_at: null,
                  check_opened_at: null,
                  check_deadline_at: null,
                  workday_finalized_at: null,
                  check_window_days: 3,
                  check_window_status: "OPEN",
                  confirmation_state: null,
                  confirmed_at: null,
                  worker_note: null,
                  dispute_request_id: null,
                  dispute_request_code: null,
                  dispute_status: null,
                  can_confirm: true,
                  can_dispute: true,
                },
              ],
            },
          }),
        },
      },
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.items[0].shift_hours_json.regular_day_100_h, 176);
    assert.equal(json.items[0].daily_breakdown_json["2026-11-01"].regular_day, 8);
  });
});

describe("Wave 3 Web BI & Worker Portal UI SSR", () => {
  it("renders Unified Ledger + Template 2.0, OVERPAID badge, Bank Order & Vendor Settlement cleanly without hardcoded brand strings", () => {
    const ledgerHtml = renderToStaticMarkup(
      React.createElement(
        NotifyProvider,
        null,
        React.createElement(WorkdayPayrollUnifiedLedgerPanel, {
          selectedProjectId: "PRJ_VALUE",
          selectedPayslipBatchId: BATCH_ID,
          canEdit: true,
          initialSubTab: "ledger",
          initialProjectPayPeriods: [
            {
              project_pay_period_id: PAY_PERIOD_ID,
              period_id: PERIOD_ID,
              period_code: "2026-11",
              project_id: "PRJ_VALUE",
              project_name: "Nhà máy Value",
              labor_track: "TEMPORARY",
              period_month: "2026-11",
              cycle_start_date: "2026-11-01",
              cycle_end_date: "2026-11-30",
              status: "OPEN",
              subperiods: [],
              project_cycle_config: null,
            },
          ],
          initialLedgerFrame: sampleLedgerFrame(),
        }),
      ),
    );
    assert.match(ledgerHtml, /Tải Mẫu 2\.0/);
    assert.match(ledgerHtml, /Khấu trừ Đồ\/Thẻ\/Phạt/);
    assert.match(ledgerHtml, /OVERPAID_WEEKLY_VS_BCC/);
    assert.match(ledgerHtml, /Chỉnh kỳ trừ/);
    assert.doesNotMatch(ledgerHtml, /HRPartner|HRP Việt Nam/);

    const payslipTabHtml = renderToStaticMarkup(
      React.createElement(
        NotifyProvider,
        null,
        React.createElement(WorkdayPayrollPayslipsTab, {
          access: {
            app_user_id: APP_USER_ID,
            display_name: "Kế toán Nga",
            employee_code: "KT01",
            is_full_admin: true,
            can_manage_payroll: true,
            can_read_all_projects: true,
            is_project_scoped_readonly: false,
            managed_project_ids: [],
            accountant_project_ids: ["PRJ_VALUE"],
            allowed_project_ids: ["PRJ_VALUE"],
          },
          periods: [sampleLedgerFrame().period],
          selectedPeriodId: PERIOD_ID,
          onSelectPeriodId: () => {},
          projects: [{ project_id: "PRJ_VALUE", project_name: "Nhà máy Value" }],
          manageableProjects: [{ project_id: "PRJ_VALUE", project_name: "Nhà máy Value" }],
          initialProjectId: "PRJ_VALUE",
          initialBatches: [
            {
              payslip_batch_id: BATCH_ID,
              period_id: PERIOD_ID,
              project_id: "PRJ_VALUE",
              project_name: "Nhà máy Value",
              revision: 1,
              source_workday_batch_id: null,
              status: "PUBLISHED",
              is_stale: false,
              file_name: "mau_v2.xlsx",
              file_sha256: "a".repeat(64),
              file_size_bytes: 1024,
              summary_json: {
                total_rows: 1,
                matched_worker_count: 1,
                unmatched_worker_count: 0,
                advance_mismatch_count: 0,
                unpaid_advance_warning_count: 0,
                total_gross_vnd: "1000000",
                total_system_advance_vnd: "1500000",
                total_imported_advance_vnd: "1500000",
                total_other_deduction_vnd: "0",
                total_net_pay_vnd: "-500000",
              },
              uploaded_by_app_user_id: APP_USER_ID,
              uploaded_by_name: "Kế toán Nga",
              published_by_app_user_id: APP_USER_ID,
              published_by_name: "Kế toán Nga",
              published_at: "2026-12-01T00:00:00Z",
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
              created_at: null,
              updated_at: null,
            },
          ],
          initialDetail: {
            batch: {
              payslip_batch_id: BATCH_ID,
              period_id: PERIOD_ID,
              project_id: "PRJ_VALUE",
              project_name: "Nhà máy Value",
              revision: 1,
              source_workday_batch_id: null,
              status: "PUBLISHED",
              is_stale: false,
              file_name: "mau_v2.xlsx",
              file_sha256: "a".repeat(64),
              file_size_bytes: 1024,
              summary_json: {
                total_rows: 1,
                matched_worker_count: 1,
                unmatched_worker_count: 0,
                advance_mismatch_count: 0,
                unpaid_advance_warning_count: 0,
                total_gross_vnd: "1000000",
                total_system_advance_vnd: "1500000",
                total_imported_advance_vnd: "1500000",
                total_other_deduction_vnd: "0",
                total_net_pay_vnd: "-500000",
              },
              uploaded_by_app_user_id: APP_USER_ID,
              uploaded_by_name: "Kế toán Nga",
              published_by_app_user_id: APP_USER_ID,
              published_by_name: "Kế toán Nga",
              published_at: "2026-12-01T00:00:00Z",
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
              created_at: null,
              updated_at: null,
            },
            period: sampleLedgerFrame().period,
            rows: [
              {
                payslip_row_id: ROW_ID,
                payslip_batch_id: BATCH_ID,
                period_id: PERIOD_ID,
                project_id: "PRJ_VALUE",
                row_index: 1,
                source_workday_row_id: null,
                resolved_worker_id: WORKER_ID,
                resolved_worker_code: "NLD-001",
                resolved_worker_name: "Nguyễn Văn An",
                worker_code_raw: "NLD-001",
                employee_code_raw: "VAL-001",
                worker_name_raw: "Nguyễn Văn An",
                total_workdays: 10,
                base_salary_vnd: "1000000",
                overtime_salary_vnd: "0",
                allowance_bonus_vnd: "0",
                gross_income_vnd: "1000000",
                system_advance_deduction_vnd: "1500000",
                system_advance_disbursed_vnd: "1500000",
                system_advance_approved_unpaid_vnd: "0",
                imported_advance_deduction_vnd: "1500000",
                advance_reconcile_diff_vnd: "0",
                other_deduction_vnd: "0",
                net_pay_vnd: "-500000",
                overpaid_weekly_warning: true,
                net_disposition: "NEGATIVE_CARRYOVER_NEXT",
                negative_carryover_disposition: "CARRYOVER_NEXT_PERIOD",
                payment_status: "UNPAID",
                note_raw: null,
                is_stale: false,
                confirmation_state: null,
                worker_confirmed_at: null,
                dispute_request_id: null,
              },
            ],
          },
        }),
      ),
    );
    assert.match(payslipTabHtml, /Lệnh Ngân hàng \(\.xlsx\)/);
    assert.match(payslipTabHtml, /Gối kỳ sau/);
    assert.match(payslipTabHtml, /Trừ QLDA/);
    assert.match(payslipTabHtml, /OVERPAID_WEEKLY_VS_BCC/);
  });

  it("renders Branch Finance Cash Out (non-P&L) & AUTO_SYNC card", () => {
    const html = renderToStaticMarkup(
      React.createElement(BranchPayrollCashoutSyncCard, {
        periodMonth: "2026-11",
        initialDataForTest: {
          period_month: "2026-11",
          branch_id: null,
          is_pnl_included: false,
          totals: {
            advances_disbursed_vnd: 3000000,
            weekly_payroll_paid_vnd: 5000000,
            total_cashout_vnd: 8000000,
            pnl_synced_hrp_vnd: 0,
            syncable_hrp_accrued_vnd: 20000000,
          },
          syncable_periods: [
            {
              project_pay_period_id: PAY_PERIOD_ID,
              project_id: "PRJ_VALUE",
              project_name: "Nhà máy Value",
              branch_id: BRANCH_ID,
              branch_code: "CN_BN",
              branch_name: "Chi nhánh Bắc Ninh",
              labor_track: "TEMPORARY",
              period_month: "2026-11",
              payslip_batch_id: BATCH_ID,
              payslip_revision: 1,
              payslip_status: "PUBLISHED",
              latest_hrp_accrued_vnd: 20000000,
              hrp_row_count: 15,
              vendor_excluded_count: 4,
              synced_entry_id: null,
              synced_amount_vnd: null,
              synced_at: null,
              sync_status: "NOT_SYNCED",
            },
          ],
        },
      }),
    );
    assert.match(html, /Tạm chi lương trong kỳ \(Cash Out — không cộng P&amp;L\)/);
    assert.match(html, /Đồng bộ P&amp;L từ Bảng lương kỳ/);
    assert.match(html, /AUTO_SYNC/);
    assert.doesNotMatch(html, /HRPartner|HRP Việt Nam/);
  });

  it("renders Worker Portal payslip chips, separated deductions, conditional evidence button & expandable shift/day breakdown", () => {
    const payslipsHtml = renderToStaticMarkup(
      React.createElement(
        NotifyProvider,
        null,
        React.createElement(WorkerPayslipsPanel, {
          initialData: {
            worker: {
              worker_account_id: WORKER_ACCT_ID,
              worker_id: WORKER_ID,
              worker_code: "NLD-001",
              display_name: "Nguyễn Văn An",
            },
            periods: [],
            items: [
              {
                payslip_row_id: ROW_ID,
                payslip_batch_id: BATCH_ID,
                batch_kind: "MONTHLY",
                period_id: PERIOD_ID,
                period_code: "2026-11",
                period_label: "Tháng 11/2026",
                period_month: "2026-11",
                project_id: "PRJ_VALUE",
                project_name: "Nhà máy Value",
                entry_id: ENTRY_ID,
                employee_code: "VAL-001",
                total_work_hours: 192,
                total_workdays: 24,
                base_salary_vnd: "8000000",
                overtime_salary_vnd: "1000000",
                allowance_bonus_vnd: "500000",
                gross_income_vnd: "9500000",
                advance_deduction_vnd: "1500000",
                system_advance_deduction_vnd: "1500000",
                system_weekly_paid_total_vnd: "2500000",
                uniform_gear_deduction_vnd: "150000",
                late_penalty_deduction_vnd: "50000",
                prev_negative_carryover_vnd: "500000",
                other_deduction_vnd: "0",
                net_pay_vnd: "4800000",
                payment_status: "PAID",
                published_at: null,
                paid_at: null,
                confirmation_state: null,
                confirmed_at: null,
                worker_note: null,
                dispute_request_id: null,
                dispute_request_code: null,
                dispute_status: null,
                can_confirm: true,
                can_dispute: true,
                worker_visible_evidences: [
                  {
                    evidence_id: EVID_ID,
                    file_name: "bill_le.png",
                    mime_type: "image/png",
                    byte_size: 16,
                    created_at: "2026-12-01T00:00:00Z",
                  },
                ],
              },
              {
                payslip_row_id: DED_ID,
                payslip_batch_id: BATCH_ID,
                batch_kind: "WEEKLY",
                subperiod_label: "Tuần 1",
                period_id: PERIOD_ID,
                period_code: "2026-11",
                period_label: "Tháng 11/2026",
                period_month: "2026-11",
                project_id: "PRJ_VALUE",
                project_name: "Nhà máy Value",
                entry_id: ENTRY_ID,
                employee_code: "VAL-001",
                total_work_hours: 48,
                total_workdays: 6,
                base_salary_vnd: "1500000",
                overtime_salary_vnd: "0",
                allowance_bonus_vnd: "0",
                gross_income_vnd: "1500000",
                advance_deduction_vnd: "0",
                system_advance_deduction_vnd: "0",
                system_weekly_paid_total_vnd: "0",
                uniform_gear_deduction_vnd: "0",
                late_penalty_deduction_vnd: "0",
                prev_negative_carryover_vnd: "0",
                other_deduction_vnd: "0",
                net_pay_vnd: "1500000",
                payment_status: "PAID",
                published_at: null,
                paid_at: null,
                confirmation_state: null,
                confirmed_at: null,
                worker_note: null,
                dispute_request_id: null,
                dispute_request_code: null,
                dispute_status: null,
                can_confirm: true,
                can_dispute: true,
                worker_visible_evidences: [],
              },
            ],
          },
        }),
      ),
    );
    assert.match(payslipsHtml, /Tất cả/);
    assert.match(payslipsHtml, /Lương tuần/);
    assert.match(payslipsHtml, /Lương tháng/);
    assert.match(payslipsHtml, /Trừ Lương tuần \(W1\.\.W5\)/);
    assert.match(payslipsHtml, /Trừ Ứng lương/);
    assert.match(payslipsHtml, /Trừ đồ\/Khác/);
    assert.match(payslipsHtml, /Gối âm kỳ trước/);
    assert.match(payslipsHtml, new RegExp(`worker-payslip-evidence-btn-${ROW_ID}`));
    assert.doesNotMatch(payslipsHtml, new RegExp(`worker-payslip-evidence-btn-${DED_ID}`));

    const checkHtml = renderToStaticMarkup(
      React.createElement(
        NotifyProvider,
        null,
        React.createElement(WorkerWorkdayCheckPanel, {
          initialData: {
            worker: {
              worker_account_id: WORKER_ACCT_ID,
              worker_id: WORKER_ID,
              worker_code: "NLD-001",
              display_name: "Nguyễn Văn An",
            },
            periods: [],
            items: [
              {
                row_id: ROW_ID,
                batch_id: BATCH_ID,
                period_id: PERIOD_ID,
                period_code: "2026-11",
                period_label: "Tháng 11/2026",
                project_id: "PRJ_VALUE",
                project_name: "Nhà máy Value",
                entry_id: ENTRY_ID,
                employee_code: "VAL-001",
                total_workdays: 24,
                hc_workdays: 22,
                cn_workdays: 2,
                holiday_workdays: 0,
                prev_month_workdays: 0,
                total_hours: 192,
                daily_breakdown_json: {
                  "2026-11-01": { regular_day: 8, ot_150: 2 },
                },
                shift_hours_json: {
                  regular_day_100_h: 176,
                  ot_day_150_h: 16,
                },
                match_tier: "AUTO_DETERMINISTIC",
                published_at: null,
                check_opened_at: null,
                check_deadline_at: null,
                workday_finalized_at: null,
                check_window_days: 3,
                check_window_status: "OPEN",
                confirmation_state: null,
                confirmed_at: null,
                worker_note: null,
                dispute_request_id: null,
                dispute_request_code: null,
                dispute_status: null,
                can_confirm: true,
                can_dispute: true,
              },
            ],
          },
        }),
      ),
    );
    assert.match(checkHtml, /Chi tiết giờ theo loại ca &amp; từng ngày/);
  });
});
