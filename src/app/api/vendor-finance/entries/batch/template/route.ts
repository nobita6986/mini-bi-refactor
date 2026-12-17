import "server-only";

import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { failJson } from "@/lib/http/direct-entry-api-guard";
import { buildVendorFinanceBulkTemplateXlsx } from "@/lib/vendor-finance/bulk-import-xlsx";
import { handleGetVendorFinanceEntriesBatchTemplate } from "@/lib/vendor-finance/vendor-finance-api";
import { createVendorFinanceRepository } from "@/lib/vendor-finance/vendor-finance-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createVendorFinanceRepository(),
  buildBulkImportTemplateXlsx: async (
    input: Parameters<typeof buildVendorFinanceBulkTemplateXlsx>[0],
  ) =>
    buildVendorFinanceBulkTemplateXlsx(
      input,
      (await getPublicOrgAppearance().catch(() => null))?.branding,
    ),
};

export async function GET(request: Request): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  return handleGetVendorFinanceEntriesBatchTemplate(
    request,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
