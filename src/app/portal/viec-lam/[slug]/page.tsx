import { cache } from "react";
import { notFound, permanentRedirect } from "next/navigation";
import { getPublicJob, getPublicJobProjectMedia } from "@/lib/portal/jobs-reader";
import { resolveCanonicalPublicJobOrigin } from "@/lib/portal/host";
import {
  resolveSafeWorkerApplicant,
  resolveWorkerReferralShareContext,
} from "@/lib/portal/worker-nav";
import { normalizeReferralCodeParam } from "@/lib/worker-referrals/ui-model";
import { JobDetailStandalonePopup } from "@/components/portal/job-detail-modal";
import { PortalInfoFooter } from "@/components/portal/hrp-info-sections";

export const dynamic = "force-dynamic";
const get = cache((slug: string) => getPublicJob(slug, { includeContact: true }));

export async function generateMetadata({ params }: PageProps<"/portal/viec-lam/[slug]">) {
  const { slug } = await params;
  let d;
  try {
    d = await get(slug);
  } catch {
    return { title: "Chưa tải được tin tuyển dụng", robots: { index: false } };
  }
  if (!d) return { title: "Tin tuyển dụng không còn hiển thị", robots: { index: false } };
  const title = d.item.general.customer_name + " · " + d.item.location.industrial_park_name;
  const url = "/viec-lam/" + d.canonical_slug;
  return {
    title,
    description: d.item.general.job_description.slice(0, 220),
    alternates: { canonical: url },
    openGraph: { title, url },
  };
}

export default async function JobDetail({
  params,
  searchParams,
}: PageProps<"/portal/viec-lam/[slug]">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const rawRef = Array.isArray(query.ref) ? query.ref[0] : query.ref;
  const initialRefCode = normalizeReferralCodeParam(rawRef);
  let d;
  try {
    d = await get(slug);
  } catch {
    return (
      <main className="jobs-info">
        <h1>Chưa tải được tin tuyển dụng</h1>
        <p>Vui lòng thử tải lại sau ít phút.</p>
        <p>
          <a href={"/viec-lam/" + encodeURIComponent(slug)}>Thử lại</a> ·{" "}
          <a href="/viec-lam">Danh sách việc làm</a>
        </p>
      </main>
    );
  }
  if(!d)notFound();
  if(d.match_status==="FOUND_ALIAS"||slug!==d.canonical_slug){
    const suffix = initialRefCode ? "?ref=" + encodeURIComponent(initialRefCode) : "";
    permanentRedirect("/viec-lam/"+d.canonical_slug+suffix);
  }
  const [workerApplicant, workerReferralContext, initialMedia] = await Promise.all([
    resolveSafeWorkerApplicant(),
    resolveWorkerReferralShareContext(),
    getPublicJobProjectMedia(d.canonical_slug).catch(() => null),
  ]);
  const j = d.item;
  const { general: g } = j;
  const posting = {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title: g.job_description.split("\n")[0],
    description: g.job_description,
    datePosted: j.published_at,
    hiringOrganization: { "@type": "Organization", name: g.customer_name },
    jobLocation: {
      "@type": "Place",
      name: j.location.industrial_park_name,
      address: {
        "@type": "PostalAddress",
        addressRegion: j.location.province_name,
        addressCountry: "VN",
      },
    },
    url: resolveCanonicalPublicJobOrigin() + "/viec-lam/" + j.public_slug,
  };
  return (
    <main className="jobs-detail-popup-page">
      {g.job_description && g.customer_name && j.location.province_name && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(posting).replace(/</g, "\\u003c"),
          }}
        />
      )}
      <JobDetailStandalonePopup
        job={j}
        relatedItems={d.related_items}
        workerApplicant={workerApplicant}
        workerReferralContext={workerReferralContext}
        initialRefCode={initialRefCode}
        initialMedia={initialMedia}
      />
      <div className="jobs-detail-footer-wrap">
        <PortalInfoFooter />
      </div>
    </main>
  );
}
