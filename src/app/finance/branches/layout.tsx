import type { ReactNode } from "react";

export const dynamic = "force-dynamic";

export default function BranchFinanceLayout({ children }: { children: ReactNode }) {
  // Parent `src/app/finance/layout.tsx` already wraps `/finance/**` inside `<AppShell>`.
  return <>{children}</>;
}
