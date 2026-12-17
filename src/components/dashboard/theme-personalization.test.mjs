import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import Module, { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

function readRel(relPath) {
  return readFileSync(path.join(repoRoot, relPath), "utf8");
}

function resolveCandidate(basePath) {
  for (const candidate of [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.tsx"),
  ]) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      // ignore
    }
  }
  return null;
}

const mockEnv = {
  pathname: "/dashboard",
  cookies: new Map(),
  appearance: null,
  userPreferences: { accountScopeKey: null, preferences: null },
};

function loadCjsTsModule(filePath, overrides = {}, cache = new Map()) {
  const abs = path.resolve(filePath);
  if (cache.has(abs)) return cache.get(abs).exports;
  if (abs.endsWith(".css")) return {};
  const src = readFileSync(abs, "utf8");
  const { outputText } = ts.transpileModule(src, {
    fileName: abs,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  cache.set(abs, mod);
  const localRequire = Module.createRequire(abs);
  const customRequire = (specifier) => {
    if (Object.prototype.hasOwnProperty.call(overrides, specifier)) {
      return overrides[specifier];
    }
    if (specifier.endsWith(".css")) return {};
    if (specifier.startsWith("@/")) {
      const resolved = resolveCandidate(path.join(repoRoot, "src", specifier.slice(2)));
      if (resolved) return loadCjsTsModule(resolved, overrides, cache);
    }
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      const resolved = resolveCandidate(path.resolve(path.dirname(abs), specifier));
      if (resolved) return loadCjsTsModule(resolved, overrides, cache);
    }
    return localRequire(specifier);
  };
  const fn = new Function("exports", "require", "module", "__filename", "__dirname", outputText);
  fn(mod.exports, customRequire, mod, abs, path.dirname(abs));
  return mod.exports;
}

function createFakeDom({ prefersDark = false, protocol = "https:" } = {}) {
  let dark = prefersDark;
  const attrs = new Map();
  const cssVars = new Map();
  const style = {
    colorScheme: "",
    setProperty(name, value) {
      cssVars.set(name, value);
    },
    removeProperty(name) {
      cssVars.delete(name);
    },
  };
  const cookieStore = new Map();
  const cookieWrites = [];
  const meta = { content: "light dark" };
  const storage = new Map();
  const windowListeners = new Map();
  const mediaListeners = new Set();

  const documentObj = {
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
    body: { __portalRoot: true },
    querySelector(selector) {
      if (selector === 'meta[name="color-scheme"]') return meta;
      return null;
    },
    addEventListener() {},
    removeEventListener() {},
    activeElement: null,
  };
  Object.defineProperty(documentObj, "cookie", {
    get() {
      return Array.from(cookieStore.entries())
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join("; ");
    },
    set(raw) {
      cookieWrites.push(String(raw));
      const [pair, ...parts] = String(raw).split(";");
      const eq = pair.indexOf("=");
      if (eq === -1) return;
      const name = pair.slice(0, eq).trim();
      const val = pair.slice(eq + 1).trim();
      const hasZeroMaxAge = parts.some((p) => p.trim().toLowerCase() === "max-age=0");
      if (hasZeroMaxAge) cookieStore.delete(name);
      else cookieStore.set(name, decodeURIComponent(val));
    },
  });

  const windowObj = {
    location: { protocol, pathname: mockEnv.pathname },
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia(query) {
      return {
        matches: query.includes("dark") ? dark : false,
        addEventListener(_ev, cb) {
          mediaListeners.add(cb);
        },
        removeEventListener(_ev, cb) {
          mediaListeners.delete(cb);
        },
      };
    },
    localStorage: {
      getItem(k) {
        return storage.has(k) ? storage.get(k) : null;
      },
      setItem(k, v) {
        storage.set(k, String(v));
      },
      removeItem(k) {
        storage.delete(k);
      },
    },
    addEventListener(ev, cb) {
      if (!windowListeners.has(ev)) windowListeners.set(ev, new Set());
      windowListeners.get(ev).add(cb);
    },
    removeEventListener(ev, cb) {
      windowListeners.get(ev)?.delete(cb);
    },
  };

  return {
    documentObj,
    windowObj,
    attrs,
    cssVars,
    style,
    meta,
    cookieStore,
    cookieWrites,
    storage,
    setPrefersDark(next) {
      dark = next;
    },
    dispatchStorage(event) {
      for (const cb of windowListeners.get("storage") ?? []) cb(event);
    },
  };
}

function createStatefulReact() {
  const states = [];
  const memos = [];
  const refs = [];
  let pendingEffects = [];
  let cursor = { state: 0, memo: 0, ref: 0, id: 0 };
  const contextValues = new Map();

  const fakeReact = {
    ...React,
    createContext(defaultValue) {
      const ctx = { _currentValue: defaultValue };
      ctx.Provider = function Provider({ value, children }) {
        contextValues.set(ctx, value);
        return children;
      };
      return ctx;
    },
    useContext(ctx) {
      return contextValues.has(ctx) ? contextValues.get(ctx) : ctx._currentValue;
    },
    useState(initial) {
      const i = cursor.state++;
      if (!(i in states)) {
        states[i] = typeof initial === "function" ? initial() : initial;
      }
      const setState = (next) => {
        states[i] = typeof next === "function" ? next(states[i]) : next;
      };
      return [states[i], setState];
    },
    useMemo(factory, deps) {
      const i = cursor.memo++;
      const prev = memos[i];
      const changed =
        !prev || !deps || deps.length !== prev.deps.length || deps.some((d, idx) => !Object.is(d, prev.deps[idx]));
      if (changed) memos[i] = { value: factory(), deps: deps ? [...deps] : undefined };
      return memos[i].value;
    },
    useCallback(fn, deps) {
      return fakeReact.useMemo(() => fn, deps);
    },
    useRef(initial) {
      const i = cursor.ref++;
      if (!(i in refs)) refs[i] = { current: initial };
      return refs[i];
    },
    useId() {
      return `r-${cursor.id++}`;
    },
    useEffect(effect) {
      pendingEffects.push(effect);
    },
    useLayoutEffect(effect) {
      pendingEffects.push(effect);
    },
    useSyncExternalStore(_sub, getSnapshot) {
      return getSnapshot();
    },
  };

  function beginRender() {
    cursor = { state: 0, memo: 0, ref: 0, id: 0 };
    pendingEffects = [];
  }
  function flushEffects() {
    const queue = pendingEffects;
    pendingEffects = [];
    for (const fn of queue) fn();
  }
  return { fakeReact, beginRender, flushEffects, contextValues };
}

function collectNodes(node, predicate, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props && node.props.children !== undefined) {
    collectNodes(node.props.children, predicate, out);
  }
  return out;
}

function collectText(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (typeof node === "object" && node.props) return collectText(node.props.children);
  return "";
}

const SIDEBAR_ONLY_SKIN = {
  id: "acme-sidebar-only",
  name: "Acme Sidebar",
  supportedLayouts: ["sidebar"],
  isCustom: true,
  light: {
    bg: "#f8fafc",
    fg: "#0f172a",
    surface: "#ffffff",
    muted: "#475569",
    border: "#cbd5e1",
    primary: "#1d4ed8",
    secondary: "#1e3a8a",
    accent: "#0284c7",
    ring: "#1d4ed8",
    tooltip: "#ffffff",
    onPrimary: "#ffffff",
    chart: ["#1d4ed8", "#0284c7", "#0d9488", "#059669", "#d97706", "#7c3aed", "#be123c", "#475569"],
  },
  dark: {
    bg: "#0b1120",
    fg: "#e2e8f0",
    surface: "#0f172a",
    muted: "#94a3b8",
    border: "#1e293b",
    primary: "#60a5fa",
    secondary: "#93c5fd",
    accent: "#38bdf8",
    ring: "#60a5fa",
    tooltip: "#1e293b",
    onPrimary: "#0b1120",
    chart: ["#60a5fa", "#38bdf8", "#2dd4bf", "#34d399", "#fbbf24", "#a78bfa", "#fb7185", "#94a3b8"],
  },
};

function withDom(dom, fn) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = dom.documentObj;
  globalThis.window = dom.windowObj;
  try {
    return fn();
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
}

test("ThemeProvider: layout override (system/topnav/sidebar), admin lock, and incompatible skin fallback", () => {
  const dom = createFakeDom({ prefersDark: false });
  withDom(dom, () => {
    const { fakeReact, beginRender, flushEffects } = createStatefulReact();
    let previewState = null;
    const { ThemeProvider } = loadCjsTsModule(
      path.join(repoRoot, "src/lib/theme/theme-provider.tsx"),
      {
        react: fakeReact,
        "next/navigation": { usePathname: () => "/dashboard" },
        "@/components/appearance/bi-appearance-preview": {
          useOptionalBiAppearancePreview: () => previewState,
        },
        "./use-mounted": { useMounted: () => true },
      },
    );

    const policy = {
      layoutId: "topnav",
      defaultThemeId: "hr-partner",
      enabledThemeIds: ["hr-partner", "ocean-trust", SIDEBAR_ONLY_SKIN.id],
      allowUserThemeOverride: true,
      allowUserLayoutOverride: true,
    };

    const renderCtx = (overridePolicy = policy, extra = {}) => {
      beginRender();
      const el = ThemeProvider({
        isBiHost: true,
        initialPolicy: overridePolicy,
        customThemes: [SIDEBAR_ONLY_SKIN],
        initialLayoutPreference: "system",
        initialColorModePreference: "system",
        children: null,
        ...extra,
      });
      flushEffects();
      return el.props.value;
    };

    let ctx = renderCtx();
    assert.equal(ctx.layoutPreference, "system");
    assert.equal(ctx.effectiveLayoutId, "topnav");
    assert.equal(ctx.canUserSelectLayout, true);

    // Switch to sidebar -> cookie written with SameSite=Lax; Path=/; Max-Age=31536000; Secure
    ctx.setLayoutPreference("sidebar");
    ctx = renderCtx();
    assert.equal(ctx.layoutPreference, "sidebar");
    assert.equal(ctx.effectiveLayoutId, "sidebar");
    assert.equal(dom.cookieStore.get("bi_pref_layout"), "sidebar");
    assert.match(
      dom.cookieWrites.at(-1),
      /bi_pref_layout=sidebar; Path=\/; Max-Age=31536000; SameSite=Lax; Secure/,
    );

    // Select sidebar-only custom skin while on sidebar
    ctx.setTheme(SIDEBAR_ONLY_SKIN.id);
    ctx = renderCtx();
    assert.equal(ctx.themeId, SIDEBAR_ONLY_SKIN.id);
    assert.equal(dom.cookieStore.get("bi_pref_theme"), SIDEBAR_ONLY_SKIN.id);

    // Switch back to topnav -> incompatible sidebar-only skin smoothly falls back to compatible enabled theme
    ctx.setLayoutPreference("topnav");
    ctx = renderCtx();
    assert.equal(ctx.effectiveLayoutId, "topnav");
    assert.equal(ctx.themeId, "hr-partner");
    assert.equal(dom.attrs.get("data-theme"), "hr-partner");

    // Admin preview layout overrides user choice without overwriting cookie
    previewState = { isPreviewActive: true, preview: { layoutId: "sidebar" } };
    ctx = renderCtx();
    assert.equal(ctx.effectiveLayoutId, "sidebar");
    assert.equal(dom.cookieStore.get("bi_pref_layout"), "topnav");
    previewState = null;

    // Back to system -> clears cookie with Max-Age=0
    ctx.setLayoutPreference("system");
    ctx = renderCtx();
    assert.equal(ctx.layoutPreference, "system");
    assert.equal(ctx.effectiveLayoutId, "topnav");
    assert.equal(dom.cookieStore.has("bi_pref_layout"), false);
    assert.match(dom.cookieWrites.at(-1), /bi_pref_layout=; Path=\/; Max-Age=0;/);

    // Locked by admin (allowUserLayoutOverride = false)
    const lockedPolicy = { ...policy, layoutId: "sidebar", allowUserLayoutOverride: false };
    ctx = renderCtx(lockedPolicy);
    assert.equal(ctx.canUserSelectLayout, false);
    assert.equal(ctx.allowUserLayoutOverride, false);
    assert.equal(ctx.effectiveLayoutId, "sidebar");
    ctx.setLayoutPreference("topnav");
    ctx = renderCtx(lockedPolicy);
    assert.equal(ctx.effectiveLayoutId, "sidebar");
    assert.equal(dom.cookieStore.has("bi_pref_layout"), false);
  });
});

test("ThemeProvider: color mode override (system/light/dark) updates data-color-mode, colorScheme, meta, and cookies", () => {
  const dom = createFakeDom({ prefersDark: true });
  withDom(dom, () => {
    const { fakeReact, beginRender, flushEffects } = createStatefulReact();
    const { ThemeProvider } = loadCjsTsModule(
      path.join(repoRoot, "src/lib/theme/theme-provider.tsx"),
      {
        react: fakeReact,
        "next/navigation": { usePathname: () => "/dashboard" },
        "@/components/appearance/bi-appearance-preview": {
          useOptionalBiAppearancePreview: () => null,
        },
        "./use-mounted": { useMounted: () => true },
      },
    );

    const renderCtx = () => {
      beginRender();
      const el = ThemeProvider({
        isBiHost: true,
        initialLayoutPreference: "system",
        initialColorModePreference: "system",
        children: null,
      });
      flushEffects();
      return el.props.value;
    };

    // System with OS dark
    let ctx = renderCtx();
    assert.equal(ctx.colorModePreference, "system");
    assert.equal(ctx.mode, "dark");
    assert.equal(dom.attrs.get("data-color-mode"), "dark");
    assert.equal(dom.style.colorScheme, "dark");
    assert.equal(dom.meta.content, "light dark");

    // Force light while OS is dark
    ctx.setColorModePreference("light");
    ctx = renderCtx();
    assert.equal(ctx.colorModePreference, "light");
    assert.equal(ctx.mode, "light");
    assert.equal(dom.attrs.get("data-color-mode"), "light");
    assert.equal(dom.style.colorScheme, "light");
    assert.equal(dom.meta.content, "light");
    assert.equal(dom.cookieStore.get("bi_pref_color_mode"), "light");

    // Force dark while OS is light
    dom.setPrefersDark(false);
    ctx.setColorModePreference("dark");
    ctx = renderCtx();
    assert.equal(ctx.mode, "dark");
    assert.equal(dom.attrs.get("data-color-mode"), "dark");
    assert.equal(dom.style.colorScheme, "dark");
    assert.equal(dom.meta.content, "dark");
    assert.equal(dom.cookieStore.get("bi_pref_color_mode"), "dark");

    // Revert to system -> clears cookie, follows OS light
    ctx.setColorModePreference("system");
    ctx = renderCtx();
    assert.equal(ctx.mode, "light");
    assert.equal(dom.attrs.get("data-color-mode"), "light");
    assert.equal(dom.meta.content, "light dark");
    assert.equal(dom.cookieStore.has("bi_pref_color_mode"), false);
  });

  const globalsCss = readRel("src/app/globals.css");
  assert.match(globalsCss, /@custom-variant dark\b/);
  assert.match(globalsCss, /:root\[data-color-mode="dark"\]/);
  assert.match(globalsCss, /:root\[data-color-mode="light"\]/);
});

test("ThemeProvider & ThemeSelector: scheme visibility guard (cannot hide active or last) and resetPersonalPreferences", () => {
  const dom = createFakeDom({ prefersDark: false });
  withDom(dom, () => {
    const { fakeReact, beginRender, flushEffects } = createStatefulReact();
    const { ThemeProvider } = loadCjsTsModule(
      path.join(repoRoot, "src/lib/theme/theme-provider.tsx"),
      {
        react: fakeReact,
        "next/navigation": { usePathname: () => "/dashboard" },
        "@/components/appearance/bi-appearance-preview": {
          useOptionalBiAppearancePreview: () => null,
        },
        "./use-mounted": { useMounted: () => true },
      },
    );

    const policy = {
      layoutId: "topnav",
      defaultThemeId: "hr-partner",
      enabledThemeIds: ["hr-partner", "ocean-trust", "emerald-growth"],
      allowUserThemeOverride: true,
      allowUserLayoutOverride: true,
    };

    const renderCtx = () => {
      beginRender();
      const el = ThemeProvider({
        isBiHost: true,
        initialPolicy: policy,
        initialLayoutPreference: "system",
        initialColorModePreference: "system",
        children: null,
      });
      flushEffects();
      return el.props.value;
    };

    let ctx = renderCtx();

    // Cross-tab storage sync on a fresh tab (rawHiddenOverride still undefined)
    dom.storage.set("bi_pref_hidden_themes", JSON.stringify(["emerald-growth"]));
    dom.dispatchStorage({
      key: "bi_pref_hidden_themes",
      newValue: JSON.stringify(["emerald-growth"]),
    });
    ctx = renderCtx();
    assert.deepEqual(ctx.hiddenThemeIds, ["emerald-growth"]);
    assert.deepEqual(
      ctx.visibleThemes.map((t) => t.id),
      ["hr-partner", "ocean-trust"],
    );
    dom.storage.delete("bi_pref_hidden_themes");
    dom.dispatchStorage({ key: "bi_pref_hidden_themes", newValue: null });
    ctx = renderCtx();
    assert.deepEqual(ctx.hiddenThemeIds, []);

    ctx.setTheme("ocean-trust");
    ctx.setLayoutPreference("sidebar");
    ctx.setColorModePreference("dark");
    ctx = renderCtx();

    // Cannot hide active theme
    ctx.toggleThemeVisibility("ocean-trust");
    ctx = renderCtx();
    assert.deepEqual(ctx.hiddenThemeIds, []);

    // Hide 2 non-active themes -> 1 visible remains
    ctx.toggleThemeVisibility("hr-partner");
    ctx = renderCtx();
    ctx.toggleThemeVisibility("emerald-growth");
    ctx = renderCtx();
    assert.deepEqual([...ctx.hiddenThemeIds].sort(), ["emerald-growth", "hr-partner"]);
    assert.deepEqual(
      ctx.visibleThemes.map((t) => t.id),
      ["ocean-trust"],
    );

    // Still cannot hide the last remaining visible theme
    ctx.toggleThemeVisibility("ocean-trust");
    ctx = renderCtx();
    assert.equal(ctx.visibleThemes.length, 1);

    // Reset clears cookies, localStorage, hidden themes, layout, color mode, and theme
    ctx.resetPersonalPreferences();
    ctx = renderCtx();
    assert.equal(ctx.themeId, "hr-partner");
    assert.equal(ctx.layoutPreference, "system");
    assert.equal(ctx.colorModePreference, "system");
    assert.deepEqual(ctx.hiddenThemeIds, []);
    assert.equal(ctx.visibleThemes.length, 3);
    assert.equal(dom.cookieStore.size, 0);
    assert.equal(dom.storage.size, 0);

    // Verify ThemeSelector renders Color Mode + locked layout badge even when admin locks theme & layout
    const selReact = createStatefulReact();
    const lockedCtx = {
      ...ctx,
      layoutPreference: "sidebar",
      canUserSelectTheme: false,
      canUserSelectLayout: false,
      allowUserLayoutOverride: false,
      isBiInternal: true,
    };
    const { ThemeSelector } = loadCjsTsModule(
      path.join(repoRoot, "src/components/dashboard/theme-selector.tsx"),
      {
        react: selReact.fakeReact,
        "react-dom": { createPortal: (node) => node },
        "@/lib/theme/theme-provider": { useTheme: () => lockedCtx },
        "@/components/app-shell/chrome-placement-context": {
          useAppShellChromePlacement: () => "header",
        },
      },
    );
    selReact.beginRender();
    let tree = ThemeSelector({});
    assert.ok(tree, "ThemeSelector must still render when theme & layout are locked so color mode stays accessible");
    const triggerBtn = collectNodes(tree, (n) => n.type === "button" && n.props["aria-label"] === "Chọn màu giao diện")[0];
    assert.ok(triggerBtn);
    triggerBtn.props.onClick();
    selReact.beginRender();
    tree = ThemeSelector({});
    const lockedText = collectText(tree);
    assert.match(lockedText, /Bố cục menu/);
    assert.match(lockedText, /Quản trị khóa/);
    assert.match(lockedText, /Chế độ hiển thị/);
    assert.doesNotMatch(lockedText, /Bảng màu cá nhân/);
    assert.match(lockedText, /Khôi phục mặc định/);
    // Locked layout radio must highlight "system" instead of stale personal "sidebar" preference
    const layoutRadios = collectNodes(tree, (n) => n.type === "input" && n.props.type === "radio" && ["system", "topnav", "sidebar"].includes(n.props.value));
    const sidebarRadio = layoutRadios.find((r) => r.props.value === "sidebar");
    const systemLayoutRadio = layoutRadios.find((r) => r.props.value === "system");
    assert.equal(sidebarRadio.props.checked, false);
    assert.equal(systemLayoutRadio.props.checked, true);

    // Verify customize list disables active theme checkbox
    const unlockedReact = createStatefulReact();
    const unlockedCtx = {
      ...ctx,
      themeId: "ocean-trust",
      enabledThemes: ctx.enabledThemes,
      visibleThemes: ctx.enabledThemes.filter((t) => t.id !== "hr-partner"),
      hiddenThemeIds: ["hr-partner"],
      canUserSelectTheme: true,
      canUserSelectLayout: true,
      isBiInternal: true,
    };
    const { ThemeSelector: UnlockedSelector } = loadCjsTsModule(
      path.join(repoRoot, "src/components/dashboard/theme-selector.tsx"),
      {
        react: unlockedReact.fakeReact,
        "react-dom": { createPortal: (node) => node },
        "@/lib/theme/theme-provider": { useTheme: () => unlockedCtx },
        "@/components/app-shell/chrome-placement-context": {
          useAppShellChromePlacement: () => "header",
        },
      },
    );
    unlockedReact.beginRender();
    let uTree = UnlockedSelector({});
    collectNodes(uTree, (n) => n.type === "button" && n.props["aria-label"] === "Chọn màu giao diện")[0].props.onClick();
    unlockedReact.beginRender();
    uTree = UnlockedSelector({});
    const customizeBtn = collectNodes(uTree, (n) => n.type === "button" && collectText(n) === "Tùy chỉnh danh sách")[0];
    assert.ok(customizeBtn);
    customizeBtn.props.onClick();
    unlockedReact.beginRender();
    uTree = UnlockedSelector({});
    const checkboxes = collectNodes(uTree, (n) => n.type === "input" && n.props.type === "checkbox");
    assert.equal(checkboxes.length, 3);
    const activeBox = checkboxes.find((c) => c.props["aria-label"].includes("Ocean Trust"));
    assert.equal(activeBox.props.disabled, true);
    assert.equal(activeBox.props.checked, true);
    const hiddenBox = checkboxes.find((c) => c.props["aria-label"].includes("HR Partner"));
    assert.equal(hiddenBox.props.checked, false);
    assert.equal(hiddenBox.props.disabled, false);
  });
});

const VIRTUAL_NEXT_LINK = pathToFileURL(path.join(repoRoot, "__virtual_tp_link__.mjs")).href;
const VIRTUAL_NEXT_IMAGE = pathToFileURL(path.join(repoRoot, "__virtual_tp_image__.mjs")).href;
const VIRTUAL_NEXT_NAV = pathToFileURL(path.join(repoRoot, "__virtual_tp_nav__.mjs")).href;
const VIRTUAL_NEXT_HEADERS = pathToFileURL(path.join(repoRoot, "__virtual_tp_headers__.mjs")).href;
const VIRTUAL_NEXT_SERVER = pathToFileURL(path.join(repoRoot, "__virtual_tp_server__.mjs")).href;
const VIRTUAL_SERVER_ONLY = pathToFileURL(path.join(repoRoot, "__virtual_tp_server_only__.mjs")).href;
const VIRTUAL_SERVER_APPEARANCE = pathToFileURL(path.join(repoRoot, "__virtual_tp_srv_app__.mjs")).href;
const VIRTUAL_SERVER_USER_PREFS = pathToFileURL(path.join(repoRoot, "__virtual_tp_srv_user_prefs__.mjs")).href;
const VIRTUAL_THEME_SELECTOR = pathToFileURL(path.join(repoRoot, "__virtual_tp_selector__.mjs")).href;
const VIRTUAL_SESSION_CTRL = pathToFileURL(path.join(repoRoot, "__virtual_tp_session__.mjs")).href;
const VIRTUAL_NOTIF_CTRL = pathToFileURL(path.join(repoRoot, "__virtual_tp_notif__.mjs")).href;

globalThis.__TP_MOCK_ENV__ = mockEnv;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/link") return { url: VIRTUAL_NEXT_LINK, shortCircuit: true };
    if (specifier === "next/image") return { url: VIRTUAL_NEXT_IMAGE, shortCircuit: true };
    if (specifier === "next/navigation") return { url: VIRTUAL_NEXT_NAV, shortCircuit: true };
    if (specifier === "next/headers") return { url: VIRTUAL_NEXT_HEADERS, shortCircuit: true };
    if (specifier === "next/server") return { url: VIRTUAL_NEXT_SERVER, shortCircuit: true };
    if (specifier === "server-only") return { url: VIRTUAL_SERVER_ONLY, shortCircuit: true };
    if (specifier === "@/lib/appearance/server-appearance") {
      return { url: VIRTUAL_SERVER_APPEARANCE, shortCircuit: true };
    }
    if (specifier === "@/lib/appearance/server-user-preferences") {
      return { url: VIRTUAL_SERVER_USER_PREFS, shortCircuit: true };
    }
    if (specifier === "@/components/dashboard/theme-selector") {
      return { url: VIRTUAL_THEME_SELECTOR, shortCircuit: true };
    }
    if (specifier === "./user-session-control") {
      return { url: VIRTUAL_SESSION_CTRL, shortCircuit: true };
    }
    if (specifier === "./transfer-notifications-control") {
      return { url: VIRTUAL_NOTIF_CTRL, shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const target = resolveCandidate(path.join(repoRoot, "src", specifier.slice(2)));
      if (target) return { url: pathToFileURL(target).href, shortCircuit: true };
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:") &&
      !context.parentURL.includes("/node_modules/") &&
      !context.parentURL.includes("\\node_modules\\")
    ) {
      const target = resolveCandidate(path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier));
      if (target) return { url: pathToFileURL(target).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === VIRTUAL_NEXT_LINK) {
      return {
        format: "module",
        source: `import { createElement } from "react"; export default function Link({ href, children, ...p }) { return createElement("a", { href: String(href), ...p }, children); }`,
        shortCircuit: true,
      };
    }
    if (url === VIRTUAL_NEXT_IMAGE) {
      return {
        format: "module",
        source: `import { createElement } from "react"; export default function Image({ src, alt, unoptimized: _u, ...p }) { return createElement("img", { src: String(src), alt: alt ?? "", ...p }); }`,
        shortCircuit: true,
      };
    }
    if (url === VIRTUAL_NEXT_NAV) {
      return {
        format: "module",
        source: `export const usePathname = () => globalThis.__TP_MOCK_ENV__.pathname; export const useSearchParams = () => new URLSearchParams(); export const useRouter = () => ({ push(){}, replace(){}, refresh(){}, back(){}, forward(){}, prefetch(){} });`,
        shortCircuit: true,
      };
    }
    if (url === VIRTUAL_NEXT_HEADERS) {
      return {
        format: "module",
        source: `export async function cookies() { return { get: (k) => globalThis.__TP_MOCK_ENV__.cookies.has(k) ? { value: globalThis.__TP_MOCK_ENV__.cookies.get(k) } : undefined }; } export async function headers() { return new Headers(); }`,
        shortCircuit: true,
      };
    }
    if (url === VIRTUAL_NEXT_SERVER) {
      return { format: "module", source: `export async function connection() {}`, shortCircuit: true };
    }
    if (url === VIRTUAL_SERVER_ONLY) {
      return { format: "module", source: `export {};`, shortCircuit: true };
    }
    if (url === VIRTUAL_SERVER_APPEARANCE) {
      return {
        format: "module",
        source: `export async function getPublicOrgAppearance() { return globalThis.__TP_MOCK_ENV__.appearance; }`,
        shortCircuit: true,
      };
    }
    if (url === VIRTUAL_SERVER_USER_PREFS) {
      return {
        format: "module",
        source: `export async function resolveServerUserAppearancePreferences() { return globalThis.__TP_MOCK_ENV__.userPreferences; }`,
        shortCircuit: true,
      };
    }
    if (url === VIRTUAL_THEME_SELECTOR) {
      return { format: "module", source: `export function ThemeSelector() { return null; }`, shortCircuit: true };
    }
    if (url === VIRTUAL_SESSION_CTRL) {
      return { format: "module", source: `export function UserSessionControl() { return null; }`, shortCircuit: true };
    }
    if (url === VIRTUAL_NOTIF_CTRL) {
      return { format: "module", source: `export function TransferNotificationsControl() { return null; }`, shortCircuit: true };
    }
    if (url.endsWith(".css")) {
      return { format: "module", source: `export default {};`, shortCircuit: true };
    }
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      const { outputText } = ts.transpileModule(readFileSync(filePath, "utf8"), {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          jsx: ts.JsxEmit.ReactJSX,
          target: ts.ScriptTarget.ES2022,
        },
      });
      return { format: "module", source: outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { CURRENT_NAV_ENTRIES, projectNavMenuEntries } = await import("@/lib/navigation/registry");
const { AppShell } = await import("@/components/app-shell/app-shell");
const { ChristmasLoginShell } = await import("@/components/auth/christmas-login-shell");
const { OrgBrandingProvider } = await import("@/lib/appearance/branding-context");
const { PortalInfoFooter, PortalContactHotlines, PortalContactHotlineRow } = await import("@/components/portal/hrp-info-sections");
const { FloatingContactActions } = await import("@/components/portal/floating-contact-actions");
const { QuickApplySuccessPanel } = await import("@/components/portal/quick-apply-modal");

test("White-label dynamic branding: projectNavMenuEntries, AppShell, login shell, and portal components leak zero HRPartner/HRP", async () => {
  const acme = {
    brandName: "AcmeStaff",
    shortName: "ACME",
    companyLegalName: "Acme Staffing JSC",
    supportHotline: "1900 8888",
  };
  const relevantEntries = CURRENT_NAV_ENTRIES.filter(
    (e) => e.id === "attendance-report" || e.id === "bulletins" || e.id === "dashboard",
  );

  // 2-arg backward compatibility
  const defaultProjected = projectNavMenuEntries(relevantEntries, null);
  assert.equal(defaultProjected.find((e) => e.id === "attendance-report")?.label, "Báo cáo chấm công HRP");
  assert.equal(defaultProjected.find((e) => e.id === "bulletins")?.label, "Bản tin HRPartner");

  // 3-arg dynamic branding
  const acmeProjected = projectNavMenuEntries(relevantEntries, null, acme);
  assert.equal(acmeProjected.find((e) => e.id === "attendance-report")?.label, "Báo cáo chấm công ACME");
  assert.equal(acmeProjected.find((e) => e.id === "bulletins")?.label, "Bản tin AcmeStaff");
  for (const item of acmeProjected) {
    assert.doesNotMatch(item.label, /HRPartner|\bHRP\b/i);
  }

  // AppShell SSR: DB layout preference per authenticated account + zero leakage from stale cookies + dynamic brand
  const prevApi = process.env.DIRECT_ENTRY_API_ENABLED;
  process.env.DIRECT_ENTRY_API_ENABLED = "true";
  try {
    mockEnv.cookies = new Map([["bi_pref_layout", "sidebar"]]);
    mockEnv.userPreferences = {
      accountScopeKey: "acc1scope0123456",
      preferences: {
        layoutPreference: "sidebar",
        colorModePreference: "dark",
        themeId: "ocean-trust",
        hiddenThemeIds: [],
      },
    };
    mockEnv.appearance = {
      branding: {
        ...acme,
        appTitle: "AcmeStaff BI",
        logoUrl: "/api/branding/assets/11111111-1111-4111-8111-111111111111",
        faviconUrl: "/favicon.ico",
        logoAssetId: null,
        faviconAssetId: null,
        revisionNumber: 2,
        version: 2,
      },
      theme: {
        layoutId: "topnav",
        defaultThemeId: "royal-navy",
        enabledThemeIds: ["royal-navy", "ocean-trust"],
        allowUserThemeOverride: true,
        allowUserLayoutOverride: true,
        version: 1,
      },
      skins: [],
    };
    const actor = {
      capabilities: ["entry_admin", "recruiter_master_manage", "team_master_manage", "bulletins_read"],
      scopes: [{ kind: "all" }],
    };
    const shellEl = await AppShell({
      actor,
      children: createElement("div", null, "Body"),
    });
    assert.equal(shellEl.props.serverLayoutId, "sidebar");
    assert.equal(shellEl.props.navigation.brand.name, "AcmeStaff");
    assert.equal(shellEl.props.navigation.brand.logoAlt, "AcmeStaff");
    assert.equal(shellEl.props.bulletinsControl.props["aria-label"], "Bản tin AcmeStaff");
    assert.equal(shellEl.props.bulletinsControl.props.title, "Bản tin AcmeStaff");
    assert.equal(
      shellEl.props.navigation.desktopItems.find((i) => i.id === "bulletins")?.label,
      "Bản tin AcmeStaff",
    );
    assert.equal(
      shellEl.props.navigation.desktopItems.find((i) => i.id === "attendance-report")?.label,
      "Báo cáo chấm công ACME",
    );
    const shellHtml = renderToStaticMarkup(shellEl);
    assert.match(shellHtml, /data-bi-layout="sidebar"/);
    assert.match(shellHtml, /alt="AcmeStaff"/);
    assert.doesNotMatch(shellHtml, /HRPartner|\bHRP\b/i);

    // Locked layout override ignores bi_pref_layout cookie on SSR (renders topnav header with bulletins link)
    mockEnv.appearance.theme.allowUserLayoutOverride = false;
    const lockedShellEl = await AppShell({
      actor,
      children: createElement("div", null, "Body"),
    });
    assert.equal(lockedShellEl.props.serverLayoutId, "topnav");
    const topnavHtml = renderToStaticMarkup(lockedShellEl);
    assert.match(topnavHtml, /data-bi-layout="topnav"/);
    assert.match(topnavHtml, /Bản tin AcmeStaff/);
    assert.doesNotMatch(topnavHtml, /HRPartner|\bHRP\b/i);

    // Non-BI AppShell surfaces (partner_portal & worker_portal) inherit org brand name while keeping static logoSrc and topnav layout
    for (const surface of ["partner_portal", "worker_portal"]) {
      const portalShellEl = await AppShell({
        actor,
        surface,
        publicPortalHost: surface === "partner_portal",
        children: createElement("div", null, "Body"),
      });
      assert.equal(portalShellEl.props.navigation.brand.name, "AcmeStaff");
      assert.equal(portalShellEl.props.navigation.brand.logoAlt, "AcmeStaff");
      assert.equal(portalShellEl.props.navigation.brand.logoSrc, "/brand/hrpartner-logo.png");
      assert.equal(portalShellEl.props.navigation.brand.allowPreview, false);
      assert.equal(portalShellEl.props.navigation.layoutId, "topnav");
    }

    // Logged-out / non-internal user (accountScopeKey === null) strictly ignores stale bi_pref_layout cookie on SSR
    mockEnv.appearance.theme.allowUserLayoutOverride = true;
    mockEnv.cookies = new Map([
      ["bi_pref_layout", "sidebar"],
      ["bi_pref_scope", "acc1scope0123456"],
    ]);
    mockEnv.userPreferences = { accountScopeKey: null, preferences: null };
    const anonShellEl = await AppShell({
      actor: null,
      children: createElement("div", null, "Body"),
    });
    assert.equal(anonShellEl.props.serverLayoutId, "topnav");

    // Account 2 with default DB preferences strictly ignores Account 1's stale bi_pref_layout cookie on SSR
    mockEnv.userPreferences = {
      accountScopeKey: "acc2scope9999999",
      preferences: {
        layoutPreference: "system",
        colorModePreference: "system",
        themeId: null,
        hiddenThemeIds: [],
      },
    };
    const acc2ShellEl = await AppShell({
      actor,
      children: createElement("div", null, "Body"),
    });
    assert.equal(acc2ShellEl.props.serverLayoutId, "topnav");
  } finally {
    mockEnv.userPreferences = { accountScopeKey: null, preferences: null };
    if (prevApi === undefined) delete process.env.DIRECT_ENTRY_API_ENABLED;
    else process.env.DIRECT_ENTRY_API_ENABLED = prevApi;
  }

  // ChristmasLoginShell dynamic branding + copyright + hotline
  const loginHtml = renderToStaticMarkup(
    createElement(
      ChristmasLoginShell,
      {
        portalKind: "bi",
        subtitle: `Đăng nhập hệ thống ${acme.brandName}.`,
        brandName: acme.brandName,
        companyLegalName: acme.companyLegalName,
        supportHotline: acme.supportHotline,
        logoSrc: "/api/branding/assets/acme-logo",
      },
      createElement("div", null, "Form"),
    ),
  );
  const year = new Date().getFullYear();
  assert.match(loginHtml, /AcmeStaff/);
  assert.ok(loginHtml.includes(`© ${year} Acme Staffing JSC`));
  assert.match(loginHtml, /href="tel:19008888"/);
  assert.match(loginHtml, /1900 8888/);
  assert.doesNotMatch(loginHtml, /HRPartner|\bHRP\b/i);

  // Portal components under OrgBrandingProvider
  const portalHtml = renderToStaticMarkup(
    createElement(
      OrgBrandingProvider,
      { value: acme },
      createElement(PortalInfoFooter),
      createElement(FloatingContactActions, {
        brandName: acme.brandName,
        supportHotline: acme.supportHotline,
      }),
      createElement(QuickApplySuccessPanel, {
        jobSummaryLine: "KCN ABC",
        onClose: () => {},
        zaloOaId: "acme_oa",
      }),
    ),
  );
  assert.match(portalHtml, /AcmeStaff/);
  assert.match(portalHtml, /href="tel:19008888"/);
  assert.match(portalHtml, /Nhắn tin với AcmeStaff qua Zalo/);
  assert.match(portalHtml, /Nhận lịch phỏng vấn qua Zalo AcmeStaff/);
  assert.doesNotMatch(portalHtml, /HRPartner|\bHRP\b/i);

  // Cleared portal supportHotline ("") hides hotline row & floating phone CTA without leaking HRPartner numbers
  const hiddenHotlineHtml = renderToStaticMarkup(
    createElement(
      OrgBrandingProvider,
      { value: { ...acme, supportHotline: "" } },
      createElement(PortalContactHotlineRow, { extraTel: "0988111222" }),
      createElement(PortalContactHotlines, { extraTel: "0988111222" }),
      createElement(FloatingContactActions, { brandName: acme.brandName, supportHotline: "" }),
      createElement(FloatingContactActions, { brandName: acme.brandName, supportHotline: "N/A" }),
    ),
  );
  assert.doesNotMatch(hiddenHotlineHtml, /portal-floating-contact-phone|portal-contact-row|Hotline|0366|0211|0988111222|href="tel:/);

  // Hotline-only edit on default portal brand renders custom hotline without leaking defaults
  const hotlineOnlyHtml = renderToStaticMarkup(
    createElement(
      OrgBrandingProvider,
      { value: { brandName: "Việc làm HRPartner", shortName: "HRP", companyLegalName: "HRPartner", supportHotline: "1900 7777" } },
      createElement(PortalContactHotlineRow, { extraTel: "0988111222" }),
      createElement(FloatingContactActions, { supportHotline: "1900 7777" }),
    ),
  );
  assert.match(hotlineOnlyHtml, /href="tel:19007777"/);
  assert.doesNotMatch(hotlineOnlyHtml, /0366|0211|0988111222/);

  // Public portal layout does not gate customSupportHotline behind !portalBranding.isDefault
  const portalLayoutSrc = readRel("src/app/portal/layout.tsx");
  assert.doesNotMatch(portalLayoutSrc, /!portalBranding\.isDefault\s*&&\s*[\s\S]{0,60}supportHotline/);

  // Public portal login forwards supportHotline after logoSrc
  const loginPageSrc = readRel("src/app/login/page.tsx");
  assert.match(
    loginPageSrc,
    /<PublicWorkerLogin[\s\S]*?brandName=\{portalBranding\.brandName\}[\s\S]*?logoSrc=\{portalBranding\.logoUrl\}[\s\S]*?supportHotline=\{portalBranding\.supportHotline\}/,
  );
  const publicWorkerLoginSrc = readRel("src/components/worker-portal/public-worker-login.tsx");
  assert.match(publicWorkerLoginSrc, /supportHotline\?:\s*string/);
  assert.match(publicWorkerLoginSrc, /supportHotline=\{supportHotline\}/);
  assert.match(
    readRel("src/app/layout.tsx"),
    /<OrgBrandingProvider[^>]*>\s*<BiBrandingPreviewBoundary>/,
  );
});

test("BiBrandingPreviewBoundary overlays preview shortName, companyLegalName, and cleared supportHotline", () => {
  const r = createStatefulReact();
  const base = {
    brandName: "HRPartner",
    shortName: "HRP",
    companyLegalName: "HRPartner",
    supportHotline: "0366 060 116",
  };
  let stored = null;
  const dom = createFakeDom();
  dom.windowObj.sessionStorage = {
    getItem: () => stored,
    setItem: (_k, v) => { stored = v; },
    removeItem: () => { stored = null; },
  };
  withDom(dom, () => {
    const cache = new Map();
    const { OrgBrandingProvider: P, useOrgBranding: useB } = loadCjsTsModule(
      path.join(repoRoot, "src/lib/appearance/branding-context.tsx"),
      { react: r.fakeReact },
      cache,
    );
    const { BiAppearancePreviewProvider, useOptionalBiAppearancePreview } = loadCjsTsModule(
      path.join(repoRoot, "src/components/appearance/bi-appearance-preview.tsx"),
      {
        react: r.fakeReact,
        "next/navigation": { usePathname: () => "/dashboard" },
      },
      cache,
    );
    const { BiBrandingPreviewBoundary } = loadCjsTsModule(
      path.join(repoRoot, "src/components/appearance/bi-branding-preview-boundary.tsx"),
      {
        react: r.fakeReact,
        "./bi-appearance-preview": { useOptionalBiAppearancePreview },
        "@/lib/appearance/branding-context": {
          OrgBrandingProvider: P,
          useOptionalOrgBranding: useB,
        },
      },
      cache,
    );
    let boundaryEl = null;
    function evalTree(node) {
      if (!node || typeof node !== "object") return node;
      if (Array.isArray(node)) return node.map(evalTree);
      if (typeof node.type === "function") {
        const rendered = node.type(node.props);
        if (node.type === BiBrandingPreviewBoundary) boundaryEl = rendered;
        return evalTree(rendered);
      }
      if (node.props?.children !== undefined) evalTree(node.props.children);
      return node;
    }
    let observed = null;
    function Reader() {
      observed = useB();
      return null;
    }
    const render = () => {
      boundaryEl = null;
      r.beginRender();
      evalTree(
        r.fakeReact.createElement(
          BiAppearancePreviewProvider,
          null,
          r.fakeReact.createElement(
            P,
            { value: base },
            r.fakeReact.createElement(
              BiBrandingPreviewBoundary,
              null,
              r.fakeReact.createElement(Reader),
            ),
          ),
        ),
      );
      return boundaryEl;
    };

    const initialBoundary = render();
    assert.equal(initialBoundary.type, P);
    assert.equal(initialBoundary.props.value, base);
    assert.deepEqual(observed, base);

    stored = JSON.stringify({
      brandName: "AcmeStaff",
      shortName: "ACME",
      companyLegalName: "Acme Staffing JSC",
      supportHotline: "",
    });
    const activeBoundary = render();
    assert.equal(activeBoundary.type, P);
    assert.deepEqual(observed, {
      brandName: "AcmeStaff",
      shortName: "ACME",
      companyLegalName: "Acme Staffing JSC",
      supportHotline: "",
    });

    stored = null;
    const clearedBoundary = render();
    assert.equal(clearedBoundary.type, P);
    assert.equal(clearedBoundary.props.value, base);
    assert.deepEqual(observed, base);
  });
});

test("Account-scoped sync & isolation: ThemeProvider PUTs to /api/appearance/preferences and isolates Account 1 -> Logout -> Account 2 on same browser", async () => {
  const vm = await import("node:vm");
  const dom = createFakeDom({ prefersDark: false });
  const putRequests = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const entry = {
      url: String(url),
      method: init.method ?? "GET",
      credentials: init.credentials,
      body: init.body ? JSON.parse(String(init.body)) : null,
      signal: init.signal ?? null,
      aborted: Boolean(init.signal?.aborted),
    };
    init.signal?.addEventListener?.("abort", () => {
      entry.aborted = true;
    });
    putRequests.push(entry);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  try {
    withDom(dom, () => {
      const { fakeReact, beginRender, flushEffects } = createStatefulReact();
      const cache = new Map();
      const {
        BI_COLOR_MODE_COOKIE,
        BI_HIDDEN_THEMES_STORAGE_KEY,
        BI_LAYOUT_PREF_COOKIE,
        BI_PREF_SCOPE_COOKIE,
        BI_PREF_SCOPE_STORAGE_KEY,
        BI_THEME_PREF_COOKIE,
        THEME_STORAGE_KEY,
        buildThemeInitScript,
        clearPersonalAppearanceBrowserStorage,
      } = loadCjsTsModule(
        path.join(repoRoot, "src/lib/theme/theme-registry.ts"),
        {},
        cache,
      );
      const { ThemeProvider } = loadCjsTsModule(
        path.join(repoRoot, "src/lib/theme/theme-provider.tsx"),
        {
          react: fakeReact,
          "next/navigation": { usePathname: () => "/dashboard" },
          "@/components/appearance/bi-appearance-preview": {
            useOptionalBiAppearancePreview: () => null,
          },
          "./use-mounted": { useMounted: () => true },
        },
        cache,
      );

      const policy = {
        layoutId: "topnav",
        defaultThemeId: "hr-partner",
        enabledThemeIds: [
          "hr-partner",
          "royal-navy",
          "ocean-trust",
          "emerald-growth",
          "violet-future",
        ],
        allowUserThemeOverride: true,
        allowUserLayoutOverride: true,
      };

      const renderForAccount = (props) => {
        beginRender();
        const el = ThemeProvider({
          isBiHost: true,
          initialPolicy: policy,
          children: null,
          ...props,
        });
        flushEffects();
        return el.props.value;
      };

      // 1. Account 1 logs in with fresh default DB preferences
      let ctx = renderForAccount({
        accountScopeKey: "acc1_scope_key01",
        initialLayoutPreference: "system",
        initialColorModePreference: "system",
        initialThemeId: null,
        initialHiddenThemeIds: [],
      });
      assert.equal(ctx.themeId, "hr-partner");
      assert.equal(dom.cookieStore.get(BI_PREF_SCOPE_COOKIE), "acc1_scope_key01");
      assert.equal(dom.storage.get(BI_PREF_SCOPE_STORAGE_KEY), "acc1_scope_key01");

      // Account 1 changes layout, color mode, theme, and hides violet-future rapidly -> stale PUTs aborted, final PUT carries full 4-field state
      ctx.setLayoutPreference("sidebar");
      ctx.setColorModePreference("dark");
      ctx.setTheme("emerald-growth");
      ctx = renderForAccount({
        accountScopeKey: "acc1_scope_key01",
        initialLayoutPreference: "system",
        initialColorModePreference: "system",
        initialThemeId: null,
        initialHiddenThemeIds: [],
      });
      ctx.toggleThemeVisibility("violet-future");
      ctx = renderForAccount({
        accountScopeKey: "acc1_scope_key01",
        initialLayoutPreference: "system",
        initialColorModePreference: "system",
        initialThemeId: null,
        initialHiddenThemeIds: [],
      });

      assert.equal(putRequests.length, 4);
      assert.equal(putRequests[0].aborted, true);
      assert.equal(putRequests[1].aborted, true);
      assert.equal(putRequests[2].aborted, true);
      assert.equal(putRequests[3].aborted, false);
      assert.equal(putRequests[3].url, "/api/appearance/preferences");
      assert.equal(putRequests[3].method, "PUT");
      assert.equal(putRequests[3].credentials, "same-origin");
      assert.deepEqual(putRequests[3].body, {
        layout_preference: "sidebar",
        color_mode_preference: "dark",
        theme_id: "emerald-growth",
        hidden_theme_ids: ["violet-future"],
      });
      assert.equal(dom.cookieStore.get(BI_LAYOUT_PREF_COOKIE), "sidebar");
      assert.equal(dom.cookieStore.get(BI_COLOR_MODE_COOKIE), "dark");
      assert.equal(dom.cookieStore.get(BI_THEME_PREF_COOKIE), "emerald-growth");
      assert.equal(dom.storage.get(THEME_STORAGE_KEY), "emerald-growth");
      assert.equal(
        dom.storage.get(BI_HIDDEN_THEMES_STORAGE_KEY),
        JSON.stringify(["violet-future"]),
      );

      // 2. Account 1 clicks Logout -> clearPersonalAppearanceBrowserStorage wipes all cookies & localStorage
      clearPersonalAppearanceBrowserStorage();
      assert.equal(dom.cookieStore.size, 0);
      assert.equal(dom.storage.size, 0);

      // Soft navigation to /login (accountScopeKey = null) resets ThemeProvider overrides to org defaults
      ctx = renderForAccount({
        accountScopeKey: null,
        initialLayoutPreference: "system",
        initialColorModePreference: "system",
        initialThemeId: null,
        initialHiddenThemeIds: [],
      });
      assert.equal(ctx.themeId, "hr-partner");
      assert.equal(ctx.layoutPreference, "system");
      assert.equal(ctx.effectiveLayoutId, "topnav");
      assert.equal(ctx.colorModePreference, "system");
      assert.equal(ctx.mode, "light");
      assert.deepEqual(ctx.hiddenThemeIds, []);
      assert.equal(dom.attrs.get("data-theme"), "hr-partner");
      assert.equal(dom.attrs.get("data-color-mode"), "light");

      // 3. Even if stale cookies/localStorage from Account 1 somehow survived on the browser,
      //    when Account 2 logs in (both via <script id="theme-init"> AND ThemeProvider),
      //    Account 1's cache is purged and Account 2's DB config is rendered 100%!
      dom.cookieStore.set(BI_PREF_SCOPE_COOKIE, "acc1_scope_key01");
      dom.cookieStore.set(BI_LAYOUT_PREF_COOKIE, "sidebar");
      dom.cookieStore.set(BI_COLOR_MODE_COOKIE, "dark");
      dom.cookieStore.set(BI_THEME_PREF_COOKIE, "emerald-growth");
      dom.storage.set(BI_PREF_SCOPE_STORAGE_KEY, "acc1_scope_key01");
      dom.storage.set(THEME_STORAGE_KEY, "emerald-growth");
      dom.storage.set(BI_HIDDEN_THEMES_STORAGE_KEY, JSON.stringify(["violet-future"]));

      const acc2DbPrefs = {
        layoutPreference: "system",
        colorModePreference: "system",
        themeId: null,
        hiddenThemeIds: [],
      };
      const initScriptAcc2 = buildThemeInitScript({
        policy,
        isBiHost: true,
        activeLayoutId: "topnav",
        accountScopeKey: "acc2_scope_key02",
        serverPreferences: acc2DbPrefs,
      });
      vm.runInNewContext(initScriptAcc2, {
        window: dom.windowObj,
        localStorage: dom.windowObj.localStorage,
        document: dom.documentObj,
      });

      assert.equal(dom.attrs.get("data-theme"), "hr-partner");
      assert.equal(dom.attrs.get("data-color-mode"), "light");
      assert.equal(dom.cookieStore.get(BI_PREF_SCOPE_COOKIE), "acc2_scope_key02");
      assert.equal(dom.cookieStore.has(BI_THEME_PREF_COOKIE), false);
      assert.equal(dom.cookieStore.has(BI_LAYOUT_PREF_COOKIE), false);
      assert.equal(dom.cookieStore.has(BI_COLOR_MODE_COOKIE), false);
      assert.equal(dom.storage.has(THEME_STORAGE_KEY), false);
      assert.equal(dom.storage.has(BI_HIDDEN_THEMES_STORAGE_KEY), false);

      ctx = renderForAccount({
        accountScopeKey: "acc2_scope_key02",
        initialLayoutPreference: "system",
        initialColorModePreference: "system",
        initialThemeId: null,
        initialHiddenThemeIds: [],
      });
      assert.equal(ctx.themeId, "hr-partner");
      assert.equal(ctx.layoutPreference, "system");
      assert.equal(ctx.effectiveLayoutId, "topnav");
      assert.equal(ctx.colorModePreference, "system");
      assert.deepEqual(ctx.hiddenThemeIds, []);
      assert.equal(putRequests.length, 4, "hydrating Account 2 must not fire an unsolicited PUT");
    });
  } finally {
    if (prevFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = prevFetch;
  }
});

test("Soft-navigation across session boundaries (/login <-> /dashboard), BiShellSwitcher sync, scope-first storage wipe & DB-fallback hidden themes", async () => {
  const dom = createFakeDom({ prefersDark: false });
  const putRequests = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    putRequests.push({
      url: String(url),
      method: init.method ?? "GET",
      body: init.body ? JSON.parse(String(init.body)) : null,
    });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  try {
    withDom(dom, () => {
      let currentPathname = "/login";
      const { fakeReact, beginRender, flushEffects, contextValues } =
        createStatefulReact();
      const cache = new Map();
      const {
        BI_COLOR_MODE_COOKIE,
        BI_HIDDEN_THEMES_STORAGE_KEY,
        BI_LAYOUT_PREF_COOKIE,
        BI_PREF_SCOPE_COOKIE,
        BI_PREF_SCOPE_STORAGE_KEY,
        BI_THEME_PREF_COOKIE,
        THEME_STORAGE_KEY,
        clearPersonalAppearanceBrowserStorage,
      } = loadCjsTsModule(
        path.join(repoRoot, "src/lib/theme/theme-registry.ts"),
        {},
        cache,
      );
      const themeProviderMod = loadCjsTsModule(
        path.join(repoRoot, "src/lib/theme/theme-provider.tsx"),
        {
          react: fakeReact,
          "next/navigation": { usePathname: () => currentPathname },
          "@/components/appearance/bi-appearance-preview": {
            useOptionalBiAppearancePreview: () => null,
          },
          "./use-mounted": { useMounted: () => true },
        },
        cache,
      );
      const { ThemeProvider } = themeProviderMod;
      const { BiShellSwitcher } = loadCjsTsModule(
        path.join(repoRoot, "src/components/app-shell/bi-shell-switcher.tsx"),
        {
          react: fakeReact,
          "@/components/appearance/bi-appearance-preview": {
            useOptionalBiAppearancePreview: () => null,
          },
          "@/lib/theme/theme-provider": themeProviderMod,
          "./active-page-label": { ActivePageLabel: () => null },
          "./sidebar-shell": {
            SidebarAside: () => null,
            SidebarUtilityBar: () => null,
          },
          "./top-nav-shell": { TopNavHeaderBar: () => null },
        },
        cache,
      );

      const policy = {
        layoutId: "topnav",
        defaultThemeId: "hr-partner",
        enabledThemeIds: [
          "hr-partner",
          "royal-navy",
          "ocean-trust",
          "emerald-growth",
          "violet-future",
        ],
        allowUserThemeOverride: true,
        allowUserLayoutOverride: true,
      };

      const baseNavigation = {
        surface: "bi_internal",
        layoutId: "sidebar",
        brand: {
          href: "/dashboard",
          logoSrc: "/brand/hrpartner-logo.png",
          fallbackLogoSrc: "/brand/hrpartner-logo.png",
          logoAlt: "HRPartner",
          logoWidth: 100,
          logoHeight: 40,
          unoptimized: false,
          name: "HRPartner",
          allowPreview: true,
        },
        desktopItems: [],
        mobileItems: [],
        activeLabelItems: [],
      };

      const renderRootAndShell = (rootProps, shellProps = null) => {
        beginRender();
        const providerEl = ThemeProvider({
          isBiHost: true,
          initialPolicy: policy,
          children: null,
          ...rootProps,
        });
        // Wire ThemeContext.Provider value into fakeReact context map
        contextValues.set(providerEl.type._context ?? null, providerEl.props.value);
        providerEl.type({ value: providerEl.props.value, children: null });
        const shellEl = shellProps
          ? BiShellSwitcher({
              navigation: {
                ...baseNavigation,
                layoutId: shellProps.serverLayoutId,
              },
              children: null,
              ...shellProps,
            })
          : null;
        return { ctx: providerEl.props.value, shellEl };
      };

      // 1. Scope-first deletion order in clearPersonalAppearanceBrowserStorage()
      dom.cookieStore.set(BI_PREF_SCOPE_COOKIE, "acc1_scope");
      dom.cookieStore.set(BI_LAYOUT_PREF_COOKIE, "sidebar");
      dom.cookieStore.set(BI_COLOR_MODE_COOKIE, "dark");
      dom.cookieStore.set(BI_THEME_PREF_COOKIE, "emerald-growth");
      dom.storage.set(BI_PREF_SCOPE_STORAGE_KEY, "acc1_scope");
      dom.storage.set(THEME_STORAGE_KEY, "emerald-growth");
      dom.storage.set(BI_COLOR_MODE_COOKIE, "dark");
      dom.storage.set(BI_HIDDEN_THEMES_STORAGE_KEY, JSON.stringify(["violet-future"]));
      dom.cookieWrites.length = 0;

      const removedStorageKeys = [];
      const origRemoveItem = dom.windowObj.localStorage.removeItem;
      dom.windowObj.localStorage.removeItem = (k) => {
        removedStorageKeys.push(k);
        origRemoveItem(k);
      };
      clearPersonalAppearanceBrowserStorage();
      dom.windowObj.localStorage.removeItem = origRemoveItem;

      assert.ok(
        dom.cookieWrites[0]?.startsWith(`${BI_PREF_SCOPE_COOKIE}=;`),
        "bi_pref_scope cookie must be expired FIRST",
      );
      assert.equal(
        removedStorageKeys[0],
        BI_PREF_SCOPE_STORAGE_KEY,
        "bi_pref_scope localStorage key must be removed FIRST to block cross-tab write-back",
      );

      // 2. Cold open on /login (RootLayout accountScopeKey = null) -> soft login to /dashboard
      //    BEFORE RootLayout refreshes (RootLayout props stay accountScopeKey = null!)
      currentPathname = "/login";
      let pass = renderRootAndShell({
        accountScopeKey: null,
        initialLayoutPreference: "system",
        initialColorModePreference: "system",
        initialThemeId: null,
      });
      flushEffects();
      assert.equal(pass.ctx.accountScopeKey, null);
      assert.equal(pass.ctx.themeId, "hr-partner");

      // Soft-navigate to /dashboard where AppShell passes acc1's DB preferences to BiShellSwitcher
      currentPathname = "/dashboard";
      const acc1ServerPrefs = {
        layoutPreference: "sidebar",
        colorModePreference: "dark",
        themeId: "emerald-growth",
        hiddenThemeIds: ["violet-future"],
      };
      pass = renderRootAndShell(
        {
          accountScopeKey: null,
          initialLayoutPreference: "system",
          initialColorModePreference: "system",
          initialThemeId: null,
        },
        {
          serverLayoutId: "sidebar",
          serverAccountScopeKey: "acc1_scope_key01",
          serverUserPreferences: acc1ServerPrefs,
        },
      );
      // Frame 1 (even BEFORE layout effect flushes): BiShellSwitcher MUST render serverLayoutId ("sidebar"), zero flash!
      assert.equal(
        pass.shellEl.props["data-bi-layout"],
        "sidebar",
        "First render frame after soft login must use serverLayoutId without flashing topnav",
      );

      // Flush layout effect -> BiShellSwitcher syncs acc1 preferences into ThemeProvider
      flushEffects();
      pass = renderRootAndShell(
        {
          accountScopeKey: null,
          initialLayoutPreference: "system",
          initialColorModePreference: "system",
          initialThemeId: null,
        },
        {
          serverLayoutId: "sidebar",
          serverAccountScopeKey: "acc1_scope_key01",
          serverUserPreferences: acc1ServerPrefs,
        },
      );
      flushEffects();

      assert.equal(pass.ctx.accountScopeKey, "acc1_scope_key01");
      assert.equal(pass.ctx.themeId, "emerald-growth");
      assert.equal(pass.ctx.colorModePreference, "dark");
      assert.equal(pass.ctx.mode, "dark");
      assert.equal(pass.ctx.layoutPreference, "sidebar");
      assert.equal(pass.ctx.effectiveLayoutId, "sidebar");
      assert.deepEqual(pass.ctx.hiddenThemeIds, ["violet-future"]);
      assert.equal(dom.attrs.get("data-theme"), "emerald-growth");
      assert.equal(dom.attrs.get("data-color-mode"), "dark");
      assert.equal(dom.cookieStore.get(BI_PREF_SCOPE_COOKIE), "acc1_scope_key01");
      assert.equal(
        putRequests.length,
        0,
        "syncServerAccountPreferences must NEVER fire an unsolicited PUT request",
      );

      // 3. Session expires on Account 1 -> soft redirect to /login WITHOUT clicking Logout
      //    and WITHOUT RootLayout re-running (RootLayout props still carry acc1_scope_key01!)
      currentPathname = "/login";
      pass = renderRootAndShell({
        accountScopeKey: "acc1_scope_key01",
        initialLayoutPreference: "sidebar",
        initialColorModePreference: "dark",
        initialThemeId: "emerald-growth",
        initialHiddenThemeIds: ["violet-future"],
      });
      flushEffects();
      // Re-render once to settle latched reset state
      pass = renderRootAndShell({
        accountScopeKey: "acc1_scope_key01",
        initialLayoutPreference: "sidebar",
        initialColorModePreference: "dark",
        initialThemeId: "emerald-growth",
        initialHiddenThemeIds: ["violet-future"],
      });
      flushEffects();

      assert.equal(pass.ctx.accountScopeKey, null);
      assert.equal(pass.ctx.themeId, "hr-partner");
      assert.equal(pass.ctx.mode, "light");
      assert.equal(pass.ctx.effectiveLayoutId, "topnav");
      assert.deepEqual(pass.ctx.hiddenThemeIds, []);
      assert.equal(dom.attrs.get("data-theme"), "hr-partner");
      assert.equal(dom.attrs.get("data-color-mode"), "light");
      assert.equal(dom.cookieStore.size, 0, "/login must wipe residual bi_pref_* cookies");
      assert.equal(dom.storage.size, 0, "/login must wipe residual bi_pref_* localStorage");

      // 4. Account 2 logs in softly from /login -> /dashboard (RootLayout STILL hasn't refreshed!)
      currentPathname = "/dashboard";
      const acc2ServerPrefs = {
        layoutPreference: "topnav",
        colorModePreference: "light",
        themeId: "ocean-trust",
        hiddenThemeIds: ["royal-navy"],
      };
      pass = renderRootAndShell(
        {
          accountScopeKey: "acc1_scope_key01",
          initialLayoutPreference: "sidebar",
          initialColorModePreference: "dark",
          initialThemeId: "emerald-growth",
          initialHiddenThemeIds: ["violet-future"],
        },
        {
          serverLayoutId: "topnav",
          serverAccountScopeKey: "acc2_scope_key02",
          serverUserPreferences: acc2ServerPrefs,
        },
      );
      assert.equal(pass.shellEl.props["data-bi-layout"], "topnav");
      flushEffects();
      pass = renderRootAndShell(
        {
          accountScopeKey: "acc1_scope_key01",
          initialLayoutPreference: "sidebar",
          initialColorModePreference: "dark",
          initialThemeId: "emerald-growth",
          initialHiddenThemeIds: ["violet-future"],
        },
        {
          serverLayoutId: "topnav",
          serverAccountScopeKey: "acc2_scope_key02",
          serverUserPreferences: acc2ServerPrefs,
        },
      );
      flushEffects();

      assert.equal(pass.ctx.accountScopeKey, "acc2_scope_key02");
      assert.equal(pass.ctx.themeId, "ocean-trust");
      assert.equal(pass.ctx.mode, "light");
      assert.equal(pass.ctx.effectiveLayoutId, "topnav");
      assert.deepEqual(pass.ctx.hiddenThemeIds, ["royal-navy"]);
      assert.equal(dom.cookieStore.get(BI_PREF_SCOPE_COOKIE), "acc2_scope_key02");
      assert.equal(putRequests.length, 0, "Account 2 soft login must fire 0 unsolicited PUTs");

      // 5. DB temporarily unreachable (initialHiddenThemeIds = undefined) with matching scope cookie preserves localStorage hidden themes
      dom.cookieStore.set(BI_PREF_SCOPE_COOKIE, "acc3_scope_key03");
      dom.storage.set(BI_PREF_SCOPE_STORAGE_KEY, "acc3_scope_key03");
      dom.storage.set(BI_HIDDEN_THEMES_STORAGE_KEY, JSON.stringify(["emerald-growth"]));
      pass = renderRootAndShell({
        accountScopeKey: "acc3_scope_key03",
        initialLayoutPreference: "system",
        initialColorModePreference: "system",
        initialThemeId: null,
        initialHiddenThemeIds: undefined,
      });
      flushEffects();
      assert.deepEqual(
        pass.ctx.hiddenThemeIds,
        ["emerald-growth"],
        "undefined initialHiddenThemeIds on transient DB outage must preserve scoped localStorage hidden themes",
      );
    });

    // Source check on RootLayout & LoginGate guards
    const rootLayoutSrc = readRel("src/app/layout.tsx");
    assert.match(
      rootLayoutSrc,
      /!isPortalRoute\s*\?\s*resolveServerUserAppearancePreferences\(\)/,
      "RootLayout must skip resolveServerUserAppearancePreferences on portal routes",
    );
    assert.match(
      rootLayoutSrc,
      /let initialHiddenThemeIds:\s*readonly string\[\]\s*\|\s*undefined\s*=\s*undefined;/,
    );
    const loginGateSrc = readRel("src/components/auth/login-gate.tsx");
    assert.match(loginGateSrc, /router\.replace\(destination\);\s*router\.refresh\?\.\(\);/);
  } finally {
    if (prevFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = prevFetch;
  }
});
