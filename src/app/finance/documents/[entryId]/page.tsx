import { notFound } from "next/navigation";

import { VendorFinanceDocumentView } from "@/components/vendor-finance/vendor-finance-document-view";
import { isUuidString } from "@/lib/vendor-finance/ui-model";

import { renderVendorFinancePageGate } from "../../_lib/finance-page-gate";

export const dynamic = "force-dynamic";

export const metadata = {
  title: { absolute: "Chứng từ tài chính Vendor / CTV — Hệ thống báo cáo HRP" },
};

function normalizeSafeEntryId(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw).trim();
    return isUuidString(decoded) ? decoded.toLowerCase() : null;
  } catch {
    return null;
  }
}

export default async function FinanceDocumentPage({
  params,
  searchParams,
}: {
  params: Promise<{ entryId: string }>;
  searchParams?: Promise<{ partner_kind?: string }>;
}) {
  return renderVendorFinancePageGate({
    requiredMode: "view",
    resolveNextPath: async () => {
      const { entryId } = await params;
      const resolvedSearch = searchParams ? await searchParams : undefined;
      const safeId = normalizeSafeEntryId(entryId);
      const pk =
        resolvedSearch?.partner_kind === "COLLABORATOR" ? "?partner_kind=COLLABORATOR" : "";
      return safeId ? `/finance/documents/${encodeURIComponent(safeId)}${pk}` : "/finance/vendors";
    },
    render: async () => {
      const { entryId } = await params;
      const resolvedSearch = searchParams ? await searchParams : undefined;
      const safeId = normalizeSafeEntryId(entryId);
      if (!safeId) {
        notFound();
      }
      const partnerKind =
        resolvedSearch?.partner_kind === "COLLABORATOR" ? "COLLABORATOR" : "VENDOR";
      return <VendorFinanceDocumentView entryId={safeId} partnerKind={partnerKind} />;
    },
  });
}
