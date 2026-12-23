import { lazy, Suspense, useEffect, useState } from "react";
import { t } from "../../../lib/i18n.ts";
import { ServicePredictions } from "../../../components/ServicePredictions.tsx";
import { useGarageAccess } from "../../../lib/garage-access.tsx";
import { todayIso, formatDateRu } from "../../../lib/date.ts";
import {
  clampOilEngineHoursConfig,
  isEngineOilMaintenanceItem,
  loadOilEngineHoursConfig,
  saveOilEngineHoursConfig,
  type OilEngineHoursConfig,
} from "../../../lib/oil-engine-hours.ts";
import { BellIcon, DocumentIcon, Icon, WrenchIcon } from "../../../components/Icons.tsx";
import { MaintenanceItemRow, MaintenanceOdometer, MaintenanceStatusPill } from "../../../components/MaintenanceRows.tsx";
import { MaintenanceQuickSetupCard, ProgressiveVinCard } from "../../../components/ProgressiveOnboarding.tsx";
import { OilEngineHoursCard } from "../../../components/OilEngineHoursCard.tsx";
import { RecallCampaigns } from "../../../components/RecallCampaigns.tsx";
import type { MaintenanceTabProps } from "../../../components/MaintenanceTab.tsx";
import { QueryContent, SERVICE_SECTIONS } from "./MaintenanceTabShared.tsx";

const MileageRadar = lazy(() =>
  import("../../../components/MileageRadar.tsx")
    .then((m) => ({ default: m.MileageRadar }))
    .catch(() => ({ default: () => null })),
);

export function MaintenancePlanView({
  car,
  maintenance,
  issues,
  logs,
  reminders,
  notifications,
  isOffline,
  onOpenOdometer,
  onAddItem,
  onOpenItem,
  onComplete,
  onPostpone,
  autoOpenPlan,
  passport,
  passportLoaded,
  onOpenLastOrder,
  onOpenPassport,
  onNotify,
}: MaintenanceTabProps) {
  const { manageCar, readOnly } = useGarageAccess();
  const { dueSoon = true, overdue = true } = notifications ?? {};
  const referenceYear = Number(todayIso().slice(0, 4));
  const items = maintenance.data?.items ?? [];
  const overdueItems = items.filter((item) => item.status === "overdue");
  const upcoming = items.filter((item) => item.status === "due_soon");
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
        {maintenance.data && !maintenance.isError && !isOffline && (
          <ServicePredictions maintenance={maintenance.data} onOpenItem={onOpenItem} />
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
        </div>

        <div className="maintenance-col">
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
