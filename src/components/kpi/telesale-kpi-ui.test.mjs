import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  computeNextTierProgress,
  formatKpiPercent,
  formatKpiScore,
  formatKpiVnd,
  getAdjustmentKindMeta,
  getLaborSourceMeta,
  getMilestoneMeta,
  getRolloutStageMeta,
  getSnapshotStatusMeta,
  getViolationClauseLabel,
  getWorkKpiGradeMeta,
  getWorkerHealthMeta,
  parseYearAndQuarterFromMonth,
  resolveTelesaleKpiErrorMessage,
} from "../../lib/kpi/telesale-kpi-types.ts";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

function readRepo(relPath) {
  return readFileSync(path.join(repoRoot, relPath), "utf8");
}

test("telesale-kpi-types formatters and period helpers produce stable Vietnamese outputs", () => {
  assert.equal(formatKpiVnd(4500000), "4.500.000\u00A0₫");
  assert.equal(formatKpiVnd(null), "—");
  assert.equal(formatKpiScore(95), "95");
  assert.equal(formatKpiScore(92.5), "92,5");
  assert.equal(formatKpiPercent(0.185), "18,5%");

  assert.deepEqual(parseYearAndQuarterFromMonth("2026-01-01"), { year: 2026, quarter: 1 });
  assert.deepEqual(parseYearAndQuarterFromMonth("2026-06"), { year: 2026, quarter: 2 });
  assert.deepEqual(parseYearAndQuarterFromMonth("2026-12-01"), { year: 2026, quarter: 4 });
});

test("computeNextTierProgress calculates remaining workers and max-tier state accurately", () => {
  const tier1 = computeNextTierProgress({
    effective_eligible_workers: 14,
    labor_commission_tier: 1,
    labor_commission_rate_vnd: 150000,
    next_tier_workers_needed: 7,
    next_tier_rate_vnd: 200000,
  });
  assert.equal(tier1.nextWorkersTarget, 21);
  assert.equal(tier1.progressPercent, 67);
  assert.match(tier1.message, /Còn thiếu 7 LĐ đạt công để lên Mốc 2/);

  const maxTier = computeNextTierProgress({
    effective_eligible_workers: 135,
    labor_commission_tier: 5,
    labor_commission_rate_vnd: 350000,
    next_tier_workers_needed: null,
    next_tier_rate_vnd: null,
  });
  assert.equal(maxTier.progressPercent, 100);
  assert.match(maxTier.message, /Đã đạt mốc hoa hồng cao nhất/);
});

test("telesale-kpi-types metadata presenters cover all 4 rollout steps, grades, clauses, milestones & errors", () => {
  for (const stage of ["SHADOW_TRIAL", "PARALLEL_PAYROLL", "SEMI_AUTO_LOCK", "FULL_AUTO_PAYROLL"]) {
    const meta = getRolloutStageMeta(stage);
    assert.match(meta.stepBadge, /^Bước [1-4]\/4$/);
    assert.ok(meta.label.length > 0);
  }
  assert.equal(getWorkKpiGradeMeta("EXCELLENT").tone, "success");
  assert.equal(getWorkKpiGradeMeta("FAIL").tone, "danger");
  assert.equal(getSnapshotStatusMeta("APPROVED").tone, "success");
  assert.equal(getSnapshotStatusMeta("LOCKED").tone, "warning");
  assert.equal(getLaborSourceMeta("PAYROLL_VERIFIED").tone, "success");
  assert.equal(getLaborSourceMeta("ESTIMATED_ON_DAYS").tone, "info");

  for (const clause of [
    "CLAUSE_A_ETHICS_HARM",
    "CLAUSE_B_CONFLICT_INTEREST",
    "CLAUSE_C_NDA_NONCOMPETE",
    "CLAUSE_D_ABUSE_AUTHORITY",
  ]) {
    assert.match(getViolationClauseLabel(clause), /^Mục [a-d]/);
  }
  for (const kind of [
    "DISCIPLINE_PENALTY",
    "MANUAL_SCORE_DELTA",
    "BONUS_FORFEITED_VIOLATION",
    "BONUS_FORFEIT_REVERSAL",
  ]) {
    assert.ok(getAdjustmentKindMeta(kind).label.length > 0);
  }
  for (const milestone of ["D1", "D3", "D7", "D10"]) {
    assert.match(getMilestoneMeta(milestone).badge, /^D\+/);
  }
  for (const health of ["STABLE", "AT_RISK", "ISSUE", "LEFT_JOB"]) {
    assert.ok(getWorkerHealthMeta(health).label.length > 0);
  }
  assert.match(resolveTelesaleKpiErrorMessage("KPI_MUST_LOCK_BEFORE_APPROVE"), /Chốt kỳ/);
  assert.match(resolveTelesaleKpiErrorMessage("KPI_FORBIDDEN"), /không có quyền/i);
});

test("Phase 2 UI components & page boundary satisfy security, accessibility & integration contracts", () => {
  const pageSrc = readRepo("src/app/kpi/telesale/page.tsx");
  const layoutSrc = readRepo("src/app/kpi/layout.tsx");
  const workspaceSrc = readRepo("src/components/kpi/telesale-kpi-workspace.tsx");
  const widgetsSrc = readRepo("src/components/kpi/telesale-crm-ops-widgets.tsx");
  const monthlySrc = readRepo("src/components/kpi/telesale-kpi-monthly-tab.tsx");
  const homeOpsSrc = readRepo("src/components/home/home-cards-ops.tsx");
  const crmTodaySrc = readRepo("src/components/crm/crm-today-workspace.tsx");

  // Page boundary uses shared request-scoped actor resolution & blocks external accounts
  assert.match(pageSrc, /resolveActorForRequest\(\)/);
  assert.match(pageSrc, /resolveInternalBiPartnerBlock\(actor\)/);
  assert.match(pageSrc, /worker_account !== undefined/);
  assert.match(layoutSrc, /resolveNavActorForAppShell\(/);

  // Workspace exposes 1-click Excel export & 4 tabs
  assert.match(workspaceSrc, /\/api\/kpi\/telesale\/export\?period_month=/);
  assert.match(workspaceSrc, /role="tablist"/);
  assert.match(workspaceSrc, /data-testid=\{`kpi-tab-\$\{tab\.id\}`\}/);
  assert.match(workspaceSrc, /id:\s*"monthly"/);
  assert.match(workspaceSrc, /id:\s*"quarterly"/);
  assert.match(workspaceSrc, /id:\s*"adjustments"/);
  assert.match(workspaceSrc, /id:\s*"policy"/);

  // Daily CRM widgets support D+1/D+3/D+7/D+10 completion & 21:00 confirmation and embed in both Home & CRM Today
  assert.match(widgetsSrc, /\/api\/crm\/post-hire-care/);
  assert.match(widgetsSrc, /\/api\/crm\/interview-confirmations/);
  assert.match(widgetsSrc, /FormDialog/);
  assert.match(homeOpsSrc, /<TelesaleCrmOpsWidgets compact/);
  assert.match(crmTodaySrc, /<TelesaleCrmOpsWidgets \/>/);

  // Accessible tables include keyboard-scrollable regions and semantic th scope
  assert.match(monthlySrc, /tabIndex=\{0\}/);
  assert.match(monthlySrc, /role="region"/);
  assert.match(monthlySrc, /scope="col"/);

  // No spoofed authority headers in client code
  for (const src of [workspaceSrc, widgetsSrc, monthlySrc]) {
    assert.doesNotMatch(src, /x-app-user-id|x-actor-id|x-auth-subject/i);
  }
});
