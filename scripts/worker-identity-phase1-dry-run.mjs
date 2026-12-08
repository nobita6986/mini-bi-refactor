#!/usr/bin/env node
/**
 * Phase 1 Worker Identity — Read-Only Dry-Run & Baseline Reconciliation CLI.
 *
 * Inspects `public.direct_entries` and linked identity/operational tables inside a
 * strict `BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY` transaction without
 * consuming `NLD-` codes, mutating `worker_code_counters`, or writing `worker_profiles`.
 *
 * Usage:
 *   node scripts/worker-identity-phase1-dry-run.mjs --fixture [--json | --markdown] [--out <file>]
 *   node scripts/worker-identity-phase1-dry-run.mjs --database-url <url> [--json | --markdown] [--out <file>]
 *   DATABASE_URL=<url> node scripts/worker-identity-phase1-dry-run.mjs [--json | --markdown] [--out <file>]
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";
import { buildSslOptions } from "./lib/supabase-tls.mjs";

export const T0_UAT_BASELINE_2026_12_05 = Object.freeze({
  capturedAt: "2026-12-05",
  totalRows: 4670,
  activeSubmitted: 4409,
  activeSubmittedByEmploymentStatus: Object.freeze({
    ON: 2376,
    OFF: 2032,
    UNCONFIRMED: 1,
    UNKNOWN: 0,
  }),
  unsubmittedDraft: 17,
  deletedOrVoided: 244,
  sameCccdClusters: 493,
  sameCccdEpisodes: 1125,
  multiProjectClusters: 367,
  multiActiveOnClusters: 88,
  identityConflictClusters: 271,
  cleanScreenedClusters: 188,
  cleanScreenedMissingDobClusters: 37,
  missingCccdSubmitted: 102,
  cmnd9Submitted: 2,
});

const EMPLOYMENT_STATUSES = ["ON", "OFF", "UNCONFIRMED", "UNKNOWN"];

const EMPTY_STATUS_COUNTS = () => ({ ON: 0, OFF: 0, UNCONFIRMED: 0, UNKNOWN: 0 });

const pad4 = (n) => String(n).padStart(4, "0");

function resolvePgBinary(name) {
  const binDir =
    process.env.P3_1_W02A_PG_BIN ??
    (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
  const candidate = binDir
    ? path.join(binDir, `${name}${process.platform === "win32" ? ".exe" : ""}`)
    : name;
  const result = spawnSync(candidate, ["--version"], { encoding: "utf8", windowsHide: true });
  return result.error ? null : candidate;
}

function runPgBin(file, args) {
  const result = spawnSync(file, args, {
    encoding: "utf8",
    windowsHide: true,
    stdio: "ignore",
  });
  if (result.status !== 0) {
    throw new Error(`${path.basename(file)} failed with exit code ${result.status}`);
  }
}

async function allocateFreePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  return port;
}

function resolveSslForUrl(databaseUrl) {
  let host = "";
  try {
    host = new URL(databaseUrl).hostname.toLowerCase();
  } catch {
    host = "";
  }
  if (host === "127.0.0.1" || host === "localhost" || host === "::1") {
    return false;
  }
  return buildSslOptions();
}

// Both dry-run and backfill must classify the same historical date strings.
export function legacyWorkerDateSql(expression) {
  return `(
    select case when pg_catalog.pg_input_is_valid(candidate.iso, 'date') then candidate.iso end
    from (
      select case
        when input.raw ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then input.raw
        when input.raw ~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}$'
          then pg_catalog.substr(input.raw, 7, 4) || '-' || pg_catalog.substr(input.raw, 4, 2) || '-' || pg_catalog.substr(input.raw, 1, 2)
        else null
      end as iso
      from (select pg_catalog.btrim(${expression}) as raw) input
    ) candidate
  )`;
}

/**
 * Queries table existence safely inside the read-only transaction so optional
 * downstream metrics degrade gracefully if inspected on an earlier snapshot.
 */
async function checkOptionalTables(client) {
  const { rows } = await client.query(`
    select
      to_regclass('public.direct_entry_cccd_reconciliations') is not null as has_reconciliations,
      to_regclass('public.direct_entry_current_documents') is not null as has_current_docs,
      to_regclass('public.worker_accounts') is not null as has_worker_accounts,
      to_regclass('public.worker_account_entry_links') is not null as has_worker_links,
      to_regclass('public.salary_advance_requests') is not null as has_salary_advances,
      to_regclass('public.worker_attendance_events') is not null as has_attendance_events,
      to_regclass('public.worker_profiles') is not null as has_worker_profiles,
      to_regclass('public.worker_code_counters') is not null as has_worker_counters,
      to_regclass('public.worker_identity_review_holds') is not null as has_review_holds,
      to_regclass('public.worker_code_aliases') is not null as has_code_aliases,
      to_regclass('public.worker_profile_revisions') is not null as has_profile_revisions,
      pg_catalog.row_security_active('public.direct_entries') as direct_entries_rls_active,
      pg_catalog.row_security_active('public.direct_entry_submissions') as submissions_rls_active,
      exists (
        select 1
        from information_schema.columns
        where table_schema = 'public'
          and table_name = 'direct_entries'
          and column_name = 'worker_id'
      ) as has_entry_worker_id_col,
      coalesce(
        (
          select pg_catalog.has_function_privilege(p.oid, 'EXECUTE')
          from pg_catalog.pg_proc p
          join pg_catalog.pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public'
            and p.proname = 'worker_identity_normalize_cccd_12'
            and pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_raw text'
          limit 1
        ),
        false
      ) as can_exec_normalize_cccd12,
      coalesce(
        (
          select pg_catalog.has_function_privilege(p.oid, 'EXECUTE')
          from pg_catalog.pg_proc p
          join pg_catalog.pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public'
            and p.proname = 'worker_identity_normalize_name'
            and pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_raw text'
          limit 1
        ),
        false
      ) as can_exec_normalize_name
  `);
  return rows[0];
}

/**
 * Fetches pre-masked, SHA-256-hashed per-entry metadata directly from Postgres.
 * Raw CCCDs, CMNDs, DOBs, phones, addresses, and full names never leave SQL.
 */
async function fetchMaskedEntrySignals(client, tables) {
  const qrSelect = tables.has_reconciliations
    ? `coalesce(r.status in ('MATCHED_INITIAL', 'RESOLVED_FROM_QR', 'RESOLVED_EDITED_CCCD'), false) as has_qr_reconciliation,
       r.status as qr_reconciliation_status`
    : `false as has_qr_reconciliation, null::text as qr_reconciliation_status`;
  const qrJoin = tables.has_reconciliations
    ? `left join public.direct_entry_cccd_reconciliations r on r.entry_id = e.entry_id`
    : ``;

  const docsSelect = tables.has_current_docs
    ? `not (coalesce(doc_flags.has_front, false) and coalesce(doc_flags.has_back, false)) as missing_identity_docs`
    : `true as missing_identity_docs`;
  const docsJoin = tables.has_current_docs
    ? `left join lateral (
         select
           bool_or(cd.document_type = 'CCCD_FRONT') as has_front,
           bool_or(cd.document_type = 'CCCD_BACK') as has_back
         from public.direct_entry_current_documents cd
         where cd.candidate_id = e.candidate_id
           and cd.document_type in ('CCCD_FRONT', 'CCCD_BACK')
       ) doc_flags on true`
    : ``;

  const linkSelect = tables.has_worker_links
    ? `exists (
         select 1
         from public.worker_account_entry_links wal
         where wal.entry_id = e.entry_id
           and wal.link_state = 'VERIFIED'
       ) as has_verified_worker_account`
    : `false as has_verified_worker_account`;

  const advanceSelect = tables.has_salary_advances
    ? `exists (
         select 1
         from public.salary_advance_requests sar
         where sar.worker_entry_id = e.entry_id
       ) as has_salary_advance_requests`
    : `false as has_salary_advance_requests`;

  const attendanceSelect = tables.has_attendance_events
    ? `exists (
         select 1
         from public.worker_attendance_events wae
         where wae.entry_id = e.entry_id
       ) as has_attendance_events`
    : `false as has_attendance_events`;

  const workerIdExpr = tables.has_entry_worker_id_col
    ? `e.worker_id::text as existing_worker_id`
    : `null::text as existing_worker_id`;

  const rawNidExpr = `case
          when e.worker_details->'national_id'->>'state' = 'provided'
            then e.worker_details->'national_id'->>'value'
          else null
        end`;

  const cccd12Expr = tables.can_exec_normalize_cccd12
    ? `public.worker_identity_normalize_cccd_12(${rawNidExpr})`
    : `case
          when (${rawNidExpr}) is null then null
          when pg_catalog.regexp_replace((${rawNidExpr}), '[\\s.-]+', '', 'g') ~ '^[0-9]{12}$'
            and pg_catalog.regexp_replace((${rawNidExpr}), '[\\s.-]+', '', 'g') <> '000000000000'
            then pg_catalog.regexp_replace((${rawNidExpr}), '[\\s.-]+', '', 'g')
          else null
        end`;

  const nameNormExpr = tables.can_exec_normalize_name
    ? `public.worker_identity_normalize_name(coalesce(e.worker_details->>'display_name', ''))`
    : `pg_catalog.lower(
          pg_catalog.regexp_replace(
            pg_catalog.btrim(normalize(coalesce(e.worker_details->>'display_name', ''), NFC)),
            '\\s+',
            ' ',
            'g'
          ) collate "und-x-icu"
        )`;

  const sql = `
    with base as (
      select
        e.entry_id::text as entry_id,
        e.employee_code,
        e.project_id,
        to_char(e.first_work_date, 'YYYY-MM-DD') as first_work_date,
        ${workerIdExpr},
        s.state as submission_state,
        (s.state = 'DELETED' or e.deleted_at is not null or e.voided_at is not null) as is_deleted_or_voided,
        coalesce(st.status, 'UNKNOWN') as employment_status,
        case
          when e.worker_details->'national_id'->>'state' = 'provided'
            then nullif(pg_catalog.btrim(coalesce(e.worker_details->'national_id'->>'value', '')), '')
          else null
        end as raw_nid,
        ${cccd12Expr} as cccd_12,
        pg_catalog.encode(
          pg_catalog.sha256(
            pg_catalog.convert_to(coalesce(${nameNormExpr}, ''), 'UTF8')
          ),
          'hex'
        ) as name_norm_hash,
        (pg_catalog.length(pg_catalog.btrim(coalesce(e.worker_details->>'display_name', ''))) > 0) as has_display_name,
        case
          when e.worker_details->'date_of_birth'->>'state' = 'provided'
            then nullif(pg_catalog.btrim(coalesce(e.worker_details->'date_of_birth'->>'value', '')), '')
          else null
        end as raw_dob,
        ${qrSelect},
        ${docsSelect},
        ${linkSelect},
        ${advanceSelect},
        ${attendanceSelect},
        (
          e.first_work_date <= (pg_catalog.now() at time zone 'Asia/Ho_Chi_Minh')::date
          and coalesce(st_eff.status, '') = 'ON'
        ) as is_currently_active_on
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      left join lateral (
        select ev.status
        from public.direct_entry_employment_status_events ev
        where ev.entry_id = e.entry_id
          and not exists (
            select 1
            from public.direct_entry_employment_status_events repl
            where repl.supersedes_event_id = ev.event_id
          )
        order by
          (ev.effective_date <= (pg_catalog.now() at time zone 'Asia/Ho_Chi_Minh')::date) desc,
          ev.effective_date desc,
          ev.version desc
        limit 1
      ) st on true
      left join lateral (
        select ev.status
        from public.direct_entry_employment_status_events ev
        where ev.entry_id = e.entry_id
          and ev.effective_date <= (pg_catalog.now() at time zone 'Asia/Ho_Chi_Minh')::date
          and not exists (
            select 1
            from public.direct_entry_employment_status_events repl
            where repl.supersedes_event_id = ev.event_id
          )
        order by
          ev.effective_date desc,
          ev.version desc
        limit 1
      ) st_eff on true
      ${qrJoin}
      ${docsJoin}
    ),
    normalized as (
      select
        b.*,
        pg_catalog.regexp_replace(coalesce(b.raw_nid, ''), '[\\s.-]+', '', 'g') as cleaned_nid,
        ${legacyWorkerDateSql("b.raw_dob")} as dob_norm
      from base b
    )
    select
      n.entry_id,
      n.employee_code,
      n.project_id,
      n.first_work_date,
      n.existing_worker_id,
      n.submission_state,
      n.is_deleted_or_voided,
      n.employment_status,
      n.is_currently_active_on,
      case
        when n.cccd_12 is not null then 'CCCD_12'
        when n.raw_nid is null then 'MISSING'
        when n.cleaned_nid ~ '^[0-9]{9}$' and n.cleaned_nid <> '000000000' then 'CMND_9'
        else 'INVALID'
      end as id_kind,
      case
        when n.cccd_12 is not null
          then pg_catalog.left(n.cccd_12, 3) || '******' || pg_catalog.right(n.cccd_12, 3)
        when n.raw_nid is null then '<missing>'
        when n.cleaned_nid ~ '^[0-9]{9}$' and n.cleaned_nid <> '000000000'
          then pg_catalog.left(n.cleaned_nid, 3) || '***' || pg_catalog.right(n.cleaned_nid, 3)
        when n.cleaned_nid in ('000000000000', '000000000') then '<invalid:all_zeros>'
        else '<invalid:len=' || pg_catalog.length(n.cleaned_nid)::text || '>'
      end as national_id_masked,
      case
        when n.cccd_12 is not null
          then 'CCCD#' || pg_catalog.left(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(n.cccd_12, 'UTF8')), 'hex'), 8)
        else null
      end as cccd_hash_ref,
      case
        when n.cccd_12 is not null
          then pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to('CCCD_12:' || n.cccd_12, 'UTF8')), 'hex')
        when n.raw_nid is not null and n.cleaned_nid ~ '^[0-9]{9}$' and n.cleaned_nid <> '000000000'
          then pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to('CMND_9:' || n.cleaned_nid, 'UTF8')), 'hex')
        else null
      end as nid_group_hash,
      n.name_norm_hash,
      n.has_display_name,
      (n.dob_norm is not null) as has_dob,
      case
        when n.dob_norm is not null
          then pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(n.dob_norm, 'UTF8')), 'hex')
        else null
      end as dob_hash,
      n.has_qr_reconciliation,
      n.qr_reconciliation_status,
      n.missing_identity_docs,
      n.has_verified_worker_account,
      n.has_salary_advance_requests,
      n.has_attendance_events
    from normalized n
    order by n.first_work_date asc, n.employee_code asc, n.entry_id asc
  `;

  const { rows } = await client.query(sql);
  return rows;
}

async function fetchDownstreamMetrics(client, tables) {
  const safeCount = async (enabled, sql) => {
    if (!enabled) return null;
    const { rows } = await client.query(sql);
    return rows[0] ?? null;
  };

  const directEntries = await safeCount(
    true,
    tables.has_entry_worker_id_col
      ? `select
           count(*)::int as total_rows,
           count(*) filter (where worker_id is null)::int as unmapped_rows,
           count(*) filter (where worker_id is not null)::int as mapped_rows
         from public.direct_entries`
      : `select
           count(*)::int as total_rows,
           count(*)::int as unmapped_rows,
           0::int as mapped_rows
         from public.direct_entries`,
  );
  const workerAccounts = await safeCount(
    tables.has_worker_accounts,
    `select
       count(*)::int as total_accounts,
       count(*) filter (where account_state = 'ACTIVE')::int as active_accounts,
       count(*) filter (where account_state = 'LOCKED')::int as locked_accounts,
       count(*) filter (where account_state = 'PROVISIONING')::int as provisioning_accounts
     from public.worker_accounts`,
  );
  const workerLinks = await safeCount(
    tables.has_worker_links,
    `select
       count(*)::int as total_links,
       count(*) filter (where link_state = 'VERIFIED')::int as verified_links,
       count(*) filter (where link_state = 'NEEDS_RECONCILIATION')::int as needs_reconciliation_links,
       count(*) filter (where link_state = 'REVOKED')::int as revoked_links
     from public.worker_account_entry_links`,
  );
  const salaryAdvances = await safeCount(
    tables.has_salary_advances,
    `select
       count(*)::int as total_requests,
       count(distinct worker_entry_id)::int as distinct_entries
     from public.salary_advance_requests`,
  );
  const attendanceEvents = await safeCount(
    tables.has_attendance_events,
    `select
       count(*)::int as total_events,
       count(distinct entry_id)::int as distinct_entries
     from public.worker_attendance_events`,
  );
  const reconciliations = await safeCount(
    tables.has_reconciliations,
    `select
       count(*)::int as total_rows,
       count(*) filter (where status in ('MATCHED_INITIAL', 'RESOLVED_FROM_QR', 'RESOLVED_EDITED_CCCD'))::int as qr_confirmed_rows,
       count(*) filter (where status = 'MISMATCH')::int as mismatch_rows,
       count(*) filter (where status in ('PENDING', 'QR_UNREADABLE'))::int as pending_or_unreadable_rows
     from public.direct_entry_cccd_reconciliations`,
  );
  const statusEvents = await safeCount(
    true,
    `select
       count(*)::int as total_events,
       count(distinct entry_id)::int as distinct_entries
     from public.direct_entry_employment_status_events`,
  );
  const currentDocs = await safeCount(
    tables.has_current_docs,
    `select
       count(*)::int as total_current_docs,
       count(*) filter (where document_type in ('CCCD_FRONT', 'CCCD_BACK'))::int as identity_docs
     from public.direct_entry_current_documents`,
  );
  const wp = await safeCount(
    tables.has_worker_profiles,
    `select count(*)::int as count from public.worker_profiles`,
  );
  const counter = await safeCount(
    tables.has_worker_counters,
    `select coalesce(max(last_value), 0)::int as last_value from public.worker_code_counters where counter_key = 'NLD'`,
  );
  const holds = await safeCount(
    tables.has_review_holds,
    `select
       count(*) filter (where hold_status = 'OPEN')::int as open_holds,
       count(*) filter (where hold_status = 'RESOLVED')::int as resolved_holds
     from public.worker_identity_review_holds`,
  );
  const aliases = await safeCount(
    tables.has_code_aliases,
    `select count(*)::int as count from public.worker_code_aliases`,
  );
  const revisions = await safeCount(
    tables.has_profile_revisions,
    `select count(*)::int as count from public.worker_profile_revisions`,
  );
  const phase1State = {
    workerProfilesCount: wp?.count ?? 0,
    workerCodeCounterLastValue: counter?.last_value ?? 0,
    openReviewHolds: holds?.open_holds ?? 0,
    resolvedReviewHolds: holds?.resolved_holds ?? 0,
    workerCodeAliasesCount: aliases?.count ?? 0,
    workerProfileRevisionsCount: revisions?.count ?? 0,
  };

  return {
    directEntries,
    workerAccounts,
    workerAccountEntryLinks: workerLinks,
    salaryAdvanceRequests: salaryAdvances,
    workerAttendanceEvents: attendanceEvents,
    cccdReconciliations: reconciliations,
    employmentStatusEvents: statusEvents,
    currentDocuments: currentDocs,
    phase1TablesBeforeApply: phase1State,
  };
}

function buildRowFlags(row, clusterContext = null) {
  const flags = [];
  if (clusterContext?.validMultiEpisodeHistory) flags.push("VALID_MULTI_EPISODE_HISTORY");
  if (clusterContext?.isDuplicateEpisode) flags.push("SUSPECTED_DUPLICATE_EPISODE");
  if (clusterContext?.multiActiveOnProjects && row.is_currently_active_on) {
    flags.push("MULTI_ACTIVE_PROJECTS");
  }
  if (row.missing_identity_docs) flags.push("MISSING_IDENTITY_DOCS");
  if (row.has_qr_reconciliation) flags.push("HAS_QR_RECONCILIATION");
  if (row.has_verified_worker_account) flags.push("HAS_VERIFIED_WORKER_ACCOUNT");
  if (row.has_salary_advance_requests) flags.push("HAS_SALARY_ADVANCE_REQUESTS");
  if (row.has_attendance_events) flags.push("HAS_ATTENDANCE_EVENTS");
  return flags;
}

function classifyEntries(rows) {
  const activeSubmittedRows = [];
  const excludedClassifications = [];

  let unsubmittedDraftCount = 0;
  let deletedOrVoidedCount = 0;
  const activeEmploymentStatusCounts = EMPTY_STATUS_COUNTS();

  for (const row of rows) {
    if (row.is_deleted_or_voided) {
      deletedOrVoidedCount += 1;
      excludedClassifications.push({
        entry_id: row.entry_id,
        employee_code: row.employee_code,
        national_id_masked: row.national_id_masked,
        cccd_hash_ref: row.cccd_hash_ref,
        employment_status: row.employment_status,
        proposed_group_key: null,
        proposed_basis: "DELETED_OR_VOIDED",
        approval_status: "EXCLUDED_DELETED_OR_VOIDED",
        flags: buildRowFlags(row),
      });
      continue;
    }

    if (row.submission_state !== "SUBMITTED") {
      unsubmittedDraftCount += 1;
      excludedClassifications.push({
        entry_id: row.entry_id,
        employee_code: row.employee_code,
        national_id_masked: row.national_id_masked,
        cccd_hash_ref: row.cccd_hash_ref,
        employment_status: row.employment_status,
        proposed_group_key: null,
        proposed_basis: "UNSUBMITTED_DRAFT",
        approval_status: "EXCLUDED_DRAFT",
        flags: buildRowFlags(row),
      });
      continue;
    }

    activeSubmittedRows.push(row);
    const statusKey = EMPLOYMENT_STATUSES.includes(row.employment_status)
      ? row.employment_status
      : "UNKNOWN";
    activeEmploymentStatusCounts[statusKey] += 1;
  }

  // Group active submitted rows by national ID kind.
  const cccd12Groups = new Map();
  const cmnd9Groups = new Map();
  const missingOrInvalidRows = [];

  for (const row of activeSubmittedRows) {
    if (row.id_kind === "CCCD_12") {
      const list = cccd12Groups.get(row.nid_group_hash) ?? [];
      list.push(row);
      cccd12Groups.set(row.nid_group_hash, list);
    } else if (row.id_kind === "CMND_9") {
      const list = cmnd9Groups.get(row.nid_group_hash) ?? [];
      list.push(row);
      cmnd9Groups.set(row.nid_group_hash, list);
    } else {
      missingOrInvalidRows.push(row);
    }
  }

  const sortedCccdKeys = [...cccd12Groups.keys()].sort();
  const sortedCmndKeys = [...cmnd9Groups.keys()].sort();
  missingOrInvalidRows.sort((a, b) => a.entry_id.localeCompare(b.entry_id));

  let seqCccd = 0;
  let seqRev = 0;
  let seqLeg = 0;
  let seqMiss = 0;

  const activeClassifications = [];
  const clusters = [];

  const buckets = {
    PROVISIONAL_SINGLE_CCCD12: 0,
    PROVISIONAL_CLUSTER_CLEAN: 0,
    REVIEW_MISSING_DOB: 0,
    REVIEW_IDENTITY_CONFLICT: 0,
    LEGACY_CMND_9: 0,
    MISSING_OR_INVALID_CCCD: 0,
  };

  const clusterMetrics = {
    sameCccdClusters: 0,
    sameCccdEpisodes: 0,
    multiProjectClusters: 0,
    multiEpisodeHistoryClusters: 0,
    multiActiveOnClusters: 0,
    suspectedDuplicateEpisodeGroups: 0,
    suspectedDuplicateEpisodeRows: 0,
    cleanScreenedClusters: 0,
    cleanWithDobClusters: 0,
    reviewMissingDobClusters: 0,
    reviewPartialMissingDobClusters: 0,
    reviewAllMissingDobClusters: 0,
    reviewIdentityConflictClusters: 0,
  };

  const legacyCmndByStatus = EMPTY_STATUS_COUNTS();
  const missingOrInvalidByStatus = EMPTY_STATUS_COUNTS();

  for (const groupHash of sortedCccdKeys) {
    const groupRows = cccd12Groups.get(groupHash);
    groupRows.sort((a, b) => a.entry_id.localeCompare(b.entry_id));

    if (groupRows.length === 1) {
      const row = groupRows[0];
      buckets.PROVISIONAL_SINGLE_CCCD12 += 1;
      const groupKey = `CAND-CCCD-${pad4(++seqCccd)}`;
      let proposedBasis = "SINGLE_CCCD12_NO_DOB";
      let approvalStatus = "NEEDS_IDENTITY_VERIFICATION";

      if (row.has_qr_reconciliation) {
        proposedBasis = "SINGLE_CCCD12_WITH_QR";
        approvalStatus = "READY_FOR_PROVISIONAL_LINK";
      } else if (row.has_dob) {
        proposedBasis = "SINGLE_CCCD12_PENDING_QR";
        approvalStatus = "READY_IF_QR_CONFIRMS";
      }

      const flags = buildRowFlags(row);
      activeClassifications.push({
        entry_id: row.entry_id,
        employee_code: row.employee_code,
        national_id_masked: row.national_id_masked,
        cccd_hash_ref: row.cccd_hash_ref,
        employment_status: row.employment_status,
        proposed_group_key: groupKey,
        proposed_basis: proposedBasis,
        approval_status: approvalStatus,
        flags,
      });

      clusters.push({
        proposed_group_key: groupKey,
        bucket: "PROVISIONAL_SINGLE_CCCD12",
        id_kind: "CCCD_12",
        national_id_masked: row.national_id_masked,
        cccd_hash_ref: row.cccd_hash_ref,
        episode_count: 1,
        distinct_project_count: 1,
        active_on_project_count: row.is_currently_active_on ? 1 : 0,
        valid_multi_episode_history: false,
        has_suspected_duplicate_episode: false,
        multi_active_on_projects: false,
        proposed_basis: proposedBasis,
        approval_status: approvalStatus,
        hold_reason: null,
        entry_ids: [row.entry_id],
      });
      continue;
    }

    // Multi-episode CCCD-12 cluster (>= 2 active submitted rows)
    clusterMetrics.sameCccdClusters += 1;
    clusterMetrics.sameCccdEpisodes += groupRows.length;

    const distinctNames = new Set(groupRows.map((r) => r.name_norm_hash));
    const hasBlankName = groupRows.some((r) => !r.has_display_name);
    const nonNullDobs = new Set(groupRows.filter((r) => r.has_dob).map((r) => r.dob_hash));
    const missingDobCount = groupRows.filter((r) => !r.has_dob).length;

    const distinctProjects = new Set(groupRows.map((r) => r.project_id));
    const episodeCounts = new Map();
    for (const r of groupRows) {
      const epKey = `${r.project_id}|${r.first_work_date}`;
      episodeCounts.set(epKey, (episodeCounts.get(epKey) ?? 0) + 1);
    }
    const duplicateEpKeys = new Set(
      [...episodeCounts.entries()].filter(([, count]) => count >= 2).map(([k]) => k),
    );
    const activeOnProjects = new Set(
      groupRows.filter((r) => r.is_currently_active_on).map((r) => r.project_id),
    );

    const validMultiEpisodeHistory = episodeCounts.size >= 2;
    const hasSuspectedDuplicateEpisode = duplicateEpKeys.size > 0;
    const multiActiveOnProjects = activeOnProjects.size >= 2;

    if (distinctProjects.size >= 2) clusterMetrics.multiProjectClusters += 1;
    if (validMultiEpisodeHistory) clusterMetrics.multiEpisodeHistoryClusters += 1;
    if (multiActiveOnProjects) clusterMetrics.multiActiveOnClusters += 1;
    if (hasSuspectedDuplicateEpisode) {
      clusterMetrics.suspectedDuplicateEpisodeGroups += duplicateEpKeys.size;
      for (const r of groupRows) {
        if (duplicateEpKeys.has(`${r.project_id}|${r.first_work_date}`)) {
          clusterMetrics.suspectedDuplicateEpisodeRows += 1;
        }
      }
    }

    let bucket;
    let groupKey;
    let proposedBasis;
    let approvalStatus;
    let holdReason = null;

    if (distinctNames.size > 1 || (hasBlankName && groupRows.some((r) => r.has_display_name))) {
      bucket = "REVIEW_IDENTITY_CONFLICT";
      groupKey = `CAND-REV-${pad4(++seqRev)}`;
      proposedBasis = "CONFLICT_NAME_MISMATCH";
      approvalStatus = "HOLD_REVIEW_CONFLICT";
      holdReason = "LEGACY_IDENTITY_CONFLICT";
      clusterMetrics.reviewIdentityConflictClusters += 1;
    } else if (nonNullDobs.size > 1) {
      bucket = "REVIEW_IDENTITY_CONFLICT";
      groupKey = `CAND-REV-${pad4(++seqRev)}`;
      proposedBasis = "CONFLICT_DOB_MISMATCH";
      approvalStatus = "HOLD_REVIEW_CONFLICT";
      holdReason = "LEGACY_IDENTITY_CONFLICT";
      clusterMetrics.reviewIdentityConflictClusters += 1;
    } else if (missingDobCount > 0) {
      bucket = "REVIEW_MISSING_DOB";
      groupKey = `CAND-REV-${pad4(++seqRev)}`;
      proposedBasis = "MISSING_DOB_IN_CLUSTER";
      approvalStatus = "HOLD_MISSING_DOB";
      holdReason = "LEGACY_MISSING_DOB";
      clusterMetrics.reviewMissingDobClusters += 1;
      if (nonNullDobs.size === 0) {
        clusterMetrics.reviewAllMissingDobClusters += 1;
      } else {
        clusterMetrics.reviewPartialMissingDobClusters += 1;
      }
      clusterMetrics.cleanScreenedClusters += 1;
    } else {
      bucket = "PROVISIONAL_CLUSTER_CLEAN";
      groupKey = `CAND-CCCD-${pad4(++seqCccd)}`;
      proposedBasis = "SAME_CCCD12_NAME_DOB_MATCH";
      approvalStatus = "READY_FOR_PROVISIONAL_LINK";
      clusterMetrics.cleanWithDobClusters += 1;
      clusterMetrics.cleanScreenedClusters += 1;
    }

    buckets[bucket] += groupRows.length;

    for (const row of groupRows) {
      const isDuplicateEpisode = duplicateEpKeys.has(`${row.project_id}|${row.first_work_date}`);
      activeClassifications.push({
        entry_id: row.entry_id,
        employee_code: row.employee_code,
        national_id_masked: row.national_id_masked,
        cccd_hash_ref: row.cccd_hash_ref,
        employment_status: row.employment_status,
        proposed_group_key: groupKey,
        proposed_basis: proposedBasis,
        approval_status: approvalStatus,
        flags: buildRowFlags(row, {
          validMultiEpisodeHistory,
          isDuplicateEpisode,
          multiActiveOnProjects,
        }),
      });
    }

    clusters.push({
      proposed_group_key: groupKey,
      bucket,
      id_kind: "CCCD_12",
      national_id_masked: groupRows[0].national_id_masked,
      cccd_hash_ref: groupRows[0].cccd_hash_ref,
      episode_count: groupRows.length,
      distinct_project_count: distinctProjects.size,
      active_on_project_count: activeOnProjects.size,
      valid_multi_episode_history: validMultiEpisodeHistory,
      has_suspected_duplicate_episode: hasSuspectedDuplicateEpisode,
      multi_active_on_projects: multiActiveOnProjects,
      proposed_basis: proposedBasis,
      approval_status: approvalStatus,
      hold_reason: holdReason,
      entry_ids: groupRows.map((r) => r.entry_id),
    });
  }

  for (const cmndHash of sortedCmndKeys) {
    const groupRows = cmnd9Groups.get(cmndHash);
    groupRows.sort((a, b) => a.entry_id.localeCompare(b.entry_id));
    const groupKey = `CAND-LEG-${pad4(++seqLeg)}`;
    buckets.LEGACY_CMND_9 += groupRows.length;

    for (const row of groupRows) {
      const st = EMPLOYMENT_STATUSES.includes(row.employment_status)
        ? row.employment_status
        : "UNKNOWN";
      legacyCmndByStatus[st] += 1;

      activeClassifications.push({
        entry_id: row.entry_id,
        employee_code: row.employee_code,
        national_id_masked: row.national_id_masked,
        cccd_hash_ref: row.cccd_hash_ref,
        employment_status: row.employment_status,
        proposed_group_key: groupKey,
        proposed_basis: "LEGACY_CMND_9",
        approval_status: "HOLD_LEGACY_CCCD",
        flags: buildRowFlags(row),
      });
    }

    clusters.push({
      proposed_group_key: groupKey,
      bucket: "LEGACY_CMND_9",
      id_kind: "CMND_9",
      national_id_masked: groupRows[0].national_id_masked,
      cccd_hash_ref: null,
      episode_count: groupRows.length,
      distinct_project_count: new Set(groupRows.map((r) => r.project_id)).size,
      active_on_project_count: new Set(
        groupRows.filter((r) => r.is_currently_active_on).map((r) => r.project_id),
      ).size,
      valid_multi_episode_history: groupRows.length >= 2,
      has_suspected_duplicate_episode: false,
      multi_active_on_projects: false,
      proposed_basis: "LEGACY_CMND_9",
      approval_status: "HOLD_LEGACY_CCCD",
      hold_reason: null,
      entry_ids: groupRows.map((r) => r.entry_id),
    });
  }

  for (const row of missingOrInvalidRows) {
    const groupKey = `CAND-MISS-${pad4(++seqMiss)}`;
    buckets.MISSING_OR_INVALID_CCCD += 1;
    const st = EMPLOYMENT_STATUSES.includes(row.employment_status)
      ? row.employment_status
      : "UNKNOWN";
    missingOrInvalidByStatus[st] += 1;

    activeClassifications.push({
      entry_id: row.entry_id,
      employee_code: row.employee_code,
      national_id_masked: row.national_id_masked,
      cccd_hash_ref: null,
      employment_status: row.employment_status,
      proposed_group_key: groupKey,
      proposed_basis: "MISSING_OR_INVALID_CCCD",
      approval_status: "NEEDS_IDENTITY_VERIFICATION",
      flags: buildRowFlags(row),
    });

    clusters.push({
      proposed_group_key: groupKey,
      bucket: "MISSING_OR_INVALID_CCCD",
      id_kind: row.id_kind,
      national_id_masked: row.national_id_masked,
      cccd_hash_ref: null,
      episode_count: 1,
      distinct_project_count: 1,
      active_on_project_count: row.is_currently_active_on ? 1 : 0,
      valid_multi_episode_history: false,
      has_suspected_duplicate_episode: false,
      multi_active_on_projects: false,
      proposed_basis: "MISSING_OR_INVALID_CCCD",
      approval_status: "NEEDS_IDENTITY_VERIFICATION",
      hold_reason: null,
      entry_ids: [row.entry_id],
    });
  }

  const rowClassifications = [...activeClassifications, ...excludedClassifications].sort((a, b) =>
    a.entry_id.localeCompare(b.entry_id),
  );

  const readyProvisionalGroups = clusters.filter(
    (c) =>
      c.bucket === "PROVISIONAL_SINGLE_CCCD12" || c.bucket === "PROVISIONAL_CLUSTER_CLEAN",
  );
  const readyProvisionalAliases = readyProvisionalGroups.reduce(
    (acc, c) => acc + c.episode_count,
    0,
  );
  const holdGroups = clusters.filter(
    (c) => c.bucket === "REVIEW_IDENTITY_CONFLICT" || c.bucket === "REVIEW_MISSING_DOB",
  );

  const summary = {
    totalRows: rows.length,
    activeSubmitted: activeSubmittedRows.length,
    activeSubmittedByEmploymentStatus: activeEmploymentStatusCounts,
    unsubmittedDraft: unsubmittedDraftCount,
    deletedOrVoided: deletedOrVoidedCount,
    activeBuckets: buckets,
    clusterMetrics,
    legacyCmnd9ByEmploymentStatus: legacyCmndByStatus,
    missingOrInvalidByEmploymentStatus: missingOrInvalidByStatus,
    projected: {
      projected_root_profiles: readyProvisionalGroups.length,
      projected_root_profiles_with_qr_verified: clusters.filter(
        (c) =>
          c.bucket === "PROVISIONAL_SINGLE_CCCD12" &&
          c.proposed_basis === "SINGLE_CCCD12_WITH_QR",
      ).length,
      projected_root_profiles_if_holds_resolved:
        readyProvisionalGroups.length + holdGroups.length + sortedCmndKeys.length + missingOrInvalidRows.length,
      preserved_direct_entries: activeSubmittedRows.length,
      projected_aliases: readyProvisionalAliases,
      projected_aliases_if_all_active_mapped: activeSubmittedRows.length,
      pending_review_holds: holdGroups.length,
      pending_review_holds_by_reason: {
        LEGACY_IDENTITY_CONFLICT: clusterMetrics.reviewIdentityConflictClusters,
        LEGACY_MISSING_DOB: clusterMetrics.reviewMissingDobClusters,
      },
      suspected_duplicate_episodes: clusterMetrics.suspectedDuplicateEpisodeRows,
      suspected_duplicate_episode_groups: clusterMetrics.suspectedDuplicateEpisodeGroups,
    },
  };

  return { rowClassifications, clusters, summary };
}

function buildBaselineComparison(summary, sourceMode) {
  const b = T0_UAT_BASELINE_2026_12_05;
  const current = {
    totalRows: summary.totalRows,
    activeSubmitted: summary.activeSubmitted,
    activeOn: summary.activeSubmittedByEmploymentStatus.ON,
    activeOff: summary.activeSubmittedByEmploymentStatus.OFF,
    activeUnconfirmed: summary.activeSubmittedByEmploymentStatus.UNCONFIRMED,
    unsubmittedDraft: summary.unsubmittedDraft,
    deletedOrVoided: summary.deletedOrVoided,
    sameCccdClusters: summary.clusterMetrics.sameCccdClusters,
    sameCccdEpisodes: summary.clusterMetrics.sameCccdEpisodes,
    multiProjectClusters: summary.clusterMetrics.multiProjectClusters,
    multiActiveOnClusters: summary.clusterMetrics.multiActiveOnClusters,
    identityConflictClusters: summary.clusterMetrics.reviewIdentityConflictClusters,
    cleanScreenedClusters: summary.clusterMetrics.cleanScreenedClusters,
    cleanScreenedMissingDobClusters: summary.clusterMetrics.reviewMissingDobClusters,
    missingCccdSubmitted: summary.activeBuckets.MISSING_OR_INVALID_CCCD,
    cmnd9Submitted: summary.activeBuckets.LEGACY_CMND_9,
  };

  const baselineFlat = {
    totalRows: b.totalRows,
    activeSubmitted: b.activeSubmitted,
    activeOn: b.activeSubmittedByEmploymentStatus.ON,
    activeOff: b.activeSubmittedByEmploymentStatus.OFF,
    activeUnconfirmed: b.activeSubmittedByEmploymentStatus.UNCONFIRMED,
    unsubmittedDraft: b.unsubmittedDraft,
    deletedOrVoided: b.deletedOrVoided,
    sameCccdClusters: b.sameCccdClusters,
    sameCccdEpisodes: b.sameCccdEpisodes,
    multiProjectClusters: b.multiProjectClusters,
    multiActiveOnClusters: b.multiActiveOnClusters,
    identityConflictClusters: b.identityConflictClusters,
    cleanScreenedClusters: b.cleanScreenedClusters,
    cleanScreenedMissingDobClusters: b.cleanScreenedMissingDobClusters,
    missingCccdSubmitted: b.missingCccdSubmitted,
    cmnd9Submitted: b.cmnd9Submitted,
  };

  const delta = Object.fromEntries(
    Object.keys(baselineFlat).map((k) => [k, current[k] - baselineFlat[k]]),
  );

  const note =
    sourceMode === "fixture"
      ? "Running against isolated `--fixture` synthetic PG18 dataset; counts are deterministic test-coverage fixtures and intentionally differ from T0's 05/12/2026 live UAT baseline."
      : "Running against live/target PostgreSQL snapshot; non-zero deltas vs T0's 05/12/2026 UAT baseline reflect entries, voids, or corrections occurring after baseline capture.";

  const criteriaNotes = [
    "Name comparison uses worker_identity_normalize_name (Unicode NFC, whitespace-collapsed, lower-cased with COLLATE \"und-x-icu\", preserving Vietnamese diacritics) across all database collations including COLLATE \"C\".",
    "Dry-run partitions all multi-episode CCCD-12 clusters exhaustively into conflict (name or distinct DOB mismatch), missing DOB (partial or total), and clean-with-DOB; T0's 05/12/2026 baseline reported 271 conflicts + 188 initial-screened (of which 37 partial missing DOB) + 34 uncategorized clusters out of 493.",
    "Phase 2 precondition: before enabling new profile creation, worker_identity_review_holds must be seeded from approved dry-run holds OR Phase 2 lookup/save must also scan unreconciled direct_entries clusters.",
  ];

  return {
    baselineCapturedAt: b.capturedAt,
    sourceMode,
    baseline: baselineFlat,
    current,
    delta,
    criteriaNotes,
    note,
  };
}

export const MAPPING_CORRECTION_RUNBOOK = [
  "1. Fix a mis-linked `direct_entries` row (`hrp-YYYY-NNNNNN`) without losing `entry_id` or legacy lookup:",
  "   - Begin a transaction (`BEGIN`), and if resolving an OPEN hold set `SET LOCAL app.worker_identity_resolving_hold = 'true'`.",
  "   - Create or locate the target `public.worker_profiles` row (via `worker_identity_create_profile_guarded(..., p_source_flow => 'MAPPING_CORRECTION')` when creating a new profile).",
  "   - Update `public.direct_entries.worker_id` to the corrected `worker_id` (never delete or modify `entry_id` or `employee_code`).",
  "   - Update `public.worker_code_aliases` (`alias_code = employee_code`, `alias_kind = 'LEGACY_ENTRY_CODE'`): set `worker_id = <new_worker_id>`, `reassigned_from_worker_id = <old_worker_id>`, `reassigned_at = now()`, `reassigned_by_user_id = <actor>`, `reassignment_reason = <reason>`, keeping `is_active = true` and `entry_id` intact so `worker_identity_resolve_code(employee_code)` resolves to the new `NLD-xxxxxxx`.",
  "   - Bump `worker_profiles.version` and append immutable `public.worker_profile_revisions` rows (`source_flow = 'MAPPING_CORRECTION'`, `before_snapshot`, `after_snapshot`, `changed_fields`, `reason_id`/`reason_note`).",
  "2. Merge two duplicate `worker_profiles` (`W_OLD -> W_SURVIVING`) preserving all codes & history:",
  "   - Re-point `public.direct_entries.worker_id` from `W_OLD` to `W_SURVIVING`.",
  "   - Re-point active `public.worker_code_aliases` rows (`LEGACY_ENTRY_CODE` and prior `MERGED_WORKER_CODE`) from `W_OLD` to `W_SURVIVING`, recording `reassigned_from_worker_id = W_OLD`, `reassigned_at = now()`, `reassigned_by_user_id`, `reassignment_reason`.",
  "   - Insert `MERGED_WORKER_CODE` alias in `public.worker_code_aliases` (`alias_code = W_OLD.worker_code`, `worker_id = W_SURVIVING.worker_id`, `entry_id = null`, `is_active = true`).",
  "   - Set `W_OLD.merged_into_worker_id = W_SURVIVING.worker_id` and bump `version` (never modify `worker_code`; protected by `WORKER_CODE_IMMUTABLE`).",
  "   - Append immutable `public.worker_profile_revisions` rows (`source_flow = 'RECONCILE_MERGE'`) for both `W_OLD` and `W_SURVIVING`, and update any OPEN `public.worker_identity_review_holds` row to `hold_status = 'RESOLVED'`, `resolved_worker_id = W_SURVIVING.worker_id`, `resolved_at = now()`.",
  "   - Verify `public.worker_identity_resolve_code(W_OLD.worker_code)` and `public.worker_identity_resolve_code('hrp-YYYY-NNNNNN')` both return `W_SURVIVING.worker_code`.",
].join("\n");

/**
 * Executes the Phase 1 Worker Identity read-only dry-run against an open `pg` client.
 */
export async function runWorkerIdentityDryRun(client, options = {}) {
  const sourceMode = options.sourceMode ?? "database";
  const generatedAt = new Date().toISOString();

  await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await client.query("SET LOCAL default_transaction_read_only = on");
  await client.query("SET LOCAL statement_timeout = '30s'");

  let tables;
  let rows;
  let downstreamMetrics;
  try {
    tables = await checkOptionalTables(client);
    if (tables.direct_entries_rls_active || tables.submissions_rls_active) {
      throw new Error(
        "DRY_RUN_RLS_ACTIVE: current PostgreSQL role does not bypass RLS on direct_entries/direct_entry_submissions. Run with a read-only role that has BYPASSRLS so inventory counts are not silently filtered to 0.",
      );
    }
    rows = await fetchMaskedEntrySignals(client, tables);
    downstreamMetrics = await fetchDownstreamMetrics(client, tables);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }

  const { rowClassifications, clusters, summary } = classifyEntries(rows);
  const baselineComparison = buildBaselineComparison(summary, sourceMode);

  return {
    schemaVersion: "worker-identity-phase1-dry-run/1.0",
    readOnlyVerified: true,
    transactionIsolation: "REPEATABLE READ READ ONLY",
    sourceMode,
    generatedAt,
    notes: {
      cleanClusterVerificationCaveat:
        "PROVISIONAL_CLUSTER_CLEAN confirms matching normalized name (Vietnamese diacritics preserved via worker_identity_normalize_name) and matching valid DOB across episodes; upgrading identity_status to VERIFIED still requires approved identity docs (CCCD_FRONT + CCCD_BACK) and/or QR reconciliation.",
    },
    summary,
    baselineComparison,
    downstreamMetrics,
    clusters,
    rowClassifications,
    runbook: MAPPING_CORRECTION_RUNBOOK,
  };
}

/**
 * Renders a concise, PII-safe Markdown report + summary JSON block.
 */
export function renderDryRunMarkdown(report) {
  const { summary, baselineComparison, downstreamMetrics, clusters, rowClassifications } = report;
  const s = summary;
  const cmp = baselineComparison;

  const lines = [
    "# Phase 1 Worker Identity — Read-Only Dry-Run Report",
    "",
    `- **Source Mode**: \`${report.sourceMode}\``,
    `- **Generated At**: \`${report.generatedAt}\``,
    `- **Read-Only Snapshot**: \`${report.readOnlyVerified}\` (\`${report.transactionIsolation}\`, zero mutations, \`NLD-\` counter untouched: \`${downstreamMetrics.phase1TablesBeforeApply.workerCodeCounterLastValue}\`, \`worker_profiles\`: \`${downstreamMetrics.phase1TablesBeforeApply.workerProfilesCount}\`)`,
    "",
    "> **Important**: " + report.notes.cleanClusterVerificationCaveat,
    "",
    "## 1. Row Lifecycle & Active Bucket Summary",
    "",
    "| Metric | Count |",
    "| --- | ---: |",
    `| Total \`direct_entries\` rows | ${s.totalRows} |`,
    `| Active submitted (\`SUBMITTED\`, not deleted/voided) | ${s.activeSubmitted} |`,
    `| Active submitted — \`ON\` / \`OFF\` / \`UNCONFIRMED\` / \`UNKNOWN\` | ${s.activeSubmittedByEmploymentStatus.ON} / ${s.activeSubmittedByEmploymentStatus.OFF} / ${s.activeSubmittedByEmploymentStatus.UNCONFIRMED} / ${s.activeSubmittedByEmploymentStatus.UNKNOWN} |`,
    `| Unsubmitted draft/review (\`DRAFT\` / \`REVIEW\`) | ${s.unsubmittedDraft} |`,
    `| Deleted or voided | ${s.deletedOrVoided} |`,
    "",
    "### Active Submitted Classification Buckets (Entries)",
    "",
    "| Bucket | Entries | Notes |",
    "| --- | ---: | --- |",
    `| \`PROVISIONAL_SINGLE_CCCD12\` | ${s.activeBuckets.PROVISIONAL_SINGLE_CCCD12} | Single active submitted episode per CCCD-12 |`,
    `| \`PROVISIONAL_CLUSTER_CLEAN\` | ${s.activeBuckets.PROVISIONAL_CLUSTER_CLEAN} | Same CCCD-12, matching NFC name & non-null DOB (doc/QR still required for \`VERIFIED\`) |`,
    `| \`REVIEW_MISSING_DOB\` | ${s.activeBuckets.REVIEW_MISSING_DOB} | Same CCCD-12, matching name, >=1 row with a missing or invalid DOB |`,
    `| \`REVIEW_IDENTITY_CONFLICT\` | ${s.activeBuckets.REVIEW_IDENTITY_CONFLICT} | Same CCCD-12, conflicting normalized name or DOB (requires \`OPEN\` hold) |`,
    `| \`LEGACY_CMND_9\` | ${s.activeBuckets.LEGACY_CMND_9} | ON: ${s.legacyCmnd9ByEmploymentStatus.ON}, OFF: ${s.legacyCmnd9ByEmploymentStatus.OFF}, UNCONFIRMED: ${s.legacyCmnd9ByEmploymentStatus.UNCONFIRMED}, UNKNOWN: ${s.legacyCmnd9ByEmploymentStatus.UNKNOWN} |`,
    `| \`MISSING_OR_INVALID_CCCD\` | ${s.activeBuckets.MISSING_OR_INVALID_CCCD} | ON: ${s.missingOrInvalidByEmploymentStatus.ON}, OFF: ${s.missingOrInvalidByEmploymentStatus.OFF}, UNCONFIRMED: ${s.missingOrInvalidByEmploymentStatus.UNCONFIRMED}, UNKNOWN: ${s.missingOrInvalidByEmploymentStatus.UNKNOWN} |`,
    "",
    "### Multi-Episode vs Suspected Duplicate vs Multi-Active ON",
    "",
    `- Multi-episode CCCD-12 clusters (>=2 rows): **${s.clusterMetrics.sameCccdClusters}** clusters (**${s.clusterMetrics.sameCccdEpisodes}** episodes)`,
    `- Multi-project clusters (>=2 distinct \`project_id\`): **${s.clusterMetrics.multiProjectClusters}**`,
    `- Valid multi-episode history clusters (>=2 distinct \`project_id + first_work_date\`): **${s.clusterMetrics.multiEpisodeHistoryClusters}**`,
    `- Multi-active \`ON\` clusters (>=2 distinct \`project_id\` currently \`ON\`): **${s.clusterMetrics.multiActiveOnClusters}**`,
    `- Suspected duplicate episodes (same \`cccd_12 + project_id + first_work_date\`, >=2 rows): **${s.clusterMetrics.suspectedDuplicateEpisodeGroups}** groups (**${s.clusterMetrics.suspectedDuplicateEpisodeRows}** rows)`,
    "",
    "## 2. Side-by-Side vs T0 05/12/2026 UAT Baseline",
    "",
    `> ${cmp.note}`,
    ...(cmp.criteriaNotes ?? []).map((n) => `> - ${n}`),
    "",
    "| Metric | T0 Baseline (05/12/2026) | Current Run | Delta |",
    "| --- | ---: | ---: | ---: |",
    ...[
      ["totalRows", "Total rows"],
      ["activeSubmitted", "Active submitted"],
      ["activeOn", "Active ON"],
      ["activeOff", "Active OFF"],
      ["activeUnconfirmed", "Active UNCONFIRMED"],
      ["unsubmittedDraft", "Unsubmitted draft/review"],
      ["deletedOrVoided", "Deleted or voided"],
      ["sameCccdClusters", "Same-CCCD clusters (>=2 rows)"],
      ["sameCccdEpisodes", "Episodes in same-CCCD clusters"],
      ["multiProjectClusters", "Multi-project clusters"],
      ["multiActiveOnClusters", "Multi-active ON clusters"],
      ["identityConflictClusters", "Identity conflict clusters"],
      ["cleanScreenedClusters", "Clean screened clusters (incl. missing DOB)"],
      ["cleanScreenedMissingDobClusters", "Clean screened w/ missing DOB"],
      ["missingCccdSubmitted", "Missing/invalid CCCD (submitted)"],
      ["cmnd9Submitted", "Legacy 9-digit CMND (submitted)"],
    ].map(
      ([k, label]) =>
        `| ${label} | ${cmp.baseline[k]} | ${cmp.current[k]} | ${cmp.delta[k] >= 0 ? `+${cmp.delta[k]}` : cmp.delta[k]} |`,
    ),
    "",
    "## 3. Projected Phase 1 Backfill & Downstream Impact",
    "",
    `- \`projected_root_profiles\` (ready provisional): **${s.projected.projected_root_profiles}** (if holds & legacy resolved: **${s.projected.projected_root_profiles_if_holds_resolved}**)`,
    `- \`preserved_direct_entries\`: **${s.projected.preserved_direct_entries}** (zero rows deleted/merged away)`,
    `- \`projected_aliases\` (ready provisional \`LEGACY_ENTRY_CODE\`): **${s.projected.projected_aliases}** (all active submitted: **${s.projected.projected_aliases_if_all_active_mapped}**)`,
    `- \`pending_review_holds\`: **${s.projected.pending_review_holds}** (\`LEGACY_IDENTITY_CONFLICT\`: ${s.projected.pending_review_holds_by_reason.LEGACY_IDENTITY_CONFLICT}, \`LEGACY_MISSING_DOB\`: ${s.projected.pending_review_holds_by_reason.LEGACY_MISSING_DOB})`,
    `- \`suspected_duplicate_episodes\`: **${s.projected.suspected_duplicate_episodes}** rows across **${s.projected.suspected_duplicate_episode_groups}** groups`,
    "",
    "### Downstream Tables Snapshot (Current DB)",
    "",
    `- \`direct_entries\`: total=${downstreamMetrics.directEntries?.total_rows ?? "n/a"}, unmapped(\`worker_id IS NULL\`)=${downstreamMetrics.directEntries?.unmapped_rows ?? "n/a"}, mapped=${downstreamMetrics.directEntries?.mapped_rows ?? "n/a"}`,
    `- \`worker_accounts\`: total=${downstreamMetrics.workerAccounts?.total_accounts ?? "n/a"} (ACTIVE=${downstreamMetrics.workerAccounts?.active_accounts ?? "n/a"}, LOCKED=${downstreamMetrics.workerAccounts?.locked_accounts ?? "n/a"}, PROVISIONING=${downstreamMetrics.workerAccounts?.provisioning_accounts ?? "n/a"})`,
    `- \`worker_account_entry_links\`: total=${downstreamMetrics.workerAccountEntryLinks?.total_links ?? "n/a"} (VERIFIED=${downstreamMetrics.workerAccountEntryLinks?.verified_links ?? "n/a"})`,
    `- \`salary_advance_requests\`: total=${downstreamMetrics.salaryAdvanceRequests?.total_requests ?? "n/a"} across ${downstreamMetrics.salaryAdvanceRequests?.distinct_entries ?? "n/a"} entries`,
    `- \`worker_attendance_events\`: total=${downstreamMetrics.workerAttendanceEvents?.total_events ?? "n/a"} across ${downstreamMetrics.workerAttendanceEvents?.distinct_entries ?? "n/a"} entries`,
    `- \`direct_entry_cccd_reconciliations\`: total=${downstreamMetrics.cccdReconciliations?.total_rows ?? "n/a"} (confirmed=${downstreamMetrics.cccdReconciliations?.qr_confirmed_rows ?? "n/a"}, mismatch=${downstreamMetrics.cccdReconciliations?.mismatch_rows ?? "n/a"})`,
    "",
    "## 4. Candidate Groups (PII-Masked)",
    "",
    "| Group Key | Bucket | Masked ID | Hash Ref | Episodes | Basis | Approval Status |",
    "| --- | --- | --- | --- | ---: | --- | --- |",
    ...clusters.map(
      (c) =>
        `| \`${c.proposed_group_key}\` | \`${c.bucket}\` | \`${c.national_id_masked}\` | \`${c.cccd_hash_ref ?? "-"}\` | ${c.episode_count} | \`${c.proposed_basis}\` | \`${c.approval_status}\` |`,
    ),
    "",
    "## 5. Entry Classifications (PII-Masked)",
    "",
    "| Employee Code | Masked ID | Hash Ref | Status | Group Key | Basis | Approval Status | Flags |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rowClassifications.map(
      (r) =>
        `| \`${r.employee_code}\` | \`${r.national_id_masked}\` | \`${r.cccd_hash_ref ?? "-"}\` | \`${r.employment_status}\` | \`${r.proposed_group_key ?? "-"}\` | \`${r.proposed_basis}\` | \`${r.approval_status}\` | ${r.flags.length ? r.flags.map((f) => `\`${f}\``).join(", ") : "-"} |`,
    ),
    "",
    "## 6. Mapping Correction Runbook",
    "",
    report.runbook,
    "",
    "## 7. Summary JSON",
    "",
    "```json",
    JSON.stringify(
      {
        schemaVersion: report.schemaVersion,
        readOnlyVerified: report.readOnlyVerified,
        sourceMode: report.sourceMode,
        summary: report.summary,
        baselineComparison: report.baselineComparison,
        downstreamMetrics: report.downstreamMetrics,
      },
      null,
      2,
    ),
    "```",
    "",
  ];

  return lines.join("\n");
}

/**
 * Seeds a realistic, deterministic multi-case synthetic dataset into a migrated PG18 DB
 * covering every Phase 1 dry-run classification, cluster conflict, lifecycle, and downstream link.
 */
export async function seedWorkerIdentityDryRunFixture(client) {
  // Use hex prefix 'face' in the 12-char node segment so UUIDs never resemble 12-digit CCCDs.
  let uid = 1;
  const fxUuid = () => `a1b20000-0000-4000-8000-face${String(uid++).padStart(8, "0")}`;

  const authUserId = fxUuid();
  const appUserId = fxUuid();
  const recruiterId = fxUuid();
  const teamId = fxUuid();
  const reasonId = fxUuid();

  await client.query("insert into auth.users (id, email) values ($1::uuid, 'fixture@c.vn')", [
    authUserId,
  ]);
  await client.query(
    `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
     values ($1::uuid, $2::uuid, 'Fixture Operator', true, true, 1)`,
    [appUserId, authUserId],
  );
  await client.query(
    `insert into public.recruiters (recruiter_id, display_name, active, version)
     values ($1::uuid, 'Fixture Recruiter', true, 1)`,
    [recruiterId],
  );
  await client.query(
    `insert into public.teams (team_id, code, display_name, active, version)
     values ($1::uuid, 'TEAM_FX', 'Team Fixture', true, 1)`,
    [teamId],
  );
  await client.query(
    `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from)
     values ($1::uuid, 'hrp', '2026-01-01')`,
    [recruiterId],
  );
  await client.query(
    `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from)
     values ($1::uuid, $2::uuid, '2026-01-01')`,
    [recruiterId, teamId],
  );
  await client.query(
    `insert into public.direct_entry_projects (project_id, display_name, active, version)
     values
       ('prj_alpha', 'Project Alpha', true, 1),
       ('prj_beta', 'Project Beta', true, 1)`,
  );
  await client.query(
    `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
     values ($1::uuid, $2::uuid, 'Fixture reason')`,
    [reasonId, appUserId],
  );

  const submissions = {
    SUBMITTED: fxUuid(),
    DRAFT: fxUuid(),
    REVIEW: fxUuid(),
    DELETED: fxUuid(),
  };
  await client.query(
    `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at)
     values
       ($1::uuid, $5::uuid, 'SUBMITTED', '2026-10-01T00:00:00Z'),
       ($2::uuid, $5::uuid, 'DRAFT', null),
       ($3::uuid, $5::uuid, 'REVIEW', null),
       ($4::uuid, $5::uuid, 'DELETED', null)`,
    [submissions.SUBMITTED, submissions.DRAFT, submissions.REVIEW, submissions.DELETED, appUserId],
  );

  let empSeq = 1;
  const insertEntry = async ({
    submissionState = "SUBMITTED",
    projectId = "prj_alpha",
    firstWorkDate = "2026-10-01",
    displayName,
    nationalId,
    dob = { state: "provided", value: "1995-05-05" },
    employmentStatus = "ON",
    deletedAt = null,
    voidedAt = null,
    withDocs = false,
    qrMatched = false,
  }) => {
    const candidateId = fxUuid();
    const entryId = fxUuid();
    const empCode = `hrp-2026-${String(empSeq++).padStart(6, "0")}`;

    await client.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [
      candidateId,
    ]);
    await client.query(
      `insert into public.direct_entries (
         entry_id, submission_id, candidate_id, created_by_user_id,
         project_id, first_work_date, employee_code, worker_details,
         recruiter_id, team_id, provider_type, labor_type, version,
         deleted_at, voided_at, voided_by_user_id, void_reason_id
       ) values (
         $1::uuid, $2::uuid, $3::uuid, $4::uuid,
         $5, $6::date, $7, $8::jsonb,
         $9::uuid, $10::uuid, 'hrp', 'TEMPORARY', 1,
         $11::timestamptz, $12::timestamptz, $13::uuid, $14::uuid
       )`,
      [
        entryId,
        submissions[submissionState],
        candidateId,
        appUserId,
        projectId,
        firstWorkDate,
        empCode,
        JSON.stringify({
          display_name: displayName,
          date_of_birth: dob,
          national_id: nationalId,
          address: { state: "provided", value: "Hà Nội" },
          phone: { state: "provided", value: "0900000001" },
        }),
        recruiterId,
        teamId,
        deletedAt,
        voidedAt,
        voidedAt ? appUserId : null,
        voidedAt ? reasonId : null,
      ],
    );

    if (employmentStatus) {
      await client.query(
        `insert into public.direct_entry_employment_status_events (
           entry_id, status, effective_date, version, actor_user_id, reason_id
         ) values ($1::uuid, 'UNCONFIRMED', $2::date, 1, $3::uuid, $4::uuid)`,
        [entryId, firstWorkDate, appUserId, reasonId],
      );
      if (employmentStatus !== "UNCONFIRMED") {
        await client.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, leave_date, leave_reason_text,
             version, actor_user_id, reason_id
           ) values ($1::uuid, $2, $3::date, $4::date, $5, 2, $6::uuid, $7::uuid)`,
          [
            entryId,
            employmentStatus,
            firstWorkDate,
            employmentStatus === "OFF" ? firstWorkDate : null,
            employmentStatus === "OFF" ? "Nghỉ việc fixture" : null,
            appUserId,
            reasonId,
          ],
        );
      }
    }

    let frontDocId = null;
    if (withDocs) {
      for (const docType of ["CCCD_FRONT", "CCCD_BACK"]) {
        const docId = fxUuid();
        if (docType === "CCCD_FRONT") frontDocId = docId;
        await client.query(
          `insert into public.direct_entry_document_versions (
             document_id, candidate_id, document_type, version, idempotency_key,
             checksum_sha256, size_bytes, mime_type, storage_key,
             upload_status, scan_status, attempts, created_by_user_id
           ) values (
             $1::uuid, $2::uuid, $3, 1, $4,
             $5, 1024, 'image/jpeg', $6,
             'READY', 'CLEAN', 1, $7::uuid
           )`,
          [
            docId,
            candidateId,
            docType,
            `idem-${docId}`,
            "a".repeat(64),
            `p1.6/${candidateId}/${docType}/1/${docId}`,
            appUserId,
          ],
        );
        await client.query(
          `insert into public.direct_entry_document_events (
             document_id, version, idempotency_key, request_hash,
             upload_status, scan_status, validation_status, attempts
           ) values ($1::uuid, 1, $2, $3, 'READY', 'CLEAN', 'VALIDATED', 1)`,
          [docId, `ev-${docId}`, "b".repeat(64)],
        );
      }
    }

    if (qrMatched && nationalId.state === "provided") {
      await client.query(
        `insert into public.direct_entry_cccd_reconciliations (
           entry_id, candidate_id, status, entered_national_id, qr_national_id,
           matched_document_id, matched_document_type, matched_document_version,
           resolved_at, resolved_by_user_id, resolution_action
         ) values (
           $1::uuid, $2::uuid, 'MATCHED_INITIAL', $3, $3,
           $4::uuid, 'CCCD_FRONT', 1, now(), $5::uuid, 'AUTO_MATCHED_INITIAL'
         )`,
        [entryId, candidateId, nationalId.value, frontDocId, appUserId],
      );
    }

    return { entryId, candidateId, empCode };
  };

  // 1. Single CCCD-12 with leading zero + docs + QR
  await insertEntry({
    displayName: "Nguyễn Thị Đơn QR",
    nationalId: { state: "provided", value: "001095000101" },
    withDocs: true,
    qrMatched: true,
  });

  // 2. Single CCCD-12 with leading zero + DOB + NO QR + missing docs
  await insertEntry({
    displayName: "Trần Văn Đơn Chờ QR",
    nationalId: { state: "provided", value: "001095000102" },
  });

  // 3. Single CCCD-12 without DOB & without QR
  await insertEntry({
    displayName: "Lê Văn Đơn Thiếu Sinh",
    nationalId: { state: "provided", value: "001095000103" },
    dob: { state: "omitted" },
    employmentStatus: "OFF",
  });

  // 4. Clean multi-project re-hire cluster (NFC/NFD name equivalence + downstream references)
  const cleanEp1 = await insertEntry({
    projectId: "prj_alpha",
    firstWorkDate: "2026-09-01",
    displayName: "Nguyễn Văn An",
    nationalId: { state: "provided", value: "001095000201" },
    dob: { state: "provided", value: "1994-03-15" },
    employmentStatus: "OFF",
    withDocs: true,
  });
  const cleanEp2 = await insertEntry({
    projectId: "prj_beta",
    firstWorkDate: "2026-10-01",
    displayName: "  Nguyê\u0303n   Văn   An  ",
    nationalId: { state: "provided", value: "001095000201" },
    dob: { state: "provided", value: "1994-03-15" },
    employmentStatus: "ON",
    withDocs: true,
  });

  const workerAccountId = fxUuid();
  await client.query(
    `insert into public.worker_accounts (
       worker_account_id, cccd_normalized, cccd_last4, internal_login_code, display_name, account_state
     ) values ($1::uuid, '001095000201', '0201', 'nld_0123456789abcdef0123456789abcdef', 'Nguyễn Văn An', 'PROVISIONING')`,
    [workerAccountId],
  );
  await client.query(
    `insert into public.worker_account_entry_links (
       worker_account_id, entry_id, link_state, verified_cccd_snapshot, verified_entry_version, verified_at, verified_by_app_user_id
     ) values ($1::uuid, $2::uuid, 'VERIFIED', '001095000201', 1, now(), $3::uuid)`,
    [workerAccountId, cleanEp2.entryId, appUserId],
  );
  await client.query("set local salary_advance.write_marker = 'on'");
  await client.query(
    `insert into public.salary_advance_requests (
       request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content, created_by_user_id, last_actor_user_id
     ) values ($1::uuid, 'prj_beta', $2::uuid, 500000, 'Ứng lương fixture', $3::uuid, $3::uuid)`,
    [fxUuid(), cleanEp2.entryId, appUserId],
  );
  await client.query("set local salary_advance.write_marker = 'off'");
  await client.query(
    `insert into public.worker_attendance_events (
       event_id, worker_account_id, entry_id, employee_code_snapshot, project_id, project_version_snapshot,
       punch_type, shift_business_date, recorded_at, latitude, longitude, accuracy_meters, gps_captured_at,
       project_latitude_snapshot, project_longitude_snapshot, radius_meters_used, distance_meters_exact,
       client_request_id, request_fingerprint
     ) values (
       $1::uuid, $2::uuid, $3::uuid, $4, 'prj_beta', 1,
       'CHECK_IN', '2026-10-01', '2026-10-01T01:00:00Z', 21.0285, 105.8542, 10.0, '2026-10-01T01:00:00Z',
       21.0285, 105.8542, 200, 0.0, $5::uuid, $6
     )`,
    [fxUuid(), workerAccountId, cleanEp2.entryId, cleanEp2.empCode, fxUuid(), "c".repeat(64)],
  );
  void cleanEp1;

  // 5. Missing-DOB cluster
  await insertEntry({
    projectId: "prj_alpha",
    firstWorkDate: "2026-09-10",
    displayName: "Trần Thị Bình",
    nationalId: { state: "provided", value: "001095000202" },
    dob: { state: "provided", value: "1996-07-20" },
    employmentStatus: "OFF",
  });
  await insertEntry({
    projectId: "prj_beta",
    firstWorkDate: "2026-10-10",
    displayName: "Trần Thị Bình",
    nationalId: { state: "provided", value: "001095000202" },
    dob: { state: "omitted" },
    employmentStatus: "ON",
  });

  // 6. Name conflict cluster
  await insertEntry({
    projectId: "prj_alpha",
    firstWorkDate: "2026-09-15",
    displayName: "Lê Văn Cường",
    nationalId: { state: "provided", value: "001095000203" },
    dob: { state: "provided", value: "1991-11-11" },
    employmentStatus: "OFF",
  });
  await insertEntry({
    projectId: "prj_beta",
    firstWorkDate: "2026-10-15",
    displayName: "Lê Văn Dũng",
    nationalId: { state: "provided", value: "001095000203" },
    dob: { state: "provided", value: "1991-11-11" },
    employmentStatus: "ON",
  });

  // 7. DOB conflict cluster
  await insertEntry({
    projectId: "prj_alpha",
    firstWorkDate: "2026-09-20",
    displayName: "Phạm Thị Dung",
    nationalId: { state: "provided", value: "001095000204" },
    dob: { state: "provided", value: "1992-01-10" },
    employmentStatus: "OFF",
  });
  await insertEntry({
    projectId: "prj_beta",
    firstWorkDate: "2026-10-20",
    displayName: "Phạm Thị Dung",
    nationalId: { state: "provided", value: "001095000204" },
    dob: { state: "provided", value: "1993-01-10" },
    employmentStatus: "ON",
  });

  // 8. Suspected duplicate episode (same project_id + first_work_date) + Multi-active ON projects
  await insertEntry({
    projectId: "prj_alpha",
    firstWorkDate: "2026-10-05",
    displayName: "Hoàng Văn Em",
    nationalId: { state: "provided", value: "001095000205" },
    dob: { state: "provided", value: "1990-08-08" },
    employmentStatus: "ON",
  });
  await insertEntry({
    projectId: "prj_alpha",
    firstWorkDate: "2026-10-05",
    displayName: "Hoàng Văn Em",
    nationalId: { state: "provided", value: "001095000205" },
    dob: { state: "provided", value: "1990-08-08" },
    employmentStatus: "ON",
  });
  await insertEntry({
    projectId: "prj_beta",
    firstWorkDate: "2026-10-12",
    displayName: "Hoàng Văn Em",
    nationalId: { state: "provided", value: "001095000205" },
    dob: { state: "provided", value: "1990-08-08" },
    employmentStatus: "ON",
  });

  // 9. Legacy 9-digit CMND across ON and OFF
  await insertEntry({
    displayName: "Vũ Văn Cũ ON",
    nationalId: { state: "provided", value: "123456789" },
    employmentStatus: "ON",
  });
  await insertEntry({
    displayName: "Vũ Văn Cũ OFF",
    nationalId: { state: "provided", value: "987654321" },
    employmentStatus: "OFF",
  });

  // 10. Missing / invalid CCCD across ON, OFF, UNCONFIRMED, UNKNOWN
  await insertEntry({
    displayName: "Thiếu CCCD ON",
    nationalId: { state: "omitted" },
    employmentStatus: "ON",
  });
  await insertEntry({
    displayName: "CCCD Toàn Số 0 OFF",
    nationalId: { state: "provided", value: "000000000000" },
    employmentStatus: "OFF",
  });
  await insertEntry({
    displayName: "Thiếu CCCD UNCONFIRMED",
    nationalId: { state: "unknown" },
    employmentStatus: "UNCONFIRMED",
  });
  await insertEntry({
    displayName: "Thiếu CCCD UNKNOWN",
    nationalId: { state: "intentionally_blank" },
    employmentStatus: null,
  });

  // 11. Unsubmitted DRAFT and REVIEW rows
  await insertEntry({
    submissionState: "DRAFT",
    displayName: "Nháp Chưa Nộp",
    nationalId: { state: "provided", value: "001095000301" },
  });
  await insertEntry({
    submissionState: "REVIEW",
    displayName: "Chờ Duyệt Nộp",
    nationalId: { state: "provided", value: "001095000302" },
  });

  // 12. Deleted & voided rows
  await insertEntry({
    submissionState: "DELETED",
    displayName: "Đã Xóa Submission",
    nationalId: { state: "provided", value: "001095000401" },
    deletedAt: "2026-10-02T00:00:00Z",
  });
  await insertEntry({
    submissionState: "SUBMITTED",
    displayName: "Đã Xóa Mềm Entry",
    nationalId: { state: "provided", value: "001095000402" },
    deletedAt: "2026-10-03T00:00:00Z",
  });
  await insertEntry({
    submissionState: "SUBMITTED",
    displayName: "Đã Void Trùng",
    nationalId: { state: "provided", value: "001095000403" },
    voidedAt: "2026-10-04T00:00:00Z",
  });
}

async function runWithIsolatedFixture() {
  const initdb = resolvePgBinary("initdb");
  const pgCtl = resolvePgBinary("pg_ctl");
  if (!initdb || !pgCtl) {
    throw new Error("PostgreSQL 18 binaries (initdb/pg_ctl) are required for --fixture mode");
  }

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-id-dryrun-"));
  const pgData = path.join(tmpDir, "pgdata");
  const port = await allocateFreePort();
  let started = false;
  let client = null;

  try {
    runPgBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "-E", "UTF8"]);
    runPgBin(pgCtl, ["-D", pgData, "-o", `-p ${port} -h 127.0.0.1 -k ""`, "-w", "start"]);
    started = true;

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    client = new Client({ connectionString: databaseUrl });
    await client.connect();

    await client.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    await runMigrationApply({
      directory: path.join(process.cwd(), "supabase", "migrations"),
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18dryrun", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });

    await client.query("begin");
    await seedWorkerIdentityDryRunFixture(client);
    await client.query("commit");

    return await runWorkerIdentityDryRun(client, { sourceMode: "fixture" });
  } finally {
    if (client) {
      await client.end().catch(() => {});
    }
    if (started) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], {
        encoding: "utf8",
        windowsHide: true,
      });
    }
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function parseCliArgs(argv) {
  let fixture = false;
  let databaseUrl = process.env.DATABASE_URL ?? null;
  let format = "markdown";
  let outFile = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--fixture") {
      fixture = true;
    } else if (arg === "--json") {
      format = "json";
    } else if (arg === "--markdown") {
      format = "markdown";
    } else if (arg === "--database-url") {
      databaseUrl = argv[++i];
    } else if (arg.startsWith("--database-url=")) {
      databaseUrl = arg.slice("--database-url=".length);
    } else if (arg === "--out") {
      outFile = argv[++i];
    } else if (arg.startsWith("--out=")) {
      outFile = arg.slice("--out=".length);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (!fixture && !databaseUrl) {
    throw new Error("Specify --fixture, --database-url <url>, or DATABASE_URL");
  }
  if (fixture && argv.some((a) => a.startsWith("--database-url"))) {
    throw new Error("Cannot combine --fixture and --database-url");
  }

  return { fixture, databaseUrl, format, outFile };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  let report;

  if (args.fixture) {
    report = await runWithIsolatedFixture();
  } else {
    const client = new Client({
      connectionString: args.databaseUrl,
      ssl: resolveSslForUrl(args.databaseUrl),
      connectionTimeoutMillis: 15000,
    });
    await client.connect();
    try {
      report = await runWorkerIdentityDryRun(client, { sourceMode: "database" });
    } finally {
      await client.end().catch(() => {});
    }
  }

  const output =
    args.format === "json" ? `${JSON.stringify(report, null, 2)}\n` : renderDryRunMarkdown(report);

  if (args.outFile) {
    await writeFile(args.outFile, output, "utf8");
    console.log(`Dry-run report written to ${args.outFile}`);
  } else {
    process.stdout.write(output);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err?.stack || String(err));
    process.exit(1);
  });
}
