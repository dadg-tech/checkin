import { lazy, Suspense, useState } from "react";
import { MaintenanceStatusPill } from "../components/MaintenanceRows.tsx";
import { OilEngineHoursCard } from "../components/OilEngineHoursCard.tsx";
import { ProgressiveVinCard } from "../components/ProgressiveOnboarding.tsx";
import { RecallCampaigns } from "../components/RecallCampaigns.tsx";
import { ServicePredictions } from "../components/ServicePredictions.tsx";
import { formatDateRu } from "../lib/date.ts";
import { t } from "../lib/i18n.ts";
import { clampOilEngineHoursConfig, isEngineOilMaintenanceItem, loadOilEngineHoursConfig, saveOilEngineHoursConfig } from "../lib/oil-engine-hours.ts";
import { useMobile } from "./context.ts";
import { ServiceStatus } from "./ServiceHistory.tsx";

const MileageRadar = lazy(() => import("../components/MileageRadar.tsx")
  .then(m => ({ default: m.MileageRadar })).catch(() => ({ default: () => null })));

export default function ServiceInsights() {
  const { car, user, maintenance, forms, sheets, manageCar, isArchived, isOnline, notify } = useMobile();
  const { maintenanceQuery, issuesQuery, serviceLogsQuery, passport, remindersQuery } = maintenance;
  const items = maintenanceQuery.data?.items ?? [];
  const [oilHours, setOilHours] = useState(() => loadOilEngineHoursConfig(car.id));
  const { dueSoon = true, overdue = true } = user.notifications ?? {};
  const reminders = remindersQuery.data;

  return <div className="grid min-w-0 gap-3">
    {items.some(isEngineOilMaintenanceItem) && <OilEngineHoursCard config={oilHours} onChange={next => {
      const config = clampOilEngineHoursConfig(next);
      saveOilEngineHoursConfig(car.id, config);
      setOilHours(config);
    }} />}
    {manageCar && !isArchived && passport.isSuccess && !passport.data.vin &&
      <ProgressiveVinCard carId={car.id} onOpenPassport={() => sheets.handleOpenCarSheet("passport")} />}
    {maintenanceQuery.data && !maintenanceQuery.isError && isOnline &&
      <ServicePredictions maintenance={maintenanceQuery.data} onOpenItem={forms.openMaintenanceItem} />}
    <RecallCampaigns car={car} passport={passport.data} issues={issuesQuery.data?.items} isOffline={!isOnline} onNotify={notify} />
    <Suspense fallback={null}>
      <MileageRadar car={car} vin={passport.data?.vin} maintenance={maintenanceQuery}
        issues={issuesQuery} logs={serviceLogsQuery} isOffline={!isOnline} onNotify={notify} />
    </Suspense>
    {!isArchived && <section className="auto-section" aria-labelledby="maintenance-reminders-heading">
      <div className="auto-section-title"><h2 id="maintenance-reminders-heading">{t("MaintenanceTab.telegramReminders")}</h2></div>
      {reminders ? <>
        <p>{t(reminders.botConfigured ? "MaintenanceTab.botConfigured" : "MaintenanceTab.botNotConfigured")}</p>
        {!dueSoon && !overdue ? <p>{t("MaintenanceTab.dueDateRemindersAreOffEnableThemIn")}</p>
          : reminders.botConfigured && <>
            {dueSoon !== overdue && <p>{t(dueSoon ? "MaintenanceTab.theBotWillRemindYouBeforeTasksAre" : "MaintenanceTab.theBotWillRemindYouAfterTasksAre")}</p>}
            {!reminders.publicUrlConfigured && <p>{t("MaintenanceTab.taskLinksAreUnavailableInMessages")}</p>}
            <p>{t("MaintenanceTab.sendADashboardPhotoAReceiptOrA")}</p>
          </>}
        {reminders.recentDeliveries.length ? reminders.recentDeliveries.map(delivery => {
          const task = items.find(item => item.id === delivery.maintenanceItemId);
          const content = <>
            <span>{delivery.maintenanceTitle}<small>{t("MaintenanceTab.sent")} {formatDateRu(delivery.sentAt.slice(0, 10))}</small></span>
            <MaintenanceStatusPill status={delivery.stage} />
          </>;
          return task
            ? <button key={delivery.id} type="button" className="auto-row" onClick={() => forms.openMaintenanceItem(task)}>{content}</button>
            : <div key={delivery.id} className="auto-row">{content}</div>;
        }) : <p>{t("MaintenanceTab.noRemindersSentYet")}</p>}
      </> : <ServiceStatus pending={remindersQuery.isFetching} error={remindersQuery.isError} offline={!isOnline}
        retry={() => void remindersQuery.refetch()} />}
    </section>}
  </div>;
}
