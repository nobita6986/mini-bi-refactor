import "server-only";

import { guardApiSession } from "@/lib/auth/api-session-guard";
import { handleReportingOverviewGet } from "@/lib/reporting/reporting-overview-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reporting/overview
 *
 * Server-aggregated recruitment & workforce overview read endpoint for Mobile/API clients.
 * Matches sibling /api/reporting/* routes (session-guarded, internal HRP actors only).
 */
export async function GET(request: Request): Promise<Response> {
  return handleReportingOverviewGet(request, { guardSession: guardApiSession });
}
