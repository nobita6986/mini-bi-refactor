import "server-only";

/**
 * GET / POST /api/direct-entry/workers/permanent-over-90d
 *
 * Rà soát và chuyển trạng thái ON -> OFF cho NLĐ Chính thức (PERMANENT) làm việc liên tục
 * không gián đoạn quá 90 ngày (chế độ công ty giới hạn thời gian hưởng hoa hồng).
 * Gate DIRECT_ENTRY_API_ENABLED chạy trước khi đọc request hay resolve session.
 */
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  applyPermanentOver90dOff,
  listPermanentOver90dCandidates,
} from "@/lib/direct-entry/permanent-over-90d-api";
import { createPermanentOver90dRepository } from "@/lib/direct-entry/permanent-over-90d-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return Response.json(
      { ok: false, code: "NOT_FOUND" },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  return listPermanentOver90dCandidates(request, "true", {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createPermanentOver90dRepository(),
  });
}

export async function POST(request: Request): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return Response.json(
      { ok: false, code: "NOT_FOUND" },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  return applyPermanentOver90dOff(request, "true", {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createPermanentOver90dRepository(),
  });
}
