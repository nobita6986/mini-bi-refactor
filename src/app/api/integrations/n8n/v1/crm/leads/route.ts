import "server-only";

import { postN8nCrmLeadIngest } from "@/lib/crm/n8n-ingest-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return postN8nCrmLeadIngest(request);
}
