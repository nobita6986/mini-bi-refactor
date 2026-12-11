"use client";

/**
 * ActivePageLabel — Client Component cho nhãn ngữ cảnh A1/A2 và thanh tiến trình điều hướng.
 * - Dùng `usePathname()` + `useSearchParams()` cùng shared matcher `findActiveNavEntry`
 *   để đọc nhãn sr-only "Đang ở trang: X" chỉ khi mục sở hữu hiển thị trong danh sách
 *   menu đã lọc của actor hiện tại (không bao giờ lộ tên mục bị ẩn).
 * - Thanh tiến trình mảnh 2px (`.bi-route-progress`) và định tuyến focus về `h1`
 *   CHỈ chạy khi đổi `pathname` (chuyển trang thật), tuyệt đối không chạy khi đổi
 *   query string / tab nội trang (`?tab=...`, bộ lọc, phân trang) và không áp WAAPI
 *   ẩn/mờ lên `<main>`, `<header>`, `<section>`, hàng bảng hay nút tab để tránh nháy hình.
 */

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

import { findActiveNavEntry, type NavMenuEntry } from "@/lib/navigation/registry";

const ROUTE_PROGRESS_SAFETY_MS = 8000;

let lastCommittedPathname: string | null = null;
let pendingRouteNavigation = false;

export interface RouteProgressLinkLike {
  readonly rawHref: string | null;
  readonly href: string;
  readonly target: string;
  readonly hasDownload: boolean;
}

function normalizePathname(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

export function shouldStartRouteProgress(
  link: RouteProgressLinkLike,
  currentLocation: Pick<Location, "href" | "origin" | "pathname">,
): boolean {
  if (link.target && link.target !== "_self") return false;
  if (link.hasDownload) return false;
  if (
    !link.rawHref ||
    link.rawHref.startsWith("#") ||
    link.rawHref.startsWith("mailto:") ||
    link.rawHref.startsWith("tel:")
  ) {
    return false;
  }

  let url: URL;
  try {
    url = new URL(link.href, currentLocation.href);
  } catch {
    return false;
  }
  if (url.origin !== currentLocation.origin) return false;

  const nextPathname = normalizePathname(url.pathname);
  // Bỏ qua endpoint tải file/API và đổi ?tab= / bộ lọc cùng pathname để tránh thanh loading bị treo hoặc nháy.
  if (nextPathname === "/api" || nextPathname.startsWith("/api/")) return false;
  if (nextPathname === normalizePathname(currentLocation.pathname)) return false;

  return true;
}

function clearTimers(timers: number[]) {
  for (const id of timers) {
    window.clearTimeout(id);
  }
  timers.length = 0;
}

export function ActivePageLabel({
  items,
}: {
  items: ReadonlyArray<Pick<NavMenuEntry, "id" | "label">>;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const active = findActiveNavEntry(pathname, items, searchParams);
  const [progressState, setProgressState] = useState<"idle" | "loading" | "completing">(() =>
    pendingRouteNavigation ? "loading" : "idle",
  );
  const timersRef = useRef<number[]>([]);
  const finishingPathRef = useRef<string | null>(null);

  useEffect(() => {
    const timers = timersRef.current;
    const onDocumentClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target;
      if (!(target instanceof Element)) return;

      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;

      if (
        !shouldStartRouteProgress(
          {
            rawHref: anchor.getAttribute("href"),
            href: anchor.href,
            target: anchor.target,
            hasDownload: anchor.hasAttribute("download"),
          },
          window.location,
        )
      ) {
        return;
      }

      clearTimers(timers);
      finishingPathRef.current = null;
      pendingRouteNavigation = true;
      setProgressState("loading");
      timers.push(
        window.setTimeout(() => {
          pendingRouteNavigation = false;
          setProgressState("idle");
        }, ROUTE_PROGRESS_SAFETY_MS),
      );
    };

    // Dùng capture phase để bắt click trên Next.js <Link> trước khi React gọi preventDefault() ở bubble phase.
    document.addEventListener("click", onDocumentClick, true);
    return () => {
      document.removeEventListener("click", onDocumentClick, true);
      clearTimers(timers);
    };
  }, []);

  useEffect(() => {
    const hadPendingNavigation = pendingRouteNavigation;
    const pathChanged =
      (lastCommittedPathname !== null && lastCommittedPathname !== pathname) ||
      hadPendingNavigation;
    const resumingFinish = finishingPathRef.current === pathname;

    lastCommittedPathname = pathname;
    pendingRouteNavigation = false;

    if (!pathChanged && !resumingFinish) return;

    clearTimers(timersRef.current);
    finishingPathRef.current = pathname;

    if (pathChanged) {
      const mainEl = document.querySelector("main");
      if (mainEl instanceof HTMLElement) {
        // Accessibility focus routing when previous focused element was unmounted
        if (!document.activeElement || document.activeElement === document.body) {
          const heading = mainEl.querySelector<HTMLElement>("h1");
          if (heading) {
            if (!heading.hasAttribute("tabindex")) {
              heading.setAttribute("tabindex", "-1");
            }
            heading.focus({ preventScroll: true });
          }
        }
      }
    }

    const timers = timersRef.current;
    timers.push(
      window.setTimeout(() => {
        setProgressState("loading");
      }, 0),
      window.setTimeout(() => {
        setProgressState("completing");
      }, 55),
      window.setTimeout(() => {
        finishingPathRef.current = null;
        setProgressState("idle");
      }, 310),
    );

    return () => {
      clearTimers(timers);
    };
  }, [pathname]);

  return (
    <>
      {progressState !== "idle" ? (
        <div
          aria-hidden="true"
          data-route-progress={progressState}
          className="bi-route-progress"
        />
      ) : null}
      {active ? <p className="sr-only">Đang ở trang: {active.label}</p> : null}
    </>
  );
}
