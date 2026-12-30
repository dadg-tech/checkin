import { useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Expense, ExpenseCategory, ExpenseTemplate } from "@shared/types";
import { AttachmentSection } from "../../../components/AttachmentSection.tsx";
import { exchangeLabel } from "../../../lib/exchange.ts";
import { ExpenseDraftOffer } from "../../../components/ExpenseDraftOffer.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { ReceiptFilePicker, type useReceiptFile } from "../../../components/ReceiptFilePicker.tsx";
import { Warranties } from "../../../components/Warranties.tsx";
import { getCategoryMeta } from "../../../lib/categories.ts";
import { generateIdempotencyKey, type ExpenseDraft } from "../../../lib/draft.ts";
import type { ExpenseAnomalyWarning, FuelRefuelInsight } from "../../../lib/expense-anomaly-guard.ts";
import { removeExpenseDraft, type StoredExpenseDraft } from "../../../lib/expense-drafts.ts";
import { t } from "../../../lib/i18n.ts";
import { formatKopecks, formatOdometerKm, volumeUnit } from "../../../lib/money.ts";
import { AnimatedMoney } from "../../../ui/Number.tsx";
import { fromMetric, toMetric, type regional } from "../../../lib/regional.ts";
import { useGarageAccess } from "../../../lib/garage-access.tsx";
import { Dictation } from "../../../mobile/Dictation.tsx";
import { Glyph, MobileSheet } from "../../../mobile/ui.tsx";
import { ExpenseAnomalyGuard, ExpenseDeleteConfirmation } from "./ExpenseAnomalyGuard.tsx";
import { ExpenseFuelInsight, type ExpenseFieldProps } from "./ExpenseReadingsFields.tsx";
import {
  matchesExpense,
  type DraftField,
  type ExpenseSheetState,
  type PausedExpense,
} from "./expenseSheetHelpers.ts";
import { MobileExpenseTemplates, type ExpenseTemplateValues } from "./MobileExpenseTemplates.tsx";

export interface RecordCategoryOption {
  readonly id: ExpenseCategory;
  readonly icon: string;
  readonly label: string;
}

export interface MobileExpenseSheetViewProps {
  formId: string;
  sharedOriginKey?: string;
  carLabelId?: string;
  carName: string;
  carOdometerKm: number;
  currency: string;
  symbol: string;
  today: string;
  platform: "mobile" | "desktop" | "mac";
  sheetState: ExpenseSheetState;
  draft: ExpenseDraft;
  setDraft: (updater: (prev: ExpenseDraft) => ExpenseDraft) => void;
  isAdd: boolean;
  isEdit: boolean;
  fresh: boolean;
  dirty: boolean;
  workLinked?: boolean;
  mobileFuel: boolean;
  isBusy: boolean;
  saving: boolean;
  deleting: boolean;
  canSubmit: boolean;
  canRetry: boolean;
  canResume: boolean | null;
  paused: PausedExpense;
  setPaused: (value: PausedExpense) => void;
  confirmDelete: boolean;
  setConfirmDelete: (value: boolean) => void;
  errorText: string | null;
  setErrorText: (value: string | null) => void;
  setCanRetry: (value: boolean) => void;
  issue: { field: DraftField; error: string } | null;
  fieldError: (field: DraftField) => ReactNode;
  fieldProps: (field: DraftField, next?: DraftField) => ExpenseFieldProps;
  mobileFieldIds: Record<DraftField, string>;
  recordCategories: readonly RecordCategoryOption[];
  selectedCategory: ReturnType<typeof getCategoryMeta>;
  categoryButtons: MutableRefObject<(HTMLButtonElement | null)[]>;
  categoryPill: RefObject<HTMLSpanElement | null>;
  amountInputRef: RefObject<HTMLInputElement | null>;
  saveErrorRef: RefObject<HTMLDivElement | null>;
  anomalyBoxRef: RefObject<HTMLDivElement | null>;
  discardDialog: RefObject<HTMLDialogElement | null>;
  amountInput: string;
  parsedAmount: number | null;
  amountRecognized: boolean;
  priceDriven: boolean;
  priceInput: string;
  volume: typeof regional.volume;
  gallons: ExpenseDraft["gallons"];
  litersEdit?: { raw: string; metric: string; unit: typeof regional.volume };
  fuelReadingDecimal: string;
  showFuelInsight: boolean;
  fuelInsight: FuelRefuelInsight | null;
  parsedDraftLiters: number | null;
  parsedDraftOdometer: number | null;
  recordPanel: "templates" | "details" | null;
  setRecordPanel: (panel: "templates" | "details" | null) => void;
  detailsMounted: boolean;
  pendingFile: File | null;
  receipt: ReturnType<typeof useReceiptFile>;
  editingExpense: Expense | null;
  inboundDraftId?: number;
  canScanQr: boolean;
  dictating: boolean;
  setDictating: (value: boolean) => void;
  voiceError: string;
  setVoiceError: (value: string) => void;
  tripChoice?: number;
  selectedTripId: number;
  tripChanged: boolean;
  setTripChoice: (id: number) => void;
  trips: {
    options: readonly { id: number }[];
    loading: boolean;
    failed?: { refetch: () => Promise<unknown> };
  };
  tripOptions: ReactNode;
  templates: {
    data?: { items: ExpenseTemplate[] };
    isError: boolean;
    isLoading: boolean;
    refetch: () => Promise<unknown>;
  };
  localOffers: StoredExpenseDraft[];
  localFailed: boolean;
  onDiscardTemplateSession: (id: number) => void;
  onCancelStoredDraft: (draftId: string) => void;
  templateNote: MutableRefObject<string | undefined>;
  odometerField: ReactNode;
  fullTankToggle: ReactNode;
  missedPreviousToggle: ReactNode;
  exchangeField: ReactNode;
  anomalyWarnings: ExpenseAnomalyWarning[] | null;
  onConfirmAnomaly: () => void;
  onDismissAnomaly: () => void;
  onRequestClose: () => void;
  onCloseDraft: () => void;
  onOpen: (next: ExpenseSheetState) => void;
  onOpenComposerVoice: () => void;
  onVisit: (expense: Expense) => void;
  onNotify?: (message: string) => void;
  onSubmitDraft: () => void;
  onFormSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onKeepFocusUntilValidation: (event: MouseEvent<HTMLButtonElement>) => void;
  onKeepAmountFocus: (event: MouseEvent<HTMLButtonElement>) => void;
  onChangeAmount: (value: string) => void;
  onChangeCategory: (category: ExpenseCategory) => void;
  onChangeMobileLiters: (value: string) => void;
  onChangePrice: (value: string) => void;
  onApplyTemplate: (values: ExpenseTemplateValues, template?: ExpenseTemplate) => void;
  onValidateRecordTemplate: () => boolean;
  onResumeStored: (entry: StoredExpenseDraft) => void;
  onSelectReceipt: (file: File) => void;
  onRefineReceipt: (text: string) => void;
  onSplitReceipt: () => void;
  onScanQr: () => void;
  onDelete: () => void;
}

export function MobileExpenseSheetView(props: MobileExpenseSheetViewProps) {
  const {
    formId, sharedOriginKey, carLabelId, carName, carOdometerKm, currency, symbol, today, platform,
    sheetState, draft, setDraft, isAdd, isEdit, fresh, dirty, workLinked, mobileFuel,
    isBusy, saving, deleting, canSubmit, canRetry, canResume, paused, setPaused,
    confirmDelete, setConfirmDelete, errorText, setErrorText, setCanRetry, issue,
    fieldError, fieldProps, mobileFieldIds, recordCategories, selectedCategory,
    categoryButtons, categoryPill, amountInputRef, saveErrorRef, anomalyBoxRef,
    discardDialog, amountInput, parsedAmount, amountRecognized, priceDriven, priceInput,
    volume, gallons, litersEdit, fuelReadingDecimal, showFuelInsight, fuelInsight,
    parsedDraftLiters, parsedDraftOdometer, recordPanel, setRecordPanel, detailsMounted,
    pendingFile, receipt, editingExpense, inboundDraftId, canScanQr, dictating,
    setDictating, voiceError, setVoiceError, tripChoice, selectedTripId, tripChanged,
    setTripChoice, trips, tripOptions, templates, localOffers, localFailed,
    onDiscardTemplateSession, onCancelStoredDraft, templateNote, odometerField,
    fullTankToggle, missedPreviousToggle, exchangeField, anomalyWarnings,
    onConfirmAnomaly, onDismissAnomaly, onRequestClose, onCloseDraft, onOpen,
    onOpenComposerVoice, onVisit, onNotify, onSubmitDraft, onFormSubmit,
    onKeepFocusUntilValidation, onKeepAmountFocus, onChangeAmount, onChangeCategory,
    onChangeMobileLiters, onChangePrice, onApplyTemplate, onValidateRecordTemplate,
    onResumeStored, onSelectReceipt, onRefineReceipt, onSplitReceipt, onScanQr, onDelete,
  } = props;

  // This role cannot upload files, use receipts, save templates or change the category.
  const { fuelOnly } = useGarageAccess();
  const action = isEdit ? t("ExpenseSheet.save") : t("ExpenseSheet.record");
  const receiptAttached = !!(pendingFile || receipt.status.kind === "unverified" || editingExpense?.attachmentCount);
  const detailsOpen = recordPanel === "details";
  const amountLabel = useRef<HTMLLabelElement>(null);
  const [amountScrolled, setAmountScrolled] = useState(false);
  useLayoutEffect(() => {
    const label = amountLabel.current;
    const root = label?.closest(".panel-body");
    if (!label || !root || platform !== "mobile") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.rootBounds) setAmountScrolled(entry.boundingClientRect.top < entry.rootBounds.top);
    }, { root, threshold: 1 });
    observer.observe(label);
    return () => observer.disconnect();
  }, [platform]);
  const detailsRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!detailsOpen || !isAdd) return;
    const target = receiptAttached ? ".record-receipt-selection" : ".record-receipt-actions";
    detailsRef.current?.querySelector(target)?.scrollIntoView({ block: "nearest" });
  }, [detailsOpen, isAdd, receiptAttached]);
  const templatesOpen = recordPanel === "templates" && !workLinked;
  // Keep the first focus synchronous on iOS. Mount the date picker and secondary
  // controls after the amount has painted, during the entrance animation.
  const [fieldsReady, setFieldsReady] = useState(!fresh || detailsOpen || platform !== "mobile");
  useLayoutEffect(() => {
    if (fieldsReady) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setFieldsReady(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [fieldsReady]);
  const showTrip = trips.options.length > 0 || !!selectedTripId || !!trips.failed;
  const displayedLiters = litersEdit?.metric === draft.litersInput && litersEdit.unit === volume
    ? litersEdit.raw
    : (volume !== "l" && gallons?.quantity != null && toMetric(String(gallons.quantity), volume) === draft.litersInput
      ? String(gallons.quantity) : fromMetric(draft.litersInput, volume)).replace(".", fuelReadingDecimal);

  const feedback = errorText ? (
    <div ref={saveErrorRef} id="rec-error" role="alert" tabIndex={-1}>
      {errorText}{canRetry && <button type="button" className="record-template-link" disabled={isBusy}
        onClick={onSubmitDraft}>{t("ExpenseSheet.retry")}</button>}
    </div>
  ) : issue && <div id="rec-error">{fieldError(issue.field)}</div>;

  const changeDate = (date: string) => {
    setDraft(prev => ({ ...prev, date }));
    setErrorText(null);
    setCanRetry(false);
  };

  function startDictating() {
    setVoiceError("");
    if (fresh && !dirty && tripChoice === undefined) {
      onCloseDraft();
      onOpenComposerVoice();
    } else {
      setDictating(true);
    }
  }

  function finishDictation(text: string, error = "") {
    flushSync(() => {
      setDictating(false);
      setVoiceError(error);
      setRecordPanel("details");
      if (text.trim()) {
        templateNote.current = undefined;
        setDraft(prev => ({ ...prev, comment: [prev.comment.trim(), text.trim()].filter(Boolean).join(" ") }));
      }
    });
    document.getElementById(mobileFieldIds.comment)?.focus();
  }

  const microphone = !fuelOnly && <button type="button" id="rec-mic" className="record-mic" aria-label={t("ExpenseSheet.dictateExpense")}
    disabled={isBusy || canRetry} onClick={startDictating}><Glyph name="mic" className="sm" /></button>;

  return <MobileSheet title={isEdit ? t("ExpenseSheet.editExpense") : t("ExpenseSheet.newExpense")}
    sub={amountScrolled && parsedAmount !== null ? formatKopecks(parsedAmount) : undefined}
    registered className="mobile-record-sheet" footerClassName="stack" onClose={onRequestClose} busy={isBusy}
    sharedOriginKey={sharedOriginKey} headerAction={microphone} footer={feedback}
    submitAction={<button type="submit" className="btn-primary wide" id="rec-submit" form={formId}
      disabled={!canSubmit} aria-busy={saving} onMouseDown={onKeepFocusUntilValidation}>
      {saving ? t("ExpenseSheet.saving") : <>{action}{parsedAmount !== null && amountInput && <> {platform === "mobile" ? formatKopecks(parsedAmount) : <AnimatedMoney kopecks={parsedAmount} currency={currency} />}</>}</>}
    </button>}>
    <form id={formId} className="record-form" autoComplete="off" onSubmit={onFormSubmit} noValidate>
      <fieldset className="record-fields contents" disabled={isBusy || (canRetry && isAdd)}>
        <input type="hidden" name="cat" id="rec-cat" value={draft.category} />
        <div className="field" id="rec-manual">
          <div className="record-amount-head flex items-center justify-between gap-3">
            <label ref={amountLabel} htmlFor={mobileFieldIds.amount}>{t("ExpenseSheet.amount")}</label>
            <div className="chat-context" id={carLabelId}>
              <span className="ci"><Glyph name="car" className="sm" /></span><b>{carName}</b>
              {carOdometerKm > 0 && <span>· {formatOdometerKm(carOdometerKm)}</span>}
              {platform === "mobile" && microphone}
            </div>
          </div>
          <div className="amount-input">
            <input ref={amountInputRef} {...fieldProps("amount")} name="amount"
              className="input"
              value={amountInput} data-long={amountInput.length > 10 || undefined} type="text" inputMode="decimal" enterKeyHint="done" placeholder="0" required
              readOnly={!!draft.exchange} onChange={(e) => onChangeAmount(e.target.value)}
              onFocus={(e) => { if (priceDriven) e.currentTarget.select(); }} />
            <span aria-hidden="true">{symbol}</span>
          </div>
          {amountRecognized && <span className="record-template-feedback text-secondary text-caption" role="status">{t("ExpenseSheet.receiptTotal")}</span>}
          {draft.exchange && <div className="record-template-feedback text-secondary text-caption">{exchangeLabel(draft.exchange, currency)}{" "}
            <button type="button" className="record-template-link" onClick={() => setDraft(prev => ({ ...prev, exchange: undefined }))}>
              {t("ExpenseSheet.removeConversion")}
            </button>
          </div>}
        </div>
        {fieldsReady || !fresh || detailsOpen ? <>
          <div className="record-context grid grid-cols-2 gap-1.5">
            <div className="field"><label htmlFor={mobileFieldIds.date}>{t("ExpenseSheet.expenseDate")}</label>
              <input className="input" {...fieldProps("date")} type="date" name="day" max={today} required
                value={draft.date} onChange={(e) => changeDate(e.target.value)} />
            </div>
            {showTrip ? <div className="field">
              <label htmlFor="rec-trip">{t("ExpenseSheet.trip")}</label>
              <select className="input" id="rec-trip" name="trip" value={selectedTripId} disabled={trips.loading}
                onChange={event => {
                  setTripChoice(Number(event.currentTarget.value));
                  setErrorText(null);
                  setCanRetry(false);
                }}>
                <option value={0}>{t("ExpenseSheet.noTrip")}</option>
                {selectedTripId > 0 && !trips.options.some(trip => trip.id === selectedTripId) &&
                  <option value={selectedTripId}>{t("ExpenseSheet.trip")} №{selectedTripId}</option>}
                {tripOptions}
              </select>
              {trips.failed && <button type="button" className="record-template-link" onClick={() => void trips.failed?.refetch()}>
                {t("ExpenseSheet.retryLoadingTrips")}
              </button>}
            </div> : <div className="field" hidden />}
          </div>
          {!workLinked && !fuelOnly && <div className="field"><div className="cat-pick-row" role="group" aria-label={t("ExpenseSheet.category")}>
            {recordCategories.map(({ id, icon, label }, index) => (
              <button key={id} ref={el => { categoryButtons.current[index] = el; }} type="button" className={`cat-pick${draft.category === id ? " on" : ""}`}
                data-cat-pick={id === "other" ? "expense" : id} aria-pressed={draft.category === id} onMouseDown={onKeepAmountFocus} onClick={() => onChangeCategory(id)}>
                {draft.category === id && <span ref={categoryPill} className="selection-pill" aria-hidden="true" />}
                <Glyph name={icon} className="xs" />{label}
              </button>
            ))}
            {draft.category === "tires" && <span className="cat-pick on" aria-current="true">{selectedCategory.label}</span>}
          </div></div>}
          {mobileFuel && <div className="record-fuel grid gap-1.25" id="rec-fuel">
            <div className="record-fuel-fields grid grid-cols-2 gap-2">
              <div className="field"><label htmlFor={mobileFieldIds.liters}>{t("ExpenseSheet.volume")}, {volumeUnit(volume)}</label>
                <input {...fieldProps("liters", "fuelPrice")} name="liters" value={displayedLiters} type="text" placeholder={t("MobileExpenseSheetView.eG31")}
                  aria-describedby={issue?.field === "liters" ? "rec-error rec-fuel-hint" : "rec-fuel-hint"}
                  className="input"
                  inputMode="decimal" enterKeyHint="next" onChange={(e) => onChangeMobileLiters(e.target.value)} />
              </div>
              <div className="field"><label htmlFor={mobileFieldIds.fuelPrice}>{t("ExpenseSheet.price2")}, {symbol}/{volumeUnit(volume)}</label>
                <input {...fieldProps("fuelPrice", "amount")} name="price" value={priceInput} type="text" placeholder={t("MobileExpenseSheetView.eG6710")}
                  aria-describedby={issue?.field === "fuelPrice" ? "rec-error rec-fuel-hint" : "rec-fuel-hint"}
                  className="input"
                  readOnly={!!draft.exchange} inputMode="decimal" enterKeyHint="next" onChange={(e) => onChangePrice(e.target.value)}
                  onFocus={(e) => { if (!priceDriven) e.currentTarget.select(); }} />
              </div>
            </div>
            <p id="rec-fuel-hint">{priceDriven
              ? amountInput ? t("ExpenseSheet.totalCalculatedFromVolumeAndPrice")
                : t("ExpenseSheet.enterVolumeAndPriceToCalculateTheTotal")
              : priceInput ? t("ExpenseSheet.priceCalculatedFromTotalAndVolume")
                : t("ExpenseSheet.youCanEnterJustTheTotal")}</p>
          </div>}
        </> : <div aria-hidden="true" className={mobileFuel ? "h-[286px]" : "h-[170px]"} />}
        {showFuelInsight && fuelInsight && <ExpenseFuelInsight insight={fuelInsight} parsedDraftLiters={parsedDraftLiters} />}
        {fresh && sheetState.mode === "add" && localOffers.length > 0 && <ExpenseDraftOffer key={sheetState.idempotencyKey} offers={localOffers}
          cachedKey={paused?.idempotencyKey} dirty={dirty} onResume={onResumeStored} onDelete={(entry) => {
            if (removeExpenseDraft(entry)) onCancelStoredDraft(entry.idempotencyKey);
            else setErrorText(t("ExpenseSheet.couldNotRemoveDraftFromThisDevice"));
          }} />}
        <div className="record-shortcuts grid grid-cols-2 gap-1.5">
          <button type="button" id="rec-presets-toggle" hidden={workLinked || fuelOnly} aria-expanded={templatesOpen} aria-controls="rec-presets"
            onClick={() => setRecordPanel(templatesOpen ? null : "templates")}>{t("ExpenseSheet.templates")}</button>
          <button type="button" id="rec-details-toggle" aria-expanded={detailsOpen} aria-controls="rec-details"
            aria-label={receiptAttached ? t("ExpenseSheet.receiptAttachedCommentAndReceipt") : undefined}
            onClick={() => setRecordPanel(detailsOpen ? null : "details")}>
            {receiptAttached ? t("ExpenseSheet.receiptAttached") : fuelOnly ? t("ExpenseSheet.comment") : t("ExpenseSheet.commentAndReceipt")}
          </button>
        </div>
        <section className="record-presets grid gap-2" id="rec-presets" aria-labelledby="rec-presets-toggle" hidden={!templatesOpen}>
          {templatesOpen && <MobileExpenseTemplates currency={currency} items={templates.data?.items ?? []}
            error={templates.isError} loading={templates.isLoading} retry={() => void templates.refetch()}
            categoryLabel={recordCategories.find(item => item.id === draft.category)?.label ?? selectedCategory.label}
            values={{ category: draft.category, amountInput, litersInput: mobileFuel ? draft.litersInput : "", comment: draft.comment }}
            apply={onApplyTemplate} validate={onValidateRecordTemplate} onValidateMouseDown={onKeepFocusUntilValidation}
            onDeleted={onDiscardTemplateSession} />}
        </section>
        <section ref={detailsRef} className="record-details grid gap-2" id="rec-details" aria-labelledby="rec-details-toggle" hidden={!detailsOpen}>
          {detailsMounted && <>
            <div className="field">
              <label htmlFor={mobileFieldIds.comment}>{t("ExpenseSheet.comment")}</label>
              <input className="input" {...fieldProps("comment")} name="note" value={draft.comment}
                placeholder={mobileFuel ? t("ExpenseSheet.forExampleFuelStation95Octane") : t("ExpenseSheet.placeOrDescription")}
                onChange={(e) => {
                  templateNote.current = undefined;
                  setDraft(prev => ({ ...prev, comment: e.target.value }));
                  setErrorText(null);
                  setCanRetry(false);
                }} />
            </div>
            {voiceError && <p className="record-voice-error record-error" role="alert">{voiceError}</p>}
            {isAdd && !fuelOnly && <ReceiptFilePicker mobileRecord label={t("ExpenseSheet.receiptOrEstimate")} receipt={receipt}
              disabled={isBusy} reviewCategory onSelect={onSelectReceipt}
              onRefine={currency === "RUB" ? onRefineReceipt : undefined}
              onSplit={currency === "RUB" && !inboundDraftId ? onSplitReceipt : undefined}
              onScanQr={currency === "RUB" && canScanQr ? onScanQr : undefined} />}
            {editingExpense && <AttachmentSection mobileRecord target={{ expenseId: editingExpense.id }}
              label={t("ExpenseSheet.receiptOrFile")} onNotify={onNotify}
              comparison={{ title: editingExpense.comment || t("ExpenseSheet.expense"), date: editingExpense.date }} />}
            <details className="record-extra open:grid open:gap-1.5" open={issue?.field === "odometer" || undefined}>
              <summary>{t("ExpenseSheet.moreOptions")}</summary>
              {odometerField}
              {!workLinked && !fuelOnly && draft.category !== "tires" && <button className="record-template-link" type="button"
                onClick={() => { onChangeCategory("tires"); setRecordPanel(null); }}>{getCategoryMeta("tires").label}</button>}
              {mobileFuel && <>{fullTankToggle}{missedPreviousToggle}</>}
              {exchangeField}
              {editingExpense && detailsOpen && !fuelOnly && <Warranties key={editingExpense.id} source={{
                target: { expenseId: editingExpense.id }, title: draft.comment, date: draft.date, km: parsedDraftOdometer,
              }} onNotify={onNotify} />}
            </details>
          </>}
        </section>
        {canResume && paused && <div className="draft-resume">
          <button type="button" onClick={() => { onOpen(paused); setPaused(null); }}>
            <Icon name="history" size={18} /><span>{t("ExpenseSheet.restoreDraft")} {getCategoryMeta(paused.category).label}</span>
          </button>
          <button type="button" aria-label={t("ExpenseSheet.deleteDraft")} onClick={() => setPaused(null)}><Icon name="trash" size={18} /></button>
        </div>}
        {isAdd && localFailed && <div className="record-template-feedback text-secondary text-caption" role="status">{t("ExpenseSheet.couldNotSaveDraftOnThisDevice")}</div>}
        {editingExpense && <details className="record-extra open:grid open:gap-1.5">
          <summary>{t("ExpenseSheet.expenseActions")}</summary>
          {editingExpense.category === "service" && (matchesExpense(draft, editingExpense) && !tripChanged
            ? <button type="button" className="record-template-link" onClick={() => onVisit(editingExpense)}>{t("ExpenseSheet.workOrderAndService")}</button>
            : <p className="record-template-feedback text-secondary text-caption">{t("ExpenseSheet.saveChangesToOpenTheWorkOrder")}</p>)}
          {editingExpense.isRefund && <p className="record-template-feedback text-secondary text-caption">
            {t("ExpenseSheet.refund")}{editingExpense.refundReason ? ` · ${editingExpense.refundReason}` : ""}
          </p>}
          {editingExpense.lineItems?.map((item, index) => <div className="form-cell" key={`${item.kind}-${index}`}>
            <span>{item.name}{item.quantity !== 1 ? ` · ${item.quantity}${item.unit ? ` ${item.unit}` : ""}` : ""}</span>
            <strong className="tnum">{formatKopecks(item.amountKopecks)}</strong>
          </div>)}
          <button type="button" className="record-template-link" onClick={() => flushSync(() => onOpen({
            mode: "add", category: editingExpense.category, preset: "full", repeat: editingExpense,
            expandDetails: Boolean(editingExpense.comment), idempotencyKey: generateIdempotencyKey(),
          }))}>{t("ExpenseSheet.repeatExpense")}</button>
          <ExpenseDeleteConfirmation confirming={confirmDelete} isBusy={isBusy} deleting={deleting}
            isService={editingExpense.category === "service"} onAskConfirm={() => setConfirmDelete(true)}
            onCancel={() => setConfirmDelete(false)} onDelete={onDelete} />
        </details>}
      </fieldset>
      <ExpenseAnomalyGuard warnings={anomalyWarnings} boxRef={anomalyBoxRef} isBusy={isBusy}
        onConfirm={onConfirmAnomaly} onDismiss={onDismissAnomaly} />
    </form>
    {isEdit && <dialog ref={discardDialog} className="record-discard" aria-labelledby="record-discard-title"
      onKeyDown={(event) => event.stopPropagation()}>
      <h2 id="record-discard-title">{t("ExpenseSheet.closeWithoutSaving")}</h2>
      <button type="button" onClick={() => discardDialog.current?.close()}>{t("ExpenseSheet.keepEditing")}</button>
      <button type="button" data-discard onClick={() => { discardDialog.current?.close(); onCloseDraft(); }}>
        {t("ExpenseSheet.discardChanges")}
      </button>
    </dialog>}
    {dictating && <Dictation onText={finishDictation} onError={(message, partial) => finishDictation(partial, message)}
      onCancel={() => setDictating(false)} />}
  </MobileSheet>;
}
