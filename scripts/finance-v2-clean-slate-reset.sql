-- =============================================================================
-- Finance v2 Clean-Slate Transactional Ledger Reset (Operator Script)
-- =============================================================================
-- Purpose:
--   Wipes pre-v2 transactional Vendor/CTV finance ledger data (entries, shared
--   advances, opening batches, reconciliations, subledger classifications,
--   evidence metadata, and transactional audit/idempotency rows) inside a single
--   atomic transaction, while preserving 100% of:
--     - public.vendor_finance_document_counters (keeps VFIN-YYYY-NNNNNN continuous!)
--     - Master catalogs & revisions (vendors, collaborators, direct_entry_*_revisions)
--     - Accounts & portals (direct_entry_app_users, partner_code_registry, partner_accounts, worker_accounts)
--     - Projects & finance governance (direct_entry_projects, vendor_finance_project_accountants,
--       vendor_finance_global_roles, vendor_finance_project_vendors, governance/period audit & idempotency)
--     - All RBAC/org, recruitment, direct-entry, attendance, document, and salary-advance tables.
--
-- MANDATORY PRE/POST SAFETY ORDER (see docs/handoffs/finance-v2-clean-slate-reset-runbook.md):
--   1. Export R2/vpsttt evidence manifest BEFORE running this SQL reset.
--   2. Take pg_dump backup and verify pg_restore into a scratch DB BEFORE running this SQL reset.
--   3. Execute this SQL reset inside a single transaction (`psql -v ON_ERROR_STOP=1 -f ...`)
--      and verify post-reset row counts & tgenabled = 'O'.
--   4. ONLY AFTER DB COMMIT & VERIFICATION, delete the exported evidence keys from object storage
--      (`cloudflare_r2` or `vpsttt` via `${DOCUMENT_STORAGE_ENVIRONMENT}/{staging,final}/<storage_key>`).
--
-- NEVER run TRUNCATE ... CASCADE.
-- =============================================================================

BEGIN;

CREATE TEMP TABLE _finance_v2_reset_baseline (
  key text PRIMARY KEY,
  row_count bigint NOT NULL,
  digest text NOT NULL
) ON COMMIT DROP;

DO $$
DECLARE
  v_preserved_audit_actions CONSTANT text[] := ARRAY[
    'PROJECT_ACCOUNTANT_ASSIGNED',
    'PROJECT_ACCOUNTANT_ENDED',
    'PROJECT_VENDOR_LINK_UPDATED',
    'GLOBAL_ROLE_ASSIGNED',
    'GLOBAL_ROLE_ENDED',
    'ACCOUNTING_PERIOD_CREATED',
    'ACCOUNTING_PERIOD_CLOSED',
    'ACCOUNTING_PERIOD_REOPENED'
  ];
  v_preserved_idem_actions CONSTANT text[] := ARRAY[
    'ASSIGN_PROJECT_ACCOUNTANT',
    'END_PROJECT_ACCOUNTANT',
    'SET_PROJECT_VENDOR_LINK',
    'ASSIGN_GLOBAL_ROLE',
    'END_GLOBAL_ROLE',
    'CREATE_ACCOUNTING_PERIOD',
    'CLOSE_ACCOUNTING_PERIOD',
    'REOPEN_ACCOUNTING_PERIOD'
  ];
BEGIN
  INSERT INTO _finance_v2_reset_baseline (key, row_count, digest)
  VALUES
    (
      'vendor_finance_document_counters',
      (SELECT count(*)::bigint FROM public.vendor_finance_document_counters),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.doc_year) FROM public.vendor_finance_document_counters r), '')
        || '|sum:' || (SELECT coalesce(sum(last_seq), 0)::text FROM public.vendor_finance_document_counters)
    ),
    (
      'vendor_finance_project_accountants',
      (SELECT count(*)::bigint FROM public.vendor_finance_project_accountants),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.vendor_finance_project_accountants r), '')
    ),
    (
      'vendor_finance_global_roles',
      (SELECT count(*)::bigint FROM public.vendor_finance_global_roles),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.vendor_finance_global_roles r), '')
    ),
    (
      'vendor_finance_project_vendors',
      (SELECT count(*)::bigint FROM public.vendor_finance_project_vendors),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.vendor_finance_project_vendors r), '')
    ),
    (
      'finance_accounting_periods',
      (SELECT count(*)::bigint FROM public.finance_accounting_periods),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.period_id) FROM public.finance_accounting_periods r), '')
    ),
    (
      'vendors',
      (SELECT count(*)::bigint FROM public.vendors),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.vendor_id) FROM public.vendors r), '')
    ),
    (
      'collaborators',
      (SELECT count(*)::bigint FROM public.collaborators),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.collaborator_id) FROM public.collaborators r), '')
    ),
    (
      'direct_entry_vendor_revisions',
      (SELECT count(*)::bigint FROM public.direct_entry_vendor_revisions),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.direct_entry_vendor_revisions r), '')
    ),
    (
      'direct_entry_collaborator_revisions',
      (SELECT count(*)::bigint FROM public.direct_entry_collaborator_revisions),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.direct_entry_collaborator_revisions r), '')
    ),
    (
      'direct_entry_app_users',
      (SELECT count(*)::bigint FROM public.direct_entry_app_users),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.app_user_id) FROM public.direct_entry_app_users r), '')
    ),
    (
      'partner_code_registry',
      (SELECT count(*)::bigint FROM public.partner_code_registry),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.partner_code_registry r), '')
    ),
    (
      'partner_accounts',
      (SELECT count(*)::bigint FROM public.partner_accounts),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.partner_accounts r), '')
    ),
    (
      'worker_accounts',
      (SELECT count(*)::bigint FROM public.worker_accounts),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.worker_accounts r), '')
    ),
    (
      'direct_entry_projects',
      (SELECT count(*)::bigint FROM public.direct_entry_projects),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.project_id) FROM public.direct_entry_projects r), '')
    ),
    (
      'organization_department_memberships',
      (SELECT count(*)::bigint FROM public.organization_department_memberships),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.organization_department_memberships r), '')
    ),
    (
      'authz_user_groups',
      (SELECT count(*)::bigint FROM public.authz_user_groups),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.authz_user_groups r), '')
    ),
    (
      'authz_user_group_members',
      (SELECT count(*)::bigint FROM public.authz_user_group_members),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.authz_user_group_members r), '')
    ),
    (
      'direct_entries',
      (SELECT count(*)::bigint FROM public.direct_entries),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.direct_entries r), '')
    ),
    (
      'worker_attendance_events',
      (SELECT count(*)::bigint FROM public.worker_attendance_events),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.worker_attendance_events r), '')
    ),
    (
      'direct_entry_document_objects',
      (SELECT count(*)::bigint FROM public.direct_entry_document_objects),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.direct_entry_document_objects r), '')
    ),
    (
      'recruitment_project_briefs',
      (SELECT count(*)::bigint FROM public.recruitment_project_briefs),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.recruitment_project_briefs r), '')
    ),
    (
      'salary_advance_requests',
      (SELECT count(*)::bigint FROM public.salary_advance_requests),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.salary_advance_requests r), '')
    ),
    (
      'vendor_finance_audit_events_preserved',
      (SELECT count(*)::bigint FROM public.vendor_finance_audit_events WHERE action = ANY(v_preserved_audit_actions)),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.audit_id) FROM public.vendor_finance_audit_events r WHERE r.action = ANY(v_preserved_audit_actions)), '')
    ),
    (
      'vendor_finance_idempotency_preserved',
      (SELECT count(*)::bigint FROM public.vendor_finance_idempotency WHERE action = ANY(v_preserved_idem_actions)),
      coalesce((SELECT pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)) FROM public.vendor_finance_idempotency r WHERE r.action = ANY(v_preserved_idem_actions)), '')
    );
END $$;

-- 1. Disable ONLY the exact named immutable/lifecycle triggers on wiped/filtered tables.
ALTER TABLE public.vendor_finance_evidence
  DISABLE TRIGGER vendor_finance_evidence_lifecycle_guard;
ALTER TABLE public.vendor_finance_reconciliations
  DISABLE TRIGGER vendor_finance_reconciliations_immutable;
ALTER TABLE public.vendor_finance_subledger_classifications
  DISABLE TRIGGER vendor_finance_subledger_classifications_immutable;
ALTER TABLE public.vendor_finance_shared_advance_movements
  DISABLE TRIGGER vendor_finance_shared_advance_movements_immutable;
ALTER TABLE public.vendor_finance_entries
  DISABLE TRIGGER vendor_finance_entries_immutable;
ALTER TABLE public.vendor_finance_opening_batches
  DISABLE TRIGGER vendor_finance_opening_batches_immutable;
ALTER TABLE public.vendor_finance_audit_events
  DISABLE TRIGGER vendor_finance_audit_events_immutable;
ALTER TABLE public.vendor_finance_idempotency
  DISABLE TRIGGER vendor_finance_idempotency_immutable;

-- 2. Delete transactional rows in strict child -> parent FK order.
DELETE FROM public.vendor_finance_audit_events
 WHERE action NOT IN (
   'PROJECT_ACCOUNTANT_ASSIGNED',
   'PROJECT_ACCOUNTANT_ENDED',
   'PROJECT_VENDOR_LINK_UPDATED',
   'GLOBAL_ROLE_ASSIGNED',
   'GLOBAL_ROLE_ENDED',
   'ACCOUNTING_PERIOD_CREATED',
   'ACCOUNTING_PERIOD_CLOSED',
   'ACCOUNTING_PERIOD_REOPENED'
 );

DELETE FROM public.vendor_finance_idempotency
 WHERE action NOT IN (
   'ASSIGN_PROJECT_ACCOUNTANT',
   'END_PROJECT_ACCOUNTANT',
   'SET_PROJECT_VENDOR_LINK',
   'ASSIGN_GLOBAL_ROLE',
   'END_GLOBAL_ROLE',
   'CREATE_ACCOUNTING_PERIOD',
   'CLOSE_ACCOUNTING_PERIOD',
   'REOPEN_ACCOUNTING_PERIOD'
 );

DELETE FROM public.vendor_finance_evidence;
DELETE FROM public.vendor_finance_reconciliations;
DELETE FROM public.vendor_finance_subledger_classifications;
DELETE FROM public.vendor_finance_shared_advance_movements;
DELETE FROM public.vendor_finance_entries;
DELETE FROM public.vendor_finance_opening_batches;

-- 3. Immediately re-enable all 8 named immutable/lifecycle triggers before assertions & COMMIT.
ALTER TABLE public.vendor_finance_evidence
  ENABLE TRIGGER vendor_finance_evidence_lifecycle_guard;
ALTER TABLE public.vendor_finance_reconciliations
  ENABLE TRIGGER vendor_finance_reconciliations_immutable;
ALTER TABLE public.vendor_finance_subledger_classifications
  ENABLE TRIGGER vendor_finance_subledger_classifications_immutable;
ALTER TABLE public.vendor_finance_shared_advance_movements
  ENABLE TRIGGER vendor_finance_shared_advance_movements_immutable;
ALTER TABLE public.vendor_finance_entries
  ENABLE TRIGGER vendor_finance_entries_immutable;
ALTER TABLE public.vendor_finance_opening_batches
  ENABLE TRIGGER vendor_finance_opening_batches_immutable;
ALTER TABLE public.vendor_finance_audit_events
  ENABLE TRIGGER vendor_finance_audit_events_immutable;
ALTER TABLE public.vendor_finance_idempotency
  ENABLE TRIGGER vendor_finance_idempotency_immutable;

-- 4. Post-reset fail-closed assertions (any failure rolls back the entire transaction).
DO $$
DECLARE
  v_residual_tx bigint;
  v_disabled_triggers integer;
  v_rec record;
  v_post_count bigint;
  v_post_digest text;
  v_preserved_audit_actions CONSTANT text[] := ARRAY[
    'PROJECT_ACCOUNTANT_ASSIGNED',
    'PROJECT_ACCOUNTANT_ENDED',
    'PROJECT_VENDOR_LINK_UPDATED',
    'GLOBAL_ROLE_ASSIGNED',
    'GLOBAL_ROLE_ENDED',
    'ACCOUNTING_PERIOD_CREATED',
    'ACCOUNTING_PERIOD_CLOSED',
    'ACCOUNTING_PERIOD_REOPENED'
  ];
  v_preserved_idem_actions CONSTANT text[] := ARRAY[
    'ASSIGN_PROJECT_ACCOUNTANT',
    'END_PROJECT_ACCOUNTANT',
    'SET_PROJECT_VENDOR_LINK',
    'ASSIGN_GLOBAL_ROLE',
    'END_GLOBAL_ROLE',
    'CREATE_ACCOUNTING_PERIOD',
    'CLOSE_ACCOUNTING_PERIOD',
    'REOPEN_ACCOUNTING_PERIOD'
  ];
BEGIN
  SELECT (
    (SELECT count(*) FROM public.vendor_finance_evidence) +
    (SELECT count(*) FROM public.vendor_finance_reconciliations) +
    (SELECT count(*) FROM public.vendor_finance_subledger_classifications) +
    (SELECT count(*) FROM public.vendor_finance_shared_advance_movements) +
    (SELECT count(*) FROM public.vendor_finance_entries) +
    (SELECT count(*) FROM public.vendor_finance_opening_batches) +
    (SELECT count(*) FROM public.vendor_finance_audit_events WHERE action <> ALL(v_preserved_audit_actions)) +
    (SELECT count(*) FROM public.vendor_finance_idempotency WHERE action <> ALL(v_preserved_idem_actions))
  )::bigint
    INTO v_residual_tx;

  IF coalesce(v_residual_tx, -1) <> 0 THEN
    RAISE EXCEPTION 'FINANCE_V2_RESET_FAILED: residual transactional rows = %', v_residual_tx
      USING ERRCODE = '55000';
  END IF;

  SELECT count(*)::integer
    INTO v_disabled_triggers
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND (c.relname LIKE 'vendor_finance_%' OR c.relname LIKE 'finance_%')
     AND NOT t.tgisinternal
     AND t.tgenabled <> 'O';

  IF coalesce(v_disabled_triggers, -1) <> 0 THEN
    RAISE EXCEPTION 'FINANCE_V2_RESET_FAILED: % non-origin trigger(s) left disabled/non-O', v_disabled_triggers
      USING ERRCODE = '55000';
  END IF;

  FOR v_rec IN SELECT key, row_count, digest FROM _finance_v2_reset_baseline LOOP
    CASE v_rec.key
      WHEN 'vendor_finance_document_counters' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.doc_year), '')
                 || '|sum:' || coalesce(sum(r.last_seq), 0)::text
          INTO v_post_count, v_post_digest
          FROM public.vendor_finance_document_counters r;
      WHEN 'vendor_finance_project_accountants' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.vendor_finance_project_accountants r;
      WHEN 'vendor_finance_global_roles' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.vendor_finance_global_roles r;
      WHEN 'vendor_finance_project_vendors' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.vendor_finance_project_vendors r;
      WHEN 'finance_accounting_periods' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.period_id), '')
          INTO v_post_count, v_post_digest
          FROM public.finance_accounting_periods r;
      WHEN 'vendors' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.vendor_id), '')
          INTO v_post_count, v_post_digest
          FROM public.vendors r;
      WHEN 'collaborators' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.collaborator_id), '')
          INTO v_post_count, v_post_digest
          FROM public.collaborators r;
      WHEN 'direct_entry_vendor_revisions' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.direct_entry_vendor_revisions r;
      WHEN 'direct_entry_collaborator_revisions' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.direct_entry_collaborator_revisions r;
      WHEN 'direct_entry_app_users' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.app_user_id), '')
          INTO v_post_count, v_post_digest
          FROM public.direct_entry_app_users r;
      WHEN 'partner_code_registry' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.partner_code_registry r;
      WHEN 'partner_accounts' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.partner_accounts r;
      WHEN 'worker_accounts' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.worker_accounts r;
      WHEN 'direct_entry_projects' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.project_id), '')
          INTO v_post_count, v_post_digest
          FROM public.direct_entry_projects r;
      WHEN 'organization_department_memberships' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.organization_department_memberships r;
      WHEN 'authz_user_groups' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.authz_user_groups r;
      WHEN 'authz_user_group_members' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.authz_user_group_members r;
      WHEN 'direct_entries' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.direct_entries r;
      WHEN 'worker_attendance_events' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.worker_attendance_events r;
      WHEN 'direct_entry_document_objects' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.direct_entry_document_objects r;
      WHEN 'recruitment_project_briefs' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.recruitment_project_briefs r;
      WHEN 'salary_advance_requests' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.salary_advance_requests r;
      WHEN 'vendor_finance_audit_events_preserved' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY r.audit_id), '')
          INTO v_post_count, v_post_digest
          FROM public.vendor_finance_audit_events r
         WHERE r.action = ANY(v_preserved_audit_actions);
      WHEN 'vendor_finance_idempotency_preserved' THEN
        SELECT count(*)::bigint,
               coalesce(pg_catalog.string_agg(pg_catalog.md5(pg_catalog.to_jsonb(r)::text), ',' ORDER BY pg_catalog.md5(pg_catalog.to_jsonb(r)::text)), '')
          INTO v_post_count, v_post_digest
          FROM public.vendor_finance_idempotency r
         WHERE r.action = ANY(v_preserved_idem_actions);
    END CASE;

    IF v_post_count <> v_rec.row_count OR v_post_digest IS DISTINCT FROM v_rec.digest THEN
      RAISE EXCEPTION 'FINANCE_V2_RESET_FAILED: preserved table % mutated (count % -> %)',
        v_rec.key, v_rec.row_count, v_post_count
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $$;

COMMIT;
