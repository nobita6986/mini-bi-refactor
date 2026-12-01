/**
 * Synthetic UAT fixtures for all 7 Wave 1 Worker Portal scenarios.
 * Zero real PII: synthetic IDs, masked CCCDs, synthetic employee codes.
 */

import {
  sanitizeWorkerErrorMessage,
  type WorkerEntryProvisionStatus,
  type WorkerPortalHistory,
  type WorkerPortalProfile,
  type WorkerProvisionRequest,
  type WorkerProvisionResult,
} from "./contract.ts";
import type { WorkerPortalClientResult } from "./client.ts";

/** UAT 1: Provisioning eligible worker account succeeds cleanly without exposing default password. */
export const UAT_SCENARIO_1_PROVISION_SUCCESS: {
  entryId: string;
  statusBefore: WorkerEntryProvisionStatus;
  request: WorkerProvisionRequest;
  result: WorkerProvisionResult;
  statusAfter: WorkerEntryProvisionStatus;
} = {
  entryId: "00000000-0000-4000-8000-000000001001",
  statusBefore: {
    eligibility: "ELIGIBLE",
    account_state: "UNPROVISIONED",
    masked_cccd: "••••••••1234",
    has_account: false,
    created_at: null,
    activated_at: null,
    conflict_reason: null,
    entry_version: 3,
    can_provision: true,
    verification_summary: {
      display_name: "Nguyễn Văn Mẫu 01",
      employee_code: "hrp-2026-900001",
      project_display: "Dự án Mẫu Bắc",
      date_of_birth: "1995-05-12",
      masked_phone: "••••••0901",
      masked_cccd: "••••••••1234",
      first_work_date: "2026-10-01",
    },
  },
  request: {
    expected_entry_version: 3,
    cccd_verified: true,
    idempotency_key: "uat-provision-000000001001-v3",
  },
  result: {
    ok: true,
    account_state: "ACTIVE_MUST_CHANGE_PASSWORD",
    masked_cccd: "••••••••1234",
    resumed: false,
    handover_steps: [
      "Hướng dẫn NLĐ mở trang Đăng nhập và chọn tab NLĐ.",
      "Đăng nhập bằng 12 số CCCD và mật khẩu khởi tạo theo quy trình bàn giao nội bộ.",
      "Khuyến nghị NLĐ đổi mật khẩu trong mục Tài khoản sau khi vào cổng.",
    ],
  },
  statusAfter: {
    eligibility: "ALREADY_PROVISIONED",
    account_state: "ACTIVE_MUST_CHANGE_PASSWORD",
    masked_cccd: "••••••••1234",
    has_account: true,
    created_at: "2026-12-01T02:00:00Z",
    activated_at: null,
    conflict_reason: null,
    entry_version: 3,
    can_provision: false,
    verification_summary: {
      display_name: "Nguyễn Văn Mẫu 01",
      employee_code: "hrp-2026-900001",
      project_display: "Dự án Mẫu Bắc",
      date_of_birth: "1995-05-12",
      masked_phone: "••••••0901",
      masked_cccd: "••••••••1234",
      first_work_date: "2026-10-01",
    },
  },
};

/** UAT 2: Provisioning blocked by missing CCCD, duplicate conflict review, or stale entry_version (409). */
export const UAT_SCENARIO_2_PROVISION_BLOCKED: {
  missingCccd: WorkerEntryProvisionStatus;
  conflictReviewRequired: WorkerEntryProvisionStatus;
  staleVersionError: WorkerPortalClientResult<WorkerProvisionResult>;
} = {
  missingCccd: {
    eligibility: "MISSING_CCCD",
    account_state: "UNPROVISIONED",
    masked_cccd: null,
    has_account: false,
    created_at: null,
    activated_at: null,
    conflict_reason: null,
    entry_version: 2,
    can_provision: false,
    verification_summary: {
      display_name: "Trần Thị Mẫu 02",
      employee_code: "hrp-2026-900002",
      project_display: "Dự án Mẫu Nam",
      date_of_birth: null,
      masked_phone: "••••••0902",
      masked_cccd: null,
      first_work_date: "2026-10-05",
    },
  },
  conflictReviewRequired: {
    eligibility: "CONFLICT_REVIEW_REQUIRED",
    account_state: "UNPROVISIONED",
    masked_cccd: "••••••••5678",
    has_account: false,
    created_at: null,
    activated_at: null,
    conflict_reason:
      "CCCD trùng với hồ sơ khác chưa hợp nhất; cần đối soát trước khi cấp tài khoản.",
    entry_version: 4,
    can_provision: false,
    verification_summary: {
      display_name: "Lê Văn Mẫu 03",
      employee_code: "hrp-2026-900003",
      project_display: "Dự án Mẫu Bắc",
      date_of_birth: "1992-08-20",
      masked_phone: "••••••0903",
      masked_cccd: "••••••••5678",
      first_work_date: "2026-10-08",
    },
  },
  staleVersionError: {
    ok: false,
    kind: "stale_profile",
    code: "ENTRY_VERSION_CONFLICT",
    status: 409,
    message: sanitizeWorkerErrorMessage("ENTRY_VERSION_CONFLICT", 409),
  },
};

/** UAT 3: Caller lacks authority to provision or non-worker actor tries to enter Worker Portal. */
export const UAT_SCENARIO_3_FORBIDDEN: {
  provisionForbiddenStatus: WorkerEntryProvisionStatus;
  provisionForbiddenError: WorkerPortalClientResult<WorkerProvisionResult>;
  biEmployeeActor: {
    ok: true;
    actor: {
      enabled: true;
      capabilities: readonly ["entry_own"];
      scopes: readonly [{ kind: "own"; reference: "own"; valid_from: "2026-01-01"; valid_to: null }];
      worker_account: null;
    };
  };
} = {
  provisionForbiddenStatus: {
    eligibility: "FORBIDDEN",
    account_state: "UNPROVISIONED",
    masked_cccd: "••••••••9999",
    has_account: false,
    created_at: null,
    activated_at: null,
    conflict_reason: null,
    entry_version: 1,
    can_provision: false,
    verification_summary: {
      display_name: "Phạm Văn Mẫu 04",
      employee_code: "hrp-2026-900004",
      project_display: "Dự án Mẫu Trung",
      date_of_birth: "1998-01-15",
      masked_phone: "••••••0904",
      masked_cccd: "••••••••9999",
      first_work_date: "2026-10-10",
    },
  },
  provisionForbiddenError: {
    ok: false,
    kind: "forbidden",
    code: "WORKER_FORBIDDEN",
    status: 403,
    message: sanitizeWorkerErrorMessage("WORKER_FORBIDDEN", 403),
  },
  biEmployeeActor: {
    ok: true,
    actor: {
      enabled: true,
      capabilities: ["entry_own"],
      scopes: [
        {
          kind: "own",
          reference: "own",
          valid_from: "2026-01-01",
          valid_to: null,
        },
      ],
      worker_account: null,
    },
  },
};

/** UAT 4: First-time login with leading-zero CCCD lands directly on /worker/profile. */
export const UAT_SCENARIO_4_FIRST_LOGIN_PORTAL = {
  loginCccdInput: "001204001234",
  maskedCccd: "••••••••1234",
  firstLoginActor: {
    ok: true as const,
    actor: {
      enabled: true as const,
      capabilities: [] as const,
      scopes: [] as const,
      worker_account: {
        worker_account_id: "00000000-0000-4000-8000-000000009001",
        account_state: "ACTIVE_MUST_CHANGE_PASSWORD" as const,
        must_change_password: true,
        masked_cccd: "••••••••1234",
        activated_at: null,
      },
    },
  },
};

/** UAT 5: Read-only profile + multiple verified episodes including project transfers. */
export const UAT_SCENARIO_5_READONLY_PROFILE_MULTI_EPISODE: {
  profile: WorkerPortalProfile;
  history: WorkerPortalHistory;
} = {
  profile: {
    display_name: "Nguyễn Văn Mẫu 01",
    employee_code: "hrp-2026-900001",
    masked_cccd: "••••••••1234",
    gender: "Nam",
    masked_date_of_birth: "••/••/1995",
    masked_phone: "••••••0901",
    employment_status: "ON",
    current_project_display: "Dự án Mẫu Bắc 2",
    first_work_date: "2026-10-01",
    labor_type_display: "Thời vụ",
    bank_summary: {
      bank_name: "Vietcombank",
      account_holder_name: "NGUYEN VAN MAU 01",
      masked_account_number: "••••••7890",
    },
    account_state: "ACTIVE_MUST_CHANGE_PASSWORD",
    must_change_password: true,
    has_portrait: true,
    portrait_url: null,
    verified_episode_count: 2,
    updated_at: "2026-11-20T08:30:00Z",
  },
  history: {
    total_episodes: 2,
    episodes: [
      {
        entry_id: "00000000-0000-4000-8000-000000001001",
        employee_code: "hrp-2026-900001",
        project_display: "Dự án Mẫu Bắc 2",
        labor_type_display: "Thời vụ",
        first_work_date: "2026-10-01",
        leave_date: null,
        status: "ON",
        verified: true,
        project_transfers: [
          {
            from_project_display: "Dự án Mẫu Bắc 1",
            to_project_display: "Dự án Mẫu Bắc 2",
            changed_at: "2026-11-01T00:00:00Z",
          },
        ],
      },
      {
        entry_id: "00000000-0000-4000-8000-000000000901",
        employee_code: "hrp-2025-800045",
        project_display: "Dự án Mẫu Đông",
        labor_type_display: "Chính thức",
        first_work_date: "2025-06-01",
        leave_date: "2026-04-30",
        status: "OFF",
        verified: true,
      },
    ],
  },
};

/** UAT 6: Session expired (401 / UNAUTHENTICATED) redirects cleanly to login. */
export const UAT_SCENARIO_6_SESSION_EXPIRED: {
  unauthenticatedActor: { ok: false; reason: "UNAUTHENTICATED" };
  sessionExpiredError: WorkerPortalClientResult<WorkerPortalProfile>;
} = {
  unauthenticatedActor: { ok: false, reason: "UNAUTHENTICATED" },
  sessionExpiredError: {
    ok: false,
    kind: "session_expired",
    code: "AUTH_UNAUTHENTICATED",
    status: 401,
    message: sanitizeWorkerErrorMessage("AUTH_UNAUTHENTICATED", 401),
  },
};

/** UAT 7: Voluntary password change transitions account_state to ACTIVE without gating portal entry. */
export const UAT_SCENARIO_7_VOLUNTARY_PASSWORD_CHANGE: {
  activeActor: {
    ok: true;
    actor: {
      enabled: true;
      capabilities: readonly [];
      scopes: readonly [];
      worker_account: {
        worker_account_id: string;
        account_state: "ACTIVE";
        must_change_password: false;
        masked_cccd: string;
        activated_at: string;
      };
    };
  };
  profileAfterChange: WorkerPortalProfile;
} = {
  activeActor: {
    ok: true,
    actor: {
      enabled: true,
      capabilities: [],
      scopes: [],
      worker_account: {
        worker_account_id: "00000000-0000-4000-8000-000000009001",
        account_state: "ACTIVE",
        must_change_password: false,
        masked_cccd: "••••••••1234",
        activated_at: "2026-12-01T03:00:00Z",
      },
    },
  },
  profileAfterChange: {
    ...UAT_SCENARIO_5_READONLY_PROFILE_MULTI_EPISODE.profile,
    account_state: "ACTIVE",
    must_change_password: false,
    updated_at: "2026-12-01T03:00:00Z",
  },
};

export const WORKER_PORTAL_UAT_FIXTURES = {
  scenario1ProvisionSuccess: UAT_SCENARIO_1_PROVISION_SUCCESS,
  scenario2ProvisionBlocked: UAT_SCENARIO_2_PROVISION_BLOCKED,
  scenario3Forbidden: UAT_SCENARIO_3_FORBIDDEN,
  scenario4FirstLoginPortal: UAT_SCENARIO_4_FIRST_LOGIN_PORTAL,
  scenario5ReadonlyProfileMultiEpisode:
    UAT_SCENARIO_5_READONLY_PROFILE_MULTI_EPISODE,
  scenario6SessionExpired: UAT_SCENARIO_6_SESSION_EXPIRED,
  scenario7VoluntaryPasswordChange: UAT_SCENARIO_7_VOLUNTARY_PASSWORD_CHANGE,
} as const;
