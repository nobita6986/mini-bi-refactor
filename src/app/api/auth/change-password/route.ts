import "server-only";

import { createChangePasswordResponse } from "@/lib/auth/change-password-core";
import { createChangePasswordDependencies } from "@/lib/auth/change-password-route-composition";
import { isPublicJobHost } from "@/lib/portal/host";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const workerOnly = isPublicJobHost(request.headers.get("host"), process.env.PUBLIC_JOBS_PREVIEW_HOST);
  return createChangePasswordResponse(request, { ...createChangePasswordDependencies(), workerOnly });
}
