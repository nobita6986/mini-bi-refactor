import type { Metadata } from "next";
import { Urbanist } from "next/font/google";

import { ArdenaDeskPreview } from "@/components/sites/ardena-preview/ardena-desk-preview";

const ardenaDisplay = Urbanist({
  variable: "--font-ardena",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "HRP BI — Bàn điều hành (Ardena Glass Preview)",
  description:
    "Bản dựng tham khảo cấu trúc, nhịp chữ, hệ màu và chuyển động phong cách Glassmorphism cho HRP BI.",
  robots: { index: false, follow: false },
};

export default function ArdenaPreviewPage() {
  return (
    <div className={ardenaDisplay.variable}>
      <ArdenaDeskPreview />
    </div>
  );
}
