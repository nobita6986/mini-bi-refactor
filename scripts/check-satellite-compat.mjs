#!/usr/bin/env node
/**
 * Mobile Satellite API Compatibility CI Guardrail.
 *
 * Verifies that `mini-bi-refactor` preserves every route, HTTP method, proxy host-routing rule,
 * and backward-compatibility invariant relied upon by the 4 published satellite mobile apps:
 *   - mini-bi-android (HRP BI Android)
 *   - mini-bi-ios (HRP BI iOS)
 *   - vieclammienbac-android (Viec lam HRPartner Android)
 *   - vieclammienbac-ios (Viec lam HRPartner iOS)
 *
 * Run: pnpm satellite:check
 * Pure static + zero-DB executable contract checks (< 2s).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  BI_PARTNER_LOGIN_MOVED_MESSAGE,
  createAuthLoginResponse,
} from "../src/lib/auth/auth-session-core.ts";
import { WORKER_OPERATIONS_TAB_IDS } from "../src/lib/auth/direct-entry-v2.ts";
import { parseListCareCyclesQuery } from "../src/lib/crm/crm-contract.ts";
import { projectChangeRequestItem } from "../src/lib/direct-entry/change-request-contract.ts";
import { projectPrivilegedEditRequest } from "../src/lib/direct-entry/privileged-edit-api.ts";
import { readOwnSubmissionDuplicateCccdPreflight } from "../src/lib/direct-entry/submission-read-api.ts";
import { projectEntry } from "../src/lib/direct-entry/write-api.ts";
import {
  parsePartnerProfilePatchBody,
  projectPartnerProfile,
} from "../src/lib/partner/contract.ts";
import { resolvePortalProxyDecision } from "../src/lib/portal/host.ts";
import { handleRecruitmentPostContext } from "../src/lib/recruitment-posts/api.ts";
import { parseListSalaryAdvanceRequestsQuery } from "../src/lib/salary-advance/salary-advance-contract.ts";
import { listPendingWorkReportReviews } from "../src/lib/work-reports/review-api.ts";
import { normalizeWorkerAttendanceTimestampIso } from "../src/lib/worker-attendance/repository.ts";

const VALID_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const VALID_HOST_SCOPES = new Set(["bi", "portal", "both"]);
const EXPORTED_METHOD_RE =
  /export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g;
const REEXPORT_BLOCK_RE = /export\s*\{([^}]+)\}/g;

const SAMPLE_UUID = "11111111-1111-4111-8111-111111111111";
const SAMPLE_UUID_2 = "22222222-2222-4222-8222-222222222222";
const SAMPLE_UUID_3 = "33333333-3333-4333-8333-333333333333";
const SAMPLE_SLUG = "cong-nhan-dien-tu-bac-ninh";
const SHA256_LOWER_HEX_RE = /^[0-9a-f]{64}$/;

const EXPECTED_LEGACY_RECRUITMENT_CONTEXT_KEYS = Object.freeze([
  "can_create",
  "filter_projects",
  "industrial_parks",
  "labor_types",
  "managed_projects",
  "provinces",
]);

const EXPECTED_ALLOWED_WORKER_TABS = Object.freeze([
  "uploader",
  "recruited",
  "managed",
  "team",
  "all",
]);

export function extractExportedRouteMethods(source) {
  const methods = new Set();
  for (const match of source.matchAll(EXPORTED_METHOD_RE)) {
    methods.add(match[1]);
  }
  for (const match of source.matchAll(REEXPORT_BLOCK_RE)) {
    for (const part of match[1].split(",")) {
      const exported = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (exported && VALID_METHODS.has(exported)) {
        methods.add(exported);
      }
    }
  }
  return methods;
}

export function materializeSamplePath(templatePath) {
  return templatePath.replace(/\{([^}]+)\}/g, (_whole, name) =>
    String(name).toLowerCase().includes("slug") ? SAMPLE_SLUG : SAMPLE_UUID,
  );
}

export function validateManifestAndRoutes({ repoRoot, manifest }) {
  const failures = [];
  if (!manifest || typeof manifest !== "object" || !Array.isArray(manifest.enforced_endpoints)) {
    return ["Manifest missing enforced_endpoints array."];
  }
  if (manifest.enforced_endpoints.length === 0) {
    return ["Manifest enforced_endpoints is empty."];
  }

  const seen = new Set();
  const routeCache = new Map();

  for (const entry of manifest.enforced_endpoints) {
    const label = `${entry?.method ?? "?"} ${entry?.path ?? "?"}`;
    if (!VALID_METHODS.has(entry?.method)) {
      failures.push(`[manifest] Invalid HTTP method on ${label}`);
      continue;
    }
    if (typeof entry?.path !== "string" || !entry.path.startsWith("/api/")) {
      failures.push(`[manifest] Invalid API path on ${label}`);
      continue;
    }
    if (!VALID_HOST_SCOPES.has(entry?.host_scope)) {
      failures.push(`[manifest] Invalid host_scope "${entry?.host_scope}" on ${label}`);
      continue;
    }
    const dedupKey = `${entry.method} ${entry.path}`;
    if (seen.has(dedupKey)) {
      failures.push(`[manifest] Duplicate enforced endpoint: ${dedupKey}`);
      continue;
    }
    seen.add(dedupKey);

    if (typeof entry.be_route_file !== "string" || !entry.be_route_file.endsWith("/route.ts")) {
      failures.push(`[route] Missing be_route_file for ${label}`);
      continue;
    }

    const fullPath = path.resolve(repoRoot, entry.be_route_file);
    if (!existsSync(fullPath)) {
      failures.push(`[route] Deleted or missing route file "${entry.be_route_file}" required by ${label}`);
      continue;
    }

    let exportedMethods = routeCache.get(fullPath);
    if (!exportedMethods) {
      exportedMethods = extractExportedRouteMethods(readFileSync(fullPath, "utf8"));
      routeCache.set(fullPath, exportedMethods);
    }
    if (!exportedMethods.has(entry.method)) {
      failures.push(
        `[method] "${entry.be_route_file}" does not export ${entry.method} (found: ${[...exportedMethods].sort().join(", ") || "none"}) for ${label}`,
      );
    }
  }

  return failures;
}

export function validateProxyHostRouting(manifest) {
  const failures = [];
  const baseOptions = {
    preview: undefined,
    canonicalHost: "hrpartner.vn",
    redirectHosts: "vieclammienbac.com.vn",
    biHosts: "bi.hrpartner.vn,bi.hrpvietnam.vn",
    workerPortalEnabled: true,
    partnerPortalEnabled: true,
  };

  for (const entry of manifest.enforced_endpoints) {
    const samplePath = materializeSamplePath(entry.path);
    const label = `${entry.method} ${entry.path}`;

    if (entry.host_scope === "portal" || entry.host_scope === "both") {
      const decision = resolvePortalProxyDecision({
        ...baseOptions,
        host: "hrpartner.vn",
        path: samplePath,
        method: entry.method,
      });
      if (decision.kind === "deny") {
        failures.push(
          `[proxy] Portal host hrpartner.vn DENIED (${decision.status}) ${label} (sample=${samplePath})`,
        );
      }
    }

    if (entry.host_scope === "bi" || entry.host_scope === "both") {
      const decision = resolvePortalProxyDecision({
        ...baseOptions,
        host: "bi.hrpartner.vn",
        path: samplePath,
        method: entry.method,
      });
      if (decision.kind !== "staff") {
        failures.push(
          `[proxy] BI host bi.hrpartner.vn returned "${decision.kind}" instead of "staff" for ${label} (sample=${samplePath})`,
        );
      }
    }

    // Verify intentional BI-host isolation for portal-only APIs
    if (entry.host_scope === "portal") {
      const biDecision = resolvePortalProxyDecision({
        ...baseOptions,
        host: "bi.hrpartner.vn",
        path: samplePath,
        method: entry.method,
      });
      if (biDecision.kind !== "deny") {
        failures.push(
          `[proxy] Portal-only route ${label} unexpectedly allowed (${biDecision.kind}) on BI host bi.hrpartner.vn`,
        );
      }
    }
  }

  return failures;
}

export async function runBackwardCompatInvariants() {
  const failures = [];
  const check = async (id, fn) => {
    try {
      await fn();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      failures.push(`[invariant:${id}] ${detail}`);
    }
  };

  // INV-P0-1: duplicate-cccd-preflight restored compat handler (mini-bi-android vc53/54/60)
  await check("INV-P0-1-PREFLIGHT", async () => {
    const res = await readOwnSubmissionDuplicateCccdPreflight(
      new Request(`https://bi.hrpartner.vn/api/direct-entry/submissions/${SAMPLE_UUID}/duplicate-cccd-preflight`),
      SAMPLE_UUID,
      "true",
      {
        resolveSession: async () => ({
          actor: {
            ok: true,
            actor: {
              auth_subject: SAMPLE_UUID_2,
              app_user_id: SAMPLE_UUID_3,
              display_name: "Compat Guard",
              enabled: true,
              capabilities: ["entry_own"],
              scopes: [],
              allowed_worker_tabs: ["uploader"],
              partner_account: null,
              worker_account: null,
            },
          },
        }),
        repository: {
          readOwnSubmission: async () => ({
            ok: true,
            data: {
              submission_id: SAMPLE_UUID,
              state: "DRAFT",
              version: 3,
              project_scoped: false,
              entries: [],
              created_at: "2026-12-13T00:00:00.000Z",
              updated_at: "2026-12-13T00:00:00.000Z",
              submitted_at: null,
              allowed_transitions: ["SUBMITTED"],
            },
          }),
        },
      },
    );
    if (res.status !== 200) throw new Error(`Expected HTTP 200, got ${res.status}`);
    const body = await res.json();
    if (body.ok !== true || body.submission_id !== SAMPLE_UUID || body.version !== 3) {
      throw new Error(`Unexpected preflight envelope: ${JSON.stringify(body)}`);
    }
    if (typeof body.fingerprint !== "string" || !SHA256_LOWER_HEX_RE.test(body.fingerprint)) {
      throw new Error(`Invalid 64-hex lowercase fingerprint: ${JSON.stringify(body.fingerprint)}`);
    }
    if (body.conflict_count !== 0 || !Array.isArray(body.conflicts) || body.conflicts.length !== 0) {
      throw new Error(`Expected zero conflicts, got ${JSON.stringify(body)}`);
    }
  });

  // INV-P0-2: privileged-edit tolerates leave_reason: null on ON/UNCONFIRMED (mini-bi-ios b190..b196)
  await check("INV-P0-2-LEAVE-REASON-NULL", () => {
    for (const status of ["ON", "UNCONFIRMED"]) {
      const projected = projectPrivilegedEditRequest({
        expected_entry_version: 4,
        patch: {
          employment_status: {
            status,
            effective_date: "2026-12-01",
            leave_reason: null,
          },
        },
      });
      if (!projected) {
        throw new Error(`Rejected leave_reason: null for status=${status}`);
      }
      const emp = projected.patch.employment_status;
      if (!emp || typeof emp !== "object" || Object.hasOwn(emp, "leave_reason")) {
        throw new Error(`leave_reason key was not stripped before RPC for status=${status}`);
      }
    }
  });

  // INV-P0-3: salary-advance requests tolerates literal 'ALL' filters (mini-bi-ios b190..b196)
  await check("INV-P0-3-SALARY-ADVANCE-ALL", () => {
    const url = new URL(
      "https://bi.hrpartner.vn/api/salary-advance/requests?queue=PM&project_id=ALL&request_state=ALL&evidence_review_state=ALL&page_size=20&include_badge=1",
    );
    const parsed = parseListSalaryAdvanceRequestsQuery(url);
    if (!parsed.ok) {
      throw new Error(`Rejected 'ALL' query filters with code=${parsed.code}`);
    }
    if (
      parsed.value.project_id !== null ||
      parsed.value.request_state !== null ||
      parsed.value.evidence_review_state !== null
    ) {
      throw new Error(`Expected null filters for 'ALL', got ${JSON.stringify(parsed.value)}`);
    }
  });

  // INV-P0-4: GET /api/recruitment-posts/context exact 6 legacy keys by default, actor_phone opt-in
  await check("INV-P0-4-RECRUITMENT-CONTEXT-OPT-IN", async () => {
    const deps = {
      resolveSession: async () => ({
        actor: {
          ok: true,
          actor: {
            auth_subject: SAMPLE_UUID,
            app_user_id: SAMPLE_UUID_2,
            display_name: "Compat Guard",
            enabled: true,
            capabilities: ["entry_own"],
            scopes: [],
            allowed_worker_tabs: ["uploader"],
          },
        },
      }),
      repository: {
        getContext: async () => ({
          ok: true,
          data: {
            can_create: true,
            actor_phone: "0912345678",
            managed_projects: [],
            filter_projects: [],
            provinces: [],
            industrial_parks: [],
            labor_types: [],
          },
        }),
      },
    };

    const defaultRes = await handleRecruitmentPostContext(
      new Request("https://bi.hrpartner.vn/api/recruitment-posts/context"),
      "true",
      deps,
    );
    if (defaultRes.status !== 200) {
      throw new Error(`Default context returned HTTP ${defaultRes.status}`);
    }
    const defaultBody = await defaultRes.json();
    const defaultKeys = Object.keys(defaultBody.data ?? {}).sort();
    if (JSON.stringify(defaultKeys) !== JSON.stringify([...EXPECTED_LEGACY_RECRUITMENT_CONTEXT_KEYS])) {
      throw new Error(
        `Default /api/recruitment-posts/context keys drifted! Expected ${JSON.stringify(EXPECTED_LEGACY_RECRUITMENT_CONTEXT_KEYS)}, got ${JSON.stringify(defaultKeys)}. This breaks requireExactKeys() on all 7 published mini-bi mobile builds!`,
      );
    }

    const optInRes = await handleRecruitmentPostContext(
      new Request("https://bi.hrpartner.vn/api/recruitment-posts/context?include_actor_phone=true"),
      "true",
      deps,
    );
    if (optInRes.status !== 200) {
      throw new Error(`Opt-in context returned HTTP ${optInRes.status}`);
    }
    const optInBody = await optInRes.json();
    if (optInBody.data?.actor_phone !== "0912345678") {
      throw new Error(`Expected actor_phone when ?include_actor_phone=true, got ${JSON.stringify(optInBody.data)}`);
    }
  });

  // INV-TABS-CLOSED: allowed_worker_tabs closed set (fail-closed on all 7 published mini-bi builds)
  await check("INV-TABS-CLOSED", () => {
    const actual = [...WORKER_OPERATIONS_TAB_IDS];
    if (JSON.stringify(actual) !== JSON.stringify([...EXPECTED_ALLOWED_WORKER_TABS])) {
      throw new Error(
        `WORKER_OPERATIONS_TAB_IDS changed (${JSON.stringify(actual)} vs ${JSON.stringify(EXPECTED_ALLOWED_WORKER_TABS)}). Adding unknown tab keys causes published mini-bi Android/iOS builds to fail-closed to [].`,
      );
    }
  });

  // INV-LOGIN-MODE: omitted login_mode on BI defaults to hrp; partner login on BI returns 403 + Vietnamese guidance
  await check("INV-LOGIN-MODE", async () => {
    let signedInEmail = null;
    const omittedModeRes = await createAuthLoginResponse(
      new Request("https://bi.hrpartner.vn/api/auth/login", {
        method: "POST",
        headers: {
          Host: "bi.hrpartner.vn",
          "Content-Type": "application/json",
          Origin: "https://bi.hrpartner.vn",
        },
        body: JSON.stringify({
          email: "staff.compat@example.invalid",
          password: "not-a-real-password-123",
        }),
      }),
      {
        hostScope: "bi",
        now: () => "2026-12-13T00:00:00.000Z",
        repository: {},
        createClient: async () => ({
          auth: {
            signInWithPassword: async ({ email }) => {
              signedInEmail = email;
              return { data: { user: null, session: null }, error: { message: "Invalid login credentials" } };
            },
            getUser: async () => ({ data: { user: null }, error: null }),
            signOut: async () => ({ error: null }),
          },
        }),
        resolveActor: async () => ({ ok: false, reason: "UNAUTHENTICATED" }),
      },
    );
    if (omittedModeRes.status !== 401 || signedInEmail !== "staff.compat@example.invalid") {
      throw new Error(
        `Omitted login_mode on BI host should proceed as HRP login (got status=${omittedModeRes.status}, signedInEmail=${signedInEmail})`,
      );
    }

    const partnerOnBiRes = await createAuthLoginResponse(
      new Request("https://bi.hrpartner.vn/api/auth/login", {
        method: "POST",
        headers: {
          Host: "bi.hrpartner.vn",
          "Content-Type": "application/json",
          Origin: "https://bi.hrpartner.vn",
        },
        body: JSON.stringify({
          login_mode: "partner",
          email: "vnd001",
          password: "not-a-real-password-123",
        }),
      }),
      {
        hostScope: "bi",
        now: () => "2026-12-13T00:00:00.000Z",
        repository: {},
        createClient: async () => {
          throw new Error("Should reject before calling Supabase");
        },
        resolveActor: async () => ({ ok: false, reason: "UNAUTHENTICATED" }),
      },
    );
    const partnerBody = await partnerOnBiRes.json();
    if (
      partnerOnBiRes.status !== 403 ||
      partnerBody.code !== "AUTH_LOGIN_MODE_MISMATCH" ||
      partnerBody.message !== BI_PARTNER_LOGIN_MOVED_MESSAGE
    ) {
      throw new Error(
        `Expected 403 AUTH_LOGIN_MODE_MISMATCH with Vietnamese guidance message, got ${partnerOnBiRes.status} ${JSON.stringify(partnerBody)}`,
      );
    }
  });

  // INV-PR107-P1: executable checks for key PR #107 P1 backward-compat shims
  await check("INV-PR107-P1-ATTENDANCE-MS", () => {
    const normalized = normalizeWorkerAttendanceTimestampIso("2026-12-13T01:23:45.987654+00:00");
    if (normalized !== "2026-12-13T01:23:45.987Z") {
      throw new Error(`Expected 3-digit ms UTC timestamp, got "${normalized}"`);
    }
  });

  await check("INV-PR107-P1-CRM-TAG-IDS", () => {
    const parsedArr = parseListCareCyclesQuery(new URLSearchParams(`tag_ids=${encodeURIComponent(JSON.stringify([SAMPLE_UUID]))}`));
    if (!parsedArr.ok || parsedArr.data.tag_ids?.[0] !== SAMPLE_UUID) {
      throw new Error(`CRM tag_ids JSON array shim failed: ${JSON.stringify(parsedArr)}`);
    }
    const parsedEmpty = parseListCareCyclesQuery(new URLSearchParams("tag_ids=[]"));
    if (!parsedEmpty.ok || parsedEmpty.data.tag_ids !== null) {
      throw new Error(`CRM tag_ids='[]' shim failed: ${JSON.stringify(parsedEmpty)}`);
    }
  });

  await check("INV-PR107-P1-PARTNER-PROFILE", () => {
    const patch = parsePartnerProfilePatchBody({
      display_name: "Compat Vendor",
      address: "null",
      phone: "NULL",
      expected_version: 1,
      idempotency_key: "guardrail-partner-null-1",
    });
    if (!patch.ok || patch.value.address !== null || patch.value.phone !== null) {
      throw new Error(`Partner profile 'null' literal shim failed: ${JSON.stringify(patch)}`);
    }
    const projected = projectPartnerProfile({
      partner_account_id: SAMPLE_UUID,
      partner_kind: "VENDOR",
      partner_id: SAMPLE_UUID_2,
      code: "VND001",
      canonical_code: "vnd001",
      username: "vnd001",
      display_name: "Compat Vendor",
      address: "null",
      phone: "NULL",
      active: true,
      version: 1,
      account_state: "ACTIVE",
      must_change_password: false,
      activated_at: null,
      password_changed_at: null,
    });
    if (!projected || projected.partner_code !== "VND001" || projected.address !== null || projected.phone !== null) {
      throw new Error(`Partner profile projection compat failed: ${JSON.stringify(projected)}`);
    }
  });

  await check("INV-PR107-P1-PAYMENT-BANK-NAME-AND-ALLOWED-ACTIONS", () => {
    const item = projectChangeRequestItem({
      entry_id: SAMPLE_UUID,
      target_kind: "PAYMENT",
      expected_version: 1,
      proposal: {
        state: "provided",
        bank_id: "VCB",
        bank_name: "Vietcombank",
        account_number: "000012340056",
        account_holder_name: "NGUYEN VAN A",
      },
    });
    if (!item || Object.hasOwn(item.proposal, "bank_name")) {
      throw new Error(`PAYMENT proposal bank_name compat shim failed: ${JSON.stringify(item)}`);
    }

    const projected = projectEntry({
      entry_id: SAMPLE_UUID,
      submission_id: SAMPLE_UUID_2,
      created_at: "2026-12-01T09:15:00.123456Z",
      created_by: { display_name: "Nguoi nhap", login_id: "nhaplieu" },
      project_id: "project_compat_01",
      first_work_date: "2026-12-01",
      employee_code: "hrp-2026-000001",
      worker_details: {
        display_name: "Nguyen Van A",
        gender: { state: "provided", value: "MALE" },
        date_of_birth: { state: "provided", value: "1/1/1995" },
        national_id: { state: "provided", value: "001095000001" },
        national_id_issued_at: { state: "omitted" },
        national_id_issued_place: { state: "omitted" },
        address: { state: "omitted" },
        phone: { state: "omitted" },
      },
      recruiter_id: SAMPLE_UUID_3,
      team_id: SAMPLE_UUID_2,
      provider_type: "hrp",
      labor_type: "TEMPORARY",
      labor_type_display: "Thoi vu",
      general_note: null,
      version: 1,
      scope_kind: "own",
      payment: null,
      employment_status: { status: "ON", effective_date: "2026-12-01", version: 1 },
      documents: [],
      worker_portrait: { origin: null, added_at: null, status: "MISSING", current: null },
      allowed_actions: { direct_edit: false },
    });
    if (!projected || projected.allowed_actions?.direct_edit !== false) {
      throw new Error(`projectEntry rejected allowed_actions.direct_edit: ${JSON.stringify(projected)}`);
    }
  });

  await check("INV-PR107-P1-WORK-REPORT-REVIEW-ALIASES", async () => {
    const res = await listPendingWorkReportReviews(
      new Request("https://bi.hrpartner.vn/api/work-reports/reviews"),
      "true",
      {
        resolveSession: async () => ({
          actor: {
            ok: true,
            actor: {
              auth_subject: SAMPLE_UUID,
              app_user_id: SAMPLE_UUID_2,
              display_name: "Reviewer",
              enabled: true,
              capabilities: ["report_review"],
              scopes: [],
              allowed_worker_tabs: [],
              partner_account: null,
              worker_account: null,
            },
          },
        }),
        repository: {
          listPending: async () => ({
            ok: true,
            data: {
              items: [
                {
                  obligation_id: SAMPLE_UUID,
                  submission_id: SAMPLE_UUID_3,
                  template_id: SAMPLE_UUID_2,
                  template_code: "DAILY",
                  template_display_name: "Bao cao ngay",
                  assignee_app_user_id: SAMPLE_UUID_2,
                  assignee_display_name: "Tran Thi B",
                  team_display_name: "Team 1",
                  due_date: "2026-12-13",
                  submitted_at: "2026-12-13T01:00:00.000Z",
                  obligation_status: "SUBMITTED",
                },
              ],
              next_cursor: null,
              has_more: false,
            },
          }),
        },
      },
    );
    if (res.status !== 200) throw new Error(`Expected HTTP 200, got ${res.status}`);
    const body = await res.json();
    const row = body.items?.[0];
    if (
      row?.subject_display_name !== "Tran Thi B" ||
      row?.subject_user_id !== SAMPLE_UUID_2 ||
      row?.org_unit_name !== "Team 1"
    ) {
      throw new Error(`Missing iOS review alias fields: ${JSON.stringify(row)}`);
    }
  });

  return failures;
}

export async function verifySatelliteCompat({
  repoRoot = process.cwd(),
  manifestPath = path.resolve(repoRoot, "docs/contracts/satellite-endpoints.json"),
  manifest: providedManifest,
} = {}) {
  const manifest = providedManifest ?? JSON.parse(readFileSync(manifestPath, "utf8"));
  const routeFailures = validateManifestAndRoutes({ repoRoot, manifest });
  const proxyFailures = routeFailures.length === 0 ? validateProxyHostRouting(manifest) : [];
  const invariantFailures = await runBackwardCompatInvariants();
  const failures = [...routeFailures, ...proxyFailures, ...invariantFailures];
  return {
    ok: failures.length === 0,
    enforcedCount: Array.isArray(manifest?.enforced_endpoints) ? manifest.enforced_endpoints.length : 0,
    retiredCount: Array.isArray(manifest?.retired_or_dead_client_endpoints)
      ? manifest.retired_or_dead_client_endpoints.length
      : 0,
    failures,
  };
}

const isCliEntry =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCliEntry) {
  verifySatelliteCompat()
    .then((result) => {
      if (!result.ok) {
        console.error(
          `SATELLITE COMPATIBILITY GUARDRAIL FAILED (${result.failures.length} issue(s) across ${result.enforcedCount} enforced endpoints):`,
        );
        for (const msg of result.failures) {
          console.error(`  - ${msg}`);
        }
        process.exitCode = 1;
        return;
      }
      console.log(
        `SATELLITE COMPATIBILITY GUARDRAIL PASS: ${result.enforcedCount} enforced routes verified (route files, HTTP methods, proxy host routing, and 11 executable backward-compat invariants; ${result.retiredCount} retired client routes tracked).`,
      );
    })
    .catch((error) => {
      console.error("SATELLITE COMPATIBILITY GUARDRAIL ERROR:", error);
      process.exitCode = 1;
    });
}
