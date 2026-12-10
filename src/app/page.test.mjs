import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { resolveBiInternalMenuEntries } from "../lib/navigation/registry.ts";

function source(relative) {
  return readFileSync(new URL(relative, import.meta.url), "utf8");
}

const rootPage = source("./page.tsx");
const crmPage = source("./crm/page.tsx");
const dashboardPage = source("./dashboard/page.tsx");
const bodDashboardTabs = source("../components/dashboard/bod-dashboard-tabs.tsx");
const dashboardView = source("../components/dashboard/dashboard-view.tsx");
const loginGate = source("../components/auth/login-gate.tsx");
const authUi = source("../lib/auth/auth-ui.ts");
const loginPage = source("./login/page.tsx");

test("root page (/): Server Component bọc AppShell, cổng phân luồng chuẩn và gọi bi_home_get_summary_v1", () => {
  assert.doesNotMatch(rootPage, /use client/i);
  assert.match(rootPage, /export const dynamic = "force-dynamic"/);
  assert.match(rootPage, /resolveNavActorForAppShell/);
  assert.match(rootPage, /<AppShell actor=\{navActor\}>/);
  assert.match(rootPage, /decideSessionPageAccess/);
  assert.match(rootPage, /const nextPath = initialFocus === "crm" \? "\/\?focus=crm" : "\/"/);
  assert.match(rootPage, /redirect\(`\/login\?next=\$\{encodeURIComponent\(nextPath\)\}`\)/);
  assert.match(rootPage, /actor\.actor\.partner_account[\s\S]*?redirect\("\/partner"\)/);
  assert.match(rootPage, /actor\.actor\.worker_account[\s\S]*?<AccessDenied\b/);
  assert.doesNotMatch(rootPage, /redirect\("\/worker\/profile"\)/,
    "worker_account on BI host must receive <AccessDenied />, never redirect to /worker/profile");
  assert.match(rootPage, /createHomeRepository\(\)\.getSummary/);
  assert.match(rootPage, /resolveBiInternalMenuEntries\(/);
  assert.match(rootPage, /<HomeWorkspace[\s\S]*allowedEntries=\{allowedEntries\}/);
});

test("resolveBiInternalMenuEntries mirrors AppShell feature flags so QuickLaunch hides disabled routes", () => {
  const fullAdminActor = {
    capabilities: ["entry_admin", "recruiter_master_manage", "team_master_manage"],
    scopes: [{ kind: "all" }],
    hasWorkerAttendanceReportAccess: true,
    hasWorkReportObligations: true,
    hasLeaveManagementAccess: true,
    hasCrmAccess: true,
    hasCrmOperateAccess: true,
    hasCrmManagementAccess: true,
  };

  const allOff = resolveBiInternalMenuEntries({
    actor: fullAdminActor,
    directEntryEnabled: false,
    env: {
      DIRECT_ENTRY_API_ENABLED: "false",
      WORK_REPORTS_API_ENABLED: "false",
      WORKER_ATTENDANCE_ENABLED: "false",
    },
  }).map((entry) => entry.id);

  assert.equal(allOff.includes("work-reports"), false);
  assert.equal(allOff.includes("work-report-reviews"), false);
  assert.equal(allOff.includes("worker-attendance-report"), false);
  assert.equal(allOff.includes("direct-entry"), false);
  assert.equal(allOff.includes("crm-leads"), false);
  assert.equal(allOff.includes("leave"), false);

  const allOn = resolveBiInternalMenuEntries({
    actor: fullAdminActor,
    directEntryEnabled: true,
    env: {
      DIRECT_ENTRY_API_ENABLED: "true",
      WORK_REPORTS_API_ENABLED: "true",
      WORKER_ATTENDANCE_ENABLED: "true",
    },
  }).map((entry) => entry.id);

  assert.equal(allOn.includes("work-reports"), true);
  assert.equal(allOn.includes("work-report-reviews"), true);
  assert.equal(allOn.includes("worker-attendance-report"), true);
  assert.equal(allOn.includes("direct-entry"), true);
  assert.equal(allOn.includes("crm-leads"), true);
  assert.equal(allOn.includes("leave"), true);
  assert.equal(allOn.some((id) => id.startsWith("partner-") || id === "worker-profile"), false);
});

test("legacy /crm page redirects authenticated internal operators to /?focus=crm while keeping gates", () => {
  assert.match(crmPage, /export const dynamic = "force-dynamic"/);
  assert.match(crmPage, /decideSessionPageAccess/);
  assert.match(crmPage, /redirect\("\/login\?next=%2F%3Ffocus%3Dcrm"\)/);
  assert.match(crmPage, /actor\.actor\.partner_account[\s\S]*?redirect\("\/partner"\)/);
  assert.match(crmPage, /actor\.actor\.worker_account[\s\S]*?<AccessDenied\b/);
  assert.match(crmPage, /if \(access\.canOperateLeads\)[\s\S]*?redirect\("\/\?focus=crm"\)/);
  assert.match(crmPage, /if \(access\.canViewBodAnalytics\)[\s\S]*?redirect\("\/crm\/management\?tab=analytics"\)/);
  assert.match(crmPage, /return <AccessDenied \/>/);
});

test("dashboard attaches OverviewModeSwitcher without breaking general | deep | team | cccd-review tabs", () => {
  assert.match(bodDashboardTabs, /OverviewModeSwitcher\s+activeMode="dashboard"/);
  assert.match(dashboardView, /OverviewModeSwitcher\s+activeMode="dashboard"/);
  assert.match(bodDashboardTabs, /"general"\s*\|\s*"deep"\s*\|\s*"team"\s*\|\s*"cccd-review"/);
});

test("dashboard access gate routes anonymous users to /login preserving safe tab deep links", () => {
  assert.match(dashboardPage, /decideSessionPageAccess/);
  assert.match(dashboardPage, /const nextPath =\s*tab && tab !== "general" \? `\/dashboard\?tab=\$\{tab\}` : "\/dashboard";/);
  assert.match(dashboardPage, /redirect\(`\/login\?next=\$\{encodeURIComponent\(nextPath\)\}`\)/);
  assert.match(dashboardPage, /export const dynamic = "force-dynamic"/);
});

test("login destination default is /, with internal safe paths & query reconstruction", () => {
  assert.match(loginGate, /resolveSafeAuthDestination\(searchParams\.get\("next"\)\)/);
  assert.match(loginGate, /router\.replace\(destination\)/);
  assert.doesNotMatch(loginGate, /router\.push\(/);

  for (const allowed of ["/", "/profile", "/dashboard", "/direct-entry", "/admin", "/leave", "/work-reports"]) {
    assert.match(authUi, new RegExp(`"${allowed}"`));
  }
  assert.match(authUi, /SAFE_AUTH_DESTINATIONS/);
  assert.match(authUi, /return "\/"/,
    "default destination for missing/empty/unsafe next must be /");
  assert.match(authUi, /!\s*next\.startsWith\("\/"\)\s*\|\|\s*next\.startsWith\("\/\/"\)/,
    "absolute and protocol-relative URLs must be rejected");
});

test("login page remains a server page with Suspense around LoginGate", () => {
  assert.match(loginPage, /export (?:const metadata\b|async function generateMetadata\b)/);
  assert.match(loginPage, /<Suspense/);
  assert.match(loginPage, /<LoginGate\b/);
});

test("resolveSafeAuthDestination is the single allowlist used by the login gate", () => {
  assert.match(authUi, /export const SAFE_AUTH_DESTINATIONS = \[[^\]]*"\/"[^\]]*"\/dashboard"[^\]]*"\/profile"[^\]]*"\/direct-entry"[^\]]*\] as const/);
  assert.match(authUi, /function resolveSafeAuthDestination\(next: string \| null \| undefined\): string \{/);
  assert.match(authUi, /return "\/"/);
  assert.match(authUi, /!\s*next\.startsWith\("\/"\)\s*\|\|\s*next\.startsWith\("\/\/"\)/);
  const allowlistMatch = authUi.match(/SAFE_AUTH_DESTINATIONS = \[([^\]]+)\] as const/);
  assert.ok(allowlistMatch, "SAFE_AUTH_DESTINATIONS must be declared as a const tuple");
  const entries = (allowlistMatch[1] ?? "")
    .split(",")
    .map((s) => s.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  assert.ok(entries.includes("/"));
  assert.ok(entries.includes("/profile"));
  assert.ok(entries.includes("/dashboard"));
  assert.ok(entries.includes("/direct-entry"));
  assert.ok(entries.includes("/admin"));
  assert.equal(entries.some((e) => e.startsWith("/partner") || e.startsWith("/worker")), false);
});
