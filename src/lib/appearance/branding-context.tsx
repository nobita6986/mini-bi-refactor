"use client";

import { createContext, useContext, type ReactNode } from "react";

import {
  DEFAULT_ORG_BRANDING_IDENTITY,
  type OrgBrandingIdentity,
} from "./contract";

const OrgBrandingContext = createContext<OrgBrandingIdentity | null>(null);

export function OrgBrandingProvider({
  value,
  children,
}: {
  value: OrgBrandingIdentity;
  children: ReactNode;
}) {
  return (
    <OrgBrandingContext.Provider value={value}>
      {children}
    </OrgBrandingContext.Provider>
  );
}

export function useOrgBranding(): OrgBrandingIdentity {
  return useContext(OrgBrandingContext) ?? DEFAULT_ORG_BRANDING_IDENTITY;
}

export function useOptionalOrgBranding(): OrgBrandingIdentity | null {
  return useContext(OrgBrandingContext);
}
