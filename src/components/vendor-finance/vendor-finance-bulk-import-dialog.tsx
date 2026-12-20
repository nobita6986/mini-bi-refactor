"use client";

import { useId, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  RefreshCw,
  ShieldCheck,
  Upload,
} from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CatalogFilterCombobox } from "@/components/ui/catalog-filter-combobox";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import {
  type BulkImportDateOrder,
  type BulkImportRowOverride,
  type ParsedBulkImportWorkbook,
  matchBulkImportRowsAgainstContext,
  parseVendorFinanceBulkWorkbook,
} from "@/lib/vendor-finance/bulk-import-xlsx";
import {
  buildEntriesBatchPreviewUrl,
  buildEntriesBatchRecordUrl,
  buildEntriesBatchTemplateUrl,
  buildPreviewEntriesBatchRequest,
  buildRecordEntriesBatchRequest,
  classifyVendorFinanceError,
  CONTRACT_TYPE_LABELS_VI,
  createClientIdempotencyKey,
  ENTRY_TYPE_LABELS_VI,
  formatSignedVndDelta,
  formatTaxRateBpsPercent,
  formatVietnamDateLabel,
  formatVndMinor,
  parseEntriesBatchPreviewEnvelope,
  parseEntriesBatchRecordEnvelope,
} from "@/lib/vendor-finance/ui-model";
import type {
  VendorFinanceActorContextOptionsResponse,
  VendorFinanceBatchEntryInputItem,
  VendorFinanceBatchPreviewResponse,
  VendorFinanceBatchPreviewRow,
  VendorFinanceBatchRecordResponse,
  VendorFinancePartnerKind,
} from "@/lib/vendor-finance/vendor-finance-contract";

type Props = {
  open: boolean;
  onOpenChange: (nextOpen: boolean) => void;
  contextData: VendorFinanceActorContextOptionsResponse | null;
  onImported: () => void;
};

export function VendorFinanceBulkImportDialog({
  open,
  onOpenChange,
  contextData,
  onImported,
}: Props) {
  const notify = useNotify();
  const descId = useId();
  const projectSelectId = useId();
  const periodSelectId = useId();
  const dateOrderSelectId = useId();
  const batchReasonInputId = useId();
  const fileInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [downloadingTemplate, setDownloadingTemplate] = useState(false);
  const [parsingFile, setParsingFile] = useState(false);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [selectedFileBuffer, setSelectedFileBuffer] = useState<ArrayBuffer | null>(null);
  const [dateOrder, setDateOrder] = useState<BulkImportDateOrder>("DMY");
  const [parsedWorkbook, setParsedWorkbook] = useState<ParsedBulkImportWorkbook | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);

  const [defaultProjectId, setDefaultProjectId] = useState("");
  const [defaultPeriodId, setDefaultPeriodId] = useState("");
  const [batchReason, setBatchReason] = useState("");
  const [rowOverrides, setRowOverrides] = useState<Record<number, BulkImportRowOverride>>({});

  const [previewLoading, setPreviewLoading] = useState(false);
  const [serverPreview, setServerPreview] = useState<VendorFinanceBatchPreviewResponse | null>(
    null,
  );
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [commitLoading, setCommitLoading] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [commitResult, setCommitResult] = useState<VendorFinanceBatchRecordResponse | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => createClientIdempotencyKey());

  const resetAllState = () => {
    setSelectedFileName(null);
    setSelectedFileBuffer(null);
    setDateOrder("DMY");
    setParsedWorkbook(null);
    setParseError(null);
    setDefaultProjectId("");
    setDefaultPeriodId("");
    setBatchReason("");
    setRowOverrides({});
    setServerPreview(null);
    setPreviewError(null);
    setCommitError(null);
    setCommitResult(null);
    setIdempotencyKey(createClientIdempotencyKey());
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const parseBuffer = async (
    buffer: ArrayBuffer,
    fileName: string,
    nextDateOrder: BulkImportDateOrder,
    shouldAutoFillMeta: boolean,
  ) => {
    setParsingFile(true);
    setParseError(null);
    setServerPreview(null);
    setPreviewError(null);
    setCommitError(null);
    setCommitResult(null);
    try {
      const parsed = await parseVendorFinanceBulkWorkbook(buffer, {
        defaultDateOrder: nextDateOrder,
      });
      setParsedWorkbook(parsed);
      if (shouldAutoFillMeta) {
        setRowOverrides({});
        setDefaultPeriodId("");
        if (contextData && (parsed.sheet_default_project_raw || parsed.sheet_default_period_raw)) {
          const matched = matchBulkImportRowsAgainstContext(parsed, contextData);
          if (parsed.sheet_default_project_raw) {
            const firstProjectId = matched.find((r) => r.resolved_project_id)?.resolved_project_id;
            if (firstProjectId) {
              setDefaultProjectId(firstProjectId);
            }
          }
          if (parsed.sheet_default_period_raw) {
            const firstOpenPeriodId = matched.find((r) => r.resolved_period_id)?.resolved_period_id;
            if (firstOpenPeriodId) {
              setDefaultPeriodId(firstOpenPeriodId);
            }
          }
        }
        const suggestedReason = parsed.sheet_default_project_raw
          ? `Nhập công nợ hàng loạt từ ${fileName} (${parsed.sheet_default_project_raw})`
          : `Nhập công nợ hàng loạt từ ${fileName}`;
        setBatchReason(suggestedReason.slice(0, 500));
      }
      setIdempotencyKey(createClientIdempotencyKey());
    } catch (error) {
      setParsedWorkbook(null);
      setParseError(
        error instanceof Error
          ? error.message
          : "Không thể đọc tệp Excel. Vui lòng kiểm tra định dạng .xlsx.",
      );
    } finally {
      setParsingFile(false);
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      setParseError("Vui lòng chọn tệp Excel định dạng .xlsx.");
      return;
    }
    const buf = await file.arrayBuffer();
    setSelectedFileName(file.name);
    setSelectedFileBuffer(buf);
    await parseBuffer(buf, file.name, dateOrder, true);
  };

  const handleDateOrderChange = async (nextOrder: BulkImportDateOrder) => {
    setDateOrder(nextOrder);
    if (selectedFileBuffer && selectedFileName) {
      await parseBuffer(selectedFileBuffer, selectedFileName, nextOrder, false);
    }
  };

  const handleDownloadTemplate = async () => {
    if (downloadingTemplate) return;
    setDownloadingTemplate(true);
    setPreviewError(null);
    try {
      const res = await fetch(buildEntriesBatchTemplateUrl(), {
        method: "GET",
        cache: "no-store",
      });
      if (!res.ok) {
        const json: unknown = await res.json().catch(() => null);
        const classified = classifyVendorFinanceError(json, res.status);
        setPreviewError(classified.message);
        return;
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href = objectUrl;
        link.download = `mau-nhap-cong-no-hang-loat-${contextData?.authorization_date ?? "template"}.xlsx`;
        link.rel = "noopener";
        document.body.appendChild(link);
        link.click();
        link.remove();
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    } catch {
      setPreviewError("Không thể tải tệp Excel mẫu. Vui lòng thử lại.");
    } finally {
      setDownloadingTemplate(false);
    }
  };

  const openPeriods = useMemo(
    () => (contextData?.periods ?? []).filter((p) => p.status === "OPEN"),
    [contextData],
  );

  const resolvedRows = useMemo(() => {
    if (!parsedWorkbook || !contextData) return [];
    return matchBulkImportRowsAgainstContext(parsedWorkbook, contextData, {
      defaultProjectId: defaultProjectId || null,
      defaultPeriodId: defaultPeriodId || null,
      overrides: rowOverrides,
    });
  }, [parsedWorkbook, contextData, defaultProjectId, defaultPeriodId, rowOverrides]);

  const readyItems = useMemo<VendorFinanceBatchEntryInputItem[]>(
    () =>
      resolvedRows
        .map((row) => row.api_item)
        .filter((item): item is VendorFinanceBatchEntryInputItem => item !== null),
    [resolvedRows],
  );

  const localInvalidCount = useMemo(
    () => resolvedRows.filter((row) => !row.ready_for_server_preview).length,
    [resolvedRows],
  );

  const serverRowByIndex = useMemo(() => {
    const map = new Map<number, VendorFinanceBatchPreviewRow>();
    if (!serverPreview) return map;
    for (const row of serverPreview.rows) {
      map.set(row.row_index, row);
    }
    return map;
  }, [serverPreview]);

  const updateRowOverride = (rowIndex: number, patch: BulkImportRowOverride) => {
    setRowOverrides((prev) => ({
      ...prev,
      [rowIndex]: {
        ...prev[rowIndex],
        ...patch,
      },
    }));
    setServerPreview(null);
    setPreviewError(null);
    setCommitError(null);
    setIdempotencyKey(createClientIdempotencyKey());
  };

  const handleRunServerPreview = async () => {
    if (previewLoading || commitLoading || readyItems.length === 0 || localInvalidCount > 0) {
      return;
    }
    const built = buildPreviewEntriesBatchRequest(readyItems);
    if (!built.ok) {
      setPreviewError(built.message);
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
    setCommitError(null);
    setServerPreview(null);
    try {
      const res = await fetch(buildEntriesBatchPreviewUrl(), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        setPreviewError(classified.message);
        return;
      }
      const parsed = parseEntriesBatchPreviewEnvelope(json);
      if (!parsed) {
        setPreviewError("Phản hồi kiểm tra lô chứng từ từ máy chủ không hợp lệ.");
        return;
      }
      setServerPreview(parsed);
      if (!parsed.can_commit) {
        setPreviewError(
          `Hệ thống phát hiện ${parsed.invalid_rows} dòng không đạt điều kiện hạch toán. Vui lòng xem chi tiết từng dòng bên dưới.`,
        );
      }
    } catch {
      setPreviewError("Không thể kết nối máy chủ để kiểm tra lô chứng từ.");
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleCommitBatch = async () => {
    if (
      commitLoading ||
      previewLoading ||
      !serverPreview?.can_commit ||
      localInvalidCount > 0 ||
      readyItems.length === 0
    ) {
      return;
    }

    const built = buildRecordEntriesBatchRequest({
      items: readyItems,
      batch_reason: batchReason,
      idempotency_key: idempotencyKey,
    });
    if (!built.ok) {
      setCommitError(built.message);
      return;
    }

    setCommitLoading(true);
    setCommitError(null);
    try {
      const res = await fetch(buildEntriesBatchRecordUrl(), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          setIdempotencyKey(createClientIdempotencyKey());
        }
        setCommitError(classified.message);
        return;
      }
      const parsed = parseEntriesBatchRecordEnvelope(json);
      if (!parsed) {
        setCommitError("Phản hồi ghi nhận lô chứng từ từ máy chủ không hợp lệ.");
        return;
      }
      setCommitResult(parsed);
      notify.success({
        title: `Đã nhập thành công ${parsed.entry_count} chứng từ`,
        description: `Tổng tăng công nợ: ${formatVndMinor(parsed.total_positive_minor)} · Bút toán ròng: ${formatSignedVndDelta(parsed.net_delta_minor)}`,
      });
      onImported();
    } catch {
      setCommitError("Lỗi mạng khi hạch toán lô chứng từ. Bạn có thể bấm thử lại (chống trùng lặp tự động).");
    } finally {
      setCommitLoading(false);
    }
  };

  const busy = downloadingTemplate || parsingFile || previewLoading || commitLoading;

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (!next) {
          setCommitResult(null);
          setCommitError(null);
        }
        onOpenChange(next);
      }}
      closeDisabled={busy}
      title="Nhập công nợ hàng loạt từ Excel"
      description="Hỗ trợ cả tệp Excel mẫu chuẩn BI và bảng kê thực tế theo dự án (VD, Loại hợp đồng, Loại bút toán, Số tiền nguyên dương, Ngày thực hiện giao dịch, Kỳ công nợ, Lý do). Toàn bộ lô chỉ được ghi khi 100% dòng hợp lệ (All-or-Nothing)."
      descriptionId={descId}
      contentClassName="sm:max-w-5xl max-h-[90dvh] overflow-y-auto"
      dataTestId="vfin-bulk-import-dialog"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-surface-subtle px-3.5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={downloadingTemplate}
              disabled={busy}
              data-testid="vfin-bulk-download-template-btn"
              onClick={() => void handleDownloadTemplate()}
            >
              <Download className="h-4 w-4" aria-hidden />
              Tải tệp Excel mẫu (.xlsx)
            </Button>

            <label
              htmlFor={fileInputId}
              className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs sm:text-sm font-medium text-foreground shadow-xs hover:bg-surface-subtle focus-within:ring-2 focus-within:ring-ring/40"
            >
              <Upload className="h-4 w-4" aria-hidden />
              <span>{selectedFileName ? `Đổi tệp (${selectedFileName})` : "Chọn tệp .xlsx để nhập"}</span>
              <input
                ref={fileInputRef}
                id={fileInputId}
                type="file"
                accept=".xlsx"
                disabled={busy}
                data-testid="vfin-bulk-file-input"
                className="sr-only"
                onChange={(e) => void handleFileChange(e)}
              />
            </label>
          </div>

          {parsedWorkbook ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={resetAllState}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
              Chọn tệp khác
            </Button>
          ) : null}
        </div>

        {!contextData ? (
          <Alert tone="info" title="Đang tải danh mục dự án & đối tác">
            <p>Vui lòng chờ hệ thống tải xong danh mục dự án và nhà cung cấp để đối chiếu tự động.</p>
          </Alert>
        ) : null}

        {parseError ? (
          <Alert tone="error" role="alert" title="Không thể phân tích tệp Excel">
            <p>{parseError}</p>
          </Alert>
        ) : null}

        {commitResult ? (
          <div
            role="status"
            data-testid="vfin-bulk-commit-success"
            className="rounded-md border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100"
          >
            <p className="font-medium">
              {`Hạch toán thành công ${commitResult.entry_count} chứng từ${commitResult.replayed ? " (tái phát idempotent)" : ""}`}
            </p>
            <div className="mt-2 space-y-2 text-xs sm:text-sm">
              <p>
                Mã lô: <code>{commitResult.batch_id}</code> · Tổng ghi tăng:{" "}
                <strong className="font-mono">{formatVndMinor(commitResult.total_positive_minor)}</strong>{" "}
                · Biến động ròng:{" "}
                <strong className="font-mono">{formatSignedVndDelta(commitResult.net_delta_minor)}</strong>
              </p>
              <div className="max-h-48 overflow-y-auto rounded-lg border border-emerald-500/30 bg-surface p-2 text-foreground">
                <ul className="space-y-1 font-mono text-xs">
                  {commitResult.entries.map((entry) => (
                    <li key={entry.entry_id} className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <strong>{entry.document_no}</strong> — {entry.vendor_display_name_snapshot} (
                        {entry.project_display_name_snapshot})
                      </span>
                      <span>
                        {formatSignedVndDelta(entry.balance_delta_minor)} (Dư cuối:{" "}
                        {formatVndMinor(entry.balance_after_minor)})
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        ) : null}

        {parsedWorkbook && contextData && !commitResult ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-1">
                <label
                  htmlFor={periodSelectId}
                  className="block text-xs font-semibold text-foreground"
                >
                  Kỳ công nợ mặc định * (áp cho dòng chưa ghi cột Kỳ công nợ)
                </label>
                <select
                  id={periodSelectId}
                  data-testid="vfin-bulk-default-period-select"
                  value={defaultPeriodId}
                  disabled={busy}
                  onChange={(e) => {
                    setDefaultPeriodId(e.target.value);
                    setServerPreview(null);
                    setPreviewError(null);
                    setCommitError(null);
                    setIdempotencyKey(createClientIdempotencyKey());
                  }}
                  className="min-h-9 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs sm:text-sm text-foreground"
                >
                  <option value="">— Chọn kỳ công nợ —</option>
                  {openPeriods.map((period) => (
                    <option key={period.period_id} value={period.period_id}>
                      {period.label} ({formatVietnamDateLabel(period.start_date)} –{" "}
                      {formatVietnamDateLabel(period.end_date)})
                    </option>
                  ))}
                </select>
                {parsedWorkbook.sheet_default_period_raw ? (
                  <p className="text-[11px] text-muted">
                    Nhận diện ô F2 sheet: <strong>{parsedWorkbook.sheet_default_period_raw}</strong>
                  </p>
                ) : (
                  <p className="text-[11px] text-muted">
                    Không tự chọn sẵn để tránh hạch toán nhầm kỳ.
                  </p>
                )}
              </div>

              <div className="space-y-1">
                <label
                  htmlFor={projectSelectId}
                  className="block text-xs font-semibold text-foreground"
                >
                  Dự án mặc định (áp cho dòng chưa ghi cột Dự án)
                </label>
                <CatalogFilterCombobox
                  id={projectSelectId}
                  dataTestId="vfin-bulk-default-project-select"
                  label="Dự án mặc định"
                  hideLabel={true}
                  includeAllOption={true}
                  allLabel="-- Chọn dự án mặc định --"
                  allowClear={true}
                  placeholder="Gõ tên hoặc mã dự án mặc định…"
                  options={contextData.projects.map((p) => ({
                    id: p.project_id,
                    label: `${p.display_name} (${p.project_id})${p.active ? "" : " [Ngừng HĐ]"}`,
                    keywords: `${p.display_name} ${p.project_id}`,
                  }))}
                  value={defaultProjectId}
                  disabled={busy}
                  containerClassName="relative flex min-w-0 flex-col"
                  inputClassName="min-h-9 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs sm:text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-60"
                  onChange={(nextProjectId) => {
                    setDefaultProjectId(nextProjectId);
                    setServerPreview(null);
                    setPreviewError(null);
                    setCommitError(null);
                    setIdempotencyKey(createClientIdempotencyKey());
                  }}
                />
                {parsedWorkbook.sheet_default_project_raw ? (
                  <p className="text-[11px] text-muted">
                    Nhận diện tiêu đề sheet: <strong>{parsedWorkbook.sheet_default_project_raw}</strong>
                  </p>
                ) : null}
              </div>

              <div className="space-y-1">
                <label
                  htmlFor={dateOrderSelectId}
                  className="block text-xs font-semibold text-foreground"
                >
                  Diễn giải ngày dạng văn bản (nếu có)
                </label>
                <select
                  id={dateOrderSelectId}
                  data-testid="vfin-bulk-date-order-select"
                  value={dateOrder}
                  disabled={busy}
                  onChange={(e) => void handleDateOrderChange(e.target.value as BulkImportDateOrder)}
                  className="min-h-9 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs sm:text-sm text-foreground"
                >
                  <option value="DMY">Ngày/Tháng/Năm (DD/MM/YYYY — chuẩn VN)</option>
                  <option value="MDY">Tháng/Ngày/Năm (MM/DD/YYYY)</option>
                </select>
                <p className="text-[11px] text-muted">
                  Ô kiểu Ngày Excel tự đọc chính xác không phụ thuộc tùy chọn này.
                </p>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor={batchReasonInputId}
                  className="block text-xs font-semibold text-foreground"
                >
                  Lý do chung cho lô chứng từ *
                </label>
                <input
                  id={batchReasonInputId}
                  data-testid="vfin-bulk-batch-reason-input"
                  type="text"
                  maxLength={500}
                  value={batchReason}
                  disabled={busy}
                  onChange={(e) => {
                    setBatchReason(e.target.value);
                    setCommitError(null);
                    setIdempotencyKey(createClientIdempotencyKey());
                  }}
                  placeholder="Ví dụ: Nhập công nợ Vendor Hanbo T11/2026"
                  className="min-h-9 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs sm:text-sm text-foreground"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/80 bg-surface p-3 text-xs sm:text-sm">
              <StatusBadge tone="info">
                <FileSpreadsheet className="mr-1 h-3.5 w-3.5" aria-hidden />
                {parsedWorkbook.rows.length} dòng dữ liệu
              </StatusBadge>
              <StatusBadge tone={localInvalidCount === 0 ? "success" : "warning"}>
                Khớp sẵn sàng kiểm tra: {readyItems.length}/{parsedWorkbook.rows.length}
              </StatusBadge>
              <StatusBadge tone="neutral">
                Tổng tăng: {formatVndMinor(parsedWorkbook.parsed_positive_total_minor)}
              </StatusBadge>
              {BigInt(parsedWorkbook.parsed_negative_total_minor) > BigInt(0) ? (
                <StatusBadge tone="neutral">
                  Tổng giảm/thanh toán: {formatVndMinor(parsedWorkbook.parsed_negative_total_minor)}
                </StatusBadge>
              ) : null}
              {parsedWorkbook.detected_excel_total_minor !== null ? (
                <StatusBadge tone={parsedWorkbook.excel_total_matches_sum ? "success" : "danger"}>
                  Dòng =SUM() dòng {parsedWorkbook.detected_excel_total_row_number}:{" "}
                  {formatVndMinor(parsedWorkbook.detected_excel_total_minor)}{" "}
                  {parsedWorkbook.excel_total_matches_sum ? "(Khớp 100%)" : "(Lệch tổng!)"}
                </StatusBadge>
              ) : null}
              {serverPreview ? (
                <StatusBadge tone={serverPreview.can_commit ? "success" : "danger"}>
                  Kiểm tra máy chủ: {serverPreview.valid_rows}/{serverPreview.total_rows} đạt
                </StatusBadge>
              ) : null}
              {serverPreview && BigInt(serverPreview.total_tax_minor ?? "0") !== BigInt(0) ? (
                <StatusBadge tone="warning">
                  Tổng thuế lô: {formatVndMinor(serverPreview.total_tax_minor ?? "0")}
                </StatusBadge>
              ) : null}
            </div>

            {parsedWorkbook.warnings.length > 0 ? (
              <Alert tone="warning" title="Lưu ý khi đọc tệp Excel">
                <ul className="list-disc space-y-1 pl-4 text-xs">
                  {parsedWorkbook.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              </Alert>
            ) : null}

            {previewError ? (
              <Alert tone="error" role="alert" data-testid="vfin-bulk-preview-error" title="Kiểm tra trên hệ thống chưa đạt">
                <p>{previewError}</p>
              </Alert>
            ) : null}

            {commitError ? (
              <Alert tone="error" role="alert" data-testid="vfin-bulk-commit-error" title="Lô hạch toán đã được hoàn tác an toàn">
                <p>{commitError}</p>
              </Alert>
            ) : null}

            <div className="max-h-[42dvh] overflow-auto rounded-xl border border-border">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-surface-subtle text-[11px] font-semibold uppercase tracking-wide text-muted">
                  <tr>
                    <th className="border-b border-border px-2.5 py-2">Dòng</th>
                    <th className="border-b border-border px-2.5 py-2">Đối tác (VD / CTV)</th>
                    <th className="border-b border-border px-2.5 py-2">Dự án</th>
                    <th className="border-b border-border px-2.5 py-2">Kỳ công nợ</th>
                    <th className="border-b border-border px-2.5 py-2">Sổ &amp; Loại bút toán</th>
                    <th className="border-b border-border px-2.5 py-2 text-right">Số tiền</th>
                    <th className="border-b border-border px-2.5 py-2">Ngày giao dịch</th>
                    <th className="border-b border-border px-2.5 py-2">Lý do</th>
                    <th className="border-b border-border px-2.5 py-2">Trạng thái</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {resolvedRows.map((row) => {
                    const srv = serverRowByIndex.get(row.row_index);
                    const hasLocalErr = row.local_errors.length > 0;
                    const hasSrvErr = srv && !srv.valid;
                    const partnerPool =
                      row.resolved_partner_kind === "COLLABORATOR"
                        ? (contextData.collaborators ?? []).map((c) => ({
                            id: c.collaborator_id,
                            label: c.display_name,
                          }))
                        : contextData.vendors.map((v) => ({
                            id: v.vendor_id,
                            label: v.display_name,
                          }));

                    return (
                      <tr
                        key={row.row_index}
                        className={
                          hasLocalErr || hasSrvErr
                            ? "bg-rose-500/5"
                            : srv?.valid
                              ? "bg-emerald-500/5"
                              : undefined
                        }
                      >
                        <td className="px-2.5 py-2 font-mono text-muted">
                          #{row.excel_row_number}
                        </td>
                        <td className="px-2.5 py-2 min-w-[180px]">
                          <div className="font-medium text-foreground">
                            {row.resolved_partner_display_name ?? row.partner_raw}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1">
                            <select
                              aria-label={`Loại đối tác dòng ${row.excel_row_number}`}
                              value={row.resolved_partner_kind}
                              disabled={busy}
                              onChange={(e) =>
                                updateRowOverride(row.row_index, {
                                  partner_kind: e.target.value as VendorFinancePartnerKind,
                                  partner_id: null,
                                })
                              }
                              className="rounded border border-border bg-surface px-1 py-0.5 text-[11px]"
                            >
                              <option value="VENDOR">Vendor</option>
                              <option value="COLLABORATOR">CTV</option>
                            </select>
                            {row.partner_match_status !== "matched" || rowOverrides[row.row_index]?.partner_id ? (
                              <select
                                aria-label={`Chọn đối tác dòng ${row.excel_row_number}`}
                                value={row.resolved_partner_id ?? ""}
                                disabled={busy}
                                onChange={(e) =>
                                  updateRowOverride(row.row_index, {
                                    partner_id: e.target.value || null,
                                  })
                                }
                                className="max-w-[170px] rounded border border-amber-500/60 bg-surface px-1 py-0.5 text-[11px]"
                              >
                                <option value="">-- Chọn {row.resolved_partner_kind === "COLLABORATOR" ? "CTV" : "VD"} --</option>
                                {partnerPool.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.label} ({p.id})
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className="font-mono text-[11px] text-muted">
                                {row.resolved_partner_id}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-2.5 py-2 min-w-[160px]">
                          {row.project_match_status === "matched" && !rowOverrides[row.row_index]?.project_id ? (
                            <div>
                              <div className="font-medium text-foreground">
                                {row.resolved_project_display_name}
                              </div>
                              <div className="font-mono text-[11px] text-muted">
                                {row.resolved_project_id}
                              </div>
                            </div>
                          ) : (
                            <select
                              aria-label={`Chọn dự án dòng ${row.excel_row_number}`}
                              value={row.resolved_project_id ?? ""}
                              disabled={busy}
                              onChange={(e) =>
                                updateRowOverride(row.row_index, {
                                  project_id: e.target.value || null,
                                })
                              }
                              className="max-w-[170px] rounded border border-amber-500/60 bg-surface px-1.5 py-1 text-[11px]"
                            >
                              <option value="">-- Chọn dự án --</option>
                              {contextData.projects.map((p) => (
                                <option key={p.project_id} value={p.project_id}>
                                  {p.display_name}
                                </option>
                              ))}
                            </select>
                          )}
                        </td>
                        <td className="px-2.5 py-2 min-w-[140px]">
                          {row.period_match_status === "matched" && !rowOverrides[row.row_index]?.period_id ? (
                            <div>
                              <div className="font-medium text-foreground">
                                {row.resolved_period_label}
                              </div>
                              <div className="font-mono text-[11px] text-muted">
                                {row.resolved_period_code}
                              </div>
                            </div>
                          ) : (
                            <select
                              aria-label={`Chọn kỳ công nợ dòng ${row.excel_row_number}`}
                              value={row.resolved_period_id ?? ""}
                              disabled={busy}
                              onChange={(e) =>
                                updateRowOverride(row.row_index, {
                                  period_id: e.target.value || null,
                                })
                              }
                              className="max-w-[160px] rounded border border-amber-500/60 bg-surface px-1.5 py-1 text-[11px]"
                            >
                              <option value="">-- Chọn kỳ công nợ --</option>
                              {openPeriods.map((period) => (
                                <option key={period.period_id} value={period.period_id}>
                                  {period.label} ({formatVietnamDateLabel(period.start_date)} –{" "}
                                  {formatVietnamDateLabel(period.end_date)})
                                </option>
                              ))}
                            </select>
                          )}
                        </td>
                        <td className="px-2.5 py-2">
                          <div className="font-medium">
                            {row.contract_type ? CONTRACT_TYPE_LABELS_VI[row.contract_type] : row.contract_type_raw || "—"}
                          </div>
                          <div className="text-[11px] text-muted">
                            {row.entry_type ? ENTRY_TYPE_LABELS_VI[row.entry_type] : row.entry_type_raw || "—"}
                          </div>
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono font-semibold whitespace-nowrap">
                          <div>
                            {row.amount_minor ? formatVndMinor(row.amount_minor) : row.amount_raw || "—"}
                          </div>
                          {srv && BigInt(srv.tax_amount_minor ?? "0") > BigInt(0) ? (
                            <div className="text-[11px] font-normal text-amber-700 dark:text-amber-300">
                              Thuế {srv.tax_type ?? ""} ({formatTaxRateBpsPercent(srv.tax_rate_bps)}):{" "}
                              {formatVndMinor(srv.tax_amount_minor ?? "0")}
                            </div>
                          ) : row.tax_amount_minor && BigInt(row.tax_amount_minor) > BigInt(0) ? (
                            <div className="text-[11px] font-normal text-amber-700 dark:text-amber-300">
                              Thuế: {formatVndMinor(row.tax_amount_minor)}
                            </div>
                          ) : typeof row.tax_rate_bps === "number" && row.tax_rate_bps > 0 ? (
                            <div className="text-[11px] font-normal text-muted">
                              Thuế: {formatTaxRateBpsPercent(row.tax_rate_bps)}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-2.5 py-2 whitespace-nowrap">
                          <div>{row.effective_date ? formatVietnamDateLabel(row.effective_date) : row.effective_date_raw || "—"}</div>
                          {row.effective_date_ambiguous ? (
                            <span className="text-[10px] text-amber-600">Kiểm tra ngày text</span>
                          ) : null}
                        </td>
                        <td className="px-2.5 py-2 max-w-[210px] truncate" title={row.reason ?? ""}>
                          {row.reason ?? "—"}
                        </td>
                        <td className="px-2.5 py-2 min-w-[170px]">
                          {hasLocalErr ? (
                            <div className="flex items-start gap-1 text-rose-600">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                              <span>{row.local_errors.join(" ")}</span>
                            </div>
                          ) : srv ? (
                            srv.valid ? (
                              <div className="space-y-0.5 text-emerald-700 dark:text-emerald-300">
                                <div className="flex items-center gap-1 font-medium">
                                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
                                  <span>Kỳ #{srv.projected_sequence} · KT: {srv.responsible_accountant_display_name}</span>
                                </div>
                                <div className="font-mono text-[11px]">
                                  {formatVndMinor(srv.balance_before_minor ?? "0")} → {formatVndMinor(srv.balance_after_minor ?? "0")}
                                </div>
                              </div>
                            ) : (
                              <div className="flex items-start gap-1 text-rose-600">
                                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                                <span>{srv.error_code ?? "Lỗi"}: {srv.error_message}</span>
                              </div>
                            )
                          ) : (
                            <span className="text-muted">Sẵn sàng kiểm tra máy chủ</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => onOpenChange(false)}
              >
                Đóng
              </Button>
              <Button
                type="button"
                variant="secondary"
                loading={previewLoading}
                disabled={busy || localInvalidCount > 0 || readyItems.length === 0}
                data-testid="vfin-bulk-server-preview-btn"
                onClick={() => void handleRunServerPreview()}
              >
                <ShieldCheck className="h-4 w-4" aria-hidden />
                {previewLoading ? "Đang kiểm tra…" : "Kiểm tra trên hệ thống"}
              </Button>
              <Button
                type="button"
                variant="primary"
                loading={commitLoading}
                disabled={
                  busy ||
                  localInvalidCount > 0 ||
                  readyItems.length === 0 ||
                  !serverPreview?.can_commit ||
                  batchReason.trim().length === 0
                }
                data-testid="vfin-bulk-commit-btn"
                onClick={() => void handleCommitBatch()}
              >
                {commitLoading
                  ? "Đang ghi sổ…"
                  : `Xác nhận hạch toán (${readyItems.length} dòng)`}
              </Button>
            </div>
          </>
        ) : (
          <div className="flex justify-end pt-1">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              Đóng
            </Button>
          </div>
        )}
      </div>
    </FormDialog>
  );
}
