import { useEffect, useState } from "react";
import type { BrowserLoginResult, User } from "@shared/types";
import { ApiError } from "../lib/api.ts";
import { t } from "../lib/i18n.ts";

export type DadgNotice = "dadg_linked" | "dadg_taken" | "dadg_already_linked";

export function useAuthParams(inMiniApp: boolean, user: User | null) {
  const [browserLoginResult, setBrowserLoginResult] = useState<BrowserLoginResult | null>(() => {
    const result = new URLSearchParams(window.location.search).get("auth");
    return result === "closed_beta" || result === "access_required" || result === "access_unavailable" ||
      result === "invalid_login" || result === "dadg_linked" || result === "dadg_taken" ||
      result === "dadg_already_linked" ? result : null;
  });
  const [dadgNotice, setDadgNotice] = useState<DadgNotice | null>(() => {
    const result = new URLSearchParams(window.location.search).get("auth");
    return result === "dadg_linked" || result === "dadg_taken" || result === "dadg_already_linked" ? result : null;
  });
  useEffect(() => {
    if (!dadgNotice) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("auth") === dadgNotice) {
      url.searchParams.delete("auth");
      window.history.replaceState(window.history.state, "", url);
    }
  }, [dadgNotice]);

  const checkoutFailed = !inMiniApp && browserLoginResult === "access_unavailable";
  const browserLoginError = inMiniApp ? null
    : browserLoginResult === "access_unavailable" ? new ApiError(503, browserLoginResult, "")
    : browserLoginResult === "invalid_login" ? new ApiError(400, browserLoginResult,
      t("SessionGate.telegramSignInFailedSelectSignInAnd"))
    : browserLoginResult === "dadg_taken" ? new ApiError(409, browserLoginResult,
      t("SessionGate.thisDadgIdIsAlreadyLinkedToAnotherAccount"))
    : browserLoginResult === "dadg_already_linked" ? new ApiError(409, browserLoginResult,
      t("SessionGate.thisAccountAlreadyHasAnotherDadgIdLinked"))
    : null;

  useEffect(() => {
    if (!browserLoginResult) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("auth") === browserLoginResult) {
      url.searchParams.delete("auth");
      window.history.replaceState(window.history.state, "", url);
    }
    if (user && !checkoutFailed) setBrowserLoginResult(null);
  }, [browserLoginResult, user, checkoutFailed]);

  return {
    browserLoginResult,
    setBrowserLoginResult,
    dadgNotice,
    setDadgNotice,
    browserLoginError,
    checkoutFailed,
  };
}
