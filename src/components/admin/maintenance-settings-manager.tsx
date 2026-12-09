"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  Check,
  Globe2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Undo2,
} from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { useNotify } from "@/components/ui/notify-provider";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  MAINTENANCE_MESSAGE_MAX_LENGTH,
  type OrgMaintenanceState,
} from "@/lib/maintenance/contract";
import { cn } from "@/lib/utils";

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; data: OrgMaintenanceState }
  | { kind: "denied"; message: string }
  | { kind: "error"; message: string };

type ConflictState = {
  message: string;
  currentVersion: number | null;
};

type ApiEnvelope<T> = {
  ok?: boolean;
  data?: T;
  code?: string;
  message?: string;
  error?: string;
  current_version?: number;
};

const MAINTENANCE_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  ACTOR_NOT_AVAILABLE: "Tài khoản không khả dụng hoặc chưa được cấp quyền truy cập.",
  FORBIDDEN:
    "Chỉ Quản trị viên toàn quyền (Full Admin) mới được phép quản lý chế độ bảo trì.",
  CSRF_REJECTED:
    "Yêu cầu bị từ chối do kiểm tra bảo mật phiên. Vui lòng tải lại trang.",
  INVALID_JSON: "Dữ liệu gửi lên không đúng cú pháp JSON.",
  BODY_TOO_LARGE: "Kích thước dữ liệu gửi lên vượt quá giới hạn cho phép.",
  ORG_MAINTENANCE_VALIDATION_ERROR:
    "Dữ liệu cấu hình bảo trì chưa hợp lệ. Vui lòng kiểm tra lại nội dung thông báo.",
  ORG_MAINTENANCE_VERSION_CONFLICT:
    "Cấu hình chế độ bảo trì đã được cập nhật bởi quản trị viên khác.",
  ORG_MAINTENANCE_UNAVAILABLE:
    "Dịch vụ cấu hình chế độ bảo trì tạm thời gián đoạn. Vui lòng thử lại sau.",
};

function resolveErrorMessage(
  payload: ApiEnvelope<unknown> | null,
  fallback: string,
): string {
  const code = typeof payload?.code === "string" ? payload.code : null;
  if (code && MAINTENANCE_ERROR_MESSAGES[code]) {
    return MAINTENANCE_ERROR_MESSAGES[code];
  }
  if (typeof payload?.message === "string" && payload.message.trim().length > 0) {
    return payload.message.trim();
  }
  if (typeof payload?.error === "string" && payload.error.trim().length > 0) {
    return payload.error.trim();
  }
  return fallback;
}

function formatTimestamp(iso: string | null): string | null {
  if (!iso) return null;
  try {
    return new Intl.DateTimeFormat("vi-VN", {
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function MaintenanceTargetCard({
  targetKey,
  title,
  icon: Icon,
  scopeDescription,
  enabled,
  onToggle,
  message,
  onMessageChange,
  onResetDefaultMessage,
  disabled,
}: {
  targetKey: "bi" | "portal";
  title: string;
  icon: typeof ShieldAlert;
  scopeDescription: string;
  enabled: boolean;
  onToggle: (next: boolean) => void;
  message: string;
  onMessageChange: (next: string) => void;
  onResetDefaultMessage: () => void;
  disabled: boolean;
}) {
  const switchLabelId = useId();
  const switchDescId = useId();
  const textareaId = useId();
  const previewMessage = message.trim() || DEFAULT_MAINTENANCE_MESSAGE;
  const isDefaultMessage = message === DEFAULT_MAINTENANCE_MESSAGE;

  return (
    <Card className="min-w-0 flex flex-col justify-between space-y-4">
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
              <h2
                id={switchLabelId}
                className="text-base font-semibold tracking-tight text-[var(--navy)]"
              >
                {title}
              </h2>
              <Badge
                tone={enabled ? "warning" : "success"}
                dot
                dataTestId={`maintenance-status-badge-${targetKey}`}
              >
                {enabled ? "Đang bật bảo trì (503)" : "Đang hoạt động"}
              </Badge>
            </div>
            <p id={switchDescId} className="text-xs leading-relaxed text-muted sm:text-sm">
              {scopeDescription}
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-labelledby={switchLabelId}
            aria-describedby={switchDescId}
            data-testid={`maintenance-switch-${targetKey}`}
            disabled={disabled}
            onClick={() => onToggle(!enabled)}
            className={cn(
              "inline-flex min-h-11 shrink-0 items-center gap-2.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50",
              enabled
                ? "border-amber-500/45 bg-amber-500/12 text-amber-900 dark:text-amber-100"
                : "border-border bg-surface-muted/60 text-[var(--navy)] hover:bg-surface-muted",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors",
                enabled ? "bg-amber-500" : "bg-slate-300 dark:bg-slate-600",
              )}
            >
              <span
                className={cn(
                  "inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform",
                  enabled ? "translate-x-5" : "translate-x-0",
                )}
              />
            </span>
            <span className="min-w-7 text-left">{enabled ? "BẬT" : "TẮT"}</span>
          </button>
        </div>

        {/* Editable maintenance message */}
        <div className="space-y-1.5 rounded-2xl border border-border/80 bg-surface-muted/30 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor={textareaId}
              className="text-sm font-medium text-[var(--navy)]"
            >
              Thông báo bảo trì hiển thị cho người dùng
            </label>
            <span className="font-mono text-xs tabular-nums text-muted">
              {message.length}/{MAINTENANCE_MESSAGE_MAX_LENGTH}
            </span>
          </div>

          <textarea
            id={textareaId}
            data-testid={`maintenance-message-${targetKey}`}
            rows={3}
            maxLength={MAINTENANCE_MESSAGE_MAX_LENGTH}
            disabled={disabled}
            value={message}
            onChange={(e) => onMessageChange(e.target.value)}
            placeholder={DEFAULT_MAINTENANCE_MESSAGE}
            className="min-h-24 w-full resize-y rounded-xl border border-border bg-surface px-3.5 py-2.5 text-sm text-foreground placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <p className="text-xs text-muted">
              Tối đa {MAINTENANCE_MESSAGE_MAX_LENGTH} ký tự.
            </p>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid={`maintenance-reset-default-${targetKey}`}
              disabled={disabled || isDefaultMessage}
              onClick={onResetDefaultMessage}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Dùng thông báo mặc định
            </Button>
          </div>
        </div>
      </div>

      {/* Inline 503 banner preview */}
      <div
        data-testid={`maintenance-preview-${targetKey}`}
        className="space-y-2 rounded-2xl border border-dashed border-border/90 bg-surface-muted/20 p-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Xem trước banner HTTP 503
          </span>
          <Badge tone={enabled ? "warning" : "neutral"}>
            {enabled ? "Sẽ hiển thị 503" : "Đang tắt"}
          </Badge>
        </div>

        <div
          className={cn(
            "rounded-xl border px-3.5 py-3 text-sm transition-colors",
            enabled
              ? "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-100"
              : "border-border/80 bg-surface text-foreground/85",
          )}
        >
          <div className="flex items-start gap-2.5">
            <ShieldAlert
              className={cn(
                "mt-0.5 h-4 w-4 shrink-0",
                enabled ? "text-amber-600 dark:text-amber-300" : "text-muted",
              )}
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wide opacity-80">
                503 · {title} đang bảo trì
              </p>
              <p className="break-words text-sm leading-relaxed">
                {previewMessage}
              </p>
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}

/**
 * Màn hình quản trị Chế độ bảo trì độc lập cho Web BI và Cổng Việc làm (chỉ Full Admin).
 */
export function MaintenanceSettingsManager() {
  const notify = useNotify();

  const [loadState, setLoadState] = useState<LoadState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);

  const [draftBiEnabled, setDraftBiEnabled] = useState(false);
  const [draftBiMessage, setDraftBiMessage] = useState(DEFAULT_MAINTENANCE_MESSAGE);
  const [draftPortalEnabled, setDraftPortalEnabled] = useState(false);
  const [draftPortalMessage, setDraftPortalMessage] = useState(
    DEFAULT_MAINTENANCE_MESSAGE,
  );

  const [saving, setSaving] = useState(false);
  const [reloadingLatest, setReloadingLatest] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);

  const syncDraftFromState = useCallback((state: OrgMaintenanceState) => {
    setDraftBiEnabled(state.biEnabled);
    setDraftBiMessage(state.biMessage || DEFAULT_MAINTENANCE_MESSAGE);
    setDraftPortalEnabled(state.portalEnabled);
    setDraftPortalMessage(state.portalMessage || DEFAULT_MAINTENANCE_MESSAGE);
    setFormError(null);
    setConflict(null);
  }, []);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const res = await fetch("/api/admin/settings/maintenance", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        const body = (await res
          .json()
          .catch(() => null)) as ApiEnvelope<OrgMaintenanceState> | null;
        if (cancelled) return;

        if (res.status === 401 || res.status === 403) {
          setLoadState({
            kind: "denied",
            message: resolveErrorMessage(
              body,
              "Bạn không có quyền truy cập cấu hình chế độ bảo trì.",
            ),
          });
          return;
        }
        if (!res.ok || body?.ok !== true || !body.data) {
          setLoadState({
            kind: "error",
            message: resolveErrorMessage(
              body,
              "Không thể tải cấu hình chế độ bảo trì.",
            ),
          });
          return;
        }

        syncDraftFromState(body.data);
        setLoadState({ kind: "ready", data: body.data });
      } catch {
        if (cancelled) return;
        setLoadState({
          kind: "error",
          message:
            "Không thể kết nối máy chủ khi tải cấu hình chế độ bảo trì.",
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [reloadToken, syncDraftFromState]);

  const handleReload = useCallback(() => {
    setLoadState((prev) => (prev.kind === "ready" ? prev : { kind: "loading" }));
    setReloadToken((n) => n + 1);
  }, []);

  const handleReloadLatestAfterConflict = useCallback(async () => {
    setReloadingLatest(true);
    setFormError(null);
    try {
      const res = await fetch("/api/admin/settings/maintenance", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const body = (await res
        .json()
        .catch(() => null)) as ApiEnvelope<OrgMaintenanceState> | null;

      if (res.status === 401 || res.status === 403) {
        setLoadState({
          kind: "denied",
          message: resolveErrorMessage(
            body,
            "Bạn không có quyền truy cập cấu hình chế độ bảo trì.",
          ),
        });
        return;
      }
      if (!res.ok || body?.ok !== true || !body.data) {
        setFormError(resolveErrorMessage(body, "Không thể tải bản mới nhất."));
        return;
      }

      syncDraftFromState(body.data);
      setLoadState({ kind: "ready", data: body.data });
      notify.info({ title: "Đã tải cấu hình bảo trì mới nhất từ máy chủ" });
    } catch {
      setFormError("Không thể kết nối máy chủ khi tải bản mới nhất.");
    } finally {
      setReloadingLatest(false);
    }
  }, [notify, syncDraftFromState]);

  const handleDiscard = useCallback(() => {
    if (loadState.kind !== "ready") return;
    syncDraftFromState(loadState.data);
  }, [loadState, syncDraftFromState]);

  const handleSave = useCallback(async () => {
    if (loadState.kind !== "ready") return;

    const biMessage = draftBiMessage.trim();
    const portalMessage = draftPortalMessage.trim();

    if (!biMessage || biMessage.length > MAINTENANCE_MESSAGE_MAX_LENGTH) {
      setFormError(
        `Thông báo bảo trì Web BI phải từ 1 đến ${MAINTENANCE_MESSAGE_MAX_LENGTH} ký tự.`,
      );
      return;
    }
    if (!portalMessage || portalMessage.length > MAINTENANCE_MESSAGE_MAX_LENGTH) {
      setFormError(
        `Thông báo bảo trì Cổng Việc làm phải từ 1 đến ${MAINTENANCE_MESSAGE_MAX_LENGTH} ký tự.`,
      );
      return;
    }

    setFormError(null);
    setConflict(null);
    setSaving(true);

    try {
      const res = await fetch("/api/admin/settings/maintenance", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expected_version: loadState.data.version,
          bi_enabled: draftBiEnabled,
          bi_message: biMessage,
          portal_enabled: draftPortalEnabled,
          portal_message: portalMessage,
        }),
      });
      const json = (await res
        .json()
        .catch(() => null)) as ApiEnvelope<OrgMaintenanceState> | null;

      if (res.status === 401 || res.status === 403) {
        setLoadState({
          kind: "denied",
          message: resolveErrorMessage(
            json,
            "Bạn không có quyền cập nhật cấu hình chế độ bảo trì.",
          ),
        });
        return;
      }

      if (res.status === 409) {
        // Preserve unsaved draft switches and messages while surfacing server version
        setConflict({
          message: resolveErrorMessage(
            json,
            "Cấu hình chế độ bảo trì đã được cập nhật bởi quản trị viên khác.",
          ),
          currentVersion:
            typeof json?.current_version === "number" ? json.current_version : null,
        });
        return;
      }

      if (!res.ok || json?.ok !== true || !json.data) {
        setFormError(
          resolveErrorMessage(json, "Không thể lưu cấu hình chế độ bảo trì."),
        );
        return;
      }

      syncDraftFromState(json.data);
      setLoadState({ kind: "ready", data: json.data });
      notify.success({
        title: "Đã lưu cấu hình chế độ bảo trì",
        description:
          "Các thay đổi đối với Web và API có hiệu lực ngay ở request kế tiếp.",
      });
    } catch {
      setFormError("Không thể kết nối máy chủ khi lưu cấu hình chế độ bảo trì.");
    } finally {
      setSaving(false);
    }
  }, [
    draftBiEnabled,
    draftBiMessage,
    draftPortalEnabled,
    draftPortalMessage,
    loadState,
    notify,
    syncDraftFromState,
  ]);

  const isDirty = useMemo(() => {
    if (loadState.kind !== "ready") return false;
    const saved = loadState.data;
    return (
      draftBiEnabled !== saved.biEnabled ||
      draftBiMessage !== saved.biMessage ||
      draftPortalEnabled !== saved.portalEnabled ||
      draftPortalMessage !== saved.portalMessage
    );
  }, [
    draftBiEnabled,
    draftBiMessage,
    draftPortalEnabled,
    draftPortalMessage,
    loadState,
  ]);

  if (loadState.kind === "loading") {
    return (
      <PageShell dataTestId="maintenance-settings-loading">
        <PageHeader
          eyebrow="Quản trị · Vận hành"
          title="Chế độ bảo trì"
          description="Đang tải trạng thái bảo trì hệ thống..."
        />
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card className="h-72 animate-pulse bg-surface-muted/40">
            <span className="sr-only">Đang tải cấu hình bảo trì Web BI</span>
          </Card>
          <Card className="h-72 animate-pulse bg-surface-muted/40">
            <span className="sr-only">Đang tải cấu hình bảo trì Cổng Việc làm</span>
          </Card>
        </div>
      </PageShell>
    );
  }

  if (loadState.kind === "denied") {
    return (
      <PageShell dataTestId="maintenance-settings-denied">
        <PageHeader eyebrow="Quản trị · Vận hành" title="Chế độ bảo trì" />
        <Alert tone="error" role="alert" title="Không có quyền truy cập">
          <p>{loadState.message}</p>
        </Alert>
      </PageShell>
    );
  }

  if (loadState.kind === "error") {
    return (
      <PageShell dataTestId="maintenance-settings-error">
        <PageHeader
          eyebrow="Quản trị · Vận hành"
          title="Chế độ bảo trì"
          actions={
            <Button type="button" variant="secondary" onClick={handleReload}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Thử lại
            </Button>
          }
        />
        <Alert tone="error" role="alert" title="Không thể tải cấu hình">
          <p>{loadState.message}</p>
        </Alert>
      </PageShell>
    );
  }

  const saved = loadState.data;
  const isBusy = saving || reloadingLatest;
  const updatedAtLabel = formatTimestamp(saved.updatedAt);

  return (
    <PageShell dataTestId="maintenance-settings-workspace">
      <h1 className="sr-only">Chế độ bảo trì</h1>

      <Card className="space-y-4">
        <CardHeader
          title="Điều phối chế độ bảo trì hệ thống"
          description="Bật/tắt độc lập bảo trì cho Web BI và Cổng Việc làm. Thay đổi có hiệu lực ngay trên Web và API ở request kế tiếp sau khi lưu."
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="neutral" dataTestId="maintenance-version-badge">
                v{saved.version}
              </Badge>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isBusy}
                onClick={handleReload}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Tải lại
              </Button>
            </div>
          }
        />

        {updatedAtLabel || saved.updatedByName ? (
          <p className="text-xs text-muted">
            Cập nhật gần nhất
            {updatedAtLabel ? `: ${updatedAtLabel}` : ""}
            {saved.updatedByName ? ` · bởi ${saved.updatedByName}` : ""}
          </p>
        ) : null}

        {draftBiEnabled || saved.biEnabled ? (
          <StatusBanner
            tone="warning"
            role="status"
            dataTestId="maintenance-bi-admin-notice"
            title={
              draftBiEnabled
                ? "Lưu ý ngoại lệ Full Admin khi bật bảo trì Web BI"
                : "Web BI đang ở chế độ bảo trì trên máy chủ"
            }
          >
            <p>
              {draftBiEnabled ? (
                <>
                  Khi lưu bật bảo trì Web BI, thay đổi API và Web sẽ áp dụng{" "}
                  <strong>ngay lập tức ở request kế tiếp</strong>. Người dùng thông
                  thường sẽ nhận mã <code>503</code>; chỉ{" "}
                  <strong>Full Admin</strong> được phép đăng nhập lại qua{" "}
                  <code>/login?next=/admin/settings/maintenance</code> để truy cập
                  và tắt chế độ bảo trì tại màn hình này.
                </>
              ) : (
                <>
                  Bạn đang chuẩn bị tắt chế độ bảo trì Web BI. Nhấn{" "}
                  <strong>&ldquo;Lưu cấu hình&rdquo;</strong> để thay đổi API và
                  Web có hiệu lực ngay ở request kế tiếp.
                </>
              )}
            </p>
          </StatusBanner>
        ) : (
          <StatusBanner tone="info" dataTestId="maintenance-immediate-notice">
            <p>
              Mọi thay đổi sau khi nhấn <strong>&ldquo;Lưu cấu hình&rdquo;</strong>{" "}
              được áp dụng ngay ở request kế tiếp cho cả Web và API.
            </p>
          </StatusBanner>
        )}

        {conflict ? (
          <Alert
            tone="warning"
            role="alert"
            title="Xung đột phiên bản cấu hình (409)"
          >
            <div data-testid="maintenance-conflict-banner" className="space-y-2">
              <p>{conflict.message}</p>
              {conflict.currentVersion !== null ? (
                <p className="font-mono text-xs">
                  Phiên bản mới nhất trên máy chủ: v{conflict.currentVersion}
                </p>
              ) : null}
              <p className="text-xs">
                Các công tắc và nội dung thông báo bạn đang soạn vẫn được giữ
                nguyên. Nhấn &ldquo;Tải bản mới nhất&rdquo; để đồng bộ lại trạng
                thái máy chủ.
              </p>
              <div className="pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="maintenance-reload-latest"
                  loading={reloadingLatest}
                  disabled={reloadingLatest}
                  onClick={handleReloadLatestAfterConflict}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Tải bản mới nhất
                </Button>
              </div>
            </div>
          </Alert>
        ) : null}

        {formError ? (
          <Alert tone="error" role="alert" title="Không thể cập nhật chế độ bảo trì">
            <p data-testid="maintenance-form-error">{formError}</p>
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <MaintenanceTargetCard
            targetKey="bi"
            title="Web BI"
            icon={ShieldAlert}
            scopeDescription="Áp dụng cho Web BI và app BI Android/iOS; ngoại lệ chỉ cho Full Admin đăng nhập và quản lý tại màn hình này"
            enabled={draftBiEnabled}
            onToggle={(next) => {
              setFormError(null);
              setDraftBiEnabled(next);
            }}
            message={draftBiMessage}
            onMessageChange={(next) => {
              setFormError(null);
              setDraftBiMessage(next);
            }}
            onResetDefaultMessage={() => {
              setFormError(null);
              setDraftBiMessage(DEFAULT_MAINTENANCE_MESSAGE);
            }}
            disabled={isBusy}
          />

          <MaintenanceTargetCard
            targetKey="portal"
            title="Cổng Việc làm"
            icon={Globe2}
            scopeDescription="Áp dụng cho website Việc làm, Cổng NLĐ, Cổng Vendor/CTV và app Việc làm Android/iOS"
            enabled={draftPortalEnabled}
            onToggle={(next) => {
              setFormError(null);
              setDraftPortalEnabled(next);
            }}
            message={draftPortalMessage}
            onMessageChange={(next) => {
              setFormError(null);
              setDraftPortalMessage(next);
            }}
            onResetDefaultMessage={() => {
              setFormError(null);
              setDraftPortalMessage(DEFAULT_MAINTENANCE_MESSAGE);
            }}
            disabled={isBusy}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border/70 pt-4">
          <p className="text-xs text-muted">
            {isDirty
              ? "Có thay đổi chưa lưu."
              : "Cấu hình hiện tại khớp với máy chủ."}
          </p>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              type="button"
              variant="secondary"
              data-testid="maintenance-discard-btn"
              disabled={isBusy || !isDirty}
              onClick={handleDiscard}
            >
              <Undo2 className="h-4 w-4" aria-hidden="true" />
              Hủy thay đổi
            </Button>
            <Button
              type="button"
              variant="primary"
              data-testid="maintenance-save-btn"
              loading={saving}
              disabled={isBusy || !isDirty}
              onClick={handleSave}
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              {saving ? "Đang lưu..." : "Lưu cấu hình"}
            </Button>
          </div>
        </div>
      </Card>
    </PageShell>
  );
}
