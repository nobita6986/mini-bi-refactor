# Portal Domain Consolidation Handoff (T1C & T0-Mobile)

- **Branch:** `feat/hrpartner-portal-routing`
- **Base SHA:** `7c6e1cf3b593bb0a70e7b7baca7f969c769db629`
- **Scope Impact:** **0 DB migrations needed, 0 breaking API contract changes.**
- **Cookie Isolation:** `scopeAuthCookieStore.set(...)` strips any `domain` attribute so Supabase SSR auth cookies are strictly **host-only** (never shared across `hrpartner.vn` vs `bi.hrpartner.vn`, or `hrpvietnam.vn` vs `bi.hrpvietnam.vn`).

---

## 1. 4-Host Production & UAT Matrix (+ Legacy Cutover Redirect)

| Host | Environment | Proxy Role | Allowed Surface | Blocked Surface (`404`) | SEO / Indexability |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `hrpartner.vn` | Production | `public-jobs` | Public jobs (`/`, `/viec-lam`, `/viec-lam/[slug]`, `/gioi-thieu`, `/lien-he`, `/robots.txt`, `/sitemap.xml`, `/sitemap/[page]`, `/api/public/jobs/*`), Dual-mode portal auth (`/login`, `/api/auth/login`, `/api/auth/session`, `/api/auth/logout`, `/api/auth/change-password`), Worker Portal (`/worker/*`, `/api/worker/*`), Partner Portal (`/partner/*`, `/api/partner/*` incl. `PATCH /api/partner/profile`) | HRP login (`login_mode: "hrp"` -> `403`), BI internal UI/APIs (`/dashboard`, `/direct-entry`, `/admin/*`, `/api/direct-entry/*`, `/api/admin/*`, `/api/recruitment-posts/*`, `/api/vendor-finance/*`, `/api/auth/activate-partner`) | **Indexable** (when `PUBLIC_JOBS_CANONICAL_HOST=hrpartner.vn` and `PUBLIC_JOBS_NOINDEX` !== `"true"`): `robots.txt` allows `/viec-lam`, disallows `/api/`, `/login`, `/worker/`, `/partner/`, emits `Sitemap: https://hrpartner.vn/sitemap.xml`. Authenticated routes emit `X-Robots-Tag: noindex, nofollow` + `Cache-Control: private, no-store`. |
| `bi.hrpartner.vn` | Production | `bi` | Internal HRP BI (`/dashboard`, `/direct-entry`, `/admin/*`, internal APIs), Partner Portal (`/partner/*`, `/api/partner/*`), HRP + Vendor/CTV login (`/login`) | `/portal/*`, `/viec-lam/*`, `/api/public/jobs/*`, `/worker/*`, `/api/worker/*`, Worker login (`login_mode: "worker"` -> `403`) | Internal staff host (auth-gated). |
| `hrpvietnam.vn` | UAT / Preview | `public-jobs` | Same public-jobs + Worker + Partner surface as `hrpartner.vn` | Same BI internal denials as `hrpartner.vn` | **Always non-indexable**: `robots.txt` returns `User-agent: *\nDisallow: /\n`, and all non-static responses emit `X-Robots-Tag: noindex, nofollow`. |
| `bi.hrpvietnam.vn` | UAT / Preview | `bi` | Same BI + Partner surface as `bi.hrpartner.vn` | Same `/portal/*`, `/viec-lam/*`, `/worker/*`, `/api/worker/*` denials as `bi.hrpartner.vn` | Internal UAT host (auth-gated). |
| `vieclammienbac.com.vn` | Legacy Cutover | `legacy-redirect` | `GET`/`HEAD` on `/`, `/viec-lam`, `/viec-lam/:slug`, `/gioi-thieu`, `/lien-he` -> `308 Permanent Redirect` to `${origin}${path}${search}` (`Cache-Control: no-store`) | All other paths and methods (`/dashboard`, `/api/admin/*`, `/login`, `/worker/*`, `/partner/*`, `POST`, etc.) -> `404` | Redirects directly to canonical `https://hrpartner.vn` preserving path and query string. |

> Built-in guard in `resolvePortalHostRole`: `bi.hrpartner.vn`, `bi.hrpvietnam.vn`, and any host in `BI_INTERNAL_HOSTS` are never classified as `public-jobs` or `legacy-redirect` (always `"bi"`).

---

## 2. Environment Variables (Production vs UAT, No Real Secrets)

### UAT (`hrpvietnam.vn` + `bi.hrpvietnam.vn`)
```env
PUBLIC_JOBS_CANONICAL_HOST=hrpvietnam.vn
PUBLIC_JOBS_PREVIEW_HOST=hrpvietnam.vn
PUBLIC_JOBS_LEGACY_REDIRECT_HOSTS=
PUBLIC_JOBS_NOINDEX=true
BI_INTERNAL_HOSTS=bi.hrpvietnam.vn
WORKER_PORTAL_ENABLED=true
WORKER_PORTAL_ATTENDANCE_ENABLED=true
DIRECT_ENTRY_API_ENABLED=true
```
- Optional public contact overrides (`PUBLIC_JOBS_APPROVED_HOTLINE`, `PUBLIC_JOBS_APPROVED_ZALO`, `PUBLIC_JOBS_APPROVED_FACEBOOK_PAGE`) and standard Supabase/storage vars remain per environment.

### Production — Phase A: Pre-Cutover (Dark Launch / Smoke on `hrpartner.vn` or Preview)
Before DNS cutover from `vieclammienbac.com.vn` to `hrpartner.vn`, keep legacy domain active or keep noindex if testing behind a preview host:
```env
PUBLIC_JOBS_CANONICAL_HOST=hrpartner.vn
PUBLIC_JOBS_PREVIEW_HOST=
PUBLIC_JOBS_LEGACY_REDIRECT_HOSTS=
PUBLIC_JOBS_NOINDEX=false
BI_INTERNAL_HOSTS=bi.hrpartner.vn
WORKER_PORTAL_ENABLED=true
WORKER_PORTAL_ATTENDANCE_ENABLED=true
DIRECT_ENTRY_API_ENABLED=true
```
*(If temporarily staging `hrpartner.vn` before public launch, set `PUBLIC_JOBS_NOINDEX=true` until launch.)*

### Production — Phase B: Cutover (`hrpartner.vn` live + `vieclammienbac.com.vn` -> `308`)
```env
PUBLIC_JOBS_CANONICAL_HOST=hrpartner.vn
PUBLIC_JOBS_PREVIEW_HOST=
PUBLIC_JOBS_LEGACY_REDIRECT_HOSTS=vieclammienbac.com.vn
PUBLIC_JOBS_NOINDEX=false
BI_INTERNAL_HOSTS=bi.hrpartner.vn
WORKER_PORTAL_ENABLED=true
WORKER_PORTAL_ATTENDANCE_ENABLED=true
DIRECT_ENTRY_API_ENABLED=true
```
- `sitemap.xml`, `sitemap/[page]`, `robots.txt`, JSON-LD `JobPosting.url`, and `metadataBase` all resolve via `resolveCanonicalPublicJobOrigin()` (`https://hrpartner.vn` when `PUBLIC_JOBS_CANONICAL_HOST=hrpartner.vn`).

---

## 3. Apex `hrpartner.vn` Cutover Alert for T0

> [!CAUTION]
> **Live DNS & Vercel Blocker Observed on `hrpartner.vn`:**
> - Live DNS currently resolves `hrpartner.vn` (`A 64.29.17.1` / `216.198.79.1`, Vercel Anycast) and returns `HTTP/1.1 402 Payment Required` (`X-Vercel-Error: DEPLOYMENT_DISABLED`) with `Strict-Transport-Security: max-age=63072000`.
> - Because `Strict-Transport-Security` (`max-age=63072000`, 2 years) is cached by browsers that have visited `hrpartner.vn`, HTTPS on the VPS/Caddy **must** have a valid TLS certificate ready the moment DNS switches.
> - **Required pre-cutover coordination for T0:**
>   1. Detach/remove `hrpartner.vn` (and `www.hrpartner.vn` if configured) from the disabled Vercel project.
>   2. Update `hrpartner.vn` DNS `A`/`AAAA` records to point to the VPS running Caddy.
>   3. Verify Caddy issues and serves a valid TLS certificate for `hrpartner.vn` (and `vieclammienbac.com.vn` if terminating the `308` redirect on VPS/Caddy) before enabling `PUBLIC_JOBS_LEGACY_REDIRECT_HOSTS=vieclammienbac.com.vn`.

---

## 4. T0-Mobile Contract ("Việc làm HRP")

### Base URLs & Security Headers
- **Production Base URL:** `https://hrpartner.vn`
- **UAT Base URL:** `https://hrpvietnam.vn`
- **Cookie & CSRF Rules:**
  - Auth uses host-only Supabase SSR cookies (`Set-Cookie` without `Domain=`). Mobile HTTP clients must maintain a per-host cookie jar and send cookies back to the same origin.
  - All mutating auth/worker/partner/apply endpoints enforce `isSameOriginAuthRequest` / `checkSameOriginRequest`: mobile requests **must** send `Origin: https://hrpartner.vn` (prod) or `Origin: https://hrpvietnam.vn` (UAT) matching the request host (`Host`).

### Auth Endpoints
1. `POST /api/auth/login`
   - Body (exact 3 keys):
     - Worker: `{ "email": "<12-digit-cccd>", "password": "<password>", "login_mode": "worker" }`
     - Partner (Vendor/CTV): `{ "email": "<vendor-or-ctv-code>", "password": "<password>", "login_mode": "partner" }`
   - Do **not** send `login_mode: "hrp"` to `hrpartner.vn` / `hrpvietnam.vn` (rejected with `403 AUTH_LOGIN_MODE_MISMATCH`).
   - `200 OK`: `{ "ok": true, "actor": { "app_user_id", "display_name", "capabilities", "scopes", "self_recruiter_suggestion", "worker_account"?: {...}, "partner_account"?: {...} } }`
   - Errors: `400 AUTH_REQUEST_INVALID`, `401 AUTH_INVALID_CREDENTIALS`, `403 AUTH_LOGIN_MODE_MISMATCH` | `WORKER_PORTAL_DISABLED` | `ACCOUNT_PENDING_ACTIVATION` | `ACCOUNT_NOT_AVAILABLE` | `CSRF_REJECTED`, `429 AUTH_RATE_LIMITED`.
2. `GET /api/auth/session`
   - `200 OK`: `{ "ok": true, "actor": ... }`
   - Errors: `401 AUTH_UNAUTHENTICATED`, `403 ACCOUNT_PENDING_ACTIVATION`, `403 ACCOUNT_NOT_AVAILABLE` (includes HRP actor calling public host).
3. `POST /api/auth/logout`
   - Empty body (with matching `Origin` header). Returns `204 No Content` and clears host-only session cookies.
4. `POST /api/auth/change-password`
   - Body (exact 3 camelCase keys): `{ "currentPassword": "<old>", "newPassword": "<new>=8..1024", "confirmPassword": "<new>" }`
   - Rejects default initial passwords (`hrp12345` for worker / partner initial password). Returns `200 { "ok": true }` (with refreshed session cookies) or `400`/`401`/`403`/`422`.

### Post-Login Role Routing (`resolvePostLoginDestination`)
- **Worker (`actor.worker_account`):** default `/worker/profile`; allowed worker routes: `/worker`, `/worker/profile`, `/worker/history`, `/worker/account`, `/worker/attendance` (gated on `workerAttendanceEnabled`), `/worker/payroll`, `/worker/salary-advances`.
- **Vendor (`actor.partner_account.partner_kind === "VENDOR"`):** default `/partner/recruitment`; allowed partner routes: `/partner`, `/partner/recruitment`, `/partner/workers`, `/partner/finance`, `/partner/profile`, `/partner/change-password`.
- **CTV (`actor.partner_account.partner_kind === "COLLABORATOR"`):** default `/partner/profile`; allowed `/partner`, `/partner/profile`, `/partner/change-password` (blocked from `/partner/recruitment`, `/partner/workers`, `/partner/finance`).

### Worker Endpoints (`/api/worker/*`, public host only, `404` on `bi.*`)
- `GET /api/worker/profile` — worker profile summary.
- `GET /api/worker/episodes` — paginated/filtered employment episodes.
- `GET /api/worker/episodes/:entryId` — single episode detail.
- `GET /api/worker/attendance/context` — attendance eligibility, active/open shift, GPS policy (`max_radius_meters: 200`, `max_accuracy_meters`, `max_gps_age_seconds`, `h_max_hours`, `photo_required`).
- `GET /api/worker/attendance/history` — worker attendance history.
- `POST /api/worker/attendance/punch` — `multipart/form-data` with `metadata` (JSON string: `client_request_id`, `punch_type: "CHECK_IN" | "CHECK_OUT"`, `latitude`, `longitude`, `accuracy_meters`, `gps_captured_at`, optional `entry_id`, `paired_checkin_id`) and `photo` (`File` when `photo_required` is true).
- `GET /api/worker/attendance/photos/:eventId` — attendance event photo preview.

### Partner Endpoints (`/api/partner/*`, allowed on both `hrpartner.vn` / `hrpvietnam.vn` and `bi.*`)
- `GET /api/partner/profile` — partner profile (`VENDOR` or `COLLABORATOR`).
- `PATCH /api/partner/profile` — update partner profile fields (same-origin `Origin` required).
- `GET /api/partner/recruitment/summary` — `VENDOR` only (`403 PARTNER_FORBIDDEN` for CTV).
- `GET /api/partner/workers` — `VENDOR` only.
- `GET /api/partner/finance` — `VENDOR` only (ledger overview).
- `GET /api/partner/finance/transactions` — `VENDOR` only (ledger transactions).
- `GET /api/partner/finance/monthly` — `VENDOR` only (monthly finance report).

### Public Jobs Endpoints (`/api/public/jobs/*`, public host only, `404` on `bi.*`)
- `GET /api/public/jobs` — query params: `q`, `province_code`, `industrial_park_code`, `labor_type_key`, `shift_pattern`, `gender_requirement`, `salary_advance_available`, `sort`, `page`, `page_size` (max 50), `include_map_summary=true`.
- `GET /api/public/jobs/:slug` — job detail + `match_status` (`FOUND_CANONICAL` / `FOUND_ALIAS`) + `canonical_slug` + `related_items`.
- `POST /api/public/jobs/:slug/apply` — guest (`applicant_name`, `applicant_phone`, `idempotency_key` / `Idempotency-Key` header) or authenticated worker (`use_worker_profile: true`, optional supplemental `applicant_phone`), same-origin `Origin` required.

---

## 5. UAT Verification Checklist (`hrpvietnam.vn` + `bi.hrpvietnam.vn`)

1. **SEO & Robots on UAT (`hrpvietnam.vn`):**
   - `GET https://hrpvietnam.vn/robots.txt` returns `200`, `User-agent: *\nDisallow: /\n`.
   - `GET https://hrpvietnam.vn/viec-lam` returns `X-Robots-Tag: noindex, nofollow`.
   - `GET https://hrpvietnam.vn/sitemap.xml` returns `200` XML `<sitemapindex>` with `https://hrpvietnam.vn/sitemap/1` (matching `PUBLIC_JOBS_CANONICAL_HOST=hrpvietnam.vn`).
2. **Host Separation & Cookie Isolation:**
   - Verify `Set-Cookie` from `POST https://hrpvietnam.vn/api/auth/login` has **no** `Domain=` attribute; logging into `hrpvietnam.vn` does not authenticate `bi.hrpvietnam.vn` and vice versa.
   - `bi.hrpvietnam.vn`: `/viec-lam`, `/api/public/jobs`, `/worker/profile`, `/api/worker/profile` all return `404`; `/login` shows only **HRP** and **Vendor/CTV** tabs (`login_mode: "worker"` returns `403 AUTH_LOGIN_MODE_MISMATCH`); `/dashboard` and `/partner/*` work normally.
   - `hrpvietnam.vn`: `/dashboard`, `/direct-entry`, `/admin`, `/api/admin/worker-accounts` all return `404`; `/login` shows **Người lao động** and **Vendor/CTV** tabs (`login_mode: "hrp"` returns `403 AUTH_LOGIN_MODE_MISMATCH`).
3. **Dual-Mode Auth & Partner/Worker Flows on `hrpvietnam.vn`:**
   - Worker login (12-digit CCCD) -> redirects to `/worker/profile` (or `?next=/worker/attendance`); profile, episodes, attendance context/punch, quick-apply auto-fill, logout -> `/viec-lam`.
   - Vendor login (`login_mode: "partner"`) -> redirects to `/partner/recruitment`; `/partner/workers`, `/partner/finance`, `GET/PATCH /api/partner/profile`, and navbar menu (`Tuyển dụng`, `Danh sách NLĐ`, `Sổ công nợ`, `Hồ sơ & Đổi mật khẩu`) all work with `AppShell` scoped to partner routes only (no `/dashboard` link).
   - Collaborator (CTV) login -> redirects to `/partner/profile`; `/partner/recruitment`, `/partner/workers`, `/partner/finance` are absent from menu and denied/redirected back to `/partner/profile`.
   - `GET /api/auth/session` returns `200` for Worker/Partner and `403 ACCOUNT_NOT_AVAILABLE` if an HRP cookie were ever presented.
4. **Cutover Dry-Run (`vieclammienbac.com.vn` -> `hrpartner.vn`):**
   - With `PUBLIC_JOBS_LEGACY_REDIRECT_HOSTS=vieclammienbac.com.vn` and `PUBLIC_JOBS_CANONICAL_HOST=hrpartner.vn`, `GET https://vieclammienbac.com.vn/viec-lam/<slug>?province=BN` returns `308` `Location: https://hrpartner.vn/viec-lam/<slug>?province=BN`; `/dashboard` and `/api/admin/...` return `404`.
   - On `hrpartner.vn` with `PUBLIC_JOBS_NOINDEX=false`: `robots.txt` allows `/viec-lam`, disallows `/api/`, `/login`, `/worker/`, `/partner/`, and lists `Sitemap: https://hrpartner.vn/sitemap.xml`; `/sitemap.xml` and JSON-LD `JobPosting.url` emit `https://hrpartner.vn/...`.

---

## 6. Rollback Plan (Zero DB Rollback)

Because there are **0 DB migrations** and **0 breaking API contract changes**, rollback is strictly configuration/routing:
1. **Immediate Cutover Traffic Rollback (DNS / Legacy Redirect):**
   - Set `PUBLIC_JOBS_LEGACY_REDIRECT_HOSTS=` (empty) and restore `PUBLIC_JOBS_CANONICAL_HOST=vieclammienbac.com.vn` (if reverting primary public host before DNS settles), or point `vieclammienbac.com.vn` Caddy/DNS back to the prior upstream.
2. **Caddy / Reverse Proxy Rollback:**
   - Restore previous Caddyfile route block for `vieclammienbac.com.vn` and `bi.hrpartner.vn`, then `caddy reload`.
3. **Application / Env Rollback:**
   - Redeploy/restart Next.js with previous release commit or restore previous `.env` values (`PUBLIC_JOBS_CANONICAL_HOST`, `PUBLIC_JOBS_PREVIEW_HOST`, `PUBLIC_JOBS_LEGACY_REDIRECT_HOSTS`, `PUBLIC_JOBS_NOINDEX`, `BI_INTERNAL_HOSTS`).
   - Note: Since auth cookies are host-only, users who signed in on `hrpartner.vn` simply remain signed in on `hrpartner.vn` or re-authenticate on the restored host; no cookie domain cleanup or DB migration rollback is required.
