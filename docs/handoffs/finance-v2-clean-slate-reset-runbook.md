# Finance v2 Clean-Slate Transactional Ledger Reset Runbook

> **Scope & Environment Guardrail:** This runbook and `scripts/finance-v2-clean-slate-reset.sql` wipe **only pre-v2 transactional Vendor/CTV finance ledger records** while preserving 100% of document counters (`VFIN-YYYY-NNNNNN` continuity), master catalogs, portal/staff accounts, finance governance, RBAC/org, recruitment, direct-entry, attendance, document, and salary-advance data.
> **NEVER** run this against Green or Production without explicit Owner/T0 approval, a verified `pg_dump` + `pg_restore` test, and an exported evidence manifest.

---

## 1. Deliverables & Architecture

| Artifact | Purpose |
| :--- | :--- |
| `scripts/finance-v2-clean-slate-reset.sql` | Standalone operator SQL script (`BEGIN; ... COMMIT;`) disabling/re-enabling ONLY the 8 named immutable/lifecycle triggers, deleting transactional rows in strict child -> parent FK order, asserting zero residual transactional rows, asserting 100% digest/count preservation of non-transactional tables, and asserting all `vendor_finance_*` / `finance_*` triggers have `tgenabled = 'O'`. |
| `scripts/finance-v2-reset-rehearsal.mjs` | Isolated local PostgreSQL 18 rehearsal harness (`initdb` + `pg_ctl`) that applies all migrations, seeds realistic Vendor + CTV + shared advance + evidence + governance + attendance/salary-advance data, verifies `pg_dump` + `pg_restore` into a fresh scratch DB, runs `scripts/finance-v2-clean-slate-reset.sql`, asserts all invariants, verifies post-reset Vendor/CTV voucher creation with continuous `VFIN-YYYY-NNNNNN` numbering, and simulates post-commit object storage cleanup. |
| `docs/handoffs/finance-v2-clean-slate-reset-runbook.md` | This operator runbook & rehearsal evidence record. |

---

## 2. Exact Reset vs. Preservation Scope

### A. Wiped Tables / Selectively Filtered Rows (Strict Child -> Parent FK Order)

1. `public.vendor_finance_audit_events` (**Selective `DELETE`**)
   - Deletes all transactional audit events (`ENTRY_RECORDED`, `ENTRY_REVERSED`, `OPENING_BATCH_APPLIED`, `RECONCILIATION_CREATED`, `EVIDENCE_*`, `SHARED_ADVANCE_*`, etc.).
   - **Preserves** governance & accounting period audit actions (`PROJECT_ACCOUNTANT_ASSIGNED`, `PROJECT_ACCOUNTANT_ENDED`, `PROJECT_VENDOR_LINK_UPDATED`, `GLOBAL_ROLE_ASSIGNED`, `GLOBAL_ROLE_ENDED`, `ACCOUNTING_PERIOD_CREATED`, `ACCOUNTING_PERIOD_CLOSED`, `ACCOUNTING_PERIOD_REOPENED`).
2. `public.vendor_finance_idempotency` (**Selective `DELETE`**)
   - Deletes all transactional idempotency keys (`RECORD_ENTRY`, `REVERSE_ENTRY`, `APPLY_OPENING_BATCH`, `CREATE_RECONCILIATION`, `RESERVE_EVIDENCE`, `FUND_SHARED_ADVANCE`, `RECORD_VENDOR_REFUND`, `APPLY_SHARED_ADVANCE_OFFSET`, `RECORD_PAYMENT_WITH_OFFSET`, `REVERSE_SHARED_ADVANCE_MOVEMENT`, `CLASSIFY_SUBLEDGER`, etc.).
   - **Preserves** governance & accounting period idempotency keys (`ASSIGN_PROJECT_ACCOUNTANT`, `END_PROJECT_ACCOUNTANT`, `SET_PROJECT_VENDOR_LINK`, `ASSIGN_GLOBAL_ROLE`, `END_GLOBAL_ROLE`, `CREATE_ACCOUNTING_PERIOD`, `CLOSE_ACCOUNTING_PERIOD`, `REOPEN_ACCOUNTING_PERIOD`).
3. `public.vendor_finance_evidence` (**Full `DELETE`**) — clears DB metadata for `RESERVED` / `READY` / `FAILED` / `EXPIRED` evidence objects (FKs -> `vendor_finance_entries`, `vendor_finance_reconciliations`).
4. `public.vendor_finance_reconciliations` (**Full `DELETE`**) — clears balance confirmation snapshots.
5. `public.vendor_finance_subledger_classifications` (**Full `DELETE`**) — clears `UNCLASSIFIED` -> `SEASONAL`/`OFFICIAL` classification logs.
6. `public.vendor_finance_shared_advance_movements` (**Full `DELETE`**) — clears Vendor/CTV shared advance funding, refunds, offsets, and reversals (self-FK `reverses_movement_id` + FK `project_entry_id` -> `vendor_finance_entries`).
7. `public.vendor_finance_entries` (**Full `DELETE`**) — clears all ledger entries, adjustments, payments, offsets, opening entries, and reversals (self-FK `reverses_entry_id` + FK `opening_batch_id`).
8. `public.vendor_finance_opening_batches` (**Full `DELETE`**) — clears legacy opening balance batch headers.

### B. Explicitly Preserved 100%

- **Document Counters (CRITICAL):** `public.vendor_finance_document_counters` (`doc_year`, `last_seq`, `updated_at`) — kept **100% untouched** so newly issued `VFIN-YYYY-NNNNNN` codes continue monotonically from `last_seq + 1` and never collide with previously exported vouchers.
- **Master Catalogs & Revisions:** `public.vendors`, `public.collaborators`, `public.direct_entry_vendor_revisions`, `public.direct_entry_collaborator_revisions`, `public.direct_entry_projects`.
- **Accounts & Portals:** `public.direct_entry_app_users`, `public.partner_code_registry`, `public.partner_accounts`, `public.worker_accounts`, `public.worker_account_entry_links`, `public.worker_account_events`.
- **Finance Governance & Periods:** `public.vendor_finance_project_accountants`, `public.vendor_finance_global_roles`, `public.vendor_finance_project_vendors`, `public.finance_accounting_periods` (empty on fresh v2 deploy or preserved if pre-configured), plus preserved governance/period rows in `vendor_finance_audit_events` & `vendor_finance_idempotency`.
- **RBAC & Organization:** `public.organization_departments`, `public.organization_department_memberships`, `public.organization_persons`, `public.organization_account_person_links`, `public.organization_person_department_memberships`, `public.authz_user_groups`, `public.authz_user_group_capabilities`, `public.authz_user_group_module_roles`, `public.authz_user_group_members`, `public.direct_entry_capability_grants`, `public.direct_entry_scope_grants`.
- **Unrelated Modules:** all `public.recruitment_*`, `public.direct_entries`, `public.worker_attendance_*`, `public.direct_entry_document_*`, `public.work_report_*`, `public.leave_*`, and `public.salary_advance_*` tables.

---

## 3. Storage Provider & Exact Object Key Patterns

Verified from `src/lib/vendor-finance/r2-evidence-storage.ts` and `src/lib/direct-entry/r2-document-storage.ts`:

- **Provider selection (`DOCUMENT_STORAGE_PROVIDER`):**
  - `cloudflare_r2` (default when `DOCUMENT_STORAGE_PROVIDER` is unset):
    - Uses `R2_ACCOUNT_ID`, `R2_BUCKET_NAME` (`hrp-bi-preview` for `preview`, `hrp-bi-product` for `production`), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`.
    - Environment prefix resolves from `DOCUMENT_STORAGE_ENVIRONMENT` (`preview` | `production`), falling back to `VERCEL_ENV === "production" ? "production" : "preview"`.
  - `vpsttt` (S3-compatible object storage on VPS):
    - Requires explicit `DOCUMENT_STORAGE_ENVIRONMENT` (`preview` | `production`), `VPSTTT_STORAGE_ENDPOINT` (`https://...`), `VPSTTT_STORAGE_REGION`, `VPSTTT_STORAGE_BUCKET`, `VPSTTT_STORAGE_ACCESS_KEY_ID`, `VPSTTT_STORAGE_SECRET_ACCESS_KEY`, optional `VPSTTT_STORAGE_FORCE_PATH_STYLE` (default `true`).
- **Finance Evidence Key Format:**
  - DB column `public.vendor_finance_evidence.storage_key` matches:
    `^vfin-01/(?:entry|reconciliation)/<uuid>/<uuid>$`
  - **Staged object key:** `${DOCUMENT_STORAGE_ENVIRONMENT}/staging/${storage_key}` (`vfinStagingObjectKey`)
  - **Final object key:** `${DOCUMENT_STORAGE_ENVIRONMENT}/final/${storage_key}` (`vfinFinalObjectKey`)
- **Shared Bucket Isolation Warning:**
  - The object bucket is **SHARED** with `direct-entry/` (`p1.6/...`), `enrollment-staging/`, `worker_attendance_photos`, and `salary-advance/`.
  - **NEVER** purge the bucket or top-level `${env}/staging/` / `${env}/final/` prefixes! Delete **only** the exact `${env}/staging/vfin-01/...` and `${env}/final/vfin-01/...` keys exported from `public.vendor_finance_evidence` prior to reset.

---

## 4. Mandatory Step-by-Step Operator Procedure

### Step 0 — Maintenance Window & Read-Only Pre-Reset Inspection

Confirm maintenance window is active (no concurrent finance writes) and inspect current counts:

```sql
SELECT 'vendor_finance_opening_batches' AS table_name, count(*)::bigint AS row_count FROM public.vendor_finance_opening_batches
UNION ALL SELECT 'vendor_finance_entries', count(*) FROM public.vendor_finance_entries
UNION ALL SELECT 'vendor_finance_shared_advance_movements', count(*) FROM public.vendor_finance_shared_advance_movements
UNION ALL SELECT 'vendor_finance_subledger_classifications', count(*) FROM public.vendor_finance_subledger_classifications
UNION ALL SELECT 'vendor_finance_reconciliations', count(*) FROM public.vendor_finance_reconciliations
UNION ALL SELECT 'vendor_finance_evidence', count(*) FROM public.vendor_finance_evidence
UNION ALL SELECT 'vendor_finance_audit_events (wiped)', count(*) FROM public.vendor_finance_audit_events
  WHERE action NOT IN ('PROJECT_ACCOUNTANT_ASSIGNED','PROJECT_ACCOUNTANT_ENDED','PROJECT_VENDOR_LINK_UPDATED','GLOBAL_ROLE_ASSIGNED','GLOBAL_ROLE_ENDED','ACCOUNTING_PERIOD_CREATED','ACCOUNTING_PERIOD_CLOSED','ACCOUNTING_PERIOD_REOPENED')
UNION ALL SELECT 'vendor_finance_audit_events (preserved)', count(*) FROM public.vendor_finance_audit_events
  WHERE action IN ('PROJECT_ACCOUNTANT_ASSIGNED','PROJECT_ACCOUNTANT_ENDED','PROJECT_VENDOR_LINK_UPDATED','GLOBAL_ROLE_ASSIGNED','GLOBAL_ROLE_ENDED','ACCOUNTING_PERIOD_CREATED','ACCOUNTING_PERIOD_CLOSED','ACCOUNTING_PERIOD_REOPENED')
UNION ALL SELECT 'vendor_finance_idempotency (wiped)', count(*) FROM public.vendor_finance_idempotency
  WHERE action NOT IN ('ASSIGN_PROJECT_ACCOUNTANT','END_PROJECT_ACCOUNTANT','SET_PROJECT_VENDOR_LINK','ASSIGN_GLOBAL_ROLE','END_GLOBAL_ROLE','CREATE_ACCOUNTING_PERIOD','CLOSE_ACCOUNTING_PERIOD','REOPEN_ACCOUNTING_PERIOD')
UNION ALL SELECT 'vendor_finance_idempotency (preserved)', count(*) FROM public.vendor_finance_idempotency
  WHERE action IN ('ASSIGN_PROJECT_ACCOUNTANT','END_PROJECT_ACCOUNTANT','SET_PROJECT_VENDOR_LINK','ASSIGN_GLOBAL_ROLE','END_GLOBAL_ROLE','CREATE_ACCOUNTING_PERIOD','CLOSE_ACCOUNTING_PERIOD','REOPEN_ACCOUNTING_PERIOD')
UNION ALL SELECT 'finance_accounting_periods (preserved)', count(*) FROM public.finance_accounting_periods
UNION ALL SELECT 'vendor_finance_document_counters (preserved)', count(*) FROM public.vendor_finance_document_counters
UNION ALL SELECT 'vendors (preserved)', count(*) FROM public.vendors
UNION ALL SELECT 'collaborators (preserved)', count(*) FROM public.collaborators
UNION ALL SELECT 'partner_accounts (preserved)', count(*) FROM public.partner_accounts
UNION ALL SELECT 'direct_entries (preserved)', count(*) FROM public.direct_entries
UNION ALL SELECT 'worker_attendance_events (preserved)', count(*) FROM public.worker_attendance_events
UNION ALL SELECT 'salary_advance_requests (preserved)', count(*) FROM public.salary_advance_requests;
```

### Step 1 — Export Evidence Storage Manifest BEFORE DB Reset

Export all `vendor_finance_evidence` keys to a local timestamped JSON/CSV manifest **before** any DB delete (because Step 3 deletes the `vendor_finance_evidence` rows):

```bash
psql "$DATABASE_URL" -X -A -t -c "
  SELECT jsonb_agg(
    jsonb_build_object(
      'evidence_id', evidence_id,
      'status', status,
      'storage_key', storage_key,
      'entry_id', entry_id,
      'reconciliation_id', reconciliation_id,
      'cleaned_up_at', cleaned_up_at
    ) ORDER BY reserved_at ASC, evidence_id ASC
  )
  FROM public.vendor_finance_evidence;
" > /tmp/vfin-evidence-manifest-$(date +%Y%m%d-%H%M%S).json
```

### Step 2 — Full `pg_dump` Backup & Verified `pg_restore` Test BEFORE DB Reset

1. Take a custom-format backup (`pg_dump --format=custom`) of the target database:
   ```bash
   pg_dump --format=custom --no-owner --no-privileges \
     --file="/tmp/bi-pre-fin-v2-reset-$(date +%Y%m%d-%H%M%S).dump" \
     "$DATABASE_URL"
   ```
2. Verify restore capability into a scratch/temp database **before** running the reset:
   ```bash
   createdb "$SCRATCH_VERIFY_DB_URL"
   pg_restore --no-owner --no-privileges --exit-on-error \
     --dbname="$SCRATCH_VERIFY_DB_URL" \
     "/tmp/bi-pre-fin-v2-reset-....dump"
   psql "$SCRATCH_VERIFY_DB_URL" -c "SELECT count(*) FROM public.vendor_finance_entries;"
   ```
   Do **not** proceed to Step 3 unless `pg_restore --exit-on-error` exits `0` and row counts match Step 0.

### Step 3 — Execute Atomic SQL Reset & Verify Post-Reset DB State

Run the single-transaction reset script:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/finance-v2-clean-slate-reset.sql
```

Any invariant mismatch (residual wiped row, mutated preserved table/counter digest, or trigger with `tgenabled <> 'O'`) raises `55000` and **rolls back the entire transaction automatically**.

Verify post-reset state explicitly:
- All 6 wiped finance tables (`opening_batches`, `entries`, `shared_advance_movements`, `subledger_classifications`, `reconciliations`, `evidence`) have `count(*) = 0`.
- `vendor_finance_document_counters` has identical `doc_year` and `last_seq` values as Step 0.
- `pg_trigger` shows 0 non-internal `vendor_finance_%` / `finance_%` triggers with `tgenabled <> 'O'`.

### Step 4 — Post-Commit Object Storage Cleanup (Separate Step AFTER Step 3 Commits)

Only **after** Step 3 has committed and post-reset counts are verified:
- Read the exported evidence manifest from Step 1.
- For each `storage_key` in the manifest, delete both `${DOCUMENT_STORAGE_ENVIRONMENT}/staging/${storage_key}` and `${DOCUMENT_STORAGE_ENVIRONMENT}/final/${storage_key}` from the configured provider (`cloudflare_r2` or `vpsttt`), treating `404`/`NoSuchKey` as idempotent success.
- Because DB reset already committed, partial/transient S3 errors can be safely retried from the saved Step 1 manifest without risking live DB consistency or deleting objects before DB commit.

---

## 5. Rollback & Recovery Procedure

- **If Step 3 fails during execution:** PostgreSQL rolls back `BEGIN; ... COMMIT;` automatically. Zero DB rows and zero storage objects are modified.
- **If Step 3 committed and a business rollback is needed before Step 4:** Restore from the verified Step 2 `pg_dump` archive into the target instance; because Step 4 has not deleted storage objects yet, all evidence links remain 100% intact.
- **If Step 4 already ran:** Restore DB from the Step 2 `pg_dump` (or point-in-time recovery); evidence objects deleted in Step 4 are unrecoverable unless bucket versioning/lifecycle retention is enabled on R2/vpsttt.

---

## 6. Isolated PostgreSQL 18 Rehearsal Record

Executed on an isolated local PostgreSQL 18.6 cluster (`initdb` + `pg_ctl`) via:

```bash
node scripts/finance-v2-reset-rehearsal.mjs
```

### Observed Summary

- **Migrations applied:** `282 / 282` (`supabase/migrations/*.sql`)
- **Pre-reset `pg_dump` & `pg_restore` verification:** `pg_dump --format=custom` produced `4,938,393` bytes; `pg_restore --exit-on-error` into fresh database `restore_verify` succeeded with 1:1 identical table counts and document counters (`doc_year = 2026, last_seq = 12`).
- **Reset script execution:** `psql -v ON_ERROR_STOP=1 -f scripts/finance-v2-clean-slate-reset.sql` committed atomically.
- **Trigger integrity after reset:** `disabled_triggers_after_reset = 0` (`tgenabled = 'O'` on all `vendor_finance_%` and `finance_%` triggers); `DELETE` on newly inserted post-reset entry blocked by `VENDOR_FINANCE_IMMUTABLE_RECORD`.
- **Document counter continuity (`VFIN-YYYY-NNNNNN`):**
  - Max pre-reset `document_no`: `VFIN-2026-000011` (`last_seq = 12` including shared advance voucher `12`)
  - Immediately after reset: `last_seq = 12` (100% preserved)
  - Fresh post-reset Vendor voucher (`VAT`): `VFIN-2026-000013` (`vendor_sequence = 1`, `balance_after_minor = 2500000`)
  - Fresh post-reset CTV (`COLLABORATOR`, `TNCN`) voucher: `VFIN-2026-000014` (`vendor_sequence = 1`, `balance_after_minor = 1200000`)
  - Final counter: `last_seq = 14` (zero voucher number collision/reuse)
- **Post-commit storage cleanup simulation:** Deleted `4` exact `${env}/{staging,final}/vfin-01/...` keys from the pre-reset manifest strictly *after* DB commit; `1` non-finance key (`preview/final/p1.6/...`) in the shared bucket remained untouched.

### Counts Before vs. After Reset

| Table / Scope | Before Reset | After Reset | Expected |
| :--- | ---: | ---: | :--- |
| `vendor_finance_opening_batches` | 1 | 0 | Wiped (`0`) |
| `vendor_finance_entries` | 7 | 0 | Wiped (`0`) |
| `vendor_finance_shared_advance_movements` | 5 | 0 | Wiped (`0`) |
| `vendor_finance_subledger_classifications` | 0 | 0 | Wiped (`0`) |
| `vendor_finance_reconciliations` | 1 | 0 | Wiped (`0`) |
| `vendor_finance_evidence` | 2 | 0 | Wiped (`0`) |
| `vendor_finance_audit_events` (transactional) | 14 | 0 | Wiped (`0`) |
| `vendor_finance_idempotency` (transactional) | 12 | 0 | Wiped (`0`) |
| `vendor_finance_audit_events` (governance/period) | 2 | 2 | Preserved 100% |
| `vendor_finance_idempotency` (governance/period) | 2 | 2 | Preserved 100% |
| `vendor_finance_document_counters` (`last_seq=12`) | 1 | 1 | Preserved 100% |
| `vendor_finance_project_accountants` | 1 | 1 | Preserved 100% |
| `finance_accounting_periods` | 1 | 1 | Preserved 100% |
| `vendors` / `direct_entry_vendor_revisions` | 1 / 1 | 1 / 1 | Preserved 100% |
| `collaborators` / `direct_entry_collaborator_revisions` | 1 / 1 | 1 / 1 | Preserved 100% |
| `direct_entry_app_users` | 6 | 6 | Preserved 100% |
| `partner_code_registry` / `partner_accounts` | 2 / 2 | 2 / 2 | Preserved 100% |
| `worker_accounts` | 1 | 1 | Preserved 100% |
| `direct_entry_projects` | 1 | 1 | Preserved 100% |
| `organization_department_memberships` | 1 | 1 | Preserved 100% |
| `authz_user_groups` / `authz_user_group_members` | 11 / 2 | 11 / 2 | Preserved 100% |
| `direct_entries` | 1 | 1 | Preserved 100% |
| `worker_attendance_events` | 1 | 1 | Preserved 100% |
| `direct_entry_document_objects` | 1 | 1 | Preserved 100% |
| `recruitment_project_briefs` | 1 | 1 | Preserved 100% |
| `salary_advance_requests` | 1 | 1 | Preserved 100% |

