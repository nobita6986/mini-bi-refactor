import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import ts from "typescript";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const originalModuleLoad = Module._load;
const originalTsExt = Module._extensions[".ts"];
const originalTsxExt = Module._extensions[".tsx"];
const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;

const pushedUrls = [];
const routerStub = {
  push(url) {
    pushedUrls.push(url);
  },
};

const listeners = new Map();
const windowStub = {
  addEventListener(type, fn) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
  },
  removeEventListener(type, fn) {
    listeners.get(type)?.delete(fn);
  },
  dispatchEvent(event) {
    for (const fn of listeners.get(event.type) ?? []) fn(event);
    return true;
  },
};

let activeHookInstance = null;
function equalDeps(prev, next) {
  return (
    Array.isArray(prev) &&
    Array.isArray(next) &&
    prev.length === next.length &&
    prev.every((v, i) => Object.is(v, next[i]))
  );
}

const reactShim = {
  __esModule: true,
  Fragment: "Fragment",
  useState(initial) {
    const instance = activeHookInstance;
    const index = instance.cursor++;
    if (!instance.slots[index]) {
      instance.slots[index] = { value: typeof initial === "function" ? initial() : initial };
    }
    const slot = instance.slots[index];
    const setter = (next) => {
      if (instance.unmounted) return;
      const computed = typeof next === "function" ? next(slot.value) : next;
      if (!Object.is(computed, slot.value)) {
        slot.value = computed;
        instance.dirty = true;
      }
    };
    return [slot.value, setter];
  },
  useCallback(fn, deps) {
    const instance = activeHookInstance;
    const index = instance.cursor++;
    const slot = instance.slots[index];
    if (!slot || deps === undefined || !equalDeps(slot.deps, deps)) {
      instance.slots[index] = { deps, value: fn };
      return fn;
    }
    return slot.value;
  },
  useEffect(effect, deps) {
    const instance = activeHookInstance;
    const index = instance.cursor++;
    const prev = instance.slots[index];
    if (!prev || deps === undefined || !equalDeps(prev.deps, deps)) {
      const slot = { deps, cleanup: prev?.cleanup ?? null, setupFn: effect, registered: false };
      instance.slots[index] = slot;
      instance.pendingEffects.push(() => {
        if (typeof slot.cleanup === "function") {
          const fn = slot.cleanup;
          slot.cleanup = null;
          fn();
        }
        if (instance.unmounted) return;
        const cleanup = slot.setupFn();
        slot.cleanup = typeof cleanup === "function" ? cleanup : null;
        if (!slot.registered) {
          slot.registered = true;
          instance.cleanups.add(() => {
            if (typeof slot.cleanup === "function") {
              const fn = slot.cleanup;
              slot.cleanup = null;
              fn();
            }
          });
        }
      });
    } else {
      prev.setupFn = effect;
    }
  },
};

function jsx(type, props, key) {
  return { type, props: props ?? {}, key: key ?? null };
}

const cssProxy = new Proxy({}, { get: (_, prop) => String(prop) });
function stubComponent(name) {
  const fn = () => null;
  Object.defineProperty(fn, "name", { value: name });
  return fn;
}

const radixDropdownProxy = new Proxy(
  {},
  {
    get(_, prop) {
      if (prop === "__esModule") return true;
      return stubComponent(`DropdownMenu.${String(prop)}`);
    },
  },
);

function installHarness() {
  globalThis.window = windowStub;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "react") return reactShim;
    if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
    if (request === "next/link") return { __esModule: true, default: stubComponent("Link") };
    if (request === "next/navigation") return { useRouter: () => routerStub };
    if (request === "lucide-react") return { BellRing: stubComponent("BellRing") };
    if (request === "radix-ui") return { DropdownMenu: radixDropdownProxy };
    if (request.endsWith(".css")) return cssProxy;
    if (request.startsWith("@/")) {
      const resolved = path.join(repoRoot, "src", request.slice(2));
      return originalModuleLoad.call(this, resolved, parent, isMain);
    }
    return originalModuleLoad.call(this, request, parent, isMain);
  };
  for (const ext of [".ts", ".tsx"]) {
    Module._extensions[ext] = (mod, filename) => {
      const source = readFileSync(filename, "utf8");
      const compiled = ts.transpileModule(source, {
        fileName: filename,
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
          allowImportingTsExtensions: true,
        },
      });
      mod._compile(compiled.outputText, filename);
    };
  }
}

installHarness();

const {
  TransferNotificationsControl,
  formatTransferNotificationTime,
  projectTransferNotificationsPayload,
  sanitizeTransferDeepLink,
} = Module.createRequire(path.join(repoRoot, "package.json"))(
  "./src/components/app-shell/transfer-notifications-control.tsx",
);

const activeMounts = new Set();
function mount(Component, props = {}) {
  const instance = {
    props,
    slots: [],
    cursor: 0,
    dirty: true,
    unmounted: false,
    pendingEffects: [],
    cleanups: new Set(),
    tree: null,
  };
  function renderOnce() {
    if (instance.unmounted) return;
    instance.cursor = 0;
    instance.dirty = false;
    const prev = activeHookInstance;
    activeHookInstance = instance;
    try {
      instance.tree = Component(instance.props);
    } finally {
      activeHookInstance = prev;
    }
  }
  function runEffects() {
    let guard = 0;
    while (!instance.unmounted && guard++ < 40) {
      if (instance.dirty) renderOnce();
      const effects = instance.pendingEffects.splice(0);
      if (effects.length === 0) break;
      for (const eff of effects) eff();
    }
    if (instance.dirty && !instance.unmounted) renderOnce();
  }
  const handle = {
    get tree() {
      return instance.tree;
    },
    async flush() {
      for (let i = 0; i < 6; i += 1) {
        runEffects();
        await new Promise((resolve) => setImmediate(resolve));
        runEffects();
      }
    },
    unmount() {
      if (instance.unmounted) return;
      instance.unmounted = true;
      activeMounts.delete(handle);
      for (const cleanup of [...instance.cleanups]) cleanup();
      instance.cleanups.clear();
    },
  };
  activeMounts.add(handle);
  runEffects();
  return handle;
}

function collectNodes(node, out = []) {
  if (node == null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, out);
    return out;
  }
  if ("type" in node) {
    out.push(node);
    for (const value of Object.values(node.props ?? {})) {
      if (value && typeof value === "object") collectNodes(value, out);
    }
  }
  return out;
}

function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node === "object" && "props" in node) return textOf(node.props?.children);
  return "";
}

const NOTIF_ID = "11111111-1111-4111-8111-111111111111";
const WORKER_ID = "22222222-2222-4222-8222-222222222222";
const ENTRY_A = "33333333-3333-4333-8333-333333333333";
const ENTRY_B = "44444444-4444-4444-8444-444444444444";

function makeNotification(overrides = {}) {
  return {
    notification_id: NOTIF_ID,
    event_key: "transfer:evt:1",
    worker_id: WORKER_ID,
    worker_display_name: "Nguyễn Văn A",
    source_entry_id: ENTRY_A,
    source_project_id: "PRJ_A",
    source_project_name: "Dự án A",
    target_entry_id: ENTRY_B,
    target_project_id: "PRJ_B",
    action_summary: "NLĐ đã đăng ký sang Dự án B — cần xác nhận cho nghỉ tại Dự án A.",
    deep_link_path: `/direct-entry/workers?scope=managed&project_id=PRJ_A&entry_id=${ENTRY_A}`,
    channel_state: "IN_APP_READY",
    read_at: null,
    resolved_at: null,
    resolution_reason: null,
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  pushedUrls.length = 0;
  listeners.clear();
});

after(() => {
  for (const handle of [...activeMounts]) handle.unmount();
  Module._load = originalModuleLoad;
  Module._extensions[".ts"] = originalTsExt;
  Module._extensions[".tsx"] = originalTsxExt;
  globalThis.fetch = originalFetch;
  globalThis.window = originalWindow;
});

test("pure helpers: sanitizeTransferDeepLink rejects unsafe paths and projectTransferNotificationsPayload fails closed", () => {
  assert.equal(
    sanitizeTransferDeepLink(`/direct-entry/workers?scope=managed&project_id=PRJ_A&entry_id=${ENTRY_A}`),
    `/direct-entry/workers?scope=managed&project_id=PRJ_A&entry_id=${ENTRY_A}`,
  );
  assert.equal(sanitizeTransferDeepLink("//evil.example/path"), "/direct-entry/workers?scope=managed");
  assert.equal(sanitizeTransferDeepLink("https://evil.example"), "/direct-entry/workers?scope=managed");
  assert.equal(sanitizeTransferDeepLink("javascript:alert(1)"), "/direct-entry/workers?scope=managed");

  assert.equal(projectTransferNotificationsPayload(null), null);
  assert.equal(projectTransferNotificationsPayload({ ok: false }), null);
  assert.equal(projectTransferNotificationsPayload({ ok: true, unread_count: -1, items: [] }), null);
  const valid = projectTransferNotificationsPayload({
    ok: true,
    unread_count: 1,
    items: [makeNotification()],
  });
  assert.ok(valid);
  assert.equal(valid.unread_count, 1);
  assert.equal(valid.items.length, 1);
  assert.equal(formatTransferNotificationTime("2026-12-06T03:00:00Z", Date.parse("2026-12-06T03:00:10Z")), "Vừa xong");
  assert.equal(formatTransferNotificationTime("2026-12-06T03:00:00Z", Date.parse("2026-12-06T03:15:00Z")), "15 phút trước");
});

test("TransferNotificationsControl renders unread badge, marks read on click, navigates to exact deep_link_path, and supports mark_all", async () => {
  const requests = [];
  const item = makeNotification();
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    if ((init?.method ?? "GET") === "GET") {
      return Response.json({ ok: true, unread_count: 2, items: [item] }, { status: 200 });
    }
    return Response.json({ ok: true, updated_count: 1 }, { status: 200 });
  };

  const handle = mount(TransferNotificationsControl);
  await handle.flush();

  const nodes = collectNodes(handle.tree);
  const badge = nodes.find((n) => n.props["data-testid"] === "transfer-notifications-badge");
  assert.ok(badge);
  assert.equal(textOf(badge), "2");

  const fullText = textOf(handle.tree);
  assert.match(fullText, /Nguyễn Văn A/);
  assert.match(fullText, /Dự án A/);
  assert.match(fullText, /cần xác nhận cho nghỉ/);
  assert.match(fullText, /Chờ xử lý/);

  // Click item -> marks read + navigates to exact deep_link_path
  const menuItem = nodes.find((n) => n.type?.name === "DropdownMenu.Item" && typeof n.props.onSelect === "function");
  assert.ok(menuItem);
  menuItem.props.onSelect({ preventDefault() {} });
  await handle.flush();

  const postRead = requests.find((r) => r.method === "POST" && r.body?.notification_id === NOTIF_ID);
  assert.ok(postRead);
  assert.equal(postRead.url, "/api/direct-entry/worker-profiles/notifications");
  assert.deepEqual(pushedUrls, [item.deep_link_path]);

  // Mark all remaining unread
  const markAllBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "transfer-notifications-mark-all",
  );
  assert.ok(markAllBtn);
  markAllBtn.props.onClick();
  await handle.flush();

  const postMarkAll = requests.find((r) => r.method === "POST" && r.body?.mark_all === true);
  assert.ok(postMarkAll);
  const badgeAfter = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "transfer-notifications-badge",
  );
  assert.equal(badgeAfter, undefined);

  handle.unmount();
});

test("AppShell mounts TransferNotificationsControl without ApplicationNotificationsControl and with zero console logs", () => {
  const appShellSource = readFileSync(new URL("./app-shell.tsx", import.meta.url), "utf8");
  const controlSource = readFileSync(new URL("./transfer-notifications-control.tsx", import.meta.url), "utf8");
  assert.match(appShellSource, /import \{ TransferNotificationsControl \} from "\.\/transfer-notifications-control"/);
  assert.match(appShellSource, /<TransferNotificationsControl \/>/);
  assert.doesNotMatch(appShellSource, /<ApplicationNotificationsControl \/>/);
  assert.doesNotMatch(controlSource, /console\.(log|info|warn|error)/);
  assert.doesNotMatch(controlSource, /national_id/);
});
