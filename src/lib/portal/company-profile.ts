import {
  DEFAULT_BI_SUPPORT_HOTLINE,
  formatHotlineHref,
} from "../appearance/contract.ts";
import { JOB_PORTAL_NAME } from "./brand";

export const BOD_COMPLAINT_HOTLINE = {
  display: DEFAULT_BI_SUPPORT_HOTLINE,
  tel: formatHotlineHref(DEFAULT_BI_SUPPORT_HOTLINE).replace(/^tel:/, ""),
} as const;

export const HRP_COMPANY_PROFILE = {
  legalName: "CÔNG TY TNHH HRP VIỆT NAM",
  englishName: "HRP VIET NAM COMPANY LIMITED",
  brandName: "HRP Việt Nam",
  taxCode: "2500754513",
  address:
    "Khu đất DV Tân Ngọc, Thống Nhất, Bắc Kế, Xã Bình Tuyền, Tỉnh Phú Thọ, Việt Nam",
  hotlines: [
    { display: "0211 2216999", tel: "02112216999" },
    BOD_COMPLAINT_HOTLINE,
  ] as const,
  zaloOaUrl: "https://zalo.me/513711630796103098",
  facebookUrl: "https://www.facebook.com/profile.php?id=61592484350338",
  email: "nhanluchrp@gmail.com",
  website: "https://hrpvietnam.com/",
  mapEmbedUrl:
    "https://maps.google.com/maps?q=21.314035,105.680883&hl=vi&z=15&output=embed",
  mapExternalUrl: "https://www.google.com/maps?q=21.314035,105.680883",
  tagline: "Connecting for Success.",
} as const;

export const HRP_SERVICES = [
  {
    id: "staffing",
    label: "Cung ứng và cho thuê lại lao động thời vụ ngắn hạn, dài hạn",
  },
  {
    id: "electronics",
    label: "Dịch vụ gia công và kiểm tra, phân loại linh kiện điện tử",
  },
  {
    id: "placement",
    label: "Dịch vụ giới thiệu lao động, việc làm",
  },
  {
    id: "loading",
    label: "Dịch vụ bốc xếp hàng hóa",
  },
  {
    id: "packaging",
    label: "Dịch vụ đóng gói hàng hóa",
  },
] as const;

export type HrpServiceId = (typeof HRP_SERVICES)[number]["id"];

export const HRP_ABOUT_SECTIONS = [
  {
    id: "hrp-vietnam",
    title: "HRP Việt Nam – Kết nối doanh nghiệp và người lao động",
    paragraphs: [
      "Công ty TNHH HRP Việt Nam hoạt động trong lĩnh vực cung ứng, tuyển dụng, đào tạo và quản lý nhân sự. Với đội ngũ giàu kinh nghiệm cùng mạng lưới cộng tác viên tại nhiều tỉnh thành, HRP hướng tới việc đáp ứng nhanh chóng nhu cầu nhân lực, cung cấp đúng người, đúng việc và đồng hành lâu dài cùng doanh nghiệp cũng như người lao động.",
      "HRP cung cấp các giải pháp nhân sự từ lao động thời vụ, ngắn hạn và dài hạn đến tuyển dụng, đào tạo, thuê ngoài, quản lý và điều phối nhân lực tại nhà máy, công trường, kho bãi. Mỗi nhu cầu tuyển dụng được theo sát từ khâu tìm kiếm, sàng lọc đến hỗ trợ người lao động tiếp cận công việc phù hợp.",
      "Hoạt động của HRP được xây dựng trên các giá trị tận tâm, đạo đức, tôn trọng và tuân thủ. Công ty cam kết minh bạch, tuân thủ pháp luật lao động, chú trọng an toàn và bảo đảm quyền lợi chính đáng của người lao động.",
    ],
  },
  {
    id: "san-viec-lam-mien-bac",
    title: JOB_PORTAL_NAME,
    paragraphs: [
      `${JOB_PORTAL_NAME} là nền tảng kết nối tuyển dụng của HRP, giúp người lao động dễ dàng tìm kiếm các cơ hội việc làm rõ ràng, phù hợp tại khu vực phía Bắc. Thông tin tuyển dụng được trình bày trực quan, hỗ trợ người tìm việc xem chi tiết và gửi đơn ứng tuyển thuận tiện.`,
      "Đối với doanh nghiệp, nền tảng giúp công bố nhu cầu tuyển dụng, tiếp cận ứng viên và phối hợp với HRP trong quá trình tuyển chọn nhân sự. Đây là cầu nối số giữa doanh nghiệp, HRP và người lao động, hướng tới một thị trường tuyển dụng minh bạch, nhanh chóng và bền vững.",
      "HRP Việt Nam không chỉ cung cấp nhân lực mà còn mong muốn trở thành người bạn đồng hành tin cậy, giúp doanh nghiệp ổn định sản xuất và giúp người lao động tìm được công việc phù hợp.",
    ],
  },
] as const;
