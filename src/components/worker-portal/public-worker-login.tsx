import { notFound, redirect } from "next/navigation";
import { LoginForm } from "@/components/auth/login-form";
import { resolveWorkerPortalSession } from "@/lib/worker-portal/session-context";

export async function PublicWorkerLogin() {
  if (process.env.WORKER_PORTAL_ENABLED !== "true") notFound();
  if ((await resolveWorkerPortalSession()).ok) redirect("/worker/profile");

  return (
    <main className="mx-auto my-8 w-full max-w-md px-4">
      <a href="/viec-lam" className="mb-4 inline-block font-medium text-primary">← Việc làm miền Bắc</a>
      <section className="rounded-xl border border-border bg-surface p-6 shadow-sm">
        <h1 className="mb-5 text-xl font-semibold">Đăng nhập người lao động</h1>
        <LoginForm destination="/worker/profile" workerOnly />
      </section>
    </main>
  );
}
