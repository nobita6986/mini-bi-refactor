/**
 * Client-side event bus synchronizing the live `Duyệt phép` pending approval badge
 * count between LeaveManagementWorkspace and AppShell nav components (DesktopNav & MobileNav).
 */

export const LEAVE_PENDING_COUNT_UPDATED_EVENT = "bi:leave-pending-count-updated";

function normalizePendingCount(count: number): number {
  if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) {
    return 0;
  }
  return Math.trunc(count);
}

export function dispatchLeavePendingApprovalCount(count: number): void {
  if (typeof window === "undefined") return;
  const normalized = normalizePendingCount(count);
  window.dispatchEvent(
    new CustomEvent<{ count: number }>(LEAVE_PENDING_COUNT_UPDATED_EVENT, {
      detail: { count: normalized },
    }),
  );
}

export function subscribeLeavePendingApprovalCount(
  listener: (count: number) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<{ count?: unknown }>).detail;
    if (detail && typeof detail.count === "number") {
      listener(normalizePendingCount(detail.count));
    }
  };
  window.addEventListener(LEAVE_PENDING_COUNT_UPDATED_EVENT, handler);
  return () => {
    window.removeEventListener(LEAVE_PENDING_COUNT_UPDATED_EVENT, handler);
  };
}
