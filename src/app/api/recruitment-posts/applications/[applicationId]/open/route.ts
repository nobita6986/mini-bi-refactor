import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { failJson } from "@/lib/http/direct-entry-api-guard";
import { handleRecruitmentJobApplicationOpen } from "@/lib/recruitment-posts/applications-api";
import { createRecruitmentJobApplicationsRepository } from "@/lib/recruitment-posts/applications-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createRecruitmentJobApplicationsRepository(),
};

export async function POST(
  request: Request,
  context: { params: Promise<{ applicationId: string }> },
): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  const { applicationId } = await context.params;
  return handleRecruitmentJobApplicationOpen(
    request,
    applicationId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
