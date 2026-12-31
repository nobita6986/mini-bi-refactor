import { handlePostWorkerNotificationsReadAll } from "@/lib/worker-notifications/api";
import { createWorkerNotificationsRouteDeps } from "@/lib/worker-notifications/route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return handlePostWorkerNotificationsReadAll(
    request,
    process.env.WORKER_PORTAL_ENABLED,
    createWorkerNotificationsRouteDeps(),
  );
}
