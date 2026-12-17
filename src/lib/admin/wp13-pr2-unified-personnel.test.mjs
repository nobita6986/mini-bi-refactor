import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import path from "node:path";
import test, { after, beforeEach } from "node:test";
import ts from "typescript";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const repoRequire = Module.createRequire(path.join(repoRoot, "package.json"));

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

const dialogStub = {
  __esModule: true,
  Root: stubComponent("DialogRoot"),
  Trigger: stubComponent("DialogTrigger"),
  Portal: stubComponent("DialogPortal"),
  Overlay: stubComponent("DialogOverlay"),
  Content: stubComponent("DialogContent"),
  Title: stubComponent("DialogTitle"),
  Description: stubComponent("DialogDescription"),
  Close: stubComponent("DialogClose"),
};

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
  useCallback(fn, deps) {
    return reactShim.useMemo(() => fn, deps);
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
    return reactShim.useRef(`wp13-pr2-id-${activeHookInstance.id}-${activeHookInstance.cursor}`)
      .current;
  },
};

function jsx(type, props, key) {
  return { type, props: props ?? {}, key: key ?? null };
}

const originalModuleLoad = Module._load;
const originalTsExt = Module._extensions[".ts"];
const originalTsxExt = Module._extensions[".tsx"];
const originalFetch = globalThis.fetch;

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
            if (
              prop === "DATA_TABLE_CLASS" ||
              prop === "DATA_TABLE_HEAD_CLASS" ||
              prop === "DATA_TABLE_TH_CLASS" ||
              prop === "DATA_TABLE_ROW_CLASS" ||
              prop === "DATA_TABLE_TD_CLASS"
            ) {
              return String(prop);
            }
            return stubComponent(String(prop));
          },
        },
      ),
    );
  }
  return uiProxyCache.get(specifier);
}

Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "react") return reactShim;
  if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
  if (request === "server-only") return {};
  if (request === "@/lib/appearance/branding-context") {
    return {
      __esModule: true,
      useOrgBranding: () => ({
        brandName: "HRPartner",
        shortName: "HRP",
        companyLegalName: "HRPartner",
        supportHotline: "0366 060 116",
      }),
    };
  }
  if (request.endsWith(".css")) {
    return new Proxy({}, { get: (_t, prop) => String(prop) });
  }
  if (request === "next/link") return { __esModule: true, default: stubComponent("Link") };
  if (request === "lucide-react") return uiModuleProxy("lucide-react");
  if (request === "radix-ui/dialog") return dialogStub;
  if (
    request.startsWith("@/components/ui/") ||
    request.startsWith("@/components/reporting/") ||
    request === "@/components/admin/admin-subnav"
  ) {
    return uiModuleProxy(request);
  }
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

let nextInstanceId = 1;
const activeMounts = new Set();

function mount(Component, initialProps = {}) {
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
      for (const fn of effects) fn();
      if (instance.dirty) renderOnce();
    }
  }

  renderOnce();
  runEffects();

  const handle = {
    get tree() {
      return instance.tree;
    },
    setProps(nextProps) {
      instance.props = nextProps;
      instance.dirty = true;
      runEffects();
    },
    async flush(rounds = 8) {
      for (let i = 0; i < rounds; i += 1) {
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
        runEffects();
      }
    },
    unmount() {
      if (instance.unmounted) return;
      instance.unmounted = true;
      for (const cleanup of instance.cleanups) cleanup();
      instance.cleanups.clear();
      activeMounts.delete(handle);
    },
  };
  activeMounts.add(handle);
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
    for (const key of Object.keys(props)) {
      if (key === "children" || typeof props[key] === "object") {
        collectNodes(props[key], out);
      }
    }
  }
  return out;
}

function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node.props) {
    const titlePart = typeof node.props.title === "string" ? `${node.props.title} ` : "";
    return `${titlePart}${textOf(node.props.children)}`;
  }
  return "";
}

function findNode(handle, predicate) {
  const found = collectNodes(handle.tree).find(predicate);
  assert.ok(found, "Expected matching element in rendered tree");
  return found;
}

function maybeNode(handle, predicate) {
  return collectNodes(handle.tree).find(predicate) ?? null;
}

function findButton(handle, label) {
  return findNode(
    handle,
    (node) => typeof node.props?.onClick === "function" && textOf(node).trim() === label,
  );
}

function maybeButton(handle, label) {
  return maybeNode(
    handle,
    (node) => typeof node.props?.onClick === "function" && textOf(node).trim() === label,
  );
}

async function syncChildFromTree(parentHandle, ChildComponent, existingHandle) {
  const node = findNode(
    parentHandle,
    (n) => typeof n.type === "function" && n.type.name === ChildComponent.name,
  );
  if (!existingHandle) {
    const child = mount(ChildComponent, node.props);
    await child.flush();
    return child;
  }
  existingHandle.setProps(node.props);
  await existingHandle.flush();
  return existingHandle;
}

let requests = [];
function setupFetchMock() {
  requests = [];
  globalThis.fetch = (url, options = {}) => {
    const signal = options.signal ?? null;
    let resolveFn;
    let rejectFn;
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    const entry = {
      url: String(url),
      method: String(options.method ?? "GET").toUpperCase(),
      options,
      signal,
      settled: false,
      resolve: resolveFn,
      reject: rejectFn,
    };
    if (signal) {
      const onAbort = () => {
        if (!entry.settled) {
          entry.settled = true;
          rejectFn(new DOMException("Aborted", "AbortError"));
        }
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    requests.push(entry);
    return promise;
  };
}

function respond(req, status, body) {
  assert.ok(req, "Expected pending fetch request");
  if (req.settled) return;
  req.settled = true;
  req.resolve({
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  });
}

function rejectNetwork(req, message = "network failure") {
  assert.ok(req, "Expected pending fetch request");
  if (req.settled) return;
  req.settled = true;
  req.reject(new TypeError(message));
}

function findLastRequest(predicate) {
  for (let i = requests.length - 1; i >= 0; i -= 1) {
    if (predicate(requests[i])) return requests[i];
  }
  return null;
}

function makeMemoryStorage(overrides = {}) {
  const store = new Map();
  return {
    store,
    getItem(key) {
      if (overrides.getItem) return overrides.getItem(key, store);
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      if (overrides.setItem) return overrides.setItem(key, value, store);
      store.set(key, String(value));
    },
    removeItem(key) {
      if (overrides.removeItem) return overrides.removeItem(key, store);
      store.delete(key);
    },
  };
}

const ORIGIN = "https://hrp.example.test";
const ADMIN_A_ID = "10000000-0000-4000-8000-000000000001";
const ADMIN_B_ID = "10000000-0000-4000-8000-000000000002";
const PERSON_ID = "40000000-0000-4000-8000-000000000011";
const ACCOUNT_ID = "20000000-0000-4000-8000-000000000011";
const ACCOUNT_SPECIAL_ID = "20000000-0000-4000-8000-000000000022";
const LINK_ID = "50000000-0000-4000-8000-000000000011";
const INTENT_ID = "60000000-0000-4000-8000-000000000011";
const INTENT_TOKEN = "62000000-0000-4000-8000-000000000011";
const AUTH_SUBJECT_UUID = "63000000-0000-4000-8000-000000000011";
const REVISION_ID = "61000000-0000-4000-8000-000000000011";

function makeFinalizeCreateAccount(overrides = {}) {
  return {
    app_user_id: ACCOUNT_ID,
    auth_subject: AUTH_SUBJECT_UUID,
    display_name: "Nguyễn Văn An",
    version: 1,
    revision_id: REVISION_ID,
    intent_id: INTENT_ID,
    intent_state: "APPLIED",
    ...overrides,
  };
}

function makeIntentEnvelope(state = "INDETERMINATE", overrides = {}) {
  return {
    intent_id: INTENT_ID,
    intent_token: INTENT_TOKEN,
    kind: "CREATE_ACCOUNT",
    state,
    ...overrides,
  };
}
const RECRUITER_ID = "70000000-0000-4000-8000-000000000011";
const RECRUITER_PAGE2_ID = "70000000-0000-4000-8000-000000000099";
const DEPT_ID = "30000000-0000-4000-8000-000000000011";
const AUTH_DATE = "2026-11-21";
const AS_OF = "2026-11-21T08:00:00.000Z";

function makeDeptListEnvelope() {
  return {
    ok: true,
    authorization_date: AUTH_DATE,
    as_of: AS_OF,
    departments: [
      {
        department_id: DEPT_ID,
        system_key: "RECRUITMENT",
        code: "RECRUITMENT",
        name: "Phòng Tuyển dụng",
        is_active: true,
        version: 1,
        membership_mode: "MANAGED_MEMBERSHIP_AND_TEAMS",
        default_policy_code: "EXISTING_TEAM_AUTHORITY_READ_ONLY",
        active_member_count: 3,
        team_count: 2,
        active_team_count: 2,
        active_head: null,
        created_at: AS_OF,
        updated_at: AS_OF,
      },
    ],
  };
}

function makePersonSummary(overrides = {}) {
  return {
    person_id: PERSON_ID,
    employee_code: "NS-101",
    full_name: "Nguyễn Văn An",
    status: "ACTIVE",
    joined_on: "2026-01-10",
    recruiter_id: null,
    version: 1,
    active_account_link: null,
    active_department: null,
    ...overrides,
  };
}

function makePersonDetail(overrides = {}) {
  return {
    ...makePersonSummary(),
    department_history: [],
    head_assignments: [],
    ...overrides,
  };
}

function makePersonListEnvelope(persons = [], overrides = {}) {
  return {
    ok: true,
    authorization_date: AUTH_DATE,
    as_of: AS_OF,
    search: null,
    status: "active",
    department_id: null,
    link_state: "all",
    page: 1,
    page_size: 25,
    total: persons.length,
    has_more: false,
    persons,
    ...overrides,
  };
}

const GROUP_RECRUIT_ID = "60000000-0000-4000-8000-000000000011";
const GROUP_ADMIN_ID = "60000000-0000-4000-8000-000000000012";

function makePermissionGroupsListEnvelope() {
  return {
    ok: true,
    as_of: AS_OF,
    groups: [
      {
        group_id: GROUP_RECRUIT_ID,
        code: "RECRUITER_OPERATIONS",
        name: "Nhóm Tuyển dụng",
        description: "Nhóm nghiệp vụ phòng Tuyển dụng",
        department_id: DEPT_ID,
        department_code: "RECRUITMENT",
        department_name: "Phòng Tuyển dụng",
        department_system_key: "RECRUITMENT",
        team_id: null,
        team_code: null,
        team_name: null,
        is_system_admin: false,
        active: true,
        version: 1,
        member_count: 2,
        member_account_refs: [],
        updated_at: AS_OF,
        capabilities: ["entry_create", "entry_own"],
        module_roles: [],
      },
      {
        group_id: GROUP_ADMIN_ID,
        code: "SYSTEM_ADMIN",
        name: "BoD/Admin",
        description: "Quản trị toàn hệ thống",
        department_id: DEPT_ID,
        department_code: "BOD",
        department_name: "Ban Giám đốc",
        department_system_key: "BOD",
        team_id: null,
        team_code: null,
        team_name: null,
        is_system_admin: true,
        active: true,
        version: 1,
        member_count: 1,
        member_account_refs: [],
        updated_at: AS_OF,
        capabilities: [],
        module_roles: [],
      },
    ],
  };
}

function makeTeamCatalogListEnvelope(teams = []) {
  return {
    ok: true,
    list: {
      authorization_date: AUTH_DATE,
      include_inactive: false,
      search: null,
      page: 1,
      page_size: 100,
      total: teams.length,
      teams,
    },
  };
}

const { parseAssignGroupMemberBody } = repoRequire("./src/lib/admin/permission-group-contract.ts");

function makeAssignGroupEnvelope(groupId, accountVersion) {
  return {
    ok: true,
    membership: {
      membership_id: "85000000-0000-4000-8000-000000000009",
      group_id: groupId,
      group_code: groupId === GROUP_ADMIN_ID ? "SYSTEM_ADMIN" : "TUYEN_DUNG",
      group_name: groupId === GROUP_ADMIN_ID ? "BoD/Admin" : "Nhóm Tuyển dụng",
      account_ref: ACCOUNT_ID,
      account_version: accountVersion,
      is_protected: false,
      started_at: AS_OF,
      replayed: false,
    },
  };
}

function makeUserDirectoryEntryFromPerson(personSummary) {
  const link = personSummary.active_account_link;
  const hasLink = link !== null && link !== undefined;
  return {
    directory_entry_key: hasLink ? `linked:${personSummary.person_id}:${link.account_ref}` : `person:${personSummary.person_id}`,
    record_kind: hasLink ? "LINKED_PERSON_ACCOUNT" : "PERSON_ONLY",
    display_name: personSummary.full_name,
    login_state: hasLink ? (link.enabled ? "ENABLED" : "DISABLED") : "NO_ACCOUNT",
    person_id: personSummary.person_id,
    account_ref: hasLink ? link.account_ref : null,
    active_link_id: hasLink ? link.link_id : null,
    link_conflict: false,
    identity_mutation_blocked: false,
    conflict_details: null,
    person: {
      person_id: personSummary.person_id,
      employee_code: personSummary.employee_code,
      full_name: personSummary.full_name,
      status: personSummary.status,
      joined_on: personSummary.joined_on,
      recruiter_id: personSummary.recruiter_id,
      version: personSummary.version,
      active_department: personSummary.active_department,
    },
    account: hasLink
      ? {
          account_ref: link.account_ref,
          login_id: link.login_id,
          display_name: link.display_name,
          enabled: link.enabled,
          version: link.account_version ?? 1,
          auth_user_present: true,
        }
      : null,
    active_link: hasLink
      ? {
          link_id: link.link_id,
          started_at: link.started_at,
          source_kind: link.source_kind,
          evidence_date: link.evidence_date,
          version: link.version,
        }
      : null,
  };
}

function makeUserDirectoryListEnvelope(entries = [], overrides = {}) {
  const normalized = entries.map((item) =>
    "directory_entry_key" in item ? item : makeUserDirectoryEntryFromPerson(item),
  );
  const linkedCount = normalized.filter((e) => e.record_kind === "LINKED_PERSON_ACCOUNT").length;
  const personOnlyCount = normalized.filter((e) => e.record_kind === "PERSON_ONLY").length;
  const unlinkedCount = normalized.filter((e) => e.record_kind === "UNLINKED_ACCOUNT").length;
  const conflictCount = normalized.filter((e) => e.link_conflict).length;
  return {
    ok: true,
    authorization_date: AUTH_DATE,
    as_of: AS_OF,
    search: null,
    record_kind: "all",
    person_status: "all",
    login_state: "all",
    department_id: null,
    page: 1,
    page_size: 25,
    total: normalized.length,
    has_more: false,
    summary: {
      total_all: normalized.length,
      linked_count: linkedCount,
      person_only_count: personOnlyCount,
      unlinked_account_count: unlinkedCount,
      conflict_count: conflictCount,
    },
    entries: normalized,
    ...overrides,
  };
}

function makeAccount(overrides = {}) {
  return {
    account_ref: ACCOUNT_ID,
    display_name: "Nguyễn Văn An",
    login_id: "an.nv",
    enabled: true,
    version: 1,
    active_person_link: null,
    ...overrides,
  };
}

function makeAccountListEnvelope(accounts = [], overrides = {}) {
  return {
    ok: true,
    list: {
      search: null,
      enabled: "all",
      page: 1,
      page_size: 25,
      total: accounts.length,
      accounts,
      ...overrides,
    },
  };
}

function makeLinkPersonEnvelope(overrides = {}) {
  return {
    ok: true,
    replayed: false,
    account_version: overrides.account_version ?? 2,
    person_version: overrides.person_version ?? 2,
    link: {
      link_id: LINK_ID,
      account_ref: ACCOUNT_ID,
      person_id: PERSON_ID,
      employee_code: "NS-101",
      full_name: "Nguyễn Văn An",
      started_at: AS_OF,
      source_kind: "ADMIN_MUTATION",
      evidence_date: null,
      version: 1,
      ...(overrides.link ?? {}),
    },
  };
}

function makeEffectiveAccessEnvelope(overrides = {}) {
  const accountRef = overrides.accountRef ?? ACCOUNT_ID;
  return {
    ok: true,
    as_of: AS_OF,
    account: {
      account_ref: accountRef,
      login_id: "an.nv",
      display_name: "Nguyễn Văn An",
      enabled: true,
      authz_managed: true,
      version: overrides.version ?? 2,
      person: {
        person_id: PERSON_ID,
        employee_code: "NS-101",
        full_name: "Nguyễn Văn An",
        status: "ACTIVE",
        department_id: DEPT_ID,
        department_name: "Phòng Tuyển dụng",
      },
      ...(overrides.account ?? {}),
    },
    blocking_reasons: [],
    assigned_global_roles: [
      {
        assignment_id: "80000000-0000-4000-8000-000000000001",
        role_code: "EMPLOYEE_BASE",
        display_name: "Nhân viên cơ bản",
        is_effective: true,
        inactive_reason: null,
        is_protected: false,
        can_revoke: true,
        cannot_revoke_reason: null,
        source_kind: "ADMIN_ASSIGNMENT",
        started_at: AS_OF,
        ended_at: null,
        reason: "Khởi tạo",
        ended_reason: null,
        assigned_by_display: "Owner",
      },
    ],
    contextual_assignments: [],
    direct_exceptions: [],
    module_authorities: [],
    effective_grants: [],
    ...(overrides.detail ?? {}),
  };
}

function makePersonnel(overrides = {}) {
  return {
    recruiter_id: RECRUITER_ID,
    personnel_code: "an.nv",
    display_name: "Nguyễn Văn An",
    personnel_position: "STAFF",
    active: true,
    version: 1,
    hrp_valid_from: "2026-01-10",
    revision_count: 1,
    team_names: ["Nhóm 1"],
    ...overrides,
  };
}

const { computeCheckpointActorScope } = repoRequire("./src/lib/admin/checkpoint-actor-scope.ts");
const {
  PROVISION_CHECKPOINT_STORAGE_KEY,
  classifyProvisionStep2Response,
  clearVerifiedCheckpoint,
  getProvisionCheckpointStorageKey,
  parseProvisionCheckpointV2,
  persistAndVerifyCheckpoint,
  readVerifiedCheckpoint,
  resolveNextStep4AccountVersion,
} = repoRequire("./src/lib/admin/provision-checkpoint-v2.ts");
const {
  buildAccountListQuery,
} = repoRequire("./src/lib/admin/account-access-model.ts");
const {
  ADMIN_SECTIONS,
  groupAdminSections,
  isAdminSectionActive,
  visibleAdminSections,
} = repoRequire("./src/lib/admin/admin-navigation.ts");
const { DepartmentSelectPicker, PersonSearchPicker } = repoRequire(
  "./src/components/admin/org-entity-picker.tsx",
);
const { PersonListManager } = repoRequire("./src/components/admin/person-list-manager.tsx");
const { PersonDetailManager } = repoRequire("./src/components/admin/person-detail-manager.tsx");
const { AccountDirectoryDetailManager } = repoRequire(
  "./src/components/admin/account-directory-detail-manager.tsx",
);
const { PermissionGroupsManager } = repoRequire(
  "./src/components/admin/permission-groups-manager.tsx",
);
const { AccountProvisionAndLinkStepper } = repoRequire(
  "./src/components/admin/account-provision-and-link-stepper.tsx",
);
const { AccountGroupsSection } = repoRequire(
  "./src/components/admin/account-groups-section.tsx",
);
const { PersonnelCatalogManager } = repoRequire(
  "./src/components/admin/personnel-catalog-manager.tsx",
);
const { PersonnelTeamMembershipManager } = repoRequire(
  "./src/components/admin/personnel-team-membership-manager.tsx",
);

const ACTOR_A_SCOPE = computeCheckpointActorScope(ADMIN_A_ID);
const ACTOR_B_SCOPE = computeCheckpointActorScope(ADMIN_B_ID);
const ACTOR_A_STORAGE_KEY = getProvisionCheckpointStorageKey(ACTOR_A_SCOPE);
const ACTOR_B_STORAGE_KEY = getProvisionCheckpointStorageKey(ACTOR_B_SCOPE);

beforeEach(() => {
  notifications.success.length = 0;
  notifications.error.length = 0;
  notifications.warning.length = 0;
  notifications.info.length = 0;
  setupFetchMock();
  for (const h of [...activeMounts]) h.unmount();
});

after(() => {
  for (const h of [...activeMounts]) h.unmount();
  Module._load = originalModuleLoad;
  Module._extensions[".ts"] = originalTsExt;
  Module._extensions[".tsx"] = originalTsxExt;
  globalThis.fetch = originalFetch;
});

// ============================================================================
// 1. Pure Security, Actor Scope, Checkpoint V2 & Query Filter Contracts
// ============================================================================

test("Checkpoint V2 actor scope is opaque, deterministic, isolated per admin, and never leaks raw identity or role labels", () => {
  assert.match(ACTOR_A_SCOPE, /^act_[0-9a-f]{24}$/);
  assert.match(ACTOR_B_SCOPE, /^act_[0-9a-f]{24}$/);
  assert.notEqual(ACTOR_A_SCOPE, ACTOR_B_SCOPE);
  assert.equal(computeCheckpointActorScope(ADMIN_A_ID.toUpperCase()), ACTOR_A_SCOPE);
  assert.equal(ACTOR_A_SCOPE.includes(ADMIN_A_ID), false);
  assert.equal(ACTOR_A_SCOPE.toLowerCase().includes("admin"), false);
  assert.throws(() => computeCheckpointActorScope("not-a-uuid"));
  assert.throws(() => computeCheckpointActorScope("ADMIN"));
});

test("Checkpoint V2 rejects secrets, fails closed on storage quota/readback mismatch, and isolates two admins without deleting foreign checkpoint", () => {
  const validCp = {
    schema_version: 2,
    client_flow_id: "90000000-0000-4000-8000-000000000001",
    env_origin: ORIGIN,
    actor_scope: ACTOR_A_SCOPE,
    flow_kind: "CREATE_EMPLOYEE_WITH_LOGIN",
    updated_at: AS_OF,
    step1_person: {
      status: "IN_FLIGHT",
      idempotency_key: "91000000-0000-4000-8000-000000000001",
      payload_snapshot: {
        employee_code: "NS-101",
        full_name: "Nguyễn Văn An",
        joined_on: "2026-01-10",
        initial_department_ref: null,
        reason: "Tiếp nhận mới",
      },
      committed_person_id: null,
      committed_person_version: null,
      existing_employee_code: null,
      existing_full_name: null,
      existing_recruiter_id: null,
    },
    step2_account: {
      status: "IDLE",
      idempotency_key: "92000000-0000-4000-8000-000000000001",
      non_secret_snapshot: { login_id: "an.nv", display_name: "Nguyễn Văn An", reason: "Tiếp nhận mới" },
      intent_id: null,
      intent_state: null,
      reconcile_idempotency_key: null,
      committed_account_ref: null,
      committed_account_version: null,
    },
    step3_link: {
      status: "IDLE",
      idempotency_key: "93000000-0000-4000-8000-000000000001",
      payload_snapshot: null,
      post_link_account_version: null,
      post_link_person_version: null,
    },
    step4_roles: [],
  };

  // Quota error blocks write
  const quotaStorage = makeMemoryStorage({
    setItem() {
      throw new Error("QuotaExceededError");
    },
  });
  const qRes = persistAndVerifyCheckpoint(validCp, quotaStorage);
  assert.equal(qRes.ok, false);
  assert.equal(qRes.reason, "WRITE_ERROR");

  // Read-back mismatch blocks write
  const mismatchStorage = makeMemoryStorage({
    getItem() {
      return null;
    },
  });
  const mRes = persistAndVerifyCheckpoint(validCp, mismatchStorage);
  assert.equal(mRes.ok, false);
  assert.equal(mRes.reason, "READBACK_MISMATCH");

  // Secret injection rejected
  const storage = makeMemoryStorage();
  const dirtyCp = { ...validCp, password: "SecretPassword123!" };
  const sRes = persistAndVerifyCheckpoint(dirtyCp, storage);
  assert.equal(sRes.ok, false);
  assert.equal(storage.store.size, 0);

  // Valid write + read-back passes onto actor-scoped key; zero forbidden keys serialized
  const okRes = persistAndVerifyCheckpoint(validCp, storage);
  assert.equal(okRes.ok, true);
  const rawJson = storage.store.get(ACTOR_A_STORAGE_KEY);
  assert.ok(rawJson);
  assert.doesNotMatch(rawJson, /password|auth_subject|access_token|refresh_token|jwt/i);
  assert.equal(rawJson.includes(ADMIN_A_ID), false);
  assert.equal(ACTOR_A_STORAGE_KEY.includes(ADMIN_A_ID), false);

  // Admin B cannot read OR clear Admin A's checkpoint!
  const readByB = readVerifiedCheckpoint({
    expectedOrigin: ORIGIN,
    expectedActorScope: ACTOR_B_SCOPE,
    storage,
  });
  assert.equal(readByB.kind, "none");
  clearVerifiedCheckpoint({
    expectedOrigin: ORIGIN,
    expectedActorScope: ACTOR_B_SCOPE,
    storage,
  });
  // Still present for Admin A!
  const readByA = readVerifiedCheckpoint({
    expectedOrigin: ORIGIN,
    expectedActorScope: ACTOR_A_SCOPE,
    storage,
  });
  assert.equal(readByA.kind, "valid");

  // Wrong origin also isolated
  const readWrongOrigin = readVerifiedCheckpoint({
    expectedOrigin: "https://other.example.test",
    expectedActorScope: ACTOR_A_SCOPE,
    storage,
  });
  assert.equal(readWrongOrigin.kind, "foreign_actor_or_origin");

  // Backward-compatible legacy shared key also enforces foreign_actor_or_origin & refuses B's clear!
  const legacyStorage = makeMemoryStorage();
  legacyStorage.setItem(PROVISION_CHECKPOINT_STORAGE_KEY, JSON.stringify(validCp));
  assert.equal(
    readVerifiedCheckpoint({ expectedOrigin: ORIGIN, expectedActorScope: ACTOR_B_SCOPE, storage: legacyStorage }).kind,
    "foreign_actor_or_origin",
  );
  clearVerifiedCheckpoint({ expectedOrigin: ORIGIN, expectedActorScope: ACTOR_B_SCOPE, storage: legacyStorage });
  assert.equal(
    readVerifiedCheckpoint({ expectedOrigin: ORIGIN, expectedActorScope: ACTOR_A_SCOPE, storage: legacyStorage }).kind,
    "valid",
  );

  // Auto-code Checkpoint V2: payload_snapshot.employee_code = null persists cleanly, while empty string "" is rejected
  const autoStorage = makeMemoryStorage();
  const autoCp = {
    ...validCp,
    step1_person: {
      ...validCp.step1_person,
      payload_snapshot: {
        ...validCp.step1_person.payload_snapshot,
        employee_code: null,
      },
    },
  };
  const autoPersist = persistAndVerifyCheckpoint(autoCp, autoStorage);
  assert.equal(autoPersist.ok, true);
  assert.equal(autoPersist.checkpoint.step1_person.payload_snapshot.employee_code, null);
  const readAuto = readVerifiedCheckpoint({
    expectedOrigin: ORIGIN,
    expectedActorScope: ACTOR_A_SCOPE,
    storage: autoStorage,
  });
  assert.equal(readAuto.kind, "valid");
  assert.equal(readAuto.checkpoint.step1_person.payload_snapshot.employee_code, null);

  const emptyStringCodeCp = {
    ...validCp,
    step1_person: {
      ...validCp.step1_person,
      payload_snapshot: {
        ...validCp.step1_person.payload_snapshot,
        employee_code: "",
      },
    },
  };
  assert.equal(persistAndVerifyCheckpoint(emptyStringCodeCp, makeMemoryStorage()).ok, false);
});

test("Step 2 response classifier rejects malformed 200 and accepts strict FinalizeCreate & PR #13 fallback", () => {
  // Malformed 200 (missing app_user_id) -> uncertain, never applied
  const bad1 = classifyProvisionStep2Response(200, { ok: true, account: { version: 1, intent_state: "APPLIED" } }, { operation: "create_account" });
  assert.equal(bad1.kind, "unavailable");
  assert.equal(bad1.preserveIdempotencyKey, true);

  // Malformed 200 (intent_state !== APPLIED)
  const bad2 = classifyProvisionStep2Response(200, {
    ok: true,
    account: { app_user_id: ACCOUNT_ID, intent_id: INTENT_ID, version: 1, intent_state: "IN_FLIGHT" },
  }, { operation: "create_account" });
  assert.equal(bad2.kind, "unavailable");

  // Strict FinalizeCreateEnvelope -> applied
  const okStrict = classifyProvisionStep2Response(200, {
    ok: true,
    account: makeFinalizeCreateAccount(),
  }, { operation: "create_account" });
  assert.equal(okStrict.kind, "applied");
  assert.equal(okStrict.account.accountRef, ACCOUNT_ID);
  assert.equal(okStrict.account.accountVersion, 1);

  // PR #13 fallback (revision_id: null) -> applied
  const okFallback = classifyProvisionStep2Response(200, {
    ok: true,
    replayed: true,
    account: makeFinalizeCreateAccount({
      auth_subject: null,
      version: 2,
      revision_id: null,
    }),
  }, { operation: "create_account" });
  assert.equal(okFallback.kind, "applied");
  assert.equal(okFallback.account.accountVersion, 2);
  assert.equal(okFallback.account.replayed, true);
});

test("PR #28: buildAccountListQuery builds bounded clean query without account_type or link_state", () => {
  const params = buildAccountListQuery({
    search: "an",
    enabled: "true",
    page: 2,
  });
  assert.equal(params.get("search"), "an");
  assert.equal(params.get("enabled"), "true");
  assert.equal(params.get("page"), "2");
  assert.equal(params.has("account_type"), false);
  assert.equal(params.has("link_state"), false);
  assert.equal(params.has("view"), false);
  assert.equal(params.has("tab"), false);
});

test("AdminSubnav §5.2 order renames Nhân sự, drops standalone accounts, keeps teams, and highlights Nhân sự on /admin/access/accounts", () => {
  const fullAdmin = {
    capabilities: [
      "entry_admin",
      "recruiter_master_manage",
      "team_master_manage",
      "worker_edit_history_view",
    ],
    scopes: [{ kind: "all" }],
    effective_grants: [
      { capability: "entry_admin", scope_kind: "ALL", scope_id: null },
      { capability: "recruiter_master_manage", scope_kind: "ALL", scope_id: null },
      { capability: "team_master_manage", scope_kind: "ALL", scope_id: null },
      { capability: "worker_edit_history_view", scope_kind: "ALL", scope_id: null },
    ],
  };
  const visible = visibleAdminSections(fullAdmin);
  const grouped = groupAdminSections(visible);
  assert.deepEqual(
    grouped.map((item) => (item.type === "group" ? `group:${item.label}` : `${item.section.id}:${item.section.label}`)),
    [
      "organization-persons:Người dùng",
      "permission-groups:Nhóm quyền",
      "departments:Phòng ban",
      "group:Danh mục tuyển dụng",
      "attendance:Báo cáo chấm công",
      "worker-edit-history:Lịch sử chỉnh sửa NLĐ",
      "settings-appearance:Cài đặt",
    ],
  );
  assert.equal(ADMIN_SECTIONS.some((s) => s.id === "accounts"), false);
  assert.equal(ADMIN_SECTIONS.some((s) => s.id === "effective-access"), false);
  assert.equal(ADMIN_SECTIONS.some((s) => s.id === "teams" && s.href === "/admin/catalog/teams"), true);
  assert.equal(isAdminSectionActive("/admin/organization/persons/account/11111111-1111-4111-8111-111111111111", "/admin/organization/persons"), true);
  assert.equal(isAdminSectionActive("/admin/access/groups", "/admin/access/groups"), true);
});

// ============================================================================
// 2. Unified Provision Stepper: Happy Paths + Pre-Step-1 Faults + Reload Recovery
// ============================================================================

test("Pre-Step-1 checkpoint persist failure (QuotaExceeded & read-back mismatch) aborts BEFORE POST /persons with 0 network calls", async () => {
  const brokenStorage = makeMemoryStorage({
    setItem() {
      throw new Error("QuotaExceededError");
    },
  });
  const pl = mount(PersonListManager, {
    checkpointActorScope: ACTOR_A_SCOPE,
    storage: brokenStorage,
    originOverride: ORIGIN,
  });
  await pl.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
  await pl.flush();

  findButton(pl, "+ Thêm người dùng").props.onClick();
  await pl.flush();
  const stepper = await syncChildFromTree(pl, AccountProvisionAndLinkStepper, null);
  assert.equal(
    findNode(stepper, (n) => n.props?.id === "create-person-employee-code").type,
    "output",
  );
  assert.ok(textOf(stepper.tree).includes("Tự động cấp theo chuẩn HRP0001"));
  findNode(stepper, (n) => n.props?.id === "create-person-full-name").props.onChange({ target: { value: "Trần An" } });
  findNode(stepper, (n) => n.props?.id === "create-person-reason").props.onChange({ target: { value: "Tiếp nhận" } });
  await stepper.flush();

  const postCountBefore = requests.filter((r) => r.method === "POST").length;
  findNode(stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepper.flush();
  assert.equal(requests.filter((r) => r.method === "POST").length, postCountBefore);
  assert.equal(textOf(stepper.tree).includes("Không thể lưu trạng thái tạm trước khi gửi"), true);
});

test("Happy path: Create employee WITH login + permission group executes Person -> Account -> Link -> Group, clears RAM password & checkpoint", async () => {
  const storage = makeMemoryStorage();
  const pl = mount(PersonListManager, {
    checkpointActorScope: ACTOR_A_SCOPE,
    canManageGlobalRoles: true,
    storage,
    originOverride: ORIGIN,
  });
  await pl.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
  await pl.flush();

  findButton(pl, "+ Thêm người dùng").props.onClick();
  await pl.flush();
  const stepper = await syncChildFromTree(pl, AccountProvisionAndLinkStepper, null);
  respond(findLastRequest((r) => r.url === "/api/admin/access/groups?include_inactive=false"), 200, makePermissionGroupsListEnvelope());
  respond(findLastRequest((r) => r.url === "/api/admin/catalog/teams?include_inactive=false&page=1&page_size=100"), 200, makeTeamCatalogListEnvelope());
  await stepper.flush();

  findNode(stepper, (n) => n.props?.id === "create-person-full-name").props.onChange({ target: { value: "Nguyễn Văn An" } });
  findNode(stepper, (n) => n.props?.id === "create-person-reason").props.onChange({ target: { value: "Tiếp nhận mới" } });
  findNode(stepper, (n) => n.props?.id === "provision-want-login-toggle").props.onChange({ target: { checked: true } });
  await stepper.flush();

  findNode(stepper, (n) => n.props?.id === "provision-login-id").props.onChange({ target: { value: "an.nv" } });
  findNode(stepper, (n) => n.props?.id === "provision-password").props.onChange({ target: { value: "TempPass!123" } });
  findNode(stepper, (n) => n.props?.id === "provision-password-confirm").props.onChange({ target: { value: "TempPass!123" } });
  // Select optional BoD/Admin permission group (checkboxes[0]=wantLogin, checkboxes[1]=TUYEN_DUNG, checkboxes[2]=BOD_ADMIN)
  const checkboxes = collectNodes(stepper.tree).filter((n) => n.type === "input" && n.props?.type === "checkbox");
  checkboxes[2].props.onChange({ target: { checked: true } });
  await stepper.flush();

  findNode(stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepper.flush();

  // Checkpoint MUST already exist in storage right before/during Step 1 and contain ZERO passwords!
  const cpBeforeStep1Done = storage.store.get(ACTOR_A_STORAGE_KEY);
  assert.ok(cpBeforeStep1Done);
  assert.equal(cpBeforeStep1Done.includes("TempPass!123"), false);
  assert.equal(JSON.parse(cpBeforeStep1Done).step1_person.payload_snapshot.employee_code, null);

  // Step 1: POST /api/admin/organization/persons with auto-code (employee_code: null)
  const req1 = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/organization/persons");
  assert.ok(req1);
  assert.equal(JSON.parse(req1.options.body).employee_code, null);
  respond(req1, 201, { ok: true, replayed: false, person: makePersonDetail({ employee_code: "HRP0001" }) });
  await stepper.flush();
  assert.equal(
    JSON.parse(storage.store.get(ACTOR_A_STORAGE_KEY)).step1_person.existing_employee_code,
    "HRP0001",
  );

  // Step 2: POST /api/admin/access/accounts
  const req2 = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/access/accounts");
  assert.ok(req2);
  respond(req2, 200, {
    ok: true,
    account: makeFinalizeCreateAccount(),
  });
  await stepper.flush();

  // Step 3: POST /api/admin/access/accounts/[id]/person-link
  const req3 = findLastRequest((r) => r.method === "POST" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link`);
  assert.ok(req3);
  respond(req3, 201, makeLinkPersonEnvelope({ account_version: 2, person_version: 2 }));
  await stepper.flush();

  // Step 4: POST /api/admin/access/accounts/[id]/groups (GROUP_ADMIN_ID)
  const req4 = findLastRequest((r) => r.method === "POST" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/groups`);
  assert.ok(req4);
  const req4Body = JSON.parse(req4.options.body);
  assert.equal(
    parseAssignGroupMemberBody(req4Body).ok,
    true,
    "Step 4 POST /groups body must pass real parseAssignGroupMemberBody (no idempotency_key in body)",
  );
  assert.equal(req4Body.group_id, GROUP_ADMIN_ID);
  assert.equal(req4Body.expected_account_version, 2);
  respond(req4, 201, makeAssignGroupEnvelope(GROUP_ADMIN_ID, 3));
  await stepper.flush();

  // Checkpoint cleared after full completion & success toast emitted
  assert.equal(storage.store.has(ACTOR_A_STORAGE_KEY), false);
  assert.equal(storage.store.has(PROVISION_CHECKPOINT_STORAGE_KEY), false);
  assert.equal(notifications.success.length >= 1, true);
});

test("Fault recovery: Step 1 disconnect -> reload -> Admin B sees NO banner -> Admin A resumes with exact K_person; Step 2 INDETERMINATE with intent_id reconciles with 0 password & 0 second Auth call", async () => {
  const storage = makeMemoryStorage();
  const plA = mount(PersonListManager, {
    checkpointActorScope: ACTOR_A_SCOPE,
    storage,
    originOverride: ORIGIN,
  });
  await plA.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
  await plA.flush();

  findButton(plA, "+ Thêm người dùng").props.onClick();
  await plA.flush();
  const stepperA = await syncChildFromTree(plA, AccountProvisionAndLinkStepper, null);
  findNode(stepperA, (n) => n.props?.id === "create-person-full-name").props.onChange({ target: { value: "Phạm Thị Bình" } });
  findNode(stepperA, (n) => n.props?.id === "create-person-reason").props.onChange({ target: { value: "Tiếp nhận" } });
  findNode(stepperA, (n) => n.props?.id === "provision-want-login-toggle").props.onChange({ target: { checked: true } });
  await stepperA.flush();
  findNode(stepperA, (n) => n.props?.id === "provision-login-id").props.onChange({ target: { value: "binh.pt" } });
  findNode(stepperA, (n) => n.props?.id === "provision-password").props.onChange({ target: { value: "PassWord#999" } });
  findNode(stepperA, (n) => n.props?.id === "provision-password-confirm").props.onChange({ target: { value: "PassWord#999" } });
  await stepperA.flush();

  findNode(stepperA, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepperA.flush();

  const step1Req1 = findLastRequest((r) => r.url === "/api/admin/organization/persons" && r.method === "POST");
  const kPerson = step1Req1.options.headers["Idempotency-Key"];
  const step1Body = step1Req1.options.body;
  assert.equal(JSON.parse(step1Body).employee_code, null);
  // Network drops right after Step 1 committed on server!
  rejectNetwork(step1Req1);
  await stepperA.flush();
  const uncertainCpAfterDrop = JSON.parse(storage.store.get(ACTOR_A_STORAGE_KEY));
  assert.equal(uncertainCpAfterDrop.step1_person.payload_snapshot.employee_code, null);
  assert.equal(uncertainCpAfterDrop.step1_person.existing_employee_code, null);

  // Simulate full browser reload (unmount Admin A)
  stepperA.unmount();
  plA.unmount();

  // Admin B opens page on same browser -> MUST NOT see Admin A's banner and MUST NOT delete storage
  const plB = mount(PersonListManager, {
    checkpointActorScope: ACTOR_B_SCOPE,
    storage,
    originOverride: ORIGIN,
  });
  await plB.flush();
  assert.equal(maybeButton(plB, "Tiếp tục hoàn tất"), null);
  assert.equal(storage.store.has(ACTOR_A_STORAGE_KEY), true);
  plB.unmount();

  // Admin A reloads page -> sees resume banner!
  const plA2 = mount(PersonListManager, {
    checkpointActorScope: ACTOR_A_SCOPE,
    storage,
    originOverride: ORIGIN,
  });
  await plA2.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
  await plA2.flush();

  findButton(plA2, "Tiếp tục hoàn tất").props.onClick();
  await plA2.flush();
  const stepperA2 = await syncChildFromTree(plA2, AccountProvisionAndLinkStepper, null);
  await stepperA2.flush();

  // Submit replays EXACT K_person & body -> server returns replayed: true (no duplicate person!)
  findNode(stepperA2, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepperA2.flush();
  const step1Replay = findLastRequest((r) => r.url === "/api/admin/organization/persons" && r.method === "POST");
  assert.equal(step1Replay.options.headers["Idempotency-Key"], kPerson);
  assert.equal(step1Replay.options.body, step1Body);
  respond(step1Replay, 200, {
    ok: true,
    replayed: true,
    person: makePersonDetail({ employee_code: "HRP0001", full_name: "Phạm Thị Bình" }),
  });
  await stepperA2.flush();
  // Checkpoint now holds server-allocated HRP0001 and UI displays it!
  const committedStep1Cp = JSON.parse(storage.store.get(ACTOR_A_STORAGE_KEY));
  assert.equal(committedStep1Cp.step1_person.committed_person_id, PERSON_ID);
  assert.equal(committedStep1Cp.step1_person.existing_employee_code, "HRP0001");
  assert.ok(textOf(stepperA2.tree).includes("HRP0001"));

  // After Step 1 replay post-reload, password was NOT in storage -> Stepper asks to re-enter password (0 auto-search by login_id!)
  assert.equal(requests.some((r) => r.url.includes("search=binh.pt")), false);
  findNode(stepperA2, (n) => n.props?.id === "provision-password").props.onChange({ target: { value: "PassWord#999" } });
  findNode(stepperA2, (n) => n.props?.id === "provision-password-confirm").props.onChange({ target: { value: "PassWord#999" } });
  await stepperA2.flush();

  findNode(stepperA2, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepperA2.flush();

  // Step 2 returns INDETERMINATE with intent_id -> password cleared, NEEDS_RECONCILE saved
  const step2Req = findLastRequest((r) => r.url === "/api/admin/access/accounts" && r.method === "POST");
  assert.ok(step2Req);
  respond(step2Req, 200, {
    ok: true,
    intent: makeIntentEnvelope("INDETERMINATE"),
  });
  await stepperA2.flush();

  // Password inputs must now be hidden (0 password needed for reconcile) & storage has zero secret
  assert.equal(maybeNode(stepperA2, (n) => n.props?.id === "provision-password"), null);
  assert.equal(storage.store.get(ACTOR_A_STORAGE_KEY).includes("PassWord#999"), false);

  // Trigger reconcile -> calls POST /api/admin/access/accounts/intents/[id]/reconcile (0 second POST /accounts!)
  const createAccountCountBeforeReconcile = requests.filter(
    (r) => r.url === "/api/admin/access/accounts" && r.method === "POST",
  ).length;
  findNode(stepperA2, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepperA2.flush();
  const reconcileReq = findLastRequest(
    (r) => r.url === `/api/admin/access/accounts/intents/${INTENT_ID}/reconcile`,
  );
  assert.ok(reconcileReq);
  assert.equal(
    requests.filter((r) => r.url === "/api/admin/access/accounts" && r.method === "POST").length,
    createAccountCountBeforeReconcile,
  );

  respond(reconcileReq, 200, {
    ok: true,
    account: makeFinalizeCreateAccount({ display_name: "Phạm Thị Bình" }),
  });
  await stepperA2.flush();

  // Automatically continues to Step 3 person-link!
  const linkReq = findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link`);
  assert.ok(linkReq);
  respond(linkReq, 201, makeLinkPersonEnvelope({
    account_version: 2,
    person_version: 2,
    link: { employee_code: "HRP0001", full_name: "Phạm Thị Bình" },
  }));
  await stepperA2.flush();
  assert.equal(storage.store.has(ACTOR_A_STORAGE_KEY), false);
  assert.equal(storage.store.has(PROVISION_CHECKPOINT_STORAGE_KEY), false);
});

test("Fault recovery: Step 2 disconnect BEFORE intent_id + reload keeps frozen K_account (0 login_id search), Step 3 RECRUITER_LINK_MISMATCH + 409 reload + Step 4 partial failure never repeat committed steps", async () => {
  const storage = makeMemoryStorage();
  const pl = mount(PersonListManager, {
    checkpointActorScope: ACTOR_A_SCOPE,
    canManageGlobalRoles: true,
    storage,
    originOverride: ORIGIN,
  });
  await pl.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope([makePersonSummary()]));
  await pl.flush();

  // Open login for existing active employee -> skips POST /persons completely!
  findButton(pl, "Mở đăng nhập").props.onClick();
  await pl.flush();
  const stepper1 = await syncChildFromTree(pl, AccountProvisionAndLinkStepper, null);
  respond(findLastRequest((r) => r.url === "/api/admin/access/groups?include_inactive=false"), 200, makePermissionGroupsListEnvelope());
  respond(findLastRequest((r) => r.url === "/api/admin/catalog/teams?include_inactive=false&page=1&page_size=100"), 200, makeTeamCatalogListEnvelope());
  await stepper1.flush();
  findNode(stepper1, (n) => n.props?.id === "open-login-reason").props.onChange({ target: { value: "Mở đăng nhập nhân viên" } });
  findNode(stepper1, (n) => n.props?.id === "provision-login-id").props.onChange({ target: { value: "an.nv" } });
  findNode(stepper1, (n) => n.props?.id === "provision-password").props.onChange({ target: { value: "InitPass!11" } });
  findNode(stepper1, (n) => n.props?.id === "provision-password-confirm").props.onChange({ target: { value: "InitPass!11" } });
  // Check two permission groups: TUYEN_DUNG & BOD_ADMIN, and uncheck inline recruiter activation so Step 4 finishes cleanly
  const groupChecks1 = collectNodes(stepper1.tree).filter((n) => n.type === "input" && n.props?.type === "checkbox");
  groupChecks1[0].props.onChange({ target: { checked: true } });
  await stepper1.flush();
  const groupChecks2 = collectNodes(stepper1.tree).filter((n) => n.type === "input" && n.props?.type === "checkbox");
  groupChecks2[1].props.onChange({ target: { checked: true } });
  await stepper1.flush();
  const afterChecks = collectNodes(stepper1.tree).filter((n) => n.type === "input" && n.props?.type === "checkbox");
  afterChecks[2].props.onChange({ target: { checked: false } });
  await stepper1.flush();

  findNode(stepper1, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepper1.flush();
  // Zero POST /persons calls in open-login-existing mode!
  assert.equal(requests.some((r) => r.method === "POST" && r.url === "/api/admin/organization/persons"), false);

  const acctReq1 = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/access/accounts");
  const kAccount = acctReq1.options.headers["Idempotency-Key"];
  // Disconnect BEFORE receiving intent_id!
  rejectNetwork(acctReq1);
  await stepper1.flush();

  // Password must NEVER be in storage
  assert.equal(storage.store.get(ACTOR_A_STORAGE_KEY).includes("InitPass!11"), false);

  // Full reload (unmount & remount)
  stepper1.unmount();
  pl.unmount();

  const plReload = mount(PersonListManager, {
    checkpointActorScope: ACTOR_A_SCOPE,
    canManageGlobalRoles: true,
    storage,
    originOverride: ORIGIN,
  });
  await plReload.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope([makePersonSummary()]));
  await plReload.flush();

  findButton(plReload, "Tiếp tục hoàn tất").props.onClick();
  await plReload.flush();
  const stepper2 = await syncChildFromTree(plReload, AccountProvisionAndLinkStepper, null);
  // Server verification GET /persons/[id] runs automatically on resume
  const verifyGet = findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/organization/persons/${PERSON_ID}`);
  assert.ok(verifyGet);
  respond(verifyGet, 200, { ok: true, authorization_date: AUTH_DATE, as_of: AS_OF, person: makePersonDetail() });
  await stepper2.flush();

  // Zero auto-search of /accounts?search=an.nv!
  assert.equal(requests.some((r) => r.url.includes("/api/admin/access/accounts?")), false);
  assert.equal(textOf(stepper2.tree).includes("Cần nhập lại mật khẩu tạm để tiếp tục sau khi tải lại trang"), true);

  // Re-enter password -> replays EXACT frozen K_account!
  findNode(stepper2, (n) => n.props?.id === "provision-password").props.onChange({ target: { value: "InitPass!11" } });
  findNode(stepper2, (n) => n.props?.id === "provision-password-confirm").props.onChange({ target: { value: "InitPass!11" } });
  await stepper2.flush();
  findNode(stepper2, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepper2.flush();

  const acctReq2 = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/access/accounts");
  assert.equal(acctReq2.options.headers["Idempotency-Key"], kAccount);

  // First test malformed 200 -> stays uncertain, does NOT advance to Step 3!
  respond(acctReq2, 200, { ok: true, account: { version: 1 } });
  await stepper2.flush();
  assert.equal(requests.some((r) => r.url.includes("/person-link")), false);

  // Retry exact same K_account -> valid APPLIED response
  findNode(stepper2, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepper2.flush();
  const acctReq3 = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/access/accounts");
  assert.equal(acctReq3.options.headers["Idempotency-Key"], kAccount);
  respond(acctReq3, 200, {
    ok: true,
    account: makeFinalizeCreateAccount(),
  });
  await stepper2.flush();

  // Step 3: first return 409 VERSION_CONFLICT -> reload versions -> retry without repeating Step 2!
  const linkReq1 = findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link`);
  assert.ok(linkReq1);
  respond(linkReq1, 409, { ok: false, code: "VERSION_CONFLICT" });
  await stepper2.flush();

  const accountPostCountAfterStep2 = requests.filter(
    (r) => r.method === "POST" && r.url === "/api/admin/access/accounts",
  ).length;

  findButton(stepper2, "Tải lại dữ liệu mới nhất từ máy chủ").props.onClick();
  await stepper2.flush();
  respond(findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/organization/persons/${PERSON_ID}`), 200, {
    ok: true,
    authorization_date: AUTH_DATE,
    as_of: AS_OF,
    person: makePersonDetail({ version: 2 }),
  });
  respond(findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}`), 200, {
    ok: true,
    account: makeAccount({ version: 2 }),
  });
  await stepper2.flush();

  // Retry Step 3 -> returns 409 RECRUITER_LINK_MISMATCH -> displays RecruiterConfirmPicker
  findNode(stepper2, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepper2.flush();
  const linkReq2 = findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link`);
  assert.equal(JSON.parse(linkReq2.options.body).expected_person_version, 2);
  assert.equal(JSON.parse(linkReq2.options.body).expected_account_version, 2);
  respond(linkReq2, 409, { ok: false, code: "RECRUITER_LINK_MISMATCH" });
  await stepper2.flush();

  const pickerNode = findNode(stepper2, (n) => n.props?.id === "provision-recruiter-confirm-picker");
  pickerNode.props.onSelect(makePersonnel({ recruiter_id: RECRUITER_ID }));
  await stepper2.flush();
  findNode(stepper2, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepper2.flush();

  const linkReq3 = findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link`);
  assert.equal(JSON.parse(linkReq3.options.body).confirmed_recruiter_id, RECRUITER_ID);
  respond(linkReq3, 201, makeLinkPersonEnvelope({ account_version: 3, person_version: 3 }));
  await stepper2.flush();

  // Step 4: group 1 (TUYEN_DUNG) -> 201; group 2 (BOD_ADMIN) -> 503 uncertain!
  const groupReq1 = findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/groups`);
  const groupReq1Body = JSON.parse(groupReq1.options.body);
  assert.equal(parseAssignGroupMemberBody(groupReq1Body).ok, true);
  assert.equal(groupReq1Body.group_id, GROUP_RECRUIT_ID);
  respond(groupReq1, 201, makeAssignGroupEnvelope(GROUP_RECRUIT_ID, 4));
  await stepper2.flush();

  const groupReq2 = findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/groups`);
  const kGroupAdmin = groupReq2.options.headers["Idempotency-Key"];
  const groupReq2Body = JSON.parse(groupReq2.options.body);
  assert.equal(parseAssignGroupMemberBody(groupReq2Body).ok, true);
  assert.equal(groupReq2Body.group_id, GROUP_ADMIN_ID);
  assert.equal(groupReq2Body.expected_account_version, 4);
  respond(groupReq2, 503, { ok: false, code: "AUTHZ_UNAVAILABLE" });
  await stepper2.flush();

  // Retry Step 4 -> NEVER repeats Step 2, Step 3, or Group 1; replays ONLY GROUP_ADMIN_ID with EXACT Idempotency-Key!
  const linkCountBeforeGroupRetry = requests.filter((r) => r.url.includes("/person-link")).length;
  findNode(stepper2, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepper2.flush();
  const groupReq2Retry = findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/groups`);
  assert.equal(JSON.parse(groupReq2Retry.options.body).group_id, GROUP_ADMIN_ID);
  assert.equal(groupReq2Retry.options.headers["Idempotency-Key"], kGroupAdmin);
  assert.equal(
    requests.filter((r) => r.method === "POST" && r.url === "/api/admin/access/accounts").length,
    accountPostCountAfterStep2,
  );
  assert.equal(
    requests.filter((r) => r.url.includes("/person-link")).length,
    linkCountBeforeGroupRetry,
  );

  respond(groupReq2Retry, 201, makeAssignGroupEnvelope(GROUP_ADMIN_ID, 5));
  await stepper2.flush();
  assert.equal(storage.store.has(ACTOR_A_STORAGE_KEY), false);
  assert.equal(storage.store.has(PROVISION_CHECKPOINT_STORAGE_KEY), false);
});

// ============================================================================
// 3. PersonDetailManager: 4 Blocks, Isolated RESET_PASSWORD, Local 503 Degrade
// ============================================================================

test("PersonDetailManager renders 4 blocks on 1 page, hides NORMAL/SHARED/SERVICE, isolates RESET_PASSWORD with 0 Auth retry, and degrades Block 3/4 503 locally", async () => {
  const storage = makeMemoryStorage();
  const pd = mount(PersonDetailManager, {
    personId: PERSON_ID,
    checkpointActorScope: ACTOR_A_SCOPE,
    canManageGlobalRoles: true,
    storage,
    originOverride: ORIGIN,
  });
  await pd.flush();

  respond(
    findLastRequest((r) => r.url === `/api/admin/organization/persons/${PERSON_ID}`),
    200,
    {
      ok: true,
      authorization_date: AUTH_DATE,
      as_of: AS_OF,
      person: makePersonDetail({
        recruiter_id: RECRUITER_ID,
        active_account_link: {
          link_id: LINK_ID,
          account_ref: ACCOUNT_ID,
          login_id: "an.nv",
          display_name: "Nguyễn Văn An",
          enabled: true,
          account_version: 2,
          started_at: AS_OF,
          source_kind: "ADMIN_MUTATION",
          evidence_date: null,
          version: 1,
        },
      }),
    },
  );
  await pd.flush();

  // Verify all 4 blocks exist on 1 page, zero NORMAL/SHARED/SERVICE in Block 2, zero create recruiter button
  assert.ok(maybeNode(pd, (n) => n.props?.["data-testid"] === "person-block-1-org"));
  const block2 = findNode(pd, (n) => n.props?.["data-testid"] === "person-block-2-login");
  assert.equal(/\b(NORMAL|SHARED|SERVICE)\b/.test(textOf(block2)), false);
  assert.equal(textOf(block2).includes("Phân loại"), false);
  assert.ok(maybeNode(pd, (n) => n.props?.["data-testid"] === "person-block-3-roles"));
  assert.ok(maybeNode(pd, (n) => n.props?.["data-testid"] === "person-block-4-recruitment"));
  assert.equal(maybeButton(pd, "Kích hoạt nghiệp vụ tuyển dụng"), null);

  // Block 4 fetches GET /api/admin/catalog/personnel/[recruiterId] -> simulate 503 local degrade
  const recReq = findLastRequest((r) => r.url === `/api/admin/catalog/personnel/${RECRUITER_ID}`);
  assert.ok(recReq);
  respond(recReq, 503, { ok: false, code: "UNAVAILABLE" });
  await pd.flush();
  // Blocks 1 & 2 stay completely usable while Block 4 shows local retry!
  assert.ok(maybeButton(pd, "Thử tải lại khối Tuyển dụng"));
  assert.ok(maybeButton(pd, "Đặt lại mật khẩu"));
  assert.ok(maybeButton(pd, "Khóa đăng nhập"));

  // Retry Block 4 -> succeeds and shows recruiter summary + deep link ?recruiter=<id>
  findButton(pd, "Thử tải lại khối Tuyển dụng").props.onClick();
  await pd.flush();
  respond(
    findLastRequest((r) => r.url === `/api/admin/catalog/personnel/${RECRUITER_ID}`),
    200,
    { ok: true, personnel: makePersonnel() },
  );
  await pd.flush();
  assert.equal(
    collectNodes(pd.tree).some((n) => n.props?.href === `/admin/catalog/personnel?recruiter=${RECRUITER_ID}`),
    true,
  );

  // Mount Block 3 AccountGroupsSection and simulate 503 local degrade
  const block3Child = await syncChildFromTree(pd, AccountGroupsSection, null);
  const groupsReq = findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/groups`);
  assert.ok(groupsReq);
  respond(groupsReq, 503, { ok: false, code: "AUTHZ_UNAVAILABLE" });
  await block3Child.flush();
  // Parent PersonDetailManager stays ready (not broken!)
  assert.ok(maybeButton(pd, "Sửa hồ sơ"));

  // Isolated RESET_PASSWORD: 500 ACCOUNT_OPERATION_AUTH_APPLIED_UNRECORDED -> clears RAM password, 0 retry, 0 reconcile, 0 storage writes
  findButton(pd, "Đặt lại mật khẩu").props.onClick();
  await pd.flush();
  findNode(pd, (n) => n.props?.id === "person-reset-password").props.onChange({ target: { value: "NewPass!888" } });
  findNode(pd, (n) => n.props?.id === "person-reset-password-confirm").props.onChange({ target: { value: "NewPass!888" } });
  await pd.flush();

  findNode(pd, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await pd.flush();
  const resetReq = findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/reset-password`);
  assert.ok(resetReq);
  respond(resetReq, 500, { ok: false, code: "ACCOUNT_OPERATION_AUTH_APPLIED_UNRECORDED" });
  await pd.flush();

  // Passwords cleared, submit hidden (manualCheckLocked), 0 reconcile calls, 0 storage writes!
  assert.equal(findNode(pd, (n) => n.props?.id === "person-reset-password").props.value, "");
  assert.equal(maybeNode(pd, (n) => n.props?.type === "submit"), null);
  assert.equal(requests.some((r) => r.url.includes("/reconcile")), false);
  assert.equal(storage.store.size, 0);
});

// ============================================================================
// 5. Personnel Catalog UX Gate (HR_OPERATOR / Catalog-only) & ?recruiter=<uuid>
// ============================================================================

test("Team roster keeps the return link and restores the server team filter after searching other personnel", async () => {
  const team = { team_id: GROUP_RECRUIT_ID, display_name: "Tổ Bắc", code: "BAC", active: true, version: 2, revision_count: 1 };
  const teamReturnHref = `/admin/departments/${DEPT_ID}?view=teams`;
  const roster = mount(PersonnelCatalogManager, { team, teamReturnHref, canManageAccountLinks: false });
  await roster.flush();
  const readList = () => new URL(findLastRequest((r) => r.url.startsWith("/api/admin/catalog/personnel?")).url, "https://test.local");
  assert.equal(readList().searchParams.get("team_id"), team.team_id);
  findNode(roster, (n) => n.props?.href === teamReturnHref);
  findButton(roster, "Tìm người để phân vào tổ").props.onClick();
  await roster.flush();
  assert.equal(readList().searchParams.has("team_id"), false);
  findButton(roster, "Xem thành viên của tổ").props.onClick();
  await roster.flush();
  assert.equal(readList().searchParams.get("team_id"), team.team_id);
  assert.equal(maybeButton(roster, "Tạo nhân sự từ tài khoản"), null);
  roster.unmount();

  // Remounting under a different team/recruiter context resets internal filter and search state (simulating server key={team:recruiter})
  const teamB = { team_id: GROUP_ADMIN_ID, display_name: "Tổ Nam", code: "NAM", active: false, version: 4, revision_count: 1 };
  const rosterB = mount(PersonnelCatalogManager, { team: teamB, teamReturnHref, canManageAccountLinks: false });
  await rosterB.flush();
  assert.equal(readList().searchParams.get("team_id"), teamB.team_id);
  assert.equal(textOf(rosterB.tree).includes("Ngừng hoạt động"), true);
  rosterB.unmount();

  const directR2 = mount(PersonnelCatalogManager, { canManageAccountLinks: false, initialRecruiterId: RECRUITER_PAGE2_ID });
  await directR2.flush();
  assert.ok(findLastRequest((r) => r.url === `/api/admin/catalog/personnel/${RECRUITER_PAGE2_ID}`));
  assert.equal(readList().searchParams.has("team_id"), false);
});

test("Empty team finds candidate, assigns via PersonnelTeamMembershipManager, and refreshes effective team roster after save/unassign", async () => {
  const team = { team_id: GROUP_RECRUIT_ID, display_name: "Tổ Bắc", code: "BAC", active: true, version: 2, revision_count: 1 };
  const teamB = { team_id: GROUP_ADMIN_ID, display_name: "Tổ Nam", code: "NAM", active: true, version: 3, revision_count: 1 };
  const member = makePersonnel({ recruiter_id: RECRUITER_ID, display_name: "Ứng Viên Tổ", version: 2, team_names: [] });
  const membershipId = "86000000-0000-4000-8000-000000000001";
  const roster = mount(PersonnelCatalogManager, {
    team,
    teamReturnHref: `/admin/departments/${DEPT_ID}?view=teams`,
    canManageAccountLinks: false,
  });
  await roster.flush();

  // 1) Empty team state -> click CTA "Tìm người để phân vào tổ" inside empty state
  const initialReq = findLastRequest((r) => r.url.startsWith("/api/admin/catalog/personnel?"));
  assert.equal(new URL(initialReq.url, "https://test.local").searchParams.get("team_id"), team.team_id);
  respond(initialReq, 200, {
    ok: true,
    list: { authorization_date: AUTH_DATE, include_inactive: false, search: null, page: 1, page_size: 25, total: 0, personnel: [] },
  });
  await roster.flush();
  const findCandidateButtons = collectNodes(roster.tree).filter(
    (n) => typeof n.props?.onClick === "function" && textOf(n).trim() === "Tìm người để phân vào tổ",
  );
  assert.equal(findCandidateButtons.length, 2, "Expected header and empty-team CTAs to find personnel");
  findCandidateButtons[1].props.onClick();
  await roster.flush();

  // 2) Load all personnel -> open "Quản lý nhóm" -> assign to Tổ Bắc with preferredTeam pre-selected
  const allReq = findLastRequest((r) => r.url.startsWith("/api/admin/catalog/personnel?"));
  assert.equal(new URL(allReq.url, "https://test.local").searchParams.has("team_id"), false);
  respond(allReq, 200, {
    ok: true,
    list: { authorization_date: AUTH_DATE, include_inactive: false, search: null, page: 1, page_size: 25, total: 1, personnel: [member] },
  });
  await roster.flush();

  findButton(roster, "Quản lý nhóm").props.onClick({ currentTarget: {} });
  await roster.flush();
  const membershipNode = findNode(
    roster,
    (n) => typeof n.type === "function" && n.type.name === "PersonnelTeamMembershipManager",
  );
  assert.equal(membershipNode.props.preferredTeam?.team_id, team.team_id);
  const membershipModal = await syncChildFromTree(roster, PersonnelTeamMembershipManager);

  // Respond to CURRENT/SCHEDULED/HISTORY reads for member
  for (const state of ["current", "scheduled", "history"]) {
    const req = findLastRequest((r) => r.url.includes("/api/admin/catalog/team-memberships?") && r.url.includes(`state=${state}`));
    respond(req, 200, { ok: true, list: { authorization_date: AUTH_DATE, page: 1, page_size: 25, total: 0, memberships: [] } });
  }
  await membershipModal.flush();

  findButton(membershipModal, "Gán nhóm").props.onClick();
  await membershipModal.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/catalog/teams?")), 200, {
    ok: true,
    list: { authorization_date: AUTH_DATE, include_inactive: false, search: null, page: 1, page_size: 100, total: 2, teams: [team, teamB] },
  });
  await membershipModal.flush();
  assert.equal(findNode(membershipModal, (n) => n.props?.id === "membership-team").props.value, team.team_id);

  findNode(membershipModal, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await membershipModal.flush();
  const assignReq = findLastRequest((r) => r.method === "POST" && r.url.endsWith(`/team-memberships/${team.team_id}`));
  assert.ok(assignReq);
  respond(assignReq, 200, {
    ok: true,
    membership: {
      membership_id: membershipId,
      recruiter_id: member.recruiter_id,
      team_id: team.team_id,
      valid_from: AUTH_DATE,
      valid_to: null,
      recruiter_version: 3,
      revision_id: "87000000-0000-4000-8000-000000000001",
      change: "ASSIGN",
    },
  });
  await membershipModal.flush();

  // Authoritative reload after assign -> toggle back to team roster -> assigned member appears
  const assignedMember = { ...member, version: 3, team_names: [team.display_name] };
  respond(findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/catalog/personnel/${member.recruiter_id}`), 200, {
    ok: true,
    personnel: assignedMember,
  });
  respond(findLastRequest((r) => r.url.includes("/api/admin/catalog/team-memberships?") && r.url.includes("state=current")), 200, {
    ok: true,
    list: {
      authorization_date: AUTH_DATE,
      page: 1,
      page_size: 25,
      total: 1,
      memberships: [{
        membership_id: membershipId,
        recruiter_id: member.recruiter_id,
        team_id: team.team_id,
        team_display_name: team.display_name,
        valid_from: AUTH_DATE,
        valid_to: null,
        recruiter_version: 3,
        state: "CURRENT",
      }],
    },
  });
  respond(findLastRequest((r) => r.url.includes("/api/admin/catalog/team-memberships?") && r.url.includes("state=scheduled")), 200, {
    ok: true,
    list: { authorization_date: AUTH_DATE, page: 1, page_size: 25, total: 0, memberships: [] },
  });
  respond(findLastRequest((r) => r.url.includes("/api/admin/catalog/team-memberships?") && r.url.includes("state=history")), 200, {
    ok: true,
    list: { authorization_date: AUTH_DATE, page: 1, page_size: 25, total: 0, memberships: [] },
  });
  await membershipModal.flush();

  findButton(roster, "Xem thành viên của tổ").props.onClick();
  await roster.flush();
  const teamListReq1 = findLastRequest((r) => r.url.startsWith("/api/admin/catalog/personnel?"));
  assert.equal(new URL(teamListReq1.url, "https://test.local").searchParams.get("team_id"), team.team_id);
  respond(teamListReq1, 200, {
    ok: true,
    list: { authorization_date: AUTH_DATE, include_inactive: false, search: null, page: 1, page_size: 25, total: 1, personnel: [assignedMember] },
  });
  await roster.flush();
  assert.equal(textOf(roster.tree).includes("Ứng Viên Tổ"), true);

  // 3) Unassign right from team roster -> post-save effective refetch updates team roster immediately
  await syncChildFromTree(roster, PersonnelTeamMembershipManager, membershipModal);
  const currentSectionNode = findNode(
    membershipModal,
    (n) => typeof n.type === "function" && n.type.name === "MembershipSection" && n.props?.state === "CURRENT",
  );
  const currentSection = mount(currentSectionNode.type, currentSectionNode.props);
  assert.ok(maybeButton(currentSection, "Chuyển nhóm"));
  findButton(currentSection, "Bỏ gán").props.onClick();
  currentSection.unmount();
  await membershipModal.flush();
  findNode(membershipModal, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await membershipModal.flush();
  const unassignReq = findLastRequest((r) => r.method === "POST" && r.url.endsWith("/team-memberships/unassign"));
  assert.ok(unassignReq);
  respond(unassignReq, 200, {
    ok: true,
    membership: {
      membership_id: membershipId,
      recruiter_id: member.recruiter_id,
      team_id: team.team_id,
      valid_from: AUTH_DATE,
      valid_to: AUTH_DATE,
      recruiter_version: 4,
      revision_id: "87000000-0000-4000-8000-000000000002",
      change: "UNASSIGN",
    },
  });
  await membershipModal.flush();

  const requestsBeforeReload = requests.length;
  respond(findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/catalog/personnel/${member.recruiter_id}`), 200, {
    ok: true,
    personnel: { ...member, version: 4, team_names: [] },
  });
  respond(findLastRequest((r) => r.url.includes("/api/admin/catalog/team-memberships?") && r.url.includes("state=current")), 200, {
    ok: true,
    list: { authorization_date: AUTH_DATE, page: 1, page_size: 25, total: 0, memberships: [] },
  });
  respond(findLastRequest((r) => r.url.includes("/api/admin/catalog/team-memberships?") && r.url.includes("state=scheduled")), 200, {
    ok: true,
    list: { authorization_date: AUTH_DATE, page: 1, page_size: 25, total: 0, memberships: [] },
  });
  respond(findLastRequest((r) => r.url.includes("/api/admin/catalog/team-memberships?") && r.url.includes("state=history")), 200, {
    ok: true,
    list: {
      authorization_date: AUTH_DATE,
      page: 1,
      page_size: 25,
      total: 1,
      memberships: [{
        membership_id: membershipId,
        recruiter_id: member.recruiter_id,
        team_id: team.team_id,
        team_display_name: team.display_name,
        valid_from: AUTH_DATE,
        valid_to: AUTH_DATE,
        recruiter_version: 4,
        state: "HISTORY",
      }],
    },
  });
  await membershipModal.flush();
  await roster.flush();

  const refreshedTeamReq = requests.slice(requestsBeforeReload).find(
    (r) => r.method === "GET" && r.url.startsWith("/api/admin/catalog/personnel?") && r.url.includes(`team_id=${team.team_id}`),
  );
  assert.ok(refreshedTeamReq, "Saving membership from team roster must refetch server team_id roster");
  respond(refreshedTeamReq, 200, {
    ok: true,
    list: { authorization_date: AUTH_DATE, include_inactive: false, search: null, page: 1, page_size: 25, total: 0, personnel: [] },
  });
  await roster.flush();
  assert.equal(textOf(roster.tree).includes("Tổ đội chưa có thành viên"), true);
});

test("Department teams validate the department envelope and expose only permitted operations", async () => {
  const { TeamCatalogManager } = repoRequire("./src/components/admin/team-catalog-manager.tsx");
  const row = { team_id: GROUP_RECRUIT_ID, code: "BAC", display_name: "Tổ Bắc", active: true, version: 2 };
  const payload = { ok: true, authorization_date: AUTH_DATE, department_id: DEPT_ID, system_key: "RECRUITMENT",
    include_inactive: true, page: 1, page_size: 25, search: null, total: 1, has_more: false, teams: [row] };
  const cases = [
    { canManageCatalog: true, response: payload, visible: true },
    { canManageCatalog: false, response: payload, visible: true },
    { canManageCatalog: true, response: { ...payload, department_id: ADMIN_A_ID }, visible: false },
    { canManageCatalog: true, response: { ...payload, teams: [{ ...row, code: "__system_vendor__" }] }, visible: false },
  ];
  for (const { canManageCatalog, response, visible } of cases) {
    const page = mount(TeamCatalogManager, { departmentId: DEPT_ID, canManageCatalog, canManageTeamLeaders: false });
    await page.flush();
    respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments/recruitment/teams?")), 200, response);
    await page.flush();
    assert.equal(Boolean(maybeNode(page, (n) => n.type === "td" && textOf(n) === row.display_name)), visible);
    assert.equal(Boolean(maybeButton(page, "Chỉnh sửa")), canManageCatalog && visible);
    assert.equal(Boolean(maybeButton(page, "Trưởng nhóm")), canManageCatalog && visible);
    assert.equal(Boolean(maybeNode(page, (n) => n.props?.href?.includes("team_id="))), canManageCatalog && visible);
    assert.equal(Boolean(maybeButton(page, "Thêm nhóm")), canManageCatalog && visible);
    if (canManageCatalog && visible) {
      findButton(page, "Trưởng nhóm").props.onClick();
      await page.flush();
      findNode(page, (n) => n.props?.team?.team_id === row.team_id && n.props.canManageLeaders === false);
    }
    page.unmount();
  }
});

const catalogTeam = { team_id: GROUP_RECRUIT_ID, code: "BAC", display_name: "Tổ Bắc", active: true, version: 2 };

function departmentTeamsPage(teams, overrides = {}) {
  return { ok: true, authorization_date: AUTH_DATE, department_id: DEPT_ID, system_key: "RECRUITMENT",
    include_inactive: true, page: 1, page_size: 25, search: null, total: teams.length, has_more: false, teams, ...overrides };
}

async function openTeamDialog(action, teams, onTeamMutated) {
  const { TeamCatalogManager } = repoRequire("./src/components/admin/team-catalog-manager.tsx");
  const page = mount(TeamCatalogManager, { departmentId: DEPT_ID, canManageCatalog: true, onTeamMutated });
  assert.equal(maybeButton(page, "Thêm nhóm"), null);
  respond(findLastRequest(r => r.url.startsWith("/api/admin/departments/recruitment/teams?")), 200, departmentTeamsPage(teams));
  await page.flush();
  findButton(page, action).props.onClick();
  await page.flush();
  if (action === "Thêm nhóm") {
    findNode(page, n => n.props.id === "team-code").props.onChange("BAC");
  }
  if (action !== "Ngừng hoạt động") {
    findNode(page, n => n.props.id === "team-name").props.onChange("Tổ Bắc");
  }
  findNode(page, n => n.type?.name === "ReasonField").props.onChange("Xác nhận");
  await page.flush();
  return page;
}

function submitTeamDialog(page) {
  const modal = findNode(page, n => n.type === dialogStub.Content);
  const form = findNode({ tree: modal }, n => n.type === "form");
  form.props.onSubmit({ preventDefault() {} });
}

test("Department create rechecks the department list if it changes while the dialog is open", async () => {
  const page = await openTeamDialog("Thêm nhóm", []);
  const search = findNode(page, n => n.type === "form" && n.props.className.includes("sm:flex-row"));
  search.props.onSubmit({ preventDefault() {} });
  await page.flush();
  respond(findLastRequest(r => r.url.startsWith("/api/admin/departments/recruitment/teams?")), 200,
    departmentTeamsPage([], { department_id: ADMIN_A_ID }));
  await page.flush();
  assert.equal(maybeButton(page, "Thêm nhóm"), null);
  submitTeamDialog(page);
  assert.equal(requests.some(r => r.method === "POST"), false);
});

test("Team dialog close button has a 44px mobile touch target and keeps its compact desktop size", async () => {
  const page = await openTeamDialog("Thêm nhóm", []);
  const close = findNode(page, n => n.type === "button" && n.props["aria-label"] === "Đóng hộp thoại");
  assert.match(close.props.className, /(?:^|\s)size-11(?:\s|$)/);
  assert.match(close.props.className, /(?:^|\s)sm:size-10(?:\s|$)/);
});

test("An unresolved create can leave the dialog on permission loss and only replay once permission returns", async () => {
  const page = await openTeamDialog("Thêm nhóm", []);
  submitTeamDialog(page);
  const original = findLastRequest(r => r.method === "POST");
  rejectNetwork(original);
  await page.flush();
  page.setProps({ departmentId: DEPT_ID, canManageCatalog: false });
  findNode(page, n => n.type === dialogStub.Root).props.onOpenChange(false);
  await page.flush();
  assert.equal(findNode(page, n => n.type === dialogStub.Root).props.open, false);
  const retry = () => findButton(page, "Thử lại thao tác");
  assert.equal(retry().props.disabled, true);
  retry().props.onClick();
  assert.equal(requests.filter(r => r.method === "POST").length, 1);
  page.setProps({ departmentId: DEPT_ID, canManageCatalog: true });
  retry().props.onClick();
  const replay = findLastRequest(r => r.method === "POST");
  assert.notEqual(replay, original);
  assert.equal(replay.options.body, original.options.body);
  assert.equal(replay.options.headers["Idempotency-Key"], original.options.headers["Idempotency-Key"]);
});

for (const [action, failure] of [["Thêm nhóm", "network"], ["Chỉnh sửa", "503"], ["Ngừng hoạt động", "malformed"]]) {
  test(`Team dialog ${action} freezes its submitted fields and retries exactly once after ${failure}`, async () => {
    const page = await openTeamDialog(action, action === "Thêm nhóm" ? [] : [catalogTeam]);
    // Two submissions in the same event turn, before React can disable the button.
    submitTeamDialog(page);
    submitTeamDialog(page);
    const writes = () => requests.filter(r => r.method === "POST" || r.method === "PATCH");
    assert.equal(writes().length, 1);
    const original = writes()[0];
    if (failure === "network") rejectNetwork(original);
    else respond(original, failure === "503" ? 503 : 200, {});
    await page.flush();

    for (const field of collectNodes(page.tree).filter(n => ["Field", "ReasonField"].includes(n.type?.name))) {
      const input = collectNodes(field.type(field.props)).find(n => n.type === "input" || n.type === "textarea");
      assert.equal(input.props.readOnly, true);
      field.props.onChange("Giá trị khác");
      await page.flush();
      const current = findNode(page, n => n.type === field.type && n.props.id === field.props.id);
      assert.equal(current.props.value, field.props.value);
    }
    assert.equal(findNode(page, n => n.props["aria-label"] === "Đóng hộp thoại").props.disabled, true);
    const actions = findNode(page, n => n.type?.name === "DialogActions");
    const cancel = findNode({ tree: actions.type(actions.props) }, n => n.type === "button" && textOf(n) === "Hủy");
    assert.equal(cancel.props.disabled, true);
    // Both Escape and outside click request closure through the controlled Radix Root.
    findNode(page, n => n.type === dialogStub.Root).props.onOpenChange(false);
    await page.flush();
    assert.equal(findNode(page, n => n.type === dialogStub.Root).props.open, true);
    const retry = findButton(page, "Thử lại thao tác");
    retry.props.onClick(); retry.props.onClick();
    assert.equal(writes().length, 2);
    assert.equal(writes()[1].options.body, original.options.body);
    assert.equal(writes()[1].options.headers["Idempotency-Key"], original.options.headers["Idempotency-Key"]);
    assert.equal(writes()[1].method, original.method);
    assert.equal(writes()[1].url, original.url);
    respond(writes()[1], 400, {});
    await page.flush();
    assert.equal(findNode(page, n => n.props["aria-label"] === "Đóng hộp thoại").props.disabled, false);
  });
}

for (const complete of ["success", "network failure", "reconciliation"]) {
  test(`Team workspace ignores late ${complete} when its user navigates away`, async () => {
    let callbacks = 0;
    const page = await openTeamDialog("Thêm nhóm", [], async () => { callbacks++; return true; });
    submitTeamDialog(page);
    const write = findLastRequest(r => r.method === "POST");
    const applied = { ok: true, team: { ...catalogTeam, revision_id: GROUP_RECRUIT_ID, created: true } };
    if (complete === "reconciliation") {
      respond(write, 200, applied);
      await page.flush();
      assert.equal(notifications.success.length, 1);
    }
    const started = requests.length;
    const beforeLeave = JSON.stringify(notifications);
    page.unmount();
    if (complete === "reconciliation") {
      const reload = findLastRequest(r => r.url.startsWith("/api/admin/catalog/teams?"));
      respond(reload, 200, {ok:true, list:{authorization_date:AUTH_DATE, include_inactive:true, search:"BAC",
        page:1, page_size:25, total:1, teams:[{...catalogTeam, revision_count:1}]}});
    } else if (complete === "success") respond(write, 200, applied);
    else rejectNetwork(write);
    await page.flush();
    assert.equal(JSON.stringify(notifications), beforeLeave);
    assert.equal(requests.length, started);
    assert.equal(callbacks, 0);
  });
}

test("PersonnelCatalogManager hides create-from-account & link buttons with 0 link-status calls for HR_OPERATOR/Catalog-only, and loads ?recruiter=<uuid> directly outside page 1", async () => {
  // 5a) HR_OPERATOR / Catalog-only (canManageAccountLinks = false)
  const pcmHr = mount(PersonnelCatalogManager, {
    canManageAccountLinks: false,
    initialRecruiterId: RECRUITER_PAGE2_ID,
  });
  await pcmHr.flush();

  // Direct detail fetch for ?recruiter=<uuid> outside page 1!
  const directRecReq = findLastRequest((r) => r.url === `/api/admin/catalog/personnel/${RECRUITER_PAGE2_ID}`);
  assert.ok(directRecReq);
  const listReq = findLastRequest((r) => r.url.startsWith("/api/admin/catalog/personnel?"));
  assert.ok(listReq);

  // Page 1 returns a DIFFERENT recruiter (does NOT contain RECRUITER_PAGE2_ID)
  respond(listReq, 200, {
    ok: true,
    list: {
      authorization_date: AUTH_DATE,
      search: null,
      include_inactive: false,
      page: 1,
      page_size: 25,
      total: 30,
      personnel: [makePersonnel({ recruiter_id: RECRUITER_ID, display_name: "Trang 1 User" })],
    },
  });
  respond(directRecReq, 200, {
    ok: true,
    personnel: makePersonnel({
      recruiter_id: RECRUITER_PAGE2_ID,
      personnel_code: "trang2.user",
      display_name: "Nhân Sự Trang 2",
      team_names: ["Nhóm Bắc"],
    }),
  });
  await pcmHr.flush();

  // ZERO calls to /api/admin/catalog/personnel/link-status (eliminating 403 noise!)
  assert.equal(
    requests.some((r) => r.url.includes("/api/admin/catalog/personnel/link-status")),
    false,
  );
  // Create-from-account and Link Account buttons are hidden!
  assert.equal(maybeButton(pcmHr, "Tạo nhân sự từ tài khoản"), null);
  assert.equal(maybeButton(pcmHr, "Liên kết tài khoản"), null);

  // Focused card displays item loaded directly from page 2+
  const focusedCard = findNode(pcmHr, (n) => n.props?.["data-testid"] === "focused-personnel-card");
  assert.equal(textOf(focusedCard).includes("Nhân Sự Trang 2"), true);
  assert.equal(textOf(focusedCard).includes("Nhóm Bắc"), true);
});

test("Regression: PersonListManager parent re-render and fresh inline callbacks during Step 1/2 never reset active stepper or reconcile feedback", async () => {
  const storage = makeMemoryStorage();
  const pl = mount(PersonListManager, {
    checkpointActorScope: ACTOR_A_SCOPE,
    canManageGlobalRoles: true,
    storage,
    originOverride: ORIGIN,
  });
  await pl.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
  await pl.flush();

  findButton(pl, "+ Thêm người dùng").props.onClick();
  await pl.flush();
  const initialStepperNode = findNode(
    pl,
    (n) => typeof n.type === "function" && n.type.name === AccountProvisionAndLinkStepper.name,
  );
  const stepper = await syncChildFromTree(pl, AccountProvisionAndLinkStepper, null);

  findNode(stepper, (n) => n.props?.id === "create-person-full-name").props.onChange({
    target: { value: "Lê Minh Đức" },
  });
  findNode(stepper, (n) => n.props?.id === "create-person-reason").props.onChange({
    target: { value: "Kiểm thử không reset stepper" },
  });
  findNode(stepper, (n) => n.props?.id === "provision-want-login-toggle").props.onChange({
    target: { checked: true },
  });
  await stepper.flush();

  findNode(stepper, (n) => n.props?.id === "provision-login-id").props.onChange({
    target: { value: "duc.lm" },
  });
  findNode(stepper, (n) => n.props?.id === "provision-password").props.onChange({
    target: { value: "StayStable!123" },
  });
  findNode(stepper, (n) => n.props?.id === "provision-password-confirm").props.onChange({
    target: { value: "StayStable!123" },
  });
  await stepper.flush();

  findNode(stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepper.flush();

  // Parent re-renders after pre-Step-1 checkpoint write (`onCheckpointChanged` -> `checkpointTick`++):
  // verify PersonListManager keeps stable callbacks AND sync props into active stepper.
  await pl.flush();
  const midStepperNode = findNode(
    pl,
    (n) => typeof n.type === "function" && n.type.name === AccountProvisionAndLinkStepper.name,
  );
  assert.equal(midStepperNode.props.onCompleted, initialStepperNode.props.onCompleted);
  assert.equal(midStepperNode.props.onClose, initialStepperNode.props.onClose);

  // Settle Step 1 -> Step 2 INDETERMINATE
  respond(
    findLastRequest((r) => r.url === "/api/admin/organization/persons" && r.method === "POST"),
    201,
    {
      ok: true,
      replayed: false,
      person: makePersonDetail({ person_id: PERSON_ID, employee_code: "HRP0007", full_name: "Lê Minh Đức" }),
    },
  );
  await stepper.flush();
  await pl.flush();

  respond(
    findLastRequest((r) => r.url === "/api/admin/access/accounts" && r.method === "POST"),
    200,
    { ok: true, intent: makeIntentEnvelope("INDETERMINATE") },
  );
  await stepper.flush();
  await pl.flush();

  // Even if a caller passes brand-new inline callback closures on parent re-render,
  // AccountProvisionAndLinkStepper must keep its active Step 2 reconcile state intact.
  stepper.setProps({
    ...midStepperNode.props,
    onCompleted: () => {},
    onClose: () => {},
    onCheckpointChanged: () => {},
    onSessionLost: () => {},
  });
  await stepper.flush();

  const dialogText = textOf(stepper.tree);
  assert.equal(dialogText.includes("Kiểm tra lại kết quả mở đăng nhập"), true);
  assert.equal(dialogText.includes("HRP0007"), true);
  assert.equal(
    maybeNode(stepper, (n) => n.props?.id === "provision-password"),
    null,
    "RAM password input must be removed once Step 2 enters NEEDS_RECONCILE",
  );
});

test("Ponytail regressions (P1 #1-#5 & P2 #12): Step 1 resume hides required password, 409 clears cleanly without no-op, Step 2 BLOCKED & 409 unlock cleanly, Step 3/4 settle out of IN_FLIGHT, and INACTIVE/linked person blocks orphan Auth", async () => {
  const storage = makeMemoryStorage();

  // (a) P1 #1 + #5: Step 1 UNCERTAIN in CREATE_EMPLOYEE_WITH_LOGIN -> resume hides password inputs & warning, locks close,
  //     and after Step 1 commits with empty RAM password -> CTA says 'Tiếp tục bước 2: Mở tài khoản đăng nhập' (not Step 3!)
  const step1UncertainCp = {
    schema_version: 2,
    client_flow_id: "90000000-0000-4000-8000-000000000101",
    env_origin: ORIGIN,
    actor_scope: ACTOR_A_SCOPE,
    flow_kind: "CREATE_EMPLOYEE_WITH_LOGIN",
    updated_at: AS_OF,
    step1_person: {
      status: "UNCERTAIN",
      idempotency_key: "91000000-0000-4000-8000-000000000101",
      payload_snapshot: {
        employee_code: "NS-801",
        full_name: "Đỗ Thị Lan",
        joined_on: null,
        initial_department_ref: null,
        reason: "Tiếp nhận thử P1-1",
      },
      committed_person_id: null,
      committed_person_version: null,
      existing_employee_code: null,
      existing_full_name: null,
      existing_recruiter_id: null,
    },
    step2_account: {
      status: "IDLE",
      idempotency_key: "92000000-0000-4000-8000-000000000101",
      non_secret_snapshot: { login_id: "lan.dt", display_name: "Đỗ Thị Lan", reason: "Tiếp nhận thử P1-1" },
      intent_id: null,
      intent_state: null,
      reconcile_idempotency_key: null,
      committed_account_ref: null,
      committed_account_version: null,
    },
    step3_link: {
      status: "IDLE",
      idempotency_key: "93000000-0000-4000-8000-000000000101",
      payload_snapshot: null,
      post_link_account_version: null,
      post_link_person_version: null,
    },
    step4_roles: [],
  };
  persistAndVerifyCheckpoint(step1UncertainCp, storage);

  const pl1 = mount(PersonListManager, {
    checkpointActorScope: ACTOR_A_SCOPE,
    storage,
    originOverride: ORIGIN,
  });
  await pl1.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
  await pl1.flush();

  findButton(pl1, "Tiếp tục hoàn tất").props.onClick();
  await pl1.flush();
  const s1 = await syncChildFromTree(pl1, AccountProvisionAndLinkStepper, null);
  assert.equal(maybeNode(s1, (n) => n.props?.id === "provision-password"), null, "Password input must NOT block Step 1 replay");
  assert.equal(textOf(s1.tree).includes("Cần nhập lại mật khẩu tạm để tiếp tục sau khi tải lại trang"), false);
  assert.equal(findNode(s1, (n) => n.type?.name === "FormDialog").props.closeDisabled, true);

  // (b) P1 #2: Deterministic 409 DUPLICATE_CODE during Step 1 resume keeps Part 1 visible, resets to auto-code & allows fresh submit!
  findNode(s1, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await s1.flush();
  respond(
    findLastRequest((r) => r.url === "/api/admin/organization/persons" && r.method === "POST"),
    409,
    { ok: false, code: "DUPLICATE_CODE", message: "Mã nhân viên đã tồn tại." },
  );
  await s1.flush();
  const codeFieldAfter409 = findNode(s1, (n) => n.props?.id === "create-person-employee-code");
  assert.equal(codeFieldAfter409.type, "output");
  assert.ok(textOf(codeFieldAfter409).includes("Tự động cấp theo chuẩn HRP0001"));
  findNode(s1, (n) => n.props?.id === "provision-password").props.onChange({ target: { value: "FreshPass!123" } });
  findNode(s1, (n) => n.props?.id === "provision-password-confirm").props.onChange({ target: { value: "FreshPass!123" } });
  await s1.flush();
  const postsBeforeFresh = requests.filter((r) => r.url === "/api/admin/organization/persons" && r.method === "POST").length;
  findNode(s1, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await s1.flush();
  assert.equal(
    requests.filter((r) => r.url === "/api/admin/organization/persons" && r.method === "POST").length,
    postsBeforeFresh + 1,
    "Fresh submit after deterministic Step 1 rejection during resume MUST dispatch (not silent no-op)",
  );

  // Settle Step 1 -> Step 2 BLOCKED (P1 #4): must unlock close & allow new login_id!
  const freshStep1Req = findLastRequest((r) => r.url === "/api/admin/organization/persons" && r.method === "POST");
  assert.equal(JSON.parse(freshStep1Req.options.body).employee_code, null);
  respond(
    freshStep1Req,
    201,
    { ok: true, replayed: false, person: makePersonDetail({ person_id: PERSON_ID, employee_code: "HRP0002", full_name: "Đỗ Thị Lan" }) },
  );
  await s1.flush();
  respond(
    findLastRequest((r) => r.url === "/api/admin/access/accounts" && r.method === "POST"),
    200,
    { ok: true, intent: makeIntentEnvelope("BLOCKED") },
  );
  await s1.flush();
  assert.equal(findNode(s1, (n) => n.type?.name === "FormDialog").props.closeDisabled, false, "BLOCKED intent must unlock close");
  assert.equal(findNode(s1, (n) => n.props?.id === "provision-login-id").props.disabled, false, "BLOCKED intent must allow editing login_id");
  assert.ok(maybeButton(s1, "Đã kiểm tra · Xóa bản lưu tạm"));

  // (c) P1 #5: Step 2 deterministic 409 clears idempotency_key in storage -> reloading keeps login_id editable!
  findNode(s1, (n) => n.props?.id === "provision-login-id").props.onChange({ target: { value: "lan.dup" } });
  findNode(s1, (n) => n.props?.id === "provision-password").props.onChange({ target: { value: "FreshPass!123" } });
  findNode(s1, (n) => n.props?.id === "provision-password-confirm").props.onChange({ target: { value: "FreshPass!123" } });
  await s1.flush();
  findNode(s1, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await s1.flush();
  respond(
    findLastRequest((r) => r.url === "/api/admin/access/accounts" && r.method === "POST"),
    409,
    { ok: false, code: "ACCOUNT_OPERATION_CONFLICT", message: "Tên đăng nhập đã tồn tại." },
  );
  await s1.flush();
  const after409Cp = readVerifiedCheckpoint({ expectedOrigin: ORIGIN, expectedActorScope: ACTOR_A_SCOPE, storage });
  assert.equal(after409Cp.kind, "valid");
  assert.equal(after409Cp.checkpoint.step2_account.status, "IDLE");
  assert.equal(after409Cp.checkpoint.step2_account.idempotency_key, null);
  s1.unmount();
  pl1.unmount();

  // Reload after Step 2 409 -> server returns ACTIVE unlinked person -> login_id MUST stay editable!
  const pl2 = mount(PersonListManager, {
    checkpointActorScope: ACTOR_A_SCOPE,
    storage,
    originOverride: ORIGIN,
  });
  await pl2.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
  await pl2.flush();
  findButton(pl2, "Tiếp tục hoàn tất").props.onClick();
  await pl2.flush();
  const s2 = await syncChildFromTree(pl2, AccountProvisionAndLinkStepper, null);
  respond(
    findLastRequest((r) => r.url === `/api/admin/organization/persons/${PERSON_ID}` && r.method === "GET"),
    200,
    { ok: true, authorization_date: AUTH_DATE, as_of: AS_OF, person: makePersonDetail({ person_id: PERSON_ID, status: "ACTIVE" }) },
  );
  await s2.flush();
  assert.equal(findNode(s2, (n) => n.props?.id === "provision-login-id").props.disabled, false);
  assert.equal(textOf(s2.tree).includes("Tạo tài khoản với tên đăng nhập mới"), true);

  // (d) P1 #3: Step 3 RECRUITER_LINK_MISMATCH transitions step3_link.status out of IN_FLIGHT -> IDLE & unlocks close!
  findNode(s2, (n) => n.props?.id === "provision-login-id").props.onChange({ target: { value: "lan.ok" } });
  findNode(s2, (n) => n.props?.id === "provision-password").props.onChange({ target: { value: "FreshPass!123" } });
  findNode(s2, (n) => n.props?.id === "provision-password-confirm").props.onChange({ target: { value: "FreshPass!123" } });
  await s2.flush();
  findNode(s2, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await s2.flush();
  respond(
    findLastRequest((r) => r.url === "/api/admin/access/accounts" && r.method === "POST"),
    200,
    { ok: true, account: makeFinalizeCreateAccount({ app_user_id: ACCOUNT_ID }) },
  );
  await s2.flush();
  respond(
    findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link` && r.method === "POST"),
    409,
    { ok: false, code: "RECRUITER_LINK_MISMATCH", message: "Cần xác nhận hồ sơ tính công." },
  );
  await s2.flush();
  const cpAfterMismatch = readVerifiedCheckpoint({ expectedOrigin: ORIGIN, expectedActorScope: ACTOR_A_SCOPE, storage });
  assert.equal(cpAfterMismatch.kind, "valid");
  assert.equal(cpAfterMismatch.checkpoint.step3_link.status, "IDLE");
  assert.equal(findNode(s2, (n) => n.type?.name === "FormDialog").props.closeDisabled, false);
  s2.unmount();
  pl2.unmount();

  // (e) P2 #12: Resuming Step 2 IDLE when server reports person INACTIVE blocks Step 2 (0 orphan Auth accounts!)
  const storageInactive = makeMemoryStorage();
  persistAndVerifyCheckpoint(
    {
      ...step1UncertainCp,
      step1_person: {
        ...step1UncertainCp.step1_person,
        status: "COMMITTED",
        committed_person_id: PERSON_ID,
        committed_person_version: 2,
      },
    },
    storageInactive,
  );
  const pl3 = mount(PersonListManager, {
    checkpointActorScope: ACTOR_A_SCOPE,
    storage: storageInactive,
    originOverride: ORIGIN,
  });
  await pl3.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
  await pl3.flush();
  findButton(pl3, "Tiếp tục hoàn tất").props.onClick();
  await pl3.flush();
  const s3 = await syncChildFromTree(pl3, AccountProvisionAndLinkStepper, null);
  respond(
    findLastRequest((r) => r.url === `/api/admin/organization/persons/${PERSON_ID}` && r.method === "GET"),
    200,
    { ok: true, authorization_date: AUTH_DATE, as_of: AS_OF, person: makePersonDetail({ person_id: PERSON_ID, status: "INACTIVE" }) },
  );
  await s3.flush();
  assert.equal(textOf(s3.tree).includes("tránh tạo tài khoản thừa"), true);
  assert.equal(findNode(s3, (n) => n.type?.name === "FormDialog").props.closeDisabled, false);
  s3.unmount();
  pl3.unmount();
});

test("Ponytail regressions (P1 #7, #8 & P2 #11): uncertain reload preserves pendingIntent key, non-paired Block 3 does 0 group fetches", async () => {
  // (b) P1 #7: PersonDetailManager uncertain toggle-login reload preserves frozen Idempotency-Key & expected_version
  const pd = mount(PersonDetailManager, {
    personId: PERSON_ID,
    checkpointActorScope: ACTOR_A_SCOPE,
    canManageGlobalRoles: false, // P1 #8: unpaired actor must NOT fetch /groups!
    storage: makeMemoryStorage(),
    originOverride: ORIGIN,
  });
  await pd.flush();
  respond(
    findLastRequest((r) => r.url === `/api/admin/organization/persons/${PERSON_ID}` && r.method === "GET"),
    200,
    {
      ok: true,
      authorization_date: AUTH_DATE,
      as_of: AS_OF,
      person: makePersonDetail({
        active_account_link: {
          link_id: LINK_ID,
          account_ref: ACCOUNT_ID,
          login_id: "an.nv",
          display_name: "Nguyễn Văn An",
          enabled: true,
          account_version: 5,
          started_at: AS_OF,
          source_kind: "ADMIN_MUTATION",
          evidence_date: null,
          version: 1,
        },
      }),
    },
  );
  await pd.flush();
  // P1 #8 check: 0 calls to /groups or /access when canManageGlobalRoles === false!
  const block3Unpaired = await syncChildFromTree(pd, AccountGroupsSection, null);
  assert.equal(requests.some((r) => r.url.includes("/api/admin/access/groups") || r.url.endsWith("/groups")), false);
  assert.ok(
    findNode(block3Unpaired, (n) => String(n.props?.description ?? "").includes("BoD/Admin")),
  );

  // Trigger toggle-login -> 503 uncertain -> 'Tải lại để đối chiếu' -> MUST preserve pendingIntent & retry with exact key + expected_version=5!
  findButton(pd, "Khóa đăng nhập").props.onClick();
  await pd.flush();
  findNode(pd, (n) => n.props?.id === "person-detail-reason").props.onChange({ target: { value: "Khóa thử đối chiếu" } });
  await pd.flush();
  findNode(pd, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await pd.flush();
  const disable1 = findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/disable`);
  const disableKey = disable1.options.headers["Idempotency-Key"];
  const disableBody = disable1.options.body;
  respond(disable1, 503, { ok: false, code: "ACCOUNT_OPERATION_UNAVAILABLE" });
  await pd.flush();

  findButton(pd, "Tải lại để đối chiếu").props.onClick();
  await pd.flush();
  respond(
    findLastRequest((r) => r.url === `/api/admin/organization/persons/${PERSON_ID}` && r.method === "GET"),
    200,
    { ok: true, authorization_date: AUTH_DATE, as_of: AS_OF, person: makePersonDetail({ version: 2 }) },
  );
  await pd.flush();
  // Dialog MUST remain open with 'Thử lại đúng yêu cầu' preserving exact key & body!
  findButton(pd, "Thử lại đúng yêu cầu").props.onClick();
  await pd.flush();
  const disable2 = findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/disable`);
  assert.equal(disable2.options.headers["Idempotency-Key"], disableKey);
  assert.equal(disable2.options.body, disableBody);
  pd.unmount();

  // (c) P1 #8 & P2 #11 static server page checks
  const personsPage = readFileSync(path.join(repoRoot, "src/app/admin/organization/persons/page.tsx"), "utf8");
  const personDetailPage = readFileSync(path.join(repoRoot, "src/app/admin/organization/persons/[personId]/page.tsx"), "utf8");
  const accountsPage = readFileSync(path.join(repoRoot, "src/app/admin/access/accounts/page.tsx"), "utf8");
  const personnelPage = readFileSync(path.join(repoRoot, "src/app/admin/catalog/personnel/page.tsx"), "utf8");
  const teamsPage = readFileSync(path.join(repoRoot, "src/app/admin/catalog/teams/page.tsx"), "utf8");
  assert.match(personsPage, /hasPairedFullAdminAuthority/);
  assert.match(personDetailPage, /hasPairedFullAdminAuthority/);
  assert.match(accountsPage, /resolveLegacyAccountsRedirectTarget/);
  assert.match(personnelPage, /key=\{`\$\{team\?\.team_id \?\? "all"\}:\$\{effectiveRecruiterId \?\? "all"\}`\}/);
  assert.match(personnelPage, /resolveTeamReturnHref\(/);
  assert.doesNotMatch(personnelPage, /params\.department_id/);
  assert.match(teamsPage, /resolveRecruitmentTeamsRedirectHref\(/);
});

test("PR27-R1/P1 regression: unresolved checkpoint of Admin A is NEVER overwritten or cleared by fresh flow from Admin A (List/Detail/Stepper) OR Admin B (scoped & legacy keys), and A still resumes exact K_person/snapshot", async () => {
  const originalFlowId = "90000000-0000-4000-8000-000000000777";
  const originalKPerson = "91000000-0000-4000-8000-000000000777";
  const makeUnresolvedFlowA = () => ({
    schema_version: 2,
    client_flow_id: originalFlowId,
    env_origin: ORIGIN,
    actor_scope: ACTOR_A_SCOPE,
    flow_kind: "CREATE_EMPLOYEE_WITH_LOGIN",
    updated_at: AS_OF,
    step1_person: {
      status: "UNCERTAIN",
      idempotency_key: originalKPerson,
      payload_snapshot: {
        employee_code: "NS-ORIG-A",
        full_name: "Nguyễn Nguyên Bản A",
        joined_on: "2026-01-10",
        initial_department_ref: null,
        reason: "Tiếp nhận gốc Admin A",
      },
      committed_person_id: null,
      committed_person_version: null,
      existing_employee_code: null,
      existing_full_name: null,
      existing_recruiter_id: null,
    },
    step2_account: {
      status: "IDLE",
      idempotency_key: "92000000-0000-4000-8000-000000000777",
      non_secret_snapshot: { login_id: "orig.a", display_name: "Nguyễn Nguyên Bản A", reason: "Tiếp nhận gốc Admin A" },
      intent_id: null,
      intent_state: null,
      reconcile_idempotency_key: null,
      committed_account_ref: null,
      committed_account_version: null,
    },
    step3_link: {
      status: "IDLE",
      idempotency_key: "93000000-0000-4000-8000-000000000777",
      payload_snapshot: null,
      post_link_account_version: null,
      post_link_person_version: null,
    },
    step4_roles: [],
  });

  // Test BOTH storage layouts: (1) new actor-scoped key AND (2) legacy shared PROVISION_CHECKPOINT_STORAGE_KEY
  for (const seedMode of ["scoped", "legacy"]) {
    const storage = makeMemoryStorage();
    const originalA = makeUnresolvedFlowA();
    const expectedKey = seedMode === "scoped" ? ACTOR_A_STORAGE_KEY : PROVISION_CHECKPOINT_STORAGE_KEY;
    if (seedMode === "scoped") {
      assert.equal(persistAndVerifyCheckpoint(originalA, storage).ok, true);
    } else {
      storage.setItem(PROVISION_CHECKPOINT_STORAGE_KEY, JSON.stringify(originalA));
    }
    const originalBytes = storage.store.get(expectedKey);
    assert.ok(originalBytes);

    // 1) SAME ACTOR A on PersonListManager: '+ Thêm người dùng' and row 'Mở đăng nhập' MUST be disabled & blocked!
    const plA = mount(PersonListManager, {
      checkpointActorScope: ACTOR_A_SCOPE,
      canManageGlobalRoles: true,
      storage,
      originOverride: ORIGIN,
    });
    await plA.flush();
    respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
    respond(
      findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")),
      200,
      makeUserDirectoryListEnvelope([makePersonSummary({ active_account_link: null })]),
    );
    await plA.flush();

    const addBtnA = findButton(plA, "+ Thêm người dùng");
    const quickOpenBtnA = findButton(plA, "Mở đăng nhập");
    assert.equal(addBtnA.props.disabled, true, `[${seedMode}] + Thêm người dùng must be disabled while checkpoint active`);
    assert.equal(quickOpenBtnA.props.disabled, true, `[${seedMode}] Mở đăng nhập must be disabled while checkpoint active`);
    addBtnA.props.onClick();
    quickOpenBtnA.props.onClick();
    await plA.flush();
    assert.equal(storage.store.get(expectedKey), originalBytes);
    plA.unmount();

    // 2) SAME ACTOR A on PersonDetailManager: Block 2 'Mở tài khoản đăng nhập' MUST be disabled & blocked!
    const pdA = mount(PersonDetailManager, {
      personId: PERSON_ID,
      checkpointActorScope: ACTOR_A_SCOPE,
      canManageGlobalRoles: true,
      storage,
      originOverride: ORIGIN,
    });
    await pdA.flush();
    respond(
      findLastRequest((r) => r.url === `/api/admin/organization/persons/${PERSON_ID}` && r.method === "GET"),
      200,
      { ok: true, authorization_date: AUTH_DATE, as_of: AS_OF, person: makePersonDetail({ active_account_link: null }) },
    );
    await pdA.flush();
    const detailOpenBtn = findButton(pdA, "Mở tài khoản đăng nhập");
    assert.equal(detailOpenBtn.props.disabled, true, `[${seedMode}] Detail Mở tài khoản đăng nhập must be disabled`);
    detailOpenBtn.props.onClick();
    await pdA.flush();
    assert.equal(storage.store.get(expectedKey), originalBytes);
    pdA.unmount();

    // 3) SAME ACTOR A direct stepper bypass in fresh create-person mode: persist MUST fail closed with 0 POST!
    const postsBeforeBypass = requests.filter((r) => r.method === "POST").length;
    const directStepper = mount(AccountProvisionAndLinkStepper, {
      open: true,
      mode: { kind: "create-person" },
      checkpointActorScope: ACTOR_A_SCOPE,
      workspaceGuard: {
        getEpoch: () => 1,
        isActive: () => true,
        trackController: () => ({ epoch: 1, controller: new AbortController(), release: () => {} }),
        invalidateSession: () => {},
      },
      canManageGlobalRoles: true,
      storage,
      originOverride: ORIGIN,
      onClose: () => {},
      onCompleted: () => {},
      onSessionLost: () => {},
    });
    await directStepper.flush();
    findNode(directStepper, (n) => n.props?.id === "create-person-full-name").props.onChange({ target: { value: "Bypass Người" } });
    findNode(directStepper, (n) => n.props?.id === "create-person-reason").props.onChange({ target: { value: "Thử ghi đè cùng actor" } });
    await directStepper.flush();
    findNode(directStepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
    await directStepper.flush();
    assert.equal(
      requests.filter((r) => r.method === "POST").length,
      postsBeforeBypass,
      `[${seedMode}] Direct fresh stepper bypass for same actor must dispatch 0 POST`,
    );
    assert.equal(storage.store.get(expectedKey), originalBytes);
    assert.equal(textOf(directStepper.tree).includes("Tiếp tục hoàn tất"), true);
    directStepper.unmount();

    // 4) Stale/mismatched client_flow_id clear MUST NOT delete Admin A's checkpoint!
    clearVerifiedCheckpoint({
      expectedOrigin: ORIGIN,
      expectedActorScope: ACTOR_A_SCOPE,
      expectedClientFlowId: "90000000-0000-4000-8000-000000000999",
      storage,
    });
    assert.equal(storage.store.get(expectedKey), originalBytes);

    // 5) OTHER ACTOR B on the SAME tab: B sees NO banner for A, creates & finishes a brand new employee,
    //    and Admin A's checkpoint stays 100% byte-for-byte intact BOTH during B's POST and after B completes!
    const plB = mount(PersonListManager, {
      checkpointActorScope: ACTOR_B_SCOPE,
      canManageGlobalRoles: true,
      storage,
      originOverride: ORIGIN,
    });
    await plB.flush();
    respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
    respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
    await plB.flush();
    assert.equal(maybeButton(plB, "Tiếp tục hoàn tất"), null);
    const addBtnB = findButton(plB, "+ Thêm người dùng");
    assert.equal(Boolean(addBtnB.props.disabled), false);
    addBtnB.props.onClick();
    await plB.flush();
    const stepperB = await syncChildFromTree(plB, AccountProvisionAndLinkStepper, null);
    findNode(stepperB, (n) => n.props?.id === "create-person-full-name").props.onChange({ target: { value: "Nhân Viên Của B" } });
    findNode(stepperB, (n) => n.props?.id === "create-person-reason").props.onChange({ target: { value: "Admin B tạo mới độc lập" } });
    await stepperB.flush();
    findNode(stepperB, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
    await stepperB.flush();

    // During Admin B's in-flight POST: B wrote ONLY to ACTOR_B_STORAGE_KEY; A's key is 100% untouched!
    assert.equal(storage.store.has(ACTOR_B_STORAGE_KEY), true);
    assert.equal(storage.store.get(expectedKey), originalBytes);

    const postB = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/organization/persons");
    assert.ok(postB);
    assert.equal(JSON.parse(postB.options.body).employee_code, null);
    respond(postB, 201, {
      ok: true,
      replayed: false,
      person: makePersonDetail({ person_id: "40000000-0000-4000-8000-000000000202", employee_code: "HRP0002", full_name: "Nhân Viên Của B" }),
    });
    await stepperB.flush();
    await plB.flush();

    // After Admin B finishes: B's scoped key is cleared, A's checkpoint is STILL 100% byte-for-byte intact!
    assert.equal(storage.store.has(ACTOR_B_STORAGE_KEY), false);
    assert.equal(storage.store.get(expectedKey), originalBytes);
    stepperB.unmount();
    plB.unmount();

    // 6) Admin A returns on the same storage -> recovers EXACT originalFlowId, originalKPerson, and snapshot!
    const plA2 = mount(PersonListManager, {
      checkpointActorScope: ACTOR_A_SCOPE,
      canManageGlobalRoles: true,
      storage,
      originOverride: ORIGIN,
    });
    await plA2.flush();
    respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
    respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
    await plA2.flush();
    // EmptyState '+ Thêm người dùng' button MUST ALSO be disabled while blocking checkpoint exists!
    const allAddButtonsEmpty = collectNodes(plA2.tree).filter(
      (n) => typeof n.props?.onClick === "function" && textOf(n).trim() === "+ Thêm người dùng",
    );
    assert.equal(allAddButtonsEmpty.length, 2, "Expected both header and EmptyState + Thêm người dùng buttons");
    for (const btn of allAddButtonsEmpty) {
      assert.equal(btn.props.disabled, true, `[${seedMode}] Every + Thêm người dùng button (incl. EmptyState) must be disabled`);
    }

    findButton(plA2, "Tiếp tục hoàn tất").props.onClick();
    await plA2.flush();
    const stepperA2 = await syncChildFromTree(plA2, AccountProvisionAndLinkStepper, null);
    findNode(stepperA2, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
    await stepperA2.flush();
    const replayA = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/organization/persons");
    assert.equal(replayA.options.headers["Idempotency-Key"], originalKPerson);
    assert.equal(JSON.parse(replayA.options.body).employee_code, "NS-ORIG-A");
    stepperA2.unmount();
    plA2.unmount();
  }

  // 7) Residual-hardening checks:
  //    (a) Explicit expectedClientFlowId: null or non-UUID MUST fail closed (never wildcard-delete valid checkpoints!)
  //    (b) Corrupt scopedKey(A) + valid legacyKey(A): corrupt cleanup removes ONLY corrupt scopedKey & reveals valid legacy checkpoint!
  //    (c) Corrupt legacyKey when scopedKey(A) is empty: persistAndVerifyCheckpoint fails closed with ACTIVE_CHECKPOINT_CONFLICT!
  const mixedStorage = makeMemoryStorage();
  const validLegacyA = makeUnresolvedFlowA();
  const validLegacyBytes = JSON.stringify(validLegacyA);
  mixedStorage.setItem(PROVISION_CHECKPOINT_STORAGE_KEY, validLegacyBytes);
  mixedStorage.setItem(ACTOR_A_STORAGE_KEY, "{corrupt-scoped-json");

  clearVerifiedCheckpoint({ expectedOrigin: ORIGIN, expectedActorScope: ACTOR_A_SCOPE, expectedClientFlowId: null, storage: mixedStorage });
  clearVerifiedCheckpoint({ expectedOrigin: ORIGIN, expectedActorScope: ACTOR_A_SCOPE, expectedClientFlowId: "not-a-uuid", storage: mixedStorage });
  assert.equal(mixedStorage.store.get(PROVISION_CHECKPOINT_STORAGE_KEY), validLegacyBytes);

  const plCorrupt = mount(PersonListManager, {
    checkpointActorScope: ACTOR_A_SCOPE,
    canManageGlobalRoles: true,
    storage: mixedStorage,
    originOverride: ORIGIN,
  });
  await plCorrupt.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
  await plCorrupt.flush();
  findButton(plCorrupt, "Đã kiểm tra · Xóa bản lưu tạm lỗi").props.onClick();
  await plCorrupt.flush();
  // Corrupt scoped entry removed; unseen valid legacy checkpoint preserved & now surfaced for resume!
  assert.equal(mixedStorage.store.has(ACTOR_A_STORAGE_KEY), false);
  assert.equal(mixedStorage.store.get(PROVISION_CHECKPOINT_STORAGE_KEY), validLegacyBytes);
  assert.ok(maybeButton(plCorrupt, "Tiếp tục hoàn tất"));
  plCorrupt.unmount();

  const corruptLegacyStorage = makeMemoryStorage();
  corruptLegacyStorage.setItem(PROVISION_CHECKPOINT_STORAGE_KEY, "{corrupt-legacy");
  const blockedOnCorruptLegacy = persistAndVerifyCheckpoint(makeUnresolvedFlowA(), corruptLegacyStorage);
  assert.equal(blockedOnCorruptLegacy.ok, false);
  assert.equal(blockedOnCorruptLegacy.reason, "ACTIVE_CHECKPOINT_CONFLICT");
});

test("PR27-R2/P2 regression: committed Step 4 role version survives storage quota + reload (and legacy checkpoints + 409 reload), while dispatched UNCERTAIN roles keep exact frozen version/key", async () => {
  const makeTwoRolesCheckpoint = () => ({
    schema_version: 2,
    client_flow_id: "90000000-0000-4000-8000-000000000888",
    env_origin: ORIGIN,
    actor_scope: ACTOR_A_SCOPE,
    flow_kind: "CREATE_EMPLOYEE_WITH_LOGIN",
    updated_at: AS_OF,
    step1_person: {
      status: "COMMITTED",
      idempotency_key: "91000000-0000-4000-8000-000000000888",
      payload_snapshot: {
        employee_code: "NS-101",
        full_name: "Nguyễn Văn An",
        joined_on: "2026-01-10",
        initial_department_ref: null,
        reason: "Tiếp nhận mới",
      },
      committed_person_id: PERSON_ID,
      committed_person_version: 1,
      existing_employee_code: "NS-101",
      existing_full_name: "Nguyễn Văn An",
      existing_recruiter_id: null,
    },
    step2_account: {
      status: "COMMITTED",
      idempotency_key: "92000000-0000-4000-8000-000000000888",
      non_secret_snapshot: { login_id: "an.nv", display_name: "Nguyễn Văn An", reason: "Tiếp nhận mới" },
      intent_id: INTENT_ID,
      intent_state: "APPLIED",
      reconcile_idempotency_key: null,
      committed_account_ref: ACCOUNT_ID,
      committed_account_version: 1,
    },
    step3_link: {
      status: "COMMITTED",
      idempotency_key: "93000000-0000-4000-8000-000000000888",
      payload_snapshot: {
        person_id: PERSON_ID,
        account_ref: ACCOUNT_ID,
        expected_account_version: 1,
        expected_person_version: 1,
        confirmed_recruiter_id: null,
        reason: "Tiếp nhận mới",
      },
      post_link_account_version: 2,
      post_link_person_version: 2,
    },
    step4_roles: [
      {
        role_code: "RECRUITER",
        status: "IDLE",
        idempotency_key: "94000000-0000-4000-8000-000000000881",
        payload_snapshot: null,
      },
      {
        role_code: "ADMIN",
        status: "IDLE",
        idempotency_key: "94000000-0000-4000-8000-000000000882",
        payload_snapshot: null,
      },
    ],
  });

  const resumeWithServerAccountVersion = async (storage, accountVersion) => {
    const pl = mount(PersonListManager, {
      checkpointActorScope: ACTOR_A_SCOPE,
      canManageGlobalRoles: true,
      storage,
      originOverride: ORIGIN,
    });
    await pl.flush();
    respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
    respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
    await pl.flush();
    findButton(pl, "Tiếp tục hoàn tất").props.onClick();
    await pl.flush();
    const stepper = await syncChildFromTree(pl, AccountProvisionAndLinkStepper, null);
    const grpReq = findLastRequest((r) => r.url === "/api/admin/access/groups?include_inactive=false");
    if (grpReq) respond(grpReq, 200, makePermissionGroupsListEnvelope());
    const teamsReq = findLastRequest((r) => r.url === "/api/admin/catalog/teams?include_inactive=false&page=1&page_size=100");
    if (teamsReq) respond(teamsReq, 200, makeTeamCatalogListEnvelope());
    const verify = findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/organization/persons/${PERSON_ID}`);
    assert.ok(verify);
    respond(verify, 200, {
      ok: true,
      authorization_date: AUTH_DATE,
      as_of: AS_OF,
      person: makePersonDetail({
        version: 2,
        active_account_link: {
          link_id: LINK_ID,
          account_ref: ACCOUNT_ID,
          login_id: "an.nv",
          display_name: "Nguyễn Văn An",
          enabled: true,
          account_version: accountVersion,
          started_at: AS_OF,
          source_kind: "ADMIN_MUTATION",
          evidence_date: null,
          version: 1,
        },
      }),
    });
    await stepper.flush();
    return { pl, stepper };
  };

  // (a) Exact T0 quota scenario: Role 1 commits v3 via canonical /groups endpoint -> persist Role 1 COMMITTED succeeds ->
  //     QuotaExceededError right when persisting Role 2 IN_FLIGHT -> reload -> Role 2 sends expected_account_version = 3!
  let failSecondRoleSnapshot = false;
  const storage = makeMemoryStorage({
    setItem(key, value, store) {
      const candidate = JSON.parse(value);
      if (
        failSecondRoleSnapshot &&
        candidate.step4_roles[0]?.status === "COMMITTED" &&
        candidate.step4_roles[1]?.status === "IN_FLIGHT"
      ) {
        throw new DOMException("quota for second role snapshot", "QuotaExceededError");
      }
      store.set(key, String(value));
    },
  });
  assert.equal(persistAndVerifyCheckpoint(makeTwoRolesCheckpoint(), storage).ok, true);

  const run1 = await resumeWithServerAccountVersion(storage, 2);
  findNode(run1.stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await run1.stepper.flush();

  assert.equal(requests.some((r) => r.url.endsWith("/roles")), false, "Retired /roles endpoint must never be called");
  const role1Req = findLastRequest((r) => r.method === "POST" && r.url.endsWith("/groups"));
  assert.equal(JSON.parse(role1Req.options.body).group_id, GROUP_RECRUIT_ID);
  assert.equal(JSON.parse(role1Req.options.body).expected_account_version, 2);

  failSecondRoleSnapshot = true;
  respond(role1Req, 201, makeAssignGroupEnvelope(GROUP_RECRUIT_ID, 3));
  await run1.stepper.flush();

  // Role 1 persisted as COMMITTED WITH committed_account_version = 3; Role 2 blocked before POST!
  const storedMid = readVerifiedCheckpoint({ expectedOrigin: ORIGIN, expectedActorScope: ACTOR_A_SCOPE, storage });
  assert.equal(storedMid.kind, "valid");
  assert.equal(storedMid.checkpoint.step4_roles[0].status, "COMMITTED");
  assert.equal(storedMid.checkpoint.step4_roles[0].committed_account_version, 3);
  assert.equal(storedMid.checkpoint.step4_roles[1].status, "IDLE");
  assert.equal(storedMid.checkpoint.step4_roles[1].payload_snapshot, null);
  assert.equal(requests.filter((r) => r.method === "POST" && r.url.endsWith("/groups")).length, 1);

  run1.stepper.unmount();
  run1.pl.unmount();
  failSecondRoleSnapshot = false;

  // Reload & resume -> 0 repeat of Person/Account/Link/RECRUITER; ADMIN MUST send expected_account_version = 3!
  const run2 = await resumeWithServerAccountVersion(storage, 3);
  findNode(run2.stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await run2.stepper.flush();

  const role2Req = findLastRequest((r) => r.method === "POST" && r.url.endsWith("/groups"));
  const role2Body = JSON.parse(role2Req.options.body);
  assert.equal(role2Body.group_id, GROUP_ADMIN_ID);
  assert.equal(role2Body.expected_account_version, 3);
  assert.equal(
    requests.filter((r) => r.method === "POST" && r.url.endsWith("/groups") && JSON.parse(r.options.body).group_id === GROUP_RECRUIT_ID).length,
    1,
    "RECRUITER_OPERATIONS must only be posted once",
  );
  assert.equal(requests.some((r) => r.method === "POST" && (r.url === "/api/admin/organization/persons" || r.url === "/api/admin/access/accounts" || r.url.includes("/person-link"))), false);

  // (b) Step 4 409 VERSION_CONFLICT -> explicit reload fetches authoritative v4 & rotates IDLE key cleanly
  const rejectedRole2Key = role2Req.options.headers["Idempotency-Key"];
  respond(role2Req, 409, {
    ok: false,
    code: "VERSION_CONFLICT",
    message: "Phiên bản tài khoản vừa thay đổi.",
  });
  await run2.stepper.flush();
  findButton(run2.stepper, "Tải lại dữ liệu tài khoản mới nhất").props.onClick();
  await run2.stepper.flush();
  const reloadAccountReq = findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}`);
  assert.ok(reloadAccountReq);
  respond(reloadAccountReq, 200, { ok: true, account: makeAccount({ version: 4 }) });
  await run2.stepper.flush();

  // Even if the browser reloads AGAIN after 409 reload before clicking Submit, rotated key + v4 MUST survive!
  run2.stepper.unmount();
  run2.pl.unmount();
  const run2Reloaded = await resumeWithServerAccountVersion(storage, 4);
  findNode(run2Reloaded.stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await run2Reloaded.stepper.flush();
  const role2AfterReload = findLastRequest((r) => r.method === "POST" && r.url.endsWith("/groups"));
  assert.equal(JSON.parse(role2AfterReload.options.body).group_id, GROUP_ADMIN_ID);
  assert.equal(JSON.parse(role2AfterReload.options.body).expected_account_version, 4);
  assert.notEqual(role2AfterReload.options.headers["Idempotency-Key"], rejectedRole2Key);
  respond(role2AfterReload, 201, makeAssignGroupEnvelope(GROUP_ADMIN_ID, 5));
  await run2Reloaded.stepper.flush();
  assert.equal(storage.store.has(ACTOR_A_STORAGE_KEY), false);
  run2Reloaded.stepper.unmount();
  run2Reloaded.pl.unmount();

  // (b2) Same-session retry WITHOUT reload after Role 1 commits v3 and quota fails on Role 2 IN_FLIGHT -> sends v3!
  let failOnceQuota = false;
  const sameSessionStorage = makeMemoryStorage({
    setItem(key, value, store) {
      const candidate = JSON.parse(value);
      if (
        failOnceQuota &&
        candidate.step4_roles[0]?.status === "COMMITTED" &&
        candidate.step4_roles[1]?.status === "IN_FLIGHT"
      ) {
        throw new DOMException("transient quota", "QuotaExceededError");
      }
      store.set(key, String(value));
    },
  });
  assert.equal(persistAndVerifyCheckpoint(makeTwoRolesCheckpoint(), sameSessionStorage).ok, true);
  const runSameSession = await resumeWithServerAccountVersion(sameSessionStorage, 2);
  findNode(runSameSession.stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await runSameSession.stepper.flush();
  failOnceQuota = true;
  respond(findLastRequest((r) => r.method === "POST" && r.url.endsWith("/groups")), 201, makeAssignGroupEnvelope(GROUP_RECRUIT_ID, 3));
  await runSameSession.stepper.flush();
  // Free space and click Submit in the SAME session without reloading!
  failOnceQuota = false;
  findNode(runSameSession.stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await runSameSession.stepper.flush();
  const sameSessionRole2 = findLastRequest((r) => r.method === "POST" && r.url.endsWith("/groups"));
  assert.equal(JSON.parse(sameSessionRole2.options.body).group_id, GROUP_ADMIN_ID);
  assert.equal(JSON.parse(sameSessionRole2.options.body).expected_account_version, 3);
  respond(sameSessionRole2, 201, makeAssignGroupEnvelope(GROUP_ADMIN_ID, 4));
  await runSameSession.stepper.flush();
  assert.equal(sameSessionStorage.store.has(ACTOR_A_STORAGE_KEY), false);
  runSameSession.stepper.unmount();
  runSameSession.pl.unmount();

  // (c) Pure helper & legacy 4-key checkpoint compatibility: NEVER reuses obsolete post_link_account_version or guesses +1!
  const legacyCp = makeTwoRolesCheckpoint();
  legacyCp.step4_roles[0].status = "COMMITTED"; // legacy 4-key object without committed_account_version!
  const parsedLegacy = parseProvisionCheckpointV2(legacyCp);
  assert.ok(parsedLegacy);
  assert.equal(parsedLegacy.step4_roles[0].committed_account_version, null);
  assert.equal(resolveNextStep4AccountVersion(parsedLegacy, null), null, "Must NOT fall back to obsolete link version or guess +1");
  assert.equal(resolveNextStep4AccountVersion(parsedLegacy, 3), 3, "Must adopt verified server version 3");

  // (d) Already-dispatched Role 2 UNCERTAIN (503) MUST keep exact frozen expected_account_version & idempotency_key even if server moved ahead!
  const uncertainStorage = makeMemoryStorage();
  const uncertainCp = makeTwoRolesCheckpoint();
  uncertainCp.step4_roles[0] = {
    ...uncertainCp.step4_roles[0],
    status: "COMMITTED",
    committed_account_version: 3,
  };
  const frozenRole2Key = "94000000-0000-4000-8000-000000000882";
  uncertainCp.step4_roles[1] = {
    role_code: "ADMIN",
    status: "UNCERTAIN",
    idempotency_key: frozenRole2Key,
    payload_snapshot: { role_code: "ADMIN", expected_version: 3, reason: "Tiếp nhận mới" },
    committed_account_version: null,
  };
  assert.equal(persistAndVerifyCheckpoint(uncertainCp, uncertainStorage).ok, true);
  const runUncertain = await resumeWithServerAccountVersion(uncertainStorage, 5);
  findNode(runUncertain.stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await runUncertain.stepper.flush();
  const uncertainReplay = findLastRequest((r) => r.method === "POST" && r.url.endsWith("/groups"));
  assert.equal(uncertainReplay.options.headers["Idempotency-Key"], frozenRole2Key);
  assert.equal(JSON.parse(uncertainReplay.options.body).expected_account_version, 3, "Dispatched UNCERTAIN role MUST replay exact frozen expected_account_version without masking OCC");
  runUncertain.stepper.unmount();
  runUncertain.pl.unmount();
});

// ============================================================================
// 6. Web-only PR-2 Static Scope & Hygiene Guard
// ============================================================================

test("PR #28 unified admin UI files have zero simulator hacks, zero server-only leaks into client bundles, and safely redirect legacy URLs", () => {
  const clientFiles = [
    "src/lib/admin/provision-checkpoint-v2.ts",
    "src/lib/admin/user-directory-ui-model.ts",
    "src/lib/admin/permission-group-ui-model.ts",
    "src/components/admin/account-provision-and-link-stepper.tsx",
    "src/components/admin/account-groups-section.tsx",
    "src/components/admin/account-directory-detail-manager.tsx",
    "src/components/admin/permission-groups-manager.tsx",
    "src/components/admin/person-list-manager.tsx",
    "src/components/admin/person-detail-manager.tsx",
    "src/components/admin/personnel-catalog-manager.tsx",
  ];
  for (const rel of clientFiles) {
    const src = readFileSync(path.join(repoRoot, rel), "utf8");
    assert.doesNotMatch(src, /MOCK_SERVER_KEY/, `${rel} must not contain mock simulator keys`);
    assert.doesNotMatch(src, /from\s+["'](?:node:|server-only)/, `${rel} must remain browser-safe`);
  }

  // Server helper stays server-only and computes opaque SHA-256 scope
  const serverScopeSrc = readFileSync(
    path.join(repoRoot, "src/lib/admin/checkpoint-actor-scope.ts"),
    "utf8",
  );
  assert.match(serverScopeSrc, /import "server-only"/);
  assert.match(serverScopeSrc, /createHash\("sha256"\)/);

  // /admin/access/accounts page enforces server auth gate then resolves safely into unified flow
  const accountsPageSrc = readFileSync(
    path.join(repoRoot, "src/app/admin/access/accounts/page.tsx"),
    "utf8",
  );
  assert.match(accountsPageSrc, /decideAccountAccessPageAccess/);
  assert.match(accountsPageSrc, /resolveLegacyAccountsRedirectTarget/);
  assert.match(accountsPageSrc, /createServiceUserDirectoryRepository/);

  // /admin/catalog/personnel page computes canManageAccountLinks & initialRecruiterId server-side
  const personnelPageSrc = readFileSync(
    path.join(repoRoot, "src/app/admin/catalog/personnel/page.tsx"),
    "utf8",
  );
  assert.match(personnelPageSrc, /decideAccountAccessPageAccess/);
  assert.match(personnelPageSrc, /normalizeOrgUuid/);
});

// ============================================================================
// 7. Consolidated PR #28 UX-01..UX-07 & T0-R2 Behavioral Regressions
// ============================================================================

test("UX-01/P1 regression: AccountDirectoryDetailManager supports inline person+department creation (with frozen key retry & 0 Auth calls) AND manual link to existing unlinked person", async () => {
  const navigated = [];
  const makeUnlinkedAccountDetail = (overrides = {}) => ({
    ok: true,
    authorization_date: AUTH_DATE,
    as_of: AS_OF,
    entry: {
      directory_entry_key: `account:${ACCOUNT_ID}`,
      record_kind: "UNLINKED_ACCOUNT",
      display_name: "Tài Khoản Cá Nhân Cũ",
      login_state: "ENABLED",
      person_id: null,
      account_ref: ACCOUNT_ID,
      active_link_id: null,
      link_conflict: false,
      identity_mutation_blocked: false,
      conflict_details: null,
      person: null,
      account: {
        account_ref: ACCOUNT_ID,
        login_id: "legacy.user",
        display_name: "Tài Khoản Cá Nhân Cũ",
        enabled: true,
        version: 4,
        auth_user_present: true,
      },
      active_link: null,
      department_history: [],
      head_assignments: [],
      link_history: [],
      ...overrides,
    },
  });

  // Path 1: Create new Person + Department + Link to existing Account with network-drop retry
  const adm = mount(AccountDirectoryDetailManager, {
    accountRef: ACCOUNT_ID,
    canManageGroups: true,
    onNavigateToPerson: (pid) => navigated.push(pid),
  });
  await adm.flush();

  respond(
    findLastRequest((r) => r.url === `/api/admin/organization/user-directory/detail?account_ref=${ACCOUNT_ID}`),
    200,
    makeUnlinkedAccountDetail(),
  );
  await adm.flush();
  const grpFetch = findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/groups`);
  if (grpFetch) {
    respond(grpFetch, 200, {
      ok: true,
      as_of: AS_OF,
      account_ref: ACCOUNT_ID,
      account_version: 4,
      enabled: true,
      memberships: [],
      resource_assignments: [],
    });
    await adm.flush();
  }

  // Must render dedicated card & CTA button
  assert.ok(findNode(adm, (n) => n.props?.["data-testid"] === "account-only-person-completion-card"));
  const openBtn = findButton(adm, "Bổ sung thông tin nhân viên");
  openBtn.props.onClick();
  await adm.flush();

  // Department picker child mounts & loads active departments
  const deptPicker = await syncChildFromTree(adm, DepartmentSelectPicker, null);
  const deptReq = findLastRequest((r) => r.url === "/api/admin/departments?include_inactive=false");
  assert.ok(deptReq);
  respond(deptReq, 200, makeDeptListEnvelope());
  await deptPicker.flush();

  // Employee code is auto-allocated by server (no manual input required); full_name is prefilled from account display_name!
  const autoCodeNode = findNode(
    adm,
    (n) => n.props?.["data-testid"] === "complete-profile-employee-code-auto",
  );
  assert.equal(autoCodeNode.type, "output");
  assert.ok(textOf(autoCodeNode).includes("Tự động cấp theo chuẩn HRP0001"));
  assert.equal(
    maybeNode(adm, (n) => n.type === "input" && n.props?.placeholder === "VD: NV001"),
    null,
  );
  const deptOpt = findNode(deptPicker, (n) => n.props?.role === "option" && textOf(n).includes("Phòng Tuyển dụng"));
  deptOpt.props.onClick();
  await adm.flush();
  deptPicker.unmount();

  const completeForm = collectNodes(adm.tree).find(
    (n) => n.type === "form" && textOf(n).includes("Tạo hồ sơ & gắn tài khoản"),
  );
  assert.ok(completeForm);
  completeForm.props.onSubmit({ preventDefault() {} });
  await adm.flush();

  // Assert exact POST /api/admin/organization/persons with employee_code: null + account_ref + expected_account_version + 0 Auth calls!
  const createReq1 = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/organization/persons");
  assert.ok(createReq1);
  assert.equal(requests.some((r) => r.method === "POST" && r.url === "/api/admin/access/accounts"), false);
  const frozenKey = createReq1.options.headers["Idempotency-Key"];
  const createBody = JSON.parse(createReq1.options.body);
  assert.equal(createBody.account_ref, ACCOUNT_ID);
  assert.equal(createBody.expected_account_version, 4);
  assert.equal(createBody.employee_code, null);
  assert.equal(createBody.initial_department_ref, DEPT_ID);

  // Inject network failure -> frozen Idempotency-Key must be preserved and replayed on retry!
  rejectNetwork(createReq1);
  await adm.flush();
  assert.ok(textOf(adm.tree).includes("Kiểm tra lại trạng thái trên máy chủ"));

  const retryForm = collectNodes(adm.tree).find(
    (n) => n.type === "form" && textOf(n).includes("Thử gửi lại đúng yêu cầu"),
  );
  assert.ok(retryForm);
  retryForm.props.onSubmit({ preventDefault() {} });
  await adm.flush();

  const createReq2 = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/organization/persons");
  assert.notEqual(createReq2, createReq1);
  assert.equal(createReq2.options.headers["Idempotency-Key"], frozenKey, "Retry MUST replay exact frozen Idempotency-Key");
  assert.equal(JSON.parse(createReq2.options.body).employee_code, null);

  respond(createReq2, 201, {
    ok: true,
    replayed: false,
    person: makePersonDetail({ person_id: PERSON_ID, employee_code: "HRP0005", full_name: "Tài Khoản Cá Nhân Cũ" }),
  });
  await adm.flush();
  assert.deepEqual(navigated, [PERSON_ID]);
  assert.ok(notifications.success.at(-1)?.description?.includes("HRP0005"));
  // Respond to post-completion detail reload with linked entry
  const reloadDetailReq = findLastRequest((r) => r.url === `/api/admin/organization/user-directory/detail?account_ref=${ACCOUNT_ID}`);
  respond(
    reloadDetailReq,
    200,
    makeUnlinkedAccountDetail({
      directory_entry_key: `person:${PERSON_ID}`,
      record_kind: "LINKED_PERSON_ACCOUNT",
      person_id: PERSON_ID,
      active_link_id: LINK_ID,
      person: {
        person_id: PERSON_ID,
        employee_code: "HRP0005",
        full_name: "Tài Khoản Cá Nhân Cũ",
        status: "ACTIVE",
        joined_on: "2026-01-10",
        recruiter_id: null,
        version: 1,
        active_department: null,
      },
      account: {
        account_ref: ACCOUNT_ID,
        login_id: "legacy.user",
        display_name: "Tài Khoản Cá Nhân Cũ",
        enabled: true,
        version: 5,
        auth_user_present: true,
      },
      active_link: {
        link_id: LINK_ID,
        started_at: AS_OF,
        source_kind: "ADMIN_MUTATION",
        evidence_date: null,
        version: 1,
      },
    }),
  );
  await adm.flush();
  assert.ok(textOf(adm.tree).includes("HRP0005"));
  assert.ok(textOf(adm.tree).includes("Mở hồ sơ nhân viên đầy đủ"));
  adm.unmount();

  // Path 2: Switch to "link-existing" -> explicit manual PersonSearchPicker(link_state=unlinked), 0 auto-match!
  setupFetchMock();
  const adm2 = mount(AccountDirectoryDetailManager, {
    accountRef: ACCOUNT_ID,
    canManageGroups: false,
    onNavigateToPerson: (pid) => navigated.push(pid),
  });
  await adm2.flush();
  respond(
    findLastRequest((r) => r.url === `/api/admin/organization/user-directory/detail?account_ref=${ACCOUNT_ID}`),
    200,
    makeUnlinkedAccountDetail(),
  );
  await adm2.flush();
  findButton(adm2, "Bổ sung thông tin nhân viên").props.onClick();
  await adm2.flush();
  const linkRadio = findNode(adm2, (n) => n.type === "input" && n.props?.type === "radio" && n.props?.value === "link-existing");
  linkRadio.props.onChange({ target: { checked: true } });
  await adm2.flush();

  const personPicker = await syncChildFromTree(adm2, PersonSearchPicker, null);
  const personPickerReq = findLastRequest((r) => r.url.startsWith("/api/admin/organization/persons?") && r.url.includes("link_state=unlinked"));
  assert.ok(personPickerReq, "PersonSearchPicker must explicitly filter link_state=unlinked");
  respond(personPickerReq, 200, {
    ok: true,
    authorization_date: AUTH_DATE,
    as_of: AS_OF,
    search: null,
    status: "active",
    department_id: null,
    link_state: "unlinked",
    page: 1,
    page_size: 25,
    total: 1,
    has_more: false,
    persons: [makePersonSummary({ person_id: PERSON_ID, employee_code: "NS-909", full_name: "Nguyễn Chọn Tay", version: 3 })],
  });
  await personPicker.flush();

  // Before selecting a person manually, submit is disabled (zero auto-match!)
  const submitLinkBtnDisabled = findNode(
    adm2,
    (n) => n.props?.type === "submit" && textOf(n).trim() === "Xác nhận gắn hồ sơ nhân viên",
  );
  assert.equal(submitLinkBtnDisabled.props.disabled, true);

  // Manually pick the unlinked person & submit
  const personOption = findNode(personPicker, (n) => n.props?.role === "option" && textOf(n).includes("NS-909"));
  personOption.props.onClick();
  await adm2.flush();
  personPicker.unmount();

  const linkForm = collectNodes(adm2.tree).find(
    (n) => n.type === "form" && textOf(n).includes("Xác nhận gắn hồ sơ nhân viên"),
  );
  linkForm.props.onSubmit({ preventDefault() {} });
  await adm2.flush();

  const linkReq = findLastRequest((r) => r.method === "POST" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link`);
  assert.ok(linkReq);
  const linkBody = JSON.parse(linkReq.options.body);
  assert.equal(linkBody.person_id, PERSON_ID);
  assert.equal(linkBody.expected_account_version, 4);
  assert.equal(linkBody.expected_person_version, 3);
  assert.equal(requests.some((r) => r.method === "POST" && r.url === "/api/admin/access/accounts"), false);
  adm2.unmount();
});

test("UX-02/P1 & UX-07/P2 regression: BOTH team dropdowns (Stepper & PermissionGroupsManager) consume canonical display_name contract, exclude inactive/__system_vendor__, and PermissionGroupsManager has 0 nested form scroll", async () => {
  const TEAM_ACTIVE_A = "71000000-0000-4000-8000-000000000001";
  const TEAM_ACTIVE_B = "71000000-0000-4000-8000-000000000002";
  const TEAM_INACTIVE = "71000000-0000-4000-8000-000000000003";
  const TEAM_SYSTEM = "71000000-0000-4000-8000-000000000004";
  const canonicalTeamsPayload = makeTeamCatalogListEnvelope([
    { team_id: TEAM_ACTIVE_A, code: "team_north", display_name: "Tổ Miền Bắc", active: true, version: 1, revision_count: 1 },
    { team_id: TEAM_INACTIVE, code: "team_old", display_name: "Tổ Cũ Ngừng", active: false, version: 2, revision_count: 2 },
    { team_id: TEAM_SYSTEM, code: "__system_vendor__", display_name: "System Vendor", active: true, version: 1, revision_count: 1 },
    { team_id: TEAM_ACTIVE_B, code: "team_south", display_name: "Tổ Miền Nam", active: true, version: 1, revision_count: 1 },
  ]);

  // 1) Stepper inline recruitment team dropdown
  const storage = makeMemoryStorage();
  const pl = mount(PersonListManager, {
    checkpointActorScope: ACTOR_A_SCOPE,
    canManageGlobalRoles: true,
    storage,
    originOverride: ORIGIN,
  });
  await pl.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
  await pl.flush();
  findButton(pl, "+ Thêm người dùng").props.onClick();
  await pl.flush();
  const stepper = await syncChildFromTree(pl, AccountProvisionAndLinkStepper, null);
  respond(findLastRequest((r) => r.url === "/api/admin/access/groups?include_inactive=false"), 200, makePermissionGroupsListEnvelope());
  const stepperTeamsReq = findLastRequest((r) => r.url === "/api/admin/catalog/teams?include_inactive=false&page=1&page_size=100");
  assert.ok(stepperTeamsReq, "Stepper must query canonical active teams endpoint with page_size=100");
  respond(stepperTeamsReq, 200, canonicalTeamsPayload);
  await stepper.flush();

  // Enable login + select RECRUITER_OPERATIONS group to reveal inline recruiter team select
  findNode(stepper, (n) => n.props?.id === "provision-want-login-toggle").props.onChange({ target: { checked: true } });
  await stepper.flush();
  const checks = collectNodes(stepper.tree).filter((n) => n.type === "input" && n.props?.type === "checkbox");
  checks[1].props.onChange({ target: { checked: true } });
  await stepper.flush();

  const stepperTeamSelect = findNode(stepper, (n) => n.props?.id === "inline-recruiter-team");
  const stepperOptTexts = collectNodes(stepperTeamSelect).filter((n) => n.type === "option").map((o) => textOf(o));
  assert.equal(stepperOptTexts.length, 3, "Placeholder + exactly 2 active business teams");
  assert.ok(stepperOptTexts.some((t) => t.includes("Tổ Miền Bắc")));
  assert.ok(stepperOptTexts.some((t) => t.includes("Tổ Miền Nam")));
  assert.equal(stepperOptTexts.some((t) => t.includes("Tổ Cũ Ngừng") || t.includes("__system_vendor__")), false);
  stepper.unmount();
  pl.unmount();

  // 2) PermissionGroupsManager team dropdown + UX-07 zero nested form vertical scroll
  setupFetchMock();
  const pgm = mount(PermissionGroupsManager, {});
  await pgm.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/access/groups?")), 200, makePermissionGroupsListEnvelope());
  respond(findLastRequest((r) => r.url === "/api/admin/departments?include_inactive=true"), 200, makeDeptListEnvelope());
  const pgmTeamsReq = findLastRequest((r) => r.url === "/api/admin/catalog/teams?include_inactive=false&page=1&page_size=100");
  assert.ok(pgmTeamsReq, "PermissionGroupsManager must query canonical active teams endpoint with page_size=100");
  respond(pgmTeamsReq, 200, canonicalTeamsPayload);
  await pgm.flush();

  findButton(pgm, "+ Tạo nhóm quyền").props.onClick();
  await pgm.flush();
  const pgmForm = findNode(pgm, (n) => n.type === "form");
  assert.doesNotMatch(pgmForm.props?.className ?? "", /overflow-y-auto|max-h-\[75vh\]/, "UX-07: PermissionGroupsManager form must not nest a second vertical scroll inside FormDialog");

  const pgmTeamSelect = findNode(pgm, (n) => n.type === "select" && textOf(n).includes("Toàn phòng Tuyển dụng"));
  const pgmOptTexts = collectNodes(pgmTeamSelect).filter((n) => n.type === "option").map((o) => textOf(o));
  assert.ok(pgmOptTexts.some((t) => t.includes("Tổ Miền Bắc")));
  assert.ok(pgmOptTexts.some((t) => t.includes("Tổ Miền Nam")));
  assert.equal(pgmOptTexts.some((t) => t.includes("Tổ Cũ Ngừng") || t.includes("__system_vendor__")), false);
  pgm.unmount();
});

test("UX-04/P1 regression: Step 5 UNCERTAIN preserves sessionStorage checkpoint on temporary close, shows Step 5 progress & top alert, replays frozen keys/versions, and Step 3 409 reload never finishes early with pending Step 4/5", async () => {
  const TEAM_ACTIVE_A = "71000000-0000-4000-8000-000000000001";
  const storage = makeMemoryStorage();
  const completedEvents = [];

  // Build checkpoint right after Steps 1..4 succeeded, with Step 5a ready to run
  const makeStep5Checkpoint = () => ({
    schema_version: 2,
    client_flow_id: "99000000-0000-4000-8000-000000000501",
    env_origin: ORIGIN,
    actor_scope: ACTOR_A_SCOPE,
    flow_kind: "CREATE_EMPLOYEE_WITH_LOGIN",
    updated_at: AS_OF,
    step1_person: {
      status: "COMMITTED",
      idempotency_key: "99000000-0000-4000-8000-000000000502",
      payload_snapshot: {
        employee_code: "NS-505",
        full_name: "Trần Bước Năm",
        joined_on: "2026-01-10",
        initial_department_ref: null,
        reason: "Tiếp nhận mới",
      },
      committed_person_id: PERSON_ID,
      committed_person_version: 2,
      existing_employee_code: "NS-505",
      existing_full_name: "Trần Bước Năm",
      existing_recruiter_id: null,
    },
    step2_account: {
      status: "COMMITTED",
      idempotency_key: "99000000-0000-4000-8000-000000000503",
      non_secret_snapshot: { login_id: "nam.tb", display_name: "Trần Bước Năm", reason: "Tiếp nhận mới" },
      intent_id: "99000000-0000-4000-8000-000000000504",
      intent_state: "APPLIED",
      reconcile_idempotency_key: null,
      committed_account_ref: ACCOUNT_ID,
      committed_account_version: 1,
    },
    step3_link: {
      status: "COMMITTED",
      idempotency_key: "99000000-0000-4000-8000-000000000505",
      payload_snapshot: {
        person_id: PERSON_ID,
        account_ref: ACCOUNT_ID,
        expected_account_version: 1,
        expected_person_version: 2,
        confirmed_recruiter_id: null,
        reason: "Tiếp nhận mới",
      },
      post_link_account_version: 2,
      post_link_person_version: 2,
    },
    step4_roles: [],
    step4_groups: [
      {
        group_id: GROUP_RECRUIT_ID,
        group_name: "Nhóm Tuyển dụng",
        status: "COMMITTED",
        idempotency_key: "99000000-0000-4000-8000-000000000506",
        payload_snapshot: null,
        committed_account_version: 3,
      },
    ],
    step5_recruiter: {
      enabled: true,
      position: "STAFF",
      team_id: TEAM_ACTIVE_A,
      status: "IDLE",
      idempotency_key: "99000000-0000-4000-8000-000000000507",
      team_idempotency_key: "99000000-0000-4000-8000-000000000508",
      committed_recruiter_id: null,
      committed_recruiter_version: null,
      expected_account_version: null,
    },
  });

  assert.equal(persistAndVerifyCheckpoint(makeStep5Checkpoint(), storage).ok, true);

  const openResumed = async () => {
    let closedCount = 0;
    const pl = mount(PersonListManager, {
      checkpointActorScope: ACTOR_A_SCOPE,
      canManageGlobalRoles: true,
      storage,
      originOverride: ORIGIN,
    });
    await pl.flush();
    respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
    respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
    await pl.flush();
    findButton(pl, "Tiếp tục hoàn tất").props.onClick();
    await pl.flush();
    const stepper = await syncChildFromTree(pl, AccountProvisionAndLinkStepper, null);
    const grpReq = findLastRequest((r) => r.url === "/api/admin/access/groups?include_inactive=false");
    if (grpReq) respond(grpReq, 200, makePermissionGroupsListEnvelope());
    const tReq = findLastRequest((r) => r.url === "/api/admin/catalog/teams?include_inactive=false&page=1&page_size=100");
    if (tReq) respond(tReq, 200, makeTeamCatalogListEnvelope());
    const verify = findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/organization/persons/${PERSON_ID}`);
    respond(verify, 200, {
      ok: true,
      authorization_date: AUTH_DATE,
      as_of: AS_OF,
      person: makePersonDetail({
        version: 2,
        active_account_link: {
          link_id: LINK_ID,
          account_ref: ACCOUNT_ID,
          login_id: "nam.tb",
          display_name: "Trần Bước Năm",
          enabled: true,
          account_version: 3,
          started_at: AS_OF,
          source_kind: "ADMIN_MUTATION",
          evidence_date: null,
          version: 1,
        },
      }),
    });
    await stepper.flush();
    return { pl, stepper, getClosedCount: () => closedCount };
  };

  // (a) Step 5a drops network -> UNCERTAIN -> Step 5 badge visible, close button is "Đóng tạm" (NOT "Đóng & Mở hồ sơ"),
  //     clicking "Đóng tạm" MUST preserve sessionStorage checkpoint!
  const run1 = await openResumed();
  const progressBar = findNode(run1.stepper, (n) => n.props?.["data-testid"] === "provision-stepper-progress");
  assert.ok(textOf(progressBar).includes("5. Tuyển dụng"), "Step 5 must be visible in stepper progress bar");

  findNode(run1.stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await run1.stepper.flush();

  const step5aReq1 = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/catalog/personnel/from-account");
  assert.ok(step5aReq1);
  assert.equal(step5aReq1.options.headers["Idempotency-Key"], "99000000-0000-4000-8000-000000000507");
  assert.equal(JSON.parse(step5aReq1.options.body).expected_account_version, 3);

  rejectNetwork(step5aReq1);
  await run1.stepper.flush();

  assert.ok(textOf(findNode(run1.stepper, (n) => n.props?.["data-testid"] === "provision-stepper-progress")).includes("Chưa rõ kết quả"));
  assert.equal(textOf(run1.stepper.tree).includes("Đóng & Mở hồ sơ"), false, "UNCERTAIN Step 5 MUST NOT offer Đóng & Mở hồ sơ");
  const tempCloseBtn = findButton(run1.stepper, "Đóng tạm");
  assert.equal(tempCloseBtn.props.disabled, false);
  tempCloseBtn.props.onClick();
  await run1.stepper.flush();

  // Critical UX-04 invariant: checkpoint is STILL in sessionStorage after temporary close!
  const storedAfterClose = readVerifiedCheckpoint({
    expectedOrigin: ORIGIN,
    expectedActorScope: ACTOR_A_SCOPE,
    storage,
  });
  assert.equal(storedAfterClose.kind, "valid", "Temporary close during Step 5 UNCERTAIN must NOT wipe sessionStorage checkpoint");
  assert.equal(storedAfterClose.checkpoint.step5_recruiter.status, "UNCERTAIN");
  assert.equal(storedAfterClose.checkpoint.step5_recruiter.expected_account_version, 3);
  run1.stepper.unmount();
  run1.pl.unmount();

  // (b) Reopen & retry -> replays exact frozen key5a & expected_account_version=3 -> 5a commits -> 5b drops network (UNCERTAIN) ->
  //     temporary close preserves committed_recruiter_id & key5b -> reopen skips 5a (only 2 total 5a calls) and replays exact key5b!
  const run2 = await openResumed();
  findNode(run2.stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await run2.stepper.flush();
  const step5aReq2 = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/catalog/personnel/from-account");
  assert.equal(step5aReq2.options.headers["Idempotency-Key"], "99000000-0000-4000-8000-000000000507");
  assert.equal(JSON.parse(step5aReq2.options.body).expected_account_version, 3);

  respond(step5aReq2, 201, { ok: true, personnel: { recruiter_id: RECRUITER_ID, personnel_code: "nam.tb", version: 1 } });
  await run2.stepper.flush();

  const step5bReq1 = findLastRequest((r) => r.method === "POST" && r.url === `/api/admin/catalog/personnel/${RECRUITER_ID}/team-memberships/${TEAM_ACTIVE_A}`);
  assert.ok(step5bReq1);
  assert.equal(step5bReq1.options.headers["Idempotency-Key"], "99000000-0000-4000-8000-000000000508");
  rejectNetwork(step5bReq1);
  await run2.stepper.flush();

  findButton(run2.stepper, "Đóng tạm").props.onClick();
  await run2.stepper.flush();
  const storedAfter5bClose = readVerifiedCheckpoint({
    expectedOrigin: ORIGIN,
    expectedActorScope: ACTOR_A_SCOPE,
    storage,
  });
  assert.equal(storedAfter5bClose.kind, "valid");
  assert.equal(storedAfter5bClose.checkpoint.step5_recruiter.committed_recruiter_id, RECRUITER_ID);
  assert.equal(storedAfter5bClose.checkpoint.step5_recruiter.status, "UNCERTAIN");
  run2.stepper.unmount();
  run2.pl.unmount();

  // (c) Deterministic failure on Step 5b (400) -> offers <Link href="/admin/organization/persons/..."> "Đóng & Mở hồ sơ" -> clears & calls onCompleted
  const run3 = mount(AccountProvisionAndLinkStepper, {
    open: true,
    mode: { kind: "resume-checkpoint", checkpoint: storedAfter5bClose.checkpoint },
    checkpointActorScope: ACTOR_A_SCOPE,
    workspaceGuard: {
      epoch: 1,
      getEpoch() {
        return 1;
      },
      trackController() {
        const controller = new AbortController();
        return { epoch: 1, controller, release() {} };
      },
      isActive() {
        return true;
      },
      invalidateSession() {},
    },
    canManageGlobalRoles: true,
    storage,
    originOverride: ORIGIN,
    onClose() {},
    onCompleted: (res) => completedEvents.push(res),
    onSessionLost() {},
  });
  await run3.flush();
  respond(findLastRequest((r) => r.url === "/api/admin/access/groups?include_inactive=false"), 200, makePermissionGroupsListEnvelope());
  respond(findLastRequest((r) => r.url === "/api/admin/catalog/teams?include_inactive=false&page=1&page_size=100"), 200, makeTeamCatalogListEnvelope());
  respond(findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/organization/persons/${PERSON_ID}`), 200, {
    ok: true,
    authorization_date: AUTH_DATE,
    as_of: AS_OF,
    person: makePersonDetail({
      version: 2,
      active_account_link: {
        link_id: LINK_ID,
        account_ref: ACCOUNT_ID,
        login_id: "nam.tb",
        display_name: "Trần Bước Năm",
        enabled: true,
        account_version: 3,
        started_at: AS_OF,
        source_kind: "ADMIN_MUTATION",
        evidence_date: null,
        version: 1,
      },
    }),
  });
  await run3.flush();
  const count5aBefore = requests.filter((r) => r.url === "/api/admin/catalog/personnel/from-account").length;
  findNode(run3, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await run3.flush();
  assert.equal(
    requests.filter((r) => r.url === "/api/admin/catalog/personnel/from-account").length,
    count5aBefore,
    "Step 5b retry must skip already-committed Step 5a",
  );
  const step5bReq2 = findLastRequest((r) => r.method === "POST" && r.url === `/api/admin/catalog/personnel/${RECRUITER_ID}/team-memberships/${TEAM_ACTIVE_A}`);
  assert.equal(step5bReq2.options.headers["Idempotency-Key"], "99000000-0000-4000-8000-000000000508");
  respond(step5bReq2, 400, { ok: false, message: "Tổ đội đã ngừng hoạt động." });
  await run3.flush();

  const openProfileLink = findNode(
    run3,
    (n) => n.props?.href === `/admin/organization/persons/${PERSON_ID}` && textOf(n).includes("Đóng & Mở hồ sơ"),
  );
  assert.ok(openProfileLink, "Deterministic Step 5 failure must expose real Link 'Đóng & Mở hồ sơ'");
  openProfileLink.props.onClick();
  await run3.flush();
  assert.equal(completedEvents.length, 1);
  assert.equal(completedEvents[0].personId, PERSON_ID);
  assert.equal(storage.store.has(ACTOR_A_STORAGE_KEY), false);
  run3.unmount();

  // (d) Step 3 409 reload MUST NOT finish early when step4_groups or step5_recruiter remain pending!
  const step3PendingStorage = makeMemoryStorage();
  const cpStep3WithPendingGroup = makeStep5Checkpoint();
  cpStep3WithPendingGroup.step3_link = {
    status: "IDLE",
    idempotency_key: "99000000-0000-4000-8000-000000000599",
    payload_snapshot: null,
    post_link_account_version: null,
    post_link_person_version: null,
  };
  cpStep3WithPendingGroup.step4_groups[0].status = "IDLE";
  cpStep3WithPendingGroup.step4_groups[0].committed_account_version = null;
  assert.equal(persistAndVerifyCheckpoint(cpStep3WithPendingGroup, step3PendingStorage).ok, true);

  const completedStep3 = [];
  const run4 = mount(AccountProvisionAndLinkStepper, {
    open: true,
    mode: { kind: "resume-checkpoint", checkpoint: cpStep3WithPendingGroup },
    checkpointActorScope: ACTOR_A_SCOPE,
    workspaceGuard: {
      epoch: 1,
      getEpoch() {
        return 1;
      },
      trackController() {
        const controller = new AbortController();
        return { epoch: 1, controller, release() {} };
      },
      isActive() {
        return true;
      },
      invalidateSession() {},
    },
    canManageGlobalRoles: true,
    storage: step3PendingStorage,
    originOverride: ORIGIN,
    onClose() {},
    onCompleted: (res) => completedStep3.push(res),
    onSessionLost() {},
  });
  await run4.flush();
  respond(findLastRequest((r) => r.url === "/api/admin/access/groups?include_inactive=false"), 200, makePermissionGroupsListEnvelope());
  respond(findLastRequest((r) => r.url === "/api/admin/catalog/teams?include_inactive=false&page=1&page_size=100"), 200, makeTeamCatalogListEnvelope());
  respond(findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/organization/persons/${PERSON_ID}`), 200, {
    ok: true,
    authorization_date: AUTH_DATE,
    as_of: AS_OF,
    person: makePersonDetail({ version: 2, active_account_link: null }),
  });
  await run4.flush();

  // Trigger Step 3 -> 409 VERSION_CONFLICT -> reload shows account IS now linked -> must NOT finish early while step4_groups/step5_recruiter are IDLE!
  findNode(run4, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await run4.flush();
  const link409 = findLastRequest((r) => r.method === "POST" && r.url.endsWith("/person-link"));
  assert.ok(link409);
  respond(link409, 409, { ok: false, code: "VERSION_CONFLICT", message: "Phiên bản thay đổi" });
  await run4.flush();

  findButton(run4, "Tải lại dữ liệu mới nhất từ máy chủ").props.onClick();
  await run4.flush();
  respond(findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/organization/persons/${PERSON_ID}`), 200, {
    ok: true,
    authorization_date: AUTH_DATE,
    as_of: AS_OF,
    person: makePersonDetail({
      version: 3,
      active_account_link: {
        link_id: LINK_ID,
        account_ref: ACCOUNT_ID,
        login_id: "nam.tb",
        display_name: "Trần Bước Năm",
        enabled: true,
        account_version: 2,
        started_at: AS_OF,
        source_kind: "ADMIN_MUTATION",
        evidence_date: null,
        version: 1,
      },
    }),
  });
  respond(findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}`), 200, {
    ok: true,
    account: makeAccount({ version: 2 }),
  });
  await run4.flush();
  assert.equal(completedStep3.length, 0, "Step 3 reload must NOT finish early while step4_groups or step5_recruiter are pending");
  assert.equal(step3PendingStorage.store.has(ACTOR_A_STORAGE_KEY), true, "Checkpoint must remain intact for pending Step 4/5");
  run4.unmount();

  // (e) WP10-2: Step 5a returns 409 PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT -> keeps saved Steps 1..4 COMMITTED intact,
  //     resets only step5_recruiter to IDLE, renders dedicated Tổ đội/Trưởng nhóm guidance + reload button,
  //     and after account version reload retries ONLY Step 5 (never re-posting Steps 1..4)!
  const teamBlockStorage = makeMemoryStorage();
  const teamBlockCp = makeStep5Checkpoint();
  assert.equal(persistAndVerifyCheckpoint(teamBlockCp, teamBlockStorage).ok, true);
  const completedAfterTeamResolve = [];
  const run5 = mount(AccountProvisionAndLinkStepper, {
    open: true,
    mode: { kind: "resume-checkpoint", checkpoint: teamBlockCp },
    checkpointActorScope: ACTOR_A_SCOPE,
    workspaceGuard: {
      epoch: 1,
      getEpoch() { return 1; },
      trackController() {
        const controller = new AbortController();
        return { epoch: 1, controller, release() {} };
      },
      isActive() { return true; },
      invalidateSession() {},
    },
    canManageGlobalRoles: true,
    storage: teamBlockStorage,
    originOverride: ORIGIN,
    onClose() {},
    onCompleted: (res) => completedAfterTeamResolve.push(res),
    onSessionLost() {},
  });
  await run5.flush();
  respond(findLastRequest((r) => r.url === "/api/admin/access/groups?include_inactive=false"), 200, makePermissionGroupsListEnvelope());
  respond(findLastRequest((r) => r.url === "/api/admin/catalog/teams?include_inactive=false&page=1&page_size=100"), 200, makeTeamCatalogListEnvelope());
  respond(findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/organization/persons/${PERSON_ID}`), 200, {
    ok: true,
    authorization_date: AUTH_DATE,
    as_of: AS_OF,
    person: makePersonDetail({
      version: 2,
      active_account_link: {
        link_id: LINK_ID,
        account_ref: ACCOUNT_ID,
        login_id: "nam.tb",
        display_name: "Trần Bước Năm",
        enabled: true,
        account_version: 3,
        started_at: AS_OF,
        source_kind: "ADMIN_MUTATION",
        evidence_date: null,
        version: 1,
      },
    }),
  });
  await run5.flush();

  const countBeforeStep5 = requests.length;
  findNode(run5, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await run5.flush();
  const req5aTeamBlock = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/catalog/personnel/from-account");
  assert.ok(req5aTeamBlock);
  respond(req5aTeamBlock, 409, { ok: false, code: "PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT" });
  await run5.flush();

  const storedTeamBlock = readVerifiedCheckpoint({
    expectedOrigin: ORIGIN,
    expectedActorScope: ACTOR_A_SCOPE,
    storage: teamBlockStorage,
  });
  assert.equal(storedTeamBlock.kind, "valid");
  assert.equal(storedTeamBlock.checkpoint.step1_person.status, "COMMITTED");
  assert.equal(storedTeamBlock.checkpoint.step2_account.status, "COMMITTED");
  assert.equal(storedTeamBlock.checkpoint.step3_link.status, "COMMITTED");
  assert.equal(storedTeamBlock.checkpoint.step4_groups[0].status, "COMMITTED");
  assert.equal(storedTeamBlock.checkpoint.step5_recruiter.status, "IDLE");
  assert.equal(storedTeamBlock.checkpoint.step5_recruiter.idempotency_key, null);
  assert.match(textOf(run5.tree), /Tổ đội|Trưởng nhóm/);

  findButton(run5, "Tải lại dữ liệu tài khoản mới nhất").props.onClick();
  await run5.flush();
  const reloadAcc5 = findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}`);
  assert.ok(reloadAcc5);
  respond(reloadAcc5, 200, { ok: true, account: makeAccount({ version: 4 }) });
  await run5.flush();

  findNode(run5, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await run5.flush();
  const reqsDuringRetry = requests.slice(countBeforeStep5);
  assert.equal(reqsDuringRetry.some((r) => r.method === "POST" && r.url === "/api/admin/organization/persons"), false);
  assert.equal(reqsDuringRetry.some((r) => r.method === "POST" && r.url === "/api/admin/access/accounts"), false);
  assert.equal(reqsDuringRetry.some((r) => r.method === "POST" && r.url.endsWith("/person-link")), false);
  assert.equal(reqsDuringRetry.some((r) => r.method === "POST" && r.url.endsWith("/groups")), false);

  const req5aRetry = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/catalog/personnel/from-account");
  assert.equal(JSON.parse(req5aRetry.options.body).expected_account_version, 4);
  respond(req5aRetry, 201, { ok: true, personnel: { recruiter_id: RECRUITER_ID, personnel_code: "nam.tb", version: 1 } });
  await run5.flush();
  const req5bAfterRetry = findLastRequest((r) => r.method === "POST" && r.url === `/api/admin/catalog/personnel/${RECRUITER_ID}/team-memberships/${TEAM_ACTIVE_A}`);
  assert.ok(req5bAfterRetry);
  respond(req5bAfterRetry, 200, { ok: true, membership: { recruiter_id: RECRUITER_ID, team_id: TEAM_ACTIVE_A } });
  await run5.flush();
  assert.equal(completedAfterTeamResolve.length, 1);
  run5.unmount();

  // (f) WP10-2: PersonDetailManager activate-recruiter 409 PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT shows dedicated guidance & lock
  const pdBlockedStorage = makeMemoryStorage();
  const pdBlocked = mount(PersonDetailManager, {
    personId: PERSON_ID,
    checkpointActorScope: ACTOR_A_SCOPE,
    canManageGlobalRoles: true,
    storage: pdBlockedStorage,
    originOverride: ORIGIN,
  });
  await pdBlocked.flush();
  respond(findLastRequest((r) => r.url === `/api/admin/organization/persons/${PERSON_ID}`), 200, {
    ok: true,
    authorization_date: AUTH_DATE,
    as_of: AS_OF,
    person: makePersonDetail({
      recruiter_id: null,
      version: 2,
      active_account_link: {
        link_id: LINK_ID,
        account_ref: ACCOUNT_ID,
        login_id: "an.nv",
        display_name: "Nguyễn Văn An",
        enabled: true,
        account_version: 2,
        started_at: AS_OF,
        source_kind: "ADMIN_MUTATION",
        evidence_date: null,
        version: 1,
      },
    }),
  });
  await pdBlocked.flush();
  findButton(pdBlocked, "Kích hoạt nghiệp vụ tuyển dụng").props.onClick();
  await pdBlocked.flush();
  findNode(pdBlocked, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await pdBlocked.flush();
  const activateReq = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/catalog/personnel/from-account");
  assert.ok(activateReq);
  respond(activateReq, 409, { ok: false, code: "PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT" });
  await pdBlocked.flush();
  assert.match(textOf(pdBlocked.tree), /Tổ đội|Trưởng nhóm/);
  assert.ok(maybeButton(pdBlocked, "Tải bản mới nhất"));
  pdBlocked.unmount();
});

test("UX-03/05/06/07 regressions: AccountGroupsSection empty-state honors resource_assignments, AdminSubnav uses single-row mobile scroll & disambiguated Tổ đội labels, and customer copy leaks zero internal jargon", async () => {
  const stubGuard = {
    epoch: 1,
    trackController() {
      const controller = new AbortController();
      return { epoch: 1, controller, release() {} };
    },
    isActive() {
      return true;
    },
    invalidateSession() {},
  };

  // 1) AccountGroupsSection: 0 groups + 1 independent resource assignment -> does NOT say "chưa có nhóm quyền nào"
  const ags = mount(AccountGroupsSection, {
    accountRef: ACCOUNT_ID,
    canManageGroups: true,
    workspaceGuard: stubGuard,
    reloadToken: 0,
    onSessionLost() {},
  });
  await ags.flush();
  respond(findLastRequest((r) => r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/groups`), 200, {
    ok: true,
    as_of: AS_OF,
    account_ref: ACCOUNT_ID,
    account_version: 2,
    enabled: true,
    memberships: [],
    resource_assignments: [
      {
        assignment_kind: "PROJECT_ACCOUNTANT",
        resource_label: "Dự án Bắc",
        started_at: AS_OF,
      },
    ],
  });
  respond(findLastRequest((r) => r.url === "/api/admin/access/groups?include_inactive=false"), 200, makePermissionGroupsListEnvelope());
  await ags.flush();
  assert.ok(
    textOf(ags.tree).includes("Quyền hiện tại chỉ đến từ các phân công nghiệp vụ bên dưới"),
    "Empty group state with resource assignments must clarify active operational assignments",
  );
  ags.unmount();

  // 2) AdminSubnav source: mobile single-row horizontal scroll (flex-nowrap sm:flex-wrap) + disambiguated UX-06 labels
  const subnavSrc = readFileSync(path.join(repoRoot, "src/components/admin/admin-subnav.tsx"), "utf8");
  assert.match(subnavSrc, /flex-nowrap sm:flex-wrap/);
  assert.equal(ADMIN_SECTIONS.find((s) => s.id === "teams")?.label, "Tổ đội tuyển dụng");
  assert.equal(ADMIN_SECTIONS.find((s) => s.id === "project-team-scopes")?.label, "Phân công Dự án ↔ Tổ đội");

  // 3) PersonDetailManager UX-05/06/07 synced badges & zero jargon in user-facing JSX
  const pdmSrc = readFileSync(path.join(repoRoot, "src/components/admin/person-detail-manager.tsx"), "utf8");
  assert.match(pdmSrc, /Đã khóa đăng nhập/);
  assert.match(pdmSrc, /Chưa mở đăng nhập/);
  assert.match(pdmSrc, /Mở quản lý Tổ đội tuyển dụng &amp; Trưởng nhóm/);
  assert.doesNotMatch(pdmSrc, /lưu tạm trong RAM|khóa idempotency|gửi lại Auth/);
});

test("F-03 [AccountDirectoryDetailManager]: 409 PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT shows dedicated Team/TL guidance & reload (distinct from VERSION_CONFLICT), and preserves network retry", async () => {
  const makeUnlinkedAccountDetail = (version = 4) => ({
    ok: true,
    authorization_date: AUTH_DATE,
    as_of: AS_OF,
    entry: {
      directory_entry_key: `account:${ACCOUNT_ID}`,
      record_kind: "UNLINKED_ACCOUNT",
      display_name: "Tài Khoản Cá Nhân Cũ",
      login_state: "ENABLED",
      person_id: null,
      account_ref: ACCOUNT_ID,
      active_link_id: null,
      link_conflict: false,
      identity_mutation_blocked: false,
      conflict_details: null,
      person: null,
      account: {
        account_ref: ACCOUNT_ID,
        login_id: "legacy.user",
        display_name: "Tài Khoản Cá Nhân Cũ",
        enabled: true,
        version,
        auth_user_present: true,
      },
      active_link: null,
      department_history: [],
      head_assignments: [],
      link_history: [],
    },
  });

  const adm = mount(AccountDirectoryDetailManager, {
    accountRef: ACCOUNT_ID,
    canManageGroups: false,
  });
  await adm.flush();
  respond(
    findLastRequest((r) => r.url === `/api/admin/organization/user-directory/detail?account_ref=${ACCOUNT_ID}`),
    200,
    makeUnlinkedAccountDetail(4),
  );
  await adm.flush();

  findButton(adm, "Bổ sung thông tin nhân viên").props.onClick();
  await adm.flush();
  const linkRadio = findNode(adm, (n) => n.type === "input" && n.props?.type === "radio" && n.props?.value === "link-existing");
  linkRadio.props.onChange({ target: { checked: true } });
  await adm.flush();

  const personPicker = await syncChildFromTree(adm, PersonSearchPicker, null);
  respond(
    findLastRequest((r) => r.url.startsWith("/api/admin/organization/persons?") && r.url.includes("link_state=unlinked")),
    200,
    {
      ok: true,
      authorization_date: AUTH_DATE,
      as_of: AS_OF,
      search: null,
      status: "active",
      department_id: null,
      link_state: "unlinked",
      page: 1,
      page_size: 25,
      total: 1,
      has_more: false,
      persons: [makePersonSummary({ person_id: PERSON_ID, employee_code: "NS-909", full_name: "Nguyễn Chọn Tay", version: 3 })],
    },
  );
  await personPicker.flush();

  findNode(personPicker, (n) => n.props?.role === "option" && textOf(n).includes("NS-909")).props.onClick();
  await adm.flush();
  personPicker.unmount();

  const linkForm = () =>
    collectNodes(adm.tree).find(
      (n) => n.type === "form" && textOf(n).includes("Xác nhận gắn hồ sơ nhân viên"),
    );

  // 1) 409 PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT -> dedicated guidance + conflict lock + reload button
  linkForm().props.onSubmit({ preventDefault() {} });
  await adm.flush();
  const linkReq1 = findLastRequest((r) => r.method === "POST" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link`);
  const key1 = linkReq1.options.headers["Idempotency-Key"];
  respond(linkReq1, 409, { ok: false, code: "PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT" });
  await adm.flush();

  const teamAlert = findNode(adm, (n) => n.type?.name === "Alert" && n.props?.role === "alert");
  assert.equal(teamAlert.props.tone, "warning");
  assert.match(teamAlert.props.title, /Tổ đội|Trưởng nhóm/);
  assert.match(textOf(teamAlert), /thu hồi.*Trưởng nhóm|kết thúc.*thành viên Tổ/i);
  assert.match(textOf(teamAlert), /tải lại/i);

  // Reload closes dialog & refreshes account version to 5
  findButton(adm, "Tải lại dữ liệu mới nhất").props.onClick();
  await adm.flush();
  respond(
    findLastRequest((r) => r.url === `/api/admin/organization/user-directory/detail?account_ref=${ACCOUNT_ID}`),
    200,
    makeUnlinkedAccountDetail(5),
  );
  await adm.flush();

  // Reopen, pick refreshed person (v4), test 409 VERSION_CONFLICT vs network retry -> 201
  findButton(adm, "Bổ sung thông tin nhân viên").props.onClick();
  await adm.flush();
  findNode(adm, (n) => n.type === "input" && n.props?.type === "radio" && n.props?.value === "link-existing").props.onChange({ target: { checked: true } });
  await adm.flush();
  const personPicker2 = await syncChildFromTree(adm, PersonSearchPicker, null);
  respond(
    findLastRequest((r) => r.url.startsWith("/api/admin/organization/persons?") && r.url.includes("link_state=unlinked")),
    200,
    {
      ok: true,
      authorization_date: AUTH_DATE,
      as_of: AS_OF,
      search: null,
      status: "active",
      department_id: null,
      link_state: "unlinked",
      page: 1,
      page_size: 25,
      total: 1,
      has_more: false,
      persons: [makePersonSummary({ person_id: PERSON_ID, employee_code: "NS-909", full_name: "Nguyễn Chọn Tay", version: 4 })],
    },
  );
  await personPicker2.flush();
  findNode(personPicker2, (n) => n.props?.role === "option" && textOf(n).includes("NS-909")).props.onClick();
  await adm.flush();
  personPicker2.unmount();

  linkForm().props.onSubmit({ preventDefault() {} });
  await adm.flush();
  const linkReq2 = findLastRequest((r) => r.method === "POST" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link`);
  const key2 = linkReq2.options.headers["Idempotency-Key"];
  assert.notEqual(key2, key1, "After 409 PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT & reload, new attempt rotates Idempotency-Key");
  assert.equal(JSON.parse(linkReq2.options.body).expected_account_version, 5);
  assert.equal(JSON.parse(linkReq2.options.body).expected_person_version, 4);

  // Inject network failure -> preserves key2 for safe retry -> 201 succeeds
  rejectNetwork(linkReq2);
  await adm.flush();
  const retryForm = collectNodes(adm.tree).find(
    (n) => n.type === "form" && textOf(n).includes("Thử gửi lại đúng yêu cầu"),
  );
  assert.ok(retryForm);
  retryForm.props.onSubmit({ preventDefault() {} });
  await adm.flush();
  const linkReq3 = findLastRequest((r) => r.method === "POST" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link`);
  assert.equal(linkReq3.options.headers["Idempotency-Key"], key2, "Network error retry MUST keep exact same Idempotency-Key");
  respond(linkReq3, 201, makeLinkPersonEnvelope({ account_version: 6, person_version: 5 }));
  await adm.flush();
  assert.equal(notifications.success.length, 1);

  // Contrast with 409 VERSION_CONFLICT in AccountDirectoryDetailManager
  setupFetchMock();
  const admConflict = mount(AccountDirectoryDetailManager, {
    accountRef: ACCOUNT_ID,
    canManageGroups: false,
  });
  await admConflict.flush();
  respond(
    findLastRequest((r) => r.url === `/api/admin/organization/user-directory/detail?account_ref=${ACCOUNT_ID}`),
    200,
    makeUnlinkedAccountDetail(5),
  );
  await admConflict.flush();
  findButton(admConflict, "Bổ sung thông tin nhân viên").props.onClick();
  await admConflict.flush();
  findNode(admConflict, (n) => n.type === "input" && n.props?.type === "radio" && n.props?.value === "link-existing").props.onChange({ target: { checked: true } });
  await admConflict.flush();
  const pickerConflict = await syncChildFromTree(admConflict, PersonSearchPicker, null);
  respond(
    findLastRequest((r) => r.url.startsWith("/api/admin/organization/persons?") && r.url.includes("link_state=unlinked")),
    200,
    {
      ok: true,
      authorization_date: AUTH_DATE,
      as_of: AS_OF,
      search: null,
      status: "active",
      department_id: null,
      link_state: "unlinked",
      page: 1,
      page_size: 25,
      total: 1,
      has_more: false,
      persons: [makePersonSummary({ person_id: PERSON_ID, employee_code: "NS-909", full_name: "Nguyễn Chọn Tay", version: 4 })],
    },
  );
  await pickerConflict.flush();
  findNode(pickerConflict, (n) => n.props?.role === "option" && textOf(n).includes("NS-909")).props.onClick();
  await admConflict.flush();
  pickerConflict.unmount();

  collectNodes(admConflict.tree)
    .find((n) => n.type === "form" && textOf(n).includes("Xác nhận gắn hồ sơ nhân viên"))
    .props.onSubmit({ preventDefault() {} });
  await admConflict.flush();
  respond(
    findLastRequest((r) => r.method === "POST" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link`),
    409,
    { ok: false, code: "VERSION_CONFLICT" },
  );
  await admConflict.flush();
  const conflictAlert = findNode(admConflict, (n) => n.type?.name === "Alert" && n.props?.role === "alert");
  assert.equal(conflictAlert.props.title, "Dữ liệu đã thay đổi");
  assert.doesNotMatch(textOf(conflictAlert), /Trưởng nhóm|Tổ đội/);

  adm.unmount();
  admConflict.unmount();
});

test("F-03 [Wizard Step 3]: 409 PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT keeps Steps 1-2 COMMITTED, allows reload & Step-3-only retry with network-retry preservation, distinct from VERSION_CONFLICT", async () => {
  const storage = makeMemoryStorage();
  const completed = [];
  const pl = mount(PersonListManager, {
    checkpointActorScope: ACTOR_A_SCOPE,
    canManageGlobalRoles: true,
    storage,
    originOverride: ORIGIN,
  });
  await pl.flush();
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/departments")), 200, makeDeptListEnvelope());
  respond(findLastRequest((r) => r.url.startsWith("/api/admin/organization/user-directory")), 200, makeUserDirectoryListEnvelope());
  await pl.flush();

  findButton(pl, "+ Thêm người dùng").props.onClick();
  await pl.flush();
  const stepper = await syncChildFromTree(pl, AccountProvisionAndLinkStepper, null);
  respond(findLastRequest((r) => r.url === "/api/admin/access/groups?include_inactive=false"), 200, makePermissionGroupsListEnvelope());
  respond(findLastRequest((r) => r.url === "/api/admin/catalog/teams?include_inactive=false&page=1&page_size=100"), 200, makeTeamCatalogListEnvelope());
  await stepper.flush();

  findNode(stepper, (n) => n.props?.id === "create-person-full-name").props.onChange({ target: { value: "Nguyễn Văn An" } });
  findNode(stepper, (n) => n.props?.id === "create-person-reason").props.onChange({ target: { value: "Tiếp nhận mới" } });
  findNode(stepper, (n) => n.props?.id === "provision-want-login-toggle").props.onChange({ target: { checked: true } });
  await stepper.flush();

  findNode(stepper, (n) => n.props?.id === "provision-login-id").props.onChange({ target: { value: "an.nv" } });
  findNode(stepper, (n) => n.props?.id === "provision-password").props.onChange({ target: { value: "TempPass!123" } });
  findNode(stepper, (n) => n.props?.id === "provision-password-confirm").props.onChange({ target: { value: "TempPass!123" } });
  await stepper.flush();

  findNode(stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepper.flush();

  // Step 1 -> 201 COMMITTED (auto-allocated HRP0009)
  const teamBlockStep1Req = findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/organization/persons");
  assert.equal(JSON.parse(teamBlockStep1Req.options.body).employee_code, null);
  respond(
    teamBlockStep1Req,
    201,
    { ok: true, replayed: false, person: makePersonDetail({ employee_code: "HRP0009", version: 1 }) },
  );
  await stepper.flush();

  // Step 2 -> 200 COMMITTED
  respond(
    findLastRequest((r) => r.method === "POST" && r.url === "/api/admin/access/accounts"),
    200,
    { ok: true, account: makeFinalizeCreateAccount() },
  );
  await stepper.flush();

  const personPostsAfterStep2 = requests.filter(
    (r) => r.method === "POST" && r.url === "/api/admin/organization/persons",
  ).length;
  const accountPostsAfterStep2 = requests.filter(
    (r) => r.method === "POST" && r.url === "/api/admin/access/accounts",
  ).length;
  assert.equal(personPostsAfterStep2, 1);
  assert.equal(accountPostsAfterStep2, 1);

  // Step 3 -> 409 PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT
  const linkReq1 = findLastRequest((r) => r.method === "POST" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link`);
  assert.ok(linkReq1);
  const kLink1 = linkReq1.options.headers["Idempotency-Key"];
  respond(linkReq1, 409, { ok: false, code: "PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT" });
  await stepper.flush();

  // Checkpoint keeps Steps 1 & 2 COMMITTED, resets Step 3 to IDLE with cleared snapshot/key
  const cpBlocked = readVerifiedCheckpoint({
    expectedOrigin: ORIGIN,
    expectedActorScope: ACTOR_A_SCOPE,
    storage,
  });
  assert.equal(cpBlocked.kind, "valid");
  assert.equal(cpBlocked.checkpoint.step1_person.status, "COMMITTED");
  assert.equal(cpBlocked.checkpoint.step1_person.existing_employee_code, "HRP0009");
  assert.equal(cpBlocked.checkpoint.step2_account.status, "COMMITTED");
  assert.equal(cpBlocked.checkpoint.step3_link.status, "IDLE");
  assert.equal(cpBlocked.checkpoint.step3_link.idempotency_key, null);
  assert.equal(cpBlocked.checkpoint.step3_link.payload_snapshot, null);

  // Alert shows dedicated guidance + reload button, closeDisabled is false, primary submit hidden until reload
  const dlg = findNode(stepper, (n) => n.type?.name === "FormDialog");
  assert.equal(dlg.props.closeDisabled, false, "Temporary close must remain allowed while blocked for team assignment");
  const alertNode = findNode(stepper, (n) => n.type?.name === "Alert" && n.props?.role === "alert");
  assert.equal(alertNode.props.tone, "warning");
  assert.match(alertNode.props.title, /Tổ đội|Trưởng nhóm/);
  assert.match(textOf(alertNode), /thu hồi.*Trưởng nhóm|kết thúc.*thành viên Tổ/i);
  assert.match(textOf(alertNode), /Bước 1–2/);
  assert.equal(
    maybeNode(stepper, (n) => n.props?.type === "submit"),
    null,
    "Submit button stays hidden until Admin reloads latest versions",
  );

  // Reload versions (only GET person + GET account; zero POST /persons or POST /accounts!)
  findButton(stepper, "Tải lại dữ liệu mới nhất từ máy chủ").props.onClick();
  await stepper.flush();
  respond(
    findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/organization/persons/${PERSON_ID}`),
    200,
    {
      ok: true,
      authorization_date: AUTH_DATE,
      as_of: AS_OF,
      person: makePersonDetail({ version: 2, active_account_link: null }),
    },
  );
  respond(
    findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}`),
    200,
    { ok: true, account: makeAccount({ version: 2 }) },
  );
  await stepper.flush();

  const cpReloaded = readVerifiedCheckpoint({
    expectedOrigin: ORIGIN,
    expectedActorScope: ACTOR_A_SCOPE,
    storage,
  });
  assert.equal(cpReloaded.kind, "valid");
  assert.equal(cpReloaded.checkpoint.step1_person.status, "COMMITTED");
  assert.equal(cpReloaded.checkpoint.step1_person.committed_person_version, 2);
  assert.equal(cpReloaded.checkpoint.step2_account.status, "COMMITTED");
  assert.equal(cpReloaded.checkpoint.step2_account.committed_account_version, 2);
  assert.equal(cpReloaded.checkpoint.step3_link.status, "IDLE");
  assert.ok(cpReloaded.checkpoint.step3_link.idempotency_key);
  assert.notEqual(cpReloaded.checkpoint.step3_link.idempotency_key, kLink1);

  // Retry ONLY Step 3 -> verify 0 Steps 1-2 calls, then inject network error -> same-key retry -> 201!
  findNode(stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepper.flush();
  assert.equal(
    requests.filter((r) => r.method === "POST" && r.url === "/api/admin/organization/persons").length,
    personPostsAfterStep2,
    "Step 3 retry MUST NOT re-run Step 1",
  );
  assert.equal(
    requests.filter((r) => r.method === "POST" && r.url === "/api/admin/access/accounts").length,
    accountPostsAfterStep2,
    "Step 3 retry MUST NOT re-run Step 2",
  );

  const linkReq2 = findLastRequest((r) => r.method === "POST" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link`);
  const kLink2 = linkReq2.options.headers["Idempotency-Key"];
  assert.notEqual(kLink2, kLink1);
  assert.equal(JSON.parse(linkReq2.options.body).expected_person_version, 2);
  assert.equal(JSON.parse(linkReq2.options.body).expected_account_version, 2);

  // Network error during Step 3 retry keeps UNCERTAIN + exact kLink2
  rejectNetwork(linkReq2);
  await stepper.flush();
  const cpUncertain = readVerifiedCheckpoint({
    expectedOrigin: ORIGIN,
    expectedActorScope: ACTOR_A_SCOPE,
    storage,
  });
  assert.equal(cpUncertain.kind, "valid");
  assert.equal(cpUncertain.checkpoint.step3_link.status, "UNCERTAIN");
  assert.equal(cpUncertain.checkpoint.step3_link.idempotency_key, kLink2);

  findNode(stepper, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepper.flush();
  const linkReq3 = findLastRequest((r) => r.method === "POST" && r.url === `/api/admin/access/accounts/${ACCOUNT_ID}/person-link`);
  assert.equal(linkReq3.options.headers["Idempotency-Key"], kLink2, "Network retry in Step 3 MUST preserve exact Idempotency-Key");
  respond(linkReq3, 201, makeLinkPersonEnvelope({ account_version: 3, person_version: 3 }));
  await stepper.flush();
  assert.equal(storage.store.has(ACTOR_A_STORAGE_KEY), false);

  // Contrast with 409 VERSION_CONFLICT in Wizard Step 3
  const conflictStorage = makeMemoryStorage();
  const cpConflict = {
    schema_version: 2,
    client_flow_id: "99000000-0000-4000-8000-000000000701",
    env_origin: ORIGIN,
    actor_scope: ACTOR_A_SCOPE,
    flow_kind: "CREATE_EMPLOYEE_WITH_LOGIN",
    updated_at: AS_OF,
    step1_person: {
      status: "COMMITTED",
      idempotency_key: "99000000-0000-4000-8000-000000000702",
      payload_snapshot: {
        employee_code: "NS-707",
        full_name: "Trần Xung Đột",
        joined_on: "2026-01-10",
        initial_department_ref: null,
        reason: "Tiếp nhận mới",
      },
      committed_person_id: PERSON_ID,
      committed_person_version: 2,
      existing_employee_code: "NS-707",
      existing_full_name: "Trần Xung Đột",
      existing_recruiter_id: null,
    },
    step2_account: {
      status: "COMMITTED",
      idempotency_key: "99000000-0000-4000-8000-000000000703",
      non_secret_snapshot: { login_id: "xungdot.t", display_name: "Trần Xung Đột", reason: "Tiếp nhận mới" },
      intent_id: "99000000-0000-4000-8000-000000000704",
      intent_state: "APPLIED",
      reconcile_idempotency_key: null,
      committed_account_ref: ACCOUNT_ID,
      committed_account_version: 1,
    },
    step3_link: {
      status: "IDLE",
      idempotency_key: "99000000-0000-4000-8000-000000000777",
      payload_snapshot: null,
      post_link_account_version: null,
      post_link_person_version: null,
    },
    step4_roles: [],
    step4_groups: [],
    step5_recruiter: null,
  };
  assert.equal(persistAndVerifyCheckpoint(cpConflict, conflictStorage).ok, true);

  const stepperConflict = mount(AccountProvisionAndLinkStepper, {
    open: true,
    mode: { kind: "resume-checkpoint", checkpoint: cpConflict },
    checkpointActorScope: ACTOR_A_SCOPE,
    workspaceGuard: {
      epoch: 1,
      getEpoch: () => 1,
      trackController() {
        const controller = new AbortController();
        return { epoch: 1, controller, release() {} };
      },
      isActive: () => true,
      invalidateSession() {},
    },
    canManageGlobalRoles: true,
    storage: conflictStorage,
    originOverride: ORIGIN,
    onClose() {},
    onCompleted: (res) => completed.push(res),
    onSessionLost() {},
  });
  await stepperConflict.flush();
  respond(findLastRequest((r) => r.url === "/api/admin/access/groups?include_inactive=false"), 200, makePermissionGroupsListEnvelope());
  respond(findLastRequest((r) => r.url === "/api/admin/catalog/teams?include_inactive=false&page=1&page_size=100"), 200, makeTeamCatalogListEnvelope());
  respond(findLastRequest((r) => r.method === "GET" && r.url === `/api/admin/organization/persons/${PERSON_ID}`), 200, {
    ok: true,
    authorization_date: AUTH_DATE,
    as_of: AS_OF,
    person: makePersonDetail({ version: 2, active_account_link: null }),
  });
  await stepperConflict.flush();
  findNode(stepperConflict, (n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await stepperConflict.flush();
  respond(
    findLastRequest((r) => r.method === "POST" && r.url.endsWith("/person-link")),
    409,
    { ok: false, code: "VERSION_CONFLICT" },
  );
  await stepperConflict.flush();
  const verAlert = findNode(stepperConflict, (n) => n.type?.name === "Alert" && n.props?.role === "alert");
  assert.equal(verAlert.props.title, "Dữ liệu vừa thay đổi trong lúc gắn tài khoản");
  assert.doesNotMatch(textOf(verAlert), /Trưởng nhóm|Tổ đội/);
  assert.equal(completed.length, 0);

  stepperConflict.unmount();
  stepper.unmount();
  pl.unmount();
});

test("PersonnelCatalogManager list hides Vị trí column, Edit hides Vị trí dropdown for non-null rows, and allows filling legacy NULL personnel_position", async () => {
  const team = { team_id: GROUP_RECRUIT_ID, display_name: "Tổ Bắc", code: "BAC", active: true, version: 2, revision_count: 1 };
  const tlRow = makePersonnel({
    recruiter_id: RECRUITER_ID,
    personnel_code: "tl.bac",
    display_name: "Trưởng Nhóm Bắc",
    personnel_position: "TEAM_LEADER",
    version: 5,
    team_names: ["Tổ Bắc"],
  });
  const nullPosRow = makePersonnel({
    recruiter_id: RECRUITER_PAGE2_ID,
    personnel_code: "legacy.null",
    display_name: "Nhân Sự Legacy",
    personnel_position: null,
    version: 2,
    team_names: ["Tổ Bắc"],
  });

  const pcm = mount(PersonnelCatalogManager, {
    team,
    teamReturnHref: `/admin/departments/${DEPT_ID}?view=teams`,
    canManageAccountLinks: false,
  });
  await pcm.flush();

  const listReq = findLastRequest((r) => r.url.startsWith("/api/admin/catalog/personnel?"));
  respond(listReq, 200, {
    ok: true,
    list: {
      authorization_date: AUTH_DATE,
      include_inactive: false,
      search: null,
      page: 1,
      page_size: 25,
      total: 2,
      personnel: [tlRow, nullPosRow],
    },
  });
  await pcm.flush();

  // Table header & rows do NOT contain Vị trí column
  const thTexts = collectNodes(pcm.tree)
    .filter((n) => n.type === "th")
    .map((n) => textOf(n).trim());
  assert.deepEqual(thTexts, ["Nhân sự", "Nhóm", "Trạng thái", "Hiệu lực HRP", "Thao tác"]);
  assert.equal(
    collectNodes(pcm.tree).some((n) => n.type === "td" && n.props?.["data-label"] === "Vị trí"),
    false,
  );

  // Open Edit on TEAM_LEADER row -> #personnel-position dropdown is hidden, PATCH preserves "TEAM_LEADER"
  const editButtons = collectNodes(pcm.tree).filter(
    (n) => n.type === "button" && textOf(n).trim() === "Chỉnh sửa",
  );
  assert.equal(editButtons.length, 2);
  editButtons[0].props.onClick();
  await pcm.flush();

  assert.equal(
    collectNodes(pcm.tree).some((n) => n.type === "select" && n.props?.id === "personnel-position"),
    false,
  );
  findNode(pcm, (n) => n.props?.id === "personnel-name").props.onChange("Trưởng Nhóm Bắc Mới");
  await pcm.flush();
  findNode(
    pcm,
    (n) => n.type === "form" && collectNodes(n).some((c) => c.props?.id === "personnel-name"),
  ).props.onSubmit({ preventDefault() {} });
  await pcm.flush();

  const patchReq = findLastRequest((r) => r.method === "PATCH" && r.url === `/api/admin/catalog/personnel/${RECRUITER_ID}`);
  const patchBody = JSON.parse(patchReq.options.body);
  assert.equal(patchBody.display_name, "Trưởng Nhóm Bắc Mới");
  assert.equal(patchBody.personnel_code, "tl.bac");
  assert.equal(patchBody.personnel_position, "TEAM_LEADER");
  assert.equal(patchBody.expected_version, 5);

  respond(patchReq, 200, {
    ok: true,
    personnel: {
      recruiter_id: RECRUITER_ID,
      display_name: "Trưởng Nhóm Bắc Mới",
      personnel_code: "tl.bac",
      personnel_position: "TEAM_LEADER",
      active: true,
      version: 6,
      revision_id: REVISION_ID,
    },
  });
  await pcm.flush();

  // Reloaded list with legacy NULL row -> (a) Edit shows #personnel-position with empty initial value "" + legacy/TL explanation
  const reloadReq = findLastRequest((r) => r.url.startsWith("/api/admin/catalog/personnel?"));
  respond(reloadReq, 200, {
    ok: true,
    list: {
      authorization_date: AUTH_DATE,
      include_inactive: false,
      search: null,
      page: 1,
      page_size: 25,
      total: 1,
      personnel: [nullPosRow],
    },
  });
  await pcm.flush();

  const reqCountBeforeNullEdit = requests.length;
  findButton(pcm, "Chỉnh sửa").props.onClick();
  await pcm.flush();
  const posSelect = findNode(pcm, (n) => n.type === "select" && n.props?.id === "personnel-position");
  assert.equal(posSelect.props.value, "");
  assert.ok(
    textOf(pcm.tree).includes(
      "Chỉ hiển thị cho hồ sơ cũ chưa có vị trí để bổ sung khi lưu. Quyền Trưởng nhóm được quản lý ở mục bổ nhiệm Trưởng nhóm.",
    ),
  );

  // (b) Submitting without choosing a position fails client-side without sending PATCH
  findNode(
    pcm,
    (n) => n.type === "form" && collectNodes(n).some((c) => c.props?.id === "personnel-name"),
  ).props.onSubmit({ preventDefault() {} });
  await pcm.flush();
  assert.equal(requests.length, reqCountBeforeNullEdit);
  assert.ok(textOf(pcm.tree).includes("Vị trí nhân sự không hợp lệ."));

  // (c) Changing display name + actively selecting "STAFF" sends PATCH and closes dialog cleanly on 200 OK
  findNode(pcm, (n) => n.props?.id === "personnel-name").props.onChange("Nhân Sự Legacy Đã Sửa");
  findNode(pcm, (n) => n.type === "select" && n.props?.id === "personnel-position").props.onChange({
    currentTarget: { value: "STAFF" },
  });
  await pcm.flush();
  findNode(
    pcm,
    (n) => n.type === "form" && collectNodes(n).some((c) => c.props?.id === "personnel-name"),
  ).props.onSubmit({ preventDefault() {} });
  await pcm.flush();

  const legacyPatchReq = findLastRequest(
    (r) => r.method === "PATCH" && r.url === `/api/admin/catalog/personnel/${RECRUITER_PAGE2_ID}`,
  );
  const legacyPatchBody = JSON.parse(legacyPatchReq.options.body);
  assert.equal(legacyPatchBody.display_name, "Nhân Sự Legacy Đã Sửa");
  assert.equal(legacyPatchBody.personnel_code, "legacy.null");
  assert.equal(legacyPatchBody.personnel_position, "STAFF");
  assert.equal(legacyPatchBody.expected_version, 2);

  respond(legacyPatchReq, 200, {
    ok: true,
    personnel: {
      recruiter_id: RECRUITER_PAGE2_ID,
      display_name: "Nhân Sự Legacy Đã Sửa",
      personnel_code: "legacy.null",
      personnel_position: "STAFF",
      active: true,
      version: 3,
      revision_id: REVISION_ID,
    },
  });
  await pcm.flush();
  assert.equal(findNode(pcm, (n) => n.type === dialogStub.Root).props.open, false);

  pcm.unmount();
});
