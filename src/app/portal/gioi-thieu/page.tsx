import type { Metadata } from "next";
import { AboutShowcase } from "@/components/portal/about-showcase";
import { JOB_PORTAL_NAME } from "@/lib/portal/brand";

export const metadata: Metadata = {
  title: "Giới thiệu — HRP Việt Nam",
  description:
    `Công ty TNHH HRP Việt Nam — cung ứng, tuyển dụng, đào tạo và quản lý nhân sự. ${JOB_PORTAL_NAME} — nền tảng kết nối tuyển dụng.`,
  alternates: { canonical: "/gioi-thieu" },
};

export default function About() {
  return <AboutShowcase />;
}
