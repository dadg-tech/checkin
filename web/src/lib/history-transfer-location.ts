const transferKey = "checkin:pending-transfer";
const confirmedKey = "checkin:confirmed-transfer";
const oidcResumePrefix = "oidc:";
export const ownershipTransferFragment = "ownership-transfer";

export interface TransferLink {
  kind: "history" | "ownership";
  token: string;
}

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
export function transferFromLocation(): TransferLink | null {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const ownershipToken = fragment.get(ownershipTransferFragment);
  if (ownershipToken !== null) return { kind: "ownership", token: ownershipToken };
  const historyToken = fragment.get("transfer");
  if (historyToken !== null) return { kind: "history", token: historyToken };
  const saved = storedTransfer();
  if (saved === null) return null;
  const resumed = saved.startsWith(oidcResumePrefix) ? saved.slice(oidcResumePrefix.length) : saved;
  const ownershipPrefix = ownershipTransferFragment + ":";
  return resumed.startsWith(ownershipPrefix)
    ? { kind: "ownership", token: resumed.slice(ownershipPrefix.length) }
    : { kind: "history", token: resumed };
}

export function clearPendingTransfer() {
  try {
    sessionStorage.removeItem(transferKey);
    sessionStorage.removeItem(confirmedKey);
  } catch {
    // Storage can be disabled in an embedded browser.
  }
}

// Remember an explicit confirmation so a lost response can be recovered after a
// reload without ever accepting on behalf of a buyer who has not confirmed.
export function rememberTransferConfirmation(token: string, userId: number) {
  try {
    sessionStorage.setItem(confirmedKey, `${userId}:${token}`);
  } catch {
    // Recovery then needs the same page.
  }
}

export function transferConfirmed(token: string, userId: number | undefined): boolean {
  try {
    return userId !== undefined && sessionStorage.getItem(confirmedKey) === `${userId}:${token}`;
  } catch {
    return false;
  }
}

export function storeTransferOIDCResume(token: string, kind: TransferLink["kind"] = "history"): void {
  const prefix = kind === "ownership" ? ownershipTransferFragment + ":" : "";
  sessionStorage.setItem(transferKey, oidcResumePrefix + prefix + token);
}
