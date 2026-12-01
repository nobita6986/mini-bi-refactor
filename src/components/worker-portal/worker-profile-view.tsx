"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Building2, KeyRound, Landmark, Lock, User } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import {
  fetchWorkerPortalEpisodeDetail,
  fetchWorkerPortalEpisodes,
  fetchWorkerPortalProfile,
  type WorkerPortalClientResult,
  type WorkerPortalEpisodeDetail,
  type WorkerPortalEpisodeList,
  type WorkerPortalEpisodeSummary,
  type WorkerPortalProfile,
} from "@/lib/worker-portal/client";
import { sanitizeWorkerSensitiveText } from "@/lib/worker-portal/ui-helpers";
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

export type WorkerProfileBundle = {
  readonly profile: WorkerPortalProfile;
  readonly latestEpisode: WorkerPortalEpisodeSummary | null;
  readonly latestDetail: WorkerPortalEpisodeDetail | null;
};

export type WorkerProfileLoadState =
  | { kind: "loading" }
  | { kind: "empty" }
  | { kind: "loaded"; data: WorkerProfileBundle }
  | { kind: "network_error"; message: string }
  | { kind: "session_expired"; message: string }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string };

export function resolveWorkerProfileLoadState(
  profileResult: WorkerPortalClientResult<WorkerPortalProfile>,
  episodesResult?: WorkerPortalClientResult<WorkerPortalEpisodeList> | null,
  detailResult?: WorkerPortalClientResult<WorkerPortalEpisodeDetail> | null,
): WorkerProfileLoadState {
  if (!profileResult.ok) {
    switch (profileResult.kind) {
      case "session_expired":
        return { kind: "session_expired", message: profileResult.message };
      case "forbidden":
        return { kind: "forbidden", message: profileResult.message };
      case "network_error":
        return { kind: "network_error", message: profileResult.message };
      case "disabled":
        if (profileResult.code === "WORKER_ACCOUNT_NOT_FOUND") {
          return { kind: "empty" };
        }
        return { kind: "error", message: profileResult.message };
      default:
        return { kind: "error", message: profileResult.message };
    }
  }

  if (episodesResult && !episodesResult.ok) {
    if (episodesResult.kind === "session_expired") {
      return { kind: "session_expired", message: episodesResult.message };
    }
    if (episodesResult.kind === "forbidden") {
      return { kind: "forbidden", message: episodesResult.message };
    }
  }

  const latestEpisode =
    episodesResult && episodesResult.ok && episodesResult.data.episodes.length > 0
      ? episodesResult.data.episodes[0]
      : null;
  const latestDetail =
    detailResult && detailResult.ok ? detailResult.data : null;

  return {
    kind: "loaded",
    data: {
      profile: profileResult.data,
      latestEpisode,
      latestDetail,
    },
  };
}

function hasVisiblePayment(
  payment: WorkerPortalEpisodeDetail["payment"] | null | undefined,
): payment is NonNullable<WorkerPortalEpisodeDetail["payment"]> {
  if (!payment) return false;
  return Boolean(
    payment.bank_name ||
      payment.account_holder_name ||
      payment.account_number_masked,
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
  fetchEpisodes = fetchWorkerPortalEpisodes,
  fetchEpisodeDetail = fetchWorkerPortalEpisodeDetail,
}: {
  attendanceEnabled?: boolean;
  initialState?: WorkerProfileLoadState;
  fetchProfile?: () => Promise<WorkerPortalClientResult<WorkerPortalProfile>>;
  fetchEpisodes?: (params?: {
    page?: number;
    pageSize?: number;
  }) => Promise<WorkerPortalClientResult<WorkerPortalEpisodeList>>;
  fetchEpisodeDetail?: (
    entryId: string,
  ) => Promise<WorkerPortalClientResult<WorkerPortalEpisodeDetail>>;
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
      const [profileResult, episodesResult] = await Promise.all([
        fetchProfile(),
        fetchEpisodes({ page: 1, pageSize: 25 }),
      ]);
      if (!active) return;

      let detailResult: WorkerPortalClientResult<WorkerPortalEpisodeDetail> | null =
        null;
      if (
        profileResult.ok &&
        episodesResult.ok &&
        episodesResult.data.episodes.length > 0
      ) {
        detailResult = await fetchEpisodeDetail(
          episodesResult.data.episodes[0].entry_id,
        );
        if (!active) return;
      }

      setState(
        resolveWorkerProfileLoadState(profileResult, episodesResult, detailResult),
      );
    })();
    return () => {
      active = false;
    };
  }, [fetchEpisodeDetail, fetchEpisodes, fetchProfile, initialState, reloadToken]);

  return (
    <WorkerPortalShell
      title="Hồ sơ của tôi"
      description="Thông tin tài khoản và hồ sơ đợt làm việc đã xác minh ở chế độ chỉ đọc."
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
          Thông tin hồ sơ được đồng bộ trực tiếp từ hệ thống quản lý nhân sự. Nếu cần chỉnh
          sửa thông tin cá nhân, số điện thoại hoặc tài khoản ngân hàng, vui lòng liên hệ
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
          {state.data.profile.must_change_password ? (
            <Alert tone="warning" title="Khuyến nghị đổi mật khẩu lần đầu">
              <p>
                Tài khoản của bạn đang dùng mật khẩu khởi tạo. Bạn có thể chủ động đặt mật
                khẩu riêng để bảo mật thông tin.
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

          <Card>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-3.5">
                <div
                  aria-hidden="true"
                  className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-primary/25 bg-primary/10 text-base font-bold text-primary"
                >
                  {getInitials(state.data.profile.display_name)}
                </div>
                <div className="min-w-0 space-y-1">
                  <h2 className="break-words text-lg font-semibold tracking-tight text-[var(--navy)]">
                    {sanitizeWorkerSensitiveText(state.data.profile.display_name)}
                  </h2>
                  <p className="font-mono text-xs text-muted sm:text-sm">
                    {state.data.latestEpisode
                      ? `Mã NV: ${sanitizeWorkerSensitiveText(state.data.latestEpisode.employee_code)}`
                      : `CCCD: ${sanitizeWorkerSensitiveText(state.data.profile.cccd_masked)}`}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {state.data.latestEpisode ? (
                  <WorkerEmploymentStatusBadge
                    status={state.data.latestEpisode.employment_status}
                  />
                ) : null}
                <WorkerAccountStateBadge state={state.data.profile.account_state} />
              </div>
            </div>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader
                title="Thông tin cá nhân"
                description="Dữ liệu định danh chỉ đọc được che bớt ký tự nhạy cảm."
                action={<User className="h-4 w-4 text-muted" aria-hidden />}
              />
              <dl>
                <ProfileFieldRow
                  label="Họ và tên"
                  value={sanitizeWorkerSensitiveText(
                    state.data.latestDetail?.display_name ??
                      state.data.profile.display_name,
                  )}
                />
                <ProfileFieldRow
                  label="Số CCCD"
                  value={sanitizeWorkerSensitiveText(
                    state.data.latestDetail?.cccd_masked ??
                      state.data.profile.cccd_masked,
                  )}
                  mono
                />
                <ProfileFieldRow
                  label="Mã nhân viên đợt gần nhất"
                  value={
                    state.data.latestEpisode?.employee_code
                      ? sanitizeWorkerSensitiveText(
                          state.data.latestEpisode.employee_code,
                        )
                      : "Chưa có đợt xác minh"
                  }
                  mono
                />
                <ProfileFieldRow
                  label="Giới tính"
                  value={
                    state.data.latestDetail?.gender
                      ? sanitizeWorkerSensitiveText(state.data.latestDetail.gender)
                      : "Chưa cập nhật"
                  }
                />
                <ProfileFieldRow
                  label="Ngày sinh"
                  value={
                    state.data.latestDetail?.date_of_birth
                      ? formatWorkerDateVi(state.data.latestDetail.date_of_birth)
                      : "Chưa cập nhật"
                  }
                  mono
                />
                <ProfileFieldRow
                  label="Số điện thoại"
                  value={
                    state.data.latestDetail?.phone
                      ? sanitizeWorkerSensitiveText(state.data.latestDetail.phone)
                      : "Chưa cập nhật"
                  }
                  mono
                />
                <ProfileFieldRow
                  label="Địa chỉ"
                  value={
                    state.data.latestDetail?.address
                      ? sanitizeWorkerSensitiveText(state.data.latestDetail.address)
                      : "Chưa cập nhật"
                  }
                />
              </dl>
            </Card>

            <Card>
              <CardHeader
                title="Công việc & Tài khoản"
                description="Trạng thái làm việc và thông tin đợt xác minh gần nhất."
                action={<Building2 className="h-4 w-4 text-muted" aria-hidden />}
              />
              <dl>
                <div className="flex flex-col gap-1 border-b border-border/60 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                  <dt className="text-xs font-medium text-muted sm:text-sm">
                    Trạng thái làm việc
                  </dt>
                  <dd>
                    {state.data.latestEpisode ? (
                      <WorkerEmploymentStatusBadge
                        status={state.data.latestEpisode.employment_status}
                      />
                    ) : (
                      <span className="text-sm text-muted">Chưa có đợt xác minh</span>
                    )}
                  </dd>
                </div>
                <ProfileFieldRow
                  label="Dự án hiện tại"
                  value={
                    state.data.latestEpisode?.project_name
                      ? sanitizeWorkerSensitiveText(
                          state.data.latestEpisode.project_name,
                        )
                      : "Chưa cập nhật"
                  }
                />
                <ProfileFieldRow
                  label="Ngày bắt đầu đợt"
                  value={
                    state.data.latestEpisode?.first_work_date
                      ? formatWorkerDateVi(state.data.latestEpisode.first_work_date)
                      : "Chưa cập nhật"
                  }
                  mono
                />
                <ProfileFieldRow
                  label="Loại hình lao động"
                  value={
                    state.data.latestEpisode?.labor_type_display
                      ? sanitizeWorkerSensitiveText(
                          state.data.latestEpisode.labor_type_display,
                        )
                      : "Chưa cập nhật"
                  }
                />
                {state.data.latestDetail?.team_name ? (
                  <ProfileFieldRow
                    label="Đội / Nhóm"
                    value={sanitizeWorkerSensitiveText(
                      state.data.latestDetail.team_name,
                    )}
                  />
                ) : null}
                {state.data.latestDetail?.recruiter_name ? (
                  <ProfileFieldRow
                    label="Người phụ trách"
                    value={sanitizeWorkerSensitiveText(
                      state.data.latestDetail.recruiter_name,
                    )}
                  />
                ) : null}
                <ProfileFieldRow
                  label="Số đợt đã xác minh"
                  value={`${state.data.profile.verified_episode_count} đợt`}
                />
                <ProfileFieldRow
                  label="Ngày kích hoạt tài khoản"
                  value={formatWorkerDateVi(state.data.profile.activated_at)}
                />
              </dl>
            </Card>
          </div>

          <Card>
            <CardHeader
              title="Tài khoản nhận lương"
              description="Hiển thị rút gọn ở chế độ chỉ đọc theo đợt gần nhất."
              action={<Landmark className="h-4 w-4 text-muted" aria-hidden />}
            />
            {hasVisiblePayment(state.data.latestDetail?.payment) ? (
              <dl>
                <ProfileFieldRow
                  label="Ngân hàng"
                  value={
                    state.data.latestDetail?.payment?.bank_name
                      ? sanitizeWorkerSensitiveText(
                          state.data.latestDetail.payment.bank_name,
                        )
                      : "Chưa cập nhật"
                  }
                />
                <ProfileFieldRow
                  label="Chủ tài khoản"
                  value={
                    state.data.latestDetail?.payment?.account_holder_name
                      ? sanitizeWorkerSensitiveText(
                          state.data.latestDetail.payment.account_holder_name,
                        )
                      : "Chưa cập nhật"
                  }
                />
                <ProfileFieldRow
                  label="Số tài khoản"
                  value={
                    state.data.latestDetail?.payment?.account_number_masked
                      ? sanitizeWorkerSensitiveText(
                          state.data.latestDetail.payment.account_number_masked,
                        )
                      : "Chưa cập nhật"
                  }
                  mono
                />
              </dl>
            ) : (
              <p className="text-sm text-muted">
                Chưa có thông tin tài khoản ngân hàng được đồng bộ.
              </p>
            )}
          </Card>
        </div>
      ) : null}
    </WorkerPortalShell>
  );
}
