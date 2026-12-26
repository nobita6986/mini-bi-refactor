import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { failJson } from "@/lib/http/direct-entry-api-guard";
import {
  handleDeleteSalaryAdvanceDisbursementBatch,
  handleGetSalaryAdvanceDisbursementBatchDetail,
  handlePatchUpdateSalaryAdvanceDisbursementBatch,
} from "@/lib/salary-advance/salary-advance-api";
import { createSalaryAdvanceRepository } from "@/lib/salary-advance/salary-advance-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const repository = createSalaryAdvanceRepository();
const resolveSession = () =>
  getDirectEntryActor(createDirectEntryActorRepository());

export async function GET(
  request: Request,
  context: { params: Promise<{ batchId: string }> },
): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  const { batchId } = await context.params;
  return handleGetSalaryAdvanceDisbursementBatchDetail(
    request,
    batchId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    { resolveSession, repository },
  );
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ batchId: string }> },
): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  const { batchId } = await context.params;
  return handlePatchUpdateSalaryAdvanceDisbursementBatch(
    request,
    batchId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    { resolveSession, repository },
  );
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ batchId: string }> },
): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  const { batchId } = await context.params;
  return handleDeleteSalaryAdvanceDisbursementBatch(
    request,
    batchId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    { resolveSession, repository },
  );
}
