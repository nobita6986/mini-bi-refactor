import type { SpatialHierarchy } from "./spatial-adapter";

export type Anchor = {
  type: "kcn" | "company";
  key: string;
  id: string;
  kcnCode: string;
  industrial_park_code: string;
  companyKey: string | null;
  company_key: string | null;
  x: number;
  y: number;
  visible: boolean;
  distance: number;
  hovered?: boolean;
  selected?: boolean;
  level?: number;
};

export type SpatialTransitionState = {
  isTransitioning: boolean;
  level: number;
  activeProvinceCode: string | null;
  activeKcnCode: string | null;
  activeCompanyKey: string | null;
  activeSide: string;
};

export type TileUrlTemplates = {
  street?: string;
  satellite?: string;
};

export class BiSpatial3DEngine {
  constructor(options: {
    canvas: HTMLCanvasElement;
    skinId: string;
    mapStyle?: "street" | "satellite";
    tileOrigin: string | null;
    tileUrlTemplates?: TileUrlTemplates | null;
    onSelectKcn: (key: string) => void;
    onSelectCompany: (key: string) => void;
    onScreenAnchorsUpdate: (anchors: Anchor[]) => void;
    onHoverNode: (
      node: {
        type: string;
        key?: string;
        companyKey?: string;
        kcnCode?: string;
      } | null,
    ) => void;
    onCompassUpdate?: (deg: number) => void;
    onTransitionStateChange?: (state: SpatialTransitionState) => void;
  });
  renderPaused: boolean;
  setHierarchyData(
    data: SpatialHierarchy,
    options?: { preserveView?: boolean },
  ): void;
  setSkinTheme(id: string, skinTokens?: Record<string, unknown>): string;
  flyToLevel1(
    options?: string | { provinceCode?: string | null; immediate?: boolean },
  ): void;
  flyToLevel2(code: string, options?: { immediate?: boolean }): boolean;
  flyToLevel3(
    company: string,
    side?: string,
    options?: { immediate?: boolean },
  ): boolean;
  highlightNode(
    node: { type: "company" | "kcn"; key: string } | null,
  ): void;
  setDayNightMode(night: boolean): boolean;
  setMapStyle(style: string): string;
  setViewMode(mode: string): void;
  orbitCompanySide(side: string): boolean;
  resize(): void;
  dispose(): void;
}
