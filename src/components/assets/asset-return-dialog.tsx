"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";

import { ASSET_NOTIFICATIONS_CHANGED_EVENT } from "@/lib/assets/asset-contract";
import { Button } from "@/components/ui/button";
import {
  CatalogFilterCombobox,
  type CatalogFilterOption,
} from "@/components/ui/catalog-filter-combobox";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";

import {
  ASSET_RETURN_CONDITIONS,
  buildReturnAssetPayload,
  classifyAssetApiFailure,
  createAssetIdempotencyKey,
  returnConditionBadgeMeta,
  type AssetReturnCondition,
  type AssetWarehouseOption,
} from "./assets-ui-model";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 " +
  "disabled:cursor-not-allowed disabled:opacity-60";

export type AssetReturnTarget = {
  holding_id: string;
  asset_id: string;
  asset_code: string;
  display_name: string;
  holder_display_name: string | null;
  holder_employee_code: string | null;
  assigned_quantity: number;
  branch_id: string | null;
  warehouse_id: string | null;
  warehouse_name: string | null;
  version: number;
};

function AssetReturnDialogForm({
  target,
  warehouses,
  onClose,
  onCompleted,
}: {
  target: AssetReturnTarget;
  warehouses: AssetWarehouseOption[];
  onClose: () => void;
  onCompleted: () => void;
}) {
  const notify = useNotify();
  const [returnCondition, setReturnCondition] = useState<AssetReturnCondition>("GOOD");
  const [returnWarehouseId, setReturnWarehouseId] = useState(target.warehouse_id ?? "");
  const [returnNote, setReturnNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idemKey, setIdemKey] = useState(() => createAssetIdempotencyKey());
  const [fetchedWarehouses, setFetchedWarehouses] = useState<AssetWarehouseOption[]>([]);

  useEffect(() => {
    const branchId = target.branch_id;
    if (!branchId) return;
    const hasInProps = warehouses.some((w) => w.branch_id === branchId && w.active);
    const hasInFetched = fetchedWarehouses.some(
      (w) => w.branch_id === branchId && w.active,
    );
    if (hasInProps || hasInFetched) return;

    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(
          `/api/branches/${encodeURIComponent(branchId)}`,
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
        const loaded: AssetWarehouseOption[] = payload.data.warehouses.map((w) => ({
          warehouse_id: w.warehouse_id,
          branch_id: w.branch_id ?? branchId,
          warehouse_code: w.warehouse_code,
          display_name: w.display_name,
          warehouse_kind: w.warehouse_kind,
          active: w.active,
        }));
        setFetchedWarehouses((prev) => [
          ...prev.filter((w) => w.branch_id !== branchId),
          ...loaded,
        ]);
      } catch {
        // Ignore fallback lookup errors
      }
    })();
    return () => controller.abort();
  }, [fetchedWarehouses, target, warehouses]);

  const warehouseOptions = useMemo<CatalogFilterOption[]>(() => {
    const combined = [...warehouses, ...fetchedWarehouses];
    const seen = new Set<string>();
    return combined
      .filter((w) => {
        if (!w.active || seen.has(w.warehouse_id)) return false;
        if (target.branch_id && w.branch_id && w.branch_id !== target.branch_id) {
          return false;
        }
        seen.add(w.warehouse_id);
        return true;
      })
      .map((w) => ({
        id: w.warehouse_id,
        label: `${w.display_name} (${w.warehouse_code})`,
        keywords: w.warehouse_code,
      }));
  }, [fetchedWarehouses, target, warehouses]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);

    const built = buildReturnAssetPayload({
      holdingId: target.holding_id,
      expectedVersion: target.version,
      returnCondition,
      returnedToWarehouseId: returnWarehouseId,
      returnNote,
    });
    if (!built.ok) {
      setError(built.message);
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(
        `/api/assets/${encodeURIComponent(target.asset_id)}/return`,
        {
          method: "POST",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "Idempotency-Key": idemKey,
          },
          body: JSON.stringify(built.body),
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyAssetApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) {
          setIdemKey(createAssetIdempotencyKey());
        }
        setError(failure.message);
        setBusy(false);
        return;
      }
      setBusy(false);
      notify.success({
        title: `Đã thu hồi ${target.asset_code} về kho`,
        description: target.holder_display_name
          ? `Thu hồi từ ${target.holder_display_name} (SL: ${target.assigned_quantity})`
          : undefined,
      });
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(ASSET_NOTIFICATIONS_CHANGED_EVENT));
      }
      onClose();
      onCompleted();
    } catch {
      setBusy(false);
      setError("Mất kết nối mạng khi thu hồi tài sản. Vui lòng thử lại.");
    }
  };

  return (
    <FormDialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      title="Thu hồi tài sản / CCDC về Kho"
      description={`${target.asset_code} — ${target.display_name} · Người giữ: ${
        target.holder_display_name || "Nhân sự"
      }${target.holder_employee_code ? ` (${target.holder_employee_code})` : ""} · SL: ${
        target.assigned_quantity
      }`}
      dataTestId="asset-return-dialog"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error ? (
          <StatusBanner tone="error" title="Không thể thu hồi tài sản">
            {error}
          </StatusBanner>
        ) : null}

        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor="quick-return-condition" className="font-medium text-foreground">
            Tình trạng khi thu hồi <span className="text-danger">*</span>
          </label>
          <select
            id="quick-return-condition"
            data-testid="quick-return-condition-select"
            className={INPUT_CLASS}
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

        {warehouseOptions.length > 0 ? (
          <CatalogFilterCombobox
            id="quick-return-warehouse"
            label="Kho nhập lại"
            allLabel="Kho mặc định của tài sản"
            placeholder="Chọn kho tiếp nhận…"
            options={warehouseOptions}
            value={returnWarehouseId}
            onChange={setReturnWarehouseId}
          />
        ) : target.warehouse_name ? (
          <div className="rounded-lg border border-border/80 bg-surface-muted/40 px-3 py-2 text-xs text-muted">
            Kho tiếp nhận mặc định:{" "}
            <strong className="text-foreground">{target.warehouse_name}</strong>
          </div>
        ) : null}

        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor="quick-return-note" className="font-medium text-foreground">
            Ghi chú biên bản thu hồi
          </label>
          <textarea
            id="quick-return-note"
            data-testid="quick-return-note-input"
            rows={3}
            maxLength={500}
            value={returnNote}
            onChange={(e) => setReturnNote(e.target.value)}
            placeholder="VD: Thu hồi đủ sạc, máy hoạt động bình thường / Nhân sự nghỉ việc bàn giao lại…"
            className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
          />
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Hủy
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            data-testid="quick-return-submit-btn"
          >
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
            </svg>
            Xác nhận thu hồi về Kho
          </Button>
        </div>
      </form>
    </FormDialog>
  );
}

export function AssetReturnDialog({
  target,
  warehouses = [],
  onClose,
  onCompleted,
}: {
  target: AssetReturnTarget | null;
  warehouses?: AssetWarehouseOption[];
  onClose: () => void;
  onCompleted: () => void;
}) {
  if (!target) return null;
  return (
    <AssetReturnDialogForm
      key={target.holding_id}
      target={target}
      warehouses={warehouses}
      onClose={onClose}
      onCompleted={onCompleted}
    />
  );
}
