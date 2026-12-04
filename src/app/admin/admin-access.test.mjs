import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import {
  decideAccountAccessPageAccess,
  decideAdminAreaAccess,
  decideAttendanceReportPageAccess,
  decidePersonnelCatalogPageAccess,
  decideRecruitmentLocationCatalogPageAccess,
  decideVendorCatalogPageAccess,
  resolveAdminLandingPath,
} from "../../lib/auth/direct-entry-page-access.ts";
import { decideEffectiveAccessPageAccess } from "../../lib/admin/effective-access-page-guard.ts";

function actor(capabilities, scopes = [{ kind: "all", reference: "all" }]) {
  return {
    ok: true,
    actor: {
      auth_subject: "subject-fixture",
      app_user_id: "user-fixture",
      display_name: "Fixture",
      enabled: true,
      capabilities,
      scopes,
      self_recruiter_suggestion: null,
      session: { provider: "supabase", verification: "getUser", authenticated_at: null },
    },
  };
}

test("Admin and Personnel direct-page decisions allow Full Admin and catalog operator", () => {
  const full = actor(["entry_admin", "recruiter_master_manage", "team_master_manage"]);
  const accounting = actor(["catalog_master_manage"]);
  for (const pageDecision of [decideAdminAreaAccess, decidePersonnelCatalogPageAccess]) {
    assert.equal(pageDecision({ actor: full }), "ALLOW");
    assert.equal(pageDecision({ actor: accounting }), "ALLOW");
    assert.equal(pageDecision({ actor: actor(["catalog_master_manage"], [{ kind: "team", reference: "t" }]) }), "ACCESS_DENIED");
    assert.equal(pageDecision({ actor: actor(["entry_admin"]) }), "ACCESS_DENIED");
    assert.equal(pageDecision({ actor: actor(["team_manager_assign"]) }), "ACCESS_DENIED");
  }
});

test("disabled, unmapped, ambiguous and missing actor resolutions fail closed", () => {
  for (const reason of ["ACTOR_DISABLED", "ACTOR_MAPPING_MISSING"]) {
    assert.equal(decideAdminAreaAccess({ actor: { ok: false, reason } }), "ACCOUNT_UNAVAILABLE");
  }
  for (const reason of ["AMBIGUOUS_RECRUITER_LINK", "AMBIGUOUS_TEAM_MEMBERSHIP"]) {
    assert.equal(decidePersonnelCatalogPageAccess({ actor: { ok: false, reason } }), "TEMPORARY_UNAVAILABLE");
  }
  assert.equal(decideAdminAreaAccess({ actor: null }), "TEMPORARY_UNAVAILABLE");
  assert.equal(decideAdminAreaAccess({ actor: { ok: false, reason: "UNAUTHENTICATED" } }), "REDIRECT_LOGIN");
});

test("both Admin URL surfaces resolve actor server-side and use explicit access decisions", () => {
  const layout = readFileSync(new URL("./layout.tsx", import.meta.url), "utf8");
  const adminPage = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  const personnelPage = readFileSync(new URL("./catalog/personnel/page.tsx", import.meta.url), "utf8");
  const vendorPage = readFileSync(new URL("./catalog/vendors/page.tsx", import.meta.url), "utf8");
  assert.match(layout, /resolveActorForRequest\(\)/);
  assert.match(layout, /resolveNavActorForAppShell\(\{\s*directEntryEnabled,\s*adminNavigationEnabled:\s*true,?\s*\}\)/);
  assert.match(layout, /decideAdminAreaAccess/);
  assert.match(layout, /resolveSafeAdminLoginNext\(headerStore\.get\("x-hrp-request-path"\)\)/);
  assert.match(layout, /<Suspense fallback=\{null\}>\s*<AdminBreadcrumb \/>\s*<\/Suspense>/);
  assert.match(layout, /data-bi-page-frame="true"/);
  assert.match(layout, /mx-auto w-full max-w-\[1440px\] px-4 py-4 sm:px-6 sm:py-6/);
  assert.doesNotMatch(layout, /max-w-6xl|max-w-7xl/);
  assert.match(adminPage, /resolveActorForRequest\(\)/);
  assert.match(adminPage, /decideAdminAreaAccess/);
  assert.match(personnelPage, /resolveActorForRequest\(\)/);
  assert.match(personnelPage, /decidePersonnelCatalogPageAccess/);
  assert.match(vendorPage, /resolveActorForRequest\(\)/);
  assert.match(vendorPage, /decideVendorCatalogPageAccess/);
  // Admin page/catalog access gates stay completely decoupled from DIRECT_ENTRY_UI_ENABLED.
  assert.doesNotMatch(adminPage + personnelPage + vendorPage, /DIRECT_ENTRY_UI_ENABLED/);
});

test("/admin preserves its server gate then redirects via resolveAdminLandingPath (WP13 M2)", () => {
  const adminPage = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  assert.match(adminPage, /resolveActorForRequest\(\)/);
  assert.match(adminPage, /decideAdminAreaAccess\(\{\s*actor\s*\}\)/);
  assert.match(adminPage, /resolveAdminLandingPath\(actor\)/);
  assert.match(adminPage, /redirect\(target\)/);
  assert.doesNotMatch(adminPage, /useEffect|useRouter/);
  assert.doesNotMatch(adminPage, /<h1[^>]*>Quản trị|Mở danh mục nhân sự|CardHeader|<Card/);
});

test("retired referrer flow is removed and /admin/catalog/vendors renders VendorCatalogManager with zero tabs", () => {
  const vendorPage = readFileSync(new URL("./catalog/vendors/page.tsx", import.meta.url), "utf8");
  assert.match(vendorPage, /decideVendorCatalogPageAccess\(\{\s*actor\s*\}\)/);
  assert.match(vendorPage, /<VendorCatalogManager \/>/);
  assert.doesNotMatch(
    vendorPage,
    /referrers|referral-report|Gán người giới thiệu|Lượt tuyển qua Vendor|searchParams/,
  );

  const retiredSegment = ["vendor", "referrals"].join("-");
  assert.equal(existsSync(new URL(`./${retiredSegment}`, import.meta.url)), false);
  assert.equal(existsSync(new URL(`../api/admin/${retiredSegment}`, import.meta.url)), false);

  const legacyReferrerToken = ["vendor", "referrer", "manage"].join("_");
  const formerReferrerOnly = actor([legacyReferrerToken]);
  assert.equal(decideAdminAreaAccess({ actor: formerReferrerOnly }), "ACCESS_DENIED");
  assert.equal(decideVendorCatalogPageAccess({ actor: formerReferrerOnly }), "ACCESS_DENIED");
  assert.equal(decideAdminAreaAccess({ actor: actor([]) }), "ACCESS_DENIED");
  assert.equal(decideVendorCatalogPageAccess({ actor: actor([]) }), "ACCESS_DENIED");
});

test("/admin/departments and /admin/departments/[departmentId] require Full Admin (decideAccountAccessPageAccess)", () => {
  const full = actor(["entry_admin", "recruiter_master_manage", "team_master_manage"]);
  const catalogOperator = actor(["catalog_master_manage"]);
  assert.equal(decideAccountAccessPageAccess({ actor: full }), "ALLOW");
  assert.equal(decideAccountAccessPageAccess({ actor: catalogOperator }), "ACCESS_DENIED");
  assert.equal(decideAccountAccessPageAccess({ actor: actor(["entry_admin"]) }), "ACCESS_DENIED");

  const departmentsPage = readFileSync(new URL("./departments/page.tsx", import.meta.url), "utf8");
  const departmentDetailPage = readFileSync(
    new URL("./departments/[departmentId]/page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(departmentsPage, /resolveActorForRequest\(\)/);
  assert.match(departmentsPage, /decideAccountAccessPageAccess\(\{ actor \}\)/);
  assert.match(departmentDetailPage, /resolveActorForRequest\(\)/);
  assert.match(departmentDetailPage, /decideAccountAccessPageAccess\(\{ actor \}\)/);
});

test("/admin/organization/persons and [personId] enforce Full Admin gate via decideOrganizationPersonsPageAccess", () => {
  const personsPage = readFileSync(new URL("./organization/persons/page.tsx", import.meta.url), "utf8");
  const personDetailPage = readFileSync(
    new URL("./organization/persons/[personId]/page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(personsPage, /resolveActorForRequest\(\)/);
  assert.match(personsPage, /decideOrganizationPersonsPageAccess\(\{ actor \}\)/);
  assert.match(personDetailPage, /resolveActorForRequest\(\)/);
  assert.match(personDetailPage, /decideOrganizationPersonsPageAccess\(\{ actor \}\)/);
  assert.doesNotMatch(personsPage + personDetailPage, /decideAdminAreaAccess|decideRecruitmentLocationCatalogPageAccess/);
});

test("/admin/catalog/provinces and /admin/catalog/industrial-parks allow Full Admin and BoD only", () => {
  const full = actor(["entry_admin", "recruiter_master_manage", "team_master_manage"]);
  const bodPrivileged = actor(["entry_privileged_edit"]);
  const bodReporting = actor(["report_analytics_view", "report_view"]);
  const catalogOperator = actor(["catalog_master_manage"]);

  assert.equal(decideRecruitmentLocationCatalogPageAccess({ actor: full }), "ALLOW");
  assert.equal(decideRecruitmentLocationCatalogPageAccess({ actor: bodPrivileged }), "ALLOW");
  assert.equal(decideRecruitmentLocationCatalogPageAccess({ actor: bodReporting }), "ALLOW");
  assert.equal(decideRecruitmentLocationCatalogPageAccess({ actor: catalogOperator }), "ACCESS_DENIED");
  assert.equal(decideRecruitmentLocationCatalogPageAccess({ actor: actor(["entry_admin"]) }), "ACCESS_DENIED");

  const teamLeader = actor(
    ["team_manager_assign", "report_view", "report_analytics_view"],
    [{ kind: "team", reference: "team-fixture" }],
  );
  assert.equal(decideAdminAreaAccess({ actor: teamLeader }), "ALLOW");
  assert.equal(decideAttendanceReportPageAccess({ actor: teamLeader }), "ALLOW");
  assert.equal(decideRecruitmentLocationCatalogPageAccess({ actor: teamLeader }), "ACCESS_DENIED");
  assert.equal(decidePersonnelCatalogPageAccess({ actor: teamLeader }), "ACCESS_DENIED");
  assert.equal(decideAccountAccessPageAccess({ actor: teamLeader }), "ACCESS_DENIED");

  const provincesPage = readFileSync(new URL("./catalog/provinces/page.tsx", import.meta.url), "utf8");
  const parksPage = readFileSync(new URL("./catalog/industrial-parks/page.tsx", import.meta.url), "utf8");
  assert.match(provincesPage, /resolveActorForRequest\(\)/);
  assert.match(provincesPage, /decideRecruitmentLocationCatalogPageAccess\(\{ actor \}\)/);
  assert.match(parksPage, /resolveActorForRequest\(\)/);
  assert.match(parksPage, /decideRecruitmentLocationCatalogPageAccess\(\{ actor \}\)/);
});

test("resolveAdminLandingPath and decideAdminAreaAccess cover every /admin persona without redirect loops", () => {
  const full = actor(["entry_admin", "recruiter_master_manage", "team_master_manage"]);
  const catalogOnly = actor(["catalog_master_manage"]);
  const vendorProvisioner = actor(["vendor_account_provision"]);
  const bodReporting = actor(["report_analytics_view", "report_view"]);
  const bodPrivileged = actor(["entry_privileged_edit"]);
  const historyOnly = {
    ok: true,
    actor: {
      ...actor(["worker_edit_history_view"]).actor,
      effective_grants: [
        {
          capability: "worker_edit_history_view",
          scope_kind: "ALL",
          scope_id: null,
          source_type: "ROLE_BUNDLE",
          source_id: "00000000-0000-4000-8000-000000000001",
        },
      ],
    },
  };

  assert.equal(decideAdminAreaAccess({ actor: full }), "ALLOW");
  assert.equal(resolveAdminLandingPath(full), "/admin/organization/persons");
  assert.equal(decideAdminAreaAccess({ actor: catalogOnly }), "ALLOW");
  assert.equal(resolveAdminLandingPath(catalogOnly), "/admin/catalog/personnel");
  assert.equal(decideAdminAreaAccess({ actor: vendorProvisioner }), "ALLOW");
  assert.equal(resolveAdminLandingPath(vendorProvisioner), "/admin/catalog/vendors");
  assert.equal(decideAdminAreaAccess({ actor: bodReporting }), "ALLOW");
  assert.equal(resolveAdminLandingPath(bodReporting), "/admin/attendance");
  assert.equal(decideAdminAreaAccess({ actor: bodPrivileged }), "ALLOW");
  assert.equal(resolveAdminLandingPath(bodPrivileged), "/admin/attendance");
  assert.equal(decideAdminAreaAccess({ actor: historyOnly }), "ALLOW");
  assert.equal(resolveAdminLandingPath(historyOnly), "/admin/worker-edit-history");
});

test("/admin/settings and /admin/settings/appearance enforce Full Admin only via decideEffectiveAccessPageAccess", () => {
  const settingsPage = readFileSync(new URL("./settings/page.tsx", import.meta.url), "utf8");
  const appearancePage = readFileSync(new URL("./settings/appearance/page.tsx", import.meta.url), "utf8");
  for (const src of [settingsPage, appearancePage]) {
    assert.match(src, /export const dynamic = "force-dynamic"/);
    assert.match(src, /resolveActorForRequest\(\)/);
    assert.match(src, /decideEffectiveAccessPageAccess\(\{\s*actor\s*\}\)/);
    assert.match(src, /redirect\("\/login\?next=\/admin\/settings\/appearance"\)/);
  }
  assert.match(settingsPage, /redirect\("\/admin\/settings\/appearance"\)/);
  assert.match(appearancePage, /<AppearanceSettingsManager \/>/);

  const makePairedActor = (capabilities, { scopeKind = "ALL", scopeId = null, enabled = true } = {}) => ({
    ok: true,
    actor: {
      ...actor(capabilities).actor,
      enabled,
      effective_grants: capabilities.map((capability) => ({
        capability,
        scope_kind: scopeKind,
        scope_id: scopeId,
        source_type: "ROLE_BUNDLE",
        source_id: "00000000-0000-4000-8000-000000000001",
      })),
    },
  });

  // Canonical Full Admin @ ALL -> ALLOW
  const fullAdmin = makePairedActor(["entry_admin", "recruiter_master_manage", "team_master_manage"]);
  assert.equal(decideEffectiveAccessPageAccess({ actor: fullAdmin }), "ALLOW");

  // Revoked Full Admin (disabled or grants stripped) -> ACCESS_DENIED
  assert.equal(
    decideEffectiveAccessPageAccess({
      actor: makePairedActor(["entry_admin", "recruiter_master_manage", "team_master_manage"], { enabled: false }),
    }),
    "ACCESS_DENIED",
  );
  assert.equal(decideEffectiveAccessPageAccess({ actor: makePairedActor([]) }), "ACCESS_DENIED");

  // HRP non-Full-Admin & BoD non-Full-Admin -> ACCESS_DENIED
  assert.equal(decideEffectiveAccessPageAccess({ actor: makePairedActor(["entry_own"]) }), "ACCESS_DENIED");
  assert.equal(decideEffectiveAccessPageAccess({ actor: makePairedActor(["entry_admin"]) }), "ACCESS_DENIED");
  assert.equal(decideEffectiveAccessPageAccess({ actor: makePairedActor(["entry_privileged_edit"]) }), "ACCESS_DENIED");
  assert.equal(
    decideEffectiveAccessPageAccess({ actor: makePairedActor(["report_analytics_view", "report_view"]) }),
    "ACCESS_DENIED",
  );
  assert.equal(decideEffectiveAccessPageAccess({ actor: makePairedActor(["catalog_master_manage"]) }), "ACCESS_DENIED");
  assert.equal(
    decideEffectiveAccessPageAccess({
      actor: makePairedActor(["entry_admin", "recruiter_master_manage", "team_master_manage"], {
        scopeKind: "CONTEXT_TEAM",
        scopeId: "team-1",
      }),
    }),
    "ACCESS_DENIED",
  );

  // Unauthenticated / disabled / transient failures fail closed
  assert.equal(decideEffectiveAccessPageAccess({ actor: { ok: false, reason: "UNAUTHENTICATED" } }), "REDIRECT_LOGIN");
  assert.equal(decideEffectiveAccessPageAccess({ actor: { ok: false, reason: "ACTOR_DISABLED" } }), "ACCOUNT_UNAVAILABLE");
  assert.equal(decideEffectiveAccessPageAccess({ actor: null }), "TEMPORARY_UNAVAILABLE");

  const managerSrc = readFileSync(
    new URL("../../components/admin/appearance-settings-manager.tsx", import.meta.url),
    "utf8",
  );
  assert.match(managerSrc, /syncBrandingDraftFromPayload/);
  assert.match(managerSrc, /syncThemeDraftFromPayload/);
  assert.match(managerSrc, /handleReloadSection\("branding"\)/);
  assert.match(managerSrc, /handleReloadSection\("theme"\)/);
  assert.match(managerSrc, /\.\.\.prev\.data,\s*branding:\s*updated\.branding,\s*revisions:\s*updated\.revisions/);
  assert.match(managerSrc, /\.\.\.prev\.data,\s*theme:\s*updated\.theme/);
});
