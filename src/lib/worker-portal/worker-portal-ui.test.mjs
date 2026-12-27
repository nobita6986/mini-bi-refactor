import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import Module, { registerHooks } from "node:module";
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

const VIRTUAL_NEXT_LINK = pathToFileURL(
  path.join(repoRoot, "__virtual_next_link__.mjs"),
).href;
const VIRTUAL_NEXT_IMAGE = pathToFileURL(
  path.join(repoRoot, "__virtual_next_image__.mjs"),
).href;
const VIRTUAL_NEXT_NAV = pathToFileURL(
  path.join(repoRoot, "__virtual_next_navigation__.mjs"),
).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/link") {
      return { url: VIRTUAL_NEXT_LINK, shortCircuit: true };
    }
    if (specifier === "next/image") {
      return { url: VIRTUAL_NEXT_IMAGE, shortCircuit: true };
    }
    if (specifier === "next/navigation") {
      return { url: VIRTUAL_NEXT_NAV, shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const target = resolveCandidatePath(
        path.join(repoRoot, "src", specifier.slice(2)),
      );
      if (target) {
        return { url: pathToFileURL(target).href, shortCircuit: true };
      }
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:") &&
      !context.parentURL.includes("/node_modules/") &&
      !context.parentURL.includes("\\node_modules\\")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const target = resolveCandidatePath(path.resolve(parentDir, specifier));
      if (target) {
        return { url: pathToFileURL(target).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === VIRTUAL_NEXT_LINK) {
      return {
        format: "module",
        source: `
          import { createElement } from "react";
          export default function Link({ href, children, ...props }) {
            return createElement("a", { href: typeof href === "string" ? href : String(href), ...props }, children);
          }
        `,
        shortCircuit: true,
      };
    }
    if (url === VIRTUAL_NEXT_IMAGE) {
      return {
        format: "module",
        source: `
          import { createElement } from "react";
          export default function Image({ src, alt, unoptimized: _u, ...props }) {
            return createElement("img", { src: typeof src === "string" ? src : String(src), alt: alt ?? "", ...props });
          }
        `,
        shortCircuit: true,
      };
    }
    if (url === VIRTUAL_NEXT_NAV) {
      return {
        format: "module",
        source: `
          export function usePathname() { return "/worker/profile"; }
          export function useSearchParams() { return new URLSearchParams(); }
          export function useRouter() {
            return { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
          }
          export function redirect(url) { throw new Error("REDIRECT:" + url); }
          export function notFound() { throw new Error("NOT_FOUND"); }
        `,
        shortCircuit: true,
      };
    }
    if (url.endsWith(".module.css")) {
      return {
        format: "module",
        source: "export default new Proxy({}, { get: (_, prop) => String(prop) });",
        shortCircuit: true,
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
        source: transpiled.outputText,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const { WORKER_PORTAL_UI_FIXTURES } = await import(
  "@/lib/worker-portal/fixtures"
);
const {
  WorkerPortalShell,
  WorkerPortalLoading,
  WorkerPortalEmpty,
  WorkerPortalNetworkError,
  WorkerPortalSessionExpired,
  getWorkerPortalTabs,
} = await import("@/components/worker-portal/worker-portal-shell");
const {
  WorkerProfileView,
  resolveWorkerProfileLoadState,
} = await import("@/components/worker-portal/worker-profile-view");
const {
  WorkerHistoryView,
  resolveWorkerHistoryLoadState,
} = await import("@/components/worker-portal/worker-history-view");
const {
  WorkerSalaryAdvancesWorkspace,
  resolveWorkerSalaryAdvancesLoadState,
  formatSalaryAdvanceVnd,
  formatSalaryAdvanceMonthVi,
} = await import("@/components/worker-portal/worker-salary-advances-workspace");
const {
  WorkerAccountView,
  resolveWorkerAccountSummaryState,
} = await import("@/components/worker-portal/worker-account-view");
const {
  PublicWorkerNav,
  PublicWorkerMenu,
  PublicPortalBrand,
} = await import("@/components/worker-portal/public-worker-nav");
const { PortalHeader } = await import("@/components/portal/portal-header");
const {
  WorkerAttendanceView,
  fetchWorkerAttendancePhoto,
  filterAttendanceShifts,
} = await import("@/components/worker-portal/worker-attendance-view");

describe("WorkerPortalShell navigation & mobile-first layout", () => {
  it("renders Việc làm before Công việc, Bảng lương, Ứng lương when attendanceEnabled=false and adds Chấm công when attendanceEnabled=true", () => {
    const wave1Tabs = getWorkerPortalTabs(false);
    assert.deepEqual(
      wave1Tabs.map((tab) => [tab.label, tab.href]),
      [
        ["Việc làm", "/viec-lam"],
        ["Công việc", "/worker/history"],
        ["Bảng lương", "/worker/payroll"],
        ["Ứng lương", "/worker/salary-advances"],
      ],
    );

    const wave2Tabs = getWorkerPortalTabs(true);
    assert.deepEqual(
      wave2Tabs.map((tab) => [tab.label, tab.href]),
      [
        ["Việc làm", "/viec-lam"],
        ["Công việc", "/worker/history"],
        ["Chấm công", "/worker/attendance"],
        ["Bảng lương", "/worker/payroll"],
        ["Ứng lương", "/worker/salary-advances"],
      ],
    );

    const htmlWave1 = renderToStaticMarkup(
      createElement(
        WorkerPortalShell,
        { title: "Hồ sơ của tôi", activeTab: "profile", attendanceEnabled: false },
        createElement("div", null, "Body"),
      ),
    );
    assert.match(htmlWave1, /max-w-7xl/);
    assert.doesNotMatch(htmlWave1, /href="\/worker\/profile"/);
    assert.doesNotMatch(htmlWave1, /href="\/worker\/account"/);
    assert.match(htmlWave1, /href="\/viec-lam"[^>]*aria-label="Việc làm"/);
    assert.match(htmlWave1, /href="\/viec-lam"[\s\S]*href="\/worker\/history"/);
    assert.match(htmlWave1, /href="\/worker\/history"/);
    assert.match(htmlWave1, /href="\/worker\/payroll"/);
    assert.match(htmlWave1, /href="\/worker\/salary-advances"/);
    assert.match(htmlWave1, /grid-cols-4/);
    assert.doesNotMatch(htmlWave1, /\/worker\/attendance/);
    assert.doesNotMatch(htmlWave1, /Chấm công/);
    assert.match(htmlWave1, /data-worker-mobile-tabs="true"/);
    assert.match(htmlWave1, /md:hidden/);
    assert.doesNotMatch(htmlWave1, /hidden md:flex/);
    assert.match(htmlWave1, /min-h-\[48px\]/);
    assert.match(htmlWave1, /pb-\[calc\(5\.75rem\+env\(safe-area-inset-bottom\)\)\]/);

    const htmlWave2 = renderToStaticMarkup(
      createElement(
        WorkerPortalShell,
        { title: "Chấm công", activeTab: "attendance", attendanceEnabled: true },
        createElement("div", null, "Wave 2"),
      ),
    );
    assert.match(htmlWave2, /href="\/viec-lam"[^>]*aria-label="Việc làm"/);
    assert.match(htmlWave2, /grid-cols-5/);
    assert.match(htmlWave2, /href="\/worker\/attendance"/);
    assert.match(htmlWave2, /Chấm công/);
  });

  it("renders shared loading, empty, network error retry, and session expired login CTA", () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(WorkerPortalLoading, { label: "Đang tải test…" }),
    );
    assert.match(loadingHtml, /role="status"/);
    assert.match(loadingHtml, /Đang tải test…/);

    const emptyHtml = renderToStaticMarkup(
      createElement(WorkerPortalEmpty, {
        title: "Không có dữ liệu",
        description: "Mô tả trống",
      }),
    );
    assert.match(emptyHtml, /Không có dữ liệu/);
    assert.match(emptyHtml, /Mô tả trống/);

    const netHtml = renderToStaticMarkup(
      createElement(WorkerPortalNetworkError, {
        message: "Mất kết nối",
        onRetry: () => {},
      }),
    );
    assert.match(netHtml, /role="alert"/);
    assert.match(netHtml, /Mất kết nối/);
    assert.match(netHtml, /Thử lại/);

    const expiredHtml = renderToStaticMarkup(
      createElement(WorkerPortalSessionExpired, {
        nextPath: "/worker/history",
      }),
    );
    assert.match(expiredHtml, /Phiên đăng nhập đã hết hạn/);
    assert.match(expiredHtml, /href="\/login\?next=%2Fworker%2Fhistory"/);
    assert.match(expiredHtml, /Đăng nhập lại/);
  });
});

describe("WorkerProfileView read-only profile & state transitions", () => {
  it("renders read-only profile from T1A profile + episodes + detail DTOs", () => {
    const state = resolveWorkerProfileLoadState(
      { ok: true, data: WORKER_PORTAL_UI_FIXTURES.portalProfile },
      { ok: true, data: WORKER_PORTAL_UI_FIXTURES.portalEpisodes },
      { ok: true, data: WORKER_PORTAL_UI_FIXTURES.portalEpisodeDetail },
    );
    assert.equal(state.kind, "loaded");

    const html = renderToStaticMarkup(
      createElement(WorkerProfileView, { initialState: state }),
    );

    assert.doesNotMatch(html, /chỉ đọc|Thông tin hồ sơ được đồng bộ/i);
    assert.doesNotMatch(html, /Đội \/ Nhóm|Đội Tuyển dụng Miền Bắc/);
    assert.doesNotMatch(html, /<input\b|<textarea\b|<select\b/i);

    assert.match(html, /Nguyễn Văn An/);
    assert.match(html, /hrp-2026-000101/);
    assert.match(html, /\*\*\*\*\*\*\*\*0123/);
    assert.match(html, />Giới tính<\/dt><dd[^>]*>Nam<\/dd>/);
    assert.match(html, /20\/05\/1995/);
    assert.match(html, /\*\*\*\*\*\*4567/);
    assert.match(html, /Đang làm việc/);
    assert.match(html, /Khuyến nghị đổi mật khẩu lần đầu/);
    assert.match(html, /KCN Bá Thiện 2 - Dự án Beta/);
    assert.match(html, /01\/10\/2026/);
    assert.match(html, /Chính thức/);
    assert.match(html, /Xã Bá Hiến, Huyện Bình Xuyên, Vĩnh Phúc/);
  });

  it("renders stored gender codes in Vietnamese", () => {
    for (const [gender, label] of [["MALE", "Nam"], ["FEMALE", "Nữ"], ["OTHER", "Khác"]]) {
      const detail = { ...WORKER_PORTAL_UI_FIXTURES.portalEpisodeDetail, gender };
      const state = resolveWorkerProfileLoadState(
        { ok: true, data: WORKER_PORTAL_UI_FIXTURES.portalProfile },
        { ok: true, data: WORKER_PORTAL_UI_FIXTURES.portalEpisodes },
        { ok: true, data: detail },
      );
      const html = renderToStaticMarkup(createElement(WorkerProfileView, { initialState: state }));
      assert.match(html, new RegExp(`>Giới tính</dt><dd[^>]*>${label}</dd>`));
      assert.doesNotMatch(html, new RegExp(`>${gender}<`));
    }
  });

  it("handles loading, empty, network_error, session_expired, and forbidden states cleanly", () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(WorkerProfileView, { initialState: { kind: "loading" } }),
    );
    assert.match(loadingHtml, /Đang tải hồ sơ người lao động/);

    const emptyState = resolveWorkerProfileLoadState({
      ok: false,
      kind: "disabled",
      code: "WORKER_ACCOUNT_NOT_FOUND",
      status: 404,
      message: "Không tìm thấy tài khoản Người lao động.",
    });
    assert.equal(emptyState.kind, "empty");
    const emptyHtml = renderToStaticMarkup(
      createElement(WorkerProfileView, { initialState: emptyState }),
    );
    assert.match(emptyHtml, /Chưa có thông tin hồ sơ/);

    const netState = resolveWorkerProfileLoadState({
      ok: false,
      kind: "network_error",
      code: "NETWORK_ERROR",
      message: "Không kết nối được máy chủ.",
    });
    assert.equal(netState.kind, "network_error");
    const netHtml = renderToStaticMarkup(
      createElement(WorkerProfileView, { initialState: netState }),
    );
    assert.match(netHtml, /Thử lại/);

    const expiredState = resolveWorkerProfileLoadState({
      ok: false,
      kind: "session_expired",
      code: "UNAUTHENTICATED",
      status: 401,
      message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
    });
    assert.equal(expiredState.kind, "session_expired");
    const expiredHtml = renderToStaticMarkup(
      createElement(WorkerProfileView, { initialState: expiredState }),
    );
    assert.match(expiredHtml, /href="\/login\?next=%2Fworker%2Fprofile"/);
    assert.match(expiredHtml, /Đăng nhập lại/);

    const forbiddenState = resolveWorkerProfileLoadState({
      ok: false,
      kind: "forbidden",
      code: "WORKER_FORBIDDEN",
      status: 403,
      message: "Bạn không có quyền truy cập chức năng Cổng Người lao động.",
    });
    assert.equal(forbiddenState.kind, "forbidden");
    const forbiddenHtml = renderToStaticMarkup(
      createElement(WorkerProfileView, { initialState: forbiddenState }),
    );
    assert.match(forbiddenHtml, /Không có quyền truy cập/);
  });

  it("renders a logged-in worker with 0 verified episodes cleanly without runtime errors", () => {
    const zeroState = resolveWorkerProfileLoadState(
      {
        ok: true,
        data: {
          ...WORKER_PORTAL_UI_FIXTURES.portalProfile,
          worker_id: "10000000-0000-4000-8000-000000000901",
          worker_code: "NLD-0003433",
          verified_episode_count: 0,
        },
      },
      {
        ok: true,
        data: {
          worker_account_id: WORKER_PORTAL_UI_FIXTURES.portalProfile.worker_account_id,
          page: 1,
          page_size: 25,
          total: 0,
          episodes: [],
        },
      },
      null,
    );
    assert.equal(zeroState.kind, "loaded");
    const html = renderToStaticMarkup(
      createElement(WorkerProfileView, { initialState: zeroState }),
    );
    assert.match(html, /Nguyễn Văn An/);
    assert.match(html, /Chưa có đợt xác minh/);
    assert.match(html, /0 đợt/);
  });
});

describe("WorkerHistoryView read-only verified episodes rendering", () => {
  it("renders multi-episode read-only list from T1A GET /api/worker/episodes", () => {
    const state = resolveWorkerHistoryLoadState({
      ok: true,
      data: WORKER_PORTAL_UI_FIXTURES.portalEpisodes,
    });
    assert.equal(state.kind, "loaded");

    const html = renderToStaticMarkup(
      createElement(WorkerHistoryView, { initialState: state }),
    );
    assert.match(html, /Tổng cộng 2 đợt làm việc đã xác minh/);
    assert.match(html, /KCN Bá Thiện 2 - Dự án Beta/);
    assert.match(html, /hrp-2026-000101/);
    assert.match(html, /01\/10\/2026 → Đến nay/);
    assert.match(html, /KCN Khai Quang - Dự án Alpha/);
    assert.match(html, /hrp-2026-000090/);
    assert.match(html, /01\/05\/2026 → 15\/09\/2026/);
    assert.match(html, /Đã nghỉ/);
    assert.match(html, /Xem chi tiết đợt/);
  });

  it("renders UNCONFIRMED episode as 'Chờ xác nhận' and handles empty / session expired states", () => {
    const unconfirmedState = resolveWorkerHistoryLoadState({
      ok: true,
      data: {
        worker_account_id: "20000000-0000-4000-8000-000000000201",
        page: 1,
        page_size: 25,
        total: 1,
        episodes: [
          {
            entry_id: "00000000-0000-4000-8000-000000001099",
            link_id: "40000000-0000-4000-8000-000000001099",
            employee_code: "hrp-2026-900099",
            project_id: "PRJ_PENDING",
            project_name: "Dự án Chờ Xác Nhận",
            first_work_date: "2026-11-01",
            labor_type: "SEASONAL",
            labor_type_display: "Thời vụ",
            provider_type: "INTERNAL",
            employment_status: "UNCONFIRMED",
            employment_status_effective_date: null,
            leave_date: null,
            verified_at: "2026-12-01T08:00:00.000Z",
            entry_version: 1,
          },
        ],
      },
    });
    const unconfirmedHtml = renderToStaticMarkup(
      createElement(WorkerHistoryView, { initialState: unconfirmedState }),
    );
    assert.match(unconfirmedHtml, /Chờ xác nhận/);

    const emptyState = resolveWorkerHistoryLoadState({
      ok: true,
      data: {
        worker_account_id: "20000000-0000-4000-8000-000000000201",
        page: 1,
        page_size: 25,
        total: 0,
        episodes: [],
      },
    });
    assert.equal(emptyState.kind, "empty");
    const emptyHtml = renderToStaticMarkup(
      createElement(WorkerHistoryView, { initialState: emptyState }),
    );
    assert.match(emptyHtml, /Chưa có đợt làm việc đã xác minh/);

    const expiredHtml = renderToStaticMarkup(
      createElement(WorkerHistoryView, {
        initialState: {
          kind: "session_expired",
          message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
        },
      }),
    );
    assert.match(expiredHtml, /href="\/login\?next=%2Fworker%2Fhistory"/);
  });
});

describe("WorkerAccountView voluntary password change & shared-phone guidance", () => {
  it("renders masked CCCD, account state, shared-phone security notice, and non-blocking ChangePasswordForm", () => {
    const readyState = resolveWorkerAccountSummaryState({
      ok: true,
      data: {
        ...WORKER_PORTAL_UI_FIXTURES.portalProfile,
        must_change_password: false,
      },
    });
    assert.equal(readyState.kind, "ready");
    if (readyState.kind === "ready") {
      assert.equal(readyState.cccdMasked, "********0123");
      assert.equal(readyState.accountState, "ACTIVE");
    }

    const html = renderToStaticMarkup(
      createElement(WorkerAccountView, { initialState: readyState }),
    );
    assert.match(html, /\*\*\*\*\*\*\*\*0123/);
    assert.match(html, /Đang hoạt động/);
    assert.match(html, /Gợi ý bảo mật khi dùng điện thoại chung/);
    assert.match(html, /Đổi mật khẩu tự nguyện/);
    assert.match(html, /name="currentPassword"/);
    assert.match(html, /name="newPassword"/);
    assert.match(html, /name="confirmPassword"/);
    assert.doesNotMatch(html, /Vui lòng nhập mật khẩu khởi tạo do quản trị viên cung cấp/);

    const expiredAccount = resolveWorkerAccountSummaryState({
      ok: false,
      kind: "session_expired",
      code: "UNAUTHENTICATED",
      status: 401,
      message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
    });
    assert.equal(expiredAccount.kind, "session_expired");
    const expiredHtml = renderToStaticMarkup(
      createElement(WorkerAccountView, { initialState: expiredAccount }),
    );
    assert.match(expiredHtml, /href="\/login\?next=%2Fworker%2Faccount"/);
  });
});

describe("Worker Portal route guards & PII/secret safety invariants", () => {
  it("wires all /worker/** pages through decideWorkerPortalPageAccess and gates /worker/attendance on Wave 2 flag", () => {
    const layoutSrc = readRel("src/app/worker/layout.tsx");
    assert.match(layoutSrc, /resolveNavActorForAppShell/);
    assert.match(layoutSrc, /<div data-ui-surface="worker_portal"[^>]*>[\s\S]*?<PublicWorkerNav/);
    assert.match(layoutSrc, /<AppShell actor=\{actor\} surface="worker_portal">/);

    const pageSrcs = [
      "src/app/worker/page.tsx",
      "src/app/worker/profile/page.tsx",
      "src/app/worker/history/page.tsx",
      "src/app/worker/account/page.tsx",
      "src/app/worker/attendance/page.tsx",
      "src/app/worker/payroll/page.tsx",
      "src/app/worker/salary-advances/page.tsx",
    ].map((rel) => [rel, readRel(rel)]);

    for (const [rel, src] of pageSrcs) {
      assert.match(src, /decideWorkerPortalPageAccess/, `${rel} must call decideWorkerPortalPageAccess`);
      assert.match(src, /case "NOT_FOUND":\s*notFound\(\)/, `${rel} must call notFound()`);
      assert.match(src, /case "REDIRECT_LOGIN":\s*redirect\("\/login\?next=/, `${rel} must redirect to /login`);
      assert.match(src, /case "ACCOUNT_UNAVAILABLE":\s*return <AccountUnavailable \/>/, `${rel} must handle ACCOUNT_UNAVAILABLE`);
      assert.match(
        src,
        /case "TEMPORARY_UNAVAILABLE":\s*return <TemporaryUnavailable backHref="\/worker\/profile" backLabel="Về Cổng NLĐ" \/>/,
        `${rel} must handle TEMPORARY_UNAVAILABLE with worker portal back link`,
      );
      assert.doesNotMatch(src, /<TemporaryUnavailable\s*\/>/, `${rel} must not use bare TemporaryUnavailable pointing to /dashboard`);
      assert.match(src, /case "WORKER_FORBIDDEN":\s*return <AccessDenied\b/, `${rel} must block non-worker actors`);
      assert.match(src, /resolvePortalAccessDeniedProps/, `${rel} must pass public-host-safe AccessDenied props`);
    }

    const partnerPages = [
      "src/app/partner/page.tsx",
      "src/app/partner/profile/page.tsx",
      "src/app/partner/recruitment/page.tsx",
      "src/app/partner/workers/page.tsx",
      "src/app/partner/finance/page.tsx",
      "src/app/partner/change-password/page.tsx",
    ];
    for (const rel of partnerPages) {
      const src = readRel(rel);
      assert.match(
        src,
        /case "TEMPORARY_UNAVAILABLE":\s*return <TemporaryUnavailable backHref="\/partner" backLabel="Về Cổng Đối tác" \/>/,
        `${rel} must handle TEMPORARY_UNAVAILABLE with partner portal back link`,
      );
      assert.doesNotMatch(src, /<TemporaryUnavailable\s*\/>/, `${rel} must not use bare TemporaryUnavailable pointing to /dashboard`);
    }

    const attendanceSrc = readRel("src/app/worker/attendance/page.tsx");
    assert.match(attendanceSrc, /requireAttendanceWave2:\s*true/);
    assert.match(
      attendanceSrc,
      /isWorkerAttendanceEnabled\(\s*process\.env\.WORKER_PORTAL_ATTENDANCE_ENABLED/,
    );

    const accountPageSrc = readRel("src/app/worker/account/page.tsx");
    assert.match(accountPageSrc, /WorkerAccountView/);
    const accountViewSrc = readRel(
      "src/components/worker-portal/worker-account-view.tsx",
    );
    assert.match(accountViewSrc, /isFirstLogin=\{false\}/);
    assert.match(accountViewSrc, /destination="\/login\?next=\/worker\/account"/);
    assert.match(accountViewSrc, /successRedirectTo="\/worker\/account"/);
  });

  it("never contains unmasked 12-digit CCCD or default passwords in worker-portal UI source files", () => {
    const uiFiles = [
      "src/app/worker/layout.tsx",
      "src/app/worker/page.tsx",
      "src/app/worker/profile/page.tsx",
      "src/app/worker/history/page.tsx",
      "src/app/worker/account/page.tsx",
      "src/app/worker/attendance/page.tsx",
      "src/app/worker/payroll/page.tsx",
      "src/app/worker/salary-advances/page.tsx",
      "src/components/worker-portal/worker-portal-shell.tsx",
      "src/components/worker-portal/worker-profile-view.tsx",
      "src/components/worker-portal/worker-history-view.tsx",
      "src/components/worker-portal/worker-account-view.tsx",
      "src/components/worker-portal/worker-attendance-view.tsx",
      "src/components/worker-portal/worker-salary-advances-workspace.tsx",
    ];
    for (const rel of uiFiles) {
      const src = readRel(rel);
      assert.doesNotMatch(src, /\b\d{12}\b/, `${rel} must not contain raw 12-digit CCCD`);
      assert.doesNotMatch(src, /default_password|initial_password|raw_password/i, `${rel} must not reference default/raw password fields`);
      assert.doesNotMatch(src, /localStorage|sessionStorage/, `${rel} must not persist state in web storage`);
    }
  });

  it("PublicWorkerNav renders work menus only (Bảng lương, Lịch sử ứng lương, Lịch sử làm việc, Chấm công) and PublicWorkerMenu supports Guest, Worker, Vendor, and CTV", async () => {
    const guestHtml = renderToStaticMarkup(
      createElement(PublicWorkerMenu, {
        worker: null,
        partner: null,
        loginEnabled: true,
        workerLoginEnabled: true,
        attendanceEnabled: false,
      }),
    );
    assert.match(guestHtml, /href="\/login"[^>]*>Đăng nhập<\/a>/);
    assert.doesNotMatch(guestHtml, /worker-nav-menu-trigger/);
    assert.doesNotMatch(guestHtml, /partner-nav-menu-trigger/);

    const guestDisabledHtml = renderToStaticMarkup(
      createElement(PublicWorkerMenu, {
        worker: null,
        partner: null,
        loginEnabled: false,
        workerLoginEnabled: false,
      }),
    );
    assert.equal(guestDisabledHtml, "");

    const vendorHtml = renderToStaticMarkup(
      createElement(PublicWorkerMenu, {
        worker: null,
        partner: { displayName: "Công ty Vendor ABC", partnerKind: "VENDOR" },
        loginEnabled: true,
      }),
    );
    assert.match(vendorHtml, /data-testid="partner-nav-menu-trigger"/);
    assert.match(vendorHtml, /Công ty Vendor ABC/);

    const ctvHtml = renderToStaticMarkup(
      createElement(PublicWorkerMenu, {
        worker: null,
        partner: { displayName: "CTV Nguyễn Văn B", partnerKind: "COLLABORATOR" },
        loginEnabled: true,
      }),
    );
    assert.match(ctvHtml, /data-testid="partner-nav-menu-trigger"/);
    assert.match(ctvHtml, /CTV Nguyễn Văn B/);

    const navHtml = renderToStaticMarkup(
      createElement(PublicWorkerNav, {
        worker: { displayName: "Nguyễn Thế Vũ" },
        attendanceEnabled: true,
      }),
    );
    assert.match(navHtml, /\/brand\/hrpartner-logo\.png/);
    assert.match(navHtml, /<span>HRPartner<\/span>/);
    assert.doesNotMatch(navHtml, /Việc làm HRPartner/);
    assert.match(navHtml, /max-w-7xl/);
    assert.match(navHtml, /flex-nowrap items-center justify-between/);
    assert.match(navHtml, /Nguyễn Thế Vũ/);
    assert.match(navHtml, /href="\/viec-lam"[\s\S]*?Việc làm[\s\S]*?href="\/worker\/history"[\s\S]*?Công việc/);
    assert.match(navHtml, /href="\/worker\/attendance"[\s\S]*?Chấm công/);
    assert.match(navHtml, /href="\/worker\/payroll"[\s\S]*?Bảng lương/);
    assert.match(navHtml, /href="\/worker\/salary-advances"[\s\S]*?Ứng lương/);
    assert.match(navHtml, /href="\/worker\/referrals"[\s\S]*?Giới thiệu/);
    assert.match(navHtml, /href="\/worker\/complaints"[\s\S]*?Khiếu nại/);
    assert.doesNotMatch(navHtml, /href="\/worker\/profile"/);
    assert.doesNotMatch(navHtml, /href="\/worker\/account"/);

    const publicBrandHtml = renderToStaticMarkup(createElement(PublicPortalBrand));
    assert.match(publicBrandHtml, /<span>Việc làm HRPartner<\/span>/);
    const portalHeaderHtml = renderToStaticMarkup(createElement(PortalHeader));
    assert.match(portalHeaderHtml, /<span[^>]*>Việc làm HRPartner<\/span>/);
    const customPortalHeaderHtml = renderToStaticMarkup(
      createElement(PortalHeader, {
        portalBranding: {
          brandName: "Tuyển dụng ABC",
          appTitle: "Tuyển dụng ABC",
          slogan: "Việc làm KCN",
          logoUrl: "/api/portal/branding/assets/demo",
          logoAssetId: "00000000-0000-4000-8000-000000000201",
          logoSha256: null,
          revisionId: "00000000-0000-4000-8000-000000000202",
          revisionNumber: 2,
          version: 2,
          isDefault: false,
        },
      }),
    );
    assert.match(customPortalHeaderHtml, /<span[^>]*>Tuyển dụng ABC<\/span>/);
    assert.match(customPortalHeaderHtml, /src="\/api\/portal\/branding\/assets\/demo"/);
    assert.match(navHtml, /\/brand\/hrpartner-logo\.png/);

    const navMenuSrc = readRel("src/components/worker-portal/public-worker-nav.tsx");
    assert.match(navMenuSrc, /href: "\/worker\/profile"/);
    assert.match(navMenuSrc, /href: "\/worker\/account"/);
    assert.match(navMenuSrc, /href: "\/partner\/recruitment"/);
    assert.match(navMenuSrc, /href: "\/partner\/workers"/);
    assert.match(navMenuSrc, /href: "\/partner\/finance"/);
    assert.match(navMenuSrc, /href: "\/partner\/profile"/);
    assert.match(
      navMenuSrc,
      /partner\?\.partnerKind === "COLLABORATOR"[\s\S]*?href:\s*"\/partner\/finance",\s*label:\s*"Sổ công nợ"/,
    );
    assert.match(navMenuSrc, /"Vendor"/);
    assert.match(navMenuSrc, /"Cộng tác viên"/);
    assert.match(navMenuSrc, /router\?\.replace\("\/viec-lam"\)/);
    assert.doesNotMatch(navMenuSrc, /href="\/worker\/history"/);

    const { getPublicPortalAccountMenuLinks, getPublicPortalWorkLinks } = await import(
      "@/components/worker-portal/public-worker-nav"
    );
    assert.deepEqual(
      getPublicPortalAccountMenuLinks({
        worker: null,
        partner: { displayName: "Công ty Vendor ABC", partnerKind: "VENDOR" },
      }).map((item) => ({ href: item.href, label: item.label })),
      [{ href: "/partner/profile", label: "Hồ sơ & Đổi mật khẩu" }],
    );
    assert.deepEqual(
      getPublicPortalAccountMenuLinks({
        worker: null,
        partner: { displayName: "CTV Minh", partnerKind: "COLLABORATOR" },
      }).map((item) => ({ href: item.href, label: item.label })),
      [
        { href: "/partner/finance", label: "Sổ công nợ" },
        { href: "/partner/profile", label: "Hồ sơ & Đổi mật khẩu" },
      ],
    );
    assert.deepEqual(
      getPublicPortalWorkLinks({
        worker: null,
        partner: null,
        attendanceEnabled: true,
        showWorkMenu: true,
      }),
      [],
    );
    assert.deepEqual(
      getPublicPortalWorkLinks({
        worker: { displayName: "Nguyễn Thế Vũ" },
        partner: null,
        attendanceEnabled: true,
        showWorkMenu: true,
      }).map((item) => ({ href: item.href, label: item.label })),
      [
        { href: "/worker/history", label: "Công việc" },
        { href: "/worker/attendance", label: "Chấm công" },
        { href: "/worker/payroll", label: "Bảng lương" },
        { href: "/worker/salary-advances", label: "Ứng lương" },
        { href: "/worker/referrals", label: "Giới thiệu" },
        { href: "/worker/complaints", label: "Khiếu nại" },
      ],
    );
    assert.deepEqual(
      getPublicPortalWorkLinks({
        worker: { displayName: "Nguyễn Thế Vũ" },
        partner: null,
        attendanceEnabled: false,
        showWorkMenu: true,
      }).map((item) => ({ href: item.href, label: item.label })),
      [
        { href: "/worker/history", label: "Công việc" },
        { href: "/worker/payroll", label: "Bảng lương" },
        { href: "/worker/salary-advances", label: "Ứng lương" },
        { href: "/worker/referrals", label: "Giới thiệu" },
        { href: "/worker/complaints", label: "Khiếu nại" },
      ],
    );
    assert.deepEqual(
      getPublicPortalWorkLinks({
        worker: null,
        partner: { displayName: "Công ty Vendor ABC", partnerKind: "VENDOR" },
        showWorkMenu: true,
      }).map((item) => ({ href: item.href, label: item.label })),
      [
        { href: "/partner/recruitment", label: "Tuyển dụng của tôi" },
        { href: "/partner/workers", label: "Danh sách NLĐ" },
        { href: "/partner/finance", label: "Sổ công nợ" },
      ],
    );
    assert.deepEqual(
      getPublicPortalWorkLinks({
        worker: null,
        partner: { displayName: "CTV Minh", partnerKind: "COLLABORATOR" },
        showWorkMenu: true,
      }).map((item) => ({ href: item.href, label: item.label })),
      [{ href: "/partner/finance", label: "Sổ công nợ" }],
    );
    assert.deepEqual(
      getPublicPortalWorkLinks({
        worker: { displayName: "Nguyễn Thế Vũ" },
        partner: null,
        attendanceEnabled: true,
        showWorkMenu: false,
      }),
      [],
    );

    const workerNavSrc = readRel("src/lib/portal/worker-nav.ts");
    const workerNavCoreSrc = readRel("src/lib/portal/worker-nav-core.ts");
    assert.match(workerNavSrc, /export type PublicPortalNavPartner/);
    assert.match(workerNavSrc, /partnerLoginEnabled:\s*boolean/);
    assert.match(workerNavSrc, /loginEnabled:\s*boolean/);
    assert.match(workerNavSrc, /cookieWriteMode:\s*"read-only"/);
    assert.match(workerNavCoreSrc, /!actor\.worker_account/);

    const partnerLayoutSrc = readRel("src/app/partner/layout.tsx");
    assert.match(partnerLayoutSrc, /isPublicJobHost/);
    assert.match(
      partnerLayoutSrc,
      /<AppShell actor=\{actor\} publicPortalHost=\{publicPortalHost\} surface="partner_portal">/,
    );

    const partnerNavHtml = renderToStaticMarkup(
      createElement(PublicWorkerNav, {
        worker: null,
        partner: { displayName: "Công ty Vendor ABC", partnerKind: "VENDOR" },
        loginEnabled: true,
        attendanceEnabled: true,
      }),
    );
    assert.match(partnerNavHtml, /data-testid="partner-nav-menu-trigger"/);
    assert.match(partnerNavHtml, /Công ty Vendor ABC/);
    assert.doesNotMatch(partnerNavHtml, /Điều hướng cổng Người lao động/);
    assert.doesNotMatch(partnerNavHtml, /href="\/worker\/history"/);

    const partnerPageSrc = readRel("src/app/partner/page.tsx");
    assert.match(partnerPageSrc, /isPublicJobHost/);
    assert.match(partnerPageSrc, /redirect\("\/worker\/profile"\)/);
    assert.match(partnerPageSrc, /<AccessDenied\b/);

    const partnerChangePwSrc = readRel("src/app/partner/change-password/page.tsx");
    assert.match(partnerChangePwSrc, /isPublicJobHost/);
    assert.match(partnerChangePwSrc, /redirect\("\/worker\/account"\)/);
    assert.match(partnerChangePwSrc, /<AccessDenied\b/);

    const workerLayoutSrc = readRel("src/app/worker/layout.tsx");
    assert.match(workerLayoutSrc, /partner=\{workerNav\.partner\}/);
    assert.match(workerLayoutSrc, /loginEnabled=\{workerNav\.loginEnabled\}/);

    const appShellSrc = readRel("src/components/app-shell/app-shell.tsx");
    assert.match(appShellSrc, /publicPortalHost = false/);
    assert.match(appShellSrc, /PARTNER_NAV_ENTRY_IDS/);
    assert.match(appShellSrc, /publicPortalHost \|\| actor\?\.worker_account/);
    assert.match(appShellSrc, /<UserSessionControl publicPortalHost \/>/);

    const { DesktopNav } = await import("@/components/app-shell/desktop-nav");
    const desktopVendorHtml = renderToStaticMarkup(
      createElement(DesktopNav, {
        items: [
          { id: "partner-public-jobs", label: "Tin tuyển dụng", path: "https://x-ai.click/viec-lam" },
          { id: "partner-recruitment", label: "Tuyển dụng của tôi", path: "/partner/recruitment" },
          { id: "partner-workers", label: "Danh sách NLĐ", path: "/partner/workers" },
          { id: "partner-finance", label: "Sổ công nợ", path: "/partner/finance" },
        ],
      }),
    );
    assert.match(
      desktopVendorHtml,
      /href="https:\/\/x-ai\.click\/viec-lam"[^>]*>[\s\S]*?Tin tuyển dụng[\s\S]*?href="\/partner\/recruitment"[^>]*>[\s\S]*?Tuyển dụng của tôi[\s\S]*?href="\/partner\/workers"[^>]*>[\s\S]*?Danh sách NLĐ[\s\S]*?href="\/partner\/finance"[^>]*>[\s\S]*?Sổ công nợ/,
    );
    assert.doesNotMatch(desktopVendorHtml, /Công việc của tôi/);
  });

  it("PublicWorkerMenu exposes semantic menu hooks and uses pointerdown for mobile-safe outside dismissal", () => {
    const workerHtml = renderToStaticMarkup(
      createElement(PublicWorkerMenu, {
        worker: { displayName: "Nguyễn Thế Vũ" },
        partner: null,
        loginEnabled: true,
        workerLoginEnabled: true,
        attendanceEnabled: true,
        showWorkMenu: true,
      }),
    );
    assert.match(workerHtml, /class="worker-work-menu-trigger[^"]*rounded-full[^"]*bg-surface[^"]*text-foreground/);
    assert.match(workerHtml, /class="worker-menu-trigger[^"]*rounded-full[^"]*bg-surface[^"]*text-foreground/);
    assert.match(workerHtml, /worker-menu-icon/);
    assert.match(workerHtml, /worker-menu-chevron/);

    const navMenuSrc = readRel("src/components/worker-portal/public-worker-nav.tsx");
    assert.match(navMenuSrc, /window\.addEventListener\("pointerdown",\s*onPointerDown\)/);
    assert.match(navMenuSrc, /window\.removeEventListener\("pointerdown",\s*onPointerDown\)/);
    assert.doesNotMatch(navMenuSrc, /window\.addEventListener\("mousedown"/);
    for (const classHook of [
      "worker-menu-icon",
      "worker-menu-chevron",
      "worker-menu-header",
      "worker-menu-role",
      "worker-menu-name",
      "worker-menu-divider",
      "worker-menu-item-icon",
      "worker-menu-logout",
      "worker-menu-error",
    ]) {
      assert.ok(navMenuSrc.includes(classHook), `missing semantic class hook ${classHook}`);
    }
  });
});

describe("WorkerAttendanceView read-only cross-project history & lookup", () => {
  const sampleShifts = [
    {
      event_id: "00000000-0000-4000-8000-000000000101",
      checkout_event_id: "00000000-0000-4000-8000-000000000102",
      project: "Công Ty Cổ Phần Heriz Vina",
      recorded_at: "2026-12-01T01:00:00Z",
      checkout_at: "2026-12-01T10:00:00Z",
      checkin_photo_state: "AVAILABLE",
      checkout_photo_state: "AVAILABLE",
      status: "COMPLETED",
    },
    {
      event_id: "00000000-0000-4000-8000-000000000201",
      checkout_event_id: null,
      project: "Công Ty TNHH ABC Bắc Ninh",
      recorded_at: "2026-09-15T01:00:00Z",
      checkout_at: null,
      checkin_photo_state: "EXPIRED",
      checkout_photo_state: "NONE",
      status: "MISSING_CHECKOUT",
    },
  ];

  it("renders cross-project history lookup without any punch form or file input", () => {
    const html = renderToStaticMarkup(
      createElement(WorkerAttendanceView, {
        initialState: {
          kind: "loaded",
          items: sampleShifts,
          hasMore: true,
          page: 1,
        },
      }),
    );

    assert.doesNotMatch(html, /type="file"/);
    assert.doesNotMatch(html, /target="_blank"/);
    assert.doesNotMatch(html, /Chấm công vào|Chấm công ra|Chấm Vào|Chấm Ra/);
    assert.match(html, /Công Ty Cổ Phần Heriz Vina/);
    assert.match(html, /Công Ty TNHH ABC Bắc Ninh/);
    assert.match(html, /<button[^>]*type="button"[^>]*>[\s\S]*Xem ảnh Vào/);
    assert.match(html, /<button[^>]*type="button"[^>]*>[\s\S]*Xem ảnh Ra/);
    assert.match(html, /Ảnh chấm công chỉ hiển thị trong 60 ngày\./);
    assert.match(html, /Tải thêm lượt cũ hơn/);
  });

  it("filterAttendanceShifts filters accurately across projects, status, and keyword", () => {
    assert.equal(
      filterAttendanceShifts(sampleShifts, { project: "Công Ty TNHH ABC Bắc Ninh" }).length,
      1,
    );
    assert.equal(
      filterAttendanceShifts(sampleShifts, { status: "COMPLETED" })[0]?.event_id,
      sampleShifts[0].event_id,
    );
    assert.equal(
      filterAttendanceShifts(sampleShifts, { query: "heriz" })[0]?.event_id,
      sampleShifts[0].event_id,
    );
    assert.equal(
      filterAttendanceShifts(sampleShifts, { query: "15/09/2026" })[0]?.event_id,
      sampleShifts[1].event_id,
    );
  });

  it("renders expired >60d shift cards with times/status and expired notice, and omits photo buttons (0 fetches)", () => {
    const expiredCheckoutShift = {
      event_id: "00000000-0000-4000-8000-000000000301",
      checkout_event_id: "00000000-0000-4000-8000-000000000302",
      project: "Công Ty Hết Hạn Ảnh Ra",
      recorded_at: "2026-09-10T01:00:00Z",
      checkout_at: "2026-09-10T10:00:00Z",
      checkin_photo_state: "NONE",
      checkout_photo_state: "EXPIRED",
      status: "COMPLETED",
    };

    const html = renderToStaticMarkup(
      createElement(WorkerAttendanceView, {
        initialState: {
          kind: "loaded",
          items: [sampleShifts[1], expiredCheckoutShift],
          hasMore: false,
          page: 1,
        },
        fetchPhoto: () => {
          throw new Error("fetchPhoto must not be called for expired shifts");
        },
      }),
    );

    assert.match(html, /Công Ty TNHH ABC Bắc Ninh/);
    assert.match(html, /Thiếu lượt Ra/);
    assert.match(html, /Công Ty Hết Hạn Ảnh Ra/);
    assert.match(html, /Đủ lượt/);
    assert.match(html, /10\/09\/2026/);
    assert.match(html, /Ảnh chấm công chỉ hiển thị trong 60 ngày\./);
    assert.doesNotMatch(html, /Xem ảnh Vào|Xem ảnh Ra/);
  });

  it("fetchWorkerAttendancePhoto handles 200 blob, 401/UNAUTHENTICATED, 410/EXPIRED, generic errors, and AbortError", async () => {
    const originalFetch = globalThis.fetch;
    const originalCreateObjectURL = globalThis.URL.createObjectURL;
    const calls = [];
    const createdBlobs = [];
    globalThis.URL.createObjectURL = (blob) => {
      createdBlobs.push(blob);
      return `blob:mock-${createdBlobs.length}`;
    };

    try {
      const controller = new AbortController();
      globalThis.fetch = async (url, init) => {
        calls.push({ url, init });
        return new Response(new Blob(["img-bytes"], { type: "image/jpeg" }), {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        });
      };
      const okResult = await fetchWorkerAttendancePhoto("evt/1", controller.signal);
      assert.deepEqual(okResult, { ok: true, objectUrl: "blob:mock-1" });
      assert.equal(calls[0].url, "/api/worker/attendance/photos/evt%2F1");
      assert.equal(calls[0].init.method, "GET");
      assert.equal(calls[0].init.credentials, "same-origin");
      assert.equal(calls[0].init.cache, "no-store");
      assert.equal(calls[0].init.signal, controller.signal);

      globalThis.fetch = async () => new Response(null, { status: 401 });
      assert.equal((await fetchWorkerAttendancePhoto("evt-401")).kind, "session_expired");

      globalThis.fetch = async () =>
        new Response(JSON.stringify({ code: "UNAUTHENTICATED" }), {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      assert.equal((await fetchWorkerAttendancePhoto("evt-json-401")).kind, "session_expired");

      globalThis.fetch = async () => new Response(null, { status: 410 });
      const expired410 = await fetchWorkerAttendancePhoto("evt-410");
      assert.deepEqual(expired410, {
        ok: false,
        kind: "expired",
        message: "Ảnh chấm công chỉ hiển thị trong 60 ngày.",
      });

      globalThis.fetch = async () =>
        new Response(JSON.stringify({ code: "WORKER_ATTENDANCE_PHOTO_EXPIRED" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      assert.equal((await fetchWorkerAttendancePhoto("evt-json-410")).kind, "expired");

      globalThis.fetch = async () => new Response("fail", { status: 500 });
      assert.equal((await fetchWorkerAttendancePhoto("evt-500")).kind, "error");

      globalThis.fetch = async () => {
        throw new DOMException("Aborted", "AbortError");
      };
      await assert.rejects(
        () => fetchWorkerAttendancePhoto("evt-abort"),
        (err) => err instanceof DOMException && err.name === "AbortError",
      );
    } finally {
      globalThis.fetch = originalFetch;
      globalThis.URL.createObjectURL = originalCreateObjectURL;
    }
  });

  it("supports on-demand photo popup, Vào/Ra switching, abort/revoke/stale-sequence safety, 410/401/retry states, focus restore, and filter/page preservation", async () => {
    const mountInteractiveAttendanceView = createInteractiveAttendanceMount();
    const originalRevokeObjectURL = globalThis.URL.revokeObjectURL;
    const revokedUrls = [];
    globalThis.URL.revokeObjectURL = (url) => {
      revokedUrls.push(url);
    };

    function createDeferred() {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    async function flush() {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    try {
      const requests = [];
      const historyCalls = [];
      const shiftPage1 = [
        {
          event_id: "evt-in-1",
          checkout_event_id: "evt-out-1",
          project: "Công Ty Cổ Phần Heriz Vina",
          recorded_at: "2026-12-01T18:00:00Z", // 01:00 on 02/12/2026 in Asia/Ho_Chi_Minh
          checkout_at: "2026-12-02T02:30:00Z",
          checkin_photo_state: "AVAILABLE",
          checkout_photo_state: "AVAILABLE",
          status: "COMPLETED",
        },
        sampleShifts[1],
      ];
      const shiftPage2 = [
        {
          event_id: "evt-in-2",
          checkout_event_id: null,
          project: "Công Ty Cổ Phần Heriz Vina",
          recorded_at: "2026-11-20T01:00:00Z",
          checkout_at: null,
          checkin_photo_state: "AVAILABLE",
          checkout_photo_state: "NONE",
          status: "OPEN",
        },
      ];

      const view = mountInteractiveAttendanceView({
        initialState: {
          kind: "loaded",
          items: shiftPage1,
          hasMore: true,
          page: 1,
        },
        fetchHistory: async (page) => {
          historyCalls.push(page);
          return { ok: true, data: { items: shiftPage2, has_more: false } };
        },
        fetchPhoto: (eventId, signal) => {
          const deferred = createDeferred();
          requests.push({ eventId, signal, deferred });
          return deferred.promise;
        },
      });

      // 1. On-demand fetch ONLY: 0 photo fetches on mount, no dialog open
      assert.equal(requests.length, 0);
      assert.equal(view.findByTestId("worker-attendance-photo-dialog"), null);

      // Apply search/project/status filters and load page 2 first to verify preservation on close
      const searchInput = view.findByTestId("attendance-search-input");
      searchInput.props.onChange({ target: { value: "heriz" } });
      const projectSelect = view.findByTestId("attendance-project-filter");
      projectSelect.props.onChange({ target: { value: "Công Ty Cổ Phần Heriz Vina" } });
      const statusSelect = view.findByTestId("attendance-status-filter");
      statusSelect.props.onChange({ target: { value: "ALL" } });
      const loadMoreBtn = view.findButtonByText("Tải thêm lượt cũ hơn");
      await loadMoreBtn.props.onClick();
      await flush();
      assert.deepEqual(historyCalls, [2]);
      assert.equal(view.findAll((el) => el.type === "li").length, 2);

      // 2. Click "Xem ảnh Vào" -> opens dialog, starts loading evt-in-1
      const focusCalls = [];
      const triggerButtonEl = {
        focus(opts) {
          focusCalls.push(opts);
        },
      };
      const checkinTrigger = view.findByTestId("view-checkin-photo-evt-in-1");
      checkinTrigger.props.onClick({ currentTarget: triggerButtonEl });

      assert.equal(requests.length, 1);
      assert.equal(requests[0].eventId, "evt-in-1");
      assert.equal(requests[0].signal.aborted, false);
      const dialog = view.findByTestId("worker-attendance-photo-dialog");
      assert.ok(dialog);
      assert.match(view.textOf(dialog), /Ảnh & chi tiết ca chấm công/);
      assert.match(view.textOf(dialog), /Đang tải ảnh chấm công…/);
      assert.ok(view.find((el) => el.props?.role === "status", dialog));

      // Verify metadata in popup (Dự án, Ngày ca in Asia/Ho_Chi_Minh, Giờ Vào, Giờ Ra, StatusBadge)
      const dialogText = view.textOf(dialog);
      assert.match(dialogText, /Dự án/);
      assert.match(dialogText, /Công Ty Cổ Phần Heriz Vina/);
      assert.match(dialogText, /Ngày ca/);
      assert.match(dialogText, /02\/12\/2026/);
      assert.match(dialogText, /Giờ Vào/);
      assert.match(dialogText, /Giờ Ra/);
      assert.match(dialogText, /Trạng thái/);
      assert.match(dialogText, /Đủ lượt/);

      // Segmented toggle buttons present with aria-pressed
      const tabIn = view.findByTestId("attendance-photo-switch-checkin");
      const tabOut = view.findByTestId("attendance-photo-switch-checkout");
      assert.equal(tabIn.props["aria-pressed"], true);
      assert.equal(tabOut.props["aria-pressed"], false);

      // 3. Switch to "Ảnh Ra" BEFORE "Ảnh Vào" finishes -> aborts evt-in-1, starts evt-out-1
      tabOut.props.onClick();
      assert.equal(requests[0].signal.aborted, true);
      assert.equal(requests.length, 2);
      assert.equal(requests[1].eventId, "evt-out-1");
      assert.equal(view.findByTestId("attendance-photo-switch-checkin").props["aria-pressed"], false);
      assert.equal(view.findByTestId("attendance-photo-switch-checkout").props["aria-pressed"], true);

      // Stale response for aborted evt-in-1 arrives late -> ignored and its objectUrl revoked
      requests[0].deferred.resolve({ ok: true, objectUrl: "blob:stale-in-1" });
      await flush();
      assert.ok(revokedUrls.includes("blob:stale-in-1"));
      assert.equal(view.find((el) => el.type === "img"), null);

      // Current response for evt-out-1 arrives -> displays <img alt="Ảnh chấm công Ra">
      requests[1].deferred.resolve({ ok: true, objectUrl: "blob:out-1" });
      await flush();
      const imgOut = view.find((el) => el.type === "img");
      assert.ok(imgOut);
      assert.equal(imgOut.props.src, "blob:out-1");
      assert.equal(imgOut.props.alt, "Ảnh chấm công Ra");

      // 4. Switch back to "Ảnh Vào" -> revokes blob:out-1, loads evt-in-1 -> displays <img alt="Ảnh chấm công Vào">
      view.findByTestId("attendance-photo-switch-checkin").props.onClick();
      assert.ok(revokedUrls.includes("blob:out-1"));
      assert.equal(requests.length, 3);
      assert.equal(requests[2].eventId, "evt-in-1");
      requests[2].deferred.resolve({ ok: true, objectUrl: "blob:in-1" });
      await flush();
      const imgIn = view.find((el) => el.type === "img");
      assert.equal(imgIn.props.src, "blob:in-1");
      assert.equal(imgIn.props.alt, "Ảnh chấm công Vào");

      // 5. Close popup -> revokes blob:in-1, restores focus with preventScroll:true, preserves filters & loaded page
      const currentDialog = view.findByTestId("worker-attendance-photo-dialog");
      currentDialog.props.onOpenChange(false);
      let closeEventPrevented = false;
      currentDialog.props.onCloseAutoFocus({
        preventDefault() {
          closeEventPrevented = true;
        },
      });
      assert.equal(closeEventPrevented, true);
      assert.deepEqual(focusCalls, [{ preventScroll: true }]);
      assert.ok(revokedUrls.includes("blob:in-1"));
      assert.equal(view.findByTestId("worker-attendance-photo-dialog"), null);
      assert.equal(view.findByTestId("attendance-search-input").props.value, "heriz");
      assert.equal(
        view.findByTestId("attendance-project-filter").props.value,
        "Công Ty Cổ Phần Heriz Vina",
      );
      assert.equal(view.findAll((el) => el.type === "li").length, 2);

      // 6. Re-open for shift 2 (only checkin AVAILABLE) -> no switcher, test error + retry -> 401 -> 410
      view.findByTestId("view-checkin-photo-evt-in-2").props.onClick({
        currentTarget: triggerButtonEl,
      });
      assert.equal(view.findByTestId("attendance-photo-switch-checkin"), null);
      assert.equal(view.findByTestId("attendance-photo-switch-checkout"), null);

      // Error -> shows "Thử tải lại"
      requests[3].deferred.resolve({
        ok: false,
        kind: "error",
        message: "Chưa tải được ảnh chấm công. Vui lòng thử lại.",
      });
      await flush();
      const retryBtn = view.findButtonByText("Thử tải lại");
      assert.ok(retryBtn);

      // Click "Thử tải lại" -> 401 session_expired -> shows "Đăng nhập lại" link to /login?next=/worker/attendance
      retryBtn.props.onClick();
      assert.equal(requests.length, 5);
      requests[4].deferred.resolve({
        ok: false,
        kind: "session_expired",
        message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
      });
      await flush();
      const reloginLink = view.find((el) => el.type === "a" && /Đăng nhập lại/.test(view.textOf(el)));
      assert.ok(reloginLink);
      assert.equal(reloginLink.props.href, "/login?next=/worker/attendance");

      // Re-open and get 410 expired -> exact 60-day message inside popup and NO retry button
      view.findByTestId("worker-attendance-photo-dialog").props.onOpenChange(false);
      view.findByTestId("view-checkin-photo-evt-in-2").props.onClick({
        currentTarget: triggerButtonEl,
      });
      requests[5].deferred.resolve({
        ok: false,
        kind: "expired",
        message: "Ảnh chấm công chỉ hiển thị trong 60 ngày.",
      });
      await flush();
      const expiredDialog = view.findByTestId("worker-attendance-photo-dialog");
      assert.match(view.textOf(expiredDialog), /Ảnh chấm công chỉ hiển thị trong 60 ngày\./);
      assert.equal(view.findButtonByText("Thử tải lại"), null);

      // Unmount while a new request is loading -> aborts request cleanly
      view.findByTestId("worker-attendance-photo-dialog").props.onOpenChange(false);
      view.findByTestId("view-checkin-photo-evt-in-2").props.onClick({
        currentTarget: triggerButtonEl,
      });
      assert.equal(requests[6].signal.aborted, false);
      view.unmount();
      assert.equal(requests[6].signal.aborted, true);
    } finally {
      globalThis.URL.revokeObjectURL = originalRevokeObjectURL;
    }
  });
});

function createInteractiveAttendanceMount() {
  const cjsRequire = Module.createRequire(path.join(repoRoot, "package.json"));
  let activeInstance = null;

  function equalDeps(prev, next) {
    return (
      Array.isArray(prev) &&
      Array.isArray(next) &&
      prev.length === next.length &&
      prev.every((value, idx) => Object.is(value, next[idx]))
    );
  }

  const reactShim = {
    __esModule: true,
    Fragment: "Fragment",
    useState(initial) {
      const instance = activeInstance;
      const index = instance.cursor++;
      if (!instance.slots[index]) {
        instance.slots[index] = {
          value: typeof initial === "function" ? initial() : initial,
        };
      }
      const slot = instance.slots[index];
      const setter = (next) => {
        if (instance.unmounted) return;
        const computed = typeof next === "function" ? next(slot.value) : next;
        if (!Object.is(computed, slot.value)) {
          slot.value = computed;
          instance.render();
        }
      };
      return [slot.value, setter];
    },
    useRef(initial) {
      const instance = activeInstance;
      const index = instance.cursor++;
      if (!instance.slots[index]) {
        instance.slots[index] = { current: initial };
      }
      return instance.slots[index];
    },
    useMemo(factory, deps) {
      const instance = activeInstance;
      const index = instance.cursor++;
      const slot = instance.slots[index];
      if (!slot || deps === undefined || !equalDeps(slot.deps, deps)) {
        const value = factory();
        instance.slots[index] = { deps, value };
        return value;
      }
      return slot.value;
    },
    useCallback(fn, deps) {
      return reactShim.useMemo(() => fn, deps);
    },
    useEffect(effect, deps) {
      const instance = activeInstance;
      const index = instance.cursor++;
      const prev = instance.slots[index];
      if (!prev || deps === undefined || !equalDeps(prev.deps, deps)) {
        const slot = {
          deps,
          cleanup: prev?.cleanup ?? null,
          setupFn: effect,
          cleanupRegistered: false,
        };
        instance.slots[index] = slot;
        instance.pendingEffects.push(() => {
          if (typeof slot.cleanup === "function") {
            const runCleanup = slot.cleanup;
            slot.cleanup = null;
            runCleanup();
          }
          if (instance.unmounted) return;
          const cleanup = slot.setupFn();
          slot.cleanup = typeof cleanup === "function" ? cleanup : null;
          if (!slot.cleanupRegistered) {
            slot.cleanupRegistered = true;
            instance.cleanups.add(() => {
              if (typeof slot.cleanup === "function") {
                const fn = slot.cleanup;
                slot.cleanup = null;
                fn();
              }
            });
          }
        });
      } else {
        prev.setupFn = effect;
      }
    },
  };

  function jsx(type, props, key) {
    return { type, props: props ?? {}, key: key ?? null };
  }

  function FormDialogStub({
    open,
    onOpenChange,
    title,
    description,
    descriptionId,
    onCloseAutoFocus,
    children,
    dataTestId,
  }) {
    if (!open) return null;
    return jsx("div", {
      role: "dialog",
      "data-testid": dataTestId,
      "aria-describedby": descriptionId,
      onCloseAutoFocus,
      onOpenChange,
      children: [
        jsx("h2", { children: title }),
        description ? jsx("p", { id: descriptionId, children: description }) : null,
        jsx("button", {
          type: "button",
          "aria-label": "Đóng hộp thoại",
          onClick: () => onOpenChange(false),
          children: "×",
        }),
        children,
      ],
    });
  }

  function expandNode(node) {
    if (node == null || typeof node === "boolean") return null;
    if (Array.isArray(node)) return node.map(expandNode);
    if (typeof node !== "object" || !("type" in node)) return node;
    let current = node;
    while (typeof current?.type === "function") {
      current = current.type(current.props);
      if (current == null || typeof current === "boolean") return null;
      if (Array.isArray(current)) return current.map(expandNode);
    }
    if (current && typeof current === "object" && current.props) {
      return {
        ...current,
        props: {
          ...current.props,
          children: expandNode(current.props.children),
        },
      };
    }
    return current;
  }

  function walk(node, visit) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child, visit);
      return;
    }
    visit(node);
    if (node.props?.children !== undefined) {
      walk(node.props.children, visit);
    }
  }

  function textOf(node) {
    if (node == null || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(textOf).join(" ");
    if (typeof node === "object" && node.props) return textOf(node.props.children);
    return "";
  }

  const originalLoad = Module._load;
  const originalTsExt = Module._extensions[".ts"];
  const originalTsxExt = Module._extensions[".tsx"];

  let LoadedView;
  try {
    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === "react") return reactShim;
      if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (request === "next/link") {
        return {
          __esModule: true,
          default: ({ href, children, ...props }) =>
            jsx("a", { href: typeof href === "string" ? href : String(href), ...props, children }),
        };
      }
      if (request === "next/navigation") {
        return { usePathname: () => "/worker/attendance" };
      }
      if (request === "lucide-react") {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              return () => jsx("svg", { "data-icon": String(prop) });
            },
          },
        );
      }
      if (request === "@/components/ui/form-dialog") {
        return { __esModule: true, FormDialog: FormDialogStub };
      }
      if (request.startsWith("@/")) {
        const target = resolveCandidatePath(path.join(repoRoot, "src", request.slice(2)));
        if (target) return originalLoad.call(this, target, parent, isMain);
      }
      if (
        (request.startsWith("./") || request.startsWith("../")) &&
        parent?.filename
      ) {
        const target = resolveCandidatePath(
          path.resolve(path.dirname(parent.filename), request),
        );
        if (target) return originalLoad.call(this, target, parent, isMain);
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    for (const ext of [".ts", ".tsx"]) {
      Module._extensions[ext] = (mod, filename) => {
        const source = readFileSync(filename, "utf8");
        const compiled = ts.transpileModule(source, {
          fileName: filename,
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            moduleResolution: ts.ModuleResolutionKind.NodeJs,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
            esModuleInterop: true,
          },
        });
        mod._compile(compiled.outputText, filename);
      };
    }

    const viewPath = path.join(
      repoRoot,
      "src/components/worker-portal/worker-attendance-view.tsx",
    );
    delete cjsRequire.cache[viewPath];
    LoadedView = cjsRequire(viewPath).WorkerAttendanceView;
    delete cjsRequire.cache[viewPath];
  } finally {
    Module._load = originalLoad;
    Module._extensions[".ts"] = originalTsExt;
    Module._extensions[".tsx"] = originalTsxExt;
  }

  return function mount(props) {
    const instance = {
      slots: [],
      cursor: 0,
      pendingEffects: [],
      cleanups: new Set(),
      tree: null,
      unmounted: false,
      render() {
        if (instance.unmounted) return;
        instance.cursor = 0;
        instance.pendingEffects = [];
        activeInstance = instance;
        let rawTree;
        try {
          rawTree = LoadedView(props);
        } finally {
          activeInstance = null;
        }
        instance.tree = expandNode(rawTree);
        for (const runEffect of instance.pendingEffects) {
          runEffect();
        }
      },
      findAll(predicate, root = instance.tree) {
        const matches = [];
        walk(root, (node) => {
          if (predicate(node)) matches.push(node);
        });
        return matches;
      },
      find(predicate, root = instance.tree) {
        return instance.findAll(predicate, root)[0] ?? null;
      },
      findByTestId(testId, root = instance.tree) {
        return instance.find((node) => node.props?.["data-testid"] === testId, root);
      },
      findButtonByText(text, root = instance.tree) {
        return instance.find(
          (node) => node.type === "button" && textOf(node).includes(text),
          root,
        );
      },
      textOf,
      unmount() {
        if (instance.unmounted) return;
        instance.unmounted = true;
        for (const cleanup of instance.cleanups) {
          cleanup();
        }
        instance.cleanups.clear();
      },
    };
    instance.render();
    return instance;
  };
}

describe("WorkerSalaryAdvancesWorkspace", () => {
  const sampleData = {
    worker_account_id: "55555555-5555-4555-8555-555555555555",
    page: 1,
    page_size: 25,
    total: 2,
    month: null,
    available_months: ["2026-12", "2026-11"],
    summary: {
      total_count: 2,
      approved_count: 1,
      approved_amount_vnd: "1500000",
      disbursed_count: 1,
      disbursed_amount_vnd: "1500000",
      pending_count: 1,
      this_month_amount_vnd: "1500000",
    },
    items: [
      {
        request_id: "1a2b3c4d-1111-4111-8111-000000000001",
        voucher_code: "UL-1A2B3C4D",
        worker_entry_id: "10000000-0000-4000-8000-000000000101",
        employee_code: "NV001",
        project_id: "PROJ_A",
        project_name: "Dự án A",
        requested_amount_vnd: "1500000",
        payment_method: "CASH",
        request_state: "APPROVED",
        evidence_review_state: "REVIEWED",
        is_disbursed: true,
        disbursed_at: "2026-12-20T09:30:00.000000Z",
        decided_at: "2026-12-20T08:00:00.000000Z",
        created_at: "2026-12-20T07:15:00.000000Z",
        effective_date: "2026-12-20",
        evidence_photos: [
          {
            version: 2,
            evidence_kind: "CASH_HANDOVER_PHOTO",
            mime_type: "image/jpeg",
            size_bytes: 245120,
            uploaded_at: "2026-12-20T09:20:00.000000Z",
            preview_url:
              "/api/worker/salary-advances/1a2b3c4d-1111-4111-8111-000000000001/evidence/2/preview",
          },
        ],
      },
      {
        request_id: "2b3c4d5e-2222-4222-8222-000000000002",
        voucher_code: "UL-2B3C4D5E",
        worker_entry_id: "10000000-0000-4000-8000-000000000101",
        employee_code: "NV001",
        project_id: "PROJ_A",
        project_name: "Dự án A",
        requested_amount_vnd: "500000",
        payment_method: "BANK_TRANSFER",
        request_state: "OPEN",
        evidence_review_state: "NOT_UPLOADED",
        is_disbursed: false,
        disbursed_at: null,
        decided_at: null,
        created_at: "2026-12-22T07:15:00.000000Z",
        effective_date: "2026-12-22",
        evidence_photos: [],
      },
    ],
  };

  it("formats VND currency and month labels cleanly", () => {
    assert.equal(formatSalaryAdvanceVnd("1500000"), "1.500.000 ₫");
    assert.equal(formatSalaryAdvanceVnd("0"), "0 ₫");
    assert.equal(formatSalaryAdvanceMonthVi("2026-12"), "Tháng 12/2026");
  });

  it("renders loading, empty, error, and live KPI + request cards + evidence thumbnails without leaking internal notes", () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(WorkerSalaryAdvancesWorkspace, {
        initialState: { kind: "loading" },
      }),
    );
    assert.match(loadingHtml, /Đang tải lịch sử ứng lương/);

    const emptyHtml = renderToStaticMarkup(
      createElement(WorkerSalaryAdvancesWorkspace, {
        initialState: {
          kind: "loaded",
          data: {
            ...sampleData,
            total: 0,
            available_months: [],
            summary: {
              total_count: 0,
              approved_count: 0,
              approved_amount_vnd: "0",
              disbursed_count: 0,
              disbursed_amount_vnd: "0",
              pending_count: 0,
              this_month_amount_vnd: "0",
            },
            items: [],
          },
        },
      }),
    );
    assert.match(emptyHtml, /Chưa có phiếu tạm ứng lương/);

    const loadedHtml = renderToStaticMarkup(
      createElement(WorkerSalaryAdvancesWorkspace, {
        initialState: { kind: "loaded", data: sampleData },
      }),
    );
    assert.match(loadedHtml, /Tổng đã nhận ứng/);
    assert.match(loadedHtml, /Đã duyệt/);
    assert.match(loadedHtml, /Tháng này/);
    assert.match(loadedHtml, /Chờ xử lý/);
    assert.match(loadedHtml, /UL-1A2B3C4D/);
    assert.match(loadedHtml, /UL-2B3C4D5E/);
    assert.match(loadedHtml, /1\.500\.000 ₫/);
    assert.match(loadedHtml, /500\.000 ₫/);
    assert.match(loadedHtml, /Đã nhận ứng/);
    assert.match(loadedHtml, /Chờ duyệt/);
    assert.match(loadedHtml, /Tiền mặt/);
    assert.match(loadedHtml, /Chuyển khoản/);
    assert.match(
      loadedHtml,
      /\/api\/worker\/salary-advances\/1a2b3c4d-1111-4111-8111-000000000001\/evidence\/2\/preview/,
    );
    assert.doesNotMatch(loadedHtml, /Chờ triển khai/);
    assert.doesNotMatch(
      loadedHtml,
      /initial_content|decision_note|disbursed_note|evidence_review_note/i,
    );

    const errState = resolveWorkerSalaryAdvancesLoadState({
      ok: false,
      kind: "network_error",
      code: "NETWORK_ERROR",
      status: 0,
      message: "Lỗi kết nối mạng",
    });
    assert.equal(errState.kind, "network_error");
  });

  it("wires /worker/salary-advances page to WorkerSalaryAdvancesWorkspace", () => {
    const pageSrc = readRel("src/app/worker/salary-advances/page.tsx");
    assert.match(pageSrc, /WorkerSalaryAdvancesWorkspace/);
    assert.doesNotMatch(pageSrc, /Chờ triển khai/);
  });
});
