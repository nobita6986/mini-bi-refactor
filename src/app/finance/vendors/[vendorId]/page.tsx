import { Suspense } from "react";
import { notFound } from "next/navigation";

import { VendorFinanceDetailView } from "@/components/vendor-finance/vendor-finance-detail-view";
import { isCanonicalUiVendorId } from "@/lib/vendor-finance/ui-model";

import { renderVendorFinancePageGate } from "../../_lib/finance-page-gate";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Sổ cái & Đối soát Vendor / CTV — Hệ thống báo cáo HRP",
};

function decodeSafeVendorId(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return isCanonicalUiVendorId(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

export default async function FinanceVendorDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ vendorId: string }>;
  searchParams?: Promise<{ partner_kind?: string }>;
}) {
  return renderVendorFinancePageGate({
    requiredMode: "view",
    resolveNextPath: async () => {
      const { vendorId } = await params;
      const resolvedSearch = searchParams ? await searchParams : undefined;
      const safeId = decodeSafeVendorId(vendorId);
      const pk =
        resolvedSearch?.partner_kind === "COLLABORATOR" ? "?partner_kind=COLLABORATOR" : "";
      return safeId ? `/finance/vendors/${encodeURIComponent(safeId)}${pk}` : "/finance/vendors";
    },
    render: async ({ canRecord, canReconcile, canManageProjectAssignments }) => {
      const { vendorId } = await params;
      const resolvedSearch = searchParams ? await searchParams : undefined;
      const safeId = decodeSafeVendorId(vendorId);
      if (!safeId) {
        notFound();
      }
      const partnerKind =
        resolvedSearch?.partner_kind === "COLLABORATOR" ? "COLLABORATOR" : "VENDOR";
      return (
        <Suspense fallback={null}>
          <VendorFinanceDetailView
            vendorId={safeId}
            initialPartnerKind={partnerKind}
            initialCanRecord={canRecord}
            initialCanReconcile={canReconcile}
            initialCanManageProjectAssignments={canManageProjectAssignments}
          />
        </Suspense>
      );
    },
  });
}
