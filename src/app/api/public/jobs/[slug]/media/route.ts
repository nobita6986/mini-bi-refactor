import { getPublicJobProjectMedia } from "@/lib/portal/jobs-reader";
import { portalJson } from "@/lib/portal/response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await ctx.params;
  try {
    const data = await getPublicJobProjectMedia(slug);
    return data
      ? portalJson({ schema_version: 1, data })
      : portalJson({ code: "NOT_FOUND" }, 404);
  } catch {
    return portalJson({ code: "PUBLIC_JOBS_UNAVAILABLE" }, 503);
  }
}
