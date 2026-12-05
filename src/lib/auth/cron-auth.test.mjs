import assert from "node:assert/strict";
import test from "node:test";

import { verifyCronSecret } from "./cron-auth.ts";

function makeReq(secretHeader) {
  const headers = new Headers();
  if (secretHeader !== undefined) {
    headers.set("x-cron-secret", secretHeader);
  }
  return new Request("https://bi.example/api/cron/worker-identity", {
    method: "POST",
    headers,
  });
}

test("verifyCronSecret fails closed with 503 CRON_NOT_CONFIGURED when CRON_SECRET is unset or blank", () => {
  assert.deepEqual(verifyCronSecret(makeReq("anything"), {}), {
    ok: false,
    status: 503,
    code: "CRON_NOT_CONFIGURED",
  });
  assert.deepEqual(verifyCronSecret(makeReq("anything"), { CRON_SECRET: "" }), {
    ok: false,
    status: 503,
    code: "CRON_NOT_CONFIGURED",
  });
  assert.deepEqual(verifyCronSecret(makeReq("anything"), { CRON_SECRET: "   " }), {
    ok: false,
    status: 503,
    code: "CRON_NOT_CONFIGURED",
  });
});

test("verifyCronSecret returns 401 UNAUTHORIZED on missing, empty, or mismatched x-cron-secret", () => {
  const env = { CRON_SECRET: "super-secret-cron-token-32bytes!" };
  assert.deepEqual(verifyCronSecret(makeReq(undefined), env), {
    ok: false,
    status: 401,
    code: "UNAUTHORIZED",
  });
  assert.deepEqual(verifyCronSecret(makeReq(""), env), {
    ok: false,
    status: 401,
    code: "UNAUTHORIZED",
  });
  assert.deepEqual(verifyCronSecret(makeReq("short"), env), {
    ok: false,
    status: 401,
    code: "UNAUTHORIZED",
  });
  assert.deepEqual(verifyCronSecret(makeReq("super-secret-cron-token-32bytes?"), env), {
    ok: false,
    status: 401,
    code: "UNAUTHORIZED",
  });
});

test("verifyCronSecret returns ok:true on exact match and defaults to process.env", () => {
  const env = { CRON_SECRET: "exact-cron-secret-value" };
  assert.deepEqual(verifyCronSecret(makeReq("exact-cron-secret-value"), env), { ok: true });

  const prev = process.env.CRON_SECRET;
  try {
    delete process.env.CRON_SECRET;
    assert.deepEqual(verifyCronSecret(makeReq("x")), {
      ok: false,
      status: 503,
      code: "CRON_NOT_CONFIGURED",
    });

    process.env.CRON_SECRET = "env-default-secret";
    assert.deepEqual(verifyCronSecret(makeReq("env-default-secret")), { ok: true });
    assert.deepEqual(verifyCronSecret(makeReq("wrong")), {
      ok: false,
      status: 401,
      code: "UNAUTHORIZED",
    });
  } finally {
    if (prev === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prev;
  }
});
