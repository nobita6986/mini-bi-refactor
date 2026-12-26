"use client";

import { ExternalLink, Phone, RefreshCw, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { EmptyState } from "@/components/reporting/empty-state";
import { ErrorState } from "@/components/reporting/error-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";

import { AssetReturnDialog, type AssetReturnTarget } from "./asset-return-dialog";
import {
  assetClassBadgeMeta,
  classifyAssetApiFailure,
  costCategoryLabel,
  formatAssetVnd,
  normalizePersonHoldingsResponse,
  returnConditionBadgeMeta,
  type AssetPersonHoldingsResult,
} from "./assets-ui-model";

export type PersonAssetHoldingsDialogTarget = {
  personId: string;
  displayName: string;
  employeeCode?: string | null;
  phone?: string | null;
};

export function PersonAssetHoldingsDialog({
  target,
  canManage = false,
  onClose,
  onMutated,
}: {
  target: PersonAssetHoldingsDialogTarget | null;
  canManage?: boolean;
  onClose: () => void;
  onMutated?: () => void;
}) {
  const personId = target?.personId ?? null;
  const [data, setData] = useState<AssetPersonHoldingsResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [returnTarget, setReturnTarget] = useState<AssetReturnTarget | null>(null);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    if (!personId) {
      queueMicrotask(() => {
        setData(null);
        setError(null);
        setLoading(false);
      });
      return;
    }

    const reqSeq = ++reqSeqRef.current;
    const controller = new AbortController();

    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/assets/person-holdings?person_id=${encodeURIComponent(personId)}`,
          {
            method: "GET",
            cache: "no-store",
            signal: controller.signal,
            headers: { Accept: "application/json" },
          },
        );
        const payload: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;

        if (!res.ok) {
          setError(classifyAssetApiFailure(res.status, payload).message);
          setLoading(false);
          return;
        }

        const normalized = normalizePersonHoldingsResponse(payload);
        if (!normalized) {
          setError("Dữ liệu tài sản nhân sự không đúng định dạng.");
          setLoading(false);
          return;
        }
        setData(normalized);
        setLoading(false);
      } catch {
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;
        setError("Không thể kết nối máy chủ để tải danh sách tài sản.");
        setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [personId, reloadTick]);

  const subtitleParts = [
    target?.employeeCode ? `Mã NV: ${target.employeeCode}` : null,
    target?.phone ? `SĐT: ${target.phone}` : null,
  ].filter(Boolean);

  const activeHoldings = data?.active_holdings ?? [];
  const returnedHistory = data?.historical_holdings ?? [];

  return (
    <>
      <FormDialog
        open={Boolean(target)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) onClose();
        }}
        title={
          target
            ? `Tài sản đang giữ — ${target.displayName}`
            : "Tài sản đang giữ"
        }
        description={
          subtitleParts.length > 0
            ? subtitleParts.join(" · ")
            : "Danh sách toàn bộ tài sản / CCDC / SIM / bản quyền nhân sự đang quản lý."
        }
        contentClassName="sm:w-[min(52rem,calc(100vw-2rem))]"
        dataTestId="person-asset-holdings-quick-dialog"
      >
        <div className="space-y-4">
          {/* Summary KPI strip — single balanced row, zero horizontal scroll */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-muted/60 px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="primary" dataTestId="person-holdings-popup-active-count">
                {data ? `${data.summary.active_count} hạng mục đang giữ` : "Đang tải…"}
              </StatusBadge>
              {data && data.summary.unacknowledged_count > 0 ? (
                <StatusBadge tone="warning">
                  {data.summary.unacknowledged_count} chờ ký nhận
                </StatusBadge>
              ) : null}
              {data && data.summary.total_estimated_value_vnd > 0 ? (
                <StatusBadge tone="info">
                  Giá trị ước tính: {formatAssetVnd(data.summary.total_estimated_value_vnd)}
                </StatusBadge>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              loading={loading}
              onClick={() => setReloadTick((t) => t + 1)}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Làm mới
            </Button>
          </div>

          {error ? (
            <ErrorState title="Không thể tải danh sách tài sản" detail={error} />
          ) : loading && !data ? (
            <div className="py-8 text-center text-sm text-muted">
              Đang tải danh sách tài sản đang giữ…
            </div>
          ) : activeHoldings.length === 0 ? (
            <EmptyState
              title="Nhân sự hiện không giữ tài sản / CCDC nào"
              description="Tất cả tài sản trước đây (nếu có) đã được hoàn trả về kho."
            />
          ) : (
            <div
              className="space-y-2.5"
              data-testid="person-holdings-popup-list"
            >
              {activeHoldings.map((item) => {
                const classMeta = assetClassBadgeMeta(item.asset_class);
                const detailHref = `/assets/${encodeURIComponent(item.asset_id || item.asset_code)}`;
                const isAcked = Boolean(item.acknowledged_at);

                return (
                  <div
                    key={item.holding_id}
                    data-testid={`person-holdings-popup-item-${item.holding_id}`}
                    className="rounded-xl border border-border bg-surface p-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={detailHref}
                          className="font-semibold text-sm text-[var(--navy)] hover:text-primary hover:underline"
                        >
                          {item.display_name}
                        </Link>
                        <StatusBadge tone={classMeta.tone}>
                          {classMeta.label}
                        </StatusBadge>
                        <StatusBadge tone={isAcked ? "success" : "warning"} dot>
                          {isAcked ? "Đã ký nhận" : "Chờ xác nhận"}
                        </StatusBadge>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                        <span className="font-mono font-semibold text-foreground/90">
                          {item.asset_code}
                        </span>
                        <span>{costCategoryLabel(item.cost_category_code)}</span>
                        <span className="font-mono font-semibold text-foreground">
                          SL: {item.assigned_quantity}
                        </span>
                        {item.unit_estimated_value_vnd !== null &&
                        item.unit_estimated_value_vnd > 0 ? (
                          <span className="font-mono">
                            {formatAssetVnd(
                              item.unit_estimated_value_vnd *
                                item.assigned_quantity,
                            )}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                        <span>
                          Kho:{" "}
                          <strong className="font-medium text-foreground">
                            {item.warehouse_name || item.branch_name || "—"}
                          </strong>
                        </span>
                        <span>
                          Ngày giao:{" "}
                          <span className="font-mono text-foreground">
                            {formatVnDateTime(item.assigned_at)}
                          </span>
                        </span>
                        {item.serial_or_imei ? (
                          <span className="font-mono">S/N: {item.serial_or_imei}</span>
                        ) : null}
                        {item.sim_phone_number ? (
                          <span className="inline-flex items-center gap-1 font-mono text-primary">
                            <Phone className="h-3 w-3" aria-hidden="true" />
                            {item.sim_phone_number}
                          </span>
                        ) : null}
                        {item.seat_or_sub_identifier ? (
                          <span className="font-mono text-primary">
                            Seat/Sub: {item.seat_or_sub_identifier}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0 sm:justify-end">
                      {canManage ? (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            setReturnTarget({
                              holding_id: item.holding_id,
                              asset_id: item.asset_id,
                              asset_code: item.asset_code,
                              display_name: item.display_name,
                              holder_display_name: target?.displayName || "Nhân sự",
                              holder_employee_code: target?.employeeCode ?? null,
                              assigned_quantity: item.assigned_quantity,
                              branch_id: item.branch_id,
                              warehouse_id: item.warehouse_id,
                              warehouse_name: item.warehouse_name,
                              version: item.version,
                            })
                          }
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          Thu hồi
                        </Button>
                      ) : null}
                      <Link
                        href={detailHref}
                        className={buttonClasses({ variant: "soft", size: "sm" })}
                      >
                        Hồ sơ
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Returned history — clean compact rows, zero horizontal scroll */}
          {returnedHistory.length > 0 ? (
            <details className="rounded-xl border border-border bg-surface-muted/40 px-3.5 py-2.5">
              <summary className="cursor-pointer text-xs font-semibold text-[var(--navy)] select-none">
                Lịch sử CCDC &amp; Tài sản đã hoàn trả về kho ({returnedHistory.length})
              </summary>
              <div className="mt-2.5 divide-y divide-border rounded-lg border border-border bg-surface">
                {returnedHistory.map((hist) => {
                  const condMeta = returnConditionBadgeMeta(hist.return_condition);
                  return (
                    <div
                      key={hist.holding_id}
                      className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <Link
                          href={`/assets/${encodeURIComponent(hist.asset_id || hist.asset_code)}`}
                          className="font-semibold text-[var(--navy)] hover:text-primary hover:underline"
                        >
                          {hist.display_name}
                        </Link>{" "}
                        <span className="font-mono text-muted">
                          ({hist.asset_code} · SL: {hist.assigned_quantity})
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono text-muted">
                          {formatVnDate(hist.assigned_at)} → {formatVnDate(hist.returned_at)}
                        </span>
                        <StatusBadge tone={condMeta.tone}>{condMeta.label}</StatusBadge>
                      </div>
                    </div>
                  );
                })}
              </div>
            </details>
          ) : null}

          <div className="flex justify-end border-t border-border pt-3">
            <Button type="button" variant="secondary" size="sm" onClick={onClose}>
              Đóng
            </Button>
          </div>
        </div>
      </FormDialog>

      <AssetReturnDialog
        target={returnTarget}
        onClose={() => setReturnTarget(null)}
        onCompleted={() => {
          setReloadTick((t) => t + 1);
          onMutated?.();
        }}
      />
    </>
  );
}
