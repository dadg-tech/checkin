import { useDeferredValue, useState } from "react";
import type { Warranty, WarrantyTarget } from "@shared/types";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { getErrorMessage } from "../lib/api.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { nextMaintenanceDate, warrantyEnd } from "../lib/maintenance-format.ts";
import { formatKopecks, formatOdometerKm } from "../lib/money.ts";
import {
  useDeleteWarrantyMutation, useSaveWarrantyMutation, useSearchQuery, useWarrantiesQuery,
} from "../lib/queries.ts";
import { AttachmentSection } from "./AttachmentSection.tsx";
import { DocumentIcon, PaperclipIcon } from "./Icons.tsx";
import "./Warranties.css";

type Source = {
  target: WarrantyTarget;
  title: string;
  date: string;
  km: number | null;
};

function sourceFor(w: Warranty): Source {
  return {
    target: "expenseId" in w ? { expenseId: w.expenseId } : { serviceLogId: w.serviceLogId },
    title: w.title, date: w.startDate, km: w.startKm,
  };
}

function sourceKey(target: WarrantyTarget) {
  return "expenseId" in target ? "expense-" + target.expenseId : "log-" + target.serviceLogId;
}

function WarrantyPicker({ onPick }: { onPick: (source: Source) => void }) {
  const [query, setQuery] = useState("");
  const results = useSearchQuery({ q: useDeferredValue(query.trim()) }, true);
  const choices = [
    ...(results.data?.serviceLogs ?? []).map((log) => ({
      target: { serviceLogId: log.id }, title: log.title, date: log.doneDate, km: log.odometerKm,
      kind: "Работа", amount: log.amountKopecks, count: log.attachmentCount,
    })),
    ...(results.data?.expenses ?? []).map((expense) => ({
      target: { expenseId: expense.id }, title: expense.comment || getCategoryMeta(expense.category).label,
      date: expense.date, km: expense.odometerKm, kind: "Расход", amount: expense.amountKopecks, count: expense.attachmentCount,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date));

  return (
    <div className="warranty-panel">
      <label>Выберите расход или работу
        <input type="search" placeholder="Найти по названию или заметке" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <div className="warranty-choices">
        {choices.map((entry) => (
          <button type="button" className="ios-row" key={sourceKey(entry.target)} onClick={() => onPick(entry)}>
            <span className="maintenance-row-text">
              <span className="maintenance-row-title">{entry.title}</span>
              <span className="maintenance-meta">
                {entry.kind} · {formatDateRu(entry.date, 0)}
                {entry.amount !== null && " · " + formatKopecks(entry.amount)}
                {entry.count > 0 && <> · <PaperclipIcon size={12} /> {entry.count}</>}
              </span>
            </span>
          </button>
        ))}
      </div>
      {!choices.length && <p className="maintenance-meta" role="status">
        {results.isError ? getErrorMessage(results.error) : results.isPending ? "Ищем…" : "Записей нет. Сначала добавьте расход или выполненную работу."}
      </p>}
    </div>
  );
}

function WarrantyEditor({ source, item, onClose }: {
  source: Source;
  item?: Warranty;
  onClose: (notice?: string) => void;
}) {
  const [id] = useState(() => item?.id ?? generateIdempotencyKey());
  const [title, setTitle] = useState(() => source.title.replace(/\s+/g, " ").slice(0, 120));
  const [date, setDate] = useState(source.date);
  const [months, setMonths] = useState(String(item?.months ?? ""));
  const [distance, setDistance] = useState(String(item?.distanceKm ?? ""));
  const [km, setKm] = useState(String(source.km ?? ""));
  const [confirm, setConfirm] = useState(false);
  const save = useSaveWarrantyMutation();
  const remove = useDeleteWarrantyMutation();
  const busy = save.isPending || remove.isPending;
  const end = Number(months) >= 1 && Number(months) <= 120 ? nextMaintenanceDate(date, Number(months)) : null;
  const valid = title.trim() && end && date <= todayIso() &&
    (!distance || (km !== "" && Number(distance) > 0 && Number(distance) <= 1000000));

  function submit() {
    if (!valid || busy) return;
    save.mutate({ id, body: {
      ...source.target, title: title.trim(), startDate: date, months: Number(months),
      distanceKm: distance ? Number(distance) : null, startKm: distance ? Number(km) : null,
    } }, { onSuccess: () => onClose("Гарантия сохранена") });
  }

  return (
    <div className="warranty-panel" role="group" aria-label="Условия гарантии" onKeyDown={(e) => {
      if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
        e.preventDefault();
        submit();
      }
    }}>
      <label>Запчасть или работа
        <input maxLength={120} placeholder="Например, АКБ" value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="warranty-fields">
        <label>Начало гарантии
          <input type="date" max={todayIso()} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>Срок, мес.
          <input inputMode="numeric" maxLength={3} placeholder="1–120" value={months} onChange={(e) => setMonths(e.target.value.replace(/\D/g, ""))} />
        </label>
      </div>
      <div className="warranty-fields">
        <label>Лимит, км
          <input inputMode="numeric" maxLength={7} placeholder="Без лимита" value={distance} onChange={(e) => setDistance(e.target.value.replace(/\D/g, ""))} />
        </label>
        {distance && <label>Пробег в начале, км
          <input inputMode="numeric" maxLength={7} placeholder="Обязательно" value={km} onChange={(e) => setKm(e.target.value.replace(/\D/g, ""))} />
        </label>}
      </div>
      <p className="maintenance-meta" aria-live="polite">
        {valid && end ? <>До {formatDateRu(end, 0)}{distance && " или " + formatOdometerKm(Number(km) + Number(distance))}. </> : null}
        {Number(distance) > 1000000 ? "Лимит до 1 000 000 км." : "Чеки этой записи будут доступны по гарантии."}
      </p>
      {(save.isError || remove.isError) && <div role="alert" className="sheet-error-box">{getErrorMessage(save.error ?? remove.error)}</div>}
      {confirm && <p className="maintenance-meta">Удалить гарантию? Чеки останутся в записи.</p>}
      <div className="maintenance-actions">
        {confirm ? (
          <button className="maintenance-action danger" type="button" disabled={busy}
            onClick={() => remove.mutate(id, { onSuccess: () => onClose("Гарантия удалена") })}>Да, удалить</button>
        ) : (
          <button className="maintenance-action primary" type="button" disabled={busy || !valid} onClick={submit}>Сохранить гарантию</button>
        )}
        <button className="maintenance-action" type="button" disabled={busy} onClick={() => confirm ? setConfirm(false) : onClose()}>Отмена</button>
        {item && !confirm && <button className="maintenance-action danger" type="button" disabled={busy} onClick={() => setConfirm(true)}>Удалить гарантию</button>}
      </div>
    </div>
  );
}

export function Warranties({ source, onNotify, reminders }: {
  source?: Source;
  onNotify?: (notice: string) => void;
  reminders?: boolean;
}) {
  const { manageCar } = useGarageAccess();
  const query = useWarrantiesQuery();
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState<Source | "pick" | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const entries = (query.data?.items ?? []).filter((item) => !source || sourceKey(item) === sourceKey(source.target));
  const visible = entries.filter((item) => item.title.toLowerCase().includes(filter.trim().toLowerCase()))
    .sort((a, b) => Number(a.expired) - Number(b.expired) || (a.estimatedDate ?? a.endDate).localeCompare(b.estimatedDate ?? b.endDate));

  function close(notice?: string) {
    setAdding(null);
    setExpanded(null);
    if (notice) {
      setFilter("");
      onNotify?.(notice);
    }
  }

  if (source && !manageCar && query.data && !entries.length) return null;

  return (
    <section className={source ? "warranty-inline" : "section-block"} aria-label="Гарантии">
      <div className="section-head">
        <h2 className="section-title"><DocumentIcon size={20} />Гарантии</h2>
        {manageCar && <button type="button" className="section-action" aria-label={adding ? "Закрыть добавление" : "Добавить гарантию"}
          onClick={() => { setExpanded(null); setAdding(adding ? null : source ?? "pick"); }}>
          {adding ? "Закрыть" : "+ Добавить"}
        </button>}
      </div>
      <div className={source ? "form-group" : "ios-group"}>
        {!manageCar ? null : adding === "pick" ? <WarrantyPicker onPick={setAdding} /> : adding ? (
          <>
            <WarrantyEditor source={adding} onClose={close} />
            {!source && <AttachmentSection target={adding.target} onNotify={onNotify} />}
          </>
        ) : null}
        {query.isError && <div role="alert" className="maintenance-query-state">
          {getErrorMessage(query.error)}
          <button type="button" className="section-action" onClick={() => void query.refetch()}>Повторить</button>
        </div>}
        {!source && !adding && query.data && (
          <div className="warranty-panel">
            {entries.length > 0 && <input type="search" aria-label="Поиск по гарантиям" placeholder="Найти запчасть или работу" value={filter} onChange={(e) => setFilter(e.target.value)} />}
            {(!entries.length || reminders) && <p className="maintenance-meta">
              {!entries.length && (manageCar ? "Добавьте гарантию к расходу или выполненной работе. " : "Гарантий пока нет. ")}
              {reminders && "Бот напомнит за 14 дней и спросит, всё ли в порядке. Чтобы найти чек, напишите ему «гарантия АКБ»."}
            </p>}
            {filter && !visible.length && <p className="maintenance-meta">Гарантии не найдены.</p>}
          </div>
        )}
        {visible.map((w) => (
          <div key={w.id} className="maintenance-row">
            <button type="button" className="ios-row maintenance-row-main" aria-expanded={expanded === w.id}
              onClick={() => { setAdding(null); setExpanded(expanded === w.id ? null : w.id); }}>
              <span className="maintenance-row-text">
                <span className="maintenance-row-title">{w.title}</span>
                <span className="maintenance-meta">До {warrantyEnd(w)}</span>
                {w.estimatedDate && <span className="maintenance-meta">По пробегу ≈ {formatDateRu(w.estimatedDate, 0)}</span>}
              </span>
              {(w.expired || w.dueSoon) && <span className="maintenance-badge" data-level={w.expired ? "overdue" : "due_soon"}>{w.expired ? "Истекла" : "Скоро"}</span>}
              {!source && <span className="warranty-file-count maintenance-meta">
                {w.attachmentCount ? <><PaperclipIcon size={15} /> {w.attachmentCount}</> : "Нет чека"}
              </span>}
            </button>
            {expanded === w.id && (
              <>
                {!source && <AttachmentSection target={sourceFor(w).target} onNotify={onNotify} />}
                {manageCar ? <WarrantyEditor source={sourceFor(w)} item={w} onClose={close} /> : (
                  <p className="warranty-panel maintenance-meta">
                    С {formatDateRu(w.startDate, 0)} · {w.months} мес.
                  </p>
                )}
              </>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
