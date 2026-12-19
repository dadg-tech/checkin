import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { BmwClubConsent, BmwClubMean, BmwClubMileageConsent, BmwClubReport, CarResponse } from "@shared/types";
import { getErrorMessage } from "../../lib/api.ts";
import { suggestBMW, variantId, variants } from "../../lib/bmw-guide.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { formatMonthRu } from "../../lib/date.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatConsumption, formatKopecks, formatOdometerKm, formatWrappableKopecks } from "../../lib/money.ts";
import { operations } from "../../lib/operations.ts";
import { useBmwClubQuery } from "../../lib/queries.ts";
import { ClubForecast, type ForecastProps } from "./ClubForecast.tsx";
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
        <strong>Сравните затраты на такую же BMW</strong>
        <p>Покажем средние расходы, расход топлива, стоимость сервиса и частые ремонты у владельцев BMW с тем же шасси и двигателем.</p>
        <p className="own-note">Для каждого показателя нужны данные хотя бы десяти владельцев.</p>
      </div>
      <label>Кузов
        <select value={body} required disabled={pending} onChange={event => {
          setBody(event.target.value);
          setVariant("");
          setConsent(false);
        }}>
          <option value="">Выберите кузов BMW</option>
          {chassis.map(code => <option key={code}>{code}</option>)}
        </select>
      </label>
      <label>Модификация и двигатель
        <select value={variant} required disabled={!body || pending} onChange={event => {
          setVariant(event.target.value);
          setConsent(false);
        }}>
          <option value="">Выберите модификацию</option>
          {variants.filter(v => v.chassis === body).map(v => (
            <option key={variantId(v)} value={variantId(v)}>{v.model} · {v.engine}</option>
          ))}
        </select>
      </label>
      <label>Город для сравнения цен на сервис
        <select value={city} disabled={pending} onChange={event => {
          setCity(event.target.value);
          setConsent(false);
        }}>
          <option value="">Не указывать</option>
          {cities.map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
      <p className="own-note">
        С вашего согласия учитываем расходы, заправки, узлы ремонта и проблем, пробеги при установке и марки деталей из названий и артикулов за 12 полных месяцев. Данные обновляются вместе с журналом. Другие владельцы видят только сводные показатели. VIN, номер, заметки и чеки остаются в гараже.
        {" "}Для сравнения цен отдельных операций нужно ваше дополнительное подтверждение в заказ-наряде.
      </p>
      <label>
        <input type="checkbox" required disabled={pending} checked={consent} onChange={event => {
          setBody(body);
          setVariant(variant);
          setConsent(event.target.checked);
        }} />
        {" "}Разрешаю учитывать данные этой машины в статистике BMW Club
      </label>
      <button type="submit" className="own-primary" disabled={pending || !consent || !variant}>
        {pending ? "Подключаем…" : "Участвовать в сравнении"}
      </button>
      <p className="own-note">Согласие можно отозвать здесь в любой момент. После отзыва машину исключим из следующих расчётов.</p>
    </form>
  );
}

function Average({ label, sample, format = formatWrappableKopecks }: {
  label: string;
  sample?: BmwClubMean;
  format?: (value: number) => string;
}) {
  if (!sample) return null;
  return (
    <div className="own-row">
      <div>{label}<div className="own-note">{sample.owners}+ владельцев</div></div>
      <strong>{format(sample.value)}</strong>
    </div>
  );
}

function OperationPrices({ prices }: Pick<BmwClubReport, "prices">) {
  return <section className="own-card own-stack">
    <strong>Цены по операциям</strong>
    {prices?.length ? <>
      <p className="own-note">
        Обычная вилка — средняя половина оплат за 12 полных месяцев. Берём последнюю цену операции, которой поделился каждый владелец. Состав и марки материалов могут отличаться.
      </p>
      {prices.map(price => {
        const operation = operations.find(item => item.code === price.operation);
        if (!operation) return null;
        return <details key={[price.operation, price.city, price.withMaterials].join("/")}>
          <summary>
            {operation.title}
            <br /><strong>{formatKopecks(price.total.medianKopecks)}</strong>
            <span className="own-note"> · {price.withMaterials ? "с материалами" : "только работа"}
              <br />{price.city || "по всем городам"} · <span className="club-owners">{price.owners}+ владельцев</span></span>
          </summary>
          <div className="own-stack">
            {operation.scope && <p className="own-note">{operation.scope}</p>}
            {price.withMaterials && <ClubPriceRange label="Всего" range={price.total} />}
            <ClubPriceRange label="Работа" range={price.labor} />
            {price.withMaterials && <>
              <ClubPriceRange label="Материалы" range={price.materials} />
              <p className="own-note">Средние цены по работе, материалам и итогу считаем отдельно, поэтому их сумма может немного отличаться.</p>
            </>}
          </div>
        </details>;
      })}
    </> : <p>
      Для ориентира нужны цены одной операции минимум от 10 владельцев такой же BMW за 12 полных месяцев. Работы с материалами и без них сравниваем отдельно.
    </p>}
    <p className="own-note">
      Чтобы добавить цену, при подтверждении визита нажмите «Разделить работу и материалы». Выберите операцию, укажите цену работы и отметьте согласие для BMW Club.
    </p>
  </section>;
}

function ClubStats({ report, ...forecast }: ForecastProps) {
  const variant = variants.find(v => variantId(v) === report.variant);
  const hasCosts = report.monthlyKopecks || report.serviceKopecks || report.cityServiceKopecks || report.fuelTenths;
  const hasStats = hasCosts || report.issues?.length || report.repairs?.length || report.parts?.length;
  return (
    <div className="own-stack">
      <div role="status">
        <strong>{variant ? `BMW ${variant.model} · ${variant.chassis} · ${variant.engine}` : report.variant}</strong>
        <p className="own-note">{report.city && report.city + " · "}Участие включено</p>
        <p className="own-note">{formatMonthRu(report.from.slice(0, 7))} — {formatMonthRu(report.to.slice(0, 7))}</p>
      </div>
      {!hasStats && !report.prices?.length && (
        <div className="own-card own-stack">
          <strong>Ждём данные владельцев</strong>
          <p>Для общей статистики по одному показателю нужны данные хотя бы десяти владельцев BMW с тем же шасси и двигателем.</p>
        </div>
      )}
      <OperationPrices prices={report.prices} />
      {hasCosts && (
        <section className="own-card own-stack">
          <strong>Средние показатели</strong>
          <Average label="Месяц с расходами" sample={report.monthlyKopecks} />
          <Average label="День обслуживания" sample={report.serviceKopecks} />
          <Average label={`Сервис за день · ${report.city}`} sample={report.cityServiceKopecks} />
          <Average label="Топливо" sample={report.fuelTenths} format={n => formatConsumption(n / 10)} />
        </section>
      )}
      {(["repairs", "issues"] as const).map(kind => report[kind]?.length ? (
        <section key={kind} className="own-card own-stack">
          <strong>{kind === "repairs" ? "Ремонты по узлам" : "Замеченные проблемы"}</strong>
          {report[kind].map(row => (
            <div className="own-row" key={row.zone}>
              <span>{zoneNames[row.zone]}</span><span>{row.owners}+ владельцев</span>
            </div>
          ))}
        </section>
      ) : null)}
      <ClubForecast report={report} {...forecast} />
      {report.parts?.map(part => (
        <section className="own-card own-stack" key={part.category}>
          <strong>{part.category}</strong>
          <Average label="Пробег при установке" sample={part.installationKm} format={formatOdometerKm} />
          {part.brands?.map(b => (
            <div key={b.name} className="own-row"><span>{b.name}</span><span>{b.owners}+ владельцев</span></div>
          ))}
          <p className="own-note">Бренды распознаны по названиям и артикулам деталей. Совместимость с вашей машиной нужно проверить отдельно.</p>
        </section>
      ))}
      {hasStats && (
        <p className="own-note">
          В каждой группе учитываем одну машину владельца. Средние показатели считаем сначала для каждой машины, затем для группы. Расход топлива считаем между полными баками. Для среднего за день объединяем сервис за одну дату. Пробег берём на момент последней установки с известным показанием одометра.
          Публикуем округлённые показатели по десяти и более владельцам. Точность зависит от полноты журналов.
        </p>
      )}
      <p className="own-note">Чтобы сменить город или модификацию, отзовите согласие и выберите новые данные. Отзыв исключит машину из следующих расчётов.</p>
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
      {update.isPending ? "Сохраняем…" : "Отозвать согласие"}
    </button>
  );
  return (
    <div className="own-stack">
      {update.isError && <p className="own-error" role="alert">{getErrorMessage(update.error)}</p>}
      {update.isSuccess && update.variables === null && !report.data?.variant &&
        <p role="status">Согласие отозвано. Ваша машина исключена из статистики.</p>}
      {report.isPending ? <p role="status">Загружаем BMW Club…</p> : report.isError ? (
        <>
          <p className="own-error" role="alert">{getErrorMessage(report.error)}</p>
          <button type="button" onClick={() => void report.refetch()}>Повторить</button>
          {revoke}
        </>
      ) : report.data.variant ? (
        <>
          <ClubStats report={report.data} pending={update.isPending}
            setConsent={issueMileage => update.mutate({ issueMileage })} />
          {revoke}
        </>
      ) : readOnly || car.archivedAt ? (
        <p>Машина не участвует в статистике. Для подключения нужен доступ на запись и активная машина.</p>
      ) : (
        <JoinClub car={car} vin={vin} cities={report.data.cities} pending={update.isPending} submit={update.mutate} />
      )}
    </div>
  );
}

export function Club({ car, vin }: ClubProps) {
  const { editor } = useGarageAccess();
  if (editor) return <p>Участием в BMW Club управляет владелец гаража.</p>;
  return <ClubPanel key={car.id} car={car} vin={vin} />;
}
