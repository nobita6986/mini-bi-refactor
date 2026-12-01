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

test("W2S1: quyền chỉ đến từ capability server-resolved, không suy từ tab/role; Xem chi tiết chỉ đọc", () => {
  assert.match(operations, /actor\?\.capabilities\.includes\("document_upload"\) === true/);
  const proposeDrawerCall = operations.match(/<ProposeDrawer[\s\S]*?\n      \/>/)?.[0] ?? "";
  const detailDialogCall = operations.match(/<WorkerDetailDialog[\s\S]*?\n      \/>/)?.[0] ?? "";
  assert.match(proposeDrawerCall, /canUploadDocuments=\{canUploadDocuments\}/);
  assert.doesNotMatch(detailDialogCall, /canUploadDocuments/);
  assert.doesNotMatch(dialog, /canUploadDocuments/);
  assert.match(dialog, /canUpload=\{false\}/);
  assert.doesNotMatch(dialog, /type="file"|privileged-edit|change-requests/);
  assert.doesNotMatch(dialog, /\.role\b/);
  assert.doesNotMatch(dialog, /allowed_actions\.view_pii/);
});

test("W2S1: dialog dùng đúng projection server, không gọi API/RPC trực tiếp hay gọi nhiều nguồn", () => {
  assert.match(dialog, /fetchWorkerDetail\(row\.entry_id, fetch\)/);
  assert.doesNotMatch(dialog, /fetch\("\/api/);
  assert.doesNotMatch(dialog, /\.rpc\(/);
  assert.doesNotMatch(dialog, /storage_key|X-Amz|signedUrl|signed_url/);
  assert.doesNotMatch(dialog, /from "next\/image"/);
  assert.doesNotMatch(dialog, /redacted|presenceOnly|view_pii|view_payment/);
  assert.match(dialog, /detail\.worker\.national_id/);
  assert.match(dialog, /detail\.worker\.date_of_birth/);
  assert.match(dialog, /Thời gian nhập liệu/);
  assert.match(dialog, /formatHcmDateTime\(detail\.createdAt\)/);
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
  assert.doesNotMatch(dialog, /fetch\("\/api\/direct-entry/);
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

test("NLD Wave 1: WorkerDetailDialog tích hợp WorkerAccountProvisionControl giữ nguyên boundary và không lộ mật khẩu/CCCD", () => {
  assert.match(dialog, /import \{[\s\S]*WorkerAccountProvisionControl[\s\S]*\} from "\.\/worker-account-provision-control"/);
  assert.match(dialog, /<WorkerAccountProvisionControl/);
  assert.match(dialog, /entryId=\{detail\.entryId\}/);
  assert.match(dialog, /entryVersion=\{detail\.entryVersion\}/);
  assert.match(dialog, /fallbackSummary=\{fallbackSummary\}/);
  assert.match(dialog, /onReloadProfile=\{\(\) => \{ setState\("loading"\); setReloadKey\(\(v\) => v \+ 1\); \}\}/);
  assert.match(dialog, /maskWorkerCccd\(detail\.worker\.national_id\)/);
  assert.match(dialog, /maskWorkerPhone\(detail\.worker\.phone\)/);

  assert.match(provisionControlSource, /data-testid="worker-account-provision-section"/);
  assert.match(provisionControlSource, /fetchWorkerProvisionStatus/);
  assert.match(provisionControlSource, /submitWorkerAccountProvision/);
  assert.match(provisionControlSource, /FormDialog/);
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
const { WorkerAccountProvisionControl, maskWorkerPhone } = Module.createRequire(
  path.join(repoRoot, "package.json"),
)("./src/components/direct-entry/worker-account-provision-control.tsx");
const { WORKER_PORTAL_UAT_FIXTURES } = Module.createRequire(
  path.join(repoRoot, "package.json"),
)("./src/lib/worker-portal/fixtures.ts");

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
  const f1 = WORKER_PORTAL_UAT_FIXTURES.scenario1ProvisionSuccess;
  return {
    entryId: f1.entryId,
    entryVersion: f1.statusBefore.entry_version,
    fallbackSummary: {
      ...f1.statusBefore.verification_summary,
      // Simulate raw phone/CCCD passed via fallback to verify component always masks them
      masked_phone: "0909120901",
      masked_cccd: "001204001234",
    },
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

test("NLD Wave 1: endpoint trả disabled (404 / tắt cờ) thì ẩn sạch mà không gây lỗi", async () => {
  globalThis.fetch = async () =>
    Response.json({ ok: false, code: "WORKER_PORTAL_DISABLED" }, { status: 404 });

  const handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  assert.equal(handle.tree, null);
  handle.unmount();
});

test("NLD Wave 1: ELIGIBLE + checkbox gate bắt buộc + bảng đối chiếu mask CCCD/SĐT + màn kết quả bàn giao không lộ mật khẩu/CCCD", async () => {
  const f1 = WORKER_PORTAL_UAT_FIXTURES.scenario1ProvisionSuccess;
  const requests = [];
  const syntheticLeakedPass = "SYNTHETIC_LEAKED_INIT_PW";
  const syntheticRawCccd = "001204001234";

  globalThis.fetch = async (url, init) => {
    requests.push({ url, method: init?.method, body: init?.body ? JSON.parse(init.body) : null });
    if (init?.method === "GET") {
      return Response.json(f1.statusBefore, { status: 200 });
    }
    return Response.json(
      {
        ...f1.result,
        default_password: syntheticLeakedPass,
        raw_cccd: syntheticRawCccd,
      },
      { status: 200 },
    );
  };

  assert.equal(maskWorkerPhone("0909120901"), "••••••0901");

  const handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();

  let renderedText = textOf(handle.tree);
  assert.match(renderedText, /Chưa cấp tài khoản/);
  assert.match(renderedText, /••••••••1234/);
  assert.equal(renderedText.includes(syntheticRawCccd), false);

  const openBtn = collectNodes(handle.tree).find(
    (n) => textOf(n).includes("Tạo tài khoản NLĐ") && typeof n.props.onClick === "function",
  );
  assert.ok(openBtn, "Phải có nút Tạo tài khoản NLĐ");
  assert.equal(Boolean(openBtn.props.disabled), false);

  // Open confirmation dialog
  openBtn.props.onClick();
  await handle.flush();

  const dialogNode = collectNodes(handle.tree).find(
    (n) => n.props?.dataTestId === "worker-account-provision-dialog",
  );
  assert.ok(dialogNode?.props?.open, "FormDialog phải mở sau khi bấm Tạo tài khoản NLĐ");

  const dialogText = textOf(dialogNode);
  assert.match(dialogText, /Nguyễn Văn Mẫu 01/);
  assert.match(dialogText, /hrp-2026-900001/);
  assert.match(dialogText, /Dự án Mẫu Bắc/);
  assert.match(dialogText, /12\/05\/1995/);
  assert.match(dialogText, /••••••0901/);
  assert.match(dialogText, /••••••••1234/);
  assert.equal(dialogText.includes(syntheticRawCccd), false);

  const checkbox = collectNodes(dialogNode).find(
    (n) => n.type === "input" && n.props?.type === "checkbox",
  );
  assert.ok(checkbox, "Phải có checkbox Đã đối chiếu đúng CCCD");
  assert.equal(checkbox.props["aria-required"], "true");
  assert.equal(checkbox.props.checked, false);

  let submitBtn = collectNodes(dialogNode).find(
    (n) => n.props?.type === "submit",
  );
  assert.ok(submitBtn);
  assert.equal(submitBtn.props.disabled, true, "Nút gửi phải bị khóa khi chưa tích checkbox");

  // Tick checkbox -> submit button unlocks
  checkbox.props.onChange({ currentTarget: { checked: true } });
  await handle.flush();

  const formNode = collectNodes(handle.tree).find((n) => n.type === "form");
  submitBtn = collectNodes(formNode).find((n) => n.props?.type === "submit");
  assert.equal(submitBtn.props.disabled, false, "Nút gửi phải mở khóa sau khi tích checkbox");

  await formNode.props.onSubmit({ preventDefault: () => {} });
  await handle.flush();

  assert.equal(requests.length, 2);
  assert.equal(requests[1].method, "POST");
  assert.equal(requests[1].body.expected_entry_version, 3);
  assert.equal(requests[1].body.cccd_verified, true);
  assert.ok(typeof requests[1].body.idempotency_key === "string" && requests[1].body.idempotency_key.length > 0);

  // Result screen: handover instructions present, zero password/raw CCCD leakage
  const resultDialog = collectNodes(handle.tree).find(
    (n) => n.props?.dataTestId === "worker-account-provision-dialog",
  );
  const resultText = textOf(resultDialog);
  assert.match(resultText, /\/login/);
  assert.match(resultText, /NLĐ/);
  assert.match(resultText, /Số CCCD 12 số/);
  assert.match(resultText, /số\s*0\s*đầu/i);
  assert.match(resultText, /mật khẩu ban đầu theo quy trình nội bộ/i);
  assert.match(resultText, /Tài khoản/);
  assert.match(resultText, /••••••••1234/);
  assert.equal(resultText.includes(syntheticLeakedPass), false);
  assert.equal(resultText.includes(syntheticRawCccd), false);
  assert.equal(notifications.success.length, 1);

  // Underlying status updated to ALREADY_PROVISIONED
  renderedText = textOf(handle.tree);
  assert.match(renderedText, /Chờ đổi mật khẩu/);
  handle.unmount();
});

test("NLD Wave 1: 409 stale-profile (ENTRY_VERSION_CONFLICT & WORKER_PROFILE_CHANGED) -> tự bỏ tick checkbox & nút Tải lại hồ sơ", async () => {
  const f1 = WORKER_PORTAL_UAT_FIXTURES.scenario1ProvisionSuccess;
  for (const conflictCode of ["ENTRY_VERSION_CONFLICT", "WORKER_PROFILE_CHANGED"]) {
    let reloaded = false;
    globalThis.fetch = async (_url, init) => {
      if (init?.method === "GET") {
        return Response.json(f1.statusBefore, { status: 200 });
      }
      return Response.json({ ok: false, code: conflictCode }, { status: 409 });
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

    const openBtn = collectNodes(handle.tree).find(
      (n) => textOf(n).includes("Tạo tài khoản NLĐ") && typeof n.props?.onClick === "function",
    );
    assert.ok(openBtn, "Phải có nút Tạo tài khoản NLĐ");
    openBtn.props.onClick();
    await handle.flush();

    const checkboxBefore = collectNodes(handle.tree).find(
      (n) => n.type === "input" && n.props?.type === "checkbox",
    );
    checkboxBefore.props.onChange({ currentTarget: { checked: true } });
    await handle.flush();

    const formNode = collectNodes(handle.tree).find((n) => n.type === "form");
    await formNode.props.onSubmit({ preventDefault: () => {} });
    await handle.flush();

    const checkboxAfter = collectNodes(handle.tree).find(
      (n) => n.type === "input" && n.props?.type === "checkbox",
    );
    assert.equal(checkboxAfter.props.checked, false, `Phải tự động bỏ tích checkbox khi gặp 409 (${conflictCode})`);

    const submitBtnAfter = collectNodes(handle.tree).find((n) => n.props?.type === "submit");
    assert.equal(submitBtnAfter.props.disabled, true);

    const dialogText = textOf(handle.tree);
    assert.match(
      dialogText,
      /Hồ sơ vừa thay đổi trong lúc xem\. Vui lòng tải lại hồ sơ và đối chiếu lại CCCD\./,
    );

    const reloadBtn = collectNodes(handle.tree).find(
      (n) => textOf(n).includes("Tải lại hồ sơ") && typeof n.props.onClick === "function",
    );
    assert.ok(reloadBtn, "Phải có nút Tải lại hồ sơ");
    reloadBtn.props.onClick();
    await handle.flush();
    assert.equal(reloaded, true);

    handle.unmount();
  }
});

test("NLD Wave 1: ALREADY_PROVISIONED hiển thị đúng badge theo account_state và masked_cccd, không lộ mật khẩu", async () => {
  const base = WORKER_PORTAL_UAT_FIXTURES.scenario1ProvisionSuccess.statusAfter;
  const cases = [
    { account_state: "ACTIVE", expectedLabel: "Đang hoạt động" },
    { account_state: "ACTIVE_MUST_CHANGE_PASSWORD", expectedLabel: "Chờ đổi mật khẩu" },
    { account_state: "SUSPENDED", expectedLabel: "Tạm khóa" },
  ];

  for (const c of cases) {
    globalThis.fetch = async () =>
      Response.json(
        {
          ...base,
          account_state: c.account_state,
          masked_cccd: "••••••••8901",
        },
        { status: 200 },
      );

    const handle = mount(WorkerAccountProvisionControl, baseProps());
    await handle.flush();
    const text = textOf(handle.tree);
    assert.match(text, new RegExp(c.expectedLabel));
    assert.match(text, /••••••••8901/);
    assert.equal(text.includes("default_password"), false);
    const provisionBtn = collectNodes(handle.tree).find((n) =>
      textOf(n).includes("Tạo tài khoản NLĐ"),
    );
    assert.equal(provisionBtn, undefined);
    handle.unmount();
  }
});

test("NLD Wave 1: MISSING_CCCD cảnh báo rõ và khóa nút tạo tài khoản", async () => {
  const missing = WORKER_PORTAL_UAT_FIXTURES.scenario2ProvisionBlocked.missingCccd;
  globalThis.fetch = async () => Response.json(missing, { status: 200 });

  const handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();

  const text = textOf(handle.tree);
  assert.match(text, /Thiếu CCCD hợp lệ/);
  assert.match(text, /chưa có số CCCD/i);

  const lockedBtn = collectNodes(handle.tree).find(
    (n) => textOf(n).includes("Tạo tài khoản NLĐ") && "disabled" in (n.props ?? {}),
  );
  assert.ok(lockedBtn);
  assert.equal(lockedBtn.props.disabled, true);
  handle.unmount();
});

test("NLD Wave 1: CONFLICT_REVIEW_REQUIRED hiện conflict_reason và khóa nút tạo tài khoản", async () => {
  const conflict = WORKER_PORTAL_UAT_FIXTURES.scenario2ProvisionBlocked.conflictReviewRequired;
  globalThis.fetch = async () => Response.json(conflict, { status: 200 });

  const handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();

  const text = textOf(handle.tree);
  assert.match(text, /Cần đối soát trùng CCCD/);
  assert.match(text, /CCCD trùng với hồ sơ khác chưa hợp nhất/);

  const lockedBtn = collectNodes(handle.tree).find(
    (n) => textOf(n).includes("Tạo tài khoản NLĐ") && "disabled" in (n.props ?? {}),
  );
  assert.ok(lockedBtn);
  assert.equal(lockedBtn.props.disabled, true);
  handle.unmount();
});

test("NLD Wave 1: FORBIDDEN (eligibility FORBIDDEN & HTTP 403) thông báo rõ không đủ quyền", async () => {
  const forbiddenStatus = WORKER_PORTAL_UAT_FIXTURES.scenario3Forbidden.provisionForbiddenStatus;
  globalThis.fetch = async () => Response.json(forbiddenStatus, { status: 200 });

  let handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  assert.match(textOf(handle.tree), /không đủ quyền tạo tài khoản NLĐ/i);
  assert.equal(
    collectNodes(handle.tree).find((n) => textOf(n).includes("Tạo tài khoản NLĐ")),
    undefined,
  );
  handle.unmount();

  globalThis.fetch = async () =>
    Response.json({ ok: false, code: "WORKER_FORBIDDEN" }, { status: 403 });
  handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  assert.match(textOf(handle.tree), /không đủ quyền tạo tài khoản NLĐ/i);
  handle.unmount();
});

test("NLD Wave 1: 401 session_expired hiển thị thông điệp đã sanitize", async () => {
  globalThis.fetch = async () =>
    Response.json({ ok: false, code: "AUTH_UNAUTHENTICATED" }, { status: 401 });

  const handle = mount(WorkerAccountProvisionControl, baseProps());
  await handle.flush();
  assert.match(textOf(handle.tree), /Phiên đăng nhập đã hết hạn/i);
  handle.unmount();
});
