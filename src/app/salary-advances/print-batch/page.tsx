import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import {
  AccessDenied,
  AccountUnavailable,
} from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { SalaryAdvanceBatchPrintView } from "@/components/salary-advances/salary-advance-batch-print-view";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import {
  resolveActorForRequest,
  resolveSalaryAdvanceAccessForRequest,
} from "@/lib/navigation/resolve-nav-actor";
import {
  SALARY_ADVANCE_EVIDENCE_REVIEW_STATES,
  SALARY_ADVANCE_PAYMENT_METHODS,
  SALARY_ADVANCE_REQUEST_STATES,
  type SalaryAdvanceEvidenceReviewState,
  type SalaryAdvancePaymentMethod,
  type SalaryAdvanceQueue,
  type SalaryAdvanceRequestState,
} from "@/lib/salary-advance/salary-advance-contract";
import { decideSalaryAdvancePageAccess } from "@/lib/salary-advance/salary-advance-ui-model";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "In hàng loạt phiếu ứng lương NLĐ",
};

function firstParam(
  value: string | string[] | undefined
): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0];
  return undefined;
}

function parseEnumOrAll<T extends string>(
  raw: string | undefined,
  allowed: readonly T[]
): "ALL" | T {
  if (!raw) return "ALL";
  const upper = raw.trim().toUpperCase();
  return (allowed as readonly string[]).includes(upper) ? (upper as T) : "ALL";
}

function parseQueue(
  raw: string | undefined
): Extract<SalaryAdvanceQueue, "PM" | "ACCOUNTANT" | "SUPERVISORY"> {
  if (!raw) return "ACCOUNTANT";
  const upper = raw.trim().toUpperCase();
  if (upper === "PM" || upper === "ACCOUNTANT" || upper === "SUPERVISORY") {
    return upper;
  }
  return "ACCOUNTANT";
}

function parseIsoDate(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : "";
}

export default async function SalaryAdvanceBatchPrintPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const resolvedSearch = searchParams ? await searchParams : {};

  const actor = await resolveActorForRequest().catch(() => null);
  if (process.env.DIRECT_ENTRY_API_ENABLED === "true") {
    const partnerBlock = resolveInternalBiPartnerBlock(actor);
    if (partnerBlock === "REDIRECT_CHANGE_PASSWORD") {
      redirect("/partner/change-password");
    }
    if (partnerBlock === "ACCESS_DENIED") {
      return <AccessDenied />;
    }
  }

  const access =
    actor?.ok && process.env.DIRECT_ENTRY_API_ENABLED === "true"
      ? await resolveSalaryAdvanceAccessForRequest().catch(() => null)
      : null;
  const decision = decideSalaryAdvancePageAccess({
    enabledFlag: process.env.DIRECT_ENTRY_API_ENABLED,
    actor,
    canAccess: access ? access.canAccess : null,
  });

  switch (decision) {
    case "NOT_FOUND":
      notFound();
    case "REDIRECT_LOGIN":
      redirect("/login?next=%2Fsalary-advances%2Fprint-batch");
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable />;
    case "ACCESS_DENIED":
      return <AccessDenied />;
    case "ALLOW": {
      const queue = parseQueue(firstParam(resolvedSearch.queue));
      const projectFilter =
        firstParam(resolvedSearch.project_id)?.trim() || "ALL";
      const createdByFilter =
        firstParam(resolvedSearch.created_by_user_id)?.trim() || "ALL";
      const requestStateFilter: "ALL" | SalaryAdvanceRequestState =
        parseEnumOrAll(
          firstParam(resolvedSearch.request_state),
          SALARY_ADVANCE_REQUEST_STATES
        );
      const evidenceStateFilter: "ALL" | SalaryAdvanceEvidenceReviewState =
        parseEnumOrAll(
          firstParam(resolvedSearch.evidence_review_state),
          SALARY_ADVANCE_EVIDENCE_REVIEW_STATES
        );
      const paymentMethodFilter: "ALL" | SalaryAdvancePaymentMethod =
        parseEnumOrAll(
          firstParam(resolvedSearch.payment_method),
          SALARY_ADVANCE_PAYMENT_METHODS
        );
      const executedOnly = firstParam(resolvedSearch.executed_only) === "1";
      const fromDate = parseIsoDate(firstParam(resolvedSearch.from_date));
      const toDate = parseIsoDate(firstParam(resolvedSearch.to_date));
      const search = firstParam(resolvedSearch.search)?.trim() ?? "";
      const initialIncludeCover =
        firstParam(resolvedSearch.include_cover) !== "0";

      return (
        <SalaryAdvanceBatchPrintView
          queue={queue}
          projectFilter={projectFilter}
          createdByFilter={createdByFilter}
          requestStateFilter={requestStateFilter}
          evidenceStateFilter={evidenceStateFilter}
          paymentMethodFilter={paymentMethodFilter}
          executedOnly={executedOnly}
          fromDate={fromDate}
          toDate={toDate}
          search={search}
          initialIncludeCover={initialIncludeCover}
        />
      );
    }
  }
}
