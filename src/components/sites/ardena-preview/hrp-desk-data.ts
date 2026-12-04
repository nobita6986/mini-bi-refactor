// Original HRP BI sample dataset shaped strictly for the structural Glass Desk preview.
// No brand strings, copy, or assets are carried from any third-party template.

export type DeskRangeKey = "6T" | "1N" | "2N";
export type WeeklyRangeKey = "6w" | "12w";
export type ArdenaNavId =
  | "desk"
  | "projects"
  | "zones"
  | "analytics"
  | "calculator"
  | "coordinator"
  | "settings"
  | "help";

export type NavItem = {
  id: ArdenaNavId;
  label: string;
  group: "Vận hành" | "Kế hoạch" | "Hệ thống";
  badge?: string;
};

export const NAV_ITEMS: readonly NavItem[] = [
  { id: "desk", label: "Bàn điều hành", group: "Vận hành" },
  { id: "projects", label: "Dự án & KCN", group: "Vận hành", badge: "7" },
  { id: "zones", label: "Đối tác CTV", group: "Vận hành" },
  { id: "analytics", label: "Hiệu suất kỳ", group: "Kế hoạch" },
  { id: "calculator", label: "Định mức ca", group: "Kế hoạch" },
  { id: "coordinator", label: "Điều phối khu vực", group: "Kế hoạch" },
  { id: "settings", label: "Cài đặt hiển thị", group: "Hệ thống" },
  { id: "help", label: "Hướng dẫn nội bộ", group: "Hệ thống" },
] as const;

export type HeroRangeSeries = {
  headline: string;
  delta: string;
  sinceLabel: string;
  minLabel: string;
  maxLabel: string;
  points: readonly { label: string; value: number }[];
};

export const HERO_RANGES: Record<DeskRangeKey, HeroRangeSeries> = {
  "6T": {
    headline: "5,31 tỷ ₫",
    delta: "↑ 0,9%",
    sinceLabel: "so với T6",
    minLabel: "5,22 tỷ",
    maxLabel: "5,34 tỷ",
    points: [
      { label: "T6", value: 5255 },
      { label: "T7", value: 5264 },
      { label: "T8", value: 5278 },
      { label: "T9", value: 5289 },
      { label: "T10", value: 5297 },
      { label: "T11", value: 5305 },
    ],
  },
  "1N": {
    headline: "5,31 tỷ ₫",
    delta: "↑ 2,0%",
    sinceLabel: "so với T12",
    minLabel: "5,15 tỷ",
    maxLabel: "5,35 tỷ",
    points: [
      { label: "T12", value: 5198 },
      { label: "T1", value: 5204 },
      { label: "T2", value: 5212 },
      { label: "T3", value: 5225 },
      { label: "T4", value: 5234 },
      { label: "T5", value: 5246 },
      { label: "T6", value: 5255 },
      { label: "T7", value: 5264 },
      { label: "T8", value: 5278 },
      { label: "T9", value: 5289 },
      { label: "T10", value: 5297 },
      { label: "T11", value: 5305 },
    ],
  },
  "2N": {
    headline: "5,31 tỷ ₫",
    delta: "↑ 11,0%",
    sinceLabel: "so với T12/24",
    minLabel: "4,74 tỷ",
    maxLabel: "5,35 tỷ",
    points: [
      { label: "T12/24", value: 4780 },
      { label: "T2/25", value: 4845 },
      { label: "T4/25", value: 4920 },
      { label: "T6/25", value: 4990 },
      { label: "T8/25", value: 5065 },
      { label: "T10/25", value: 5140 },
      { label: "T12/25", value: 5198 },
      { label: "T2/26", value: 5212 },
      { label: "T4/26", value: 5234 },
      { label: "T6/26", value: 5255 },
      { label: "T9/26", value: 5289 },
      { label: "T11/26", value: 5305 },
    ],
  },
};

export const HERO_TILES = [
  { label: "Quỹ công tháng", value: "2,64 tỷ", note: "846 tr sau tạm ứng" },
  { label: "Dư ứng đối tác", value: "1,42 tỷ", note: "đã đối soát 96%" },
  { label: "Tỷ lệ đi làm", value: "93%", note: "1 phân xưởng thiếu ca" },
  { label: "Biên gộp kỳ", value: "14,2%", note: "mục tiêu 15,0%" },
] as const;

export const MONTHLY_SETTLEMENTS = [
  { month: "T5", total: 142, cleared: 78 },
  { month: "T6", total: 158, cleared: 92 },
  { month: "T7", total: 171, cleared: 104 },
  { month: "T8", total: 164, cleared: 98 },
  { month: "T9", total: 186, cleared: 112 },
  { month: "T10", total: 178, cleared: 109 },
  { month: "T11", total: 194, cleared: 135, current: true },
] as const;

export const ZONE_ALLOCATION = [
  { id: "bac-ninh", name: "KCN Bắc Ninh", share: "34,8%", amount: "1,85 tỷ", ratio: 0.348, color: "#ff6a3d" },
  { id: "bac-giang", name: "KCN Bắc Giang", share: "19,2%", amount: "1,02 tỷ", ratio: 0.192, color: "#4fcf73" },
  { id: "hai-phong", name: "KCN Hải Phòng", share: "15,6%", amount: "828 tr", ratio: 0.156, color: "#d9d6d0" },
  { id: "vinh-phuc", name: "KCN Vĩnh Phúc", share: "12,4%", amount: "658 tr", ratio: 0.124, color: "#f7a928" },
  { id: "thai-nguyen", name: "KCN Thái Nguyên", share: "10,2%", amount: "541 tr", ratio: 0.102, color: "#7fb4e8" },
  { id: "hung-yen", name: "KCN Hưng Yên", share: "7,8%", amount: "414 tr", ratio: 0.078, color: "#c99a76" },
] as const;

export type WeeklyAttendancePoint = {
  label: string;
  shifts: number;
  peak?: boolean;
};

export const WEEKLY_ATTENDANCE_12W: readonly WeeklyAttendancePoint[] = [
  { label: "18/8", shifts: 74 },
  { label: "25/8", shifts: 79 },
  { label: "1/9", shifts: 76 },
  { label: "8/9", shifts: 83 },
  { label: "15/9", shifts: 81 },
  { label: "22/9", shifts: 85 },
  { label: "29/9", shifts: 96, peak: true },
  { label: "6/10", shifts: 82 },
  { label: "13/10", shifts: 84 },
  { label: "20/10", shifts: 88 },
  { label: "27/10", shifts: 78 },
  { label: "3/11", shifts: 83 },
] as const;

export const TODAY_TASKS_INITIAL = [
  {
    id: "task-1",
    title: "Chốt bảng công đợt 2 — KCN Quế Võ",
    meta: "Chờ đối soát 18 ca tăng ca chủ nhật",
    action: "Kiểm tra",
    tone: "warn" as const,
  },
  {
    id: "task-2",
    title: "Phê duyệt 4 phiếu ứng lương NLĐ",
    meta: "Tổng 12,5 triệu · Hạn duyệt 17:00",
    action: "Duyệt",
    tone: "accent" as const,
  },
  {
    id: "task-3",
    title: "Đối tác CTV Bắc Giang bổ sung thuế TNCN",
    meta: "2 chứng từ kỳ T11 chờ gắn loại thuế",
    action: "Cập nhật",
    tone: "info" as const,
  },
  {
    id: "task-4",
    title: "Khớp ảnh chấm công GPS lệch vùng",
    meta: "Cổng B — Nhà máy Linh kiện An Bình",
    action: "Xem ảnh",
    tone: "warn" as const,
  },
  {
    id: "task-5",
    title: "Nhắc gia hạn hợp đồng thời vụ tháng 12",
    meta: "32 NLĐ hết hạn đợt 10/12",
    action: "Nhắc lịch",
    tone: "neutral" as const,
  },
  {
    id: "task-6",
    title: "Họp rà soát KPI tuyển dụng tuần",
    meta: "Hôm nay · 16:30 cùng trưởng nhóm",
    action: "Mở lịch",
    tone: "good" as const,
  },
] as const;

export type ProjectSummary = {
  id: string;
  code: string;
  name: string;
  zone: string;
  growth: string;
  headcount: number;
  billingMonthly: string;
  attendanceRate: string;
  partnerType: string;
  tint: string;
};

export const INITIAL_PROJECTS: readonly ProjectSummary[] = [
  {
    id: "prj-que-vo",
    code: "QV",
    name: "Linh kiện Quế Võ",
    zone: "KCN Bắc Ninh",
    growth: "+19% ↗",
    headcount: 142,
    billingMonthly: "620 tr / th",
    attendanceRate: "96%",
    partnerType: "Thời vụ · VAT",
    tint: "#ff6a3d",
  },
  {
    id: "prj-quang-chau",
    code: "QC",
    name: "Đóng gói Quang Châu",
    zone: "KCN Bắc Giang",
    growth: "+14% ↗",
    headcount: 98,
    billingMonthly: "440 tr / th",
    attendanceRate: "94%",
    partnerType: "Chính thức · VAT",
    tint: "#4fcf73",
  },
  {
    id: "prj-vsip-hp",
    code: "VS",
    name: "Lắp ráp VSIP Thủy Nguyên",
    zone: "KCN Hải Phòng",
    growth: "+11% ↗",
    headcount: 86,
    billingMonthly: "390 tr / th",
    attendanceRate: "92%",
    partnerType: "CTV · TNCN",
    tint: "#7fb4e8",
  },
  {
    id: "prj-yen-phong",
    code: "YP",
    name: "Kho vận Yên Phong",
    zone: "KCN Bắc Ninh",
    growth: "+9% ↗",
    headcount: 74,
    billingMonthly: "345 tr / th",
    attendanceRate: "95%",
    partnerType: "Thời vụ · VAT",
    tint: "#f7a928",
  },
  {
    id: "prj-khai-quang",
    code: "KQ",
    name: "Cơ khí Khai Quang",
    zone: "KCN Vĩnh Phúc",
    growth: "+7% ↗",
    headcount: 68,
    billingMonthly: "310 tr / th",
    attendanceRate: "90%",
    partnerType: "Chính thức · VAT",
    tint: "#c99a76",
  },
  {
    id: "prj-yen-binh",
    code: "YB",
    name: "Điện tử Yên Bình",
    zone: "KCN Thái Nguyên",
    growth: "+6% ↗",
    headcount: 64,
    billingMonthly: "295 tr / th",
    attendanceRate: "91%",
    partnerType: "CTV · TNCN",
    tint: "#a8b3cf",
  },
  {
    id: "prj-thang-long-2",
    code: "TL",
    name: "Bao bì Thăng Long II",
    zone: "KCN Hưng Yên",
    growth: "+5% ↗",
    headcount: 52,
    billingMonthly: "240 tr / th",
    attendanceRate: "93%",
    partnerType: "Thời vụ · VAT",
    tint: "#63d985",
  },
];

export const COORDINATOR_INFO = {
  initials: "PK",
  name: "Phạm Minh Khôi",
  rating: "★ 4,8 (63 lượt phối hợp)",
  phone: "0912 345 678",
  office: "Văn phòng Bắc Ninh",
  since: "Từ T03/2024",
  target: "Tăng 18% quân số Q4",
} as const;
