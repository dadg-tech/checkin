import type { TabId } from "../lib/tab-memory.ts";
import type { MobilePage, Setting, ToolsPage } from "./context.ts";

export interface MobileRoute {
  page: MobilePage;
  setting?: Setting;
  tools?: ToolsPage;
  vehicleFirst?: boolean;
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
  if (route.tools) return route.tools;
  switch (route.page) {
    case "expenses": case "journal": return route.page;
    case "service": return "maintenance";
    default: return "overview";
  }
}

export function scrollKey(route: MobileRoute): string {
  return route.tools ? "tools-" + route.tools : route.page;
}

export function routeForPage(page: MobilePage, current: MobileRoute): MobileRoute {
  if (page === current.page && !current.tools) return current;
  const nested = page === "profile" || page === "road" || page === "market" || page === "journal";
  return nested ? { page, previous: current } : { page };
}
