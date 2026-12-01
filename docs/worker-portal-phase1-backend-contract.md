# Worker Portal Phase 1 — Backend API & AuthZ Contract (T1B / T1C)

Phạm vi: Phase 1 Backend cho **Cổng Người lao động (Worker Portal)**, gồm:
- **T1B**: Cấp tài khoản NLĐ từ hồ sơ Direct Entry (`direct_entries`), đối soát liên kết episode, và quản trị tài khoản NLĐ (khóa/mở khóa, đặt lại mật khẩu, hiệu chỉnh CCCD giữ nguyên lịch sử `VERIFIED`).
- **T1C**: Phiên đăng nhập NLĐ (`login_mode: "worker"` bằng CCCD 12 số + mật khẩu), `resolveWorkerPortalSession`, hồ sơ tài khoản, và danh sách/chi tiết các episode đã xác minh (`VERIFIED`).
- **Thống nhất quyền cấp tài khoản ngoài**: Ghép cặp `worker_account_provision` + `vendor_account_provision` trong Nhóm quyền hoặc cấp trực tiếp trên tài khoản nội bộ (`DIRECT_ACCOUNT_GRANT` @ `ALL`).

> **Bảo mật bắt buộc:**
> - Toàn bộ endpoint cổng NLĐ (`/api/direct-entry/entries/[entryId]/worker-account*`, `/api/admin/worker-accounts/*`, `/api/worker/*`), `resolveWorkerPortalSession` và `POST /api/auth/login` với `login_mode: "worker"` đều gate bởi **`WORKER_PORTAL_ENABLED === "true"`** (các endpoint cổng NLĐ và `resolveWorkerPortalSession` trả `404 NOT_FOUND`, đăng nhập NLĐ trả `403 WORKER_PORTAL_DISABLED`; đăng nhập HRP và Vendor/CTV không bị ảnh hưởng khi tắt cờ này).
> - Mọi response đều gắn `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
> - CCCD 12 số được xử lý **thuần chuỗi ASCII** (`/^[0-9]{12}$/`), bảo toàn số `0` đầu; không bao giờ log/trả CCCD đầy đủ, `internal_login_code` (`nld_<32hex>`), mật khẩu khởi tạo (`hrp12345`), hay mật khẩu reset trong HTTP response hoặc console logs.

---

## 1. Bảng Endpoint T1B, Admin & T1C

### 1.1 Operator / Direct Entry (T1B — Cấm `worker_account` & `partner_account`)

| Method | Path | Quyền (SQL Authority) | Mục đích |
|---|---|---|---|
| `GET` | `/api/direct-entry/entries/[entryId]/worker-account` | Actor đọc được `entryId` hoặc có `worker_account_provision` / `vendor_account_provision` | Trả trạng thái tài khoản NLĐ theo hồ sơ (`NOT_CREATED`, `ALREADY_CREATED`, `NEEDS_RECONCILIATION`), lý do đối soát, link hiện tại |
| `POST` | `/api/direct-entry/entries/[entryId]/worker-account/provision` | `worker_account_provision` hoặc `vendor_account_provision` (`ALL`) | Cấp mới tài khoản NLĐ (hoặc gắn link `VERIFIED` nếu CCCD đã có tài khoản `ACTIVE`) |
| `POST` | `/api/direct-entry/entries/[entryId]/worker-account/reconcile` | `worker_account_provision` hoặc `vendor_account_provision` (`ALL`) | Đối soát link (`VERIFY_LINK` / `REVOKE_LINK`) theo `expected_entry_version` |

### 1.2 Full Admin Quản trị Tài khoản NLĐ (Cấm `worker_account` & `partner_account`)

| Method | Path | Quyền (SQL Authority) | Mục đích |
|---|---|---|---|
| `POST` | `/api/admin/worker-accounts/[workerAccountId]/lock` | Full Admin (`entry_admin` + `recruiter_master_manage` + `team_master_manage` @ `ALL`) | Khóa tài khoản (`LOCKED`), `enabled = false`, nâng `session_revoked_before` |
| `POST` | `/api/admin/worker-accounts/[workerAccountId]/unlock` | Full Admin | Mở khóa tài khoản (`ACTIVE`), `enabled = true` |
| `POST` | `/api/admin/worker-accounts/[workerAccountId]/reset-password` | Full Admin | Quy trình 2 bước (`begin` -> Supabase Auth `resetAuthPassword` với dấu provenance `worker_password_reset_token` -> `finalize`), chỉ nâng `session_revoked_before` khi `APPLIED`; nếu Auth mất phản hồi (`INDETERMINATE`), khóa tài khoản khỏi mọi yêu cầu reset mới (kể cả khác `idempotency_key`) cho đến khi đối soát provenance Auth (`INDETERMINATE -> APPLIED | FAILED`); replay cùng `idempotency_key` trả `{ ok: true, replayed: true, reset }` mà không gọi lại Auth |
| `POST` | `/api/admin/worker-accounts/[workerAccountId]/correct-cccd` | Full Admin | Hiệu chỉnh CCCD chuẩn 12 số (bảo toàn số `0` đầu) và giữ nguyên toàn bộ các episode đã `VERIFIED` |

### 1.3 Worker Self-Service Portal (T1C — Chỉ `actor.worker_account`; từ chối HRP / Vendor / CTV với `403 WORKER_FORBIDDEN`)

| Method | Path | Quyền | Mục đích |
|---|---|---|---|
| `GET` | `/api/worker/profile` | `resolveWorkerPortalSession` (`ACTIVE` worker session) | Lấy thông tin tài khoản NLĐ hiện tại (CCCD masked) |
| `GET` | `/api/worker/episodes?page=1&page_size=25` | `resolveWorkerPortalSession` (`ACTIVE` worker session) | Danh sách phân trang các episode thuộc submission `state = 'SUBMITTED'`, có `link_state = 'VERIFIED'`, `deleted_at IS NULL`, `voided_at IS NULL`; `employment_status` tính theo `effective_date <= today_vn` |
| `GET` | `/api/worker/episodes/[entryId]` | `resolveWorkerPortalSession` (`ACTIVE` worker session) | Chi tiết 1 episode thuộc submission `state = 'SUBMITTED'` và `link_state = 'VERIFIED'` phạm vi Đợt 1 (`cccd_masked`, `phone_masked`, `address_masked`, trạng thái hiệu lực theo ngày VN và lịch sử trạng thái hiệu lực; không trả ngân hàng, chứng từ, hay lý do nghỉ) |

---

## 2. DTO & Request/Response Payloads

### 2.1 `GET /api/direct-entry/entries/[entryId]/worker-account`
Trả `{ ok: true, status: WorkerEntryAccountStatusDto }`:
- `entry_id`: UUID
- `entry_version`: `number >= 1`
- `display_name`, `project_id`, `employee_code`: `string`
- `cccd_masked`: `"********XXXX"` hoặc `"************"`
- `cccd_last4`: `string | null`
- `cccd_valid`: `boolean`
- `ui_state`: `"NOT_CREATED" | "ALREADY_CREATED" | "NEEDS_RECONCILIATION"`
- `can_provision`: `boolean`
- `entry_linked`: `boolean`
- `reconciliation_reasons`: `string[]` (ví dụ `MISSING_CCCD`, `INVALID_CCCD`, `ENTRY_NOT_SUBMITTED`, `ENTRY_DELETED`, `ENTRY_VOIDED`, `CONFLICTING_DISPLAY_NAME`, `CONFLICTING_BIRTH_DATE`, `SAME_PROJECT_ACTIVE_DUPLICATE`, `LINK_NEEDS_RECONCILIATION`)
- `existing_account`: `null | WorkerAccountSummaryDto`
- `links`: `WorkerEntryLinkSummaryDto[]`

### 2.2 `POST /api/direct-entry/entries/[entryId]/worker-account/provision`
Người thao tác tự đối chiếu CCCD trên ảnh đính kèm (nếu có) hoặc bản gốc ngoài BI trước khi bấm **Tạo tài khoản NLĐ**. Request JSON (exact allowlist, không còn trường `cccd_confirmed`):
- `expected_entry_version`: `number` (`>= 1`, bắt buộc — chống race đổi hồ sơ)
- `reason?`: `string | null` (tối đa 4000 ký tự)
- `idempotency_key`: `string` (1..128 ký tự; khớp header `Idempotency-Key` nếu có)

Response `200`:
`{ ok: true, provision: { mode: "PROVISION_AUTH" | "ALREADY_ACTIVE", worker_account_id, app_user_id, entry_id, link_id, cccd_masked, cccd_last4, display_name, account_state, must_change_password, activated_at, resumed } }`

### 2.3 `POST /api/direct-entry/entries/[entryId]/worker-account/reconcile`
Request JSON:
- `action`: `"VERIFY_LINK" | "REVOKE_LINK"`
- `expected_entry_version`: `number` (`>= 1`)
- `cccd_confirmed?`: `boolean` (bắt buộc `true` khi `action === "VERIFY_LINK"`)
- `worker_account_id?`: `string | null` (UUID)
- `reason?`: `string | null`
- `idempotency_key`: `string`

Response `200`:
`{ ok: true, reconciliation: { ok: true, action, entry_id, worker_account_id, link_id, link_state, verified_entry_version | revoked_at, cccd_masked } }`

### 2.4 Admin Actions (`/api/admin/worker-accounts/[workerAccountId]/*`)
- `lock` / `unlock`: `{ reason?: string | null, idempotency_key: string }` -> `200 { ok: true, account: { ok: true, worker_account_id, app_user_id, cccd_masked, cccd_last4, account_state, enabled, locked_at, lock_reason, session_revoked_before, version } }`
- `reset-password`: `{ new_password, new_password_confirm, reason?, idempotency_key }` (hoặc `password`/`password_confirm`, tối thiểu 8 ký tự / tối đa 1024 byte) -> `200 { ok: true, reset: { worker_account_id, app_user_id, cccd_masked, cccd_last4, account_state, session_revoked_before, version } }` (hoặc `{ ok: true, replayed: true, reset }` khi replay idempotent mà không gọi lại Auth)
- `correct-cccd`: `{ new_cccd: string, reason?, idempotency_key }` (chuẩn hóa 12 chữ số ASCII, bảo toàn `0` đầu) -> `200 { ok: true, correction: { ok: true, worker_account_id, cccd_masked, cccd_last4, previous_cccd_masked, preserved_verified_link_count, version } }`

---

## 3. Mã lỗi chuẩn & HTTP Status

| Code | HTTP Status | Ý nghĩa |
|---|---|---|
| `UNAUTHENTICATED` | `401` | Chưa đăng nhập hoặc phiên NLĐ đã bị thu hồi (`session_revoked_before`) / hết hạn |
| `ACTOR_DISABLED` | `403` | Tài khoản NLĐ đang `LOCKED` hoặc bị vô hiệu hóa (`enabled = false`) |
| `WORKER_FORBIDDEN` | `403` | Phiên không phải NLĐ gọi endpoint `/api/worker/*`, hoặc NLĐ gọi endpoint HRP/Admin/Vendor |
| `WORKER_PORTAL_DISABLED` | `403` | `POST /api/auth/login` với `login_mode: "worker"` khi `WORKER_PORTAL_ENABLED !== "true"` |
| `PARTNER_FORBIDDEN` | `403` | Tài khoản Vendor/CTV gọi endpoint nội bộ/T1B/Admin NLĐ |
| `DIRECT_ENTRY_FORBIDDEN` | `403` | Tài khoản nội bộ thiếu quyền trên entry hoặc thiếu capability `worker_account_provision` / Full Admin |
| `CSRF_REJECTED` | `403` | Origin/Sec-Fetch-Site không cùng nguồn trên mutation `POST` |
| `CLIENT_AUTHORITY_FIELD_FORBIDDEN` | `400` | Header hoặc body/query chứa trường authority giả mạo (`x-worker-account-id`, `app_user_id`, `account_state`, ...) |
| `IDEMPOTENCY_KEY_MISMATCH` | `400` | Header `Idempotency-Key` khác `body.idempotency_key` |
| `WORKER_CCCD_INVALID` | `400` | CCCD sau chuẩn hóa không đúng 12 chữ số ASCII |
| `WORKER_CCCD_CONFIRMATION_REQUIRED` | `400` | Chưa tick xác nhận đối chiếu CCCD (`cccd_confirmed !== true` khi gọi `reconcile` `VERIFY_LINK`) |
| `WORKER_PASSWORD_INVALID` | `400` | Mật khẩu reset không khớp hoặc sai độ dài hợp lệ |
| `WORKER_INVALID` | `400` | Tham số UUID, phân trang, content-type hoặc schema body không hợp lệ |
| `WORKER_ACCOUNT_NOT_FOUND` | `404` | Không tìm thấy tài khoản NLĐ |
| `WORKER_EPISODE_NOT_FOUND` | `404` | Episode không tồn tại hoặc chưa có link `VERIFIED` thuộc về NLĐ hiện tại |
| `NOT_FOUND` | `404` | Feature flag tắt hoặc `entry_id`/`link_id` không tồn tại |
| `WORKER_PROFILE_CHANGED` | `409` | `expected_entry_version` cũ hơn phiên bản hiện tại (kèm `current_version`) |
| `WORKER_RECONCILIATION_REQUIRED` | `409` | Hồ sơ chưa nộp (`ENTRY_NOT_SUBMITTED`), có xung đột đối soát hoặc đã xóa/void (kèm `reasons`) |
| `WORKER_ACCOUNT_LOCKED` | `409` | Tài khoản NLĐ khớp CCCD đang ở trạng thái `LOCKED` |
| `WORKER_ACCOUNT_ALREADY_PROVISIONED` | `409` | Entry đã có link `VERIFIED` sang tài khoản NLĐ |
| `WORKER_AUTH_CONFLICT` | `409` | Xung đột Auth/CCCD/Idempotency |
| `WORKER_PROVISION_INDETERMINATE` | `409` | Trạng thái Auth/intent không xác định (kể cả khóa reset mật khẩu đang `INDETERMINATE`), cần kiểm tra/đối soát trước khi thử lại |
| `WORKER_UNAVAILABLE` | `503` | Dịch vụ DB/Auth tạm thời gián đoạn |

---

## 4. 4 JSON Fixtures T1B (`WORKER_PORTAL_T1B_FIXTURES`)

### 4.1 `NOT_CREATED` (Chưa có tài khoản)

```json
{
  "ok": true,
  "status": {
    "entry_id": "10000000-0000-4000-8000-000000000101",
    "entry_version": 2,
    "display_name": "Nguyễn Văn An",
    "project_id": "PRJ_ALPHA",
    "employee_code": "hrp-2026-000101",
    "cccd_masked": "********0123",
    "cccd_last4": "0123",
    "cccd_valid": true,
    "ui_state": "NOT_CREATED",
    "can_provision": true,
    "entry_linked": false,
    "reconciliation_reasons": [],
    "existing_account": null,
    "links": []
  }
}
```

### 4.2 `ALREADY_CREATED` (Đã có tài khoản)

```json
{
  "ok": true,
  "status": {
    "entry_id": "10000000-0000-4000-8000-000000000102",
    "entry_version": 2,
    "display_name": "Trần Thị Bình",
    "project_id": "PRJ_ALPHA",
    "employee_code": "hrp-2026-000102",
    "cccd_masked": "********0456",
    "cccd_last4": "0456",
    "cccd_valid": true,
    "ui_state": "ALREADY_CREATED",
    "can_provision": true,
    "entry_linked": true,
    "reconciliation_reasons": [],
    "existing_account": {
      "worker_account_id": "20000000-0000-4000-8000-000000000202",
      "app_user_id": "30000000-0000-4000-8000-000000000302",
      "display_name": "Trần Thị Bình",
      "cccd_masked": "********0456",
      "cccd_last4": "0456",
      "account_state": "ACTIVE",
      "must_change_password": false,
      "activated_at": "2026-12-01T08:00:00.000Z",
      "password_changed_at": null,
      "locked_at": null,
      "lock_reason": null,
      "version": 1,
      "verified_episode_count": 1
    },
    "links": [
      {
        "link_id": "40000000-0000-4000-8000-000000000402",
        "worker_account_id": "20000000-0000-4000-8000-000000000202",
        "link_state": "VERIFIED",
        "verified_entry_version": 2,
        "verified_at": "2026-12-01T08:00:00.000Z",
        "revoked_at": null,
        "revocation_reason": null,
        "reconciliation_reason": null
      }
    ]
  }
}
```

### 4.3 `NEEDS_RECONCILIATION` (Cần đối soát)

```json
{
  "ok": true,
  "status": {
    "entry_id": "10000000-0000-4000-8000-000000000103",
    "entry_version": 4,
    "display_name": "Lê Minh Châu",
    "project_id": "PRJ_BETA",
    "employee_code": "hrp-2026-000103",
    "cccd_masked": "********0789",
    "cccd_last4": "0789",
    "cccd_valid": true,
    "ui_state": "NEEDS_RECONCILIATION",
    "can_provision": true,
    "entry_linked": false,
    "reconciliation_reasons": ["CONFLICTING_DISPLAY_NAME"],
    "existing_account": {
      "worker_account_id": "20000000-0000-4000-8000-000000000203",
      "app_user_id": "30000000-0000-4000-8000-000000000303",
      "display_name": "Lê Minh C.",
      "cccd_masked": "********0789",
      "cccd_last4": "0789",
      "account_state": "ACTIVE",
      "must_change_password": false,
      "activated_at": "2026-11-20T09:00:00.000Z",
      "password_changed_at": "2026-11-21T10:00:00.000Z",
      "locked_at": null,
      "lock_reason": null,
      "version": 2,
      "verified_episode_count": 1
    },
    "links": []
  }
}
```

### 4.4 `PROFILE_CHANGED` (HTTP `409` khi version hồ sơ vừa thay đổi)

```json
{
  "ok": false,
  "code": "WORKER_PROFILE_CHANGED",
  "current_version": 5
}
```

---

## 5. Hợp đồng T1C: Session & Verified Episodes

1. **Đăng nhập (`POST /api/auth/login` với `login_mode: "worker"`)**:
   - Client gửi `email` (chính là chuỗi CCCD 12 số), `password`, `login_mode: "worker"`.
   - Khi `WORKER_PORTAL_ENABLED !== "true"`, server chặn ngay trước khi tra cứu/Auth với `403 WORKER_PORTAL_DISABLED` (HRP và Vendor/CTV không bị ảnh hưởng).
   - Server chuẩn hóa CCCD (`/^[0-9]{12}$/`, giữ nguyên số `0` đầu), gọi `worker_account_resolve_login_identifier(cccd)` để lấy `auth_email = "${internal_login_code}@hrpartner.vn"` trong server, không bao giờ lộ email nội bộ này ra client.
   - Đổi mật khẩu tự nguyện qua `POST /api/auth/change-password` hỗ trợ `worker_account` và cấm đặt lại `"hrp12345"` / `"hrp@123"` (`422 AUTH_PASSWORD_TOO_WEAK`).
2. **Canonical Session Helper (`resolveWorkerPortalSession` trong `src/lib/worker-portal/session-context.ts`)**:
   - Đọc `WORKER_PORTAL_ENABLED`; nếu khác `"true"`, fail-closed với `404 NOT_FOUND`.
   - Đọc `getDirectEntryActor(createDirectEntryActorRepository())`, yêu cầu `verifyWorkerSession(auth_subject, session_id)` xác thực `auth.sessions.created_at >= worker_accounts.session_revoked_before`, `enabled = true`, `account_state = "ACTIVE"`.
   - Trả `{ ok: true, worker: { auth_subject, app_user_id, worker_account_id, display_name, cccd_masked, cccd_last4, account_state, activated_at, must_change_password, verified_episode_count } }` hoặc từ chối fail-closed:
     - `404 NOT_FOUND`: `WORKER_PORTAL_ENABLED` đang tắt.
     - `401 UNAUTHENTICATED`: chưa đăng nhập hoặc phiên đã bị thu hồi/hết hạn.
     - `403 ACTOR_DISABLED`: tài khoản NLĐ bị khóa (`LOCKED`) hoặc tắt.
     - `403 WORKER_FORBIDDEN`: phiên thuộc HRP, Vendor hoặc CTV.
3. **Hồ sơ & Verified Episodes (`GET /api/worker/profile`, `GET /api/worker/episodes`, `GET /api/worker/episodes/[entryId]`)**:
   - `GET /api/worker/profile` -> `200 { ok: true, profile: { worker_account_id, app_user_id, display_name, cccd_masked, cccd_last4, account_state, activated_at, must_change_password, password_changed_at, verified_episode_count, version } }`.
   - `GET /api/worker/episodes?page=1&page_size=25` -> `200 { ok: true, worker_account_id, page, page_size, total, episodes: [{ entry_id, link_id, employee_code, project_id, project_name, first_work_date, labor_type, labor_type_display, provider_type, employment_status, employment_status_effective_date, leave_date, verified_at, entry_version }] }`.
   - `GET /api/worker/episodes/[entryId]` -> `200 { ok: true, episode: { worker_account_id, entry_id, link_id, verified_at, employee_code, project_id, project_name, first_work_date, labor_type, labor_type_display, provider_type, team_name, recruiter_name, employment_status, employment_status_effective_date, leave_date, display_name, gender, date_of_birth, cccd_masked, cccd_last4, address_masked, phone_masked, entry_version, employment_status_history: [{ event_id, status, effective_date, leave_date, version, applied_at }] } }`.
   - Chỉ trả các bản ghi có `direct_entry_submissions.state = 'SUBMITTED'`, `worker_account_entry_links.link_state = 'VERIFIED'` gắn với `worker_account_id` của chính NLĐ, đồng thời `direct_entries.deleted_at IS NULL` và `voided_at IS NULL`. Trạng thái `employment_status` và `employment_status_history` lọc theo sự kiện không bị thay thế (`supersedes_event_id`) và `effective_date <= today_vn`. Không trả ngân hàng/thanh toán, tệp đính kèm, ghi chú nội bộ hay `leave_reason_text`.
   - Nếu `direct_entries` bị xóa, void, hoặc sửa CCCD khác với `verified_cccd_snapshot`, trigger `worker_account_entry_links_sync_trg` tự động thu hồi link (`REVOKED`).
   - Khi Full Admin sửa CCCD bằng `POST /api/admin/worker-accounts/[workerAccountId]/correct-cccd`, transaction đặt GUC `app.worker_cccd_owner_correction`, cập nhật đồng bộ CCCD và giữ nguyên toàn bộ các link `VERIFIED` hiện hữu.

---

## 6. So sánh quyền cấp tài khoản Vendor / Worker (Trước vs. Sau)

| Khía cạnh | Trước Phase 1 Worker Portal | Sau Phase 1 Worker Portal |
|---|---|---|
| **Capability cấp tài khoản ngoài** | Không có capability riêng; chỉ **Full Admin** (`entry_admin` + `recruiter_master_manage` + `team_master_manage`) mới được cấp tài khoản Vendor/CTV | Bổ sung cặp capability ghép đôi **`worker_account_provision`** + **`vendor_account_provision`** (`ALL` scope). Hễ cấp/thu hồi 1 trong 2 (qua nhóm quyền hoặc `DIRECT_ACCOUNT_GRANT`) thì tự động áp dụng cho cả 2 |
| **Nguồn cấp quyền** | Chỉ qua Nhóm quyền (`authz_user_group_capabilities`) | Hỗ trợ cả **Nhóm quyền** (SYSTEM_ADMIN & nhóm phòng ban không gắn team) và **cấp trực tiếp trên tài khoản nội bộ** (`DIRECT_ACCOUNT_GRANT` qua `/api/admin/access/accounts/[accountRef]/direct-capabilities`) |
| **Guard RPC cấp tài khoản Vendor / CTV** | `partner_account_provision_begin` / `finalize` gọi `direct_entry_assert_actor_app_user_admin` (chỉ Full Admin) | **`VENDOR`** cho phép `direct_entry_assert_actor_external_account_provisioner` (`vendor_account_provision` / `worker_account_provision` hoặc Full Admin); **`COLLABORATOR` (CTV)** và `direct_entry_*_collaborator*_admin` giữ nguyên **chỉ Full Admin / catalog operator** |
| **Guard cấp tài khoản NLĐ (T1B)** | Chưa có | `worker_account_provision_begin` / `finalize` / `reconcile_entry_link` dùng `direct_entry_assert_actor_external_account_provisioner` |
| **Quản trị vòng đời nhạy cảm** | Full Admin trên tài khoản nội bộ & partner | `lock`, `unlock`, `reset-password`, `correct-cccd` của NLĐ và phân quyền/direct-grant vẫn **bắt buộc Full Admin** (`direct_entry_assert_actor_app_user_admin` / `direct_entry_authz__internal_assert_full_admin`) |
| **Cách ly 4 chiều** | 3 chiều: HRP / Vendor / CTV | **4 chiều**: HRP / Vendor / CTV / Worker (`worker_accounts` bị chặn tuyệt đối ở `authz_user_group_members`, HRP APIs, Partner APIs, và ngược lại HRP/Vendor/CTV bị chặn ở `/api/worker/*`) |

---

## 7. Mở rộng Wave 1 T1B (#67 / Migration `#275`)

1. **Xuất Excel màn Người lao động (`POST /api/direct-entry/workers/export` -> `direct_entry_export_workers`)**:
   - Bổ sung cột thứ 22 **`Tài khoản đăng nhập`** (`worker_login_account_status?: "Đã có tài khoản" | "Chưa có tài khoản" | "Thiếu CCCD"`), đứng ngay sau cột `CTV`.
   - Tính theo lô trên toàn bộ tập xuất sau khi kiểm tra đúng phạm vi quyền hiện hành (`recruited` / `managed` / `team` / `all`) và quy tắc chuẩn hóa CCCD 12 số + nhận diện `worker_accounts` (`account_state IN ('ACTIVE', 'LOCKED')`).
2. **Danh sách phân trang Người lao động (`GET /api/direct-entry/workers` -> `direct_entry_list_workers_with_account_state`)**:
   - Mỗi dòng `WorkerDirectoryRow` bổ sung tối đa 3 trường `boolean`:
     - `worker_account_linked?: boolean`: `true` khi hồ sơ có liên kết `VERIFIED` tới `worker_accounts` (`ACTIVE` hoặc `LOCKED`).
     - `can_reset_worker_password?: boolean`: `true` chỉ khi người gọi là **Full Admin** và `worker_account_linked === true`.
     - `cccd_locked?: boolean`: `true` khi `worker_account_linked === true`.
   - Khi người dùng bấm **Đặt lại mật khẩu**, T1B gọi `GET /api/direct-entry/entries/[entryId]/worker-account` lấy `status.existing_account.worker_account_id` rồi gọi `POST /api/admin/worker-accounts/[workerAccountId]/reset-password` (xem mục 1.2 & mục 3 cho các mã `400/401/403/404/409/503`).
3. **Khóa sửa CCCD trên luồng sửa hồ sơ thông thường (`WORKER_CCCD_LOCKED_BY_ACCOUNT`)**:
   - `GET /api/direct-entry/entries/[entryId]` (`direct_entry_read_projection`) bổ sung `cccd_locked?: boolean` (`cccdLocked?: boolean` trong `WorkerDetailProjection`) để T1B hiển thị trường CCCD ở chế độ chỉ đọc khi `true`.
   - `POST /api/direct-entry/entries/[entryId]/privileged-edit`, `POST /api/direct-entry/change-requests`, và `POST /api/direct-entry/change-requests/[requestId]/decision` (`approve`) đều chặn thay đổi `worker_details.national_id` khi `cccd_locked === true`, trả **`409` `{ ok: false, code: "WORKER_CCCD_LOCKED_BY_ACCOUNT" }`**; các trường khác (họ tên, SĐT, địa chỉ, v.v.) vẫn sửa bình thường khi giữ nguyên CCCD.
   - Đổi CCCD của NLĐ đã gắn tài khoản chỉ thực hiện qua **`POST /api/admin/worker-accounts/[workerAccountId]/correct-cccd`** (Full Admin), cập nhật đồng bộ `worker_accounts.cccd_normalized`, `direct_entries.worker_details.national_id` và bảo toàn toàn bộ liên kết `VERIFIED`.
