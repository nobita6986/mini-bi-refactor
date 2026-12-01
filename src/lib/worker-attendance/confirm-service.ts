import "server-only";

import type {
  ConfirmedPunchResult,
  RepoOutcome,
  WorkerAttendanceRepository,
} from "./repository.ts";
import {
  verifyAttendancePhotoBytes,
  type WorkerAttendanceStorage,
} from "./storage.ts";

export type ConfirmWorkerAttendanceInput = {
  repository: WorkerAttendanceRepository;
  storage: WorkerAttendanceStorage;
  auth_subject: string;
  app_user_id: string;
  session_id: string;
  intent_id: string;
};

export type ConfirmWorkerAttendanceOutcome =
  | { ok: true; data: ConfirmedPunchResult }
  | {
      ok: false;
      kind: "db_rejected" | "ambiguous";
      status: number;
      code: string;
    };

async function bestEffortDeleteStaging(
  storage: WorkerAttendanceStorage,
  stagingKey: string | null,
): Promise<void> {
  if (!stagingKey || !storage.available()) return;
  try {
    await storage.deleteObject(stagingKey);
  } catch {
    // 1-day staging S3 Lifecycle rule + reaper guarantee eventual cleanup
  }
}

export async function confirmWorkerAttendanceIntent(
  input: ConfirmWorkerAttendanceInput,
): Promise<ConfirmWorkerAttendanceOutcome> {
  const { repository, storage } = input;

  const pre = await repository.getIntentForConfirm({
    auth_subject: input.auth_subject,
    app_user_id: input.app_user_id,
    session_id: input.session_id,
    intent_id: input.intent_id,
  });
  if (!pre.ok) {
    return pre;
  }

  const intent = pre.data;

  // Idempotent replay: DB already committed in an earlier attempt (response may have been lost).
  // Re-verify worker lock/session via confirmIntent WITHOUT touching staging S3 again.
  if (intent.status === "CONFIRMED") {
    const replay = await repository.confirmIntent({
      auth_subject: input.auth_subject,
      app_user_id: input.app_user_id,
      session_id: input.session_id,
      intent_id: input.intent_id,
      photo_uploaded: intent.photo_required,
    });
    if (replay.ok) {
      await bestEffortDeleteStaging(storage, intent.photo_storage_key);
    }
    return replay;
  }

  if (intent.status === "ABORTED") {
    return {
      ok: false,
      kind: "db_rejected",
      status: 409,
      code: "WORKER_ATTENDANCE_INTENT_ABORTED",
    };
  }
  if (intent.status === "EXPIRED") {
    return {
      ok: false,
      kind: "db_rejected",
      status: 409,
      code: "WORKER_ATTENDANCE_INTENT_EXPIRED",
    };
  }

  let activeCopied = false;
  if (intent.photo_required) {
    if (
      !intent.photo_storage_key ||
      !intent.committed_photo_storage_key ||
      !intent.photo_mime_type ||
      !intent.photo_sha256 ||
      typeof intent.photo_size_bytes !== "number"
    ) {
      return {
        ok: false,
        kind: "db_rejected",
        status: 400,
        code: "WORKER_ATTENDANCE_PHOTO_METADATA_INVALID",
      };
    }
    if (!storage.available()) {
      return {
        ok: false,
        kind: "ambiguous",
        status: 503,
        code: "WORKER_ATTENDANCE_STORAGE_UNAVAILABLE",
      };
    }

    let bytes: Uint8Array | null;
    try {
      bytes = await storage.readObject(intent.photo_storage_key);
    } catch {
      return {
        ok: false,
        kind: "ambiguous",
        status: 503,
        code: "WORKER_ATTENDANCE_STORAGE_UNAVAILABLE",
      };
    }
    if (bytes === null) {
      return {
        ok: false,
        kind: "db_rejected",
        status: 409,
        code: "WORKER_ATTENDANCE_PHOTO_NOT_UPLOADED",
      };
    }

    const verified = verifyAttendancePhotoBytes({
      bytes,
      mime_type: intent.photo_mime_type,
      expected_size_bytes: intent.photo_size_bytes,
      expected_sha256: intent.photo_sha256,
    });
    if (!verified.ok) {
      return {
        ok: false,
        kind: "db_rejected",
        status: 400,
        code: verified.code,
      };
    }

    try {
      await storage.copyStagingToActive({
        staging_key: intent.photo_storage_key,
        active_key: intent.committed_photo_storage_key,
        mime_type: intent.photo_mime_type,
      });
      activeCopied = true;
    } catch {
      return {
        ok: false,
        kind: "ambiguous",
        status: 503,
        code: "WORKER_ATTENDANCE_STORAGE_UNAVAILABLE",
      };
    }
  }

  let confirmOutcome: RepoOutcome<ConfirmedPunchResult>;
  try {
    confirmOutcome = await repository.confirmIntent({
      auth_subject: input.auth_subject,
      app_user_id: input.app_user_id,
      session_id: input.session_id,
      intent_id: input.intent_id,
      photo_uploaded: intent.photo_required,
    });
  } catch {
    confirmOutcome = {
      ok: false,
      kind: "ambiguous",
      status: 503,
      code: "WORKER_ATTENDANCE_COMMIT_INDETERMINATE",
    };
  }

  if (confirmOutcome.ok) {
    await bestEffortDeleteStaging(storage, intent.photo_storage_key);
    return confirmOutcome;
  }

  if (activeCopied && intent.committed_photo_storage_key) {
    let inspectOutcome: RepoOutcome<{
      found: boolean;
      confirmed: boolean;
      committed_photo_referenced: boolean;
      safe_to_delete_active_copy: boolean;
    }>;
    try {
      inspectOutcome = await repository.inspectIntentCommitState({
        intent_id: input.intent_id,
      });
    } catch {
      return {
        ok: false,
        kind: "ambiguous",
        status: 503,
        code: "WORKER_ATTENDANCE_COMMIT_INDETERMINATE",
      };
    }

    if (!inspectOutcome.ok) {
      return {
        ok: false,
        kind: "ambiguous",
        status: 503,
        code: "WORKER_ATTENDANCE_COMMIT_INDETERMINATE",
      };
    }

    if (
      inspectOutcome.data.confirmed ||
      inspectOutcome.data.committed_photo_referenced
    ) {
      // DB commit succeeded despite the failed/lost response; preserve active/ photo!
      await bestEffortDeleteStaging(storage, intent.photo_storage_key);
      return {
        ok: false,
        kind: "ambiguous",
        status: 503,
        code: "WORKER_ATTENDANCE_COMMIT_INDETERMINATE",
      };
    }

    if (
      inspectOutcome.data.found &&
      inspectOutcome.data.safe_to_delete_active_copy
    ) {
      try {
        await storage.deleteObject(intent.committed_photo_storage_key);
      } catch {
        // Reaper will also inspect commit state and clean orphan active/ copy.
      }
    }
  }

  return confirmOutcome;
}

export async function runWorkerAttendanceIntentReaper(input: {
  repository: WorkerAttendanceRepository;
  storage: WorkerAttendanceStorage;
  limit?: number;
  claim_stale_minutes?: number;
  recheck_delay_seconds?: number;
}): Promise<{
  claimed: number;
  finalized: number;
  deferred: number;
  staging_deleted: number;
  active_deleted: number;
  preserved_confirmed: number;
  failed: number;
}> {
  if (!input.storage.available()) {
    throw new Error("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE");
  }

  const claimed = await input.repository.claimExpiredIntents({
    limit: input.limit ?? 50,
    claim_stale_minutes: input.claim_stale_minutes ?? 10,
  });
  if (!claimed.ok) {
    throw new Error(`WORKER_ATTENDANCE_REAPER_CLAIM_FAILED:${claimed.code}`);
  }

  let finalized = 0;
  let deferred = 0;
  let staging_deleted = 0;
  let active_deleted = 0;
  let preserved_confirmed = 0;
  let failed = 0;

  for (const item of claimed.data.items) {
    let activeCopyCleaned = true;
    let shouldSkipComplete = false;

    if (item.committed_photo_storage_key) {
      const inspect = await input.repository.inspectIntentCommitState({
        intent_id: item.intent_id,
      });
      if (!inspect.ok) {
        activeCopyCleaned = false;
      } else if (
        inspect.data.confirmed ||
        inspect.data.committed_photo_referenced
      ) {
        preserved_confirmed += 1;
        shouldSkipComplete = true;
      } else if (
        inspect.data.found &&
        inspect.data.safe_to_delete_active_copy
      ) {
        try {
          const activeHead = await input.storage.headObject(
            item.committed_photo_storage_key,
          );
          if (activeHead.kind === "found") {
            await input.storage.deleteObject(item.committed_photo_storage_key);
            active_deleted += 1;
          }
        } catch {
          activeCopyCleaned = false;
        }
      }
    }

    if (shouldSkipComplete) {
      continue;
    }

    let objectDeleted = false;
    let stagingFailed = false;
    if (item.photo_storage_key) {
      try {
        const stagingHead = await input.storage.headObject(
          item.photo_storage_key,
        );
        if (stagingHead.kind === "found") {
          await input.storage.deleteObject(item.photo_storage_key);
          objectDeleted = true;
          staging_deleted += 1;
        }
      } catch {
        stagingFailed = true;
      }
    }

    if (stagingFailed) {
      failed += 1;
      continue;
    }

    const completed = await input.repository.completeExpiredIntent({
      intent_id: item.intent_id,
      claim_token: claimed.data.claim_token,
      reason: item.status === "ABORTED" ? "CLIENT_ABORTED" : "TTL_EXPIRED",
      object_deleted: objectDeleted,
      recheck_delay_seconds: input.recheck_delay_seconds ?? 60,
      active_copy_cleaned: activeCopyCleaned,
    });
    if (!completed.ok) {
      failed += 1;
      continue;
    }
    if (completed.data.finalized) {
      finalized += 1;
    } else {
      deferred += 1;
    }
  }

  return {
    claimed: claimed.data.claimed_count,
    finalized,
    deferred,
    staging_deleted,
    active_deleted,
    preserved_confirmed,
    failed,
  };
}

export async function runWorkerAttendancePhotoPurgeReaper(input: {
  repository: WorkerAttendanceRepository;
  storage: WorkerAttendanceStorage;
  limit?: number;
  claim_stale_minutes?: number;
}): Promise<{ claimed: number; purged: number; failed: number }> {
  if (!input.storage.available()) {
    throw new Error("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE");
  }

  const claimed = await input.repository.claimExpiredPhotos({
    limit: input.limit ?? 50,
    claim_stale_minutes: input.claim_stale_minutes ?? 10,
  });
  if (!claimed.ok) {
    throw new Error(`WORKER_ATTENDANCE_PHOTO_CLAIM_FAILED:${claimed.code}`);
  }

  let purged = 0;
  let failed = 0;

  for (const photo of claimed.data.items) {
    try {
      await input.storage.deleteObject(photo.storage_key);
    } catch {
      failed += 1;
      continue;
    }
    const done = await input.repository.completePhotoPurge({
      photo_id: photo.photo_id,
      claim_token: claimed.data.claim_token,
      purge_reason: "RETENTION_60D_EXPIRED",
    });
    if (!done.ok) {
      failed += 1;
      continue;
    }
    purged += 1;
  }

  return {
    claimed: claimed.data.claimed_count,
    purged,
    failed,
  };
}
