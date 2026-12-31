import { useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import type { ExpenseTemplate } from "@shared/types";
import { getErrorMessage } from "../../../lib/api.ts";
import { generateIdempotencyKey, type ExpenseDraft } from "../../../lib/draft.ts";
import { t } from "../../../lib/i18n.ts";
import { useCreateTemplateMutation } from "../../../lib/queries.ts";
import { validateTemplateDraft } from "../../../lib/templates.ts";
import type { ExpenseTemplateValues } from "./MobileExpenseTemplates.tsx";

interface ExpenseTemplateCreationOptions {
  canUseTemplates: boolean;
  expenseBusy: boolean;
  draft: ExpenseDraft;
  amountInput: string;
  amountInputRef: RefObject<HTMLInputElement | null>;
  setDraft: Dispatch<SetStateAction<ExpenseDraft>>;
  setTemplateId: (id: number | null) => void;
  closeTemplatePanel: () => void;
  clearTemplateApplyErrors: () => void;
  onNotify?: (message: string) => void;
}

export function useExpenseTemplateCreation({
  canUseTemplates, expenseBusy, draft, amountInput, amountInputRef, setDraft,
  setTemplateId, closeTemplatePanel, clearTemplateApplyErrors, onNotify,
}: ExpenseTemplateCreationOptions) {
  const templateNote = useRef<string | undefined>(undefined);
  const [templateKey, setTemplateKey] = useState<string | null>(null);
  const [templateName, setTemplateName] = useState("");
  const [templateError, setTemplateError] = useState<string | null>(null);

  const createTemplateMutation = useCreateTemplateMutation();
  const pending = createTemplateMutation.isPending;

  function resetCreation() {
    setTemplateKey(null);
    setTemplateName("");
    setTemplateError(null);
  }

  function beginCreation(initialName: string) {
    setTemplateName(initialName);
    setTemplateError(null);
    setTemplateKey(generateIdempotencyKey());
  }

  function cancelCreation() {
    setTemplateKey(null);
    setTemplateError(null);
  }

  function changeName(name: string) {
    setTemplateName(name);
    setTemplateError(null);
  }

  async function handleSaveAsTemplate() {
    if (!canUseTemplates || !templateKey || expenseBusy || pending) {
      return;
    }
    const validation = validateTemplateDraft({
      name: templateName,
      category: draft.category,
      amountInput,
      litersInput: draft.litersInput,
      comment: draft.comment,
    });
    if (!validation.ok) {
      setTemplateError(validation.error);
      return;
    }
    setTemplateError(null);
    try {
      const created = await createTemplateMutation.mutateAsync({
        body: validation.payload,
        idempotencyKey: templateKey,
      });
      setTemplateKey(null);
      setTemplateName("");
      onNotify?.(`${t("ExpenseSheet.template")} «${created.name}» ${t("ExpenseSheet.saved")}`);
    } catch (err) {
      setTemplateError(getErrorMessage(err));
    }
  }

  function applyTemplate(next: ExpenseTemplateValues, template?: ExpenseTemplate) {
    if (!canUseTemplates) return;
    const canReplaceComment = !draft.comment || draft.comment === templateNote.current;
    const keepAmount = amountInput.trim() !== "";
    templateNote.current = canReplaceComment ? next.comment : undefined;
    setTemplateId(template?.id ?? null);
    flushSync(() => {
      closeTemplatePanel();
      setDraft((prev) => ({
        ...prev, category: next.category, amountInput: keepAmount ? amountInput : next.amountInput, litersInput: next.litersInput,
        comment: canReplaceComment ? next.comment : prev.comment,
        fuelPriceInput: keepAmount ? null : next.fuelPriceInput ?? null, gallons: undefined,
        exchange: keepAmount ? prev.exchange : undefined,
      }));
    });
    amountInputRef.current?.focus({ preventScroll: true });
    amountInputRef.current?.select();
    amountInputRef.current?.scrollIntoView({ block: "nearest" });
    clearTemplateApplyErrors();
  }


  return {
    templateNote, templateKey, templateName, templateError, pending, resetCreation, beginCreation,
    cancelCreation, changeName, handleSaveAsTemplate, applyTemplate,
  };
}
