import { useCallback, useEffect, useState } from "react";
import { clearPendingTransfer, ownershipTransferFragment, transferFromLocation, type TransferLink } from "../lib/history-transfer-location.ts";

export function useTransferLink() {
  const [transfer, setTransfer] = useState(transferFromLocation);
  const clearTransfer = useCallback((clearLink: boolean) => {
    clearPendingTransfer();
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    if (clearLink && (fragment.has("transfer") || fragment.has(ownershipTransferFragment))) {
      fragment.delete("transfer");
      fragment.delete(ownershipTransferFragment);
      url.hash = fragment.toString();
    }
    if (url.searchParams.get("transfer") === "1") url.searchParams.delete("transfer");
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
    setTransfer(transferFromLocation());
  }, []);
  useEffect(() => {
    // A second link opened in the same tab may only change the fragment.
    const onHashChange = () => {
      const next = transferFromLocation();
      if (transfer?.token !== next?.token || transfer?.kind !== next?.kind) window.location.reload();
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [transfer]);
  return { transfer, clearTransfer };
}

export function useRobotsMeta(authenticated: boolean | undefined, transfer: TransferLink | null) {
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
    if (!meta) return;
    const path = window.location.pathname.replace(/\/+$/, "") || "/";
    const isHome = path === "/" || path === "/index.html";
    if (!isHome || transfer !== null || authenticated) {
      meta.content = "noindex, nofollow, noarchive";
    } else if (authenticated === false) {
      meta.content = "index, follow";
    }
  }, [authenticated, transfer]);
}
