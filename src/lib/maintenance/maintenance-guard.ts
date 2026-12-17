import { hasPairedFullAdminAuthority } from "../admin/effective-access-page-guard.ts";
import type { DirectEntryActor } from "../auth/direct-entry-v2.ts";
import type { AuthHostScope } from "../auth/auth-session-core.ts";
import { DEFAULT_BI_BRAND_NAME } from "../appearance/contract.ts";
import { JOB_PORTAL_NAME } from "../portal/brand.ts";
import type { PortalHostRole } from "../portal/host.ts";
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  type MaintenanceScope,
  type OrgMaintenanceState,
} from "./contract.ts";

export const MAINTENANCE_RETRY_AFTER_SECONDS = "300";

const BI_MAINTENANCE_API_PREFIXES = [
  "/api/admin",
  "/api/reporting",
  "/api/direct-entry",
  "/api/attendance",
  "/api/leave",
  "/api/recruitment-posts",
  "/api/salary-advance",
  "/api/vendor-finance",
  "/api/work-reports",
  "/api/worker-attendance",
  "/api/workforce",
  "/api/bulletins",
  "/api/crm",
  "/api/home",
  "/api/hrp-profiles",
  "/api/projects",
] as const;

const BI_MAINTENANCE_PAGE_PREFIXES = [
  "/dashboard",
  "/profile",
  "/direct-entry",
  "/finance",
  "/attendance",
  "/leave",
  "/recruitment",
  "/recruitment-posts",
  "/crm",
  "/work-reports",
  "/salary-advances",
  "/bulletins",
  "/workforce",
  "/pipeline-check",
  "/projects",
  "/admin",
] as const;

const PORTAL_MAINTENANCE_PREFIXES = [
  "/portal",
  "/worker",
  "/partner",
  "/activate",
  "/api/public",
  "/api/worker",
  "/api/partner",
  "/api/auth/activate-partner",
] as const;

function normalizePathname(pathname: string): string {
  if (!pathname) return "/";
  const trimmed = pathname.trim();
  if (!trimmed) return "/";
  if (trimmed.length > 1 && trimmed.endsWith("/")) {
    return trimmed.slice(0, -1);
  }
  return trimmed;
}

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Routes exempted from proxy-level maintenance blocking:
 * - Static & branding assets (`/_next/**`, `/favicon.ico`, `/brand/**`, `/skins/**`, `/api/branding/assets/**`)
 * - Cron, webhooks & logout (`/api/cron/**`, `/api/webhooks/**`, `/api/auth/logout`)
 * - Maintenance admin recovery path (`/admin/settings/maintenance`, `/api/admin/settings/maintenance`)
 * - Scoped auth handlers that enforce maintenance rules internally (`/api/auth/login`, `/api/auth/session`, `/api/auth/change-password`, and BI `/login`)
 */
export function isMaintenanceExemptPath(
  pathname: string,
  hostRole: PortalHostRole,
): boolean {
  const path = normalizePathname(pathname);

  if (
    path.startsWith("/_next/") ||
    path === "/favicon.ico" ||
    matchesPrefix(path, "/brand") ||
    matchesPrefix(path, "/skins") ||
    matchesPrefix(path, "/api/branding/assets") ||
    matchesPrefix(path, "/api/cron") ||
    matchesPrefix(path, "/api/webhooks") ||
    path === "/api/auth/logout" ||
    path === "/admin/settings/maintenance" ||
    path === "/api/admin/settings/maintenance" ||
    path === "/api/auth/login" ||
    path === "/api/auth/session" ||
    path === "/api/auth/change-password"
  ) {
    return true;
  }

  if (hostRole === "bi" && path === "/login") {
    return true;
  }

  return false;
}

export function resolveMaintenanceScopeForPath(
  pathname: string,
  hostRole: PortalHostRole,
): MaintenanceScope | null {
  const path = normalizePathname(pathname);

  if (isMaintenanceExemptPath(path, hostRole)) {
    return null;
  }

  if (hostRole === "public-jobs") {
    return "portal";
  }

  if (hostRole === "legacy-redirect" || hostRole === "deny") {
    return null;
  }

  if (PORTAL_MAINTENANCE_PREFIXES.some((prefix) => matchesPrefix(path, prefix))) {
    return "portal";
  }

  if (path === "/") {
    return "bi";
  }

  if (BI_MAINTENANCE_API_PREFIXES.some((prefix) => matchesPrefix(path, prefix))) {
    return "bi";
  }

  if (BI_MAINTENANCE_PAGE_PREFIXES.some((prefix) => matchesPrefix(path, prefix))) {
    return "bi";
  }

  return null;
}

export function createMaintenanceApiResponse(
  scope: MaintenanceScope,
  rawMessage: string | null | undefined,
): Response {
  const message =
    typeof rawMessage === "string" && rawMessage.trim().length > 0
      ? rawMessage.trim()
      : DEFAULT_MAINTENANCE_MESSAGE;
  return Response.json(
    {
      ok: false,
      code: "MAINTENANCE_MODE",
      error: "MAINTENANCE_MODE",
      scope,
      message,
    },
    {
      status: 503,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": MAINTENANCE_RETRY_AFTER_SECONDS,
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

export function renderMaintenanceHtmlPage(input: {
  scope: MaintenanceScope;
  message: string;
  portalTitle?: string;
}): string {
  const portalTitle =
    input.portalTitle?.trim() ||
    (input.scope === "bi" ? `${DEFAULT_BI_BRAND_NAME} BI` : JOB_PORTAL_NAME);
  const message =
    input.message.trim().length > 0
      ? input.message.trim()
      : DEFAULT_MAINTENANCE_MESSAGE;
  const escapedTitle = escapeHtml(portalTitle);
  const escapedMessage = escapeHtml(message);
  const badgeLabel =
    input.scope === "bi" ? "Bảo trì hệ thống nội bộ" : "Bảo trì cổng dịch vụ";

  const adminLoginLink =
    input.scope === "bi"
      ? `<a class="admin-link" href="/login?next=/admin/settings/maintenance">Đăng nhập Quản trị</a>`
      : "";

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Bảo trì hệ thống — ${escapedTitle}</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      background: radial-gradient(circle at top, #eef4ff 0%, #f8fafc 55%, #f1f5f9 100%);
      color: #0f172a;
    }
    .card {
      width: 100%;
      max-width: 520px;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 20px;
      padding: 32px 24px;
      box-shadow: 0 18px 45px rgba(15, 23, 42, 0.08);
      text-align: center;
    }
    .badge {
      display: inline-block;
      padding: 6px 12px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.02em;
      background: #fef3c7;
      color: #92400e;
      border: 1px solid #fde68a;
      margin-bottom: 16px;
    }
    .portal-title {
      margin: 0 0 8px;
      font-size: 14px;
      font-weight: 600;
      color: #475569;
    }
    h1 {
      margin: 0 0 14px;
      font-size: 24px;
      line-height: 1.3;
      color: #0f172a;
    }
    .message {
      margin: 0 auto 24px;
      padding: 16px;
      border-radius: 12px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      color: #334155;
      font-size: 15px;
      line-height: 1.6;
      white-space: pre-line;
      word-break: break-word;
    }
    .actions {
      display: flex;
      flex-direction: column;
      gap: 12px;
      align-items: center;
    }
    .reload-btn {
      appearance: none;
      border: 0;
      border-radius: 10px;
      background: #1d4ed8;
      color: #ffffff;
      font-size: 15px;
      font-weight: 600;
      padding: 12px 24px;
      min-height: 44px;
      min-width: 160px;
      cursor: pointer;
    }
    .reload-btn:hover { background: #1e40af; }
    .admin-link {
      display: inline-block;
      margin-top: 4px;
      font-size: 13px;
      font-weight: 500;
      color: #64748b;
      text-decoration: none;
    }
    .admin-link:hover {
      color: #1d4ed8;
      text-decoration: underline;
    }
  </style>
</head>
<body>
  <main class="card" role="main">
    <span class="badge">${escapeHtml(badgeLabel)}</span>
    <p class="portal-title">${escapedTitle}</p>
    <h1>Hệ thống đang bảo trì</h1>
    <p class="message">${escapedMessage}</p>
    <div class="actions">
      <button type="button" class="reload-btn" onclick="window.location.reload()">Tải lại</button>
      ${adminLoginLink}
    </div>
  </main>
</body>
</html>`;
}

export function createMaintenanceHtmlResponse(
  scope: MaintenanceScope,
  rawMessage: string | null | undefined,
  options?: { portalTitle?: string },
): Response {
  const message =
    typeof rawMessage === "string" && rawMessage.trim().length > 0
      ? rawMessage.trim()
      : DEFAULT_MAINTENANCE_MESSAGE;
  const html = renderMaintenanceHtmlPage({
    scope,
    message,
    portalTitle: options?.portalTitle,
  });
  return new Response(html, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Retry-After": MAINTENANCE_RETRY_AFTER_SECONDS,
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

export function evaluateProxyMaintenance(input: {
  pathname: string;
  hostRole: PortalHostRole;
  maintenance: OrgMaintenanceState;
  portalTitle?: string;
}): Response | null {
  const scope = resolveMaintenanceScopeForPath(input.pathname, input.hostRole);
  if (!scope) {
    return null;
  }

  const enabled =
    scope === "bi"
      ? input.maintenance.biEnabled
      : input.maintenance.portalEnabled;
  if (!enabled) {
    return null;
  }

  const message =
    scope === "bi"
      ? input.maintenance.biMessage
      : input.maintenance.portalMessage;

  const normalized = normalizePathname(input.pathname);
  if (normalized.startsWith("/api/")) {
    return createMaintenanceApiResponse(scope, message);
  }
  return createMaintenanceHtmlResponse(scope, message, {
    portalTitle: input.portalTitle,
  });
}

export function evaluateAuthActorMaintenance(input: {
  actor: DirectEntryActor | null | undefined;
  hostScope: AuthHostScope;
  maintenance: OrgMaintenanceState;
}): Response | null {
  const { actor, hostScope, maintenance } = input;
  const isPortalActor = Boolean(
    actor?.worker_account || actor?.partner_account,
  );

  if (hostScope === "public-jobs" || isPortalActor) {
    if (maintenance.portalEnabled) {
      return createMaintenanceApiResponse("portal", maintenance.portalMessage);
    }
    return null;
  }

  if (hostScope === "bi" && maintenance.biEnabled) {
    if (!hasPairedFullAdminAuthority(actor)) {
      return createMaintenanceApiResponse("bi", maintenance.biMessage);
    }
  }

  return null;
}
