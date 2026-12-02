import Link from "next/link";

import { ACCESS_DENIED_MESSAGE, authUiErrorMessage } from "@/lib/auth/auth-ui";

/**
 * P3-W03-S02B - UX chung cho truong hop auth hop le nhung thieu quyen truy cap resource.
 * Khong nhan/hien thong tin noi bo (actor, quyen, pham vi) hay ma loi raw. Link chi ve trang an toan.
 */
export function AccessDenied({
  homeHref,
  homeLabel,
}: {
  homeHref?: string;
  homeLabel?: string;
} = {}) {
  return (
    <main className="flex min-h-full flex-1 items-center justify-center p-4">
      <div role="alert" className="w-full max-w-sm rounded-xl border border-border bg-surface p-6 text-center shadow-xs">
        <h1 className="mb-2 text-lg font-semibold text-foreground">{ACCESS_DENIED_MESSAGE}</h1>
        <p className="mb-5 text-sm text-muted">
          Bạn có thể quay về trang chính hoặc đăng nhập lại.
        </p>
        <div className="flex flex-col gap-2">
          {homeHref ? (
            <Link href={homeHref}
              className="inline-flex min-h-11 h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-on-primary hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring/40">
              {homeLabel ?? "Về trang chính"}
            </Link>
          ) : (
            <Link href="/dashboard"
              className="inline-flex min-h-11 h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-on-primary hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring/40">
              Về Dashboard
            </Link>
          )}
          <Link href="/login"
            className="inline-flex min-h-11 h-11 items-center justify-center rounded-md border border-border bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring/40">
            Đăng nhập
          </Link>
        </div>
      </div>
    </main>
  );
}

/**
 * P3-W03-S02B-R1 - Auth hop le nhung actor mapping thieu/disabled: thong bao chung, khong phan biet.
 */
export function AccountUnavailable() {
  return (
    <main className="flex min-h-full flex-1 items-center justify-center p-4">
      <div role="alert" className="w-full max-w-sm rounded-xl border border-border bg-surface p-6 text-center shadow-xs">
        <h1 className="mb-2 text-lg font-semibold text-foreground">{authUiErrorMessage("ACCOUNT_NOT_AVAILABLE")}</h1>
        <div className="flex flex-col gap-2">
          <Link href="/login"
            className="inline-flex min-h-11 h-11 items-center justify-center rounded-md border border-border bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring/40">
            Đăng nhập
          </Link>
        </div>
      </div>
    </main>
  );
}
