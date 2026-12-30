import {
  handleAdminGetCampaign,
  handleAdminPatchCampaign,
} from "@/lib/worker-notifications/api";
import { createWorkerNotificationsRouteDeps } from "@/lib/worker-notifications/route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  ctx: RouteContext<"/api/admin/worker-notifications/[campaignId]">,
): Promise<Response> {
  const { campaignId } = await ctx.params;
  return handleAdminGetCampaign(
    request,
    campaignId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    createWorkerNotificationsRouteDeps(),
  );
}

export async function PATCH(
  request: Request,
  ctx: RouteContext<"/api/admin/worker-notifications/[campaignId]">,
): Promise<Response> {
  const { campaignId } = await ctx.params;
  return handleAdminPatchCampaign(
    request,
    campaignId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    createWorkerNotificationsRouteDeps(),
  );
}
