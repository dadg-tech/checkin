import { useId, useRef, useState } from "react";
import type { Expense, RetrofitItem, RetrofitProject, RetrofitProjectInput } from "@shared/types";
import { ApiError, getErrorMessage, isConnectionError } from "../../lib/api.ts";
import { getCategoryMeta } from "../../lib/categories.ts";
import { currentMonthIso, formatDateRu } from "../../lib/date.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatWrappableKopecks as money, kopecksToInputString, parseRublesToKopecks } from "../../lib/money.ts";
import { useExpensesQuery } from "../../lib/queries.ts";
import { retrofitStatuses, retrofitTotals } from "../../lib/retrofits.ts";
import { Icon } from "../Icons.tsx";
import { MonthPicker } from "../MonthPicker.tsx";

export function ExpenseInfo({ expense }: { expense: Expense }) {
  const category = getCategoryMeta(expense.category).label;
  return <>
    <span>{expense.comment || category}
      <small>{formatDateRu(expense.date, 0)}{expense.comment && " · " + category}</small>
    </span>
    <strong>{Number.isSafeInteger(expense.amountKopecks) ? money(expense.amountKopecks) : "Сумма слишком велика"}</strong>
  </>;
}

function ExpensePicker({ selected, taken, onChange }: {
  selected: Expense[];
  taken: Set<number>;
  onChange: (expenses: Expense[]) => void;
}) {
  const { canChangeRecord } = useGarageAccess();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(currentMonthIso);
  const query = useExpensesQuery(month, open);
  const selectedIds = new Set(selected.map(e => e.id));
  const options = query.data?.items.filter(e => !taken.has(e.id) && canChangeRecord(e.createdBy)) ?? [];
  const visible = new Set(open ? options.map(e => e.id) : []);
  const otherSelected = selected.filter(e => !visible.has(e.id));
  function row(e: Expense) {
    const checked = selectedIds.has(e.id);
    return <label className="retrofit-line" key={e.id}>
      <input type="checkbox" checked={checked} disabled={!canChangeRecord(e.createdBy) || (!checked && selected.length >= 100)}
        onChange={() => onChange(checked ? selected.filter(item => item.id !== e.id) : [...selected, e])} />
      <ExpenseInfo expense={e} />
    </label>;
  }
  return <section className="own-stack" aria-label="Расходы из журнала">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? "Свернуть журнал" : "Выбрать расходы из журнала"}
    </button>
    {open && <>
      <MonthPicker month={month} onChange={setMonth} maxMonth={currentMonthIso()} />
      <p className="own-note">Выберите уже записанные платежи. Каждый расход можно включить в один проект.</p>
      {query.isError ? <p role="alert" className="own-error">{getErrorMessage(query.error)}{" "}
        <button type="button" onClick={() => void query.refetch()}>Повторить</button>
      </p> : query.isPending ? <p role="status">Загружаем расходы…</p> : !options.length
        ? <p className="own-note">В этом месяце нет доступных расходов. Выберите другой месяц или добавьте расход в гараже.</p>
        : <div className="retrofit-options">{options.map(row)}</div>}
      {selected.length >= 100 && <p role="status">Выбрано 100 расходов. Чтобы добавить другой, снимите одну отметку.</p>}
    </>}
    {!!otherSelected.length && <div>
      {open && <strong>Также выбрано</strong>}
      {otherSelected.map(row)}
    </div>}
  </section>;
}

function MoneyField({ label, value, onChange }: {
  label: string;
  value: string;
  onChange: (text: string) => void;
}) {
  const error = useId();
  const invalid = !!value.trim() && parseRublesToKopecks(value) === null;
  const message = "Укажите от 0,01 до 100 000 000 ₽ с точностью до копеек.";
  return <div>
    <label>{label}
      <input inputMode="decimal" value={value} placeholder="Без суммы" autoComplete="off"
        aria-invalid={invalid} aria-describedby={invalid ? error : undefined} onChange={e => {
          const text = e.target.value;
          e.target.setCustomValidity(text.trim() && parseRublesToKopecks(text) === null ? message : "");
          onChange(text);
        }} />
    </label>
    {invalid && <span className="own-error" id={error}>{message}</span>}
  </div>;
}

type Line = Omit<RetrofitItem, "plannedKopecks"> & { key: number; price: string };

type Props = {
  initial?: RetrofitProject;
  projects: RetrofitProject[];
  busy: boolean;
  error: unknown;
  onSave: (body: RetrofitProjectInput, key: string) => void;
  onCancel: () => void;
};

export function RetrofitEditor({ initial, projects, busy, error, onSave, onCancel }: Props) {
  const [requestKey] = useState(generateIdempotencyKey);
  const [title, setTitle] = useState(initial?.title ?? "");
  const [status, setStatus] = useState(initial?.status ?? "planned");
  const [budget, setBudget] = useState(initial?.budgetKopecks ? kopecksToInputString(initial.budgetKopecks) : "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [lines, setLines] = useState<Line[]>(() => initial?.items.map(({ plannedKopecks, ...item }, key) => ({
    ...item, key, price: plannedKopecks ? kopecksToInputString(plannedKopecks) : "",
  })) ?? []);
  const nextKey = useRef(lines.length);
  const [expenses, setExpenses] = useState(initial?.expenses ?? []);
  const taken = new Set(projects.filter(p => p.id !== initial?.id).flatMap(p => p.expenses.map(e => e.id)));
  const items = lines.map(({ kind, title, sku, done, price }) => ({
    kind, title: title.trim(), sku: sku.trim(), done, plannedKopecks: parseRublesToKopecks(price),
  }));
  const budgetKopecks = parseRublesToKopecks(budget);
  const totals = retrofitTotals(items, expenses, budgetKopecks);
  const retry = !initial && (isConnectionError(error) || (error instanceof ApiError && error.status >= 500));
  const missing = error instanceof ApiError && error.status === 404;
  const stale = error instanceof ApiError && (error.code === "retrofit_conflict" ||
    (missing && initial && !projects.some(p => p.id === initial.id)));

  function addLine(kind: RetrofitItem["kind"]) {
    setLines([...lines, { key: nextKey.current++, kind, title: "", sku: "", price: "", done: false }]);
  }

  return <form className="own-stack" onSubmit={event => {
    event.preventDefault();
    if (busy || stale) return;
    onSave({ title: title.trim(), status, notes: notes.trim(), budgetKopecks, items, expenseIds: expenses.map(e => e.id) }, requestKey);
  }}>
    <fieldset className="own-stack" disabled={busy || retry || stale}>
      <label>Название проекта
        <input required pattern=".*\S.*" maxLength={120} value={title} onChange={e => setTitle(e.target.value)}
          placeholder="Камера заднего вида" />
      </label>
      <div className="retrofit-pair">
        <label>Статус
          <select value={status} onChange={e => setStatus(e.target.value as RetrofitProject["status"])}>
            {Object.entries(retrofitStatuses).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <MoneyField label="Бюджет, ₽" value={budget} onChange={setBudget} />
      </div>
      <label>Заметки
        <textarea rows={2} maxLength={2000} placeholder="Совместимость, поставщик, сроки" value={notes} onChange={e => setNotes(e.target.value)} />
      </label>
      <h3>Детали и работы</h3>
      {lines.map((line, index) => {
        const part = line.kind === "part";
        const update = (patch: Partial<Line>) => setLines(lines.map(item => item === line ? { ...item, ...patch } : item));
        return <fieldset key={line.key} className="retrofit-item own-stack" aria-label={part ? "Деталь" : "Работа"}>
          <div className="retrofit-name">
            <label>{part ? "Деталь" : "Работа"}
              <input required pattern=".*\S.*" maxLength={120} autoFocus={line.key >= (initial?.items.length ?? 0)}
                placeholder={part ? "Камера" : "Монтаж"} value={line.title} onChange={e => update({ title: e.target.value })} />
            </label>
            <button type="button" aria-label={"Убрать " + (line.title || "позицию " + (index + 1))}
              onClick={() => setLines(lines.filter(item => item !== line))}><Icon name="close" /></button>
          </div>
          <div className="retrofit-pair">
            {part && <label>Артикул
              <input maxLength={80} value={line.sku} placeholder="Без артикула" onChange={e => update({ sku: e.target.value })} />
            </label>}
            <MoneyField label="По плану, ₽" value={line.price} onChange={price => update({ price })} />
          </div>
          <label><input type="checkbox" checked={line.done} onChange={e => update({ done: e.target.checked })} />Готово</label>
        </fieldset>;
      })}
      {lines.length < 50 ? <div className="retrofit-add">
        <button type="button" onClick={() => addLine("part")}>Добавить деталь</button>
        <button type="button" onClick={() => addLine("work")}>Добавить работу</button>
      </div> : <p role="status">В проекте уже 50 позиций.</p>}
      <ExpensePicker taken={taken} selected={expenses} onChange={setExpenses} />
    </fieldset>
    {(!!lines.length || !!expenses.length) && <div className="own-card tnum" aria-live="polite">
      {!!lines.length && <div className="own-row">По плану <strong>{totals.unpriced === items.length ? "Цена не указана" : money(totals.planned)}</strong></div>}
      {totals.unpriced > 0 && <p className="own-note">Без цены — {totals.unpriced}</p>}
      <div className="own-row">Потрачено <strong>{totals.spent === null ? "Сумма слишком велика" : money(totals.spent)}</strong></div>
      {totals.remaining !== null && totals.remaining < 0 && <p className="own-error">Перерасход {money(-totals.remaining)}</p>}
    </div>}
    {!!error && <p role="alert" className="own-error">
      {missing && !stale ? "Проверьте выбранные расходы. Снимите отметку с удалённой записи и сохраните проект ещё раз." : getErrorMessage(error)}
      {retry && " Повторите сохранение с теми же данными."}
    </p>}
    <div className="own-actions retrofit-save">
      {!stale && <button className="own-primary" type="submit" disabled={busy}>
        {busy ? "Сохраняем…" : retry ? "Повторить сохранение" : "Сохранить проект"}
      </button>}
      <button type="button" disabled={busy} onClick={onCancel}>{stale ? "К проектам" : "Отмена"}</button>
    </div>
  </form>;
}
