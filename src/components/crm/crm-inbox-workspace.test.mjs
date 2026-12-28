import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const require = createRequire(import.meta.url);

const reactPkgDir = path.dirname(require.resolve("react/package.json"));
const reactDomPkgDir = path.dirname(require.resolve("react-dom/package.json"));

// Patch CJS resolution so `react-dom/server.node.js`'s internal `require("react")` /
// `require("react-dom")` resolve to standard SSR bundles even under `--conditions=react-server`.
const Module = require("node:module");
const origResolveFilename = Module._resolveFilename;
const reactCjsOverrides = {
  react: path.join(reactPkgDir, "index.js"),
  "react/jsx-runtime": path.join(reactPkgDir, "jsx-runtime.js"),
  "react/jsx-dev-runtime": path.join(reactPkgDir, "jsx-dev-runtime.js"),
  "react-dom": path.join(reactDomPkgDir, "index.js"),
  "react-dom/server": path.join(reactDomPkgDir, "server.node.js"),
};
Module._resolveFilename = function patchedResolve(request, parent, isMain, options) {
  if (Object.prototype.hasOwnProperty.call(reactCjsOverrides, request)) {
    return reactCjsOverrides[request];
  }
  return origResolveFilename.call(this, request, parent, isMain, options);
};

function readRel(relPath) {
  return readFileSync(path.join(repoRoot, relPath), "utf8");
}

function resolveCandidatePath(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.tsx"),
  ];
  return (
    candidates.find((candidate) => {
      try {
        return existsSync(candidate) && statSync(candidate).isFile();
      } catch {
        return false;
      }
    }) ?? null
  );
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    // Ensure client React hooks + renderToStaticMarkup work identically under both
    // `node --test` and `node --conditions=react-server --test`.
    if (specifier === "react") {
      return {
        url: pathToFileURL(path.join(reactPkgDir, "index.js")).href,
        shortCircuit: true,
      };
    }
    if (specifier === "react/jsx-runtime") {
      return {
        url: pathToFileURL(path.join(reactPkgDir, "jsx-runtime.js")).href,
        shortCircuit: true,
      };
    }
    if (specifier === "react/jsx-dev-runtime") {
      return {
        url: pathToFileURL(path.join(reactPkgDir, "jsx-dev-runtime.js")).href,
        shortCircuit: true,
      };
    }
    if (specifier === "react-dom") {
      return {
        url: pathToFileURL(path.join(reactDomPkgDir, "index.js")).href,
        shortCircuit: true,
      };
    }
    if (specifier === "react-dom/server") {
      return {
        url: pathToFileURL(path.join(reactDomPkgDir, "server.node.js")).href,
        shortCircuit: true,
      };
    }
    if (specifier === "next/link") {
      return { url: "mock:next-link", shortCircuit: true };
    }
    if (specifier === "next/navigation") {
      return { url: "mock:next-navigation", shortCircuit: true };
    }
    if (specifier === "lucide-react") {
      return { url: "mock:lucide-react", shortCircuit: true };
    }
    if (specifier === "radix-ui") {
      return { url: "mock:radix-ui", shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const target = resolveCandidatePath(
        path.join(repoRoot, "src", specifier.slice(2)),
      );
      if (target) {
        return { url: pathToFileURL(target).href, shortCircuit: true };
      }
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:") &&
      !context.parentURL.includes("/node_modules/") &&
      !context.parentURL.includes("\\node_modules\\")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const target = resolveCandidatePath(path.resolve(parentDir, specifier));
      if (target) {
        return { url: pathToFileURL(target).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "mock:next-link") {
      return {
        format: "module",
        source: `import { createElement } from "react";
export default function Link({ href, children, ...rest }) {
  return createElement("a", { href: typeof href === "string" ? href : String(href ?? ""), ...rest }, children);
}`,
        shortCircuit: true,
      };
    }
    if (url === "mock:next-navigation") {
      return {
        format: "module",
        source: `export function useRouter() { return { push() {}, replace() {}, refresh() {} }; }
export function usePathname() { return "/crm/inbox"; }
export function useSearchParams() { return new URLSearchParams(); }`,
        shortCircuit: true,
      };
    }
    if (url === "mock:lucide-react") {
      return {
        format: "module",
        source: `import { createElement } from "react";
const makeIcon = (name) => function Icon(props) { return createElement("svg", { "data-icon": name, ...props }); };
const names = [
  "AlertTriangle","ArrowLeft","ArrowRight","BarChart3","Bot","Calendar","Check","CheckCircle2",
  "ChevronDown","ChevronLeft","ChevronRight","Clock","Copy","ExternalLink","Headset","Lock","Megaphone","MessageSquare",
  "MessageSquarePlus","PenLine","Phone","Plug","Plus","RefreshCw","RotateCcw","Save","Search","Send",
  "ShieldAlert","Sparkles","Tag","User","UserCheck","X","XCircle"
];
const map = Object.fromEntries(names.map((n) => [n, makeIcon(n)]));
export const AlertTriangle = map.AlertTriangle;
export const ArrowLeft = map.ArrowLeft;
export const ArrowRight = map.ArrowRight;
export const BarChart3 = map.BarChart3;
export const Bot = map.Bot;
export const Calendar = map.Calendar;
export const Check = map.Check;
export const CheckCircle2 = map.CheckCircle2;
export const ChevronDown = map.ChevronDown;
export const ChevronLeft = map.ChevronLeft;
export const ChevronRight = map.ChevronRight;
export const Clock = map.Clock;
export const Copy = map.Copy;
export const ExternalLink = map.ExternalLink;
export const Headset = map.Headset;
export const Lock = map.Lock;
export const Megaphone = map.Megaphone;
export const MessageSquare = map.MessageSquare;
export const MessageSquarePlus = map.MessageSquarePlus;
export const PenLine = map.PenLine;
export const Phone = map.Phone;
export const Plug = map.Plug;
export const Plus = map.Plus;
export const RefreshCw = map.RefreshCw;
export const RotateCcw = map.RotateCcw;
export const Save = map.Save;
export const Search = map.Search;
export const Send = map.Send;
export const ShieldAlert = map.ShieldAlert;
export const Sparkles = map.Sparkles;
export const Tag = map.Tag;
export const User = map.User;
export const UserCheck = map.UserCheck;
export const X = map.X;
export const XCircle = map.XCircle;`,
        shortCircuit: true,
      };
    }
    if (url === "mock:radix-ui") {
      return {
        format: "module",
        source: `import { createElement, Fragment } from "react";
export const Dialog = {
  Root: ({ open, children }) => (open ? createElement(Fragment, null, children) : null),
  Trigger: ({ children }) => createElement(Fragment, null, children),
  Portal: ({ children }) => createElement(Fragment, null, children),
  Overlay: (props) => createElement("div", props),
  Content: ({ children, ...props }) => createElement("div", { role: "dialog", ...props }, children),
  Title: (props) => createElement("h2", props),
  Description: (props) => createElement("p", props),
  Close: ({ children }) => createElement(Fragment, null, children),
};
export const Popover = {
  Root: ({ children }) => createElement(Fragment, null, children),
  Trigger: ({ children }) => createElement(Fragment, null, children),
  Portal: ({ children }) => createElement(Fragment, null, children),
  Content: ({
    children,
    side,
    sideOffset: _s,
    align,
    collisionPadding: _cp,
    avoidCollisions: _ac,
    onOpenAutoFocus: _oaf,
    onCloseAutoFocus: _caf,
    onEscapeKeyDown: _ekd,
    ...props
  }) => createElement("div", { "data-side": side, "data-align": align, ...props }, children),
};`,
        shortCircuit: true,
      };
    }
    if (url.endsWith(".module.css")) {
      return {
        format: "module",
        source: "export default new Proxy({}, { get: (_, prop) => String(prop) });",
        shortCircuit: true,
      };
    }
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      const sourceText = readFileSync(filePath, "utf8");
      const transpiled = ts.transpileModule(sourceText, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          jsx: ts.JsxEmit.ReactJSX,
          target: ts.ScriptTarget.ES2022,
        },
      });
      return {
        format: "module",
        source: transpiled.outputText,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const ReactMod = await import("react");
const { createElement } = ReactMod.default ?? ReactMod;
const ReactDomServerMod = await import("react-dom/server");
const { renderToStaticMarkup } = ReactDomServerMod.default ?? ReactDomServerMod;

const { NotifyProvider } = await import("@/components/ui/notify-provider");
const {
  CrmInboxWorkspace,
  CrmInboxMessageBubble,
  applyQuickReplySnippet,
  crmInboxErrorMessage,
  extractSlashQuery,
  filterQuickReplies,
  formatDurationVi,
  getInboxTabsForRole,
  resolveInboxWindowStatus,
} = await import("@/components/crm/crm-inbox-workspace");
const {
  CrmStaffFilterCombobox,
  filterCrmStaffOptions,
  sortCrmAssigneesVi,
} = await import("@/components/crm/crm-staff-filter-combobox");
const { CrmLeadInboxPanel } = await import("@/components/crm/crm-lead-drawer");
const { CrmOmnichannelAnalyticsStrip, resolveChannelTokenHealth } = await import(
  "@/components/crm/crm-management-workspace"
);

function renderWithNotify(element) {
  return renderToStaticMarkup(createElement(NotifyProvider, null, element));
}

const SAMPLE_CATALOGS = {
  projects: [{ project_id: "prj-luxshare", display_name: "Luxshare Vân Trung" }],
  industrial_parks: [{ industrial_park_id: "ip-1", display_name: "KCN Vân Trung", province_id: "p-1" }],
  active_campaigns: [],
  crm_assignees: [
    { app_user_id: "10000000-0000-4000-8000-000000000001", display_name: "Nguyễn Thị Hoa" },
    { app_user_id: "10000000-0000-4000-8000-000000000002", display_name: "Trần Văn Nam" },
  ],
  tags: [
    {
      tag_id: "20000000-0000-4000-8000-000000000001",
      code: "UU_TIEN",
      label: "Ưu tiên gọi gấp",
      color_key: "rose",
      stage_hint: "CONTACTING",
      sort_order: 1,
      is_system_seed: false,
      active: true,
    },
  ],
};

const SAMPLE_QUICK_REPLIES = [
  {
    project_id: "prj-luxshare",
    project_name: "Luxshare Vân Trung",
    brief_id: "30000000-0000-4000-8000-000000000001",
    customer_name: "Luxshare ICT",
    industrial_park_name: "KCN Vân Trung",
    province_name: "Bắc Giang",
    snippets: [
      {
        command: "/luong",
        title: "Lương & Thu nhập",
        body: "[Luxshare Vân Trung] Thu nhập TB 9.500.000đ - 12.000.000đ/tháng",
      },
      {
        command: "/phucap",
        title: "Phụ cấp & Phúc lợi",
        body: "[Luxshare Vân Trung] Chuyên cần 500.000đ, nhà ở 500.000đ",
      },
      {
        command: "/cong",
        title: "Địa điểm & Lịch đón cổng",
        body: "[Luxshare Vân Trung] Đón cổng số 2 lúc 08:00 hằng ngày",
      },
    ],
  },
];

const CONV_ID = "40000000-0000-4000-8000-000000000001";
const CYCLE_ID = "50000000-0000-4000-8000-000000000001";
const CONTACT_ID = "60000000-0000-4000-8000-000000000001";

const SAMPLE_MESSAGES = [
  {
    message_id: "m-1",
    conversation_id: CONV_ID,
    provider_msg_id: "zalo-in-1",
    sender_kind: "INBOUND_CUSTOMER",
    sender_app_user_id: null,
    sender_display_name: "Phạm Minh Tuấn",
    content_type: "TEXT",
    body_text: "Em muốn hỏi lương nhà máy Luxshare tháng này ạ",
    attachment_meta: {},
    extracted_phone_normalized: null,
    delivery_status: "DELIVERED",
    error_code: null,
    created_at: "2026-12-10T02:00:00.000Z",
  },
  {
    message_id: "m-2",
    conversation_id: CONV_ID,
    provider_msg_id: "bot-echo-1",
    sender_kind: "OUTBOUND_BOT",
    sender_app_user_id: null,
    sender_display_name: "Bot Trợ lý OA",
    content_type: "TEXT",
    body_text: "Chào anh/chị! Em gửi thông tin sơ bộ về vị trí công nhân Luxshare ạ.",
    attachment_meta: {},
    extracted_phone_normalized: null,
    delivery_status: "DELIVERED",
    error_code: null,
    created_at: "2026-12-10T02:00:05.000Z",
  },
  {
    message_id: "m-3",
    conversation_id: CONV_ID,
    provider_msg_id: "agent-out-1",
    sender_kind: "OUTBOUND_AGENT",
    sender_app_user_id: "10000000-0000-4000-8000-000000000001",
    sender_display_name: "Nguyễn Thị Hoa",
    content_type: "TEXT",
    body_text: "Chào Tuấn, chị Hoa bên HRPartner hỗ trợ trực tiếp cho em nhé!",
    attachment_meta: {},
    extracted_phone_normalized: null,
    delivery_status: "DELIVERED",
    error_code: null,
    created_at: "2026-12-10T02:02:00.000Z",
  },
  {
    message_id: "m-4",
    conversation_id: CONV_ID,
    provider_msg_id: "zns-out-1",
    sender_kind: "OUTBOUND_ZNS",
    sender_app_user_id: "10000000-0000-4000-8000-000000000001",
    sender_display_name: "Nguyễn Thị Hoa",
    content_type: "ZNS_INVITE",
    body_text: "Đã gửi lời mời kết nối Zalo OA (ZNS)",
    attachment_meta: {},
    extracted_phone_normalized: null,
    delivery_status: "SENT",
    error_code: null,
    created_at: "2026-12-10T02:05:00.000Z",
  },
];

function makeSampleConversation(overrides = {}) {
  return {
    conversation_id: CONV_ID,
    channel_account_id: "70000000-0000-4000-8000-000000000001",
    channel_kind: "ZALO_OA",
    channel_display_name: "HRPartner Zalo OA",
    external_account_id: "oa_999",
    external_user_id: "zalo_u_1",
    external_display_name: "Phạm Minh Tuấn",
    external_avatar_url: null,
    contact_id: CONTACT_ID,
    contact_full_name: "Phạm Minh Tuấn",
    primary_phone: null,
    phone_masked: false,
    has_phone: false,
    do_not_contact: false,
    care_cycle_id: null,
    queue_state: null,
    stage: null,
    assigned_app_user_id: null,
    assigned_display_name: null,
    target_project_id: "prj-luxshare",
    target_project_name: "Luxshare Vân Trung",
    inbound_turn_count: 2,
    needs_human_attention: true,
    handover_mode: "BOT_ACTIVE",
    effective_handover_mode: "BOT_ACTIVE",
    human_active_until: null,
    window_free_until: "2026-12-12T02:00:00.000Z",
    window_api_until: "2026-12-17T02:00:00.000Z",
    free_window_open: true,
    api_window_open: true,
    unread_count: 2,
    last_customer_message_at: "2026-12-10T02:00:00.000Z",
    last_outbound_at: null,
    first_agent_reply_at: null,
    waiting_agent_reply_since: "2026-12-10T01:40:00.000Z",
    sla_breached: true,
    last_message_preview: "Em muốn hỏi lương nhà máy Luxshare",
    last_message_at: "2026-12-10T02:00:00.000Z",
    version: 1,
    tags: [],
    ...overrides,
  };
}

function makeSampleThread(overrides = {}) {
  return {
    conversation: {
      conversation_id: CONV_ID,
      channel_account_id: "70000000-0000-4000-8000-000000000001",
      channel_kind: "ZALO_OA",
      channel_display_name: "HRPartner Zalo OA",
      external_account_id: "oa_999",
      oa_public_url: "https://zalo.me/hrpartner",
      has_zns_template: true,
      external_user_id: "zalo_u_1",
      external_display_name: "Phạm Minh Tuấn",
      external_avatar_url: null,
      contact_id: CONTACT_ID,
      care_cycle_id: CYCLE_ID,
      has_phone: false,
      inbound_turn_count: 2,
      needs_human_attention: true,
      handover_mode: "HUMAN_TALKING",
      effective_handover_mode: "HUMAN_TALKING",
      human_active_until: "2099-12-10T03:00:00.000Z",
      window_free_until: "2099-12-12T02:00:00.000Z",
      window_api_until: "2099-12-17T02:00:00.000Z",
      unread_count: 0,
      last_customer_message_at: "2026-12-10T02:00:00.000Z",
      last_outbound_at: "2026-12-10T02:02:00.000Z",
      first_agent_reply_at: "2026-12-10T02:02:00.000Z",
      waiting_agent_reply_since: null,
      last_message_preview: "Chào Tuấn",
      last_message_at: "2026-12-10T02:05:00.000Z",
      version: 2,
    },
    messages: SAMPLE_MESSAGES,
    contact: {
      contact_id: CONTACT_ID,
      full_name: "Phạm Minh Tuấn",
      desired_project_id: "prj-luxshare",
      desired_industrial_park_id: "ip-1",
      do_not_contact: false,
      worker_id: null,
      phones: [],
      primary_phone: null,
    },
    cycle: {
      care_cycle_id: CYCLE_ID,
      queue_state: "ASSIGNED",
      stage: "CONTACTING",
      assigned_app_user_id: "10000000-0000-4000-8000-000000000001",
      assigned_display_name: "Nguyễn Thị Hoa",
      target_project_id: "prj-luxshare",
      target_project_name: "Luxshare Vân Trung",
      next_action_due_at: null,
      has_new_inbound_touch: false,
      version: 1,
      tags: [],
    },
    free_window_open: true,
    api_window_open: true,
    human_active: true,
    sla_breached: false,
    phone_masked: false,
    ...overrides,
  };
}

describe("CRM Phase 3 Omnichannel Inbox UI", () => {
  it("renders Manager 4-bucket tabs, red SLA > 10p badge/toggle, and inline assign dropdown even with has_phone = false", () => {
    const managerTabs = getInboxTabsForRole(true);
    assert.deepEqual(
      managerTabs.map((t) => t.bucket),
      ["NEEDS_ASSIGNMENT", "BOT_ACTIVE", "HUMAN_ACTIVE", "CAPTURED_OR_CONVERTED"],
    );

    const html = renderWithNotify(
      createElement(CrmInboxWorkspace, {
        initialAccess: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialConversations: [makeSampleConversation({ has_phone: false, sla_breached: true })],
        initialBucketCounts: {
          needs_assignment: 4,
          bot_active: 9,
          human_active: 6,
          sla_breached: 2,
          captured_or_converted: 11,
        },
        initialThread: makeSampleThread({
          conversation: {
            ...makeSampleThread().conversation,
            has_phone: false,
          },
          cycle: null,
        }),
        initialCatalogs: SAMPLE_CATALOGS,
        initialFullAccess: null,
      }),
    );

    // 4 Manager bucket tabs
    assert.match(html, /data-testid="inbox-bucket-tab-NEEDS_ASSIGNMENT"/);
    assert.match(html, /Chưa gán \/ Cần hỗ trợ/);
    assert.match(html, /data-testid="inbox-bucket-tab-BOT_ACTIVE"/);
    assert.match(html, /Bot đang trả lời/);
    assert.match(html, /data-testid="inbox-bucket-tab-HUMAN_ACTIVE"/);
    assert.match(html, /Đang tư vấn/);
    assert.match(html, /data-testid="inbox-bucket-tab-CAPTURED_OR_CONVERTED"/);
    assert.match(html, /Đã có SĐT \/ Chốt việc/);

    // Prominent > 10p overdue badge & toggle filter
    assert.match(html, /data-testid="inbox-sla-toggle"/);
    assert.match(html, /Quá hạn &gt; 10p/);

    // Manager inline assign dropdown works even when has_phone === false and cycle === null
    assert.match(html, /data-testid="inbox-assign-select"/);
    assert.match(html, /Chỉ định \/ Chuyển nhân viên xử lý/);
    assert.match(html, /Nguyễn Thị Hoa/);
    assert.match(html, /Trần Văn Nam/);

    // 1-tap Attach Phone form open for 0-phone social contact
    assert.match(html, /data-testid="inbox-attach-phone-toggle"/);
    assert.match(html, /\+ Gắn SĐT vừa thu được/);
  });

  it("renders Agent MINE-only mode (Hội thoại của tôi), hiding CLAIMABLE_QUEUE, self-claim buttons, and Manager tabs/dropdown", () => {
    const agentTabs = getInboxTabsForRole(false);
    assert.deepEqual(
      agentTabs.map((t) => t.bucket),
      ["MY_ASSIGNED"],
    );
    assert.equal(agentTabs[0].label, "Hội thoại của tôi");

    const assignedConv = makeSampleConversation({
      has_phone: true,
      phone_masked: false,
      primary_phone: "0912345678",
      assigned_app_user_id: "10000000-0000-4000-8000-000000000001",
      assigned_display_name: "Nguyễn Thị Hoa",
      last_message_preview: "Em muốn hỏi lịch phỏng vấn ạ",
    });

    const html = renderWithNotify(
      createElement(CrmInboxWorkspace, {
        initialAccess: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: false,
          canViewBodAnalytics: false,
        },
        initialConversations: [assignedConv],
        initialBucketCounts: {
          my_assigned: 3,
          claimable_queue: 0,
          sla_breached: 0,
        },
        initialThread: makeSampleThread({
          phone_masked: false,
          contact: {
            ...makeSampleThread().contact,
            primary_phone: "0912345678",
          },
        }),
        initialCatalogs: SAMPLE_CATALOGS,
        initialFullAccess: {
          can_access: true,
          roles: ["CRM_AGENT"],
          can_operate_leads: true,
          can_manage_crm: false,
          can_admin_crm: false,
          can_self_claim_queue: false,
          can_view_bod_analytics: false,
          actor_person_id: null,
        },
      }),
    );

    // Strictly 1 Agent tab: MY_ASSIGNED ("Hội thoại của tôi")
    assert.match(html, /data-testid="inbox-bucket-tab-MY_ASSIGNED"/);
    assert.match(html, /Hội thoại của tôi/);
    assert.doesNotMatch(html, /data-testid="inbox-bucket-tab-CLAIMABLE_QUEUE"/);
    assert.doesNotMatch(html, /Kho chờ tự nhận/);
    assert.doesNotMatch(html, /data-testid="inbox-claim-next-btn"/);
    assert.doesNotMatch(html, /Nhận hội thoại tiếp theo/);
    assert.doesNotMatch(html, /data-testid="inbox-claim-thread-btn"/);
    assert.doesNotMatch(html, /data-testid="inbox-claim-btn-/);
    assert.doesNotMatch(html, /data-testid="inbox-bucket-tab-BOT_ACTIVE"/);
    assert.doesNotMatch(html, /data-testid="inbox-assign-select"/);
    assert.doesNotMatch(html, /Đang phụ trách/);
    assert.match(html, /0912345678/);
  });

  it("renders all 4 distinct bubble types (Customer, Bot n8n, Agent, ZNS) and interaction-window status strips", () => {
    const html = renderWithNotify(
      createElement(
        "div",
        null,
        ...SAMPLE_MESSAGES.map((m) =>
          createElement(CrmInboxMessageBubble, {
            key: m.message_id,
            message: m,
            customerFallbackName: "Phạm Minh Tuấn",
            phoneMasked: false,
          }),
        ),
      ),
    );

    assert.match(html, /data-testid="inbox-bubble-INBOUND_CUSTOMER"/);
    assert.match(html, /Phạm Minh Tuấn/);
    assert.match(html, /data-testid="inbox-bubble-OUTBOUND_BOT"/);
    assert.match(html, /Bot Trợ lý OA \(n8n\)/);
    assert.match(html, /data-testid="inbox-bubble-OUTBOUND_AGENT"/);
    assert.match(html, /Nguyễn Thị Hoa/);
    assert.match(html, /data-testid="inbox-bubble-OUTBOUND_ZNS"/);
    assert.match(html, /Thẻ lời mời ZNS/);

    const nowMs = Date.parse("2026-12-10T02:00:00.000Z");
    const freeState = resolveInboxWindowStatus(
      {
        conversation: {
          ...makeSampleThread().conversation,
          window_free_until: "2026-12-10T14:00:00.000Z",
          human_active_until: null,
        },
        free_window_open: true,
        api_window_open: true,
        human_active: false,
      },
      nowMs,
    );
    assert.equal(freeState.tone, "free");
    assert.match(freeState.primaryText, /Phiên chat miễn phí · còn 12 giờ/);
    assert.equal(freeState.canSendMessage, true);
    assert.equal(freeState.showZnsCta, false);

    const handoverState = resolveInboxWindowStatus(
      {
        conversation: {
          ...makeSampleThread().conversation,
          window_free_until: "2026-12-10T14:00:00.000Z",
          human_active_until: "2026-12-10T02:25:00.000Z",
        },
        free_window_open: true,
        api_window_open: true,
        human_active: true,
      },
      nowMs,
    );
    assert.equal(handoverState.tone, "handover");
    assert.match(handoverState.primaryText, /Đang nhường nhân viên tư vấn \(Bot tạm dừng/);
    assert.match(handoverState.secondaryText ?? "", /Phiên chat miễn phí · còn 12 giờ/);

    const expiredState = resolveInboxWindowStatus(
      {
        conversation: {
          ...makeSampleThread().conversation,
          window_free_until: "2026-12-01T02:00:00.000Z",
          window_api_until: "2026-12-03T02:00:00.000Z",
        },
        free_window_open: false,
        api_window_open: false,
        human_active: false,
      },
      nowMs,
    );
    assert.equal(expiredState.tone, "expired");
    assert.match(
      expiredState.primaryText,
      /Đã hết cửa sổ chat tự do — Gửi lời mời ZNS để mở lại/,
    );
    assert.equal(expiredState.canSendMessage, false);
    assert.equal(expiredState.showZnsCta, true);
  });

  it("supports Quick Replies / trigger filtering, snippet insertion, and rendered panel", () => {
    assert.equal(extractSlashQuery("/lu"), "/lu");
    assert.equal(extractSlashQuery("Chào em /cong"), "/cong");
    assert.equal(extractSlashQuery("Chào em nhé"), null);

    assert.equal(
      applyQuickReplySnippet("/lu", SAMPLE_QUICK_REPLIES[0].snippets[0].body),
      "[Luxshare Vân Trung] Thu nhập TB 9.500.000đ - 12.000.000đ/tháng",
    );
    assert.equal(
      applyQuickReplySnippet("Chào em /cong", SAMPLE_QUICK_REPLIES[0].snippets[2].body),
      "Chào em [Luxshare Vân Trung] Đón cổng số 2 lúc 08:00 hằng ngày",
    );
    assert.equal(
      applyQuickReplySnippet("Chào em,", SAMPLE_QUICK_REPLIES[0].snippets[1].body),
      "Chào em,\n[Luxshare Vân Trung] Chuyên cần 500.000đ, nhà ở 500.000đ",
    );

    const filtered = filterQuickReplies(SAMPLE_QUICK_REPLIES, "/phucap", "prj-luxshare");
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].snippets.length, 1);
    assert.equal(filtered[0].snippets[0].command, "/phucap");

    const html = renderWithNotify(
      createElement(CrmInboxWorkspace, {
        initialAccess: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: true,
          canViewBodAnalytics: true,
        },
        initialConversations: [makeSampleConversation()],
        initialThread: makeSampleThread(),
        initialQuickReplies: SAMPLE_QUICK_REPLIES,
        initialQuickRepliesOpen: true,
        initialCatalogs: SAMPLE_CATALOGS,
        initialFullAccess: null,
      }),
    );

    assert.match(html, /data-testid="inbox-quick-replies-btn"/);
    assert.match(html, /\/ Mẫu câu dự án/);
    assert.match(html, /data-testid="inbox-quick-replies-panel"/);
    assert.match(html, /data-testid="inbox-quick-reply-item-prj-luxshare-luong"/);
    assert.match(html, /Luxshare Vân Trung/);
    assert.match(html, /data-testid="inbox-profile-tags"/);
    assert.match(html, /data-testid="inbox-profile-appointment-form"/);
    assert.match(html, /data-testid="inbox-profile-tier1-form"/);
  });

  it("CrmLeadInboxPanel renders ZNS invite CTA when conversation === null and renders chat + full inbox link when conversation exists", () => {
    const znsHtml = renderWithNotify(
      createElement(CrmLeadInboxPanel, {
        careCycleId: CYCLE_ID,
        contactId: CONTACT_ID,
        phoneMasked: false,
        hasPhone: true,
        canManageCrm: false,
        queueState: "ASSIGNED",
        initialThread: {
          ...makeSampleThread(),
          conversation: null,
          messages: [],
        },
      }),
    );
    assert.match(znsHtml, /Hội thoại Zalo OA \/ FB/);
    assert.match(znsHtml, /data-testid="drawer-zns-empty-state"/);
    assert.match(znsHtml, /data-testid="drawer-zns-invite-btn"/);
    assert.match(znsHtml, /Gửi lời mời tư vấn Zalo OA \(ZNS\)/);
    assert.doesNotMatch(znsHtml, /data-testid="drawer-open-full-inbox-link"/);

    const chatHtml = renderWithNotify(
      createElement(CrmLeadInboxPanel, {
        careCycleId: CYCLE_ID,
        contactId: CONTACT_ID,
        phoneMasked: false,
        hasPhone: true,
        canManageCrm: true,
        queueState: "ASSIGNED",
        initialThread: makeSampleThread(),
      }),
    );
    assert.match(chatHtml, /data-testid="drawer-open-full-inbox-link"/);
    assert.match(chatHtml, new RegExp(`href="/crm/inbox\\?conversationId=${CONV_ID}"`));
    assert.match(chatHtml, /Mở trong Hộp thư đầy đủ/);
    assert.match(chatHtml, /data-testid="drawer-inbox-reply-form"/);
    assert.match(chatHtml, /data-testid="inbox-bubble-OUTBOUND_BOT"/);
  });

  it("CrmOmnichannelAnalyticsStrip renders 0-PII KPIs + Vietnamese duration and channel token health checks 25h Zalo expiry", () => {
    assert.equal(formatDurationVi(null), "—");
    assert.equal(formatDurationVi(45), "45 giây");
    assert.equal(formatDurationVi(192), "3 phút 12 giây");
    assert.equal(formatDurationVi(3900), "1 giờ 5 phút");

    const stripHtml = renderToStaticMarkup(
      createElement(CrmOmnichannelAnalyticsStrip, {
        omnichannel: {
          total_conversations: 120,
          zalo_conversations: 85,
          facebook_conversations: 35,
          phone_captured_count: 66,
          sla_breached_open_count: 4,
          avg_first_response_seconds: 195,
        },
      }),
    );

    assert.match(stripHtml, /data-testid="crm-omnichannel-analytics-strip"/);
    assert.match(stripHtml, /Hiệu suất Hộp thư Đa kênh/);
    assert.doesNotMatch(stripHtml, /0-PII/);
    assert.match(stripHtml, /Tổng hội thoại OA\/FB/);
    assert.match(stripHtml, /120/);
    assert.match(stripHtml, /Zalo OA: 85 · Facebook: 35/);
    assert.match(stripHtml, /Đã thu SĐT qua chat/);
    assert.match(stripHtml, /66/);
    assert.match(stripHtml, /Quá hạn phản hồi &gt; 10 phút/);
    assert.match(stripHtml, /Phản hồi lần đầu TB/);
    assert.match(stripHtml, /3 phút 15 giây/);

    const nowMs = Date.parse("2026-12-10T02:00:00.000Z");
    assert.equal(
      resolveChannelTokenHealth(
        {
          has_access_token: true,
          token_expires_at: "2026-12-11T00:00:00.000Z",
          last_refresh_error: null,
        },
        nowMs,
      ).tone,
      "success",
    );
    assert.equal(
      resolveChannelTokenHealth(
        {
          has_access_token: true,
          token_expires_at: "2026-12-10T04:00:00.000Z",
          last_refresh_error: null,
        },
        nowMs,
      ).tone,
      "warning",
    );
    assert.equal(
      resolveChannelTokenHealth(
        {
          has_access_token: true,
          token_expires_at: "2026-12-09T02:00:00.000Z",
          last_refresh_error: null,
        },
        nowMs,
      ).tone,
      "danger",
    );
    assert.equal(
      resolveChannelTokenHealth(
        {
          has_access_token: true,
          token_expires_at: "2026-12-11T00:00:00.000Z",
          last_refresh_error: "invalid_grant",
        },
        nowMs,
      ).tone,
      "danger",
    );
  });

  it("enforces server-side BOD redirect on /crm/inbox, visibility-aware polling cleanup, glass skin & 44px touch targets", () => {
    const pageSrc = readRel("src/app/crm/inbox/page.tsx");
    assert.match(pageSrc, /if \(!access\.canOperateLeads && access\.canViewBodAnalytics\)/);
    assert.match(pageSrc, /redirect\("\/crm\/management\?tab=analytics"\)/);
    assert.match(pageSrc, /parseConversationId/);

    const workspaceSrc = readRel("src/components/crm/crm-inbox-workspace.tsx");
    assert.match(workspaceSrc, /document\.visibilityState !== "visible"/);
    assert.match(workspaceSrc, /clearInterval\(intervalId\)/);
    assert.match(workspaceSrc, /removeEventListener\("visibilitychange"/);
    assert.doesNotMatch(workspaceSrc, /\[\s*initialConversations\s*,\s*listError/);
    assert.match(workspaceSrc, /listReqSeqRef/);
    assert.match(workspaceSrc, /threadReqSeqRef/);
    assert.match(
      crmInboxErrorMessage("CRM_TOKEN_CRYPTO_NOT_CONFIGURED"),
      /CRM_CHANNEL_TOKEN_ENCRYPTION_KEY/,
    );

    const mgmtSrc = readRel("src/components/crm/crm-management-workspace.tsx");
    assert.match(mgmtSrc, /if \(!canManageCrm \|\| !canAdminPolicy\) return;/);
    assert.match(mgmtSrc, /Kết nối Kênh Zalo OA & Fanpage/);
    assert.doesNotMatch(mgmtSrc, /encrypted_access_token/);
    assert.doesNotMatch(mgmtSrc, /encrypted_refresh_token/);

    const cssSrc = readRel("src/components/crm/crm-inbox.module.css");
    assert.match(cssSrc, /overflow-x:\s*clip/);
    assert.match(cssSrc, /min-width:\s*0/);
    assert.match(cssSrc, /min-height:\s*2\.75rem/);
    assert.match(cssSrc, /html\[data-theme="hrpartner-glass"\]/);
  });

  it("sorts CRM staff in Vietnamese locale order and filters diacritic/case-insensitively without UUID false positives", () => {
    const staff = [
      { app_user_id: "00000000-0000-4000-8000-0000000000da", display_name: "Vũ Văn Chi" },
      { app_user_id: "00000000-0000-4000-8000-000000000002", display_name: "Phạm Thành Luân" },
      { app_user_id: "00000000-0000-4000-8000-000000000003", display_name: "anhnh.td" },
      { app_user_id: "00000000-0000-4000-8000-000000000004", display_name: "Đào Xuân Hải" },
      {
        app_user_id: "00000000-0000-4000-8000-000000000005",
        display_name: "Nguyễn Tuấn Dương",
        keywords: "duongnt.td",
      },
      { app_user_id: "00000000-0000-4000-8000-000000000006", display_name: "Nguyễn Thị Ánh", keywords: "anhnt.td" },
    ];

    const sortedNames = sortCrmAssigneesVi(staff).map((u) => u.display_name);
    assert.ok(
      sortedNames.indexOf("Đào Xuân Hải") < sortedNames.indexOf("Nguyễn Tuấn Dương"),
      `Expected Đào Xuân Hải before Nguyễn Tuấn Dương in Vietnamese collation, got: ${sortedNames.join(", ")}`,
    );
    assert.ok(
      sortedNames.indexOf("Đào Xuân Hải") < sortedNames.indexOf("Vũ Văn Chi"),
      `Expected Đào Xuân Hải before Vũ Văn Chi, got: ${sortedNames.join(", ")}`,
    );

    // Empty query puts "Tất cả nhân sự" first followed by all sorted staff
    const allVisible = filterCrmStaffOptions(staff, "");
    assert.equal(allVisible[0].app_user_id, "");
    assert.equal(allVisible[0].display_name, "Tất cả nhân sự");
    assert.equal(allVisible.length, staff.length + 1);

    // Vietnamese diacritic- and case-insensitive matching
    assert.deepEqual(
      filterCrmStaffOptions(staff, "duong").map((o) => o.display_name),
      ["Nguyễn Tuấn Dương"],
    );
    assert.deepEqual(
      filterCrmStaffOptions(staff, "LUAN").map((o) => o.display_name),
      ["Phạm Thành Luân"],
    );
    assert.deepEqual(
      filterCrmStaffOptions(staff, "dao xuan").map((o) => o.display_name),
      ["Đào Xuân Hải"],
    );
    assert.deepEqual(
      filterCrmStaffOptions(staff, "ĐÀO").map((o) => o.display_name),
      ["Đào Xuân Hải"],
    );

    // Username/code matches both display_name (anhnh.td) and optional keywords (anhnt.td)
    assert.deepEqual(
      filterCrmStaffOptions(staff, "anhnh").map((o) => o.display_name),
      ["anhnh.td"],
    );
    assert.deepEqual(
      filterCrmStaffOptions(staff, "anhnt").map((o) => o.display_name),
      ["Nguyễn Thị Ánh"],
    );

    // Must NOT false-match UUID hex substrings (Vũ Văn Chi has "...00da" in app_user_id)
    assert.deepEqual(
      filterCrmStaffOptions(staff, "da").map((o) => o.display_name),
      ["Đào Xuân Hải"],
    );
  });

  it("renders searchable CrmStaffFilterCombobox with non-modal overlay, keyboard navigation, selection, and clear reset", () => {
    const comboboxSrc = readRel("src/components/crm/crm-staff-filter-combobox.tsx");
    assert.match(comboboxSrc, /<Popover\.Root[^>]*modal=\{false\}/);
    assert.match(comboboxSrc, /data-bi-overlay="true"/);
    assert.match(comboboxSrc, /collisionPadding=\{12\}/);
    assert.match(comboboxSrc, /avoidCollisions/);
    assert.match(comboboxSrc, /typeaheadKeyAction/);
    assert.match(comboboxSrc, /filterCatalogSearchOptions/);

    const staff = [
      { app_user_id: "u-duong", display_name: "Nguyễn Tuấn Dương" },
      { app_user_id: "u-luan", display_name: "Phạm Thành Luân" },
      { app_user_id: "u-anhnh", display_name: "anhnh.td" },
    ];

    // SSR: empty value shows "Tất cả nhân sự" and no clear button
    const emptyHtml = renderToStaticMarkup(
      createElement(CrmStaffFilterCombobox, {
        assignees: staff,
        value: "",
        onChange: () => {},
      }),
    );
    assert.match(emptyHtml, /data-testid="inbox-assignee-filter"/);
    assert.match(emptyHtml, /Tất cả nhân sự/);
    assert.doesNotMatch(emptyHtml, /data-testid="inbox-assignee-filter-clear"/);
    assert.match(emptyHtml, /data-bi-overlay="true"/);
    assert.match(emptyHtml, /role="combobox"/);
    assert.match(emptyHtml, /role="listbox"/);

    // SSR: selected value shows staff name and clear button
    const selectedHtml = renderToStaticMarkup(
      createElement(CrmStaffFilterCombobox, {
        assignees: staff,
        value: "u-duong",
        onChange: () => {},
      }),
    );
    assert.match(selectedHtml, /Nguyễn Tuấn Dương/);
    assert.match(selectedHtml, /data-has-selection="true"/);
    assert.match(selectedHtml, /data-testid="inbox-assignee-filter-clear"/);

    // SSR: picker mode (includeEmptyOption=false, allowClear=false, side="top") for assign/bulk-assign
    const pickerHtml = renderToStaticMarkup(
      createElement(CrmStaffFilterCombobox, {
        assignees: [
          { app_user_id: "u-vu", display_name: "Vũ Văn Chi" },
          { app_user_id: "u-thuan", display_name: "Đỗ Đức Thuận" },
          { app_user_id: "u-hai", display_name: "Đào Xuân Hải" },
        ],
        value: "",
        onChange: () => {},
        dataTestId: "crm-pool-assign-target",
        placeholder: "Chọn Nhân viên phụ trách",
        includeEmptyOption: false,
        allowClear: false,
        side: "top",
      }),
    );
    assert.match(pickerHtml, /data-testid="crm-pool-assign-target"/);
    assert.match(pickerHtml, /Chọn Nhân viên phụ trách/);
    assert.match(pickerHtml, /data-testid="crm-pool-assign-target-popover"[^>]*data-side="top"|data-side="top"[^>]*data-testid="crm-pool-assign-target-popover"/);
    assert.doesNotMatch(pickerHtml, /data-testid="crm-pool-assign-target-option-__all__"/);

    // Telesale priority sorting, badge/icon, and "Chỉ Telesale" toggle button
    const mixedStaff = [
      { app_user_id: "u-an", display_name: "An Nhân Viên", is_telesale: false },
      { app_user_id: "u-vu", display_name: "Vũ Quang Huy", is_telesale: true },
      { app_user_id: "u-may", display_name: "maynt.td", is_telesale: true },
      { app_user_id: "u-binh", display_name: "Bình Tuyển Dụng" },
    ];
    assert.deepEqual(
      sortCrmAssigneesVi(mixedStaff).map((u) => u.display_name),
      ["maynt.td", "Vũ Quang Huy", "An Nhân Viên", "Bình Tuyển Dụng"],
      "Telesale staff must sort first in Vietnamese order ahead of non-Telesale staff",
    );
    assert.deepEqual(
      filterCrmStaffOptions(mixedStaff, "", null, { onlyTelesale: true }).map(
        (u) => u.display_name,
      ),
      ["maynt.td", "Vũ Quang Huy"],
    );
    assert.deepEqual(
      filterCrmStaffOptions(mixedStaff, "telesale", null).map(
        (u) => u.display_name,
      ),
      ["maynt.td", "Vũ Quang Huy"],
    );

    const telesalePickerHtml = renderToStaticMarkup(
      createElement(CrmStaffFilterCombobox, {
        assignees: mixedStaff,
        value: "u-vu",
        onChange: () => {},
        dataTestId: "crm-telesale-picker",
        includeEmptyOption: false,
      }),
    );
    assert.match(telesalePickerHtml, /data-testid="crm-telesale-picker-telesale-only"/);
    assert.match(telesalePickerHtml, /Chỉ Telesale \(2\)/);
    assert.match(telesalePickerHtml, /data-telesale="true"/);
    assert.match(telesalePickerHtml, />Telesale</);
    // Telesale appears before non-Telesale in rendered listbox
    assert.ok(
      telesalePickerHtml.indexOf("crm-telesale-picker-option-u-vu") <
        telesalePickerHtml.indexOf("crm-telesale-picker-option-u-an"),
      "Telesale options must render before non-Telesale options",
    );

    // Persists "Chỉ Telesale" preference in browser localStorage safely and does not reset on popover close
    assert.match(comboboxSrc, /CRM_STAFF_TELESALE_ONLY_STORAGE_KEY/);
    assert.match(comboboxSrc, /readPersistedCrmTelesaleOnly/);
    assert.match(comboboxSrc, /writePersistedCrmTelesaleOnly/);
    assert.doesNotMatch(
      comboboxSrc,
      /closePopover[\s\S]*?setTelesaleOnly\(false\)/,
      "Closing the staff popover must NOT clear the persisted Chỉ Telesale preference",
    );
    assert.doesNotMatch(pickerHtml, /data-testid="crm-pool-assign-target-clear"/);
    assert.ok(
      pickerHtml.indexOf("Đào Xuân Hải") < pickerHtml.indexOf("Đỗ Đức Thuận") &&
        pickerHtml.indexOf("Đỗ Đức Thuận") < pickerHtml.indexOf("Vũ Văn Chi"),
      "Vietnamese staff names must render in locale order before Vũ Văn Chi",
    );

    // Interactive React state harness: type Vietnamese query -> Arrow/Enter select -> Escape -> Clear
    const origLoad = Module._load;
    const origTs = Module._extensions[".ts"];
    const origTsx = Module._extensions[".tsx"];
    const origCss = Module._extensions[".css"];
    const stateSlots = [];
    const refSlots = [];
    let stateCursor = 0;
    let refCursor = 0;
    let dirty = false;
    let triggerFocusedCount = 0;

    const reactShim = {
      __esModule: true,
      useId: () => "test-id",
      useMemo: (fn) => fn(),
      useEffect: () => {},
      useSyncExternalStore: (_subscribe, getSnapshot, getServerSnapshot) =>
        (getServerSnapshot ?? getSnapshot)(),
      useRef: (initial) => {
        const idx = refCursor++;
        if (!(idx in refSlots)) refSlots[idx] = { current: initial };
        return refSlots[idx];
      },
      useState: (initial) => {
        const idx = stateCursor++;
        if (!(idx in stateSlots)) {
          stateSlots[idx] = typeof initial === "function" ? initial() : initial;
        }
        const setter = (next) => {
          const val = typeof next === "function" ? next(stateSlots[idx]) : next;
          if (!Object.is(val, stateSlots[idx])) {
            stateSlots[idx] = val;
            dirty = true;
          }
        };
        return [stateSlots[idx], setter];
      },
    };
    const jsx = (type, props) => ({ type, props: props ?? {} });
    const collect = (node, out = []) => {
      if (!node || typeof node !== "object") return out;
      out.push(node);
      const ch = node.props?.children;
      if (Array.isArray(ch)) ch.forEach((c) => collect(c, out));
      else if (ch && typeof ch === "object") collect(ch, out);
      return out;
    };

    try {
      Module._load = function patched(request, parent, isMain) {
        if (request === "react") return reactShim;
        if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
        if (request === "lucide-react") {
          const icon = (props) => jsx("svg", props);
          return { Check: icon, ChevronDown: icon, Headset: icon, Search: icon, X: icon };
        }
        if (request === "radix-ui") {
          return {
            Popover: {
              Root: "PopoverRoot",
              Trigger: "PopoverTrigger",
              Portal: "PopoverPortal",
              Content: "PopoverContent",
            },
          };
        }
        if (request.startsWith("@/")) {
          const resolved = resolveCandidatePath(path.join(repoRoot, "src", request.slice(2)));
          if (resolved) return origLoad.call(this, resolved, parent, isMain);
        }
        return origLoad.call(this, request, parent, isMain);
      };
      Module._extensions[".css"] = (mod) => {
        mod.exports = new Proxy({}, { get: (_, prop) => String(prop) });
      };
      for (const ext of [".ts", ".tsx"]) {
        Module._extensions[ext] = (mod, filename) => {
          const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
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

      const harnessRequire = createRequire(path.join(repoRoot, "package.json"));
      const modPath = path.join(repoRoot, "src/components/crm/crm-staff-filter-combobox.tsx");
      delete harnessRequire.cache[modPath];
      const { CrmStaffFilterCombobox: InteractiveCombobox } = harnessRequire(modPath);

      let selectedStaffId = "";
      let onChangeCalls = 0;
      const renderCombo = () => {
        let tree;
        let guard = 0;
        do {
          dirty = false;
          stateCursor = 0;
          refCursor = 0;
          tree = InteractiveCombobox({
            assignees: staff,
            value: selectedStaffId,
            onChange: (next) => {
              onChangeCalls += 1;
              selectedStaffId = next;
            },
          });
          if (refSlots[0]) {
            refSlots[0].current = { focus: () => { triggerFocusedCount += 1; } };
          }
        } while (dirty && guard++ < 8);
        return collect(tree);
      };

      let nodes = renderCombo();
      const getRoot = () => nodes.find((n) => n.type === "PopoverRoot");
      const getTrigger = () => nodes.find((n) => n.props?.["data-testid"] === "inbox-assignee-filter");
      const getSearch = () => nodes.find((n) => n.props?.["data-testid"] === "inbox-assignee-filter-search");
      const getOptions = () => nodes.filter((n) => n.props?.role === "option");
      const getClear = () => nodes.find((n) => n.props?.["data-testid"] === "inbox-assignee-filter-clear");

      // Non-modal popover closed initially
      assert.equal(getRoot().props.modal, false);
      assert.equal(getRoot().props.open, false);

      // ArrowDown on trigger opens popover
      getTrigger().props.onKeyDown({ key: "ArrowDown", preventDefault: () => {} });
      nodes = renderCombo();
      assert.equal(getRoot().props.open, true);
      assert.equal(getOptions().length, 4); // Tất cả nhân sự + 3 staff

      // Typing "luan" filters down to Phạm Thành Luân and highlights top match
      getSearch().props.onChange({ target: { value: "luan" } });
      nodes = renderCombo();
      assert.deepEqual(
        getOptions().map((o) => o.props["data-testid"]),
        ["inbox-assignee-filter-option-u-luan"],
      );

      // IME composing Enter is ignored
      getSearch().props.onKeyDown({
        key: "Enter",
        nativeEvent: { isComposing: true },
        preventDefault: () => {},
      });
      nodes = renderCombo();
      assert.equal(selectedStaffId, "");
      assert.equal(getRoot().props.open, true);

      // Real Enter selects Phạm Thành Luân and closes popover
      getSearch().props.onKeyDown({
        key: "Enter",
        nativeEvent: { isComposing: false },
        preventDefault: () => {},
      });
      nodes = renderCombo();
      assert.equal(selectedStaffId, "u-luan");
      assert.equal(onChangeCalls, 1);
      assert.equal(getRoot().props.open, false);
      assert.ok(getClear(), "clear button must appear when staff filter is active");

      // Re-selecting the already active staff member closes popover with 0 spurious onChange calls
      getRoot().props.onOpenChange(true);
      nodes = renderCombo();
      const activeOptionNode = getOptions().find(
        (o) => o.props["data-testid"] === "inbox-assignee-filter-option-u-luan",
      );
      assert.ok(activeOptionNode, "selected staff option must exist when reopened");
      activeOptionNode.props.onClick();
      nodes = renderCombo();
      assert.equal(selectedStaffId, "u-luan");
      assert.equal(onChangeCalls, 1, "re-selecting the current value must NOT fire onChange");
      assert.equal(getRoot().props.open, false);

      // Reopen, navigate with ArrowDown + ArrowUp, then Escape closes without changing selection
      getRoot().props.onOpenChange(true);
      nodes = renderCombo();
      getSearch().props.onKeyDown({
        key: "ArrowDown",
        nativeEvent: { isComposing: false },
        preventDefault: () => {},
      });
      nodes = renderCombo();
      getSearch().props.onKeyDown({
        key: "Escape",
        nativeEvent: { isComposing: false },
        preventDefault: () => {},
      });
      nodes = renderCombo();
      assert.equal(getRoot().props.open, false);
      assert.equal(selectedStaffId, "u-luan");
      assert.ok(triggerFocusedCount >= 1, "Escape/selection must restore focus to trigger");

      // Clear button resets selection to "" ("Tất cả nhân sự")
      getClear().props.onClick();
      nodes = renderCombo();
      assert.equal(selectedStaffId, "");
      assert.equal(getClear(), undefined);

      // Popover.Content onEscapeKeyDown protects active Vietnamese IME composition
      const contentNode = nodes.find((n) => n.type === "PopoverContent");
      assert.equal(typeof contentNode?.props?.onEscapeKeyDown, "function");
      let composingPrevented = false;
      contentNode.props.onEscapeKeyDown({
        isComposing: true,
        preventDefault: () => { composingPrevented = true; },
      });
      assert.equal(composingPrevented, true, "IME Escape must preventDefault on Popover.Content");
      let plainPrevented = false;
      contentNode.props.onEscapeKeyDown({
        isComposing: false,
        preventDefault: () => { plainPrevented = true; },
      });
      assert.equal(plainPrevented, false, "Non-IME Escape must not preventDefault on Popover.Content");
    } finally {
      Module._load = origLoad;
      Module._extensions[".ts"] = origTs;
      Module._extensions[".tsx"] = origTsx;
      if (origCss) Module._extensions[".css"] = origCss;
      else delete Module._extensions[".css"];
    }
  });

  it("Item 2 & Item 3: Inbox hides CCCD/name inputs when linked_worker_profile.has_cccd_12 is true, requires Dự án bàn giao vào làm *, and dispatches notification refresh", () => {
    const linkedHtml = renderWithNotify(
      createElement(CrmInboxWorkspace, {
        initialAccess: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: false,
          canViewBodAnalytics: false,
        },
        initialConversations: [makeSampleConversation({ has_phone: true })],
        initialBucketCounts: { my_assigned: 1, claimable_queue: 0, sla_breached: 0 },
        initialThread: makeSampleThread({
          contact: {
            ...makeSampleThread().contact,
            worker_id: "90000000-0000-4000-8000-000000000001",
            desired_project_id: null,
          },
          cycle: {
            ...makeSampleThread().cycle,
            target_project_id: null,
            target_project_name: null,
          },
          linked_worker_profile: {
            worker_id: "90000000-0000-4000-8000-000000000001",
            worker_code: "NLD-0002947",
            has_cccd_12: true,
            national_id_12: "001200012345",
            display_name: "Phạm Minh Tuấn",
            date_of_birth: "1996-08-12",
            gender: "Nam",
            address: "Bắc Giang",
          },
        }),
        initialCatalogs: SAMPLE_CATALOGS,
        initialFullAccess: {
          can_access: true,
          can_operate_leads: true,
          can_manage_crm: false,
          can_view_bod_analytics: false,
          can_admin_policy: false,
          can_manage_campaigns: false,
          can_manage_tags: false,
          can_view_all_leads: false,
          can_manage_reconcile: false,
          can_enqueue_offboarding: false,
          can_self_claim_queue: false,
          roles: ["CRM_AGENT"],
        },
      }),
    );

    assert.match(linkedHtml, /data-testid="crm-linked-cccd-summary"/);
    assert.match(linkedHtml, /Đã gắn hồ sơ gốc/);
    assert.match(linkedHtml, /NLD-0002947/);
    assert.match(linkedHtml, /001200012345/);
    assert.match(linkedHtml, /Phạm Minh Tuấn/);
    assert.doesNotMatch(linkedHtml, /data-testid="inbox-tier1-cccd-input"/);
    assert.doesNotMatch(linkedHtml, /data-testid="inbox-tier1-name-input"/);
    assert.match(linkedHtml, /Dự án bàn giao vào làm \*/);
    assert.match(linkedHtml, /data-testid="inbox-tier1-project-select"/);
    assert.match(linkedHtml, /data-testid="inbox-tier1-project-hint"/);
    assert.match(linkedHtml, /Bàn giao QLDA tiếp nhận/);
    assert.match(linkedHtml, /disabled=""[^>]*data-testid="inbox-tier1-submit-btn"/);

    const unlinkedHtml = renderWithNotify(
      createElement(CrmInboxWorkspace, {
        initialAccess: {
          canAccess: true,
          canOperateLeads: true,
          canManageCrm: false,
          canViewBodAnalytics: false,
        },
        initialConversations: [makeSampleConversation({ has_phone: true })],
        initialBucketCounts: { my_assigned: 1, claimable_queue: 0, sla_breached: 0 },
        initialThread: makeSampleThread({
          linked_worker_profile: null,
        }),
        initialCatalogs: SAMPLE_CATALOGS,
        initialFullAccess: {
          can_access: true,
          can_operate_leads: true,
          can_manage_crm: false,
          can_view_bod_analytics: false,
          can_admin_policy: false,
          can_manage_campaigns: false,
          can_manage_tags: false,
          can_view_all_leads: false,
          can_manage_reconcile: false,
          can_enqueue_offboarding: false,
          can_self_claim_queue: false,
          roles: ["CRM_AGENT"],
        },
      }),
    );

    assert.doesNotMatch(unlinkedHtml, /data-testid="crm-linked-cccd-summary"/);
    assert.match(unlinkedHtml, /data-testid="inbox-tier1-cccd-input"/);
    assert.match(unlinkedHtml, /data-testid="inbox-tier1-name-input"/);
    assert.match(unlinkedHtml, /Dự án bàn giao vào làm \*/);
    assert.match(unlinkedHtml, /Chốt nhận việc &amp; Bàn giao QLDA/);

    const workspaceSrc = readRel("src/components/crm/crm-inbox-workspace.tsx");
    assert.match(workspaceSrc, /use_linked_worker_cccd:\s*true/);
    assert.match(
      workspaceSrc,
      /handleConvertTier1[\s\S]*window\.dispatchEvent\(new Event\("bi:crm-notifications-changed"\)\)/,
    );
  });
});
