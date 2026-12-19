import { t } from "../lib/i18n.ts";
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
        {t("TripSplitSheet.paidBy")}
        <select value={payment?.payer ?? 0} onChange={(e) => {
          const payer = Number(e.target.value);
          onChange(payer ? {
            expenseId: expense.id, payer, shares: payment?.shares ?? people.map((_, i) => i + 1),
          } : undefined);
        }}>
          <option value="0">{t("TripSplitSheet.doNotSplit")}</option>
          {people.map((name, i) => <option key={i} value={i + 1}>{name}</option>)}
        </select>
      </label>
      {payment && (
        <div className="trip-split-shares" role="group" aria-label={t("TripSplitSheet.splitBetween")}>
          <span className="maintenance-meta">{t("TripSplitSheet.splitBetween")}</span>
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
          {!payment.shares.length && <span role="alert" className="sheet-error-box">{t("TripSplitSheet.selectAtLeastOnePerson")}</span>}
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
  const people = participants.map((name, i) => name.trim() || t("TripSplitSheet.travelerValue", { value: i + 1 }));
  const byId = new Map(payments.map((p) => [p.expenseId, p]));
  const remove = (i: number) => {
    const next = withoutParticipant(payments, i + 1);
    const proceed = () => onChange({ ...data, participants: participants.filter((_, n) => n !== i), payments: next });
    if (payments.length !== next.length) {
      ask({ message: t("TripSplitSheet.removeThisPersonExpensesWithNoPayerOr"), proceed });
    } else {
      proceed();
    }
  };
  return (
    <>
      <section className="section-block">
        <h3 className="section-title">{t("TripSplitSheet.travelers")}</h3>
        <p className="maintenance-meta">{t("TripSplitSheet.enterNamesOrNicknamesEveryoneWithGarageAccess")}</p>
        <div className="form-group">
          {participants.map((name, i) => (
            <div className="form-cell" key={i}>
              <input aria-label={t("TripSplitSheet.travelerValue", { value: i + 1 })} placeholder={t("TripSplitSheet.travelerValue", { value: i + 1 })} value={name}
                maxLength={40} autoComplete="off" onChange={(e) => onChange({
                  ...data, participants: participants.with(i, e.target.value),
                })} />
              {participants.length > 2 && <button className="section-action" type="button" onClick={() => remove(i)}
                aria-label={t("TripSplitSheet.removeTravelerValue", { value: i + 1 })}>{t("TripSplitSheet.delete")}</button>}
            </div>
          ))}
          {participants.length < 20 && <button className="ios-row plain-sep section-action" type="button"
            onClick={() => onChange({ ...data, participants: [...participants, ""] })}>{t("TripSplitSheet.addTraveler")}</button>}
        </div>
      </section>
      <section className="section-block">
        <h3 className="section-title">{t("TripSplitSheet.sharedExpenses")} {payments.length} {t("TripSplitSheet.of")} {expenses.length}</h3>
        <p className="maintenance-meta">{expenses.length
          ? t("TripSplitSheet.chooseWhoPaidAndWhoSharesEachCost")
          : t("TripSplitSheet.addTripExpensesToSplitThemBetweenTravelers")}</p>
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
  if (!data.participants.length) return <p className="maintenance-meta">{t("TripSplitSheet.addTravelersAndChooseSharedExpensesToCreate")}</p>;
  const result = settleTrip(data);
  if (!result) return <p role="alert">{t("TripSplitSheet.thisAmountIsTooLargeToSplitAccurately")}</p>;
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
        <span className="maintenance-meta">{t("TripSplitSheet.sharedExpenses")} {data.payments.length} {t("TripSplitSheet.of")} {data.expenses.length}</span>
        <strong className="trip-total">{money(result.total)}</strong>
        <span className="maintenance-meta">{t("TripSplitSheet.amountsUpdateFromTheLogIncludeNewExpenses")}</span>
      </div>
      <section className="section-block">
        <h3 className="section-title">{t("TripSplitSheet.whoPaysWhom")}</h3>
        <div className="form-group trip-split-group">
          {result.transfers.map(({ from, to, amount }, i) => (
            <div className="trip-line" key={i}><span>{from} → {to}</span><strong>{money(amount)}</strong></div>
          ))}
          {!result.transfers.length && (result.total ? t("TripSplitSheet.everyoneIsSettled") : t("TripSplitSheet.noSharedExpenses"))}
        </div>
        {result.total > 0 && <button type="button" className="maintenance-action" onClick={() => void send()}>
          {typeof navigator.share === "function" ? t("TripSplitSheet.shareSplit") : t("TripSplitSheet.copySplit")}
        </button>}
        {copy === "done" && <span role="status">{t("TripSplitSheet.splitCopied")}</span>}
        {copy === "manual" && <textarea aria-label={t("TripSplitSheet.copyTheSplitManually")} readOnly rows={7}
          value={message} onFocus={(event) => event.target.select()} />}
      </section>
      <section className="section-block">
        <h3 className="section-title">{t("TripSplitSheet.travelers")}</h3>
        <div className="form-group trip-split-group">
          {result.people.map((person) => (
            <div key={person.name}>
              <strong>{person.name}</strong>
              <div className="maintenance-meta">{t("TripSplitSheet.paid")} {money(person.paid)} {t("TripSplitSheet.share")} {money(person.share)}</div>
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
    else if (draft && writable) ask({ message: t("TripSplitSheet.leaveWithoutSavingTheSplit"), proceed: onClose });
    else onClose();
  };
  const names = draft?.participants.map((name) => name.trim().toLowerCase()) ?? [];
  const invalid = draft && (!names.every(Boolean) || new Set(names).size !== names.length
    ? t("TripSplitSheet.giveEachTravelerADifferentName") : draft.payments.some((p) => !p.shares.length)
      ? t("TripSplitSheet.selectTravelersForEachExpense") : "");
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
      title={t("TripSplitSheet.sharedExpenses2")} onClose={close} dismissDisabled={save.isPending}
      leftAction={<button className="sheet-nav-btn left" type="button" onClick={close} disabled={save.isPending}>{t("TripSplitSheet.back")}</button>}
      bottomAction={current && writable && (confirm ? <>
        <div role="alert">{confirm.message}</div>
        <div className="trip-actions">
          <button type="button" className="maintenance-action" onClick={() => ask(null)}>{t("TripSplitSheet.cancel")}</button>
          <button type="button" className="maintenance-action danger" onClick={() => {
            ask(null);
            confirm.proceed();
          }}>{t("TripSplitSheet.confirm")}</button>
        </div>
      </> : <>
        {stale && <div role="alert" className="sheet-error-box">{t("TripSplitSheet.theDataHasChanged")} <button className="section-action"
          type="button" onClick={() => ask({ message: t("TripSplitSheet.replaceYourEditsWithTheSavedData"), proceed: refresh })}>{t("TripSplitSheet.refreshSplit")}</button></div>}
        {save.error && !stale && <div role="alert" className="sheet-error-box">{getErrorMessage(save.error)}</div>}
        {invalid && <div className="maintenance-meta">{invalid}</div>}
        <button className="sheet-primary-btn" type="button" disabled={busy || !!stale || !!invalid} onClick={submit}>
          {save.isPending ? t("TripSplitSheet.saving") : draft ? t("TripSplitSheet.saveSplit") : current.participants.length ? t("TripSplitSheet.editSplit") : t("TripSplitSheet.splitExpenses")}
        </button>
      </>)}>
      {(query.error || query.isPaused) && <div role="status" className="maintenance-query-state">
        {query.isPaused ? t("TripSplitSheet.connectToCalculateShares") : getErrorMessage(query.error)}
        <button className="section-action" type="button" onClick={() => void query.refetch()}>{t("TripSplitSheet.retry")}</button>
      </div>}
      {query.isLoading && <p role="status">{t("TripSplitSheet.loadingExpenses")}</p>}
      <div className="trip-split">
        <h3>{trip.name}</h3>
        {draft && writable
          ? <fieldset disabled={save.isPending || !!confirm}>
              <Editor data={draft} ask={ask} onChange={(next) => { setDraft(next); save.reset(); }} />
              {!!report?.participants.length && <button className="maintenance-action danger" type="button" disabled={busy || !!stale}
                onClick={() => ask({
                  message: t("TripSplitSheet.deleteTravelersAndTheSplitExpensesWillRemain"),
                  proceed: () => save.mutate({ revision: draft.revision, participants: [], payments: [] }),
                })}>{t("TripSplitSheet.deleteSplit")}</button>}
            </fieldset>
          : report && <Result key={report.revision} data={report} name={trip.name} />}
        {!writable && <p className="maintenance-meta">{t("TripSplitSheet.thisSplitIsReadOnly")}</p>}
      </div>
    </DraggableSheet>
  );
}
