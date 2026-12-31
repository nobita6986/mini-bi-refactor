import "server-only";

import type { WorkerPersonalEventType } from "./contract.ts";
import {
  dispatchPersonalPushTargets,
  type WorkerNotifDispatcherDependencies,
} from "./dispatcher.ts";
import { createWorkerNotificationsRepository } from "./repository.ts";

export type WorkerPushBridgeDependencies = WorkerNotifDispatcherDependencies;

export type PersonalTriggerOutcome = {
  created_count: number;
  attempted: number;
  sent: number;
  failed: number;
};

const EMPTY_OUTCOME: PersonalTriggerOutcome = {
  created_count: 0,
  attempted: 0,
  sent: 0,
  failed: 0,
};

function formatVndShort(raw: unknown): string | null {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  return `${Math.round(num).toLocaleString("vi-VN")} đ`;
}

async function createAndPushPersonalBatch(
  items: Array<{
    worker_account_id?: string | null;
    worker_id?: string | null;
    event_type: WorkerPersonalEventType;
    title: string;
    body: string;
    deep_link_path: string;
    metadata?: Record<string, unknown>;
    dedupe_key?: string | null;
  }>,
  dependencies: WorkerPushBridgeDependencies = {},
): Promise<PersonalTriggerOutcome> {
  if (items.length === 0) return EMPTY_OUTCOME;
  try {
    const repo = dependencies.repository ?? createWorkerNotificationsRepository();
    const created = await repo.createPersonalNotifications(items);
    if (!created.ok) return EMPTY_OUTCOME;
    if (created.data.targets.length === 0) {
      return { created_count: created.data.created_count, attempted: 0, sent: 0, failed: 0 };
    }
    const pushRes = await dispatchPersonalPushTargets(created.data.targets, {
      ...dependencies,
      repository: repo,
    });
    return {
      created_count: created.data.created_count,
      attempted: pushRes.attempted,
      sent: pushRes.sent,
      failed: pushRes.failed,
    };
  } catch {
    return EMPTY_OUTCOME;
  }
}

/**
 * Trigger #1: Workday check opened (#157) -> /worker/payroll?tab=check
 */
export async function notifyWorkdayCheckOpened(
  input: { batch_id: string },
  dependencies: WorkerPushBridgeDependencies = {},
): Promise<PersonalTriggerOutcome> {
  try {
    const repo = dependencies.repository ?? createWorkerNotificationsRepository();
    const resolved = await repo.resolveEventRecipients({
      event_kind: "WORKDAY_BATCH_PUBLISHED",
      ref_id: input.batch_id,
    });
    if (!resolved.ok || resolved.data.recipients.length === 0) return EMPTY_OUTCOME;

    const projectName = String(resolved.data.context.project_name ?? "").trim();
    const periodLabel = String(resolved.data.context.period_label ?? "").trim();
    const title = periodLabel
      ? `Mở xác nhận công kỳ ${periodLabel}`
      : "Mở cửa sổ xác nhận công mới";
    const body = projectName
      ? `Bảng công dự án ${projectName} đã mở. Vui lòng kiểm tra và xác nhận công đúng hạn.`
      : "Bảng công của bạn đã mở. Vui lòng kiểm tra và xác nhận công đúng hạn.";

    return await createAndPushPersonalBatch(
      resolved.data.recipients.map((r) => ({
        worker_account_id: r.worker_account_id ?? null,
        worker_id: r.worker_id ?? null,
        event_type: "WORKDAY_CHECK_OPENED",
        title,
        body,
        deep_link_path: "/worker/payroll?tab=check",
        metadata: { batch_id: input.batch_id, project_name: projectName, period_label: periodLabel },
        dedupe_key: `workday_check:${input.batch_id}`,
      })),
      { ...dependencies, repository: repo },
    );
  } catch {
    return EMPTY_OUTCOME;
  }
}

/**
 * Trigger #2: Payslip published (#158) -> /worker/payroll?tab=payslips
 */
export async function notifyPayslipPublished(
  input: { payslip_batch_id: string },
  dependencies: WorkerPushBridgeDependencies = {},
): Promise<PersonalTriggerOutcome> {
  try {
    const repo = dependencies.repository ?? createWorkerNotificationsRepository();
    const resolved = await repo.resolveEventRecipients({
      event_kind: "PAYSLIP_BATCH_PUBLISHED",
      ref_id: input.payslip_batch_id,
    });
    if (!resolved.ok || resolved.data.recipients.length === 0) return EMPTY_OUTCOME;

    const projectName = String(resolved.data.context.project_name ?? "").trim();
    const periodLabel = String(resolved.data.context.period_label ?? "").trim();
    const title = periodLabel
      ? `Phiếu lương kỳ ${periodLabel} đã phát hành`
      : "Phiếu lương của bạn đã sẵn sàng";
    const body = projectName
      ? `Phiếu lương dự án ${projectName} đã được công bố. Bấm để xem chi tiết thu nhập và xác nhận.`
      : "Phiếu lương mới của bạn đã được công bố. Bấm để xem chi tiết và xác nhận.";

    return await createAndPushPersonalBatch(
      resolved.data.recipients.map((r) => ({
        worker_account_id: r.worker_account_id ?? null,
        worker_id: r.worker_id ?? null,
        event_type: "PAYSLIP_PUBLISHED",
        title,
        body,
        deep_link_path: "/worker/payroll?tab=payslips",
        metadata: {
          payslip_batch_id: input.payslip_batch_id,
          project_name: projectName,
          period_label: periodLabel,
        },
        dedupe_key: `payslip_published:${input.payslip_batch_id}`,
      })),
      { ...dependencies, repository: repo },
    );
  } catch {
    return EMPTY_OUTCOME;
  }
}

/**
 * Trigger #3: Payslip marked PAID (#158) -> /worker/payroll?tab=payslips
 */
export async function notifyPayslipPaid(
  input: { payslip_batch_id: string },
  dependencies: WorkerPushBridgeDependencies = {},
): Promise<PersonalTriggerOutcome> {
  try {
    const repo = dependencies.repository ?? createWorkerNotificationsRepository();
    const resolved = await repo.resolveEventRecipients({
      event_kind: "PAYSLIP_BATCH_PAID",
      ref_id: input.payslip_batch_id,
    });
    if (!resolved.ok || resolved.data.recipients.length === 0) return EMPTY_OUTCOME;

    const projectName = String(resolved.data.context.project_name ?? "").trim();
    const periodLabel = String(resolved.data.context.period_label ?? "").trim();
    const title = periodLabel
      ? `Đã chi lương kỳ ${periodLabel}`
      : "Tiền lương của bạn đã được chi";
    const body = projectName
      ? `Đợt lương dự án ${projectName} đã được xác nhận chi tiền. Bấm xem chi tiết phiếu lương.`
      : "Đợt lương của bạn đã được xác nhận chi tiền. Bấm xem chi tiết phiếu lương.";

    return await createAndPushPersonalBatch(
      resolved.data.recipients.map((r) => ({
        worker_account_id: r.worker_account_id ?? null,
        worker_id: r.worker_id ?? null,
        event_type: "PAYSLIP_PAID",
        title,
        body,
        deep_link_path: "/worker/payroll?tab=payslips",
        metadata: {
          payslip_batch_id: input.payslip_batch_id,
          project_name: projectName,
          period_label: periodLabel,
        },
        dedupe_key: `payslip_paid:${input.payslip_batch_id}`,
      })),
      { ...dependencies, repository: repo },
    );
  } catch {
    return EMPTY_OUTCOME;
  }
}

/**
 * Trigger #4: Salary advance approved / disbursed (#156 optional bill — NEVER promise bill photo unless actually attached!)
 * Deep link -> /worker/salary-advances
 */
export async function notifySalaryAdvanceUpdate(
  input: {
    request_id: string;
    kind: "APPROVED" | "DISBURSED";
    has_bill?: boolean;
  },
  dependencies: WorkerPushBridgeDependencies = {},
): Promise<PersonalTriggerOutcome> {
  try {
    const repo = dependencies.repository ?? createWorkerNotificationsRepository();
    const resolved = await repo.resolveEventRecipients({
      event_kind: "SALARY_ADVANCE_EVENT",
      ref_id: input.request_id,
    });
    if (!resolved.ok || resolved.data.recipients.length === 0) return EMPTY_OUTCOME;

    const amountLabel = formatVndShort(resolved.data.context.requested_amount_vnd);
    const hasBill =
      input.has_bill !== undefined
        ? Boolean(input.has_bill)
        : Boolean(resolved.data.context.has_bill);

    const eventType: WorkerPersonalEventType =
      input.kind === "DISBURSED"
        ? "SALARY_ADVANCE_DISBURSED"
        : "SALARY_ADVANCE_APPROVED";

    const title =
      input.kind === "DISBURSED"
        ? amountLabel
          ? `Đã chi ứng lương ${amountLabel}`
          : "Yêu cầu ứng lương đã được chi tiền"
        : amountLabel
          ? `Đã duyệt ứng lương ${amountLabel}`
          : "Yêu cầu ứng lương đã được duyệt";

    // STRICT V2 RULE: NEVER mention/promise a bill photo unless hasBill === true!
    const body =
      input.kind === "DISBURSED"
        ? hasBill
          ? "Khoản ứng lương của bạn đã được chi tiền và đã kèm ảnh chứng từ. Bấm để xem chi tiết."
          : "Khoản ứng lương của bạn đã được xác nhận chi tiền. Bấm để xem lịch sử ứng lương."
        : "Yêu cầu ứng lương của bạn đã được duyệt và đang chờ chi tiền. Bấm để theo dõi.";

    return await createAndPushPersonalBatch(
      resolved.data.recipients.map((r) => ({
        worker_account_id: r.worker_account_id ?? null,
        worker_id: r.worker_id ?? null,
        event_type: eventType,
        title,
        body,
        deep_link_path: "/worker/salary-advances",
        metadata: {
          request_id: input.request_id,
          kind: input.kind,
          has_bill: hasBill,
        },
        dedupe_key: `salary_advance:${input.kind.toLowerCase()}:${input.request_id}`,
      })),
      { ...dependencies, repository: repo },
    );
  } catch {
    return EMPTY_OUTCOME;
  }
}

/**
 * Trigger #5a: Worker complaint reply / status update -> /worker/complaints/{id}
 */
export async function notifyWorkerComplaintReply(
  input: {
    complaint_id: string;
    kind: "MESSAGE" | "STATUS_UPDATED";
    dedupe_suffix?: string;
    status?: string;
  },
  dependencies: WorkerPushBridgeDependencies = {},
): Promise<PersonalTriggerOutcome> {
  try {
    const repo = dependencies.repository ?? createWorkerNotificationsRepository();
    const resolved = await repo.resolveEventRecipients({
      event_kind: "COMPLAINT_EVENT",
      ref_id: input.complaint_id,
    });
    if (!resolved.ok || resolved.data.recipients.length === 0) return EMPTY_OUTCOME;

    const code = String(resolved.data.context.complaint_code ?? "").trim();
    const status = String(input.status ?? resolved.data.context.status ?? "").trim();
    const title =
      input.kind === "MESSAGE"
        ? code
          ? `Phản hồi mới cho phiếu ${code}`
          : "Phản hồi mới cho kiến nghị của bạn"
        : code
          ? `Cập nhật xử lý phiếu ${code}`
          : "Cập nhật trạng thái kiến nghị - khiếu nại";
    const body =
      input.kind === "MESSAGE"
        ? "Bộ phận phụ trách vừa phản hồi kiến nghị của bạn. Bấm để xem chi tiết."
        : status === "RESOLVED"
          ? "Phiếu kiến nghị - khiếu nại của bạn đã có kết quả giải quyết. Bấm để xem."
          : "Trạng thái phiếu kiến nghị - khiếu nại của bạn vừa được cập nhật.";

    const normalizedId = input.complaint_id.trim().toLowerCase();
    return await createAndPushPersonalBatch(
      resolved.data.recipients.map((r) => ({
        worker_account_id: r.worker_account_id ?? null,
        worker_id: r.worker_id ?? null,
        event_type: "COMPLAINT_REPLY",
        title,
        body,
        deep_link_path: `/worker/complaints/${normalizedId}`,
        metadata: { complaint_id: normalizedId, complaint_code: code, kind: input.kind, status },
        dedupe_key: input.dedupe_suffix
          ? `complaint:${normalizedId}:${input.dedupe_suffix}`
          : null,
      })),
      { ...dependencies, repository: repo },
    );
  } catch {
    return EMPTY_OUTCOME;
  }
}

/**
 * Trigger #5b: Workday dispute reply / decision -> /worker/payroll?tab=check
 */
export async function notifyWorkdayDisputeReply(
  input: {
    request_id: string;
    kind: "COMMENT" | "DECISION";
    dedupe_suffix?: string;
  },
  dependencies: WorkerPushBridgeDependencies = {},
): Promise<PersonalTriggerOutcome> {
  try {
    const repo = dependencies.repository ?? createWorkerNotificationsRepository();
    const resolved = await repo.resolveEventRecipients({
      event_kind: "WORKDAY_DISPUTE_EVENT",
      ref_id: input.request_id,
    });
    if (!resolved.ok || resolved.data.recipients.length === 0) return EMPTY_OUTCOME;

    const code = String(resolved.data.context.request_code ?? "").trim();
    const title = code
      ? `Cập nhật khiếu nại công ${code}`
      : "Cập nhật xử lý khiếu nại công";
    const body =
      input.kind === "DECISION"
        ? "Phiếu khiếu nại sai công của bạn vừa được xử lý. Bấm để xem kết quả."
        : "Có phản hồi mới trên phiếu khiếu nại công của bạn. Bấm để xem chi tiết.";

    return await createAndPushPersonalBatch(
      resolved.data.recipients.map((r) => ({
        worker_account_id: r.worker_account_id ?? null,
        worker_id: r.worker_id ?? null,
        event_type: "WORKDAY_DISPUTE_REPLY",
        title,
        body,
        deep_link_path: "/worker/payroll?tab=check",
        metadata: { request_id: input.request_id, request_code: code, kind: input.kind },
        dedupe_key: input.dedupe_suffix
          ? `workday_dispute:${input.request_id}:${input.dedupe_suffix}`
          : null,
      })),
      { ...dependencies, repository: repo },
    );
  } catch {
    return EMPTY_OUTCOME;
  }
}

/**
 * Trigger #6: Worker referral milestone / reward -> /worker/referrals
 */
export async function notifyWorkerReferralMilestone(
  input: {
    ref_id: string;
    milestone: "RECEIVED" | "ENTERED_WORK" | "REWARD_ELIGIBLE";
  },
  dependencies: WorkerPushBridgeDependencies = {},
): Promise<PersonalTriggerOutcome> {
  try {
    const repo = dependencies.repository ?? createWorkerNotificationsRepository();
    const resolved = await repo.resolveEventRecipients({
      event_kind: "REFERRAL_EVENT",
      ref_id: input.ref_id,
    });
    if (!resolved.ok || resolved.data.recipients.length === 0) return EMPTY_OUTCOME;

    const candidateName = String(resolved.data.context.candidate_name ?? "").trim();
    const title =
      input.milestone === "REWARD_ELIGIBLE"
        ? "Đạt mốc thưởng giới thiệu bạn bè"
        : input.milestone === "ENTERED_WORK"
          ? "Người bạn giới thiệu đã vào làm"
          : "Đã ghi nhận lượt giới thiệu mới";
    const body =
      input.milestone === "REWARD_ELIGIBLE"
        ? candidateName
          ? `Lượt giới thiệu ${candidateName} đã đạt mốc thưởng. Bấm xem chi tiết chương trình giới thiệu.`
          : "Bạn có lượt giới thiệu đạt mốc thưởng mới. Bấm để xem chi tiết."
        : input.milestone === "ENTERED_WORK"
          ? candidateName
            ? `Ứng viên ${candidateName} bạn giới thiệu đã chính thức vào làm. Bấm theo dõi tiến độ thưởng.`
            : "Ứng viên bạn giới thiệu đã chính thức vào làm. Bấm theo dõi tiến độ thưởng."
          : candidateName
            ? `Hệ thống đã ghi nhận bạn giới thiệu ${candidateName}. Bấm để theo dõi trạng thái.`
            : "Hệ thống đã ghi nhận lượt giới thiệu mới của bạn.";

    return await createAndPushPersonalBatch(
      resolved.data.recipients.map((r) => ({
        worker_account_id: r.worker_account_id ?? null,
        worker_id: r.worker_id ?? null,
        event_type: "REFERRAL_MILESTONE",
        title,
        body,
        deep_link_path: "/worker/referrals",
        metadata: { ref_id: input.ref_id, milestone: input.milestone },
        dedupe_key: `referral:${input.milestone.toLowerCase()}:${input.ref_id}`,
      })),
      { ...dependencies, repository: repo },
    );
  } catch {
    return EMPTY_OUTCOME;
  }
}

/**
 * Trigger #7: Public job application received / interview update -> /worker/notifications or /viec-lam/{slug}
 */
export async function notifyJobApplicationUpdate(
  input: {
    application_id?: string | null;
    care_cycle_id?: string | null;
    kind: "RECEIVED" | "REVIEWED" | "INTERVIEW_SCHEDULED";
    slug?: string | null;
  },
  dependencies: WorkerPushBridgeDependencies = {},
): Promise<PersonalTriggerOutcome> {
  try {
    const repo = dependencies.repository ?? createWorkerNotificationsRepository();
    const isAppointment = input.kind === "INTERVIEW_SCHEDULED" && Boolean(input.care_cycle_id);
    const refId = isAppointment ? input.care_cycle_id! : input.application_id;
    if (!refId) return EMPTY_OUTCOME;

    const resolved = await repo.resolveEventRecipients({
      event_kind: isAppointment ? "CRM_APPOINTMENT_EVENT" : "APPLICATION_EVENT",
      ref_id: refId,
    });
    if (!resolved.ok || resolved.data.recipients.length === 0) return EMPTY_OUTCOME;

    const slug =
      (input.slug?.trim() || String(resolved.data.context.public_slug ?? "").trim()) || null;
    const customerOrProject = String(
      resolved.data.context.customer_name ?? resolved.data.context.project_name ?? "",
    ).trim();
    const deepLinkPath =
      slug && /^[a-z0-9][a-z0-9-]{0,119}$/.test(slug)
        ? `/viec-lam/${slug}`
        : "/worker/notifications";

    const title =
      input.kind === "INTERVIEW_SCHEDULED"
        ? "Bạn có lịch hẹn phỏng vấn mới"
        : input.kind === "REVIEWED"
          ? "Hồ sơ ứng tuyển đang được xử lý"
          : "Đã tiếp nhận đơn ứng tuyển";
    const body =
      input.kind === "INTERVIEW_SCHEDULED"
        ? customerOrProject
          ? `Tuyển dụng đã xếp lịch phỏng vấn vị trí tại ${customerOrProject}. Bấm để xem chi tiết.`
          : "Tuyển dụng đã xếp lịch phỏng vấn cho bạn. Bấm để xem chi tiết."
        : input.kind === "REVIEWED"
          ? customerOrProject
            ? `Đơn ứng tuyển tại ${customerOrProject} đã được bộ phận tuyển dụng tiếp nhận xem xét.`
            : "Đơn ứng tuyển của bạn đã được bộ phận tuyển dụng tiếp nhận xem xét."
          : customerOrProject
            ? `Đơn ứng tuyển tại ${customerOrProject} đã được ghi nhận thành công.`
            : "Đơn ứng tuyển của bạn đã được ghi nhận thành công.";

    return await createAndPushPersonalBatch(
      resolved.data.recipients.map((r) => ({
        worker_account_id: r.worker_account_id ?? null,
        worker_id: r.worker_id ?? null,
        event_type: "JOB_APPLICATION_UPDATE",
        title,
        body,
        deep_link_path: deepLinkPath,
        metadata: {
          application_id: input.application_id ?? null,
          care_cycle_id: input.care_cycle_id ?? null,
          kind: input.kind,
        },
        dedupe_key: `job_app:${input.kind.toLowerCase()}:${refId}`,
      })),
      { ...dependencies, repository: repo },
    );
  } catch {
    return EMPTY_OUTCOME;
  }
}

/**
 * Fail-open campaign attribution helper for POST /api/public/jobs/[slug]/apply
 */
export async function trackCampaignApplyFailOpen(
  input: { campaign_id: string | null | undefined; application_id: string },
  dependencies: Pick<WorkerPushBridgeDependencies, "repository"> = {},
): Promise<void> {
  if (!input.campaign_id) return;
  try {
    const repo = dependencies.repository ?? createWorkerNotificationsRepository();
    await repo.trackApply({
      campaign_id: input.campaign_id,
      application_id: input.application_id,
    });
  } catch {
    // fail-open
  }
}
