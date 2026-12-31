import { handlePostTrackNotificationOpen } from "@/lib/worker-notifications/api";
import { createWorkerNotificationsRouteDeps } from "@/lib/worker-notifications/route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/public/jobs/notifications/[campaignId]/track-open">,
): Promise<Response> {
  const { campaignId } = await ctx.params;
  return handlePostTrackNotificationOpen(
    request,
    campaignId,
    createWorkerNotificationsRouteDeps(),
  );
}
