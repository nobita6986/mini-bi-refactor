"use client";

import { ShieldAlert } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import {
  CatalogFilterCombobox,
  type CatalogFilterOption,
} from "@/components/ui/catalog-filter-combobox";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import { VnDateField } from "@/components/ui/vn-date-field";

import styles from "./assets.module.css";
import {
  ASSET_BILLING_CYCLES,
  ASSET_COST_CATEGORY_CODES,
  assetItemToEditDraft,
  billingCycleLabel,
  buildUpsertAssetPayload,
  classifyAssetApiFailure,
  costCategoryLabel,
  createAssetIdempotencyKey,
  findSecretViolationInRecord,
  formatBranchOptionLabel,
  INITIAL_UPSERT_ASSET_DRAFT,
  SECRET_FORBIDDEN_WARNING_MESSAGE,
  type AssetBillingCycle,
  type AssetBranchOption,
  type AssetClass,
  type AssetCostCategoryCode,
  type AssetListItem,
  type AssetSimKind,
  type AssetTrackingMode,
  type AssetWarehouseOption,
  type UpsertAssetFormDraft,
} from "./assets-ui-model";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 " +
  "disabled:cursor-not-allowed disabled:opacity-60";

export type AssetUpsertFormDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  existingAsset?: AssetListItem | null;
  defaultBranchId?: string;
  defaultWarehouseId?: string;
  defaultAssetClass?: AssetClass;
  branches: ReadonlyArray<AssetBranchOption>;
  warehouses: ReadonlyArray<AssetWarehouseOption>;
  canIncreaseQuantity?: boolean;
  onSaved: (assetId?: string | null) => void;
};

function buildInitialUpsertDraft(props: {
  mode: "create" | "edit";
  existingAsset?: AssetListItem | null;
  defaultBranchId?: string;
  defaultWarehouseId?: string;
  defaultAssetClass?: AssetClass;
  branches: ReadonlyArray<AssetBranchOption>;
  warehouses: ReadonlyArray<AssetWarehouseOption>;
}): UpsertAssetFormDraft {
  if (props.mode === "edit" && props.existingAsset) {
    return assetItemToEditDraft(props.existingAsset);
  }
  const initBranch = props.defaultBranchId || props.branches[0]?.branch_id || "";
  const matchingWarehouses = props.warehouses.filter(
    (w) => w.active && (!initBranch || !w.branch_id || w.branch_id === initBranch),
  );
  const initWarehouse =
    props.defaultWarehouseId || matchingWarehouses[0]?.warehouse_id || "";
  const initClass = props.defaultAssetClass ?? "PHYSICAL";
  return {
    ...INITIAL_UPSERT_ASSET_DRAFT,
    branchId: initBranch,
    warehouseId: initWarehouse,
    assetClass: initClass,
    costCategoryCode:
      initClass === "INTANGIBLE" ? "SOFTWARE_LICENSE" : "IT_HARDWARE",
  };
}

export function AssetUpsertFormDialog(props: AssetUpsertFormDialogProps) {
  if (!props.open) return null;
  const sessionKey = `${props.mode}:${props.existingAsset?.asset_id ?? "new"}:${props.existingAsset?.version ?? 0}`;
  return <AssetUpsertFormDialogOpen key={sessionKey} {...props} />;
}

function AssetUpsertFormDialogOpen({
  open,
  onOpenChange,
  mode,
  existingAsset,
  defaultBranchId,
  defaultWarehouseId,
  defaultAssetClass,
  branches,
  warehouses,
  canIncreaseQuantity = true,
  onSaved,
}: AssetUpsertFormDialogProps) {
  const notify = useNotify();

  const [draft, setDraft] = useState<UpsertAssetFormDraft>(() =>
    buildInitialUpsertDraft({
      mode,
      existingAsset,
      defaultBranchId,
      defaultWarehouseId,
      defaultAssetClass,
      branches,
      warehouses,
    }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => createAssetIdempotencyKey());
  const [fetchedBranches, setFetchedBranches] = useState<AssetBranchOption[]>([]);
  const [fetchedWarehouses, setFetchedWarehouses] = useState<AssetWarehouseOption[]>([]);

  // Lazy fallback fetch for branches when parent didn't pass any
  useEffect(() => {
    if (!open || branches.length > 0 || fetchedBranches.length > 0) return;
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
          data?: { items?: Array<{ branch_id: string; branch_code: string; display_name: string; branch_kind?: string }> };
        } | null;
        if (!res.ok || !payload?.data?.items) return;
        const list = payload.data.items.map((b) => ({
          branch_id: b.branch_id,
          branch_code: b.branch_code,
          display_name: b.display_name,
          branch_kind: b.branch_kind,
        }));
        setFetchedBranches(list);
        setDraft((prev) =>
          prev.branchId ? prev : { ...prev, branchId: defaultBranchId || list[0]?.branch_id || "" },
        );
      } catch {
        // Ignore fallback lookup errors
      }
    })();
    return () => controller.abort();
  }, [branches.length, defaultBranchId, fetchedBranches.length, open]);

  // Lazy fallback fetch for selected branch warehouses if needed
  useEffect(() => {
    if (!open || !draft.branchId) return;
    const hasForBranch =
      warehouses.some((w) => !w.branch_id || w.branch_id === draft.branchId) ||
      fetchedWarehouses.some((w) => w.branch_id === draft.branchId);
    if (hasForBranch) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`/api/branches/${encodeURIComponent(draft.branchId)}`, {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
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
          branch_id: w.branch_id ?? draft.branchId,
          warehouse_code: w.warehouse_code,
          display_name: w.display_name,
          warehouse_kind: w.warehouse_kind,
          active: w.active,
        }));
        setFetchedWarehouses((prev) => [
          ...prev.filter((w) => w.branch_id !== draft.branchId),
          ...loaded,
        ]);
        const firstActive = loaded.find((w) => w.active);
        if (firstActive) {
          setDraft((prev) =>
            prev.warehouseId ? prev : { ...prev, warehouseId: firstActive.warehouse_id },
          );
        }
      } catch {
        // Ignore fallback lookup errors
      }
    })();
    return () => controller.abort();
  }, [draft.branchId, fetchedWarehouses, open, warehouses]);

  const effectiveBranches = branches.length > 0 ? branches : fetchedBranches;
  const effectiveWarehouses = useMemo(() => {
    const combined = [...warehouses, ...fetchedWarehouses];
    const seen = new Set<string>();
    return combined.filter((w) => {
      if (seen.has(w.warehouse_id)) return false;
      seen.add(w.warehouse_id);
      if (!w.active && w.warehouse_id !== draft.warehouseId) return false;
      if (draft.branchId && w.branch_id && w.branch_id !== draft.branchId) return false;
      return true;
    });
  }, [draft.branchId, draft.warehouseId, fetchedWarehouses, warehouses]);

  const branchOptions = useMemo<CatalogFilterOption[]>(
    () =>
      effectiveBranches.map((b) => ({
        id: b.branch_id,
        label: formatBranchOptionLabel(b.display_name, b.branch_code),
        keywords: b.branch_code,
      })),
    [effectiveBranches],
  );

  const warehouseOptions = useMemo<CatalogFilterOption[]>(
    () =>
      effectiveWarehouses.map((w) => ({
        id: w.warehouse_id,
        label: `${w.display_name} (${w.warehouse_code})`,
        keywords: w.warehouse_code,
      })),
    [effectiveWarehouses],
  );

  const liveSecretViolation = useMemo(
    () =>
      findSecretViolationInRecord({
        display_name: draft.displayName,
        description: draft.description,
        vendor_name: draft.vendorName,
        serial_or_imei: draft.serialOrImei,
        brand_model: draft.brandModel,
        sim_phone_number: draft.simPhoneNumber,
        account_identifier: draft.accountIdentifier,
        credential_vault_ref: draft.credentialVaultRef,
      }),
    [draft],
  );

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);

    const built = buildUpsertAssetPayload(draft, {
      expectedVersion: mode === "edit" && existingAsset ? existingAsset.version : undefined,
    });
    if (!built.ok) {
      setError(built.message);
      return;
    }

    const url =
      mode === "edit" && existingAsset
        ? `/api/assets/${encodeURIComponent(existingAsset.asset_id)}`
        : "/api/assets";
    const method = mode === "edit" ? "PATCH" : "POST";

    setBusy(true);
    try {
      const res = await fetch(url, {
        method,
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(built.body),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyAssetApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) {
          setIdempotencyKey(createAssetIdempotencyKey());
        }
        setError(failure.message);
        setBusy(false);
        return;
      }

      const rec =
        typeof payload === "object" && payload !== null
          ? (payload as Record<string, unknown>)
          : null;
      const dataRec =
        rec && typeof rec.data === "object" && rec.data !== null
          ? (rec.data as Record<string, unknown>)
          : rec;
      const createdId =
        typeof dataRec?.asset_id === "string"
          ? dataRec.asset_id
          : dataRec?.asset &&
              typeof (dataRec.asset as Record<string, unknown>).asset_id === "string"
            ? ((dataRec.asset as Record<string, unknown>).asset_id as string)
            : null;

      setBusy(false);
      onOpenChange(false);
      notify.success({
        title:
          mode === "edit"
            ? "Đã cập nhật hồ sơ tài sản"
            : `Đã ghi nhận tài sản ${draft.displayName.trim()}`,
      });
      onSaved(createdId);
    } catch {
      setBusy(false);
      setError("Mất kết nối mạng khi lưu tài sản. Bạn có thể bấm Lưu lại an toàn.");
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      closeDisabled={busy}
      title={mode === "edit" ? "Cập nhật hồ sơ Tài sản / CCDC" : "Nhập tồn đầu kỳ / Tài sản có sẵn"}
      description={
        mode === "edit"
          ? "Cập nhật thông tin mô tả, vị trí kho, bảo hành hoặc gia hạn của tài sản hiện có."
          : "Chỉ dùng cho Admin / Ban Giám đốc khai báo tài sản, CCDC, SIM hoặc bản quyền đã có sẵn trước khi vận hành trên hệ thống. Tài sản mua mới phải đi qua Đề xuất mua sắm và nhập tại tab Chờ nhập kho từ Đề xuất."
      }
      dataTestId="asset-upsert-dialog"
      contentClassName="sm:w-[min(46rem,calc(100vw-2rem))]"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {liveSecretViolation.blocked ? (
          <StatusBanner
            tone="error"
            title="Phát hiện chuỗi khóa bí mật / token không được phép lưu"
            dataTestId="asset-secret-blocker-banner"
          >
            {SECRET_FORBIDDEN_WARNING_MESSAGE}
          </StatusBanner>
        ) : null}

        {error ? (
          <StatusBanner
            tone="error"
            title="Không thể lưu hồ sơ tài sản"
            dataTestId="asset-upsert-error"
          >
            {error}
          </StatusBanner>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <CatalogFilterCombobox
            id="asset-upsert-branch"
            dataTestId="asset-upsert-branch-combobox"
            label="Đơn vị quản lý (Chi nhánh / HO)"
            allLabel="— Chọn đơn vị —"
            placeholder="Gõ tìm mã hoặc tên đơn vị…"
            includeAllOption={false}
            options={branchOptions}
            value={draft.branchId}
            disabled={busy || (mode === "edit" && Boolean(existingAsset))}
            onChange={(nextBranchId) =>
              setDraft((prev) => ({
                ...prev,
                branchId: nextBranchId,
                warehouseId: "",
              }))
            }
          />

          <CatalogFilterCombobox
            id="asset-upsert-warehouse"
            dataTestId="asset-upsert-warehouse-combobox"
            label="Kho lưu trữ trực thuộc"
            allLabel="— Chọn kho —"
            placeholder="Gõ tìm mã hoặc tên kho…"
            includeAllOption={false}
            options={warehouseOptions}
            value={draft.warehouseId}
            disabled={busy}
            onChange={(nextWh) => setDraft((prev) => ({ ...prev, warehouseId: nextWh }))}
          />

          <div className="flex flex-col gap-1">
            <label htmlFor="asset-upsert-class" className="text-sm font-medium text-foreground">
              Phân lớp tài sản
            </label>
            <select
              id="asset-upsert-class"
              data-testid="asset-upsert-class-select"
              className={INPUT_CLASS}
              disabled={busy || mode === "edit"}
              value={draft.assetClass}
              onChange={(e) => {
                const nextClass = e.target.value as AssetClass;
                setDraft((prev) => ({
                  ...prev,
                  assetClass: nextClass,
                  costCategoryCode:
                    nextClass === "INTANGIBLE" &&
                    prev.costCategoryCode !== "SOFTWARE_LICENSE" &&
                    prev.costCategoryCode !== "DOMAIN_HOSTING" &&
                    prev.costCategoryCode !== "DIGITAL_CERT"
                      ? "SOFTWARE_LICENSE"
                      : prev.costCategoryCode,
                }));
              }}
            >
              <option value="PHYSICAL">Tài sản vật lý, Thiết bị &amp; SIM</option>
              <option value="INTANGIBLE">Tài sản số, Tài khoản &amp; Bản quyền</option>
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="asset-upsert-category" className="text-sm font-medium text-foreground">
              Danh mục chi phí / CCDC
            </label>
            <select
              id="asset-upsert-category"
              data-testid="asset-upsert-category-select"
              className={INPUT_CLASS}
              disabled={busy}
              value={draft.costCategoryCode}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  costCategoryCode: e.target.value as AssetCostCategoryCode,
                }))
              }
            >
              {ASSET_COST_CATEGORY_CODES.map((code) => (
                <option key={code} value={code}>
                  {costCategoryLabel(code)}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="asset-upsert-tracking" className="text-sm font-medium text-foreground">
              Chế độ theo dõi tồn kho
            </label>
            <select
              id="asset-upsert-tracking"
              data-testid="asset-upsert-tracking-select"
              className={INPUT_CLASS}
              disabled={busy || mode === "edit"}
              value={draft.trackingMode}
              onChange={(e) => {
                const nextMode = e.target.value as AssetTrackingMode;
                setDraft((prev) => ({
                  ...prev,
                  trackingMode: nextMode,
                  totalQuantity: nextMode === "SERIALIZED" ? "1" : prev.totalQuantity,
                }));
              }}
            >
              <option value="SERIALIZED">Đơn chiếc / Có Serial-IMEI-SIM riêng (SL = 1)</option>
              <option value="BULK">Theo lô / Nhiều Seat (Xuất lẻ từng cá nhân)</option>
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="asset-upsert-qty" className="text-sm font-medium text-foreground">
              Tổng số lượng {draft.assetClass === "INTANGIBLE" ? "(Số lượng Seat)" : ""}
            </label>
            <input
              id="asset-upsert-qty"
              data-testid="asset-upsert-qty-input"
              type="number"
              min={1}
              max={100000}
              className={INPUT_CLASS}
              disabled={
                busy ||
                draft.trackingMode === "SERIALIZED" ||
                (mode === "edit" && !canIncreaseQuantity)
              }
              value={draft.trackingMode === "SERIALIZED" ? "1" : draft.totalQuantity}
              onChange={(e) => setDraft((prev) => ({ ...prev, totalQuantity: e.target.value }))}
            />
          </div>

          <div className="flex flex-col gap-1 sm:col-span-2">
            <label htmlFor="asset-upsert-name" className="text-sm font-medium text-foreground">
              Tên tài sản / CCDC / Bản quyền <span className="text-rose-600">*</span>
            </label>
            <input
              id="asset-upsert-name"
              data-testid="asset-upsert-name-input"
              type="text"
              required
              maxLength={255}
              className={INPUT_CLASS}
              disabled={busy}
              placeholder="VD: Laptop ThinkPad E14 Gen 5, SIM Hotline Tuyển dụng, Lô 15 tai nghe Call Center…"
              value={draft.displayName}
              onChange={(e) => setDraft((prev) => ({ ...prev, displayName: e.target.value }))}
            />
          </div>
        </div>

        {/* Physical & Telecom SIM specialized fields */}
        {draft.assetClass === "PHYSICAL" ? (
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-border/80 bg-surface-muted/40 p-3.5 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="asset-upsert-brand" className="text-xs font-medium text-muted">
                Hãng / Model
              </label>
              <input
                id="asset-upsert-brand"
                type="text"
                maxLength={160}
                className={INPUT_CLASS}
                disabled={busy}
                placeholder="VD: Lenovo / Samsung"
                value={draft.brandModel}
                onChange={(e) => setDraft((prev) => ({ ...prev, brandModel: e.target.value }))}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="asset-upsert-serial" className="text-xs font-medium text-muted">
                Số Serial / IMEI
              </label>
              <input
                id="asset-upsert-serial"
                data-testid="asset-upsert-serial-input"
                type="text"
                maxLength={160}
                className={INPUT_CLASS}
                disabled={busy}
                placeholder="Nhập Serial hoặc IMEI"
                value={draft.serialOrImei}
                onChange={(e) => setDraft((prev) => ({ ...prev, serialOrImei: e.target.value }))}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="asset-upsert-warranty" className="text-xs font-medium text-muted">
                Hạn bảo hành
              </label>
              <VnDateField
                id="asset-upsert-warranty"
                value={draft.warrantyExpiresOn}
                disabled={busy}
                showCalendarButton
                onChange={(iso) => setDraft((prev) => ({ ...prev, warrantyExpiresOn: iso }))}
                className={INPUT_CLASS}
              />
            </div>

            {draft.costCategoryCode === "TELECOM_SIM" ? (
              <>
                <div className="flex flex-col gap-1">
                  <label htmlFor="asset-upsert-sim-phone" className="text-xs font-medium text-muted">
                    Số điện thoại SIM công vụ
                  </label>
                  <input
                    id="asset-upsert-sim-phone"
                    data-testid="asset-upsert-sim-phone-input"
                    type="tel"
                    maxLength={32}
                    className={INPUT_CLASS}
                    disabled={busy}
                    placeholder="VD: 0988123456"
                    value={draft.simPhoneNumber}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, simPhoneNumber: e.target.value }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="asset-upsert-sim-carrier"
                    className="text-xs font-medium text-muted"
                  >
                    Nhà mạng viễn thông
                  </label>
                  <select
                    id="asset-upsert-sim-carrier"
                    className={INPUT_CLASS}
                    disabled={busy}
                    value={draft.simCarrier}
                    onChange={(e) => setDraft((prev) => ({ ...prev, simCarrier: e.target.value }))}
                  >
                    <option value="Viettel">Viettel</option>
                    <option value="Vinaphone">Vinaphone</option>
                    <option value="MobiFone">MobiFone</option>
                    <option value="Vietnamobile">Vietnamobile</option>
                    <option value="Khác">Nhà mạng khác</option>
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="asset-upsert-sim-kind" className="text-xs font-medium text-muted">
                    Loại phôi SIM
                  </label>
                  <select
                    id="asset-upsert-sim-kind"
                    className={INPUT_CLASS}
                    disabled={busy}
                    value={draft.simKind}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, simKind: e.target.value as AssetSimKind }))
                    }
                  >
                    <option value="PHYSICAL_SIM">SIM vật lý</option>
                    <option value="ESIM">eSIM điện tử</option>
                  </select>
                </div>
              </>
            ) : null}
          </div>
        ) : (
          /* Intangible / Software / Domain specialized fields */
          <div className="space-y-3 rounded-xl border border-border/80 bg-surface-muted/40 p-3.5">
            <div className={styles.securityCallout} data-testid="asset-intangible-security-note">
              <div className="flex items-start gap-2 text-xs text-foreground">
                <ShieldAlert
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
                  aria-hidden="true"
                />
                <span>{SECRET_FORBIDDEN_WARNING_MESSAGE}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="asset-upsert-account-id" className="text-xs font-medium text-muted">
                  Định danh tài khoản / Tên miền / Org ID
                </label>
                <input
                  id="asset-upsert-account-id"
                  data-testid="asset-upsert-account-id-input"
                  type="text"
                  maxLength={200}
                  className={INPUT_CLASS}
                  disabled={busy}
                  placeholder="VD: admin@company.vn hoặc tên miền"
                  value={draft.accountIdentifier}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, accountIdentifier: e.target.value }))
                  }
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="asset-upsert-vault-ref" className="text-xs font-medium text-muted">
                  Tên mục tham chiếu trong Password Vault
                </label>
                <input
                  id="asset-upsert-vault-ref"
                  data-testid="asset-upsert-vault-ref-input"
                  type="text"
                  maxLength={200}
                  className={INPUT_CLASS}
                  disabled={busy}
                  placeholder="VD: Bitwarden / IT-Shared / Google-Workspace"
                  value={draft.credentialVaultRef}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, credentialVaultRef: e.target.value }))
                  }
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="asset-upsert-cycle" className="text-xs font-medium text-muted">
                  Chu kỳ thanh toán / gia hạn
                </label>
                <select
                  id="asset-upsert-cycle"
                  className={INPUT_CLASS}
                  disabled={busy}
                  value={draft.billingCycle}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      billingCycle: e.target.value as AssetBillingCycle,
                    }))
                  }
                >
                  {ASSET_BILLING_CYCLES.map((cycle) => (
                    <option key={cycle} value={cycle}>
                      {billingCycleLabel(cycle)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="asset-upsert-renewal" className="text-xs font-medium text-muted">
                  Chi phí gia hạn mỗi kỳ (VNĐ)
                </label>
                <input
                  id="asset-upsert-renewal"
                  type="text"
                  inputMode="numeric"
                  className={INPUT_CLASS}
                  disabled={busy}
                  placeholder="VD: 3600000"
                  value={draft.renewalCostVnd}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, renewalCostVnd: e.target.value }))
                  }
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="asset-upsert-expires" className="text-xs font-medium text-muted">
                  Ngày hết hạn bản quyền / dịch vụ
                </label>
                <VnDateField
                  id="asset-upsert-expires"
                  value={draft.expiresOn}
                  disabled={busy}
                  showCalendarButton
                  onChange={(iso) => setDraft((prev) => ({ ...prev, expiresOn: iso }))}
                  className={INPUT_CLASS}
                />
              </div>
              <div className="flex items-center gap-2 pt-5">
                <input
                  id="asset-upsert-autorenew"
                  type="checkbox"
                  disabled={busy}
                  checked={draft.autoRenew}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, autoRenew: e.target.checked }))
                  }
                  className="h-4 w-4 rounded border-border text-primary focus:ring-ring"
                />
                <label htmlFor="asset-upsert-autorenew" className="text-sm text-foreground">
                  Tự động gia hạn định kỳ
                </label>
              </div>
            </div>
          </div>
        )}

        {/* Purchase & Description */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="asset-upsert-cost" className="text-xs font-medium text-muted">
              Nguyên giá mua sắm (VNĐ)
            </label>
            <input
              id="asset-upsert-cost"
              type="text"
              inputMode="numeric"
              className={INPUT_CLASS}
              disabled={busy}
              placeholder="VD: 16500000"
              value={draft.purchaseCostVnd}
              onChange={(e) => setDraft((prev) => ({ ...prev, purchaseCostVnd: e.target.value }))}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="asset-upsert-date" className="text-xs font-medium text-muted">
              Ngày mua / tiếp nhận
            </label>
            <VnDateField
              id="asset-upsert-date"
              value={draft.purchaseDate}
              disabled={busy}
              showCalendarButton
              onChange={(iso) => setDraft((prev) => ({ ...prev, purchaseDate: iso }))}
              className={INPUT_CLASS}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="asset-upsert-vendor" className="text-xs font-medium text-muted">
              Nhà cung cấp / Cửa hàng
            </label>
            <input
              id="asset-upsert-vendor"
              type="text"
              maxLength={200}
              className={INPUT_CLASS}
              disabled={busy}
              placeholder="Tên đơn vị bán thiết bị / dịch vụ"
              value={draft.vendorName}
              onChange={(e) => setDraft((prev) => ({ ...prev, vendorName: e.target.value }))}
            />
          </div>
          <div className="flex flex-col gap-1 sm:col-span-3">
            <label htmlFor="asset-upsert-desc" className="text-xs font-medium text-muted">
              Mô tả cấu hình / Ghi chú lưu kho
            </label>
            <textarea
              id="asset-upsert-desc"
              rows={2}
              maxLength={1000}
              disabled={busy}
              placeholder="Cấu hình chi tiết, phụ kiện đi kèm (sạc, chuột, túi chống sốc)…"
              value={draft.description}
              onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:opacity-60"
            />
          </div>
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            Hủy
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            disabled={busy || liveSecretViolation.blocked}
            data-testid="asset-upsert-submit-btn"
          >
            {busy ? "Đang lưu…" : mode === "edit" ? "Lưu thay đổi" : "Lưu tồn đầu kỳ vào Kho"}
          </Button>
        </div>
      </form>
    </FormDialog>
  );
}
