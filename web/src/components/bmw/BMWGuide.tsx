import { useMemo, useRef, useState, type ReactNode } from "react";
import type { CarResponse, InspectionTemplateInput } from "@shared/types";
import { useCarPassportQuery } from "../../lib/queries.ts";
import {
  applies, byChassis, engines, generations, issues, matches, suggestBMW,
  transmissions, variantId, variants, variantText, type Issue, type Variant,
} from "../../lib/bmw-guide.ts";
import { DraggableSheet } from "../DraggableSheet.tsx";
import { ChevronRightIcon, Icon, SearchIcon } from "../Icons.tsx";
import { ZoneSymbol } from "./ZoneSymbol.tsx";
import "./BMWGuide.css";

type Props = {
  car: CarResponse;
  section?: "engine" | "transmission";
  onClose: () => void;
  onInspect?: (draft: InspectionTemplateInput) => void;
};
const pages = { models: "Модели", units: "Агрегаты", issues: "Слабые места" };
type Page = keyof typeof pages;
const examples = ["G28", "G20", "F30", "G30", "G05", "E90"];
const indexed = variants.map(row => ({ row, text: variantText(row) }));
const join = (...values: (string | undefined)[]) => values.filter(Boolean).join(" · ");

function Link({ href, children }: { href: string; children?: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children ?? new URL(href).hostname.replace(/^www\./, "")}</a>;
}

function Entry({ label, title, children, icon }: {
  label: string; title: string; children: ReactNode; icon?: Props["section"];
}) {
  return (
    <details className="bmw-entry">
      <summary>
        {icon && <ZoneSymbol zone={icon} />}
        <span><small>{label}</small><strong>{title}</strong></span>
        <ChevronRightIcon size={14} />
      </summary>
      <div className="bmw-copy">{children}</div>
    </details>
  );
}

function ModelCard({ row }: { row: Variant }) {
  const gen = byChassis.get(row.chassis)!;
  return (
    <div className="bmw-spec">
      <div className="bmw-metrics">
        <span>Кузов<b>{row.chassis}</b></span>
        <span>Мотор<b>{row.engine}</b></span>
        <span>Привод<b>{row.drive || "—"}</b></span>
      </div>
      <details>
        <summary>Характеристики и источники <ChevronRightIcon /></summary>
        <div className="bmw-copy">
          <p>{gen.body}. Годы поколения — {gen.from}{gen.to ? "–" + gen.to : " и далее"}.</p>
          <p>{join(row.market, row.gearbox ? "Варианты КПП — " + row.gearbox : "Коробка не уточнена")}</p>
          {row.specification && <p>{row.specification}</p>}
          <small>Пример комплектации. Сверьте рынок, месяц выпуска и версию по документам машины.</small>
          <div className="bmw-sources">
            <Link href={gen.url}>Кузов</Link><Link href={row.url}>Модификация</Link>
            {row.gearboxUrl && <Link href={row.gearboxUrl}>Спецификация</Link>}
          </div>
        </div>
      </details>
    </div>
  );
}

function Problem({ item, selected, toggle }: { item: Issue; selected: boolean; toggle?: () => void }) {
  return (
    <Entry title={item.title} label={join(item.system, item.official ? item.source.split(" · ")[0] : "Практика")}>
      <small>{join(item.chassis.join(", "), item.engines.join(", "))}</small>
      <p>{item.scope}</p>
      <h4>Как проявляется</h4>
      <p>{item.symptoms}</p>
      <h4>Возможная причина</h4>
      <p>{item.description}</p>
      <h4>Что уточнить в сервисе</h4>
      <p>{item.check}</p>
      <Link href={item.url}>{item.source}</Link>
      {toggle && <button type="button" className="bmw-pick" aria-pressed={selected} onClick={toggle}>
        <Icon name={selected ? "check" : "checklist"} size={18} />
        {selected ? "В чек-листе · убрать" : "Добавить в чек-лист"}
      </button>}
    </Entry>
  );
}

export default function BMWGuide({ car, section, onClose, onInspect }: Props) {
  const passport = useCarPassportQuery(true);
  const hint = useMemo(() => suggestBMW(car.name, car.spec, passport.data?.vin), [car.name, car.spec, passport.data?.vin]);
  // Undefined follows the profile. Null is an explicit switch to the full catalog.
  const [manual, setManual] = useState<Variant | null>();
  const row = manual === undefined ? hint.selected : manual ?? undefined;
  const [active, setActive] = useState<Page>();
  const page = active ?? (row || section ? "units" : "models");
  const [search, setSearch] = useState<string>();
  const query = search ?? (page === "models" ? hint.search : "");
  const [limit, setLimit] = useState(24);
  const [picked, setPicked] = useState<Issue[]>([]);
  const [unit, setUnit] = useState(section);
  const [selectedYear, setSelectedYear] = useState<number>();
  const year = selectedYear ?? (row === hint.selected ? hint.year : undefined);
  const top = useRef<HTMLDivElement>(null);
  const generation = row && byChassis.get(row.chassis);

  function switchPage(next: Page, text = "") {
    setActive(next);
    setSearch(text);
    setLimit(24);
    setUnit(undefined);
    top.current?.parentElement?.scrollTo(0, 0);
  }
  function select(next: Variant | null) {
    if (row !== next) {
      setSelectedYear(undefined);
      setPicked([]);
    }
    setManual(next);
    switchPage(next ? "units" : "models");
  }

  const modelList = useMemo(() => page === "models" ? indexed.filter(({ text }) => matches(text, query)) : [], [page, query]);
  const motors = page === "units" && unit !== "transmission" ? engines.filter(e =>
    (!row || row.engine === e.code) && matches(join(e.code, e.fuel, e.layout, e.description, e.volume), query)) : [];
  const parts = page === "units" && unit !== "engine" ? transmissions.filter(t =>
    (!row || applies(t, row, year)) && matches(join(t.title, t.scope, t.description, ...t.engines, ...t.chassis), query)) : [];
  const problems = page === "issues" ? issues.filter(i => (!row || applies(i, row, year)) &&
    matches(join(i.title, i.system, i.symptoms, i.scope, i.description, i.source, ...i.chassis, ...i.engines), query)) : [];
  const count = modelList.length + motors.length + parts.length + problems.length;
  function resetResults() {
    if (query || unit) {
      switchPage(page);
    } else {
      select(null);
      switchPage(page);
    }
  }
  const selectedIssues = picked.filter(item => !row || applies(item, row, year));
  const inspect = onInspect && selectedIssues.length > 0 && (
    <button className="sheet-primary-btn" type="button" onClick={() => onInspect({
      name: "Осмотр BMW" + (row ? " · " + row.chassis + " " + row.model : ""),
      items: selectedIssues.map(item => item.title),
    })}>Создать чек-лист · {selectedIssues.length}</button>
  );

  return (
    <DraggableSheet open formLayout focusOnOpen title="Справочник" onClose={onClose}
      leftAction={<button className="sheet-nav-btn" type="button" onClick={onClose}>Закрыть</button>}
      rightAction={row ? <button className="sheet-nav-btn" type="button" onClick={() => select(null)}>Все BMW</button>
        : hint.selected && <button className="sheet-nav-btn" type="button" onClick={() => select(hint.selected!)}>Моя BMW</button>}
      bottomAction={inspect}>
      <div ref={top} className="bmw-guide">
        <header>
          <div>
            <small>{row ? join(row.chassis, row.market) : "2006 — 2026"}</small>
            <h3>{row ? "BMW " + row.model : "Все BMW"}</h3>
          </div>
          {row && generation ? (
            <select aria-label="Год выпуска" value={year || 0} onChange={e => {
              setSelectedYear(Number(e.target.value));
            }}>
              <option value="0">Год</option>
              {Array.from({ length: (generation.to ?? 2026) - Math.max(generation.from, 2006) + 1 },
                (_, i) => <option key={i}>{(generation.to ?? 2026) - i}</option>)}
            </select>
          ) : <span className="bmw-total">{generations.length} кузовов</span>}
        </header>
        <div className="bmw-tabs" role="group" aria-label="Раздел справочника">
          {(Object.keys(pages) as Page[]).map(id => (
            <button type="button" key={id} aria-pressed={page === id}
              onClick={() => switchPage(id, id === "models" && row ? row.chassis : "")}>{pages[id]}</button>
          ))}
        </div>
        <div className="bmw-search">
          <SearchIcon size={19} />
          <input type="search" aria-label="Поиск в справочнике" autoComplete="off" spellCheck={false}
            value={query} placeholder={page === "models" ? "Кузов, модель или мотор" : page === "issues" ? "Симптом или узел" : "Агрегат или индекс"}
            onChange={e => { setSearch(e.target.value); setLimit(24); }} />
          {query && <button aria-label="Очистить поиск" type="button" onClick={() => setSearch("")}><Icon name="close" size={16} /></button>}
        </div>
        {page === "models" && !query && <div className="bmw-chips">
          {examples.map(code => <button key={code} type="button" onClick={() => setSearch(code)}>{code}</button>)}
        </div>}
        {page === "units" && row && !query && <ModelCard key={variantId(row)} row={row} />}
        {page === "units" && <div className="bmw-chips">
          {(["engine", "transmission"] as const).map(key => (
            <button key={key} type="button" aria-pressed={unit === key} onClick={() => setUnit(unit === key ? undefined : key)}>
              {key === "engine" ? "Двигатели" : "Трансмиссия"}
            </button>
          ))}
        </div>}
        {page === "issues" && <small className="bmw-note">
          {row ? "Подборка по кузову и мотору. " : "Показаны все модели. "}
          Сверьте сроки, рынок и VIN в источнике. Совпадение симптомов не подтверждает поломку.
        </small>}
        <div className="bmw-result" role="status">{page === "models" ? "Модификации" : "Материалы"} · {count}</div>
        <div className="bmw-list" key={page}>
          {modelList.slice(0, limit).map(({ row: v }) => {
            const gen = byChassis.get(v.chassis)!;
            return <button key={variantId(v)} type="button" className="bmw-option" onClick={() => select(v)}>
              <b>{v.chassis}</b>
              <span><strong>{v.model} · {v.engine}</strong>
                <small>{gen.body} · {gen.from}{gen.to ? "–" + gen.to : "+"}</small></span>
              <ChevronRightIcon size={14} />
            </button>;
          })}
          {motors.map(e => <Entry key={e.code} icon="engine" title={join(e.code, row?.volume ?? (!row && e.volume !== "—" ? e.volume : undefined))}
            label={join(e.fuel, e.layout)}>
            {row && e.volume !== "—" && <small>Объём в семействе {e.code} — {e.volume}</small>}
            <p>{e.description}</p>
            <Link href={e.url} />
            <button type="button" className="bmw-pick" onClick={() => switchPage("models", e.code)}>Модели с {e.code}</button>
          </Entry>)}
          {parts.map(t => <Entry key={t.id} icon="transmission" title={t.title} label={row ? "Трансмиссия" : t.chassis.join(" · ")}>
            <p>{t.scope}</p><p>{t.description}</p><small>{t.check}</small><Link href={t.url} />
          </Entry>)}
          {problems.map(i => <Problem key={i.id} item={i} selected={picked.includes(i)}
            toggle={onInspect ? () => setPicked(list => list.includes(i) ? list.filter(p => p !== i) : [...list, i]) : undefined} />)}
        </div>
        {!count && <div className="bmw-empty">
          <strong>{query ? "Совпадений нет" : "Для этой версии пока нет материалов"}</strong>
          <button type="button" onClick={resetResults}>
            {query || unit ? "Сбросить фильтры" : "Показать все BMW"}
          </button>
        </div>}
        {modelList.length > limit && <button className="bmw-more" type="button" onClick={() => setLimit(limit + 40)}>Показать ещё</button>}
      </div>
    </DraggableSheet>
  );
}
