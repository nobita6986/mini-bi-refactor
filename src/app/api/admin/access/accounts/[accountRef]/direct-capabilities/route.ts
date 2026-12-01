import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { failJson } from "@/lib/http/direct-entry-api-guard";
import {
  grantAccountDirectCapabilityAdmin,
  listAccountDirectCapabilitiesAdmin,
  revokeAccountDirectCapabilityAdmin,
} from "@/lib/admin/permission-group-api";
import { createServicePermissionGroupRepository } from "@/lib/admin/permission-group-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createServicePermissionGroupRepository(),
};

export async function GET(
  request: Request,
  context: { params: Promise<{ accountRef: string }> },
): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  const { accountRef } = await context.params;
  return listAccountDirectCapabilitiesAdmin(
    request,
    accountRef,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ accountRef: string }> },
): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  const { accountRef } = await context.params;
  return grantAccountDirectCapabilityAdmin(
    request,
    accountRef,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ accountRef: string }> },
): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  const { accountRef } = await context.params;
  return revokeAccountDirectCapabilityAdmin(
    request,
    accountRef,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
