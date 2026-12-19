import { useModuleFeatures } from "../../lib/module-features.ts";
import { useMemo, useState, type ReactNode } from "react";
import type { AgreedEstimate, InstalledPart, PriceBreakdown, ServiceMapLog, ServiceZone, Supply, SupplyUse, WorkOrderLine } from "@shared/types";
import { formatDateRu } from "../../lib/date.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatWrappableKopecks, kopecksToInputString, parseRublesToKopecks } from "../../lib/money.ts";
import { discOperation, includesBrakePads, operations, suggestOperation } from "../../lib/operations.ts";
import { partHistories, partPositionLabel } from "../../lib/parts.ts";
import { useBmwClubQuery, useServiceMapQuery, useSuppliesQuery } from "../../lib/queries.ts";
import { zoneIds, zoneNames } from "../../lib/service-map.ts";
import { formatSupplyQuantity, parseSupplyQuantity, SUPPLY_LOCATIONS, supplyQuantityInput } from "../../lib/supplies.ts";
import { stockForWork, visitWorksFromText } from "../../lib/visit-works.ts";
import { suggestWork } from "../../lib/work-order.ts";
import { PartPositionFields } from "./PartPositionFields.tsx";
import { useVisitTargets } from "./useVisitTargets.ts";

type VisitPart = NonNullable<WorkOrderLine["parts"]>[number];

export function useSuggestVisitWorks() {
  const { calendar, open, parts, items, issues, history } = useVisitTargets();
  return {
    ready: !calendar.isPending && !open.isPending && (!history || !parts.isPending),
    suggest: (text: string, paidKopecks: number, estimate?: AgreedEstimate | null) =>
      visitWorksFromText(text, paidKopecks, { items, issues, history, estimate }),
  };
}

function replace<T>(list: T[], index: number, value: Partial<T>) {
  return list.map((row, i) => i === index ? { ...row, ...value } : row);
}

function WorkDetails({ expanded, children }: { expanded: boolean; children: ReactNode }) {
  // Editing the first character of a new row must not collapse the editor.
  const [initiallyOpen] = useState(expanded);
  return <details className="own-card" open={initiallyOpen}
    onInvalidCapture={e => { e.currentTarget.open = true; }}>{children}</details>;
}

function LinkTarget({ label, empty, targets, value, match, linked, onChange }: {
  label: string; empty: string; targets: { id: number; title: string }[];
  value?: number; match?: number; linked?: boolean; onChange: (id?: number) => void;
}) {
  if (targets.length === 0 && !value) return null;
  const stale = value && !targets.some(target => target.id === value);
  const suggestion = !value && targets.find(target => target.id === match);
  return <>
    <label>{label}
      <select value={value ?? ""} onChange={e => onChange(Number(e.target.value) || undefined)}
        ref={node => { node?.setCustomValidity(stale ? "Запись недоступна. Измените выбор." : ""); }}>
        <option value="">{empty}</option>
        {stale && <option disabled value={value}>Запись недоступна</option>}
        {targets.map(target => <option key={target.id} value={target.id}>{target.title}</option>)}
      </select>
    </label>
    {suggestion && <button type="button" onClick={() => onChange(suggestion.id)}>
      {linked ? "Обновить связанное дело" : label} «{suggestion.title}»
    </button>}
  </>;
}

// Keep the text as typed while editing decimals (e.g. "7,"), but store only
// integer kopecks / millilitres in the request. Invalid entries block submit.
function NumberField({ label, value, supply, required, validation, onChange }: {
  label: string;
  value?: number | null;
  supply?: Supply;
  required?: boolean;
  validation?: string;
  onChange: (value: number | null) => void;
}) {
  function parse(text: string) {
    if (!text.trim() && !supply) return null;
    return (supply ? parseSupplyQuantity(text, supply.unit) : parseRublesToKopecks(text)) ?? 0;
  }
  const [raw, setRaw] = useState("");
  const input = parse(raw) === (value ?? null) ? raw : !value ? ""
    : supply ? supplyQuantityInput({ unit: supply.unit, quantity: value }) : kopecksToInputString(value);
  const error = value === 0 && !(required && !input)
    ? !supply ? "Введите сумму больше нуля с точностью до копеек."
      : supply.unit === "ml" ? "Укажите объём в литрах." : "Укажите целое количество."
    : supply && value && value > supply.quantity ? "Недостаточно запасов с учётом остальных работ." : validation ?? "";
  return <label>{label}
    <input inputMode={supply?.unit === "pcs" ? "numeric" : "decimal"} required={!!supply || required}
      ref={node => { node?.setCustomValidity(error); }} value={input}
      onChange={event => { setRaw(event.target.value); onChange(parse(event.target.value)); }} />
    {error && <span className="own-error">{error}</span>}
  </label>;
}

// Changing the confirmed figures or operation always clears permission to share.
function splitPrice(total: number, operation: string, laborKopecks = 0): PriceBreakdown {
  return { operation, laborKopecks, materialsKopecks: Math.max(0, total - laborKopecks), share: false };
}

function OperationPrice({ title, amount, value, parts, club, bmwClub, duplicate, onChange }: {
  title: string;
  amount: number;
  value?: PriceBreakdown;
  parts?: VisitPart[];
  club: ReturnType<typeof useBmwClubQuery>;
  bmwClub: boolean;
  duplicate: boolean;
  onChange: (price?: PriceBreakdown) => void;
}) {
  const { manageCar } = useGarageAccess();
  if (!value) {
    if (!amount) return null;
    return <button type="button" onClick={() => onChange(splitPrice(amount, suggestOperation(title) ?? ""))}>
      Разделить работу и материалы
    </button>;
  }
  const { operation, laborKopecks, materialsKopecks, share } = value;
  const scope = operations.find(item => item.code === operation)?.scope;
  const includesPads = discOperation(operation) && (includesBrakePads(title) || parts?.some(part => includesBrakePads(part.name)));
  const invalid = !amount ? "Сначала укажите общую стоимость работы с деталями."
    : includesPads ? "Отделите колодки от замены дисков или уберите разбивку."
    : laborKopecks > amount ? "Цена работы превышает общую стоимость."
    : laborKopecks + materialsKopecks !== amount ? "Цена изменилась. Уточните стоимость работы." : "";
  const enrolled = bmwClub && manageCar && club.isSuccess && !!club.data.variant;
  const ready = !!operation && laborKopecks > 0 && !invalid;
  const warning = share && !enrolled ? "Не удалось подтвердить участие в клубе. Снимите отметку для личного сохранения." : "";
  return <div className="own-stack">
    <label>Операция
      <select value={operation} required onChange={event => onChange(splitPrice(amount, event.target.value, laborKopecks))}>
        <option value="">Выберите операцию</option>
        {operations.map(item => <option key={item.code} value={item.code}>{item.shortTitle ?? item.title}</option>)}
      </select>
    </label>
    {scope && <p className="own-note">{scope}</p>}
    <NumberField label="Только работа, ₽" value={laborKopecks} required validation={invalid}
      onChange={price => onChange(splitPrice(amount, operation, price ?? 0))} />
    {amount > 0 && <button type="button" onClick={() => onChange(splitPrice(amount, operation, amount))}>
      Без материалов
    </button>}
    <p className="own-note" aria-live="polite">
      {laborKopecks && !invalid
        ? "Материалы · " + formatWrappableKopecks(materialsKopecks)
        : "Из общей суммы вычтем работу. Остаток запишем как стоимость материалов."}
    </p>
    {bmwClub && manageCar && club.isPending && <p className="own-note" role="status">Проверяем участие в BMW Club…</p>}
    {bmwClub && manageCar && club.isError && <p className="own-note">
      BMW Club недоступен. Можно сохранить разбивку в гараже.{" "}
      <button type="button" onClick={() => void club.refetch()}>Повторить запрос</button>
    </p>}
    {bmwClub && manageCar && club.isSuccess && !enrolled && <p className="own-note">
      Разбивку сохраним в гараже. Для участия в сравнении цен подключите BMW Club в «Гараже».
    </p>}
    {(enrolled || share) && <>
      <label>
        <input type="checkbox" checked={share} disabled={!share && (!ready || duplicate)}
          ref={node => { node?.setCustomValidity(warning); }}
          onChange={event => onChange({ ...value, share: event.target.checked })} />
        Подтверждаю цену этой операции для статистики BMW Club
      </label>
      {warning && <p className="own-error" role="alert">{warning}</p>}
      <p className="own-note">{duplicate
        ? "За визит можно передать только одну цену каждой операции."
        : "Учитываем только эту работу и её материалы после скидок. Другие владельцы увидят сводные цены."}</p>
    </>}
    <button type="button" onClick={() => onChange()}>Убрать разбивку</button>
  </div>;
}

function Zone({ zone, part, onChange }: {
  zone?: ServiceZone; part?: boolean; onChange: (zone: ServiceZone | "") => void;
}) {
  return <label>{part ? "Узел детали" : "Узел автомобиля"}
    <select required={part} value={zone ?? ""} onChange={e => onChange(e.target.value as ServiceZone | "")}>
      <option value="" disabled={part}>{part ? "Выберите узел" : "Без привязки"}</option>
      {zoneIds.map(id => <option key={id} value={id}>{zoneNames[id]}</option>)}
    </select>
  </label>;
}

function VisitParts({ parts, zone, positions, onChange }: {
  parts: VisitPart[]; zone?: ServiceZone; positions: InstalledPart[]; onChange: (parts: VisitPart[]) => void;
}) {
  return <>
    {parts.map((part, i) => {
      const change = (patch: Partial<VisitPart>) => onChange(replace(parts, i, patch));
      return <div key={i} className="own-stack">
        <div className="own-row">
          <strong>Деталь {i + 1}</strong>
          <button type="button" onClick={() => onChange(parts.filter((_, j) => i !== j))}>Убрать деталь</button>
        </div>
        {!!positions.length && <label>Позиция из истории
          <select value="" onChange={e => {
            const selected = positions.find(p => p.id === e.target.value);
            if (selected) change({ name: selected.name, zone: selected.zone, side: selected.side, axle: selected.axle });
          }}>
            <option value="">Выбрать положение и узел</option>
            {positions.map(p => <option key={p.id} value={p.id}>{zoneNames[p.zone]} · {partPositionLabel(p)}</option>)}
          </select>
        </label>}
        <Zone part zone={part.zone} onChange={next => { if (next) change({ zone: next }); }} />
        <label>Деталь и положение
          <input required pattern=".*\S.*" maxLength={120} value={part.name}
            ref={node => { node?.setCustomValidity(part.name.length > 120 ? "Сократите название до 120 символов." : ""); }}
            placeholder="Передние колодки" onChange={e => change({ name: e.target.value })} />
        </label>
        <PartPositionFields value={part} onChange={change} />
        <label>Производитель
          <input maxLength={80} value={part.manufacturer ?? ""} placeholder="Необязательно"
            onChange={e => change({ manufacturer: e.target.value || undefined, purchaseUrl: "" })} />
        </label>
        <label>Артикул
          <input required pattern=".*\S.*" maxLength={80} value={part.sku}
            placeholder="Код детали" onChange={e => change({ sku: e.target.value, purchaseUrl: "" })} />
        </label>
        <NumberField label="Цена детали, ₽" value={part.amountKopecks} onChange={amountKopecks => change({ amountKopecks })} />
        <label>Ссылка на товар
          <input type="url" placeholder="Необязательно" maxLength={2048} value={part.purchaseUrl}
            onChange={e => change({ purchaseUrl: e.target.value })} />
        </label>
      </div>;
    })}
    {parts.length < 100 && <button type="button" onClick={() => onChange([...parts,
      { zone: zone ?? "" as ServiceZone, name: "", sku: "", amountKopecks: null, purchaseUrl: "" },
    ])}>Добавить деталь</button>}
  </>;
}

function VisitSupplies({ stock, uses, onChange }: {
  stock: Supply[]; uses: SupplyUse[]; onChange: (uses: SupplyUse[]) => void;
}) {
  const choices = stock.filter(lot => lot.quantity > 0 && !uses.some(use => use.supplyId === lot.id));
  return <>
    {uses.map(({ supplyId, quantity }, i) => {
      const lot = stock.find(lot => lot.id === supplyId);
      return <div key={supplyId} className="own-stack">
        {lot
          ? <NumberField supply={lot} value={quantity}
            label={lot.name + " · " + SUPPLY_LOCATIONS[lot.location] + " · доступно " + formatSupplyQuantity(lot)}
            onChange={qty => onChange(replace(uses, i, { quantity: qty ?? 0 }))} />
          : <label className="own-error">Запас недоступен
            <select required value="" onChange={() => {}}><option value="">Уберите списание</option></select>
          </label>}
        <button type="button" onClick={() => onChange(uses.filter(use => use.supplyId !== supplyId))}>Убрать списание</button>
      </div>;
    })}
    {!!choices.length && uses.length < 100 && <label>Списать со склада
      <select value="" onChange={e => {
        const lot = choices.find(lot => lot.id === Number(e.target.value));
        if (lot) onChange([...uses, { supplyId: lot.id, quantity: lot.unit === "ml" ? lot.quantity : 1 }]);
      }}>
        <option value="">Выберите запас</option>
        {choices.map(lot => <option key={lot.id} value={lot.id}>
          {lot.name} · {formatSupplyQuantity(lot)} · {SUPPLY_LOCATIONS[lot.location]} · {formatDateRu(lot.purchaseDate, 0)}
        </option>)}
      </select>
    </label>}
  </>;
}

export function VisitWorks({ works, existingLogs, onChange }: {
  works: WorkOrderLine[]; existingLogs?: ServiceMapLog[]; onChange: (works: WorkOrderLine[]) => void;
}) {
  const { calendar, open, parts, items, issues, history } = useVisitTargets();
  const stock = useSuppliesQuery();
  const map = useServiceMapQuery();
  const { manageCar } = useGarageAccess();
  const { bmwClub } = useModuleFeatures();
  const club = useBmwClubQuery(bmwClub && manageCar && works.some(work => !!work.priceBreakdown));
  const supplement = works.some(work => work.serviceLogId != null);
  const positions = useMemo(() => partHistories(history ?? [], null).map(row => row.current), [history]);
  const queries = [["План ТО", calendar], ["Проблемы", open], ["Склад", stock], ["Артикулы", parts]] as const;
  return <div className="own-stack">
    <h3>Выполненные работы</h3>
    <p className="own-note">{supplement
      ? "Бот уже записал работы и обновил сроки связанных дел ТО. Дополните записи, сроки повторно не сдвинутся."
      : "Проверьте строки перед записью в журнал. Цены работ и деталей сохранятся для сравнения. Платёж останется один."}</p>
    {queries.map(([name, query]) => query.isError && <div key={name} className="own-row" role="alert">
      <span className="own-error">{name} · не удалось загрузить</span>
      <button type="button" onClick={() => void query.refetch()}>Повторить</button>
    </div>)}
    {works.map((work, index) => {
      const recorded = work.serviceLogId != null;
      const log = existingLogs?.find(entry => entry.id === work.serviceLogId);
      const title = log?.title ?? work.title;
      const amount = recorded ? log?.amountKopecks : work.amountKopecks;
      const maintenanceId = recorded ? log?.maintenanceItemId : work.maintenanceItemId;
      const zone = recorded
        ? map.data?.assignments.find(entry => entry.target === "log" && entry.id === work.serviceLogId)?.zones[0]
        : work.zones?.[0];
      const change = (patch: Partial<WorkOrderLine>) => onChange(replace(works, index, patch));
      const others = works.filter((_, i) => i !== index);
      const linked = issues.find(issue => issue.id === work.issueId)?.maintenanceItemId;
      const availableItems = items.filter(item => (!linked || linked === item.id)
        && !others.some(other => other.maintenanceItemId === item.id));
      const availableIssues = issues.filter(issue => (!maintenanceId || !issue.maintenanceItemId
        || issue.maintenanceItemId === maintenanceId) && !others.some(other => other.issueId === issue.id));
      const match = linked ?? suggestWork(title, availableItems);
      const issueMatch = suggestWork(title, availableIssues);
      const item = availableItems.find(item => item.id === maintenanceId);
      const issue = availableIssues.find(issue => issue.id === work.issueId);
      return <WorkDetails key={recorded ? "log-" + work.serviceLogId : index} expanded={index === 0 || !title}>
        <summary>{index + 1}. {title || "Новая работа"}
          {!!amount && " · " + formatWrappableKopecks(amount)}
          <span className="own-note">{[
            item && (recorded ? "ТО «" : "обновить ТО «") + item.title + "»",
            issue && "закрыть проблему «" + issue.title + "»",
            bmwClub && work.priceBreakdown?.share && "цена для BMW Club",
            work.parts?.length && "деталей " + work.parts.length, work.supplies?.length && "списаний " + work.supplies.length,
          ].filter(Boolean).map(label => " · " + label)}</span>
        </summary>
        <div className="own-stack">
          {!recorded && <>
            <label>Название работы
              <input required pattern=".*\S.*" maxLength={120} value={work.title} placeholder="Замена масла"
                ref={node => { node?.setCustomValidity(work.title.length > 120 ? "Сократите название до 120 символов." : ""); }}
                onChange={e => change({ title: e.target.value, priceBreakdown: work.priceBreakdown &&
                  splitPrice(amount ?? 0, "", work.priceBreakdown.laborKopecks) })} />
            </label>
            <NumberField label="Стоимость работы с деталями, ₽" value={work.amountKopecks} required={!!work.priceBreakdown}
              onChange={amountKopecks => change({ amountKopecks, priceBreakdown: work.priceBreakdown &&
                splitPrice(amountKopecks ?? 0, work.priceBreakdown.operation, work.priceBreakdown.laborKopecks) })} />
          </>}
          <OperationPrice title={title} amount={amount ?? 0} value={work.priceBreakdown} parts={work.parts} club={club} bmwClub={bmwClub}
            duplicate={others.some(other => other.priceBreakdown?.share && other.priceBreakdown.operation === work.priceBreakdown?.operation)}
            onChange={priceBreakdown => change({ priceBreakdown })} />
          {!recorded && <>
            <Zone zone={zone} onChange={zone => change({ zones: zone ? [zone] : undefined })} />
            <LinkTarget label="Обновить срок ТО" empty="Без изменений" targets={availableItems}
              value={work.maintenanceItemId} match={match} linked={!!linked}
              onChange={maintenanceItemId => change({ maintenanceItemId })} />
          </>}
          <LinkTarget label="Закрыть проблему" empty="Не закрывать" targets={availableIssues}
            value={work.issueId} match={issueMatch} onChange={issueId => change({ issueId })} />
          {history && <VisitParts parts={work.parts ?? []} zone={zone} positions={positions}
            onChange={parts => change({ parts, priceBreakdown: work.priceBreakdown && { ...work.priceBreakdown, share: false } })} />}
          <VisitSupplies uses={work.supplies ?? []} stock={stockForWork(stock.data?.items ?? [], works, index)}
            onChange={supplies => change({ supplies })} />
          {!supplement && works.length > 1 && <button type="button" className="own-danger"
            onClick={() => onChange(others)}>Убрать работу</button>}
        </div>
      </WorkDetails>;
    })}
    {!supplement && works.length < 100 && <button type="button" onClick={() => onChange([...works, { title: "" }])}>Добавить работу</button>}
  </div>;
}
