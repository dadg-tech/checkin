import type { ServiceZone } from "@shared/types";
import type { ReactNode } from "react";
import { navigateToApp, openExternalUrl } from "../lib/host-bridge.ts";
import { useSessionQuery } from "../lib/queries.ts";
import { buildAutodocPartUrl, buildPartsAppHref, parseShopUrl, type PartsTab } from "../lib/shop-links.ts";

export function ShopLink({ href, children }: { href?: string; children: ReactNode }) {
  if (!href || !parseShopUrl(href)) return null;
  return <a href={href} target="_blank" rel="noopener noreferrer" onClick={event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openExternalUrl(href);
  }}>{children}</a>;
}

export function AutodocLink({ sku, brand }: { sku: string; brand?: string }) {
  return <ShopLink href={buildAutodocPartUrl({ sku, brand })}>Autodoc ↗</ShopLink>;
}

export function PartsAppLink({ carId, tab, zone, supplyId, children }: {
  carId: number; tab: PartsTab; zone?: ServiceZone; supplyId?: number; children: ReactNode;
}) {
  const { data } = useSessionQuery();
  const href = buildPartsAppHref({ carId, tab, zone, supplyId }, data?.shopLinks?.partsAppUrl);
  const sameOrigin = new URL(href, window.location.href).origin === window.location.origin;
  if (!sameOrigin) return <ShopLink href={href}>{children}</ShopLink>;
  return <a href={href} className="section-action" onClick={event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigateToApp(href);
  }}>{children}</a>;
}
