"use client";

import { useId, useRef } from "react";
import { Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";

export function BrandingRevisionDeleteButton({
  revision,
  disabled,
  loading,
  historyHeadingId,
  onDelete,
}: {
  revision: { revisionNumber: number; brandName: string };
  disabled: boolean;
  loading: boolean;
  historyHeadingId: string;
  onDelete: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  return (
    <>
      <Button
        type="button"
        variant="danger-outline"
        className="min-h-11"
        disabled={disabled}
        loading={loading}
        aria-label={`Xóa phiên bản #${revision.revisionNumber}`}
        onClick={() => dialogRef.current?.showModal()}
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        {loading ? "Đang xóa..." : "Xóa"}
      </Button>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-border bg-surface p-5 text-foreground shadow-[var(--shadow-dialog)] backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-[var(--backdrop)]"
        onClose={(event) => {
          const dialog = event.currentTarget;
          const confirmed = dialog.returnValue === "delete";
          dialog.returnValue = "";
          if (confirmed && !disabled) {
            document.getElementById(historyHeadingId)?.focus();
            onDelete();
          }
        }}
      >
        <h1 id={titleId} className="text-lg font-semibold">
          Xóa phiên bản #{revision.revisionNumber}?
        </h1>
        <p id={descriptionId} className="mt-2 text-sm text-muted">
          Phiên bản “{revision.brandName}” sẽ bị xóa khỏi lịch sử và không thể khôi phục.
        </p>
        <form method="dialog" className="mt-5 flex flex-wrap justify-end gap-2">
          <Button type="submit" value="cancel" variant="outline">
            Hủy
          </Button>
          <Button type="submit" value="delete" variant="danger">
            Xóa phiên bản
          </Button>
        </form>
      </dialog>
    </>
  );
}
