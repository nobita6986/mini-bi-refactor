import assert from "node:assert/strict";
import test from "node:test";

import { portalRoute, resolvePortalProxyDecision } from "../portal/host.ts";
import {
  handleGetApprovalCounts,
  handleGetApprovalInbox,
} from "./api.ts";
import {
  APPROVAL_ERROR_CODES,
  APPROVAL_INBOX_TABS,
  APPROVAL_SOURCE_KINDS,
  approvalErrorMessage,
  approvalHttpStatusForError,
  parseApprovalInboxQuery,
  projectApprovalCountsResult,
  projectApprovalInboxResult,
} from "./contract.ts";
import {
  classifyApprovalError,
  createApprovalRepository,
} from "./repository.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const SOURCE_ID = "33333333-3333-4333-8333-333333333333";
const TS = "2026-12-15T05:00:00.000Z";

function makeInternalActor(overrides = {}) {
  return {
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    enabled: true,
    partner_account: null,
    worker_account: null,
    ...overrides,
  };
}

function makeInboxItem(overrides = {}) {
  return {
    item_uid: `SALARY_ADVANCE:${SOURCE_ID}`,
    source_kind: "SALARY_ADVANCE",
    source_id: SOURCE_ID,
    title: "Tạm ứng lương tháng 12",
    subtitle: "Nguyễn Văn A - Dự án Alpha",
    requester_name: "Nguyễn Văn A",
    requester_code: "HRP0042",
    project_id: "proj-alpha",
    project_name: "Dự án Alpha",
    status_code: "OPEN",
    status_label: "Chờ duyệt",
    amount_vnd: "1500000",
    action_required: true,
    deep_link_path: `/salary-advances?requestId=${SOURCE_ID}`,
    quick_actions: ["APPROVE", "REJECT"],
    version: 2,
    created_at: TS,
    updated_at: TS,
    meta: { worker_count: 1 },
    ...overrides,
  };
}

function makeInboxResult(overrides = {}) {
  return {
    total_count: 1,
    limit: 50,
    offset: 0,
    has_more: false,
    items: [makeInboxItem()],
    ...overrides,
  };
}

function makeCountsResult(overrides = {}) {
  return {
    action_required_total: 6,
    my_submitted_open: 2,
    monitoring_total: 14,
    by_source: {
      SALARY_ADVANCE: 2,
      LEAVE_REQUEST: 1,
      ATTENDANCE_EXPLANATION: 1,
      CRM_DISPUTE: 1,
      CHANGE_REQUEST: 0,
      WORK_REPORT: 1,
    },
    ...overrides,
  };
}

function makeDeps(repositoryOverrides = {}, sessionResult) {
  const calls = { session: 0, repo: [] };
  const resolvedSession = sessionResult ?? {
    actor: { ok: true, actor: makeInternalActor() },
    response_headers: {},
  };
  return {
    calls,
    dependencies: {
      resolveSession: async () => {
        calls.session += 1;
        return resolvedSession;
      },
      repository: {
        listInbox: async (input) => {
          calls.repo.push(["listInbox", input]);
          return { ok: true, data: makeInboxResult() };
        },
        getCounts: async (actor) => {
          calls.repo.push(["getCounts", actor]);
          return { ok: true, data: makeCountsResult() };
        },
        ...repositoryOverrides,
      },
    },
  };
}

test("Phase 1 contract: query validation accepts defaults & filters and rejects invalid params", () => {
  const defaults = parseApprovalInboxQuery(new URL("https://bi.hrpartner.vn/api/approvals/inbox"));
  assert.deepEqual(defaults, {
    ok: true,
    value: {
      tab: "ACTION_REQUIRED",
      source_kind: null,
      project_id: null,
      search: null,
      limit: 50,
      offset: 0,
    },
  });

  const filtered = parseApprovalInboxQuery(
    new URL(
      "https://bi.hrpartner.vn/api/approvals/inbox?tab=MY_SUBMITTED&source_kind=LEAVE_REQUEST&project_id=proj-alpha&search=phep&limit=25&offset=10",
    ),
  );
  assert.deepEqual(filtered, {
    ok: true,
    value: {
      tab: "MY_SUBMITTED",
      source_kind: "LEAVE_REQUEST",
      project_id: "proj-alpha",
      search: "phep",
      limit: 25,
      offset: 10,
    },
  });

  const invalidUrls = [
    "https://bi.hrpartner.vn/api/approvals/inbox?tab=UNKNOWN",
    "https://bi.hrpartner.vn/api/approvals/inbox?source_kind=OTHER",
    "https://bi.hrpartner.vn/api/approvals/inbox?project_id=-bad",
    `https://bi.hrpartner.vn/api/approvals/inbox?search=${"a".repeat(201)}`,
    "https://bi.hrpartner.vn/api/approvals/inbox?search=bad%0Aline",
    "https://bi.hrpartner.vn/api/approvals/inbox?limit=0",
    "https://bi.hrpartner.vn/api/approvals/inbox?limit=101",
    "https://bi.hrpartner.vn/api/approvals/inbox?offset=-1",
    "https://bi.hrpartner.vn/api/approvals/inbox?extra=1",
    "https://bi.hrpartner.vn/api/approvals/inbox?tab=ACTION_REQUIRED&tab=MONITORING",
  ];
  for (const rawUrl of invalidUrls) {
    assert.deepEqual(
      parseApprovalInboxQuery(new URL(rawUrl)),
      { ok: false, code: "APPROVAL_INVALID_QUERY" },
      rawUrl,
    );
  }
});

test("Portal host isolation: /approvals and /api/approvals are denied on public-jobs and allowed on bi", () => {
  for (const p of ["/approvals", "/approvals/detail", "/api/approvals/inbox", "/api/approvals/counts"]) {
    assert.equal(portalRoute("hrpartner.vn", p), "deny", `public-jobs deny ${p}`);
    assert.equal(
      resolvePortalProxyDecision({
        host: "hrpartner.vn",
        path: p,
        method: "GET",
        preview: undefined,
        workerPortalEnabled: true,
        partnerPortalEnabled: true,
      }).kind,
      "deny",
    );
    assert.equal(portalRoute("bi.hrpartner.vn", p), "staff", `bi staff ${p}`);
  }

  // Existing portal routes remain undisturbed
  assert.equal(portalRoute("hrpartner.vn", "/viec-lam"), "rewrite");
  assert.equal(portalRoute("hrpartner.vn", "/api/public/jobs"), "public");
  assert.equal(
    portalRoute("hrpartner.vn", "/worker/attendance", { workerPortalEnabled: true }),
    "worker-read",
  );
  assert.equal(
    portalRoute("hrpartner.vn", "/api/worker/profile", { workerPortalEnabled: true }),
    "worker-read",
  );
});

test("Auth & fail-closed guards: disallowed authority headers, 401, 403 partner/worker, no-store", async () => {
  for (const headerName of ["x-app-user-id", "x-actor-id", "x-capabilities"]) {
    const d = makeDeps();
    const res = await handleGetApprovalInbox(
      new Request("https://bi.hrpartner.vn/api/approvals/inbox", {
        headers: { [headerName]: "spoofed" },
      }),
      d.dependencies,
    );
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal((await res.json()).code, "DISALLOWED_AUTHORITY_HEADER");
    assert.equal(d.calls.session, 0);
    assert.equal(d.calls.repo.length, 0);

    const countsRes = await handleGetApprovalCounts(
      new Request("https://bi.hrpartner.vn/api/approvals/counts", {
        headers: { [headerName]: "spoofed" },
      }),
      d.dependencies,
    );
    assert.equal(countsRes.status, 403);
    assert.equal((await countsRes.json()).code, "DISALLOWED_AUTHORITY_HEADER");
  }

  const unauthDeps = makeDeps({}, { actor: { ok: false, reason: "UNAUTHENTICATED" }, response_headers: {} });
  const unauthRes = await handleGetApprovalInbox(
    new Request("https://bi.hrpartner.vn/api/approvals/inbox"),
    unauthDeps.dependencies,
  );
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.headers.get("cache-control"), "private, no-store");
  assert.equal((await unauthRes.json()).code, "UNAUTHENTICATED");

  const disabledDeps = makeDeps(
    {},
    { actor: { ok: true, actor: makeInternalActor({ enabled: false }) }, response_headers: {} },
  );
  const disabledRes = await handleGetApprovalCounts(
    new Request("https://bi.hrpartner.vn/api/approvals/counts"),
    disabledDeps.dependencies,
  );
  assert.equal(disabledRes.status, 403);
  assert.equal((await disabledRes.json()).code, "ACTOR_NOT_AVAILABLE");

  for (const extOverride of [
    { partner_account: { partner_kind: "VENDOR", partner_id: "v1", account_state: "ACTIVE" } },
    { worker_account: { worker_account_id: SOURCE_ID, account_state: "ACTIVE" } },
  ]) {
    const extDeps = makeDeps(
      {},
      { actor: { ok: true, actor: makeInternalActor(extOverride) }, response_headers: {} },
    );
    const inboxRes = await handleGetApprovalInbox(
      new Request("https://bi.hrpartner.vn/api/approvals/inbox"),
      extDeps.dependencies,
    );
    assert.equal(inboxRes.status, 403);
    assert.equal((await inboxRes.json()).code, "APPROVAL_FORBIDDEN");
    assert.equal(extDeps.calls.repo.length, 0);

    const countsRes = await handleGetApprovalCounts(
      new Request("https://bi.hrpartner.vn/api/approvals/counts"),
      extDeps.dependencies,
    );
    assert.equal(countsRes.status, 403);
    assert.equal((await countsRes.json()).code, "APPROVAL_FORBIDDEN");
    assert.equal(extDeps.calls.repo.length, 0);
  }
});

test("Handlers & repository: forward RPC args, project results, and reject invalid/malformed responses", async () => {
  const rpcCalls = [];
  const repo = createApprovalRepository(async (name, args) => {
    rpcCalls.push({ name, args });
    if (name === "approval_hub_list_inbox_v1") {
      return {
        data: makeInboxResult({
          items: [makeInboxItem({ amount_vnd: 2500000, version: null })],
        }),
        error: null,
      };
    }
    return { data: makeCountsResult(), error: null };
  });

  const deps = makeDeps(repo).dependencies;
  const inboxRes = await handleGetApprovalInbox(
    new Request(
      "https://bi.hrpartner.vn/api/approvals/inbox?tab=MONITORING&source_kind=WORK_REPORT&project_id=proj-beta&search=bao%20cao&limit=15&offset=5",
    ),
    deps,
  );
  assert.equal(inboxRes.status, 200);
  assert.equal(inboxRes.headers.get("cache-control"), "private, no-store");
  const inboxBody = await inboxRes.json();
  assert.equal(inboxBody.ok, true);
  assert.equal(inboxBody.data.items[0].amount_vnd, "2500000");
  assert.equal(inboxBody.data.items[0].version, null);

  assert.deepEqual(rpcCalls[0], {
    name: "approval_hub_list_inbox_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_tab: "MONITORING",
      p_source_kind: "WORK_REPORT",
      p_project_id: "proj-beta",
      p_search: "bao cao",
      p_limit: 15,
      p_offset: 5,
    },
  });

  const countsRes = await handleGetApprovalCounts(
    new Request("https://bi.hrpartner.vn/api/approvals/counts"),
    deps,
  );
  assert.equal(countsRes.status, 200);
  const countsBody = await countsRes.json();
  assert.equal(countsBody.ok, true);
  assert.equal(countsBody.data.action_required_total, 6);
  assert.equal(countsBody.data.by_source.SALARY_ADVANCE, 2);

  assert.deepEqual(rpcCalls[1], {
    name: "approval_hub_get_counts_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
    },
  });

  // Query on counts endpoint rejected
  const badCounts = await handleGetApprovalCounts(
    new Request("https://bi.hrpartner.vn/api/approvals/counts?tab=MONITORING"),
    deps,
  );
  assert.equal(badCounts.status, 400);
  assert.equal((await badCounts.json()).code, "APPROVAL_INVALID_QUERY");

  // Malformed RPC payload fails closed with 503
  const malformedRepo = createApprovalRepository(async () => ({
    data: { bad: true },
    error: null,
  }));
  const malformedRes = await handleGetApprovalInbox(
    new Request("https://bi.hrpartner.vn/api/approvals/inbox"),
    makeDeps(malformedRepo).dependencies,
  );
  assert.equal(malformedRes.status, 503);
  assert.equal((await malformedRes.json()).code, "APPROVAL_UNAVAILABLE");

  // Error classification & sanitization
  const errorCases = [
    [{ code: "42501", message: "APPROVAL_FORBIDDEN" }, "APPROVAL_FORBIDDEN", 403],
    [{ code: "42501", message: "Direct entry actor mapping missing" }, "ACTOR_NOT_AVAILABLE", 403],
    [{ code: "22023", message: "APPROVAL_INVALID_QUERY" }, "APPROVAL_INVALID_QUERY", 400],
    [{ code: "XX000", message: "internal pg detail secret" }, "APPROVAL_UNAVAILABLE", 503],
  ];
  for (const [err, expectedCode, expectedStatus] of errorCases) {
    assert.equal(classifyApprovalError(err), expectedCode);
    assert.equal(approvalHttpStatusForError(expectedCode), expectedStatus);
    const errRepo = createApprovalRepository(async () => ({ data: null, error: err }));
    const errRes = await handleGetApprovalCounts(
      new Request("https://bi.hrpartner.vn/api/approvals/counts"),
      makeDeps(errRepo).dependencies,
    );
    assert.equal(errRes.status, expectedStatus);
    const body = await errRes.json();
    assert.equal(body.ok, false);
    assert.equal(body.code, expectedCode);
    assert.equal(body.message, approvalErrorMessage(expectedCode));
    assert.equal(JSON.stringify(body).includes("internal pg detail secret"), false);
  }

  for (const code of APPROVAL_ERROR_CODES) {
    assert.ok(approvalErrorMessage(code).length >= 10);
  }
  assert.equal(APPROVAL_SOURCE_KINDS.length, 6);
  assert.equal(APPROVAL_INBOX_TABS.length, 3);
  assert.equal(projectApprovalInboxResult(null), null);
  assert.equal(projectApprovalCountsResult({ action_required_total: -1 }), null);
});
