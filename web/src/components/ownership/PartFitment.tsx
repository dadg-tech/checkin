import { ShopLink } from "../ShopLinks.tsx";
import { useEffect, useMemo, useState } from "react";
import type { CarResponse, PartCandidate, PartCandidateInput, PartPosition, ServiceMapLog } from "@shared/types";
import { formatDateRu } from "../../lib/date.ts";
import { matchesPart, partPositionKey, partPositionLabel, type PartHistory } from "../../lib/parts.ts";
import { partsCatalog, searchPartsCatalog, type CatalogResult, type PartsCatalog, type VehicleFacts } from "../../lib/parts-catalog.ts";
import { zoneNames } from "../../lib/service-map.ts";
import { CopySku, PartSummary } from "./PartSummary.tsx";

interface Props {
  car: Pick<CarResponse, "id" | "name">;
  position: PartPosition;
  history?: PartHistory;
  logs: Map<number, ServiceMapLog>;
  onOpenServiceLog: (log: ServiceMapLog) => void;
  catalog?: PartsCatalog | null;
  vehicle?: VehicleFacts;
  saved: PartCandidate[];
  onSave?: (candidate: PartCandidateInput) => void;
  busy: boolean;
}

// Reset inputs and results synchronously, including while a previous source is still responding.
export function PartFitment(props: Props) {
  return <PositionSearch key={props.car.id + "/" + partPositionKey(props.position)} {...props} />;
}

function CatalogEvidence({ row }: { row: CatalogResult }) {
  return <>
    <p className="own-note">{row.source} · {formatDateRu(row.asOf, 0)}</p>
    {row.status === "conflict" ? <strong className="own-error">Конфликт · {row.conflicts.join(", ")}</strong>
      : <strong>{row.status === "verified" ? "Совместимость подтверждена" : "Совместимость не проверена"}</strong>}
    {row.missing.length > 0 && <p>Проверьте · {row.missing.join(", ")}</p>}
    <details>
      <summary>Применимость и основание</summary>
      <ul>{row.restrictions.map(item => <li key={item}>{item}</li>)}</ul>
      {row.matched.length > 0 && <p>Совпали · {row.matched.join(", ")}</p>}
    </details>
  </>;
}

function useCatalogResults(catalog: PartsCatalog | null, position: PartPosition, sku: string, manufacturer: string, vehicle?: VehicleFacts) {
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => ({ catalog, position, sku, manufacturer, vehicle, attempt }),
    [catalog, position, sku, manufacturer, vehicle, attempt]);
  const [result, setResult] = useState<{ request: typeof request; items: CatalogResult[]; error?: string }>();
  useEffect(() => {
    if (!request.catalog) return;
    const source = request.catalog;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const { position, sku, manufacturer, vehicle } = request;
        const items = await searchPartsCatalog(source, { position, sku, manufacturer }, signal, vehicle);
        if (!signal.aborted) setResult({ items, request });
      } catch (error) {
        if (!signal.aborted) setResult({ items: [], request, error: error instanceof Error ? error.message : "Каталог недоступен." });
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [request]);
  return { response: result?.request === request ? result : undefined, retry: () => setAttempt(n => n + 1) };
}

function PositionSearch({ car, position, history, logs, onOpenServiceLog, catalog = partsCatalog, vehicle, saved, onSave, busy }: Props) {
  const [sku, setSku] = useState("");
  const [manufacturer, setManufacturer] = useState("");
  const [manual, setManual] = useState(false);
  const [url, setUrl] = useState("");
  const { response, retry } = useCatalogResults(catalog, position, sku, manufacturer, vehicle);

  const installations = history ? [
    { part: history.current, distanceKm: history.distanceKm },
    ...history.previous,
  ].filter(({ part }) => matchesPart(part, sku, manufacturer)) : [];
  const inPlan = (item: Pick<PartCandidateInput, "sku" | "manufacturer">) => saved.some(candidate =>
    partPositionKey(candidate) === partPositionKey(position)
    && candidate.sku === item.sku && (candidate.manufacturer ?? "") === (item.manufacturer ?? ""));
  const hasConflict = (item: Pick<PartCandidateInput, "sku" | "manufacturer">) => response?.items.some(row =>
    row.status === "conflict" && row.sku === item.sku && row.manufacturer === item.manufacturer);
  function saveButton(item: Pick<PartCandidateInput, "sku" | "manufacturer" | "purchaseUrl">) {
    if (hasConflict(item)) return <span className="own-error">Конфликт с данными каталога</span>;
    if (!onSave) return null;
    const added = inPlan(item);
    return <button type="button" className="own-primary" disabled={busy || added}
      onClick={() => onSave({ ...position, sku: item.sku, manufacturer: item.manufacturer, purchaseUrl: item.purchaseUrl })}>
      {added ? "Уже в плане" : "В план покупки"}
    </button>;
  }
  const candidate = { ...position, sku: sku.trim(), manufacturer: manufacturer.trim(), purchaseUrl: url.trim() };
  return <>
    <header>
      <p className="own-note">{car.name} · {zoneNames[position.zone]}</p>
      <h3>{partPositionLabel(position)}</h3>
    </header>
    <div className="part-fields">
      <label>Артикул
        <input type="search" maxLength={80} value={sku} placeholder="Все номера" disabled={busy}
          onChange={event => { setSku(event.target.value); setUrl(""); }} />
      </label>
      <label>Производитель
        <input type="search" maxLength={80} value={manufacturer} placeholder="Все марки" disabled={busy}
          onChange={event => { setManufacturer(event.target.value); setUrl(""); }} />
      </label>
    </div>
    {onSave && (manual ? <form className="own-card own-stack" onSubmit={event => {
      event.preventDefault();
      if (candidate.sku && !inPlan(candidate) && !hasConflict(candidate) && !busy) onSave(candidate);
    }}>
      <h3>Добавить вручную</h3>
      <p className="part-code">{candidate.sku ? [candidate.manufacturer, candidate.sku].filter(Boolean).join(" · ") : "Введите артикул выше."}</p>
      <label>Ссылка на товар
        <input type="url" maxLength={2048} value={url} placeholder="Необязательно" disabled={busy}
          onChange={event => setUrl(event.target.value)} />
      </label>
      {hasConflict(candidate) ? <p className="own-error">Конфликт с данными каталога</p>
        : <p className="own-note">Совместимость не проверена. Сверьте модификацию, комплектацию, дату выпуска и коды опций.</p>}
      <div className="own-actions">
        <button type="submit" className="own-primary" disabled={busy || !candidate.sku || inPlan(candidate) || hasConflict(candidate)}>
          {inPlan(candidate) ? "Уже в плане" : "Сохранить в план"}
        </button>
        <button type="button" disabled={busy} onClick={() => setManual(false)}>Отмена</button>
      </div>
    </form> : <button type="button" onClick={() => setManual(true)}>Добавить вручную</button>)}

    <section className="own-stack" aria-label="Ставили на эту машину">
      <h3>Ставили на эту машину</h3>
      {!!history && <p className="own-note">По журналу работ. Установка не подтверждает совместимость. Сверьте модификацию, комплектацию, дату выпуска и коды опций.</p>}
      {!installations.length && <p className="own-note">{history ? "Совпадений нет" : "Установок для этой позиции пока нет."}</p>}
      {installations.map(({ part, distanceKm }) => <article key={part.id} className="own-card own-stack">
        <span className="own-note">{part === history?.current ? "Последняя известная установка" : "Прошлая установка"}</span>
        <PartSummary part={part} previous={part !== history?.current} distanceKm={distanceKm}
          log={logs.get(part.serviceLogId)} onOpenServiceLog={onOpenServiceLog} />
        <div className="own-actions">
          {saveButton(part)}
          <CopySku sku={part.sku} />
          <ShopLink href={part.purchaseUrl}>Купить снова ↗</ShopLink>
        </div>
      </article>)}
    </section>

    {catalog && !response && <p role="status">Ищем в каталоге…</p>}
    {response?.error && <p role="status" className="own-error">{response.error}{" "}
      <button type="button" onClick={retry}>Повторить поиск</button>
    </p>}
    {(["original", "analog"] as const).map(kind => {
      const items = response?.items.filter(row => row.kind === kind) ?? [];
      return <section className="own-stack" key={kind}>
        <h3>{kind === "original" ? "Оригинал по каталогу" : "Аналоги"}</h3>
        {!catalog && <p className="own-note">Источник не подключён</p>}
        {response && !items.length && <p className="own-note">{response.error ? "Нет данных" : "Совпадений нет"}</p>}
        {items.map((row, i) => <article key={i} className="own-card own-stack">
          <strong className="part-code">{row.manufacturer} · {row.sku}</strong>
          <CatalogEvidence row={row} />
          <div className="own-actions">
            {row.status !== "conflict" && saveButton({ ...row, purchaseUrl: "" })}
            <CopySku sku={row.sku} />
          </div>
        </article>)}
      </section>;
    })}
  </>;
}
