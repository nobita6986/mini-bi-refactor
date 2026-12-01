import Image from "next/image";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { LoginForm } from "@/components/auth/login-form";
import { resolveWorkerPortalSession } from "@/lib/worker-portal/session-context";

export async function PublicWorkerLogin() {
  if (process.env.WORKER_PORTAL_ENABLED !== "true") notFound();
  if ((await resolveWorkerPortalSession()).ok) redirect("/worker/profile");

  return (
    <main className="flex min-h-full flex-1 flex-col items-center justify-center p-4">
      <div className="w-full max-w-md rounded-[12px] border border-border border-t-2 border-t-primary bg-surface p-7 shadow-[var(--shadow-card-hover)]">
        <div className="flex items-center gap-2.5">
          <Image
            unoptimized
            src="/brand/hrpartner-logo.png"
            alt="HR Partner"
            width={2166}
            height={1706}
            className="h-9 w-auto"
          />
          <span className="inline-flex items-center rounded-md bg-[var(--selected-bg)] px-2.5 py-0.5 text-[11px] font-medium uppercase tracking-wider text-primary">
            HR Partner · Cổng Người lao động
          </span>
        </div>
        <h1 className="mt-3 mb-1 text-2xl font-semibold tracking-tight text-[var(--navy)]">
          Đăng nhập
        </h1>
        <p className="mb-6 text-sm text-muted">
          Đăng nhập bằng 12 số CCCD để xem hồ sơ, lịch sử làm việc và chấm công.
        </p>
        <LoginForm destination="/worker/profile" workerOnly />
        <div className="mt-5 border-t border-border/60 pt-4">
          <Link
            href="/viec-lam"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-muted transition hover:text-primary"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            <span>Quay lại Việc làm miền Bắc</span>
          </Link>
        </div>
      </div>
    </main>
  );
}
