import { displayCarName } from "../../lib/car-name.ts";
import { t } from '../../lib/i18n.ts';
import { AutodocLink, ShopLink } from "../ShopLinks.tsx";
import { useEffect, useMemo, useState } from "react";
import type { CarResponse, PartCandidate, PartCandidateInput, PartPosition, ServiceMapLog } from "@shared/types";
import { formatDateRu } from "../../lib/date.ts";
import { matchesPart, partPositionKey, partPositionLabel, type PartHistory } from "../../lib/parts.ts";
import { partsCatalog, searchPartsCatalog, type CatalogResult, type PartsCatalog, type VehicleFacts } from "../../lib/parts-catalog.ts";
import { zoneNames } from "../../lib/service-map.ts";
import { AUTODOC_VIN_CATALOG_URL } from "../../lib/shop-links.ts";
import { CopySku, PartSummary } from "./PartSummary.tsx";

interface Props {
  car: Pick<CarResponse, "id" | "name">;
  position: PartPosition;
  initialSku?: string;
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
    {row.status === "conflict" ? <strong className="own-error">{t("PartFitment.conflict")} {row.conflicts.join(", ")}</strong>
      : <strong>{row.status === "verified" ? t("PartFitment.compatibilityConfirmed") : t("PartFitment.compatibilityUnverified")}</strong>}
    {row.missing.length > 0 && <p>{t("PartFitment.check")} {row.missing.join(", ")}</p>}
    <details>
      <summary>{t("PartFitment.fitmentAndSupportingInformation")}</summary>
      <ul>{row.restrictions.map(item => <li key={item}>{item}</li>)}</ul>
      {row.matched.length > 0 && <p>{t("PartFitment.matched")} {row.matched.join(", ")}</p>}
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
        if (!signal.aborted) setResult({ items: [], request, error: error instanceof Error ? error.message : t("PartFitment.catalogUnavailable") });
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [request]);
  return { response: result?.request === request ? result : undefined, retry: () => setAttempt(n => n + 1) };
}

function PositionSearch({ car, position, initialSku, history, logs, onOpenServiceLog, catalog = partsCatalog, vehicle, saved, onSave, busy }: Props) {
  const [sku, setSku] = useState(initialSku ?? "");
  const [manufacturer, setManufacturer] = useState("");
  const [manual, setManual] = useState(initialSku !== undefined);
  const [url, setUrl] = useState("");
  const { response, retry } = useCatalogResults(catalog, position, sku, manufacturer, vehicle);

  const installations = history ? [
    { part: history.current, distanceKm: history.distanceKm },
    ...history.previous,
  ].filter(({ part }) => !catalog || matchesPart(part, sku, manufacturer)) : [];
  const inPlan = (item: Pick<PartCandidateInput, "sku" | "manufacturer">) => saved.some(candidate =>
    partPositionKey(candidate) === partPositionKey(position)
    && candidate.sku === item.sku && (candidate.manufacturer ?? "") === (item.manufacturer ?? ""));
  const hasConflict = (item: Pick<PartCandidateInput, "sku" | "manufacturer">) => response?.items.some(row =>
    row.status === "conflict" && row.sku === item.sku && row.manufacturer === item.manufacturer);
  function saveButton(item: Pick<PartCandidateInput, "sku" | "manufacturer" | "purchaseUrl">) {
    if (hasConflict(item)) return <span className="own-error">{t("PartFitment.conflictWithCatalogData")}</span>;
    if (!onSave) return null;
    const added = inPlan(item);
    return <button type="button" className="own-primary" disabled={busy || added}
      onClick={() => onSave({ ...position, sku: item.sku, manufacturer: item.manufacturer, purchaseUrl: item.purchaseUrl })}>
      {added ? t("PartFitment.alreadyPlanned") : t("PartFitment.addToPurchasePlan")}
    </button>;
  }
  const candidate = { ...position, sku: sku.trim(), manufacturer: manufacturer.trim(), purchaseUrl: url.trim() };
  return <>
    <header>
      <p className="own-note">{displayCarName(car.name)} · {zoneNames[position.zone]}</p>
      <h3>{partPositionLabel(position)}</h3>
    </header>
    {catalog ? <div className="grid grid-cols-[repeat(auto-fit,minmax(min(8rem,100%),1fr))] gap-2">
      <label>{t("PartFitment.partNumber")}
        <input type="search" maxLength={80} value={sku} placeholder={t("PartFitment.allPartNumbers")} disabled={busy}
          onChange={event => { setSku(event.target.value); setUrl(""); }} />
      </label>
      <label>{t("PartFitment.manufacturer")}
        <input type="search" maxLength={80} value={manufacturer} placeholder={t("PartFitment.allBrands")} disabled={busy}
          onChange={event => { setManufacturer(event.target.value); setUrl(""); }} />
      </label>
    </div> : <div className="own-actions">
      <ShopLink href={AUTODOC_VIN_CATALOG_URL}>{t("PartsApp.openAutodocCatalog")}</ShopLink>
    </div>}
    {onSave && (manual ? <form className="own-card own-stack" onSubmit={event => {
      event.preventDefault();
      if (candidate.sku && !inPlan(candidate) && !hasConflict(candidate) && !busy) onSave(candidate);
    }}>
      <h3>{t("PartFitment.addManually")}</h3>
      {catalog ? <p className="whitespace-pre-wrap">{candidate.sku ? [candidate.manufacturer, candidate.sku].filter(Boolean).join(" · ") : t("PartFitment.enterAPartNumberAbove")}</p> : <>
        <label>{t("PartFitment.partNumber")}
          <input required maxLength={80} value={sku} disabled={busy} onChange={event => setSku(event.target.value)} />
        </label>
        <label>{t("PartFitment.manufacturer")}
          <input maxLength={80} value={manufacturer} placeholder={t("PartFitment.optional")} disabled={busy}
            onChange={event => setManufacturer(event.target.value)} />
        </label>
        <div className="own-actions"><AutodocLink sku={candidate.sku} brand={candidate.manufacturer} /></div>
      </>}
      <label>{t("PartFitment.productLink")}
        <input type="url" maxLength={2048} value={url} placeholder={t("PartFitment.optional")} disabled={busy}
          onChange={event => setUrl(event.target.value)} />
      </label>
      {hasConflict(candidate) ? <p className="own-error">{t("PartFitment.conflictWithCatalogData")}</p>
        : <p className="own-note">{t("PartFitment.compatibilityIsUnverifiedCheckTheVariantEquipmentProduction")}</p>}
      <div className="own-actions">
        <button type="submit" className="own-primary" disabled={busy || !candidate.sku || inPlan(candidate) || hasConflict(candidate)}>
          {inPlan(candidate) ? t("PartFitment.alreadyPlanned") : t("PartFitment.saveToPlan")}
        </button>
        <button type="button" disabled={busy} onClick={() => setManual(false)}>{t("PartFitment.cancel")}</button>
      </div>
    </form> : <button type="button" onClick={() => setManual(true)}>{t("PartFitment.addManually")}</button>)}

    <section className="own-stack" aria-label={t("PartFitment.installedOnThisCar")}>
      <h3>{t("PartFitment.installedOnThisCar")}</h3>
      {!!history && <p className="own-note">{t("PartFitment.basedOnTheServiceLogAnInstallationAlone")}</p>}
      {!installations.length && <p className="own-note">{history ? t("PartFitment.noMatches") : t("PartFitment.noInstallationsForThisPositionYet")}</p>}
      {installations.map(({ part, distanceKm }) => <article key={part.id} className="own-card own-stack">
        <span className="own-note">{part === history?.current ? t("PartFitment.lastKnownInstallation") : t("PartFitment.previousInstallation")}</span>
        <PartSummary part={part} previous={part !== history?.current} distanceKm={distanceKm}
          log={logs.get(part.serviceLogId)} onOpenServiceLog={onOpenServiceLog} />
        <div className="own-actions">
          {saveButton(part)}
          <CopySku sku={part.sku} />
          <AutodocLink sku={part.sku} brand={part.manufacturer} />
          <ShopLink href={part.purchaseUrl}>{t("PartFitment.buyAgain")}</ShopLink>
        </div>
      </article>)}
    </section>

    {catalog && !response && <p role="status">{t("PartFitment.searchingTheCatalog")}</p>}
    {response?.error && <p role="status" className="own-error">{response.error}{" "}
      <button type="button" onClick={retry}>{t("PartFitment.retrySearch")}</button>
    </p>}
    {catalog && (["original", "analog"] as const).map(kind => {
      const items = response?.items.filter(row => row.kind === kind) ?? [];
      return <section className="own-stack" key={kind}>
        <h3>{kind === "original" ? t("PartFitment.originalCatalogPart") : t("PartFitment.alternatives")}</h3>
        {response && !items.length && <p className="own-note">{response.error ? t("PartFitment.noData") : t("PartFitment.noMatches")}</p>}
        {items.map((row, i) => <article key={i} className="own-card own-stack">
          <strong className="whitespace-pre-wrap">{row.manufacturer} · {row.sku}</strong>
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
