import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { readOwnSubmissionDuplicateCccdPreflight } from "@/lib/direct-entry/submission-read-api";
import { createSubmissionReadRepository } from "@/lib/direct-entry/submission-read-repository";
import { noStoreJson } from "@/lib/http/direct-entry-api-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ submissionId: string }> },
): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return noStoreJson({ ok: false, code: "NOT_FOUND" }, 404);
  }
  const { submissionId } = await context.params;
  return readOwnSubmissionDuplicateCccdPreflight(request, submissionId, "true", {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createSubmissionReadRepository(),
  });
}
