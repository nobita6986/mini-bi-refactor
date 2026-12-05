# Worker Identity — Locked Phase 4 Backend API Contract

**Status:** LOCKED (T0 / Phase 5 Web UI & Circulating Mobile Clients)  
**Branch:** `codex/worker-identity-phase3-6`  
**Worktree:** `C:\CodeApp\BI-refactor-worktrees\worker-identity-phase3-6`  
**Total Migrations:** `296` (verified on ephemeral PG18 with `LC_COLLATE='C'`, `LC_CTYPE='C'`)

---

## 1. Frozen Git Commits & Phase 1–4 Migration Checksums

### Git Anchors
| Milestone | Commit SHA | Summary |
|---|---|---|
| Phase 1 Base (`#84`) | `42082309d0df8105abe7134e6389b9602ee11439` | Schema foundation (`worker_profiles`, `worker_code_aliases`, `worker_identity_review_holds`) |
| Phase 2 Base (`#86`) | `08e2c51b901fbf35e558f7ca0368a56939488e19` | Root profile APIs, Step 2 project attach & legacy write sync |
| Phase 3 Milestone #1 | `1e2432e8c1aefa285d15df5554c56a14de396170` | Cross-project transfers (`ON + PENDING`), Attendance #75 mid-shift, PM notifications, cron & recruitment count |

### Migration Manifest (LF, Exact SHA-256)
| Phase | Migration Filename | Bytes | SHA-256 |
|---|---|---:|---|
| Phase 1 | `supabase/migrations/20261205140000_worker_identity_phase1_schema.sql` | 27,687 | `7d547179e34e61149a2e57a9fd12608a63e5eb690c95b582721091eec8db5602` |
| Phase 2 | `supabase/migrations/20261205150000_worker_identity_phase2_rpcs.sql` | 348,333 | `fd8b7ce1f9af8b3643fdf9cece4618aac4cbe327f0ec75e2f4a8eb2a0787324c` |
| Phase 3 | `supabase/migrations/20261206100000_worker_identity_phase3_transfers_notifications_reporting.sql` | 208,399 | `8ae0b01c802fb89a53431e8c19265232147ae29597c3828bd83d0ad4ad1ed0f8` |
| Phase 4 | `supabase/migrations/20261206120000_worker_identity_phase4_web_contract_rpcs.sql` | 150,923 | `bd379b85055f97fa5f8eb06c98ec7bfc259d38345b779ad1b035e8d57c06feae` |
| Phase 5 | `supabase/migrations/20261206140000_worker_identity_phase5_export_and_withdraw_fields.sql` | 67,412 | `8369d381aab81800adc286ff96d60f8bd464a572b007f57b4702dfde925e3915` |
| PR #87 Review Fixes | `supabase/migrations/20261206160000_worker_identity_pr87_review_fixes.sql` | 128,723 | `64a7bfd6cfe556e59c522d71be4f330cb978059db2cd6d64132e39cd336bee04` |

---

## 2. Global Security, Idempotency & Privacy Rules

1. **Feature Flag Gate:** Every `/api/direct-entry/**` and `/api/admin/worker-edit-history` route checks `process.env.DIRECT_ENTRY_API_ENABLED === "true"` **before** parsing bodies/sessions/RPCs; disabled returns `404 { ok: false, code: "NOT_FOUND" }`.
2. **Cache-Control:** Every success and error response MUST include `Cache-Control: private, no-store`.
3. **Auth & Actor Isolation:**
   - All staff routes resolve actor exclusively server-side via Supabase SSR session -> `direct_entry_resolve_actor_context`. Client-supplied authority fields/headers (`app_user_id`, `auth_subject`, `capabilities`, `scope`, etc.) are rejected with `400 CLIENT_AUTHORITY_FIELD_FORBIDDEN`.
   - Unauthenticated requests -> `401 UNAUTHENTICATED`. Disabled accounts, `partner_account`, and `worker_account` -> `403 ACTOR_NOT_AVAILABLE`.
   - All mutating endpoints (`POST`/`PATCH`/`DELETE`) enforce same-origin CSRF (`origin` / `host` / `sec-fetch-site`) -> `403 CSRF_REJECTED` and `Content-Type: application/json` -> `400 CONTENT_TYPE_INVALID` (except multipart attendance punch / stage upload).
4. **Zero-CCCD-in-URL & Zero-CCCD-in-Logs:**
   - Raw 12-digit CCCD is **never** passed in URL paths or query strings (lookup/search use `POST` JSON bodies).
   - Leading zeros (`001234567890`) are preserved strictly as ASCII 12-digit strings (`/^[0-9]{12}$/`, rejecting `"000000000000"` and JSON numbers).
   - Server error logs emit only opaque `cccd_ref` (`CCCD#<sha256[0..8]>`) and SHA-256 `error_fingerprint`; outbound webhook payloads contain **zero** raw CCCD.
   - Read-only / non-intake viewers receive `national_id: null` and masked `national_id_masked` (`001******123`) across lookup, detail, and revision snapshots.
5. **`Idempotency-Key` Rules:**
   - Required (`1..128` printable chars, no control chars; `400 IDEMPOTENCY_KEY_INVALID` if missing/invalid) on:
     - `POST /api/direct-entry/worker-profiles` (Step 1 create)
     - `PATCH /api/direct-entry/worker-profiles/[workerId]` (intake edit)
     - `POST /api/direct-entry/worker-profiles/[workerId]/privileged-edit`
     - `POST /api/direct-entry/worker-profiles/[workerId]/projects` (Step 2 attach)
     - `POST /api/direct-entry/worker-profiles/batch-commit` (Excel atomic commit)
     - `POST /api/direct-entry/entries/[entryId]/privileged-edit`
   - Same key + identical payload -> idempotent replay (`200`, `replayed: true`, zero duplicate profile/episode/counter increments).
   - Same key + different payload -> `409 { ok: false, code: "IDEMPOTENCY_CONFLICT" }`.
   - Legacy routes (`/api/direct-entry/batches/full-profile`, `/submissions/[id]/transition`, `/duplicate-cccd-report/self-withdraw`) retain strict UUID `Idempotency-Key` semantics.
6. **Runtime & Next.js 16:** All route handlers declare `import "server-only"`, `export const runtime = "nodejs"`, `export const dynamic = "force-dynamic"`, and `await context.params`.

---

## 3. Canonical Worker Identity & Phase 4 Route Table

### 3.1 Root Worker Profiles, Batch Import, Notifications & Review Holds (`/api/direct-entry/worker-profiles/**`)

| Method | Path | Auth / CSRF / Idempotency | Request Contract | Success Response | Key Error Codes |
|---|---|---|---|---|---|
| `POST` | `/api/direct-entry/worker-profiles/lookup` | Staff session, CSRF, JSON (`<=64KB`), no idempotency | `{ national_id: "<12-digit string>" }` | `200`: `{ ok: true, status: "EXISTING_PROFILE"\|"NOT_FOUND"\|"NEEDS_RECONCILIATION", cccd_ref, national_id (intake only; null for viewer), national_id_masked, profile, reconciliation }` | `400 WORKER_NATIONAL_ID_INVALID`, `403 WORKER_PROFILE_ACCESS_DENIED`, `403 CSRF_REJECTED` |
| `POST` | `/api/direct-entry/worker-profiles/search` | Staff session (incl. PM, Team Leader, pure Recruiter `recruited`, viewer, intake), CSRF, JSON (`<=64KB`) | `{ query?, national_id? (strict 12-digit), code? ("NLD-..." or legacy "hrp-..."), page_size? (1..50), offset? (0..5000) }` *(CCCD 12-digit or legacy CMND 9-digit via `query` -> `matched_via: "CCCD"`)* | `200`: `{ ok: true, items: [{ worker_id, worker_code, display_name, national_id (intake only; null for viewer), national_id_masked, phone (intake only; null for viewer), address (intake only; null for viewer), episode_count, matched_via: "CCCD"\|"CODE"\|"NAME"\|"LIST", matched_entry_id, ... }], total, page_size, offset }` *(includes 0-episode profiles)* | `400 WORKER_SEARCH_QUERY_INVALID`, `400 WORKER_NATIONAL_ID_INVALID`, `400 WORKER_SEARCH_PAGE_INVALID`, `403 WORKER_IDENTITY_ACCESS_DENIED` |
| `POST` | `/api/direct-entry/worker-profiles` | Staff intake session, CSRF, JSON (`<=64KB`), **`Idempotency-Key` required** | `{ national_id, display_name, date_of_birth?, gender?, phone?, address?, national_id_issued_at?, national_id_issued_place? }` | `201` (fresh `CREATED`) / `200` (`replayed: true` or concurrent `EXISTING_PROFILE`): `{ ok: true, outcome: "CREATED"\|"EXISTING_PROFILE", created, replayed, profile }` *(0-episode `NLD-` profile)* | `400 IDEMPOTENCY_KEY_INVALID`, `400 WORKER_*_INVALID`, `403 WORKER_IDENTITY_INTAKE_DENIED`, `409 IDEMPOTENCY_CONFLICT`, `409 WORKER_IDENTITY_REVIEW_REQUIRED` |
| `GET` | `/api/direct-entry/worker-profiles/[workerId]` | Staff session, no CSRF | Query: `?include_revisions=true\|false` | `200`: `{ ok: true, profile: { worker_id, worker_code, identity_status, ..., episodes[], revisions: [...] \| null, allowed_actions } }` | `400 WORKER_PROFILE_ID_REQUIRED`, `403 WORKER_PROFILE_ACCESS_DENIED`, `404 WORKER_PROFILE_NOT_FOUND` |
| `PATCH` | `/api/direct-entry/worker-profiles/[workerId]` | Staff intake session, CSRF, **`Idempotency-Key` required** | `{ expected_version (>=1), patch: { display_name?, date_of_birth?, gender?, phone?, address?, national_id_issued_at?, national_id_issued_place? } }` *(CCCD forbidden here)* | `200`: `{ ok: true, worker_id, version, changed_fields[], replayed, profile }` | **`403 WORKER_CCCD_IMMUTABLE_IN_INTAKE`**, `403 WORKER_IDENTITY_INTAKE_DENIED`, `409 VERSION_CONFLICT`, `409 IDEMPOTENCY_CONFLICT` |
| `POST` | `/api/direct-entry/worker-profiles/[workerId]/privileged-edit` | Privileged staff / Admin session, CSRF, **`Idempotency-Key` required** | `{ expected_version (>=1), patch: { national_id?, display_name?, ... }, reason (required non-empty) }` | `200`: `{ ok: true, worker_id, version, changed_fields[], synced_entry_count, replayed, profile }` *(preserves `worker_id`/`worker_code`, syncs episodes, appends revision)* | `400 WORKER_EDIT_REASON_REQUIRED`, `403 WORKER_PRIVILEGED_EDIT_DENIED`, `403 WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED`, `409 WORKER_IDENTITY_DUPLICATE_CCCD`, `409 WORKER_CCCD_LOCKED_BY_ACCOUNT`, `409 VERSION_CONFLICT` |
| `POST` | `/api/direct-entry/worker-profiles/[workerId]/projects` | Staff intake + project scope, CSRF, **`Idempotency-Key` required** | `{ project_id, first_work_date, recruiter_id, labor_type, team_id?, provider_type?, collaborator_id?, employment_status? ("ON"\|"UNCONFIRMED"\|"OFF"), leave_date?, leave_reason_text?, general_note?, payment?, submission_state? ("SUBMITTED"\|"DRAFT") }` | `201` (fresh `CREATED`) / `200` (`replayed: true` or `EXISTING_EPISODE`): `{ ok: true, outcome, created, replayed, worker_id, worker_code, entry_id, employee_code, submission_id, submission_state, project_id, first_work_date, visible, intake_confirmation_status: "CONFIRMED"\|"PENDING"\|null, intake_confirmed_at, transfer_source_entry_id, conflicting_episode: { entry_id, project_id, project_name }\|null, reconciliation_hold_id }` | `400 ATTACH_PAYLOAD_INVALID`, `400 OFF_REQUIRES_DATE_AND_REASON`, `403 PROJECT_SCOPE_DENIED`, `409 IDEMPOTENCY_CONFLICT`, `409 WORKER_IDENTITY_REVIEW_REQUIRED` |
| `POST` | `/api/direct-entry/worker-profiles/batch-preview` | Staff intake session, CSRF, JSON (`<=512KB`), read-only | `{ rows: [{ row_index (>=0), national_id (string), project_id, first_work_date }] }` (`1..100` rows) | `200`: `{ ok: true, rows: [{ row_index, national_id_normalized, status: "CREATE_NEW"\|"USE_EXISTING"\|"NEEDS_RECONCILIATION"\|"DUPLICATE_EPISODE"\|"INVALID_CCCD", worker_id, worker_code, display_name, existing_entry_id, existing_employee_code, existing_visible, will_pend_confirmation, conflicting_project_name, in_batch_duplicate, reason_code }] }` | `400 BATCH_SIZE_INVALID`, `400 BATCH_ROW_LIMIT_EXCEEDED`, `400 BATCH_ROW_INVALID` (+ `row_index`), `403 WORKER_IDENTITY_INTAKE_DENIED` |
| `POST` | `/api/direct-entry/worker-profiles/batch-commit` | Staff intake session, CSRF, JSON (`<=2MB`), **`Idempotency-Key` required** | `{ submission_state: "DRAFT"\|"SUBMITTED", rows: [{ row_index, national_id (strict 12-digit), display_name, date_of_birth?, gender?, phone?, address?, national_id_issued_at?, national_id_issued_place?, project_id, first_work_date, recruiter_id, labor_type, team_id?, provider_type?, collaborator_id?, employment_status?, leave_date?, leave_reason_text?, general_note?, payment? }] }` (`1..100` rows, atomic all-or-nothing) | `201` (fresh) / `200` (`replayed: true`): `{ ok: true, replayed, submission_id, state, version, items: [{ row_index, worker_id, worker_code, entry_id, employee_code, created_profile, intake_confirmation_status, transfer_source_entry_id, reconciliation_hold_id }] }` | `400 IDEMPOTENCY_KEY_INVALID`, `400 BATCH_COMMIT_PAYLOAD_INVALID`, `409 IDEMPOTENCY_CONFLICT`, per-row `400`/`403`/`409` with `{ ok: false, code, row_index }` (full transaction rollback) |
| `GET` | `/api/direct-entry/worker-profiles/notifications` | Staff session, no CSRF | Query: `?include_resolved=true\|false&limit=1..100` (default `false`, `30`) | `200`: `{ ok: true, unread_count, items: [{ notification_id, event_key, worker_id, worker_display_name, source_entry_id, source_project_id, source_project_name, target_entry_id, target_project_id, action_summary, deep_link_path, channel_state, read_at, resolved_at, resolution_reason, created_at }] }` | `400 WORKER_NOTIFICATION_QUERY_INVALID`, `401 UNAUTHENTICATED`, `403 ACTOR_NOT_AVAILABLE` |
| `POST` | `/api/direct-entry/worker-profiles/notifications` | Staff session, CSRF, JSON (`<=4KB`) | Exact 1-key body: `{ notification_id: "<uuid>" }` **or** `{ mark_all: true }` | `200`: `{ ok: true, updated_count }` *(actor-isolated; marking another user's notification returns `updated_count: 0`)* | `400 WORKER_NOTIFICATION_PAYLOAD_INVALID`, `400 CLIENT_AUTHORITY_FIELD_FORBIDDEN`, `403 CSRF_REJECTED` |
| `GET` | `/api/direct-entry/worker-profiles/review-holds` | Privileged Admin / Review Ops (`worker_identity__internal_assert_review_hold_ops`), no CSRF | Query: `?status=OPEN\|RESOLVED\|ALL&limit=1..100` (default `OPEN`, `50`) | `200`: `{ ok: true, items: [{ hold_id, hold_status, hold_reason ("NEEDS_RECONCILIATION"\|"AMBIGUOUS_MULTI_SOURCE_TRANSFER"\|"SOURCE_ENTRY_VOIDED"), national_id, national_id_masked, cccd_ref, worker_id, worker_code, worker_display_name, target_entry_id, target_employee_code, target_project_id, target_project_name, target_intake_confirmation_status, source_entry_ids[], source_entries: [{ entry_id, employee_code, project_id, project_name, first_work_date, latest_status ("ON"\|"OFF"\|"UNCONFIRMED"), voided }], active_cross_project_on_count, can_confirm_target_now, source_reconciliation_ids[], resolved_worker_id, resolved_by_user_id, resolved_by_display_name, resolved_at, resolution_note, created_at, updated_at }] }` *(Voiding/deleting transfer source `A` never auto-confirms `PENDING` target `B`; it clears `transfer_source_entry_id` and opens a `SOURCE_ENTRY_VOIDED` hold)* | `400 WORKER_REVIEW_HOLD_QUERY_INVALID`, `403 WORKER_REVIEW_HOLD_ACCESS_DENIED` |
| `POST` | `/api/direct-entry/worker-profiles/review-holds/[holdId]/resolve` | Privileged Admin / Review Ops, CSRF, JSON (`<=16KB`) | `{ resolution: "ASSIGN_SOURCE"\|"RESOLVED"\|"CONFIRMED_TARGET"\|"KEPT_PENDING"\|"MERGED"\|"DISMISSED", source_entry_id? (required UUID for `ASSIGN_SOURCE`; forbidden otherwise), note? (<=1000 chars), confirm_target_entry?: boolean }` *(Consistency rules: `ASSIGN_SOURCE` requires UUID `source_entry_id` and forbids `confirm_target_entry: true` — server calls `worker_identity_assign_review_hold_source` and auto-confirms target iff chosen source is already `OFF`, else notifies source PM and keeps target `PENDING`; `CONFIRMED_TARGET` requires `confirm_target_entry: true` and 0 active cross-project `ON` sources; `KEPT_PENDING` / `DISMISSED` forbid `confirm_target_entry: true`)* | `200`: `{ ok: true, hold_id, hold_status: "OPEN"\|"RESOLVED" ("OPEN" for `KEPT_PENDING` with `resolved_by_user_id: null`, `resolved_at: null`, updated `resolution_note`; "RESOLVED" for others), hold_reason, resolution, resolution_note, resolved_by_user_id, resolved_at, target_entry_id, target_entry_confirmed, target_intake_confirmation_status, target_intake_confirmed_at, assigned_source_entry_id, source_current_status ("ON"\|"OFF"\|null), notifications_enqueued_count? }` *(Confirms any target that ever had a non-superseded `ON` event `<= today_vn`, including worked-then-`OFF` targets while keeping `OFF` status)* | `400 WORKER_REVIEW_HOLD_ID_INVALID`, `400 WORKER_REVIEW_HOLD_PAYLOAD_INVALID`, `400 WORKER_REVIEW_HOLD_SOURCE_INVALID`, `403 WORKER_REVIEW_HOLD_ACCESS_DENIED`, `404 WORKER_REVIEW_HOLD_NOT_FOUND`, `409 REVIEW_HOLD_ALREADY_RESOLVED`, `409 REVIEW_HOLD_SOURCE_STILL_ACTIVE`, `409 REVIEW_HOLD_TRANSFER_UNRESOLVED` |

### 3.2 Cron Activation & Outbound PM Webhook Delivery

| Method | Path | Auth / CSRF | Request Contract | Success Response | Key Error Codes |
|---|---|---|---|---|---|
| `POST` | `/api/cron/worker-identity` | Constant-time `x-cron-secret` header matching `process.env.CRON_SECRET` (no cookie/CSRF; fail-closed) | Empty body or `{ as_of_date?: "YYYY-MM-DD", limit?: 1..100 }` | `200`: `{ ok: true, activation: { ok, as_of_date, processed_count, pending_transfer_count, confirmed_count, review_hold_count, notifications_enqueued_count }, delivery: { outbound_channel: "in_app_only"\|"webhook", claimed, delivered, failed, in_app_only } }` | `503 CRON_NOT_CONFIGURED`, `401 UNAUTHORIZED`, `400 INVALID_CRON_PAYLOAD`, `500 WORKER_IDENTITY_CRON_FAILED` |

- **Webhook delivery semantics:** When `HRP_TRANSFER_NOTIFY_WEBHOOK_URL` (`http:`/`https:`) is set, POSTs JSON (with `Idempotency-Key: <event_key>:<recipient_app_user_id>`, optional `x-api-key: HRP_TRANSFER_NOTIFY_API_KEY`, **zero raw CCCD**). Non-2xx / network / timeout marks `OUTBOX_PENDING` with incremented `attempt_count`, exponential `next_attempt_at` backoff, and `last_error` until `max_attempts` (`FAILED`); 2xx marks `DELIVERED` with `external_message_id` and `delivered_at`. When unset, completes as `IN_APP_READY` (`in_app_only`).

### 3.3 Extended Directory, Entry Detail, Documents & Admin Edit History

| Method | Path | Auth / CSRF | Phase 4 Extensions | Response Contract & Guarantees |
|---|---|---|---|---|
| `GET` | `/api/direct-entry/workers` | Staff session (`allowed_worker_tabs` checked) | Query adds optional `entry_id` (UUID — PM deep-link), `worker_id` (UUID), `intake_confirmation_status` (`PENDING`\|`CONFIRMED`). **`?search=` matches `display_name`, `worker_code` (`NLD-`), `employee_code` (`hrp-`), active `worker_code_aliases`, `project`, and `recruiter` ONLY — NEVER CCCD/CMND.** CCCD/CMND search **MUST** use authenticated `POST /api/direct-entry/worker-profiles/search` (JSON body) followed by `GET /api/direct-entry/workers?...&worker_id=<uuid>` (zero CCCD in URLs). Uses `worker_identity_get_worker_directory_by_entry` (deep-link) or `worker_identity_list_workers_filtered` (`worker_id`/`intake_confirmation_status`). | `200`: exact `WorkerDirectoryPage` (`items, scope, page_size, has_more, next_cursor, authorization_date, summary`) with additive row fields `worker_id`, `worker_code`, `intake_confirmation_status`, `intake_confirmed_at`. `employment_status` remains strictly `ON\|OFF\|UNCONFIRMED`. `PM_B` deep-linking `PRJ_A` receives `403 WORKER_DIRECTORY_DENIED`. |
| `GET` | `/api/direct-entry/entries/[entryId]` | Staff session (entry read scope) | Additive `entry` fields: `worker_id`, `worker_code`, `intake_confirmation_status`, `intake_confirmed_at`, `transfer_source_entry_id`, `can_self_withdraw` (preserving `cccd_locked`). Identity doc continuity: inherits latest `READY` `CCCD_FRONT`/`CCCD_BACK` (with additive `inherited_from_entry_id`) and `WORKER_PORTRAIT` (`worker_portrait.current`, exact keys unchanged) across non-voided episodes of the same `worker_id`. **`EMPLOYMENT_CONTRACT` is strictly per-episode (never inherited).** | `200`: `{ ok: true, entry }`. Unauthorized actors -> `404 ENTRY_NOT_FOUND`. |
| `GET` | `/api/direct-entry/entries/[entryId]/documents/[documentId]/{preview\|cccd-preview\|download}` | Staff session (strictly authorized on requested `entryId`) | `direct_entry_document_direct_context` resolves inherited `READY+VALIDATED` `CCCD_FRONT`/`CCCD_BACK`/`WORKER_PORTRAIT` from sibling non-voided episodes sharing `worker_id` while enforcing full access control on `entryId`. Rejects `EMPLOYMENT_CONTRACT` from sibling episodes (`404`). | `200` binary stream (`preview`/`cccd-preview`, `private, no-store`, `CSP: default-src 'none'; sandbox`) or `302` signed URL (`download`). Unauthorized scope or sibling contract -> `404 ENTRY_NOT_FOUND`. |
| `POST` | `/api/direct-entry/entries/[entryId]/privileged-edit` | PM of entry's project (`PM_A`, `PM_A_new`), Team Leader, or Admin; CSRF + `Idempotency-Key` | Setting `employment_status.status = "OFF"` on source episode `A` atomically auto-confirms `PENDING` transfer target `B` (`intake_confirmation_status = 'CONFIRMED'`, `intake_confirmed_at = now()`, resolving PM notifications `SOURCE_OFF`). Future leave dates remain rejected (`400`/`23514`). | `200`: `{ ok: true, entry_id, version }`. `PM_B`, `User_X`, and `PM_A_revoked` receive `403 PRIVILEGED_EDIT_DENIED`. |
| `GET` | `/api/admin/worker-edit-history` | Staff edit-history scope (`worker_edit_history_search` / `worker_identity_list_profile_edit_history`) | Accepts `employee_code=NLD-xxxxxxx` (standalone or with `from_date`/`to_date`) and optional `worker_id=<uuid>`. Preserves existing `hrp-` search contract 100%. | `200`: `{ ok: true, data: { rows[], has_more, next_cursor, profile_revisions?: [{ revision_id, worker_id, worker_code, revision_no, edit_channel, reason, changed_fields[], before_snapshot, after_snapshot, actor_app_user_id, actor_display_name, created_at }] } }` (0 storage keys). Unauthorized -> `403 WORKER_EDIT_HISTORY_ACCESS_DENIED`. |

### 3.4 Preserved Legacy & Mobile Routes (MUST STAY ACTIVE through Phase 5+)

Per mobile audit `#614` (`mini-bi-android@5f548c3`, `mini-bi-ios@f1b9289`, `Vieclammienbac-android@9683c98`, `Vieclammienbac-ios@9e5a2c8`), all of the following remain live and backwards-compatible:
- **Direct Entry / Intake / Submissions:** `GET /api/direct-entry/session`, `GET /api/direct-entry/catalog`, `POST/DELETE /api/direct-entry/worker-portrait-stages`, `POST /api/direct-entry/batches/full-profile` (`worker-profile/1.2`), `GET /api/direct-entry/submissions`, `GET /api/direct-entry/submissions/[id]/duplicate-cccd-preflight`, `POST /api/direct-entry/submissions/[id]/transition` (`DRAFT -> SUBMITTED` & legacy `REVIEW -> SUBMITTED` both enforce `409 WORKER_IDENTITY_REVIEW_REQUIRED` / `WORKER_DUPLICATE_EPISODE`), `POST /api/direct-entry/workers/export`, `POST /api/direct-entry/change-requests`, `GET /api/direct-entry/duplicate-cccd-report`, `POST /api/direct-entry/duplicate-cccd-report/self-withdraw` (`Rút trùng`), `GET/POST /api/direct-entry/cccd-review` & `/entries/[id]/{cccd-review,cccd-qr}`, `/entries/[id]/documents/**`.
- **Reporting & Partner:** `GET /api/reporting/{overview,workforce-deep,team-report,team-drill-down}`, `GET /api/partner/recruitment/summary`, `GET /api/partner/workers`.
- **Worker Portal & Attendance #75:** `GET /api/worker/profile`, `GET /api/worker/episodes`, `GET /api/worker/episodes/[entryId]`, `GET /api/worker/attendance/context`, `POST /api/worker/attendance/punch`, `GET /api/worker/attendance/history`, `GET /api/worker/attendance/photos/[eventId]`.
- **Salary Advance:** All `/api/salary-advance/**` routes keyed by `worker_entry_id` (= `entry_id` UUID) + non-empty `employee_code`.

---

## 4. Mobile Compatibility Lock Checklist (`#614`)

- [x] **Additive-only JSON evolution:** All 4 circulating mobile apps ignore unknown keys; new identity fields (`worker_id`, `worker_code`, `intake_confirmation_status`, `intake_confirmed_at`, `transfer_source_entry_id`, `can_self_withdraw`, `inherited_from_entry_id`) are strictly additive.
- [x] **`entry_id` (UUID) remains primary handle** across Direct Entry, Worker Portal, Attendance #75, and Salary Advance.
- [x] **`actor.allowed_worker_tabs` strictly subset of `{"managed","recruited","team","uploader","all"}`** with zero duplicates (never add new tab keys; both HRP BI mobile apps fail closed to `[]`).
- [x] **`employee_code` always populated, non-empty, non-UUID** (`hrp-YYYY-XXXXXX`); legacy `worker-profile/1.2` auto-links to canonical `NLD-` profiles.
- [x] **`employment_status` on directory/detail/preflight DTOs strictly in `{"ON","OFF","UNCONFIRMED"}`** (never leak `"PENDING"` into `employment_status`; use separate `intake_confirmation_status`).
- [x] **`GET /api/reporting/overview` Android strict arithmetic invariants preserved:**
  - `meta.dedupe_key` omitted or strictly `"entry_id"` (never `"worker_id"`).
  - `working_count + waiting_count + left_count + unknown_count === eligible_episode_total`.
  - `hiring_pace.total_hired === kpi.hired_in_period_count === sum(daily_series)`.
  - `period_balance`: `opening + new_inflow + transition_inflow - outflow === closing` per status row (`on`, `unconfirmed`, `off`, `unknown`).
  - `breakdowns.by_channel` keys strictly in `{"hrp_direct","hrp_ctv","vendor"}`.
  - Cross-month transfers credit recruitment count (`+1`) in the VN calendar month of `intake_confirmed_at`, while `ON + PENDING` remains counted in headcount (`working_count`) and `+0` in hires until confirmed.
- [x] **Attendance #75 mid-shift transfer contract preserved:** `GET /api/worker/attendance/context` returns `open_shift: null`, `stale_open_shift: { status: "PROJECT_CHANGED_MID_SHIFT", ... }`, `eligible_episodes: [B]` (blocking unrelated Project C with `OPEN_SHIFT_PROJECT_MISMATCH`); valid `POST /api/worker/attendance/punch` at B atomically auto-closes A's shift (`PROJECT_CHANGED_MID_SHIFT`) while keeping A's `employment_status = "ON"`; GPS/photo failures roll back cleanly leaving A's shift open.

---

## 5. Phase 4 Acceptance Verification Summary

| Suite | Scope | Command | Result |
|---|---|---|---|
| Phase 4 Backend Acceptance (PG18 + real HTTP handlers) | All 10 end-to-end acceptance scenarios (legacy aliases/`AT-04`/`AT-05`, role matrix, idempotency & 2-conn concurrency, transfer/cron/webhook backoff/deep-link, Attendance #75, reporting invariants & edge cases, multi-source review holds, Excel batch preview/commit/rollback, doc continuity & `NLD-` edit history, mobile `#614` compat) | `node --conditions=react-server --test scripts/worker-identity-phase4-acceptance.test.mjs` | **10/10 PASS** (real PG18, `LC_COLLATE='C'`, 294 migrations) |
| Phase 4 Unit & Route Contract Suites | `worker-identity-batch-contract`, `worker-identity-batch-server`, `worker-identity-review-holds-server` | `pnpm test:worker-identity-phase4` (PGlite Shard 6) | **10/10 PASS** (registered in PGlite Shard 6) |
| CI Manifest Zero-Orphan & Sharding | All 4 new Phase 4 test files registered (`scripts/worker-identity-phase4-acceptance.test.mjs` in `POSTGRES_TEST_FILES`, Postgres Shard 1) | `node --test scripts/ci-test-manifest.test.mjs` & `scripts/run-ci-test-shard.mjs` | **1/1 PASS** (0 orphans, shards clean) |
