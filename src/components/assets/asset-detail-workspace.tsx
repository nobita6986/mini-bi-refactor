"use client";

import {
  ArrowLeftRight,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Download,
  ExternalLink,
  FileText,
  History,
  Image as ImageIcon,
  Pencil,
  Phone,
  QrCode,
  RefreshCw,
  RotateCcw,
  Settings2,
  Trash2,
  Upload,
  UserPlus,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { ASSET_NOTIFICATIONS_CHANGED_EVENT } from "@/lib/assets/asset-contract";
import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { EmptyState } from "@/components/reporting/empty-state";
import { ErrorState } from "@/components/reporting/error-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import {
  CatalogFilterCombobox,
  type CatalogFilterOption,
} from "@/components/ui/catalog-filter-combobox";
import {
  DATA_TABLE_CLASS,
  DATA_TABLE_HEAD_CLASS,
  DATA_TABLE_ROW_CLASS,
  DATA_TABLE_TD_CLASS,
  DATA_TABLE_TH_CLASS,
  DataTableContainer,
  RowActionCluster,
} from "@/components/ui/data-table";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import { VnDateField } from "@/components/ui/vn-date-field";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import { cn } from "@/lib/utils";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";

import { AssetQrStickerDialog } from "./asset-qr-sticker-dialog";
import { AssetUpsertFormDialog } from "./asset-upsert-form-dialog";
import {
  PersonAssetHoldingsDialog,
  type PersonAssetHoldingsDialogTarget,
} from "./person-asset-holdings-dialog";
import styles from "./assets.module.css";
import {
  ASSET_ATTACHMENT_CATEGORIES,
  ASSET_BILLING_CYCLES,
  ASSET_RETURN_CONDITIONS,
  ASSET_STATUSES,
  assetAttachmentCategoryLabel,
  assetClassBadgeMeta,
  assetEventKindBadgeMeta,
  assetStatusBadgeMeta,
  assetTrackingModeBadgeMeta,
  billingCycleLabel,
  buildAssignAssetPayload,
  buildReturnAssetPayload,
  classifyAssetApiFailure,
  computeBulkAssignmentAvailability,
  costCategoryLabel,
  createAssetIdempotencyKey,
  detectForbiddenSecretPattern,
  evaluateAssetExpiryWarning,
  findSecretViolationInRecord,
  formatAssetByteSize,
  formatAssetVnd,
  formatBranchOptionLabel,
  normalizeAssetDetailResponse,
  normalizePersonOptions,
  returnConditionBadgeMeta,
  SECRET_FORBIDDEN_WARNING_MESSAGE,
  simKindLabel,
  type AssetAttachmentCategory,
  type AssetAttachmentItem,
  type AssetBillingCycle,
  type AssetBranchOption,
  type AssetDetailResponseData,
  type AssetHoldingItem,
  type AssetPersonOption,
  type AssetReturnCondition,
  type AssetStatus,
  type AssetWarehouseOption,
} from "./assets-ui-model";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 " +
  "disabled:cursor-not-allowed disabled:opacity-60";

export type AssetDetailInitialTestState = {
  readonly detail?: AssetDetailResponseData | null;
  readonly qrDialogOpen?: boolean;
  readonly assignDialogOpen?: boolean;
  readonly todayIsoForTest?: string;
};

export function AssetDetailWorkspace({
  assetRef,
  initialTestState,
}: {
  assetRef: string;
  initialTestState?: AssetDetailInitialTestState;
}) {
  const notify = useNotify();
  const { brandName } = useOrgBranding();

  const [detail, setDetail] = useState<AssetDetailResponseData | null>(
    initialTestState?.detail ?? null,
  );
  const [loading, setLoading] = useState(
    initialTestState?.detail !== undefined ? false : true,
  );
  const [error, setError] = useState<string | null>(null);
  const [notFoundErr, setNotFoundErr] = useState<string | null>(null);
  const [accessLoss, setAccessLoss] = useState<
    "unauthenticated" | "forbidden" | "account_unavailable" | null
  >(null);
  const [versionConflictMsg, setVersionConflictMsg] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  // Auxiliary fallback options
  const [fetchedPersons, setFetchedPersons] = useState<AssetPersonOption[]>([]);
  const [fetchedBranches, setFetchedBranches] = useState<AssetBranchOption[]>([]);
  const [fetchedWarehouses, setFetchedWarehouses] = useState<AssetWarehouseOption[]>([]);

  // Dialog states
  const [editOpen, setEditOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(initialTestState?.qrDialogOpen ?? false);

  // Assign to Person dialog
  const [assignOpen, setAssignOpen] = useState(initialTestState?.assignDialogOpen ?? false);
  const [assignPersonId, setAssignPersonId] = useState("");
  const [assignQty, setAssignQty] = useState("1");
  const [assignSeatOrSub, setAssignSeatOrSub] = useState("");
  const [assignNote, setAssignNote] = useState("");
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [assignIdemKey, setAssignIdemKey] = useState(() => createAssetIdempotencyKey());

  // Return Holding dialog
  const [returnTarget, setReturnTarget] = useState<AssetHoldingItem | null>(null);
  const [returnCondition, setReturnCondition] = useState<AssetReturnCondition>("GOOD");
  const [returnWarehouseId, setReturnWarehouseId] = useState("");
  const [returnNote, setReturnNote] = useState("");
  const [returnBusy, setReturnBusy] = useState(false);
  const [returnError, setReturnError] = useState<string | null>(null);
  const [returnIdemKey, setReturnIdemKey] = useState(() => createAssetIdempotencyKey());

  // Lifecycle dialog (TRANSFER_BRANCH / CHANGE_STATUS / RENEW_INTANGIBLE)
  const [lifecycleMode, setLifecycleMode] = useState<
    "TRANSFER_BRANCH" | "CHANGE_STATUS" | "RENEW_INTANGIBLE" | null
  >(null);
  const [transferBranchId, setTransferBranchId] = useState("");
  const [transferWarehouseId, setTransferWarehouseId] = useState("");
  const [nextStatus, setNextStatus] = useState<AssetStatus>("IN_STOCK");
  const [renewExpiresOn, setRenewExpiresOn] = useState("");
  const [renewCostVnd, setRenewCostVnd] = useState("");
  const [renewCycle, setRenewCycle] = useState<AssetBillingCycle>("YEARLY");
  const [renewAuto, setRenewAuto] = useState(false);
  const [lifecycleNote, setLifecycleNote] = useState("");
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);
  const [lifecycleIdemKey, setLifecycleIdemKey] = useState(() => createAssetIdempotencyKey());

  // Phase 5 1-Click QR Stocktake
  const [stocktakeNote, setStocktakeNote] = useState("");
  const [stocktakeBusy, setStocktakeBusy] = useState(false);
  const [stocktakeError, setStocktakeError] = useState<string | null>(null);

  // Self acknowledge holding on detail page
  const [ackBusyId, setAckBusyId] = useState<string | null>(null);

  // Quick popup showing all assets held by a clicked person
  const [holderPopupTarget, setHolderPopupTarget] =
    useState<PersonAssetHoldingsDialogTarget | null>(null);

  // Attachments
  const [uploadCategory, setUploadCategory] = useState<AssetAttachmentCategory>("ASSET_PHOTO");
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [deletingAttId, setDeletingAttId] = useState<string | null>(null);

  const reqSeqRef = useRef(0);

  useEffect(() => {
    if (initialTestState?.detail !== undefined && reloadTick === 0) return;
    const reqSeq = ++reqSeqRef.current;
    const controller = new AbortController();

    void (async () => {
      setLoading(true);
      setError(null);
      setNotFoundErr(null);
      try {
        const res = await fetch(`/api/assets/${encodeURIComponent(assetRef)}`, {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        const payload: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;

        if (!res.ok) {
          const failure = classifyAssetApiFailure(res.status, payload);
          if (failure.kind === "unauthenticated") {
            setAccessLoss("unauthenticated");
          } else if (failure.kind === "forbidden") {
            setAccessLoss(
              failure.code === "ACTOR_NOT_AVAILABLE" ? "account_unavailable" : "forbidden",
            );
          } else if (failure.kind === "not_found") {
            setNotFoundErr(failure.message);
          } else {
            setError(failure.message);
          }
          setLoading(false);
          return;
        }

        const parsed = normalizeAssetDetailResponse(payload);
        if (!parsed) {
          setError("Hồ sơ tài sản trả về không đúng định dạng quy định.");
          setLoading(false);
          return;
        }
        setDetail(parsed);
        setVersionConflictMsg(null);
        setLoading(false);
      } catch {
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;
        setError("Không thể kết nối máy chủ để tải hồ sơ tài sản.");
        setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [assetRef, initialTestState?.detail, reloadTick]);

  // Lazy load person options when Assign dialog opens
  useEffect(() => {
    if (
      !assignOpen ||
      (detail?.person_options && detail.person_options.length > 0) ||
      fetchedPersons.length > 0
    ) {
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(
          "/api/admin/organization/persons?status=active&link_state=all&page=1&page_size=100",
          {
            method: "GET",
            cache: "no-store",
            signal: controller.signal,
            headers: { Accept: "application/json" },
          },
        );
        const payload = (await res.json().catch(() => null)) as {
          persons?: unknown[];
          data?: { persons?: unknown[] };
        } | null;
        if (!res.ok || !payload) return;
        const parsed = normalizePersonOptions(payload.persons ?? payload.data?.persons);
        if (parsed.length > 0) setFetchedPersons(parsed);
      } catch {
        // Ignore fallback lookup errors
      }
    })();
    return () => controller.abort();
  }, [assignOpen, detail?.person_options, fetchedPersons.length]);

  // Lazy load branches when Transfer dialog opens
  useEffect(() => {
    if (
      lifecycleMode !== "TRANSFER_BRANCH" ||
      (detail?.branches && detail.branches.length > 0) ||
      fetchedBranches.length > 0
    ) {
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch("/api/branches?q=&lifecycle_group=ACTIVE&branch_kind=ALL", {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: {
            items?: Array<{
              branch_id: string;
              branch_code: string;
              display_name: string;
              branch_kind?: string;
            }>;
          };
        } | null;
        if (res.ok && payload?.data?.items) {
          setFetchedBranches(payload.data.items);
        }
      } catch {
        // Ignore fallback lookup errors
      }
    })();
    return () => controller.abort();
  }, [detail?.branches, fetchedBranches.length, lifecycleMode]);

  // Lazy load warehouses for target branch during Transfer or Return
  const warehouseLookupBranchId =
    lifecycleMode === "TRANSFER_BRANCH"
      ? transferBranchId
      : returnTarget
        ? detail?.asset.branch_id ?? ""
        : "";

  useEffect(() => {
    if (!warehouseLookupBranchId) return;
    const hasInDetail = (detail?.warehouses ?? []).some(
      (w) => w.branch_id === warehouseLookupBranchId,
    );
    const hasInFetched = fetchedWarehouses.some(
      (w) => w.branch_id === warehouseLookupBranchId,
    );
    if (hasInDetail || hasInFetched) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(
          `/api/branches/${encodeURIComponent(warehouseLookupBranchId)}`,
          {
            method: "GET",
            cache: "no-store",
            signal: controller.signal,
            headers: { Accept: "application/json" },
          },
        );
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: {
            warehouses?: Array<{
              warehouse_id: string;
              branch_id?: string;
              warehouse_code: string;
              display_name: string;
              warehouse_kind: string;
              active: boolean;
            }>;
          };
        } | null;
        if (!res.ok || !payload?.data?.warehouses) return;
        const loaded = payload.data.warehouses.map((w) => ({
          warehouse_id: w.warehouse_id,
          branch_id: w.branch_id ?? warehouseLookupBranchId,
          warehouse_code: w.warehouse_code,
          display_name: w.display_name,
          warehouse_kind: w.warehouse_kind,
          active: w.active,
        }));
        setFetchedWarehouses((prev) => [
          ...prev.filter((w) => w.branch_id !== warehouseLookupBranchId),
          ...loaded,
        ]);
      } catch {
        // Ignore fallback lookup errors
      }
    })();
    return () => controller.abort();
  }, [detail?.warehouses, fetchedWarehouses, warehouseLookupBranchId]);

  const asset = detail?.asset ?? null;
  const viewer = detail?.viewer ?? null;

  const effectivePersons = useMemo(
    () =>
      detail?.person_options && detail.person_options.length > 0
        ? detail.person_options
        : fetchedPersons,
    [detail, fetchedPersons],
  );

  const personComboboxOptions = useMemo<CatalogFilterOption[]>(
    () =>
      effectivePersons.map((p) => ({
        id: p.person_id,
        label: p.employee_code ? `${p.display_name} · ${p.employee_code}` : p.display_name,
        keywords: [p.employee_code, p.phone].filter(Boolean).join(" "),
      })),
    [effectivePersons],
  );

  const effectiveBranches = useMemo(
    () =>
      detail?.branches && detail.branches.length > 0 ? detail.branches : fetchedBranches,
    [detail, fetchedBranches],
  );

  const branchComboboxOptions = useMemo<CatalogFilterOption[]>(
    () =>
      effectiveBranches.map((b) => ({
        id: b.branch_id,
        label: formatBranchOptionLabel(b.display_name, b.branch_code),
        keywords: b.branch_code,
      })),
    [effectiveBranches],
  );

  const allWarehouses = useMemo(() => {
    const combined = [...(detail?.warehouses ?? []), ...fetchedWarehouses];
    const seen = new Set<string>();
    return combined.filter((w) => {
      if (seen.has(w.warehouse_id)) return false;
      seen.add(w.warehouse_id);
      return w.active;
    });
  }, [detail, fetchedWarehouses]);

  const transferWarehouseOptions = useMemo<CatalogFilterOption[]>(
    () =>
      allWarehouses
        .filter((w) => !transferBranchId || !w.branch_id || w.branch_id === transferBranchId)
        .map((w) => ({
          id: w.warehouse_id,
          label: `${w.display_name} (${w.warehouse_code})`,
          keywords: w.warehouse_code,
        })),
    [allWarehouses, transferBranchId],
  );

  const returnWarehouseOptions = useMemo<CatalogFilterOption[]>(
    () =>
      allWarehouses
        .filter((w) => !asset || !asset.branch_id || !w.branch_id || w.branch_id === asset.branch_id)
        .map((w) => ({
          id: w.warehouse_id,
          label: `${w.display_name} (${w.warehouse_code})`,
          keywords: w.warehouse_code,
        })),
    [allWarehouses, asset],
  );

  const bulkMath = useMemo(() => {
    if (!asset) return null;
    const reqQty = /^\d+$/.test(assignQty.trim()) ? Number(assignQty.trim()) : 0;
    return computeBulkAssignmentAvailability({
      trackingMode: asset.tracking_mode,
      totalQuantity: asset.total_quantity,
      availableQuantity: asset.available_quantity,
      requestedQuantity: reqQty,
    });
  }, [asset, assignQty]);

  const openAssignDialog = () => {
    if (!asset) return;
    setAssignPersonId("");
    setAssignQty("1");
    setAssignSeatOrSub("");
    setAssignNote("");
    setAssignError(null);
    setAssignIdemKey(createAssetIdempotencyKey());
    setAssignOpen(true);
  };

  const openReturnDialog = (holding: AssetHoldingItem) => {
    setReturnTarget(holding);
    setReturnCondition("GOOD");
    setReturnWarehouseId(asset?.warehouse_id ?? "");
    setReturnNote("");
    setReturnError(null);
    setReturnIdemKey(createAssetIdempotencyKey());
  };

  const openLifecycleDialog = (
    mode: "TRANSFER_BRANCH" | "CHANGE_STATUS" | "RENEW_INTANGIBLE",
  ) => {
    if (!asset) return;
    setLifecycleMode(mode);
    setTransferBranchId(asset.branch_id);
    setTransferWarehouseId("");
    setNextStatus(asset.status);
    setRenewExpiresOn(asset.expires_on ?? "");
    setRenewCostVnd(
      asset.renewal_cost_vnd !== null ? String(Math.round(asset.renewal_cost_vnd)) : "",
    );
    setRenewCycle(
      (ASSET_BILLING_CYCLES as readonly string[]).includes(asset.billing_cycle ?? "")
        ? (asset.billing_cycle as AssetBillingCycle)
        : "YEARLY",
    );
    setRenewAuto(asset.auto_renew);
    setLifecycleNote("");
    setLifecycleError(null);
    setLifecycleIdemKey(createAssetIdempotencyKey());
  };

  // Submit Assign to Person
  const handleAssignSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!asset || assignBusy) return;
    setAssignError(null);

    const built = buildAssignAssetPayload({
      holderPersonId: assignPersonId,
      assignedQuantity: assignQty,
      seatOrSubIdentifier: assignSeatOrSub,
      handoverNote: assignNote,
      asset,
    });
    if (!built.ok) {
      setAssignError(built.message);
      return;
    }

    setAssignBusy(true);
    try {
      const res = await fetch(`/api/assets/${encodeURIComponent(asset.asset_id)}/assign`, {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": assignIdemKey,
        },
        body: JSON.stringify({
          ...built.body,
          expected_version: asset.version,
        }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyAssetApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setAssignIdemKey(createAssetIdempotencyKey());
        if (failure.isVersionConflict) setVersionConflictMsg(failure.message);
        setAssignError(failure.message);
        setAssignBusy(false);
        return;
      }
      setAssignBusy(false);
      setAssignOpen(false);
      notify.success({ title: "Đã bàn giao tài sản / CCDC cho cá nhân" });
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(ASSET_NOTIFICATIONS_CHANGED_EVENT));
      }
      setReloadTick((t) => t + 1);
    } catch {
      setAssignBusy(false);
      setAssignError("Mất kết nối mạng khi bàn giao tài sản. Vui lòng thử lại.");
    }
  };

  // Submit Return Holding to Branch Warehouse
  const handleReturnSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!asset || !returnTarget || returnBusy) return;
    setReturnError(null);

    const built = buildReturnAssetPayload({
      holdingId: returnTarget.holding_id,
      expectedVersion: returnTarget.version,
      returnCondition,
      returnedToWarehouseId: returnWarehouseId,
      returnNote,
    });
    if (!built.ok) {
      setReturnError(built.message);
      return;
    }

    setReturnBusy(true);
    try {
      const res = await fetch(`/api/assets/${encodeURIComponent(asset.asset_id)}/return`, {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": returnIdemKey,
        },
        body: JSON.stringify(built.body),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyAssetApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setReturnIdemKey(createAssetIdempotencyKey());
        if (failure.isVersionConflict) setVersionConflictMsg(failure.message);
        setReturnError(failure.message);
        setReturnBusy(false);
        return;
      }
      setReturnBusy(false);
      setReturnTarget(null);
      notify.success({ title: "Đã thu hồi tài sản / CCDC về Kho đơn vị" });
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(ASSET_NOTIFICATIONS_CHANGED_EVENT));
      }
      setReloadTick((t) => t + 1);
    } catch {
      setReturnBusy(false);
      setReturnError("Mất kết nối mạng khi thu hồi tài sản. Vui lòng thử lại.");
    }
  };

  // Submit Lifecycle Mutation
  const handleLifecycleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!asset || !lifecycleMode || lifecycleBusy) return;
    setLifecycleError(null);

    const secretCheck = detectForbiddenSecretPattern(lifecycleNote);
    if (secretCheck.blocked) {
      setLifecycleError(SECRET_FORBIDDEN_WARNING_MESSAGE);
      return;
    }

    const body: Record<string, unknown> = {
      action: lifecycleMode,
      expected_version: asset.version,
      note: lifecycleNote.trim(),
    };

    if (lifecycleMode === "TRANSFER_BRANCH") {
      if (!transferBranchId || !transferWarehouseId) {
        setLifecycleError("Vui lòng chọn Chi nhánh đích và Kho tiếp nhận đích.");
        return;
      }
      body.to_branch_id = transferBranchId;
      body.to_warehouse_id = transferWarehouseId;
    } else if (lifecycleMode === "CHANGE_STATUS") {
      body.status = nextStatus;
    } else if (lifecycleMode === "RENEW_INTANGIBLE") {
      if (!renewExpiresOn.trim()) {
        setLifecycleError("Vui lòng chọn ngày hết hạn mới của bản quyền / tài sản số.");
        return;
      }
      body.expires_on = renewExpiresOn.trim();
      body.billing_cycle = renewCycle;
      body.auto_renew = renewAuto;
      const cleanedCost = renewCostVnd.replace(/[.,\s]/g, "").trim();
      if (cleanedCost !== "") {
        if (!/^\d+$/.test(cleanedCost)) {
          setLifecycleError("Chi phí gia hạn phải là số nguyên VNĐ không âm.");
          return;
        }
        body.renewal_cost_vnd = Number(cleanedCost);
      }
    }

    setLifecycleBusy(true);
    try {
      const res = await fetch(`/api/assets/${encodeURIComponent(asset.asset_id)}/lifecycle`, {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": lifecycleIdemKey,
        },
        body: JSON.stringify(body),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyAssetApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setLifecycleIdemKey(createAssetIdempotencyKey());
        if (failure.isVersionConflict) setVersionConflictMsg(failure.message);
        setLifecycleError(failure.message);
        setLifecycleBusy(false);
        return;
      }
      setLifecycleBusy(false);
      setLifecycleMode(null);
      notify.success({ title: "Đã cập nhật vòng đời tài sản thành công" });
      setReloadTick((t) => t + 1);
    } catch {
      setLifecycleBusy(false);
      setLifecycleError("Mất kết nối mạng khi cập nhật vòng đời tài sản.");
    }
  };

  // Phase 5 1-Click QR Stocktake Verification
  const handleVerifyStocktake = async () => {
    if (!asset || stocktakeBusy) return;
    const secretCheck = detectForbiddenSecretPattern(stocktakeNote);
    if (secretCheck.blocked) {
      setStocktakeError(SECRET_FORBIDDEN_WARNING_MESSAGE);
      return;
    }

    setStocktakeBusy(true);
    setStocktakeError(null);
    try {
      const res = await fetch(`/api/assets/${encodeURIComponent(asset.asset_id)}/stocktake`, {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": createAssetIdempotencyKey(),
        },
        body: JSON.stringify({
          note: stocktakeNote.trim() || "Xác nhận kiểm kê thực tế còn đủ qua mã QR",
        }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        setStocktakeError(classifyAssetApiFailure(res.status, payload).message);
        setStocktakeBusy(false);
        return;
      }
      setStocktakeBusy(false);
      setStocktakeNote("");
      notify.success({
        title: `Đã xác nhận kiểm kê tài sản ${asset.asset_code}`,
      });
      setReloadTick((t) => t + 1);
    } catch {
      setStocktakeBusy(false);
      setStocktakeError("Mất kết nối mạng khi gửi xác nhận kiểm kê.");
    }
  };

  // Self Acknowledge from Asset Detail Page (when scanning QR on handed-over device)
  const handleAcknowledgeHolding = async (holding: AssetHoldingItem) => {
    if (!asset || ackBusyId) return;
    setAckBusyId(holding.holding_id);
    try {
      const res = await fetch(
        `/api/assets/${encodeURIComponent(asset.asset_id)}/acknowledge`,
        {
          method: "POST",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "Idempotency-Key": createAssetIdempotencyKey(),
          },
          body: JSON.stringify({
            holding_id: holding.holding_id,
            expected_version: holding.version,
          }),
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        notify.error({
          title: "Không thể xác nhận bàn giao",
          description: classifyAssetApiFailure(res.status, payload).message,
        });
        setAckBusyId(null);
        return;
      }
      setAckBusyId(null);
      notify.success({ title: "Đã ký nhận bàn giao thiết bị / CCDC" });
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(ASSET_NOTIFICATIONS_CHANGED_EVENT));
      }
      setReloadTick((t) => t + 1);
    } catch {
      setAckBusyId(null);
      notify.error({ title: "Mất kết nối mạng khi ký nhận bàn giao" });
    }
  };

  // Upload Attachment
  const handleUploadAttachment = async (event: FormEvent) => {
    event.preventDefault();
    if (!asset || uploadBusy) return;
    if (!uploadFile) {
      setUploadError("Vui lòng chọn tệp ảnh hoặc PDF cần đính kèm.");
      return;
    }
    const secretCheck = detectForbiddenSecretPattern(uploadTitle);
    if (secretCheck.blocked) {
      setUploadError(SECRET_FORBIDDEN_WARNING_MESSAGE);
      return;
    }

    const formData = new FormData();
    formData.set("file", uploadFile);
    formData.set("category", uploadCategory);
    formData.set("title", uploadTitle.trim() || uploadFile.name);

    setUploadBusy(true);
    setUploadError(null);
    try {
      const res = await fetch(
        `/api/assets/${encodeURIComponent(asset.asset_id)}/attachments`,
        {
          method: "POST",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Idempotency-Key": createAssetIdempotencyKey(),
          },
          body: formData,
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        setUploadError(classifyAssetApiFailure(res.status, payload).message);
        setUploadBusy(false);
        return;
      }
      setUploadBusy(false);
      setUploadTitle("");
      setUploadFile(null);
      notify.success({ title: "Đã tải lên hình ảnh / chứng từ tài sản" });
      setReloadTick((t) => t + 1);
    } catch {
      setUploadBusy(false);
      setUploadError("Mất kết nối mạng khi tải tệp đính kèm.");
    }
  };

  const handleDeleteAttachment = async (att: AssetAttachmentItem) => {
    if (!asset || deletingAttId) return;
    setDeletingAttId(att.attachment_id);
    try {
      const res = await fetch(
        `/api/assets/${encodeURIComponent(asset.asset_id)}/attachments/${encodeURIComponent(att.attachment_id)}`,
        {
          method: "DELETE",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Idempotency-Key": createAssetIdempotencyKey(),
          },
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        notify.error({
          title: "Không thể xóa chứng từ",
          description: classifyAssetApiFailure(res.status, payload).message,
        });
        setDeletingAttId(null);
        return;
      }
      setDeletingAttId(null);
      notify.success({ title: "Đã xóa tệp đính kèm" });
      setReloadTick((t) => t + 1);
    } catch {
      setDeletingAttId(null);
      notify.error({ title: "Mất kết nối mạng khi xóa tệp đính kèm" });
    }
  };

  if (accessLoss === "unauthenticated") {
    return (
      <PageShell>
        <StatusBanner tone="warning" title="Phiên đăng nhập đã hết hạn">
          Vui lòng{" "}
          <Link
            href={`/login?next=${encodeURIComponent(`/assets/${assetRef}`)}`}
            className="font-semibold underline"
          >
            đăng nhập lại
          </Link>{" "}
          để xem hồ sơ tài sản và xác nhận kiểm kê QR.
        </StatusBanner>
      </PageShell>
    );
  }
  if (accessLoss === "account_unavailable") return <AccountUnavailable />;
  if (accessLoss === "forbidden") return <AccessDenied />;

  if (notFoundErr) {
    return (
      <PageShell>
        <ErrorState title="Không tìm thấy thẻ tài sản" detail={notFoundErr} />
        <div className="pt-2">
          <Link href="/assets" className={buttonClasses({ variant: "secondary" })}>
            ← Quay lại Trung tâm Kho &amp; Tài sản
          </Link>
        </div>
      </PageShell>
    );
  }

  if (error && !detail) {
    return (
      <PageShell>
        <ErrorState title="Không tải được hồ sơ tài sản" detail={error} />
        <div className="flex flex-wrap gap-2 pt-2">
          <Button type="button" variant="primary" onClick={() => setReloadTick((t) => t + 1)}>
            Thử lại
          </Button>
          <Link href="/assets" className={buttonClasses({ variant: "secondary" })}>
            ← Quay lại danh sách
          </Link>
        </div>
      </PageShell>
    );
  }

  if (loading && !asset) {
    return (
      <PageShell>
        <div
          className={cn(styles.surfacePanel, "p-10 text-center text-sm text-muted")}
          role="status"
        >
          Đang tải hồ sơ tài sản &amp; lịch sử bàn giao…
        </div>
      </PageShell>
    );
  }

  if (!asset || !detail) return null;

  const classMeta = assetClassBadgeMeta(asset.asset_class);
  const modeMeta = assetTrackingModeBadgeMeta(asset.tracking_mode);
  const statusMeta = assetStatusBadgeMeta(asset.status);
  const canManage = viewer?.can_manage_assets === true;
  const canAssign = viewer?.can_assign_assets === true;
  const canVerifyStocktake = viewer?.can_verify_stocktake === true;

  const expiryDate =
    asset.asset_class === "INTANGIBLE" ? asset.expires_on : asset.warranty_expires_on;
  const expiryWarn = evaluateAssetExpiryWarning(
    expiryDate,
    initialTestState?.todayIsoForTest,
  );

  const assignLiveSecret = findSecretViolationInRecord({
    seat: assignSeatOrSub,
    note: assignNote,
  });

  return (
    <PageShell dataTestId="asset-detail-page">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href="/assets"
          className="inline-flex min-h-10 items-center text-sm font-medium text-primary hover:underline"
        >
          ← Quay lại Trung tâm Kho &amp; Tài sản
        </Link>
        {asset.branch_id ? (
          <Link
            href={`/branches/${encodeURIComponent(asset.branch_id)}?tab=warehouses`}
            className="inline-flex min-h-10 items-center text-xs font-medium text-muted hover:text-primary hover:underline"
          >
            Mở Kho đơn vị: {asset.branch_name || asset.branch_code} →
          </Link>
        ) : null}
      </div>

      <PageHeader
        eyebrow={`Thẻ định danh tài sản · ${brandName} · ${asset.asset_code}`}
        title={asset.display_name}
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge tone={statusMeta.tone} dot dataTestId="asset-detail-status-badge">
              {statusMeta.label}
            </StatusBadge>
            <StatusBadge tone={classMeta.tone}>{classMeta.label}</StatusBadge>
            <StatusBadge tone={modeMeta.tone}>{modeMeta.label}</StatusBadge>
          </div>
        }
        description={`${costCategoryLabel(asset.cost_category_code)} · Đơn vị: ${
          asset.branch_name || asset.branch_code || "—"
        } · Kho: ${asset.warehouse_name || asset.warehouse_code || "—"}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={loading}
              onClick={() => setReloadTick((t) => t + 1)}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden="true" />
              Làm mới
            </Button>
            <Button
              type="button"
              variant="soft"
              size="sm"
              onClick={() => setQrOpen(true)}
              data-testid="asset-detail-open-qr-btn"
            >
              <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
              In tem QR
            </Button>
            {canAssign && asset.available_quantity > 0 ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={openAssignDialog}
                data-testid="asset-detail-assign-btn"
              >
                <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                Giao cho cá nhân
              </Button>
            ) : null}
            {canManage ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setEditOpen(true)}
                data-testid="asset-detail-edit-btn"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                Sửa hồ sơ
              </Button>
            ) : null}
          </div>
        }
      />

      {versionConflictMsg ? (
        <StatusBanner
          tone="warning"
          title="Dữ liệu tài sản vừa thay đổi ở phiên khác"
          dataTestId="asset-version-conflict-banner"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{versionConflictMsg}</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setReloadTick((t) => t + 1)}
            >
              Tải bản mới nhất
            </Button>
          </div>
        </StatusBanner>
      ) : null}

      {/* Phase 5: 1-Click QR Stocktake Verification Bar */}
      <section
        className={styles.stocktakeCallout}
        aria-label="Kiểm kê nhanh bằng mã QR"
        data-testid="asset-stocktake-card"
      >
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <ClipboardCheck className="h-4 w-4 text-primary" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-[var(--navy)]">
                Kiểm kê thực tế tại chỗ (QR Stocktake)
              </h2>
              {asset.last_stocktake_at ? (
                <StatusBadge tone="success" dataTestId="asset-last-stocktake-badge">
                  Đã kiểm kê: {formatVnDateTime(asset.last_stocktake_at)}
                  {asset.last_stocktake_by_display_name
                    ? ` · ${asset.last_stocktake_by_display_name}`
                    : ""}
                </StatusBadge>
              ) : (
                <StatusBadge tone="neutral">Chưa có lượt xác nhận kiểm kê</StatusBadge>
              )}
            </div>
            <p className="text-xs text-muted">
              Khi quét tem QR bằng điện thoại tại văn phòng / chi nhánh, bấm{" "}
              <strong>Xác nhận kiểm kê còn đủ</strong> để ghi vào sổ kiểm toán bất biến.
            </p>
            {stocktakeError ? (
              <p className="text-xs font-medium text-rose-600">{stocktakeError}</p>
            ) : null}
          </div>

          {canVerifyStocktake ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                type="text"
                maxLength={240}
                value={stocktakeNote}
                disabled={stocktakeBusy}
                onChange={(e) => setStocktakeNote(e.target.value)}
                placeholder="Ghi chú tình trạng kiểm kê (tùy chọn)…"
                className="h-10 min-w-[15rem] rounded-lg border border-border bg-surface px-3 text-xs text-foreground placeholder:text-muted focus:border-primary focus:outline-none"
                data-testid="asset-stocktake-note-input"
              />
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={stocktakeBusy}
                disabled={stocktakeBusy}
                onClick={() => void handleVerifyStocktake()}
                data-testid="asset-stocktake-verify-btn"
              >
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                Xác nhận kiểm kê còn đủ
              </Button>
            </div>
          ) : null}
        </div>
      </section>

      {/* Master Profile & Lifecycle Actions */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <section
          className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4 lg:col-span-2")}
          data-bi-panel="card"
          data-testid="asset-profile-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3">
            <h2 className="text-base font-semibold text-[var(--navy)]">
              Thông tin định danh &amp; Tồn kho
            </h2>
            <span className="font-mono text-xs text-muted">
              Phiên bản v{asset.version}
              {asset.updated_at ? ` · ${formatVnDateTime(asset.updated_at)}` : ""}
            </span>
          </div>

          <dl className="grid grid-cols-1 gap-3.5 text-sm sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <dt className="text-xs text-muted">Mã tài sản</dt>
              <dd className="mt-0.5 font-mono font-bold text-[var(--navy)]">
                {asset.asset_code}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Đơn vị quản lý</dt>
              <dd className="mt-0.5 font-semibold text-foreground">
                {asset.branch_name || asset.branch_code || "—"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Kho lưu trữ gốc</dt>
              <dd className="mt-0.5 font-medium text-foreground">
                {asset.warehouse_name || asset.warehouse_code || "—"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Tồn kho khả dụng / Tổng SL</dt>
              <dd className="mt-0.5 font-mono font-semibold tabular-nums text-foreground">
                {asset.available_quantity} / {asset.total_quantity} (Đang giao:{" "}
                {Math.max(0, asset.total_quantity - asset.available_quantity)})
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Nguyên giá mua sắm</dt>
              <dd className="mt-0.5 font-mono font-semibold tabular-nums text-foreground">
                {formatAssetVnd(asset.purchase_cost_vnd)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Ngày mua / tiếp nhận</dt>
              <dd className="mt-0.5 font-mono text-foreground">
                {formatVnDate(asset.purchase_date)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Nhà cung cấp</dt>
              <dd className="mt-0.5 text-foreground">{asset.vendor_name || "—"}</dd>
            </div>

            {asset.asset_class === "PHYSICAL" ? (
              <>
                <div>
                  <dt className="text-xs text-muted">Hãng / Model</dt>
                  <dd className="mt-0.5 text-foreground">{asset.brand_model || "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Số Serial / IMEI</dt>
                  <dd className="mt-0.5 font-mono text-foreground">
                    {asset.serial_or_imei || "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Hạn bảo hành</dt>
                  <dd className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-foreground">
                    <span>{formatVnDate(asset.warranty_expires_on)}</span>
                    {expiryWarn.isWarning && expiryWarn.label ? (
                      <StatusBadge tone={expiryWarn.tone}>{expiryWarn.label}</StatusBadge>
                    ) : null}
                  </dd>
                </div>
                {asset.cost_category_code === "TELECOM_SIM" || asset.sim_phone_number ? (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-muted">Thông tin SIM công vụ</dt>
                    <dd className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-foreground">
                      {asset.sim_phone_number ? (
                        <a
                          href={`tel:${asset.sim_phone_number}`}
                          className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                        >
                          <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                          {asset.sim_phone_number}
                        </a>
                      ) : (
                        <span>Chưa cập nhật SĐT</span>
                      )}
                      {asset.sim_carrier ? (
                        <StatusBadge tone="info">{asset.sim_carrier}</StatusBadge>
                      ) : null}
                      {asset.sim_kind ? (
                        <StatusBadge tone="neutral">{simKindLabel(asset.sim_kind)}</StatusBadge>
                      ) : null}
                    </dd>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <div>
                  <dt className="text-xs text-muted">Định danh Tài khoản / Domain</dt>
                  <dd className="mt-0.5 font-mono text-foreground">
                    {asset.account_identifier || "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Tham chiếu Password Vault</dt>
                  <dd className="mt-0.5 font-mono text-foreground">
                    {asset.credential_vault_ref || "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Chu kỳ &amp; Phí gia hạn</dt>
                  <dd className="mt-0.5 font-mono text-foreground">
                    {billingCycleLabel(asset.billing_cycle)} ·{" "}
                    {formatAssetVnd(asset.renewal_cost_vnd)}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs text-muted">Ngày hết hạn bản quyền</dt>
                  <dd className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-foreground">
                    <span>{formatVnDate(asset.expires_on)}</span>
                    {expiryWarn.isWarning && expiryWarn.label ? (
                      <StatusBadge tone={expiryWarn.tone}>{expiryWarn.label}</StatusBadge>
                    ) : null}
                    {asset.auto_renew ? (
                      <StatusBadge tone="info">Tự động gia hạn</StatusBadge>
                    ) : null}
                  </dd>
                </div>
              </>
            )}

            {asset.source_approval_request_id ? (
              <div>
                <dt className="text-xs text-muted">Nguồn phiếu mua sắm</dt>
                <dd className="mt-0.5">
                  <Link
                    href="/approvals"
                    className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-primary hover:underline"
                  >
                    {asset.source_approval_request_code || "Phiếu phê duyệt"}
                    {asset.source_approval_line_index !== null
                      ? ` (Dòng #${asset.source_approval_line_index + 1})`
                      : ""}
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </Link>
                </dd>
              </div>
            ) : null}

            {asset.description ? (
              <div className="sm:col-span-2 lg:col-span-3">
                <dt className="text-xs text-muted">Mô tả cấu hình &amp; Ghi chú</dt>
                <dd className="mt-0.5 whitespace-pre-wrap text-foreground">
                  {asset.description}
                </dd>
              </div>
            ) : null}
          </dl>
        </section>

        {/* Lifecycle Operations Card */}
        <section
          className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
          data-bi-panel="card"
          data-testid="asset-lifecycle-actions-card"
        >
          <h2 className="text-base font-semibold text-[var(--navy)]">
            Vòng đời &amp; Điều chuyển
          </h2>
          <p className="text-xs text-muted">
            Thực hiện điều chuyển kho giữa các chi nhánh, gia hạn bản quyền số hoặc cập nhật trạng
            thái bảo trì / thanh lý.
          </p>

          {canManage ? (
            <div className="flex flex-col gap-2 pt-1">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="justify-start"
                onClick={() => openLifecycleDialog("TRANSFER_BRANCH")}
                data-testid="asset-open-transfer-btn"
              >
                <ArrowLeftRight className="h-4 w-4 text-primary" aria-hidden="true" />
                Điều chuyển Chi nhánh / Kho
              </Button>

              {asset.asset_class === "INTANGIBLE" ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="justify-start"
                  onClick={() => openLifecycleDialog("RENEW_INTANGIBLE")}
                  data-testid="asset-open-renew-btn"
                >
                  <CalendarClock className="h-4 w-4 text-primary" aria-hidden="true" />
                  Gia hạn Bản quyền / Dịch vụ số
                </Button>
              ) : null}

              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="justify-start"
                onClick={() => openLifecycleDialog("CHANGE_STATUS")}
                data-testid="asset-open-status-btn"
              >
                <Settings2 className="h-4 w-4 text-primary" aria-hidden="true" />
                Đổi trạng thái (Bảo trì / Thanh lý / Báo mất)
              </Button>

              <div className="border-t border-border/70 pt-2 text-xs text-muted">
                Cần lập phiếu trình Ban Giám đốc duyệt điều chuyển hoặc thanh lý?{" "}
                <Link href="/approvals" className="font-semibold text-primary hover:underline">
                  Tạo đề xuất trên Trung tâm Phê duyệt →
                </Link>
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted">
              Bạn đang ở chế độ xem hồ sơ tài sản. Liên hệ Thủ kho / Trưởng chi nhánh khi cần điều
              chuyển hoặc thu hồi.
            </p>
          )}
        </section>
      </div>

      {/* Active Individual Holders Table */}
      <section
        className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
        data-bi-panel="card"
        data-testid="asset-active-holders-section"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[var(--navy)]">
              Cá nhân đang giữ tài sản / CCDC ({detail.active_holdings.length})
            </h2>
            <p className="text-xs text-muted">
              Theo dõi chính xác từng nhân sự đang cầm máy, SIM, đồng phục / phần lô BULK hoặc Seat
              phần mềm cùng trạng thái ký nhận điện tử.
            </p>
          </div>
          {canAssign && asset.available_quantity > 0 ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={openAssignDialog}
            >
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              + Giao thêm ({asset.available_quantity} khả dụng)
            </Button>
          ) : null}
        </div>

        {detail.active_holdings.length === 0 ? (
          <EmptyState
            title="Hiện chưa có cá nhân nào đang giữ tài sản này"
            description="Toàn bộ số lượng khả dụng đang nằm tại Kho đơn vị. Bấm Giao cho cá nhân để bàn giao sử dụng."
          />
        ) : (
          <DataTableContainer dataTestId="asset-active-holders-table">
            <table className={DATA_TABLE_CLASS}>
              <thead className={DATA_TABLE_HEAD_CLASS}>
                <tr>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Nhân sự đang giữ
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    SL &amp; Định danh phụ (Seat / Ghi chú)
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Ngày giao
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Ký nhận điện tử
                  </th>
                  <th scope="col" className={`${DATA_TABLE_TH_CLASS} text-right`}>
                    Thao tác
                  </th>
                </tr>
              </thead>
              <tbody>
                {detail.active_holdings.map((holding) => {
                  const isSelfHolder =
                    Boolean(viewer?.self_person_id) &&
                    viewer?.self_person_id === holding.holder_person_id;
                  return (
                    <tr
                      key={holding.holding_id}
                      className={DATA_TABLE_ROW_CLASS}
                      data-testid={`active-holder-row-${holding.holding_id}`}
                    >
                      <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-0.5">
                          {canManage && holding.holder_person_id ? (
                            <button
                              type="button"
                              data-testid={`active-holder-quick-view-${holding.holding_id}`}
                              onClick={() =>
                                setHolderPopupTarget({
                                  personId: holding.holder_person_id,
                                  displayName: holding.holder_display_name || "Nhân sự",
                                  employeeCode: holding.holder_employee_code,
                                  phone: holding.holder_phone,
                                })
                              }
                              className="text-left font-semibold text-[var(--navy)] hover:text-primary hover:underline cursor-pointer"
                              title="Bấm để xem nhanh toàn bộ tài sản nhân sự này đang giữ"
                            >
                              {holding.holder_display_name || "Nhân sự"}
                            </button>
                          ) : (
                            <span className="font-semibold text-[var(--navy)]">
                              {holding.holder_display_name || "Nhân sự"}
                            </span>
                          )}
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                            {holding.holder_employee_code ? (
                              <span className="font-mono">{holding.holder_employee_code}</span>
                            ) : null}
                            {holding.holder_phone ? <span>· {holding.holder_phone}</span> : null}
                          </div>
                        </div>
                      </td>

                      <td data-label="SL & Định danh phụ" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-0.5 text-xs">
                          <div className="font-mono font-semibold text-foreground">
                            SL giao: {holding.assigned_quantity}
                          </div>
                          {holding.seat_or_sub_identifier ? (
                            <div className="font-mono text-primary">
                              Seat/Sub: {holding.seat_or_sub_identifier}
                            </div>
                          ) : null}
                          {holding.handover_note ? (
                            <div className="text-muted">{holding.handover_note}</div>
                          ) : null}
                        </div>
                      </td>

                      <td data-label="Ngày giao" className={DATA_TABLE_TD_CLASS}>
                        <div className="text-xs">
                          <div className="font-mono text-foreground">
                            {formatVnDateTime(holding.assigned_at)}
                          </div>
                          {holding.assigned_by_display_name ? (
                            <div className="text-muted">
                              Người giao: {holding.assigned_by_display_name}
                            </div>
                          ) : null}
                        </div>
                      </td>

                      <td data-label="Ký nhận điện tử" className={DATA_TABLE_TD_CLASS}>
                        {holding.acknowledged_at ? (
                          <StatusBadge tone="success" dot>
                            Đã ký nhận · {formatVnDate(holding.acknowledged_at)}
                          </StatusBadge>
                        ) : (
                          <StatusBadge tone="warning" dot>
                            Chờ nhân viên xác nhận
                          </StatusBadge>
                        )}
                      </td>

                      <td data-card-actions="true" className={`${DATA_TABLE_TD_CLASS} text-right`}>
                        <RowActionCluster>
                          {isSelfHolder && !holding.acknowledged_at ? (
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              loading={ackBusyId === holding.holding_id}
                              disabled={ackBusyId !== null}
                              onClick={() => void handleAcknowledgeHolding(holding)}
                              data-testid={`detail-ack-btn-${holding.holding_id}`}
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                              Xác nhận đã nhận bàn giao
                            </Button>
                          ) : null}
                          {canAssign ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => openReturnDialog(holding)}
                              data-testid={`detail-return-btn-${holding.holding_id}`}
                            >
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              Thu hồi về Kho
                            </Button>
                          ) : null}
                        </RowActionCluster>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>
        )}

        {/* Historical Holders */}
        {detail.historical_holdings.length > 0 ? (
          <details className="rounded-xl border border-border/80 bg-surface p-3.5">
            <summary className="cursor-pointer select-none text-sm font-semibold text-[var(--navy)]">
              Lịch sử qua tay các cá nhân trước đó ({detail.historical_holdings.length})
            </summary>
            <div className="mt-3">
              <DataTableContainer>
                <table className={DATA_TABLE_CLASS}>
                  <thead className={DATA_TABLE_HEAD_CLASS}>
                    <tr>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>
                        Nhân sự từng giữ
                      </th>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>
                        Số lượng
                      </th>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>
                        Thời gian giữ
                      </th>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>
                        Tình trạng hoàn trả &amp; Kho nhận
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.historical_holdings.map((hist) => {
                      const condMeta = returnConditionBadgeMeta(hist.return_condition);
                      return (
                        <tr key={hist.holding_id} className={DATA_TABLE_ROW_CLASS}>
                          <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                            <div className="font-semibold text-foreground">
                              {hist.holder_display_name || "Nhân sự"}
                            </div>
                            {hist.holder_employee_code ? (
                              <div className="font-mono text-xs text-muted">
                                {hist.holder_employee_code}
                              </div>
                            ) : null}
                          </td>
                          <td data-label="Số lượng" className={DATA_TABLE_TD_CLASS}>
                            <span className="font-mono text-xs">{hist.assigned_quantity}</span>
                          </td>
                          <td data-label="Thời gian giữ" className={DATA_TABLE_TD_CLASS}>
                            <span className="font-mono text-xs">
                              {formatVnDate(hist.assigned_at)} → {formatVnDate(hist.returned_at)}
                            </span>
                          </td>
                          <td data-label="Tình trạng hoàn trả" className={DATA_TABLE_TD_CLASS}>
                            <div className="space-y-0.5 text-xs">
                              <StatusBadge tone={condMeta.tone}>{condMeta.label}</StatusBadge>
                              {hist.returned_to_warehouse_name ? (
                                <div className="text-muted">
                                  Về kho: {hist.returned_to_warehouse_name}
                                </div>
                              ) : null}
                              {hist.return_note ? (
                                <div className="text-muted">{hist.return_note}</div>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </DataTableContainer>
            </div>
          </details>
        ) : null}
      </section>

      {/* Attachments & Event Ledger */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Attachments */}
        <section
          className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4")}
          data-bi-panel="card"
          data-testid="asset-attachments-section"
        >
          <h2 className="text-base font-semibold text-[var(--navy)]">
            Hình ảnh, Phiếu bảo hành &amp; Biên bản ({detail.attachments.length})
          </h2>

          {canManage ? (
            <form onSubmit={handleUploadAttachment} className="space-y-3 rounded-xl border border-border/80 bg-surface-muted/40 p-3.5">
              {uploadError ? (
                <StatusBanner tone="error" title="Không thể tải tệp lên">
                  {uploadError}
                </StatusBanner>
              ) : null}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <select
                  className={INPUT_CLASS}
                  value={uploadCategory}
                  disabled={uploadBusy}
                  onChange={(e) =>
                    setUploadCategory(e.target.value as AssetAttachmentCategory)
                  }
                  aria-label="Phân loại chứng từ tài sản"
                >
                  {ASSET_ATTACHMENT_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {assetAttachmentCategoryLabel(cat)}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  maxLength={240}
                  value={uploadTitle}
                  disabled={uploadBusy}
                  onChange={(e) => setUploadTitle(e.target.value)}
                  placeholder="Tiêu đề ảnh / chứng từ…"
                  className={INPUT_CLASS}
                />
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                  type="file"
                  accept="image/*,application/pdf"
                  disabled={uploadBusy}
                  onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                  className="h-10 flex-1 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-foreground file:mr-2 file:rounded file:border-0 file:bg-primary/10 file:px-2 file:py-1 file:text-xs file:font-semibold file:text-primary"
                />
                <Button type="submit" variant="primary" size="sm" loading={uploadBusy}>
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  Tải lên
                </Button>
              </div>
            </form>
          ) : null}

          {detail.attachments.length === 0 ? (
            <p className="text-xs text-muted">
              Chưa có hình ảnh thực tế, phiếu bảo hành hoặc biên bản bàn giao đính kèm.
            </p>
          ) : (
            <ul className="space-y-2">
              {detail.attachments.map((att) => {
                const fileUrl = `/api/assets/${encodeURIComponent(asset.asset_id)}/attachments/${encodeURIComponent(att.attachment_id)}`;
                const isImg = att.mime_type.startsWith("image/");
                return (
                  <li
                    key={att.attachment_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-surface p-3 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {isImg ? (
                        <ImageIcon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                      ) : (
                        <FileText className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                      )}
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-foreground">{att.title}</div>
                        <div className="text-muted">
                          {assetAttachmentCategoryLabel(att.category)} ·{" "}
                          {formatAssetByteSize(att.byte_size)}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <a
                        href={fileUrl}
                        target="_blank"
                        rel="noreferrer"
                        className={buttonClasses({ variant: "soft", size: "sm" })}
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        Mở
                      </a>
                      {canManage ? (
                        <Button
                          type="button"
                          variant="danger-outline"
                          size="sm"
                          disabled={deletingAttId !== null}
                          onClick={() => void handleDeleteAttachment(att)}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Append-Only Event Ledger */}
        <section
          className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
          data-bi-panel="card"
          data-testid="asset-events-section"
        >
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[var(--navy)]">
              Sổ sự kiện kiểm toán bất biến ({detail.events.length})
            </h2>
          </div>

          {detail.events.length === 0 ? (
            <p className="text-xs text-muted">Chưa có sự kiện biến động nào được ghi nhận.</p>
          ) : (
            <ul className="space-y-2.5">
              {detail.events.map((ev) => {
                const evMeta = assetEventKindBadgeMeta(ev.event_kind);
                return (
                  <li
                    key={ev.event_id}
                    className="rounded-xl border border-border/80 bg-surface-muted/40 p-3 text-xs space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <StatusBadge tone={evMeta.tone}>{evMeta.label}</StatusBadge>
                      <span className="font-mono text-muted">
                        {formatVnDateTime(ev.occurred_at)}
                      </span>
                    </div>
                    <p className="font-medium text-foreground">{ev.summary}</p>
                    {ev.actor_display_name ? (
                      <p className="text-muted">Thực hiện bởi: {ev.actor_display_name}</p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* Edit Master Profile Dialog */}
      {canManage ? (
        <AssetUpsertFormDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          mode="edit"
          existingAsset={asset}
          branches={effectiveBranches}
          warehouses={allWarehouses}
          canIncreaseQuantity={viewer?.can_create_manual_asset === true}
          onSaved={() => setReloadTick((t) => t + 1)}
        />
      ) : null}

      {/* Printable QR Sticker Dialog */}
      <AssetQrStickerDialog
        open={qrOpen}
        onOpenChange={setQrOpen}
        asset={asset}
      />

      {/* Assign to Person Dialog (Supports Partial BULK Quantity + SIM/Seat) */}
      <FormDialog
        open={assignOpen}
        onOpenChange={(next) => {
          if (!assignBusy) setAssignOpen(next);
        }}
        closeDisabled={assignBusy}
        title={`Bàn giao cá nhân · ${asset.asset_code}`}
        description="Gắn trực tiếp thiết bị, SIM công vụ, phần chia lẻ từ lô CCDC (BULK) hoặc Seat bản quyền cho nhân sự. Nhân sự sẽ bấm Xác nhận đã nhận bàn giao trên Hồ sơ của tôi."
        dataTestId="asset-assign-dialog"
      >
        <form onSubmit={handleAssignSubmit} className="space-y-4">
          {assignLiveSecret.blocked ? (
            <StatusBanner tone="error" title="Chặn lưu thông tin bí mật / token">
              {SECRET_FORBIDDEN_WARNING_MESSAGE}
            </StatusBanner>
          ) : null}

          {assignError ? (
            <StatusBanner tone="error" title="Không thể bàn giao tài sản">
              {assignError}
            </StatusBanner>
          ) : null}

          <CatalogFilterCombobox
            id="assign-holder-person"
            dataTestId="assign-holder-person-combobox"
            label="Nhân sự nhận bàn giao"
            allLabel="— Chọn nhân sự —"
            placeholder="Gõ tìm họ tên, mã nhân viên…"
            includeAllOption={false}
            allowClear
            options={personComboboxOptions}
            value={assignPersonId}
            disabled={assignBusy}
            onChange={setAssignPersonId}
          />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="assign-quantity" className="text-sm font-medium text-foreground">
                Số lượng bàn giao (Tối đa: {asset.available_quantity})
              </label>
              <input
                id="assign-quantity"
                data-testid="assign-quantity-input"
                type="number"
                min={1}
                max={asset.available_quantity}
                className={INPUT_CLASS}
                disabled={assignBusy || asset.tracking_mode === "SERIALIZED"}
                value={asset.tracking_mode === "SERIALIZED" ? "1" : assignQty}
                onChange={(e) => setAssignQty(e.target.value)}
              />
              {bulkMath ? (
                <p
                  className={cn(
                    "text-xs",
                    bulkMath.valid ? "text-muted" : "font-medium text-rose-600",
                  )}
                  data-testid="assign-bulk-preview"
                >
                  {bulkMath.valid
                    ? `Kho hiện có ${asset.available_quantity}/${asset.total_quantity} → Sau khi giao còn trống: ${bulkMath.remainingAfterAssign}`
                    : bulkMath.errorMessage}
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="assign-seat-sub" className="text-sm font-medium text-foreground">
                Định danh Seat / SĐT phụ (tùy chọn)
              </label>
              <input
                id="assign-seat-sub"
                type="text"
                maxLength={160}
                className={INPUT_CLASS}
                disabled={assignBusy}
                placeholder="VD: email seat được cấp, mã phụ…"
                value={assignSeatOrSub}
                onChange={(e) => setAssignSeatOrSub(e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="assign-handover-note" className="text-sm font-medium text-foreground">
              Ghi chú bàn giao
            </label>
            <textarea
              id="assign-handover-note"
              rows={2}
              maxLength={400}
              disabled={assignBusy}
              value={assignNote}
              onChange={(e) => setAssignNote(e.target.value)}
              placeholder="Tình trạng máy, phụ kiện kèm theo…"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={assignBusy}
              onClick={() => setAssignOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={assignBusy}
              disabled={assignBusy || assignLiveSecret.blocked}
              data-testid="assign-submit-btn"
            >
              {assignBusy ? "Đang bàn giao…" : "Xác nhận bàn giao"}
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* Return to Branch Warehouse Dialog */}
      <FormDialog
        open={returnTarget !== null}
        onOpenChange={(next) => {
          if (!next && !returnBusy) setReturnTarget(null);
        }}
        closeDisabled={returnBusy}
        title={
          returnTarget
            ? `Thu hồi về Kho — ${returnTarget.holder_display_name || "Nhân sự"}`
            : "Thu hồi tài sản về Kho"
        }
        description="Ghi nhận hoàn trả CCDC / thiết bị / SIM / Seat về lại Kho Chi nhánh để sẵn sàng cấp tiếp cho nhân sự khác."
        dataTestId="asset-return-dialog"
      >
        <form onSubmit={handleReturnSubmit} className="space-y-4">
          {returnError ? (
            <StatusBanner tone="error" title="Không thể thu hồi tài sản">
              {returnError}
            </StatusBanner>
          ) : null}

          <div className="flex flex-col gap-1">
            <label htmlFor="return-condition" className="text-sm font-medium text-foreground">
              Tình trạng khi thu hồi
            </label>
            <select
              id="return-condition"
              data-testid="return-condition-select"
              className={INPUT_CLASS}
              disabled={returnBusy}
              value={returnCondition}
              onChange={(e) => setReturnCondition(e.target.value as AssetReturnCondition)}
            >
              {ASSET_RETURN_CONDITIONS.map((cond) => (
                <option key={cond} value={cond}>
                  {returnConditionBadgeMeta(cond).label}
                </option>
              ))}
            </select>
          </div>

          {returnCondition === "GOOD" || returnCondition === "DAMAGED" ? (
            <CatalogFilterCombobox
              id="return-warehouse-combobox"
              label="Kho Chi nhánh nhận lại"
              allLabel="— Kho gốc của tài sản —"
              placeholder="Chọn kho tiếp nhận…"
              includeAllOption
              allowClear
              options={returnWarehouseOptions}
              value={returnWarehouseId}
              disabled={returnBusy}
              onChange={setReturnWarehouseId}
            />
          ) : null}

          <div className="flex flex-col gap-1">
            <label htmlFor="return-note" className="text-sm font-medium text-foreground">
              Ghi chú thu hồi / Biên bản tình trạng
            </label>
            <textarea
              id="return-note"
              rows={2}
              maxLength={400}
              disabled={returnBusy}
              value={returnNote}
              onChange={(e) => setReturnNote(e.target.value)}
              placeholder="VD: Thu hồi đủ máy + sạc, không trầy xước…"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={returnBusy}
              onClick={() => setReturnTarget(null)}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={returnBusy}
              data-testid="return-submit-btn"
            >
              {returnBusy ? "Đang xử lý…" : "Xác nhận thu hồi"}
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* Lifecycle Dialog (Transfer / Renew / Status) */}
      <FormDialog
        open={lifecycleMode !== null}
        onOpenChange={(next) => {
          if (!next && !lifecycleBusy) setLifecycleMode(null);
        }}
        closeDisabled={lifecycleBusy}
        title={
          lifecycleMode === "TRANSFER_BRANCH"
            ? "Điều chuyển tài sản sang Chi nhánh / Kho khác"
            : lifecycleMode === "RENEW_INTANGIBLE"
              ? "Gia hạn Bản quyền / Dịch vụ số"
              : "Cập nhật trạng thái vòng đời tài sản"
        }
        description="Mọi thay đổi vòng đời đều được đối chiếu phiên bản (OCC) và ghi sổ sự kiện kiểm toán."
        dataTestId="asset-lifecycle-dialog"
      >
        <form onSubmit={handleLifecycleSubmit} className="space-y-4">
          {lifecycleError ? (
            <StatusBanner tone="error" title="Không thể cập nhật vòng đời">
              {lifecycleError}
            </StatusBanner>
          ) : null}

          {lifecycleMode === "TRANSFER_BRANCH" ? (
            <>
              <CatalogFilterCombobox
                id="lifecycle-transfer-branch"
                label="Đơn vị tiếp nhận (Chi nhánh / HO)"
                allLabel="— Chọn đơn vị đích —"
                placeholder="Gõ tìm mã hoặc tên đơn vị…"
                includeAllOption={false}
                options={branchComboboxOptions}
                value={transferBranchId}
                disabled={lifecycleBusy}
                onChange={(nextB) => {
                  setTransferBranchId(nextB);
                  setTransferWarehouseId("");
                }}
              />
              <CatalogFilterCombobox
                id="lifecycle-transfer-warehouse"
                label="Kho tiếp nhận tại đơn vị đích"
                allLabel="— Chọn kho đích —"
                placeholder="Gõ tìm kho đích…"
                includeAllOption={false}
                options={transferWarehouseOptions}
                value={transferWarehouseId}
                disabled={lifecycleBusy}
                onChange={setTransferWarehouseId}
              />
            </>
          ) : null}

          {lifecycleMode === "CHANGE_STATUS" ? (
            <div className="flex flex-col gap-1">
              <label htmlFor="lifecycle-next-status" className="text-sm font-medium text-foreground">
                Trạng thái mới
              </label>
              <select
                id="lifecycle-next-status"
                className={INPUT_CLASS}
                disabled={lifecycleBusy}
                value={nextStatus}
                onChange={(e) => setNextStatus(e.target.value as AssetStatus)}
              >
                {ASSET_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {assetStatusBadgeMeta(st).label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {lifecycleMode === "RENEW_INTANGIBLE" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="lifecycle-renew-expires" className="text-sm font-medium text-foreground">
                  Hạn dùng mới <span className="text-rose-600">*</span>
                </label>
                <VnDateField
                  id="lifecycle-renew-expires"
                  value={renewExpiresOn}
                  required
                  disabled={lifecycleBusy}
                  showCalendarButton
                  onChange={setRenewExpiresOn}
                  className={INPUT_CLASS}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="lifecycle-renew-cost" className="text-sm font-medium text-foreground">
                  Chi phí gia hạn kỳ này (VNĐ)
                </label>
                <input
                  id="lifecycle-renew-cost"
                  type="text"
                  inputMode="numeric"
                  className={INPUT_CLASS}
                  disabled={lifecycleBusy}
                  value={renewCostVnd}
                  onChange={(e) => setRenewCostVnd(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="lifecycle-renew-cycle" className="text-sm font-medium text-foreground">
                  Chu kỳ gia hạn
                </label>
                <select
                  id="lifecycle-renew-cycle"
                  className={INPUT_CLASS}
                  disabled={lifecycleBusy}
                  value={renewCycle}
                  onChange={(e) => setRenewCycle(e.target.value as AssetBillingCycle)}
                >
                  {ASSET_BILLING_CYCLES.map((cycle) => (
                    <option key={cycle} value={cycle}>
                      {billingCycleLabel(cycle)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2 pt-6">
                <input
                  id="lifecycle-renew-auto"
                  type="checkbox"
                  disabled={lifecycleBusy}
                  checked={renewAuto}
                  onChange={(e) => setRenewAuto(e.target.checked)}
                  className="h-4 w-4 rounded border-border text-primary"
                />
                <label htmlFor="lifecycle-renew-auto" className="text-sm text-foreground">
                  Tự động gia hạn kỳ tiếp theo
                </label>
              </div>
            </div>
          ) : null}

          <div className="flex flex-col gap-1">
            <label htmlFor="lifecycle-note" className="text-sm font-medium text-foreground">
              Lý do / Ghi chú kiểm toán
            </label>
            <textarea
              id="lifecycle-note"
              rows={2}
              maxLength={400}
              disabled={lifecycleBusy}
              value={lifecycleNote}
              onChange={(e) => setLifecycleNote(e.target.value)}
              placeholder="Ghi rõ lý do điều chuyển, gia hạn hoặc cập nhật trạng thái…"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={lifecycleBusy}
              onClick={() => setLifecycleMode(null)}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={lifecycleBusy}>
              {lifecycleBusy ? "Đang lưu…" : "Xác nhận cập nhật"}
            </Button>
          </div>
        </form>
      </FormDialog>

      <PersonAssetHoldingsDialog
        target={holderPopupTarget}
        canManage={canManage}
        onClose={() => setHolderPopupTarget(null)}
        onMutated={() => setReloadTick((t) => t + 1)}
      />
    </PageShell>
  );
}
