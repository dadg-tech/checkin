import { useEffect, useState } from "react";
import { getCategoryMeta } from "../lib/categories.ts";
import { expenseAmountKopecks } from "../lib/draft.ts";
import { restoreFields, type StoredExpenseDraft } from "../lib/expense-drafts.ts";
import { formatKopecks } from "../lib/money.ts";
import { ChevronRightIcon, Icon } from "./Icons.tsx";

function ageLabel(updatedAt: number) {
  const minutes = Math.floor((Date.now() - updatedAt) / 60_000);
  if (minutes < 1) return "только что";
  const ending = minutes % 10;
  const word = minutes >= 11 && minutes <= 14 ? "минут"
    : ending === 1 ? "минуту" : ending >= 2 && ending <= 4 ? "минуты" : "минут";
  return `${minutes} ${word} назад`;
}

interface Props {
  offers: StoredExpenseDraft[];
  cachedKey?: string;
  dirty: boolean;
  onResume: (entry: StoredExpenseDraft) => void;
  onDelete: (entry: StoredExpenseDraft) => void;
}

export function ExpenseDraftOffer({ offers, cachedKey, dirty, onResume, onDelete }: Props) {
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
  const category = fields.category === "fuel" ? "Заправка" : getCategoryMeta(fields.category).label;
  const checkJournal = entry.status === "check" && cachedKey !== idempotencyKey;
  const replacing = dirty && confirm === idempotencyKey;

  return (
    <section className="expense-draft-offer" aria-label="Незавершённый расход">
      <div className="expense-draft-summary">
        <Icon name="history" size={20} />
        <div aria-live="polite">
          <strong>Незавершённый расход</strong>
          <div className="tnum">
            {[category, amount !== null && formatKopecks(amount), ageLabel(entry.updatedAt)].filter(Boolean).join(" · ")}
          </div>
        </div>
        {offers.length > 1 && (
          <button type="button" aria-label={`Следующий черновик, сейчас ${index + 1} из ${offers.length}`}
            onClick={() => {
              setSelected(offers[(index + 1) % offers.length]?.idempotencyKey);
              setConfirm(undefined);
            }}>
            {index + 1}/{offers.length} <ChevronRightIcon />
          </button>
        )}
      </div>
      {replacing ? (
        <>
          <p role="status">Заменить текущий ввод? Данные новой покупки будут удалены.</p>
          <div className="draft-resume">
            <button type="button" onClick={() => onResume(entry)}>Заменить</button>
            <button type="button" onClick={() => setConfirm(undefined)}>Назад</button>
          </div>
        </>
      ) : (
        <>
          {entry.status !== "editing" && (
            <p>{checkJournal
              ? "Проверьте журнал. Ответ не получен, а текст заметки и позиции чека на устройстве не хранятся."
              : "Нет ответа от сервера. Можно повторить отправку без дубля."}</p>
          )}
          <div className="draft-resume">
            {!checkJournal && <button type="button"
              onClick={() => dirty ? setConfirm(idempotencyKey) : onResume(entry)}>Продолжить</button>}
            <button type="button" onClick={() => onDelete(entry)}>Удалить</button>
          </div>
        </>
      )}
    </section>
  );
}
