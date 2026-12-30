"use client";

import { useState } from "react";
import { Banknote, ClipboardCheck } from "lucide-react";

import type {
  WorkerPortalPayslipList,
  WorkerPortalWorkdayCheckList,
} from "@/lib/worker-portal/client";
import { cn } from "@/lib/utils";
import { WorkerPayslipsPanel } from "./worker-payslips-panel";
import { WorkerWorkdayCheckPanel } from "./worker-workday-check-panel";

export type WorkerPayrollSubTabId = "check" | "payslips";

export function WorkerPayrollTabs({
  initialSubTab = "check",
  initialWorkdayCheckData = null,
  initialPayslipData = null,
  initialNowMs,
}: {
  initialSubTab?: WorkerPayrollSubTabId;
  initialWorkdayCheckData?: WorkerPortalWorkdayCheckList | null;
  initialPayslipData?: WorkerPortalPayslipList | null;
  initialNowMs?: number;
}) {
  const [activeSubTab, setActiveSubTab] =
    useState<WorkerPayrollSubTabId>(initialSubTab);

  return (
    <div className="space-y-4" data-testid="worker-payroll-tabs">
      <div
        role="tablist"
        aria-label="Phân mục Bảng lương của tôi"
        className="grid grid-cols-2 gap-2 rounded-2xl border border-border bg-surface p-1.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeSubTab === "check"}
          data-testid="worker-payroll-subtab-check"
          className={cn(
            "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition-colors",
            activeSubTab === "check"
              ? "bg-primary text-white shadow-sm"
              : "text-foreground hover:bg-surface-muted",
          )}
          onClick={() => setActiveSubTab("check")}
        >
          <ClipboardCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Check công</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeSubTab === "payslips"}
          data-testid="worker-payroll-subtab-payslips"
          className={cn(
            "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition-colors",
            activeSubTab === "payslips"
              ? "bg-primary text-white shadow-sm"
              : "text-foreground hover:bg-surface-muted",
          )}
          onClick={() => setActiveSubTab("payslips")}
        >
          <Banknote className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Phiếu lương</span>
        </button>
      </div>

      {activeSubTab === "check" ? (
        <WorkerWorkdayCheckPanel
          initialData={initialWorkdayCheckData}
          initialNowMs={initialNowMs}
        />
      ) : (
        <WorkerPayslipsPanel initialData={initialPayslipData} />
      )}
    </div>
  );
}
