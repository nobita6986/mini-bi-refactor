import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ExcelJS from "exceljs";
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
    if (specifier === "server-only") return { url: "mock:server-only", shortCircuit: true };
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
export const AlertTriangle = makeIcon("AlertTriangle");
export const Building2 = makeIcon("Building2");
export const CheckCircle2 = makeIcon("CheckCircle2");
export const CreditCard = makeIcon("CreditCard");
export const Download = makeIcon("Download");
export const FileSpreadsheet = makeIcon("FileSpreadsheet");
export const Hash = makeIcon("Hash");
export const Plus = makeIcon("Plus");
export const RefreshCw = makeIcon("RefreshCw");
export const Scissors = makeIcon("Scissors");
export const Trash2 = makeIcon("Trash2");
export const Upload = makeIcon("Upload");
export const UserMinus = makeIcon("UserMinus");
export const Users = makeIcon("Users");
export const X = makeIcon("X");`,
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
  Close: ({ children, asChild: _asChild, ...props }) => createElement("button", props, children),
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

const { createWorkdayPayrollRepository } = await import(
  "../src/lib/workday-payroll/repository.ts"
);
const { handleDownloadCanonicalTemplateV2, handleImportUnifiedPayslipBatchV2 } =
  await import("../src/lib/workday-payroll/wave3-api.ts");
const {
  handleApplyBankBackfill,
  handleApplyBccOffboarding,
  handleBackfillFactoryCodes,
  handleGetBccReconciliationDiff,
  handlePreviewBankBackfill,
} = await import("../src/lib/workday-payroll/wave4-api.ts");
const { NotifyProvider } = await import("../src/components/ui/notify-provider.tsx");
const { WorkdayPayrollReconciliationPanel } = await import(
  "../src/components/workday-payroll/workday-payroll-reconciliation-panel.tsx"
);
const { WorkdayPayrollBankBackfillDialog } = await import(
  "../src/components/workday-payroll/workday-payroll-bank-backfill-dialog.tsx"
);
const { WorkdayPayrollUnifiedLedgerPanel } = await import(
  "../src/components/workday-payroll/workday-payroll-unified-ledger-panel.tsx"
);

const ACTOR_SUBJ = "11111111-1111-4111-8111-111111111111";
const ACTOR_UID = "22222222-2222-4222-8222-222222222222";
const BATCH_ID = "33333333-3333-4333-8333-333333333333";
const ROW_ID = "44444444-4444-4444-8444-444444444444";
const ENTRY_ID_1 = "55555555-5555-4555-8555-555555555555";
const ENTRY_ID_2 = "66666666-6666-4666-8666-666666666666";
const PAY_PERIOD_ID = "77777777-7777-4777-8777-777777777777";
const PERIOD_ID = "88888888-8888-4888-8888-888888888888";
const PAYSLIP_BATCH_ID = "99999999-9999-4999-8999-999999999999";

const ORIGIN = "https://bi.example.test";
const HOST = "bi.example.test";
const BRAND_LEAK_RE = /hrpartner|hrp việt nam|hrp viet nam/i;

function makeSession(opts = {}) {
  if (opts.unauthenticated) {
    return async () => ({ actor: { ok: false, reason: "UNAUTHENTICATED" } });
  }
  return async () => ({
    actor: {
      ok: true,
      actor: {
        enabled: true,
        auth_subject: ACTOR_SUBJ,
        app_user_id: ACTOR_UID,
        partner_account: opts.partner ? { partner_id: "p1" } : undefined,
        worker_account: opts.worker ? { worker_id: "w1" } : undefined,
      },
    },
  });
}

function makeSampleDiff() {
  return {
    batch_id: BATCH_ID,
    project_id: "jahwa",
    period_start: "2026-11-01",
    period_end: "2026-11-30",
    summary: {
      factory_code_candidates_count: 2,
      factory_code_fill_null_count: 1,
      factory_code_overwrite_count: 1,
      bcc_left_but_bi_still_on_count: 1,
      bi_off_before_period_but_worked_count: 1,
      ghost_on_in_bi_count: 1,
      unmatched_bcc_rows_count: 2,
      unmatched_other_project_count: 1,
      unmatched_legacy_pre_bi_count: 1,
      missing_bank_count: 1,
    },
    factory_code_candidates: [
      {
        row_id: ROW_ID,
        entry_id: ENTRY_ID_1,
        worker_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        employee_code: "EMP-1001",
        worker_name: "Nguyễn Văn A",
        current_factory_code: null,
        candidate_factory_code: "W22603520",
        change_kind: "FILL_NULL",
        has_duplicate_name_in_project: false,
        match_tier: "AUTO_DETERMINISTIC",
        match_score: 98,
        factory_code_history: [],
      },
      {
        row_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        entry_id: ENTRY_ID_2,
        worker_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        employee_code: "EMP-1002",
        worker_name: "Trần Thị B",
        current_factory_code: "W22600001",
        candidate_factory_code: "V22600001",
        change_kind: "OVERWRITE_CHANGED",
        has_duplicate_name_in_project: false,
        match_tier: "AUTO_DETERMINISTIC",
        match_score: 95,
        factory_code_history: [],
      },
    ],
    bcc_left_but_bi_still_on: [
      {
        row_id: ROW_ID,
        entry_id: ENTRY_ID_1,
        worker_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        employee_code: "EMP-1001",
        factory_employee_code: "W22603520",
        worker_name: "Nguyễn Văn A",
        labor_type: "TEMPORARY",
        bcc_leave_date: "2026-11-18",
        bi_status: "ON",
        bi_first_work_date: "2026-09-01",
        total_hours: 112,
        total_workdays: 14,
      },
    ],
    bi_off_before_period_but_worked: [
      {
        row_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        entry_id: ENTRY_ID_2,
        worker_id: null,
        employee_code: "EMP-1002",
        factory_employee_code: "V22600001",
        worker_name: "Trần Thị B",
        labor_type: "TEMPORARY",
        bi_status: "OFF",
        bi_leave_date: "2026-10-20",
        bi_effective_date: "2026-10-20",
        total_hours: 16,
        total_workdays: 2,
      },
    ],
    ghost_on_in_bi: [
      {
        entry_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        worker_id: null,
        employee_code: "EMP-1003",
        factory_employee_code: null,
        worker_name: "Lê Văn C",
        labor_type: "TEMPORARY",
        provider_type: "hrp",
        first_work_date: "2026-08-10",
        bi_status: "ON",
        has_valid_bank: false,
      },
    ],
    unmatched_bcc_rows: [
      {
        row_id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        row_index: 5,
        sheet_name: "Sheet1",
        worker_name_raw: "Phạm Thị D",
        factory_worker_code_raw: "ARP07162",
        employee_code_raw: null,
        join_date: "2026-10-01",
        leave_date: null,
        total_hours: 120,
        total_workdays: 15,
        match_tier: "UNMATCHED",
        has_duplicate_name_in_project: false,
        other_project_match: {
          entry_id: "12121212-1212-4121-8121-121212121212",
          project_id: "shinsung",
          project_name: "Shinsung",
          latest_status: "ON",
          match_by: "CCCD_HASH",
        },
        is_legacy_pre_bi_hint: false,
      },
      {
        row_id: "13131313-1313-4131-8131-131313131313",
        row_index: 6,
        sheet_name: "Sheet1",
        worker_name_raw: "Hoàng Văn E",
        factory_worker_code_raw: "226090007",
        employee_code_raw: null,
        join_date: "2025-04-01",
        leave_date: null,
        total_hours: 80,
        total_workdays: 10,
        match_tier: "UNMATCHED",
        has_duplicate_name_in_project: false,
        other_project_match: null,
        is_legacy_pre_bi_hint: true,
      },
    ],
  };
}

async function buildSampleBankWorkbookBytes() {
  const wb = new ExcelJS.Workbook();
  const s1 = wb.addWorksheet("Ghi chu");
  s1.addRow(["File ghi chu"]);
  const s2 = wb.addWorksheet("Lệnh ngân hàng LCN");
  s2.addRow(["STT", "Họ và tên", "Số tài khoản", "Ngân hàng", "Ngân hàng (rút gọn)", "CCCD"]);
  const r2 = s2.addRow([
    1,
    "Nguyễn Văn A",
    "0969261911",
    "Ngân hàng TMCP Kỹ thương Việt Nam",
    "Techcombank",
    "026193003599",
  ]);
  r2.getCell(3).numFmt = "@";
  const r3 = s2.addRow([2, "Trần Thị B", "001122334455", "Vietcombank", "VCB", "R02630-0006122"]);
  r3.getCell(3).numFmt = "@";
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

describe("Wave 4 API Routes (Reconciliation, Factory Code Backfill, Offboarding & Bank Backfill)", () => {
  it("GET /reconciliation enforces auth, header guard, UUID validation, and calls RPC", async () => {
    const calls = [];
    const repo = createWorkdayPayrollRepository(async (name, args) => {
      calls.push({ name, args });
      return { data: makeSampleDiff(), error: null };
    });

    const unauth = await handleGetBccReconciliationDiff(
      new Request(`${ORIGIN}/api/workday-payroll/batches/${BATCH_ID}/reconciliation`),
      { resolveSession: makeSession({ unauthenticated: true }), repository: repo },
      BATCH_ID,
    );
    assert.equal(unauth.status, 401);

    const badHeader = await handleGetBccReconciliationDiff(
      new Request(`${ORIGIN}/api/workday-payroll/batches/${BATCH_ID}/reconciliation`, {
        headers: { "x-app-user-id": ACTOR_UID },
      }),
      { resolveSession: makeSession(), repository: repo },
      BATCH_ID,
    );
    assert.equal(badHeader.status, 403);

    const badUuid = await handleGetBccReconciliationDiff(
      new Request(`${ORIGIN}/api/workday-payroll/batches/not-a-uuid/reconciliation`),
      { resolveSession: makeSession(), repository: repo },
      "not-a-uuid",
    );
    assert.equal(badUuid.status, 400);

    const okRes = await handleGetBccReconciliationDiff(
      new Request(`${ORIGIN}/api/workday-payroll/batches/${BATCH_ID}/reconciliation`),
      { resolveSession: makeSession(), repository: repo },
      BATCH_ID,
    );
    assert.equal(okRes.status, 200);
    const json = await okRes.json();
    assert.equal(json.ok, true);
    assert.equal(json.data.summary.factory_code_candidates_count, 2);
    assert.equal(calls[0].name, "workday_payroll_get_bcc_reconciliation_diff_v1");
    assert.equal(calls[0].args.p_batch_id, BATCH_ID);
  });

  it("POST /reconciliation/backfill-factory-codes checks CSRF and forwards overwrite flag", async () => {
    const calls = [];
    const repo = createWorkdayPayrollRepository(async (name, args) => {
      calls.push({ name, args });
      return {
        data: {
          batch_id: BATCH_ID,
          filled_count: 1,
          overwritten_count: 1,
          unchanged_count: 0,
          skipped_existing_count: 0,
          skipped_invalid_count: 0,
          skipped_ambiguous_count: 0,
          results: [],
        },
        error: null,
      };
    });

    const csrfFail = await handleBackfillFactoryCodes(
      new Request(
        `${ORIGIN}/api/workday-payroll/batches/${BATCH_ID}/reconciliation/backfill-factory-codes`,
        {
          method: "POST",
          headers: { origin: "https://evil.example", "content-type": "application/json" },
          body: JSON.stringify({ overwrite_existing: true }),
        },
      ),
      { resolveSession: makeSession(), repository: repo },
      BATCH_ID,
    );
    assert.equal(csrfFail.status, 403);

    const okRes = await handleBackfillFactoryCodes(
      new Request(
        `${ORIGIN}/api/workday-payroll/batches/${BATCH_ID}/reconciliation/backfill-factory-codes`,
        {
          method: "POST",
          headers: { origin: ORIGIN, host: HOST, "content-type": "application/json" },
          body: JSON.stringify({ overwrite_existing: true }),
        },
      ),
      { resolveSession: makeSession(), repository: repo },
      BATCH_ID,
    );
    assert.equal(okRes.status, 200);
    assert.equal(calls[0].name, "workday_payroll_backfill_factory_codes_v1");
    assert.equal(calls[0].args.p_overwrite_existing, true);

    const gatedRes = await handleBackfillFactoryCodes(
      new Request(
        `${ORIGIN}/api/workday-payroll/batches/${BATCH_ID}/reconciliation/backfill-factory-codes`,
        {
          method: "POST",
          headers: { origin: ORIGIN, host: HOST, "content-type": "application/json" },
          body: JSON.stringify({
            overwrite_existing: false,
            items: [{ row_id: ROW_ID, entry_id: ENTRY_ID_1, overwrite: true }],
          }),
        },
      ),
      { resolveSession: makeSession(), repository: repo },
      BATCH_ID,
    );
    assert.equal(gatedRes.status, 200);
    assert.equal(calls[1].args.p_overwrite_existing, false);
    assert.equal(calls[1].args.p_items[0].overwrite, false);
  });

  it("POST /reconciliation/offboard validates dates & items and calls apply_bcc_offboarding_v1", async () => {
    const calls = [];
    const repo = createWorkdayPayrollRepository(async (name, args) => {
      calls.push({ name, args });
      return {
        data: {
          batch_id: BATCH_ID,
          applied_count: 1,
          already_off_count: 1,
          skipped_count: 0,
          results: [],
        },
        error: null,
      };
    });

    const badDate = await handleApplyBccOffboarding(
      new Request(`${ORIGIN}/api/workday-payroll/batches/${BATCH_ID}/reconciliation/offboard`, {
        method: "POST",
        headers: { origin: ORIGIN, host: HOST, "content-type": "application/json" },
        body: JSON.stringify({
          items: [{ entry_id: ENTRY_ID_1, leave_date: "18/11/2026" }],
        }),
      }),
      { resolveSession: makeSession(), repository: repo },
      BATCH_ID,
    );
    assert.equal(badDate.status, 400);

    const okRes = await handleApplyBccOffboarding(
      new Request(`${ORIGIN}/api/workday-payroll/batches/${BATCH_ID}/reconciliation/offboard`, {
        method: "POST",
        headers: { origin: ORIGIN, host: HOST, "content-type": "application/json" },
        body: JSON.stringify({
          items: [
            { entry_id: ENTRY_ID_1, leave_date: "2026-11-18" },
            { entry_id: ENTRY_ID_2, leave_date: "2026-11-30" },
          ],
          default_reason: "Đồng bộ nghỉ việc theo BCC nhà máy",
        }),
      }),
      { resolveSession: makeSession(), repository: repo },
      BATCH_ID,
    );
    assert.equal(okRes.status, 200);
    const json = await okRes.json();
    assert.equal(json.data.applied_count, 1);
    assert.equal(json.data.already_off_count, 1);
    assert.equal(calls[0].name, "workday_payroll_apply_bcc_offboarding_v1");
    assert.equal(calls[0].args.p_items.length, 2);
  });

  it("POST /bank-backfill/preview parses multi-sheet .xlsx, preserves leading zero STK, strips raw CCCD, and supports JSON", async () => {
    const calls = [];
    const repo = createWorkdayPayrollRepository(async (name, args) => {
      calls.push({ name, args });
      return {
        data: {
          project_id: "jahwa",
          summary: {
            total_rows: args.p_rows.length,
            will_fill_count: 1,
            already_matches_count: 0,
            conflict_existing_bank_count: 1,
            ambiguous_name_count: 0,
            unmatched_count: 0,
          },
          rows: [],
        },
        error: null,
      };
    });

    const bytes = await buildSampleBankWorkbookBytes();
    const fd = new FormData();
    fd.append("project_id", "jahwa");
    fd.append(
      "file",
      new File([bytes], "lenh_ngan_hang_jahwa.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );

    const mpRes = await handlePreviewBankBackfill(
      new Request(`${ORIGIN}/api/workday-payroll/bank-backfill/preview`, {
        method: "POST",
        headers: { origin: ORIGIN, host: HOST },
        body: fd,
      }),
      { resolveSession: makeSession(), repository: repo },
    );
    assert.equal(mpRes.status, 200);
    const mpText = await mpRes.text();
    assert.equal(mpText.includes("026193003599"), false, "Must NEVER leak raw CCCD");
    assert.equal(mpText.includes("026300006122"), false, "Must NEVER leak raw Jahwa CCCD");
    const mpJson = JSON.parse(mpText);
    assert.equal(mpJson.data.workbook.selected_sheet_name, "Lệnh ngân hàng LCN");
    assert.equal(mpJson.data.workbook.sheets.length, 2);
    assert.equal(calls[0].name, "workday_payroll_preview_bank_backfill_v1");
    assert.equal(calls[0].args.p_rows[0].account_number, "0969261911");
    assert.match(calls[0].args.p_rows[0].cccd_hash, /^[a-f0-9]{64}$/);
    assert.match(calls[0].args.p_rows[1].cccd_hash, /^[a-f0-9]{64}$/);

    // JSON preview must strip any raw `cccd` key
    const jsonRes = await handlePreviewBankBackfill(
      new Request(`${ORIGIN}/api/workday-payroll/bank-backfill/preview`, {
        method: "POST",
        headers: { origin: ORIGIN, host: HOST, "content-type": "application/json" },
        body: JSON.stringify({
          project_id: "jahwa",
          rows: [
            {
              worker_name_raw: "Nguyễn Văn A",
              account_number: "0969261911",
              bank_raw: "Techcombank",
              cccd: "026193003599",
            },
          ],
        }),
      }),
      { resolveSession: makeSession(), repository: repo },
    );
    assert.equal(jsonRes.status, 200);
    assert.equal("cccd" in calls[1].args.p_rows[0], false);
  });

  it("POST /bank-backfill/apply never allows per-item overwrite unless allow_overwrite=true", async () => {
    const calls = [];
    const repo = createWorkdayPayrollRepository(async (name, args) => {
      calls.push({ name, args });
      return {
        data: {
          project_id: "jahwa",
          filled_count: 1,
          overwritten_count: 0,
          skipped_conflict_count: 0,
          skipped_invalid_count: 0,
          unchanged_count: 0,
          results: [],
        },
        error: null,
      };
    });

    const res = await handleApplyBankBackfill(
      new Request(`${ORIGIN}/api/workday-payroll/bank-backfill/apply`, {
        method: "POST",
        headers: { origin: ORIGIN, host: HOST, "content-type": "application/json" },
        body: JSON.stringify({
          project_id: "jahwa",
          allow_overwrite: false,
          items: [
            {
              entry_id: ENTRY_ID_1,
              account_number: "0969261911",
              bank_id: "TCB",
              bank_name: "Techcombank",
              overwrite: true, // client tried to force overwrite without global opt-in
            },
          ],
        }),
      }),
      { resolveSession: makeSession(), repository: repo },
    );
    assert.equal(res.status, 200);
    assert.equal(calls[0].name, "workday_payroll_apply_bank_backfill_v1");
    assert.equal(calls[0].args.p_allow_overwrite, false);
    assert.equal(calls[0].args.p_items[0].overwrite, false);
  });
});

describe("Wave 4 Template 2.0 factory_employee_code Pre-fill & Matching", () => {
  it("pre-fills factory_employee_code in Template 2.0 Mã NV column and matches by factory_employee_code on import", async () => {
    const sampleFrame = {
      project_pay_period: {
        project_pay_period_id: PAY_PERIOD_ID,
        period_id: PERIOD_ID,
        project_id: "jahwa",
        project_name: "Jahwa",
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
      source_workday_batch_id: BATCH_ID,
      latest_monthly_payslip_batch_id: null,
      latest_monthly_payslip_status: null,
      vendor_deductions_summary: [],
      totals: {
        total_workers: 1,
        hrp_workers: 1,
        vendor_workers: 0,
        missing_bank_count: 0,
        overpaid_weekly_warning_count: 0,
        total_system_advance_vnd: "0",
        total_weekly_paid_vnd: "0",
        total_prev_negative_carryover_vnd: "0",
        total_hrp_deductions_vnd: "0",
        total_vendor_deductions_vnd: "0",
      },
      rows: [
        {
          row_index: 1,
          worker_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          worker_entry_id: ENTRY_ID_1,
          source_workday_row_id: ROW_ID,
          worker_code: "NLD-001",
          employee_code: "EMP-001",
          factory_employee_code: "W22603520",
          factory_employee_code_history: ["W22500001"],
          full_name: "Nguyễn Văn A",
          recruiter_id: null,
          recruiter_name: "Tuyển Dụng A",
          provider_type: "hrp",
          vendor_id: null,
          vendor_name: null,
          hire_date: "2026-09-01",
          leave_date: null,
          employment_status: "ON",
          bank_account_number: "0969261911",
          bank_name: "Techcombank",
          bank_account_holder_name: "NGUYEN VAN A",
          has_valid_bank: true,
          bcc_total_workdays: 22,
          bcc_total_hours: 176,
          bcc_hc_workdays: 22,
          bcc_cn_workdays: 0,
          bcc_holiday_workdays: 0,
          bcc_prev_month_workdays: 0,
          bcc_shift_hours: null,
          bcc_confirmation_state: null,
          system_advance_deduction_vnd: "0",
          system_advance_disbursed_vnd: "0",
          system_advance_approved_unpaid_vnd: "0",
          approved_advance_count: 0,
          advances: [],
          weekly_paid_w1_vnd: "0",
          weekly_paid_w2_vnd: "0",
          weekly_paid_w3_vnd: "0",
          weekly_paid_w4_vnd: "0",
          weekly_paid_w5_vnd: "0",
          system_weekly_paid_total_vnd: "0",
          weekly_published_unpaid_vnd: "0",
          weekly_paid_hours: 0,
          weekly_vs_bcc_diff_hours: null,
          overpaid_weekly_warning: false,
          prev_negative_carryover_vnd: "0",
          prev_negative_carryover_ids: [],
          uniform_gear_deduction_vnd: "0",
          late_penalty_deduction_vnd: "0",
          vendor_routed_deduction_vnd: "0",
        },
      ],
    };

    const capturedImports = [];
    const repo = createWorkdayPayrollRepository(async (name, args) => {
      if (name === "workday_payroll_get_unified_ledger_frame_v2") {
        return { data: sampleFrame, error: null };
      }
      if (name === "workday_payroll_import_unified_payslip_batch_v2") {
        capturedImports.push(args);
        return {
          data: {
            batch: { payslip_batch_id: PAYSLIP_BATCH_ID, revision: 1, status: "DRAFT" },
            period: sampleFrame.period,
            rows: [],
          },
          error: null,
        };
      }
      return { data: {}, error: null };
    });

    const dlRes = await handleDownloadCanonicalTemplateV2(
      new Request(`${ORIGIN}/api/workday-payroll/unified-ledger/template-v2?project_pay_period_id=${PAY_PERIOD_ID}`),
      { resolveSession: makeSession(), repository: repo },
    );
    assert.equal(dlRes.status, 200);
    const wbBytes = new Uint8Array(await dlRes.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(wbBytes));
    const ws = wb.getWorksheet("Bang_Luong_Chuan_V2");
    assert.equal(ws.getRow(6).getCell(3).value, "W22603520");

    // Re-import with worker_code blank to prove factory_employee_code resolves worker_entry_id
    ws.getRow(6).getCell(2).value = "";
    const editedBytes = new Uint8Array(await wb.xlsx.writeBuffer());
    const fd = new FormData();
    fd.append("project_pay_period_id", PAY_PERIOD_ID);
    fd.append(
      "file",
      new File([editedBytes], "template_v2.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );
    const impRes = await handleImportUnifiedPayslipBatchV2(
      new Request(`${ORIGIN}/api/workday-payroll/payslips/import-v2`, {
        method: "POST",
        headers: { origin: ORIGIN, host: HOST },
        body: fd,
      }),
      { resolveSession: makeSession(), repository: repo },
    );
    assert.equal(impRes.status, 201);
    assert.equal(capturedImports[0].p_rows[0].worker_entry_id, ENTRY_ID_1);
  });
});

describe("Wave 4 UI Components (SSR, Vietnamese Labels & Zero Brand Leaks)", () => {
  it("renders Reconciliation Panel with 5 KPI pills, backfill/offboard buttons, and unmatched badges", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        NotifyProvider,
        null,
        React.createElement(WorkdayPayrollReconciliationPanel, {
          batchId: BATCH_ID,
          canEdit: true,
          initialDiff: makeSampleDiff(),
          initialBucket: "unmatched",
        }),
      ),
    );
    assert.match(html, /Mã NV cần nạp/);
    assert.match(html, /Nghỉ trên BCC · BI còn ON/);
    assert.match(html, /BI OFF · BCC có công/);
    assert.match(html, /ON vắng mặt \(Ghost ON\)/);
    assert.match(html, /Chưa có \/ Sai dự án/);
    assert.match(html, /Đang ở dự án Shinsung/);
    assert.match(html, /Hồ sơ cũ trước BI/);
    assert.equal(BRAND_LEAK_RE.test(html), false);

    const factoryHtml = renderToStaticMarkup(
      React.createElement(
        NotifyProvider,
        null,
        React.createElement(WorkdayPayrollReconciliationPanel, {
          batchId: BATCH_ID,
          canEdit: true,
          initialDiff: makeSampleDiff(),
          initialBucket: "factory_codes",
        }),
      ),
    );
    assert.match(factoryHtml, /Nạp Mã NV nhà máy \(1\)/);
    assert.match(factoryHtml, /Ghi đè mã đã thay đổi/);
  });

  it("renders Bank Backfill Dialog with summary badges, opt-in conflict warning, and disabled ambiguous/unmatched", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        NotifyProvider,
        null,
        React.createElement(WorkdayPayrollBankBackfillDialog, {
          open: true,
          onOpenChange: () => {},
          projects: [{ project_id: "jahwa", project_name: "Jahwa" }],
          initialProjectId: "jahwa",
          initialWorkbook: {
            file_name: "lenh_nh.xlsx",
            file_ext: "xlsx",
            selected_sheet_name: "Lệnh ngân hàng LCN",
            sheets: [
              { index: 0, name: "Sheet1", sample_row_count: 5, has_name_and_account: false },
              { index: 1, name: "Lệnh ngân hàng LCN", sample_row_count: 10, has_name_and_account: true },
            ],
            parsed_row_count: 4,
            skipped_rows: [],
            warnings: [],
          },
          initialPreview: {
            project_id: "jahwa",
            summary: {
              total_rows: 4,
              will_fill_count: 1,
              already_matches_count: 0,
              conflict_existing_bank_count: 1,
              ambiguous_name_count: 1,
              unmatched_count: 1,
            },
            rows: [
              {
                row_index: 2,
                classification: "WILL_FILL",
                match_by: "CCCD_HASH",
                match_count: 1,
                entry_id: ENTRY_ID_1,
                worker_id: null,
                employee_code: "EMP-1",
                factory_employee_code: "W22603520",
                worker_name: "Nguyễn Văn A",
                input_worker_name: "Nguyễn Văn A",
                account_number: "0969261911",
                account_holder_name: "NGUYEN VAN A",
                bank_raw: "Techcombank",
                resolved_bank_id: "TCB",
                resolved_bank_name: "Techcombank",
                existing_account_masked: null,
                existing_bank_name: null,
              },
              {
                row_index: 3,
                classification: "CONFLICT_EXISTING_BANK",
                match_by: "FACTORY_CODE",
                match_count: 1,
                entry_id: ENTRY_ID_2,
                worker_id: null,
                employee_code: "EMP-2",
                factory_employee_code: "V22600001",
                worker_name: "Trần Thị B",
                input_worker_name: "Trần Thị B",
                account_number: "001122334455",
                account_holder_name: "TRAN THI B",
                bank_raw: "VCB",
                resolved_bank_id: "VCB",
                resolved_bank_name: "Vietcombank",
                existing_account_masked: "***9988",
                existing_bank_name: "MB",
              },
              {
                row_index: 4,
                classification: "AMBIGUOUS_NAME",
                match_by: "NAME_NORM",
                match_count: 2,
                entry_id: null,
                worker_id: null,
                employee_code: null,
                factory_employee_code: null,
                worker_name: null,
                input_worker_name: "Nguyễn Văn Trùng",
                account_number: "0111222333",
                account_holder_name: null,
                bank_raw: "TCB",
                resolved_bank_id: "TCB",
                resolved_bank_name: "Techcombank",
                existing_account_masked: null,
                existing_bank_name: null,
              },
              {
                row_index: 5,
                classification: "UNMATCHED",
                match_by: null,
                match_count: 0,
                entry_id: null,
                worker_id: null,
                employee_code: null,
                factory_employee_code: null,
                worker_name: null,
                input_worker_name: "Người Lạ",
                account_number: "0444555666",
                account_holder_name: null,
                bank_raw: "BIDV",
                resolved_bank_id: "BIDV",
                resolved_bank_name: "BIDV",
                existing_account_masked: null,
                existing_bank_name: null,
              },
            ],
          },
        }),
      ),
    );
    assert.match(html, /Sẽ điền mới: 1/);
    assert.match(html, /Xung đột STK cũ: 1/);
    assert.match(html, /Trùng tên: 1/);
    assert.match(html, /Chưa khớp: 1/);
    assert.match(html, /Áp dụng nạp STK \(1\)/);
    assert.match(html, /wp-bank-backfill-sheet-select/);
    assert.match(html, /wp-bank-backfill-overwrite-opt-in/);
    assert.equal(BRAND_LEAK_RE.test(html), false);
  });

  it("renders factory_employee_code badge in Unified Ledger rows and Bank Backfill trigger near missing STK banner", () => {
    const ledgerHtml = renderToStaticMarkup(
      React.createElement(
        NotifyProvider,
        null,
        React.createElement(WorkdayPayrollUnifiedLedgerPanel, {
          selectedProjectId: "jahwa",
          selectedPayslipBatchId: PAYSLIP_BATCH_ID,
          canEdit: true,
          projects: [{ project_id: "jahwa", project_name: "Jahwa" }],
          initialSubTab: "ledger",
          initialLedgerFrame: {
            project_pay_period: {
              project_pay_period_id: PAY_PERIOD_ID,
              period_id: PERIOD_ID,
              project_id: "jahwa",
              project_name: "Jahwa",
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
            source_workday_batch_id: BATCH_ID,
            latest_monthly_payslip_batch_id: PAYSLIP_BATCH_ID,
            latest_monthly_payslip_status: "DRAFT",
            vendor_deductions_summary: [],
            totals: {
              total_workers: 1,
              hrp_workers: 1,
              vendor_workers: 0,
              missing_bank_count: 1,
              overpaid_weekly_warning_count: 0,
              total_system_advance_vnd: "0",
              total_weekly_paid_vnd: "0",
              total_prev_negative_carryover_vnd: "0",
              total_hrp_deductions_vnd: "0",
              total_vendor_deductions_vnd: "0",
            },
            rows: [
              {
                row_index: 1,
                worker_id: null,
                worker_entry_id: ENTRY_ID_1,
                source_workday_row_id: ROW_ID,
                worker_code: "NLD-001",
                employee_code: "EMP-001",
                factory_employee_code: "W22603520",
                full_name: "Nguyễn Văn A",
                recruiter_id: null,
                recruiter_name: null,
                provider_type: "hrp",
                vendor_id: null,
                vendor_name: null,
                hire_date: "2026-09-01",
                leave_date: null,
                employment_status: "ON",
                bank_account_number: null,
                bank_name: null,
                bank_account_holder_name: null,
                has_valid_bank: false,
                bcc_total_workdays: 10,
                bcc_total_hours: 80,
                bcc_hc_workdays: 10,
                bcc_cn_workdays: 0,
                bcc_holiday_workdays: 0,
                bcc_prev_month_workdays: 0,
                bcc_shift_hours: null,
                bcc_confirmation_state: null,
                system_advance_deduction_vnd: "0",
                system_advance_disbursed_vnd: "0",
                system_advance_approved_unpaid_vnd: "0",
                approved_advance_count: 0,
                advances: [],
                weekly_paid_w1_vnd: "0",
                weekly_paid_w2_vnd: "0",
                weekly_paid_w3_vnd: "0",
                weekly_paid_w4_vnd: "0",
                weekly_paid_w5_vnd: "0",
                system_weekly_paid_total_vnd: "0",
                weekly_published_unpaid_vnd: "0",
                weekly_paid_hours: 0,
                weekly_vs_bcc_diff_hours: null,
                overpaid_weekly_warning: false,
                prev_negative_carryover_vnd: "0",
                prev_negative_carryover_ids: [],
                uniform_gear_deduction_vnd: "0",
                late_penalty_deduction_vnd: "0",
                vendor_routed_deduction_vnd: "0",
              },
            ],
          },
        }),
      ),
    );
    assert.match(ledgerHtml, /NM: W22603520/);
    assert.equal(BRAND_LEAK_RE.test(ledgerHtml), false);

    const bankHtml = renderToStaticMarkup(
      React.createElement(
        NotifyProvider,
        null,
        React.createElement(WorkdayPayrollUnifiedLedgerPanel, {
          selectedProjectId: "jahwa",
          selectedPayslipBatchId: PAYSLIP_BATCH_ID,
          canEdit: true,
          projects: [{ project_id: "jahwa", project_name: "Jahwa" }],
          initialSubTab: "bank-order",
          initialBankPayout: {
            payslip_batch_id: PAYSLIP_BATCH_ID,
            project_id: "jahwa",
            project_name: "Jahwa",
            period_id: PERIOD_ID,
            period_code: "2026-11",
            period_label: "Tháng 11/2026",
            batch_status: "DRAFT",
            revision: 1,
            payable_with_bank: [],
            missing_bank_warnings: [
              {
                payslip_row_id: ROW_ID,
                worker_id: null,
                worker_entry_id: ENTRY_ID_1,
                worker_code: "NLD-001",
                employee_code: "W22603520",
                full_name: "Nguyễn Văn A",
                recruiter_name: null,
                amount_vnd: "5000000",
                account_number: null,
                bank_name: null,
                missing_fields: ["account_number"],
                provider_type_snapshot: "hrp",
              },
            ],
            excluded_non_payable_count: 0,
            excluded_vendor_count: 0,
            totals: {
              payable_with_bank_count: 0,
              payable_with_bank_vnd: "0",
              missing_bank_count: 1,
              missing_bank_vnd: "5000000",
            },
          },
        }),
      ),
    );
    assert.match(bankHtml, /wp-w4-open-bank-backfill-btn/);
    assert.match(bankHtml, /wp-w4-banner-bank-backfill-btn/);
    assert.match(bankHtml, /Nạp STK từ Excel/);
    assert.equal(BRAND_LEAK_RE.test(bankHtml), false);
  });
});
