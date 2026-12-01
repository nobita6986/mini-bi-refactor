import "server-only";

import { createAuthLoginResponse } from "@/lib/auth/auth-session-core";
import { createAuthDependencies } from "@/lib/auth/auth-route-composition";
import { isPublicJobHost } from "@/lib/portal/host";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const workerOnly = isPublicJobHost(request.headers.get("host"), process.env.PUBLIC_JOBS_PREVIEW_HOST);
  return createAuthLoginResponse(request, { ...createAuthDependencies(), workerOnly });
}
