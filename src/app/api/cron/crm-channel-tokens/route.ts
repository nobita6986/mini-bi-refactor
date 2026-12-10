import "server-only";

import { handlePostCrmChannelTokensCron } from "@/lib/crm/crm-inbox-api";
import { createCrmInboxRepository } from "@/lib/crm/crm-inbox-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  repository: createCrmInboxRepository(),
};

export async function POST(request: Request): Promise<Response> {
  return handlePostCrmChannelTokensCron(request, dependencies);
}
