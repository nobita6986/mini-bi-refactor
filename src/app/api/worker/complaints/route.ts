import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleWorkerCreateComplaint,
  handleWorkerListComplaints,
} from "@/lib/worker-complaints/api";
import { createWorkerComplaintsRepository } from "@/lib/worker-complaints/repository";
import { createWorkerComplaintPhotoStorage } from "@/lib/worker-complaints/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkerComplaintsRepository(),
    storage: createWorkerComplaintPhotoStorage(),
  };
}

export async function GET(request: Request): Promise<Response> {
  return handleWorkerListComplaints(
    request,
    process.env.WORKER_PORTAL_ENABLED,
    dependencies(),
  );
}

export async function POST(request: Request): Promise<Response> {
  return handleWorkerCreateComplaint(
    request,
    process.env.WORKER_PORTAL_ENABLED,
    dependencies(),
  );
}
