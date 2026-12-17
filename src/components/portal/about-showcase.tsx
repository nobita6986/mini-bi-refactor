"use client";
/* eslint-disable @next/next/no-img-element -- public jobs host blocks /_next/image in host.ts; /portal-about/*.webp are pre-optimized static 16:9 WebP layers */

import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  Briefcase,
  Cpu,
  ExternalLink,
  Globe,
  Mail,
  MapPin,
  Package,
  PackageOpen,
  Phone,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  PortalInfoFooter,
  usePortalDisplayBranding,
} from "@/components/portal/hrp-info-sections";
import {
  HRP_ABOUT_SECTIONS,
  HRP_COMPANY_PROFILE,
  HRP_SERVICES,
  type HrpServiceId,
} from "@/lib/portal/company-profile";

const SERVICE_ICONS: Record<HrpServiceId, LucideIcon> = {
  staffing: Briefcase,
  electronics: Cpu,
  placement: Users,
  loading: PackageOpen,
  packaging: Package,
};

type ServiceDetail = {
  summary: string;
  deliverables: string;
  scopeNote: string;
};

const SERVICE_DETAILS: Record<HrpServiceId, ServiceDetail> = {
  staffing: {
    summary:
      "Cung ứng kịp thời đội ngũ lao động thời vụ ngắn hạn và dài hạn, đáp ứng linh hoạt kế hoạch sản xuất tăng ca hoặc mở rộng chuyền của nhà máy.",
    deliverables:
      "Tuyển chọn theo tiêu chuẩn từng xưởng, quản lý chấm công và đồng hành xuyên suốt ca làm việc.",
    scopeNote: "Khu vực nhà máy, công trường và dây chuyền sản xuất phía Bắc.",
  },
  electronics: {
    summary:
      "Tổ chức đội ngũ gia công, kiểm tra ngoại quan và phân loại linh kiện điện tử theo quy trình kiểm soát chất lượng chặt chẽ.",
    deliverables:
      "Đáp ứng yêu cầu môi trường phòng sạch, tuân thủ quy tắc an toàn tĩnh điện và tiến độ giao hàng.",
    scopeNote: "Kiểm tra phân loại linh kiện, đóng khay và bàn giao theo lô.",
  },
  placement: {
    summary:
      "Kết nối trực tiếp người tìm việc với vị trí phù hợp về thu nhập, ca kíp và địa điểm tại các khu công nghiệp trọng điểm phía Bắc.",
    deliverables:
      "Tư vấn rõ ràng điều kiện tuyển dụng, hồ sơ cần chuẩn bị và lịch phỏng vấn trước khi nhận việc.",
    scopeNote: "Minh bạch thông tin tuyển dụng trước khi người lao động nhận việc.",
  },
  loading: {
    summary:
      "Thực hiện bốc xếp hàng hóa tại kho bãi, xưởng sản xuất và khu vực xuất nhập hàng với quy trình phối hợp an toàn, đúng tiến độ.",
    deliverables:
      "Sắp xếp đội nhóm theo khung giờ xuất nhập, bảo đảm nguyên vẹn kiện hàng và kỷ luật kho vận.",
    scopeNote: "Điều phối linh hoạt theo lịch container, kho trung chuyển và xưởng.",
  },
  packaging: {
    summary:
      "Đóng gói, dán nhãn, phân kiện và hoàn thiện thành phẩm theo quy cách xuất xưởng hoặc yêu cầu riêng của từng doanh nghiệp đối tác.",
    deliverables:
      "Bố trí nhân lực theo lô hàng, kiểm đếm chính xác và bàn giao gọn gàng theo từng ca sản xuất.",
    scopeNote: "Tiêu chuẩn đóng gói đồng nhất, kiểm đếm theo từng ca sản xuất.",
  },
};

const CORE_VALUES = [
  {
    name: "Tận tâm",
    detail: "Theo sát từ tìm kiếm, sàng lọc đến khi người lao động ổn định công việc.",
  },
  {
    name: "Đạo đức",
    detail: "Minh bạch mức lương, phụ cấp, ca làm việc và quyền lợi chính đáng.",
  },
  {
    name: "Tôn trọng",
    detail: "Lắng nghe người lao động và đồng hành lâu dài cùng doanh nghiệp.",
  },
  {
    name: "Tuân thủ",
    detail: "Tuân thủ pháp luật lao động và quy định an toàn tại nhà máy, kho bãi.",
  },
] as const;

type AudienceMode = "worker" | "enterprise";

const AUDIENCE_CONTENT: Record<
  AudienceMode,
  {
    headline: string;
    points: readonly string[];
    ctaHref: string;
    ctaLabel: string;
  }
> = {
  worker: {
    headline: "Tìm việc rõ ràng theo từng khu công nghiệp và ca làm việc",
    points: [
      "Xem trước thu nhập dự kiến, phụ cấp, ca kíp và hồ sơ yêu cầu ngay trên từng tin tuyển dụng.",
      "Gửi đơn ứng tuyển trực tuyến thuận tiện để nhận hỗ trợ sắp xếp lịch phỏng vấn.",
    ],
    ctaHref: "/viec-lam",
    ctaLabel: "Xem việc đang tuyển",
  },
  enterprise: {
    headline: "Công bố nhu cầu nhân lực và điều phối tuyển chọn đồng bộ",
    points: [
      "Tiếp cận nguồn ứng viên tại nhiều tỉnh thành miền Bắc qua mạng lưới cộng tác viên.",
      "Phối hợp chặt chẽ cùng đội ngũ tuyển dụng trong khâu sàng lọc, phỏng vấn và ổn định nhân sự tại nhà máy.",
    ],
    ctaHref: "/lien-he",
    ctaLabel: "Liên hệ hợp tác nhân sự",
  },
};

const CHAPTER_STOPS = [
  { id: 0, label: "Mở đầu", p: 0.0 },
  { id: 1, label: "HRP Việt Nam", p: 0.29 },
  { id: 2, label: "Dịch vụ", p: 0.51 },
  { id: 3, label: "Việc làm HRPartner", p: 0.72 },
  { id: 4, label: "Pháp lý và liên hệ", p: 0.94 },
] as const;

const PRELOAD_LAYER_URLS = [
  "/portal-about/workforce-operations.webp",
  "/portal-about/s2-near.webp",
  "/portal-about/s2-wipe.webp",
  "/portal-about/logistics-services.webp",
  "/portal-about/s3-near.webp",
  "/portal-about/s4-door-left.webp",
  "/portal-about/s4-door-right.webp",
  "/portal-about/digital-corridor.webp",
  "/portal-about/s4-mid.webp",
  "/portal-about/finale-dusk.webp",
] as const;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function rangeT(p: number, start: number, end: number): number {
  if (end <= start) return p >= end ? 1 : 0;
  return clamp01((p - start) / (end - start));
}

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
}

function setLayerVis(el: HTMLElement | null, visible: boolean) {
  if (!el) return;
  el.style.visibility = visible ? "visible" : "hidden";
}

export function AboutShowcase() {
  const rootRef = useRef<HTMLElement | null>(null);
  const spacerRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  // Chapter & layer refs for deterministic 60fps scroll/pointer choreography
  const ch1Ref = useRef<HTMLElement | null>(null);
  const ch1SceneRef = useRef<HTMLDivElement | null>(null);
  const ch1SandwichRef = useRef<HTMLDivElement | null>(null);
  const ch1MidRef = useRef<HTMLDivElement | null>(null);
  const ch1NearRef = useRef<HTMLDivElement | null>(null);
  const ch1CopyRef = useRef<HTMLDivElement | null>(null);

  const ch2Ref = useRef<HTMLElement | null>(null);
  const ch2SceneRef = useRef<HTMLDivElement | null>(null);
  const ch2NearRef = useRef<HTMLDivElement | null>(null);
  const ch2CopyRef = useRef<HTMLDivElement | null>(null);

  const wipeWrapRef = useRef<HTMLDivElement | null>(null);
  const wipeImgRef = useRef<HTMLImageElement | null>(null);

  const ch3Ref = useRef<HTMLElement | null>(null);
  const ch3SceneRef = useRef<HTMLDivElement | null>(null);
  const ch3NearRef = useRef<HTMLDivElement | null>(null);
  const ch3CopyRef = useRef<HTMLDivElement | null>(null);

  const doorsWrapRef = useRef<HTMLDivElement | null>(null);
  const doorLeftRef = useRef<HTMLImageElement | null>(null);
  const doorRightRef = useRef<HTMLImageElement | null>(null);

  const ch4Ref = useRef<HTMLElement | null>(null);
  const ch4SceneRef = useRef<HTMLDivElement | null>(null);
  const ch4SandwichRef = useRef<HTMLDivElement | null>(null);
  const ch4MidRef = useRef<HTMLDivElement | null>(null);
  const ch4CopyRef = useRef<HTMLDivElement | null>(null);

  const ch5Ref = useRef<HTMLElement | null>(null);
  const ch5SceneRef = useRef<HTMLDivElement | null>(null);
  const ch5NearRef = useRef<HTMLDivElement | null>(null);
  const ch5CopyRef = useRef<HTMLDivElement | null>(null);

  const [activeChapter, setActiveChapter] = useState<number>(0);
  const [activeService, setActiveService] = useState<HrpServiceId>(
    HRP_SERVICES[0].id,
  );
  const [audienceMode, setAudienceMode] = useState<AudienceMode>("worker");
  const [dossierOpen, setDossierOpen] = useState<boolean>(false);

  const stageModeRef = useRef<"cinema" | "flow">("cinema");
  const chromeRef = useRef<boolean>(false);
  const chapterRef = useRef<number>(0);
  const lockedProgressRef = useRef<number | null>(null);

  const displayBrand = usePortalDisplayBranding();
  const chapterStops = CHAPTER_STOPS.map((stop) => {
    if (stop.id === 1) return { ...stop, label: displayBrand.brandName };
    if (stop.id === 3) return { ...stop, label: displayBrand.portalName };
    return stop;
  });
  const hrpSection = HRP_ABOUT_SECTIONS[0];
  const portalSection = HRP_ABOUT_SECTIONS[1];
  const currentService =
    HRP_SERVICES.find((item) => item.id === activeService) ?? HRP_SERVICES[0];
  const currentDetail = SERVICE_DETAILS[currentService.id];
  const currentAudience = AUDIENCE_CONTENT[audienceMode];

  // Warm-decode offscreen 16:9 layers after Beat 0 mounts so transitions never flash blank
  useEffect(() => {
    if (typeof window === "undefined") return;
    const warm = () => {
      for (const src of PRELOAD_LAYER_URLS) {
        const img = new window.Image();
        img.src = src;
        if (typeof img.decode === "function") {
          img.decode().catch(() => {});
        }
      }
    };
    const timer = window.setTimeout(warm, 350);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const params = new URLSearchParams(window.location.search);
    const pParam = params.get("p");
    const isScreenshot = params.get("screenshot") === "1";
    const isReducedParam = params.get("reducedMotion") === "1";

    if (pParam !== null && pParam.trim() !== "") {
      const parsed = Number(pParam);
      if (Number.isFinite(parsed)) {
        lockedProgressRef.current = clamp01(parsed);
      }
    } else {
      lockedProgressRef.current = null;
    }

    const mediaReduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const coarsePointer =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches;

    const resolveMode = (): "cinema" | "flow" => {
      if (isReducedParam || mediaReduced || window.innerWidth < 900) {
        return "flow";
      }
      return "cinema";
    };

    let currentMode = resolveMode();
    stageModeRef.current = currentMode;
    if (rootRef.current) {
      rootRef.current.setAttribute("data-stage-mode", currentMode);
    }

    if (currentMode === "flow") {
      chromeRef.current = true;
      if (rootRef.current) {
        rootRef.current.setAttribute("data-chrome-visible", "true");
      }
    }

    let rafId = 0;
    let targetPx = 0;
    let targetPy = 0;
    let smoothPx = 0;
    let smoothPy = 0;
    let lastTime = 0;

    const computeScrollP = (): number => {
      if (lockedProgressRef.current !== null) {
        return lockedProgressRef.current;
      }
      const spacer = spacerRef.current;
      if (!spacer) return 0;
      const vh = window.innerHeight || 900;
      const totalScrollable = Math.max(1, spacer.offsetHeight - vh);
      return clamp01(window.scrollY / totalScrollable);
    };

    let targetP = computeScrollP();
    let smoothP = targetP;

    const applyProgress = (
      p: number,
      allowReactSync: boolean,
      pointerX: number,
      pointerY: number,
    ) => {
      if (currentMode === "flow") {
        // Clear any inline cinema transforms when in flow mode
        for (const ref of [
          ch1Ref, ch2Ref, ch3Ref, ch4Ref, ch5Ref,
          ch1SceneRef, ch1SandwichRef, ch1MidRef, ch1NearRef, ch1CopyRef,
          ch2SceneRef, ch2NearRef, ch2CopyRef,
          ch3SceneRef, ch3NearRef, ch3CopyRef,
          ch4SceneRef, ch4SandwichRef, ch4MidRef, ch4CopyRef,
          ch5SceneRef, ch5NearRef, ch5CopyRef,
        ]) {
          if (ref.current) {
            ref.current.style.transform = "";
            ref.current.style.opacity = "";
            ref.current.style.visibility = "";
            ref.current.style.clipPath = "";
            ref.current.style.filter = "";
            ref.current.style.removeProperty("--copy-ty");
          }
        }
        if (wipeWrapRef.current) wipeWrapRef.current.style.visibility = "hidden";
        if (doorsWrapRef.current) doorsWrapRef.current.style.visibility = "hidden";
        return;
      }

      // Header visibility: hidden at p = 0 so cover title lands unobstructed
      const nextChrome = p >= 0.035;
      if (nextChrome !== chromeRef.current) {
        chromeRef.current = nextChrome;
        if (rootRef.current) {
          rootRef.current.setAttribute(
            "data-chrome-visible",
            nextChrome ? "true" : "false",
          );
        }
      }

      const nextChapter =
        p < 0.19 ? 0 : p < 0.40 ? 1 : p < 0.62 ? 2 : p < 0.83 ? 3 : 4;
      if (allowReactSync && nextChapter !== chapterRef.current) {
        chapterRef.current = nextChapter;
        if (rootRef.current) {
          rootRef.current.setAttribute("data-active-chapter", String(nextChapter));
        }
        setActiveChapter(nextChapter);
      } else if (!allowReactSync && rootRef.current) {
        rootRef.current.setAttribute("data-active-chapter", String(nextChapter));
      }

      const pActiveX = isScreenshot || coarsePointer ? 0 : pointerX;
      const pActiveY = isScreenshot || coarsePointer ? 0 : pointerY;

      // -----------------------------------------------------------------------
      // CHAPTER 1 (p: 0.00..0.22): Z-Sandwiched Cover + Forward Boulevard Dolly
      // -----------------------------------------------------------------------
      const ch1Visible = p < 0.225;
      setLayerVis(ch1Ref.current, ch1Visible);
      if (ch1Visible) {
        const rest1 = rangeT(p, 0.0, 0.145);
        const zoom1 = easeInOutQuad(rangeT(p, 0.145, 0.215));
        const outFade1 = 1 - rangeT(p, 0.16, 0.21);

        if (ch1Ref.current) {
          ch1Ref.current.style.opacity = `${outFade1.toFixed(3)}`;
          ch1Ref.current.style.zIndex = "12";
        }
        if (ch1SceneRef.current) {
          const s = 1.02 + rest1 * 0.03 + zoom1 * 0.05;
          const tx = -pActiveX * 4;
          const ty = -pActiveY * 2.5;
          ch1SceneRef.current.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${s.toFixed(3)})`;
        }
        if (ch1SandwichRef.current) {
          const s = 1 + rest1 * 0.03;
          const ty = -rest1 * 14 - zoom1 * 24;
          const op = 1 - rangeT(p, 0.10, 0.165);
          ch1SandwichRef.current.style.transform = `translate3d(${(pActiveX * 3).toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${s.toFixed(3)})`;
          ch1SandwichRef.current.style.opacity = `${op.toFixed(3)}`;
        }
        if (ch1MidRef.current) {
          const s = 1.02 + rest1 * 0.08 + zoom1 * 0.18;
          const tx = pActiveX * 7 - zoom1 * 14;
          const ty = pActiveY * 4 - rest1 * 5 - zoom1 * 12;
          ch1MidRef.current.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${s.toFixed(3)})`;
        }
        if (ch1NearRef.current) {
          const s = 1.02 + rest1 * 0.1 + zoom1 * 0.48;
          const tx = pActiveX * 14;
          const ty = pActiveY * 8 + zoom1 * 18;
          const blur = zoom1 > 0.15 ? Math.min(6, (zoom1 - 0.15) * 7.5) : 0;
          ch1NearRef.current.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${s.toFixed(3)})`;
          ch1NearRef.current.style.filter = blur > 0.2 ? `blur(${blur.toFixed(1)}px)` : "none";
        }
        if (ch1CopyRef.current) {
          const copyOut = 1 - rangeT(p, 0.135, 0.185);
          const ty = -rest1 * 18 - zoom1 * 38;
          ch1CopyRef.current.style.opacity = `${copyOut.toFixed(3)}`;
          ch1CopyRef.current.style.setProperty("--copy-ty", `${ty.toFixed(1)}px`);
          ch1CopyRef.current.style.pointerEvents = copyOut > 0.2 ? "auto" : "none";
        }
      } else if (ch1NearRef.current) {
        ch1NearRef.current.style.filter = "none";
      }

      // -----------------------------------------------------------------------
      // CHAPTER 2 (p: 0.16..0.445): Story + 4 Values + Clean-Room Frame
      // -----------------------------------------------------------------------
      const ch2Visible = p >= 0.155 && p < 0.445;
      setLayerVis(ch2Ref.current, ch2Visible);
      if (ch2Visible) {
        const enter2 = easeOutCubic(rangeT(p, 0.16, 0.22));
        const rest2 = rangeT(p, 0.22, 0.36);
        const exitFade2 = 1 - rangeT(p, 0.43, 0.445);

        if (ch2Ref.current) {
          ch2Ref.current.style.opacity = `${(enter2 * exitFade2).toFixed(3)}`;
          ch2Ref.current.style.zIndex = "10";
        }
        if (ch2SceneRef.current) {
          const s = 1.04 + (1 - enter2) * 0.08 + rest2 * 0.04;
          const tx = -pActiveX * 5 + (rest2 - 0.5) * -22;
          const ty = -pActiveY * 4;
          ch2SceneRef.current.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${s.toFixed(3)})`;
        }
        if (ch2NearRef.current) {
          const nearS = 1.04 + (1 - enter2) * 0.24;
          const tx = pActiveX * 13 + (rest2 - 0.5) * -44;
          const ty = pActiveY * 8;
          ch2NearRef.current.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${nearS.toFixed(3)})`;
        }
        if (ch2CopyRef.current) {
          const copyEnter = easeOutCubic(rangeT(p, 0.18, 0.235));
          const copyExit = 1 - rangeT(p, 0.35, 0.39);
          const ty = (1 - copyEnter) * 26 - rangeT(p, 0.35, 0.4) * 28;
          ch2CopyRef.current.style.opacity = `${(copyEnter * copyExit).toFixed(3)}`;
          ch2CopyRef.current.style.setProperty("--copy-ty", `${ty.toFixed(1)}px`);
          ch2CopyRef.current.style.pointerEvents = copyEnter * copyExit > 0.25 ? "auto" : "none";
        }
      }

      // -----------------------------------------------------------------------
      // TRANSITION 2 -> 3: Solid-Spine Pillar Lateral Wipe (p: 0.36..0.44)
      // -----------------------------------------------------------------------
      const wipeActive = p >= 0.36 && p <= 0.44;
      setLayerVis(wipeWrapRef.current, wipeActive);
      const wipeT = rangeT(p, 0.36, 0.44);
      if (wipeActive && wipeImgRef.current) {
        // Pillar travels from right (+70%) across center to left (-70%), clearing 100%
        const shiftPct = (1 - 2 * wipeT) * 70;
        wipeImgRef.current.style.transform = `translate3d(${shiftPct.toFixed(2)}%, 0, 0) scale(1.04)`;
      }

      // -----------------------------------------------------------------------
      // CHAPTER 3 (p: 0.36..0.622): 5-Service Interactive Stage (masked in wipe)
      // -----------------------------------------------------------------------
      const ch3Visible = p >= 0.36 && p < 0.622;
      setLayerVis(ch3Ref.current, ch3Visible);
      if (ch3Visible) {
        const rest3 = rangeT(p, 0.44, 0.58);
        if (ch3Ref.current) {
          ch3Ref.current.style.zIndex = "20";
          ch3Ref.current.style.opacity = "1";
          if (p <= 0.44) {
            const spineCenterPct = clamp01(0.5 + (1 - 2 * wipeT) * 0.7) * 100;
            ch3Ref.current.style.clipPath = `inset(0 0 0 ${spineCenterPct.toFixed(2)}%)`;
          } else {
            ch3Ref.current.style.clipPath = "none";
          }
        }
        if (ch3SceneRef.current) {
          const s = 1.04 + rest3 * 0.05;
          const tx = -pActiveX * 5 + (rest3 - 0.5) * -18;
          const ty = -pActiveY * 4;
          ch3SceneRef.current.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${s.toFixed(3)})`;
        }
        if (ch3NearRef.current) {
          const tx = pActiveX * 13 + (rest3 - 0.5) * -40;
          const ty = pActiveY * 9;
          ch3NearRef.current.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(1.05)`;
        }
        if (ch3CopyRef.current) {
          const copyEnter = easeOutCubic(rangeT(p, 0.415, 0.465));
          const copyExit = 1 - rangeT(p, 0.575, 0.605);
          ch3CopyRef.current.style.opacity = `${(copyEnter * copyExit).toFixed(3)}`;
          ch3CopyRef.current.style.pointerEvents = copyEnter * copyExit > 0.25 ? "auto" : "none";
        }
      }

      // -----------------------------------------------------------------------
      // TRANSITION 3 -> 4: Symmetrical Parting Industrial Doors (p: 0.58..0.66)
      // -----------------------------------------------------------------------
      const doorsActive = p >= 0.58 && p <= 0.66;
      setLayerVis(doorsWrapRef.current, doorsActive);
      if (doorsActive && doorLeftRef.current && doorRightRef.current) {
        let gapPct = 0;
        if (p < 0.62) {
          const closeT = easeInOutQuad(rangeT(p, 0.58, 0.62));
          gapPct = (1 - closeT) * 104;
        } else {
          const openT = easeInOutQuad(rangeT(p, 0.62, 0.66));
          gapPct = openT * 104;
        }
        doorLeftRef.current.style.transform = `translate3d(${(-gapPct).toFixed(2)}%, 0, 0)`;
        doorRightRef.current.style.transform = `translate3d(${gapPct.toFixed(2)}%, 0, 0)`;
      }

      // -----------------------------------------------------------------------
      // CHAPTER 4 (p: 0.62..0.865): Z-Sandwiched HRPARTNER + Rack-Focus (0.79..0.86)
      // -----------------------------------------------------------------------
      const ch4Visible = p >= 0.62 && p < 0.865;
      setLayerVis(ch4Ref.current, ch4Visible);
      if (ch4Visible) {
        const rest4 = rangeT(p, 0.66, 0.79);
        const rack4 = rangeT(p, 0.79, 0.86);
        const exitFade4 = 1 - easeInOutQuad(rangeT(p, 0.80, 0.86));

        if (ch4Ref.current) {
          ch4Ref.current.style.zIndex = "26";
          ch4Ref.current.style.opacity = `${exitFade4.toFixed(3)}`;
        }
        if (ch4SceneRef.current) {
          const s = 1.03 + rest4 * 0.05 + rack4 * 0.04;
          const tx = -pActiveX * 4;
          const ty = -pActiveY * 4 - rest4 * 10;
          const blur = rack4 > 0.02 ? rack4 * 9 : 0;
          ch4SceneRef.current.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${s.toFixed(3)})`;
          ch4SceneRef.current.style.filter = blur > 0.2 ? `blur(${blur.toFixed(1)}px)` : "none";
        }
        if (ch4SandwichRef.current) {
          const ty = -rest4 * 18;
          const op = 1 - rangeT(p, 0.78, 0.83);
          ch4SandwichRef.current.style.transform = `translate3d(${(pActiveX * 3.5).toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
          ch4SandwichRef.current.style.opacity = `${op.toFixed(3)}`;
        }
        if (ch4MidRef.current) {
          const s = 1.02 + rest4 * 0.06 + rack4 * 0.05;
          const tx = pActiveX * 8;
          const ty = pActiveY * 4 - rest4 * 5;
          const blur = rack4 > 0.02 ? rack4 * 6 : 0;
          ch4MidRef.current.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${s.toFixed(3)})`;
          ch4MidRef.current.style.filter = blur > 0.2 ? `blur(${blur.toFixed(1)}px)` : "none";
        }
        if (ch4CopyRef.current) {
          const copyEnter = easeOutCubic(rangeT(p, 0.64, 0.685));
          const copyExit = 1 - rangeT(p, 0.785, 0.835);
          ch4CopyRef.current.style.opacity = `${(copyEnter * copyExit).toFixed(3)}`;
          ch4CopyRef.current.style.pointerEvents = copyEnter * copyExit > 0.25 ? "auto" : "none";
        }
      } else {
        if (ch4SceneRef.current) ch4SceneRef.current.style.filter = "none";
        if (ch4MidRef.current) ch4MidRef.current.style.filter = "none";
      }

      // -----------------------------------------------------------------------
      // CHAPTER 5 (p: 0.79..1.00): Golden-Dusk Finale + Dialog + Footer
      // -----------------------------------------------------------------------
      const ch5Visible = p >= 0.79;
      setLayerVis(ch5Ref.current, ch5Visible);
      if (ch5Visible) {
        const enter5 = easeInOutQuad(rangeT(p, 0.79, 0.86));
        const rest5 = rangeT(p, 0.86, 1.0);
        if (ch5Ref.current) {
          ch5Ref.current.style.zIndex = "28";
          ch5Ref.current.style.opacity = `${enter5.toFixed(3)}`;
        }
        if (ch5SceneRef.current) {
          const s = 1.05 - enter5 * 0.02 + rest5 * 0.03;
          const tx = -pActiveX * 4.5;
          const ty = (1 - enter5) * 26 - pActiveY * 4;
          ch5SceneRef.current.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${s.toFixed(3)})`;
        }
        if (ch5NearRef.current) {
          const tx = pActiveX * 13;
          const ty = pActiveY * 9 + (1 - enter5) * 44;
          ch5NearRef.current.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(-1.05, 1.05)`;
        }
        if (ch5CopyRef.current) {
          const copyEnter = easeOutCubic(rangeT(p, 0.825, 0.875));
          const ty = (1 - copyEnter) * 24;
          ch5CopyRef.current.style.opacity = `${copyEnter.toFixed(3)}`;
          ch5CopyRef.current.style.setProperty("--copy-ty", `${ty.toFixed(1)}px`);
          ch5CopyRef.current.style.pointerEvents = copyEnter > 0.25 ? "auto" : "none";
        }
      }
    };

    const scheduleRender = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(render);
    };

    const render = (now: number) => {
      rafId = 0;
      const snap =
        lockedProgressRef.current !== null ||
        isScreenshot ||
        currentMode === "flow";

      if (snap) {
        smoothP = targetP;
        smoothPx = 0;
        smoothPy = 0;
        lastTime = now;
        applyProgress(smoothP, true, 0, 0);
        return;
      }

      const dt = lastTime > 0 ? Math.min(0.05, Math.max(0.004, (now - lastTime) / 1000)) : 1 / 60;
      lastTime = now;
      const factor = Math.min(0.18, Math.max(0.04, 1 - Math.exp(-dt * 6.5)));

      smoothP += (targetP - smoothP) * factor;
      smoothPx += (targetPx - smoothPx) * factor;
      smoothPy += (targetPy - smoothPy) * factor;

      const settled =
        Math.abs(targetP - smoothP) <= 0.0002 &&
        Math.abs(targetPx - smoothPx) <= 0.002 &&
        Math.abs(targetPy - smoothPy) <= 0.002;

      if (settled) {
        smoothP = targetP;
        smoothPx = targetPx;
        smoothPy = targetPy;
      }

      applyProgress(smoothP, true, smoothPx, smoothPy);

      if (!settled) {
        scheduleRender();
      } else {
        lastTime = 0;
      }
    };

    const onScroll = () => {
      targetP = computeScrollP();
      scheduleRender();
    };

    const onResize = () => {
      const next = resolveMode();
      if (next !== currentMode) {
        currentMode = next;
        stageModeRef.current = next;
        if (rootRef.current) {
          rootRef.current.setAttribute("data-stage-mode", next);
          if (next === "flow") {
            chromeRef.current = true;
            rootRef.current.setAttribute("data-chrome-visible", "true");
          }
        }
      }
      targetP = computeScrollP();
      scheduleRender();
    };

    const onPointerMove = (event: PointerEvent) => {
      if (isScreenshot || coarsePointer || currentMode === "flow") return;
      const vw = window.innerWidth || 1440;
      const vh = window.innerHeight || 900;
      targetPx = (event.clientX / vw - 0.5) * 2;
      targetPy = (event.clientY / vh - 0.5) * 2;
      scheduleRender();
    };

    // Apply synchronously to DOM on mount (no React setState in effect body) + schedule rail sync
    applyProgress(smoothP, false, 0, 0);
    scheduleRender();

    if (isScreenshot) {
      const waitImages = Array.from(document.querySelectorAll("img"))
        .filter((img) => {
          const style = window.getComputedStyle(img);
          return style.visibility !== "hidden" && style.display !== "none";
        })
        .map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise<void>((resolve) => {
                const done = () => resolve();
                img.addEventListener("load", done, { once: true });
                img.addEventListener("error", done, { once: true });
                window.setTimeout(done, 4000);
              }),
        );
      Promise.all([
        Promise.all(waitImages),
        document.fonts?.ready ?? Promise.resolve(),
      ]).then(() => {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            document.body.id = "screenshot-ready";
          });
        });
      });
    }

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    if (!isScreenshot && !coarsePointer) {
      window.addEventListener("pointermove", onPointerMove, { passive: true });
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointerMove);
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (dossierOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [dossierOpen]);

  const jumpToChapter = (targetP: number) => {
    if (stageModeRef.current === "cinema" && spacerRef.current) {
      const vh = window.innerHeight || 900;
      const totalScrollable = Math.max(1, spacerRef.current.offsetHeight - vh);
      window.scrollTo({
        top: Math.round(targetP * totalScrollable),
        behavior: "smooth",
      });
    } else {
      const targetId =
        targetP < 0.15
          ? "about-ch-1"
          : targetP < 0.4
            ? "about-ch-2"
            : targetP < 0.62
              ? "about-ch-3"
              : targetP < 0.82
                ? "about-ch-4"
                : "about-ch-5";
      document
        .getElementById(targetId)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const handleServiceKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault();
      setActiveService(HRP_SERVICES[(index + 1) % HRP_SERVICES.length].id);
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      setActiveService(
        HRP_SERVICES[(index - 1 + HRP_SERVICES.length) % HRP_SERVICES.length].id,
      );
    }
  };

  return (
    <main
      ref={rootRef}
      className="portal-about-cinema"
      data-stage-mode="cinema"
      data-chrome-visible="false"
      data-active-chapter={activeChapter}
    >
      {/* Scroll track spacer (desktop cinema mode) */}
      <div
        ref={spacerRef}
        className="portal-about-scroll-spacer"
        aria-hidden="true"
      />

      {/* Stage container: fixed 16:9 overscan canvas on desktop, vertical stack on mobile/reducedMotion */}
      <div className="portal-about-stage-viewport">
        <div className="portal-about-stage-169">
          {/* ==============================================================
              CHAPTER 1: Z-Sandwiched Opening Cover (3 Real Planes + Copy)
              ============================================================== */}
          <section
            ref={ch1Ref}
            id="about-ch-1"
            className="portal-about-chapter portal-about-ch1"
            aria-labelledby="portal-about-hero-title"
          >
            <div className="portal-about-planes" aria-hidden="true">
              <div ref={ch1SceneRef} className="portal-about-plane portal-about-z-scene">
                <img
                  src="/portal-about/hero-campus.webp"
                  alt="Khu công nghiệp hiện đại tại miền Bắc trong ánh sáng buổi sáng"
                  width={1920}
                  height={1080}
                  loading="eager"
                  decoding="sync"
                />
              </div>

              <div className="portal-about-clearing portal-about-clearing-ch1" />

              {/* Monumental Z-Sandwiched Display Wordmark behind s1-mid roofline/palms */}
              <div
                ref={ch1SandwichRef}
                className="portal-about-sandwich portal-about-sandwich-cover"
              >
                <span className="portal-about-sandwich-word">
                  {displayBrand.brandName.toUpperCase()}
                </span>
              </div>

              <div ref={ch1MidRef} className="portal-about-plane portal-about-z-mid">
                <img
                  src="/portal-about/s1-mid.webp"
                  alt=""
                  width={1920}
                  height={1080}
                  loading="eager"
                  decoding="sync"
                />
              </div>

              <div ref={ch1NearRef} className="portal-about-plane portal-about-z-near">
                <img
                  src="/portal-about/s1-near.webp"
                  alt=""
                  width={1600}
                  height={900}
                  loading="eager"
                  decoding="sync"
                />
              </div>
            </div>

            <div
              ref={ch1CopyRef}
              className="portal-about-copy-layer portal-about-copy-ch1"
            >
              <div className="portal-about-copy-block portal-about-copy-light">
                <Link
                  prefetch={false}
                  href="/viec-lam"
                  className="portal-about-brand-lockup"
                  aria-label={`${displayBrand.brandName} — Trang việc làm`}
                >
                  <img
                    src="/brand/hrpartner-logo.png"
                    alt={displayBrand.brandName}
                    width={150}
                    height={116}
                    className="portal-about-brand-logo"
                    loading="eager"
                    decoding="sync"
                  />
                  <span className="portal-about-brand-divider" aria-hidden="true" />
                  <span className="portal-about-brand-caption">
                    <strong>{displayBrand.brandName.toUpperCase()}</strong>
                    <span>{displayBrand.isCustom ? displayBrand.portalName : "HRPartner.vn"}</span>
                  </span>
                </Link>
                <h1 id="portal-about-hero-title">
                  {displayBrand.brandName}
                  <br />
                  Kết nối doanh nghiệp và người lao động
                </h1>
                <p className="portal-about-lead">
                  Cung ứng, tuyển dụng, đào tạo và quản lý nhân sự cho doanh
                  nghiệp tại khu vực phía Bắc.
                </p>
                <div className="portal-about-cta-row">
                  <Link
                    prefetch={false}
                    href="/viec-lam"
                    className="portal-about-cta-primary"
                  >
                    Xem việc đang tuyển
                  </Link>
                </div>
              </div>
            </div>
          </section>

          {/* ==============================================================
              CHAPTER 2: Editorial Story + 4 Values + Clean-Room Observation Frame
              ============================================================== */}
          <section
            ref={ch2Ref}
            id="about-ch-2"
            className="portal-about-chapter portal-about-ch2"
            aria-labelledby={`about-heading-${hrpSection.id}`}
          >
            <div className="portal-about-planes" aria-hidden="true">
              <div ref={ch2SceneRef} className="portal-about-plane portal-about-z-scene">
                <img
                  src="/portal-about/workforce-operations.webp"
                  alt="Kỹ thuật viên và công nhân kiểm tra linh kiện điện tử tại dây chuyền sáng sạch"
                  width={1600}
                  height={900}
                  loading="lazy"
                />
              </div>
              <div className="portal-about-clearing portal-about-clearing-ch2" />
              <div ref={ch2NearRef} className="portal-about-plane portal-about-z-near">
                <img
                  src="/portal-about/s2-near.webp"
                  alt=""
                  width={1600}
                  height={900}
                  loading="lazy"
                />
              </div>
            </div>

            <div
              ref={ch2CopyRef}
              className="portal-about-copy-layer portal-about-copy-ch2"
            >
              <div className="portal-about-copy-block portal-about-copy-right-panel">
                <h2 id={`about-heading-${hrpSection.id}`}>
                  {hrpSection.title}
                </h2>
                <div className="portal-about-prose">
                  {hrpSection.paragraphs.map((paragraph, index) => (
                    <p key={index}>{paragraph}</p>
                  ))}
                </div>
                <dl className="portal-about-values-grid">
                  {CORE_VALUES.map((item) => (
                    <div key={item.name}>
                      <dt>{item.name}</dt>
                      <dd>{item.detail}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>
          </section>

          {/* ==============================================================
              TRANSITION 2 -> 3: Solid-Spine Architectural Column Lateral Wipe
              ============================================================== */}
          <div
            ref={wipeWrapRef}
            className="portal-about-transition-layer portal-about-wipe-wrap"
            aria-hidden="true"
          >
            <img
              ref={wipeImgRef}
              src="/portal-about/s2-wipe.webp"
              alt=""
              width={1600}
              height={900}
              loading="lazy"
            />
          </div>

          {/* ==============================================================
              CHAPTER 3: Warehouse Logistics + Interactive 5-Service Stage
              ============================================================== */}
          <section
            ref={ch3Ref}
            id="about-ch-3"
            className="portal-about-chapter portal-about-ch3"
            aria-labelledby="hrp-services-heading"
          >
            <div className="portal-about-planes" aria-hidden="true">
              <div ref={ch3SceneRef} className="portal-about-plane portal-about-z-scene">
                <img
                  src="/portal-about/logistics-services.webp"
                  alt="Trung tâm kho vận và khu vực đóng gói hàng hóa công nghiệp phía Bắc"
                  width={1600}
                  height={900}
                  loading="lazy"
                />
              </div>
              <div className="portal-about-clearing portal-about-clearing-ch3" />
              <div ref={ch3NearRef} className="portal-about-plane portal-about-z-near">
                <img
                  src="/portal-about/s3-near.webp"
                  alt=""
                  width={1600}
                  height={900}
                  loading="lazy"
                />
              </div>
            </div>

            <div
              ref={ch3CopyRef}
              className="portal-about-copy-layer portal-about-copy-ch3"
            >
              <div className="portal-about-services-shell">
                <h2 id="hrp-services-heading">Danh mục dịch vụ</h2>

                <div className="portal-about-services-layout">
                  <div
                    className="portal-about-service-tabs"
                    role="tablist"
                    aria-label={`Danh mục dịch vụ của ${displayBrand.brandName}`}
                  >
                    {HRP_SERVICES.map((service, index) => {
                      const Icon = SERVICE_ICONS[service.id];
                      const isSelected = service.id === currentService.id;
                      return (
                        <button
                          key={service.id}
                          type="button"
                          role="tab"
                          id={`service-tab-${service.id}`}
                          aria-selected={isSelected}
                          aria-controls={`service-panel-${service.id}`}
                          tabIndex={isSelected ? 0 : -1}
                          className={
                            isSelected
                              ? "portal-about-service-tab is-active"
                              : "portal-about-service-tab"
                          }
                          onClick={() => setActiveService(service.id)}
                          onKeyDown={(event) =>
                            handleServiceKeyDown(event, index)
                          }
                        >
                          <span
                            className="portal-about-service-icon"
                            aria-hidden="true"
                          >
                            <Icon size={17} />
                          </span>
                          <span className="portal-about-service-label">
                            {service.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div
                    id={`service-panel-${currentService.id}`}
                    role="tabpanel"
                    aria-labelledby={`service-tab-${currentService.id}`}
                    className="portal-about-service-brief"
                  >
                    <h3>{currentService.label}</h3>
                    <p>{currentDetail.summary}</p>
                    <p className="portal-about-service-detail">
                      {currentDetail.deliverables}
                    </p>
                    <p className="portal-about-service-scope">
                      {currentDetail.scopeNote}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* ==============================================================
              TRANSITION 3 -> 4: Symmetrical Parting Steel Industrial Doors
              ============================================================== */}
          <div
            ref={doorsWrapRef}
            className="portal-about-transition-layer portal-about-doors-wrap"
            aria-hidden="true"
          >
            <img
              ref={doorLeftRef}
              src="/portal-about/s4-door-left.webp"
              alt=""
              width={1600}
              height={900}
              loading="lazy"
              className="portal-about-door portal-about-door-left"
            />
            <img
              ref={doorRightRef}
              src="/portal-about/s4-door-right.webp"
              alt=""
              width={1600}
              height={900}
              loading="lazy"
              className="portal-about-door portal-about-door-right"
            />
          </div>

          {/* ==============================================================
              CHAPTER 4: Twilight Corridor + Z-Sandwiched HRPARTNER + Toggle
              ============================================================== */}
          <section
            ref={ch4Ref}
            id="about-ch-4"
            className="portal-about-chapter portal-about-ch4"
            aria-labelledby={`about-heading-${portalSection.id}`}
          >
            <div className="portal-about-planes" aria-hidden="true">
              <div ref={ch4SceneRef} className="portal-about-plane portal-about-z-scene">
                <img
                  src="/portal-about/digital-corridor.webp"
                  alt="Hành lang khu công nghiệp hiện đại vào giờ xanh với ánh đèn ấm"
                  width={1600}
                  height={900}
                  loading="lazy"
                />
              </div>

              <div className="portal-about-clearing portal-about-clearing-ch4" />

              {/* Z-Sandwiched Chapter Display Wordmark behind s4-mid rooftops */}
              <div
                ref={ch4SandwichRef}
                className="portal-about-sandwich portal-about-sandwich-bridge"
              >
                <span className="portal-about-sandwich-word">
                  {displayBrand.isCustom ? displayBrand.portalName.toUpperCase() : "HRPARTNER"}
                </span>
              </div>

              <div ref={ch4MidRef} className="portal-about-plane portal-about-z-mid">
                <img
                  src="/portal-about/s4-mid.webp"
                  alt=""
                  width={1600}
                  height={900}
                  loading="lazy"
                />
              </div>
            </div>

            <div
              ref={ch4CopyRef}
              className="portal-about-copy-layer portal-about-copy-ch4"
            >
              <div className="portal-about-bridge-grid">
                <div className="portal-about-copy-block portal-about-copy-dark">
                  <h2 id={`about-heading-${portalSection.id}`}>
                    {portalSection.title}
                  </h2>
                  <div className="portal-about-prose portal-about-prose-dark">
                    {portalSection.paragraphs.map((paragraph, index) => (
                      <p key={index}>{paragraph}</p>
                    ))}
                  </div>
                </div>

                <div className="portal-about-bridge-panel">
                  <div
                    className="portal-about-segmented"
                    role="tablist"
                    aria-label="Chọn góc nhìn nền tảng"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={audienceMode === "worker"}
                      className={
                        audienceMode === "worker"
                          ? "portal-about-segment is-active"
                          : "portal-about-segment"
                      }
                      onClick={() => setAudienceMode("worker")}
                    >
                      Người lao động
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={audienceMode === "enterprise"}
                      className={
                        audienceMode === "enterprise"
                          ? "portal-about-segment is-active"
                          : "portal-about-segment"
                      }
                      onClick={() => setAudienceMode("enterprise")}
                    >
                      Doanh nghiệp
                    </button>
                  </div>

                  <div className="portal-about-bridge-card" role="tabpanel">
                    <h3>{currentAudience.headline}</h3>
                    <ul>
                      {currentAudience.points.map((point, index) => (
                        <li key={index}>{point}</li>
                      ))}
                    </ul>
                    <div className="portal-about-cta-row">
                      <Link
                        prefetch={false}
                        href={currentAudience.ctaHref}
                        className="portal-about-cta-light"
                      >
                        {currentAudience.ctaLabel}
                      </Link>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* ==============================================================
              CHAPTER 5: Golden-Dusk HQ Finale + Legal Dossier + Footer
              ============================================================== */}
          <section
            ref={ch5Ref}
            id="about-ch-5"
            className="portal-about-chapter portal-about-ch5"
            aria-labelledby="portal-about-finale-heading"
          >
            <div className="portal-about-planes" aria-hidden="true">
              <div ref={ch5SceneRef} className="portal-about-plane portal-about-z-scene">
                <img
                  src="/portal-about/finale-dusk.webp"
                  alt="Trụ sở khu công nghiệp hiện đại trong ánh hoàng hôn ấm áp"
                  width={1600}
                  height={900}
                  loading="lazy"
                />
              </div>
              <div className="portal-about-clearing portal-about-clearing-ch5" />
              <div ref={ch5NearRef} className="portal-about-plane portal-about-z-near">
                <img
                  src="/portal-about/s1-near.webp"
                  alt=""
                  width={1600}
                  height={900}
                  loading="lazy"
                />
              </div>
            </div>

            <div
              ref={ch5CopyRef}
              className="portal-about-copy-layer portal-about-copy-ch5"
            >
              <div className="portal-about-finale-shell">
                <div className="portal-about-finale-panel">
                  <img
                    src="/brand/hrpartner-logo.png"
                    alt={displayBrand.brandName}
                    width={120}
                    height={93}
                    className="portal-about-finale-logo"
                    loading="lazy"
                  />
                  <h2 id="portal-about-finale-heading">
                    {displayBrand.legalName}
                  </h2>
                  <p className="portal-about-finale-sub">
                    {HRP_COMPANY_PROFILE.englishName}
                  </p>
                  <p className="portal-about-finale-address">
                    {HRP_COMPANY_PROFILE.address}
                  </p>
                  <p className="portal-about-finale-meta">
                    MST: {HRP_COMPANY_PROFILE.taxCode}
                  </p>

                  {displayBrand.hotlines.length > 0 ? (
                    <div className="portal-about-hotlines">
                      {displayBrand.hotlines.map((hotline) =>
                        hotline.href ? (
                          <a
                            key={hotline.href}
                            href={hotline.href}
                            className="portal-about-hotline-link"
                          >
                            <Phone size={16} aria-hidden="true" />
                            <span>{hotline.display}</span>
                          </a>
                        ) : (
                          <span key={hotline.display} className="portal-about-hotline-link">
                            <Phone size={16} aria-hidden="true" />
                            <span>{hotline.display}</span>
                          </span>
                        ),
                      )}
                    </div>
                  ) : null}

                  <div className="portal-about-cta-row">
                    <Link
                      prefetch={false}
                      href="/viec-lam"
                      className="portal-about-cta-primary"
                    >
                      Xem việc đang tuyển
                    </Link>
                    <Link
                      prefetch={false}
                      href="/lien-he"
                      className="portal-about-cta-secondary"
                    >
                      Liên hệ tuyển dụng
                    </Link>
                  </div>

                  <button
                    type="button"
                    className="portal-about-dossier-trigger"
                    onClick={() => setDossierOpen(true)}
                  >
                    Xem hồ sơ pháp lý và kênh liên hệ
                  </button>
                </div>

                <div className="portal-about-footer-wrap">
                  <PortalInfoFooter />
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* Minimal side chapter indicator rail (desktop cinema mode only) */}
        <nav
          className="portal-about-rail"
          aria-label={`Các chương giới thiệu ${displayBrand.brandName}`}
        >
          {chapterStops.map((stop) => {
            const isCurrent = activeChapter === stop.id;
            return (
              <button
                key={stop.id}
                type="button"
                aria-label={stop.label}
                aria-current={isCurrent ? "step" : undefined}
                title={stop.label}
                className={
                  isCurrent
                    ? "portal-about-rail-dot is-active"
                    : "portal-about-rail-dot"
                }
                onClick={() => jumpToChapter(stop.p)}
              />
            );
          })}
        </nav>
      </div>

      {/* Native <dialog> Legal & Contact Dossier */}
      <dialog
        ref={dialogRef}
        className="portal-about-dialog"
        aria-labelledby="portal-about-dialog-title"
        onClose={() => setDossierOpen(false)}
        onClick={(event) => {
          if (event.target === dialogRef.current) {
            setDossierOpen(false);
          }
        }}
      >
        <div className="portal-about-dialog-body">
          <div className="portal-about-dialog-head">
            <div className="portal-about-dialog-brand">
              <img
                src="/brand/hrpartner-logo.png"
                alt={displayBrand.brandName}
                width={96}
                height={74}
                className="portal-about-dialog-logo"
                loading="lazy"
              />
              <h2 id="portal-about-dialog-title">
                {displayBrand.legalName}
              </h2>
            </div>
            <button
              type="button"
              className="portal-about-dialog-close"
              aria-label="Đóng hồ sơ pháp lý"
              onClick={() => setDossierOpen(false)}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <p className="portal-about-dialog-subtitle">
            {HRP_COMPANY_PROFILE.englishName}
          </p>

          <dl className="portal-about-dialog-list">
            <div>
              <dt>Mã số thuế</dt>
              <dd className="portal-about-tabular">
                {HRP_COMPANY_PROFILE.taxCode}
              </dd>
            </div>
            <div>
              <dt>Trụ sở</dt>
              <dd>{HRP_COMPANY_PROFILE.address}</dd>
            </div>
            {displayBrand.hotlines.length > 0 ? (
              <div>
                <dt>Hotline</dt>
                <dd className="portal-about-dialog-links portal-about-tabular">
                  {displayBrand.hotlines.map((hotline) =>
                    hotline.href ? (
                      <a key={hotline.href} href={hotline.href}>
                        {hotline.display}
                      </a>
                    ) : (
                      <span key={hotline.display}>{hotline.display}</span>
                    ),
                  )}
                </dd>
              </div>
            ) : null}
            <div>
              <dt>Email</dt>
              <dd>
                <a href={`mailto:${HRP_COMPANY_PROFILE.email}`}>
                  <Mail size={14} aria-hidden="true" />
                  <span>{HRP_COMPANY_PROFILE.email}</span>
                </a>
              </dd>
            </div>
            <div>
              <dt>Website</dt>
              <dd>
                <a
                  href={HRP_COMPANY_PROFILE.website}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Globe size={14} aria-hidden="true" />
                  <span>{HRP_COMPANY_PROFILE.website}</span>
                </a>
              </dd>
            </div>
            <div>
              <dt>Bản đồ</dt>
              <dd>
                <a
                  href={HRP_COMPANY_PROFILE.mapExternalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <MapPin size={14} aria-hidden="true" />
                  <span>Mở vị trí văn phòng trên Google Maps</span>
                  <ExternalLink size={13} aria-hidden="true" />
                </a>
              </dd>
            </div>
          </dl>
        </div>
      </dialog>
    </main>
  );
}
