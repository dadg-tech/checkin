import { useId, useState, type ReactNode } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import type { CarResponse, Expense, Trip } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatLiters, formatOdometerKm, formatWrappableKopecks as money, parseOdometerKm } from "../lib/money.ts";
import { useSaveTripMutation, useTripExpensesQuery, useTripsQuery } from "../lib/queries.ts";
import { tripFormSchema } from "../lib/trips.ts";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { ExpenseRow } from "./ExpenseRow.tsx";
import { CategoryIcon, ChevronRightIcon, Icon } from "./Icons.tsx";
import { MaintenanceInput } from "./MaintenanceFormSheet.tsx";
import { RecordByline } from "./RecordByline.tsx";
import { TripSplitSheet } from "./TripSplitSheet.tsx";
import "./TripsSheet.css";

interface Props {
  car: CarResponse;
  archived: boolean;
  offline: boolean;
  onClose: () => void;
  onAddExpense: () => void;
  onEditExpense: (expense: Expense) => void;
}

function tripDates({ startDate, endDate }: Trip) {
  const year = new Date().getFullYear();
  const start = formatDateRu(startDate, year);
  if (!endDate) return `С ${start}`;
  return startDate === endDate ? start : `${start} — ${formatDateRu(endDate, year)}`;
}

function TripHistory({ items, onSelect }: { items: Trip[]; onSelect: (id: number) => void }) {
  if (!items.length) return null;
  return (
    <section className="section-block" aria-label="История поездок">
      <h3 className="section-title">История поездок</h3>
      <div className="form-group">
        {items.map((trip) => (
          <button key={trip.id} type="button" className="ios-row plain-sep trip-history-row" onClick={() => onSelect(trip.id)}>
            <span className="maintenance-row-text">
              <span className="maintenance-row-title">{trip.name}</span>
              <span className="maintenance-meta">{tripDates(trip)} · {formatOdometerKm(trip.distanceKm)}</span>
            </span>
            <span className="row-right">
              <span className="row-amount tnum">{money(trip.totalKopecks)}</span>
              <ChevronRightIcon />
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function TripExpenses({ id, onEdit }: { id: number; onEdit: Props["onEditExpense"] }) {
  const expenses = useTripExpensesQuery(id);
  if (expenses.error || expenses.isPaused) {
    return (
      <div role="status" className="maintenance-query-state">
        {expenses.isPaused ? "Для загрузки расходов нужен интернет." : getErrorMessage(expenses.error)}
        <button type="button" className="section-action" onClick={() => void expenses.refetch()}>Повторить</button>
      </div>
    );
  }
  if (!expenses.data) return <p role="status">Загружаем расходы…</p>;
  const year = new Date().getFullYear();
  return (
    <div className="form-group">
      {expenses.data.items.map((expense) => (
        <ExpenseRow key={expense.id} expense={expense} referenceYear={year} onSelect={onEdit} />
      ))}
    </div>
  );
}

function TripSummary({ trip, writable, onEdit }: { trip: Trip; writable: boolean; onEdit: Props["onEditExpense"] }) {
  const [showEntries, setShowEntries] = useState(false);
  const remaining = trip.budgetKopecks === null ? null : trip.budgetKopecks - trip.totalKopecks;
  const lastKm = trip.endOdometerKm ?? trip.startOdometerKm + trip.distanceKm;
  return (
    <>
      <section className="form-group trip-summary tnum" aria-label="Итоги поездки">
        <div className="trip-title">
          <Icon name="route" size={26} />
          <div>
            <h3>{trip.name}</h3>
            <span className="maintenance-meta">{tripDates(trip)}</span>
            <RecordByline author={trip.createdBy} />
          </div>
        </div>
        <div>
          <div className="maintenance-meta">Потрачено</div>
          <strong className="trip-total">{money(trip.totalKopecks)}</strong>
          {remaining !== null && trip.budgetKopecks !== null && (
            <div className="trip-budget" data-over={remaining < 0}>
              <progress aria-label="Потрачено из бюджета" value={Math.min(trip.totalKopecks, trip.budgetKopecks)}
                max={trip.budgetKopecks} />
              <div className="trip-line">
                <strong>{remaining < 0 ? "Перерасход" : "Осталось"} {money(Math.abs(remaining))}</strong>
                <span>Бюджет {money(trip.budgetKopecks)}</span>
              </div>
            </div>
          )}
        </div>
        <div className="trip-distance">
          <div className="trip-line">
            <span>Пройдено</span>
            <strong>{formatOdometerKm(trip.distanceKm)}</strong>
          </div>
          <div className="trip-readings">
            <span>Старт<strong>{formatOdometerKm(trip.startOdometerKm)}</strong></span>
            <span>{trip.endDate ? "Финиш" : "Сейчас"}<strong>{formatOdometerKm(lastKm)}</strong></span>
          </div>
        </div>
        {trip.costPerKmKopecks !== null && (
          <div className="trip-line"><span>Стоимость 1 км</span><strong>{money(trip.costPerKmKopecks)}</strong></div>
        )}
        {trip.fuelCount > 0 && (
          <div className="trip-line">
            <span>Заправок за поездку · {trip.fuelCount}</span>
            <strong>{trip.totalLiters > 0 ? formatLiters(trip.totalLiters) : "Объём не указан"}</strong>
          </div>
        )}
      </section>
      {trip.entryCount > 0 ? (
        <section className="section-block">
          <div className="section-head">
            <h3 className="section-title">Расходы · {trip.entryCount}</h3>
            <button type="button" className="section-action" onClick={() => setShowEntries(!showEntries)}>
              {showEntries ? "По категориям" : "Все записи"}
            </button>
          </div>
          {showEntries ? <TripExpenses id={trip.id} onEdit={onEdit} /> : (
            <ul className="form-group trip-categories" aria-label="Расходы по категориям">
              {trip.byCategory.map((row) => (
                <li key={row.category} className="ios-row static operation-row" data-category={row.category}>
                  <span className="row-left">
                    <span className="row-glyph"><CategoryIcon category={row.category} size={19} /></span>
                    <span>{getCategoryMeta(row.category).label} <span className="maintenance-meta">× {row.count}</span></span>
                  </span>
                  <strong className="row-right row-amount tnum">{money(row.totalKopecks)}</strong>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <p className="maintenance-meta">{trip.endDate || !writable ? "За поездку нет расходов." :
          "Пока нет расходов. Добавьте первый здесь или отправьте чек в Telegram."}</p>
      )}
    </>
  );
}

function TripForm({ car, finishing, disabled, onClose, onSaved, children }: {
  car: CarResponse;
  finishing?: Trip;
  disabled: boolean;
  onClose: () => void;
  onSaved: (trip: Trip) => void;
  children: ReactNode;
}) {
  const formId = useId();
  const [idempotencyKey] = useState(generateIdempotencyKey);
  const save = useSaveTripMutation();
  const currentKm = Math.max(car.odometerKm, finishing ? finishing.startOdometerKm + finishing.distanceKm : 0);
  const { register, handleSubmit, watch, formState: { errors } } = useForm({
    values: { name: finishing?.name ?? "", odometerKm: currentKm ? String(currentKm) : "", budget: "" },
    resetOptions: { keepDirtyValues: true },
    resolver: zodResolver(tripFormSchema(currentKm)),
  });
  const finishKm = finishing && parseOdometerKm(watch("odometerKm"));
  const submit = handleSubmit((body) => {
    if (save.isPending || disabled) return;
    const utcOffsetMinutes = -new Date().getTimezoneOffset();
    save.mutate(finishing
      ? { id: finishing.id, body: { odometerKm: body.odometerKm, utcOffsetMinutes } }
      : { body: { ...body, utcOffsetMinutes }, idempotencyKey }, { onSuccess: onSaved });
  });
  return (
    <DraggableSheet open formLayout focusOnOpen title={finishing ? "Финиш" : "Поездки"} onClose={onClose}
      dismissDisabled={save.isPending}
      leftAction={<button type="button" className="sheet-nav-btn left" disabled={save.isPending}
        onClick={onClose}>{finishing ? "Назад" : "Закрыть"}</button>}
      bottomAction={
        <>
          {save.error && <div role="alert" className="sheet-error-box">{getErrorMessage(save.error)}</div>}
          <button type="submit" form={formId} className="sheet-primary-btn" disabled={save.isPending || disabled}>
            {save.isPending ? "Сохраняем…" : finishing ? "Подтвердить финиш" : "Начать поездку"}
          </button>
        </>
      }>
      <form className="maintenance-form" id={formId} onSubmit={submit} noValidate aria-busy={save.isPending}>
        <div className="trip-title">
          <Icon name="route" size={26} />
          <div>
            <h3>{finishing?.name ?? car.name}</h3>
            <p className="maintenance-meta">{finishing
              ? `На старте было ${formatOdometerKm(finishing.startOdometerKm)}. Проверьте пробег и внесите последние расходы до финиша.`
              : "С момента старта и до финиша учтём новые расходы машины за дни поездки, в том числе из Telegram."}</p>
          </div>
        </div>
        <fieldset className="form-group maintenance-fields" disabled={save.isPending}>
          {!finishing && <MaintenanceInput label="Название поездки" registration={register("name")}
            error={errors.name?.message} placeholder="Москва — Казань" />}
          <MaintenanceInput label={finishing ? "Пробег на финише, км" : "Пробег на старте, км"} registration={register("odometerKm")}
            inputMode="numeric" placeholder="По одометру" error={errors.odometerKm?.message} />
          {!finishing && <MaintenanceInput label="Бюджет, ₽" registration={register("budget")}
            inputMode="decimal" placeholder="Необязательно" error={errors.budget?.message} />}
        </fieldset>
        {finishing && (
          <div className="trip-line tnum" role="status">
            <span>За поездку</span>
            <strong>{finishKm && finishKm >= currentKm ? formatOdometerKm(finishKm - finishing.startOdometerKm) : "—"}</strong>
          </div>
        )}
        <p className="maintenance-meta">Новый пробег сохранится в журнале машины.</p>
      </form>
      {children}
    </DraggableSheet>
  );
}

export default function TripsSheet({ car, archived, offline, onClose, onAddExpense, onEditExpense }: Props) {
  const { readOnly, canChangeRecord } = useGarageAccess();
  const trips = useTripsQuery(false);
  const [selectedId, select] = useState<number | null>(null);
  const [finishingId, finish] = useState<number | null>(null);
  const [splitId, split] = useState<number | null>(null);
  const active = trips.data?.items.find((trip) => !trip.endDate);
  const history = trips.data?.items.filter((trip) => trip.endDate) ?? [];
  const selected = history.find((trip) => trip.id === selectedId);
  const writable = !readOnly && !archived;
  const canFinish = active && writable && canChangeRecord(active.createdBy);
  const disabled = offline || trips.isPaused || trips.isError;
  const notice = disabled && (
    <div role="status" className="maintenance-query-state">
      {offline || trips.isPaused ? "Для обновления поездок нужен интернет." : getErrorMessage(trips.error)}
      <button type="button" className="section-action" onClick={() => void trips.refetch()}>Повторить</button>
    </div>
  );
  const list = <TripHistory items={history} onSelect={select} />;
  const finishing = canFinish && active.id === finishingId ? active : undefined;

  const splitTrip = trips.data?.items.find((item) => item.id === splitId);
  if (splitTrip) {
    return <TripSplitSheet key={splitTrip.id} trip={splitTrip} writable={writable && canChangeRecord(splitTrip.createdBy)}
      onClose={() => {
        if (splitTrip.endDate) select(splitTrip.id);
        split(null);
      }} />;
  }

  if (trips.data && !selected && writable && (!active || finishing)) {
    return (
      <TripForm key={finishing?.id ?? "start"} car={car} finishing={finishing} disabled={disabled}
        onClose={finishing ? () => finish(null) : onClose}
        onSaved={(trip) => {
          finish(null);
          if (trip.endDate) select(trip.id);
        }}>
        {notice}
        {!finishing && list}
      </TripForm>
    );
  }

  const trip = selected ?? active;
  const back = () => select(null);
  return (
    <DraggableSheet key={trip?.id} open formLayout focusOnOpen focusableBody title={selected ? "Итоги" : active ? "В пути" : "Поездки"}
      onClose={selected ? back : onClose}
      leftAction={<button className="sheet-nav-btn left" type="button" onClick={onClose}>Закрыть</button>}
      rightAction={selected && <button className="sheet-nav-btn right" type="button" onClick={back}>К списку</button>}
      bottomAction={active && !selected && writable && (
        <div className="trip-actions">
          <button type="button" className="sheet-primary-btn" disabled={disabled} onClick={onAddExpense}>Добавить расход</button>
          {canFinish && <button type="button" className="maintenance-action" disabled={disabled}
            onClick={() => finish(active.id)}>Завершить поездку</button>}
        </div>
      )}>
      {notice}
      {trips.isLoading && <p role="status">Загружаем поездки…</p>}
      {trip && <TripSummary trip={trip} writable={writable} onEdit={onEditExpense} />}
      {trip && <button className="maintenance-action" type="button" onClick={() => split(trip.id)} disabled={disabled}>
        Общие расходы и переводы
      </button>}
      {!selected && active && writable && !canFinish && (
        <p className="maintenance-meta">Завершить поездку может её автор или владелец машины.</p>
      )}
      {!selected && !writable && <p className="maintenance-meta">Поездки доступны только для просмотра.</p>}
      {!selected && list}
    </DraggableSheet>
  );
}
