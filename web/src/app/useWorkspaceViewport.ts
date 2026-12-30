import { useMediaQuery } from "usehooks-ts";

export type WorkspaceViewportSize = "compact" | "tablet" | "desktop";

export function useWorkspaceViewport(inMiniApp: boolean) {
  const compact = useMediaQuery("(max-width: 767px)");
  const desktop = useMediaQuery("(min-width: 1024px)");
  const viewportSize: WorkspaceViewportSize = desktop ? "desktop" : compact ? "compact" : "tablet";

  return {
    viewportSize,
    useBottomNav: inMiniApp || viewportSize === "compact",
    platform: inMiniApp || viewportSize === "compact" ? "mobile" as const
      : /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2 ? "mac" as const : "desktop" as const,
  };
}
