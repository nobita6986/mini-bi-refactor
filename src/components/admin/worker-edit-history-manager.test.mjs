import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import path from "node:path";
import { after, test } from "node:test";
import ts from "typescript";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const originalModuleLoad = Module._load;
const originalTsExt = Module._extensions[".ts"];
const originalTsxExt = Module._extensions[".tsx"];
const originalFetch = globalThis.fetch;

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
  useMemo(factory, deps) {
    const instance = activeHookInstance;
    const index = instance.cursor++;
    const slot = instance.slots[index];
    if (!slot || deps === undefined || !equalDeps(slot.deps, deps)) {
      const value = factory();
      instance.slots[index] = { deps, value };
      return value;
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

function stubComponent(name) {
  const fn = () => null;
  Object.defineProperty(fn, "name", { value: name });
  fn.__isStub = true;
  return fn;
}

const uiProxy = new Proxy(
  {},
  {
    get(_, prop) {
      if (prop === "__esModule") return true;
      if (typeof prop === "string" && prop.startsWith("DATA_TABLE_")) return prop;
      return stubComponent(String(prop));
    },
  },
);

function installHarness() {
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "react") return reactShim;
    if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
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
  WorkerEditHistoryManager,
  formatProfileEditChannelLabel,
} = Module.createRequire(path.join(repoRoot, "package.json"))(
  "./src/components/admin/worker-edit-history-manager.tsx",
);
const {
  formatFieldLabel,
  formatSnapshotFieldValue,
} = Module.createRequire(path.join(repoRoot, "package.json"))(
  "./src/lib/admin/worker-edit-history-display.ts",
);

const activeMounts = new Set();
function mount(Component) {
  const instance = {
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
      instance.tree = Component();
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

function collectText(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(" ");
  if (typeof node === "object" && "type" in node) {
    if (typeof node.type === "function" && !node.type.__isStub) {
      return collectText(node.type(node.props ?? {}));
    }
    return [node.props?.title, node.props?.description, node.props?.children]
      .filter((v) => v !== undefined && v !== null)
      .map(collectText)
      .join(" ");
  }
  return "";
}

after(() => {
  for (const handle of [...activeMounts]) handle.unmount();
  Module._load = originalModuleLoad;
  Module._extensions[".ts"] = originalTsExt;
  Module._extensions[".tsx"] = originalTsxExt;
  globalThis.fetch = originalFetch;
});

test("formatProfileEditChannelLabel translates root profile edit channels to Vietnamese", () => {
  assert.equal(formatProfileEditChannelLabel("INTAKE_UPDATE"), "Cập nhật thông tin cá nhân");
  assert.equal(formatProfileEditChannelLabel("PRIVILEGED_EDIT"), "Sửa thông tin NLĐ (đặc quyền)");
  assert.equal(formatProfileEditChannelLabel("ADMIN_CCCD_CORRECT"), "Sửa số CCCD (đặc quyền)");
  assert.equal(formatProfileEditChannelLabel("CREATE"), "Tạo hồ sơ gốc");
  assert.equal(formatProfileEditChannelLabel("INTAKE_CREATE"), "Tạo hồ sơ gốc");
  assert.equal(formatProfileEditChannelLabel("LEGACY_EDIT"), "Cập nhật hồ sơ (kênh cũ)");
  assert.equal(formatProfileEditChannelLabel("BACKFILL"), "Đồng bộ dữ liệu lịch sử");
  assert.equal(formatProfileEditChannelLabel("BACKFILL_APPLY"), "Đồng bộ dữ liệu lịch sử");
  assert.equal(formatProfileEditChannelLabel("RECONCILE_MERGE"), "Hợp nhất đối chiếu hồ sơ");
  assert.equal(formatProfileEditChannelLabel("MAPPING_CORRECTION"), "Điều chỉnh liên kết hồ sơ");
});

test("formatFieldLabel and formatSnapshotFieldValue translate national_id_normalized, national_id_kind and identity_status", () => {
  assert.equal(formatFieldLabel("national_id_normalized"), "CCCD");
  assert.equal(formatFieldLabel("national_id_kind"), "Loại giấy tờ");
  assert.equal(formatFieldLabel("worker_code"), "Mã NLĐ");
  assert.equal(formatFieldLabel("identity_status"), "Trạng thái định danh");
  assert.equal(formatSnapshotFieldValue("national_id_kind", "CCCD_12"), "CCCD 12 số");
  assert.equal(formatSnapshotFieldValue("national_id_kind", "CMND_9"), "CMND 9 số");
  assert.equal(formatSnapshotFieldValue("identity_status", "VERIFIED"), "Đã xác minh");
  assert.equal(formatSnapshotFieldValue("identity_status", "PENDING_VERIFICATION"), "Chờ xác minh");
  assert.equal(
    formatSnapshotFieldValue("identity_status", "LEGACY_UNVERIFIED"),
    "Chưa xác minh (dữ liệu cũ)",
  );
});

test("WorkerEditHistoryManager supports standalone NLD-xxxxxxx lookup and renders profile_revisions with before/after fields", async () => {
  const fetchedUrls = [];
  const WORKER_ID = "11111111-1111-4111-8111-111111111111";
  const REV_1 = "22222222-2222-4222-8222-222222222222";
  const REV_2 = "33333333-3333-4333-8333-333333333333";
  const ACTOR_ID = "44444444-4444-4444-8444-444444444444";

  globalThis.fetch = async (url) => {
    const urlStr = String(url);
    fetchedUrls.push(urlStr);
    if (urlStr.startsWith("/api/direct-entry/catalog")) {
      return Response.json({ ok: true, projects: [], recruiters: [], banks: [] }, { status: 200 });
    }
    if (urlStr.startsWith("/api/admin/worker-edit-history?")) {
      return Response.json(
        {
          ok: true,
          data: {
            rows: [],
            has_more: false,
            next_cursor: null,
            profile_revisions: [
              {
                revision_id: REV_1,
                worker_id: WORKER_ID,
                worker_code: "NLD-0000123",
                revision_no: 2,
                edit_channel: "INTAKE_UPDATE",
                reason: null,
                changed_fields: ["phone"],
                before_snapshot: { phone: "0901111111" },
                after_snapshot: { phone: "0902222222" },
                actor_app_user_id: ACTOR_ID,
                actor_display_name: "Nhân sự A",
                created_at: "2026-12-06T01:00:00.000Z",
              },
              {
                revision_id: REV_2,
                worker_id: WORKER_ID,
                worker_code: "NLD-0000123",
                revision_no: 3,
                edit_channel: "PRIVILEGED_EDIT",
                reason: "Sửa sai số CCCD theo bản gốc",
                changed_fields: ["national_id"],
                before_snapshot: { national_id: "001234567890" },
                after_snapshot: { national_id: "001234567899" },
                actor_app_user_id: ACTOR_ID,
                actor_display_name: "Admin X",
                created_at: "2026-12-06T02:00:00.000Z",
              },
            ],
          },
        },
        { status: 200 },
      );
    }
    return Response.json({ ok: false, code: "NOT_FOUND" }, { status: 404 });
  };

  const handle = mount(WorkerEditHistoryManager);
  await handle.flush();

  // Clear both dates and search standalone by NLD-0000123
  const dateInputs = collectNodes(handle.tree).filter((n) => n.type === "input" && n.props.type === "date");
  assert.equal(dateInputs.length, 2);
  dateInputs[0].props.onChange({ target: { value: "" } });
  dateInputs[1].props.onChange({ target: { value: "" } });
  const codeInput = collectNodes(handle.tree).find(
    (n) => n.type === "input" && n.props.id === "worker-edit-history-employee-code",
  );
  assert.ok(codeInput);
  codeInput.props.onChange({ target: { value: "NLD-0000123" } });
  await handle.flush();

  const form = collectNodes(handle.tree).find((n) => n.type === "form");
  form.props.onSubmit({ preventDefault() {} });
  await handle.flush();

  const historyUrl = fetchedUrls.find((u) => u.startsWith("/api/admin/worker-edit-history?"));
  assert.ok(historyUrl);
  const parsedParams = new URL(`https://app.example${historyUrl}`).searchParams;
  assert.equal(parsedParams.get("employee_code"), "NLD-0000123");
  assert.equal(parsedParams.get("from_date"), null);
  assert.equal(parsedParams.get("to_date"), null);

  const text = collectText(handle.tree);
  assert.match(text, /Lịch sử chỉnh sửa hồ sơ gốc NLĐ/);
  assert.match(text, /NLD-0000123/);
  assert.match(text, /Lần #2/);
  assert.match(text, /Lần #3/);
  assert.match(text, /Cập nhật thông tin cá nhân/);
  assert.match(text, /Sửa thông tin NLĐ \(đặc quyền\)/);
  assert.match(text, /Nhân sự A/);
  assert.match(text, /Admin X/);
  assert.match(text, /Sửa sai số CCCD theo bản gốc/);
  assert.match(text, /0901111111/);
  assert.match(text, /0902222222/);
  assert.match(text, /001234567890/);
  assert.match(text, /001234567899/);

  // No raw enum leaks
  assert.doesNotMatch(text, /INTAKE_UPDATE|PRIVILEGED_EDIT|revision/i);
  assert.doesNotMatch(text, /\bAudit\b|\bhrp\b/);

  handle.unmount();
});

test("WorkerEditHistoryManager renders SQL national_id_normalized, national_id_kind, ADMIN_CCCD_CORRECT and empty-changed_fields CREATE fallback without raw enums", async () => {
  const WORKER_ID = "11111111-1111-4111-8111-111111111111";
  const REV_CREATE = "55555555-5555-4555-8555-555555555555";
  const REV_CCCD = "66666666-6666-4666-8666-666666666666";
  const ACTOR_ID = "44444444-4444-4444-8444-444444444444";

  globalThis.fetch = async (url) => {
    const urlStr = String(url);
    if (urlStr.startsWith("/api/direct-entry/catalog")) {
      return Response.json({ ok: true, projects: [], recruiters: [], banks: [] }, { status: 200 });
    }
    if (urlStr.startsWith("/api/admin/worker-edit-history?")) {
      return Response.json(
        {
          ok: true,
          data: {
            rows: [],
            has_more: false,
            next_cursor: null,
            profile_revisions: [
              {
                revision_id: REV_CCCD,
                worker_id: WORKER_ID,
                worker_code: "NLD-0000456",
                revision_no: 2,
                edit_channel: "ADMIN_CCCD_CORRECT",
                reason: "Chuyển từ CMND 9 số sang CCCD 12 số",
                changed_fields: ["national_id_normalized", "national_id_kind"],
                before_snapshot: {
                  national_id_normalized: "012345678",
                  national_id_kind: "CMND_9",
                },
                after_snapshot: {
                  national_id_normalized: "001234567899",
                  national_id_kind: "CCCD_12",
                },
                actor_app_user_id: ACTOR_ID,
                actor_display_name: "Admin CCCD",
                created_at: "2026-12-06T03:00:00.000Z",
              },
              {
                revision_id: REV_CREATE,
                worker_id: WORKER_ID,
                worker_code: "NLD-0000456",
                revision_no: 1,
                edit_channel: "INTAKE_CREATE",
                reason: null,
                changed_fields: [],
                before_snapshot: null,
                after_snapshot: {
                  display_name: "Trần Thị B",
                  national_id_normalized: "012345678",
                  national_id_kind: "CMND_9",
                  phone: "0912345678",
                },
                actor_app_user_id: ACTOR_ID,
                actor_display_name: "Tuyển dụng B",
                created_at: "2026-12-06T01:00:00.000Z",
              },
            ],
          },
        },
        { status: 200 },
      );
    }
    return Response.json({ ok: false, code: "NOT_FOUND" }, { status: 404 });
  };

  const handle = mount(WorkerEditHistoryManager);
  await handle.flush();

  const dateInputs = collectNodes(handle.tree).filter((n) => n.type === "input" && n.props.type === "date");
  dateInputs[0].props.onChange({ target: { value: "" } });
  dateInputs[1].props.onChange({ target: { value: "" } });
  const codeInput = collectNodes(handle.tree).find(
    (n) => n.type === "input" && n.props.id === "worker-edit-history-employee-code",
  );
  codeInput.props.onChange({ target: { value: "NLD-0000456" } });
  await handle.flush();

  collectNodes(handle.tree).find((n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await handle.flush();

  const text = collectText(handle.tree);
  assert.match(text, /Sửa số CCCD \(đặc quyền\)/);
  assert.match(text, /Tạo hồ sơ gốc/);
  assert.match(text, /CCCD\s*:\s+012345678\s+→\s+001234567899/);
  assert.match(text, /Loại giấy tờ\s*:\s+CMND 9 số\s+→\s+CCCD 12 số/);
  // Fallback CREATE (changed_fields: []) still surfaces national_id_normalized and display_name
  assert.match(text, /Họ và tên\s*:\s+—\s+→\s+Trần Thị B/);
  assert.match(text, /CCCD\s*:\s+—\s+→\s+012345678/);
  assert.doesNotMatch(text, /Thông tin khác/);
  assert.doesNotMatch(text, /ADMIN_CCCD_CORRECT|INTAKE_CREATE|CCCD_12|CMND_9|national_id_normalized|revision/i);
  assert.doesNotMatch(text, /\bAudit\b|\bhrp\b/);

  handle.unmount();
});
