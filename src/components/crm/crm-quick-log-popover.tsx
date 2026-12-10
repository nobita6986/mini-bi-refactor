"use client";

import { useMemo, useState } from "react";
import { Check, Clock, MessageSquarePlus, X } from "lucide-react";
import { Popover } from "radix-ui";

import type {
  CrmAttemptChannel,
  CrmAttemptOutcome,
  CrmSourceChannel,
  CrmStage,
  CrmTagRef,
} from "@/lib/crm/crm-contract";
import { Button } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import { cn } from "@/lib/utils";
import {
  crmJsonRequest,
  newIdempotencyKey,
} from "./crm-client-helpers";
import { CrmTagBadge } from "./crm-tag-badge";
import styles from "./crm-shared.module.css";

export type CrmServerAccess = {
  canAccess: boolean;
  canOperateLeads: boolean;
  canManageCrm: boolean;
  canViewBodAnalytics: boolean;
};

export const CRM_STAGE_LABELS: Readonly<Record<CrmStage, string>> = {
  NEW: "Mới tiếp nhận",
  CONTACTING: "Đang chăm sóc",
  INTERVIEW_SCHEDULED: "Hẹn phỏng vấn",
  WAITING_INTAKE: "Hẹn ra cổng",
  CONVERTED: "Đã chuyển đổi",
  CLOSED_NO_CONVERT: "Đóng không chuyển đổi",
};

export const CRM_KANBAN_STAGES: readonly CrmStage[] = [
  "NEW",
  "CONTACTING",
  "INTERVIEW_SCHEDULED",
  "WAITING_INTAKE",
  "CONVERTED",
];

export const CRM_SOURCE_LABELS: Readonly<Record<CrmSourceChannel, string>> = {
  WEB_PORTAL: "Web hrpartner.vn",
  ZALO_OA: "Zalo OA",
  FACEBOOK: "Facebook",
  OFFBOARDING: "NLĐ cũ OFF",
  MANUAL: "Nhập tay",
  OTHER: "Nguồn khác",
};

export const CRM_CHANNEL_LABELS: Readonly<Record<CrmAttemptChannel, string>> = {
  CALL: "Gọi điện",
  ZALO: "Nhắn Zalo",
  SMS: "SMS",
  FACEBOOK: "Facebook",
  IN_PERSON: "Gặp trực tiếp",
  OTHER: "Khác",
};

export const CRM_OUTCOME_LABELS: Readonly<Record<CrmAttemptOutcome, string>> = {
  CONNECTED_INTERESTED: "Nghe máy - Quan tâm",
  CONNECTED_CALLBACK: "Nghe máy - Hẹn gọi lại",
  CONNECTED_SCHEDULED_INTERVIEW: "Chốt lịch phỏng vấn",
  CONNECTED_SCHEDULED_JOINING: "Chốt lịch ra cổng",
  CONNECTED_NOT_INTERESTED: "Không có nhu cầu",
  CONNECTED_DO_NOT_CONTACT: "Từ chối / Chặn liên hệ",
  NO_ANSWER: "Không nghe máy",
  BUSY: "Máy bận",
  UNREACHABLE: "Thuê bao / Không liên lạc được",
  WRONG_NUMBER: "Sai số",
  INBOUND_MESSAGE: "Khách chủ động nhắn",
  OTHER: "Ghi chú khác",
};

export const CRM_MEANINGFUL_OUTCOMES = new Set<string>([
  "CONNECTED_INTERESTED",
  "CONNECTED_CALLBACK",
  "CONNECTED_SCHEDULED_INTERVIEW",
  "CONNECTED_SCHEDULED_JOINING",
  "CONNECTED_NOT_INTERESTED",
  "CONNECTED_DO_NOT_CONTACT",
  "INBOUND_MESSAGE",
]);

export function toTelHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^0-9+]/g, "");
  return digits.length >= 8 ? `tel:${digits}` : null;
}

export function toZaloHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("84") && digits.length >= 11) {
    digits = `0${digits.slice(2)}`;
  }
  return digits.length >= 9 ? `https://zalo.me/${digits}` : null;
}

export function toLocalDatetimeInputValue(date: Date): string {
  const vnString = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
  return vnString.replace(" ", "T");
}

export function vnLocalDatetimeToIso(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withOffset = trimmed.includes("+") || trimmed.endsWith("Z") ? trimmed : `${trimmed}:00+07:00`;
  const parsed = new Date(withOffset);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function presetIsoOffsetHours(hours: number): string {
  return new Date(Date.now() + hours * 3600 * 1000).toISOString();
}

export function presetTodayAfternoonIso(): string {
  const nowVn = toLocalDatetimeInputValue(new Date()).slice(0, 10);
  const candidate = new Date(`${nowVn}T15:00:00+07:00`);
  if (candidate.getTime() <= Date.now()) {
    return new Date(candidate.getTime() + 24 * 3600 * 1000).toISOString();
  }
  return candidate.toISOString();
}

export function presetTomorrowMorningIso(): string {
  const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
  const tomorrowVn = toLocalDatetimeInputValue(tomorrow).slice(0, 10);
  return new Date(`${tomorrowVn}T09:00:00+07:00`).toISOString();
}

export function isOverdueIso(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const ms = Date.parse(iso);
  return !Number.isNaN(ms) && ms < Date.now();
}

const QUICK_OUTCOMES: ReadonlyArray<{ code: CrmAttemptOutcome; label: string }> = [
  { code: "CONNECTED_INTERESTED", label: "Nghe máy · Quan tâm" },
  { code: "CONNECTED_CALLBACK", label: "Nghe máy · Hẹn gọi lại" },
  { code: "NO_ANSWER", label: "Không nghe máy" },
  { code: "BUSY", label: "Máy bận" },
  { code: "UNREACHABLE", label: "Thuê bao" },
  { code: "WRONG_NUMBER", label: "Sai số" },
  { code: "CONNECTED_NOT_INTERESTED", label: "Không nhu cầu" },
  { code: "CONNECTED_DO_NOT_CONTACT", label: "Từ chối — Yêu cầu ngừng liên hệ" },
];

export function CrmQuickLogPopover({
  careCycleId,
  version,
  currentStage,
  availableTags,
  selectedTagIds,
  disabled,
  onSaved,
  triggerLabel = "+ Ghi nhanh",
}: {
  careCycleId: string;
  version: number;
  currentStage: CrmStage;
  availableTags: readonly CrmTagRef[];
  selectedTagIds: readonly string[];
  disabled?: boolean;
  onSaved: () => void;
  triggerLabel?: string;
}) {
  const notify = useNotify();
  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState<CrmAttemptChannel>("CALL");
  const [outcome, setOutcome] = useState<CrmAttemptOutcome>("CONNECTED_INTERESTED");
  const [nextDueInput, setNextDueInput] = useState<string>("");
  const [note, setNote] = useState<string>("");
  const [draftTagIds, setDraftTagIds] = useState<string[]>(() => [...selectedTagIds]);
  const [submitting, setSubmitting] = useState(false);

  const sortedTags = useMemo(() => {
    const suggested = availableTags.filter((t) => t.stage_hint === currentStage);
    const others = availableTags.filter((t) => t.stage_hint !== currentStage);
    return [...suggested, ...others].slice(0, 8);
  }, [availableTags, currentStage]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setDraftTagIds([...selectedTagIds]);
      setNextDueInput("");
      setNote("");
      setOutcome("CONNECTED_INTERESTED");
      setChannel("CALL");
    }
    setOpen(nextOpen);
  };

  const toggleDraftTag = (tagId: string) => {
    setDraftTagIds((prev) =>
      prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId],
    );
  };

  const applyNextPreset = (iso: string) => {
    setNextDueInput(toLocalDatetimeInputValue(new Date(iso)));
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    const nextActionDueAt = nextDueInput ? vnLocalDatetimeToIso(nextDueInput) : null;
    const isDnc = outcome === "CONNECTED_DO_NOT_CONTACT";
    const idemKey = newIdempotencyKey("qlog");
    const attemptBody = {
      expected_version: version,
      channel,
      direction: "OUTBOUND" as const,
      outcome_code: outcome,
      is_meaningful_two_way: CRM_MEANINGFUL_OUTCOMES.has(outcome),
      summary_note: note.trim() ? note.trim() : null,
      next_action_due_at: nextActionDueAt,
      mark_do_not_contact: isDnc,
      dnc_reason: isDnc ? note.trim() || "Khách yêu cầu ngừng liên hệ" : null,
      idempotency_key: idemKey,
    };

    const res = await crmJsonRequest<Record<string, unknown>>(
      `/api/crm/leads/${careCycleId}/attempts`,
      {
        method: "POST",
        body: attemptBody,
        idempotencyKey: idemKey,
      },
    );

    if (!res.ok) {
      setSubmitting(false);
      notify.error({ title: "Chưa lưu được nhật ký", description: res.message });
      if (res.code === "VERSION_CONFLICT") {
        onSaved();
      }
      return;
    }

    const tagsChanged =
      draftTagIds.length !== selectedTagIds.length ||
      draftTagIds.some((id) => !selectedTagIds.includes(id));

    if (tagsChanged) {
      const tagKey = newIdempotencyKey("qtag");
      const tagRes = await crmJsonRequest<Record<string, unknown>>("/api/crm/leads/tags", {
        method: "POST",
        body: {
          care_cycle_ids: [careCycleId],
          tag_ids: draftTagIds,
          mode: "SET",
          idempotency_key: tagKey,
        },
        idempotencyKey: tagKey,
      });
      if (!tagRes.ok) {
        notify.warning({
          title: "Đã lưu cuộc gọi, nhưng chưa cập nhật tag",
          description: tagRes.message,
        });
      }
    }

    setSubmitting(false);
    setOpen(false);
    notify.success({ title: "Đã ghi nhật ký chăm sóc" });
    onSaved();
  };

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <Popover.Trigger asChild>
        <Button
          type="button"
          variant="soft"
          size="sm"
          disabled={disabled}
          onClick={(e) => e.stopPropagation()}
        >
          <MessageSquarePlus className="h-3.5 w-3.5" />
          <span>{triggerLabel}</span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          data-ui-popover-motion="true"
          onClick={(e) => e.stopPropagation()}
          className={cn(styles.popoverSurface, "w-[min(24rem,calc(100vw-1.5rem))]")}
        >
          <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-border pb-2">
            <span className="text-xs font-semibold text-[var(--navy)]">
              Ghi nhanh tương tác
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-full p-1 text-muted hover:bg-surface-muted hover:text-foreground"
              aria-label="Đóng"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap gap-1.5">
              {(["CALL", "ZALO", "SMS"] as const).map((ch) => (
                <button
                  key={ch}
                  type="button"
                  onClick={() => setChannel(ch)}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                    channel === ch
                      ? "border-primary bg-primary text-on-primary"
                      : "border-border bg-surface text-foreground hover:bg-surface-hover",
                  )}
                >
                  {CRM_CHANNEL_LABELS[ch]}
                </button>
              ))}
            </div>

            <div>
              <p className="mb-1 text-[11px] font-medium text-muted">Kết quả</p>
              <div className="grid grid-cols-2 gap-1.5">
                {QUICK_OUTCOMES.map((item) => (
                  <button
                    key={item.code}
                    type="button"
                    onClick={() => setOutcome(item.code)}
                    className={cn(
                      "rounded-lg border px-2 py-1.5 text-left text-[11px] leading-tight transition-colors",
                      outcome === item.code
                        ? "border-primary bg-[var(--selected-bg)] font-semibold text-primary"
                        : "border-border bg-surface text-foreground hover:bg-surface-hover",
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {sortedTags.length > 0 ? (
              <div>
                <p className="mb-1 text-[11px] font-medium text-muted">Gắn nhanh tag</p>
                <div className="flex flex-wrap gap-1.5">
                  {sortedTags.map((tag) => {
                    const active = draftTagIds.includes(tag.tag_id);
                    return (
                      <button
                        key={tag.tag_id}
                        type="button"
                        onClick={() => toggleDraftTag(tag.tag_id)}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full border p-0.5 pr-1.5 transition-all",
                          active
                            ? "border-primary bg-[var(--selected-bg)] ring-1 ring-primary/30"
                            : "border-transparent opacity-75 hover:opacity-100",
                        )}
                      >
                        <CrmTagBadge tag={tag} compact />
                        {active ? <Check className="h-3 w-3 text-primary" /> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div>
              <p className="mb-1 flex items-center gap-1 text-[11px] font-medium text-muted">
                <Clock className="h-3 w-3" />
                <span>Hẹn gọi lại</span>
              </p>
              <div className="mb-1.5 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => applyNextPreset(presetIsoOffsetHours(2))}
                  className="rounded-full border border-border bg-surface-muted px-2 py-1 text-[11px] font-medium hover:border-primary hover:text-primary"
                >
                  +2 giờ
                </button>
                <button
                  type="button"
                  onClick={() => applyNextPreset(presetTodayAfternoonIso())}
                  className="rounded-full border border-border bg-surface-muted px-2 py-1 text-[11px] font-medium hover:border-primary hover:text-primary"
                >
                  Chiều nay 15:00
                </button>
                <button
                  type="button"
                  onClick={() => applyNextPreset(presetTomorrowMorningIso())}
                  className="rounded-full border border-border bg-surface-muted px-2 py-1 text-[11px] font-medium hover:border-primary hover:text-primary"
                >
                  Sáng mai 09:00
                </button>
              </div>
              <input
                type="datetime-local"
                value={nextDueInput}
                onChange={(e) => setNextDueInput(e.target.value)}
                className="w-full border px-2.5 py-1.5 text-xs"
                aria-label="Thời gian hẹn gọi lại"
              />
            </div>

            <div>
              <textarea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Ghi chú ngắn (tùy chọn)..."
                maxLength={500}
                className="w-full border px-2.5 py-1.5 text-xs"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setOpen(false)}
                disabled={submitting}
              >
                Hủy
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={submitting}
                onClick={handleSubmit}
              >
                Lưu ghi nhanh
              </Button>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
