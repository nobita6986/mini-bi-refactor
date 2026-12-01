"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export function PublicWorkerNav() {
  const router = useRouter();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
      <a href="/viec-lam" className="font-semibold text-primary">Việc làm miền Bắc</a>
      <div className="flex items-center gap-3">
        {error && <span role="alert">Chưa đăng xuất được.</span>}
        <Button type="button" variant="secondary" disabled={busy} onClick={async () => {
          setBusy(true);
          setError(false);
          try {
            const response = await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
            if (!response.ok) throw new Error("logout failed");
            router.replace("/viec-lam");
            router.refresh();
          } catch {
            setError(true);
            setBusy(false);
          }
        }}>Đăng xuất</Button>
      </div>
    </header>
  );
}
