import { t } from '../../lib/i18n.ts';
import type { BmwClubMileageConsent, BmwClubReport } from "@shared/types";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatOdometerKm } from "../../lib/money.ts";
import { zoneNames } from "../../lib/service-map.ts";

export type ForecastProps = {
  report: BmwClubReport;
  pending: boolean;
  setConsent: (value: BmwClubMileageConsent | null) => void;
};

export function ClubForecast({ report, pending, setConsent }: ForecastProps) {
  const { readOnly } = useGarageAccess();
  const bands = report.issueForecast;
  const hasData = bands?.some(band => band.zones?.length);
  return (
    <section className="own-card own-stack" aria-label={t("ClubForecast.mileageForecast")}>
      <strong>{t("ClubForecast.whatToCheckAtTheNextService")}</strong>
      {!bands?.length ? (
        <p>{t("ClubForecast.enterTheCarSMileageInTheGarage")}</p>
      ) : (
        <>
          <p className="own-note">{t("ClubForecast.issuesReportedByOwnersOfThisVariantAt")}</p>
          {bands.map(band => (
            <div key={band.fromKm}>
              <strong>{band.startsInKm ? t("ClubForecast.inFormatOdometerKm", { formatOdometerKm: formatOdometerKm(band.startsInKm) }) : t("ClubForecast.now")}</strong>
              <p>{formatOdometerKm(band.fromKm)} – {formatOdometerKm(band.toKm)}</p>
              {band.zones?.length ? band.zones.map(row => (
                <div key={row.zone} className="own-row">
                  <span>{zoneNames[row.zone]}</span>
                  <span className="own-note">{t("ClubForecast.ownersOwners", { owners: row.owners })}</span>
                </div>
              )) : <p className="own-note">{t("ClubForecast.insufficientData")}</p>}
            </div>
          ))}
          {hasData && <p>{t("ClubForecast.discussTheseSystemsWithYourMechanicDuringInspection")}</p>}
          <details>
            <summary>{t("ClubForecast.howTheForecastWorks")}</summary>
            <p className="own-note">{t("ClubForecast.weUseTheCurrentAndNext10000")}</p>
          </details>
        </>
      )}
      <p className="own-note" role="status">
        {report.shareIssueMileage
          ? t("ClubForecast.youAllowedUsToUseMileageFromYour")
          : t("ClubForecast.yourIssueMileageReadingsAreExcludedFromThe")}
      </p>
      {report.shareIssueMileage ? (
        <button type="button" disabled={pending} onClick={() => setConsent(null)}>
          {t("ClubForecast.excludeMyMileageReadings")}
        </button>
      ) : !readOnly && (
        <details>
          <summary>{t("ClubForecast.contributeToTheClubForecast")}</summary>
          <div className="own-stack">
            <p>{t("ClubForecast.weUseTheSystemAndMileageFromYour")}</p>
            <button type="button" disabled={pending} onClick={() => setConsent({ variant: report.variant, consent: true })}>
              {t("ClubForecast.includeMyMileageReadings")}
            </button>
          </div>
        </details>
      )}
    </section>
  );
}
