import { handlePublicJobApply } from "@/lib/portal/apply-handler";
import { defaultQuickApplyRateLimiter } from "@/lib/portal/apply-rate-limit";
import { submitPublicJobApplication } from "@/lib/portal/jobs-reader";
import { resolveServerWorkerApplyContact } from "@/lib/portal/worker-nav";
import {
  notifyJobApplicationUpdate,
  trackCampaignApplyFailOpen,
} from "@/lib/worker-notifications/push-bridge";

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
    onApplicationAccepted: async ({ application_id, slug: acceptedSlug, campaign_id }) => {
      await Promise.allSettled([
        trackCampaignApplyFailOpen({ campaign_id, application_id }),
        notifyJobApplicationUpdate({
          application_id,
          kind: "RECEIVED",
          slug: acceptedSlug,
        }),
      ]);
    },
  });
}
