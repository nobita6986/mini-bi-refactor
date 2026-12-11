"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, ShieldCheck, UserCheck, UserPlus, X } from "lucide-react";
import { Dialog } from "radix-ui";

import {
  CRM_MANUAL_SOURCE_CHANNELS,
  normalizeCrmPhone,
  type CrmCatalogs,
  type CrmManualSourceChannel,
  type CrmPhoneCheckResult,
} from "@/lib/crm/crm-contract";
import { Button } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import { cn } from "@/lib/utils";
import {
  crmJsonRequest,
  formatHcmDateTime,
  newIdempotencyKey,
} from "./crm-client-helpers";
import { CRM_SOURCE_LABELS } from "./crm-quick-log-popover";
import styles from "./crm-shared.module.css";

export function CrmNewLeadDrawer({
  open,
  catalogs,
  onClose,
  onCreated,
}: {
  open: boolean;
  catalogs: CrmCatalogs | null;
  onClose: () => void;
  onCreated: (careCycleId?: string | null) => void;
}) {
  const notify = useNotify();
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [sourceChannel, setSourceChannel] = useState<CrmManualSourceChannel>("MANUAL");
  const [assignToSelf, setAssignToSelf] = useState(true);
  const [isSharedPhone, setIsSharedPhone] = useState(false);

  const [showMore, setShowMore] = useState(false);
  const [birthYear, setBirthYear] = useState("");
  const [gender, setGender] = useState("");
  const [provinceId, setProvinceId] = useState("");
  const [industrialParkId, setIndustrialParkId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [areaText, setAreaText] = useState("");
  const [demandNote, setDemandNote] = useState("");

  const [phoneCheck, setPhoneCheck] = useState<CrmPhoneCheckResult | null>(null);
  const [checkingPhone, setCheckingPhone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const resetForm = () => {
    setFullName("");
    setPhone("");
    setSourceChannel("MANUAL");
    setAssignToSelf(true);
    setIsSharedPhone(false);
    setShowMore(false);
    setBirthYear("");
    setGender("");
    setProvinceId("");
    setIndustrialParkId("");
    setProjectId("");
    setCampaignId("");
    setAreaText("");
    setDemandNote("");
    setPhoneCheck(null);
    setCheckingPhone(false);
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  // 300ms debounced live phone check
  useEffect(() => {
    if (!open) return;
    const normalized = normalizeCrmPhone(phone);
    if (!normalized) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      setCheckingPhone(true);
      const res = await crmJsonRequest<CrmPhoneCheckResult>("/api/crm/leads/phone-check", {
        method: "POST",
        body: { phone: normalized },
      });
      if (cancelled) return;
      setCheckingPhone(false);
      if (res.ok) {
        setPhoneCheck(res.data);
      } else {
        setPhoneCheck(null);
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [phone, open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = fullName.trim();
    const normalizedPhone = normalizeCrmPhone(phone);
    if (!trimmedName) {
      notify.error({ title: "Vui lòng nhập họ tên người lao động" });
      return;
    }
    if (!normalizedPhone) {
      notify.error({ title: "Số điện thoại Việt Nam chưa hợp lệ" });
      return;
    }

    let parsedBirthYear: number | null = null;
    if (birthYear.trim()) {
      const n = Number(birthYear.trim());
      if (!Number.isInteger(n) || n < 1940 || n > 2020) {
        notify.error({ title: "Năm sinh phải trong khoảng 1940 - 2020" });
        return;
      }
      parsedBirthYear = n;
    }

    setSubmitting(true);
    const key = newIdempotencyKey("newlead");
    const res = await crmJsonRequest<{ care_cycle_id?: string }>("/api/crm/leads", {
      method: "POST",
      body: {
        full_name: trimmedName,
        phone: normalizedPhone,
        source_channel: sourceChannel,
        campaign_id: campaignId || null,
        desired_project_id: projectId || null,
        desired_industrial_park_id: industrialParkId || null,
        desired_province_id: provinceId || null,
        area_text: areaText.trim() || null,
        demand_note: demandNote.trim() || null,
        birth_year: parsedBirthYear,
        gender: gender.trim() || null,
        assign_to_self: assignToSelf,
        is_shared_phone: isSharedPhone,
        idempotency_key: key,
      },
      idempotencyKey: key,
    });
    setSubmitting(false);

    if (!res.ok) {
      notify.error({ title: "Không thể thêm lead mới", description: res.message });
      return;
    }

    notify.success({ title: "Đã tạo / cập nhật hồ sơ lead" });
    onCreated(res.data.care_cycle_id ?? null);
    handleClose();
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) handleClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          data-ui-overlay-motion="true"
          className={styles.drawerOverlay}
        />
        <Dialog.Content
          data-ui-drawer-motion="right"
          aria-describedby={undefined}
          className={cn(styles.drawerContent, styles.drawerContentNarrow)}
        >
          <div className={styles.drawerHeader}>
            <div className="flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-primary" />
              <Dialog.Title className="text-base font-semibold text-[var(--navy)] sm:text-lg">
                Thêm lead mới
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Đóng"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border bg-surface text-foreground hover:border-primary hover:text-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className={cn(styles.drawerBody, "space-y-4 text-xs")}>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="font-semibold text-foreground">Họ tên *</span>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Nguyễn Văn A"
                  maxLength={160}
                  className="w-full border px-3 py-2.5 text-sm"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold text-foreground">Số điện thoại *</span>
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setPhone(nextVal);
                    if (!normalizeCrmPhone(nextVal)) {
                      setPhoneCheck(null);
                      setCheckingPhone(false);
                    }
                  }}
                  placeholder="0901 234 567"
                  className={cn("w-full border px-3 py-2.5 text-sm", styles.tabular)}
                />
              </label>
            </div>

            {checkingPhone ? (
              <p className="text-[11px] text-muted">Đang kiểm tra trùng SĐT & hồ sơ cũ...</p>
            ) : null}

            {phoneCheck?.existing_crm?.exists ? (
              <div
                className={cn(
                  "rounded-xl border p-3 space-y-1.5",
                  phoneCheck.existing_crm.do_not_contact || phoneCheck.existing_crm.is_protected
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-950 dark:text-amber-100"
                    : "border-border bg-surface-muted text-foreground",
                )}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-300 shrink-0" />
                  <span>Số điện thoại đã có trong CRM</span>
                </div>
                <p>
                  {phoneCheck.existing_crm.assigned_display_name
                    ? `Đang phụ trách: ${phoneCheck.existing_crm.assigned_display_name}`
                    : `Trạng thái hàng chờ: ${phoneCheck.existing_crm.open_queue_state ?? "Chưa giao"}`}
                  {phoneCheck.existing_crm.protection_expires_at
                    ? ` · Bảo hộ tới ${formatHcmDateTime(phoneCheck.existing_crm.protection_expires_at)}`
                    : ""}
                </p>
                {phoneCheck.existing_crm.do_not_contact ? (
                  <p className="font-semibold text-rose-700 dark:text-rose-300">
                    Lưu ý: Hồ sơ này đang bật cờ Ngừng liên hệ (DNC).
                  </p>
                ) : null}
              </div>
            ) : null}

            {phoneCheck?.former_worker ? (
              <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 space-y-1 text-emerald-950 dark:text-emerald-100">
                <div className="flex items-center gap-1.5 font-semibold">
                  <UserCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-300 shrink-0" />
                  <span>
                    NLĐ cũ của HRPartner ({phoneCheck.former_worker.worker_code ?? "Đã có hồ sơ"} —{" "}
                    {phoneCheck.former_worker.last_project_name
                      ? `nghỉ tại ${phoneCheck.former_worker.last_project_name}`
                      : "đã từng làm việc"}
                    {phoneCheck.former_worker.days_since_off !== null
                      ? ` ${phoneCheck.former_worker.days_since_off} ngày trước`
                      : ""}
                    )
                  </span>
                </div>
                <p className="text-[11px] opacity-90">
                  Họ tên hồ sơ cũ: {phoneCheck.former_worker.display_name}
                </p>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="font-medium text-muted">Nguồn tiếp nhận</span>
                <select
                  value={sourceChannel}
                  onChange={(e) => setSourceChannel(e.target.value as CrmManualSourceChannel)}
                  className="w-full border px-3 py-2 text-xs"
                >
                  {CRM_MANUAL_SOURCE_CHANNELS.map((ch) => (
                    <option key={ch} value={ch}>
                      {CRM_SOURCE_LABELS[ch]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="font-medium text-muted">Dự án mong muốn</span>
                <select
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className="w-full border px-3 py-2 text-xs"
                >
                  <option value="">— Chưa chọn dự án —</option>
                  {(catalogs?.projects ?? []).map((p) => (
                    <option key={p.project_id} value={p.project_id}>
                      {p.display_name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface-muted p-3">
              <label className="inline-flex items-center gap-2 font-medium text-foreground">
                <input
                  type="checkbox"
                  checked={assignToSelf}
                  onChange={(e) => setAssignToSelf(e.target.checked)}
                  className="h-4 w-4 rounded border-border accent-primary"
                />
                <ShieldCheck className="h-4 w-4 text-primary" />
                <span>Giao ngay cho tôi chăm sóc sau khi tạo</span>
              </label>

              <label className="inline-flex items-center gap-2 text-muted">
                <input
                  type="checkbox"
                  checked={isSharedPhone}
                  onChange={(e) => setIsSharedPhone(e.target.checked)}
                  className="h-4 w-4 rounded border-border accent-primary"
                />
                <span>Số điện thoại dùng chung (vợ/chồng/người thân cùng số)</span>
              </label>
            </div>

            <button
              type="button"
              onClick={() => setShowMore((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
            >
              {showMore ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              <span>
                {showMore
                  ? "Thu gọn thông tin bổ sung"
                  : "Thêm năm sinh, giới tính, tỉnh/KCN, chiến dịch & ghi chú"}
              </span>
            </button>

            {showMore ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 rounded-xl border border-border bg-surface-muted p-3">
                <label className="space-y-1">
                  <span className="font-medium text-muted">Năm sinh</span>
                  <input
                    type="number"
                    min={1940}
                    max={2020}
                    value={birthYear}
                    onChange={(e) => setBirthYear(e.target.value)}
                    placeholder="1998"
                    className={cn("w-full border px-3 py-2 text-xs", styles.tabular)}
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-muted">Giới tính</span>
                  <select
                    value={gender}
                    onChange={(e) => setGender(e.target.value)}
                    className="w-full border px-3 py-2 text-xs"
                  >
                    <option value="">— Chọn —</option>
                    <option value="Nam">Nam</option>
                    <option value="Nữ">Nữ</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-muted">Tỉnh / Thành phố</span>
                  <select
                    value={provinceId}
                    onChange={(e) => setProvinceId(e.target.value)}
                    className="w-full border px-3 py-2 text-xs"
                  >
                    <option value="">— Chọn tỉnh —</option>
                    {(catalogs?.provinces ?? []).map((pr) => (
                      <option key={pr.province_id} value={pr.province_id}>
                        {pr.display_name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-muted">Khu công nghiệp</span>
                  <select
                    value={industrialParkId}
                    onChange={(e) => setIndustrialParkId(e.target.value)}
                    className="w-full border px-3 py-2 text-xs"
                  >
                    <option value="">— Chọn KCN —</option>
                    {(catalogs?.industrial_parks ?? []).map((ip) => (
                      <option key={ip.industrial_park_id} value={ip.industrial_park_id}>
                        {ip.display_name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 sm:col-span-2">
                  <span className="font-medium text-muted">Chiến dịch</span>
                  <select
                    value={campaignId}
                    onChange={(e) => setCampaignId(e.target.value)}
                    className="w-full border px-3 py-2 text-xs"
                  >
                    <option value="">— Không gắn chiến dịch —</option>
                    {(catalogs?.active_campaigns ?? []).map((cm) => (
                      <option key={cm.campaign_id} value={cm.campaign_id}>
                        {cm.name} ({cm.code})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 sm:col-span-2">
                  <span className="font-medium text-muted">Khu vực / Nơi ở hiện tại</span>
                  <input
                    type="text"
                    value={areaText}
                    onChange={(e) => setAreaText(e.target.value)}
                    placeholder="VD: Yên Phong, Bắc Ninh"
                    maxLength={200}
                    className="w-full border px-3 py-2 text-xs"
                  />
                </label>

                <label className="space-y-1 sm:col-span-2">
                  <span className="font-medium text-muted">Nhu cầu & ghi chú ban đầu</span>
                  <textarea
                    rows={3}
                    value={demandNote}
                    onChange={(e) => setDemandNote(e.target.value)}
                    placeholder="Muốn đi ca ngày, ở trọ gần cổng..."
                    maxLength={1000}
                    className="w-full border px-3 py-2 text-xs"
                  />
                </label>
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
              <Button type="button" variant="ghost" onClick={handleClose} disabled={submitting}>
                Hủy
              </Button>
              <Button type="submit" variant="primary" loading={submitting}>
                <UserPlus className="h-4 w-4" />
                <span>Lưu lead mới</span>
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
