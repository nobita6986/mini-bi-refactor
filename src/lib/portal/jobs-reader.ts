import "server-only";
import { createServiceSupabaseClient } from "../supabase/server.ts";
import {
  type JobsQuery,
  type QuickApplyResult,
  type SpatialMapSummary,
  jobList,
  jobListWithContact,
  jobDetail,
  jobDetailWithContact,
  jobLookupKey,
  quickApplyResultSchema,
} from "./jobs-contract.ts";
import { summarizePublicJobsForMap } from "./spatial/spatial-adapter.js";
import {
  projectPublicJobProjectMedia,
  type PublicJobProjectMedia,
} from "../project-hub/project-hub-media-contract.ts";

const MAX_MAP_PAGES = 10;

async function read(name: string, args: Record<string, unknown>) {
  const client = createServiceSupabaseClient({
    fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }),
  });
  const { data, error } = await client.rpc(name, args);
  if (error) throw new Error("Public jobs temporarily unavailable");
  return data;
}

function stripPagingForSummary(filters: JobsQuery): JobsQuery {
  const {
    page: _page,
    page_size: _pageSize,
    include_map_summary: _includeMapSummary,
    include_contact: _includeContact,
    ...rest
  } = filters;
  void _page;
  void _pageSize;
  void _includeMapSummary;
  void _includeContact;
  return { ...rest, page: 1, page_size: 50 };
}

export async function listPublicJobs(filters: JobsQuery) {
  const { include_map_summary: _ignored, ...rpcFilters } = filters;
  void _ignored;
  const schema = filters.include_contact === "true" ? jobListWithContact : jobList;
  return schema.parse(
    await read("recruitment_post_public_portal_list_v1", {
      p_filters: rpcFilters,
    }),
  );
}

export async function listPublicJobsMapSummary(
  filters: JobsQuery,
): Promise<SpatialMapSummary> {
  const baseFilters = stripPagingForSummary(filters);
  const firstPage = await listPublicJobs(baseFilters);
  const allItems = [...firstPage.items];
  const totalPages = firstPage.pagination.total_pages;

  if (totalPages > 1) {
    const pageLimit = Math.min(totalPages, MAX_MAP_PAGES);
    const extraPages = await Promise.all(
      Array.from({ length: pageLimit - 1 }, (_, i) =>
        listPublicJobs({ ...baseFilters, page: i + 2, page_size: 50 }),
      ),
    );
    for (const p of extraPages) allItems.push(...p.items);
  }

  return summarizePublicJobsForMap(allItems, {
    truncated: totalPages > MAX_MAP_PAGES,
  });
}

export async function listPublicJobsWithMapSummary(filters: JobsQuery) {
  if (filters.page === 1 && filters.page_size <= 50) {
    const baseFilters = stripPagingForSummary(filters);
    const firstPageFilters: JobsQuery =
      filters.include_contact === "true"
        ? { ...baseFilters, include_contact: "true" }
        : baseFilters;
    const firstPage = await listPublicJobs(firstPageFilters);
    const allItems = [...firstPage.items];
    const totalPages50 = firstPage.pagination.total_pages;

    if (totalPages50 > 1) {
      const pageLimit = Math.min(totalPages50, MAX_MAP_PAGES);
      const extraPages = await Promise.all(
        Array.from({ length: pageLimit - 1 }, (_, i) =>
          listPublicJobs({ ...baseFilters, page: i + 2, page_size: 50 }),
        ),
      );
      for (const p of extraPages) allItems.push(...p.items);
    }

    const totalCount = firstPage.pagination.total_count;
    const pageSize = filters.page_size;
    const slicedList = {
      ...firstPage,
      items: firstPage.items.slice(0, pageSize),
      pagination: {
        page: 1,
        page_size: pageSize,
        total_count: totalCount,
        total_pages: totalCount === 0 ? 0 : Math.ceil(totalCount / pageSize),
      },
    };
    const mapSummary = summarizePublicJobsForMap(allItems, {
      truncated: totalPages50 > MAX_MAP_PAGES,
    });
    return { list: slicedList, mapSummary };
  }

  const [list, mapSummary] = await Promise.all([
    listPublicJobs(filters),
    listPublicJobsMapSummary(filters),
  ]);
  return { list, mapSummary };
}

export async function getPublicJob(
  slug: string,
  options?: { includeContact?: boolean },
) {
  const key = slug.trim().toLowerCase();
  if (key.length > 120 || !jobLookupKey.test(key)) return null;
  if (options?.includeContact) {
    const data = await read("recruitment_post_public_portal_get_v2", {
      p_slug_or_code: key,
      p_include_contact: true,
    });
    return data === null ? null : jobDetailWithContact.parse(data);
  }
  const data = await read("recruitment_post_public_portal_get_v1", {
    p_slug_or_code: key,
  });
  return data === null ? null : jobDetail.parse(data);
}

export async function getPublicJobProjectMedia(
  slug: string,
): Promise<PublicJobProjectMedia | null> {
  const key = slug.trim().toLowerCase();
  if (key.length > 120 || !jobLookupKey.test(key)) return null;
  const data = await read("public_jobs_get_project_media_by_slug_v1", {
    p_slug_or_code: key,
  });
  if (data === null) return null;
  const projected = projectPublicJobProjectMedia(data);
  if (!projected) throw new Error("Public jobs media payload invalid");
  return projected;
}

export type SubmitPublicJobApplicationOutcome =
  | { ok: true; data: QuickApplyResult }
  | {
      ok: false;
      status: 400 | 404 | 409 | 422 | 503;
      code:
        | "INVALID_IDEMPOTENCY_KEY"
        | "APPLICATION_JOB_UNAVAILABLE"
        | "APPLICATION_IDEMPOTENCY_CONFLICT"
        | "APPLICATION_VALIDATION_FAILED"
        | "PUBLIC_JOBS_UNAVAILABLE";
    };

export async function submitPublicJobApplication(input: {
  slug: string;
  applicant_name: string;
  applicant_phone: string;
  idempotency_key: string;
  ref_code?: string | null;
}): Promise<SubmitPublicJobApplicationOutcome> {
  const key = input.slug.trim().toLowerCase();
  if (key.length > 120 || !jobLookupKey.test(key)) {
    return { ok: false, status: 404, code: "APPLICATION_JOB_UNAVAILABLE" };
  }

  try {
    const client = createServiceSupabaseClient({
      fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }),
    });
    const { data, error } = await client.rpc(
      "recruitment_post_public_portal_apply_v2",
      {
        p_slug_or_code: key,
        p_applicant_name: input.applicant_name,
        p_applicant_phone: input.applicant_phone,
        p_idempotency_key: input.idempotency_key,
        p_ref_code: input.ref_code ?? null,
      },
    );

    if (error) {
      const msg = typeof error.message === "string" ? error.message : "";
      if (msg.includes("APPLICATION_IDEMPOTENCY_CONFLICT") || error.code === "PT409") {
        return { ok: false, status: 409, code: "APPLICATION_IDEMPOTENCY_CONFLICT" };
      }
      if (msg.includes("APPLICATION_JOB_UNAVAILABLE") || error.code === "P0002") {
        return { ok: false, status: 404, code: "APPLICATION_JOB_UNAVAILABLE" };
      }
      if (msg.includes("APPLICATION_IDEMPOTENCY_INVALID")) {
        return { ok: false, status: 400, code: "INVALID_IDEMPOTENCY_KEY" };
      }
      if (msg.includes("APPLICATION_INPUT_INVALID") || error.code === "22023") {
        return { ok: false, status: 422, code: "APPLICATION_VALIDATION_FAILED" };
      }
      return { ok: false, status: 503, code: "PUBLIC_JOBS_UNAVAILABLE" };
    }

    const parsed = quickApplyResultSchema.safeParse(data);
    if (!parsed.success) {
      return { ok: false, status: 503, code: "PUBLIC_JOBS_UNAVAILABLE" };
    }
    return { ok: true, data: parsed.data };
  } catch {
    return { ok: false, status: 503, code: "PUBLIC_JOBS_UNAVAILABLE" };
  }
}
