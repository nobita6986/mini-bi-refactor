import "server-only";

import { handlePostCrmPriorityReclaimCron } from "@/lib/crm/crm-api";
import { createCrmRepository } from "@/lib/crm/crm-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  repository: createCrmRepository(),
};

export async function POST(request: Request): Promise<Response> {
  return handlePostCrmPriorityReclaimCron(request, dependencies);
}
