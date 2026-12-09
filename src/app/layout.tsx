import type { Metadata } from "next";
import { headers } from "next/headers";
import { Be_Vietnam_Pro, Geist_Mono } from "next/font/google";
import { NuqsAdapter } from "nuqs/adapters/next/app";

import { BiAppearancePreviewProvider } from "@/components/appearance/bi-appearance-preview";
import { NotifyProvider } from "@/components/ui/notify-provider";
import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
import { isPublicJobHost } from "@/lib/portal/host";
import { ThemeProvider } from "@/lib/theme/theme-provider";
import {
  buildThemeInitScript,
  isPortalPathname,
  type CustomThemeDef,
} from "@/lib/theme/theme-registry";
import "./globals.css";
import "./hrpartner-glass.css";

const geistSans = Be_Vietnam_Pro({
  variable: "--font-geist-sans",
  subsets: ["latin", "vietnamese"],
  weight: ["400", "500", "600", "700", "800"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

async function resolveRootRequestScope(): Promise<{
  isBiHost: boolean;
  isPortalRoute: boolean;
}> {
  try {
    const headerStore = await headers();
    const host = headerStore.get("host");
    const requestPath =
      headerStore.get("x-hrp-request-path") ??
      headerStore.get("x-pathname") ??
      headerStore.get("x-invoke-path") ??
      headerStore.get("next-url");
    return {
      isBiHost: !isPublicJobHost(host, process.env.PUBLIC_JOBS_PREVIEW_HOST),
      isPortalRoute: isPortalPathname(requestPath),
    };
  } catch {
    return { isBiHost: false, isPortalRoute: false };
  }
}

export async function generateMetadata(): Promise<Metadata> {
  const { isBiHost, isPortalRoute } = await resolveRootRequestScope();
  if (isBiHost && !isPortalRoute) {
    const appearance = await getPublicOrgAppearance().catch(() => null);
    const appTitle = appearance?.branding.appTitle ?? "Hệ thống báo cáo HRP";
    return {
      title: {
        default: appTitle,
        template: `%s — ${appTitle}`,
      },
      description: "Sales Performance & Reporting System V1",
      icons: { icon: appearance?.branding.faviconUrl ?? "/favicon.ico" },
    };
  }

  return {
    title: "Hệ thống báo cáo HRP",
    description: "Sales Performance & Reporting System V1",
    icons: { icon: "/favicon.ico" },
  };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const { isBiHost } = await resolveRootRequestScope();
  const appearance = isBiHost
    ? await getPublicOrgAppearance().catch(() => null)
    : null;
  const customThemes: CustomThemeDef[] =
    isBiHost && appearance?.skins
      ? appearance.skins
          .filter((skin) => skin.enabled)
          .map((skin) => ({
            id: skin.skinId,
            name: skin.name,
            light: skin.tokens.light,
            dark: skin.tokens.dark,
            supportedLayouts: skin.supportedLayouts,
            isCustom: true as const,
            backgroundUrl: skin.backgroundUrl,
          }))
      : [];
  const activeLayoutId = isBiHost ? appearance?.theme.layoutId : undefined;
  const themeInitScript = buildThemeInitScript({
    policy: appearance?.theme,
    isBiHost,
    customThemes,
    activeLayoutId,
  });

  return (
    <html
      lang="vi"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <script
          id="theme-init"
          dangerouslySetInnerHTML={{ __html: themeInitScript }}
        />
      </head>
      <body className="min-h-full flex flex-col bg-background text-foreground">
        <BiAppearancePreviewProvider>
          <ThemeProvider
            initialPolicy={appearance?.theme}
            isBiHost={isBiHost}
            customThemes={customThemes}
            activeLayoutId={activeLayoutId}
          >
            <NotifyProvider>
              <NuqsAdapter>{children}</NuqsAdapter>
            </NotifyProvider>
          </ThemeProvider>
        </BiAppearancePreviewProvider>
      </body>
    </html>
  );
}
