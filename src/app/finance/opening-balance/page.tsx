import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Không tìm thấy trang — Hệ thống báo cáo HRP",
};

export default function FinanceOpeningBalancePage() {
  notFound();
}
