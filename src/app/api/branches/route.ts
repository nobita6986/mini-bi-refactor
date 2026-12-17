import "server-only";

import {
  handleCreateBranch,
  handleListBranches,
} from "@/lib/branches/branch-api";
import { createDefaultBranchApiDependencies } from "@/lib/branches/branch-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleListBranches(request, createDefaultBranchApiDependencies());
}

export async function POST(request: Request): Promise<Response> {
  return handleCreateBranch(request, createDefaultBranchApiDependencies());
}
