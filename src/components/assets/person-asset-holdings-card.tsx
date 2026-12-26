"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { ASSET_NOTIFICATIONS_CHANGED_EVENT } from "@/lib/assets/asset-contract";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import {
  DATA_TABLE_CLASS,
  DATA_TABLE_HEAD_CLASS,
  DATA_TABLE_ROW_CLASS,
  DATA_TABLE_TD_CLASS,
  DATA_TABLE_TH_CLASS,
  DataTableContainer,
} from "@/components/ui/data-table";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import { formatVnDate } from "@/lib/vn-date-format";

import { AssetReturnDialog, type AssetReturnTarget } from "./asset-return-dialog";

import {
  assetClassBadgeMeta,
  classifyAssetApiFailure,
  costCategoryLabel,
  createAssetIdempotencyKey,
  formatAssetVnd,
  normalizePersonHoldingsResponse,
  returnConditionBadgeMeta,
  type AssetHoldingItem,
  type AssetPersonHoldingsResult,
} from "./assets-ui-model";

export type PersonAssetHoldingsInitialTestState = {
  readonly data?: AssetPersonHoldingsResult | null;
  readonly loading?: boolean;
  readonly error?: string | null;
};

export type PersonAssetHoldingsCardProps = {
  mode: "self" | "admin";
  personId?: string;
  canManage?: boolean;
  hideOpenAssetsLink?: boolean;
  reloadToken?: number;
  onHoldingsLoaded?: (activeHoldings: AssetHoldingItem[]) => void;
  onMutated?: () => void;
  initialTestState?: PersonAssetHoldingsInitialTestState;
};

export function PersonAssetHoldingsCard({
  mode,
  personId,
  canManage = false,
  hideOpenAssetsLink = false,
  reloadToken = 0,
  onHoldingsLoaded,
  onMutated,
  initialTestState,
}: PersonAssetHoldingsCardProps) {
  const notify = useNotify();

  const [data, setData] = useState<AssetPersonHoldingsResult | null>(
    initialTestState?.data ?? null,
  );
  const [loading, setLoading] = useState(
    initialTestState?.loading ??
      (initialTestState?.data !== undefined
        ? false
        : !(mode === "admin" && !personId)),
  );
  const [error, setError] = useState<string | null>(initialTestState?.error ?? null);
  const [internalTick, setInternalTick] = useState(0);
  const [ackBusyHoldingId, setAckBusyHoldingId] = useState<string | null>(null);
  const [returnTarget, setReturnTarget] = useState<AssetReturnTarget | null>(null);

  const reqSeqRef = useRef(0);
  const onHoldingsLoadedRef = useRef(onHoldingsLoaded);
  useEffect(() => {
    onHoldingsLoadedRef.current = onHoldingsLoaded;
  }, [onHoldingsLoaded]);

  useEffect(() => {
    if (initialTestState?.data !== undefined && internalTick === 0 && reloadToken === 0) {
      onHoldingsLoadedRef.current?.(initialTestState.data?.active_holdings ?? []);
      return;
    }
    if (mode === "admin" && !personId) {
      return;
    }

    const reqSeq = ++reqSeqRef.current;
    const controller = new AbortController();
    const url =
      mode === "self"
        ? "/api/assets/person-holdings"
        : `/api/assets/person-holdings?person_id=${encodeURIComponent(personId ?? "")}`;

    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(url, {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        const payload: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;

        if (!res.ok) {
          const failure = classifyAssetApiFailure(res.status, payload);
          setError(failure.message);
          setLoading(false);
          return;
        }

        const normalized = normalizePersonHoldingsResponse(payload);
        if (!normalized) {
          setError("Dữ liệu tài sản & CCDC cá nhân trả về không đúng định dạng chuẩn.");
          setLoading(false);
          return;
        }
        setData(normalized);
        setLoading(false);
        onHoldingsLoadedRef.current?.(normalized.active_holdings);
      } catch {
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;
        setError("Không thể kết nối máy chủ để tải danh sách CCDC & tài sản đang giữ.");
        setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [initialTestState?.data, internalTick, mode, personId, reloadToken]);

  const handleAcknowledge = useCallback(
    async (holding: AssetHoldingItem) => {
      if (ackBusyHoldingId) return;
      setAckBusyHoldingId(holding.holding_id);
      try {
        const res = await fetch(
          `/api/assets/${encodeURIComponent(holding.asset_id)}/acknowledge`,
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
          const failure = classifyAssetApiFailure(res.status, payload);
          notify.error({
            title: "Không thể xác nhận bàn giao",
            description: failure.message,
          });
          setAckBusyHoldingId(null);
          return;
        }
        setAckBusyHoldingId(null);
        notify.success({
          title: `Đã xác nhận nhận bàn giao ${holding.display_name}`,
          description: `Mã: ${holding.asset_code}`,
        });
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event(ASSET_NOTIFICATIONS_CHANGED_EVENT));
        }
        setInternalTick((t) => t + 1);
      } catch {
        setAckBusyHoldingId(null);
        notify.error({
          title: "Không thể xác nhận bàn giao",
          description: "Mất kết nối mạng khi xác nhận bàn giao. Vui lòng thử lại.",
        });
      }
    },
    [ackBusyHoldingId, notify],
  );

  const activeHoldings = data?.active_holdings ?? [];
  const historicalHoldings = data?.historical_holdings ?? [];
  const summary = data?.summary ?? {
    active_count: activeHoldings.length,
    unacknowledged_count: activeHoldings.filter((h) => !h.acknowledged_at).length,
    total_estimated_value_vnd: 0,
  };

  return (
    <div data-testid={`person-asset-holdings-card-${mode}`}>
      <Card>
        <CardHeader
          title="CCDC, Thiết bị, SIM & Tài khoản đang giữ"
          description={
            mode === "self"
              ? "Danh sách máy tính, điện thoại, SIM công vụ, đồng phục / CCDC và tài khoản phần mềm công ty đang bàn giao cho bạn."
              : "Danh sách CCDC, thiết bị, SIM công vụ và tài khoản phần mềm nhân sự đang trực tiếp quản lý / sử dụng."
          }
          action={
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="primary" dataTestId="person-holdings-active-badge">
                {summary.active_count} hạng mục đang giữ
              </StatusBadge>
              {summary.unacknowledged_count > 0 ? (
                <StatusBadge tone="warning" dataTestId="person-holdings-unack-badge">
                  {summary.unacknowledged_count} chờ ký nhận
                </StatusBadge>
              ) : null}
              {summary.total_estimated_value_vnd > 0 ? (
                <StatusBadge tone="info" dataTestId="person-holdings-value-badge">
                  Giá trị ước tính: {formatAssetVnd(summary.total_estimated_value_vnd)}
                </StatusBadge>
              ) : null}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={loading}
                onClick={() => setInternalTick((t) => t + 1)}
              >
                Làm mới
              </Button>
              {!hideOpenAssetsLink ? (
                <Link
                  href={mode === "self" ? "/assets?tab=my-holdings" : "/assets?tab=physical"}
                  className={buttonClasses({ variant: "soft", size: "sm" })}
                >
                  {mode === "admin" && canManage ? "Kho & Cấp phát CCDC" : "Mở Kho & Tài sản"}
                </Link>
              ) : null}
            </div>
          }
        />

        <div className="flex flex-col gap-3.5">
          {mode === "self" && summary.unacknowledged_count > 0 ? (
            <StatusBanner
              tone="warning"
              title={`Bạn có ${summary.unacknowledged_count} thiết bị / CCDC mới chờ xác nhận bàn giao`}
              dataTestId="person-holdings-self-ack-reminder"
            >
              Vui lòng kiểm tra đúng tình trạng thực tế, số Serial / SIM / số lượng và bấm{" "}
              <strong>Xác nhận đã nhận bàn giao</strong> trên từng dòng bên dưới.
            </StatusBanner>
          ) : null}

          {error ? (
            <StatusBanner tone="warning" title="Chưa tải được danh sách CCDC & Tài sản">
              {error}
            </StatusBanner>
          ) : loading && !data ? (
            <p role="status" className="py-6 text-center text-sm text-muted">
              Đang tải danh sách CCDC &amp; tài sản đang giữ…
            </p>
          ) : activeHoldings.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border bg-surface-muted/40 px-4 py-5 text-center text-sm text-muted">
              Hiện không có thiết bị, SIM công vụ, CCDC hay tài khoản phần mềm nào đang gắn cho hồ
              sơ này.
            </p>
          ) : (
            <DataTableContainer dataTestId="person-active-holdings-table">
              <table className={DATA_TABLE_CLASS}>
                <thead className={DATA_TABLE_HEAD_CLASS}>
                  <tr>
                    <th scope="col" className={DATA_TABLE_TH_CLASS}>
                      Mã &amp; Tên tài sản / CCDC
                    </th>
                    <th scope="col" className={DATA_TABLE_TH_CLASS}>
                      Định danh (SIM / Serial / Seat) &amp; SL
                    </th>
                    <th scope="col" className={DATA_TABLE_TH_CLASS}>
                      Kho đơn vị gốc
                    </th>
                    <th scope="col" className={DATA_TABLE_TH_CLASS}>
                      Ngày giao &amp; Xác nhận
                    </th>
                    <th scope="col" className={`${DATA_TABLE_TH_CLASS} text-right`}>
                      Thao tác
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {activeHoldings.map((item) => {
                    const classMeta = assetClassBadgeMeta(item.asset_class);
                    const detailHref = `/assets/${encodeURIComponent(item.asset_id || item.asset_code)}`;
                    const isAckBusy = ackBusyHoldingId === item.holding_id;
                    return (
                      <tr
                        key={item.holding_id}
                        className={DATA_TABLE_ROW_CLASS}
                        data-testid={`person-holding-row-${item.asset_code}`}
                      >
                        <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Link
                                href={detailHref}
                                className="font-semibold text-[var(--navy)] hover:text-primary hover:underline"
                              >
                                {item.display_name}
                              </Link>
                              <StatusBadge tone={classMeta.tone}>{classMeta.label}</StatusBadge>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                              <span className="font-mono font-medium text-foreground/85">
                                {item.asset_code}
                              </span>
                              <span>· {costCategoryLabel(item.cost_category_code)}</span>
                            </div>
                          </div>
                        </td>

                        <td data-label="Định danh & SL" className={DATA_TABLE_TD_CLASS}>
                          <div className="space-y-0.5 text-xs">
                            <div className="font-mono font-semibold text-foreground">
                              Số lượng: {item.assigned_quantity}
                            </div>
                            {item.sim_phone_number ? (
                              <div className="inline-flex items-center gap-1 font-mono text-primary">
                                <span>
                                  SIM: {item.sim_phone_number}
                                  {item.sim_carrier ? ` (${item.sim_carrier})` : ""}
                                </span>
                              </div>
                            ) : null}
                            {item.serial_or_imei ? (
                              <div className="font-mono text-muted">
                                S/N: {item.serial_or_imei}
                              </div>
                            ) : null}
                            {item.seat_or_sub_identifier || item.account_identifier ? (
                              <div className="font-mono text-muted">
                                Seat/TK: {item.seat_or_sub_identifier || item.account_identifier}
                              </div>
                            ) : null}
                          </div>
                        </td>

                        <td data-label="Kho đơn vị gốc" className={DATA_TABLE_TD_CLASS}>
                          <div className="text-xs">
                            <div className="font-medium text-foreground">
                              {item.branch_name || item.branch_code || "—"}
                            </div>
                            {item.warehouse_name || item.warehouse_code ? (
                              <div className="text-muted">
                                {item.warehouse_name || item.warehouse_code}
                              </div>
                            ) : null}
                          </div>
                        </td>

                        <td data-label="Ngày giao & Xác nhận" className={DATA_TABLE_TD_CLASS}>
                          <div className="space-y-1 text-xs">
                            <div className="font-mono text-muted">
                              Giao: {formatVnDate(item.assigned_at)}
                            </div>
                            {item.acknowledged_at ? (
                              <StatusBadge tone="success" dot>
                                Đã ký nhận · {formatVnDate(item.acknowledged_at)}
                              </StatusBadge>
                            ) : (
                              <StatusBadge tone="warning" dot>
                                Chờ xác nhận bàn giao
                              </StatusBadge>
                            )}
                          </div>
                        </td>

                        <td
                          data-card-actions="true"
                          className={`${DATA_TABLE_TD_CLASS} text-right`}
                        >
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {mode === "self" && !item.acknowledged_at ? (
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                loading={isAckBusy}
                                disabled={ackBusyHoldingId !== null}
                                onClick={() => void handleAcknowledge(item)}
                                data-testid={`acknowledge-holding-btn-${item.holding_id}`}
                              >
                                Xác nhận đã nhận bàn giao
                              </Button>
                            ) : null}
                            {mode === "admin" && canManage ? (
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
                                    holder_display_name: item.holder_display_name,
                                    holder_employee_code: item.holder_employee_code,
                                    assigned_quantity: item.assigned_quantity,
                                    branch_id: item.branch_id,
                                    warehouse_id: item.warehouse_id,
                                    warehouse_name: item.warehouse_name,
                                    version: item.version,
                                  })
                                }
                                data-testid={`person-holding-return-btn-${item.holding_id}`}
                              >
                                Thu hồi
                              </Button>
                            ) : null}
                            <Link
                              href={detailHref}
                              className={buttonClasses({ variant: "soft", size: "sm" })}
                            >
                              {mode === "admin" ? "Xem hồ sơ" : "Xem thẻ"}
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DataTableContainer>
          )}

          {historicalHoldings.length > 0 ? (
            <details className="rounded-xl border border-border/80 bg-surface p-3.5">
              <summary className="cursor-pointer select-none text-sm font-semibold text-[var(--navy)]">
                Lịch sử CCDC &amp; Tài sản đã hoàn trả về kho ({historicalHoldings.length})
              </summary>
              <div className="mt-3">
                <DataTableContainer>
                  <table className={DATA_TABLE_CLASS}>
                    <thead className={DATA_TABLE_HEAD_CLASS}>
                      <tr>
                        <th scope="col" className={DATA_TABLE_TH_CLASS}>
                          Tài sản / CCDC
                        </th>
                        <th scope="col" className={DATA_TABLE_TH_CLASS}>
                          Số lượng
                        </th>
                        <th scope="col" className={DATA_TABLE_TH_CLASS}>
                          Thời gian giữ
                        </th>
                        <th scope="col" className={DATA_TABLE_TH_CLASS}>
                          Tình trạng hoàn trả
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {historicalHoldings.map((hist) => {
                        const condMeta = returnConditionBadgeMeta(hist.return_condition);
                        return (
                          <tr key={hist.holding_id} className={DATA_TABLE_ROW_CLASS}>
                            <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                              {mode === "self" ? (
                                <span className="font-semibold text-[var(--navy)]">
                                  {hist.display_name}
                                </span>
                              ) : (
                                <Link
                                  href={`/assets/${encodeURIComponent(hist.asset_id || hist.asset_code)}`}
                                  className="font-semibold text-[var(--navy)] hover:text-primary hover:underline"
                                >
                                  {hist.display_name}
                                </Link>
                              )}
                              <div className="font-mono text-xs text-muted">{hist.asset_code}</div>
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
                              <StatusBadge tone={condMeta.tone}>{condMeta.label}</StatusBadge>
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
        </div>
      </Card>
      <AssetReturnDialog
        target={returnTarget}
        onClose={() => setReturnTarget(null)}
        onCompleted={() => {
          setInternalTick((t) => t + 1);
          onMutated?.();
        }}
      />
    </div>
  );
}
