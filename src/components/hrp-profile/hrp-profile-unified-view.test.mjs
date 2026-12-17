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
  dismiss: () => {},
  clear: () => {},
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
  return fn;
}

const cssProxy = new Proxy(
  {},
  {
    get(_, prop) {
      if (prop === "__esModule") return false;
      return String(prop);
    },
  },
);
const uiProxy = new Proxy(
  {},
  {
    get(_, prop) {
      if (prop === "__esModule") return true;
      if (prop === "useNotify") return () => notifyStub;
      if (prop === "buttonClasses") return () => "btn";
      if (typeof prop === "string" && prop.startsWith("DATA_TABLE_")) return prop;
      return stubComponent(String(prop));
    },
  },
);

Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "react") return reactShim;
  if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
  if (request === "next/link") return { __esModule: true, default: stubComponent("Link") };
  if (request.endsWith(".css")) return cssProxy;
  if (request.startsWith("@/components/ui/")) return uiProxy;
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

const {
  HrpProfileUnifiedView,
  auditActionLabel,
  classifyHrpProfileApiError,
  computeCurrentMonthRange,
  computeCurrentQuarterRange,
  formatRoutingSummary,
  missingFieldLabel,
  pmDriftReasonLabel,
  sanitizeInternalHref,
  summarizeAuditSnapshots,
  validateProfileEditDraft,
} = Module.createRequire(path.join(repoRoot, "package.json"))(
  "./src/components/hrp-profile/hrp-profile-unified-view.tsx",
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
      for (let i = 0; i < 8; i += 1) {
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
  if (typeof node === "object" && "props" in node) {
    return [node.props?.title, node.props?.description, node.props?.children]
      .filter((v) => v !== undefined && v !== null)
      .map(textOf)
      .join(" ");
  }
  return "";
}

const PERSON_ID = "33333333-3333-4333-8333-333333333333";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const RECRUITER_ID = "44444444-4444-4444-8444-444444444444";
const AUDIT_ID = "55555555-5555-4555-8555-555555555555";

function makeProfile(overrides = {}) {
  return {
    profile_state: "LINKED",
    viewer_mode: "SELF",
    can_edit_fields: false,
    guidance: null,
    period: { from_date: "2026-12-01", to_date: "2026-12-08", as_of_date: "2026-12-08" },
    person: {
      person_id: PERSON_ID,
      employee_code: "EMP-108",
      full_name: "Nguyễn Minh Tuấn",
      status: "ACTIVE",
      joined_on: "2025-02-01",
      phone: "0901234567",
      contact_email: "tuan@hrpartner.vn",
      address: null,
      job_title: "Chuyên viên Tuyển dụng",
      recruiter_id: RECRUITER_ID,
      deactivated_at: null,
      deactivate_reason: null,
      version: 4,
      updated_at: "2026-12-08T01:00:00.000Z",
      missing_fields: ["address"],
    },
    employment_dates: {
      joined_on: "2025-02-01",
      org_joined_on: "2025-02-01",
      leave_work_start_date: "2025-02-01",
      leave_official_effective_date: "2025-04-15",
      leave_employment_status: "OFFICIAL",
      date_sync_status: "MATCH",
    },
    account: {
      app_user_id: APP_USER_ID,
      login_id: "tuan.nm",
      display_name: "Nguyễn Minh Tuấn",
      enabled: true,
      started_at: "2025-02-01T00:00:00.000Z",
      source_kind: "ADMIN_MUTATION",
      evidence_date: null,
      account_created_at: "2025-02-01T00:00:00.000Z",
      created_at: "2025-02-01T00:00:00.000Z",
    },
    account_link_history: [
      {
        link_id: "66666666-6666-4666-8666-666666666661",
        person_id: PERSON_ID,
        app_user_id: APP_USER_ID,
        login_id: "tuan.nm",
        display_name: "Nguyễn Minh Tuấn",
        enabled: true,
        is_active: true,
        started_at: "2025-02-01T00:00:00.000Z",
        ended_at: null,
        source_kind: "ADMIN_MUTATION",
        evidence_date: null,
        reason: "Cấp tài khoản mới",
        ended_reason: null,
      },
    ],
    organization_and_projects: {
      active_department: {
        membership_id: "77777777-7777-4777-8777-777777777701",
        department_id: "77777777-7777-4777-8777-777777777702",
        system_key: "RECRUITMENT",
        code: "RECRUITMENT",
        name: "Phòng Tuyển dụng",
        started_at: "2025-02-01T00:00:00.000Z",
        source_kind: "ADMIN_MUTATION",
        evidence_date: null,
      },
      department_history: [
        {
          membership_id: "77777777-7777-4777-8777-777777777701",
          department_id: "77777777-7777-4777-8777-777777777702",
          system_key: "RECRUITMENT",
          code: "RECRUITMENT",
          name: "Phòng Tuyển dụng",
          is_active: true,
          started_at: "2025-02-01T00:00:00.000Z",
          ended_at: null,
          source_kind: "ADMIN_MUTATION",
          evidence_date: null,
          reason: "Phân công ban đầu",
          ended_reason: null,
        },
      ],
      department_head_assignments: [],
      recruiter: {
        recruiter_id: RECRUITER_ID,
        personnel_code: "TD-108",
        display_name: "Nguyễn Minh Tuấn",
        personnel_position: "TEAM_LEADER",
        active: true,
        link_verified: true,
        link_is_current: true,
        link_suspended_by_disable: false,
        current_teams: [
          {
            membership_id: "88888888-8888-4888-8888-888888888801",
            team_id: "88888888-8888-4888-8888-888888888802",
            team_code: "TEAM_HN1",
            team_name: "Tổ Hà Nội 1",
            team_active: true,
            valid_from: "2025-02-01",
            valid_to: null,
            is_current: true,
          },
        ],
        team_history: [
          {
            membership_id: "88888888-8888-4888-8888-888888888801",
            team_id: "88888888-8888-4888-8888-888888888802",
            team_code: "TEAM_HN1",
            team_name: "Tổ Hà Nội 1",
            team_active: true,
            valid_from: "2025-02-01",
            valid_to: null,
            is_current: true,
          },
        ],
      },
      team_leader_assignments: [
        {
          assignment_id: "88888888-8888-4888-8888-888888888811",
          team_id: "88888888-8888-4888-8888-888888888802",
          team_code: "TEAM_HN1",
          team_name: "Tổ Hà Nội 1",
          team_active: true,
          leader_app_user_id: APP_USER_ID,
          leader_recruiter_id: RECRUITER_ID,
          valid_from: "2025-05-01",
          valid_to: null,
          is_current: true,
          suspended_by_account_disable: false,
          runtime_effective: true,
        },
      ],
      project_manager_assignments: [
        {
          assignment_id: "99999999-9999-4999-8999-999999999901",
          project_id: "PRJ_SAMSUNG",
          project_name: "Dự án Samsung Bắc Ninh",
          project_active: true,
          valid_from: "2025-06-01",
          valid_to: null,
          is_current: true,
          revoked_at: null,
          runtime_effective: false,
          drift_reason: "ACCOUNT_DISABLED",
        },
      ],
      project_accountant_assignments: [
        {
          assignment_id: "99999999-9999-4999-8999-999999999902",
          project_id: "PRJ_FOXCONN",
          project_name: "Dự án Foxconn",
          project_active: true,
          accountant_user_id: APP_USER_ID,
          valid_from: "2025-07-01",
          valid_to: null,
          is_current: true,
          ended_at: null,
          in_accounting_dept: false,
          runtime_effective: false,
        },
      ],
      business_roles: ["TEAM_LEADER", "PROJECT_MANAGER"],
      app_authz_groups: [
        {
          membership_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
          group_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
          group_code: "ACCOUNTING_OPS",
          group_name: "Kế toán vận hành",
          is_system_admin: false,
          group_active: true,
          department_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
          department_code: "ACCOUNTING",
          department_name: "Phòng Kế toán",
          department_system_key: "ACCOUNTING",
          team_id: null,
          team_code: null,
          team_name: null,
          started_at: "2025-03-01T00:00:00.000Z",
          source_kind: "ADMIN_MUTATION",
          is_protected: false,
          cross_department_drift: true,
        },
      ],
    },
    recruitment_kpi: {
      recruiter_id: RECRUITER_ID,
      has_recruiter_profile: true,
      hired_confirmed_count: 14,
      hired_direct_count: 10,
      hired_ctv_count: 4,
      proxy_entered_by_others_count: 2,
      entered_for_others_count: 3,
      pending_transfer_count: 5,
      by_project: [
        {
          project_id: "PRJ_SAMSUNG",
          project_name: "Dự án Samsung Bắc Ninh",
          hired_confirmed_count: 14,
          hired_direct_count: 10,
          hired_ctv_count: 4,
        },
      ],
      by_team_snapshot: [
        {
          team_id: "88888888-8888-4888-8888-888888888802",
          team_code: "TEAM_HN1",
          team_name: "Tổ Hà Nội 1",
          team_active: true,
          hired_confirmed_count: 14,
          hired_direct_count: 10,
          hired_ctv_count: 4,
        },
      ],
      historical_account_recruiter_links: [],
    },
    attendance_leave_work: {
      leave: {
        profile_configured: true,
        employment_status: "OFFICIAL",
        work_start_date: "2025-02-01",
        official_effective_date: "2025-04-15",
        next_seniority_effective_date: null,
        next_seniority_units: 0,
        balance: {
          year: 2026,
          total_granted_units: 24,
          carry_over_units: 2,
          accrued_units: 22,
          seniority_units: 0,
          reserved_units: 1,
          consumed_units: 5,
          expired_units: 0,
          available_units: 18,
          unmaterialized_accrual_units: 0,
        },
        recent_requests: [
          {
            request_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
            status: "APPROVED",
            pay_treatment: "PAID",
            requested_units: 3,
            start_date: "2026-12-03",
            end_date: "2026-12-04",
            leave_types: ["ANNUAL"],
            submitted_at: "2026-12-01T02:00:00.000Z",
            decided_at: "2026-12-01T04:00:00.000Z",
          },
        ],
        routing_summary: {
          route_kind: "TEAM_LEADER",
          team_name: "Tổ Hà Nội 1",
          unit_kind: "RECRUITMENT",
          fallback_reason: null,
        },
        deep_link: "/leave",
        admin_deep_link: "/leave/admin",
      },
      attendance: {
        branch_name: "Trụ sở chính (HQ)",
        slot_policy_name: "Ca hành chính",
        period_checkin_days_count: 7,
        pending_explanations_count: 1,
        approved_explanations_count: 2,
        deep_link: "/leave?tab=explanations",
      },
      work_reports: {
        active_obligations_count: 2,
        overdue_obligations_count: 0,
        submitted_in_period_count: 4,
        active_delegations_count: 1,
        deep_link: "/work-reports/my-reports",
      },
      approval_responsibilities: [
        {
          code: "LEAVE_AND_EXPLANATION_APPROVER",
          label: "Duyệt đơn nghỉ phép & giải trình chấm công",
          scope_summary: "Trưởng nhóm (Team Leader)",
          deep_link: "/leave?tab=approvals",
        },
        {
          code: "WORKER_REVIEW_HOLD_REVIEWER",
          label: "Xử lý hồ sơ NLĐ chờ duyệt định danh / trùng CCCD",
          scope_summary: "Toàn hệ thống",
          deep_link: "/direct-entry",
        },
      ],
    },
    audit_history: [
      {
        source: "ORG_AUDIT",
        event_id: AUDIT_ID,
        action: "HRP_PROFILE_FIELDS_UPDATED",
        reason: "Cập nhật SĐT mới",
        actor_app_user_id: APP_USER_ID,
        actor_display_name: "Admin Hệ thống",
        target_app_user_id: null,
        version: 4,
        before_snapshot: { phone: null },
        after_snapshot: { phone: "0901234567" },
        created_at: "2026-12-08T01:00:00.000Z",
      },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  notifications.success.length = 0;
  notifications.error.length = 0;
});

after(() => {
  for (const h of [...activeMounts]) h.unmount();
  Module._load = originalModuleLoad;
  Module._extensions[".ts"] = originalTsExt;
  Module._extensions[".tsx"] = originalTsxExt;
  globalThis.fetch = originalFetch;
});

test("pure helpers: unified missing-field labels, quarter/month ranges, draft validation, error classification, and safe deep-links", () => {
  assert.equal(missingFieldLabel("joined_on"), "Ngày vào làm");
  assert.equal(missingFieldLabel("leave_work_start_date"), "Ngày vào làm");
  assert.equal(missingFieldLabel("leave_official_effective_date"), "Ngày chính thức");
  assert.equal(missingFieldLabel("contact_email"), "Email liên hệ");
  assert.equal(missingFieldLabel("job_title"), "Bio");
  assert.equal(auditActionLabel("HRP_PROFILE_FIELDS_UPDATED"), "Cập nhật thông tin liên hệ & Bio");
  assert.equal(
    summarizeAuditSnapshots({ job_title: "Cũ" }, { job_title: "Mới" }),
    "Bio: Cũ → Mới",
  );
  assert.equal(pmDriftReasonLabel("ACCOUNT_DISABLED"), "Tài khoản đăng nhập đang bị khóa");

  assert.deepEqual(computeCurrentMonthRange("2026-12-08"), { from: "2026-12-01", to: "2026-12-08" });
  assert.deepEqual(computeCurrentQuarterRange("2026-12-08"), { from: "2026-10-01", to: "2026-12-08" });
  assert.deepEqual(computeCurrentQuarterRange("2026-02-19"), { from: "2026-01-01", to: "2026-02-19" });

  assert.equal(
    formatRoutingSummary({ route_kind: "TEAM_LEADER", team_name: "Tổ A", unit_kind: "RECRUITMENT" }),
    "Team Leader (Tổ A)",
  );

  assert.equal(sanitizeInternalHref("/leave?tab=approvals", "/dashboard"), "/leave?tab=approvals");
  assert.equal(sanitizeInternalHref("//evil.example/x", "/dashboard"), "/dashboard");
  assert.equal(sanitizeInternalHref("https://evil.example", "/dashboard"), "/dashboard");

  assert.equal(
    validateProfileEditDraft({ jobTitle: "HR", phone: "123", contactEmail: "", address: "", reason: "OK" }).ok,
    false,
  );
  assert.equal(
    validateProfileEditDraft({ jobTitle: "HR", phone: "---12345", contactEmail: "", address: "", reason: "OK" }).ok,
    false,
  );
  const longBioRes = validateProfileEditDraft({
    jobTitle: "b".repeat(121),
    phone: "0901234567",
    contactEmail: "",
    address: "",
    reason: "OK",
  });
  assert.deepEqual(longBioRes, {
    ok: false,
    message: "Bio tối đa 120 ký tự và không chứa ký tự điều khiển.",
  });
  assert.equal(
    validateProfileEditDraft({ jobTitle: "HR", phone: "0901234567", contactEmail: "bad", address: "", reason: "OK" }).ok,
    false,
  );
  assert.equal(
    validateProfileEditDraft({ jobTitle: "HR", phone: "0901234567", contactEmail: "a@b.vn", address: "", reason: "   " }).ok,
    false,
  );
  const okDraft = validateProfileEditDraft({
    jobTitle: "  Trưởng nhóm  ",
    phone: " 0901234567 ",
    contactEmail: "  ",
    address: " Hà Nội ",
    reason: " Cập nhật định kỳ ",
  });
  assert.equal(okDraft.ok, true);
  assert.deepEqual(okDraft.normalized, {
    job_title: "Trưởng nhóm",
    phone: "0901234567",
    contact_email: null,
    address: "Hà Nội",
    reason: "Cập nhật định kỳ",
  });

  const conflictErr = classifyHrpProfileApiError(409, { ok: false, code: "VERSION_CONFLICT" });
  assert.equal(conflictErr.code, "VERSION_CONFLICT");
  assert.match(conflictErr.message, /tải lại hồ sơ/i);
});

test("HrpProfileUnifiedView mode='self' renders all 5 sections, 2 unified date cards, spacing classes, drift warnings, leave days, and strictly read-only UI", async () => {
  const fetchedUrls = [];
  globalThis.fetch = async (url) => {
    fetchedUrls.push(String(url));
    return Response.json({ ok: true, profile: makeProfile() }, { status: 200 });
  };

  const h = mount(HrpProfileUnifiedView, { mode: "self" });
  await h.flush();

  assert.deepEqual(fetchedUrls, ["/api/hrp-profiles/me"]);
  const nodes = collectNodes(h.tree);

  for (const id of [
    "hrp-profile-section-personal",
    "hrp-profile-section-org",
    "hrp-profile-section-kpi",
    "hrp-profile-section-work",
    "hrp-profile-section-history",
  ]) {
    assert.ok(
      nodes.find((n) => n.props["data-testid"] === id),
      `Missing section testid ${id}`,
    );
  }

  // Spacing regression guard: missing-fields bar uses .missingFieldsBar and all 5 section Card bodies use .cardBody
  const missingFieldsNode = nodes.find((n) => n.props["data-testid"] === "hrp-profile-missing-fields");
  assert.ok(missingFieldsNode, "Missing hrp-profile-missing-fields node");
  assert.equal(missingFieldsNode.props.className, "missingFieldsBar");
  const cardBodyNodes = nodes.filter((n) => n.props?.className === "cardBody");
  assert.equal(cardBodyNodes.length, 5, "All 5 section cards must use .cardBody");

  // Strictly read-only in self mode: no edit button or edit form
  assert.equal(nodes.find((n) => n.props["data-testid"] === "hrp-profile-edit-btn"), undefined);
  assert.equal(nodes.find((n) => n.props["data-testid"] === "hrp-profile-edit-form"), undefined);
  // Change password link present
  assert.ok(nodes.find((n) => n.props?.href === "/dashboard/account/password"));

  // Exactly 2 date cards ("Ngày vào làm" and "Ngày chính thức"), zero legacy date-sync badge
  assert.equal(nodes.find((n) => n.props?.dataTestId === "hrp-profile-date-sync-badge"), undefined);
  const dateCardNodes = nodes.filter((n) => n.props?.className === "dateCard");
  assert.equal(dateCardNodes.length, 2, "Must render exactly 2 date cards");
  assert.match(textOf(dateCardNodes[0]), /Ngày vào làm/);
  assert.match(textOf(dateCardNodes[0]), /01\/02\/2025/);
  assert.match(textOf(dateCardNodes[1]), /Ngày chính thức/);
  assert.match(textOf(dateCardNodes[1]), /15\/04\/2025/);
  assert.match(textOf(dateCardNodes[1]), /Chính thức/);

  const fullText = textOf(h.tree);
  // Vietnamese dd/mm/yyyy dates & no raw YYYY-MM-DD leaked in rendered text
  assert.match(fullText, /01\/02\/2025/);
  assert.match(fullText, /15\/04\/2025/);
  assert.match(fullText, /03\/12\/2026/);
  assert.doesNotMatch(fullText, /2025-02-01|2025-04-15|2026-12-03/);

  // Zero fragmented source / split date badges
  assert.doesNotMatch(fullText, /Hồ sơ tổ chức|Hồ sơ nghỉ phép|Ngày bắt đầu làm việc|Chỉ có ở Nghỉ phép|Chỉ có ở Tổ chức/);
  assert.match(fullText, /Chưa cập nhật/);

  // Role separation + drift warnings
  assert.match(fullText, /Vai trò công việc \(nghiệp vụ\)/);
  assert.match(fullText, /Nhóm quyền ứng dụng \(authz_user_groups\)/);
  assert.match(fullText, /Lệch phòng ban hiện tại/);
  assert.match(fullText, /Tài khoản đăng nhập đang bị khóa/);
  assert.match(fullText, /Ngoài Phòng Kế toán — không có hiệu lực duyệt/);

  // KPI pending transfer annotation & Leave half-day -> days formatting
  assert.match(fullText, /Chưa cộng vào tuyển mới/);
  assert.match(fullText, /12 ngày/);
  assert.match(fullText, /0,5 ngày/);
  assert.match(fullText, /9 ngày/);
  assert.match(fullText, /1,5 ngày/);

  // Quick period filter button ("Quý này") triggers GET with ?from=...&to=...
  const quarterBtn = nodes.find((n) => n.props["data-testid"] === "hrp-profile-period-quarter");
  assert.ok(quarterBtn);
  quarterBtn.props.onClick();
  await h.flush();
  assert.equal(fetchedUrls.at(-1), "/api/hrp-profiles/me?from=2026-10-01&to=2026-12-08");

  h.unmount();
});

test("HrpProfileUnifiedView renders UNLINKED_ACCOUNT without fake HR fields and PERSON_ONLY with clear badge", async () => {
  // 1) UNLINKED_ACCOUNT
  globalThis.fetch = async () =>
    Response.json(
      {
        ok: true,
        profile: makeProfile({
          profile_state: "UNLINKED_ACCOUNT",
          person: null,
          guidance: "Tài khoản HRP này chưa được liên kết với hồ sơ nhân sự.",
          employment_dates: {
            org_joined_on: null,
            leave_work_start_date: "2025-03-01",
            leave_official_effective_date: null,
            leave_employment_status: "PROBATION",
            date_sync_status: "ONLY_LEAVE_DATE",
          },
        }),
      },
      { status: 200 },
    );

  const unlinked = mount(HrpProfileUnifiedView, { mode: "self" });
  await unlinked.flush();
  const unlinkedNodes = collectNodes(unlinked.tree);
  const unlinkedText = textOf(unlinked.tree);
  assert.match(unlinkedText, /Chưa liên kết hồ sơ nhân sự/);
  assert.match(unlinkedText, /tuan\.nm/);
  // Legacy payload without joined_on falls back cleanly to leave_work_start_date in the single "Ngày vào làm" card
  const unlinkedDateCards = unlinkedNodes.filter((n) => n.props?.className === "dateCard");
  assert.equal(unlinkedDateCards.length, 2);
  assert.match(textOf(unlinkedDateCards[0]), /Ngày vào làm/);
  assert.match(textOf(unlinkedDateCards[0]), /01\/03\/2025/);
  assert.doesNotMatch(unlinkedText, /Chỉ có ở Nghỉ phép|Chỉ có ở Tổ chức|Hồ sơ nghỉ phép|Hồ sơ tổ chức|Ngày bắt đầu làm việc/);
  assert.equal(unlinkedText.includes("EMP-108"), false);
  unlinked.unmount();

  // 2) PERSON_ONLY
  globalThis.fetch = async () =>
    Response.json(
      {
        ok: true,
        profile: makeProfile({
          profile_state: "PERSON_ONLY",
          viewer_mode: "ADMIN",
          can_edit_fields: true,
          account: null,
        }),
      },
      { status: 200 },
    );

  const personOnly = mount(HrpProfileUnifiedView, { mode: "admin", personId: PERSON_ID });
  await personOnly.flush();
  const personOnlyText = textOf(personOnly.tree);
  assert.match(personOnlyText, /Chưa có tài khoản đăng nhập/);
  assert.match(personOnlyText, /EMP-108/);
  assert.match(personOnlyText, /Cập nhật SĐT mới/);
  personOnly.unmount();
});

test("HrpProfileUnifiedView mode='admin' edits Phase 1 fields, handles 409 VERSION_CONFLICT + reload, and notifies parent on 200", async () => {
  const calls = [];
  let currentVersion = 4;
  let patchCount = 0;
  let updatedCallbackResult = null;

  globalThis.fetch = async (url, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(url), method, headers: init.headers ?? {}, body });

    if (method === "GET") {
      return Response.json(
        {
          ok: true,
          profile: makeProfile({
            viewer_mode: "ADMIN",
            can_edit_fields: true,
            person: {
              ...makeProfile().person,
              version: currentVersion,
              address: currentVersion > 5 ? "456 Hai Bà Trưng, Hà Nội" : null,
            },
          }),
        },
        { status: 200 },
      );
    }

    patchCount += 1;
    if (patchCount === 1) {
      currentVersion = 5;
      return Response.json({ ok: false, code: "VERSION_CONFLICT" }, { status: 409 });
    }
    currentVersion = 6;
    return Response.json(
      {
        ok: true,
        replayed: false,
        person_id: PERSON_ID,
        version: 6,
        phone: body.phone,
        contact_email: body.contact_email,
        address: body.address,
        job_title: body.job_title,
        updated_at: "2026-12-08T03:00:00.000Z",
        audit_event_id: AUDIT_ID,
      },
      { status: 200 },
    );
  };

  const h = mount(HrpProfileUnifiedView, {
    mode: "admin",
    personId: PERSON_ID,
    onFieldsUpdated: (res) => {
      updatedCallbackResult = res;
    },
  });
  await h.flush();

  // Admin deep-links present
  const initialNodes = collectNodes(h.tree);
  for (const href of [
    "/admin/departments",
    "/admin/catalog/personnel",
    "/admin/catalog/teams",
    "/direct-entry/projects",
    "/finance/project-assignments",
    "/admin/access/groups",
    "/leave/admin",
    "/admin/attendance",
  ]) {
    assert.ok(
      initialNodes.find((n) => n.props?.href === href),
      `Missing admin deep-link ${href}`,
    );
  }

  // Open edit form -> fill address + reason -> submit -> 409 VERSION_CONFLICT
  initialNodes.find((n) => n.props["data-testid"] === "hrp-profile-edit-btn").props.onClick();
  await h.flush();

  let nodes = collectNodes(h.tree);
  nodes.find((n) => n.props["data-testid"] === "hrp-profile-input-address").props.onChange({
    target: { value: "456 Hai Bà Trưng, Hà Nội" },
  });
  nodes.find((n) => n.props["data-testid"] === "hrp-profile-input-reason").props.onChange({
    target: { value: "Bổ sung địa chỉ nhân sự" },
  });
  await h.flush();

  collectNodes(h.tree)
    .find((n) => n.props["data-testid"] === "hrp-profile-edit-form")
    .props.onSubmit({ preventDefault() {} });
  await h.flush();

  const patch1 = calls.find((c) => c.method === "PATCH");
  assert.ok(patch1);
  assert.equal(patch1.url, `/api/hrp-profiles/${PERSON_ID}`);
  assert.equal(patch1.body.expected_version, 4);
  assert.equal(patch1.headers["Idempotency-Key"], patch1.body.idempotency_key);
  assert.ok(typeof patch1.body.idempotency_key === "string" && patch1.body.idempotency_key.length > 0);

  // Conflict banner & reload button must appear
  nodes = collectNodes(h.tree);
  const reloadBtn = nodes.find((n) => n.props["data-testid"] === "hrp-profile-reload-btn");
  assert.ok(reloadBtn, "409 must show hrp-profile-reload-btn");
  assert.match(textOf(h.tree), /Xung đột phiên bản hồ sơ/);

  // Click reload -> fetches v5 and closes stale edit form
  reloadBtn.props.onClick();
  await h.flush();
  assert.equal(
    collectNodes(h.tree).find((n) => n.props["data-testid"] === "hrp-profile-edit-form"),
    undefined,
  );

  // Reopen edit form -> submits with expected_version=5 -> 200 -> fires onFieldsUpdated & toast
  collectNodes(h.tree)
    .find((n) => n.props["data-testid"] === "hrp-profile-edit-btn")
    .props.onClick();
  await h.flush();
  nodes = collectNodes(h.tree);
  nodes.find((n) => n.props["data-testid"] === "hrp-profile-input-address").props.onChange({
    target: { value: "456 Hai Bà Trưng, Hà Nội" },
  });
  nodes.find((n) => n.props["data-testid"] === "hrp-profile-input-reason").props.onChange({
    target: { value: "Lưu lại trên v5" },
  });
  await h.flush();

  collectNodes(h.tree)
    .find((n) => n.props["data-testid"] === "hrp-profile-edit-form")
    .props.onSubmit({ preventDefault() {} });
  await h.flush();

  const patch2 = calls.filter((c) => c.method === "PATCH").at(-1);
  assert.equal(patch2.body.expected_version, 5);
  assert.notEqual(patch2.body.idempotency_key, patch1.body.idempotency_key);
  assert.ok(updatedCallbackResult);
  assert.equal(updatedCallbackResult.version, 6);
  assert.equal(notifications.success.length, 1);

  h.unmount();
});

test("HrpProfileUnifiedView mode='self' with can_edit_fields=true shows Bio labels, hides reason textarea, and submits self-update", async () => {
  const calls = [];
  let currentBio = "Chuyên viên Tuyển dụng";
  globalThis.fetch = async (url, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(url), method, body });
    if (method === "GET") {
      return Response.json(
        {
          ok: true,
          profile: makeProfile({
            viewer_mode: "SELF",
            can_edit_fields: true,
            person: {
              ...makeProfile().person,
              job_title: currentBio,
            },
          }),
        },
        { status: 200 },
      );
    }
    currentBio = body.job_title;
    return Response.json(
      {
        ok: true,
        replayed: false,
        person_id: PERSON_ID,
        version: 5,
        phone: body.phone,
        contact_email: body.contact_email,
        address: body.address,
        job_title: body.job_title,
        updated_at: "2026-12-08T03:00:00.000Z",
        audit_event_id: AUDIT_ID,
      },
      { status: 200 },
    );
  };

  const h = mount(HrpProfileUnifiedView, { mode: "self" });
  await h.flush();

  const initialText = textOf(h.tree);
  assert.match(initialText, /Thông tin liên hệ và câu Bio cá nhân hiển thị trên Không gian của tôi\./);
  assert.doesNotMatch(initialText, /Chế độ chỉ đọc/);

  let nodes = collectNodes(h.tree);
  assert.ok(nodes.find((n) => n.props?.href === "/dashboard/account/password"));
  const editBtn = nodes.find((n) => n.props["data-testid"] === "hrp-profile-edit-btn");
  assert.ok(editBtn);
  assert.equal(textOf(editBtn).trim(), "Cập nhật thông tin cá nhân");
  editBtn.props.onClick();
  await h.flush();

  nodes = collectNodes(h.tree);
  assert.equal(nodes.find((n) => n.props["data-testid"] === "hrp-profile-input-reason"), undefined);
  const bioInput = nodes.find((n) => n.props["data-testid"] === "hrp-profile-input-job-title");
  assert.ok(bioInput);
  assert.equal(bioInput.props.placeholder, "Ví dụ: Tổng tư lệnh hạm đội diệt mồi…");
  bioInput.props.onChange({ target: { value: "Tổng tư lệnh hạm đội diệt mồi" } });
  await h.flush();

  collectNodes(h.tree)
    .find((n) => n.props["data-testid"] === "hrp-profile-edit-form")
    .props.onSubmit({ preventDefault() {} });
  await h.flush();

  const patchCall = calls.find((c) => c.method === "PATCH");
  assert.ok(patchCall);
  assert.equal(patchCall.url, `/api/hrp-profiles/${PERSON_ID}`);
  assert.equal(patchCall.body.job_title, "Tổng tư lệnh hạm đội diệt mồi");
  assert.equal(patchCall.body.reason, "Tự cập nhật thông tin cá nhân");
  assert.equal(notifications.success.length, 1);

  h.unmount();
});

test("Phase 3 security & wiring source contracts: /profile page, zero PII storage/logs, and PersonDetailManager embedding", () => {
  const unifiedSource = readFileSync(
    new URL("./hrp-profile-unified-view.tsx", import.meta.url),
    "utf8",
  );
  const unifiedCss = readFileSync(
    new URL("./hrp-profile-unified-view.module.css", import.meta.url),
    "utf8",
  );
  const profilePageSource = readFileSync(
    new URL("../../app/profile/page.tsx", import.meta.url),
    "utf8",
  );
  const profileLayoutSource = readFileSync(
    new URL("../../app/profile/layout.tsx", import.meta.url),
    "utf8",
  );
  const personDetailSource = readFileSync(
    new URL("../admin/person-detail-manager.tsx", import.meta.url),
    "utf8",
  );

  // Zero console logs or browser storage of PII
  assert.doesNotMatch(unifiedSource, /console\.(log|error|warn|debug|info)/);
  assert.doesNotMatch(unifiedSource, /localStorage|sessionStorage|document\.cookie/);
  assert.doesNotMatch(unifiedSource, /transition-all/);

  // Unified spacing & 2-card date layout contracts (zero Tailwind v4 space-y collapse next to .fieldGrid)
  assert.doesNotMatch(unifiedSource, /<div className="space-y-[45]">/);
  assert.doesNotMatch(unifiedSource, /Hồ sơ tổ chức|Hồ sơ nghỉ phép|Ngày bắt đầu làm việc|Chỉ có ở Nghỉ phép|Chỉ có ở Tổ chức/);
  assert.match(unifiedCss, /\.cardBody\s*\{[\s\S]*display:\s*flex;[\s\S]*flex-direction:\s*column;[\s\S]*gap:\s*1\.125rem;/);
  assert.match(unifiedCss, /\.missingFieldsBar\s*\{[\s\S]*border:\s*1px dashed var\(--border\);/);
  assert.match(unifiedCss, /\.dateCardsGrid\s*\{[\s\S]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);

  // /profile route guards & external account redirects
  assert.match(profilePageSource, /export const dynamic = "force-dynamic"/);
  assert.match(profilePageSource, /title:\s*"Hồ sơ của tôi"/);
  assert.match(profilePageSource, /resolveActorForRequest\(\)/);
  assert.match(profilePageSource, /decideSessionPageAccess\(actor\)/);
  assert.match(profilePageSource, /redirect\("\/login\?next=\/profile"\)/);
  assert.match(profilePageSource, /redirect\("\/partner\/profile"\)/);
  assert.match(profilePageSource, /redirect\("\/worker\/profile"\)/);
  assert.match(profilePageSource, /<HrpProfileUnifiedView mode="self" \/>/);
  assert.match(profileLayoutSource, /<AppShell actor=\{actor\}>/);

  // PersonDetailManager embeds HrpProfileUnifiedView while preserving Blocks 1–4
  assert.match(personDetailSource, /<HrpProfileUnifiedView/);
  assert.match(personDetailSource, /mode="admin"/);
  assert.match(personDetailSource, /onFieldsUpdated=\{handleUnifiedProfileFieldsUpdated\}/);
  for (const blockId of [
    "person-block-1-org",
    "person-block-2-login",
    "person-block-3-roles",
    "person-block-4-recruitment",
  ]) {
    assert.match(personDetailSource, new RegExp(`data-testid="${blockId}"`));
  }
});
