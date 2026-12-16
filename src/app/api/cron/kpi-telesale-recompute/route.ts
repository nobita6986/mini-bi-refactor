import "server-only";

import { handlePostTelesaleKpiRecomputeCron } from "@/lib/kpi/telesale-kpi-api";
import { createTelesaleKpiRepository } from "@/lib/kpi/telesale-kpi-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    repository: createTelesaleKpiRepository(),
  };
}

export async function POST(request: Request): Promise<Response> {
  return handlePostTelesaleKpiRecomputeCron(request, dependencies());
}
