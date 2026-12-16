import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import {
  handleSubmitApprovalRequest,
  handleSubmitWorkdayReconciliation,
} from "./api.ts";
import { parseWorkdayKpiQuery } from "./contract.ts";
import {
  assertNoPiiInOutboxPayload,
  dispatchOutboxItem,
  handleN8nPrecheckCallback,
  handleN8nWorkdayMatchSuggestionCallback,
  handlePostApprovalsSlaCron,
  sanitizeOutboxPayloadZeroPii,
  ZeroPiiViolationError,
} from "./n8n-outbox.ts";
import { createApprovalRepository } from "./repository.ts";
import {
  handleListWorkdayKpiSnapshots,
  handleRecomputeWorkdayKpiSnapshots,
  handleRetryApprovalAi,
  handleTriggerBatchAiMatch,
} from "./workday-kpi-api.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const REQUEST_ID = "33333333-3333-4333-8333-333333333333";
const TASK_ID = "44444444-4444-4444-8444-444444444444";
const OUTBOX_ID = "55555555-5555-4555-8555-555555555555";
const BATCH_ID = "66666666-6666-4666-8666-666666666666";
const ROW_ID_1 = "77777777-7777-4777-8777-777777777777";
const ROW_ID_2 = "88888888-8888-4888-8888-888888888888";
const WORKER_ID = "99999999-9999-4999-8999-999999999999";
const PERIOD_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SNAPSHOT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DEPT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const POLICY_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const EVENT_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const TS = "2026-12-15T07:30:00.123Z";

const BEARER = "test-n8n-callback-bearer-secret-32chars";
const HMAC_SECRET = "test-n8n-webhook-hmac-secret-32chars";
const CRON_SECRET = "test-cron-secret-value-32chars";

function makeStaffSession(overrides = {}) {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: APP_USER_ID,
        enabled: true,
        partner_account: null,
        worker_account: null,
        ...overrides,
      },
    },
  });
}

function makeSignedHeaders(rawBody, {
  bearer = BEARER,
  hmacSecret = HMAC_SECRET,
  timestamp = String(Math.floor(Date.now() / 1000)),
  idempotencyKey = "idem-phase5-callback-001",
  signatureOverride = null,
} = {}) {
  const hex = createHmac("sha256", hmacSecret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
  return {
    "content-type": "application/json",
    authorization: `Bearer ${bearer}`,
    "x-hrp-timestamp": timestamp,
    "x-hrp-signature": signatureOverride ?? `sha256=${hex}`,
    "idempotency-key": idempotencyKey,
  };
}

function makeOutboxRow(overrides = {}) {
  return {
    outbox_id: OUTBOX_ID,
    outbox_kind: "AI_PRECHECK",
    request_id: REQUEST_ID,
    task_id: TASK_ID,
    row_id: null,
    idempotency_key: "AI_PRECHECK:test-001",
    status: "PENDING",
    payload_json: {
      request_code: "APR-2026-0099",
      title: "Đối soát công tháng 10",
      project_id: "PRJ-HCM-01",
      amount_vnd: "1500000",
    },
    response_json: null,
    attempt_count: 0,
    last_error: null,
    dispatched_at: null,
    completed_at: null,
    created_by_app_user_id: APP_USER_ID,
    created_at: TS,
    updated_at: TS,
    ...overrides,
  };
}

test("Phase 5 0-PII sanitizer & assertion strip/block CCCD, VN phones, bank accounts, and images", () => {
  const dirty = {
    request_id: REQUEST_ID,
    request_code: "APR-2026-0099",
    title: "Kiểm tra công 0912345678 và CCCD 079095001234",
    nested: {
      phone: "+84987654321",
      bank_account_number: "19033445566778",
      national_id: "079095001234",
      cccd_front: "https://bucket.r2.cloudflarestorage.com/front.webp",
      cccd_back: "data:image/webp;base64,UklGRh4AAABXRUJQ",
      portrait: "data:image/jpeg;base64,/9j/4AAQ",
      storage_key: "approvals/secret.webp",
      safe_note: "Hỗ trợ công dự án PRJ-01 gọi +84351234567",
      avatar_image: "data:image/png;base64,iVBORw0KGgo=",
    },
    items: [
      {
        worker_id: WORKER_ID,
        reason_code: "MISSING_IN_PARTNER_FILE",
        cccd: "001099008877",
      },
    ],
  };

  const sanitized = sanitizeOutboxPayloadZeroPii(dirty);
  const serialized = JSON.stringify(sanitized);
  assert.equal(serialized.includes("079095001234"), false);
  assert.equal(serialized.includes("0912345678"), false);
  assert.equal(serialized.includes("84987654321"), false);
  assert.equal(serialized.includes("84351234567"), false);
  assert.equal(serialized.includes("19033445566778"), false);
  assert.equal(serialized.includes("r2.cloudflarestorage.com"), false);
  assert.equal(serialized.includes("UklGRh4AAABXRUJQ"), false);
  assert.equal(serialized.includes("REQUEST_ID") || serialized.includes(REQUEST_ID), true);
  assert.equal(serialized.includes(WORKER_ID), true);
  assert.doesNotThrow(() => assertNoPiiInOutboxPayload(sanitized));

  assert.throws(
    () => assertNoPiiInOutboxPayload({ note: "CCCD 079095001234" }),
    ZeroPiiViolationError,
  );
  assert.throws(
    () => assertNoPiiInOutboxPayload({ note: "Call +84912345678" }),
    ZeroPiiViolationError,
  );
  assert.throws(
    () => assertNoPiiInOutboxPayload({ bank_account_number: "123456" }),
    ZeroPiiViolationError,
  );
  assert.throws(
    () => assertNoPiiInOutboxPayload({ raw_img: "data:image/png;base64,AAAA" }),
    ZeroPiiViolationError,
  );
});

test("Phase 5 outbound dispatch: HMAC signature, 60s timeout fail-open, 5xx fail-open, and unconfigured skip", async () => {
  const statusUpdates = [];
  const repo = createApprovalRepository(async (fn, args) => {
    if (fn === "approval_update_ai_outbox_status_v1") {
      statusUpdates.push(args);
      return {
        data: {
          outbox: makeOutboxRow({
            status: args.p_status,
            last_error: args.p_last_error ?? null,
            attempt_count: 1,
          }),
        },
        error: null,
      };
    }
    throw new Error(`Unexpected RPC ${fn}`);
  });

  // 1. Unconfigured webhook skips cleanly without throwing
  const skipped = await dispatchOutboxItem(makeOutboxRow(), {
    repository: repo,
    env: {},
  });
  assert.equal(skipped.dispatched, false);
  assert.equal(skipped.status, "SKIPPED_UNCONFIGURED");

  // 2. Signed outbound dispatch with dirty payload strips PII before fetch
  const sentRequests = [];
  const dispatched = await dispatchOutboxItem(
    makeOutboxRow({
      payload_json: {
        request_code: "APR-2026-0100",
        phone: "0912345678",
        cccd: "079095001234",
        summary: "Gọi 0987654321 xác nhận công",
      },
    }),
    {
      repository: repo,
      env: {
        HRP_N8N_APPROVAL_PRECHECK_WEBHOOK_URL: "https://n8n.internal.example/webhook/precheck",
        HRP_N8N_WEBHOOK_HMAC_SECRET: HMAC_SECRET,
      },
      nowMs: () => 1_765_800_000_000,
      fetchImpl: async (url, init) => {
        sentRequests.push({ url, init });
        return new Response(JSON.stringify({ accepted: true }), { status: 202 });
      },
    },
  );
  assert.equal(dispatched.dispatched, true);
  assert.equal(dispatched.status, "DISPATCHED");
  assert.equal(sentRequests.length, 1);
  assert.equal(sentRequests[0].init.headers["x-idempotency-key"], "AI_PRECHECK:test-001");
  assert.equal(sentRequests[0].init.headers["x-hrp-timestamp"], "1765800000");
  const expectedSig =
    "sha256=" +
    createHmac("sha256", HMAC_SECRET)
      .update(`1765800000.${sentRequests[0].init.body}`, "utf8")
      .digest("hex");
  assert.equal(sentRequests[0].init.headers["x-hrp-signature"], expectedSig);
  assert.equal(sentRequests[0].init.body.includes("0912345678"), false);
  assert.equal(sentRequests[0].init.body.includes("0987654321"), false);
  assert.equal(sentRequests[0].init.body.includes("079095001234"), false);

  // 3. Abort timeout logs TIMED_OUT fail-open
  const timedOut = await dispatchOutboxItem(makeOutboxRow(), {
    repository: repo,
    env: {
      HRP_N8N_APPROVAL_PRECHECK_WEBHOOK_URL: "https://n8n.internal.example/webhook/precheck",
      HRP_N8N_WEBHOOK_HMAC_SECRET: HMAC_SECRET,
    },
    timeoutMs: 25,
    fetchImpl: async (_url, init) =>
      new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      }),
  });
  assert.equal(timedOut.dispatched, false);
  assert.equal(timedOut.status, "TIMED_OUT");
  assert.equal(statusUpdates.at(-1).p_status, "TIMED_OUT");

  // 4. Retry-AI endpoint returns 200 fail-open even when n8n webhook returns 503
  const retryRepo = createApprovalRepository(async (fn, args) => {
    if (fn === "approval_enqueue_ai_outbox_v1") {
      return { data: { outbox: makeOutboxRow(), replayed: false }, error: null };
    }
    if (fn === "approval_update_ai_outbox_status_v1") {
      return { data: { outbox: makeOutboxRow({ status: args.p_status }) }, error: null };
    }
    throw new Error(`Unexpected RPC ${fn}`);
  });
  const retryResp = await handleRetryApprovalAi(
    new Request(`https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/retry-ai`, {
      method: "POST",
      headers: { host: "bi.hrpartner.vn", origin: "https://bi.hrpartner.vn" },
    }),
    REQUEST_ID,
    {
      resolveSession: makeStaffSession(),
      repository: retryRepo,
      env: {
        HRP_N8N_APPROVAL_PRECHECK_WEBHOOK_URL: "https://n8n.internal.example/webhook/precheck",
        HRP_N8N_WEBHOOK_HMAC_SECRET: HMAC_SECRET,
      },
      fetchImpl: async () => new Response("upstream error", { status: 503 }),
    },
  );
  assert.equal(retryResp.status, 200);
  const retryJson = await retryResp.json();
  assert.equal(retryJson.ok, true);
  assert.equal(retryJson.data.dispatch.status, "FAILED");
});

test("Phase 5 inbound n8n callbacks enforce Bearer, HMAC, <=64KB, 415, and AI_SUGGESTED never resolves worker", async () => {
  const rpcCalls = [];
  const repo = createApprovalRepository(async (fn, args) => {
    rpcCalls.push({ fn, args });
    if (fn === "approval_record_ai_precheck_result_v1") {
      return {
        data: {
          task: {
            task_id: args.p_task_id,
            request_id: REQUEST_ID,
            status: "APPROVED",
            ai_precheck_status: args.p_verdict,
            ai_precheck_result_json: {
              verdict: args.p_verdict,
              summary: args.p_summary,
              findings: args.p_findings_json,
              partner_message_draft: args.p_partner_message_draft,
            },
            decided_at: TS,
          },
          event_id: EVENT_ID,
          outbox_updated_count: 1,
          replayed: false,
        },
        error: null,
      };
    }
    if (fn === "workday_payroll_record_ai_match_suggestion_v1") {
      return {
        data: {
          row: {
            row_id: args.p_row_id,
            match_tier: "AI_SUGGESTED",
            resolved_worker_id: null,
            ai_match_candidates: args.p_candidates_json,
            updated_at: TS,
          },
          applied: true,
          skipped_reason: null,
          outbox_updated_count: 1,
          replayed: false,
        },
        error: null,
      };
    }
    throw new Error(`Unexpected RPC ${fn}`);
  });

  const env = {
    HRP_N8N_CALLBACK_BEARER_TOKEN: BEARER,
    HRP_N8N_WEBHOOK_HMAC_SECRET: HMAC_SECRET,
  };
  const nowSec = 1_765_800_000;
  const nowMs = () => nowSec * 1000;

  const validBody = JSON.stringify({
    verdict: "WARNING",
    summary: "Chênh lệch 1 công phép giữa bảng chấm công BI và file đối tác.",
    findings: ["Thiếu chứng từ nghỉ phép ngày 15/10"],
    partner_message_draft: "Nhờ đối tác kiểm tra lại công ngày 15/10 giúp HRP.",
  });

  // 1. Invalid Bearer -> 401
  const badAuth = await handleN8nPrecheckCallback(
    new Request(`https://bi.hrpartner.vn/api/integrations/n8n/v1/approvals/tasks/${TASK_ID}/precheck-result`, {
      method: "POST",
      headers: makeSignedHeaders(validBody, { bearer: "wrong-bearer", timestamp: String(nowSec) }),
      body: validBody,
    }),
    TASK_ID,
    { repository: repo, env, nowMs },
  );
  assert.equal(badAuth.status, 401);

  // 2. Invalid HMAC signature -> 403
  const badSig = await handleN8nPrecheckCallback(
    new Request(`https://bi.hrpartner.vn/api/integrations/n8n/v1/approvals/tasks/${TASK_ID}/precheck-result`, {
      method: "POST",
      headers: makeSignedHeaders(validBody, {
        timestamp: String(nowSec),
        signatureOverride: `sha256=${"a".repeat(64)}`,
      }),
      body: validBody,
    }),
    TASK_ID,
    { repository: repo, env, nowMs },
  );
  assert.equal(badSig.status, 403);

  // 3. Expired timestamp -> 403
  const expiredTs = await handleN8nPrecheckCallback(
    new Request(`https://bi.hrpartner.vn/api/integrations/n8n/v1/approvals/tasks/${TASK_ID}/precheck-result`, {
      method: "POST",
      headers: makeSignedHeaders(validBody, { timestamp: String(nowSec - 600) }),
      body: validBody,
    }),
    TASK_ID,
    { repository: repo, env, nowMs },
  );
  assert.equal(expiredTs.status, 403);

  // 4. Payload > 64KB -> 413
  const oversized = JSON.stringify({
    verdict: "PASS",
    summary: "x".repeat(70_000),
  });
  const tooLarge = await handleN8nPrecheckCallback(
    new Request(`https://bi.hrpartner.vn/api/integrations/n8n/v1/approvals/tasks/${TASK_ID}/precheck-result`, {
      method: "POST",
      headers: makeSignedHeaders(oversized, { timestamp: String(nowSec) }),
      body: oversized,
    }),
    TASK_ID,
    { repository: repo, env, nowMs },
  );
  assert.equal(tooLarge.status, 413);

  // 5. Non-JSON Content-Type -> 415
  const badCtHeaders = makeSignedHeaders(validBody, { timestamp: String(nowSec) });
  badCtHeaders["content-type"] = "text/plain";
  const nonJson = await handleN8nPrecheckCallback(
    new Request(`https://bi.hrpartner.vn/api/integrations/n8n/v1/approvals/tasks/${TASK_ID}/precheck-result`, {
      method: "POST",
      headers: badCtHeaders,
      body: validBody,
    }),
    TASK_ID,
    { repository: repo, env, nowMs },
  );
  assert.equal(nonJson.status, 415);

  // 6. Valid precheck-result callback succeeds
  const okPrecheck = await handleN8nPrecheckCallback(
    new Request(`https://bi.hrpartner.vn/api/integrations/n8n/v1/approvals/tasks/${TASK_ID}/precheck-result`, {
      method: "POST",
      headers: makeSignedHeaders(validBody, { timestamp: String(nowSec) }),
      body: validBody,
    }),
    TASK_ID,
    { repository: repo, env, nowMs },
  );
  assert.equal(okPrecheck.status, 200);
  const precheckData = await okPrecheck.json();
  assert.equal(precheckData.data.task.ai_precheck_status, "WARNING");

  // 7. Match suggestion rejects unauthorized extra keys (e.g. resolved_worker_id)
  const forbiddenMatch = JSON.stringify({
    candidates: [{ worker_id: WORKER_ID, confidence: 0.91 }],
    resolved_worker_id: WORKER_ID,
  });
  const badMatchRes = await handleN8nWorkdayMatchSuggestionCallback(
    new Request(`https://bi.hrpartner.vn/api/integrations/n8n/v1/workday-payroll/rows/${ROW_ID_1}/match-suggestion`, {
      method: "POST",
      headers: makeSignedHeaders(forbiddenMatch, { timestamp: String(nowSec) }),
      body: forbiddenMatch,
    }),
    ROW_ID_1,
    { repository: repo, env, nowMs },
  );
  assert.equal(badMatchRes.status, 400);

  // 8. Valid match-suggestion records AI_SUGGESTED with resolved_worker_id remaining null
  const validMatch = JSON.stringify({
    candidates: [
      {
        worker_id: WORKER_ID,
        worker_code: "CN-001",
        display_name: "Nguyễn Văn A",
        confidence: 0.92,
        reason: "Trùng tên và dự án, lệch 1 ký tự mã nhà máy",
      },
    ],
    summary: "Gợi ý ghép từ tên không dấu và dự án.",
  });
  const okMatch = await handleN8nWorkdayMatchSuggestionCallback(
    new Request(`https://bi.hrpartner.vn/api/integrations/n8n/v1/workday-payroll/rows/${ROW_ID_1}/match-suggestion`, {
      method: "POST",
      headers: makeSignedHeaders(validMatch, { timestamp: String(nowSec) }),
      body: validMatch,
    }),
    ROW_ID_1,
    { repository: repo, env, nowMs },
  );
  assert.equal(okMatch.status, 200);
  const matchData = await okMatch.json();
  assert.equal(matchData.data.row.match_tier, "AI_SUGGESTED");
  assert.equal(matchData.data.row.resolved_worker_id, null);
});

test("Phase 5 SLA cron auth, idempotent scan, fail-open push & 0-PII Telegram, batch AI match, and KPI handlers", async () => {
  let scanCount = 0;
  const telegramPayloads = [];
  const repo = createApprovalRepository(async (fn, args) => {
    if (fn === "approval_scan_sla_escalations_v1") {
      scanCount += 1;
      if (scanCount === 1) {
        return {
          data: {
            scanned_count: 1,
            escalated_count: 1,
            tasks: [
              {
                task_id: TASK_ID,
                request_id: REQUEST_ID,
                request_code: "APR-2026-0111",
                title: "Duyệt tạm ứng công nhân 0912345678",
                source_module: "WORKDAY_RECONCILIATION",
                due_at: TS,
                assignee_app_user_ids: [APP_USER_ID],
              },
            ],
          },
          error: null,
        };
      }
      return {
        data: { scanned_count: 0, escalated_count: 0, tasks: [] },
        error: null,
      };
    }
    if (fn === "approval_get_push_targets_v1") {
      return { data: [], error: null };
    }
    if (fn === "workday_payroll_list_rows_v1") {
      return {
        data: {
          items: [
            { row_id: ROW_ID_1, match_tier: "AMBIGUOUS", project_id: "PRJ-01" },
            { row_id: ROW_ID_2, match_tier: "AUTO_DETERMINISTIC", project_id: "PRJ-01" },
          ],
        },
        error: null,
      };
    }
    if (fn === "approval_enqueue_ai_outbox_v1") {
      return {
        data: {
          outbox: makeOutboxRow({
            outbox_kind: "AI_MATCH_RESOLVER",
            request_id: null,
            task_id: null,
            row_id: args.p_row_id,
          }),
          replayed: false,
        },
        error: null,
      };
    }
    if (fn === "workday_payroll_list_kpi_snapshots_v1") {
      return {
        data: {
          period_id: PERIOD_ID,
          snapshots: [
            {
              snapshot_id: SNAPSHOT_ID,
              period_id: PERIOD_ID,
              project_id: "PRJ-01",
              project_name: "Dự án A",
              recruiter_app_user_id: null,
              recruiter_name: null,
              recruiter_pool_code: "SYSTEM_POOL",
              department_id: DEPT_ID,
              department_name: "Tuyển dụng Miền Nam",
              policy_id: POLICY_ID,
              policy_version: 2,
              total_payroll_rows: 10,
              eligible_worker_count: 8,
              ineligible_worker_count: 2,
              unmatched_row_count: 1,
              total_workdays_sum: "215.50",
              eligible_workdays_sum: "200.00",
              total_hours_sum: "1724.00",
              is_stale: true,
              computed_by_app_user_id: APP_USER_ID,
              computed_at: TS,
            },
          ],
        },
        error: null,
      };
    }
    if (fn === "workday_payroll_compute_kpi_snapshots_v1") {
      return {
        data: {
          period_id: PERIOD_ID,
          snapshot_count: 1,
          stale_cleared: 1,
          snapshots: [],
        },
        error: null,
      };
    }
    throw new Error(`Unexpected RPC ${fn}`);
  });

  // 1. SLA Cron auth checks (503 unconfigured, 401 bad secret, 200 valid + Telegram fail-open)
  const cronUnconfigured = await handlePostApprovalsSlaCron(
    new Request("https://bi.hrpartner.vn/api/cron/approvals-sla", { method: "POST" }),
    { repository: repo, env: {} },
  );
  assert.equal(cronUnconfigured.status, 503);

  const cronBadSecret = await handlePostApprovalsSlaCron(
    new Request("https://bi.hrpartner.vn/api/cron/approvals-sla", {
      method: "POST",
      headers: { "x-cron-secret": "wrong" },
    }),
    { repository: repo, env: { CRON_SECRET } },
  );
  assert.equal(cronBadSecret.status, 401);

  const cronOk1 = await handlePostApprovalsSlaCron(
    new Request("https://bi.hrpartner.vn/api/cron/approvals-sla", {
      method: "POST",
      headers: { "x-cron-secret": CRON_SECRET },
    }),
    {
      repository: repo,
      env: {
        CRON_SECRET,
        HRP_N8N_SLA_TELEGRAM_WEBHOOK_URL: "https://n8n.internal.example/webhook/sla-tg",
        HRP_N8N_WEBHOOK_HMAC_SECRET: HMAC_SECRET,
      },
      fetchImpl: async (_url, init) => {
        telegramPayloads.push(init.body);
        return new Response("down", { status: 500 });
      },
    },
  );
  assert.equal(cronOk1.status, 200);
  const cronJson1 = await cronOk1.json();
  assert.equal(cronJson1.data.escalated_count, 1);
  assert.equal(telegramPayloads.length, 1);
  assert.equal(telegramPayloads[0].includes("0912345678"), false);

  const cronOk2 = await handlePostApprovalsSlaCron(
    new Request("https://bi.hrpartner.vn/api/cron/approvals-sla", {
      method: "POST",
      headers: { "x-cron-secret": CRON_SECRET },
    }),
    { repository: repo, env: { CRON_SECRET } },
  );
  assert.equal(cronOk2.status, 200);
  const cronJson2 = await cronOk2.json();
  assert.equal(cronJson2.data.escalated_count, 0);

  // 2. Batch AI Match filters only AMBIGUOUS/UNMATCHED rows and enforces authority/CSRF
  const batchRes = await handleTriggerBatchAiMatch(
    new Request(`https://bi.hrpartner.vn/api/workday-payroll/batches/${BATCH_ID}/ai-match`, {
      method: "POST",
      headers: { host: "bi.hrpartner.vn", origin: "https://bi.hrpartner.vn" },
    }),
    BATCH_ID,
    {
      resolveSession: makeStaffSession(),
      repository: repo,
      env: {},
    },
  );
  assert.equal(batchRes.status, 200);
  const batchJson = await batchRes.json();
  assert.equal(batchJson.data.targeted_count, 1);
  assert.equal(batchJson.data.items[0].row_id, ROW_ID_1);

  // 3. KPI list & recompute handlers
  const kpiListRes = await handleListWorkdayKpiSnapshots(
    new Request(`https://bi.hrpartner.vn/api/workday-payroll/kpi-snapshots?period_id=${PERIOD_ID}`),
    { resolveSession: makeStaffSession(), repository: repo },
  );
  assert.equal(kpiListRes.status, 200);
  const kpiListJson = await kpiListRes.json();
  assert.equal(kpiListJson.data.snapshots[0].recruiter_pool_code, "SYSTEM_POOL");
  assert.equal(kpiListJson.data.snapshots[0].is_stale, true);

  const kpiRecomputeCsrf = await handleRecomputeWorkdayKpiSnapshots(
    new Request("https://bi.hrpartner.vn/api/workday-payroll/kpi-snapshots/recompute", {
      method: "POST",
      headers: {
        host: "bi.hrpartner.vn",
        origin: "https://evil.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ period_id: PERIOD_ID }),
    }),
    { resolveSession: makeStaffSession(), repository: repo },
  );
  assert.equal(kpiRecomputeCsrf.status, 403);

  const kpiRecomputeOk = await handleRecomputeWorkdayKpiSnapshots(
    new Request("https://bi.hrpartner.vn/api/workday-payroll/kpi-snapshots/recompute", {
      method: "POST",
      headers: {
        host: "bi.hrpartner.vn",
        origin: "https://bi.hrpartner.vn",
        "content-type": "application/json",
      },
      body: JSON.stringify({ period_id: PERIOD_ID }),
    }),
    { resolveSession: makeStaffSession(), repository: repo },
  );
  assert.equal(kpiRecomputeOk.status, 200);
  const kpiRecomputeJson = await kpiRecomputeOk.json();
  assert.equal(kpiRecomputeJson.data.stale_cleared, 1);
});

test("Phase 5 regressions: listWorkdayBatchRows reads SQL rows[], KPI query accepts snake/camel & blocks junk, submit auto-triggers AI_PRECHECK fail-open", async () => {
  // 1. listWorkdayBatchRows reads `rows` (actual SQL shape) and filters AMBIGUOUS/UNMATCHED
  const enqueuedRows = [];
  const sqlRowsRepo = createApprovalRepository(async (fn, args) => {
    if (fn === "workday_payroll_list_rows_v1") {
      return {
        data: {
          total_count: 3,
          limit: 500,
          offset: 0,
          has_more: false,
          read_only: false,
          rows: [
            { row_id: ROW_ID_1, match_tier: "AMBIGUOUS", project_id: "PRJ-01" },
            { row_id: ROW_ID_2, match_tier: "AUTO_DETERMINISTIC", project_id: "PRJ-01" },
          ],
        },
        error: null,
      };
    }
    if (fn === "approval_enqueue_ai_outbox_v1") {
      enqueuedRows.push(args.p_row_id);
      return {
        data: {
          outbox: makeOutboxRow({
            outbox_kind: "AI_MATCH_RESOLVER",
            request_id: null,
            task_id: null,
            row_id: args.p_row_id,
          }),
          replayed: false,
        },
        error: null,
      };
    }
    throw new Error(`Unexpected RPC ${fn}`);
  });

  const sqlBatchRes = await handleTriggerBatchAiMatch(
    new Request(`https://bi.hrpartner.vn/api/workday-payroll/batches/${BATCH_ID}/ai-match`, {
      method: "POST",
      headers: { host: "bi.hrpartner.vn", origin: "https://bi.hrpartner.vn" },
    }),
    BATCH_ID,
    { resolveSession: makeStaffSession(), repository: sqlRowsRepo, env: {} },
  );
  assert.equal(sqlBatchRes.status, 200);
  assert.deepEqual(enqueuedRows, [ROW_ID_1]);

  // 2. KPI query accepts both snake_case and camelCase while rejecting junk & duplicate params
  assert.equal(
    parseWorkdayKpiQuery(new URLSearchParams(`period_id=${PERIOD_ID}&project_id=PRJ-01`)).ok,
    true,
  );
  assert.equal(
    parseWorkdayKpiQuery(new URLSearchParams(`periodId=${PERIOD_ID}&projectId=PRJ-01`)).ok,
    true,
  );
  assert.equal(
    parseWorkdayKpiQuery(new URLSearchParams(`period_id=${PERIOD_ID}&periodId=${PERIOD_ID}`)).ok,
    false,
  );
  assert.equal(
    parseWorkdayKpiQuery(new URLSearchParams(`period_id=${PERIOD_ID}&extra=1`)).ok,
    false,
  );

  // 3. Initial submit auto-dispatches AI_PRECHECK outbox fail-open on 500 & timeout
  const outboxCalls = [];
  const fetchCalls = [];
  const submitRepo = createApprovalRepository(async (fn, args) => {
    if (fn === "approval_submit_request_v1") {
      return {
        data: {
          request: {
            request_id: REQUEST_ID,
            request_code: "DX-2026-0099",
            template_id: BATCH_ID,
            template_code: "PROCUREMENT_EXPENSE",
            template_name: "Mua sắm",
            workflow_version_id: BATCH_ID,
            status: "IN_PROGRESS",
            title: "Mua thiết bị",
            summary: null,
            requester_app_user_id: APP_USER_ID,
            requester_name: "Admin",
            requester_code: "HRP01",
            department_id: null,
            department_name: null,
            project_id: "PRJ-01",
            project_name: "PRJ-01",
            amount_vnd: "1000000",
            disbursed_amount_vnd: null,
            settled_amount_vnd: null,
            settlement_delta_vnd: null,
            settlement_mode: "NONE",
            early_close_on_disburse: false,
            parent_request_id: null,
            batch_submission_id: null,
            period_id: null,
            compensation_amount_vnd: null,
            current_iteration: 1,
            current_node_key: "finance_review",
            current_node_title: "Kế toán kiểm tra",
            current_node_type: "REVIEW",
            blueprint_snapshot: {
              nodes: [{ node_key: "ai_precheck", node_type: "AI_PRECHECK" }],
            },
            form_data: {},
            version: 2,
            submitted_at: TS,
            completed_at: null,
            created_at: TS,
            updated_at: TS,
          },
          new_task_assignee_ids: [],
        },
        error: null,
      };
    }
    if (fn === "approval_submit_workday_reconciliation_batch_v1") {
      return {
        data: {
          batch_submission_id: BATCH_ID,
          period_id: PERIOD_ID,
          requests: [
            {
              request_id: REQUEST_ID,
              request_code: "DX-2026-0101",
              project_id: "PRJ-01",
              project_name: "Dự án A",
              status: "IN_PROGRESS",
              item_count: 1,
              compensation_amount_vnd: "0",
              new_task_assignee_ids: [],
              items: [
                {
                  item_id: TASK_ID,
                  project_id: "PRJ-01",
                  worker_id: WORKER_ID,
                  reason_code: "WORKDAY_MISMATCH",
                  reason_text: "Thiếu 1 công",
                },
              ],
            },
          ],
        },
        error: null,
      };
    }
    if (fn === "approval_enqueue_ai_outbox_v1") {
      outboxCalls.push(args);
      return { data: { outbox: makeOutboxRow(), replayed: false }, error: null };
    }
    if (fn === "approval_update_ai_outbox_status_v1") {
      return { data: { outbox: makeOutboxRow({ status: args.p_status }) }, error: null };
    }
    throw new Error(`Unexpected RPC ${fn}`);
  });

  const submitRes = await handleSubmitApprovalRequest(
    new Request(`https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/submit`, {
      method: "POST",
      headers: {
        host: "bi.hrpartner.vn",
        origin: "https://bi.hrpartner.vn",
        "content-type": "application/json",
      },
      body: JSON.stringify({ expected_version: 1 }),
    }),
    REQUEST_ID,
    {
      resolveSession: makeStaffSession(),
      repository: submitRepo,
      env: {
        HRP_N8N_APPROVAL_PRECHECK_WEBHOOK_URL: "https://n8n.internal.example/webhook/precheck",
        HRP_N8N_WEBHOOK_HMAC_SECRET: HMAC_SECRET,
      },
      fetchImpl: async (url) => {
        fetchCalls.push(String(url));
        return new Response("upstream error", { status: 500 });
      },
    },
  );
  assert.equal(submitRes.status, 200);
  assert.equal(outboxCalls.length, 1);
  assert.equal(outboxCalls[0].p_outbox_kind, "AI_PRECHECK");
  assert.equal(fetchCalls.length, 1);

  const reconSubmitRes = await handleSubmitWorkdayReconciliation(
    new Request("https://bi.hrpartner.vn/api/approvals/workday-reconciliation", {
      method: "POST",
      headers: {
        host: "bi.hrpartner.vn",
        origin: "https://bi.hrpartner.vn",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        period_id: PERIOD_ID,
        rows: [{ project_id: "PRJ-01", worker_id: WORKER_ID, reason_text: "Thiếu 1 công" }],
      }),
    }),
    {
      resolveSession: makeStaffSession(),
      repository: submitRepo,
      env: {
        HRP_N8N_APPROVAL_PRECHECK_WEBHOOK_URL: "https://n8n.internal.example/webhook/precheck",
        HRP_N8N_WEBHOOK_HMAC_SECRET: HMAC_SECRET,
      },
      precheckTimeoutMs: 25,
      fetchImpl: async (_url, init) =>
        new Promise((_, reject) => {
          init.signal.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    },
  );
  assert.equal(reconSubmitRes.status, 201);
  assert.equal(outboxCalls.length, 2);
});
