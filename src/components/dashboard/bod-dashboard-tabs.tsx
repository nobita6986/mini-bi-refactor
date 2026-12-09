"use client";

import { useRef, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { parseAsString, useQueryStates } from "nuqs";

import type { ReportingData } from "@/lib/reporting/p1-reporting";
import type { ReportingOptionsResult } from "@/lib/reporting/p1-options-server";
import { CccdReviewPanel } from "@/components/reporting/cccd-review-panel";
import { DuplicateCccdReportPanel } from "@/components/reporting/duplicate-cccd-report-panel";
import { OffboardingReportPanel } from "@/components/workforce/offboarding-report-panel";
import { DetailedRecruitmentMatrixPanel } from "./detailed-recruitment-matrix-panel";
import { TeamReportView, type TeamReportViewConfig } from "./team-report-view";

/**
 * P3-W06D-R2 - BoD "Báo cáo chi tiết nhóm" uses the SAME report implementation
 * as the Team Leader report (`TeamReportView`), so the report is only built once.
 */
const bodTeamReportConfig: TeamReportViewConfig = {
  eyebrow: "BoD · Báo cáo chi tiết nhóm",
  title: "Báo cáo chi tiết nhóm",
  description: "Số người tuyển theo ngày, dự án, người tuyển và loại hình. Chọn một nhóm để xem chi tiết từng dòng.",
  scopeNote: "Chọn một nhóm để xem báo cáo chi tiết của nhóm đó.",
  emptyTitle: "Chưa có dữ liệu tuyển dụng theo nhóm",
  emptyDescription: "Hiện chưa có dữ liệu để hiển thị.",
  noMatchesDetail: "Không có nhóm nào khớp bộ lọc đang chọn.",
  showMemberRanking: true,
  showProjectProviderMix: false,
  showRecruiterFilter: true,
  requireTeamSelection: true,
  kpiAriaLabel: "Chỉ số báo cáo chi tiết nhóm",
  kpiPrimaryLabel: "Tổng tuyển mới",
  kpiPrimaryHint: "số người tuyển",
  kpiSecondaryLabel: "Người tuyển có đóng góp",
  kpiSecondaryHint: "trong phạm vi báo cáo",
  memberTitle: "Đóng góp của người tuyển",
  memberDescription: "Xếp hạng số người tuyển của từng người tuyển trong phạm vi báo cáo.",
  memberAriaLabel: "Đóng góp của người tuyển",
  pickerHeading: "Tuyển dụng theo nhóm",
  pickerDescription: "Chọn một nhóm để xem báo cáo và các dòng chi tiết đã được máy chủ làm sạch.",
  pickerTitle: "Danh sách nhóm",
};

const queryParsers = {
  tab: parseAsString,
  source: parseAsString,
};

type TabKey = "general" | "deep" | "team" | "cccd-review" | "duplicate-cccd" | "offboarding";
type OverviewTabKey = "general" | "deep" | "team";
type StandaloneTabKey = "cccd-review" | "duplicate-cccd" | "offboarding";

type TabDef = { key: OverviewTabKey; label: string; panelId: string };

/**
 * Dashboard overview tabs hold ONLY overview, detailed matrix, and team tabs.
 * `cccd-review`, `duplicate-cccd`, and `offboarding` are direct entries under
 * `Tuyển dụng` in the main navigation and render with contextual breadcrumbs.
 */
const overviewTabs: readonly TabDef[] = [
  { key: "general", label: "Báo cáo tổng quát", panelId: "bod-panel-general" },
  { key: "deep", label: "Báo cáo chi tiết", panelId: "bod-panel-deep" },
  { key: "team", label: "Báo cáo theo nhóm", panelId: "bod-panel-team" },
];

const STANDALONE_BREADCRUMB_LABELS: Readonly<Record<StandaloneTabKey, string>> = {
  "cccd-review": "Rà soát hồ sơ NLĐ",
  "duplicate-cccd": "Báo cáo CCCD trùng",
  offboarding: "NLĐ nghỉ việc",
};

export function BodDashboardTabs({
  general,
  primaryTabLabel,
  data,
  generatedAt,
  optionsResult,
  canViewCccdReview,
  canViewDuplicateCccd,
  canViewOffboarding,
}: {
  general: ReactNode;
  /** Scoped dashboards get their own first tab, never the all-scope deep or team report. */
  primaryTabLabel?: string;
  data: ReportingData;
  generatedAt?: string;
  optionsResult: ReportingOptionsResult;
  canViewCccdReview?: boolean;
  canViewDuplicateCccd: boolean;
  canViewOffboarding: boolean;
}) {
  const effectiveCanViewCccdReview = canViewCccdReview ?? canViewDuplicateCccd;
  const [{ tab: rawTab, source }, setQuery] = useQueryStates(queryParsers, {
    history: "push",
    shallow: true,
    scroll: false,
  });
  const [isPending, startTransition] = useTransition();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const visibleTabs = overviewTabs
    .filter((tab) =>
      tab.key === "deep" || tab.key === "team" ? primaryTabLabel === undefined : true,
    )
    .map((tab) =>
      tab.key === "general" && primaryTabLabel
        ? { ...tab, label: primaryTabLabel }
        : tab,
    );
  const activeTab: TabKey =
    rawTab === "cccd-review" && effectiveCanViewCccdReview
      ? "cccd-review"
      : rawTab === "duplicate-cccd" && canViewDuplicateCccd
        ? "duplicate-cccd"
        : rawTab === "offboarding" && canViewOffboarding
          ? "offboarding"
          : primaryTabLabel === undefined && rawTab === "deep"
            ? "deep"
            : primaryTabLabel === undefined && rawTab === "team"
              ? "team"
              : "general";

  function selectTab(next: OverviewTabKey): void {
    const needsAuthoritativeReload = (next === "deep" || next === "team") && source !== null;
    startTransition(() => {
      void setQuery(
        { tab: next, source: next === "general" ? source : null },
        { history: "push", shallow: !needsAuthoritativeReload, scroll: false },
      );
    });
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    let next = -1;
    if (event.key === "ArrowRight") next = (index + 1) % visibleTabs.length;
    else if (event.key === "ArrowLeft") next = (index + visibleTabs.length - 1) % visibleTabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = visibleTabs.length - 1;
    if (next < 0) return;
    event.preventDefault();
    selectTab(visibleTabs[next].key);
    requestAnimationFrame(() => tabRefs.current[next]?.focus());
  }

  if (
    activeTab === "cccd-review" ||
    activeTab === "duplicate-cccd" ||
    activeTab === "offboarding"
  ) {
    return (
      <div
        data-bi-page-frame="true"
        className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col px-4 py-4 sm:px-6 sm:py-6"
        aria-busy={isPending}
      >
        <nav aria-label="Đường dẫn ngữ cảnh" className="mb-4">
          <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted sm:text-sm">
            <li>
              <span>Tuyển dụng</span>
            </li>
            <li className="flex items-center gap-x-2">
              <span aria-hidden="true" className="select-none text-muted/65">/</span>
              <span aria-current="page" className="font-semibold text-[var(--navy)]">
                {STANDALONE_BREADCRUMB_LABELS[activeTab]}
              </span>
            </li>
          </ol>
        </nav>

        <div id={`bod-panel-${activeTab}`} data-ui-panel-motion="true">
          {activeTab === "cccd-review" ? (
            <CccdReviewPanel />
          ) : activeTab === "duplicate-cccd" ? (
            <DuplicateCccdReportPanel />
          ) : (
            <OffboardingReportPanel />
          )}
        </div>
      </div>
    );
  }

  const showTabList = visibleTabs.length > 1;

  return (
    <div
      data-bi-page-frame="true"
      className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col px-4 py-4 sm:px-6 sm:py-6"
      aria-busy={isPending}
    >
      {showTabList ? (
        <div
          role="tablist"
          data-bi-report-tabs="true"
          aria-label="Báo cáo"
          className="inline-flex max-w-full flex-nowrap items-center gap-1 self-start overflow-x-auto rounded-[20px] border border-border/80 bg-surface p-1 shadow-[var(--shadow-card)] md:rounded-full"
        >
          {visibleTabs.map((tab, index) => (
            <button
              key={tab.key}
              ref={(element) => { tabRefs.current[index] = element; }}
              type="button"
              role="tab"
              id={`bod-tab-${tab.key}`}
              aria-selected={activeTab === tab.key}
              aria-controls={tab.panelId}
              tabIndex={activeTab === tab.key ? 0 : -1}
              onClick={() => selectTab(tab.key)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
              className={`min-h-11 shrink-0 whitespace-nowrap rounded-full px-4 text-sm transition-[color,background-color,box-shadow] duration-[var(--ui-motion-tab,200ms)] ease-[var(--ui-motion-ease,cubic-bezier(0.22,1,0.36,1))] motion-reduce:transition-none focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:min-h-9 ${activeTab === tab.key
                ? "bg-primary font-semibold text-on-primary shadow-[0_6px_16px_-6px_var(--primary)]"
                : "font-medium text-muted hover:bg-surface-muted hover:text-[var(--navy)]"}`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      ) : null}

      {activeTab === "general" ? (
        <div
          id="bod-panel-general"
          role={showTabList ? "tabpanel" : undefined}
          aria-labelledby={showTabList ? "bod-tab-general" : undefined}
          tabIndex={showTabList ? 0 : undefined}
          data-ui-panel-motion="true"
          className={showTabList ? "pt-4" : undefined}
        >
          {general}
        </div>
      ) : activeTab === "deep" && primaryTabLabel === undefined ? (
        <div id="bod-panel-deep" role="tabpanel" aria-labelledby="bod-tab-deep" tabIndex={0} data-ui-panel-motion="true" className="pt-4">
          <DetailedRecruitmentMatrixPanel
            data={data}
            generatedAt={generatedAt}
            optionsResult={optionsResult}
          />
        </div>
      ) : activeTab === "team" && primaryTabLabel === undefined ? (
        <div id="bod-panel-team" role="tabpanel" aria-labelledby="bod-tab-team" tabIndex={0} data-ui-panel-motion="true" className="pt-4">
          <TeamReportView
            data={data}
            generatedAt={generatedAt}
            optionsResult={optionsResult}
            view={bodTeamReportConfig}
          />
        </div>
      ) : null}
    </div>
  );
}
