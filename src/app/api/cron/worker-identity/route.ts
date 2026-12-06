import "server-only";

import { postWorkerIdentityCron } from "@/lib/direct-entry/worker-identity-transfer-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return postWorkerIdentityCron(request);
}
