#!/usr/bin/env node
/**
 * HRP Staff Profile — Idempotent Backfill Dry-Run & Verified-Apply Tool (Zero PII).
 *
 * Exports `runHrpStaffProfileBackfill(poolOrClient, options)` and runs as a CLI.
 *
 * Strict invariants:
 *   - Defaults strictly to dry-run (`apply: false`) — ZERO DB writes unless BOTH
 *     `--apply` AND `--evidence-file <path>` are explicitly provided.
 *   - NEVER reads `.env*` files.
 *   - NEVER guesses links or employment dates.
 *   - Executes ONLY verified eligible items via authoritative DB RPCs
 *     (`org_department_create_person_admin` + `org_department_link_account_person_admin`)
 *     under `SET LOCAL ROLE service_role`, preserving all triggers, RLS, and guards.
 *   - NEVER mutates `leave_employee_profiles` dates.
 *   - Re-running `--apply` with the exact same evidence file is 100% idempotent.
 *   - Emits ZERO PII in returned objects or stdout JSON.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

import { runHrpStaffProfileReadOnlyAudit } from "./hrp-staff-profile-audit-readonly.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;
const RESERVED_WORKER_CODE_RE = /^hrp-\d{4}-\d{6}$/i;
const ALLOWED_ACTIONS = new Set(["CREATE_AND_LINK", "LINK_EXISTING"]);
const ALLOWED_SOURCE_KINDS = new Set([
  "BACKFILL_DATE_EVIDENCE",
  "BACKFILL_CURRENT_STATE_ONLY",
]);

function isPgPool(poolOrClient) {
  return (
    poolOrClient !== null &&
    typeof poolOrClient === "object" &&
    typeof poolOrClient.connect === "function" &&
    typeof poolOrClient.totalCount === "number"
  );
}

function isRealIsoDate(value) {
  if (typeof value !== "string") return false;
  const m = ISO_DATE_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function normalizeUuid(value, fieldLabel) {
  if (typeof value !== "string" || !UUID_RE.test(value.trim())) {
    throw new Error(`EVIDENCE_VALIDATION_ERROR: invalid UUID for ${fieldLabel}`);
  }
  return value.trim().toLowerCase();
}

function toDeterministicUuid(rawKey) {
  const trimmed = rawKey.trim();
  if (UUID_RE.test(trimmed)) return trimmed.toLowerCase();
  const hex = createHash("sha256")
    .update(`hrp-staff-profile-backfill-idem:v1:${trimmed}`, "utf8")
    .digest("hex");
  const versionNib = "5";
  const variantNib = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${versionNib}${hex.slice(13, 16)}-${variantNib}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

function formatBackfillAuditReason(entry) {
  const meta =
    entry.source_kind === "BACKFILL_DATE_EVIDENCE"
      ? `[source_kind=BACKFILL_DATE_EVIDENCE;evidence_date=${entry.evidence_date}]`
      : `[source_kind=BACKFILL_CURRENT_STATE_ONLY]`;
  return `${meta} ${entry.reason}`;
}

function computeRequestFingerprint(entry) {
  const canonical = JSON.stringify({
    v: 1,
    action: entry.action,
    app_user_id: entry.app_user_id,
    existing_person_id: entry.existing_person_id ?? null,
    employee_code: entry.employee_code ? entry.employee_code.toLowerCase() : null,
    full_name: entry.full_name ?? null,
    department_id: entry.department_id ?? null,
    joined_on: entry.joined_on ?? null,
    source_kind: entry.source_kind,
    evidence_date: entry.evidence_date ?? null,
    reason: entry.reason,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Strictly validates the verified evidence JSON payload.
 * Fails closed on any malformed shape, invalid date, or missing provenance fields.
 */
export function validateBackfillEvidence(raw, { requireActor = true } = {}) {
  if (raw === null || raw === undefined) {
    if (requireActor) {
      throw new Error("BACKFILL_APPLY_REQUIRES_EVIDENCE_FILE");
    }
    return {
      actor_auth_subject: null,
      actor_app_user_id: null,
      links: [],
    };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("EVIDENCE_VALIDATION_ERROR: evidence payload must be a JSON object");
  }

  const actorAuthSubject =
    raw.actor_auth_subject !== undefined && raw.actor_auth_subject !== null
      ? normalizeUuid(raw.actor_auth_subject, "actor_auth_subject")
      : null;
  const actorAppUserId =
    raw.actor_app_user_id !== undefined && raw.actor_app_user_id !== null
      ? normalizeUuid(raw.actor_app_user_id, "actor_app_user_id")
      : null;

  if (requireActor && (!actorAuthSubject || !actorAppUserId)) {
    throw new Error(
      "EVIDENCE_VALIDATION_ERROR: actor_auth_subject and actor_app_user_id are required",
    );
  }

  if (!Array.isArray(raw.links)) {
    throw new Error("EVIDENCE_VALIDATION_ERROR: links must be an array");
  }

  const normalizedLinks = raw.links.map((item, idx) => {
    const prefix = `links[${idx}]`;
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`EVIDENCE_VALIDATION_ERROR: ${prefix} must be an object`);
    }

    const appUserId = normalizeUuid(item.app_user_id, `${prefix}.app_user_id`);
    const action = typeof item.action === "string" ? item.action.trim() : "";
    if (!ALLOWED_ACTIONS.has(action)) {
      throw new Error(
        `EVIDENCE_VALIDATION_ERROR: ${prefix}.action must be CREATE_AND_LINK or LINK_EXISTING`,
      );
    }

    const sourceKind = typeof item.source_kind === "string" ? item.source_kind.trim() : "";
    if (!ALLOWED_SOURCE_KINDS.has(sourceKind)) {
      throw new Error(
        `EVIDENCE_VALIDATION_ERROR: ${prefix}.source_kind must be BACKFILL_DATE_EVIDENCE or BACKFILL_CURRENT_STATE_ONLY`,
      );
    }

    const rawEvidenceDate =
      item.evidence_date === undefined || item.evidence_date === null || item.evidence_date === ""
        ? null
        : String(item.evidence_date).trim();
    if (sourceKind === "BACKFILL_DATE_EVIDENCE") {
      if (!rawEvidenceDate || !isRealIsoDate(rawEvidenceDate)) {
        throw new Error(
          `EVIDENCE_VALIDATION_ERROR: ${prefix}.evidence_date must be a valid YYYY-MM-DD date when source_kind is BACKFILL_DATE_EVIDENCE`,
        );
      }
    } else if (rawEvidenceDate !== null) {
      throw new Error(
        `EVIDENCE_VALIDATION_ERROR: ${prefix}.evidence_date must be null/omitted when source_kind is BACKFILL_CURRENT_STATE_ONLY`,
      );
    }

    const reason = typeof item.reason === "string" ? item.reason.trim() : "";
    if (reason.length < 1 || reason.length > 360 || CONTROL_CHAR_RE.test(reason)) {
      throw new Error(
        `EVIDENCE_VALIDATION_ERROR: ${prefix}.reason must be 1..360 printable characters`,
      );
    }

    const rawIdem = typeof item.idempotency_key === "string" ? item.idempotency_key.trim() : "";
    if (rawIdem.length < 1 || rawIdem.length > 128 || CONTROL_CHAR_RE.test(rawIdem)) {
      throw new Error(
        `EVIDENCE_VALIDATION_ERROR: ${prefix}.idempotency_key must be 1..128 printable characters`,
      );
    }

    let existingPersonId = null;
    let employeeCode = null;
    let fullName = null;
    let departmentId = null;
    let joinedOn = null;

    if (action === "CREATE_AND_LINK") {
      if (item.existing_person_id !== undefined && item.existing_person_id !== null) {
        throw new Error(
          `EVIDENCE_VALIDATION_ERROR: ${prefix}.existing_person_id must not be set for CREATE_AND_LINK`,
        );
      }
      employeeCode = typeof item.employee_code === "string" ? item.employee_code.trim() : "";
      if (
        employeeCode.length < 2 ||
        employeeCode.length > 64 ||
        CONTROL_CHAR_RE.test(employeeCode) ||
        RESERVED_WORKER_CODE_RE.test(employeeCode)
      ) {
        throw new Error(
          `EVIDENCE_VALIDATION_ERROR: ${prefix}.employee_code is invalid or uses reserved worker format`,
        );
      }
      fullName = typeof item.full_name === "string" ? item.full_name.trim() : "";
      if (fullName.length < 1 || fullName.length > 160 || CONTROL_CHAR_RE.test(fullName)) {
        throw new Error(`EVIDENCE_VALIDATION_ERROR: ${prefix}.full_name must be 1..160 printable characters`);
      }
      if (item.department_id !== undefined && item.department_id !== null && item.department_id !== "") {
        departmentId = normalizeUuid(item.department_id, `${prefix}.department_id`);
      }
      if (item.joined_on !== undefined && item.joined_on !== null && item.joined_on !== "") {
        const jo = String(item.joined_on).trim();
        if (!isRealIsoDate(jo)) {
          throw new Error(`EVIDENCE_VALIDATION_ERROR: ${prefix}.joined_on must be a valid YYYY-MM-DD date`);
        }
        joinedOn = jo;
      }
    } else {
      existingPersonId = normalizeUuid(item.existing_person_id, `${prefix}.existing_person_id`);
    }

    const entry = {
      index: idx,
      app_user_id: appUserId,
      action,
      existing_person_id: existingPersonId,
      employee_code: employeeCode,
      full_name: fullName,
      department_id: departmentId,
      joined_on: joinedOn,
      source_kind: sourceKind,
      evidence_date: rawEvidenceDate,
      reason,
      idempotency_key_raw: rawIdem,
      idempotency_key_uuid: toDeterministicUuid(rawIdem),
    };
    entry.db_action = action === "CREATE_AND_LINK" ? "PERSON_CREATED" : "ACCOUNT_PERSON_LINKED";
    entry.target_ref =
      action === "CREATE_AND_LINK"
        ? `person:create:${employeeCode.toLowerCase()}`
        : `account:${appUserId}:person_link:${existingPersonId}`;
    entry.request_fingerprint = computeRequestFingerprint(entry);
    entry.audit_reason = formatBackfillAuditReason(entry);
    return entry;
  });

  return {
    actor_auth_subject: actorAuthSubject,
    actor_app_user_id: actorAppUserId,
    links: normalizedLinks,
  };
}

function incrementReason(map, code) {
  map[code] = (map[code] ?? 0) + 1;
}

async function analyzeBackfillReadOnly(client, evidence) {
  await client.query("BEGIN TRANSACTION READ ONLY");
  try {
    await client.query("SET LOCAL statement_timeout = '30s'");
    const {
      rows: [roRow],
    } = await client.query("SHOW transaction_read_only");
    if (roRow?.transaction_read_only !== "on") {
      throw new Error("READ_ONLY_TRANSACTION_NOT_ACTIVE");
    }

    const { rows: accountRows } = await client.query(`
      SELECT
        u.app_user_id::text AS app_user_id,
        u.version::int AS version,
        u.enabled AS enabled,
        (pa.partner_account_id IS NOT NULL) AS is_partner,
        (wa.worker_account_id IS NOT NULL) AS is_worker,
        apl.person_id::text AS active_person_id,
        (
          SELECT rl.recruiter_id::text
            FROM public.direct_entry_app_user_recruiter_links rl
           WHERE rl.app_user_id = u.app_user_id
             AND rl.verified = true
             AND rl.is_current = true
           ORDER BY rl.valid_from DESC, rl.link_id DESC
           LIMIT 1
        ) AS current_recruiter_id
      FROM public.direct_entry_app_users u
      LEFT JOIN public.partner_accounts pa ON pa.app_user_id = u.app_user_id
      LEFT JOIN public.worker_accounts wa ON wa.app_user_id = u.app_user_id
      LEFT JOIN public.organization_account_person_links apl
        ON apl.app_user_id = u.app_user_id AND apl.ended_at IS NULL
    `);

    const { rows: personRows } = await client.query(`
      SELECT
        p.person_id::text AS person_id,
        pg_catalog.lower(p.employee_code) AS employee_code_lower,
        p.status AS status,
        p.version::int AS version,
        p.recruiter_id::text AS recruiter_id,
        apl.app_user_id::text AS active_app_user_id
      FROM public.organization_persons p
      LEFT JOIN public.organization_account_person_links apl
        ON apl.person_id = p.person_id AND apl.ended_at IS NULL
    `);

    const { rows: deptRows } = await client.query(`
      SELECT department_id::text AS department_id, is_active
        FROM public.organization_departments
    `);

    const { rows: dateSyncRows } = await client.query(`
      SELECT
        CASE
          WHEN lp.app_user_id IS NULL THEN 'no_leave_profile'
          WHEN p.joined_on IS NULL AND lp.work_start_date IS NULL THEN 'both_dates_null'
          WHEN p.joined_on IS NOT NULL AND lp.work_start_date IS NULL THEN 'only_org_date'
          WHEN p.joined_on IS NULL AND lp.work_start_date IS NOT NULL THEN 'only_leave_date'
          WHEN p.joined_on = lp.work_start_date THEN 'dates_match'
          ELSE 'dates_mismatch'
        END AS bucket,
        COUNT(*)::bigint AS cnt
      FROM public.organization_persons p
      JOIN public.organization_account_person_links l
        ON l.person_id = p.person_id AND l.ended_at IS NULL
      LEFT JOIN public.leave_employee_profiles lp ON lp.app_user_id = l.app_user_id
      WHERE p.status = 'ACTIVE'
      GROUP BY 1
    `);

    const idemByKey = new Map();
    if (evidence.actor_app_user_id) {
      const { rows: idemRows } = await client.query(
        `SELECT idempotency_key::text AS idempotency_key,
                action,
                target_ref,
                request_fingerprint
           FROM public.organization_department_idempotency
          WHERE actor_user_id = $1::uuid`,
        [evidence.actor_app_user_id],
      );
      for (const row of idemRows) {
        idemByKey.set(row.idempotency_key.toLowerCase(), row);
      }
    }

    const accountsById = new Map();
    let alreadyLinkedCount = 0;
    let unlinkedCandidateCount = 0;
    let externalExcludedCount = 0;
    const unlinkedInternalIds = new Set();

    for (const row of accountRows) {
      const id = row.app_user_id.toLowerCase();
      const isExternal = Boolean(row.is_partner || row.is_worker);
      accountsById.set(id, {
        app_user_id: id,
        version: Number(row.version),
        enabled: Boolean(row.enabled),
        is_external: isExternal,
        active_person_id: row.active_person_id ? row.active_person_id.toLowerCase() : null,
        current_recruiter_id: row.current_recruiter_id
          ? row.current_recruiter_id.toLowerCase()
          : null,
      });
      if (isExternal) {
        externalExcludedCount += 1;
      } else if (row.active_person_id) {
        alreadyLinkedCount += 1;
      } else {
        unlinkedCandidateCount += 1;
        unlinkedInternalIds.add(id);
      }
    }

    const personsById = new Map();
    const personsByLowerCode = new Map();
    const personByRecruiterId = new Map();
    for (const row of personRows) {
      const pid = row.person_id.toLowerCase();
      const rec = {
        person_id: pid,
        employee_code_lower: row.employee_code_lower,
        status: row.status,
        version: Number(row.version),
        recruiter_id: row.recruiter_id ? row.recruiter_id.toLowerCase() : null,
        active_app_user_id: row.active_app_user_id ? row.active_app_user_id.toLowerCase() : null,
      };
      personsById.set(pid, rec);
      personsByLowerCode.set(rec.employee_code_lower, rec);
      if (rec.recruiter_id) {
        personByRecruiterId.set(rec.recruiter_id, rec);
      }
    }

    const deptsById = new Map(
      deptRows.map((d) => [d.department_id.toLowerCase(), Boolean(d.is_active)]),
    );

    const dateReviewCounts = {
      dates_match: 0,
      only_leave_date: 0,
      only_org_date: 0,
      dates_mismatch: 0,
      both_dates_null: 0,
      no_leave_profile: 0,
    };
    for (const row of dateSyncRows) {
      if (Object.hasOwn(dateReviewCounts, row.bucket)) {
        dateReviewCounts[row.bucket] = Number(row.cnt);
      }
    }

    const eligibleItems = [];
    const alreadyAppliedItems = [];
    const skippedRowsByReason = {};
    let conflictCount = 0;

    const seenAppUserIds = new Set();
    const seenIdemKeys = new Set();
    const seenCreateCodes = new Set();
    const seenLinkPersonIds = new Set();
    const coveredUnlinkedAccountIds = new Set();

    for (const entry of evidence.links) {
      if (seenIdemKeys.has(entry.idempotency_key_uuid)) {
        conflictCount += 1;
        incrementReason(skippedRowsByReason, "DUPLICATE_IDEMPOTENCY_KEY_IN_EVIDENCE");
        continue;
      }
      seenIdemKeys.add(entry.idempotency_key_uuid);

      // 1. Check authoritative idempotency ledger first (makes re-runs cleanly idempotent)
      const existingIdem = idemByKey.get(entry.idempotency_key_uuid);
      if (existingIdem) {
        if (
          existingIdem.action === entry.db_action &&
          existingIdem.target_ref === entry.target_ref &&
          existingIdem.request_fingerprint === entry.request_fingerprint
        ) {
          seenAppUserIds.add(entry.app_user_id);
          if (entry.employee_code) seenCreateCodes.add(entry.employee_code.toLowerCase());
          if (entry.existing_person_id) seenLinkPersonIds.add(entry.existing_person_id);
          const acct = accountsById.get(entry.app_user_id);
          const person = entry.existing_person_id
            ? personsById.get(entry.existing_person_id)
            : null;
          alreadyAppliedItems.push({
            entry,
            account_version: acct?.version ?? 1,
            person_version: person?.version ?? 1,
            confirmed_recruiter_id:
              person && person.recruiter_id === null ? (acct?.current_recruiter_id ?? null) : null,
          });
          continue;
        }
        conflictCount += 1;
        incrementReason(skippedRowsByReason, "IDEMPOTENCY_CONFLICT");
        continue;
      }

      // 2. Check target account existence and external isolation
      const acct = accountsById.get(entry.app_user_id);
      if (!acct) {
        conflictCount += 1;
        incrementReason(skippedRowsByReason, "ACCOUNT_NOT_FOUND");
        continue;
      }
      if (acct.is_external) {
        conflictCount += 1;
        incrementReason(skippedRowsByReason, "EXTERNAL_ACCOUNT_EXCLUDED");
        continue;
      }

      // 3. Duplicate targets within evidence file
      if (seenAppUserIds.has(entry.app_user_id)) {
        conflictCount += 1;
        incrementReason(skippedRowsByReason, "DUPLICATE_APP_USER_ID_IN_EVIDENCE");
        continue;
      }

      if (entry.action === "CREATE_AND_LINK") {
        const lowerCode = entry.employee_code.toLowerCase();
        if (seenCreateCodes.has(lowerCode)) {
          conflictCount += 1;
          incrementReason(skippedRowsByReason, "DUPLICATE_EMPLOYEE_CODE_IN_EVIDENCE");
          continue;
        }
        if (personsByLowerCode.has(lowerCode)) {
          conflictCount += 1;
          incrementReason(skippedRowsByReason, "DUPLICATE_EMPLOYEE_CODE_IN_DB");
          continue;
        }
        if (acct.active_person_id !== null) {
          conflictCount += 1;
          incrementReason(skippedRowsByReason, "ACCOUNT_ALREADY_LINKED");
          continue;
        }
        if (entry.department_id !== null) {
          if (!deptsById.has(entry.department_id)) {
            conflictCount += 1;
            incrementReason(skippedRowsByReason, "DEPARTMENT_NOT_FOUND");
            continue;
          }
          if (!deptsById.get(entry.department_id)) {
            conflictCount += 1;
            incrementReason(skippedRowsByReason, "DEPARTMENT_INACTIVE");
            continue;
          }
        }
        if (acct.current_recruiter_id && personByRecruiterId.has(acct.current_recruiter_id)) {
          conflictCount += 1;
          incrementReason(skippedRowsByReason, "RECRUITER_IDENTITY_CONFLICT");
          continue;
        }

        seenAppUserIds.add(entry.app_user_id);
        seenCreateCodes.add(lowerCode);
        if (unlinkedInternalIds.has(entry.app_user_id)) {
          coveredUnlinkedAccountIds.add(entry.app_user_id);
        }
        eligibleItems.push({
          entry,
          account_version: acct.version,
          person_version: null,
          confirmed_recruiter_id: null,
        });
      } else {
        // LINK_EXISTING
        if (seenLinkPersonIds.has(entry.existing_person_id)) {
          conflictCount += 1;
          incrementReason(skippedRowsByReason, "DUPLICATE_PERSON_ID_IN_EVIDENCE");
          continue;
        }
        if (acct.active_person_id !== null) {
          conflictCount += 1;
          incrementReason(skippedRowsByReason, "ACCOUNT_ALREADY_LINKED");
          continue;
        }
        const person = personsById.get(entry.existing_person_id);
        if (!person) {
          conflictCount += 1;
          incrementReason(skippedRowsByReason, "PERSON_NOT_FOUND");
          continue;
        }
        if (person.status !== "ACTIVE") {
          conflictCount += 1;
          incrementReason(skippedRowsByReason, "PERSON_INACTIVE");
          continue;
        }
        if (person.active_app_user_id !== null) {
          conflictCount += 1;
          incrementReason(skippedRowsByReason, "PERSON_ALREADY_LINKED");
          continue;
        }
        if (acct.current_recruiter_id) {
          if (person.recruiter_id && person.recruiter_id !== acct.current_recruiter_id) {
            conflictCount += 1;
            incrementReason(skippedRowsByReason, "RECRUITER_IDENTITY_CONFLICT");
            continue;
          }
          const owner = personByRecruiterId.get(acct.current_recruiter_id);
          if (owner && owner.person_id !== person.person_id) {
            conflictCount += 1;
            incrementReason(skippedRowsByReason, "RECRUITER_IDENTITY_CONFLICT");
            continue;
          }
        }

        seenAppUserIds.add(entry.app_user_id);
        seenLinkPersonIds.add(entry.existing_person_id);
        if (unlinkedInternalIds.has(entry.app_user_id)) {
          coveredUnlinkedAccountIds.add(entry.app_user_id);
        }
        eligibleItems.push({
          entry,
          account_version: acct.version,
          person_version: person.version,
          confirmed_recruiter_id:
            person.recruiter_id === null ? acct.current_recruiter_id : null,
        });
      }
    }

    const missingEvidenceSkippedCount = unlinkedInternalIds.size - coveredUnlinkedAccountIds.size;
    if (missingEvidenceSkippedCount > 0) {
      skippedRowsByReason.MISSING_VERIFIED_EVIDENCE = missingEvidenceSkippedCount;
    }

    return {
      plan: {
        eligibleItems,
        alreadyAppliedItems,
      },
      summary: {
        internal_candidate_accounts_total: alreadyLinkedCount + unlinkedCandidateCount,
        already_linked_count: alreadyLinkedCount,
        unlinked_candidate_accounts_count: unlinkedCandidateCount,
        external_accounts_excluded_count: externalExcludedCount,
        evidence_entries_total: evidence.links.length,
        eligible_to_apply_count: eligibleItems.length,
        already_applied_count: alreadyAppliedItems.length,
        missing_evidence_skipped_count: missingEvidenceSkippedCount,
        duplicate_or_conflict_count: conflictCount,
        applied_count: 0,
        created_and_linked_count: 0,
        linked_existing_count: 0,
        date_review_counts: dateReviewCounts,
        skipped_rows_by_reason: skippedRowsByReason,
      },
    };
  } finally {
    await client.query("ROLLBACK").catch(() => {});
  }
}

async function executeBackfillItemViaRpc(client, evidence, item) {
  const { entry } = item;
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SET LOCAL ROLE service_role");

    let rpcResult;
    if (entry.action === "CREATE_AND_LINK") {
      const {
        rows: [row],
      } = await client.query(
        `SELECT public.org_department_create_person_admin(
           $1::uuid,
           $2::uuid,
           $3::text,
           $4::text,
           $5::date,
           $6::uuid,
           $7::uuid,
           $8::integer,
           $9::uuid,
           $10::text,
           $11::uuid,
           $12::text
         ) AS res`,
        [
          evidence.actor_auth_subject,
          evidence.actor_app_user_id,
          entry.employee_code,
          entry.full_name,
          entry.joined_on,
          entry.department_id,
          entry.app_user_id,
          item.account_version,
          null,
          entry.audit_reason,
          entry.idempotency_key_uuid,
          entry.request_fingerprint,
        ],
      );
      rpcResult = row?.res ?? {};
    } else {
      const {
        rows: [row],
      } = await client.query(
        `SELECT public.org_department_link_account_person_admin(
           $1::uuid,
           $2::uuid,
           $3::uuid,
           $4::uuid,
           $5::integer,
           $6::integer,
           $7::uuid,
           $8::text,
           $9::uuid,
           $10::text
         ) AS res`,
        [
          evidence.actor_auth_subject,
          evidence.actor_app_user_id,
          entry.app_user_id,
          entry.existing_person_id,
          item.account_version,
          item.person_version,
          item.confirmed_recruiter_id,
          entry.audit_reason,
          entry.idempotency_key_uuid,
          entry.request_fingerprint,
        ],
      );
      rpcResult = row?.res ?? {};
    }

    await client.query("COMMIT");
    return { replayed: Boolean(rpcResult?.replayed) };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

/**
 * Runs HRP Staff Profile backfill analysis (dry-run by default) or verified apply.
 *
 * Options:
 *   - `apply?: boolean` (default `false` — strict dry-run)
 *   - `evidence?: object` (parsed evidence JSON)
 *   - `evidenceFile?: string` (path to evidence JSON file)
 */
export async function runHrpStaffProfileBackfill(poolOrClient, options = {}) {
  if (!poolOrClient || typeof poolOrClient.query !== "function") {
    throw new Error("INVALID_DB_CLIENT: expected a pg Pool or Client instance");
  }

  const apply = options?.apply === true;
  let rawEvidence = options?.evidence ?? null;
  if (rawEvidence === null && typeof options?.evidenceFile === "string" && options.evidenceFile.trim()) {
    const fileText = await readFile(options.evidenceFile.trim(), "utf8");
    rawEvidence = JSON.parse(fileText);
  }

  if (apply && rawEvidence === null) {
    throw new Error("BACKFILL_APPLY_REQUIRES_EVIDENCE_FILE");
  }

  const evidence = validateBackfillEvidence(rawEvidence, {
    requireActor: apply || rawEvidence !== null,
  });

  const borrowed = isPgPool(poolOrClient);
  const client = borrowed ? await poolOrClient.connect() : poolOrClient;

  try {
    const before = await runHrpStaffProfileReadOnlyAudit(client);
    const { plan, summary } = await analyzeBackfillReadOnly(client, evidence);

    if (!apply) {
      return {
        mode: "dry_run",
        executed_at_utc: new Date().toISOString(),
        writes_executed: 0,
        before,
        after: null,
        summary,
      };
    }

    let appliedCount = 0;
    let replayedCount = 0;
    let createdAndLinkedCount = 0;
    let linkedExistingCount = 0;

    // Replay already-applied items through authoritative RPCs to confirm DB idempotency (0 writes)
    for (const item of plan.alreadyAppliedItems) {
      const outcome = await executeBackfillItemViaRpc(client, evidence, item);
      if (!outcome.replayed) {
        throw new Error("BACKFILL_IDEMPOTENCY_REPLAY_INVARIANT_VIOLATED");
      }
      replayedCount += 1;
    }

    // Apply verified eligible items strictly through authoritative DB RPCs
    for (const item of plan.eligibleItems) {
      const outcome = await executeBackfillItemViaRpc(client, evidence, item);
      if (outcome.replayed) {
        replayedCount += 1;
      } else {
        appliedCount += 1;
        if (item.entry.action === "CREATE_AND_LINK") {
          createdAndLinkedCount += 1;
        } else {
          linkedExistingCount += 1;
        }
      }
    }

    const after = await runHrpStaffProfileReadOnlyAudit(client);

    return {
      mode: "apply",
      executed_at_utc: new Date().toISOString(),
      writes_executed: appliedCount,
      before,
      after,
      summary: {
        ...summary,
        applied_count: appliedCount,
        already_applied_count: replayedCount,
        created_and_linked_count: createdAndLinkedCount,
        linked_existing_count: linkedExistingCount,
      },
    };
  } finally {
    if (borrowed) {
      client.release();
    }
  }
}

function parseCliArgs(argv) {
  let databaseUrl = "";
  let apply = false;
  let evidenceFile = "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--database-url") {
      databaseUrl = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--database-url=")) {
      databaseUrl = arg.slice("--database-url=".length);
    } else if (arg === "--evidence-file") {
      evidenceFile = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--evidence-file=")) {
      evidenceFile = arg.slice("--evidence-file=".length);
    } else if (arg === "--apply") {
      apply = true;
    } else if (arg === "--dry-run") {
      apply = false;
    } else if (arg === "--help" || arg === "-h") {
      return { help: true, databaseUrl: "", apply: false, evidenceFile: "" };
    } else {
      throw new Error(`UNKNOWN_ARGUMENT: ${arg}`);
    }
  }
  return {
    help: false,
    databaseUrl: databaseUrl.trim() || String(process.env.DATABASE_URL ?? "").trim(),
    apply,
    evidenceFile: evidenceFile.trim(),
  };
}

async function runCli() {
  const { help, databaseUrl, apply, evidenceFile } = parseCliArgs(process.argv.slice(2));
  if (help) {
    process.stdout.write(
      "Usage: node scripts/hrp-staff-profile-backfill.mjs [--database-url <url>] [--evidence-file <path>] [--apply]\n" +
        "Defaults strictly to --dry-run (zero writes). --apply requires --evidence-file <path>.\n" +
        "Reads DATABASE_URL from env if --database-url is omitted (never probes .env files).\n",
    );
    return;
  }
  if (apply && !evidenceFile) {
    process.stderr.write(
      "ERROR: BACKFILL_APPLY_REQUIRES_EVIDENCE_FILE — refusing to write without --evidence-file <path>.\n",
    );
    process.exitCode = 1;
    return;
  }
  if (!databaseUrl) {
    process.stderr.write(
      "ERROR: Missing database URL. Pass --database-url <url> or set DATABASE_URL (this CLI never reads .env files).\n",
    );
    process.exitCode = 1;
    return;
  }

  const client = new Client({
    connectionString: databaseUrl,
    application_name: apply ? "hrp_staff_profile_backfill_apply" : "hrp_staff_profile_backfill_dryrun",
    connectionTimeoutMillis: 10_000,
  });
  await client.connect();
  try {
    const result = await runHrpStaffProfileBackfill(client, {
      apply,
      evidenceFile: evidenceFile || undefined,
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    await client.end().catch(() => {});
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runCli().catch((err) => {
    process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
