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
const SOURCE_VOIDED = "66666666-6666-4666-8666-666666666666";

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
    source_entries: [
      {
        entry_id: SOURCE_A,
        employee_code: "hrp-2026-000101",
        project_id: "PRJ_A",
        project_name: "Dự án A",
        first_work_date: "2026-11-01",
        latest_status: "ON",
        voided: false,
      },
      {
        entry_id: SOURCE_B,
        employee_code: "hrp-2026-000202",
        project_id: "PRJ_B",
        project_name: "Dự án B",
        first_work_date: "2026-11-15",
        latest_status: "OFF",
        voided: false,
      },
    ],
    active_cross_project_on_count: 1,
    can_confirm_target_now: false,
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

test("pure pair validation enforces valid (resolution, confirm_target_entry) pairs and error messages strictly", () => {
  assert.equal(isReviewHoldResolutionPairValid("ASSIGN_SOURCE", false), true);
  assert.equal(isReviewHoldResolutionPairValid("ASSIGN_SOURCE", true), false);
  assert.equal(isReviewHoldResolutionPairValid("CONFIRMED_TARGET", true), true);
  assert.equal(isReviewHoldResolutionPairValid("CONFIRMED_TARGET", false), false);
  assert.equal(isReviewHoldResolutionPairValid("KEPT_PENDING", false), true);
  assert.equal(isReviewHoldResolutionPairValid("KEPT_PENDING", true), false);
  assert.equal(isReviewHoldResolutionPairValid("DISMISSED", false), true);
  assert.equal(isReviewHoldResolutionPairValid("DISMISSED", true), false);
  assert.equal(isReviewHoldResolutionPairValid("RESOLVED", false), true);
  assert.equal(isReviewHoldResolutionPairValid("RESOLVED", true), true);

  assert.deepEqual(normalizeReviewHoldResolutionPair("ASSIGN_SOURCE", true, true), {
    resolution: "ASSIGN_SOURCE",
    confirm_target_entry: false,
  });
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
      can_confirm_target_now: false,
      source_entries: makeHold().source_entries,
    }),
    { resolution: "ASSIGN_SOURCE", confirmTargetEntry: false, sourceEntryId: SOURCE_A },
  );
  assert.deepEqual(
    defaultReviewHoldResolution({
      hold_reason: "SOURCE_ENTRY_VOIDED",
      target_entry_id: TARGET_ENTRY,
      can_confirm_target_now: true,
      source_entries: [],
    }),
    { resolution: "CONFIRMED_TARGET", confirmTargetEntry: true, sourceEntryId: "" },
  );
  assert.deepEqual(
    defaultReviewHoldResolution({
      hold_reason: "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
      target_entry_id: TARGET_ENTRY,
      can_confirm_target_now: false,
      source_entries: [
        { ...makeHold().source_entries[0], would_create_cycle: true },
        { ...makeHold().source_entries[1], would_create_cycle: false },
      ],
    }),
    { resolution: "ASSIGN_SOURCE", confirmTargetEntry: false, sourceEntryId: SOURCE_B },
  );
  assert.deepEqual(
    defaultReviewHoldResolution({
      hold_reason: "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
      target_entry_id: TARGET_ENTRY,
      can_confirm_target_now: false,
      source_entries: [{ ...makeHold().source_entries[0], would_create_cycle: true }],
    }),
    { resolution: "KEPT_PENDING", confirmTargetEntry: false, sourceEntryId: "" },
  );
  assert.equal(
    reviewHoldResolveErrorMessage(409, "REVIEW_HOLD_SOURCE_CYCLE"),
    "Không thể gắn đợt nguồn này vì sẽ tạo vòng phụ thuộc giữa các đợt chuyển dự án.",
  );
  assert.match(reviewHoldResolveErrorMessage(409, "REVIEW_HOLD_ALREADY_RESOLVED"), /đã được xử lý/);
  assert.match(reviewHoldResolveErrorMessage(409, "REVIEW_HOLD_SOURCE_STILL_ACTIVE"), /Còn đợt nguồn đang ON/);
  assert.match(reviewHoldResolveErrorMessage(409, "REVIEW_HOLD_TRANSFER_UNRESOLVED"), /chưa có đợt nguồn/);
  assert.match(reviewHoldResolveErrorMessage(400, "WORKER_REVIEW_HOLD_SOURCE_INVALID"), /không hợp lệ hoặc đã bị hủy/);
});

test("WorkerReviewHoldsPanel gracefully hides completely on 403 without errors", async () => {
  globalThis.fetch = async () =>
    Response.json({ ok: false, code: "WORKER_REVIEW_HOLD_ACCESS_DENIED" }, { status: 403 });
  const handle = mount(WorkerReviewHoldsPanel, { defaultExpanded: true });
  await handle.flush();
  assert.equal(handle.tree, null);
  handle.unmount();
});

test("WorkerReviewHoldsPanel gates CONFIRMED_TARGET when can_confirm_target_now=false, allows ASSIGN_SOURCE (ON & OFF), and keeps OPEN on KEPT_PENDING", async () => {
  const requests = [];
  let resolvedCount = 0;
  let holds = [
    makeHold({
      hold_reason: "SOURCE_ENTRY_VOIDED",
      source_entry_ids: [SOURCE_VOIDED, SOURCE_A, SOURCE_B],
      source_entries: [
        {
          entry_id: SOURCE_VOIDED,
          employee_code: "hrp-2026-000099",
          project_id: "PRJ_OLD",
          project_name: "Dự án Cũ",
          first_work_date: "2026-10-01",
          latest_status: "ON",
          voided: true,
        },
        ...makeHold().source_entries,
      ],
      active_cross_project_on_count: 1,
      can_confirm_target_now: false,
    }),
  ];
  globalThis.fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ url: String(url), method, body });
    if (method === "GET") {
      return Response.json({ ok: true, items: holds }, { status: 200 });
    }
    if (body.resolution === "KEPT_PENDING") {
      holds = [
        {
          ...holds[0],
          hold_status: "OPEN",
          resolution_note: `[KEPT_PENDING] ${body.note}`,
        },
      ];
      return Response.json(
        {
          ok: true,
          hold_id: HOLD_ID,
          hold_status: "OPEN",
          hold_reason: "SOURCE_ENTRY_VOIDED",
          resolution: "KEPT_PENDING",
          resolution_note: `[KEPT_PENDING] ${body.note}`,
          resolved_by_user_id: null,
          resolved_at: null,
          target_entry_id: TARGET_ENTRY,
          target_entry_confirmed: false,
          target_intake_confirmation_status: "PENDING",
          target_intake_confirmed_at: null,
          assigned_source_entry_id: null,
          source_current_status: null,
        },
        { status: 200 },
      );
    }
    const isOffSource = body.source_entry_id === SOURCE_B;
    holds = [];
    return Response.json(
      {
        ok: true,
        hold_id: HOLD_ID,
        hold_status: "RESOLVED",
        hold_reason: "SOURCE_ENTRY_VOIDED",
        resolution: "ASSIGN_SOURCE",
        resolution_note: body.note ?? "[ASSIGN_SOURCE]",
        resolved_by_user_id: null,
        resolved_at: "2026-12-06T03:10:00.000Z",
        target_entry_id: TARGET_ENTRY,
        target_entry_confirmed: isOffSource,
        target_intake_confirmation_status: isOffSource ? "CONFIRMED" : "PENDING",
        target_intake_confirmed_at: isOffSource ? "2026-12-06T03:10:00.000Z" : null,
        assigned_source_entry_id: body.source_entry_id,
        source_current_status: isOffSource ? "OFF" : "ON",
        notifications_enqueued_count: isOffSource ? 0 : 1,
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

  // Renders SOURCE_ENTRY_VOIDED label and candidate source entries with Đã hủy / Đang làm / Đã nghỉ badges
  const text = textOf(handle.tree);
  assert.match(text, /Đợt nguồn đã hủy — cần quyết định/);
  assert.match(text, /Dự án Cũ/);
  assert.match(text, /Đã hủy/);
  assert.match(text, /Dự án A/);
  assert.match(text, /Đang làm/);
  assert.match(text, /Dự án B/);
  assert.match(text, /Đã nghỉ/);

  // Open dialog -> defaults to ASSIGN_SOURCE; CONFIRMED_TARGET option is disabled with clear helper text
  const openBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`,
  );
  assert.ok(openBtn);
  openBtn.props.onClick({ currentTarget: null });
  await handle.flush();

  const resSelect = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-resolution-select",
  );
  assert.ok(resSelect);
  assert.equal(resSelect.props.value, "ASSIGN_SOURCE");
  const confirmOption = collectNodes(resSelect).find(
    (n) => n.type === "option" && n.props.value === "CONFIRMED_TARGET",
  );
  assert.ok(confirmOption);
  assert.equal(confirmOption.props.disabled, true);

  const disabledHint = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-confirm-disabled-hint",
  );
  assert.ok(disabledHint);
  assert.match(textOf(disabledHint), /Còn đợt nguồn đang ON — hãy chọn đợt nguồn để gửi PM cho nghỉ trước\./);

  // Source dropdown excludes voided entry (only SOURCE_A and SOURCE_B)
  const sourceSelect = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-source-select",
  );
  assert.ok(sourceSelect);
  const sourceOptions = collectNodes(sourceSelect).filter((n) => n.type === "option");
  assert.deepEqual(
    sourceOptions.map((o) => o.props.value),
    [SOURCE_A, SOURCE_B],
  );

  // Action 3: KEPT_PENDING saves note and keeps item visible in OPEN list!
  resSelect.props.onChange({ target: { value: "KEPT_PENDING" } });
  await handle.flush();
  const noteInput = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-note",
  );
  noteInput.props.onChange({ target: { value: "Chờ PM xác minh thêm" } });
  await handle.flush();
  collectNodes(handle.tree)
    .find((n) => n.type === "form")
    .props.onSubmit({ preventDefault() {} });
  await handle.flush();

  const keptReq = requests.filter((r) => r.method === "POST").at(-1);
  assert.deepEqual(keptReq.body, {
    resolution: "KEPT_PENDING",
    confirm_target_entry: false,
    note: "Chờ PM xác minh thêm",
  });
  assert.equal(resolvedCount, 0);
  // Item remains visible in OPEN list with saved note!
  assert.ok(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === `worker-review-hold-item-${HOLD_ID}`,
    ),
  );
  assert.match(textOf(handle.tree), /Chờ PM xác minh thêm/);

  // Action 1: ASSIGN_SOURCE with ON source A -> sends ASSIGN_SOURCE without confirm_target_entry and notifies PM
  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`)
    .props.onClick({ currentTarget: null });
  await handle.flush();
  collectNodes(handle.tree)
    .find((n) => n.type === "form")
    .props.onSubmit({ preventDefault() {} });
  await handle.flush();

  const assignReq = requests.filter((r) => r.method === "POST").at(-1);
  assert.deepEqual(assignReq.body, {
    resolution: "ASSIGN_SOURCE",
    source_entry_id: SOURCE_A,
  });
  assert.equal(resolvedCount, 1);
  assert.match(notifications.success.at(-1).title, /gửi thông báo cho QLDA đợt nguồn cho nghỉ/);

  handle.unmount();
});

test("WorkerReviewHoldsPanel enables CONFIRMED_TARGET when can_confirm_target_now=true (0 active ON sources)", async () => {
  const requests = [];
  let resolvedCount = 0;
  let holds = [
    makeHold({
      source_entries: [
        {
          entry_id: SOURCE_B,
          employee_code: "hrp-2026-000202",
          project_id: "PRJ_B",
          project_name: "Dự án B",
          first_work_date: "2026-11-15",
          latest_status: "OFF",
          voided: false,
        },
      ],
      active_cross_project_on_count: 0,
      can_confirm_target_now: true,
    }),
  ];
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
        assigned_source_entry_id: null,
        source_current_status: null,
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

  const openBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`,
  );
  assert.ok(openBtn);
  openBtn.props.onClick({ currentTarget: null });
  await handle.flush();

  const resSelect = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-resolution-select",
  );
  assert.equal(resSelect.props.value, "CONFIRMED_TARGET");
  const confirmOption = collectNodes(resSelect).find(
    (n) => n.type === "option" && n.props.value === "CONFIRMED_TARGET",
  );
  assert.equal(confirmOption.props.disabled, false);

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

test("WorkerReviewHoldsPanel shows immediate confirmation feedback when ASSIGN_SOURCE targets an OFF source", async () => {
  const requests = [];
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
        resolution: "ASSIGN_SOURCE",
        resolution_note: "[ASSIGN_SOURCE]",
        resolved_by_user_id: null,
        resolved_at: "2026-12-06T03:15:00.000Z",
        target_entry_id: TARGET_ENTRY,
        target_entry_confirmed: true,
        target_intake_confirmation_status: "CONFIRMED",
        target_intake_confirmed_at: "2026-12-06T03:15:00.000Z",
        assigned_source_entry_id: SOURCE_B,
        source_current_status: "OFF",
        notifications_enqueued_count: 0,
      },
      { status: 200 },
    );
  };

  const handle = mount(WorkerReviewHoldsPanel, { defaultExpanded: true });
  await handle.flush();

  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`)
    .props.onClick({ currentTarget: null });
  await handle.flush();

  const sourceSelect = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-source-select",
  );
  sourceSelect.props.onChange({ target: { value: SOURCE_B } });
  await handle.flush();

  collectNodes(handle.tree)
    .find((n) => n.type === "form")
    .props.onSubmit({ preventDefault() {} });
  await handle.flush();

  assert.deepEqual(requests.filter((r) => r.method === "POST")[0].body, {
    resolution: "ASSIGN_SOURCE",
    source_entry_id: SOURCE_B,
  });
  assert.match(notifications.success.at(-1).title, /xác nhận tiếp nhận ngay/);
  handle.unmount();
});

test("WorkerReviewHoldsPanel disables would_create_cycle source options, skips them in default selection, and surfaces 409 REVIEW_HOLD_SOURCE_CYCLE keeping hold OPEN", async () => {
  const CYCLE_MSG =
    "Không thể gắn đợt nguồn này vì sẽ tạo vòng phụ thuộc giữa các đợt chuyển dự án.";
  let resolvedCount = 0;
  const hold = makeHold({
    source_entries: [
      { ...makeHold().source_entries[0], would_create_cycle: true },
      { ...makeHold().source_entries[1], would_create_cycle: false },
    ],
  });
  globalThis.fetch = async (_url, init) => {
    const method = init?.method ?? "GET";
    if (method === "GET") {
      return Response.json({ ok: true, items: [hold] }, { status: 200 });
    }
    return Response.json(
      { ok: false, code: "REVIEW_HOLD_SOURCE_CYCLE", message: CYCLE_MSG },
      { status: 409 },
    );
  };

  const handle = mount(WorkerReviewHoldsPanel, {
    defaultExpanded: true,
    onResolved: () => {
      resolvedCount += 1;
    },
  });
  await handle.flush();

  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`)
    .props.onClick({ currentTarget: null });
  await handle.flush();

  const sourceSelect = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-source-select",
  );
  assert.ok(sourceSelect);
  // Default selection skips SOURCE_A (would_create_cycle: true) and selects SOURCE_B
  assert.equal(sourceSelect.props.value, SOURCE_B);

  const options = collectNodes(sourceSelect).filter((n) => n.type === "option");
  assert.equal(options.length, 2);
  assert.equal(options[0].props.value, SOURCE_A);
  assert.equal(options[0].props.disabled, true);
  assert.match(textOf(options[0]), / \(tạo vòng phụ thuộc\)$/);
  assert.equal(options[1].props.value, SOURCE_B);
  assert.equal(options[1].props.disabled, false);
  assert.doesNotMatch(textOf(options[1]), /tạo vòng phụ thuộc/);

  // Submitting SOURCE_B when server races & returns 409 REVIEW_HOLD_SOURCE_CYCLE keeps hold OPEN with exact error
  collectNodes(handle.tree)
    .find((n) => n.type === "form")
    .props.onSubmit({ preventDefault() {} });
  await handle.flush();

  const errNode = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-error",
  );
  assert.ok(errNode);
  assert.equal(textOf(errNode), CYCLE_MSG);
  assert.equal(resolvedCount, 0);
  // Hold remains OPEN in panel list (still has resolve button)
  assert.ok(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`,
    ),
  );

  handle.unmount();
});
