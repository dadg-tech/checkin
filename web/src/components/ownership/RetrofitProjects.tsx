import { useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { RetrofitProject, RetrofitProjectInput } from "@shared/types";
import { ApiError, getErrorMessage } from "../../lib/api.ts";
import { formatDateRu } from "../../lib/date.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatWrappableKopecks as money } from "../../lib/money.ts";
import { queryKeys } from "../../lib/queries.ts";
import { changeRetrofitStep, retrofitStatuses, retrofitTotals } from "../../lib/retrofits.ts";
import { BeforeAfterSlider } from "../BeforeAfterSlider.tsx";
import { Icon, PlusIcon } from "../Icons.tsx";
import { RecordByline } from "../RecordByline.tsx";
import { ExpenseInfo, RetrofitEditor } from "./RetrofitEditor.tsx";
import "./RetrofitProjects.css";

type Change =
  | { kind: "create"; body: RetrofitProjectInput; key: string }
  | { kind: "update"; id: number; body: RetrofitProjectInput & { version: number } }
  | { kind: "delete"; id: number };

function RetrofitComparison({ project, carName }: { project: RetrofitProject; carName: string }) {
  const { api, key } = useCarScope();
  const ids = project.expenses.map(expense => expense.id).sort((a, b) => a - b);
  const photos = useQuery({
    queryKey: key(["attachments", "retrofit", project.id, ids]),
    queryFn: async ({ signal }) => {
      const results = await Promise.allSettled(ids.map(expenseId => api.getAttachments({ expenseId }, signal)));
      signal.throwIfAborted();
      return {
        items: results.flatMap(result => result.status === "fulfilled" ? result.value.items : [])
          .filter(item => item.contentType.startsWith("image/"))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id),
        incomplete: results.some(result => result.status === "rejected"),
      };
    },
    staleTime: 15_000,
  });
  const lastExpenseDate = project.expenses.reduce((latest, expense) => expense.date > latest ? expense.date : latest, "");
  return <>
    {photos.isPending && <p role="status">Загружаем фото из расходов…</p>}
    {(photos.isError || photos.data?.incomplete) && <p role="alert">
      Не удалось загрузить все фото из расходов.{" "}
      <button type="button" disabled={photos.isFetching} onClick={() => void photos.refetch()}>Повторить</button>
    </p>}
    {!photos.isPending && <BeforeAfterSlider title={project.title} carName={carName}
      dateLabel={lastExpenseDate ? formatDateRu(lastExpenseDate, 0) : undefined}
      images={(photos.data?.items ?? []).map(item => ({ id: item.id, label: item.originalName, url: item.fileUrl }))} allowLocalPhotos />}
  </>;
}

export default function RetrofitProjects({ carName, onBusy }: { carName: string; onBusy: (busy: boolean) => void }) {
  const { api, key } = useCarScope();
  const client = useQueryClient();
  const { readOnly, canChangeRecord } = useGarageAccess();
  const queryKey = key(queryKeys.retrofitProjects);
  const projects = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.getRetrofitProjects(signal),
    networkMode: "always",
    gcTime: 0,
  });
  const list = projects.data?.items ?? [];
  // Keep the version that was opened, even if a background refresh finds a newer plan.
  const [editor, setEditor] = useState<RetrofitProject | "new">();
  const [expanded, setExpanded] = useState<number>();
  const [compare, setCompare] = useState<number>();
  const [confirm, setConfirm] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const save = useMutation({
    networkMode: "always",
    gcTime: 0,
    onMutate: () => onBusy(true),
    mutationFn: async (change: Change) => {
      if (change.kind === "create") return api.createRetrofitProject(change.body, change.key);
      if (change.kind === "update") return api.updateRetrofitProject(change.id, change.body);
      await api.deleteRetrofitProject(change.id);
      return null;
    },
    onSuccess: async (project, change) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData<typeof projects.data>(queryKey, current => {
        if (!current) return;
        const id = change.kind === "create" ? project?.id : change.id;
        const items = current.items.filter(item => item.id !== id);
        if (project) items.push(project);
        return { items: items.sort((a, b) => b.id - a.id) };
      });
      setEditor(undefined);
      setExpanded(project?.id);
      setConfirm(false);
    },
    onError: error => {
      if (error instanceof ApiError && [403, 404, 409].includes(error.status)) void projects.refetch();
    },
    onSettled: () => onBusy(false),
  });

  useLayoutEffect(() => {
    const target = container.current;
    if (!target) return;
    if (editor) target.querySelector("input")?.focus({ preventScroll: true });
    else if (expanded) {
      const row = target.querySelector<HTMLElement>('[aria-expanded="true"]');
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "nearest" });
      return;
    } else target.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    const panel = target.closest(".sheet-body");
    if (panel) panel.scrollTop = 0;
  }, [editor, expanded]);

  function edit(project?: RetrofitProject | "new") {
    save.reset();
    setConfirm(false);
    setEditor(project);
  }

  const busy = save.isPending;
  const error = save.isError && <p role="alert" className="own-error">{getErrorMessage(save.error)}</p>;
  const initial = editor === "new" ? undefined : editor;
  return <div ref={container} className="retrofits own-stack">
    {projects.isError && <div role="alert" className="own-error">
      {getErrorMessage(projects.error)}{" "}
      <button type="button" onClick={() => void projects.refetch()}>Повторить</button>
    </div>}
    {projects.isPending && <p role="status">Загружаем проекты…</p>}
    {editor && !readOnly && (!initial || canChangeRecord(initial.createdBy)) ? (
      <RetrofitEditor initial={initial} projects={list} busy={busy} error={save.error}
        onCancel={() => edit()}
        onSave={(body, requestKey) => save.mutate(initial
          ? { kind: "update", id: initial.id, body: { ...body, version: initial.version } }
          : { kind: "create", body, key: requestKey })} />
    ) : projects.data && <>
      {!list.length && <div className="own-card own-stack">
        <h3>{readOnly ? "Проектов пока нет" : "Что хотите установить?"}</h3>
        {!readOnly && <p>Например, для камеры заднего вида добавьте в план саму камеру, проводку и монтаж. После покупки выберите расходы из журнала.</p>}
      </div>}
      {!readOnly && <button type="button" className="own-primary retrofit-new" disabled={busy} onClick={() => edit("new")}>
        <PlusIcon /> Новый проект
      </button>}
      {error && !list.some(p => p.id === expanded) && error}
      {list.map(project => {
        const { id, title, status, budgetKopecks, items, expenses } = project;
        const open = expanded === id;
        const editable = canChangeRecord(project.createdBy);
        const removable = editable && expenses.every(e => canChangeRecord(e.createdBy));
        const totals = retrofitTotals(items, expenses, budgetKopecks);
        return <article className="own-card" key={id}>
          <h3>
            <button type="button" className="retrofit-toggle" aria-expanded={open} disabled={busy}
              onClick={() => { setExpanded(open ? undefined : id); setCompare(undefined); setConfirm(false); save.reset(); }}>
              <span>{title}</span>
              <Icon name="next" size={18} />
            </button>
          </h3>
          <div className="own-row own-note">
            <strong className="retrofit-status">{retrofitStatuses[status]}</strong>
            {!!items.length && <span>Готово {totals.done} из {items.length}</span>}
          </div>
          <RecordByline author={project.createdBy} />
          <div className="retrofit-totals">
            <div className="own-row"><span>Потрачено</span><strong>{totals.spent === null ? "Сумма слишком велика" : money(totals.spent)}</strong></div>
            {budgetKopecks !== null && <>
              {totals.spent !== null && <progress max={budgetKopecks} value={Math.min(totals.spent, budgetKopecks)} aria-label="Использовано из бюджета" />}
              <div className="own-row own-note">
                <span>Бюджет {money(budgetKopecks)}</span>
                {totals.remaining !== null && (totals.remaining < 0
                  ? <strong className="own-error">Перерасход {money(-totals.remaining)}</strong>
                  : <span>Осталось {money(totals.remaining)}</span>)}
              </div>
            </>}
            {!!items.length && <div className="own-row own-note">
              {totals.unpriced < items.length && <span>По плану {money(totals.planned)}</span>}
              {totals.unpriced > 0 && <span>Без цены — {totals.unpriced}</span>}
            </div>}
          </div>
          {open && <div className="own-stack retrofit-body">
            {project.notes && <p className="retrofit-notes">{project.notes}</p>}
            {!!items.length && <section aria-label="Детали и работы">
              {items.map((item, index) => <label key={index} className="retrofit-line">
                <input type="checkbox" checked={item.done} disabled={!editable || confirm} aria-disabled={busy || undefined}
                  onChange={event => {
                    if (!busy) save.mutate({ kind: "update", id, body: changeRetrofitStep(project, index, event.target.checked) });
                  }} />
                <span>{item.title}<small>{item.kind === "work" ? "Работа" : "Деталь"}{item.sku && " · " + item.sku}</small></span>
                {item.plannedKopecks !== null && <span>{money(item.plannedKopecks)}</span>}
              </label>)}
            </section>}
            {!!expenses.length && <section aria-label="Связанные расходы">
              <strong>Расходы из журнала</strong>
              {expenses.map(expense => <div key={expense.id} className="retrofit-line"><ExpenseInfo expense={expense} /></div>)}
            </section>}
            <button type="button" aria-expanded={compare === id} onClick={() => setCompare(compare === id ? undefined : id)}>
              До / После
            </button>
            {compare === id && <RetrofitComparison project={project} carName={carName} />}
            {error}
            {editable && (confirm ? <>
              <p>Удалить проект «{title}»? Все расходы останутся в журнале.</p>
              <div className="own-actions">
                <button type="button" className="own-danger" disabled={busy} onClick={() => save.mutate({ kind: "delete", id })}>Да, удалить</button>
                <button type="button" disabled={busy} onClick={() => setConfirm(false)}>Отмена</button>
              </div>
            </> : <div className="own-actions">
              <button type="button" disabled={busy} onClick={() => edit(project)}>Изменить проект</button>
              {removable && <button type="button" className="own-danger" disabled={busy} onClick={() => setConfirm(true)}>Удалить проект</button>}
            </div>)}
          </div>}
        </article>;
      })}
    </>}
  </div>;
}
