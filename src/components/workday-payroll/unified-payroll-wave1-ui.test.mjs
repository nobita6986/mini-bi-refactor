import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const require = createRequire(import.meta.url);

const reactPkgDir = path.dirname(require.resolve("react/package.json"));
const reactDomPkgDir = path.dirname(require.resolve("react-dom/package.json"));

const Module = require("node:module");
const origResolveFilename = Module._resolveFilename;
const reactCjsOverrides = {
  react: path.join(reactPkgDir, "index.js"),
  "react/jsx-runtime": path.join(reactPkgDir, "jsx-runtime.js"),
  "react/jsx-dev-runtime": path.join(reactPkgDir, "jsx-dev-runtime.js"),
  "react-dom": path.join(reactDomPkgDir, "index.js"),
  "react-dom/server": path.join(reactDomPkgDir, "server.node.js"),
};
Module._resolveFilename = function patchedResolve(request, parent, isMain, options) {
  if (Object.prototype.hasOwnProperty.call(reactCjsOverrides, request)) {
    return reactCjsOverrides[request];
  }
  return origResolveFilename.call(this, request, parent, isMain, options);
};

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
    if (specifier === "react") {
      return { url: pathToFileURL(path.join(reactPkgDir, "index.js")).href, shortCircuit: true };
    }
    if (specifier === "react/jsx-runtime") {
      return {
        url: pathToFileURL(path.join(reactPkgDir, "jsx-runtime.js")).href,
        shortCircuit: true,
      };
    }
    if (specifier === "react/jsx-dev-runtime") {
      return {
        url: pathToFileURL(path.join(reactPkgDir, "jsx-dev-runtime.js")).href,
        shortCircuit: true,
      };
    }
    if (specifier === "react-dom") {
      return {
        url: pathToFileURL(path.join(reactDomPkgDir, "index.js")).href,
        shortCircuit: true,
      };
    }
    if (specifier === "react-dom/server") {
      return {
        url: pathToFileURL(path.join(reactDomPkgDir, "server.node.js")).href,
        shortCircuit: true,
      };
    }
    if (specifier === "next/link") return { url: "mock:next-link", shortCircuit: true };
    if (specifier === "next/navigation") return { url: "mock:next-navigation", shortCircuit: true };
    if (specifier === "lucide-react") return { url: "mock:lucide-react", shortCircuit: true };
    if (specifier === "radix-ui") return { url: "mock:radix-ui", shortCircuit: true };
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
    if (url === "mock:next-link") {
      return {
        format: "module",
        source: `import { createElement } from "react";
export default function Link({ href, children, ...rest }) {
  return createElement("a", { href: typeof href === "string" ? href : String(href ?? ""), ...rest }, children);
}`,
        shortCircuit: true,
      };
    }
    if (url === "mock:next-navigation") {
      return {
        format: "module",
        source: `export function useRouter() { return { push() {}, replace() {}, refresh() {} }; }
export function usePathname() { return "/finance/workday-payroll"; }
export function useSearchParams() { return new URLSearchParams(); }`,
        shortCircuit: true,
      };
    }
    if (url === "mock:lucide-react") {
      return {
        format: "module",
        source: `import { createElement } from "react";
const makeIcon = (name) => function Icon(props) { return createElement("svg", { "data-icon": name, ...props }); };
export const AlertTriangle = makeIcon("AlertTriangle");
export const BarChart3 = makeIcon("BarChart3");
export const CalendarClock = makeIcon("CalendarClock");
export const CheckCircle2 = makeIcon("CheckCircle2");
export const ChevronDown = makeIcon("ChevronDown");
export const ChevronRight = makeIcon("ChevronRight");
export const Clock = makeIcon("Clock");
export const Download = makeIcon("Download");
export const FileSpreadsheet = makeIcon("FileSpreadsheet");
export const Plus = makeIcon("Plus");
export const RefreshCw = makeIcon("RefreshCw");
export const Search = makeIcon("Search");
export const Send = makeIcon("Send");
export const Settings = makeIcon("Settings");
export const ShieldCheck = makeIcon("ShieldCheck");
export const SlidersHorizontal = makeIcon("SlidersHorizontal");
export const Sparkles = makeIcon("Sparkles");
export const Trash2 = makeIcon("Trash2");
export const Upload = makeIcon("Upload");
export const UserCheck = makeIcon("UserCheck");
export const XCircle = makeIcon("XCircle");`,
        shortCircuit: true,
      };
    }
    if (url === "mock:radix-ui") {
      return {
        format: "module",
        source: `import { createElement, Fragment } from "react";
export const Dialog = {
  Root: ({ open, children }) => (open ? createElement(Fragment, null, children) : null),
  Trigger: ({ children }) => children,
  Portal: ({ children }) => createElement(Fragment, null, children),
  Overlay: (props) => createElement("div", props),
  Content: ({ children, ...props }) => createElement("div", props, children),
  Title: ({ children, ...props }) => createElement("h2", props, children),
  Description: ({ children, ...props }) => createElement("p", props, children),
  Close: ({ children }) => children,
};`,
        shortCircuit: true,
      };
    }
    if (url.endsWith(".module.css")) {
      return {
        format: "module",
        source: `export default new Proxy({}, { get: (_, prop) => String(prop) });`,
        shortCircuit: true,
      };
    }
    if (url.endsWith(".ts") || url.endsWith(".tsx")) {
      const filename = fileURLToPath(url);
      const source = readFileSync(filename, "utf8");
      const { outputText } = ts.transpileModule(source, {
        fileName: filename,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
        },
      });
      return { format: "module", source: outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const {
  extractDailyBreakdownEntries,
  filterRecruiterAliasesList,
  formatBccConfidencePercent,
  formatProjectCycleTrackSummary,
  formatRecruiterAliasTargetLabel,
  summarizeShiftBuckets,
  toggleWeekdaySelection,
} = await import("@/components/workday-payroll/workday-payroll-ui-model");
const { WorkdayPayrollProjectCyclesConfig } = await import(
  "@/components/workday-payroll/workday-payroll-project-cycles-config"
);
const { WorkdayPayrollSmartBccImporter } = await import(
  "@/components/workday-payroll/workday-payroll-smart-bcc-importer"
);
const { WorkdayRecruiterAliasesTab } = await import(
  "@/components/workday-payroll/workday-payroll-admin-tabs"
);

describe("Unified Payroll Wave 1 UI Model & SSR Surfaces", () => {
  it("computes weekday toggles, cycle track summaries, confidence percentages, shift buckets, daily entries, and recruiter alias filtering", () => {
    assert.equal(formatBccConfidencePercent(96), "96%");
    assert.equal(formatBccConfidencePercent(65), "65%");
    assert.equal(formatBccConfidencePercent(0.88), "88%");
    assert.equal(formatBccConfidencePercent(0), "0%");
    assert.deepEqual(toggleWeekdaySelection(null, 2), [2]);
    assert.deepEqual(toggleWeekdaySelection([2, 6], 4), [2, 4, 6]);
    assert.equal(toggleWeekdaySelection([2], 2), null);

    const trackLabel = formatProjectCycleTrackSummary(
      {
        temp_cycle_type: "CALENDAR_MONTH",
        temp_cycle_anchor_day: 1,
        perm_cycle_type: "CUSTOM_ANCHOR_DAY",
        perm_cycle_anchor_day: 26,
        perm_fee_duration_days: 90,
        weekly_payroll_enabled: true,
        weekly_holdback_workdays: 3,
        advance_allowed_weekdays: null,
        weekly_payroll_allowed_weekdays: null,
      },
      "PERMANENT",
    );
    assert.match(trackLabel, /Chốt ngày 26/);

    const buckets = summarizeShiftBuckets({
      regular_day_100_h: 160,
      ot_day_150_h: 24,
      sunday_day_200_h: 8,
      meal_count: 22,
      late_minutes: 15,
    });
    assert.equal(buckets.length, 5);
    assert.equal(buckets[0].label, "HC ngày 100%");

    const daily = extractDailyBreakdownEntries({
      "2026-11-02": {
        regular_day: 8,
        regular_night: 0,
        ot_150: 2.5,
        ot_200: 0,
        sunday: 0,
        holiday: 0,
        leave_code: null,
      },
    });
    assert.equal(daily.length, 1);
    assert.match(daily[0].summary, /N:8h/);
    assert.match(daily[0].summary, /TC1\.5:2\.5h/);

    const aliases = [
      {
        alias_id: "a1",
        raw_alias: "ANH HR3",
        normalized_alias: "anh hr3",
        app_user_id: null,
        provider_type: "hrp",
        recruiter_display_name: "Đỗ Tuấn Anh 3",
        personnel_code: "anh3dt.td",
        pool_code: null,
      },
      {
        alias_id: "a2",
        raw_alias: "Vendor BN",
        normalized_alias: "vendor bn",
        app_user_id: null,
        provider_type: "vendor",
        vendor_display_name: "Công ty Vendor BN",
        pool_code: null,
      },
    ];
    assert.equal(
      filterRecruiterAliasesList(aliases, { providerFilter: "VENDOR" }).length,
      1,
    );
    assert.match(formatRecruiterAliasTargetLabel(aliases[0]), /\[Nội bộ\] Đỗ Tuấn Anh 3/);
    assert.match(formatRecruiterAliasTargetLabel(aliases[1]), /\[Vendor\] Công ty Vendor BN/);
  });

  it("renders Project Cycles Config (TEMPORARY & PERMANENT tracks, 90/180d fee, holdback, weekdays, Tuần 1..5)", () => {
    const html = renderToStaticMarkup(
      React.createElement(WorkdayPayrollProjectCyclesConfig, {
        projects: [{ project_id: "PRJ_JAHWA", project_name: "Jahwa Vina" }],
        initialProjectId: "PRJ_JAHWA",
        canManage: true,
      }),
    );
    assert.ok(html.includes('data-testid="wp-project-cycles-config"'));
    assert.ok(html.includes('data-testid="wp-cfg-temp-type"'));
    assert.ok(html.includes('data-testid="wp-cfg-perm-type"'));
    assert.ok(html.includes('data-testid="wp-cfg-fee-preset-90"'));
    assert.ok(html.includes('data-testid="wp-cfg-fee-preset-180"'));
    assert.ok(html.includes('data-testid="wp-cfg-holdback"'));
    assert.ok(html.includes('data-testid="wp-auto-split-create-btn"'));
    assert.ok(html.includes("Tự chia Tuần 1..5"));
  });

  it("renders 3-Step Smart BCC Importer (.xls/.xlsx dropzone, track, split label) and upgraded Recruiter/Vendor Alias tab", () => {
    const importerHtml = renderToStaticMarkup(
      React.createElement(WorkdayPayrollSmartBccImporter, {
        periods: [
          {
            period_id: "44444444-4444-4444-8444-444444444444",
            period_code: "2026-11",
            label: "Tháng 11/2026",
            default_start_date: "2026-11-01",
            default_end_date: "2026-11-30",
            status: "OPEN",
          },
        ],
        selectedPeriodId: "44444444-4444-4444-8444-444444444444",
        projects: [{ project_id: "PRJ_JAHWA", project_name: "Jahwa Vina" }],
        initialProjectId: "PRJ_JAHWA",
        onImportCompleted: async () => undefined,
      }),
    );
    assert.ok(importerHtml.includes('data-testid="wp-smart-bcc-importer"'));
    assert.ok(importerHtml.includes('data-testid="wp-bcc-dropzone"'));
    assert.ok(importerHtml.includes(".xls,.xlsx"));
    assert.ok(importerHtml.includes('data-testid="wp-bcc-inspect-btn"'));

    const aliasHtml = renderToStaticMarkup(
      React.createElement(WorkdayRecruiterAliasesTab, {
        aliases: [
          {
            alias_id: "a1",
            raw_alias: "ANH HR1",
            normalized_alias: "anh hr1",
            app_user_id: null,
            provider_type: "hrp",
            recruiter_display_name: "Đỗ Tuấn Anh 1",
            personnel_code: "anh1dt.td",
            alias_source: "SEED_EXACT",
            pool_code: null,
          },
          {
            alias_id: "a2",
            raw_alias: "Vendor BN",
            normalized_alias: "vendor bn",
            app_user_id: null,
            provider_type: "vendor",
            vendor_display_name: "Vendor Bắc Ninh",
            alias_source: "MANUAL",
            pool_code: null,
          },
        ],
        users: [],
        onReload: async () => undefined,
      }),
    );
    assert.ok(aliasHtml.includes('data-testid="wp-recruiter-alias-search"'));
    assert.ok(aliasHtml.includes('data-testid="wp-recruiter-filter-vendor"'));
    assert.ok(aliasHtml.includes("Đỗ Tuấn Anh 1"));
    assert.ok(aliasHtml.includes("Vendor Bắc Ninh"));
  });

  it("enforces Wave 1 UI hygiene and verifies all 4 new Next.js API route handlers", () => {
    for (const relPath of [
      "./workday-payroll-project-cycles-config.tsx",
      "./workday-payroll-smart-bcc-importer.tsx",
      "./workday-payroll-upload-panel.tsx",
      "./workday-payroll-admin-tabs.tsx",
    ]) {
      const src = readFileSync(new URL(relPath, import.meta.url), "utf8");
      for (const forbidden of [
        "localStorage",
        "sessionStorage",
        "window.confirm",
        "transition-all",
        "animate-spin",
        "animate-bounce",
        "animate-ping",
        "extracted_cccd_hash",
      ]) {
        assert.equal(src.includes(forbidden), false, `${relPath} must not contain ${forbidden}`);
      }
    }

    const routes = [
      ["../../app/api/workday-payroll/project-cycles/route.ts", ["GET", "POST", "PATCH"]],
      [
        "../../app/api/workday-payroll/project-cycles/[projectPayPeriodId]/subperiods/route.ts",
        ["PUT", "POST"],
      ],
      ["../../app/api/workday-payroll/bcc-profiles/route.ts", ["GET", "POST", "PATCH"]],
      ["../../app/api/workday-payroll/batches/inspect/route.ts", ["POST"]],
    ];
    for (const [relRoute, methods] of routes) {
      const src = readFileSync(new URL(relRoute, import.meta.url), "utf8");
      assert.match(src, /export const runtime = "nodejs"/);
      assert.match(src, /export const dynamic = "force-dynamic"/);
      for (const m of methods) {
        assert.match(src, new RegExp(`export async function ${m}\\b`));
      }
    }
  });
});
