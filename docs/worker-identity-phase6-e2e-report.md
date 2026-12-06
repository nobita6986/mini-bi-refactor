# Worker Identity — Phase 6.2 & R2 Real Browser E2E Acceptance Report

**Status:** **34/34 PASS (100%)**  
**Branch / Worktree:** `codex/worker-identity-phase3-6` (`C:\CodeApp\BI-refactor-worktrees\worker-identity-phase3-6`)  
**Execution Timestamp:** `2026-12-06T15:05:58.262Z`  
**Runner:** `node scripts/worker-identity-phase6-e2e.mjs`  
**Evidence Directory (outside git repo):** `C:\Users\Admin\.gemini\antigravity\brain\0f650108-ab10-4c4d-b7ce-8cc87d3f3302\phase6_e2e_evidence\`

---

## 1. Test Environment & Isolation

- **Database:** Ephemeral isolated PostgreSQL 18 cluster initialized via `initdb` on a dynamic localhost port with **299 migrations** applied (`migrationsApplied: 299`). Confirmed `git diff ba14a5049e3e638cb97053aa902fda8129c98818 -- supabase/migrations` is empty.
- **Application Server:** Production Next.js build (`pnpm build`) served via `next start` on a dynamic localhost port.
- **Browser:** Real headless Chromium (`playwright-core`) tested across Desktop (`1440×900`) and Mobile (`390×844`, touch/mobile UA).
- **Seeded Fixtures:** `OPS_ADMIN`, `PM_A` (linked to `REC_PM_A`), `RECRUITER_B` (`REC_B`), `PM_B`, `REC_A`, `VENDOR_01`, collaborators `CTV_E2E_01` (`Trần Thị CTV E2E`) & `CTV_E2E_02`, and projects `PRJ_A` (`prj_wid_p6_a`), `PRJ_B` (`prj_wid_p6_b`), `PRJ_C`.
- **Teardown:** Verified `leftDirs=0` (`$env:TEMP\worker-id-p6-e2e*`) and `leftProcs=0` (no leftover PostgreSQL, Next.js, or Chromium processes).

---

## 2. Genuine Defects Caught & Fixed During R2 E2E

1. **PM transfer bell deep-link navigation from `Hồ sơ gốc` (`?tab=profiles`):**
   - Clicking the transfer notification bell in `src/components/app-shell/transfer-notifications-control.tsx` while already on `/direct-entry/workers?scope=managed&tab=profiles` invoked `router.push("/direct-entry/workers?scope=managed&entry_id=...")`, but `WorkerOperations` retained `profiles` tab state and snapped back to `?tab=profiles`.
   - Fixed in `src/app/direct-entry/workers/page.tsx` (`key={deepLinkKey}` on `<WorkerOperations />`) and `src/components/direct-entry/worker-operations.tsx` (removed render-time `setState`), then verified passing in `S3-02/03` and `REQ1-WORKERS-TABS-ROLES`.

---

## 3. Acceptance Ledger (34/34 PASS)

### Part 3A — Two-Step Worker Intake, Master Profiles & Cross-Project Transfers

| ID | Result | Time | Observed Outcome |
|---|---|---:|---|
| `AT-01` | PASS | 905ms | `auto-lookup=001234567890, qr-fallback=OK` |
| `AT-02` | PASS | 238ms | `worker=NLD-0000001, inlineRevisions=1, viewerMasked=001******890` |
| `AT-03` | PASS | 2510ms | `kept=NLD-0000002, 001222333444->001999888777, cccd_locked=409+banner, history=OK` |
| `AT-04` | PASS | 987ms | `created=NLD-0000009 (0 episodes, searchable in picker & directory)` |
| `AT-05` | PASS | 2361ms | `blocked=005095000005, pm-guidance-only=ok, admin-holds-cta-nav=ok, revoked-all-review-200-guidance=ok` |
| `AT-06` | PASS | 1870ms | `kept B=NLD-0000009 after late A (001234567890)` |
| `AT-07` | PASS | 395ms | `503 -> 'Chưa kiểm tra được CCCD', input retained, create blocked` |
| `AT-08` | PASS | 2022ms | `unified 4/4 (CCCD+QR leading-0, NLD-, hrp-, 'nguyen van anh'->Nguyễn Văn Ánh), prefill=prj_wid_p6_b, jump=NLD-0000009, attach+F5-clean=OK` |
| `AT-09` | PASS | 428ms | `EXISTING_EPISODE blocked with link=/direct-entry/workers?project_id=prj_wid_p6_a&entry_id=e9fa46bb-9db4-40ab-ae4d-1dbdcd32c61e` |
| `AT-10` | PASS | 1837ms | `mixed 5/5 badges, valid-only commit=2, export->reimport roundtrip (NLD-0000001 + 001234567890) OK` |
| `AT-11` | PASS | 559ms | `collision handled -> adopted NLD-0000011` |
| `AT-12..14` | PASS | 803ms | `step1Drop=true, step2Drop=true, DB profiles=1 episodes=1` |
| `S3-01` | PASS | 786ms | `entryB=8198de8e-f2a4-4a91-9bdd-a9757851c456 PENDING, +0 hire, webhook delivered=2 (0 CCCD)` |
| `S3-02/03` | PASS | 3299ms | `login?next roundtrip=OK, rows=1, F5=preserved, Back=cleared, PM bell unread=OK` |
| `S3-04` | PASS | 1105ms | `PM_B=403, revoked PM_A=403, active PM_A_new=200` |
| `S3-05` | PASS | 569ms | `entryA=OFF, entryB=CONFIRMED (Đã xác nhận), hires 14->15` |
| `S3-06/07` | PASS | 379ms | `futureLeave=400, prevMonth=1 (+0), curMonth=1 (+1)` |
| `S3-08/09` | PASS | 814ms | `stale-link=disabled Đã nghỉ, 409 VERSION_CONFLICT shows reload recovery` |

### Part 3B — Extra Scenarios & Hotfixes

| ID | Result | Time | Observed Outcome |
|---|---|---:|---|
| `EXTRA-B-WORKED-OFF` | PASS | 230ms | `B=CONFIRMED+OFF, vendor hires 1->2` |
| `EXTRA-B-VOIDED` | PASS | 134ms | `voided B stays +0 (vendor hires=2)` |
| `EXTRA-ABC-HOLD` | PASS | 1123ms | `earlyConfirm=409(REVIEW_HOLD_SOURCE_STILL_ACTIVE), KEPT_PENDING=OPEN+note, ASSIGN_SOURCE=A(PM_A notified, C=PENDING +0), offboardA->C=CONFIRMED(PRJ_C hires 0->1)` |
| `EXTRA-CCCD-OUTSIDE-URL` | PASS | 518ms | `POST search=1, GET worker_id=1, leakedGETs=0, displayed=NLD-0000001` |
| `EXTRA-SELF-WITHDRAW` | PASS | 421ms | `voided=98610000-0000-4000-8000-000000000068` |
| `EXTRA-ATTENDANCE-75` | PASS | 631ms | `checkinA=1a514ff2-22b3-40e1-b588-2a4e3bd76240 auto-closed by checkinB=6f145e22-3a1f-4da0-83de-f91ed8775ba5, A stays ON, C=409, badGPS=400` |
| `HOTFIX-HOLD-PAGINATION-MERGE` | PASS | 1209ms | `paged 1-50/55 -> 51-55/55, summary='2 đợt liên quan · 1 đang làm · 1 đã nghỉ' (0 'đang ON'), partial->OPEN(0 links)->prefilled USE_EXISTING->RESOLVED(NLD-0000017, 2 eps, 2 hrp- aliases, 2 VERIFIED account links), total 55->54` |
| `HOTFIX-UNATTACHED-BEYOND-PAGE1` | PASS | 907ms | `28 attached + offboarded=NLD-0000019 ('Đã nghỉ' preserved) + beyond-page1 zero-ep=NLD-0000018 returned via server filter` |
| `HOTFIX-DATES-EXCEL-POPUP` | PASS | 4804ms | `dates 07/09/2026 & 09/07/2026 UI+Excel+VnDateField(Workers/Intake/EditHistory+FinanceCreatePeriod invalid 31/02/2026 blocked Enter+Save) OK (2 eps shared NLD-0000048 + unlinked hrp-2025-907079 blank NLD-), Desktop(721.3<=760)+Mobile(735.8<=775) 0-overlap + Escape OK` |

### Part 3C — R2 Acceptance Requirements & Quality Gates

| ID | Result | Time | Observed Outcome |
|---|---|---:|---|
| `REQ1-WORKERS-TABS-ROLES` | PASS | 6009ms | `OPS_ADMIN 3 tabs (badge=54, deep-link+F5+Back/Forward=OK); PM_A & RECRUITER_B Tab 3 hidden + 0 /review-holds reqs` |
| `REQ2-WORKERS-2ROW-FILTERS-RESPONSIVE` | PASS | 2876ms | `2-row desktop filter rects=OK, Xóa tìm kiếm vs Xóa bộ lọc=OK, 0px overflow Desktop+Mobile across 3 tabs` |
| `REQ3-LEGACY-GRID-19COLS-PROXY-CTV-CCCD` | PASS | 6958ms | `19 cols verified, HRP-before-CTV gating, A->B+X proxy (Grid + Quick Edit + Sửa bản nháp), reload-failure notice, missing-CCCD->SUBMITTED, 19-col TSV paste+9-digit error+nav+mobile 0px OK` |
| `REQ4-TWO-STEP-ALIGNMENT-QR-PROXY-CTV` | PASS | 3931ms | `Step 1 alignment + Enter + Button + auto-lookup + stale clear + QR file & live camera OK; Step 2 HRP/Vendor + A->B+X proxy save draft -> reopen -> SUBMITTED OK` |
| `LAYOUT-MOBILE-390x844` | PASS | 3361ms | `10/10 mobile surfaces scrollWidth<=390 (0px overflow)` |
| `LAYOUT-DESKTOP-1440x900` | PASS | 0ms | `8/8 desktop surfaces scrollWidth<=1440 (0px overflow)` |
| `GATE-CONSOLE-5XX` | PASS | 0ms | `pageErrors=0, consoleErrors=0, http5xx=0` |

---

## 4. Desktop (`1440×900`) & Mobile (`390×844`) Viewport Overflow & Console Gate

### Desktop (`1440×900` — 8/8 surfaces `0px` overflow)

| Surface | `innerWidth` | `scrollWidth` | `bodyScrollWidth` | `overflowPx` |
|---|---:|---:|---:|---:|
| `desktop:/direct-entry` | 1440 | 1425 | 1425 | 0 |
| `desktop:WorkerDetailDialog` | 1440 | 1425 | 1425 | 0 |
| `desktop:/admin/worker-edit-history` | 1440 | 1425 | 1425 | 0 |
| `desktop:ExcelImportDialog` | 1440 | 1425 | 1410 | 0 |
| `desktop:/direct-entry/workers-deeplink` | 1440 | 1425 | 1425 | 0 |
| `desktop:/direct-entry/workers-tab1-2row` | 1440 | 1425 | 1425 | 0 |
| `desktop:/direct-entry/workers-tab2-profiles` | 1440 | 1425 | 1425 | 0 |
| `desktop:/direct-entry/workers-tab3-holds` | 1440 | 1425 | 1425 | 0 |

### Mobile (`390×844` — 10/10 surfaces `0px` overflow)

| Surface | `innerWidth` | `scrollWidth` | `bodyScrollWidth` | `overflowPx` |
|---|---:|---:|---:|---:|
| `mobile:/direct-entry/workers-tab1` | 390 | 390 | 390 | 0 |
| `mobile:/direct-entry/workers-tab2` | 390 | 390 | 390 | 0 |
| `mobile:/direct-entry/workers-tab3` | 390 | 390 | 390 | 0 |
| `mobile:/direct-entry-legacy` | 390 | 390 | 390 | 0 |
| `mobile:/direct-entry-step1-aligned` | 390 | 390 | 390 | 0 |
| `mobile:/direct-entry` | 390 | 390 | 390 | 0 |
| `mobile:ExcelImportDialog` | 390 | 390 | 390 | 0 |
| `mobile:/direct-entry/workers-deeplink` | 390 | 390 | 390 | 0 |
| `mobile:WorkerDetailDialog` | 390 | 390 | 390 | 0 |
| `mobile:/admin/worker-edit-history` | 390 | 390 | 390 | 0 |

### Console & HTTP 5xx Gate
- `pageErrors`: **0**
- `consoleErrors`: **0**
- `http5xx`: **0**

---

## 5. Visual Evidence Screenshots (26 files)

Saved in `C:\Users\Admin\.gemini\antigravity\brain\0f650108-ab10-4c4d-b7ce-8cc87d3f3302\phase6_e2e_evidence\`:

1. `01-desktop-step1-lookup-full-cccd.png`
2. `02-desktop-worker-detail-cccd-locked.png`
3. `03-desktop-admin-nld-edit-history.png`
4. `04-desktop-excel-mixed-preview.png`
5. `05-desktop-step2-transfer-pending.png`
6. `06-desktop-pm-bell-deeplink-cho-nghi.png`
7. `07-desktop-review-holds-resolved.png`
8. `08-mobile-390x844-intake.png`
9. `09-mobile-390x844-excel-dialog.png`
10. `10-mobile-390x844-workers-deeplink-cho-nghi.png`
11. `11-mobile-390x844-worker-detail-dialog.png`
12. `12-mobile-390x844-admin-edit-history.png`
13. `13-desktop-step1-unified-fuzzy-search.png`
14. `14-desktop-review-holds-paginated.png`
15. `15-desktop-worker-detail-bottom-no-overlap.png`
16. `16-mobile-390x844-worker-detail-bottom-no-overlap.png`
17. `17-desktop-workers-2row-filters.png`
18. `18-desktop-workers-profiles-tab.png`
19. `19-mobile-390x844-workers-tabs.png`
20. `20-desktop-legacy-grid-19cols.png`
21. `21-desktop-quick-edit-ctv-proxy.png`
22. `22-mobile-390x844-step1-aligned.png`
23. `23-desktop-step2-ctv-proxy.png`
24. `24-desktop-step1-aligned.png`
25. `25-desktop-at05-pm-reconciliation-guidance.png`
26. `26-desktop-at05-admin-reconciliation-link.png`
27. `27-desktop-at05-revoked-reviewer-guidance.png`

---

## 6. Verification Commands Executed

### Post-Reconciliation AuthZ Fix (latest run)
- `npx eslint scripts/worker-identity-phase6-e2e.mjs` → **PASS** (exit 0)
- `node scripts/worker-identity-phase6-e2e.mjs` → **34/34 PASS (0 FAIL)** (`pageErrors=0`, `consoleErrors=0`, `http5xx=0`, `0px` overflow across Desktop & Mobile)
- `git diff 0db8f248a861b91bef1e3f46a9b76e40f1624811 -- supabase/migrations` → **empty** (0 migration changes)

### Post-`H08-8a` Fix (prior run)
- `pnpm typecheck` → **PASS** (exit 0)
- `pnpm lint` → **PASS** (exit 0, 0 errors, pre-existing warnings only)
- `pnpm build` → **PASS** (exit 0)
- `node scripts/worker-identity-phase6-e2e.mjs` → **34/34 PASS (0 FAIL)** (`pageErrors=0`, `consoleErrors=0`, `http5xx=0`, `0px` overflow across Desktop & Mobile)
- `git diff ba14a5049e3e638cb97053aa902fda8129c98818 -- supabase/migrations` → **empty** (`migDiffLen=0`, 0 migration changes)

### Earlier R2 Suite (prior to the surgical `onStagedSave` reload adjustment in `direct-entry-live.tsx`)
- `npx eslint scripts/worker-identity-phase6-e2e.mjs` → **PASS** (0 errors, 0 warnings)
- `node --test scripts/r2-2-grid-no-touch-guard.test.mjs scripts/ci-test-manifest.test.mjs` → **PASS** (exit 0; `r2-2-grid-no-touch-guard` 27/27)
- `pnpm run test:worker-identity-phase5` → **PASS** (exit 0)
- `pnpm test:r2-2` → **PASS** (exit 0)
- `pnpm test:collaborators-ctv` → **PASS** (exit 0)
- `pnpm test:p1.6-w04-s04c-s03a` → **PASS** (exit 0)
- `node --conditions=react-server --test src/lib/direct-entry/cccd-review-api.test.mjs src/lib/auth/auth-ui.test.mjs src/components/direct-entry/worker-operations.test.mjs src/components/direct-entry/worker-review-holds-panel.test.mjs src/components/direct-entry/worker-intake-two-step.test.mjs src/lib/direct-entry/submission-lifecycle.test.mjs src/components/direct-entry/direct-entry-submission-list.test.mjs src/components/direct-entry/direct-entry-live-spreadsheet.test.mjs` → **PASS** (exit 0)
- `node --test src/lib/navigation/registry-capability.test.mjs` → **PASS** (39/39 pass, 0 fail)
