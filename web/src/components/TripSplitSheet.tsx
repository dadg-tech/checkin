import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Trip, TripPayment, TripSplitInput, TripSplitReport } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu } from "../lib/date.ts";
import { formatWrappableKopecks as money } from "../lib/money.ts";
import { queryKeys } from "../lib/queries.ts";
import { settlementText, settleTrip, withoutParticipant } from "../lib/trip-split.ts";
import { DraggableSheet } from "./DraggableSheet.tsx";
import "./TripSplitSheet.css";

function Entry({ expense, people, payment, onChange }: {
  expense: TripSplitReport["expenses"][number];
  people: string[];
  payment?: TripPayment;
  onChange: (payment?: TripPayment) => void;
}) {
  const title = getCategoryMeta(expense.category).label;
  return (
    <div className="form-group trip-split-group" role="group" aria-label={`${title} · ${money(expense.amountKopecks)}`}>
      <div>
        <div className="trip-line"><strong>{title}</strong><strong>{money(expense.amountKopecks)}</strong></div>
        <span className="maintenance-meta">{formatDateRu(expense.date, new Date().getFullYear())}
          {expense.comment && ` · ${expense.comment}`}</span>
      </div>
      <label className="trip-line">
        Кто платил
        <select value={payment?.payer ?? 0} onChange={(e) => {
          const payer = Number(e.target.value);
          onChange(payer ? {
            expenseId: expense.id, payer, shares: payment?.shares ?? people.map((_, i) => i + 1),
          } : undefined);
        }}>
          <option value="0">Не делить</option>
          {people.map((name, i) => <option key={i} value={i + 1}>{name}</option>)}
        </select>
      </label>
      {payment && (
        <div className="trip-split-shares" role="group" aria-label="На кого делить">
          <span className="maintenance-meta">На кого делить</span>
          {people.map((name, i) => {
            const id = i + 1;
            const checked = payment.shares.includes(id);
            return (
              <label key={id}>
                <input type="checkbox" checked={checked} onChange={() => onChange({
                  ...payment, shares: checked ? payment.shares.filter((n) => n !== id) : [...payment.shares, id],
                })} />
                {name}
              </label>
            );
          })}
          {!payment.shares.length && <span role="alert" className="sheet-error-box">Выберите хотя бы одного участника</span>}
        </div>
      )}
    </div>
  );
}

interface Confirmation {
  message: string;
  proceed: () => void;
}

function Editor({ data, onChange, ask }: {
  ask: (confirmation: Confirmation) => void;
  data: TripSplitReport;
  onChange: (next: TripSplitReport) => void;
}) {
  const { participants, payments, expenses } = data;
  const people = participants.map((name, i) => name.trim() || `Участник ${i + 1}`);
  const byId = new Map(payments.map((p) => [p.expenseId, p]));
  const remove = (i: number) => {
    const next = withoutParticipant(payments, i + 1);
    const proceed = () => onChange({ ...data, participants: participants.filter((_, n) => n !== i), payments: next });
    if (payments.length !== next.length) {
      ask({ message: "Удалить участника? Траты без плательщика или долей выйдут из расчёта.", proceed });
    } else {
      proceed();
    }
  };
  return (
    <>
      <section className="section-block">
        <h3 className="section-title">Участники</h3>
        <p className="maintenance-meta">Укажите имена или прозвища попутчиков. Список виден в гараже. Гостям доступ не нужен.</p>
        <div className="form-group">
          {participants.map((name, i) => (
            <div className="form-cell" key={i}>
              <input aria-label={`Участник ${i + 1}`} placeholder={`Участник ${i + 1}`} value={name}
                maxLength={40} autoComplete="off" onChange={(e) => onChange({
                  ...data, participants: participants.with(i, e.target.value),
                })} />
              {participants.length > 2 && <button className="section-action" type="button" onClick={() => remove(i)}
                aria-label={`Удалить участника ${i + 1}`}>Удалить</button>}
            </div>
          ))}
          {participants.length < 20 && <button className="ios-row plain-sep section-action" type="button"
            onClick={() => onChange({ ...data, participants: [...participants, ""] })}>+ Добавить участника</button>}
        </div>
      </section>
      <section className="section-block">
        <h3 className="section-title">Общие расходы · {payments.length} из {expenses.length}</h3>
        <p className="maintenance-meta">{expenses.length
          ? "Выберите плательщика для общих трат. Отметьте тех, кто делит сумму поровну. Оставшиеся копейки распределим по одной с начала списка."
          : "Добавьте расходы в поездку, чтобы разделить их между участниками."}</p>
        {expenses.map((expense) => (
          <Entry key={expense.id} expense={expense} people={people} payment={byId.get(expense.id)} onChange={(next) => {
            const others = payments.filter((p) => p.expenseId !== expense.id);
            onChange({ ...data, payments: next ? [...others, next] : others });
          }} />
        ))}
      </section>
    </>
  );
}

function Result({ name, data }: { name: string; data: TripSplitReport }) {
  const [copy, setCopy] = useState<"done" | "manual" | null>(null);
  if (!data.participants.length) return <p className="maintenance-meta">Укажите попутчиков и выберите общие чеки. Здесь появится список переводов, которым можно поделиться.</p>;
  const result = settleTrip(data);
  if (!result) return <p role="alert">Сумма слишком велика для точного расчёта.</p>;
  const message = settlementText(name, result);
  const send = async () => {
    try {
      if (navigator.share) {
        await navigator.share({ text: message });
        return;
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
    }
    try {
      await navigator.clipboard.writeText(message);
      setCopy("done");
    } catch {
      setCopy("manual");
    }
  };
  return (
    <>
      <div className="form-group trip-split-group">
        <span className="maintenance-meta">Общие расходы · {data.payments.length} из {data.expenses.length}</span>
        <strong className="trip-total">{money(result.total)}</strong>
        <span className="maintenance-meta">Суммы обновляются из журнала. Новые расходы добавляйте в расчёт вручную.</span>
      </div>
      <section className="section-block">
        <h3 className="section-title">Кто кому переводит</h3>
        <div className="form-group trip-split-group">
          {result.transfers.map(({ from, to, amount }, i) => (
            <div className="trip-line" key={i}><span>{from} → {to}</span><strong>{money(amount)}</strong></div>
          ))}
          {!result.transfers.length && (result.total ? "Все в расчёте" : "Нет общих расходов")}
        </div>
        {result.total > 0 && <button type="button" className="maintenance-action" onClick={() => void send()}>
          {typeof navigator.share === "function" ? "Поделиться расчётом" : "Скопировать расчёт"}
        </button>}
        {copy === "done" && <span role="status">Расчёт скопирован</span>}
        {copy === "manual" && <textarea aria-label="Скопируйте расчёт вручную" readOnly rows={7}
          value={message} onFocus={(event) => event.target.select()} />}
      </section>
      <section className="section-block">
        <h3 className="section-title">Участники</h3>
        <div className="form-group trip-split-group">
          {result.people.map((person) => (
            <div key={person.name}>
              <strong>{person.name}</strong>
              <div className="maintenance-meta">Оплачено {money(person.paid)} · Доля {money(person.share)}</div>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

export function TripSplitSheet({ trip, writable, onClose }: {
  trip: Trip; writable: boolean; onClose: () => void;
}) {
  const { api, key } = useCarScope();
  const client = useQueryClient();
  const queryKey = key([...queryKeys.trips, trip.id, "split"]);
  const query = useQuery({
    queryKey, queryFn: ({ signal }) => api.getTripSplit(trip.id, signal), gcTime: 0, retry: false,
  });
  const [confirm, ask] = useState<Confirmation | null>(null);
  const [draft, setDraft] = useState<TripSplitReport | null>(null);
  const save = useMutation({
    networkMode: "always",
    mutationFn: (input: TripSplitInput) => api.saveTripSplit(trip.id, input),
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
      setDraft(null);
    },
  });
  const report = query.data;
  const current = draft ?? report;
  const close = () => {
    if (save.isPending) return;
    if (confirm) ask(null);
    else if (draft && writable) ask({ message: "Выйти без сохранения расчёта?", proceed: onClose });
    else onClose();
  };
  const names = draft?.participants.map((name) => name.trim().toLowerCase()) ?? [];
  const invalid = draft && (!names.every(Boolean) || new Set(names).size !== names.length
    ? "Введите разные имена участников." : draft.payments.some((p) => !p.shares.length)
      ? "Выберите участников каждого расхода." : "");
  const stale = draft && (draft.revision !== report?.revision || (save.error instanceof ApiError && save.error.status === 409));
  const refresh = async () => {
    const updated = await query.refetch();
    if (updated.isSuccess) {
      setDraft(null);
      save.reset();
    }
  };
  const busy = save.isPending || query.isFetching || query.isPaused || query.isError;
  const submit = () => {
    if (busy || !current || !writable) return;
    if (!draft) {
      setDraft(current.participants.length ? current : { ...current, participants: ["", ""] });
      return;
    }
    save.mutate({ revision: draft.revision, participants: draft.participants, payments: draft.payments });
  };
  return (
    <DraggableSheet key={draft ? "edit" : "result"} open formLayout focusOnOpen focusableBody
      title="Общие расходы" onClose={close} dismissDisabled={save.isPending}
      leftAction={<button className="sheet-nav-btn left" type="button" onClick={close} disabled={save.isPending}>Назад</button>}
      bottomAction={current && writable && (confirm ? <>
        <div role="alert">{confirm.message}</div>
        <div className="trip-actions">
          <button type="button" className="maintenance-action" onClick={() => ask(null)}>Отмена</button>
          <button type="button" className="maintenance-action danger" onClick={() => {
            ask(null);
            confirm.proceed();
          }}>Подтвердить</button>
        </div>
      </> : <>
        {stale && <div role="alert" className="sheet-error-box">Данные изменились. <button className="section-action"
          type="button" onClick={() => ask({ message: "Загрузить сохранённые данные вместо текущих правок?", proceed: refresh })}>Обновить расчёт</button></div>}
        {save.error && !stale && <div role="alert" className="sheet-error-box">{getErrorMessage(save.error)}</div>}
        {invalid && <div className="maintenance-meta">{invalid}</div>}
        <button className="sheet-primary-btn" type="button" disabled={busy || !!stale || !!invalid} onClick={submit}>
          {save.isPending ? "Сохраняем…" : draft ? "Сохранить расчёт" : current.participants.length ? "Изменить расчёт" : "Разделить расходы"}
        </button>
      </>)}>
      {(query.error || query.isPaused) && <div role="status" className="maintenance-query-state">
        {query.isPaused ? "Для расчёта нужен интернет." : getErrorMessage(query.error)}
        <button className="section-action" type="button" onClick={() => void query.refetch()}>Повторить</button>
      </div>}
      {query.isLoading && <p role="status">Загружаем расходы…</p>}
      <div className="trip-split">
        <h3>{trip.name}</h3>
        {draft && writable
          ? <fieldset disabled={save.isPending || !!confirm}>
              <Editor data={draft} ask={ask} onChange={(next) => { setDraft(next); save.reset(); }} />
              {!!report?.participants.length && <button className="maintenance-action danger" type="button" disabled={busy || !!stale}
                onClick={() => ask({
                  message: "Удалить участников и расчёт? Расходы останутся в журнале.",
                  proceed: () => save.mutate({ revision: draft.revision, participants: [], payments: [] }),
                })}>Удалить расчёт</button>}
            </fieldset>
          : report && <Result key={report.revision} data={report} name={trip.name} />}
        {!writable && <p className="maintenance-meta">Расчёт доступен только для просмотра.</p>}
      </div>
    </DraggableSheet>
  );
}
