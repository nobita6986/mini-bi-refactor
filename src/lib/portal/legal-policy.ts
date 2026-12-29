import { HRP_COMPANY_PROFILE } from "./company-profile";

export const PORTAL_PRIVACY_PATH = "/chinh-sach-bao-mat" as const;
export const PORTAL_DATA_DELETION_PATH = "/xoa-du-lieu" as const;
export const PORTAL_PRIVACY_ALIAS_PATH = "/privacy" as const;
export const PORTAL_DATA_DELETION_ALIAS_PATH = "/account-deletion" as const;

export const LEGAL_POLICY_EFFECTIVE_DATE = "01/01/2026" as const;
export const LEGAL_POLICY_LAST_UPDATED = "29/12/2026" as const;
export const LEGAL_POLICY_LAW_REFERENCE =
  "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15 và Nghị định 356/2025/NĐ-CP" as const;

export type LegalOperatorEntity = {
  id: string;
  legalName: string;
  englishName: string;
  taxCode: string;
  address: string;
  email: string;
  hotlines?: readonly { display: string; tel: string }[];
  website?: string;
};

export const LEGAL_OPERATOR_ENTITIES: readonly LegalOperatorEntity[] = [
  {
    id: "hr-partner-vn",
    legalName: "CÔNG TY TNHH HR PARTNER VIỆT NAM",
    englishName: "HR PARTNER VIETNAM COMPANY LIMITED",
    taxCode: "0901113506",
    address: "Thôn Giai Phạm, Xã Nguyễn Văn Linh, Tỉnh Hưng Yên, Việt Nam",
    email: "hr.partnervn@gmail.com",
  },
  {
    id: "hrp-vietnam",
    legalName: HRP_COMPANY_PROFILE.legalName,
    englishName: HRP_COMPANY_PROFILE.englishName,
    taxCode: HRP_COMPANY_PROFILE.taxCode,
    address: HRP_COMPANY_PROFILE.address,
    email: HRP_COMPANY_PROFILE.email,
    hotlines: HRP_COMPANY_PROFILE.hotlines,
    website: "https://hrpartner.vn/",
  },
] as const;

export const LEGAL_PRIVACY_CONTACT = {
  emails: ["hr.partnervn@gmail.com", HRP_COMPANY_PROFILE.email] as const,
  hotlines: HRP_COMPANY_PROFILE.hotlines,
  canonicalOrigin: "https://hrpartner.vn",
  canonicalDomain: "hrpartner.vn",
  mobileAppName: "Việc làm HRPartner",
  mobileAppPackageId: "vn.com.vieclammienbac.app",
  internalSystemName: "HRP BI",
  crmBotName: "HRP BI CRM Bot",
  ecosystemName: "HRPartner",
} as const;

export const PRIVACY_PAGE_COPY = {
  metaDescription:
    "Chính sách bảo vệ dữ liệu cá nhân áp dụng cho Cổng việc làm hrpartner.vn, ứng dụng Việc làm HRPartner (vn.com.vieclammienbac.app) và kênh tư vấn HRP BI CRM Bot (Facebook/Zalo) theo Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15 và Nghị định 356/2025/NĐ-CP.",
  heroLead:
    "Công bố minh bạch về việc thu thập, xử lý, lưu trữ và bảo vệ dữ liệu cá nhân trên Cổng việc làm hrpartner.vn, ứng dụng Việc làm HRPartner (vn.com.vieclammienbac.app), hệ thống HRP BI và các kênh tư vấn tuyển dụng chính thức (HRP BI CRM Bot trên Facebook & Zalo OA) theo Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15 và Nghị định 356/2025/NĐ-CP.",
  scopeIntro:
    "Chính sách bảo mật này áp dụng cho toàn bộ người tìm việc, ứng viên, người lao động, cộng tác viên tuyển dụng và đối tác nhân sự khi truy cập hoặc sử dụng các nền tảng thuộc hệ sinh thái tuyển dụng của HRPartner:",
  scopeItems: [
    "Cổng thông tin việc làm trực tuyến https://hrpartner.vn/ (xem tin tuyển dụng, gửi đơn ứng tuyển nhanh, đăng nhập Cổng NLĐ và Cổng Đối tác).",
    "Ứng dụng di động Android / iOS Việc làm HRPartner (mã gói vn.com.vieclammienbac.app).",
    "Hệ thống quản trị nhân sự nội bộ HRP BI phục vụ quản lý hồ sơ lao động, chấm công, bảng công/lương và hỗ trợ người lao động.",
    "Các kênh tư vấn tuyển dụng chính thức trên Facebook (Messenger, bình luận, Lead Ads — HRP BI CRM Bot) và Zalo OA.",
  ] as const,
  nonEcommerceNote:
    "Cổng hrpartner.vn là nền tảng thông tin việc làm và kết nối tuyển dụng nhân sự miễn phí cho người lao động, không thực hiện hoạt động mua bán hàng hóa trực tuyến.",
  operatorsIntro:
    "Hệ sinh thái tuyển dụng HRPartner được đồng vận hành bởi 02 pháp nhân tại Việt Nam dưới đây:",
  englishHeading:
    "8. Privacy Policy Summary (English — Meta / Facebook & App Stores)",
  englishParagraphs: [
    "Scope & Operators: This Privacy Policy governs personal data processed across the hrpartner.vn job portal, the Việc làm HRPartner mobile application (vn.com.vieclammienbac.app), the internal HRP BI workforce system, and official recruitment messaging channels including HRP BI CRM Bot on Facebook (Messenger, page comments, Lead Ads) and Zalo OA. The service is jointly operated by HR PARTNER VIETNAM COMPANY LIMITED (Tax ID: 0901113506) and HRP VIET NAM COMPANY LIMITED (Tax ID: 2500754513) in compliance with Vietnam's Personal Data Protection Law No. 91/2025/QH15 and Decree 356/2025/ND-CP.",
    "Data Collected & Use: We collect only data necessary for recruitment counseling, job placement, attendance verification, and payroll administration: basic contact details (full name, phone number, Messenger PSID / Zalo User ID, job inquiry details) and, only when required for employment onboarding or attendance, sensitive data (national ID, payroll bank details, foreground-only location during clock-in, and clock-in camera photos retained for up to 60 days for worker lookup). We never sell personal data and do not share data with third parties for advertising.",
  ] as const,
  englishDeletionNote:
    "User Data Deletion & Contact: Users may request access, correction, consent withdrawal, or deletion of their account and personal data at any time via the data deletion guide below or by emailing hr.partnervn@gmail.com / nhanluchrp@gmail.com. Verified deletion requests are fulfilled within 7–15 business days (or shorter where mandated by law), excluding records legally required to be retained under Vietnam labor, tax, and accounting regulations.",
} as const;

export const DATA_DELETION_PAGE_COPY = {
  metaDescription:
    "Hướng dẫn gửi yêu cầu xóa tài khoản và dữ liệu cá nhân trên Cổng việc làm hrpartner.vn, ứng dụng Việc làm HRPartner và các kênh Facebook/Zalo.",
  heroLead:
    "Bạn có thể gửi yêu cầu xóa tài khoản và dữ liệu cá nhân bất cứ lúc nào — kể cả khi đã gỡ ứng dụng Việc làm HRPartner (vn.com.vieclammienbac.app) hoặc không còn đăng nhập được.",
  scopeItems: [
    "Tài khoản đăng nhập Cổng người lao động, Cổng Đối tác và ứng dụng di động Việc làm HRPartner.",
    "Thông tin hồ sơ Ứng tuyển nhanh đã gửi trên hrpartner.vn.",
    "Lịch sử tương tác tư vấn tuyển dụng qua Facebook Messenger / Lead Ads (HRP BI CRM Bot) và Zalo OA.",
  ] as const,
  englishHeading:
    "5. User Data Deletion Instructions (English — Meta / Facebook & App Stores)",
  englishIntro:
    "If you interacted with hrpartner.vn, the Việc làm HRPartner mobile app (vn.com.vieclammienbac.app), or our HRP BI CRM Bot on Facebook Messenger / Lead Ads and wish to delete your account or personal data, you can submit a deletion request at any time — even if you have uninstalled the app or can no longer sign in:",
  englishSteps: [
    "Send an email with subject \"Data Deletion Request\" to hr.partnervn@gmail.com or nhanluchrp@gmail.com (or call +84 964 984 866).",
    "Include your full name, phone number or Facebook display name used to contact our page, and specify whether you want to delete your mobile account, job application data, or Messenger/CRM conversation records. Do not send passwords, OTP codes, or full national ID numbers by email.",
    "After verifying ownership, we will delete or anonymize all eligible personal data within 7–15 business days (or shorter where required by law) and send confirmation. Payroll, attendance, and accounting records required by Vietnam statutory law are restricted and retained only for the legally mandated period.",
  ] as const,
} as const;

export type LegalTocItem = {
  id: string;
  label: string;
};

export const PRIVACY_POLICY_TOC: readonly LegalTocItem[] = [
  { id: "pham-vi", label: "1. Phạm vi áp dụng" },
  { id: "ben-van-hanh", label: "2. Đơn vị kiểm soát & đầu mối bảo vệ dữ liệu" },
  { id: "du-lieu-thu-thap", label: "3. Dữ liệu thu thập & mục đích xử lý" },
  { id: "bao-mat-chia-se", label: "4. Cách thức xử lý, bảo mật & chia sẻ dữ liệu" },
  { id: "thoi-gian-luu-tru", label: "5. Thời gian lưu trữ dữ liệu" },
  { id: "quyen-chu-the", label: "6. Quyền của chủ thể dữ liệu & cách thực hiện" },
  { id: "cap-nhat", label: "7. Cập nhật chính sách" },
  { id: "english-summary", label: "8. English Privacy Summary" },
] as const;

export const PRIVACY_BASIC_DATA_ITEMS = [
  {
    title: "Ứng tuyển nhanh trên hrpartner.vn",
    detail:
      "Họ và tên, số điện thoại liên hệ, tin tuyển dụng quan tâm và mã giới thiệu (ref, nếu ứng viên mở qua đường dẫn giới thiệu).",
  },
  {
    title: "Hồ sơ người lao động, cộng tác viên và đối tác",
    detail:
      "Họ và tên, số điện thoại, ngày sinh, giới tính, địa chỉ cư trú, mã hồ sơ/mã nhân viên (NLD- / hrp-), lịch sử tiếp nhận làm việc, ca làm việc, bảng công/lương, thông tin khiếu nại và giới thiệu ứng viên.",
  },
  {
    title: "Tương tác kênh Facebook / Meta (HRP BI CRM Bot) & Zalo OA",
    detail:
      "Mã định danh hội thoại (PSID / Zalo User ID), tên hiển thị, nội dung trao đổi tư vấn tuyển dụng, thông tin chiến dịch nguồn và số điện thoại hoặc nhu cầu việc làm mà ứng viên tự nguyện cung cấp.",
  },
  {
    title: "Dữ liệu kỹ thuật & phiên đăng nhập",
    detail:
      "Cookie bảo mật qua HTTPS để duy trì trạng thái đăng nhập (đối với tài khoản cổng NLĐ/Đối tác) và nhật ký lỗi kết nối ở mức tối thiểu (không ghi mật khẩu hay số CCCD).",
  },
] as const;

export const PRIVACY_SENSITIVE_DATA_ITEMS = [
  {
    title: "Số CCCD/CMND, ảnh giấy tờ tùy thân và ảnh chân dung hồ sơ",
    detail:
      "Chỉ thu thập khi lập hồ sơ lao động hoặc xác thực danh tính đăng nhập cổng người lao động theo yêu cầu quản lý nhân sự tại doanh nghiệp tiếp nhận.",
  },
  {
    title: "Thông tin tài khoản ngân hàng / mã QR nhận tiền",
    detail:
      "Chỉ thu thập cho người lao động chính thức/thời vụ phát sinh nhu cầu chi trả lương hoặc tạm ứng lương đúng đối tượng chính chủ.",
  },
  {
    title: "Vị trí địa lý chính xác hoặc gần đúng",
    detail:
      "Chỉ truy cập khi người lao động chủ động cấp quyền và đang mở màn hình Chấm công trên ứng dụng Việc làm HRPartner để xác minh đúng vị trí làm việc; ứng dụng không theo dõi vị trí chạy ngầm.",
  },
  {
    title: "Ảnh chụp chấm công",
    detail:
      "Ảnh chụp trực tiếp bằng camera tại thời điểm bấm chấm công để xác minh ca làm việc; hỗ trợ người lao động tra cứu lịch sử tối đa 60 ngày.",
  },
] as const;

export const PRIVACY_PROCESSING_PURPOSES = [
  "Tư vấn việc làm, phân tuyến chi nhánh phụ trách và kết nối lịch phỏng vấn với nhà máy/doanh nghiệp tiếp nhận.",
  "Quản lý tiếp nhận người lao động, chấm công, đối soát bảng công, tính lương, tạm ứng lương và giải quyết khiếu nại phát sinh.",
  "Vận hành, hỗ trợ kỹ thuật, phòng chống lạm dụng tự động (spam/giả mạo) và bảo đảm an toàn hệ thống.",
  "Thực hiện nghĩa vụ lưu trữ, kê khai và cung cấp hồ sơ theo quy định bắt buộc của pháp luật lao động, thuế và kế toán Việt Nam.",
] as const;

export const PRIVACY_SHARING_RECIPIENTS = [
  "Doanh nghiệp / nhà máy tiếp nhận lao động mà ứng viên chủ động ứng tuyển hoặc được bố trí làm việc.",
  "Bộ phận nhân sự, điều phối nội bộ của 2 pháp nhân vận hành và đối tác hạ tầng máy chủ, lưu trữ, kỹ thuật có thỏa thuận bảo mật.",
  "Nền tảng Meta (Facebook Messenger / Lead Ads) và Zalo khi người dùng chủ động nhắn tin, bình luận hoặc gửi biểu mẫu trên các kênh chính thức này.",
  "Cơ quan nhà nước có thẩm quyền khi có yêu cầu hợp pháp theo quy định pháp luật Việt Nam.",
] as const;

export const PRIVACY_RETENTION_ITEMS = [
  {
    label: "Hồ sơ ứng tuyển nhanh & lịch sử tư vấn (chưa vào làm việc)",
    period:
      "Lưu tối đa 12–24 tháng để hỗ trợ giới thiệu công việc phù hợp, hoặc xóa sớm hơn ngay khi ứng viên yêu cầu rút lại sự đồng ý / xóa dữ liệu.",
  },
  {
    label: "Ảnh chụp chấm công",
    period:
      "Hỗ trợ người lao động tra cứu trực tiếp tối đa 60 ngày kể từ thời điểm ghi nhận và lưu phục vụ đối soát theo chu kỳ bảng công.",
  },
  {
    label: "Hồ sơ lao động, bảng công, bảng lương và chứng từ tạm ứng",
    period:
      "Lưu trong suốt thời gian làm việc và theo thời hạn lưu trữ bắt buộc của pháp luật lao động, thuế và kế toán Việt Nam.",
  },
] as const;

export const PRIVACY_SUBJECT_RIGHTS = [
  "Quyền được biết về hoạt động xử lý dữ liệu cá nhân của mình.",
  "Quyền đồng ý và rút lại sự đồng ý đối với việc xử lý dữ liệu cá nhân.",
  "Quyền xem, truy cập và yêu cầu chỉnh sửa dữ liệu cá nhân chưa chính xác.",
  "Quyền yêu cầu xóa dữ liệu cá nhân hoặc hạn chế, phản đối việc xử lý dữ liệu cá nhân.",
  "Quyền yêu cầu cung cấp dữ liệu cá nhân của bản thân theo quy định.",
  "Quyền khiếu nại, tố cáo hoặc khởi kiện theo quy định của Luật Bảo vệ dữ liệu cá nhân 91/2025/QH15.",
] as const;

export const DATA_DELETION_STEPS = [
  {
    step: "Bước 1 — Gửi yêu cầu tới đầu mối bảo vệ dữ liệu",
    detail:
      "Gửi email tới hr.partnervn@gmail.com hoặc nhanluchrp@gmail.com (tiêu đề: \"Yêu cầu xóa tài khoản và dữ liệu cá nhân\"), hoặc gọi hotline 0964 984 866.",
  },
  {
    step: "Bước 2 — Cung cấp thông tin tối thiểu để đối chiếu",
    detail:
      "Ghi rõ Họ tên, Số điện thoại đã đăng ký hoặc ứng tuyển, tên nền tảng/kênh đã sử dụng (hrpartner.vn, ứng dụng Việc làm HRPartner, Facebook Messenger/Lead Ads hoặc Zalo OA) và phạm vi yêu cầu xóa.",
  },
  {
    step: "Bước 3 — Xác minh chủ thể & hoàn tất xóa dữ liệu",
    detail:
      "Bộ phận bảo vệ dữ liệu sẽ liên hệ xác minh chính chủ qua số điện thoại/kênh đã đăng ký, tiến hành xóa hoặc ẩn danh dữ liệu theo phạm vi hợp lệ và phản hồi kết quả bằng văn bản/email.",
  },
] as const;

export const DATA_DELETION_REMOVED_ITEMS = [
  "Tài khoản đăng nhập ứng dụng Việc làm HRPartner / Cổng NLĐ / Cổng Đối tác và các phiên đăng nhập đang hoạt động.",
  "Thông tin ứng tuyển nhanh trên hrpartner.vn (họ tên, số điện thoại, ghi chú nhu cầu việc làm) chưa phát sinh quan hệ lao động.",
  "Lịch sử hội thoại tư vấn tuyển dụng, PSID/Zalo User ID và hồ sơ chăm sóc trên CRM (bao gồm kênh HRP BI CRM Bot trên Facebook và Zalo OA).",
  "Ảnh chân dung tải lên hoặc ảnh chấm công không còn trong thời hạn đối soát bắt buộc.",
] as const;

export const DATA_DELETION_RETAINED_ITEMS = [
  "Chứng từ kế toán, bảng công, bảng lương, phiếu tạm ứng lương và hồ sơ quan hệ lao động đã phát sinh chi trả thực tế — buộc phải lưu giữ theo thời hạn quy định của pháp luật lao động, thuế và kế toán Việt Nam.",
  "Nhật ký kiểm toán bảo mật tối thiểu ở dạng hạn chế truy cập phục vụ đối chiếu pháp lý và phòng chống gian lận (chỉ quản trị viên có thẩm quyền mới được truy cập theo mục đích luật định).",
] as const;
