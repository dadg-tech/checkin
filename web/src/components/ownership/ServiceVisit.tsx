import { useEffect, useRef, useState, type FormEvent } from "react";
import type { AgreedEstimate, CommitWorkOrderRequest, VisitPlan, VisitRevision, WorkOrderLine } from "@shared/types";
import { ApiError, getErrorMessage } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { todayIso } from "../../lib/date.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { checkEstimate, estimateFindings, estimateTextLimit } from "../../lib/estimate.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { t } from "../../lib/i18n.ts";
import { distanceLabel, kopecksToInputString, ledgerLabel, parseOdometerKm, parseRublesToKopecks } from "../../lib/money.ts";
import { useCommitWorkOrderMutation, useExpenseQuery, useExpensesQuery, useEstimatesQuery, useServiceBookQuery, useServiceMapQuery, useWarrantiesQuery } from "../../lib/queries.ts";
import { regional } from "../../lib/regional.ts";
import { readWorkshopDraft, workshopDraftKey, writeWorkshopDraft } from "../../lib/visit-draft.ts";
import { retainVisitDecisions } from "../../lib/visit-works.ts";
import { ReadingInput } from "../ReadingInput.tsx";
import { availablePayments, paymentLabel } from "../WorkPaymentField.tsx";
import { OrderComparison } from "./OrderComparison.tsx";
import { VisitWorks, useSuggestVisitWorks } from "./VisitWorks.tsx";
import WorkOrderCommitSheet, { VisitRevisions } from "./WorkOrderCommitSheet.tsx";

interface Draft {
  key: string;
  symptoms: string;
  questions: string;
  revisions: VisitRevision[];
  estimateId?: number;
  quote: VisitRevision;
  invoice: string;
  works: WorkOrderLine[];
  amount: string;
  date: string;
  km: string;
  months: string;
  pending?: CommitWorkOrderRequest;
  expenseId?: number;
  paymentId?: number;
  separatePayment?: string;
}

function emptyQuote(): VisitRevision {
  return { text: "", decisions: [] };
}

function emptyDraft(estimate?: AgreedEstimate): Draft {
  return {
    key: generateIdempotencyKey(), symptoms: "", questions: "", revisions: [],
    estimateId: estimate?.id, quote: { ...emptyQuote(), text: estimate?.text ?? "" },
    invoice: "", works: [{ title: "" }], amount: "", date: todayIso(), km: "", months: "",
  };
}

type VisitProps = { estimate?: AgreedEstimate; onBusy: (busy: boolean) => void; onClose: () => void };

export function ServiceVisit({ estimate, onBusy, onClose }: VisitProps) {
  const scope = useCarScope();
  const { readOnly } = useGarageAccess();
  if (readOnly) return <p>{t("ServiceVisit.readOnly")}</p>;
  const storageKey = workshopDraftKey(scope, "visit");
  return <VisitEditor key={storageKey} storageKey={storageKey} estimate={estimate} onBusy={onBusy} onClose={onClose} />;
}

function VisitEditor({ storageKey, estimate, onBusy, onClose }: VisitProps & { storageKey: string }) {
  const { currency } = useCarScope();
  const { manageCar, canChangeRecord } = useGarageAccess();
  const estimates = useEstimatesQuery();
  const book = useServiceBookQuery();
  const map = useServiceMapQuery();
  const warranties = useWarrantiesQuery();
  const commit = useCommitWorkOrderMutation();
  const { ready, suggest } = useSuggestVisitWorks();
  const [draft, setDraft] = useState(() => readWorkshopDraft<Draft>(storageKey) ?? emptyDraft(estimate));
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [resume] = useState(() => !!readWorkshopDraft<Draft>(storageKey));
  const [editing, setEditing] = useState(!!estimate);
  const submitting = useRef(false);
  const expense = useExpenseQuery(draft.expenseId ?? null);
  const selected = estimates.data?.items.find(item => item.id === draft.estimateId && canChangeRecord(item.createdBy));
  const payments = availablePayments(map.data).filter(entry => canChangeRecord(entry.createdBy));
  const existing = payments.find(entry => entry.id === draft.paymentId);
  const amount = existing?.amountKopecks ?? parseRublesToKopecks(draft.amount);
  const date = existing?.date ?? draft.date;
  const checkingNewPayment = !draft.paymentId && !!amount && /^\d{4}-\d{2}-\d{2}$/u.test(date) && !draft.pending && !draft.expenseId;
  const month = useExpensesQuery(date.slice(0, 7), checkingNewPayment);
  const copies = checkingNewPayment ? (month.data?.items ?? []).filter(entry =>
    entry.category === "service" && entry.date === date && entry.amountKopecks === amount && !entry.refundOfExpenseId) : [];
  const duplicateKey = copies.map(entry => entry.id).join(",");
  const km = parseOdometerKm(draft.km);
  const review = checkEstimate(draft.quote.text, book.data?.works ?? [], warranties.data?.items ?? [], todayIso(), [], currency);
  const rows = review.rows.filter(row => row.amountKopecks > 0);
  const revisions = draft.quote.text.trim() ? [...draft.revisions, draft.quote] : draft.revisions;
  const locked = commit.isPending || !!draft.pending;
  const invalidEstimate = !!draft.estimateId && (!selected || selected.expenseId != null);
  const invalidAmount = !!amount && draft.works.reduce((sum, row) => sum + (row.amountKopecks ?? 0), 0) > amount;
  const canSubmit = !!map.data && !!amount && !invalidAmount && !invalidEstimate && (!draft.km || !!km) &&
    (draft.paymentId ? !!existing : month.isSuccess && !month.isFetching) && (!duplicateKey || duplicateKey === draft.separatePayment);

  useEffect(() => {
    if (editing) setStorageUnavailable(!writeWorkshopDraft(storageKey, draft));
  }, [draft, editing, storageKey]);

  function change(patch: Partial<Draft>) {
    setEditing(true);
    setDraft(previous => ({ ...previous, ...patch }));
  }

  function finish() {
    writeWorkshopDraft(storageKey, undefined);
    onClose();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || (!draft.pending && !canSubmit)) return;
    const visit: VisitPlan = { symptoms: draft.symptoms, questions: draft.questions, revisions };
    const body: CommitWorkOrderRequest = draft.pending ?? {
      expenseId: existing?.id ?? 0, paidDate: date, paidKopecks: amount!,
      newPayment: existing ? undefined : { currency, comment: t("ServicePayment.workshopVisit"), expectedMatches: copies.length },
      estimateId: draft.estimateId, text: draft.invoice, odometerKm: km, works: draft.works, visit,
      warranty: manageCar && draft.months ? { title: t("ServiceVisit.warrantyTitle"), months: Number(draft.months) } : undefined,
    };
    if (!writeWorkshopDraft(storageKey, { ...draft, pending: body })) {
      setStorageUnavailable(true);
      return;
    }
    submitting.current = true;
    onBusy(true);
    change({ pending: body });
    try {
      const result = await commit.mutateAsync({ body, idempotencyKey: draft.key });
      change({ expenseId: result.expenseId, pending: undefined });
      writeWorkshopDraft(storageKey, { ...draft, expenseId: result.expenseId, pending: undefined });
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) {
        const separatePayment = error.code === "service_payments_changed" ? undefined : draft.separatePayment;
        change({ pending: undefined, separatePayment });
        writeWorkshopDraft(storageKey, { ...draft, pending: undefined, separatePayment });
        if (error.status === 409 || error.status === 404) {
          void estimates.refetch();
          void map.refetch();
        }
        if (error.code === "service_payments_changed") void month.refetch();
      }
    } finally {
      submitting.current = false;
      onBusy(false);
    }
  }

  if (draft.expenseId) {
    if (expense.data) return <WorkOrderCommitSheet payment={{ expense: expense.data }} estimate={selected} onBusy={onBusy} onClose={finish} />;
    return <div className="own-stack">
      <p role="status">{t("WorkOrderCommitSheet.visitRecorded")}</p>
      {expense.isError && <button type="button" onClick={() => void expense.refetch()}>{t("WorkOrderCommitSheet.retry")}</button>}
      <button type="button" onClick={finish}>{t("WorkOrderCommitSheet.done")}</button>
    </div>;
  }

  return <form className="own-stack" onSubmit={event => void submit(event)}>
    <p className="own-note" role="status">{storageUnavailable ? t("ServiceVisit.storageUnavailable") :
      resume ? t("ServiceVisit.resumed") : t("ServiceVisit.draftNotice")}</p>
    <fieldset className="own-stack" disabled={locked}>
      <label>{t("ServiceVisit.symptoms")}
        <textarea maxLength={4000} value={draft.symptoms} onChange={event => change({ symptoms: event.target.value })} />
      </label>
      <label>{t("ServiceVisit.questions")}
        <textarea maxLength={4000} value={draft.questions} onChange={event => change({ questions: event.target.value })} />
      </label>
      <label>{t("WorkOrderCommitSheet.approvedEstimate")}
        <select value={draft.estimateId ?? ""} onChange={event => {
          const estimateId = Number(event.target.value) || undefined;
          const estimate = estimates.data?.items.find(item => item.id === estimateId);
          change({ estimateId, quote: estimate ? { text: estimate.text, decisions: [] } : draft.quote });
        }}>
          <option value="">{t("WorkOrderCommitSheet.noEstimate")}</option>
          {invalidEstimate && <option disabled value={draft.estimateId}>{t("ServiceVisit.unavailableEstimate")}</option>}
          {estimates.data?.items.filter(item => item.expenseId == null && canChangeRecord(item.createdBy)).map(item =>
            <option key={item.id} value={item.id}>№{item.id} · {item.text.split("\n", 1)[0]?.slice(0, 80)}</option>)}
        </select>
      </label>
      <label>{t("ServiceVisit.quote")}
        <textarea maxLength={estimateTextLimit} value={draft.quote.text} onChange={event => {
          const text = event.target.value;
          change({ quote: { text, decisions: retainVisitDecisions(draft.quote, text) } });
        }} />
      </label>
      {rows.length > 0 && <div className="own-stack">
        <p className="own-note">{t("ServiceVisit.decisions")}</p>
        {rows.map(row => <div key={row.line}>
          <label>{row.name}
          <select value={draft.quote.decisions.find(item => item.line === row.line)?.status ?? ""}
            onChange={event => {
              const status = event.target.value;
              const decisions = draft.quote.decisions.filter(item => item.line !== row.line);
              if (status === "approved" || status === "deferred") {
                decisions.push({ line: row.line, title: Array.from(row.name).slice(0, 120).join(""), status });
              }
              change({ quote: { ...draft.quote, decisions } });
            }}>
            <option value="">{t("ServiceVisit.undecided")}</option>
            <option value="approved">{t("ServiceVisit.approved")}</option>
            <option value="deferred">{t("ServiceVisit.deferred")}</option>
          </select>
          </label>
          {estimateFindings(row).map(note => <p className="own-note" key={note}>{note}</p>)}
        </div>)}
      </div>}
      {draft.revisions.length > 0 && <VisitRevisions revisions={draft.revisions} />}
      {draft.revisions.length < 4 && draft.quote.text.trim() &&
        <button type="button" onClick={() => change({ revisions })}>
          {t("ServiceVisit.revise")}
        </button>}
      <label>{t("WorkOrderCommitSheet.workOrderLines")}
        <textarea maxLength={estimateTextLimit} value={draft.invoice} onChange={event => change({ invoice: event.target.value })} />
      </label>
      {map.isError && <p role="alert">{t("ServicePayment.paymentsUnavailable")}{" "}
        <button type="button" onClick={() => void map.refetch()}>{t("ServicePayment.retry")}</button>
      </p>}
      {(payments.length > 0 || draft.paymentId) && <label>{t("ServiceVisit.payment")}
        <select value={draft.paymentId ?? ""} onChange={event => change({
          paymentId: Number(event.target.value) || undefined, separatePayment: undefined,
        })}>
          <option value="">{t("ServiceVisit.newPayment")}</option>
          {draft.paymentId && !existing && <option disabled value={draft.paymentId}>{t("ServiceVisit.unavailablePayment")}</option>}
          {payments.map(entry => <option key={entry.id} value={entry.id}>{paymentLabel(entry)}</option>)}
        </select>
      </label>}
      <label>{ledgerLabel(t("ServicePayment.paymentAmount"))}
        <input inputMode="decimal" required readOnly={!!existing}
          value={existing ? kopecksToInputString(existing.amountKopecks) : draft.amount}
          onChange={event => change({ amount: event.target.value, separatePayment: undefined })} />
      </label>
      <label>{t("ServicePayment.paymentDate")}
        <input type="date" required readOnly={!!existing} max={todayIso()} value={date}
          onChange={event => change({ date: event.target.value, separatePayment: undefined })} />
      </label>
      {duplicateKey && <label>
        <input type="checkbox" checked={draft.separatePayment === duplicateKey}
          onChange={event => change({ separatePayment: event.target.checked ? duplicateKey : undefined })} />
        {t("ServiceVisit.separatePayment")}
      </label>}
      {checkingNewPayment && month.isFetching && <p className="own-note" role="status">{t("ServicePayment.checkingTheLogbookForThisPayment")}</p>}
      {checkingNewPayment && month.isError && <p role="alert">{t("ServicePayment.couldNotCheckTheLogbook")}{" "}
        <button type="button" onClick={() => void month.refetch()}>{t("ServicePayment.retry")}</button>
      </p>}
      <label>{distanceLabel(t("WorkOrderCommitSheet.mileageAtVisitKm"))}
        <ReadingInput unit={regional.distance} inputMode="numeric" value={draft.km} onReading={km => change({ km })} />
      </label>
      {draft.km && !km && <p className="own-error">{t("WorkOrderCommitSheet.checkTheCarSMileage")}</p>}
      {manageCar && <label>{t("ServiceVisit.warrantyMonths")}
        <input type="number" min={1} max={120} value={draft.months} onChange={event => change({ months: event.target.value })} />
      </label>}
      <OrderComparison estimateText={draft.quote.text || revisions.at(-1)?.text} orderText={draft.invoice} paidKopecks={amount} useLedgerCurrency />
      {currency === "RUB" && draft.invoice.trim() && !!amount && ready && draft.works.length === 1 && !draft.works[0]!.title &&
        <button type="button" onClick={() => change({ works: suggest(draft.invoice, amount, selected) })}>{t("ServiceVisit.useInvoice")}</button>}
      <VisitWorks works={draft.works} onChange={works => change({ works })} />
      {invalidAmount && <p className="own-error" role="alert">{t("ServiceVisit.worksExceedPayment")}</p>}
    </fieldset>
    {commit.isError && <p role="alert" className="own-error">{getErrorMessage(commit.error)}</p>}
    <button type="submit" className="own-primary" disabled={commit.isPending || (!draft.pending && !canSubmit)}>
      {commit.isPending ? t("WorkOrderCommitSheet.saving") :
        draft.pending ? t("WorkOrderCommitSheet.retryConfirmation") : t("WorkOrderCommitSheet.confirmVisit")}
    </button>
    {!locked && <button type="button" onClick={finish}>{t("ServiceVisit.discard")}</button>}
  </form>;
}
