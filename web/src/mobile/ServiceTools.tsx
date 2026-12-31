import "../styles/records.css";
import "../styles/secondary.css";
import { lazy, Suspense, useRef, useState } from "react";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { useWorkspaceFeatures, useWorkspaceNavigationContext, useWorkspaceSession } from "./context.ts";
import { MobileSheet } from "./MobileSheet.tsx";
import { BackButton, Glyph } from "./ui.tsx";
import "./Service.css";

const TireSets = lazy(() => import("../components/TireSets.tsx").then(m => ({ default: m.TireSets })));

export function SeasonalTires({ onClose, onBack, headerAction }: {
  onClose: () => void;
  onBack?: () => void;
  headerAction?: React.ReactNode;
}) {
  const { car, isOnline } = useWorkspaceSession();
  return <MobileSheet title={t("CarCheatSheet.tires")} onClose={onClose} onBack={onBack} headerAction={headerAction}>
    <Suspense fallback={<p role="status">{t("Service.loadingTires")}</p>}>
      <TireSets car={car} isOffline={!isOnline} focusHeading={!onBack} />
    </Suspense>
  </MobileSheet>;
}

export function ServiceTools({ onClose }: { onClose: () => void }) {
  const { openEstimate, openServiceBook } = useWorkspaceNavigationContext();
  const { forms } = useWorkspaceFeatures();
  const { canWriteNonFuel } = useGarageAccess();
  const [tires, setTires] = useState(false);
  const stageButton = useRef<HTMLButtonElement>(null);
  function showTires(open: boolean) {
    setTires(open);
    requestAnimationFrame(() => {
      stageButton.current?.focus({ preventScroll: true });
      stageButton.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  }
  if (tires) return <SeasonalTires onClose={onClose} onBack={() => showTires(false)}
    headerAction={<BackButton ref={stageButton} className="order-first" onClick={() => showTires(false)} />} />;
  const symptoms = forms.serviceControls.onOpenSymptoms;
  const actions = [
    { title: t("Service.checkEstimate"), icon: "doc", run: canWriteNonFuel ? openEstimate : undefined },
    { title: t("Service.serviceForecast"), icon: "chart", run: () => forms.openMaintenanceSheet({ kind: "ownership", section: "forecast" }) },
    { title: t("ServiceBook.serviceBook"), subtitle: t("Service.qrCodeForTheBuyer"), icon: "journal", run: openServiceBook },
  ];
  return <MobileSheet title={t("Service.serviceTools")} onClose={onClose}>
    <div className="car-actions service-tools-group rounded-card bg-(--surface-1) px-3" role="group" aria-label={t("Service.vehicle")}>
      <button ref={stageButton} className="auto-row" type="button" onClick={() => showTires(true)}>
        <Glyph name="tires" /><span>{t("CarCheatSheet.tires")}</span><Glyph name="chevron-right" className="sm" />
      </button>
      <button className="auto-row" type="button" onClick={() => { onClose(); forms.openMaintenanceSheet({ kind: "inspections" }); }}>
        <Glyph name="checklist" /><span>{t("MaintenanceTab.inspectionChecklists")}</span><Glyph name="chevron-right" className="sm" />
      </button>
      {symptoms && <button className="auto-row" type="button" onClick={() => { onClose(); symptoms(); }}>
        <Glyph name="alert" /><span>{t("Service.symptomsAndRecordings")}</span><Glyph name="chevron-right" className="sm" />
      </button>}
    </div>
    <div className="car-actions service-tools-group rounded-card bg-(--surface-1) px-3" role="group" aria-label={t("Service.planningAndRecords")}>
      {actions.map(({ title, subtitle, icon, run }) => run && <button className="auto-row" type="button" key={title} onClick={() => { onClose(); run(); }}>
        <Glyph name={icon} /><span>{title}{subtitle && <small>{subtitle}</small>}</span><Glyph name="chevron-right" className="sm" />
      </button>)}
    </div>
  </MobileSheet>;
}
