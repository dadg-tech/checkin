import { Fragment, useId, useMemo, useState } from "react";
import type { MaintenanceItem } from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import { getErrorMessage } from "../lib/api.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { optionalCostRubles } from "../lib/maintenance.ts";
import { formatDateRu } from "../lib/date.ts";
import { t } from "../lib/i18n.ts";
import { formatWrappableKopecks as money, ledgerLabel } from "../lib/money.ts";
import { useOdometerQuery, useUpdateMaintenanceItemMutation, type useTemplatesQuery } from "../lib/queries.ts";
import { useMobile } from "./context.ts";
import { buildHomeReserve, type HomeReserveEntry, type HomeReserveInput } from "./home-reserve.ts";
import { Glyph } from "./ui.tsx";
import "./HomeReserve.css";

const reserveLink = "home-reserve-link inline-flex min-h-tap max-w-full flex-none items-center justify-center wrap-anywhere";
const stateCopy = "home-reserve-state-copy flex min-w-0 flex-[1_1_160px] items-center gap-2";
const stateRow = "home-reserve-state flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-2";
const reserveRow = "home-reserve-row flex min-h-tap w-full items-center gap-2 text-start";

interface HomeReserveProps {
  compact?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  templateQuery: ReturnType<typeof useTemplatesQuery>;
  serverForecast?: HomeReserveInput["serverForecast"];
  summaryPending?: boolean;
  onRetrySummary?: () => void;
  today: string;
  hasMileage: boolean;
  staleMileage: boolean;
}

function ReservePrice({ item }: { item: MaintenanceItem }) {
  const { isOnline } = useMobile();
  const update = useUpdateMaintenanceItemMutation();
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const label = t("HomeReserve.setPrice");
  if (value == null) {
    return <button className={reserveLink} type="button" aria-label={`${label} · ${item.title}`}
      onClick={() => setValue("")}>{label}</button>;
  }
  return <form className="home-reserve-price flex w-full flex-wrap gap-2 pb-2" onSubmit={event => {
    event.preventDefault();
    if (!isOnline || update.isPending) return;
    const result = optionalCostRubles.safeParse(value);
    if (!result.success || result.data == null) {
      setError(t("maintenance.enterAnAmountWithUpToTwoDecimal"));
      return;
    }
    update.mutate({ id: item.id, body: { expectedAmountKopecks: result.data } }, {
      onSuccess: () => setValue(null),
      onError: err => setError(getErrorMessage(err)),
    });
  }}>
    <input aria-label={ledgerLabel(t("MaintenanceItemSheet.expectedCost"))} placeholder={ledgerLabel(t("HomeReserve.price"))}
      inputMode="decimal" value={value} disabled={update.isPending} onChange={event => { setValue(event.target.value); setError(null); }} />
    <button className={reserveLink} type="submit" disabled={!isOnline || update.isPending}>{t("CarSheet.save")}</button>
    <button className={reserveLink} type="button" disabled={update.isPending} onClick={() => { setValue(null); setError(null); }}>{t("CarSheet.cancel")}</button>
    {!isOnline && <span role="status">{t("RoadTripDetails.youAreOffline")}</span>}
    {error && <span role="alert">{error}</span>}
  </form>;
}

export function HomeReserve({
  compact, expanded, onToggle,
  templateQuery,
  serverForecast,
  summaryPending = false,
  onRetrySummary,
  today,
  hasMileage,
  staleMileage,
}: HomeReserveProps) {
  const { maintenance, forms, sheets, journal, navigate, readOnly, isArchived, isOnline } = useMobile();
  const { carId, currency } = useCarScope();
  const { canAssignMaintenance, canChangeRecord } = useGarageAccess();
  const odometer = useOdometerQuery(true);
  const items = maintenance.maintenanceQuery.data?.items;
  const readings = odometer.data?.items;
  const templates = templateQuery.isPlaceholderData ? undefined : templateQuery.data?.items;
  const templateById = new Map((templates ?? []).map(template => [template.id, template]));
  const model = useMemo(
    () => buildHomeReserve({ serverForecast, items, readings, templates, today }),
    [serverForecast, items, readings, templates, today],
  );
  const canWrite = !readOnly && !isArchived;
  const pending = templateQuery.isPending || (!items || !readings) &&
    (summaryPending || maintenance.maintenanceQuery.isPending || odometer.isPending);
  const status = !isOnline ? "offline" : pending ? "loading" : "failed";
  const statusIcon = status === "failed" ? "alert" : status === "offline" ? "info" : "clock";
  const canRetry = isOnline && (templateQuery.isError || maintenance.maintenanceQuery.isError || odometer.isError);
  const headingId = useId();
  const year = Number(today.slice(0, 4));
  const itemById = new Map((items ?? []).map(item => [item.id, item]));
  const itemByTitle = new Map<string, MaintenanceItem | null>();
  for (const item of itemById.values()) {
    itemByTitle.set(item.title, itemByTitle.has(item.title) ? null : item);
  }
  const hasGapLists = model.missingTarget.length > 0 || model.unscheduled.length > 0 || model.calendarOnly.length > 0;
  const planEmpty = !model.incomplete && items?.length === 0 && model.entries.length === 0;
  const showStale = staleMileage && (hasMileage || (items?.length ?? 0) > 0 || model.entries.length > 0 || hasGapLists);

  function retry() {
    void maintenance.maintenanceQuery.refetch();
    void odometer.refetch();
    void templateQuery.refetch();
    onRetrySummary?.();
  }

  function sourceLabel(entry: HomeReserveEntry) {
    return entry.source === "recurring" ? t("HomeReserve.recurringPayment")
      : entry.source === "plan" ? t("HomeReserve.priceFromPlan")
      : entry.source === "history" ? t("HomeReserve.priceFromLastJob")
        : t("HomeReserve.priceUnknown");
  }

  function dateLabel(entry: HomeReserveEntry) {
    if (entry.source === "recurring") return formatDateRu(entry.dueDate, year);
    const date = entry.reason === "overdue" ? t("Forecast.overdue") : formatDateRu(entry.date, year);
    return entry.reason === "mileage" ? `${date} · ${t("HomeReserve.byMileage")}` : date;
  }

  function gapItems(names: string[]) {
    return names.map((name, index) => {
      const item = model.source === "live" ? itemByTitle.get(name) : undefined;
      return <Fragment key={`${name}-${index}`}>
        {index > 0 && ", "}
        {item
          ? <button type="button" className="home-reserve-inline-link" onClick={() => forms.openMaintenanceItem(item)}>{name}</button>
          : name}
      </Fragment>;
    });
  }

  const totalText = planEmpty ? t("HomeReserve.noPlan")
    : model.entries.length === 0
      ? model.incomplete ? t("HomeReserve.unknown") : t("HomeReserve.noCosts")
      : model.pricedCount > 0
        ? money(model.totalKopecks, { currency })
        : t("HomeReserve.noKnownPrices");
  const captions: string[] = [];
  if ((model.partialCoverage || model.hasOverlaps) && model.pricedCount > 0) {
    captions.push(t("HomeReserve.knownCosts"));
  } else if (!planEmpty && !model.partialCoverage) {
    captions.push(model.pricedCount > 0
      ? t("HomeReserve.knownThrough", { date: formatDateRu(model.until, year) })
      : t("HomeReserve.through", { date: formatDateRu(model.until, year) }));
  }
  if (model.unknownCount > 0 && model.pricedCount > 0) {
    captions.push(t("HomeReserve.excludedUnknown", { count: model.unknownCount }));
  }
  const staleText = hasMileage ? t("Home.mileageIsOutOfDate") : t("HomeReserve.mileageNotSet");
  const staleAction = canWrite
    ? hasMileage ? t("CarHeroCard.updateMileage") : t("Home.setMileage")
    : t("CarHeroCard.mileageHistory");
  const singlePayment = model.entries.length === 1 && model.pricedCount === 1 && !model.hasOverlaps;

  return <>
    {compact && <button type="button" className="expense-shortcut" data-show-reserve="" aria-expanded={expanded} onClick={onToggle}>
      <Glyph name="calendar" /><strong>{t("HomeReserve.title")}</strong>
      <span>{model.hasData ? totalText : pending ? t("HomeReserve.loading") : isOnline ? t("HomeReserve.failed") : t("HomeReserve.offline")}</span>
    </button>}
    {(!compact || expanded) && <section className="home-reserve grid min-w-0 gap-2 p-3" aria-labelledby={headingId}>
      <header className="home-reserve-head flex items-center justify-between gap-2">
        <div className="home-reserve-heading grid min-w-0 gap-[3px]">
          <div className={compact && captions.length > 0 ? "sr-only" : "home-reserve-title-row flex min-w-0 items-center gap-2"}>
            {!compact && <Glyph name="calendar" className="sm" />}
            <h2 id={headingId} className="home-reserve-title">{t("HomeReserve.title")}</h2>
          </div>
          {model.hasData && captions.length > 0 && (
            <p className="home-reserve-caption">{captions.join(" · ")}</p>
          )}
        </div>
        <button type="button" className={reserveLink} onClick={() => navigate("service")}>
          {t("OverviewTab.fullPlan")}
        </button>
      </header>
      {!model.hasData ? (
        <div className={stateRow} data-status={status} role="status">
          <span className={stateCopy}>
            <Glyph name={statusIcon} className="sm" />
            <p>{status === "offline" ? t("HomeReserve.offline")
              : status === "loading" ? t("HomeReserve.loading") : t("HomeReserve.failed")}</p>
          </span>
          {status === "failed" && (
            <button type="button" className={reserveLink} onClick={retry}>{t("OverviewTab.retry")}</button>
          )}
        </div>
      ) : (
        <>
          {!(compact && singlePayment) && <p className="home-reserve-total tnum wrap-anywhere">{totalText}</p>}
          {model.nextPayment && !model.hasOverlaps && <div className="grid gap-1 wrap-anywhere">
            {!singlePayment && <strong className="text-label">{t("HomeReserve.nextPayment", {
              date: formatDateRu(model.nextPayment.date, year),
              amount: money(model.nextPayment.amountKopecks, { currency }),
            })}</strong>}
            {!model.partialCoverage && model.monthlyReserveKopecks > 0 && <p className="home-reserve-caption">
              {t("HomeReserve.monthly", { amount: money(model.monthlyReserveKopecks, { currency }) })}
            </p>}
          </div>}
          {model.partialCoverage && (
            <div className={stateRow} data-status={status} role="status">
              <span className={stateCopy}>
                <Glyph name={statusIcon} className="sm" />
                <p>{status === "offline" ? t("HomeReserve.partialOffline")
                  : status === "loading" ? t("HomeReserve.partialLoading")
                  : t("HomeReserve.partial")}</p>
              </span>
              {canRetry && (
                <button type="button" className={reserveLink} onClick={retry}>{t("OverviewTab.retry")}</button>
              )}
            </div>
          )}
          {model.hasOverlaps && (
            <div className={stateRow} data-status="warning" role="status">
              <span className={stateCopy}>
                <Glyph name="alert" className="sm" />
                <p>{t("HomeReserve.possibleOverlap")}</p>
              </span>
              <button type="button" className={reserveLink} aria-haspopup="dialog"
                onClick={() => forms.openMaintenanceSheet({ kind: "ownership", section: "forecast" })}>
                {t("HomeReserve.reviewBudget")}
              </button>
            </div>
          )}
          {model.entries.length > 0 && (
            <ul className="home-reserve-items m-0 grid list-none gap-0 p-0" aria-label={t("HomeReserve.itemsLabel")}>
              {model.entries.map(entry => {
                const item = entry.source === "recurring" ? undefined : itemById.get(entry.itemId);
                const overdue = entry.source !== "recurring" && entry.reason === "overdue";
                const unpriced = entry.amountKopecks == null;
                const canPrice = item && unpriced && canWrite && canAssignMaintenance && canChangeRecord(item.createdBy);
                const template = entry.source === "recurring" ? templateById.get(entry.templateId) : undefined;
                const content = (
                  <>
                    <span className="home-reserve-row-main grid min-w-0 flex-1 gap-[2px]">
                      <strong>{entry.title}</strong>
                      <small>{overdue && <Glyph name="alert" className="xs" />}{dateLabel(entry)}{!unpriced && <> · {sourceLabel(entry)}</>}</small>
                    </span>
                    {!canPrice && <span className="home-reserve-row-amount tnum max-w-[48%] flex-none text-end whitespace-normal text-balance" data-unpriced={unpriced ? "" : undefined}>
                      {entry.amountKopecks == null ? t("Forecast.noPrice") : money(entry.amountKopecks, { currency })}
                    </span>}
                    {(item || template) && <Glyph name="chevron-right" className="sm" />}
                  </>
                );
                return (
                  <li key={`${carId}:${entry.key}`} className="home-reserve-item" data-editable-price={canPrice || undefined}>
                    {template
                      ? <button type="button" className={reserveRow} onClick={() => journal.openTemplates(template.canManage === false ? undefined : template.id)}>
                          {content}
                        </button>
                      : item
                        ? <button type="button" className={reserveRow} data-overdue={overdue ? "" : undefined} onClick={() => forms.openMaintenanceItem(item)}>
                            {content}
                          </button>
                        : <div className={reserveRow} data-overdue={overdue ? "" : undefined}>{content}</div>}
                    {canPrice && <ReservePrice item={item} />}
                  </li>
                );
              })}
            </ul>
          )}
          {hasGapLists && (
            <div className="home-reserve-gaps grid justify-items-start gap-2 pt-2">
              {model.missingTarget.length > 0 && (
                <p className="home-reserve-gap">
                  <span>{t("HomeReserve.missingTargetLabel")}</span> {gapItems(model.missingTarget)}
                </p>
              )}
              {model.unscheduled.length > 0 && (
                <p className="home-reserve-gap">
                  <span>{t("HomeReserve.unscheduledLabel")}</span> {gapItems(model.unscheduled)}
                </p>
              )}
              {model.calendarOnly.length > 0 && (
                <p className="home-reserve-gap">
                  <span>{t("HomeReserve.calendarOnlyLabel")}</span> {gapItems(model.calendarOnly)}
                </p>
              )}
            </div>
          )}
          {planEmpty && (
            <div className="home-reserve-gaps grid justify-items-start gap-2 pt-2">
              <p className="home-reserve-gap">{t("HomeReserve.noPlanHint")}</p>
              <button type="button" className={reserveLink} onClick={() => navigate("service")}>
                {canWrite ? t("MaintenanceTab.planService") : t("Home.openService")}
              </button>
            </div>
          )}
          {showStale && (
            <div className="home-reserve-warning flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-2">
              <span className={stateCopy}><Glyph name="alert" className="sm" />{staleText}</span>
              <button type="button" className={reserveLink} onClick={() => sheets.handleOpenCarSheet("odometer")}>
                {staleAction}
              </button>
            </div>
          )}
        </>
      )}
    </section>}
  </>;
}
