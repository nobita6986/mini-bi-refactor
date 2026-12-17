"use client";

import { Boxes, ShieldAlert, UserCheck } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import { StatusBadge } from "@/components/ui/badge";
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
  ASSET_COST_CATEGORY_CODES,
  buildIntakeFromApprovalPayload,
  classifyAssetApiFailure,
  costCategoryLabel,
  createAssetIdempotencyKey,
  findSecretViolationInRecord,
  formatAssetVnd,
  normalizePendingIntakesResponse,
  normalizePersonOptions,
  SECRET_FORBIDDEN_WARNING_MESSAGE,
  type AssetCostCategoryCode,
  type AssetPersonOption,
  type AssetSimKind,
  type AssetTrackingMode,
  type AssetWarehouseOption,
  type IntakeFromApprovalFormDraft,
  type PendingAssetIntakeItem,
} from "./assets-ui-model";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 " +
  "disabled:cursor-not-allowed disabled:opacity-60";

export type ApprovalAssetIntakeItemInput = {
  request_id: string;
  request_code?: string | null;
  line_index: number;
  item_name: string;
  item_kind?: string | null;
  cost_category_code?: string | null;
  quantity?: number | null;
  unit_price_vnd?: number | null;
  branch_id?: string | null;
  branch_name?: string | null;
  warehouse_id?: string | null;
  intended_recipient_person_id?: string | null;
  intended_recipient_name?: string | null;
};

export type ApprovalAssetIntakeDialogProps = {
  open: boolean;
  onClose: () => void;
  onCompleted?: () => void;
  item?: ApprovalAssetIntakeItemInput | null;
  items?: ReadonlyArray<ApprovalAssetIntakeItemInput>;
  requestId?: string | null;
  branchId?: string | null;
  warehouses?: ReadonlyArray<AssetWarehouseOption>;
  personOptions?: ReadonlyArray<AssetPersonOption>;
};

function resolveSafeCategory(raw: string | null | undefined): AssetCostCategoryCode {
  const upper = (raw ?? "OTHER").trim().toUpperCase();
  return (ASSET_COST_CATEGORY_CODES as readonly string[]).includes(upper)
    ? (upper as AssetCostCategoryCode)
    : "OTHER";
}

function makeInitialDraft(target: ApprovalAssetIntakeItemInput): IntakeFromApprovalFormDraft {
  const qty = Math.max(1, Math.trunc(target.quantity ?? 1));
  const trackingMode: AssetTrackingMode = qty > 1 ? "BULK" : "SERIALIZED";
  const recipientId = target.intended_recipient_person_id?.trim() ?? "";
  return {
    requestId: target.request_id,
    lineIndex: target.line_index,
    itemKind: target.item_kind ?? "PHYSICAL_ASSET",
    costCategoryCode: resolveSafeCategory(target.cost_category_code),
    warehouseId: target.warehouse_id?.trim() ?? "",
    trackingMode,
    quantity: String(qty),
    serialOrImei: "",
    simPhoneNumber: "",
    simCarrier: "Viettel",
    simKind: "PHYSICAL_SIM",
    accountIdentifier: "",
    credentialVaultRef: "",
    expiresOn: "",
    warrantyExpiresOn: "",
    handoverImmediately: recipientId !== "",
    assignToPersonId: recipientId,
    assignedQuantity: trackingMode === "SERIALIZED" ? "1" : String(qty),
    handoverNote: "",
  };
}

export function ApprovalAssetIntakeDialog(props: ApprovalAssetIntakeDialogProps) {
  if (!props.open) return null;
  const openKey = props.item
    ? `${props.item.request_id}:${props.item.line_index}`
    : (props.requestId ?? "open");
  return <ApprovalAssetIntakeDialogOpen key={openKey} {...props} />;
}

function ApprovalAssetIntakeDialogOpen({
  open,
  onClose,
  onCompleted,
  item = null,
  items,
  requestId,
  branchId,
  warehouses = [],
  personOptions = [],
}: ApprovalAssetIntakeDialogProps) {
  const notify = useNotify();

  const [autoLoadedItems, setAutoLoadedItems] = useState<PendingAssetIntakeItem[]>([]);
  const [autoLoadingLines, setAutoLoadingLines] = useState(
    Boolean(!item && (!items || items.length === 0) && requestId),
  );
  const [selectedLineKey, setSelectedLineKey] = useState<string>(() =>
    item ? `${item.request_id}:${item.line_index}` : "",
  );

  const candidateItems = useMemo<ReadonlyArray<ApprovalAssetIntakeItemInput>>(() => {
    if (items && items.length > 0) return items;
    if (item) return [item];
    return autoLoadedItems;
  }, [autoLoadedItems, item, items]);

  const activeItem = useMemo<ApprovalAssetIntakeItemInput | null>(() => {
    if (candidateItems.length === 0) return null;
    if (selectedLineKey) {
      const matched = candidateItems.find(
        (c) => `${c.request_id}:${c.line_index}` === selectedLineKey,
      );
      if (matched) return matched;
    }
    return candidateItems[0];
  }, [candidateItems, selectedLineKey]);

  const [draft, setDraft] = useState<IntakeFromApprovalFormDraft>(() =>
    activeItem
      ? makeInitialDraft(activeItem)
      : makeInitialDraft({
          request_id: requestId ?? "",
          line_index: 0,
          item_name: "",
        }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => createAssetIdempotencyKey());
  const [fetchedWarehouses, setFetchedWarehouses] = useState<AssetWarehouseOption[]>([]);
  const [fetchedPersons, setFetchedPersons] = useState<AssetPersonOption[]>([]);

  // Fetch pending lines for requestId when caller opened dialog by requestId without explicit item
  useEffect(() => {
    if (!open || item || (items && items.length > 0) || !requestId) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const qs = branchId ? `?branch_id=${encodeURIComponent(branchId)}` : "";
        const res = await fetch(`/api/assets/pending-intakes${qs}`, {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        const payload: unknown = await res.json().catch(() => null);
        const parsed = normalizePendingIntakesResponse(payload);
        if (parsed) {
          const forRequest = parsed.filter((entry) => entry.request_id === requestId);
          setAutoLoadedItems(forRequest);
          if (forRequest[0]) {
            setDraft(makeInitialDraft(forRequest[0]));
          }
        }
      } catch {
        // Ignore network drop during helper lookup
      } finally {
        setAutoLoadingLines(false);
      }
    })();
    return () => controller.abort();
  }, [branchId, item, items, open, requestId]);

  // Lazy warehouse lookup for activeItem.branch_id when warehouses aren't pre-supplied
  const targetBranchId = activeItem?.branch_id ?? branchId ?? null;
  useEffect(() => {
    if (!open || !targetBranchId) return;
    const hasForBranch =
      warehouses.some((w) => !w.branch_id || w.branch_id === targetBranchId) ||
      fetchedWarehouses.some((w) => w.branch_id === targetBranchId);
    if (hasForBranch) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`/api/branches/${encodeURIComponent(targetBranchId)}`, {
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
          branch_id: w.branch_id ?? targetBranchId,
          warehouse_code: w.warehouse_code,
          display_name: w.display_name,
          warehouse_kind: w.warehouse_kind,
          active: w.active,
        }));
        setFetchedWarehouses((prev) => [
          ...prev.filter((w) => w.branch_id !== targetBranchId),
          ...loaded,
        ]);
        const defaultWh = loaded.find((w) => w.active);
        if (defaultWh) {
          setDraft((prev) =>
            prev.warehouseId ? prev : { ...prev, warehouseId: defaultWh.warehouse_id },
          );
        }
      } catch {
        // Ignore fallback lookup errors
      }
    })();
    return () => controller.abort();
  }, [fetchedWarehouses, open, targetBranchId, warehouses]);

  // Lazy person directory lookup for handover combobox
  useEffect(() => {
    if (!open || personOptions.length > 0 || fetchedPersons.length > 0) return;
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
          ok?: boolean;
          persons?: unknown[];
          data?: { persons?: unknown[] };
        } | null;
        if (!res.ok || !payload) return;
        const list = normalizePersonOptions(payload.persons ?? payload.data?.persons);
        if (list.length > 0) {
          setFetchedPersons(list);
        }
      } catch {
        // Ignore fallback lookup errors
      }
    })();
    return () => controller.abort();
  }, [fetchedPersons.length, open, personOptions.length]);

  const warehouseComboboxOptions = useMemo<CatalogFilterOption[]>(() => {
    const combined = [...warehouses, ...fetchedWarehouses];
    const seen = new Set<string>();
    const options: CatalogFilterOption[] = [];
    for (const w of combined) {
      if (seen.has(w.warehouse_id)) continue;
      seen.add(w.warehouse_id);
      if (!w.active && w.warehouse_id !== draft.warehouseId) continue;
      if (targetBranchId && w.branch_id && w.branch_id !== targetBranchId) continue;
      options.push({
        id: w.warehouse_id,
        label: `${w.display_name} (${w.warehouse_code})`,
        keywords: w.warehouse_code,
      });
    }
    return options;
  }, [draft.warehouseId, fetchedWarehouses, targetBranchId, warehouses]);

  const effectiveWarehouseId = draft.warehouseId || warehouseComboboxOptions[0]?.id || "";

  const personComboboxOptions = useMemo<CatalogFilterOption[]>(() => {
    const combined = [...personOptions, ...fetchedPersons];
    const seen = new Set<string>();
    const out: CatalogFilterOption[] = [];
    if (
      activeItem?.intended_recipient_person_id &&
      activeItem.intended_recipient_name
    ) {
      seen.add(activeItem.intended_recipient_person_id);
      out.push({
        id: activeItem.intended_recipient_person_id,
        label: `${activeItem.intended_recipient_name} (Dự kiến trên phiếu)`,
        keywords: activeItem.intended_recipient_name,
      });
    }
    for (const p of combined) {
      if (seen.has(p.person_id)) continue;
      seen.add(p.person_id);
      out.push({
        id: p.person_id,
        label: p.employee_code
          ? `${p.display_name} · ${p.employee_code}`
          : p.display_name,
        keywords: [p.employee_code, p.phone].filter(Boolean).join(" "),
      });
    }
    return out;
  }, [activeItem, fetchedPersons, personOptions]);

  const liveSecretViolation = useMemo(
    () =>
      findSecretViolationInRecord({
        serial_or_imei: draft.serialOrImei,
        sim_phone_number: draft.simPhoneNumber,
        account_identifier: draft.accountIdentifier,
        credential_vault_ref: draft.credentialVaultRef,
        handover_note: draft.handoverNote,
      }),
    [draft],
  );

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !activeItem) return;
    setError(null);

    const built = buildIntakeFromApprovalPayload({
      ...draft,
      warehouseId: effectiveWarehouseId,
    });
    if (!built.ok) {
      setError(built.message);
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/assets/intake-from-approval", {
        method: "POST",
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

      setBusy(false);
      notify.success({
        title: draft.handoverImmediately
          ? `Đã nhập kho & bàn giao cá nhân: ${activeItem.item_name}`
          : `Đã nhập kho tài sản: ${activeItem.item_name}`,
      });
      onCompleted?.();
      onClose();
    } catch {
      setBusy(false);
      setError("Mất kết nối mạng khi ghi nhận nhập kho. Bạn có thể bấm Xác nhận lại an toàn.");
    }
  };

  const isIntangible = draft.itemKind === "INTANGIBLE_ASSET";
  const isTelecomSim = draft.costCategoryCode === "TELECOM_SIM";

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      closeDisabled={busy}
      title="Ghi nhận vào Kho Chi nhánh / Giao cá nhân"
      description="Nhập kho chuẩn tồn kho tại Chi nhánh / HO từ phiếu mua sắm đã duyệt, hỗ trợ bàn giao ngay cho cá nhân trong 1 bước."
      dataTestId="approval-asset-intake-dialog"
      contentClassName="sm:w-[min(44rem,calc(100vw-2rem))]"
    >
      {autoLoadingLines ? (
        <p className="py-8 text-center text-sm text-muted" role="status">
          Đang tải danh sách hạng mục tài sản chờ nhập kho…
        </p>
      ) : !activeItem ? (
        <div className="space-y-3 py-4 text-sm">
          <StatusBanner tone="info" title="Không còn hạng mục chờ nhập kho">
            Các dòng tài sản vật lý / bản quyền số của phiếu này đã được ghi nhận vào kho trước đó.
          </StatusBanner>
          <div className="flex justify-end">
            <Button type="button" variant="secondary" onClick={onClose}>
              Đóng
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {candidateItems.length > 1 ? (
            <div className="flex flex-col gap-1">
              <label htmlFor="intake-select-line" className="text-xs font-medium text-muted">
                Chọn dòng hạng mục trên phiếu ({candidateItems.length} dòng chờ nhập kho)
              </label>
              <select
                id="intake-select-line"
                className={INPUT_CLASS}
                disabled={busy}
                value={`${activeItem.request_id}:${activeItem.line_index}`}
                onChange={(e) => {
                  const nextKey = e.target.value;
                  setSelectedLineKey(nextKey);
                  const nextTarget = candidateItems.find(
                    (c) => `${c.request_id}:${c.line_index}` === nextKey,
                  );
                  if (nextTarget) {
                    setDraft(makeInitialDraft(nextTarget));
                    setError(null);
                    setIdempotencyKey(createAssetIdempotencyKey());
                  }
                }}
              >
                {candidateItems.map((c) => (
                  <option
                    key={`${c.request_id}:${c.line_index}`}
                    value={`${c.request_id}:${c.line_index}`}
                  >
                    Dòng #{c.line_index + 1}: {c.item_name} (SL: {c.quantity ?? 1})
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {/* Source Approval Line Summary */}
          <div className="rounded-xl border border-border/80 bg-surface-muted/50 p-3.5 text-sm space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Boxes className="h-4 w-4 text-primary" aria-hidden="true" />
                <span className="font-semibold text-[var(--navy)]">{activeItem.item_name}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {activeItem.request_code ? (
                  <StatusBadge tone="info">{activeItem.request_code}</StatusBadge>
                ) : null}
                <StatusBadge tone={isIntangible ? "primary" : "success"}>
                  {isIntangible ? "Tài sản số" : "Tài sản vật lý"}
                </StatusBadge>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
              <span>Danh mục: {costCategoryLabel(draft.costCategoryCode)}</span>
              {activeItem.branch_name ? <span>· Đơn vị: {activeItem.branch_name}</span> : null}
              <span>· SL đề xuất: {activeItem.quantity ?? 1}</span>
              {activeItem.unit_price_vnd != null ? (
                <span>· Đơn giá: {formatAssetVnd(activeItem.unit_price_vnd)}</span>
              ) : null}
            </div>
          </div>

          {liveSecretViolation.blocked ? (
            <StatusBanner
              tone="error"
              title="Chặn lưu thông tin bí mật / token"
              dataTestId="intake-secret-blocker-banner"
            >
              {SECRET_FORBIDDEN_WARNING_MESSAGE}
            </StatusBanner>
          ) : null}

          {error ? (
            <StatusBanner tone="error" title="Không thể ghi nhận nhập kho" dataTestId="intake-error">
              {error}
            </StatusBanner>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <CatalogFilterCombobox
                id="intake-warehouse-combobox"
                dataTestId="intake-warehouse-combobox"
                label="Kho Chi nhánh tiếp nhận"
                allLabel="— Chọn kho tiếp nhận —"
                placeholder="Gõ tìm mã hoặc tên kho…"
                includeAllOption={false}
                options={warehouseComboboxOptions}
                value={effectiveWarehouseId}
                disabled={busy}
                onChange={(nextWh) => setDraft((prev) => ({ ...prev, warehouseId: nextWh }))}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="intake-tracking-mode" className="text-sm font-medium text-foreground">
                Chế độ quản lý kho
              </label>
              <select
                id="intake-tracking-mode"
                data-testid="intake-tracking-mode-select"
                className={INPUT_CLASS}
                disabled={busy}
                value={draft.trackingMode}
                onChange={(e) => {
                  const nextMode = e.target.value as AssetTrackingMode;
                  setDraft((prev) => ({
                    ...prev,
                    trackingMode: nextMode,
                    quantity: nextMode === "SERIALIZED" ? "1" : prev.quantity,
                    assignedQuantity:
                      nextMode === "SERIALIZED" ? "1" : prev.assignedQuantity,
                  }));
                }}
              >
                <option value="SERIALIZED">Đơn chiếc / Serial riêng (SL = 1)</option>
                <option value="BULK">Theo lô / Nhiều Seat (BULK)</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="intake-quantity" className="text-sm font-medium text-foreground">
                Số lượng thực nhận vào kho
              </label>
              <input
                id="intake-quantity"
                data-testid="intake-quantity-input"
                type="number"
                min={1}
                max={100000}
                className={INPUT_CLASS}
                disabled={busy || draft.trackingMode === "SERIALIZED"}
                value={draft.trackingMode === "SERIALIZED" ? "1" : draft.quantity}
                onChange={(e) => setDraft((prev) => ({ ...prev, quantity: e.target.value }))}
              />
            </div>
          </div>

          {!isIntangible ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="intake-serial" className="text-xs font-medium text-muted">
                  Số Serial / IMEI (nếu có)
                </label>
                <input
                  id="intake-serial"
                  data-testid="intake-serial-input"
                  type="text"
                  maxLength={160}
                  className={INPUT_CLASS}
                  disabled={busy}
                  placeholder="Nhập Serial hoặc IMEI thiết bị"
                  value={draft.serialOrImei}
                  onChange={(e) => setDraft((prev) => ({ ...prev, serialOrImei: e.target.value }))}
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="intake-warranty" className="text-xs font-medium text-muted">
                  Hạn bảo hành
                </label>
                <VnDateField
                  id="intake-warranty"
                  value={draft.warrantyExpiresOn}
                  disabled={busy}
                  showCalendarButton
                  onChange={(iso) => setDraft((prev) => ({ ...prev, warrantyExpiresOn: iso }))}
                  className={INPUT_CLASS}
                />
              </div>

              {isTelecomSim ? (
                <>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="intake-sim-phone" className="text-xs font-medium text-muted">
                      Số thuê bao SIM công vụ
                    </label>
                    <input
                      id="intake-sim-phone"
                      data-testid="intake-sim-phone-input"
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
                  <div className="grid grid-cols-2 gap-2">
                    <div className="flex flex-col gap-1">
                      <label htmlFor="intake-sim-carrier" className="text-xs font-medium text-muted">
                        Nhà mạng
                      </label>
                      <select
                        id="intake-sim-carrier"
                        className={INPUT_CLASS}
                        disabled={busy}
                        value={draft.simCarrier}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, simCarrier: e.target.value }))
                        }
                      >
                        <option value="Viettel">Viettel</option>
                        <option value="Vinaphone">Vinaphone</option>
                        <option value="MobiFone">MobiFone</option>
                        <option value="Vietnamobile">Vietnamobile</option>
                        <option value="Khác">Khác</option>
                      </select>
                    </div>
                    <div className="flex flex-col gap-1">
                      <label htmlFor="intake-sim-kind" className="text-xs font-medium text-muted">
                        Loại SIM
                      </label>
                      <select
                        id="intake-sim-kind"
                        className={INPUT_CLASS}
                        disabled={busy}
                        value={draft.simKind}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            simKind: e.target.value as AssetSimKind,
                          }))
                        }
                      >
                        <option value="PHYSICAL_SIM">SIM vật lý</option>
                        <option value="ESIM">eSIM</option>
                      </select>
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          ) : (
            <div className="space-y-3 rounded-xl border border-border/80 bg-surface-muted/40 p-3.5">
              <div className={styles.securityCallout}>
                <div className="flex items-start gap-2 text-xs text-foreground">
                  <ShieldAlert
                    className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
                    aria-hidden="true"
                  />
                  <span>{SECRET_FORBIDDEN_WARNING_MESSAGE}</span>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="flex flex-col gap-1">
                  <label htmlFor="intake-account-id" className="text-xs font-medium text-muted">
                    Định danh tài khoản / Domain
                  </label>
                  <input
                    id="intake-account-id"
                    type="text"
                    maxLength={200}
                    className={INPUT_CLASS}
                    disabled={busy}
                    placeholder="Email / tên miền"
                    value={draft.accountIdentifier}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, accountIdentifier: e.target.value }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="intake-vault-ref" className="text-xs font-medium text-muted">
                    Tham chiếu Password Vault
                  </label>
                  <input
                    id="intake-vault-ref"
                    type="text"
                    maxLength={200}
                    className={INPUT_CLASS}
                    disabled={busy}
                    placeholder="Tên mục trong Vault"
                    value={draft.credentialVaultRef}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, credentialVaultRef: e.target.value }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="intake-expires-on" className="text-xs font-medium text-muted">
                    Ngày hết hạn
                  </label>
                  <VnDateField
                    id="intake-expires-on"
                    value={draft.expiresOn}
                    disabled={busy}
                    showCalendarButton
                    onChange={(iso) => setDraft((prev) => ({ ...prev, expiresOn: iso }))}
                    className={INPUT_CLASS}
                  />
                </div>
              </div>
            </div>
          )}

          {/* 1-Step Immediate Individual Handover */}
          <div
            className="space-y-3 rounded-xl border border-primary/30 bg-selected-bg/60 p-3.5"
            data-testid="intake-immediate-handover-section"
          >
            <div className="flex items-center gap-2.5">
              <input
                id="intake-handover-immediately"
                data-testid="intake-handover-checkbox"
                type="checkbox"
                disabled={busy}
                checked={draft.handoverImmediately}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, handoverImmediately: e.target.checked }))
                }
                className="h-4 w-4 rounded border-border text-primary focus:ring-ring"
              />
              <label
                htmlFor="intake-handover-immediately"
                className="flex items-center gap-1.5 text-sm font-semibold text-[var(--navy)] cursor-pointer"
              >
                <UserCheck className="h-4 w-4 text-primary" aria-hidden="true" />
                Bàn giao ngay cho cá nhân sau khi nhập kho (1 bước)
              </label>
            </div>

            {draft.handoverImmediately ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <CatalogFilterCombobox
                    id="intake-assign-person"
                    dataTestId="intake-assign-person-combobox"
                    label="Nhân sự nhận bàn giao"
                    allLabel="— Chọn nhân sự —"
                    placeholder="Gõ tìm họ tên, mã nhân viên…"
                    includeAllOption={false}
                    allowClear
                    options={personComboboxOptions}
                    value={draft.assignToPersonId}
                    disabled={busy}
                    onChange={(personId) =>
                      setDraft((prev) => ({ ...prev, assignToPersonId: personId }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="intake-assigned-qty"
                    className="text-xs font-medium text-muted"
                  >
                    Số lượng giao cá nhân
                  </label>
                  <input
                    id="intake-assigned-qty"
                    data-testid="intake-assigned-qty-input"
                    type="number"
                    min={1}
                    max={Number(draft.quantity) || 1}
                    className={INPUT_CLASS}
                    disabled={busy || draft.trackingMode === "SERIALIZED"}
                    value={draft.trackingMode === "SERIALIZED" ? "1" : draft.assignedQuantity}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, assignedQuantity: e.target.value }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-1 sm:col-span-3">
                  <label htmlFor="intake-handover-note" className="text-xs font-medium text-muted">
                    Ghi chú bàn giao (phụ kiện, tình trạng ban đầu)
                  </label>
                  <input
                    id="intake-handover-note"
                    type="text"
                    maxLength={400}
                    className={INPUT_CLASS}
                    disabled={busy}
                    placeholder="VD: Đủ hộp + sạc zin, nhân viên xác nhận bàn giao trên hệ thống"
                    value={draft.handoverNote}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, handoverNote: e.target.value }))
                    }
                  />
                </div>
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={busy}
              disabled={busy || liveSecretViolation.blocked}
              data-testid="intake-submit-btn"
            >
              {busy
                ? "Đang ghi nhận…"
                : draft.handoverImmediately
                  ? "Nhập kho & Bàn giao cá nhân"
                  : "Ghi nhận vào Kho Chi nhánh"}
            </Button>
          </div>
        </form>
      )}
    </FormDialog>
  );
}
