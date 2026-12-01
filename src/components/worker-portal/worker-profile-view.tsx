"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Building2, KeyRound, Landmark, Lock, User } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import {
  fetchWorkerPortalProfile,
  type WorkerPortalClientResult,
} from "@/lib/worker-portal/client";
import {
  sanitizeWorkerSensitiveText,
  type WorkerPortalBankSummary,
  type WorkerPortalProfile,
} from "@/lib/worker-portal/contract";
import {
  WorkerAccountStateBadge,
  WorkerEmploymentStatusBadge,
  WorkerPortalEmpty,
  WorkerPortalForbidden,
  WorkerPortalLoading,
  WorkerPortalNetworkError,
  WorkerPortalSessionExpired,
  WorkerPortalShell,
  formatWorkerDateVi,
} from "./worker-portal-shell";

export type WorkerProfileLoadState =
  | { kind: "loading" }
  | { kind: "empty" }
  | { kind: "loaded"; profile: WorkerPortalProfile }
  | { kind: "network_error"; message: string }
  | { kind: "session_expired"; message: string }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string };

export function resolveWorkerProfileLoadState(
  result: WorkerPortalClientResult<WorkerPortalProfile>,
): WorkerProfileLoadState {
  if (result.ok) {
    return result.data ? { kind: "loaded", profile: result.data } : { kind: "empty" };
  }
  switch (result.kind) {
    case "session_expired":
      return { kind: "session_expired", message: result.message };
    case "forbidden":
      return { kind: "forbidden", message: result.message };
    case "network_error":
      return { kind: "network_error", message: result.message };
    case "disabled":
      if (
        result.code === "ENTRY_NOT_FOUND" ||
        result.code === "WORKER_NOT_FOUND"
      ) {
        return { kind: "empty" };
      }
      return { kind: "error", message: result.message };
    case "stale_profile":
    case "error":
      return { kind: "error", message: result.message };
  }
}

function hasVisibleBankSummary(
  bankSummary: WorkerPortalBankSummary | null | undefined,
): bankSummary is WorkerPortalBankSummary {
  if (!bankSummary) return false;
  return Boolean(
    bankSummary.bank_name ||
      bankSummary.account_holder_name ||
      bankSummary.masked_account_number,
  );
}

function getInitials(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "NLĐ";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function ProfileFieldRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-border/60 py-2.5 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <dt className="text-xs font-medium text-muted sm:text-sm">{label}</dt>
      <dd
        className={
          mono
            ? "font-mono text-sm font-medium text-foreground break-all"
            : "text-sm font-medium text-foreground break-words"
        }
      >
        {value}
      </dd>
    </div>
  );
}

export function WorkerProfileView({
  attendanceEnabled = false,
  initialState,
  fetchProfile = fetchWorkerPortalProfile,
}: {
  attendanceEnabled?: boolean;
  initialState?: WorkerProfileLoadState;
  fetchProfile?: () => Promise<WorkerPortalClientResult<WorkerPortalProfile>>;
}) {
  const [state, setState] = useState<WorkerProfileLoadState>(
    initialState ?? { kind: "loading" },
  );
  const [reloadToken, setReloadToken] = useState(0);

  const reload = useCallback(() => {
    setState({ kind: "loading" });
    setReloadToken((value) => value + 1);
  }, []);

  useEffect(() => {
    if (initialState && reloadToken === 0) return;
    let active = true;
    void (async () => {
      const result = await fetchProfile();
      if (!active) return;
      setState(resolveWorkerProfileLoadState(result));
    })();
    return () => {
      active = false;
    };
  }, [fetchProfile, initialState, reloadToken]);

  return (
    <WorkerPortalShell
      title="Hồ sơ của tôi"
      description="Thông tin cá nhân, trạng thái làm việc và dự án hiện tại của người lao động."
      badge={
        <StatusBadge tone="neutral">
          <Lock className="h-3 w-3" aria-hidden />
          <span>Chỉ đọc</span>
        </StatusBadge>
      }
      activeTab="profile"
      attendanceEnabled={attendanceEnabled}
    >
      <Alert tone="info" title="Hồ sơ chỉ đọc">
        <p>
          Thông tin hồ sơ được đồng bộ từ hệ thống quản lý nhân sự. Nếu cần chỉnh sửa
          thông tin cá nhân, số điện thoại hoặc tài khoản ngân hàng, vui lòng liên hệ
          quản lý dự án hoặc bộ phận nhân sự.
        </p>
      </Alert>

      {state.kind === "loading" ? (
        <WorkerPortalLoading label="Đang tải hồ sơ người lao động…" />
      ) : null}

      {state.kind === "empty" ? (
        <WorkerPortalEmpty
          title="Chưa có thông tin hồ sơ"
          description="Hồ sơ người lao động của bạn hiện chưa có dữ liệu hiển thị. Vui lòng liên hệ quản lý dự án nếu cần hỗ trợ."
        />
      ) : null}

      {state.kind === "session_expired" ? (
        <WorkerPortalSessionExpired
          nextPath="/worker/profile"
          message={state.message}
        />
      ) : null}

      {state.kind === "forbidden" ? (
        <WorkerPortalForbidden message={state.message} />
      ) : null}

      {state.kind === "network_error" || state.kind === "error" ? (
        <WorkerPortalNetworkError
          title="Không tải được hồ sơ"
          message={state.message}
          onRetry={reload}
        />
      ) : null}

      {state.kind === "loaded" ? (
        <div className="flex flex-col gap-4">
          {state.profile.account_state === "ACTIVE_MUST_CHANGE_PASSWORD" ||
          state.profile.must_change_password ? (
            <Alert tone="warning" title="Khuyến nghị đổi mật khẩu lần đầu">
              <p>
                Tài khoản của bạn đang dùng mật khẩu khởi tạo. Bạn có thể chủ động
                đặt mật khẩu riêng để bảo mật thông tin.
              </p>
              <div className="mt-2.5">
                <Link
                  href="/worker/account"
                  className={buttonClasses({
                    variant: "secondary",
                    size: "sm",
                    className: "min-h-11",
                  })}
                >
                  <KeyRound className="h-3.5 w-3.5" aria-hidden />
                  <span>Đổi mật khẩu trong Tài khoản</span>
                </Link>
              </div>
            </Alert>
          ) : null}

          {/* Identity summary card */}
          <Card>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-3.5 min-w-0">
                {state.profile.has_portrait && state.profile.portrait_url ? (
                  /* eslint-disable-next-line @next/next/no-img-element -- ảnh chân dung từ route riêng tư/signed URL cần giữ nguyên <img> */
                  <img
                    src={state.profile.portrait_url}
                    alt={`Ảnh chân dung ${sanitizeWorkerSensitiveText(state.profile.display_name)}`}
                    className="h-14 w-14 shrink-0 rounded-2xl border border-border object-cover"
                  />
                ) : (
                  <div
                    aria-hidden="true"
                    className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-primary/25 bg-primary/10 text-base font-bold text-primary"
                  >
                    {getInitials(state.profile.display_name)}
                  </div>
                )}
                <div className="min-w-0 space-y-1">
                  <h2 className="text-lg font-semibold tracking-tight text-[var(--navy)] break-words">
                    {sanitizeWorkerSensitiveText(state.profile.display_name)}
                  </h2>
                  <p className="font-mono text-xs text-muted sm:text-sm">
                    Mã NV: {sanitizeWorkerSensitiveText(state.profile.employee_code)}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <WorkerEmploymentStatusBadge status={state.profile.employment_status} />
                <WorkerAccountStateBadge state={state.profile.account_state} />
              </div>
            </div>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            {/* Personal info card */}
            <Card>
              <CardHeader
                title="Thông tin cá nhân"
                description="Dữ liệu định danh được che bớt ký tự nhạy cảm."
                action={<User className="h-4 w-4 text-muted" aria-hidden />}
              />
              <dl>
                <ProfileFieldRow
                  label="Họ và tên"
                  value={sanitizeWorkerSensitiveText(state.profile.display_name)}
                />
                <ProfileFieldRow
                  label="Mã nhân viên"
                  value={sanitizeWorkerSensitiveText(state.profile.employee_code)}
                  mono
                />
                <ProfileFieldRow
                  label="Số CCCD"
                  value={
                    state.profile.masked_cccd
                      ? sanitizeWorkerSensitiveText(state.profile.masked_cccd)
                      : "Chưa cập nhật"
                  }
                  mono
                />
                <ProfileFieldRow
                  label="Giới tính"
                  value={
                    state.profile.gender
                      ? sanitizeWorkerSensitiveText(state.profile.gender)
                      : "Chưa cập nhật"
                  }
                />
                <ProfileFieldRow
                  label="Ngày sinh"
                  value={
                    state.profile.masked_date_of_birth
                      ? sanitizeWorkerSensitiveText(state.profile.masked_date_of_birth)
                      : "Chưa cập nhật"
                  }
                  mono
                />
                <ProfileFieldRow
                  label="Số điện thoại"
                  value={
                    state.profile.masked_phone
                      ? sanitizeWorkerSensitiveText(state.profile.masked_phone)
                      : "Chưa cập nhật"
                  }
                  mono
                />
              </dl>
            </Card>

            {/* Employment & account card */}
            <Card>
              <CardHeader
                title="Công việc & Tài khoản"
                description="Trạng thái làm việc và thông tin đợt hiện tại."
                action={<Building2 className="h-4 w-4 text-muted" aria-hidden />}
              />
              <dl>
                <div className="flex flex-col gap-1 border-b border-border/60 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                  <dt className="text-xs font-medium text-muted sm:text-sm">
                    Trạng thái làm việc
                  </dt>
                  <dd>
                    <WorkerEmploymentStatusBadge status={state.profile.employment_status} />
                  </dd>
                </div>
                <div className="flex flex-col gap-1 border-b border-border/60 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                  <dt className="text-xs font-medium text-muted sm:text-sm">
                    Trạng thái tài khoản
                  </dt>
                  <dd>
                    <WorkerAccountStateBadge state={state.profile.account_state} />
                  </dd>
                </div>
                <ProfileFieldRow
                  label="Dự án hiện tại"
                  value={
                    state.profile.current_project_display
                      ? sanitizeWorkerSensitiveText(
                          state.profile.current_project_display,
                        )
                      : "Chưa phân công"
                  }
                />
                <ProfileFieldRow
                  label="Ngày vào làm"
                  value={formatWorkerDateVi(state.profile.first_work_date)}
                />
                <ProfileFieldRow
                  label="Hình thức lao động"
                  value={
                    state.profile.labor_type_display
                      ? sanitizeWorkerSensitiveText(state.profile.labor_type_display)
                      : "Chưa cập nhật"
                  }
                />
                <ProfileFieldRow
                  label="Cập nhật gần nhất"
                  value={formatWorkerDateVi(state.profile.updated_at)}
                />
              </dl>
            </Card>
          </div>

          {hasVisibleBankSummary(state.profile.bank_summary) ? (
            <Card>
              <CardHeader
                title="Thông tin ngân hàng"
                description="Tài khoản nhận lương đã đăng ký với bộ phận nhân sự."
                action={<Landmark className="h-4 w-4 text-muted" aria-hidden />}
              />
              <dl>
                <ProfileFieldRow
                  label="Ngân hàng"
                  value={
                    state.profile.bank_summary.bank_name
                      ? sanitizeWorkerSensitiveText(
                          state.profile.bank_summary.bank_name,
                        )
                      : "Chưa cập nhật"
                  }
                />
                <ProfileFieldRow
                  label="Chủ tài khoản"
                  value={
                    state.profile.bank_summary.account_holder_name
                      ? sanitizeWorkerSensitiveText(
                          state.profile.bank_summary.account_holder_name,
                        )
                      : "Chưa cập nhật"
                  }
                />
                <ProfileFieldRow
                  label="Số tài khoản"
                  value={
                    state.profile.bank_summary.masked_account_number
                      ? sanitizeWorkerSensitiveText(
                          state.profile.bank_summary.masked_account_number,
                        )
                      : "Chưa cập nhật"
                  }
                  mono
                />
              </dl>
            </Card>
          ) : null}
        </div>
      ) : null}
    </WorkerPortalShell>
  );
}
