import type { PublicJob, SpatialMapSummary } from "../jobs-contract";

export const LABOR_TYPE_LABELS: Readonly<Record<string, string>>;
export const SHIFT_PATTERN_LABELS: Readonly<Record<string, string>>;
export const ENVIRONMENT_TYPE_LABELS: Readonly<Record<string, string>>;
export const WORK_POSTURE_LABELS: Readonly<Record<string, string>>;
export const GENDER_REQUIREMENT_LABELS: Readonly<Record<string, string>>;
export const EDUCATION_REQUIREMENT_LABELS: Readonly<Record<string, string>>;
export const SHIFT_RATE_FIELDS: ReadonlyArray<{
  key: string;
  label: string;
  shortLabel: string;
}>;
export const DOCUMENT_CHECKLIST_FIELDS: ReadonlyArray<{
  key: string;
  label: string;
}>;

export function formatVnd(value: string | number | null | undefined): string;
export function formatIncomeRange(
  comp: {
    average_income_min_vnd?: string | null;
    average_income_max_vnd?: string | null;
    base_salary_vnd?: string | null;
  },
  options?: { compact?: boolean },
): string;
export function formatGpsDisplay(
  lat: number | string | null | undefined,
  lng: number | string | null | undefined,
): string | null;
export function buildGoogleMapsUrl(
  lat: number | string | null | undefined,
  lng: number | string | null | undefined,
): string | null;

export type SpatialJob = PublicJob & {
  company_key: string;
  company_short_name: string;
  location_verified: boolean;
  income_min_num: number;
  income_max_num: number;
  base_salary_num: number;
  income_range_display: string;
  income_range_compact: string;
  base_salary_display: string;
  labor_types_display: string;
  environment_types_display: string;
  work_postures_display: string;
  shift_pattern_display: string;
  education_display: string;
  gender_display: string;
  age_range_display: string;
  plotCode: string;
  buildingArchetype: string;
  lat: number | null;
  lng: number | null;
  gpsDisplay: string | null;
  googleMapsUrl: string | null;
};

export type SpatialCompany = {
  company_key: string;
  customer_name: string;
  short_name: string;
  industrial_park_code: string;
  industrial_park_name: string;
  province_code: string;
  province_name: string;
  investment_origin: string;
  manufacturing_industry: string;
  primary_environment_type: string;
  environment_label: string;
  buildingArchetype: string;
  location_verified: boolean;
  lat: number | null;
  lng: number | null;
  gpsDisplay: string | null;
  googleMapsUrl: string | null;
  plotIndex: number;
  plotCode: string;
  job_count: number;
  total_expected_headcount: number;
  min_income_vnd: number;
  max_income_vnd: number;
  income_range_display: string;
  income_range_compact: string;
  max_income_display: string;
  has_salary_advance: boolean;
  labor_type_keys: string[];
  labor_types_display: string;
  shift_patterns: string[];
  jobs: SpatialJob[];
};

export type SpatialPark = {
  industrial_park_code: string;
  industrial_park_name: string;
  province_code: string;
  province_name: string;
  district_name: string;
  highwayCorridor: string;
  location_verified: boolean;
  lat: number | null;
  lng: number | null;
  gpsDisplay: string | null;
  googleMapsUrl: string | null;
  company_count: number;
  companies: SpatialCompany[];
  job_count: number;
  total_headcount: number;
  min_income_vnd: number;
  max_income_vnd: number;
  income_range_display: string;
  max_income_display: string;
  max_income_compact: string;
  jobs: SpatialJob[];
};

export type SpatialProvince = {
  province_code: string;
  province_name: string;
  region_tag: string;
  location_verified: boolean;
  lat: number | null;
  lng: number | null;
  gpsDisplay: string | null;
  googleMapsUrl: string | null;
  kcn_count: number;
  active_kcn_count: number;
  company_count: number;
  job_count: number;
  total_headcount: number;
  min_income_vnd: number;
  max_income_vnd: number;
  max_income_display: string;
  max_income_compact: string;
  industrial_parks: SpatialPark[];
};

export type SpatialHierarchy = {
  meta: {
    total_jobs: number;
    total_companies: number;
    total_kcns: number;
    total_active_kcns: number;
    total_verified_kcns: number;
    total_active_verified_kcns: number;
    total_unverified_kcns: number;
    unverified_job_count: number;
    total_headcount: number;
    max_income_vnd: number;
    max_income_display: string;
  };
  provinces: SpatialProvince[];
  industrial_parks: SpatialPark[];
  companies: SpatialCompany[];
  jobs: SpatialJob[];
};

export function summarizePublicJobsForMap(
  rawJobs: PublicJob[],
  meta?: { truncated?: boolean },
): SpatialMapSummary;

export function buildBiSpatialHierarchy(
  jobs: PublicJob[],
  mapSummary?: SpatialMapSummary | null,
): SpatialHierarchy;
