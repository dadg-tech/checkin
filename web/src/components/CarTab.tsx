import { t } from "../lib/i18n.ts";
import { lazy, Suspense, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type {
  CarIssue,
  CarResponse,
  IssueListResponse,
  MaintenanceItem,
  MaintenanceKind,
  MaintenanceOverviewResponse,
} from "@shared/types";
import type { SummarySnapshot } from "../lib/queries.ts";
import type { ServiceMapProps } from "./bmw/ServiceMap.tsx";
import { CarHeroCard } from "./CarHeroCard.tsx";
import { HealthIndex } from "./HealthIndex.tsx";
import { OwnershipEntry, type OwnershipAction } from "./ownership/OwnershipEntry.tsx";
import { SupplyList } from "./SupplyList.tsx";
import { ChevronRightIcon, Icon } from "./Icons.tsx";

const TireSets = lazy(() => import("./TireSets.tsx").then((m) => ({ default: m.TireSets })));

interface CarTabProps {
  car: CarResponse;
  month: string;
  summary: SummarySnapshot | undefined;
  summaryError: unknown;
  isBmw?: boolean;
  showBmwVisuals?: boolean;
  studioPending: boolean;
  maintenanceQuery: UseQueryResult<MaintenanceOverviewResponse>;
  issuesQuery: UseQueryResult<IssueListResponse>;
  isOffline: boolean;
  service: Omit<ServiceMapProps, "car" | "garage">;
  onOpenCarSheet: ComponentProps<typeof CarHeroCard>["onOpenCarSheet"];
  onOpenOdometer: () => void;
  onOpenExpenses: () => void;
  onSetup?: () => void;
  onOpenServiceBook: (opener?: HTMLElement) => void;
  onOpenCheatSheet?: () => void;
  onOpenHistory: () => void;
  onOpenTrips: () => void;
  onOwnership: (action: OwnershipAction) => void;
  onOpenIssue: (issue: CarIssue) => void;
  onOpenItem: (item: MaintenanceItem) => void;
  onAddItem: (kind: MaintenanceKind) => void;
  onAddSupply: () => void;
  onOpenInspections: () => void;
  scrollToTires?: boolean;
  onScrollToTiresDone?: () => void;
}

function DeferredSection({ headingId, title, height, children }: {
  headingId: string;
  title: string;
  height: number;
  children: ReactNode;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(() => typeof IntersectionObserver === "undefined");

  useEffect(() => {
    const element = anchor.current;
    if (ready || !element) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setReady(true);
    }, { root: element.closest(".app-scroll"), rootMargin: "160px 0px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ready]);

  // Keep the deep-link scroll target mounted before the lazy chunk loads.
  const placeholder = (
    <section className="section-block deferred-section" aria-labelledby={headingId} aria-busy="true" style={{ minHeight: height }}>
      <h2 className="section-title" id={headingId}>{title}</h2>
      <div className="deferred-content" aria-hidden="true"><span /><span /><span /></div>
    </section>
  );
  return (
    <div ref={anchor} data-section={headingId} tabIndex={ready ? undefined : 0} onFocus={() => setReady(true)}>
      {ready ? <Suspense fallback={placeholder}>{children}</Suspense> : placeholder}
    </div>
  );
}

export function CarTab({
  car,
  month,
  summary,
  summaryError,
  isBmw = false,
  showBmwVisuals = false,
  studioPending,
  maintenanceQuery,
  issuesQuery,
  isOffline,
  service,
  onOpenCarSheet,
  onOpenOdometer,
  onOpenExpenses,
  onSetup,
  onOpenServiceBook,
  onOpenCheatSheet,
  onOpenHistory,
  onOpenTrips,
  onOwnership,
  onOpenIssue,
  onOpenItem,
  onAddItem,
  onAddSupply,
  onOpenInspections,
  scrollToTires = false,
  onScrollToTiresDone,
}: CarTabProps) {
  const bmwVisuals = Boolean(isBmw || showBmwVisuals);

  useEffect(() => {
    if (!scrollToTires) return;
    const heading = document.getElementById("tires-heading");
    if (!heading) return;
    heading.scrollIntoView({ block: "start" });
    onScrollToTiresDone?.();
  }, [scrollToTires, onScrollToTiresDone]);

  return (
    <div className="overview-grid car-tab">
      <div className="vehicle-panel">
        <CarHeroCard
          car={car}
          summary={summary}
          summaryError={summaryError}
          month={month}
          maintenance={maintenanceQuery.data}
          issues={issuesQuery.data?.items}
          isBmw={isBmw}
          showBmwVisuals={showBmwVisuals}
          onOpenMaintenanceItem={onOpenItem}
          onOpenIssue={onOpenIssue}
          onOpenOdometer={onOpenOdometer}
          onOpenCarSheet={onOpenCarSheet}
          onOpenExpenses={onOpenExpenses}
          onSetup={onSetup}
          onOpenServiceBook={onOpenServiceBook}
          onOpenCheatSheet={onOpenCheatSheet}
          service={service}
          studioPending={studioPending}
        />
      </div>

      <div className="overview-col">
        <HealthIndex
          maintenance={maintenanceQuery}
          issues={issuesQuery}
          isOffline={isOffline}
          onOpenIssue={onOpenIssue}
          onOpenItem={onOpenItem}
          onAddItem={onAddItem}
          onOpenOdometer={onOpenOdometer}
          onOpenInspections={onOpenInspections}
        />
        <section className="section-block" aria-labelledby="car-info-heading">
          <div className="section-head">
            <h2 className="section-title" id="car-info-heading">{t("CarTab.vehicleSection")}</h2>
          </div>
          <div className="ios-group">
            <button type="button" className="ios-row maintenance-row-main" onClick={onOpenHistory}>
              <span className="row-glyph"><Icon name="history" size={21} /></span>
              <span className="maintenance-row-text">
                <span className="maintenance-row-title">{t("OverviewTab.vehicleHistory")}</span>
                <span className="maintenance-meta">{t("OverviewTab.mileageServiceAndExpensesByYear")}</span>
              </span>
              <span className="chevron" aria-hidden="true"><ChevronRightIcon size={16} /></span>
            </button>
            <button
              type="button"
              className="ios-row maintenance-row-main"
              aria-haspopup="dialog"
              onClick={(event) => onOpenServiceBook(event.currentTarget)}
            >
              <span className="row-glyph"><Icon name="document" size={21} /></span>
              <span className="maintenance-row-text">
                <span className="maintenance-row-title">{t("OverviewTab.vehicleDetailsAndSale")}</span>
                <span className="maintenance-meta">{t("OverviewTab.vehicleDetailsAndServiceBook")}</span>
              </span>
              <span className="chevron" aria-hidden="true"><ChevronRightIcon size={16} /></span>
            </button>
            {bmwVisuals && (
              <button
                type="button"
                className="ios-row maintenance-row-main"
                aria-haspopup="dialog"
                onClick={() => service.onGuide()}
              >
                <span className="row-glyph"><Icon name="bookmark" size={21} /></span>
                <span className="maintenance-row-text">
                  <span className="maintenance-row-title">{t("OverviewTab.bmwGuide")}</span>
                  <span className="maintenance-meta">{t("OverviewTab.componentsAndCommonIssues")}</span>
                </span>
                <span className="chevron" aria-hidden="true"><ChevronRightIcon size={16} /></span>
              </button>
            )}
            <button
              type="button"
              className="ios-row maintenance-row-main"
              aria-haspopup="dialog"
              onClick={onOpenTrips}
            >
              <span className="row-glyph"><Icon name="route" size={21} /></span>
              <span className="maintenance-row-text">
                <span className="maintenance-row-title">{t("OverviewTab.tripMode")}</span>
                <span className="maintenance-meta">{t("OverviewTab.mileageAndTripExpenses")}</span>
              </span>
              <span className="chevron" aria-hidden="true"><ChevronRightIcon size={16} /></span>
            </button>
            <button
              type="button"
              className="ios-row maintenance-row-main"
              aria-haspopup="dialog"
              onClick={() => onOwnership({ kind: "ownership", section: "retrofits" })}
            >
              <span className="row-glyph"><Icon name="checklist" size={21} /></span>
              <span className="maintenance-row-text">
                <span className="maintenance-row-title">{t("OwnershipEntry.retrofitProjects")}</span>
                <span className="maintenance-meta">{t("CarTab.retrofitsHint")}</span>
              </span>
              <span className="chevron" aria-hidden="true"><ChevronRightIcon size={16} /></span>
            </button>
          </div>
        </section>
      </div>

      <div className="overview-col">
        <section className="section-block car-details" aria-labelledby="car-details-heading">
          <div className="section-head">
            <h2 className="section-title" id="car-details-heading">{t("CarTab.partsAndSupplies")}</h2>
          </div>
          <div className="ios-group">
            <button
              type="button"
              className="ios-row maintenance-row-main"
              aria-haspopup="dialog"
              onClick={() => onOwnership({ kind: "ownership", section: "parts" })}
            >
              <span className="row-glyph"><Icon name="layers" size={21} /></span>
              <span className="maintenance-row-text">
                <span className="maintenance-row-title">{t("OwnershipEntry.partsAndPartNumbers")}</span>
                <span className="maintenance-meta">{t("CarTab.partsCatalogHint")}</span>
              </span>
              <span className="chevron" aria-hidden="true"><ChevronRightIcon size={16} /></span>
            </button>
          </div>
          <SupplyList embedded isOffline={isOffline} onAddSupply={onAddSupply} />
        </section>
        <OwnershipEntry bmw={bmwVisuals} showCatalogLinks={false} onOpen={onOwnership} />
      </div>

      <DeferredSection headingId="tires-heading" title={t("OverviewTab.seasonalTires")} height={230}>
        <TireSets car={car} isOffline={isOffline} />
      </DeferredSection>
    </div>
  );
}
