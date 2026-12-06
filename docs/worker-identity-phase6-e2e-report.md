# Worker Identity — Phase 6.2 Real Browser E2E Acceptance Report

**Status:** **27/27 PASS (100%)**  
**Branch / Worktree:** `codex/worker-identity-phase3-6` (`C:\CodeApp\BI-refactor-worktrees\worker-identity-phase3-6`)  
**Execution Timestamp:** `2026-12-06T00:40:56Z`  
**Runner:** `node scripts/worker-identity-phase6-e2e.mjs`  
**Evidence Directory (outside git repo):** `C:\Users\Admin\.gemini\antigravity\brain\0f650108-ab10-4c4d-b7ce-8cc87d3f3302\phase6_e2e_evidence\`

---

## 1. Test Environment & Live Stack

| Layer | Implementation | Verification |
|---|---|---|
| **Database** | Ephemeral local PostgreSQL 18 (`LC_COLLATE='C'`, `LC_CTYPE='C'`) | All **297** migrations applied cleanly (`runMigrationApply`) |
| **Supabase Bridge** | Local HTTP shim (`127.0.0.1`) backing `/auth/v1/*` (HS256 JWT + `auth.sessions`) and `/rest/v1/rpc/*` via `pg_proc`-introspecting real `pg.Pool` | Exact PostgREST error formatting (`{ code, message, details, hint }`) & `service_role` RPC execution |
| **App Server** | Real compiled Next.js 16 production server (`next start`, `.next`) | `DIRECT_ENTRY_API_ENABLED=true`, `DIRECT_ENTRY_UI_ENABLED=true`, `WORKER_PORTAL_ENABLED=true`, `WORKER_ATTENDANCE_ENABLED=true`, `PUBLIC_JOBS_PREVIEW_HOST=localhost` |
| **External Mocks** | Local HTTP HRP webhook (`/transfer`) + local HTTPS S3 mock (Attendance `#75` multipart photo upload) | Verified 0 raw CCCD in outbound webhook payloads; real multipart JPEG punch stored & verified |
| **Browser Automation** | Real headless Chromium via zero-dep Node 24 WebSocket CDP | Desktop (`1440×900`) & Mobile (`390×844`, touch emulation + iOS Safari mobile UA), isolated browser contexts per actor |
| **Teardown** | `finally` cleanup (Chrome, `next start`, HTTP/HTTPS shims, `pg.Pool`, `pg_ctl stop -m immediate`, `tmpDir`) | **0** orphan processes, **0** leftover `worker-id-p6-e2e-*` temp directories |

### Seeded Actors & Fixtures
- `Ops_Admin` & `Ops_Admin_2` (`SYSTEM_ADMIN`), `PM_A` (manages `PRJ_A`), `PM_A_new` (promoted during `S3-04`), `PM_B` (manages `PRJ_B`), `Recruiter_B`, `PM_C` (manages `PRJ_C`), `ReadOnly_Viewer` (`change_review` viewer-only scope), and `Worker_Account` (linked to `PRJ_A` for `cccd_locked` & Attendance `#75`).
- Projects `PRJ_A` (Site A Hanoi), `PRJ_B` (Site B HCMC), `PRJ_C` (Site C Danang), `PRJ_RPT_A`, `PRJ_RPT_B`, Vendor `V_WID6_RPT`, seeded labor types/banks, unmapped legacy `AT-05` entry, same-project same-day duplicate cluster (`Rút trùng`), and `A/B/C` multi-source transfer hold.

---

## 2. Production Bug Discovered & Verified Fixed During E2E

- **P0 React 19 Client Crash in `AT-02` (`#674` → fixed in `#676`):**
  - **Location:** `src/components/direct-entry/worker-intake-two-step.tsx:1891-1971` (Step 1 `"Sửa thông tin cá nhân"` inline edit form).
  - **Root Cause:** Four `onChange` handlers (`display_name`, `phone`, `gender`, `address`) read `event.currentTarget.value` inside functional `setInlineEditForm((curr) => ...)` updaters. In React 19, `event.currentTarget` is reset to `null` after event dispatch, throwing `TypeError: Cannot read properties of null (reading 'value')` and crashing `/direct-entry` to Next.js's `"This page couldn't load"` screen.
  - **Resolution & Re-verification:** Fixed by `p6-fix-at02` (`#676`) with AST audit across all 8 Phase 5 `.tsx` files + regression unit test + `pnpm build`. Strict E2E re-run passed `AT-02` (`168ms`, `source_flow='INTAKE_UPDATE'` revision written, 0 `pageerror`).

---

## 3. Acceptance Ledger (`27/27 PASS`)

### Part 1 — Step 1 Lookup, Create, Edit & Guards (`AT-01..AT-07`)
| Case | Scope Verified (Real Browser + Real Next.js + Real PG18) | Result | Time | Evidence / Details |
|---|---|---|---:|---|
| `AT-01` | Leading-zero 12-digit CCCD `001234567890` auto-lookup + invalid QR image fallback copy `"Không đọc được mã. Vui lòng nhập số CCCD."` | **PASS** | 883ms | `auto-lookup=001234567890`, `qr-fallback=OK` |
| `AT-02` | `EXISTING_PROFILE` shows unmasked 12-digit CCCD + `NLD-`; `ReadOnly_Viewer` gets masked `001******890` (`national_id: null`); inline `"Sửa thông tin cá nhân"` keeps CCCD read-only/disabled & saves `INTAKE_UPDATE` revision; `"Đổi số tìm kiếm"` clears stale result | **PASS** | 181ms | `worker=NLD-0000001`, `inlineRevisions=1`, `viewerMasked=001******890` |
| `AT-03` | Privileged `"Sửa thông tin NLĐ"` rejects duplicate CCCD (`409`), updates CCCD keeping `NLD-0000002` (`001222333444 → 001999888777`), enforces `cccd_locked` banner + `409 WORKER_CCCD_LOCKED_BY_ACCOUNT`, renders `"CCCD: 001222333444 → 001999888777"` in `/admin/worker-edit-history` (zero `"Thông tin khác"` leak) | **PASS** | 2382ms | `kept=NLD-0000002`, `cccd_locked=409+banner`, `history=OK` |
| `AT-04` | `NOT_FOUND` enables `"Tạo hồ sơ"`, saves `"Đã lưu hồ sơ. Chưa vào dự án."` with `NLD-0000008`, 0-episode profile searchable in Step 1/2 person picker & `/direct-entry/workers` `"Hồ sơ gốc / Chưa vào dự án"` | **PASS** | 1001ms | `created=NLD-0000008` (0 episodes, searchable in picker & directory) |
| `AT-05` | `NEEDS_RECONCILIATION` (`005095000005`) blocks creation form, displays `"Cần đối chiếu hồ sơ"` + review-holds reconciliation link | **PASS** | 409ms | `blocked=005095000005`, holds-link present |
| `AT-06` | Slow network A (`1100ms` CDP delay) → B race guard ensures late A (`001234567890`) never overwrites B (`NLD-0000008`) | **PASS** | 1835ms | `kept B=NLD-0000008` after late A |
| `AT-07` | Simulated HTTP `503` on lookup retains typed CCCD `001777666555`, shows `"Chưa kiểm tra được CCCD"`, never shows `"Chưa có hồ sơ"` or opens create form | **PASS** | 405ms | `503 -> 'Chưa kiểm tra được CCCD'`, input retained |

### Part 2 — Step 2 Attach, Excel Preflight/Roundtrip, Concurrency & Idempotency (`AT-08..AT-14`)
| Case | Scope Verified | Result | Time | Evidence / Details |
|---|---|---|---:|---|
| `AT-08` | Person picker search (Vietnamese name / CCCD / `NLD-` / `hrp-`), `/direct-entry?project_id=PRJ_B` prefill, `/direct-entry?worker_id=<W>` direct Step 2 jump, submit → `"Đã gửi chính thức"` + `"Xem đợt làm việc"`, F5 post-attach opens clean Step 1 | **PASS** | 1557ms | `picker 4/4`, `prefill=prj_wid_p6_b`, `jump=NLD-0000008`, `attach+F5-clean=OK` |
| `AT-09` | Duplicate `(worker_id, project_id, first_work_date)` blocked (`EXISTING_EPISODE`) with link to existing episode | **PASS** | 444ms | Blocked with `/direct-entry/workers?project_id=prj_wid_p6_a&entry_id=...` |
| `AT-10` | Mixed 5-row paste (`USE_EXISTING`, `CREATE_NEW` leading-zero `001666555444`, `NEEDS_RECONCILIATION`, `DUPLICATE_EPISODE`, `INVALID_CCCD`) renders all 5 badges, valid-only atomic commit saves 2 rows (no post-commit red-flip storm), plus **real `.xlsx` export → re-import roundtrip** verifying separate `Mã NLĐ` (`NLD-0000001`) & `Mã nhân viên` (`hrp-`) and text-formatted leading-zero CCCD | **PASS** | 1784ms | `mixed 5/5 badges`, `valid-only commit=2`, `export->reimport roundtrip OK` |
| `AT-11` | Concurrent create collision on same CCCD (`001555444333`) displays `"CCCD này đã có hồ sơ"` with typed vs existing side-by-side comparison → `"Dùng hồ sơ này"` proceeds to Step 2 with winner `NLD-0000010` | **PASS** | 551ms | `collision handled -> adopted NLD-0000010` |
| `AT-12..14` | CDP `requestStage: "Response"` connection drop AFTER PG18 commit on **BOTH Step 1 AND Step 2** shows `"Đang kiểm tra kết quả lưu"` + idempotent replay preserves `NLD-` and commits strictly **1 profile** & **1 episode** in PG18 | **PASS** | 834ms | `step1Drop=true`, `step2Drop=true`, `DB profiles=1 episodes=1` |

### Part 3 — Cross-Project Transfer, PM Deep-Link, Offboarding, Reporting, Holds & Attendance `#75` (`S3-01..S3-09` + Extra)
| Case | Scope Verified | Result | Time | Evidence / Details |
|---|---|---|---:|---|
| `S3-01` | Attach `entry_B` at `PRJ_B` while `entry_A` is `ON` at `PRJ_A` → `"Đang làm · Chờ xác nhận"` (`ON + PENDING`), `+0` hire on `GET /api/reporting/overview` (Android invariants valid), cron delivers to mock HRP webhook with **0 raw CCCD** | **PASS** | 765ms | `PENDING`, `+0 hire`, `webhook delivered=2 (0 CCCD)` |
| `S3-02/03` | Unauthenticated deep-link `/direct-entry/workers?scope=managed&project_id=prj_wid_p6_a&entry_id=<entryA>` → `/login?next=...` → login as `PM_A` → exact 1 focused row + unread PM transfer bell dropdown → F5 preserves exact row/URL → Browser Back clears filter cleanly | **PASS** | 2547ms | `login?next=OK`, `rows=1`, `F5=preserved`, `Back=cleared`, `PM bell=OK` |
| `S3-04` | Offboarding AuthZ on `PRJ_A`: `PM_B` → `403`, revoked `PM_A` → `403`, newly assigned `PM_A_new` → `200` | **PASS** | 1080ms | `PM_B=403`, `revoked PM_A=403`, `active PM_A_new=200` |
| `S3-05` | Click direct **`Cho nghỉ`** button on `entryA` → `entryA` becomes disabled `Đã nghỉ`, `entryB` auto-confirms (`Đã xác nhận`), `+1` hire credited (`14 → 15`) | **PASS** | 493ms | `entryA=OFF`, `entryB=CONFIRMED`, `hires 14->15` |
| `S3-06/07` | Future leave date rejected (`400`); cross-month transfer (prev-month `first_work_date`, current-month confirmation) credits current month (`+1`) and `0` in start month with Android overview invariants intact | **PASS** | 383ms | `futureLeave=400`, `prevMonth=1 (+0)`, `curMonth=1 (+1)` |
| `S3-08/09` | Stale deep-link reload shows disabled `Đã nghỉ` (no active `Cho nghỉ`); concurrent version bump triggers `409 VERSION_CONFLICT` error + reload recovery button in `DirectOffboardDialog` | **PASS** | 801ms | `stale-link=disabled Đã nghỉ`, `409 VERSION_CONFLICT recovery=OK` |
| `EXTRA-B-WORKED-OFF` | B worked then went `OFF` before A leaves → `+0` while A `ON`, then `+1` hire once A leaves while B stays `OFF` | **PASS** | 196ms | `B=CONFIRMED+OFF`, `vendor hires 1->2` |
| `EXTRA-B-VOIDED` | B voided (`ENTRY_VOID`) before A leaves → stays `+0` hire after A leaves | **PASS** | 128ms | `voided B stays +0 (vendor hires=2)` |
| `EXTRA-ABC-HOLD` | `A/B/C` ambiguous transfer hold (`AMBIGUOUS_MULTI_SOURCE_TRANSFER`) in `<WorkerReviewHoldsPanel />`: `"Xác nhận tiếp nhận"` disabled while A & B `ON` + direct `POST .../resolve` (`CONFIRMED_TARGET`) returns `409 REVIEW_HOLD_SOURCE_STILL_ACTIVE`; `"Giữ chờ xác nhận"` (`KEPT_PENDING`) keeps hold visible in `OPEN` queue with saved note; `"Gắn đợt nguồn"` (`ASSIGN_SOURCE` → A) keeps C `PENDING` (`+0` hire) & notifies `PM_A`; offboarding A auto-confirms C (`CONFIRMED`, `+1` hire) | **PASS** | 1077ms | `earlyConfirm=409(REVIEW_HOLD_SOURCE_STILL_ACTIVE)`, `KEPT_PENDING=OPEN+note`, `ASSIGN_SOURCE=A(PM_A notified, C=PENDING +0)`, `offboardA->C=CONFIRMED(PRJ_C hires 0->1)` |
| `EXTRA-CCCD-OUTSIDE-URL` | Typing 12-digit CCCD `001234567890` into `/direct-entry/workers` main search input resolves via `POST /api/direct-entry/worker-profiles/search` + `GET /api/direct-entry/workers?...&worker_id=<uuid>` with **0 raw CCCD in any `GET /api/direct-entry/workers` URL or address bar** | **PASS** | 540ms | `POST search=1`, `GET worker_id=1`, `leakedGETs=0`, `displayed=NLD-0000001` |
| `EXTRA-SELF-WITHDRAW` | **`Rút trùng`** button on same-project same-day duplicate row (`can_self_withdraw === true`) voids entry cleanly | **PASS** | 410ms | Duplicate entry voided in PG18 |
| `EXTRA-ATTENDANCE-75` | Live Next.js worker host (`http://localhost:<port>`) + HTTPS S3 multipart JPEG punch: check-in at A → transfer to B & C → context returns `open_shift=null`, `stale_open_shift=PROJECT_CHANGED_MID_SHIFT`, `eligible=[B]`, `C=OPEN_SHIFT_PROJECT_MISMATCH`; out-of-radius GPS fails `400` leaving A open; C blocked `409`; valid B punch succeeds `200` closing A's shift while A stays `ON` | **PASS** | 654ms | `checkinA auto-closed by checkinB`, `A stays ON`, `C=409`, `badGPS=400` |

---

## 4. Desktop (`1440×900`) & Mobile (`390×844`) Viewport Overflow & Console Gate

### Viewport Horizontal Overflow Metrics (`scrollWidth <= innerWidth`)
| Surface | Desktop `1440×900` (`scrollWidth / innerWidth`, overflow) | Mobile `390×844` (`scrollWidth / innerWidth`, overflow) | Status |
|---|---|---|---|
| `/direct-entry` (2-step intake) | `1425 / 1440` (**0px**) | `390 / 390` (**0px**) | **PASS** |
| `<WorkerProfileExcelImportDialog />` | `1425 / 1440` (**0px**) | `390 / 390` (**0px**) | **PASS** |
| `/direct-entry/workers` (deep-link + `Đang làm · Chờ xác nhận` + `Cho nghỉ`) | `1425 / 1440` (**0px**) | `390 / 390` (**0px**) | **PASS** |
| `<WorkerDetailDialog />` | `1425 / 1440` (**0px**) | `390 / 390` (**0px**) | **PASS** |
| `/admin/worker-edit-history` (`NLD-` revisions) | `1425 / 1440` (**0px**) | `390 / 390` (**0px**) | **PASS** |

### Runtime Error Gate (`GATE-CONSOLE-5XX`)
| Metric | Count | Threshold | Result |
|---|---:|---:|---|
| Uncaught `pageerror` | **0** | 0 | **PASS** |
| Unexpected `console.error` *(excl. simulated `AT-07` 503 & `AT-12..14` dropped-response faults)* | **0** | 0 | **PASS** |
| Unexpected HTTP `5xx` | **0** | 0 | **PASS** |

---

## 5. Curated Visual Evidence Screenshots

All 12 PNGs are saved outside the git repository in:  
`C:\Users\Admin\.gemini\antigravity\brain\0f650108-ab10-4c4d-b7ce-8cc87d3f3302\phase6_e2e_evidence\`

| # | Filename | Viewport | Captured Scenario |
|---:|---|---|---|
| 1 | `01-desktop-step1-lookup-full-cccd.png` | `1440×900` | `AT-01/AT-02` Step 1 auto-lookup, full unmasked leading-zero CCCD `001234567890`, `NLD-0000001`, invalid QR fallback copy |
| 2 | `02-desktop-worker-detail-cccd-locked.png` | `1440×900` | `AT-03` `WorkerDetailDialog` with `cccd_locked` lock banner |
| 3 | `03-desktop-admin-nld-edit-history.png` | `1440×900` | `AT-03` `/admin/worker-edit-history` searched by `NLD-0000002` showing `CCCD: 001222333444 → 001999888777` |
| 4 | `04-desktop-excel-mixed-preview.png` | `1440×900` | `AT-10` Excel mixed 5-row server preflight badges & valid-only commit bar |
| 5 | `05-desktop-step2-transfer-pending.png` | `1440×900` | `S3-01` Step 2 transfer success banner showing `"Đang làm · Chờ xác nhận"` |
| 6 | `06-desktop-pm-bell-deeplink-cho-nghi.png` | `1440×900` | `S3-02/03/05` PM transfer notification bell dropdown + deep-link focused 1-row banner + prominent `Cho nghỉ` button |
| 7 | `07-desktop-review-holds-resolved.png` | `1440×900` | `EXTRA-ABC-HOLD` `<WorkerReviewHoldsPanel />` showing `A/B/C` transfer hold resolved via `ASSIGN_SOURCE` after verifying `409` early confirm & `KEPT_PENDING` staying `OPEN` |
| 8 | `08-mobile-390x844-intake.png` | `390×844` | Mobile Step 1 lookup + full CCCD (`0px` overflow) |
| 9 | `09-mobile-390x844-excel-dialog.png` | `390×844` | Mobile Excel import dialog card layout + sticky footer (`0px` overflow) |
| 10 | `10-mobile-390x844-workers-deeplink-cho-nghi.png` | `390×844` | Mobile deep-link card with `Đang làm · Chờ xác nhận` + direct `Cho nghỉ` button (`0px` overflow) |
| 11 | `11-mobile-390x844-worker-detail-dialog.png` | `390×844` | Mobile `WorkerDetailDialog` + sticky footer (`0px` overflow) |
| 12 | `12-mobile-390x844-admin-edit-history.png` | `390×844` | Mobile `/admin/worker-edit-history` `NLD-` revisions table (`0px` overflow) |

---

## 6. Verification Commands Executed
- `node scripts/worker-identity-phase6-e2e.mjs` → **27/27 PASS (0 FAIL)**
- `npx eslint scripts/worker-identity-phase6-e2e.mjs` → **PASS (0 errors, 0 warnings)**
