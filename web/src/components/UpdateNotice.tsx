import { t } from "../lib/i18n.ts";
import { useEffect, useState } from "react";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { Icon } from "../ui/Icon.tsx";

// Session checks may still be running when the new worker activates.
const initialWorker = navigator.serviceWorker?.controller;

export function GarageUpdateNotice({ deferred }: { deferred: boolean }) {
  const { counts, syncing } = useOfflineQueue();
  return <UpdateNotice deferred={deferred || syncing || counts.pending > 0 || counts.failed > 0} />;
}

// A worker can take control while a form or a receipt is still open.
// Reload only at the user's request, and ignore the first installation.
export function UpdateNotice({ deferred }: { deferred: boolean }) {
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const workers = navigator.serviceWorker;
    let active = initialWorker;
    let lastCheck = Date.now();
    const changed = () => {
      if (active && workers.controller && active !== workers.controller) setAvailable(true);
      active = workers.controller;
    };
    const check = () => {
      if (document.hidden || !navigator.onLine || Date.now() - lastCheck < 60_000) return;
      lastCheck = Date.now();
      void workers.getRegistration().then((registration) => registration?.update()).catch(() => {
        // A brief outage shouldn't interrupt the current screen.
      });
    };
    workers.addEventListener("controllerchange", changed);
    changed();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    return () => {
      workers.removeEventListener("controllerchange", changed);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
    };
  }, []);

  if (!available || deferred) return null;
  return (
    <div className="update-notice flex items-center gap-1 wrap-anywhere" role="status">
      {t("UpdateNotice.aNewVersionIsAvailable")}
      <button type="button" onClick={() => window.location.reload()}>{t("UpdateNotice.update")}</button>
      <button type="button" aria-label={t("UpdateNotice.updateLater")} onClick={() => setAvailable(false)}>
        <Icon name="close" size={18} />
      </button>
    </div>
  );
}
