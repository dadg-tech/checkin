import "../../styles/records.css";
import "../../styles/secondary.css";
import { lazy, Suspense, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Expense, FuelStats } from "@shared/types";
import type { ReceiptUpload } from "../../components/ExpenseFeedback.ts";
import { ExchangeAmount } from "../../components/ExchangeAmount.tsx";
import { LazySheet } from "../../components/LazySheet.tsx";
import { useCarScope } from "../../lib/car-scope.ts";
import { CATEGORIES, getCategoryMeta } from "../../lib/categories.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { t } from "../../lib/i18n.ts";
import { ledgerLabel } from "../../lib/money.ts";
import { useMotion } from "../../lib/motion/MotionProvider.tsx";
import { spring } from "../../lib/motion/presets.ts";
import { useGridPill } from "../../lib/motion/useGridPill.ts";
import type { OfflineOperation } from "../../lib/offline-queue-model.ts";
import { useServiceLogsQuery, useTemplatesQuery, useWorkOrderQuery } from "../../lib/queries.ts";
import { tripDates } from "../../lib/trips.ts";
import { useExpenseTrips } from "../../lib/useExpenseTrips.ts";
import { useOptionalWorkspaceSession } from "../../lib/workspace-session.ts";
import { Icon } from "../../ui/Icon.tsx";
import { ReceiptFilePicker } from "./ReceiptFilePicker.tsx";
import {
  canCorrectExpense, mobileFieldIds, type DraftField, type ExpensePreset, type ExpenseSheetState, type PausedExpense,
} from "./sheet/expenseSheetHelpers.ts";
import {
  ExpenseCommentField,
  ExpenseDateField,
  ExpenseFuelPriceField,
  ExpenseFullTankToggle,
  ExpenseLitersField,
  ExpenseMissedPreviousToggle,
  ExpenseOdometerField,
  type ExpenseFieldProps,
} from "./sheet/ExpenseReadingsFields.tsx";
import { DesktopExpenseSheetView } from "./sheet/DesktopExpenseSheetView.tsx";
import { MobileExpenseSheetView } from "./sheet/MobileExpenseSheetView.tsx";
import { useExpenseDraftController } from "./sheet/useExpenseDraftController.ts";
import "./sheet/ExpenseMobileEntry.css";

export type { ExpensePreset, ExpenseSheetState, PausedExpense };

const ExpenseTemplatePanel = lazy(() => import("./sheet/ExpenseTemplatePanel.tsx")
  .then(m => ({ default: m.ExpenseTemplatePanel })));
const ReceiptBankMatch = lazy(() => import("../../components/ReceiptBankMatch.tsx").then(m => ({ default: m.ReceiptBankMatch })));
const ReceiptExpensesSheet = lazy(() => import("./ReceiptExpensesSheet.tsx").then(m => ({ default: m.ReceiptExpensesSheet })));
const recordCategories = [
  { id: "fuel", icon: "fuel", label: t("ExpenseSheet.fuel") },
  { id: "wash", icon: "drop", label: t("ExpenseSheet.carWash") },
  { id: "parking", icon: "parking", label: t("ExpenseSheet.parking") },
  { id: "service", icon: "wrench", label: t("ExpenseSheet.service") },
  { id: "insurance", icon: "shield", label: t("ExpenseSheet.insurance") },
  { id: "tires", icon: "tires", label: t("categories.tires") },
  { id: "other", icon: "tag", label: t("ExpenseSheet.other") },
] as const;
const fuelCategories = recordCategories.filter(item => item.id === "fuel");

interface ExpenseSheetProps {
  sheetState: ExpenseSheetState | null;
  paused: PausedExpense;
  setPaused: (expense: PausedExpense) => void;
  back: RefObject<(() => void) | null>;
  onOpen: (sheet: ExpenseSheetState) => void;
  carOdometerKm: number;
  carName: string;
  carLabel?: string;
  fuelStats?: FuelStats;
  tankVolumeLiters?: number | null;
  recentExpenses?: readonly Expense[];
  onClose: () => void;
  onEdit: (expense: Expense) => void;
  onVisit: (expense: Expense) => void;
  onSaved: (expense: Expense, isNew: boolean, message?: string, receipt?: ReceiptUpload) => void;
  onQueued?: (operation: OfflineOperation) => void;
  onDeleted: (deleted: Expense, canUndo?: boolean) => void;
  onNotify?: (message: string) => void;
}

export function ExpenseSheet({
  sheetState,
  paused,
  setPaused,
  back,
  onOpen,
  carOdometerKm,
  carName,
  carLabel,
  fuelStats,
  tankVolumeLiters,
  recentExpenses,
  onClose,
  onEdit,
  onVisit,
  onSaved,
  onQueued,
  onDeleted,
  onNotify,
}: ExpenseSheetProps) {
  const open = sheetState !== null;
  const desktopFormId = useId();
  const isAdd = sheetState?.mode === "add";
  const isEdit = sheetState?.mode === "edit";
  const completion = sheetState?.mode === "edit" && sheetState.fuelMonth ? sheetState.expense : null;
  const { canAddExpense, canChangeExpense, canWriteNonFuel, fuelOnly, readOnly } = useGarageAccess();
  const scope = useCarScope();
  const { userId, carId, currency } = scope;
  const replacementFor = sheetState?.mode === "add" ? sheetState.replacementFor : undefined;
  const mobile = useOptionalWorkspaceSession();
  const categories = fuelOnly ? fuelCategories : recordCategories;
  const lockedRecord = sheetState?.mode === "edit"
    ? !canChangeExpense(sheetState.expense)
    : replacementFor
      ? !canCorrectExpense(replacementFor, { userId, carId, currency, canAddExpense, canWriteNonFuel })
      : !canAddExpense || (fuelOnly && sheetState?.category !== "fuel");
  const canCapture = isAdd && canWriteNonFuel && !replacementFor;
  const canUseTemplates = canWriteNonFuel && !completion && !replacementFor;
  const mobileEntry = !!mobile && open && !lockedRecord && !completion;
  const formId = mobileEntry ? "record-form" : desktopFormId;
  const carLabelId = carLabel && !lockedRecord ? `${formId}-car` : undefined;
  const warningId = completion?.reconciled ? `${formId}-warning` : undefined;
  const editingExpense = sheetState?.mode === "edit" ? sheetState.expense : null;
  const serviceEdit = mobileEntry && editingExpense?.category === "service";
  const workOrder = useWorkOrderQuery(serviceEdit ? editingExpense.id : undefined);
  const serviceLogs = useServiceLogsQuery(serviceEdit);
  const workLinked = mobileEntry && !!editingExpense && (Boolean(workOrder.data) ||
    editingExpense.links?.some(link => link.targetType === "work_order" || link.targetType === "service_log") ||
    serviceLogs.data?.items.some(log => log.expenseId === editingExpense.id));
  const trips = useExpenseTrips(editingExpense, mobileEntry);
  const tripOptions = useMemo(() => trips.options.map(trip => <option key={trip.id} value={trip.id}>
    {trip.name} · {trip.endDate ? tripDates(trip) : t("ExpenseSheet.active")}
  </option>), [trips.options]);
  const [detailsMounted, setDetailsMounted] = useState(false);
  const [recordPanel, selectPanel] = useState<"templates" | "details" | null>(null);
  const templates = useTemplatesQuery(mobileEntry && canUseTemplates && !workLinked && recordPanel === "templates");
  function setRecordPanel(panel: typeof recordPanel) {
    // Keep receipt and attachment state alive once the details have been opened.
    if (panel === "details") setDetailsMounted(true);
    selectPanel(panel);
  }
  const [dictating, setDictating] = useState(false);
  const [voiceError, setVoiceError] = useState("");

  const controller = useExpenseDraftController({
    sheetState, paused, setPaused, onOpen, scope, carName, fuelStats, tankVolumeLiters, recentExpenses,
    onClose, onSaved, onQueued, onDeleted, onNotify, formId, mobileEntry, nativeMobile: mobile?.platform === "mobile",
    lockedRecord, completion, canAddExpense, canWriteNonFuel, canUseTemplates, canCapture, fuelOnly, trips,
    recordPanel, setRecordPanel, dictating, setDictating, back,
    resetPresentation() {
      setDetailsMounted(false);
      setRecordPanel(sheetState?.mode === "add" && (sheetState.expandDetails || sheetState.initialReceiptFile || sheetState.resume?.file)
        ? "details" : null);
      setDictating(false);
      setVoiceError("");
    },
  });
  const {
    draft, setDraft, activeTemplate, compact, compactFuel, compactWash, showDetails, setShowDetails, setFullForm,
    saving, deleting, isBusy, canSubmit, canRetry, setCanRetry, errorText, setErrorText, clearSaveError,
    confirmDelete, setConfirmDelete, anomalyWarnings, anomalyBoxRef, confirmAnomalyAndSave, dismissAnomaly,
    amountInput, parsedAmount, priceDriven, priceInput, volume, gallons, litersEdit, fuelReadingDecimal, fuelInsight,
    showFuelInsight, parsedDraftLiters, parsedDraftOdometer, mobileFuel, today, amountInputRef, saveErrorRef, discardDialog,
    issue, validation, setCheckedField, entryFieldId, selectedTripId, addTripId, tripChanged, setTripChoice, fresh, dirty,
    canResume, draftOffers, localFailed, closeDraft, requestClose, resumeStored, cancelStoredDraft, discardTemplateSession,
    trackDraft, startSplitSubmission, finishSplitSubmission, keepFocusUntilValidation, changeAmount, changeCategory,
    changeLiters, changeMobileLiters, changePrice, validateRecordTemplate, handleFormSubmit, submitDraft, handleDelete,
    workflow, template,
  } = controller;
  const {
    receipt, pendingFile, amountRecognized, bankMatches, splitReceipt, splitDraft, canScanQr,
    selectReceipt, scanReceiptQr, refineReceipt,
  } = workflow;
  const { templateKey, templateName, templateError, templateNote } = template;
  const inboundDraftId = sheetState?.mode === "add" ? sheetState.inboundDraftId : undefined;
  const symbol = currency === "RUB" ? "₽" : currency;

  const motion = useMotion();
  const previousAmount = useRef(amountInput);
  useLayoutEffect(() => {
    const grew = amountInput.length > previousAmount.current.length;
    previousAmount.current = amountInput;
    if (!motion || !mobileEntry || !grew || !amountInputRef.current) return;
    const pulse = motion.animate(amountInputRef.current, { scale: [.96, 1] }, spring.bouncy);
    return () => pulse.stop();
  }, [amountInput, mobileEntry, motion]);
  const categoryButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const { pill: categoryPill } = useGridPill(mobileEntry ? categories.findIndex(item => item.id === draft.category) : -1, categoryButtons);

  if (controller.formHidden) return null;

  function fieldProps(field: DraftField, next?: DraftField): ExpenseFieldProps {
    const id = entryFieldId(field);
    const invalid = issue?.field === field;
    return {
      id,
      readOnly: lockedRecord,
      "aria-invalid": invalid || undefined,
      "aria-describedby": invalid ? mobileEntry ? "rec-error" : `${id}-error` : field === "amount" ? carLabelId : undefined,
      onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
        if (!next || event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (mobileEntry && !showDetails && (next === "odometer" || next === "comment")) {
          flushSync(() => { setShowDetails(true); setRecordPanel("details"); });
        }
        document.getElementById(entryFieldId(next))?.focus();
      },
      onBlur() {
        if (!validation.ok && validation.field === field && (field !== "amount" || amountInput)) {
          setCheckedField(field);
        }
      },
    };
  }

  function fieldError(field: DraftField) {
    if (issue?.field !== field) return null;
    return (
      <span id={`${entryFieldId(field)}-error`} className="expense-field-error" role="alert">
        {field === "amount" && !priceDriven
          ? ledgerLabel(t("ExpenseSheet.enter001To100000000With"))
          : issue.error}
      </span>
    );
  }

  function keepAmountFocus(event: MouseEvent<HTMLButtonElement>) {
    // A quick choice shouldn't dismiss the numeric keyboard. Tab still moves focus normally.
    if (event.button === 0 && document.activeElement === amountInputRef.current) event.preventDefault();
  }

  const title = lockedRecord ? t("ExpenseSheet.viewExpense") : replacementFor ? t("R5Capture.repairTitle") :
    isEdit ? t("ExpenseSheet.editRecord") : t("ExpenseSheet.newExpense");
  const selectedCategory = getCategoryMeta(draft.category);

  const captureExpanded = Boolean(templateKey || pendingFile || receipt.selectionError || receipt.status.kind !== "idle");

  if (canCapture && bankMatches.length) {
    const continueWithNewExpense = workflow.clearBankMatches;
    return (
      <LazySheet open title={t("ReceiptBankMatch.similarExpense")} onClose={continueWithNewExpense}>
        <ReceiptBankMatch entries={bankMatches} file={pendingFile} back={back} onEdit={onEdit} onNew={continueWithNewExpense} />
      </LazySheet>
    );
  }

  if (canCapture && splitReceipt && sheetState?.mode === "add") {
    return (
      <LazySheet open title={t("ReceiptExpensesSheet.receiptDetails")} onClose={closeDraft}>
        <ReceiptExpensesSheet
          back={back}
          resume={splitDraft}
          draft={draft}
          fields={receipt.status.kind === "review" ? receipt.status.fields : undefined}
          file={pendingFile}
          idempotencyKey={sheetState.idempotencyKey}
          onBack={workflow.closeSplit}
          onClose={closeDraft}
          tripId={addTripId}
          onSubmitting={startSplitSubmission}
          onSaveFailed={() => trackDraft("expense_save_failed")}
          onSaved={finishSplitSubmission}
        />
      </LazySheet>
    );
  }

  const odometerNext = compact ? (showDetails ? "comment" : undefined) : "comment";
  const renderDetails = !mobileEntry || detailsMounted;
  const odometerField = renderDetails && (
    <ExpenseOdometerField
      fieldProps={fieldProps}
      fieldError={mobileEntry ? () => null : fieldError}
      completion={completion}
      carOdometerKm={carOdometerKm}
      next={odometerNext}
      value={draft.odometerInput}
      onReading={(reading) => {
        setDraft((prev) => ({ ...prev, odometerInput: reading }));
        clearSaveError();
      }}
    />
  );

  const fullTankToggle = renderDetails && (
    <ExpenseFullTankToggle
      lockedRecord={lockedRecord}
      checked={draft.isFullTank}
      onChange={(isFullTank) => setDraft((prev) => ({ ...prev, isFullTank, tankStatus: undefined }))}
    />
  );

  const missedPreviousToggle = renderDetails && (
    <ExpenseMissedPreviousToggle
      lockedRecord={lockedRecord}
      checked={draft.missedPrevious}
      onChange={(missedPrevious) => setDraft((prev) => ({ ...prev, missedPrevious }))}
    />
  );

  const exchangeField = renderDetails && sheetState && !completion && !lockedRecord ? (
    <ExchangeAmount
      key={sheetState.mode === "add" ? sheetState.idempotencyKey : sheetState.expense.id}
      ledgerCurrency={currency}
      date={draft.date}
      value={draft.exchange}
      apply={(amountInput, exchange) => {
        setDraft(prev => ({ ...prev, amountInput, exchange, fuelPriceInput: null }));
        clearSaveError();
      }}
    />
  ) : null;

  if (mobileEntry && sheetState) {
    return (
      <MobileExpenseSheetView
        formId={formId}
        sharedOriginKey={isAdd ? "record-entry" : undefined}
        carLabelId={carLabelId}
        carName={carName}
        carOdometerKm={carOdometerKm}
        currency={currency}
        symbol={symbol}
        today={today}
        platform={mobile.platform}
        sheetState={sheetState}
        draft={draft}
        setDraft={setDraft}
        isAdd={isAdd}
        isEdit={isEdit}
        fresh={fresh}
        dirty={dirty}
        workLinked={workLinked}
        mobileFuel={mobileFuel}
        isBusy={isBusy}
        saving={saving}
        deleting={deleting}
        canSubmit={canSubmit}
        canRetry={canRetry}
        canResume={canResume}
        paused={paused}
        setPaused={setPaused}
        confirmDelete={confirmDelete}
        setConfirmDelete={setConfirmDelete}
        errorText={errorText}
        setErrorText={setErrorText}
        setCanRetry={setCanRetry}
        issue={issue}
        fieldError={fieldError}
        fieldProps={fieldProps}
        mobileFieldIds={mobileFieldIds}
        recordCategories={categories}
        fuelOnly={fuelOnly}
        selectedCategory={selectedCategory}
        categoryButtons={categoryButtons}
        categoryPill={categoryPill}
        amountInputRef={amountInputRef}
        saveErrorRef={saveErrorRef}
        anomalyBoxRef={anomalyBoxRef}
        discardDialog={discardDialog}
        amountInput={amountInput}
        parsedAmount={parsedAmount}
        amountRecognized={amountRecognized}
        priceDriven={priceDriven}
        priceInput={priceInput}
        volume={volume}
        gallons={gallons}
        litersEdit={litersEdit}
        fuelReadingDecimal={fuelReadingDecimal}
        showFuelInsight={showFuelInsight}
        fuelInsight={fuelInsight}
        parsedDraftLiters={parsedDraftLiters}
        parsedDraftOdometer={parsedDraftOdometer}
        recordPanel={recordPanel}
        setRecordPanel={setRecordPanel}
        detailsMounted={detailsMounted}
        pendingFile={pendingFile}
        receipt={receipt}
        editingExpense={editingExpense}
        inboundDraftId={inboundDraftId}
        canScanQr={canScanQr}
        dictating={dictating}
        setDictating={setDictating}
        voiceError={voiceError}
        setVoiceError={setVoiceError}
        selectedTripId={selectedTripId}
        tripChanged={tripChanged}
        setTripChoice={setTripChoice}
        trips={trips}
        tripOptions={tripOptions}
        templates={templates}
        localOffers={draftOffers}
        localFailed={localFailed}
        onDiscardTemplateSession={discardTemplateSession}
        onCancelStoredDraft={cancelStoredDraft}
        templateNote={templateNote}
        odometerField={odometerField}
        fullTankToggle={fullTankToggle}
        missedPreviousToggle={missedPreviousToggle}
        exchangeField={exchangeField}
        anomalyWarnings={anomalyWarnings}
        onConfirmAnomaly={confirmAnomalyAndSave}
        onDismissAnomaly={dismissAnomaly}
        onRequestClose={requestClose}
        onCloseDraft={() => closeDraft()}
        onOpen={onOpen}
        onVisit={onVisit}
        onNotify={onNotify}
        onSubmitDraft={() => void submitDraft()}
        onFormSubmit={handleFormSubmit}
        onKeepFocusUntilValidation={keepFocusUntilValidation}
        onKeepAmountFocus={keepAmountFocus}
        onChangeAmount={changeAmount}
        onChangeCategory={changeCategory}
        onChangeMobileLiters={changeMobileLiters}
        onChangePrice={changePrice}
        onApplyTemplate={template.applyTemplate}
        onValidateRecordTemplate={validateRecordTemplate}
        onResumeStored={resumeStored}
        onSelectReceipt={selectReceipt}
        onRefineReceipt={refineReceipt}
        onSplitReceipt={workflow.openMobileSplit}
        onScanQr={scanReceiptQr}
        onDelete={() => void handleDelete()}
      />
    );
  }

  const litersNext: DraftField = compact || completion ? "odometer" : "fuelPrice";
  const litersField = (
    <ExpenseLitersField
      fieldProps={fieldProps}
      fieldError={fieldError}
      completion={completion}
      volume={volume}
      next={litersNext}
      value={draft.litersInput}
      gallonsQuantity={draft.gallons?.quantity}
      onReading={changeLiters}
    />
  );

  const fuelPriceField = (
    <ExpenseFuelPriceField
      fieldProps={fieldProps}
      fieldError={fieldError}
      completion={completion}
      symbol={symbol}
      volume={volume}
      priceInput={priceInput}
      lockedRecord={lockedRecord}
      exchange={!!draft.exchange}
      onChange={changePrice}
    />
  );

  const dateField = !completion ? (
    <ExpenseDateField
      fieldProps={fieldProps}
      fieldError={fieldError}
      lockedRecord={lockedRecord}
      date={draft.date}
      onChange={(date) => {
        setDraft((prev) => ({ ...prev, date }));
        clearSaveError();
      }}
      keepAmountFocus={keepAmountFocus}
    />
  ) : null;

  const commentField = (
    <ExpenseCommentField
      fieldProps={fieldProps}
      fieldError={fieldError}
      placeholder={selectedCategory.commentPlaceholder}
      value={draft.comment}
      onChange={(comment) => {
        setDraft((prev) => ({ ...prev, comment }));
        clearSaveError();
      }}
    />
  );

  const templateAction = canUseTemplates && (
    <Suspense fallback={null}>
      <ExpenseTemplatePanel
        templateKey={templateKey}
        templateName={templateName}
        templateError={templateError}
        templateNamePlaceholder={selectedCategory.templateNamePlaceholder}
        isBusy={isBusy}
        pending={template.pending}
        draftComment={draft.comment}
        onBegin={template.beginCreation}
        onCancel={template.cancelCreation}
        onNameChange={template.changeName}
        onSave={() => void template.handleSaveAsTemplate()}
      />
    </Suspense>
  );

  const capturePanel = replacementFor ? <p className="sheet-section-note">{t("R5Capture.repairHint")}</p> : canCapture ? (
    <div className="expense-capture items-stretch" data-expanded={captureExpanded || undefined}>
      {currency === "RUB" && <ReceiptFilePicker
        label={t("ExpenseSheet.receiptOrEstimate")}
        receipt={receipt}
        disabled={isBusy}
        reviewCategory
        onSelect={selectReceipt}
        onRefine={refineReceipt}
        onSplit={inboundDraftId ? undefined : workflow.openSplit}
        onScanQr={canScanQr ? scanReceiptQr : undefined}
      />}
      {templateAction}
    </div>
  ) : null;

  const categoryPills = !completion && !compact && (!fuelOnly || lockedRecord) && (
    <div className="cat-pills grid grid-cols-3 gap-2" role="group" aria-label={t("ExpenseSheet.expenseCategory")}>
      {CATEGORIES.map((category) => (
        <button
          key={category.id}
          type="button"
          className="cat-pill"
          disabled={lockedRecord}
          onMouseDown={keepAmountFocus}
          aria-pressed={draft.category === category.id}
          onClick={() => changeCategory(category.id)}
        >
          <Icon name={category.id} size={21} />{category.label}
          {draft.category === category.id && (
            <span className="category-check grid absolute" aria-hidden="true"><Icon name="check" size={14} /></span>
          )}
        </button>
      ))}
    </div>
  );

  return (
    <DesktopExpenseSheetView
      open={open}
      title={title}
      formId={formId}
      sharedOriginKey={isAdd ? "record-entry" : undefined}
      carLabel={carLabel}
      carLabelId={carLabelId}
      warningId={warningId}
      currency={currency}
      symbol={symbol}
      today={today}
      volume={volume}
      sheetState={sheetState}
      draft={draft}
      setDraft={setDraft}
      completion={completion}
      activeTemplate={activeTemplate}
      selectedCategory={selectedCategory}
      isAdd={isAdd}
      isEdit={isEdit}
      fresh={fresh}
      dirty={dirty}
      readOnly={readOnly}
      lockedRecord={lockedRecord}
      compact={compact}
      compactFuel={compactFuel}
      compactWash={compactWash}
      showDetails={showDetails}
      setShowDetails={setShowDetails}
      setFullForm={setFullForm}
      isBusy={isBusy}
      saving={saving}
      deleting={deleting}
      canSubmit={canSubmit}
      canRetry={canRetry}
      canResume={canResume}
      paused={paused}
      setPaused={setPaused}
      confirmDelete={confirmDelete}
      setConfirmDelete={setConfirmDelete}
      errorText={errorText}
      setErrorText={setErrorText}
      setCanRetry={setCanRetry}
      amountInput={amountInput}
      parsedAmount={parsedAmount}
      amountRecognized={amountRecognized}
      showFuelInsight={showFuelInsight}
      fuelInsight={fuelInsight}
      parsedDraftLiters={parsedDraftLiters}
      amountInputRef={amountInputRef}
      saveErrorRef={saveErrorRef}
      anomalyBoxRef={anomalyBoxRef}
      fieldProps={fieldProps}
      fieldError={fieldError}
      capturePanel={capturePanel}
      categoryPills={categoryPills}
      templateAction={templateAction}
      litersField={litersField}
      fuelPriceField={fuelPriceField}
      odometerField={odometerField}
      fullTankToggle={fullTankToggle}
      missedPreviousToggle={missedPreviousToggle}
      dateField={dateField}
      exchangeField={exchangeField}
      commentField={commentField}
      localOffers={draftOffers}
      localFailed={localFailed}
      onCancelStoredDraft={cancelStoredDraft}
      onResumeStored={resumeStored}
      anomalyWarnings={anomalyWarnings}
      onConfirmAnomaly={confirmAnomalyAndSave}
      onDismissAnomaly={dismissAnomaly}
      onCloseDraft={() => closeDraft()}
      onOpen={onOpen}
      onVisit={onVisit}
      onNotify={onNotify}
      onSubmitDraft={() => void submitDraft()}
      onFormSubmit={handleFormSubmit}
      onChangeAmount={changeAmount}
      onDelete={() => void handleDelete()}
    />
  );
}
