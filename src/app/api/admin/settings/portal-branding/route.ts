import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleGetAdminPortalBranding,
  handleMutateAdminPortalBranding,
} from "@/lib/portal/portal-branding-api";
import { createServicePortalBrandingRepository } from "@/lib/portal/portal-branding-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createServicePortalBrandingRepository(),
};

export async function GET(request: Request): Promise<Response> {
  return handleGetAdminPortalBranding(request, dependencies);
}

export async function POST(request: Request): Promise<Response> {
  return handleMutateAdminPortalBranding(request, dependencies);
}
