import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createBranchAttachmentStorage } from "@/lib/branches/branch-attachment-storage";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import type { AssetApiDependencies } from "./asset-api";
import { dispatchAssetNotificationPush } from "./asset-push-bridge";
import { createAssetRepository } from "./asset-repository";

export function createDefaultAssetApiDependencies(): AssetApiDependencies {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createAssetRepository(),
    storage: createBranchAttachmentStorage(),
    dispatchPush: (input) => dispatchAssetNotificationPush(input),
  };
}
