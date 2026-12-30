import { handlePostWorkerNotificationRead } from "@/lib/worker-notifications/api";
import { createWorkerNotificationsRouteDeps } from "@/lib/worker-notifications/route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/worker/notifications/[notificationId]/read">,
): Promise<Response> {
  const { notificationId } = await ctx.params;
  return handlePostWorkerNotificationRead(
    request,
    notificationId,
    process.env.WORKER_PORTAL_ENABLED,
    createWorkerNotificationsRouteDeps(),
  );
}
