import { redirect } from "next/navigation";

import { isApprovalUuid } from "@/lib/approvals/contract";

export const dynamic = "force-dynamic";

export default async function ApprovalRequestRedirectPage({
  params,
}: {
  params: Promise<{ requestId: string }>;
}) {
  const { requestId } = await params;
  const trimmed = typeof requestId === "string" ? requestId.trim() : "";
  if (isApprovalUuid(trimmed)) {
    redirect(`/approvals?requestId=${encodeURIComponent(trimmed.toLowerCase())}`);
  }
  redirect("/approvals");
}
