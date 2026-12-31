import { t } from "../../../lib/i18n.ts";
import { todayIso } from "../../../lib/date.ts";
import type { Warranty } from "@shared/types";
import { useWarrantiesQuery } from "../../../lib/queries.ts";
import { Icon } from "../../../ui/Icon.tsx";
import { ServiceLogRow } from "../../../components/ExpenseRow.tsx";
import { Warranties } from "../../../components/Warranties.tsx";
import type { MaintenanceTabProps } from "../../../components/maintenance-tab-types.ts";
import { QueryContent } from "./MaintenanceTabShared.tsx";

export function MaintenanceHistoryView({
  logs,
  reminders,
  notifications,
  isOffline,
  onOpenServiceLog,
  onOpenLastOrder,
  onOpenServiceBook,
  onNotify,
}: MaintenanceTabProps) {
  const { dueSoon = true } = notifications ?? {};
  const referenceYear = Number(todayIso().slice(0, 4));
  const logItems = logs.data?.items ?? [];
  const warranties = useWarrantiesQuery();
  const byLog = new Map<number, Warranty[]>();
  for (const warranty of warranties.data?.items ?? []) {
    if ("serviceLogId" in warranty) {
      const list = byLog.get(warranty.serviceLogId) ?? [];
      list.push(warranty);
      byLog.set(warranty.serviceLogId, list);
    }
  }

  return (
    <div className="maintenance-view maintenance-history-view">
      <div className="maintenance-grid">
        <div className="maintenance-col">
          <section className="section-block maintenance-history" aria-labelledby="maintenance-history-heading">
            <div className="section-head flex items-center justify-between gap-2 flex-wrap">
              <h2 className="section-title" id="maintenance-history-heading"><Icon name="history" />{t("MaintenanceTab.repairAndServiceHistory")}</h2>
            </div>
            <div className="ios-group">
              <QueryContent query={logs} isOffline={isOffline}>
                {logItems.length ? logItems.map((log) => (
                  <ServiceLogRow key={log.id} log={log} warranties={byLog.get(log.id)} referenceYear={referenceYear} onSelect={onOpenServiceLog} />
                )) : <p className="maintenance-empty">{t("MaintenanceTab.completedWorkWillAppearHere")}</p>}
              </QueryContent>
            </div>
          </section>
        </div>

        <div className="maintenance-col">
          <div className="ios-group maintenance-links">
            {onOpenLastOrder && (
              <button type="button" className="ios-row maintenance-row-main" onClick={onOpenLastOrder}>
                <span className="row-glyph"><Icon name="receipt" /></span>
                <span className="maintenance-row-text grid gap-1 min-w-0">
                  <span className="maintenance-row-title">{t("MaintenanceTab.workOrder")}</span>
                  <span className="maintenance-meta">{t("MaintenanceTab.workOrderHint")}</span>
                </span>
                <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
              </button>
            )}
            <button
              type="button"
              className="ios-row maintenance-row-main"
              onClick={(event) => onOpenServiceBook(event.currentTarget)}
            >
              <span className="row-glyph"><Icon name="document" size={18} /></span>
              <span className="maintenance-row-text grid gap-1 min-w-0">
                <span className="maintenance-row-title">{t("MaintenanceTab.serviceBook")}</span>
                <span className="maintenance-meta">{t("MaintenanceTab.serviceBookHint")}</span>
              </span>
              <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
            </button>
          </div>
          <Warranties onNotify={onNotify} reminders={dueSoon && reminders?.data?.botConfigured} />
        </div>
      </div>
    </div>
  );
}
