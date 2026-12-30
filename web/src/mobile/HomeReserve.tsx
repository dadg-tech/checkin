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

interface HomeReserveProps {
  templateQuery: ReturnType<typeof useTemplatesQuery>;
  serverForecast?: HomeReserveInput["serverForecast"];
  summaryPending?: boolean;
  onRetrySummary?: () => void;
  today: string;
  hasMileage: boolean;
  staleMileage: boolean;
}

function ReservePrice({ item }: { item: MaintenanceItem }) {
  const update = useUpdateMaintenanceItemMutation();
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const label = t("HomeReserve.setPrice");
  if (value == null) {
    return <button className="home-reserve-link" type="button" aria-label={`${label} · ${item.title}`}
      onClick={() => setValue("")}>{label}</button>;
  }
  return <form className="home-reserve-price" onSubmit={event => {
    event.preventDefault();
    if (update.isPending) return;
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
    <button className="home-reserve-link" type="submit" disabled={update.isPending}>{t("CarSheet.save")}</button>
    <button className="home-reserve-link" type="button" disabled={update.isPending} onClick={() => { setValue(null); setError(null); }}>{t("CarSheet.cancel")}</button>
    {error && <span role="alert">{error}</span>}
  </form>;
}

export function HomeReserve({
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
  if (!model.partialCoverage && !model.hasOverlaps && model.monthlyReserveKopecks > 0) {
    captions.push(t("HomeReserve.monthly", { amount: money(model.monthlyReserveKopecks, { currency }).replaceAll(" ", "\u00a0") }));
  }
  if (model.unknownCount > 0 && model.pricedCount > 0) {
    captions.push(t("HomeReserve.excludedUnknown", { count: model.unknownCount }));
  }
  const staleText = hasMileage ? t("Home.mileageIsOutOfDate") : t("HomeReserve.mileageNotSet");
  const staleAction = canWrite
    ? hasMileage ? t("CarHeroCard.updateMileage") : t("Home.setMileage")
    : t("CarHeroCard.mileageHistory");

  return (
    <section className="home-reserve" aria-labelledby={headingId}>
      <header className="home-reserve-head">
        <div className="home-reserve-heading">
          <span className="home-reserve-title-row">
            <Glyph name="calendar" className="sm" />
            <h2 id={headingId} className="home-reserve-title">{t("HomeReserve.title")}</h2>
          </span>
          {model.hasData && captions.length > 0 && (
            <p className="home-reserve-caption">{captions.join(" · ")}</p>
          )}
        </div>
        <button type="button" className="home-reserve-link" onClick={() => navigate("service")}>
          {t("OverviewTab.fullPlan")}
        </button>
      </header>
      {!model.hasData ? (
        <div className="home-reserve-state" data-status={status} role="status">
          <span className="home-reserve-state-copy">
            <Glyph name={statusIcon} className="sm" />
            <p>{status === "offline" ? t("HomeReserve.offline")
              : status === "loading" ? t("HomeReserve.loading") : t("HomeReserve.failed")}</p>
          </span>
          {status === "failed" && (
            <button type="button" className="home-reserve-link" onClick={retry}>{t("OverviewTab.retry")}</button>
          )}
        </div>
      ) : (
        <>
          <p className="home-reserve-total tnum">{totalText}</p>
          {model.partialCoverage && (
            <div className="home-reserve-state" data-status={status} role="status">
              <span className="home-reserve-state-copy">
                <Glyph name={statusIcon} className="sm" />
                <p>{status === "offline" ? t("HomeReserve.partialOffline")
                  : status === "loading" ? t("HomeReserve.partialLoading")
                  : t("HomeReserve.partial")}</p>
              </span>
              {canRetry && (
                <button type="button" className="home-reserve-link" onClick={retry}>{t("OverviewTab.retry")}</button>
              )}
            </div>
          )}
          {model.hasOverlaps && (
            <div className="home-reserve-state" data-status="warning" role="status">
              <span className="home-reserve-state-copy">
                <Glyph name="alert" className="sm" />
                <p>{t("HomeReserve.possibleOverlap")}</p>
              </span>
              <button type="button" className="home-reserve-link" aria-haspopup="dialog"
                onClick={() => forms.openMaintenanceSheet({ kind: "ownership", section: "forecast" })}>
                {t("HomeReserve.reviewBudget")}
              </button>
            </div>
          )}
          {model.entries.length > 0 && (
            <ul className="home-reserve-items" aria-label={t("HomeReserve.itemsLabel")}>
              {model.entries.map(entry => {
                const item = entry.source === "recurring" ? undefined : itemById.get(entry.itemId);
                const overdue = entry.source !== "recurring" && entry.reason === "overdue";
                const unpriced = entry.amountKopecks == null;
                const canPrice = item && unpriced && canWrite && isOnline && canAssignMaintenance && canChangeRecord(item.createdBy);
                const template = entry.source === "recurring" ? templateById.get(entry.templateId) : undefined;
                const content = (
                  <>
                    <span className="home-reserve-row-main">
                      <strong>{entry.title}</strong>
                      <small>{overdue && <Glyph name="alert" className="xs" />}{dateLabel(entry)}{!unpriced && <> · {sourceLabel(entry)}</>}</small>
                    </span>
                    {!canPrice && <span className="home-reserve-row-amount tnum" data-unpriced={unpriced ? "" : undefined}>
                      {entry.amountKopecks == null ? t("Forecast.noPrice") : money(entry.amountKopecks, { currency })}
                    </span>}
                    {(item || template) && <Glyph name="chevron-right" className="sm" />}
                  </>
                );
                return (
                  <li key={`${carId}:${entry.key}`} className="home-reserve-item" data-editable-price={canPrice || undefined}>
                    {template
                      ? <button type="button" className="home-reserve-row" onClick={() => journal.openTemplates(template.canManage === false ? undefined : template.id)}>
                          {content}
                        </button>
                      : item
                        ? <button type="button" className="home-reserve-row" data-overdue={overdue ? "" : undefined} onClick={() => forms.openMaintenanceItem(item)}>
                            {content}
                          </button>
                        : <div className="home-reserve-row" data-overdue={overdue ? "" : undefined}>{content}</div>}
                    {canPrice && <ReservePrice item={item} />}
                  </li>
                );
              })}
            </ul>
          )}
          {hasGapLists && (
            <div className="home-reserve-gaps">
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
            <div className="home-reserve-gaps">
              <p className="home-reserve-gap">{t("HomeReserve.noPlanHint")}</p>
              <button type="button" className="home-reserve-link" onClick={() => navigate("service")}>
                {canWrite ? t("MaintenanceTab.planService") : t("Home.openService")}
              </button>
            </div>
          )}
          {showStale && (
            <div className="home-reserve-warning">
              <span><Glyph name="alert" className="sm" />{staleText}</span>
              <button type="button" className="home-reserve-link" onClick={() => sheets.handleOpenCarSheet("odometer")}>
                {staleAction}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
