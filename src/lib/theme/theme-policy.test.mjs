import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import {
  BI_COLOR_MODE_COOKIE,
  BI_LAYOUT_PREF_COOKIE,
  BI_THEME_PREF_COOKIE,
  DEFAULT_THEME_ID,
  DEFAULT_THEME_POLICY,
  THEMES,
  THEME_STORAGE_KEY,
  buildThemeInitScript,
  getThemeFromList,
  isPortalPathname,
  isThemeIdValidInList,
  normalizeHiddenThemeIds,
  normalizeThemePolicy,
  parseColorModePrefCookie,
  parseLayoutPrefCookie,
  resolveEffectiveColorMode,
  resolveEffectiveLayoutId,
  resolveEffectiveThemeId,
  sanitizeSkinBackgroundUrl,
  toggleHiddenThemeId,
} from "./theme-registry.ts";

const SIDEBAR_CUSTOM_SKIN = {
  id: "tet-sidebar-2027",
  name: "Tết Sidebar 2027",
  supportedLayouts: ["sidebar"],
  isCustom: true,
  light: {
    bg: "#fff8f0",
    fg: "#1f1209",
    surface: "#ffffff",
    muted: "#6b4c35",
    border: "#f0d9c8",
    primary: "#b91c1c",
    secondary: "#92400e",
    accent: "#d97706",
    ring: "#b91c1c",
    tooltip: "#ffffff",
    onPrimary: "#ffffff",
    chart: [
      "#b91c1c",
      "#d97706",
      "#059669",
      "#0369a1",
      "#7c3aed",
      "#be185d",
      "#475569",
      "#65a30d",
    ],
  },
  dark: {
    bg: "#160c08",
    fg: "#f8ede3",
    surface: "#23140e",
    muted: "#d1b39e",
    border: "#40261b",
    primary: "#f87171",
    secondary: "#fbbf24",
    accent: "#fb923c",
    ring: "#f87171",
    tooltip: "#23140e",
    onPrimary: "#160c08",
    chart: [
      "#f87171",
      "#fbbf24",
      "#34d399",
      "#38bdf8",
      "#a78bfa",
      "#f472b6",
      "#94a3b8",
      "#a3e635",
    ],
  },
};

const BOTH_LAYOUTS_CUSTOM_SKIN = {
  id: "spring-festival",
  name: "Xuân Hội Nhập",
  supportedLayouts: ["topnav", "sidebar"],
  isCustom: true,
  light: {
    bg: "#f4fbf7",
    fg: "#0f2419",
    surface: "#ffffff",
    muted: "#3f6251",
    border: "#cde8da",
    primary: "#047857",
    secondary: "#0e7490",
    accent: "#d97706",
    ring: "#047857",
    tooltip: "#ffffff",
    onPrimary: "#ffffff",
    chart: [
      "#047857",
      "#0e7490",
      "#d97706",
      "#2563eb",
      "#7c3aed",
      "#be123c",
      "#475569",
      "#65a30d",
    ],
  },
  dark: {
    bg: "#071710",
    fg: "#e6f6ee",
    surface: "#0d2419",
    muted: "#9ec9b4",
    border: "#1a3f2d",
    primary: "#34d399",
    secondary: "#22d3ee",
    accent: "#fbbf24",
    ring: "#34d399",
    tooltip: "#0d2419",
    onPrimary: "#071710",
    chart: [
      "#34d399",
      "#22d3ee",
      "#fbbf24",
      "#60a5fa",
      "#a78bfa",
      "#fb7185",
      "#94a3b8",
      "#a3e635",
    ],
  },
};

function runInitScriptInVm({
  policy,
  isBiHost = false,
  customThemes,
  activeLayoutId,
  pathname = "/dashboard",
  storedThemeId = null,
  cookie = "",
  prefersDark = false,
  initialSkinBg = false,
} = {}) {
  const attrs = new Map();
  const cssVars = new Map();
  if (initialSkinBg) {
    attrs.set("data-bi-skin-bg", "true");
    cssVars.set("--bi-skin-bg-image", 'url("/api/branding/assets/stale")');
  }
  const style = {
    colorScheme: "",
    setProperty(name, value) {
      cssVars.set(name, value);
    },
    removeProperty(name) {
      cssVars.delete(name);
    },
  };
  const storage = new Map();
  if (storedThemeId !== null && storedThemeId !== undefined) {
    storage.set(THEME_STORAGE_KEY, storedThemeId);
  }
    let metaColorScheme = null;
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
      cookie,
      querySelector(selector) {
        if (selector === 'meta[name="color-scheme"]') {
          return {
            setAttribute(name, value) {
              if (name === "content") metaColorScheme = value;
            },
          };
        }
        return null;
      },
      documentElement: {
        style,
        setAttribute(name, value) {
          attrs.set(name, value);
        },
        removeAttribute(name) {
          attrs.delete(name);
        },
        getAttribute(name) {
          return attrs.get(name) ?? null;
        },
      },
    },
  };

  const script = buildThemeInitScript(
    policy === undefined && !isBiHost && customThemes === undefined && activeLayoutId === undefined
      ? undefined
      : { policy, isBiHost, customThemes, activeLayoutId },
  );
  assert.ok(!script.includes("password"));
  assert.ok(!script.includes("secret"));
  assert.ok(!script.includes("token"));

  vm.runInNewContext(script, sandbox);
  return {
    themeId: attrs.get("data-theme") ?? null,
    colorModeAttr: attrs.get("data-color-mode") ?? null,
    metaColorScheme,
    skinBgAttr: attrs.get("data-bi-skin-bg") ?? null,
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
    layoutId: "topnav",
    defaultThemeId: "royal-navy",
    enabledThemeIds: ["royal-navy", "ocean-trust"],
    allowUserThemeOverride: false,
    allowUserLayoutOverride: true,
  });

  const emptyEnabled = normalizeThemePolicy({
    layoutId: "sidebar",
    defaultThemeId: "emerald-growth",
    enabledThemeIds: ["invalid-id"],
    allowUserLayoutOverride: false,
  });
  assert.deepEqual(emptyEnabled, {
    layoutId: "sidebar",
    defaultThemeId: "emerald-growth",
    enabledThemeIds: ["emerald-growth"],
    allowUserThemeOverride: true,
    allowUserLayoutOverride: false,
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

  // If org default is not inside enabledThemeIds, falls back to first compatible enabled theme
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
    "ocean-trust",
  );

  // If no enabled theme is compatible with activeLayoutId, falls back to hr-partner (DEFAULT_THEME_ID)
  assert.equal(
    resolveEffectiveThemeId(
      SIDEBAR_CUSTOM_SKIN.id,
      {
        defaultThemeId: SIDEBAR_CUSTOM_SKIN.id,
        enabledThemeIds: [SIDEBAR_CUSTOM_SKIN.id],
        allowUserThemeOverride: true,
      },
      {
        enforceOrgPolicy: true,
        customThemes: [SIDEBAR_CUSTOM_SKIN],
        activeLayoutId: "topnav",
      },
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

  // 4. BI host + misconfigured defaultThemeId not in enabledThemeIds -> falls back to first compatible enabled theme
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
  assert.equal(fallbackDefault.themeId, "emerald-growth");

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

test("isThemeIdValidInList and getThemeFromList handle custom skins safely", () => {
  const combined = [...THEMES, SIDEBAR_CUSTOM_SKIN, BOTH_LAYOUTS_CUSTOM_SKIN];
  assert.equal(isThemeIdValidInList(SIDEBAR_CUSTOM_SKIN.id, combined), true);
  assert.equal(isThemeIdValidInList(SIDEBAR_CUSTOM_SKIN.id, THEMES), false);
  assert.equal(getThemeFromList(SIDEBAR_CUSTOM_SKIN.id, combined).name, SIDEBAR_CUSTOM_SKIN.name);
  assert.equal(getThemeFromList("non-existent", combined).id, DEFAULT_THEME_ID);
});

test("resolveEffectiveThemeId resolves custom skins, layout compatibility, disabled custom skins, and portal isolation", () => {
  const customThemes = [SIDEBAR_CUSTOM_SKIN, BOTH_LAYOUTS_CUSTOM_SKIN];
  const policy = {
    defaultThemeId: SIDEBAR_CUSTOM_SKIN.id,
    enabledThemeIds: [SIDEBAR_CUSTOM_SKIN.id, BOTH_LAYOUTS_CUSTOM_SKIN.id, "royal-navy"],
    allowUserThemeOverride: true,
  };

  // Compatible custom skin as org default on sidebar layout
  assert.equal(
    resolveEffectiveThemeId(null, policy, {
      enforceOrgPolicy: true,
      customThemes,
      activeLayoutId: "sidebar",
    }),
    SIDEBAR_CUSTOM_SKIN.id,
  );

  // User override selecting compatible custom skin
  assert.equal(
    resolveEffectiveThemeId(BOTH_LAYOUTS_CUSTOM_SKIN.id, policy, {
      enforceOrgPolicy: true,
      customThemes,
      activeLayoutId: "sidebar",
    }),
    BOTH_LAYOUTS_CUSTOM_SKIN.id,
  );

  // Disabled custom skin (not in enabledThemeIds) falls back to org default
  assert.equal(
    resolveEffectiveThemeId(
      BOTH_LAYOUTS_CUSTOM_SKIN.id,
      {
        defaultThemeId: "royal-navy",
        enabledThemeIds: ["royal-navy", SIDEBAR_CUSTOM_SKIN.id],
        allowUserThemeOverride: true,
      },
      {
        enforceOrgPolicy: true,
        customThemes,
        activeLayoutId: "sidebar",
      },
    ),
    "royal-navy",
  );

  // Layout incompatibility: sidebar-only default on topnav falls back to first compatible enabled theme
  assert.equal(
    resolveEffectiveThemeId(SIDEBAR_CUSTOM_SKIN.id, policy, {
      enforceOrgPolicy: true,
      customThemes,
      activeLayoutId: "topnav",
    }),
    BOTH_LAYOUTS_CUSTOM_SKIN.id,
  );

  // Layout incompatibility when ALL enabled themes are sidebar-only -> ultimate fallback hr-partner
  assert.equal(
    resolveEffectiveThemeId(
      SIDEBAR_CUSTOM_SKIN.id,
      {
        defaultThemeId: SIDEBAR_CUSTOM_SKIN.id,
        enabledThemeIds: [SIDEBAR_CUSTOM_SKIN.id],
        allowUserThemeOverride: true,
      },
      {
        enforceOrgPolicy: true,
        customThemes,
        activeLayoutId: "topnav",
      },
    ),
    DEFAULT_THEME_ID,
  );

  // Portal surface (enforceOrgPolicy: false) strictly ignores customThemes
  assert.equal(
    resolveEffectiveThemeId(BOTH_LAYOUTS_CUSTOM_SKIN.id, policy, {
      enforceOrgPolicy: false,
      customThemes,
      activeLayoutId: "sidebar",
    }),
    DEFAULT_THEME_ID,
  );
  assert.equal(
    resolveEffectiveThemeId("ocean-trust", policy, {
      enforceOrgPolicy: false,
      customThemes,
      activeLayoutId: "sidebar",
    }),
    "ocean-trust",
  );
});

test("buildThemeInitScript in Node vm applies custom skins in light/dark mode, handles layout fallback, escapes <, and isolates portals", () => {
  const customThemes = [SIDEBAR_CUSTOM_SKIN, BOTH_LAYOUTS_CUSTOM_SKIN];
  const policy = {
    defaultThemeId: SIDEBAR_CUSTOM_SKIN.id,
    enabledThemeIds: [SIDEBAR_CUSTOM_SKIN.id, BOTH_LAYOUTS_CUSTOM_SKIN.id, "hr-partner"],
    allowUserThemeOverride: true,
  };

  // 1. Custom skin on BI sidebar in light mode
  const lightCustom = runInitScriptInVm({
    policy,
    isBiHost: true,
    customThemes,
    activeLayoutId: "sidebar",
    pathname: "/dashboard",
    prefersDark: false,
  });
  assert.equal(lightCustom.themeId, SIDEBAR_CUSTOM_SKIN.id);
  assert.equal(lightCustom.colorScheme, "light");
  assert.equal(lightCustom.cssVars.get("--primary"), SIDEBAR_CUSTOM_SKIN.light.primary);
  assert.equal(lightCustom.cssVars.get("--chart-1"), SIDEBAR_CUSTOM_SKIN.light.chart[0]);
  assert.equal(lightCustom.cssVars.get("--chart-8"), SIDEBAR_CUSTOM_SKIN.light.chart[7]);

  // 2. Custom skin on BI sidebar in OS dark mode
  const darkCustom = runInitScriptInVm({
    policy,
    isBiHost: true,
    customThemes,
    activeLayoutId: "sidebar",
    pathname: "/dashboard",
    prefersDark: true,
  });
  assert.equal(darkCustom.themeId, SIDEBAR_CUSTOM_SKIN.id);
  assert.equal(darkCustom.colorScheme, "dark");
  assert.equal(darkCustom.cssVars.get("--primary"), SIDEBAR_CUSTOM_SKIN.dark.primary);
  assert.equal(darkCustom.cssVars.get("--chart-1"), SIDEBAR_CUSTOM_SKIN.dark.chart[0]);
  assert.equal(darkCustom.cssVars.get("--chart-8"), SIDEBAR_CUSTOM_SKIN.dark.chart[7]);

  // 3. Layout incompatibility pre-paint fallback (sidebar-only default on topnav -> spring-festival)
  const topnavFallback = runInitScriptInVm({
    policy,
    isBiHost: true,
    customThemes,
    activeLayoutId: "topnav",
    pathname: "/dashboard",
    storedThemeId: SIDEBAR_CUSTOM_SKIN.id,
    prefersDark: false,
  });
  assert.equal(topnavFallback.themeId, BOTH_LAYOUTS_CUSTOM_SKIN.id);
  assert.equal(topnavFallback.cssVars.get("--primary"), BOTH_LAYOUTS_CUSTOM_SKIN.light.primary);

  // 4. Ultimate pre-paint fallback to hr-partner when no enabled theme supports topnav
  const ultimateFallback = runInitScriptInVm({
    policy: {
      defaultThemeId: SIDEBAR_CUSTOM_SKIN.id,
      enabledThemeIds: [SIDEBAR_CUSTOM_SKIN.id],
      allowUserThemeOverride: true,
    },
    isBiHost: true,
    customThemes: [SIDEBAR_CUSTOM_SKIN],
    activeLayoutId: "topnav",
    pathname: "/dashboard",
    storedThemeId: SIDEBAR_CUSTOM_SKIN.id,
  });
  assert.equal(ultimateFallback.themeId, DEFAULT_THEME_ID);
  assert.equal(
    ultimateFallback.cssVars.get("--primary"),
    THEMES.find((t) => t.id === DEFAULT_THEME_ID).light.primary,
  );

  // 5. Portal pathnames ignore customThemes completely even on BI host
  for (const portalPath of ["/viec-lam", "/worker/profile", "/partner/recruitment"]) {
    const portalCustomStored = runInitScriptInVm({
      policy,
      isBiHost: true,
      customThemes,
      activeLayoutId: "sidebar",
      pathname: portalPath,
      storedThemeId: SIDEBAR_CUSTOM_SKIN.id,
    });
    assert.equal(
      portalCustomStored.themeId,
      DEFAULT_THEME_ID,
      `Portal ${portalPath} must ignore custom skin stored in localStorage`,
    );

    const portalBuiltinStored = runInitScriptInVm({
      policy,
      isBiHost: true,
      customThemes,
      activeLayoutId: "sidebar",
      pathname: portalPath,
      storedThemeId: "violet-future",
    });
    assert.equal(
      portalBuiltinStored.themeId,
      "violet-future",
      `Portal ${portalPath} must keep built-in user choice`,
    );
  }

  // 6. Script escapes '<' safely in custom skin names
  const xssSkin = {
    ...BOTH_LAYOUTS_CUSTOM_SKIN,
    id: "safe-escape-skin",
    name: "</script><script>alert(1)</script>",
  };
  const escapedScript = buildThemeInitScript({
    policy: { defaultThemeId: xssSkin.id, enabledThemeIds: [xssSkin.id] },
    isBiHost: true,
    customThemes: [xssSkin],
    activeLayoutId: "topnav",
  });
  assert.ok(!escapedScript.includes("</script>"));
  assert.ok(escapedScript.includes("\\u003c/script>"));
  const xssVmResult = runInitScriptInVm({
    policy: { defaultThemeId: xssSkin.id, enabledThemeIds: [xssSkin.id] },
    isBiHost: true,
    customThemes: [xssSkin],
    activeLayoutId: "topnav",
  });
  assert.equal(xssVmResult.themeId, xssSkin.id);
});

test("sanitizeSkinBackgroundUrl accepts only strict internal branding/admin asset URLs", () => {
  const validPublic = "/api/branding/assets/550e8400-e29b-41d4-a716-446655440000";
  const validPublicVersioned = `${validPublic}?v=0123456789abcdef`;
  const validDraft = "/api/admin/settings/appearance/assets/550e8400-e29b-41d4-a716-446655440000?v=abcdef0123456789";

  assert.equal(sanitizeSkinBackgroundUrl(validPublic), validPublic);
  assert.equal(sanitizeSkinBackgroundUrl(`  ${validPublicVersioned}  `), validPublicVersioned);
  assert.equal(sanitizeSkinBackgroundUrl(validDraft), validDraft);

  for (const invalid of [
    null,
    undefined,
    "",
    "   ",
    "https://evil.example.com/bg.png",
    "http://localhost/api/branding/assets/550e8400-e29b-41d4-a716-446655440000",
    "//evil.example.com/api/branding/assets/550e8400-e29b-41d4-a716-446655440000",
    "data:image/png;base64,iVBORw0KGgo=",
    "javascript:alert(1)",
    "/api/branding/assets/not-a-uuid",
    "/api/branding/assets/550e8400-e29b-41d4-a716-446655440000?v=bad",
    "/api/branding/assets/550e8400-e29b-41d4-a716-446655440000/../other",
    "/brand/hrpartner-logo.png",
  ]) {
    assert.equal(
      sanitizeSkinBackgroundUrl(invalid),
      null,
      `Expected rejected backgroundUrl: ${String(invalid)}`,
    );
  }
});

test("buildThemeInitScript sets data-bi-skin-bg and --bi-skin-bg-image strictly on BI and clears on built-ins and portals", () => {
  const bgUrl = "/api/branding/assets/550e8400-e29b-41d4-a716-446655440000?v=0123456789abcdef";
  const skinWithBg = {
    ...BOTH_LAYOUTS_CUSTOM_SKIN,
    id: "skin-with-raster",
    backgroundUrl: bgUrl,
  };
  const policy = {
    defaultThemeId: skinWithBg.id,
    enabledThemeIds: [skinWithBg.id, "hr-partner"],
    allowUserThemeOverride: true,
  };

  // 1. BI host + non-portal route + custom skin with backgroundUrl -> sets data-bi-skin-bg & --bi-skin-bg-image
  const biWithBg = runInitScriptInVm({
    policy,
    isBiHost: true,
    customThemes: [skinWithBg],
    activeLayoutId: "sidebar",
    pathname: "/dashboard",
  });
  assert.equal(biWithBg.themeId, skinWithBg.id);
  assert.equal(biWithBg.skinBgAttr, "true");
  assert.equal(biWithBg.cssVars.get("--bi-skin-bg-image"), `url("${bgUrl}")`);

  // 2. Switching to a built-in theme clears stale data-bi-skin-bg & --bi-skin-bg-image
  const biBuiltin = runInitScriptInVm({
    policy,
    isBiHost: true,
    customThemes: [skinWithBg],
    activeLayoutId: "sidebar",
    pathname: "/dashboard",
    storedThemeId: "hr-partner",
    initialSkinBg: true,
  });
  assert.equal(biBuiltin.themeId, "hr-partner");
  assert.equal(biBuiltin.skinBgAttr, null);
  assert.equal(biBuiltin.cssVars.has("--bi-skin-bg-image"), false);

  // 3. Untrusted backgroundUrl is stripped during script serialization
  const badBgSkin = {
    ...BOTH_LAYOUTS_CUSTOM_SKIN,
    id: "bad-bg-skin",
    backgroundUrl: "https://evil.example.com/bg.png",
  };
  const biBadBg = runInitScriptInVm({
    policy: { defaultThemeId: badBgSkin.id, enabledThemeIds: [badBgSkin.id] },
    isBiHost: true,
    customThemes: [badBgSkin],
    activeLayoutId: "topnav",
    pathname: "/dashboard",
    initialSkinBg: true,
  });
  assert.equal(biBadBg.themeId, badBgSkin.id);
  assert.equal(biBadBg.skinBgAttr, null);
  assert.equal(biBadBg.cssVars.has("--bi-skin-bg-image"), false);

  // 4. Portal routes strictly clear data-bi-skin-bg & --bi-skin-bg-image
  for (const portalPath of ["/viec-lam", "/worker/profile", "/partner/recruitment"]) {
    const portalResult = runInitScriptInVm({
      policy,
      isBiHost: true,
      customThemes: [skinWithBg],
      activeLayoutId: "sidebar",
      pathname: portalPath,
      initialSkinBg: true,
    });
    assert.equal(portalResult.skinBgAttr, null, `Portal ${portalPath} must clear data-bi-skin-bg`);
    assert.equal(
      portalResult.cssVars.has("--bi-skin-bg-image"),
      false,
      `Portal ${portalPath} must clear --bi-skin-bg-image`,
    );
  }
});

test("personal layout, color mode, hidden theme helpers, and init-script cookies", () => {
  assert.equal(parseLayoutPrefCookie("sidebar"), "sidebar");
  assert.equal(parseLayoutPrefCookie(" topnav "), "topnav");
  assert.equal(parseLayoutPrefCookie("bogus"), "system");
  assert.equal(parseLayoutPrefCookie(null), "system");

  assert.equal(parseColorModePrefCookie("dark"), "dark");
  assert.equal(parseColorModePrefCookie("light"), "light");
  assert.equal(parseColorModePrefCookie("auto"), "system");
  assert.equal(parseColorModePrefCookie(undefined), "system");

  assert.equal(
    resolveEffectiveLayoutId("sidebar", { layoutId: "topnav", allowUserLayoutOverride: true }),
    "sidebar",
  );
  assert.equal(
    resolveEffectiveLayoutId("system", { layoutId: "sidebar", allowUserLayoutOverride: true }),
    "sidebar",
  );
  assert.equal(
    resolveEffectiveLayoutId("sidebar", { layoutId: "topnav", allowUserLayoutOverride: false }),
    "topnav",
  );
  assert.equal(
    resolveEffectiveLayoutId("sidebar", { layoutId: "sidebar", allowUserLayoutOverride: true }, false),
    "topnav",
  );

  assert.equal(resolveEffectiveColorMode("system", "dark"), "dark");
  assert.equal(resolveEffectiveColorMode("light", "dark"), "light");
  assert.equal(resolveEffectiveColorMode("dark", "light"), "dark");

  assert.deepEqual(normalizeHiddenThemeIds("bad", ["a", "b"], "a"), []);
  assert.deepEqual(normalizeHiddenThemeIds(["a", "b", "x", "b"], ["a", "b", "c"], "a"), ["b"]);
  assert.deepEqual(normalizeHiddenThemeIds(["a", "b"], ["a", "b"], "missing"), ["b"]);

  assert.deepEqual(toggleHiddenThemeId([], "a", ["a", "b"], "a"), []);
  assert.deepEqual(toggleHiddenThemeId([], "b", ["a", "b"], "a"), ["b"]);
  assert.deepEqual(toggleHiddenThemeId(["b"], "b", ["a", "b"], "a"), []);
  assert.deepEqual(toggleHiddenThemeId([], "a", ["a"], "other"), []);

  const cookieResult = runInitScriptInVm({
    policy: {
      layoutId: "topnav",
      defaultThemeId: "hr-partner",
      enabledThemeIds: ["hr-partner", "ocean-trust", SIDEBAR_CUSTOM_SKIN.id],
      allowUserThemeOverride: true,
      allowUserLayoutOverride: true,
    },
    isBiHost: true,
    customThemes: [SIDEBAR_CUSTOM_SKIN],
    activeLayoutId: "topnav",
    storedThemeId: "ocean-trust",
    prefersDark: false,
    cookie: `${BI_COLOR_MODE_COOKIE}=dark; ${BI_THEME_PREF_COOKIE}=${SIDEBAR_CUSTOM_SKIN.id}; ${BI_LAYOUT_PREF_COOKIE}=sidebar`,
  });
  assert.equal(cookieResult.themeId, SIDEBAR_CUSTOM_SKIN.id);
  assert.equal(cookieResult.colorModeAttr, "dark");
  assert.equal(cookieResult.colorScheme, "dark");
  assert.equal(cookieResult.metaColorScheme, "dark");
  assert.equal(cookieResult.cssVars.get("--primary"), SIDEBAR_CUSTOM_SKIN.dark.primary);

  const lockedLayoutResult = runInitScriptInVm({
    policy: {
      layoutId: "topnav",
      defaultThemeId: "hr-partner",
      enabledThemeIds: ["hr-partner", SIDEBAR_CUSTOM_SKIN.id],
      allowUserThemeOverride: true,
      allowUserLayoutOverride: false,
    },
    isBiHost: true,
    customThemes: [SIDEBAR_CUSTOM_SKIN],
    activeLayoutId: "topnav",
    prefersDark: true,
    cookie: `${BI_COLOR_MODE_COOKIE}=light; ${BI_THEME_PREF_COOKIE}=${SIDEBAR_CUSTOM_SKIN.id}; ${BI_LAYOUT_PREF_COOKIE}=sidebar`,
  });
  assert.equal(lockedLayoutResult.themeId, "hr-partner");
  assert.equal(lockedLayoutResult.colorModeAttr, "light");
  assert.equal(lockedLayoutResult.metaColorScheme, "light");
});
