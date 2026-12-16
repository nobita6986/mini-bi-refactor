"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus, Search, Send, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  buildWorkdayReconBatchPayload,
  WORKDAY_RECON_REASON_OPTIONS,
  type WorkdayReconBatchRowDraft,
  type WorkdayWorkerSearchOption,
} from "./approval-hub-ui-model";
import styles from "./approval-hub.module.css";

type PeriodOption = {
  period_id: string;
  period_code: string;
  label: string;
  status: string;
};

type ProjectOption = {
  project_id: string;
  project_name: string;
};

type CreatedSplitRequest = {
  request_id: string;
  request_code: string;
  project_id: string;
  project_name?: string | null;
  item_count?: number;
};

function newUuidKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const hex = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, "0");
  return `${hex().slice(0, 8)}-${hex().slice(4, 8)}-4${hex().slice(5, 8)}-a${hex().slice(5, 8)}-${hex()}${hex().slice(0, 4)}`;
}

function emptyReconRow(defaultProjectId = ""): WorkdayReconBatchRowDraft {
  return {
    project_id: defaultProjectId,
    worker_id: "",
    worker_label: "",
    entry_id: null,
    reason_code: "WORKDAY_MISMATCH",
    reason_text: "",
    note: "",
  };
}

export function ApprovalReconCreateDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialPeriods?: PeriodOption[];
  initialProjects?: ProjectOption[];
  onCompleted: (firstRequestId?: string) => void;
  onOpenRequest?: (requestId: string) => void;
}) {
  if (!props.open) return null;
  return <ApprovalReconCreateDialogInner {...props} />;
}

function ApprovalReconCreateDialogInner({
  open,
  onOpenChange,
  initialPeriods = [],
  initialProjects = [],
  onCompleted,
  onOpenRequest,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialPeriods?: PeriodOption[];
  initialProjects?: ProjectOption[];
  onCompleted: (firstRequestId?: string) => void;
  onOpenRequest?: (requestId: string) => void;
}) {
  const notify = useNotify();
  const [periods, setPeriods] = useState<PeriodOption[]>(initialPeriods);
  const [projects, setProjects] = useState<ProjectOption[]>(initialProjects);
  const [periodId, setPeriodId] = useState<string>(initialPeriods[0]?.period_id ?? "");
  const [rows, setRows] = useState<WorkdayReconBatchRowDraft[]>(() => [
    emptyReconRow(initialProjects[0]?.project_id ?? ""),
  ]);
  const [workerSearchTerms, setWorkerSearchTerms] = useState<Record<number, string>>({});
  const [workerSuggestions, setWorkerSuggestions] = useState<
    Record<number, WorkdayWorkerSearchOption[]>
  >({});
  const [searchingRowIdx, setSearchingRowIdx] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [splitSummary, setSplitSummary] = useState<CreatedSplitRequest[] | null>(null);
  const [idemKey] = useState<string>(() => newUuidKey());

  const loadBootstrap = useCallback(async () => {
    try {
      const [periodsRes, accessRes] = await Promise.all([
        fetch("/api/workday-payroll/periods", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        }).catch(() => null),
        fetch("/api/workday-payroll/actor-access", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        }).catch(() => null),
      ]);

      if (periodsRes?.ok) {
        const json = (await periodsRes.json().catch(() => null)) as {
          ok?: boolean;
          data?: { periods?: PeriodOption[] };
        } | null;
        const list = json?.data?.periods ?? [];
        if (list.length > 0) {
          setPeriods(list);
          setPeriodId((curr) => curr || list[0].period_id);
        }
      }

      if (accessRes?.ok && initialProjects.length === 0) {
        const accessJson = (await accessRes.json().catch(() => null)) as {
          ok?: boolean;
          data?: { allowed_project_ids?: string[] };
        } | null;
        const ids = accessJson?.data?.allowed_project_ids ?? [];
        if (ids.length > 0) {
          setProjects(ids.map((id) => ({ project_id: id, project_name: id })));
          setRows((prev) =>
            prev.map((r, i) => (i === 0 && !r.project_id ? { ...r, project_id: ids[0] } : r)),
          );
        }
      }
    } catch {
      // Fail-open bootstrap; initial props or manual input remain usable.
    }
  }, [initialProjects.length]);

  useEffect(() => {
    if (initialPeriods.length > 0 && initialProjects.length > 0) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadBootstrap();
    });
    return () => {
      cancelled = true;
    };
  }, [initialPeriods.length, initialProjects.length, loadBootstrap]);

  const handleSearchWorkers = async (rowIdx: number, projectId: string, q: string) => {
    if (!projectId.trim()) {
      setErrorMsg(`Dòng #${rowIdx + 1}: Vui lòng chọn dự án trước khi tìm công nhân.`);
      return;
    }
    setSearchingRowIdx(rowIdx);
    setErrorMsg(null);
    try {
      const sp = new URLSearchParams();
      sp.set("projectId", projectId.trim());
      if (q.trim()) sp.set("search", q.trim());
      sp.set("limit", "15");
      const res = await fetch(`/api/workday-payroll/workers?${sp.toString()}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { workers?: WorkdayWorkerSearchOption[] };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không tìm được danh sách công nhân của dự án.");
        return;
      }
      setWorkerSuggestions((prev) => ({
        ...prev,
        [rowIdx]: json.data?.workers ?? [],
      }));
    } catch {
      setErrorMsg("Mất kết nối khi tìm công nhân.");
    } finally {
      setSearchingRowIdx(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const spec = buildWorkdayReconBatchPayload({
      periodId,
      rows,
      idempotencyKey: idemKey,
    });
    if (!spec.ok) {
      setErrorMsg(spec.message);
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/approvals/workday-reconciliation", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "idempotency-key": spec.body.idempotency_key,
        },
        body: JSON.stringify(spec.body),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { requests?: CreatedSplitRequest[] };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không gửi được yêu cầu đối soát công.");
        return;
      }
      const created = json.data?.requests ?? [];
      setSplitSummary(created);
      notify.success({
        title: `Đã tạo ${created.length} phiếu đối soát công`,
      });
      onCompleted(created[0]?.request_id);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi gửi yêu cầu đối soát.");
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
      dataTestId="approval-recon-create-dialog"
      contentClassName="sm:w-[min(48rem,calc(100vw-2rem))]"
      title="Tạo yêu cầu đối soát công"
      description="Chọn kỳ công và danh sách công nhân cần rà soát. Nếu nhiều dự án khác nhau, hệ thống tự tách thành từng phiếu DX theo từng dự án."
    >
      <form onSubmit={handleSubmit} className={styles.drawerBody}>
        <div className={styles.filterField}>
          <label htmlFor="recon-period-select" className={styles.filterLabel}>
            Kỳ đối soát công *
          </label>
          <select
            id="recon-period-select"
            data-testid="recon-period-select"
            className={styles.filterControl}
            value={periodId}
            disabled={busy || splitSummary !== null}
            onChange={(e) => setPeriodId(e.target.value)}
          >
            {periods.length === 0 ? (
              <option value="">-- Đang tải hoặc chưa có kỳ công --</option>
            ) : (
              periods.map((p) => (
                <option key={p.period_id} value={p.period_id}>
                  {p.label} ({p.period_code}) · {p.status}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--navy)]">
              Danh sách công nhân đề nghị đối soát ({rows.length})
            </span>
            {splitSummary === null ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="recon-add-row-btn"
                onClick={() =>
                  setRows((prev) => [
                    ...prev,
                    emptyReconRow(prev[prev.length - 1]?.project_id ?? projects[0]?.project_id ?? ""),
                  ])
                }
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Thêm công nhân</span>
              </Button>
            ) : null}
          </div>

          {rows.map((row, idx) => {
            const suggestions = workerSuggestions[idx] ?? [];
            const query = workerSearchTerms[idx] ?? "";
            return (
              <div
                key={idx}
                data-testid={`recon-row-card-${idx}`}
                className="space-y-2 rounded-xl border border-border bg-surface-muted p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[var(--navy)]">
                    Dòng #{idx + 1}
                  </span>
                  {rows.length > 1 && splitSummary === null ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Xóa dòng ${idx + 1}`}
                      onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className={styles.filterField}>
                    <label className={styles.filterLabel}>Dự án *</label>
                    {projects.length > 0 ? (
                      <select
                        className={styles.filterControl}
                        value={row.project_id}
                        disabled={busy || splitSummary !== null}
                        onChange={(e) => {
                          const nextProj = e.target.value;
                          setRows((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? {
                                    ...item,
                                    project_id: nextProj,
                                    worker_id: "",
                                    worker_label: "",
                                    entry_id: null,
                                  }
                                : item,
                            ),
                          );
                          setWorkerSuggestions((prev) => ({ ...prev, [idx]: [] }));
                        }}
                      >
                        <option value="">-- Chọn dự án --</option>
                        {projects.map((p) => (
                          <option key={p.project_id} value={p.project_id}>
                            {p.project_name} ({p.project_id})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        className={styles.filterControl}
                        placeholder="Mã dự án (VD: PRJ_ALPHA)"
                        value={row.project_id}
                        disabled={busy || splitSummary !== null}
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, project_id: e.target.value } : item,
                            ),
                          )
                        }
                      />
                    )}
                  </div>

                  <div className={styles.filterField}>
                    <label className={styles.filterLabel}>Tìm công nhân *</label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        className={styles.filterControl}
                        placeholder="Gõ tên hoặc mã NLĐ..."
                        value={row.worker_label || query}
                        disabled={busy || splitSummary !== null}
                        onChange={(e) => {
                          const val = e.target.value;
                          setWorkerSearchTerms((prev) => ({ ...prev, [idx]: val }));
                          setRows((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, worker_id: "", worker_label: "" } : item,
                            ),
                          );
                        }}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        loading={searchingRowIdx === idx}
                        disabled={busy || splitSummary !== null}
                        aria-label={`Tìm công nhân dòng ${idx + 1}`}
                        onClick={() => void handleSearchWorkers(idx, row.project_id, query)}
                      >
                        <Search className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                </div>

                {suggestions.length > 0 && !row.worker_id ? (
                  <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-border bg-surface p-2">
                    {suggestions.map((w) => (
                      <button
                        key={`${w.worker_id}-${w.entry_id}`}
                        type="button"
                        className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-[var(--selected-bg)]"
                        onClick={() => {
                          setRows((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? {
                                    ...item,
                                    worker_id: w.worker_id,
                                    entry_id: w.entry_id,
                                    worker_label: `${w.full_name} (${w.worker_code})`,
                                  }
                                : item,
                            ),
                          );
                          setWorkerSuggestions((prev) => ({ ...prev, [idx]: [] }));
                        }}
                      >
                        <span className="font-semibold text-[var(--navy)]">
                          {w.full_name} ({w.worker_code})
                        </span>
                        <span className="text-[11px] text-muted">
                          {w.assignment_kind} · {w.join_date ?? "—"}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className={styles.filterField}>
                    <label className={styles.filterLabel}>Phân loại lý do</label>
                    <select
                      className={styles.filterControl}
                      value={row.reason_code}
                      disabled={busy || splitSummary !== null}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, reason_code: e.target.value } : item,
                          ),
                        )
                      }
                    >
                      {WORKDAY_RECON_REASON_OPTIONS.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className={styles.filterField}>
                    <label className={styles.filterLabel}>Lý do chi tiết *</label>
                    <input
                      type="text"
                      className={styles.filterControl}
                      placeholder="VD: Thực tế đi làm đủ 26 công nhưng bảng công ghi 22"
                      value={row.reason_text}
                      disabled={busy || splitSummary !== null}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, reason_text: e.target.value } : item,
                          ),
                        )
                      }
                    />
                  </div>
                </div>

                <input
                  type="text"
                  className={styles.filterControl}
                  placeholder="Ghi chú bổ sung (tùy chọn)"
                  value={row.note}
                  disabled={busy || splitSummary !== null}
                  onChange={(e) =>
                    setRows((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, note: e.target.value } : item,
                      ),
                    )
                  }
                />
              </div>
            );
          })}
        </div>

        {errorMsg ? (
          <StatusBanner tone="error" role="alert">
            <p className="text-xs">{errorMsg}</p>
          </StatusBanner>
        ) : null}

        {splitSummary ? (
          <StatusBanner
            tone="success"
            title={`Đã tách và tạo ${splitSummary.length} phiếu đối soát công`}
            dataTestId="recon-split-summary-banner"
          >
            <ul className="space-y-1 text-xs">
              {splitSummary.map((req) => (
                <li key={req.request_id} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong>{req.request_code}</strong> · {req.project_name || req.project_id} (
                    {req.item_count ?? 1} công nhân)
                  </span>
                  {onOpenRequest ? (
                    <button
                      type="button"
                      className="font-semibold text-primary hover:underline"
                      onClick={() => {
                        onOpenChange(false);
                        onOpenRequest(req.request_id);
                      }}
                    >
                      Mở phiếu →
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </StatusBanner>
        ) : null}

        <div className={styles.drawerFooterActions}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {splitSummary ? "Đóng" : "Hủy"}
          </Button>
          {splitSummary === null ? (
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={busy}
              data-testid="recon-submit-batch-btn"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Gửi yêu cầu đối soát</span>
            </Button>
          ) : null}
        </div>
      </form>
    </FormDialog>
  );
}
