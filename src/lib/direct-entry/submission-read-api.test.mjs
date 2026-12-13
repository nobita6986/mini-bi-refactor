import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  listOwnSubmissions,
  readOwnSubmission,
  readOwnSubmissionDuplicateCccdPreflight,
} from "./submission-read-api.ts";

const actor = {
  auth_subject: "91000000-0000-4000-8000-000000000001",
  app_user_id: "92000000-0000-4000-8000-000000000001",
  ok: true,
};
const submissionId = "b1000000-0000-4000-8000-000000000001",
  entryA = "c1000000-0000-4000-8000-000000000001";
const createdAt = "2026-10-04T09:00:00.000000Z";
const cursor = "20261004090100000000:" + submissionId;

const listItem = {
  submission_id: submissionId,
  state: "DRAFT",
  version: 1,
  entry_count: 1,
  created_at: createdAt,
  updated_at: createdAt,
  submitted_at: null,
  allowed_transitions: ["SUBMITTED"],
  project_scoped: false,
};
const detail = { ...listItem, entry_ids: [entryA] };

function request(path, headers = {}) {
  return new Request("https://example.test" + path, { method: "GET", headers });
}

function dependencies(overrides = {}) {
  const calls = [];
  let sessions = 0;
  return {
    calls,
    sessionCount: () => sessions,
    resolveSession: async () => {
      sessions += 1;
      return { actor: { ok: true, actor }, response_headers: {} };
    },
    repository: {
      async listOwnSubmissions(input) {
        calls.push({ name: "list", input });
        return { ok: true, data: { items: [listItem], page_size: input.page_size,
          has_more: false, next_cursor: null } };
      },
      async readOwnSubmission(input) {
        calls.push({ name: "read", input });
        return { ok: true, data: detail };
      },
      ...overrides,
    },
  };
}

test("gate runs before query, session and repository", async () => {
  const deps = dependencies();
  assert.equal((await listOwnSubmissions(request("/api/direct-entry/submissions"), undefined, deps)).status, 404);
  assert.equal((await readOwnSubmission(
    request("/api/direct-entry/submissions/" + submissionId), submissionId, undefined, deps)).status, 404);
  assert.equal(deps.sessionCount(), 0);
  assert.equal(deps.calls.length, 0);
});

test("query and path validation fail before session", async () => {
  const deps = dependencies();
  for (const path of [
    "/api/direct-entry/submissions?page_size=0",
    "/api/direct-entry/submissions?page_size=51",
    "/api/direct-entry/submissions?cursor=nope",
    "/api/direct-entry/submissions?state=draft",
    "/api/direct-entry/submissions?order=created_at",
  ]) {
    const response = await listOwnSubmissions(request(path), "true", deps);
    assert.equal(response.status, 400, path);
    assert.equal((await response.json()).code, "SUBMISSION_QUERY_INVALID", path);
  }
  assert.equal((await readOwnSubmission(
    request("/api/direct-entry/submissions/not-a-uuid"), "not-a-uuid", "true", deps)).status, 400);
  assert.equal((await readOwnSubmission(
    request("/api/direct-entry/submissions/" + submissionId + "?state=DRAFT"),
    submissionId, "true", deps)).status, 400);
  assert.equal(deps.sessionCount(), 0);
  assert.equal(deps.calls.length, 0);
});

test("session and actor mapping fail closed before the repository", async () => {
  for (const [session, status, code] of [
    [{ actor: { ok: false, reason: "UNAUTHENTICATED" } }, 401, "UNAUTHENTICATED"],
    [{ actor: { ok: false, reason: "ACTOR_DISABLED" } }, 403, "ACTOR_NOT_AVAILABLE"],
    [{ actor: { ok: true, actor: { auth_subject: actor.auth_subject } } }, 403, "ACTOR_NOT_AVAILABLE"],
    [{ actor: { ok: true, actor: null } }, 403, "ACTOR_NOT_AVAILABLE"],
  ]) {
    const deps = dependencies();
    deps.resolveSession = async () => ({ ...session, response_headers: {} });
    const listed = await listOwnSubmissions(request("/api/direct-entry/submissions"), "true", deps);
    assert.equal(listed.status, status, code);
    assert.equal((await listed.json()).code, code);
    const read = await readOwnSubmission(
      request("/api/direct-entry/submissions/" + submissionId), submissionId, "true", deps);
    assert.equal(read.status, status, code);
    assert.equal(deps.calls.length, 0);
  }
});

test("list and detail success return the exact projection with no-store", async () => {
  const listDeps = dependencies();
  const listed = await listOwnSubmissions(
    request("/api/direct-entry/submissions?page_size=20&state=ACTIVE&cursor=" + cursor),
    "true", listDeps,
  );
  assert.equal(listed.status, 200);
  assert.deepEqual(await listed.json(), {
    ok: true, items: [listItem], page_size: 20, has_more: false, next_cursor: null,
  });
  assert.equal(listed.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(listDeps.calls, [{
    name: "list",
    input: {
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      page_size: 20,
      cursor,
      state: "ACTIVE",
    },
  }]);

  const defaults = dependencies();
  await listOwnSubmissions(request("/api/direct-entry/submissions"), "true", defaults);
  assert.deepEqual(defaults.calls[0].input, {
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
    page_size: 20,
    cursor: null,
    state: null,
  });

  const readDeps = dependencies();
  const read = await readOwnSubmission(
    request("/api/direct-entry/submissions/" + submissionId), submissionId, "true", readDeps);
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), { ok: true, ...detail });
  assert.equal(read.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(readDeps.calls, [{
    name: "read",
    input: { auth_subject: actor.auth_subject, app_user_id: actor.app_user_id, submission_id: submissionId },
  }]);
});

test("repository kinds map to a sanitized vocabulary without enumeration", async () => {
  for (const [kind, status, code] of [
    ["denied", 403, "SUBMISSION_READ_DENIED"],
    ["not-found", 404, "SUBMISSION_NOT_FOUND"],
    ["invalid", 400, "SUBMISSION_ID_INVALID"],
    ["unavailable", 500, "SUBMISSION_UNAVAILABLE"],
  ]) {
    const readDeps = dependencies({ async readOwnSubmission() { return { ok: false, kind }; } });
    const response = await readOwnSubmission(
      request("/api/direct-entry/submissions/" + submissionId), submissionId, "true", readDeps);
    assert.equal(response.status, status, kind);
    assert.deepEqual(await response.json(), { ok: false, code }, kind);
  }
  for (const [kind, status, code] of [
    ["denied", 403, "SUBMISSION_READ_DENIED"],
    ["not-found", 404, "SUBMISSION_NOT_FOUND"],
    ["invalid", 400, "SUBMISSION_QUERY_INVALID"],
    ["unavailable", 500, "SUBMISSION_UNAVAILABLE"],
  ]) {
    const listDeps = dependencies({ async listOwnSubmissions() { return { ok: false, kind }; } });
    const response = await listOwnSubmissions(
      request("/api/direct-entry/submissions"), "true", listDeps);
    assert.equal(response.status, status, kind);
    assert.deepEqual(await response.json(), { ok: false, code }, kind);
  }
});

test("unexpected repository or session failures never leak raw detail", async () => {
  const originalError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.join(" "));
  try {
    const throwing = dependencies({
      async listOwnSubmissions() { throw new Error("private b1000000 list detail"); },
      async readOwnSubmission() { throw new Error("private b1000000 read detail"); },
    });
    const listed = await listOwnSubmissions(
      request("/api/direct-entry/submissions"), "true", throwing);
    assert.equal(listed.status, 500);
    assert.deepEqual(await listed.json(), { ok: false, code: "SUBMISSION_UNAVAILABLE" });
    const read = await readOwnSubmission(
      request("/api/direct-entry/submissions/" + submissionId), submissionId, "true", throwing);
    assert.equal(read.status, 500);
    assert.deepEqual(await read.json(), { ok: false, code: "SUBMISSION_UNAVAILABLE" });

    const sessionFailure = dependencies();
    sessionFailure.resolveSession = async () => { throw new Error("private session detail"); };
    const failed = await listOwnSubmissions(
      request("/api/direct-entry/submissions"), "true", sessionFailure);
    assert.equal(failed.status, 500);
    assert.equal(sessionFailure.calls.length, 0);
    assert.doesNotMatch(logged.join(" "), /b1000000|private detail/);
  } finally {
    console.error = originalError;
  }
});

test("P0-1 #056: restored duplicate-cccd-preflight route & handler gate flag/UUID/auth, verify readOwnSubmission, and return empty conflicts", async () => {
  const preflightRoute = readFileSync(
    new URL(
      "../../app/api/direct-entry/submissions/[submissionId]/duplicate-cccd-preflight/route.ts",
      import.meta.url,
    ),
    "utf8",
  );
  const gateIdx = preflightRoute.indexOf('process.env.DIRECT_ENTRY_API_ENABLED !== "true"');
  const notFoundIdx = preflightRoute.indexOf('code: "NOT_FOUND"');
  const paramsIdx = preflightRoute.indexOf("await context.params");
  const authIdx = preflightRoute.indexOf("getDirectEntryActor(");
  const repoIdx = preflightRoute.indexOf("createSubmissionReadRepository()");
  const handlerIdx = preflightRoute.indexOf("readOwnSubmissionDuplicateCccdPreflight(");
  assert.ok(gateIdx >= 0 && notFoundIdx > gateIdx);
  assert.ok(paramsIdx > notFoundIdx && authIdx > paramsIdx && repoIdx > paramsIdx && handlerIdx > paramsIdx);
  assert.match(preflightRoute, /import "server-only"/);
  assert.match(preflightRoute, /export const runtime = "nodejs"/);
  assert.match(preflightRoute, /export const dynamic = "force-dynamic"/);
  assert.match(preflightRoute, /export async function GET\(/);
  assert.doesNotMatch(preflightRoute, /\.from\s*\(/);

  const preflightPath = `/api/direct-entry/submissions/${submissionId}/duplicate-cccd-preflight`;

  // Gate disabled -> 404 before session or repo
  const gatedDeps = dependencies();
  const gatedRes = await readOwnSubmissionDuplicateCccdPreflight(
    request(preflightPath),
    submissionId,
    undefined,
    gatedDeps,
  );
  assert.equal(gatedRes.status, 404);
  assert.equal(gatedRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await gatedRes.json(), { ok: false, code: "NOT_FOUND" });
  assert.equal(gatedDeps.sessionCount(), 0);
  assert.equal(gatedDeps.calls.length, 0);

  // Invalid UUID -> 400 SUBMISSION_ID_INVALID before session or repo
  const badIdDeps = dependencies();
  const badIdRes = await readOwnSubmissionDuplicateCccdPreflight(
    request("/api/direct-entry/submissions/not-a-uuid/duplicate-cccd-preflight"),
    "not-a-uuid",
    "true",
    badIdDeps,
  );
  assert.equal(badIdRes.status, 400);
  assert.deepEqual(await badIdRes.json(), { ok: false, code: "SUBMISSION_ID_INVALID" });
  assert.equal(badIdDeps.sessionCount(), 0);
  assert.equal(badIdDeps.calls.length, 0);

  // Unauthenticated / disabled actor -> 401 / 403 before repo
  for (const [session, status, code] of [
    [{ actor: { ok: false, reason: "UNAUTHENTICATED" } }, 401, "UNAUTHENTICATED"],
    [{ actor: { ok: false, reason: "ACTOR_DISABLED" } }, 403, "ACTOR_NOT_AVAILABLE"],
  ]) {
    const authDeps = dependencies();
    authDeps.resolveSession = async () => ({ ...session, response_headers: {} });
    const res = await readOwnSubmissionDuplicateCccdPreflight(
      request(preflightPath),
      submissionId,
      "true",
      authDeps,
    );
    assert.equal(res.status, status);
    assert.deepEqual(await res.json(), { ok: false, code });
    assert.equal(authDeps.calls.length, 0);
  }

  // Repository failure mapping matches submissions/[submissionId]
  for (const [kind, status, code] of [
    ["not-found", 404, "SUBMISSION_NOT_FOUND"],
    ["denied", 403, "SUBMISSION_READ_DENIED"],
    ["invalid", 400, "SUBMISSION_ID_INVALID"],
    ["unavailable", 500, "SUBMISSION_UNAVAILABLE"],
  ]) {
    const originalError = console.error;
    console.error = () => {};
    try {
      const failDeps = dependencies({
        async readOwnSubmission() {
          return { ok: false, kind };
        },
      });
      const res = await readOwnSubmissionDuplicateCccdPreflight(
        request(preflightPath),
        submissionId,
        "true",
        failDeps,
      );
      assert.equal(res.status, status, kind);
      assert.deepEqual(await res.json(), { ok: false, code }, kind);
    } finally {
      console.error = originalError;
    }
  }

  // Non-owner assigned PM read (project_scoped: true) is denied with 404 anti-enumeration
  const pmScopedDeps = dependencies({
    async readOwnSubmission() {
      return {
        ok: true,
        data: {
          ...detail,
          state: "SUBMITTED",
          submitted_at: createdAt,
          allowed_transitions: [],
          project_scoped: true,
        },
      };
    },
  });
  const pmScopedRes = await readOwnSubmissionDuplicateCccdPreflight(
    request(preflightPath),
    submissionId,
    "true",
    pmScopedDeps,
  );
  assert.equal(pmScopedRes.status, 404);
  assert.deepEqual(await pmScopedRes.json(), { ok: false, code: "SUBMISSION_NOT_FOUND" });

  // Happy path returns exact preflight backward-compat payload (including empty-set SHA-256 fingerprint)
  const okDeps = dependencies({
    async readOwnSubmission(input) {
      okDeps.calls.push({ name: "read", input });
      return {
        ok: true,
        data: { ...detail, state: "DRAFT", version: 2, project_scoped: false },
      };
    },
  });
  const okRes = await readOwnSubmissionDuplicateCccdPreflight(
    request(preflightPath),
    submissionId,
    "true",
    okDeps,
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await okRes.json(), {
    ok: true,
    submission_id: submissionId,
    state: "DRAFT",
    version: 2,
    fingerprint: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    conflict_count: 0,
    conflicts: [],
  });
  assert.deepEqual(okDeps.calls, [
    {
      name: "read",
      input: {
        auth_subject: actor.auth_subject,
        app_user_id: actor.app_user_id,
        submission_id: submissionId,
      },
    },
  ]);
});
