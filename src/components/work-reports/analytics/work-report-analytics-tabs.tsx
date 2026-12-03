"use client";

import { Suspense, useRef, useState, type KeyboardEvent } from "react";
import { useRouter as readNextAppRouter, useSearchParams } from "next/navigation";
import { ReadableSubmissions } from "../reader/readable-submissions";
import { WorkReportAnalytics } from "./work-report-analytics";

type AnalyticsTabKey = "summary" | "submissions";

const tabClass =
  "inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-t-lg px-3.5 text-sm font-medium " +
  "transition-[color,background-color,transform] duration-[var(--ui-motion-hover,160ms)] " +
  "ease-[var(--ui-motion-ease,cubic-bezier(0.22,1,0.36,1))] focus-visible:outline-none focus-visible:ring-2 " +
  "focus-visible:ring-ring/40 active:scale-[0.99] motion-reduce:transition-none motion-reduce:transform-none";

function getOptionalAppRouter() {
  try {
    return readNextAppRouter();
  } catch {
    return null;
  }
}

function parseAnalyticsTabParam(value: string | null | undefined): AnalyticsTabKey | null {
  return value === "summary" || value === "submissions" ? value : null;
}

function WorkReportAnalyticsTabsInner({
  canViewAnalytics = true,
  canViewSubmissions,
}: {
  canViewAnalytics?: boolean;
  canViewSubmissions: boolean;
}) {
  const searchParams = useSearchParams();
  const router = getOptionalAppRouter();
  const defaultTab: AnalyticsTabKey = canViewSubmissions ? "submissions" : "summary";
  const [localTab, setLocalTab] = useState<"submissions" | "summary">(defaultTab);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const urlTab = searchParams !== null ? parseAnalyticsTabParam(searchParams.get("tab")) : null;
  const requestedTab = searchParams !== null ? (urlTab ?? defaultTab) : localTab;

  const activeTab: AnalyticsTabKey =
    requestedTab === "summary" && !canViewAnalytics && canViewSubmissions
      ? "submissions"
      : requestedTab === "submissions" && !canViewSubmissions && canViewAnalytics
        ? "summary"
        : requestedTab;

  const visibleTabs = [
    ...(canViewAnalytics
      ? [{ key: "summary" as const, label: "Tổng quan", id: "analytics-tab-summary", panelId: "analytics-panel-summary" }]
      : []),
    ...(canViewSubmissions
      ? [{ key: "submissions" as const, label: "Bài nộp", id: "analytics-tab-submissions", panelId: "analytics-panel-submissions" }]
      : []),
  ];

  function selectTab(next: AnalyticsTabKey): void {
    setLocalTab(next);
    if (!router) return;
    const params = new URLSearchParams(searchParams?.toString() ?? "");
    params.set("tab", next);
    const qs = params.toString();
    router.push(qs ? `/work-reports/analytics?${qs}` : "/work-reports/analytics", {
      scroll: false,
    });
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    if (visibleTabs.length <= 1) return;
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

  return (
    <div className="space-y-4">
      <div
        role="tablist"
        aria-label="Chế độ xem Theo dõi báo cáo"
        className="flex flex-nowrap gap-1 overflow-x-auto border-b border-border"
      >
        {visibleTabs.map((tab, index) => (
          <button
            key={tab.key}
            ref={(element) => { tabRefs.current[index] = element; }}
            type="button"
            role="tab"
            id={tab.id}
            aria-selected={activeTab === tab.key}
            aria-controls={tab.panelId}
            tabIndex={activeTab === tab.key ? 0 : -1}
            className={tabClass + (activeTab === tab.key
              ? " border-b-2 border-primary bg-primary/5 font-semibold text-foreground"
              : " text-muted hover:text-foreground")}
            onClick={() => selectTab(tab.key)}
            onKeyDown={(event) => onTabKeyDown(event, index)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={activeTab === "submissions" ? "analytics-panel-submissions" : "analytics-panel-summary"}
        aria-labelledby={activeTab === "submissions" ? "analytics-tab-submissions" : "analytics-tab-summary"}
      >
        {activeTab === "submissions" && canViewSubmissions ? (
          <ReadableSubmissions />
        ) : canViewAnalytics ? (
          <WorkReportAnalytics canViewSubmissions={canViewSubmissions} />
        ) : null}
      </div>
    </div>
  );
}

export function WorkReportAnalyticsTabs({
  canViewAnalytics = true,
  canViewSubmissions,
}: {
  canViewAnalytics?: boolean;
  canViewSubmissions: boolean;
}) {
  return (
    <Suspense fallback={null}>
      <WorkReportAnalyticsTabsInner
        canViewAnalytics={canViewAnalytics}
        canViewSubmissions={canViewSubmissions}
      />
    </Suspense>
  );
}
