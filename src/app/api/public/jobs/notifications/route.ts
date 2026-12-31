import { handleGetPublicNotifications } from "@/lib/worker-notifications/api";
import { createWorkerNotificationsRouteDeps } from "@/lib/worker-notifications/route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetPublicNotifications(
    request,
    createWorkerNotificationsRouteDeps(),
  );
}
