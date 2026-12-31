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
import { Icon } from "../../../ui/Icon.tsx";
import { MaintenanceItemRow, MaintenanceOdometer, MaintenanceStatusPill } from "../../../components/MaintenanceRows.tsx";
import { MaintenanceQuickSetupCard, ProgressiveVinCard } from "../../../components/ProgressiveOnboarding.tsx";
import { OilEngineHoursCard } from "../../../components/OilEngineHoursCard.tsx";
import { RecallCampaigns } from "../../../components/RecallCampaigns.tsx";
import { RecommendationsPanel } from "../../../components/RecommendationsPanel.tsx";
import type { MaintenanceTabProps } from "../../../components/maintenance-tab-types.ts";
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
  onOpenTires,
  onAddItem,
  onOpenItem,
  onComplete,
  onPostpone,
  autoOpenPlan,
  defaultUnknownHistory,
  passport,
  passportLoaded,
  onOpenLastOrder,
  onOpenPassport,
  onNotify,
  highIssueCount,
  onShowIssues,
}: MaintenanceTabProps & { highIssueCount: number; onShowIssues: () => void }) {
  const { manageCar, canWriteNonFuel } = useGarageAccess();
  const writable = canWriteNonFuel && !car?.archivedAt;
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
    <div className="maintenance-view">
      <div className="maintenance-grid">
        <div className="maintenance-col">
          <section className="section-block" aria-labelledby="maintenance-priority-heading">
            <div className="section-head flex items-center justify-between gap-2 flex-wrap">
              <h2 className="section-title" id="maintenance-priority-heading">{t("MaintenanceTab.upcomingAndOverdue")}</h2>
            </div>
            {highIssueCount > 0 && (
              <div className="ios-group">
                <button type="button" className="ios-row maintenance-row-main maintenance-priority-issue" onClick={onShowIssues}>
                  <span className="row-glyph"><Icon name="alert" /></span>
                  <span className="maintenance-row-text grid gap-1 min-w-0">
                    <span className="maintenance-row-title">{t("MaintenanceTab.urgentIssues", { count: highIssueCount })}</span>
                  </span>
                  <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
                </button>
              </div>
            )}
            <QueryContent query={maintenance} isOffline={isOffline}>
              {overdueItems.length === 0 && upcoming.length === 0 && highIssueCount === 0 && maintenance.data && (
                <p className="maintenance-empty maintenance-priority-empty">{t("MaintenanceTab.noUpcomingWork")}</p>
              )}
            </QueryContent>
            {[overdueItems, upcoming].map((group) => {
              const first = group[0];
              if (!first) return null;
              return (
                <div key={first.status} className="maintenance-deadlines grid gap-2 min-w-0">
                  <h3 className="maintenance-deadline tnum">
                    <MaintenanceStatusPill status={first.status} count={group.length} />
                  </h3>
                  <div className="maintenance-next ios-group">
                    {group.map((item) => (
                      <MaintenanceItemRow
                        key={item.id}
                        item={item}
                        grouped
                        oilHoursConfig={oilHoursConfig}
                        carOdometerKm={carOdometerKm}
                        onOpen={onOpenItem}
                        onComplete={writable && !isOffline ? onComplete : undefined}
                        onPostpone={writable && !isOffline ? onPostpone : undefined}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </section>

          <RecommendationsPanel
            plannedIds={new Set(items.map(item => item.id))}
            onOpenTires={onOpenTires}
            writable={manageCar && writable && !isOffline}
            isOffline={isOffline}
            currency={car?.currency}
            onOpenMaintenance={(id) => {
              const item = items.find((candidate) => candidate.id === id);
              if (item) onOpenItem(item);
            }}
            onOpenOdometer={onOpenOdometer}
            onOpenPassport={onOpenPassport}
          />

          <div className="ios-group maintenance-summary">
            <div className="maintenance-odometer">
              <span className="row-glyph"><Icon name="gauge" size={23} /></span>
              <MaintenanceOdometer
                odometerKm={car?.odometerKm ?? maintenance.data?.odometerKm}
                odometerUpdatedAt={car ? car.odometerUpdatedAt : maintenance.data?.odometerUpdatedAt}
              />
              {writable && <button type="button" className="maintenance-action primary" disabled={!car} onClick={onOpenOdometer}>
                {t("MaintenanceTab.updateMileage")}
              </button>}
            </div>
            {writable && car && <MaintenanceQuickSetupCard
              key={car.id}
              car={car}
              allowSetup={Boolean(maintenance.data && !items.length && !isOffline)}
              autoOpen={autoOpenPlan}
              defaultUnknownHistory={defaultUnknownHistory}
              onOpenLastOrder={onOpenLastOrder}
              onSaved={onNotify}
            />}
            {maintenance.data && !items.length && (!writable || isOffline || !car) && (
              <p className="maintenance-empty">
                {t(isOffline ? "MaintenanceTab.noRecordsYet" : "MaintenanceTab.theOwnerHasNotSetUpAService")}
              </p>
            )}
          </div>
          {SERVICE_SECTIONS.map(({ kind, title, empty }) => {
            const entries = items.filter((item) => item.kind === kind && item.status === "ok");
            const showHint = maintenance.data && !items.some((item) => item.kind === kind);
            if (!writable && !entries.length && !showHint) return null;
            return (
              <section key={kind} className="section-block" aria-labelledby={`maintenance-${kind}-heading`}>
                <div className="section-head flex items-center justify-between gap-2 flex-wrap">
                  <h2 className="section-title" id={`maintenance-${kind}-heading`}>{kind === "service" ? <Icon name="service" size={21} /> : <Icon name="document" size={21} />}{title}</h2>
                  {writable && <button type="button" className="section-action" aria-label={t("MaintenanceTab.addTitle", { title: title })} disabled={isOffline} onClick={() => onAddItem(kind)}>{t("MaintenanceTab.add")}</button>}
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
                    {showHint && <p className="maintenance-empty">{writable && !isOffline ? empty : t("MaintenanceTab.noRecordsYet")}</p>}
                  </div>
                )}
              </section>
            );
          })}
        </div>

        <div className="maintenance-col">
          {car && hasOilItems && <OilEngineHoursCard config={oilHoursConfig} onChange={updateOilHoursConfig} />}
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
          {reminders ? (
            <section className="section-block" aria-labelledby="maintenance-reminders-heading">
              <div className="section-head flex items-center justify-between gap-2 flex-wrap">
                <h2 className="section-title" id="maintenance-reminders-heading"><Icon name="bell" size={21} />{t("MaintenanceTab.telegramReminders")}</h2>
              </div>
              <div className="ios-group">
                <QueryContent query={reminders} isOffline={isOffline}>
                  {reminders.data ? (
                    <>
                      <div className="maintenance-reminder">
                        <div className="maintenance-detail">
                          <span className="row-glyph"><Icon name="bell" size={18} /></span>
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
                            <span className="maintenance-row-text grid gap-1 min-w-0">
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
    </div>
  );
}
