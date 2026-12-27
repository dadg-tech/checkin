import { t } from '../../lib/i18n.ts';
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { BmwClubConsent, BmwClubMean, BmwClubMileageConsent, BmwClubReport, CarResponse, SessionResponse } from "@shared/types";
import { getErrorMessage } from "../../lib/api.ts";
import { suggestBMW, variantId, variants } from "../../lib/bmw-guide.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { formatMonthRu } from "../../lib/date.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { useModuleFeatures } from "../../lib/module-features.ts";
import { formatConsumption, formatKopecks, formatOdometerKm, formatWrappableKopecks } from "../../lib/money.ts";
import { operations } from "../../lib/operations.ts";
import { queryKeys, useBmwClubQuery } from "../../lib/queries.ts";
import { ClubForecast, type ForecastProps } from "./ClubForecast.tsx";
import { ClubServices } from "../ClubServices.tsx";
import { zoneNames } from "../../lib/service-map.ts";
import { ClubPriceRange } from "./ClubPriceRange.tsx";

const chassis = [...new Set(variants.map(v => v.chassis))];
type ClubProps = { car: CarResponse; vin?: string };

function JoinClub({ car, vin, cities, pending, submit }: ClubProps & {
  cities: string[];
  pending: boolean;
  submit: (consent: BmwClubConsent) => void;
}) {
  const hint = suggestBMW(car.name, car.spec, vin);
  // The passport may resolve after the first render. Never replace a manual choice.
  const [chosenBody, setBody] = useState<string>();
  const [chosenVariant, setVariant] = useState<string>();
  const body = chosenBody ?? hint.selected?.chassis ?? (chassis.includes(hint.search) ? hint.search : "");
  const variant = chosenVariant ?? (hint.selected ? variantId(hint.selected) : "");
  const [city, setCity] = useState("");
  const [consent, setConsent] = useState(false);
  return (
    <form className="own-stack" onSubmit={event => {
      event.preventDefault();
      if (variant && consent && !pending) submit({ consent: true, variant, city });
    }}>
      <div className="own-card own-stack">
        <strong>{t("Club.compareCostsForTheSameBMW")}</strong>
        <p>{t("Club.seeAverageExpensesFuelEconomyServiceCostsAnd")}</p>
        <p className="own-note">{t("Club.eachMetricRequiresDataFromAtLeastTen")}</p>
      </div>
      <label>{t("Club.body")}
        <select value={body} required disabled={pending} onChange={event => {
          setBody(event.target.value);
          setVariant("");
          setConsent(false);
        }}>
          <option value="">{t("Club.chooseABMWChassis")}</option>
          {chassis.map(code => <option key={code}>{code}</option>)}
        </select>
      </label>
      <label>{t("Club.variantAndEngine")}
        <select value={variant} required disabled={!body || pending} onChange={event => {
          setVariant(event.target.value);
          setConsent(false);
        }}>
          <option value="">{t("Club.chooseAVariant")}</option>
          {variants.filter(v => v.chassis === body).map(v => (
            <option key={variantId(v)} value={variantId(v)}>{v.model} · {v.engine}</option>
          ))}
        </select>
      </label>
      <label>{t("Club.cityForServicePriceComparisons")}
        <select value={city} disabled={pending} onChange={event => {
          setCity(event.target.value);
          setConsent(false);
        }}>
          <option value="">{t("Club.leaveUnspecified")}</option>
          {cities.map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
      <p className="own-note">
        {t("Club.withYourConsentWeUse12FullMonths")}
        {" "}{t("Club.comparingPricesForIndividualJobsRequiresSeparateConfirmation")}
      </p>
      <label>
        <input type="checkbox" required disabled={pending} checked={consent} onChange={event => {
          setBody(body);
          setVariant(variant);
          setConsent(event.target.checked);
        }} />
        {" "}{t("Club.iAllowThisCarSDataToBe")}
      </label>
      <button type="submit" className="own-primary" disabled={pending || !consent || !variant}>
        {pending ? t("Club.joining") : t("Club.joinTheComparison")}
      </button>
      <p className="own-note">{t("Club.youCanWithdrawConsentHereAtAnyTime")}</p>
    </form>
  );
}

function Average({ label, sample, format = (value: number) => formatWrappableKopecks(value, { currency: "RUB" }) }: {
  label: string;
  sample?: BmwClubMean;
  format?: (value: number) => string;
}) {
  if (!sample || sample.owners < 10) return null;
  return (
    <div className="own-row">
      <div>{label}<div className="own-note">{t("Club.ownersOwners", { owners: sample.owners })}</div></div>
      <strong>{format(sample.value)}</strong>
    </div>
  );
}

function OperationPrices({ prices }: { prices: NonNullable<BmwClubReport["prices"]> }) {
  const jobs = new Set(prices.map(price => price.operation)).size;
  const cityJobs = new Set(prices.filter(price => price.city).map(price => price.operation)).size;
  return <section className="own-card own-stack">
    <strong>{t("Club.pricesByJob")}</strong>
    {prices.length ? <>
      <p className="own-note">
        {t("Club.priceCoverage", { jobs, cityJobs })}{" "}
        {t("Club.theTypicalRangeCoversTheMiddleHalfOf")}
      </p>
      {prices.map(price => {
        const operation = operations.find(item => item.code === price.operation);
        if (!operation) return null;
        return <details key={[price.operation, price.city, price.withMaterials].join("/")}>
          <summary>
            {operation.title}
            <br /><strong>{formatKopecks(price.total.medianKopecks)}</strong>
            <span className="own-note"> · {price.withMaterials ? t("Club.withMaterials") : t("Club.labourOnly")}
              <br />{price.city || t("Club.acrossAllCities")} · <span className="club-owners">{t("Club.ownersOwners", { owners: price.owners })}</span></span>
          </summary>
          <div className="own-stack">
            {operation.scope && <p className="own-note">{operation.scope}</p>}
            {price.withMaterials && <ClubPriceRange label={t("Club.total")} range={price.total} />}
            <ClubPriceRange label={t("Club.labour")} range={price.labor} />
            {price.withMaterials && <>
              <ClubPriceRange label={t("Club.materials")} range={price.materials} />
              <p className="own-note">{t("Club.weAverageLabourMaterialsAndTotalsSeparatelySo")}</p>
            </>}
          </div>
        </details>;
      })}
    </> : <p>
      {t("Club.aBenchmarkUsesAtLeast10PricesFor")}
    </p>}
    <p className="own-note">
      {t("Club.toContributeAPriceSelectSplitLabourAnd")}
    </p>
  </section>;
}

function ClubStats({ report, ...forecast }: ForecastProps) {
  const variant = variants.find(v => variantId(v) === report.variant);
  const prices = (report.prices ?? []).filter(price =>
    price.owners >= 10 && (!price.city || price.city === report.city) &&
    operations.some(operation => operation.code === price.operation));
  const hasCosts = [report.monthlyKopecks, report.annualKopecks, report.serviceKopecks, report.cityServiceKopecks, report.fuelTenths]
    .some(sample => sample && sample.owners >= 10);
  const hasStats = hasCosts || report.issues?.length || report.repairs?.length || report.parts?.length;
  return (
    <div className="own-stack">
      <div role="status">
        <strong>{variant ? `BMW ${variant.model} · ${variant.chassis} · ${variant.engine}` : report.variant}</strong>
        <p className="own-note">{report.city && report.city + " · "}{t("Club.participationEnabled")}</p>
        <p className="own-note">{formatMonthRu(report.from.slice(0, 7))} — {formatMonthRu(report.to.slice(0, 7))}</p>
      </div>
      {!hasStats && !prices.length && (
        <div className="own-card own-stack">
          <strong>{t("Club.waitingForOwnerData")}</strong>
          <p>{t("Club.eachAggregateMetricRequiresDataFromAtLeast")}</p>
        </div>
      )}
      <OperationPrices prices={prices} />
      {hasCosts && (
        <section className="own-card own-stack">
          <strong>{t("Club.averages")}</strong>
          {report.annualKopecks && report.annualKopecks.owners >= 10 && <>
            <Average label={t("Club.annual")} sample={report.annualKopecks} />
            <p className="own-note">{t("Club.annualScope")}</p>
          </>}
          <Average label={t("Club.monthWithExpenses")} sample={report.monthlyKopecks} />
          <Average label={t("Club.serviceDay")} sample={report.serviceKopecks} />
          <Average label={t("Club.servicePerDayCity", { city: report.city })} sample={report.cityServiceKopecks} />
          <Average label={t("Club.fuel")} sample={report.fuelTenths} format={n => formatConsumption(n / 10)} />
        </section>
      )}
      {(["repairs", "issues"] as const).map(kind => report[kind]?.length ? (
        <section key={kind} className="own-card own-stack">
          <strong>{kind === "repairs" ? t("Club.repairsBySystem") : t("Club.reportedIssues")}</strong>
          {report[kind].map(row => (
            <div className="own-row" key={row.zone}>
              <span>{zoneNames[row.zone]}</span><span>{t("Club.ownersOwners", { owners: row.owners })}</span>
            </div>
          ))}
        </section>
      ) : null)}
      <ClubForecast report={report} {...forecast} />
      {report.parts?.map(part => (
        <section className="own-card own-stack" key={part.category}>
          <strong>{part.category}</strong>
          <Average label={t("Club.installationMileage")} sample={part.installationKm} format={formatOdometerKm} />
          {part.brands?.map(b => (
            <div key={b.name} className="own-row"><span>{b.name}</span><span>{t("Club.ownersOwners", { owners: b.owners })}</span></div>
          ))}
          <p className="own-note">{t("Club.weIdentifyBrandsFromPartNamesAndPart")}</p>
        </section>
      ))}
      {hasStats && (
        <p className="own-note">
          {t("Club.weIncludeOneCarPerOwnerInEach")}
        </p>
      )}
      <p className="own-note">{t("Club.toChangeTheCityOrVariantWithdrawConsent")}</p>
    </div>
  );
}

function ClubPanel({ car, vin }: ClubProps) {
  const { readOnly } = useGarageAccess();
  const scope = useCarScope();
  const client = useQueryClient();
  const queryKey = scope.key(["bmw-club"]);
  const report = useBmwClubQuery(true);
  const update = useMutation({
    mutationFn: (change: BmwClubConsent | { issueMileage: BmwClubMileageConsent | null } | null) => {
      if (!change) return scope.api.leaveClub();
      if ("issueMileage" in change) return scope.api.setClubIssueMileage(change.issueMileage);
      return scope.api.joinClub(change);
    },
    networkMode: "always",
    retry: false,
    onSettled: async () => {
      await client.cancelQueries({ queryKey });
      await client.invalidateQueries({ queryKey });
    },
  });
  const revoke = (
    <button type="button" className="own-danger" disabled={update.isPending} onClick={() => update.mutate(null)}>
      {update.isPending ? t("Club.saving") : t("Club.withdrawConsent")}
    </button>
  );
  return (
    <div className="own-stack">
      {update.isError && <p className="own-error" role="alert">{getErrorMessage(update.error)}</p>}
      {update.isSuccess && update.variables === null && !report.data?.variant &&
        <p role="status">{t("Club.consentWithdrawnYourCarHasBeenExcludedFrom")}</p>}
      {report.isPending ? <p role="status">{t("Club.loadingBMWClub")}</p> : report.isError ? (
        <>
          <p className="own-error" role="alert">{getErrorMessage(report.error)}</p>
          <button type="button" onClick={() => void report.refetch()}>{t("Club.retry")}</button>
          {revoke}
        </>
      ) : report.data.variant ? (
        <>
          <ClubStats report={report.data} pending={update.isPending}
            setConsent={issueMileage => update.mutate({ issueMileage })} />
          {revoke}
        </>
      ) : readOnly || car.archivedAt ? (
        <p>{t("Club.thisCarIsOutsideTheSharedStatisticsJoining")}</p>
      ) : (
        <JoinClub car={car} vin={vin} cities={report.data.cities} pending={update.isPending} submit={update.mutate} />
      )}
    </div>
  );
}

export function Club({ car, vin }: ClubProps) {
  const { editor, userId } = useGarageAccess();
  const { club } = useModuleFeatures();
  const client = useQueryClient();
  const accessStatus = client.getQueryData<SessionResponse>(queryKeys.session)?.access?.status;
  const showServices = club && userId > 0 && accessStatus === "club_member";
  return (
    <div className="own-stack">
      {editor
        ? <p>{t("Club.theGarageOwnerManagesBMWClubParticipation")}</p>
        : <ClubPanel key={car.id} car={car} vin={vin} />}
      {showServices && <ClubServices userId={userId} isOnline={typeof navigator === "undefined" ? true : navigator.onLine} />}
    </div>
  );
}
