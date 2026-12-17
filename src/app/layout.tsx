import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { Be_Vietnam_Pro, Geist_Mono } from "next/font/google";
import { NuqsAdapter } from "nuqs/adapters/next/app";

import { BiAppearancePreviewProvider } from "@/components/appearance/bi-appearance-preview";
import { BiBrandingPreviewBoundary } from "@/components/appearance/bi-branding-preview-boundary";
import { NotifyProvider } from "@/components/ui/notify-provider";
import { OrgBrandingProvider } from "@/lib/appearance/branding-context";
import {
  DEFAULT_BI_APP_TITLE,
  resolveBrandingIdentity,
} from "@/lib/appearance/contract";
import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
import { resolveServerUserAppearancePreferences } from "@/lib/appearance/server-user-preferences";
import { isPublicJobHost } from "@/lib/portal/host";
import { ThemeProvider } from "@/lib/theme/theme-provider";
import {
  BI_COLOR_MODE_COOKIE,
  BI_LAYOUT_PREF_COOKIE,
  BI_PREF_SCOPE_COOKIE,
  BI_THEME_PREF_COOKIE,
  DEFAULT_THEME_POLICY,
  buildThemeInitScript,
  isPortalPathname,
  parseColorModePrefCookie,
  parseLayoutPrefCookie,
  resolveEffectiveLayoutId,
  resolveEffectiveThemeId,
  type ColorModePreference,
  type CustomThemeDef,
  type LayoutPreference,
  type ThemeLayoutId,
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
    const appTitle = appearance?.branding.appTitle ?? DEFAULT_BI_APP_TITLE;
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
    title: DEFAULT_BI_APP_TITLE,
    description: "Sales Performance & Reporting System V1",
    icons: { icon: "/favicon.ico" },
  };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const { isBiHost, isPortalRoute } = await resolveRootRequestScope();
  const [appearance, serverUserPrefs] = isBiHost
    ? await Promise.all([
        getPublicOrgAppearance().catch(() => null),
        !isPortalRoute
          ? resolveServerUserAppearancePreferences().catch(() => ({
              accountScopeKey: null,
              preferences: null,
            }))
          : Promise.resolve({ accountScopeKey: null, preferences: null }),
      ])
    : [null, { accountScopeKey: null, preferences: null }];

  const accountScopeKey: string | null =
    isBiHost && !isPortalRoute ? serverUserPrefs.accountScopeKey : null;
  const dbPreferences =
    accountScopeKey !== null ? serverUserPrefs.preferences : null;

  let initialLayoutPreference: LayoutPreference = "system";
  let initialColorModePreference: ColorModePreference = "system";
  let rawPersonalThemeId: string | null = null;
  let initialHiddenThemeIds: readonly string[] | undefined = undefined;

  if (accountScopeKey !== null) {
    if (dbPreferences !== null) {
      initialLayoutPreference = dbPreferences.layoutPreference;
      initialColorModePreference = dbPreferences.colorModePreference;
      rawPersonalThemeId = dbPreferences.themeId;
      initialHiddenThemeIds = dbPreferences.hiddenThemeIds;
    } else {
      // Fallback to cookies ONLY when DB is temporarily unreachable AND cookie scope matches this account.
      try {
        const cookieStore = await cookies();
        if (cookieStore.get(BI_PREF_SCOPE_COOKIE)?.value === accountScopeKey) {
          initialLayoutPreference = parseLayoutPrefCookie(
            cookieStore.get(BI_LAYOUT_PREF_COOKIE)?.value,
          );
          initialColorModePreference = parseColorModePrefCookie(
            cookieStore.get(BI_COLOR_MODE_COOKIE)?.value,
          );
          rawPersonalThemeId = cookieStore.get(BI_THEME_PREF_COOKIE)?.value ?? null;
        }
      } catch {
        // static prerender or unavailable cookie store
      }
    }
  }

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

  const enforceOrgPolicy = isBiHost && !isPortalRoute;
  const activeLayoutId: ThemeLayoutId | undefined = isBiHost
    ? resolveEffectiveLayoutId(
        initialLayoutPreference,
        appearance?.theme ?? DEFAULT_THEME_POLICY,
        enforceOrgPolicy,
      )
    : undefined;
  const ssrThemeId = resolveEffectiveThemeId(
    rawPersonalThemeId,
    appearance?.theme,
    {
      enforceOrgPolicy,
      customThemes,
      activeLayoutId,
    },
  );
  const initialThemeId = rawPersonalThemeId;
  const ssrColorMode =
    initialColorModePreference === "system" ? undefined : initialColorModePreference;
  const colorSchemeMeta = ssrColorMode ?? "light dark";
  const brandingIdentity = resolveBrandingIdentity(appearance?.branding);

  const themeInitScript = buildThemeInitScript({
    policy: appearance?.theme,
    isBiHost,
    customThemes,
    activeLayoutId,
    accountScopeKey: isBiHost ? accountScopeKey : undefined,
    serverPreferences: dbPreferences,
  });

  return (
    <html
      lang="vi"
      suppressHydrationWarning
      data-theme={ssrThemeId}
      data-color-mode={ssrColorMode}
      style={ssrColorMode ? { colorScheme: ssrColorMode } : undefined}
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <meta name="color-scheme" content={colorSchemeMeta} />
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
            initialLayoutPreference={initialLayoutPreference}
            initialColorModePreference={initialColorModePreference}
            initialThemeId={initialThemeId}
            initialHiddenThemeIds={initialHiddenThemeIds}
            accountScopeKey={isBiHost ? accountScopeKey : undefined}
          >
            <OrgBrandingProvider value={brandingIdentity}>
              <BiBrandingPreviewBoundary>
                <NotifyProvider>
                  <NuqsAdapter>{children}</NuqsAdapter>
                </NotifyProvider>
              </BiBrandingPreviewBoundary>
            </OrgBrandingProvider>
          </ThemeProvider>
        </BiAppearancePreviewProvider>
      </body>
    </html>
  );
}
