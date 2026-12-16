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

const VIRTUAL_NEXT_LINK = pathToFileURL(path.join(repoRoot, "__v_bi_wc_next_link__.mjs")).href;
const VIRTUAL_NEXT_NAV = pathToFileURL(path.join(repoRoot, "__v_bi_wc_next_nav__.mjs")).href;
const VIRTUAL_RADIX = pathToFileURL(path.join(repoRoot, "__v_bi_wc_radix__.mjs")).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/link") return { url: VIRTUAL_NEXT_LINK, shortCircuit: true };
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
          export default function Link({ href, children, ...props }) {
            return createElement("a", { href: typeof href === "string" ? href : String(href), ...props }, children);
          }
        `,
      };
    }
    if (url === VIRTUAL_NEXT_NAV) {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          export function usePathname() { return "/worker-complaints"; }
          export function useSearchParams() { return new URLSearchParams(); }
          export function useRouter() { return { push() {}, replace() {}, refresh() {} }; }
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

const { InternalWorkerComplaintsWorkspace } = await import(
  "@/components/worker-complaints/internal-worker-complaints-workspace"
);
const { InternalWorkerReferralsWorkspace } = await import(
  "@/components/worker-referrals/internal-worker-referrals-workspace"
);
const {
  workerComplaintsNavPredicate,
  workerReferralsNavPredicate,
} = await import("@/lib/navigation/registry-capability");
const { buildInternalCrmLeadHref } = await import("@/lib/worker-referrals/ui-model");
const {
  computeBiComplaintEscalateFingerprint,
  computeBiComplaintUpdateFingerprint,
  resolveMemoizedIdempotencyKey,
} = await import("@/lib/worker-complaints/ui-model");

const HR_ACCESS = {
  can_view: true,
  can_manage: true,
  can_view_hr_bod_only: true,
  can_escalate_to_hr_bod: true,
  managed_project_ids: [],
};

const PM_ACCESS = {
  can_view: true,
  can_manage: true,
  can_view_hr_bod_only: false,
  can_escalate_to_hr_bod: false,
  managed_project_ids: ["chflex"],
};

const SAMPLE_BI_COMPLAINT_ITEM = {
  complaint_id: "20000000-0000-4000-8000-000000000010",
  complaint_code: "KN-202612-0010",
  category: "ATTENDANCE",
  is_confidential_to_pm: false,
  routing_tier: "PROJECT_AND_HR",
  title: "Thiếu 1 ngày công tăng ca",
  status: "IN_PROGRESS",
  entry_id: "30000000-0000-4000-8000-000000000001",
  project_id: "chflex",
  project_name: "Cty TNHH CH FLEX VINA",
  photo_count: 1,
  message_count: 1,
  internal_message_count: 1,
  resolution_summary: null,
  version: 2,
  created_at: "2026-12-16T05:30:00.000Z",
  updated_at: "2026-12-16T06:00:00.000Z",
  resolved_at: null,
  worker_account_id: "10000000-0000-4000-8000-000000000001",
  worker_id: "10000000-0000-4000-8000-000000000099",
  worker_display_name: "Nguyễn Văn An",
  worker_code: "NLD-001",
  cccd_masked: "********0123",
  assigned_app_user_id: null,
};

const SAMPLE_BI_DETAIL = {
  ...SAMPLE_BI_COMPLAINT_ITEM,
  description: "Em đi làm tăng ca ngày 10/12 nhưng trên bảng công chưa ghi nhận.",
  resolved_by_app_user_id: null,
  escalated_at: null,
  can_escalate_to_hr_bod: true,
  can_update_status: true,
  photos: [
    {
      photo_id: "40000000-0000-4000-8000-000000000011",
      sort_order: 1,
      mime_type: "image/webp",
      size_bytes: 24500,
      url: "/api/worker-complaints/20000000-0000-4000-8000-000000000010/photos/40000000-0000-4000-8000-000000000011",
      created_at: "2026-12-16T05:30:00.000Z",
    },
  ],
  messages: [
    {
      message_id: "50000000-0000-4000-8000-000000000011",
      sender_kind: "WORKER",
      sender_display_label: "Nguyễn Văn An",
      sender_app_user_id: null,
      visibility: "PUBLIC",
      body: "Nhờ anh chị kiểm tra lại giúp em ạ.",
      created_at: "2026-12-16T05:35:00.000Z",
    },
    {
      message_id: "50000000-0000-4000-8000-000000000012",
      sender_kind: "STAFF",
      sender_display_label: "Nhân sự / Ban Quản trị",
      sender_app_user_id: "70000000-0000-4000-8000-000000000001",
      visibility: "INTERNAL_ONLY",
      body: "Ghi chú nội bộ: đã đối chiếu file máy chấm công ca đêm.",
      created_at: "2026-12-16T06:00:00.000Z",
    },
  ],
};

describe("Internal BI Worker Complaints Workspace SSR & RBAC visibility", () => {
  it("hides HR_BOD_ONLY filter and Escalate button for PM scope", () => {
    const pmHtml = renderToStaticMarkup(
      createElement(InternalWorkerComplaintsWorkspace, {
        initialAccess: PM_ACCESS,
        initialData: {
          total: 1,
          limit: 20,
          offset: 0,
          counts: { total: 1, open: 0, in_progress: 1, resolved: 0, rejected: 0 },
          items: [SAMPLE_BI_COMPLAINT_ITEM],
          access: PM_ACCESS,
        },
        initialDetail: {
          ...SAMPLE_BI_DETAIL,
          can_escalate_to_hr_bod: false,
        },
      }),
    );

    assert.match(pmHtml, /Phạm vi QLDA \(1 dự án · Ẩn hồ sơ HR\/BoD\)/);
    assert.doesNotMatch(pmHtml, /bi-complaints-routing-filter/);
    assert.doesNotMatch(pmHtml, /value="HR_BOD_ONLY"/);
    assert.doesNotMatch(pmHtml, /bi-complaint-escalate-btn/);
    assert.match(pmHtml, /KN-202612-0010/);
    assert.match(pmHtml, /Nguyễn Văn An/);
    assert.match(pmHtml, /\*\*\*\*\*\*\*\*0123/);
  });

  it("shows HR_BOD_ONLY filter, Escalate gate, evidence photos, and PUBLIC + INTERNAL_ONLY messaging for HR/BoD", () => {
    const hrHtml = renderToStaticMarkup(
      createElement(InternalWorkerComplaintsWorkspace, {
        initialAccess: HR_ACCESS,
        initialData: {
          total: 1,
          limit: 20,
          offset: 0,
          counts: { total: 1, open: 0, in_progress: 1, resolved: 0, rejected: 0 },
          items: [SAMPLE_BI_COMPLAINT_ITEM],
          access: HR_ACCESS,
        },
        initialDetail: SAMPLE_BI_DETAIL,
      }),
    );

    assert.match(hrHtml, /Toàn công ty \(gồm Bảo mật HR\/BoD\)/);
    assert.match(hrHtml, /bi-complaints-routing-filter/);
    assert.match(hrHtml, /value="HR_BOD_ONLY"/);
    assert.doesNotMatch(hrHtml, /<option[^>]*value="OTHER"/);
    assert.match(hrHtml, /Thiếu 1 ngày công tăng ca/);
    assert.match(hrHtml, /bi-complaint-escalate-btn/);
    assert.match(hrHtml, /Chuyển cấp bảo mật HR\/BoD/);
    assert.match(hrHtml, /\/api\/worker-complaints\/20000000-0000-4000-8000-000000000010\/photos\/40000000-0000-4000-8000-000000000011/);
    assert.match(hrHtml, /bi-msg-tab-PUBLIC/);
    assert.match(hrHtml, /bi-msg-tab-INTERNAL_ONLY/);
    assert.match(hrHtml, /Ghi chú nội bộ \(ẩn với NLĐ\)/);
    assert.match(hrHtml, /Công khai với NLĐ/);
    assert.match(hrHtml, /bi-complaint-save-status-btn/);

    // Already HR_BOD_ONLY -> Escalate button hidden
    const alreadyConfidentialHtml = renderToStaticMarkup(
      createElement(InternalWorkerComplaintsWorkspace, {
        initialAccess: HR_ACCESS,
        initialData: {
          total: 1,
          limit: 20,
          offset: 0,
          counts: { total: 1, open: 0, in_progress: 1, resolved: 0, rejected: 0 },
          items: [
            {
              ...SAMPLE_BI_COMPLAINT_ITEM,
              category: "PROJECT_MANAGER",
              is_confidential_to_pm: true,
              routing_tier: "HR_BOD_ONLY",
            },
          ],
          access: HR_ACCESS,
        },
        initialDetail: {
          ...SAMPLE_BI_DETAIL,
          category: "PROJECT_MANAGER",
          is_confidential_to_pm: true,
          routing_tier: "HR_BOD_ONLY",
        },
      }),
    );
    assert.doesNotMatch(alreadyConfidentialHtml, /bi-complaint-escalate-btn/);
  });

  it("renders V2 governance controls & Analytics tab ONLY for HR/BoD and hides quality verdict + Analytics tab from PM", () => {
    const pmHtml = renderToStaticMarkup(
      createElement(InternalWorkerComplaintsWorkspace, {
        initialAccess: PM_ACCESS,
        initialTab: "analytics",
        initialData: {
          total: 1,
          limit: 20,
          offset: 0,
          counts: { total: 1, open: 1, in_progress: 0, resolved: 0, rejected: 0, unassigned: 1, appealed: 0 },
          items: [
            {
              ...SAMPLE_BI_COMPLAINT_ITEM,
              status: "OPEN",
              assigned_handler_name: null,
              project_manager_names: ["Nguyễn Quản Lý"],
            },
          ],
          access: PM_ACCESS,
        },
        initialDetail: {
          ...SAMPLE_BI_DETAIL,
          can_escalate_to_hr_bod: false,
          can_claim: true,
          can_reassign: false,
          can_set_quality_verdict: false,
        },
      }),
    );

    // PM MUST NOT see Analytics tab, quality filter, appealed filter, reassign select, or quality verdict panel
    assert.doesNotMatch(pmHtml, /bi-complaints-tab-analytics/);
    assert.doesNotMatch(pmHtml, /bi-complaints-analytics-panel/);
    assert.doesNotMatch(pmHtml, /bi-complaints-quality-filter/);
    assert.doesNotMatch(pmHtml, /bi-complaints-appealed-filter/);
    assert.doesNotMatch(pmHtml, /bi-complaint-assign-select/);
    assert.doesNotMatch(pmHtml, /bi-complaint-quality-verdict-section/);
    // PM DOES see 1-click claim & Phụ trách / QLDA column with Chưa ai nhận
    assert.match(pmHtml, /bi-complaint-claim-btn/);
    assert.match(pmHtml, /Chưa ai nhận/);
    assert.match(pmHtml, /QLDA: Nguyễn Quản Lý/);

    // HR/BoD sees Tab 1 governance controls (appeal banner, quality verdict, target PM, reassign)
    const hrTab1Html = renderToStaticMarkup(
      createElement(InternalWorkerComplaintsWorkspace, {
        initialAccess: HR_ACCESS,
        initialData: {
          total: 1,
          limit: 20,
          offset: 0,
          counts: { total: 1, open: 0, in_progress: 1, resolved: 0, rejected: 0, unassigned: 0, appealed: 1 },
          items: [
            {
              ...SAMPLE_BI_COMPLAINT_ITEM,
              assigned_handler_name: "Phạm Thành Luân",
              appeal_count: 1,
              appealed_at: "2026-12-16T07:00:00.000Z",
              quality_verdict: "VALID",
            },
          ],
          assignable_staff: [
            {
              app_user_id: "70000000-0000-4000-8000-000000000001",
              display_name: "Phạm Thành Luân",
              role_label: "Nhân sự / Ban Điều hành",
              is_hr_bod: true,
              managed_project_ids: [],
            },
          ],
          access: HR_ACCESS,
        },
        initialDetail: {
          ...SAMPLE_BI_DETAIL,
          appeal_count: 1,
          appealed_at: "2026-12-16T07:00:00.000Z",
          appeal_reason: "Chưa nhận đủ tiền tăng ca theo thỏa thuận.",
          quality_verdict: "VALID",
          can_claim: true,
          can_reassign: true,
          can_set_quality_verdict: true,
        },
      }),
    );

    assert.match(hrTab1Html, /bi-complaints-tab-analytics/);
    assert.match(hrTab1Html, /bi-complaints-quality-filter/);
    assert.match(hrTab1Html, /bi-complaints-appealed-filter/);
    assert.match(hrTab1Html, /bi-complaints-project-filter/);
    assert.match(hrTab1Html, /bi-complaints-assignee-filter/);
    assert.match(hrTab1Html, /role="combobox"/);
    assert.doesNotMatch(hrTab1Html, /Vận hành NLĐ/);
    assert.doesNotMatch(hrTab1Html, /Tiếp nhận, xử lý và phản hồi khiếu nại từ Người lao động/);
    assert.match(hrTab1Html, /NLĐ kháng cáo BĐH/);
    assert.match(hrTab1Html, /bi-complaint-appeal-banner/);
    assert.match(hrTab1Html, /bi-complaint-assign-select/);
    assert.match(hrTab1Html, /bi-complaint-quality-verdict-section/);
    assert.match(hrTab1Html, /bi-complaint-target-pm-select/);
    assert.match(hrTab1Html, /Phản ánh đúng/);

    // Closed complaint with same assignee & resolver shows "Người chốt" cleanly without contradictory "Đang xử lý"
    const closedRowHtml = renderToStaticMarkup(
      createElement(InternalWorkerComplaintsWorkspace, {
        initialAccess: HR_ACCESS,
        initialProjects: [
          { project_id: "hyundai", display_name: "CÔNG TY TNHH HYUNDAI HT GLOBAL" },
        ],
        initialData: {
          total: 1,
          limit: 20,
          offset: 0,
          counts: { total: 1, open: 0, in_progress: 0, resolved: 1, rejected: 0 },
          items: [
            {
              ...SAMPLE_BI_COMPLAINT_ITEM,
              status: "RESOLVED",
              assigned_handler_name: "Phạm Thành Luân",
              resolved_by_name: "Phạm Thành Luân",
              project_manager_names: ["Nguyễn Quang Huy"],
            },
          ],
          access: HR_ACCESS,
        },
      }),
    );
    assert.match(closedRowHtml, /Người chốt: Phạm Thành Luân/);
    assert.doesNotMatch(closedRowHtml, /Đang xử lý: Phạm Thành Luân/);
    assert.match(closedRowHtml, /QLDA: Nguyễn Quang Huy/);

    // HR/BoD Tab 2 Analytics renders Executive KPIs, Project Matrix, PM Scorecard & Worker Quality
    const hrAnalyticsHtml = renderToStaticMarkup(
      createElement(InternalWorkerComplaintsWorkspace, {
        initialAccess: HR_ACCESS,
        initialTab: "analytics",
        initialData: {
          total: 1,
          limit: 20,
          offset: 0,
          counts: { total: 1, open: 0, in_progress: 1, resolved: 0, rejected: 0 },
          items: [],
          access: HR_ACCESS,
        },
        initialAnalytics: {
          range: { from_date: "2026-12-01", to_date: "2026-12-16" },
          summary: {
            total: 10,
            open: 2,
            in_progress: 3,
            resolved: 4,
            rejected: 1,
            hr_bod_only: 4,
            appealed: 2,
            unassigned: 1,
            verdict_valid: 3,
            verdict_partially_valid: 1,
            verdict_unfounded: 1,
            verdict_spam_duplicate: 0,
            verdict_unrated: 5,
            valid_rate_pct: 60.0,
            unfounded_or_spam_rate_pct: 20.0,
            avg_resolution_hours: 6.5,
          },
          project_matrix: [
            {
              project_id: "chflex",
              project_name: "Cty TNHH CH FLEX VINA",
              total: 6,
              open: 1,
              in_progress: 2,
              resolved: 3,
              rejected: 0,
              attendance: 3,
              payroll_advance: 1,
              workplace_environment: 1,
              project_manager: 1,
              other: 0,
              appealed: 1,
              verdict_valid: 2,
              verdict_partially_valid: 1,
              verdict_unfounded: 0,
              verdict_spam_duplicate: 0,
              verdict_unrated: 3,
              valid_rate_pct: 66.7,
            },
          ],
          pm_scorecard: [
            {
              pm_app_user_id: "70000000-0000-4000-8000-000000000099",
              pm_display_name: "Nguyễn Quản Lý",
              pm_phone: "0911222333",
              managed_project_ids: ["chflex"],
              managed_project_names: ["Cty TNHH CH FLEX VINA"],
              direct_pm_complaints: 1,
              total_project_complaints: 6,
              appealed_complaints: 1,
              verdict_valid: 2,
              verdict_partially_valid: 1,
              verdict_unfounded: 0,
              verdict_spam_duplicate: 0,
              handled_count: 4,
              avg_resolution_hours: 5.2,
            },
          ],
          worker_quality: [
            {
              worker_account_id: "10000000-0000-4000-8000-000000000001",
              worker_id: "10000000-0000-4000-8000-000000000099",
              worker_display_name: "Nguyễn Văn An",
              worker_code: "NLD-001",
              cccd_masked: "********0123",
              total: 3,
              appealed: 1,
              verdict_valid: 0,
              verdict_partially_valid: 0,
              verdict_unfounded: 1,
              verdict_spam_duplicate: 2,
              verdict_unrated: 0,
              valid_rate_pct: 0,
              unfounded_or_spam_rate_pct: 100,
              last_complaint_at: "2026-12-16T05:30:00.000Z",
            },
          ],
          assignable_staff: [],
        },
      }),
    );

    assert.match(hrAnalyticsHtml, /bi-complaints-analytics-panel/);
    assert.match(hrAnalyticsHtml, /bi-analytics-kpi-grid/);
    assert.match(hrAnalyticsHtml, /bi-analytics-project-matrix/);
    assert.match(hrAnalyticsHtml, /bi-analytics-project-jump-chflex/);
    assert.match(hrAnalyticsHtml, /bi-analytics-pm-scorecard/);
    assert.match(hrAnalyticsHtml, /bi-analytics-worker-quality/);
    assert.match(hrAnalyticsHtml, /Cảnh báo Sai\/Spam/);
    assert.match(hrAnalyticsHtml, /60,0%/);
    assert.match(hrAnalyticsHtml, /6,5 giờ/);
  });
});

describe("Internal BI Worker Referrals Workspace SSR, CRM deep links & Nav Predicates", () => {
  it("renders referrer info, masked candidate phone, source/progress badges, and CRM Lead links", () => {
    assert.equal(
      buildInternalCrmLeadHref({
        crm_care_cycle_id: "80000000-0000-4000-8000-000000000001",
        candidate_name: "Trần Văn Bình",
      }),
      "/crm/leads?open_cycle_id=80000000-0000-4000-8000-000000000001",
    );
    assert.equal(
      buildInternalCrmLeadHref({
        crm_care_cycle_id: null,
        candidate_name: "Trần Văn Bình",
      }),
      "/crm/leads?search=Tr%E1%BA%A7n%20V%C4%83n%20B%C3%ACnh",
    );

    const html = renderToStaticMarkup(
      createElement(InternalWorkerReferralsWorkspace, {
        initialData: {
          total: 2,
          limit: 30,
          offset: 0,
          counts: { total: 2, submitted: 0, contacting: 1, hired: 1, not_eligible: 0 },
          items: [
            {
              referral_id: "60000000-0000-4000-8000-000000000001",
              crm_contact_id: "70000000-0000-4000-8000-000000000001",
              crm_care_cycle_id: "80000000-0000-4000-8000-000000000001",
              application_id: null,
              referred_by_worker_account_id: "10000000-0000-4000-8000-000000000001",
              referred_by_worker_id: "10000000-0000-4000-8000-000000000099",
              referred_by_worker_name: "Nguyễn Văn An",
              referred_by_worker_code: "NLD-001",
              referral_code_used: "GT-7K9M2P4Q",
              candidate_name: "Trần Văn Bình",
              candidate_phone_masked: "09****1234",
              source_mode: "DIRECT_FORM",
              brief_id: "11111111-2222-4333-8444-555555555555",
              project_id: "chflex",
              project_name: "Cty TNHH CH FLEX VINA",
              job_title: "Công nhân CH FLEX",
              progress_status: "CONTACTING",
              note: "Đi làm sớm",
              created_at: "2026-12-16T05:30:00.000Z",
              updated_at: "2026-12-16T06:00:00.000Z",
            },
            {
              referral_id: "60000000-0000-4000-8000-000000000002",
              crm_contact_id: null,
              crm_care_cycle_id: null,
              application_id: "90000000-0000-4000-8000-000000000002",
              referred_by_worker_account_id: "10000000-0000-4000-8000-000000000002",
              referred_by_worker_id: null,
              referred_by_worker_name: "Phạm Thị Lan",
              referred_by_worker_code: "NLD-002",
              referral_code_used: "GT-9M2P4Q7K",
              candidate_name: "Lê Thị Mai",
              candidate_phone_masked: "03****5678",
              source_mode: "REFERRAL_LINK",
              brief_id: null,
              project_id: null,
              project_name: null,
              job_title: null,
              progress_status: "HIRED",
              note: null,
              created_at: "2026-12-15T05:30:00.000Z",
              updated_at: "2026-12-16T05:30:00.000Z",
            },
          ],
        },
      }),
    );

    assert.match(html, /Nguyễn Văn An/);
    assert.match(html, /NLD-001/);
    assert.match(html, /GT-7K9M2P4Q/);
    assert.match(html, /Trần Văn Bình/);
    assert.match(html, /09\*\*\*\*1234/);
    assert.match(html, /Gửi trực tiếp/);
    assert.match(html, /Qua link/);
    assert.match(html, /Đang liên hệ/);
    assert.match(html, /Đã đi làm/);
    assert.match(html, /href="\/crm\/leads\?open_cycle_id=80000000-0000-4000-8000-000000000001"/);
    assert.match(html, /href="\/crm\/leads\?search=L%C3%AA%20Th%E1%BB%8B%20Mai"/);
  });

  it("gates BI navigation predicates & server page boundaries strictly by role", () => {
    const fullAdmin = {
      capabilities: ["entry_admin", "recruiter_master_manage", "team_master_manage"],
      scopes: [{ kind: "all" }],
    };
    const pmOnly = {
      capabilities: [],
      scopes: [{ kind: "own" }],
      hasWorkerComplaintsAccess: true,
      hasWorkerReferralsAccess: false,
    };
    const crmAgentOnly = {
      capabilities: [],
      scopes: [{ kind: "own" }],
      hasWorkerComplaintsAccess: false,
      hasWorkerReferralsAccess: true,
    };
    const plainStaff = { capabilities: [], scopes: [{ kind: "own" }] };
    const workerAccount = {
      capabilities: ["entry_admin", "recruiter_master_manage", "team_master_manage"],
      scopes: [{ kind: "all" }],
      hasWorkerComplaintsAccess: true,
      hasWorkerReferralsAccess: true,
      worker_account: { account_state: "ACTIVE", must_change_password: false },
    };

    assert.equal(workerComplaintsNavPredicate(fullAdmin), true);
    assert.equal(workerReferralsNavPredicate(fullAdmin), true);
    assert.equal(workerComplaintsNavPredicate(pmOnly), true);
    assert.equal(workerReferralsNavPredicate(pmOnly), false);
    assert.equal(workerComplaintsNavPredicate(crmAgentOnly), false);
    assert.equal(workerReferralsNavPredicate(crmAgentOnly), true);
    assert.equal(workerComplaintsNavPredicate(plainStaff), false);
    assert.equal(workerReferralsNavPredicate(plainStaff), false);
    assert.equal(workerComplaintsNavPredicate(workerAccount), false);
    assert.equal(workerReferralsNavPredicate(workerAccount), false);

    const complaintsPageSrc = readRel("src/app/worker-complaints/page.tsx");
    assert.match(complaintsPageSrc, /resolveActorForRequest/);
    assert.match(complaintsPageSrc, /resolveWorkerComplaintsAccessForRequest/);
    assert.match(complaintsPageSrc, /if \(!access\.can_view\)/);
    assert.match(complaintsPageSrc, /<AccessDenied \/>/);

    const referralsPageSrc = readRel("src/app/worker-referrals/page.tsx");
    assert.match(referralsPageSrc, /resolveActorForRequest/);
    assert.match(referralsPageSrc, /resolveWorkerReferralsAccessForRequest/);
    assert.match(referralsPageSrc, /if \(!access\.canAccess\)/);
    assert.match(referralsPageSrc, /<AccessDenied \/>/);
  });

  it("enforces fast-path nav/SSR probes, project filter submit-only draft, AbortController/seq guards, and memoized PATCH/escalate idempotency keys", () => {
    // 1. Memoized PATCH & escalate idempotency keys replay identically on retry & rotate on change
    const fp1 = computeBiComplaintUpdateFingerprint({
      complaintId: "c-1",
      expectedVersion: 3,
      status: "RESOLVED",
      resolutionSummary: "  Đã xử lý xong  ",
    });
    const fp1SameTrimmed = computeBiComplaintUpdateFingerprint({
      complaintId: "c-1",
      expectedVersion: 3,
      status: "RESOLVED",
      resolutionSummary: "Đã xử lý xong",
    });
    const fp1NextVersion = computeBiComplaintUpdateFingerprint({
      complaintId: "c-1",
      expectedVersion: 4,
      status: "RESOLVED",
      resolutionSummary: "Đã xử lý xong",
    });
    const fpEsc = computeBiComplaintEscalateFingerprint({
      complaintId: "c-1",
      expectedVersion: 3,
    });

    assert.equal(fp1, fp1SameTrimmed);
    assert.notEqual(fp1, fp1NextVersion);
    assert.notEqual(fp1, fpEsc);

    const slot1 = resolveMemoizedIdempotencyKey(null, fp1, "bicu");
    const slot1Retry = resolveMemoizedIdempotencyKey(slot1, fp1SameTrimmed, "bicu");
    const slot1Changed = resolveMemoizedIdempotencyKey(slot1, fp1NextVersion, "bicu");
    assert.equal(slot1Retry.key, slot1.key, "retry with same payload must reuse exact Idempotency-Key");
    assert.notEqual(slot1Changed.key, slot1.key, "changed version/payload must rotate Idempotency-Key");
    assert.match(slot1.key, /^bicu_/);

    const escSlot = resolveMemoizedIdempotencyKey(null, fpEsc, "bice");
    const escRetry = resolveMemoizedIdempotencyKey(escSlot, fpEsc, "bice");
    assert.equal(escRetry.key, escSlot.key);
    assert.match(escSlot.key, /^bice_/);

    // 2. Should-Fix #5 fast-path: single cached access probe in resolve-nav-actor & limit: 0 in worker-nav
    const resolveNavSrc = readRel("src/lib/navigation/resolve-nav-actor.ts");
    assert.doesNotMatch(
      resolveNavSrc,
      /listBiReferrals/,
      "resolve-nav-actor must NOT scan worker_job_referrals via listBiReferrals",
    );
    assert.match(resolveNavSrc, /can_view_referrals/);
    assert.match(
      resolveNavSrc,
      /resolveWorkerReferralsAccessForRequest\s*=\s*cache\([\s\S]*?resolveWorkerComplaintsAccessForRequest\(\)/,
    );

    const workerNavSrc = readRel("src/lib/portal/worker-nav.ts");
    assert.match(workerNavSrc, /getWorkerReferrals\(\{[\s\S]*?limit:\s*0,[\s\S]*?offset:\s*0/);

    // 3. Should-Fix #6 UI guards: searchable CatalogFilterCombobox (commits only on option select), AbortController + seq guards, memoized PATCH/escalate keys
    const biComplaintsSrc = readRel(
      "src/components/worker-complaints/internal-worker-complaints-workspace.tsx",
    );
    assert.match(biComplaintsSrc, /CatalogFilterCombobox/);
    assert.match(biComplaintsSrc, /\[projectApplied,\s*setProjectApplied\]/);
    assert.match(biComplaintsSrc, /listSeqRef/);
    assert.match(biComplaintsSrc, /detailSeqRef/);
    assert.match(biComplaintsSrc, /new AbortController\(\)/);
    assert.match(biComplaintsSrc, /updateIdemRef/);
    assert.match(biComplaintsSrc, /escalateIdemRef/);

    const biReferralsSrc = readRel(
      "src/components/worker-referrals/internal-worker-referrals-workspace.tsx",
    );
    assert.match(biReferralsSrc, /\[projectDraft,\s*setProjectDraft\]/);
    assert.match(biReferralsSrc, /\[projectApplied,\s*setProjectApplied\]/);
    assert.match(biReferralsSrc, /listSeqRef/);
    assert.match(biReferralsSrc, /new AbortController\(\)/);

    const workerComplaintsSrc = readRel(
      "src/components/worker-portal/worker-complaints-workspace.tsx",
    );
    assert.match(workerComplaintsSrc, /listSeqRef/);
    assert.match(workerComplaintsSrc, /detailSeqRef/);
    assert.match(workerComplaintsSrc, /new AbortController\(\)/);
  });
});
