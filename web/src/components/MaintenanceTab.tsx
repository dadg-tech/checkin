import { t } from "../lib/i18n.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { PartsAppLink } from "./ShopLinks.tsx";
import { ServicePredictions } from "./ServicePredictions.tsx";
import { HealthIndex } from "./HealthIndex.tsx";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";

const MileageRadar = lazy(() =>
  import("./MileageRadar.tsx")
    .then((m) => ({ default: m.MileageRadar }))
    .catch(() => ({ default: () => null })),
);
import { useTabFilter } from "../lib/tab-memory.ts";
import type { UseQueryResult } from "@tanstack/react-query";
import type {
  CarIssue,
  CarPassport,
  CarResponse,
  IssueListResponse,
  MaintenanceItem,
  MaintenanceKind,
  MaintenanceOverviewResponse,
  NotificationSettings,
  PilotBoard,
  RemindersStatusResponse,
  ServiceLog,
  ServiceLogListResponse,
  ServiceZone,
  Warranty,
} from "@shared/types";
import { ServiceLogRow } from "./ExpenseRow.tsx";
import { getErrorMessage } from "../lib/api.ts";
import { isActive } from "../lib/pilot.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { formatOdometerKm } from "../lib/money.ts";
import {
  clampOilEngineHoursConfig,
  isEngineOilMaintenanceItem,
  loadOilEngineHoursConfig,
  saveOilEngineHoursConfig,
  type OilEngineHoursConfig,
} from "../lib/oil-engine-hours.ts";
import type { ZoneSheetState } from "../lib/service-map.ts";
import { useSuppliesQuery, useSymptomsQuery, useWarrantiesQuery } from "../lib/queries.ts";
import { formatSupplyQuantity, SUPPLY_LOCATIONS } from "../lib/supplies.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { BellIcon, ChevronRightIcon, DocumentIcon, Icon, WrenchIcon } from "./Icons.tsx";
import { RecordByline } from "./RecordByline.tsx";
import { MaintenanceItemRow, MaintenanceOdometer, MaintenanceStatusPill, SEVERITY_LABELS } from "./MaintenanceRows.tsx";
import { MaintenanceQuickSetupCard, ProgressiveVinCard } from "./ProgressiveOnboarding.tsx";
import { OilEngineHoursCard } from "./OilEngineHoursCard.tsx";
import { RecallCampaigns } from "./RecallCampaigns.tsx";
import { Warranties } from "./Warranties.tsx";

import { loadServiceMap } from "./bmw/loaders.ts";

const ServiceMap = lazy(loadServiceMap);

const SERVICE_SECTIONS: { kind: MaintenanceKind; title: string; empty: string }[] = [
  { kind: "service", title: t("MaintenanceTab.serviceSchedule"), empty: t("MaintenanceTab.addTheFirstScheduledTask") },
  { kind: "document", title: t("MaintenanceTab.insuranceAndDocuments"), empty: t("MaintenanceTab.addAnInsuranceOrDocumentExpiryDate") },
];

const VISIT_STEPS = [t("MaintenanceTab.symptom"), t("MaintenanceTab.estimate"), t("MaintenanceTab.workshop"), t("MaintenanceTab.logService")];

export interface MaintenanceTabProps {
  car: CarResponse | undefined;
  bmw: boolean;
  isBmw?: boolean;
  showBmwVisuals?: boolean;
  onZoneSheet: (sheet: ZoneSheetState) => void;
  onParts: (zone: ServiceZone) => void;
  onGuide: (section?: "engine" | "transmission") => void;
  onOpenReceipt: (id: number) => void;
  maintenance: UseQueryResult<MaintenanceOverviewResponse>;
  issues: UseQueryResult<IssueListResponse>;
  logs: UseQueryResult<ServiceLogListResponse>;
  reminders: UseQueryResult<RemindersStatusResponse> | null;
  notifications: NotificationSettings;
  isOffline: boolean;
  pilotBoard?: PilotBoard;
  onOrganize: () => void;
  onOpenOdometer: () => void;
  onAddItem: (kind: MaintenanceKind) => void;
  onAddSupply: () => void;
  onOpenItem: (item: MaintenanceItem) => void;
  onComplete: (item: MaintenanceItem) => void;
  onPostpone: (item: MaintenanceItem) => void;
  onAddIssue: () => void;
  onOpenInspections: () => void;
  onOpenSymptoms: () => void;
  onOpenIssue: (issue: CarIssue) => void;
  onResolve: (issue: CarIssue) => void;
  onOpenServiceLog: (log: ServiceLog) => void;
  onOpenServiceBook: (opener: HTMLElement) => void;
  autoOpenPlan?: boolean;
  passport?: CarPassport;
  passportLoaded?: boolean;
  onOpenLastOrder?: () => void;
  onOpenPassport?: () => void;
  onNotify: (message: string) => void;
}

function QueryContent({
  query,
  isOffline,
  children,
}: {
  query: UseQueryResult<unknown>;
  isOffline: boolean;
  children: ReactNode;
}) {
  if (query.data !== undefined) {
    return children;
  }
  if (isOffline || query.isError) {
    return (
      <div className="maintenance-query-state" role="status">
        <span>{isOffline ? t("MaintenanceTab.recordsUnavailableOffline") : getErrorMessage(query.error)}</span>
        {isOffline ? null : <button className="section-action" type="button" onClick={() => void query.refetch()}>{t("MaintenanceTab.retry")}</button>}
      </div>
    );
  }
  return <p className="maintenance-empty" role="status">{t("MaintenanceTab.loading")}</p>;
}

export function MaintenanceTab(props: MaintenanceTabProps) {
  const [view, setView] = useTabFilter("maintenanceView", "schedule");
  const mapButton = useRef<HTMLButtonElement>(null);
  const bmwMode = props.isBmw ?? props.bmw;
  const showMap = view === "map";

  useEffect(() => {
    if (props.autoOpenPlan) {
      setView("schedule");
    }
  }, [props.autoOpenPlan, setView]);

  function openMap() {
    setView("map");
    mapButton.current?.focus({ preventScroll: true });
    mapButton.current?.scrollIntoView({ block: "start" });
  }

  return (
    <div className="maintenance-tab">
      <div className="mini-seg" role="group" aria-label={t("MaintenanceTab.serviceSection")}>
        <button type="button" aria-pressed={!showMap && view !== "stock"} onClick={() => setView("schedule")}>{t("MaintenanceTab.service")}</button>
        <button type="button" ref={mapButton} aria-pressed={showMap} onClick={() => setView("map")}>{t("MaintenanceTab.byPart")}</button>
        <button type="button" aria-pressed={view === "stock"} onClick={() => setView("stock")}>{t("MaintenanceTab.inStock")}</button>
      </div>
      {showMap && props.car ? (
        <Suspense fallback={<p role="status">{t("MaintenanceTab.loadingMap")}</p>}>
          <ServiceMap {...props} car={props.car} isBmw={bmwMode} />
        </Suspense>
      ) : view === "stock" ? (
        <SupplyList isOffline={props.isOffline} onAddSupply={props.onAddSupply} />
      ) : <MaintenanceSchedule {...props} onOpenMap={openMap} />}
    </div>
  );
}

function SupplyList({ isOffline, onAddSupply }: Pick<MaintenanceTabProps, "isOffline" | "onAddSupply">) {
  const { readOnly } = useGarageAccess();
  const supplies = useSuppliesQuery();
  const { carId } = useCarScope();
  const items = supplies.data?.items ?? [];
  const referenceYear = Number(todayIso().slice(0, 4));

  return (
    <section className="section-block" aria-labelledby="supplies-heading">
      <div className="section-head">
        <h2 className="section-title" id="supplies-heading">{t("MaintenanceTab.supplies")}</h2>
        <button className="section-action" type="button" aria-label={t("MaintenanceTab.addSupply")} disabled={readOnly} onClick={onAddSupply}>{t("MaintenanceTab.add")}</button>
      </div>
      <div className="ios-group">
        <QueryContent query={supplies} isOffline={isOffline}>
          {items.length ? items.map((supply) => (
            <div key={supply.id} className="ios-row static">
              <span className="maintenance-row-text">
                <span className="maintenance-row-title">{supply.name}</span>
                <span className="maintenance-meta">
                  {SUPPLY_LOCATIONS[supply.location]} {t("MaintenanceTab.purchased")} {formatDateRu(supply.purchaseDate, referenceYear)}
                  {supply.expenseId !== null ? t("MaintenanceTab.expensed") : ""}
                </span>
              </span>
              <strong className="tnum">{formatSupplyQuantity(supply)}</strong>
              {supply.quantity <= 0 && <PartsAppLink carId={carId} tab="parts">{t("MaintenanceTab.buyMore")}</PartsAppLink>}
            </div>
          )) : (
            <p className="maintenance-empty">{readOnly ? t("MaintenanceTab.noSuppliesYet") : t("MaintenanceTab.addOilFiltersOrOtherSuppliesToUse")}</p>
          )}
        </QueryContent>
      </div>
    </section>
  );
}

function MaintenanceSchedule({
  car,
  bmw,
  onOpenMap,
  maintenance,
  issues,
  logs,
  reminders,
  notifications,
  isOffline,
  pilotBoard,
  onOrganize,
  onOpenOdometer,
  onAddItem,
  onOpenItem,
  onComplete,
  onPostpone,
  onAddIssue,
  onOpenInspections,
  onOpenSymptoms,
  onOpenIssue,
  onResolve,
  onOpenServiceLog,
  onOpenServiceBook,
  autoOpenPlan,
  passport,
  passportLoaded,
  onOpenLastOrder,
  onOpenPassport,
  onNotify,
}: MaintenanceTabProps & { onOpenMap: () => void }) {
  const items = maintenance.data?.items ?? [];
  const active = pilotBoard?.requests.filter(isActive) ?? [];
  const activeService = active.filter((request) => request.kind === "maintenance" || request.kind === "issue");
  const hasServicePartner = Boolean(pilotBoard?.partners.some((partner) => partner.kind === "service"));
  const overdueItems = items.filter((item) => item.status === "overdue");
  const upcoming = items.filter((item) => item.status === "due_soon");
  const serviceOverdue = overdueItems.filter((item) => item.kind === "service");
  const serviceUpcoming = upcoming.filter((item) => item.kind === "service");
  const openIssues = issues.data?.items.filter((issue) => issue.status === "open") ?? [];
  const symptoms = useSymptomsQuery();
  const symptomCount = symptoms.data?.items.length ?? 0;
  const logItems = logs.data?.items ?? [];
  const hasVisit = activeService.length > 0 || openIssues.length > 0 || symptomCount > 0
    || serviceOverdue.length > 0 || serviceUpcoming.length > 0;
  const reportedVisit = activeService.some((request) => request.state === "reported");
  const bookedVisit = activeService.some((request) => request.state === "booked");
  const recordedVisit = activeService.length === 0 && logItems.some((log) =>
    log.kind !== "document" && openIssues.some((issue) => issue.id === log.issueId));
  const visitStep = reportedVisit || recordedVisit ? 3 : bookedVisit ? 2 : activeService.length > 0 ? 1 : 0;
  const warranties = useWarrantiesQuery();
  const byLog = new Map<number, Warranty[]>();
  for (const warranty of warranties.data?.items ?? []) {
    if ("serviceLogId" in warranty) {
      const list = byLog.get(warranty.serviceLogId) ?? [];
      list.push(warranty);
      byLog.set(warranty.serviceLogId, list);
    }
  }
  const { canChangeRecord, manageCar, readOnly } = useGarageAccess();
  const { dueSoon = true, overdue = true } = notifications ?? {};
  const referenceYear = Number(todayIso().slice(0, 4));
  const [oilHoursConfig, setOilHoursConfig] = useState<OilEngineHoursConfig>(() =>
    loadOilEngineHoursConfig(car?.id ?? 0),
  );
  const carOdometerKm = car?.odometerKm ?? maintenance.data?.odometerKm;
  const hasOilItems = items.some(isEngineOilMaintenanceItem);

  useEffect(() => {
    if (car) {
      setOilHoursConfig(loadOilEngineHoursConfig(car.id));
    }
  }, [car?.id]);

  function updateOilHoursConfig(next: OilEngineHoursConfig) {
    const clamped = clampOilEngineHoursConfig(next);
    setOilHoursConfig(clamped);
    if (car) {
      saveOilEngineHoursConfig(car.id, clamped);
    }
  }

  return (
    <>
      <section className="maintenance-agenda" aria-label={t("MaintenanceTab.upcomingAndOverdue")}>
        <div className="ios-group maintenance-summary">
          <div className="maintenance-odometer">
            <span className="row-glyph"><Icon name="gauge" size={23} /></span>
            <MaintenanceOdometer
              odometerKm={car?.odometerKm ?? maintenance.data?.odometerKm}
              odometerUpdatedAt={car ? car.odometerUpdatedAt : maintenance.data?.odometerUpdatedAt}
            />
            <button type="button" className="maintenance-action primary" disabled={!car || readOnly} onClick={onOpenOdometer}>
              {t("MaintenanceTab.updateMileage")}
            </button>
          </div>
          {car && hasOilItems ? (
            <OilEngineHoursCard config={oilHoursConfig} onChange={updateOilHoursConfig} />
          ) : null}
          <QueryContent query={maintenance} isOffline={isOffline}>
            {!items.length && (
              !readOnly && car ? (
                <MaintenanceQuickSetupCard
                  car={car}
                  autoOpen={autoOpenPlan}
                  onOpenLastOrder={onOpenLastOrder}
                  onSaved={onNotify}
                />
              ) : (
                <p className="maintenance-empty">
                  {t("MaintenanceTab.theOwnerHasNotSetUpAService")}
                </p>
              )
            )}
          </QueryContent>
        </div>
        {manageCar && car && !car.archivedAt && passportLoaded && !passport?.vin && onOpenPassport && (
          <ProgressiveVinCard carId={car.id} onOpenPassport={onOpenPassport} />
        )}
        <HealthIndex maintenance={maintenance} issues={issues} isOffline={isOffline}
          onOpenIssue={onOpenIssue} onOpenItem={onOpenItem} onAddItem={onAddItem}
          onOpenOdometer={onOpenOdometer} onOpenInspections={onOpenInspections} />
        {maintenance.data && !maintenance.isError && !isOffline && (
          <ServicePredictions maintenance={maintenance.data} onOpenItem={onOpenItem} />
        )}
        {hasVisit && (
          <section className="ios-group maintenance-visit" aria-labelledby="maintenance-visit-heading">
            <h2 id="maintenance-visit-heading">{t("MaintenanceTab.activeVisit")}</h2>
            <ol className="maintenance-visit-steps" role="list" aria-label={t("MaintenanceTab.visitSteps")}>
              {VISIT_STEPS.map((step, i) => (
                <li key={step} aria-current={i === visitStep ? "step" : undefined}
                  data-state={i < visitStep || recordedVisit ? "done" : i === visitStep ? "current" : "pending"}>
                  <span className="maintenance-visit-dot" aria-hidden="true" />
                  {step}
                  {(i < visitStep || recordedVisit) && <span className="sr-only"> {t("MaintenanceTab.completed")}</span>}
                </li>
              ))}
            </ol>
            <div className="maintenance-actions maintenance-visit-actions">
              <button type="button" className="maintenance-action" onClick={onOpenSymptoms}>{t("MaintenanceTab.symptoms")}</button>
              {pilotBoard && (activeService.length > 0 || hasServicePartner) ? (
                <button type="button" className="maintenance-action" onClick={onOrganize}>
                  {activeService.length > 0 ? t("MaintenanceTab.requests") : t("MaintenanceTab.bookService")}
                </button>
              ) : onOpenLastOrder && (
                <button type="button" className="maintenance-action" onClick={onOpenLastOrder}>{t("MaintenanceTab.workOrder")}</button>
              )}
              <button type="button" className="maintenance-action" onClick={(event) => onOpenServiceBook(event.currentTarget)}>
                {t("MaintenanceTab.openServiceBook")}
              </button>
            </div>
          </section>
        )}
        {car && (
          <RecallCampaigns
            key={car.id}
            car={car}
            passport={passport}
            issues={issues.data?.items}
            isOffline={isOffline}
            onNotify={onNotify}
          />
        )}
        {car && (
          <Suspense fallback={null}>
            <MileageRadar
              car={car}
              vin={passport?.vin}
              maintenance={maintenance}
              issues={issues}
              logs={logs}
              isOffline={isOffline}
              onNotify={onNotify}
            />
          </Suspense>
        )}
        {[overdueItems, upcoming].map((group) => {
          const first = group[0];
          if (!first) return null;
          return (
            <div key={first.status} className="maintenance-next ios-group">
              <h2 className="maintenance-deadline tnum">
                <MaintenanceStatusPill status={first.status} count={group.length} />
              </h2>
              {group.map((item) => (
                <MaintenanceItemRow
                  key={item.id}
                  item={item}
                  grouped
                  oilHoursConfig={oilHoursConfig}
                  carOdometerKm={carOdometerKm}
                  onOpen={onOpenItem}
                  onComplete={onComplete}
                  onPostpone={onPostpone}
                />
              ))}
            </div>
          );
        })}
      </section>

      {pilotBoard ? (
        <div className="ios-group">
          <button type="button" className="ios-row maintenance-row-main" onClick={onOrganize}>
            <span className="row-glyph"><WrenchIcon /></span>
            <span className="maintenance-row-text">
              <span className="maintenance-row-title">{pilotBoard.partners.length ? t("MaintenanceTab.planService") : t("MaintenanceTab.myRequests")}</span>
              <span className="maintenance-meta">{active.some((r) => r.state === "reported") ? t("MaintenanceTab.reviewWorkOrder")
                : active.length ? t("MaintenanceTab.activeRequestsLength", { length: active.length }) : t("MaintenanceTab.kazanServicesPartsAndCare")}</span>
            </span>
            <span className="chevron"><ChevronRightIcon /></span>
          </button>
        </div>
      ) : null}

      <div className="ios-group maintenance-tools">
        <button type="button" className="ios-row maintenance-row-main" onClick={onOpenInspections}>
          <span className="row-glyph"><Icon name="checklist" /></span>
          <span className="maintenance-row-text">
            <span className="maintenance-row-title">{t("MaintenanceTab.inspectionChecklists")}</span>
            <span className="maintenance-meta">{t("MaintenanceTab.seasonalPreparationAndHistory")}</span>
          </span>
          <span className="chevron"><ChevronRightIcon /></span>
        </button>
        <button type="button" className="ios-row maintenance-row-main" onClick={onOpenSymptoms}>
          <span className="row-glyph"><Icon name="waveform" /></span>
          <span className="maintenance-row-text">
            <span className="maintenance-row-title">{t("MaintenanceTab.symptomLog")}</span>
            <span className="maintenance-meta">{t("MaintenanceTab.soundsAndNotesForTheWorkshop")}</span>
          </span>
          <span className="chevron"><ChevronRightIcon /></span>
        </button>
      </div>

      <div className="maintenance-grid">
        <div className="maintenance-col">
      {SERVICE_SECTIONS.map(({ kind, title, empty }) => {
        const entries = items.filter((item) => item.kind === kind && item.status === "ok");
        const showHint = maintenance.data && !items.some((item) => item.kind === kind);
        return (
          <section key={kind} className="section-block" aria-labelledby={`maintenance-${kind}-heading`}>
            <div className="section-head">
              <h2 className="section-title" id={`maintenance-${kind}-heading`}>{kind === "service" ? <WrenchIcon size={21} /> : <DocumentIcon size={21} />}{title}</h2>
              <button type="button" className="section-action" aria-label={t("MaintenanceTab.addTitle", { title: title })} disabled={readOnly} onClick={() => onAddItem(kind)}>{t("MaintenanceTab.add")}</button>
            </div>
            {(entries.length > 0 || showHint) && (
              <div className="ios-group">
                {entries.map((item) => (
                  <MaintenanceItemRow
                    key={item.id}
                    item={item}
                    oilHoursConfig={oilHoursConfig}
                    carOdometerKm={carOdometerKm}
                    onOpen={onOpenItem}
                  />
                ))}
                {showHint && <p className="maintenance-empty">{readOnly ? t("MaintenanceTab.noRecordsYet") : empty}</p>}
              </div>
            )}
          </section>
        );
      })}
          <Warranties onNotify={onNotify} reminders={dueSoon && reminders?.data?.botConfigured} />
        </div>

        <div className="maintenance-col">
          <section className="section-block" aria-labelledby="maintenance-issues-heading">
        <div className="section-head">
          <h2 className="section-title" id="maintenance-issues-heading"><Icon name="alert" />{t("MaintenanceTab.openIssues")}</h2>
          <button type="button" className="section-action" disabled={readOnly} onClick={onAddIssue}>{t("MaintenanceTab.issue")}</button>
        </div>
        <div className="ios-group">
          <QueryContent query={issues} isOffline={isOffline}>
            {openIssues.length ? openIssues.map((issue) => (
              <div className="maintenance-row" key={issue.id}>
                <button type="button" className="ios-row maintenance-row-main" onClick={() => onOpenIssue(issue)}>
                  <span className="maintenance-row-text">
                    <span className="maintenance-row-title">{issue.title}</span>
                    <span className="maintenance-meta">
                      {formatDateRu(issue.reportedDate, referenceYear)}
                      {issue.reportedOdometerKm !== null ? ` · ${formatOdometerKm(issue.reportedOdometerKm)}` : ""}
                    </span>
                    <RecordByline author={issue.createdBy} />
                  </span>
                  <span className="maintenance-badge" data-level={issue.severity}>{SEVERITY_LABELS[issue.severity]}</span>
                  <span className="chevron"><ChevronRightIcon /></span>
                </button>
                {canChangeRecord(issue.createdBy) ? (
                <div className="maintenance-actions maintenance-row-actions">
                  <button type="button" className="maintenance-action" aria-label={t("MaintenanceTab.closeTitle", { title: issue.title })} onClick={() => onResolve(issue)}>{t("MaintenanceTab.close")}</button>
                </div>
                ) : null}
              </div>
            )) : <p className="maintenance-empty">{t("MaintenanceTab.noOpenIssues")}</p>}
          </QueryContent>
        </div>
      </section>

      <section className="section-block maintenance-history" aria-labelledby="maintenance-history-heading">
        <div className="section-head">
          <h2 className="section-title" id="maintenance-history-heading"><Icon name="history" />{t("MaintenanceTab.repairAndServiceHistory")}</h2>
          <button
            type="button"
            className="section-action"
            onClick={(event) => onOpenServiceBook(event.currentTarget)}
          >
            {t("MaintenanceTab.serviceBook")}
          </button>
        </div>
        <div className="ios-group">
          {bmw && (
            <button type="button" className="ios-row maintenance-row-main" onClick={onOpenMap}>
              <span className="row-glyph"><Icon name="layers" /></span>
              <span className="maintenance-row-text">
                <span className="maintenance-row-title">{t("MaintenanceTab.bmwPartsMap")}</span>
                <span className="maintenance-meta">{t("MaintenanceTab.workReceiptsAnd3DXRay")}</span>
              </span>
              <span className="chevron"><ChevronRightIcon /></span>
            </button>
          )}
          <QueryContent query={logs} isOffline={isOffline}>
            {logItems.length ? logItems.map((log) => (
              <ServiceLogRow key={log.id} log={log} warranties={byLog.get(log.id)} referenceYear={referenceYear} onSelect={onOpenServiceLog} />
            )) : <p className="maintenance-empty">{t("MaintenanceTab.completedWorkWillAppearHere")}</p>}
          </QueryContent>
        </div>
      </section>

      {reminders ? (
      <section className="section-block" aria-labelledby="maintenance-reminders-heading">
        <div className="section-head">
          <h2 className="section-title" id="maintenance-reminders-heading"><BellIcon size={21} />{t("MaintenanceTab.telegramReminders")}</h2>
        </div>
        <div className="ios-group">
          <QueryContent query={reminders} isOffline={isOffline}>
            {reminders.data ? (
              <>
                <div className="maintenance-reminder">
                  <div className="maintenance-detail">
                    <span className="row-glyph"><BellIcon /></span>
                    <strong>{reminders.data.botConfigured ? t("MaintenanceTab.botConfigured") : t("MaintenanceTab.botNotConfigured")}</strong>
                  </div>
                  {!dueSoon && !overdue ? (
                    <span className="maintenance-meta">{t("MaintenanceTab.dueDateRemindersAreOffEnableThemIn")}</span>
                  ) : reminders.data.botConfigured ? (
                    <>
                      {dueSoon !== overdue ? (
                        <span className="maintenance-meta">
                          {dueSoon ? t("MaintenanceTab.theBotWillRemindYouBeforeTasksAre") : t("MaintenanceTab.theBotWillRemindYouAfterTasksAre")}
                        </span>
                      ) : null}
                      {!reminders.data.publicUrlConfigured ? <span className="maintenance-meta">{t("MaintenanceTab.taskLinksAreUnavailableInMessages")}</span> : null}
                      <span className="maintenance-meta">
                        {t("MaintenanceTab.sendADashboardPhotoAReceiptOrA")}
                      </span>
                    </>
                  ) : null}
                </div>
                {reminders.data.recentDeliveries.length ? reminders.data.recentDeliveries.map((delivery) => {
                  const item = items.find((entry) => entry.id === delivery.maintenanceItemId);
                  const content = (
                    <>
                      <span className="maintenance-row-text">
                        <span className="maintenance-row-title">{delivery.maintenanceTitle}</span>
                        <span className="maintenance-meta">{t("MaintenanceTab.sent")} {formatDateRu(delivery.sentAt.slice(0, 10), referenceYear)}</span>
                      </span>
                      <MaintenanceStatusPill status={delivery.stage} />
                    </>
                  );
                  return (
                    <div className="maintenance-row" key={delivery.id}>
                      {item ? (
                        <button type="button" className="ios-row maintenance-row-main" onClick={() => onOpenItem(item)}>{content}</button>
                      ) : <div className="ios-row static maintenance-row-main">{content}</div>}
                    </div>
                  );
                }) : <p className="maintenance-empty">{t("MaintenanceTab.noRemindersSentYet")}</p>}
              </>
            ) : null}
          </QueryContent>
        </div>
      </section>
      ) : null}
        </div>
      </div>
    </>
  );
}
