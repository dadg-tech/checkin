import "../styles/records.css";
import "../styles/secondary.css";
import "../styles/hero.css";
import { useInView } from "motion/react";
import { lazy, Suspense, useRef } from "react";
import { HealthIndex } from "../components/HealthIndex.tsx";
import { SupplyList } from "../components/SupplyList.tsx";
import { CarHeroCard } from "../features/garage/CarHeroCard.tsx";
import { defaultCarName } from "../lib/car-scope.ts";
import { t } from "../lib/i18n.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { useMobile } from "./context.ts";
import type { WorkspaceDetail } from "./navigation.ts";
import { Glyph } from "./ui.tsx";

const TireSets = lazy(() => import("../components/TireSets.tsx").then(m => ({ default: m.TireSets })));

export default function VehicleDetails({ view, zone }: Omit<Extract<WorkspaceDetail, { kind: "vehicle" }>, "kind">) {
  const {
    car, back, openSetup, openHistory, openServiceBook, openVehicleView, navigate, isOnline,
    journal, maintenance, forms, sheets,
  } = useMobile();
  const { maintenanceQuery, issuesQuery, passport, bmw } = maintenance;
  const { serviceControls, openMaintenanceItem, openMaintenanceSheet } = forms;
  const studioCandidate = useModuleFeatures().bmw && car.name === defaultCarName && !car.spec && !car.plate && !car.photoUrl;
  const showBmwVisuals = bmw || (studioCandidate && passport.data?.vin === "");
  const tires = useRef<HTMLDivElement>(null);
  const showTires = useInView(tires, { once: true, margin: "160px" });
  const openOdometer = () => sheets.handleOpenCarSheet("odometer");
  const openInspections = () => openMaintenanceSheet({ kind: "inspections" });

  return <div className="vehicle-details grid min-w-0 content-start gap-4">
    <CarHeroCard car={car} onBack={back} summary={journal.overviewSummaryQuery.data}
      summaryError={journal.overviewSummaryQuery.error} month={journal.overviewMonth}
      maintenance={maintenanceQuery.data} issues={issuesQuery.data?.items}
      isBmw={bmw} showBmwVisuals={showBmwVisuals}
      studioPending={studioCandidate && car.coverSource === "default" && passport.isLoading}
      initialView={view} initialZone={zone} onViewChange={next => openVehicleView(next === "list" ? "diagram" : next, zone)}
      onOpenMaintenanceItem={openMaintenanceItem} onOpenIssue={serviceControls.onOpenIssue}
      onOpenOdometer={openOdometer} onOpenCarSheet={sheets.handleOpenCarSheet}
      onOpenServiceBook={openServiceBook} onOpenCheatSheet={sheets.handleOpenCheatSheet}
      onOpenExpenses={() => navigate("expenses")} onSetup={openSetup} service={serviceControls} />
    <HealthIndex maintenance={maintenanceQuery} issues={issuesQuery} isOffline={!isOnline}
      onOpenIssue={serviceControls.onOpenIssue} onOpenItem={openMaintenanceItem}
      onAddItem={initialKind => openMaintenanceSheet({ kind: "addItem", initialKind })}
      onOpenOdometer={openOdometer} onOpenInspections={openInspections} />
    <section className="auto-section" aria-labelledby="car-info-heading">
      <div className="auto-section-title"><h2 id="car-info-heading">{t("CarTab.vehicleSection")}</h2></div>
      <button type="button" className="auto-row" data-route-opener="vehicle-history" onClick={openHistory}>
        <Glyph name="history" /><span>{t("OverviewTab.vehicleHistory")}</span><Glyph name="chevron-right" className="sm" />
      </button>
      <button type="button" className="auto-row" onClick={event => sheets.handleOpenServiceBook(event.currentTarget, "car")}>
        <Glyph name="doc" /><span>{t("OverviewTab.vehicleDetailsAndSale")}</span><Glyph name="chevron-right" className="sm" />
      </button>
      {showBmwVisuals && <button type="button" className="auto-row" aria-haspopup="dialog" onClick={() => serviceControls.onGuide()}>
        <Glyph name="bookmark" /><span>{t("OverviewTab.bmwGuide")}</span><Glyph name="chevron-right" className="sm" />
      </button>}
      <button type="button" className="auto-row" aria-haspopup="dialog" onClick={() => openMaintenanceSheet({ kind: "ownership", section: "assistant" })}>
        <Glyph name="sparkles" /><span>{showBmwVisuals ? t("OwnershipEntry.askAboutMyBMW") : t("OwnershipEntry.askAboutMyCar")}</span><Glyph name="chevron-right" className="sm" />
      </button>
      <button type="button" className="auto-row" aria-haspopup="dialog" onClick={() => openMaintenanceSheet({ kind: "ownership", section: "retrofits" })}>
        <Glyph name="checklist" /><span>{t("OwnershipEntry.retrofitProjects")}</span><Glyph name="chevron-right" className="sm" />
      </button>
      <button type="button" className="auto-row" aria-haspopup="dialog" onClick={() => openMaintenanceSheet({ kind: "ownership", section: "workshops" })}>
        <Glyph name="wrench" /><span>{t("OwnershipEntry.myWorkshops")}</span><Glyph name="chevron-right" className="sm" />
      </button>
    </section>
    <section className="auto-section" aria-labelledby="car-details-heading">
      <div className="auto-section-title"><h2 id="car-details-heading">{t("CarTab.partsAndSupplies")}</h2></div>
      <button type="button" className="auto-row" aria-haspopup="dialog" onClick={() => openMaintenanceSheet({ kind: "ownership", section: "parts" })}>
        <Glyph name="layers" /><span>{t("OwnershipEntry.partsAndPartNumbers")}</span><Glyph name="chevron-right" className="sm" />
      </button>
      <SupplyList embedded isOffline={!isOnline} onAddSupply={forms.openSupply} />
    </section>
    <div ref={tires} data-section="tires-heading" className="min-h-tap">
      {showTires && <Suspense fallback={<p role="status">{t("Service.loadingTires")}</p>}><TireSets car={car} isOffline={!isOnline} /></Suspense>}
    </div>
  </div>;
}
