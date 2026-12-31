import {
  handleDeletePublicPushDevice,
  handlePutPublicPushDevice,
} from "@/lib/worker-notifications/api";
import { createWorkerNotificationsRouteDeps } from "@/lib/worker-notifications/route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(request: Request): Promise<Response> {
  return handlePutPublicPushDevice(
    request,
    process.env.WORKER_PORTAL_ENABLED,
    createWorkerNotificationsRouteDeps(),
  );
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeletePublicPushDevice(
    request,
    createWorkerNotificationsRouteDeps(),
  );
}
