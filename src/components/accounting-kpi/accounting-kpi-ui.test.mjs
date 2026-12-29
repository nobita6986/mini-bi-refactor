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
export function usePathname() { return "/finance/accounting-kpi"; }
export function useSearchParams() { return new URLSearchParams(); }`,
        shortCircuit: true,
      };
    }
    if (url === "mock:lucide-react") {
      return {
        format: "module",
        source: `import { createElement } from "react";
const makeIcon = (name) => function Icon(props) { return createElement("svg", { "data-icon": name, ...props }); };
export const ArrowLeft = makeIcon("ArrowLeft");
export const ChevronDown = makeIcon("ChevronDown");
export const ChevronRight = makeIcon("ChevronRight");
export const Download = makeIcon("Download");
export const Lock = makeIcon("Lock");
export const RefreshCw = makeIcon("RefreshCw");
export const ShieldCheck = makeIcon("ShieldCheck");
export const Unlock = makeIcon("Unlock");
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
  accountingKpiMilestoneBadgeMeta,
  accountingKpiScoreTone,
  buildAccountingKpiExportUrl,
  buildAccountingKpiListUrl,
  extractSnapshotMetricRows,
  formatKpiScore,
  summarizeAccountingKpiSnapshots,
} = await import("@/components/accounting-kpi/accounting-kpi-ui-model");
const { AccountingKpiWorkspace } = await import(
  "@/components/accounting-kpi/accounting-kpi-workspace"
);

function makeSampleSnapshots() {
  return [
    {
      snapshot_id: "snap-pa-1",
      period_code: "2026-12",
      period_id: "p-1",
      accountant_app_user_id: "u-pa-1",
      accountant_name: "Trần Thị Kế Toán",
      employee_code: "KT-01",
      role_kind: "PROJECT_ACCOUNTANT",
      total_score: 92.5,
      metric_scores_json: {
        workday_publish_timeliness: {
          label: "1. Đúng hạn chốt công & mở check công",
          weight: 25,
          score: 25,
          on_time_count: 2,
          late_count: 0,
          missing_count: 0,
          total_count: 2,
          no_data: false,
        },
        workday_check_and_dispute_sla: {
          label: "2. Đúng hạn check công & xử lý khiếu nại",
          weight: 20,
          score: 20,
          check_on_time_count: 2,
          check_late_count: 0,
          check_missing_count: 0,
          dispute_on_time_count: 1,
          dispute_total_count: 1,
          on_time_count: 3,
          total_count: 3,
          no_data: false,
        },
        payslip_publish_timeliness: {
          label: "3. Đúng hạn phát hành bảng lương",
          weight: 25,
          score: 20,
          on_time_count: 1,
          late_count: 1,
          missing_count: 0,
          total_count: 2,
          no_data: false,
        },
        payroll_and_advance_accuracy: {
          label: "4. Độ chính xác bảng lương & đối khớp ứng lương",
          weight: 15,
          score: 12.5,
          total_rows: 10,
          error_rows: 1,
          advance_mismatch_rows: 1,
          unmatched_rows: 0,
          disputed_payslip_rows: 0,
          compensated_recon_rows: 0,
          no_data: false,
        },
        advance_approval_and_vendor_reconcile: {
          label: "5. Đúng hạn duyệt ứng lương & đối soát Vendor",
          weight: 15,
          score: 15,
          sla_hours: 24,
          advance_on_time_count: 4,
          advance_total_count: 4,
          vendor_reconcile_done_count: 1,
          vendor_reconcile_total_count: 1,
          no_data: false,
        },
      },
      project_breakdown_json: [
        {
          project_id: "PRJ_ALPHA",
          project_name: "Dự án Alpha",
          cycle_status: "PAID",
          cutoff_due_date: "2026-12-31",
          workday_published_at: "2026-12-31T08:00:00.000Z",
          workday_status: "ON_TIME",
          check_deadline_at: "2027-01-03T08:00:00.000Z",
          workday_finalized_at: "2027-01-03T09:00:00.000Z",
          check_status: "ON_TIME",
          payslip_due_date: "2027-01-05",
          payslip_published_at: "2027-01-06T08:00:00.000Z",
          payslip_status: "LATE",
          payslip_total_rows: 10,
          payslip_error_rows: 1,
          advance_mismatch_rows: 1,
          dispute_total_count: 1,
          dispute_on_time_count: 1,
          advance_total_count: 4,
          advance_on_time_count: 4,
          vendor_reconcile_total: 1,
          vendor_reconcile_done: 1,
        },
      ],
      is_stale: true,
      is_locked: false,
      locked_at: null,
      locked_by_app_user_id: null,
      locked_by_name: null,
      lock_reason: null,
      computed_at: "2027-01-11T08:00:00.000Z",
      computed_by_app_user_id: "u-admin",
      computed_by_name: "Admin",
      source_fingerprint: "fp-1",
    },
    {
      snapshot_id: "snap-disb-1",
      period_code: "2026-12",
      period_id: "p-1",
      accountant_app_user_id: "u-disb-1",
      accountant_name: "Nguyễn Thị Quỳnh",
      employee_code: "KT-02",
      role_kind: "DISBURSING_ACCOUNTANT",
      total_score: 100,
      metric_scores_json: {
        payroll_payout_timeliness: {
          label: "1. Đúng hạn chi thanh toán lương dự án",
          weight: 40,
          score: 40,
          on_time_count: 2,
          late_count: 0,
          unpaid_count: 0,
          total_count: 2,
          payment_evidence_count: 2,
          no_data: false,
        },
        salary_advance_disbursement_sla: {
          label: "2. Đúng hạn giải ngân ứng lương NLĐ",
          weight: 35,
          score: 35,
          sla_hours: 24,
          on_time_count: 5,
          late_count: 0,
          unpaid_count: 0,
          total_count: 5,
          bill_uploaded_count: 0,
          optional_bill_penalty_applied: false,
          no_data: false,
        },
        vendor_ap_tax_and_disburse_tasks: {
          label: "3. Đúng hạn công nợ Vendor, Thuế & phiếu chi",
          weight: 25,
          score: 25,
          vendor_ap_on_time_count: 3,
          vendor_ap_total_count: 3,
          tax_settled_count: 1,
          tax_total_count: 1,
          disburse_task_on_time_count: 2,
          disburse_task_total_count: 2,
          no_data: false,
        },
      },
      project_breakdown_json: [
        {
          project_id: "PRJ_ALPHA",
          project_name: "Dự án Alpha",
          cycle_status: "PAID",
          payslip_published_at: "2027-01-05T08:00:00.000Z",
          payout_due_date: "2027-01-10",
          payroll_paid_at: "2027-01-10T09:00:00.000Z",
          payout_status: "ON_TIME",
          has_payment_evidence: true,
        },
      ],
      is_stale: false,
      is_locked: false,
      locked_at: null,
      locked_by_app_user_id: null,
      locked_by_name: null,
      lock_reason: null,
      computed_at: "2027-01-11T08:00:00.000Z",
      computed_by_app_user_id: "u-admin",
      computed_by_name: "Admin",
      source_fingerprint: "fp-2",
    },
  ];
}

describe("Accounting KPI Quantitative Dashboard UI Model & SSR", () => {
  it("builds list/export URLs, summarizes scoreboard, and enforces Owner Decision #5 optional bill display", () => {
    assert.equal(
      buildAccountingKpiListUrl("2026-12", "PROJECT_ACCOUNTANT"),
      "/api/finance/accounting-kpi?period_code=2026-12&role_kind=PROJECT_ACCOUNTANT",
    );
    assert.equal(
      buildAccountingKpiExportUrl("2026-12", "ALL"),
      "/api/finance/accounting-kpi/export?period_code=2026-12",
    );
    assert.equal(accountingKpiScoreTone(95), "success");
    assert.equal(accountingKpiScoreTone(78), "primary");
    assert.equal(accountingKpiScoreTone(62), "warning");
    assert.equal(accountingKpiScoreTone(45), "danger");
    assert.equal(formatKpiScore(92.5), "92.5");
    assert.equal(accountingKpiMilestoneBadgeMeta("ON_TIME").tone, "success");
    assert.equal(accountingKpiMilestoneBadgeMeta("LATE").tone, "danger");

    const snaps = makeSampleSnapshots();
    const sum = summarizeAccountingKpiSnapshots(snaps);
    assert.equal(sum.totalCount, 2);
    assert.equal(sum.avgScore, 96.25);
    assert.equal(sum.projectAccountantCount, 1);
    assert.equal(sum.disbursingAccountantCount, 1);
    assert.equal(sum.staleCount, 1);

    const paMetrics = extractSnapshotMetricRows(snaps[0]);
    assert.equal(paMetrics.length, 5);
    const disbMetrics = extractSnapshotMetricRows(snaps[1]);
    assert.equal(disbMetrics.length, 3);
    assert.match(disbMetrics[1].note ?? "", /không trừ điểm ảnh bill tùy chọn/);
  });

  it("renders Admin/BoD view with Stale banner, Recompute, Lock, Export, and expanded per-project drill-down", () => {
    const snaps = makeSampleSnapshots();
    const html = renderToStaticMarkup(
      React.createElement(AccountingKpiWorkspace, {
        initialResult: {
          period_code: "2026-12",
          period_id: "p-1",
          start_date: "2026-12-01",
          end_date: "2026-12-31",
          access: {
            app_user_id: "u-admin",
            display_name: "Admin",
            can_compute: true,
            can_lock: true,
            can_view_all: true,
            view_scope: "ALL",
            is_project_accountant: false,
            is_disbursing_accountant: false,
          },
          is_locked: false,
          has_stale_snapshots: true,
          snapshots: snaps,
        },
        initialExpandedSnapshotId: "snap-disb-1",
      }),
    );

    assert.ok(html.includes('data-testid="accounting-kpi-workspace"'));
    assert.ok(html.includes("Toàn phòng Kế toán"));
    assert.ok(html.includes('data-testid="akpi-stale-banner"'));
    assert.ok(html.includes('data-testid="akpi-recompute-btn"'));
    assert.ok(html.includes('data-testid="akpi-lock-btn"'));
    assert.ok(html.includes('data-testid="akpi-export-btn"'));
    assert.ok(html.includes("/api/finance/accounting-kpi/export?period_code=2026-12"));
    assert.ok(html.includes("Trần Thị Kế Toán"));
    assert.ok(html.includes("Nguyễn Thị Quỳnh"));
    assert.ok(html.includes("không trừ điểm ảnh bill ứng lương tùy chọn"));
    assert.ok(html.includes('data-testid="akpi-drilldown-panel-snap-disb-1"'));
    assert.ok(html.includes("Dự án Alpha"));
    assert.ok(html.includes("35/35"));
    assert.ok(html.includes("Đã đính kèm UNC"));
  });

  it("hides Recompute & Lock buttons for SELF-scope accountant and enforces page/UI hygiene", () => {
    const snaps = [makeSampleSnapshots()[0]];
    const selfHtml = renderToStaticMarkup(
      React.createElement(AccountingKpiWorkspace, {
        initialResult: {
          period_code: "2026-12",
          period_id: "p-1",
          start_date: "2026-12-01",
          end_date: "2026-12-31",
          access: {
            app_user_id: "u-pa-1",
            display_name: "Trần Thị Kế Toán",
            can_compute: false,
            can_lock: false,
            can_view_all: false,
            view_scope: "SELF",
            is_project_accountant: true,
            is_disbursing_accountant: false,
          },
          is_locked: true,
          has_stale_snapshots: false,
          snapshots: snaps.map((s) => ({
            ...s,
            is_locked: true,
            is_stale: false,
            locked_by_name: "BGĐ",
            lock_reason: "Chốt thưởng tháng 12",
          })),
        },
        initialExpandedSnapshotId: "snap-pa-1",
      }),
    );

    assert.ok(selfHtml.includes("KPI cá nhân"));
    assert.ok(selfHtml.includes('data-testid="akpi-locked-banner"'));
    assert.ok(selfHtml.includes("Chốt thưởng tháng 12"));
    assert.equal(selfHtml.includes('data-testid="akpi-recompute-btn"'), false);
    assert.equal(selfHtml.includes('data-testid="akpi-lock-btn"'), false);
    assert.ok(selfHtml.includes('data-testid="akpi-drilldown-panel-snap-pa-1"'));
    assert.ok(selfHtml.includes("Lệch ứng: 1"));

    for (const relPath of [
      "src/components/accounting-kpi/accounting-kpi-ui-model.ts",
      "src/components/accounting-kpi/accounting-kpi-workspace.tsx",
      "src/app/finance/accounting-kpi/page.tsx",
    ]) {
      const src = readFileSync(path.join(repoRoot, relPath), "utf8");
      for (const forbidden of [
        "localStorage",
        "sessionStorage",
        "window.confirm",
        "transition-all",
        "animate-spin",
        "animate-bounce",
        "animate-ping",
      ]) {
        assert.equal(src.includes(forbidden), false, `${relPath} contains ${forbidden}`);
      }
    }

    const pageSrc = readFileSync(
      path.join(repoRoot, "src/app/finance/accounting-kpi/page.tsx"),
      "utf8",
    );
    assert.match(pageSrc, /decideSessionPageAccess/);
    assert.match(pageSrc, /resolveInternalBiPartnerBlock/);
    assert.match(pageSrc, /AccessDenied/);
  });
});
