import "server-only";

import {
  handleGetFacebookWebhook,
  handlePostFacebookWebhook,
} from "@/lib/crm/crm-inbox-api";
import { createCrmInboxRepository } from "@/lib/crm/crm-inbox-repository";
import { createPushRepository } from "@/lib/push/push-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  repository: createCrmInboxRepository(),
  pushRepository: createPushRepository(),
};

export async function GET(request: Request): Promise<Response> {
  return handleGetFacebookWebhook(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostFacebookWebhook(request, dependencies);
}
