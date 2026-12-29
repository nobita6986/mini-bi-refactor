/**
 * Repository boundary for Permanent (Chính thức) > 90 continuous days ON audit & OFF transition.
 *
 * - Calls ONLY the 2 service_role allowlisted RPCs:
 *   - direct_entry_list_permanent_over_90d_candidates
 *   - direct_entry_apply_permanent_over_90d_off
 * - Never touches tables directly; capability & scope authorization is enforced by DB RPCs.
 * - Never forwards raw database error messages to callers.
 */
import "server-only";

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{
  data: unknown;
  error: { code?: string; message?: string } | null;
}>;

type ActorRef = { auth_subject: string; app_user_id: string };

export type PermanentOver90dCandidate = {
  entry_id: string;
  entry_version: number;
  employee_code: string;
  full_name: string;
  project_id: string;
  project_name: string;
  recruiter_name: string;
  first_work_date: string | null;
  continuous_on_since: string;
  continuous_days: number;
  had_prior_off: boolean;
};

export type PermanentOver90dListResult = {
  evaluation_date: string;
  min_days: number;
  scope: "all" | "managed" | "team";
  total_count: number;
  items: PermanentOver90dCandidate[];
};

export type PermanentOver90dApplyResult = {
  entry_id: string;
  version: number;
};

export type PermanentOver90dOutcome<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      kind: "conflict" | "denied" | "invalid" | "not-found" | "unavailable";
      code: string;
    };

export const PERMANENT_OVER_90D_RPC_NAMES: readonly string[] = Object.freeze([
  "direct_entry_list_permanent_over_90d_candidates",
  "direct_entry_apply_permanent_over_90d_off",
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const VALID_SCOPES = new Set(["all", "managed", "team"]);

const SAFE_PT409_CODES = new Set([
  "PERMANENT_OVER_90D_NOT_ELIGIBLE",
  "INTAKE_PENDING_CANNOT_OFFBOARD",
  "WORKER_CLOSED_EPISODE_OVERLAP",
]);

export function classifyPermanentOver90dError(error: {
  code?: string;
  message?: string;
}): PermanentOver90dOutcome<never> {
  if (error.code === "42501") {
    const stateLock =
      typeof error.message === "string" && error.message.includes("draft or submitted");
    return {
      ok: false,
      kind: "denied",
      code: stateLock ? "PRIVILEGED_EDIT_STATE_LOCKED" : "PERMANENT_OVER_90D_DENIED",
    };
  }
  if (error.code === "PT409" || error.code === "40001") {
    const safePt409 =
      error.code === "PT409" &&
      typeof error.message === "string" &&
      SAFE_PT409_CODES.has(error.message)
        ? error.message
        : undefined;
    return {
      ok: false,
      kind: "conflict",
      code: safePt409 ?? "VERSION_CONFLICT",
    };
  }
  if (error.code === "22023" || error.code === "23514" || error.code === "22008") {
    return { ok: false, kind: "invalid", code: "PERMANENT_OVER_90D_INPUT_INVALID" };
  }
  if (error.code === "23P01" || error.code === "23505") {
    return { ok: false, kind: "conflict", code: "PERMANENT_OVER_90D_CONFLICT" };
  }
  if (error.code === "P0002") {
    return { ok: false, kind: "not-found", code: "ENTRY_NOT_FOUND" };
  }
  return { ok: false, kind: "unavailable", code: "PERMANENT_OVER_90D_UNAVAILABLE" };
}

function projectCandidate(value: unknown): PermanentOver90dCandidate | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.entry_id !== "string" || !UUID.test(r.entry_id)) return null;
  if (typeof r.entry_version !== "number" || !Number.isInteger(r.entry_version) || r.entry_version < 1) {
    return null;
  }
  if (typeof r.employee_code !== "string") return null;
  if (typeof r.full_name !== "string") return null;
  if (typeof r.project_id !== "string") return null;
  if (typeof r.project_name !== "string") return null;
  if (typeof r.recruiter_name !== "string") return null;
  if (r.first_work_date !== null && (typeof r.first_work_date !== "string" || !ISO_DATE.test(r.first_work_date))) {
    return null;
  }
  if (typeof r.continuous_on_since !== "string" || !ISO_DATE.test(r.continuous_on_since)) {
    return null;
  }
  if (typeof r.continuous_days !== "number" || !Number.isInteger(r.continuous_days) || r.continuous_days < 1) {
    return null;
  }
  if (typeof r.had_prior_off !== "boolean") return null;

  return {
    entry_id: r.entry_id,
    entry_version: r.entry_version,
    employee_code: r.employee_code,
    full_name: r.full_name,
    project_id: r.project_id,
    project_name: r.project_name,
    recruiter_name: r.recruiter_name,
    first_work_date: r.first_work_date,
    continuous_on_since: r.continuous_on_since,
    continuous_days: r.continuous_days,
    had_prior_off: r.had_prior_off,
  };
}

function projectListResult(value: unknown): PermanentOver90dListResult | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.evaluation_date !== "string" || !ISO_DATE.test(r.evaluation_date)) return null;
  if (typeof r.min_days !== "number" || !Number.isInteger(r.min_days) || r.min_days < 1) return null;
  if (typeof r.scope !== "string" || !VALID_SCOPES.has(r.scope)) return null;
  if (typeof r.total_count !== "number" || !Number.isInteger(r.total_count) || r.total_count < 0) {
    return null;
  }
  if (!Array.isArray(r.items)) return null;
  const items: PermanentOver90dCandidate[] = [];
  for (const raw of r.items) {
    const projected = projectCandidate(raw);
    if (!projected) return null;
    items.push(projected);
  }
  return {
    evaluation_date: r.evaluation_date,
    min_days: r.min_days,
    scope: r.scope as "all" | "managed" | "team",
    total_count: r.total_count,
    items,
  };
}

function projectApplyResult(value: unknown, entryId: string): PermanentOver90dApplyResult | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.entry_id !== "string" || r.entry_id !== entryId) return null;
  if (typeof r.version !== "number" || !Number.isInteger(r.version) || r.version < 1) return null;
  return { entry_id: r.entry_id, version: r.version };
}

function serviceRoleRpc(): Rpc {
  const client = import("../supabase/server").then(({ createServiceSupabaseClient }) =>
    createServiceSupabaseClient(),
  );
  return async (name, args) => (await client).rpc(name, args);
}

export type PermanentOver90dRepository = {
  listCandidates(
    input: ActorRef & { min_days: number },
  ): Promise<PermanentOver90dOutcome<PermanentOver90dListResult>>;
  applyOff(
    input: ActorRef & {
      entry_id: string;
      expected_entry_version: number;
      effective_date: string;
      reason: string;
      suppress_crm: boolean;
      idempotency_key: string;
    },
  ): Promise<PermanentOver90dOutcome<PermanentOver90dApplyResult>>;
};

export function createPermanentOver90dRepository(rpc?: Rpc): PermanentOver90dRepository {
  let resolvedRpc: Rpc | undefined = rpc;
  const callRpc: Rpc = async (name, args) => {
    resolvedRpc ??= serviceRoleRpc();
    return resolvedRpc(name, args);
  };

  return {
    async listCandidates(input) {
      if (!UUID.test(input.auth_subject) || !UUID.test(input.app_user_id)) {
        return { ok: false, kind: "invalid", code: "PERMANENT_OVER_90D_INPUT_INVALID" };
      }
      try {
        const { data, error } = await callRpc(
          "direct_entry_list_permanent_over_90d_candidates",
          {
            p_auth_subject: input.auth_subject,
            p_app_user_id: input.app_user_id,
            p_min_days: input.min_days,
          },
        );
        if (error) return classifyPermanentOver90dError(error);
        const projected = projectListResult(data);
        if (!projected) {
          return { ok: false, kind: "unavailable", code: "PERMANENT_OVER_90D_UNAVAILABLE" };
        }
        return { ok: true, data: projected };
      } catch {
        return { ok: false, kind: "unavailable", code: "PERMANENT_OVER_90D_UNAVAILABLE" };
      }
    },

    async applyOff(input) {
      if (
        !UUID.test(input.auth_subject) ||
        !UUID.test(input.app_user_id) ||
        !UUID.test(input.entry_id)
      ) {
        return { ok: false, kind: "invalid", code: "PERMANENT_OVER_90D_INPUT_INVALID" };
      }
      try {
        const { data, error } = await callRpc("direct_entry_apply_permanent_over_90d_off", {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_entry_id: input.entry_id,
          p_expected_entry_version: input.expected_entry_version,
          p_effective_date: input.effective_date,
          p_reason: input.reason,
          p_suppress_crm: input.suppress_crm,
          p_idempotency_key: input.idempotency_key,
        });
        if (error) return classifyPermanentOver90dError(error);
        const projected = projectApplyResult(data, input.entry_id);
        if (!projected) {
          return { ok: false, kind: "unavailable", code: "PERMANENT_OVER_90D_UNAVAILABLE" };
        }
        return { ok: true, data: projected };
      } catch {
        return { ok: false, kind: "unavailable", code: "PERMANENT_OVER_90D_UNAVAILABLE" };
      }
    },
  };
}
