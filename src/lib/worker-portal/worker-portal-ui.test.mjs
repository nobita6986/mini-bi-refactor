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

const VIRTUAL_NEXT_LINK = pathToFileURL(
  path.join(repoRoot, "__virtual_next_link__.mjs"),
).href;
const VIRTUAL_NEXT_NAV = pathToFileURL(
  path.join(repoRoot, "__virtual_next_navigation__.mjs"),
).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/link") {
      return { url: VIRTUAL_NEXT_LINK, shortCircuit: true };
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
    if (url === VIRTUAL_NEXT_NAV) {
      return {
        format: "module",
        source: `
          export function usePathname() { return "/worker/profile"; }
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

const { WORKER_PORTAL_UAT_FIXTURES } = await import(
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
  filterVerifiedWorkerEpisodes,
  resolveWorkerHistoryLoadState,
} = await import("@/components/worker-portal/worker-history-view");
const {
  WorkerAccountView,
  resolveWorkerAccountSummaryState,
} = await import("@/components/worker-portal/worker-account-view");

describe("WorkerPortalShell navigation & mobile-first layout", () => {
  it("renders exactly 3 Wave 1 tabs when attendanceEnabled=false and adds Chấm công only when attendanceEnabled=true", () => {
    const wave1Tabs = getWorkerPortalTabs(false);
    assert.deepEqual(
      wave1Tabs.map((tab) => [tab.label, tab.href]),
      [
        ["Hồ sơ của tôi", "/worker/profile"],
        ["Lịch sử làm việc", "/worker/history"],
        ["Tài khoản", "/worker/account"],
      ],
    );

    const wave2Tabs = getWorkerPortalTabs(true);
    assert.deepEqual(
      wave2Tabs.map((tab) => [tab.label, tab.href]),
      [
        ["Hồ sơ của tôi", "/worker/profile"],
        ["Lịch sử làm việc", "/worker/history"],
        ["Tài khoản", "/worker/account"],
        ["Chấm công", "/worker/attendance"],
      ],
    );

    const htmlWave1 = renderToStaticMarkup(
      createElement(
        WorkerPortalShell,
        { title: "Hồ sơ của tôi", activeTab: "profile", attendanceEnabled: false },
        createElement("div", null, "Body"),
      ),
    );
    assert.match(htmlWave1, /href="\/worker\/profile"/);
    assert.match(htmlWave1, /href="\/worker\/history"/);
    assert.match(htmlWave1, /href="\/worker\/account"/);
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
  it("renders read-only profile with all masked fields, employment/account badges, and bank summary", () => {
    const profile =
      WORKER_PORTAL_UAT_FIXTURES.scenario5ReadonlyProfileMultiEpisode.profile;
    const state = resolveWorkerProfileLoadState({ ok: true, data: profile });
    assert.equal(state.kind, "loaded");

    const html = renderToStaticMarkup(
      createElement(WorkerProfileView, { initialState: state }),
    );

    assert.match(html, /Chỉ đọc/);
    assert.match(html, /Hồ sơ chỉ đọc/);
    assert.match(html, /liên hệ quản lý dự án hoặc bộ phận nhân sự/i);
    assert.doesNotMatch(html, /<input\b|<textarea\b|<select\b/i);

    assert.match(html, /Nguyễn Văn Mẫu 01/);
    assert.match(html, /hrp-2026-900001/);
    assert.match(html, /••••••••1234/);
    assert.match(html, /Nam/);
    assert.match(html, /••\/••\/1995/);
    assert.match(html, /••••••0901/);
    assert.match(html, /Đang làm việc/);
    assert.match(html, /Khuyến nghị đổi mật khẩu/);
    assert.match(html, /Dự án Mẫu Bắc 2/);
    assert.match(html, /01\/10\/2026/);
    assert.match(html, /Thời vụ/);
    assert.match(html, /Vietcombank/);
    assert.match(html, /NGUYEN VAN MAU 01/);
    assert.match(html, /••••••7890/);
  });

  it("handles loading, empty, network_error, session_expired, and forbidden states cleanly", () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(WorkerProfileView, { initialState: { kind: "loading" } }),
    );
    assert.match(loadingHtml, /Đang tải hồ sơ người lao động/);

    const emptyState = resolveWorkerProfileLoadState({
      ok: false,
      kind: "disabled",
      code: "ENTRY_NOT_FOUND",
      status: 404,
      message: "Không tìm thấy",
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
      message: "Không thể kết nối máy chủ.",
    });
    assert.equal(netState.kind, "network_error");
    const netHtml = renderToStaticMarkup(
      createElement(WorkerProfileView, { initialState: netState }),
    );
    assert.match(netHtml, /Thử lại/);

    const expiredState = resolveWorkerProfileLoadState(
      WORKER_PORTAL_UAT_FIXTURES.scenario6SessionExpired.sessionExpiredError,
    );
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
      message: "Bạn không có quyền thực hiện thao tác này.",
    });
    assert.equal(forbiddenState.kind, "forbidden");
    const forbiddenHtml = renderToStaticMarkup(
      createElement(WorkerProfileView, { initialState: forbiddenState }),
    );
    assert.match(forbiddenHtml, /Không có quyền truy cập/);
  });
});

describe("WorkerHistoryView verified multi-episode & project transfer rendering", () => {
  it("filters out unverified episodes and renders multiple verified episodes with project transfers", () => {
    const fixtureHistory =
      WORKER_PORTAL_UAT_FIXTURES.scenario5ReadonlyProfileMultiEpisode.history;
    const mixedEpisodes = [
      ...fixtureHistory.episodes,
      {
        entry_id: "00000000-0000-4000-8000-000000009999",
        employee_code: "hrp-unverified-001",
        project_display: "Dự án Chưa Xác Minh",
        labor_type_display: "Thời vụ",
        first_work_date: "2026-11-15",
        leave_date: null,
        status: "UNCONFIRMED",
        verified: false,
      },
    ];

    const filtered = filterVerifiedWorkerEpisodes(mixedEpisodes);
    assert.equal(filtered.length, 2);
    assert.equal(
      filtered.some((ep) => ep.employee_code === "hrp-unverified-001"),
      false,
    );

    const state = resolveWorkerHistoryLoadState({
      ok: true,
      data: { episodes: mixedEpisodes, total_episodes: 3 },
    });
    assert.equal(state.kind, "loaded");

    const html = renderToStaticMarkup(
      createElement(WorkerHistoryView, { initialState: state }),
    );
    assert.match(html, /Tổng cộng 2 đợt làm việc đã xác minh/);
    assert.match(html, /Dự án Mẫu Bắc 2/);
    assert.match(html, /hrp-2026-900001/);
    assert.match(html, /01\/10\/2026 → Đến nay/);
    assert.match(html, /Mốc chuyển dự án \(1\)/);
    assert.match(html, /Dự án Mẫu Bắc 1/);
    assert.match(html, /Dự án Mẫu Đông/);
    assert.match(html, /hrp-2025-800045/);
    assert.match(html, /01\/06\/2025 → 30\/04\/2026/);
    assert.match(html, /Đã nghỉ/);
    assert.doesNotMatch(html, /Dự án Chưa Xác Minh/);
  });

  it("renders UNCONFIRMED verified episode as 'Chờ xác nhận' and handles empty / error states", () => {
    const unconfirmedState = resolveWorkerHistoryLoadState({
      ok: true,
      data: {
        total_episodes: 1,
        episodes: [
          {
            entry_id: "00000000-0000-4000-8000-000000001099",
            employee_code: "hrp-2026-900099",
            project_display: "Dự án Chờ Xác Nhận",
            labor_type_display: null,
            first_work_date: "2026-11-01",
            leave_date: null,
            status: "UNCONFIRMED",
            verified: true,
          },
        ],
      },
    });
    const unconfirmedHtml = renderToStaticMarkup(
      createElement(WorkerHistoryView, { initialState: unconfirmedState }),
    );
    assert.match(unconfirmedHtml, /Chờ xác nhận/);

    const emptyWhenUnverifiedOnly = resolveWorkerHistoryLoadState({
      ok: true,
      data: {
        total_episodes: 1,
        episodes: [
          {
            entry_id: "00000000-0000-4000-8000-000000001100",
            employee_code: "hrp-2026-900100",
            project_display: "Ẩn",
            labor_type_display: null,
            first_work_date: "2026-11-01",
            leave_date: null,
            status: "ON",
            verified: false,
          },
        ],
      },
    });
    assert.equal(emptyWhenUnverifiedOnly.kind, "empty");
    const emptyHtml = renderToStaticMarkup(
      createElement(WorkerHistoryView, { initialState: emptyWhenUnverifiedOnly }),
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
    const afterChange =
      WORKER_PORTAL_UAT_FIXTURES.scenario7VoluntaryPasswordChange.profileAfterChange;
    const readyState = resolveWorkerAccountSummaryState({
      ok: true,
      data: afterChange,
    });
    assert.equal(readyState.kind, "ready");
    if (readyState.kind === "ready") {
      assert.equal(readyState.maskedCccd, "••••••••1234");
      assert.equal(readyState.accountState, "ACTIVE");
    }

    const html = renderToStaticMarkup(
      createElement(WorkerAccountView, { initialState: readyState }),
    );
    assert.match(html, /••••••••1234/);
    assert.match(html, /Đang hoạt động/);
    assert.match(html, /Gợi ý bảo mật khi dùng điện thoại chung/);
    assert.match(html, /Đổi mật khẩu tự nguyện/);
    assert.match(html, /name="currentPassword"/);
    assert.match(html, /name="newPassword"/);
    assert.match(html, /name="confirmPassword"/);
    assert.doesNotMatch(html, /Vui lòng nhập mật khẩu khởi tạo do quản trị viên cung cấp/);

    const expiredAccount = resolveWorkerAccountSummaryState(
      WORKER_PORTAL_UAT_FIXTURES.scenario6SessionExpired.sessionExpiredError,
    );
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
    assert.match(layoutSrc, /<AppShell actor=\{actor\}>/);

    const pageSrcs = [
      "src/app/worker/page.tsx",
      "src/app/worker/profile/page.tsx",
      "src/app/worker/history/page.tsx",
      "src/app/worker/account/page.tsx",
      "src/app/worker/attendance/page.tsx",
    ].map((rel) => [rel, readRel(rel)]);

    for (const [rel, src] of pageSrcs) {
      assert.match(src, /decideWorkerPortalPageAccess/, `${rel} must call decideWorkerPortalPageAccess`);
      assert.match(src, /case "NOT_FOUND":\s*notFound\(\)/, `${rel} must call notFound()`);
      assert.match(src, /case "REDIRECT_LOGIN":\s*redirect\("\/login\?next=/, `${rel} must redirect to /login`);
      assert.match(src, /case "ACCOUNT_UNAVAILABLE":\s*return <AccountUnavailable \/>/, `${rel} must handle ACCOUNT_UNAVAILABLE`);
      assert.match(src, /case "TEMPORARY_UNAVAILABLE":\s*return <TemporaryUnavailable \/>/, `${rel} must handle TEMPORARY_UNAVAILABLE`);
      assert.match(src, /case "WORKER_FORBIDDEN":\s*return <AccessDenied \/>/, `${rel} must block non-worker actors`);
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
      "src/components/worker-portal/worker-portal-shell.tsx",
      "src/components/worker-portal/worker-profile-view.tsx",
      "src/components/worker-portal/worker-history-view.tsx",
      "src/components/worker-portal/worker-account-view.tsx",
    ];
    for (const rel of uiFiles) {
      const src = readRel(rel);
      assert.doesNotMatch(src, /\b\d{12}\b/, `${rel} must not contain raw 12-digit CCCD`);
      assert.doesNotMatch(src, /default_password|initial_password|raw_password/i, `${rel} must not reference default/raw password fields`);
      assert.doesNotMatch(src, /localStorage|sessionStorage/, `${rel} must not persist state in web storage`);
    }
  });
});
