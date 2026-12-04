import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import {
  DEFAULT_THEME_ID,
  DEFAULT_THEME_POLICY,
  THEMES,
  THEME_STORAGE_KEY,
  buildThemeInitScript,
  isPortalPathname,
  normalizeThemePolicy,
  resolveEffectiveThemeId,
} from "./theme-registry.ts";

function runInitScriptInVm({
  policy,
  isBiHost = false,
  pathname = "/dashboard",
  storedThemeId = null,
  prefersDark = false,
} = {}) {
  const attrs = new Map();
  const cssVars = new Map();
  const style = {
    colorScheme: "",
    setProperty(name, value) {
      cssVars.set(name, value);
    },
  };
  const storage = new Map();
  if (storedThemeId !== null && storedThemeId !== undefined) {
    storage.set(THEME_STORAGE_KEY, storedThemeId);
  }
  const sandbox = {
    window: {
      location: { pathname },
      matchMedia(query) {
        return {
          matches: query.includes("dark") ? prefersDark : false,
        };
      },
      localStorage: {
        getItem(key) {
          return storage.has(key) ? storage.get(key) : null;
        },
      },
    },
    localStorage: {
      getItem(key) {
        return storage.has(key) ? storage.get(key) : null;
      },
    },
    document: {
      documentElement: {
        style,
        setAttribute(name, value) {
          attrs.set(name, value);
        },
        getAttribute(name) {
          return attrs.get(name) ?? null;
        },
      },
    },
  };

  const script = buildThemeInitScript(
    policy === undefined && !isBiHost ? undefined : { policy, isBiHost },
  );
  assert.ok(!script.includes("password"));
  assert.ok(!script.includes("secret"));
  assert.ok(!script.includes("token"));

  vm.runInNewContext(script, sandbox);
  return {
    themeId: attrs.get("data-theme") ?? null,
    colorScheme: style.colorScheme,
    cssVars,
  };
}

test("isPortalPathname matches Public Jobs, Worker, and Partner routes cleanly", () => {
  for (const portalPath of [
    "/portal",
    "/portal/viec-lam",
    "/viec-lam",
    "/viec-lam/cong-nhan-123",
    "/gioi-thieu",
    "/lien-he",
    "/worker",
    "/worker/profile",
    "/worker/attendance?tab=today",
    "/partner",
    "/partner/recruitment",
    "/partner/",
  ]) {
    assert.equal(
      isPortalPathname(portalPath),
      true,
      `Expected portal pathname: ${portalPath}`,
    );
  }

  for (const biPath of [
    "/",
    "/dashboard",
    "/admin/settings",
    "/login",
    "/direct-entry",
    "/workers",
    "/partners",
    "/portal-admin",
    "",
    null,
    undefined,
  ]) {
    assert.equal(
      isPortalPathname(biPath),
      false,
      `Expected non-portal pathname: ${String(biPath)}`,
    );
  }
});

test("normalizeThemePolicy sanitizes invalid inputs and preserves valid subset", () => {
  assert.deepEqual(normalizeThemePolicy(null), DEFAULT_THEME_POLICY);
  assert.deepEqual(normalizeThemePolicy(undefined), DEFAULT_THEME_POLICY);

  const normalized = normalizeThemePolicy({
    defaultThemeId: "royal-navy",
    enabledThemeIds: ["royal-navy", "bogus", "ocean-trust", "royal-navy"],
    allowUserThemeOverride: false,
  });
  assert.deepEqual(normalized, {
    defaultThemeId: "royal-navy",
    enabledThemeIds: ["royal-navy", "ocean-trust"],
    allowUserThemeOverride: false,
  });

  const emptyEnabled = normalizeThemePolicy({
    defaultThemeId: "emerald-growth",
    enabledThemeIds: ["invalid-id"],
  });
  assert.deepEqual(emptyEnabled, {
    defaultThemeId: "emerald-growth",
    enabledThemeIds: ["emerald-growth"],
    allowUserThemeOverride: true,
  });
});

test("resolveEffectiveThemeId enforces org policy on BI and bypasses it on portals", () => {
  const restrictedPolicy = {
    defaultThemeId: "royal-navy",
    enabledThemeIds: ["royal-navy", "ocean-trust"],
    allowUserThemeOverride: true,
  };

  // Valid personal theme within enabled list
  assert.equal(
    resolveEffectiveThemeId("ocean-trust", restrictedPolicy, { enforceOrgPolicy: true }),
    "ocean-trust",
  );

  // Disabled personal theme in localStorage falls back to org default
  assert.equal(
    resolveEffectiveThemeId("violet-future", restrictedPolicy, { enforceOrgPolicy: true }),
    "royal-navy",
  );

  // allowUserThemeOverride=false ignores localStorage even if theme is in enabled list
  assert.equal(
    resolveEffectiveThemeId(
      "ocean-trust",
      { ...restrictedPolicy, allowUserThemeOverride: false },
      { enforceOrgPolicy: true },
    ),
    "royal-navy",
  );

  // If org default is not inside enabledThemeIds, falls back to hr-partner (DEFAULT_THEME_ID)
  assert.equal(
    resolveEffectiveThemeId(
      "violet-future",
      {
        defaultThemeId: "executive-gold",
        enabledThemeIds: ["ocean-trust"],
        allowUserThemeOverride: false,
      },
      { enforceOrgPolicy: true },
    ),
    DEFAULT_THEME_ID,
  );

  // Portal surface (enforceOrgPolicy: false) bypasses BI restrictions
  assert.equal(
    resolveEffectiveThemeId(
      "violet-future",
      { ...restrictedPolicy, allowUserThemeOverride: false },
      { enforceOrgPolicy: false },
    ),
    "violet-future",
  );
  assert.equal(
    resolveEffectiveThemeId("bogus", restrictedPolicy, { enforceOrgPolicy: false }),
    DEFAULT_THEME_ID,
  );
});

test("buildThemeInitScript executed in Node vm matches resolveEffectiveThemeId across BI and portal routes", () => {
  const lockedPolicy = {
    defaultThemeId: "royal-navy",
    enabledThemeIds: ["royal-navy", "emerald-growth"],
    allowUserThemeOverride: true,
  };

  // 1. BI host + valid personal theme -> keeps personal theme
  const validPersonal = runInitScriptInVm({
    policy: lockedPolicy,
    isBiHost: true,
    pathname: "/dashboard",
    storedThemeId: "emerald-growth",
    prefersDark: false,
  });
  assert.equal(validPersonal.themeId, "emerald-growth");
  assert.equal(validPersonal.colorScheme, "light");
  assert.equal(
    validPersonal.cssVars.get("--primary"),
    THEMES.find((t) => t.id === "emerald-growth").light.primary,
  );

  // 2. BI host + disabled personal theme in localStorage -> falls back to org default
  const disabledPersonal = runInitScriptInVm({
    policy: lockedPolicy,
    isBiHost: true,
    pathname: "/admin/settings",
    storedThemeId: "violet-future",
    prefersDark: true,
  });
  assert.equal(disabledPersonal.themeId, "royal-navy");
  assert.equal(disabledPersonal.colorScheme, "dark");
  assert.equal(
    disabledPersonal.cssVars.get("--primary"),
    THEMES.find((t) => t.id === "royal-navy").dark.primary,
  );

  // 3. BI host + allowUserThemeOverride=false -> ignores localStorage
  const lockedOverride = runInitScriptInVm({
    policy: { ...lockedPolicy, allowUserThemeOverride: false },
    isBiHost: true,
    pathname: "/login",
    storedThemeId: "emerald-growth",
  });
  assert.equal(lockedOverride.themeId, "royal-navy");

  // 4. BI host + misconfigured defaultThemeId not in enabledThemeIds -> falls back to hr-partner
  const fallbackDefault = runInitScriptInVm({
    policy: {
      defaultThemeId: "executive-gold",
      enabledThemeIds: ["emerald-growth"],
      allowUserThemeOverride: false,
    },
    isBiHost: true,
    pathname: "/dashboard",
    storedThemeId: "emerald-growth",
  });
  assert.equal(fallbackDefault.themeId, "hr-partner");

  // 5. Portal pathnames on BI host bypass BI restrictions
  for (const portalPath of ["/partner/recruitment", "/worker/profile", "/viec-lam", "/portal"]) {
    const portalResult = runInitScriptInVm({
      policy: { ...lockedPolicy, allowUserThemeOverride: false },
      isBiHost: true,
      pathname: portalPath,
      storedThemeId: "violet-future",
    });
    assert.equal(
      portalResult.themeId,
      "violet-future",
      `Portal path ${portalPath} must bypass BI org theme restrictions`,
    );
  }

  // 6. Public Jobs host (isBiHost=false) ignores BI policy even on /login
  const publicHostResult = runInitScriptInVm({
    policy: { ...lockedPolicy, allowUserThemeOverride: false },
    isBiHost: false,
    pathname: "/login",
    storedThemeId: "violet-future",
  });
  assert.equal(publicHostResult.themeId, "violet-future");

  // 7. Zero-arg buildThemeInitScript() keeps backward compatibility
  const zeroArgResult = runInitScriptInVm({
    storedThemeId: "ocean-trust",
  });
  assert.equal(zeroArgResult.themeId, "ocean-trust");
});
