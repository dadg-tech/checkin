import { useCallback, useEffect, useState } from "react";
import { clearPendingTransfer, transferFromLocation } from "../lib/history-transfer-location.ts";

export function useTransferLink() {
  const [transferToken, setTransferToken] = useState(transferFromLocation);
  const clearTransfer = useCallback((clearLink: boolean) => {
    clearPendingTransfer();
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    if (clearLink && fragment.has("transfer")) {
      fragment.delete("transfer");
      url.hash = fragment.toString();
    }
    if (url.searchParams.get("transfer") === "1") url.searchParams.delete("transfer");
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
    setTransferToken(transferFromLocation());
  }, []);
  useEffect(() => {
    // A second link opened in the same tab may only change the fragment.
    const onHashChange = () => {
      if (transferToken !== transferFromLocation()) window.location.reload();
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [transferToken]);
  return { transferToken, clearTransfer };
}

export function useRobotsMeta(authenticated: boolean | undefined, transferToken: string | null) {
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
    if (!meta) return;
    const path = window.location.pathname.replace(/\/+$/, "") || "/";
    const isHome = path === "/" || path === "/index.html";
    if (!isHome || transferToken !== null || authenticated) {
      meta.content = "noindex, nofollow, noarchive";
    } else if (authenticated === false) {
      meta.content = "index, follow";
    }
  }, [authenticated, transferToken]);
}
