"use client";

import { useCallback, useEffect, useId, useMemo, useState, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  Copy,
  Eye,
  FileCode2,
  History,
  Image as ImageIcon,
  Palette,
  PanelLeft,
  PanelTop,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";

import {
  useOptionalBiAppearancePreview,
  type BiAppearancePreviewContextValue,
} from "@/components/appearance/bi-appearance-preview";
import { BrandingRevisionDeleteButton } from "@/components/admin/branding-revision-delete-button";
import {
  BrandingRevisionHistoryMore,
  useBrandingRevisionHistory,
} from "@/components/admin/branding-revision-history";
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
  COMPANY_LEGAL_NAME_MAX_LENGTH,
  DEFAULT_BI_APP_TITLE,
  DEFAULT_BI_BRAND_NAME,
  DEFAULT_BI_COMPANY_LEGAL_NAME,
  DEFAULT_BI_FAVICON_SRC,
  DEFAULT_BI_LAYOUT_ID,
  DEFAULT_BI_LOGO_SRC,
  DEFAULT_BI_SHORT_NAME,
  DEFAULT_BI_SUPPORT_HOTLINE,
  FAVICON_MAX_BYTES,
  LOGO_MAX_BYTES,
  REGISTERED_BI_LAYOUT_IDS,
  SHORT_NAME_MAX_LENGTH,
  SKIN_RASTER_MAX_BYTES,
  SUPPORT_HOTLINE_MAX_LENGTH,
  type AdminAppearanceSettingsPayload,
  type BiLayoutId,
  type BrandingAssetKind,
  type BrandingMutationBody,
  type InstalledSkinPackagePublic,
  type UploadedBrandingAsset,
} from "@/lib/appearance/contract";
import {
  AppearanceValidationError,
  validateSkinPackageManifest,
} from "@/lib/appearance/skin-package-contract";
import hrpartnerGlass from "@/lib/appearance/skins/hrpartner-glass.json";
import { useOptionalTheme } from "@/lib/theme/theme-provider";
import {
  DEFAULT_THEME_ID,
  THEMES,
  type CustomThemeDef,
  type ThemeTokens,
} from "@/lib/theme/theme-registry";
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

type ThemeOptionItem = {
  id: string;
  name: string;
  isCustom: boolean;
  supportedLayouts: readonly BiLayoutId[];
  light: ThemeTokens;
  dark: ThemeTokens;
  backgroundUrl?: string | null;
};

type ValidateSkinResponseData = {
  valid: boolean;
  skin: InstalledSkinPackagePublic;
};

const LAYOUT_METADATA: Record<
  BiLayoutId,
  { label: string; description: string }
> = {
  topnav: {
    label: "Menu ngang",
    description: "Thanh điều hướng ngang trên đầu trang (mặc định).",
  },
  sidebar: {
    label: "Thanh bên",
    description: "Thanh điều hướng dọc cố định bên trái.",
  },
};

const SAMPLE_SKIN_JSON = JSON.stringify(hrpartnerGlass, null, 2);

const APPEARANCE_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  ACTOR_NOT_AVAILABLE: "Tài khoản không khả dụng hoặc chưa được cấp quyền truy cập.",
  FORBIDDEN: "Chỉ Quản trị viên toàn quyền (Full Admin) mới được phép cấu hình giao diện & thương hiệu.",
  CSRF_REJECTED: "Yêu cầu bị từ chối do kiểm tra bảo mật phiên. Vui lòng tải lại trang.",
  INVALID_JSON: "Nội dung JSON không đúng cú pháp.",
  BODY_TOO_LARGE: "Kích thước dữ liệu JSON vượt quá giới hạn cho phép.",
  APPEARANCE_VALIDATION_ERROR: "Dữ liệu cấu hình chưa hợp lệ. Vui lòng kiểm tra lại các trường nhập.",
  BRANDING_ASSET_INVALID: "Tệp ảnh không hợp lệ hoặc vượt quá kích thước/định dạng cho phép.",
  BRANDING_ASSET_TOO_LARGE: "Dung lượng tệp vượt quá giới hạn cho phép.",
  BRANDING_ASSET_NOT_FOUND: "Không tìm thấy tệp nhận diện đã chọn. Vui lòng tải lên lại.",
  BRANDING_REVISION_NOT_FOUND: "Không tìm thấy phiên bản nhận diện cần khôi phục.",
  ORG_BRANDING_VERSION_CONFLICT:
    "Cấu hình thương hiệu đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại cấu hình mới nhất.",
  ORG_THEME_VERSION_CONFLICT:
    "Cấu hình bố cục & bộ màu đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại cấu hình mới nhất.",
  BRANDING_STORAGE_UNAVAILABLE: "Kho lưu trữ tệp nhận diện tạm thời không khả dụng. Vui lòng thử lại sau.",
  APPEARANCE_UNAVAILABLE: "Dịch vụ cấu hình giao diện tạm thời gián đoạn. Vui lòng thử lại sau.",
  SKIN_PACKAGE_SCHEMA_INVALID: "Cấu trúc gói skin JSON không hợp lệ.",
  SKIN_PACKAGE_BUILTIN_ID_FORBIDDEN: "ID gói skin không được trùng với 6 bộ màu dựng sẵn.",
  SKIN_PACKAGE_ID_CONFLICT: "ID gói skin đã tồn tại trong hệ thống.",
  SKIN_PACKAGE_CONTRAST_TOO_LOW: "Độ tương phản màu sắc của gói skin chưa đạt chuẩn WCAG AA (>= 4.5).",
  SKIN_PACKAGE_UNSUPPORTED_LAYOUT: "Danh sách bố cục hỗ trợ (supportedLayouts) trong gói skin không hợp lệ.",
  SKIN_LAYOUT_INCOMPATIBLE: "Bộ màu mặc định BI không tương thích với bố cục Web BI đang chọn.",
  SKIN_PACKAGE_NOT_FOUND: "Không tìm thấy gói skin cần thao tác.",
  SKIN_PACKAGE_IN_USE: "Không thể gỡ gói skin đang được chọn làm mặc định BI. Hãy đổi mặc định trước.",
};

function skinToCustomThemeDef(skin: InstalledSkinPackagePublic): CustomThemeDef {
  return {
    id: skin.skinId,
    name: skin.name,
    light: skin.tokens.light,
    dark: skin.tokens.dark,
    supportedLayouts: skin.supportedLayouts,
    isCustom: true,
    backgroundUrl: skin.backgroundUrl,
  };
}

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
    const { themeId, layoutId, customTheme } = previewContext.preview;
    if (themeId || layoutId || customTheme) {
      previewContext.setPreview({
        ...(themeId ? { themeId } : {}),
        ...(layoutId ? { layoutId } : {}),
        ...(customTheme ? { customTheme } : {}),
      });
    } else {
      previewContext.clearPreview();
    }
    return;
  }
  const {
    brandName,
    shortName,
    companyLegalName,
    supportHotline,
    appTitle,
    logoUrl,
    faviconUrl,
  } = previewContext.preview;
  if (
    brandName ||
    shortName ||
    companyLegalName ||
    supportHotline !== undefined ||
    appTitle ||
    logoUrl ||
    faviconUrl
  ) {
    previewContext.setPreview({
      ...(brandName ? { brandName } : {}),
      ...(shortName ? { shortName } : {}),
      ...(companyLegalName ? { companyLegalName } : {}),
      ...(supportHotline !== undefined ? { supportHotline } : {}),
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
  const shortNameId = useId();
  const companyLegalNameId = useId();
  const supportHotlineId = useId();
  const appTitleId = useId();
  const logoInputId = useId();
  const faviconInputId = useId();
  const allowOverrideId = useId();
  const allowLayoutOverrideId = useId();
  const skinFileInputId = useId();
  const skinRasterInputId = useId();
  const skinJsonTextareaId = useId();

  const [loadState, setLoadState] = useState<LoadState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);
  const savedSettings = loadState.kind === "ready" ? loadState.data : undefined;
  const history = useBrandingRevisionHistory(
    "/api/admin/settings/appearance",
    savedSettings?.branding.version,
    savedSettings?.revisions,
  );

  // Card 1 — Branding draft state
  const [draftBrandName, setDraftBrandName] = useState(DEFAULT_BI_BRAND_NAME);
  const [draftShortName, setDraftShortName] = useState(DEFAULT_BI_SHORT_NAME);
  const [draftCompanyLegalName, setDraftCompanyLegalName] = useState(
    DEFAULT_BI_COMPANY_LEGAL_NAME,
  );
  const [draftSupportHotline, setDraftSupportHotline] = useState(
    DEFAULT_BI_SUPPORT_HOTLINE,
  );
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
  const [deletingRevisionId, setDeletingRevisionId] = useState<string | null>(null);
  const historyHeadingId = useId();
  const [brandingError, setBrandingError] = useState<string | null>(null);
  const [brandingConflict, setBrandingConflict] = useState<ConflictState | null>(null);

  // Card 2 — Layout & Theme draft state
  const [draftLayoutId, setDraftLayoutId] = useState<BiLayoutId>(DEFAULT_BI_LAYOUT_ID);
  const [draftEnabledThemeIds, setDraftEnabledThemeIds] = useState<string[]>(
    () => THEMES.map((t) => t.id),
  );
  const [draftDefaultThemeId, setDraftDefaultThemeId] = useState<string>(DEFAULT_THEME_ID);
  const [draftAllowUserOverride, setDraftAllowUserOverride] = useState(true);
  const [draftAllowUserLayoutOverride, setDraftAllowUserLayoutOverride] = useState(true);
  const [savingTheme, setSavingTheme] = useState(false);
  const [reloadingSection, setReloadingSection] = useState<"branding" | "theme" | null>(null);
  const [themeError, setThemeError] = useState<string | null>(null);
  const [themeHint, setThemeHint] = useState<string | null>(null);
  const [themeConflict, setThemeConflict] = useState<ConflictState | null>(null);

  // Card 3 — Skin package install & management state
  const [skinJsonText, setSkinJsonText] = useState("");
  const [validatingSkin, setValidatingSkin] = useState(false);
  const [installingSkin, setInstallingSkin] = useState(false);
  const [deletingSkinId, setDeletingSkinId] = useState<string | null>(null);
  const [uploadingSkinRaster, setUploadingSkinRaster] = useState(false);
  const [uploadedSkinRaster, setUploadedSkinRaster] = useState<UploadedBrandingAsset | null>(null);
  const [skinError, setSkinError] = useState<string | null>(null);
  const [skinValidationResult, setSkinValidationResult] =
    useState<InstalledSkinPackagePublic | null>(null);

  const syncBrandingDraftFromPayload = useCallback((payload: AdminAppearanceSettingsPayload) => {
    setDraftBrandName(payload.branding.brandName);
    setDraftShortName(payload.branding.shortName ?? DEFAULT_BI_SHORT_NAME);
    setDraftCompanyLegalName(
      payload.branding.companyLegalName ?? DEFAULT_BI_COMPANY_LEGAL_NAME,
    );
    setDraftSupportHotline(payload.branding.supportHotline ?? DEFAULT_BI_SUPPORT_HOTLINE);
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
    const validIds = new Set<string>([
      ...THEMES.map((theme) => theme.id),
      ...payload.skins.map((skin) => skin.skinId),
    ]);
    const enabled = payload.theme.enabledThemeIds.filter((id) => validIds.has(id));
    const safeEnabled = enabled.length > 0 ? enabled : [DEFAULT_THEME_ID];
    const safeDefault = safeEnabled.includes(payload.theme.defaultThemeId)
      ? payload.theme.defaultThemeId
      : safeEnabled[0];
    setDraftLayoutId(payload.theme.layoutId ?? DEFAULT_BI_LAYOUT_ID);
    setDraftEnabledThemeIds(safeEnabled);
    setDraftDefaultThemeId(safeDefault);
    setDraftAllowUserOverride(payload.theme.allowUserThemeOverride);
    setDraftAllowUserLayoutOverride(payload.theme.allowUserLayoutOverride ?? true);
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
                    skins: latest.skins,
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
    const shortName = draftShortName.trim() || DEFAULT_BI_SHORT_NAME;
    const companyLegalName =
      draftCompanyLegalName.trim() || DEFAULT_BI_COMPANY_LEGAL_NAME;
    const supportHotline = draftSupportHotline.trim();
    const appTitle = draftAppTitle.trim() || DEFAULT_BI_APP_TITLE;
    previewContext.setPreview({
      ...(previewContext.preview?.themeId ? { themeId: previewContext.preview.themeId } : {}),
      ...(previewContext.preview?.layoutId ? { layoutId: previewContext.preview.layoutId } : {}),
      ...(previewContext.preview?.customTheme
        ? { customTheme: previewContext.preview.customTheme }
        : {}),
      brandName,
      shortName,
      companyLegalName,
      supportHotline,
      appTitle,
      logoUrl: draftLogoUrl || DEFAULT_BI_LOGO_SRC,
      faviconUrl: draftFaviconUrl || DEFAULT_BI_FAVICON_SRC,
    });
    notify.info({
      title: "Đang xem trước thương hiệu",
      description: "Logo, tiêu đề tab, thông tin nhận diện và favicon chỉ thay đổi trong phiên làm việc này.",
    });
  }, [
    draftAppTitle,
    draftBrandName,
    draftCompanyLegalName,
    draftFaviconUrl,
    draftLogoUrl,
    draftShortName,
    draftSupportHotline,
    notify,
    previewContext,
  ]);

  const submitBrandingMutation = useCallback(
    async (
      bodyPayload: BrandingMutationBody,
      successMessage: string,
    ) => {
      const res = await fetch("/api/admin/settings/appearance/branding", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyPayload),
      });
      const json = (await res.json().catch(() => null)) as ApiEnvelope<AdminAppearanceSettingsPayload> | null;

      if (res.status === 409 && json?.code !== "BRANDING_REVISION_ACTIVE") {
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
      if (bodyPayload.action !== "delete") syncBrandingDraftFromPayload(updated);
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
      if (bodyPayload.action !== "delete") {
        clearPreviewSection(previewContext, "branding");
        router.refresh();
      }
      notify.success({ title: successMessage });
    },
    [notify, previewContext, router, syncBrandingDraftFromPayload],
  );

  const handleApplyBranding = useCallback(async () => {
    if (loadState.kind !== "ready") return;
    const brandName = draftBrandName.trim();
    const shortName = draftShortName.trim();
    const companyLegalName = draftCompanyLegalName.trim();
    const supportHotline = draftSupportHotline.trim();
    const appTitle = draftAppTitle.trim();
    const hasControlChar = (value: string) => /[\u0000-\u001f\u007f]/.test(value);
    if (!brandName || brandName.length > BRAND_NAME_MAX_LENGTH || hasControlChar(brandName)) {
      setBrandingError(`Tên hiển thị phải từ 1 đến ${BRAND_NAME_MAX_LENGTH} ký tự.`);
      return;
    }
    if (!shortName || shortName.length > SHORT_NAME_MAX_LENGTH || hasControlChar(shortName)) {
      setBrandingError(`Tên viết tắt phải từ 1 đến ${SHORT_NAME_MAX_LENGTH} ký tự.`);
      return;
    }
    if (
      !companyLegalName ||
      companyLegalName.length > COMPANY_LEGAL_NAME_MAX_LENGTH ||
      hasControlChar(companyLegalName)
    ) {
      setBrandingError(
        `Tên pháp lý công ty phải từ 1 đến ${COMPANY_LEGAL_NAME_MAX_LENGTH} ký tự.`,
      );
      return;
    }
    if (
      supportHotline.length > SUPPORT_HOTLINE_MAX_LENGTH ||
      hasControlChar(supportHotline)
    ) {
      setBrandingError(
        `Hotline hỗ trợ tối đa ${SUPPORT_HOTLINE_MAX_LENGTH} ký tự và không chứa ký tự điều khiển.`,
      );
      return;
    }
    if (!appTitle || appTitle.length > APP_TITLE_MAX_LENGTH || hasControlChar(appTitle)) {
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
          short_name: shortName,
          company_legal_name: companyLegalName,
          support_hotline: supportHotline,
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
    draftCompanyLegalName,
    draftFaviconAssetId,
    draftLogoAssetId,
    draftShortName,
    draftSupportHotline,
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

  const handleDeleteRevision = useCallback(
    async (revisionId: string, revisionNumber: number) => {
      if (loadState.kind !== "ready") return;
      if (loadState.data.revisions.some((revision) => revision.isActive && revision.revisionId === revisionId)) return;
      setBrandingError(null);
      setBrandingConflict(null);
      setDeletingRevisionId(revisionId);
      try {
        await submitBrandingMutation(
          {
            action: "delete",
            expected_version: loadState.data.branding.version,
            target_revision_id: revisionId,
          },
          `Đã xóa phiên bản #${revisionNumber}`,
        );
      } catch {
        setBrandingError("Không thể kết nối máy chủ khi xóa phiên bản.");
      } finally {
        setDeletingRevisionId(null);
      }
    },
    [loadState, submitBrandingMutation],
  );

  const installedSkins = useMemo(
    () => (loadState.kind === "ready" ? loadState.data.skins : []),
    [loadState],
  );

  const allAvailableThemes = useMemo<ThemeOptionItem[]>(() => {
    const builtIns: ThemeOptionItem[] = THEMES.map((t) => ({
      id: t.id,
      name: t.name,
      isCustom: false,
      supportedLayouts: REGISTERED_BI_LAYOUT_IDS,
      light: t.light,
      dark: t.dark,
    }));
    const customs: ThemeOptionItem[] = installedSkins.map((s) => ({
      id: s.skinId,
      name: s.name,
      isCustom: true,
      supportedLayouts: s.supportedLayouts,
      light: s.tokens.light,
      dark: s.tokens.dark,
      backgroundUrl: s.backgroundUrl,
    }));
    return [...builtIns, ...customs];
  }, [installedSkins]);

  const orderedAvailableThemeIds = useMemo(
    () => allAvailableThemes.map((t) => t.id),
    [allAvailableThemes],
  );

  const selectedDefaultThemeOption = useMemo(
    () => allAvailableThemes.find((t) => t.id === draftDefaultThemeId) ?? null,
    [allAvailableThemes, draftDefaultThemeId],
  );

  const isDefaultLayoutCompatible = useMemo(() => {
    if (!selectedDefaultThemeOption) return false;
    return selectedDefaultThemeOption.supportedLayouts.includes(draftLayoutId);
  }, [draftLayoutId, selectedDefaultThemeOption]);

  const handleSelectLayout = useCallback((layoutId: BiLayoutId) => {
    setThemeError(null);
    setThemeHint(null);
    setDraftLayoutId(layoutId);
  }, []);

  const handleToggleThemeEnabled = useCallback(
    (themeId: string) => {
      setThemeError(null);
      setThemeHint(null);
      setDraftEnabledThemeIds((prev) => {
        const isEnabled = prev.includes(themeId);
        if (!isEnabled) {
          return orderedAvailableThemeIds.filter(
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
    [draftDefaultThemeId, orderedAvailableThemeIds],
  );

  const handleSelectDefaultTheme = useCallback(
    (themeId: string) => {
      setThemeError(null);
      setThemeHint(null);
      setDraftDefaultThemeId(themeId);
      setDraftEnabledThemeIds((prev) =>
        prev.includes(themeId)
          ? prev
          : orderedAvailableThemeIds.filter((id) => id === themeId || prev.includes(id)),
      );
    },
    [orderedAvailableThemeIds],
  );

  const handlePreviewTheme = useCallback(() => {
    if (!previewContext) return;
    const selectedOption = allAvailableThemes.find((t) => t.id === draftDefaultThemeId);
    const customTheme: CustomThemeDef | undefined = selectedOption?.isCustom
      ? {
          id: selectedOption.id,
          name: selectedOption.name,
          light: selectedOption.light,
          dark: selectedOption.dark,
          supportedLayouts: [...selectedOption.supportedLayouts],
          isCustom: true,
          backgroundUrl: selectedOption.backgroundUrl ?? null,
        }
      : undefined;

    const {
      brandName,
      shortName,
      companyLegalName,
      supportHotline,
      appTitle,
      logoUrl,
      faviconUrl,
    } = previewContext.preview ?? {};
    previewContext.setPreview({
      ...(brandName ? { brandName } : {}),
      ...(shortName ? { shortName } : {}),
      ...(companyLegalName ? { companyLegalName } : {}),
      ...(supportHotline !== undefined ? { supportHotline } : {}),
      ...(appTitle ? { appTitle } : {}),
      ...(logoUrl ? { logoUrl } : {}),
      ...(faviconUrl ? { faviconUrl } : {}),
      layoutId: draftLayoutId,
      themeId: draftDefaultThemeId,
      ...(customTheme ? { customTheme } : {}),
    });
    const themeLabel = selectedOption?.name ?? draftDefaultThemeId;
    const layoutLabel = LAYOUT_METADATA[draftLayoutId].label;
    notify.info({
      title: `Đang xem trước "${themeLabel}" · ${layoutLabel}`,
      description: "Chỉ áp dụng trong phiên làm việc này, chưa lưu vào hệ thống hoặc trình duyệt.",
    });
  }, [allAvailableThemes, draftDefaultThemeId, draftLayoutId, notify, previewContext]);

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
    if (!isDefaultLayoutCompatible) {
      setThemeError(
        `Bộ màu mặc định "${selectedDefaultThemeOption?.name ?? draftDefaultThemeId}" không hỗ trợ bố cục ${LAYOUT_METADATA[draftLayoutId].label}. Vui lòng chọn bộ màu hoặc bố cục tương thích.`,
      );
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
          layout_id: draftLayoutId,
          default_theme_id: draftDefaultThemeId,
          enabled_theme_ids: draftEnabledThemeIds,
          allow_user_theme_override: draftAllowUserOverride,
          allow_user_layout_override: draftAllowUserLayoutOverride,
        }),
      });
      const json = (await res.json().catch(() => null)) as ApiEnvelope<AdminAppearanceSettingsPayload> | null;

      if (res.status === 409) {
        setThemeConflict({
          message: resolveErrorMessage(
            json,
            "Cấu hình bố cục & bộ màu đã được thay đổi ở nơi khác.",
          ),
          currentVersion: typeof json?.current_version === "number" ? json.current_version : null,
        });
        return;
      }

      if (!res.ok || json?.ok !== true || !json.data) {
        setThemeError(resolveErrorMessage(json, "Không thể lưu cấu hình bố cục & bộ màu mặc định."));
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
                skins: updated.skins,
              },
            }
          : { kind: "ready", data: updated },
      );
      clearPreviewSection(previewContext, "theme");
      router.refresh();
      notify.success({ title: "Đã áp dụng cấu hình bố cục & bộ màu Web BI" });
    } catch {
      setThemeError("Không thể kết nối máy chủ khi lưu cấu hình giao diện.");
    } finally {
      setSavingTheme(false);
    }
  }, [
    draftAllowUserLayoutOverride,
    draftAllowUserOverride,
    draftDefaultThemeId,
    draftEnabledThemeIds,
    draftLayoutId,
    isDefaultLayoutCompatible,
    loadState,
    notify,
    previewContext,
    router,
    selectedDefaultThemeOption,
    syncThemeDraftFromPayload,
  ]);

  const parseSkinJsonForSubmission = useCallback((): unknown | null => {
    const trimmed = skinJsonText.trim();
    if (!trimmed) {
      setSkinError("Vui lòng nhập hoặc tải lên tệp JSON gói skin.");
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Cú pháp JSON không hợp lệ.";
      setSkinError(`JSON không đúng cú pháp: ${detail}`);
      return null;
    }
    try {
      validateSkinPackageManifest(parsed);
      return parsed;
    } catch (err) {
      if (err instanceof AppearanceValidationError) {
        const baseMsg = APPEARANCE_ERROR_MESSAGES[err.code] ?? err.code;
        const detail = err.message && err.message !== err.code ? ` (${err.message})` : "";
        setSkinError(`${baseMsg}${detail}`);
      } else {
        setSkinError("Gói skin JSON không hợp lệ.");
      }
      return null;
    }
  }, [skinJsonText]);

  const handleSkinFileUpload = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      setSkinError(null);
      setSkinValidationResult(null);
      try {
        const text = await file.text();
        setSkinJsonText(text);
        notify.info({
          title: `Đã nạp tệp "${file.name}"`,
          description: 'Nhấn "Kiểm tra & Xem trước gói skin" để xác thực.',
        });
      } catch {
        setSkinError("Không thể đọc nội dung tệp JSON đã chọn.");
      }
    },
    [notify],
  );

  const handleUploadSkinRaster = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;

      setSkinError(null);
      if (file.size > SKIN_RASTER_MAX_BYTES) {
        setSkinError(
          `Ảnh nền gói skin vượt quá dung lượng tối đa (${formatByteSize(SKIN_RASTER_MAX_BYTES)}).`,
        );
        return;
      }

      setUploadingSkinRaster(true);
      try {
        const formData = new FormData();
        formData.set("kind", "skin_raster");
        formData.set("file", file);

        const res = await fetch("/api/admin/settings/appearance/assets", {
          method: "POST",
          credentials: "same-origin",
          body: formData,
        });
        const body = (await res.json().catch(() => null)) as ApiEnvelope<UploadedBrandingAsset> | null;
        if (!res.ok || body?.ok !== true || !body.data) {
          setSkinError(resolveErrorMessage(body, "Tải lên ảnh nền gói skin thất bại."));
          return;
        }
        setUploadedSkinRaster(body.data);
        notify.success({
          title: "Đã tải lên ảnh nền gói skin",
          description: "Có thể gắn backgroundAssetId vào JSON gói skin trước khi cài đặt.",
        });
      } catch {
        setSkinError("Mất kết nối khi tải lên ảnh nền gói skin.");
      } finally {
        setUploadingSkinRaster(false);
      }
    },
    [notify],
  );

  const handleInjectRasterAssetId = useCallback(() => {
    if (!uploadedSkinRaster) return;
    setSkinError(null);
    const trimmed = skinJsonText.trim();
    try {
      const baseObj = trimmed ? JSON.parse(trimmed) : JSON.parse(SAMPLE_SKIN_JSON);
      if (typeof baseObj !== "object" || baseObj === null || Array.isArray(baseObj)) {
        setSkinError("JSON hiện tại phải là một object để gắn assets.backgroundAssetId.");
        return;
      }
      const record = baseObj as Record<string, unknown>;
      const existingAssets =
        typeof record.assets === "object" &&
        record.assets !== null &&
        !Array.isArray(record.assets)
          ? (record.assets as Record<string, unknown>)
          : {};
      const nextManifest = {
        ...record,
        assets: {
          ...existingAssets,
          backgroundAssetId: uploadedSkinRaster.assetId,
        },
      };
      setSkinJsonText(JSON.stringify(nextManifest, null, 2));
      setSkinValidationResult(null);
      notify.info({ title: "Đã chèn backgroundAssetId vào JSON gói skin" });
    } catch {
      setSkinError("Không thể chèn backgroundAssetId vì JSON hiện tại chưa đúng cú pháp.");
    }
  }, [notify, skinJsonText, uploadedSkinRaster]);

  const handleCopyRasterAssetId = useCallback(async () => {
    if (!uploadedSkinRaster) return;
    try {
      await navigator.clipboard?.writeText(uploadedSkinRaster.assetId);
      notify.info({ title: "Đã sao chép backgroundAssetId" });
    } catch {
      notify.info({ title: `ID ảnh nền: ${uploadedSkinRaster.assetId}` });
    }
  }, [notify, uploadedSkinRaster]);

  const activateSkinPreview = useCallback(
    (skin: InstalledSkinPackagePublic) => {
      if (!previewContext) return;
      const previewLayoutId = skin.supportedLayouts.includes(draftLayoutId)
        ? draftLayoutId
        : skin.supportedLayouts[0];
      const {
        brandName,
        shortName,
        companyLegalName,
        supportHotline,
        appTitle,
        logoUrl,
        faviconUrl,
      } = previewContext.preview ?? {};
      previewContext.setPreview({
        ...(brandName ? { brandName } : {}),
        ...(shortName ? { shortName } : {}),
        ...(companyLegalName ? { companyLegalName } : {}),
        ...(supportHotline !== undefined ? { supportHotline } : {}),
        ...(appTitle ? { appTitle } : {}),
        ...(logoUrl ? { logoUrl } : {}),
        ...(faviconUrl ? { faviconUrl } : {}),
        layoutId: previewLayoutId,
        themeId: skin.skinId,
        customTheme: skinToCustomThemeDef(skin),
      });
      notify.info({
        title: `Đang xem trước gói skin "${skin.name}"`,
        description: `Bố cục xem trước: ${LAYOUT_METADATA[previewLayoutId].label} (chỉ trong phiên làm việc này).`,
      });
    },
    [draftLayoutId, notify, previewContext],
  );

  const handleValidateAndPreviewSkin = useCallback(async () => {
    setSkinError(null);
    setSkinValidationResult(null);
    const parsed = parseSkinJsonForSubmission();
    if (!parsed) return;

    setValidatingSkin(true);
    try {
      const res = await fetch("/api/admin/settings/appearance/skins?validateOnly=true", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed),
      });
      const json = (await res.json().catch(() => null)) as ApiEnvelope<ValidateSkinResponseData> | null;
      if (!res.ok || json?.ok !== true || !json.data?.skin) {
        setSkinError(resolveErrorMessage(json, "Gói skin JSON không hợp lệ hoặc bị từ chối."));
        return;
      }
      setSkinValidationResult(json.data.skin);
      activateSkinPreview(json.data.skin);
    } catch {
      setSkinError("Không thể kết nối máy chủ khi kiểm tra gói skin.");
    } finally {
      setValidatingSkin(false);
    }
  }, [activateSkinPreview, parseSkinJsonForSubmission]);

  const handleInstallSkinPackage = useCallback(async () => {
    if (loadState.kind !== "ready") return;
    setSkinError(null);
    const parsed = parseSkinJsonForSubmission();
    if (!parsed) return;

    setInstallingSkin(true);
    try {
      const res = await fetch("/api/admin/settings/appearance/skins", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed),
      });
      const json = (await res.json().catch(() => null)) as ApiEnvelope<AdminAppearanceSettingsPayload> | null;
      if (!res.ok || json?.ok !== true || !json.data) {
        setSkinError(resolveErrorMessage(json, "Không thể cài đặt gói skin."));
        return;
      }

      const updated = json.data;
      setLoadState((prev) =>
        prev.kind === "ready"
          ? {
              kind: "ready",
              data: {
                ...prev.data,
                skins: updated.skins,
              },
            }
          : { kind: "ready", data: updated },
      );
      setSkinValidationResult(null);
      router.refresh();
      notify.success({
        title: "Đã cài đặt gói skin mới",
        description: "Bạn có thể bật hoặc chọn làm mặc định ở mục Bố cục, Bộ màu & Giao diện.",
      });
    } catch {
      setSkinError("Không thể kết nối máy chủ khi cài đặt gói skin.");
    } finally {
      setInstallingSkin(false);
    }
  }, [loadState.kind, notify, parseSkinJsonForSubmission, router]);

  const handleDeleteSkinPackage = useCallback(
    async (skin: InstalledSkinPackagePublic) => {
      if (loadState.kind !== "ready") return;
      if (loadState.data.theme.defaultThemeId === skin.skinId) {
        setSkinError(APPEARANCE_ERROR_MESSAGES.SKIN_PACKAGE_IN_USE);
        return;
      }

      setSkinError(null);
      setDeletingSkinId(skin.skinId);
      try {
        const res = await fetch(
          `/api/admin/settings/appearance/skins/${encodeURIComponent(skin.skinId)}?expected_version=${loadState.data.theme.version}`,
          {
            method: "DELETE",
            credentials: "same-origin",
          },
        );
        const json = (await res.json().catch(() => null)) as ApiEnvelope<AdminAppearanceSettingsPayload> | null;

        if (res.status === 409) {
          setSkinError(
            resolveErrorMessage(
              json,
              "Không thể gỡ gói skin do đang được dùng hoặc phiên bản giao diện đã thay đổi.",
            ),
          );
          return;
        }

        if (!res.ok || json?.ok !== true || !json.data) {
          setSkinError(resolveErrorMessage(json, "Không thể gỡ gói skin."));
          return;
        }

        const updated = json.data;
        setLoadState((prev) =>
          prev.kind === "ready"
            ? {
                kind: "ready",
                data: {
                  ...prev.data,
                  theme: updated.theme,
                  skins: updated.skins,
                },
              }
            : { kind: "ready", data: updated },
        );
        // Keep unsaved Branding & Layout/AllowOverride drafts intact; only strip deleted skinId
        setDraftEnabledThemeIds((prev) => {
          const next = prev.filter((id) => id !== skin.skinId);
          return next.length > 0 ? next : [updated.theme.defaultThemeId];
        });
        setDraftDefaultThemeId((prev) =>
          prev === skin.skinId ? updated.theme.defaultThemeId : prev,
        );
        if (previewContext?.preview?.themeId === skin.skinId) {
          clearPreviewSection(previewContext, "theme");
        }
        router.refresh();
        notify.success({ title: `Đã gỡ gói skin "${skin.name}"` });
      } catch {
        setSkinError("Không thể kết nối máy chủ khi gỡ gói skin.");
      } finally {
        setDeletingSkinId(null);
      }
    },
    [loadState, notify, previewContext, router],
  );

  const activeSessionThemeName = useMemo(() => {
    const id = themeContext?.themeId;
    if (!id) return null;
    return allAvailableThemes.find((t) => t.id === id)?.name ?? themeContext?.theme.name ?? id;
  }, [allAvailableThemes, themeContext?.theme.name, themeContext?.themeId]);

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

  const { theme } = loadState.data;
  const { revisions } = history;
  const isBusyBranding =
    uploadingKind !== null || savingBranding || restoringRevisionId !== null || deletingRevisionId !== null;

  return (
    <PageShell dataTestId="appearance-settings-workspace">
      <h1 className="sr-only">Giao diện & thương hiệu</h1>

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
              <Button type="button" size="sm" variant="outline" disabled={isBusyBranding} onClick={handleReload}>
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Tải lại
              </Button>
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
                  htmlFor={shortNameId}
                  className="text-sm font-medium text-[var(--navy)]"
                >
                  Tên viết tắt
                </label>
                <span className="font-mono text-xs tabular-nums text-muted">
                  {draftShortName.length}/{SHORT_NAME_MAX_LENGTH}
                </span>
              </div>
              <input
                id={shortNameId}
                type="text"
                maxLength={SHORT_NAME_MAX_LENGTH}
                spellCheck={false}
                required
                value={draftShortName}
                onChange={(e) => {
                  setBrandingError(null);
                  setDraftShortName(e.target.value);
                }}
                placeholder={DEFAULT_BI_SHORT_NAME}
                className="min-h-11 w-full rounded-xl border border-border bg-surface px-3.5 py-2 text-sm text-foreground placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              />
            </div>

            <div className="min-w-0 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={supportHotlineId}
                  className="text-sm font-medium text-[var(--navy)]"
                >
                  Hotline hỗ trợ / CSKH
                </label>
                <span className="font-mono text-xs tabular-nums text-muted">
                  {draftSupportHotline.length}/{SUPPORT_HOTLINE_MAX_LENGTH}
                </span>
              </div>
              <input
                id={supportHotlineId}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                maxLength={SUPPORT_HOTLINE_MAX_LENGTH}
                value={draftSupportHotline}
                onChange={(e) => {
                  setBrandingError(null);
                  setDraftSupportHotline(e.target.value);
                }}
                placeholder={DEFAULT_BI_SUPPORT_HOTLINE}
                className="min-h-11 w-full rounded-xl border border-border bg-surface px-3.5 py-2 text-sm text-foreground placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              />
            </div>

            <div className="min-w-0 space-y-1.5 sm:col-span-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={companyLegalNameId}
                  className="text-sm font-medium text-[var(--navy)]"
                >
                  Tên pháp lý công ty
                </label>
                <span className="font-mono text-xs tabular-nums text-muted">
                  {draftCompanyLegalName.length}/{COMPANY_LEGAL_NAME_MAX_LENGTH}
                </span>
              </div>
              <input
                id={companyLegalNameId}
                type="text"
                maxLength={COMPANY_LEGAL_NAME_MAX_LENGTH}
                required
                value={draftCompanyLegalName}
                onChange={(e) => {
                  setBrandingError(null);
                  setDraftCompanyLegalName(e.target.value);
                }}
                placeholder={DEFAULT_BI_COMPANY_LEGAL_NAME}
                className="min-h-11 w-full rounded-xl border border-border bg-surface px-3.5 py-2 text-sm text-foreground placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              />
            </div>

            <div className="min-w-0 space-y-1.5 sm:col-span-2">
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

          <p className="rounded-xl border border-border/70 bg-surface-muted/30 px-3.5 py-2 text-xs text-muted">
            Xem nhanh nhận diện:{" "}
            <span className="font-medium text-foreground">
              Bản tin {draftBrandName.trim() || DEFAULT_BI_BRAND_NAME}
            </span>
            {" · "}
            Báo cáo chấm công {draftShortName.trim() || DEFAULT_BI_SHORT_NAME}
            {" · "}
            © {new Date().getFullYear()} {draftCompanyLegalName.trim() || DEFAULT_BI_COMPANY_LEGAL_NAME}
            {draftSupportHotline.trim() ? ` · Hotline ${draftSupportHotline.trim()}` : ""}
          </p>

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
                    {draftLogoAssetId ? "Logo tùy chỉnh" : "Logo mặc định hệ thống"}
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
                  Dùng logo mặc định hệ thống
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
                    {draftFaviconAssetId ? "Favicon tùy chỉnh" : "Favicon mặc định hệ thống"}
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
                <h3 id={historyHeadingId} tabIndex={-1} className="text-sm font-semibold text-[var(--navy)]">
                  Lịch sử nhận diện
                </h3>
              </div>
              <span className="text-xs text-muted">{revisions.length} phiên bản</span>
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
                        <div className="flex shrink-0 flex-wrap gap-2">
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
                          <BrandingRevisionDeleteButton
                            revision={rev}
                            disabled={isBusyBranding}
                            loading={deletingRevisionId === rev.revisionId}
                            historyHeadingId={historyHeadingId}
                            onDelete={() => handleDeleteRevision(rev.revisionId, rev.revisionNumber)}
                          />
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            <BrandingRevisionHistoryMore history={history} disabled={isBusyBranding} />
          </div>
        </Card>

        {/* Card 2 — Bố cục, Bộ màu & Giao diện */}
        <Card className="min-w-0 space-y-5 xl:col-span-5">
          <CardHeader
            title="Bố cục, Bộ màu & Giao diện (chỉ BI nội bộ)"
            description="Chọn bố cục điều hướng Web BI, quản lý danh sách bộ màu khả dụng (gồm gói skin đã cài) và bộ màu mặc định."
            action={
              activeSessionThemeName ? (
                <Badge tone="primary">Phiên này: {activeSessionThemeName}</Badge>
              ) : null
            }
          />

          <StatusBanner tone="info">
            <p className="font-medium">Thứ tự ưu tiên hiển thị bộ màu:</p>
            <p className="mt-0.5">Màu cá nhân hợp lệ &amp; tương thích bố cục → Mặc định BI → Mặc định hệ thống</p>
          </StatusBanner>

          {/* Bố cục Web BI */}
          <div className="space-y-2.5">
            <span className="block text-sm font-semibold text-[var(--navy)]">
              Bố cục Web BI
            </span>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2" role="radiogroup" aria-label="Bố cục Web BI">
              {REGISTERED_BI_LAYOUT_IDS.map((layoutId) => {
                const selected = draftLayoutId === layoutId;
                const meta = LAYOUT_METADATA[layoutId];
                const Icon = layoutId === "topnav" ? PanelTop : PanelLeft;
                return (
                  <label
                    key={layoutId}
                    className={cn(
                      "flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl border p-3 transition-colors duration-[var(--ui-motion-hover,160ms)]",
                      selected
                        ? "border-primary bg-primary/5"
                        : "border-border/80 bg-surface hover:bg-surface-muted/40",
                    )}
                  >
                    <input
                      type="radio"
                      name="bi-layout-id"
                      value={layoutId}
                      checked={selected}
                      disabled={savingTheme}
                      onChange={() => handleSelectLayout(layoutId)}
                      className="mt-1 h-4 w-4 shrink-0 accent-[var(--primary)]"
                    />
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="flex items-center gap-1.5 text-sm font-semibold text-[var(--navy)]">
                        <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                        <span>{meta.label}</span>
                      </span>
                      <span className="block text-xs text-muted">{meta.description}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {!isDefaultLayoutCompatible ? (
            <Alert tone="warning" role="alert" title="Bộ màu mặc định không tương thích bố cục">
              <p>
                Bộ màu <strong>{selectedDefaultThemeOption?.name ?? draftDefaultThemeId}</strong> không
                hỗ trợ bố cục <strong>{LAYOUT_METADATA[draftLayoutId].label}</strong>. Vui lòng chọn
                bộ màu mặc định tương thích hoặc đổi bố cục trước khi áp dụng.
              </p>
            </Alert>
          ) : null}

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
                Đã bật {draftEnabledThemeIds.length}/{allAvailableThemes.length}
              </span>
            </div>

            <div className="space-y-2">
              {allAvailableThemes.map((t) => {
                const themeId = t.id;
                const isEnabled = draftEnabledThemeIds.includes(themeId);
                const isDefault = draftDefaultThemeId === themeId;
                const cannotDisable = isDefault || (isEnabled && draftEnabledThemeIds.length <= 1);
                const compatibleWithDraftLayout = t.supportedLayouts.includes(draftLayoutId);

                return (
                  <div
                    key={t.id}
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border p-3 transition-colors duration-[var(--ui-motion-hover,160ms)]",
                      isDefault
                        ? compatibleWithDraftLayout
                          ? "border-primary/50 bg-primary/5"
                          : "border-amber-500/60 bg-amber-500/5"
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
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className="block truncate text-sm font-medium text-foreground">
                          {t.name}
                        </span>
                        <span className="flex flex-wrap items-center gap-1">
                          <Badge tone={t.isCustom ? "primary" : "neutral"}>
                            {t.isCustom ? "Gói skin" : "Dựng sẵn"}
                          </Badge>
                          {t.supportedLayouts.includes("topnav") ? (
                            <Badge tone="neutral">Menu ngang</Badge>
                          ) : null}
                          {t.supportedLayouts.includes("sidebar") ? (
                            <Badge tone="neutral">Thanh bên</Badge>
                          ) : null}
                          {!isEnabled ? <Badge tone="warning">Đang tắt</Badge> : null}
                        </span>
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

          <div className="space-y-3 rounded-2xl border border-border/80 bg-surface-muted/30 p-3.5">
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
                  Khi tắt, toàn bộ người dùng dùng bộ màu mặc định BI (vẫn có thể đổi chế độ Sáng/Tối).
                </span>
              </span>
            </label>

            <label
              htmlFor={allowLayoutOverrideId}
              className="flex min-h-11 cursor-pointer items-start gap-3 border-t border-border/60 pt-3"
            >
              <input
                id={allowLayoutOverrideId}
                type="checkbox"
                checked={draftAllowUserLayoutOverride}
                disabled={savingTheme}
                onChange={(e) => {
                  setThemeError(null);
                  setDraftAllowUserLayoutOverride(e.target.checked);
                }}
                className="mt-1 h-5 w-5 shrink-0 rounded border-border accent-[var(--primary)]"
              />
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="block text-sm font-medium text-[var(--navy)]">
                  Cho phép người dùng tự đổi bố cục menu ngang/dọc
                </span>
                <span className="block text-xs text-muted">
                  Khi tắt, người dùng sẽ bị khóa theo bố cục Web BI mặc định do quản trị chọn.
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
              Xem trước bộ màu &amp; bố cục
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={savingTheme}
              disabled={savingTheme || !isDefaultLayoutCompatible}
              onClick={handleApplyTheme}
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              {savingTheme ? "Đang áp dụng..." : "Áp dụng giao diện"}
            </Button>
          </div>
        </Card>

        {/* Card 3 — Cài đặt & Quản lý Gói Skin JSON */}
        <Card className="min-w-0 space-y-5 xl:col-span-12">
          <CardHeader
            title="Cài đặt & Quản lý Gói Skin JSON"
            description="Tải lên hoặc dán manifest JSON chuẩn schemaVersion 1 (kiểm tra độ tương phản WCAG AA >= 4.5, bố cục hỗ trợ) để mở rộng giao diện Web BI nội bộ."
            action={
              <Badge tone="neutral">{installedSkins.length} gói đã cài</Badge>
            }
          />

          {skinError ? (
            <Alert tone="error" role="alert" title="Lỗi gói skin JSON">
              <p>{skinError}</p>
            </Alert>
          ) : null}

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Trình nhập & kiểm tra JSON */}
            <div className="min-w-0 space-y-4 lg:col-span-7">
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor={skinFileInputId}
                  className={cn(
                    "inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-border bg-surface px-4 py-2 text-sm font-medium text-[var(--navy)] shadow-2xs transition-colors duration-[var(--ui-motion-hover,160ms)] hover:border-primary hover:bg-surface-muted focus-within:ring-2 focus-within:ring-ring/40",
                    (validatingSkin || installingSkin) && "pointer-events-none opacity-60",
                  )}
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  <span>Chọn tệp .json</span>
                  <input
                    id={skinFileInputId}
                    type="file"
                    accept=".json,application/json"
                    disabled={validatingSkin || installingSkin}
                    onChange={handleSkinFileUpload}
                    className="sr-only"
                  />
                </label>

                <Button
                  type="button"
                  variant="ghost"
                  disabled={validatingSkin || installingSkin}
                  onClick={() => {
                    setSkinError(null);
                    setSkinValidationResult(null);
                    setSkinJsonText(SAMPLE_SKIN_JSON);
                  }}
                >
                  <FileCode2 className="h-4 w-4" aria-hidden="true" />
                  Chèn mẫu giao diện Glass
                </Button>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor={skinJsonTextareaId}
                  className="block text-sm font-medium text-[var(--navy)]"
                >
                  Nội dung manifest gói skin (JSON)
                </label>
                <textarea
                  id={skinJsonTextareaId}
                  rows={12}
                  value={skinJsonText}
                  onChange={(e) => {
                    setSkinError(null);
                    setSkinValidationResult(null);
                    setSkinJsonText(e.target.value);
                  }}
                  placeholder={SAMPLE_SKIN_JSON}
                  spellCheck={false}
                  className="w-full rounded-2xl border border-border bg-surface p-3.5 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                />
              </div>

              {/* Optional skin raster uploader */}
              <div className="rounded-2xl border border-border/80 bg-surface-muted/30 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ImageIcon className="h-4 w-4 text-primary" aria-hidden="true" />
                    <span className="text-sm font-semibold text-[var(--navy)]">
                      Ảnh nền tùy chọn cho gói skin (tùy chọn)
                    </span>
                  </div>
                  <span className="text-xs text-muted">
                    PNG hoặc WebP, tối đa {formatByteSize(SKIN_RASTER_MAX_BYTES)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label
                    htmlFor={skinRasterInputId}
                    className={cn(
                      "inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-border bg-surface px-4 py-2 text-sm font-medium text-[var(--navy)] shadow-2xs transition-colors duration-[var(--ui-motion-hover,160ms)] hover:border-primary hover:bg-surface-muted focus-within:ring-2 focus-within:ring-ring/40",
                      uploadingSkinRaster && "pointer-events-none opacity-60",
                    )}
                  >
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    <span>{uploadingSkinRaster ? "Đang tải ảnh nền..." : "Tải ảnh nền (skin_raster)"}</span>
                    <input
                      id={skinRasterInputId}
                      type="file"
                      accept="image/png,image/webp"
                      disabled={uploadingSkinRaster}
                      onChange={handleUploadSkinRaster}
                      className="sr-only"
                    />
                  </label>

                  {uploadedSkinRaster ? (
                    <>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={handleInjectRasterAssetId}
                      >
                        Gắn backgroundAssetId vào JSON
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={handleCopyRasterAssetId}
                      >
                        <Copy className="h-4 w-4" aria-hidden="true" />
                        Sao chép ID
                      </Button>
                    </>
                  ) : null}
                </div>

                {uploadedSkinRaster ? (
                  <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border/80 bg-surface p-2.5 text-xs">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={uploadedSkinRaster.url}
                      alt="Xem trước ảnh nền gói skin"
                      className="h-10 w-16 rounded-lg border border-border/60 object-cover"
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="truncate font-mono font-medium text-foreground">
                        backgroundAssetId: {uploadedSkinRaster.assetId}
                      </p>
                      <p className="text-muted">
                        {uploadedSkinRaster.width && uploadedSkinRaster.height
                          ? `${uploadedSkinRaster.width}×${uploadedSkinRaster.height} · `
                          : ""}
                        {formatByteSize(uploadedSkinRaster.byteSize)}
                      </p>
                    </div>
                  </div>
                ) : null}
              </div>

              {skinValidationResult ? (
                <div
                  data-testid="skin-validation-success"
                  className="rounded-2xl border border-emerald-500/40 bg-emerald-500/5 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                      <span className="text-sm font-semibold text-foreground">
                        {skinValidationResult.name}
                      </span>
                      <Badge tone="success" dot>
                        Hợp lệ · WCAG AA
                      </Badge>
                      <span className="font-mono text-xs text-muted">
                        {skinValidationResult.skinId}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {skinValidationResult.supportedLayouts.map((l) => (
                        <Badge key={l} tone="info">
                          {LAYOUT_METADATA[l].label}
                        </Badge>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-xs font-medium text-muted">Bảng màu chính:</span>
                    <span className="flex items-center gap-1.5">
                      {[
                        skinValidationResult.tokens.light.bg,
                        skinValidationResult.tokens.light.fg,
                        skinValidationResult.tokens.light.primary,
                        skinValidationResult.tokens.light.secondary,
                        skinValidationResult.tokens.light.accent,
                      ].map((hex, idx) => (
                        <span
                          key={idx}
                          title={hex}
                          className="h-5 w-5 rounded-full border border-black/15"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </span>
                    <span className="text-xs font-medium text-muted">8 màu biểu đồ:</span>
                    <span className="flex items-center gap-1">
                      {skinValidationResult.tokens.light.chart.map((hex, idx) => (
                        <span
                          key={idx}
                          title={`chart-${idx + 1}: ${hex}`}
                          className="h-3.5 w-3.5 rounded-full border border-black/15"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </span>
                  </div>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-border/70 pt-4">
                <Button
                  type="button"
                  variant="secondary"
                  loading={validatingSkin}
                  disabled={validatingSkin || installingSkin}
                  onClick={handleValidateAndPreviewSkin}
                >
                  <Eye className="h-4 w-4" aria-hidden="true" />
                  {validatingSkin ? "Đang kiểm tra..." : "Kiểm tra & Xem trước gói skin"}
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  loading={installingSkin}
                  disabled={validatingSkin || installingSkin}
                  onClick={handleInstallSkinPackage}
                >
                  <Check className="h-4 w-4" aria-hidden="true" />
                  {installingSkin ? "Đang cài..." : "Cài gói skin"}
                </Button>
              </div>
            </div>

            {/* Danh sách gói skin đã cài */}
            <div className="min-w-0 space-y-3 lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[var(--navy)]">
                  Danh sách gói skin đã cài
                </h3>
                <span className="text-xs text-muted">{installedSkins.length} gói</span>
              </div>

              {installedSkins.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border p-5 text-center text-sm text-muted">
                  Chưa có gói skin tùy chỉnh nào được cài đặt.
                </div>
              ) : (
                <ul className="space-y-3">
                  {installedSkins.map((skin) => {
                    const isActiveDefault = theme.defaultThemeId === skin.skinId;
                    const isEnabledInPolicy = theme.enabledThemeIds.includes(skin.skinId);
                    const isDeleting = deletingSkinId === skin.skinId;

                    return (
                      <li
                        key={skin.skinId}
                        className={cn(
                          "rounded-2xl border p-4 space-y-3",
                          isActiveDefault
                            ? "border-primary/50 bg-primary/5"
                            : "border-border/80 bg-surface",
                        )}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-sm font-semibold text-foreground">
                                {skin.name}
                              </span>
                              <Badge tone="neutral">v{skin.schemaVersion}</Badge>
                              {isActiveDefault ? (
                                <Badge tone="success" dot>
                                  Mặc định BI
                                </Badge>
                              ) : isEnabledInPolicy ? (
                                <Badge tone="info">Đang bật</Badge>
                              ) : (
                                <Badge tone="warning">Đang tắt</Badge>
                              )}
                            </div>
                            <p className="font-mono text-xs text-muted">{skin.skinId}</p>
                          </div>

                          <div className="flex flex-wrap items-center gap-1">
                            {skin.supportedLayouts.map((l) => (
                              <Badge key={l} tone="neutral">
                                {LAYOUT_METADATA[l].label}
                              </Badge>
                            ))}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5" aria-label="Bảng màu biểu đồ">
                          {skin.tokens.light.chart.map((hex, idx) => (
                            <span
                              key={idx}
                              title={`chart-${idx + 1}: ${hex}`}
                              className="h-4 w-4 rounded-full border border-black/15"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
                          <span className="text-xs text-muted">
                            {isActiveDefault ? (
                              <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300">
                                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                                Đang là mặc định BI
                              </span>
                            ) : (
                              formatTimestamp(skin.createdAt)
                            )}
                          </span>

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={!previewContext || isDeleting}
                              onClick={() => activateSkinPreview(skin)}
                            >
                              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                              Xem trước
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              loading={isDeleting}
                              disabled={isActiveDefault || deletingSkinId !== null}
                              title={
                                isActiveDefault
                                  ? "Đổi bộ màu mặc định BI trước khi gỡ gói skin này"
                                  : undefined
                              }
                              onClick={() => handleDeleteSkinPackage(skin)}
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              {isDeleting ? "Đang gỡ..." : "Gỡ gói"}
                            </Button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </Card>
      </div>
    </PageShell>
  );
}
