import { useEffect, useState } from "react";

export type WorkspaceViewportSize = "compact" | "tablet" | "desktop";

export function useWorkspaceViewport(inMiniApp: boolean) {
  const [viewportSize, setViewportSize] = useState<WorkspaceViewportSize>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "tablet";
    if (window.matchMedia("(min-width: 1024px)").matches) return "desktop";
    return window.matchMedia("(max-width: 767px)").matches ? "compact" : "tablet";
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const compact = window.matchMedia("(max-width: 767px)");
    const desktop = window.matchMedia("(min-width: 1024px)");
    const updateViewport = () => setViewportSize(desktop.matches ? "desktop" : compact.matches ? "compact" : "tablet");
    updateViewport();
    compact.addEventListener("change", updateViewport);
    desktop.addEventListener("change", updateViewport);
    return () => {
      compact.removeEventListener("change", updateViewport);
      desktop.removeEventListener("change", updateViewport);
    };
  }, []);

  return {
    viewportSize,
    useBottomNav: inMiniApp || viewportSize === "compact",
    platform: inMiniApp || viewportSize === "compact" ? "mobile" as const
      : /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2 ? "mac" as const : "desktop" as const,
  };
}
