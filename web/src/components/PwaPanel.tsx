import { useEffect, useState } from "react";
import { t } from "../lib/i18n.ts";
import type { PwaInstallState } from "../lib/pwa.ts";
import { Icon } from "../ui/Icon.tsx";

export function PwaPanel({ install, online }: { install: PwaInstallState; online: boolean }) {
  const [controlled, setControlled] = useState(() => Boolean(navigator.serviceWorker?.controller));
  const [checking, setChecking] = useState(false);
  const [prompting, setPrompting] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const workers = navigator.serviceWorker;
    if (!workers) return;
    function changed() {
      setControlled(Boolean(workers.controller));
      setMessage("");
    }
    workers.addEventListener("controllerchange", changed);
    return () => workers.removeEventListener("controllerchange", changed);
  }, []);

  if (install.kind === "telegram") return null;

  async function check() {
    if (!online || checking || !controlled) return;
    setChecking(true);
    setMessage("");
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw new Error("Missing registration");
      await registration.update();
      setMessage(registration.installing || registration.waiting
        ? t("PwaPanel.downloadingAnUpdateSaveYourChangesBeforeRestarting")
        : t("PwaPanel.checkCompleteIfAnUpdateIsReadyClose"));
    } catch {
      setMessage(t("PwaPanel.couldNotCheckForUpdatesTryAgainLater"));
    } finally {
      setChecking(false);
    }
  }

  async function prompt() {
    if (!install.promptInstall || prompting) return;
    setPrompting(true);
    const accepted = await install.promptInstall();
    setDismissed(!accepted);
    setPrompting(false);
  }

  return <section aria-label={t("PwaPanel.app")}>
    <h3 className="form-group-label">{t("PwaPanel.app")}</h3>
    <div className="form-group">
      {install.kind === "prompt" && (
        <button type="button" className="pwa-install-row" disabled={prompting} onClick={prompt}>
          {t("PwaPanel.addToHomeScreen")}
          <Icon name="next" size={12} weight="bold" />
        </button>
      )}
      {install.kind === "ios-manual" && <div className="pwa-hint-cell">
        {t("PwaPanel.openCheckInInSafariTapShareAdd")}
      </div>}
      {install.kind === "android-manual" && <div className="pwa-hint-cell">
        {t("PwaPanel.openTheBrowserMenuChooseInstallAppOr")}
      </div>}
      {install.kind === "installed" && <div className="pwa-hint-cell">{t("PwaPanel.appInstalled")}</div>}
      {install.kind === "unavailable" && !dismissed && <div className="pwa-hint-cell">{t("PwaPanel.installUnavailable")}</div>}
      <div className="pwa-hint-cell">
        {controlled ? t("PwaPanel.offlineLaunch") : t("PwaPanel.offlineLaunchUnavailable")}
      </div>
      <div className="pwa-hint-cell">
        {t("PwaPanel.offlineYouCanLogExpensesFuelMileageAnd")}
        {" "}{t("PwaPanel.vehicleDetailsAndPendingEntriesStayOnThis")}
      </div>
      {controlled && <button type="button" className="pwa-install-row" disabled={!online || checking} onClick={check}>
        {!online ? t("PwaPanel.connectToCheckForUpdates")
          : checking ? t("PwaPanel.checkingForUpdates") : t("PwaPanel.checkForUpdates")}
      </button>}
      {dismissed && install.kind !== "installed" && install.kind !== "prompt" && (
        <div role="status" className="pwa-hint-cell">
          {t("PwaPanel.appNotInstalledTryAgainFromTheBrowser")}
        </div>
      )}
      {message && <div role="status" className="pwa-hint-cell">{message}</div>}
    </div>
  </section>;
}
