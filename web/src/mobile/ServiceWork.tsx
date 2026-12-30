import { useId, useLayoutEffect, useMemo, useRef, useState, type SubmitEvent } from "react";
import type { CreateServiceLogResponse, Expense, MaintenanceItem, WorkInput } from "@shared/types";
import { ReadingInput } from "../components/ReadingInput.tsx";
import { availablePayments } from "../components/WorkPaymentField.tsx";
import { ApiError, getErrorMessage, isRetryableWriteError } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { daysSinceIsoDate, todayIso } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { locale, t } from "../lib/i18n.ts";
import { distanceLabel, formatKopecks, kopecksToInputString, parseOdometerKm, parseRublesToKopecks } from "../lib/money.ts";
import { useCompleteMaintenanceItemMutation, useCreateRepairMutation, useServiceMapQuery, useTripsQuery, useUploadAttachmentMutation } from "../lib/queries.ts";
import { regional } from "../lib/regional.ts";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";
import { useMobile } from "./context.ts";
import { hasFreshMileage, isPlanTask, serviceDay, taskLabels } from "./ServiceData.ts";
import { ServiceForm, serviceField, serviceHint } from "./ServiceForm.tsx";

export interface ServiceWorkDraft {
  doneDate: string;
  odometerKm: number | null;
  name: string;
  amountKopecks?: number | null;
  text?: string;
  file?: File | null;
  inTrip?: boolean;
  tripId?: number;
}

interface WorkProps {
  draft?: ServiceWorkDraft;
  task?: MaintenanceItem;
  onEdit?: () => void;
  onPostpone?: () => void;
  onClose: () => void;
  onSaved: (message: string) => void;
}

type Payment = "" | "none" | "existing" | "new";
type WorkSubmission = { title: string; taskId?: number; payment: Payment; body: WorkInput; file?: File | null; idempotencyKey: string };
type Attachment = { result: CreateServiceLogResponse; payment: Payment; file: File; idempotencyKey: string };
const genericWords = new Set([
  "сервис", "ремонт", "работа", "работы", "замена", "заменил", "заменила", "поменял", "поменяла", "расход", "обслуживание", "оплата",
  "service", "repair", "work", "replace", "replaced", "replacement", "expense", "payment",
]);

function keywords(value: string) {
  const words = value.toLocaleLowerCase().replaceAll("ё", "е").match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter(word => word.length >= 3 && !genericWords.has(word)).map(word => word.slice(0, 4)));
}

function paymentScore(expense: Expense, words: Set<string>, terms: Set<string>, amount: number | null, today: string) {
  const days = amount === expense.amountKopecks ? daysSinceIsoDate(expense.date, today) : null;
  let score = days !== null && days >= 0 && days <= 30 ? 1 : 0;
  for (const term of terms) if (words.has(term)) score += 2;
  return score;
}

function workSaved(payment: Payment) {
  if (payment === "existing") return t("ServiceWork.workRecordedAndExpenseLinked");
  if (payment === "new") return t("ServiceWork.workAndExpenseRecorded");
  return t("ServiceWork.workAddedToHistory");
}

export function ServiceWorkSheet({ draft, task: fixedTask, onEdit, onPostpone, onClose, onSaved }: WorkProps) {
  const { currency } = useCarScope();
  const { car, maintenance, isOnline } = useMobile();
  const access = useGarageAccess();
  const writable = fixedTask ? access.canCompleteMaintenance(fixedTask) : access.canAssignMaintenance;
  const editable = writable && (!fixedTask || access.canChangeRecord(fixedTask.createdBy));
  const paymentMap = useServiceMapQuery(writable);
  const trips = useTripsQuery(true);
  const complete = useCompleteMaintenanceItemMutation();
  const create = useCreateRepairMutation();
  const upload = useUploadAttachmentMutation();
  const today = todayIso();
  const [doneDate, setDoneDate] = useState(draft?.doneDate ?? today);
  const [reading, setReading] = useState<string>();
  const [name, setName] = useState(draft?.name || undefined);
  const [taskId, setTaskId] = useState<number>();
  const [paymentOverride, setPaymentOverride] = useState<Payment>();
  const [expenseId, setExpenseId] = useState<number>();
  const [amount, setAmount] = useState(draft?.amountKopecks ? kopecksToInputString(draft.amountKopecks) : "");
  const [tripOverride, setTripOverride] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState<WorkSubmission>();
  const [attachmentRetry, setAttachmentRetry] = useState<Attachment>();
  const recovery = useRef<HTMLParagraphElement>(null);
  const submitting = useRef(false);
  const amountErrorId = useId();
  const readingErrorId = useId();

  const plan = fixedTask ? [] : (maintenance.maintenanceQuery.data?.items ?? [])
    .filter(task => isPlanTask(task) && access.canCompleteMaintenance(task));
  const selectedTask = fixedTask ?? plan.find(task => task.id === taskId);
  const workName = name ?? selectedTask?.title ?? "";
  const workTitle = workName.trim();
  const paymentTerms = useMemo(() => availablePayments(paymentMap.data).filter(expense => expense.amountKopecks > 0)
    .map(expense => ({ expense, words: keywords(expense.comment) })), [paymentMap.data]);
  const candidates = writable ? paymentTerms.filter(({ expense }) => access.canChangeRecord(expense.createdBy)) : [];
  const initialKm = draft ? draft.odometerKm : doneDate === today ? car.odometerKm : null;
  const odometerKm = reading === undefined ? initialKm || null : parseOdometerKm(reading);
  const mileage = reading ?? (initialKm && regional.distance === "km" ? initialKm.toLocaleString(locale) : String(initialKm || ""));
  // The newest dated reading becomes the current odometer, even for a past repair.
  const readingError = reading && odometerKm === null
    ? t("ServiceWork.checkTheOdometerReadingOrLeaveItBlank")
    : odometerKm && odometerKm < car.odometerKm && doneDate >= (car.odometerUpdatedAt ?? "").slice(0, 10)
      ? t("ServiceWork.mileageIsBelowThePreviousReadingCheckThe")
      : undefined;
  const invalidWork = !workTitle || !doneDate || doneDate > today || !!readingError;
  const activeTrip = trips.data?.items.find(trip => !trip.endDate);
  const draftTripId = draft?.tripId ?? (draft?.inTrip ? activeTrip?.id : undefined);
  const inTrip = !!activeTrip && (tripOverride ?? draftTripId) === activeTrip.id;
  const terms = keywords(workTitle);
  const amountKopecks = parseRublesToKopecks(amount);
  const ranked = candidates.map(({ expense, words }) => ({ expense, score: paymentScore(expense, words, terms, amountKopecks, doneDate) }))
    .sort((a, b) => b.score - a.score || b.expense.date.localeCompare(a.expense.date) || b.expense.id - a.expense.id);
  const similar = ranked.filter(({ score }) => score > 0);
  const others = ranked.slice(similar.length);
  const draftTerms = useMemo(() => keywords(draft?.name ?? ""), [draft?.name]);
  const draftAmount = draft?.amountKopecks ?? 0;
  const initialPayment = draftAmount <= 0 ? "none"
    : !paymentMap.data || candidates.some(({ expense, words }) => paymentScore(expense, words, draftTerms, draftAmount, doneDate) > 0) ? "" : "new";
  const payment = retry?.payment ?? attachmentRetry?.payment ?? paymentOverride ?? initialPayment;
  const existing = payment === "existing" ? candidates.find(({ expense }) => expense.id === expenseId)?.expense : undefined;
  const formLocked = busy || !!retry || !!attachmentRetry || !writable;
  const creating = payment === "new";
  const linking = payment === "existing";
  const invalidTask = !!taskId && !selectedTask;
  const invalidPayment = payment === "" || (linking && !existing) || (creating && amountKopecks === null);
  const changedReading = reading !== undefined && (readingError || odometerKm !== (initialKm || null));
  const dirty = Boolean(draft || doneDate !== today || changedReading || name?.trim() || taskId || expenseId || amount || inTrip || payment !== initialPayment || retry || attachmentRetry);
  const fixedLabels = fixedTask && taskLabels(fixedTask, currency, hasFreshMileage(car.odometerUpdatedAt));
  const { requestClose, requestLeave, discardDialog } = useDiscardChanges({
    dirty, busy, onClose: attachmentRetry ? () => onSaved(workSaved(attachmentRetry.payment)) : onClose,
  });
  useLayoutEffect(() => {
    if (!error || busy) return;
    recovery.current?.focus({ preventScroll: true });
    recovery.current?.scrollIntoView({ block: "center" });
  }, [busy, error]);

  async function saveAttachment({ result, payment, file, idempotencyKey }: Attachment) {
    await upload.mutateAsync({ file, idempotencyKey,
      target: payment === "new" && result.expense ? { expenseId: result.expense.id } : { serviceLogId: result.log.id },
    });
  }

  async function save(work: WorkSubmission | undefined) {
    if (submitting.current || !writable || !isOnline) return;
    submitting.current = true;
    setBusy(true);
    setError(undefined);
    let saved = attachmentRetry;
    try {
      if (!saved && work) {
        const { idempotencyKey, file } = work;
        const inlineFile = work.taskId && work.payment !== "new" ? file ?? null : null;
        const result = work.taskId
          ? await complete.mutateAsync({ id: work.taskId, body: work.body, idempotencyKey, file: inlineFile })
          : await create.mutateAsync({ body: { ...work.body, title: work.title }, idempotencyKey });
        setRetry(undefined);
        if (file && !inlineFile) saved = { result, payment: work.payment, file, idempotencyKey: generateIdempotencyKey() };
      }
      if (saved) await saveAttachment(saved);
      onSaved(workSaved(saved?.payment ?? work?.payment ?? "none"));
    } catch (err) {
      if (saved) {
        setAttachmentRetry(saved);
        setError(t("ServiceWork.theWorkWasSavedButTheAttachmentWas", { getErrorMessage: getErrorMessage(err) }));
      } else {
        // A dropped acknowledgement can hide a committed payment. Reconcile only the original request.
        setRetry(!(err instanceof ApiError) || isRetryableWriteError(err) ? work : undefined);
        setError(getErrorMessage(err));
        if (work?.payment === "existing" && err instanceof ApiError && [403, 404, 409].includes(err.status)) {
          void paymentMap.refetch();
        }
        if (work?.body.tripId && err instanceof ApiError && err.status >= 400 && err.status < 500) void trips.refetch();
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (retry || attachmentRetry) {
      void save(retry);
      return;
    }
    if (invalidWork || invalidTask || invalidPayment) return;
    // Task completion keeps the plan title. Save any distinct description in the work log.
    const text = draft?.text?.trim() ?? "";
    const comment = selectedTask && workTitle !== selectedTask.title.trim() && !text.includes(workTitle)
      ? [workTitle, text].filter(Boolean).join("\n") : text;
    const body: WorkInput = { doneDate, odometerKm, comment };
    if (existing) body.expenseId = existing.id;
    if (creating) {
      body.amountKopecks = amountKopecks;
      body.expenseCategory = "service";
      if (activeTrip) body.tripId = inTrip ? activeTrip.id : 0;
    }
    void save({ title: workTitle, taskId: selectedTask?.id, payment, body, file: draft?.file, idempotencyKey: generateIdempotencyKey() });
  }

  function option({ expense }: { expense: Expense }) {
    return <option key={expense.id} value={expense.id}>
      {[formatKopecks(expense.amountKopecks, { currency }), serviceDay(expense.date), expense.comment || t("ServiceWork.service")].join(" · ")}
    </option>;
  }

  return <ServiceForm title={fixedTask?.title ?? t("ServiceWork.recordWork")}
    sub={fixedLabels && [fixedLabels.rhythm, fixedLabels.estimate, fixedLabels.right].filter(Boolean).join(" · ")}
    onClose={requestClose} discardDialog={discardDialog} onSubmit={submit} busy={busy}
    disabled={!isOnline || !writable || (!attachmentRetry && !retry && (invalidWork || invalidTask || invalidPayment))}
    submitLabel={attachmentRetry ? t("ServiceWork.retryUpload") : retry ? t("ServiceWork.retrySaving")
      : fixedTask ? t("ServiceWork.recordCompletion") : t("ServiceWork.saveWork")}>
    <div className="service-work-meta grid grid-cols-[repeat(auto-fit,minmax(min(8rem,100%),1fr))] gap-2">
      <label className={serviceField}>{t("ServiceWork.workDate")}
        <span className="service-work-date grid min-w-0">
          <input className="input" type="date" name="doneDate" value={doneDate} max={today} required
            disabled={formLocked} onChange={event => setDoneDate(event.target.value)} />
          {doneDate && <span aria-hidden="true">{serviceDay(doneDate)}</span>}
        </span>
      </label>
      <label className={serviceField}>{distanceLabel(t("ServiceWork.odometerKm"))}
        <ReadingInput className="input" name="odometerKm" unit={regional.distance} value={mileage}
          placeholder={t("ServiceWork.notSet")} disabled={formLocked} onReading={setReading}
          aria-invalid={!!readingError || undefined} aria-describedby={readingError ? readingErrorId : undefined} />
      </label>
    </div>
    {readingError && <p className={`${serviceHint} mobile-service-error`} role="alert" id={readingErrorId}>{readingError}</p>}
    {!fixedTask && (plan.length > 0 || invalidTask) && <label className={serviceField}>{t("ServiceWork.taskFromPlan")}
      <select className="input" name="taskIndex" value={taskId ?? ""} disabled={formLocked} aria-invalid={invalidTask || undefined}
        onChange={event => {
          if (!workTitle) setName(undefined);
          setTaskId(Number(event.target.value) || undefined);
        }}>
        <option value="">{t("ServiceWork.noTask")}</option>
        {invalidTask && <option value={taskId} disabled>{t("ServiceWork.taskUnavailable")}</option>}
        {plan.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}
      </select>
    </label>}
    {!fixedTask && <label className={serviceField}>{t("ServiceWork.whatWasDone")}
      <input className="input" name="workName" maxLength={selectedTask ? 120 : 80} value={workName} required={!formLocked} pattern={".*\\S.*"}
        placeholder={t("ServiceWork.forExampleReplacedTheBrakePads")}
        readOnly={formLocked} onChange={event => setName(event.target.value)} />
    </label>}
    <label className={serviceField}>{t("ServiceWork.expense")}
      <select className="input" name="payment" value={payment} required disabled={formLocked}
        onChange={event => setPaymentOverride(event.target.value as Payment)}>
        <option value="" disabled>{t("ServiceWork.chooseHowToRecordTheExpense")}</option>
        <option value="none">{t("ServiceWork.noExpense")}</option>
        {(candidates.length > 0 || linking) && <option value="existing">{t("ServiceWork.linkAnExistingExpense")}</option>}
        <option value="new">{t("ServiceWork.recordANewExpense")}</option>
      </select>
    </label>
    {!linking && !!similar.length && <div className="flex flex-wrap items-center justify-between gap-2" data-payment-match>
      <p className={serviceHint} role="status">{t("ServiceWork.aSimilarExpenseWasFoundLinkItWithout")}</p>
      {!formLocked && <button type="button" className="btn-ghost min-h-tap" onClick={() => {
        setPaymentOverride("existing");
        setExpenseId(similar.length === 1 ? similar[0]!.expense.id : undefined);
      }}>{t("ServiceWork.linkAnExistingExpense")}</button>}
    </div>}
    {creating && paymentMap.isPending && <p className={serviceHint} role="status">
      {t("ServiceWork.checkingRecordedExpenses")}
    </p>}
    {writable && paymentMap.isError && !paymentMap.data && <div className="flex flex-wrap items-center justify-between gap-2">
      <p className={serviceHint} role="status">{t("ServiceWork.couldNotLoadServiceExpenses")}</p>
      <button type="button" className="btn-ghost min-h-tap" onClick={() => void paymentMap.refetch()}>{t("ServiceWork.retry")}</button>
    </div>}
    {linking && <label className={serviceField}>{t("ServiceWork.serviceExpense")}
      <select className="input" name="existing" value={expenseId ?? ""} disabled={formLocked} required
        onChange={event => setExpenseId(Number(event.target.value) || undefined)}>
        <option value="">{t("ServiceWork.selectAnExpense")}</option>
        {expenseId && !existing && <option value={expenseId} disabled>{t("ServiceWork.expenseUnavailable")}</option>}
        {similar.length ? <>
          <optgroup label={t("ServiceWork.similarExpenses")}>{similar.map(option)}</optgroup>
          {!!others.length && <optgroup label={t("ServiceWork.otherExpenses")}>{others.map(option)}</optgroup>}
        </> : others.map(option)}
      </select>
    </label>}
    {existing && <p className={serviceHint} data-payment-detail>
      {[existing.comment, formatKopecks(existing.amountKopecks, { currency }), serviceDay(existing.date), existing.tripId
        ? activeTrip && existing.tripId === activeTrip.id
          ? t("ServiceWork.includedInTripName", { name: activeTrip.name })
          : t("ServiceWork.includedInATrip") : ""].filter(Boolean).join(" · ")}
    </p>}
    {creating && <label className={serviceField}>{t("ServiceWork.costValue", { value: currency === "RUB" ? "₽" : currency })}
      <input className="input" name="amount" value={amount} inputMode="decimal" placeholder={t("ServiceWork.000")}
        required={!formLocked} readOnly={formLocked} aria-invalid={!!amount && amountKopecks === null}
        aria-describedby={!!amount && amountKopecks === null ? amountErrorId : undefined}
        onChange={event => setAmount(event.target.value)} />
      {!!amount && amountKopecks === null && <span id={amountErrorId} className="mobile-service-error" role="alert">
        {t("ServiceWork.enterAnAmountAboveZeroWithAtMost")}
      </span>}
    </label>}
    {creating && activeTrip && <label className="mobile-service-check flex min-h-tap items-center gap-2.5 py-1 text-caption font-[number:var(--weight-semibold)]">
      <input type="checkbox" name="trip" checked={inTrip} disabled={formLocked}
        onChange={event => setTripOverride(event.target.checked ? activeTrip.id : 0)} />
      <span>{t("ServiceWork.includeInTheActiveTrip")}<small>{activeTrip.name}</small></span>
    </label>}
    {creating && !trips.data && (trips.isError
      ? <div className="flex flex-wrap items-center justify-between gap-2">
          <p className={serviceHint} role="status">{t("ServiceWork.couldNotCheckTheActiveTrip")}</p>
          <button type="button" className="btn-ghost min-h-tap" onClick={() => void trips.refetch()}>{t("ServiceWork.retry")}</button>
        </div>
      : <p className={serviceHint} role="status">{t("ServiceWork.checkingActiveTrips")}</p>)}
    {draft?.file && <p className={serviceHint}>{t("ServiceWork.attachment")}: {draft.file.name}</p>}
    {!writable && <p className={serviceHint} role="status">{t("ServiceWork.yourAccessDoesNotAllowChangesToThis")}</p>}
    {writable && !isOnline && <p className={serviceHint} role="status">{t("ServiceWork.connectToTheInternetToRecordWork")}</p>}
    {error && <p ref={recovery} tabIndex={-1} className={`${serviceHint} mobile-service-error`} role="alert">
      {error}{retry && <> {t("CompleteWorkSheet.resubmitToConfirmThatThisRecordWasSaved")}</>}
    </p>}
    {attachmentRetry && <button type="button" className="btn-ghost" disabled={busy}
      onClick={() => onSaved(workSaved(attachmentRetry.payment))}>{t("ServiceWork.finishWithoutTheAttachment")}</button>}
    {fixedTask && (onEdit || (editable && onPostpone)) && <div className="service-task-tools flex flex-wrap items-center gap-2">
      {onEdit && <button type="button" className="btn-ghost" disabled={busy || !!retry || !!attachmentRetry} onClick={() => requestLeave(onEdit)}>
        {editable ? t("ServiceWork.edit") : t("MaintenanceAssigneeField.taskDetails")}
      </button>}
      {editable && onPostpone && <button type="button" className="btn-ghost" disabled={formLocked || !isOnline} onClick={() => requestLeave(onPostpone)}>{t("ServiceWork.postpone")}</button>}
    </div>}
  </ServiceForm>;
}
