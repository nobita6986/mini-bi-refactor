"use client";

import Link from "next/link";
import { BarChart3, LayoutGrid } from "lucide-react";

import { cn } from "@/lib/utils";
import styles from "./home-workspace.module.css";

export type OverviewMode = "home" | "dashboard";

export type OverviewModeSwitcherProps = {
  activeMode: OverviewMode;
  /** Mặc định `true` (khi render ở `/dashboard`); ở `/` truyền `summary.capabilities.has_recruitment_reporting_scope`. */
  canViewDashboard?: boolean;
  className?: string;
};

export function OverviewModeSwitcher({
  activeMode,
  canViewDashboard = true,
  className,
}: OverviewModeSwitcherProps) {
  if (!canViewDashboard && activeMode === "home") {
    return null;
  }

  return (
    <nav
      aria-label="Chế độ tổng quan"
      data-testid="overview-mode-switcher"
      className={cn(styles.modeSwitcher, className)}
    >
      <Link
        href="/"
        data-active={activeMode === "home" ? "true" : "false"}
        data-home-touch="true"
        aria-current={activeMode === "home" ? "page" : undefined}
        className={styles.modeLink}
      >
        <LayoutGrid className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>Không gian của tôi</span>
      </Link>
      {canViewDashboard ? (
        <Link
          href="/dashboard"
          data-active={activeMode === "dashboard" ? "true" : "false"}
          data-home-touch="true"
          aria-current={activeMode === "dashboard" ? "page" : undefined}
          className={styles.modeLink}
        >
          <BarChart3 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Báo cáo chuyên sâu</span>
        </Link>
      ) : null}
    </nav>
  );
}
