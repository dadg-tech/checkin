import "../../styles/records.css";
import "../../styles/secondary.css";
import { language, t } from "../../lib/i18n.ts";
import { useOptionalWorkspaceSession } from "../../lib/workspace-session.ts";
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { CarResponse, InspectionTemplateInput } from "@shared/types";
import { useCarPassportQuery } from "../../lib/queries.ts";
import {
  applies, guideReference, matches, suggestBMW,
  variantDetails, variantId, variants, variantText, type Issue, type Variant,
} from "../../lib/bmw-guide.ts";
import { Sheet } from "../../ui/Sheet.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { ZoneSymbol } from "./ZoneSymbol.tsx";
import "./BMWGuide.css";

type Props = {
  car: CarResponse;
  section?: "engine" | "transmission";
  onClose: () => void;
  onInspect?: (draft: InspectionTemplateInput) => void;
};
const pages = { models: t("BMWGuide.models"), units: t("BMWGuide.powertrain"), issues: t("BMWGuide.commonIssues") };
type Page = keyof typeof pages;
const examples = ["G28", "G20", "F30", "G30", "G05", "E90"];
const join = (...values: (string | undefined)[]) => values.filter(Boolean).join(" · ");

const { byChassis, engines, transmissions, issues } = guideReference(language);
const indexed = variants.map(row => ({ row, text: variantText(row, language) }));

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
        <Icon name="next" size={14} weight="bold" />
      </summary>
      <div className="bmw-copy grid gap-2">{children}</div>
    </details>
  );
}

function ModelCard({ row }: { row: Variant }) {
  const gen = byChassis.get(row.chassis)!;
  const { drive, market, gearbox, specification } = variantDetails(row, language);
  return (
    <div className="bmw-spec">
      <div className="bmw-metrics">
        <span>{t("BMWGuide.chassis")}<b>{row.chassis}</b></span>
        <span>{t("BMWGuide.engine")}<b>{row.engine}</b></span>
        <span>{t("BMWGuide.drivetrain")}<b>{drive || "—"}</b></span>
      </div>
      <details>
        <summary>{t("BMWGuide.specificationsAndSources")}<Icon name="next" size={12} weight="bold" /></summary>
        <div className="bmw-copy grid gap-2">
          <p>{gen.body}{t("BMWGuide.generationYears")}{gen.from}{gen.to ? "–" + gen.to : t("BMWGuide.onward")}.</p>
          <p>{join(market, gearbox ? t("BMWGuide.gearboxOptions") + gearbox : t("BMWGuide.gearboxUnspecified"))}</p>
          {specification && <p>{specification}</p>}
          <small>{t("BMWGuide.exampleConfigurationCheckTheMarketProductionMonthAnd")}</small>
          <div className="bmw-sources flex flex-wrap">
            <Link href={gen.url}>{t("BMWGuide.chassis")}</Link><Link href={row.url}>{t("BMWGuide.variant")}</Link>
            {row.gearboxUrl && <Link href={row.gearboxUrl}>{t("BMWGuide.specification")}</Link>}
          </div>
        </div>
      </details>
    </div>
  );
}

function Problem({ item, selected, toggle }: { item: Issue; selected: boolean; toggle?: () => void }) {
  return (
    <Entry title={item.title} label={join(item.system, item.official ? item.source.split(" · ")[0] : t("BMWGuide.practicalChecks"))}>
      <small>{join(item.chassis.join(", "), item.engines.join(", "))}</small>
      <p>{item.scope}</p>
      <h4>{t("BMWGuide.symptoms")}</h4>
      <p>{item.symptoms}</p>
      <h4>{t("BMWGuide.possibleCause")}</h4>
      <p>{item.description}</p>
      <h4>{t("BMWGuide.whatToAskTheMechanic")}</h4>
      <p>{item.check}</p>
      <Link href={item.url}>{item.source}</Link>
      {toggle && <button type="button" className="bmw-pick" aria-pressed={selected} onClick={toggle}>
        <Icon name={selected ? "check" : "checklist"} size={18} />
        {selected ? t("BMWGuide.onChecklistRemove") : t("BMWGuide.addToChecklist")}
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
  const compact = useOptionalWorkspaceSession()?.platform === "mobile";
  const [unit, setUnit] = useState(section);
  const [selectedYear, setSelectedYear] = useState<number>();
  const year = selectedYear ?? (row === hint.selected ? hint.year : undefined);
  const top = useRef<HTMLDivElement>(null);
  const generation = row && byChassis.get(row.chassis);
  const details = row && variantDetails(row, language);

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
      name: t("BMWGuide.bmwInspection") + (row ? " · " + row.chassis + " " + row.model : ""),
      items: selectedIssues.map(item => item.title),
    })}>{t("BMWGuide.createChecklist")}{selectedIssues.length}</button>
  );

  return (
    <Sheet open formLayout focusOnOpen title={t("BMWGuide.guide")} onClose={onClose}
      rightAction={<button className="sheet-nav-btn" type="button" onClick={onClose}>{t("BMWGuide.close")}</button>}
      leftAction={row ? <button className="sheet-nav-btn" type="button" onClick={() => select(null)}>{t("BMWGuide.allBMWs")}</button>
        : hint.selected && <button className="sheet-nav-btn" type="button" onClick={() => select(hint.selected!)}>{t("BMWGuide.myBMW")}</button>}
      bottomAction={inspect}>
      <div ref={top} className="bmw-guide">
        <header>
          <div>
            <small>{row ? join(row.chassis, details?.market) : "2006 — 2026"}</small>
            <h3>{row ? "BMW " + row.model : t("BMWGuide.allBMWs")}</h3>
          </div>
          {row && generation ? (
            <select aria-label={t("BMWGuide.modelYear")} value={year || 0} onChange={e => {
              setSelectedYear(Number(e.target.value));
            }}>
              <option value="0">{t("BMWGuide.year")}</option>
              {Array.from({ length: (generation.to ?? 2026) - Math.max(generation.from, 2006) + 1 },
                (_, i) => <option key={i}>{(generation.to ?? 2026) - i}</option>)}
            </select>
          ) : <span className="bmw-total whitespace-nowrap">{byChassis.size}{t("BMWGuide.chassisCodes")}</span>}
        </header>
        <div className="bmw-tabs relative grid" role="group" aria-label={t("BMWGuide.guideSection")}>
          {(Object.keys(pages) as Page[]).map(id => (
            <button type="button" key={id} aria-pressed={page === id}
              onClick={() => switchPage(id, id === "models" && row ? row.chassis : "")}>{pages[id]}</button>
          ))}
        </div>
        <div className="bmw-search flex items-center">
          <Icon name="search" size={18} />
          <input type="search" aria-label={t("BMWGuide.searchTheGuide")} autoComplete="off" spellCheck={false}
            value={query} placeholder={page === "models" ? t("BMWGuide.chassisModelOrEngine") : page === "issues" ? t("BMWGuide.symptomOrSystem") : t("BMWGuide.componentOrCode")}
            onChange={e => { setSearch(e.target.value); setLimit(24); }} />
          {query && <button aria-label={t("BMWGuide.clearSearch")} type="button" onClick={() => setSearch("")}><Icon name="close" size={16} /></button>}
        </div>
        {page === "models" && !query && <div className="bmw-chips flex flex-wrap gap-1.5">
          {examples.map(code => <button key={code} type="button" onClick={() => setSearch(code)}>{code}</button>)}
        </div>}
        {page === "units" && row && !query && <ModelCard key={variantId(row)} row={row} />}
        {page === "units" && !compact && <div className="bmw-chips flex flex-wrap gap-1.5">
          {(["engine", "transmission"] as const).map(key => (
            <button key={key} type="button" aria-pressed={unit === key} onClick={() => setUnit(unit === key ? undefined : key)}>
              {key === "engine" ? t("BMWGuide.engines") : t("BMWGuide.transmission")}
            </button>
          ))}
        </div>}
        {page === "issues" && <small className="bmw-note">
          {row ? t("BMWGuide.filteredByChassisAndEngine") : t("BMWGuide.showingAllModels")}
          {t("BMWGuide.verifyProductionDatesMarketAndVINAgainstThe")}
        </small>}
        <div className="bmw-result" role="status">{page === "models" ? t("BMWGuide.variants") : t("BMWGuide.articles")} · {count}
          {compact && page === "units" && <select aria-label={t("BMWGuide.powertrain")} value={unit ?? ""}
            onChange={event => {
              const value = event.target.value;
              setUnit(value === "engine" || value === "transmission" ? value : undefined);
            }}>
            <option value="">{t("JournalTab.all")}</option>
            <option value="engine">{t("BMWGuide.engines")}</option>
            <option value="transmission">{t("BMWGuide.transmission")}</option>
          </select>}
        </div>
        <div className="bmw-list" key={page}>
          {modelList.slice(0, limit).map(({ row: v }) => {
            const gen = byChassis.get(v.chassis)!;
            return <button key={variantId(v)} type="button" className="bmw-option" onClick={() => select(v)}>
              <b>{v.chassis}</b>
              <span><strong>{v.model} · {v.engine}</strong>
                <small>{gen.body} · {gen.from}{gen.to ? "–" + gen.to : "+"}</small></span>
              <Icon name="next" size={14} weight="bold" />
            </button>;
          })}
          {motors.map(e => <Entry key={e.code} icon="engine" title={join(e.code, details?.volume ?? (!row && e.volume !== "—" ? e.volume : undefined))}
            label={join(e.fuel, e.layout)}>
            {row && e.volume !== "—" && <small>{t("BMWGuide.displacementsInTheFamily")}{e.code} — {e.volume}</small>}
            <p>{e.description}</p>
            <Link href={e.url} />
            <button type="button" className="bmw-pick" onClick={() => switchPage("models", e.code)}>{t("BMWGuide.modelsWith")}{e.code}</button>
          </Entry>)}
          {parts.map(part => <Entry key={part.id} icon="transmission" title={part.title} label={row ? t("BMWGuide.transmission") : part.chassis.join(" · ")}>
            <p>{part.scope}</p><p>{part.description}</p><small>{part.check}</small><Link href={part.url} />
          </Entry>)}
          {problems.map(i => <Problem key={i.id} item={i} selected={picked.includes(i)}
            toggle={onInspect ? () => setPicked(list => list.includes(i) ? list.filter(p => p !== i) : [...list, i]) : undefined} />)}
        </div>
        {!count && <div className="bmw-empty grid gap-1.5">
          <strong>{query ? t("BMWGuide.noMatches") : t("BMWGuide.noArticlesForThisVersionYet")}</strong>
          <button type="button" onClick={resetResults}>
            {query || unit ? t("BMWGuide.resetFilters") : t("BMWGuide.showAllBMWs")}
          </button>
        </div>}
        {modelList.length > limit && <button className="bmw-more" type="button" onClick={() => setLimit(limit + 40)}>{t("BMWGuide.showMore")}</button>}
      </div>
    </Sheet>
  );
}
