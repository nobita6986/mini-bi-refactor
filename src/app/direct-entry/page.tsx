import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { DirectEntryShell } from "@/components/direct-entry/direct-entry-shell";
import { resolveSafeAuthDestination } from "@/lib/auth/auth-ui";
import { decideDirectEntryPageAccess } from "@/lib/auth/direct-entry-page-access";
import { canManageWorkerReviewHolds } from "@/lib/navigation/registry-capability";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";
import { isDirectEntryUiEnabled } from "@/lib/direct-entry/ui-model";

export const dynamic = "force-dynamic";

export const metadata = { title: "Nhập liệu trực tiếp" };

function buildSafeDirectEntryPath(
  resolved?: Record<string, string | string[] | undefined>,
): string {
  if (!resolved) return "/direct-entry";
  const params = new URLSearchParams();
  const rawProjectId = Array.isArray(resolved.project_id)
    ? resolved.project_id[0]
    : resolved.project_id;
  const rawWorkerId = Array.isArray(resolved.worker_id)
    ? resolved.worker_id[0]
    : resolved.worker_id;
  const rawRecruiterId = Array.isArray(resolved.recruiter_id)
    ? resolved.recruiter_id[0]
    : resolved.recruiter_id;
  if (typeof rawProjectId === "string" && rawProjectId.trim() !== "") {
    params.set("project_id", rawProjectId.trim());
  }
  if (typeof rawWorkerId === "string" && rawWorkerId.trim() !== "") {
    params.set("worker_id", rawWorkerId.trim());
  }
  if (typeof rawRecruiterId === "string" && rawRecruiterId.trim() !== "") {
    params.set("recruiter_id", rawRecruiterId.trim());
  }
  const qs = params.toString();
  const safe = resolveSafeAuthDestination(qs ? `/direct-entry?${qs}` : "/direct-entry");
  return safe === "/direct-entry" || safe.startsWith("/direct-entry?") ? safe : "/direct-entry";
}

function resolveDirectEntryLoginNext(
  headerPath: string | null,
  resolved?: Record<string, string | string[] | undefined>,
): string {
  if (typeof headerPath === "string" && headerPath.length > 0) {
    const safe = resolveSafeAuthDestination(headerPath);
    if (safe === "/direct-entry" || safe.startsWith("/direct-entry?")) {
      return safe;
    }
  }
  return buildSafeDirectEntryPath(resolved);
}

export default async function DirectEntryPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
  const uiEnabled = isDirectEntryUiEnabled(process.env.DIRECT_ENTRY_UI_ENABLED);

  // P3-W06A R1: dung `resolveActorForRequest` (React cache, request-scoped)
  // thay vi goi truc tiep `getDirectEntryActor`/`resolveSessionWithBoundedRetry`
  // o day. Layout (AppShell) da goi `resolveNavActorForAppShell` → cung cache
  // key → chi 1 lan Supabase getUser + 1 lan actor repository resolution.
  //
  // Khi Direct Entry UI flag off, layout khong can actor va khong query;
  // page cung khong query (chi can NOT_FOUND → trang 404). Tranh hoan toan
  // actor query thua.
  const actor = uiEnabled
    ? await resolveActorForRequest().catch(() => null)
    : null;

  switch (decideDirectEntryPageAccess({ uiEnabled, actor })) {
    case "NOT_FOUND":
      notFound();
      // notFound() tra ve never; cac nhanh sau khong the chay.
    case "REDIRECT_LOGIN": {
      const [headerStore, resolvedSearchParams] = await Promise.all([
        headers(),
        searchParams ?? Promise.resolve(undefined),
      ]);
      const safeNext = resolveDirectEntryLoginNext(
        headerStore.get("x-hrp-request-path"),
        resolvedSearchParams,
      );
      redirect(`/login?next=${encodeURIComponent(safeNext)}`);
    }
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable />;
    case "ACCESS_DENIED":
      return <AccessDenied />;
    case "ALLOW": {
      const projection = actor !== null && actor.ok ? actor.actor : null;
      const canManageReviewHolds = canManageWorkerReviewHolds(projection);
      const resolvedSearchParams = searchParams ? await searchParams : undefined;
      const safePath = buildSafeDirectEntryPath(resolvedSearchParams);
      const queryIndex = safePath.indexOf("?");
      const parsed = queryIndex >= 0 ? new URLSearchParams(safePath.slice(queryIndex + 1)) : null;
      const initialProjectId = parsed?.get("project_id") ?? undefined;
      const initialWorkerId = parsed?.get("worker_id") ?? undefined;
      const initialRecruiterId = parsed?.get("recruiter_id") ?? undefined;
      return (
        <DirectEntryShell
          mode={process.env.DIRECT_ENTRY_API_ENABLED === "true" ? "live" : "demo"}
          initialProjectId={initialProjectId}
          initialWorkerId={initialWorkerId}
          initialRecruiterId={initialRecruiterId}
          canManageReviewHolds={canManageReviewHolds}
        />
      );
    }
  }
}
