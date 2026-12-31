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

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/link") {
      return nextResolve("next/link.js", context);
    }
    if (specifier === "next/navigation") {
      return nextResolve("next/navigation.js", context);
    }
    if (specifier.startsWith("@/")) {
      const target = resolveCandidatePath(path.join(repoRoot, "src", specifier.slice(2)));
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
    if (url.endsWith(".module.css")) {
      return {
        format: "module",
        source: "export default new Proxy({}, { get: (_, prop) => String(prop) });",
        shortCircuit: true,
      };
    }
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      let sourceText = readFileSync(filePath, "utf8");
      if (url.endsWith("/src/components/ui/form-dialog.tsx")) {
        sourceText = sourceText.replace(
          'import { Dialog } from "radix-ui";',
          `import { createElement, Fragment } from "react";
const Dialog = {
  Root: ({ open, children }: any) => (open ? createElement(Fragment, null, children) : null),
  Trigger: ({ children }: any) => createElement(Fragment, null, children),
  Portal: ({ children }: any) => createElement(Fragment, null, children),
  Overlay: (props: any) => createElement("div", props),
  Content: ({ onCloseAutoFocus, onEscapeKeyDown, onPointerDownOutside, onInteractOutside, ...props }: any) =>
    createElement("div", { role: "dialog", ...props }),
  Title: (props: any) => createElement("h2", props),
  Description: (props: any) => createElement("p", props),
  Close: ({ children }: any) => createElement(Fragment, null, children),
};`,
        );
      }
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

const uiModel = await import(
  "@/components/worker-notifications/worker-notifications-ui-model"
);
const { NotificationMobilePreview } = await import(
  "@/components/worker-notifications/notification-mobile-preview"
);
const { CampaignComposerDialog } = await import(
  "@/components/worker-notifications/campaign-composer-dialog"
);
const { WorkerNotificationsWorkspace } = await import(
  "@/components/worker-notifications/worker-notifications-workspace"
);

const CAMPAIGN_SENT_ID = "11111111-1111-4111-8111-111111111111";
const CAMPAIGN_SCHED_ID = "22222222-2222-4222-8222-222222222222";
const PROVINCE_BN_ID = "33333333-3333-4333-8333-333333333333";

function makeCampaign(overrides = {}) {
  return {
    campaign_id: CAMPAIGN_SENT_ID,
    title: "Tuyển gấp 100 CN Điện tử Bắc Ninh",
    body: "Thu nhập 11 - 14 triệu/tháng · Làm việc tại KCN Quế Võ · Chuyên cần 500k",
    category: "HOT_JOB",
    image_url: "https://cdn.example.com/banner-bn.jpg",
    cta_label: "Xem việc & Ứng tuyển",
    deep_link_path: "/viec-lam/dien-tu-bac-ninh",
    linked_post_id: "44444444-4444-4444-8444-444444444444",
    linked_post_customer_name: "Công ty Điện tử Bắc Ninh",
    linked_post_slug: "dien-tu-bac-ninh",
    target_audience: {
      segment: "ALL",
      province_ids: [PROVINCE_BN_ID],
    },
    status: "SENT",
    scheduled_at: null,
    sent_at: "2026-12-30T04:45:00.000Z",
    expires_at: null,
    target_count: 1000,
    sent_count: 980,
    failed_count: 20,
    open_count: 245,
    apply_count: 42,
    ctr_percent: 25.0,
    idempotency_key: "wn-test-idem-1",
    created_by_app_user_id: "55555555-5555-4555-8555-555555555555",
    created_by_display_name: "Nguyễn Tuyển Dụng",
    last_error: null,
    version: 3,
    created_at: "2026-12-30T04:30:00.000Z",
    updated_at: "2026-12-30T04:46:00.000Z",
    ...overrides,
  };
}

describe("BI Web Admin CMS — Thông báo App Việc làm UI", () => {
  it("enforces Server Component page/layout guards, separate Tuyển dụng nav group, and zero hardcoded brand leaks", () => {
    const pageSrc = readRel("src/app/worker-notifications/page.tsx");
    const layoutSrc = readRel("src/app/worker-notifications/layout.tsx");
    const appShellSrc = readRel("src/components/app-shell/app-shell.tsx");
    const desktopNavSrc = readRel("src/components/app-shell/desktop-nav.tsx");
    const mobileNavSrc = readRel("src/components/app-shell/mobile-nav.tsx");
    const sidebarNavSrc = readRel("src/components/app-shell/sidebar-nav.tsx");
    const registrySrc = readRel("src/lib/navigation/registry.ts");

    assert.match(pageSrc, /export const dynamic = "force-dynamic"/);
    assert.match(pageSrc, /await connection\(\)/);
    assert.match(pageSrc, /DIRECT_ENTRY_API_ENABLED !== "true"/);
    assert.match(pageSrc, /resolveActorForRequest\(\)\.catch\(\(\) => null\)/);
    assert.match(pageSrc, /resolveWorkerNotificationsAccessForRequest\(\)/);
    assert.match(pageSrc, /redirect\("\/login\?next=%2Fworker-notifications"\)/);
    assert.match(pageSrc, /<WorkerNotificationsWorkspace \/>/);

    assert.match(layoutSrc, /export const dynamic = "force-dynamic"/);
    assert.match(layoutSrc, /resolveNavActorForAppShell/);
    assert.match(layoutSrc, /<AppShell actor=\{actor\}>\{children\}<\/AppShell>/);

    assert.match(registrySrc, /id:\s*"worker-notifications"/);
    assert.match(registrySrc, /label:\s*"Thông báo App Việc làm"/);
    assert.match(registrySrc, /path:\s*"\/worker-notifications"/);
    assert.match(registrySrc, /group:\s*"recruitment"/);
    assert.match(appShellSrc, /"worker-notifications"/);
    assert.match(desktopNavSrc, /"worker-notifications":\s*BellRing/);
    assert.match(mobileNavSrc, /"worker-notifications":\s*BellRing/);
    assert.match(sidebarNavSrc, /"worker-notifications":\s*BellRing/);

    // Verify white-label compliance across all worker-notifications UI files
    const brandLeakRe = /hr\s*partner|\bHRP\b|0366[\s.-]?060[\s.-]?116|0366060116/i;
    for (const rel of [
      "src/app/worker-notifications/page.tsx",
      "src/app/worker-notifications/layout.tsx",
      "src/components/worker-notifications/worker-notifications-ui-model.ts",
      "src/components/worker-notifications/notification-mobile-preview.tsx",
      "src/components/worker-notifications/hot-job-picker-panel.tsx",
      "src/components/worker-notifications/campaign-composer-dialog.tsx",
      "src/components/worker-notifications/worker-notifications-workspace.tsx",
    ]) {
      const content = readRel(rel);
      assert.equal(brandLeakRe.test(content), false, `Found brand leak in ${rel}`);
    }
  });

  it("pure UI model: Hot Job auto-fill, audience estimate formatting, quiet hours detection, and form validation", () => {
    const draft = uiModel.buildCampaignDraftFromHotJob({
      brief_id: "44444444-4444-4444-8444-444444444444",
      project_id: "PROJ_BN_01",
      customer_name: "Công ty Điện tử ABC",
      manufacturing_industry: "Điện tử",
      job_description: "Lắp ráp linh kiện điện tử",
      province_id: PROVINCE_BN_ID,
      province_code: "BN",
      province_name: "Bắc Ninh",
      industrial_park_name: "KCN Quế Võ",
      public_slug: "cong-ty-dien-tu-abc",
      deep_link_path: "/viec-lam/cong-ty-dien-tu-abc",
      cover_image_url: "https://cdn.example.com/abc.jpg",
      average_income_min_vnd: 11_000_000,
      average_income_max_vnd: 14_500_000,
      base_salary_vnd: 6_500_000,
      attendance_bonus_vnd: 500_000,
      other_benefits: "Hỗ trợ ký túc xá, xe đưa đón",
      expected_headcount: 150,
    });

    assert.equal(draft.category, "HOT_JOB");
    assert.equal(draft.deep_link_path, "/viec-lam/cong-ty-dien-tu-abc");
    assert.equal(draft.image_url, "https://cdn.example.com/abc.jpg");
    assert.equal(draft.linked_post_id, "44444444-4444-4444-8444-444444444444");
    assert.match(draft.title, /Công ty Điện tử ABC/);
    assert.match(draft.title, /Bắc Ninh/);
    assert.match(draft.body, /11 triệu – 14\.5 triệu\/tháng/);
    assert.match(draft.body, /KCN Quế Võ/);
    assert.match(draft.body, /500k/);

    // Audience estimate line
    assert.equal(
      uiModel.formatAudienceEstimateLine({
        total_devices: 150,
        android_count: 100,
        ios_count: 50,
        capped_today_count: 10,
        eligible_count: 140,
        eligible_android_count: 95,
        eligible_ios_count: 45,
      }),
      "Ước tính gửi tới 140 thiết bị (95 Android · 45 iOS)",
    );

    // Vietnam GMT+7 quiet hours (21:30 - 07:30)
    assert.equal(uiModel.isScheduledLocalInQuietHours("2026-12-30T22:00"), true);
    assert.equal(uiModel.isScheduledLocalInQuietHours("2026-12-31T06:45"), true);
    assert.equal(uiModel.isScheduledLocalInQuietHours("2026-12-31T11:45"), false);

    // ISO <-> VN datetime-local roundtrip
    const iso = uiModel.vietnamDatetimeLocalToIso("2026-12-31T11:45");
    assert.equal(iso, "2026-12-31T04:45:00.000Z");
    assert.equal(uiModel.isoToVietnamDatetimeLocal(iso), "2026-12-31T11:45");

    // Validation rejects invalid deep link & passes valid form
    const baseForm = uiModel.createEmptyCampaignFormValues();
    assert.equal(uiModel.validateCampaignForm(baseForm).ok, false);

    const invalidDeepLink = {
      ...baseForm,
      title: "Tiêu đề hợp lệ",
      body: "Nội dung chiến dịch hợp lệ",
      deep_link_path: "https://evil.example.com/phish",
    };
    assert.equal(uiModel.validateCampaignForm(invalidDeepLink).ok, false);

    const validForm = {
      ...invalidDeepLink,
      deep_link_path: "/viec-lam/cong-ty-dien-tu-abc",
    };
    assert.equal(uiModel.validateCampaignForm(validForm).ok, true);

    // Idempotency key format matches backend contract regex
    const idemKey = uiModel.createCampaignIdempotencyKey();
    assert.match(idemKey, /^[A-Za-z0-9._:-]{8,128}$/);
  });

  it("renders WorkerNotificationsWorkspace with funnel columns, status badges, search/filters, and SCHEDULED cancel button", () => {
    const sentCampaign = makeCampaign();
    const scheduledCampaign = makeCampaign({
      campaign_id: CAMPAIGN_SCHED_ID,
      title: "Hẹn giờ thưởng giới thiệu tháng 1",
      category: "REFERRAL_BONUS",
      deep_link_path: "/worker/referrals",
      status: "SCHEDULED",
      scheduled_at: "2026-12-31T04:45:00.000Z",
      sent_at: null,
      target_count: 500,
      sent_count: 0,
      failed_count: 0,
      open_count: 0,
      apply_count: 0,
      ctr_percent: 0,
      version: 2,
    });

    const html = renderToStaticMarkup(
      createElement(WorkerNotificationsWorkspace, {
        initialCampaignsForTest: [sentCampaign, scheduledCampaign],
        initialSummaryForTest: {
          total_campaigns: 2,
          sent_campaigns: 1,
          scheduled_campaigns: 1,
          draft_campaigns: 0,
          total_sent_deliveries: 980,
          total_opens: 245,
          total_applies: 42,
        },
        initialQuietHoursForTest: {
          is_active: true,
          window_label: "21:30 - 07:30 (GMT+7)",
          next_allowed_at: "2026-12-31T00:30:00.000Z",
        },
        initialFilterOptionsForTest: {
          provinces: [{ province_id: PROVINCE_BN_ID, code: "BN", display_name: "Bắc Ninh" }],
          projects: [{ project_id: "PROJ_BN_01", display_name: "Dự án Điện tử BN" }],
        },
      }),
    );

    assert.match(html, /data-testid="worker-notifications-workspace"/);
    assert.match(html, /Thông báo App Việc làm/);
    assert.doesNotMatch(html, /Tách biệt với Bản tin nội bộ/);
    assert.match(html, /data-testid="worker-notif-create-button"/);
    assert.match(html, /data-testid="worker-notif-global-quiet-hours"/);
    assert.match(html, /21:30 - 07:30 \(GMT\+7\)/);

    // Search & filter controls with explicit label-input pairing
    for (const id of [
      "worker-notif-filter-q",
      "worker-notif-filter-status",
      "worker-notif-filter-category",
    ]) {
      assert.match(html, new RegExp(`<label[^>]*for="${id}"`), `Missing label for ${id}`);
      assert.match(html, new RegExp(`id="${id}"`), `Missing control ${id}`);
    }

    // Funnel table headers & metrics
    assert.match(html, /data-testid="worker-notif-funnel-table"/);
    assert.match(html, /Đã gửi/);
    assert.match(html, /Đã mở \(CTR %\)/);
    assert.match(html, /Đã ứng tuyển/);
    assert.match(html, /CTR 25\.0%/);
    assert.match(html, /42/);
    assert.match(html, /Bắc Ninh/);

    // Status badges & Cancel button shown ONLY for SCHEDULED
    assert.match(html, new RegExp(`data-testid="worker-notif-status-${CAMPAIGN_SENT_ID}"[^>]*>.*?Đã gửi`));
    assert.match(html, new RegExp(`data-testid="worker-notif-status-${CAMPAIGN_SCHED_ID}"[^>]*>.*?Đã hẹn giờ`));
    assert.match(html, new RegExp(`data-testid="worker-notif-cancel-${CAMPAIGN_SCHED_ID}"`));
    assert.doesNotMatch(html, new RegExp(`data-testid="worker-notif-cancel-${CAMPAIGN_SENT_ID}"`));
  });

  it("renders CampaignComposerDialog with Hot-Job picker CTA, mobile Android/iOS preview, audience filters, test-send, and quiet-hours warning", () => {
    const html = renderToStaticMarkup(
      createElement(CampaignComposerDialog, {
        open: true,
        onOpenChange: () => {},
        editingCampaign: null,
        filterOptions: {
          provinces: [{ province_id: PROVINCE_BN_ID, code: "BN", display_name: "Bắc Ninh" }],
          projects: [{ project_id: "PROJ_BN_01", display_name: "Dự án Điện tử BN" }],
        },
        quietHours: {
          is_active: true,
          window_label: "21:30 - 07:30 (GMT+7)",
          next_allowed_at: "2026-12-31T00:30:00.000Z",
        },
        onSaved: () => {},
      }),
    );

    assert.match(html, /data-testid="worker-notif-composer-dialog"/);
    assert.match(html, /data-testid="worker-notif-open-hot-job-picker"/);
    assert.match(html, /Chọn nhanh từ Job Hot/);
    assert.match(html, /data-testid="worker-notif-mobile-preview"/);
    assert.match(html, /data-testid="worker-notif-preview-android"/);
    assert.match(html, /data-testid="worker-notif-preview-ios"/);
    assert.match(html, /data-testid="worker-notif-audience-estimate"/);
    assert.match(html, /data-testid="worker-notif-test-send-button"/);
    assert.match(html, /Gửi thử về máy tôi/);
    assert.match(html, /data-testid="worker-notif-quiet-hours-warning"/);
    assert.match(html, /data-testid="worker-notif-save-draft"/);
    assert.match(html, /data-testid="worker-notif-publish-button"/);

    // Explicit labels for composer inputs
    for (const id of [
      "worker-notif-category",
      "worker-notif-title",
      "worker-notif-body",
      "worker-notif-image-url",
      "worker-notif-cta-label",
      "worker-notif-deep-link",
      "worker-notif-audience-segment",
      "worker-notif-test-device-id",
    ]) {
      assert.match(html, new RegExp(`<label[^>]*for="${id}"`), `Missing label for ${id}`);
      assert.match(html, new RegExp(`id="${id}"`), `Missing control ${id}`);
    }

    // Verify composer source sends Idempotency-Key & calls estimate/test-send/publish endpoints
    const composerSrc = readRel(
      "src/components/worker-notifications/campaign-composer-dialog.tsx",
    );
    assert.match(composerSrc, /"Idempotency-Key":\s*idempotencyKey/);
    assert.match(composerSrc, /\/api\/admin\/worker-notifications\/estimate/);
    assert.match(composerSrc, /\/test-send/);
    assert.match(composerSrc, /\/publish/);

    // Direct preview render check
    const previewHtml = renderToStaticMarkup(
      createElement(NotificationMobilePreview, {
        title: "Việc hot Bắc Ninh",
        body: "Thu nhập 12-15 triệu",
        category: "HOT_JOB",
        imageUrl: "https://cdn.example.com/banner.png",
        ctaLabel: "Ứng tuyển ngay",
        deepLinkPath: "/viec-lam/viec-hot-bac-ninh",
      }),
    );
    assert.match(previewHtml, /Android · BigPicture/);
    assert.match(previewHtml, /iOS · Alert/);
    assert.match(previewHtml, /\/viec-lam\/viec-hot-bac-ninh/);
  });
});
