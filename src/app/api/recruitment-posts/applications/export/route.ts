import "server-only";

import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { failJson } from "@/lib/http/direct-entry-api-guard";
import { handleRecruitmentJobApplicationExport } from "@/lib/recruitment-posts/applications-api";
import { buildApplicationsExportXlsx } from "@/lib/recruitment-posts/applications-export-xlsx";
import { createRecruitmentJobApplicationsRepository } from "@/lib/recruitment-posts/applications-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createRecruitmentJobApplicationsRepository(),
  buildXlsx: async (rows: Parameters<typeof buildApplicationsExportXlsx>[0]) =>
    buildApplicationsExportXlsx(
      rows,
      (await getPublicOrgAppearance().catch(() => null))?.branding,
    ),
};

export async function POST(request: Request): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  return handleRecruitmentJobApplicationExport(
    request,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
