"use client";

import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  Briefcase,
  CalendarCheck2,
  ClipboardCheck,
  Download,
  ExternalLink,
  Eye,
  FileText,
  History,
  Image as ImageIcon,
  Landmark,
  Link2,
  Link2Off,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  StickyNote,
  Trash2,
  Upload,
  UserMinus,
  UserPlus,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import {
  buildApprovalHubPageHref,
  buildApprovalInboxApiUrl,
  formatApprovalAmountVnd,
  isDynamicEngineInboxItem,
  resolveApprovalSourceLabel,
  resolveApprovalStatusTone,
} from "@/components/approvals/approval-hub-ui-model";
import { BranchFinanceTabPanel } from "@/components/branch-finance/branch-finance-tab-panel";
import type { BranchFinanceDetailView } from "@/components/branch-finance/branch-finance-ui-model";
import { EmptyState } from "@/components/reporting/empty-state";
import {
  projectApprovalInboxResult,
  type ApprovalInboxItem,
  type ApprovalInboxTab,
} from "@/lib/approvals/contract";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import {
  CatalogFilterCombobox,
  type CatalogFilterOption,
} from "@/components/ui/catalog-filter-combobox";
import {
  DATA_TABLE_CLASS,
  DATA_TABLE_HEAD_CLASS,
  DATA_TABLE_ROW_CLASS,
  DATA_TABLE_TD_CLASS,
  DATA_TABLE_TH_CLASS,
  DataTableContainer,
  RowActionCluster,
} from "@/components/ui/data-table";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import { hcmTodayIso, VnDateField } from "@/components/ui/vn-date-field";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import {
  BRANCH_WAREHOUSE_CODE_PATTERN,
  BRANCH_WAREHOUSE_KINDS,
  type BranchAttachmentCategory,
  type BranchAttachmentItem,
  type BranchDetailPermissions,
  type BranchDetailResult,
  type BranchLeaderAssignmentItem,
  type BranchLeaderRoleKind,
  type BranchPersonSummary,
  type BranchProfileDetail,
  type BranchStaffAssignmentItem,
  type BranchWarehouseItem,
  type BranchWarehouseKind,
} from "@/lib/branches/branch-contract";
import { cn } from "@/lib/utils";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";

import styles from "./branch-360.module.css";
import {
  branchAttachmentCategoryLabel,
  branchKindBadgeMeta,
  branchLeaderRoleBadgeMeta,
  branchLifecycleBadgeMeta,
  branchTimelineEventMeta,
  branchWarehouseKindBadgeMeta,
  classifyBranchApiFailure,
  createBranchIdempotencyKey,
  evaluateLeaseExpiryWarning,
  formatBranchVnd,
  formatByteSize,
  INITIAL_WAREHOUSE_DRAFT,
  resolveAllowedAttachmentCategories,
  warehouseToEditDraft,
  type WarehouseFormDraft,
} from "./branch-ui-model";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 " +
  "disabled:cursor-not-allowed disabled:opacity-60";

function personOptionLabel(p: BranchPersonSummary): string {
  return p.personnel_code ? `${p.display_name} · ${p.personnel_code}` : p.display_name;
}

// ---------------------------------------------------------------------------
// Compact Directory Mode (for STAFF_DIRECTORY when can_view_full_tabs === false)
// ---------------------------------------------------------------------------

export function BranchCompactDirectoryView({
  profile,
}: {
  profile: BranchProfileDetail;
}) {
  const kindMeta = branchKindBadgeMeta(profile.branch_kind);
  const statusMeta = branchLifecycleBadgeMeta(profile.lifecycle_status);

  return (
    <section
      className={cn(styles.surfacePanel, "p-5 sm:p-6 space-y-5")}
      data-bi-panel="card"
      data-testid="branch-compact-directory-view"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3">
        <div>
          <h2 className="text-base font-semibold text-[var(--navy)]">
            Thông tin Danh bạ Đơn vị
          </h2>
          <p className="text-xs text-muted">
            Chế độ danh bạ nội bộ — hiển thị thông tin liên hệ và đầu mối phụ trách đơn vị.
          </p>
        </div>
        <StatusBadge tone="neutral">Danh bạ nội bộ</StatusBadge>
      </div>

      <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <dt className="text-xs text-muted">Tên đơn vị</dt>
          <dd className="mt-0.5 font-semibold text-foreground">{profile.display_name}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Mã &amp; Phân loại</dt>
          <dd className="mt-1 flex flex-wrap items-center gap-1.5">
            <span className="font-mono font-medium text-foreground">{profile.branch_code}</span>
            <StatusBadge tone={kindMeta.tone}>{kindMeta.label}</StatusBadge>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Trạng thái hoạt động</dt>
          <dd className="mt-1">
            <StatusBadge tone={statusMeta.tone} dot>
              {statusMeta.label}
            </StatusBadge>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Tỉnh / Thành phố</dt>
          <dd className="mt-0.5 font-medium text-foreground">
            {profile.province_name || "Chưa cập nhật"}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-xs text-muted">Địa chỉ liên hệ</dt>
          <dd className="mt-0.5 text-foreground">{profile.address || "Chưa cập nhật địa chỉ"}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Số điện thoại đơn vị</dt>
          <dd className="mt-0.5">
            {profile.phone ? (
              <a
                href={`tel:${profile.phone}`}
                className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
              >
                <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                {profile.phone}
              </a>
            ) : (
              <span className="text-muted">—</span>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Email liên hệ</dt>
          <dd className="mt-0.5">
            {profile.email ? (
              <a
                href={`mailto:${profile.email}`}
                className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
              >
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                {profile.email}
              </a>
            ) : (
              <span className="text-muted">—</span>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Trưởng chi nhánh phụ trách</dt>
          <dd className="mt-0.5">
            {profile.current_manager ? (
              <div className="space-y-0.5">
                <div className="font-semibold text-foreground">
                  {profile.current_manager.display_name}
                  {profile.current_manager.personnel_code ? (
                    <span className="ml-1.5 font-mono text-xs font-normal text-muted">
                      ({profile.current_manager.personnel_code})
                    </span>
                  ) : null}
                </div>
                {profile.current_manager.phone ? (
                  <a
                    href={`tel:${profile.current_manager.phone}`}
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                  >
                    <Phone className="h-3 w-3" aria-hidden="true" />
                    {profile.current_manager.phone}
                  </a>
                ) : null}
              </div>
            ) : (
              <span className="text-muted">Chưa bổ nhiệm</span>
            )}
          </dd>
        </div>
      </dl>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Tab 1: Overview & Premises (Tổng quan & Mặt bằng)
// ---------------------------------------------------------------------------

export function BranchOverviewTab({
  profile,
  permissions,
  actionsDisabled,
  todayIsoForTest,
  onOpenEditMaster,
  onOpenEditNotes,
  onOpenEditLease,
}: {
  profile: BranchProfileDetail;
  permissions: BranchDetailPermissions;
  actionsDisabled: boolean;
  todayIsoForTest?: string;
  onOpenEditMaster: () => void;
  onOpenEditNotes: () => void;
  onOpenEditLease: () => void;
}) {
  const kindMeta = branchKindBadgeMeta(profile.branch_kind);
  const statusMeta = branchLifecycleBadgeMeta(profile.lifecycle_status);
  const hasGps = profile.latitude !== null && profile.longitude !== null;
  const leaseWarning = permissions.can_view_lease
    ? evaluateLeaseExpiryWarning(profile.lease?.end_date, todayIsoForTest)
    : null;

  return (
    <div className="space-y-4" data-testid="branch-panel-overview">
      {/* Operational Notes Callout */}
      <section
        className={styles.notesCallout}
        aria-label="Ghi chú vận hành"
        data-testid="branch-operational-notes-card"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <StickyNote
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
              aria-hidden="true"
            />
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-semibold text-[var(--navy)]">
                Ghi chú vận hành &amp; Lưu ý tại đơn vị
              </h2>
              <p className="whitespace-pre-wrap text-sm text-foreground">
                {profile.operational_notes || "Chưa có ghi chú vận hành đặc thù cho đơn vị này."}
              </p>
            </div>
          </div>
          {permissions.can_edit_operational_notes ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={actionsDisabled}
              onClick={onOpenEditNotes}
              data-testid="branch-edit-notes-btn"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              Sửa ghi chú
            </Button>
          ) : null}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Identity & Contact Card */}
        <section
          className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4")}
          data-bi-panel="card"
          data-testid="branch-identity-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-[var(--navy)]">
              Thông tin định danh &amp; Liên hệ
            </h2>
            {permissions.can_edit_branch_master ? (
              <Button
                type="button"
                variant="soft"
                size="sm"
                disabled={actionsDisabled}
                onClick={onOpenEditMaster}
                data-testid="branch-overview-edit-master-btn"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                Sửa hồ sơ
              </Button>
            ) : null}
          </div>

          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted">Mã đơn vị</dt>
              <dd className="mt-0.5 font-mono font-semibold text-foreground">
                {profile.branch_code}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Phân loại</dt>
              <dd className="mt-1">
                <StatusBadge tone={kindMeta.tone}>{kindMeta.label}</StatusBadge>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Trạng thái vòng đời</dt>
              <dd className="mt-1">
                <StatusBadge tone={statusMeta.tone} dot>
                  {statusMeta.label}
                </StatusBadge>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Tỉnh / Thành phố</dt>
              <dd className="mt-0.5 font-medium text-foreground">
                {profile.province_name || "—"}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted">Địa chỉ</dt>
              <dd className="mt-0.5 text-foreground">{profile.address || "—"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Điện thoại</dt>
              <dd className="mt-0.5">
                {profile.phone ? (
                  <a href={`tel:${profile.phone}`} className="font-medium text-primary hover:underline">
                    {profile.phone}
                  </a>
                ) : (
                  "—"
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Email</dt>
              <dd className="mt-0.5">
                {profile.email ? (
                  <a
                    href={`mailto:${profile.email}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {profile.email}
                  </a>
                ) : (
                  "—"
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Ngày mở cửa</dt>
              <dd className="mt-0.5 font-mono text-xs text-foreground">
                {formatVnDate(profile.opened_on)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Ngày đóng (nếu có)</dt>
              <dd className="mt-0.5 font-mono text-xs text-foreground">
                {formatVnDate(profile.closed_on)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Trưởng chi nhánh đương nhiệm</dt>
              <dd className="mt-0.5 font-medium text-foreground">
                {profile.current_manager ? profile.current_manager.display_name : "Chưa bổ nhiệm"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Cập nhật gần nhất</dt>
              <dd className="mt-0.5 text-xs text-muted">
                {formatVnDateTime(profile.updated_at)} (v{profile.version}
                {profile.updated_by_display_name ? ` · ${profile.updated_by_display_name}` : ""})
              </dd>
            </div>
          </dl>
        </section>

        {/* GPS & Geofence Card */}
        <section
          className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4")}
          data-bi-panel="card"
          data-testid="branch-gps-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 text-primary" aria-hidden="true" />
              <h2 className="text-base font-semibold text-[var(--navy)]">
                Tọa độ GPS &amp; Bán kính chấm công
              </h2>
            </div>
            {permissions.can_edit_branch_master ? (
              <Button
                type="button"
                variant="soft"
                size="sm"
                disabled={actionsDisabled}
                onClick={onOpenEditMaster}
                data-testid="branch-edit-gps-btn"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                {hasGps ? "Cập nhật GPS" : "Ghim GPS"}
              </Button>
            ) : null}
          </div>

          {profile.branch_kind === "HO" ? (
            <div className={styles.hoCallout} data-testid="branch-ho-gps-sync-note">
              <p className="text-xs font-medium text-[var(--navy)]">
                Tọa độ GPS đồng bộ 2 chiều với Cấu hình chấm công Trụ sở chính.
              </p>
            </div>
          ) : null}

          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted">Trạng thái định vị</dt>
              <dd className="mt-1">
                {hasGps ? (
                  <StatusBadge tone="success" dot>
                    Đã cấu hình tọa độ
                  </StatusBadge>
                ) : (
                  <StatusBadge tone="warning" dot>
                    Chưa ghim tọa độ GPS
                  </StatusBadge>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Bán kính chấm công hợp lệ</dt>
              <dd className="mt-0.5 font-mono font-semibold text-foreground">
                {profile.geofence_radius_meters} mét
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Vĩ độ (Latitude)</dt>
              <dd className="mt-0.5 font-mono text-foreground">
                {profile.latitude !== null ? profile.latitude.toFixed(6) : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Kinh độ (Longitude)</dt>
              <dd className="mt-0.5 font-mono text-foreground">
                {profile.longitude !== null ? profile.longitude.toFixed(6) : "—"}
              </dd>
            </div>
          </dl>

          {hasGps ? (
            <div>
              <a
                href={`https://www.google.com/maps?q=${profile.latitude},${profile.longitude}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                Mở vị trí trên Google Maps
              </a>
            </div>
          ) : null}
        </section>
      </div>

      {/* Lease Contract Card — STRICTLY ONLY RENDERED when permissions.can_view_lease === true */}
      {permissions.can_view_lease ? (
        <section
          className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4")}
          data-bi-panel="card"
          data-testid="branch-lease-contract-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Landmark className="h-4 w-4 text-primary" aria-hidden="true" />
              <h2 className="text-base font-semibold text-[var(--navy)]">
                Hợp đồng thuê mặt bằng
              </h2>
              {leaseWarning?.isWarning && leaseWarning.warningLabel ? (
                <StatusBadge tone="warning" dataTestId="branch-detail-lease-warning">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  {leaseWarning.warningLabel}
                </StatusBadge>
              ) : null}
            </div>
            {permissions.can_edit_lease ? (
              <Button
                type="button"
                variant="soft"
                size="sm"
                disabled={actionsDisabled}
                onClick={onOpenEditLease}
                data-testid="branch-edit-lease-btn"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                Cập nhật HĐ thuê
              </Button>
            ) : null}
          </div>

          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs text-muted">Chủ nhà / Bên cho thuê</dt>
              <dd className="mt-0.5 font-medium text-foreground">
                {profile.lease?.landlord_name || "—"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">SĐT chủ nhà</dt>
              <dd className="mt-0.5">
                {profile.lease?.landlord_phone ? (
                  <a
                    href={`tel:${profile.lease.landlord_phone}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {profile.lease.landlord_phone}
                  </a>
                ) : (
                  "—"
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Diện tích mặt bằng</dt>
              <dd className="mt-0.5 font-mono text-foreground">
                {profile.lease?.area_sqm !== null && profile.lease?.area_sqm !== undefined
                  ? `${profile.lease.area_sqm} m²`
                  : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Ngày thanh toán hàng tháng</dt>
              <dd className="mt-0.5 font-mono text-foreground">
                {profile.lease?.payment_day !== null && profile.lease?.payment_day !== undefined
                  ? `Ngày ${profile.lease.payment_day} hàng tháng`
                  : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Giá thuê / tháng</dt>
              <dd className="mt-0.5 font-mono font-semibold tabular-nums text-[var(--navy)]">
                {formatBranchVnd(profile.lease?.monthly_rent_vnd)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Tiền đặt cọc</dt>
              <dd className="mt-0.5 font-mono tabular-nums text-foreground">
                {formatBranchVnd(profile.lease?.deposit_vnd)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Hiệu lực từ ngày</dt>
              <dd className="mt-0.5 font-mono text-foreground">
                {formatVnDate(profile.lease?.start_date)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Hiệu lực đến ngày</dt>
              <dd className="mt-0.5 font-mono text-foreground">
                {formatVnDate(profile.lease?.end_date)}
              </dd>
            </div>
          </dl>
        </section>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 2: Organization & Leaders (Tổ chức & Quản lý)
// ---------------------------------------------------------------------------

export function BranchOrganizationTab({
  branchId,
  detail,
  actionsDisabled,
  onMutated,
  onVersionConflict,
}: {
  branchId: string;
  detail: BranchDetailResult;
  actionsDisabled: boolean;
  onMutated: () => Promise<void>;
  onVersionConflict: (message: string) => void;
}) {
  const notify = useNotify();
  const { permissions, leaders, employee_options: employeeOptions } = detail;

  const activeManager = useMemo(
    () => leaders.find((l) => l.role_kind === "MANAGER" && l.effective) ?? null,
    [leaders],
  );
  const activeCustodians = useMemo(
    () => leaders.filter((l) => l.role_kind === "CUSTODIAN" && l.effective),
    [leaders],
  );

  // Appoint dialog
  const [appointOpen, setAppointOpen] = useState(false);
  const [appointUserId, setAppointUserId] = useState("");
  const [appointRoleKind, setAppointRoleKind] = useState<BranchLeaderRoleKind>("MANAGER");
  const [appointValidFrom, setAppointValidFrom] = useState(() => hcmTodayIso());
  const [appointNote, setAppointNote] = useState("");
  const [appointBusy, setAppointBusy] = useState(false);
  const [appointError, setAppointError] = useState<string | null>(null);
  const [appointKey, setAppointKey] = useState(() => createBranchIdempotencyKey());

  // Revoke dialog
  const [revokeTarget, setRevokeTarget] = useState<BranchLeaderAssignmentItem | null>(null);
  const [revokeValidTo, setRevokeValidTo] = useState(() => hcmTodayIso());
  const [revokeReason, setRevokeReason] = useState("");
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revokeKey, setRevokeKey] = useState(() => createBranchIdempotencyKey());

  const personComboboxOptions = useMemo<CatalogFilterOption[]>(
    () =>
      employeeOptions.map((p) => ({
        id: p.app_user_id,
        label: personOptionLabel(p),
        keywords: [p.personnel_code, p.phone].filter(Boolean).join(" "),
      })),
    [employeeOptions],
  );

  const openAppointDialog = (defaultRole?: BranchLeaderRoleKind) => {
    setAppointUserId("");
    setAppointRoleKind(defaultRole ?? (activeManager ? "CUSTODIAN" : "MANAGER"));
    setAppointValidFrom(hcmTodayIso());
    setAppointNote("");
    setAppointError(null);
    setAppointKey(createBranchIdempotencyKey());
    setAppointOpen(true);
  };

  const openRevokeDialog = (item: BranchLeaderAssignmentItem) => {
    setRevokeTarget(item);
    setRevokeValidTo(hcmTodayIso());
    setRevokeReason("");
    setRevokeError(null);
    setRevokeKey(createBranchIdempotencyKey());
  };

  const handleAppointSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (appointBusy) return;
    if (!appointUserId) {
      setAppointError("Vui lòng chọn nhân sự cần bổ nhiệm.");
      return;
    }
    if (!appointValidFrom) {
      setAppointError("Vui lòng chọn ngày hiệu lực bổ nhiệm.");
      return;
    }

    setAppointBusy(true);
    setAppointError(null);
    try {
      const res = await fetch(`/api/branches/${encodeURIComponent(branchId)}/leaders`, {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": appointKey,
        },
        body: JSON.stringify({
          app_user_id: appointUserId,
          role_kind: appointRoleKind,
          valid_from: appointValidFrom,
          note: appointNote.trim(),
        }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyBranchApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setAppointKey(createBranchIdempotencyKey());
        if (failure.isVersionConflict) onVersionConflict(failure.message);
        setAppointError(failure.message);
        setAppointBusy(false);
        return;
      }
      setAppointBusy(false);
      setAppointOpen(false);
      notify.success({ title: "Đã bổ nhiệm nhân sự quản lý đơn vị" });
      await onMutated();
    } catch {
      setAppointBusy(false);
      setAppointError("Mất kết nối mạng khi bổ nhiệm. Vui lòng thử lại.");
    }
  };

  const handleRevokeSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!revokeTarget || revokeBusy) return;
    if (!revokeValidTo) {
      setRevokeError("Vui lòng chọn ngày kết thúc nhiệm kỳ.");
      return;
    }
    if (!revokeReason.trim()) {
      setRevokeError("Vui lòng nhập lý do miễn nhiệm.");
      return;
    }

    setRevokeBusy(true);
    setRevokeError(null);
    try {
      const res = await fetch(
        `/api/branches/${encodeURIComponent(branchId)}/leaders/${encodeURIComponent(revokeTarget.assignment_id)}/revoke`,
        {
          method: "POST",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "Idempotency-Key": revokeKey,
          },
          body: JSON.stringify({
            valid_to: revokeValidTo,
            reason: revokeReason.trim(),
            expected_version: revokeTarget.version,
          }),
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyBranchApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setRevokeKey(createBranchIdempotencyKey());
        if (failure.isVersionConflict) onVersionConflict(failure.message);
        setRevokeError(failure.message);
        setRevokeBusy(false);
        return;
      }
      setRevokeBusy(false);
      setRevokeTarget(null);
      notify.success({ title: "Đã ghi nhận miễn nhiệm thành công" });
      await onMutated();
    } catch {
      setRevokeBusy(false);
      setRevokeError("Mất kết nối mạng khi miễn nhiệm. Vui lòng thử lại.");
    }
  };

  return (
    <div className="space-y-4" data-testid="branch-panel-organization">
      {/* Current Leaders Summary */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <section className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")} data-bi-panel="card">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[var(--navy)]">
                Trưởng chi nhánh đương nhiệm (MANAGER)
              </h2>
              <p className="text-xs text-muted">Mỗi đơn vị có tối đa 1 Trưởng chi nhánh đương nhiệm.</p>
            </div>
            {permissions.can_manage_leaders && !activeManager ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={actionsDisabled}
                onClick={() => openAppointDialog("MANAGER")}
                data-testid="branch-appoint-manager-btn"
              >
                <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                Bổ nhiệm Trưởng CN
              </Button>
            ) : null}
          </div>

          {activeManager ? (
            <div className={cn(styles.mutedPanel, "p-3.5 flex flex-wrap items-center justify-between gap-3")}>
              <div className="space-y-0.5 text-sm">
                <div className="font-semibold text-foreground">{activeManager.display_name}</div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                  {activeManager.personnel_code ? (
                    <span className="font-mono">{activeManager.personnel_code}</span>
                  ) : null}
                  {activeManager.phone ? <span>· {activeManager.phone}</span> : null}
                  <span>· Từ {formatVnDate(activeManager.valid_from)}</span>
                </div>
              </div>
              {permissions.can_manage_leaders ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={actionsDisabled}
                  onClick={() => openRevokeDialog(activeManager)}
                >
                  <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />
                  Miễn nhiệm
                </Button>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted">Chưa có Trưởng chi nhánh đương nhiệm.</p>
          )}
        </section>

        <section className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")} data-bi-panel="card">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[var(--navy)]">
                Thủ kho / Phó phụ trách (CUSTODIAN)
              </h2>
              <p className="text-xs text-muted">Phụ trách kho trực thuộc và phối hợp vận hành.</p>
            </div>
            {permissions.can_manage_leaders ? (
              <Button
                type="button"
                variant="soft"
                size="sm"
                disabled={actionsDisabled}
                onClick={() => openAppointDialog("CUSTODIAN")}
                data-testid="branch-appoint-leader-btn"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Bổ nhiệm
              </Button>
            ) : null}
          </div>

          {activeCustodians.length > 0 ? (
            <div className="space-y-2">
              {activeCustodians.map((custodian) => (
                <div
                  key={custodian.assignment_id}
                  className={cn(styles.mutedPanel, "p-3 flex flex-wrap items-center justify-between gap-2")}
                >
                  <div className="text-sm">
                    <span className="font-semibold text-foreground">{custodian.display_name}</span>
                    {custodian.personnel_code ? (
                      <span className="ml-1.5 font-mono text-xs text-muted">
                        ({custodian.personnel_code})
                      </span>
                    ) : null}
                    <div className="text-xs text-muted">
                      Từ {formatVnDate(custodian.valid_from)}
                    </div>
                  </div>
                  {permissions.can_manage_leaders ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={actionsDisabled}
                      onClick={() => openRevokeDialog(custodian)}
                    >
                      Miễn nhiệm
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted">Chưa bổ nhiệm Thủ kho / Phó phụ trách.</p>
          )}
        </section>
      </div>

      {/* Assignment History Table */}
      <section className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")} data-bi-panel="card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--navy)]">
            Lịch sử bổ nhiệm &amp; miễn nhiệm
          </h2>
          {permissions.can_manage_leaders ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => openAppointDialog()}
            >
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              + Bổ nhiệm mới
            </Button>
          ) : null}
        </div>

        {leaders.length === 0 ? (
          <EmptyState
            title="Chưa có lịch sử bổ nhiệm"
            description="Các quyết định bổ nhiệm Trưởng chi nhánh và Thủ kho sẽ được lưu vết đầy đủ tại đây."
          />
        ) : (
          <DataTableContainer>
            <table className={DATA_TABLE_CLASS}>
              <thead className={DATA_TABLE_HEAD_CLASS}>
                <tr>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Nhân sự
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Vai trò
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Thời hạn hiệu lực
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Trạng thái
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Ghi chú / Lý do miễn nhiệm
                  </th>
                  {permissions.can_manage_leaders ? (
                    <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                      Thao tác
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {leaders.map((item) => {
                  const roleMeta = branchLeaderRoleBadgeMeta(item.role_kind);
                  return (
                    <tr key={item.assignment_id} className={DATA_TABLE_ROW_CLASS}>
                      <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                        <div className="font-medium text-foreground">{item.display_name}</div>
                        <div className="text-xs text-muted">
                          {item.personnel_code ? (
                            <span className="font-mono">{item.personnel_code}</span>
                          ) : null}
                          {item.phone ? <span> · {item.phone}</span> : null}
                        </div>
                      </td>
                      <td data-label="Vai trò" className={DATA_TABLE_TD_CLASS}>
                        <StatusBadge tone={roleMeta.tone}>{roleMeta.label}</StatusBadge>
                      </td>
                      <td data-label="Thời hạn hiệu lực" className={DATA_TABLE_TD_CLASS}>
                        <span className="font-mono text-xs">
                          {formatVnDate(item.valid_from)} →{" "}
                          {item.valid_to ? formatVnDate(item.valid_to) : "Hiện tại"}
                        </span>
                      </td>
                      <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                        {item.effective ? (
                          <StatusBadge tone="success" dot>
                            Đang đương nhiệm
                          </StatusBadge>
                        ) : (
                          <StatusBadge tone="neutral">Đã kết thúc</StatusBadge>
                        )}
                      </td>
                      <td data-label="Ghi chú" className={DATA_TABLE_TD_CLASS}>
                        <div className="max-w-xs space-y-0.5 text-xs">
                          {item.note ? <div>{item.note}</div> : null}
                          {item.revoke_reason ? (
                            <div className="text-rose-700 dark:text-rose-300">
                              Miễn nhiệm: {item.revoke_reason}
                            </div>
                          ) : null}
                          {!item.note && !item.revoke_reason ? (
                            <span className="text-muted">—</span>
                          ) : null}
                        </div>
                      </td>
                      {permissions.can_manage_leaders ? (
                        <td
                          data-card-actions="true"
                          className={cn(DATA_TABLE_TD_CLASS, "text-right")}
                        >
                          {item.effective ? (
                            <RowActionCluster>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                disabled={actionsDisabled}
                                onClick={() => openRevokeDialog(item)}
                              >
                                Miễn nhiệm
                              </Button>
                            </RowActionCluster>
                          ) : null}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>
        )}
      </section>

      {/* Appoint Leader Dialog */}
      <FormDialog
        open={appointOpen}
        onOpenChange={(next) => {
          if (!appointBusy) setAppointOpen(next);
        }}
        closeDisabled={appointBusy}
        title="Bổ nhiệm Quản lý / Thủ kho"
        description="Chọn nhân sự nội bộ và ngày bắt đầu hiệu lực tại đơn vị."
        dataTestId="branch-appoint-leader-dialog"
      >
        <form onSubmit={handleAppointSubmit} className="space-y-4">
          {appointError ? (
            <StatusBanner tone="error" title="Không thể bổ nhiệm">
              {appointError}
            </StatusBanner>
          ) : null}

          <CatalogFilterCombobox
            id="branch-appoint-person"
            dataTestId="branch-appoint-person-combobox"
            label="Nhân sự bổ nhiệm"
            allLabel="— Chọn nhân sự —"
            placeholder="Gõ tìm họ tên, mã nhân sự hoặc SĐT…"
            includeAllOption={false}
            allowClear
            options={personComboboxOptions}
            value={appointUserId}
            disabled={appointBusy}
            onChange={setAppointUserId}
          />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="branch-appoint-role" className="text-sm font-medium text-foreground">
                Vai trò bổ nhiệm
              </label>
              <select
                id="branch-appoint-role"
                className={INPUT_CLASS}
                value={appointRoleKind}
                disabled={appointBusy}
                onChange={(e) => setAppointRoleKind(e.target.value as BranchLeaderRoleKind)}
              >
                <option value="MANAGER">
                  Trưởng chi nhánh (MANAGER){activeManager ? " — Đã có người đương nhiệm" : ""}
                </option>
                <option value="CUSTODIAN">Thủ kho / Phó phụ trách (CUSTODIAN)</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="branch-appoint-valid-from"
                className="text-sm font-medium text-foreground"
              >
                Hiệu lực từ ngày <span className="text-rose-600">*</span>
              </label>
              <VnDateField
                id="branch-appoint-valid-from"
                value={appointValidFrom}
                required
                disabled={appointBusy}
                showCalendarButton
                onChange={setAppointValidFrom}
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="branch-appoint-note" className="text-sm font-medium text-foreground">
              Ghi chú quyết định
            </label>
            <textarea
              id="branch-appoint-note"
              rows={2}
              maxLength={1000}
              className="w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
              placeholder="Số quyết định hoặc ghi chú phạm vi bàn giao…"
              value={appointNote}
              disabled={appointBusy}
              onChange={(e) => setAppointNote(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={appointBusy}
              onClick={() => setAppointOpen(false)}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={appointBusy}>
              {appointBusy ? "Đang lưu…" : "Xác nhận bổ nhiệm"}
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* Revoke Leader Dialog */}
      <FormDialog
        open={revokeTarget !== null}
        onOpenChange={(next) => {
          if (!next && !revokeBusy) setRevokeTarget(null);
        }}
        closeDisabled={revokeBusy}
        title={
          revokeTarget
            ? `Miễn nhiệm — ${revokeTarget.display_name}`
            : "Miễn nhiệm quản lý"
        }
        description="Ghi nhận ngày kết thúc nhiệm kỳ và lý do miễn nhiệm vào lịch sử đơn vị."
        dataTestId="branch-revoke-leader-dialog"
      >
        <form onSubmit={handleRevokeSubmit} className="space-y-4">
          {revokeError ? (
            <StatusBanner tone="error" title="Không thể miễn nhiệm">
              {revokeError}
            </StatusBanner>
          ) : null}

          <div className="flex flex-col gap-1">
            <label
              htmlFor="branch-revoke-valid-to"
              className="text-sm font-medium text-foreground"
            >
              Hiệu lực đến ngày <span className="text-rose-600">*</span>
            </label>
            <VnDateField
              id="branch-revoke-valid-to"
              value={revokeValidTo}
              required
              disabled={revokeBusy}
              showCalendarButton
              onChange={setRevokeValidTo}
              className={INPUT_CLASS}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="branch-revoke-reason" className="text-sm font-medium text-foreground">
              Lý do miễn nhiệm <span className="text-rose-600">*</span>
            </label>
            <textarea
              id="branch-revoke-reason"
              rows={2}
              required
              maxLength={1000}
              className="w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
              placeholder="Điều chuyển công tác, kết thúc nhiệm kỳ…"
              value={revokeReason}
              disabled={revokeBusy}
              onChange={(e) => setRevokeReason(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={revokeBusy}
              onClick={() => setRevokeTarget(null)}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={revokeBusy}>
              {revokeBusy ? "Đang xử lý…" : "Xác nhận miễn nhiệm"}
            </Button>
          </div>
        </form>
      </FormDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 3: Staff & Attendance (Nhân sự & Chấm công)
// ---------------------------------------------------------------------------

export function BranchStaffTab({
  branchId,
  detail,
  actionsDisabled,
  onMutated,
  onVersionConflict,
}: {
  branchId: string;
  detail: BranchDetailResult;
  actionsDisabled: boolean;
  onMutated: () => Promise<void>;
  onVersionConflict: (message: string) => void;
}) {
  const notify = useNotify();
  const { shortName } = useOrgBranding();
  const { permissions, staff, employee_options: employeeOptions } = detail;

  const [assignOpen, setAssignOpen] = useState(false);
  const [assignUserId, setAssignUserId] = useState("");
  const [assignValidFrom, setAssignValidFrom] = useState(() => hcmTodayIso());
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [assignKey, setAssignKey] = useState(() => createBranchIdempotencyKey());

  const [unassignTarget, setUnassignTarget] = useState<BranchStaffAssignmentItem | null>(null);
  const [unassignValidTo, setUnassignValidTo] = useState(() => hcmTodayIso());
  const [unassignBusy, setUnassignBusy] = useState(false);
  const [unassignError, setUnassignError] = useState<string | null>(null);
  const [unassignKey, setUnassignKey] = useState(() => createBranchIdempotencyKey());

  const personComboboxOptions = useMemo<CatalogFilterOption[]>(
    () =>
      employeeOptions.map((p) => ({
        id: p.app_user_id,
        label: personOptionLabel(p),
        keywords: [p.personnel_code, p.phone].filter(Boolean).join(" "),
      })),
    [employeeOptions],
  );

  const openAssignDialog = () => {
    setAssignUserId("");
    setAssignValidFrom(hcmTodayIso());
    setAssignError(null);
    setAssignKey(createBranchIdempotencyKey());
    setAssignOpen(true);
  };

  const openUnassignDialog = (item: BranchStaffAssignmentItem) => {
    setUnassignTarget(item);
    setUnassignValidTo(hcmTodayIso());
    setUnassignError(null);
    setUnassignKey(createBranchIdempotencyKey());
  };

  const handleAssignSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (assignBusy) return;
    if (!assignUserId) {
      setAssignError("Vui lòng chọn nhân sự cần gán vào đơn vị.");
      return;
    }
    if (!assignValidFrom) {
      setAssignError("Vui lòng chọn ngày bắt đầu hiệu lực.");
      return;
    }

    setAssignBusy(true);
    setAssignError(null);
    try {
      const res = await fetch(`/api/branches/${encodeURIComponent(branchId)}/staff`, {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": assignKey,
        },
        body: JSON.stringify({
          app_user_id: assignUserId,
          valid_from: assignValidFrom,
        }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyBranchApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setAssignKey(createBranchIdempotencyKey());
        if (failure.isVersionConflict) onVersionConflict(failure.message);
        setAssignError(failure.message);
        setAssignBusy(false);
        return;
      }
      setAssignBusy(false);
      setAssignOpen(false);
      notify.success({ title: "Đã gán nhân sự vào đơn vị" });
      await onMutated();
    } catch {
      setAssignBusy(false);
      setAssignError("Mất kết nối mạng khi gán nhân sự. Vui lòng thử lại.");
    }
  };

  const handleUnassignSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!unassignTarget || unassignBusy) return;
    if (!unassignValidTo) {
      setUnassignError("Vui lòng chọn ngày kết thúc gán.");
      return;
    }

    setUnassignBusy(true);
    setUnassignError(null);
    try {
      const res = await fetch(
        `/api/branches/${encodeURIComponent(branchId)}/staff/${encodeURIComponent(unassignTarget.assignment_id)}/unassign`,
        {
          method: "POST",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "Idempotency-Key": unassignKey,
          },
          body: JSON.stringify({
            valid_to: unassignValidTo,
            expected_version: unassignTarget.version,
          }),
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyBranchApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setUnassignKey(createBranchIdempotencyKey());
        if (failure.isVersionConflict) onVersionConflict(failure.message);
        setUnassignError(failure.message);
        setUnassignBusy(false);
        return;
      }
      setUnassignBusy(false);
      setUnassignTarget(null);
      notify.success({ title: "Đã kết thúc gán nhân sự tại đơn vị" });
      await onMutated();
    } catch {
      setUnassignBusy(false);
      setUnassignError("Mất kết nối mạng khi kết thúc gán. Vui lòng thử lại.");
    }
  };

  return (
    <div className="space-y-4" data-testid="branch-panel-staff">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div data-bi-kpi="true" className={styles.kpiCard} data-testid="branch-staff-kpi-assigned">
          <span data-bi-kpi-label="true" className={styles.kpiLabel}>
            Nhân sự đang gán
          </span>
          <span data-bi-kpi-value="true" className={styles.kpiValue}>
            {staff.active_assigned_count}
          </span>
        </div>

        <div data-bi-kpi="true" className={styles.kpiCard} data-testid="branch-staff-kpi-checkedin">
          <span data-bi-kpi-label="true" className={styles.kpiLabel}>
            Đã check-in hôm nay
          </span>
          <span data-bi-kpi-value="true" className={styles.kpiValue}>
            {staff.checked_in_today_count}
          </span>
        </div>

        <div
          className={cn(
            styles.surfacePanel,
            "p-4 flex flex-wrap items-center justify-between gap-2",
          )}
        >
          <div className="space-y-0.5">
            <div className="text-xs font-semibold text-[var(--navy)]">
              Đối soát chấm công {shortName}
            </div>
            <div className="text-xs text-muted">Mở báo cáo chấm công &amp; bảng công tháng</div>
          </div>
          <Link
            href="/admin/attendance"
            className={buttonClasses({ variant: "soft", size: "sm" })}
            data-testid="branch-staff-attendance-link"
          >
            <CalendarCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
            Xem bảng công chi tiết
          </Link>
        </div>
      </div>

      <section className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")} data-bi-panel="card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--navy)]">
            Danh sách nhân sự trực thuộc đơn vị
          </h2>
          {permissions.can_manage_staff_assignments ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={actionsDisabled}
              onClick={openAssignDialog}
              data-testid="branch-assign-staff-btn"
            >
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              + Gán nhân sự
            </Button>
          ) : null}
        </div>

        {staff.assignments.length === 0 ? (
          <EmptyState
            title="Chưa có nhân sự gán vào đơn vị này"
            description="Gán nhân sự để áp dụng tọa độ GPS đơn vị khi chấm công."
          />
        ) : (
          <DataTableContainer>
            <table className={DATA_TABLE_CLASS}>
              <thead className={DATA_TABLE_HEAD_CLASS}>
                <tr>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Nhân sự
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Điện thoại
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Thời gian gán
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Trạng thái gán
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Check-in hôm nay
                  </th>
                  {permissions.can_manage_staff_assignments ? (
                    <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                      Thao tác
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {staff.assignments.map((item) => (
                  <tr key={item.assignment_id} className={DATA_TABLE_ROW_CLASS}>
                    <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                      <div className="font-medium text-foreground">{item.display_name}</div>
                      {item.personnel_code ? (
                        <div className="font-mono text-xs text-muted">{item.personnel_code}</div>
                      ) : null}
                    </td>
                    <td data-label="Điện thoại" className={DATA_TABLE_TD_CLASS}>
                      {item.phone ? (
                        <a
                          href={`tel:${item.phone}`}
                          className="text-xs font-medium text-primary hover:underline"
                        >
                          {item.phone}
                        </a>
                      ) : (
                        <span className="text-xs text-muted">—</span>
                      )}
                    </td>
                    <td data-label="Thời gian gán" className={DATA_TABLE_TD_CLASS}>
                      <span className="font-mono text-xs">
                        {formatVnDate(item.valid_from)} →{" "}
                        {item.valid_to ? formatVnDate(item.valid_to) : "Hiện tại"}
                      </span>
                    </td>
                    <td data-label="Trạng thái gán" className={DATA_TABLE_TD_CLASS}>
                      {item.effective ? (
                        <StatusBadge tone="success" dot>
                          Đang hiệu lực
                        </StatusBadge>
                      ) : (
                        <StatusBadge tone="neutral">Đã kết thúc</StatusBadge>
                      )}
                    </td>
                    <td data-label="Check-in hôm nay" className={DATA_TABLE_TD_CLASS}>
                      {item.checked_in_today ? (
                        <StatusBadge tone="success">Đã check-in</StatusBadge>
                      ) : (
                        <StatusBadge tone="neutral">Chưa ghi nhận</StatusBadge>
                      )}
                    </td>
                    {permissions.can_manage_staff_assignments ? (
                      <td
                        data-card-actions="true"
                        className={cn(DATA_TABLE_TD_CLASS, "text-right")}
                      >
                        {item.effective ? (
                          <RowActionCluster>
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={actionsDisabled}
                              onClick={() => openUnassignDialog(item)}
                            >
                              Kết thúc gán
                            </Button>
                          </RowActionCluster>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>
        )}
      </section>

      {/* Assign Staff Dialog */}
      <FormDialog
        open={assignOpen}
        onOpenChange={(next) => {
          if (!assignBusy) setAssignOpen(next);
        }}
        closeDisabled={assignBusy}
        title="Gán nhân sự vào đơn vị"
        description="Nhân sự được gán sẽ tính khoảng cách chấm công theo tọa độ GPS của đơn vị từ ngày hiệu lực."
        dataTestId="branch-assign-staff-dialog"
      >
        <form onSubmit={handleAssignSubmit} className="space-y-4">
          {assignError ? (
            <StatusBanner tone="error" title="Không thể gán nhân sự">
              {assignError}
            </StatusBanner>
          ) : null}

          <CatalogFilterCombobox
            id="branch-assign-staff-person"
            dataTestId="branch-assign-staff-combobox"
            label="Nhân sự"
            allLabel="— Chọn nhân sự —"
            placeholder="Gõ tìm họ tên, mã nhân sự…"
            includeAllOption={false}
            allowClear
            options={personComboboxOptions}
            value={assignUserId}
            disabled={assignBusy}
            onChange={setAssignUserId}
          />

          <div className="flex flex-col gap-1">
            <label
              htmlFor="branch-assign-valid-from"
              className="text-sm font-medium text-foreground"
            >
              Hiệu lực từ ngày <span className="text-rose-600">*</span>
            </label>
            <VnDateField
              id="branch-assign-valid-from"
              value={assignValidFrom}
              required
              disabled={assignBusy}
              showCalendarButton
              onChange={setAssignValidFrom}
              className={INPUT_CLASS}
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={assignBusy}
              onClick={() => setAssignOpen(false)}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={assignBusy}>
              {assignBusy ? "Đang lưu…" : "Gán nhân sự"}
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* Unassign Staff Dialog */}
      <FormDialog
        open={unassignTarget !== null}
        onOpenChange={(next) => {
          if (!next && !unassignBusy) setUnassignTarget(null);
        }}
        closeDisabled={unassignBusy}
        title={
          unassignTarget
            ? `Kết thúc gán — ${unassignTarget.display_name}`
            : "Kết thúc gán nhân sự"
        }
        description="Chọn ngày kết thúc hiệu lực chấm công tại đơn vị này."
        dataTestId="branch-unassign-staff-dialog"
      >
        <form onSubmit={handleUnassignSubmit} className="space-y-4">
          {unassignError ? (
            <StatusBanner tone="error" title="Không thể kết thúc gán">
              {unassignError}
            </StatusBanner>
          ) : null}

          <div className="flex flex-col gap-1">
            <label
              htmlFor="branch-unassign-valid-to"
              className="text-sm font-medium text-foreground"
            >
              Hiệu lực đến ngày <span className="text-rose-600">*</span>
            </label>
            <VnDateField
              id="branch-unassign-valid-to"
              value={unassignValidTo}
              required
              disabled={unassignBusy}
              showCalendarButton
              onChange={setUnassignValidTo}
              className={INPUT_CLASS}
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={unassignBusy}
              onClick={() => setUnassignTarget(null)}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={unassignBusy}>
              {unassignBusy ? "Đang xử lý…" : "Xác nhận kết thúc"}
            </Button>
          </div>
        </form>
      </FormDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 4: Linked Projects (Dự án phụ trách)
// ---------------------------------------------------------------------------

export function BranchProjectsTab({
  branchId,
  detail,
  actionsDisabled,
  onMutated,
}: {
  branchId: string;
  detail: BranchDetailResult;
  actionsDisabled: boolean;
  onMutated: () => Promise<void>;
}) {
  const notify = useNotify();
  const { permissions, projects } = detail;

  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  const linkedSet = useMemo(
    () => new Set(projects.linked_projects.map((p) => p.project_id)),
    [projects.linked_projects],
  );

  const attachableProjectOptions = useMemo<CatalogFilterOption[]>(
    () =>
      projects.project_options
        .filter((opt) => !linkedSet.has(opt.project_id) && opt.current_branch_id !== branchId)
        .map((opt) => ({
          id: opt.project_id,
          label: opt.current_branch_name
            ? `${opt.project_name} (${opt.project_code}) — Đang thuộc: ${opt.current_branch_name}`
            : `${opt.project_name} (${opt.project_code})`,
          keywords: opt.project_code,
        })),
    [branchId, linkedSet, projects.project_options],
  );

  const handleToggleProjectLink = async (projectId: string, linked: boolean) => {
    if (linkBusy || !projectId) return;
    setLinkBusy(true);
    setLinkError(null);
    try {
      const res = await fetch(`/api/branches/${encodeURIComponent(branchId)}/projects`, {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": createBranchIdempotencyKey(),
        },
        body: JSON.stringify({ project_id: projectId, linked }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyBranchApiFailure(res.status, payload);
        setLinkError(failure.message);
        setLinkBusy(false);
        return;
      }
      setLinkBusy(false);
      if (linked) setSelectedProjectId("");
      notify.success({
        title: linked ? "Đã gắn dự án vào chi nhánh" : "Đã gỡ liên kết dự án khỏi chi nhánh",
      });
      await onMutated();
    } catch {
      setLinkBusy(false);
      setLinkError("Mất kết nối mạng khi cập nhật liên kết dự án.");
    }
  };

  return (
    <div className="space-y-4" data-testid="branch-panel-projects">
      {permissions.can_link_projects ? (
        <section
          className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
          data-bi-panel="card"
          data-testid="branch-link-project-card"
        >
          <h2 className="text-sm font-semibold text-[var(--navy)]">
            Gắn dự án trực thuộc vào đơn vị
          </h2>
          {linkError ? (
            <StatusBanner tone="error" title="Không thể cập nhật liên kết dự án">
              {linkError}
            </StatusBanner>
          ) : null}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <CatalogFilterCombobox
                id="branch-attach-project-combobox"
                dataTestId="branch-attach-project-combobox"
                label="Tìm chọn dự án"
                allLabel="— Chọn dự án —"
                placeholder="Gõ mã hoặc tên dự án…"
                includeAllOption={false}
                allowClear
                options={attachableProjectOptions}
                value={selectedProjectId}
                disabled={linkBusy || actionsDisabled}
                onChange={setSelectedProjectId}
              />
            </div>
            <Button
              type="button"
              variant="primary"
              disabled={!selectedProjectId || linkBusy || actionsDisabled}
              loading={linkBusy}
              onClick={() => void handleToggleProjectLink(selectedProjectId, true)}
              data-testid="branch-attach-project-btn"
            >
              <Link2 className="h-4 w-4" aria-hidden="true" />
              Gắn dự án vào chi nhánh
            </Button>
          </div>
        </section>
      ) : null}

      <section className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")} data-bi-panel="card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--navy)]">
            Danh sách dự án trực thuộc ({projects.linked_projects.length})
          </h2>
        </div>

        {projects.linked_projects.length === 0 ? (
          <EmptyState
            title="Chưa có dự án nào gắn vào đơn vị này"
            description="Liên kết dự án giúp tổng hợp quy mô NLĐ đang ON, tin tuyển dụng và báo cáo P&L theo chi nhánh."
          />
        ) : (
          <DataTableContainer>
            <table className={DATA_TABLE_CLASS}>
              <thead className={DATA_TABLE_HEAD_CLASS}>
                <tr>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Dự án
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Trạng thái
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    NLĐ đang ON
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Tin tuyển dụng mở
                  </th>
                  <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                    Thao tác
                  </th>
                </tr>
              </thead>
              <tbody>
                {projects.linked_projects.map((proj) => {
                  const projectHref = `/projects/${encodeURIComponent(proj.project_id)}`;
                  return (
                    <tr key={proj.project_id} className={DATA_TABLE_ROW_CLASS}>
                      <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                        <Link
                          href={projectHref}
                          className="font-semibold text-[var(--navy)] hover:text-primary hover:underline"
                        >
                          {proj.project_name}
                        </Link>
                        <div className="font-mono text-xs text-muted">{proj.project_code}</div>
                      </td>
                      <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                        <StatusBadge tone={proj.lifecycle_status === "ACTIVE" ? "success" : "neutral"}>
                          {proj.lifecycle_status}
                        </StatusBadge>
                      </td>
                      <td data-label="NLĐ đang ON" className={DATA_TABLE_TD_CLASS}>
                        <span className="font-mono font-semibold tabular-nums text-foreground">
                          {proj.active_worker_count} NLĐ
                        </span>
                      </td>
                      <td data-label="Tin tuyển dụng mở" className={DATA_TABLE_TD_CLASS}>
                        <span className="font-mono tabular-nums text-foreground">
                          {proj.open_post_count} tin
                        </span>
                      </td>
                      <td
                        data-card-actions="true"
                        className={cn(DATA_TABLE_TD_CLASS, "text-right")}
                      >
                        <RowActionCluster>
                          <Link
                            href={projectHref}
                            className={buttonClasses({ variant: "soft", size: "sm" })}
                          >
                            <Briefcase className="h-3.5 w-3.5" aria-hidden="true" />
                            Hồ sơ dự án
                          </Link>
                          {permissions.can_link_projects ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={linkBusy || actionsDisabled}
                              onClick={() => void handleToggleProjectLink(proj.project_id, false)}
                            >
                              <Link2Off className="h-3.5 w-3.5" aria-hidden="true" />
                              Gỡ liên kết
                            </Button>
                          ) : null}
                        </RowActionCluster>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 5: Warehouses & Assets (Kho & Tài sản)
// ---------------------------------------------------------------------------

export type BranchAssetsSlotContext = {
  branchId: string;
  branchName: string;
  warehouses: ReadonlyArray<{
    warehouse_id: string;
    warehouse_code: string;
    display_name: string;
    warehouse_kind: string;
    active: boolean;
  }>;
  canManage: boolean;
};

export function BranchWarehousesTab({
  branchId,
  detail,
  actionsDisabled,
  onMutated,
  onVersionConflict,
  renderAssetsSlot,
}: {
  branchId: string;
  detail: BranchDetailResult;
  actionsDisabled: boolean;
  onMutated: () => Promise<void>;
  onVersionConflict: (message: string) => void;
  renderAssetsSlot?: (ctx: BranchAssetsSlotContext) => ReactNode;
}) {
  const notify = useNotify();
  const { permissions, warehouses, employee_options: employeeOptions } = detail;

  const [dialogMode, setDialogMode] = useState<
    { kind: "closed" } | { kind: "create" } | { kind: "edit"; target: BranchWarehouseItem }
  >({ kind: "closed" });
  const [draft, setDraft] = useState<WarehouseFormDraft>(INITIAL_WAREHOUSE_DRAFT);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [idemKey, setIdemKey] = useState(() => createBranchIdempotencyKey());

  const custodianOptions = useMemo<CatalogFilterOption[]>(
    () =>
      employeeOptions.map((p) => ({
        id: p.app_user_id,
        label: personOptionLabel(p),
        keywords: [p.personnel_code, p.phone].filter(Boolean).join(" "),
      })),
    [employeeOptions],
  );

  const openCreateWarehouse = () => {
    setDraft(INITIAL_WAREHOUSE_DRAFT);
    setFormError(null);
    setIdemKey(createBranchIdempotencyKey());
    setDialogMode({ kind: "create" });
  };

  const openEditWarehouse = (w: BranchWarehouseItem) => {
    setDraft(warehouseToEditDraft(w));
    setFormError(null);
    setIdemKey(createBranchIdempotencyKey());
    setDialogMode({ kind: "edit", target: w });
  };

  const handleWarehouseSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || dialogMode.kind === "closed") return;
    setFormError(null);

    const displayName = draft.displayName.trim();
    if (!displayName) {
      setFormError("Vui lòng nhập tên kho.");
      return;
    }

    if (dialogMode.kind === "create") {
      const code = draft.warehouseCode.trim().toUpperCase();
      if (!BRANCH_WAREHOUSE_CODE_PATTERN.test(code)) {
        setFormError(
          "Mã kho phải từ 2 đến 64 ký tự, chỉ gồm chữ in hoa, số và ký tự . _ : -.",
        );
        return;
      }

      setBusy(true);
      try {
        const res = await fetch(`/api/branches/${encodeURIComponent(branchId)}/warehouses`, {
          method: "POST",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "Idempotency-Key": idemKey,
          },
          body: JSON.stringify({
            warehouse_code: code,
            display_name: displayName,
            warehouse_kind: draft.warehouseKind,
            custodian_app_user_id: draft.custodianAppUserId || null,
            address_or_location: draft.addressOrLocation.trim(),
            notes: draft.notes.trim(),
          }),
        });
        const payload: unknown = await res.json().catch(() => null);
        if (!res.ok) {
          const failure = classifyBranchApiFailure(res.status, payload);
          if (failure.rotateIdempotencyKey) setIdemKey(createBranchIdempotencyKey());
          setFormError(failure.message);
          setBusy(false);
          return;
        }
        setBusy(false);
        setDialogMode({ kind: "closed" });
        notify.success({ title: `Đã tạo kho ${displayName}` });
        await onMutated();
      } catch {
        setBusy(false);
        setFormError("Mất kết nối mạng khi tạo kho.");
      }
      return;
    }

    const target = dialogMode.target;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/branches/${encodeURIComponent(branchId)}/warehouses/${encodeURIComponent(target.warehouse_id)}`,
        {
          method: "PATCH",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "Idempotency-Key": idemKey,
          },
          body: JSON.stringify({
            display_name: displayName,
            warehouse_kind: draft.warehouseKind,
            custodian_app_user_id: draft.custodianAppUserId || null,
            address_or_location: draft.addressOrLocation.trim(),
            notes: draft.notes.trim(),
            active: draft.active,
            expected_version: target.version,
          }),
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyBranchApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setIdemKey(createBranchIdempotencyKey());
        if (failure.isVersionConflict) onVersionConflict(failure.message);
        setFormError(failure.message);
        setBusy(false);
        return;
      }
      setBusy(false);
      setDialogMode({ kind: "closed" });
      notify.success({ title: `Đã cập nhật kho ${displayName}` });
      await onMutated();
    } catch {
      setBusy(false);
      setFormError("Mất kết nối mạng khi cập nhật kho.");
    }
  };

  return (
    <div className="space-y-4" data-testid="branch-panel-warehouses">
      <section className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")} data-bi-panel="card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[var(--navy)]">
              Hệ thống Kho trực thuộc đơn vị ({warehouses.length})
            </h2>
            <p className="text-xs text-muted">
              Quản lý kho mặc định và các kho phụ (vật lý, tài sản số, hỗn hợp) gắn trực tiếp với đơn vị.
            </p>
          </div>
          {permissions.can_create_warehouse ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={actionsDisabled}
              onClick={openCreateWarehouse}
              data-testid="branch-create-warehouse-btn"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              + Thêm kho phụ
            </Button>
          ) : null}
        </div>

        {warehouses.length === 0 ? (
          <EmptyState
            title="Chưa có kho trực thuộc"
            description="Khởi tạo kho phụ để phân tách quản lý thiết bị vật lý hoặc tài sản số."
          />
        ) : (
          <DataTableContainer>
            <table className={DATA_TABLE_CLASS}>
              <thead className={DATA_TABLE_HEAD_CLASS}>
                <tr>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Kho trực thuộc
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Phân loại
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Thủ kho phụ trách
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Vị trí / Ghi chú
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Trạng thái
                  </th>
                  {permissions.can_edit_warehouse ? (
                    <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                      Thao tác
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {warehouses.map((w) => {
                  const kindMeta = branchWarehouseKindBadgeMeta(w.warehouse_kind);
                  return (
                    <tr
                      key={w.warehouse_id}
                      className={DATA_TABLE_ROW_CLASS}
                      data-testid={`branch-warehouse-row-${w.warehouse_code}`}
                    >
                      <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-foreground">{w.display_name}</span>
                          {w.is_default ? (
                            <StatusBadge tone="primary">Kho mặc định</StatusBadge>
                          ) : null}
                        </div>
                        <div className="font-mono text-xs text-muted">{w.warehouse_code}</div>
                      </td>
                      <td data-label="Phân loại" className={DATA_TABLE_TD_CLASS}>
                        <StatusBadge tone={kindMeta.tone}>{kindMeta.label}</StatusBadge>
                      </td>
                      <td data-label="Thủ kho phụ trách" className={DATA_TABLE_TD_CLASS}>
                        <span className="text-xs font-medium text-foreground">
                          {w.custodian_display_name || "Chưa gán thủ kho"}
                        </span>
                      </td>
                      <td data-label="Vị trí / Ghi chú" className={DATA_TABLE_TD_CLASS}>
                        <div className="max-w-xs space-y-0.5 text-xs">
                          {w.address_or_location ? (
                            <div className="font-medium text-foreground">{w.address_or_location}</div>
                          ) : null}
                          {w.notes ? <div className="text-muted">{w.notes}</div> : null}
                          {!w.address_or_location && !w.notes ? (
                            <span className="text-muted">—</span>
                          ) : null}
                        </div>
                      </td>
                      <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                        {w.active ? (
                          <StatusBadge tone="success" dot>
                            Đang hoạt động
                          </StatusBadge>
                        ) : (
                          <StatusBadge tone="neutral">Ngưng sử dụng</StatusBadge>
                        )}
                      </td>
                      {permissions.can_edit_warehouse ? (
                        <td
                          data-card-actions="true"
                          className={cn(DATA_TABLE_TD_CLASS, "text-right")}
                        >
                          <RowActionCluster>
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={actionsDisabled}
                              onClick={() => openEditWarehouse(w)}
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              Sửa kho
                            </Button>
                          </RowActionCluster>
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>
        )}
      </section>

      {/* Phase 3 Asset Cards & Software Licenses Slot (or fallback bridge card) */}
      {renderAssetsSlot ? (
        renderAssetsSlot({
          branchId,
          branchName: detail.profile.display_name,
          warehouses,
          canManage: permissions.can_edit_warehouse,
        })
      ) : (
        <section
          className={cn(
            styles.mutedPanel,
            "p-4 sm:p-5 flex flex-wrap items-start justify-between gap-3",
          )}
          data-testid="branch-phase3-assets-callout"
        >
          <div className="flex items-start gap-3">
            <Boxes className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            <div className="space-y-1 text-sm">
              <h3 className="font-semibold text-[var(--navy)]">
                Thẻ Tài sản vật lý, CCDC &amp; Bản quyền phần mềm tại Đơn vị
              </h3>
              <p className="text-xs text-muted">
                Tra cứu thẻ tài sản theo kho trực thuộc, biên bản cấp phát cho nhân sự, kiểm kê QR và điều chuyển giữa các chi nhánh.
              </p>
            </div>
          </div>
          <Link
            href={`/assets?branch_id=${encodeURIComponent(branchId)}`}
            className={buttonClasses({ variant: "soft", size: "sm" })}
            data-testid="branch-open-assets-hub-link"
          >
            <Boxes className="h-3.5 w-3.5" aria-hidden="true" />
            Mở Kho &amp; Tài sản
          </Link>
        </section>
      )}

      {/* Create / Edit Warehouse Dialog */}
      <FormDialog
        open={dialogMode.kind !== "closed"}
        onOpenChange={(next) => {
          if (!next && !busy) setDialogMode({ kind: "closed" });
        }}
        closeDisabled={busy}
        title={dialogMode.kind === "edit" ? "Cập nhật thông tin Kho" : "Thêm kho phụ mới"}
        description="Thiết lập phân loại kho, thủ kho phụ trách và vị trí lưu trữ tại đơn vị."
        dataTestId="branch-warehouse-dialog"
      >
        <form onSubmit={handleWarehouseSubmit} className="space-y-4">
          {formError ? (
            <StatusBanner tone="error" title="Không thể lưu thông tin kho">
              {formError}
            </StatusBanner>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="warehouse-code-input" className="text-sm font-medium text-foreground">
                Mã kho <span className="text-rose-600">*</span>
              </label>
              <input
                id="warehouse-code-input"
                className={cn(INPUT_CLASS, "font-mono uppercase")}
                required
                minLength={2}
                maxLength={64}
                placeholder="VD: KHO-PHU-BN01"
                value={draft.warehouseCode}
                disabled={busy || dialogMode.kind === "edit"}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    warehouseCode: e.target.value.toUpperCase(),
                  }))
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="warehouse-name-input" className="text-sm font-medium text-foreground">
                Tên kho <span className="text-rose-600">*</span>
              </label>
              <input
                id="warehouse-name-input"
                className={INPUT_CLASS}
                required
                maxLength={256}
                placeholder="VD: Kho đồng phục & CCDC Bắc Ninh"
                value={draft.displayName}
                disabled={busy}
                onChange={(e) => setDraft((prev) => ({ ...prev, displayName: e.target.value }))}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="warehouse-kind-select" className="text-sm font-medium text-foreground">
                Loại kho
              </label>
              <select
                id="warehouse-kind-select"
                className={INPUT_CLASS}
                value={draft.warehouseKind}
                disabled={busy}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    warehouseKind: e.target.value as BranchWarehouseKind,
                  }))
                }
              >
                {BRANCH_WAREHOUSE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {branchWarehouseKindBadgeMeta(k).label}
                  </option>
                ))}
              </select>
            </div>

            <CatalogFilterCombobox
              id="warehouse-custodian-combobox"
              label="Thủ kho phụ trách"
              allLabel="— Chưa chọn thủ kho —"
              placeholder="Gõ tìm nhân sự…"
              allowClear
              options={custodianOptions}
              value={draft.custodianAppUserId}
              disabled={busy}
              onChange={(nextId) =>
                setDraft((prev) => ({ ...prev, custodianAppUserId: nextId }))
              }
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="warehouse-location-input" className="text-sm font-medium text-foreground">
              Vị trí / Tầng / Phòng lưu trữ
            </label>
            <input
              id="warehouse-location-input"
              className={INPUT_CLASS}
              maxLength={500}
              placeholder="VD: Tầng 2 — Phòng kho hành chính"
              value={draft.addressOrLocation}
              disabled={busy}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, addressOrLocation: e.target.value }))
              }
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="warehouse-notes-input" className="text-sm font-medium text-foreground">
              Ghi chú kho
            </label>
            <textarea
              id="warehouse-notes-input"
              rows={2}
              maxLength={2000}
              className="w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
              placeholder="Quy định xuất nhập kho hoặc nhóm vật tư lưu trữ…"
              value={draft.notes}
              disabled={busy}
              onChange={(e) => setDraft((prev) => ({ ...prev, notes: e.target.value }))}
            />
          </div>

          {dialogMode.kind === "edit" && !dialogMode.target.is_default ? (
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-foreground">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={draft.active}
                disabled={busy}
                onChange={(e) => setDraft((prev) => ({ ...prev, active: e.target.checked }))}
              />
              <span>Kho đang hoạt động</span>
            </label>
          ) : null}

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => setDialogMode({ kind: "closed" })}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              {busy ? "Đang lưu…" : dialogMode.kind === "edit" ? "Lưu thay đổi" : "Tạo kho"}
            </Button>
          </div>
        </form>
      </FormDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 6: Finance & P&L (Tài chính & P&L — Phase 4 Live Engine)
// ---------------------------------------------------------------------------

export function BranchFinanceTab({
  branchId,
  profile,
  permissions,
  initialFinanceDataForTest,
}: {
  branchId: string;
  profile: BranchProfileDetail;
  permissions: BranchDetailPermissions;
  initialFinanceDataForTest?: BranchFinanceDetailView | null;
}) {
  const isExecutiveOrFinance =
    permissions.tier === "EXECUTIVE" || permissions.tier === "FINANCE";

  return (
    <BranchFinanceTabPanel
      branchId={branchId}
      branchKind={profile.branch_kind}
      branchName={profile.display_name}
      leaseMonthlyRentVnd={
        permissions.can_view_lease ? (profile.lease?.monthly_rent_vnd ?? null) : null
      }
      canManage={isExecutiveOrFinance}
      initialDataForTest={initialFinanceDataForTest}
    />
  );
}

// ---------------------------------------------------------------------------
// Tab 7: Approvals & Procurement (Đề xuất — Phase 2 Branch-Scoped Live List)
// ---------------------------------------------------------------------------

const BRANCH_APPROVAL_SCOPE_TABS: ReadonlyArray<{
  id: ApprovalInboxTab;
  label: string;
}> = [
  { id: "MONITORING", label: "Theo dõi đơn vị" },
  { id: "ACTION_REQUIRED", label: "Cần tôi duyệt" },
  { id: "MY_SUBMITTED", label: "Tôi đã gửi" },
];

export function BranchApprovalsTab({
  branchId,
  branchName,
  initialItemsForTest,
}: {
  branchId: string;
  branchName: string;
  initialItemsForTest?: readonly ApprovalInboxItem[];
}) {
  const [scopeTab, setScopeTab] = useState<ApprovalInboxTab>("MONITORING");
  const [items, setItems] = useState<ApprovalInboxItem[]>(() =>
    initialItemsForTest ? [...initialItemsForTest] : [],
  );
  const [totalCount, setTotalCount] = useState<number>(
    initialItemsForTest ? initialItemsForTest.length : 0,
  );
  const [loading, setLoading] = useState<boolean>(initialItemsForTest === undefined);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const seqRef = useRef(0);

  const loadApprovals = useCallback(
    async (targetTab: ApprovalInboxTab, allowFallback = false) => {
      const seq = ++seqRef.current;
      setLoading(true);
      setErrorMsg(null);
      try {
        let effectiveTab: ApprovalInboxTab = targetTab;
        let res = await fetch(
          buildApprovalInboxApiUrl({
            tab: effectiveTab,
            branch_id: branchId,
            limit: 25,
            offset: 0,
          }),
          {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            headers: { Accept: "application/json" },
          },
        );
        if (seq !== seqRef.current) return;

        if (res.status === 403 && allowFallback && effectiveTab === "MONITORING") {
          effectiveTab = "ACTION_REQUIRED";
          setScopeTab("ACTION_REQUIRED");
          res = await fetch(
            buildApprovalInboxApiUrl({
              tab: effectiveTab,
              branch_id: branchId,
              limit: 25,
              offset: 0,
            }),
            {
              method: "GET",
              credentials: "same-origin",
              cache: "no-store",
              headers: { Accept: "application/json" },
            },
          );
          if (seq !== seqRef.current) return;
        }

        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: unknown;
          message?: string;
        } | null;

        if (!res.ok || !payload?.ok) {
          setErrorMsg(
            typeof payload?.message === "string" && payload.message
              ? payload.message
              : "Không thể tải danh sách đề xuất của đơn vị.",
          );
          setLoading(false);
          return;
        }

        const projected = projectApprovalInboxResult(payload.data);
        if (!projected) {
          setErrorMsg("Dữ liệu danh sách đề xuất trả về không hợp lệ.");
          setLoading(false);
          return;
        }

        setItems(projected.items);
        setTotalCount(projected.total_count);
        setLoading(false);
      } catch {
        if (seq !== seqRef.current) return;
        setErrorMsg("Mất kết nối mạng khi tải đề xuất chi nhánh.");
        setLoading(false);
      }
    },
    [branchId],
  );

  useEffect(() => {
    if (initialItemsForTest !== undefined) return;
    const timer = setTimeout(() => {
      void loadApprovals("MONITORING", true);
    }, 0);
    return () => clearTimeout(timer);
  }, [initialItemsForTest, loadApprovals]);

  const createProposalHref = `/approvals?branch_id=${encodeURIComponent(branchId)}&create=1`;
  const hubFilteredHref = buildApprovalHubPageHref({
    tab: scopeTab,
    branch_id: branchId,
  });

  return (
    <section
      className={cn(styles.surfacePanel, "p-5 sm:p-6 space-y-4")}
      data-bi-panel="card"
      data-testid="branch-panel-approvals"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <ClipboardCheck className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-[var(--navy)]">
              Đề xuất &amp; Phê duyệt trực thuộc — {branchName} ({totalCount})
            </h2>
            <p className="text-xs text-muted">
              Danh sách phiếu mua sắm, chi phí, điều chuyển / thanh lý tài sản và đề xuất vận hành gắn phạm vi đơn vị này.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={createProposalHref}
            className={buttonClasses({ variant: "primary", size: "sm" })}
            data-testid="branch-create-approval-link"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Tạo đề xuất cho chi nhánh này
          </Link>
          <Link
            href={hubFilteredHref}
            className={buttonClasses({ variant: "secondary", size: "sm" })}
            data-testid="branch-open-approvals-hub-link"
          >
            <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
            Mở Trung tâm Phê duyệt
          </Link>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
        <div
          className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-border bg-surface-muted p-1"
          role="group"
          aria-label="Phạm vi hộp thư đề xuất"
        >
          {BRANCH_APPROVAL_SCOPE_TABS.map((t) => {
            const active = scopeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={active}
                data-testid={`branch-approvals-scope-${t.id}`}
                onClick={() => {
                  setScopeTab(t.id);
                  void loadApprovals(t.id, false);
                }}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-semibold",
                  active
                    ? "bg-surface text-[var(--navy)] shadow-xs"
                    : "text-muted hover:text-foreground",
                )}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={loading}
          onClick={() => void loadApprovals(scopeTab, false)}
          data-testid="branch-approvals-refresh-btn"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Làm mới
        </Button>
      </div>

      {errorMsg ? (
        <StatusBanner tone="error" title="Không tải được danh sách đề xuất">
          {errorMsg}
        </StatusBanner>
      ) : null}

      {loading && items.length === 0 ? (
        <div className="py-8 text-center text-sm text-muted" role="status">
          Đang tải danh sách đề xuất của đơn vị…
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title="Chưa có phiếu đề xuất nào trong nhóm này"
          description="Bấm “Tạo đề xuất cho chi nhánh này” để lập phiếu mua sắm, chi phí vận hành hoặc điều chuyển tài sản gắn với đơn vị."
        />
      ) : (
        <DataTableContainer>
          <table className={DATA_TABLE_CLASS} data-testid="branch-approvals-table">
            <thead className={DATA_TABLE_HEAD_CLASS}>
              <tr>
                <th scope="col" className={DATA_TABLE_TH_CLASS}>
                  Phiếu đề xuất
                </th>
                <th scope="col" className={DATA_TABLE_TH_CLASS}>
                  Phân loại
                </th>
                <th scope="col" className={DATA_TABLE_TH_CLASS}>
                  Người lập
                </th>
                <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                  Giá trị
                </th>
                <th scope="col" className={DATA_TABLE_TH_CLASS}>
                  Trạng thái
                </th>
                <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                  Chi tiết
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const detailHref = isDynamicEngineInboxItem(item)
                  ? `/approvals?tab=${encodeURIComponent(scopeTab)}&branch_id=${encodeURIComponent(branchId)}&requestId=${encodeURIComponent(item.source_id)}`
                  : item.deep_link_path || hubFilteredHref;
                return (
                  <tr key={item.item_uid} className={DATA_TABLE_ROW_CLASS}>
                    <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                      <Link
                        href={detailHref}
                        className="font-semibold text-[var(--navy)] hover:text-primary hover:underline"
                      >
                        {item.title}
                      </Link>
                      {item.subtitle ? (
                        <div className="text-xs text-muted">{item.subtitle}</div>
                      ) : null}
                    </td>
                    <td data-label="Phân loại" className={DATA_TABLE_TD_CLASS}>
                      <StatusBadge tone="neutral">
                        {resolveApprovalSourceLabel(item.source_kind)}
                      </StatusBadge>
                    </td>
                    <td data-label="Người lập" className={DATA_TABLE_TD_CLASS}>
                      <div className="text-xs">
                        <div className="font-medium text-foreground">
                          {item.requester_name || "—"}
                        </div>
                        <div className="text-muted">{formatVnDateTime(item.updated_at)}</div>
                      </div>
                    </td>
                    <td
                      data-label="Giá trị"
                      className={cn(
                        DATA_TABLE_TD_CLASS,
                        "text-right font-mono text-xs font-semibold tabular-nums text-foreground",
                      )}
                    >
                      {formatApprovalAmountVnd(item.amount_vnd)}
                    </td>
                    <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                      <StatusBadge tone={resolveApprovalStatusTone(item.status_code)}>
                        {item.status_label}
                      </StatusBadge>
                    </td>
                    <td
                      data-card-actions="true"
                      className={cn(DATA_TABLE_TD_CLASS, "text-right")}
                    >
                      <Link
                        href={detailHref}
                        className={buttonClasses({ variant: "soft", size: "sm" })}
                      >
                        Xem phiếu
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </DataTableContainer>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Tab 8: Documents, Photos & Timeline (Tài liệu, Ảnh & Lịch sử)
// ---------------------------------------------------------------------------

export function BranchDocsAndHistoryTab({
  branchId,
  detail,
  actionsDisabled,
  onMutated,
}: {
  branchId: string;
  detail: BranchDetailResult;
  actionsDisabled: boolean;
  onMutated: () => Promise<void>;
}) {
  const notify = useNotify();
  const { permissions, attachments, events } = detail;

  const allowedCategories = useMemo(
    () => resolveAllowedAttachmentCategories(permissions.can_view_lease),
    [permissions.can_view_lease],
  );

  // Defense-in-depth: hide LEASE_CONTRACT attachments on client if can_view_lease === false
  const visibleAttachments = useMemo(
    () =>
      permissions.can_view_lease
        ? attachments
        : attachments.filter((item) => item.category !== "LEASE_CONTRACT"),
    [attachments, permissions.can_view_lease],
  );

  const [uploadCategory, setUploadCategory] = useState<BranchAttachmentCategory>("EXTERIOR_PHOTO");
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<BranchAttachmentItem | null>(null);

  const effectiveUploadCategory: BranchAttachmentCategory = allowedCategories.includes(uploadCategory)
    ? uploadCategory
    : "EXTERIOR_PHOTO";

  const handleUploadSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (uploadBusy) return;
    if (!uploadFile) {
      setUploadError("Vui lòng chọn tệp ảnh hoặc PDF cần tải lên.");
      return;
    }
    const title = uploadTitle.trim() || uploadFile.name;

    const formData = new FormData();
    formData.set("file", uploadFile);
    formData.set("category", effectiveUploadCategory);
    formData.set("title", title);

    setUploadBusy(true);
    setUploadError(null);
    try {
      const res = await fetch(`/api/branches/${encodeURIComponent(branchId)}/attachments`, {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Idempotency-Key": createBranchIdempotencyKey(),
        },
        body: formData,
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyBranchApiFailure(res.status, payload);
        setUploadError(failure.message);
        setUploadBusy(false);
        return;
      }
      setUploadBusy(false);
      setUploadTitle("");
      setUploadFile(null);
      notify.success({ title: "Đã tải lên tài liệu / hình ảnh đơn vị" });
      await onMutated();
    } catch {
      setUploadBusy(false);
      setUploadError("Mất kết nối mạng khi tải tệp lên. Vui lòng thử lại.");
    }
  };

  const handleDeleteAttachment = async (item: BranchAttachmentItem) => {
    if (deletingId) return;
    setDeletingId(item.attachment_id);
    try {
      const res = await fetch(
        `/api/branches/${encodeURIComponent(branchId)}/attachments/${encodeURIComponent(item.attachment_id)}`,
        {
          method: "DELETE",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Idempotency-Key": createBranchIdempotencyKey(),
          },
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyBranchApiFailure(res.status, payload);
        notify.error({ title: "Không thể xóa tài liệu", description: failure.message });
        setDeletingId(null);
        return;
      }
      setDeletingId(null);
      notify.success({ title: "Đã xóa tài liệu đính kèm" });
      await onMutated();
    } catch {
      setDeletingId(null);
      notify.error({ title: "Mất kết nối mạng khi xóa tài liệu" });
    }
  };

  return (
    <div className="space-y-4" data-testid="branch-panel-docs">
      {/* Upload Form (when can_manage_attachments === true) */}
      {permissions.can_manage_attachments ? (
        <section
          className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
          data-bi-panel="card"
          data-testid="branch-attachment-upload-card"
        >
          <h2 className="text-sm font-semibold text-[var(--navy)]">
            Tải lên hình ảnh mặt bằng &amp; Hồ sơ pháp lý (Ảnh / PDF)
          </h2>

          {uploadError ? (
            <StatusBanner tone="error" title="Không thể tải tệp lên">
              {uploadError}
            </StatusBanner>
          ) : null}

          <form onSubmit={handleUploadSubmit} className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="flex flex-col gap-1 sm:col-span-3">
              <label
                htmlFor="branch-attachment-category"
                className="text-xs font-medium text-muted"
              >
                Phân loại tài liệu
              </label>
              <select
                id="branch-attachment-category"
                data-testid="branch-attachment-category-select"
                className={INPUT_CLASS}
                value={effectiveUploadCategory}
                disabled={uploadBusy || actionsDisabled}
                onChange={(e) =>
                  setUploadCategory(e.target.value as BranchAttachmentCategory)
                }
              >
                {allowedCategories.map((cat) => (
                  <option key={cat} value={cat}>
                    {branchAttachmentCategoryLabel(cat)}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1 sm:col-span-4">
              <label htmlFor="branch-attachment-title" className="text-xs font-medium text-muted">
                Tiêu đề hiển thị
              </label>
              <input
                id="branch-attachment-title"
                className={INPUT_CLASS}
                maxLength={255}
                placeholder="VD: Ảnh biển hiệu mặt tiền CN Bắc Ninh"
                value={uploadTitle}
                disabled={uploadBusy || actionsDisabled}
                onChange={(e) => setUploadTitle(e.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1 sm:col-span-3">
              <label htmlFor="branch-attachment-file" className="text-xs font-medium text-muted">
                Chọn tệp (Ảnh / PDF)
              </label>
              <input
                id="branch-attachment-file"
                type="file"
                accept="image/*,application/pdf"
                disabled={uploadBusy || actionsDisabled}
                onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                className="h-11 w-full rounded-lg border border-border bg-surface px-2.5 py-2 text-xs text-foreground file:mr-2.5 file:rounded-md file:border-0 file:bg-primary/10 file:px-2.5 file:py-1 file:text-xs file:font-semibold file:text-primary"
              />
            </div>

            <div className="flex items-end sm:col-span-2">
              <Button
                type="submit"
                variant="primary"
                className="w-full"
                disabled={uploadBusy || actionsDisabled}
                loading={uploadBusy}
                data-testid="branch-upload-attachment-btn"
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                Tải lên
              </Button>
            </div>
          </form>
        </section>
      ) : null}

      {/* Attachments List */}
      <section className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")} data-bi-panel="card">
        <h2 className="text-base font-semibold text-[var(--navy)]">
          Tài liệu &amp; Hình ảnh lưu trữ ({visibleAttachments.length})
        </h2>

        {visibleAttachments.length === 0 ? (
          <EmptyState
            title="Chưa có tài liệu hoặc hình ảnh đính kèm"
            description="Tải lên ảnh mặt tiền, nội thất, giấy phép ĐKKD, hồ sơ PCCC hoặc biên bản bàn giao."
          />
        ) : (
          <DataTableContainer>
            <table className={DATA_TABLE_CLASS}>
              <thead className={DATA_TABLE_HEAD_CLASS}>
                <tr>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Tài liệu / Hình ảnh
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Phân loại
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Định dạng &amp; Dung lượng
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Người tải lên
                  </th>
                  <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                    Thao tác
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleAttachments.map((att) => {
                  const fileUrl = `/api/branches/${encodeURIComponent(branchId)}/attachments/${encodeURIComponent(att.attachment_id)}`;
                  const isImage = att.mime_type === "image/webp";
                  return (
                    <tr key={att.attachment_id} className={DATA_TABLE_ROW_CLASS}>
                      <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                        <div className="flex items-center gap-2">
                          {isImage ? (
                            <ImageIcon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                          ) : (
                            <FileText className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                          )}
                          <div>
                            <div className="font-semibold text-foreground">{att.title}</div>
                            <div className="text-xs text-muted">{att.file_name}</div>
                          </div>
                        </div>
                      </td>
                      <td data-label="Phân loại" className={DATA_TABLE_TD_CLASS}>
                        <StatusBadge tone="neutral">
                          {branchAttachmentCategoryLabel(att.category)}
                        </StatusBadge>
                      </td>
                      <td data-label="Định dạng & Dung lượng" className={DATA_TABLE_TD_CLASS}>
                        <span className="font-mono text-xs text-muted">
                          {isImage ? "Ảnh WebP" : "PDF"} · {formatByteSize(att.byte_size)}
                        </span>
                      </td>
                      <td data-label="Người tải lên" className={DATA_TABLE_TD_CLASS}>
                        <div className="text-xs">
                          <div className="font-medium text-foreground">
                            {att.uploaded_by_display_name || "Hệ thống"}
                          </div>
                          <div className="text-muted">{formatVnDateTime(att.created_at)}</div>
                        </div>
                      </td>
                      <td
                        data-card-actions="true"
                        className={cn(DATA_TABLE_TD_CLASS, "text-right")}
                      >
                        <RowActionCluster>
                          {isImage ? (
                            <Button
                              type="button"
                              variant="soft"
                              size="sm"
                              onClick={() => setPreviewAttachment(att)}
                            >
                              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                              Xem ảnh
                            </Button>
                          ) : null}
                          <a
                            href={fileUrl}
                            target="_blank"
                            rel="noreferrer"
                            className={buttonClasses({ variant: "secondary", size: "sm" })}
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            {isImage ? "Mở tệp" : "Tải PDF"}
                          </a>
                          {permissions.can_manage_attachments ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={deletingId === att.attachment_id || actionsDisabled}
                              onClick={() => void handleDeleteAttachment(att)}
                            >
                              <Trash2 className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
                              Xóa
                            </Button>
                          ) : null}
                        </RowActionCluster>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>
        )}
      </section>

      {/* Timeline History Section */}
      <section
        className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
        data-bi-panel="card"
        data-testid="branch-timeline-events-card"
      >
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-primary" aria-hidden="true" />
          <h2 className="text-base font-semibold text-[var(--navy)]">
            Nhật ký hoạt động &amp; Lịch sử thay đổi ({events.length})
          </h2>
        </div>

        {events.length === 0 ? (
          <EmptyState
            title="Chưa có sự kiện lịch sử"
            description="Mọi thay đổi hồ sơ, bổ nhiệm quản lý, gán nhân sự và kho trực thuộc sẽ được ghi vết tại đây."
          />
        ) : (
          <ol className="space-y-2.5">
            {events.map((ev) => {
              const evMeta = branchTimelineEventMeta(ev.event_kind);
              return (
                <li
                  key={ev.event_id}
                  className={cn(
                    styles.mutedPanel,
                    "p-3.5 flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between",
                  )}
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge tone={evMeta.tone}>{evMeta.label}</StatusBadge>
                      <span className="text-sm font-medium text-foreground">{ev.summary}</span>
                    </div>
                    <div className="text-xs text-muted">
                      Thực hiện bởi:{" "}
                      <span className="font-medium text-foreground/85">
                        {ev.actor_display_name || "Hệ thống"}
                      </span>
                    </div>
                  </div>
                  <div className="shrink-0 font-mono text-xs text-muted">
                    {formatVnDateTime(ev.occurred_at)}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {/* Image Preview Dialog */}
      <FormDialog
        open={previewAttachment !== null}
        onOpenChange={(next) => {
          if (!next) setPreviewAttachment(null);
        }}
        title={previewAttachment ? previewAttachment.title : "Xem hình ảnh"}
        description={previewAttachment ? previewAttachment.file_name : undefined}
        contentClassName="sm:w-[min(48rem,calc(100vw-2rem))]"
      >
        {previewAttachment ? (
          <div className="space-y-3">
            <div className="overflow-hidden rounded-xl border border-border bg-surface-muted p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/branches/${encodeURIComponent(branchId)}/attachments/${encodeURIComponent(previewAttachment.attachment_id)}`}
                alt={previewAttachment.title}
                className="mx-auto max-h-[65vh] w-auto rounded-lg object-contain"
              />
            </div>
            <div className="flex justify-end">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setPreviewAttachment(null)}
              >
                Đóng
              </Button>
            </div>
          </div>
        ) : null}
      </FormDialog>
    </div>
  );
}
