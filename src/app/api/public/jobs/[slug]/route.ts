import {parsePublicJobDetailQuery} from "@/lib/portal/jobs-contract";
import {getPublicJob} from "@/lib/portal/jobs-reader";
import {portalJson} from "@/lib/portal/response";
export const dynamic="force-dynamic";
export async function GET(request:Request,ctx:RouteContext<"/api/public/jobs/[slug]">) {
  const query=parsePublicJobDetailQuery(new URL(request.url).searchParams);
  if (!query) return portalJson({code:"INVALID_QUERY"},400);
  const {slug}=await ctx.params;
  try {
    const data=await getPublicJob(slug,{includeContact:query.includeContact});
    return data?portalJson({schema_version:1,data}):portalJson({code:"NOT_FOUND"},404);
  } catch { return portalJson({code:"PUBLIC_JOBS_UNAVAILABLE"},503); }
}
