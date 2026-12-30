import type { FormEvent, ReactNode, RefObject } from "react";
import { flushSync } from "react-dom";
import type { Expense, ExpenseTemplate, FuelCompletion } from "@shared/types";
import { AttachmentSection } from "../../../components/AttachmentSection.tsx";
import { Sheet } from "../../../ui/Sheet.tsx";
import { DeleteDraftButton, ExpenseDraftOffer } from "../../../components/ExpenseDraftOffer.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { Warranties } from "../../../components/Warranties.tsx";
import { getCategoryMeta } from "../../../lib/categories.ts";
import { formatDateRu, formatFullDateRu, formatMonthRu } from "../../../lib/date.ts";
import { generateIdempotencyKey, type ExpenseDraft } from "../../../lib/draft.ts";
import { exchangeLabel } from "../../../lib/exchange.ts";
import type { ExpenseAnomalyWarning, FuelRefuelInsight } from "../../../lib/expense-anomaly-guard.ts";
import { removeExpenseDraft, type StoredExpenseDraft } from "../../../lib/expense-drafts.ts";
import { t } from "../../../lib/i18n.ts";
import { formatKopecks, formatOdometerKm, parseOdometerKm } from "../../../lib/money.ts";
import type { regional } from "../../../lib/regional.ts";
import { ExpenseAnomalyGuard, ExpenseDeleteConfirmation } from "./ExpenseAnomalyGuard.tsx";
import { ExpenseFuelInsight, type ExpenseFieldProps } from "./ExpenseReadingsFields.tsx";
import {
  fieldIds,
  matchesExpense,
  type DraftField,
  type ExpenseSheetState,
  type PausedExpense,
} from "./expenseSheetHelpers.ts";

export interface DesktopExpenseSheetViewProps {
  open: boolean;
  title: string;
  formId: string;
  sharedOriginKey?: string;
  carLabel?: string;
  carLabelId?: string;
  warningId?: string;
  currency: string;
  symbol: string;
  today: string;
  volume: typeof regional.volume;
  sheetState: ExpenseSheetState | null;
  draft: ExpenseDraft;
  setDraft: (updater: (prev: ExpenseDraft) => ExpenseDraft) => void;
  completion: FuelCompletion | null;
  activeTemplate?: ExpenseTemplate;
  selectedCategory: ReturnType<typeof getCategoryMeta>;
  isAdd: boolean;
  isEdit: boolean;
  fresh: boolean;
  dirty: boolean;
  readOnly: boolean;
  lockedRecord: boolean;
  compact: boolean;
  compactFuel: boolean;
  compactWash: boolean;
  showDetails: boolean;
  setShowDetails: (updater: boolean | ((open: boolean) => boolean)) => void;
  setFullForm: (value: boolean) => void;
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
  amountInput: string;
  parsedAmount: number | null;
  amountRecognized: boolean;
  showFuelInsight: boolean | null;
  fuelInsight: FuelRefuelInsight | null;
  parsedDraftLiters: number | null;
  amountInputRef: RefObject<HTMLInputElement | null>;
  saveErrorRef: RefObject<HTMLDivElement | null>;
  anomalyBoxRef: RefObject<HTMLDivElement | null>;
  fieldProps: (field: DraftField, next?: DraftField) => ExpenseFieldProps;
  fieldError: (field: DraftField) => ReactNode;
  capturePanel: ReactNode;
  categoryPills: ReactNode;
  templateAction: ReactNode;
  litersField: ReactNode;
  fuelPriceField: ReactNode;
  odometerField: ReactNode;
  fullTankToggle: ReactNode;
  missedPreviousToggle: ReactNode;
  dateField: ReactNode;
  exchangeField: ReactNode;
  commentField: ReactNode;
  localOffers: StoredExpenseDraft[];
  localFailed: boolean;
  onCancelStoredDraft: (draftId: string) => void;
  onResumeStored: (entry: StoredExpenseDraft) => void;
  anomalyWarnings: ExpenseAnomalyWarning[] | null;
  onConfirmAnomaly: () => void;
  onDismissAnomaly: () => void;
  onCloseDraft: () => void;
  onOpen: (next: ExpenseSheetState) => void;
  onVisit: (expense: Expense) => void;
  onNotify?: (message: string) => void;
  onSubmitDraft: () => void;
  onFormSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onChangeAmount: (value: string) => void;
  onDelete: () => void;
}

export function DesktopExpenseSheetView(props: DesktopExpenseSheetViewProps) {
  const {
    open, title, formId, sharedOriginKey, carLabel, carLabelId, warningId, currency, symbol, today, volume,
    sheetState, draft, setDraft, completion, activeTemplate, selectedCategory,
    isAdd, isEdit, fresh, dirty, readOnly, lockedRecord, compact, compactFuel, compactWash,
    showDetails, setShowDetails, setFullForm, isBusy, saving, deleting, canSubmit,
    canRetry, canResume, paused, setPaused, confirmDelete, setConfirmDelete, errorText,
    setErrorText, setCanRetry, amountInput, parsedAmount, amountRecognized,
    showFuelInsight, fuelInsight, parsedDraftLiters, amountInputRef, saveErrorRef,
    anomalyBoxRef, fieldProps, fieldError, capturePanel, categoryPills, templateAction,
    litersField, fuelPriceField, odometerField, fullTankToggle, missedPreviousToggle,
    dateField, exchangeField, commentField, localOffers, localFailed,
    onCancelStoredDraft, onResumeStored, anomalyWarnings, onConfirmAnomaly,
    onDismissAnomaly, onCloseDraft, onOpen, onVisit, onNotify, onSubmitDraft,
    onFormSubmit, onChangeAmount, onDelete,
  } = props;

  const totalId = !completion && parsedAmount !== null && !saving ? `${formId}-total` : undefined;
  const saveDescription = [carLabelId, totalId, warningId].filter(Boolean).join(" ") || undefined;
  const morePanelId = `${formId}-more`;

  return (
    <Sheet
      open={open}
      title={title}
      sharedOriginKey={sharedOriginKey}
      focusOnOpen={lockedRecord}
      formLayout
      swipeToDismiss={!isEdit}
      onClose={onCloseDraft}
      dismissDisabled={isBusy}
      leftAction={
        <button
          type="button"
          className="sheet-nav-btn left"
          onClick={onCloseDraft}
          disabled={isBusy}
        >
          {lockedRecord ? t("ExpenseSheet.close") : t("ExpenseSheet.cancel")}
        </button>
      }
      bottomAction={!lockedRecord && (
        <>
          {carLabel && <div className="expense-car-label" id={carLabelId}>{carLabel}</div>}
          {completion?.reconciled && (
            <div className="expense-car-label" id={warningId}>
              {t("ExpenseSheet.savingRemovesTheReconciliationMarkFor")} {formatMonthRu(completion.date.slice(0, 7)).toLowerCase()}.
            </div>
          )}
          <button
            type="submit"
            form={formId}
            className="sheet-primary-btn expense-save"
            disabled={!canSubmit}
            aria-label={t("ExpenseSheet.save")}
            aria-describedby={saveDescription}
            aria-busy={saving}
          >
            {saving ? t("ExpenseSheet.saving") : (
              <>
                {t("ExpenseSheet.save")}
                {!completion && parsedAmount !== null && <span id={totalId} className="tnum">{formatKopecks(parsedAmount)}</span>}
              </>
            )}
          </button>
        </>
      )}
    >
      <form id={formId} className="expense-sheet-form" onSubmit={onFormSubmit} noValidate>
        {errorText && (
          <div ref={saveErrorRef} className="sheet-error-box" role="alert" tabIndex={-1}>
            <span>{errorText}</span>
            {canRetry && (
              <button type="button" className="sheet-retry-btn min-h-tap shrink-0" disabled={isBusy} onClick={onSubmitDraft}>
                {t("ExpenseSheet.retry")}
              </button>
            )}
          </div>
        )}
        <fieldset
          className="expense-body"
          data-add={isAdd || undefined}
          disabled={isBusy || (canRetry && !isEdit)}
        >
          {isAdd && !compact && capturePanel}

          {activeTemplate ? (
            <div className="template-preview-banner" role="status">
              {t("ExpenseSheet.template2")}{activeTemplate.name}»
            </div>
          ) : null}

          {completion ? (
            <div className="form-group">
              <div className="form-cell fuel-payment">
                <span>{t("ExpenseSheet.fillUp")} <time dateTime={completion.date}>{formatFullDateRu(completion.date)}</time></span>
                <strong className="tnum">{formatKopecks(completion.amountKopecks)}</strong>
              </div>
            </div>
          ) : (
            <div className="amount-field">
              <label className="amount-hero flex items-center gap-1.5" htmlFor={fieldIds.amount}>
                <span>{t("ExpenseSheet.amount")}</span>
                <span className="amount-hero-value">
                  {isAdd && <span className="amount-hero-sizing" aria-hidden="true">{amountInput || "0"}</span>}
                  {amountRecognized && (
                    <span className="recognized-check grid place-items-center" role="img" aria-label={t("ExpenseSheet.receiptTotal")}>
                      <Icon name="check" size={16} />
                    </span>
                  )}
                  <input
                    ref={amountInputRef}
                    {...fieldProps("amount")}
                    required
                    aria-label={`${currency === "RUB" ? t("ExpenseSheet.amountInRubles") : t("ExpenseSheet.amount") + " " + currency} (${selectedCategory.label})`}
                    className="amount-hero-input"
                    data-size={amountInput.length >= 10 ? "long" : amountInput.length >= 8 ? "medium" : undefined}
                    type="text"
                    inputMode="decimal"
                    enterKeyHint="done"
                    autoComplete="off"
                    placeholder="0"
                    readOnly={lockedRecord || !!draft.exchange}
                    value={amountInput}
                    onChange={(e) => onChangeAmount(e.target.value)}
                  />
                  <span className="amount-rub" aria-hidden="true">{symbol}</span>
                </span>
              </label>
              {fieldError("amount")}
              {draft.exchange && <div className="sheet-section-note">
                {exchangeLabel(draft.exchange, currency)}
                {!lockedRecord && !completion && <button type="button" className="disclosure-btn" onClick={() => setDraft(prev => ({ ...prev, exchange: undefined }))}>
                  {t("ExpenseSheet.removeConversion")}
                </button>}
              </div>}
            </div>
          )}

          {fresh && sheetState?.mode === "add" && localOffers.length > 0 && (
            <ExpenseDraftOffer key={sheetState.idempotencyKey} offers={localOffers}
              amountInputRef={amountInputRef} cachedKey={paused?.idempotencyKey} dirty={dirty} onResume={onResumeStored}
              onDelete={(entry) => {
                if (removeExpenseDraft(entry)) {
                  onCancelStoredDraft(entry.idempotencyKey);
                } else {
                  setErrorText(t("ExpenseSheet.couldNotRemoveDraftFromThisDevice"));
                }
              }} />
          )}
          {sheetState?.mode === "add" && localFailed && (
            <div className="sheet-section-note" role="status">{t("ExpenseSheet.couldNotSaveDraftOnThisDevice")}</div>
          )}

          {compact && (
            <div className="compact-preset-head flex items-center flex-wrap gap-2 min-w-0">
              <span className="compact-category-pill inline-flex items-center gap-1.5 wrap-anywhere">
                <Icon name={draft.category} size={18} />
                {selectedCategory.label}
              </span>
              {!showDetails && draft.date !== today && (
                <span className="compact-preset-date tnum">{formatDateRu(draft.date)}</span>
              )}
              <button
                type="button"
                className="compact-change-btn inline-flex items-center justify-center min-h-tap"
                onClick={() => {
                  setFullForm(true);
                  setErrorText(null);
                  setCanRetry(false);
                }}
              >
                {t("ExpenseSheet.change")}
              </button>
            </div>
          )}

          {compactFuel && (
            <div className="form-group expense-details expense-readings expense-readings--compact">
              {litersField}
              {odometerField}
              {fullTankToggle}
            </div>
          )}

          {!compact && showDetails && draft.category === "fuel" && (
            <div className="form-group expense-details expense-readings">
              {litersField}
              {completion && odometerField}
              {fuelPriceField}
              {!completion && odometerField}
            </div>
          )}

          {showFuelInsight && fuelInsight && (
            <ExpenseFuelInsight insight={fuelInsight} parsedDraftLiters={parsedDraftLiters} />
          )}

          {completion?.afterKm !== undefined && (
            <div className="maintenance-note">{t("ExpenseSheet.previousFullTank")} {formatOdometerKm(completion.afterKm)}</div>
          )}
          {completion?.beforeKm !== undefined && (
            <div className="maintenance-note">{t("ExpenseSheet.nextFullTank")} {formatOdometerKm(completion.beforeKm)}</div>
          )}
          {categoryPills}

          {canResume && paused && (
            <div className="draft-resume">
              <button type="button" disabled={isBusy} onClick={() => {
                onOpen(paused);
                setPaused(null);
              }}>
                <Icon name="history" size={18} />
                <span>{t("ExpenseSheet.restoreDraft")} {getCategoryMeta(paused.category).label}</span>
              </button>
              <DeleteDraftButton sessionOnly key={paused.idempotencyKey} amountInputRef={amountInputRef} onDelete={() => setPaused(null)} />
            </div>
          )}

          {compact && (
            <button
              type="button"
              className="disclosure-btn compact-more-toggle"
              aria-expanded={showDetails}
              aria-controls={morePanelId}
              onClick={() => setShowDetails((prev) => !prev)}
            >
              <span><Icon name="sliders" size={18} />{t("ExpenseSheet.more")}</span>
              <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
            </button>
          )}

          {compact ? (
            <div className="form-group expense-details compact-more-panel" id={morePanelId} hidden={!showDetails}>
              {capturePanel}
              {dateField}
              {compactFuel && missedPreviousToggle}
              {compactFuel && fuelPriceField}
              {compactWash && odometerField}
              {exchangeField}
              {commentField}
            </div>
          ) : (
            <div className="form-group expense-details">
              {dateField}
              {showDetails ? (
                <>
                  {draft.category === "fuel" ? (
                    <>
                      {fullTankToggle}
                      {missedPreviousToggle}
                    </>
                  ) : odometerField}
                  {exchangeField}
                  {commentField}
                </>
              ) : (
                <button
                  type="button"
                  className="disclosure-btn"
                  onClick={() => {
                    flushSync(() => setShowDetails(true));
                    document.getElementById(draft.category === "fuel" ? fieldIds.liters : fieldIds.odometer)?.focus();
                  }}
                >
                  <span><Icon name="gauge" size={18} />{draft.category === "fuel" ? volume === "l" ? t("ExpenseSheet.litersMileageAndNote") : t("ExpenseSheet.gallonsMileageAndNote") : t("ExpenseSheet.mileageAndNote")}</span>
                  <span className="chevron">
                    <Icon name="next" size={12} weight="bold" />
                  </span>
                </button>
              )}
            </div>
          )}

          {sheetState?.mode === "edit" && !readOnly && !completion && (
            <button type="button" className="repeat-expense" disabled={isBusy} onClick={() => {
              const expense = sheetState.expense;
              flushSync(() => onOpen({
                mode: "add", category: expense.category, preset: "full", repeat: expense,
                expandDetails: expense.liters !== null || Boolean(expense.comment),
                idempotencyKey: generateIdempotencyKey(),
              }));
            }}>
              <Icon name="repeat" size={18} /> {t("ExpenseSheet.repeatExpense")}
            </button>
          )}

          {sheetState?.mode === "edit" && sheetState.expense.category === "service" && (
            matchesExpense(draft, sheetState.expense)
              ? <button type="button" className="disclosure-btn" onClick={() => onVisit(sheetState.expense)}>
                <span><Icon name="checklist" size={18} />{t("ExpenseSheet.workOrderAndService")}</span>
                <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
              </button>
              : <p className="maintenance-note">{t("ExpenseSheet.saveChangesToOpenTheWorkOrder")}</p>
          )}

          {sheetState?.mode === "edit" && ((sheetState.expense.lineItems?.length ?? 0) > 0 || sheetState.expense.isRefund) ? (
            <div className="form-group expense-details">
              {sheetState.expense.isRefund && (
                <div className="form-cell">
                  <span>{t("ExpenseSheet.refund")}{sheetState.expense.refundOfExpenseId ? ` к расходу №${sheetState.expense.refundOfExpenseId}` : ""}</span>
                  <strong>{sheetState.expense.refundReason || t("ExpenseSheet.noReasonProvided")}</strong>
                </div>
              )}
              {(sheetState.expense.lineItems ?? []).map((item, index) => (
                <div className="form-cell" key={`${item.kind}-${item.name}-${index}`}>
                  <span>{item.name}{item.quantity !== 1 ? ` · ${item.quantity}${item.unit ? ` ${item.unit}` : ""}` : ""}</span>
                  <strong className="tnum">{formatKopecks(item.amountKopecks)}</strong>
                </div>
              ))}
            </div>
          ) : null}

          {sheetState?.mode === "edit" && !completion ? (
            <AttachmentSection
              target={{ expenseId: sheetState.expense.id }}
              label={t("ExpenseSheet.receiptsAndWorkOrders")}
              comparison={{ title: sheetState.expense.comment || t("ExpenseSheet.expense"), date: sheetState.expense.date }}
              onNotify={onNotify}
            />
          ) : null}

          {sheetState?.mode === "edit" && !completion && (
            <Warranties key={sheetState.expense.id} source={{
              target: { expenseId: sheetState.expense.id }, title: draft.comment, date: draft.date,
              km: parseOdometerKm(draft.odometerInput),
            }} onNotify={onNotify} />
          )}

          {!isAdd && templateAction}

        </fieldset>

        <ExpenseAnomalyGuard
          warnings={anomalyWarnings}
          boxRef={anomalyBoxRef}
          isBusy={isBusy}
          onConfirm={onConfirmAnomaly}
          onDismiss={onDismissAnomaly}
        />

        {isEdit && !lockedRecord && !completion && (
          <ExpenseDeleteConfirmation
            confirming={confirmDelete}
            isBusy={isBusy}
            deleting={deleting}
            isService={sheetState?.mode === "edit" && sheetState.expense.category === "service"}
            onAskConfirm={() => setConfirmDelete(true)}
            onCancel={() => setConfirmDelete(false)}
            onDelete={onDelete}
          />
        )}

      </form>
    </Sheet>
  );
}
