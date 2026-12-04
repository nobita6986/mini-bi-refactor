import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isAppShellEntryAllowedInSurface,
  isBiInternalSurface,
  resolveAppShellBrandHref,
  resolveAppShellSurface,
  resolveEffectiveBiLayout,
  resolveUiSurfaceScope,
} from "./surface-scope.ts";

const PARTNER_IDS = new Set([
  "partner-public-jobs",
  "partner-recruitment",
  "partner-workers",
  "partner-finance",
  "partner-profile",
]);

const WORKER_IDS = new Set([
  "worker-profile",
  "worker-history",
  "worker-account",
  "worker-attendance",
]);

const biActor = {
  capabilities: ["entry_own"],
  scopes: [{ kind: "own" }],
};

const workerActor = {
  capabilities: [],
  scopes: [],
  worker_account: { account_state: "ACTIVE", must_change_password: false },
};

const partnerActor = {
  capabilities: [],
  scopes: [],
  partner_account: { partner_kind: "VENDOR", must_change_password: false },
};

test("resolveUiSurfaceScope: layoutSurface overrides pathname and host", () => {
  assert.equal(
    resolveUiSurfaceScope({
      pathname: "/dashboard",
      publicPortalHost: false,
      layoutSurface: "worker_portal",
    }),
    "worker_portal",
  );
  assert.equal(
    resolveUiSurfaceScope({
      pathname: "/viec-lam",
      publicPortalHost: true,
      layoutSurface: "partner_portal",
    }),
    "partner_portal",
  );
});

test("resolveUiSurfaceScope: normalizes pathname and resolves portal, public_jobs, login, and internal BI", () => {
  assert.equal(resolveUiSurfaceScope({ pathname: "/worker" }), "worker_portal");
  assert.equal(resolveUiSurfaceScope({ pathname: "/worker/profile?tab=1" }), "worker_portal");
  assert.equal(resolveUiSurfaceScope({ pathname: "worker/history/" }), "worker_portal");

  assert.equal(resolveUiSurfaceScope({ pathname: "/partner" }), "partner_portal");
  assert.equal(resolveUiSurfaceScope({ pathname: "/partner/finance" }), "partner_portal");

  for (const path of ["/portal", "/portal/jobs", "/viec-lam", "/viec-lam/123", "/gioi-thieu", "/lien-he/hn"]) {
    assert.equal(resolveUiSurfaceScope({ pathname: path }), "public_jobs", path);
    assert.equal(resolveUiSurfaceScope({ pathname: path, publicPortalHost: true }), "public_jobs", path);
  }

  assert.equal(resolveUiSurfaceScope({ pathname: "/login", publicPortalHost: false }), "bi_login");
  assert.equal(resolveUiSurfaceScope({ pathname: "/login", publicPortalHost: true }), "public_jobs");

  assert.equal(resolveUiSurfaceScope({ pathname: null, publicPortalHost: false }), "bi_internal");
  assert.equal(resolveUiSurfaceScope({ pathname: "", publicPortalHost: true }), "public_jobs");
  assert.equal(resolveUiSurfaceScope({ pathname: "/dashboard", publicPortalHost: false }), "bi_internal");
  assert.equal(resolveUiSurfaceScope({ pathname: "/worker-operations", publicPortalHost: false }), "bi_internal");
  assert.equal(resolveUiSurfaceScope({ pathname: "/partnerships", publicPortalHost: false }), "bi_internal");
});

test("resolveAppShellSurface: explicit surface wins unconditionally even when actor === null", () => {
  assert.equal(
    resolveAppShellSurface({ surface: "worker_portal", publicPortalHost: false, actor: null }),
    "worker_portal",
  );
  assert.equal(
    resolveAppShellSurface({ surface: "partner_portal", publicPortalHost: false, actor: null }),
    "partner_portal",
  );
  assert.equal(
    resolveAppShellSurface({ surface: "bi_internal", publicPortalHost: true, actor: partnerActor }),
    "bi_internal",
  );

  assert.equal(
    resolveAppShellSurface({ publicPortalHost: true, actor: null }),
    "partner_portal",
  );
  assert.equal(
    resolveAppShellSurface({ publicPortalHost: true, actor: workerActor }),
    "partner_portal",
  );
  assert.equal(
    resolveAppShellSurface({ publicPortalHost: false, actor: workerActor }),
    "worker_portal",
  );
  assert.equal(
    resolveAppShellSurface({ publicPortalHost: false, actor: partnerActor }),
    "partner_portal",
  );
  assert.equal(
    resolveAppShellSurface({ publicPortalHost: false, actor: biActor }),
    "bi_internal",
  );
  assert.equal(
    resolveAppShellSurface({ publicPortalHost: false, actor: null }),
    "bi_internal",
  );
});

test("resolveAppShellBrandHref: keeps portal surfaces isolated and never falls back to /dashboard", () => {
  assert.equal(
    resolveAppShellBrandHref({ surface: "partner_portal", publicPortalHost: false, actor: partnerActor }),
    "/partner",
  );
  assert.equal(
    resolveAppShellBrandHref({ surface: "partner_portal", publicPortalHost: true, actor: null }),
    "/viec-lam",
  );
  assert.equal(
    resolveAppShellBrandHref({ surface: "partner_portal", publicPortalHost: false, actor: null }),
    "/partner",
  );
  assert.equal(
    resolveAppShellBrandHref({ surface: "worker_portal", publicPortalHost: false, actor: null }),
    "/worker/profile",
  );
  assert.equal(
    resolveAppShellBrandHref({ surface: "worker_portal", publicPortalHost: true, actor: workerActor }),
    "/worker/profile",
  );
  assert.equal(
    resolveAppShellBrandHref({ surface: "bi_internal", publicPortalHost: false, actor: null }),
    "/dashboard",
  );
  assert.equal(
    resolveAppShellBrandHref({ surface: "bi_internal", publicPortalHost: false, actor: biActor }),
    "/dashboard",
  );
  assert.equal(
    resolveAppShellBrandHref({ surface: "bi_internal", publicPortalHost: false, actor: workerActor }),
    "/worker/profile",
  );
  assert.equal(
    resolveAppShellBrandHref({ surface: "bi_internal", publicPortalHost: false, actor: partnerActor }),
    "/partner",
  );
});

test("isAppShellEntryAllowedInSurface: fail-closed for unauthenticated portal surfaces", () => {
  for (const entryId of ["dashboard", "direct-entry", "partner-finance", "worker-profile"]) {
    assert.equal(
      isAppShellEntryAllowedInSurface({
        surface: "partner_portal",
        entryId,
        actor: null,
        partnerNavEntryIds: PARTNER_IDS,
        workerNavEntryIds: WORKER_IDS,
      }),
      false,
      `partner_portal with actor=null must deny ${entryId}`,
    );
    assert.equal(
      isAppShellEntryAllowedInSurface({
        surface: "worker_portal",
        entryId,
        actor: null,
        partnerNavEntryIds: PARTNER_IDS,
        workerNavEntryIds: WORKER_IDS,
      }),
      false,
      `worker_portal with actor=null must deny ${entryId}`,
    );
  }

  assert.equal(
    isAppShellEntryAllowedInSurface({
      surface: "partner_portal",
      entryId: "partner-finance",
      actor: partnerActor,
      partnerNavEntryIds: PARTNER_IDS,
      workerNavEntryIds: WORKER_IDS,
    }),
    true,
  );
  assert.equal(
    isAppShellEntryAllowedInSurface({
      surface: "partner_portal",
      entryId: "dashboard",
      actor: partnerActor,
      partnerNavEntryIds: PARTNER_IDS,
      workerNavEntryIds: WORKER_IDS,
    }),
    false,
  );

  assert.equal(
    isAppShellEntryAllowedInSurface({
      surface: "worker_portal",
      entryId: "worker-profile",
      actor: workerActor,
      partnerNavEntryIds: PARTNER_IDS,
      workerNavEntryIds: WORKER_IDS,
    }),
    true,
  );
  assert.equal(
    isAppShellEntryAllowedInSurface({
      surface: "worker_portal",
      entryId: "dashboard",
      actor: workerActor,
      partnerNavEntryIds: PARTNER_IDS,
      workerNavEntryIds: WORKER_IDS,
    }),
    false,
  );

  assert.equal(
    isAppShellEntryAllowedInSurface({
      surface: "bi_internal",
      entryId: "dashboard",
      actor: null,
      partnerNavEntryIds: PARTNER_IDS,
      workerNavEntryIds: WORKER_IDS,
    }),
    true,
  );
  assert.equal(
    isAppShellEntryAllowedInSurface({
      surface: "bi_internal",
      entryId: "worker-profile",
      actor: biActor,
      partnerNavEntryIds: PARTNER_IDS,
      workerNavEntryIds: WORKER_IDS,
    }),
    false,
  );
  assert.equal(
    isAppShellEntryAllowedInSurface({
      surface: "bi_internal",
      entryId: "worker-profile",
      actor: workerActor,
      partnerNavEntryIds: PARTNER_IDS,
      workerNavEntryIds: WORKER_IDS,
    }),
    true,
  );
});

test("resolveEffectiveBiLayout and isBiInternalSurface", () => {
  assert.equal(resolveEffectiveBiLayout({ surface: "bi_internal" }), "topnav");
  assert.equal(resolveEffectiveBiLayout({ surface: "bi_internal", requestedLayout: null }), "topnav");
  assert.equal(resolveEffectiveBiLayout({ surface: "bi_internal", requestedLayout: "topnav" }), "topnav");
  assert.equal(resolveEffectiveBiLayout({ surface: "worker_portal", requestedLayout: "topnav" }), "topnav");
  assert.equal(resolveEffectiveBiLayout({ surface: "partner_portal" }), "topnav");

  assert.equal(isBiInternalSurface("bi_internal"), true);
  assert.equal(isBiInternalSurface("worker_portal"), false);
  assert.equal(isBiInternalSurface("partner_portal"), false);
});
