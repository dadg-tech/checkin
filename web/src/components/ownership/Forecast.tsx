import { useMemo, useState } from "react";
import type { ForecastResult, MaintenanceItem, OdometerReading } from "@shared/types";
import { formatDateRu, formatMonthRu } from "../../lib/date.ts";
import { buildForecast, type ForecastEntry, type ForecastMonths } from "../../lib/forecast.ts";
import { formatWrappableKopecks as money } from "../../lib/money.ts";
import "./Forecast.css";

interface ForecastProps {
  initial?: ForecastResult;
  items: MaintenanceItem[];
  readings: OdometerReading[];
  today: string;
}

function byMonth(entries: ForecastEntry[]) {
  const groups = new Map<string, { entries: ForecastEntry[]; total: number; priced: number }>();
  for (const entry of entries) {
    const month = entry.date.slice(0, 7);
    const group = groups.get(month) ?? { entries: [], total: 0, priced: 0 };
    group.entries.push(entry);
    if (entry.amountKopecks != null) {
      group.total += entry.amountKopecks;
      group.priced++;
    }
    groups.set(month, group);
  }
  return [...groups];
}

export function Forecast({ initial, items, readings, today }: ForecastProps) {
  const [months, setMonths] = useState<ForecastMonths>(3);
  const plan = useMemo(() => months === 3 && initial ? initial : buildForecast(items, readings, today, months),
    [initial, items, readings, today, months]);
  const groups = byMonth(plan.entries);
  const max = Math.max(0, ...groups.map(([, group]) => group.total));
  const hasMileageGap = plan.unscheduled.length > 0 || plan.calendarOnly.length > 0;
  const year = Number(today.slice(0, 4));
  return (
    <div className="own-stack">
      <div role="group" aria-label="Срок прогноза" className="own-switch">
        {([3, 6, 12] as const).map(n => (
          <button type="button" key={n} aria-pressed={months === n} onClick={() => setMonths(n)}>{n} мес.</button>
        ))}
      </div>
      <div className="own-card own-stack" role="status" aria-atomic="true">
        <div>
          <div className="own-note">ТО и документы · {formatDateRu(today)} — {formatDateRu(plan.until, year)}</div>
          {plan.entries.length > plan.unknownCount ? (
            <>
              <div className="own-value">{money(plan.totalKopecks)}</div>
              <div>Средний резерв в месяц — {money(plan.monthlyReserveKopecks)}</div>
            </>
          ) : plan.entries.length ? (
            <strong>Добавьте стоимость работ в разделе «ТО»</strong>
          ) : (
            <strong>{items.length === 0 ? "Добавьте дела и документы в разделе «ТО»" :
              plan.incomplete ? "Недостаточно данных для прогноза" : "На этот период нет запланированных расходов"}</strong>
          )}
        </div>
        {plan.unknownCount > 0 && <p className="own-note">В сумму не вошли позиции без цены ({plan.unknownCount}).</p>}
        {plan.missingTarget.length > 0 && (
          <p className="own-note">
            Чтобы учесть «{plan.missingTarget.join("», «")}», укажите дату или пробег следующего выполнения в разделе «ТО».
          </p>
        )}
        {hasMileageGap && (
          <div className="own-note">
            {plan.unscheduled.length > 0 && <p>Не удалось рассчитать срок по пробегу для «{plan.unscheduled.join("», «")}».</p>}
            {plan.calendarOnly.length > 0 && <p>Учитываем только дату для «{plan.calendarOnly.join("», «")}».</p>}
            Для прогноза нужны растущие показания одометра за два разных дня в последние 90 дней.
          </div>
        )}
      </div>
      {groups.map(([month, group]) => (
        <section key={month} className="own-card own-stack">
          <div>
            <div className="own-row">
              <strong>{formatMonthRu(month)}</strong>
              <strong>{group.priced ? money(group.total) : "Без цены"}</strong>
            </div>
            {max > 0 && group.priced > 0 && (
              <progress className="forecast-bar" aria-hidden="true" max={max} value={group.total} />
            )}
          </div>
          {group.entries.map(entry => (
            <div key={entry.itemId + "/" + entry.date} className="own-row">
              <div>
                {entry.title}
                <div className="own-note">
                  {entry.reason === "overdue" ? "Просрочено" : formatDateRu(entry.date)}
                  {entry.reason === "mileage" && " · по пробегу"}
                  {entry.source === "history" && " · цена прошлой работы"}
                </div>
              </div>
              <span>{entry.amountKopecks != null ? money(entry.amountKopecks) : "Без цены"}</span>
            </div>
          ))}
        </section>
      ))}
      <p className="own-note">
        Считаем по ближайшему сроку из двух — дате или пробегу. Повторы отсчитываем от предполагаемого
        выполнения, просроченные дела учитываем сегодня. Берём цену из плана или последней работы.
        Топливо и внеплановый ремонт в прогноз не входят.
      </p>
    </div>
  );
}
