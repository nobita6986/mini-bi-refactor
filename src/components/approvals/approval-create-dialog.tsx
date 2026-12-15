"use client";

import { useMemo, useRef, useState } from "react";
import { Paperclip, Plus, Send, Trash2 } from "lucide-react";

import type {
  ApprovalRequestRecord,
  ApprovalSettlementMode,
  ApprovalTemplate,
} from "@/lib/approvals/contract";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  computeProcurementItemsTotal,
  formatApprovalAmountVnd,
  type ProcurementLineItem,
} from "./approval-hub-ui-model";
import styles from "./approval-hub.module.css";

function newUuidKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const hex = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, "0");
  return `${hex().slice(0, 8)}-${hex().slice(0, 4)}-4${hex().slice(0, 3)}-a${hex().slice(0, 3)}-${hex()}${hex().slice(0, 4)}`;
}

function initialItemsFromRequest(req: ApprovalRequestRecord | null): ProcurementLineItem[] {
  const raw = req?.form_data?.items;
  if (Array.isArray(raw) && raw.length > 0) {
    const mapped = raw
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        title: typeof r.title === "string" ? r.title : "",
        qty: typeof r.qty === "number" && Number.isFinite(r.qty) ? r.qty : 1,
        unit_price_vnd:
          typeof r.unit_price_vnd === "number" && Number.isFinite(r.unit_price_vnd)
            ? r.unit_price_vnd
            : 0,
      }));
    if (mapped.length > 0) return mapped;
  }
  return [{ title: "", qty: 1, unit_price_vnd: 0 }];
}

export function ApprovalCreateDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: readonly ApprovalTemplate[];
  editingRequest?: ApprovalRequestRecord | null;
  onCompleted: (createdOrSubmittedId: string) => void;
}) {
  if (!props.open) return null;
  return (
    <ApprovalCreateDialogInner
      key={props.editingRequest?.request_id ?? "new"}
      {...props}
    />
  );
}

function ApprovalCreateDialogInner({
  open,
  onOpenChange,
  templates,
  editingRequest = null,
  onCompleted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: readonly ApprovalTemplate[];
  editingRequest?: ApprovalRequestRecord | null;
  onCompleted: (createdOrSubmittedId: string) => void;
}) {
  const notify = useNotify();
  const isEditing = editingRequest !== null;

  const creatableTemplates = useMemo(() => {
    const filtered = templates.filter(
      (t) => t.is_active && t.template_code !== "WORKER_DISPUTE",
    );
    return filtered.length > 0 ? filtered : templates;
  }, [templates]);

  const [templateCode, setTemplateCode] = useState<string>(
    editingRequest?.template_code ??
      creatableTemplates[0]?.template_code ??
      "PROCUREMENT_EXPENSE",
  );
  const [title, setTitle] = useState<string>(editingRequest?.title ?? "");
  const [summary, setSummary] = useState<string>(editingRequest?.summary ?? "");
  const [projectId, setProjectId] = useState<string>(editingRequest?.project_id ?? "");
  const [settlementMode, setSettlementMode] = useState<ApprovalSettlementMode>(
    editingRequest?.settlement_mode === "NONE" ? "NONE" : "RECEIPT_SETTLEMENT",
  );
  const [lineItems, setLineItems] = useState<ProcurementLineItem[]>(() =>
    initialItemsFromRequest(editingRequest),
  );
  const [manualAmount, setManualAmount] = useState<string>(
    editingRequest?.amount_vnd && Number(editingRequest.amount_vnd) > 0
      ? String(Math.round(Number(editingRequest.amount_vnd)))
      : "",
  );
  const [advanceReason, setAdvanceReason] = useState<string>(
    typeof editingRequest?.form_data?.reason === "string"
      ? editingRequest.form_data.reason
      : "",
  );
  const [queuedFiles, setQueuedFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const idemKeyRef = useRef<string | null>(null);

  const isProcurement = templateCode === "PROCUREMENT_EXPENSE";
  const procurementTotal = useMemo(
    () => computeProcurementItemsTotal(lineItems),
    [lineItems],
  );
  const effectiveAmount = isProcurement
    ? procurementTotal
    : Number.isFinite(Number(manualAmount)) && Number(manualAmount) >= 0
      ? Math.round(Number(manualAmount))
      : 0;

  const selectedTemplate = creatableTemplates.find(
    (t) => t.template_code === templateCode,
  );

  const handleSaveOrSubmit = async (submitNow: boolean) => {
    if (busy) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setErrorMsg("Vui lòng nhập tiêu đề đề xuất.");
      return;
    }
    if (isProcurement && lineItems.every((r) => !r.title.trim())) {
      setErrorMsg("Vui lòng nhập ít nhất 1 hạng mục mua sắm/chi tiêu.");
      return;
    }
    if (selectedTemplate?.is_spending_flow && effectiveAmount <= 0) {
      setErrorMsg("Vui lòng nhập số tiền đề xuất lớn hơn 0 VNĐ.");
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    const idempotencyKey = idemKeyRef.current ?? newUuidKey();
    idemKeyRef.current = idempotencyKey;

    try {
      const formData: Record<string, unknown> = isProcurement
        ? {
            items: lineItems
              .filter((r) => r.title.trim().length > 0)
              .map((r) => ({
                title: r.title.trim(),
                qty: Number.isFinite(r.qty) && r.qty > 0 ? r.qty : 1,
                unit_price_vnd:
                  Number.isFinite(r.unit_price_vnd) && r.unit_price_vnd >= 0
                    ? Math.round(r.unit_price_vnd)
                    : 0,
              })),
            settlement_mode: settlementMode,
          }
        : {
            reason: advanceReason.trim() || summary.trim(),
            settlement_mode: "NONE",
          };

      const saveEndpoint = isEditing
        ? `/api/approvals/requests/${encodeURIComponent(editingRequest.request_id)}`
        : "/api/approvals/requests";
      const saveMethod = isEditing ? "PATCH" : "POST";
      const saveBody = isEditing
        ? {
            expected_version: editingRequest.version,
            title: cleanTitle,
            summary: summary.trim() || null,
            project_id: projectId.trim() || null,
            amount_vnd: effectiveAmount,
            settlement_mode: isProcurement ? settlementMode : "NONE",
            form_data: formData,
            idempotency_key: idempotencyKey,
          }
        : {
            template_code: templateCode,
            title: cleanTitle,
            summary: summary.trim() || null,
            project_id: projectId.trim() || null,
            amount_vnd: effectiveAmount,
            settlement_mode: isProcurement ? settlementMode : "NONE",
            form_data: formData,
            idempotency_key: idempotencyKey,
          };

      const saveRes = await fetch(saveEndpoint, {
        method: saveMethod,
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(saveBody),
      });
      const saveJson = (await saveRes.json().catch(() => null)) as {
        ok?: boolean;
        data?: { request?: ApprovalRequestRecord } | ApprovalRequestRecord;
        message?: string;
      } | null;

      const savedRequest =
        saveJson?.data && "request" in saveJson.data && saveJson.data.request
          ? saveJson.data.request
          : (saveJson?.data as ApprovalRequestRecord | undefined);

      if (!saveRes.ok || !saveJson?.ok || !savedRequest?.request_id) {
        setErrorMsg(
          saveJson?.message ?? "Không thể lưu đề xuất. Vui lòng kiểm tra dữ liệu.",
        );
        return;
      }

      // Upload queued files best-effort / sequentially before submit
      for (const file of queuedFiles) {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("attachment_kind", isProcurement ? "QUOTATION" : "SUPPORTING_DOC");
        const upRes = await fetch(
          `/api/approvals/requests/${encodeURIComponent(savedRequest.request_id)}/attachments`,
          { method: "POST", credentials: "same-origin", body: fd },
        );
        if (!upRes.ok) {
          const upJson = (await upRes.json().catch(() => null)) as { message?: string } | null;
          setErrorMsg(
            upJson?.message ??
              `Đã lưu nháp ${savedRequest.request_code} nhưng tải tệp "${file.name}" thất bại.`,
          );
          return;
        }
      }

      if (submitNow) {
        const submitRes = await fetch(
          `/api/approvals/requests/${encodeURIComponent(savedRequest.request_id)}/submit`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "content-type": "application/json",
              accept: "application/json",
            },
            body: JSON.stringify({
              expected_version: savedRequest.version,
              idempotency_key: newUuidKey(),
            }),
          },
        );
        const submitJson = (await submitRes.json().catch(() => null)) as {
          ok?: boolean;
          message?: string;
        } | null;
        if (!submitRes.ok || !submitJson?.ok) {
          setErrorMsg(
            submitJson?.message ??
              `Đã lưu nháp ${savedRequest.request_code} nhưng chưa gửi duyệt được.`,
          );
          return;
        }
      }

      notify.success({
        title: submitNow
          ? `Đã gửi duyệt ${savedRequest.request_code}`
          : `Đã lưu nháp ${savedRequest.request_code}`,
      });
      onOpenChange(false);
      onCompleted(savedRequest.request_id);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi gửi đề xuất. Bạn có thể thử lại an toàn.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      closeDisabled={busy}
      dataTestId="approval-create-dialog"
      contentClassName="sm:w-[min(46rem,calc(100vw-2rem))]"
      title={
        isEditing
          ? `Chỉnh sửa & Gửi lại · ${editingRequest.request_code}`
          : "Tạo đề xuất phê duyệt mới"
      }
      description={
        selectedTemplate?.description ??
        "Điền thông tin đề xuất và chứng từ đính kèm để hệ thống định tuyến tự động qua BoD và Kế toán."
      }
    >
      <div className={styles.drawerBody}>
        {!isEditing ? (
          <div className={styles.filterField}>
            <label htmlFor="approval-create-template" className={styles.filterLabel}>
              Loại đề xuất
            </label>
            <select
              id="approval-create-template"
              data-testid="approval-create-template-select"
              className={styles.filterControl}
              value={templateCode}
              disabled={busy}
              onChange={(event) => {
                setTemplateCode(event.target.value);
                setErrorMsg(null);
              }}
            >
              {creatableTemplates.map((tpl) => (
                <option key={tpl.template_code} value={tpl.template_code}>
                  {tpl.name} ({tpl.template_code})
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <div className={styles.filterField}>
          <label htmlFor="approval-create-title" className={styles.filterLabel}>
            Tiêu đề đề xuất *
          </label>
          <input
            id="approval-create-title"
            data-testid="approval-create-title-input"
            type="text"
            className={styles.filterControl}
            placeholder={
              isProcurement
                ? "VD: Mua 2 máy in văn phòng dự án Alpha"
                : "VD: Đề nghị ứng lương tháng 12"
            }
            value={title}
            disabled={busy}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className={styles.filterField}>
            <label htmlFor="approval-create-project" className={styles.filterLabel}>
              Mã dự án (tùy chọn)
            </label>
            <input
              id="approval-create-project"
              type="text"
              className={styles.filterControl}
              placeholder="VD: PRJ_ALPHA"
              value={projectId}
              disabled={busy}
              onChange={(event) => setProjectId(event.target.value)}
            />
          </div>

          {isProcurement ? (
            <div className={styles.filterField}>
              <label htmlFor="approval-create-settlement" className={styles.filterLabel}>
                Chế độ hoàn ứng chứng từ
              </label>
              <select
                id="approval-create-settlement"
                className={styles.filterControl}
                value={settlementMode}
                disabled={busy}
                onChange={(event) =>
                  setSettlementMode(event.target.value as ApprovalSettlementMode)
                }
              >
                <option value="RECEIPT_SETTLEMENT">
                  Có hoàn hóa đơn / chứng từ gốc sau chi
                </option>
                <option value="NONE">Không cần hoàn hóa đơn sau chi</option>
              </select>
            </div>
          ) : (
            <div className={styles.filterField}>
              <label htmlFor="approval-create-amount" className={styles.filterLabel}>
                Số tiền đề xuất (VNĐ) *
              </label>
              <input
                id="approval-create-amount"
                data-testid="approval-create-amount-input"
                type="number"
                min={0}
                step={1000}
                className={styles.filterControl}
                placeholder="VD: 3000000"
                value={manualAmount}
                disabled={busy}
                onChange={(event) => setManualAmount(event.target.value)}
              />
            </div>
          )}
        </div>

        {isProcurement ? (
          <div className="space-y-2 rounded-xl border border-border bg-surface-muted p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--navy)]">
                Bảng hạng mục mua sắm / chi tiêu
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                data-testid="approval-create-add-item-btn"
                onClick={() =>
                  setLineItems((prev) => [
                    ...prev,
                    { title: "", qty: 1, unit_price_vnd: 0 },
                  ])
                }
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Thêm dòng</span>
              </Button>
            </div>

            <div className="space-y-2">
              {lineItems.map((row, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_5.5rem_8.5rem_auto]"
                >
                  <input
                    type="text"
                    placeholder={`Hạng mục #${idx + 1}`}
                    aria-label={`Tên hạng mục ${idx + 1}`}
                    className={styles.filterControl}
                    value={row.title}
                    disabled={busy}
                    onChange={(event) =>
                      setLineItems((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, title: event.target.value } : item,
                        ),
                      )
                    }
                  />
                  <input
                    type="number"
                    min={1}
                    placeholder="SL"
                    aria-label={`Số lượng ${idx + 1}`}
                    className={styles.filterControl}
                    value={row.qty}
                    disabled={busy}
                    onChange={(event) =>
                      setLineItems((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? { ...item, qty: Math.max(1, Number(event.target.value) || 1) }
                            : item,
                        ),
                      )
                    }
                  />
                  <input
                    type="number"
                    min={0}
                    step={1000}
                    placeholder="Đơn giá"
                    aria-label={`Đơn giá ${idx + 1}`}
                    className={styles.filterControl}
                    value={row.unit_price_vnd || ""}
                    disabled={busy}
                    onChange={(event) =>
                      setLineItems((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? {
                                ...item,
                                unit_price_vnd: Math.max(0, Number(event.target.value) || 0),
                              }
                            : item,
                        ),
                      )
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={busy || lineItems.length <= 1}
                    aria-label={`Xóa dòng ${idx + 1}`}
                    onClick={() =>
                      setLineItems((prev) => prev.filter((_, i) => i !== idx))
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between border-t border-border pt-2 text-sm">
              <span className="text-muted">Tổng cộng dự toán:</span>
              <span
                data-testid="approval-create-total-amount"
                className="font-bold text-[var(--navy)] tabular-nums"
              >
                {formatApprovalAmountVnd(procurementTotal) ?? "0\u00A0₫"}
              </span>
            </div>
          </div>
        ) : (
          <div className={styles.filterField}>
            <label htmlFor="approval-create-reason" className={styles.filterLabel}>
              Lý do ứng lương
            </label>
            <input
              id="approval-create-reason"
              type="text"
              className={styles.filterControl}
              placeholder="Nêu rõ lý do để Kế toán và BoD đối chiếu nhanh"
              value={advanceReason}
              disabled={busy}
              onChange={(event) => setAdvanceReason(event.target.value)}
            />
          </div>
        )}

        <div className={styles.filterField}>
          <label htmlFor="approval-create-summary" className={styles.filterLabel}>
            Diễn giải chi tiết
          </label>
          <textarea
            id="approval-create-summary"
            className={styles.quickActionTextarea}
            placeholder="Mô tả mục đích, thời hạn thanh toán hoặc thông tin nhận chuyển khoản..."
            value={summary}
            disabled={busy}
            onChange={(event) => setSummary(event.target.value)}
          />
        </div>

        <div className={styles.filterField}>
          <label htmlFor="approval-create-files" className={styles.filterLabel}>
            Đính kèm báo giá / chứng từ (PDF, JPG, PNG, WebP · tối đa 15MB)
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full border border-border bg-surface px-3.5 text-xs font-medium text-[var(--navy)] hover:border-primary">
              <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Chọn tệp đính kèm</span>
              <input
                id="approval-create-files"
                type="file"
                multiple
                accept="application/pdf,image/jpeg,image/png,image/webp"
                className="sr-only"
                disabled={busy}
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  if (files.length > 0) {
                    setQueuedFiles((prev) => [...prev, ...files]);
                  }
                  event.target.value = "";
                }}
              />
            </label>
            {queuedFiles.map((file, idx) => (
              <span
                key={`${file.name}-${idx}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-muted px-2.5 py-1 text-xs"
              >
                <span className="max-w-44 truncate">{file.name}</span>
                <button
                  type="button"
                  aria-label={`Bỏ tệp ${file.name}`}
                  className="text-muted hover:text-foreground"
                  onClick={() =>
                    setQueuedFiles((prev) => prev.filter((_, i) => i !== idx))
                  }
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>

        {errorMsg ? (
          <StatusBanner tone="error" role="alert">
            <p className="text-xs">{errorMsg}</p>
          </StatusBanner>
        ) : null}

        <div className={styles.drawerFooterActions}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={busy}
            data-testid="approval-create-save-draft-btn"
            onClick={() => void handleSaveOrSubmit(false)}
          >
            Lưu nháp
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={busy}
            data-testid="approval-create-submit-btn"
            onClick={() => void handleSaveOrSubmit(true)}
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isEditing ? "Cập nhật & Gửi lại" : "Gửi phê duyệt"}</span>
          </Button>
        </div>
      </div>
    </FormDialog>
  );
}
