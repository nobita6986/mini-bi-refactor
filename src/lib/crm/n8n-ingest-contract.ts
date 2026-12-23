import { isUuid } from "../http/direct-entry-api-guard.ts";
import { normalizeVietnamPhone } from "../portal/jobs-contract.ts";
import { PROJECT_ID_PATTERN } from "../recruitment-posts/contract.ts";

export const N8N_CRM_INGEST_MAX_BODY_BYTES = 32_768;
export const N8N_CRM_INGEST_API_KEY_PATTERN = /^[\x21-\x7E]{32,}$/;
export const N8N_CRM_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{16,128}$/;

export const N8N_CRM_SOURCE_CHANNELS = ["ZALO_OA", "FACEBOOK", "OTHER"] as const;
export type N8nCrmSourceChannel = (typeof N8N_CRM_SOURCE_CHANNELS)[number];

export const N8N_CRM_ENTRY_TYPES = [
  "LEAD_FORM",
  "CLICK_TO_MESSENGER",
  "COMMENT",
  "ORGANIC_INBOX",
] as const;
export type N8nCrmEntryType = (typeof N8N_CRM_ENTRY_TYPES)[number];

export const N8N_CRM_METADATA_CONFIDENCES = ["FULL", "ID_ONLY", "NONE"] as const;
export type N8nCrmMetadataConfidence = (typeof N8N_CRM_METADATA_CONFIDENCES)[number];

export const N8N_CRM_QUEUE_STATES = ["QUEUED", "ASSIGNED"] as const;
export type N8nCrmQueueState = (typeof N8N_CRM_QUEUE_STATES)[number];

export const N8N_CRM_STAGES = [
  "NEW",
  "CONTACTING",
  "INTERVIEW_SCHEDULED",
] as const;
export type N8nCrmStage = (typeof N8N_CRM_STAGES)[number];

export const N8N_CRM_DEDUP_OUTCOMES = [
  "NEW_CONTACT_AND_CYCLE",
  "REUSED_CONTACT_NEW_CYCLE",
  "ATTACHED_TO_QUEUED_CYCLE",
  "ATTACHED_TO_ASSIGNED_CYCLE",
  "REQUEUED_EXPIRED_ASSIGNED_CYCLE",
] as const;
export type N8nCrmDedupOutcome = (typeof N8N_CRM_DEDUP_OUTCOMES)[number];

export type N8nCrmIngestErrorCode =
  | "NOT_FOUND"
  | "SERVICE_UNAVAILABLE"
  | "UNAUTHORIZED"
  | "IDEMPOTENCY_KEY_INVALID"
  | "CONTENT_TYPE_INVALID"
  | "BODY_TOO_LARGE"
  | "INVALID_JSON"
  | "CRM_VALIDATION_ERROR"
  | "IDEMPOTENCY_CONFLICT"
  | "CRM_INGEST_UNAVAILABLE";

export type NormalizedN8nCrmLeadPayload = {
  source_channel: N8nCrmSourceChannel;
  full_name: string;
  phone: string;
  campaign_code: string | null;
  desired_project_id: string | null;
  desired_brief_id: string | null;
  desired_industrial_park_id: string | null;
  desired_province_id: string | null;
  area_text: string | null;
  demand_note: string | null;
  birth_year: number | null;
  gender: string | null;
  external_ref: string | null;
  facebook_page_id: string | null;
  facebook_page_name: string | null;
  entry_type: N8nCrmEntryType | null;
  psid: string | null;
  form_id: string | null;
  ad_id: string | null;
  ad_name: string | null;
  adset_id: string | null;
  adset_name: string | null;
  fb_campaign_id: string | null;
  fb_campaign_name: string | null;
  metadata_confidence: N8nCrmMetadataConfidence | null;
  occurred_at: string | null;
  raw_context: Record<string, unknown>;
};

export type N8nCrmLeadIngestResult = {
  replayed: boolean;
  contact_id: string;
  care_cycle_id: string;
  lead_source_id: string;
  queue_state: N8nCrmQueueState;
  stage: N8nCrmStage;
  dedup_outcome: N8nCrmDedupOutcome;
  reapplied_after_dnc: boolean;
  unconfigured_page?: boolean;
  facebook_page_id?: string | null;
  assigned_app_user_id?: string | null;
};

const SOURCE_CHANNEL_SET = new Set<string>(N8N_CRM_SOURCE_CHANNELS);
const ENTRY_TYPE_SET = new Set<string>(N8N_CRM_ENTRY_TYPES);
const METADATA_CONFIDENCE_SET = new Set<string>(N8N_CRM_METADATA_CONFIDENCES);
const QUEUE_STATE_SET = new Set<string>(N8N_CRM_QUEUE_STATES);
const STAGE_SET = new Set<string>(N8N_CRM_STAGES);
const DEDUP_OUTCOME_SET = new Set<string>(N8N_CRM_DEDUP_OUTCOMES);

const ALLOWED_PAYLOAD_KEYS = new Set([
  "source_channel",
  "full_name",
  "phone",
  "campaign_code",
  "desired_project_id",
  "desired_brief_id",
  "desired_industrial_park_id",
  "desired_province_id",
  "area_text",
  "demand_note",
  "birth_year",
  "gender",
  "external_ref",
  "facebook_page_id",
  "facebook_page_name",
  "entry_type",
  "psid",
  "form_id",
  "ad_id",
  "ad_name",
  "adset_id",
  "adset_name",
  "fb_campaign_id",
  "fb_campaign_name",
  "metadata_confidence",
  "occurred_at",
  "raw_context",
]);

const SINGLE_LINE_CONTROL_CHARS = /[\x00-\x1F\x7F]/;
const MULTILINE_CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isValidN8nCrmIngestApiKey(value: unknown): value is string {
  return typeof value === "string" && N8N_CRM_INGEST_API_KEY_PATTERN.test(value);
}

export function parseN8nCrmIdempotencyKey(raw: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return N8N_CRM_IDEMPOTENCY_KEY_PATTERN.test(trimmed) ? trimmed : null;
}

function parseOptionalText(
  raw: unknown,
  options: { maxLength: number; allowEmptyToNull: boolean; allowMultiline?: boolean },
): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const controlPattern = options.allowMultiline
    ? MULTILINE_CONTROL_CHARS
    : SINGLE_LINE_CONTROL_CHARS;
  if (controlPattern.test(raw)) return { ok: false };
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return options.allowEmptyToNull ? { ok: true, value: null } : { ok: false };
  }
  if (trimmed.length > options.maxLength) return { ok: false };
  return { ok: true, value: trimmed };
}

function parseOptionalUuid(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (!isUuid(trimmed)) return { ok: false };
  return { ok: true, value: trimmed.toLowerCase() };
}

export function parseN8nCrmLeadPayload(
  raw: unknown,
): { ok: true; value: NormalizedN8nCrmLeadPayload } | { ok: false; code: "CRM_VALIDATION_ERROR" } {
  if (!isPlainObject(raw)) {
    return { ok: false, code: "CRM_VALIDATION_ERROR" };
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_PAYLOAD_KEYS.has(key)) {
      return { ok: false, code: "CRM_VALIDATION_ERROR" };
    }
  }

  if (typeof raw.source_channel !== "string" || !SOURCE_CHANNEL_SET.has(raw.source_channel)) {
    return { ok: false, code: "CRM_VALIDATION_ERROR" };
  }

  if (typeof raw.full_name !== "string" || SINGLE_LINE_CONTROL_CHARS.test(raw.full_name)) {
    return { ok: false, code: "CRM_VALIDATION_ERROR" };
  }
  const fullName = raw.full_name.trim();
  if (fullName.length < 1 || fullName.length > 160) {
    return { ok: false, code: "CRM_VALIDATION_ERROR" };
  }

  if (typeof raw.phone !== "string") {
    return { ok: false, code: "CRM_VALIDATION_ERROR" };
  }
  const phone = normalizeVietnamPhone(raw.phone);
  if (!phone) {
    return { ok: false, code: "CRM_VALIDATION_ERROR" };
  }

  const campaignCode = parseOptionalText(raw.campaign_code, {
    maxLength: 64,
    allowEmptyToNull: false,
  });
  if (!campaignCode.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  let desiredProjectId: string | null = null;
  if (raw.desired_project_id !== undefined && raw.desired_project_id !== null) {
    if (typeof raw.desired_project_id !== "string") {
      return { ok: false, code: "CRM_VALIDATION_ERROR" };
    }
    const trimmedProjectId = raw.desired_project_id.trim();
    if (!PROJECT_ID_PATTERN.test(trimmedProjectId)) {
      return { ok: false, code: "CRM_VALIDATION_ERROR" };
    }
    desiredProjectId = trimmedProjectId;
  }

  const desiredIndustrialParkId = parseOptionalUuid(raw.desired_industrial_park_id);
  if (!desiredIndustrialParkId.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const desiredProvinceId = parseOptionalUuid(raw.desired_province_id);
  if (!desiredProvinceId.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const areaText = parseOptionalText(raw.area_text, {
    maxLength: 200,
    allowEmptyToNull: true,
  });
  if (!areaText.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const demandNote = parseOptionalText(raw.demand_note, {
    maxLength: 1000,
    allowEmptyToNull: true,
    allowMultiline: true,
  });
  if (!demandNote.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  let birthYear: number | null = null;
  if (raw.birth_year !== undefined && raw.birth_year !== null) {
    if (
      typeof raw.birth_year !== "number" ||
      !Number.isInteger(raw.birth_year) ||
      raw.birth_year < 1940 ||
      raw.birth_year > 2020
    ) {
      return { ok: false, code: "CRM_VALIDATION_ERROR" };
    }
    birthYear = raw.birth_year;
  }

  const gender = parseOptionalText(raw.gender, {
    maxLength: 32,
    allowEmptyToNull: true,
  });
  if (!gender.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const externalRef = parseOptionalText(raw.external_ref, {
    maxLength: 160,
    allowEmptyToNull: true,
  });
  if (!externalRef.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const desiredBriefId = parseOptionalUuid(raw.desired_brief_id);
  if (!desiredBriefId.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const facebookPageId = parseOptionalText(raw.facebook_page_id, {
    maxLength: 128,
    allowEmptyToNull: true,
  });
  if (!facebookPageId.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const facebookPageName = parseOptionalText(raw.facebook_page_name, {
    maxLength: 160,
    allowEmptyToNull: true,
  });
  if (!facebookPageName.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  let entryType: N8nCrmEntryType | null = null;
  if (raw.entry_type !== undefined && raw.entry_type !== null && raw.entry_type !== "") {
    if (typeof raw.entry_type !== "string") {
      return { ok: false, code: "CRM_VALIDATION_ERROR" };
    }
    const normEntryType = raw.entry_type.trim().toUpperCase();
    if (!ENTRY_TYPE_SET.has(normEntryType)) {
      return { ok: false, code: "CRM_VALIDATION_ERROR" };
    }
    entryType = normEntryType as N8nCrmEntryType;
  }

  const psid = parseOptionalText(raw.psid, { maxLength: 128, allowEmptyToNull: true });
  if (!psid.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const formId = parseOptionalText(raw.form_id, { maxLength: 128, allowEmptyToNull: true });
  if (!formId.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const adId = parseOptionalText(raw.ad_id, { maxLength: 128, allowEmptyToNull: true });
  if (!adId.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const adName = parseOptionalText(raw.ad_name, { maxLength: 240, allowEmptyToNull: true });
  if (!adName.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const adsetId = parseOptionalText(raw.adset_id, { maxLength: 128, allowEmptyToNull: true });
  if (!adsetId.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const adsetName = parseOptionalText(raw.adset_name, { maxLength: 240, allowEmptyToNull: true });
  if (!adsetName.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const fbCampaignId = parseOptionalText(raw.fb_campaign_id, {
    maxLength: 128,
    allowEmptyToNull: true,
  });
  if (!fbCampaignId.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  const fbCampaignName = parseOptionalText(raw.fb_campaign_name, {
    maxLength: 240,
    allowEmptyToNull: true,
  });
  if (!fbCampaignName.ok) return { ok: false, code: "CRM_VALIDATION_ERROR" };

  let metadataConfidence: N8nCrmMetadataConfidence | null = null;
  if (
    raw.metadata_confidence !== undefined &&
    raw.metadata_confidence !== null &&
    raw.metadata_confidence !== ""
  ) {
    if (typeof raw.metadata_confidence !== "string") {
      return { ok: false, code: "CRM_VALIDATION_ERROR" };
    }
    const normConf = raw.metadata_confidence.trim().toUpperCase();
    if (!METADATA_CONFIDENCE_SET.has(normConf)) {
      return { ok: false, code: "CRM_VALIDATION_ERROR" };
    }
    metadataConfidence = normConf as N8nCrmMetadataConfidence;
  }

  let occurredAt: string | null = null;
  if (raw.occurred_at !== undefined && raw.occurred_at !== null && raw.occurred_at !== "") {
    if (typeof raw.occurred_at !== "string" || SINGLE_LINE_CONTROL_CHARS.test(raw.occurred_at)) {
      return { ok: false, code: "CRM_VALIDATION_ERROR" };
    }
    const trimmedOcc = raw.occurred_at.trim();
    if (trimmedOcc.length > 64 || Number.isNaN(Date.parse(trimmedOcc))) {
      return { ok: false, code: "CRM_VALIDATION_ERROR" };
    }
    occurredAt = new Date(trimmedOcc).toISOString();
  }

  let rawContext: Record<string, unknown> = {};
  if (raw.raw_context !== undefined && raw.raw_context !== null) {
    if (!isPlainObject(raw.raw_context)) {
      return { ok: false, code: "CRM_VALIDATION_ERROR" };
    }
    rawContext = raw.raw_context;
  }

  return {
    ok: true,
    value: {
      source_channel: raw.source_channel as N8nCrmSourceChannel,
      full_name: fullName,
      phone,
      campaign_code: campaignCode.value,
      desired_project_id: desiredProjectId,
      desired_brief_id: desiredBriefId.value,
      desired_industrial_park_id: desiredIndustrialParkId.value,
      desired_province_id: desiredProvinceId.value,
      area_text: areaText.value,
      demand_note: demandNote.value,
      birth_year: birthYear,
      gender: gender.value,
      external_ref: externalRef.value,
      facebook_page_id: facebookPageId.value,
      facebook_page_name: facebookPageName.value,
      entry_type: entryType,
      psid: psid.value,
      form_id: formId.value,
      ad_id: adId.value,
      ad_name: adName.value,
      adset_id: adsetId.value,
      adset_name: adsetName.value,
      fb_campaign_id: fbCampaignId.value,
      fb_campaign_name: fbCampaignName.value,
      metadata_confidence: metadataConfidence,
      occurred_at: occurredAt,
      raw_context: rawContext,
    },
  };
}

export function projectN8nCrmLeadIngestResult(raw: unknown): N8nCrmLeadIngestResult | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.replayed !== "boolean" ||
    !isUuid(raw.contact_id) ||
    !isUuid(raw.care_cycle_id) ||
    !isUuid(raw.lead_source_id) ||
    typeof raw.queue_state !== "string" ||
    !QUEUE_STATE_SET.has(raw.queue_state) ||
    typeof raw.stage !== "string" ||
    !STAGE_SET.has(raw.stage) ||
    typeof raw.dedup_outcome !== "string" ||
    !DEDUP_OUTCOME_SET.has(raw.dedup_outcome) ||
    typeof raw.reapplied_after_dnc !== "boolean"
  ) {
    return null;
  }
  return {
    replayed: raw.replayed,
    contact_id: raw.contact_id.toLowerCase(),
    care_cycle_id: raw.care_cycle_id.toLowerCase(),
    lead_source_id: raw.lead_source_id.toLowerCase(),
    queue_state: raw.queue_state as N8nCrmQueueState,
    stage: raw.stage as N8nCrmStage,
    dedup_outcome: raw.dedup_outcome as N8nCrmDedupOutcome,
    reapplied_after_dnc: raw.reapplied_after_dnc,
    ...(typeof raw.unconfigured_page === "boolean"
      ? { unconfigured_page: raw.unconfigured_page }
      : {}),
    ...(typeof raw.facebook_page_id === "string" && raw.facebook_page_id.trim()
      ? { facebook_page_id: raw.facebook_page_id.trim() }
      : {}),
    ...(typeof raw.assigned_app_user_id === "string" && isUuid(raw.assigned_app_user_id)
      ? { assigned_app_user_id: raw.assigned_app_user_id.toLowerCase() }
      : {}),
  };
}
