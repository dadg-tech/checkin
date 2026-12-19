import { useState } from "react";
import type { BankEntry, ExpenseCategory } from "@shared/types";
import type { BankChoice, ReviewRow } from "../lib/bank-review.ts";
import { CATEGORIES, getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu } from "../lib/date.ts";
import { formatKopecks } from "../lib/money.ts";

const primaryGroups = [
  ["new", "Новые расходы"],
  ["matched", "Похожи на записи в журнале"],
  ["review", "Нужно проверить"],
  ["changed", "Расхождения с выпиской"],
] as const;

const secondaryGroups = [
  ["duplicate", "Уже учтены"],
  ["refund", "Возвраты"],
  ["other", "Остальные покупки"],
] as const;

type Change = (rows: ReviewRow[], patch: Partial<BankChoice>) => void;

function Purchase({ value, change }: { value: ReviewRow; change: Change }) {
  const { candidate, merchant, selected, category, link, remember } = value;
  const { row, existing, state, reason } = candidate;
  const locked = state === "duplicate" || state === "changed" || state === "refund";
  const update = (patch: Partial<BankChoice>) => change([value], patch);
  return (
    <div className="bank-purchase">
      <label className="bank-line">
        {!locked && <input type="checkbox" checked={selected} aria-label={candidate.merchant}
          onChange={(e) => update({ selected: e.target.checked })} />}
        <span>
          <strong>{merchant || candidate.merchant}</strong>
          <small>{formatDateRu(row.date)} {row.time?.slice(0, 5)}{category && " · " + getCategoryMeta(category).label}</small>
        </span>
        <strong className="tnum">{formatKopecks(row.amountKopecks)}</strong>
      </label>
      {reason && state !== "duplicate" && <small>{reason}</small>}
      {existing && state === "changed" && (
        <small>В журнале · {formatDateRu(existing.date, 0)} · {formatKopecks(existing.amountKopecks)}</small>
      )}
      {existing && state !== "changed" && (
        <div className="bank-match">
          <small>В журнале · {formatDateRu(existing.date)} · {getCategoryMeta(existing.category).label} {existing.comment}</small>
          <select aria-label="Действие при совпадении" value={link ? "link" : "add"}
            onChange={(e) => update({ link: e.target.value === "link", selected: true, remember: false })}>
            <option value="link">Связать с записью</option>
            <option value="add">Создать отдельный расход</option>
          </select>
        </div>
      )}
      {selected && !link && (
        <>
          <select aria-label={'Категория · ' + candidate.merchant} value={category ?? ""}
            onChange={(e) => update({ category: e.target.value as ExpenseCategory })}>
            <option value="" disabled>Выберите категорию</option>
            {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
          <details className="bank-edit">
            <summary>Продавец и правило</summary>
            <input aria-label="Продавец" value={merchant} maxLength={120}
              onChange={(e) => update({ merchant: e.target.value, remember: false })} />
            {merchant === candidate.merchant && merchant !== "Без названия" &&
              <label className="bank-remember">
                <input type="checkbox" checked={remember} onChange={(e) => update({ remember: e.target.checked })} />
                Запомнить категорию для этого продавца
              </label>}
          </details>
        </>
      )}
    </div>
  );
}

function PurchaseGroup({ title, rows, change }: { title: string; rows: ReviewRow[]; change: Change }) {
  const [limit, setLimit] = useState(30);
  const state = rows[0]!.candidate.state;
  const [open, setOpen] = useState(true);
  const listed = rows.slice(0, limit);
  return (
    <details className="bank-card" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{title} · {rows.length}</summary>
      {open && <>
        {state === "new" && rows.length > 1 && (
          <div className="bank-chips">
            {CATEGORIES.map(({ id, label }) => {
              const group = rows.filter((r) => r.candidate.category === id);
              const all = group.every((r) => r.selected);
              return group.length > 0 && <button type="button" key={id} aria-pressed={all}
                onClick={() => change(group, { selected: !all })}>{label} · {group.length}</button>;
            })}
          </div>
        )}
        {state === "refund" && <small>Возвраты показаны для сверки. Суммы расходов остаются прежними.</small>}
        {listed.map((row) => <Purchase key={row.index} value={row} change={change} />)}
        {limit < rows.length && <button className="sheet-nav-btn" onClick={() => setLimit(limit + 30)}>
          Показать ещё
        </button>}
      </>}
    </details>
  );
}

export function BankReviewList({ rows, remaining, change }: {
  rows: ReviewRow[]; remaining: BankEntry[]; change: Change;
}) {
  const [limit, setLimit] = useState(30);
  function renderGroup([state, title]: readonly [ReviewRow["candidate"]["state"], string]) {
    const group = rows.filter((row) => row.candidate.state === state);
    return group.length > 0 && <PurchaseGroup key={state} title={title} rows={group} change={change} />;
  }
  const more = secondaryGroups.map(renderGroup);
  return <>
    {primaryGroups.map(renderGroup)}
    {(more.some(Boolean) || remaining.length > 0) && (
      <details className="bank-card bank-all">
        <summary>Все операции</summary>
        {more}
        {remaining.length > 0 && (
          <details className="bank-card">
            <summary>Без совпадения в выписке · {remaining.length}</summary>
            <small>Возможно, вы платили наличными или с другой карты. Эти записи останутся в журнале.</small>
            {remaining.slice(0, limit).map((entry) => (
              <div className="bank-line" key={entry.expenseId}>
                <span>{entry.comment || getCategoryMeta(entry.category).label}<small>{formatDateRu(entry.date)}</small></span>
                <strong className="tnum">{formatKopecks(entry.amountKopecks)}</strong>
              </div>
            ))}
            {limit < remaining.length && <button className="sheet-nav-btn" onClick={() => setLimit(limit + 30)}>Показать ещё</button>}
          </details>
        )}
      </details>
    )}
  </>;
}
