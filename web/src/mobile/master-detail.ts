import { useMediaQuery } from "usehooks-ts";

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

export function useWideMasterDetail(platform: string): boolean {
  return masterDetailEnabled(platform, useMediaQuery(MASTER_DETAIL_QUERY));
}
