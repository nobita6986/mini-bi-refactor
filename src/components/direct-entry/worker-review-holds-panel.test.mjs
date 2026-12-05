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

const notifications = { success: [], error: [] };
const notifyStub = {
  success: (item) => notifications.success.push(item),
  error: (item) => notifications.error.push(item),
  warning: () => {},
  info: () => {},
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
  useRef(initial) {
    const instance = activeHookInstance;
    const index = instance.cursor++;
    if (!instance.slots[index]) instance.slots[index] = { current: initial };
    return instance.slots[index];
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
  useId() {
    return reactShim.useRef(`rh-id-${activeHookInstance.cursor}`).current;
  },
};

function jsx(type, props, key) {
  return { type, props: props ?? {}, key: key ?? null };
}

function stubComponent(name) {
  const fn = () => null;
  Object.defineProperty(fn, "name", { value: name });
  return fn;
}

const cssProxy = new Proxy({}, { get: (_, prop) => String(prop) });
const uiProxy = new Proxy(
  {},
  {
    get(_, prop) {
      if (prop === "__esModule") return true;
      if (prop === "useNotify") return () => notifyStub;
      if (prop === "buttonClasses") return () => "btn";
      return stubComponent(String(prop));
    },
  },
);

function installHarness() {
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "react") return reactShim;
    if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
    if (request === "next/link") return { __esModule: true, default: stubComponent("Link") };
    if (request === "radix-ui") return { Dialog: uiProxy };
    if (request.endsWith(".css")) return cssProxy;
    if (request.startsWith("@/components/ui/")) return uiProxy;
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
  WorkerReviewHoldsPanel,
  defaultReviewHoldResolution,
  isReviewHoldResolutionPairValid,
  normalizeReviewHoldResolutionPair,
  reviewHoldResolveErrorMessage,
} = Module.createRequire(path.join(repoRoot, "package.json"))(
  "./src/components/direct-entry/worker-review-holds-panel.tsx",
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

const HOLD_ID = "11111111-1111-4111-8111-111111111111";
const WORKER_ID = "22222222-2222-4222-8222-222222222222";
const TARGET_ENTRY = "33333333-3333-4333-8333-333333333333";
const SOURCE_A = "44444444-4444-4444-8444-444444444444";
const SOURCE_B = "55555555-5555-4555-8555-555555555555";

function makeHold(overrides = {}) {
  return {
    hold_id: HOLD_ID,
    hold_status: "OPEN",
    hold_reason: "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
    national_id: "001234567890",
    national_id_masked: "001******890",
    cccd_ref: "CCCD#12345678",
    worker_id: WORKER_ID,
    worker_code: "NLD-0000123",
    worker_display_name: "Trần Thị B",
    target_entry_id: TARGET_ENTRY,
    target_employee_code: "hrp-2026-000555",
    target_project_id: "PRJ_C",
    target_project_name: "Dự án C",
    target_intake_confirmation_status: "PENDING",
    source_entry_ids: [SOURCE_A, SOURCE_B],
    source_reconciliation_ids: [],
    resolved_worker_id: null,
    resolved_by_user_id: null,
    resolved_by_display_name: null,
    resolved_at: null,
    resolution_note: null,
    created_at: "2026-12-06T03:00:00.000Z",
    updated_at: "2026-12-06T03:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  notifications.success.length = 0;
  notifications.error.length = 0;
});

after(() => {
  for (const handle of [...activeMounts]) handle.unmount();
  Module._load = originalModuleLoad;
  Module._extensions[".ts"] = originalTsExt;
  Module._extensions[".tsx"] = originalTsxExt;
  globalThis.fetch = originalFetch;
});

test("pure pair validation enforces valid (resolution, confirm_target_entry) pairs strictly", () => {
  assert.equal(isReviewHoldResolutionPairValid("CONFIRMED_TARGET", true), true);
  assert.equal(isReviewHoldResolutionPairValid("CONFIRMED_TARGET", false), false);
  assert.equal(isReviewHoldResolutionPairValid("KEPT_PENDING", false), true);
  assert.equal(isReviewHoldResolutionPairValid("KEPT_PENDING", true), false);
  assert.equal(isReviewHoldResolutionPairValid("DISMISSED", false), true);
  assert.equal(isReviewHoldResolutionPairValid("DISMISSED", true), false);
  assert.equal(isReviewHoldResolutionPairValid("RESOLVED", false), true);
  assert.equal(isReviewHoldResolutionPairValid("RESOLVED", true), true);

  assert.deepEqual(normalizeReviewHoldResolutionPair("CONFIRMED_TARGET", false, true), {
    resolution: "CONFIRMED_TARGET",
    confirm_target_entry: true,
  });
  assert.deepEqual(normalizeReviewHoldResolutionPair("KEPT_PENDING", true, true), {
    resolution: "KEPT_PENDING",
    confirm_target_entry: false,
  });
  assert.deepEqual(normalizeReviewHoldResolutionPair("DISMISSED", true, true), {
    resolution: "DISMISSED",
    confirm_target_entry: false,
  });
  assert.deepEqual(
    defaultReviewHoldResolution({
      hold_reason: "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
      target_entry_id: TARGET_ENTRY,
    }),
    { resolution: "CONFIRMED_TARGET", confirmTargetEntry: true },
  );
  assert.match(reviewHoldResolveErrorMessage(409, "REVIEW_HOLD_ALREADY_RESOLVED"), /đã được xử lý/);
});

test("WorkerReviewHoldsPanel gracefully hides completely on 403 without errors", async () => {
  globalThis.fetch = async () =>
    Response.json({ ok: false, code: "WORKER_REVIEW_HOLD_ACCESS_DENIED" }, { status: 403 });
  const handle = mount(WorkerReviewHoldsPanel, { defaultExpanded: true });
  await handle.flush();
  assert.equal(handle.tree, null);
  handle.unmount();
});

test("WorkerReviewHoldsPanel lists holds and resolves with valid (CONFIRMED_TARGET, true) pair", async () => {
  const requests = [];
  let resolvedCount = 0;
  let holds = [makeHold()];
  globalThis.fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ url: String(url), method, body });
    if (method === "GET") {
      return Response.json({ ok: true, items: holds }, { status: 200 });
    }
    holds = [];
    return Response.json(
      {
        ok: true,
        hold_id: HOLD_ID,
        hold_status: "RESOLVED",
        hold_reason: "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
        resolution: body.resolution,
        resolution_note: body.note ?? null,
        resolved_by_user_id: null,
        resolved_at: "2026-12-06T03:10:00.000Z",
        target_entry_id: TARGET_ENTRY,
        target_entry_confirmed: body.confirm_target_entry === true,
        target_intake_confirmation_status: "CONFIRMED",
        target_intake_confirmed_at: "2026-12-06T03:10:00.000Z",
      },
      { status: 200 },
    );
  };

  const handle = mount(WorkerReviewHoldsPanel, {
    defaultExpanded: true,
    onResolved: () => {
      resolvedCount += 1;
    },
  });
  await handle.flush();

  const text = textOf(handle.tree);
  assert.match(text, /Chuyển dự án từ nhiều đợt đang làm/);
  assert.match(text, /NLD-0000123/);
  assert.match(text, /Trần Thị B/);
  assert.match(text, /Dự án C/);
  assert.match(text, /2 đợt đang mở/);

  const openBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`,
  );
  assert.ok(openBtn);
  openBtn.props.onClick({ currentTarget: null });
  await handle.flush();

  const checkbox = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-confirm-target-checkbox",
  );
  assert.ok(checkbox);
  assert.equal(checkbox.props.checked, true);
  assert.equal(checkbox.props.disabled, true);

  const form = collectNodes(handle.tree).find((n) => n.type === "form");
  assert.ok(form);
  form.props.onSubmit({ preventDefault() {} });
  await handle.flush();

  const resolveReq = requests.find((r) => r.method === "POST");
  assert.ok(resolveReq);
  assert.equal(
    resolveReq.url,
    `/api/direct-entry/worker-profiles/review-holds/${HOLD_ID}/resolve`,
  );
  assert.deepEqual(resolveReq.body, {
    resolution: "CONFIRMED_TARGET",
    confirm_target_entry: true,
  });
  assert.equal(resolvedCount, 1);
  assert.equal(notifications.success.length, 1);

  handle.unmount();
});
