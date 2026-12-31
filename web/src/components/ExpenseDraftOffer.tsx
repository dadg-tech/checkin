import { language, t } from "../lib/i18n.ts";
import { useEffect, useRef, useState, type RefObject } from "react";
import { getCategoryMeta } from "../lib/categories.ts";
import { expenseAmountKopecks } from "../lib/draft.ts";
import { restoreFields, type StoredExpenseDraft } from "../lib/expense-drafts.ts";
import { formatKopecks } from "../lib/money.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { AlertDialog } from "../ui/AlertDialog.tsx";
import { Icon } from "../ui/Icon.tsx";

function ageLabel(updatedAt: number) {
  const minutes = Math.floor((Date.now() - updatedAt) / 60_000);
  if (minutes < 1) return t("ExpenseDraftOffer.justNow");
  const ending = language === "en" ? minutes : minutes % 10;
  const word = minutes >= 11 && minutes <= 14 ? t("ExpenseDraftOffer.minutes")
    : ending === 1 ? t("ExpenseDraftOffer.minute") : ending >= 2 && ending <= 4 ? t("ExpenseDraftOffer.minutes2") : t("ExpenseDraftOffer.minutes");
  return t("ExpenseDraftOffer.minutesWordAgo", { minutes: minutes, word: word });
}

interface Props {
  amountInputRef: RefObject<HTMLInputElement | null>;
  offers: StoredExpenseDraft[];
  cachedKey?: string;
  dirty: boolean;
  onResume: (entry: StoredExpenseDraft) => void;
  onDelete: (entry: StoredExpenseDraft) => void;
}

export function DeleteDraftButton({ amountInputRef, onDelete, sessionOnly }: {
  amountInputRef: Props["amountInputRef"];
  onDelete: () => void;
  sessionOnly?: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  function cancel() {
    setConfirm(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  useEffect(() => {
    if (confirm) return syncTelegramBackButton(true, cancel, 2);
  }, [confirm]);
  return <>
    <button ref={trigger} type="button" aria-label={sessionOnly ? t("ExpenseSheet.deleteDraft") : undefined} onClick={() => setConfirm(true)}>
      {sessionOnly ? <Icon name="trash" size={18} /> : t("ExpenseDraftOffer.remove")}
    </button>
    {confirm && <AlertDialog title={sessionOnly ? t("ExpenseDraftOffer.confirmDelete") : t("PendingDrafts.confirmDismiss")}
      cancelLabel={t("ExpenseSheet.cancel")} confirmLabel={t("ExpenseDraftOffer.remove")}
      onCancel={cancel} onConfirm={() => {
        setConfirm(false);
        onDelete();
        requestAnimationFrame(() => amountInputRef.current?.focus());
      }} />}
  </>;
}

export function ExpenseDraftOffer({ offers, cachedKey, dirty, onResume, onDelete, amountInputRef }: Props) {
  const [selected, setSelected] = useState<string>();
  const [confirm, setConfirm] = useState<string>();
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick(value => value + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const index = Math.max(0, offers.findIndex(entry => entry.idempotencyKey === selected));
  const entry = offers[index];
  if (!entry) return null;
  const { fields, idempotencyKey } = entry;
  const amount = expenseAmountKopecks(restoreFields(entry));
  const category = fields.category === "fuel" ? t("ExpenseDraftOffer.fuel") : getCategoryMeta(fields.category).label;
  const checkJournal = entry.status === "check" && cachedKey !== idempotencyKey;
  const replacing = dirty && confirm === idempotencyKey;

  return (
    <section className="expense-draft-offer" aria-label={t("ExpenseDraftOffer.unfinishedExpense")}>
      <div className="expense-draft-summary flex items-center gap-2">
        <Icon name="history" size={20} />
        <div aria-live="polite">
          <strong>{t("ExpenseDraftOffer.unfinishedExpense")}</strong>
          <div className="tnum">
            {[category, amount !== null && formatKopecks(amount), ageLabel(entry.updatedAt)].filter(Boolean).join(" · ")}
          </div>
        </div>
        {offers.length > 1 && (
          <button type="button" aria-label={t("ExpenseDraftOffer.nextDraftCurrentlyValueOfLength", { value: index + 1, length: offers.length })}
            onClick={() => {
              setSelected(offers[(index + 1) % offers.length]?.idempotencyKey);
              setConfirm(undefined);
            }}>
            {index + 1}/{offers.length} <Icon name="next" size={12} weight="bold" />
          </button>
        )}
      </div>
      {replacing ? (
        <>
          <p role="status">{t("ExpenseDraftOffer.replaceYourCurrentInputTheNewPurchaseDetails")}</p>
          <div className="draft-resume">
            <button type="button" onClick={() => onResume(entry)}>{t("ExpenseDraftOffer.replace")}</button>
            <button type="button" onClick={() => setConfirm(undefined)}>{t("ExpenseDraftOffer.back")}</button>
          </div>
        </>
      ) : (
        <>
          {entry.status !== "editing" && (
            <p>{checkJournal
              ? t("ExpenseDraftOffer.checkYourLogNoResponseReceivedNoteText")
              : t("ExpenseDraftOffer.noServerResponseYouCanRetryWithoutCreating")}</p>
          )}
          <div className="draft-resume">
            {!checkJournal && <button type="button"
              onClick={() => dirty ? setConfirm(idempotencyKey) : onResume(entry)}>{t("ExpenseDraftOffer.continue")}</button>}
            <DeleteDraftButton key={`${idempotencyKey}:${entry.updatedAt}`} amountInputRef={amountInputRef} onDelete={() => onDelete(entry)} />
          </div>
        </>
      )}
    </section>
  );
}
