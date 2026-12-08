import { redirect } from "next/navigation";

import { AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { HrpProfileUnifiedView } from "@/components/hrp-profile/hrp-profile-unified-view";
import { decideSessionPageAccess } from "@/lib/auth/session-page-access";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Hồ sơ của tôi" };

export default async function MyHrpProfilePage() {
  const actor = await resolveActorForRequest().catch(() => null);

  switch (decideSessionPageAccess(actor)) {
    case "REDIRECT_LOGIN":
      redirect("/login?next=/profile");
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable />;
    case "ALLOW":
      break;
  }

  if (actor?.ok && actor.actor.partner_account) {
    redirect("/partner/profile");
  }
  if (actor?.ok && actor.actor.worker_account) {
    redirect("/worker/profile");
  }

  return (
    <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col px-4 py-4 sm:px-6 sm:py-6">
      <HrpProfileUnifiedView mode="self" />
    </main>
  );
}
