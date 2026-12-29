import { resolveCanonicalPublicJobOrigin } from "./host.ts";
import { listPublicJobs } from "./jobs-reader.ts";

export async function jobSitemap(
  page?: number,
  deps?: { listJobs?: typeof listPublicJobs },
) {
  const headers = {
    "Content-Type": "application/xml; charset=UTF-8",
    "Cache-Control": "no-store",
  };
  try {
    const listJobs = deps?.listJobs ?? listPublicJobs;
    const origin = resolveCanonicalPublicJobOrigin();
    const data = await listJobs({ page: page ?? 1, page_size: 50, sort: "updated_desc" });
    if (page && page > 1 && !data.items.length) return new Response(null, { status: 404, headers });
    const base = ' xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
    const xml = page
      ? "<urlset" +
        base +
        ">" +
        (page === 1
          ? [
              "/",
              "/viec-lam",
              "/gioi-thieu",
              "/lien-he",
              "/chinh-sach-bao-mat",
              "/xoa-du-lieu",
            ]
          : [])
          .concat(data.items.map((j) => "/viec-lam/" + j.public_slug))
          .map((p) => "<url><loc>" + origin + p + "</loc></url>")
          .join("") +
        "</urlset>"
      : "<sitemapindex" +
        base +
        ">" +
        Array.from(
          { length: Math.max(data.pagination.total_pages, 1) },
          (_, i) => "<sitemap><loc>" + origin + "/sitemap/" + (i + 1) + "</loc></sitemap>",
        ).join("") +
        "</sitemapindex>";
    return new Response(xml, { headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
