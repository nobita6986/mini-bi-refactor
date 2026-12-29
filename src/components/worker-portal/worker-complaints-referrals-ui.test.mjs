import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

function readRel(relPath) {
  return readFileSync(path.join(repoRoot, relPath), "utf8");
}

function resolveCandidatePath(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.tsx"),
  ];
  return (
    candidates.find((candidate) => {
      try {
        return existsSync(candidate) && statSync(candidate).isFile();
      } catch {
        return false;
      }
    }) ?? null
  );
}

const VIRTUAL_NEXT_LINK = pathToFileURL(path.join(repoRoot, "__v_wc_next_link__.mjs")).href;
const VIRTUAL_NEXT_IMAGE = pathToFileURL(path.join(repoRoot, "__v_wc_next_image__.mjs")).href;
const VIRTUAL_NEXT_NAV = pathToFileURL(path.join(repoRoot, "__v_wc_next_nav__.mjs")).href;
const VIRTUAL_RADIX = pathToFileURL(path.join(repoRoot, "__v_wc_radix__.mjs")).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/link") return { url: VIRTUAL_NEXT_LINK, shortCircuit: true };
    if (specifier === "next/image") return { url: VIRTUAL_NEXT_IMAGE, shortCircuit: true };
    if (specifier === "next/navigation") return { url: VIRTUAL_NEXT_NAV, shortCircuit: true };
    if (specifier === "radix-ui") return { url: VIRTUAL_RADIX, shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const target = resolveCandidatePath(path.join(repoRoot, "src", specifier.slice(2)));
      if (target) return { url: pathToFileURL(target).href, shortCircuit: true };
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:") &&
      !context.parentURL.includes("/node_modules/") &&
      !context.parentURL.includes("\\node_modules\\")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const target = resolveCandidatePath(path.resolve(parentDir, specifier));
      if (target) return { url: pathToFileURL(target).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === VIRTUAL_NEXT_LINK) {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          import { createElement } from "react";
          export default function Link({ href, children, prefetch: _p, ...props }) {
            return createElement("a", { href: typeof href === "string" ? href : String(href), ...props }, children);
          }
        `,
      };
    }
    if (url === VIRTUAL_NEXT_IMAGE) {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          import { createElement } from "react";
          export default function Image({ src, alt, unoptimized: _u, ...props }) {
            return createElement("img", { src: typeof src === "string" ? src : String(src), alt: alt ?? "", ...props });
          }
        `,
      };
    }
    if (url === VIRTUAL_NEXT_NAV) {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          export function usePathname() { return "/worker/complaints"; }
          export function useSearchParams() { return new URLSearchParams(); }
          export function useRouter() { return { push() {}, replace() {}, refresh() {}, back() {} }; }
        `,
      };
    }
    if (url === VIRTUAL_RADIX) {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          import { createElement, Fragment } from "react";
          const pass = ({ children }) => createElement(Fragment, null, children);
          export const Dialog = {
            Root: ({ open, children }) => (open ? createElement("div", { "data-mock-dialog": "open" }, children) : null),
            Trigger: pass,
            Portal: pass,
            Overlay: () => null,
            Content: ({ children, ...props }) => createElement("div", { role: "dialog", ...props }, children),
            Title: ({ children, ...props }) => createElement("h2", props, children),
            Description: ({ children, ...props }) => createElement("p", props, children),
            Close: pass,
          };
        `,
      };
    }
    if (url.endsWith(".css")) {
      return {
        format: "module",
        shortCircuit: true,
        source: "export default new Proxy({}, { get: (_, k) => String(k) });",
      };
    }
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      const sourceText = readFileSync(filePath, "utf8");
      const transpiled = ts.transpileModule(sourceText, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          jsx: ts.JsxEmit.ReactJSX,
          target: ts.ScriptTarget.ES2022,
        },
      });
      return {
        format: "module",
        shortCircuit: true,
        source: transpiled.outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const complaintModel = await import("@/lib/worker-complaints/ui-model");
const referralModel = await import("@/lib/worker-referrals/ui-model");
const referralSession = await import("@/lib/portal/referral-session");
const { WorkerComplaintsWorkspace } = await import(
  "@/components/worker-portal/worker-complaints-workspace"
);
const { WorkerReferralsWorkspace } = await import(
  "@/components/worker-portal/worker-referrals-workspace"
);
const { JobDetailModal } = await import("@/components/portal/job-detail-modal");
const { QuickApplyModal } = await import("@/components/portal/quick-apply-modal");
const { PublicWorkerNav, getPublicPortalAccountMenuLinks, getPublicPortalWorkLinks } =
  await import("@/components/worker-portal/public-worker-nav");
const { WorkerDisputesPanel, buildPayrollComplaintHref } = await import(
  "@/components/worker-portal/worker-disputes-panel"
);
const {
  WorkerWorkdayCheckPanel,
  formatWorkdayCheckCountdown,
  workdayCheckWindowBadgeMeta,
  workdayConfirmationBadgeMeta,
} = await import("@/components/worker-portal/worker-workday-check-panel");
const { WorkerPayrollTabs } = await import(
  "@/components/worker-portal/worker-payroll-tabs"
);
const {
  buildWorkerSalaryAdvancesHref,
  formatPayslipVnd,
  workerPayslipConfirmationBadgeMeta,
  workerPayslipPaymentBadgeMeta,
} = await import("@/components/worker-portal/worker-payslips-panel");

const SAMPLE_JOB = {
  id: "11111111-2222-4333-8444-555555555555",
  brief_id: "11111111-2222-4333-8444-555555555555",
  public_slug: "cong-nhan-chflex-11111111-2222-4333-8444-555555555555",
  version: 1,
  published_at: "2026-12-10T08:00:00.000Z",
  updated_at: "2026-12-10T08:00:00.000Z",
  location: {
    province_code: "VP",
    province_name: "Vĩnh Phúc",
    industrial_park_code: "VP_BA_THIEN_2",
    industrial_park_name: "KCN Bá Thiện 2",
  },
  general: {
    customer_name: "Cty TNHH CH FLEX VINA",
    investment_origin: "Hàn Quốc",
    manufacturing_industry: "Linh kiện điện tử",
    job_description: "Lắp ráp linh kiện điện tử trong phòng sạch",
    environment_types: ["CLEAN_ROOM"],
    work_postures: ["SITTING"],
    shift_pattern: "TWO_SHIFTS",
    shift_details: null,
    labor_types: [{ labor_type_key: "CHINH_THUC", display_name: "Chính thức" }],
    supply_schedule_text: null,
    expected_headcount: 50,
  },
  candidate: {
    age_min: 18,
    age_max: 40,
    gender_requirement: "ANY",
    gender_label: "Nam/Nữ",
    education_requirement: "SECONDARY",
    experience_required: false,
    experience_details: null,
    accept_former_customer_workers: true,
    entry_assessment_text: null,
    other_requirements_text: null,
  },
  compensation: {
    base_salary_vnd: "5500000",
    base_salary_conditions: null,
    attendance_bonus_vnd: "500000",
    attendance_bonus_conditions: null,
    living_allowance_vnd: "400000",
    living_allowance_conditions: null,
    seniority_allowance_vnd: null,
    seniority_allowance_conditions: null,
    eyesight_allowance_vnd: null,
    eyesight_allowance_conditions: null,
    other_allowance_text: null,
    average_income_min_vnd: "8000000",
    average_income_max_vnd: "11000000",
    salary_payment_schedule: "Ngày 10",
    salary_advance_available: true,
    salary_advance_amount_vnd: "2000000",
    salary_advance_schedule: null,
    weekly_salary_available: false,
    weekly_salary_payment_schedule: null,
    day_shift_8h_vnd: null,
    day_shift_11h_vnd: null,
    night_shift_8h_vnd: null,
    night_shift_11h_vnd: null,
    sunday_day_11h_vnd: null,
    sunday_night_11h_vnd: null,
    holiday_day_11h_vnd: null,
    holiday_night_11h_vnd: null,
    ppe_provided: true,
    ppe_details: null,
    other_benefits: null,
  },
  documents: {
    require_original_cccd_and_copy: true,
    require_certified_resume: false,
    require_health_certificate_within_6_months: false,
    require_photo_3x4: true,
    require_degree_or_certificate: false,
    require_social_insurance_book: false,
    require_other_documents: false,
    other_documents_text: null,
  },
};

const SAMPLE_COMPLAINTS_PAYLOAD = {
  worker_account_id: "10000000-0000-4000-8000-000000000001",
  total: 2,
  limit: 20,
  offset: 0,
  counts: { total: 2, open: 1, in_progress: 0, resolved: 1, rejected: 0 },
  items: [
    {
      complaint_id: "20000000-0000-4000-8000-000000000001",
      complaint_code: "KN-202612-0001",
      category: "PROJECT_MANAGER",
      is_confidential_to_pm: true,
      routing_tier: "HR_BOD_ONLY",
      title: "Phản ánh cách điều phối ca làm việc",
      status: "OPEN",
      entry_id: "30000000-0000-4000-8000-000000000001",
      project_id: "chflex",
      project_name: "Cty TNHH CH FLEX VINA",
      photo_count: 2,
      message_count: 1,
      resolution_summary: null,
      version: 1,
      created_at: "2026-12-16T05:30:00.000Z",
      updated_at: "2026-12-16T05:30:00.000Z",
      resolved_at: null,
    },
    {
      complaint_id: "20000000-0000-4000-8000-000000000002",
      complaint_code: "KN-202612-0002",
      category: "ATTENDANCE",
      is_confidential_to_pm: false,
      routing_tier: "PROJECT_AND_HR",
      title: "Thiếu 1 công ca đêm ngày 10/12",
      status: "RESOLVED",
      entry_id: "30000000-0000-4000-8000-000000000001",
      project_id: "chflex",
      project_name: "Cty TNHH CH FLEX VINA",
      photo_count: 0,
      message_count: 2,
      resolution_summary: "Đã bổ sung 1 công ca đêm vào bảng công kỳ 12/2026.",
      version: 2,
      created_at: "2026-12-12T05:30:00.000Z",
      updated_at: "2026-12-13T09:00:00.000Z",
      resolved_at: "2026-12-13T09:00:00.000Z",
    },
  ],
  episodes: [
    {
      entry_id: "30000000-0000-4000-8000-000000000001",
      employee_code: "HRP-001",
      project_id: "chflex",
      project_name: "Cty TNHH CH FLEX VINA",
      first_work_date: "2026-12-01",
      employment_status: "WORKING",
    },
  ],
};

describe("Worker Complaints UI model & WorkerComplaintsWorkspace SSR", () => {
  it("enforces 4 active categories, deterministic confidentiality, max 10 photos, single content box, and safe SSR photo compression fallback", async () => {
    assert.deepEqual(
      complaintModel.WORKER_COMPLAINT_CATEGORY_OPTIONS.map((o) => o.value),
      ["ATTENDANCE", "PAYROLL_ADVANCE", "PROJECT_MANAGER", "WORKPLACE_ENVIRONMENT"],
    );
    // Legacy OTHER still decodes safely on read
    assert.equal(complaintModel.getComplaintCategoryLabel("OTHER"), "Khác");

    assert.equal(complaintModel.isConfidentialLockedByCategory("PROJECT_MANAGER"), true);
    assert.equal(complaintModel.isConfidentialLockedByCategory("ATTENDANCE"), false);
    assert.equal(complaintModel.resolveEffectiveConfidentiality("PROJECT_MANAGER", false), true);
    assert.equal(complaintModel.resolveEffectiveConfidentiality("ATTENDANCE", false), false);
    assert.equal(complaintModel.resolveEffectiveConfidentiality("ATTENDANCE", true), false);

    assert.equal(
      complaintModel.validateComplaintPhotoCandidate({ type: "image/jpeg", size: 512_000 }, 9),
      null,
    );
    assert.match(
      complaintModel.validateComplaintPhotoCandidate({ type: "image/jpeg", size: 512_000 }, 10) ?? "",
      /tối đa 10 ảnh/i,
    );
    assert.match(
      complaintModel.validateComplaintPhotoCandidate({ type: "application/pdf", size: 1000 }, 0) ?? "",
      /JPG, PNG hoặc WebP/i,
    );
    assert.match(
      complaintModel.validateComplaintPhotoCandidate({ type: "image/png", size: 11 * 1024 * 1024 }, 0) ?? "",
      /10 MB/i,
    );

    assert.equal(
      complaintModel.validateWorkerComplaintDraft({
        description: "Nội dung khiếu nại đủ dài trên 10 ký tự.",
        photoCount: 10,
      }),
      null,
    );
    assert.match(
      complaintModel.validateWorkerComplaintDraft({ description: "Ngắn", photoCount: 0 }) ?? "",
      /10 đến 4\.000 ký tự/i,
    );

    // Non-browser fallback returns original file safely
    const mockFile = new File([new Uint8Array([1, 2, 3])], "camera.jpg", { type: "image/jpeg" });
    const compressedFallback = await complaintModel.compressComplaintPhotoForUpload(mockFile);
    assert.equal(compressedFallback, mockFile);

    assert.equal(complaintModel.isComplaintClosedStatus("OPEN"), false);
    assert.equal(complaintModel.isComplaintClosedStatus("IN_PROGRESS"), false);
    assert.equal(complaintModel.isComplaintClosedStatus("RESOLVED"), true);
    assert.equal(complaintModel.isComplaintClosedStatus("REJECTED"), true);

    const fp1 = complaintModel.computeComplaintFormFingerprint({
      category: "ATTENDANCE",
      entryId: "",
      description: "Thiếu 1 ngày công ca đêm ngày 10/12",
      photoSignatures: [],
    });
    const fp2 = complaintModel.computeComplaintFormFingerprint({
      category: "PROJECT_MANAGER",
      entryId: "",
      description: "Thiếu 1 ngày công ca đêm ngày 10/12",
      photoSignatures: [],
    });
    assert.notEqual(fp1, fp2);
  });

  it("renders single plain header, 4 visual 2x2 category radio cards, single content textarea, max 10 photos, empty quick-pick cards, and static PM note only for PROJECT_MANAGER", () => {
    const pmHtml = renderToStaticMarkup(
      createElement(WorkerComplaintsWorkspace, {
        initialState: { kind: "loaded", payload: SAMPLE_COMPLAINTS_PAYLOAD },
        initialCreateOpen: true,
        initialCategory: "PROJECT_MANAGER",
      }),
    );

    assert.match(pmHtml, /Khiếu nại của tôi/);
    assert.match(pmHtml, /Tất cả/);
    assert.match(pmHtml, /Mới gửi/);
    assert.match(pmHtml, /Đang xử lý/);
    assert.match(pmHtml, /Đã xong/);
    assert.match(pmHtml, /Từ chối/);
    assert.match(pmHtml, /KN-202612-0001/);
    assert.match(pmHtml, /KN-202612-0002/);
    assert.match(pmHtml, /Gửi riêng cấp trên/);
    assert.doesNotMatch(pmHtml, /Bảo mật HR\/BoD|Bảo mật theo tuyến xử lý|QLDA/);
    assert.match(pmHtml, /2 ảnh/);
    assert.match(pmHtml, /1 tin nhắn/);
    assert.match(pmHtml, /Cty TNHH CH FLEX VINA \(HRP-001/);
    // 4 visual 2x2 radio cards, no OTHER option, no title input, no confidential toggle checkbox
    assert.match(pmHtml, /worker-complaint-category-cards/);
    assert.match(pmHtml, /type="radio"[^>]*name="category"[^>]*value="ATTENDANCE"/);
    assert.match(pmHtml, /type="radio"[^>]*name="category"[^>]*value="PAYROLL_ADVANCE"/);
    assert.match(pmHtml, /type="radio"[^>]*name="category"[^>]*value="WORKPLACE_ENVIRONMENT"/);
    assert.match(pmHtml, /type="radio"[^>]*name="category"[^>]*value="PROJECT_MANAGER"/);
    assert.doesNotMatch(pmHtml, /value="OTHER"/);
    assert.doesNotMatch(pmHtml, /<input[^>]*name="title"/);
    assert.doesNotMatch(pmHtml, /<input[^>]*name="is_confidential_to_pm"/);
    // Plain copy + single content box + 10 photo copy + static read-only PM note + Gửi ngay CTA
    assert.match(pmHtml, /Bạn cần hỗ trợ việc gì\?/);
    assert.match(pmHtml, /Kể ngắn gọn việc bạn gặp phải/);
    assert.match(pmHtml, /tối đa 10 ảnh/);
    assert.match(pmHtml, /Gửi ngay/);
    assert.match(pmHtml, /worker-complaint-pm-confidential-note/);
    assert.match(pmHtml, /Phiếu này chỉ gửi riêng cho cấp trên, Quản lý dự án sẽ không xem được\./);

    // Non-PM category omits PM static note and still has no confidential toggle
    const attHtml = renderToStaticMarkup(
      createElement(WorkerComplaintsWorkspace, {
        initialState: { kind: "loaded", payload: SAMPLE_COMPLAINTS_PAYLOAD },
        initialCreateOpen: true,
        initialCategory: "ATTENDANCE",
      }),
    );
    assert.doesNotMatch(attHtml, /worker-complaint-pm-confidential-note/);
    assert.doesNotMatch(attHtml, /name="is_confidential_to_pm"/);

    // Empty state shows warm prompt + 4 quick-pick category buttons
    const emptyHtml = renderToStaticMarkup(
      createElement(WorkerComplaintsWorkspace, {
        initialState: {
          kind: "loaded",
          payload: {
            ...SAMPLE_COMPLAINTS_PAYLOAD,
            total: 0,
            counts: { total: 0, open: 0, in_progress: 0, resolved: 0, rejected: 0 },
            items: [],
          },
        },
      }),
    );
    assert.match(emptyHtml, /Bạn chưa gửi khiếu nại nào/);
    assert.match(emptyHtml, /worker-complaint-quick-pick-ATTENDANCE/);
    assert.match(emptyHtml, /worker-complaint-quick-pick-PAYROLL_ADVANCE/);
    assert.match(emptyHtml, /worker-complaint-quick-pick-WORKPLACE_ENVIRONMENT/);
    assert.match(emptyHtml, /worker-complaint-quick-pick-PROJECT_MANAGER/);
  });

  it("parses /worker/complaints deep-link params safely (ignores OTHER/invalid) and links /worker/payroll cleanly to unified complaints", () => {
    const validEntryId = "30000000-0000-4000-8000-000000000001";
    assert.deepEqual(
      complaintModel.parseWorkerComplaintsDeepLink({
        compose: "1",
        category: "PAYROLL_ADVANCE",
        entry_id: validEntryId.toUpperCase(),
      }),
      {
        compose: true,
        category: "PAYROLL_ADVANCE",
        entryId: validEntryId,
      },
    );
    assert.deepEqual(
      complaintModel.parseWorkerComplaintsDeepLink({
        compose: "1",
        category: "OTHER",
        entry_id: "not-a-uuid",
      }),
      {
        compose: true,
        category: null,
        entryId: null,
      },
    );
    assert.deepEqual(complaintModel.parseWorkerComplaintsDeepLink({}), {
      compose: false,
      category: null,
      entryId: null,
    });

    // SSR deep-link pre-fill selects PAYROLL_ADVANCE radio and matching verified episode
    const prefilledHtml = renderToStaticMarkup(
      createElement(WorkerComplaintsWorkspace, {
        initialState: { kind: "loaded", payload: SAMPLE_COMPLAINTS_PAYLOAD },
        initialCreateOpen: true,
        initialCategory: "PAYROLL_ADVANCE",
        initialEntryId: validEntryId,
      }),
    );
    const payrollRadioTag =
      prefilledHtml.match(/<input\b[^>]*value="PAYROLL_ADVANCE"[^>]*>/)?.[0] ?? "";
    assert.match(payrollRadioTag, /\bchecked(?:="")?(?:\s|\/?>)/);
    const matchedEpisodeOption =
      prefilledHtml.match(new RegExp(`<option\\b[^>]*value="${validEntryId}"[^>]*>`))?.[0] ?? "";
    assert.match(matchedEpisodeOption, /\bselected(?:="")?(?:\s|>)/);

    // Unknown entry_id is ignored safely
    const unknownEntryHtml = renderToStaticMarkup(
      createElement(WorkerComplaintsWorkspace, {
        initialState: { kind: "loaded", payload: SAMPLE_COMPLAINTS_PAYLOAD },
        initialCreateOpen: true,
        initialCategory: "PAYROLL_ADVANCE",
        initialEntryId: "99999999-0000-4000-8000-000000000099",
      }),
    );
    const unmatchedEpisodeOption =
      unknownEntryHtml.match(new RegExp(`<option\\b[^>]*value="${validEntryId}"[^>]*>`))?.[0] ?? "";
    assert.doesNotMatch(unmatchedEpisodeOption, /\bselected(?:="")?(?:\s|>)/);

    // Payroll helper & WorkerDisputesPanel(mode="payroll") remove duplicate dispute form/history & link to /worker/complaints
    assert.equal(
      buildPayrollComplaintHref(),
      "/worker/complaints?compose=1&category=PAYROLL_ADVANCE",
    );
    assert.equal(
      buildPayrollComplaintHref(validEntryId),
      `/worker/complaints?compose=1&category=PAYROLL_ADVANCE&entry_id=${validEntryId}`,
    );

    const payrollSingleEpHtml = renderToStaticMarkup(
      createElement(WorkerDisputesPanel, {
        mode: "payroll",
        initialData: {
          worker: {
            worker_account_id: "wa-1",
            worker_id: "w-1",
            worker_code: "NLD-001",
            display_name: "Nguyễn Văn A",
          },
          periods: [
            { period_id: "p-1", period_code: "2026-12", label: "Tháng 12/2026", status: "OPEN" },
          ],
          episodes: [
            {
              entry_id: validEntryId,
              employee_code: "HRP-001",
              project_id: "chflex",
              project_name: "Cty TNHH CH FLEX VINA",
              assignment_kind: "PRIMARY",
              first_work_date: "2026-12-01",
              verified_payroll_rows: [
                {
                  row_id: "r-1",
                  period_code: "2026-12",
                  period_label: "Tháng 12/2026",
                  hc_workdays: 24,
                  cn_workdays: 2,
                  holiday_workdays: 0,
                  total_workdays: 26,
                  total_hours: 208,
                  match_tier: "AUTO_DETERMINISTIC",
                },
              ],
            },
          ],
          disputes: [
            {
              request_id: "d-old",
              request_code: "DX-OLD-001",
              status: "IN_PROGRESS",
              project_id: "chflex",
              reason_text: "Khiếu nại cũ không hiển thị trên payroll",
              created_at: "2026-12-15T05:00:00.000Z",
            },
          ],
        },
      }),
    );
    assert.match(payrollSingleEpHtml, /Bảng lương của tôi/);
    assert.match(payrollSingleEpHtml, /Tháng 12\/2026/);
    assert.match(payrollSingleEpHtml, /Báo sai công \/ lương/);
    assert.match(
      payrollSingleEpHtml,
      new RegExp(`href="/worker/complaints\\?compose=1&amp;category=PAYROLL_ADVANCE&amp;entry_id=${validEntryId}"`),
    );
    assert.doesNotMatch(payrollSingleEpHtml, /Khiếu nại công \/ lương|Lịch sử khiếu nại|DX-OLD-001|worker-dispute-submit-btn/);

    // Multi-episode payroll renders general button + per-episode quick links
    const ep2Id = "30000000-0000-4000-8000-000000000002";
    const payrollMultiEpHtml = renderToStaticMarkup(
      createElement(WorkerDisputesPanel, {
        mode: "payroll",
        initialData: {
          worker: {
            worker_account_id: "wa-1",
            worker_id: "w-1",
            worker_code: "NLD-001",
            display_name: "Nguyễn Văn A",
          },
          periods: [],
          episodes: [
            {
              entry_id: validEntryId,
              employee_code: "HRP-001",
              project_id: "chflex",
              project_name: "Cty TNHH CH FLEX VINA",
              assignment_kind: "PRIMARY",
              first_work_date: "2026-12-01",
              verified_payroll_rows: [],
            },
            {
              entry_id: ep2Id,
              employee_code: "HRP-002",
              project_id: "ja",
              project_name: "JA Solar",
              assignment_kind: "PRIMARY",
              first_work_date: "2026-11-01",
              verified_payroll_rows: [],
            },
          ],
          disputes: [],
        },
      }),
    );
    assert.match(payrollMultiEpHtml, /Chưa có bảng lương nào/);
    assert.match(
      payrollMultiEpHtml,
      /href="\/worker\/complaints\?compose=1&amp;category=PAYROLL_ADVANCE"/,
    );
    assert.match(payrollMultiEpHtml, new RegExp(`entry_id=${validEntryId}`));
    assert.match(payrollMultiEpHtml, new RegExp(`entry_id=${ep2Id}`));

    const payrollPageSrc = readRel("src/app/worker/payroll/page.tsx");
    assert.match(payrollPageSrc, /hideHeader/);
    const complaintsPageSrc = readRel("src/app/worker/complaints/page.tsx");
    assert.match(complaintsPageSrc, /parseWorkerComplaintsDeepLink/);
  });

  it("renders detail gallery & PUBLIC messages, disables reply when RESOLVED, and enables reply when OPEN", () => {
    const openDetail = {
      ...SAMPLE_COMPLAINTS_PAYLOAD.items[0],
      description: "Chi tiết phản ánh điều phối ca làm việc.",
      photos: [
        {
          photo_id: "40000000-0000-4000-8000-000000000001",
          sort_order: 1,
          mime_type: "image/webp",
          size_bytes: 12000,
          url: "/api/worker/complaints/20000000-0000-4000-8000-000000000001/photos/40000000-0000-4000-8000-000000000001",
          created_at: "2026-12-16T05:30:00.000Z",
        },
      ],
      messages: [
        {
          message_id: "50000000-0000-4000-8000-000000000001",
          sender_kind: "STAFF",
          sender_display_label: "Nhân sự / Ban Quản trị",
          visibility: "PUBLIC",
          body: "HR đã tiếp nhận phản ánh bảo mật của bạn.",
          created_at: "2026-12-16T06:00:00.000Z",
        },
      ],
    };

    const openHtml = renderToStaticMarkup(
      createElement(WorkerComplaintsWorkspace, {
        initialState: { kind: "loaded", payload: SAMPLE_COMPLAINTS_PAYLOAD },
        initialDetail: openDetail,
      }),
    );
    assert.match(openHtml, /\/api\/worker\/complaints\/20000000-0000-4000-8000-000000000001\/photos\/40000000-0000-4000-8000-000000000001/);
    assert.match(openHtml, /Nhân sự \/ Ban Quản trị/);
    assert.match(openHtml, /worker-complaint-reply-submit/);
    assert.doesNotMatch(openHtml, /worker-complaint-reply-closed/);

    const resolvedHtml = renderToStaticMarkup(
      createElement(WorkerComplaintsWorkspace, {
        initialState: { kind: "loaded", payload: SAMPLE_COMPLAINTS_PAYLOAD },
        initialDetail: {
          ...openDetail,
          complaint_id: "20000000-0000-4000-8000-000000000002",
          status: "RESOLVED",
          resolution_summary: "Đã giải quyết xong.",
        },
      }),
    );
    assert.match(resolvedHtml, /worker-complaint-reply-closed/);
    assert.match(resolvedHtml, /Đã giải quyết xong\./);
    assert.doesNotMatch(resolvedHtml, /worker-complaint-reply-submit/);
  });

  it("renders V2 transparency routing card (QLDA phones vs HR/BoD hotline 0366 060 116), staff message call links, and BoD Appeal safeguard UI", () => {
    const normalClosedHtml = renderToStaticMarkup(
      createElement(WorkerComplaintsWorkspace, {
        initialState: { kind: "loaded", payload: SAMPLE_COMPLAINTS_PAYLOAD },
        initialDetail: {
          ...SAMPLE_COMPLAINTS_PAYLOAD.items[1],
          description: "Thiếu 1 công ca đêm ngày 10/12.",
          hotline_phone: "0366 060 116",
          hotline_tel: "0366060116",
          recipients_summary: "Quản lý dự án & Phòng Nhân sự / Ban Điều hành",
          project_managers: [
            { display_name: "Nguyễn Quản Lý", role_label: "Quản lý dự án", phone: "0911222333" },
          ],
          assigned_handler: {
            display_name: "Nguyễn Quản Lý",
            role_label: "Quản lý dự án",
            phone: "0911222333",
          },
          resolved_by_handler: {
            display_name: "Nguyễn Quản Lý",
            role_label: "Quản lý dự án",
            phone: "0911222333",
          },
          can_appeal: true,
          appeal_count: 0,
          appealed_at: null,
          appeal_reason: null,
          photos: [],
          messages: [
            {
              message_id: "50000000-0000-4000-8000-000000000091",
              sender_kind: "STAFF",
              sender_display_label: "Nguyễn Quản Lý · Quản lý dự án",
              sender_role_label: "Quản lý dự án",
              sender_phone: "0911222333",
              visibility: "PUBLIC",
              body: "Anh đã kiểm tra bảng công cho em rồi nhé.",
              created_at: "2026-12-13T08:00:00.000Z",
            },
          ],
        },
      }),
    );

    assert.match(normalClosedHtml, /worker-complaint-routing-card/);
    assert.match(normalClosedHtml, /Nơi tiếp nhận &amp; Người xử lý/);
    assert.match(normalClosedHtml, /tel:0366060116/);
    assert.match(normalClosedHtml, /0366 060 116/);
    assert.match(normalClosedHtml, /Nguyễn Quản Lý/);
    assert.match(normalClosedHtml, /tel:0911222333/);
    assert.match(normalClosedHtml, /worker-complaint-appeal-box/);
    assert.match(normalClosedHtml, /Chưa thỏa đáng — Gửi lên Ban Giám đốc xem xét/);
    assert.match(
      normalClosedHtml,
      /Mỗi khiếu nại chỉ được gửi Ban Giám đốc xem xét 1 lần, kết luận của Ban Giám đốc là kết luận cuối cùng\./,
    );

    const appealedFinalHtml = renderToStaticMarkup(
      createElement(WorkerComplaintsWorkspace, {
        initialState: { kind: "loaded", payload: SAMPLE_COMPLAINTS_PAYLOAD },
        initialDetail: {
          ...SAMPLE_COMPLAINTS_PAYLOAD.items[1],
          routing_tier: "HR_BOD_ONLY",
          is_confidential_to_pm: true,
          description: "Thiếu 1 công ca đêm ngày 10/12.",
          hotline_phone: "0366 060 116",
          hotline_tel: "0366060116",
          recipients_summary: "Ban Điều hành & Phòng Nhân sự (Kháng cáo bảo mật, QLDA không xem được)",
          project_managers: [],
          assigned_handler: {
            display_name: "Phạm Thành Luân",
            role_label: "Nhân sự / Ban Điều hành",
            phone: "0366 060 116",
          },
          resolved_by_handler: {
            display_name: "Phạm Thành Luân",
            role_label: "Nhân sự / Ban Điều hành",
            phone: "0366 060 116",
          },
          can_appeal: false,
          appeal_count: 1,
          appealed_at: "2026-12-14T08:00:00.000Z",
          appeal_reason: "Chưa nhận đủ tiền công tăng ca.",
          photos: [],
          messages: [],
        },
      }),
    );

    assert.match(appealedFinalHtml, /Đã chuyển lên Ban Giám đốc \(ẩn với QLDA\)/);
    assert.doesNotMatch(appealedFinalHtml, /worker-complaint-project-managers/);
    assert.doesNotMatch(appealedFinalHtml, /worker-complaint-appeal-box/);
    assert.match(appealedFinalHtml, /worker-complaint-appeal-final/);
    assert.match(appealedFinalHtml, /Đã được Ban Điều hành xem xét và chốt kết quả/);
    assert.match(appealedFinalHtml, /Phạm Thành Luân/);
  });
});

describe("Worker Referrals UI model & WorkerReferralsWorkspace SSR", () => {
  it("builds referral URLs and maps self-referral (422) & duplicate (409) errors clearly in Vietnamese", () => {
    assert.equal(
      referralModel.buildWorkerReferralShareUrl("https://hrpartner.vn/", "gt-7k9m2p4q"),
      "https://hrpartner.vn/viec-lam?ref=GT-7K9M2P4Q",
    );
    assert.equal(
      referralModel.buildWorkerReferralShareUrl(
        "https://x-ai.click",
        "GT-7K9M2P4Q",
        "tuyen-cong-nhan-chflex-11111111-2222-4333-8444-555555555555",
      ),
      "https://x-ai.click/viec-lam/tuyen-cong-nhan-chflex-11111111-2222-4333-8444-555555555555?ref=GT-7K9M2P4Q",
    );
    assert.match(
      referralModel.mapWorkerReferralSubmitError(422, "WORKER_REFERRAL_SELF_FORBIDDEN"),
      /tự giới thiệu/i,
    );
    assert.match(
      referralModel.mapWorkerReferralSubmitError(409, "WORKER_REFERRAL_DUPLICATE_ACTIVE"),
      /30 ngày/i,
    );
  });

  it("renders personal GT-* code card, progress counters, active_jobs selector, and masked-phone friend list", () => {
    const html = renderToStaticMarkup(
      createElement(WorkerReferralsWorkspace, {
        initialState: {
          kind: "loaded",
          payload: {
            worker_account_id: "10000000-0000-4000-8000-000000000001",
            referral_code: "GT-7K9M2P4Q",
            share_base_url: "https://hrpartner.vn",
            counts: { total: 2, submitted: 1, contacting: 1, hired: 0, not_eligible: 0 },
            total: 2,
            limit: 30,
            offset: 0,
            items: [
              {
                referral_id: "60000000-0000-4000-8000-000000000001",
                source_mode: "DIRECT_FORM",
                candidate_name: "Trần Văn Bình",
                candidate_phone_masked: "09****1234",
                brief_id: SAMPLE_JOB.brief_id,
                job_title: "Công nhân CH FLEX",
                project_id: "chflex",
                project_name: "Cty TNHH CH FLEX VINA",
                progress_status: "CONTACTING",
                note: "Đi làm tuần sau",
                created_at: "2026-12-16T05:30:00.000Z",
                updated_at: "2026-12-16T06:00:00.000Z",
              },
              {
                referral_id: "60000000-0000-4000-8000-000000000002",
                source_mode: "REFERRAL_LINK",
                candidate_name: "Lê Thị Mai",
                candidate_phone_masked: "03****5678",
                brief_id: null,
                job_title: null,
                project_id: null,
                project_name: null,
                progress_status: "HIRED",
                note: null,
                created_at: "2026-12-15T05:30:00.000Z",
                updated_at: "2026-12-16T05:30:00.000Z",
              },
            ],
            active_jobs: [
              {
                brief_id: SAMPLE_JOB.brief_id,
                public_slug: SAMPLE_JOB.public_slug,
                job_title: "Tuyển công nhân lắp ráp CH FLEX",
                project_id: "chflex",
                project_name: "Cty TNHH CH FLEX VINA",
              },
            ],
          },
        },
      }),
    );

    assert.match(html, /Giới thiệu bạn bè/);
    assert.match(html, /GT-7K9M2P4Q/);
    assert.match(html, /https:\/\/hrpartner\.vn\/viec-lam\?ref=GT-7K9M2P4Q/);
    assert.match(html, /Sao chép mã/);
    assert.match(html, /Chia sẻ link cho bạn/);
    assert.match(html, /Trần Văn Bình/);
    assert.match(html, /09\*\*\*\*1234/);
    assert.match(html, /Gửi trực tiếp/);
    assert.match(html, /Qua link/);
    assert.match(html, /Đã gửi/);
    assert.match(html, /Đã liên hệ/);
    assert.match(html, /Đã đi làm/);
    assert.match(html, /Chưa phù hợp/);
    assert.match(html, /Tuyển công nhân lắp ráp CH FLEX — Cty TNHH CH FLEX VINA/);
  });
});

describe("Public Job ?ref= capture, QuickApply ref_code pass-through & Worker Share button", () => {
  it("captures and persists valid ?ref= codes safely in sessionStorage (fail-open when storage throws)", () => {
    const store = new Map();
    const mockStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };
    assert.equal(
      referralSession.captureReferralCodeFromSearch("?province_code=VP&ref=gt-7k9m2p4q", mockStorage),
      "GT-7K9M2P4Q",
    );
    assert.equal(referralSession.readStoredReferralCode(mockStorage), "GT-7K9M2P4Q");
    // Subsequent page without ?ref= still recalls stored code
    assert.equal(referralSession.captureReferralCodeFromSearch("", mockStorage), "GT-7K9M2P4Q");
    // Invalid code does not overwrite stored code
    assert.equal(referralSession.captureReferralCodeFromSearch("?ref=INVALID", mockStorage), "GT-7K9M2P4Q");

    // Private browsing / throwing storage fails open cleanly
    const throwingStorage = {
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("QuotaExceededError");
      },
    };
    assert.equal(
      referralSession.captureReferralCodeFromSearch("?ref=GT-7K9M2P4Q", throwingStorage),
      "GT-7K9M2P4Q",
    );
    assert.equal(referralSession.readStoredReferralCode(throwingStorage), null);
  });

  it("shows subtle referral badge in QuickApplyModal when refCode active and shows worker share button only for active workers on JobDetailModal", () => {
    const applyWithRefHtml = renderToStaticMarkup(
      createElement(QuickApplyModal, {
        job: SAMPLE_JOB,
        onClose: () => {},
        refCode: "GT-7K9M2P4Q",
      }),
    );
    assert.match(applyWithRefHtml, /data-testid="quick-apply-ref-badge"/);
    assert.match(applyWithRefHtml, /Đang ứng tuyển qua mã giới thiệu/);
    assert.match(applyWithRefHtml, /GT-7K9M2P4Q/);

    const applyWithoutRefHtml = renderToStaticMarkup(
      createElement(QuickApplyModal, {
        job: SAMPLE_JOB,
        onClose: () => {},
        refCode: null,
      }),
    );
    assert.doesNotMatch(applyWithoutRefHtml, /quick-apply-ref-badge/);

    const quickApplySrc = readRel("src/components/portal/quick-apply-modal.tsx");
    assert.match(quickApplySrc, /ref_code:\s*effectiveRefCode/);

    const detailWorkerHtml = renderToStaticMarkup(
      createElement(JobDetailModal, {
        job: SAMPLE_JOB,
        mode: "full",
        onApply: () => {},
        workerReferralContext: {
          referralCode: "GT-7K9M2P4Q",
          shareBaseUrl: "https://x-ai.click",
        },
      }),
    );
    assert.match(detailWorkerHtml, /data-testid="modal-share-referral-btn"/);
    assert.match(detailWorkerHtml, /Giới thiệu bạn bè/);
    assert.match(
      detailWorkerHtml,
      /data-referral-url="https:\/\/x-ai\.click\/viec-lam\/cong-nhan-chflex-11111111-2222-4333-8444-555555555555\?ref=GT-7K9M2P4Q"/,
    );

    const detailGuestHtml = renderToStaticMarkup(
      createElement(JobDetailModal, {
        job: SAMPLE_JOB,
        mode: "full",
        onApply: () => {},
        workerReferralContext: null,
      }),
    );
    assert.doesNotMatch(detailGuestHtml, /modal-share-referral-btn/);
    assert.doesNotMatch(detailGuestHtml, /role="alert"/);
  });

  it("exposes compact single-row Worker Portal nav labels (Việc làm..Khiếu nại) & preserves worker-portal route hygiene", () => {
    const navHtml = renderToStaticMarkup(
      createElement(PublicWorkerNav, {
        worker: { displayName: "Nguyễn Văn A" },
        attendanceEnabled: false,
      }),
    );
    assert.match(navHtml, /flex-nowrap items-center justify-between/);
    assert.match(navHtml, /href="\/worker\/referrals"[\s\S]*?Giới thiệu/);
    assert.match(navHtml, /href="\/worker\/complaints"[\s\S]*?Khiếu nại/);

    const accountLinks = getPublicPortalAccountMenuLinks({
      worker: { displayName: "Nguyễn Văn A" },
    }).map((item) => item.href);
    assert.ok(accountLinks.includes("/worker/referrals"));
    assert.ok(accountLinks.includes("/worker/complaints"));

    const workLinks = getPublicPortalWorkLinks({
      worker: { displayName: "Nguyễn Văn A" },
      showWorkMenu: true,
    }).map((item) => item.href);
    assert.ok(workLinks.includes("/worker/referrals"));
    assert.ok(workLinks.includes("/worker/complaints"));

    for (const rel of [
      "src/app/worker/complaints/page.tsx",
      "src/app/worker/referrals/page.tsx",
    ]) {
      const src = readRel(rel);
      assert.match(src, /decideWorkerPortalPageAccess/);
      assert.match(src, /resolvePortalAccessDeniedProps/);
      assert.match(src, /TemporaryUnavailable backHref="\/worker\/profile"/);
      assert.match(src, /hideHeader/);
      assert.doesNotMatch(src, /Bảo mật theo tuyến xử lý/);
      assert.doesNotMatch(src, /localStorage|sessionStorage/);
    }
    for (const rel of [
      "src/components/worker-portal/worker-complaints-workspace.tsx",
      "src/components/worker-portal/worker-referrals-workspace.tsx",
      "src/components/worker-portal/worker-workday-check-panel.tsx",
      "src/components/worker-portal/worker-payslips-panel.tsx",
      "src/components/worker-portal/worker-payroll-tabs.tsx",
    ]) {
      const src = readRel(rel);
      assert.doesNotMatch(src, /localStorage|sessionStorage/);
      assert.doesNotMatch(src, /\b\d{12}\b/);
    }
  });
});

describe("WorkerWorkdayCheckPanel (/worker/payroll check-window & confirm UI)", () => {
  it("formats countdowns and status badges accurately across OPEN, EXPIRED, FINALIZED, and confirmation states", () => {
    const baseNow = Date.parse("2027-01-01T08:00:00.000Z");
    assert.deepEqual(
      formatWorkdayCheckCountdown("2027-01-03T12:00:00.000Z", baseNow),
      { expired: false, label: "Còn 2 ngày 4 giờ" },
    );
    assert.deepEqual(
      formatWorkdayCheckCountdown("2027-01-01T10:30:00.000Z", baseNow),
      { expired: false, label: "Còn 2 giờ 30 phút" },
    );
    assert.deepEqual(
      formatWorkdayCheckCountdown("2026-12-31T23:00:00.000Z", baseNow),
      { expired: true, label: "Đã hết thời gian check công" },
    );

    assert.equal(workdayCheckWindowBadgeMeta("OPEN").tone, "warning");
    assert.equal(workdayCheckWindowBadgeMeta("FINALIZED").tone, "success");
    assert.equal(workdayConfirmationBadgeMeta("CONFIRMED_BY_WORKER").tone, "success");
    assert.equal(workdayConfirmationBadgeMeta("DISPUTED").tone, "danger");
    assert.equal(workdayConfirmationBadgeMeta(null).label, "Chờ bạn xác nhận");
  });

  it("renders check-window countdown, Xác nhận công đúng, Báo sai công, confirmed/disputed badges, and wires /worker/payroll/page.tsx", () => {
    const nowMs = Date.parse("2027-01-01T08:00:00.000Z");
    const html = renderToStaticMarkup(
      createElement(WorkerWorkdayCheckPanel, {
        initialNowMs: nowMs,
        initialData: {
          worker: {
            worker_account_id: "wa-1",
            worker_id: "w-1",
            worker_code: "NLD-001",
            display_name: "Nguyễn Văn A",
          },
          periods: [
            {
              period_id: "p-1",
              period_code: "2026-12",
              label: "Tháng 12/2026",
              status: "OPEN",
            },
          ],
          items: [
            {
              row_id: "r-open",
              batch_id: "b-1",
              period_id: "p-1",
              period_code: "2026-12",
              period_label: "Tháng 12/2026",
              project_id: "chflex",
              project_name: "Cty TNHH CH FLEX VINA",
              entry_id: "30000000-0000-4000-8000-000000000001",
              employee_code: "NV-001",
              total_workdays: 26,
              hc_workdays: 24,
              cn_workdays: 2,
              holiday_workdays: 0,
              prev_month_workdays: 0,
              total_hours: 208,
              match_tier: "AUTO_DETERMINISTIC",
              published_at: "2026-12-31T08:00:00.000Z",
              check_opened_at: "2026-12-31T08:00:00.000Z",
              check_deadline_at: "2027-01-03T12:00:00.000Z",
              workday_finalized_at: null,
              check_window_days: 3,
              check_window_status: "OPEN",
              confirmation_state: null,
              confirmed_at: null,
              worker_note: null,
              dispute_request_id: null,
              dispute_request_code: null,
              dispute_status: null,
              can_confirm: true,
              can_dispute: true,
            },
            {
              row_id: "r-disputed",
              batch_id: "b-2",
              period_id: "p-1",
              period_code: "2026-12",
              period_label: "Tháng 12/2026",
              project_id: "ja",
              project_name: "JA Solar",
              entry_id: "30000000-0000-4000-8000-000000000002",
              employee_code: "NV-002",
              total_workdays: 22,
              hc_workdays: 20,
              cn_workdays: 2,
              holiday_workdays: 0,
              prev_month_workdays: 0,
              total_hours: 176,
              match_tier: "CONFIRMED_MANUAL",
              published_at: "2026-12-31T08:00:00.000Z",
              check_opened_at: "2026-12-31T08:00:00.000Z",
              check_deadline_at: "2027-01-03T12:00:00.000Z",
              workday_finalized_at: null,
              check_window_days: 3,
              check_window_status: "OPEN",
              confirmation_state: "DISPUTED",
              confirmed_at: null,
              worker_note: null,
              dispute_request_id: "d-1",
              dispute_request_code: "DX-2026-101",
              dispute_status: "IN_PROGRESS",
              can_confirm: false,
              can_dispute: false,
            },
          ],
        },
      }),
    );

    assert.match(html, /data-testid="worker-workday-check-panel"/);
    assert.match(html, /Đang mở check công/);
    assert.match(html, /Còn 2 ngày 4 giờ/);
    assert.match(html, /Chờ bạn xác nhận/);
    assert.match(html, /data-testid="worker-workday-confirm-btn-r-open"/);
    assert.match(html, /Xác nhận công đúng/);
    assert.match(html, /data-testid="worker-workday-dispute-btn-r-open"/);
    assert.match(html, /Báo sai công/);
    assert.match(html, /Đang khiếu nại công/);
    assert.match(html, /DX-2026-101/);
    assert.doesNotMatch(html, /worker-workday-confirm-btn-r-disputed/);

    const panelSrc = readRel("src/components/worker-portal/worker-workday-check-panel.tsx");
    assert.match(panelSrc, /\/api\/worker\/workday-check\/confirm/);
    assert.match(panelSrc, /\/api\/worker\/disputes/);

    const pageSrc = readRel("src/app/worker/payroll/page.tsx");
    assert.match(pageSrc, /WorkerPayrollTabs/);
    assert.match(pageSrc, /hideHeader/);
  });

  it("renders WorkerPayrollTabs with Check công & Phiếu lương sub-tabs, Net Pay, Advance Deduction link, Confirm & Dispute CTAs", () => {
    assert.equal(formatPayslipVnd("8500000"), "8.500.000\u00A0₫");
    assert.equal(workerPayslipPaymentBadgeMeta("PAID").tone, "success");
    assert.equal(workerPayslipPaymentBadgeMeta("UNPAID").tone, "warning");
    assert.equal(workerPayslipConfirmationBadgeMeta("CONFIRMED_BY_WORKER").tone, "success");
    assert.equal(workerPayslipConfirmationBadgeMeta("DISPUTED").tone, "danger");
    assert.equal(
      buildWorkerSalaryAdvancesHref("2026-12"),
      "/worker/salary-advances?month=2026-12",
    );

    const html = renderToStaticMarkup(
      createElement(WorkerPayrollTabs, {
        initialSubTab: "payslips",
        initialPayslipData: {
          worker: {
            worker_account_id: "wa-1",
            worker_id: "w-1",
            worker_code: "NLD-001",
            display_name: "Nguyễn Văn A",
          },
          periods: [
            {
              period_id: "p-1",
              period_code: "2026-12",
              label: "Tháng 12/2026",
              status: "OPEN",
            },
          ],
          items: [
            {
              payslip_row_id: "pr-1",
              payslip_batch_id: "pb-1",
              period_id: "p-1",
              period_code: "2026-12",
              period_label: "Tháng 12/2026",
              project_id: "chflex",
              project_name: "Cty TNHH CH FLEX VINA",
              entry_id: "30000000-0000-4000-8000-000000000001",
              employee_code: "NV-001",
              total_workdays: 26,
              base_salary_vnd: "7000000",
              overtime_salary_vnd: "2000000",
              allowance_bonus_vnd: "1000000",
              gross_income_vnd: "10000000",
              advance_deduction_vnd: "1500000",
              system_advance_deduction_vnd: "1500000",
              other_deduction_vnd: "0",
              net_pay_vnd: "8500000",
              payment_status: "PAID",
              published_at: "2027-01-05T08:00:00.000Z",
              paid_at: "2027-01-10T09:00:00.000Z",
              confirmation_state: null,
              confirmed_at: null,
              worker_note: null,
              dispute_request_id: null,
              dispute_request_code: null,
              dispute_status: null,
              can_confirm: true,
              can_dispute: true,
            },
          ],
        },
      }),
    );

    assert.match(html, /data-testid="worker-payroll-subtab-check"/);
    assert.match(html, /data-testid="worker-payroll-subtab-payslips"/);
    assert.match(html, /Check công/);
    assert.match(html, /Phiếu lương/);
    assert.match(html, /data-testid="worker-payslips-panel"/);
    assert.match(html, /8\.500\.000/);
    assert.match(html, /Tổng thu nhập/);
    assert.match(html, /Phụ cấp \/ Thưởng/);
    assert.match(html, /Đã trừ ứng lương/);
    assert.match(html, /href="\/worker\/salary-advances\?month=2026-12"/);
    assert.match(html, /Đã thanh toán/);
    assert.match(html, /data-testid="worker-payslip-confirm-btn-pr-1"/);
    assert.match(html, /Xác nhận phiếu lương/);
    assert.match(html, /data-testid="worker-payslip-dispute-btn-pr-1"/);
    assert.match(html, /Báo sai lương/);

    const payslipsSrc = readRel("src/components/worker-portal/worker-payslips-panel.tsx");
    assert.match(payslipsSrc, /\/api\/worker\/payslips/);
    assert.match(payslipsSrc, /\/confirm/);
  });
});
