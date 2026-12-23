import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { t } from "../../../lib/i18n.ts";
import type { CarResponse, Expense } from "@shared/types";
import type { OnboardingRole } from "../../../lib/onboarding.ts";
import { formatOdometerKm, formatWrappableKopecks } from "../../../lib/money.ts";
import { getErrorMessage } from "../../../lib/api.ts";
import type { OwnershipAction } from "../../../components/ownership/OwnershipEntry.tsx";
import { ExpenseRow } from "../../../components/ExpenseRow.tsx";
import { ChevronRightIcon, Icon, PlusIcon } from "../../../components/Icons.tsx";
import { SupplyList } from "../../../components/SupplyList.tsx";

const TireSets = lazy(() => import("../../../components/TireSets.tsx").then((m) => ({ default: m.TireSets })));

export function TripEntryButton({
  trip, onOpenTrips,
}: {
  trip: { name: string; distanceKm: number; totalKopecks: number } | undefined;
  onOpenTrips: () => void;
}) {
  return (
    <button type="button" className="guide-entry trip-entry" data-active={!!trip}
      aria-haspopup="dialog" onClick={onOpenTrips}>
      <Icon name="route" />
      <span>
        {t("OverviewTab.tripMode")}
        <small className="tnum">{trip
          ? `${t("OverviewTab.onTheRoad")} · ${trip.name} · ${formatOdometerKm(trip.distanceKm)} · ${formatWrappableKopecks(trip.totalKopecks)}`
          : t("OverviewTab.mileageAndTripExpenses")}</small>
      </span>
      <Icon name="next" size={16} />
    </button>
  );
}

export function RecentTransactionsSection({
  recent,
  referenceYear,
  role,
  isLoading,
  listError,
  isOffline,
  onOpenJournal,
  onEditExpense,
  onRetry,
  onOwnership,
  onOpenBank,
  onAddExpense,
}: {
  recent: Expense[];
  referenceYear: number;
  role: OnboardingRole;
  isLoading: boolean;
  listError: unknown;
  isOffline: boolean;
  onOpenJournal: () => void;
  onEditExpense: (expense: Expense) => void;
  onRetry: () => void;
  onOwnership: (action: OwnershipAction) => void;
  onOpenBank?: () => void;
  onAddExpense: () => void;
}) {
  return (
    <section className="section-block recent-ops" aria-labelledby="recent-ops-heading">
      <div className="section-head">
        <h2 id="recent-ops-heading" className="section-title">
          {t("OverviewTab.recentTransactions")}
        </h2>
        {recent.length > 0 && (
          <button type="button" className="section-action" onClick={onOpenJournal}>
            {t("OverviewTab.allTransactions")}
          </button>
        )}
      </div>

      <div className="ios-group">
        {recent.length > 0 ? (
          recent.slice(0, 3).map((expense) => (
            <ExpenseRow
              key={expense.id}
              expense={expense}
              referenceYear={referenceYear}
              onSelect={onEditExpense}
            />
          ))
        ) : isLoading ? (
          <div className="empty-state">
            <div className="empty-state-sub" role="status">{t("OverviewTab.loadingTransactions")}</div>
          </div>
        ) : listError ? (
          <div className="empty-state">
            <div className="empty-state-title">
              {isOffline ? t("OverviewTab.recordsUnavailableOffline") : t("OverviewTab.couldNotLoadTransactions")}
            </div>
            <div className="empty-state-sub">
              {isOffline
                ? t("OverviewTab.yourRecordsWillAppearWhenYouReconnect")
                : getErrorMessage(listError)}
            </div>
            <button type="button" className="empty-cta" onClick={onRetry}>
              {t("OverviewTab.retry")}
            </button>
          </div>
        ) : role === "owner" ? (
          <div className="empty-state">
            <div className="empty-state-title">{t("OverviewTab.addYourFirstRecord")}</div>
            <div className="empty-state-sub">
              {t("OverviewTab.takeAReceiptPhotoOrUploadAWork")}
            </div>
            <div className="empty-actions">
              <button
                type="button"
                className="empty-cta"
                onClick={() => onOwnership({ kind: "ownership", section: "receipt" })}
              >
                {t("OverviewTab.receiptPhoto")}
              </button>
              <button
                type="button"
                className="empty-cta secondary"
                onClick={() => onOwnership({ kind: "ownership", section: "lastOrder" })}
              >
                {t("OverviewTab.workOrder")}
              </button>
              {onOpenBank && (
                <button type="button" className="empty-cta secondary" onClick={onOpenBank}>
                  {t("OverviewTab.statement")}
                </button>
              )}
              <button type="button" className="empty-cta secondary" onClick={onAddExpense}>
                <PlusIcon size={14} /> {t("OverviewTab.manual")}
              </button>
            </div>
          </div>
        ) : role === "editor" ? (
          <div className="empty-state">
            <div className="empty-state-title">{t("OverviewTab.noRecordsYetThisMonth")}</div>
            <div className="empty-state-sub">{t("OverviewTab.youCanOnlyEditYourOwnRecords")}</div>
            <div className="empty-actions">
              <button
                type="button"
                className="empty-cta"
                onClick={() => onOwnership({ kind: "ownership", section: "receipt" })}
              >
                {t("OverviewTab.receiptPhoto")}
              </button>
              <button type="button" className="empty-cta secondary" onClick={onAddExpense}>
                <PlusIcon size={14} /> {t("OverviewTab.manual")}
              </button>
            </div>
          </div>
        ) : (
          <div className="empty-state">
            <div className="empty-state-title">{t("OverviewTab.noRecordsThisMonth")}</div>
            <div className="empty-state-sub">
              {t("OverviewTab.viewHistoryServiceBookAndMaintenancePlanIn")}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export function VehicleInfoSection({
  bmwVisuals,
  hasTrip,
  onOpenHistory,
  onOpenServiceBook,
  onOpenGuide,
  onOpenTrips,
  onOwnership,
}: {
  bmwVisuals: boolean;
  hasTrip: boolean;
  onOpenHistory: () => void;
  onOpenServiceBook: (opener?: HTMLElement) => void;
  onOpenGuide: () => void;
  onOpenTrips: () => void;
  onOwnership: (action: OwnershipAction) => void;
}) {
  return (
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
            onClick={() => onOpenGuide()}
          >
            <span className="row-glyph"><Icon name="bookmark" size={21} /></span>
            <span className="maintenance-row-text">
              <span className="maintenance-row-title">{t("OverviewTab.bmwGuide")}</span>
              <span className="maintenance-meta">{t("OverviewTab.componentsAndCommonIssues")}</span>
            </span>
            <span className="chevron" aria-hidden="true"><ChevronRightIcon size={16} /></span>
          </button>
        )}
        {!hasTrip && (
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
        )}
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
  );
}

export function SuppliesSection({
  isOffline,
  onAddSupply,
  onOwnership,
}: {
  isOffline: boolean;
  onAddSupply: () => void;
  onOwnership: (action: OwnershipAction) => void;
}) {
  return (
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
  );
}

export function TiresDeferredSection({ car, isOffline }: { car: CarResponse; isOffline: boolean }) {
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

  const headingId = "tires-heading";
  // Keep the deep-link scroll target mounted before the lazy chunk loads.
  const placeholder = (
    <section className="section-block deferred-section" aria-labelledby={headingId} aria-busy="true" style={{ minHeight: 230 }}>
      <h2 className="section-title" id={headingId}>{t("OverviewTab.seasonalTires")}</h2>
      <div className="deferred-content" aria-hidden="true"><span /><span /><span /></div>
    </section>
  );
  return (
    <div ref={anchor} data-section={headingId} tabIndex={ready ? undefined : 0} onFocus={() => setReady(true)}>
      {ready ? (
        <Suspense fallback={placeholder}>
          <TireSets car={car} isOffline={isOffline} />
        </Suspense>
      ) : placeholder}
    </div>
  );
}
