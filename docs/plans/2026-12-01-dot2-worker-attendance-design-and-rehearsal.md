# Thiết kế & Diễn tập T1C Đợt 2: Chấm công Người lao động (Online-only)

**Ngày lập:** 2026-12-01  
**Phạm vi:** Tài liệu thiết kế kỹ thuật, hợp đồng API/DB và kịch bản diễn tập (rehearsal) cho **Đợt 2 — Chấm công Người lao động (NLĐ)** trên Web & Mobile.  
**Trạng thái:** Đã chuyển sang nhánh tích hợp `feat/worker-attendance-dot2` (Draft PR nối trên SHA cuối của PR #66 **`acc68499942f928026d7d8edd8b809df7eb5bba0`**), phát hành migration production `supabase/migrations/20261201130000_worker_attendance_dot2.sql` (`sha256: 63426793576d38efcbf22753ac0bdcb380dae836e45e1f29090c95a2dd643ebe`), lớp `confirm-service` / `storage` / `api` / 6 Next.js routes, cùng cơ chế kiểm-lại-trạng-thái DB trước khi dọn bản sao `<env>/active/` khi `CopyObject` xong nhưng DB từ chối/mất phản hồi (**8/8 suite Đạt** trên cụm PG18 thật ở `scripts/worker-attendance-dot2-db.test.mjs`, `4/4` ở `src/lib/worker-attendance/worker-attendance-service.test.mjs`). Chưa tính công/tính lương và đang giữ PR ở trạng thái **Draft** chờ Owner/T0 chốt 5 đầu vào & kiểm thử bucket preview thật trước thí điểm.

---

## 1. Tổng quan & Ranh giới với Đợt 1 (T1A) & Chấm công nhân viên nội bộ

### 1.1. Mục tiêu Đợt 2
Cho phép Người lao động (NLĐ) đã có tài khoản ở **Đợt 1 (T1A — Worker Portal)** thực hiện chấm công **Vào (`CHECK_IN`) / Ra (`CHECK_OUT`) Online** tại công trường/nhà máy theo bán kính `200.0 m` quanh tọa độ dự án đã xác nhận, kèm ảnh chụp (tùy cấu hình bắt buộc/tùy chọn) lưu vào bucket riêng tư với vòng đời 60 ngày, phục vụ HR và Quản lý dự án (QLDA) đối soát.

### 1.2. Ranh giới với Đợt 1 (T1A)
Đợt 2 **không** tự quản lý định danh hay vòng đời mật khẩu/phiên đăng nhập của NLĐ mà nối trực tiếp qua hợp đồng từ **PR #66 của T1A Phase 1** (SHA **`acc68499942f928026d7d8edd8b809df7eb5bba0`** — bỏ `p_cccd_confirmed` khỏi `worker_account_provision_begin`, kiểm tra `submission.state = 'SUBMITTED'`, khóa bất định khi reset, bật cổng qua `WORKER_PORTAL_ENABLED`, và luồng `worker_account_password_reset_begin` → `worker_account_password_reset_finalize` cùng `idempotency_key`):
- `supabase/migrations/20261201110000_worker_account_provisioning_authz.sql` (`sha256`: `4e3756c5a0f1be34ec422d795eb7ba27e43c436890df3142ff4cc150565cd84f`)
- `supabase/migrations/20261201120000_worker_portal_phase1_accounts_and_links.sql` (`sha256`: `1881fb5601821e396bf0192cfa0a5ad150cbd3af31adb699be71cd7ea7534ff9`)
- Migration Đợt 2 mới: `supabase/migrations/20261201130000_worker_attendance_dot2.sql` (`sha256`: `63426793576d38efcbf22753ac0bdcb380dae836e45e1f29090c95a2dd643ebe`) — toàn bộ 12 `service_role` RPC dùng trực tiếp `pg_catalog.clock_timestamp()` (không còn `p_now`).
- Bảng thật của T1A: `public.worker_accounts` (`account_state = 'ACTIVE'`, `session_revoked_before`, liên kết `app_user_id -> direct_entry_app_users.enabled`) và `public.worker_account_entry_links` (`link_state = 'VERIFIED'`).
- Kiểm tra phiên kết hợp hai tầng & khóa chống race condition khi ghi:
  1. `public.worker_attendance__internal_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id)`: gọi `public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id)` và `public.worker_account_verify_session(p_auth_subject, p_session_id)` kiểm tra `enabled`, `authz_managed`, `account_state = 'ACTIVE'` và `auth.sessions.created_at >= worker_accounts.session_revoked_before`.
  2. `public.worker_attendance__internal_lock_and_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id)`: chạy **bên trong giao dịch ghi** của `reserve_intent`, `confirm_intent` và `abort_intent` sau khi đã giữ `pg_advisory_xact_lock('worker-att', worker_account_id)` (và khóa `worker_attendance_intents FOR UPDATE`). Khóa theo đúng thứ tự với `worker_account_set_locked_admin`: khóa `worker_accounts FOR SHARE` trước rồi `direct_entry_app_users FOR SHARE` sau, rồi xác minh lại toàn bộ trạng thái và phiên. Nếu Admin vừa khóa tài khoản hoặc thu hồi phiên trong lúc `confirm_intent` đang chờ lock, `confirm_intent` đọc bản ghi mới nhất và chặn `42501 WORKER_PORTAL_FORBIDDEN`, ghi `0` sự kiện.
  3. Toàn bộ RPC NLĐ suy ra `worker_account_id` từ kết quả xác thực phiên phía server, **không** nhận `worker_account_id` từ client; khóa `direct_entries FOR SHARE` trước rồi `worker_account_entry_links FOR SHARE` (đồng bộ thứ tự khóa với `worker_account_reconcile_entry_link`).
- Điều kiện hợp lệ một đợt làm việc (`episode` / `direct_entries`) được phép chấm công:
  1. Liên kết trong `worker_account_entry_links` có `link_state = 'VERIFIED'`.
  2. Hồ sơ `public.direct_entries` có `deleted_at is null`, `voided_at is null` và `first_work_date <= today_vn` (theo múi giờ `Asia/Ho_Chi_Minh`).
  3. Lô hồ sơ `public.direct_entry_submissions` ở trạng thái `'SUBMITTED'`.
  4. Trạng thái lao động **có hiệu lực nghiệp vụ tại `today_vn`** (`worker_attendance__internal_episode_status(entry_id, today_vn)`) là `'ON'`: lọc `ev.effective_date <= today_vn` và bỏ qua sự kiện đã bị thay thế (`not exists (select 1 from direct_entry_employment_status_events r where r.supersedes_event_id = ev.event_id)`), sắp xếp `order by ev.effective_date desc, ev.version desc limit 1` (nhất quán với `20261022090000_wf01_workforce_snapshot_and_transitions.sql`). Ca nghỉ định trước tương lai (`effective_date > today_vn`) không chặn chấm công trước ngày hiệu lực.
  5. Dự án `public.direct_entry_projects` có `active = true` và `location_confirmed_at is not null` (đã xác nhận tọa độ qua `public.direct_entry_update_project_location`).

### 1.3. Ranh giới tuyệt đối với Chấm công nhân viên nội bộ (`attendance_checkins`)
Codebase hiện tại đã có module chấm công dành cho **nhân viên nội bộ** (`src/lib/attendance/attendance-api.ts`, `src/lib/attendance/attendance-contract.ts`, `src/lib/attendance/time-token.ts`, `src/lib/attendance/r2-attendance-storage.ts`, bảng `public.attendance_checkins` ở `supabase/migrations/20261023180000_attendance_wp1_checkin_sync.sql` và `supabase/migrations/20261102120000_attendance_monthly_matrix_branches_and_project_coords.sql`).

Đợt 2 **tách biệt hoàn toàn** khỏi hệ thống nhân viên nội bộ vì 4 khác biệt cốt lõi:

| Tiêu chí | Chấm công Nhân viên nội bộ (đã có) | Chấm công NLĐ — Đợt 2 (thiết kế mới) |
| :--- | :--- | :--- |
| Chủ thể (`actor`) | `direct_entry_app_users` (`app_user_id`) | `worker_accounts` (`worker_account_id`) gắn `entry_id` |
| Bảng lưu sự kiện | `public.attendance_checkins` | `public.worker_attendance_events` (bất biến, tách bảng) |
| Chế độ mạng & thời gian | Hỗ trợ `SERVER_ANCHORED` + `DEVICE_CLOCK_UNVERIFIED` (sync tối đa 7 ngày, `time-token.ts`) | **Online-only**, `recorded_at = clock_timestamp()` của DB server |
| Ghép cặp & Geofence | Đếm `sequence_in_day`, tính khoảng cách tới `attendance_branches` hoặc HQ, không chặn ngoài bán kính | Ghép cặp `CHECK_IN` / `CHECK_OUT` hỗ trợ ca đêm `<= H_max`, **chặn cứng** ngoài `200.0 m` quanh `direct_entry_projects` |
| Lưu trữ ảnh & TTL | `DOCUMENT_BUCKETS` (`hrp-bi-preview` / `hrp-bi-product`), prefix `attendance-checkins/`, lưu dài hạn | **Bucket riêng** (`hrp-worker-attendance-*`), vòng đời xóa sau **60 ngày** (`worker_attendance_photos`) |

### 1.4. Thứ tự migration cho T0 (nối sau T1A Phase 1)
1. **Bước 1 — T1A Phase 1 (Đã có migration thật):** Apply `20261201110000_worker_account_provisioning_authz.sql` và `20261201120000_worker_portal_phase1_accounts_and_links.sql` (`worker_accounts`, `worker_account_entry_links`, `worker_account__internal_assert_worker_session`, `worker_account_verify_session`).
2. **Bước 2 — T1C Đợt 2 Schema & Trigger:** Apply migration tạo 3 bảng `worker_attendance_intents`, `worker_attendance_events`, `worker_attendance_photos`, trigger bất biến `WORKER_ATTENDANCE_EVENTS_IMMUTABLE`, RLS `FORCE ROW LEVEL SECURITY`, và `REVOKE ALL`.
3. **Bước 3 — T1C Đợt 2 RPC & ACL Allowlist:** Apply migration tạo các hàm `SECURITY DEFINER` (`service_role` only), **loại bỏ tham số giả lập giờ `p_now`** của bản diễn tập để dùng trực tiếp `pg_catalog.clock_timestamp()` trong production, gắn `$postcheck$` kiểm quyền, cập nhật `scripts/lib/migration-validation.mjs` và `scripts/s0-t1-c-rpc-acl.test.mjs`.
4. **Bước 4 — Hạ tầng Storage & Lifecycle Verification:** Khởi tạo bucket riêng `hrp-worker-attendance-preview` / `hrp-worker-attendance-production`, kiểm chứng Lifecycle rule bằng test Canary trên bucket thật (Mục 6).
5. **Bước 5 — API, UI & Reaper Cron:** Triển khai Route Handlers (`/api/worker/attendance/*`, `/api/worker-attendance/*`), UI Web/Mobile, và job DB Reaper chạy định kỳ (bảo vệ bằng feature flag riêng trước khi thí điểm).

---

## 2. Sơ đồ luồng (Mermaid)

### 2.1. Luồng Online Reserve -> Private S3 PUT -> Confirm (gồm replay mất mạng & TOCTOU đổi dự án)

```mermaid
sequenceDiagram
    autonumber
    actor Worker as NLD (Web/Mobile)
    participant API as Next.js API Route
    participant DB as PostgreSQL RPC (service_role)
    participant S3 as Private S3 Bucket

    Worker->>API: POST /api/worker/attendance/intents (client_request_id, entry_id, GPS, photo_meta)
    API->>DB: worker_attendance_reserve_intent(...)
    Note over DB: Khoa advisory worker-att:worker_account_id + kiem tra idempotency

    alt Trung client_request_id + khop request_fingerprint
        DB-->>API: REPLAY_CONFIRMED (event_id) hoac REPLAY_RESERVED (intent_id)
        API-->>Worker: 200 OK (tra lai ket qua cu, khong tao ca moi)
    else Trung client_request_id + khac fingerprint
        DB-->>API: PT409 WORKER_ATTENDANCE_IDEMPOTENCY_CONFLICT
        API-->>Worker: 409 Conflict
    else Hop le (episode ON, project active + confirmed, GPS <= 200.0 m)
        DB-->>API: UPLOAD_PHOTO_REQUIRED (intent_id, project_id_snapshot, expires_at +5m)
        API-->>Worker: 201 Created (intent_id + presigned PUT URL ngan han)
        Worker->>S3: PUT Private S3 Object (If-None-Match / Content-Length / Content-Type)
        S3-->>Worker: 200 OK

        Note over Worker,API: Gia su mat mang luc Confirm -> Client retry cung intent_id
        Worker->>API: POST /api/worker/attendance/intents/:intentId/confirm
        API->>S3: HeadObject kiem tra object da ton tai va khop size/sha256
        API->>DB: worker_attendance_confirm_intent(intent_id)
        Note over DB: Re-lock direct_entries & direct_entry_projects (chong TOCTOU)

        alt Du an bi doi giua luc Reserve va Confirm
            DB-->>API: PT409 WORKER_ATTENDANCE_PROJECT_CHANGED
            API->>S3: Xoa object tam chua commit
            API-->>Worker: 409 WORKER_ATTENDANCE_PROJECT_CHANGED
        else Da confirm truoc do (retry sau mat mang)
            DB-->>API: REPLAY_CONFIRMED (event_id)
            API-->>Worker: 200 OK (idempotent, khong chen su kien trung)
        else Hop le toan phan
            DB->>DB: Insert worker_attendance_events + worker_attendance_photos (expires_at +60d)
            DB-->>API: CONFIRMED (event_id, shift_business_date, recorded_at)
            API-->>Worker: 200 OK / 201 Created
        end
    end
```

### 2.2. Vòng đời ca Vào/Ra (gồm ca qua nửa đêm & quên lượt Ra `> H_max`)

```mermaid
stateDiagram-v2
    [*] --> ChuaMoCa: Chua co CHECK_IN mo trong cua so H_max

    ChuaMoCa --> CaDangMo: CHECK_IN hop le (<= 200.0 m, accuracy <= ngưỡng, age <= 60 s)
    note right of CaDangMo
        shift_business_date lay theo ngay VN
        luc bam CHECK_IN (vd: 20:00+07)
    end note

    CaDangMo --> CaDangMo: Bam CHECK_IN lan nua khi <= H_max -> Chan 409 WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS
    CaDangMo --> CaHoanTat: Bam CHECK_OUT trong <= H_max (ke ca qua nua dem) -> paired_checkin_id = CHECK_IN.event_id

    CaDangMo --> CaQuaHanQuenRa: Vuot qua H_max (khuyen nghi 16h) ma chua co CHECK_OUT
    note right of CaQuaHanQuenRa
        get_context chuyen ca vao stale_open_shift
        Doi soat gan trang thai MISSING_CHECKOUT
    end note

    CaQuaHanQuenRa --> CaQuaHanQuenRa: Co CHECK_OUT muon -> Chan 409 WORKER_ATTENDANCE_SHIFT_PAIR_WINDOW_EXCEEDED
    CaQuaHanQuenRa --> CaDangMo: Bam CHECK_IN moi -> Tu dong dong ca cu bang auto_closed_prior_checkin_id (khong sua dong cu)

    CaHoanTat --> ChuaMoCa: San sang cho ca tiep theo
```

### 2.3. Vòng đời ảnh riêng tư 60 ngày (Lifecycle bucket + kiểm chứng Canary + DB Reaper + Legal Hold)

```mermaid
flowchart TD
    A["1. Private S3 PUT thanh cong & Confirm"] --> B["2. worker_attendance_photos: lifecycle_status = 'ACTIVE', expires_at = uploaded_at + 60 ngay"]
    B --> C{"3. Kiem tra trong han <= 60 ngay"}

    C -->|"Con han + HR/QLDA xem"| D["Preview qua API backend proxy (no-store, CSP sandbox)"]
    C -->|"Co tranh chap can giu"| E["Admin/HR gan co LEGAL_HOLD tren DB"]

    E --> F{"Chinh sach Bucket Lifecycle da chot?"}
    F -->|"Phuong an A: Xoa cung toan bo sau 60 ngay"| G["Bucket Lifecycle van xoa vat ly sau 60 ngay"]
    F -->|"Phuong an B: Bao luu tranh chap"| H["Chuyen prefix legal-hold/ hoac Tag mien xoa + DB Reaper bo qua LEGAL_HOLD"]

    C -->|"Het han: now() >= expires_at & ACTIVE"| I["4a. S3 Bucket Lifecycle 60d (kiem chung bang Canary prefix TTL)"]
    C -->|"Het han: now() >= expires_at & ACTIVE"| J["4b. DB Reaper fallback: claim_expired_photos -> DeleteObject S3 -> complete_photo_purge"]

    I --> K["5. Dong bo trang thai lifecycle_status = 'PURGED', purged_at = now()"]
    J --> K
    G --> K

    K --> L["6. Giu vinh vien bang worker_attendance_events (log cham cong, toa do, khoang cach)"]
```

---

## 3. Đề xuất Schema DB & Ranh giới RLS/ACL

Các bảng dưới đây được tách hoàn toàn khỏi `public.attendance_checkins` và đã đối chiếu đồng bộ với prototype diễn tập `scripts/rehearsal/dot2-worker-attendance-prototype.sql`.

### 3.1. Bảng `public.worker_attendance_intents` (đặt chỗ trước khi upload ảnh)
Mục đích: Xác thực quyền chấm công, GPS và tạo khóa idempotency **trước** khi NLĐ đẩy file ảnh lên S3, đồng thời chụp snapshot dự án để phát hiện TOCTOU.

- **Cột chính:**
  - `intent_id uuid primary key default gen_random_uuid()`
  - `worker_account_id uuid not null references public.worker_accounts(worker_account_id) on delete restrict`
  - `entry_id uuid not null references public.direct_entries(entry_id) on delete restrict`
  - `project_id_snapshot text not null references public.direct_entry_projects(project_id) on delete restrict`, `project_version_snapshot integer not null`
  - `punch_type text not null check (punch_type in ('CHECK_IN', 'CHECK_OUT'))`
  - `paired_checkin_id uuid null references public.worker_attendance_events(event_id) on delete restrict` (bắt buộc `not null` nếu `CHECK_OUT`, `null` nếu `CHECK_IN`)
  - `client_request_id uuid not null`, `request_fingerprint text not null` (`^[0-9a-f]{64}$`)
  - `photo_required boolean not null default true`
  - `storage_bucket text null`, `photo_storage_key text null`, `photo_sha256 text null`, `photo_size_bytes bigint null`, `photo_mime_type text null` (`'image/jpeg' | 'image/png' | 'image/webp'`)
  - `latitude double precision not null`, `longitude double precision not null`, `accuracy_meters double precision not null`, `gps_captured_at timestamptz not null`
  - `project_latitude_snapshot numeric(10,7) not null`, `project_longitude_snapshot numeric(10,7) not null`, `radius_meters_used integer not null`, `distance_meters_exact double precision not null`
  - `max_shift_hours_used integer not null default 16`, `auto_closed_prior_checkin_id uuid null references public.worker_attendance_events(event_id) on delete restrict`
  - `status text not null check (status in ('RESERVED', 'CONFIRMED', 'EXPIRED', 'ABORTED'))`
  - `expires_at timestamptz not null` (TTL mặc định `5 minutes`), `committed_event_id uuid null`, `abort_reason text null`, `reaper_claim_token text null`, `reaper_claimed_at timestamptz null`, `reaped_at timestamptz null`
  - `created_at timestamptz not null default pg_catalog.clock_timestamp()`, `updated_at timestamptz not null default pg_catalog.clock_timestamp()`
- **Ràng buộc & Chỉ mục:**
  - `unique (worker_account_id, client_request_id)`.
  - Các mốc dọn ảnh upload muộn: `upload_url_expires_at` (`+5m` theo TTL URL presigned), `cleanup_eligible_final_at` (`upload_url_expires_at + p_upload_inflight_grace_s`, mặc định `+5m` cho PUT bắt đầu trước khi URL hết hạn nhưng kết thúc sau đó), và `next_reap_after` (lịch quét lại).
  - Partial reaper index `worker_attendance_intents_reaper_idx` trên `(status, next_reap_after, expires_at) where reaped_at is null and status in ('RESERVED', 'EXPIRED', 'ABORTED')`.

### 3.2. Bảng `public.worker_attendance_events` (sự kiện chấm công bất biến)
Mục đích: Sổ cái sự kiện chấm công **append-only**, lưu giữ vĩnh viễn ngay cả sau khi ảnh 60 ngày bị xóa.

- **Cột chính:**
  - `event_id uuid primary key default gen_random_uuid()`
  - `worker_account_id uuid not null references public.worker_accounts(worker_account_id) on delete restrict`
  - `entry_id uuid not null references public.direct_entries(entry_id) on delete restrict`
  - `employee_code_snapshot text not null`
  - `project_id text not null references public.direct_entry_projects(project_id) on delete restrict`
  - `project_version_snapshot integer not null`
  - `punch_type text not null check (punch_type in ('CHECK_IN', 'CHECK_OUT'))`
  - `paired_checkin_id uuid null references public.worker_attendance_events(event_id) on delete restrict`
  - `shift_business_date date not null` (ngày giờ VN `Asia/Ho_Chi_Minh` của lượt `CHECK_IN` gốc)
  - `recorded_at timestamptz not null` (không dùng default; gán tường minh từ đồng hồ server trong RPC commit)
  - `latitude double precision not null`, `longitude double precision not null`, `accuracy_meters double precision not null`, `gps_captured_at timestamptz not null`
  - `project_latitude_snapshot numeric(10,7) not null`, `project_longitude_snapshot numeric(10,7) not null`
  - `radius_meters_used integer not null`, `distance_meters_exact double precision not null`
  - `client_request_id uuid not null`, `request_fingerprint text not null`
  - `auto_closed_prior_checkin_id uuid null references public.worker_attendance_events(event_id) on delete restrict`
  - `created_at timestamptz not null default pg_catalog.clock_timestamp()`
- **Chỉ mục & Ràng buộc bất biến:**
  - `unique (worker_account_id, client_request_id)`
  - Partial unique index `worker_attendance_events_paired_checkin_uidx` trên `(paired_checkin_id) where paired_checkin_id is not null` -> bảo đảm 1 `CHECK_IN` chỉ được ghép tối đa 1 `CHECK_OUT` dưới mọi điều kiện race condition.
  - Partial unique index `worker_attendance_events_autoclosed_prior_uidx` trên `(auto_closed_prior_checkin_id) where auto_closed_prior_checkin_id is not null`.
  - `check ((punch_type = 'CHECK_IN' and paired_checkin_id is null) or (punch_type = 'CHECK_OUT' and paired_checkin_id is not null))`
  - Trigger `worker_attendance_events_immutable_trg` (`BEFORE UPDATE OR DELETE`) gọi `worker_attendance__internal_events_immutable()` raise exception `'WORKER_ATTENDANCE_EVENTS_IMMUTABLE'` với errcode **`'55000'`**, tuyệt đối không cho sửa/xóa bản ghi sự kiện.

### 3.3. Bảng `public.worker_attendance_photos` (metadata vòng đời 60 ngày)
Mục đích: Tách rời metadata object ảnh khỏi sự kiện chấm công để hỗ trợ xóa sau 60 ngày hoặc giữ lại khi có tranh chấp.

- **Cột chính:**
  - `photo_id uuid primary key default gen_random_uuid()`
  - `event_id uuid not null unique references public.worker_attendance_events(event_id) on delete restrict`
  - `worker_account_id uuid not null references public.worker_accounts(worker_account_id) on delete restrict`
  - `storage_bucket text not null`, `storage_key text not null unique`
  - `sha256 text not null`, `size_bytes bigint not null`, `mime_type text not null` (`'image/jpeg' | 'image/png' | 'image/webp'`)
  - `uploaded_at timestamptz not null` (không dùng default; gán đồng bộ theo `recorded_at` của event khi commit)
  - `expires_at timestamptz not null` (`check (expires_at = uploaded_at + interval '60 days')`)
  - `lifecycle_status text not null check (lifecycle_status in ('ACTIVE', 'LEGAL_HOLD', 'PURGE_CLAIMED', 'PURGED'))`
  - `legal_hold_reason text null`, `legal_hold_by_user_id uuid null references public.direct_entry_app_users(app_user_id) on delete restrict`, `legal_hold_at timestamptz null`
  - `purge_claim_token text null`, `purge_claimed_at timestamptz null`, `purged_at timestamptz null`, `purge_reason text null`

### 3.4. Ranh giới RLS/ACL (`service_role` only)
Tuân thủ chuẩn bảo mật RPC của repo (`scripts/s0-t1-c-rpc-acl.test.mjs`):
- Cả 3 bảng bật `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` và `FORCE ROW LEVEL SECURITY`.
- Thực thi `REVOKE ALL ON TABLE ... FROM PUBLIC, anon, authenticated, service_role;` — client (`anon`, `authenticated`) không thể đọc/ghi trực tiếp qua PostgREST.
- Mọi thao tác chỉ đi qua Next.js server routes gọi các hàm `SECURITY DEFINER` có `SET search_path = pg_catalog, public`, gắn `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated, service_role;` và chỉ `GRANT EXECUTE ON FUNCTION ... TO service_role;`.

---

## 4. Quy tắc GPS 200 m (không làm tròn) & Đề xuất ngưỡng T0 đo hiện trường

### 4.1. Công thức Haversine & Lý do không làm tròn
Tái sử dụng công thức Haversine cầu từ `supabase/migrations/20261102120000_attendance_monthly_matrix_branches_and_project_coords.sql`, tách thành hàm `public.worker_attendance_haversine_meters(p_lat1, p_lon1, p_lat2, p_lon2) returns double precision`:

```sql
2.0 * 6371000.0 * pg_catalog.asin(
  least(
    1.0::double precision,
    pg_catalog.sqrt(
      greatest(
        0.0::double precision,
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(p_lat1 - p_lat2) / 2.0), 2.0)
        + pg_catalog.cos(pg_catalog.radians(p_lat2))
          * pg_catalog.cos(pg_catalog.radians(p_lat1))
          * pg_catalog.power(pg_catalog.sin(pg_catalog.radians(p_lon1 - p_lon2) / 2.0), 2.0)
      )
    )
  )
)
```

- **Khác biệt bắt buộc so với nhân viên nội bộ:** Bảng `attendance_checkins` làm tròn `pg_catalog.round(..., 1)` vì chỉ phục vụ báo cáo quan sát. Với NLĐ Đợt 2, `distance_meters_exact` **không làm tròn** khi so sánh điều kiện `distance_meters_exact <= 200.0`:
  - `199.90 m` -> **Đạt**.
  - `200.00 m` -> **Đạt**.
  - `200.10 m` -> **Chặn** (`422 WORKER_ATTENDANCE_OUT_OF_RADIUS`).
- **Tại sao không làm tròn:** Làm tròn 1 chữ số thập phân (hoặc sang số nguyên mét) tạo vùng xám tại biên (`200.04 m` bị làm tròn xuống `200.0 m` rồi cho qua, hoặc khác lệch giữa `Math.round` trên client và `round` trong SQL). Giữ nguyên `double precision` bảo đảm 100% nhất quán khi kiểm tra ở cả `reserve` và `confirm` và giúp log kiểm toán chính xác đến từng phần nhỏ của mét.

### 4.2. Đề xuất ngưỡng chất lượng GPS (`accuracy_meters` & `gps_age`)
1. **`accuracy_meters` (độ sai số ước lượng của thiết bị):**
   - Khuyến nghị mặc định **`<= 50 m`** cho khu vực ngoài trời / cổng KCN.
   - Cho phép cấu hình tối đa **`<= 80 m`** đối với dự án trong nhà xưởng mái tôn hoặc nhiều tầng bê tông bị suy hao vệ tinh (cấu hình theo dự án hoặc tham số hệ thống, **không** nới lên `100,000 m` như luồng nhân viên nội bộ).
   - Vượt ngưỡng -> từ chối `422 WORKER_ATTENDANCE_GPS_ACCURACY_TOO_POOR`.
2. **`gps_age` (độ tươi của tọa độ GPS):**
   - Yêu cầu `server_now - gps_captured_at <= 60 giây` -> quá hạn trả `422 WORKER_ATTENDANCE_GPS_STALE` (ngăn trình duyệt/điện thoại gửi lại tọa độ cũ lưu trong cache từ nhà).
   - Yêu cầu `gps_captured_at <= server_now + 30 giây` (khớp dung sai `ATTENDANCE_FUTURE_TIMESTAMP_TOLERANCE_MS = 30_000` trong `src/lib/attendance/attendance-contract.ts`) -> vượt quá trả `422 WORKER_ATTENDANCE_GPS_FUTURE_TIMESTAMP`.

### 4.3. Quy trình T0 đo 3 điểm tại KCN trước khi chốt tọa độ dự án
Trước khi T0/Admin bấm xác nhận tọa độ dự án qua `public.direct_entry_update_project_location` (khiến `location_confirmed_at` khác `null`), cần đo thực địa tối thiểu **3 điểm** tại KCN bằng điện thoại thực tế:
1. **Điểm 1 (Cổng chấm công / khu tập kết vào ca):** Đứng ngoài trời sát nơi NLĐ xếp hàng chấm công; ghi nhận `lat/lon` và `accuracy_meters` (phải đạt `<= 30 m` lúc đo mẫu).
2. **Điểm 2 (Khu vực nhà xưởng / nhà ăn / điểm ra ca):** Kiểm tra độ suy hao GPS bên trong hoặc cửa xưởng nơi NLĐ hay bấm `CHECK_OUT` cuối ca; nếu `accuracy_meters` dao động `50–80 m`, ghi nhận để bật ngưỡng nhà xưởng `80 m`.
3. **Điểm 3 (Rìa xa nhất hợp lệ — bãi xe / cổng phụ):** Đo tại ranh giới xa nhất vẫn coi là hợp lệ; tính tâm tọa độ dự án sao cho cả 3 điểm đều có `Haversine <= 180 m` (dự phòng sai số GPS `~20 m` nằm gọn trong bán kính cứng `200.0 m`).

---

## 5. Quy tắc Online Vào/Ra & Đề xuất giới hạn ghép ca (`H_max`)

### 5.1. Nguyên tắc Online-only & Ca đêm qua nửa đêm
- Mọi lượt `CHECK_IN` và `CHECK_OUT` đều lấy `recorded_at = clock_timestamp()` từ server PostgreSQL (không nhận giờ máy client làm giờ công).
- **Hỗ trợ ca đêm qua nửa đêm:** Khi NLĐ vào ca `20:00+07` ngày `D` và ra ca `08:00+07` ngày `D+1`, hệ thống tìm ca `CHECK_IN` chưa ghép cặp nằm trong cửa sổ `[server_now - H_max, server_now]`, gắn `CHECK_OUT.paired_checkin_id = open_checkin.event_id` và kế thừa `shift_business_date = D` từ lượt `CHECK_IN` gốc.

### 5.2. So sánh & Đề xuất giới hạn ghép ca (`H_max`): `16h` vs `18h` vs `20h`

| Phương án `H_max` | Thời lượng ca tối đa bao phủ | Rủi ro quên lượt Ra ảnh hưởng ca hôm sau | Đánh giá |
| :--- | :--- | :--- | :--- |
| **`16h` (Khuyến nghị)** | Ca 8h–12h + tăng ca + 2h–4h dung sai xếp hàng | Thấp nhất: nếu vào `07:00` hôm nay và quên Ra, tới `23:00` đã tự hết hạn; vào ca mới `06:30–07:00` hôm sau không bao giờ bị vướng | **Tối ưu** cho đặc thù ca ngày/ca đêm 8h–12h tại KCN |
| **`18h`** | Ca đặc biệt kéo dài tới 16h–18h | Trung bình: nếu vào `07:00` quên Ra, tới `01:00` hôm sau mới hết cửa sổ; dễ chạm nếu đổi sang ca đêm/vào sớm | Chỉ dùng nếu Owner xác nhận có dự án làm ca gộp `> 16h` |
| **`20h`** | Ca tới 20h | Cao: vào `08:00` hôm nay mà quên Ra thì đến `04:00` sáng hôm sau vẫn kẹt ca mở, dễ làm NLĐ bấm `CHECK_OUT` nhầm vào ca hôm qua | **Không khuyến nghị** |

### 5.3. Xử lý quên lượt Ra (`> H_max`) & Chống bấm đúp
- **Quên lượt Ra (`> H_max`):**
  - `worker_attendance_get_context` kiểm tra ca `CHECK_IN` mới nhất chưa có `CHECK_OUT`: nếu `recorded_at >= server_now - H_max` -> trả về `open_shift`; nếu cũ hơn `H_max` -> đặt `open_shift = null` và trả về `stale_open_shift` để UI cảnh báo NLĐ ("Ca trước chưa có lượt Ra — đã chuyển đối soát") đồng thời **mở khóa nút Vào ca mới**.
  - Khi NLĐ bấm `CHECK_IN` mới: hệ thống cho phép tạo sự kiện `CHECK_IN` mới và ghi tham chiếu `auto_closed_prior_checkin_id = stale_checkin.event_id` trên sự kiện mới (giữ nguyên tính bất biến của dòng cũ).
  - Nếu NLĐ (hoặc request treo cũ) cố gửi `CHECK_OUT` ghép vào `paired_checkin_id` đã vượt `H_max`: từ chối với `409 WORKER_ATTENDANCE_SHIFT_PAIR_WINDOW_EXCEEDED`.
  - Nếu NLĐ bấm `CHECK_IN` khi vẫn đang có `open_shift` trong `<= H_max`: từ chối với `409 WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS`.
  - Nếu `CHECK_IN` đã có `CHECK_OUT` ghép cặp rồi: từ chối `CHECK_OUT` thứ hai với `409 WORKER_ATTENDANCE_SHIFT_ALREADY_CLOSED`.
- **Khóa ghép lượt Ra theo cả `entry_id` lẫn `project_id` (chống đổi dự án giữa ca):**
  - Tại cả `worker_attendance_reserve_intent` và `worker_attendance_confirm_intent` cho `CHECK_OUT`, bắt buộc `v_paired_ci.entry_id = v_entry.entry_id` **và** `v_paired_ci.project_id = v_entry.project_id`.
  - Nếu NLĐ đã `CHECK_IN` tại Dự án A rồi HR chuyển `direct_entries.project_id` trên cùng hồ sơ sang Dự án B trong khi ca đang mở:
    - `worker_attendance_get_context` đánh dấu `open_shift.project_changed_mid_shift = true`, `open_shift.checkout_allowed = false`, `open_shift.current_entry_project_id = B`.
    - Mọi cố gắng `CHECK_OUT` tại Dự án B bị chặn **`409 PT409 WORKER_ATTENDANCE_SHIFT_PROJECT_MISMATCH`**.
    - Ca chuyển dự án giữa giờ làm được đưa tự động vào màn hình đối soát với `shift_status = 'PROJECT_CHANGED_MID_SHIFT'` và `needs_reconciliation = true` để HR và QLDA Dự án A xử lý.
- **Chống bấm đúp / mất mạng (`client_request_id`):**
  - Mỗi lần người dùng bấm nút chấm công, client sinh `client_request_id` (UUID v4) giữ cố định xuyên suốt các lần retry mạng cho cùng thao tác đó.
  - DB khóa advisory theo `worker-att:<worker_account_id>` và đối chiếu `(worker_account_id, client_request_id)` + `request_fingerprint` (SHA-256 của payload chuẩn hóa):
    - Trùng `client_request_id` + khớp `request_fingerprint`: replay kết quả cũ (`REPLAY_RESERVED` hoặc `REPLAY_CONFIRMED`), tuyệt đối không tạo thêm sự kiện.
    - Trùng `client_request_id` + khác `request_fingerprint`: từ chối `409 WORKER_ATTENDANCE_IDEMPOTENCY_CONFLICT`.

---

## 6. Tách ảnh riêng tư, Mốc 60 ngày, Cách kiểm chứng Bucket thật & DB Reaper + Khoảng trống ảnh tranh chấp (`LEGAL_HOLD`)

### 6.1. Tái sử dụng S3 adapter, Tách bucket riêng & Vùng lưu tạm `<env>/staging/` vòng đời 1 ngày
- Tái sử dụng tầng cấu hình S3 từ `src/lib/direct-entry/r2-document-storage.ts` (`createR2S3Client`, `buildR2S3ClientConfig`, `parseHttpsEndpoint`, hỗ trợ cả hai provider `vpsttt` và `cloudflare_r2`) và kỹ thuật kiểm tra/ghi an toàn từ `src/lib/attendance/r2-attendance-storage.ts` (`IfNoneMatch: "*"`, `ContentDisposition: "attachment"`, đối chiếu `ContentLength` + `sha256` + kiểm tra định dạng JPEG thật bằng `inspectDocumentContent` + `sharp` như `verifyRealJpegWithoutReencoding` trong `src/lib/attendance/attendance-api.ts`).
- **Tách bucket riêng hoàn toàn** khỏi `DOCUMENT_BUCKETS` (`hrp-bi-preview`, `hrp-bi-product`):
  - Preview/Staging: `hrp-worker-attendance-preview`
  - Production: `hrp-worker-attendance-production`
  - **Bắt buộc tách hai prefix khác vòng đời trong cùng bucket riêng:**
    - **Vùng tạm nhận presigned PUT từ client (`<env>/staging/<worker_account_id>/<client_request_id>.jpg`):** Mọi presigned PUT URL cấp cho client **chỉ được phép** ghi vào prefix `<env>/staging/`, kèm S3 Bucket Lifecycle độc lập **`Expiration.Days = 1`** (và `AbortIncompleteMultipartUpload` `DaysAfterInitiation = 1`). Nhờ tách prefix này, ngay cả khi client mở luồng PUT trước hạn URL (ví dụ `t+4m55s`) và hoàn tất TCP stream **sau lần quét cuối của DB reaper** (ví dụ `t+12m30s` > `t+10m05s`), object mồ côi chỉ nằm trong `<env>/staging/` và chắc chắn bị Bucket Lifecycle tự động quét sạch sau 1 ngày mà DB reaper không cần giữ vô hạn.
    - **Vùng chính thức (`<env>/active/<worker_account_id>/<client_request_id>.jpg`, `committed_photo_storage_key`):** Tại bước `POST /api/worker/attendance/intents/:intentId/confirm` (`src/lib/worker-attendance/confirm-service.ts`), chỉ sau khi backend xác minh byte ảnh thật (`verifyAttendancePhotoBytes`), kích thước và `sha256` của object ở `<env>/staging/...`, backend thực hiện **`CopyObject` nội bộ trên S3** sang `committed_photo_storage_key` (`<env>/active/...`), rồi mới gọi `worker_attendance_confirm_intent` để ghi nhận DB (`worker_attendance_photos.storage_key` chỉ nhận `^[^/]+/(active|legal-hold)/.+`), sau đó xóa best-effort object tạm ở `<env>/staging/...`.
    - **Bảo toàn bản sao `active/` vs dọn mồ côi (`Suite 7a` & `Suite 7b`):**
      - Nếu `CopyObject` đã ghi `<env>/active/...` nhưng `worker_attendance_confirm_intent` bị DB từ chối (`42501`/`PT409`), gặp lỗi truyền tải, hoặc tiến trình chết trước khi ghi DB: `confirmWorkerAttendanceIntent` và `runWorkerAttendanceIntentReaper` **bắt buộc** gọi `worker_attendance_inspect_intent_commit_state(p_intent_id)` trước khi chạm vào `<env>/active/...`.
      - **Chỉ khi `inspect` xác nhận `found = true` và `safe_to_delete_active_copy = true`** (`status <> 'CONFIRMED'`, `committed_event_id is null`, và không có bản ghi `worker_attendance_photos` nào trỏ tới `committed_photo_storage_key`) mới xóa bản sao ở `<env>/active/...`; đồng thời `worker_attendance_claim_expired_intents` chuyển nguyên tử `RESERVED -> EXPIRED` ngay lúc claim và `worker_attendance_complete_expired_intent` giữ `reaped_at = null` nếu `active_copy_cleaned = false` để reaper thử lại nếu xóa S3 lỗi.
      - **Nếu `inspect` báo `confirmed = true` / `committed_photo_referenced = true`, hoặc chính lời gọi `inspect` bị lỗi bất định (503):** **TUYỆT ĐỐI không xóa `<env>/active/...`** (trả `503 WORKER_ATTENDANCE_COMMIT_INDETERMINATE`). Khi client thử lại `/confirm`, `confirmWorkerAttendanceIntent` thấy `status = 'CONFIRMED'` ở `getIntentForConfirm`, bỏ qua đọc/copy `staging/` và gọi thẳng `confirm_intent` để trả về đúng `REPLAY_CONFIRMED` với `event_id`, `photo_id`, `recorded_at` và ảnh hợp lệ trong `<env>/active/`.
    - Prefix bảo lưu tranh chấp (nếu chọn Phương án B2): `<env>/legal-hold/...`.
  - Bắt buộc cấu hình biến môi trường bucket riêng (ví dụ `WORKER_ATTENDANCE_STORAGE_BUCKET` / `R2_WORKER_ATTENDANCE_BUCKET_NAME`) để không bao giờ trộn lẫn hay gắn nhầm Lifecycle 1 ngày / 60 ngày lên bucket hồ sơ CCCD/HĐLĐ vĩnh viễn của công ty.

### 6.2. Quy trình kiểm chứng Lifecycle rule & Upload chậm trên bucket thật (bắt buộc trước thí điểm)
Không được giả định bucket tự xóa đúng 1 ngày / 60 ngày chỉ qua cấu hình giao diện web; ngay khi có bucket preview riêng (`hrp-worker-attendance-preview`) phải chạy đủ 4 bước kiểm chứng trên kho thật (`vpsttt` / `cloudflare_r2`):
1. **Kiểm tra cấu hình bằng API S3:** Gọi `GetBucketLifecycleConfigurationCommand` xác nhận tồn tại đủ cả hai rule độc lập: rule `<env>/staging/` với `Expiration.Days = 1` (`Status = "Enabled"`) và rule `<env>/active/` với `Expiration.Days = 60` (tùy chọn Phương án A/B2 bên dưới), không áp nhầm sang `<env>/legal-hold/` hay bucket hồ sơ gốc.
2. **Test upload chậm hoàn tất sau khi reaper quét lần cuối trên bucket thật:** Tạo presigned PUT vào `preview/staging/...`, bắt đầu gửi TCP stream/upload throttled tại `t+4m55s`, chạy DB reaper chốt `reaped_at` ở `t+10m05s`, để PUT hoàn tất thật ở `t+12m30s`, xác nhận `HeadObject` thấy object tạm tại `preview/staging/...` (và `0` bản ghi trong `worker_attendance_events` / `worker_attendance_photos`), chờ qua chu kỳ S3 Lifecycle 1 ngày và xác nhận `HeadObject` trả `404 NotFound`/`NoSuchKey` (trong khi object thử nghiệm ở `preview/active/` vẫn còn nguyên).
3. **Test Canary TTL ngắn hạn cho `<env>/active/`:** Trên bucket `hrp-worker-attendance-preview`, kiểm tra rule mẫu `canary-ttl-1d/` với `Days = 1`, upload ảnh mẫu, sau `24h–48h` kiểm tra `HeadObject` trả `404 NotFound`/`NoSuchKey`.
4. **Audit định kỳ đối chiếu DB vs S3:** Chạy script kiểm tra chéo các bản ghi `worker_attendance_photos` đã chuyển `PURGED` quá 48h không còn object tồn tại trên S3, và giữ cơ chế bảo vệ chống chạy nhầm môi trường tương tự `hasProductionObjects()` / `isW2S1PortraitStageReaperStagingEnvironment()` trong `src/lib/direct-entry/worker-portrait-stage-reaper.ts`.

### 6.3. Thiết kế DB-driven Reaper Fallback
Kế thừa trực tiếp mô hình claim-token batch (`PORTRAIT_STAGE_REAPER_BATCH_SIZE = 50`) trong `src/lib/direct-entry/worker-portrait-stage-reaper.ts` và `src/lib/direct-entry/worker-portrait-stage-repository.ts`, nhưng ở bản SQL Đợt 2 **PostgreSQL tự sinh và trả về `claim_token`** để đảm bảo khóa an toàn:
1. **Reaper dọn intent treo hoặc đã hủy (`RESERVED` quá 5 phút, `EXPIRED`, `ABORTED` còn ảnh — kể cả ảnh lên muộn):**
   - Khi client/API gọi `worker_attendance_abort_intent`, nếu `photo_storage_key is not null`, hệ thống **chỉ** đổi `status = 'ABORTED'`, đặt `next_reap_after = null` và **giữ nguyên `reaped_at = null`** (`cleanup_pending = true`, chỉ gán `reaped_at = now()` nếu không có ảnh).
   - Gọi `worker_attendance_claim_expired_intents(p_limit, p_now, p_claim_stale_minutes)` -> trả về `{ claim_token, claimed_count, items }` gồm các intent có `reaped_at is null`, `(next_reap_after is null or next_reap_after <= now())`, và `(status = 'RESERVED' and expires_at <= now())` hoặc `status = 'EXPIRED'` hoặc `(status = 'ABORTED' and photo_storage_key is not null)`.
   - Job dọn S3 kiểm tra / `DeleteObjectCommand` trên S3 (nếu object tồn tại thì xóa và truyền `p_object_deleted = true`).
   - Gọi `worker_attendance_complete_expired_intent(p_intent_id, p_claim_token, p_reason, p_now, p_object_deleted, p_recheck_delay_seconds)`:
     - Chuyển `RESERVED -> 'EXPIRED'` (giữ nguyên `status = 'ABORTED'` và `abort_reason` gốc nếu đã abort).
     - **Nếu chưa quá `cleanup_eligible_final_at` (`upload_url_expires_at + grace` cho upload đang in-flight):** dù S3 hiện chưa có object (`p_object_deleted = false`) hoặc đã xóa 1 lần, **vẫn giữ `reaped_at = null`** (`finalized = false`, `cleanup_pending = true`) và đặt `next_reap_after = least(cleanup_eligible_final_at, now() + recheck_delay_seconds)` để quét lại nếu client upload muộn sau khi hủy hoặc hoàn tất PUT chậm sau khi URL hết hạn.
     - **Chỉ sau khi `now() >= cleanup_eligible_final_at` và đã kiểm tra/xóa object lần cuối:** mới chốt `reaped_at = now()` (`finalized = true`, `next_reap_after = null`).
2. **Reaper dọn ảnh hết hạn 60 ngày (`ACTIVE` -> `PURGED`):**
   - Gọi `worker_attendance_claim_expired_photos(p_limit, p_now, p_claim_stale_minutes)` -> chỉ claim các dòng có `lifecycle_status = 'ACTIVE'` và `expires_at <= now()` (hoặc `PURGE_CLAIMED` bị kẹt quá `p_claim_stale_minutes`, tuyệt đối bỏ qua `'LEGAL_HOLD'`), chuyển tạm sang `'PURGE_CLAIMED'` và trả về `{ claim_token, claimed_count, items }`.
   - Thực hiện `DeleteObjectCommand` trên S3 bucket `hrp-worker-attendance-*`.
   - Gọi `worker_attendance_complete_photo_purge(p_photo_id, p_claim_token, 'RETENTION_60D_EXPIRED', p_now)` -> cập nhật `lifecycle_status = 'PURGED'`, `purged_at = now()`.
   - **Bất biến dữ liệu chấm công:** Bảng `worker_attendance_events` **không bao giờ bị xóa hay sửa** khi ảnh bị purge; các trường khoảng cách, tọa độ, thời gian vẫn tồn tại vĩnh viễn để đối soát/lưu trữ.

### 6.4. Khoảng trống quyết định về ảnh tranh chấp (`LEGAL_HOLD`)
> **CẢNH BÁO KIẾN TRÚC — CẦN OWNER CHỐT:**  
> Nếu bật **S3 Bucket Lifecycle 60 ngày** trên toàn bộ bucket/prefix chính một cách mù quáng, nhà cung cấp S3 (`vpsttt` / `cloudflare_r2`) sẽ **tự động xóa vật lý file ảnh sau 60 ngày ngay cả khi DB đã đánh dấu `lifecycle_status = 'LEGAL_HOLD'`** (vì S3 Lifecycle không đọc được trạng thái trong PostgreSQL). Điều này sẽ làm mất bằng chứng tranh chấp dù DB vẫn ghi nhận `LEGAL_HOLD`!

Do đó, Owner cần chốt rõ **1 trong 2 phương án** trước khi triển khai thật:
- **Phương án A (Xóa cứng toàn bộ ảnh sau 60 ngày — đơn giản nhất):**
  - Không hỗ trợ giữ ảnh quá 60 ngày kể cả khi có khiếu nại; mọi tranh chấp ảnh phải được xử lý trong vòng 60 ngày (hoặc HR tải ảnh bằng chứng về hồ sơ vụ việc riêng trước hạn).
  - Bật Bucket Lifecycle 60 ngày trên toàn bucket + DB Reaper chỉ cần đồng bộ trạng thái `'PURGED'`. Ít rủi ro vận hành và tuân thủ tối đa nguyên tắc xóa ảnh sinh trắc/cá nhân đúng hạn.
- **Phương án B (Giữ ảnh tranh chấp vượt 60 ngày):**
  - **Cách B1 (DB Reaper làm nguồn chân lý duy nhất):** Không bật rule xóa tự động ở S3 bucket, chỉ dùng DB Reaper xóa object có `lifecycle_status = 'ACTIVE'` và `expires_at <= now()`; các dòng `'LEGAL_HOLD'` không bao giờ bị claim xóa.
  - **Cách B2 (Tách prefix + Bucket Lifecycle):** Chỉ gắn rule Lifecycle 60 ngày lên prefix `<env>/active/`. Khi HR/Admin gọi `worker_attendance_set_photo_legal_hold`, backend thực hiện `CopyObject` sang `<env>/legal-hold/...` (miễn lifecycle xóa tự động), cập nhật `storage_key` trong `worker_attendance_photos` sang đường dẫn bảo lưu (hoặc dùng Object Tag nếu S3 provider hỗ trợ filter tag trong lifecycle, lưu ý cần test thực tế trên `vpsttt`/R2 vì không phải S3-compatible provider nào cũng hỗ trợ lifecycle tag filter).

---

## 7. Hợp đồng API Web & Mobile

Tất cả endpoint đều trả `Cache-Control: no-store`, dùng `failJson` / `noStoreJson` (`src/lib/http/direct-entry-api-guard.ts`), **từ chối** mọi header giả mạo danh tính (`x-worker-account-id`, `x-auth-subject`, `x-app-user-id`, `x-client-time`, ...), và xác thực phiên qua cookie/token server-side.

### 7.1. Danh sách Endpoint

#### Nhóm A — Người lao động (Web Portal & Mobile App)

> **Lưu ý khi xuất migration production:** Trong bản prototype SQL (`scripts/rehearsal/dot2-worker-attendance-prototype.sql`), các RPC nhận tham số `p_now timestamptz default null` để diễn tập giả lập ca `+17h` và purge `+60d`. Khi T0 tách thành migration production, **bỏ `p_now`** và dùng trực tiếp `pg_catalog.clock_timestamp()`.

1. **`GET /api/worker/attendance/context`** (gọi `worker_attendance_get_context(p_auth_subject, p_app_user_id, p_session_id, ...)`)
   - **Mục đích:** Lấy trạng thái chấm công hiện tại của NLĐ: thời gian server, danh sách hồ sơ (`eligible_episodes` + `ineligible_episodes`), ca đang mở (`open_shift`), ca quá hạn quên Ra (`stale_open_shift`), và cấu hình yêu cầu ảnh/ngưỡng GPS.
   - **Response `200`:**
     - `worker_account_id` (suy ra từ phiên T1A đã xác thực), `server_now` (ISO UTC), `today_vn` (`YYYY-MM-DD`), `selection_required` (boolean)
     - Cấu hình chính sách do API layer bổ sung từ env/project config: `h_max_hours` (mặc định `16`), `photo_required` (boolean), `gps_policy: { max_radius_meters: 200, max_accuracy_meters: 50|80, max_gps_age_seconds: 60 }`
     - `eligible_episodes`: `[{ entry_id, employee_code, first_work_date, project_id, project_display_name, project_version, location: { address, latitude, longitude, radius_meters, confirmed_at } }]`
     - `ineligible_episodes`: `[{ entry_id, employee_code, project_id, project_display_name, first_work_date, latest_status, reason }]` (`reason` thuộc `'ENTRY_VOIDED' | 'NOT_SUBMITTED' | 'NOT_STARTED' | 'NOT_ON' | 'PROJECT_INACTIVE' | 'LOCATION_UNCONFIRMED'`)
     - `open_shift`: `{ event_id, entry_id, project_id, current_entry_project_id, project_changed_mid_shift, checkout_allowed, shift_business_date, recorded_at } | null`
     - `stale_open_shift`: `{ event_id, entry_id, project_id, current_entry_project_id, project_changed_mid_shift, shift_business_date, recorded_at, status: "MISSING_CHECKOUT" | "PROJECT_CHANGED_MID_SHIFT" } | null`

2. **`POST /api/worker/attendance/intents`** (Reserve — gọi `worker_attendance_reserve_intent`)
   - **Mục đích:** Kiểm tra toàn bộ điều kiện nghiệp vụ + GPS `<= 200.0 m`, giữ chỗ idempotent và cấp URL upload ảnh riêng tư (hoặc commit ngay nếu `photo_required = false`).
   - **Request Body (JSON):**

     | Trường | Kiểu | Bắt buộc | Quy tắc kiểm tra |
     | :--- | :--- | :---: | :--- |
     | `client_request_id` | UUID string | Bắt buộc | UUID v4 duy nhất cho mỗi thao tác Vào/Ra, dùng để chống bấm đúp & replay |
     | `punch_type` | `"CHECK_IN" \| "CHECK_OUT"` | Bắt buộc | `CHECK_OUT` cần có ca mở trong `<= H_max` |
     | `entry_id` | UUID string \| null | Tùy chọn | Bắt buộc nếu `eligible_episodes.length > 1`; nếu `null` & có đúng 1 episode hợp lệ thì tự chọn |
     | `paired_checkin_id` | UUID string \| null | Tùy chọn | Nếu gửi khi `CHECK_OUT` phải khớp ca mở hiện tại của chính `worker_account_id` |
     | `latitude` | number | Bắt buộc | Hữu hạn, `[-90, 90]` |
     | `longitude` | number | Bắt buộc | Hữu hạn, `[-180, 180]` |
     | `accuracy_meters` | number | Bắt buộc | Hữu hạn, `>= 0` và `<= max_accuracy_meters` (`50` hoặc `80`) |
     | `gps_captured_at` | ISO 8601 UTC | Bắt buộc | Tuổi `<= 60 s` và không vượt `server_now + 30 s` |
     | `photo_sha256` | string (64 hex) | Khi `photo_required=true` | SHA-256 lowercase hex của file ảnh trước khi upload |
     | `photo_size_bytes` | integer | Khi `photo_required=true` | `1 .. 10485760` (10 MB, khớp `DOCUMENT_MAX_BYTES`) |
     | `photo_mime_type` | `"image/jpeg" \| "image/png" \| "image/webp"` | Khi `photo_required=true` | SQL prototype chấp nhận `'image/jpeg'`, `'image/png'`, `'image/webp'` (API/client khuyến nghị chuẩn hóa JPEG như luồng nhân viên nội bộ) |

   - **Response `201` (cần ảnh) hoặc `200` (replay / không cần ảnh):**
     - `action`: `"UPLOAD_PHOTO_REQUIRED" | "REPLAY_RESERVED" | "CONFIRMED" | "REPLAY_CONFIRMED"`
     - `replayed` (boolean), `intent_id`, `punch_type`, `entry_id`, `project_id`, `distance_meters_exact`
     - Khi `UPLOAD_PHOTO_REQUIRED` / `REPLAY_RESERVED`: thêm `storage_bucket`, `photo_storage_key` (prefix `<env>/staging/...` để client PUT), `committed_photo_storage_key` (prefix `<env>/active/...` để server `CopyObject` khi confirm), `expires_at`, và block `upload: { method: "PUT", url, headers, expires_at }` do API presign
     - Khi `CONFIRMED` / `REPLAY_CONFIRMED`: thêm `event_id`, `shift_business_date`, `recorded_at`, `auto_closed_prior_checkin_id`

3. **`POST /api/worker/attendance/intents/:intentId/confirm`** (gọi `worker_attendance_confirm_intent`)
   - **Mục đích:** Xác nhận object ảnh tại `<env>/staging/...` hợp lệ (`HeadObject` / size / ContentType / `sha256` / magic-bytes JPEG), thực hiện server-side `CopyObject` từ `photo_storage_key` (`<env>/staging/...`) sang `committed_photo_storage_key` (`<env>/active/...`), truyền `p_photo_uploaded = true`, re-lock hồ sơ & tài khoản + dự án chống TOCTOU, ghi sự kiện bất biến + bản ghi `worker_attendance_photos` trỏ tới `committed_photo_storage_key`, rồi best-effort `DeleteObject` file ở `staging/` (nếu fail vẫn còn rule Lifecycle 1 ngày tự dọn).
   - **Request Body:** `{}` (`intentId` lấy từ path UUID).
   - **Response `200` / `201`:** `{ action: "CONFIRMED" | "REPLAY_CONFIRMED", replayed: boolean, intent_id, event_id, photo_id, staging_photo_storage_key, committed_photo_storage_key, punch_type, entry_id, project_id, project_version, shift_business_date, recorded_at, distance_meters_exact, auto_closed_prior_checkin_id }`.

4. **`POST /api/worker/attendance/intents/:intentId/abort`** (gọi `worker_attendance_abort_intent(p_auth_subject, p_app_user_id, p_session_id, ...)`)
   - **Mục đích:** Hủy chủ động một intent `RESERVED` (khi client hủy chụp, lỗi upload S3, hoặc API dọn sau khi `confirm` bị từ chối vì `WORKER_ATTENDANCE_PROJECT_CHANGED`), chuyển trạng thái intent sang `'ABORTED'`, **giữ `reaped_at = null`** (`cleanup_pending = true`) nếu có `photo_storage_key` để reaper vẫn quét `<env>/staging/...`, và phần còn lại hoàn tất sau lần quét cuối sẽ do rule Lifecycle 1 ngày của `<env>/staging/` xóa sạch.
   - **Request Body:** `{ reason?: string }` (mặc định `'CLIENT_ABORTED'`).
   - **Response `200`:** `{ ok: true, replayed: boolean, intent_id, status: "ABORTED", abort_reason, photo_storage_key, committed_photo_storage_key, cleanup_pending }`.

5. **`GET /api/worker/attendance/history`** *(API planned — chưa có RPC riêng trong prototype 11-RPC)*
   - **Mục đích:** Xem lịch sử chấm công cá nhân của chính NLĐ đang đăng nhập (phân trang theo `from_date`, `to_date`, `page`, `page_size`), hiển thị trạng thái ghép ca và khoảng cách ghi nhận.

#### Nhóm B — HR & Quản lý dự án (Đối soát)

6. **`GET /api/worker-attendance/reconciliation`** (gọi `worker_attendance_reconciliation_list`)
   - **Query params:** `from_date`, `to_date` (mặc định 7 ngày gần nhất theo giờ VN, tối đa 366 ngày), `project_id` (tùy chọn), `page` (`1..10000`), `page_size` (`1..100`).
   - **Phân quyền:** HR (`entry_admin` ở scope `ALL`) xem tất cả dự án (`actor_scope = 'HR_ALL'`); QLDA (`direct_entry_actor_is_assigned_project_manager(p_app_user_id, ci.project_id)`) chỉ xem dự án mình được gán theo dự án lúc `CHECK_IN` (`actor_scope = 'PROJECT_MANAGER'`), truyền `project_id` ngoài phạm vi -> `403 WORKER_ATTENDANCE_ACCESS_DENIED`.
   - **Response `200`:** `{ actor_scope, from_date, to_date, project_id, summary: { total_shifts, completed_count, open_count, missing_checkout_count, project_changed_mid_shift_count }, pagination: { page, page_size, total_count, total_pages }, items }` với mỗi item gồm:
     - `checkin_event_id`, `checkout_event_id`, `worker_account_id`, `entry_id`, `employee_code_snapshot`, `project_id`, `project_display_name`, `project_version_snapshot`, `current_entry_project_id`, `current_entry_project_display_name`, `project_changed_mid_shift` (boolean), `needs_reconciliation` (boolean), `shift_business_date`, `checkin_at`, `checkout_at`
     - `checkin_distance_meters_exact`, `checkout_distance_meters_exact`
     - `shift_status`: `'COMPLETED' | 'OPEN' | 'MISSING_CHECKOUT' | 'PROJECT_CHANGED_MID_SHIFT'`
     - `auto_closed` (boolean), `auto_closed_by_checkin_id`
     - `checkin_photo_id`, `checkin_photo_status`: `'ACTIVE' | 'LEGAL_HOLD' | 'PURGED' | null`
     - `checkout_photo_id`, `checkout_photo_status`: `'ACTIVE' | 'LEGAL_HOLD' | 'PURGED' | null`

7. **`GET /api/worker-attendance/photos/:photoId/preview`** *(API planned — chưa có RPC đọc key riêng trong prototype 11-RPC)*
   - **Mục đích:** Proxy đọc ảnh riêng tư từ `hrp-worker-attendance-*` về trình duyệt HR/QLDA (kiểm tra đúng quyền HR hoặc QLDA của `project_id` chứa ảnh đó qua `checkin_photo_id` / `checkout_photo_id`; **tuyệt đối không** trả URL S3 public hoặc presigned URL cho client giữ lâu).
   - **Response `200` (`image/jpeg` | `image/png` | `image/webp` theo `mime_type`):** Header bảo mật chuẩn từ `src/lib/attendance/attendance-report-api.ts`:
     - `Cache-Control: private, no-store, max-age=0`
     - `Content-Disposition: inline; filename="worker-attendance-<photoId>.<ext>"`
     - `Content-Security-Policy: sandbox`
     - `Referrer-Policy: no-referrer`
     - `X-Content-Type-Options: nosniff`
   - Nếu `lifecycle_status = 'PURGED'` -> trả `404` / `409 WORKER_ATTENDANCE_PHOTO_ALREADY_PURGED` báo ảnh đã hết hạn lưu trữ 60 ngày.

### 7.2. Bảng mã lỗi đầy đủ (đồng bộ 100% với SQL Rehearsal)

Bảng dưới đây liệt kê toàn bộ mã lỗi từ `scripts/rehearsal/dot2-worker-attendance-prototype.sql` (kèm SQLSTATE gốc và mã tầng API/S3):

| HTTP | SQLSTATE | Mã lỗi (`code`) | Ngữ cảnh phát sinh |
| :---: | :---: | :--- | :--- |
| `401` | *(API)* | `UNAUTHENTICATED` | Thiếu session hoặc JWT hết hạn/không hợp lệ ở API Route |
| `403` | `42501` | `WORKER_PORTAL_FORBIDDEN` | `worker_attendance__internal_assert_worker_session` / T1A `worker_account__internal_assert_worker_session` + `worker_account_verify_session` từ chối (tài khoản bị `LOCKED`, `enabled = false`, phiên bị thu hồi qua `session_revoked_before`, sai `session_id` / `auth_subject`, hoặc nhầm actor nội bộ) |
| `403` | `42501` | `WORKER_ATTENDANCE_ACCESS_DENIED` | Actor gọi đối soát/legal hold/xem ảnh không phải HR (`entry_admin` @ `ALL`) và không phải QLDA của dự án |
| `403` | `42501` | `WORKER_ATTENDANCE_CROSS_WORKER_PAIRING_FORBIDDEN` | `CHECK_OUT` truyền `p_paired_checkin_id` thuộc `worker_account_id` khác |
| `404` / `409` | `P0002` | `WORKER_ATTENDANCE_EPISODE_NOT_FOUND` | Không có episode `VERIFIED` + `SUBMITTED` + chưa xóa, hoặc `entry_id` không thuộc NLĐ |
| `404` | `P0002` | `WORKER_ATTENDANCE_INTENT_NOT_FOUND` | `confirm` / `abort` / `complete_expired_intent` với `intent_id` không tồn tại hoặc không thuộc NLĐ |
| `404` | `P0002` | `WORKER_ATTENDANCE_PAIR_NOT_FOUND` | `p_paired_checkin_id` không tồn tại trong `worker_attendance_events` |
| `404` | `P0002` | `WORKER_ATTENDANCE_PHOTO_NOT_FOUND` | `photo_id` không tồn tại trong `worker_attendance_photos` |
| `409` | `22023` | `WORKER_ATTENDANCE_EPISODE_SELECTION_REQUIRED` | NLĐ có từ 2 episode hợp lệ trở lên nhưng `reserve` truyền `p_entry_id = null` |
| `409` | `22023` | `WORKER_ATTENDANCE_EPISODE_NOT_STARTED` | `first_work_date > today_vn` |
| `409` | `22023` | `WORKER_ATTENDANCE_EPISODE_NOT_ACTIVE` | Trạng thái lao động mới nhất khác `'ON'` (`'UNCONFIRMED'`/`'OFF'`) hoặc dự án `active = false` |
| `409` | `22023` | `WORKER_ATTENDANCE_PROJECT_LOCATION_UNCONFIRMED` | Dự án chưa có `location_confirmed_at is not null` hoặc thiếu tọa độ |
| `409` | `PT409` | `WORKER_ATTENDANCE_PROJECT_CHANGED` | TOCTOU: `direct_entries.project_id` thay đổi giữa bước `reserve` và `confirm` |
| `409` | `PT409` | `WORKER_ATTENDANCE_EPISODE_MISMATCH` | `CHECK_OUT` chọn `entry_id` khác với `entry_id` của lượt `CHECK_IN` đang mở |
| `409` | `PT409` | `WORKER_ATTENDANCE_SHIFT_PROJECT_MISMATCH` | `CHECK_OUT` ghép vào `CHECK_IN` có `project_id` khác với `direct_entries.project_id` hiện tại (HR chuyển dự án trên cùng hồ sơ giữa ca -> đưa vào đối soát `PROJECT_CHANGED_MID_SHIFT`) |
| `409` | `PT409` | `WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS` | Bấm `CHECK_IN` khi vẫn đang có ca mở trong cửa sổ `<= H_max` |
| `409` | `PT409` | `WORKER_ATTENDANCE_NO_OPEN_SHIFT` | Bấm `CHECK_OUT` khi không có ca `CHECK_IN` mở |
| `409` | `PT409` | `WORKER_ATTENDANCE_SHIFT_ALREADY_CLOSED` | Ca `CHECK_IN` mục tiêu đã có lượt `CHECK_OUT` ghép cặp |
| `409` | `PT409` | `WORKER_ATTENDANCE_SHIFT_ALREADY_AUTO_CLOSED` | Ca `CHECK_IN` mục tiêu đã bị tự đóng bởi lượt `CHECK_IN` sau (`auto_closed_prior_checkin_id`) |
| `409` | `PT409` | `WORKER_ATTENDANCE_SHIFT_PAIR_WINDOW_EXCEEDED` | Gửi `CHECK_OUT` ghép vào ca đã quá hạn `> H_max` |
| `409` | `PT409` | `WORKER_ATTENDANCE_IDEMPOTENCY_CONFLICT` | Trùng `(worker_account_id, client_request_id)` nhưng khác `request_fingerprint` |
| `409` | `PT409` | `WORKER_ATTENDANCE_INTENT_EXPIRED` | `confirm` gọi sau khi intent `RESERVED` quá hạn TTL 5 phút hoặc đã `EXPIRED` |
| `409` | `PT409` | `WORKER_ATTENDANCE_INTENT_ABORTED` | Replay/confirm trên intent đã bị chuyển sang trạng thái `'ABORTED'` |
| `409` | `PT409` | `WORKER_ATTENDANCE_INTENT_ALREADY_CONFIRMED` | Gọi `abort_intent` lên intent đã `'CONFIRMED'` |
| `409` | `PT409` | `WORKER_ATTENDANCE_REAPER_CLAIM_MISMATCH` | `complete_expired_intent` sai `claim_token` |
| `409` | `PT409` | `WORKER_ATTENDANCE_PHOTO_ALREADY_PURGED` | Thao tác `legal_hold` hoặc xem ảnh khi ảnh đã `'PURGED'` |
| `409` | `PT409` | `WORKER_ATTENDANCE_PHOTO_PURGE_IN_PROGRESS` | Ảnh đang ở trạng thái `'PURGE_CLAIMED'` |
| `409` | `PT409` | `WORKER_ATTENDANCE_PHOTO_PURGE_CLAIM_MISMATCH` | `complete_photo_purge` sai `claim_token` hoặc sai trạng thái |
| `422` | `22023` | `WORKER_ATTENDANCE_OUT_OF_RADIUS` | Khoảng cách Haversine không làm tròn `> 200.0 m` |
| `422` | `22023` | `WORKER_ATTENDANCE_GPS_INVALID` | Tọa độ/accuracy/timestamp null, `NaN`, `Infinity`, hoặc ngoài miền `[-90,90]` / `[-180,180]` |
| `422` | `22023` | `WORKER_ATTENDANCE_GPS_ACCURACY_TOO_POOR` | `accuracy_meters` vượt ngưỡng (`> 50 m` hoặc `> 80 m` nhà xưởng) |
| `422` | `22023` | `WORKER_ATTENDANCE_GPS_STALE` | Tọa độ GPS quá cũ (`server_now - gps_captured_at > 60 s`) |
| `422` | `22023` | `WORKER_ATTENDANCE_GPS_FUTURE_TIMESTAMP` | `gps_captured_at > server_now + 30 s` |
| `400` | `22023` | `WORKER_ATTENDANCE_PHOTO_METADATA_INVALID` | Khi `photo_required = true` nhưng thiếu hoặc sai `storage_bucket`, `photo_storage_key`, `photo_sha256`, `photo_size_bytes`, `photo_mime_type` |
| `400` / `409` | `22023` | `WORKER_ATTENDANCE_PHOTO_UPLOAD_REQUIRED` | Gọi `confirm_intent` khi `photo_required = true` nhưng `p_photo_uploaded = false` (hoặc API kiểm tra `HeadObject` S3 chưa có file/sai SHA-256) |
| `400` | `22023` | `WORKER_ATTENDANCE_IDEMPOTENCY_INVALID` / `PUNCH_TYPE_INVALID` / `INVALID_PAIRING` / `INVALID_SHIFT_WINDOW` / `RANGE_INVALID` / `PAGINATION_INVALID` / `LEGAL_HOLD_REASON_REQUIRED` | Đầu vào hợp lệ cấu trúc kém (UUID null, fingerprint không đủ 64 hex, `punch_type` sai, `from > to`, thiếu lý do legal hold) |
| `503` | *(API)* | `WORKER_ATTENDANCE_STORAGE_UNAVAILABLE` | S3 bucket riêng tư lỗi kết nối, chưa cấu hình, hoặc lỗi dọc đường DB/Storage |

### 7.3. Danh sách ca UAT (Web, Mobile, HR/QLDA)

- **Nhóm UAT 1 — Web Portal (NLĐ):**
  1. **W-01:** NLĐ có 1 episode `ON` + dự án đã xác nhận tọa độ -> mở `/worker/attendance`, thấy nút `Vào ca` và khoảng cách hiện tại.
  2. **W-02:** NLĐ có 2 episode `ON` ở 2 dự án khác nhau -> bắt buộc chọn dự án trước khi chấm (`409 WORKER_ATTENDANCE_EPISODE_SELECTION_REQUIRED` nếu bỏ trống).
  3. **W-03:** NLĐ chưa tới `first_work_date`, hoặc vừa chuyển `OFF`, hoặc dự án chưa xác nhận tọa độ -> hiển thị lý do rõ ràng, khóa nút chấm công.
  4. **W-04:** Đứng ở `199.90 m` / `200.00 m` -> Vào ca thành công; đứng ở `200.10 m` -> báo lỗi ngoài bán kính `200 m` (`422`).
  5. **W-05:** Bật chặn/từ chối GPS hoặc GPS cũ `> 60 s` / `accuracy > ngưỡng` -> hiện thông báo hướng dẫn bật lại vị trí chính xác cao.
  6. **W-06:** Bấm đúp nút `Vào ca` hoặc rớt mạng sau bước `confirm` rồi bấm thử lại -> chỉ tạo **1** sự kiện duy nhất (`REPLAY_CONFIRMED`), không đúp ca.
- **Nhóm UAT 2 — Mobile App (Android & iOS):**
  1. **M-01:** Luồng `Reserve -> Put ảnh lên S3 -> Confirm` qua 4G thực tế tại cổng KCN (ảnh chụp trực tiếp từ camera, nén JPEG `<= 10 MB`, kiểm tra `photo_sha256` khớp).
  2. **M-02:** Thoát app / rớt mạng ngay sau bước `S3 PUT` trước `Confirm`, mở lại app retry cùng `intent_id` + `client_request_id` trong 5 phút -> confirm thành công; nếu quá 5 phút -> nhận `409 WORKER_ATTENDANCE_INTENT_EXPIRED` và cho chụp lại.
  3. **M-03:** Ca đêm `20:00` hôm nay -> `08:00` sáng hôm sau -> app hiển thị `Ca đang mở từ 20:00 hôm qua`, bấm `Ra ca` ghép đúng về ngày công hôm qua (`shift_business_date`).
  4. **M-04:** Quên `Ra ca` quá `H_max` (16h) -> app báo ca trước thiếu lượt Ra (`MISSING_CHECKOUT`) và cho bấm `Vào ca` mới bình thường.
  5. **M-05:** Không cho chọn ảnh có sẵn từ thư viện (chỉ chụp live camera) và không dùng GPS giả lập/cache cũ.
- **Nhóm UAT 3 — HR & QLDA (Đối soát):**
  1. **H-01:** HR (`entry_admin` @ `ALL`, `actor_scope = 'HR_ALL'`) lọc theo khoảng ngày và bất kỳ dự án nào -> xem được toàn bộ ca (`COMPLETED`, `OPEN`, `MISSING_CHECKOUT`) cùng `summary` tổng hợp.
  2. **H-02:** QLDA (`actor_scope = 'PROJECT_MANAGER'`) chỉ xem được dự án mình được phân công; cố truyền `project_id` của dự án khác vào API `/reconciliation` hoặc gọi `/photos/:photoId/preview` của dự án khác -> bị chặn `403 WORKER_ATTENDANCE_ACCESS_DENIED`.
  3. **H-03:** Mở xem ảnh qua `/api/worker-attendance/photos/:photoId/preview` (dùng `checkin_photo_id` / `checkout_photo_id`) -> ảnh hiển thị bình thường trong hạn 60 ngày (`ACTIVE`), không lộ link S3 công khai; ảnh đã `PURGED` hiển thị trạng thái đã xóa theo chính sách 60 ngày nhưng **dữ liệu giờ & khoảng cách vẫn giữ nguyên**.
  4. **H-04:** Thử gọi trực tiếp PostgREST tới bảng `worker_attendance_events` hoặc `worker_attendance_photos` bằng token client (`anon` / `authenticated`) -> bị chặn hoàn toàn (`42501` / RLS).

---

## 8. Phác thảo đối soát HR & QLDA (chưa tính lương vòng này)

Vòng Đợt 2 chỉ xây dựng màn hình và API **đối soát sự kiện chấm công**, chưa tính công quy đổi hay bảng lương.

### 8.1. Phân tách phạm vi dữ liệu
- **HR toàn hệ thống (`actor_scope = 'HR_ALL'`):** Kiểm tra chính xác bằng hàm `public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)` -> xem được mọi dự án và có quyền gọi `worker_attendance_set_photo_legal_hold`.
- **Quản lý dự án (`actor_scope = 'PROJECT_MANAGER'`):** Kiểm tra bằng hàm có sẵn `public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, project_id)` (từ `supabase/migrations/20261108140000_t1a_hotfix_worker_detail_and_salary_advance_access.sql`) và `public.direct_entry_actor_has_project_assignment(p_app_user_id)` -> chỉ xem đúng các dự án đang được giao quản lý; lọc sai dự án trả `403 WORKER_ATTENDANCE_ACCESS_DENIED`.
- Tài khoản nội bộ khác (ví dụ uploader, CTV, vendor, worker) -> từ chối `403 WORKER_ATTENDANCE_ACCESS_DENIED`.

### 8.2. Ma trận trạng thái đối soát
Mỗi dòng đối soát trong `worker_attendance_reconciliation_list` đại diện cho một lượt `CHECK_IN` gốc và lượt `CHECK_OUT` ghép cặp (nếu có):
- **Trạng thái ca (`shift_status`):**
  - `'COMPLETED'`: Đã có đủ cặp `CHECK_IN` và `CHECK_OUT` hợp lệ (`paired_checkin_id = checkin.event_id`); trường `checkin_at` và `checkout_at` được trả về để UI hiển thị thời lượng tham khảo (không lưu cột tính công/tính lương).
  - `'PROJECT_CHANGED_MID_SHIFT'`: Có `CHECK_IN` mở tại dự án A (`ci.project_id`), sau đó HR sửa `direct_entries.project_id` sang dự án B (`current_entry_project_id`), chưa có `CHECK_OUT` (`project_changed_mid_shift = true`, `needs_reconciliation = true`). Hệ thống chặn `CHECK_OUT` tại B (`WORKER_ATTENDANCE_SHIFT_PROJECT_MISMATCH`) và đưa ca vào đối soát cho HR & QLDA dự án A.
  - `'OPEN'`: Có `CHECK_IN`, chưa đổi dự án, chưa có `CHECK_OUT`, và thời gian trôi qua `<= H_max` (ca đang diễn ra, bao gồm ca đêm qua nửa đêm).
  - `'MISSING_CHECKOUT'`: Có `CHECK_IN`, chưa đổi dự án, chưa có `CHECK_OUT`, và đã quá hạn `> H_max` hoặc đã bị đóng tự động bởi lượt `CHECK_IN` tiếp theo (`auto_closed = true`, `auto_closed_by_checkin_id`).
- **Trạng thái ảnh bằng chứng (`checkin_photo_status` / `checkout_photo_status`, đi kèm `checkin_photo_id` / `checkout_photo_id`):**
  - `'ACTIVE'`: Có ảnh, còn trong hạn 60 ngày, cho phép bấm xem qua `/api/worker-attendance/photos/:photoId/preview`.
  - `'LEGAL_HOLD'`: Ảnh đang được gắn cờ giữ bảo lưu tranh chấp (nếu Owner chọn Phương án B).
  - `'PURGED'`: Ảnh đã hết hạn 60 ngày và bị xóa khỏi S3, chỉ hiển thị trạng thái đã xóa.
  - `null` (khi không có bản ghi `worker_attendance_photos`, ví dụ ca chạy ở chế độ `photo_required = false` hoặc lượt `CHECK_OUT` chưa phát sinh).

---

## 9. Bảng Đạt / Cần chốt

### 9.1. Đánh giá sẵn sàng kiến trúc & kết quả diễn tập PG18 thực tế

Kiểm chứng chạy thực tế trên nhánh tích hợp `feat/worker-attendance-dot2` với `node --conditions=react-server --test scripts/worker-attendance-dot2-db.test.mjs` và `src/lib/worker-attendance/worker-attendance-service.test.mjs`:
- **Base & Migration Stack:** Stacked trực tiếp trên PR #66 **`acc68499942f928026d7d8edd8b809df7eb5bba0`** (`20261201110000_worker_account_provisioning_authz.sql` `4e3756c5a0f1be34ec422d795eb7ba27e43c436890df3142ff4cc150565cd84f`, `20261201120000_worker_portal_phase1_accounts_and_links.sql` `1881fb5601821e396bf0192cfa0a5ad150cbd3af31adb699be71cd7ea7534ff9`) + `supabase/migrations/20261201130000_worker_attendance_dot2.sql` (`sha256: 63426793576d38efcbf22753ac0bdcb380dae836e45e1f29090c95a2dd643ebe`).
- **Kết quả chạy test tích hợp PG18:** **8/8 suites passed, 0 failed, 0 cancelled, 0 skipped** (`18027.0756 ms`, runner `18514.5596 ms`) + unit/service tests **4/4 passed** (`worker-attendance-service.test.mjs`).
- **Khoảng cách PG Haversine thực đo (không làm tròn):**
  - Điểm trong biên (`~199.9 m`): `199.89999999983786 m` -> **Đạt**.
  - Điểm đúng biên (`200.0 m`): `199.99999999995939 m` -> **Đạt**.
  - Điểm ngoài biên (`~200.1 m`): `200.10000000111546 m` -> **Chặn** (`WORKER_ATTENDANCE_OUT_OF_RADIUS`).

| Hạng mục | Trạng thái | Môi trường Storage | Ghi chú & Bằng chứng |
| :--- | :---: | :---: | :--- |
| Tách biệt hoàn toàn khỏi `attendance_checkins` (nhân viên nội bộ) | **Đạt** | PG18 | Suite 4 xác nhận `attendance_checkins` có `0` bản ghi NLĐ; bảng `worker_attendance_events` bất biến (`55000`) |
| Trạng thái theo ngày hiệu lực, bỏ superseded & `voided_at` | **Đạt** | PG18 | Suite 1: `OFF` hiệu lực tương lai vẫn cho chấm hôm nay và chặn khi hiệu lực hôm nay; sự kiện `OFF` bị thay thế không chặn; hồ sơ `voided_at` tự thu hồi link T1A & fail-closed |
| Tích hợp T1A PR #66 (`acc68499`), bỏ `p_cccd_confirmed`, reset `begin -> finalize` & Race khóa tài khoản | **Đạt** | PG18 + **S3 giả lập** | Suite 6a–6e: `provision_begin` 6 tham số, `password_reset_begin -> finalize` (6b) và cả hai ca đồng thời chờ lock `intents FOR UPDATE` (6d) / `worker_accounts FOR UPDATE` -> `FOR SHARE` (6e) đều chặn `42501 WORKER_PORTAL_FORBIDDEN`, ghi **`0`** lượt chấm công |
| Dọn bản sao `active/` khi `CopyObject` xong nhưng tài khoản bị khóa hoặc crash trước khi ghi DB | **Đạt** | PG18 + **S3 giả lập** | **Suite 7a:** khóa tài khoản ngay sau `CopyObject` -> `confirm_intent` trả `42501` -> `inspect_intent_commit_state` -> xóa `active/` (`0` dòng DB); crash trước khi ghi DB -> reaper chuyển nguyên tử `RESERVED -> EXPIRED`, xóa sạch cả `active/` và `staging/` (`0` dòng DB) |
| Bảo toàn ảnh `active/` khi DB đã ghi nhưng mất phản hồi & replay khi thử lại | **Đạt** | PG18 + **S3 giả lập** | **Suite 7b:** DB commit `CONFIRMED` -> mất phản hồi (và cả biến thể `inspect` lỗi tạm) -> **0 lần xóa `active/`** (`503 WORKER_ATTENDANCE_COMMIT_INDETERMINATE`); thử lại kể cả khi `staging/` đã mất trả về đúng `REPLAY_CONFIRMED` cùng `event_id`, `photo_id`, `recorded_at`, `1` dòng DB và ảnh JPEG nguyên vẹn trong `active/` |
| Dọn ảnh hoàn tất **sau lần quét cuối** (`staging/` TTL 1 ngày -> promote `active/`) & Purge 60d vs `LEGAL_HOLD` | **Đạt (Mô phỏng)** | PG18 + **S3 giả lập** | Suite 4: PUT mở `t+4m55s` -> reaper chốt `reaped_at` -> PUT xong `t+12m30s` -> rule `<env>/staging/` `Days = 1` xóa sạch; purge 60d giữ `LEGAL_HOLD` và `events` bất biến |
| GPS Haversine 200 m không làm tròn & Ca đêm / Quên Ra > 16h / Khóa dự án khi `CHECK_OUT` | **Đạt** | PG18 + **S3 giả lập** | Suite 2–3: Haversine chính xác double precision, `CHECK_OUT` qua đêm giữ `shift_business_date` hôm trước, `>16h` tự đóng qua `auto_closed_prior_checkin_id`, chặn chuyển dự án giữa ca |
| Phân quyền HR vs QLDA & RLS `service_role` only | **Đạt** | PG18 | Suite 5: `HR_ALL` vs `PROJECT_MANAGER`, `anon`/`authenticated` chặn `42501` trên mọi RPC & 3 bảng `worker_attendance_*`; internal fns chặn cả `service_role` |
| Thử nghiệm trực tiếp trên bucket preview riêng thật (`hrp-worker-attendance-preview`): upload chậm + quy tắc 1 ngày / 60 ngày | **Chưa thử (`0` ca)** | **Bucket riêng thật** | Bắt buộc thực hiện trước khi thí điểm ngay sau khi Owner/T0 cấp bucket preview riêng và chốt 5 đầu vào |

### 9.2. Năm đầu vào Owner cần chốt trước khi triển khai Đợt 2

| # | Đầu vào cần Owner chốt | Các lựa chọn | Khuyến nghị kỹ thuật |
| :---: | :--- | :--- | :--- |
| **1** | **Dự án thí điểm Đợt 2** | Chọn 1–2 dự án thực tế đang `active = true` | Chọn dự án có đội ngũ QLDA phối hợp trực tiếp; **T0 phải đo 3 điểm tại KCN** và xác nhận `location_confirmed_at` trước khi bật |
| **2** | **Chính sách ảnh chấm công** | Bắt buộc (`photo_required = true`) hay Tùy chọn (`false` / theo loại ca) | Khuyến nghị **Bắt buộc (`true`)** ở giai đoạn thí điểm để kiểm chứng tải S3, luồng camera Web/Mobile và đối soát |
| **3** | **Ngưỡng GPS thực địa** | `accuracy_meters`: `50 m` hay `80 m`; `gps_age`: `60 s` | Mặc định **`50 m`** (cổng ngoài trời), mở cấu hình **`80 m`** cho dự án nhà xưởng mái tôn; giữ **`gps_age <= 60 s`** |
| **4** | **Giới hạn ghép ca (`H_max`)** | `16h` vs `18h` vs `20h` | Khuyến nghị **`16h`** (bao phủ ca 8h–12h + tăng ca, tránh kẹt ca hôm sau nếu NLĐ quên bấm Ra) |
| **5** | **Bucket riêng & Chính sách ảnh tranh chấp (`LEGAL_HOLD`)** | Bucket `hrp-worker-attendance-*` + **Phương án A** (xóa cứng toàn bộ sau 60 ngày) hay **Phương án B** (giữ `LEGAL_HOLD` vượt 60 ngày qua DB Reaper / prefix `legal-hold/`) | Bắt buộc tách bucket riêng; nếu chưa có quy trình pháp lý lưu giữ dài hạn thì chọn **Phương án A** (đơn giản, an toàn dữ liệu cá nhân), nếu cần lưu khiếu nại thì chọn **Phương án B2** (tách prefix `legal-hold/`) |
