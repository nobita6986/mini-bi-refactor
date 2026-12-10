"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  CalendarCheck,
  CalendarClock,
  ExternalLink,
  Inbox,
  ListFilter,
  Phone,
  Plus,
  RefreshCw,
  Sparkles,
  UserPlus,
} from "lucide-react";

import {
  formatCrmAttemptOutcomeLabel,
  type CrmAccess,
  type CrmCatalogs,
  type CrmTodayWorkspace as CrmTodayWorkspaceData,
} from "@/lib/crm/crm-contract";
import { EmptyState } from "@/components/reporting/empty-state";
import { ErrorState } from "@/components/reporting/error-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { cn } from "@/lib/utils";
import {
  crmApiFetch,
  crmJsonRequest,
  formatHcmDateTime,
  getOffboardingOriginBadge,
  newIdempotencyKey,
} from "./crm-client-helpers";
import { CrmLeadDrawer } from "./crm-lead-drawer";
import { CrmNewLeadDrawer } from "./crm-new-lead-drawer";
import {
  CRM_STAGE_LABELS,
  CrmQuickLogPopover,
  type CrmServerAccess,
  isOverdueIso,
  toTelHref,
  toZaloHref,
} from "./crm-quick-log-popover";
import { CrmTagBadge } from "./crm-tag-badge";
import styles from "./crm-shared.module.css";

const APPT_KIND_LABELS: Readonly<Record<string, string>> = {
  CALLBACK: "Gọi lại",
  INTERVIEW: "Phỏng vấn",
};

export function CrmTodayWorkspace({
  access,
  initialToday,
}: {
  access: CrmServerAccess;
  initialToday?: CrmTodayWorkspaceData | null;
}) {
  const router = useRouter();
  const notify = useNotify();
  const skipInitialFetchRef = useRef(initialToday !== undefined);

  const [today, setToday] = useState<CrmTodayWorkspaceData | null>(
    initialToday ?? null,
  );
  const [crmAccess, setCrmAccess] = useState<CrmAccess | null>(null);
  const [catalogs, setCatalogs] = useState<CrmCatalogs | null>(null);
  const [loading, setLoading] = useState(initialToday === undefined);
  const [error, setError] = useState<string | null>(null);

  const [claimingNext, setClaimingNext] = useState(false);
  const [drawerCycleId, setDrawerCycleId] = useState<string | null>(null);
  const [newLeadOpen, setNewLeadOpen] = useState(false);

  const fetchWorkspace = useCallback(async () => {
    const [todayRes, accessRes, catalogsRes] = await Promise.all([
      crmApiFetch<CrmTodayWorkspaceData>("/api/crm/today"),
      crmApiFetch<CrmAccess>("/api/crm/access"),
      crmApiFetch<CrmCatalogs>("/api/crm/catalogs"),
    ]);
    setLoading(false);
    if (!todayRes.ok) {
      setError(todayRes.message);
      return;
    }
    setError(null);
    setToday(todayRes.data);
    if (accessRes.ok) setCrmAccess(accessRes.data);
    if (catalogsRes.ok) setCatalogs(catalogsRes.data);
  }, []);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    await fetchWorkspace();
  }, [fetchWorkspace]);

  useEffect(() => {
    if (skipInitialFetchRef.current) {
      skipInitialFetchRef.current = false;
      return;
    }
    let active = true;
    void (async () => {
      await Promise.resolve();
      if (active) await fetchWorkspace();
    })();
    return () => {
      active = false;
    };
  }, [fetchWorkspace]);

  const orderedDueIds = useMemo(
    () => (today?.due_cycles ?? []).map((item) => item.care_cycle_id),
    [today],
  );

  const myCycleIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of today?.due_cycles ?? []) {
      ids.add(item.care_cycle_id);
    }
    for (const appt of today?.today_appointments ?? []) {
      ids.add(appt.care_cycle_id);
    }
    return ids;
  }, [today]);

  const activeTags = useMemo(
    () => (catalogs?.tags ?? []).filter((t) => t.active !== false),
    [catalogs],
  );

  const handleClaimNext = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setClaimingNext(true);
    const key = newIdempotencyKey("claim1");
    const res = await crmJsonRequest<{
      affected_count: number;
      affected_cycle_ids: string[];
    }>("/api/crm/leads/assign", {
      method: "POST",
      body: {
        action: "CLAIM",
        claim_count: 1,
        pool_bucket: "GENERAL",
        idempotency_key: key,
      },
      idempotencyKey: key,
    });
    setClaimingNext(false);
    if (!res.ok) {
      notify.error({ title: "Chưa nhận được việc mới", description: res.message });
      return;
    }
    const claimedId = res.data.affected_cycle_ids?.[0] ?? null;
    if (!claimedId || res.data.affected_count === 0) {
      notify.info({ title: "Kho chờ hiện đã hết lead khả dụng" });
      void loadWorkspace();
      return;
    }
    notify.success({ title: "Đã nhận 1 hồ sơ từ Kho chờ" });
    setDrawerCycleId(claimedId);
    void loadWorkspace();
  };

  const canSelfClaim = crmAccess?.can_self_claim_queue ?? false;
  const canManage = Boolean(crmAccess?.can_manage_crm || access.canManageCrm);
  const canViewVendorPool = canSelfClaim || canManage;

  return (
    <PageShell>
      <div className={styles.crmShell}>
        <PageHeader
          title="Việc cần xử lý hôm nay"
          description={
            today
              ? `Ngày làm việc ${today.today_vn} · Bạn đang phụ trách ${today.counts.my_assigned_open} hồ sơ đang mở.`
              : "Tổng hợp cuộc gọi quá hạn, lịch hẹn trong ngày và kho chờ chăm sóc."
          }
          actions={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void loadWorkspace()}
                loading={loading}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Làm mới</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setNewLeadOpen(true)}
              >
                <UserPlus className="h-3.5 w-3.5" />
                <span>+ Thêm lead</span>
              </Button>
              <Link
                href="/crm/leads"
                className={buttonClasses({ variant: "primary", size: "sm" })}
              >
                <ListFilter className="h-3.5 w-3.5" />
                <span>Hồ sơ & Chăm sóc</span>
              </Link>
              {access.canManageCrm ? (
                <Link
                  href="/crm/management"
                  className={buttonClasses({ variant: "ghost", size: "sm" })}
                >
                  <span>Điều phối CRM</span>
                </Link>
              ) : null}
            </>
          }
        />

        {error ? (
          <ErrorState title="Không tải được màn hình Hôm nay" detail={error} />
        ) : null}

        {today ? (
          <>
            {/* 6 Interactive KPI Cards */}
            <section aria-label="Chỉ số xử lý trong ngày" className={styles.kpiGrid}>
              <button
                type="button"
                onClick={() => router.push("/crm/leads?only_overdue=true")}
                data-tone={today.counts.overdue_callbacks > 0 ? "danger" : undefined}
                className={styles.kpiCard}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={styles.kpiLabel}>Quá hạn gọi lại</span>
                  <AlertCircle className="h-4 w-4 text-rose-600 dark:text-rose-300 shrink-0" />
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className={styles.kpiValue}>{today.counts.overdue_callbacks}</span>
                  <span className="text-[11px] font-medium text-primary">Xem ngay</span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => router.push("/crm/leads?schedule_filter=TODAY")}
                data-tone={today.counts.due_today_callbacks > 0 ? "warning" : undefined}
                className={styles.kpiCard}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={styles.kpiLabel}>Lịch gọi hôm nay</span>
                  <Phone className="h-4 w-4 text-amber-600 dark:text-amber-300 shrink-0" />
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className={styles.kpiValue}>{today.counts.due_today_callbacks}</span>
                  <span className="text-[11px] font-medium text-primary">Mở danh sách</span>
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  router.push("/crm/leads?stage=INTERVIEW_SCHEDULED&schedule_filter=TODAY")
                }
                data-tone={today.counts.today_interviews > 0 ? "success" : undefined}
                className={styles.kpiCard}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={styles.kpiLabel}>Lịch phỏng vấn hôm nay</span>
                  <CalendarClock className="h-4 w-4 text-sky-600 dark:text-sky-300 shrink-0" />
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className={styles.kpiValue}>{today.counts.today_interviews}</span>
                  <span className="text-[11px] font-medium text-primary">Xem lịch</span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => router.push("/crm/leads?only_new_inbound=true")}
                data-tone={today.counts.new_inbound_touches > 0 ? "primary" : undefined}
                className={styles.kpiCard}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={styles.kpiLabel}>Khách Web/OA mới tương tác</span>
                  <Sparkles className="h-4 w-4 text-primary shrink-0" />
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className={styles.kpiValue}>{today.counts.new_inbound_touches}</span>
                  <span className="text-[11px] font-medium text-primary">Phản hồi</span>
                </div>
              </button>

              <div className={styles.kpiCard}>
                <button
                  type="button"
                  onClick={() => router.push("/crm/leads?queue_state=QUEUED")}
                  className="flex flex-col gap-2 text-left"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={styles.kpiLabel}>Kho chờ khả dụng</span>
                    <Inbox className="h-4 w-4 text-muted shrink-0" />
                  </div>
                  <span className={styles.kpiValue}>{today.counts.queued_available}</span>
                </button>
                {canSelfClaim ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={claimingNext}
                    disabled={today.counts.queued_available === 0}
                    onClick={handleClaimNext}
                    className="w-full"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Nhận việc ngay</span>
                  </Button>
                ) : (
                  <Link
                    href="/crm/leads?queue_state=ASSIGNED"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                  >
                    <span>Xem việc được giao</span>
                    <ArrowRight className="h-3 w-3" />
                  </Link>
                )}
              </div>

              {canViewVendorPool ? (
                <div
                  data-testid="crm-today-vendor-pool-card"
                  data-tone={(today.counts.vendor_queued_available ?? 0) > 0 ? "warning" : undefined}
                  className={styles.kpiCard}
                >
                  <div className="flex flex-col gap-2 text-left">
                    <div className="flex items-center justify-between gap-2">
                      <span className={styles.kpiLabel}>Kho NLĐ Vendor nghỉ</span>
                      <Inbox className="h-4 w-4 text-amber-600 dark:text-amber-300 shrink-0" />
                    </div>
                    <span className={styles.kpiValue}>
                      {today.counts.vendor_queued_available ?? 0}
                    </span>
                  </div>
                  <Link
                    href="/crm/leads?queue_state=QUEUED&pool_bucket=VENDOR_OFFBOARDING"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                  >
                    Mở kho Vendor →
                  </Link>
                </div>
              ) : null}
            </section>

            {/* 2-Column Workspace */}
            <div className={styles.todayColumns}>
              {/* Left Column: Due Cycles */}
              <section className={styles.crmPanel}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
                  <div>
                    <h2 className="text-sm font-semibold text-[var(--navy)] sm:text-base">
                      Việc cần gọi xử lý ngay
                    </h2>
                    <p className="text-xs text-muted">
                      Ưu tiên khách quá hạn, tương tác mới từ Web/OA và ứng viên mới nhận.
                    </p>
                  </div>
                  <StatusBadge tone={today.due_cycles.length > 0 ? "warning" : "neutral"}>
                    {today.due_cycles.length} hồ sơ
                  </StatusBadge>
                </div>

                {today.due_cycles.length === 0 ? (
                  <div className="p-4">
                    <EmptyState
                      title="Không có hồ sơ tồn đọng cần gọi ngay"
                      description="Bạn có thể nhận thêm hồ sơ mới từ Kho chờ hoặc mở danh sách toàn bộ leads."
                    />
                  </div>
                ) : (
                  <div className={styles.queueList}>
                    {today.due_cycles.map((item) => {
                      const overdue = isOverdueIso(item.next_action_due_at);
                      const telHref = toTelHref(item.primary_phone);
                      const zaloHref = toZaloHref(item.primary_phone);
                      const originBadge = getOffboardingOriginBadge(
                        item.offboarding_origin_kind,
                        item.offboarding_partner_name,
                      );
                      return (
                        <div key={item.care_cycle_id} className={styles.queueRow}>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setDrawerCycleId(item.care_cycle_id)}
                                className="text-sm font-semibold text-[var(--navy)] hover:text-primary hover:underline text-left"
                              >
                                {item.full_name}
                              </button>
                              <StatusBadge tone="info">
                                {CRM_STAGE_LABELS[item.stage]}
                              </StatusBadge>
                              {originBadge ? (
                                <StatusBadge tone={originBadge.tone}>
                                  {originBadge.label}
                                </StatusBadge>
                              ) : null}
                              {item.has_new_inbound_touch ? (
                                <StatusBadge tone="primary">Mới tương tác</StatusBadge>
                              ) : null}
                              {item.reapplied_after_dnc ? (
                                <StatusBadge tone="danger">Khách chủ động ứng tuyển lại</StatusBadge>
                              ) : null}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                              <span className={cn("font-semibold text-foreground", styles.tabular)}>
                                {item.primary_phone ?? "Chưa có SĐT"}
                              </span>
                              {originBadge?.detail ? (
                                <span>{originBadge.detail}</span>
                              ) : null}
                              {item.target_project_name ? (
                                <span>Dự án: {item.target_project_name}</span>
                              ) : null}
                              {item.last_outcome_code ? (
                                <span>
                                  Lần trước:{" "}
                                  {formatCrmAttemptOutcomeLabel(item.last_outcome_code)}
                                </span>
                              ) : null}
                              {item.next_action_due_at ? (
                                <span
                                  className={cn(
                                    styles.tabular,
                                    overdue
                                      ? "font-semibold text-rose-600 dark:text-rose-300"
                                      : "text-amber-700 dark:text-amber-300",
                                  )}
                                >
                                  {overdue ? "Quá hạn: " : "Hẹn: "}
                                  {formatHcmDateTime(item.next_action_due_at)}
                                </span>
                              ) : null}
                            </div>

                            {(item.tags ?? []).length > 0 ? (
                              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                {(item.tags ?? []).map((tag) => (
                                  <CrmTagBadge key={tag.tag_id} tag={tag} compact />
                                ))}
                              </div>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {telHref ? (
                              <a
                                href={telHref}
                                className={buttonClasses({ variant: "primary", size: "sm" })}
                              >
                                <Phone className="h-3.5 w-3.5" />
                                <span>Gọi</span>
                              </a>
                            ) : null}
                            {zaloHref ? (
                              <a
                                href={zaloHref}
                                target="_blank"
                                rel="noreferrer"
                                className={buttonClasses({ variant: "outline", size: "sm" })}
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                <span>Zalo</span>
                              </a>
                            ) : null}
                            <CrmQuickLogPopover
                              careCycleId={item.care_cycle_id}
                              version={item.version}
                              currentStage={item.stage}
                              availableTags={activeTags}
                              selectedTagIds={(item.tags ?? []).map((t) => t.tag_id)}
                              onSaved={() => void loadWorkspace()}
                            />
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => setDrawerCycleId(item.care_cycle_id)}
                            >
                              <span>Mở Drawer 360°</span>
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Right Column: Today Appointments */}
              <section className={styles.crmPanel}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
                  <div>
                    <h2 className="text-sm font-semibold text-[var(--navy)] sm:text-base">
                      Lịch hẹn trong ngày
                    </h2>
                    <p className="text-xs text-muted">
                      Gọi lại và phỏng vấn hôm nay.
                    </p>
                  </div>
                  <StatusBadge
                    tone={today.today_appointments.length > 0 ? "success" : "neutral"}
                  >
                    {today.today_appointments.length} lịch hẹn
                  </StatusBadge>
                </div>

                {today.today_appointments.length === 0 ? (
                  <div className="p-4">
                    <EmptyState
                      title="Chưa có lịch hẹn trong ngày"
                      description="Các lịch hẹn Gọi lại hoặc Phỏng vấn đặt cho hôm nay sẽ xuất hiện tại đây."
                    />
                  </div>
                ) : (
                  <div className={styles.queueList}>
                    {today.today_appointments.map((appt) => {
                      const telHref = toTelHref(appt.handoff_phone_normalized);
                      const zaloHref = toZaloHref(appt.handoff_phone_normalized);
                      const overdue =
                        appt.status === "SCHEDULED" && isOverdueIso(appt.scheduled_at);
                      return (
                        <div key={appt.appointment_id} className={styles.queueRow}>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setDrawerCycleId(appt.care_cycle_id)}
                                className="text-sm font-semibold text-[var(--navy)] hover:text-primary hover:underline text-left"
                              >
                                {appt.full_name}
                              </button>
                              <StatusBadge
                                tone={
                                  appt.appointment_kind === "INTERVIEW"
                                    ? "primary"
                                    : "warning"
                                }
                              >
                                {APPT_KIND_LABELS[appt.appointment_kind] ?? appt.appointment_kind}
                              </StatusBadge>
                              {overdue ? <StatusBadge tone="danger">Quá giờ</StatusBadge> : null}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                              <span className={cn("font-semibold text-foreground", styles.tabular)}>
                                {formatHcmDateTime(appt.scheduled_at)}
                              </span>
                              {appt.target_project_name ? (
                                <span>{appt.target_project_name}</span>
                              ) : null}
                              {appt.handoff_phone_normalized ? (
                                <span className={styles.tabular}>
                                  {appt.handoff_phone_normalized}
                                </span>
                              ) : null}
                            </div>
                            {appt.note ? (
                              <p className="text-xs text-muted line-clamp-2">{appt.note}</p>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {telHref ? (
                              <a
                                href={telHref}
                                className={buttonClasses({ variant: "primary", size: "sm" })}
                              >
                                <Phone className="h-3.5 w-3.5" />
                                <span>Gọi</span>
                              </a>
                            ) : null}
                            {zaloHref ? (
                              <a
                                href={zaloHref}
                                target="_blank"
                                rel="noreferrer"
                                className={buttonClasses({ variant: "outline", size: "sm" })}
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                <span>Zalo</span>
                              </a>
                            ) : null}
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => setDrawerCycleId(appt.care_cycle_id)}
                            >
                              <span>Mở Drawer 360°</span>
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>

            {today.managed_project_appointments &&
            today.managed_project_appointments.length > 0 ? (
              <section
                data-testid="crm-today-managed-project-appointments"
                aria-label="Ứng viên hẹn đến dự án tôi quản lý"
                className={styles.crmPanel}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <CalendarCheck
                      className="h-4 w-4 shrink-0 text-primary"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold text-[var(--navy)] sm:text-base">
                        Ứng viên hẹn đến dự án tôi quản lý
                      </h2>
                      <p className="text-xs text-muted">
                        Ứng viên có lịch hẹn phỏng vấn sắp đến dự án bạn đang phụ trách (hôm nay và 7 ngày tới).
                      </p>
                    </div>
                  </div>
                  <StatusBadge tone="primary" dot className={styles.tabular}>
                    {today.managed_project_appointments.length} ứng viên
                  </StatusBadge>
                </div>

                <div className={styles.queueList}>
                  {today.managed_project_appointments.map((appt) => {
                    const telHref = toTelHref(appt.phone_normalized);
                    const zaloHref = toZaloHref(appt.phone_normalized);
                    const intakeSearch = appt.worker_code || appt.phone_normalized || "";
                    const intakeHref = intakeSearch
                      ? `/direct-entry/workers?search=${encodeURIComponent(intakeSearch)}`
                      : "/direct-entry/workers";
                    const welcomeNote = [appt.location_text, appt.note]
                      .filter(Boolean)
                      .join(" · ");
                    const canOpenDrawer =
                      canManage || myCycleIds.has(appt.care_cycle_id);
                    return (
                      <div key={appt.appointment_id} className={styles.queueRow}>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {canOpenDrawer ? (
                              <button
                                type="button"
                                onClick={() => setDrawerCycleId(appt.care_cycle_id)}
                                className="text-sm font-semibold text-[var(--navy)] hover:text-primary hover:underline text-left"
                              >
                                {appt.full_name}
                              </button>
                            ) : (
                              <span className="text-sm font-semibold text-[var(--navy)]">
                                {appt.full_name}
                              </span>
                            )}
                            {appt.worker_code ? (
                              <StatusBadge tone="success">
                                {appt.worker_code}
                              </StatusBadge>
                            ) : null}
                            {appt.project_name ? (
                              <StatusBadge tone="info">
                                {appt.project_name}
                              </StatusBadge>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                            <span
                              className={cn(
                                "font-semibold text-foreground",
                                styles.tabular,
                              )}
                            >
                              {formatHcmDateTime(appt.scheduled_at)}
                            </span>
                            <span
                              className={cn(
                                "font-mono font-semibold text-foreground",
                                styles.tabular,
                              )}
                            >
                              {appt.phone_normalized ?? "Chưa có SĐT"}
                            </span>
                            {appt.assigned_display_name ? (
                              <span>NV tư vấn: {appt.assigned_display_name}</span>
                            ) : null}
                          </div>

                          {welcomeNote ? (
                            <p className="text-xs text-muted whitespace-pre-wrap">
                              Ghi chú tiếp đón: {welcomeNote}
                            </p>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {telHref ? (
                            <a
                              href={telHref}
                              className={buttonClasses({ variant: "primary", size: "sm" })}
                            >
                              <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Gọi</span>
                            </a>
                          ) : null}
                          {zaloHref ? (
                            <a
                              href={zaloHref}
                              target="_blank"
                              rel="noreferrer"
                              className={buttonClasses({ variant: "outline", size: "sm" })}
                            >
                              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Zalo</span>
                            </a>
                          ) : null}
                          <Link
                            href={intakeHref}
                            className={buttonClasses({ variant: "secondary", size: "sm" })}
                          >
                            <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Nhập hồ sơ NLĐ</span>
                          </Link>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}
          </>
        ) : loading ? (
          <div className={cn(styles.crmPanel, "p-8 text-center text-sm text-muted")}>
            Đang tải bảng điều phối hôm nay...
          </div>
        ) : null}
      </div>

      <CrmLeadDrawer
        careCycleId={drawerCycleId}
        orderedIds={orderedDueIds}
        catalogs={catalogs}
        access={crmAccess}
        onClose={() => setDrawerCycleId(null)}
        onSelectCycleId={(nextId) => setDrawerCycleId(nextId)}
        onMutated={() => void loadWorkspace()}
      />

      <CrmNewLeadDrawer
        open={newLeadOpen}
        catalogs={catalogs}
        onClose={() => setNewLeadOpen(false)}
        onCreated={(newCycleId) => {
          void loadWorkspace();
          if (newCycleId) setDrawerCycleId(newCycleId);
        }}
      />
    </PageShell>
  );
}
