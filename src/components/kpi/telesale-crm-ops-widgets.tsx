"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CalendarCheck,
  CheckCircle2,
  Clock,
  Phone,
  RefreshCw,
  UserCheck,
} from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import {
  getMilestoneMeta,
  resolveTelesaleKpiErrorMessage,
  type InterviewConfirmationPayload,
  type PostHireCareTaskItem,
  type PostHireWorkerHealth,
  type TelesaleKpiAccess,
} from "@/lib/kpi/telesale-kpi-types";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";
import { cn } from "@/lib/utils";

type ApiEnvelope<T> = {
  ok?: boolean;
  data?: T;
  code?: string;
  error?: string;
};

const HEALTH_OPTIONS: ReadonlyArray<{
  value: PostHireWorkerHealth;
  label: string;
  hint: string;
}> = [
  {
    value: "STABLE",
    label: "Ổn định, đi làm đều",
    hint: "NLĐ hòa nhập tốt, tiếp tục chăm sóc theo mốc tiếp theo.",
  },
  {
    value: "AT_RISK",
    label: "Có nguy cơ nghỉ (Cảnh báo QLDA)",
    hint: "Tự động gửi thông báo cảnh báo sớm cho Quản lý dự án.",
  },
  {
    value: "ISSUE",
    label: "Đang gặp vấn đề (Cảnh báo QLDA)",
    hint: "Tự động gửi thông báo cho QLDA để hỗ trợ tháo gỡ kịp thời.",
  },
  {
    value: "LEFT_JOB",
    label: "NLĐ báo đã nghỉ việc",
    hint: "Ghi nhận trạng thái để đối soát đầu vào với dự án.",
  },
];

function getTodayVnIso(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year")?.value ?? "2026";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`;
}

function buildTelHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const cleaned = phone.replace(/[^\d+]/g, "");
  return cleaned.length >= 8 ? `tel:${cleaned}` : null;
}

export function TelesaleCrmOpsWidgets({
  compact = false,
  className,
}: {
  compact?: boolean;
  className?: string;
}) {
  const notify = useNotify();
  const [access, setAccess] = useState<TelesaleKpiAccess | null>(null);
  const [tasks, setTasks] = useState<PostHireCareTaskItem[]>([]);
  const [interview, setInterview] = useState<InterviewConfirmationPayload | null>(null);
  const [loading, setLoading] = useState(false);

  // Post-hire completion dialog state
  const [activeTask, setActiveTask] = useState<PostHireCareTaskItem | null>(null);
  const [workerHealth, setWorkerHealth] = useState<PostHireWorkerHealth>("STABLE");
  const [reviewRating, setReviewRating] = useState<number>(5);
  const [checkinNote, setCheckinNote] = useState("");
  const [submittingTask, setSubmittingTask] = useState(false);
  const [taskFormError, setTaskFormError] = useState<string | null>(null);

  // 21:00 interview confirmation state
  const [checkedApptIds, setCheckedApptIds] = useState<string[]>([]);
  const [confirmNote, setConfirmNote] = useState("");
  const [submittingConfirm, setSubmittingConfirm] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const accessRes = await fetch("/api/kpi/telesale/access", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const accessJson = (await accessRes.json().catch(() => null)) as ApiEnvelope<TelesaleKpiAccess> | null;
      if (!accessRes.ok || !accessJson?.ok || !accessJson.data?.can_access) {
        setAccess(null);
        return;
      }

      const resolvedAccess = accessJson.data;
      setAccess(resolvedAccess);

      // Show widgets primarily for active Telesale staff or KPI managers
      if (!resolvedAccess.is_telesale && !resolvedAccess.can_manage_kpi) {
        return;
      }

      const [tasksRes, intvRes] = await Promise.all([
        fetch("/api/crm/post-hire-care?status=PENDING&limit=40", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        }),
        fetch("/api/crm/interview-confirmations", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        }),
      ]);

      const tasksJson = (await tasksRes.json().catch(() => null)) as ApiEnvelope<{
        items?: PostHireCareTaskItem[];
      }> | null;
      if (tasksRes.ok && tasksJson?.ok && Array.isArray(tasksJson.data?.items)) {
        setTasks(tasksJson.data.items);
      }

      const intvJson = (await intvRes.json().catch(() => null)) as ApiEnvelope<InterviewConfirmationPayload> | null;
      if (intvRes.ok && intvJson?.ok && intvJson.data) {
        setInterview(intvJson.data);
        const existingConfirmed = intvJson.data.confirmation?.confirmed_appointment_ids;
        if (existingConfirmed && existingConfirmed.length > 0) {
          setCheckedApptIds(existingConfirmed);
        } else {
          setCheckedApptIds(intvJson.data.tomorrow_appointments.map((a) => a.appointment_id));
        }
        setConfirmNote(intvJson.data.confirmation?.note ?? "");
      }
    } catch {
      // Fail quietly so CRM workspace stays resilient
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (active) await loadData();
    })();
    return () => {
      active = false;
    };
  }, [loadData]);

  const todayVn = useMemo(() => getTodayVnIso(), []);
  const overdueTaskCount = useMemo(
    () => tasks.filter((t) => t.due_date < todayVn).length,
    [tasks, todayVn],
  );
  const dueTodayTaskCount = useMemo(
    () => tasks.filter((t) => t.due_date === todayVn).length,
    [tasks, todayVn],
  );

  if (!access || (!access.is_telesale && !access.can_manage_kpi)) {
    return null;
  }

  const openCompleteDialog = (task: PostHireCareTaskItem) => {
    setActiveTask(task);
    setWorkerHealth("STABLE");
    setReviewRating(5);
    setCheckinNote("");
    setTaskFormError(null);
  };

  const handleCompleteTaskSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeTask || submittingTask) return;
    if ((workerHealth === "AT_RISK" || workerHealth === "ISSUE") && checkinNote.trim().length < 3) {
      setTaskFormError("Vui lòng nhập ngắn gọn lý do/vấn đề để QLDA nắm thông tin hỗ trợ NLĐ.");
      return;
    }

    setSubmittingTask(true);
    setTaskFormError(null);
    try {
      const response = await fetch(
        `/api/crm/post-hire-care/${encodeURIComponent(activeTask.task_id)}/complete`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            worker_health: workerHealth,
            review_rating: activeTask.milestone_code === "D1" ? reviewRating : null,
            checkin_note: checkinNote.trim() || null,
            expected_version: activeTask.version,
          }),
        },
      );
      const json = (await response.json().catch(() => null)) as ApiEnvelope<unknown> | null;
      if (!response.ok || !json?.ok) {
        const msg = resolveTelesaleKpiErrorMessage(json?.code ?? json?.error);
        setTaskFormError(msg);
        notify.error({ title: "Chưa lưu được kết quả chăm sóc", description: msg });
        return;
      }

      notify.success({
        title: `Đã hoàn tất chăm sóc ${activeTask.milestone_code}`,
        description:
          workerHealth === "AT_RISK" || workerHealth === "ISSUE"
            ? "Đã ghi nhận KPI và tự động gửi cảnh báo sớm tới Quản lý dự án."
            : "Đã tự động cộng điểm vào bảng KPI Telesale trong ngày.",
      });
      setActiveTask(null);
      await loadData();
    } catch {
      const msg = "Không kết nối được máy chủ. Vui lòng thử lại.";
      setTaskFormError(msg);
      notify.error({ title: "Lỗi kết nối", description: msg });
    } finally {
      setSubmittingTask(false);
    }
  };

  const toggleApptChecked = (appointmentId: string) => {
    setCheckedApptIds((prev) =>
      prev.includes(appointmentId)
        ? prev.filter((id) => id !== appointmentId)
        : [...prev, appointmentId],
    );
  };

  const handleInterviewConfirmSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!interview || submittingConfirm) return;
    setSubmittingConfirm(true);
    try {
      const response = await fetch("/api/crm/interview-confirmations", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          business_date: interview.business_date,
          confirmed_appointment_ids: checkedApptIds,
          note: confirmNote.trim() || null,
        }),
      });
      const json = (await response.json().catch(() => null)) as ApiEnvelope<{
        confirmation?: { on_time?: boolean };
      }> | null;
      if (!response.ok || !json?.ok) {
        notify.error({
          title: "Chưa xác nhận được lịch phỏng vấn",
          description: resolveTelesaleKpiErrorMessage(json?.code ?? json?.error),
        });
        return;
      }
      const onTime = json.data?.confirmation?.on_time === true;
      notify.success({
        title: onTime
          ? "Đã xác nhận lịch phỏng vấn đúng hạn trước 21:00!"
          : "Đã ghi nhận xác nhận lịch phỏng vấn",
        description: onTime
          ? "Hệ thống đã tự động tính đủ 5 điểm tiêu chí Xác nhận lịch PV hôm nay."
          : "Xác nhận được ghi nhận sau mốc 21:00 theo giờ Việt Nam.",
      });
      await loadData();
    } catch {
      notify.error({
        title: "Không kết nối được máy chủ",
        description: "Vui lòng thử lại sau ít giây.",
      });
    } finally {
      setSubmittingConfirm(false);
    }
  };

  const visibleTasks = compact ? tasks.slice(0, 5) : tasks.slice(0, 10);
  const confirmedAlready = Boolean(interview?.confirmation);
  const confirmedOnTime = interview?.confirmation?.on_time === true;

  return (
    <section
      aria-label="Vận hành KPI Telesale trong ngày"
      data-testid="telesale-crm-ops-widgets"
      className={cn(
        "rounded-2xl border border-border/80 bg-surface-muted/40 p-3.5 sm:p-4 space-y-3",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary">
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-[var(--navy)]">
              Nhiệm vụ KPI Telesale hôm nay
            </h3>
            <p className="text-xs text-muted">
              Hoàn tất trực tiếp 1 chạm — hệ thống tự động chấm điểm KPI không cần báo cáo tay.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            loading={loading}
            onClick={() => void loadData()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Làm mới</span>
          </Button>
          <Link
            href="/kpi/telesale"
            data-testid="telesale-ops-open-kpi-link"
            className={buttonClasses({ variant: "soft", size: "sm" })}
          >
            <span>Bảng điểm KPI của tôi</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      </div>

      <div className={cn("grid gap-3", compact ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-2")}>
        {/* Widget 1: Post-Hire Care D+1 / D+3 / D+7 / D+10 */}
        <article
          data-testid="widget-post-hire-care"
          className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-surface p-3.5"
        >
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <UserCheck className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                <h4 className="text-sm font-semibold text-[var(--navy)]">
                  Chăm sóc NLĐ sau nhận việc (D+1 / D+3 / D+7 / D+10)
                </h4>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {overdueTaskCount > 0 ? (
                  <StatusBadge tone="danger" dot>
                    {overdueTaskCount} quá hạn
                  </StatusBadge>
                ) : null}
                <StatusBadge tone={dueTodayTaskCount > 0 ? "warning" : "neutral"}>
                  {tasks.length} mốc chờ
                </StatusBadge>
              </div>
            </div>

            {visibleTasks.length === 0 ? (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3 py-2.5 text-xs text-emerald-800 dark:text-emerald-200">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Không còn mốc chăm sóc D+1/D+3/D+7/D+10 tồn đọng hôm nay.</span>
              </div>
            ) : (
              <div className="divide-y divide-border/70 rounded-xl border border-border/70">
                {visibleTasks.map((task) => {
                  const mMeta = getMilestoneMeta(task.milestone_code);
                  const isOverdue = task.due_date < todayVn;
                  const isDueToday = task.due_date === todayVn;
                  const telHref = buildTelHref(task.worker_phone);

                  return (
                    <div
                      key={task.task_id}
                      data-testid={`post-hire-task-row-${task.milestone_code}`}
                      className="flex flex-wrap items-center justify-between gap-2 p-2.5"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge tone={mMeta.tone}>{mMeta.badge}</StatusBadge>
                          <span className="text-xs font-semibold text-[var(--navy)] truncate">
                            {task.worker_name || task.worker_code || "NLĐ"}
                          </span>
                          {isOverdue ? (
                            <StatusBadge tone="danger">Quá hạn</StatusBadge>
                          ) : isDueToday ? (
                            <StatusBadge tone="warning">Hôm nay</StatusBadge>
                          ) : null}
                        </div>
                        <p className="text-[11px] text-muted truncate">
                          {task.project_name || task.project_id} · Hạn {formatVnDate(task.due_date)}
                          {task.worker_phone ? ` · ${task.worker_phone}` : ""}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {telHref ? (
                          <a
                            href={telHref}
                            className={buttonClasses({ variant: "outline", size: "sm" })}
                          >
                            <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Gọi</span>
                          </a>
                        ) : null}
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          onClick={() => openCompleteDialog(task)}
                        >
                          <span>Hoàn tất CS</span>
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {tasks.length > visibleTasks.length ? (
              <p className="text-[11px] text-muted">
                Đang hiển thị {visibleTasks.length}/{tasks.length} mốc đến hạn gần nhất.
              </p>
            ) : null}
          </div>
        </article>

        {/* Widget 2: Daily 21:00 Tomorrow Interview Confirmation */}
        <article
          data-testid="widget-interview-confirm-21h"
          className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-surface p-3.5"
        >
          <form onSubmit={(e) => void handleInterviewConfirmSubmit(e)} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarCheck className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                <h4 className="text-sm font-semibold text-[var(--navy)]">
                  Xác nhận lịch phỏng vấn ngày mai
                </h4>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge tone="neutral">
                  <Clock className="h-3 w-3" aria-hidden="true" />
                  <span>Hạn {interview?.deadline_vn ?? "21:00"}</span>
                </StatusBadge>
                {confirmedAlready ? (
                  <StatusBadge tone={confirmedOnTime ? "success" : "warning"}>
                    {confirmedOnTime ? "Đã xác nhận đúng hạn (+5đ)" : "Đã xác nhận (sau 21:00)"}
                  </StatusBadge>
                ) : (
                  <StatusBadge tone="warning" dot>
                    Chưa xác nhận hôm nay
                  </StatusBadge>
                )}
              </div>
            </div>

            <p className="text-xs text-muted">
              Ngày phỏng vấn:{" "}
              <strong className="text-foreground">
                {formatVnDate(interview?.target_interview_date)}
              </strong>
              {interview?.confirmation?.confirmed_at
                ? ` · Lần gần nhất: ${formatVnDateTime(interview.confirmation.confirmed_at)}`
                : ""}
            </p>

            {interview && interview.tomorrow_appointments.length > 0 ? (
              <fieldset className="space-y-1.5">
                <legend className="text-xs font-medium text-[var(--navy)]">
                  Danh sách ứng viên hẹn phỏng vấn ngày mai ({interview.tomorrow_appointments.length})
                </legend>
                <div className="max-h-44 overflow-y-auto divide-y divide-border/70 rounded-xl border border-border/70">
                  {interview.tomorrow_appointments.map((appt) => {
                    const checked = checkedApptIds.includes(appt.appointment_id);
                    const inputId = `confirm-appt-${appt.appointment_id}`;
                    return (
                      <div key={appt.appointment_id} className="flex items-start gap-2.5 p-2.5">
                        <input
                          id={inputId}
                          name="confirmed_appointment_ids"
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleApptChecked(appt.appointment_id)}
                          className="mt-0.5 h-4 w-4 rounded border-border accent-[var(--primary)]"
                        />
                        <label htmlFor={inputId} className="min-w-0 flex-1 cursor-pointer text-xs">
                          <span className="font-semibold text-[var(--navy)]">
                            {appt.contact_name}
                          </span>
                          <span className="block text-[11px] text-muted">
                            {appt.project_name || appt.target_project_id || "Chưa gán dự án"} ·{" "}
                            {formatVnDateTime(appt.scheduled_at)}
                          </span>
                        </label>
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            ) : (
              <div className="rounded-xl border border-border/70 bg-surface-muted/40 px-3 py-2 text-xs text-muted">
                Chưa có lịch hẹn phỏng vấn nào cho ngày mai. Bạn vẫn bấm nút bên dưới trước{" "}
                <strong>{interview?.deadline_vn ?? "21:00"}</strong> để chốt xác nhận đúng hạn (5đ KPI).
              </div>
            )}

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <label htmlFor="telesale-confirm-note" className="sr-only">
                  Ghi chú xác nhận lịch phỏng vấn
                </label>
                <input
                  id="telesale-confirm-note"
                  name="confirm_note"
                  type="text"
                  value={confirmNote}
                  onChange={(e) => setConfirmNote(e.target.value)}
                  maxLength={300}
                  placeholder="Ghi chú ngắn (tùy chọn, VD: Đã gọi nhắc 100% ứng viên)"
                  className="h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs text-foreground placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                />
              </div>
              <Button
                type="submit"
                variant={confirmedOnTime ? "outline" : "primary"}
                size="sm"
                loading={submittingConfirm}
                data-testid="submit-interview-confirm-btn"
              >
                <CalendarCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{confirmedAlready ? "Cập nhật xác nhận" : "Xác nhận lịch PV"}</span>
              </Button>
            </div>
          </form>
        </article>
      </div>

      {/* Post-Hire Care Completion Dialog */}
      <FormDialog
        open={activeTask !== null}
        onOpenChange={(open) => {
          if (!open) setActiveTask(null);
        }}
        title={
          activeTask
            ? `Hoàn tất chăm sóc ${activeTask.milestone_code} — ${activeTask.worker_name ?? "NLĐ"}`
            : "Hoàn tất chăm sóc NLĐ"
        }
        description={
          activeTask
            ? `${activeTask.project_name || activeTask.project_id} · Ngày nhận việc ${formatVnDate(activeTask.first_work_date)} · Hạn chăm sóc ${formatVnDate(activeTask.due_date)}`
            : undefined
        }
        closeDisabled={submittingTask}
        dataTestId="post-hire-complete-dialog"
      >
        <form onSubmit={(e) => void handleCompleteTaskSubmit(e)} className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold uppercase tracking-wide text-[var(--navy)]">
              Tình trạng NLĐ hiện tại <span aria-hidden="true" className="text-rose-600">*</span>
            </legend>
            <div className="space-y-2">
              {HEALTH_OPTIONS.map((opt) => {
                const radioId = `post-hire-health-${opt.value}`;
                return (
                  <label
                    key={opt.value}
                    htmlFor={radioId}
                    className={cn(
                      "flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors",
                      workerHealth === opt.value
                        ? "border-primary bg-primary/5"
                        : "border-border hover:bg-surface-muted/50",
                    )}
                  >
                    <input
                      id={radioId}
                      type="radio"
                      name="worker_health"
                      value={opt.value}
                      checked={workerHealth === opt.value}
                      onChange={() => {
                        setWorkerHealth(opt.value);
                        setTaskFormError(null);
                      }}
                      className="mt-0.5 h-4 w-4 accent-[var(--primary)]"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-semibold text-[var(--navy)]">
                        {opt.label}
                      </span>
                      <span className="block text-[11px] text-muted">{opt.hint}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {workerHealth === "AT_RISK" || workerHealth === "ISSUE" ? (
            <div
              role="status"
              className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Ngay sau khi lưu, hệ thống sẽ <strong>tự động gửi cảnh báo sớm cho QLDA phụ trách dự án</strong> để phối hợp giữ chân NLĐ.
              </span>
            </div>
          ) : null}

          {activeTask?.milestone_code === "D1" ? (
            <fieldset className="space-y-1.5">
              <legend className="text-xs font-semibold text-[var(--navy)]">
                Đánh giá mức độ hài lòng ngày đầu của NLĐ (1–5 sao)
              </legend>
              <div className="flex flex-wrap gap-2">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    aria-pressed={reviewRating === star}
                    onClick={() => setReviewRating(star)}
                    className={cn(
                      "min-h-9 rounded-xl border px-3 text-xs font-semibold transition-colors",
                      reviewRating === star
                        ? "border-primary bg-primary text-white"
                        : "border-border bg-surface text-foreground hover:bg-surface-muted",
                    )}
                  >
                    {star} ★
                  </button>
                ))}
              </div>
            </fieldset>
          ) : null}

          <div className="space-y-1.5">
            <label
              htmlFor="post-hire-checkin-note"
              className="block text-xs font-semibold text-[var(--navy)]"
            >
              Ghi chú cuộc gọi hỏi thăm{" "}
              {workerHealth === "AT_RISK" || workerHealth === "ISSUE" ? (
                <span className="text-rose-600">*</span>
              ) : (
                <span className="font-normal text-muted">(tùy chọn)</span>
              )}
            </label>
            <textarea
              id="post-hire-checkin-note"
              name="checkin_note"
              rows={3}
              maxLength={1000}
              value={checkinNote}
              onChange={(e) => {
                setCheckinNote(e.target.value);
                setTaskFormError(null);
              }}
              aria-invalid={taskFormError ? "true" : undefined}
              placeholder="VD: NLĐ đã nhận ca sáng, phản hồi môi trường làm việc tốt..."
              className="w-full rounded-xl border border-border bg-surface p-3 text-xs text-foreground placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>

          {taskFormError ? (
            <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-300">
              {taskFormError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submittingTask}
              onClick={() => setActiveTask(null)}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={submittingTask}>
              Lưu kết quả chăm sóc
            </Button>
          </div>
        </form>
      </FormDialog>
    </section>
  );
}
