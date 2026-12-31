"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  Banknote,
  CalendarClock,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Users,
} from "lucide-react";

import type {
  PayslipBatchKind,
  PayslipPayoutChannel,
  PayslipPayoutScope,
  ProjectPayPeriod,
  WeeklyCandidateItem,
  WeeklyCandidatesListResult,
  WeeklyNominationRecord,
  WorkdayActorAccess,
  WorkdayPayslipBatch,
  WorkdayPayslipBatchDetailResult,
  WorkdayPayslipBatchStatus,
  WorkdayReconPeriod,
} from "@/lib/workday-payroll/contract";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";
import { EmptyState } from "@/components/reporting/empty-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import { WorkerPayrollModeSwitchDialog } from "./worker-payroll-mode-switch-dialog";
import { WorkdayPayrollEvidencePanel } from "./workday-payroll-evidence-panel";
import {
  buildPayslipPrintUrl,
  buildPayslipSignSheetUrl,
  canSwitchWorkerPayrollMode,
  filterPayslipBatchesForQueue,
  formatProofProgressLabel,
  formatVndDecimalText,
  formatWorkdayNumeric,
  payslipBatchStatusBadgeMeta,
  weeklyNominationStatusBadgeMeta,
  type WorkdayProjectOption,
} from "./workday-payroll-ui-model";
import styles from "./workday-payroll.module.css";

type NominationDraftRow = {
  selected: boolean;
  submitted_work_hours: string;
  submitted_workdays: string;
  pm_guaranteed: boolean;
  pm_guarantee_note: string;
};

type BuilderRowDraft = {
  worker_entry_id: string;
  display_name: string;
  employee_code: string;
  total_work_hours: string;
  total_workdays: string;
  base_salary_vnd: string;
  overtime_salary_vnd: string;
  allowance_bonus_vnd: string;
  other_deduction_vnd: string;
  payout_channel: PayslipPayoutChannel;
  holdback_warning_codes: string[];
  pm_guaranteed: boolean;
  pm_guarantee_note: string;
};

export function WorkdayPayrollWeeklyTab({
  access,
  periods,
  selectedPeriodId,
  onSelectPeriodId,
  projects,
  initialProjectId = null,
  initialNominations = null,
  initialBatches = null,
  initialDetail = null,
  initialCandidates = null,
}: {
  access: WorkdayActorAccess;
  periods: readonly WorkdayReconPeriod[];
  selectedPeriodId: string;
  onSelectPeriodId: (periodId: string) => void;
  projects: readonly WorkdayProjectOption[];
  initialProjectId?: string | null;
  initialNominations?: WeeklyNominationRecord[] | null;
  initialBatches?: WorkdayPayslipBatch[] | null;
  initialDetail?: WorkdayPayslipBatchDetailResult | null;
  initialCandidates?: WeeklyCandidatesListResult | null;
}) {
  const notify = useNotify();
  const timesheetInputRef = useRef<HTMLInputElement | null>(null);

  const canSubmitNomination = access.managed_project_ids.length > 0;
  const canSwitchMode = canSwitchWorkerPayrollMode(access);

  // Queue Filters (Default: Cần xử lý)
  const [onlyNeedsAction, setOnlyNeedsAction] = useState<boolean>(true);
  const [batchKindFilter, setBatchKindFilter] = useState<"ALL" | PayslipBatchKind>("ALL");
  const [projectFilter, setProjectFilter] = useState<string>(initialProjectId ?? "");
  const [statusFilter, setStatusFilter] = useState<"" | WorkdayPayslipBatchStatus>("");

  // Data Lists
  const [payPeriods, setPayPeriods] = useState<ProjectPayPeriod[]>([]);
  const [nominations, setNominations] = useState<WeeklyNominationRecord[]>(
    initialNominations ?? [],
  );
  const [batches, setBatches] = useState<WorkdayPayslipBatch[]>(initialBatches ?? []);
  const [selectedBatchId, setSelectedBatchId] = useState<string>(
    initialDetail?.batch.payslip_batch_id ?? initialBatches?.[0]?.payslip_batch_id ?? "",
  );
  const [detail, setDetail] = useState<WorkdayPayslipBatchDetailResult | null>(
    initialDetail,
  );
  const [loading, setLoading] = useState(
    initialNominations === null && initialBatches === null,
  );
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // PM Nomination Drawer / Panel
  const [nomPanelOpen, setNomPanelOpen] = useState(Boolean(initialCandidates));
  const [nomProjectId, setNomProjectId] = useState<string>(
    initialCandidates?.project.project_id ??
      initialProjectId ??
      access.managed_project_ids[0] ??
      projects[0]?.project_id ??
      "",
  );
  const [nomSubperiodId, setNomSubperiodId] = useState<string>(
    initialCandidates?.subperiod.subperiod_id ?? "",
  );
  const [candidatesData, setCandidatesData] =
    useState<WeeklyCandidatesListResult | null>(initialCandidates);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [showBlocked, setShowBlocked] = useState(true);
  const [candidateSearch, setCandidateSearch] = useState("");
  const [draftRows, setDraftRows] = useState<Record<string, NominationDraftRow>>({});
  const [pmAccuracyConfirmed, setPmAccuracyConfirmed] = useState(false);
  const [pmNote, setPmNote] = useState("");
  const [timesheetFiles, setTimesheetFiles] = useState<File[]>([]);

  // Accountant Return Nomination Dialog
  const [returnTarget, setReturnTarget] = useState<WeeklyNominationRecord | null>(null);
  const [returnReason, setReturnReason] = useState("");

  // Accountant Inline Weekly Payslip Builder Dialog
  const [builderNomination, setBuilderNomination] =
    useState<WeeklyNominationRecord | null>(null);
  const [builderPayoutScope, setBuilderPayoutScope] =
    useState<PayslipPayoutScope>("PM_HANDOVER");
  const [builderRows, setBuilderRows] = useState<BuilderRowDraft[]>([]);

  // Mode Switch Dialog target
  const [modeSwitchTarget, setModeSwitchTarget] = useState<{
    workerEntryId: string;
    displayName: string;
  } | null>(null);

  // Mark Paid Dialog (supports multi-UNC)
  const [markPaidOpen, setMarkPaidOpen] = useState(false);
  const [markPaidFiles, setMarkPaidFiles] = useState<File[]>([]);
  const [markPaidNote, setMarkPaidNote] = useState("");

  const activePeriod = useMemo(
    () => periods.find((p) => p.period_id === selectedPeriodId) ?? null,
    [periods, selectedPeriodId],
  );

  const availableSubperiods = useMemo(() => {
    const out: Array<{
      subperiod_id: string;
      label: string;
      period_month: string;
      start_date: string;
      end_date: string;
      status: string;
    }> = [];
    for (const pp of payPeriods) {
      if (nomProjectId && pp.project_id !== nomProjectId) continue;
      for (const sp of pp.subperiods ?? []) {
        out.push({
          subperiod_id: sp.subperiod_id,
          label: sp.label,
          period_month: pp.period_month,
          start_date: sp.start_date,
          end_date: sp.end_date,
          status: sp.status,
        });
      }
    }
    return out;
  }, [payPeriods, nomProjectId]);

  const loadDetail = useCallback(async (payslipBatchId: string) => {
    if (!payslipBatchId) {
      setDetail(null);
      return;
    }
    try {
      const res = await fetch(
        `/api/workday-payroll/payslips/${encodeURIComponent(payslipBatchId)}`,
        { method: "GET", credentials: "same-origin", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: WorkdayPayslipBatchDetailResult;
      } | null;
      if (res.ok && json?.ok && json.data) {
        setDetail(json.data);
      }
    } catch {
      // ignore transient error
    }
  }, []);

  const reloadAll = useCallback(
    async (preferredBatchId?: string) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const nomSp = new URLSearchParams();
        if (projectFilter) nomSp.set("project_id", projectFilter);
        const batchSp = new URLSearchParams();
        if (selectedPeriodId) batchSp.set("period_id", selectedPeriodId);
        if (projectFilter) batchSp.set("project_id", projectFilter);
        const cycleSp = new URLSearchParams();
        if (nomProjectId) cycleSp.set("project_id", nomProjectId);

        const [nomRes, batchRes, cycleRes] = await Promise.all([
          fetch(`/api/workday-payroll/weekly-nominations?${nomSp.toString()}`, {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
          }),
          fetch(`/api/workday-payroll/payslips?${batchSp.toString()}`, {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
          }),
          fetch(`/api/workday-payroll/project-cycles?${cycleSp.toString()}`, {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
          }),
        ]);

        const nomJson = (await nomRes.json().catch(() => null)) as {
          ok?: boolean;
          data?: { nominations?: WeeklyNominationRecord[] };
        } | null;
        if (nomRes.ok && nomJson?.ok) {
          setNominations(nomJson.data?.nominations ?? []);
        }

        const cycleJson = (await cycleRes.json().catch(() => null)) as {
          ok?: boolean;
          data?: { periods?: ProjectPayPeriod[] };
        } | null;
        if (cycleRes.ok && cycleJson?.ok) {
          setPayPeriods(cycleJson.data?.periods ?? []);
        }

        const batchJson = (await batchRes.json().catch(() => null)) as {
          ok?: boolean;
          data?: { batches?: WorkdayPayslipBatch[] };
        } | null;
        if (batchRes.ok && batchJson?.ok) {
          const list = batchJson.data?.batches ?? [];
          setBatches(list);
          const nextId =
            preferredBatchId && list.some((b) => b.payslip_batch_id === preferredBatchId)
              ? preferredBatchId
              : list[0]?.payslip_batch_id ?? "";
          setSelectedBatchId(nextId);
          if (nextId) await loadDetail(nextId);
          else setDetail(null);
        }
      } catch {
        setErrorMsg("Mất kết nối máy chủ khi tải dữ liệu Lương tuần & Chứng từ.");
      } finally {
        setLoading(false);
      }
    },
    [projectFilter, selectedPeriodId, nomProjectId, loadDetail],
  );

  useEffect(() => {
    if (initialNominations !== null || initialBatches !== null) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void reloadAll();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [initialNominations, initialBatches, reloadAll]);

  const loadCandidates = useCallback(
    async (projectId: string, subperiodId: string) => {
      if (!projectId || !subperiodId) {
        setCandidatesData(null);
        return;
      }
      setLoadingCandidates(true);
      setErrorMsg(null);
      try {
        const sp = new URLSearchParams({
          project_id: projectId,
          subperiod_id: subperiodId,
        });
        const res = await fetch(
          `/api/workday-payroll/weekly-nominations/candidates?${sp.toString()}`,
          { method: "GET", credentials: "same-origin", cache: "no-store" },
        );
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: WeeklyCandidatesListResult;
          message?: string;
        } | null;
        if (!res.ok || !json?.ok || !json.data) {
          setErrorMsg(
            json?.message ?? "Không tải được danh sách NLĐ đủ điều kiện Lương tuần.",
          );
          return;
        }
        setCandidatesData(json.data);
        const nextDrafts: Record<string, NominationDraftRow> = {};
        for (const c of json.data.candidates) {
          nextDrafts[c.worker_entry_id] = {
            selected: false,
            submitted_work_hours: String(c.bcc_subperiod_hours ?? 48),
            submitted_workdays: String(c.bcc_subperiod_workdays ?? 6),
            pm_guaranteed: false,
            pm_guarantee_note: "",
          };
        }
        setDraftRows(nextDrafts);
      } catch {
        setErrorMsg("Mất kết nối máy chủ khi tải ứng viên Lương tuần.");
      } finally {
        setLoadingCandidates(false);
      }
    },
    [],
  );

  const filteredCandidates = useMemo(() => {
    const list = candidatesData?.candidates ?? [];
    const q = candidateSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter((c) =>
      [c.display_name, c.employee_code ?? "", c.worker_code ?? "", c.recruiter_display_name ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [candidatesData, candidateSearch]);

  const eligibleCandidates = useMemo(
    () => filteredCandidates.filter((c) => c.eligibility_group === "ELIGIBLE"),
    [filteredCandidates],
  );
  const holdbackCandidates = useMemo(
    () => filteredCandidates.filter((c) => c.eligibility_group === "WARNING_HOLDBACK"),
    [filteredCandidates],
  );
  const blockedCandidates = useMemo(
    () => filteredCandidates.filter((c) => c.eligibility_group === "BLOCKED"),
    [filteredCandidates],
  );

  const selectedCandidates = useMemo(() => {
    const list = candidatesData?.candidates ?? [];
    return list.filter(
      (c) =>
        c.eligibility_group !== "BLOCKED" &&
        draftRows[c.worker_entry_id]?.selected === true,
    );
  }, [candidatesData, draftRows]);

  const handleSubmitNomination = async () => {
    if (!nomProjectId || !nomSubperiodId) {
      setErrorMsg("Vui lòng chọn Dự án và Tuần con.");
      return;
    }
    if (selectedCandidates.length === 0) {
      setErrorMsg("Vui lòng chọn ít nhất 1 NLĐ để đề xuất Lương tuần.");
      return;
    }
    if (!pmAccuracyConfirmed) {
      setErrorMsg("Vui lòng tích cam kết tính chính xác của bảng công trước khi gửi.");
      return;
    }

    const payloadRows = [];
    for (const c of selectedCandidates) {
      const draft = draftRows[c.worker_entry_id];
      const isHoldback = c.eligibility_group === "WARNING_HOLDBACK";
      if (isHoldback && !draft?.pm_guaranteed) {
        setErrorMsg(
          `NLĐ ${c.display_name} có cảnh báo gối công — bắt buộc tích “QLDA bảo lãnh” và ghi chú.`,
        );
        return;
      }
      payloadRows.push({
        worker_entry_id: c.worker_entry_id,
        submitted_work_hours: Number(draft?.submitted_work_hours ?? 0),
        submitted_workdays: Number(draft?.submitted_workdays ?? 0),
        pm_guaranteed: Boolean(draft?.pm_guaranteed),
        pm_guarantee_note: draft?.pm_guarantee_note?.trim() || null,
      });
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      let res: Response;
      if (timesheetFiles.length > 0) {
        const fd = new FormData();
        fd.append("project_id", nomProjectId);
        fd.append("subperiod_id", nomSubperiodId);
        fd.append("pm_accuracy_confirmed", "true");
        fd.append("rows", JSON.stringify(payloadRows));
        if (pmNote.trim()) fd.append("pm_note", pmNote.trim());
        for (const f of timesheetFiles) fd.append("attachments", f);
        res = await fetch("/api/workday-payroll/weekly-nominations", {
          method: "POST",
          credentials: "same-origin",
          body: fd,
        });
      } else {
        res = await fetch("/api/workday-payroll/weekly-nominations", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            project_id: nomProjectId,
            subperiod_id: nomSubperiodId,
            pm_accuracy_confirmed: true,
            pm_note: pmNote.trim() || null,
            rows: payloadRows,
          }),
        });
      }
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { nomination?: WeeklyNominationRecord };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể gửi danh sách đề xuất Lương tuần.");
        return;
      }
      notify.success({
        title: `Đã gửi đề xuất Lương tuần (${json.data?.nomination?.nomination_code ?? ""})`,
        description: `Gồm ${payloadRows.length} NLĐ chuyển Kế toán lập bảng lương.`,
      });
      setNomPanelOpen(false);
      setPmAccuracyConfirmed(false);
      setPmNote("");
      setTimesheetFiles([]);
      if (timesheetInputRef.current) timesheetInputRef.current.value = "";
      await reloadAll();
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi gửi đề xuất Lương tuần.");
    } finally {
      setBusy(false);
    }
  };

  const handleReturnNomination = async () => {
    if (!returnTarget || returnReason.trim().length < 3) {
      setErrorMsg("Vui lòng nhập lý do trả lại tối thiểu 3 ký tự.");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/weekly-nominations/${encodeURIComponent(returnTarget.nomination_id)}/return`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ return_reason: returnReason.trim() }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể trả lại đề xuất cho QLDA.");
        return;
      }
      notify.success({ title: `Đã trả lại ${returnTarget.nomination_code} cho QLDA` });
      setReturnTarget(null);
      setReturnReason("");
      await reloadAll();
    } catch {
      setErrorMsg("Mất kết nối khi trả lại đề xuất.");
    } finally {
      setBusy(false);
    }
  };

  const openWeeklyPayslipBuilder = (nom: WeeklyNominationRecord) => {
    setBuilderNomination(nom);
    setBuilderPayoutScope("PM_HANDOVER");
    setBuilderRows(
      (nom.rows ?? []).map((r) => ({
        worker_entry_id: r.worker_entry_id,
        display_name: r.display_name || r.worker_entry_id,
        employee_code: r.employee_code || r.worker_code || "—",
        total_work_hours: String(r.submitted_work_hours ?? 0),
        total_workdays: String(r.submitted_workdays ?? 0),
        base_salary_vnd: "0",
        overtime_salary_vnd: "0",
        allowance_bonus_vnd: "0",
        other_deduction_vnd: "0",
        payout_channel: "PM_HANDOVER",
        holdback_warning_codes: r.holdback_warning_codes ?? [],
        pm_guaranteed: Boolean(r.pm_guaranteed),
        pm_guarantee_note: r.pm_guarantee_note ?? "",
      })),
    );
  };

  const handleCreateWeeklyPayslip = async () => {
    if (!builderNomination) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const payloadRows = builderRows.map((r) => {
        const base = Math.max(0, Math.round(Number(r.base_salary_vnd) || 0));
        const ot = Math.max(0, Math.round(Number(r.overtime_salary_vnd) || 0));
        const allowance = Math.max(0, Math.round(Number(r.allowance_bonus_vnd) || 0));
        const ded = Math.max(0, Math.round(Number(r.other_deduction_vnd) || 0));
        const gross = base + ot + allowance;
        const net = Math.max(0, gross - ded);
        return {
          worker_entry_id: r.worker_entry_id,
          total_work_hours: Number(r.total_work_hours) || 0,
          total_workdays: Number(r.total_workdays) || 0,
          base_salary_vnd: base,
          overtime_salary_vnd: ot,
          allowance_bonus_vnd: allowance,
          gross_income_vnd: gross,
          other_deduction_vnd: ded,
          net_pay_vnd: net,
          payout_channel: r.payout_channel,
          pm_guaranteed: r.pm_guaranteed,
          pm_guarantee_note: r.pm_guarantee_note || null,
        };
      });

      const res = await fetch(
        `/api/workday-payroll/weekly-nominations/${encodeURIComponent(builderNomination.nomination_id)}/create-payslip`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            project_id: builderNomination.project_id,
            subperiod_id: builderNomination.subperiod_id,
            payout_scope: builderPayoutScope,
            rows: payloadRows,
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { batch?: WorkdayPayslipBatch };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data?.batch) {
        setErrorMsg(json?.message ?? "Không thể tạo lô Bảng lương tuần.");
        return;
      }
      notify.success({
        title: `Đã lập Bảng lương tuần (${builderNomination.subperiod_label})`,
        description: "Bạn có thể Xuất Excel Bảng kê, In A4 Giấy ký nhận hoặc Phát hành ngay.",
      });
      const createdId = json.data.batch.payslip_batch_id;
      setBuilderNomination(null);
      await reloadAll(createdId);
    } catch {
      setErrorMsg("Mất kết nối khi tạo bảng lương tuần.");
    } finally {
      setBusy(false);
    }
  };

  const handlePublishBatch = async (payslipBatchId: string) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/payslips/${encodeURIComponent(payslipBatchId)}/publish`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({}),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể phát hành bảng lương.");
        return;
      }
      notify.success({ title: "Đã phát hành bảng lương" });
      await reloadAll(payslipBatchId);
    } catch {
      setErrorMsg("Mất kết nối khi phát hành bảng lương.");
    } finally {
      setBusy(false);
    }
  };

  const handleMarkPaidBatch = async () => {
    const target = detail?.batch;
    if (!target) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const fd = new FormData();
      if (markPaidNote.trim()) fd.append("payment_note", markPaidNote.trim());
      for (const f of markPaidFiles) fd.append("files", f);
      const res = await fetch(
        `/api/workday-payroll/payslips/${encodeURIComponent(target.payslip_batch_id)}/mark-paid`,
        {
          method: "POST",
          credentials: "same-origin",
          body: fd,
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể xác nhận chi lương (PAID).");
        return;
      }
      notify.success({ title: "Đã xác nhận chi lương (PAID)" });
      setMarkPaidOpen(false);
      setMarkPaidFiles([]);
      setMarkPaidNote("");
      await reloadAll(target.payslip_batch_id);
    } catch {
      setErrorMsg("Mất kết nối khi xác nhận chi lương.");
    } finally {
      setBusy(false);
    }
  };

  const filteredBatches = useMemo(
    () =>
      filterPayslipBatchesForQueue(batches, {
        onlyNeedsAction,
        batchKind: batchKindFilter,
        projectId: projectFilter,
        status: statusFilter,
      }),
    [batches, onlyNeedsAction, batchKindFilter, projectFilter, statusFilter],
  );

  const activeBatch =
    detail?.batch ??
    filteredBatches.find((b) => b.payslip_batch_id === selectedBatchId) ??
    filteredBatches[0] ??
    null;

  const updateDraft = (
    entryId: string,
    patch: Partial<NominationDraftRow>,
  ) => {
    setDraftRows((prev) => {
      const base: NominationDraftRow = prev[entryId] ?? {
        selected: false,
        submitted_work_hours: "48",
        submitted_workdays: "6",
        pm_guaranteed: false,
        pm_guarantee_note: "",
      };
      return {
        ...prev,
        [entryId]: {
          ...base,
          ...patch,
        },
      };
    });
  };

  const renderCandidateSection = (
    title: string,
    tone: "success" | "warning" | "danger",
    items: readonly WeeklyCandidateItem[],
    testId: string,
  ) => (
    <div
      className="rounded-xl border border-border bg-surface p-3 space-y-2"
      data-testid={testId}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-[var(--navy)]">{title}</span>
        <StatusBadge tone={tone}>{items.length} NLĐ</StatusBadge>
      </div>
      {items.length === 0 ? (
        <p className="text-xs text-muted">Không có NLĐ trong nhóm này.</p>
      ) : (
        <div className="divide-y divide-border/60">
          {items.map((c) => {
            const draft = draftRows[c.worker_entry_id] ?? {
              selected: false,
              submitted_work_hours: String(c.bcc_subperiod_hours ?? 48),
              submitted_workdays: String(c.bcc_subperiod_workdays ?? 6),
              pm_guaranteed: false,
              pm_guarantee_note: "",
            };
            const isBlocked = c.eligibility_group === "BLOCKED";
            const isHoldback = c.eligibility_group === "WARNING_HOLDBACK";
            return (
              <div
                key={c.worker_entry_id}
                data-testid={`wp-weekly-cand-${c.worker_entry_id}`}
                className={`py-2.5 text-xs space-y-2 ${
                  isHoldback ? "bg-amber-500/5 px-2 rounded-lg" : ""
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={isBlocked || !candidatesData?.can_submit_nomination}
                      checked={!isBlocked && draft.selected}
                      onChange={(e) =>
                        updateDraft(c.worker_entry_id, { selected: e.target.checked })
                      }
                    />
                    <span className="font-semibold text-[var(--navy)]">
                      {c.display_name}
                    </span>
                    <span className="font-mono text-muted">
                      ({c.employee_code || c.worker_code || "—"})
                    </span>
                    {c.recruiter_display_name ? (
                      <span className="text-[11px] text-muted">
                        · {c.recruiter_display_name}
                      </span>
                    ) : null}
                  </label>

                  <div className="flex flex-wrap items-center gap-2">
                    {!isBlocked && draft.selected ? (
                      <>
                        <label className="flex items-center gap-1">
                          <span className="text-muted">Giờ:</span>
                          <input
                            type="number"
                            min={0}
                            step="0.5"
                            className="h-7 w-16 rounded border border-border bg-surface px-1.5 text-right font-mono"
                            value={draft.submitted_work_hours}
                            onChange={(e) =>
                              updateDraft(c.worker_entry_id, {
                                submitted_work_hours: e.target.value,
                              })
                            }
                          />
                        </label>
                        <label className="flex items-center gap-1">
                          <span className="text-muted">Công:</span>
                          <input
                            type="number"
                            min={0}
                            step="0.5"
                            className="h-7 w-14 rounded border border-border bg-surface px-1.5 text-right font-mono"
                            value={draft.submitted_workdays}
                            onChange={(e) =>
                              updateDraft(c.worker_entry_id, {
                                submitted_workdays: e.target.value,
                              })
                            }
                          />
                        </label>
                      </>
                    ) : null}

                    {canSwitchMode && c.provider_type !== "vendor" ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-testid={`wp-cand-switch-mode-btn-${c.worker_entry_id}`}
                        onClick={() =>
                          setModeSwitchTarget({
                            workerEntryId: c.worker_entry_id,
                            displayName: c.display_name,
                          })
                        }
                      >
                        <ArrowLeftRight className="h-3 w-3" aria-hidden="true" />
                        <span>Chuyển chế độ</span>
                      </Button>
                    ) : null}
                  </div>
                </div>

                {isHoldback ? (
                  <div className="pl-6 space-y-1.5">
                    <div className="flex flex-wrap gap-1.5">
                      {c.holdback_warning_messages.map((msg) => (
                        <span key={msg} className={styles.warningChip}>
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          {msg}
                        </span>
                      ))}
                    </div>
                    {draft.selected ? (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 rounded-lg border border-amber-400/50 bg-amber-50/70 dark:bg-amber-950/20 p-2">
                        <label className="flex items-center gap-2 font-semibold text-amber-900 dark:text-amber-200 cursor-pointer">
                          <input
                            type="checkbox"
                            data-testid={`wp-cand-guarantee-chk-${c.worker_entry_id}`}
                            checked={draft.pm_guaranteed}
                            onChange={(e) =>
                              updateDraft(c.worker_entry_id, {
                                pm_guaranteed: e.target.checked,
                              })
                            }
                          />
                          <span>QLDA bảo lãnh chịu trách nhiệm *</span>
                        </label>
                        <input
                          type="text"
                          data-testid={`wp-cand-guarantee-note-${c.worker_entry_id}`}
                          className="h-8 rounded border border-amber-400/60 bg-surface px-2 text-xs"
                          placeholder="Ghi chú bảo lãnh (VD: NLĐ vẫn đang đi làm đều)..."
                          value={draft.pm_guarantee_note}
                          onChange={(e) =>
                            updateDraft(c.worker_entry_id, {
                              pm_guarantee_note: e.target.value,
                            })
                          }
                        />
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {isBlocked ? (
                  <div className="pl-6 flex flex-wrap items-center gap-1.5 text-rose-700 dark:text-rose-300">
                    <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>
                      {c.block_reason_messages.join(" · ") ||
                        c.block_reason_codes.join(", ")}
                    </span>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-4" data-testid="workday-weekly-payroll-tab">
      {/* Compact Filter Toolbar (Default: Cần xử lý) */}
      <FilterToolbar>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid flex-1 grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            <div className={styles.field}>
              <span className={styles.fieldLabel}>Chế độ hàng đợi</span>
              <div className="flex gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={onlyNeedsAction ? "primary" : "outline"}
                  data-testid="wp-weekly-filter-needs-action"
                  onClick={() => setOnlyNeedsAction(true)}
                >
                  Cần xử lý
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={!onlyNeedsAction ? "primary" : "outline"}
                  data-testid="wp-weekly-filter-all"
                  onClick={() => setOnlyNeedsAction(false)}
                >
                  Tất cả
                </Button>
              </div>
            </div>

            <div className={styles.field}>
              <label htmlFor="wp-weekly-kind" className={styles.fieldLabel}>
                Loại kỳ
              </label>
              <select
                id="wp-weekly-kind"
                data-testid="wp-weekly-kind-filter"
                className={styles.control}
                value={batchKindFilter}
                onChange={(e) =>
                  setBatchKindFilter(e.target.value as "ALL" | PayslipBatchKind)
                }
              >
                <option value="ALL">Tất cả (Tuần &amp; Tháng)</option>
                <option value="WEEKLY">Lương tuần</option>
                <option value="MONTHLY">Lương tháng</option>
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor="wp-weekly-period" className={styles.fieldLabel}>
                Tháng / Kỳ
              </label>
              <select
                id="wp-weekly-period"
                className={styles.control}
                value={selectedPeriodId}
                onChange={(e) => onSelectPeriodId(e.target.value)}
              >
                {periods.map((p) => (
                  <option key={p.period_id} value={p.period_id}>
                    {p.label} ({p.period_code})
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor="wp-weekly-project" className={styles.fieldLabel}>
                Dự án
              </label>
              <select
                id="wp-weekly-project"
                className={styles.control}
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
              >
                <option value="">Tất cả dự án</option>
                {projects.map((p) => (
                  <option key={p.project_id} value={p.project_id}>
                    {p.project_name} ({p.project_id})
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor="wp-weekly-status" className={styles.fieldLabel}>
                Trạng thái đợt
              </label>
              <select
                id="wp-weekly-status"
                className={styles.control}
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as "" | WorkdayPayslipBatchStatus)
                }
              >
                <option value="">Tất cả</option>
                <option value="DRAFT">Nháp / Chờ phát hành</option>
                <option value="PUBLISHED">Đã phát hành</option>
                <option value="PAID">Đã chi (PAID)</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canSubmitNomination ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="wp-open-nomination-panel-btn"
                onClick={() => setNomPanelOpen((v) => !v)}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Lập danh sách Lương tuần</span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={loading}
              onClick={() => void reloadAll()}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Làm mới</span>
            </Button>
          </div>
        </div>
      </FilterToolbar>

      {errorMsg ? (
        <StatusBanner tone="error" role="alert">
          <p className="text-xs">{errorMsg}</p>
        </StatusBanner>
      ) : null}

      {/* Step 1: PM Weekly Nomination Panel */}
      {nomPanelOpen ? (
        <section
          className={styles.panelCard}
          data-testid="wp-pm-nomination-panel"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <CalendarClock className="h-4 w-4 text-primary" aria-hidden="true" />
              <h3 className="text-sm font-bold text-[var(--navy)]">
                Bước 1 (QLDA) · Đề xuất danh sách Lương tuần
              </h3>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setNomPanelOpen(false)}
            >
              Đóng
            </Button>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className={styles.field}>
              <label htmlFor="wp-nom-project" className={styles.fieldLabel}>
                Dự án *
              </label>
              <select
                id="wp-nom-project"
                className={styles.control}
                value={nomProjectId}
                onChange={(e) => {
                  setNomProjectId(e.target.value);
                  setNomSubperiodId("");
                  setCandidatesData(null);
                }}
              >
                <option value="">-- Chọn dự án --</option>
                {projects.map((p) => (
                  <option key={p.project_id} value={p.project_id}>
                    {p.project_name} ({p.project_id})
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor="wp-nom-subperiod" className={styles.fieldLabel}>
                Tuần con *
              </label>
              <select
                id="wp-nom-subperiod"
                className={styles.control}
                value={nomSubperiodId}
                onChange={(e) => {
                  setNomSubperiodId(e.target.value);
                  void loadCandidates(nomProjectId, e.target.value);
                }}
              >
                <option value="">-- Chọn tuần con --</option>
                {availableSubperiods.map((sp) => (
                  <option key={sp.subperiod_id} value={sp.subperiod_id}>
                    {sp.label} ({formatVnDate(sp.start_date)} –{" "}
                    {formatVnDate(sp.end_date)})
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor="wp-nom-search" className={styles.fieldLabel}>
                Tìm nhanh NLĐ
              </label>
              <input
                id="wp-nom-search"
                type="search"
                className={styles.control}
                placeholder="Họ tên / Mã NV..."
                value={candidateSearch}
                onChange={(e) => setCandidateSearch(e.target.value)}
              />
            </div>
          </div>

          {candidatesData?.weekday_warning &&
          candidatesData.weekday_warning_message ? (
            <div className="mt-3" data-testid="wp-nom-weekday-warning">
              <StatusBanner tone="warning" title="Lưu ý lịch ngày Lương tuần">
                <p className="text-xs">{candidatesData.weekday_warning_message}</p>
              </StatusBanner>
            </div>
          ) : null}

          {loadingCandidates ? (
            <p className="py-6 text-center text-xs text-muted">
              Đang kiểm tra 4 quy tắc Lương tuần &amp; gối công...
            </p>
          ) : candidatesData ? (
            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone="success">
                    Đủ điều kiện: {candidatesData.counts.eligible_count}
                  </StatusBadge>
                  <StatusBadge tone="warning">
                    Cảnh báo gối {candidatesData.project.weekly_holdback_workdays} công:{" "}
                    {candidatesData.counts.warning_holdback_count}
                  </StatusBadge>
                  <StatusBadge tone="danger">
                    Bị chặn: {candidatesData.counts.blocked_count}
                  </StatusBadge>
                </div>
                <label className="flex items-center gap-1.5 cursor-pointer text-muted">
                  <input
                    type="checkbox"
                    checked={showBlocked}
                    onChange={(e) => setShowBlocked(e.target.checked)}
                  />
                  <span>Hiện NLĐ bị chặn ({blockedCandidates.length})</span>
                </label>
              </div>

              {renderCandidateSection(
                "Đủ điều kiện",
                "success",
                eligibleCandidates,
                "wp-nom-group-eligible",
              )}
              {renderCandidateSection(
                `Cảnh báo gối ${candidatesData.project.weekly_holdback_workdays} công (cần QLDA bảo lãnh)`,
                "warning",
                holdbackCandidates,
                "wp-nom-group-holdback",
              )}
              {showBlocked
                ? renderCandidateSection(
                    "Bị chặn kèm lý do",
                    "danger",
                    blockedCandidates,
                    "wp-nom-group-blocked",
                  )
                : null}

              {/* Attachments & Accuracy Confirmation */}
              <div className="rounded-xl border border-border bg-surface-muted/40 p-3 space-y-3">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div className={styles.field}>
                    <label htmlFor="wp-nom-attachments" className={styles.fieldLabel}>
                      Đính kèm bảng công tuần (Excel / Ảnh / PDF — tùy chọn)
                    </label>
                    <input
                      ref={timesheetInputRef}
                      id="wp-nom-attachments"
                      type="file"
                      multiple
                      accept=".xlsx,.xls,.pdf,image/jpeg,image/png,image/webp"
                      className={styles.control}
                      onChange={(e) =>
                        setTimesheetFiles(Array.from(e.target.files ?? []))
                      }
                    />
                  </div>
                  <div className={styles.field}>
                    <label htmlFor="wp-nom-note" className={styles.fieldLabel}>
                      Ghi chú gửi Kế toán (tùy chọn)
                    </label>
                    <input
                      id="wp-nom-note"
                      type="text"
                      className={styles.control}
                      placeholder="VD: Danh sách tuần 1 tháng 11..."
                      value={pmNote}
                      onChange={(e) => setPmNote(e.target.value)}
                    />
                  </div>
                </div>

                <label className="flex items-start gap-2 text-xs font-medium text-[var(--navy)] cursor-pointer">
                  <input
                    type="checkbox"
                    data-testid="wp-nom-accuracy-checkbox"
                    checked={pmAccuracyConfirmed}
                    onChange={(e) => setPmAccuracyConfirmed(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    Tôi cam kết tính chính xác của bảng công tuần đề xuất ({selectedCandidates.length}{" "}
                    NLĐ đã chọn) và chịu trách nhiệm với các trường hợp đã tích bảo lãnh gối công.
                  </span>
                </label>

                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={busy}
                    disabled={
                      !candidatesData.can_submit_nomination ||
                      selectedCandidates.length === 0 ||
                      !pmAccuracyConfirmed
                    }
                    data-testid="wp-nom-submit-btn"
                    onClick={() => void handleSubmitNomination()}
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Gửi Kế toán ({selectedCandidates.length} NLĐ)</span>
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Step 2: Weekly Nominations Queue (Accountant Review & Builder) */}
      <section className={styles.panelCard} data-testid="wp-weekly-nominations-list">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-primary" aria-hidden="true" />
            <h3 className="text-sm font-bold text-[var(--navy)]">
              Danh sách Đề xuất Lương tuần ({nominations.length})
            </h3>
          </div>
        </div>

        {nominations.length === 0 ? (
          <p className="text-xs text-muted">
            Chưa có danh sách đề xuất Lương tuần nào trong bộ lọc hiện tại.
          </p>
        ) : (
          <div className="space-y-2.5">
            {nominations.map((nom) => {
              const sMeta = weeklyNominationStatusBadgeMeta(nom.status);
              return (
                <div
                  key={nom.nomination_id}
                  data-testid={`wp-nom-card-${nom.nomination_id}`}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-muted/30 p-3 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-[var(--navy)]">
                        {nom.nomination_code}
                      </span>
                      <StatusBadge tone={sMeta.tone}>{sMeta.label}</StatusBadge>
                      {(nom.guaranteed_row_count ?? 0) > 0 ? (
                        <StatusBadge
                          tone="warning"
                          dataTestId={`wp-nom-guaranteed-badge-${nom.nomination_id}`}
                        >
                          <ShieldAlert className="mr-1 h-3 w-3" aria-hidden="true" />
                          {nom.guaranteed_row_count} ca QLDA bảo lãnh gối công
                        </StatusBadge>
                      ) : null}
                    </div>
                    <div className="text-foreground font-medium">
                      {nom.project_name || nom.project_id} · {nom.subperiod_label}
                    </div>
                    <div className="text-[11px] text-muted">
                      {nom.row_count} NLĐ · Tổng{" "}
                      {formatWorkdayNumeric(Number(nom.total_work_hours ?? 0), "h")} /{" "}
                      {formatWorkdayNumeric(Number(nom.total_workdays ?? 0))} công · Gửi bởi{" "}
                      {nom.submitted_by_name || "QLDA"}{" "}
                      {nom.submitted_at ? `lúc ${formatVnDateTime(nom.submitted_at)}` : ""}
                    </div>
                    {nom.return_reason ? (
                      <div className="text-rose-700 dark:text-rose-300">
                        Lý do trả lại: {nom.return_reason}
                      </div>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {nom.can_review && nom.status === "SUBMITTED_TO_ACCOUNTANT" ? (
                      <>
                        <Button
                          type="button"
                          variant="danger-outline"
                          size="sm"
                          disabled={busy}
                          data-testid={`wp-nom-return-btn-${nom.nomination_id}`}
                          onClick={() => {
                            setReturnTarget(nom);
                            setReturnReason("");
                          }}
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Trả lại QLDA</span>
                        </Button>
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          data-testid={`wp-nom-build-payslip-btn-${nom.nomination_id}`}
                          onClick={() => openWeeklyPayslipBuilder(nom)}
                        >
                          <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Lập bảng lương tuần</span>
                        </Button>
                      </>
                    ) : null}

                    {nom.payslip_batch_id ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setSelectedBatchId(nom.payslip_batch_id!);
                          void loadDetail(nom.payslip_batch_id!);
                        }}
                      >
                        Mở bảng lương tuần
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Step 3 & 4: Payslip Batches Queue + Sign Sheet Export/Print + 2-Tier Evidence */}
      <section className={styles.panelCard} data-testid="wp-weekly-batches-queue">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[var(--navy)]">
            Đợt Bảng lương &amp; Đối chiếu Chứng từ ({filteredBatches.length})
          </h3>
          {activePeriod ? (
            <span className="text-xs text-muted">
              Kỳ đang xem: {activePeriod.label}
            </span>
          ) : null}
        </div>

        {filteredBatches.length === 0 ? (
          <EmptyState
            title="Không có đợt lương cần xử lý"
            description="Thử chuyển bộ lọc sang “Tất cả” hoặc chọn dự án / kỳ khác."
          />
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
            {filteredBatches.map((b) => {
              const sMeta = payslipBatchStatusBadgeMeta(b.status, b.is_stale);
              const isSelected = activeBatch?.payslip_batch_id === b.payslip_batch_id;
              return (
                <button
                  key={b.payslip_batch_id}
                  type="button"
                  data-testid={`wp-queue-batch-${b.payslip_batch_id}`}
                  onClick={() => {
                    setSelectedBatchId(b.payslip_batch_id);
                    void loadDetail(b.payslip_batch_id);
                  }}
                  className={`text-left rounded-xl border p-3 text-xs transition-colors ${
                    isSelected
                      ? "border-primary bg-selected-bg/50"
                      : "border-border bg-surface hover:bg-surface-muted/40"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <StatusBadge
                      tone={b.batch_kind === "WEEKLY" ? "warning" : "primary"}
                    >
                      {b.batch_kind === "WEEKLY" ? "Lương tuần" : "Lương tháng"}
                    </StatusBadge>
                    <StatusBadge tone={sMeta.tone}>{sMeta.label}</StatusBadge>
                  </div>
                  <div className="mt-1.5 font-bold text-[var(--navy)] truncate">
                    {b.project_name || b.project_id} · Lần #{b.revision}
                  </div>
                  <div className="text-[11px] text-muted truncate">
                    {b.subperiod_label || b.file_name}
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 font-semibold">
                    <span>{b.summary_json.total_rows} NLĐ</span>
                    <span className="text-[var(--navy)]">
                      {formatVndDecimalText(b.summary_json.total_net_pay_vnd)}
                    </span>
                  </div>
                  {b.proof_progress ? (
                    <div className="mt-1 text-[11px] text-muted">
                      {formatProofProgressLabel(b.proof_progress)}
                    </div>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Active Batch Action Bar + Sign Sheet Buttons + 2-Tier Evidence Panel */}
      {activeBatch ? (
        <div className="space-y-4">
          <section className={styles.panelCard}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-bold text-[var(--navy)]">
                    {activeBatch.project_name || activeBatch.project_id} ·{" "}
                    {activeBatch.subperiod_label || activeBatch.file_name}
                  </h3>
                  <StatusBadge
                    tone={
                      payslipBatchStatusBadgeMeta(
                        activeBatch.status,
                        activeBatch.is_stale,
                      ).tone
                    }
                  >
                    {
                      payslipBatchStatusBadgeMeta(
                        activeBatch.status,
                        activeBatch.is_stale,
                      ).label
                    }
                  </StatusBadge>
                </div>
                <div className="mt-1 text-xs text-muted">
                  Thực lĩnh:{" "}
                  <strong className="text-foreground">
                    {formatVndDecimalText(activeBatch.summary_json.total_net_pay_vnd)}
                  </strong>{" "}
                  · {activeBatch.summary_json.total_rows} NLĐ
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={buildPayslipSignSheetUrl(activeBatch.payslip_batch_id)}
                  download
                  data-testid="wp-weekly-export-sign-sheet-btn"
                  className={buttonClasses({ variant: "outline", size: "sm" })}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Xuất Excel Bảng kê</span>
                </a>

                <a
                  href={buildPayslipPrintUrl(activeBatch.payslip_batch_id)}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="wp-weekly-print-a4-btn"
                  className={buttonClasses({ variant: "outline", size: "sm" })}
                >
                  <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>In Giấy ký nhận A4</span>
                </a>

                {activeBatch.can_publish ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={busy}
                    data-testid="wp-weekly-publish-btn"
                    onClick={() => void handlePublishBatch(activeBatch.payslip_batch_id)}
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Phát hành</span>
                  </Button>
                ) : null}

                {activeBatch.can_mark_paid ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={busy}
                    data-testid="wp-weekly-mark-paid-btn"
                    onClick={() => setMarkPaidOpen(true)}
                  >
                    <Banknote className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Xác nhận chi lương (PAID)</span>
                  </Button>
                ) : null}
              </div>
            </div>
          </section>

          <WorkdayPayrollEvidencePanel
            batch={activeBatch}
            rows={detail?.rows ?? []}
            access={access}
            onUpdated={() => reloadAll(activeBatch.payslip_batch_id)}
          />
        </div>
      ) : null}

      {/* Return Nomination Dialog */}
      <FormDialog
        open={Boolean(returnTarget)}
        onOpenChange={(next) => {
          if (!busy && !next) setReturnTarget(null);
        }}
        closeDisabled={busy}
        title="Trả lại đề xuất Lương tuần cho QLDA"
        description={
          returnTarget
            ? `${returnTarget.nomination_code} · ${returnTarget.subperiod_label}`
            : undefined
        }
      >
        <div className="space-y-3">
          <textarea
            rows={3}
            className="w-full rounded-xl border border-border bg-surface p-3 text-sm"
            placeholder="Nhập lý do trả lại để QLDA điều chỉnh..."
            value={returnReason}
            onChange={(e) => setReturnReason(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setReturnTarget(null)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              loading={busy}
              disabled={returnReason.trim().length < 3}
              onClick={() => void handleReturnNomination()}
            >
              Xác nhận trả lại
            </Button>
          </div>
        </div>
      </FormDialog>

      {/* Accountant Inline Weekly Payslip Builder Dialog */}
      <FormDialog
        open={Boolean(builderNomination)}
        onOpenChange={(next) => {
          if (!busy && !next) setBuilderNomination(null);
        }}
        closeDisabled={busy}
        dataTestId="wp-weekly-payslip-builder-dialog"
        title="Lập Bảng lương tuần (Kế toán)"
        description={
          builderNomination
            ? `${builderNomination.nomination_code} · ${builderNomination.project_name || builderNomination.project_id} · ${builderNomination.subperiod_label}`
            : undefined
        }
      >
        <div className="space-y-3">
          <div className={styles.field}>
            <label htmlFor="wp-builder-scope" className={styles.fieldLabel}>
              Hình thức phát lương
            </label>
            <select
              id="wp-builder-scope"
              className={styles.control}
              value={builderPayoutScope}
              onChange={(e) =>
                setBuilderPayoutScope(e.target.value as PayslipPayoutScope)
              }
            >
              <option value="PM_HANDOVER">QLDA phát &amp; ký nhận (PM_HANDOVER)</option>
              <option value="COMPANY_DIRECT_TRANSFER">
                Công ty chuyển khoản thẳng NLĐ
              </option>
              <option value="MIXED">Kết hợp (MIXED)</option>
            </select>
          </div>

          <DataTableContainer>
            <table className="w-full min-w-[780px] text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase text-muted">
                  <th className="px-2 py-2">NLĐ</th>
                  <th className="px-2 py-2 text-right">Giờ / Công</th>
                  <th className="px-2 py-2 text-right">Lương cơ bản</th>
                  <th className="px-2 py-2 text-right">Tăng ca</th>
                  <th className="px-2 py-2 text-right">Phụ cấp</th>
                  <th className="px-2 py-2 text-right">Khấu trừ</th>
                  <th className="px-2 py-2 text-right">Thực nhận</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {builderRows.map((row, idx) => {
                  const gross =
                    (Number(row.base_salary_vnd) || 0) +
                    (Number(row.overtime_salary_vnd) || 0) +
                    (Number(row.allowance_bonus_vnd) || 0);
                  const net = Math.max(0, gross - (Number(row.other_deduction_vnd) || 0));
                  const setField = (field: keyof BuilderRowDraft, value: string) => {
                    setBuilderRows((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, [field]: value } : item,
                      ),
                    );
                  };
                  return (
                    <tr key={row.worker_entry_id}>
                      <td className="px-2 py-2">
                        <div className="font-semibold text-[var(--navy)]">
                          {row.display_name}
                        </div>
                        <div className="font-mono text-[11px] text-muted">
                          {row.employee_code}
                        </div>
                        {row.pm_guaranteed ? (
                          <span className={styles.warningChip}>
                            QLDA bảo lãnh: {row.pm_guarantee_note || "Có"}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-2 py-2 text-right font-mono">
                        {row.total_work_hours}h / {row.total_workdays}c
                      </td>
                      <td className="px-2 py-2 text-right">
                        <input
                          type="number"
                          min={0}
                          className="h-8 w-24 rounded border border-border bg-surface px-2 text-right font-mono"
                          value={row.base_salary_vnd}
                          onChange={(e) => setField("base_salary_vnd", e.target.value)}
                        />
                      </td>
                      <td className="px-2 py-2 text-right">
                        <input
                          type="number"
                          min={0}
                          className="h-8 w-24 rounded border border-border bg-surface px-2 text-right font-mono"
                          value={row.overtime_salary_vnd}
                          onChange={(e) => setField("overtime_salary_vnd", e.target.value)}
                        />
                      </td>
                      <td className="px-2 py-2 text-right">
                        <input
                          type="number"
                          min={0}
                          className="h-8 w-24 rounded border border-border bg-surface px-2 text-right font-mono"
                          value={row.allowance_bonus_vnd}
                          onChange={(e) => setField("allowance_bonus_vnd", e.target.value)}
                        />
                      </td>
                      <td className="px-2 py-2 text-right">
                        <input
                          type="number"
                          min={0}
                          className="h-8 w-24 rounded border border-border bg-surface px-2 text-right font-mono"
                          value={row.other_deduction_vnd}
                          onChange={(e) => setField("other_deduction_vnd", e.target.value)}
                        />
                      </td>
                      <td className="px-2 py-2 text-right font-bold text-[var(--navy)]">
                        {formatVndDecimalText(String(Math.round(net)))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setBuilderNomination(null)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={busy}
              data-testid="wp-weekly-builder-submit-btn"
              onClick={() => void handleCreateWeeklyPayslip()}
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tạo Bảng lương tuần</span>
            </Button>
          </div>
        </div>
      </FormDialog>

      {/* Mark Paid Dialog (Multi-UNC) */}
      <FormDialog
        open={markPaidOpen}
        onOpenChange={(next) => {
          if (!busy) setMarkPaidOpen(next);
        }}
        closeDisabled={busy}
        title="Xác nhận chi lương (PAID) & đính kèm UNC"
      >
        <div className="space-y-3">
          <div className={styles.field}>
            <label htmlFor="wp-weekly-unc-files" className={styles.fieldLabel}>
              Ảnh UNC tổng (có thể chọn nhiều ảnh · bổ sung sau nếu cần)
            </label>
            <input
              id="wp-weekly-unc-files"
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,application/pdf"
              className={styles.control}
              onChange={(e) => setMarkPaidFiles(Array.from(e.target.files ?? []))}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-weekly-pay-note" className={styles.fieldLabel}>
              Ghi chú thanh toán
            </label>
            <textarea
              id="wp-weekly-pay-note"
              rows={2}
              className="w-full rounded-xl border border-border bg-surface p-2.5 text-sm"
              value={markPaidNote}
              onChange={(e) => setMarkPaidNote(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setMarkPaidOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={busy}
              onClick={() => void handleMarkPaidBatch()}
            >
              Xác nhận chi lương (PAID)
            </Button>
          </div>
        </div>
      </FormDialog>

      {/* Pre-Switch Snapshot Mode Switch Dialog */}
      <WorkerPayrollModeSwitchDialog
        open={Boolean(modeSwitchTarget)}
        onOpenChange={(next) => {
          if (!next) setModeSwitchTarget(null);
        }}
        workerEntryId={modeSwitchTarget?.workerEntryId ?? null}
        workerDisplayName={modeSwitchTarget?.displayName ?? null}
        onSwitched={async () => {
          if (nomProjectId && nomSubperiodId) {
            await loadCandidates(nomProjectId, nomSubperiodId);
          }
          await reloadAll();
        }}
      />
    </div>
  );
}
