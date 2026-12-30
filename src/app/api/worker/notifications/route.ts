import { handleGetWorkerNotifications } from "@/lib/worker-notifications/api";
import { createWorkerNotificationsRouteDeps } from "@/lib/worker-notifications/route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetWorkerNotifications(
    request,
    process.env.WORKER_PORTAL_ENABLED,
    createWorkerNotificationsRouteDeps(),
  );
}
