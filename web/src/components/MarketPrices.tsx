import { displayCarName } from "../lib/car-name.ts";
import { language, t } from "../lib/i18n.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CarResponse, MarketPoint, MarketWatch } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { formatDateRu, formatMonthRu } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { marketChange, marketPlot, suggestMarketSelection } from "../lib/market.ts";
import { formatKopecks } from "../lib/money.ts";
import { useMarketModelsQuery, type useMarketQuery, useSetMarketMutation } from "../lib/queries.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { MaintenanceField, MaintenanceFormSheet } from "./MaintenanceFormSheet.tsx";
import "./MarketPrices.css";

const plural = new Intl.PluralRules(language);

export function MarketPrices({ car, isOffline, query }: {
  car: CarResponse;
  isOffline: boolean;
  query: ReturnType<typeof useMarketQuery>;
}) {
  const { manageCar } = useGarageAccess();
  const watch = query.data?.watch;
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const failed = query.isError || watch?.stale;
  const closeEditor = useCallback(() => {
    setEditing(false);
    editButton.current?.focus({ preventScroll: true });
  }, []);

  return (
    <section className="section-block market" aria-labelledby="market-heading">
      <div className="section-head flex items-center justify-between gap-2 flex-wrap">
        <h2 className="section-title" id="market-heading">{t("MarketPrices.listingPrices")}</h2>
        {query.data && manageCar && !car.archivedAt && (
          <button ref={editButton} type="button" className="section-action" disabled={isOffline} onClick={() => setEditing(true)}>
            {watch ? t("MarketPrices.edit") : t("MarketPrices.setUp")}
          </button>
        )}
      </div>
      {watch && <MarketSummary watch={watch} />}
      {isOffline ? (
        <p role="status">{t("MarketPrices.connectToRefreshPrices")}</p>
      ) : failed ? (
        <div role="status">
          <p>{watch ? `${t("MarketPrices.couldNotRefreshPricesLastUpdated")} ${formatDateRu(watch.updatedAt.slice(0, 10), 0)}.`
            : getErrorMessage(query.error)}</p>
          <button type="button" className="section-action" disabled={query.isFetching} onClick={() => void query.refetch()}>
            {query.isFetching ? t("MarketPrices.updating") : t("MarketPrices.retry")}
          </button>
        </div>
      ) : !watch && (
        <p role="status">{query.data ? t("MarketPrices.trackTheAveragePriceOfCarsOfThe") : t("MarketPrices.loadingPrices")}</p>
      )}
      {editing && <MarketEditor car={car} watch={watch} onClose={closeEditor} />}
    </section>
  );
}

function MarketSummary({ watch }: { watch: MarketWatch }) {
  const { model, year, months } = watch;
  const first = months[0];
  const last = months.at(-1);
  if (!first || !last) return <p>{t("MarketPrices.noCompleteMonthsOfDataYet")}</p>;
  const form = plural.select(last.listingCount);
  const countLabel = form === "one" ? t("MarketPrices.listing") : form === "few" ? t("MarketPrices.listings") : t("MarketPrices.listings2");

  return (
    <div className="ios-group market-summary tnum">
      <strong>{model.make} {model.name}, {year}</strong>
      <p>{formatMonthRu(last.month)} · {last.listingCount} {countLabel}</p>
      <div className="market-price">{formatKopecks(last.priceKopecks)}</div>
      {months.length > 1 ? (
        <>
          <div className="market-change">{marketChange(first.priceKopecks, last.priceKopecks)} {t("MarketPrices.overThisPeriod")}</div>
          <MarketChart months={months} />
        </>
      ) : <p>{t("MarketPrices.oneMoreMonthIsNeededForComparison")}</p>}
      <p>{t("MarketPrices.averagePriceInRussiaExcludingMileageAndTrim")}{" "}
        <a href={watch.sourceUrl} target="_blank" rel="noopener noreferrer">{t("MarketPrices.cenamashinRu")}</a>
      </p>
      <details>
        <summary>{t("MarketPrices.byMonth")}</summary>
        <table aria-label={t("MarketPrices.averageMonthlyPrices")}>
          <thead><tr><th>{t("MarketPrices.month")}</th><th>{t("MarketPrices.price")}</th><th>{t("MarketPrices.listings3")}</th></tr></thead>
          <tbody>
            {months.toReversed().map((point) => (
              <tr key={point.month}>
                <th scope="row">{formatMonthRu(point.month)}</th>
                <td>{formatKopecks(point.priceKopecks)}</td>
                <td>{point.listingCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

function MarketChart({ months }: { months: MarketPoint[] }) {
  const { plot, low, high } = marketPlot(months);
  const start = formatMonthRu(months[0]!.month);
  const end = formatMonthRu(months.at(-1)!.month);
  const gaps = plot.some((point, index) => index > 0 && !point.connected);
  return (
    <div className="market-chart">
      <div className="market-plot grid gap-x-2">
        <svg viewBox="0 0 300 84" role="img" aria-label={`${t("MarketPrices.averageMonthlyPrices2")}. ${start} – ${end}.`}>
          <path d="M4 6H296 M4 42H296 M4 78H296" stroke="var(--line-strong)" strokeDasharray="3 4" />
          <path d={plot.map(({ x, y, connected }) => `${connected ? "L" : "M"}${x} ${y}`).join(" ")}
            fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" />
          {plot.map(({ x, y }, index) => (
            <circle key={months[index]!.month} cx={x} cy={y} r={index === plot.length - 1 ? 4 : 2.5} fill="currentColor" />
          ))}
        </svg>
        {high !== low && (
          <div className="market-scale flex flex-col justify-between">
            <span>{formatKopecks(high)}</span>
            <span>{formatKopecks(low)}</span>
          </div>
        )}
        <div className="market-dates flex justify-between gap-2"><span>{start}</span><span>{end}</span></div>
      </div>
      {gaps && <p>{t("MarketPrices.missingMonthsHaveNoData")}</p>}
    </div>
  );
}

type Draft = { make: string; modelId: string; year: string };

export function MarketEditor({ car, watch, onClose }: {
  car: CarResponse;
  watch: MarketWatch | null | undefined;
  onClose: () => void;
}) {
  const catalog = useMarketModelsQuery();
  const save = useSetMarketMutation();
  const models = catalog.data?.items ?? [];
  const [draft, setDraft] = useState<Draft | null>(null);
  const values = draft ?? (watch
    ? { make: watch.model.make, modelId: watch.model.id, year: String(watch.year) }
    : suggestMarketSelection(car, models));
  const { make, year, modelId } = values;
  const options = models.filter((model) => model.make === make);
  const maxYear = new Date().getFullYear() - 1;
  const validYear = /^\d{4}$/.test(year) && Number(year) >= 1900 && Number(year) <= maxYear;
  const valid = validYear && options.some((model) => model.id === modelId);

  useEffect(() => syncTelegramBackButton(true, () => {
    if (!save.isPending) onClose();
  }), [onClose, save.isPending]);

  function edit(next: Draft) {
    save.reset();
    setDraft(next);
  }

  return (
    <MaintenanceFormSheet title={t("MarketPrices.comparePrices")} busy={save.isPending} error={save.error}
      saveDisabled={!valid} onClose={onClose} onSubmit={(event) => {
        event.preventDefault();
        if (valid && !save.isPending) save.mutate({ modelId, year: Number(year) }, { onSuccess: onClose });
      }}>
      <p className="sheet-section-note">
        {t("MarketPrices.chooseAModelAndYearFor")}{displayCarName(car.name)}{t("MarketPrices.weShowTheLast12FullMonthsExcluding")}
      </p>
      {catalog.data ? (
        <fieldset className="form-group maintenance-fields" disabled={save.isPending}>
          <MaintenanceField label={t("MarketPrices.make")}>
            {(attrs) => (
              <select {...attrs} value={make} onChange={(event) => edit({ ...values, make: event.target.value, modelId: "" })}>
                <option value="">{t("MarketPrices.chooseAMake")}</option>
                {[...new Set(models.map((model) => model.make))].map((item) => <option key={item}>{item}</option>)}
              </select>
            )}
          </MaintenanceField>
          <MaintenanceField label={t("MarketPrices.model")}>
            {(attrs) => (
              <select {...attrs} value={modelId} disabled={!make} onChange={(event) => edit({ ...values, modelId: event.target.value })}>
                <option value="">{t("MarketPrices.chooseAModel")}</option>
                {options.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
              </select>
            )}
          </MaintenanceField>
          <MaintenanceField label={t("MarketPrices.modelYear")}
            error={year.length === 4 && !validYear ? `${t("MarketPrices.enterAYearBetween1900And")} ${maxYear}.` : undefined}>
            {(attrs) => (
              <input {...attrs} inputMode="numeric" maxLength={4} placeholder="2018" value={year}
                onChange={(event) => edit({ ...values, year: event.target.value.replace(/\D/g, "") })} />
            )}
          </MaintenanceField>
        </fieldset>
      ) : catalog.isError ? (
        <div role="alert">
          <p className="sheet-section-note">{getErrorMessage(catalog.error)}</p>
          <button type="button" className="section-action" disabled={catalog.isFetching} onClick={() => void catalog.refetch()}>
            {t("MarketPrices.retry")}
          </button>
        </div>
      ) : <p className="sheet-section-note" role="status">{t("MarketPrices.loadingCatalog")}</p>}
      <p className="sheet-section-note">{t("MarketPrices.cenamashinRuReceivesOnlyTheMakeModelAnd")}</p>
      {watch && (
        <button type="button" className="destructive-cell" disabled={save.isPending}
          onClick={() => save.mutate(null, { onSuccess: onClose })}>{t("MarketPrices.stopMonitoring")}</button>
      )}
    </MaintenanceFormSheet>
  );
}
