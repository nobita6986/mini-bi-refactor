"use client";

import { useCallback, useEffect, useId, useMemo, useState, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  Eye,
  History,
  Image as ImageIcon,
  Palette,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Upload,
} from "lucide-react";

import {
  useOptionalBiAppearancePreview,
  type BiAppearancePreviewContextValue,
} from "@/components/appearance/bi-appearance-preview";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { useNotify } from "@/components/ui/notify-provider";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  APP_TITLE_MAX_LENGTH,
  BRAND_NAME_MAX_LENGTH,
  DEFAULT_BI_APP_TITLE,
  DEFAULT_BI_BRAND_NAME,
  DEFAULT_BI_FAVICON_SRC,
  DEFAULT_BI_LOGO_SRC,
  FAVICON_MAX_BYTES,
  LOGO_MAX_BYTES,
  type AdminAppearanceSettingsPayload,
  type BrandingAssetKind,
  type CanonicalThemeId,
  type UploadedBrandingAsset,
} from "@/lib/appearance/contract";
import { useOptionalTheme } from "@/lib/theme/theme-provider";
import { DEFAULT_THEME_ID, THEMES } from "@/lib/theme/theme-registry";
import { cn } from "@/lib/utils";

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; data: AdminAppearanceSettingsPayload }
  | { kind: "denied"; message: string }
  | { kind: "error"; message: string };

type ConflictState = {
  message: string;
  currentVersion: number | null;
};

type UploadedAssetMeta = {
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

const APPEARANCE_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  ACTOR_NOT_AVAILABLE: "Tài khoản không khả dụng hoặc chưa được cấp quyền truy cập.",
  FORBIDDEN: "Chỉ Quản trị viên toàn quyền (Full Admin) mới được phép cấu hình giao diện & thương hiệu.",
  CSRF_REJECTED: "Yêu cầu bị từ chối do kiểm tra bảo mật phiên. Vui lòng tải lại trang.",
  APPEARANCE_VALIDATION_ERROR: "Dữ liệu cấu hình chưa hợp lệ. Vui lòng kiểm tra lại các trường nhập.",
  BRANDING_ASSET_INVALID: "Tệp ảnh không hợp lệ hoặc vượt quá kích thước/định dạng cho phép.",
  BRANDING_ASSET_TOO_LARGE: "Dung lượng tệp vượt quá giới hạn cho phép.",
  BRANDING_ASSET_NOT_FOUND: "Không tìm thấy tệp nhận diện đã chọn. Vui lòng tải lên lại.",
  BRANDING_REVISION_NOT_FOUND: "Không tìm thấy phiên bản nhận diện cần khôi phục.",
  ORG_BRANDING_VERSION_CONFLICT:
    "Cấu hình thương hiệu đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại cấu hình mới nhất.",
  ORG_THEME_VERSION_CONFLICT:
    "Cấu hình bộ màu đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại cấu hình mới nhất.",
  BRANDING_STORAGE_UNAVAILABLE: "Kho lưu trữ tệp nhận diện tạm thời không khả dụng. Vui lòng thử lại sau.",
  APPEARANCE_UNAVAILABLE: "Dịch vụ cấu hình giao diện tạm thời gián đoạn. Vui lòng thử lại sau.",
};

function resolveErrorMessage(payload: ApiEnvelope<unknown> | null, fallback: string): string {
  const code = typeof payload?.code === "string" ? payload.code : null;
  if (code && APPEARANCE_ERROR_MESSAGES[code]) {
    return APPEARANCE_ERROR_MESSAGES[code];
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

function clearPreviewSection(
  previewContext: BiAppearancePreviewContextValue | null,
  section: "branding" | "theme",
): void {
  if (!previewContext?.preview) return;
  if (section === "branding") {
    if (previewContext.preview.themeId) {
      previewContext.setPreview({ themeId: previewContext.preview.themeId });
    } else {
      previewContext.clearPreview();
    }
    return;
  }
  const { brandName, appTitle, logoUrl, faviconUrl } = previewContext.preview;
  if (brandName || appTitle || logoUrl || faviconUrl) {
    previewContext.setPreview({
      ...(brandName ? { brandName } : {}),
      ...(appTitle ? { appTitle } : {}),
      ...(logoUrl ? { logoUrl } : {}),
      ...(faviconUrl ? { faviconUrl } : {}),
    });
  } else {
    previewContext.clearPreview();
  }
}

/**
 * Workspace cấu hình thương hiệu & bộ màu mặc định cho Web BI (chỉ Full Admin).
 */
export function AppearanceSettingsManager() {
  const router = useRouter();
  const notify = useNotify();
  const previewContext = useOptionalBiAppearancePreview();
  const themeContext = useOptionalTheme();

  const brandNameId = useId();
  const appTitleId = useId();
  const logoInputId = useId();
  const faviconInputId = useId();
  const allowOverrideId = useId();

  const [loadState, setLoadState] = useState<LoadState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);

  // Card 1 — Branding draft state
  const [draftBrandName, setDraftBrandName] = useState(DEFAULT_BI_BRAND_NAME);
  const [draftAppTitle, setDraftAppTitle] = useState(DEFAULT_BI_APP_TITLE);
  const [draftLogoAssetId, setDraftLogoAssetId] = useState<string | null>(null);
  const [draftLogoUrl, setDraftLogoUrl] = useState(DEFAULT_BI_LOGO_SRC);
  const [logoMeta, setLogoMeta] = useState<UploadedAssetMeta | null>(null);
  const [draftFaviconAssetId, setDraftFaviconAssetId] = useState<string | null>(null);
  const [draftFaviconUrl, setDraftFaviconUrl] = useState(DEFAULT_BI_FAVICON_SRC);
  const [faviconMeta, setFaviconMeta] = useState<UploadedAssetMeta | null>(null);

  const [uploadingKind, setUploadingKind] = useState<BrandingAssetKind | null>(null);
  const [savingBranding, setSavingBranding] = useState(false);
  const [restoringRevisionId, setRestoringRevisionId] = useState<string | null>(null);
  const [brandingError, setBrandingError] = useState<string | null>(null);
  const [brandingConflict, setBrandingConflict] = useState<ConflictState | null>(null);

  // Card 2 — Theme draft state
  const [draftEnabledThemeIds, setDraftEnabledThemeIds] = useState<CanonicalThemeId[]>(
    () => THEMES.map((t) => t.id as CanonicalThemeId),
  );
  const [draftDefaultThemeId, setDraftDefaultThemeId] = useState<CanonicalThemeId>(
    DEFAULT_THEME_ID as CanonicalThemeId,
  );
  const [draftAllowUserOverride, setDraftAllowUserOverride] = useState(true);
  const [savingTheme, setSavingTheme] = useState(false);
  const [reloadingSection, setReloadingSection] = useState<"branding" | "theme" | null>(null);
  const [themeError, setThemeError] = useState<string | null>(null);
  const [themeHint, setThemeHint] = useState<string | null>(null);
  const [themeConflict, setThemeConflict] = useState<ConflictState | null>(null);

  const syncBrandingDraftFromPayload = useCallback((payload: AdminAppearanceSettingsPayload) => {
    setDraftBrandName(payload.branding.brandName);
    setDraftAppTitle(payload.branding.appTitle);
    setDraftLogoAssetId(payload.branding.logoAssetId);
    setDraftLogoUrl(payload.branding.logoUrl);
    setLogoMeta(null);
    setDraftFaviconAssetId(payload.branding.faviconAssetId);
    setDraftFaviconUrl(payload.branding.faviconUrl);
    setFaviconMeta(null);
    setBrandingError(null);
    setBrandingConflict(null);
  }, []);

  const syncThemeDraftFromPayload = useCallback((payload: AdminAppearanceSettingsPayload) => {
    const enabled = payload.theme.enabledThemeIds.filter((id): id is CanonicalThemeId =>
      THEMES.some((theme) => theme.id === id),
    );
    const safeEnabled =
      enabled.length > 0 ? enabled : ([DEFAULT_THEME_ID] as CanonicalThemeId[]);
    const safeDefault = safeEnabled.includes(payload.theme.defaultThemeId as CanonicalThemeId)
      ? (payload.theme.defaultThemeId as CanonicalThemeId)
      : safeEnabled[0];
    setDraftEnabledThemeIds(safeEnabled);
    setDraftDefaultThemeId(safeDefault);
    setDraftAllowUserOverride(payload.theme.allowUserThemeOverride);
    setThemeError(null);
    setThemeHint(null);
    setThemeConflict(null);
  }, []);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const res = await fetch("/api/admin/settings/appearance", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        const body = (await res.json().catch(() => null)) as ApiEnvelope<AdminAppearanceSettingsPayload> | null;
        if (cancelled) return;

        if (res.status === 401 || res.status === 403) {
          setLoadState({
            kind: "denied",
            message: resolveErrorMessage(
              body,
              "Bạn không có quyền truy cập cấu hình giao diện & thương hiệu.",
            ),
          });
          return;
        }
        if (!res.ok || body?.ok !== true || !body.data) {
          setLoadState({
            kind: "error",
            message: resolveErrorMessage(body, "Không thể tải cấu hình giao diện & thương hiệu."),
          });
          return;
        }
        syncBrandingDraftFromPayload(body.data);
        syncThemeDraftFromPayload(body.data);
        setLoadState({ kind: "ready", data: body.data });
      } catch {
        if (cancelled) return;
        setLoadState({
          kind: "error",
          message: "Không thể kết nối máy chủ khi tải cấu hình giao diện.",
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [reloadToken, syncBrandingDraftFromPayload, syncThemeDraftFromPayload]);

  const handleReload = useCallback(() => {
    setLoadState((prev) => (prev.kind === "ready" ? prev : { kind: "loading" }));
    setReloadToken((n) => n + 1);
  }, []);

  const handleReloadSection = useCallback(
    async (section: "branding" | "theme") => {
      setReloadingSection(section);
      try {
        const res = await fetch("/api/admin/settings/appearance", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        const body = (await res.json().catch(() => null)) as ApiEnvelope<AdminAppearanceSettingsPayload> | null;

        if (res.status === 401 || res.status === 403) {
          setLoadState({
            kind: "denied",
            message: resolveErrorMessage(
              body,
              "Bạn không có quyền truy cập cấu hình giao diện & thương hiệu.",
            ),
          });
          return;
        }
        if (!res.ok || body?.ok !== true || !body.data) {
          const msg = resolveErrorMessage(body, "Không thể tải lại cấu hình mới nhất.");
          if (section === "branding") setBrandingError(msg);
          else setThemeError(msg);
          return;
        }

        const latest = body.data;
        if (section === "branding") {
          syncBrandingDraftFromPayload(latest);
          setLoadState((prev) =>
            prev.kind === "ready"
              ? {
                  kind: "ready",
                  data: {
                    ...prev.data,
                    branding: latest.branding,
                    revisions: latest.revisions,
                  },
                }
              : { kind: "ready", data: latest },
          );
        } else {
          syncThemeDraftFromPayload(latest);
          setLoadState((prev) =>
            prev.kind === "ready"
              ? {
                  kind: "ready",
                  data: {
                    ...prev.data,
                    theme: latest.theme,
                  },
                }
              : { kind: "ready", data: latest },
          );
        }
      } catch {
        const msg = "Không thể kết nối máy chủ khi tải lại cấu hình mới nhất.";
        if (section === "branding") setBrandingError(msg);
        else setThemeError(msg);
      } finally {
        setReloadingSection(null);
      }
    },
    [syncBrandingDraftFromPayload, syncThemeDraftFromPayload],
  );

  const handleAssetUpload = useCallback(
    async (kind: BrandingAssetKind, event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;

      setBrandingError(null);
      const maxBytes = kind === "logo" ? LOGO_MAX_BYTES : FAVICON_MAX_BYTES;
      if (file.size > maxBytes) {
        setBrandingError(
          `Tệp ${kind === "logo" ? "logo" : "favicon"} vượt quá dung lượng tối đa (${formatByteSize(maxBytes)}).`,
        );
        return;
      }

      setUploadingKind(kind);
      try {
        const formData = new FormData();
        formData.set("kind", kind);
        formData.set("file", file);

        const res = await fetch("/api/admin/settings/appearance/assets", {
          method: "POST",
          credentials: "same-origin",
          body: formData,
        });
        const body = (await res.json().catch(() => null)) as ApiEnvelope<UploadedBrandingAsset> | null;

        if (!res.ok || body?.ok !== true || !body.data) {
          setBrandingError(
            resolveErrorMessage(
              body,
              `Tải lên ${kind === "logo" ? "logo" : "favicon"} thất bại.`,
            ),
          );
          return;
        }

        const uploaded = body.data;
        const meta: UploadedAssetMeta = {
          width: uploaded.width,
          height: uploaded.height,
          byteSize: uploaded.byteSize,
          mimeType: uploaded.mimeType,
        };
        if (kind === "logo") {
          setDraftLogoAssetId(uploaded.assetId);
          setDraftLogoUrl(uploaded.url);
          setLogoMeta(meta);
        } else {
          setDraftFaviconAssetId(uploaded.assetId);
          setDraftFaviconUrl(uploaded.url);
          setFaviconMeta(meta);
        }
        notify.success({
          title: kind === "logo" ? "Đã tải lên logo mới" : "Đã tải lên favicon mới",
          description: "Nhấn Xem trước hoặc Áp dụng thương hiệu để kích hoạt.",
        });
      } catch {
        setBrandingError("Mất kết nối khi tải tệp nhận diện. Vui lòng thử lại.");
      } finally {
        setUploadingKind(null);
      }
    },
    [notify],
  );

  const handleClearAsset = useCallback((kind: BrandingAssetKind) => {
    setBrandingError(null);
    if (kind === "logo") {
      setDraftLogoAssetId(null);
      setDraftLogoUrl(DEFAULT_BI_LOGO_SRC);
      setLogoMeta(null);
    } else {
      setDraftFaviconAssetId(null);
      setDraftFaviconUrl(DEFAULT_BI_FAVICON_SRC);
      setFaviconMeta(null);
    }
  }, []);

  const handlePreviewBranding = useCallback(() => {
    if (!previewContext) return;
    const brandName = draftBrandName.trim() || DEFAULT_BI_BRAND_NAME;
    const appTitle = draftAppTitle.trim() || DEFAULT_BI_APP_TITLE;
    previewContext.setPreview({
      ...(previewContext.preview?.themeId ? { themeId: previewContext.preview.themeId } : {}),
      brandName,
      appTitle,
      logoUrl: draftLogoUrl || DEFAULT_BI_LOGO_SRC,
      faviconUrl: draftFaviconUrl || DEFAULT_BI_FAVICON_SRC,
    });
    notify.info({
      title: "Đang xem trước thương hiệu",
      description: "Logo, tiêu đề tab và favicon chỉ thay đổi trong phiên làm việc này.",
    });
  }, [draftAppTitle, draftBrandName, draftFaviconUrl, draftLogoUrl, notify, previewContext]);

  const submitBrandingMutation = useCallback(
    async (
      bodyPayload:
        | {
            action: "apply";
            expected_version: number;
            brand_name: string;
            app_title: string;
            logo_asset_id: string | null;
            favicon_asset_id: string | null;
          }
        | {
            action: "restore";
            expected_version: number;
            target_revision_id: string;
          },
      successMessage: string,
    ) => {
      const res = await fetch("/api/admin/settings/appearance/branding", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyPayload),
      });
      const json = (await res.json().catch(() => null)) as ApiEnvelope<AdminAppearanceSettingsPayload> | null;

      if (res.status === 409) {
        setBrandingConflict({
          message: resolveErrorMessage(
            json,
            "Cấu hình thương hiệu đã được thay đổi ở nơi khác.",
          ),
          currentVersion: typeof json?.current_version === "number" ? json.current_version : null,
        });
        return;
      }

      if (!res.ok || json?.ok !== true || !json.data) {
        setBrandingError(resolveErrorMessage(json, "Không thể cập nhật cấu hình thương hiệu."));
        return;
      }

      const updated = json.data;
      syncBrandingDraftFromPayload(updated);
      setLoadState((prev) =>
        prev.kind === "ready"
          ? {
              kind: "ready",
              data: {
                ...prev.data,
                branding: updated.branding,
                revisions: updated.revisions,
              },
            }
          : { kind: "ready", data: updated },
      );
      clearPreviewSection(previewContext, "branding");
      router.refresh();
      notify.success({ title: successMessage });
    },
    [notify, previewContext, router, syncBrandingDraftFromPayload],
  );

  const handleApplyBranding = useCallback(async () => {
    if (loadState.kind !== "ready") return;
    const brandName = draftBrandName.trim();
    const appTitle = draftAppTitle.trim();
    if (!brandName || brandName.length > BRAND_NAME_MAX_LENGTH) {
      setBrandingError(`Tên hiển thị phải từ 1 đến ${BRAND_NAME_MAX_LENGTH} ký tự.`);
      return;
    }
    if (!appTitle || appTitle.length > APP_TITLE_MAX_LENGTH) {
      setBrandingError(`Tiêu đề tab trình duyệt phải từ 1 đến ${APP_TITLE_MAX_LENGTH} ký tự.`);
      return;
    }

    setBrandingError(null);
    setBrandingConflict(null);
    setSavingBranding(true);
    try {
      await submitBrandingMutation(
        {
          action: "apply",
          expected_version: loadState.data.branding.version,
          brand_name: brandName,
          app_title: appTitle,
          logo_asset_id: draftLogoAssetId,
          favicon_asset_id: draftFaviconAssetId,
        },
        "Đã áp dụng thương hiệu mới cho Web BI",
      );
    } catch {
      setBrandingError("Không thể kết nối máy chủ khi lưu thương hiệu.");
    } finally {
      setSavingBranding(false);
    }
  }, [
    draftAppTitle,
    draftBrandName,
    draftFaviconAssetId,
    draftLogoAssetId,
    loadState,
    submitBrandingMutation,
  ]);

  const handleRestoreRevision = useCallback(
    async (revisionId: string, revisionNumber: number) => {
      if (loadState.kind !== "ready") return;
      setBrandingError(null);
      setBrandingConflict(null);
      setRestoringRevisionId(revisionId);
      try {
        await submitBrandingMutation(
          {
            action: "restore",
            expected_version: loadState.data.branding.version,
            target_revision_id: revisionId,
          },
          `Đã khôi phục nhận diện phiên bản #${revisionNumber}`,
        );
      } catch {
        setBrandingError("Không thể kết nối máy chủ khi khôi phục phiên bản.");
      } finally {
        setRestoringRevisionId(null);
      }
    },
    [loadState, submitBrandingMutation],
  );

  const handleToggleThemeEnabled = useCallback(
    (themeId: CanonicalThemeId) => {
      setThemeError(null);
      setThemeHint(null);
      setDraftEnabledThemeIds((prev) => {
        const isEnabled = prev.includes(themeId);
        if (!isEnabled) {
          return THEMES.map((t) => t.id as CanonicalThemeId).filter(
            (id) => id === themeId || prev.includes(id),
          );
        }
        if (themeId === draftDefaultThemeId) {
          setThemeHint("Không thể tắt bộ màu đang chọn làm mặc định BI. Hãy đổi mặc định trước.");
          return prev;
        }
        if (prev.length <= 1) {
          setThemeHint("Phải bật ít nhất một bộ màu cho Web BI.");
          return prev;
        }
        return prev.filter((id) => id !== themeId);
      });
    },
    [draftDefaultThemeId],
  );

  const handleSelectDefaultTheme = useCallback((themeId: CanonicalThemeId) => {
    setThemeError(null);
    setThemeHint(null);
    setDraftDefaultThemeId(themeId);
    setDraftEnabledThemeIds((prev) =>
      prev.includes(themeId)
        ? prev
        : THEMES.map((t) => t.id as CanonicalThemeId).filter(
            (id) => id === themeId || prev.includes(id),
          ),
    );
  }, []);

  const handlePreviewTheme = useCallback(() => {
    if (!previewContext) return;
    previewContext.setPreview({
      ...(previewContext.preview ?? {}),
      themeId: draftDefaultThemeId,
    });
    const themeLabel = THEMES.find((t) => t.id === draftDefaultThemeId)?.name ?? draftDefaultThemeId;
    notify.info({
      title: `Đang xem trước bộ màu "${themeLabel}"`,
      description: "Chỉ áp dụng trong phiên làm việc này, chưa lưu vào hệ thống hoặc trình duyệt.",
    });
  }, [draftDefaultThemeId, notify, previewContext]);

  const handleApplyTheme = useCallback(async () => {
    if (loadState.kind !== "ready") return;
    if (draftEnabledThemeIds.length === 0) {
      setThemeError("Phải bật ít nhất một bộ màu.");
      return;
    }
    if (!draftEnabledThemeIds.includes(draftDefaultThemeId)) {
      setThemeError("Bộ màu mặc định BI phải nằm trong danh sách bộ màu được bật.");
      return;
    }

    setThemeError(null);
    setThemeHint(null);
    setThemeConflict(null);
    setSavingTheme(true);
    try {
      const res = await fetch("/api/admin/settings/appearance/theme", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expected_version: loadState.data.theme.version,
          default_theme_id: draftDefaultThemeId,
          enabled_theme_ids: draftEnabledThemeIds,
          allow_user_theme_override: draftAllowUserOverride,
        }),
      });
      const json = (await res.json().catch(() => null)) as ApiEnvelope<AdminAppearanceSettingsPayload> | null;

      if (res.status === 409) {
        setThemeConflict({
          message: resolveErrorMessage(
            json,
            "Cấu hình bộ màu đã được thay đổi ở nơi khác.",
          ),
          currentVersion: typeof json?.current_version === "number" ? json.current_version : null,
        });
        return;
      }

      if (!res.ok || json?.ok !== true || !json.data) {
        setThemeError(resolveErrorMessage(json, "Không thể lưu cấu hình bộ màu mặc định."));
        return;
      }

      const updated = json.data;
      syncThemeDraftFromPayload(updated);
      setLoadState((prev) =>
        prev.kind === "ready"
          ? {
              kind: "ready",
              data: {
                ...prev.data,
                theme: updated.theme,
              },
            }
          : { kind: "ready", data: updated },
      );
      clearPreviewSection(previewContext, "theme");
      router.refresh();
      notify.success({ title: "Đã áp dụng cấu hình bộ màu mặc định Web BI" });
    } catch {
      setThemeError("Không thể kết nối máy chủ khi lưu cấu hình bộ màu.");
    } finally {
      setSavingTheme(false);
    }
  }, [
    draftAllowUserOverride,
    draftDefaultThemeId,
    draftEnabledThemeIds,
    loadState,
    notify,
    previewContext,
    router,
    syncThemeDraftFromPayload,
  ]);

  const activeSessionThemeName = useMemo(() => {
    const id = themeContext?.themeId;
    if (!id) return null;
    return THEMES.find((t) => t.id === id)?.name ?? id;
  }, [themeContext?.themeId]);

  if (loadState.kind === "loading") {
    return (
      <PageShell dataTestId="appearance-settings-loading">
        <PageHeader
          eyebrow="Quản trị · Cài đặt"
          title="Giao diện & thương hiệu"
          description="Đang tải cấu hình nhận diện và bộ màu Web BI..."
        />
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <Card className="h-80 animate-pulse bg-surface-muted/40">
            <span className="sr-only">Đang tải cấu hình thương hiệu</span>
          </Card>
          <Card className="h-80 animate-pulse bg-surface-muted/40">
            <span className="sr-only">Đang tải cấu hình bộ màu</span>
          </Card>
        </div>
      </PageShell>
    );
  }

  if (loadState.kind === "denied") {
    return (
      <PageShell dataTestId="appearance-settings-denied">
        <PageHeader
          eyebrow="Quản trị · Cài đặt"
          title="Giao diện & thương hiệu"
        />
        <Alert tone="error" role="alert" title="Không có quyền truy cập">
          <p>{loadState.message}</p>
        </Alert>
      </PageShell>
    );
  }

  if (loadState.kind === "error") {
    return (
      <PageShell dataTestId="appearance-settings-error">
        <PageHeader
          eyebrow="Quản trị · Cài đặt"
          title="Giao diện & thương hiệu"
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

  const { branding, theme, revisions } = loadState.data;
  const isBusyBranding = uploadingKind !== null || savingBranding || restoringRevisionId !== null;

  return (
    <PageShell dataTestId="appearance-settings-workspace">
      <PageHeader
        eyebrow="Quản trị · Cài đặt"
        title="Giao diện & thương hiệu"
        badge={
          <Badge tone="primary" dot>
            Thương hiệu v{branding.version} · Giao diện v{theme.version}
          </Badge>
        }
        description="Tùy biến tên hệ thống, logo, favicon và chính sách bộ màu mặc định cho Web BI nội bộ (giữ nguyên bố cục thanh điều hướng ngang và chế độ sáng/tối theo hệ điều hành)."
        actions={
          <Button type="button" variant="secondary" onClick={handleReload}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Tải lại
          </Button>
        }
      />

      {previewContext?.isPreviewActive ? (
        <StatusBanner
          tone="info"
          dataTestId="appearance-preview-status"
          title="Đang bật chế độ xem trước cục bộ"
          onDismiss={() => previewContext.clearPreview()}
          dismissLabel="Thoát xem trước"
        >
          <p>
            Các thay đổi xem trước chỉ hiển thị trong tab trình duyệt này và chưa lưu vào hệ thống.
          </p>
        </StatusBanner>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
        {/* Card 1 — Thương hiệu */}
        <Card className="min-w-0 space-y-5 xl:col-span-7">
          <CardHeader
            title="Thương hiệu (chỉ BI nội bộ & Login BI)"
            description="Cập nhật tên hiển thị, tiêu đề tab trình duyệt, logo và favicon cho toàn tổ chức."
            action={
              <Badge tone="neutral">Bản #{branding.revisionNumber}</Badge>
            }
          />

          <StatusBanner tone="info">
            <p>
              Áp dụng cho Web BI nội bộ và Login BI. Không thay đổi cổng Việc làm, NLĐ, Vendor/CTV, bản in và Excel.
            </p>
          </StatusBanner>

          {brandingConflict ? (
            <Alert tone="warning" role="alert" title="Xung đột phiên bản cấu hình thương hiệu">
              <p>{brandingConflict.message}</p>
              {brandingConflict.currentVersion !== null ? (
                <p className="font-mono text-xs">
                  Phiên bản hiện tại trên máy chủ: v{brandingConflict.currentVersion}
                </p>
              ) : null}
              <div className="mt-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  loading={reloadingSection === "branding"}
                  disabled={reloadingSection !== null}
                  onClick={() => handleReloadSection("branding")}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Tải lại cấu hình mới nhất
                </Button>
              </div>
            </Alert>
          ) : null}

          {brandingError ? (
            <Alert tone="error" role="alert" title="Không thể cập nhật thương hiệu">
              <p>{brandingError}</p>
            </Alert>
          ) : null}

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
                  {draftBrandName.length}/{BRAND_NAME_MAX_LENGTH}
                </span>
              </div>
              <input
                id={brandNameId}
                type="text"
                maxLength={BRAND_NAME_MAX_LENGTH}
                value={draftBrandName}
                onChange={(e) => {
                  setBrandingError(null);
                  setDraftBrandName(e.target.value);
                }}
                placeholder={DEFAULT_BI_BRAND_NAME}
                className="min-h-11 w-full rounded-xl border border-border bg-surface px-3.5 py-2 text-sm text-foreground placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              />
            </div>

            <div className="min-w-0 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={appTitleId}
                  className="text-sm font-medium text-[var(--navy)]"
                >
                  Tiêu đề tab trình duyệt
                </label>
                <span className="font-mono text-xs tabular-nums text-muted">
                  {draftAppTitle.length}/{APP_TITLE_MAX_LENGTH}
                </span>
              </div>
              <input
                id={appTitleId}
                type="text"
                maxLength={APP_TITLE_MAX_LENGTH}
                value={draftAppTitle}
                onChange={(e) => {
                  setBrandingError(null);
                  setDraftAppTitle(e.target.value);
                }}
                placeholder={DEFAULT_BI_APP_TITLE}
                className="min-h-11 w-full rounded-xl border border-border bg-surface px-3.5 py-2 text-sm text-foreground placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              />
            </div>
          </div>

          {/* Logo & Favicon uploaders */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* Logo */}
            <div className="min-w-0 rounded-2xl border border-border/80 bg-surface-muted/30 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ImageIcon className="h-4 w-4 text-primary" aria-hidden="true" />
                  <span className="text-sm font-semibold text-[var(--navy)]">Logo thương hiệu</span>
                </div>
                {logoMeta ? (
                  <Badge tone="info">
                    {logoMeta.width && logoMeta.height
                      ? `${logoMeta.width}×${logoMeta.height} · `
                      : ""}
                    {formatByteSize(logoMeta.byteSize)}
                  </Badge>
                ) : (
                  <Badge tone={draftLogoAssetId ? "success" : "neutral"}>
                    {draftLogoAssetId ? "Logo tùy chỉnh" : "Mặc định HRPartner"}
                  </Badge>
                )}
              </div>

              <div className="flex min-h-20 items-center justify-center rounded-xl border border-dashed border-border bg-surface p-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={draftLogoUrl}
                  alt="Xem trước logo thương hiệu"
                  className="max-h-12 w-auto max-w-full object-contain"
                />
              </div>

              <p className="text-xs text-muted">
                PNG hoặc WebP, tối đa {formatByteSize(LOGO_MAX_BYTES)} (16–4096 px).
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor={logoInputId}
                  className={cn(
                    "inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-border bg-surface px-4 py-2 text-sm font-medium text-[var(--navy)] shadow-2xs transition-colors duration-[var(--ui-motion-hover,160ms)] hover:border-primary hover:bg-surface-muted focus-within:ring-2 focus-within:ring-ring/40",
                    uploadingKind === "logo" && "pointer-events-none opacity-60",
                  )}
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  <span>{uploadingKind === "logo" ? "Đang tải lên..." : "Tải logo lên"}</span>
                  <input
                    id={logoInputId}
                    type="file"
                    accept="image/png,image/webp"
                    disabled={isBusyBranding}
                    onChange={(e) => handleAssetUpload("logo", e)}
                    className="sr-only"
                  />
                </label>

                <Button
                  type="button"
                  variant="ghost"
                  disabled={isBusyBranding || (!draftLogoAssetId && draftLogoUrl === DEFAULT_BI_LOGO_SRC)}
                  onClick={() => handleClearAsset("logo")}
                >
                  Dùng logo mặc định HRPartner
                </Button>
              </div>
            </div>

            {/* Favicon */}
            <div className="min-w-0 rounded-2xl border border-border/80 bg-surface-muted/30 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
                  <span className="text-sm font-semibold text-[var(--navy)]">Favicon tab</span>
                </div>
                {faviconMeta ? (
                  <Badge tone="info">
                    {faviconMeta.width && faviconMeta.height
                      ? `${faviconMeta.width}×${faviconMeta.height} · `
                      : ""}
                    {formatByteSize(faviconMeta.byteSize)}
                  </Badge>
                ) : (
                  <Badge tone={draftFaviconAssetId ? "success" : "neutral"}>
                    {draftFaviconAssetId ? "Favicon tùy chỉnh" : "Mặc định HRPartner"}
                  </Badge>
                )}
              </div>

              <div className="flex min-h-20 items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-surface p-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-border/70 bg-surface-muted/50">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={draftFaviconUrl}
                    alt="Xem trước favicon"
                    width={32}
                    height={32}
                    className="h-8 w-8 object-contain"
                  />
                </div>
                <span className="text-xs text-muted">Xem trước 32×32 px trên tab trình duyệt</span>
              </div>

              <p className="text-xs text-muted">
                PNG hoặc ICO, tối đa {formatByteSize(FAVICON_MAX_BYTES)} (16–512 px).
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor={faviconInputId}
                  className={cn(
                    "inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-border bg-surface px-4 py-2 text-sm font-medium text-[var(--navy)] shadow-2xs transition-colors duration-[var(--ui-motion-hover,160ms)] hover:border-primary hover:bg-surface-muted focus-within:ring-2 focus-within:ring-ring/40",
                    uploadingKind === "favicon" && "pointer-events-none opacity-60",
                  )}
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  <span>{uploadingKind === "favicon" ? "Đang tải lên..." : "Tải favicon lên"}</span>
                  <input
                    id={faviconInputId}
                    type="file"
                    accept="image/png,image/x-icon,.ico"
                    disabled={isBusyBranding}
                    onChange={(e) => handleAssetUpload("favicon", e)}
                    className="sr-only"
                  />
                </label>

                <Button
                  type="button"
                  variant="ghost"
                  disabled={isBusyBranding || (!draftFaviconAssetId && draftFaviconUrl === DEFAULT_BI_FAVICON_SRC)}
                  onClick={() => handleClearAsset("favicon")}
                >
                  Dùng favicon mặc định
                </Button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-border/70 pt-4">
            <Button
              type="button"
              variant="secondary"
              disabled={isBusyBranding || !previewContext}
              onClick={handlePreviewBranding}
            >
              <Eye className="h-4 w-4" aria-hidden="true" />
              Xem trước thương hiệu
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={savingBranding}
              disabled={isBusyBranding}
              onClick={handleApplyBranding}
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              {savingBranding ? "Đang áp dụng..." : "Áp dụng thương hiệu"}
            </Button>
          </div>

          {/* Revision history */}
          <div className="space-y-3 border-t border-border/70 pt-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <History className="h-4 w-4 text-primary" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-[var(--navy)]">
                  Khôi phục bản trước (Lịch sử nhận diện)
                </h3>
              </div>
              <span className="text-xs text-muted">{revisions.length} phiên bản gần nhất</span>
            </div>

            {revisions.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-3 text-sm text-muted">
                Chưa có lịch sử chỉnh sửa thương hiệu nào.
              </p>
            ) : (
              <ul className="space-y-2.5">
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
                          <Badge tone={rev.logoAssetId ? "info" : "neutral"}>
                            {rev.logoAssetId ? "Logo tùy chỉnh" : "Logo mặc định"}
                          </Badge>
                          <Badge tone={rev.faviconAssetId ? "info" : "neutral"}>
                            {rev.faviconAssetId ? "Favicon tùy chỉnh" : "Favicon mặc định"}
                          </Badge>
                        </div>
                        <p className="truncate text-xs text-muted">
                          Tiêu đề tab: {rev.appTitle}
                        </p>
                        <p className="text-xs text-muted">
                          {formatTimestamp(rev.createdAt)}
                          {rev.createdByName ? ` · ${rev.createdByName}` : ""}
                        </p>
                      </div>

                      {!rev.isActive ? (
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11 shrink-0"
                          loading={isRestoringThis}
                          disabled={isBusyBranding}
                          onClick={() => handleRestoreRevision(rev.revisionId, rev.revisionNumber)}
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          {isRestoringThis ? "Đang khôi phục..." : "Khôi phục"}
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </Card>

        {/* Card 2 — Bộ màu & Giao diện */}
        <Card className="min-w-0 space-y-5 xl:col-span-5">
          <CardHeader
            title="Bộ màu & Giao diện (chỉ BI nội bộ)"
            description="Quản lý danh sách bộ màu khả dụng và bộ màu mặc định khi người dùng chưa chọn màu riêng."
            action={
              activeSessionThemeName ? (
                <Badge tone="primary">Phiên này: {activeSessionThemeName}</Badge>
              ) : null
            }
          />

          <StatusBanner tone="info">
            <p className="font-medium">Thứ tự ưu tiên hiển thị bộ màu:</p>
            <p className="mt-0.5">Màu cá nhân còn hợp lệ → Mặc định BI → HR Partner</p>
          </StatusBanner>

          {themeConflict ? (
            <Alert tone="warning" role="alert" title="Xung đột phiên bản cấu hình giao diện">
              <p>{themeConflict.message}</p>
              {themeConflict.currentVersion !== null ? (
                <p className="font-mono text-xs">
                  Phiên bản hiện tại trên máy chủ: v{themeConflict.currentVersion}
                </p>
              ) : null}
              <div className="mt-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  loading={reloadingSection === "theme"}
                  disabled={reloadingSection !== null}
                  onClick={() => handleReloadSection("theme")}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Tải lại cấu hình mới nhất
                </Button>
              </div>
            </Alert>
          ) : null}

          {themeError ? (
            <Alert tone="error" role="alert" title="Không thể lưu cấu hình giao diện">
              <p>{themeError}</p>
            </Alert>
          ) : null}

          {themeHint ? (
            <Alert tone="warning" role="status" title="Ràng buộc bộ màu mặc định">
              <p>{themeHint}</p>
            </Alert>
          ) : null}

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-semibold text-[var(--navy)]">
                <Palette className="h-4 w-4 text-primary" aria-hidden="true" />
                Bộ màu được phép &amp; Mặc định BI
              </span>
              <span className="text-xs text-muted">
                Đã bật {draftEnabledThemeIds.length}/{THEMES.length}
              </span>
            </div>

            <div className="space-y-2">
              {THEMES.map((t) => {
                const themeId = t.id as CanonicalThemeId;
                const isEnabled = draftEnabledThemeIds.includes(themeId);
                const isDefault = draftDefaultThemeId === themeId;
                const cannotDisable = isDefault || (isEnabled && draftEnabledThemeIds.length <= 1);

                return (
                  <div
                    key={t.id}
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-3 transition-colors duration-[var(--ui-motion-hover,160ms)]",
                      isDefault
                        ? "border-primary/50 bg-primary/5"
                        : isEnabled
                          ? "border-border/80 bg-surface"
                          : "border-border/50 bg-surface-muted/40 opacity-75",
                    )}
                  >
                    <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
                      <input
                        type="checkbox"
                        checked={isEnabled}
                        disabled={savingTheme || cannotDisable}
                        aria-label={`Bật bộ màu ${t.name}`}
                        onChange={() => handleToggleThemeEnabled(themeId)}
                        className="h-5 w-5 shrink-0 rounded border-border accent-[var(--primary)]"
                      />
                      <span className="flex shrink-0 items-center gap-1" aria-hidden="true">
                        <span
                          className="h-4 w-4 rounded-full border border-black/15"
                          style={{ backgroundColor: t.light.primary }}
                        />
                        <span
                          className="h-4 w-4 rounded-full border border-black/15"
                          style={{ backgroundColor: t.light.secondary }}
                        />
                        <span
                          className="h-4 w-4 rounded-full border border-black/15"
                          style={{ backgroundColor: t.light.accent }}
                        />
                        <span
                          className="h-4 w-4 rounded-full border border-black/15"
                          style={{ backgroundColor: t.light.bg }}
                        />
                      </span>
                      <span className="min-w-0 truncate text-sm font-medium text-foreground">
                        {t.name}
                      </span>
                    </label>

                    <label
                      className={cn(
                        "inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium",
                        isDefault
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-surface text-muted hover:text-foreground",
                        !isEnabled && "cursor-not-allowed opacity-50",
                      )}
                    >
                      <input
                        type="radio"
                        name="bi-default-theme"
                        value={themeId}
                        checked={isDefault}
                        disabled={savingTheme || !isEnabled}
                        aria-label={`Chọn ${t.name} làm mặc định BI`}
                        onChange={() => handleSelectDefaultTheme(themeId)}
                        className="h-4 w-4 accent-[var(--primary)]"
                      />
                      <span>Mặc định BI</span>
                    </label>
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-muted">
              Không thể tắt bộ màu đang chọn làm mặc định BI hoặc tắt toàn bộ bộ màu.
            </p>
          </div>

          <div className="rounded-2xl border border-border/80 bg-surface-muted/30 p-3.5">
            <label
              htmlFor={allowOverrideId}
              className="flex min-h-11 cursor-pointer items-start gap-3"
            >
              <input
                id={allowOverrideId}
                type="checkbox"
                checked={draftAllowUserOverride}
                disabled={savingTheme}
                onChange={(e) => {
                  setThemeError(null);
                  setDraftAllowUserOverride(e.target.checked);
                }}
                className="mt-1 h-5 w-5 shrink-0 rounded border-border accent-[var(--primary)]"
              />
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="block text-sm font-medium text-[var(--navy)]">
                  Cho phép người dùng tự chọn bộ màu
                </span>
                <span className="block text-xs text-muted">
                  Khi tắt, bộ chọn màu trên thanh điều hướng sẽ ẩn và toàn bộ người dùng dùng mặc định BI.
                </span>
              </span>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-border/70 pt-4">
            <Button
              type="button"
              variant="secondary"
              disabled={savingTheme || !previewContext}
              onClick={handlePreviewTheme}
            >
              <Eye className="h-4 w-4" aria-hidden="true" />
              Xem trước màu
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={savingTheme}
              disabled={savingTheme}
              onClick={handleApplyTheme}
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              {savingTheme ? "Đang áp dụng..." : "Áp dụng giao diện"}
            </Button>
          </div>
        </Card>
      </div>
    </PageShell>
  );
}
