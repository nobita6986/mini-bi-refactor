import { handlePublicJobApply } from "@/lib/portal/apply-handler";
import { defaultQuickApplyRateLimiter } from "@/lib/portal/apply-rate-limit";
import { submitPublicJobApplication } from "@/lib/portal/jobs-reader";
import { resolveServerWorkerApplyContact } from "@/lib/portal/worker-nav";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/public/jobs/[slug]/apply">,
): Promise<Response> {
  const { slug } = await ctx.params;
  return handlePublicJobApply(request, slug, {
    rateLimiter: defaultQuickApplyRateLimiter,
    resolveWorkerContact: resolveServerWorkerApplyContact,
    submit: submitPublicJobApplication,
  });
}
