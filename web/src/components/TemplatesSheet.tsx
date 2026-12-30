import "../styles/records.css";
import "../styles/secondary.css";
import "../styles/templates.css";
import { ledgerLabel } from "../lib/money.ts";
import { ReadingInput } from "./ReadingInput.tsx";
import { regional } from "../lib/regional.ts";
import { volumeLabel } from "../lib/money.ts";
import { locale, t } from "../lib/i18n.ts";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import type { ExpenseTemplate, TemplateRecurrenceKind } from "@shared/types";
import { getErrorMessage, isConnectionError } from "../lib/api.ts";
import { CATEGORIES, getCategoryMeta } from "../lib/categories.ts";
import { formatFullDateRu } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import {
  useCreateTemplateMutation,
  useDeleteTemplateMutation,
  useUpdateTemplateMutation,
} from "../lib/queries.ts";
import {
  createEmptyTemplateDraft,
  draftFromTemplateRecord,
  formatTemplateSummary,
  previewTemplateDueDate,
  validateTemplateDraft,
  type TemplateDraft,
  type TemplateValidationResult,
} from "../lib/templates.ts";
import { Sheet } from "../ui/Sheet.tsx";
import { Icon } from "../ui/Icon.tsx";

type ViewMode =
  | { kind: "list" }
  | { kind: "create"; idempotencyKey: string }
  | { kind: "edit"; template: ExpenseTemplate };

const monthFormatter = new Intl.DateTimeFormat(locale, { month: "long" });
const monthNames = Array.from({ length: 12 }, (_, index) => monthFormatter.format(new Date(2026, index, 1)));

type TemplateField = Extract<TemplateValidationResult, { ok: false }>["field"];

interface TemplatesSheetProps {
  open: boolean;
  initialTemplateId?: number;
  templates: ExpenseTemplate[];
  isLoading: boolean;
  error: unknown;
  onRetry: () => void;
  onApplyTemplate: (template: ExpenseTemplate) => void;
  onClose: () => void;
  onNotify: (message: string) => void;
}

export function TemplatesSheet({
  open,
  initialTemplateId,
  templates,
  isLoading,
  error,
  onRetry,
  onApplyTemplate,
  onClose,
  onNotify,
}: TemplatesSheetProps) {
  const formId = useId();
  const errorId = useId();
  const [view, setView] = useState<ViewMode>({ kind: "list" });
  const [draft, setDraft] = useState<TemplateDraft>(() => createEmptyTemplateDraft("fuel"));
  const [formError, setFormError] = useState<{ message: string; field?: TemplateField } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const requestedTemplate = useRef<number | undefined>(undefined);

  const createMutation = useCreateTemplateMutation();
  const updateMutation = useUpdateTemplateMutation();
  const deleteMutation = useDeleteTemplateMutation();

  const isBusy =
    createMutation.isPending || updateMutation.isPending || deleteMutation.isPending;

  useEffect(() => {
    if (!open) {
      requestedTemplate.current = undefined;
      return;
    }
    setFormError(null);
    setConfirmDelete(false);
    if (initialTemplateId === undefined) {
      requestedTemplate.current = undefined;
      setView({ kind: "list" });
    }
  }, [open, initialTemplateId]);

  useEffect(() => {
    if (!open || initialTemplateId === undefined || requestedTemplate.current === initialTemplateId) return;
    const template = templates.find(item => item.id === initialTemplateId);
    if (!template) return;
    requestedTemplate.current = initialTemplateId;
    setDraft(draftFromTemplateRecord(template));
    setFormError(null);
    setConfirmDelete(false);
    setView({ kind: "edit", template });
    requestAnimationFrame(() => nameInputRef.current?.focus());
  }, [open, initialTemplateId, templates]);

  useLayoutEffect(() => {
    if (!open || !formError) {
      return;
    }
    if (formError.field) {
      document.getElementById(`tpl-${formError.field}`)?.focus({ preventScroll: true });
    }
    const alert = document.getElementById(errorId);
    const body = alert?.closest(".sheet-body");
    if (!alert || !body) return;
    // The keyboard may finish shrinking the sheet after validation. Keep the
    // field and its explanation together even when focus has not changed.
    const reveal = () => alert.scrollIntoView({ block: "center" });
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(body);
    return () => resize.disconnect();
  }, [open, formError, errorId]);

  function openForm(nextView: Exclude<ViewMode, { kind: "list" }>, nextDraft: TemplateDraft) {
    flushSync(() => {
      setDraft(nextDraft);
      setFormError(null);
      setConfirmDelete(false);
      setView(nextView);
    });
    nameInputRef.current?.focus();
  }

  function openCreate() {
    openForm({ kind: "create", idempotencyKey: generateIdempotencyKey() }, createEmptyTemplateDraft("fuel"));
  }

  function openEdit(template: ExpenseTemplate) {
    openForm({ kind: "edit", template }, draftFromTemplateRecord(template));
  }

  function backToList() {
    if (isBusy) {
      return;
    }
    setFormError(null);
    setConfirmDelete(false);
    setView({ kind: "list" });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isBusy || view.kind === "list") {
      return;
    }
    const validation = validateTemplateDraft(draft);
    if (!validation.ok) {
      setFormError({ message: validation.error, field: validation.field });
      return;
    }
    setFormError(null);
    try {
      if (view.kind === "create") {
        const created = await createMutation.mutateAsync({
          body: validation.payload,
          idempotencyKey: view.idempotencyKey,
        });
        onNotify(t("TemplatesSheet.createdTemplateName", { name: created.name }));
      } else {
        const updated = await updateMutation.mutateAsync({
          id: view.template.id,
          body: validation.updatePayload,
        });
        onNotify(t("TemplatesSheet.updatedTemplateName", { name: updated.name }));
      }
      setView({ kind: "list" });
    } catch (err) {
      setFormError({
        message: view.kind === "create" && isConnectionError(err)
          ? t("TemplatesSheet.connectionLostPressSaveAgain")
          : getErrorMessage(err),
      });
    }
  }

  async function handleDelete() {
    if (view.kind !== "edit" || isBusy) {
      return;
    }
    setFormError(null);
    try {
      await deleteMutation.mutateAsync(view.template.id);
      setConfirmDelete(false);
      setView({ kind: "list" });
      onNotify(t("TemplatesSheet.templateDeleted"));
    } catch (err) {
      setFormError({ message: getErrorMessage(err) });
    }
  }

  function invalidFieldProps(field: TemplateField) {
    if (formError?.field === field) {
      return { "aria-invalid": true, "aria-describedby": errorId };
    }
    return {};
  }

  function fieldError(field: TemplateField) {
    if (formError?.field === field) {
      return (
        <p id={errorId} className="template-field-error" role="alert">
          {formError.message}
        </p>
      );
    }
    return null;
  }

  function updateSchedule(patch: Partial<TemplateDraft>) {
    setDraft((prev) => ({ ...prev, ...patch }));
    setFormError(null);
  }

  const nextDueDate = previewTemplateDueDate(draft, view.kind === "edit" ? view.template : undefined);
  const selectedCategory = getCategoryMeta(draft.category);
  const title =
    view.kind === "list"
      ? t("TemplatesSheet.templates")
      : view.kind === "create"
        ? t("TemplatesSheet.newTemplate")
        : t("TemplatesSheet.editTemplate");

  return (
    <Sheet
      open={open}
      title={title}
      formLayout
      focusOnOpen
      dismissDisabled={isBusy}
      onClose={onClose}
      leftAction={
        view.kind === "list" ? (
          <button type="button" className="sheet-nav-btn left" onClick={onClose}>
            {t("TemplatesSheet.close")}
          </button>
        ) : (
          <button
            type="button"
            className="sheet-nav-btn left"
            onClick={backToList}
            disabled={isBusy}
          >
            {t("TemplatesSheet.back")}
          </button>
        )
      }
      rightAction={
        view.kind === "list" ? (
          <button type="button" className="sheet-nav-btn right" onClick={openCreate}>
            {t("TemplatesSheet.new")}
          </button>
        ) : (
          <button
            type="submit"
            form={formId}
            className="sheet-nav-btn right"
            disabled={isBusy}
          >
            {createMutation.isPending || updateMutation.isPending ? "…" : t("TemplatesSheet.save")}
          </button>
        )
      }
    >
      {view.kind === "list" ? (
        <>
          <div className="form-group">
            {isLoading && templates.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state-sub">{t("TemplatesSheet.loadingTemplates")}</div>
              </div>
            ) : error && templates.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state-title">{t("TemplatesSheet.couldNotLoadTemplates")}</div>
                <div className="empty-state-sub">{getErrorMessage(error)}</div>
                <button type="button" className="empty-cta" onClick={onRetry}>
                  {t("TemplatesSheet.retry")}
                </button>
              </div>
            ) : templates.length > 0 ? (
              templates.map((template) => (
                <div key={template.id} className="template-list-row grid gap-1" role="group" aria-label={template.name}>
                  <div className="template-list-main items-start">
                    <span
                      className={`row-glyph ${template.category === "fuel" ? "fuel" : ""}`}
                    >
                      <Icon name={template.category} size={16} />
                    </span>
                    <div className="template-list-text">
                      <div className="template-list-name">{template.name}</div>
                      <div className="template-list-meta tnum">
                        {formatTemplateSummary(template)}
                        {template.nextDueDate ? ` · ${formatFullDateRu(template.nextDueDate)}` : ""}
                      </div>
                      {template.comment ? (
                        <div className="template-list-comment">{template.comment}</div>
                      ) : null}
                    </div>
                  </div>
                  <div className="template-list-actions flex flex-wrap gap-1">
                    <button
                      type="button"
                      className="maintenance-action primary"
                      onClick={() => onApplyTemplate(template)}
                    >
                      {t("TemplatesSheet.apply")}
                    </button>
                    {template.canManage !== false && (
                      <button
                        type="button"
                        className="maintenance-action"
                        onClick={() => openEdit(template)}
                      >
                        {t("TemplatesSheet.edit")}
                      </button>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <div className="empty-state">
                <div className="empty-state-title">{t("TemplatesSheet.noTemplatesYet")}</div>
                <div className="empty-state-sub">
                  {t("TemplatesSheet.saveFrequentFillUpsWashesOrParkingExpenses")}
                </div>
                <button type="button" className="empty-cta" onClick={openCreate}>
                  {t("TemplatesSheet.createTemplate")}
                </button>
              </div>
            )}
          </div>
        </>
      ) : (
        <form id={formId} className="template-form grid gap-3" onSubmit={(e) => void handleSubmit(e)} noValidate>
          {formError && !formError.field ? (
            <div className="sheet-error-box" id={errorId} role="alert">
              <span>{formError.message}</span>
            </div>
          ) : null}

          <div id="tpl-category" tabIndex={-1} className="cat-pills grid grid-cols-3 gap-2" role="group" aria-label={t("TemplatesSheet.templateCategory")}
            {...invalidFieldProps("category")}>
            {CATEGORIES.map((category) => (
              <button
                key={category.id}
                type="button"
                className="cat-pill"
                aria-pressed={draft.category === category.id}
                onClick={() => {
                  setDraft((prev) => ({ ...prev, category: category.id }));
                  setFormError(null);
                }}
              >
                <Icon name={category.id} size={21} />{category.label}
              </button>
            ))}
          </div>
          {fieldError("category")}

          <div className="form-group">
            <div className="form-cell">
              <label htmlFor="tpl-name">{t("TemplatesSheet.name")}</label>
              <input
                ref={nameInputRef}
                id="tpl-name"
                {...invalidFieldProps("name")}
                type="text"
                maxLength={60}
                autoComplete="off"
                placeholder={selectedCategory.templateNamePlaceholder}
                value={draft.name}
                onChange={(e) => {
                  setDraft((prev) => ({ ...prev, name: e.target.value }));
                  setFormError(null);
                }}
              />
            </div>
            {fieldError("name")}

            <div className="form-cell">
              <label htmlFor="tpl-amount">{ledgerLabel(t("TemplatesSheet.amount"))}</label>
              <input
                id="tpl-amount"
                {...invalidFieldProps("amount")}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder={t("TemplatesSheet.optional")}
                value={draft.amountInput}
                onChange={(e) => {
                  setDraft((prev) => ({ ...prev, amountInput: e.target.value }));
                  setFormError(null);
                }}
              />
            </div>
            {fieldError("amount")}

            <div className="form-cell">
              <label htmlFor="tpl-liters">{volumeLabel()}</label>
              <ReadingInput unit={regional.volume}
                id="tpl-liters"
                {...invalidFieldProps("liters")}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder={t("TemplatesSheet.optional")}
                value={draft.litersInput}
                onReading={reading => {
                  setDraft((prev) => ({ ...prev, litersInput: reading }));
                  setFormError(null);
                }}
              />
            </div>
            {fieldError("liters")}

            <div className="form-cell">
              <label htmlFor="tpl-comment">{t("TemplatesSheet.note")}</label>
              <input
                id="tpl-comment"
                {...invalidFieldProps("comment")}
                type="text"
                maxLength={500}
                placeholder={selectedCategory.commentPlaceholder}
                value={draft.comment}
                onChange={(e) => {
                  setDraft((prev) => ({ ...prev, comment: e.target.value }));
                  setFormError(null);
                }}
              />
            </div>
            {fieldError("comment")}
          </div>

          <div className="form-group template-schedule">
            <label className="form-cell fuel-flag" htmlFor="tpl-scheduled">
              <span>{t("TemplatesSheet.recurringPayment")}</span>
              <input
                id="tpl-scheduled"
                type="checkbox"
                checked={Boolean(draft.recurrenceKind)}
                disabled={isBusy}
                onChange={(event) => updateSchedule({
                  recurrenceKind: event.target.checked ? "monthly" : "",
                  recurrenceDay: draft.recurrenceDay ?? String(new Date().getDate()),
                })}
              />
            </label>
            {draft.recurrenceKind && (
              <>
                <div className="form-cell">
                  <label htmlFor="tpl-recurrence-kind">{t("TemplatesSheet.frequency")}</label>
                  <select
                    id="tpl-recurrence-kind"
                    value={draft.recurrenceKind}
                    disabled={isBusy}
                    onChange={(event) => updateSchedule({ recurrenceKind: event.target.value as TemplateRecurrenceKind })}
                  >
                    <option value="monthly">{t("TemplatesSheet.monthly")}</option>
                    <option value="quarterly">{t("TemplatesSheet.atTheStartOfEachQuarter")}</option>
                    <option value="yearly">{t("TemplatesSheet.yearly")}</option>
                  </select>
                </div>
                <div className="form-cell">
                  <label htmlFor="tpl-recurrence-day">{t("TemplatesSheet.dayOfMonth")}</label>
                  <input
                    id="tpl-recurrence-day"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={31}
                    value={draft.recurrenceDay ?? ""}
                    disabled={isBusy}
                    {...invalidFieldProps("recurrence-day")}
                    onChange={(event) => updateSchedule({ recurrenceDay: event.target.value })}
                  />
                </div>
                {fieldError("recurrence-day")}
                {draft.recurrenceKind === "yearly" && (
                  <>
                    <div className="form-cell">
                      <label htmlFor="tpl-recurrence-month">{t("TemplatesSheet.month")}</label>
                      <select
                        id="tpl-recurrence-month"
                        value={draft.recurrenceMonth ?? ""}
                        disabled={isBusy}
                        {...invalidFieldProps("recurrence-month")}
                        onChange={(event) => updateSchedule({ recurrenceMonth: event.target.value })}
                      >
                        <option value="">{t("TemplatesSheet.chooseAMonth")}</option>
                        {monthNames.map((month, index) => (
                          <option key={month} value={index + 1}>{month}</option>
                        ))}
                      </select>
                    </div>
                    {fieldError("recurrence-month")}
                  </>
                )}
                {nextDueDate && (
                  <div className="form-cell">
                    <span>{t("TemplatesSheet.nextPayment")}</span>
                    <time dateTime={nextDueDate}>{formatFullDateRu(nextDueDate)}</time>
                  </div>
                )}
              </>
            )}
          </div>

          {view.kind === "edit" ? (
            confirmDelete ? (
              <div className="form-group">
                <div className="maintenance-confirm">
                  <p>{t("TemplatesSheet.deleteTemplate")}{view.template.name}{t("TemplatesSheet.recordedExpensesWillStayInTheLog")}</p>
                  <div className="maintenance-actions">
                    <button
                      type="button"
                      className="maintenance-action"
                      disabled={isBusy}
                      onClick={() => setConfirmDelete(false)}
                    >
                      {t("TemplatesSheet.cancel")}
                    </button>
                    <button
                      type="button"
                      className="maintenance-action danger"
                      disabled={isBusy}
                      onClick={() => void handleDelete()}
                    >
                      {deleteMutation.isPending ? t("TemplatesSheet.deleting") : t("TemplatesSheet.delete")}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="destructive-cell"
                disabled={isBusy}
                onClick={() => setConfirmDelete(true)}
              >
                {t("TemplatesSheet.deleteTemplate2")}
              </button>
            )
          ) : null}
        </form>
      )}
    </Sheet>
  );
}
