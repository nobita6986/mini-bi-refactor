import { z } from "zod";
import {
  CATALOG_CODE_PATTERN, LABOR_TYPE_KEY_PATTERN, RECRUITMENT_POST_SHIFT_PATTERNS,
  RECRUITMENT_POST_GENDER_REQUIREMENTS, projectRecruitmentPostPublicJobItemV1,
} from "../recruitment-posts/contract.ts";

const unsigned = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number);
const query = z.strictObject({
  q: z.string().trim().max(120).optional(),
  province_code: z.string().regex(CATALOG_CODE_PATTERN).optional(),
  industrial_park_code: z.string().regex(CATALOG_CODE_PATTERN).optional(),
  labor_type_key: z.string().regex(LABOR_TYPE_KEY_PATTERN).optional(),
  shift_pattern: z.enum(RECRUITMENT_POST_SHIFT_PATTERNS).optional(),
  gender_requirement: z.enum(RECRUITMENT_POST_GENDER_REQUIREMENTS).optional(),
  salary_advance_available: z.literal("true").optional(),
  include_map_summary: z.literal("true").optional(),
  include_contact: z.literal("true").optional(),
  sort: z.enum(["updated_desc","published_desc"]).default("updated_desc"),
  page: unsigned.pipe(z.int().max(2147483647)).default(1),
  page_size: unsigned.pipe(z.int().max(50)).default(12),
});
export type JobsQuery = z.output<typeof query>;
export type SpatialMapParkSummary = {
  industrial_park_code: string;
  industrial_park_name: string;
  province_code: string;
  province_name: string;
  job_count: number;
  company_count: number;
  total_headcount: number;
  min_income_vnd: number;
  max_income_vnd: number;
};
export type SpatialMapSummary = {
  total_jobs: number;
  total_companies: number;
  truncated: boolean;
  industrial_parks: SpatialMapParkSummary[];
};
export function parseJobsQuery(params: URLSearchParams) {
  for (const key of params.keys()) if (params.getAll(key).length !== 1) return null;
  return query.safeParse(Object.fromEntries(params)).data ?? null;
}

const detailQuery = z.strictObject({
  include_contact: z.literal("true").optional(),
});
export function parsePublicJobDetailQuery(params: URLSearchParams): { includeContact: boolean } | null {
  for (const key of params.keys()) if (params.getAll(key).length !== 1) return null;
  const parsed = detailQuery.safeParse(Object.fromEntries(params));
  return parsed.success ? { includeContact: parsed.data.include_contact === "true" } : null;
}

export const PUBLIC_JOB_CONTACT_ROLES = ["POSTER", "PROJECT_MANAGER", "CONTACT"] as const;
export type PublicJobContactRole = (typeof PUBLIC_JOB_CONTACT_ROLES)[number];
const contactPhoneSchema = z
  .string()
  .max(32)
  .regex(/^\+?[0-9(). -]{6,32}$/)
  .refine((v) => {
    const digits = v.replace(/[^0-9]/g, "").length;
    return digits >= 6 && digits <= 15;
  })
  .nullable();
const contactNameSchema = z
  .string()
  .max(160)
  .refine((v) => !/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(v))
  .nullable();
const contactRoleSchema = z.enum(PUBLIC_JOB_CONTACT_ROLES).nullable();

export const jobLookupKey = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const canonical = z.string().max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
const item = z.record(z.string(),z.unknown()).transform((record,ctx) => {
  const {public_slug, ...base} = record;
  const job = projectRecruitmentPostPublicJobItemV1(base);
  if (!job || typeof public_slug !== "string" || !canonical.safeParse(public_slug).success || !public_slug.endsWith("-"+job.brief_id)) {
    ctx.addIssue({code:"custom",message:"Invalid public job"});
    return z.NEVER;
  }
  return {...job,public_slug};
});
const itemWithContact = z.record(z.string(),z.unknown()).transform((record,ctx) => {
  const {public_slug, contact_phone, contact_name, contact_role, ...base} = record;
  const job = projectRecruitmentPostPublicJobItemV1(base);
  const parsedPhone = contactPhoneSchema.safeParse(contact_phone);
  const parsedName = contactNameSchema.safeParse(contact_name);
  const parsedRole = contactRoleSchema.safeParse(contact_role);
  if (
    !job ||
    typeof public_slug !== "string" ||
    !canonical.safeParse(public_slug).success ||
    !public_slug.endsWith("-"+job.brief_id) ||
    !Object.hasOwn(record, "contact_phone") ||
    !Object.hasOwn(record, "contact_name") ||
    !Object.hasOwn(record, "contact_role") ||
    !parsedPhone.success ||
    !parsedName.success ||
    !parsedRole.success
  ) {
    ctx.addIssue({code:"custom",message:"Invalid public job"});
    return z.NEVER;
  }
  return {
    ...job,
    public_slug,
    contact_phone: parsedPhone.data,
    contact_name: parsedName.data,
    contact_role: parsedRole.data,
  };
});
export type PublicJob = z.output<typeof item> & {
  contact_phone?: string | null;
  contact_name?: string | null;
  contact_role?: PublicJobContactRole | null;
};
const count = z.int().nonnegative();
const facet = z.object({display_name:z.string().min(1),job_count:count});
const collator = new Intl.Collator("vi");
function order<T extends {display_name:string}>(items:T[], code:(v:T)=>string) {
  return items.sort((a,b)=>collator.compare(a.display_name,b.display_name)||code(a).localeCompare(code(b)));
}
const listPagination = z.strictObject({page:z.int().positive(),page_size:z.int().min(1).max(50),total_count:count,total_pages:count});
const listFacets = z.strictObject({
  total_published_count:count,
  provinces:z.array(facet.extend({province_code:z.string().regex(CATALOG_CODE_PATTERN)}).strict()).transform(v=>order(v,i=>i.province_code)),
  industrial_parks:z.array(facet.extend({industrial_park_code:z.string().regex(CATALOG_CODE_PATTERN),province_code:z.string().regex(CATALOG_CODE_PATTERN)}).strict()).transform(v=>order(v,i=>i.industrial_park_code)),
  labor_types:z.array(facet.extend({labor_type_key:z.string().regex(LABOR_TYPE_KEY_PATTERN)}).strict()).transform(v=>order(v,i=>i.labor_type_key)),
});
export const jobList = z.strictObject({
  items:z.array(item).max(50),
  pagination:listPagination,
  facets:listFacets,
});
export const jobListWithContact = z.strictObject({
  items:z.array(itemWithContact).max(50),
  pagination:listPagination,
  facets:listFacets,
});
export const jobDetail = z.strictObject({
  match_status:z.enum(["FOUND_CANONICAL","FOUND_ALIAS"]),canonical_slug:canonical,item,related_items:z.array(item).max(3),
}).refine(d=>d.canonical_slug===d.item.public_slug);
export const jobDetailWithContact = z.strictObject({
  match_status:z.enum(["FOUND_CANONICAL","FOUND_ALIAS"]),canonical_slug:canonical,item:itemWithContact,related_items:z.array(itemWithContact).max(3),
}).refine(d=>d.canonical_slug===d.item.public_slug);

export const QUICK_APPLY_BODY_MAX_BYTES = 4096;
export const QUICK_APPLY_IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{16,128}$/;
export const QUICK_APPLY_PHONE_PATTERN = /^0[0-9]{9,10}$/;
export const WORKER_REFERRAL_CODE_PATTERN = /^GT-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$/;
const QUICK_APPLY_CONTROL_CHARS = /[\x00-\x1F\x7F]/;
const QUICK_APPLY_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUICK_APPLY_ALLOWED_KEYS = new Set([
  "applicant_name",
  "applicant_phone",
  "idempotency_key",
  "use_worker_profile",
  "ref_code",
  "campaign_id",
]);

export function normalizeApplicantName(raw: string): string | null {
  if (typeof raw !== "string" || QUICK_APPLY_CONTROL_CHARS.test(raw)) {
    return null;
  }
  const normalized = raw.trim().replace(/ {2,}/g, " ");
  if (normalized.length < 2 || normalized.length > 120) {
    return null;
  }
  return normalized;
}

export function normalizeVietnamPhone(raw: string): string | null {
  if (typeof raw !== "string" || QUICK_APPLY_CONTROL_CHARS.test(raw)) {
    return null;
  }
  let normalized = raw.trim().replace(/[\s.-]+/g, "");
  if (normalized.startsWith("+84")) {
    normalized = "0" + normalized.slice(3);
  } else if (/^84[0-9]{8,10}$/.test(normalized)) {
    normalized = "0" + normalized.slice(2);
  }
  return QUICK_APPLY_PHONE_PATTERN.test(normalized) ? normalized : null;
}

export type SafeWorkerApplicant = {
  displayName: string;
  phoneMasked: string | null;
  hasValidPhone: boolean;
};

export type QuickApplyBody = {
  applicant_name: string;
  applicant_phone: string;
  idempotency_key: string;
  ref_code?: string | null;
  campaign_id?: string | null;
};

export type QuickApplyWorkerProfileBody = {
  use_worker_profile: true;
  applicant_phone: string | null;
  idempotency_key: string;
  ref_code?: string | null;
  campaign_id?: string | null;
};

export type QuickApplyParseResult =
  | { ok: true; value: QuickApplyBody | QuickApplyWorkerProfileBody }
  | {
      ok: false;
      status: 400 | 422;
      code:
        | "INVALID_APPLICATION_PAYLOAD"
        | "INVALID_IDEMPOTENCY_KEY"
        | "APPLICATION_VALIDATION_FAILED";
      field?: "applicant_name" | "applicant_phone";
    };

export function parseQuickApplyBody(
  raw: unknown,
  headerIdempotencyKey?: string | null,
): QuickApplyParseResult {
  if (
    typeof raw !== "object" ||
    raw === null ||
    Array.isArray(raw) ||
    (Object.getPrototypeOf(raw) !== Object.prototype &&
      Object.getPrototypeOf(raw) !== null)
  ) {
    return { ok: false, status: 400, code: "INVALID_APPLICATION_PAYLOAD" };
  }

  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!QUICK_APPLY_ALLOWED_KEYS.has(key)) {
      return { ok: false, status: 400, code: "INVALID_APPLICATION_PAYLOAD" };
    }
  }

  if (
    record.use_worker_profile !== undefined &&
    typeof record.use_worker_profile !== "boolean"
  ) {
    return { ok: false, status: 400, code: "INVALID_APPLICATION_PAYLOAD" };
  }
  const useWorkerProfile = record.use_worker_profile === true;

  if (!useWorkerProfile) {
    if (
      typeof record.applicant_name !== "string" ||
      typeof record.applicant_phone !== "string"
    ) {
      return { ok: false, status: 400, code: "INVALID_APPLICATION_PAYLOAD" };
    }
  } else {
    if (record.applicant_name !== undefined && typeof record.applicant_name !== "string") {
      return { ok: false, status: 400, code: "INVALID_APPLICATION_PAYLOAD" };
    }
    if (record.applicant_phone !== undefined && typeof record.applicant_phone !== "string") {
      return { ok: false, status: 400, code: "INVALID_APPLICATION_PAYLOAD" };
    }
  }

  const rawBodyKey = record.idempotency_key;
  if (rawBodyKey !== undefined && typeof rawBodyKey !== "string") {
    return { ok: false, status: 400, code: "INVALID_IDEMPOTENCY_KEY" };
  }

  let parsedRefCode: string | null | undefined = undefined;
  if (record.ref_code !== undefined) {
    if (record.ref_code !== null && typeof record.ref_code !== "string") {
      return { ok: false, status: 400, code: "INVALID_APPLICATION_PAYLOAD" };
    }
    if (typeof record.ref_code === "string") {
      const normalizedRef = record.ref_code.trim().toUpperCase();
      parsedRefCode = WORKER_REFERRAL_CODE_PATTERN.test(normalizedRef) ? normalizedRef : null;
    } else {
      parsedRefCode = null;
    }
  }

  let parsedCampaignId: string | null | undefined = undefined;
  if (record.campaign_id !== undefined) {
    if (record.campaign_id !== null && typeof record.campaign_id !== "string") {
      return { ok: false, status: 400, code: "INVALID_APPLICATION_PAYLOAD" };
    }
    if (typeof record.campaign_id === "string") {
      const normalizedCid = record.campaign_id.trim().toLowerCase();
      parsedCampaignId = QUICK_APPLY_UUID_PATTERN.test(normalizedCid) ? normalizedCid : null;
    } else {
      parsedCampaignId = null;
    }
  }

  const headerKey =
    typeof headerIdempotencyKey === "string" ? headerIdempotencyKey.trim() : "";
  const bodyKey = typeof rawBodyKey === "string" ? rawBodyKey.trim() : "";
  if (headerKey && bodyKey && headerKey !== bodyKey) {
    return { ok: false, status: 400, code: "INVALID_IDEMPOTENCY_KEY" };
  }
  const idempotencyKey = headerKey || bodyKey;
  if (!QUICK_APPLY_IDEMPOTENCY_PATTERN.test(idempotencyKey)) {
    return { ok: false, status: 400, code: "INVALID_IDEMPOTENCY_KEY" };
  }

  if (useWorkerProfile) {
    let applicantPhone: string | null = null;
    if (typeof record.applicant_phone === "string" && record.applicant_phone.trim() !== "") {
      applicantPhone = normalizeVietnamPhone(record.applicant_phone);
      if (!applicantPhone) {
        return {
          ok: false,
          status: 422,
          code: "APPLICATION_VALIDATION_FAILED",
          field: "applicant_phone",
        };
      }
    }
    return {
      ok: true,
      value: {
        use_worker_profile: true,
        applicant_phone: applicantPhone,
        idempotency_key: idempotencyKey,
        ...(parsedRefCode !== undefined ? { ref_code: parsedRefCode } : {}),
        ...(parsedCampaignId !== undefined ? { campaign_id: parsedCampaignId } : {}),
      },
    };
  }

  const applicantName = normalizeApplicantName(record.applicant_name as string);
  if (!applicantName) {
    return {
      ok: false,
      status: 422,
      code: "APPLICATION_VALIDATION_FAILED",
      field: "applicant_name",
    };
  }

  const applicantPhone = normalizeVietnamPhone(record.applicant_phone as string);
  if (!applicantPhone) {
    return {
      ok: false,
      status: 422,
      code: "APPLICATION_VALIDATION_FAILED",
      field: "applicant_phone",
    };
  }

  return {
    ok: true,
    value: {
      applicant_name: applicantName,
      applicant_phone: applicantPhone,
      idempotency_key: idempotencyKey,
      ...(parsedRefCode !== undefined ? { ref_code: parsedRefCode } : {}),
      ...(parsedCampaignId !== undefined ? { campaign_id: parsedCampaignId } : {}),
    },
  };
}

export const quickApplyResultSchema = z.strictObject({
  status: z.literal("ACCEPTED"),
  application_id: z.string().uuid(),
  submitted_at: z.string().min(1),
  idempotent_replay: z.boolean(),
});

export type QuickApplyResult = z.output<typeof quickApplyResultSchema>;
