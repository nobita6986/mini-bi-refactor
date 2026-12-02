# Reporting Overview API Contract (`GET /api/reporting/overview`)

Tài liệu hợp đồng Backend API cho **T0-Mobile** (`mini-bi-android` / `mini-bi-ios`).  
Toàn bộ số liệu được tổng hợp **100% trên PostgreSQL** qua RPC `public.direct_entry_reporting_overview(p_auth_subject, p_app_user_id, p_from_date, p_to_date, p_provider)` — không giới hạn 1.000 dòng (`LIMIT 1000` không tồn tại ở bất kỳ bước nào).

---

## 1. Endpoint, Authentication & Caching

- **Method & Path:** `GET /api/reporting/overview`
- **Auth:** Cookie phiên Supabase SSR của **tài khoản nội bộ HRP** (`guardApiSession()`).
  - Tự động từ chối `partner_account` và `worker_account` với `403 ACTOR_NOT_AVAILABLE`.
  - Nhất quán với các route `/api/reporting/*` hiện hữu (`/api/reporting/workforce-deep`, `/api/reporting/team-report`, `/api/reporting/detailed-matrix`, `/api/reporting/team-drill-down`): không gắn gate `DIRECT_ENTRY_API_ENABLED`.
- **Headers mọi response:**
  - `Content-Type: application/json; charset=utf-8`
  - `Cache-Control: private, no-store`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`

---

## 2. Query Parameters

Chỉ chấp nhận tối đa 3 tham số (mọi tham số lạ, trùng lặp, hoặc tham số authority như `app_user_id`, `auth_subject`, `scope`, `team_id`, `recruiter_id` đều bị từ chối với **`400 INVALID_FILTER`**):

| Param | Kiểu | Bắt buộc | Quy tắc kiểm tra |
|---|---|---|---|
| `from` | `YYYY-MM-DD` | Không* | Ngày lịch dương hợp lệ (VD: từ chối `2026-02-30`). *Phải đi cùng `to` (`from` và `to` cùng có hoặc cùng bỏ trống) và `from <= to`. |
| `to` | `YYYY-MM-DD` | Không* | Ngày lịch dương hợp lệ. *Phải đi cùng `from` và `from <= to`. |
| `provider` | Enum | Không | Mặc định `"all"`. Giá trị hợp lệ: `"all" \| "hrp_direct" \| "hrp_ctv" \| "vendor"`. |

**Ánh xạ kênh tuyển (`provider`) trên `direct_entries`:**
- `"all"`: tất cả kênh hợp lệ trong phạm vi quyền.
- `"hrp_direct"`: `provider_type = 'hrp' AND collaborator_id IS NULL`.
- `"hrp_ctv"`: `provider_type = 'hrp' AND collaborator_id IS NOT NULL`.
- `"vendor"`: `provider_type = 'vendor'`.

**Ngữ nghĩa cửa sổ ngày:**
- Khi truyền đủ `from` + `to`: `meta.is_period_filtered = true`, `meta.as_of_date = to`, `period_balance.applicable = true`.
- Khi bỏ trống cả `from` và `to` (chế độ Toàn thời gian): `meta.is_period_filtered = false`, `meta.from_date = null`, `meta.to_date = null`, `meta.as_of_date = direct_entry_authorization_date()` (ngày hiện hành `Asia/Ho_Chi_Minh`), `period_balance = { applicable: false, reason: "all_time", from_date: null, to_date: null }`.

---

## 3. HTTP Status & Mã lỗi chuẩn

| HTTP | Body | Điều kiện |
|---|---|---|
| `200` | `{ "ok": true, "data": { ... } }` | Thành công (tập rỗng hợp lệ vẫn trả `200` với bộ đếm `0`, tỷ lệ `null`, mảng `[]`). |
| `400` | `{ "ok": false, "code": "INVALID_FILTER" }` | Tham số lạ/authority, trùng key, ngày không hợp lệ, chỉ có 1 đầu `from` hoặc `to`, `from > to`, `provider` sai, hoặc SQL `22023`. |
| `401` | `{ "ok": false, "code": "UNAUTHENTICATED" }` | Chưa đăng nhập hoặc phiên hết hạn/thu hồi. |
| `403` | `{ "ok": false, "code": "ACTOR_NOT_AVAILABLE" }` | Không có actor mapping hợp lệ, `enabled = false`, `authz_managed = false`, hoặc là `partner_account` / `worker_account`. |
| `403` | `{ "ok": false, "code": "REPORTING_OVERVIEW_DENIED" }` | Tài khoản nội bộ không có bất kỳ scope nào trong `{ all, team, managed, recruited }` (SQL `42501`). |
| `503` | `{ "ok": false, "code": "REPORTING_QUERY_FAILED" }` | Lỗi RPC/DB/transport hoặc payload không qua được runtime projector (đã sanitize, không lộ raw SQL/PII). |

---

## 4. Shared Canonical Fixture (`src/lib/reporting/reporting-overview.fixture.json`)

```json
{
  "ok": true,
  "data": {
    "meta": {
      "as_of_date": "2026-11-25",
      "from_date": "2026-11-01",
      "to_date": "2026-11-25",
      "is_period_filtered": true,
      "provider": "all",
      "audience_kind": "team",
      "granted_scopes": ["team", "managed", "recruited"]
    },
    "kpi": {
      "hired_in_period_count": 20,
      "scope_counts": {
        "all": null,
        "team": 14,
        "managed": 10,
        "recruited": 8
      },
      "eligible_episode_total": 48,
      "working_count": 36,
      "waiting_count": 4,
      "left_count": 8,
      "unknown_count": 0,
      "future_episode_count": 2,
      "working_rate_pct": 75.0,
      "retention_7d": {
        "checkpoint_days": 7,
        "cohort_episode_total": 42,
        "matured_count": 35,
        "immature_count": 7,
        "retained_count": 28,
        "exited_count": 7,
        "rate_pct": 80.0
      }
    },
    "period_balance": {
      "applicable": true,
      "reason": null,
      "from_date": "2026-11-01",
      "to_date": "2026-11-25",
      "opening_as_of_date": "2026-10-31",
      "closing_as_of_date": "2026-11-25",
      "opening_eligible_total": 28,
      "new_episode_total": 20,
      "transition_inflow_total": 6,
      "transition_outflow_total": 6,
      "net_eligible_change": 20,
      "closing_eligible_total": 48,
      "by_status": {
        "on": {
          "opening_count": 22,
          "new_episode_inflow_count": 14,
          "transition_inflow_count": 3,
          "outflow_count": 3,
          "net_change": 14,
          "closing_count": 36
        },
        "unconfirmed": {
          "opening_count": 1,
          "new_episode_inflow_count": 6,
          "transition_inflow_count": 0,
          "outflow_count": 3,
          "net_change": 3,
          "closing_count": 4
        },
        "off": {
          "opening_count": 5,
          "new_episode_inflow_count": 0,
          "transition_inflow_count": 3,
          "outflow_count": 0,
          "net_change": 3,
          "closing_count": 8
        },
        "unknown": {
          "opening_count": 0,
          "new_episode_inflow_count": 0,
          "transition_inflow_count": 0,
          "outflow_count": 0,
          "net_change": 0,
          "closing_count": 0
        }
      }
    },
    "hiring_pace": {
      "total_hired": 20,
      "period_days": 25,
      "active_days_count": 4,
      "avg_daily_count": 0.8,
      "peak_daily_count": 7,
      "peak_date": "2026-11-08",
      "daily_series": [
        { "date": "2026-11-03", "count": 4 },
        { "date": "2026-11-08", "count": 7 },
        { "date": "2026-11-15", "count": 5 },
        { "date": "2026-11-21", "count": 4 }
      ]
    },
    "breakdowns": {
      "by_channel": [
        { "key": "hrp_direct", "display": "HRP Trực tiếp", "count": 10, "share_pct": 50.0 },
        { "key": "hrp_ctv", "display": "HRP CTV", "count": 6, "share_pct": 30.0 },
        { "key": "vendor", "display": "Vendor", "count": 4, "share_pct": 20.0 }
      ],
      "by_project": [
        { "project_id": "PRJ_ALPHA", "key": "prj_alpha", "display": "Dự án Alpha", "count": 12, "share_pct": 60.0 },
        { "project_id": "PRJ_BETA", "key": "prj_beta", "display": "Dự án Beta", "count": 8, "share_pct": 40.0 }
      ],
      "by_team": [
        {
          "team_id": "10000000-0000-4000-8000-000000000011",
          "key": "team_tuyen_dung_1",
          "display": "Nhóm Tuyển dụng 1",
          "active": true,
          "count": 14,
          "share_pct": 70.0
        },
        {
          "team_id": null,
          "key": "unknown",
          "display": "Chưa phân nhóm / Không xác định",
          "active": null,
          "count": 6,
          "share_pct": 30.0
        }
      ],
      "by_recruiter": [
        {
          "recruiter_id": "20000000-0000-4000-8000-000000000021",
          "key": "nguyen_van_a",
          "display": "Nguyễn Văn A",
          "count": 12,
          "share_pct": 60.0
        },
        {
          "recruiter_id": "20000000-0000-4000-8000-000000000022",
          "key": "tran_thi_b",
          "display": "Trần Thị B",
          "count": 8,
          "share_pct": 40.0
        }
      ],
      "by_employment": [
        { "key": "thời vụ", "display": "Thời vụ", "count": 14, "share_pct": 70.0 },
        { "key": "chính thức", "display": "Chính thức", "count": 6, "share_pct": 30.0 }
      ]
    }
  }
}
```

---

## 5. Ngữ nghĩa `kpi.scope_counts` (Overlap & `null`)

1. **`null` vs `0`:**
   - Scope **không được cấp** cho actor trả về `null` (client ẩn pill/badge của scope đó).
   - Scope **được cấp** nhưng có 0 hồ sơ thỏa điều kiện trả về `0`.
2. **Chế độ `all` (`entry_admin @ ALL` hoặc `report_analytics_view @ ALL`):**
   - `meta.granted_scopes = ["all"]`, `meta.audience_kind = "all"`.
   - `kpi.scope_counts = { all: kpi.hired_in_period_count, team: null, managed: null, recruited: null }`.
3. **Chế độ scoped (`team ∪ managed ∪ recruited`):**
   - Từng scope được đếm **độc lập** theo cùng bộ lọc `first_work_date` (`[from, to]`) và `provider`.
   - **Overlap được phép:** Một `entry_id` có thể đồng thời thuộc nhiều scope (VD: vừa do actor tuyển `recruited`, vừa thuộc dự án QLDA `managed`, vừa thuộc nhóm `team`). Vì vậy `team + managed + recruited` có thể **lớn hơn** `kpi.hired_in_period_count`.
   - `kpi.hired_in_period_count`, `hiring_pace`, và `breakdowns` luôn khử trùng lặp duy nhất 1 lần theo `entry_id` trên hợp `team ∪ managed ∪ recruited` (`DISTINCT ON (entry_id)`).
   - Lưu ý scope `team`: bao gồm nhóm active (không gồm `__system_vendor__`) mà actor là Team Leader hợp lệ hoặc có `entry_team` / `report_analytics_view @ CONTEXT_TEAM` (`e.team_id = ANY(v_team_ids)`).

---

## 6. Công thức `kpi.retention_7d` & đối chiếu BI WF-03

`kpi.retention_7d` dùng **cùng định nghĩa đoàn hệ D7 liên tục của BI WF-03 (2.6)** (`direct_entry_workforce_reporting_scoped(mode='full').retention.checkpoints.d7`):

1. **Tập đủ điều kiện (`eligible_episode_total`):** Tất cả `entry_id` hợp lệ (`SUBMITTED`, `deleted_at IS NULL`, `voided_at IS NULL`) trong scope + `provider` có `first_work_date <= as_of_date` (bao gồm hồ sơ tuyển trước kỳ nhưng còn hiệu lực tại `as_of_date`).
2. **Đoàn hệ giữ chân (`cohort_episode_total`):** Các `entry_id` đủ điều kiện có ít nhất 1 sự kiện trạng thái **không bị thay thế** (`NOT EXISTS (... supersedes_event_id = ev.event_id)`) đạt `status = 'ON'` với `effective_date <= as_of_date`.
   - `cohort_start_date` = `MIN(effective_date)` của sự kiện `ON` đầu tiên (`<= as_of_date`).
3. **Mốc trưởng thành (`d7_date = cohort_start_date + 7 ngày`):**
   - **`matured_count` (MẪU SỐ):** số hồ sơ trong đoàn hệ có `d7_date <= as_of_date`.
   - **`immature_count`:** số hồ sơ trong đoàn hệ có `d7_date > as_of_date` (`matured_count + immature_count = cohort_episode_total`).
4. **Kết quả tại D7:**
   - `first_exit_date` = `effective_date` sớm nhất của sự kiện không bị thay thế có `status <> 'ON'` nằm sau lần vào `ON` đầu tiên theo thứ tự `(effective_date ASC, version ASC)` và `<= as_of_date`.
   - **`retained_count`:** hồ sơ trong `matured_count` thỏa `first_exit_date IS NULL OR first_exit_date > d7_date`.
   - **`exited_count`:** hồ sơ trong `matured_count` thỏa `first_exit_date <= d7_date` (`retained_count + exited_count = matured_count`).
5. **Tỷ lệ (`rate_pct`):**
   - `round(retained_count * 100.0 / matured_count, 1)` khi `matured_count > 0`; trả `null` khi `matured_count = 0`.
   - Lưu ý đơn vị với BI WF-03: WF-03 `retentionRate` là tỷ số `0..1` (VD: `0.8`), còn `kpi.retention_7d.rate_pct` là phần trăm `0..100` làm tròn 1 chữ số thập phân (VD: `80.0`).

---

## 7. Hướng dẫn đối soát `entry_id` sau deploy UAT (`luanpt` & `anh1dt.td`)

Sau khi deploy UAT, thực hiện đối soát chéo giữa `GET /api/reporting/overview` và `GET /api/direct-entry/workers` (phân trang hết toàn bộ `has_more = false` để thu thập tập `entry_id`, lọc cùng khoảng `first_work_date` `[from, to]` và `provider`):

### 7.1 Tài khoản `luanpt` (`all` scope)
1. Gọi `GET /api/reporting/overview?from=<FROM>&to=<TO>&provider=all` (và không tham số cho toàn thời gian).
2. Kiểm tra `meta.audience_kind === "all"`, `meta.granted_scopes === ["all"]`, và `kpi.scope_counts` có `all === kpi.hired_in_period_count`, `team === null`, `managed === null`, `recruited === null`.
3. Gọi `GET /api/direct-entry/workers?scope=all&first_work_date_from=<FROM>&first_work_date_to=<TO>&page_size=100` qua tất cả các trang tới `has_more = false`, đếm số `entry_id` phân biệt `|S_all|`.
4. Xác nhận `kpi.hired_in_period_count === |S_all|` (không bị cắt ở 1.000 dòng) và `SUM(breakdowns.by_channel[].count) === |S_all|`.
5. Đối chiếu `kpi.retention_7d` (`cohort_episode_total`, `matured_count`, `immature_count`, `retained_count`, `exited_count`) khớp 100% với BI Web `/dashboard` -> tab Báo cáo chuyên sâu (`WF-03 D7`).

### 7.2 Tài khoản `anh1dt.td` (`team`, `managed`, `recruited`)
1. Gọi `GET /api/reporting/overview?from=<FROM>&to=<TO>&provider=all`.
2. Kiểm tra `kpi.scope_counts.all === null` và các key `team`, `managed`, `recruited` đều là số nguyên `>= 0`.
3. Lần lượt kéo toàn bộ trang từ:
   - `GET /api/direct-entry/workers?scope=team&first_work_date_from=<FROM>&first_work_date_to=<TO>&page_size=100` -> tập `S_team`
   - `GET /api/direct-entry/workers?scope=managed&first_work_date_from=<FROM>&first_work_date_to=<TO>&page_size=100` -> tập `S_managed`
   - `GET /api/direct-entry/workers?scope=recruited&first_work_date_from=<FROM>&first_work_date_to=<TO>&page_size=100` -> tập `S_recruited`
4. Xác nhận từng scope và tập hợp hợp nhất:
   - `kpi.scope_counts.team === |S_team|` *(lưu ý: nếu `anh1dt.td` có thêm grant `entry_team`/`report_analytics_view @ CONTEXT_TEAM` ngoài TL chính, `scope=team` ở overview bao gồm cả union các team đó; với TL 1 team không có grant team phụ thì `|S_team|` khớp 1-1)*
   - `kpi.scope_counts.managed === |S_managed|`
   - `kpi.scope_counts.recruited === |S_recruited|`
   - `kpi.hired_in_period_count === |S_team ∪ S_managed ∪ S_recruited|` (khử trùng lặp theo `entry_id`).
