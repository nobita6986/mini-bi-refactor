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
  createContext(defaultValue) {
    const ctx = { _currentValue: defaultValue };
    ctx.Provider = ({ value, children }) => {
      ctx._currentValue = value;
      return children;
    };
    return ctx;
  },
  useContext(ctx) {
    return ctx._currentValue;
  },
  useSyncExternalStore(_subscribe, getSnapshot) {
    return getSnapshot();
  },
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
    if (!instance.slots[index]) {
      instance.slots[index] = { value: { current: initial } };
    }
    return instance.slots[index].value;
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
  AppShellChromePlacementProvider,
} = Module.createRequire(path.join(repoRoot, "package.json"))(
  "./src/components/app-shell/chrome-placement-context.tsx",
);
const {
  APPROVAL_NOTIFICATIONS_CHANGED_EVENT,
  CRM_NOTIFICATIONS_CHANGED_EVENT,
  TransferNotificationsControl,
  WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT,
  formatApprovalNotificationText,
  formatTransferNotificationTime,
  getNotificationKindLabel,
  mergeUnifiedNotifications,
  projectApprovalNotificationsPayload,
  projectCrmNotificationsPayload,
  projectTransferNotificationsPayload,
  sanitizeApprovalDeepLink,
  sanitizeCrmDeepLink,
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

const CRM_NOTIF_APPT_ID = "55555555-5555-4555-8555-555555555555";
const CRM_NOTIF_DISPUTE_OPEN_ID = "66666666-6666-4666-8666-666666666666";
const CRM_NOTIF_DISPUTE_RESOLVED_ID = "77777777-7777-4777-8777-777777777777";

function makeCrmNotification(overrides = {}) {
  return {
    notification_id: CRM_NOTIF_APPT_ID,
    kind: "PROJECT_APPOINTMENT",
    care_cycle_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    appointment_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    dispute_id: null,
    project_id: "PRJ_CRM_1",
    title: "Lịch hẹn mới tại Dự án Alpha",
    body: "Ứng viên Trần Thị B hẹn phỏng vấn lúc 09:00.",
    deep_link_path: "/crm/leads?care_cycle_id=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    is_read: false,
    read_at: null,
    created_at: "2026-12-10T08:00:00.000Z",
    ...overrides,
  };
}

test("CRM pure helpers: projectCrmNotificationsPayload validates contract, sanitizes deep links, maps kind labels, and merges sorted desc", () => {
  assert.equal(CRM_NOTIFICATIONS_CHANGED_EVENT, "bi:crm-notifications-changed");
  assert.equal(WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT, "bi:worker-transfer-notifications-changed");

  assert.equal(sanitizeCrmDeepLink("/crm/leads?care_cycle_id=123"), "/crm/leads?care_cycle_id=123");
  assert.equal(
    sanitizeCrmDeepLink("/workforce/workers?tab=crm-handoff"),
    "/workforce/workers?tab=crm-handoff",
  );
  assert.equal(sanitizeCrmDeepLink("//evil.example/crm"), "/crm");
  assert.equal(sanitizeCrmDeepLink("/\\evil.example"), "/crm");
  assert.equal(sanitizeCrmDeepLink("https://evil.example/crm"), "/crm");
  assert.equal(sanitizeCrmDeepLink("javascript:alert(1)"), "/crm");

  assert.equal(projectCrmNotificationsPayload(null), null);
  assert.equal(projectCrmNotificationsPayload({ ok: false, data: { unread_count: 0, items: [] } }), null);
  assert.equal(projectCrmNotificationsPayload({ ok: true, unread_count: 1, items: [] }), null);
  assert.equal(projectCrmNotificationsPayload({ ok: true, data: { unread_count: -1, items: [] } }), null);
  assert.equal(
    projectCrmNotificationsPayload({
      ok: true,
      data: {
        unread_count: 1,
        items: [makeCrmNotification({ kind: "UNKNOWN_KIND" })],
      },
    }),
    null,
  );

  const projected = projectCrmNotificationsPayload({
    ok: true,
    data: {
      unread_count: 2,
      items: [makeCrmNotification({ deep_link_path: "https://evil.example/phish" })],
    },
  });
  assert.ok(projected);
  assert.equal(projected.unread_count, 2);
  assert.equal(projected.items[0].deep_link_path, "/crm");

  assert.equal(getNotificationKindLabel({ source: "transfer" }), "Điều chuyển");
  assert.equal(
    getNotificationKindLabel({ source: "crm", kind: "PROJECT_APPOINTMENT" }),
    "Lịch hẹn dự án",
  );
  assert.equal(
    getNotificationKindLabel({ source: "crm", kind: "PROJECT_HANDOFF" }),
    "Bàn giao nhận việc",
  );
  assert.equal(
    getNotificationKindLabel({ source: "crm", kind: "PROJECT_HANDOFF_REJECTED" }),
    "Từ chối tiếp nhận",
  );
  assert.equal(
    getNotificationKindLabel({ source: "crm", kind: "ATTRIBUTION_DISPUTE_OPENED" }),
    "Khiếu nại ghi công",
  );
  assert.equal(
    getNotificationKindLabel({ source: "crm", kind: "ATTRIBUTION_DISPUTE_RESOLVED" }),
    "Khiếu nại ghi công",
  );

  const merged = mergeUnifiedNotifications(
    {
      unread_count: 2,
      items: [makeNotification({ notification_id: "t-mid", created_at: "2026-12-10T10:00:00Z" })],
    },
    {
      unread_count: 3,
      items: [
        makeCrmNotification({ notification_id: "c-old", created_at: "2026-12-10T08:00:00Z" }),
        makeCrmNotification({ notification_id: "c-new", created_at: "2026-12-10T18:30:00+07:00" }),
      ],
    },
  );
  assert.equal(merged.unread_count, 5);
  assert.deepEqual(
    merged.items.map((item) => `${item.source}:${item.notification_id}`),
    ["crm:c-new", "transfer:t-mid", "crm:c-old"],
  );
});

test("TransferNotificationsControl merges Transfer + CRM sorted desc, sums unread badge on single bell, shows Vietnamese kind badges, routes mark-read per source, and marks all across both sources", async () => {
  const requests = [];
  const transferItem = makeNotification({
    notification_id: NOTIF_ID,
    created_at: "2026-12-10T10:00:00.000Z",
    read_at: null,
  });
  const crmApptItem = makeCrmNotification({
    notification_id: CRM_NOTIF_APPT_ID,
    kind: "PROJECT_APPOINTMENT",
    created_at: "2026-12-10T12:00:00.000Z",
    is_read: false,
    read_at: null,
  });
  const crmDisputeResolvedItem = makeCrmNotification({
    notification_id: CRM_NOTIF_DISPUTE_RESOLVED_ID,
    kind: "ATTRIBUTION_DISPUTE_RESOLVED",
    appointment_id: null,
    dispute_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    title: "Khiếu nại ghi công đã được giải quyết",
    body: "Quản lý đã duyệt ghi công cho hồ sơ CTV.",
    deep_link_path: "/crm/management?tab=disputes&dispute_id=dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    created_at: "2026-12-10T11:00:00.000Z",
    is_read: true,
    read_at: "2026-12-10T11:05:00.000Z",
  });
  const crmDisputeOpenedItem = makeCrmNotification({
    notification_id: CRM_NOTIF_DISPUTE_OPEN_ID,
    kind: "ATTRIBUTION_DISPUTE_OPENED",
    appointment_id: null,
    dispute_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    title: "Khiếu nại ghi công mới",
    body: "Cần xác minh quyền ghi công cho hồ sơ NLĐ.",
    deep_link_path: "/crm/management?tab=disputes&dispute_id=eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    created_at: "2026-12-10T09:00:00.000Z",
    is_read: false,
    read_at: null,
  });

  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    const method = init?.method ?? "GET";
    requests.push({
      url: urlStr,
      method,
      credentials: init?.credentials,
      headers: init?.headers,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    if (method === "GET" && urlStr === "/api/direct-entry/worker-profiles/notifications") {
      return Response.json({ ok: true, unread_count: 2, items: [transferItem] }, { status: 200 });
    }
    if (method === "GET" && urlStr === "/api/crm/notifications?limit=30") {
      return Response.json(
        {
          ok: true,
          data: {
            unread_count: 3,
            items: [crmDisputeOpenedItem, crmApptItem, crmDisputeResolvedItem],
          },
        },
        { status: 200 },
      );
    }
    if (method === "POST" && urlStr === "/api/crm/notifications") {
      return Response.json({ ok: true, data: { updated_count: 1, unread_count: 0 } }, { status: 200 });
    }
    if (method === "POST" && urlStr === "/api/direct-entry/worker-profiles/notifications") {
      return Response.json({ ok: true, updated_count: 1 }, { status: 200 });
    }
    return Response.json({ ok: false }, { status: 404 });
  };

  const handle = mount(TransferNotificationsControl);
  await handle.flush();

  const nodes = collectNodes(handle.tree);
  // Single bell icon only
  const bellIcons = nodes.filter((n) => n.type?.name === "BellRing");
  assert.equal(bellIcons.length, 1);

  // Combined unread count (2 + 3 = 5)
  const badge = nodes.find((n) => n.props["data-testid"] === "transfer-notifications-badge");
  assert.ok(badge);
  assert.equal(textOf(badge), "5");

  // Merged sorting order: 12:00 (crm appt) -> 11:00 (crm dispute resolved) -> 10:00 (transfer) -> 09:00 (crm dispute opened)
  const itemButtons = nodes.filter(
    (n) =>
      typeof n.props["data-testid"] === "string" &&
      (n.props["data-testid"].startsWith("transfer-notification-item-") ||
        n.props["data-testid"].startsWith("crm-notification-item-")),
  );
  assert.deepEqual(
    itemButtons.map((n) => n.props["data-testid"]),
    [
      `crm-notification-item-${CRM_NOTIF_APPT_ID}`,
      `crm-notification-item-${CRM_NOTIF_DISPUTE_RESOLVED_ID}`,
      `transfer-notification-item-${NOTIF_ID}`,
      `crm-notification-item-${CRM_NOTIF_DISPUTE_OPEN_ID}`,
    ],
  );

  // Kind badges per item
  assert.equal(
    textOf(nodes.find((n) => n.props["data-testid"] === `notification-kind-badge-crm-${CRM_NOTIF_APPT_ID}`)),
    "Lịch hẹn dự án",
  );
  assert.equal(
    textOf(
      nodes.find((n) => n.props["data-testid"] === `notification-kind-badge-crm-${CRM_NOTIF_DISPUTE_RESOLVED_ID}`),
    ),
    "Khiếu nại ghi công",
  );
  assert.equal(
    textOf(nodes.find((n) => n.props["data-testid"] === `notification-kind-badge-transfer-${NOTIF_ID}`)),
    "Điều chuyển",
  );
  assert.equal(
    textOf(
      nodes.find((n) => n.props["data-testid"] === `notification-kind-badge-crm-${CRM_NOTIF_DISPUTE_OPEN_ID}`),
    ),
    "Khiếu nại ghi công",
  );

  // Click CRM unread item -> marks ONLY CRM read with { notification_ids: [id] } and navigates
  const dropdownItems = nodes.filter(
    (n) => n.type?.name === "DropdownMenu.Item" && typeof n.props.onSelect === "function",
  );
  assert.equal(dropdownItems.length, 4);
  dropdownItems[0].props.onSelect({ preventDefault() {} });
  await handle.flush();

  const postCallsAfterCrmClick = requests.filter((r) => r.method === "POST");
  assert.equal(postCallsAfterCrmClick.length, 1);
  assert.equal(postCallsAfterCrmClick[0].url, "/api/crm/notifications");
  assert.equal(postCallsAfterCrmClick[0].credentials, "same-origin");
  assert.deepEqual(postCallsAfterCrmClick[0].body, { notification_ids: [CRM_NOTIF_APPT_ID] });
  assert.deepEqual(pushedUrls, [crmApptItem.deep_link_path]);
  assert.equal(
    textOf(collectNodes(handle.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge")),
    "4",
  );

  // Click Transfer unread item -> marks ONLY Transfer read with { notification_id: id } and navigates
  const dropdownItemsAfterCrm = collectNodes(handle.tree).filter(
    (n) => n.type?.name === "DropdownMenu.Item" && typeof n.props.onSelect === "function",
  );
  dropdownItemsAfterCrm[2].props.onSelect({ preventDefault() {} });
  await handle.flush();

  const postCallsAfterTransferClick = requests.filter((r) => r.method === "POST");
  assert.equal(postCallsAfterTransferClick.length, 2);
  assert.equal(postCallsAfterTransferClick[1].url, "/api/direct-entry/worker-profiles/notifications");
  assert.deepEqual(postCallsAfterTransferClick[1].body, { notification_id: NOTIF_ID });
  assert.deepEqual(pushedUrls, [crmApptItem.deep_link_path, transferItem.deep_link_path]);
  assert.equal(
    textOf(collectNodes(handle.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge")),
    "3",
  );

  // Click "Đánh dấu tất cả đã đọc" -> marks BOTH sources read (remaining unread: transfer=1, crm=2)
  const markAllBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "transfer-notifications-mark-all",
  );
  assert.ok(markAllBtn);
  assert.equal(textOf(markAllBtn), "Đánh dấu tất cả đã đọc");
  markAllBtn.props.onClick();
  await handle.flush();

  const markAllPosts = requests.filter((r) => r.method === "POST" && r.body?.mark_all === true);
  assert.deepEqual(
    markAllPosts.map((r) => r.url).sort(),
    ["/api/crm/notifications", "/api/direct-entry/worker-profiles/notifications"],
  );
  assert.equal(
    collectNodes(handle.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge"),
    undefined,
  );

  handle.unmount();
});

test("TransferNotificationsControl fails open when /api/crm/notifications returns 403/404 or throws, and also when transfer returns 403 for CRM-only users", async () => {
  // Case 1: CRM returns 403 (non-CRM or CRM_BOD_VIEWER) -> transfer still renders cleanly
  const transferItem = makeNotification();
  const requests403 = [];
  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    requests403.push({ url: urlStr, method: init?.method ?? "GET" });
    if (urlStr.startsWith("/api/crm/notifications")) {
      return Response.json({ ok: false, code: "CRM_FORBIDDEN" }, { status: 403 });
    }
    if ((init?.method ?? "GET") === "GET") {
      return Response.json({ ok: true, unread_count: 1, items: [transferItem] }, { status: 200 });
    }
    return Response.json({ ok: true, updated_count: 1 }, { status: 200 });
  };

  const h1 = mount(TransferNotificationsControl);
  await h1.flush();

  assert.equal(
    textOf(collectNodes(h1.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge")),
    "1",
  );
  assert.match(textOf(h1.tree), /Nguyễn Văn A/);
  assert.match(textOf(h1.tree), /Điều chuyển/);
  assert.doesNotMatch(textOf(h1.tree), /Chưa thể tải thông báo/);

  // Mark-all only posts to transfer endpoint since CRM has 0 unread
  collectNodes(h1.tree)
    .find((n) => n.props["data-testid"] === "transfer-notifications-mark-all")
    .props.onClick();
  await h1.flush();
  assert.deepEqual(
    requests403.filter((r) => r.method === "POST").map((r) => r.url),
    ["/api/direct-entry/worker-profiles/notifications"],
  );
  h1.unmount();

  // Case 2: CRM returns 404 -> transfer still renders cleanly
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("/api/crm/notifications")) {
      return Response.json({ ok: false, code: "NOT_FOUND" }, { status: 404 });
    }
    return Response.json({ ok: true, unread_count: 2, items: [transferItem] }, { status: 200 });
  };
  const h2 = mount(TransferNotificationsControl);
  await h2.flush();
  assert.equal(
    textOf(collectNodes(h2.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge")),
    "2",
  );
  assert.doesNotMatch(textOf(h2.tree), /Chưa thể tải thông báo/);
  h2.unmount();

  // Case 3: Transfer returns 403 (CRM-only user) -> CRM still renders cleanly
  const crmItem = makeCrmNotification();
  const requestsCrmOnly = [];
  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    requestsCrmOnly.push({ url: urlStr, method: init?.method ?? "GET" });
    if (urlStr.startsWith("/api/direct-entry/")) {
      return Response.json({ ok: false, code: "FORBIDDEN" }, { status: 403 });
    }
    if ((init?.method ?? "GET") === "GET") {
      return Response.json({ ok: true, data: { unread_count: 4, items: [crmItem] } }, { status: 200 });
    }
    return Response.json({ ok: true, data: { updated_count: 4, unread_count: 0 } }, { status: 200 });
  };
  const h3 = mount(TransferNotificationsControl);
  await h3.flush();
  assert.equal(
    textOf(collectNodes(h3.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge")),
    "4",
  );
  assert.match(textOf(h3.tree), /Lịch hẹn dự án/);
  assert.match(textOf(h3.tree), /Lịch hẹn mới tại Dự án Alpha/);
  assert.doesNotMatch(textOf(h3.tree), /Chưa thể tải thông báo/);
  const crmFooterLink = collectNodes(h3.tree).find((n) => n.type?.name === "Link");
  assert.ok(crmFooterLink);
  assert.equal(crmFooterLink.props.href, "/crm");

  // Mark-all only posts to CRM endpoint since transfer has 0 unread
  collectNodes(h3.tree)
    .find((n) => n.props["data-testid"] === "transfer-notifications-mark-all")
    .props.onClick();
  await h3.flush();
  assert.deepEqual(
    requestsCrmOnly.filter((r) => r.method === "POST").map((r) => r.url),
    ["/api/crm/notifications"],
  );
  assert.equal(
    collectNodes(h3.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge"),
    undefined,
  );
  h3.unmount();

  // Case 4: CRM fetch rejects (network error) -> transfer still renders cleanly
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("/api/crm/notifications")) {
      throw new Error("network error");
    }
    return Response.json({ ok: true, unread_count: 1, items: [transferItem] }, { status: 200 });
  };
  const h4 = mount(TransferNotificationsControl);
  await h4.flush();
  assert.equal(
    textOf(collectNodes(h4.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge")),
    "1",
  );
  assert.doesNotMatch(textOf(h4.tree), /Chưa thể tải thông báo/);
  h4.unmount();

  // Case 5: Both sources fail -> unavailable message is shown
  globalThis.fetch = async () => Response.json({ ok: false }, { status: 500 });
  const h5 = mount(TransferNotificationsControl);
  await h5.flush();
  assert.match(textOf(h5.tree), /Chưa thể tải thông báo lúc này/);
  h5.unmount();
});

test("TransferNotificationsControl listens to bi:crm-notifications-changed window event and cleans up on unmount", async () => {
  let crmUnread = 0;
  let crmItems = [];
  globalThis.fetch = async (url) => {
    const urlStr = String(url);
    if (urlStr === "/api/direct-entry/worker-profiles/notifications") {
      return Response.json({ ok: true, unread_count: 0, items: [] }, { status: 200 });
    }
    if (urlStr === "/api/crm/notifications?limit=30") {
      return Response.json({ ok: true, data: { unread_count: crmUnread, items: crmItems } }, { status: 200 });
    }
    return Response.json({ ok: false }, { status: 404 });
  };

  const handle = mount(TransferNotificationsControl);
  await handle.flush();

  assert.equal(
    collectNodes(handle.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge"),
    undefined,
  );
  assert.equal(listeners.get("bi:crm-notifications-changed")?.size, 1);

  // Update backend response and dispatch bi:crm-notifications-changed
  crmUnread = 2;
  crmItems = [makeCrmNotification()];
  windowStub.dispatchEvent({ type: "bi:crm-notifications-changed" });
  await handle.flush();

  assert.equal(
    textOf(collectNodes(handle.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge")),
    "2",
  );
  assert.match(textOf(handle.tree), /Lịch hẹn mới tại Dự án Alpha/);

  handle.unmount();
  assert.equal(listeners.get("bi:crm-notifications-changed")?.size ?? 0, 0);
});

test("TransferNotificationsControl guards stale in-flight GETs after optimistic mark-read/mark-all and prevents rapid double-click double-decrement", async () => {
  const crmItemA = makeCrmNotification({
    notification_id: CRM_NOTIF_APPT_ID,
    created_at: "2026-12-10T12:00:00.000Z",
    is_read: false,
    read_at: null,
  });
  const crmItemB = makeCrmNotification({
    notification_id: CRM_NOTIF_DISPUTE_OPEN_ID,
    kind: "ATTRIBUTION_DISPUTE_OPENED",
    created_at: "2026-12-10T11:00:00.000Z",
    is_read: false,
    read_at: null,
  });

  let pendingCrmGetResolvers = [];
  let holdCrmGet = false;
  const postRequests = [];

  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    const method = init?.method ?? "GET";
    if (method === "POST") {
      postRequests.push({ url: urlStr, body: init?.body ? JSON.parse(String(init.body)) : null });
      return Response.json({ ok: true, data: { updated_count: 1, unread_count: 0 } }, { status: 200 });
    }
    if (urlStr === "/api/direct-entry/worker-profiles/notifications") {
      return Response.json({ ok: true, unread_count: 0, items: [] }, { status: 200 });
    }
    if (urlStr === "/api/crm/notifications?limit=30") {
      if (holdCrmGet) {
        return new Promise((resolve) => {
          pendingCrmGetResolvers.push(() =>
            resolve(
              Response.json(
                { ok: true, data: { unread_count: 2, items: [crmItemA, crmItemB] } },
                { status: 200 },
              ),
            ),
          );
        });
      }
      return Response.json(
        { ok: true, data: { unread_count: 2, items: [crmItemA, crmItemB] } },
        { status: 200 },
      );
    }
    return Response.json({ ok: false }, { status: 404 });
  };

  const handle = mount(TransferNotificationsControl);
  await handle.flush();
  assert.equal(
    textOf(collectNodes(handle.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge")),
    "2",
  );

  // Trigger a slow GET via focus (simulating dropdown open or tab focus)
  holdCrmGet = true;
  windowStub.dispatchEvent({ type: "focus" });
  await handle.flush();
  assert.equal(pendingCrmGetResolvers.length, 1);

  // Rapidly double-click the first unread item before the slow GET resolves
  const firstDropdownItem = collectNodes(handle.tree).find(
    (n) => n.type?.name === "DropdownMenu.Item" && typeof n.props.onSelect === "function",
  );
  assert.ok(firstDropdownItem);
  firstDropdownItem.props.onSelect({ preventDefault() {} });
  firstDropdownItem.props.onSelect({ preventDefault() {} });
  await handle.flush();

  // Badge decremented ONLY once (2 -> 1), ONLY one POST sent
  assert.equal(
    textOf(collectNodes(handle.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge")),
    "1",
  );
  assert.equal(postRequests.length, 1);
  assert.deepEqual(postRequests[0], {
    url: "/api/crm/notifications",
    body: { notification_ids: [CRM_NOTIF_APPT_ID] },
  });

  // Resolve the stale in-flight GET (which still reports unread_count: 2) -> must NOT clobber badge back to 2
  const resolveStale1 = pendingCrmGetResolvers.shift();
  resolveStale1();
  await handle.flush();
  assert.equal(
    textOf(collectNodes(handle.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge")),
    "1",
  );

  // Now trigger another slow GET and run markAllRead before it resolves
  windowStub.dispatchEvent({ type: "focus" });
  await handle.flush();
  assert.equal(pendingCrmGetResolvers.length, 1);

  const markAllBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "transfer-notifications-mark-all",
  );
  assert.ok(markAllBtn);
  markAllBtn.props.onClick();
  await handle.flush();

  assert.equal(
    collectNodes(handle.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge"),
    undefined,
  );

  // Resolve the stale in-flight GET started before markAllRead -> badge must stay cleared
  const resolveStale2 = pendingCrmGetResolvers.shift();
  resolveStale2();
  await handle.flush();
  assert.equal(
    collectNodes(handle.tree).find((n) => n.props["data-testid"] === "transfer-notifications-badge"),
    undefined,
  );

  handle.unmount();
});

test("TransferNotificationsControl opens top/start with data-bi-overlay and z-[100] in sidebar-footer placement, and bottom/end in header placement", async () => {
  globalThis.fetch = async () => Response.json({ ok: true, unread_count: 0, items: [] }, { status: 200 });

  const headerHandle = mount(TransferNotificationsControl);
  await headerHandle.flush();
  const headerContent = collectNodes(headerHandle.tree).find(
    (n) => n.props["data-testid"] === "transfer-notifications-menu",
  );
  assert.ok(headerContent);
  assert.equal(headerContent.props.side, "bottom");
  assert.equal(headerContent.props.align, "end");
  assert.equal(headerContent.props["data-bi-overlay"], "true");
  assert.match(headerContent.props.className, /(?:^|\s)z-\[100\](?:\s|$)/);
  headerHandle.unmount();

  const setPlacement = (placement) => {
    const providerEl = AppShellChromePlacementProvider({ placement, children: null });
    providerEl.type(providerEl.props);
  };

  setPlacement("sidebar-footer");
  try {
    const sidebarHandle = mount(TransferNotificationsControl);
    await sidebarHandle.flush();
    const sidebarContent = collectNodes(sidebarHandle.tree).find(
      (n) => n.props["data-testid"] === "transfer-notifications-menu",
    );
    assert.ok(sidebarContent);
    assert.equal(sidebarContent.props.side, "top");
    assert.equal(sidebarContent.props.align, "start");
    assert.equal(sidebarContent.props["data-bi-overlay"], "true");
    assert.match(sidebarContent.props.className, /(?:^|\s)z-\[100\](?:\s|$)/);
    sidebarHandle.unmount();
  } finally {
    setPlacement("header");
  }
});

test("TransferNotificationsControl renders TEMPORARY_LOAN badge and inline Xác nhận tăng cường / Từ chối actions", async () => {
  const requests = [];
  const loanItem = makeNotification({
    notification_kind: "TEMPORARY_LOAN",
    target_project_name: "Dự án Tăng Cường B",
    action_summary: "QLDA Dự án Tăng Cường B đề nghị tăng cường tạm thời (giữ biên chế tại Dự án A).",
  });
  let resolved = false;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    requests.push({ url: u, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (u.startsWith("/api/crm/notifications")) {
      return Response.json({ ok: false }, { status: 403 });
    }
    if (u.includes("/temporary-loan/decision") && method === "POST") {
      resolved = true;
      return Response.json(
        {
          ok: true,
          target_entry_id: ENTRY_B,
          home_entry_id: ENTRY_A,
          home_project_name: "Dự án A",
          target_project_name: "Dự án Tăng Cường B",
          decision: "APPROVE",
          changed: true,
          replayed: false,
          intake_confirmation_status: "CONFIRMED",
          counts_for_recruitment_kpi: false,
          duplicate_kpi_suppressed: true,
          notifications_resolved_count: 1,
        },
        { status: 200 },
      );
    }
    return Response.json(
      {
        ok: true,
        unread_count: resolved ? 0 : 1,
        items: [
          {
            ...loanItem,
            read_at: resolved ? new Date().toISOString() : null,
            resolved_at: resolved ? new Date().toISOString() : null,
            resolution_reason: resolved ? "LOAN_APPROVED" : null,
          },
        ],
      },
      { status: 200 },
    );
  };

  assert.equal(getNotificationKindLabel({ source: "transfer", notification_kind: "TEMPORARY_LOAN" }), "Tăng cường");
  assert.equal(getNotificationKindLabel({ source: "transfer", notification_kind: "PERMANENT_TRANSFER" }), "Điều chuyển");

  const handle = mount(TransferNotificationsControl);
  await handle.flush();

  const text = textOf(handle.tree);
  assert.match(text, /Tăng cường/);
  assert.match(text, /Dự án chính: Dự án A/);
  assert.match(text, /Tăng cường tới: Dự án Tăng Cường B/);

  const approveBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `transfer-loan-approve-${NOTIF_ID}`,
  );
  const rejectBtn = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === `transfer-loan-reject-${NOTIF_ID}`,
  );
  assert.ok(approveBtn, "Approve button must render for unresolved TEMPORARY_LOAN notification");
  assert.ok(rejectBtn, "Reject button must render for unresolved TEMPORARY_LOAN notification");

  await approveBtn.props.onClick();
  await handle.flush();

  const decReq = requests.find((r) => r.url.includes(`/api/direct-entry/entries/${ENTRY_B}/temporary-loan/decision`));
  assert.ok(decReq);
  assert.equal(decReq.method, "POST");
  assert.deepEqual(decReq.body, { decision: "APPROVE" });

  const feedback = collectNodes(handle.tree).find(
    (n) => n.props["data-testid"] === "transfer-loan-decision-feedback",
  );
  assert.ok(feedback);
  assert.match(textOf(feedback), /giữ nguyên Đang làm tại Dự án A/);
  assert.match(textOf(feedback), /30 ngày/);

  // After approval, inline approve/reject buttons disappear
  assert.equal(
    collectNodes(handle.tree).find((n) => n.props["data-testid"] === `transfer-loan-approve-${NOTIF_ID}`),
    undefined,
  );

  handle.unmount();
});

test("TransferNotificationsControl renders PROJECT_HANDOFF (Bàn giao nhận việc) & PROJECT_HANDOFF_REJECTED (Từ chối tiếp nhận) and navigates to /workforce/workers?tab=crm-handoff", async () => {
  pushedUrls.length = 0;
  const HANDOFF_NOTIF_ID = "88888888-8888-4888-8888-888888888888";
  const HANDOFF_REJECT_NOTIF_ID = "99999999-9999-4999-8999-999999999999";

  const handoffItem = makeCrmNotification({
    notification_id: HANDOFF_NOTIF_ID,
    kind: "PROJECT_HANDOFF",
    appointment_id: null,
    dispute_id: null,
    project_id: "PRJ_B",
    title: "CRM bàn giao ứng viên nhận việc: Nguyễn Văn A (NLD-0002947)",
    body: "Nguyễn Thị Hoa bàn giao ứng viên sang Dự án B.",
    deep_link_path: "/workforce/workers?tab=crm-handoff",
    created_at: "2026-12-11T04:00:00.000Z",
    is_read: false,
    read_at: null,
  });
  const rejectItem = makeCrmNotification({
    notification_id: HANDOFF_REJECT_NOTIF_ID,
    kind: "PROJECT_HANDOFF_REJECTED",
    appointment_id: null,
    dispute_id: null,
    project_id: "PRJ_B",
    title: "QLDA trả lại bàn giao: Nguyễn Văn A (NLD-0002947)",
    body: "QLDA đã trả lại hồ sơ bàn giao. Lý do: Ứng viên không đến nhận việc",
    deep_link_path: "/crm/leads",
    created_at: "2026-12-11T03:00:00.000Z",
    is_read: false,
    read_at: null,
  });

  const projected = projectCrmNotificationsPayload({
    ok: true,
    data: { unread_count: 2, items: [handoffItem, rejectItem] },
  });
  assert.ok(projected);
  assert.equal(projected.items[0].deep_link_path, "/workforce/workers?tab=crm-handoff");
  assert.equal(projected.items[1].deep_link_path, "/crm/leads");

  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    if ((init?.method ?? "GET") === "POST") {
      return Response.json({ ok: true, data: { updated_count: 1, unread_count: 1 } }, { status: 200 });
    }
    if (urlStr === "/api/direct-entry/worker-profiles/notifications") {
      return Response.json({ ok: true, unread_count: 0, items: [] }, { status: 200 });
    }
    if (urlStr === "/api/crm/notifications?limit=30") {
      return Response.json({ ok: true, data: { unread_count: 2, items: [handoffItem, rejectItem] } }, { status: 200 });
    }
    return Response.json({ ok: false }, { status: 404 });
  };

  const handle = mount(TransferNotificationsControl);
  await handle.flush();

  const nodes = collectNodes(handle.tree);
  assert.equal(
    textOf(nodes.find((n) => n.props["data-testid"] === `notification-kind-badge-crm-${HANDOFF_NOTIF_ID}`)),
    "Bàn giao nhận việc",
  );
  assert.equal(
    textOf(nodes.find((n) => n.props["data-testid"] === `notification-kind-badge-crm-${HANDOFF_REJECT_NOTIF_ID}`)),
    "Từ chối tiếp nhận",
  );

  // Clicking PROJECT_HANDOFF navigates cleanly to /workforce/workers?tab=crm-handoff
  const dropdownItems = nodes.filter(
    (n) => n.type?.name === "DropdownMenu.Item" && typeof n.props.onSelect === "function",
  );
  assert.equal(dropdownItems.length, 2);
  dropdownItems[0].props.onSelect({ preventDefault() {} });
  await handle.flush();
  assert.deepEqual(pushedUrls, ["/workforce/workers?tab=crm-handoff"]);

  assert.equal(
    getNotificationKindLabel({ source: "crm", kind: "INTAKE_MISMATCH_ALERT" }),
    "Lệch tiếp nhận dự án",
  );
  assert.equal(
    sanitizeCrmDeepLink(`/crm/leads?open_cycle_id=11111111-1111-4111-8111-111111111111`),
    "/crm/leads?open_cycle_id=11111111-1111-4111-8111-111111111111",
  );
  assert.equal(sanitizeCrmDeepLink("//evil.example/crm/leads"), "/crm");

  handle.unmount();
});

test("TransferNotificationsControl merges Approval notifications fail-open, marks read to /approvals?requestId, and listens to bi:approval-notifications-changed", async () => {
  const APPROVAL_NOTIF_ID = "55555555-5555-4555-8555-555555555555";
  const APPROVAL_REQ_ID = "66666666-6666-4666-8666-666666666666";

  assert.equal(sanitizeApprovalDeepLink("//evil.example/approvals"), "/approvals");
  assert.equal(
    sanitizeApprovalDeepLink(`/approvals?requestId=${APPROVAL_REQ_ID}`),
    `/approvals?requestId=${APPROVAL_REQ_ID}`,
  );
  assert.equal(
    sanitizeApprovalDeepLink(`/approvals/${APPROVAL_REQ_ID}`),
    `/approvals?requestId=${APPROVAL_REQ_ID}`,
  );
  assert.equal(
    formatApprovalNotificationText("Yeu cau duyet moi: DX-2026-000001"),
    "Yêu cầu duyệt mới: DX-2026-000001",
  );
  assert.equal(
    formatApprovalNotificationText("Mua tivi - Buoc: Tổ trưởng / Trưởng phòng xác nhận"),
    "Mua tivi — Bước: Tổ trưởng / Trưởng phòng xác nhận",
  );
  assert.equal(
    getNotificationKindLabel({ source: "approval", notification_type: "COMPLETED" }),
    "Hoàn tất phê duyệt",
  );
  assert.equal(
    getNotificationKindLabel({ source: "approval", notification_type: "APPROVAL_TASK_ASSIGNED" }),
    "Cần bạn duyệt",
  );
  assert.equal(
    getNotificationKindLabel({ source: "approval", notification_type: "APPROVAL_DISBURSED" }),
    "Đã giải ngân",
  );

  const projected = projectApprovalNotificationsPayload({
    ok: true,
    data: {
      unread_count: 1,
      items: [
        {
          notification_id: APPROVAL_NOTIF_ID,
          request_id: APPROVAL_REQ_ID,
          request_code: "REQ-2026-009",
          notification_type: "APPROVAL_TASK_ASSIGNED",
          title: "Bạn có phiếu mua sắm cần duyệt",
          body: "Tổ trưởng đã trình duyệt đề xuất mua máy tính",
          deep_link_path: null,
          is_read: false,
          created_at: "2026-12-15T10:00:00Z",
        },
      ],
    },
  });
  assert.ok(projected);
  assert.equal(projected.items[0].deep_link_path, `/approvals?requestId=${APPROVAL_REQ_ID}`);

  const mergedOnlyApproval = mergeUnifiedNotifications(null, null, projected);
  assert.equal(mergedOnlyApproval.unread_count, 1);
  assert.equal(mergedOnlyApproval.items[0].source, "approval");

  const calls = [];
  let approvalUnread = 1;
  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    const method = init?.method ?? "GET";
    calls.push({ url: urlStr, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (urlStr.startsWith("/api/direct-entry/")) {
      return Response.json({ ok: false, code: "FORBIDDEN" }, { status: 403 });
    }
    if (urlStr.startsWith("/api/crm/")) {
      return Response.json({ ok: false, code: "NOT_FOUND" }, { status: 404 });
    }
    if (urlStr.startsWith("/api/approvals/notifications")) {
      if (method === "GET") {
        return Response.json(
          {
            ok: true,
            data: {
              unread_count: approvalUnread,
              items: [
                {
                  notification_id: APPROVAL_NOTIF_ID,
                  request_id: APPROVAL_REQ_ID,
                  request_code: "REQ-2026-009",
                  notification_type: "APPROVAL_TASK_ASSIGNED",
                  title: "Bạn có phiếu mua sắm cần duyệt",
                  body: "Tổ trưởng đã trình duyệt đề xuất mua máy tính",
                  deep_link_path: `/approvals?requestId=${APPROVAL_REQ_ID}`,
                  is_read: approvalUnread === 0,
                  created_at: "2026-12-15T10:00:00Z",
                },
              ],
            },
          },
          { status: 200 },
        );
      }
      approvalUnread = 0;
      return Response.json({ ok: true, data: { unread_count: 0, marked_count: 1 } }, { status: 200 });
    }
    return Response.json({ ok: false }, { status: 404 });
  };

  const handle = mount(TransferNotificationsControl);
  await handle.flush();
  const nodes = collectNodes(handle.tree);
  assert.equal(
    textOf(nodes.find((n) => n.props["data-testid"] === "transfer-notifications-badge")),
    "1",
  );
  assert.match(textOf(handle.tree), /Cần bạn duyệt/);
  assert.match(textOf(handle.tree), /REQ-2026-009/);
  const footerLink = nodes.find((n) => n.type?.name === "Link");
  assert.ok(footerLink);
  assert.equal(footerLink.props.href, "/approvals");

  // Trigger bi:approval-notifications-changed event
  const countBeforeEvent = calls.filter((c) => c.method === "GET").length;
  windowStub.dispatchEvent({ type: APPROVAL_NOTIFICATIONS_CHANGED_EVENT });
  await handle.flush();
  const countAfterEvent = calls.filter((c) => c.method === "GET").length;
  assert.ok(countAfterEvent > countBeforeEvent);

  // Click approval notification item -> marks read + navigates
  const approvalItem = collectNodes(handle.tree).find(
    (n) => n.type?.name === "DropdownMenu.Item" && typeof n.props.onSelect === "function",
  );
  assert.ok(approvalItem);
  approvalItem.props.onSelect({ preventDefault() {} });
  await handle.flush();
  assert.deepEqual(pushedUrls, [`/approvals?requestId=${APPROVAL_REQ_ID}`]);
  const postCall = calls.find(
    (c) => c.method === "POST" && c.url === "/api/approvals/notifications",
  );
  assert.ok(postCall);
  assert.deepEqual(postCall.body, { notification_id: APPROVAL_NOTIF_ID });

  handle.unmount();
});
