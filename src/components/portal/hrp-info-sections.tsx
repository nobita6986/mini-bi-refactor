import {
  Briefcase,
  Cpu,
  Package,
  PackageOpen,
  Users,
  type LucideIcon,
} from "lucide-react";
import {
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

export function HrpServicesSection() {
  return (
    <section className="portal-info-card" aria-labelledby="hrp-services-heading">
      <h2 id="hrp-services-heading">Danh mục dịch vụ</h2>
      <ul className="portal-services-grid">
        {HRP_SERVICES.map((service) => {
          const Icon = SERVICE_ICONS[service.id];
          return (
            <li key={service.id} className="portal-service-item">
              <span className="portal-service-icon" aria-hidden="true">
                <Icon size={18} />
              </span>
              <span>{service.label}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function PortalInfoFooter() {
  const year = new Date().getFullYear();
  return (
    <footer className="portal-info-footer">
      <p>
        &copy; {year} {HRP_COMPANY_PROFILE.brandName}. {HRP_COMPANY_PROFILE.tagline}
      </p>
    </footer>
  );
}
