import "server-only";

import { createHash } from "node:crypto";
import { createServiceSupabaseClient } from "../supabase/server.ts";
import type {
  AssetAttachmentCategory,
  AssetErrorCode,
  ParsedActiveHoldingsFilter,
  ParsedAssetListFilter,
} from "./asset-contract.ts";

export type AssetActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type AssetRpcFn = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string | null; message?: string | null; details?: string | null } | null;
}>;

export type AssetOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: AssetErrorCode };

export type AssetAttachmentAccessMeta = {
  attachment_id: string;
  asset_id: string;
  category: string;
  file_name: string;
  storage_key: string;
  mime_type: "image/webp" | "application/pdf";
  byte_size: number;
  sha256: string;
};

export type AssetRepository = {
  getAccess(actor: AssetActorRef): Promise<AssetOutcome<Record<string, unknown>>>;
  listAssets(
    input: AssetActorRef & { filter: ParsedAssetListFilter },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  getAssetDetail(
    input: AssetActorRef & { asset_ref: string },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  upsertAsset(
    input: AssetActorRef & { payload: Record<string, unknown>; idempotency_key: string },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  listPendingIntakes(
    input: AssetActorRef & { branch_id: string | null },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  intakeFromApproval(
    input: AssetActorRef & { payload: Record<string, unknown>; idempotency_key: string },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  assignToPerson(
    input: AssetActorRef & { payload: Record<string, unknown>; idempotency_key: string },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  acknowledgeHolding(
    input: AssetActorRef & {
      holding_id: string;
      expected_version: number;
      idempotency_key: string;
    },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  returnHolding(
    input: AssetActorRef & { payload: Record<string, unknown>; idempotency_key: string },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  mutateLifecycle(
    input: AssetActorRef & { payload: Record<string, unknown>; idempotency_key: string },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  verifyStocktake(
    input: AssetActorRef & { asset_id: string; note: string; idempotency_key: string },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  bulkVerifyStocktake?(
    input: AssetActorRef & {
      asset_ids: string[];
      note: string;
      idempotency_key: string;
    },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  listActiveHoldings?(
    input: AssetActorRef & { filter: ParsedActiveHoldingsFilter },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  listNotifications?(
    input: AssetActorRef & { limit: number },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  markNotificationsRead?(
    input: AssetActorRef & { notification_id: string | null; mark_all: boolean },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  listPersonHoldings(
    input: AssetActorRef & { person_id: string | null },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  listAttachments(
    input: AssetActorRef & { asset_ref: string },
  ): Promise<AssetOutcome<Record<string, unknown>>>;
  createAttachment(
    input: AssetActorRef & {
      asset_id: string;
      attachment_id: string;
      category: AssetAttachmentCategory;
      title: string;
      file_name: string;
      storage_key: string;
      mime_type: "image/webp" | "application/pdf";
      byte_size: number;
      sha256: string;
      idempotency_key: string;
    },
  ): Promise<AssetOutcome<{ replayed: boolean; attachment: Record<string, unknown> }>>;
  getAttachmentAccess(
    input: AssetActorRef & { asset_ref: string; attachment_id: string },
  ): Promise<AssetOutcome<AssetAttachmentAccessMeta>>;
  deleteAttachment(
    input: AssetActorRef & {
      asset_ref: string;
      attachment_id: string;
      idempotency_key: string;
    },
  ): Promise<AssetOutcome<{ replayed: boolean; storage_key: string }>>;
};

export function computeAssetRequestFingerprint(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
}

const MESSAGE_TOKENS: ReadonlyArray<readonly [string, AssetErrorCode]> = [
  ["ASSET_SECRET_FORBIDDEN", "ASSET_SECRET_FORBIDDEN"],
  ["ASSET_FORBIDDEN", "ASSET_FORBIDDEN"],
  ["Direct entry actor mapping", "ACTOR_NOT_AVAILABLE"],
  ["IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT"],
  ["IDEMPOTENCY_KEY_INVALID", "IDEMPOTENCY_KEY_INVALID"],
  ["VERSION_CONFLICT", "VERSION_CONFLICT"],
  ["ASSET_ALREADY_INTAKEN", "ASSET_ALREADY_INTAKEN"],
  ["ASSET_INTAKE_ALREADY_RECORDED", "ASSET_ALREADY_INTAKEN"],
  ["ASSET_INTAKE_NOT_ELIGIBLE", "APPROVAL_NOT_DISBURSED"],
  ["ASSET_NOT_AVAILABLE", "ASSET_NOT_AVAILABLE"],
  ["ASSET_INSUFFICIENT_QUANTITY", "ASSET_INSUFFICIENT_QUANTITY"],
  ["ASSET_QUANTITY_BELOW_ASSIGNED", "ASSET_QUANTITY_BELOW_ASSIGNED"],
  ["ASSET_HOLDING_ALREADY_RETURNED", "ASSET_HOLDING_ALREADY_RETURNED"],
  ["ASSET_HOLDING_NOT_FOUND", "ASSET_HOLDING_NOT_FOUND"],
  ["ASSET_ATTACHMENT_NOT_FOUND", "ASSET_ATTACHMENT_NOT_FOUND"],
  ["ASSET_ATTACHMENT_INVALID", "ASSET_ATTACHMENT_INVALID"],
  ["ASSET_WAREHOUSE_INVALID", "ASSET_WAREHOUSE_INVALID"],
  ["ASSET_NOT_FOUND", "ASSET_NOT_FOUND"],
  ["PERSON_NOT_FOUND", "PERSON_NOT_FOUND"],
  ["PERSON_INACTIVE", "PERSON_INACTIVE"],
  ["APPROVAL_REQUEST_NOT_FOUND", "APPROVAL_REQUEST_NOT_FOUND"],
  ["APPROVAL_NOT_DISBURSED", "APPROVAL_NOT_DISBURSED"],
  ["ASSET_INPUT_INVALID", "ASSET_INPUT_INVALID"],
];

export function mapAssetRpcError(error: {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}): AssetErrorCode {
  const haystack = `${error.message ?? ""} ${error.details ?? ""}`;
  for (const [token, mapped] of MESSAGE_TOKENS) {
    if (haystack.includes(token)) return mapped;
  }
  switch (error.code) {
    case "42501":
      return "ASSET_FORBIDDEN";
    case "P0002":
      return "ASSET_NOT_FOUND";
    case "40001":
    case "23505":
    case "PT409":
      return "VERSION_CONFLICT";
    case "22023":
    case "23514":
    case "22P02":
      return "ASSET_INPUT_INVALID";
    default:
      return "ASSET_UNAVAILABLE";
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function createAssetRepository(customRpc?: AssetRpcFn): AssetRepository {
  const rpc: AssetRpcFn =
    customRpc ??
    (async (name, args) => {
      const supabase = createServiceSupabaseClient();
      const res = await supabase.rpc(name, args);
      return { data: res.data, error: res.error };
    });

  async function callRecordRpc(
    fnName: string,
    args: Record<string, unknown>,
  ): Promise<AssetOutcome<Record<string, unknown>>> {
    const { data, error } = await rpc(fnName, args);
    if (error) return { ok: false, code: mapAssetRpcError(error) };
    const rec = asRecord(data);
    if (!rec) return { ok: false, code: "ASSET_UNAVAILABLE" };
    return { ok: true, data: rec };
  }

  return {
    getAccess(actor) {
      return callRecordRpc("asset_get_access_v1", {
        p_auth_subject: actor.auth_subject,
        p_app_user_id: actor.app_user_id,
      });
    },

    listAssets(input) {
      return callRecordRpc("asset_list_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_filter: input.filter,
      });
    },

    getAssetDetail(input) {
      return callRecordRpc("asset_get_detail_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_asset_ref: input.asset_ref,
      });
    },

    upsertAsset(input) {
      return callRecordRpc("asset_upsert_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_payload: input.payload,
        p_idempotency_key: input.idempotency_key,
      });
    },

    listPendingIntakes(input) {
      return callRecordRpc("asset_list_pending_intakes_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
      });
    },

    intakeFromApproval(input) {
      return callRecordRpc("asset_intake_from_approval_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_payload: input.payload,
        p_idempotency_key: input.idempotency_key,
      });
    },

    assignToPerson(input) {
      return callRecordRpc("asset_assign_to_person_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_payload: input.payload,
        p_idempotency_key: input.idempotency_key,
      });
    },

    acknowledgeHolding(input) {
      return callRecordRpc("asset_acknowledge_holding_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_holding_id: input.holding_id,
        p_expected_version: input.expected_version,
        p_idempotency_key: input.idempotency_key,
      });
    },

    returnHolding(input) {
      return callRecordRpc("asset_return_holding_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_payload: input.payload,
        p_idempotency_key: input.idempotency_key,
      });
    },

    mutateLifecycle(input) {
      return callRecordRpc("asset_mutate_lifecycle_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_payload: input.payload,
        p_idempotency_key: input.idempotency_key,
      });
    },

    verifyStocktake(input) {
      return callRecordRpc("asset_verify_stocktake_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_asset_id: input.asset_id,
        p_note: input.note,
        p_idempotency_key: input.idempotency_key,
      });
    },

    bulkVerifyStocktake(input) {
      return callRecordRpc("asset_bulk_verify_stocktake_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_asset_ids: input.asset_ids,
        p_note: input.note,
        p_idempotency_key: input.idempotency_key,
      });
    },

    listActiveHoldings(input) {
      return callRecordRpc("asset_list_active_holdings_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_filter: input.filter,
      });
    },

    listNotifications(input) {
      return callRecordRpc("asset_list_notifications_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_limit: input.limit,
      });
    },

    markNotificationsRead(input) {
      return callRecordRpc("asset_mark_notifications_read_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_notification_id: input.notification_id,
        p_mark_all: input.mark_all,
      });
    },

    listPersonHoldings(input) {
      return callRecordRpc("asset_list_person_holdings_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_person_id: input.person_id,
      });
    },

    listAttachments(input) {
      return callRecordRpc("asset_list_attachments_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_asset_ref: input.asset_ref,
      });
    },

    async createAttachment(input) {
      const fp = computeAssetRequestFingerprint({
        op: "ASSET_CREATE_ATTACHMENT",
        asset_id: input.asset_id,
        category: input.category,
        title: input.title,
        sha256: input.sha256,
        byte_size: input.byte_size,
      });
      const res = await callRecordRpc("asset_create_attachment_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_asset_id: input.asset_id,
        p_attachment_id: input.attachment_id,
        p_category: input.category,
        p_title: input.title,
        p_file_name: input.file_name,
        p_storage_key: input.storage_key,
        p_mime_type: input.mime_type,
        p_byte_size: input.byte_size,
        p_sha256: input.sha256,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fp,
      });
      if (!res.ok) return res;
      const att = asRecord(res.data.attachment) ?? {};
      return {
        ok: true,
        data: {
          replayed: res.data.replayed === true,
          attachment: att,
        },
      };
    },

    async getAttachmentAccess(input) {
      const res = await callRecordRpc("asset_get_attachment_access_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_asset_ref: input.asset_ref,
        p_attachment_id: input.attachment_id,
      });
      if (!res.ok) return res;
      const d = res.data;
      if (
        typeof d.attachment_id !== "string" ||
        typeof d.asset_id !== "string" ||
        typeof d.storage_key !== "string" ||
        (d.mime_type !== "image/webp" && d.mime_type !== "application/pdf") ||
        typeof d.sha256 !== "string"
      ) {
        return { ok: false, code: "ASSET_UNAVAILABLE" };
      }
      return {
        ok: true,
        data: {
          attachment_id: d.attachment_id,
          asset_id: d.asset_id,
          category: typeof d.category === "string" ? d.category : "GENERAL",
          file_name: typeof d.file_name === "string" ? d.file_name : "attachment",
          storage_key: d.storage_key,
          mime_type: d.mime_type,
          byte_size: typeof d.byte_size === "number" ? d.byte_size : 0,
          sha256: d.sha256,
        },
      };
    },

    async deleteAttachment(input) {
      const fp = computeAssetRequestFingerprint({
        op: "ASSET_DELETE_ATTACHMENT",
        asset_ref: input.asset_ref,
        attachment_id: input.attachment_id,
      });
      const res = await callRecordRpc("asset_delete_attachment_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_asset_ref: input.asset_ref,
        p_attachment_id: input.attachment_id,
        p_idempotency_key: input.idempotency_key,
        p_request_fingerprint: fp,
      });
      if (!res.ok) return res;
      return {
        ok: true,
        data: {
          replayed: res.data.replayed === true,
          storage_key: typeof res.data.storage_key === "string" ? res.data.storage_key : "",
        },
      };
    },
  };
}
