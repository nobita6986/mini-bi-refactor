import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function WorkforceWorkersRedirectPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const resolved = (await searchParams) ?? {};
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(resolved)) {
    if (typeof value === "string") {
      params.append(key, value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        params.append(key, item);
      }
    }
  }
  const qs = params.toString();
  redirect(qs ? `/direct-entry/workers?${qs}` : "/direct-entry/workers");
}
