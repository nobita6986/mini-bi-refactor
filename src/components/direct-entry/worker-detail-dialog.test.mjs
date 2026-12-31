import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import ts from "typescript";

const dialog = readFileSync(new URL("./worker-detail-dialog.tsx", import.meta.url), "utf8");
const provisionControlSource = readFileSync(
  new URL("./worker-account-provision-control.tsx", import.meta.url),
  "utf8",
);
const panel = readFileSync(new URL("./worker-portrait-panel.tsx", import.meta.url), "utf8");
const stageSlot = readFileSync(new URL("./worker-portrait-stage-slot.tsx", import.meta.url), "utf8");
const legacyPasteDialog = readFileSync(
  new URL("./direct-entry-worker-profile-paste-dialog.tsx", import.meta.url), "utf8");
const projection = readFileSync(new URL("../../lib/direct-entry/worker-detail-projection.ts", import.meta.url), "utf8");
const stageClient = readFileSync(new URL("../../lib/direct-entry/worker-portrait-stage-client.ts", import.meta.url), "utf8");
const operations = readFileSync(new URL("./worker-operations.tsx", import.meta.url), "utf8");
const workersPage = readFileSync(
  new URL("../../app/direct-entry/workers/page.tsx", import.meta.url), "utf8");

/** Bo comment de kiem tra CHUOI NGUOI DUNG NHIN THAY (khong tinh comment giai thich noi bo). */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

test("W2S1: danh sách NLĐ mở chi tiết qua dialog dùng chung, không tạo route thứ hai", () => {
  assert.match(operations, /import \{ WorkerDetailDialog \} from "@\/components\/direct-entry\/worker-detail-dialog"/);
  assert.match(operations, /<WorkerDetailDialog/);
  assert.match(operations, /onViewDetail=\{\(row, opener\) => \{/);
  assert.match(operations, /Xem chi tiết/);
  assert.match(operations, /onClick=\{\(event\) => onViewDetail\(row, event\.currentTarget\)\}/);
  assert.match(operations, /data-testid="worker-detail-dialog"|row=\{detailRow\}/);
  // Khong co trang chi tiet thu hai: route workers chi render WorkerOperations.
  assert.match(workersPage, /<WorkerOperations/);
  assert.doesNotMatch(workersPage, /WorkerDetailDialog/);
});

test("W2S1: dialog dùng Radix, layout mobile toàn chiều rộng và trả focus về nút mở", () => {
  assert.match(dialog, /import \{ Dialog \} from "radix-ui"/);
  assert.match(dialog, /<Dialog\.Root open=\{open\}/);
  assert.match(dialog, /<Dialog\.Title/);
  assert.match(dialog, /<Dialog\.Description/);
  assert.match(dialog, /className=\{styles\.documentsDialog\}/);
  assert.match(dialog, /data-testid="worker-detail-dialog"/);
  assert.match(dialog, /aria-describedby="worker-detail-description"/);
  assert.match(dialog, /onCloseAutoFocus=\{\(event\) => \{/);
  assert.match(dialog, /openerRef\.current\.focus\(\)/);
});

test("W2S1: dialog đủ các nhóm dữ liệu đã chốt và trạng thái tải/lỗi/thử lại", () => {
  for (const heading of [
    "Thông tin người lao động",
    "Công việc và dự án",
    "Thanh toán",
    "Thay đổi gần nhất",
    "Tình trạng từng loại hồ sơ",
  ]) {
    assert.ok(dialog.includes(heading), `thiếu nhóm: ${heading}`);
  }
  assert.match(dialog, /Đang tải chi tiết người lao động…/);
  assert.match(dialog, /Không tải được chi tiết người lao động\./);
  assert.match(dialog, /onClick=\{\(\) => \{ setState\("loading"\); setReloadKey\(\(value\) => value \+ 1\); \}\}/);
  assert.match(dialog, /<dt>CCCD<\/dt>/);
});

test("W2S1 + Phase 5.3: quyền chỉ đến từ capability server-resolved, portrait chỉ đọc và root profile edit dùng đúng API", () => {
  assert.match(operations, /actor\?\.capabilities\.includes\("document_upload"\) === true/);
  const proposeDrawerCall = operations.match(/<ProposeDrawer[\s\S]*?\n      \/>/)?.[0] ?? "";
  const detailDialogCall = operations.match(/<WorkerDetailDialog[\s\S]*?\n      \/>/)?.[0] ?? "";
  assert.match(proposeDrawerCall, /canUploadDocuments=\{canUploadDocuments\}/);
  assert.doesNotMatch(detailDialogCall, /canUploadDocuments/);
  assert.doesNotMatch(dialog, /canUploadDocuments/);
  assert.match(dialog, /canUpload=\{false\}/);
  assert.doesNotMatch(dialog, /type="file"|change-requests/);
  assert.doesNotMatch(dialog, /\.role\b/);
  assert.doesNotMatch(dialog, /allowed_actions\.view_pii/);
});

test("W2S1 + Phase 5.3: dialog dùng projection server cho entry detail và worker-profiles cho root edit", () => {
  assert.match(dialog, /fetchWorkerDetail\(row\.entry_id, fetch\)/);
  assert.match(dialog, /\/api\/direct-entry\/worker-profiles\/\$\{encodeURIComponent\(/);
  assert.match(dialog, /\/privileged-edit`/);
  assert.doesNotMatch(dialog, /\.rpc\(/);
  assert.doesNotMatch(dialog, /storage_key|X-Amz|signedUrl|signed_url/);
  assert.doesNotMatch(dialog, /from "next\/image"/);
  assert.doesNotMatch(dialog, /redacted|presenceOnly|view_pii|view_payment/);
  assert.match(dialog, /detail\.worker\.national_id/);
  assert.match(dialog, /detail\.worker\.date_of_birth/);
  assert.match(dialog, /Thời gian nhập liệu/);
  assert.match(dialog, /formatVnDateTime\(detail\.createdAt\)/);
  assert.match(dialog, /Người nhập liệu/);
  assert.match(dialog, /detail\.createdBy\.displayName/);
});

test("W2S1: CCCD preview dùng route riêng; KHÔNG dùng portrait preview cho CCCD", () => {
  assert.match(dialog, /WORKER_DETAIL_PREVIEW_PENDING_NOTE/);
  assert.match(dialog, /workerCccdPreviewUrl\(entryId, documentId\)/);
  assert.match(dialog, /workerCccdPreviewable\(document\)/);
  assert.match(dialog, /data-testid=\{`cccd-preview-\$\{documentId\}`\}/);
  // URL do projection module quyet dinh, khong hardcode trong dialog; khong dung portrait preview.
  assert.doesNotMatch(dialog, /workerPortraitPreviewUrl/);
  assert.match(dialog, /workerDocumentReady\(document\)/);
  assert.match(dialog, /type === "EMPLOYMENT_CONTRACT"/);
  assert.match(dialog, /\/documents\/\$\{encodeURIComponent\(document\.document_id\)\}\/download/);
  assert.match(dialog, /luồng tài liệu được bảo vệ hiện có/);
});

test("W2S1: panel ảnh NLĐ chỉ render preview trong panel và ẩn khi thiếu document_view", () => {
  assert.match(panel, /portrait === null/);
  assert.match(panel, /\{PORTRAIT_HIDDEN_MESSAGE\}/);
  assert.match(panel, /data-testid="worker-portrait-panel"/);
  assert.match(panel, /src=\{workerPortraitPreviewUrl\(entryId, current\.document_id\)\}/);
  assert.match(panel, /alt="Ảnh NLĐ"/);
  assert.match(panel, />Ảnh NLĐ<\/h3>/);
  assert.doesNotMatch(panel, /from "next\/image"/);
});

test("W2S1: upload ảnh NLĐ theo đúng pipeline reserve -> PUT -> finalize, không hỏi lý do", () => {
  assert.match(panel, /document_type: "WORKER_PORTRAIT"/);
  assert.match(panel, /expected_entry_version: pending\.expectedEntryVersion/);
  assert.match(panel, /size_bytes: file\.size/);
  assert.match(panel, /mime_type: check\.mimeType/);
  assert.match(panel, /reason: WORKER_PORTRAIT_AUDIT_REASON/);
  assert.match(panel, /const WORKER_PORTRAIT_AUDIT_REASON = "Tải ảnh NLĐ"/);
  assert.doesNotMatch(panel, /Lý do tải ảnh|requireReason|textarea/);
  assert.match(dialog, /canUpload=\{false\}/);
  assert.doesNotMatch(dialog, /requireReason/);
  assert.match(panel, /"Idempotency-Key": key/);
  assert.match(panel, /`\$\{pending\.key\}:finalize`/);
  assert.match(panel, /workerPortraitUploadUrl\(entryId, documentId\)/);
  assert.match(panel, /method: "PUT", headers, body: file/);
  assert.match(panel, /const uploadInfo = reserved\.payload\.upload/);
});

test("W2S1: nhãn ảnh trong các bề mặt UI dùng thống nhất từ ngữ Ảnh NLĐ", () => {
  const visibleCopy = stripComments([panel, stageSlot, legacyPasteDialog, projection, stageClient].join("\n"));
  assert.match(visibleCopy, /Ảnh NLĐ/);
  assert.doesNotMatch(visibleCopy, /Ảnh hồ sơ/);
});

test("W2S1: không báo thành công giả — chỉ chốt sau khi finalize trả ok", () => {
  const finalizeGate = panel.indexOf("DOCUMENT_FINALIZE_UNAVAILABLE");
  const saved = panel.indexOf('setState("saved")');
  assert.ok(finalizeGate > -1 && saved > finalizeGate, "trạng thái đã lưu phải nằm sau kiểm tra finalize");
  assert.match(panel, /finalized\.response\.status === 409/);
  assert.match(panel, /setState\("conflict"\)/);
  assert.match(panel, /pendingKey\.current = null;[\s\S]*setState\("saved"\)/);
  assert.match(panel, /onEntryVersionChange\(nextVersion\)/);
  assert.match(panel, /onPortraitChanged\(\)/);
});

test("W2S1: panel xử lý retry/conflict và chỉ nhận JPEG/PNG", () => {
  assert.match(panel, /checkWorkerPortraitFile/);
  assert.match(panel, /accept="image\/jpeg,image\/png"/);
  assert.match(panel, /DOCUMENT_VERSION_CONFLICT/);
  assert.match(panel, /Tải lại trạng thái/);
  assert.match(panel, /state === "error" \? "Thử lại" : "Tải ảnh NLĐ"/);
  assert.doesNotMatch(panel, /storage_key|X-Amz|signedUrl|signed_url/);
  assert.doesNotMatch(panel, /\.rpc\(/);
});

test("W2S1: ảnh thay thế không thành current — chỉ gửi ảnh đầu tiên, khoá khi đã có current", () => {
  assert.match(panel, /const current = portrait\?\.current \?\? null;/);
  assert.match(panel, /const policy = workerPortraitUploadPolicy\(portrait\);/);
  assert.match(panel, /const uploadAllowed = canUpload && policy\.allow;/);
  assert.match(panel, /const uploadLockedMessage = policy\.allow \? null : workerPortraitUploadPolicyMessage\(policy\.reason\);/);
  assert.match(panel, /data-testid="worker-portrait-upload-locked"/);
  assert.match(panel, /\{uploadLockedMessage\}/);
  // Khong co duong ghi `current` cuc bo: current khong phai state, chi doc tu projection server.
  assert.doesNotMatch(panel, /setCurrent/);
  assert.doesNotMatch(panel, /const \[current/);
});

test("W2S1: tệp rỗng/sai MIME/vượt dung lượng bị xoá khỏi state và không thể gửi", () => {
  assert.match(panel, /const selectedFileCheck = checkWorkerPortraitFile\(file\);/);
  assert.match(panel, /disabled=\{busy \|\| !selectedFileCheck\.ok \|\| state === "conflict"\}/);
  // selectFile: tep khong hop le bi xoa khoi state (khong giu lai de gui).
  assert.match(panel,
    /const check = checkWorkerPortraitFile\(nextFile\);[\s\S]*?setFile\(null\);[\s\S]*?return;[\s\S]*?\n    \}/);
  // upload: validate lai ngay trong ham upload truoc khi reserve.
  assert.match(panel,
    /const check = checkWorkerPortraitFile\(file\);[\s\S]*?setFile\(null\);[\s\S]*?setMessage\(friendlyError\(check\.code\)\);[\s\S]*?return;/);
  assert.match(panel, /mime_type: check\.mimeType/);
  assert.doesNotMatch(panel, /mime_type: file\.type/);
});

test("W2S1: nội dung người dùng nhìn thấy không dùng thuật ngữ PII", () => {
  assert.doesNotMatch(dialog, /ẩn theo quyền truy cập PII/);
  assert.doesNotMatch(stripComments(dialog), /PII/);
  assert.doesNotMatch(stripComments(panel), /PII/);
  assert.doesNotMatch(stripComments(provisionControlSource), /PII/);
});

test("NLD Wave 1: WorkerDetailDialog tích hợp WorkerAccountProvisionControl không còn popup/checkbox/photo gate và không lộ mật khẩu/CCCD", () => {
  assert.match(dialog, /import \{[\s\S]*WorkerAccountProvisionControl[\s\S]*\} from "\.\/worker-account-provision-control"/);
  assert.match(dialog, /<WorkerAccountProvisionControl/);
  assert.match(dialog, /entryId=\{detail\.entryId\}/);
  assert.match(dialog, /entryVersion=\{detail\.entryVersion\}/);
  assert.match(dialog, /workerId=\{rootProfile\?\.worker_id \?\? detail\.workerId \?\? row\.worker_id \?\? null\}/);
  assert.match(dialog, /profileVersion=\{rootProfile\?\.version \?\? null\}/);
  assert.match(dialog, /onReloadProfile=\{\(\) => \{ setState\("loading"\); setReloadKey\(\(v\) => v \+ 1\); \}\}/);
  assert.doesNotMatch(dialog, /@\/lib\/worker-portal\/contract/);

  assert.match(provisionControlSource, /data-testid="worker-account-provision-section"/);
  assert.match(provisionControlSource, /fetchWorkerProvisionStatus/);
  assert.match(provisionControlSource, /submitWorkerAccountProvision/);
  assert.doesNotMatch(provisionControlSource, /FormDialog/);
  assert.match(provisionControlSource, /StatusBadge/);
  assert.match(provisionControlSource, /Alert/);
  assert.match(provisionControlSource, /Button/);
  assert.match(provisionControlSource, /useNotify/);
  assert.doesNotMatch(provisionControlSource, /console\.(log|error|warn|debug|info)\(/);
  assert.doesNotMatch(provisionControlSource, /localStorage|sessionStorage/);
});

// ---------------------------------------------------------------------------
// Behavioral tests for WorkerAccountProvisionControl
// ---------------------------------------------------------------------------

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const originalModuleLoad = Module._load;
const originalTsExt = Module._extensions[".ts"];
const originalTsxExt = Module._extensions[".tsx"];
const originalFetch = globalThis.fetch;

const notifications = { success: [], error: [], warning: [], info: [] };
const notifyStub = {
  success: (item) => notifications.success.push(item),
  error: (item) => notifications.error.push(item),
  warning: (item) => notifications.warning.push(item),
  info: (item) => notifications.info.push(item),
  dismiss: () => {},
  clear: () => {},
};

const stubCache = new Map();
function stubComponent(name) {
  if (!stubCache.has(name)) {
    const component = () => null;
    Object.defineProperty(component, "name", { value: name });
    stubCache.set(name, component);
  }
  return stubCache.get(name);
}

let activeHookInstance = null;

function equalDeps(prev, next) {
  return (
    Array.isArray(prev) &&
    Array.isArray(next) &&
    prev.length === next.length &&
    prev.every((value, index) => Object.is(value, next[index]))
  );
}

const reactShim = {
  __esModule: true,
  Fragment: "Fragment",
  useState(initial) {
    const instance = activeHookInstance;
    const index = instance.cursor++;
    if (!instance.slots[index]) {
      instance.slots[index] = {
        value: typeof initial === "function" ? initial() : initial,
      };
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
    if (!instance.slots[index]) {
      instance.slots[index] = { current: initial };
    }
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
      const slot = {
        deps,
        cleanup: prev?.cleanup ?? null,
        setupFn: effect,
        cleanupRegistered: false,
      };
      instance.slots[index] = slot;
      instance.pendingEffects.push(() => {
        if (typeof slot.cleanup === "function") {
          const runCleanup = slot.cleanup;
          slot.cleanup = null;
          runCleanup();
        }
        if (instance.unmounted) return;
        const cleanup = slot.setupFn();
        slot.cleanup = typeof cleanup === "function" ? cleanup : null;
        if (!slot.cleanupRegistered) {
          slot.cleanupRegistered = true;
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
    return reactShim.useRef(`wd-id-${activeHookInstance.id}-${activeHookInstance.cursor}`).current;
  },
};

function jsx(type, props, key) {
  return { type, props: props ?? {}, key: key ?? null };
}

const uiProxyCache = new Map();
function uiModuleProxy(specifier) {
  if (!uiProxyCache.has(specifier)) {
    uiProxyCache.set(
      specifier,
      new Proxy(
        {},
        {
          get(_, prop) {
            if (prop === "__esModule") return true;
            if (prop === "useNotify") return () => notifyStub;
            if (prop === "buttonClasses") return () => "button";
            return stubComponent(String(prop));
          },
        },
      ),
    );
  }
  return uiProxyCache.get(specifier);
}

const cssProxy = new Proxy({}, { get: (_, prop) => String(prop) });

function installHarness() {
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "react") return reactShim;
    if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
    if (request === "server-only") return {};
    if (request === "lucide-react") return uiModuleProxy("lucide-react");
    if (request === "radix-ui") return { Dialog: uiModuleProxy("radix-ui") };
    if (request.endsWith(".css")) return cssProxy;
    if (request.startsWith("@/components/ui/")) return uiModuleProxy(request);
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

function restoreHarness() {
  Module._load = originalModuleLoad;
  Module._extensions[".ts"] = originalTsExt;
  Module._extensions[".tsx"] = originalTsxExt;
  globalThis.fetch = originalFetch;
}

installHarness();
const {
  WorkerAccountProvisionControl,
  WorkerAccountProvisionDialog,
  WorkerAccountQuickCreate,
  WorkerAccountResetPasswordDialog,
} = Module.createRequire(
  path.join(repoRoot, "package.json"),
)("./src/components/direct-entry/worker-account-provision-control.tsx");
const { WORKER_PORTAL_UI_FIXTURES } = Module.createRequire(
  path.join(repoRoot, "package.json"),
)("./src/lib/worker-portal/fixtures.ts");
const {
  projectRootProfileForEdit,
  rootProfileFormFromSnapshot,
  buildRootProfilePatch,
} = Module.createRequire(path.join(repoRoot, "package.json"))(
  "./src/components/direct-entry/worker-detail-dialog.tsx",
);

let nextInstanceId = 1;
const activeMounts = new Set();

function mount(Component, initialProps) {
  const instance = {
    id: nextInstanceId++,
    props: initialProps,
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
        await new Promise((r) => setImmediate(r));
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
  if (node == null || typeof node === "boolean" || typeof node === "string" || typeof node === "number") {
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, out);
    return out;
  }
  if (typeof node === "object" && "type" in node) {
    out.push(node);
    const props = node.props ?? {};
    for (const value of Object.values(props)) {
      if (Array.isArray(value) || (typeof value === "object" && value !== null)) {
        collectNodes(value, out);
      }
    }
  }
  return out;
}

function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node === "object" && "props" in node) {
    return [node.props?.title, node.props?.description, node.props?.children]
      .filter((v) => v !== undefined && v !== null)
      .map(textOf)
      .join(" ");
  }
  return "";
}

function baseProps(overrides = {}) {
  return {
    entryId: WORKER_PORTAL_UI_FIXTURES.statusNotCreated.entry_id,
    entryVersion: WORKER_PORTAL_UI_FIXTURES.statusNotCreated.entry_version,
    onReloadProfile: () => {},
    ...overrides,
  };
}

beforeEach(() => {
  notifications.success.length = 0;
  notifications.error.length = 0;
  notifications.warning.length = 0;
  notifications.info.length = 0;
});

after(() => {
  for (const handle of [...activeMounts]) handle.unmount();
  restoreHarness();
});

test("NLD Wave 1: không còn FormDialog xác minh, không checkbox, không ô nhập lại CCCD, không điều kiện ảnh", () => {
  const controlSrc = readFileSync(
    path.join(repoRoot, "src/components/direct-entry/worker-account-provision-control.tsx"),
    "utf8",
  );
  assert.doesNotMatch(controlSrc, /FormDialog/);
  assert.doesNotMatch(controlSrc, /type="checkbox"|type:\s*"checkbox"/);
  assert.doesNotMatch(controlSrc, /Đã đối chiếu đúng CCCD/);
  assert.doesNotMatch(controlSrc, /cccdVerified/);
  assert.doesNotMatch(controlSrc, /has_portrait|cccd_photo/i);
});

test("NLĐ: nút cấp tài khoản tại danh sách mở dialog xác nhận/credentials và khóa khi thiếu CCCD", async () => {
  const requests = [];
  const created = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, method: init.method, body: JSON.parse(init.body) });
    return Response.json({
      ok: true,
      provision: {
        ...WORKER_PORTAL_UI_FIXTURES.provisionSuccessNew,
        initial_password: "hrp12345",
        worker_code: "NLD-0001234",
        login_username: "nguyen.an",
      },
    });
  };
  const props = {
    row: { entry_id: baseProps().entryId, entry_version: 3, display_name: "Hồ sơ thử" },
    className: "",
    canSetUsername: true,
    onCreated: (entryId, verifiedLink) => created.push({ entryId, verifiedLink }),
  };
  const missing = mount(WorkerAccountQuickCreate, {
    ...props, row: { ...props.row, worker_account_state: "MISSING_CCCD" },
  });
  const missingBtn = collectNodes(missing.tree).find((n) => n.type === "button");
  assert.equal(textOf(missingBtn), "Thiếu CCCD");
  assert.equal(missingBtn.props.disabled, true);
  missingBtn.props.onClick();
  assert.equal(requests.length, 0);
  missing.unmount();

  const ready = mount(WorkerAccountQuickCreate, {
    ...props, row: { ...props.row, worker_account_state: "AVAILABLE" },
  });
  const readyBtn = collectNodes(ready.tree).find((n) => n.type === "button");
  assert.equal(textOf(readyBtn.props.children), "Tạo tài khoản");
  assert.equal(readyBtn.props.disabled, false);
  readyBtn.props.onClick();
  await ready.flush();

  const dialogNode = collectNodes(ready.tree).find((n) => n.type === WorkerAccountProvisionDialog);
  assert.ok(dialogNode?.props?.target, "Bấm Tạo tài khoản phải mở WorkerAccountProvisionDialog");
  const dialogHandle = mount(WorkerAccountProvisionDialog, dialogNode.props);
  await dialogHandle.flush();
  assert.match(textOf(dialogHandle.tree), /Mật khẩu[\s\S]*hrp12345/);
  const passwordInput = collectNodes(dialogHandle.tree).find(
    (n) => n.props?.["data-testid"] === "worker-provision-password-input",
  );
  assert.ok(passwordInput, "Admin/BoD phải thấy ô Mật khẩu ban đầu có thể đổi");
  assert.equal(passwordInput.props.value, "hrp12345");

  const usernameInput = collectNodes(dialogHandle.tree).find(
    (n) => n.props?.["data-testid"] === "worker-provision-username-input",
  );
  assert.ok(usernameInput, "Admin/BoD phải thấy ô Username (tùy chọn)");
  usernameInput.props.onChange({ target: { value: "Nguyen.An" } });
  await dialogHandle.flush();

  const form = collectNodes(dialogHandle.tree).find((n) => n.type === "form");
  await form.props.onSubmit({ preventDefault() {} });
  await dialogHandle.flush();

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `/api/direct-entry/entries/${props.row.entry_id}/worker-account/provision`);
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].body.expected_entry_version, 3);
  assert.equal(requests[0].body.username, "nguyen.an");
  assert.equal(Object.hasOwn(requests[0].body, "cccd_confirmed"), false);
  assert.deepEqual(created, [{ entryId: props.row.entry_id, verifiedLink: true }]);
  const credText = textOf(dialogHandle.tree);
  assert.match(credText, /Thông tin tài khoản NLĐ/);
  assert.match(credText, /NLD-0001234/);
  assert.match(credText, /nguyen\.an/);
  assert.match(credText, /hrp12345/);
  assert.ok(
    collectNodes(dialogHandle.tree).find((n) => n.props?.["data-testid"] === "worker-provision-copy-preview"),
    "Popup sau tạo phải có khung text sẵn copy gửi NLĐ",
  );
  assert.ok(
    collectNodes(dialogHandle.tree).find((n) => n.props?.["data-testid"] === "worker-provision-copy-btn"),
    "Phải có nút Sao chép thông tin",
  );
  dialogHandle.unmount();
  ready.unmount();
});

test("NLD Wave 1: endpoint trả disabled (404 / tắt cờ) thì ẩn sạch mà không gây lỗi", async () => {
  globalThis.fetch = async () =>
    Response.json({ ok: false, code: "NOT_FOUND" }, { status: 404 });

  const handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  assert.equal(handle.tree, null);
  handle.unmount();
});

test("NLD Wave 1: bấm Tạo tài khoản NLĐ mở dialog xác nhận, gửi POST và hiện Thông tin tài khoản NLĐ kèm mật khẩu mặc định hrp12345 (không lộ raw CCCD)", async () => {
  const statusNotCreated = WORKER_PORTAL_UI_FIXTURES.statusNotCreated;
  const requests = [];
  const syntheticRawCccd = "001204001234";
  let currentStatus = { ...statusNotCreated, can_manage_username: true };

  globalThis.fetch = async (url, init) => {
    requests.push({
      url,
      method: init?.method,
      headers: init?.headers,
      body: init?.body ? JSON.parse(init.body) : null,
    });
    if (init?.method === "GET") {
      return Response.json({ ok: true, status: currentStatus }, { status: 200 });
    }
    currentStatus = { ...WORKER_PORTAL_UI_FIXTURES.statusAlreadyLinked, can_manage_username: true };
    return Response.json(
      {
        ok: true,
        provision: {
          ...WORKER_PORTAL_UI_FIXTURES.provisionSuccessNew,
          initial_password: "hrp12345",
          raw_cccd: syntheticRawCccd,
        },
      },
      { status: 200 },
    );
  };

  const handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();

  const initialText = textOf(handle.tree);
  assert.match(initialText, /Chưa cấp tài khoản/);
  assert.match(initialText, /\*\*\*\*\*\*\*\*0123/);
  assert.match(initialText, /thiếu ảnh/i);

  const provisionBtn = collectNodes(handle.tree).find(
    (n) => textOf(n).includes("Tạo tài khoản NLĐ") && typeof n.props.onClick === "function",
  );
  assert.ok(provisionBtn, "Phải có nút Tạo tài khoản NLĐ");
  assert.equal(Boolean(provisionBtn.props.disabled), false);

  provisionBtn.props.onClick();
  await handle.flush();

  const dialogNode = collectNodes(handle.tree).find((n) => n.type === WorkerAccountProvisionDialog);
  assert.ok(dialogNode?.props?.target, "Phải mở WorkerAccountProvisionDialog");
  const dialogHandle = mount(WorkerAccountProvisionDialog, dialogNode.props);
  await dialogHandle.flush();
  const form = collectNodes(dialogHandle.tree).find((n) => n.type === "form");
  await form.props.onSubmit({ preventDefault() {} });
  await dialogHandle.flush();
  await handle.flush();

  assert.ok(requests.length >= 2);
  const postReq = requests.find((r) => r.method === "POST");
  assert.ok(postReq);
  assert.equal(
    postReq.url,
    `/api/direct-entry/entries/${encodeURIComponent(statusNotCreated.entry_id)}/worker-account/provision`,
  );
  assert.equal(postReq.body.expected_entry_version, statusNotCreated.entry_version);
  assert.equal("cccd_confirmed" in postReq.body, false);
  assert.equal(postReq.body.reason, null);
  assert.ok(
    typeof postReq.body.idempotency_key === "string" && postReq.body.idempotency_key.length > 0,
  );

  const renderedText = textOf(handle.tree);
  assert.match(renderedText, /Đã tạo tài khoản Cổng NLĐ thành công/);
  assert.match(renderedText, /hrp12345/);
  assert.equal(renderedText.includes(syntheticRawCccd), false);
  assert.equal(textOf(dialogHandle.tree).includes(syntheticRawCccd), false);
  assert.match(textOf(dialogHandle.tree), /Thông tin tài khoản NLĐ/);
  assert.equal(notifications.success.length, 1);

  dialogHandle.unmount();
  handle.unmount();
});

test("NLD Wave 1: 409 WORKER_PROFILE_CHANGED hiển thị current_version và nút Tải lại hồ sơ", async () => {
  let reloaded = false;
  globalThis.fetch = async (_url, init) => {
    if (init?.method === "GET") {
      return Response.json(
        { ok: true, status: WORKER_PORTAL_UI_FIXTURES.statusNotCreated },
        { status: 200 },
      );
    }
    return Response.json(
      { ok: false, code: "WORKER_PROFILE_CHANGED", current_version: 5 },
      { status: 409 },
    );
  };

  const handle = mount(
    WorkerAccountProvisionControl,
    baseProps({
      onReloadProfile: () => {
        reloaded = true;
      },
    }),
  );
  await handle.flush();

  const provisionBtn = collectNodes(handle.tree).find(
    (n) => textOf(n).includes("Tạo tài khoản NLĐ") && typeof n.props?.onClick === "function",
  );
  provisionBtn.props.onClick();
  await handle.flush();

  const dialogNode = collectNodes(handle.tree).find((n) => n.type === WorkerAccountProvisionDialog);
  const dialogHandle = mount(WorkerAccountProvisionDialog, dialogNode.props);
  await dialogHandle.flush();
  const form = collectNodes(dialogHandle.tree).find((n) => n.type === "form");
  await form.props.onSubmit({ preventDefault() {} });
  await dialogHandle.flush();
  await handle.flush();

  const text = textOf(handle.tree);
  assert.match(text, /Hồ sơ vừa thay đổi trong lúc xem/);
  assert.match(text, /v5/);

  const reloadBtn = collectNodes(handle.tree).find(
    (n) => textOf(n).includes("Tải lại hồ sơ") && typeof n.props.onClick === "function",
  );
  assert.ok(reloadBtn, "Phải có nút Tải lại hồ sơ");
  reloadBtn.props.onClick();
  await handle.flush();
  assert.equal(reloaded, true);

  dialogHandle.unmount();
  handle.unmount();
});

test("NLD Wave 1: ALREADY_CREATED (đã gắn đợt / chưa gắn đợt / đã khóa) hiển thị đúng trạng thái", async () => {
  // Linked to ACTIVE account
  globalThis.fetch = async () =>
    Response.json(
      { ok: true, status: WORKER_PORTAL_UI_FIXTURES.statusAlreadyLinked },
      { status: 200 },
    );
  let handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  let text = textOf(handle.tree);
  assert.match(text, /Đã có tài khoản & đã gắn đợt/);
  assert.match(text, /\*\*\*\*\*\*\*\*0456/);
  assert.equal(
    collectNodes(handle.tree).find((n) => textOf(n).includes("Tạo tài khoản NLĐ")),
    undefined,
  );
  handle.unmount();

  // Existing ACTIVE account, new unlinked episode -> direct button 'Gắn đợt này vào tài khoản NLĐ'
  globalThis.fetch = async (_url, init) => {
    if (init?.method === "GET") {
      return Response.json(
        { ok: true, status: WORKER_PORTAL_UI_FIXTURES.statusAlreadyCreatedUnlinked },
        { status: 200 },
      );
    }
    return Response.json(
      {
        ok: true,
        provision: WORKER_PORTAL_UI_FIXTURES.provisionSuccessLinkedExisting,
      },
      { status: 200 },
    );
  };
  handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  const linkBtn = collectNodes(handle.tree).find(
    (n) =>
      textOf(n).includes("Gắn đợt này vào tài khoản NLĐ") &&
      typeof n.props.onClick === "function",
  );
  assert.ok(linkBtn);
  linkBtn.props.onClick();
  await handle.flush();
  const linkDialogNode = collectNodes(handle.tree).find(
    (n) => n.type === WorkerAccountProvisionDialog,
  );
  const linkDialogHandle = mount(WorkerAccountProvisionDialog, linkDialogNode.props);
  await linkDialogHandle.flush();
  const linkForm = collectNodes(linkDialogHandle.tree).find((n) => n.type === "form");
  await linkForm.props.onSubmit({ preventDefault() {} });
  await linkDialogHandle.flush();
  await handle.flush();
  assert.match(textOf(handle.tree), /Đã gắn đợt làm việc vào tài khoản NLĐ/);
  linkDialogHandle.unmount();
  handle.unmount();

  // LOCKED account
  globalThis.fetch = async () =>
    Response.json(
      {
        ok: true,
        status: {
          ...WORKER_PORTAL_UI_FIXTURES.statusAlreadyLinked,
          existing_account: {
            ...WORKER_PORTAL_UI_FIXTURES.statusAlreadyLinked.existing_account,
            account_state: "LOCKED",
            lock_reason: "Khóa theo yêu cầu đối soát",
          },
        },
      },
      { status: 200 },
    );
  handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  text = textOf(handle.tree);
  assert.match(text, /Đã khóa/);
  assert.match(text, /Khóa theo yêu cầu đối soát/);
  handle.unmount();
});

test("NLD Wave 1: thiếu CCCD hợp lệ và NEEDS_RECONCILIATION không cho tạo tài khoản", async () => {
  globalThis.fetch = async () =>
    Response.json(
      { ok: true, status: WORKER_PORTAL_UI_FIXTURES.statusMissingCccd },
      { status: 200 },
    );
  let handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  assert.match(textOf(handle.tree), /Thiếu CCCD hợp lệ/);
  assert.equal(
    collectNodes(handle.tree).find((n) => textOf(n).includes("Tạo tài khoản NLĐ")),
    undefined,
  );
  handle.unmount();

  globalThis.fetch = async () =>
    Response.json(
      { ok: true, status: WORKER_PORTAL_UI_FIXTURES.statusNeedsReconciliation },
      { status: 200 },
    );
  handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  const conflictText = textOf(handle.tree);
  assert.match(conflictText, /Cần đối soát hồ sơ/);
  assert.match(conflictText, /họ và tên đang khác với hồ sơ khác/i);
  assert.equal(
    collectNodes(handle.tree).find((n) => textOf(n).includes("Tạo tài khoản NLĐ")),
    undefined,
  );
  handle.unmount();
});

test("NLD Wave 1: thiếu quyền (can_provision=false & HTTP 403) và 401 session_expired hiển thị đúng", async () => {
  globalThis.fetch = async () =>
    Response.json(
      { ok: true, status: WORKER_PORTAL_UI_FIXTURES.statusForbiddenViewer },
      { status: 200 },
    );
  let handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  assert.match(textOf(handle.tree), /không đủ quyền tạo tài khoản NLĐ/i);
  assert.equal(
    collectNodes(handle.tree).find((n) => textOf(n).includes("Tạo tài khoản NLĐ")),
    undefined,
  );
  handle.unmount();

  globalThis.fetch = async () =>
    Response.json({ ok: false, code: "DIRECT_ENTRY_FORBIDDEN" }, { status: 403 });
  handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  assert.match(textOf(handle.tree), /Không đủ quyền thao tác tài khoản NLĐ/i);
  handle.unmount();

  globalThis.fetch = async () =>
    Response.json({ ok: false, code: "UNAUTHENTICATED" }, { status: 401 });
  handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  assert.match(textOf(handle.tree), /Phiên đăng nhập đã hết hạn/i);
  handle.unmount();
});

test("NLD Wave 1: tắt WORKER_PORTAL_ENABLED ẩn hoàn toàn thao tác tạo tài khoản ở hồ sơ nội bộ (fail-closed)", async () => {
  assert.match(
    workersPage,
    /import\s*\{\s*isWorkerPortalEnabled\s*\}\s*from\s*"@\/lib\/worker-portal\/feature-flags"/,
  );
  assert.match(workersPage, /isWorkerPortalEnabled\(process\.env\.WORKER_PORTAL_ENABLED\)/);
  assert.match(workersPage, /workerPortalEnabled=\{workerPortalEnabled\}/);
  assert.match(operations, /workerPortalEnabled\s*=\s*false/);
  assert.match(operations, /workerPortalEnabled=\{workerPortalEnabled\}/);
  assert.match(dialog, /workerPortalEnabled\s*=\s*false/);
  assert.match(dialog, /workerPortalEnabled\s*\?\s*\(\s*<WorkerAccountProvisionControl/);

  // Fail-closed fallback khi API trả 404 disabled: control ẩn sạch (trả null)
  globalThis.fetch = async () =>
    Response.json({ ok: false, code: "NOT_FOUND" }, { status: 404 });
  const handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  assert.equal(textOf(handle.tree).trim(), "");
  handle.unmount();
});

test("NLĐ: cột Thao tác ẩn Đã có tài khoản, hiện Đặt lại mật khẩu cho Full Admin và giữ nút tạo trong Xem chi tiết", () => {
  const row = {
    entry_id: baseProps().entryId,
    entry_version: 5,
    display_name: "Nguyễn Văn A",
    worker_account_state: "EXISTS",
  };
  const nonAdmin = mount(WorkerAccountQuickCreate, {
    row: { ...row, can_reset_worker_password: false },
    className: "btn",
    onCreated: () => {},
  });
  assert.equal(nonAdmin.tree, null);
  nonAdmin.unmount();

  const unlinked = mount(WorkerAccountQuickCreate, {
    row,
    className: "btn",
    onCreated: () => {},
  });
  assert.equal(unlinked.tree, null);
  unlinked.unmount();

  let clickedOpener = null;
  let clickedRow = null;
  const admin = mount(WorkerAccountQuickCreate, {
    row: { ...row, can_reset_worker_password: true },
    className: "btn",
    onCreated: () => {},
    onResetPassword: (r, opener) => {
      clickedRow = r;
      clickedOpener = opener;
    },
  });
  assert.equal(textOf(admin.tree), "Đặt lại mật khẩu");
  const resetBtn = collectNodes(admin.tree).find(
    (n) => n.props?.["data-account-action"] === "reset-password",
  );
  assert.ok(resetBtn, "Full Admin phải thấy nút Đặt lại mật khẩu");
  const fakeOpener = { isConnected: true };
  resetBtn.props.onClick({ currentTarget: fakeOpener });
  assert.equal(clickedRow?.entry_id, row.entry_id);
  assert.equal(clickedOpener, fakeOpener);
  admin.unmount();

  let editedUsernameRow = null;
  const adminWithUsername = mount(WorkerAccountQuickCreate, {
    row: { ...row, can_reset_worker_password: true },
    className: "btn",
    canSetUsername: true,
    onCreated: () => {},
    onResetPassword: () => {},
    onEditUsername: (r) => {
      editedUsernameRow = r;
    },
  });
  const editUsernameBtn = collectNodes(adminWithUsername.tree).find(
    (n) => n.props?.["data-account-action"] === "edit-username",
  );
  assert.ok(editUsernameBtn, "Full Admin phải thấy nút Sửa username ngay trên dòng đã có tài khoản");
  editUsernameBtn.props.onClick({ currentTarget: fakeOpener });
  assert.equal(editedUsernameRow?.entry_id, row.entry_id);
  adminWithUsername.unmount();

  const quickCreateSlice = provisionControlSource.slice(
    provisionControlSource.indexOf("export function WorkerAccountQuickCreate"),
    provisionControlSource.indexOf("export function WorkerAccountResetPasswordDialog"),
  );
  assert.ok(quickCreateSlice.length > 0);
  assert.doesNotMatch(quickCreateSlice, /Đã có tài khoản/);
  assert.match(dialog, /<WorkerAccountProvisionControl/);
  assert.match(operations, /canResetWorkerPassword/);
  assert.match(operations, /cccd_locked === true/);
  assert.match(operations, /WORKER_LOCKED_NATIONAL_ID_HINT/);
  assert.match(provisionControlSource, /CCCD là tên đăng nhập tài khoản NLĐ/);
});

test("NLĐ: WorkerAccountResetPasswordDialog tải chi tiết lười, chặn hồ sơ chưa gắn, giữ idempotency_key qua 409/lỗi mạng và đặt lại thành công", async () => {
  const row = {
    entry_id: baseProps().entryId,
    entry_version: 5,
    display_name: "Nguyễn Văn Reset",
  };

  // 1) Ho so da co tai khoan nhung CHUA gan link VERIFIED voi entry -> khong hien form dat lai mat khau
  globalThis.fetch = async (url) => {
    assert.equal(url, `/api/direct-entry/entries/${row.entry_id}/worker-account`);
    return Response.json(
      { ok: true, status: WORKER_PORTAL_UI_FIXTURES.statusAlreadyCreatedUnlinked },
      { status: 200 },
    );
  };
  const unlinked = mount(WorkerAccountResetPasswordDialog, {
    row,
    onOpenChange: () => {},
  });
  await unlinked.flush();
  assert.match(textOf(unlinked.tree), /Hồ sơ chưa gắn tài khoản NLĐ xác minh/);
  assert.equal(
    collectNodes(unlinked.tree).find((n) => n.type === "form"),
    undefined,
  );
  unlinked.unmount();

  // 2) Da gan tai khoan VERIFIED -> validation < 8 ky tu, 409 indeterminate giu nguyen idempotency_key,
  //    network_error giu nguyen idempotency_key, retry 200 thanh cong & dong dialog.
  const statusFixture = WORKER_PORTAL_UI_FIXTURES.statusAlreadyLinked;
  const resetAccountId = statusFixture.existing_account.worker_account_id;
  const postedResetBodies = [];
  let resetStep = 0;

  globalThis.fetch = async (url, init) => {
    if (url === `/api/direct-entry/entries/${row.entry_id}/worker-account`) {
      return Response.json({ ok: true, status: statusFixture }, { status: 200 });
    }
    if (url === `/api/admin/worker-accounts/${resetAccountId}/reset-password`) {
      assert.equal(init.method, "POST");
      const parsedBody = JSON.parse(init.body);
      postedResetBodies.push(parsedBody);
      resetStep += 1;
      if (resetStep === 1) {
        return Response.json(
          { ok: false, code: "WORKER_PROVISION_INDETERMINATE", message: "pending" },
          { status: 409 },
        );
      }
      if (resetStep === 2) {
        throw new Error("socket hang up");
      }
      return Response.json(
        {
          ok: true,
          replayed: true,
          reset: {
            worker_account_id: resetAccountId,
            app_user_id: "88000000-0000-4000-8000-000000000001",
            cccd_masked: statusFixture.existing_account.cccd_masked,
            cccd_last4: statusFixture.existing_account.cccd_last4,
            account_state: "ACTIVE",
            session_revoked_before: "2026-12-01T15:30:00Z",
            version: 2,
          },
        },
        { status: 200 },
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  let closed = false;
  let successEntryId = null;
  const handle = mount(WorkerAccountResetPasswordDialog, {
    row,
    onSuccess: (id) => {
      successEntryId = id;
    },
    onOpenChange: (open) => {
      if (!open) closed = true;
    },
  });
  await handle.flush();

  const inputs = () => collectNodes(handle.tree).filter((n) => n.type === "input");
  const form = () => collectNodes(handle.tree).find((n) => n.type === "form");
  assert.equal(inputs().length, 2);

  // Client validation: < 8 chars
  inputs()[0].props.onChange({ target: { value: "short" } });
  inputs()[1].props.onChange({ target: { value: "short" } });
  await handle.flush();
  await form().props.onSubmit({ preventDefault: () => {} });
  await handle.flush();
  assert.equal(postedResetBodies.length, 0);
  assert.match(textOf(handle.tree), /ít nhất 8 ký tự/i);

  // Valid passwords -> 1st attempt gets 409 WORKER_PROVISION_INDETERMINATE
  inputs()[0].props.onChange({ target: { value: "MatKhauMoi@2026" } });
  inputs()[1].props.onChange({ target: { value: "MatKhauMoi@2026" } });
  await handle.flush();
  await form().props.onSubmit({ preventDefault: () => {} });
  await handle.flush();
  assert.equal(postedResetBodies.length, 1);
  assert.ok(
    collectNodes(handle.tree).find(
      (n) => n.props?.["data-testid"] === "worker-reset-indeterminate",
    ),
  );

  // 2nd attempt gets network_error -> retains SAME idempotency_key
  await form().props.onSubmit({ preventDefault: () => {} });
  await handle.flush();
  assert.equal(postedResetBodies.length, 2);
  assert.equal(postedResetBodies[1].idempotency_key, postedResetBodies[0].idempotency_key);

  // 3rd attempt returns 200 replayed: true -> closes dialog with revocation toast
  await form().props.onSubmit({ preventDefault: () => {} });
  await handle.flush();
  assert.equal(postedResetBodies.length, 3);
  assert.equal(postedResetBodies[2].idempotency_key, postedResetBodies[0].idempotency_key);
  assert.equal(successEntryId, row.entry_id);
  assert.equal(closed, true);
  assert.equal(notifications.success.length, 1);
  assert.match(notifications.success[0].title, /thu hồi phiên đăng nhập cũ/);
  handle.unmount();
});

test("Phase 5.3: WorkerDetailDialog root profile patch helpers enforce read-only CCCD in intake, privileged CCCD edit, lock banner, duplicate CCCD 409, inherited docs & sticky safe-area footer", () => {
  const {
    buildRootProfilePatch,
    projectRootProfileForEdit,
    rootProfileEditErrorMessage,
    rootProfileFormFromSnapshot,
  } = Module.createRequire(path.join(repoRoot, "package.json"))(
    "./src/components/direct-entry/worker-detail-dialog.tsx",
  );

  const projected = projectRootProfileForEdit({
    ok: true,
    profile: {
      worker_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      worker_code: "NLD-0000101",
      version: 3,
      display_name: "Nguyễn Văn Gốc",
      gender: "MALE",
      date_of_birth: "1995-02-03",
      national_id: "001234567890",
      national_id_masked: "001******890",
      national_id_issued_at: "2022-01-10",
      national_id_issued_place: "Cục CS QLHC",
      address: "Hà Nội",
      phone: "0901234567",
      cccd_locked: false,
      allowed_actions: {
        can_intake_edit: true,
        can_privileged_edit: true,
        can_privileged_edit_cccd: true,
        can_attach_project: true,
      },
    },
  });
  assert.ok(projected);
  assert.equal(projected.worker_code, "NLD-0000101");

  const form = rootProfileFormFromSnapshot(projected);
  // Intake mode ignores CCCD modifications and only emits personal fields
  const intakeAttempt = buildRootProfilePatch(
    projected,
    { ...form, phone: "0988777666", national_id: "009999999999" },
    false,
  );
  assert.equal(intakeAttempt.ok, true);
  assert.deepEqual(intakeAttempt.patch, { phone: "0988777666" });
  assert.equal("national_id" in intakeAttempt.patch, false);

  // Privileged mode validates 12-digit leading-zero CCCD
  const invalidCccd = buildRootProfilePatch(projected, { ...form, national_id: "000000000000" }, true);
  assert.equal(invalidCccd.ok, false);
  const validPrivileged = buildRootProfilePatch(
    projected,
    { ...form, national_id: "001999888777" },
    true,
  );
  assert.equal(validPrivileged.ok, true);
  assert.deepEqual(validPrivileged.patch, { national_id: "001999888777" });

  // Error mappings for AT-02 & AT-03
  assert.match(rootProfileEditErrorMessage(409, "WORKER_IDENTITY_DUPLICATE_CCCD"), /trùng CCCD|hồ sơ NLĐ khác/);
  assert.match(rootProfileEditErrorMessage(409, "WORKER_CCCD_LOCKED_BY_ACCOUNT"), /khóa/);
  assert.match(rootProfileEditErrorMessage(403, "WORKER_CCCD_IMMUTABLE_IN_INTAKE"), /chế độ cập nhật thông tin cá nhân/);
  assert.match(rootProfileEditErrorMessage(409, "VERSION_CONFLICT"), /tải lại/);

  // Structural checks for Phase 5.3 + R3 unified edit UI elements
  assert.match(dialog, /data-testid="worker-detail-worker-code"/);
  assert.match(dialog, /WORKER_INHERITED_DOCUMENT_LABEL/);
  assert.match(dialog, /WORKER_EPISODE_CONTRACT_LABEL/);
  assert.match(dialog, /workerEpisodeWorkStatusLabel\(/);
  assert.match(dialog, /data-testid="worker-detail-cccd-locked-banner"/);
  assert.match(dialog, /data-testid="worker-detail-edit-btn"/);
  assert.match(dialog, /data-testid="worker-detail-edit-form"/);
  assert.match(dialog, /data-testid="root-edit-change-cccd-btn"/);
  assert.match(dialog, /data-testid="root-edit-cancel-cccd-btn"/);
  assert.doesNotMatch(dialog, /worker-detail-intake-edit-btn|worker-detail-privileged-edit-btn/);
  assert.match(dialog, /data-testid="worker-detail-sticky-footer"/);
  assert.match(dialog, /env\(safe-area-inset-bottom\)/);
});

test("R3: WorkerDetailDialog unified edit merges intake + privileged edit, gates Đổi số CCCD, and routes PATCH vs privileged-edit", () => {
  const {
    projectRootProfileForEdit,
    resolveRootEditSubmissionPlan,
    rootProfileFormFromSnapshot,
  } = Module.createRequire(path.join(repoRoot, "package.json"))(
    "./src/components/direct-entry/worker-detail-dialog.tsx",
  );

  const baseProfile = {
    worker_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    worker_code: "NLD-0000101",
    version: 3,
    display_name: "Nguyễn Văn Gốc",
    gender: "MALE",
    date_of_birth: "1995-02-03",
    national_id: "001234567890",
    national_id_masked: "001******890",
    national_id_issued_at: "2022-01-10",
    national_id_issued_place: "Cục CS QLHC",
    address: "Hà Nội",
    phone: "0901234567",
    cccd_locked: false,
    allowed_actions: {
      can_intake_edit: true,
      can_privileged_edit: true,
      can_privileged_edit_cccd: true,
      can_attach_project: true,
    },
  };

  // 1) Admin with both intake + privileged CCCD edit: without clicking Đổi số CCCD -> PATCH, no reason needed
  const fullSnap = projectRootProfileForEdit({ ok: true, profile: baseProfile });
  const fullForm = rootProfileFormFromSnapshot(fullSnap);
  const personalPlan = resolveRootEditSubmissionPlan({
    snapshot: fullSnap,
    form: { ...fullForm, phone: "0988111222" },
    changingCccd: false,
    cccdLocked: false,
  });
  assert.deepEqual(personalPlan, {
    canEditCccd: true,
    isCccdChanging: false,
    isPrivileged: false,
    showReason: false,
  });

  // 2) Clicking Đổi số CCCD reveals reason; changing CCCD routes to privileged-edit
  const cccdOpenNoChangePlan = resolveRootEditSubmissionPlan({
    snapshot: fullSnap,
    form: fullForm,
    changingCccd: true,
    cccdLocked: false,
  });
  assert.equal(cccdOpenNoChangePlan.showReason, true);
  assert.equal(cccdOpenNoChangePlan.isPrivileged, false);

  const cccdChangedPlan = resolveRootEditSubmissionPlan({
    snapshot: fullSnap,
    form: { ...fullForm, national_id: "001999888777" },
    changingCccd: true,
    cccdLocked: false,
  });
  assert.deepEqual(cccdChangedPlan, {
    canEditCccd: true,
    isCccdChanging: true,
    isPrivileged: true,
    showReason: true,
  });

  // 3) Locked CCCD disables Đổi số CCCD
  const lockedPlan = resolveRootEditSubmissionPlan({
    snapshot: fullSnap,
    form: { ...fullForm, national_id: "001999888777" },
    changingCccd: true,
    cccdLocked: true,
  });
  assert.equal(lockedPlan.canEditCccd, false);
  assert.equal(lockedPlan.isCccdChanging, false);
  assert.equal(lockedPlan.showReason, false);

  // 4) Actor with only can_privileged_edit (lacks can_intake_edit) requires reason and routes to privileged-edit
  const privOnlySnap = projectRootProfileForEdit({
    ok: true,
    profile: {
      ...baseProfile,
      allowed_actions: {
        can_intake_edit: false,
        can_privileged_edit: true,
        can_privileged_edit_cccd: false,
        can_attach_project: false,
      },
    },
  });
  const privOnlyPlan = resolveRootEditSubmissionPlan({
    snapshot: privOnlySnap,
    form: rootProfileFormFromSnapshot(privOnlySnap),
    changingCccd: false,
    cccdLocked: false,
  });
  assert.deepEqual(privOnlyPlan, {
    canEditCccd: false,
    isCccdChanging: false,
    isPrivileged: true,
    showReason: true,
  });
});

test("Part 3C: WorkerDetailDialog uses flex-column non-overlapping footer, StatusBadge for work status, and DD/MM/YYYY date formatting", () => {
  const shellCss = readFileSync(
    new URL("./direct-entry-shell.module.css", import.meta.url),
    "utf8",
  );
  // Flex-column shell with dedicated scrollable body & compact right-aligned non-sticky footer
  assert.match(
    shellCss,
    /\.documentsDialog\[data-testid="worker-detail-dialog"\]\s*\{[\s\S]*overflow:\s*hidden;[\s\S]*padding:\s*0;/,
  );
  assert.match(dialog, /<header className="shrink-0 border-b border-border bg-surface/);
  assert.match(
    dialog,
    /data-testid="worker-detail-scroll-body"\s+className="min-h-0 flex-1 overflow-y-auto/,
  );
  assert.match(
    dialog,
    /<footer\s+data-testid="worker-detail-sticky-footer"\s+className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-surface/,
  );
  assert.doesNotMatch(dialog, /sticky bottom-0/);
  assert.doesNotMatch(dialog, /styles\.drawerActions/);

  // Work status badge tone mapping
  assert.match(dialog, /import \{ StatusBadge, type BadgeTone \} from "@\/components\/ui\/badge"/);
  assert.match(dialog, /<StatusBadge tone=\{workStatusTone\} dot>/);
  assert.match(dialog, /if \(status === "OFF"\) return "neutral"/);
  assert.match(dialog, /status === "UNCONFIRMED" \|\| \(status === "ON" && confirmationStatus === "PENDING"\)/);
  assert.match(dialog, /if \(status === "ON"\) return "success"/);

  // All displayed dates use formatVnDate / formatVnDateTime
  assert.match(dialog, /formatVnDate\(displayDob, "Chưa khai báo"\)/);
  assert.match(dialog, /formatVnDate\(displayIssuedAt, "Chưa khai báo"\)/);
  assert.match(dialog, /formatVnDate\(row\.first_work_date\)/);
  assert.match(dialog, /formatVnDate\(detail\.employment\.effective_date\)/);
  assert.match(dialog, /formatVnDateTime\(detail\.createdAt\)/);
});

test("R3: WorkerAccountProvisionControl & WorkerAccountQuickCreate use root-profile endpoints when workerId is present and surface root reconciliation reasons", async () => {
  const WORKER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const requests = [];
  const provisionedCalls = [];
  let reloaded = 0;

  // 1) Root-profile NEEDS_RECONCILIATION surfaces exact Vietnamese blocking messages (PROFILE_NOT_VERIFIED, ACCOUNT_MAPPING_REVIEW_REQUIRED, etc.)
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), method: init?.method ?? "GET" });
    return Response.json(
      {
        ok: true,
        status: {
          worker_id: WORKER_ID,
          worker_code: "NLD-0000343",
          profile_version: 4,
          identity_status: "LEGACY_UNVERIFIED",
          display_name: "Lê Thị Hồ Sơ Gốc",
          cccd_masked: "********0343",
          cccd_last4: "0343",
          cccd_valid: true,
          ui_state: "NEEDS_RECONCILIATION",
          can_provision: true,
          account_linked: false,
          reconciliation_reasons: ["PROFILE_NOT_VERIFIED", "ACCOUNT_MAPPING_REVIEW_REQUIRED"],
          eligible_episode_count: 1,
          verified_episode_count: 0,
          existing_account: null,
        },
      },
      { status: 200 },
    );
  };

  let handle = mount(
    WorkerAccountProvisionControl,
    baseProps({
      workerId: WORKER_ID,
      profileVersion: 4,
      onReloadProfile: () => {
        reloaded += 1;
      },
      onProvisioned: (entryId, workerId) => provisionedCalls.push({ entryId, workerId }),
    }),
  );
  await handle.flush();
  assert.equal(requests[0].url, `/api/direct-entry/worker-profiles/${WORKER_ID}/worker-account`);
  const blockedText = textOf(handle.tree);
  assert.match(blockedText, /Hồ sơ gốc chưa được xác minh CCCD/);
  assert.match(blockedText, /Tài khoản NLĐ cũ theo số CCCD này đang cần đối chiếu lại/);
  handle.unmount();

  // 2) Eligible root profile provisions via /worker-profiles/:id/worker-account/provision, shows NLD code, and calls onProvisioned + onReloadProfile
  requests.length = 0;
  let profileStatus = {
    worker_id: WORKER_ID,
    worker_code: "NLD-0000343",
    profile_version: 4,
    identity_status: "VERIFIED",
    display_name: "Lê Thị Hồ Sơ Gốc",
    cccd_masked: "********0343",
    cccd_last4: "0343",
    cccd_valid: true,
    ui_state: "NOT_CREATED",
    can_provision: true,
    account_linked: false,
    reconciliation_reasons: [],
    eligible_episode_count: 0,
    verified_episode_count: 0,
    existing_account: null,
  };
  globalThis.fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ url: String(url), method, body });
    if (method === "GET") {
      return Response.json({ ok: true, status: profileStatus }, { status: 200 });
    }
    profileStatus = {
      ...profileStatus,
      ui_state: "ALREADY_CREATED",
      account_linked: true,
      existing_account: {
        worker_account_id: "20000000-0000-4000-8000-000000000299",
        app_user_id: "30000000-0000-4000-8000-000000000399",
        display_name: "Lê Thị Hồ Sơ Gốc",
        cccd_masked: "********0343",
        cccd_last4: "0343",
        account_state: "ACTIVE",
        must_change_password: true,
        activated_at: "2026-12-07T01:00:00.000Z",
        password_changed_at: null,
        locked_at: null,
        lock_reason: null,
        version: 1,
        verified_episode_count: 0,
      },
    };
    return Response.json(
      {
        ok: true,
        provision: {
          mode: "PROVISION_AUTH",
          worker_account_id: "20000000-0000-4000-8000-000000000299",
          worker_id: WORKER_ID,
          worker_code: "NLD-0000343",
          profile_version: 4,
          identity_status: "VERIFIED",
          app_user_id: "30000000-0000-4000-8000-000000000399",
          entry_id: null,
          link_id: null,
          cccd_masked: "********0343",
          cccd_last4: "0343",
          display_name: "Lê Thị Hồ Sơ Gốc",
          account_state: "ACTIVE",
          must_change_password: true,
          activated_at: "2026-12-07T01:00:00.000Z",
          auto_links_created_count: 0,
          resumed: false,
        },
      },
      { status: 200 },
    );
  };

  handle = mount(
    WorkerAccountProvisionControl,
    baseProps({
      workerId: WORKER_ID,
      profileVersion: 4,
      onReloadProfile: () => {
        reloaded += 1;
      },
      onProvisioned: (entryId, workerId) => provisionedCalls.push({ entryId, workerId }),
    }),
  );
  await handle.flush();
  const provisionBtn = collectNodes(handle.tree).find(
    (n) => textOf(n).includes("Tạo tài khoản NLĐ") && typeof n.props.onClick === "function",
  );
  assert.ok(provisionBtn);
  provisionBtn.props.onClick();
  await handle.flush();

  const rootDialogNode = collectNodes(handle.tree).find(
    (n) => n.type === WorkerAccountProvisionDialog,
  );
  assert.ok(rootDialogNode?.props?.target);
  const rootDialogHandle = mount(WorkerAccountProvisionDialog, rootDialogNode.props);
  await rootDialogHandle.flush();
  const rootForm = collectNodes(rootDialogHandle.tree).find((n) => n.type === "form");
  await rootForm.props.onSubmit({ preventDefault() {} });
  await rootDialogHandle.flush();
  await handle.flush();

  const postReq = requests.find((r) => r.method === "POST");
  assert.ok(postReq);
  assert.equal(postReq.url, `/api/direct-entry/worker-profiles/${WORKER_ID}/worker-account/provision`);
  assert.equal(postReq.body.expected_profile_version, 4);
  assert.match(textOf(handle.tree), /Mã NLĐ:\s*NLD-0000343/);
  assert.equal(reloaded, 1);
  assert.deepEqual(provisionedCalls, [{ entryId: baseProps().entryId, workerId: WORKER_ID }]);
  rootDialogHandle.unmount();
  handle.unmount();

  // 3) WorkerAccountQuickCreate uses root-profile provision when worker_id & worker_profile_version are present
  requests.length = 0;
  const quickCreated = [];
  const quickHandle = mount(WorkerAccountQuickCreate, {
    row: {
      entry_id: baseProps().entryId,
      entry_version: 2,
      display_name: "Lê Thị Hồ Sơ Gốc",
      worker_account_state: "AVAILABLE",
      worker_id: WORKER_ID,
      worker_code: "NLD-0000343",
      worker_profile_version: 4,
    },
    className: "btn",
    onCreated: (entryId, verifiedLink, workerId) =>
      quickCreated.push({ entryId, verifiedLink, workerId }),
  });
  const quickBtn = collectNodes(quickHandle.tree).find((n) => n.type === "button");
  quickBtn.props.onClick();
  await quickHandle.flush();
  const quickDialogNode = collectNodes(quickHandle.tree).find(
    (n) => n.type === WorkerAccountProvisionDialog,
  );
  const quickDialogHandle = mount(WorkerAccountProvisionDialog, quickDialogNode.props);
  await quickDialogHandle.flush();
  const quickForm = collectNodes(quickDialogHandle.tree).find((n) => n.type === "form");
  await quickForm.props.onSubmit({ preventDefault() {} });
  await quickDialogHandle.flush();
  assert.equal(
    requests[0].url,
    `/api/direct-entry/worker-profiles/${WORKER_ID}/worker-account/provision`,
  );
  assert.equal(requests[0].body.expected_profile_version, 4);
  assert.deepEqual(quickCreated, [
    { entryId: baseProps().entryId, verifiedLink: true, workerId: WORKER_ID },
  ]);
  quickDialogHandle.unmount();
  quickHandle.unmount();
});

test("PR #165: ResetPasswordDialog has 1-click hrp12345 button & ProvisionControl wires Admin username manager", async () => {
  const row = {
    entry_id: baseProps().entryId,
    entry_version: 5,
    display_name: "Nguyễn Văn Default PW",
  };
  globalThis.fetch = async () =>
    Response.json({ ok: true, status: WORKER_PORTAL_UI_FIXTURES.statusAlreadyLinked }, { status: 200 });

  const resetHandle = mount(WorkerAccountResetPasswordDialog, {
    row,
    onOpenChange: () => {},
  });
  await resetHandle.flush();
  const quickPwBtn = collectNodes(resetHandle.tree).find(
    (n) => n.props?.["data-testid"] === "worker-reset-use-default-pw",
  );
  assert.ok(quickPwBtn, "Phải có nút Dùng MK mặc định (hrp12345)");
  quickPwBtn.props.onClick();
  await resetHandle.flush();
  const pwInputs = collectNodes(resetHandle.tree).filter((n) => n.type === "input");
  assert.equal(pwInputs.length, 2);
  assert.equal(pwInputs[0].props.value, "hrp12345");
  assert.equal(pwInputs[1].props.value, "hrp12345");
  resetHandle.unmount();

  assert.match(provisionControlSource, /submitAdminSetWorkerUsername/);
  assert.match(provisionControlSource, /data-testid="worker-username-edit-btn"/);
  assert.match(provisionControlSource, /data-testid="worker-username-input"/);
  assert.match(provisionControlSource, /data-testid="worker-provision-copy-btn"/);
});

test("WorkerDetailDialog uses 'Mã đợt' labels in Dialog.Description (linked & unlinked) and <dl>, with zero 'Mã đợt cũ'", () => {
  assert.doesNotMatch(dialog, /Mã đợt cũ/);
  assert.match(
    dialog,
    /Mã NLĐ: <strong data-testid="worker-detail-worker-code">\{row\.worker_code\}<\/strong>\s*\{" · "\}Mã đợt: <strong>\{row\.employee_code\}<\/strong>/,
  );
  assert.match(
    dialog,
    /\)\s*:\s*\(\s*<>\s*Mã đợt: <strong>\{row\.employee_code\}<\/strong>\s*<\/>\s*\)/,
  );
  assert.match(dialog, /<dt>Mã đợt<\/dt>/);
});

test("PR104 Item 5.2: WorkerDetailDialog handles national_id=null + national_id_masked smoothly", () => {
  assert.match(
    dialog,
    /rootProfile\?\.national_id \?\? detail\.worker\.national_id \?\? rootProfile\?\.national_id_masked \?\? null/,
  );
  assert.match(
    dialog,
    /rootProfile\.national_id \?\? rootProfile\.national_id_masked \?\? "Chưa khai báo"/,
  );
});

test("PR104 Acceptance Fix: masked phone in root profile edit omits blank unchanged phone, rejects '*', and updates real phone", () => {
  const snap = projectRootProfileForEdit({
    ok: true,
    profile: {
      worker_id: "11111111-2222-4333-8444-555555555555",
      worker_code: "NLD-0003999",
      version: 2,
      display_name: "Trần Văn Ngoài Phạm Vi",
      gender: "MALE",
      date_of_birth: "1995-05-05",
      national_id: null,
      national_id_masked: "001******789",
      national_id_issued_at: null,
      national_id_issued_place: null,
      address: "Vĩnh Phúc",
      phone: "09****3456",
      phone_masked: true,
      cccd_locked: false,
      allowed_actions: {
        can_intake_edit: true,
        can_privileged_edit: false,
        can_privileged_edit_cccd: false,
        can_attach_project: true,
      },
    },
  });
  assert.ok(snap);
  assert.equal(snap.phone_masked, true);

  const form = rootProfileFormFromSnapshot(snap);
  assert.equal(form.phone, "", "Masked phone must not prefill asterisk placeholder into input");

  const addrOnly = buildRootProfilePatch(snap, { ...form, address: "Bình Xuyên, Vĩnh Phúc" }, false);
  assert.equal(addrOnly.ok, true);
  assert.deepEqual(addrOnly.patch, { address: "Bình Xuyên, Vĩnh Phúc" });

  const badMask = buildRootProfilePatch(snap, { ...form, phone: "09****9999" }, false);
  assert.equal(badMask.ok, false);

  const newPhone = buildRootProfilePatch(snap, { ...form, phone: "0988112233" }, false);
  assert.equal(newPhone.ok, true);
  assert.deepEqual(newPhone.patch, { phone: "0988112233" });
});

test("PR #132 Borrowed CCCD: WorkerDetailDialog displays Mượn CCCD badge & section, edits/clears via privileged-edit, and has zero borrowed_reason", () => {
  assert.doesNotMatch(dialog, /borrowed_reason/);
  assert.match(dialog, /data-testid="worker-detail-header-borrowed-badge"/);
  assert.match(dialog, /data-testid="worker-detail-borrowed-section"/);
  assert.match(dialog, /data-testid="worker-detail-borrowed-badge"/);
  assert.match(dialog, /data-testid="worker-detail-borrowed-holder-name"/);
  assert.match(dialog, /data-testid="worker-detail-borrowed-holder-cccd"/);
  assert.match(dialog, /data-testid="worker-detail-borrowed-edit-btn"/);
  assert.match(dialog, /data-testid="worker-detail-borrowed-form"/);
  assert.match(dialog, /data-testid="worker-detail-borrowed-checkbox"/);
  assert.match(dialog, /data-testid="worker-detail-borrowed-name-input"/);
  assert.match(dialog, /data-testid="worker-detail-borrowed-cccd-input"/);
  assert.match(dialog, /BORROWED_CCCD_HELPER_NOTE/);
  assert.match(dialog, /validateBorrowedCccdFields/);
  assert.match(dialog, /formatBorrowedCccdBadge/);
  assert.match(dialog, /is_borrowed_id:\s*validated\.is_borrowed_id/);
  assert.match(dialog, /borrowed_holder_full_name:\s*validated\.borrowed_holder_full_name/);
  assert.match(dialog, /borrowed_holder_cccd:\s*validated\.borrowed_holder_cccd/);
  assert.match(dialog, /row\.allowed_actions\.direct_edit === true/);

  const { borrowedCccdEditErrorMessage } = Module.createRequire(
    path.join(repoRoot, "package.json"),
  )("./src/components/direct-entry/worker-detail-dialog.tsx");
  assert.match(
    borrowedCccdEditErrorMessage(400, "BORROWED_HOLDER_NAME_REQUIRED"),
    /Họ tên người cho mượn CCCD/,
  );
  assert.match(
    borrowedCccdEditErrorMessage(400, "BORROWED_HOLDER_CCCD_INVALID"),
    /12 chữ số/,
  );
  assert.match(
    borrowedCccdEditErrorMessage(409, "VERSION_CONFLICT"),
    /tải lại/,
  );
});
