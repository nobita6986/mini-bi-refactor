import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  DUPLICATE_CCCD_MESSAGE,
  LOOKUP_UNAVAILABLE_MESSAGE,
  QR_UNREADABLE_MESSAGE,
  SAVE_INDETERMINATE_MESSAGE,
  WORKER_INTAKE_DRAFT_STORAGE_KEY,
  attachWorkerToProject,
  buildWorkerEpisodeLink,
  buildWorkerSearchPayload,
  clearWorkerIntakeDraft,
  createCccdLookupController,
  createEmptyWorkerIntakeDraft,
  createWorkerProfile,
  decodeCccdQrText,
  extractCccdDigits,
  getWorkerProfileById,
  hasUnsavedWorkerIntakeDraft,
  loadWorkerIntakeDraft,
  lookupWorkerProfileByCccd,
  normalizeCccd12,
  resolveStep1SearchAction,
  resolveStepIdempotencyKey,
  saveWorkerIntakeDraft,
  searchWorkerProfiles,
  updateWorkerProfileIntake,
} from "./worker-intake-client.ts";

const WORKER_ID = "11111111-1111-4111-8111-111111111111";
const ENTRY_ID = "22222222-2222-4222-8222-222222222222";
const SUB_ID = "33333333-3333-4333-8333-333333333333";
const RECRUITER_ID = "44444444-4444-4444-8444-444444444444";

function sampleProfile(overrides = {}) {
  return {
    worker_id: WORKER_ID,
    worker_code: "NLD-0000123",
    identity_status: "VERIFIED",
    display_name: "Nguyễn Văn A",
    date_of_birth: "1995-05-15",
    gender: "MALE",
    phone: "0912345678",
    address: "Hà Nội",
    national_id_kind: "CCCD_12",
    national_id: "001234567890",
    national_id_masked: "001******890",
    cccd_ref: "CCCD#abcd1234",
    national_id_issued_at: "2021-05-10",
    national_id_issued_place: "Bộ Công An",
    version: 1,
    cccd_locked: false,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    allowed_actions: {
      can_intake_edit: true,
      can_privileged_edit: false,
      can_privileged_edit_cccd: false,
      can_attach_project: true,
    },
    episode_count: 0,
    active_episodes: [],
    ...overrides,
  };
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

test("AT-01: CCCD normalization preserves leading zero as text and QR parser handles valid/invalid payloads", () => {
  assert.equal(extractCccdDigits("0012 3456-7890"), "001234567890");
  assert.equal(normalizeCccd12("001234567890"), "001234567890");
  assert.equal(normalizeCccd12("000000000000"), null);
  assert.equal(normalizeCccd12("12345678901"), null);

  const validQr = decodeCccdQrText(
    "001234567890||Nguyễn Văn A|15051995|Nam|123 Đường Láng, Hà Nội|10052021",
    { referenceDateIso: "2026-12-05" },
  );
  assert.equal(validQr.ok, true);
  if (validQr.ok) {
    assert.equal(validQr.data.national_id, "001234567890");
    assert.equal(validQr.data.display_name, "Nguyễn Văn A");
    assert.equal(validQr.data.date_of_birth_iso, "1995-05-15");
    assert.equal(validQr.data.gender, "MALE");
  }

  const badQr = decodeCccdQrText("blurry-garbage-qr");
  assert.equal(badQr.ok, false);
  if (!badQr.ok) {
    assert.equal(badQr.message, QR_UNREADABLE_MESSAGE);
  }
});

test("Unified Step-1 search router: exact 12-digit CCCD -> cccd_lookup; all-zero -> invalid_cccd; name/code/CMND -> profile_search", () => {
  assert.deepEqual(resolveStep1SearchAction(""), { kind: "empty" });
  assert.deepEqual(resolveStep1SearchAction("   "), { kind: "empty" });

  // Exact 12-digit CCCD (leading zero preserved, formatted spaces/dots/dashes allowed)
  assert.deepEqual(resolveStep1SearchAction("001234567890"), {
    kind: "cccd_lookup",
    nationalId: "001234567890",
  });
  assert.deepEqual(resolveStep1SearchAction("  0012 3456-7890 "), {
    kind: "cccd_lookup",
    nationalId: "001234567890",
  });

  // All-zero placeholder rejected cleanly
  const allZero = resolveStep1SearchAction("000000000000");
  assert.equal(allZero.kind, "invalid_cccd");

  // Vietnamese name (accented / unaccented / mixed case / extra spaces), NLD-, hrp-, 9-digit CMND, partial digits
  assert.deepEqual(resolveStep1SearchAction("  Nguyen   Van A "), {
    kind: "profile_search",
    rawText: "Nguyen   Van A",
  });
  assert.deepEqual(resolveStep1SearchAction("Nguyễn Văn A"), {
    kind: "profile_search",
    rawText: "Nguyễn Văn A",
  });
  assert.deepEqual(resolveStep1SearchAction("NLD-0000123"), {
    kind: "profile_search",
    rawText: "NLD-0000123",
  });
  assert.deepEqual(resolveStep1SearchAction("hrp-2026-000123"), {
    kind: "profile_search",
    rawText: "hrp-2026-000123",
  });
  assert.deepEqual(resolveStep1SearchAction("123456789"), {
    kind: "profile_search",
    rawText: "123456789",
  });
  assert.deepEqual(resolveStep1SearchAction("00123456789"), {
    kind: "profile_search",
    rawText: "00123456789",
  });
});

test("AT-06: createCccdLookupController guards slow A -> fast B race via AbortController, querySeq, and echo CCCD", async () => {
  const seenUrls = [];
  let releaseA;
  const gateA = new Promise((resolve) => {
    releaseA = resolve;
  });
  let abortedA = false;

  const mockFetch = async (url, init = {}) => {
    seenUrls.push(String(url));
    const body = JSON.parse(String(init.body));
    // Never pass CCCD in URL/query string
    assert.equal(String(url).includes(body.national_id), false);

    if (body.national_id === "001234567890") {
      init.signal?.addEventListener("abort", () => {
        abortedA = true;
      });
      await gateA;
      return Response.json({
        ok: true,
        status: "EXISTING_PROFILE",
        cccd_ref: "CCCD#aaaaaaaa",
        national_id: "001234567890",
        national_id_masked: "001******890",
        profile: sampleProfile({ national_id: "001234567890", national_id_masked: "001******890" }),
        reconciliation: null,
      });
    }

    return Response.json({
      ok: true,
      status: "NOT_FOUND",
      cccd_ref: "CCCD#bbbbbbbb",
      national_id: "079095008811",
      national_id_masked: "079******811",
      profile: null,
      reconciliation: null,
    });
  };

  const controller = createCccdLookupController({ fetchImpl: mockFetch });
  const pendingA = controller.lookup("001234567890");
  const pendingB = controller.lookup("079095008811");

  const resultB = await pendingB;
  assert.equal(abortedA, true, "Starting lookup B must abort in-flight lookup A");
  assert.equal(resultB.kind, "matched");
  if (resultB.kind === "matched") {
    assert.equal(resultB.normalizedCccd, "079095008811");
    assert.equal(resultB.data.status, "NOT_FOUND");
  }

  releaseA();
  const resultA = await pendingA;
  assert.equal(resultA.kind, "stale", "Late response A must be discarded as stale");

  // Echo mismatch guard (even if server responded out-of-band with wrong CCCD)
  const mismatchController = createCccdLookupController({
    fetchImpl: async () =>
      Response.json({
        ok: true,
        status: "NOT_FOUND",
        cccd_ref: "CCCD#wrong",
        national_id: "999999999999",
        national_id_masked: "999******999",
        profile: null,
        reconciliation: null,
      }),
  });
  const mismatched = await mismatchController.lookup("001234567890");
  assert.equal(mismatched.kind, "stale");
  assert.equal(seenUrls.every((u) => u === "/api/direct-entry/worker-profiles/lookup"), true);
});

test("AT-05 & AT-07: lookup classifies NEEDS_RECONCILIATION, 5xx, network drop, and 401 without faking NOT_FOUND", async () => {
  const recon = await lookupWorkerProfileByCccd({
    nationalId: "001234567890",
    fetchImpl: async () =>
      Response.json({
        ok: true,
        status: "NEEDS_RECONCILIATION",
        cccd_ref: "CCCD#11112222",
        national_id: "001234567890",
        national_id_masked: "001******890",
        profile: null,
        reconciliation: {
          reason: "HOLD_OPEN",
          hold_id: WORKER_ID,
          hold_reason: "DUPLICATE_LEGACY",
          unmapped_entry_count: 2,
        },
      }),
  });
  assert.equal(recon.ok, true);
  if (recon.ok) {
    assert.equal(recon.data.status, "NEEDS_RECONCILIATION");
    assert.equal(recon.data.reconciliation?.unmapped_entry_count, 2);
  }

  const serverErr = await lookupWorkerProfileByCccd({
    nationalId: "001234567890",
    fetchImpl: async () => Response.json({ ok: false, code: "WORKER_IDENTITY_SERVICE_UNAVAILABLE" }, { status: 503 }),
  });
  assert.equal(serverErr.ok, false);
  if (!serverErr.ok) {
    assert.equal(serverErr.error.kind, "LOOKUP_UNAVAILABLE");
    assert.equal(serverErr.error.message, LOOKUP_UNAVAILABLE_MESSAGE);
    assert.equal(serverErr.error.retryable, true);
  }

  const netErr = await lookupWorkerProfileByCccd({
    nationalId: "001234567890",
    fetchImpl: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  assert.equal(netErr.ok, false);
  if (!netErr.ok) {
    assert.equal(netErr.error.kind, "LOOKUP_UNAVAILABLE");
    assert.equal(netErr.error.message, LOOKUP_UNAVAILABLE_MESSAGE);
  }

  const expired = await lookupWorkerProfileByCccd({
    nationalId: "001234567890",
    fetchImpl: async () => Response.json({ ok: false, code: "UNAUTHENTICATED" }, { status: 401 }),
  });
  assert.equal(expired.ok, false);
  if (!expired.ok) {
    assert.equal(expired.error.kind, "SESSION_EXPIRED");
    assert.equal(expired.error.requiresReauth, true);
    assert.match(expired.error.message, /Chưa kiểm tra được CCCD/);
  }
});

test("AT-02, AT-04, AT-11, AT-12..14: Step 1 create, concurrent collision, intake edit OCC/immutable CCCD, and Step 2 separate idempotency", async () => {
  // Independent Step 1 & Step 2 idempotency keys
  const payload1 = { national_id: "001234567890", display_name: "Nguyễn Văn A" };
  const s1a = resolveStepIdempotencyKey({
    prefix: "step1",
    currentKey: null,
    currentDigest: null,
    nextPayload: payload1,
    uuidFactory: () => "uuid-step1",
  });
  const s1b = resolveStepIdempotencyKey({
    prefix: "step1",
    currentKey: s1a.key,
    currentDigest: s1a.digest,
    nextPayload: { display_name: "Nguyễn Văn A", national_id: "001234567890" },
    uuidFactory: () => "uuid-step1-new",
  });
  assert.equal(s1a.key, "step1-uuid-step1");
  assert.equal(s1b.reused, true);
  assert.equal(s1b.key, s1a.key, "Identical payload reuses the exact same Step 1 Idempotency-Key");

  const s1Changed = resolveStepIdempotencyKey({
    prefix: "step1",
    currentKey: s1a.key,
    currentDigest: s1a.digest,
    nextPayload: { national_id: "001234567890", display_name: "Nguyễn Văn B" },
    uuidFactory: () => "uuid-step1-changed",
  });
  assert.equal(s1Changed.reused, false);
  assert.equal(s1Changed.key, "step1-uuid-step1-changed");

  const s2 = resolveStepIdempotencyKey({
    prefix: "step2",
    currentKey: null,
    currentDigest: null,
    nextPayload: { worker_id: WORKER_ID, project_id: "PRJ_A", first_work_date: "2026-12-06" },
    uuidFactory: () => "uuid-step2",
  });
  assert.notEqual(s2.key, s1a.key);

  // Concurrent create collision via 200 EXISTING_PROFILE
  const collision200 = await createWorkerProfile({
    payload: {
      national_id: "001234567890",
      display_name: "Người Gõ Sau",
      date_of_birth: null,
      gender: null,
      phone: null,
      address: null,
      national_id_issued_at: null,
      national_id_issued_place: null,
    },
    idempotencyKey: s1a.key,
    fetchImpl: async (_url, init) => {
      assert.equal(init?.headers?.["Idempotency-Key"], s1a.key);
      return Response.json({
        ok: true,
        outcome: "EXISTING_PROFILE",
        created: false,
        replayed: false,
        profile: sampleProfile(),
      });
    },
  });
  assert.equal(collision200.ok, true);
  if (collision200.ok) {
    assert.equal(collision200.kind, "existing_profile");
    assert.equal(collision200.data.profile.worker_code, "NLD-0000123");
  }

  // Concurrent create collision via 409 WORKER_IDENTITY_DUPLICATE_CCCD
  const collision409 = await createWorkerProfile({
    payload: {
      national_id: "001234567890",
      display_name: "Người Gõ Sau",
      date_of_birth: null,
      gender: null,
      phone: null,
      address: null,
      national_id_issued_at: null,
      national_id_issued_place: null,
    },
    idempotencyKey: s1a.key,
    fetchImpl: async () =>
      Response.json({ ok: false, code: "WORKER_IDENTITY_DUPLICATE_CCCD" }, { status: 409 }),
  });
  assert.equal(collision409.ok, false);
  if (!collision409.ok) {
    assert.equal(collision409.error.kind, "DUPLICATE_CCCD");
    assert.equal(collision409.error.message, DUPLICATE_CCCD_MESSAGE);
  }

  // Intake edit 403 WORKER_CCCD_IMMUTABLE_IN_INTAKE & 409 VERSION_CONFLICT
  const immutableRes = await updateWorkerProfileIntake({
    workerId: WORKER_ID,
    expectedVersion: 1,
    patch: { national_id: "079095008811" },
    idempotencyKey: "edit-1",
    fetchImpl: async () =>
      Response.json({ ok: false, code: "WORKER_CCCD_IMMUTABLE_IN_INTAKE" }, { status: 403 }),
  });
  assert.equal(immutableRes.ok, false);
  if (!immutableRes.ok) {
    assert.equal(immutableRes.error.kind, "FORBIDDEN");
    assert.equal(immutableRes.error.code, "WORKER_CCCD_IMMUTABLE_IN_INTAKE");
  }

  const versionConflict = await updateWorkerProfileIntake({
    workerId: WORKER_ID,
    expectedVersion: 1,
    patch: { phone: "0988888888" },
    idempotencyKey: "edit-2",
    fetchImpl: async () =>
      Response.json({ ok: false, code: "VERSION_CONFLICT" }, { status: 409 }),
  });
  assert.equal(versionConflict.ok, false);
  if (!versionConflict.ok) {
    assert.equal(versionConflict.error.kind, "VERSION_CONFLICT");
  }

  // Step 2 attach: network drop -> SAVE_INDETERMINATE, then replay -> 200 PENDING transfer
  const attachDrop = await attachWorkerToProject({
    workerId: WORKER_ID,
    idempotencyKey: s2.key,
    payload: {
      project_id: "PRJ_B",
      first_work_date: "2026-12-06",
      recruiter_id: RECRUITER_ID,
      labor_type: "TEMPORARY",
      provider_type: "hrp",
      employment_status: "ON",
      submission_state: "SUBMITTED",
    },
    fetchImpl: async () => {
      throw new Error("connection reset");
    },
  });
  assert.equal(attachDrop.ok, false);
  if (!attachDrop.ok) {
    assert.equal(attachDrop.error.kind, "SAVE_INDETERMINATE");
    assert.equal(attachDrop.error.message, SAVE_INDETERMINATE_MESSAGE);
    assert.equal(attachDrop.error.retryable, true);
  }

  const attachReplay = await attachWorkerToProject({
    workerId: WORKER_ID,
    idempotencyKey: s2.key,
    payload: {
      project_id: "PRJ_B",
      first_work_date: "2026-12-06",
      recruiter_id: RECRUITER_ID,
      labor_type: "TEMPORARY",
      provider_type: "hrp",
      employment_status: "ON",
      submission_state: "SUBMITTED",
    },
    fetchImpl: async (_url, init) => {
      assert.equal(init?.headers?.["Idempotency-Key"], s2.key);
      return Response.json({
        ok: true,
        outcome: "CREATED",
        created: true,
        replayed: true,
        worker_id: WORKER_ID,
        worker_code: "NLD-0000123",
        entry_id: ENTRY_ID,
        employee_code: "hrp-2026-000123",
        submission_id: SUB_ID,
        submission_state: "SUBMITTED",
        project_id: "PRJ_B",
        first_work_date: "2026-12-06",
        visible: true,
        intake_confirmation_status: "PENDING",
        intake_confirmed_at: null,
        transfer_source_entry_id: WORKER_ID,
        conflicting_episode: {
          entry_id: WORKER_ID,
          project_id: "PRJ_A",
          project_name: "Dự án A",
        },
        reconciliation_hold_id: null,
      });
    },
  });
  assert.equal(attachReplay.ok, true);
  if (attachReplay.ok) {
    assert.equal(attachReplay.kind, "attached");
    assert.equal(attachReplay.data.replayed, true);
    assert.equal(attachReplay.data.intake_confirmation_status, "PENDING");
    assert.equal(attachReplay.data.conflicting_episode?.project_name, "Dự án A");
  }

  // AT-09: EXISTING_EPISODE
  const dupEpisode = await attachWorkerToProject({
    workerId: WORKER_ID,
    idempotencyKey: "step2-dup",
    payload: {
      project_id: "PRJ_B",
      first_work_date: "2026-12-06",
      recruiter_id: RECRUITER_ID,
      labor_type: "TEMPORARY",
      submission_state: "DRAFT",
    },
    fetchImpl: async () =>
      Response.json({
        ok: true,
        outcome: "EXISTING_EPISODE",
        created: false,
        replayed: false,
        worker_id: WORKER_ID,
        worker_code: "NLD-0000123",
        entry_id: ENTRY_ID,
        employee_code: "hrp-2026-000123",
        submission_id: SUB_ID,
        submission_state: "SUBMITTED",
        project_id: "PRJ_B",
        first_work_date: "2026-12-06",
        visible: true,
      }),
  });
  assert.equal(dupEpisode.ok, true);
  if (dupEpisode.ok) {
    assert.equal(dupEpisode.kind, "existing_episode");
    assert.equal(dupEpisode.data.visible, true);
    assert.equal(dupEpisode.data.entry_id, ENTRY_ID);
  }
});

test("AT-08: searchWorkerProfiles classifies CCCD/code/name and getWorkerProfileById projects detail", async () => {
  assert.deepEqual(buildWorkerSearchPayload({ rawText: "001234567890" }), {
    national_id: "001234567890",
    page_size: 20,
    offset: 0,
  });
  assert.deepEqual(buildWorkerSearchPayload({ rawText: "NLD-0000123" }), {
    code: "NLD-0000123",
    page_size: 20,
    offset: 0,
  });
  assert.deepEqual(buildWorkerSearchPayload({ rawText: "hrp-2026-000123" }), {
    code: "hrp-2026-000123",
    page_size: 20,
    offset: 0,
  });
  assert.deepEqual(buildWorkerSearchPayload({ rawText: "Nguyễn Văn A" }), {
    query: "Nguyễn Văn A",
    page_size: 20,
    offset: 0,
  });

  const searchRes = await searchWorkerProfiles({
    rawText: "Nguyễn Văn A",
    fetchImpl: async () =>
      Response.json({
        ok: true,
        items: [
          {
            worker_id: WORKER_ID,
            worker_code: "NLD-0000123",
            identity_status: "VERIFIED",
            display_name: "Nguyễn Văn A",
            date_of_birth: "1995-05-15",
            gender: "MALE",
            phone: "0912345678",
            address: "Hà Nội",
            national_id_kind: "CCCD_12",
            national_id_masked: "001******890",
            national_id: "001234567890",
            cccd_ref: "CCCD#abcd1234",
            version: 1,
            cccd_locked: false,
            episode_count: 0,
            matched_via: "NAME",
            matched_entry_id: null,
            created_at: "2026-12-01T00:00:00Z",
            updated_at: "2026-12-01T00:00:00Z",
          },
        ],
        total: 1,
        page_size: 20,
        offset: 0,
      }),
  });
  assert.equal(searchRes.ok, true);
  if (searchRes.ok) {
    assert.equal(searchRes.data.items.length, 1);
    assert.equal(searchRes.data.items[0].episode_count, 0);
  }

  const detailRes = await getWorkerProfileById({
    workerId: WORKER_ID,
    fetchImpl: async (url) => {
      assert.equal(String(url), `/api/direct-entry/worker-profiles/${WORKER_ID}`);
      const base = sampleProfile();
      const { active_episodes: _ignored, ...rest } = base;
      void _ignored;
      return Response.json({
        ok: true,
        profile: {
          ...rest,
          requested_worker_id: WORKER_ID,
          merged_from_worker_id: null,
          episodes: [],
          revisions: null,
        },
      });
    },
  });
  assert.equal(detailRes.ok, true);
  if (detailRes.ok) {
    assert.equal(detailRes.profile.worker_code, "NLD-0000123");
  }
});

test("AT-12..14: tab-scoped sessionStorage draft preserves Step 1/2 fields, NLD- profile, and idempotency keys", () => {
  const storage = createMemoryStorage();
  const draft = createEmptyWorkerIntakeDraft("2026-12-06", { projectId: "PRJ_A" });
  assert.equal(hasUnsavedWorkerIntakeDraft(draft), false);

  const dirty = {
    ...draft,
    step: 2,
    cccdInput: "001234567890",
    step1IdempotencyKey: "step1-keep",
    step1PayloadDigest: "digest-1",
    selectedProfile: sampleProfile(),
    step2Form: {
      ...draft.step2Form,
      project_id: "PRJ_A",
      provider_type: "hrp",
      recruiter_id: RECRUITER_ID,
    },
    step2IdempotencyKey: "step2-keep",
    step2PayloadDigest: "digest-2",
    step2Indeterminate: true,
    step2TargetSubmissionState: "SUBMITTED",
  };
  assert.equal(hasUnsavedWorkerIntakeDraft(dirty), true);
  assert.equal(saveWorkerIntakeDraft(dirty, storage), true);
  assert.ok(storage.getItem(WORKER_INTAKE_DRAFT_STORAGE_KEY));

  const restored = loadWorkerIntakeDraft("2026-12-06", storage);
  assert.ok(restored);
  assert.equal(restored.step, 2);
  assert.equal(restored.cccdInput, "001234567890");
  assert.equal(restored.selectedProfile?.worker_code, "NLD-0000123");
  assert.equal(restored.step1IdempotencyKey, "step1-keep");
  assert.equal(restored.step2IdempotencyKey, "step2-keep");
  assert.equal(restored.step2Indeterminate, true);
  assert.equal(restored.step2TargetSubmissionState, "SUBMITTED");

  clearWorkerIntakeDraft(storage);
  assert.equal(loadWorkerIntakeDraft("2026-12-06", storage), null);
});

test("Privacy & link guards: no raw CCCD in episode URLs and zero console logs in client module", () => {
  const link = buildWorkerEpisodeLink({ projectId: "PRJ_B", entryId: ENTRY_ID, scope: "recruited" });
  assert.equal(link, `/direct-entry/workers?scope=recruited&project_id=PRJ_B&entry_id=${ENTRY_ID}`);
  const src = readFileSync(new URL("./worker-intake-client.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /console\.(?:log|warn|error|info)\(/);
});
