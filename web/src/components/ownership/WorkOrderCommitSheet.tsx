import { ledgerLabel } from "../../lib/money.ts";
import { ReadingInput } from "../ReadingInput.tsx";
import { regional } from "../../lib/regional.ts";
import { distanceLabel } from "../../lib/money.ts";
import { t } from '../../lib/i18n.ts';
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { AgreedEstimate, Attachment, CommitWorkOrderRequest, VisitRevision, WorkOrderLine } from "@shared/types";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, getErrorMessage } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { formatDateRu } from "../../lib/date.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { estimateTextLimit } from "../../lib/estimate.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatOdometerKm, formatWrappableKopecks as money, parseOdometerKm } from "../../lib/money.ts";
import { operationTitle } from "../../lib/operations.ts";
import {
  queryKeys, useAttachmentsQuery, useCommitWorkOrderMutation, useEstimatesQuery, useServiceMapQuery,
  useUploadAttachmentMutation, useWorkOrderQuery,
} from "../../lib/queries.ts";
import { suggestedWarrantyMonths } from "../../lib/warranty-review.ts";
import { readWorkshopDraft, workshopDraftKey, writeWorkshopDraft } from "../../lib/visit-draft.ts";
import { approvedEstimateBaseline, supplementWorks } from "../../lib/visit-works.ts";
import { orderFileError } from "../../lib/receipt-file.ts";
import { availablePayments, paymentLabel } from "../WorkPaymentField.tsx";
import { PickupChecklistSheet, usePickupChecklist } from "./PickupChecklistSheet.tsx";
import { OrderComparison } from "./OrderComparison.tsx";
import { orderFiles, type VisitPayment } from "./ServicePayment.tsx";
import { useSuggestVisitWorks, VisitWorks } from "./VisitWorks.tsx";

interface Props {
  payment: VisitPayment;
  estimate?: AgreedEstimate;
  installation?: WorkOrderLine;
  onInstallationSaved?: () => void;
  onDraftChange?: (key?: string) => void;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}

interface OrderDraft {
  key: string;
  paid: number;
  date: string;
  text: string;
  replacement?: string;
  estimateId?: number;
  edits?: { works: WorkOrderLine[]; source: string; estimateId?: number };
  km: string;
  months: string;
  distance: string;
  retry?: CommitWorkOrderRequest;
}

function workChecklistId(work: WorkOrderLine, index: number) {
  return `work-${index}-${work.title}`;
}

const seededUploads = new Map<string, Promise<{ error: string }>>();

function OrderFiles({ expenseId, onText, onBusy, seedFile }: {
  expenseId: number;
  onText?: (text: string) => void;
  onBusy: (busy: boolean) => void;
  seedFile?: File;
}) {
  const { api } = useCarScope();
  const { manageCar } = useGarageAccess();
  const files = useAttachmentsQuery({ expenseId }, true);
  const upload = useUploadAttachmentMutation();
  const picker = useRef<HTMLInputElement>(null);
  const scan = useRef<AbortController | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState<{ file: File; key: string }>();
  useEffect(() => () => scan.current?.abort(), []);

  async function recognize(file: Attachment) {
    if (scan.current || !onText) return;
    const controller = new AbortController();
    scan.current = controller;
    setReading(true);
    onBusy(true);
    setError("");
    try {
      const draft = await api.recognizeOrderFile({ expenseId, attachmentId: file.id }, controller.signal);
      if (!controller.signal.aborted) onText(draft.text);
    } catch (error) {
      if (!controller.signal.aborted) setError(getErrorMessage(error) + t("WorkOrderCommitSheet.youCanEnterTheLinesManually"));
    } finally {
      scan.current = null;
      setReading(false);
      onBusy(false);
    }
  }

  async function attach(file: File, key: string) {
    setError("");
    onBusy(true);
    setChecking(true);
    try {
      const invalid = await orderFileError(file);
      if (invalid) { setError(invalid); return; }
      const saved = await upload.mutateAsync({ file, target: { expenseId }, idempotencyKey: key });
      setRetry(undefined);
      await recognize(saved);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status >= 500) setRetry({ file, key });
      else setRetry(undefined);
      setError(getErrorMessage(error));
    } finally {
      setChecking(false);
      onBusy(false);
    }
  }

  const [checking, setChecking] = useState(false);
  const sendFile = useRef(upload.mutateAsync);
  sendFile.current = upload.mutateAsync;
  const busy = reading || checking || upload.isPending;
  useEffect(() => {
    if (!seedFile || !manageCar) return undefined;
    const id = `${expenseId}:${seedFile.name}:${seedFile.size}:${seedFile.lastModified}`;
    let job = seededUploads.get(id);
    if (!job) {
      const key = generateIdempotencyKey();
      job = (async () => {
        const invalid = await orderFileError(seedFile);
        if (invalid) return { error: invalid };
        try {
          await sendFile.current({ file: seedFile, target: { expenseId }, idempotencyKey: key });
          return { error: "" };
        } catch (error) {
          return { error: getErrorMessage(error) };
        }
      })().then(result => {
        if (result.error) seededUploads.delete(id);
        return result;
      });
      seededUploads.set(id, job);
    }
    let alive = true;
    onBusy(true);
    setChecking(true);
    void job.then(result => {
      if (alive && result.error) setError(result.error);
    }).finally(() => {
      if (alive) setChecking(false);
      onBusy(false);
    });
    return () => { alive = false; };
  }, [seedFile, expenseId, manageCar, onBusy]);
  return <>
    {files.isError && <p role="alert">{t("WorkOrderCommitSheet.couldNotLoadFiles")} <button type="button" onClick={() => void files.refetch()}>{t("WorkOrderCommitSheet.retry")}</button></p>}
    {files.data?.items.map(file => <div className="own-row" key={file.id}>
      <a href={api.attachmentDownloadUrl(file.id)} download aria-label={t("WorkOrderCommitSheet.downloadOriginalName", { originalName: file.originalName })}>{file.originalName} ↓</a>
      {onText && <button type="button" disabled={busy} onClick={() => void recognize(file)}>{t("WorkOrderCommitSheet.readWorkOrder")}</button>}
    </div>)}
    {manageCar && <>
      <input hidden ref={picker} type="file" accept={orderFiles} aria-label={t("WorkOrderCommitSheet.attachWorkOrderToPayment")}
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void attach(file, generateIdempotencyKey());
        }} />
      {retry
        ? <button type="button" disabled={busy} onClick={() => void attach(retry.file, retry.key)}>{t("WorkOrderCommitSheet.retryLoading")}</button>
        : <button type="button" disabled={busy} onClick={() => picker.current?.click()}>{t("WorkOrderCommitSheet.attachPhotoOrPDFToPayment")}</button>}
    </>}
    {busy && <p role="status">{reading ? t("WorkOrderCommitSheet.readingWorkOrder") : t("WorkOrderCommitSheet.attachingFile")}</p>}
    {error && <p role="alert" className="own-error">{error}</p>}
  </>;
}

export function VisitRevisions({ revisions }: { revisions: VisitRevision[] }) {
  return <>{revisions.map((revision, index) => <details key={index}>
    <summary>{t("ServiceVisit.revision", { number: index + 1 })}</summary>
    <p style={{ whiteSpace: "pre-wrap" }}>{revision.text}</p>
    <ul>{revision.decisions.map(decision => <li key={decision.line}>
      {decision.title} · {decision.status === "approved" ? t("ServiceVisit.approved") : t("ServiceVisit.deferred")}
    </li>)}</ul>
  </details>)}</>;
}

export default function WorkOrderCommitSheet({ payment, estimate, installation, onBusy, onClose, onDraftChange, onInstallationSaved }: Props) {
  const { expense, text: initialText } = payment;
  const { canChangeRecord, manageCar } = useGarageAccess();
  const scope = useCarScope();
  const { key: carKey, currency } = scope;
  const storageKey = workshopDraftKey(scope, `order:${expense.id}`);
  const client = useQueryClient();
  const estimates = useEstimatesQuery();
  const map = useServiceMapQuery();
  const record = useWorkOrderQuery(expense.id);
  const commit = useCommitWorkOrderMutation();
  const checklist = usePickupChecklist();
  const { suggest, ready } = useSuggestVisitWorks();
  const [resume] = useState(() => {
    const stored = readWorkshopDraft<OrderDraft>(storageKey);
    if (stored?.date !== expense.date || stored.paid !== expense.amountKopecks || !canChangeRecord(expense.createdBy) ||
      typeof stored.text !== "string" || typeof stored.km !== "string" || !stored.key ||
      (stored.edits && !Array.isArray(stored.edits.works)) ||
      (stored.retry && (stored.retry.expenseId !== expense.id || stored.retry.paidKopecks !== expense.amountKopecks || stored.retry.paidDate !== expense.date))) return;
    return stored;
  });
  const [selectedId, setSelectedId] = useState(resume ? resume.estimateId : estimate?.id);
  const selected = estimates.data?.items.find(item => item.id === selectedId && canChangeRecord(item.createdBy))
    ?? (estimate?.id === selectedId ? estimate : undefined);
  const handedText = payment.fromEstimate ? (initialText?.trim() || estimate?.text.trim() || "") : "";
  const [text, setText] = useState(() => resume?.text ?? (initialText?.trim() ? initialText : handedText));
  const [replacement, setReplacement] = useState(resume?.replacement);
  const source = text.trim() || selected?.text || "";
  const deferredSource = useDeferredValue(source);
  const [edits, setEdits] = useState<OrderDraft["edits"]>(() => resume ? resume.edits
    : installation && { works: [installation], source, estimateId: selectedId });
  const changed = edits && (edits.source !== source || edits.estimateId !== selected?.id);
  function editWorks(works: WorkOrderLine[]) {
    setEdits({ works, source, estimateId: selected?.id });
  }
  const [km, setKm] = useState(resume?.km ?? String(expense.odometerKm ?? payment.odometerKm ?? ""));
  const [months, setMonths] = useState(resume?.months ?? "");
  const [distance, setDistance] = useState(resume?.distance ?? "");
  const [initial] = useState(() => ({ text, km, edits }));
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [reading, setReading] = useState(false);
  const setFileBusy = useCallback((busy: boolean) => { setReading(busy); onBusy(busy); }, [onBusy]);
  const [retry, setRetry] = useState(resume?.retry);
  const [key] = useState(() => resume?.key ?? generateIdempotencyKey());
  const submitting = useRef(false);
  const paid = expense.amountKopecks;
  const choices = useMemo(
    () => (estimates.data?.items ?? []).filter(saved => !saved.expenseId && canChangeRecord(saved.createdBy)),
    [estimates.data?.items, canChangeRecord],
  );
  const linked = useMemo(
    () => (map.data?.logs ?? []).filter(log => (log.receipt?.expenseId ?? log.expenseId) === expense.id)
      .sort((a, b) => a.id - b.id),
    [map.data?.logs, expense.id],
  );
  const intake = linked.length > 0 && linked.every(log => log.expenseId == null && !log.issueId && canChangeRecord(log.createdBy));
  const aiWorks = currency === "RUB" && !intake && selected?.id === estimate?.id && text.trim() === handedText ? payment.aiWorks : undefined;
  const suggestions = useMemo(
    () => (edits ? [] : aiWorks ?? suggest(deferredSource, paid, selected)),
    [edits, aiWorks, suggest, deferredSource, paid, selected],
  );
  const works = useMemo(() => {
    if (edits) return edits.works;
    // Keep suggested job and part names. Imported prices have no verified exchange rate.
    const proposed = currency === "RUB" ? suggestions : suggestions.map(work => ({
      ...work, amountKopecks: null, priceBreakdown: undefined,
      parts: work.parts?.map(part => ({ ...part, amountKopecks: null })),
    }));
    return intake ? supplementWorks(linked, proposed) : proposed;
  }, [edits, currency, suggestions, intake, linked]);
  const staleWorks = !edits && !aiWorks && source !== deferredSource;
  const unavailable = selectedId != null && (!selected || estimates.data?.items.some(item => item.id === selectedId && item.expenseId != null));
  const subtotal = works.reduce((sum, line) => sum + (line.amountKopecks ?? 0), 0);
  const odometerKm = parseOdometerKm(km);
  const suggestedMonths = !months && !replacement && text.trim() !== handedText ? suggestedWarrantyMonths(text) : null;
  const distanceKm = months ? parseOdometerKm(distance) : null;
  const validation = unavailable ? t("WorkOrderCommitSheet.anotherVisitHasAlreadyBeenRecordedForThis") :
    changed ? t("WorkOrderCommitSheet.theLinesOrEstimateChangedChooseWhichJobs") :
    replacement ? t("WorkOrderCommitSheet.chooseWhichWorkOrderLinesToSave") :
    works.length > 100 ? t("WorkOrderCommitSheet.keepUpTo100JobsInTheWork") :
    km.trim() && !odometerKm ? t("WorkOrderCommitSheet.checkTheCarSMileage") :
    months && distance.trim() && (!distanceKm || distanceKm > 1_000_000 || !odometerKm)
      ? t("WorkOrderCommitSheet.enterTheMileageAndAWarrantyLimitUp", { limit: formatOdometerKm(1_000_000) }) :
    subtotal > paid ? t("WorkOrderCommitSheet.theCostOfTheJobsExceedsThePayment") + money(subtotal - paid) + t("WorkOrderCommitSheet.checkTheDiscountsAndPrices") : "";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || reading || (!retry && (validation || staleWorks))) return;
    const body: CommitWorkOrderRequest = retry ?? {
      expenseId: expense.id, paidKopecks: paid, paidDate: expense.date,
      aiMetricId: aiWorks ? payment.aiMetricId : undefined,
      estimateId: selected?.id, odometerKm: intake ? undefined : odometerKm, text,
      works: works.map(work => work.priceBreakdown?.share
        ? { ...work, priceBreakdown: { ...work.priceBreakdown, share: false } }
        : work),
      warranty: months ? { title: t("WorkOrderCommitSheet.workOrderDated") + formatDateRu(expense.date, 0), months: Number(months), distanceKm } : undefined,
    };
    submitting.current = true;
    setRetry(body);
    onBusy(true);
    try {
      const result = await commit.mutateAsync({ body, idempotencyKey: key });
      if (installation && body.works.some(work => work.parts?.length)) onInstallationSaved?.();
      checklist.setChecked(previous => {
        const checked = { ...previous };
        result.logIds.forEach((id, index) => {
          const work = body.works[index];
          if (work && previous[workChecklistId(work, index)]) checked[`log-${id}`] = true;
        });
        return checked;
      });
    } catch (error) {
      setRetry(!(error instanceof ApiError) || error.status >= 500 ? body : undefined);
      if (error instanceof ApiError && error.status === 400 && works.some(work => work.supplies?.length)) {
        void client.invalidateQueries({ queryKey: carKey(queryKeys.supplies) });
      }
      if (error instanceof ApiError && error.status === 409) {
        void record.refetch();
        void map.refetch();
        void estimates.refetch();
      }
    } finally {
      submitting.current = false;
      onBusy(false);
    }
  }

  const pickup = {
    checklist,
    target: { expenseId: expense.id },
    label: t("WorkOrderCommitSheet.pickupChecklist1Min"),
    title: t("WorkOrderCommitSheet.workOrderDated") + formatDateRu(expense.date, 0),
    date: expense.date,
    odometerKm,
    canChange: canChangeRecord(expense.createdBy),
  };
  const saved = record.data ?? commit.data;
  const carried = installation || payment.text?.trim() || (payment.odometerKm && !expense.odometerKm);
  const dirty = !saved && !!(carried || resume || retry || replacement || text !== initial.text || km !== initial.km ||
    months || distance || selectedId !== estimate?.id || edits !== initial.edits);
  useLayoutEffect(() => {
    onDraftChange?.(dirty ? storageKey : undefined);
    return () => onDraftChange?.(undefined);
  }, [dirty, onDraftChange, storageKey]);
  useEffect(() => {
    if (!onDraftChange) return;
    const draft: OrderDraft | undefined = dirty
      ? { key, paid, date: expense.date, text, replacement, estimateId: selectedId, edits, km, months, distance, retry }
      : undefined;
    setStorageUnavailable(!writeWorkshopDraft(storageKey, draft));
  }, [onDraftChange, dirty, storageKey, key, paid, expense.date, text, replacement, selectedId, edits, km, months, distance, retry]);
  if (saved) {
    const agreed = record.data ? estimates.data?.items.find(e => e.id === record.data?.estimateId) : selected;
    const plan = record.data?.visit;
    return <div className="own-stack">
      <h3 role="status">{t("WorkOrderCommitSheet.visitRecorded")}</h3>
      <p>{paymentLabel(expense)}</p>
      <OrderComparison estimateText={approvedEstimateBaseline(plan?.revisions.at(-1), agreed?.text)} orderText={record.data?.text ?? text}
        paidKopecks={paid} useLedgerCurrency={!!plan} />
      {plan && <>
        {plan.symptoms && <p><strong>{t("ServiceVisit.symptoms")}</strong><br />{plan.symptoms}</p>}
        {plan.questions && <p style={{ whiteSpace: "pre-wrap" }}><strong>{t("ServiceVisit.questions")}</strong><br />{plan.questions}</p>}
        <VisitRevisions revisions={plan.revisions} />
        {!!plan.followUpIds?.length && <p>{t("ServiceVisit.followUps", { count: plan.followUpIds.length })}</p>}
        <OrderFiles expenseId={expense.id} onBusy={setFileBusy} />
      </>}
      {map.data?.logs.filter(log => saved.logIds.includes(log.id)).map(log => {
        const price = saved.priceBreakdowns?.[log.id];
        return <div key={log.id}>
          <div className="own-row">
            <span>{log.title}</span>{log.amountKopecks != null && <strong>{money(log.amountKopecks)}</strong>}
          </div>
          {price && <>
            <p className="own-note">{operationTitle(price.operation)}</p>
            <p>{t("WorkOrderCommitSheet.labour")} {money(price.laborKopecks)}<br />{t("WorkOrderCommitSheet.materials")} {money(price.materialsKopecks)}</p>
          </>}
        </div>;
      })}
      <PickupChecklistSheet {...pickup} workItems={saved.logIds.flatMap(id => {
        const log = map.data?.logs.find(log => log.id === id);
        return log ? [{ id: `log-${log.id}`, title: log.title }] : [];
      })} />
      {record.data?.text && <details><summary>{t("WorkOrderCommitSheet.workOrderLines")}</summary><p style={{ whiteSpace: "pre-wrap" }}>{record.data.text}</p></details>}
      <button type="button" className="own-primary" disabled={reading} onClick={onClose}>{t("WorkOrderCommitSheet.done")}</button>
    </div>;
  }
  if (!map.data || record.data === undefined) {
    if (map.isError || record.isError) return <p role="alert">{t("WorkOrderCommitSheet.couldNotVerifyPayment")}{" "}
      <button type="button" onClick={() => { void map.refetch(); void record.refetch(); }}>{t("WorkOrderCommitSheet.retry")}</button>
    </p>;
    return <p role="status">{t("WorkOrderCommitSheet.checkingPayment")}</p>;
  }
  const available = availablePayments(map.data).find(e => e.id === expense.id);
  if (!commit.isPending && !retry && (!canChangeRecord(expense.createdBy) || (!available && !intake))) {
    return <div className="own-stack">
      <h3>{paymentLabel(expense)}</h3>
      <p role="status">{linked.length ? t("WorkOrderCommitSheet.jobsLinkedToThisPayment") : t("WorkOrderCommitSheet.thisPaymentIsUnavailableForLinkingToThe")}</p>
      {linked.map(log => <div className="own-row" key={log.id}>
        <span>{log.title}</span>{log.amountKopecks != null && <strong>{money(log.amountKopecks)}</strong>}
      </div>)}
      {linked.length > 0 && <PickupChecklistSheet {...pickup}
        workItems={linked.map(log => ({ id: `log-${log.id}`, title: log.title }))} />}
      <button type="button" onClick={onClose}>{t("WorkOrderCommitSheet.done")}</button>
    </div>;
  }
  if (!retry && available && (available.date !== expense.date || available.amountKopecks !== paid)) {
    return <p role="alert">{t("WorkOrderCommitSheet.thePaymentDateOrAmountChangedOpenThe")}</p>;
  }

  return <form className="own-stack" onSubmit={submit}>
    <div>
      <h3>{t("WorkOrderCommitSheet.paid")} {money(paid)}</h3>
      <p className="own-note">{formatDateRu(expense.date, 0)} · {expense.comment || t("WorkOrderCommitSheet.service")} · {t("WorkOrderCommitSheet.label")}{expense.id}</p>
    </div>
    <fieldset className="own-stack" disabled={commit.isPending || !!retry}>
      {estimates.isError && <p role="alert">{t("WorkOrderCommitSheet.couldNotLoadEstimates")} <button type="button" onClick={() => void estimates.refetch()}>{t("WorkOrderCommitSheet.retry")}</button></p>}
      {(choices.length > 0 || selectedId != null) && <label>{t("WorkOrderCommitSheet.approvedEstimate")}
        <select value={selectedId ?? ""} onChange={event => setSelectedId(choices.find(e => e.id === Number(event.target.value))?.id)}>
          <option value="">{t("WorkOrderCommitSheet.noEstimate")}</option>
          {selectedId != null && !choices.some(e => e.id === selectedId) && <option disabled value={selectedId}>{t("WorkOrderCommitSheet.estimate")}{selectedId}</option>}
          {choices.map(e => <option key={e.id} value={e.id}>
            {formatDateRu(e.createdAt.slice(0, 10), 0)} · №{e.id} · {e.text.split("\n", 1)[0]?.slice(0, 80)}
          </option>)}
        </select>
      </label>}
      <div className="own-card own-stack">
        <h3>{t("WorkOrderCommitSheet.workOrder")}</h3>
        <OrderFiles expenseId={expense.id} seedFile={payment.sourceFile} onBusy={setFileBusy} onText={value => {
          if (!text.trim()) setText(value);
          setReplacement(text.trim() && value.trim() !== text.trim() ? value : undefined);
        }} />
        {storageUnavailable ? <p role="alert">{t("WorkOrderCommitSheet.draftUnavailable")}</p>
          : resume && <p role="status">{t("ServiceVisit.resumed")}</p>}
        {replacement && <div className="own-stack">
          <p>{t("WorkOrderCommitSheet.theFileContainsDifferentLinesReplaceTheEntered")}</p>
          <button type="button" onClick={() => { setText(replacement); setReplacement(undefined); }}>{t("WorkOrderCommitSheet.replaceLines")}</button>
          <button type="button" onClick={() => setReplacement(undefined)}>{t("WorkOrderCommitSheet.keepEnteredText")}</button>
        </div>}
        {handedText && text.trim() === handedText && <p className="own-note">{t("WorkOrderCommitSheet.theseLinesCameFromTheReviewedEstimateUpdate")}</p>}
        <label>{t("WorkOrderCommitSheet.workOrderLines")}
          <textarea value={text} rows={4} spellCheck={false} maxLength={estimateTextLimit} readOnly={reading}
            placeholder={t("WorkOrderCommitSheet.enterTheJobsAndPartsFromThePaid")}
            onChange={event => setText(event.target.value)} />
        </label>
        <p className="own-note">{currency === "RUB" ? t("WorkOrderCommitSheet.checkTheExtractedLinesEnterThePriceIn")
          : ledgerLabel(t("VisitWorks.jobCostIncludingParts")) + ". " + t("WorkOrderCommitSheet.enterPricesAfterDiscountsIfNeeded")}</p>
      </div>
      <OrderComparison estimateText={selected?.text} orderText={text} paidKopecks={paid} />
      {!intake && <label>{distanceLabel(t("WorkOrderCommitSheet.mileageAtVisitKm"))}
        <ReadingInput unit={regional.distance} inputMode="numeric" value={km} onReading={reading => setKm(reading)} placeholder={t("WorkOrderCommitSheet.optional")} />
      </label>}
      {ready ? <>
        {!intake && !text.trim() && selected && !edits && <p className="own-note">{t("WorkOrderCommitSheet.suggestedJobsComeFromTheEstimateCheckWhat")}</p>}
        {currency === "RUB" && !intake && !edits && works.some(work => work.amountKopecks === null) &&
          <p className="own-note">{t("WorkOrderCommitSheet.theLinePricesBeforeDiscountsExceedThePayment")} {works.length === 1
            ? t("WorkOrderCommitSheet.weLlUseThePaymentAmountForThe") : t("WorkOrderCommitSheet.enterPricesAfterDiscountsIfNeeded")}</p>}
        {changed && <div className="own-stack" role="alert">
          <p>{t("WorkOrderCommitSheet.theEstimateOrWorkOrderLinesChangedAfter")}</p>
          <button type="button" onClick={() => editWorks(works)}>{t("WorkOrderCommitSheet.keepMyJobsAndLinks")}</button>
        </div>}
        {edits && (source || changed) && <button type="button" onClick={() => setEdits(undefined)}>
          {aiWorks ? t("WorkOrderCommitSheet.restoreAIExtractedLines") : intake ? t("WorkOrderCommitSheet.updateAdditionalDetails") : source ? t("WorkOrderCommitSheet.replaceJobsWithLinesFromThe") + (text.trim() ? t("WorkOrderCommitSheet.workOrder2") : t("WorkOrderCommitSheet.estimate2")) : t("WorkOrderCommitSheet.resetJobs")}
        </button>}
        <fieldset disabled={!!changed}>
          <VisitWorks works={works} onChange={editWorks} existingLogs={intake ? linked : undefined} />
        </fieldset>
      </> : <p role="status">{t("WorkOrderCommitSheet.loadingTasksAndParts")}</p>}
      <PickupChecklistSheet {...pickup} workItems={works.map((work, index) => ({
        id: workChecklistId(work, index), title: work.title,
      }))}
        warranty={{ months, distance, onMonths: setMonths, onDistance: setDistance, distanceAllowed: !intake || !!odometerKm }} />
      {manageCar && <div className="own-stack">
        <label>{t("WorkOrderCommitSheet.warrantyForTheEntireWorkOrder")}
          <select value={months} onChange={event => setMonths(event.target.value)}>
            <option value="">{t("WorkOrderCommitSheet.noWarranty")}</option>
            {[1, 3, 6, 12, 24, 36].map(n => <option value={n} key={n}>{n} {t("WorkOrderCommitSheet.mo")}</option>)}
          </select>
        </label>
        {suggestedMonths && <button type="button" disabled={reading} onClick={() => setMonths(String(suggestedMonths))}>
          {t("WorkOrderCommitSheet.warrantySuggestion", { months: suggestedMonths })}
        </button>}
        {months && (!intake || odometerKm) && <label>{distanceLabel(t("WorkOrderCommitSheet.warrantyLimitKm"))}
          <ReadingInput unit={regional.distance} inputMode="numeric" placeholder={t("WorkOrderCommitSheet.optional")} value={distance} onReading={reading => setDistance(reading)} />
        </label>}
      </div>}
    </fieldset>
    {validation && <p role="alert" className="own-error">{validation}</p>}
    {commit.isError && <p role="alert" className="own-error">{getErrorMessage(commit.error)} {retry && t("WorkOrderCommitSheet.tryConfirmingAgainWithTheSameInformation")}</p>}
    <p className="own-note">{t("WorkOrderCommitSheet.jobsLogged")} {works.length}{t("WorkOrderCommitSheet.totalExpensesStayTheSame")}</p>
    <button type="submit" className="own-primary" disabled={commit.isPending || reading || !ready || (!retry && (!!validation || staleWorks))}>
      {commit.isPending ? t("WorkOrderCommitSheet.saving") : retry ? t("WorkOrderCommitSheet.retryConfirmation") : t("WorkOrderCommitSheet.confirmVisit")}
    </button>
  </form>;
}
