"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowLeftRight, Ban, Plus } from "lucide-react";

import {
  projectApprovalDelegationsListResult,
  type ApprovalDelegationRecord,
  type ApprovalTemplate,
} from "@/lib/approvals/contract";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import styles from "./approval-hub.module.css";

function todayIsoVn(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function ApprovalDelegationsDialog({
  open,
  onOpenChange,
  templates,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: readonly ApprovalTemplate[];
}) {
  const notify = useNotify();
  const [delegations, setDelegations] = useState<ApprovalDelegationRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [delegateUserId, setDelegateUserId] = useState("");
  const [templateCode, setTemplateCode] = useState("");
  const [validFrom, setValidFrom] = useState(todayIsoVn);
  const [validTo, setValidTo] = useState(todayIsoVn);
  const [reason, setReason] = useState("");

  const loadDelegations = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/approvals/delegations?include_inactive=true", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: unknown;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể tải danh sách ủy quyền duyệt.");
        return;
      }
      const projected = projectApprovalDelegationsListResult(json.data);
      if (projected) setDelegations(projected);
    } catch {
      setErrorMsg("Mất kết nối khi tải danh sách ủy quyền.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadDelegations();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, loadDelegations]);

  const handleUpsert = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (!delegateUserId.trim()) {
      setErrorMsg("Vui lòng nhập ID người nhận ủy quyền (app_user_id UUID).");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/approvals/delegations", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          delegate_app_user_id: delegateUserId.trim(),
          template_code: templateCode.trim() || null,
          valid_from: validFrom,
          valid_to: validTo,
          reason: reason.trim() || null,
          action: "UPSERT",
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể lưu thiết lập ủy quyền.");
        return;
      }
      notify.success({ title: "Đã lưu ủy quyền duyệt" });
      setDelegateUserId("");
      setReason("");
      await loadDelegations();
    } catch {
      setErrorMsg("Mất kết nối khi lưu ủy quyền.");
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (row: ApprovalDelegationRecord) => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/approvals/delegations", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          delegate_app_user_id: row.delegate_app_user_id,
          template_code: row.template_code,
          valid_from: row.valid_from,
          valid_to: row.valid_to,
          reason: row.reason,
          action: "REVOKE",
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể thu hồi ủy quyền.");
        return;
      }
      notify.success({ title: "Đã thu hồi ủy quyền" });
      await loadDelegations();
    } catch {
      setErrorMsg("Mất kết nối khi thu hồi ủy quyền.");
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
      dataTestId="approval-delegations-dialog"
      contentClassName="sm:w-[min(44rem,calc(100vw-2rem))]"
      title="Ủy quyền phê duyệt"
      description="Thiết lập người thay thế xử lý bước phê duyệt trong khoảng thời gian công tác hoặc nghỉ phép (tự động chặn tự ủy quyền & vòng lặp)."
    >
      <div className={styles.drawerBody}>
        <form onSubmit={handleUpsert} className="space-y-3 rounded-xl border border-border bg-surface-muted p-3">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className={styles.filterField}>
              <label htmlFor="delegation-user-id" className={styles.filterLabel}>
                ID người nhận ủy quyền (UUID) *
              </label>
              <input
                id="delegation-user-id"
                data-testid="approval-delegation-user-input"
                type="text"
                className={styles.filterControl}
                placeholder="VD: 22222222-2222-4222-8222-222222222222"
                value={delegateUserId}
                disabled={busy}
                onChange={(e) => setDelegateUserId(e.target.value)}
              />
            </div>

            <div className={styles.filterField}>
              <label htmlFor="delegation-template" className={styles.filterLabel}>
                Áp dụng cho mẫu phiếu
              </label>
              <select
                id="delegation-template"
                className={styles.filterControl}
                value={templateCode}
                disabled={busy}
                onChange={(e) => setTemplateCode(e.target.value)}
              >
                <option value="">Tất cả quy trình phê duyệt</option>
                {templates.map((t) => (
                  <option key={t.template_code} value={t.template_code}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.filterField}>
              <label htmlFor="delegation-from" className={styles.filterLabel}>
                Từ ngày *
              </label>
              <input
                id="delegation-from"
                type="date"
                className={styles.filterControl}
                value={validFrom}
                disabled={busy}
                onChange={(e) => setValidFrom(e.target.value)}
              />
            </div>

            <div className={styles.filterField}>
              <label htmlFor="delegation-to" className={styles.filterLabel}>
                Đến ngày *
              </label>
              <input
                id="delegation-to"
                type="date"
                className={styles.filterControl}
                value={validTo}
                disabled={busy}
                onChange={(e) => setValidTo(e.target.value)}
              />
            </div>
          </div>

          <div className={styles.filterField}>
            <label htmlFor="delegation-reason" className={styles.filterLabel}>
              Lý do ủy quyền
            </label>
            <input
              id="delegation-reason"
              type="text"
              className={styles.filterControl}
              placeholder="VD: Nghỉ phép năm / Đi công tác"
              value={reason}
              disabled={busy}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>

          <div className="flex justify-end">
            <Button type="submit" variant="primary" size="sm" loading={busy}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Lưu ủy quyền</span>
            </Button>
          </div>
        </form>

        {errorMsg ? (
          <StatusBanner tone="error" role="alert">
            <p className="text-xs">{errorMsg}</p>
          </StatusBanner>
        ) : null}

        <div className="space-y-2">
          <p className="text-xs font-semibold text-[var(--navy)]">
            Danh sách ủy quyền ({delegations.length})
          </p>
          {loading ? (
            <p className="text-xs text-muted">Đang tải danh sách...</p>
          ) : delegations.length === 0 ? (
            <p className="text-xs text-muted">Chưa có thiết lập ủy quyền nào.</p>
          ) : (
            <div className="space-y-2">
              {delegations.map((row) => (
                <div
                  key={row.delegation_id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface p-3 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ArrowLeftRight className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                      <span className="font-semibold text-[var(--navy)]">
                        {row.delegate_name || row.delegate_app_user_id}
                      </span>
                      <StatusBadge tone={row.is_active ? "success" : "neutral"}>
                        {row.is_active ? "Đang hiệu lực" : "Đã thu hồi"}
                      </StatusBadge>
                    </div>
                    <p className="text-muted">
                      {row.valid_from} → {row.valid_to} ·{" "}
                      {row.template_code ?? "Tất cả mẫu"}
                      {row.reason ? ` · ${row.reason}` : ""}
                    </p>
                  </div>
                  {row.is_active ? (
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void handleRevoke(row)}
                    >
                      <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Thu hồi</span>
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </FormDialog>
  );
}
