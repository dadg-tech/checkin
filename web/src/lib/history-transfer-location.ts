const transferKey = "checkin:pending-transfer";
const oidcResumePrefix = "oidc:";

function storedTransfer(): string | null {
  if (new URLSearchParams(window.location.search).get("transfer") !== "1") return null;
  try {
    return sessionStorage.getItem(transferKey) ?? "";
  } catch {
    return "";
  }
}

export function hasTransferOIDCResume(): boolean {
  return storedTransfer()?.startsWith(oidcResumePrefix) === true;
}

// Only the originating tab can resume the one-time link after OIDC.
export function transferFromLocation(): string | null {
  const fragment = new URLSearchParams(window.location.hash.slice(1)).get("transfer");
  if (fragment !== null) return fragment;
  const saved = storedTransfer();
  return saved?.startsWith(oidcResumePrefix) ? saved.slice(oidcResumePrefix.length) : saved;
}

export function clearPendingTransfer() {
  try {
    sessionStorage.removeItem(transferKey);
  } catch {
    // Storage can be disabled in an embedded browser.
  }
}

export function storeTransferOIDCResume(token: string): void {
  sessionStorage.setItem(transferKey, oidcResumePrefix + token);
}
