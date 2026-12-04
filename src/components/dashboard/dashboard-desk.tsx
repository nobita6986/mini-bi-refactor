import type { ReactNode } from "react";

import { Card, CardHeader } from "@/components/ui/card";
import type { ProjectDonutSlice } from "@/lib/reporting/p1-chart-data";
import { formatSharePct } from "@/lib/reporting/p1-dashboard-period";
import type { PeriodComparisonResult } from "@/lib/reporting/p1-period-comparison";

import { PeriodComparisonBanner } from "./dashboard-shared";
import { formatKpiIntegerValue } from "./kpi-motion";

export function DashboardDesk({
  children,
  metrics,
  recruitedTotal,
  projects,
  comparison,
  filters,
}: {
  children: ReactNode;
  metrics: ReactNode;
  recruitedTotal: number;
  projects: readonly ProjectDonutSlice[];
  comparison?: PeriodComparisonResult;
  filters: ReactNode;
}) {
  const leadingProjects = projects
    .filter((project) => !project.key.startsWith("__") && project.value > 0)
    .slice(0, 5);

  return (
    <div data-bi-desk>
      <div data-bi-desk-columns className="space-y-4">
        <div data-bi-desk-filters className="min-w-0">{filters}</div>
        {comparison ? (
          <div data-bi-desk-comparison>
            <PeriodComparisonBanner comparison={comparison} />
          </div>
        ) : null}
        <div data-bi-desk-hero className="min-w-0 space-y-4">
          <p data-bi-desk-total className="hidden">
            <span>Lượt tuyển ghi nhận</span>
            <strong>{formatKpiIntegerValue(recruitedTotal)}</strong>
          </p>
          <div data-bi-desk-metrics>{metrics}</div>
          <div data-bi-desk-chart className="min-w-0">{children}</div>
        </div>
        {leadingProjects.length > 0 ? (
          <div data-bi-desk-rail className="hidden min-w-0">
            <Card className="p-5">
              <CardHeader
                title="Dự án tuyển nhiều nhất"
                description="Theo bộ lọc đang áp dụng"
              />
              <ol data-bi-desk-ranking className="space-y-2.5">
                {leadingProjects.map((project) => (
                  <li key={project.key}>
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 break-words font-medium text-foreground">{project.display}</span>
                      <span className="shrink-0 tabular-nums text-muted">
                        {formatKpiIntegerValue(project.value)} lượt
                      </span>
                    </div>
                    <div className="mt-2 flex items-center gap-2.5">
                      <span aria-hidden="true" className="h-1.5 min-w-0 flex-1 rounded-full bg-surface-muted">
                        <span
                          className="block h-full rounded-full bg-primary"
                          style={{ width: formatSharePct(project.percent) }}
                        />
                      </span>
                      <span className="shrink-0 tabular-nums text-muted">{formatSharePct(project.percent)}</span>
                    </div>
                  </li>
                ))}
              </ol>
            </Card>
          </div>
        ) : null}
      </div>
    </div>
  );
}
