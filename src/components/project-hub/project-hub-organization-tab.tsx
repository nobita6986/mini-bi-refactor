"use client";

import {
  Calculator,
  Plus,
  ShieldCheck,
  Trash2,
  UserPlus,
  UsersRound,
} from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";

import { StatusBadge, scopeMappingStateBadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  CatalogFilterCombobox,
  type CatalogFilterOption,
} from "@/components/ui/catalog-filter-combobox";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  PROJECT_HUB_REASON_MAX_LENGTH,
  type ProjectHubFilterCatalogs,
  type ProjectHubOrganization,
  type ProjectHubOrganizationAccountant,
  type ProjectHubOrganizationManager,
  type ProjectHubOrganizationTeamScope,
  type ProjectHubPermissions,
  type ProjectHubProfile,
} from "@/lib/project-hub/project-hub-contract";
import { cn } from "@/lib/utils";
import { classifyVendorFinanceError } from "@/lib/vendor-finance/ui-model";
import { formatVnDate } from "@/lib/vn-date-format";

import styles from "./project-hub.module.css";
import {
  buildGrantTeamScopePayload,
  classifyProjectHubApiFailure,
  createClientIdempotencyKey,
  resolveTeamPairExpectedVersion,
} from "./project-hub-ui-model";

type OrgDialogState =
  | { kind: "none" }
  | { kind: "assign-manager" }
  | { kind: "revoke-manager"; item: ProjectHubOrganizationManager }
  | { kind: "assign-accountant" }
  | { kind: "end-accountant"; item: ProjectHubOrganizationAccountant }
  | { kind: "grant-team" }
  | { kind: "revoke-team"; item: ProjectHubOrganizationTeamScope };

const TEXTAREA_CLASS =
  "w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30";

export function ProjectHubOrganizationTab({
  profile,
  permissions,
  organization,
  catalogs,
  conflictMessage,
  onVersionConflict,
  onReloadDetail,
}: {
  profile: ProjectHubProfile;
  permissions: ProjectHubPermissions;
  organization: ProjectHubOrganization;
  catalogs: ProjectHubFilterCatalogs | null;
  conflictMessage: string | null;
  onVersionConflict: (message: string) => void;
  onReloadDetail: () => Promise<void>;
}) {
  const notify = useNotify();
  const [showHistory, setShowHistory] = useState(false);
  const [dialog, setDialog] = useState<OrgDialogState>({ kind: "none" });
  const [selectedId, setSelectedId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createClientIdempotencyKey(),
  );

  const actionsDisabled = busy || conflictMessage !== null;

  const activeManagers = useMemo(
    () =>
      organization.managers.filter(
        (m) => m.valid_to === null && m.revoked_at === null,
      ),
    [organization.managers],
  );
  const visibleManagers = showHistory ? organization.managers : activeManagers;

  const activeAccountants = useMemo(
    () =>
      organization.accountants.filter(
        (a) => a.state === "ACTIVE" || a.ended_at === null,
      ),
    [organization.accountants],
  );
  const visibleAccountants = showHistory
    ? organization.accountants
    : activeAccountants;

  const activeTeams = useMemo(
    () =>
      organization.team_scopes.filter(
        (s) => s.valid_to === null && s.revoked_at === null,
      ),
    [organization.team_scopes],
  );
  const visibleTeams = showHistory ? organization.team_scopes : activeTeams;

  const managerOptions = useMemo<CatalogFilterOption[]>(() => {
    const activeIds = new Set(activeManagers.map((m) => m.manager_recruiter_id));
    return (catalogs?.manager_candidates ?? [])
      .filter((c) => !activeIds.has(c.recruiter_id))
      .map((c) => ({
        id: c.recruiter_id,
        label: c.personnel_code ? `${c.display_name} · ${c.personnel_code}` : c.display_name,
        keywords: c.personnel_position ?? undefined,
      }));
  }, [activeManagers, catalogs?.manager_candidates]);

  const accountantOptions = useMemo<CatalogFilterOption[]>(
    () =>
      (catalogs?.accountant_candidates ?? []).map((c) => ({
        id: c.app_user_id,
        label: [
          c.display_name,
          c.employee_code,
          c.in_accounting_department ? "Phòng Kế toán" : null,
        ]
          .filter(Boolean)
          .join(" · "),
      })),
    [catalogs?.accountant_candidates],
  );

  const teamOptions = useMemo<CatalogFilterOption[]>(() => {
    const activeIds = new Set(activeTeams.map((t) => t.team_id));
    return (catalogs?.teams ?? [])
      .filter((t) => t.active && !activeIds.has(t.team_id))
      .map((t) => ({
        id: t.team_id,
        label: `${t.display_name} (${t.code})`,
        keywords: t.code,
      }));
  }, [activeTeams, catalogs?.teams]);

  const openDialog = (next: OrgDialogState) => {
    setDialog(next);
    setSelectedId("");
    setReason("");
    setFormError(null);
    setIdempotencyKey(createClientIdempotencyKey());
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || dialog.kind === "none") return;
    setFormError(null);

    const projectId = profile.project_id;
    let url = "";
    let body: Record<string, unknown> = {};
    let successTitle = "";
    let isAccountantApi = false;

    if (dialog.kind === "assign-manager") {
      if (!selectedId) {
        setFormError("Vui lòng chọn QLDA cần phân công.");
        return;
      }
      url = `/api/direct-entry/projects/${encodeURIComponent(projectId)}/managers`;
      body = {
        manager_recruiter_id: selectedId,
        valid_from: null,
        reason: reason.trim() || null,
        expected_project_version: profile.version,
        idempotency_key: idempotencyKey,
      };
      successTitle = "Đã gán quản lý dự án";
    } else if (dialog.kind === "revoke-manager") {
      url = `/api/direct-entry/projects/${encodeURIComponent(projectId)}/managers/${encodeURIComponent(dialog.item.assignment_id)}`;
      body = {
        reason: reason.trim() || null,
        expected_version: dialog.item.version,
        expected_project_version: profile.version,
        idempotency_key: idempotencyKey,
      };
      successTitle = "Đã thu hồi phân công QLDA";
    } else if (dialog.kind === "assign-accountant") {
      isAccountantApi = true;
      if (!selectedId) {
        setFormError("Vui lòng chọn kế toán phụ trách dự án.");
        return;
      }
      if (reason.trim() === "") {
        setFormError("Vui lòng nhập lý do phân công kế toán dự án.");
        return;
      }
      url = "/api/vendor-finance/admin/project-accountants";
      body = {
        project_id: projectId,
        accountant_ref: selectedId,
        valid_from: null,
        expected_version: Math.max(0, organization.next_accountant_version - 1),
        reason: reason.trim(),
        idempotency_key: idempotencyKey,
      };
      successTitle = "Đã phân công kế toán dự án";
    } else if (dialog.kind === "end-accountant") {
      isAccountantApi = true;
      if (reason.trim() === "") {
        setFormError("Vui lòng nhập lý do kết thúc phân công kế toán.");
        return;
      }
      url = `/api/vendor-finance/admin/project-accountants/${encodeURIComponent(dialog.item.assignment_id)}/end`;
      body = {
        expected_version: Math.max(1, organization.next_accountant_version - 1),
        valid_to: null,
        reason: reason.trim(),
        idempotency_key: idempotencyKey,
      };
      successTitle = "Đã kết thúc phân công kế toán";
    } else if (dialog.kind === "grant-team") {
      const built = buildGrantTeamScopePayload({
        teamId: selectedId,
        expectedPairVersion: resolveTeamPairExpectedVersion(
          organization.team_scopes,
          selectedId,
        ),
        reason,
        idempotencyKey,
      });
      if (!built.ok) {
        setFormError(built.message);
        return;
      }
      url = `/api/projects/${encodeURIComponent(projectId)}/team-scopes`;
      body = built.body;
      successTitle = "Đã gán tổ đội vào dự án";
    } else if (dialog.kind === "revoke-team") {
      url = `/api/admin/catalog/project-team-scopes/${encodeURIComponent(dialog.item.mapping_id)}/revoke`;
      body = {
        mapping_id: dialog.item.mapping_id,
        effective_to: null,
        reason: reason.trim() || null,
        idempotency_key: idempotencyKey,
      };
      successTitle = "Đã thu hồi phạm vi tổ đội";
    }

    setBusy(true);
    try {
      const res = await fetch(url, {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(body),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        if (isAccountantApi) {
          const classified = classifyVendorFinanceError(payload, res.status);
          if (classified.shouldRotateIdempotencyKey) {
            setIdempotencyKey(createClientIdempotencyKey());
          }
          if (res.status === 409) {
            onVersionConflict(classified.message);
          }
          setFormError(classified.message);
        } else {
          const failure = classifyProjectHubApiFailure(res.status, payload);
          if (failure.rotateIdempotencyKey) {
            setIdempotencyKey(createClientIdempotencyKey());
          }
          if (failure.isVersionConflict) {
            onVersionConflict(failure.message);
          }
          setFormError(failure.message);
        }
        setBusy(false);
        return;
      }

      setBusy(false);
      setDialog({ kind: "none" });
      notify.success({ title: successTitle });
      await onReloadDetail();
    } catch {
      setBusy(false);
      setFormError("Mất kết nối mạng khi lưu phân công. Bạn có thể bấm xác nhận lại an toàn.");
    }
  };

  const canGrantTeamByLifecycle =
    profile.lifecycle_status === "ACTIVE" || profile.lifecycle_status === "PREPARING";

  return (
    <div className="space-y-4" data-testid="project-hub-tab-organization">
      <div className={cn(styles.surfacePanel, "flex flex-wrap items-center justify-between gap-3 p-4")}>
        <div>
          <h2 className="text-base font-semibold text-[var(--navy)]">
            Tổ chức &amp; Phân công dự án
          </h2>
          <p className="text-xs text-muted">
            Mọi thay đổi phân công đồng bộ trực tiếp với phiên bản OCC của dự án (v{profile.version}).
          </p>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={showHistory}
            data-testid="org-show-history-toggle"
            onChange={(e) => setShowHistory(e.target.checked)}
          />
          <span>Hiển thị lịch sử phân công</span>
        </label>
      </div>

      {/* 1. QLDA Section */}
      <section className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")} data-bi-panel="card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-[var(--navy)]">
              Quản lý dự án (QLDA)
            </h3>
            <StatusBadge tone="neutral">{activeManagers.length} hiệu lực</StatusBadge>
          </div>
          {permissions.can_manage_pms ? (
            <Button
              type="button"
              variant="soft"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => openDialog({ kind: "assign-manager" })}
              data-testid="org-assign-manager-btn"
            >
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              Gán QLDA
            </Button>
          ) : null}
        </div>

        {visibleManagers.length === 0 ? (
          <p className="text-xs text-muted">Chưa có QLDA nào trong chế độ hiển thị hiện tại.</p>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {visibleManagers.map((m) => {
              const active = m.valid_to === null && m.revoked_at === null;
              return (
                <div
                  key={m.assignment_id}
                  className={cn(styles.mutedPanel, "flex items-start justify-between gap-3 p-3")}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-sm text-foreground">
                        {m.display_name}
                      </span>
                      <StatusBadge tone={active && m.effective ? "success" : "neutral"} dot>
                        {active
                          ? m.effective
                            ? "Đang phụ trách"
                            : "Ngừng hiệu lực nhân sự"
                          : m.revoked_at
                            ? "Đã thu hồi"
                            : "Đã kết thúc"}
                      </StatusBadge>
                    </div>
                    <p className="text-xs text-muted">
                      {[m.personnel_code, m.personnel_position].filter(Boolean).join(" · ") || "—"}
                    </p>
                    <p className="text-[11px] font-mono text-muted">
                      {formatVnDate(m.valid_from)} → {m.valid_to ? formatVnDate(m.valid_to) : "Hiện tại"}
                    </p>
                  </div>
                  {permissions.can_manage_pms && active ? (
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      disabled={actionsDisabled}
                      onClick={() => openDialog({ kind: "revoke-manager", item: m })}
                      data-testid={`org-revoke-manager-${m.assignment_id}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Thu hồi
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 2. Kế toán dự án Section */}
      <section className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")} data-bi-panel="card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Calculator className="h-4 w-4 text-primary" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-[var(--navy)]">
              Kế toán dự án
            </h3>
            <StatusBadge tone="neutral">{activeAccountants.length} hiệu lực</StatusBadge>
          </div>
          {permissions.can_manage_accountants ? (
            activeAccountants.length === 0 && profile.active ? (
              <Button
                type="button"
                variant="soft"
                size="sm"
                disabled={actionsDisabled}
                onClick={() => openDialog({ kind: "assign-accountant" })}
                data-testid="org-assign-accountant-btn"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Phân công kế toán
              </Button>
            ) : activeAccountants.length > 0 ? (
              <span className="text-xs text-muted">
                Kết thúc phân công hiện tại trước khi gán kế toán mới.
              </span>
            ) : (
              <span className="text-xs text-amber-700 dark:text-amber-300">
                Chỉ phân công kế toán cho dự án Đang hoạt động.
              </span>
            )
          ) : null}
        </div>

        {visibleAccountants.length === 0 ? (
          <p className="text-xs text-muted">Chưa phân công kế toán phụ trách sổ dự án.</p>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {visibleAccountants.map((a) => {
              const isCurrent = a.state === "ACTIVE" || a.ended_at === null;
              return (
                <div
                  key={a.assignment_id}
                  className={cn(styles.mutedPanel, "flex items-start justify-between gap-3 p-3")}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-sm text-foreground">
                        {a.display_name}
                      </span>
                      <StatusBadge tone={isCurrent ? "success" : "neutral"} dot>
                        {isCurrent ? "Đang hiệu lực" : "Đã kết thúc"}
                      </StatusBadge>
                    </div>
                    <p className="text-xs text-muted">
                      {[
                        a.employee_code,
                        a.in_accounting_department ? "Phòng Kế toán" : "Ngoài phòng Kế toán",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    <p className="text-[11px] font-mono text-muted">
                      {formatVnDate(a.valid_from)} → {a.valid_to ? formatVnDate(a.valid_to) : "Hiện tại"} · v{a.version}
                    </p>
                  </div>
                  {permissions.can_manage_accountants && isCurrent ? (
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      disabled={actionsDisabled}
                      onClick={() => openDialog({ kind: "end-accountant", item: a })}
                      data-testid={`org-end-accountant-${a.assignment_id}`}
                    >
                      Kết thúc
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. Tổ đội Section */}
      <section className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")} data-bi-panel="card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <UsersRound className="h-4 w-4 text-primary" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-[var(--navy)]">
              Phạm vi Tổ đội tuyển dụng
            </h3>
            <StatusBadge tone="neutral">{activeTeams.length} tổ đội</StatusBadge>
          </div>
          {permissions.can_manage_team_scopes ? (
            <Button
              type="button"
              variant="soft"
              size="sm"
              disabled={actionsDisabled || !canGrantTeamByLifecycle}
              title={
                canGrantTeamByLifecycle
                  ? "Gán tổ đội cho dự án"
                  : "Chỉ gán tổ đội cho dự án Đang hoạt động hoặc Sắp triển khai"
              }
              onClick={() => openDialog({ kind: "grant-team" })}
              data-testid="org-grant-team-btn"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Gán tổ đội
            </Button>
          ) : null}
        </div>

        {!canGrantTeamByLifecycle && permissions.can_manage_team_scopes ? (
          <p className="text-xs text-amber-700 dark:text-amber-300">
            Dự án đang ở trạng thái Tạm ngưng / Đã đóng nên tạm khóa gán thêm tổ đội mới.
          </p>
        ) : null}

        {visibleTeams.length === 0 ? (
          <p className="text-xs text-muted">Chưa có tổ đội nào được gán vào dự án này.</p>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {visibleTeams.map((s) => {
              const active = s.valid_to === null && s.revoked_at === null;
              const badgeMeta = scopeMappingStateBadgeProps(
                !active ? (s.revoked_at ? "REVOKED" : "HISTORY") : s.is_current ? "CURRENT" : "SCHEDULED",
              );
              return (
                <div
                  key={s.mapping_id}
                  className={cn(styles.mutedPanel, "flex items-start justify-between gap-3 p-3")}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-sm text-foreground">
                        {s.team_display_name} ({s.team_code})
                      </span>
                      <StatusBadge tone={badgeMeta.tone} dot>
                        {badgeMeta.label}
                      </StatusBadge>
                    </div>
                    <p className="text-[11px] font-mono text-muted">
                      {formatVnDate(s.valid_from)} → {s.valid_to ? formatVnDate(s.valid_to) : "Hiện tại"} · v{s.version}
                    </p>
                  </div>
                  {permissions.can_manage_team_scopes && active ? (
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      disabled={actionsDisabled}
                      onClick={() => openDialog({ kind: "revoke-team", item: s })}
                      data-testid={`org-revoke-team-${s.mapping_id}`}
                    >
                      Thu hồi
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Organization Action Dialog */}
      <FormDialog
        open={dialog.kind !== "none"}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !busy) setDialog({ kind: "none" });
        }}
        closeDisabled={busy}
        dataTestId="org-action-dialog"
        title={
          dialog.kind === "assign-manager"
            ? "Gán quản lý dự án (QLDA)"
            : dialog.kind === "revoke-manager"
              ? "Thu hồi phân công QLDA"
              : dialog.kind === "assign-accountant"
                ? "Phân công kế toán dự án"
                : dialog.kind === "end-accountant"
                  ? "Kết thúc phân công kế toán"
                  : dialog.kind === "grant-team"
                    ? "Gán tổ đội cho dự án"
                    : dialog.kind === "revoke-team"
                      ? "Thu hồi phạm vi tổ đội"
                      : ""
        }
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {formError ? (
            <StatusBanner tone="error" title="Không thể thực hiện" dataTestId="org-action-error">
              {formError}
            </StatusBanner>
          ) : null}

          {dialog.kind === "assign-manager" ? (
            <CatalogFilterCombobox
              id="org-select-manager"
              dataTestId="org-select-manager"
              label="Chọn QLDA"
              allLabel="— Chọn quản lý dự án —"
              placeholder="Tìm theo tên hoặc mã nhân sự…"
              includeAllOption={false}
              allowClear
              options={managerOptions}
              value={selectedId}
              disabled={busy}
              onChange={setSelectedId}
            />
          ) : null}

          {dialog.kind === "assign-accountant" ? (
            <CatalogFilterCombobox
              id="org-select-accountant"
              dataTestId="org-select-accountant"
              label="Chọn kế toán phụ trách"
              allLabel="— Chọn kế toán —"
              placeholder="Tìm thành viên Phòng Kế toán…"
              includeAllOption={false}
              allowClear
              options={accountantOptions}
              value={selectedId}
              disabled={busy}
              onChange={setSelectedId}
            />
          ) : null}

          {dialog.kind === "grant-team" ? (
            <CatalogFilterCombobox
              id="org-select-team"
              dataTestId="org-select-team"
              label="Chọn tổ đội"
              allLabel="— Chọn tổ đội —"
              placeholder="Tìm theo tên hoặc mã tổ đội…"
              includeAllOption={false}
              allowClear
              options={teamOptions}
              value={selectedId}
              disabled={busy}
              onChange={setSelectedId}
            />
          ) : null}

          {dialog.kind === "revoke-manager" ? (
            <p className="text-sm text-foreground">
              Xác nhận thu hồi phân công QLDA <strong>{dialog.item.display_name}</strong>?
            </p>
          ) : null}

          {dialog.kind === "end-accountant" ? (
            <p className="text-sm text-foreground">
              Xác nhận kết thúc phân công kế toán <strong>{dialog.item.display_name}</strong>?
            </p>
          ) : null}

          {dialog.kind === "revoke-team" ? (
            <p className="text-sm text-foreground">
              Xác nhận thu hồi tổ đội <strong>{dialog.item.team_display_name}</strong> khỏi dự án?
            </p>
          ) : null}

          <div className="flex flex-col gap-1">
            <label htmlFor="org-action-reason" className="text-sm font-medium text-foreground">
              Lý do thao tác{" "}
              {dialog.kind === "assign-accountant" ||
              dialog.kind === "end-accountant" ||
              dialog.kind === "grant-team" ? (
                <span className="text-rose-600">*</span>
              ) : (
                <span className="text-xs font-normal text-muted">(không bắt buộc)</span>
              )}
            </label>
            <textarea
              id="org-action-reason"
              rows={3}
              maxLength={PROJECT_HUB_REASON_MAX_LENGTH}
              required={
                dialog.kind === "assign-accountant" ||
                dialog.kind === "end-accountant" ||
                dialog.kind === "grant-team"
              }
              className={TEXTAREA_CLASS}
              placeholder="Nhập lý do phân công / thay đổi..."
              value={reason}
              disabled={busy}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => setDialog({ kind: "none" })}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant={
                dialog.kind === "revoke-manager" ||
                dialog.kind === "end-accountant" ||
                dialog.kind === "revoke-team"
                  ? "danger"
                  : "primary"
              }
              loading={busy}
              data-testid="org-action-submit-btn"
            >
              {busy ? "Đang xử lý…" : "Xác nhận"}
            </Button>
          </div>
        </form>
      </FormDialog>
    </div>
  );
}
