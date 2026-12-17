import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import ts from "typescript";

import { normalizeWorkerLoginCccd } from "../../lib/worker-portal/ui-helpers.ts";
import { resolvePublicPortalUrl } from "../../lib/portal/host.ts";
import {
  createAuthLoginResponse,
  createAuthSessionResponse,
} from "../../lib/auth/auth-session-core.ts";
import { DEFAULT_ORG_MAINTENANCE_STATE } from "../../lib/maintenance/contract.ts";

function source(relative) {
  return readFileSync(new URL(relative, import.meta.url), "utf8");
}

const form = source("./login-form.tsx");
const gate = source("./login-gate.tsx");
const shell = source("./christmas-login-shell.tsx");
const skinCss = source("./christmas-2006.css");
const globalsCss = source("../../app/globals.css");
const control = source("../app-shell/user-session-control.tsx");
const page = source("../../app/login/page.tsx");
const publicWorkerLogin = source("../worker-portal/public-worker-login.tsx");

test("login form: native form, allowedModes toggle (BI HRP-only, Public NLD+Partner), single POST", () => {
  assert.match(form, /<form\b[^>]*\bmethod="post"[^>]*\bonSubmit=\{submit\}/);
  assert.match(form, /\/api\/auth\/login/);
  assert.match(form, /method: "POST"/);
  assert.equal((form.match(/fetch\(/g) ?? []).length, 1);
  assert.match(form, /resolveInitialLoginMode\(effectiveModes,\s*rawNext\)/);
  assert.match(form, /\{effectiveModes\.length > 1 && \(/);
  assert.match(form, /effectiveModes\.length === 2 \? "grid-cols-2" : "grid-cols-3"/);

  assert.match(form, /hrp:\s*DEFAULT_BI_SHORT_NAME/);
  assert.match(form, /partner:\s*"Vendor\/CTV"/);
  assert.match(form, /worker:\s*"NLĐ"/);
  assert.match(form, /rawNext\.startsWith\("\/partner"\) && allowedModes\.includes\("partner"\)/);
  assert.match(form, /rawNext\.startsWith\("\/worker"\) && allowedModes\.includes\("worker"\)/);

  assert.match(form, /aria-pressed=\{loginMode === mode\}/);
  assert.match(form, /loginMode === "worker"\s*\?\s*"Tài khoản đăng nhập"/);
  assert.match(form, /loginMode === "partner"\s*\?\s*"Mã Vendor\/CTV"\s*:\s*"Mã đăng nhập hoặc Email"/);
  assert.match(form, /inputMode=\{loginMode === "worker" \? "numeric" : "text"\}/);
  assert.match(form, /placeholder=\{loginMode === "worker" \? "Nhập 12 số CCCD" : undefined\}/);
  assert.match(form, /login_mode: loginMode/);
  assert.match(form, /normalizeWorkerLoginCccd\(identifier\)/);
  assert.match(form, /identifier\.trim\(\)/);
  assert.match(form, /resolvePostLoginDestination/);
  assert.match(form, /type="text"/);
  assert.match(form, /type=\{showPassword \? "text" : "password"\}/);
  assert.match(form, /aria-pressed=\{showPassword\}/);
  assert.match(form, /aria-label=\{showPassword \? "Ẩn mật khẩu" : "Hiện mật khẩu"\}/);
  assert.match(form, /autoComplete="username"/);
  assert.match(form, /autoComplete="current-password"/);
  assert.match(form, /autoCorrect="off"/);
  assert.match(form, /spellCheck=\{false\}/);
  assert.doesNotMatch(form, /\/activate/);
});

test("login form NLĐ tab: leading 0 preserved, Đăng ký placeholder, disabled Quên mật khẩu placeholder", () => {
  assert.equal(normalizeWorkerLoginCccd("001204001234"), "001204001234");
  assert.equal(normalizeWorkerLoginCccd(" 0010 9500-0123 "), "001095000123");
  assert.match(form, /Quên mật khẩu\?/);
  assert.match(form, /<button[\s\S]*?disabled[\s\S]*?Quên mật khẩu\?/);
  assert.match(form, /loginMode === "worker"[\s\S]*?>\s*Đăng ký\s*<\/button>/);
});

test("login form: chan double submit, xoa password sau loi, khong luu tru/credential", () => {
  assert.match(form, /if \(busy\) return;/);
  assert.match(form, /disabled=\{busy\}/);
  assert.match(form, /aria-busy=\{busy\}/);
  assert.match(form, /setPassword\(""\)/);
  assert.doesNotMatch(form + gate + control + shell, /localStorage|sessionStorage/);
  assert.doesNotMatch(form + shell, /console\.(?:log|error|warn)\(/);
  assert.doesNotMatch(form + gate, /app_user_id|auth_subject|capabilit|scope_kind|self_recruiter/);
  assert.doesNotMatch(form + gate + shell + skinCss, /hrp12345/i);
});

test("login gate: session goi mot lan, safe redirect, khong auto-loop, khong link /activate", () => {
  assert.match(gate, /\/api\/auth\/session/);
  assert.equal((gate.match(/fetch\("\/api\/auth\/session"/g) ?? []).length, 1);
  assert.match(gate, /resolveSafeAuthDestination\(searchParams\.get\("next"\)\)/);
  assert.match(gate, /resolvePostLoginDestination/);
  assert.match(gate, /\/login\?next=\$\{encodeURIComponent\(safeAuthDestination\)\}/);
  assert.match(gate, /ACCOUNT_PENDING_ACTIVATION/);
  assert.doesNotMatch(gate, /href="\/activate"/);
  assert.match(gate, /router\.replace\(destination\)/);
  assert.match(gate, /res\.status === 401/);
  assert.match(gate, /res\.status === 403/);
  assert.match(gate, /setAttempt\(\(value\) => value \+ 1\)/);
  assert.doesNotMatch(gate, /setTimeout|setInterval/);
  assert.doesNotMatch(gate, /BI_MAINTENANCE_ADMIN_PATH|resolvedBiDestination|\/admin\/settings\/maintenance/);
  assert.match(gate, /const biMaintenanceRecovery = !publicPortalHost && biMaintenanceActive;/);
  assert.match(gate, /biMaintenanceActive:\s*biMaintenanceRecovery/);
  assert.match(gate, /biMaintenanceActive=\{biMaintenanceRecovery\}/);
  assert.match(gate, /destination=\{fallbackDestination\}/);
  assert.match(gate, /rawNext=\{rawNext\}/);
  assert.doesNotMatch(form, /\/admin\/settings\/maintenance/);
  assert.match(form, /rawNext !== undefined \? rawNext : destination/);
  assert.match(form, /\{\s*workerAttendanceEnabled,\s*biMaintenanceActive\s*\}/);
});

test("session control: logout 204 -> /login, khong gia vo thanh cong, 44px touch", () => {
  assert.match(control, /\/api\/auth\/logout/);
  assert.match(control, /res\.status === 204/);
  assert.match(control, /router\.replace\("\/login"\)/);
  assert.match(control, /Không thể đăng xuất lúc này/);
  assert.doesNotMatch(control, /app_user_id|capabilit|scope/);
  assert.match(control, /h-11/);
  assert.doesNotMatch(control, /localStorage|sessionStorage/);
});

test("login page la server page mong + Suspense + truyen allowedModes cho BI & Public host", () => {
  assert.match(page, /export async function generateMetadata/);
  assert.match(page, /buildPortalLoginTitle\(DEFAULT_BI_BRAND_NAME\)/);
  assert.match(page, /getPublicPortalBranding/);
  assert.match(page, /resolvePortalLoginDocumentTitle\(portalBranding\)/);
  assert.match(page, /<ChristmasLoginShell/);
  assert.match(page, /<Suspense/);
  assert.match(page, /<LoginGate/);
  assert.match(page, /isWorkerPortalEnabled\(process\.env\.WORKER_PORTAL_ENABLED\)/);
  assert.match(page, /process\.env\.DIRECT_ENTRY_API_ENABLED === "true"/);
  assert.match(page, /allowedModes=\{\["hrp"\]\}/);
  assert.doesNotMatch(page, /allowedModes=\{\["hrp",\s*"partner"\]\}/);
  assert.match(page, /workerPortalEnabled=\{workerPortalEnabled\}/);
  assert.match(gate, /workerPortalEnabled = false/);
  assert.match(gate, /workerPortalEnabled=\{workerPortalEnabled\}/);
  assert.match(gate, /publicPortalHost = false/);
  assert.match(gate, /allowedModes=\{allowedModes\}/);
});

test("public jobs host login uses LoginGate inside shared ChristmasLoginShell with dual NLD/Partner modes and notFound guard", () => {
  assert.match(page, /if \(isPublicJobHost\([\s\S]+?if \(!workerPortalEnabled && !partnerPortalEnabled\) \{\s*notFound\(\);\s*\}[\s\S]+?<div data-ui-surface="public_jobs"[^>]*>\s*<PublicWorkerLogin/);
  assert.match(page, /<div data-ui-surface="public_jobs"[^>]*>[\s\S]*?<PublicWorkerLogin/);
  assert.match(page, /<div data-ui-surface="bi_login"[^>]*>[\s\S]*?<ChristmasLoginShell/);
  assert.match(publicWorkerLogin, /<ChristmasLoginShell/);
  assert.match(publicWorkerLogin, /portalKind="jobs"/);
  assert.match(publicWorkerLogin, /if \(!resolvedWorkerEnabled && !resolvedPartnerEnabled\) notFound\(\);/);
  assert.match(publicWorkerLogin, /<Suspense[\s\S]*?<LoginGate[\s\S]*?publicPortalHost/);
  assert.match(publicWorkerLogin, /resolvePublicPortalUrl\("\/",\s*\{\s*publicPortalHost:\s*true\s*\}\)/);
  assert.match(publicWorkerLogin, /backLabel="Về trang chủ"/);
  assert.match(publicWorkerLogin, /brandName=\{brandName\}/);
  assert.match(publicWorkerLogin, /logoSrc=\{logoSrc\}/);
  assert.match(publicWorkerLogin, /fallbackLogoSrc=\{DEFAULT_PORTAL_LOGO_SRC\}/);
});

test("Về trang chủ link renders outside <form>, visible on desktop and mobile, resolving Jobs '/' and BI canonical origin", () => {
  assert.match(page, /resolvePublicPortalUrl\("\/",\s*\{\s*publicPortalHost:\s*false\s*\}\)/);
  assert.match(page, /backHref=\{homeHref\}/);
  assert.match(page, /backLabel="Về trang chủ"/);

  // ChristmasLoginShell places xmas-back-wrap outside LoginGate/LoginForm ({children})
  const childrenIdx = shell.indexOf("{children}");
  const backWrapIdx = shell.indexOf('className="xmas-back-wrap"');
  assert.ok(childrenIdx > 0 && backWrapIdx > childrenIdx, "Về trang chủ must render outside form children");
  assert.match(shell, /backLabel = "Về trang chủ"/);
  assert.match(shell, /<a href=\{backHref\} className="xmas-back-link">/);
  assert.match(shell, /<Link href=\{backHref\} className="xmas-back-link">/);
  assert.doesNotMatch(form, /Về trang chủ/);

  // Mobile CSS must never hide xmas-back-wrap or xmas-back-link
  assert.doesNotMatch(skinCss, /\.xmas-back-(?:wrap|link)[^}]*display:\s*none/);

  // Canonical origin resolution for Prod (hrpartner.vn) and Green (x-ai.click)
  const prevCanonical = process.env.PUBLIC_JOBS_CANONICAL_HOST;
  try {
    delete process.env.PUBLIC_JOBS_CANONICAL_HOST;
    assert.equal(resolvePublicPortalUrl("/", { publicPortalHost: true }), "/");
    assert.equal(resolvePublicPortalUrl("/", { publicPortalHost: false }), "https://hrpartner.vn/");

    process.env.PUBLIC_JOBS_CANONICAL_HOST = "x-ai.click";
    assert.equal(resolvePublicPortalUrl("/", { publicPortalHost: true }), "/");
    assert.equal(resolvePublicPortalUrl("/", { publicPortalHost: false }), "https://x-ai.click/");
  } finally {
    if (prevCanonical === undefined) delete process.env.PUBLIC_JOBS_CANONICAL_HOST;
    else process.env.PUBLIC_JOBS_CANONICAL_HOST = prevCanonical;
  }
});

test("shared Christmas 2006 skin uses strictly scoped CSS, HRPartner brand text, and clean visual assets", () => {
  assert.match(shell, /portalKind === "jobs"/);
  assert.match(shell, /DEFAULT_BI_BRAND_NAME/);
  assert.doesNotMatch(shell, /HR Partner/);
  assert.match(shell, /DEFAULT_PORTAL_BRAND_NAME/);
  assert.match(shell, /DEFAULT_PORTAL_LOGO_SRC/);
  assert.match(shell, /<PortalBrandLogo[\s\S]*?src=\{resolvedLogoSrc\}[\s\S]*?fallbackSrc=\{fallbackLogoSrc\}[\s\S]*?alt=\{resolvedBrandName\}/);
  assert.match(shell, /<BiBrandLogo/);
  assert.match(shell, /import "\.\/christmas-2006\.css"/);
  assert.doesNotMatch(globalsCss, /christmas-2006/);

  // Every rule outside @font-face / @keyframes / @media must stay scoped under .xmas-login-shell
  const strippedCss = skinCss
    .replace(/@font-face\s*\{[\s\S]*?\}/g, "")
    .replace(/@keyframes\s+[^{]+\{[\s\S]*?\}\s*\}/g, "");
  assert.doesNotMatch(strippedCss, /(^|\n)\s*(:root|html|body|\*|h1|button|input)\b/);
  assert.match(skinCss, /\.xmas-login-shell\b/);

  const assetDir = path.resolve(new URL("../../../public/skins/christmas-2006", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  for (const file of [
    "christmas-festive-garden-day-v1-2x.jpg",
    "christmas-red-snowflake-texture-v1.jpg",
    "window-frame-desktop.svg",
    "window-frame-mobile.svg",
    "input-postcard.svg",
    "input-sleigh-bell.svg",
    "cormorant-garamond-semibold.ttf",
    "cormorant-garamond-semibold-italic.ttf",
  ]) {
    const full = path.join(assetDir, file);
    assert.ok(existsSync(full), `Missing skin asset: ${file}`);
    if (file.endsWith(".svg")) {
      const svg = readFileSync(full, "utf8");
      assert.doesNotMatch(svg, /<script\b/i, `${file} must not contain inline script`);
    }
  }
});

const REPO_ROOT = process.cwd();
const hookState = {
  slots: [],
  cursor: 0,
  effects: [],
  nextParam: null,
  replaced: [],
  refreshed: 0,
};

function resetHookRuntime(nextParam = null) {
  hookState.slots = [];
  hookState.cursor = 0;
  hookState.effects = [];
  hookState.nextParam = nextParam;
  hookState.replaced = [];
  hookState.refreshed = 0;
}

function renderComponent(Component, props) {
  hookState.cursor = 0;
  hookState.effects = [];
  return Component(props);
}

function findElement(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findElement(item, predicate);
      if (found) return found;
    }
    return null;
  }
  if (predicate(node)) return node;
  if (node.props && "children" in node.props) {
    return findElement(node.props.children, predicate);
  }
  return null;
}

function collectText(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (typeof node === "object" && node.props && "children" in node.props) {
    return collectText(node.props.children);
  }
  return "";
}

globalThis.__loginTestRuntime = {
  useState(initial) {
    const idx = hookState.cursor++;
    if (!(idx in hookState.slots)) {
      hookState.slots[idx] = typeof initial === "function" ? initial() : initial;
    }
    const setState = (value) => {
      hookState.slots[idx] = typeof value === "function" ? value(hookState.slots[idx]) : value;
    };
    return [hookState.slots[idx], setState];
  },
  useCallback(fn) {
    return fn;
  },
  useEffect(effect) {
    hookState.effects.push(effect);
  },
  useRouter() {
    return {
      replace(url) {
        hookState.replaced.push(url);
      },
      refresh() {
        hookState.refreshed += 1;
      },
    };
  },
  useSearchParams() {
    return {
      get(key) {
        return key === "next" ? hookState.nextParam : null;
      },
    };
  },
  jsx(type, props) {
    return { type, props: props ?? {} };
  },
  Fragment: Symbol.for("login-test.fragment"),
  Image(props) {
    return { type: "img", props };
  },
  Icon() {
    return null;
  },
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === "react" ||
      specifier === "react/jsx-runtime" ||
      specifier === "next/navigation" ||
      specifier === "next/image" ||
      specifier === "lucide-react"
    ) {
      return { format: "module", shortCircuit: true, url: `mock://${specifier}` };
    }
    if (specifier.startsWith("@/")) {
      const target = path.join(REPO_ROOT, "src", specifier.slice(2));
      for (const ext of ["", ".ts", ".tsx", ".js"]) {
        const candidate = target + ext;
        if (existsSync(candidate)) {
          return nextResolve(pathToFileURL(candidate).href, context);
        }
      }
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      !path.extname(specifier) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentDir = path.dirname(new URL(context.parentURL).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
      const target = path.resolve(parentDir, specifier);
      for (const ext of [".ts", ".tsx", ".js"]) {
        const candidate = target + ext;
        if (existsSync(candidate)) {
          return nextResolve(pathToFileURL(candidate).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "mock://react") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          const rt = globalThis.__loginTestRuntime;
          export const useState = rt.useState;
          export const useCallback = rt.useCallback;
          export const useEffect = rt.useEffect;
          export const createContext = (v) => ({ _currentValue: v, Provider: ({ children }) => children });
          export const useContext = (ctx) => ctx._currentValue;
          export default { useState, useCallback, useEffect, createContext, useContext };
        `,
      };
    }
    if (url === "mock://react/jsx-runtime") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          const rt = globalThis.__loginTestRuntime;
          export const jsx = rt.jsx;
          export const jsxs = rt.jsx;
          export const Fragment = rt.Fragment;
        `,
      };
    }
    if (url === "mock://next/navigation") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          const rt = globalThis.__loginTestRuntime;
          export const useRouter = rt.useRouter;
          export const useSearchParams = rt.useSearchParams;
        `,
      };
    }
    if (url === "mock://next/image") {
      return {
        format: "module",
        shortCircuit: true,
        source: `export default globalThis.__loginTestRuntime.Image;`,
      };
    }
    if (url === "mock://lucide-react") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          export const Eye = globalThis.__loginTestRuntime.Icon;
          export const EyeOff = globalThis.__loginTestRuntime.Icon;
        `,
      };
    }
    if (url.endsWith(".tsx") || url.endsWith(".ts")) {
      const fileSource = readFileSync(new URL(url), "utf8");
      const { outputText } = ts.transpileModule(fileSource, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ESNext,
          jsx: ts.JsxEmit.ReactJSX,
        },
        fileName: url,
      });
      return { format: "module", shortCircuit: true, source: outputText };
    }
    return nextLoad(url, context);
  },
});

const { LoginGate } = await import("./login-gate.tsx");
const { LoginForm } = await import("./login-form.tsx");

function makeAuthActors() {
  const fullAdmin = {
    auth_subject: "11111111-1111-4111-8111-111111111111",
    app_user_id: "22222222-2222-4222-8222-222222222222",
    display_name: "System Owner",
    enabled: true,
    capabilities: ["entry_admin", "recruiter_master_manage", "team_master_manage"],
    scopes: [{ kind: "all", reference: "all", valid_from: "2026-01-01", valid_to: null }],
    effective_grants: [
      { capability: "entry_admin", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
      { capability: "recruiter_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
      { capability: "team_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
    ],
    self_recruiter_suggestion: null,
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };
  const staffNonAdmin = {
    auth_subject: "33333333-3333-4333-8333-333333333333",
    app_user_id: "44444444-4444-4444-8444-444444444444",
    display_name: "HR Staff",
    enabled: true,
    capabilities: ["entry_create", "recruiter_master_manage"],
    scopes: [{ kind: "all", reference: "all", valid_from: "2026-01-01", valid_to: null }],
    effective_grants: [
      { capability: "entry_create", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
    ],
    self_recruiter_suggestion: null,
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };
  const vendor = {
    auth_subject: "55555555-5555-4555-8555-555555555555",
    app_user_id: "66666666-6666-4666-8666-666666666666",
    display_name: "Vendor A",
    enabled: true,
    capabilities: [],
    scopes: [],
    self_recruiter_suggestion: null,
    partner_account: {
      partner_kind: "VENDOR",
      partner_id: "vendor_a",
      account_state: "ACTIVE",
      must_change_password: false,
    },
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };
  const ctv = {
    auth_subject: "77777777-7777-4777-8777-777777777777",
    app_user_id: "88888888-8888-4888-8888-888888888888",
    display_name: "CTV One",
    enabled: true,
    capabilities: [],
    scopes: [],
    self_recruiter_suggestion: null,
    partner_account: {
      partner_kind: "COLLABORATOR",
      partner_id: "ctv_one",
      account_state: "ACTIVE",
      must_change_password: false,
    },
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };
  return { fullAdmin, staffNonAdmin, vendor, ctv };
}

async function runGateSessionFlow({
  nextParam,
  biMaintenanceActive,
  sessionResponse,
  allowedModes = ["hrp"],
  publicPortalHost = false,
}) {
  resetHookRuntime(nextParam);
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(url, "/api/auth/session");
    return sessionResponse;
  };
  try {
    renderComponent(LoginGate, {
      allowedModes,
      publicPortalHost,
      biMaintenanceActive,
      biMaintenanceMessage: biMaintenanceActive ? "Bảo trì Web BI." : null,
    });
    for (const effect of hookState.effects) {
      effect();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    const tree = renderComponent(LoginGate, {
      allowedModes,
      publicPortalHost,
      biMaintenanceActive,
      biMaintenanceMessage: biMaintenanceActive ? "Bảo trì Web BI." : null,
    });
    return {
      replaced: [...hookState.replaced],
      loginFormEl: findElement(tree, (el) => el.type === LoginForm),
      alertText: collectText(tree),
    };
  } finally {
    globalThis.fetch = origFetch;
  }
}

async function runGatePlusFormSubmitFlow({
  nextParam,
  biMaintenanceActive,
  loginMode,
  identifier,
  password,
  loginResponse,
  allowedModes = ["hrp"],
  publicPortalHost = false,
}) {
  const gateRes = await runGateSessionFlow({
    nextParam,
    biMaintenanceActive,
    allowedModes,
    publicPortalHost,
    sessionResponse: new Response(JSON.stringify({ ok: false, code: "AUTH_UNAUTHENTICATED" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    }),
  });
  assert.ok(gateRes.loginFormEl, "401 session must render LoginForm");
  const formProps = gateRes.loginFormEl.props;
  assert.equal(formProps.rawNext, nextParam);
  assert.equal(formProps.biMaintenanceActive, !publicPortalHost && biMaintenanceActive);

  resetHookRuntime(nextParam);
  let tree = renderComponent(LoginForm, formProps);
  if (allowedModes.length > 1 && loginMode) {
    const modeLabel =
      loginMode === "partner" ? "Vendor/CTV" : loginMode === "worker" ? "NLĐ" : "HRP";
    const modeBtn = findElement(
      tree,
      (el) =>
        el.type === "button" &&
        typeof el.props?.onClick === "function" &&
        collectText(el) === modeLabel,
    );
    assert.ok(modeBtn, `mode button for ${loginMode} must exist`);
    modeBtn.props.onClick();
    tree = renderComponent(LoginForm, formProps);
  }
  const emailInput = findElement(tree, (el) => el.type === "input" && el.props?.name === "email");
  const passwordInput = findElement(tree, (el) => el.type === "input" && el.props?.name === "password");
  emailInput.props.onChange({ target: { value: identifier } });
  passwordInput.props.onChange({ target: { value: password } });
  tree = renderComponent(LoginForm, formProps);

  const formEl = findElement(tree, (el) => el.type === "form");
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(url, "/api/auth/login");
    return loginResponse;
  };
  try {
    await formEl.props.onSubmit({ preventDefault() {} });
  } finally {
    globalThis.fetch = origFetch;
  }
  const afterTree = renderComponent(LoginForm, formProps);
  return {
    replaced: [...hookState.replaced],
    errorText: collectText(findElement(afterTree, (el) => el.props?.id === "login-error")),
  };
}

function makeServerLoginResponse({ actor, email, loginMode, maintenance, hostScope = "bi" }) {
  const host = hostScope === "public-jobs" ? "hrpartner.vn" : "bi.hrpartner.vn";
  return createAuthLoginResponse(
    new Request(`https://${host}/api/auth/login`, {
      method: "POST",
      headers: {
        Origin: `https://${host}`,
        Host: host,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email, password: "secret", login_mode: loginMode }),
    }),
    {
      createClient: async () => ({
        auth: {
          signInWithPassword: async () => ({
            data: { user: { id: actor.auth_subject }, session: { access_token: "tok" } },
            error: null,
          }),
          getUser: async () => ({ data: { user: { id: actor.auth_subject } }, error: null }),
          signOut: async () => ({ error: null }),
        },
      }),
      repository: { loadByAuthSubject: async () => null },
      resolveActor: async () => ({ ok: true, actor }),
      now: () => "2026-12-08T00:00:00Z",
      hostScope,
      partnerPortalEnabled: true,
      getMaintenanceState: async () => maintenance,
    },
  );
}

test("BI LoginForm hides mode switcher completely (HRP-only), while Public LoginForm keeps NLD + Vendor/CTV toggle", () => {
  // BI host passes allowedModes=["hrp"] -> no role="group" mode switcher, even when ?next=/partner/finance
  resetHookRuntime("/partner/finance");
  const biTree = renderComponent(LoginForm, {
    destination: "/dashboard",
    rawNext: "/partner/finance",
    allowedModes: ["hrp"],
  });
  assert.equal(
    findElement(biTree, (el) => el.props?.role === "group"),
    null,
    "BI login form must not render HRP | Vendor/CTV mode switcher",
  );
  assert.equal(
    findElement(biTree, (el) => el.type === "button" && collectText(el) === "Vendor/CTV"),
    null,
    "BI login form must never render Vendor/CTV tab",
  );
  const biLabel = findElement(biTree, (el) => el.type === "label" && el.props?.htmlFor === "login-email");
  assert.equal(collectText(biLabel), "Mã đăng nhập hoặc Email");

  // Public Jobs host passes allowedModes=["worker", "partner"] -> both NLĐ & Vendor/CTV tabs render
  resetHookRuntime("/partner/finance");
  const pubTree = renderComponent(LoginForm, {
    destination: "/worker/profile",
    rawNext: "/partner/finance",
    allowedModes: ["worker", "partner"],
  });
  assert.ok(findElement(pubTree, (el) => el.props?.role === "group"));
  assert.ok(findElement(pubTree, (el) => el.type === "button" && collectText(el) === "NLĐ"));
  assert.ok(findElement(pubTree, (el) => el.type === "button" && collectText(el) === "Vendor/CTV"));
  const pubLabel = findElement(pubTree, (el) => el.type === "label" && el.props?.htmlFor === "login-email");
  assert.equal(collectText(pubLabel), "Mã Vendor/CTV");
});

test("LoginForm and LoginGate enforce BI HRP-only isolation and preserve public-jobs Vendor/CTV flows under BI and Portal maintenance", async () => {
  const { fullAdmin, staffNonAdmin, vendor, ctv } = makeAuthActors();
  const biOnly = { ...DEFAULT_ORG_MAINTENANCE_STATE, biEnabled: true, biMessage: "Bảo trì BI." };
  const portalOnly = { ...DEFAULT_ORG_MAINTENANCE_STATE, portalEnabled: true, portalMessage: "Bảo trì Portal." };
  const bothOn = {
    ...DEFAULT_ORG_MAINTENANCE_STATE,
    biEnabled: true,
    biMessage: "Bảo trì BI.",
    portalEnabled: true,
    portalMessage: "Bảo trì Portal.",
  };

  // 1. BI maintenance ON, Portal OFF:
  //    - Public Jobs host: Vendor & CTV succeed and redirect to partner destinations
  //    - BI host: Full Admin succeeds -> /admin/settings/maintenance; Vendor & CTV rejected 403 on BI host
  for (const [label, actor, loginMode, identifier, nextParam, expectedUrl, hostScope, allowedModes, publicPortalHost] of [
    ["Vendor public-jobs /login", vendor, "partner", "vendor_a", null, "/partner/recruitment", "public-jobs", ["worker", "partner"], true],
    ["Vendor public-jobs /login?next=/partner/finance", vendor, "partner", "vendor_a", "/partner/finance", "/partner/finance", "public-jobs", ["worker", "partner"], true],
    ["CTV public-jobs /login", ctv, "partner", "ctv_one", null, "/partner/profile", "public-jobs", ["worker", "partner"], true],
    ["CTV public-jobs /login?next=/partner/finance", ctv, "partner", "ctv_one", "/partner/finance", "/partner/finance", "public-jobs", ["worker", "partner"], true],
    ["Full Admin bi /login", fullAdmin, "hrp", "admin@hrpartner.vn", null, "/admin/settings/maintenance", "bi", ["hrp"], false],
  ]) {
    const loginRes = await makeServerLoginResponse({
      actor,
      email: identifier,
      loginMode,
      maintenance: biOnly,
      hostScope,
    });
    assert.equal(loginRes.status, 200, `${label} login API status`);
    const formResult = await runGatePlusFormSubmitFlow({
      nextParam,
      biMaintenanceActive: true,
      loginMode,
      identifier,
      password: "secret",
      loginResponse: loginRes,
      allowedModes,
      publicPortalHost,
    });
    assert.deepEqual(formResult.replaced, [expectedUrl], `${label} LoginForm redirect`);

    const sessionRes = await createAuthSessionResponse(
      async () => ({ actor: { ok: true, actor } }),
      { hostScope, getMaintenanceState: async () => biOnly },
    );
    assert.equal(sessionRes.status, 200, `${label} session API status`);
    const gateResult = await runGateSessionFlow({
      nextParam,
      biMaintenanceActive: true,
      sessionResponse: sessionRes,
      allowedModes,
      publicPortalHost,
    });
    assert.deepEqual(gateResult.replaced, [expectedUrl], `${label} LoginGate redirect`);
  }

  // Vendor & CTV strictly blocked on BI host even when Portal maintenance is OFF
  for (const [label, actor, code] of [
    ["Vendor on BI", vendor, "vendor_a"],
    ["CTV on BI", ctv, "ctv_one"],
  ]) {
    const biPartnerLogin = await makeServerLoginResponse({
      actor,
      email: code,
      loginMode: "partner",
      maintenance: DEFAULT_ORG_MAINTENANCE_STATE,
      hostScope: "bi",
    });
    assert.equal(biPartnerLogin.status, 403, `${label} login 403`);
    assert.equal((await biPartnerLogin.json()).code, "AUTH_LOGIN_MODE_MISMATCH");

    const biPartnerSession = await createAuthSessionResponse(
      async () => ({ actor: { ok: true, actor } }),
      { hostScope: "bi", getMaintenanceState: async () => DEFAULT_ORG_MAINTENANCE_STATE },
    );
    assert.equal(biPartnerSession.status, 403, `${label} session 403`);
    assert.equal((await biPartnerSession.clone().json()).code, "ACCOUNT_NOT_AVAILABLE");
    const biPartnerGate = await runGateSessionFlow({
      nextParam: "/partner/finance",
      biMaintenanceActive: false,
      sessionResponse: biPartnerSession,
      allowedModes: ["hrp"],
      publicPortalHost: false,
    });
    assert.deepEqual(biPartnerGate.replaced, [], `${label} must never redirect to /partner on BI`);
    assert.match(biPartnerGate.alertText, /Đăng xuất/);
  }

  // Non-Full-Admin staff under BI maintenance: server returns 503 MAINTENANCE_MODE (scope: "bi")
  const staffLoginRes = await makeServerLoginResponse({
    actor: staffNonAdmin,
    email: "hr@hrpartner.vn",
    loginMode: "hrp",
    maintenance: biOnly,
    hostScope: "bi",
  });
  assert.equal(staffLoginRes.status, 503);
  assert.equal((await staffLoginRes.clone().json()).scope, "bi");
  const staffFormResult = await runGatePlusFormSubmitFlow({
    nextParam: null,
    biMaintenanceActive: true,
    loginMode: "hrp",
    identifier: "hr@hrpartner.vn",
    password: "secret",
    loginResponse: staffLoginRes,
  });
  assert.deepEqual(staffFormResult.replaced, []);
  assert.match(staffFormResult.errorText, /Bảo trì BI\./);

  const staffSessionRes = await createAuthSessionResponse(
    async () => ({ actor: { ok: true, actor: staffNonAdmin } }),
    { hostScope: "bi", getMaintenanceState: async () => biOnly },
  );
  assert.equal(staffSessionRes.status, 503);
  const staffGateResult = await runGateSessionFlow({
    nextParam: null,
    biMaintenanceActive: true,
    sessionResponse: staffSessionRes,
  });
  assert.deepEqual(staffGateResult.replaced, []);
  assert.match(staffGateResult.alertText, /Bảo trì BI\./);

  // 2. Portal maintenance ON on public-jobs host -> Vendor & CTV receive 503 MAINTENANCE_MODE (scope: "portal")
  for (const [label, actor, code] of [
    ["Vendor", vendor, "vendor_a"],
    ["CTV", ctv, "ctv_one"],
  ]) {
    const portalLoginRes = await makeServerLoginResponse({
      actor,
      email: code,
      loginMode: "partner",
      maintenance: portalOnly,
      hostScope: "public-jobs",
    });
    assert.equal(portalLoginRes.status, 503, `${label} login 503`);
    assert.equal((await portalLoginRes.clone().json()).code, "MAINTENANCE_MODE");
    assert.equal((await portalLoginRes.clone().json()).scope, "portal");

    const portalSessionRes = await createAuthSessionResponse(
      async () => ({ actor: { ok: true, actor } }),
      { hostScope: "public-jobs", getMaintenanceState: async () => portalOnly },
    );
    assert.equal(portalSessionRes.status, 503, `${label} session 503`);
    assert.equal((await portalSessionRes.clone().json()).scope, "portal");
  }

  // 3. Both BI & Portal maintenance ON -> Full Admin 200 -> /admin/settings/maintenance; normal HRP staff 503 (scope: "bi")
  const bothAdminLogin = await makeServerLoginResponse({
    actor: fullAdmin,
    email: "admin@hrpartner.vn",
    loginMode: "hrp",
    maintenance: bothOn,
    hostScope: "bi",
  });
  assert.equal(bothAdminLogin.status, 200);
  const bothAdminForm = await runGatePlusFormSubmitFlow({
    nextParam: null,
    biMaintenanceActive: true,
    loginMode: "hrp",
    identifier: "admin@hrpartner.vn",
    password: "secret",
    loginResponse: bothAdminLogin,
  });
  assert.deepEqual(bothAdminForm.replaced, ["/admin/settings/maintenance"]);

  const bothAdminSession = await createAuthSessionResponse(
    async () => ({ actor: { ok: true, actor: fullAdmin } }),
    { hostScope: "bi", getMaintenanceState: async () => bothOn },
  );
  assert.equal(bothAdminSession.status, 200);
  const bothAdminGate = await runGateSessionFlow({
    nextParam: null,
    biMaintenanceActive: true,
    sessionResponse: bothAdminSession,
  });
  assert.deepEqual(bothAdminGate.replaced, ["/admin/settings/maintenance"]);

  const bothStaffLogin = await makeServerLoginResponse({
    actor: staffNonAdmin,
    email: "hr@hrpartner.vn",
    loginMode: "hrp",
    maintenance: bothOn,
    hostScope: "bi",
  });
  assert.equal(bothStaffLogin.status, 503);
  assert.equal((await bothStaffLogin.json()).scope, "bi");

  const bothStaffSession = await createAuthSessionResponse(
    async () => ({ actor: { ok: true, actor: staffNonAdmin } }),
    { hostScope: "bi", getMaintenanceState: async () => bothOn },
  );
  assert.equal(bothStaffSession.status, 503);
  assert.equal((await bothStaffSession.json()).scope, "bi");
});
