import { useRef, useState, type MouseEvent } from "react";
import type { ExpenseCategory, ExpenseTemplate } from "@shared/types";
import { flushSync } from "react-dom";
import { getErrorMessage } from "../../../lib/api.ts";
import { generateIdempotencyKey } from "../../../lib/draft.ts";
import { t } from "../../../lib/i18n.ts";
import { formatKopecks, formatLiters } from "../../../lib/money.ts";
import { useCreateTemplateMutation, useDeleteTemplateMutation, useUpdateTemplateMutation } from "../../../lib/queries.ts";
import { draftFromTemplateRecord, validateTemplateDraft, type TemplateDraft } from "../../../lib/templates.ts";

export interface ExpenseTemplateValues {
  category: ExpenseCategory;
  amountInput: string;
  litersInput: string;
  comment: string;
  fuelPriceInput?: string;
}

const previewClass = "block text-secondary text-caption tabular-nums font-[number:var(--fw-medium)]";

const standards: readonly (ExpenseTemplateValues & { name: string; amount: number; liters?: number })[] = [
  { category: "wash", name: t("MobileExpenseTemplates.carWash"), amount: 95_000, amountInput: "950", litersInput: "", comment: "" },
  { category: "parking", name: t("MobileExpenseTemplates.parking"), amount: 20_000, amountInput: "200", litersInput: "", comment: "" },
  { category: "fuel", name: t("MobileExpenseTemplates.95Octane"), amount: 262_000, liters: 40, amountInput: "2620", litersInput: "40", fuelPriceInput: "65,50", comment: "" },
];

type Editor = { template: ExpenseTemplate; key?: never } | { template?: never; key: string };

export function MobileExpenseTemplates({ currency, items, fuelOnly, error, loading, retry, categoryLabel, validate, onValidateMouseDown, values, apply, onDeleted }: {
  currency: string;
  items: readonly ExpenseTemplate[];
  fuelOnly: boolean;
  error: boolean;
  loading: boolean;
  retry: () => void;
  categoryLabel: string;
  validate: () => boolean;
  onValidateMouseDown: (event: MouseEvent<HTMLButtonElement>) => void;
  values: ExpenseTemplateValues;
  apply: (values: ExpenseTemplateValues, template?: ExpenseTemplate) => void;
  onDeleted: (id: number) => void;
}) {
  const create = useCreateTemplateMutation();
  const update = useUpdateTemplateMutation();
  const remove = useDeleteTemplateMutation();
  const [editor, setEditor] = useState<Editor>();
  const [name, setName] = useState("");
  const [refresh, setRefresh] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [invalidName, setInvalidName] = useState(false);
  const [status, setStatus] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const submitting = useRef(false);
  const busy = create.isPending || update.isPending || remove.isPending;
  const keepAmount = values.amountInput.trim() !== "";
  const saved = fuelOnly ? items.filter(item => item.category === "fuel") : items;
  const presets = fuelOnly ? standards.filter(item => item.category === "fuel") : standards;

  function categoryFirst<T extends { category: ExpenseCategory }>(templates: readonly T[]) {
    return templates.toSorted((a, b) => Number(b.category === values.category) - Number(a.category === values.category));
  }

  function preview(amount: number | null, liters?: number | null) {
    return <>
      {liters != null && <span className={previewClass}>{formatLiters(liters)}</span>}
      {!keepAmount && amount != null && <span className={previewClass}>{formatKopecks(amount, { currency })}</span>}
      {(keepAmount || amount == null) && liters == null && <span className={previewClass}>{t("MobileExpenseTemplates.category")}</span>}
    </>;
  }

  function begin(event: MouseEvent<HTMLButtonElement>, template?: ExpenseTemplate) {
    if (busy || submitting.current || (!template && !validate())) return;
    if (editor && editor.template?.id === template?.id) {
      nameInput.current?.focus();
      return;
    }
    opener.current = event.currentTarget;
    flushSync(() => {
      setEditor(template ? { template } : { key: generateIdempotencyKey() });
      setName(template?.name ?? categoryLabel);
      setRefresh(false);
      setConfirmDelete(false);
      setFeedback("");
      setInvalidName(false);
      setStatus("");
    });
    nameInput.current?.focus({ preventScroll: true });
    nameInput.current?.select();
    nameInput.current?.scrollIntoView({ block: "nearest" });
  }

  function end(message = "", deleted = false) {
    setEditor(undefined);
    (deleted ? newButton.current : opener.current)?.focus({ preventScroll: true });
    setStatus(message);
  }

  async function save() {
    if (!editor || busy || submitting.current || confirmDelete) return;
    const previous = editor.template ? draftFromTemplateRecord(editor.template) : undefined;
    const fromExpense = !previous || refresh;
    let input: TemplateDraft = { ...values, name };
    if (previous) input = fromExpense ? { ...previous, ...input } : { ...previous, name };
    const result = validateTemplateDraft(input);
    if (!result.ok && result.field === "name") {
      setInvalidName(true);
      setFeedback(result.error);
      nameInput.current?.focus();
      return;
    }
    if (fromExpense && !validate()) return;
    if (!result.ok) {
      setFeedback(result.error);
      return;
    }
    submitting.current = true;
    setFeedback("");
    try {
      if (editor.template) {
        const { amountKopecks, liters, category, comment, name: title } = result.updatePayload;
        await update.mutateAsync({ id: editor.template.id, body: fromExpense
          ? { name: title, amountKopecks, liters, category, comment }
          : { name: title } });
      } else {
        await create.mutateAsync({ body: result.payload, idempotencyKey: editor.key });
      }
      end(t("MobileExpenseTemplates.templateSaved"));
    } catch (err) {
      setFeedback(getErrorMessage(err));
    } finally {
      submitting.current = false;
    }
  }

  async function deleteTemplate() {
    if (!editor?.template || busy || submitting.current) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      setFeedback(t("MobileExpenseTemplates.deleteThisTemplate"));
      return;
    }
    submitting.current = true;
    try {
      await remove.mutateAsync(editor.template.id);
      onDeleted(editor.template.id);
      end(t("MobileExpenseTemplates.templateDeleted"), true);
    } catch (err) {
      setFeedback(getErrorMessage(err));
    } finally {
      submitting.current = false;
    }
  }

  return <>
    {keepAmount && <p className="record-template-feedback text-secondary text-caption">{t("MobileExpenseTemplates.yourEnteredAmountWillStayTheSame")}</p>}
    {saved.length ? <section className="record-template-collection grid gap-1.5" aria-labelledby="rec-my-templates">
      <h3 className="field-label" id="rec-my-templates">{t("MobileExpenseTemplates.myTemplates")}</h3>
      <div className="record-template-list grid gap-1.5">{categoryFirst(saved).map((template) => (
        <div className="record-template-item grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1" key={template.id}>
          <button type="button" className="record-template-use min-w-0 min-h-tap whitespace-normal wrap-anywhere" disabled={busy}
            onClick={() => apply(draftFromTemplateRecord(template), template)}>
            {template.name}{preview(template.amountKopecks, template.liters)}
          </button>
          {template.canManage !== false && <button type="button" className="record-template-link" disabled={busy}
            aria-label={`${t("MobileExpenseTemplates.editTemplate")}: ${template.name}`}
            onClick={(event) => begin(event, template)}>{t("MobileExpenseTemplates.edit")}</button>}
        </div>
      ))}</div>
    </section> : null}
    <div className="record-templates grid grid-cols-[repeat(auto-fit,minmax(min(100%,6rem),1fr))] gap-1.5" role="group" aria-label={t("MobileExpenseTemplates.standardTemplates")}>
      {categoryFirst(presets).map((template) => (
        <button className="record-template-use min-w-0 min-h-tap whitespace-normal wrap-anywhere" type="button" key={template.category} disabled={busy}
          onClick={() => apply(currency === "RUB" ? template : { ...template, amountInput: "", fuelPriceInput: undefined })}>
          {template.name}{preview(currency === "RUB" ? template.amount : null, template.liters)}
        </button>
      ))}
    </div>
    <button type="button" id="rec-template-new" className="record-template-link" ref={newButton} disabled={busy}
      onMouseDown={onValidateMouseDown} onClick={(event) => begin(event)}>{t("MobileExpenseTemplates.saveAsTemplate")}</button>
    {editor && (
      <div className="record-template-editor grid gap-1.5 p-2 rounded-(--radius-sm) bg-(--surface-2)">
        <div className="field"><label htmlFor="rec-template-name">{t("MobileExpenseTemplates.templateName")}</label>
          <input className="input" id="rec-template-name" ref={nameInput} maxLength={60} value={name}
            placeholder={t("MobileExpenseTemplates.forExampleWinterCarWash")}
            aria-invalid={invalidName || undefined} disabled={busy}
            onChange={(event) => { setName(event.target.value); setInvalidName(false); if (!confirmDelete) setFeedback(""); }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void save();
            }} />
        </div>
        {editor.template && <label className="record-template-refresh flex items-center min-h-tap gap-2 text-content text-caption"><input className="size-4.5 accent-(--accent)" type="checkbox" checked={refresh}
          disabled={busy || confirmDelete} onChange={(event) => setRefresh(event.target.checked)} />
          {t("MobileExpenseTemplates.useTheCurrentExpenseDetails")}</label>}
        <p className="record-template-feedback text-secondary text-caption" role="status">{feedback}</p>
        <div className="record-template-actions flex flex-wrap gap-1">
          <button type="button" className="record-template-link" hidden={confirmDelete} disabled={busy}
            onMouseDown={!editor.template || refresh ? onValidateMouseDown : undefined} onClick={() => void save()}>{t("MobileExpenseTemplates.save")}</button>
          <button type="button" className="record-template-link" disabled={busy} onClick={() => {
            if (confirmDelete) { setConfirmDelete(false); setFeedback(""); }
            else end();
          }}>{t("MobileExpenseTemplates.cancel")}</button>
          {editor.template && <button type="button" className="record-template-link" data-template-delete disabled={busy}
            onClick={() => void deleteTemplate()}>{confirmDelete ? t("MobileExpenseTemplates.yesDelete") : t("MobileExpenseTemplates.delete")}</button>}
        </div>
      </div>
    )}
    {error && <p className="record-template-feedback text-secondary text-caption">{t("TemplatesSheet.couldNotLoadTemplates")}{" "}
      <button type="button" className="record-template-link" onClick={retry}>{t("ExpenseSheet.retry")}</button>
    </p>}
    <p className="record-template-feedback text-secondary text-caption" role="status">{loading ? t("MobileExpenseTemplates.loadingTemplates") : status}</p>
  </>;
}
