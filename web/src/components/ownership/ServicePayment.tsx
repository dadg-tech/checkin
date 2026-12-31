import { ledgerLabel } from "../../lib/money.ts";
import { ReadingInput } from "../ReadingInput.tsx";
import { regional } from "../../lib/regional.ts";
import { distanceLabel } from "../../lib/money.ts";
import { t } from '../../lib/i18n.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { AgreedEstimate, CarResponse, CreateExpenseRequest, Expense } from "@shared/types";
import { ApiError, getErrorMessage } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { formatDateRu, todayIso } from "../../lib/date.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { estimateTextLimit } from "../../lib/estimate.ts";
import { workOrderVisitComment, type WorkOrderPrefill } from "../../lib/work-order-prefill.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { readLastOrder } from "../../lib/last-order.ts";
import { formatOdometerKm, formatWrappableKopecks as money, kopecksToInputString, parseOdometerKm, parseRublesToKopecks } from "../../lib/money.ts";
import { useCreateExpenseMutation, useExpensesQuery, useServiceMapQuery } from "../../lib/queries.ts";
import { parseOrder } from "../../lib/work-order.ts";
import { availablePayments, paymentLabel } from "../WorkPaymentField.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { orderFileError } from "../../lib/receipt-file.ts";
import { OrderComparison } from "./OrderComparison.tsx";
import { PaymentCheckStatus, paymentCheckReady } from "./PaymentCheckStatus.tsx";

export const orderFiles = "image/jpeg,image/png,image/webp,application/pdf";

export interface VisitPayment {
  expense: Expense;
  text?: string;
  odometerKm?: number;
  /** Already read with the estimate. Attach it, do not scan it again. */
  sourceFile?: File;
  fromEstimate?: boolean;
  aiWorks?: WorkOrderPrefill["aiWorks"];
  aiMetricId?: number;
}

type Submission = { body: CreateExpenseRequest; file: File | null; idempotencyKey: string };

interface Props {
  importOrder?: Pick<CarResponse, "odometerKm" | "odometerUpdatedAt">;
  estimate?: AgreedEstimate;
  prefill?: WorkOrderPrefill;
  onEstimate?: () => void;
  onPlanVisit?: () => void;
  onReceipt?: () => void;
  onVisit: (payment: VisitPayment) => void;
  onClose: () => void;
  onBusy: (busy: boolean) => void;
  onDirty?: (dirty: boolean) => void;
}

export function ServicePayment({ importOrder, estimate, prefill, onEstimate, onPlanVisit, onReceipt, onClose, onVisit, onBusy, onDirty }: Props) {
  const { api, currency } = useCarScope();
  const { canChangeRecord, readOnly } = useGarageAccess();
  const map = useServiceMapQuery();
  const create = useCreateExpenseMutation();
  const [manual, setManual] = useState<string>();
  const [recognized, setRecognized] = useState("");
  const [manualDate, setDate] = useState<string | undefined>(() => importOrder ? undefined : (prefill?.date || todayIso()));
  const [manualKm, setKm] = useState<string | undefined>(() => prefill?.odometerKm ? String(prefill.odometerKm) : undefined);
  const [file, setFile] = useState<File | null>(() => importOrder ? null : (prefill?.file ?? null));
  const [text, setText] = useState(() => importOrder ? "" : (prefill?.text ?? ""));
  const [edited, setEdited] = useState<string>();
  const [different, setDifferent] = useState("");
  const raw = edited ?? text;
  const today = todayIso();
  const importing = !!importOrder;
  const rubleLedger = currency === "RUB";
  const draft = useMemo(() => importing ? readLastOrder(raw, today, currency) : undefined, [importing, raw, today, currency]);
  const suggestedAmount = draft?.amountKopecks ? kopecksToInputString(draft.amountKopecks) : recognized;
  const amount = manual ?? (rubleLedger ? suggestedAmount : "");
  const date = manualDate ?? draft?.date ?? "";
  const km = manualKm ?? String(draft?.odometerKm ?? "");
  const odometerKm = parseOdometerKm(km) ?? undefined;
  const measured = importOrder?.odometerUpdatedAt?.slice(0, 10);
  const conflicting = date && odometerKm && measured && importOrder &&
    ((date < measured && odometerKm > importOrder.odometerKm) || (date > measured && odometerKm < importOrder.odometerKm));
  const invalidKm = (!!km.trim() && !odometerKm) || !!conflicting;
  const [notice, setNotice] = useState("");
  const [reading, setReading] = useState(false);
  const [retry, setRetry] = useState<Submission>();
  const [saved, setSaved] = useState<VisitPayment>();
  const [initial] = useState(() => ({ file, text, date, km }));
  const dirty = !saved && !!(reading || retry || amount.trim() || file !== initial.file ||
    raw !== initial.text || date !== initial.date || km !== initial.km);
  useLayoutEffect(() => {
    onDirty?.(dirty);
    return () => onDirty?.(false);
  }, [dirty, onDirty]);
  const picker = useRef<HTMLInputElement>(null);
  const scan = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const [key] = useState(generateIdempotencyKey);
  const amountKopecks = parseRublesToKopecks(amount);
  const checkDuplicates = !!(importing && date && date <= today && amountKopecks && !retry);
  const month = useExpensesQuery(date.slice(0, 7), checkDuplicates);
  const matches = checkDuplicates ? (month.data?.items ?? []).filter(e =>
    e.category === "service" && e.date === date && e.amountKopecks === amountKopecks) : [];
  const matchedIds = matches.map(e => e.id).join(",");
  const duplicateCheckBlocked = checkDuplicates && (!paymentCheckReady(month) ||
    (!!matchedIds && matchedIds !== different));
  const blocked = !retry && (invalidKm || (importing && (!date || date > today || reading || duplicateCheckBlocked)));
  const payments = availablePayments(map.data).filter(e => canChangeRecord(e.createdBy));
  const agreed = rubleLedger && estimate ? parseOrder(estimate.text) : null;
  const total = agreed?.quotedKopecks ?? (agreed && !agreed.warning ? agreed.totalKopecks : null);
  const checking = reading && !file;
  const locked = create.isPending || !!retry || checking;
  useEffect(() => () => scan.current?.abort(), []);

  function resetImportEdits() {
    setEdited(undefined);
    setManual(undefined);
    setDate(undefined);
    setKm(undefined);
    setDifferent("");
  }

  function carriedOrder() {
    const orderText = (draft?.text ?? text).trim();
    const fromEstimate = !importing && !!prefill?.text && orderText === prefill.text.trim();
    return {
      text: orderText,
      odometerKm,
      sourceFile: file ?? undefined,
      fromEstimate,
      aiWorks: fromEstimate ? prefill?.aiWorks : undefined,
      aiMetricId: fromEstimate ? prefill?.aiMetricId : undefined,
    };
  }

  async function pick(next: File | null) {
    scan.current?.abort();
    setDifferent("");
    setReading(false);
    setNotice("");
    if (!next) {
      const seeded = !importing && !!prefill?.file && !!file
        && file.name === prefill.file.name && file.size === prefill.file.size && file.lastModified === prefill.file.lastModified
        && text.trim() === prefill.text.trim();
      setFile(null);
      if (seeded) return;
      setText("");
      setRecognized("");
      if (importing) resetImportEdits();
      return;
    }
    setText("");
    setRecognized("");
    setFile(null);
    if (!manual?.trim()) setManual(undefined);
    const controller = new AbortController();
    scan.current = controller;
    setReading(true);
    try {
      const invalid = await orderFileError(next);
      if (controller.signal.aborted) return;
      if (invalid) { setNotice(invalid); return; }
      setFile(next);
      if (!importOrder && (!rubleLedger || manual?.trim())) return;
      const draft = await api.recognizeEstimate(next, controller.signal);
      if (controller.signal.aborted) return;
      setText(draft.text);
      if (importOrder) {
        setNotice(rubleLedger ? t("ServicePayment.checkTheLinesDateMileageAndAmountAgainst") : t("ServicePayment.checkTheDateMileageAndJobsAgainstThe"));
        return;
      }
      const parsed = parseOrder(draft.text);
      const total = parsed.quotedKopecks ?? (!parsed.warning && !parsed.skipped.length ? parsed.totalKopecks : null);
      if (total && total > 0) {
        setRecognized(kopecksToInputString(total));
        setNotice(t("ServicePayment.checkTheAmountAgainstTheOriginalBeforeSaving"));
      } else setNotice(t("ServicePayment.couldNotDetermineTheTotalEnterTheAmount"));
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.code === "bank_statement") {
        setFile(null);
        setNotice(getErrorMessage(error));
      } else setNotice(importOrder ? t("ServicePayment.couldNotReadTheWorkOrderEnterThe")
        : t("ServicePayment.enterTheAmountManuallyTheFileWillBe"));
    } finally {
      if (!controller.signal.aborted) setReading(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || checking || blocked || !amountKopecks || readOnly) return;
    const submission: Submission = retry ?? {
      body: { ledgerCurrency: currency, category: "service", amountKopecks, date, odometerKm, source: file ? "photo" : "manual",
        comment: !importing && prefill ? workOrderVisitComment(prefill.title) : t("ServicePayment.workshopVisit"),
        expectedServicePayments: importing ? matches.length : undefined },
      file, idempotencyKey: key,
    };
    submitting.current = true;
    scan.current?.abort();
    setReading(false);
    onBusy(true);
    try {
      const expense = await create.mutateAsync(submission);
      const carried = carriedOrder();
      // The file is already stored with the expense. Passing it again would scan or upload twice.
      const payment: VisitPayment = { expense, text: carried.text, odometerKm: carried.odometerKm, fromEstimate: carried.fromEstimate };
      if (onEstimate) setSaved(payment);
      else onVisit(payment);
    } catch (error) {
      setRetry(!(error instanceof ApiError) || error.status >= 500 ? submission : undefined);
      if (importing && error instanceof ApiError && error.code === "service_payments_changed") {
        setDifferent("");
        void month.refetch();
        void map.refetch();
      }
    } finally {
      submitting.current = false;
      onBusy(false);
    }
  }

  if (saved) return <div className="own-stack">
    <div className="own-card own-stack" role="status">
      <h3>{t("ServicePayment.paymentSaved")}</h3>
      <strong className="own-value">{money(saved.expense.amountKopecks)}</strong>
      <p>{file && t("ServicePayment.fileAttached")}{t("ServicePayment.youCanReopenTheWorkOrderFromThe")}</p>
    </div>
    <button type="button" className="own-primary" onClick={() => onVisit(saved)}>{t("ServicePayment.reviewAndRecordVisit")}</button>
    <button type="button" onClick={onClose}>{t("ServicePayment.reviewLater")}</button>
  </div>;

  function openPayment(expense: Expense) {
    if (!locked && !invalidKm && canChangeRecord(expense.createdBy)) onVisit({ expense, ...carriedOrder() });
  }

  const amountField = <>
    <label>{ledgerLabel(t("ServicePayment.paymentAmount"))}
      <input inputMode="decimal" required placeholder="0" autoComplete="off" disabled={locked}
        value={amount} onChange={e => setManual(e.target.value)} />
    </label>
    {!rubleLedger && <p className="own-note">
      {t("ServicePayment.enterThePaymentManuallyInTheVehicleCurrency")} ({currency})
    </p>}
    {amount.trim() && !amountKopecks && <p className="own-error">{t("ServicePayment.enterAnAmountGreaterThanZeroWithUp")}</p>}
  </>;
  const existing = <>
    {map.isError && <p role="alert" className="own-error">{t("ServicePayment.paymentsUnavailable")} <button type="button" onClick={() => void map.refetch()}>{t("ServicePayment.retry")}</button></p>}
    {!!payments.length && <label>{t("ServicePayment.alreadyPaid")}
      <select value="" disabled={locked || invalidKm} onChange={event => {
        const expense = payments.find(e => e.id === Number(event.target.value));
        if (expense) openPayment(expense);
      }}>
        <option value="">{t("ServicePayment.chooseAPaymentFromTheLogbook")}</option>
        {payments.map(e => <option key={e.id} value={e.id}>{paymentLabel(e)}</option>)}
      </select>
    </label>}
  </>;
  return <div className="own-stack">
    {onEstimate && onReceipt && <div className="order-links grid grid-cols-2 gap-2">
      <button type="button" disabled={locked} onClick={onReceipt}><Icon name="receipt" size={20} />{t("ServicePayment.receipt")}</button>
      <button type="button" disabled={locked} onClick={onEstimate}><Icon name="checklist" size={20} />{t("ServicePayment.reviewWorkshopEstimate")}</button>
      {onPlanVisit && !readOnly && <button type="button" disabled={locked} onClick={onPlanVisit}><Icon name="service" size={20} />{t("ServiceVisit.open")}</button>}
    </div>}
    {total != null && <div className="own-row"><span>{t("ServicePayment.approved")}</span><strong>{money(total)}</strong></div>}
    {prefill?.text && !importOrder && <p className="own-note">{t("ServicePayment.reviewedLinesWillCarryOverToTheWork")}</p>}
    {!onEstimate && !importOrder && existing}
    <form className="own-card own-stack" onSubmit={submit}>
      {importOrder
        ? <p>{t("ServicePayment.uploadAPaidWorkOrderUpTo10")}</p>
        : <><h3>{t("ServicePayment.workshopPayment")}</h3>{amountField}</>}
      <input hidden ref={picker} type="file" accept={orderFiles} aria-label={t("ServicePayment.workOrderFile")} disabled={locked}
        onChange={event => {
          const next = event.target.files?.[0];
          event.target.value = "";
          if (next) void pick(next);
        }} />
      {file ? <div className="own-row">
        <span>{file.name}</span><button type="button" disabled={locked} onClick={() => void pick(null)}>
          {importing ? t("ServicePayment.removeFileAndClearFields") : t("ServicePayment.removeFile")}
        </button>
      </div> : <button type="button" disabled={locked} onClick={() => picker.current?.click()}>{t("ServicePayment.workOrderPhotoOrPDF")}</button>}
      {(reading || notice) && <p className="own-note" role="status">{checking ? t("ServicePayment.checkingFile") :
        reading ? importOrder ? t("ServicePayment.readingWorkOrder") : t("ServicePayment.lookingForTheTotalYouCanEnterThe") : notice}</p>}
      {draft && <>
        {file && !reading && !text && <button type="button" disabled={locked} onClick={() => void pick(file)}>{t("ServicePayment.retryTextExtraction")}</button>}
        {text && (edited !== undefined || manual != null || manualDate != null || manualKm != null) &&
          <button type="button" disabled={locked} onClick={resetImportEdits}>{t("ServicePayment.restoreDetailsFromFile")}</button>}
        <label>{t("ServicePayment.workOrderText")}
          <textarea rows={5} value={raw} maxLength={estimateTextLimit} disabled={locked} readOnly={reading} spellCheck={false}
            placeholder={t("ServicePayment.enterTheDateMileageJobsWithPricesAnd")}
            onChange={event => setEdited(event.target.value)} />
        </label>
        {amountField}
      </>}
      <label>{t("ServicePayment.paymentDate")}
        <input required type="date" max={today} value={date} disabled={locked} onChange={e => setDate(e.target.value)} />
      </label>
      {!importOrder && prefill?.odometerKm != null && <label>{distanceLabel(t("ServicePayment.mileageKm"))}
        <ReadingInput unit={regional.distance} inputMode="numeric" value={km} disabled={locked} onReading={reading => setKm(reading)} />
      </label>}
      {!importOrder && invalidKm && !retry && <p role="alert" className="own-error">{t("ServicePayment.checkTheMileageOrLeaveTheFieldBlank")}</p>}
      {draft && <>
        <label>{distanceLabel(t("ServicePayment.serviceMileageKm"))}
          <ReadingInput unit={regional.distance} inputMode="numeric" placeholder={t("ServicePayment.optional")} disabled={locked} value={km} onReading={reading => setKm(reading)} />
        </label>
        {invalidKm && !retry && <p role="alert" className="own-error">
          {conflicting && importOrder && measured && <>{t("ServicePayment.theLogbookFor")} {formatDateRu(measured, 0)} {t("ServicePayment.shows")} {formatOdometerKm(importOrder.odometerKm)}. </>}
          {t("ServicePayment.checkTheMileageOrLeaveTheFieldBlank")}
        </p>}
        <OrderComparison orderText={draft.text} paidKopecks={amountKopecks} />
        {checkDuplicates && <PaymentCheckStatus month={month} />}
        {!!matches.length && <div className="own-stack">
          <p role="status">{t("ServicePayment.thisPaymentIsAlreadyInTheLogbookCheck")}</p>
          {matches.map(expense => canChangeRecord(expense.createdBy) && (
            <button type="button" key={expense.id} disabled={locked || reading || invalidKm}
              onClick={() => openPayment(expense)}>{t("ServicePayment.openPayment")}{expense.id} · {expense.comment || t("ServicePayment.service")}</button>
          ))}
          {file && <p className="own-note">{t("ServicePayment.youCanAttachAFileToTheExisting")}</p>}
          <label><input type="checkbox" checked={different === matchedIds} disabled={locked}
            onChange={event => setDifferent(event.target.checked ? matchedIds : "")} />{t("ServicePayment.thisIsADifferentPayment")}</label>
        </div>}
      </>}
      {create.isError && <p role="alert" className="own-error">{getErrorMessage(create.error)} {retry && t("ServicePayment.trySubmittingAgainWithTheSameInformation")}</p>}
      <button type="submit" className="own-primary" disabled={readOnly || checking || blocked || create.isPending || !amountKopecks}>
        {create.isPending ? t("ServicePayment.saving") : retry ? t("ServicePayment.retry") : importOrder ? t("ServicePayment.savePaymentAndReviewJobs") : t("ServicePayment.save")}
      </button>
      <p className="own-note">{t("ServicePayment.oneExpenseCoversTheWholeVisitYouCan")}</p>
    </form>
    {onEstimate && existing}
  </div>;
}
