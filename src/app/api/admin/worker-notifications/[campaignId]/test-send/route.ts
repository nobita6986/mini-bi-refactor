import { handleAdminTestSendCampaign } from "@/lib/worker-notifications/api";
import { createWorkerNotificationsRouteDeps } from "@/lib/worker-notifications/route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/admin/worker-notifications/[campaignId]/test-send">,
): Promise<Response> {
  const { campaignId } = await ctx.params;
  return handleAdminTestSendCampaign(
    request,
    campaignId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    createWorkerNotificationsRouteDeps(),
  );
}
