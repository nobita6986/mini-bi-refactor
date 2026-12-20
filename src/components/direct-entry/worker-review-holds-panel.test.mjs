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
  autoMergeSkipReasonUiLabel,
  classifyReviewHoldSituation,
  computeDefaultTransferOffboardDate,
  computeLegacyMergeFieldProposals,
  dedupeOpenWorkerTransferHolds,
  defaultReviewHoldResolution,
  formatReviewHoldSourcesSummary,
  isAutoResolvedNote,
  isReviewHoldResolutionPairValid,
  normalizeReviewHoldResolutionPair,
  projectReviewHoldsListPage,
  reviewHoldResolveErrorMessage,
  reviewHoldSourceBadge,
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
        { ...makeHold().source_entries[0], latest_status: "ON", would_create_cycle: true },
        { ...makeHold().source_entries[1], latest_status: "ON", would_create_cycle: false },
      ],
    }),
    { resolution: "ASSIGN_SOURCE", confirmTargetEntry: false, sourceEntryId: SOURCE_B },
  );
  // PENDING source must NEVER be auto-selected for ASSIGN_SOURCE ("nhắc QLDA báo nghỉ")
  assert.deepEqual(
    defaultReviewHoldResolution({
      hold_reason: "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
      target_entry_id: TARGET_ENTRY,
      can_confirm_target_now: false,
      source_entries: [
        { ...makeHold().source_entries[0], latest_status: "ON", intake_confirmation_status: "PENDING" },
        { ...makeHold().source_entries[1], latest_status: "ON", intake_confirmation_status: "CONFIRMED" },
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
  assert.equal(
    reviewHoldResolveErrorMessage(409, "REVIEW_HOLD_LEGACY_UNRESOLVED"),
    "Không thể đóng phiếu khi vẫn còn đợt làm việc chưa gắn hồ sơ gốc (NLD-).",
  );
  assert.equal(
    reviewHoldResolveErrorMessage(409, "REVIEW_HOLD_ACCOUNT_CONFLICT"),
    "Không thể đóng phiếu đối chiếu vì tài khoản Cổng NLĐ đang có đợt làm việc đã xác minh thuộc hồ sơ NLĐ khác.",
  );
  assert.match(
    autoMergeSkipReasonUiLabel("ACCOUNT_LINK_CONFLICT", "ACCOUNT_HAS_OTHER_PROFILE_VERIFIED_LINK"),
    /tài khoản Cổng NLĐ/,
  );
  assert.match(autoMergeSkipReasonUiLabel("MISSING_DISPLAY_NAME"), /Thiếu họ tên/);
  assert.match(
    autoMergeSkipReasonUiLabel("ACCOUNT_LINK_CONFLICT", "ACCOUNT_HAS_UNLINKED_VERIFIED_HISTORY"),
    /còn đợt đã xác minh/,
  );
  assert.match(autoMergeSkipReasonUiLabel("MULTIPLE_EXISTING_PROFILES"), /nhiều hơn 1 hồ sơ gốc/);
  assert.equal(autoMergeSkipReasonUiLabel("ALIAS_CONFLICT"), "Mã đợt trùng với hồ sơ NLĐ khác");
  assert.match(reviewHoldResolveErrorMessage(409, "REVIEW_HOLD_ALREADY_RESOLVED"), /đã được xử lý/);
  assert.match(
    reviewHoldResolveErrorMessage(409, "REVIEW_HOLD_SOURCE_STILL_ACTIVE"),
    /Chưa thể xác nhận vì NLĐ vẫn đang làm ở dự án cũ/,
  );
  assert.match(reviewHoldResolveErrorMessage(409, "WORKER_IDENTITY_DUPLICATE_CCCD"), /Gắn vào hồ sơ gốc đã có/);
  assert.match(reviewHoldResolveErrorMessage(409, "REVIEW_HOLD_TRANSFER_UNRESOLVED"), /Hồ sơ tại dự án mới vẫn đang chờ xác nhận/);
  assert.match(reviewHoldResolveErrorMessage(400, "WORKER_REVIEW_HOLD_SOURCE_INVALID"), /không hợp lệ hoặc đã bị hủy/);

  // Status badge colors: ON=success(green), OFF=neutral(gray), UNCONFIRMED/PENDING=warning(amber), voided=danger
  assert.deepEqual(reviewHoldSourceBadge({ latest_status: "ON", voided: false }), {
    label: "Đang làm",
    tone: "success",
  });
  assert.deepEqual(reviewHoldSourceBadge({ latest_status: "OFF", voided: false }), {
    label: "Đã nghỉ",
    tone: "neutral",
  });
  assert.deepEqual(reviewHoldSourceBadge({ latest_status: "UNCONFIRMED", voided: false }), {
    label: "Đang chờ việc",
    tone: "warning",
  });
  assert.deepEqual(reviewHoldSourceBadge({ latest_status: "PENDING", voided: false }), {
    label: "Đang chờ việc",
    tone: "warning",
  });
  assert.deepEqual(reviewHoldSourceBadge({ latest_status: "ON", voided: true }), {
    label: "Đã hủy",
    tone: "danger",
  });

  // Summary line uses real counts and NEVER outputs raw "ON"
  const legacySummary = formatReviewHoldSourcesSummary({
    hold_reason: "LEGACY_IDENTITY_CONFLICT",
    source_entries: makeHold().source_entries,
    source_entry_ids: [SOURCE_A, SOURCE_B, SOURCE_VOIDED],
    active_cross_project_on_count: 0,
    active_source_on_count: 1,
    off_source_count: 2,
    unconfirmed_source_count: 0,
  });
  assert.equal(legacySummary, "2 đợt liên quan · 1 đang làm · 2 đã nghỉ");
  assert.doesNotMatch(legacySummary, /\bON\b/);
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
      return Response.json(
        { ok: true, total_count: holds.length, limit: 50, offset: 0, items: holds },
        { status: 200 },
      );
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

  // Renders SOURCE_ENTRY_VOIDED label, voided & active ON sources, and HIDES already-OFF source B!
  const text = textOf(handle.tree);
  assert.match(text, /Đợt nguồn đã hủy — cần quyết định/);
  assert.match(text, /Dự án mới.*Dự án C.*Mã đợt: hrp-2026-000555/);
  assert.match(text, /Mã đợt: hrp-2026-000099/);
  assert.match(text, /Mã đợt: hrp-2026-000101/);
  assert.doesNotMatch(text, /Mã đợt: hrp-2026-000202/);
  assert.match(text, /Dự án Cũ/);
  assert.match(text, /Đã hủy/);
  assert.match(text, /Dự án A/);
  assert.match(text, /Đang làm/);
  assert.doesNotMatch(text, /Dự án B/);

  // Open dialog -> simplified 1-click transfer modal: NO 3-option resolution dropdown, NO note textarea, NO redundant 1-item source select!
  const openBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`,
  );
  assert.ok(openBtn);
  openBtn.props.onClick({ currentTarget: null });
  await handle.flush();

  assert.equal(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-hold-resolution-select",
    ),
    undefined,
    "Transfer modal must NOT show the redundant 3-option resolution dropdown",
  );
  assert.equal(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-hold-note",
    ),
    undefined,
    "Transfer modal must NOT show the note textarea",
  );
  assert.equal(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-hold-source-select",
    ),
    undefined,
    "Single confirmed active source auto-selects without a redundant 1-item dropdown",
  );

  const actionHint = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-transfer-action-hint",
  );
  assert.ok(actionHint);
  assert.match(textOf(actionHint), /Gửi nhắc QLDA báo nghỉ/);
  assert.match(textOf(actionHint), /Dự án A/);
  assert.doesNotMatch(textOf(handle.tree), /đang ON|\(ON\)/);
  // Target context box renders clearly inside transfer modal
  const dialogTarget = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-dialog-target",
  );
  assert.ok(dialogTarget);
  assert.match(textOf(dialogTarget), /Dự án mới đang chờ xác nhận tiếp nhận/);
  assert.match(textOf(dialogTarget), /Dự án C/);
  // Dates rendered in DD/MM/YYYY format (not raw ISO YYYY-MM-DD)
  assert.match(textOf(handle.tree), /01\/11\/2026/);
  assert.doesNotMatch(textOf(handle.tree), /2026-11-01/);

  // 1-click submit sends ASSIGN_SOURCE with SOURCE_A without confirm_target_entry and notifies PM!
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
  assert.match(notifications.success.at(-1).title, /gửi thông báo nhắc QLDA dự án cũ bấm Cho nghỉ/);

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
      return Response.json(
        { ok: true, total_count: holds.length, limit: 50, offset: 0, items: holds },
        { status: 200 },
      );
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

  assert.equal(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-hold-resolution-select",
    ),
    undefined,
  );
  const confirmSummary = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-confirm-target-summary",
  );
  assert.ok(confirmSummary, "CONFIRMED_TARGET renders a clear confirmation summary instead of a disabled checkbox");
  assert.match(textOf(confirmSummary), /Xác nhận đợt mới hợp lệ tại Dự án C/);
  assert.equal(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-hold-confirm-target-checkbox",
    ),
    undefined,
  );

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

test("WorkerReviewHoldsPanel shows source selector when >=2 confirmed active sources exist and submits chosen source", async () => {
  const requests = [];
  let holds = [
    makeHold({
      active_cross_project_on_count: 2,
      source_entries: [
        { ...makeHold().source_entries[0], latest_status: "ON", intake_confirmation_status: "CONFIRMED" },
        { ...makeHold().source_entries[1], latest_status: "ON", intake_confirmation_status: "CONFIRMED" },
      ],
    }),
  ];
  globalThis.fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ url: String(url), method, body });
    if (method === "GET") {
      return Response.json(
        { ok: true, total_count: holds.length, limit: 50, offset: 0, items: holds },
        { status: 200 },
      );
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
  assert.ok(sourceSelect, "Source select must render when >=2 confirmed active sources exist");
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
      { ...makeHold().source_entries[0], latest_status: "ON", would_create_cycle: true },
      { ...makeHold().source_entries[1], latest_status: "ON", would_create_cycle: false },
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

test("WorkerReviewHoldsPanel paginates with exact total_count (243 chờ xử lý), range bar, Trang trước/sau, and clamps offset after resolving last item on last page", async () => {
  const fetchedUrls = [];
  let totalCount = 51;
  const page0Items = Array.from({ length: 50 }, (_, idx) =>
    makeHold({ hold_id: `11111111-1111-4111-8111-${String(idx).padStart(12, "0")}` }),
  );
  let page1Items = [
    makeHold({
      hold_id: "11111111-1111-4111-8111-000000000050",
      hold_reason: "LEGACY_MISSING_DOB",
      target_entry_id: null,
      source_entries: [
        {
          entry_id: SOURCE_A,
          employee_code: "hrp-2026-000101",
          project_id: "PRJ_A",
          project_name: "Dự án A",
          first_work_date: "2026-11-01",
          latest_status: "ON",
          voided: false,
          display_name: "Nguyễn Văn C",
          date_of_birth: null,
          gender: "MALE",
          phone: "0911111111",
          address: "Hà Nội",
          worker_id: null,
        },
      ],
      active_source_on_count: 1,
      off_source_count: 0,
      unconfirmed_source_count: 0,
    }),
  ];

  globalThis.fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    fetchedUrls.push(String(url));
    if (method === "GET") {
      const parsed = new URL(String(url), "http://localhost");
      const reqOffset = Number(parsed.searchParams.get("offset") ?? "0");
      const reqItems = reqOffset === 0 ? page0Items : page1Items;
      return Response.json(
        { ok: true, total_count: totalCount, limit: 50, offset: reqOffset, items: reqItems },
        { status: 200 },
      );
    }
    // Resolve last item on page 2 -> total drops from 51 to 50 and page 2 becomes empty
    totalCount = 50;
    page1Items = [];
    return Response.json(
      {
        ok: true,
        hold_id: "11111111-1111-4111-8111-000000000050",
        hold_status: "RESOLVED",
        hold_reason: "LEGACY_MISSING_DOB",
        resolution: "RECONCILE_MERGE",
        resolution_note: null,
        resolved_by_user_id: null,
        resolved_at: "2026-12-06T03:30:00.000Z",
        worker_id: WORKER_ID,
        worker_code: "NLD-0000999",
        created_profile: true,
        attached_entry_ids: [SOURCE_A],
        attached_count: 1,
        aliases_created_count: 1,
      },
      { status: 200 },
    );
  };

  const handle = mount(WorkerReviewHoldsPanel, { defaultExpanded: true });
  await handle.flush();

  // Header badge shows exact total_count (51), range shows 1–50 / 51
  assert.match(textOf(handle.tree), /51 chờ xử lý/);
  const range0 = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-range",
  );
  assert.equal(textOf(range0), "Đang hiển thị 1–50 / 51");

  const prevBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-prev-btn",
  );
  const nextBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-next-btn",
  );
  assert.equal(prevBtn.props.disabled, true);
  assert.equal(nextBtn.props.disabled, false);

  // Navigate to page 2 (offset=50)
  nextBtn.props.onClick();
  await handle.flush();
  assert.ok(fetchedUrls.some((u) => u.includes("limit=50&offset=50")));
  const range1 = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-range",
  );
  assert.equal(textOf(range1), "Đang hiển thị 51–51 / 51");

  // Resolve the single item on page 2 -> offset clamps back to 0 and shows 1–50 / 50!
  collectNodes(handle.tree)
    .find(
      (n) =>
        n.props["data-testid"] ===
        "worker-review-hold-resolve-btn-11111111-1111-4111-8111-000000000050",
    )
    .props.onClick({ currentTarget: null });
  await handle.flush();
  collectNodes(handle.tree)
    .find((n) => n.type === "form")
    .props.onSubmit({ preventDefault() {} });
  await handle.flush();

  assert.match(textOf(handle.tree), /50 chờ xử lý/);
  const rangeClamped = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-range",
  );
  assert.equal(textOf(rangeClamped), "Đang hiển thị 1–50 / 50");
  assert.match(textOf(handle.tree), /NLD-0000999/);

  handle.unmount();
});

test("WorkerReviewHoldsPanel Legacy Merge workflow: episode details, 1-click copy, CREATE_NEW / USE_EXISTING, duplicate CCCD error keeps form intact, and KEPT_PENDING", async () => {
  const posts = [];
  const legacyHold = makeHold({
    hold_reason: "LEGACY_IDENTITY_CONFLICT",
    worker_id: null,
    worker_code: null,
    worker_display_name: null,
    target_entry_id: null,
    target_employee_code: null,
    target_project_id: null,
    target_project_name: null,
    target_intake_confirmation_status: null,
    active_cross_project_on_count: 0,
    active_source_on_count: 1,
    off_source_count: 1,
    unconfirmed_source_count: 0,
    source_entries: [
      {
        entry_id: SOURCE_A,
        employee_code: "hrp-2025-000101",
        project_id: "PRJ_A",
        project_name: "Dự án A",
        first_work_date: "2025-09-07",
        latest_status: "ON",
        voided: false,
        display_name: "Nguyễn Văn Chuẩn",
        date_of_birth: "1992-07-09",
        gender: "MALE",
        phone: "0901234567",
        address: "123 Lê Lợi, Q1",
        national_id_issued_at: "2021-05-10",
        national_id_issued_place: "Cục CSQLHC",
        worker_id: null,
      },
      {
        entry_id: SOURCE_B,
        employee_code: "hrp-2024-000202",
        project_id: "PRJ_B",
        project_name: "Dự án B",
        first_work_date: "2024-03-15",
        latest_status: "OFF",
        voided: false,
        display_name: "Nguyễn Văn Cũ",
        date_of_birth: "1992-07-09",
        gender: "MALE",
        phone: "0909999999",
        address: "Hà Nội",
        national_id_issued_at: null,
        national_id_issued_place: null,
        worker_id: null,
      },
    ],
  });

  let nextPostMode = "duplicate_error";
  globalThis.fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    if (method === "GET") {
      return Response.json(
        { ok: true, total_count: 1, limit: 50, offset: 0, items: [legacyHold] },
        { status: 200 },
      );
    }
    const body = JSON.parse(String(init.body));
    posts.push({ url: String(url), body });
    if (nextPostMode === "duplicate_error") {
      return Response.json(
        { ok: false, code: "WORKER_IDENTITY_DUPLICATE_CCCD" },
        { status: 409 },
      );
    }
    return Response.json(
      {
        ok: true,
        hold_id: HOLD_ID,
        hold_status: "RESOLVED",
        hold_reason: "LEGACY_IDENTITY_CONFLICT",
        resolution: "RECONCILE_MERGE",
        resolution_note: body.note ?? null,
        resolved_by_user_id: null,
        resolved_at: "2026-12-06T03:45:00.000Z",
        worker_id: WORKER_ID,
        worker_code: "NLD-0000777",
        created_profile: body.profile_mode === "CREATE_NEW",
        attached_entry_ids: body.entry_ids,
        attached_count: body.entry_ids.length,
        aliases_created_count: body.entry_ids.length,
      },
      { status: 200 },
    );
  };

  const handle = mount(WorkerReviewHoldsPanel, { defaultExpanded: true });
  await handle.flush();

  // Summary line uses real counts (never "0 đang ON") and dates in DD/MM/YYYY
  const summaryNode = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `worker-review-hold-summary-${HOLD_ID}`,
  );
  assert.equal(textOf(summaryNode), "2 đợt liên quan · 1 đang làm · 1 đã nghỉ");
  assert.match(textOf(handle.tree), /09\/07\/1992/);
  assert.match(textOf(handle.tree), /07\/09\/2025/);

  // Open Legacy Merge dialog -> defaults to RECONCILE_MERGE, no bare MERGED option
  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`)
    .props.onClick({ currentTarget: null });
  await handle.flush();

  const resSelect = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-resolution-select",
  );
  assert.equal(resSelect.props.value, "RECONCILE_MERGE");
  const optionValues = collectNodes(resSelect)
    .filter((n) => n.type === "option")
    .map((o) => o.props.value);
  assert.deepEqual(optionValues, ["RECONCILE_MERGE", "KEPT_PENDING"]);

  // Both unlinked episodes are pre-checked by default
  const checkA = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `worker-review-hold-merge-entry-${SOURCE_A}`,
  );
  const checkB = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `worker-review-hold-merge-entry-${SOURCE_B}`,
  );
  assert.equal(checkA.props.checked, true);
  assert.equal(checkB.props.checked, true);
  assert.match(textOf(handle.tree), /\(Mã đợt: hrp-2025-000101\)/);
  assert.match(textOf(handle.tree), /\(Mã đợt: hrp-2024-000202\)/);

  // 1-click "Lấy thông tin từ đợt này" on episode A populates verified fields
  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-copy-entry-${SOURCE_A}`)
    .props.onClick();
  await handle.flush();

  const nameInput = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-merge-display-name",
  );
  assert.equal(nameInput.props.value, "Nguyễn Văn Chuẩn");

  // Submitting CREATE_NEW when server returns 409 WORKER_IDENTITY_DUPLICATE_CCCD shows error and keeps form & dialog intact
  collectNodes(handle.tree)
    .find((n) => n.type === "form")
    .props.onSubmit({ preventDefault() {} });
  await handle.flush();

  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body, {
    resolution: "RECONCILE_MERGE",
    entry_ids: [SOURCE_A, SOURCE_B],
    profile_mode: "CREATE_NEW",
    display_name: "Nguyễn Văn Chuẩn",
    date_of_birth: "1992-07-09",
    gender: "MALE",
    phone: "0901234567",
    address: "123 Lê Lợi, Q1",
    national_id_issued_at: "2021-05-10",
    national_id_issued_place: "Cục CSQLHC",
  });

  const errNode = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-error",
  );
  assert.match(textOf(errNode), /Gắn vào hồ sơ gốc đã có/);
  // Form & dialog stayed intact!
  assert.equal(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-hold-merge-display-name",
    ).props.value,
    "Nguyễn Văn Chuẩn",
  );

  // Switch to USE_EXISTING mode, set existing_worker_id, and succeed
  nextPostMode = "ok";
  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === "worker-review-hold-mode-use-existing")
    .props.onChange();
  await handle.flush();

  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === "worker-review-hold-existing-worker-id")
    .props.onChange({ target: { value: WORKER_ID } });
  await handle.flush();

  collectNodes(handle.tree)
    .find((n) => n.type === "form")
    .props.onSubmit({ preventDefault() {} });
  await handle.flush();

  assert.equal(posts.length, 2);
  assert.equal(posts[1].body.profile_mode, "USE_EXISTING");
  assert.equal(posts[1].body.existing_worker_id, WORKER_ID);
  assert.equal(
    notifications.success.at(-1).title,
    "Đã hợp nhất vào NLD-0000777 (gắn 2 đợt, liên kết 0 tài khoản NLĐ).",
  );

  handle.unmount();
});

test("WorkerReviewHoldsPanel partial reconcile feedback, existing_canonical_worker_code 1-click pre-fill, full reconcile account links feedback, and 409 REVIEW_HOLD_LEGACY_UNRESOLVED handling", async () => {
  const posts = [];
  let resolvedCount = 0;
  let holds = [
    makeHold({
      hold_reason: "LEGACY_IDENTITY_CONFLICT",
      worker_id: null,
      worker_code: null,
      worker_display_name: null,
      existing_canonical_worker_id: null,
      existing_canonical_worker_code: null,
      target_entry_id: null,
      target_employee_code: null,
      target_project_id: null,
      target_project_name: null,
      target_intake_confirmation_status: null,
      active_cross_project_on_count: 0,
      source_entry_ids: [SOURCE_A, SOURCE_B],
      source_entries: [
        {
          entry_id: SOURCE_A,
          employee_code: "hrp-2025-000101",
          project_id: "PRJ_A",
          project_name: "Dự án A",
          first_work_date: "2025-09-07",
          latest_status: "ON",
          voided: false,
          display_name: "Nguyễn Văn Chuẩn",
          date_of_birth: "1992-07-09",
          gender: "MALE",
          phone: "0901234567",
          address: "123 Lê Lợi, Q1",
          worker_id: null,
        },
        {
          entry_id: SOURCE_B,
          employee_code: "hrp-2024-000202",
          project_id: "PRJ_B",
          project_name: "Dự án B",
          first_work_date: "2024-03-15",
          latest_status: "OFF",
          voided: false,
          display_name: "Nguyễn Văn Cũ",
          date_of_birth: "1992-07-09",
          gender: "MALE",
          phone: "0909999999",
          address: "Hà Nội",
          worker_id: null,
        },
      ],
    }),
  ];

  let step = 0;
  globalThis.fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    if (method === "GET") {
      return Response.json(
        { ok: true, total_count: holds.length, limit: 50, offset: 0, items: holds },
        { status: 200 },
      );
    }
    const body = JSON.parse(String(init.body));
    posts.push({ url: String(url), body });
    step += 1;
    if (step === 1) {
      // Partial reconcile: only SOURCE_A attached, SOURCE_B stays OPEN with existing_canonical_worker_*
      holds = [
        {
          ...holds[0],
          worker_id: WORKER_ID,
          worker_code: "NLD-0000123",
          worker_display_name: "Nguyễn Văn Chuẩn",
          existing_canonical_worker_id: WORKER_ID,
          existing_canonical_worker_code: "NLD-0000123",
          source_entry_ids: [SOURCE_B],
          source_entries: [holds[0].source_entries[1]],
          resolution_note: "[RECONCILE_PARTIAL]",
        },
      ];
      return Response.json(
        {
          ok: true,
          hold_id: HOLD_ID,
          hold_status: "OPEN",
          hold_reason: "LEGACY_IDENTITY_CONFLICT",
          resolution: "RECONCILE_MERGE",
          resolution_note: "[RECONCILE_PARTIAL]",
          resolved_by_user_id: null,
          resolved_at: null,
          worker_id: WORKER_ID,
          worker_code: "NLD-0000123",
          created_profile: true,
          attached_entry_ids: [SOURCE_A],
          attached_count: 1,
          aliases_created_count: 1,
          remaining_entry_ids: [SOURCE_B],
          remaining_count: 1,
          account_links_created_count: 0,
        },
        { status: 200 },
      );
    }
    // Step 2: Full reconcile of remaining SOURCE_B into existing NLD-0000123
    holds = [];
    return Response.json(
      {
        ok: true,
        hold_id: HOLD_ID,
        hold_status: "RESOLVED",
        hold_reason: "LEGACY_IDENTITY_CONFLICT",
        resolution: "RECONCILE_MERGE",
        resolution_note: "[RECONCILE_MERGE]",
        resolved_by_user_id: null,
        resolved_at: "2026-12-06T04:00:00.000Z",
        worker_id: WORKER_ID,
        worker_code: "NLD-0000123",
        created_profile: false,
        attached_entry_ids: [SOURCE_B],
        attached_count: 1,
        aliases_created_count: 1,
        remaining_entry_ids: [],
        remaining_count: 0,
        account_links_created_count: 2,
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

  // Open dialog and uncheck SOURCE_B -> partial reconcile of SOURCE_A only
  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`)
    .props.onClick({ currentTarget: null });
  await handle.flush();

  // Direct close (RESOLVED/DISMISSED) is absent while unlinked episodes remain
  const resSelect = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-resolution-select",
  );
  assert.deepEqual(
    collectNodes(resSelect)
      .filter((n) => n.type === "option")
      .map((o) => o.props.value),
    ["RECONCILE_MERGE", "KEPT_PENDING"],
  );

  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-merge-entry-${SOURCE_B}`)
    .props.onChange({ target: { checked: false } });
  await handle.flush();

  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-copy-entry-${SOURCE_A}`)
    .props.onClick();
  await handle.flush();

  collectNodes(handle.tree)
    .find((n) => n.type === "form")
    .props.onSubmit({ preventDefault() {} });
  await handle.flush();

  // Partial reconcile feedback & hold remains OPEN with "Đã có hồ sơ gốc NLD-0000123" badge
  assert.equal(
    notifications.success.at(-1).title,
    "Đã gắn 1 đợt vào NLD-0000123. Còn 1 đợt chưa xác minh vẫn giữ mở trong hàng đợi.",
  );
  assert.equal(resolvedCount, 0);
  const cardBadge = collectNodes(handle.tree).find(
    (n) => n.props.dataTestId === `worker-review-hold-existing-canonical-badge-${HOLD_ID}`,
  );
  assert.ok(cardBadge);
  assert.equal(textOf(cardBadge), "Đã có hồ sơ gốc NLD-0000123");

  // Re-open dialog -> pre-filled USE_EXISTING with existing_canonical_worker_id & dialog badge!
  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`)
    .props.onClick({ currentTarget: null });
  await handle.flush();

  const dialogBadge = collectNodes(handle.tree).find(
    (n) => n.props.dataTestId === "worker-review-hold-dialog-existing-canonical-badge",
  );
  assert.ok(dialogBadge);
  assert.equal(textOf(dialogBadge), "Đã có hồ sơ gốc NLD-0000123");
  const useExistingRadio = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-mode-use-existing",
  );
  assert.equal(useExistingRadio.props.checked, true);
  const existingIdInput = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-existing-worker-id",
  );
  assert.equal(existingIdInput.props.value, WORKER_ID);

  // 1-click submit attaches remaining SOURCE_B without clobbering canonical profile fields
  collectNodes(handle.tree)
    .find((n) => n.type === "form")
    .props.onSubmit({ preventDefault() {} });
  await handle.flush();

  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1].body, {
    resolution: "RECONCILE_MERGE",
    entry_ids: [SOURCE_B],
    profile_mode: "USE_EXISTING",
    existing_worker_id: WORKER_ID,
  });
  assert.equal(
    notifications.success.at(-1).title,
    "Đã hợp nhất vào NLD-0000123 (gắn 1 đợt, liên kết 2 tài khoản NLĐ).",
  );
  assert.equal(resolvedCount, 1);

  handle.unmount();
});

test("WorkerReviewHoldsPanel surfaces 409 REVIEW_HOLD_LEGACY_UNRESOLVED cleanly without closing dialog", async () => {
  const LEGACY_UNRESOLVED_MSG =
    "Không thể đóng phiếu khi vẫn còn đợt làm việc chưa gắn hồ sơ gốc (NLD-).";
  const hold = makeHold({
    hold_reason: "LEGACY_IDENTITY_CONFLICT",
    target_entry_id: null,
    source_entry_ids: [],
    source_entries: [],
  });
  globalThis.fetch = async (_url, init) => {
    const method = init?.method ?? "GET";
    if (method === "GET") {
      return Response.json(
        { ok: true, total_count: 1, limit: 50, offset: 0, items: [hold] },
        { status: 200 },
      );
    }
    return Response.json(
      { ok: false, code: "REVIEW_HOLD_LEGACY_UNRESOLVED", message: LEGACY_UNRESOLVED_MSG },
      { status: 409 },
    );
  };

  const handle = mount(WorkerReviewHoldsPanel, { defaultExpanded: true });
  await handle.flush();

  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`)
    .props.onClick({ currentTarget: null });
  await handle.flush();

  // Select RESOLVED (only available because client received empty source_entries) and trigger server 409
  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === "worker-review-hold-resolution-select")
    .props.onChange({ target: { value: "RESOLVED" } });
  await handle.flush();

  collectNodes(handle.tree)
    .find((n) => n.type === "form")
    .props.onSubmit({ preventDefault() {} });
  await handle.flush();

  const errNode = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-error",
  );
  assert.ok(errNode);
  assert.equal(textOf(errNode), LEGACY_UNRESOLVED_MSG);

  handle.unmount();
});

test("WorkerReviewHoldsPanel embeddedInTab renders expanded without toggle button, updates onOpenCountChange live, and fires onAccessDenied on 403", async () => {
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
  let totalCount = 12;
  const openCounts = [];
  let deniedCalls = 0;

  globalThis.fetch = async (_url, init) => {
    const method = init?.method ?? "GET";
    if (method === "GET") {
      return Response.json(
        { ok: true, total_count: totalCount, limit: 50, offset: 0, items: holds },
        { status: 200 },
      );
    }
    totalCount = 11;
    holds = [];
    return Response.json(
      {
        ok: true,
        hold_id: HOLD_ID,
        hold_status: "RESOLVED",
        hold_reason: "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
        resolution: "CONFIRMED_TARGET",
        target_entry_confirmed: true,
      },
      { status: 200 },
    );
  };

  const handle = mount(WorkerReviewHoldsPanel, {
    embeddedInTab: true,
    onOpenCountChange: (count) => openCounts.push(count),
    onAccessDenied: () => {
      deniedCalls += 1;
    },
  });
  await handle.flush();

  const toggleBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-toggle",
  );
  assert.equal(toggleBtn, undefined);
  assert.ok(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-holds-panel",
    ),
  );
  assert.ok(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === `worker-review-hold-item-${HOLD_ID}`,
    ),
  );
  assert.deepEqual(openCounts, [12]);

  // Resolving updates onOpenCountChange live to 11
  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`)
    .props.onClick({ currentTarget: null });
  await handle.flush();
  collectNodes(handle.tree)
    .find((n) => n.type === "form")
    .props.onSubmit({ preventDefault() {} });
  await handle.flush();
  assert.deepEqual(openCounts, [12, 11]);
  assert.equal(deniedCalls, 0);
  handle.unmount();

  // 403 fail-closed triggers onAccessDenied
  globalThis.fetch = async () =>
    Response.json({ ok: false, code: "WORKER_REVIEW_HOLD_ACCESS_DENIED" }, { status: 403 });
  const deniedHandle = mount(WorkerReviewHoldsPanel, {
    embeddedInTab: true,
    onAccessDenied: () => {
      deniedCalls += 1;
    },
  });
  await deniedHandle.flush();
  assert.equal(deniedHandle.tree, null);
  assert.equal(deniedCalls, 1);
  deniedHandle.unmount();
});

test("R3: computeLegacyMergeFieldProposals & projectReviewHoldsListPage pick per-field latest valid values, show source hints, and preserve manual edits on checkbox toggle", async () => {
  const projectedPage = projectReviewHoldsListPage({
    ok: true,
    total_count: 1,
    limit: 50,
    offset: 0,
    items: [
      makeHold({
        hold_reason: "LEGACY_IDENTITY_CONFLICT",
        worker_id: null,
        worker_code: null,
        worker_display_name: null,
        target_entry_id: null,
        target_employee_code: null,
        target_project_id: null,
        target_project_name: null,
        target_intake_confirmation_status: null,
        active_cross_project_on_count: 0,
        proposed_fields: {
          display_name: "Nguyễn Văn A Mới",
          date_of_birth: "1993-04-12",
          gender: "MALE",
          phone: "0908887776",
          address: null,
          national_id_issued_at: "2022-08-15",
          national_id_issued_place: null,
        },
        proposed_field_provenance: {
          display_name: {
            source_entry_id: SOURCE_A,
            source_employee_code: "hrp-2025-000101",
            chosen_at: "2026-12-01T10:00:00.000Z",
            first_work_date: "2025-11-01",
            value: "Nguyễn Văn A Mới",
          },
          date_of_birth: {
            source_entry_id: SOURCE_B,
            source_employee_code: "hrp-2024-000202",
            chosen_at: "2025-01-01T10:00:00.000Z",
            first_work_date: "2024-03-15",
            value: "1993-04-12",
          },
        },
        source_entries: [
          {
            entry_id: SOURCE_A,
            employee_code: "hrp-2025-000101",
            project_id: "PRJ_A",
            project_name: "Dự án A",
            first_work_date: "2025-11-01",
            created_at: "2025-11-01T08:00:00.000Z",
            latest_status: "ON",
            voided: false,
            display_name: "Nguyễn Văn A Mới",
            date_of_birth: "1993-02-31", // invalid calendar date -> skipped
            gender: "MALE",
            phone: "0908887776",
            address: "",
            national_id_issued_at: "2022-08-15",
            national_id_issued_place: null,
            worker_id: null,
            field_candidates: {
              display_name: { value: "Nguyễn Văn A Mới", last_modified_at: "2026-12-01T10:00:00.000Z", selected: true },
              date_of_birth: { value: null, last_modified_at: null, selected: false },
              phone: { value: "0908887776", last_modified_at: "2026-12-01T10:00:00.000Z", selected: true },
            },
          },
          {
            entry_id: SOURCE_B,
            employee_code: "hrp-2024-000202",
            project_id: "PRJ_B",
            project_name: "Dự án B",
            first_work_date: "2024-03-15",
            created_at: "2024-03-15T08:00:00.000Z",
            latest_status: "OFF",
            voided: false,
            display_name: "Nguyễn Văn A Cũ",
            date_of_birth: "12/04/1993",
            gender: "MALE",
            phone: "0901112223",
            address: null,
            national_id_issued_at: null,
            national_id_issued_place: "Cục CSQLHC",
            worker_id: null,
            field_candidates: {
              display_name: { value: "Nguyễn Văn A Cũ", last_modified_at: "2024-03-15T08:00:00.000Z", selected: false },
              date_of_birth: { value: "1993-04-12", last_modified_at: "2025-01-01T10:00:00.000Z", selected: true },
              national_id_issued_place: { value: "Cục CSQLHC", last_modified_at: "2024-03-15T08:00:00.000Z", selected: true },
            },
          },
        ],
      }),
    ],
  });
  assert.ok(projectedPage);
  const hold = projectedPage.items[0];
  assert.equal(hold.proposed_fields?.date_of_birth, "1993-04-12");
  assert.equal(hold.source_entries[0].created_at, "2025-11-01T08:00:00.000Z");
  assert.equal(hold.source_entries[1].field_candidates?.date_of_birth?.selected, true);

  // Per-field proposal picks distinct winning episodes and leaves blank-for-all fields empty
  const proposedBoth = computeLegacyMergeFieldProposals(hold, [SOURCE_A, SOURCE_B]);
  assert.deepEqual(proposedBoth.fields, {
    display_name: "Nguyễn Văn A Mới",
    date_of_birth: "1993-04-12",
    gender: "MALE",
    phone: "0908887776",
    address: "",
    national_id_issued_at: "2022-08-15",
    national_id_issued_place: "Cục CSQLHC",
  });
  assert.equal(proposedBoth.provenance.display_name?.source_employee_code, "hrp-2025-000101");
  assert.equal(proposedBoth.provenance.date_of_birth?.source_employee_code, "hrp-2024-000202");

  // Mount panel, open modal, verify source hints + manual edit preservation across checkbox toggles
  globalThis.fetch = async () =>
    Response.json({ ok: true, total_count: 1, limit: 50, offset: 0, items: [hold] }, { status: 200 });
  const handle = mount(WorkerReviewHoldsPanel, { defaultExpanded: true });
  await handle.flush();

  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${HOLD_ID}`)
    .props.onClick({ currentTarget: null });
  await handle.flush();

  const nameHint = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-merge-source-display_name",
  );
  const dobHint = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-merge-source-date_of_birth",
  );
  assert.equal(textOf(nameHint), "Nguồn: hrp-2025-000101 · 01/11/2025");
  assert.equal(textOf(dobHint), "Nguồn: hrp-2024-000202 · 15/03/2024");

  // User manually edits phone -> unchecking SOURCE_A updates unedited display_name to SOURCE_B, while preserving manual phone!
  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === "worker-review-hold-merge-phone")
    .props.onChange({ target: { value: "0999000111" } });
  await handle.flush();

  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-merge-entry-${SOURCE_A}`)
    .props.onChange({ target: { checked: false } });
  await handle.flush();

  assert.equal(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-hold-merge-display-name",
    ).props.value,
    "Nguyễn Văn A Cũ",
  );
  assert.equal(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-hold-merge-phone",
    ).props.value,
    "0999000111",
  );
  handle.unmount();
});

test("WorkerReviewHoldsPanel Auto-Merge dialog: preview across queue, error retry, confirm -> inline result summary, onOpenCountChange, onResolved, and 403 isolation", async () => {
  const requests = [];
  const openCounts = [];
  let resolvedCalls = 0;
  let deniedCalls = 0;
  let previewAttempt = 0;

  let holds = [
    makeHold({
      hold_id: HOLD_ID,
      hold_reason: "LEGACY_IDENTITY_CONFLICT",
      target_entry_id: null,
      source_entries: [],
    }),
    makeHold({
      hold_id: "11111111-1111-4111-8111-000000000009",
      hold_reason: "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
    }),
  ];
  let totalCount = 2;

  const previewDto = {
    ok: true,
    dry_run: true,
    total_open_legacy_holds: 3,
    transfer_holds_untouched_count: 1,
    eligible_count: 1,
    needs_manual_count: 2,
    merged_count: 0,
    created_profiles_count: 0,
    reused_profiles_count: 0,
    attached_entries_count: 0,
    account_links_created_count: 0,
    skipped_count: 2,
    remaining_open_holds_count: 4,
    remaining_by_reason: {
      LEGACY_IDENTITY_CONFLICT: 2,
      LEGACY_MISSING_DOB: 1,
      AMBIGUOUS_MULTI_SOURCE_TRANSFER: 1,
    },
    eligible_items: [
      {
        hold_id: HOLD_ID,
        hold_reason: "LEGACY_IDENTITY_CONFLICT",
        cccd_masked: "001******890",
        cccd_ref: "CCCD#12345678",
        profile_mode: "CREATE_NEW",
        existing_worker_id: null,
        existing_worker_code: null,
        unlinked_entry_count: 2,
        active_entry_count: 2,
      },
    ],
    merged_items: [],
    skipped_items: [
      {
        hold_id: "11111111-1111-4111-8111-000000000002",
        hold_reason: "LEGACY_IDENTITY_CONFLICT",
        cccd_masked: "001******111",
        cccd_ref: "CCCD#aaaaaaaa",
        reason: "ACCOUNT_LINK_CONFLICT",
        acct_reason: "ACCOUNT_HAS_OTHER_PROFILE_VERIFIED_LINK",
      },
      {
        hold_id: "11111111-1111-4111-8111-000000000003",
        hold_reason: "LEGACY_MISSING_DOB",
        cccd_masked: "001******222",
        cccd_ref: "CCCD#bbbbbbbb",
        reason: "MISSING_DISPLAY_NAME",
        acct_reason: null,
      },
    ],
  };

  const executeDto = {
    ok: true,
    dry_run: false,
    total_open_legacy_holds: 3,
    transfer_holds_untouched_count: 1,
    eligible_count: 1,
    needs_manual_count: 2,
    merged_count: 1,
    created_profiles_count: 1,
    reused_profiles_count: 0,
    attached_entries_count: 2,
    account_links_created_count: 1,
    skipped_count: 2,
    remaining_open_holds_count: 3,
    remaining_by_reason: {
      LEGACY_IDENTITY_CONFLICT: 1,
      LEGACY_MISSING_DOB: 1,
      AMBIGUOUS_MULTI_SOURCE_TRANSFER: 1,
    },
    eligible_items: previewDto.eligible_items,
    merged_items: [
      {
        hold_id: HOLD_ID,
        hold_reason: "LEGACY_IDENTITY_CONFLICT",
        cccd_masked: "001******890",
        cccd_ref: "CCCD#12345678",
        profile_mode: "CREATE_NEW",
        created_profile: true,
        worker_id: WORKER_ID,
        worker_code: "NLD-0000123",
        attached_count: 2,
        aliases_created_count: 2,
        account_links_created_count: 1,
      },
    ],
    skipped_items: previewDto.skipped_items,
  };

  globalThis.fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ url: String(url), method, body });
    if (String(url).endsWith("/auto-merge")) {
      if (method === "GET") {
        previewAttempt += 1;
        if (previewAttempt === 1) {
          return Response.json({ ok: false, code: "WORKER_IDENTITY_SERVICE_UNAVAILABLE" }, { status: 503 });
        }
        return Response.json(previewDto, { status: 200 });
      }
      holds = [holds[1]];
      totalCount = 3;
      return Response.json(executeDto, { status: 200 });
    }
    return Response.json(
      { ok: true, total_count: totalCount, limit: 50, offset: 0, items: holds },
      { status: 200 },
    );
  };

  const handle = mount(WorkerReviewHoldsPanel, {
    embeddedInTab: true,
    onOpenCountChange: (count) => openCounts.push(count),
    onResolved: () => {
      resolvedCalls += 1;
    },
    onAccessDenied: () => {
      deniedCalls += 1;
    },
  });
  await handle.flush();

  const autoMergeBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-auto-merge-btn",
  );
  assert.ok(autoMergeBtn);
  assert.equal(textOf(autoMergeBtn), "Hợp nhất tự động");

  // Open dialog -> first preview fails -> retry button succeeds
  autoMergeBtn.props.onClick({ currentTarget: null });
  await handle.flush();

  const dialog = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-auto-merge-dialog",
  );
  assert.ok(dialog);
  assert.match(textOf(dialog), /Không tải được bản xem trước hợp nhất tự động\./);

  const retryBtn = collectNodes(dialog).find(
    (n) => n.type === "button" && textOf(n) === "Thử lại",
  );
  assert.ok(retryBtn);
  retryBtn.props.onClick();
  await handle.flush();

  const previewNode = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-auto-merge-preview",
  );
  assert.ok(previewNode);
  const previewText = textOf(previewNode);
  assert.match(previewText, /1 cụm đủ điều kiện tự động hợp nhất/);
  assert.match(previewText, /2 cụm còn cần xác minh thủ công/);
  assert.match(previewText, /Xung đột tài khoản Cổng NLĐ/);
  assert.match(previewText, /Thiếu họ tên để tạo hồ sơ NLĐ/);
  assert.match(previewText, /1 phiếu chuyển dự án vẫn giữ nguyên luồng xác nhận/);

  const confirmBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-auto-merge-confirm",
  );
  assert.equal(confirmBtn.props.disabled, false);

  // Enter optional note & confirm
  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === "worker-review-holds-auto-merge-note")
    .props.onChange({ target: { value: "  Chạy gộp tự động R4  " } });
  await handle.flush();

  const autoMergeForm = collectNodes(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-holds-auto-merge-dialog",
    ),
  ).find((n) => n.type === "form");
  autoMergeForm.props.onSubmit({ preventDefault() {} });
  await handle.flush();

  const postReq = requests.find(
    (r) => r.method === "POST" && r.url.endsWith("/auto-merge"),
  );
  assert.ok(postReq);
  assert.deepEqual(postReq.body, { note: "Chạy gộp tự động R4" });

  // Inline result summary banner + toast + list reload + onOpenCountChange(3) + onResolved()
  const resultBanner = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-auto-merge-result",
  );
  assert.ok(resultBanner);
  const resultText = textOf(resultBanner);
  assert.match(resultText, /Đã hợp nhất tự động 1 cụm hồ sơ cũ/);
  assert.match(resultText, /Còn 3 phiếu đang chờ xử lý/);
  assert.match(resultText, /2 cụm hồ sơ cũ cần xác minh thủ công/);
  assert.match(notifications.success.at(-1).title, /Đã hợp nhất tự động 1 cụm hồ sơ cũ/);
  assert.equal(openCounts.at(-1), 3);
  assert.equal(resolvedCalls, 1);
  assert.equal(deniedCalls, 0);
  handle.unmount();

  // Disabled confirm when eligible_count === 0
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/auto-merge")) {
      return Response.json(
        {
          ...previewDto,
          eligible_count: 0,
          eligible_items: [],
        },
        { status: 200 },
      );
    }
    return Response.json(
      { ok: true, total_count: 2, limit: 50, offset: 0, items: [holds[0]] },
      { status: 200 },
    );
  };
  const zeroHandle = mount(WorkerReviewHoldsPanel, { embeddedInTab: true });
  await zeroHandle.flush();
  collectNodes(zeroHandle.tree)
    .find((n) => n.props["data-testid"] === "worker-review-holds-auto-merge-btn")
    .props.onClick({ currentTarget: null });
  await zeroHandle.flush();
  assert.equal(
    collectNodes(zeroHandle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-holds-auto-merge-confirm",
    ).props.disabled,
    true,
  );
  zeroHandle.unmount();

  // Unauthorized on auto-merge preview (403) hides panel and fires onAccessDenied
  let hiddenDeniedCalls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/auto-merge")) {
      return Response.json({ ok: false, code: "WORKER_REVIEW_HOLD_ACCESS_DENIED" }, { status: 403 });
    }
    return Response.json(
      { ok: true, total_count: 1, limit: 50, offset: 0, items: [holds[0]] },
      { status: 200 },
    );
  };
  const deniedPreviewHandle = mount(WorkerReviewHoldsPanel, {
    embeddedInTab: true,
    onAccessDenied: () => {
      hiddenDeniedCalls += 1;
    },
  });
  await deniedPreviewHandle.flush();
  collectNodes(deniedPreviewHandle.tree)
    .find((n) => n.props["data-testid"] === "worker-review-holds-auto-merge-btn")
    .props.onClick({ currentTarget: null });
  await deniedPreviewHandle.flush();
  assert.equal(deniedPreviewHandle.tree, null);
  assert.equal(hiddenDeniedCalls, 1);
  deniedPreviewHandle.unmount();

  const reviewHoldsSource = readFileSync(
    new URL("./worker-review-holds-panel.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(reviewHoldsSource, /Mã đợt cũ/);
});

test("PR #133: classifyReviewHoldSituation, quick-guide, situation filter chips, clean transfer cards, and auto-resolved actor label", async () => {
  const readySit = classifyReviewHoldSituation(
    makeHold({
      can_confirm_target_now: true,
      active_cross_project_on_count: 0,
      source_entries: [
        {
          entry_id: SOURCE_B,
          employee_code: "hrp-2026-000202",
          project_id: "PRJ_B",
          project_name: "Dự án B",
          first_work_date: "2026-11-15",
          leave_date: "2026-12-18",
          latest_status: "OFF",
          voided: false,
        },
      ],
    }),
  );
  assert.equal(readySit.key, "READY_TO_CONFIRM");
  assert.equal(readySit.primaryActionLabel, "Xác nhận tiếp nhận ngay");

  const singleActiveHold = makeHold({
    hold_id: "11111111-1111-4111-8111-000000000102",
    target_project_name: "Actro Vina",
    target_first_work_date: "2026-12-17",
    target_created_by_display_name: "Nguyễn Quang Hải",
    active_cross_project_on_count: 1,
    can_confirm_target_now: false,
    source_entries: [
      {
        entry_id: SOURCE_A,
        employee_code: "hrp-2026-005290",
        project_id: "PRJ_VITALINK",
        project_name: "Vitalink Việt Nam",
        first_work_date: "2026-12-16",
        created_by_display_name: "Hoàng Văn Khánh",
        latest_status: "ON",
        voided: false,
        display_name: "Hoàng Thị In",
        phone: "0347439644",
      },
      {
        entry_id: SOURCE_B,
        employee_code: "hrp-2026-002280",
        project_id: "PRJ_COMPAL",
        project_name: "Compal (Việt Nam)",
        first_work_date: "2026-09-12",
        leave_date: "2026-10-27",
        latest_status: "OFF",
        voided: false,
      },
    ],
  });
  const singleSit = classifyReviewHoldSituation(singleActiveHold);
  assert.equal(singleSit.key, "SINGLE_ACTIVE_SOURCE");
  assert.equal(singleSit.primaryActionLabel, "Xử lý chuyển dự án");
  assert.equal(formatReviewHoldSourcesSummary(singleActiveHold), "Còn 1 dự án cũ đang làm");

  const remindedSit = classifyReviewHoldSituation({
    ...singleActiveHold,
    target_transfer_source_entry_id: SOURCE_A,
    updated_at: "2026-12-20T15:00:00.000Z",
  });
  assert.equal(remindedSit.key, "REMINDED_WAITING_OFF");
  assert.equal(remindedSit.badgeLabel, "Đã nhắc QLDA — chờ nghỉ");
  assert.match(remindedSit.guidanceText, /Cho nghỉ ngay/);

  assert.equal(
    computeDefaultTransferOffboardDate(
      {
        target_first_work_date: "2026-12-18",
        source_entries: [
          {
            entry_id: SOURCE_A,
            employee_code: null,
            project_id: "PRJ_A",
            project_name: "Vitalink",
            first_work_date: "2026-12-11",
            intake_confirmation_status: "PENDING",
            latest_status: "ON",
            voided: false,
          },
          {
            entry_id: SOURCE_B,
            employee_code: null,
            project_id: "PRJ_B",
            project_name: "Vina Union",
            first_work_date: "2026-12-05",
            intake_confirmation_status: "CONFIRMED",
            latest_status: "ON",
            voided: false,
          },
        ],
      },
      { entry_id: SOURCE_B, first_work_date: "2026-12-05" },
      "2026-12-20",
    ),
    "2026-12-11",
    "Default offboard date must clamp to earliest subsequent PENDING entry so DB trigger never rejects",
  );

  const multiHold = makeHold({
    hold_id: "11111111-1111-4111-8111-000000000103",
    active_cross_project_on_count: 2,
    other_open_holds_for_worker_count: 1,
    can_confirm_target_now: false,
    source_entries: [
      {
        entry_id: SOURCE_A,
        employee_code: "hrp-2026-005056",
        project_id: "PRJ_A",
        project_name: "Vitalink",
        first_work_date: "2026-12-11",
        intake_confirmation_status: "PENDING",
        latest_status: "ON",
        voided: false,
      },
      {
        entry_id: SOURCE_B,
        employee_code: "hrp-2026-004770",
        project_id: "PRJ_B",
        project_name: "Vina Union",
        first_work_date: "2026-12-05",
        intake_confirmation_status: "CONFIRMED",
        latest_status: "ON",
        voided: false,
      },
      {
        entry_id: SOURCE_VOIDED,
        employee_code: "hrp-2026-001051",
        project_id: "PRJ_AAC",
        project_name: "AAC Technologies",
        first_work_date: "2026-09-24",
        leave_date: "2026-12-18",
        latest_status: "OFF",
        voided: false,
      },
    ],
  });
  const multiSit = classifyReviewHoldSituation(multiHold);
  assert.equal(multiSit.key, "MULTI_ACTIVE_SOURCES");
  assert.match(multiSit.guidanceText, /Hủy đợt chờ/);
  assert.equal(
    formatReviewHoldSourcesSummary(multiHold),
    "1 dự án cũ đang làm · 1 đợt chờ xác nhận khác",
  );

  assert.equal(isAutoResolvedNote("[AUTO_CONFIRMED_ALL_SOURCES_OFF] Tự động"), true);
  assert.equal(isAutoResolvedNote("Ghi chú thường"), false);

  // Mount panel with 2 distinct open situations -> filter chips appear, OFF projects & personal-info noise are hidden on transfer cards
  globalThis.fetch = async (url) => {
    if (String(url).includes("status=RESOLVED")) {
      return Response.json(
        {
          ok: true,
          total_count: 1,
          limit: 50,
          offset: 0,
          items: [
            makeHold({
              hold_status: "RESOLVED",
              resolved_by_user_id: null,
              resolved_by_display_name: null,
              resolved_at: "2026-12-20T12:00:00.000Z",
              resolution_note: "[AUTO_CONFIRMED_ALL_SOURCES_OFF] Tự động xác nhận tiếp nhận vì toàn bộ đợt cũ đã báo nghỉ.",
            }),
          ],
        },
        { status: 200 },
      );
    }
    return Response.json(
      { ok: true, total_count: 2, limit: 50, offset: 0, items: [singleActiveHold, multiHold] },
      { status: 200 },
    );
  };

  const handle = mount(WorkerReviewHoldsPanel, { embeddedInTab: true });
  await handle.flush();

  const guide = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-quick-guide",
  );
  assert.ok(guide, "Collapsible quick-guide details must render");

  const filterBar = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-situation-filters",
  );
  assert.ok(filterBar, "Situation filter chips must render when >=2 distinct open situations exist");

  // Transfer card hides redundant personal info (SĐT / Ngày sinh) AND already-OFF projects (Compal / AAC)
  const singleCard = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `worker-review-hold-item-${singleActiveHold.hold_id}`,
  );
  assert.ok(singleCard);
  const singleText = textOf(singleCard);
  assert.doesNotMatch(singleText, /0347439644/);
  assert.doesNotMatch(singleText, /Compal/);
  assert.match(singleText, /Người nhập: Hoàng Văn Khánh/);

  const multiCard = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `worker-review-hold-item-${multiHold.hold_id}`,
  );
  assert.ok(multiCard);
  assert.doesNotMatch(textOf(multiCard), /AAC Technologies/);
  assert.match(textOf(multiCard), /Đợt chờ khác.*Chờ xác nhận/);

  // Opening multiHold dialog: 1 confirmed active Vina Union (SOURCE_B) -> auto-selected (no redundant 1-item select!),
  // PENDING Vitalink (SOURCE_A) shows "Mở đợt chờ" link, NO 3-option select, NO note textarea!
  collectNodes(handle.tree)
    .find((n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${multiHold.hold_id}`)
    .props.onClick({ currentTarget: null });
  await handle.flush();
  assert.equal(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-hold-source-select",
    ),
    undefined,
    "Only 1 confirmed active source (Vina Union) -> no redundant dropdown needed",
  );
  assert.equal(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-hold-resolution-select",
    ),
    undefined,
  );
  assert.equal(
    collectNodes(handle.tree).find(
      (n) => n.props["data-testid"] === "worker-review-hold-note",
    ),
    undefined,
  );
  const dialogNode = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-resolve-dialog",
  );
  assert.match(textOf(dialogNode), /Vina Union/);
  assert.match(textOf(dialogNode), /Mở đợt chờ/);
  assert.match(textOf(dialogNode), /Gửi nhắc QLDA báo nghỉ/);

  // Multi-hold badge renders on multiHold
  const multiBadge = collectNodes(handle.tree).find(
    (n) => n.props.dataTestId === `worker-review-hold-multi-hold-badge-${multiHold.hold_id}`,
  );
  assert.ok(multiBadge);
  assert.match(textOf(multiBadge), /\+1 phiếu khác cùng NLĐ/);

  // Clicking SINGLE_ACTIVE_SOURCE chip filters down to 1 card
  const singleChip = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-situation-chip-SINGLE_ACTIVE_SOURCE",
  );
  singleChip.props.onClick();
  await handle.flush();
  const visibleCards = collectNodes(handle.tree).filter(
    (n) => typeof n.props["data-testid"] === "string" && n.props["data-testid"].startsWith("worker-review-hold-item-"),
  );
  assert.equal(visibleCards.length, 1);
  assert.equal(visibleCards[0].props["data-testid"], `worker-review-hold-item-${singleActiveHold.hold_id}`);

  // Switching to RESOLVED shows "Hệ thống tự động xử lý" for auto-resolved holds
  const statusSelect = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-holds-status-filter",
  );
  statusSelect.props.onChange({ target: { value: "RESOLVED" } });
  await handle.flush();
  assert.match(textOf(handle.tree), /Người xử lý: Hệ thống tự động xử lý/);

  handle.unmount();
});

test("PR #133 BoD direct actions: inline Cho nghỉ ngay calls privileged-edit and Hủy đợt chờ calls cancel-pending", async () => {
  const SUB_PENDING = "99999999-9999-4999-8999-999999999999";
  const bodHold = makeHold({
    hold_id: "11111111-1111-4111-8111-000000000201",
    target_submission_id: "77777777-7777-4777-8777-777777777777",
    target_project_name: "Solum Vina",
    target_first_work_date: "2026-12-18",
    target_transfer_source_entry_id: SOURCE_B,
    active_cross_project_on_count: 2,
    can_confirm_target_now: false,
    source_entries: [
      {
        entry_id: SOURCE_A,
        entry_version: 2,
        submission_id: SUB_PENDING,
        employee_code: "hrp-2026-005056",
        project_id: "PRJ_A",
        project_name: "Vitalink Việt Nam",
        first_work_date: "2026-12-11",
        intake_confirmation_status: "PENDING",
        latest_status: "ON",
        voided: false,
      },
      {
        entry_id: SOURCE_B,
        entry_version: 3,
        submission_id: "88888888-8888-4888-8888-888888888888",
        employee_code: "hrp-2026-004770",
        project_id: "PRJ_B",
        project_name: "Vina Union",
        first_work_date: "2026-12-05",
        intake_confirmation_status: "CONFIRMED",
        latest_status: "ON",
        voided: false,
      },
    ],
  });

  const calls = [];
  let offboarded = false;
  let cancelledPending = false;
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    calls.push({ url: href, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
    if (href.includes(`/api/direct-entry/entries/${SOURCE_B}/privileged-edit`)) {
      offboarded = true;
      return Response.json({ ok: true, entry_id: SOURCE_B, entry_version: 4 }, { status: 200 });
    }
    if (href.includes(`/api/direct-entry/intake-batches/${SUB_PENDING}/cancel-pending`)) {
      cancelledPending = true;
      return Response.json({ ok: true, cancelled_count: 1 }, { status: 200 });
    }
    if (offboarded && cancelledPending) {
      return Response.json({ ok: true, total_count: 0, limit: 50, offset: 0, items: [] }, { status: 200 });
    }
    const nextItem = offboarded
      ? {
          ...bodHold,
          active_cross_project_on_count: 1,
          source_entries: [bodHold.source_entries[0]],
        }
      : bodHold;
    return Response.json({ ok: true, total_count: 1, limit: 50, offset: 0, items: [nextItem] }, { status: 200 });
  };

  const handle = mount(WorkerReviewHoldsPanel, { embeddedInTab: true });
  await handle.flush();

  // Card itself explicitly displays BOTH old active project row AND highlighted new target project row!
  const targetCardRow = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `worker-review-hold-target-row-${bodHold.hold_id}`,
  );
  assert.ok(targetCardRow, "Transfer card must render dedicated highlighted Dự án mới row");
  assert.match(textOf(targetCardRow), /Dự án mới.*Solum Vina.*Chờ xác nhận/);

  // Open dialog -> footer shows "Gửi nhắc lại QLDA" and target box includes "Hủy đợt mới này"
  const openBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `worker-review-hold-resolve-btn-${bodHold.hold_id}`,
  );
  openBtn.props.onClick({ currentTarget: null });
  await handle.flush();

  const cancelTargetBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-cancel-target-btn",
  );
  assert.ok(cancelTargetBtn, "Dialog target box must offer Hủy đợt mới này button for BoD");

  const submitBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-submit",
  );
  assert.equal(textOf(submitBtn), "Gửi nhắc lại QLDA");

  // 1) Click inline "Cho nghỉ ngay" on Vina Union -> confirm -> calls privileged-edit with expected_entry_version=3
  const offBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `worker-review-hold-offboard-source-${SOURCE_B}`,
  );
  assert.ok(offBtn, "BoD direct Cho nghỉ ngay button must render on confirmed active source");
  offBtn.props.onClick();
  await handle.flush();

  const confirmOffBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-offboard-confirm-btn",
  );
  assert.ok(confirmOffBtn);
  await confirmOffBtn.props.onClick();
  await handle.flush();

  const privCall = calls.find((c) => c.url.includes(`/entries/${SOURCE_B}/privileged-edit`));
  assert.ok(privCall, "Must POST privileged-edit to offboard Vina Union directly");
  assert.equal(privCall.body.expected_entry_version, 3);
  assert.equal(privCall.body.patch.employment_status.status, "OFF");
  assert.equal(privCall.body.patch.employment_status.effective_date, "2026-12-11");

  // 2) Dialog remains open on refreshed hold -> click inline "Hủy đợt chờ" on Vitalink -> calls cancel-pending -> auto-closes!
  const cancelBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `worker-review-hold-cancel-pending-${SOURCE_A}`,
  );
  assert.ok(cancelBtn, "Direct Hủy đợt chờ button must render on pending source");
  cancelBtn.props.onClick();
  await handle.flush();

  const confirmCancelBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "worker-review-hold-cancel-pending-confirm-btn",
  );
  assert.ok(confirmCancelBtn);
  await confirmCancelBtn.props.onClick();
  await handle.flush();

  const cancelCall = calls.find((c) => c.url.includes(`/intake-batches/${SUB_PENDING}/cancel-pending`));
  assert.ok(cancelCall, "Must POST cancel-pending for Vitalink");
  assert.equal(cancelCall.body.entry_id, SOURCE_A);

  // Deduplicating sibling OPEN transfer holds for same worker collapses 2 cards -> 1 card when sibling target is in primary source_entries
  const siblingHold = makeHold({
    hold_id: "11111111-1111-4111-8111-000000000202",
    worker_id: bodHold.worker_id,
    target_entry_id: SOURCE_A,
    target_project_name: "Vitalink Việt Nam",
    other_open_holds_for_worker_count: 1,
    source_entries: [
      { ...bodHold.source_entries[1] },
      {
        entry_id: bodHold.target_entry_id,
        employee_code: bodHold.target_employee_code,
        project_id: bodHold.target_project_id,
        project_name: bodHold.target_project_name,
        first_work_date: bodHold.target_first_work_date,
        intake_confirmation_status: "PENDING",
        latest_status: "ON",
        voided: false,
      },
    ],
  });
  const deduped = dedupeOpenWorkerTransferHolds([bodHold, siblingHold]);
  assert.equal(deduped.items.length, 1, "Same worker with 2 open transfer holds must render as 1 card");
  assert.equal(deduped.items[0].hold_id, bodHold.hold_id);
  assert.equal(deduped.mergedSiblingCountByHoldId.get(bodHold.hold_id), 1);

  handle.unmount();
});
