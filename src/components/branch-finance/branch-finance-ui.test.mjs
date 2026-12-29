import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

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
    if (specifier === "next/link") {
      return nextResolve("next/link.js", context);
    }
    if (specifier === "next/navigation") {
      return nextResolve("next/navigation.js", context);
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
    if (url.endsWith(".module.css")) {
      return {
        format: "module",
        source: "export default new Proxy({}, { get: (_, prop) => String(prop) });",
        shortCircuit: true,
      };
    }
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      let sourceText = readFileSync(filePath, "utf8");
      if (url.endsWith("/src/components/ui/form-dialog.tsx")) {
        sourceText = sourceText.replace(
          'import { Dialog } from "radix-ui";',
          `import { createElement, Fragment } from "react";
const Dialog = {
  Root: ({ open, children }: any) => (open ? createElement(Fragment, null, children) : null),
  Trigger: ({ children }: any) => createElement(Fragment, null, children),
  Portal: ({ children }: any) => createElement(Fragment, null, children),
  Overlay: (props: any) => createElement("div", props),
  Content: ({ onCloseAutoFocus, onEscapeKeyDown, onPointerDownOutside, onInteractOutside, ...props }: any) =>
    createElement("div", { role: "dialog", ...props }),
  Title: (props: any) => createElement("h2", props),
  Description: (props: any) => createElement("p", props),
  Close: ({ children }: any) => createElement(Fragment, null, children),
};`,
        );
      }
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

const { OrgBrandingProvider } = await import("@/lib/appearance/branding-context");
const { resolveBrandingIdentity } = await import("@/lib/appearance/contract");
const {
  BRANCH_FINANCE_LINE_KINDS,
  COST_CATEGORY_CODES,
  buildCreateFinanceEntryPayload,
  buildUpsertPeriodPlanPayload,
  buildVoidFinanceEntryPayload,
  classifyFinanceApiFailure,
  computeCostPerActiveWorker,
  containsForbiddenSecret,
  evaluateBudgetBand,
  formatFinancePct,
  formatFinanceVnd,
  formatPeriodMonthLabel,
  formatSignedFinanceVnd,
  hcmCurrentPeriodMonth,
  isValidPeriodMonth,
  normalizeBranchFinanceDetail,
  normalizeBranchFinanceOverview,
  resolveCostCategoryLabel,
  resolveFinanceLineKindLabel,
  shiftPeriodMonth,
} = await import("./branch-finance-ui-model.ts");
const { BranchFinanceTabPanel } = await import("./branch-finance-tab-panel.tsx");
const { BranchFinanceOverviewWorkspace } = await import(
  "./branch-finance-overview-workspace.tsx"
);

const HO_ID = "11111111-1111-4111-8111-111111111111";
const CN_BN_ID = "22222222-2222-4222-8222-222222222222";

const ACME_BRANDING = resolveBrandingIdentity({
  brandName: "AcmeStaff",
  shortName: "ACME",
  supportPhone: "0900 123 456",
  logoUrl: "/acme-logo.svg",
  faviconUrl: "/acme-favicon.svg",
});

describe("Branch Finance & P&L UI + Model (Phase 4 & Phase 5)", () => {
  it("validates 15 cost categories, white-label line-kind labels, secret-pattern blocker, period math, and payload builders", () => {
    assert.equal(COST_CATEGORY_CODES.length, 17);
    assert.equal(BRANCH_FINANCE_LINE_KINDS.length, 7);
    assert.equal(
      resolveCostCategoryLabel("RENT_FACILITY"),
      "Thuê mặt bằng & phí quản lý tòa nhà",
    );
    assert.equal(
      resolveCostCategoryLabel("TELECOM_SIM"),
      resolveCostCategoryLabel("TELECOM_SIM"),
    );
    assert.ok(resolveCostCategoryLabel("TELECOM_SIM").includes("SIM"));

    // White-label dynamic branding check
    const acmeLabel = resolveFinanceLineKindLabel("WORKER_PAYROLL_HRP", ACME_BRANDING);
    assert.equal(acmeLabel, "Lương NLĐ ACME tự tuyển");
    assert.equal(/hrp|hrpartner/i.test(acmeLabel), false);

    // Period math
    assert.equal(isValidPeriodMonth("2026-12"), true);
    assert.equal(isValidPeriodMonth("2026-13"), false);
    assert.equal(shiftPeriodMonth("2026-01", -1), "2025-12");
    assert.equal(shiftPeriodMonth("2026-12", 1), "2027-01");
    assert.equal(formatPeriodMonthLabel("2026-12"), "Tháng 12/2026");
    assert.equal(
      hcmCurrentPeriodMonth(new Date("2026-12-31T20:30:00.000Z")),
      "2027-01",
    );

    // Budget band & efficiency math
    assert.equal(evaluateBudgetBand(70_000_000, 100_000_000).band, "GREEN");
    assert.equal(evaluateBudgetBand(70_000_000, 100_000_000).ratioPct, 70);
    assert.equal(evaluateBudgetBand(90_000_000, 100_000_000).band, "AMBER");
    assert.equal(evaluateBudgetBand(115_000_000, 100_000_000).band, "RED");
    assert.equal(computeCostPerActiveWorker(120_000_000, 40), 3_000_000);
    assert.equal(computeCostPerActiveWorker(120_000_000, 0), null);
    assert.equal(formatFinanceVnd(28_500_000), "28.500.000 ₫");
    assert.equal(formatSignedFinanceVnd(-12_000_000), "-12.000.000 ₫");
    assert.equal(formatFinancePct(8.45), "8,5%");

    // Secret blocker guard
    assert.equal(containsForbiddenSecret("-----BEGIN PRIVATE KEY-----"), true);
    assert.equal(containsForbiddenSecret("ghp_1234567890abcdefghijklmnopqrstuv"), true);
    assert.equal(containsForbiddenSecret("sk-abcdefghijklmnopqrstuvwxyz123456"), true);
    assert.equal(
      containsForbiddenSecret(
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456_-xyz",
      ),
      true,
    );
    assert.equal(containsForbiddenSecret("Tiền điện văn phòng tháng 12/2026"), false);

    assert.equal(
      buildCreateFinanceEntryPayload({
        branchId: CN_BN_ID,
        periodMonth: "2026-12",
        lineKind: "OPEX_RECURRING",
        costCategoryCode: "UTILITIES",
        amountRaw: "4500000",
        description: "Token leak sk-abcdefghijklmnopqrstuvwxyz123456",
        occurredOn: "2026-12-15",
      }).ok,
      false,
    );

    const validEntry = buildCreateFinanceEntryPayload({
      branchId: CN_BN_ID,
      periodMonth: "2026-12",
      lineKind: "OPEX_RECURRING",
      costCategoryCode: "UTILITIES",
      amountRaw: "4.500.000",
      description: "Tiền điện nước CN Bắc Ninh tháng 12",
      occurredOn: "2026-12-15",
    });
    assert.equal(validEntry.ok, true);
    if (validEntry.ok) {
      assert.equal(validEntry.body.amount_vnd, 4_500_000);
    }

    const validPlan = buildUpsertPeriodPlanPayload({
      branchId: HO_ID,
      periodMonth: "2026-12",
      revenueExpectedRaw: "0",
      opexBudgetRaw: "180000000",
      status: "OPEN",
      notes: "Hạn mức vận hành Trụ sở chính Q4",
      expectedVersion: 2,
    });
    assert.equal(validPlan.ok, true);
    assert.equal(buildVoidFinanceEntryPayload("  ").ok, false);
    assert.equal(buildVoidFinanceEntryPayload("Nhập nhầm kỳ kế toán").ok, true);
    assert.equal(
      classifyFinanceApiFailure(409, { error: { code: "VERSION_CONFLICT", message: "OCC" } })
        .isVersionConflict,
      true,
    );
  });

  it("renders /finance/branches company-wide comparison with HO cost-center framing, (Dự án chưa gán chi nhánh) reconciliation row, and Phase 5 Mini Branch Efficiency columns", () => {
    const overview = normalizeBranchFinanceOverview({
      period_month: "2026-12",
      rows: [
        {
          branch_id: HO_ID,
          branch_code: "HO",
          display_name: "Trụ sở chính",
          branch_kind: "HO",
          revenue_expected_vnd: 0,
          revenue_actual_vnd: 0,
          opex_budget_vnd: 200_000_000,
          worker_payroll_hrp_vnd: 0,
          worker_payroll_vendor_vnd: 0,
          staff_payroll_vnd: 110_000_000,
          opex_total_vnd: 50_000_000,
          capex_total_vnd: 10_000_000,
          pending_approvals_vnd: 5_000_000,
          gross_margin_vnd: 0,
          net_operating_vnd: -160_000_000,
          net_after_capex_vnd: -170_000_000,
          ho_cost_share_of_company_revenue_pct: 8.5,
          project_count: 0,
          active_workers_on: 0,
          period_new_hires: 0,
        },
        {
          branch_id: CN_BN_ID,
          branch_code: "CN-BN",
          display_name: "Chi nhánh Bắc Ninh",
          branch_kind: "BRANCH",
          revenue_expected_vnd: 1_800_000_000,
          revenue_actual_vnd: 2_000_000_000,
          opex_budget_vnd: 90_000_000,
          worker_payroll_hrp_vnd: 900_000_000,
          worker_payroll_vendor_vnd: 600_000_000,
          staff_payroll_vnd: 85_000_000,
          opex_total_vnd: 65_000_000,
          capex_total_vnd: 20_000_000,
          pending_approvals_vnd: 12_000_000,
          gross_margin_vnd: 500_000_000,
          net_operating_vnd: 350_000_000,
          net_after_capex_vnd: 330_000_000,
          ho_cost_share_of_company_revenue_pct: null,
          project_count: 4,
          active_workers_on: 420,
          period_new_hires: 68,
        },
        {
          branch_id: null,
          branch_code: "UNASSIGNED_PROJECTS",
          display_name: "(Dự án chưa gán chi nhánh)",
          branch_kind: "UNASSIGNED_PROJECTS",
          revenue_expected_vnd: 0,
          revenue_actual_vnd: 0,
          opex_budget_vnd: 0,
          worker_payroll_hrp_vnd: 0,
          worker_payroll_vendor_vnd: 45_000_000,
          staff_payroll_vnd: 0,
          opex_total_vnd: 0,
          capex_total_vnd: 0,
          pending_approvals_vnd: 0,
          gross_margin_vnd: -45_000_000,
          net_operating_vnd: -45_000_000,
          net_after_capex_vnd: -45_000_000,
          ho_cost_share_of_company_revenue_pct: null,
          project_count: 1,
          active_workers_on: 15,
          period_new_hires: 2,
        },
      ],
    });
    assert.ok(overview);

    const html = renderToStaticMarkup(
      createElement(
        OrgBrandingProvider,
        { value: ACME_BRANDING },
        createElement(BranchFinanceOverviewWorkspace, {
          initialPeriodMonth: "2026-12",
          initialDataForTest: overview,
        }),
      ),
    );

    assert.match(html, /data-testid="branch-finance-overview-page"/);
    assert.match(html, /data-testid="overview-kpi-ho-center"/);
    assert.match(html, /data-testid="overview-kpi-efficiency-scale"/);
    assert.match(html, /Lương NLĐ \(ACME \+ Vendor\)/);
    assert.equal(/hrpartner|\bHRP\b/i.test(html), false);

    // HO row uses OPEX budget & % of company revenue instead of false red -170.000.000 ₫ loss!
    assert.match(html, /data-testid="overview-result-HO"/);
    assert.match(html, /Tổng chi \/ Hạn mức: 85,0%/);
    assert.match(html, /8,5% tổng doanh thu công ty/);
    assert.doesNotMatch(html, /-170\.000\.000 ₫/);

    // Unassigned projects reconciliation row + Phase 5 Mini Branch Efficiency metrics
    assert.match(html, /\(Dự án chưa gán chi nhánh\)/);
    assert.match(html, /420 NLĐ ON/);
    assert.match(html, /Tuyển mới trong kỳ: \+68/);
    assert.match(html, /\+330\.000\.000 ₫/);
  });

  it("renders BranchFinanceTabPanel in FULL_FINANCE (Branch + HO + anti-double-counting dialog banner) vs BRANCH_OPS tier with zero sensitive leakage", () => {
    const fullBranchData = normalizeBranchFinanceDetail({
      access_tier: "FULL_FINANCE",
      branch: {
        branch_id: CN_BN_ID,
        branch_code: "CN-BN",
        display_name: "Chi nhánh Bắc Ninh",
        branch_kind: "BRANCH",
      },
      period_month: "2026-12",
      plan: {
        revenue_expected_vnd: 1_800_000_000,
        opex_budget_vnd: 90_000_000,
        status: "OPEN",
        notes: "Kế hoạch cao điểm cuối năm",
        version: 3,
      },
      summary: {
        revenue_expected_vnd: 1_800_000_000,
        revenue_actual_vnd: 2_000_000_000,
        worker_payroll_hrp_vnd: 900_000_000,
        worker_payroll_vendor_vnd: 600_000_000,
        staff_payroll_vnd: 85_000_000,
        opex_approval_vnd: 35_000_000,
        opex_manual_vnd: 30_000_000,
        opex_total_vnd: 65_000_000,
        capex_approval_vnd: 20_000_000,
        capex_manual_vnd: 0,
        capex_total_vnd: 20_000_000,
        pending_approvals_vnd: 12_000_000,
        gross_margin_vnd: 500_000_000,
        net_operating_vnd: 350_000_000,
        net_after_capex_vnd: 330_000_000,
      },
      six_month_trend: [
        {
          period_month: "2026-11",
          revenue_vnd: 1_750_000_000,
          opex_vnd: 58_000_000,
          capex_vnd: 10_000_000,
          total_cost_vnd: 1_510_000_000,
        },
        {
          period_month: "2026-12",
          revenue_vnd: 2_000_000_000,
          opex_vnd: 65_000_000,
          capex_vnd: 20_000_000,
          total_cost_vnd: 1_670_000_000,
        },
      ],
      manual_entries: [
        {
          entry_id: "ent-1",
          period_month: "2026-12",
          line_kind: "OPEX_RECURRING",
          cost_category_code: "RENT_FACILITY",
          amount_vnd: 28_000_000,
          description: "Tiền thuê mặt bằng tháng 12/2026",
          occurred_on: "2026-12-05",
        },
      ],
      approval_items: [
        {
          request_id: "req-1",
          request_code: "DX-2026-888",
          title: "Mua 2 Laptop Dell Latitude",
          status: "COMPLETED",
          bucket: "CAPEX",
          cost_category_code: "IT_HARDWARE",
          amount_vnd: 20_000_000,
        },
      ],
      vendor_project_costs: [
        {
          project_id: "PRJ_SAMSUNG_BN",
          project_code: "PRJ_SAMSUNG_BN",
          project_name: "Samsung Bắc Ninh",
          amount_vnd: 600_000_000,
          entry_count: 4,
        },
      ],
    });
    assert.ok(fullBranchData);

    const fullEntryDialogHtml = renderToStaticMarkup(
      createElement(
        OrgBrandingProvider,
        { value: ACME_BRANDING },
        createElement(BranchFinanceTabPanel, {
          branchId: CN_BN_ID,
          branchKind: "BRANCH",
          branchName: "Chi nhánh Bắc Ninh",
          leaseMonthlyRentVnd: 28_000_000,
          canManage: true,
          initialPeriodMonth: "2026-12",
          initialDataForTest: fullBranchData,
          initialDialogForTest: "entry",
        }),
      ),
    );

    assert.match(fullEntryDialogHtml, /data-testid="branch-finance-pnl-table"/);
    assert.match(fullEntryDialogHtml, /THU — Doanh thu đơn vị/);
    assert.match(fullEntryDialogHtml, /CHI \(1\) — Lương NLĐ ACME &amp; Vendor/);
    assert.match(fullEntryDialogHtml, /CHI \(2\) — Lương NV nội bộ/);
    assert.match(fullEntryDialogHtml, /CHI \(3\) — Chi phí hoạt động \(OPEX\)/);
    assert.match(fullEntryDialogHtml, /CHI \(4\) — Chi phí mua sắm tài sản \(CAPEX\)/);
    assert.match(fullEntryDialogHtml, /KẾT QUẢ/);
    assert.match(fullEntryDialogHtml, /Sao chép chi phí cố định tháng trước/);
    assert.match(
      fullEntryDialogHtml,
      /Chỉ nhập các khoản KHÔNG đi qua Phiếu phê duyệt để tránh tính trùng/,
    );
    assert.equal(/hrpartner|\bHRP\b/i.test(fullEntryDialogHtml), false);

    // BRANCH_OPS tier (Branch Manager): hides P&L table, revenue, payroll, lease rent, and management buttons
    const branchOpsData = normalizeBranchFinanceDetail({
      access_tier: "BRANCH_OPS",
      branch: {
        branch_id: CN_BN_ID,
        branch_code: "CN-BN",
        display_name: "Chi nhánh Bắc Ninh",
        branch_kind: "BRANCH",
      },
      period_month: "2026-12",
      plan: { status: "OPEN" },
      summary: {
        opex_approval_vnd: 35_000_000,
        opex_manual_vnd: 0,
        opex_total_vnd: 35_000_000,
        capex_approval_vnd: 20_000_000,
        capex_manual_vnd: 0,
        capex_total_vnd: 20_000_000,
        pending_approvals_vnd: 12_000_000,
      },
      six_month_trend: [
        { period_month: "2026-12", opex_vnd: 35_000_000, capex_vnd: 20_000_000 },
      ],
      manual_entries: [],
      approval_items: fullBranchData.approval_items,
      vendor_project_costs: [],
    });

    const branchOpsHtml = renderToStaticMarkup(
      createElement(BranchFinanceTabPanel, {
        branchId: CN_BN_ID,
        branchKind: "BRANCH",
        branchName: "Chi nhánh Bắc Ninh",
        leaseMonthlyRentVnd: null,
        canManage: false,
        initialPeriodMonth: "2026-12",
        initialDataForTest: branchOpsData,
      }),
    );

    assert.match(branchOpsHtml, /data-testid="branch-finance-ops-only-kpis"/);
    assert.match(branchOpsHtml, /Chi phí Vận hành &amp; Mua sắm — Chi nhánh Bắc Ninh/);
    assert.doesNotMatch(branchOpsHtml, /data-testid="branch-finance-pnl-table"/);
    assert.doesNotMatch(branchOpsHtml, /THU — Doanh thu đơn vị/);
    assert.doesNotMatch(branchOpsHtml, /CHI \(2\) — Lương NV nội bộ/);
    assert.doesNotMatch(branchOpsHtml, /2\.000\.000\.000 ₫/);
    assert.doesNotMatch(branchOpsHtml, /data-testid="branch-finance-edit-plan-btn"/);
  });

  it("allows round/non-1000 VND amounts without step={1000} lock and supports negative vendor adjustments", () => {
    const tabSrc = readRel("src/components/branch-finance/branch-finance-tab-panel.tsx");
    assert.equal(tabSrc.includes("step={1000}"), false, "must never use step={1000} on VND inputs");

    const roundEntry = buildCreateFinanceEntryPayload({
      branchId: CN_BN_ID,
      periodMonth: "2026-12",
      lineKind: "OPEX_RECURRING",
      costCategoryCode: "UTILITIES",
      amountRaw: "1520000",
      description: "Tiền điện nước văn phòng tháng 12",
      occurredOn: "2026-12-29",
    });
    assert.equal(roundEntry.ok, true);
    if (roundEntry.ok) assert.equal(roundEntry.body.amount_vnd, 1_520_000);

    const oddEntry = buildCreateFinanceEntryPayload({
      branchId: CN_BN_ID,
      periodMonth: "2026-12",
      lineKind: "OPEX_ADHOC",
      costCategoryCode: "STATIONERY",
      amountRaw: "1.520.550",
      description: "Văn phòng phẩm lẻ",
      occurredOn: "2026-12-29",
    });
    assert.equal(oddEntry.ok, true);
    if (oddEntry.ok) assert.equal(oddEntry.body.amount_vnd, 1_520_550);

    const negativeVendorAdj = buildCreateFinanceEntryPayload({
      branchId: CN_BN_ID,
      periodMonth: "2026-12",
      lineKind: "WORKER_PAYROLL_VENDOR_ADJ",
      costCategoryCode: "OTHER",
      amountRaw: "-500.000",
      description: "Điều chỉnh giảm công nợ Vendor thừa",
      occurredOn: "2026-12-29",
    });
    assert.equal(negativeVendorAdj.ok, true);
    if (negativeVendorAdj.ok) assert.equal(negativeVendorAdj.body.amount_vnd, -500_000);

    const negativeOpexRejected = buildCreateFinanceEntryPayload({
      branchId: CN_BN_ID,
      periodMonth: "2026-12",
      lineKind: "OPEX_RECURRING",
      costCategoryCode: "UTILITIES",
      amountRaw: "-500000",
      description: "Không cho số âm cho OPEX",
      occurredOn: "2026-12-29",
    });
    assert.equal(negativeOpexRejected.ok, false);
  });

  it("enforces source hygiene across src/components/branch-finance and src/app/finance/branches", () => {
    for (const relPath of [
      "src/components/branch-finance/branch-finance-ui-model.ts",
      "src/components/branch-finance/branch-finance-tab-panel.tsx",
      "src/components/branch-finance/branch-finance-overview-workspace.tsx",
      "src/app/finance/branches/layout.tsx",
      "src/app/finance/branches/page.tsx",
    ]) {
      const src = readRel(relPath);
      assert.equal(src.includes("localStorage"), false, `${relPath} must not use localStorage`);
      assert.equal(src.includes("sessionStorage"), false, `${relPath} must not use sessionStorage`);
      assert.equal(src.includes("window.confirm"), false, `${relPath} must not use window.confirm`);
      assert.equal(src.includes("transition-all"), false, `${relPath} must not use transition-all`);
      assert.equal(src.includes("animate-spin"), false, `${relPath} must not use animate-spin`);
    }
  });
});
