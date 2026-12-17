import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import type { BranchApiDependencies } from "./branch-api";
import { createBranchAttachmentStorage } from "./branch-attachment-storage";
import { createBranchRepository } from "./branch-repository";

export function createDefaultBranchApiDependencies(): BranchApiDependencies {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createBranchRepository(),
    storage: createBranchAttachmentStorage(),
  };
}
