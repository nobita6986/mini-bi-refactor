import { permanentRedirect } from "next/navigation";
import { PORTAL_PRIVACY_PATH } from "@/lib/portal/legal-policy";

export default function PrivacyRedirectPage() {
  permanentRedirect(PORTAL_PRIVACY_PATH);
}
