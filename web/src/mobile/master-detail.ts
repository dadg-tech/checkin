import { useEffect, useState } from "react";

export const MASTER_DETAIL_QUERY = "(min-width: 1024px)";

export function masterDetailEnabled(platform: string, matches: boolean): boolean {
  return platform !== "mobile" && matches;
}

export function shouldCloseDetailOnEscape(key: string, blocked: boolean): boolean {
  return key === "Escape" && !blocked;
}

export function hasOpenDialog(doc: Document | undefined): boolean {
  return Boolean(doc?.querySelector('[role="dialog"], [aria-modal="true"], dialog[open]'));
}

function mediaMatches(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(MASTER_DETAIL_QUERY).matches;
}

export function useWideMasterDetail(platform: string): boolean {
  const [wide, setWide] = useState(mediaMatches);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(MASTER_DETAIL_QUERY);
    const update = () => setWide(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return masterDetailEnabled(platform, wide);
}
