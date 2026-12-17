import "server-only";

import { createHash } from "node:crypto";
import { createServiceSupabaseClient } from "../supabase/server.ts";
import {
  isBranchUuid,
  type BranchAssignmentMutationResult,
  type BranchAttachmentAccessMeta,
  type BranchAttachmentCategory,
  type BranchAttachmentMutationResult,
  type BranchDetailResult,
  type BranchErrorCode,
  type BranchListResult,
  type BranchSimpleMutationResult,
  type BranchUpsertMutationResult,
  type BranchVersionMutationResult,
  type BranchWarehouseMutationResult,
  type ParsedAssignBranchLeaderInput,
  type ParsedAssignBranchStaffInput,
  type ParsedBranchListQuery,
  type ParsedCreateBranchWarehouseInput,
  type ParsedRevokeBranchLeaderInput,
  type ParsedSetBranchProjectInput,
  type ParsedUnassignBranchStaffInput,
  type ParsedUpdateBranchLeaseInput,
  type ParsedUpdateBranchNotesInput,
  type ParsedUpdateBranchWarehouseInput,
  type ParsedUpsertBranchInput,
} from "./branch-contract.ts";

export type BranchActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type BranchRpcFn = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string | null; message?: string | null; details?: string | null } | null;
}>;

export type BranchOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: BranchErrorCode };

export type BranchRepository = {
  checkNavAccess(actor: BranchActorRef): Promise<boolean>;
  listBranches(
    input: BranchActorRef & ParsedBranchListQuery,
  ): Promise<BranchOutcome<BranchListResult>>;
  getBranchDetail(
    input: BranchActorRef & { branch_id: string },
  ): Promise<BranchOutcome<BranchDetailResult>>;
  upsertBranch(
    input: BranchActorRef & { branch_id: string | null } & ParsedUpsertBranchInput,
  ): Promise<BranchOutcome<BranchUpsertMutationResult>>;
  updateNotes(
    input: BranchActorRef & { branch_id: string } & ParsedUpdateBranchNotesInput,
  ): Promise<BranchOutcome<BranchVersionMutationResult>>;
  updateLease(
    input: BranchActorRef & { branch_id: string } & ParsedUpdateBranchLeaseInput,
  ): Promise<BranchOutcome<BranchVersionMutationResult>>;
  assignLeader(
    input: BranchActorRef & { branch_id: string } & ParsedAssignBranchLeaderInput,
  ): Promise<BranchOutcome<BranchAssignmentMutationResult>>;
  revokeLeader(
    input: BranchActorRef & {
      branch_id: string;
      assignment_id: string;
    } & ParsedRevokeBranchLeaderInput,
  ): Promise<BranchOutcome<BranchSimpleMutationResult>>;
  assignStaff(
    input: BranchActorRef & { branch_id: string } & ParsedAssignBranchStaffInput,
  ): Promise<BranchOutcome<BranchAssignmentMutationResult>>;
  unassignStaff(
    input: BranchActorRef & {
      branch_id: string;
      assignment_id: string;
    } & ParsedUnassignBranchStaffInput,
  ): Promise<BranchOutcome<BranchSimpleMutationResult>>;
  createWarehouse(
    input: BranchActorRef & { branch_id: string } & ParsedCreateBranchWarehouseInput,
  ): Promise<BranchOutcome<BranchWarehouseMutationResult>>;
  updateWarehouse(
    input: BranchActorRef & {
      branch_id: string;
      warehouse_id: string;
    } & ParsedUpdateBranchWarehouseInput,
  ): Promise<BranchOutcome<BranchWarehouseMutationResult>>;
  setProjectAssignment(
    input: BranchActorRef & { branch_id: string } & ParsedSetBranchProjectInput,
  ): Promise<BranchOutcome<BranchSimpleMutationResult>>;
  createAttachment(
    input: BranchActorRef & {
      branch_id: string;
      attachment_id: string;
      category: BranchAttachmentCategory;
      title: string;
      file_name: string;
      storage_key: string;
      mime_type: "image/webp" | "application/pdf";
      byte_size: number;
      sha256: string;
      idempotency_key: string;
    },
  ): Promise<BranchOutcome<BranchAttachmentMutationResult>>;
  getAttachmentAccess(
    input: BranchActorRef & { branch_id: string; attachment_id: string },
  ): Promise<BranchOutcome<BranchAttachmentAccessMeta>>;
  deleteAttachment(
    input: BranchActorRef & {
      branch_id: string;
      attachment_id: string;
      idempotency_key: string;
    },
  ): Promise<BranchOutcome<{ replayed: boolean; storage_key: string }>>;
};

export function computeBranchRequestFingerprint(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
}

const MESSAGE_TOKENS: ReadonlyArray<readonly [string, BranchErrorCode]> = [
  ["BRANCH_FORBIDDEN", "BRANCH_FORBIDDEN"],
  ["Direct entry actor mapping", "ACTOR_NOT_AVAILABLE"],
  ["IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT"],
  ["IDEMPOTENCY_KEY_INVALID", "IDEMPOTENCY_KEY_INVALID"],
  ["BRANCH_NOT_FOUND", "BRANCH_NOT_FOUND"],
  ["BRANCH_PROVINCE_NOT_FOUND", "BRANCH_PROVINCE_NOT_FOUND"],
  ["BRANCH_PROJECT_NOT_FOUND", "BRANCH_PROJECT_NOT_FOUND"],
  ["BRANCH_WAREHOUSE_NOT_FOUND", "BRANCH_WAREHOUSE_NOT_FOUND"],
  ["BRANCH_ASSIGNMENT_NOT_FOUND", "BRANCH_ASSIGNMENT_NOT_FOUND"],
  ["BRANCH_ATTACHMENT_NOT_FOUND", "BRANCH_ATTACHMENT_NOT_FOUND"],
  ["BRANCH_CODE_CONFLICT", "BRANCH_CODE_CONFLICT"],
  ["BRANCH_SINGLE_HO_CONFLICT", "BRANCH_SINGLE_HO_CONFLICT"],
  ["BRANCH_HO_IMMUTABLE", "BRANCH_HO_IMMUTABLE"],
  ["BRANCH_VERSION_CONFLICT", "BRANCH_VERSION_CONFLICT"],
  ["BRANCH_MANAGER_INTERVAL_OVERLAP", "BRANCH_MANAGER_INTERVAL_OVERLAP"],
  ["ATTENDANCE_BRANCH_ASSIGNMENT_OVERLAP", "BRANCH_STAFF_ASSIGNMENT_OVERLAP"],
  ["BRANCH_STAFF_ASSIGNMENT_OVERLAP", "BRANCH_STAFF_ASSIGNMENT_OVERLAP"],
  ["BRANCH_ASSIGNMENT_ALREADY_CLOSED", "BRANCH_ASSIGNMENT_ALREADY_CLOSED"],
  ["BRANCH_WAREHOUSE_CODE_CONFLICT", "BRANCH_WAREHOUSE_CODE_CONFLICT"],
  ["BRANCH_DEFAULT_WAREHOUSE_CANNOT_DEACTIVATE", "BRANCH_DEFAULT_WAREHOUSE_CANNOT_DEACTIVATE"],
  ["BRANCH_TARGET_USER_INVALID", "BRANCH_TARGET_USER_INVALID"],
  ["BRANCH_INACTIVE", "BRANCH_INACTIVE"],
  ["BRANCH_ATTACHMENT_INVALID", "BRANCH_ATTACHMENT_INVALID"],
  ["BRANCH_INPUT_INVALID", "BRANCH_INPUT_INVALID"],
];

export function classifyBranchRpcError(error: {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}): BranchErrorCode {
  const combined = `${error.message ?? ""} ${error.details ?? ""}`;
  for (const [token, mapped] of MESSAGE_TOKENS) {
    if (combined.includes(token)) {
      return mapped;
    }
  }
  if (error.code === "42501") return "BRANCH_FORBIDDEN";
  if (error.code === "P0002") return "BRANCH_NOT_FOUND";
  if (error.code === "23505") return "IDEMPOTENCY_CONFLICT";
  if (error.code === "PT409" || error.code === "40001") return "BRANCH_VERSION_CONFLICT";
  if (error.code === "22023" || error.code === "23514") return "BRANCH_INPUT_INVALID";
  return "BRANCH_UNAVAILABLE";
}

function defaultBranchRpc(): BranchRpcFn {
  return async (name, args) => {
    const supabase = createServiceSupabaseClient();
    const { data, error } = await supabase.rpc(name, args);
    return { data, error };
  };
}

export function createBranchRepository(rpc: BranchRpcFn = defaultBranchRpc()): BranchRepository {
  async function invoke<T>(name: string, args: Record<string, unknown>): Promise<BranchOutcome<T>> {
    try {
      const { data, error } = await rpc(name, args);
      if (error) {
        return { ok: false, code: classifyBranchRpcError(error) };
      }
      if (data === null || data === undefined || typeof data !== "object") {
        return { ok: false, code: "BRANCH_UNAVAILABLE" };
      }
      return { ok: true, data: data as T };
    } catch {
      return { ok: false, code: "BRANCH_UNAVAILABLE" };
    }
  }

  return {
    async checkNavAccess(actor) {
      if (!isBranchUuid(actor.auth_subject) || !isBranchUuid(actor.app_user_id)) {
        return false;
      }
      const res = await invoke<{ has_branch_hub_access?: unknown }>("branch_check_nav_access_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
      });
      return res.ok && res.data.has_branch_hub_access === true;
    },

    listBranches(input) {
      return invoke<BranchListResult>("branch_list_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_search: input.search,
        p_lifecycle_group: input.lifecycle_group,
        p_branch_kind: input.branch_kind,
      });
    },

    getBranchDetail(input) {
      return invoke<BranchDetailResult>("branch_get_detail_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
      });
    },

    upsertBranch(input) {
      const fingerprint = computeBranchRequestFingerprint({
        op: "BRANCH_UPSERT",
        branch_id: input.branch_id,
        branch_code: input.branch_code,
        display_name: input.display_name,
        branch_kind: input.branch_kind,
        lifecycle_status: input.lifecycle_status,
        address: input.address,
        province_id: input.province_id,
        phone: input.phone,
        email: input.email,
        latitude: input.latitude,
        longitude: input.longitude,
        geofence_radius_meters: input.geofence_radius_meters,
        opened_on: input.opened_on,
        closed_on: input.closed_on,
        operational_notes: input.operational_notes,
        expected_version: input.expected_version,
      });
      return invoke<BranchUpsertMutationResult>("branch_upsert_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_branch_code: input.branch_code,
        p_display_name: input.display_name,
        p_branch_kind: input.branch_kind,
        p_lifecycle_status: input.lifecycle_status,
        p_address: input.address,
        p_province_id: input.province_id,
        p_phone: input.phone,
        p_email: input.email,
        p_latitude: input.latitude,
        p_longitude: input.longitude,
        p_geofence_radius_meters: input.geofence_radius_meters,
        p_opened_on: input.opened_on,
        p_closed_on: input.closed_on,
        p_operational_notes: input.operational_notes,
        p_expected_version: input.expected_version,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fingerprint,
      });
    },

    updateNotes(input) {
      const fingerprint = computeBranchRequestFingerprint({
        op: "BRANCH_UPDATE_NOTES",
        branch_id: input.branch_id,
        operational_notes: input.operational_notes,
        expected_version: input.expected_version,
      });
      return invoke<BranchVersionMutationResult>("branch_update_notes_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_operational_notes: input.operational_notes,
        p_expected_version: input.expected_version,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fingerprint,
      });
    },

    updateLease(input) {
      const fingerprint = computeBranchRequestFingerprint({
        op: "BRANCH_UPDATE_LEASE",
        branch_id: input.branch_id,
        landlord_name: input.landlord_name,
        landlord_phone: input.landlord_phone,
        area_sqm: input.area_sqm,
        monthly_rent_vnd: input.monthly_rent_vnd,
        deposit_vnd: input.deposit_vnd,
        start_date: input.start_date,
        end_date: input.end_date,
        payment_day: input.payment_day,
        expected_version: input.expected_version,
      });
      return invoke<BranchVersionMutationResult>("branch_update_lease_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_landlord_name: input.landlord_name,
        p_landlord_phone: input.landlord_phone,
        p_area_sqm: input.area_sqm,
        p_monthly_rent_vnd: input.monthly_rent_vnd,
        p_deposit_vnd: input.deposit_vnd,
        p_start_date: input.start_date,
        p_end_date: input.end_date,
        p_payment_day: input.payment_day,
        p_expected_version: input.expected_version,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fingerprint,
      });
    },

    assignLeader(input) {
      const fingerprint = computeBranchRequestFingerprint({
        op: "BRANCH_ASSIGN_LEADER",
        branch_id: input.branch_id,
        app_user_id: input.app_user_id,
        role_kind: input.role_kind,
        valid_from: input.valid_from,
        note: input.note,
      });
      return invoke<BranchAssignmentMutationResult>("branch_assign_leader_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_target_app_user_id: input.app_user_id,
        p_role_kind: input.role_kind,
        p_valid_from: input.valid_from,
        p_note: input.note,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fingerprint,
      });
    },

    revokeLeader(input) {
      const fingerprint = computeBranchRequestFingerprint({
        op: "BRANCH_REVOKE_LEADER",
        branch_id: input.branch_id,
        assignment_id: input.assignment_id,
        valid_to: input.valid_to,
        reason: input.reason,
        expected_version: input.expected_version,
      });
      return invoke<BranchSimpleMutationResult>("branch_revoke_leader_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_assignment_id: input.assignment_id,
        p_valid_to: input.valid_to,
        p_reason: input.reason,
        p_expected_version: input.expected_version,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fingerprint,
      });
    },

    assignStaff(input) {
      const fingerprint = computeBranchRequestFingerprint({
        op: "BRANCH_ASSIGN_STAFF",
        branch_id: input.branch_id,
        app_user_id: input.app_user_id,
        valid_from: input.valid_from,
      });
      return invoke<BranchAssignmentMutationResult>("branch_assign_staff_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_target_app_user_id: input.app_user_id,
        p_valid_from: input.valid_from,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fingerprint,
      });
    },

    unassignStaff(input) {
      const fingerprint = computeBranchRequestFingerprint({
        op: "BRANCH_UNASSIGN_STAFF",
        branch_id: input.branch_id,
        assignment_id: input.assignment_id,
        valid_to: input.valid_to,
        expected_version: input.expected_version,
      });
      return invoke<BranchSimpleMutationResult>("branch_unassign_staff_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_assignment_id: input.assignment_id,
        p_valid_to: input.valid_to,
        p_expected_version: input.expected_version,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fingerprint,
      });
    },

    createWarehouse(input) {
      const fingerprint = computeBranchRequestFingerprint({
        op: "BRANCH_CREATE_WAREHOUSE",
        branch_id: input.branch_id,
        warehouse_code: input.warehouse_code,
        display_name: input.display_name,
        warehouse_kind: input.warehouse_kind,
        custodian_app_user_id: input.custodian_app_user_id,
        address_or_location: input.address_or_location,
        notes: input.notes,
      });
      return invoke<BranchWarehouseMutationResult>("branch_upsert_warehouse_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_warehouse_id: null,
        p_warehouse_code: input.warehouse_code,
        p_display_name: input.display_name,
        p_warehouse_kind: input.warehouse_kind,
        p_custodian_app_user_id: input.custodian_app_user_id,
        p_address_or_location: input.address_or_location,
        p_notes: input.notes,
        p_active: true,
        p_expected_version: 0,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fingerprint,
      });
    },

    updateWarehouse(input) {
      const fingerprint = computeBranchRequestFingerprint({
        op: "BRANCH_UPDATE_WAREHOUSE",
        branch_id: input.branch_id,
        warehouse_id: input.warehouse_id,
        display_name: input.display_name,
        warehouse_kind: input.warehouse_kind,
        custodian_app_user_id: input.custodian_app_user_id,
        address_or_location: input.address_or_location,
        notes: input.notes,
        active: input.active,
        expected_version: input.expected_version,
      });
      return invoke<BranchWarehouseMutationResult>("branch_upsert_warehouse_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_warehouse_id: input.warehouse_id,
        p_warehouse_code: null,
        p_display_name: input.display_name,
        p_warehouse_kind: input.warehouse_kind,
        p_custodian_app_user_id: input.custodian_app_user_id,
        p_address_or_location: input.address_or_location,
        p_notes: input.notes,
        p_active: input.active,
        p_expected_version: input.expected_version,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fingerprint,
      });
    },

    setProjectAssignment(input) {
      const fingerprint = computeBranchRequestFingerprint({
        op: "BRANCH_SET_PROJECT",
        branch_id: input.branch_id,
        project_id: input.project_id,
        linked: input.linked,
      });
      return invoke<BranchSimpleMutationResult>("branch_set_project_assignment_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_project_id: input.project_id,
        p_linked: input.linked,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fingerprint,
      });
    },

    createAttachment(input) {
      const fingerprint = computeBranchRequestFingerprint({
        op: "BRANCH_CREATE_ATTACHMENT",
        branch_id: input.branch_id,
        category: input.category,
        title: input.title,
        file_name: input.file_name,
        mime_type: input.mime_type,
        sha256: input.sha256,
      });
      return invoke<BranchAttachmentMutationResult>("branch_create_attachment_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_attachment_id: input.attachment_id,
        p_category: input.category,
        p_title: input.title,
        p_file_name: input.file_name,
        p_storage_key: input.storage_key,
        p_mime_type: input.mime_type,
        p_byte_size: input.byte_size,
        p_sha256: input.sha256,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fingerprint,
      });
    },

    getAttachmentAccess(input) {
      return invoke<BranchAttachmentAccessMeta>("branch_get_attachment_access_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_attachment_id: input.attachment_id,
      });
    },

    deleteAttachment(input) {
      const fingerprint = computeBranchRequestFingerprint({
        op: "BRANCH_DELETE_ATTACHMENT",
        branch_id: input.branch_id,
        attachment_id: input.attachment_id,
      });
      return invoke<{ replayed: boolean; storage_key: string }>("branch_delete_attachment_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_attachment_id: input.attachment_id,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fingerprint,
      });
    },
  };
}

export async function checkBranchNavAccess(input: {
  authSubject: string;
  appUserId: string;
  repository?: Pick<BranchRepository, "checkNavAccess">;
}): Promise<boolean> {
  const repo = input.repository ?? createBranchRepository();
  return repo.checkNavAccess({
    auth_subject: input.authSubject,
    app_user_id: input.appUserId,
  });
}
