#!/usr/bin/env node
/**
 * HRP Staff Profile — Read-Only Aggregate Database Audit CLI (Zero PII).
 *
 * Exports `runHrpStaffProfileReadOnlyAudit(poolOrClient)` and runs as a CLI when
 * invoked directly (`--database-url <url>` or `DATABASE_URL`).
 *
 * Strict invariants:
 *   - NEVER reads `.env*` files.
 *   - Wraps EVERY query inside `BEGIN TRANSACTION READ ONLY` (`ROLLBACK` in `finally`).
 *   - Executes ONLY zero-PII aggregate queries (16 verified queries + schema migration ledger).
 */
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const AUDIT_QUERIES = Object.freeze({
  q1a_accounts_breakdown: `
SELECT
  CASE
    WHEN pa.partner_account_id IS NOT NULL THEN 'PARTNER_' || pa.partner_kind
    WHEN wa.worker_account_id IS NOT NULL THEN 'WORKER_ACCOUNT'
    WHEN apl.link_id IS NOT NULL THEN 'INTERNAL_LINKED'
    ELSE 'INTERNAL_UNLINKED'
  END AS account_category,
  u.enabled,
  u.authz_managed,
  COUNT(*)::bigint AS account_count
FROM public.direct_entry_app_users u
LEFT JOIN public.partner_accounts pa ON pa.app_user_id = u.app_user_id
LEFT JOIN public.worker_accounts wa ON wa.app_user_id = u.app_user_id
LEFT JOIN public.organization_account_person_links apl
  ON apl.app_user_id = u.app_user_id AND apl.ended_at IS NULL
GROUP BY 1, 2, 3
ORDER BY 1, 2 DESC, 3 DESC`,

  q1b_persons_link_status: `
SELECT
  p.status AS person_status,
  (apl.link_id IS NOT NULL) AS has_active_account_link,
  COUNT(*)::bigint AS person_count
FROM public.organization_persons p
LEFT JOIN public.organization_account_person_links apl
  ON apl.person_id = p.person_id AND apl.ended_at IS NULL
GROUP BY 1, 2
ORDER BY 1, 2 DESC`,

  q1c_historical_links_and_external_leaks: `
SELECT
  (SELECT COUNT(*)::bigint FROM (
    SELECT l.app_user_id FROM public.organization_account_person_links l
    GROUP BY l.app_user_id HAVING COUNT(*) > 1
  ) t_acc) AS accounts_with_multiple_historical_person_links,
  (SELECT COUNT(*)::bigint FROM (
    SELECT l.person_id FROM public.organization_account_person_links l
    GROUP BY l.person_id HAVING COUNT(*) > 1
  ) t_per) AS persons_with_multiple_historical_account_links,
  (SELECT COUNT(*)::bigint
   FROM public.organization_account_person_links l
   WHERE l.ended_at IS NULL
     AND (EXISTS (SELECT 1 FROM public.partner_accounts pa WHERE pa.app_user_id = l.app_user_id)
       OR EXISTS (SELECT 1 FROM public.worker_accounts wa WHERE wa.app_user_id = l.app_user_id))
  ) AS external_accounts_with_active_person_link`,

  q2a_persons_missing_dates_and_dept: `
SELECT
  p.status AS person_status,
  COUNT(*)::bigint AS total_persons,
  COUNT(*) FILTER (WHERE p.joined_on IS NULL)::bigint AS missing_joined_on_count,
  COUNT(*) FILTER (WHERE pdm.membership_id IS NULL)::bigint AS missing_active_department_count
FROM public.organization_persons p
LEFT JOIN public.organization_person_department_memberships pdm
  ON pdm.person_id = p.person_id AND pdm.ended_at IS NULL
GROUP BY 1
ORDER BY 1`,

  q2b_active_link_enabled_vs_status: `
SELECT
  p.status AS person_status,
  u.enabled AS account_enabled,
  COUNT(*)::bigint AS linked_pair_count
FROM public.organization_account_person_links l
JOIN public.organization_persons p ON p.person_id = l.person_id
JOIN public.direct_entry_app_users u ON u.app_user_id = l.app_user_id
WHERE l.ended_at IS NULL
GROUP BY 1, 2
ORDER BY 1, 2 DESC`,

  q2c_leave_profile_and_date_sync: `
SELECT
  COALESCE(lp.employment_status, 'MISSING_LEAVE_PROFILE') AS leave_employment_status,
  CASE
    WHEN lp.app_user_id IS NULL THEN 'NO_LEAVE_PROFILE'
    WHEN p.joined_on IS NULL AND lp.work_start_date IS NULL THEN 'BOTH_DATES_NULL'
    WHEN p.joined_on IS NOT NULL AND lp.work_start_date IS NULL THEN 'ONLY_JOINED_ON_SET'
    WHEN p.joined_on IS NULL AND lp.work_start_date IS NOT NULL THEN 'ONLY_WORK_START_DATE_SET'
    WHEN p.joined_on = lp.work_start_date THEN 'DATES_MATCH'
    ELSE 'DATES_MISMATCH'
  END AS start_date_sync_state,
  COUNT(*)::bigint AS staff_count
FROM public.organization_persons p
JOIN public.organization_account_person_links l
  ON l.person_id = p.person_id AND l.ended_at IS NULL
LEFT JOIN public.leave_employee_profiles lp ON lp.app_user_id = l.app_user_id
WHERE p.status = 'ACTIVE'
GROUP BY 1, 2
ORDER BY 1, 2`,

  q3a_active_recruiters_provider_links: `
SELECT
  COALESCE(rpm.provider_type, 'NO_ACTIVE_PROVIDER') AS provider_type,
  COUNT(DISTINCT r.recruiter_id)::bigint AS active_recruiter_count,
  COUNT(DISTINCT r.recruiter_id) FILTER (WHERE rl.link_id IS NOT NULL)::bigint AS with_current_verified_account_link,
  COUNT(DISTINCT r.recruiter_id) FILTER (WHERE rl.link_id IS NULL)::bigint AS without_current_verified_account_link
FROM public.recruiters r
LEFT JOIN public.recruiter_provider_memberships rpm
  ON rpm.recruiter_id = r.recruiter_id AND rpm.is_current = true
LEFT JOIN public.direct_entry_app_user_recruiter_links rl
  ON rl.recruiter_id = r.recruiter_id AND rl.verified = true AND rl.is_current = true
WHERE r.active = true
GROUP BY 1
ORDER BY 1`,

  q3b_recruiter_links_status_drift: `
SELECT
  rl.is_current,
  rl.suspended_by_account_disable,
  u.enabled AS account_enabled,
  COALESCE(p.status, 'NO_ACTIVE_PERSON') AS person_status,
  r.active AS recruiter_active,
  COUNT(*)::bigint AS link_count
FROM public.direct_entry_app_user_recruiter_links rl
JOIN public.direct_entry_app_users u ON u.app_user_id = rl.app_user_id
JOIN public.recruiters r ON r.recruiter_id = rl.recruiter_id
LEFT JOIN public.organization_account_person_links apl
  ON apl.app_user_id = u.app_user_id AND apl.ended_at IS NULL
LEFT JOIN public.organization_persons p ON p.person_id = apl.person_id
WHERE rl.verified = true
  AND (rl.is_current = true OR rl.suspended_by_account_disable = true)
GROUP BY 1, 2, 3, 4, 5
ORDER BY 1 DESC, 2 DESC, 3 DESC, 4, 5 DESC`,

  q3c_recruiter_team_memberships_drift: `
SELECT
  COALESCE(d.system_key, CASE WHEN d.department_id IS NOT NULL THEN 'CUSTOM_DEPT' ELSE 'NO_ACTIVE_DEPT' END) AS org_department_kind,
  COALESCE(p.status, 'NO_ACTIVE_PERSON') AS person_status,
  (p.person_id IS NOT NULL AND p.recruiter_id IS DISTINCT FROM rtm.recruiter_id) AS person_recruiter_id_mismatch,
  COUNT(*)::bigint AS current_team_membership_count
FROM public.recruiter_team_memberships rtm
JOIN public.recruiters r ON r.recruiter_id = rtm.recruiter_id
LEFT JOIN public.direct_entry_app_user_recruiter_links rl
  ON rl.recruiter_id = r.recruiter_id AND rl.verified = true
  AND (rl.is_current = true OR rl.suspended_by_account_disable = true)
LEFT JOIN public.organization_account_person_links apl
  ON apl.app_user_id = rl.app_user_id AND apl.ended_at IS NULL
LEFT JOIN public.organization_persons p ON p.person_id = apl.person_id
LEFT JOIN public.organization_person_department_memberships pdm
  ON pdm.person_id = p.person_id AND pdm.ended_at IS NULL
LEFT JOIN public.organization_departments d ON d.department_id = pdm.department_id
WHERE rtm.is_current = true
GROUP BY 1, 2, 3
ORDER BY 1, 2, 3`,

  q3d_pm_tl_dept_head_drift: `
SELECT
  role_kind, is_current_flag, account_enabled, recruiter_active, person_status,
  COUNT(*)::bigint AS assignment_count
FROM (
  SELECT 'PROJECT_MANAGER'::text AS role_kind, pma.is_current AS is_current_flag,
    u.enabled AS account_enabled, r.active AS recruiter_active,
    COALESCE(p.status, 'NO_ACTIVE_PERSON') AS person_status
  FROM public.direct_entry_project_manager_assignments pma
  JOIN public.recruiters r ON r.recruiter_id = pma.manager_recruiter_id
  LEFT JOIN public.direct_entry_app_user_recruiter_links rl
    ON rl.recruiter_id = pma.manager_recruiter_id AND rl.verified = true
    AND (rl.is_current = true OR rl.suspended_by_account_disable = true)
  LEFT JOIN public.direct_entry_app_users u ON u.app_user_id = rl.app_user_id
  LEFT JOIN public.organization_account_person_links apl
    ON apl.app_user_id = u.app_user_id AND apl.ended_at IS NULL
  LEFT JOIN public.organization_persons p ON p.person_id = apl.person_id
  WHERE pma.valid_to IS NULL AND pma.revoked_at IS NULL
  UNION ALL
  SELECT 'TEAM_LEADER'::text, tla.is_current, u.enabled, r.active, COALESCE(p.status, 'NO_ACTIVE_PERSON')
  FROM public.direct_entry_team_leader_assignments tla
  JOIN public.direct_entry_app_users u ON u.app_user_id = tla.leader_app_user_id
  JOIN public.recruiters r ON r.recruiter_id = tla.leader_recruiter_id
  LEFT JOIN public.organization_account_person_links apl
    ON apl.app_user_id = u.app_user_id AND apl.ended_at IS NULL
  LEFT JOIN public.organization_persons p ON p.person_id = apl.person_id
  WHERE tla.is_current = true
  UNION ALL
  SELECT 'DEPARTMENT_HEAD'::text, (dh.ended_at IS NULL), u.enabled, NULL::boolean, p.status
  FROM public.organization_department_heads dh
  JOIN public.organization_persons p ON p.person_id = dh.person_id
  LEFT JOIN public.organization_account_person_links apl
    ON apl.person_id = p.person_id AND apl.ended_at IS NULL
  LEFT JOIN public.direct_entry_app_users u ON u.app_user_id = apl.app_user_id
  WHERE dh.ended_at IS NULL
) sub
GROUP BY 1, 2, 3, 4, 5
ORDER BY 1, 2 DESC, 3 NULLS LAST, 4 NULLS LAST, 5`,

  q4a_authz_group_members_org_alignment: `
SELECT
  CASE
    WHEN pa.partner_account_id IS NOT NULL OR wa.worker_account_id IS NOT NULL THEN 'EXTERNAL_ACCOUNT_IN_GROUP'
    WHEN apl.link_id IS NULL THEN 'UNLINKED_ACCOUNT_IN_GROUP'
    WHEN pdm.department_id IS NULL THEN 'PERSON_WITHOUT_ACTIVE_DEPT'
    WHEN pdm.department_id <> g.department_id THEN 'CROSS_DEPT_GROUP_MISMATCH'
    ELSE 'MATCHES_ORG_DEPT'
  END AS group_org_alignment,
  u.enabled AS account_enabled,
  COALESCE(p.status, 'NO_ACTIVE_PERSON') AS person_status,
  COUNT(*)::bigint AS active_membership_count
FROM public.authz_user_group_members m
JOIN public.authz_user_groups g ON g.group_id = m.group_id
JOIN public.direct_entry_app_users u ON u.app_user_id = m.app_user_id
LEFT JOIN public.partner_accounts pa ON pa.app_user_id = u.app_user_id
LEFT JOIN public.worker_accounts wa ON wa.app_user_id = u.app_user_id
LEFT JOIN public.organization_account_person_links apl
  ON apl.app_user_id = u.app_user_id AND apl.ended_at IS NULL
LEFT JOIN public.organization_persons p ON p.person_id = apl.person_id
LEFT JOIN public.organization_person_department_memberships pdm
  ON pdm.person_id = p.person_id AND pdm.ended_at IS NULL
WHERE m.ended_at IS NULL
GROUP BY 1, 2, 3
ORDER BY 1, 2 DESC, 3`,

  q4b_authz_group_multi_dept_multi_team: `
SELECT
  (SELECT COUNT(*)::bigint FROM (
    SELECT m.app_user_id
    FROM public.authz_user_group_members m
    JOIN public.authz_user_groups g ON g.group_id = m.group_id
    WHERE m.ended_at IS NULL
    GROUP BY m.app_user_id HAVING COUNT(DISTINCT g.department_id) > 1
  ) md) AS users_in_groups_spanning_multiple_depts,
  (SELECT COUNT(*)::bigint FROM (
    SELECT m.app_user_id
    FROM public.authz_user_group_members m
    JOIN public.authz_user_groups g ON g.group_id = m.group_id
    WHERE m.ended_at IS NULL AND g.team_id IS NOT NULL
    GROUP BY m.app_user_id HAVING COUNT(DISTINCT g.team_id) > 1
  ) mt) AS users_in_groups_spanning_multiple_teams`,

  q4c_project_accountants_org_drift: `
SELECT
  COALESCE(d.system_key, CASE WHEN d.department_id IS NOT NULL THEN 'CUSTOM_DEPT' ELSE 'NO_ACTIVE_DEPT' END) AS org_department_kind,
  u.enabled AS account_enabled,
  COALESCE(p.status, 'NO_ACTIVE_PERSON') AS person_status,
  COUNT(*)::bigint AS active_project_accountant_rows
FROM public.vendor_finance_project_accountants pa
JOIN public.direct_entry_app_users u ON u.app_user_id = pa.accountant_user_id
LEFT JOIN public.organization_account_person_links apl
  ON apl.app_user_id = u.app_user_id AND apl.ended_at IS NULL
LEFT JOIN public.organization_persons p ON p.person_id = apl.person_id
LEFT JOIN public.organization_person_department_memberships pdm
  ON pdm.person_id = p.person_id AND pdm.ended_at IS NULL
LEFT JOIN public.organization_departments d ON d.department_id = pdm.department_id
WHERE pa.ended_at IS NULL AND pa.valid_to IS NULL
GROUP BY 1, 2, 3
ORDER BY 1, 2 DESC, 3`,

  q5a_active_work_report_obligations_drift: `
SELECT
  u_assignee.enabled AS assignee_enabled,
  COALESCE(p_assignee.status, 'NO_ACTIVE_PERSON') AS assignee_person_status,
  u_assigner.enabled AS assignment_creator_enabled,
  COALESCE(p_assigner.status, 'NO_ACTIVE_PERSON') AS assignment_creator_person_status,
  COUNT(*)::bigint AS active_obligation_count
FROM public.work_report_obligations o
JOIN public.work_report_assignments a ON a.assignment_id = o.assignment_id
JOIN public.direct_entry_app_users u_assignee ON u_assignee.app_user_id = o.assignee_app_user_id
LEFT JOIN public.organization_account_person_links apl_assignee
  ON apl_assignee.app_user_id = u_assignee.app_user_id AND apl_assignee.ended_at IS NULL
LEFT JOIN public.organization_persons p_assignee ON p_assignee.person_id = apl_assignee.person_id
JOIN public.direct_entry_app_users u_assigner ON u_assigner.app_user_id = a.assigned_by_user_id
LEFT JOIN public.organization_account_person_links apl_assigner
  ON apl_assigner.app_user_id = u_assigner.app_user_id AND apl_assigner.ended_at IS NULL
LEFT JOIN public.organization_persons p_assigner ON p_assigner.person_id = apl_assigner.person_id
WHERE o.obligation_status = 'ACTIVE'
GROUP BY 1, 2, 3, 4
ORDER BY 1 DESC, 2, 3 DESC, 4`,

  q5b_published_recruitment_briefs_drift: `
SELECT
  u.enabled AS creator_enabled,
  COALESCE(p.status, 'NO_ACTIVE_PERSON') AS creator_person_status,
  EXISTS (
    SELECT 1
    FROM public.direct_entry_app_user_recruiter_links rl
    JOIN public.direct_entry_project_manager_assignments pma
      ON pma.manager_recruiter_id = rl.recruiter_id
    WHERE rl.app_user_id = b.created_by_app_user_id
      AND rl.verified = true AND rl.is_current = true
      AND pma.project_id = b.project_id
      AND pma.valid_to IS NULL AND pma.revoked_at IS NULL
  ) AS creator_still_open_pm,
  COUNT(*)::bigint AS published_brief_count
FROM public.recruitment_project_briefs b
JOIN public.direct_entry_app_users u ON u.app_user_id = b.created_by_app_user_id
LEFT JOIN public.organization_account_person_links apl
  ON apl.app_user_id = u.app_user_id AND apl.ended_at IS NULL
LEFT JOIN public.organization_persons p ON p.person_id = apl.person_id
WHERE b.status = 'PUBLISHED'
GROUP BY 1, 2, 3
ORDER BY 1 DESC, 2, 3 DESC`,

  q5c_quick_apply_recipients_drift: `
SELECT
  u.enabled AS recipient_enabled,
  COALESCE(p.status, 'NO_ACTIVE_PERSON') AS recipient_person_status,
  (a.read_at IS NULL) AS is_unread,
  COUNT(*)::bigint AS application_count
FROM public.recruitment_job_applications a
JOIN public.direct_entry_app_users u ON u.app_user_id = a.recipient_app_user_id
LEFT JOIN public.organization_account_person_links apl
  ON apl.app_user_id = u.app_user_id AND apl.ended_at IS NULL
LEFT JOIN public.organization_persons p ON p.person_id = apl.person_id
GROUP BY 1, 2, 3
ORDER BY 1 DESC, 2, 3 DESC`,
});

const BIGINT_COUNT_KEY_RE =
  /(_count|_persons|_rows|_links|_depts|_teams|external_accounts_with_active_person_link|with_current_verified_account_link|without_current_verified_account_link)$/;

function coerceAggregateRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === "string" && BIGINT_COUNT_KEY_RE.test(k) && /^\d+$/.test(v)) {
      out[k] = Number(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function isPgPool(poolOrClient) {
  return (
    poolOrClient !== null &&
    typeof poolOrClient === "object" &&
    typeof poolOrClient.connect === "function" &&
    typeof poolOrClient.totalCount === "number"
  );
}

async function readSchemaMigrationLedger(client) {
  const {
    rows: [reg],
  } = await client.query(`
    SELECT
      (pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL) AS has_supabase_ledger,
      (pg_catalog.to_regclass('public.schema_migrations') IS NOT NULL) AS has_public_ledger
  `);

  const metadata = {
    ledger_present: Boolean(reg?.has_supabase_ledger),
    ledger_table: reg?.has_supabase_ledger ? "supabase_migrations.schema_migrations" : null,
    applied_count: null,
    latest_version: null,
    latest_name: null,
    public_ledger_present: Boolean(reg?.has_public_ledger),
    public_applied_count: null,
    public_latest_version: null,
  };

  if (reg?.has_supabase_ledger) {
    const { rows: cols } = await client.query(`
      SELECT column_name
        FROM information_schema.columns
       WHERE table_schema = 'supabase_migrations'
         AND table_name = 'schema_migrations'
    `);
    const colSet = new Set(cols.map((c) => c.column_name));
    const nameExpr = colSet.has("name") ? "name::text" : "NULL::text";
    const {
      rows: [countRow],
    } = await client.query(
      "SELECT COUNT(*)::bigint AS cnt FROM supabase_migrations.schema_migrations",
    );
    const {
      rows: [latestRow],
    } = await client.query(`
      SELECT version::text AS version, ${nameExpr} AS name
        FROM supabase_migrations.schema_migrations
       ORDER BY version DESC
       LIMIT 1
    `);
    metadata.applied_count = Number(countRow?.cnt ?? 0);
    metadata.latest_version = latestRow?.version ?? null;
    metadata.latest_name = latestRow?.name ?? null;
  }

  if (reg?.has_public_ledger) {
    const {
      rows: [countRow],
    } = await client.query("SELECT COUNT(*)::bigint AS cnt FROM public.schema_migrations");
    const {
      rows: [latestRow],
    } = await client.query(`
      SELECT version::text AS version
        FROM public.schema_migrations
       ORDER BY version DESC
       LIMIT 1
    `);
    metadata.public_applied_count = Number(countRow?.cnt ?? 0);
    metadata.public_latest_version = latestRow?.version ?? null;
  }

  return metadata;
}

function buildAuditSummary(queries) {
  const accountsByCategory = {
    INTERNAL_LINKED: 0,
    INTERNAL_UNLINKED: 0,
    PARTNER_VENDOR: 0,
    PARTNER_COLLABORATOR: 0,
    WORKER_ACCOUNT: 0,
  };
  for (const row of queries.q1a_accounts_breakdown) {
    const cat = String(row.account_category);
    accountsByCategory[cat] = (accountsByCategory[cat] ?? 0) + Number(row.account_count ?? 0);
  }

  const dateSyncByState = {
    DATES_MATCH: 0,
    ONLY_WORK_START_DATE_SET: 0,
    ONLY_JOINED_ON_SET: 0,
    DATES_MISMATCH: 0,
    BOTH_DATES_NULL: 0,
    NO_LEAVE_PROFILE: 0,
  };
  for (const row of queries.q2c_leave_profile_and_date_sync) {
    const st = String(row.start_date_sync_state);
    dateSyncByState[st] = (dateSyncByState[st] ?? 0) + Number(row.staff_count ?? 0);
  }

  let externalAccountsTotal = 0;
  for (const [cat, count] of Object.entries(accountsByCategory)) {
    if (cat !== "INTERNAL_LINKED" && cat !== "INTERNAL_UNLINKED") {
      externalAccountsTotal += count;
    }
  }

  const c1 = queries.q1c_historical_links_and_external_leaks[0] ?? {
    accounts_with_multiple_historical_person_links: 0,
    persons_with_multiple_historical_account_links: 0,
    external_accounts_with_active_person_link: 0,
  };

  return {
    accounts_by_category: accountsByCategory,
    internal_candidate_accounts_total:
      accountsByCategory.INTERNAL_LINKED + accountsByCategory.INTERNAL_UNLINKED,
    external_accounts_total: externalAccountsTotal,
    external_accounts_with_active_person_link: Number(
      c1.external_accounts_with_active_person_link ?? 0,
    ),
    date_sync_by_state: dateSyncByState,
  };
}

/**
 * Executes the read-only zero-PII aggregate audit inside a single
 * `BEGIN TRANSACTION READ ONLY` block (always rolled back in `finally`).
 */
export async function runHrpStaffProfileReadOnlyAudit(poolOrClient) {
  if (!poolOrClient || typeof poolOrClient.query !== "function") {
    throw new Error("INVALID_DB_CLIENT: expected a pg Pool or Client instance");
  }

  const borrowed = isPgPool(poolOrClient);
  const client = borrowed ? await poolOrClient.connect() : poolOrClient;

  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    try {
      await client.query("SET LOCAL statement_timeout = '30s'");
      const {
        rows: [roRow],
      } = await client.query("SHOW transaction_read_only");
      const readOnlyVerified = roRow?.transaction_read_only === "on";
      if (!readOnlyVerified) {
        throw new Error("READ_ONLY_TRANSACTION_NOT_ACTIVE");
      }

      const schemaMigrations = await readSchemaMigrationLedger(client);

      const queries = {};
      for (const [key, sql] of Object.entries(AUDIT_QUERIES)) {
        const { rows } = await client.query(sql);
        queries[key] = rows.map(coerceAggregateRow);
      }

      return {
        audit_version: "hrp-staff-profile-readonly-v1",
        executed_at_utc: new Date().toISOString(),
        read_only_verified: true,
        query_count: Object.keys(AUDIT_QUERIES).length,
        schema_migrations: schemaMigrations,
        summary: buildAuditSummary(queries),
        queries,
      };
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
  } finally {
    if (borrowed) {
      client.release();
    }
  }
}

function parseCliArgs(argv) {
  let databaseUrl = "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--database-url") {
      databaseUrl = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--database-url=")) {
      databaseUrl = arg.slice("--database-url=".length);
    } else if (arg === "--help" || arg === "-h") {
      return { help: true, databaseUrl: "" };
    } else {
      throw new Error(`UNKNOWN_ARGUMENT: ${arg}`);
    }
  }
  return {
    help: false,
    databaseUrl: databaseUrl.trim() || String(process.env.DATABASE_URL ?? "").trim(),
  };
}

async function runCli() {
  const { help, databaseUrl } = parseCliArgs(process.argv.slice(2));
  if (help) {
    process.stdout.write(
      "Usage: node scripts/hrp-staff-profile-audit-readonly.mjs [--database-url <url>]\n" +
        "Reads DATABASE_URL from env if --database-url is omitted (never probes .env files).\n",
    );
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
    application_name: "hrp_staff_profile_audit_readonly",
    connectionTimeoutMillis: 10_000,
  });
  await client.connect();
  try {
    const report = await runHrpStaffProfileReadOnlyAudit(client);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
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
