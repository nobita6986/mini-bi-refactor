import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import ExcelJS from "exceljs";

import {
  buildPartnerMessageDraftFallback,
  extractAiPrecheckCardData,
  resolveApprovalSourceLabel,
} from "../../components/approvals/approval-hub-ui-model.ts";
import { resolveAdminBreadcrumbs } from "../admin/admin-navigation.ts";
import {
  buildAssignEmployeeToBranchPayload,
  buildMatrixLegendItems,
  mapBranchAdminMutationError,
} from "../attendance/attendance-monthly-matrix-ui-model.ts";
import { buildAttendanceMonthlyMatrixXlsx } from "../attendance/attendance-monthly-matrix-xlsx.ts";
import {
  bulletinUiErrorMessage,
  createEmptyBulletinFormValues,
} from "../bulletins/bulletin-ui-model.ts";
import { formatBulletinDefaultAuthor } from "../bulletins/contract.ts";
import { resolveQuickLaunchShortLabel } from "../home/home-contract.ts";
import { buildApplicationsExportXlsx } from "../recruitment-posts/applications-export-xlsx.ts";
import { buildSalaryAdvanceExportXlsx } from "../salary-advance/salary-advance-export.ts";
import { buildVendorFinanceBulkTemplateXlsx } from "../vendor-finance/bulk-import-xlsx.ts";
import { buildPartnerReconciliationExportXlsx } from "../workday-payroll/partner-export-xlsx.ts";
import { buildPartnerExportWorkbook } from "../workday-payroll/recon-service.ts";
import { buildWorkdayPayrollTemplateXlsx } from "../workday-payroll/template-xlsx.ts";
import { buildWorkerAttendanceReconciliationXlsx } from "../worker-attendance/export-xlsx.ts";
import {
  OFFICIAL_BOD_HOTLINE_DISPLAY,
  OFFICIAL_BOD_HOTLINE_TEL,
} from "../worker-complaints/ui-model.ts";
import {
  DEFAULT_BI_BRAND_NAME,
  DEFAULT_BI_SHORT_NAME,
  DEFAULT_BI_SUPPORT_HOTLINE,
  formatHotlineHref,
  resolveBrandingIdentity,
} from "./contract.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const ACME = Object.freeze({
  brandName: "AcmeStaff",
  shortName: "ACME",
  companyLegalName: "Acme Staffing JSC",
  supportHotline: "1900 8888",
});

const LEAK_PATTERN = /hr\s*partner|\bHRP\b|0366[\s.-]?060[\s.-]?116|0366060116/i;

function assertNoDefaultBrandLeak(text, label) {
  assert.equal(
    LEAK_PATTERN.test(text),
    false,
    `Expected zero HRPartner/HRP/0366 leaks in ${label}, got: ${text}`,
  );
}

async function readWorkbookText(bytes) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  const cells = [];
  for (const ws of wb.worksheets) {
    ws.eachRow((row) => {
      row.eachCell((cell) => {
        if (cell.value !== null && cell.value !== undefined) {
          cells.push(String(cell.value));
        }
      });
    });
  }
  return { creator: wb.creator ?? "", text: cells.join("\n") };
}

function walkSourceFiles(relDir, out = []) {
  const abs = path.join(ROOT, relDir);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      walkSourceFiles(rel, out);
    } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name) && !entry.name.endsWith(".test.mjs")) {
      out.push(rel);
    }
  }
  return out;
}

describe("white-label branding sweep", () => {
  it("resolves helpers & templates with custom tenant branding and zero default brand leaks", () => {
    assert.deepEqual(resolveBrandingIdentity(ACME), ACME);
    assert.equal(resolveBrandingIdentity(null).brandName, DEFAULT_BI_BRAND_NAME);
    assert.equal(resolveBrandingIdentity(undefined).shortName, DEFAULT_BI_SHORT_NAME);

    // Hotline formatter & default constant linkage
    assert.equal(formatHotlineHref("1900 8888"), "tel:19008888");
    assert.equal(formatHotlineHref("+84 211-221.6999"), "tel:+842112216999");
    assert.equal(formatHotlineHref(""), "");
    assert.equal(OFFICIAL_BOD_HOTLINE_DISPLAY, DEFAULT_BI_SUPPORT_HOTLINE);
    assert.equal(`tel:${OFFICIAL_BOD_HOTLINE_TEL}`, formatHotlineHref(DEFAULT_BI_SUPPORT_HOTLINE));

    // Approval recon partner message fallback & labels
    const reconData = {
      period: { label: "Tháng 12/2026", period_code: "2026-12" },
      items: [
        {
          worker_id: "w-1",
          worker_code: "NLD-001",
          worker_name: "Nguyễn Văn A",
          decision_code: "FORWARD_PARTNER",
          reason_text: "Thiếu 1 công",
        },
      ],
    };
    const acmeDraft = buildPartnerMessageDraftFallback("DX-2026-001", reconData, ACME);
    assert.ok(acmeDraft);
    assert.match(acmeDraft, /AcmeStaff đề nghị Quý Đối tác/);
    assertNoDefaultBrandLeak(acmeDraft, "buildPartnerMessageDraftFallback(ACME)");

    const defaultDraft = buildPartnerMessageDraftFallback("DX-2026-001", reconData);
    assert.match(defaultDraft ?? "", /HRPartner đề nghị Quý Đối tác/);

    const aiCard = extractAiPrecheckCardData(
      { request: { request_code: "DX-2026-002", template_code: "WORKDAY_RECONCILIATION" }, tasks: [] },
      reconData,
      ACME,
    );
    assert.match(aiCard?.partner_message_draft ?? "", /AcmeStaff đề nghị Quý Đối tác/);
    assertNoDefaultBrandLeak(aiCard?.partner_message_draft ?? "", "extractAiPrecheckCardData(ACME)");

    assert.equal(resolveApprovalSourceLabel("STAFF_SALARY_ADVANCE", ACME), "Ứng lương NV ACME");
    assert.equal(resolveApprovalSourceLabel("STAFF_SALARY_ADVANCE"), "Ứng lương NV HRP");

    // Bulletins
    const acmeAuthor = formatBulletinDefaultAuthor(ACME);
    assert.match(acmeAuthor, /AcmeStaff/);
    assertNoDefaultBrandLeak(acmeAuthor, "formatBulletinDefaultAuthor(ACME)");
    assert.equal(createEmptyBulletinFormValues(ACME).authorDisplay, acmeAuthor);

    const acmeForbidden = bulletinUiErrorMessage("BULLETIN_FORBIDDEN", ACME);
    assert.match(acmeForbidden, /Bản tin AcmeStaff/);
    assertNoDefaultBrandLeak(acmeForbidden, "bulletinUiErrorMessage(ACME)");
    assertNoDefaultBrandLeak(bulletinUiErrorMessage("BULLETIN_UNAVAILABLE"), "bulletinUiErrorMessage(default)");

    // Home quick launch & admin breadcrumbs
    assert.equal(resolveQuickLaunchShortLabel("attendance-report", "Chấm công", ACME), "Chấm công ACME");
    assert.equal(resolveQuickLaunchShortLabel("bulletins", "Bản tin", ACME), "Bản tin ACME");
    assert.deepEqual(resolveAdminBreadcrumbs("/admin/attendance", undefined, ACME), [
      { label: "Công & Phép" },
      { label: "Báo cáo chấm công ACME" },
    ]);

    // Attendance monthly matrix legend & branch messages
    const legendText = buildMatrixLegendItems(ACME).map((i) => i.description).join("\n");
    assert.match(legendText, /HR ACME/);
    assertNoDefaultBrandLeak(legendText, "buildMatrixLegendItems(ACME)");

    const branchErr = mapBranchAdminMutationError(409, "ATTENDANCE_BRANCH_CODE_CONFLICT", ACME);
    assert.match(branchErr.message, /ACME/);
    assertNoDefaultBrandLeak(branchErr.message, "mapBranchAdminMutationError(ACME)");

    const assignErr = buildAssignEmployeeToBranchPayload({
      appUserId: "00000000-0000-4000-8000-000000000001",
      branch: null,
      idempotencyKey: "00000000-0000-4000-8000-000000000002",
      branding: ACME,
    });
    assert.equal(assignErr.ok, false);
    if (!assignErr.ok) {
      assert.match(assignErr.message, /ACME/);
      assertNoDefaultBrandLeak(assignErr.message, "buildAssignEmployeeToBranchPayload(ACME)");
    }
  });

  it("brands all Excel/XLSX builders with AcmeStaff/ACME and keeps function arity backward-compatible", async () => {
    assert.equal(buildWorkerAttendanceReconciliationXlsx.length, 1);

    const workbooks = [
      ["applications-export", await buildApplicationsExportXlsx([], ACME), "AcmeStaff"],
      ["salary-advance-export", await buildSalaryAdvanceExportXlsx([], ACME), "AcmeStaff"],
      ["partner-export", await buildPartnerReconciliationExportXlsx([], ACME), "AcmeStaff"],
      ["workday-template", await buildWorkdayPayrollTemplateXlsx({ period_code: "2026-12" }, ACME), "AcmeStaff"],
      ["worker-attendance-export", await buildWorkerAttendanceReconciliationXlsx([], ACME), "AcmeStaff"],
      ["vendor-finance-bulk-template", await buildVendorFinanceBulkTemplateXlsx({}, ACME), "ACME"],
      [
        "attendance-monthly-matrix",
        await buildAttendanceMonthlyMatrixXlsx(
          { year_month: "2026-12", from_date: "2026-12-01", to_date: "2026-12-01", calendar_days: [], items: [] },
          { branding: ACME },
        ),
        "AcmeStaff",
      ],
    ];

    for (const [name, bytes, expectedCreatorToken] of workbooks) {
      const { creator, text } = await readWorkbookText(bytes);
      assert.ok(creator.includes(expectedCreatorToken), `${name} creator expected ${expectedCreatorToken}, got ${creator}`);
      assertNoDefaultBrandLeak(creator, `${name}.creator`);
      assertNoDefaultBrandLeak(text, `${name}.cells`);
    }

    const reconBundle = await buildPartnerExportWorkbook({ period_code: "2026-12", rows: [] }, ACME);
    const reconInfo = await readWorkbookText(reconBundle.bytes);
    assert.ok(reconInfo.creator.includes("AcmeStaff"));
    assertNoDefaultBrandLeak(reconInfo.creator, "reconBundle.creator");

    // Verify all 7 export API routes wire getPublicOrgAppearance
    for (const routeRel of [
      "src/app/api/recruitment-posts/applications/export/route.ts",
      "src/app/api/salary-advance/requests/export/route.ts",
      "src/app/api/approvals/requests/[requestId]/partner-export/route.ts",
      "src/app/api/workday-payroll/template/route.ts",
      "src/app/api/worker-attendance/reconciliation/export/route.ts",
      "src/app/api/vendor-finance/entries/batch/template/route.ts",
      "src/app/api/admin/attendance/monthly-matrix/export/route.ts",
    ]) {
      const src = fs.readFileSync(path.join(ROOT, routeRel), "utf8");
      assert.match(src, /getPublicOrgAppearance/, `${routeRel} must resolve org branding`);
    }
  });

  it("enforces ZERO hardcoded 0366 060 116 / 0366060116 literals across src/ outside branding contract files", () => {
    const allowed = new Set([
      "src/lib/appearance/contract.ts",
      "src/lib/portal/portal-branding-contract.ts",
      "src/lib/portal/brand.ts",
    ]);
    const hotlineRe = /0366[\s.-]?060[\s.-]?116|0366060116/;
    const hits = [];

    for (const dir of ["src/app", "src/components", "src/lib"]) {
      for (const rel of walkSourceFiles(dir)) {
        if (allowed.has(rel)) continue;
        const lines = fs.readFileSync(path.join(ROOT, rel), "utf8").split(/\r?\n/);
        lines.forEach((line, idx) => {
          const trimmed = line.trim();
          if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
          if (hotlineRe.test(trimmed)) hits.push(`${rel}:${idx + 1}: ${trimmed}`);
        });
      }
    }

    assert.deepEqual(hits, [], `Hardcoded support hotline literals found:\n${hits.join("\n")}`);
  });

  it("allows only documented domain identifiers, fallback asset paths, and locked fixtures in src/app & src/components", () => {
    // Intentionally preserved patterns across src/app and src/components:
    // - Static asset fallback /brand/hrpartner-logo.png & CSS/skin preset hrpartner-glass / hr-partner
    // - Auth email synthesis (@hrpartner.vn), login_mode: "hrp", internal enum tokens (WORKER_PAYROLL_HRP, HRP_DIRECT, HRP_CTV, hrp_profile_*)
    // - Employee code prefix format hints (HRP0001…, mã đợt HRP, mã HRP..., mã NV (HRP...))
    // - SHA-256 locked fixture src/components/direct-entry/typeahead-picker-smoke.tsx
    // - Public portal showcase default fallback copy gated behind displayBrand.isCustom (src/components/portal/about-showcase.tsx)
    // - JSX/JS comments
    const allowedFileOrLine = (rel, trimmed) => {
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*") || trimmed.startsWith("{/*")) {
        return true;
      }
      if (rel === "src/components/direct-entry/typeahead-picker-smoke.tsx") return true;
      if (rel === "src/components/portal/about-showcase.tsx") return true;
      if (trimmed.includes("/brand/hrpartner-logo.png")) return true;
      if (trimmed.includes("hrpartner-glass") || trimmed.includes("hrpartnerGlass")) return true;
      if (trimmed.includes("@hrpartner.vn")) return true;
      if (/mã\s+(?:đợt\s+HRP|HRP\.\.\.|NV\s*\(HRP\.\.\.\))/.test(trimmed)) return true;
      return false;
    };

    const userFacingBrandRe = /hr\s*partner|\bHRP\b/i;
    const unexpected = [];
    for (const dir of ["src/app", "src/components"]) {
      for (const rel of walkSourceFiles(dir)) {
        const lines = fs.readFileSync(path.join(ROOT, rel), "utf8").split(/\r?\n/);
        lines.forEach((line, idx) => {
          const trimmed = line.trim();
          if (!userFacingBrandRe.test(trimmed)) return;
          if (/^import\s/.test(trimmed)) return;
          // Ignore purely lowercase/camelCase internal identifiers such as `hrp`, `hrp_profile_*`, `HRP_DIRECT`, `WORKER_PAYROLL_HRP`
          const hasCaseBrand = /hr\s*partner/i.test(trimmed) || /\bHRP\b/.test(trimmed);
          if (!hasCaseBrand) return;
          if (!allowedFileOrLine(rel, trimmed)) {
            unexpected.push(`${rel}:${idx + 1}: ${trimmed}`);
          }
        });
      }
    }

    assert.deepEqual(
      unexpected,
      [],
      `Unexpected hardcoded HRPartner/HRP user-facing literals in src/app or src/components:\n${unexpected.join("\n")}`,
    );
  });
});
