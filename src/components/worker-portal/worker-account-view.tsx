"use client";

import { useEffect, useState } from "react";
import { ShieldCheck, Smartphone } from "lucide-react";

import { ChangePasswordForm } from "@/components/auth/change-password-form";
import { Alert } from "@/components/ui/alert";
import { Card, CardHeader } from "@/components/ui/card";
import {
  fetchWorkerPortalProfile,
  type WorkerAccountState,
  type WorkerPortalClientResult,
  type WorkerPortalProfile,
} from "@/lib/worker-portal/client";
import type { WorkerActorContext } from "@/lib/auth/direct-entry-v2";
import { sanitizeWorkerSensitiveText } from "@/lib/worker-portal/ui-helpers";
import {
  WorkerAccountStateBadge,
  WorkerPortalForbidden,
  WorkerPortalSessionExpired,
  WorkerPortalShell,
} from "./worker-portal-shell";

export type WorkerAccountSummaryState =
  | {
      kind: "ready";
      cccdMasked: string | null;
      accountState: WorkerAccountState | null;
    }
  | { kind: "session_expired"; message: string }
  | { kind: "forbidden"; message: string };

export function resolveWorkerAccountSummaryState(
  result: WorkerPortalClientResult<WorkerPortalProfile>,
  fallbackContext?: Partial<WorkerActorContext> | null,
): WorkerAccountSummaryState {
  if (result.ok) {
    return {
      kind: "ready",
      cccdMasked: result.data.cccd_masked ?? fallbackContext?.cccd_masked ?? null,
      accountState: result.data.account_state,
    };
  }
  if (result.kind === "session_expired") {
    return { kind: "session_expired", message: result.message };
  }
  if (result.kind === "forbidden") {
    return { kind: "forbidden", message: result.message };
  }
  return {
    kind: "ready",
    cccdMasked: fallbackContext?.cccd_masked ?? null,
    accountState: fallbackContext?.account_state ?? null,
  };
}

export function WorkerAccountView({
  attendanceEnabled = false,
  accountContext,
  initialState,
  fetchProfile = fetchWorkerPortalProfile,
}: {
  attendanceEnabled?: boolean;
  accountContext?: Partial<WorkerActorContext> | null;
  initialState?: WorkerAccountSummaryState;
  fetchProfile?: () => Promise<WorkerPortalClientResult<WorkerPortalProfile>>;
}) {
  const [summaryState, setSummaryState] = useState<WorkerAccountSummaryState>(
    initialState ?? {
      kind: "ready",
      cccdMasked: accountContext?.cccd_masked ?? null,
      accountState: accountContext?.account_state ?? null,
    },
  );

  useEffect(() => {
    if (initialState) return;
    let active = true;
    void (async () => {
      const result = await fetchProfile();
      if (!active) return;
      setSummaryState(resolveWorkerAccountSummaryState(result, accountContext));
    })();
    return () => {
      active = false;
    };
  }, [accountContext, fetchProfile, initialState]);

  return (
    <WorkerPortalShell
      title="Tài khoản"
      description="Thông tin bảo mật tài khoản người lao động và đổi mật khẩu tự nguyện."
      activeTab="account"
      attendanceEnabled={attendanceEnabled}
    >
      {summaryState.kind === "session_expired" ? (
        <WorkerPortalSessionExpired
          nextPath="/worker/account"
          message={summaryState.message}
        />
      ) : null}

      {summaryState.kind === "forbidden" ? (
        <WorkerPortalForbidden message={summaryState.message} />
      ) : null}

      {summaryState.kind === "ready" ? (
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader
              title="Tóm tắt tài khoản NLĐ"
              description="Tài khoản đăng nhập bằng CCCD, SĐT, mã NLĐ hoặc username."
              action={
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <ShieldCheck className="h-4 w-4" aria-hidden />
                </span>
              }
            />
            <dl className="space-y-3 text-sm">
              <div className="flex flex-col gap-1 border-b border-border/60 pb-2.5 sm:flex-row sm:items-center sm:justify-between">
                <dt className="text-muted">Số CCCD đăng nhập</dt>
                <dd className="font-mono font-semibold text-foreground">
                  {summaryState.cccdMasked && summaryState.cccdMasked.trim()
                    ? sanitizeWorkerSensitiveText(summaryState.cccdMasked)
                    : "Chưa cập nhật"}
                </dd>
              </div>
              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                <dt className="text-muted">Trạng thái tài khoản</dt>
                <dd>
                  <WorkerAccountStateBadge state={summaryState.accountState} />
                </dd>
              </div>
            </dl>
          </Card>

          <Alert tone="info" title="Gợi ý bảo mật khi dùng điện thoại chung">
            <div className="flex items-start gap-2.5">
              <Smartphone className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <ul className="list-disc space-y-1 pl-4">
                <li>
                  Không chọn &ldquo;Lưu mật khẩu&rdquo; trên trình duyệt của người khác
                  hoặc điện thoại dùng chung.
                </li>
                <li>
                  Hãy nhấn <strong>Đăng xuất</strong> ngay sau khi xem xong hồ sơ hoặc
                  lịch sử làm việc.
                </li>
                <li>
                  Không chia sẻ mật khẩu cá nhân cho người khác; nếu quên mật khẩu, liên
                  hệ quản lý dự án để được hỗ trợ.
                </li>
              </ul>
            </div>
          </Alert>

          <Card>
            <CardHeader
              title="Đổi mật khẩu tự nguyện"
              description="Đổi sang mật khẩu riêng tối thiểu 8 ký tự để bảo vệ tài khoản của bạn."
            />
            <ChangePasswordForm
              isFirstLogin={false}
              destination="/login?next=/worker/account"
              successRedirectTo="/worker/account"
            />
          </Card>
        </div>
      ) : null}
    </WorkerPortalShell>
  );
}
