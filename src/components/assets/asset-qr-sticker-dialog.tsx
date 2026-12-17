"use client";

import { Printer, QrCode } from "lucide-react";
import { useMemo } from "react";

import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import { cn } from "@/lib/utils";

import styles from "./assets.module.css";
import { buildAssetQrStickerModel, type AssetListItem } from "./assets-ui-model";

export type AssetQrStickerDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  asset: Pick<
    AssetListItem,
    | "asset_code"
    | "display_name"
    | "branch_name"
    | "branch_code"
    | "warehouse_code"
    | "serial_or_imei"
    | "sim_phone_number"
  >;
  originOverride?: string;
};

export function AssetQrStickerDialog({
  open,
  onOpenChange,
  asset,
  originOverride,
}: AssetQrStickerDialogProps) {
  const branding = useOrgBranding();
  const origin =
    originOverride ??
    (typeof window !== "undefined" && window.location ? window.location.origin : "");

  const sticker = useMemo(
    () =>
      buildAssetQrStickerModel(asset, {
        origin,
        branding,
      }),
    [asset, branding, origin],
  );

  const handlePrint = () => {
    if (typeof window !== "undefined" && typeof window.print === "function") {
      window.print();
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`In tem QR định danh · ${sticker.assetCode}`}
      description="Dán tem lên thiết bị / CCDC để nhân sự quét camera điện thoại mở trực tiếp hồ sơ tài sản và xác nhận kiểm kê nhanh."
      dataTestId="asset-qr-sticker-dialog"
      contentClassName="sm:w-[min(32rem,calc(100vw-2rem))]"
    >
      <div className="space-y-4">
        <div
          className={styles.qrStickerCard}
          data-testid="asset-qr-sticker-preview"
        >
          <div className="flex items-start gap-4">
            <div className="shrink-0 rounded-lg border border-slate-200 bg-white p-1.5">
              <svg
                viewBox={`0 0 ${sticker.qrViewBoxSize} ${sticker.qrViewBoxSize}`}
                width={132}
                height={132}
                role="img"
                aria-label={`Mã QR tài sản ${sticker.assetCode}`}
                shapeRendering="crispEdges"
                data-testid="asset-qr-svg"
              >
                <rect
                  x={0}
                  y={0}
                  width={sticker.qrViewBoxSize}
                  height={sticker.qrViewBoxSize}
                  fill="#ffffff"
                />
                <path d={sticker.qrSvgPath} fill="#0f172a" />
              </svg>
            </div>

            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <QrCode className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{sticker.brandLabel}</span>
              </div>
              <div
                className="font-mono text-lg font-bold tracking-tight text-slate-950"
                data-testid="asset-qr-code-text"
              >
                {sticker.assetCode}
              </div>
              <div className="line-clamp-2 text-sm font-semibold text-slate-900">
                {sticker.displayName}
              </div>
              <div className="text-xs font-medium text-slate-700">
                Đơn vị: <span className="font-semibold">{sticker.branchLabel}</span>
                {sticker.warehouseCode ? ` · ${sticker.warehouseCode}` : ""}
              </div>
              {sticker.identifierLine ? (
                <div className="font-mono text-xs text-slate-600">
                  {sticker.identifierLine}
                </div>
              ) : null}
              <div className="break-all pt-1 font-mono text-[10px] text-slate-500">
                {sticker.scanUrl}
              </div>
            </div>
          </div>
        </div>

        <div
          className={cn(
            "flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3",
            styles.qrPrintHidden,
          )}
        >
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
          >
            Đóng
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={handlePrint}
            data-testid="asset-qr-print-btn"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            In tem QR
          </Button>
        </div>
      </div>
    </FormDialog>
  );
}
