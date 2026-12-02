import {
  isIndexablePublicJobHost,
  resolveCanonicalPublicJobOrigin,
} from "@/lib/portal/host";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const origin = resolveCanonicalPublicJobOrigin();
  const body = isIndexablePublicJobHost(request.headers.get("host"))
    ? [
        "User-agent: *",
        "Allow: /viec-lam",
        "Disallow: /api/",
        "Disallow: /login",
        "Disallow: /worker/",
        "Disallow: /partner/",
        `Sitemap: ${origin}/sitemap.xml`,
        "",
      ].join("\n")
    : "User-agent: *\nDisallow: /\n";
  return new Response(body, {
    headers: { "Content-Type": "text/plain; charset=UTF-8", "Cache-Control": "no-store" },
  });
}
