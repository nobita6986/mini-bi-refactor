import { permanentRedirect } from "next/navigation";
import { PORTAL_DATA_DELETION_PATH } from "@/lib/portal/legal-policy";

export default function AccountDeletionRedirectPage() {
  permanentRedirect(PORTAL_DATA_DELETION_PATH);
}
