import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  QUICK_LAUNCH_CATALOG_META,
  QUICK_LAUNCH_COLD_START_BY_CARD,
  computeQuickLaunchDecayedScore,
  rankHomeCards,
  recordQuickLaunchVisit,
  resolveQuickLaunchSlots,
  splitRankedCardsForDesktop,
} from "./home-contract.ts";
import {
  HOME_BOD_CACHE_TTL_MS,
  createHomeRepository,
  handleGetHomeSummary,
  invalidateHomeBodCache,
} from "./home-repository.ts";
import { DEFAULT_ORG_MAINTENANCE_STATE } from "../maintenance/contract.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";

function makeBaseSummary(overrides = {}) {
  return {
    generated_at: "2026-12-10T10:00:00.000Z",
    today_vn: "2026-12-10",
    actor: {
      app_user_id: APP_USER_ID,
      display_name: "Staff User",
      person_id: "33333333-3333-4333-8333-333333333333",
      recruiter_id: null,
      employee_code: "hrp-2026-000001",
    },
    capabilities: {
      has_recruitment_reporting_scope: false,
      recruitment_reporting_audience: null,
      is_full_admin: false,
      is_bod: false,
      can_operate_crm: false,
      can_manage_crm: false,
      can_admin_crm: false,
      can_view_crm_bod_analytics: false,
      can_direct_entry: false,
      is_project_manager: false,
      is_project_accountant: false,
      can_approve_leave_and_explanations: false,
      can_review_work_reports: false,
      can_view_attendance_report: false,
      can_view_leave_admin: false,
      can_view_vendor_finance: false,
      can_view_vendor_finance_all: false,
      can_record_vendor_finance: false,
      can_reconcile_vendor_finance: false,
      can_view_bod_0pii: false,
      can_view_admin: false,
      has_work_report_obligations: false,
      can_access_leave: true,
      allowed_worker_tabs: [],
    },
    cards_status: {
      profile_banner: "ok",
      card_crm_operate: "disabled",
      card_crm_manage: "disabled",
      card_recruit_ops: "disabled",
      card_manager_people: "disabled",
      card_attendance_self: "ok",
      card_partner_finance: "disabled",
      card_admin: "disabled",
      card_bod_0pii: "disabled",
    },
    profile_banner: {
      profile_state: "LINKED",
      read_only: true,
      href: "/profile",
      missing_fields: [],
      missing_count: 0,
      is_complete: true,
      person_id: "33333333-3333-4333-8333-333333333333",
      employee_code: "hrp-2026-000001",
      job_title: "Chuyên viên",
    },
    card_crm_operate: null,
    card_crm_manage: null,
    card_recruit_ops: null,
    card_manager_people: null,
    card_attendance_self: {
      today_vn: "2026-12-10",
      today_checkin: {
        checked_in: true,
        checkin_count: 1,
        first_checkin_at: "2026-12-10T01:00:00Z",
        last_checkin_at: "2026-12-10T01:00:00Z",
      },
      month_attendance: {
        year_month: "2026-12",
        checked_in_days: 8,
        total_checkins: 16,
        approved_leave_days_units: 0,
        approved_explanations_count: 0,
      },
      leave: {
        profile_configured: true,
        employment_status: "OFFICIAL",
        available_units: 12,
        reserved_units: 0,
        pending_requests_count: 0,
        carry_over_units: 0,
        carry_over_expires_after_date: null,
      },
      my_explanations: {
        pending_count: 0,
        today_eligible_missing_or_late_count: 0,
      },
      my_work_reports: {
        has_obligations: false,
        active_count: 0,
        overdue_count: 0,
        rejected_count: 0,
        items: [],
      },
      bulletins: {
        unread_count: 0,
        items: [],
      },
    },
    card_partner_finance: null,
    card_admin: null,
    card_bod_0pii: null,
    ...overrides,
  };
}

function makeBodCard(versionTag = 1) {
  return {
    strict_zero_pii: true,
    workforce_3_channels: {
      hired_30d_total: 10 + versionTag,
      working_on_count: 50,
      waiting_pending_count: 2,
      off_total_count: 3,
      d7_retention_pct: 92,
      channels: [
        { channel_key: "hrp_direct", hired_30d: 6, working_on: 30 },
        { channel_key: "hrp_ctv", hired_30d: 2, working_on: 10 },
        { channel_key: "vendor", hired_30d: 2 + versionTag, working_on: 10 },
      ],
    },
    crm_30d_and_omnichannel: {
      total_cycles_30d: 40,
      contacted_30d: 35,
      interview_scheduled_30d: 12,
      converted_30d: 8,
      conversion_rate_pct: 20,
      pending_reconcile_count: 1,
      can_edit_dispatch_weights: true,
      omnichannel: {
        total_conversations_30d: 25,
        zalo_conversations_30d: 15,
        facebook_conversations_30d: 10,
        phone_captured_30d: 18,
        sla_breached_open_count: 1,
        avg_first_response_seconds: 120,
      },
    },
    salary_advance_supervisory: {
      read_only: true,
      open_count: 2,
      needs_info_count: 1,
      pending_review_count: 1,
      approved_month_amount_vnd: 5_000_000,
      reviewed_month_amount_vnd: 3_000_000,
    },
    vendor_finance_overdue: null,
  };
}

test("rankHomeCards & splitRankedCardsForDesktop classify P0/P1/P2 and office-only cleanly", () => {
  const officeOnly = makeBaseSummary();
  const officeRanked = rankHomeCards(officeOnly);
  assert.equal(officeRanked.length, 1);
  assert.equal(officeRanked[0].id, "card_attendance_self");
  assert.equal(officeRanked[0].tier, "P2");
  assert.equal(officeRanked[0].quiet, true);
  assert.equal(splitRankedCardsForDesktop(officeRanked).isOfficePersonalOnly, true);

  const multiRole = makeBaseSummary({
    cards_status: {
      profile_banner: "ok",
      card_crm_operate: "ok",
      card_crm_manage: "degraded",
      card_recruit_ops: "ok",
      card_manager_people: "ok",
      card_attendance_self: "ok",
      card_partner_finance: "disabled",
      card_admin: "disabled",
      card_bod_0pii: "disabled",
    },
    card_crm_operate: {
      scope_mode: "MINE",
      overdue_count: 0,
      due_today_count: 2,
      today_appointments_count: 1,
      sla_breached_count: 1,
      total_active_count: 3,
      items: [],
      inbox_items: [],
      managed_project_appointments: [],
    },
    card_recruit_ops: {
      is_project_manager: true,
      my_hired_week_count: 0,
      my_hired_month_count: 0,
      pending_confirmation_count: 0,
      cccd_needs_review_count: 0,
      open_posts_count: 0,
      my_open_posts_count: 0,
      transfer_unread_count: 0,
      pending_items: [],
      qlda_salary_advance_attention: null,
      worker_attendance_anomalies: null,
    },
    card_manager_people: {
      can_approve_leave: true,
      can_approve_explanations: true,
      can_review_work_reports: false,
      can_view_attendance_report: false,
      can_view_leave_admin: false,
      leave_pending_count: 2,
      leave_pending_items: [],
      explanation_pending_count: 0,
      explanation_pending_items: [],
      work_report_pending_count: 0,
      work_report_pending_items: [],
      today_attendance: null,
    },
  });

  const ranked = rankHomeCards(multiRole);
  assert.deepEqual(
    ranked.map((r) => [r.id, r.tier, r.status]),
    [
      ["card_manager_people", "P0", "ok"],
      ["card_crm_operate", "P0", "ok"],
      ["card_crm_manage", "P1", "degraded"],
      ["card_recruit_ops", "P2", "ok"],
      ["card_attendance_self", "P2", "ok"],
    ],
  );
  const cols = splitRankedCardsForDesktop(ranked);
  assert.equal(cols.isOfficePersonalOnly, false);
  assert.deepEqual(cols.main.map((c) => c.id), [
    "card_manager_people",
    "card_crm_operate",
  ]);
  assert.deepEqual(cols.side.map((c) => c.id), ["card_crm_manage"]);
  assert.deepEqual(cols.quiet.map((c) => c.id), ["card_recruit_ops", "card_attendance_self"]);
});

test("Quick-Launch enforces Zero-Leak RBAC, 14-day half-life decay, 30s dedupe, and excludes retired routes", () => {
  for (const meta of Object.values(QUICK_LAUNCH_CATALOG_META)) {
    assert.notEqual(meta.entryId, "crm-today");
    assert.notEqual(meta.entryId, "workforce-offboarding");
  }
  for (const ids of Object.values(QUICK_LAUNCH_COLD_START_BY_CARD)) {
    assert.equal(ids.includes("crm-today"), false);
    assert.equal(ids.includes("finance-opening-balance"), false);
  }

  const allowedEntries = [
    { id: "direct-entry", label: "Nhập hồ sơ", path: "/direct-entry", group: "recruitment" },
    { id: "crm-leads", label: "Hồ sơ & CS", path: "/crm/leads", group: "crm" },
    { id: "crm-inbox", label: "Hộp thư OA & Fanpage", path: "/crm/inbox", group: "crm" },
    { id: "leave", label: "Nghỉ phép của tôi", path: "/leave", group: "attendance-leave" },
    { id: "bulletins", label: "Bản tin HRPartner", path: "/bulletins", group: "work" },
  ];

  const t0 = 1_765_000_000_000;
  let usage = {};
  usage = recordQuickLaunchVisit(usage, "leave", t0);
  // Dedupe within 30s
  usage = recordQuickLaunchVisit(usage, "leave", t0 + 10_000);
  assert.equal(usage.leave.s, 1);
  // 14 days later -> decayed score = 0.5 + 1 = 1.5
  const after14d = computeQuickLaunchDecayedScore(1, 14 * 86_400_000);
  assert.ok(Math.abs(after14d - 0.5) < 1e-6);

  usage = recordQuickLaunchVisit(usage, "bulletins", t0 + 14 * 86_400_000);

  // Pinned includes revoked entry 'admin-users' -> must be filtered out (Zero-Leak)
  const slots = resolveQuickLaunchSlots({
    allowedEntries,
    activeCardIds: ["card_crm_operate", "card_recruit_ops"],
    pinnedIds: ["admin-users", "direct-entry"],
    usageMap: usage,
    nowMs: t0 + 14 * 86_400_000,
    maxSlots: 6,
  });

  assert.equal(slots.some((s) => s.entryId === "admin-users"), false);
  assert.equal(slots[0].entryId, "direct-entry");
  assert.equal(slots[0].pinned, true);
  assert.equal(slots[1].entryId, "bulletins");
  assert.equal(slots[1].source, "recent");
  assert.equal(slots[2].entryId, "leave");
  assert.equal(slots[2].source, "recent");
  assert.deepEqual(
    slots.slice(3).map((s) => s.entryId),
    ["crm-leads", "crm-inbox"],
  );
});

test("home-repository caches card_bod_0pii for 30s by permission key and bypasses on fresh=true", async () => {
  invalidateHomeBodCache();
  let currentNow = 1_000_000;
  let callIndex = 0;

  const repo = createHomeRepository({
    now: () => currentNow,
    rpc: async () => {
      callIndex += 1;
      const base = makeBaseSummary({
        capabilities: {
          ...makeBaseSummary().capabilities,
          can_view_bod_0pii: true,
          is_bod: true,
          has_recruitment_reporting_scope: true,
          recruitment_reporting_audience: "all",
        },
        cards_status: {
          ...makeBaseSummary().cards_status,
          card_bod_0pii: "ok",
        },
        card_bod_0pii: makeBodCard(callIndex),
      });
      return { data: base, error: null };
    },
  });

  const actorA = { auth_subject: AUTH_SUBJECT, app_user_id: APP_USER_ID };
  const r1 = await repo.getSummary(actorA, { fresh: false });
  assert.equal(r1.ok, true);
  assert.equal(r1.data.card_bod_0pii.workforce_3_channels.hired_30d_total, 11);

  // Within 30s without fresh -> serves cached card_bod_0pii (11 instead of 12)
  currentNow += 10_000;
  const r2 = await repo.getSummary(actorA, { fresh: false });
  assert.equal(r2.ok, true);
  assert.equal(r2.data.card_bod_0pii.workforce_3_channels.hired_30d_total, 11);

  // fresh=true bypasses cache and updates it to 13
  currentNow += 1_000;
  const r3 = await repo.getSummary(actorA, { fresh: true });
  assert.equal(r3.ok, true);
  assert.equal(r3.data.card_bod_0pii.workforce_3_channels.hired_30d_total, 13);

  // Within 30s after fresh -> cached value is now 13
  currentNow += 5_000;
  const r4 = await repo.getSummary(actorA, { fresh: false });
  assert.equal(r4.ok, true);
  assert.equal(r4.data.card_bod_0pii.workforce_3_channels.hired_30d_total, 13);

  // After 30s TTL -> expires and reads 15
  currentNow += HOME_BOD_CACHE_TTL_MS;
  const r5 = await repo.getSummary(actorA, { fresh: false });
  assert.equal(r5.ok, true);
  assert.equal(r5.data.card_bod_0pii.workforce_3_channels.hired_30d_total, 15);
});

test("home-repository never leaks cached card_bod_0pii across permission keys, ALL vs PROJECT_SCOPED vfin, CRM_MANAGER vs CRM_ADMIN, or non-BoD actors", async () => {
  invalidateHomeBodCache();
  let mode = "bod_with_vfin_all";

  const repo = createHomeRepository({
    now: () => 2_000_000,
    rpc: async () => {
      if (mode === "bod_with_vfin_all") {
        return {
          data: makeBaseSummary({
            capabilities: {
              ...makeBaseSummary().capabilities,
              can_view_bod_0pii: true,
              can_view_crm_bod_analytics: true,
              can_view_vendor_finance: true,
              can_view_vendor_finance_all: true,
            },
            cards_status: { ...makeBaseSummary().cards_status, card_bod_0pii: "ok" },
            card_bod_0pii: {
              ...makeBodCard(1),
              vendor_finance_overdue: {
                total_overdue_payable_minor: 999_000,
                overdue_entry_count: 2,
                partners_with_overdue_count: 1,
              },
            },
          }),
          error: null,
        };
      }
      if (mode === "bod_with_vfin_project_scoped") {
        return {
          data: makeBaseSummary({
            capabilities: {
              ...makeBaseSummary().capabilities,
              can_view_bod_0pii: true,
              can_view_crm_bod_analytics: true,
              can_view_vendor_finance: true,
              can_view_vendor_finance_all: false,
            },
            cards_status: { ...makeBaseSummary().cards_status, card_bod_0pii: "ok" },
            card_bod_0pii: { ...makeBodCard(2), vendor_finance_overdue: null },
          }),
          error: null,
        };
      }
      if (mode === "crm_admin") {
        const bod = makeBodCard(3);
        bod.crm_30d_and_omnichannel.can_edit_dispatch_weights = true;
        return {
          data: makeBaseSummary({
            capabilities: {
              ...makeBaseSummary().capabilities,
              can_view_bod_0pii: true,
              can_view_crm_bod_analytics: true,
              can_manage_crm: true,
              can_admin_crm: true,
            },
            cards_status: { ...makeBaseSummary().cards_status, card_bod_0pii: "ok" },
            card_bod_0pii: bod,
          }),
          error: null,
        };
      }
      if (mode === "crm_manager") {
        const bod = makeBodCard(4);
        bod.crm_30d_and_omnichannel.can_edit_dispatch_weights = false;
        return {
          data: makeBaseSummary({
            capabilities: {
              ...makeBaseSummary().capabilities,
              can_view_bod_0pii: true,
              can_view_crm_bod_analytics: true,
              can_manage_crm: true,
              can_admin_crm: false,
            },
            cards_status: { ...makeBaseSummary().cards_status, card_bod_0pii: "ok" },
            card_bod_0pii: bod,
          }),
          error: null,
        };
      }
      return {
        data: makeBaseSummary(),
        error: null,
      };
    },
  });

  const actor = { auth_subject: AUTH_SUBJECT, app_user_id: APP_USER_ID };
  const withVfinAll = await repo.getSummary(actor);
  assert.equal(withVfinAll.ok, true);
  assert.equal(withVfinAll.data.card_bod_0pii.vendor_finance_overdue.overdue_entry_count, 2);

  // Within 30s TTL: CRM_BOD_VIEWER + PROJECT_SCOPED accountant (can_view_vendor_finance=true, can_view_vendor_finance_all=false)
  // must NOT receive cached company-wide vendor_finance_overdue from ALL-scope actor
  mode = "bod_with_vfin_project_scoped";
  const withVfinProjectScoped = await repo.getSummary(actor);
  assert.equal(withVfinProjectScoped.ok, true);
  assert.equal(withVfinProjectScoped.data.card_bod_0pii.vendor_finance_overdue, null);

  // Within 30s TTL: CRM_ADMIN vs CRM_MANAGER must use distinct cache keys for can_edit_dispatch_weights
  mode = "crm_admin";
  const crmAdmin = await repo.getSummary(actor);
  assert.equal(crmAdmin.ok, true);
  assert.equal(crmAdmin.data.card_bod_0pii.crm_30d_and_omnichannel.can_edit_dispatch_weights, true);

  mode = "crm_manager";
  const crmManager = await repo.getSummary(actor);
  assert.equal(crmManager.ok, true);
  assert.equal(crmManager.data.card_bod_0pii.crm_30d_and_omnichannel.can_edit_dispatch_weights, false);

  mode = "non_bod";
  const nonBod = await repo.getSummary(actor);
  assert.equal(nonBod.ok, true);
  assert.equal(nonBod.data.card_bod_0pii, null);
  assert.equal(nonBod.data.cards_status.card_bod_0pii, "disabled");
});

test("GET /api/home/summary enforces maintenance, auth, internal-only access, fresh=1, and no-store", async () => {
  const internalActor = {
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    display_name: "Internal Staff",
    enabled: true,
    capabilities: [],
    scopes: [],
    self_recruiter_suggestion: null,
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };

  const calls = [];
  const deps = {
    resolveSession: async () => ({
      actor: { ok: true, actor: internalActor },
      response_headers: {},
    }),
    repository: {
      async getSummary(actor, opts) {
        calls.push({ actor, opts });
        return { ok: true, data: makeBaseSummary() };
      },
    },
    getMaintenanceState: async () => DEFAULT_ORG_MAINTENANCE_STATE,
  };

  // 1. Disallowed spoofed header
  const spoofed = await handleGetHomeSummary(
    new Request("https://bi.hrpartner.vn/api/home/summary", {
      headers: { "x-app-user-id": APP_USER_ID },
    }),
    deps,
  );
  assert.equal(spoofed.status, 400);
  assert.match(spoofed.headers.get("cache-control") ?? "", /no-store/);

  // 2. Maintenance guard returns 503
  const maintRes = await handleGetHomeSummary(
    new Request("https://bi.hrpartner.vn/api/home/summary"),
    {
      ...deps,
      getMaintenanceState: async () => ({
        ...DEFAULT_ORG_MAINTENANCE_STATE,
        biEnabled: true,
        biMessage: "Bảo trì BI",
      }),
    },
  );
  assert.equal(maintRes.status, 503);
  assert.match(maintRes.headers.get("cache-control") ?? "", /no-store/);
  assert.equal((await maintRes.json()).code, "MAINTENANCE_MODE");

  // 3. Unauthenticated -> 401
  const unauthRes = await handleGetHomeSummary(
    new Request("https://bi.hrpartner.vn/api/home/summary"),
    {
      ...deps,
      resolveSession: async () => ({
        actor: { ok: false, reason: "UNAUTHENTICATED" },
        response_headers: {},
      }),
    },
  );
  assert.equal(unauthRes.status, 401);
  assert.match(unauthRes.headers.get("cache-control") ?? "", /no-store/);

  // 4. Disabled / Partner / Worker -> 403
  for (const badActor of [
    { ...internalActor, enabled: false },
    {
      ...internalActor,
      partner_account: {
        partner_kind: "VENDOR",
        partner_id: "v1",
        account_state: "ACTIVE",
        must_change_password: false,
      },
    },
    {
      ...internalActor,
      worker_account: {
        worker_account_id: "44444444-4444-4444-8444-444444444444",
        cccd_masked: "********1234",
        cccd_last4: "1234",
        account_state: "ACTIVE",
        activated_at: "2026-12-01T00:00:00Z",
        must_change_password: false,
        password_changed_at: "2026-12-01T00:00:00Z",
        verified_episode_count: 1,
      },
    },
  ]) {
    const blocked = await handleGetHomeSummary(
      new Request("https://bi.hrpartner.vn/api/home/summary"),
      {
        ...deps,
        resolveSession: async () => ({
          actor: { ok: true, actor: badActor },
          response_headers: {},
        }),
      },
    );
    assert.equal(blocked.status, 403);
    assert.match(blocked.headers.get("cache-control") ?? "", /no-store/);
  }

  // 5. Invalid fresh query -> 400
  const badQuery = await handleGetHomeSummary(
    new Request("https://bi.hrpartner.vn/api/home/summary?fresh=invalid"),
    deps,
  );
  assert.equal(badQuery.status, 400);

  // 6. Success without fresh and with ?fresh=1
  const ok1 = await handleGetHomeSummary(
    new Request("https://bi.hrpartner.vn/api/home/summary"),
    deps,
  );
  assert.equal(ok1.status, 200);
  assert.match(ok1.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(calls.at(-1).opts.fresh, false);

  const ok2 = await handleGetHomeSummary(
    new Request("https://bi.hrpartner.vn/api/home/summary?fresh=1"),
    deps,
  );
  assert.equal(ok2.status, 200);
  assert.match(ok2.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(calls.at(-1).opts.fresh, true);
});

test("home summary route & contract stay server-safe and free of direct table access", () => {
  const routeSource = readFileSync(
    new URL("../../app/api/home/summary/route.ts", import.meta.url),
    "utf8",
  );
  const contractSource = readFileSync(
    new URL("./home-contract.ts", import.meta.url),
    "utf8",
  );
  const repoSource = readFileSync(
    new URL("./home-repository.ts", import.meta.url),
    "utf8",
  );

  assert.match(routeSource, /export const runtime = "nodejs"/);
  assert.match(routeSource, /export const dynamic = "force-dynamic"/);
  assert.match(routeSource, /export async function GET\(/);
  assert.doesNotMatch(routeSource, /\.from\s*\(/);
  assert.doesNotMatch(repoSource, /\.from\s*\(/);
  assert.doesNotMatch(contractSource, /server-only/);
  assert.doesNotMatch(contractSource, /node:/);
});
