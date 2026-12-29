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
