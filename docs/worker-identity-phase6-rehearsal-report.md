# Phase 6.1 Worker Identity — Data Dry-Run, Idempotent Backfill, Reconciliation Audit & Safe Rollback Rehearsal Report

- **Overall Verdict**: **FULL_PASS** (0 drift across all executed dimensions; 0 required groups skipped)
- **allPassed / fullCoverage / executedChecksPassed**: `true` / `true` / `true`
- **Generated At**: `2026-12-06T05:06:55.253Z`
- **Environment Mode**: `ephemeral-pg18-synthetic` (`LC_COLLATE='C'`, `LC_CTYPE='C'`, migrations applied: `299`)
- **PII Safety**: Zero raw 12-digit CCCDs, 9-digit CMNDs, DOBs, phones, or full names emitted in this report.

> **Environment Scope Notice (Honest Boundary)**
> This rehearsal executed exclusively against an **isolated ephemeral local PostgreSQL 18 cluster** (`LC_COLLATE='C'`, `LC_CTYPE='C'`, all 299 migrations applied, torn down cleanly on exit) populated with a deterministic synthetic UAT-like dataset. **No live UAT database, no live production database, and no live `HRpartner-survey` webhook were touched.** Use the Operator Runbook in Section 6 when T0 authorizes running against an isolated UAT copy.

## 1. Coverage & Skipped Checks Table

| Verification Group | Status | Checked / Scope | Missing CLI Flags / Notes |
| --- | --- | --- | --- |
| `dryRun` | `PASSED` | 24 rows (20 active; projected 7 profiles, 12 aliases, 2 holds) | - |
| `identityAndEpisodes` | `PASSED` | 24 episodes (12 mapped after Run #1), 3 triggers monitored | - |
| `legacyCodeResolution` | `PASSED` | 24 `hrp-` (100%), 8/8 `NLD-` | - |
| `linkedSubsystems` | `PASSED` | 1 accts, 1 links, 1 attend, 1 sal-adv, 8 docs, 44 status events | - |
| `editHistoryAndPermissions` | `PASSED` | admin RPC: checked (3 rows); non-admin denial: checked (true/true) | - |
| `reportingSqlBaseline` | `PASSED` | 3 period(s) observed (D:10 / CTV:5 / V:5) | - |
| `reportingScopedFactsAndOverview` | `PASSED` | 3 periods checked (2026-10, 2026-11, 2026-12); Android invariants PASS | - |
| `partnerVendorSummary` | `PASSED` | 3 periods checked (2026-10, 2026-11, 2026-12); vendor `V_P6_REH` | - |
| `idempotencyAndRollback` | `PASSED` | Run #1 -> Run #2 (0 delta) -> Rollback (=== BEFORE) -> Run #3 (=== Run #1) | - |

## 2. Stage-by-Stage Execution Ledger

| Stage / Run | Status | Profiles Δ | Aliases Δ | Holds Δ | Entries Linked Δ | `NLD-` Counter | Verdict |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| Stage 1 — Phase 1 Dry-Run (`REPEATABLE READ READ ONLY`) | READ_ONLY | 0 | 0 | 0 | 0 | 1 → 1 | PASS (projected 7 profiles, 12 aliases, 2 holds) |
| Stage 3a — Backfill Apply (Run #1) | `APPLIED` | +7 | +12 | +2 | +12 | 1 → 8 | PASS (exact dry-run parity, 0 drift) |
| Stage 3b — Idempotency Re-Run (Run #2) | `APPLIED` | +0 | +0 | +0 | +0 | 8 → 8 | PASS (0 new rows, 0 counter burn) |
| Stage 5a — Safe Rollback of Run #1 | `ROLLED_BACK` | -7 | -12 | -2 | -12 | 8 → 1 | PASS (`POST_ROLLBACK === BEFORE`) |
| Stage 5b — Clean Re-Apply (Run #3) | `APPLIED` | +7 | +12 | +2 | +12 | 1 → 8 | PASS (repeatable recovery) |

## 3. Full Reconciliation Audit Table (`BEFORE` → `Run #1` → `Run #2` → `POST-ROLLBACK` → `Run #3`)

| Dimension / Metric | BEFORE | AFTER Run #1 | AFTER Run #2 | POST-ROLLBACK | AFTER Run #3 | Audit Check |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Canonical `worker_profiles` (active) | 1 | 8 | 8 | 1 | 8 | Pre-existing + backfilled; exact revert |
| Profiles by status (`VERIFIED` / `PENDING` / `LEGACY`) | 0/1/0 | 2/6/0 | 2/6/0 | 0/1/0 | 2/6/0 | QR+docs → VERIFIED; others → PENDING |
| Zero-episode canonical profiles | 1 | 1 | 1 | 1 | 1 | Pre-existing 0-ep profile preserved |
| `worker_code_counters` (`NLD-` last_value) | 1 | 8 | 8 | 1 | 8 | Idempotent on Run #2; rewound safely on rollback |
| Active `worker_code_aliases` (`LEGACY_ENTRY_CODE`) | 0 | 12 | 12 | 0 | 12 | Matches mapped active episodes |
| OPEN `worker_identity_review_holds` (Conflict / MissingDOB / Transfer) | 0/0/0 | 1/1/0 | 1/1/0 | 0/0/0 | 1/1/0 | Quarantined only; 0 spurious transfer holds |
| `worker_profile_revisions` rows | 1 | 8 | 8 | 1 | 8 | Pre-existing + 1 per backfilled profile |
| `worker_identity_transfer_notifications` rows | 0 | 0 | 0 | 0 | 0 | 0 drift (no retroactive PM spam) |
| Total `direct_entries` episodes | 24 | 24 | 24 | 24 | 24 | `BEFORE === AFTER` (0 deleted/created) |
| `direct_entries` mapped / unmapped (`worker_id`) | 0/24 | 12/12 | 12/12 | 0/24 | 12/12 | Mapped on Apply; restored on Rollback |
| Lifecycle: Active Submitted / Draft / Review / Voided / Deleted | 20/1/1/1/1 | 20/1/1/1/1 | 20/1/1/1/1 | 20/1/1/1/1 | 20/1/1/1/1 | `BEFORE === AFTER` |
| Active status: ON(started) / ON(future) / OFF / UNCONFIRMED | 12/1/6/1 | 12/1/6/1 | 12/1/6/1 | 12/1/6/1 | 12/1/6/1 | `BEFORE === AFTER` |
| `intake_confirmation_status`: CONFIRMED / PENDING / FuturePending | 24/0/0 | 24/0/0 | 24/0/0 | 24/0/0 | 24/0/0 | `BEFORE === AFTER` (0 historical flip) |
| `direct_entries` immutable SHA-256 (prefix) | `054c94b2ba8c` | `054c94b2ba8c` | `054c94b2ba8c` | `054c94b2ba8c` | `054c94b2ba8c` | Byte-for-byte identical across all 5 states |
| Legacy `hrp-` resolution (`found` / total, alias / unmapped) | 24/24 (0/24) | 24/24 (12/12) | 24/24 (12/12) | 24/24 (0/24) | 24/24 (12/12) | 100% resolved, 0 mismatches |
| Canonical `NLD-` resolution (`found` / total) | 1/1 | 8/8 | 8/8 | 1/1 | 8/8 | 100% resolved |
| Edit history (`direct_entry_revisions` / `worker_edit_history_search`) | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | `BEFORE === AFTER` |
| Profile edit history RPC (`worker_identity_list_profile_edit_history`) | 1 | 8 | 8 | 1 | 8 | Includes BACKFILL_APPLY revisions; reverts cleanly |
| Permission boundary (non-admin denied history / holds) | true/true | true/true | true/true | true/true | true/true | `true/true` across all 5 states |
| `worker_accounts` (total / ACTIVE) & `links` (total / VERIFIED) | 1(1) / 1(1) | 1(1) / 1(1) | 1(1) / 1(1) | 1(1) / 1(1) | 1(1) / 1(1) | `BEFORE === AFTER` (hashes match) |
| `worker_attendance_events` (total / distinct entries) | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | `BEFORE === AFTER` (hash match) |
| `salary_advance_requests` (total / VND) | 1/750000 | 1/750000 | 1/750000 | 1/750000 | 1/750000 | `BEFORE === AFTER` (hash match) |
| Documents (`CCCD_F/B/PORTRAIT/CONTRACT` / current) | 2/2/2/2 (8) | 2/2/2/2 (8) | 2/2/2/2 (8) | 2/2/2/2 (8) | 2/2/2/2 (8) | `BEFORE === AFTER` |
| `direct_entry_employment_status_events` (total) | 44 | 44 | 44 | 44 | 44 | `BEFORE === AFTER` (hash match) |
| Recruitment SQL totals (`D` / `CTV` / `V`) | D:10 / CTV:5 / V:5 | D:10 / CTV:5 / V:5 | D:10 / CTV:5 / V:5 | D:10 / CTV:5 / V:5 | D:10 / CTV:5 / V:5 | `BEFORE === AFTER` (0 drift) |
| `scoped_facts` 2026-10 (`D/CTV/V`) | D:4 / CTV:2 / V:1 | D:4 / CTV:2 / V:1 | D:4 / CTV:2 / V:1 | D:4 / CTV:2 / V:1 | D:4 / CTV:2 / V:1 | `BEFORE === AFTER` + entry_id hash match |
| `scoped_facts` 2026-11 (`D/CTV/V`) | D:3 / CTV:2 / V:3 | D:3 / CTV:2 / V:3 | D:3 / CTV:2 / V:3 | D:3 / CTV:2 / V:3 | D:3 / CTV:2 / V:3 | `BEFORE === AFTER` + entry_id hash match |
| `scoped_facts` 2026-12 (`D/CTV/V`) | D:3 / CTV:1 / V:1 | D:3 / CTV:1 / V:1 | D:3 / CTV:1 / V:1 | D:3 / CTV:1 / V:1 | D:3 / CTV:1 / V:1 | `BEFORE === AFTER` + entry_id hash match |
| `reporting_overview` 2026-10 (hired / working / `D/CTV/V`) | 7 / 3 / D:4 / CTV:2 / V:1 | 7 / 3 / D:4 / CTV:2 / V:1 | 7 / 3 / D:4 / CTV:2 / V:1 | 7 / 3 / D:4 / CTV:2 / V:1 | 7 / 3 / D:4 / CTV:2 / V:1 | `BEFORE === AFTER` + Android invariants PASS |
| `reporting_overview` 2026-11 (hired / working / `D/CTV/V`) | 8 / 10 / D:3 / CTV:2 / V:3 | 8 / 10 / D:3 / CTV:2 / V:3 | 8 / 10 / D:3 / CTV:2 / V:3 | 8 / 10 / D:3 / CTV:2 / V:3 | 8 / 10 / D:3 / CTV:2 / V:3 | `BEFORE === AFTER` + Android invariants PASS |
| `reporting_overview` 2026-12 (hired / working / `D/CTV/V`) | 5 / 13 / D:3 / CTV:1 / V:1 | 5 / 13 / D:3 / CTV:1 / V:1 | 5 / 13 / D:3 / CTV:1 / V:1 | 5 / 13 / D:3 / CTV:1 / V:1 | 5 / 13 / D:3 / CTV:1 / V:1 | `BEFORE === AFTER` + Android invariants PASS |
| `partner_vendor_recruitment_summary` 2026-10 | 1 (ON:0/OFF:1) | 1 (ON:0/OFF:1) | 1 (ON:0/OFF:1) | 1 (ON:0/OFF:1) | 1 (ON:0/OFF:1) | `BEFORE === AFTER` (0 vendor drift) |
| `partner_vendor_recruitment_summary` 2026-11 | 3 (ON:2/OFF:1) | 3 (ON:2/OFF:1) | 3 (ON:2/OFF:1) | 3 (ON:2/OFF:1) | 3 (ON:2/OFF:1) | `BEFORE === AFTER` (0 vendor drift) |
| `partner_vendor_recruitment_summary` 2026-12 | 1 (ON:1/OFF:0) | 1 (ON:1/OFF:0) | 1 (ON:1/OFF:0) | 1 (ON:1/OFF:0) | 1 (ON:1/OFF:0) | `BEFORE === AFTER` (0 vendor drift) |
| DB Triggers enabled (`version_guard`/`transfer_trg`/`rev_immut`) | O/O/O | O/O/O | O/O/O | O/O/O | O/O/O | All `O` (origin/enabled) |

## 4. Dry-Run Bucket Summary (Stage 1 — Read-Only)

| Dry-Run Bucket / Metric | Entries | Action During Backfill |
| --- | ---: | --- |
| `PROVISIONAL_SINGLE_CCCD12` | 3 | Create canonical `NLD-` profile, link `direct_entries.worker_id`, register `LEGACY_ENTRY_CODE` alias |
| `PROVISIONAL_CLUSTER_CLEAN` | 9 | Create 1 canonical `NLD-` per CCCD-12 (incl. NFC/NFD Vietnamese case/whitespace, A OFF→B ON, A+B active, future-dated, A/B/C parallel), link all episodes & aliases without flipping historical `CONFIRMED` |
| `REVIEW_IDENTITY_CONFLICT` | 2 | Quarantine: insert OPEN `LEGACY_IDENTITY_CONFLICT` hold; leave `worker_id IS NULL` |
| `REVIEW_MISSING_DOB` | 2 | Quarantine: insert OPEN `LEGACY_MISSING_DOB` hold; leave `worker_id IS NULL` |
| `LEGACY_CMND_9` | 2 | Leave `worker_id IS NULL` (valid 9-digit CMND; no permanent `NLD-` minted until upgraded to CCCD-12) |
| `MISSING_OR_INVALID_CCCD` | 2 | Leave `worker_id IS NULL` (missing or invalid `000000000` CMND; requires ops verification) |
| Excluded: `DRAFT` / `REVIEW` | 2 | Untouched (`worker_id IS NULL`) |
| Excluded: `VOIDED` / `DELETED` | 2 | Untouched (`worker_id IS NULL`) |

## 5. Quarantined Review Holds Summary (PII-Masked)

| Hold Reason | Status | Masked CCCD | Hash Ref | Source Episodes |
| --- | --- | --- | --- | ---: |
| `LEGACY_IDENTITY_CONFLICT` | `OPEN` | `001******301` | `CCCD#4eaa3c5f` | 2 |
| `LEGACY_MISSING_DOB` | `OPEN` | `001******302` | `CCCD#e1d6935a` | 2 |

## 6. Operator Runbook — Executing Against an Isolated UAT Copy (T0 Approval Required)

When T0 prepares a dedicated **isolated UAT PostgreSQL copy** (never run rehearsal/rollback on live UAT/Prod):

```bash
# 1. Read-only Phase 1 Dry-Run first (strict REPEATABLE READ READ ONLY, zero mutations):
node scripts/worker-identity-phase1-dry-run.mjs --database-url "$ISOLATED_UAT_COPY_URL" --markdown --out /tmp/phase1-dry-run-uat-copy.md

# 2. Full 5-stage rehearsal with 100% actor, permission & reporting coverage (fails closed with exit 1 if any required group is skipped):
node scripts/worker-identity-phase6-rehearsal.mjs \
  --database-url "$ISOLATED_UAT_COPY_URL" \
  --confirm-isolated-copy \
  --rehearse-all \
  --admin-app-user-id "$UAT_ADMIN_APP_USER_ID" \
  --non-admin-app-user-id "$UAT_NON_ADMIN_APP_USER_ID" \
  --partner-app-user-id "$UAT_PARTNER_APP_USER_ID" \
  --periods "2026-10,2026-11,2026-12" \
  --markdown --out /tmp/phase6-rehearsal-uat-copy.md
#   Notes: auth_subject is auto-resolved from public.direct_entry_app_users (override via --*-auth-user-id if needed).
#   Use --auto-periods to derive all YYYY-MM months present in direct_entries.first_work_date, --config <json> to load flags from JSON,
#   --skip-partner-check ONLY if target has 0 partner accounts, or --allow-partial to allow exit 0 on PARTIAL_INCOMPLETE (allPassed stays false).

# 3. Apply-only (single idempotent production/UAT backfill apply after dry-run & rehearsal sign-off):
node scripts/worker-identity-phase6-rehearsal.mjs --database-url "$TARGET_DB_URL" --confirm-isolated-copy --apply --admin-app-user-id "$UAT_ADMIN_APP_USER_ID" --run-label "uat-backfill-$(date +%Y%m%d)" --json

# 4. Emergency rollback of a specific run_id (fails closed if any post-apply live edits occurred on backfilled profiles):
node scripts/worker-identity-phase6-rehearsal.mjs --database-url "$TARGET_DB_URL" --confirm-isolated-copy --rollback-run "<RUN_UUID>" --json
```

### Operational Caveats for T0
- **Fail-Closed Coverage Gate:** External-copy rehearsals exit `1` with `verdict: PARTIAL_INCOMPLETE` and `allPassed: false` whenever `--admin-app-user-id`, `--non-admin-app-user-id`, `--partner-app-user-id` (unless `--skip-partner-check`), or `--periods` / `--auto-periods` are omitted.
- **Trigger Lock Window:** Linking historical `direct_entries.worker_id` temporarily disables `worker_identity_direct_entry_transfer_trg` inside the single apply transaction (requiring table-owner role such as `postgres` and taking a brief `ACCESS EXCLUSIVE` lock on `public.direct_entries`) so existing multi-active clusters (`multiActiveOnClusters`) are NOT retroactively flipped from `CONFIRMED` to `PENDING` and PMs are NOT spammed. Schedule apply during a short maintenance window.
- **Rollback Safety Barrier:** `rollbackWorkerIdentityBackfill` fails closed if any backfilled `worker_profiles` row has `version > 1`, was merged, gained external episodes, or triggered transfer notifications after apply; it also leaves `worker_code_counters` monotonic if concurrent `NLD-` allocations occurred after the run.

