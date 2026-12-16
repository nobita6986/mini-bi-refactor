import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleWorkerCreateReferral,
  handleWorkerGetReferrals,
} from "@/lib/worker-referrals/api";
import { createWorkerReferralsRepository } from "@/lib/worker-referrals/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkerReferralsRepository(),
  };
}

export async function GET(request: Request): Promise<Response> {
  return handleWorkerGetReferrals(
    request,
    process.env.WORKER_PORTAL_ENABLED,
    dependencies(),
  );
}

export async function POST(request: Request): Promise<Response> {
  return handleWorkerCreateReferral(
    request,
    process.env.WORKER_PORTAL_ENABLED,
    dependencies(),
  );
}
