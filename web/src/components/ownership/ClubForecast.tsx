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
    <section className="own-card own-stack" aria-label="Прогноз по пробегу">
      <strong>Что проверить на ближайшем ТО</strong>
      {!bands?.length ? (
        <p>Укажите пробег машины в гараже, чтобы увидеть прогноз по узлам.</p>
      ) : (
        <>
          <p className="own-note">Проблемы у владельцев этой модификации на похожем пробеге за 12 полных месяцев.</p>
          {bands.map(band => (
            <div key={band.fromKm}>
              <strong>{band.startsInKm ? `Через ${formatOdometerKm(band.startsInKm)}` : "Сейчас"}</strong>
              <p>{formatOdometerKm(band.fromKm)} – {formatOdometerKm(band.toKm)}</p>
              {band.zones?.length ? band.zones.map(row => (
                <div key={row.zone} className="own-row">
                  <span>{zoneNames[row.zone]}</span>
                  <span className="own-note">{row.owners}+ владельцев</span>
                </div>
              )) : <p className="own-note">Недостаточно данных</p>}
            </div>
          ))}
          {hasData && <p>Обсудите эти узлы с мастером при осмотре. По записям клуба нельзя определить вероятность поломки вашей машины.</p>}
          <details>
            <summary>Как устроен прогноз</summary>
            <p className="own-note">Берём текущий и следующий интервалы по 10 000 км. По каждому узлу учитываем один журнал на владельца и наименьший пробег при регистрации проблемы. Показываем узел, когда в этом интервале его отметили хотя бы пять владельцев. Малые группы скрываем для приватности. В журналах могут быть пропуски.</p>
          </details>
        </>
      )}
      <p className="own-note" role="status">
        {report.shareIssueMileage
          ? "Вы разрешили учитывать пробег из ваших записей о проблемах. Этот доступ можно отозвать отдельно."
          : "Ваши показания при регистрации проблем исключены из прогноза."}
      </p>
      {report.shareIssueMileage ? (
        <button type="button" disabled={pending} onClick={() => setConsent(null)}>
          Исключить мои пробеги
        </button>
      ) : !readOnly && (
        <details>
          <summary>Помочь клубу с прогнозом</summary>
          <div className="own-stack">
            <p>Для общей статистики возьмём узел и пробег из ваших записей о проблемах за 12 полных месяцев. Другие владельцы увидят только сводку по диапазонам. Согласие можно отозвать в любой момент.</p>
            <button type="button" disabled={pending} onClick={() => setConsent({ variant: report.variant, consent: true })}>
              Разрешить учёт моих показаний
            </button>
          </div>
        </details>
      )}
    </section>
  );
}
