"use client";

import { useCallback, useEffect, useId, useMemo, useState, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  Globe2,
  History,
  Image as ImageIcon,
  Monitor,
  MoonStar,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Sparkles,
  Sun,
  Undo2,
  Upload,
} from "lucide-react";

import { BrandingRevisionDeleteButton } from "@/components/admin/branding-revision-delete-button";
import {
  BrandingRevisionHistoryMore,
  useBrandingRevisionHistory,
} from "@/components/admin/branding-revision-history";
import { PortalBrandLogo } from "@/components/portal/portal-brand-logo";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { useNotify } from "@/components/ui/notify-provider";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import { LOGO_MAX_BYTES, type UploadedBrandingAsset } from "@/lib/appearance/contract";
import {
  DEFAULT_PORTAL_APP_TITLE,
  DEFAULT_PORTAL_BRANDING,
  DEFAULT_PORTAL_BRAND_NAME,
  DEFAULT_PORTAL_LOGO_SRC,
  DEFAULT_PORTAL_SLOGAN,
  DEFAULT_PORTAL_SUPPORT_HOTLINE,
  PORTAL_APP_TITLE_MAX_LENGTH,
  PORTAL_BRAND_NAME_MAX_LENGTH,
  PORTAL_SLOGAN_MAX_LENGTH,
  PORTAL_SUPPORT_HOTLINE_MAX_LENGTH,
  resolvePortalLoginDocumentTitle,
  type AdminPortalBrandingSettingsPayload,
  type PortalBrandingMutationBody,
  type PortalBrandingRevisionSummary,
  type PublicPortalBranding,
} from "@/lib/portal/portal-branding-contract";
import { cn } from "@/lib/utils";

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; data: AdminPortalBrandingSettingsPayload }
  | { kind: "denied"; message: string }
  | { kind: "error"; message: string };

type ConflictState = {
  message: string;
  currentVersion: number | null;
};

type UploadedLogoMeta = {
  fileName: string;
  width: number | null;
  height: number | null;
  byteSize: number;
  mimeType: string;
};

type ApiEnvelope<T> = {
  ok?: boolean;
  data?: T;
  code?: string;
  message?: string;
  error?: string;
  current_version?: number;
};

type PreviewViewport = "desktop" | "mobile";

const PORTAL_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  ACTOR_NOT_AVAILABLE: "Tài khoản không khả dụng hoặc chưa được cấp quyền truy cập.",
  FORBIDDEN:
    "Chỉ Quản trị viên toàn quyền (Full Admin) mới được phép cấu hình thương hiệu cổng Việc làm.",
  CSRF_REJECTED: "Yêu cầu bị từ chối do kiểm tra bảo mật phiên. Vui lòng tải lại trang.",
  INVALID_JSON: "Dữ liệu gửi lên không đúng cú pháp JSON.",
  BODY_TOO_LARGE: "Kích thước dữ liệu gửi lên vượt quá giới hạn cho phép.",
  PORTAL_BRANDING_VALIDATION_ERROR:
    "Dữ liệu cấu hình chưa hợp lệ. Vui lòng kiểm tra lại các trường nhập.",
  PORTAL_BRANDING_ASSET_INVALID:
    "Logo không hợp lệ. Chỉ chấp nhận tệp PNG hoặc WebP kích thước 16–4096 px.",
  PORTAL_BRANDING_ASSET_NOT_FOUND:
    "Không tìm thấy logo đã tải lên. Vui lòng tải lại ảnh mới.",
  PORTAL_BRANDING_REVISION_NOT_FOUND:
    "Không tìm thấy phiên bản thương hiệu cần khôi phục.",
  PORTAL_BRANDING_VERSION_CONFLICT:
    "Cấu hình thương hiệu cổng Việc làm đã được cập nhật bởi quản trị viên khác.",
  PORTAL_BRANDING_UNAVAILABLE:
    "Dịch vụ cấu hình thương hiệu cổng Việc làm tạm thời gián đoạn. Vui lòng thử lại sau.",
  BRANDING_ASSET_INVALID:
    "Tệp ảnh không hợp lệ hoặc vượt quá kích thước/định dạng cho phép.",
  BRANDING_ASSET_TOO_LARGE: "Dung lượng tệp vượt quá giới hạn tối đa cho phép.",
  BRANDING_STORAGE_UNAVAILABLE:
    "Kho lưu trữ tệp nhận diện tạm thời không khả dụng. Vui lòng thử lại sau.",
};

function resolveErrorMessage(payload: ApiEnvelope<unknown> | null, fallback: string): string {
  const code = typeof payload?.code === "string" ? payload.code : null;
  if (code && PORTAL_ERROR_MESSAGES[code]) {
    return PORTAL_ERROR_MESSAGES[code];
  }
  if (typeof payload?.message === "string" && payload.message.trim().length > 0) {
    return payload.message.trim();
  }
  if (typeof payload?.error === "string" && payload.error.trim().length > 0) {
    return payload.error.trim();
  }
  return fallback;
}

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatTimestamp(iso: string): string {
  try {
    return new Intl.DateTimeFormat("vi-VN", {
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function PortalLivePreviewPanel({
  brandName,
  appTitle,
  slogan,
  logoUrl,
  isDefaultPreview,
  isDirty,
}: {
  brandName: string;
  appTitle: string;
  slogan: string;
  logoUrl: string;
  isDefaultPreview: boolean;
  isDirty: boolean;
}) {
  const [viewport, setViewport] = useState<PreviewViewport>("desktop");
  const [nightNoel, setNightNoel] = useState(false);

  const previewBranding: PublicPortalBranding = {
    ...DEFAULT_PORTAL_BRANDING,
    brandName,
    appTitle,
    slogan,
    logoUrl,
    isDefault: isDefaultPreview,
  };
  const loginTabTitle = resolvePortalLoginDocumentTitle(previewBranding);

  return (
    <Card className="min-w-0 space-y-4 xl:col-span-5 xl:sticky xl:top-20">
      <CardHeader
        title="Xem trước trực tiếp cổng Việc làm"
        description="Kiểm tra hiển thị trên tiêu đề tab, trang chủ 3D/2D và màn Đăng nhập Việc làm trước khi xuất bản."
        action={
          <Badge
            tone={isDirty ? "warning" : "success"}
            dot
            dataTestId="portal-branding-preview-state"
          >
            {isDirty
              ? "Bản nháp xem trước (chỉ Full Admin thấy trước khi Áp dụng)"
              : "Đang xuất bản"}
          </Badge>
        }
      />

      {/* Preview controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border/80 bg-surface-muted/40 p-2">
        <div
          role="tablist"
          aria-label="Khung thiết bị xem trước"
          className="inline-flex items-center gap-1 rounded-full bg-surface p-1 shadow-2xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewport === "desktop"}
            data-testid="portal-preview-tab-desktop"
            onClick={() => setViewport("desktop")}
            className={cn(
              "inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              viewport === "desktop"
                ? "bg-primary text-on-primary shadow-2xs"
                : "text-muted hover:text-[var(--navy)]",
            )}
          >
            <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Mẫu Desktop</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewport === "mobile"}
            data-testid="portal-preview-tab-mobile"
            onClick={() => setViewport("mobile")}
            className={cn(
              "inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              viewport === "mobile"
                ? "bg-primary text-on-primary shadow-2xs"
                : "text-muted hover:text-[var(--navy)]",
            )}
          >
            <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Mẫu Mobile (390px)</span>
          </button>
        </div>

        <button
          type="button"
          aria-pressed={nightNoel}
          data-testid="portal-preview-night-noel-toggle"
          onClick={() => setNightNoel((v) => !v)}
          className={cn(
            "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            nightNoel
              ? "border-indigo-400/50 bg-slate-900 text-amber-200"
              : "border-border bg-surface text-[var(--navy)] hover:bg-surface-muted",
          )}
        >
          {nightNoel ? (
            <MoonStar className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Sun className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>Xem trước nền Đêm / Noel</span>
        </button>
      </div>

      {/* Browser tabs preview */}
      <div className="space-y-2 rounded-2xl border border-border/80 bg-surface-muted/30 p-3">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted">
          Tiêu đề tab trình duyệt
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="flex items-center gap-2 rounded-xl border border-border/80 bg-surface px-3 py-2 text-xs shadow-2xs">
            <Globe2 className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[10px] text-muted">Trang chủ / Cổng Việc làm</p>
              <p
                data-testid="portal-preview-tab-title"
                className="truncate font-semibold text-foreground"
                title={appTitle}
              >
                {appTitle}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-border/80 bg-surface px-3 py-2 text-xs shadow-2xs">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[10px] text-muted">Đăng nhập Việc làm</p>
              <p
                data-testid="portal-preview-login-tab-title"
                className="truncate font-semibold text-foreground"
                title={loginTabTitle}
              >
                {loginTabTitle}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Desktop vs Mobile 390px mockups */}
      {viewport === "desktop" ? (
        <div data-testid="portal-preview-desktop" className="space-y-3">
          {/* Desktop 3D/2D Topbar Pill Preview */}
          <div
            className={cn(
              "relative overflow-hidden rounded-2xl border p-4 transition-colors",
              nightNoel
                ? "border-slate-700 bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 text-slate-100"
                : "border-sky-200/80 bg-gradient-to-br from-sky-50 via-white to-indigo-50 text-slate-900",
            )}
          >
            {nightNoel ? (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 opacity-60"
                style={{
                  backgroundImage:
                    "radial-gradient(2px 2px at 18% 22%, rgba(255,255,255,0.85) 50%, transparent 100%), radial-gradient(1.5px 1.5px at 54% 16%, rgba(255,255,255,0.7) 50%, transparent 100%), radial-gradient(2px 2px at 84% 30%, rgba(255,255,255,0.8) 50%, transparent 100%)",
                }}
              />
            ) : null}

            <p
              className={cn(
                "mb-2 text-[11px] font-medium",
                nightNoel ? "text-slate-300" : "text-slate-600",
              )}
            >
              Header trang chủ 3D / 2D (Desktop)
            </p>

            <div
              className={cn(
                "relative flex items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 backdrop-blur-md shadow-sm",
                nightNoel
                  ? "border-slate-700/90 bg-slate-900/85 text-slate-100"
                  : "border-slate-200/90 bg-white/92 text-slate-900",
              )}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="relative shrink-0">
                  <PortalBrandLogo
                    src={logoUrl}
                    fallbackSrc={DEFAULT_PORTAL_LOGO_SRC}
                    alt={brandName}
                    className="h-8 w-auto max-w-[120px] object-contain"
                  />
                  {nightNoel ? (
                    <span
                      aria-hidden="true"
                      className="absolute -right-1.5 -top-1.5 text-[11px] leading-none"
                    >
                      🎄
                    </span>
                  ) : null}
                </div>
                <div className="min-w-0">
                  <p
                    data-testid="portal-preview-brand-name"
                    className="truncate text-sm font-semibold leading-tight"
                  >
                    {brandName}
                  </p>
                  <p
                    data-testid="portal-preview-slogan"
                    className={cn(
                      "truncate text-[11px] font-medium",
                      nightNoel ? "text-slate-300" : "text-slate-500",
                    )}
                  >
                    {slogan}
                  </p>
                </div>
              </div>

              <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
                <span
                  className={cn(
                    "rounded-full px-2.5 py-1 text-[11px] font-semibold",
                    nightNoel
                      ? "bg-sky-500/20 text-sky-200"
                      : "bg-sky-600 text-white",
                  )}
                >
                  3D
                </span>
                <span
                  className={cn(
                    "rounded-full border px-2 py-1 text-[11px]",
                    nightNoel
                      ? "border-slate-700 bg-slate-800 text-slate-200"
                      : "border-slate-200 bg-slate-50 text-slate-600",
                  )}
                >
                  {nightNoel ? "🌙" : "☀️"}
                </span>
              </div>
            </div>
          </div>

          {/* Desktop Public Jobs Login Header Pill Preview */}
          <div
            className={cn(
              "rounded-2xl border p-4 transition-colors",
              nightNoel
                ? "border-amber-500/30 bg-gradient-to-br from-[#2a1014] via-[#3c1519] to-[#1a1e2e] text-amber-50"
                : "border-stone-200 bg-[#f2f5f3] text-[#7a3a2c]",
            )}
          >
            <p
              className={cn(
                "mb-2 text-[11px] font-medium",
                nightNoel ? "text-amber-200/80" : "text-[#6e5e59]",
              )}
            >
              Header trang Đăng nhập Việc làm (NLĐ / Đối tác)
            </p>
            <div
              className={cn(
                "flex items-center justify-between gap-3 rounded-2xl border px-3.5 py-3",
                nightNoel
                  ? "border-amber-400/30 bg-black/25"
                  : "border-[#7a3a2c]/15 bg-white/85",
              )}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <PortalBrandLogo
                  src={logoUrl}
                  fallbackSrc={DEFAULT_PORTAL_LOGO_SRC}
                  alt={brandName}
                  className="h-8 w-auto max-w-[120px] object-contain shrink-0"
                />
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold leading-tight">{brandName}</p>
                  <p
                    className={cn(
                      "truncate text-[11px]",
                      nightNoel ? "text-amber-200/80" : "text-[#6e5e59]",
                    )}
                  >
                    Đăng nhập bằng CCCD hoặc Mã Vendor/CTV
                  </p>
                </div>
              </div>
              <span
                className={cn(
                  "shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold",
                  nightNoel
                    ? "bg-amber-300/20 text-amber-100"
                    : "bg-[#7a3a2c]/10 text-[#7a3a2c]",
                )}
              >
                Việc làm
              </span>
            </div>
          </div>
        </div>
      ) : (
        /* Mobile 390px preview */
        <div
          data-testid="portal-preview-mobile"
          className="mx-auto w-full max-w-[390px] space-y-3 rounded-[26px] border-2 border-border bg-surface-muted/40 p-3 shadow-sm"
        >
          <div className="flex items-center justify-between px-1 text-[10px] font-medium text-muted">
            <span>Khung Mobile 390px</span>
            <span>{nightNoel ? "Đêm / Noel" : "Ban ngày"}</span>
          </div>

          <div
            className={cn(
              "rounded-2xl border p-3 transition-colors",
              nightNoel
                ? "border-slate-700 bg-slate-950 text-slate-100"
                : "border-sky-200 bg-gradient-to-b from-sky-50 to-white text-slate-900",
            )}
          >
            <div
              className={cn(
                "flex items-center gap-2 rounded-xl border px-2.5 py-2",
                nightNoel
                  ? "border-slate-700 bg-slate-900/90"
                  : "border-slate-200 bg-white/95",
              )}
            >
              <PortalBrandLogo
                src={logoUrl}
                fallbackSrc={DEFAULT_PORTAL_LOGO_SRC}
                alt={brandName}
                className="h-7 w-auto max-w-[96px] shrink-0 object-contain"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold leading-tight">{brandName}</p>
                <p
                  className={cn(
                    "truncate text-[10px]",
                    nightNoel ? "text-slate-300" : "text-slate-500",
                  )}
                >
                  {slogan}
                </p>
              </div>
            </div>
          </div>

          <div
            className={cn(
              "rounded-2xl border p-3 transition-colors",
              nightNoel
                ? "border-amber-500/30 bg-[#2a1014] text-amber-50"
                : "border-stone-200 bg-[#f2f5f3] text-[#7a3a2c]",
            )}
          >
            <p className="mb-1.5 text-[10px] font-medium opacity-80">Đăng nhập Việc làm</p>
            <div
              className={cn(
                "flex items-center gap-2 rounded-xl border px-2.5 py-2",
                nightNoel
                  ? "border-amber-400/30 bg-black/25"
                  : "border-[#7a3a2c]/15 bg-white/90",
              )}
            >
              <PortalBrandLogo
                src={logoUrl}
                fallbackSrc={DEFAULT_PORTAL_LOGO_SRC}
                alt={brandName}
                className="h-7 w-auto max-w-[96px] shrink-0 object-contain"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-bold leading-tight">{brandName}</p>
                <p className="truncate text-[10px] opacity-80">{loginTabTitle}</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

function PortalRevisionHistoryList({
  revisions,
  restoringRevisionId,
  deletingRevisionId,
  historyHeadingId,
  history,
  disabled,
  onRestore,
  onDelete,
}: {
  revisions: PortalBrandingRevisionSummary[];
  restoringRevisionId: string | null;
  deletingRevisionId: string | null;
  historyHeadingId: string;
  history: ReturnType<typeof useBrandingRevisionHistory<PortalBrandingRevisionSummary>>;
  disabled: boolean;
  onRestore: (revisionId: string, revisionNumber: number) => void;
  onDelete: (revisionId: string, revisionNumber: number) => void;
}) {
  return (
    <div className="space-y-3 border-t border-border/70 pt-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-primary" aria-hidden="true" />
          <h3 id={historyHeadingId} tabIndex={-1} className="text-sm font-semibold text-[var(--navy)]">
            Lịch sử phiên bản
          </h3>
        </div>
        <span className="text-xs text-muted">{revisions.length} phiên bản</span>
      </div>

      {revisions.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-3 text-sm text-muted">
          Chưa có lịch sử chỉnh sửa thương hiệu cổng Việc làm.
        </p>
      ) : (
        <ul className="space-y-2.5" data-testid="portal-branding-revisions">
          {revisions.map((rev) => {
            const isRestoringThis = restoringRevisionId === rev.revisionId;
            return (
              <li
                key={rev.revisionId}
                className={cn(
                  "flex flex-col gap-3 rounded-2xl border p-3.5 sm:flex-row sm:items-center sm:justify-between",
                  rev.isActive
                    ? "border-primary/40 bg-primary/5"
                    : "border-border/80 bg-surface",
                )}
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <div className="flex h-11 w-14 shrink-0 items-center justify-center rounded-xl border border-border/70 bg-surface-muted/40 p-1.5">
                    <PortalBrandLogo
                      src={rev.logoUrl}
                      fallbackSrc={DEFAULT_PORTAL_LOGO_SRC}
                      alt={`Logo phiên bản #${rev.revisionNumber}`}
                      className="max-h-8 w-auto max-w-full object-contain"
                    />
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[var(--navy)]">
                        #{rev.revisionNumber}
                      </span>
                      <span className="truncate text-sm font-semibold text-foreground">
                        {rev.brandName}
                      </span>
                      {rev.isActive ? (
                        <Badge tone="success" dot>
                          Đang áp dụng
                        </Badge>
                      ) : null}
                      {rev.isDefault ? (
                        <Badge tone="neutral">Mặc định</Badge>
                      ) : null}
                    </div>
                    <p className="truncate text-xs text-muted">
                      Tiêu đề tab: {rev.appTitle} · Slogan: {rev.slogan}
                    </p>
                    <p className="text-xs text-muted">
                      {formatTimestamp(rev.createdAt)}
                      {rev.createdByName ? ` · ${rev.createdByName}` : ""}
                    </p>
                  </div>
                </div>

                {!rev.isActive ? (
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 shrink-0"
                      loading={isRestoringThis}
                      disabled={disabled}
                      onClick={() => onRestore(rev.revisionId, rev.revisionNumber)}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      {isRestoringThis ? "Đang khôi phục..." : "Khôi phục bản này"}
                    </Button>
                    <BrandingRevisionDeleteButton
                      revision={rev}
                      disabled={disabled}
                      loading={deletingRevisionId === rev.revisionId}
                      historyHeadingId={historyHeadingId}
                      onDelete={() => onDelete(rev.revisionId, rev.revisionNumber)}
                    />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <BrandingRevisionHistoryMore history={history} disabled={disabled} />
    </div>
  );
}

/**
 * Workspace cấu hình thương hiệu độc lập cho Cổng Việc làm công khai (chỉ Full Admin).
 */
export function PortalBrandingManager() {
  const router = useRouter();
  const notify = useNotify();

  const brandNameId = useId();
  const appTitleId = useId();
  const sloganId = useId();
  const supportHotlineId = useId();
  const logoInputId = useId();

  const [loadState, setLoadState] = useState<LoadState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);
  const savedSettings = loadState.kind === "ready" ? loadState.data : undefined;
  const history = useBrandingRevisionHistory(
    "/api/admin/settings/portal-branding",
    savedSettings?.active.version,
    savedSettings?.revisions,
  );

  // Independent draft state for Public Jobs Portal (never touches BI Appearance preview)
  const [draftBrandName, setDraftBrandName] = useState(DEFAULT_PORTAL_BRAND_NAME);
  const [draftAppTitle, setDraftAppTitle] = useState(DEFAULT_PORTAL_APP_TITLE);
  const [draftSlogan, setDraftSlogan] = useState(DEFAULT_PORTAL_SLOGAN);
  const [draftSupportHotline, setDraftSupportHotline] = useState(
    DEFAULT_PORTAL_SUPPORT_HOTLINE,
  );
  const [draftLogoAssetId, setDraftLogoAssetId] = useState<string | null>(null);
  const [draftLogoUrl, setDraftLogoUrl] = useState(DEFAULT_PORTAL_LOGO_SRC);
  const [logoMeta, setLogoMeta] = useState<UploadedLogoMeta | null>(null);

  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restoringRevisionId, setRestoringRevisionId] = useState<string | null>(null);
  const [deletingRevisionId, setDeletingRevisionId] = useState<string | null>(null);
  const historyHeadingId = useId();
  const [reloadingLatest, setReloadingLatest] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);

  const syncDraftFromPayload = useCallback((payload: AdminPortalBrandingSettingsPayload) => {
    setDraftBrandName(payload.active.brandName);
    setDraftAppTitle(payload.active.appTitle);
    setDraftSlogan(payload.active.slogan);
    setDraftSupportHotline(
      payload.active.supportHotline ?? DEFAULT_PORTAL_SUPPORT_HOTLINE,
    );
    setDraftLogoAssetId(payload.active.logoAssetId);
    setDraftLogoUrl(payload.active.logoUrl || DEFAULT_PORTAL_LOGO_SRC);
    setLogoMeta(null);
    setFormError(null);
    setConflict(null);
  }, []);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const res = await fetch("/api/admin/settings/portal-branding", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        const body = (await res.json().catch(() => null)) as ApiEnvelope<AdminPortalBrandingSettingsPayload> | null;
        if (cancelled) return;

        if (res.status === 401 || res.status === 403) {
          setLoadState({
            kind: "denied",
            message: resolveErrorMessage(
              body,
              "Bạn không có quyền truy cập cấu hình thương hiệu cổng Việc làm.",
            ),
          });
          return;
        }
        if (!res.ok || body?.ok !== true || !body.data) {
          setLoadState({
            kind: "error",
            message: resolveErrorMessage(
              body,
              "Không thể tải cấu hình thương hiệu cổng Việc làm.",
            ),
          });
          return;
        }
        syncDraftFromPayload(body.data);
        setLoadState({ kind: "ready", data: body.data });
      } catch {
        if (cancelled) return;
        setLoadState({
          kind: "error",
          message: "Không thể kết nối máy chủ khi tải cấu hình thương hiệu cổng Việc làm.",
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [reloadToken, syncDraftFromPayload]);

  const handleReload = useCallback(() => {
    setLoadState((prev) => (prev.kind === "ready" ? prev : { kind: "loading" }));
    setReloadToken((n) => n + 1);
  }, []);

  const handleReloadLatestAfterConflict = useCallback(async () => {
    setReloadingLatest(true);
    setFormError(null);
    try {
      const res = await fetch("/api/admin/settings/portal-branding", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const body = (await res.json().catch(() => null)) as ApiEnvelope<AdminPortalBrandingSettingsPayload> | null;

      if (res.status === 401 || res.status === 403) {
        setLoadState({
          kind: "denied",
          message: resolveErrorMessage(
            body,
            "Bạn không có quyền truy cập cấu hình thương hiệu cổng Việc làm.",
          ),
        });
        return;
      }
      if (!res.ok || body?.ok !== true || !body.data) {
        setFormError(resolveErrorMessage(body, "Không thể tải bản mới nhất."));
        return;
      }
      syncDraftFromPayload(body.data);
      setLoadState({ kind: "ready", data: body.data });
      notify.info({ title: "Đã tải bản cấu hình mới nhất từ máy chủ" });
    } catch {
      setFormError("Không thể kết nối máy chủ khi tải bản mới nhất.");
    } finally {
      setReloadingLatest(false);
    }
  }, [notify, syncDraftFromPayload]);

  const handleLogoUpload = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;

      setFormError(null);
      if (file.size > LOGO_MAX_BYTES) {
        setFormError(
          `Tệp logo vượt quá dung lượng tối đa (${formatByteSize(LOGO_MAX_BYTES)}).`,
        );
        return;
      }

      setUploadingLogo(true);
      try {
        const formData = new FormData();
        formData.set("kind", "portal_logo");
        formData.set("file", file);

        const res = await fetch("/api/admin/settings/appearance/assets", {
          method: "POST",
          credentials: "same-origin",
          body: formData,
        });
        const body = (await res.json().catch(() => null)) as ApiEnvelope<UploadedBrandingAsset> | null;

        if (!res.ok || body?.ok !== true || !body.data) {
          setFormError(resolveErrorMessage(body, "Tải lên logo cổng Việc làm thất bại."));
          return;
        }

        const uploaded = body.data;
        setDraftLogoAssetId(uploaded.assetId);
        setDraftLogoUrl(uploaded.url);
        setLogoMeta({
          fileName: file.name,
          width: uploaded.width,
          height: uploaded.height,
          byteSize: uploaded.byteSize,
          mimeType: uploaded.mimeType,
        });
        notify.success({
          title: "Đã tải lên logo bản nháp",
          description: 'Xem trước ở khung bên cạnh và nhấn "Áp dụng" để xuất bản.',
        });
      } catch {
        setFormError("Mất kết nối khi tải lên logo cổng Việc làm.");
      } finally {
        setUploadingLogo(false);
      }
    },
    [notify],
  );

  const handleUseDefaultLogo = useCallback(() => {
    setFormError(null);
    setDraftLogoAssetId(null);
    setDraftLogoUrl(DEFAULT_PORTAL_LOGO_SRC);
    setLogoMeta(null);
  }, []);

  const handleDiscardDraft = useCallback(() => {
    if (loadState.kind !== "ready") return;
    syncDraftFromPayload(loadState.data);
  }, [loadState, syncDraftFromPayload]);

  const submitMutation = useCallback(
    async (
      bodyPayload: PortalBrandingMutationBody,
      successMessage: string,
    ) => {
      const res = await fetch("/api/admin/settings/portal-branding", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyPayload),
      });
      const json = (await res.json().catch(() => null)) as ApiEnvelope<AdminPortalBrandingSettingsPayload> | null;

      if (res.status === 409 && json?.code !== "PORTAL_BRANDING_REVISION_ACTIVE") {
        // Preserve current unsaved draft values while surfacing latest server version
        setConflict({
          message: resolveErrorMessage(
            json,
            "Cấu hình thương hiệu cổng Việc làm đã được cập nhật ở nơi khác.",
          ),
          currentVersion:
            typeof json?.current_version === "number" ? json.current_version : null,
        });
        return;
      }

      if (!res.ok || json?.ok !== true || !json.data) {
        setFormError(
          resolveErrorMessage(json, "Không thể cập nhật thương hiệu cổng Việc làm."),
        );
        return;
      }

      const updated = json.data;
      if (bodyPayload.action !== "delete") syncDraftFromPayload(updated);
      setLoadState({ kind: "ready", data: updated });
      if (bodyPayload.action !== "delete") router.refresh();
      notify.success({ title: successMessage });
    },
    [notify, router, syncDraftFromPayload],
  );

  const handleApply = useCallback(async () => {
    if (loadState.kind !== "ready") return;
    const brandName = draftBrandName.trim();
    const appTitle = draftAppTitle.trim();
    const slogan = draftSlogan.trim();
    const supportHotline = draftSupportHotline.trim();

    if (!brandName || brandName.length > PORTAL_BRAND_NAME_MAX_LENGTH) {
      setFormError(`Tên hiển thị phải từ 1 đến ${PORTAL_BRAND_NAME_MAX_LENGTH} ký tự.`);
      return;
    }
    if (!appTitle || appTitle.length > PORTAL_APP_TITLE_MAX_LENGTH) {
      setFormError(`Tiêu đề tab phải từ 1 đến ${PORTAL_APP_TITLE_MAX_LENGTH} ký tự.`);
      return;
    }
    if (!slogan || slogan.length > PORTAL_SLOGAN_MAX_LENGTH) {
      setFormError(`Slogan dưới logo phải từ 1 đến ${PORTAL_SLOGAN_MAX_LENGTH} ký tự.`);
      return;
    }
    if (
      supportHotline.length > PORTAL_SUPPORT_HOTLINE_MAX_LENGTH ||
      /[\u0000-\u001f\u007f]/.test(supportHotline)
    ) {
      setFormError(
        `Hotline hỗ trợ tối đa ${PORTAL_SUPPORT_HOTLINE_MAX_LENGTH} ký tự và không chứa ký tự điều khiển.`,
      );
      return;
    }

    setFormError(null);
    setConflict(null);
    setSaving(true);
    try {
      await submitMutation(
        {
          action: "apply",
          expected_version: loadState.data.active.version,
          brand_name: brandName,
          app_title: appTitle,
          slogan,
          support_hotline: supportHotline,
          logo_asset_id: draftLogoAssetId,
        },
        "Đã áp dụng thương hiệu mới cho cổng Việc làm",
      );
    } catch {
      setFormError("Không thể kết nối máy chủ khi lưu thương hiệu cổng Việc làm.");
    } finally {
      setSaving(false);
    }
  }, [
    draftAppTitle,
    draftBrandName,
    draftLogoAssetId,
    draftSlogan,
    draftSupportHotline,
    loadState,
    submitMutation,
  ]);

  const handleRestoreRevision = useCallback(
    async (revisionId: string | null, successTitle: string) => {
      if (loadState.kind !== "ready") return;
      setFormError(null);
      setConflict(null);
      setRestoringRevisionId(revisionId ?? "default");
      const expected_version = loadState.data.active.version;
      try {
        await submitMutation(
          revisionId === null
            ? {
                action: "apply",
                expected_version,
                brand_name: DEFAULT_PORTAL_BRAND_NAME,
                app_title: DEFAULT_PORTAL_APP_TITLE,
                slogan: DEFAULT_PORTAL_SLOGAN,
                support_hotline: DEFAULT_PORTAL_SUPPORT_HOTLINE,
                logo_asset_id: null,
              }
            : { action: "restore", expected_version, target_revision_id: revisionId },
          successTitle,
        );
      } catch {
        setFormError("Không thể kết nối máy chủ khi khôi phục phiên bản.");
      } finally {
        setRestoringRevisionId(null);
      }
    },
    [loadState, submitMutation],
  );

  const handleDeleteRevision = useCallback(
    async (revisionId: string, revisionNumber: number) => {
      if (loadState.kind !== "ready" || loadState.data.active.revisionId === revisionId) return;
      setFormError(null);
      setConflict(null);
      setDeletingRevisionId(revisionId);
      try {
        await submitMutation(
          {
            action: "delete",
            expected_version: loadState.data.active.version,
            target_revision_id: revisionId,
          },
          `Đã xóa phiên bản #${revisionNumber}`,
        );
      } catch {
        setFormError("Không thể kết nối máy chủ khi xóa phiên bản.");
      } finally {
        setDeletingRevisionId(null);
      }
    },
    [loadState, submitMutation],
  );

  const isDirty = useMemo(() => {
    if (loadState.kind !== "ready") return false;
    const { active } = loadState.data;
    return (
      draftBrandName !== active.brandName ||
      draftAppTitle !== active.appTitle ||
      draftSlogan !== active.slogan ||
      draftSupportHotline !== (active.supportHotline ?? DEFAULT_PORTAL_SUPPORT_HOTLINE) ||
      draftLogoAssetId !== active.logoAssetId
    );
  }, [
    draftAppTitle,
    draftBrandName,
    draftLogoAssetId,
    draftSlogan,
    draftSupportHotline,
    loadState,
  ]);

  const previewBrandName = draftBrandName.trim() || DEFAULT_PORTAL_BRAND_NAME;
  const previewAppTitle = draftAppTitle.trim() || DEFAULT_PORTAL_APP_TITLE;
  const previewSlogan = draftSlogan.trim() || DEFAULT_PORTAL_SLOGAN;
  const previewSupportHotline = draftSupportHotline.trim();
  const isDefaultPreview =
    draftLogoAssetId === null &&
    previewBrandName === DEFAULT_PORTAL_BRAND_NAME &&
    previewAppTitle === DEFAULT_PORTAL_APP_TITLE &&
    previewSlogan === DEFAULT_PORTAL_SLOGAN &&
    previewSupportHotline === DEFAULT_PORTAL_SUPPORT_HOTLINE;

  if (loadState.kind === "loading") {
    return (
      <PageShell dataTestId="portal-branding-loading">
        <PageHeader
          eyebrow="Quản trị · Cài đặt"
          title="Thương hiệu cổng Việc làm"
          description="Đang tải cấu hình thương hiệu cổng Việc làm công khai..."
        />
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <Card className="h-80 animate-pulse bg-surface-muted/40 xl:col-span-7">
            <span className="sr-only">Đang tải biểu mẫu thương hiệu cổng Việc làm</span>
          </Card>
          <Card className="h-80 animate-pulse bg-surface-muted/40 xl:col-span-5">
            <span className="sr-only">Đang tải khung xem trước cổng Việc làm</span>
          </Card>
        </div>
      </PageShell>
    );
  }

  if (loadState.kind === "denied") {
    return (
      <PageShell dataTestId="portal-branding-denied">
        <PageHeader
          eyebrow="Quản trị · Cài đặt"
          title="Thương hiệu cổng Việc làm"
        />
        <Alert tone="error" role="alert" title="Không có quyền truy cập">
          <p>{loadState.message}</p>
        </Alert>
      </PageShell>
    );
  }

  if (loadState.kind === "error") {
    return (
      <PageShell dataTestId="portal-branding-error">
        <PageHeader
          eyebrow="Quản trị · Cài đặt"
          title="Thương hiệu cổng Việc làm"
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

  const { active, defaultRevisionId } = loadState.data;
  const isBusy =
    uploadingLogo || saving || restoringRevisionId !== null || deletingRevisionId !== null || reloadingLatest;

  return (
    <PageShell dataTestId="portal-branding-workspace">
      <h1 className="sr-only">Thương hiệu cổng Việc làm</h1>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
        {/* Form & Revision History */}
        <Card className="min-w-0 space-y-5 xl:col-span-7">
          <CardHeader
            title="Nhận diện cổng Việc làm công khai"
            description="Hoàn toàn độc lập với Giao diện & thương hiệu (Web BI). Thay đổi chỉ có hiệu lực công khai sau khi nhấn Áp dụng."
            action={
              <Button type="button" size="sm" variant="outline" disabled={isBusy} onClick={handleReload}>
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Tải lại
              </Button>
            }
          />

          <StatusBanner tone="info">
            <p>
              Áp dụng cho Cổng Việc làm công khai (<code>/</code>, <code>/viec-lam</code>,{" "}
              <code>/gioi-thieu</code>, <code>/lien-he</code>) và màn Đăng nhập Việc làm. Không
              ảnh hưởng Web BI nội bộ hay chân trang hồ sơ công ty.
            </p>
          </StatusBanner>

          {conflict ? (
            <Alert
              tone="warning"
              role="alert"
              title="Xung đột phiên bản cấu hình (409)"
            >
              <p>{conflict.message}</p>
              {conflict.currentVersion !== null ? (
                <p className="font-mono text-xs">
                  Phiên bản mới nhất trên máy chủ: v{conflict.currentVersion}
                </p>
              ) : null}
              <p className="text-xs">
                Bản nháp hiện tại của bạn vẫn được giữ nguyên trong biểu mẫu. Nhấn &ldquo;Tải bản
                mới nhất&rdquo; để đồng bộ trạng thái máy chủ trước khi lưu lại.
              </p>
              <div className="mt-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  loading={reloadingLatest}
                  disabled={reloadingLatest}
                  onClick={handleReloadLatestAfterConflict}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Tải bản mới nhất
                </Button>
              </div>
            </Alert>
          ) : null}

          {formError ? (
            <Alert tone="error" role="alert" title="Không thể cập nhật thương hiệu">
              <p>{formError}</p>
            </Alert>
          ) : null}

          {/* 1. Logo cổng Việc làm */}
          <div className="min-w-0 space-y-3 rounded-2xl border border-border/80 bg-surface-muted/30 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ImageIcon className="h-4 w-4 text-primary" aria-hidden="true" />
                <span className="text-sm font-semibold text-[var(--navy)]">
                  Logo cổng Việc làm
                </span>
              </div>
              {logoMeta ? (
                <Badge tone="info">
                  {logoMeta.fileName} ·{" "}
                  {logoMeta.width && logoMeta.height
                    ? `${logoMeta.width}×${logoMeta.height} · `
                    : ""}
                  {formatByteSize(logoMeta.byteSize)}
                </Badge>
              ) : (
                <Badge tone={draftLogoAssetId ? "success" : "neutral"}>
                  {draftLogoAssetId ? "Logo tùy chỉnh" : "Logo mặc định hệ thống"}
                </Badge>
              )}
            </div>

            <div className="flex min-h-20 items-center justify-center rounded-xl border border-dashed border-border bg-surface p-3">
              <PortalBrandLogo
                src={draftLogoUrl}
                fallbackSrc={DEFAULT_PORTAL_LOGO_SRC}
                alt="Xem trước logo cổng Việc làm"
                className="max-h-12 w-auto max-w-full object-contain"
              />
            </div>

            <p className="text-xs text-muted">
              PNG hoặc WebP, tối đa {formatByteSize(LOGO_MAX_BYTES)} (16–4096 px). Ảnh tải lên chỉ ở
              trạng thái nháp quản trị cho đến khi nhấn Áp dụng.
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <label
                htmlFor={logoInputId}
                className={cn(
                  "inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-border bg-surface px-4 py-2 text-sm font-medium text-[var(--navy)] shadow-2xs transition-colors duration-[var(--ui-motion-hover,160ms)] hover:border-primary hover:bg-surface-muted focus-within:ring-2 focus-within:ring-ring/40",
                  uploadingLogo && "pointer-events-none opacity-60",
                )}
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>{uploadingLogo ? "Đang tải lên..." : "Tải logo lên"}</span>
                <input
                  id={logoInputId}
                  type="file"
                  accept="image/png,image/webp"
                  disabled={isBusy}
                  onChange={handleLogoUpload}
                  className="sr-only"
                />
              </label>

              <Button
                type="button"
                variant="ghost"
                disabled={
                  isBusy ||
                  (draftLogoAssetId === null && draftLogoUrl === DEFAULT_PORTAL_LOGO_SRC)
                }
                onClick={handleUseDefaultLogo}
              >
                Dùng logo mặc định
              </Button>
            </div>
          </div>

          {/* 2. Tên hiển thị & 3. Tiêu đề tab */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={brandNameId}
                  className="text-sm font-medium text-[var(--navy)]"
                >
                  Tên hiển thị
                </label>
                <span className="font-mono text-xs tabular-nums text-muted">
                  {draftBrandName.length}/{PORTAL_BRAND_NAME_MAX_LENGTH}
                </span>
              </div>
              <input
                id={brandNameId}
                type="text"
                maxLength={PORTAL_BRAND_NAME_MAX_LENGTH}
                value={draftBrandName}
                onChange={(e) => {
                  setFormError(null);
                  setDraftBrandName(e.target.value);
                }}
                placeholder={DEFAULT_PORTAL_BRAND_NAME}
                className="min-h-11 w-full rounded-xl border border-border bg-surface px-3.5 py-2 text-sm text-foreground placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              />
              <p className="text-xs text-muted">
                Hiển thị cạnh logo trên header các trang công khai và màn Đăng nhập Việc làm.
              </p>
            </div>

            <div className="min-w-0 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={appTitleId}
                  className="text-sm font-medium text-[var(--navy)]"
                >
                  Tiêu đề tab
                </label>
                <span className="font-mono text-xs tabular-nums text-muted">
                  {draftAppTitle.length}/{PORTAL_APP_TITLE_MAX_LENGTH}
                </span>
              </div>
              <input
                id={appTitleId}
                type="text"
                maxLength={PORTAL_APP_TITLE_MAX_LENGTH}
                value={draftAppTitle}
                onChange={(e) => {
                  setFormError(null);
                  setDraftAppTitle(e.target.value);
                }}
                placeholder={DEFAULT_PORTAL_APP_TITLE}
                className="min-h-11 w-full rounded-xl border border-border bg-surface px-3.5 py-2 text-sm text-foreground placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              />
              <p className="text-xs text-muted">
                Tiêu đề tab mặc định của cổng Việc làm và tên thương hiệu trong tiêu đề Login Việc
                làm. Trang chi tiết tin tuyển dụng vẫn giữ tên tin làm tiêu đề chính.
              </p>
            </div>
          </div>

          {/* 4. Slogan dưới logo */}
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={sloganId}
                className="text-sm font-medium text-[var(--navy)]"
              >
                Slogan dưới logo
              </label>
              <span className="font-mono text-xs tabular-nums text-muted">
                {draftSlogan.length}/{PORTAL_SLOGAN_MAX_LENGTH}
              </span>
            </div>
            <input
              id={sloganId}
              type="text"
              maxLength={PORTAL_SLOGAN_MAX_LENGTH}
              value={draftSlogan}
              onChange={(e) => {
                setFormError(null);
                setDraftSlogan(e.target.value);
              }}
              placeholder={DEFAULT_PORTAL_SLOGAN}
              className="min-h-11 w-full rounded-xl border border-border bg-surface px-3.5 py-2 text-sm text-foreground placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
            <p className="text-xs text-muted">
              Dòng mô tả dưới logo tại header trang chủ 3D/2D. Slogan công ty ở chân trang được giữ
              riêng.
            </p>
          </div>

          {/* 5. Hotline hỗ trợ cổng Việc làm */}
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={supportHotlineId}
                className="text-sm font-medium text-[var(--navy)]"
              >
                Hotline hỗ trợ cổng Việc làm
              </label>
              <span className="font-mono text-xs tabular-nums text-muted">
                {draftSupportHotline.length}/{PORTAL_SUPPORT_HOTLINE_MAX_LENGTH}
              </span>
            </div>
            <input
              id={supportHotlineId}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              maxLength={PORTAL_SUPPORT_HOTLINE_MAX_LENGTH}
              value={draftSupportHotline}
              onChange={(e) => {
                setFormError(null);
                setDraftSupportHotline(e.target.value);
              }}
              placeholder={DEFAULT_PORTAL_SUPPORT_HOTLINE}
              className="min-h-11 w-full rounded-xl border border-border bg-surface px-3.5 py-2 text-sm text-foreground placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
            <p className="text-xs text-muted">
              Số hotline hiển thị trên cổng Việc làm và trang liên hệ hỗ trợ (để trống nếu muốn ẩn).
            </p>
          </div>

          {/* Action bar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border/70 pt-4">
            <Button
              type="button"
              variant="outline"
              loading={restoringRevisionId === (defaultRevisionId ?? "default")}
              disabled={isBusy || active.isDefault}
              onClick={() =>
                handleRestoreRevision(
                  defaultRevisionId,
                  "Đã khôi phục cấu hình mặc định cho cổng Việc làm",
                )
              }
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              Khôi phục mặc định
            </Button>

            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                type="button"
                variant="secondary"
                disabled={isBusy || !isDirty}
                onClick={handleDiscardDraft}
              >
                <Undo2 className="h-4 w-4" aria-hidden="true" />
                Hủy bản nháp
              </Button>
              <Button
                type="button"
                variant="primary"
                loading={saving}
                disabled={isBusy || !isDirty}
                onClick={handleApply}
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                {saving ? "Đang áp dụng..." : "Áp dụng"}
              </Button>
            </div>
          </div>

          <PortalRevisionHistoryList
            revisions={history.revisions}
            history={history}
            restoringRevisionId={restoringRevisionId}
            deletingRevisionId={deletingRevisionId}
            historyHeadingId={historyHeadingId}
            disabled={isBusy}
            onDelete={handleDeleteRevision}
            onRestore={(revisionId, revisionNumber) =>
              handleRestoreRevision(
                revisionId,
                `Đã khôi phục thương hiệu cổng Việc làm phiên bản #${revisionNumber}`,
              )
            }
          />
        </Card>

        {/* Live In-Settings Preview */}
        <PortalLivePreviewPanel
          brandName={previewBrandName}
          appTitle={previewAppTitle}
          slogan={previewSlogan}
          logoUrl={draftLogoUrl}
          isDefaultPreview={isDefaultPreview}
          isDirty={isDirty}
        />
      </div>
    </PageShell>
  );
}
