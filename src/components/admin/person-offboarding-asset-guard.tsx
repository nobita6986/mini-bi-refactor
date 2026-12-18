"use client";

import Link from "next/link";

import {
  OFFBOARDING_ASSET_OVERRIDE_MIN_LENGTH,
  type AssetHoldingItem,
} from "@/components/assets/assets-ui-model";
import { StatusBadge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";

export type PersonOffboardingAssetGuardProps = {
  holdings: ReadonlyArray<AssetHoldingItem>;
  fallbackUnreturnedCount?: number;
  loading?: boolean;
  disabled?: boolean;
  overrideConfirmed: boolean;
  overrideReason: string;
  onOverrideConfirmedChange: (checked: boolean) => void;
  onOverrideReasonChange: (value: string) => void;
};

export function extractUnreturnedAssetsConflict(
  status: number,
  payload: unknown,
): { matched: boolean; unreturnedCount: number; message: string | null } {
  if (status !== 409 || typeof payload !== "object" || payload === null) {
    return { matched: false, unreturnedCount: 0, message: null };
  }
  const rec = payload as Record<string, unknown>;
  const errObj =
    typeof rec.error === "object" && rec.error !== null
      ? (rec.error as Record<string, unknown>)
      : null;
  const code =
    typeof rec.code === "string"
      ? rec.code
      : typeof errObj?.code === "string"
        ? errObj.code
        : null;
  if (code !== "PERSON_HAS_UNRETURNED_ASSETS") {
    return { matched: false, unreturnedCount: 0, message: null };
  }
  const rawCount =
    typeof rec.unreturned_count === "number"
      ? rec.unreturned_count
      : typeof errObj?.unreturned_count === "number"
        ? errObj.unreturned_count
        : 1;
  const msg =
    typeof rec.message === "string"
      ? rec.message
      : typeof errObj?.message === "string"
        ? errObj.message
        : null;
  return {
    matched: true,
    unreturnedCount: Math.max(1, Math.trunc(rawCount)),
    message: msg,
  };
}

export function PersonOffboardingAssetGuard({
  holdings,
  fallbackUnreturnedCount = 0,
  loading = false,
  disabled = false,
  overrideConfirmed,
  overrideReason,
  onOverrideConfirmedChange,
  onOverrideReasonChange,
}: PersonOffboardingAssetGuardProps) {
  const effectiveCount = Math.max(holdings.length, fallbackUnreturnedCount);

  if (loading && effectiveCount === 0) {
    return (
      <div
        className="rounded-xl border border-amber-300 bg-amber-50/70 p-3 text-xs text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-200"
        role="status"
      >
        Đang kiểm tra danh sách CCDC, thiết bị, SIM &amp; tài khoản nhân sự đang giữ…
      </div>
    );
  }

  if (effectiveCount <= 0) {
    return null;
  }

  return (
    <div
      role="alert"
      data-testid="person-offboarding-asset-red-guard"
      className="space-y-3 rounded-xl border-2 border-red-500/80 bg-red-50/85 p-3.5 text-sm text-red-950 dark:border-red-500/70 dark:bg-red-950/35 dark:text-red-100"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold text-red-800 dark:text-red-200">
          Chốt chặn Offboarding: Còn {effectiveCount} CCDC / tài sản chưa thu hồi về Kho!
        </div>
        <StatusBadge tone="danger">Chưa hoàn trả ({effectiveCount})</StatusBadge>
      </div>

      <p className="text-xs text-red-900/90 dark:text-red-200/90">
        Nhân sự này vẫn đang giữ tài sản của công ty. Vui lòng bấm{" "}
        <strong>Thu hồi về Kho</strong> trên từng hạng mục trước khi ngừng làm việc / khóa tài
        khoản, hoặc xác nhận ngoại lệ có lý do kiểm toán bên dưới.
      </p>

      {holdings.length > 0 ? (
        <ul
          className="space-y-2"
          data-testid="person-offboarding-unreturned-list"
        >
          {holdings.map((item) => {
            const detailHref = `/assets/${encodeURIComponent(item.asset_id || item.asset_code)}`;
            const identifierParts: string[] = [`SL: ${item.assigned_quantity}`];
            if (item.sim_phone_number) {
              identifierParts.push(
                `SIM: ${item.sim_phone_number}${item.sim_carrier ? ` (${item.sim_carrier})` : ""}`,
              );
            }
            if (item.serial_or_imei) {
              identifierParts.push(`S/N: ${item.serial_or_imei}`);
            }
            if (item.seat_or_sub_identifier || item.account_identifier) {
              identifierParts.push(
                `Seat/TK: ${item.seat_or_sub_identifier || item.account_identifier}`,
              );
            }
            const warehouseLabel = [
              item.branch_name || item.branch_code,
              item.warehouse_name || item.warehouse_code,
            ]
              .filter(Boolean)
              .join(" · ");

            return (
              <li
                key={item.holding_id}
                data-testid={`offboarding-holding-${item.asset_code}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-300/80 bg-white/90 px-3 py-2 text-xs text-slate-900 dark:border-red-800/70 dark:bg-slate-900/80 dark:text-slate-100"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="font-semibold">
                    <span className="font-mono text-red-700 dark:text-red-300">
                      {item.asset_code}
                    </span>{" "}
                    — {item.display_name}
                  </div>
                  <div className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                    {identifierParts.join(" · ")}
                    {warehouseLabel ? ` · Kho: ${warehouseLabel}` : ""}
                  </div>
                </div>

                <Link
                  href={detailHref}
                  className={buttonClasses({ variant: "secondary", size: "sm" })}
                  data-testid={`offboarding-return-link-${item.asset_code}`}
                >
                  Thu hồi về Kho →
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}

      <div className="space-y-2.5 border-t border-red-300/70 pt-2.5 dark:border-red-800/70">
        <label
          htmlFor="offboarding-asset-override-checkbox"
          className="flex cursor-pointer items-start gap-2 text-xs font-semibold text-red-900 dark:text-red-100"
        >
          <input
            id="offboarding-asset-override-checkbox"
            data-testid="offboarding-asset-override-checkbox"
            type="checkbox"
            disabled={disabled}
            checked={overrideConfirmed}
            onChange={(e) => onOverrideConfirmedChange(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-red-400 text-red-600 focus:ring-red-500"
          />
          <span>
            Xác nhận ngoại lệ: Vẫn vô hiệu hóa / khóa đăng nhập dù chưa thu hồi hết CCDC &amp; tài
            sản (ghi nhật ký kiểm toán bắt buộc)
          </span>
        </label>

        {overrideConfirmed ? (
          <div>
            <label
              htmlFor="offboarding-asset-override-reason"
              className="mb-1 block text-xs font-semibold text-red-900 dark:text-red-100"
            >
              Lý do ngoại lệ chưa thu hồi tài sản (tối thiểu{" "}
              {OFFBOARDING_ASSET_OVERRIDE_MIN_LENGTH} ký tự){" "}
              <span className="text-red-600">*</span>
            </label>
            <input
              id="offboarding-asset-override-reason"
              data-testid="offboarding-asset-override-reason"
              type="text"
              maxLength={400}
              disabled={disabled}
              value={overrideReason}
              onChange={(e) => onOverrideReasonChange(e.target.value)}
              placeholder="VD: Hẹn bàn giao laptop & SIM tại chi nhánh vào sáng thứ Hai…"
              className="h-10 w-full rounded-lg border border-red-400 bg-white px-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-red-600 focus:outline-none focus:ring-2 focus:ring-red-500/30 disabled:opacity-60 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
