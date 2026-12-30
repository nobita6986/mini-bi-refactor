import "server-only";

import { getDirectEntryActor } from "../auth/direct-entry-session.ts";
import { createDirectEntryActorRepository } from "../direct-entry/actor-context-repository.ts";
import { createWorkerNotificationsRepository } from "./repository.ts";
import type { WorkerNotificationsApiDependencies } from "./api.ts";

export function createWorkerNotificationsRouteDeps(): WorkerNotificationsApiDependencies {
  return {
    repository: createWorkerNotificationsRepository(),
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  };
}
