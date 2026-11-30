import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { failJson } from "@/lib/http/direct-entry-api-guard";
import { handleRecruitmentJobApplicationNotifications } from "@/lib/recruitment-posts/applications-api";
import { createRecruitmentJobApplicationsRepository } from "@/lib/recruitment-posts/applications-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createRecruitmentJobApplicationsRepository(),
};

export async function GET(request: Request): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  return handleRecruitmentJobApplicationNotifications(
    request,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
