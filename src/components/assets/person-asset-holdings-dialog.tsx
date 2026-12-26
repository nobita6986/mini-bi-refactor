"use client";

import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";

import { PersonAssetHoldingsCard } from "./person-asset-holdings-card";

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
  const subtitleParts = [
    target?.employeeCode ? `Mã NV: ${target.employeeCode}` : null,
    target?.phone ? `SĐT: ${target.phone}` : null,
  ].filter(Boolean);

  return (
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
          ? `${subtitleParts.join(" · ")} · Danh sách toàn bộ tài sản / CCDC / bản quyền nhân sự này đang quản lý.`
          : "Danh sách toàn bộ tài sản / CCDC / bản quyền nhân sự này đang quản lý."
      }
      contentClassName="sm:max-w-4xl"
      dataTestId="person-asset-holdings-quick-dialog"
    >
      <div className="space-y-4">
        {target ? (
          <PersonAssetHoldingsCard
            key={target.personId}
            mode="admin"
            personId={target.personId}
            canManage={canManage}
            hideOpenAssetsLink
            onMutated={onMutated}
          />
        ) : null}

        <div className="flex justify-end border-t border-border pt-3">
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            Đóng
          </Button>
        </div>
      </div>
    </FormDialog>
  );
}
