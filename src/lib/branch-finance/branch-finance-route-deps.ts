import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import type { BranchFinanceApiDependencies } from "./branch-finance-api";
import { createBranchFinanceRepository } from "./branch-finance-repository";

export function createDefaultBranchFinanceApiDependencies(): BranchFinanceApiDependencies {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createBranchFinanceRepository(),
  };
}
