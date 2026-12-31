import type { TabId } from "../lib/tab-memory.ts";
import type { ServiceZone } from "@shared/types";
import type { MobilePage, Setting } from "./context.ts";

export type WorkspaceDetail =
  | { kind: "vehicle"; view: "overview" | "xray" | "diagram"; zone: ServiceZone | null }
  | { kind: "history" };

export interface MobileRoute {
  page: MobilePage;
  setting?: Setting;
  detail?: WorkspaceDetail;
  returnFocus?: string;
  previous?: MobileRoute;
}

export function mobilePage(tab: TabId): MobilePage {
  switch (tab) {
    case "car": case "overview": return "garage";
    case "maintenance": return "service";
    default: return tab;
  }
}

export function workspaceTab(route: MobileRoute): TabId {
  switch (route.page) {
    case "expenses": case "journal": return route.page;
    case "service": return "maintenance";
    default: return "overview";
  }
}

export function scrollKey(route: MobileRoute): string {
  return route.detail?.kind ?? route.page;
}

export function routeForPage(page: MobilePage, current: MobileRoute): MobileRoute {
  if (page === current.page && !current.detail) return current;
  const nested = page === "profile" || page === "road" || page === "market" || page === "journal";
  return nested ? { page, previous: current } : { page };
}

export function legacyToolsPage(value: string | null): MobilePage | undefined {
  switch (value) {
    case "overview": case "maintenance": case "expenses": case "journal": return mobilePage(value);
  }
}
