"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  SlidersHorizontal,
  Sparkles,
  Upload,
} from "lucide-react";

import {
  BCC_PROFILE_ARCHETYPES,
  type BccProfileArchetype,
  type ProjectBccProfile,
  type ProjectPayPeriod,
  type ProjectPayTrack,
  type RecruiterAliasResolutionItem,
  type RecruiterDirectoryOption,
  type WorkdayImportBatch,
  type WorkdayReconPeriod,
} from "@/lib/workday-payroll/contract";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  BCC_ARCHETYPE_LABELS,
  formatBccConfidencePercent,
  type WorkdayProjectOption,
} from "./workday-payroll-ui-model";
import styles from "./workday-payroll.module.css";

type BccEditableColumnMap = {
  employee_code_col?: number | null;
  worker_name_col?: number | null;
  cccd_col?: number | null;
  recruiter_col?: number | null;
  join_date_col?: number | null;
  leave_date_col?: number | null;
  shift_label_col?: number | null;
  date_col_start?: number | null;
  date_col_end?: number | null;
  work_date_col?: number | null;
  work_hours_col?: number | null;
};

type BccEditableConfig = {
  archetype: BccProfileArchetype;
  sheet_name?: string | null;
  header_row: number;
  sub_header_row?: number | null;
  data_start_row: number;
  rows_per_worker?: number | null;
  date_order?: "DMY" | "MDY";
  columns: BccEditableColumnMap & Record<string, unknown>;
};

type InspectPayload = {
  inspection: {
    file_name: string;
    file_ext: "xlsx" | "xls";
    file_bytes: number;
    selected_sheet_name: string;
    sheets: Array<{
      index: number;
      name: string;
      sample_row_count: number;
      detected_col_count: number;
      detected_archetype: BccProfileArchetype;
      confidence: number;
    }>;
    detected_archetype: BccProfileArchetype;
    confidence: number;
    detection_reasons: string[];
    proposed_config: BccEditableConfig;
    detected_date_range: { start_date: string | null; end_date: string | null };
    header_preview: Array<{ col: number; col_letter: string; label: string }>;
    preview_rows: Array<{ row_number: number; cells: string[] }>;
    warnings: string[];
  };
  saved_profiles: ProjectBccProfile[];
  recruiter_resolution: {
    results: RecruiterAliasResolutionItem[];
    mapped_count: number;
    unmapped_count: number;
    recruiter_options: RecruiterDirectoryOption[];
  };
};

type ImportResultSummary = {
  batch: WorkdayImportBatch;
  matching_summary: {
    total_rows?: number;
    auto_deterministic_count?: number;
    ambiguous_count?: number;
    unmatched_count?: number;
    recruiter_mismatch_count?: number;
    borrowed_cccd_match_count?: number;
  };
};

function parseOptionalCol(raw: string): number | null {
  const n = Number(raw.trim());
  return Number.isInteger(n) && n >= 1 && n <= 160 ? n : null;
}

export function WorkdayPayrollSmartBccImporter({
  periods,
  selectedPeriodId,
  projects,
  initialProjectId = "",
  onImportCompleted,
}: {
  periods: readonly WorkdayReconPeriod[];
  selectedPeriodId: string;
  projects: readonly WorkdayProjectOption[];
  initialProjectId?: string;
  onImportCompleted: (batchId: string) => Promise<void>;
}) {
  const notify = useNotify();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [projectId, setProjectId] = useState<string>(
    initialProjectId || projects[0]?.project_id || "",
  );
  const [laborTrack, setLaborTrack] = useState<ProjectPayTrack>("TEMPORARY");
  const [projectPayPeriods, setProjectPayPeriods] = useState<ProjectPayPeriod[]>([]);
  const [selectedPayPeriodId, setSelectedPayPeriodId] = useState<string>("");
  const [invoiceSplitLabel, setInvoiceSplitLabel] = useState<string>("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState<boolean>(false);

  const [busyInspect, setBusyInspect] = useState<boolean>(false);
  const [busySaveProfile, setBusySaveProfile] = useState<boolean>(false);
  const [busyQuickMap, setBusyQuickMap] = useState<string | null>(null);
  const [busyImport, setBusyImport] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [inspectData, setInspectData] = useState<InspectPayload | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [profileNameInput, setProfileNameInput] = useState<string>("");
  const [configDraft, setConfigDraft] = useState<BccEditableConfig | null>(null);
  const [quickMapDrafts, setQuickMapDrafts] = useState<Record<string, string>>({});
  const [importSummary, setImportSummary] = useState<ImportResultSummary | null>(null);

  const activeReconPeriod = useMemo(
    () => periods.find((p) => p.period_id === selectedPeriodId) ?? null,
    [periods, selectedPeriodId],
  );

  const loadProjectPayPeriods = useCallback(
    async (targetProjectId: string, track: ProjectPayTrack) => {
      if (!targetProjectId) {
        setProjectPayPeriods([]);
        setSelectedPayPeriodId("");
        return;
      }
      try {
        const res = await fetch(
          `/api/workday-payroll/project-cycles?project_id=${encodeURIComponent(targetProjectId)}&labor_track=${encodeURIComponent(track)}`,
          { method: "GET", credentials: "same-origin", cache: "no-store" },
        );
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: { periods?: ProjectPayPeriod[] };
        } | null;
        if (!res.ok || !json?.ok) return;
        const list = Array.isArray(json.data?.periods) ? json.data!.periods! : [];
        setProjectPayPeriods(list);
        const preferred =
          list.find((p) => p.status === "OPEN") ?? list[0] ?? null;
        setSelectedPayPeriodId(preferred?.project_pay_period_id ?? "");
      } catch {
        // Non-blocking fallback to selectedPeriodId
      }
    },
    [],
  );

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadProjectPayPeriods(projectId, laborTrack);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, laborTrack, loadProjectPayPeriods]);

  const runInspect = async (sheetOverride?: string) => {
    if (!selectedFile) {
      setErrorMsg("Vui lòng chọn hoặc kéo thả tệp BCC nhà máy (.xls / .xlsx).");
      return;
    }
    if (!projectId) {
      setErrorMsg("Vui lòng chọn dự án trước khi phân tích file BCC.");
      return;
    }
    setBusyInspect(true);
    setErrorMsg(null);
    try {
      const fd = new FormData();
      fd.append("file", selectedFile);
      fd.append("project_id", projectId);
      fd.append("labor_track", laborTrack);
      const selectedCycle = projectPayPeriods.find(
        (p) => p.project_pay_period_id === selectedPayPeriodId,
      );
      if (selectedCycle?.period_month) {
        fd.append("target_period_month", selectedCycle.period_month);
      } else if (
        activeReconPeriod?.period_code &&
        /^\d{4}-(0[1-9]|1[0-2])$/.test(activeReconPeriod.period_code)
      ) {
        fd.append("target_period_month", activeReconPeriod.period_code);
      }
      if (sheetOverride) {
        fd.append("sheet_name", sheetOverride);
      }

      const res = await fetch("/api/workday-payroll/batches/inspect", {
        method: "POST",
        credentials: "same-origin",
        body: fd,
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: InspectPayload;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(json?.message ?? "Không thể phân tích tệp BCC nhà máy.");
        return;
      }
      setInspectData(json.data);
      const defaultProfile =
        json.data.saved_profiles.find((p) => p.is_default && p.active) ?? null;
      if (defaultProfile && !sheetOverride) {
        setSelectedProfileId(defaultProfile.profile_id);
        setProfileNameInput(defaultProfile.profile_name);
        setConfigDraft(defaultProfile.config_json as unknown as BccEditableConfig);
      } else {
        setSelectedProfileId("");
        const projName =
          projects.find((p) => p.project_id === projectId)?.project_name ?? projectId;
        setProfileNameInput(`${projName} · ${json.data.inspection.detected_archetype}`);
        setConfigDraft(json.data.inspection.proposed_config);
      }
      setStep(2);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi phân tích file BCC.");
    } finally {
      setBusyInspect(false);
    }
  };

  const handleSaveFactoryProfile = async () => {
    if (!projectId || !configDraft || !profileNameInput.trim()) {
      setErrorMsg("Vui lòng đặt tên mẫu nhà máy trước khi lưu.");
      return;
    }
    setBusySaveProfile(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/workday-payroll/bcc-profiles", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          profile_id: selectedProfileId || null,
          project_id: projectId,
          labor_track: laborTrack,
          profile_name: profileNameInput.trim(),
          archetype: configDraft.archetype,
          config_json: configDraft,
          is_default: true,
          active: true,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { profile?: ProjectBccProfile };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data?.profile) {
        setErrorMsg(json?.message ?? "Không lưu được mẫu nhà máy.");
        return;
      }
      const saved = json.data.profile;
      setSelectedProfileId(saved.profile_id);
      setInspectData((prev) => {
        if (!prev) return prev;
        const others = prev.saved_profiles.filter((p) => p.profile_id !== saved.profile_id);
        return { ...prev, saved_profiles: [saved, ...others] };
      });
      notify.success({ title: `Đã lưu mẫu nhà máy "${saved.profile_name}"` });
    } catch {
      setErrorMsg("Mất kết nối khi lưu mẫu nhà máy.");
    } finally {
      setBusySaveProfile(false);
    }
  };

  const handleQuickMapRecruiter = async (
    rawAlias: string,
    normalizedAlias: string,
    target: { recruiterId?: string; poolCode?: "SYSTEM_POOL"; displayLabel: string },
  ) => {
    setBusyQuickMap(normalizedAlias);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/workday-payroll/recruiter-aliases", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(
          target.poolCode === "SYSTEM_POOL"
            ? {
                raw_alias: rawAlias,
                normalized_alias: normalizedAlias,
                pool_code: "SYSTEM_POOL",
                alias_source: "IMPORT_QUICK_MAP",
                active: true,
              }
            : {
                raw_alias: rawAlias,
                normalized_alias: normalizedAlias,
                target_recruiter_id: target.recruiterId,
                alias_source: "IMPORT_QUICK_MAP",
                active: true,
              },
        ),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không lưu được ánh xạ nhanh người tuyển.");
        return;
      }
      setInspectData((prev) => {
        if (!prev) return prev;
        const nextResults = prev.recruiter_resolution.results.map((item) =>
          item.normalized_alias === normalizedAlias
            ? {
                ...item,
                status: "MAPPED" as const,
                target_recruiter_id: target.recruiterId ?? null,
                pool_code: target.poolCode ?? null,
                display_name: target.displayLabel,
              }
            : item,
        );
        const mappedCount = nextResults.filter((i) => i.status !== "UNMAPPED").length;
        return {
          ...prev,
          recruiter_resolution: {
            ...prev.recruiter_resolution,
            results: nextResults,
            mapped_count: mappedCount,
            unmapped_count: nextResults.length - mappedCount,
          },
        };
      });
      notify.success({ title: `Đã ánh xạ "${rawAlias}" → ${target.displayLabel}` });
    } catch {
      setErrorMsg("Mất kết nối khi lưu ánh xạ nhanh người tuyển.");
    } finally {
      setBusyQuickMap(null);
    }
  };

  const handleConfirmImport = async () => {
    if (!selectedFile || !configDraft) return;
    if (!selectedPayPeriodId && !selectedPeriodId) {
      setErrorMsg("Cần chọn Kỳ dự án hoặc Kỳ đối soát công trước khi import.");
      return;
    }
    setBusyImport(true);
    setErrorMsg(null);
    try {
      const fd = new FormData();
      fd.append("file", selectedFile);
      fd.append("mode", "universal_bcc");
      if (selectedPeriodId) fd.append("period_id", selectedPeriodId);
      if (selectedPayPeriodId) fd.append("project_pay_period_id", selectedPayPeriodId);
      if (projectId) fd.append("scope_project_id", projectId);
      if (selectedProfileId) fd.append("bcc_profile_id", selectedProfileId);
      fd.append("bcc_config_json", JSON.stringify(configDraft));
      if (invoiceSplitLabel.trim()) {
        fd.append("invoice_split_label", invoiceSplitLabel.trim());
      }

      const res = await fetch("/api/workday-payroll/batches", {
        method: "POST",
        credentials: "same-origin",
        body: fd,
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: ImportResultSummary;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(json?.message ?? "Không thể import bảng công nhà máy.");
        return;
      }
      setImportSummary(json.data);
      setStep(3);
      notify.success({
        title: `Import BCC thành công (Lần #${json.data.batch.revision})`,
      });
      await onImportCompleted(json.data.batch.batch_id);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi import bảng công.");
    } finally {
      setBusyImport(false);
    }
  };

  const unmappedRecruiters = useMemo(
    () =>
      (inspectData?.recruiter_resolution.results ?? []).filter(
        (r) => r.status === "UNMAPPED",
      ),
    [inspectData],
  );

  return (
    <section
      className={styles.panelCard}
      data-testid="wp-smart-bcc-importer"
    >
      {/* Compact 3-Step Indicator */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex items-center gap-2">
          <FileSpreadsheet className="h-4 w-4 text-primary" aria-hidden="true" />
          <h3 className="text-sm font-bold text-[var(--navy)]">
            Import BCC Nhà máy (.xls / .xlsx)
          </h3>
        </div>
        <div className="flex items-center gap-1.5 text-xs">
          {(
            [
              { num: 1, label: "1. Chọn file" },
              { num: 2, label: "2. Ánh xạ & Người tuyển" },
              { num: 3, label: "3. Kết quả" },
            ] as const
          ).map((s) => (
            <button
              key={s.num}
              type="button"
              disabled={s.num > step && !(s.num === 2 && inspectData)}
              onClick={() => {
                if (s.num === 1 || (s.num === 2 && inspectData) || (s.num === 3 && importSummary)) {
                  setStep(s.num);
                }
              }}
              className={`rounded-lg border px-2.5 py-1 font-medium ${
                step === s.num
                  ? "border-primary bg-primary text-white"
                  : "border-border bg-surface text-muted"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {errorMsg ? (
        <div className="mb-3">
          <StatusBanner tone="error" role="alert">
            <p className="text-xs">{errorMsg}</p>
          </StatusBanner>
        </div>
      ) : null}

      {/* STEP 1: Select Project + Track + Period + Drag/Drop .xls/.xlsx */}
      {step === 1 ? (
        <div className="space-y-3" data-testid="wp-smart-bcc-step-1">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className={styles.field}>
              <label htmlFor="wp-bcc-project" className={styles.fieldLabel}>
                Dự án *
              </label>
              <select
                id="wp-bcc-project"
                data-testid="wp-bcc-project-select"
                className={styles.control}
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
              >
                {projects.map((p) => (
                  <option key={p.project_id} value={p.project_id}>
                    {p.project_name} ({p.project_id})
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor="wp-bcc-track" className={styles.fieldLabel}>
                Luồng lao động
              </label>
              <select
                id="wp-bcc-track"
                data-testid="wp-bcc-track-select"
                className={styles.control}
                value={laborTrack}
                onChange={(e) => setLaborTrack(e.target.value as ProjectPayTrack)}
              >
                <option value="TEMPORARY">Thời vụ (TEMPORARY)</option>
                <option value="PERMANENT">Chính thức (PERMANENT)</option>
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor="wp-bcc-pay-period" className={styles.fieldLabel}>
                Kỳ dự án (tùy chọn)
              </label>
              <select
                id="wp-bcc-pay-period"
                data-testid="wp-bcc-pay-period-select"
                className={styles.control}
                value={selectedPayPeriodId}
                onChange={(e) => setSelectedPayPeriodId(e.target.value)}
              >
                <option value="">
                  {activeReconPeriod
                    ? `Theo kỳ chung (${activeReconPeriod.period_code})`
                    : "-- Chọn kỳ dự án --"}
                </option>
                {projectPayPeriods.map((pp) => (
                  <option key={pp.project_pay_period_id} value={pp.project_pay_period_id}>
                    {pp.period_month} ({pp.cycle_start_date} → {pp.cycle_end_date}) · {pp.status}
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor="wp-bcc-split-label" className={styles.fieldLabel}>
                Đợt tách hóa đơn (nếu có)
              </label>
              <input
                id="wp-bcc-split-label"
                data-testid="wp-bcc-split-label-input"
                type="text"
                className={styles.control}
                placeholder="VD: Đợt 1 (01-27)"
                value={invoiceSplitLabel}
                onChange={(e) => setInvoiceSplitLabel(e.target.value)}
              />
            </div>
          </div>

          <div
            data-testid="wp-bcc-dropzone"
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const file = e.dataTransfer.files?.[0] ?? null;
              if (file) {
                setSelectedFile(file);
                setErrorMsg(null);
              }
            }}
            className={`flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-5 text-center ${
              dragOver
                ? "border-primary bg-primary/5"
                : "border-border bg-surface-subtle"
            }`}
          >
            <Upload className="h-5 w-5 text-primary" aria-hidden="true" />
            <div className="text-xs font-medium text-foreground">
              {selectedFile
                ? `${selectedFile.name} (${Math.max(1, Math.round(selectedFile.size / 1024))} KB)`
                : "Kéo thả file BCC nhà máy (.xls / .xlsx, tối đa 15MB) hoặc chọn từ máy"}
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                id="wp-bcc-file-input"
                data-testid="wp-bcc-file-input"
                type="file"
                accept=".xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  setSelectedFile(file);
                  setErrorMsg(null);
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
              >
                Chọn file (.xls / .xlsx)
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={busyInspect}
                disabled={!selectedFile || !projectId}
                data-testid="wp-bcc-inspect-btn"
                onClick={() => void runInspect()}
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Phân tích file BCC</span>
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* STEP 2: Archetype Preview + Column Mapping + Save Profile + Recruiter Quick-Map */}
      {step === 2 && inspectData && configDraft ? (
        <div className="space-y-4" data-testid="wp-smart-bcc-step-2">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-subtle p-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <StatusBadge tone="primary" dataTestId="wp-bcc-detected-archetype">
                {BCC_ARCHETYPE_LABELS[configDraft.archetype]}
              </StatusBadge>
              <StatusBadge tone="info" dataTestId="wp-bcc-confidence-badge">
                Độ tin cậy: {formatBccConfidencePercent(inspectData.inspection.confidence)}
              </StatusBadge>
              <span className="font-mono text-muted">
                {inspectData.inspection.file_name} ({inspectData.inspection.file_ext.toUpperCase()})
              </span>
              {inspectData.inspection.detected_date_range.start_date ? (
                <span className="font-mono text-muted">
                  · {inspectData.inspection.detected_date_range.start_date} →{" "}
                  {inspectData.inspection.detected_date_range.end_date}
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {inspectData.inspection.sheets.length > 1 ? (
                <select
                  aria-label="Chọn sheet BCC"
                  data-testid="wp-bcc-sheet-select"
                  className="h-8 rounded-lg border border-border bg-surface px-2 text-xs"
                  value={inspectData.inspection.selected_sheet_name}
                  onChange={(e) => void runInspect(e.target.value)}
                >
                  {inspectData.inspection.sheets.map((s) => (
                    <option key={s.name} value={s.name}>
                      Sheet: {s.name} ({s.detected_col_count} cột)
                    </option>
                  ))}
                </select>
              ) : null}
              {inspectData.saved_profiles.length > 0 ? (
                <select
                  aria-label="Chọn mẫu nhà máy đã lưu"
                  data-testid="wp-bcc-saved-profile-select"
                  className="h-8 rounded-lg border border-border bg-surface px-2 text-xs"
                  value={selectedProfileId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSelectedProfileId(id);
                    const found = inspectData.saved_profiles.find((p) => p.profile_id === id);
                    if (found) {
                      setProfileNameInput(found.profile_name);
                      setConfigDraft(found.config_json as unknown as BccEditableConfig);
                    }
                  }}
                >
                  <option value="">-- Dùng tự nhận diện --</option>
                  {inspectData.saved_profiles.map((p) => (
                    <option key={p.profile_id} value={p.profile_id}>
                      Mẫu: {p.profile_name}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          </div>

          {/* Column Mapping & Save Factory Profile */}
          <div className="space-y-3 rounded-xl border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--navy)]">
                <SlidersHorizontal className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>Ánh xạ cột &amp; Lưu mẫu nhà máy</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  data-testid="wp-bcc-profile-name-input"
                  placeholder="Tên mẫu nhà máy..."
                  className="h-8 w-52 rounded-lg border border-border bg-surface px-2 text-xs"
                  value={profileNameInput}
                  onChange={(e) => setProfileNameInput(e.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  loading={busySaveProfile}
                  data-testid="wp-bcc-save-profile-btn"
                  onClick={() => void handleSaveFactoryProfile()}
                >
                  Lưu mẫu nhà máy
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
              <div className={styles.field}>
                <label className={styles.fieldLabel}>Archetype</label>
                <select
                  className="h-8 rounded-lg border border-border bg-surface px-2 text-xs"
                  value={configDraft.archetype}
                  onChange={(e) =>
                    setConfigDraft((prev) =>
                      prev
                        ? { ...prev, archetype: e.target.value as BccProfileArchetype }
                        : prev,
                    )
                  }
                >
                  {BCC_PROFILE_ARCHETYPES.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>
              <div className={styles.field}>
                <label className={styles.fieldLabel}>Dòng tiêu đề</label>
                <input
                  type="number"
                  min={1}
                  className="h-8 rounded-lg border border-border bg-surface px-2 text-xs"
                  value={configDraft.header_row}
                  onChange={(e) =>
                    setConfigDraft((prev) =>
                      prev ? { ...prev, header_row: Number(e.target.value) || 1 } : prev,
                    )
                  }
                />
              </div>
              <div className={styles.field}>
                <label className={styles.fieldLabel}>Dòng bắt đầu</label>
                <input
                  type="number"
                  min={1}
                  className="h-8 rounded-lg border border-border bg-surface px-2 text-xs"
                  value={configDraft.data_start_row}
                  onChange={(e) =>
                    setConfigDraft((prev) =>
                      prev ? { ...prev, data_start_row: Number(e.target.value) || 2 } : prev,
                    )
                  }
                />
              </div>
              {(
                [
                  { key: "employee_code_col", label: "Cột Mã NV" },
                  { key: "worker_name_col", label: "Cột Họ tên" },
                  { key: "cccd_col", label: "Cột CCCD" },
                  { key: "recruiter_col", label: "Cột Người tuyển" },
                  { key: "join_date_col", label: "Cột Ngày vào" },
                  { key: "leave_date_col", label: "Cột Ngày nghỉ" },
                  { key: "shift_label_col", label: "Cột Loại ca" },
                  { key: "date_col_start", label: "Cột Ngày đầu" },
                  { key: "date_col_end", label: "Cột Ngày cuối" },
                ] as const
              ).map((field) => (
                <div key={field.key} className={styles.field}>
                  <label className={styles.fieldLabel}>{field.label}</label>
                  <input
                    type="number"
                    min={1}
                    max={160}
                    placeholder="—"
                    className="h-8 rounded-lg border border-border bg-surface px-2 text-xs"
                    value={configDraft.columns[field.key] ?? ""}
                    onChange={(e) =>
                      setConfigDraft((prev) =>
                        prev
                          ? {
                              ...prev,
                              columns: {
                                ...prev.columns,
                                [field.key]: parseOptionalCol(e.target.value),
                              },
                            }
                          : prev,
                      )
                    }
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Inline 1-Click Recruiter Alias Quick-Map Table (Top-3 suggestions) */}
          {inspectData.recruiter_resolution.results.length > 0 ? (
            <div
              className="space-y-2 rounded-xl border border-amber-300/70 bg-amber-50/40 p-3 dark:border-amber-700/40 dark:bg-amber-950/20"
              data-testid="wp-bcc-recruiter-quick-map"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-[var(--navy)]">
                  Ánh xạ nhanh Người tuyển ({inspectData.recruiter_resolution.mapped_count}/
                  {inspectData.recruiter_resolution.results.length} đã khớp ·{" "}
                  {unmappedRecruiters.length} chưa ánh xạ)
                </span>
              </div>

              {unmappedRecruiters.length > 0 ? (
                <DataTableContainer>
                  <table className="w-full min-w-[760px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-border text-[11px] uppercase text-muted">
                        <th className="px-2 py-1.5">Tên trên BCC</th>
                        <th className="px-2 py-1.5">Gợi ý Top 3 (1-click)</th>
                        <th className="px-2 py-1.5">Chọn thủ công (Nội bộ / Vendor)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/70">
                      {unmappedRecruiters.map((item) => {
                        const isBusy = busyQuickMap === item.normalized_alias;
                        const selectedOptId = quickMapDrafts[item.normalized_alias] ?? "";
                        return (
                          <tr
                            key={item.normalized_alias}
                            data-testid={`wp-quick-map-row-${item.normalized_alias}`}
                          >
                            <td className="px-2 py-2 font-semibold text-[var(--navy)]">
                              {item.raw_alias}
                            </td>
                            <td className="px-2 py-2">
                              <div className="flex flex-wrap gap-1">
                                {item.suggestions.slice(0, 3).map((sug) => (
                                  <Button
                                    key={sug.recruiter_id}
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={isBusy}
                                    data-testid={`wp-quick-map-sug-${sug.recruiter_id}`}
                                    onClick={() =>
                                      void handleQuickMapRecruiter(
                                        item.raw_alias,
                                        item.normalized_alias,
                                        {
                                          recruiterId: sug.recruiter_id,
                                          displayLabel: sug.recruiter_display_name || sug.display_name,
                                        },
                                      )
                                    }
                                  >
                                    {sug.provider_type === "vendor" ? "[Vendor] " : ""}
                                    {sug.recruiter_display_name || sug.display_name}
                                    {sug.personnel_code ? ` (${sug.personnel_code})` : ""}
                                  </Button>
                                ))}
                                {item.suggestions.length === 0 ? (
                                  <span className="text-[11px] text-muted">Chưa có gợi ý gần</span>
                                ) : null}
                              </div>
                            </td>
                            <td className="px-2 py-2">
                              <div className="flex items-center gap-1.5">
                                <select
                                  aria-label={`Chọn đích cho ${item.raw_alias}`}
                                  className="h-8 max-w-[15rem] rounded-lg border border-border bg-surface px-2 text-xs"
                                  value={selectedOptId}
                                  onChange={(e) =>
                                    setQuickMapDrafts((prev) => ({
                                      ...prev,
                                      [item.normalized_alias]: e.target.value,
                                    }))
                                  }
                                >
                                  <option value="">-- Chọn Nội bộ / Vendor --</option>
                                  <option value="__SYSTEM_POOL__">
                                    SYSTEM_POOL (Nguồn chung)
                                  </option>
                                  {inspectData.recruiter_resolution.recruiter_options.map(
                                    (opt) => (
                                      <option key={opt.recruiter_id} value={opt.recruiter_id}>
                                        {opt.provider_type === "vendor" ? "[Vendor] " : "[Nội bộ] "}
                                        {opt.display_name}
                                        {opt.personnel_code ? ` (${opt.personnel_code})` : ""}
                                      </option>
                                    ),
                                  )}
                                </select>
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  disabled={isBusy || !selectedOptId}
                                  onClick={() => {
                                    if (selectedOptId === "__SYSTEM_POOL__") {
                                      void handleQuickMapRecruiter(
                                        item.raw_alias,
                                        item.normalized_alias,
                                        {
                                          poolCode: "SYSTEM_POOL",
                                          displayLabel: "SYSTEM_POOL",
                                        },
                                      );
                                      return;
                                    }
                                    const opt =
                                      inspectData.recruiter_resolution.recruiter_options.find(
                                        (o) => o.recruiter_id === selectedOptId,
                                      );
                                    if (opt) {
                                      void handleQuickMapRecruiter(
                                        item.raw_alias,
                                        item.normalized_alias,
                                        {
                                          recruiterId: opt.recruiter_id,
                                          displayLabel: opt.display_name,
                                        },
                                      );
                                    }
                                  }}
                                >
                                  Lưu
                                </Button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </DataTableContainer>
              ) : (
                <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Tất cả tên người tuyển trong file đã được ánh xạ chuẩn.</span>
                </div>
              )}
            </div>
          ) : null}

          {/* Masked Preview Rows */}
          {inspectData.inspection.preview_rows.length > 0 ? (
            <DataTableContainer>
              <table className="w-full min-w-[640px] text-left text-[11px]">
                <thead>
                  <tr className="border-b border-border text-muted">
                    <th className="px-2 py-1">Dòng</th>
                    {inspectData.inspection.header_preview.slice(0, 10).map((h) => (
                      <th key={h.col} className="px-2 py-1 font-mono">
                        {h.col_letter} ({h.col}): {h.label || "—"}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {inspectData.inspection.preview_rows.slice(0, 8).map((r) => (
                    <tr key={r.row_number}>
                      <td className="px-2 py-1 font-mono text-muted">{r.row_number}</td>
                      {r.cells.slice(0, 10).map((cell, idx) => (
                        <td key={idx} className="max-w-[10rem] truncate px-2 py-1">
                          {cell || "—"}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <Button type="button" variant="outline" size="sm" onClick={() => setStep(1)}>
              ← Chọn file khác
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={busyImport}
              data-testid="wp-bcc-confirm-import-btn"
              onClick={() => void handleConfirmImport()}
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Xác nhận Import BCC</span>
            </Button>
          </div>
        </div>
      ) : null}

      {/* STEP 3: Import Result Summary */}
      {step === 3 && importSummary ? (
        <div className="space-y-3" data-testid="wp-smart-bcc-step-3">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Tổng NLĐ đã import</div>
              <div className={styles.kpiValue}>
                {importSummary.matching_summary.total_rows ?? 0}
              </div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Khớp tự động</div>
              <div className={styles.kpiValue}>
                {importSummary.matching_summary.auto_deterministic_count ?? 0}
              </div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Mượn CCCD khớp</div>
              <div className={styles.kpiValue}>
                {importSummary.matching_summary.borrowed_cccd_match_count ?? 0}
              </div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Lệch người tuyển</div>
              <div className={styles.kpiValue}>
                {importSummary.matching_summary.recruiter_mismatch_count ?? 0}
              </div>
            </div>
          </div>

          {(importSummary.matching_summary.recruiter_mismatch_count ?? 0) > 0 ? (
            <StatusBanner tone="warning" title="Phát hiện RECRUITER_MISMATCH">
              <p className="text-xs">
                <AlertTriangle className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
                Có {importSummary.matching_summary.recruiter_mismatch_count} dòng lệch người
                tuyển giữa file BCC và hồ sơ gốc BI. Hệ thống giữ người tuyển chuẩn theo BI và
                gắn cảnh báo trên bảng chi tiết bên dưới.
              </p>
            </StatusBanner>
          ) : null}

          <div className="flex justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setSelectedFile(null);
                setInspectData(null);
                setImportSummary(null);
                setStep(1);
                if (fileInputRef.current) fileInputRef.current.value = "";
              }}
            >
              Import file BCC khác
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
