"use client";
/* eslint-disable @next/next/no-img-element -- public jobs host blocks /_next/image in host.ts; /portal-about/*.webp are pre-optimized static WebP assets */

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
import { PortalInfoFooter } from "@/components/portal/hrp-info-sections";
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

type ServiceShowcaseDetail = {
  image: string;
  imageAlt: string;
  summary: string;
  deliverables: string;
};

const SERVICE_SHOWCASE: Record<HrpServiceId, ServiceShowcaseDetail> = {
  staffing: {
    image: "/portal-about/hero-campus.webp",
    imageAlt:
      "Khuôn viên nhà máy hiện đại tại khu công nghiệp phía Bắc nơi HRP Việt Nam điều phối nhân lực",
    summary:
      "Cung ứng kịp thời đội ngũ lao động thời vụ ngắn hạn và dài hạn, đáp ứng linh hoạt kế hoạch sản xuất tăng ca hoặc mở rộng chuyền của nhà máy.",
    deliverables:
      "Tuyển chọn theo tiêu chuẩn từng xưởng, quản lý chấm công và đồng hành xuyên suốt ca làm việc.",
  },
  electronics: {
    image: "/portal-about/workforce-operations.webp",
    imageAlt:
      "Kỹ thuật viên và công nhân kiểm tra, phân loại linh kiện điện tử trên dây chuyền sáng sạch",
    summary:
      "Tổ chức đội ngũ gia công, kiểm tra ngoại quan và phân loại linh kiện điện tử theo quy trình kiểm soát chất lượng chặt chẽ.",
    deliverables:
      "Đáp ứng yêu cầu môi trường phòng sạch, tuân thủ quy tắc an toàn tĩnh điện và tiến độ giao hàng.",
  },
  placement: {
    image: "/portal-about/workforce-operations.webp",
    imageAlt:
      "Người lao động làm việc ổn định trong môi trường sản xuất công nghệ cao phía Bắc",
    summary:
      "Kết nối trực tiếp người tìm việc với vị trí phù hợp về thu nhập, ca kíp và địa điểm tại các khu công nghiệp trọng điểm phía Bắc.",
    deliverables:
      "Tư vấn rõ ràng điều kiện tuyển dụng, hồ sơ cần chuẩn bị và lịch phỏng vấn trước khi nhận việc.",
  },
  loading: {
    image: "/portal-about/logistics-services.webp",
    imageAlt:
      "Trung tâm kho vận và khu vực bốc xếp hàng hóa công nghiệp ngăn nắp với ánh sáng tự nhiên",
    summary:
      "Thực hiện bốc xếp hàng hóa tại kho bãi, xưởng sản xuất và khu vực xuất nhập hàng với quy trình phối hợp an toàn, đúng tiến độ.",
    deliverables:
      "Sắp xếp đội nhóm theo khung giờ xuất nhập, bảo đảm nguyên vẹn kiện hàng và kỷ luật kho vận.",
  },
  packaging: {
    image: "/portal-about/logistics-services.webp",
    imageAlt:
      "Khu vực đóng gói hàng hóa xuất khẩu và kiểm đếm pallet tại nhà xưởng phía Bắc",
    summary:
      "Đóng gói, dán nhãn, phân kiện và hoàn thiện thành phẩm theo quy cách xuất xưởng hoặc yêu cầu riêng của từng doanh nghiệp đối tác.",
    deliverables:
      "Bố trí nhân lực theo lô hàng, kiểm đếm chính xác và bàn giao gọn gàng theo từng ca sản xuất.",
  },
};

const CORE_VALUES = [
  {
    name: "Tận tâm",
    detail: "Theo sát từ khâu tìm kiếm, sàng lọc đến khi người lao động ổn định công việc tại nhà máy.",
  },
  {
    name: "Đạo đức",
    detail: "Thông tin tuyển dụng rõ ràng về mức lương, phụ cấp, ca làm việc và quyền lợi trước khi nhận việc.",
  },
  {
    name: "Tôn trọng",
    detail: "Lắng nghe nhu cầu của người lao động và đồng hành lâu dài cùng đội ngũ quản lý tại doanh nghiệp.",
  },
  {
    name: "Tuân thủ",
    detail: "Tuân thủ pháp luật lao động, quy định an toàn tại nhà máy, công trường và kho bãi.",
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
      "Xem trước mức thu nhập dự kiến, phụ cấp, ca kíp và hồ sơ yêu cầu ngay trên từng tin tuyển dụng.",
      "Gửi thông tin ứng tuyển trực tuyến thuận tiện để được bộ phận tuyển dụng liên hệ sắp xếp lịch phỏng vấn.",
    ],
    ctaHref: "/viec-lam",
    ctaLabel: "Xem việc đang tuyển",
  },
  enterprise: {
    headline: "Công bố nhu cầu nhân lực và điều phối tuyển chọn đồng bộ",
    points: [
      "Tiếp cận nguồn ứng viên tại nhiều tỉnh thành miền Bắc thông qua mạng lưới cộng tác viên và kênh số hóa.",
      "Phối hợp chặt chẽ cùng HRP trong khâu sàng lọc, phỏng vấn và ổn định nhân sự tại nhà máy, kho bãi.",
    ],
    ctaHref: "/lien-he",
    ctaLabel: "Liên hệ hợp tác nhân sự",
  },
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function AboutShowcase() {
  const rootRef = useRef<HTMLElement | null>(null);
  const heroRef = useRef<HTMLElement | null>(null);
  const storyRef = useRef<HTMLElement | null>(null);
  const bridgeRef = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const [activeService, setActiveService] = useState<HrpServiceId>(
    HRP_SERVICES[0].id,
  );
  const [audienceMode, setAudienceMode] = useState<AudienceMode>("worker");
  const [dossierOpen, setDossierOpen] = useState(false);

  const hrpSection = HRP_ABOUT_SECTIONS[0];
  const portalSection = HRP_ABOUT_SECTIONS[1];
  const currentService =
    HRP_SERVICES.find((item) => item.id === activeService) ?? HRP_SERVICES[0];
  const currentDetail = SERVICE_SHOWCASE[currentService.id];
  const currentAudience = AUDIENCE_CONTENT[audienceMode];

  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof window === "undefined") return;

    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const coarsePointer =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches;

    if (reduceMotion) {
      root.style.setProperty("--about-hero-shift", "0px");
      root.style.setProperty("--about-mid-shift", "0px");
      root.style.setProperty("--about-near-shift", "0px");
      root.style.setProperty("--about-story-shift", "0px");
      root.style.setProperty("--about-bridge-shift", "0px");
      root.style.setProperty("--about-px", "0px");
      root.style.setProperty("--about-py", "0px");
      return;
    }

    let rafId = 0;
    let pointerX = 0;
    let pointerY = 0;

    const updateTransforms = () => {
      rafId = 0;
      const vh = window.innerHeight || 900;

      if (heroRef.current) {
        const rect = heroRef.current.getBoundingClientRect();
        const heroProgress = clamp01(
          -rect.top / Math.max(rect.height, 1),
        );
        root.style.setProperty(
          "--about-hero-shift",
          `${(heroProgress * 36).toFixed(1)}px`,
        );
        root.style.setProperty(
          "--about-mid-shift",
          `${(heroProgress * -22).toFixed(1)}px`,
        );
        root.style.setProperty(
          "--about-near-shift",
          `${(heroProgress * -44).toFixed(1)}px`,
        );
      }

      if (storyRef.current) {
        const rect = storyRef.current.getBoundingClientRect();
        const progress = clamp01(
          (vh - rect.top) / Math.max(vh + rect.height, 1),
        );
        root.style.setProperty(
          "--about-story-shift",
          `${((progress - 0.5) * -28).toFixed(1)}px`,
        );
      }

      if (bridgeRef.current) {
        const rect = bridgeRef.current.getBoundingClientRect();
        const progress = clamp01(
          (vh - rect.top) / Math.max(vh + rect.height, 1),
        );
        root.style.setProperty(
          "--about-bridge-shift",
          `${((progress - 0.5) * -32).toFixed(1)}px`,
        );
      }

      if (!coarsePointer) {
        root.style.setProperty(
          "--about-px",
          `${(pointerX * 14).toFixed(1)}px`,
        );
        root.style.setProperty(
          "--about-py",
          `${(pointerY * 10).toFixed(1)}px`,
        );
      }
    };

    const scheduleUpdate = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(updateTransforms);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (coarsePointer) return;
      const vw = window.innerWidth || 1440;
      const vh = window.innerHeight || 900;
      pointerX = (event.clientX / vw - 0.5) * 2;
      pointerY = (event.clientY / vh - 0.5) * 2;
      scheduleUpdate();
    };

    scheduleUpdate();
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate, { passive: true });
    if (!coarsePointer) {
      window.addEventListener("pointermove", onPointerMove, { passive: true });
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      window.removeEventListener("pointermove", onPointerMove);
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (dossierOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [dossierOpen]);

  const handleServiceKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault();
      const next = HRP_SERVICES[(index + 1) % HRP_SERVICES.length];
      setActiveService(next.id);
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      const prev =
        HRP_SERVICES[(index - 1 + HRP_SERVICES.length) % HRP_SERVICES.length];
      setActiveService(prev.id);
    }
  };

  return (
    <main ref={rootRef} className="portal-about-main">
      {/* Band 1: Full-Bleed Multi-Plane 2.5D Opening Hero */}
      <section
        ref={heroRef}
        className="portal-about-hero"
        aria-labelledby="portal-about-hero-title"
      >
        <div className="portal-about-hero-stage" aria-hidden="true">
          <div className="portal-about-layer portal-about-layer-scene">
            <img
              src="/portal-about/hero-campus.webp"
              alt="Khu công nghiệp hiện đại tại miền Bắc trong ánh sáng buổi sáng"
              width={1920}
              height={1080}
              loading="eager"
              decoding="sync"
            />
          </div>
          <div className="portal-about-hero-clearing" />
          <div className="portal-about-layer portal-about-layer-mid">
            <span className="portal-about-depth-frame" />
          </div>
          <div className="portal-about-layer portal-about-layer-near">
            <span className="portal-about-depth-silhouette" />
          </div>
        </div>

        <div className="portal-about-container portal-about-hero-inner">
          <div className="portal-about-hero-copy">
            <h1 id="portal-about-hero-title">
              HRP Việt Nam — Kết nối doanh nghiệp và người lao động
            </h1>
            <p className="portal-about-hero-lead">
              Cung ứng, tuyển dụng, đào tạo và quản lý nhân sự cho doanh nghiệp
              tại khu vực phía Bắc.
            </p>
            <div className="portal-about-hero-cta-row">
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

      {/* Band 2: Asymmetric Editorial Story + Core Values */}
      <section
        ref={storyRef}
        className="portal-about-section portal-about-story"
        aria-labelledby={`about-heading-${hrpSection.id}`}
      >
        <div className="portal-about-container">
          <div className="portal-about-story-grid">
            <div className="portal-about-story-copy">
              <h2 id={`about-heading-${hrpSection.id}`}>{hrpSection.title}</h2>
              <div className="portal-about-prose">
                {hrpSection.paragraphs.map((paragraph, index) => (
                  <p key={index}>{paragraph}</p>
                ))}
              </div>
            </div>

            <figure className="portal-about-story-figure">
              <div className="portal-about-parallax-frame">
                <img
                  src="/portal-about/workforce-operations.webp"
                  alt="Kỹ thuật viên và công nhân làm việc tại dây chuyền sản xuất linh kiện điện tử miền Bắc"
                  width={1600}
                  height={900}
                  loading="lazy"
                />
              </div>
            </figure>
          </div>

          <dl className="portal-about-values-strip">
            {CORE_VALUES.map((item) => (
              <div key={item.name} className="portal-about-value-cell">
                <dt>{item.name}</dt>
                <dd>{item.detail}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* Band 3: Interactive 5-Service Capabilities Stage */}
      <section
        className="portal-about-section portal-about-capabilities"
        aria-labelledby="hrp-services-heading"
      >
        <div className="portal-about-container">
          <h2 id="hrp-services-heading">Danh mục dịch vụ</h2>

          <div className="portal-about-capabilities-grid">
            <div
              className="portal-about-service-tabs"
              role="tablist"
              aria-label="Danh mục dịch vụ của HRP Việt Nam"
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
                    onKeyDown={(event) => handleServiceKeyDown(event, index)}
                  >
                    <span
                      className="portal-about-service-icon"
                      aria-hidden="true"
                    >
                      <Icon size={18} />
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
              className="portal-about-service-stage"
            >
              <div className="portal-about-service-photo">
                <img
                  src={currentDetail.image}
                  alt={currentDetail.imageAlt}
                  width={1600}
                  height={900}
                  loading="lazy"
                />
              </div>
              <div className="portal-about-service-caption">
                <h3>{currentService.label}</h3>
                <p>{currentDetail.summary}</p>
                <p className="portal-about-service-meta">
                  {currentDetail.deliverables}
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Band 4: Deep-Surface Digital Bridge (Việc làm HRPartner) */}
      <section
        ref={bridgeRef}
        className="portal-about-section portal-about-bridge"
        aria-labelledby={`about-heading-${portalSection.id}`}
      >
        <div className="portal-about-bridge-backdrop" aria-hidden="true">
          <img
            src="/portal-about/digital-corridor.webp"
            alt=""
            width={1600}
            height={900}
            loading="lazy"
          />
          <div className="portal-about-bridge-scrim" />
        </div>

        <div className="portal-about-container portal-about-bridge-inner">
          <div className="portal-about-bridge-copy">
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
              <div className="portal-about-bridge-actions">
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
      </section>

      {/* Band 5: Closing Finale + Legal Dossier Trigger + PortalInfoFooter */}
      <section
        className="portal-about-section portal-about-finale"
        aria-labelledby="portal-about-finale-heading"
      >
        <div className="portal-about-container">
          <div className="portal-about-finale-grid">
            <div>
              <h2 id="portal-about-finale-heading">
                {HRP_COMPANY_PROFILE.legalName}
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
            </div>

            <div className="portal-about-finale-side">
              <div className="portal-about-hotlines">
                {HRP_COMPANY_PROFILE.hotlines.map((hotline) => (
                  <a
                    key={hotline.tel}
                    href={`tel:${hotline.tel}`}
                    className="portal-about-hotline-link"
                  >
                    <Phone size={16} aria-hidden="true" />
                    <span>{hotline.display}</span>
                  </a>
                ))}
              </div>

              <div className="portal-about-finale-actions">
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
          </div>

          <div className="portal-about-footer-wrap">
            <PortalInfoFooter />
          </div>
        </div>
      </section>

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
            <h2 id="portal-about-dialog-title">
              {HRP_COMPANY_PROFILE.legalName}
            </h2>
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
            <div>
              <dt>Hotline</dt>
              <dd className="portal-about-dialog-links portal-about-tabular">
                {HRP_COMPANY_PROFILE.hotlines.map((hotline) => (
                  <a key={hotline.tel} href={`tel:${hotline.tel}`}>
                    {hotline.display}
                  </a>
                ))}
              </dd>
            </div>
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
