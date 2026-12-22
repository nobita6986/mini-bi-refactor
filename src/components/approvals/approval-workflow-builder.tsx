"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Play,
  Plus,
  Rocket,
  Save,
  Trash2,
} from "lucide-react";

import type {
  ApprovalAssigneeDirectory,
  ApprovalDryRunResult,
  ApprovalTemplate,
  ApprovalWorkflowVersion,
} from "@/lib/approvals/contract";
import {
  APPROVAL_CONSENSUS_MODES,
  APPROVAL_NODE_TYPES,
  APPROVAL_RESUBMIT_MODES,
  validateWorkflowNodes,
  type ApprovalAssigneePolicy,
  type ApprovalAssigneeSource,
  type ApprovalConsensusMode,
  type ApprovalNodeType,
  type ApprovalResubmitMode,
  type ApprovalWorkflowNode,
} from "@/lib/approvals/workflow-validator";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  APPROVAL_ASSIGNEE_SOURCE_LABELS,
  APPROVAL_CONSENSUS_LABELS,
  APPROVAL_NODE_TYPE_LABELS,
  APPROVAL_RESUBMIT_LABELS,
  RUN_IF_FIELD_OPTIONS,
  RUN_IF_OP_OPTIONS,
  UI_APPROVAL_ASSIGNEE_SOURCES,
  buildRunIfExpression,
  createEmptyWorkflowNode,
  formatDryRunFallbackNotice,
  formatDryRunSkipReason,
  formatWorkflowVersionStatusLabel,
  parseSimpleRunIfExpression,
  unwrapSavedWorkflowVersion,
  type UiApprovalAssigneeSource,
} from "./approval-hub-ui-model";
import styles from "./approval-hub.module.css";

function AssigneePolicyEditor({
  idPrefix,
  label,
  policy,
  allowNone = false,
  directory,
  onChange,
}: {
  idPrefix: string;
  label: string;
  policy: ApprovalAssigneePolicy | null;
  allowNone?: boolean;
  directory: ApprovalAssigneeDirectory;
  onChange: (next: ApprovalAssigneePolicy | null) => void;
}) {
  const { shortName } = useOrgBranding();
  const source = (policy?.source ?? "") as UiApprovalAssigneeSource | "";
  const [userSearch, setUserSearch] = useState("");
  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return directory.users.slice(0, 40);
    return directory.users
      .filter(
        (u) =>
          (u.display_name ?? "").toLowerCase().includes(q) ||
          (u.employee_code ?? "").toLowerCase().includes(q),
      )
      .slice(0, 40);
  }, [directory.users, userSearch]);

  const handleSourceChange = (nextSource: string) => {
    if (!nextSource) {
      onChange(null);
      return;
    }
    const typed = nextSource as UiApprovalAssigneeSource;
    if (typed === "SPECIFIC_USERS") {
      onChange({ source: "SPECIFIC_USERS", user_ids: policy?.user_ids ?? [] });
    } else if (typed === "USER_GROUP") {
      const firstGroup = directory.groups[0];
      onChange({
        source: "USER_GROUP",
        group_code: firstGroup?.code ?? "",
        ...(firstGroup?.group_id ? { group_id: firstGroup.group_id } : {}),
      });
    } else if (typed === "MODULE_ROLE") {
      const firstRole = directory.module_roles[0];
      onChange({
        source: "MODULE_ROLE",
        module_code: firstRole?.module_code ?? "approvals",
        role_code: firstRole?.role_code ?? "APPROVAL_FINANCE_REVIEWER",
      });
    } else {
      onChange({ source: typed as ApprovalAssigneeSource });
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-border bg-surface-muted p-3">
      <div className={styles.filterField}>
        <label htmlFor={`${idPrefix}-source`} className={styles.filterLabel}>
          {label}
        </label>
        <select
          id={`${idPrefix}-source`}
          className={styles.filterControl}
          value={source}
          onChange={(e) => handleSourceChange(e.target.value)}
        >
          {allowNone ? <option value="">Không dùng</option> : null}
          {UI_APPROVAL_ASSIGNEE_SOURCES.map((src) => (
            <option key={src} value={src}>
              {APPROVAL_ASSIGNEE_SOURCE_LABELS[src]}
            </option>
          ))}
        </select>
      </div>

      {policy?.source === "SPECIFIC_USERS" ? (
        <div className="space-y-2">
          <input
            type="search"
            className={styles.filterControl}
            placeholder={`Tìm nhân sự theo tên hoặc mã ${shortName}...`}
            value={userSearch}
            onChange={(e) => setUserSearch(e.target.value)}
          />
          <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-border bg-surface p-2">
            {filteredUsers.map((u) => {
              const checked = (policy.user_ids ?? []).includes(u.app_user_id);
              return (
                <label
                  key={u.app_user_id}
                  className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-surface-hover"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => {
                      const prevIds = policy.user_ids ?? [];
                      const nextIds = e.target.checked
                        ? [...prevIds, u.app_user_id]
                        : prevIds.filter((id) => id !== u.app_user_id);
                      onChange({ source: "SPECIFIC_USERS", user_ids: nextIds });
                    }}
                  />
                  <span className="truncate font-medium text-foreground">
                    {u.display_name || u.app_user_id}
                  </span>
                  {u.employee_code ? (
                    <span className="text-[11px] text-muted tabular-nums">
                      {u.employee_code}
                    </span>
                  ) : null}
                </label>
              );
            })}
          </div>
        </div>
      ) : null}

      {policy?.source === "USER_GROUP" ? (
        <select
          aria-label={`${label} - Nhóm quyền`}
          className={styles.filterControl}
          value={policy.group_code ?? ""}
          onChange={(e) => {
            const grp = directory.groups.find((g) => g.code === e.target.value);
            onChange({
              source: "USER_GROUP",
              group_code: e.target.value,
              ...(grp?.group_id ? { group_id: grp.group_id } : {}),
            });
          }}
        >
          <option value="">-- Chọn nhóm quyền --</option>
          {directory.groups.map((g) => (
            <option key={g.group_id} value={g.code}>
              {g.name}
            </option>
          ))}
        </select>
      ) : null}

      {policy?.source === "MODULE_ROLE" ? (
        <select
          aria-label={`${label} - Vai trò phê duyệt`}
          className={styles.filterControl}
          value={`${policy.module_code ?? "approvals"}:${policy.role_code ?? ""}`}
          onChange={(e) => {
            const [mod, role] = e.target.value.split(":");
            onChange({
              source: "MODULE_ROLE",
              module_code: mod || "approvals",
              role_code: role || "",
            });
          }}
        >
          {directory.module_roles.map((r) => (
            <option
              key={`${r.module_code}:${r.role_code}`}
              value={`${r.module_code}:${r.role_code}`}
            >
              {r.label}
            </option>
          ))}
        </select>
      ) : null}

      {policy?.source === "DEPARTMENT_HEAD" ? (
        <select
          aria-label={`${label} - Phòng ban`}
          className={styles.filterControl}
          value={policy.department_code ?? ""}
          onChange={(e) => {
            const deptCode = e.target.value.trim().toUpperCase();
            if (!deptCode) {
              onChange({ source: "DEPARTMENT_HEAD" });
              return;
            }
            const dept = (directory.departments ?? []).find(
              (d) => d.code.toUpperCase() === deptCode,
            );
            onChange({
              source: "DEPARTMENT_HEAD",
              department_code: deptCode,
              ...(dept?.department_id ? { department_id: dept.department_id } : {}),
            });
          }}
        >
          <option value="">Trưởng phòng của người gửi (Mặc định)</option>
          {(directory.departments ?? []).map((d) => (
            <option key={d.department_id} value={d.code}>
              {d.name}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}

export function ApprovalWorkflowBuilder({
  initialTemplates,
  initialDirectory,
  initialVersions = [],
  initialDryRun = null,
  initialProjects = [],
}: {
  initialTemplates: ApprovalTemplate[];
  initialDirectory: ApprovalAssigneeDirectory;
  initialVersions?: ApprovalWorkflowVersion[];
  initialDryRun?: ApprovalDryRunResult | null;
  initialProjects?: ReadonlyArray<{ project_id: string; display_name: string }>;
}) {
  const notify = useNotify();
  const [templates, setTemplates] = useState<ApprovalTemplate[]>(initialTemplates);
  const [directory] = useState<ApprovalAssigneeDirectory>(initialDirectory);
  const inactiveTemplateCount = useMemo(
    () => templates.filter((t) => !t.is_active).length,
    [templates],
  );
  const [showInactiveTemplates, setShowInactiveTemplates] = useState<boolean>(
    () => templates.length > 0 && templates.every((t) => !t.is_active),
  );
  const visibleTemplates = useMemo(
    () =>
      showInactiveTemplates ? templates : templates.filter((t) => t.is_active),
    [templates, showInactiveTemplates],
  );
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(
    () =>
      (initialTemplates.find((t) => t.is_active) ?? initialTemplates[0])
        ?.template_id ?? "",
  );
  const [versions, setVersions] = useState<ApprovalWorkflowVersion[]>(initialVersions);
  const [showArchivedVersions, setShowArchivedVersions] = useState<boolean>(
    () => initialVersions.length > 0 && initialVersions.every((v) => v.status === "ARCHIVED"),
  );
  const [confirmDeleteVersionId, setConfirmDeleteVersionId] = useState<string | null>(null);
  const initialPreferredVersion =
    initialVersions.find((v) => v.status === "DRAFT") ??
    initialVersions.find((v) => v.status === "PUBLISHED") ??
    initialVersions[0] ??
    null;
  const [selectedVersionId, setSelectedVersionId] = useState<string>(
    initialPreferredVersion?.version_id ?? "",
  );
  const [versionTitle, setVersionTitle] = useState<string>(
    initialPreferredVersion?.title ?? "",
  );
  const [nodes, setNodes] = useState<ApprovalWorkflowNode[]>(
    initialPreferredVersion?.nodes_json ?? [],
  );
  const [selectedNodeIdx, setSelectedNodeIdx] = useState<number>(0);

  const [dryRunProjectId, setDryRunProjectId] = useState<string>("");
  const [dryRunRequesterId, setDryRunRequesterId] = useState<string>(
    initialDirectory.users[0]?.app_user_id ?? "",
  );
  const [dryRunAmount, setDryRunAmount] = useState<string>("5000000");
  const [dryRunCompensation, setDryRunCompensation] = useState<string>("0");
  const [dryRunSettlementMode, setDryRunSettlementMode] =
    useState<string>("RECEIPT_SETTLEMENT");
  const [dryRunResult, setDryRunResult] = useState<ApprovalDryRunResult | null>(
    initialDryRun,
  );

  const [loadingVersions, setLoadingVersions] = useState(false);
  const [busy, setBusy] = useState(false);

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.template_id === selectedTemplateId) ?? null,
    [templates, selectedTemplateId],
  );
  const selectedVersion = useMemo(
    () => versions.find((v) => v.version_id === selectedVersionId) ?? null,
    [versions, selectedVersionId],
  );
  const archivedVersionCount = useMemo(
    () => versions.filter((v) => v.status === "ARCHIVED").length,
    [versions],
  );
  const visibleVersions = useMemo(() => {
    if (showArchivedVersions || versions.every((v) => v.status === "ARCHIVED")) {
      return versions;
    }
    return versions.filter(
      (v) => v.status !== "ARCHIVED" || v.version_id === selectedVersionId,
    );
  }, [versions, showArchivedVersions, selectedVersionId]);
  const isSystemLockedTemplate =
    selectedTemplate?.template_code === "WORKDAY_RECONCILIATION" ||
    selectedTemplate?.template_code === "WORKER_DISPUTE";
  const canDeleteSelectedVersion = Boolean(
    selectedVersion && selectedVersion.status !== "PUBLISHED",
  );

  const loadVersionsForTemplate = useCallback(
    async (tplId: string) => {
      if (!tplId) return;
      setLoadingVersions(true);
      setDryRunResult(null);
      setConfirmDeleteVersionId(null);
      try {
        const res = await fetch(
          `/api/admin/approvals/templates/${encodeURIComponent(tplId)}/versions`,
          { method: "GET", credentials: "same-origin", cache: "no-store" },
        );
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: { versions?: ApprovalWorkflowVersion[] };
          message?: string;
        } | null;
        if (!res.ok || !json?.ok || !Array.isArray(json.data?.versions)) {
          notify.error({
            title: json?.message ?? "Không thể tải danh sách phiên bản quy trình.",
          });
          return;
        }
        const list = json.data.versions;
        setVersions(list);
        const preferred =
          list.find((v) => v.status === "DRAFT") ??
          list.find((v) => v.status === "PUBLISHED") ??
          list[0];
        if (preferred) {
          setSelectedVersionId(preferred.version_id);
          setVersionTitle(preferred.title ?? "");
          setNodes(preferred.nodes_json);
          setSelectedNodeIdx(0);
        } else {
          setSelectedVersionId("");
          setVersionTitle("");
          setNodes([]);
        }
      } catch {
        notify.error({ title: "Mất kết nối khi tải phiên bản quy trình." });
      } finally {
        setLoadingVersions(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    if (!selectedTemplateId || initialVersions.length > 0) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadVersionsForTemplate(selectedTemplateId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedTemplateId, initialVersions.length, loadVersionsForTemplate]);

  const validation = useMemo(
    () =>
      validateWorkflowNodes(nodes, {
        isSpendingFlow: Boolean(selectedTemplate?.is_spending_flow),
      }),
    [nodes, selectedTemplate?.is_spending_flow],
  );

  const activeNode = nodes[selectedNodeIdx] ?? null;
  const activeRunIf = useMemo(
    () => parseSimpleRunIfExpression(activeNode?.run_if_json),
    [activeNode?.run_if_json],
  );

  const updateActiveNode = (patch: Partial<ApprovalWorkflowNode>) => {
    setNodes((prev) =>
      prev.map((n, idx) => (idx === selectedNodeIdx ? { ...n, ...patch } : n)),
    );
  };

  const insertNodeAt = (index: number) => {
    const newNode = createEmptyWorkflowNode(nodes.length + 1);
    setNodes((prev) => {
      const next = [...prev];
      next.splice(index, 0, newNode);
      return next;
    });
    setSelectedNodeIdx(index);
  };

  const moveNode = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= nodes.length) return;
    setNodes((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
    setSelectedNodeIdx(target);
  };

  const duplicateNode = (index: number) => {
    const source = nodes[index];
    if (!source) return;
    const copy: ApprovalWorkflowNode = {
      ...source,
      node_key: `${source.node_key}_copy_${Math.random().toString(36).slice(2, 5)}`,
      title: `${source.title} (Bản sao)`,
    };
    setNodes((prev) => {
      const next = [...prev];
      next.splice(index + 1, 0, copy);
      return next;
    });
    setSelectedNodeIdx(index + 1);
  };

  const removeNode = (index: number) => {
    if (nodes.length <= 1) return;
    setNodes((prev) => prev.filter((_, i) => i !== index));
    setSelectedNodeIdx((prev) => Math.max(0, Math.min(prev, nodes.length - 2)));
  };

  const saveCurrentDraftVersion = async (): Promise<
    { ok: true; version: ApprovalWorkflowVersion } | { ok: false; message: string }
  > => {
    if (!selectedTemplate) {
      return { ok: false, message: "Chưa chọn mẫu quy trình." };
    }
    if (!validation.ok) {
      return { ok: false, message: validation.message };
    }
    const isExistingDraft = selectedVersion?.status === "DRAFT";
    const endpoint = isExistingDraft
      ? `/api/admin/approvals/templates/${encodeURIComponent(selectedTemplate.template_id)}/versions/${encodeURIComponent(selectedVersion.version_id)}`
      : `/api/admin/approvals/templates/${encodeURIComponent(selectedTemplate.template_id)}/versions`;
    const method = isExistingDraft ? "PATCH" : "POST";

    const res = await fetch(endpoint, {
      method,
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        ...(isExistingDraft ? {} : { version_id: null }),
        title: versionTitle.trim() || `Phiên bản nháp (${nodes.length} bước)`,
        nodes_json: validation.nodes,
      }),
    });
    const json = (await res.json().catch(() => null)) as {
      ok?: boolean;
      data?: ApprovalWorkflowVersion | { version?: ApprovalWorkflowVersion | null };
      message?: string;
    } | null;
    const savedVersion = unwrapSavedWorkflowVersion(json?.data);
    if (!res.ok || !json?.ok || !savedVersion) {
      return {
        ok: false,
        message: json?.message ?? "Không thể lưu bản nháp quy trình.",
      };
    }
    return { ok: true, version: savedVersion };
  };

  const handleSaveDraft = async (): Promise<string | null> => {
    if (!selectedTemplate || busy) return null;
    if (!validation.ok) {
      notify.error({ title: validation.message });
      return null;
    }

    setBusy(true);
    try {
      const saved = await saveCurrentDraftVersion();
      if (!saved.ok) {
        notify.error({ title: saved.message });
        return null;
      }
      notify.success({ title: `Đã lưu bản nháp v${saved.version.version_no}` });
      await loadVersionsForTemplate(selectedTemplate.template_id);
      setSelectedVersionId(saved.version.version_id);
      return saved.version.version_id;
    } catch {
      notify.error({ title: "Mất kết nối khi lưu bản nháp quy trình." });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const showDryRunProject = useMemo(() => {
    if (
      selectedTemplate?.template_code === "WORKDAY_RECONCILIATION" ||
      selectedTemplate?.template_code === "WORKER_DISPUTE"
    ) {
      return true;
    }
    return nodes.some((n) => {
      const primary = n.assignee_policy?.source as string | undefined;
      const fallback = n.fallback_assignee_policy?.source as string | undefined;
      return (
        primary === "PROJECT_MANAGER" ||
        primary === "PROJECT_ACCOUNTANT" ||
        primary === "BRANCH_MANAGER" ||
        fallback === "PROJECT_MANAGER" ||
        fallback === "PROJECT_ACCOUNTANT" ||
        fallback === "BRANCH_MANAGER"
      );
    });
  }, [nodes, selectedTemplate?.template_code]);

  const showDryRunCompensation = useMemo(() => {
    if (
      selectedTemplate?.template_code === "WORKDAY_RECONCILIATION" ||
      selectedTemplate?.template_code === "WORKER_DISPUTE"
    ) {
      return true;
    }
    return nodes.some(
      (n) =>
        n.run_if_json !== null &&
        JSON.stringify(n.run_if_json).includes("compensation_amount_vnd"),
    );
  }, [nodes, selectedTemplate?.template_code]);

  const handleDryRun = async () => {
    if (!selectedTemplate || !selectedVersionId || busy) return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/admin/approvals/templates/${encodeURIComponent(selectedTemplate.template_id)}/versions/${encodeURIComponent(selectedVersionId)}/dry-run`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            context: {
              project_id: showDryRunProject ? dryRunProjectId.trim() || null : null,
              requester_app_user_id: dryRunRequesterId || null,
              amount_vnd: Number(dryRunAmount) || 0,
              compensation_amount_vnd: showDryRunCompensation
                ? Number(dryRunCompensation) || 0
                : 0,
              settlement_mode: dryRunSettlementMode,
            },
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: ApprovalDryRunResult;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        notify.error({ title: json?.message ?? "Không chạy thử được Dry-run." });
        return;
      }
      setDryRunResult(json.data);
    } catch {
      notify.error({ title: "Mất kết nối khi chạy thử Dry-run." });
    } finally {
      setBusy(false);
    }
  };

  const handlePublish = async () => {
    if (!selectedTemplate || busy) return;
    if (!validation.ok) {
      notify.error({ title: validation.message });
      return;
    }
    setBusy(true);
    try {
      // Save current edits to a DRAFT version first so publishing from an already
      // PUBLISHED/ARCHIVED version (or with unsaved edits) never fails with 400.
      const savedDraft = await saveCurrentDraftVersion();
      if (!savedDraft.ok) {
        notify.error({ title: savedDraft.message });
        return;
      }
      const targetVersionId = savedDraft.version.version_id;
      const res = await fetch(
        `/api/admin/approvals/templates/${encodeURIComponent(selectedTemplate.template_id)}/versions/${encodeURIComponent(targetVersionId)}/publish`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({}),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: ApprovalWorkflowVersion | { version?: ApprovalWorkflowVersion | null };
        message?: string;
      } | null;
      const savedVersion = unwrapSavedWorkflowVersion(json?.data);
      if (!res.ok || !json?.ok || !savedVersion) {
        notify.error({
          title: json?.message ?? "Không thể xuất bản phiên bản quy trình.",
        });
        return;
      }
      notify.success({
        title: `Đã xuất bản v${savedVersion.version_no} cho ${selectedTemplate.name}`,
      });
      await loadVersionsForTemplate(selectedTemplate.template_id);
    } catch {
      notify.error({ title: "Mất kết nối khi xuất bản quy trình." });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleTemplateActive = async () => {
    if (!selectedTemplate || isSystemLockedTemplate || busy) return;
    const nextActive = !selectedTemplate.is_active;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/admin/approvals/templates/${encodeURIComponent(selectedTemplate.template_id)}`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ is_active: nextActive }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { template?: ApprovalTemplate };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        notify.error({
          title: json?.message ?? "Không thể cập nhật trạng thái mẫu đề xuất.",
        });
        return;
      }
      const nextTemplates = templates.map((t) =>
        t.template_id === selectedTemplate.template_id
          ? { ...t, is_active: nextActive }
          : t,
      );
      setTemplates(nextTemplates);
      notify.success({
        title: nextActive
          ? `Đã bật lại mẫu "${selectedTemplate.name}"`
          : `Đã ẩn mẫu "${selectedTemplate.name}"`,
      });
      if (!nextActive && !showInactiveTemplates) {
        const nextVisible = nextTemplates.find((t) => t.is_active);
        if (nextVisible) {
          setSelectedTemplateId(nextVisible.template_id);
          void loadVersionsForTemplate(nextVisible.template_id);
        } else {
          setShowInactiveTemplates(true);
        }
      }
    } catch {
      notify.error({ title: "Mất kết nối khi cập nhật trạng thái mẫu đề xuất." });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSelectedVersion = async () => {
    if (!selectedTemplate || !selectedVersion || !canDeleteSelectedVersion || busy) return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/admin/approvals/templates/${encodeURIComponent(selectedTemplate.template_id)}/versions/${encodeURIComponent(selectedVersion.version_id)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
          headers: { accept: "application/json" },
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { deleted?: boolean; version_no?: number };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        notify.error({
          title: json?.message ?? "Không thể xóa phiên bản này.",
        });
        setConfirmDeleteVersionId(null);
        return;
      }
      setConfirmDeleteVersionId(null);
      notify.success({
        title: `Đã xóa Phiên bản ${selectedVersion.version_no}`,
      });
      await loadVersionsForTemplate(selectedTemplate.template_id);
    } catch {
      notify.error({ title: "Mất kết nối khi xóa phiên bản quy trình." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageShell dataTestId="approval-workflow-builder">
      <PageHeader
        title="Cấu hình phê duyệt động"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={busy}
              data-testid="builder-save-draft-btn"
              onClick={() => void handleSaveDraft()}
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Lưu nháp</span>
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={busy}
              disabled={!selectedTemplate || !validation.ok}
              data-testid="builder-publish-btn"
              onClick={() => void handlePublish()}
            >
              <Rocket className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Áp dụng quy trình</span>
            </Button>
          </div>
        }
      />

      {/* Template & Version Toolbar */}
      <section className="grid grid-cols-1 gap-3 rounded-[22px] border border-border bg-surface p-4 shadow-[var(--shadow-card)] lg:grid-cols-3">
        <div className={styles.filterField}>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="builder-template-select" className={styles.filterLabel}>
              Mẫu đề xuất
            </label>
            {inactiveTemplateCount > 0 ? (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-muted">
                <input
                  type="checkbox"
                  checked={showInactiveTemplates}
                  onChange={(e) => {
                    const nextShow = e.target.checked;
                    setShowInactiveTemplates(nextShow);
                    if (!nextShow && selectedTemplate && !selectedTemplate.is_active) {
                      const nextActive = templates.find((t) => t.is_active);
                      if (nextActive) {
                        setSelectedTemplateId(nextActive.template_id);
                        void loadVersionsForTemplate(nextActive.template_id);
                      }
                    }
                  }}
                />
                <span>Hiện mẫu đã ẩn ({inactiveTemplateCount})</span>
              </label>
            ) : null}
          </div>
          <select
            id="builder-template-select"
            data-testid="builder-template-select"
            className={styles.filterControl}
            value={selectedTemplateId}
            onChange={(e) => {
              setSelectedTemplateId(e.target.value);
              void loadVersionsForTemplate(e.target.value);
            }}
          >
            {visibleTemplates.map((t) => (
              <option key={t.template_id} value={t.template_id}>
                {t.name}{t.is_active ? "" : " [Đã ẩn]"}
              </option>
            ))}
          </select>
          {selectedTemplate && !isSystemLockedTemplate ? (
            <div className="mt-1 flex items-center justify-end">
              <button
                type="button"
                disabled={busy}
                data-testid="builder-toggle-template-active-btn"
                className="text-[11px] font-medium text-muted hover:text-primary disabled:opacity-50"
                onClick={() => void handleToggleTemplateActive()}
              >
                {selectedTemplate.is_active ? "Ẩn mẫu này" : "Bật lại mẫu này"}
              </button>
            </div>
          ) : null}
        </div>

        <div className={styles.filterField}>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="builder-version-select" className={styles.filterLabel}>
              Phiên bản {loadingVersions ? "(đang tải...)" : ""}
            </label>
            {archivedVersionCount > 0 ? (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-muted">
                <input
                  type="checkbox"
                  data-testid="builder-show-archived-versions"
                  checked={showArchivedVersions}
                  onChange={(e) => {
                    const nextShow = e.target.checked;
                    setShowArchivedVersions(nextShow);
                    setConfirmDeleteVersionId(null);
                    if (!nextShow && selectedVersion?.status === "ARCHIVED") {
                      const nextLive =
                        versions.find((v) => v.status === "DRAFT") ??
                        versions.find((v) => v.status === "PUBLISHED");
                      if (nextLive) {
                        setSelectedVersionId(nextLive.version_id);
                        setVersionTitle(nextLive.title ?? "");
                        setNodes(nextLive.nodes_json);
                        setSelectedNodeIdx(0);
                      }
                    }
                  }}
                />
                <span>Hiện bản lưu trữ ({archivedVersionCount})</span>
              </label>
            ) : null}
          </div>
          <select
            id="builder-version-select"
            data-testid="builder-version-select"
            className={styles.filterControl}
            value={selectedVersionId}
            onChange={(e) => {
              const ver = versions.find((v) => v.version_id === e.target.value);
              setSelectedVersionId(e.target.value);
              setConfirmDeleteVersionId(null);
              if (ver) {
                setVersionTitle(ver.title ?? "");
                setNodes(ver.nodes_json);
                setSelectedNodeIdx(0);
              }
            }}
          >
            {visibleVersions.map((v) => (
              <option key={v.version_id} value={v.version_id}>
                Phiên bản {v.version_no} · {formatWorkflowVersionStatusLabel(v.status)}
                {v.title ? ` — ${v.title}` : ""}
              </option>
            ))}
          </select>
          {canDeleteSelectedVersion && selectedVersion ? (
            <div className="mt-1 flex items-center justify-end gap-2">
              {confirmDeleteVersionId === selectedVersion.version_id ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="builder-confirm-delete-version-btn"
                    className="text-[11px] font-semibold text-rose-600 hover:underline disabled:opacity-50"
                    onClick={() => void handleDeleteSelectedVersion()}
                  >
                    Xác nhận xóa
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="text-[11px] font-medium text-muted hover:underline"
                    onClick={() => setConfirmDeleteVersionId(null)}
                  >
                    Hủy
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  data-testid="builder-delete-version-btn"
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-600 hover:underline disabled:opacity-50"
                  onClick={() => setConfirmDeleteVersionId(selectedVersion.version_id)}
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                  <span>Xóa phiên bản này</span>
                </button>
              )}
            </div>
          ) : null}
        </div>

        <div className={styles.filterField}>
          <label htmlFor="builder-version-title" className={styles.filterLabel}>
            Tên phiên bản
          </label>
          <input
            id="builder-version-title"
            type="text"
            className={styles.filterControl}
            placeholder="VD: Quy trình duyệt mua sắm mới"
            value={versionTitle}
            onChange={(e) => setVersionTitle(e.target.value)}
          />
        </div>
      </section>

      {!validation.ok ? (
        <StatusBanner
          tone="error"
          role="alert"
          dataTestId="builder-validation-banner"
          title="Rào chắn quy trình"
        >
          <p className="text-xs">{validation.message}</p>
        </StatusBanner>
      ) : null}

      {/* Main 2-column Builder: Vertical Pipeline + Step Config */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <section
          aria-label="Các bước duyệt"
          data-testid="builder-node-pipeline"
          className="space-y-1.5 rounded-[22px] border border-border bg-surface p-4 shadow-[var(--shadow-card)]"
        >
          <div className="flex items-center justify-between gap-2 pb-1">
            <h2 className="text-sm font-semibold text-[var(--navy)]">
              Các bước duyệt ({nodes.length})
            </h2>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="builder-add-node-top"
              onClick={() => insertNodeAt(0)}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Thêm bước đầu</span>
            </Button>
          </div>

          {nodes.map((node, index) => {
            const isSelected = index === selectedNodeIdx;
            return (
              <div key={`${node.node_key}-${index}`} className="space-y-1.5">
                <div
                  data-testid={`builder-node-card-${index}`}
                  className={
                    isSelected
                      ? "rounded-xl border-2 border-primary bg-[var(--selected-bg)] px-3 py-2.5"
                      : "rounded-xl border border-border bg-surface px-3 py-2.5 hover:border-primary/40"
                  }
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      onClick={() => setSelectedNodeIdx(index)}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-surface-muted text-xs font-bold text-[var(--navy)] tabular-nums">
                          {index + 1}
                        </span>
                        <span className="text-sm font-semibold text-[var(--navy)]">
                          {node.title}
                        </span>
                        {node.requires_bod_role ? (
                          <StatusBadge tone="primary">BoD</StatusBadge>
                        ) : null}
                        {node.run_if_json ? (
                          <StatusBadge tone="info">Có điều kiện</StatusBadge>
                        ) : null}
                      </div>
                      <p className="mt-0.5 text-xs text-muted">
                        {APPROVAL_NODE_TYPE_LABELS[node.node_type]} ·{" "}
                        {node.assignee_policy
                          ? (() => {
                              const baseLabel =
                                APPROVAL_ASSIGNEE_SOURCE_LABELS[
                                  node.assignee_policy.source as UiApprovalAssigneeSource
                                ] ?? node.assignee_policy.source;
                              if (
                                node.assignee_policy.source === "DEPARTMENT_HEAD" &&
                                node.assignee_policy.department_code
                              ) {
                                const dept = (directory.departments ?? []).find(
                                  (d) =>
                                    d.code.toUpperCase() ===
                                    node.assignee_policy?.department_code?.toUpperCase(),
                                );
                                return `${baseLabel} (${dept ? dept.name : node.assignee_policy.department_code})`;
                              }
                              return baseLabel;
                            })()
                          : "Hệ thống AI"}
                      </p>
                    </button>

                    <div className="flex items-center gap-0.5 shrink-0">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Đưa bước ${index + 1} lên trên`}
                        disabled={index === 0}
                        onClick={() => moveNode(index, -1)}
                      >
                        <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Đưa bước ${index + 1} xuống dưới`}
                        disabled={index === nodes.length - 1}
                        onClick={() => moveNode(index, 1)}
                      >
                        <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Nhân bản bước ${index + 1}`}
                        onClick={() => duplicateNode(index)}
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Xóa bước ${index + 1}`}
                        disabled={nodes.length <= 1}
                        onClick={() => removeNode(index)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                </div>

                <div className="flex justify-center">
                  <button
                    type="button"
                    data-testid={`builder-insert-after-${index}`}
                    className="inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2.5 py-0.5 text-[11px] font-medium text-muted hover:border-primary hover:text-primary"
                    onClick={() => insertNodeAt(index + 1)}
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    <span>Thêm bước</span>
                  </button>
                </div>
              </div>
            );
          })}
        </section>

        {/* Selected Step Configuration Panel */}
        <section
          aria-label="Thiết lập bước"
          data-testid="builder-node-config"
          className="space-y-3 rounded-[22px] border border-border bg-surface p-4 shadow-[var(--shadow-card)] self-start"
        >
          <h2 className="text-sm font-semibold text-[var(--navy)]">
            Thiết lập bước #{selectedNodeIdx + 1}
          </h2>

          {activeNode ? (
            <div className="space-y-3">
              {/* Essential fields: Title + Type */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className={styles.filterField}>
                  <label htmlFor="node-title" className={styles.filterLabel}>
                    Tên bước
                  </label>
                  <input
                    id="node-title"
                    type="text"
                    className={styles.filterControl}
                    value={activeNode.title}
                    onChange={(e) => updateActiveNode({ title: e.target.value })}
                  />
                </div>

                <div className={styles.filterField}>
                  <label htmlFor="node-type" className={styles.filterLabel}>
                    Loại bước
                  </label>
                  <select
                    id="node-type"
                    className={styles.filterControl}
                    value={activeNode.node_type}
                    onChange={(e) => {
                      const nextType = e.target.value as ApprovalNodeType;
                      updateActiveNode({
                        node_type: nextType,
                        requires_bod_role:
                          nextType === "APPROVAL" ? activeNode.requires_bod_role : false,
                      });
                    }}
                  >
                    {APPROVAL_NODE_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {APPROVAL_NODE_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Essential primary assignee */}
              {activeNode.node_type !== "AI_PRECHECK" ? (
                <AssigneePolicyEditor
                  idPrefix={`node-${selectedNodeIdx}-primary`}
                  label="Người duyệt / xử lý chính"
                  policy={activeNode.assignee_policy}
                  directory={directory}
                  onChange={(next) => updateActiveNode({ assignee_policy: next })}
                />
              ) : null}

              {/* Essential checkboxes */}
              <div className="flex flex-wrap gap-4">
                <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                  <input
                    type="checkbox"
                    data-testid="builder-node-bod-checkbox"
                    checked={activeNode.requires_bod_role}
                    disabled={activeNode.node_type !== "APPROVAL"}
                    onChange={(e) =>
                      updateActiveNode({ requires_bod_role: e.target.checked })
                    }
                  />
                  <span>Bước duyệt của Ban Giám đốc (BoD)</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={activeNode.forbid_self_approval ?? true}
                    onChange={(e) =>
                      updateActiveNode({ forbid_self_approval: e.target.checked })
                    }
                  />
                  <span>Không cho người gửi tự duyệt</span>
                </label>
              </div>

              {/* Collapsible Advanced Options */}
              <details
                data-testid="builder-advanced-options"
                className="rounded-xl border border-border bg-surface-muted/50 p-3"
              >
                <summary className="cursor-pointer select-none text-xs font-semibold text-[var(--navy)]">
                  Tùy chọn nâng cao (người thay thế, điều kiện, hạn duyệt)
                  {activeNode.run_if_json ||
                  activeNode.fallback_assignee_policy ||
                  activeNode.sla_hours
                    ? " · Đang có thiết lập"
                    : ""}
                </summary>
                <div className="mt-3 space-y-3">
                  {activeNode.node_type !== "AI_PRECHECK" ? (
                    <AssigneePolicyEditor
                      idPrefix={`node-${selectedNodeIdx}-fallback`}
                      label="Người duyệt thay thế (khi thiếu người chính)"
                      policy={activeNode.fallback_assignee_policy}
                      allowNone
                      directory={directory}
                      onChange={(next) =>
                        updateActiveNode({ fallback_assignee_policy: next })
                      }
                    />
                  ) : null}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className={styles.filterField}>
                      <label htmlFor="node-consensus" className={styles.filterLabel}>
                        Cách duyệt khi có nhiều người
                      </label>
                      <select
                        id="node-consensus"
                        className={styles.filterControl}
                        value={activeNode.consensus_mode}
                        onChange={(e) =>
                          updateActiveNode({
                            consensus_mode: e.target.value as ApprovalConsensusMode,
                          })
                        }
                      >
                        {APPROVAL_CONSENSUS_MODES.map((m) => (
                          <option key={m} value={m}>
                            {APPROVAL_CONSENSUS_LABELS[m]}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className={styles.filterField}>
                      <label htmlFor="node-resubmit" className={styles.filterLabel}>
                        Khi nộp lại sau yêu cầu sửa
                      </label>
                      <select
                        id="node-resubmit"
                        className={styles.filterControl}
                        value={activeNode.resubmit_mode}
                        onChange={(e) =>
                          updateActiveNode({
                            resubmit_mode: e.target.value as ApprovalResubmitMode,
                          })
                        }
                      >
                        {APPROVAL_RESUBMIT_MODES.map((r) => (
                          <option key={r} value={r}>
                            {APPROVAL_RESUBMIT_LABELS[r]}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className={styles.filterField}>
                      <label htmlFor="node-sla" className={styles.filterLabel}>
                        Hạn xử lý (giờ)
                      </label>
                      <input
                        id="node-sla"
                        type="number"
                        min={1}
                        max={720}
                        placeholder="Không giới hạn"
                        className={styles.filterControl}
                        value={activeNode.sla_hours ?? ""}
                        onChange={(e) =>
                          updateActiveNode({
                            sla_hours: e.target.value
                              ? Math.max(1, Math.min(720, Math.round(Number(e.target.value))))
                              : null,
                          })
                        }
                      />
                    </div>

                    <div className={styles.filterField}>
                      <label htmlFor="node-key" className={styles.filterLabel}>
                        Mã kỹ thuật của bước
                      </label>
                      <input
                        id="node-key"
                        type="text"
                        className={styles.filterControl}
                        value={activeNode.node_key}
                        onChange={(e) => updateActiveNode({ node_key: e.target.value })}
                      />
                    </div>
                  </div>

                  {/* Run-if visual picker */}
                  <div className="space-y-2 rounded-xl border border-border bg-surface p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--navy)]">
                        Điều kiện chạy bước
                      </span>
                      {activeNode.run_if_json ? (
                        <button
                          type="button"
                          className="text-xs font-medium text-primary hover:underline"
                          onClick={() => updateActiveNode({ run_if_json: null })}
                        >
                          Xóa điều kiện
                        </button>
                      ) : null}
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <select
                        aria-label="Trường điều kiện"
                        className={styles.filterControl}
                        value={activeRunIf?.field ?? ""}
                        onChange={(e) => {
                          const f = e.target.value;
                          if (!f) {
                            updateActiveNode({ run_if_json: null });
                            return;
                          }
                          updateActiveNode({
                            run_if_json: buildRunIfExpression(
                              f,
                              activeRunIf?.op ?? ">",
                              activeRunIf?.value ?? "0",
                            ),
                          });
                        }}
                      >
                        <option value="">Luôn chạy</option>
                        {RUN_IF_FIELD_OPTIONS.map((opt) => (
                          <option key={opt.field} value={opt.field}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Toán tử điều kiện"
                        className={styles.filterControl}
                        value={activeRunIf?.op ?? ">"}
                        disabled={!activeRunIf?.field}
                        onChange={(e) => {
                          if (!activeRunIf?.field) return;
                          updateActiveNode({
                            run_if_json: buildRunIfExpression(
                              activeRunIf.field,
                              e.target.value as "==" | "!=" | ">" | ">=" | "<" | "<=",
                              activeRunIf.value,
                            ),
                          });
                        }}
                      >
                        {RUN_IF_OP_OPTIONS.map((opt) => (
                          <option key={opt.op} value={opt.op}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        aria-label="Giá trị so sánh"
                        className={styles.filterControl}
                        placeholder="Giá trị (VD: 0)"
                        value={activeRunIf?.value ?? ""}
                        disabled={!activeRunIf?.field}
                        onChange={(e) => {
                          if (!activeRunIf?.field) return;
                          updateActiveNode({
                            run_if_json: buildRunIfExpression(
                              activeRunIf.field,
                              activeRunIf.op,
                              e.target.value,
                            ),
                          });
                        }}
                      />
                    </div>
                  </div>
                </div>
              </details>
            </div>
          ) : (
            <p className="text-xs text-muted">Chọn một bước ở cột trái để thiết lập.</p>
          )}
        </section>
      </div>

      {/* Simulation Panel */}
      <section
        aria-label="Kiểm tra thử luồng duyệt"
        data-testid="builder-dry-run-panel"
        className="space-y-3 rounded-[22px] border border-border bg-surface p-4 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[var(--navy)]">
              Kiểm tra thử luồng duyệt
            </h2>
            <p className="text-xs text-muted">
              Chọn người gửi mẫu để xem trước ai sẽ nhận duyệt ở từng bước trước khi áp dụng.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={busy}
            disabled={!selectedVersionId}
            data-testid="builder-dry-run-btn"
            onClick={() => void handleDryRun()}
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Kiểm tra thử</span>
          </Button>
        </div>

        <div
          className={
            showDryRunProject && showDryRunCompensation
              ? "grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5"
              : showDryRunProject || showDryRunCompensation
                ? "grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4"
                : "grid grid-cols-1 gap-2.5 sm:grid-cols-3"
          }
        >
          <div className={styles.filterField}>
            <label htmlFor="dryrun-requester" className={styles.filterLabel}>
              Người đề xuất
            </label>
            <select
              id="dryrun-requester"
              className={styles.filterControl}
              value={dryRunRequesterId}
              onChange={(e) => setDryRunRequesterId(e.target.value)}
            >
              {directory.users.map((u) => (
                <option key={u.app_user_id} value={u.app_user_id}>
                  {u.display_name || u.app_user_id}
                </option>
              ))}
            </select>
          </div>
          {showDryRunProject ? (
            <div className={styles.filterField}>
              <label htmlFor="dryrun-project" className={styles.filterLabel}>
                Dự án (không bắt buộc)
              </label>
              <select
                id="dryrun-project"
                data-testid="dryrun-project-select"
                className={styles.filterControl}
                value={dryRunProjectId}
                onChange={(e) => setDryRunProjectId(e.target.value)}
              >
                <option value="">-- Không chọn dự án --</option>
                {initialProjects.map((p) => (
                  <option key={p.project_id} value={p.project_id}>
                    {p.display_name} ({p.project_id})
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div className={styles.filterField}>
            <label htmlFor="dryrun-amount" className={styles.filterLabel}>
              Số tiền đề xuất (VNĐ)
            </label>
            <input
              id="dryrun-amount"
              type="number"
              className={styles.filterControl}
              value={dryRunAmount}
              onChange={(e) => setDryRunAmount(e.target.value)}
            />
          </div>
          {showDryRunCompensation ? (
            <div className={styles.filterField}>
              <label htmlFor="dryrun-comp" className={styles.filterLabel}>
                Tiền chi bù (VNĐ)
              </label>
              <input
                id="dryrun-comp"
                data-testid="dryrun-comp-input"
                type="number"
                className={styles.filterControl}
                value={dryRunCompensation}
                onChange={(e) => setDryRunCompensation(e.target.value)}
              />
            </div>
          ) : null}
          <div className={styles.filterField}>
            <label htmlFor="dryrun-settlement" className={styles.filterLabel}>
              Chế độ hoàn ứng
            </label>
            <select
              id="dryrun-settlement"
              className={styles.filterControl}
              value={dryRunSettlementMode}
              onChange={(e) => setDryRunSettlementMode(e.target.value)}
            >
              <option value="RECEIPT_SETTLEMENT">Hoàn hóa đơn</option>
              <option value="NONE">Không hoàn hóa đơn</option>
            </select>
          </div>
        </div>

        {dryRunResult ? (
          <div
            data-testid="builder-dry-run-results"
            className="space-y-2 border-t border-border pt-3"
          >
            {dryRunResult.steps.map((step) => {
              const fallbackNotice =
                step.assignees
                  .map((a) => formatDryRunFallbackNotice(a.resolved_source_kind))
                  .find((msg): msg is string => Boolean(msg)) ?? null;
              return (
                <div
                  key={step.node_key}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-muted px-3 py-2 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-[var(--navy)]">
                        #{step.node_position} {step.title}
                      </span>
                      <StatusBadge tone={step.will_run ? "success" : "neutral"}>
                        {step.will_run
                          ? "Sẽ chạy"
                          : `Bỏ qua · ${formatDryRunSkipReason(step.skip_reason)}`}
                      </StatusBadge>
                      {step.requires_bod_role ? (
                        <StatusBadge tone="primary">BoD</StatusBadge>
                      ) : null}
                      {fallbackNotice ? (
                        <StatusBadge tone="warning">{fallbackNotice}</StatusBadge>
                      ) : null}
                    </div>
                    {step.assignees.length > 0 ? (
                      <p className="text-foreground">
                        Người duyệt:{" "}
                        {step.assignees
                          .map(
                            (a) =>
                              `${a.display_name || a.app_user_id}${
                                a.employee_code ? ` (${a.employee_code})` : ""
                              }${a.delegated_from_app_user_id ? " [Ủy quyền]" : ""}`,
                          )
                          .join(", ")}
                      </p>
                    ) : step.will_run ? (
                      <p className="text-rose-600 dark:text-rose-300">
                        Chưa tìm thấy người duyệt phù hợp cho bước này.
                      </p>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </section>
    </PageShell>
  );
}
