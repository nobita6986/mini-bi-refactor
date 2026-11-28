import "server-only";
import { createServiceSupabaseClient } from "../supabase/server.ts";
import {
  type JobsQuery,
  type SpatialMapSummary,
  jobList,
  jobDetail,
  jobLookupKey,
} from "./jobs-contract.ts";
import { summarizePublicJobsForMap } from "./spatial/spatial-adapter.js";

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
    ...rest
  } = filters;
  void _page;
  void _pageSize;
  void _includeMapSummary;
  return { ...rest, page: 1, page_size: 50 };
}

export async function listPublicJobs(filters: JobsQuery) {
  const { include_map_summary: _ignored, ...rpcFilters } = filters;
  void _ignored;
  return jobList.parse(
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
    const firstPage = await listPublicJobs(baseFilters);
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

export async function getPublicJob(slug: string) {
  const key = slug.trim().toLowerCase();
  if (key.length > 120 || !jobLookupKey.test(key)) return null;
  const data = await read("recruitment_post_public_portal_get_v1", {
    p_slug_or_code: key,
  });
  return data === null ? null : jobDetail.parse(data);
}
