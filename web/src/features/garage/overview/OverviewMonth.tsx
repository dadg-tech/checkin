import { useQueryClient } from "@tanstack/react-query";
import { Icon } from "../../../ui/Icon.tsx";
import { getErrorMessage } from "../../../lib/api.ts";
import { useCarScope } from "../../../lib/car-scope.ts";
import { formatMonthRu, shiftMonth } from "../../../lib/date.ts";
import { t } from "../../../lib/i18n.ts";
import { formatWrappableKopecks } from "../../../lib/money.ts";
import { queryKeys, useSummaryQuery, type SummarySnapshot } from "../../../lib/queries.ts";

export function OverviewMonth({ month, summary, error, isOffline, onOpenExpenses, onOpenJournal, onRetry }: {
  month: string;
  summary: SummarySnapshot | undefined;
  error: unknown;
  isOffline: boolean;
  onOpenExpenses: () => void;
  onOpenJournal: () => void;
  onRetry: () => void;
}) {
  const client = useQueryClient();
  const { key } = useCarScope();
  const previousMonth = shiftMonth(month, -1);
  const previous = useSummaryQuery(previousMonth, !isOffline && !error && Boolean(
    summary?.entryCount && summary.availableMonths.includes(previousMonth),
  ));
  const previousTotal = !previous.isError && previous.data?.month === previousMonth && previous.data.entryCount > 0
    ? previous.data.overviewTotalKopecks ?? previous.data.totalKopecks : null;
  const monthLabel = formatMonthRu(month);
  const amount = summary && summary.entryCount > 0
    ? formatWrappableKopecks(summary.overviewTotalKopecks ?? summary.totalKopecks) : null;

  return (
    <section className="section-block overview-month" aria-labelledby="overview-month-heading">
      <div className="section-head flex items-center justify-between gap-2 flex-wrap">
        <h2 id="overview-month-heading" className="section-title">{t("App.expenses")}</h2>
      </div>
      {amount !== null && (
        <button type="button" className="overview-row overview-month-amount" onClick={onOpenExpenses}
          aria-label={`${t("CarHeroCard.monthlyExpenses")}, ${monthLabel}: ${amount}. ${t("App.analytics")}`}>
          <span className="overview-row-copy grid gap-1 min-w-0 wrap-anywhere">
            <span className="overview-caption">{monthLabel}</span>
            <strong className="tnum">{amount}</strong>
          </span>
          <Icon name="next" size={16} weight="bold" />
        </button>
      )}
      {!error && !isOffline && amount !== null && previousTotal !== null && (
        <p className="overview-caption overview-comparison">{t("OverviewTab.previousMonthTotal", {
          month: formatMonthRu(previousMonth), amount: formatWrappableKopecks(previousTotal),
        })}</p>
      )}
      {Boolean(error) || (isOffline && !summary) ? (
        <div className="overview-state grid justify-items-start gap-1 p-2" role="status">
          <p>{isOffline ? t("OverviewTab.recordsUnavailableOffline") : t("OverviewTab.couldNotLoadTransactions")}</p>
          <p className="overview-caption">{isOffline ? t("OverviewTab.yourRecordsWillAppearWhenYouReconnect") : getErrorMessage(error)}</p>
          <button type="button" className="section-action" onClick={isOffline ? onRetry : () => {
            void client.refetchQueries({ queryKey: key(queryKeys.summary(month)), exact: true });
          }}>{t("OverviewTab.retry")}</button>
        </div>
      ) : !summary ? (
        <p className="overview-state overview-caption grid justify-items-start gap-1 p-2" role="status">{t("OverviewTab.loadingTransactions")}</p>
      ) : amount === null ? (
        <div className="overview-state grid justify-items-start gap-1 p-2">
          <p>{t("OverviewTab.noRecordsThisMonth")}</p>
          <button type="button" className="section-action" onClick={onOpenJournal}>{t("OverviewTab.allTransactions")}</button>
        </div>
      ) : null}
    </section>
  );
}
