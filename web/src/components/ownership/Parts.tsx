import { useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  CarResponse, InstalledPart, PartCandidate, PartCandidateInput, PartInput, PartPosition, ServiceMapLog,
  ServiceZone, Warranty, WorkOrderLine,
} from "@shared/types";
import { getErrorMessage } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { formatDateRu, todayIso } from "../../lib/date.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatOdometerKm, kopecksToInputString, parseRublesToKopecks } from "../../lib/money.ts";
import { estimatePartWear, needsPartWearAttention, summarizePartWear } from "../../lib/part-wear.ts";
import { matchesPart, partHistories, partPositionKey, partPositionLabel } from "../../lib/parts.ts";
import { queryKeys, usePartsPlanQuery, usePartsQuery, useServiceMapQuery, useWarrantiesQuery } from "../../lib/queries.ts";
import { zoneIds, zoneNames } from "../../lib/service-map.ts";
import { AttachmentSection } from "../AttachmentSection.tsx";
import { AutodocLink, ShopLink } from "../ShopLinks.tsx";
import { Warranties } from "../Warranties.tsx";
import { PartFitment } from "./PartFitment.tsx";
import { PartPositionFields } from "./PartPositionFields.tsx";
import { CopySku, PartSummary, type InstallationProps } from "./PartSummary.tsx";
import { PartsPlan } from "./PartsPlan.tsx";
import "./Parts.css";

type Editor = { zone: ServiceZone; initial?: InstalledPart; repeat?: boolean; candidate?: PartCandidate };

function positionOf({ zone, name, side, axle }: PartPosition): PartPosition {
  return { zone, name: name.trim(), side, axle };
}

function PositionFields({ position, onChange, busy }: {
  position: PartPosition; onChange: (value: PartPosition) => void; busy?: boolean;
}) {
  return <>
    <label>Узел
      <select value={position.zone} disabled={busy} onChange={event => onChange({ ...position, zone: event.target.value as ServiceZone })}>
        {zoneIds.map(z => <option key={z} value={z}>{zoneNames[z]}</option>)}
      </select>
    </label>
    <label>Деталь и положение
      <input required pattern=".*\S.*" disabled={busy} maxLength={120} value={position.name} placeholder="Например, суппорт"
        onChange={event => onChange({ ...position, name: event.target.value })} />
    </label>
    <PartPositionFields value={position} onChange={patch => onChange({ ...position, ...patch })} disabled={busy} />
    <p className="own-note">Для истории замен используйте одно название, узел, ось и сторону. Если ось или сторона не важны, оставьте их пустыми.</p>
  </>;
}

function NewPosition({ zone, onSelect }: { zone: ServiceZone; onSelect: (position: PartPosition) => void }) {
  const [position, setPosition] = useState<PartPosition>({ zone, name: "" });
  return <form className="own-stack" onSubmit={event => {
    event.preventDefault();
    if (position.name.trim()) onSelect(positionOf(position));
  }}>
    <h3>Подбор для новой позиции</h3>
    <PositionFields position={position} onChange={setPosition} />
    <button type="submit" className="own-primary">Подобрать деталь</button>
  </form>;
}

function PartEditor({ editor, logs, onClose, onDone, onVisit }: {
  onVisit: (work: WorkOrderLine) => void;
  editor: Editor;
  logs: ServiceMapLog[];
  onClose: () => void;
  onDone: (zone: ServiceZone, id?: string) => void;
}) {
  const { api, key } = useCarScope();
  const client = useQueryClient();
  const { initial, repeat, candidate } = editor;
  const source = initial ?? candidate;
  const editing = initial && !repeat;
  const [id] = useState(() => editing ? initial.id : generateIdempotencyKey());
  const [position, setPosition] = useState<PartPosition>(() => source ? positionOf(source) : { zone: editor.zone, name: "" });
  const { zone, name } = position;
  const [sku, setSku] = useState(source?.sku ?? "");
  const [manufacturer, setManufacturer] = useState(source?.manufacturer ?? "");
  const [price, setPrice] = useState(editing && initial.amountKopecks ? kopecksToInputString(initial.amountKopecks) : "");
  const [url, setUrl] = useState(source?.purchaseUrl ?? "");
  const [work, setWork] = useState(editing ? String(initial.serviceLogId) : logs.length ? "" : "new");
  const [confirm, setConfirm] = useState(false);
  const update = useMutation({
    networkMode: "always",
    mutationFn: (body: PartInput | null) => body ? api.savePart(id, body) : api.deletePart(id),
    onSuccess: async (_, body) => {
      await Promise.all([queryKeys.parts, queryKeys.serviceBook].map(target =>
        client.invalidateQueries({ queryKey: key(target) })));
      onDone(zone, body ? id : undefined);
    },
  });
  const busy = update.isPending;
  const amountKopecks = parseRublesToKopecks(price);
  const invalidPrice = price.trim() && amountKopecks === null;
  const newWork = work === "new";
  const selectedWork = logs.find(log => log.id === Number(work));

  return (
    <form className="own-stack" onSubmit={(event) => {
      event.preventDefault();
      if (busy || confirm || !name.trim() || !work || invalidPrice || !sku.trim()) return;
      const part = { ...positionOf(position), manufacturer: manufacturer.trim(), sku: sku.trim(), amountKopecks, purchaseUrl: url.trim() };
      if (newWork) {
        onVisit({ title: ("Установка " + part.name).slice(0, 120), zones: [zone], parts: [part] });
      } else update.mutate({ ...part, serviceLogId: Number(work) });
    }}>
      <h3>{editing ? "Изменить деталь" : candidate ? "Установка из плана" : repeat ? "Следующая замена" : "Добавить деталь"}</h3>
      <PositionFields position={position} onChange={setPosition} busy={busy} />
      <label>Выполненная работа
        <select required disabled={busy} value={work} onChange={(e) => setWork(e.target.value)}>
          <option value="">Выберите работу</option>
          {!editing && <option value="new">+ Добавить к визиту на СТО</option>}
          {logs.map(log => <option key={log.id} value={log.id}>
            {formatDateRu(log.doneDate, 0)} · {log.title}{log.odometerKm !== null ? " · " + formatOdometerKm(log.odometerKm) : ""}
          </option>)}
        </select>
      </label>
      {selectedWork && <p className="own-note">{selectedWork.title} · {formatDateRu(selectedWork.doneDate, 0)} · {
        selectedWork.odometerKm === null ? "Пробег не указан" : formatOdometerKm(selectedWork.odometerKm)
      }</p>}
      <label>Производитель
        <input disabled={busy} maxLength={80} value={manufacturer} placeholder="Необязательно" onChange={event => {
          if (!editing && url === source?.purchaseUrl && event.target.value !== source.manufacturer) setUrl("");
          setManufacturer(event.target.value);
        }} />
      </label>
      <label>Артикул
        <input required pattern=".*\S.*" disabled={busy} maxLength={80} value={sku} placeholder="Код детали" onChange={(e) => {
          if (!editing && url === source?.purchaseUrl && e.target.value !== source.sku) setUrl("");
          setSku(e.target.value);
        }} />
      </label>
      <label>Цена детали, ₽
        <input disabled={busy} inputMode="decimal" value={price} placeholder="Необязательно" onChange={(e) => setPrice(e.target.value)} />
      </label>
      {invalidPrice && <p className="own-error">Укажите сумму больше нуля с точностью до копеек.</p>}
      <p className="own-note">{newWork ? "Выберите платёж за визит. Деталь сохранится вместе с работой." : "Цена сохраняется для сравнения. Новый расход не создаётся."}</p>
      <label>Ссылка на товар
        <input type="url" disabled={busy} maxLength={2048} value={url} placeholder="https://" onChange={(e) => setUrl(e.target.value)} />
      </label>
      {update.isError && <p className="own-error" role="alert">{getErrorMessage(update.error)}</p>}
      {confirm && <p>Удалить эту установку? Работа, расходы и документы сохранятся.</p>}
      <div className="own-actions">
        {confirm ? (
          <button type="button" className="own-danger" disabled={busy} onClick={() => update.mutate(null)}>Да, удалить</button>
        ) : (
          <button type="submit" className="own-primary" disabled={busy}>{newWork ? "Перейти к визиту" : "Сохранить деталь"}</button>
        )}
        <button type="button" disabled={busy} onClick={() => confirm ? setConfirm(false) : onClose()}>Отмена</button>
        {editing && !confirm && <button type="button" disabled={busy} className="own-danger" onClick={() => setConfirm(true)}>Удалить установку</button>}
      </div>
    </form>
  );
}

function Installation({ warranties, onEdit, ...summary }: InstallationProps & {
  warranties: Warranty[]; onEdit: (editor: Editor) => void;
}) {
  const { part, log, previous } = summary;
  const { api } = useCarScope();
  const { manageCar } = useGarageAccess();
  const [open, setOpen] = useState(false);
  const expense = log?.receipt?.expenseId ?? part.expenseId;
  const coverage = warranties.filter(w => "expenseId" in w ? w.expenseId === expense : w.serviceLogId === part.serviceLogId);
  return (
    <div className="own-stack">
      <PartSummary {...summary} />
      {coverage.map(w => <p key={w.id} className="own-note">
        Гарантия по записи «{w.title}» до {formatDateRu(w.endDate, 0)}{w.endKm !== null && " или " + formatOdometerKm(w.endKm)}{w.expired && " · истекла"}
      </p>)}
      <div className="own-actions">
        <ShopLink href={part.purchaseUrl}>Купить снова ↗</ShopLink>
        <AutodocLink sku={part.sku} brand={part.manufacturer} />
        <CopySku sku={part.sku} />
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>Гарантии и файлы</button>
        {manageCar && <>
          <button type="button" onClick={() => onEdit({ zone: part.zone, initial: part })}>Изменить</button>
          {!previous && <button type="button" onClick={() => onEdit({ zone: part.zone, initial: part, repeat: true })}>Следующая замена</button>}
        </>}
      </div>
      {open && <>
        <Warranties source={{ target: { serviceLogId: part.serviceLogId }, title: part.name, date: part.doneDate, km: part.odometerKm }} />
        <AttachmentSection target={{ serviceLogId: part.serviceLogId }} label="Фото и чеки работы" />
        {expense !== null && <AttachmentSection target={{ expenseId: expense }} label="Чеки связанного расхода" />}
        {log?.sharedAttachmentId && <a href={api.attachmentDownloadUrl(log.sharedAttachmentId)} download>Скачать общий чек работ</a>}
      </>}
    </div>
  );
}

type View = "history" | "plan" | "new" | PartPosition;
type PlanChange = { remove: string } | { add: PartCandidateInput };

export function Parts({ car, zone, onVisit, onOpenServiceLog, standalone = false }: {
  car: CarResponse; zone?: ServiceZone; standalone?: boolean;
  onVisit: (work: WorkOrderLine) => void; onOpenServiceLog: (log: ServiceMapLog) => void;
}) {
  const { manageCar, editor: familyEditor } = useGarageAccess();
  const { api, key } = useCarScope();
  const client = useQueryClient();
  const parts = usePartsQuery();
  const map = useServiceMapQuery();
  const warranties = useWarrantiesQuery();
  const [filter, setFilter] = useState<ServiceZone | "">(zone ?? "");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [view, setView] = useState<View>("history");
  const [search, setSearch] = useState("");
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [notice, setNotice] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const queryKey = key(queryKeys.partsPlan);
  const plan = usePartsPlanQuery(!familyEditor);
  const updatePlan = useMutation({
    networkMode: "always", gcTime: 0,
    mutationFn: (change: PlanChange) => "add" in change
      ? api.savePartCandidate(generateIdempotencyKey(), change.add)
      : api.deletePartCandidate(change.remove),
    onSuccess: async (_, change) => {
      // The first GET may still be in flight when saving directly from history.
      await client.cancelQueries({ queryKey });
      await client.invalidateQueries({ queryKey });
      setView("plan");
      setNotice("add" in change ? "Деталь в плане покупки" : "Деталь убрана из плана");
    },
  });
  useLayoutEffect(() => {
    const sheet = container.current?.closest(".sheet-body");
    if (sheet) sheet.scrollTop = 0;
    container.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
  }, [view, editor, updatePlan.isError]);

  const query = [parts, map].find(q => q.isError);
  if (query && !editor) return <p className="own-error" role="alert">{getErrorMessage(query.error)} <button type="button" onClick={() => void query.refetch()}>Повторить</button></p>;
  if (!parts.data || !map.data) return <p role="status">Загружаем историю замен…</p>;
  const logs = map.data.logs.filter(log => log.kind !== "document");
  const byID = new Map(logs.map(log => [log.id, log]));
  const histories = partHistories(parts.data.items, car.odometerKm, car.odometerUpdatedAt);
  const today = todayIso();
  const needle = search.trim().toLowerCase();
  const matches = (part: InstalledPart) => partPositionLabel(part).toLowerCase().includes(needle)
    || matchesPart(part, needle, "") || matchesPart(part, "", needle);
  const scopedHistories = histories.filter(({ current, previous }) =>
    (!filter || current.zone === filter) && (matches(current) || previous.some(row => matches(row.part))));
  const { attentionCount } = summarizePartWear(scopedHistories, today);
  const attentionActive = attentionOnly && attentionCount > 0;
  const entries = attentionActive
    ? scopedHistories.filter(({ current, distanceKm }) => needsPartWearAttention(estimatePartWear(current, distanceKm, today).status))
    : scopedHistories;
  const edit = (value: Editor) => { setNotice(""); setEditor(value); };
  const shared = { warranties: warranties.data?.items ?? [], onEdit: edit, onOpenServiceLog };
  const busy = updatePlan.isPending;
  const saved = familyEditor ? [] : plan.data?.items ?? [];
  function navigate(next: View) {
    updatePlan.reset();
    setNotice("");
    setView(next);
  }
  const select = (item: PartPosition) => navigate(positionOf(item));

  return <div ref={container} className="parts-view own-stack">
    {manageCar && editor ? <PartEditor onVisit={onVisit} editor={editor} logs={logs} onClose={() => setEditor(null)}
      onDone={(z, id) => {
        setEditor(null);
        navigate("history");
        setFilter(z);
        setSearch("");
        setAttentionOnly(false);
        setNotice(id ? "Деталь сохранена" : "Установка удалена");
      }} /> : <>
      {typeof view === "string" && <strong>{car.name}</strong>}
      {view === "history" || view === "plan" ? !familyEditor && (
        <div className="own-switch" role="group" aria-label="Детали автомобиля">
          <button type="button" disabled={busy} aria-pressed={view === "history"} onClick={() => navigate("history")}>История</button>
          <button type="button" disabled={busy} aria-pressed={view === "plan"} onClick={() => navigate("plan")}>
            План покупки{saved.length > 0 && " · " + saved.length}
          </button>
        </div>
      ) : <div className="own-row">
        <button type="button" disabled={busy} onClick={() => navigate("history")}>‹ К позициям</button>
        {!familyEditor && <button type="button" disabled={busy} onClick={() => navigate("plan")}>План покупки</button>}
      </div>}
      {notice && <p className="own-note" role="status">{notice}</p>}
      {!familyEditor && plan.isError && <p className="own-error" role="alert">План недоступен.{" "}
        <button type="button" onClick={() => void plan.refetch()}>Повторить</button>
      </p>}
      {updatePlan.isError && <p className="own-error" role="alert">{getErrorMessage(updatePlan.error)}</p>}
      {view === "plan" && !familyEditor && (plan.isPending ? <p role="status">Загружаем план…</p> : plan.data &&
        <PartsPlan standalone={standalone} items={saved} busy={busy} onSelect={select} onInstall={candidate => edit({ zone: candidate.zone, candidate })}
          onRemove={manageCar ? remove => updatePlan.mutate({ remove }) : undefined} />)}
      {view === "new" && <NewPosition zone={filter || "engine"} onSelect={select} />}
      {typeof view === "object" && <PartFitment car={car} position={view} logs={byID}
        history={histories.find(item => partPositionKey(item.current) === partPositionKey(view))}
        onOpenServiceLog={onOpenServiceLog} busy={busy} saved={saved}
        onSave={manageCar ? add => updatePlan.mutate({ add }) : undefined} />}
      {view === "history" && <>
        <label>Узел автомобиля
          <select value={filter} onChange={(e) => setFilter(e.target.value as ServiceZone | "")}>
            <option value="">Все узлы</option>
            {zoneIds.map(z => <option key={z} value={z}>{zoneNames[z]}</option>)}
          </select>
        </label>
        {parts.data.items.length > 0 && <input type="search" aria-label="Поиск деталей"
          placeholder="Название, артикул или марка" value={search} onChange={(e) => setSearch(e.target.value)} />}
        {attentionCount > 0 && <div className="own-switch">
          <button type="button" aria-pressed={attentionActive} onClick={() => setAttentionOnly(!attentionActive)}>
            Требуют внимания · {attentionCount}
          </button>
        </div>}
        <div className="own-actions">
          <button type="button" className="own-primary" onClick={() => navigate("new")}>Новая позиция</button>
          {manageCar && <button type="button" onClick={() => edit({ zone: filter || "engine" })}>Добавить деталь</button>}
        </div>
        {warranties.isError && <p className="own-error" role="alert">Гарантии недоступны. <button type="button" onClick={() => void warranties.refetch()}>Повторить</button></p>}
        {!entries.length && <p className="own-note">{needle || attentionActive ? "Совпадений нет" : "Установок пока нет. Для подбора до покупки откройте новую позицию."}</p>}
        {entries.map(({ current, distanceKm, previous }) => (
          <article className="own-card own-stack" key={current.id}>
            <header>
              <p className="own-note">{zoneNames[current.zone]}</p>
              <h3>{partPositionLabel(current)}</h3>
            </header>
            <button type="button" className="own-primary" onClick={() => select(current)}>Подобрать деталь</button>
            <Installation {...shared} part={current} log={byID.get(current.serviceLogId)} distanceKm={distanceKm} />
            {previous.length > 0 && (
              <details open={!!needle && !matches(current)}>
                <summary>Прошлые установки · {previous.length}</summary>
                <div className="own-stack">
                  {previous.map(row => <Installation key={row.part.id} {...shared} {...row} previous log={byID.get(row.part.serviceLogId)} />)}
                </div>
              </details>
            )}
          </article>
        ))}
      </>}
    </>}
  </div>;
}
