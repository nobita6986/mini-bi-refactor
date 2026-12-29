import test from "node:test";
import assert from "node:assert/strict";

import {
  applyPermanentOver90dOff,
  listPermanentOver90dCandidates,
  projectPermanentOver90dApplyRequest,
} from "./permanent-over-90d-api.ts";
import {
  classifyPermanentOver90dError,
  createPermanentOver90dRepository,
} from "./permanent-over-90d-repository.ts";

const ACTOR = {
  auth_subject: "11111111-1111-4111-8111-111111111111",
  app_user_id: "22222222-2222-4222-8222-222222222222",
};
const ENTRY_ID = "33333333-3333-4333-8333-333333333333";

function readySession() {
  return async () => ({
    actor: {
      ok: true,
      actor: ACTOR,
    },
  });
}

test("projectPermanentOver90dApplyRequest validates strict payload and defaults suppress_crm=true", () => {
  const ok = projectPermanentOver90dApplyRequest({
    entry_id: ENTRY_ID,
    expected_entry_version: 2,
    effective_date: "2026-12-29",
    reason: "  Hết hạn hưởng hoa hồng > 90 ngày  ",
  });
  assert.deepEqual(ok, {
    entry_id: ENTRY_ID,
    expected_entry_version: 2,
    effective_date: "2026-12-29",
    reason: "Hết hạn hưởng hoa hồng > 90 ngày",
    suppress_crm: true,
  });

  const explicitFalse = projectPermanentOver90dApplyRequest({
    entry_id: ENTRY_ID,
    expected_entry_version: 1,
    effective_date: "2026-12-29",
    reason: "OFF",
    suppress_crm: false,
  });
  assert.equal(explicitFalse?.suppress_crm, false);

  assert.equal(
    projectPermanentOver90dApplyRequest({
      entry_id: ENTRY_ID,
      expected_entry_version: 1,
      effective_date: "2026-02-30",
      reason: "Invalid calendar date",
    }),
    null,
  );
  assert.equal(
    projectPermanentOver90dApplyRequest({
      entry_id: ENTRY_ID,
      expected_entry_version: 1,
      effective_date: "2026-12-29",
      reason: "   ",
    }),
    null,
  );
  assert.equal(
    projectPermanentOver90dApplyRequest({
      entry_id: ENTRY_ID,
      expected_entry_version: 1,
      effective_date: "2026-12-29",
      reason: "OK",
      extra_field: "forbidden",
    }),
    null,
  );
});

test("GET listPermanentOver90dCandidates returns candidates with no-store header", async () => {
  let calledArgs = null;
  const repo = createPermanentOver90dRepository(async (name, args) => {
    assert.equal(name, "direct_entry_list_permanent_over_90d_candidates");
    calledArgs = args;
    return {
      data: {
        evaluation_date: "2026-12-29",
        min_days: 90,
        scope: "all",
        total_count: 1,
        items: [
          {
            entry_id: ENTRY_ID,
            entry_version: 3,
            employee_code: "hrp-2026-000101",
            full_name: "Nguyễn Văn A",
            project_id: "proj-1",
            project_name: "Nhà máy A",
            recruiter_name: "Trần B",
            first_work_date: "2026-08-01",
            continuous_on_since: "2026-08-01",
            continuous_days: 150,
            had_prior_off: false,
          },
        ],
      },
      error: null,
    };
  });

  const req = new Request("https://bi.hrpartner.vn/api/direct-entry/workers/permanent-over-90d");
  const res = await listPermanentOver90dCandidates(req, "true", {
    resolveSession: readySession(),
    repository: repo,
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.total_count, 1);
  assert.equal(calledArgs?.p_min_days, 90);
});

test("POST applyPermanentOver90dOff enforces CSRF, idempotency, and maps PERMANENT_OVER_90D_NOT_ELIGIBLE to 409", async () => {
  const repo = createPermanentOver90dRepository(async () => ({
    data: null,
    error: { code: "PT409", message: "PERMANENT_OVER_90D_NOT_ELIGIBLE" },
  }));

  const crossSiteReq = new Request(
    "https://bi.hrpartner.vn/api/direct-entry/workers/permanent-over-90d",
    {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        host: "bi.hrpartner.vn",
        "content-type": "application/json",
        "idempotency-key": "idem-1",
      },
      body: JSON.stringify({
        entry_id: ENTRY_ID,
        expected_entry_version: 2,
        effective_date: "2026-12-29",
        reason: "Hết hạn 90 ngày",
      }),
    },
  );
  const csrfRes = await applyPermanentOver90dOff(crossSiteReq, "true", {
    resolveSession: readySession(),
    repository: repo,
  });
  assert.equal(csrfRes.status, 403);

  const validReq = new Request(
    "https://bi.hrpartner.vn/api/direct-entry/workers/permanent-over-90d",
    {
      method: "POST",
      headers: {
        origin: "https://bi.hrpartner.vn",
        host: "bi.hrpartner.vn",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "idempotency-key": "idem-2",
      },
      body: JSON.stringify({
        entry_id: ENTRY_ID,
        expected_entry_version: 2,
        effective_date: "2026-12-29",
        reason: "Hết hạn 90 ngày",
        suppress_crm: true,
      }),
    },
  );
  const conflictRes = await applyPermanentOver90dOff(validReq, "true", {
    resolveSession: readySession(),
    repository: repo,
  });
  assert.equal(conflictRes.status, 409);
  const conflictJson = await conflictRes.json();
  assert.equal(conflictJson.code, "PERMANENT_OVER_90D_NOT_ELIGIBLE");
});

test("classifyPermanentOver90dError never leaks unknown DB error messages", () => {
  assert.deepEqual(
    classifyPermanentOver90dError({ code: "42501", message: "internal detail" }),
    { ok: false, kind: "denied", code: "PERMANENT_OVER_90D_DENIED" },
  );
  assert.deepEqual(
    classifyPermanentOver90dError({ code: "PT409", message: "raw secret table name" }),
    { ok: false, kind: "conflict", code: "VERSION_CONFLICT" },
  );
});
