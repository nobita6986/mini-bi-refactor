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
  path.join(repoRoot, "__virtual_portal_branding_next_link__.mjs"),
).href;
const VIRTUAL_NEXT_IMAGE = pathToFileURL(
  path.join(repoRoot, "__virtual_portal_branding_next_image__.mjs"),
).href;
const VIRTUAL_NEXT_NAV = pathToFileURL(
  path.join(repoRoot, "__virtual_portal_branding_next_nav__.mjs"),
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
          export function usePathname() { return "/gioi-thieu"; }
          export function useSearchParams() { return new URLSearchParams(); }
          export function useRouter() {
            return { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
          }
        `,
        shortCircuit: true,
      };
    }
    if (url.endsWith(".css")) {
      return {
        format: "module",
        source: "export default {};",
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

const {
  DEFAULT_PORTAL_BRAND_NAME,
  DEFAULT_PORTAL_APP_TITLE,
  DEFAULT_PORTAL_LOGIN_TITLE,
  DEFAULT_PORTAL_SLOGAN,
  DEFAULT_PORTAL_LOGO_SRC,
  DEFAULT_PORTAL_BRANDING,
  resolvePortalLoginDocumentTitle,
} = await import("@/lib/portal/portal-branding-contract");
const { PortalBrandLogo } = await import(
  "@/components/portal/portal-brand-logo"
);
const { PortalHeader } = await import("@/components/portal/portal-header");
const { PortalNoelProvider } = await import(
  "@/components/portal/portal-noel-provider"
);
const { ChristmasLoginShell } = await import(
  "@/components/auth/christmas-login-shell"
);

describe("Public jobs portal runtime branding & isolation", () => {
  it("resolves default branding and login document title cleanly", () => {
    assert.equal(DEFAULT_PORTAL_BRAND_NAME, "Việc làm HRPartner");
    assert.equal(DEFAULT_PORTAL_APP_TITLE, "Việc làm HRPartner");
    assert.equal(DEFAULT_PORTAL_LOGIN_TITLE, "Đăng nhập — HRPartner");
    assert.equal(
      DEFAULT_PORTAL_SLOGAN,
      "Bản đồ 3D Khu công nghiệp & Nhà máy",
    );
    assert.equal(DEFAULT_PORTAL_LOGO_SRC, "/brand/hrpartner-logo.png");
    assert.equal(
      resolvePortalLoginDocumentTitle(DEFAULT_PORTAL_BRANDING),
      "Đăng nhập — HRPartner",
    );
    assert.equal(
      resolvePortalLoginDocumentTitle({
        ...DEFAULT_PORTAL_BRANDING,
        brandName: "Tuyển dụng Hưng Yên",
        appTitle: "Cổng Việc làm Hưng Yên",
        slogan: "Kết nối KCN",
        logoUrl: "/api/portal/branding/assets/123",
        isDefault: false,
      }),
      "Đăng nhập — Cổng Việc làm Hưng Yên",
    );
  });

  it("renders PortalHeader with default and custom branding plus Noel custom-logo attribute", () => {
    const defaultHtml = renderToStaticMarkup(
      createElement(
        PortalNoelProvider,
        null,
        createElement(PortalHeader, null),
      ),
    );
    assert.match(defaultHtml, /data-custom-logo="false"/);
    assert.match(defaultHtml, /src="\/brand\/hrpartner-logo\.png"/);
    assert.match(defaultHtml, /alt="Việc làm HRPartner"/);
    assert.match(defaultHtml, />Việc làm HRPartner<\/span>/);

    const customHtml = renderToStaticMarkup(
      createElement(
        PortalNoelProvider,
        null,
        createElement(PortalHeader, {
          portalBranding: {
            ...DEFAULT_PORTAL_BRANDING,
            brandName: "Việc làm KCN Bắc Ninh",
            appTitle: "Việc làm KCN Bắc Ninh",
            slogan: "Tuyển trực tiếp nhà máy",
            logoUrl: "/api/portal/branding/assets/abc-123",
            isDefault: false,
          },
        }),
      ),
    );
    assert.match(customHtml, /data-custom-logo="true"/);
    assert.match(customHtml, /src="\/api\/portal\/branding\/assets\/abc-123"/);
    assert.match(customHtml, /alt="Việc làm KCN Bắc Ninh"/);
    assert.match(customHtml, />Việc làm KCN Bắc Ninh<\/span>/);
  });

  it("renders ChristmasLoginShell for jobs with custom branding while keeping BI login isolated", () => {
    const jobsDefaultHtml = renderToStaticMarkup(
      createElement(ChristmasLoginShell, {
        portalKind: "jobs",
        subtitle: "Đăng nhập NLĐ",
      }, createElement("div", null, "form")),
    );
    assert.match(jobsDefaultHtml, /src="\/brand\/hrpartner-logo\.png"/);
    assert.match(jobsDefaultHtml, /class="xmas-brand-name">Việc làm HRPartner<\/span>/);
    assert.match(jobsDefaultHtml, new RegExp(`© ${new Date().getFullYear()} HRPartner`));
    assert.match(jobsDefaultHtml, /<span>Việc làm HRPartner<\/span><\/footer>/);

    const jobsCustomHtml = renderToStaticMarkup(
      createElement(ChristmasLoginShell, {
        portalKind: "jobs",
        subtitle: "Đăng nhập NLĐ",
        brandName: "Cổng Tuyển Dụng Miền Bắc",
        logoSrc: "/api/portal/branding/assets/jobs-logo",
      }, createElement("div", null, "form")),
    );
    assert.match(
      jobsCustomHtml,
      /src="\/api\/portal\/branding\/assets\/jobs-logo"/,
    );
    assert.match(jobsCustomHtml, /alt="Cổng Tuyển Dụng Miền Bắc"/);
    assert.match(
      jobsCustomHtml,
      /class="xmas-brand-name">Cổng Tuyển Dụng Miền Bắc<\/span>/,
    );
    assert.match(
      jobsCustomHtml,
      /<span>Cổng Tuyển Dụng Miền Bắc<\/span><\/footer>/,
    );

    const biHtml = renderToStaticMarkup(
      createElement(ChristmasLoginShell, {
        portalKind: "bi",
        subtitle: "BI login",
        brandName: "HRP Internal BI",
        logoSrc: "/api/appearance/assets/bi-logo",
      }, createElement("div", null, "form")),
    );
    assert.match(biHtml, /src="\/api\/appearance\/assets\/bi-logo"/);
    assert.match(biHtml, /class="xmas-brand-name">HRP Internal BI<\/span>/);
    assert.match(biHtml, /Hệ thống điều hành/);
    assert.doesNotMatch(biHtml, /Việc làm HRPartner/);
  });

  it("implements fallback logo recovery in PortalBrandLogo without reading BI preview context", () => {
    const logoHtml = renderToStaticMarkup(
      createElement(PortalBrandLogo, {
        src: "/api/portal/branding/assets/broken",
        fallbackSrc: "/brand/hrpartner-logo.png",
        alt: "Custom Brand",
        className: "brand-portal-logo",
      }),
    );
    assert.match(logoHtml, /<img\b/);
    assert.match(logoHtml, /src="\/api\/portal\/branding\/assets\/broken"/);
    assert.match(logoHtml, /alt="Custom Brand"/);
    assert.match(logoHtml, /class="brand-portal-logo"/);

    const fallbackHtml = renderToStaticMarkup(
      createElement(PortalBrandLogo, {
        src: "",
        alt: "Fallback Brand",
      }),
    );
    assert.match(fallbackHtml, /src="\/brand\/hrpartner-logo\.png"/);

    const logoSrc = readRel("src/components/portal/portal-brand-logo.tsx");
    assert.match(logoSrc, /useRef<HTMLImageElement>\(null\)/);
    assert.match(logoSrc, /img\.complete\s*&&\s*img\.naturalWidth === 0/);
    assert.match(logoSrc, /onError=\{/);
    assert.doesNotMatch(logoSrc, /BiAppearancePreview|useOptionalBiAppearancePreview/);
  });

  it("keeps BI, Worker, Partner, Job Detail SEO, and Footer company profile isolated", () => {
    const portalLayoutSrc = readRel("src/app/portal/layout.tsx");
    const jobsPageSrc = readRel("src/app/portal/viec-lam/page.tsx");
    const explorerSrc = readRel("src/components/portal/spatial-explorer.tsx");
    const jobDetailSrc = readRel("src/app/portal/viec-lam/[slug]/page.tsx");
    const loginPageSrc = readRel("src/app/login/page.tsx");
    const appShellSrc = readRel("src/components/app-shell/app-shell.tsx");
    const companyProfileSrc = readRel("src/lib/portal/company-profile.ts");

    assert.match(portalLayoutSrc, /getPublicPortalBranding/);
    assert.match(portalLayoutSrc, /title:\s*portalBranding\.appTitle/);
    assert.match(portalLayoutSrc, /portalBranding=\{portalBranding\}/);
    assert.doesNotMatch(portalLayoutSrc, /getPublicOrgAppearance/);

    assert.match(jobsPageSrc, /getPublicPortalBranding/);
    assert.match(jobsPageSrc, /portalBranding=\{portalBranding\}/);
    assert.doesNotMatch(jobsPageSrc, /getPublicOrgAppearance/);

    assert.match(explorerSrc, /<PortalNoelLogoBadge[\s\S]*?isCustomLogo=\{portalBranding\.logoUrl !== DEFAULT_PORTAL_LOGO_SRC\}/);
    assert.match(explorerSrc, /<PortalBrandLogo[\s\S]*?className="brand-portal-logo"/);
    assert.match(explorerSrc, /<span className="brand-title">\{portalBranding\.brandName\}<\/span>/);
    assert.match(explorerSrc, /<span className="brand-subtitle">\{portalBranding\.slogan\}<\/span>/);

    assert.doesNotMatch(jobDetailSrc, /getPublicPortalBranding/);
    assert.match(jobDetailSrc, /const title = d\.item\.general\.customer_name \+ " · " \+ d\.item\.location\.industrial_park_name/);

    assert.match(loginPageSrc, /isPublicJobHost[\s\S]*?getPublicPortalBranding[\s\S]*?resolvePortalLoginDocumentTitle\(portalBranding\)/);
    assert.match(loginPageSrc, /<PublicWorkerLogin[\s\S]*?brandName=\{portalBranding\.brandName\}[\s\S]*?logoSrc=\{portalBranding\.logoUrl\}/);

    assert.doesNotMatch(appShellSrc, /portal-branding|getPublicPortalBranding|PortalBrandLogo/);
    assert.doesNotMatch(companyProfileSrc, /portal-branding|getPublicPortalBranding/);
  });

  it("enforces mobile, wide-logo, truncation, and Noel custom-hat CSS guards", () => {
    const portalCss = readRel("src/app/portal/portal.css");
    const xmasCss = readRel("src/components/auth/christmas-2006.css");

    assert.match(portalCss, /\.brand-portal-logo\s*\{[^}]*height:\s*34px;[^}]*width:\s*auto;[^}]*max-width:\s*148px;[^}]*object-fit:\s*contain;[^}]*flex-shrink:\s*0;/s);
    assert.match(portalCss, /\.portal-header-brand-logo\s*\{[^}]*height:\s*34px;[^}]*width:\s*auto;[^}]*max-width:\s*152px;[^}]*object-fit:\s*contain;[^}]*flex-shrink:\s*0;/s);
    assert.match(portalCss, /@media\s*\(max-width:\s*640px\)[\s\S]*?\.brand-portal-logo\s*\{[^}]*height:\s*28px;[^}]*max-width:\s*108px;/s);
    assert.match(portalCss, /@media\s*\(max-width:\s*640px\)[\s\S]*?\.portal-header-brand-logo\s*\{[^}]*height:\s*30px;[^}]*max-width:\s*112px;/s);
    assert.match(portalCss, /\.brand-text-wrap\s*\{[^}]*min-width:\s*0;/s);
    assert.match(portalCss, /\.brand-title\s*\{[^}]*text-overflow:\s*ellipsis;/s);
    assert.match(portalCss, /\.brand-subtitle\s*\{[^}]*text-overflow:\s*ellipsis;/s);
    assert.match(
      portalCss,
      /\.portal-noel-logo-wrap\[data-custom-logo="true"\]\s+\.portal-noel-santa-hat\s*\{[^}]*left:\s*1px;[^}]*top:\s*-6px;[^}]*width:\s*18px;[^}]*max-width:\s*18px;/s,
    );

    assert.match(
      xmasCss,
      /\.xmas-login-shell\s+\.xmas-brand-logo\s*\{[^}]*width:\s*auto;[^}]*max-width:\s*144px;[^}]*object-fit:\s*contain;/s,
    );
    assert.match(
      xmasCss,
      /@media\s*\(max-width:\s*900px\)[\s\S]*?\.xmas-login-shell\s+\.xmas-brand-logo\s*\{[^}]*max-width:\s*108px;/s,
    );
    assert.match(
      xmasCss,
      /\.xmas-login-shell\s+\.xmas-brand-name\s*\{[^}]*text-overflow:\s*ellipsis;/s,
    );
  });
});
