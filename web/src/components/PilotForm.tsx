import { Icon } from "../ui/Icon.tsx";
import { distanceFactor } from "../lib/regional.ts";
import { locale, t } from "../lib/i18n.ts";
import { useState, type FormEvent } from "react";
import type { CarIssue, CarResponse, MaintenanceItem, PilotBoard, PilotDraft, PilotNeed, PilotPartner, PilotRequest, Supply } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { formatDateRu } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { buildNeed, distanceKm, isActive, partnerLines, presets, previousParts, suggestParts, washPasses, type PartDraft } from "../lib/pilot.ts";
import { useSuppliesQuery, type usePilotActions } from "../lib/queries.ts";
import { formatSupplyQuantity, SUPPLY_LOCATIONS } from "../lib/supplies.ts";
import { MaintenanceField } from "./MaintenanceFormSheet.tsx";
import { pilotJobTitle } from "./PilotRequestCard.tsx";

interface Props {
  board: PilotBoard;
  car: CarResponse;
  items: MaintenanceItem[];
  issues: CarIssue[];
  initial?: { kind: "maintenance" | "issue"; id: number };
  isOffline: boolean;
  create: ReturnType<typeof usePilotActions>["create"];
  onCreated: (request: PilotRequest) => void;
}

type Job = { kind: PilotDraft["kind"]; id?: number; title: string };

function jobsFor({ board, items, issues }: Props): Job[] {
  const jobs: Job[] = [];
  if (board.partners.some((p) => p.kind === "service")) {
    for (const item of items) jobs.push({ kind: "maintenance", id: item.id, title: item.title });
    for (const issue of issues) jobs.push({ kind: "issue", id: issue.id, title: issue.title });
  }
  if (board.partners.some((p) => p.kind === "care")) {
    jobs.push({ kind: "wash", title: "Мойка" }, { kind: "detailing", title: "Детейлинг" });
  }
  return jobs.filter((job) => !job.id || !board.requests.some((r) => isActive(r) && r.kind === job.kind && r.sourceId === job.id));
}

const vehicleClassLabels: Record<string, string> = {
  "Компактный": t("PilotForm.compact"),
  "Седан": t("PilotForm.sedan"),
  "Универсал": t("PilotForm.wagon"),
  "Кроссовер": t("PilotForm.crossover"),
  "Внедорожник": t("PilotForm.suv"),
  "Минивэн": t("PilotForm.minivan"),
  "Другой": t("PilotForm.other"),
};

function jobKey(job: Pick<Job, "kind" | "id">) {
  return job.kind + (job.id ?? "");
}

export function PilotForm(props: Props) {
  const jobs = jobsFor(props);
  const vehicle = `${props.car.name} ${props.car.spec ?? ""}`.trim();
  const [selection, setSelection] = useState(() => props.initial ? jobKey(props.initial) : jobs[0] && jobKey(jobs[0]));
  const job = jobs.find((j) => jobKey(j) === selection);
  const { create } = props;
  const retry = create.isError && (!(create.error instanceof ApiError) || create.error.status >= 500)
    ? create.variables : null;
  if (retry) return (
    <>
      <p className="sheet-error-box" role="alert">{getErrorMessage(create.error)}{t("PilotForm.retrySendingToCheckWhetherTheRequestWent")}</p>
      <button type="button" className="sheet-primary-btn" disabled={props.isOffline}
        onClick={() => create.mutate(retry, { onSuccess: props.onCreated })}>{t("PilotForm.retry")}</button>
    </>
  );

  return (
    <>
      <div className="form-group">
        <p className="maintenance-note">{t("PilotForm.selectedVehicle")}<strong>{vehicle}</strong></p>
        <MaintenanceField label={t("PilotForm.whatDoYouNeedDoneInKazan")}>
          {(attr) => (
            <select {...attr} disabled={create.isPending} value={job ? selection : ""} onChange={(e) => {
              setSelection(e.target.value);
              create.reset();
            }}>
              {!job ? <option value="">{t("PilotForm.chooseAService")}</option> : null}
              {jobs.map((j) => (
                <option key={jobKey(j)} value={jobKey(j)}>
                  {j.kind === "issue" ? t("PilotForm.repair") : j.kind === "maintenance" ? t("PilotForm.maintenance") : ""}{pilotJobTitle(j.kind, j.title)}
                </option>
              ))}
            </select>
          )}
        </MaintenanceField>
        {!jobs.some((j) => j.id) && props.board.partners.some((p) => p.kind === "service") ? (
          <p className="maintenance-note">{t("PilotForm.toRequestMaintenanceQuotesAddATaskOr")}</p>
        ) : null}
      </div>
      {job ? <DraftForm key={`${props.car.id}-${selection}`} {...props} job={job} vehicle={vehicle} /> : null}
    </>
  );
}

function DraftForm({ board, job, vehicle, isOffline, create, onCreated }: Props & { job: Job; vehicle: string }) {
  const care = job.kind === "wash" || job.kind === "detailing";
  const stock = useSuppliesQuery(!care);
  const supplies = stock.data?.items ?? [];
  const [previous] = useState(() => job.kind === "maintenance" && job.id ? previousParts(board.requests, job.id) : []);
  const [rows, setRows] = useState(() => previous.length ? previous : job.kind === "maintenance" ? suggestParts(job.title) : []);
  const [scope, setScope] = useState("");
  const [note, setNote] = useState("");
  const [vehicleClass, setVehicleClass] = useState("");
  const [passId, setPassId] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [idempotencyKey] = useState(generateIdempotencyKey);
  const passes = job.kind === "wash" ? washPasses(board, new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" })) : [];
  const pass = passes.find((p) => p.request.id === passId);
  const needs = rows.map((row) => buildNeed(row, supplies));
  const buy = needs.some((n) => n && n.quantity > (n.fromStock ?? 0));
  const recipients = board.partners.filter((p) => care ? p.kind === "care" && (!pass || p.id === pass.partner.id)
    : p.kind === "service" || p.kind === "shop" && buy);
  const [position, setPosition] = useState<GeolocationCoordinates>();
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState(false);
  function locate() {
    setLocating(true);
    setLocationError(false);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => { setPosition(coords); setLocating(false); },
      () => { setLocationError(true); setLocating(false); },
      { maximumAge: 60_000, timeout: 8000 },
    );
  }
  const nearby = recipients.map((p) => ({
    p, km: position && p.location ? distanceKm(position, p.location) : Infinity,
  })).sort((a, b) => a.km - b.km);
  const chosen = recipients.filter((p) => pass || selected.includes(p.id));
  const hasService = chosen.some((p) => p.kind !== "shop");
  const body: PilotDraft | null = hasService && (!passId || !!pass) && (!care || !!pass || !!vehicleClass)
    && needs.every((n): n is PilotNeed => n !== null) ? {
      kind: job.kind,
      sourceId: job.id,
      expectedTitle: job.title,
      expectedVehicle: vehicle,
      scope: scope.trim() || undefined,
      class: pass?.request.class ?? vehicleClass,
      note: note.trim(),
      needs,
      partners: chosen.map((p) => p.id),
      passId: pass?.request.id,
    } : null;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!body || isOffline || create.isPending || !new FormData(e.currentTarget).has("consent")) return;
    create.mutate({ body, idempotencyKey }, { onSuccess: onCreated });
  }

  return (
    <form className="maintenance-form" onSubmit={submit}>
      <fieldset className="form-group maintenance-fields" disabled={create.isPending}>
        {passes.length || passId ? (
          <MaintenanceField label={t("PilotForm.pass")}>
            {(attr) => <select {...attr} value={passId} onChange={(e) => setPassId(Number(e.target.value))}>
              <option value={0}>{t("PilotForm.requestAQuote")}</option>
              {passes.map((p) => <option key={p.request.id} value={p.request.id}>{p.partner.name}{t("PilotForm.remaining")}{p.remaining}{t("PilotForm.through")}{formatDateRu(p.until)}</option>)}
              {passId && !pass ? <option disabled value={passId}>{t("PilotForm.passUnavailable")}</option> : null}
            </select>}
          </MaintenanceField>
        ) : null}
        {care ? (
          <MaintenanceField label={t("PilotForm.vehicleClass")}>
            {(attr) => <select {...attr} required disabled={!!pass} value={pass?.request.class ?? vehicleClass} onChange={(e) => setVehicleClass(e.target.value)}>
              <option value="">{t("PilotForm.chooseAClass")}</option>
              {pass ? <option value={pass.request.class}>{vehicleClassLabels[pass.request.class] ?? pass.request.class}</option>
                : Object.entries(vehicleClassLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>}
          </MaintenanceField>
        ) : null}
        {job.kind === "wash" && board.washDay ? <p className="maintenance-note">{t("PilotForm.goodDayForAWash")}{formatDateRu(board.washDay)}{t("PilotForm.accordingTo")}<a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a>{t("PilotForm.theChanceOfPrecipitationStaysBelow30For")}</p> : null}
        {!care && (
          <MaintenanceField label={t("PilotForm.scopeOfWork")}>
            {(attr) => <textarea {...attr} rows={2} maxLength={300} value={scope} onChange={(e) => setScope(e.target.value)}
              placeholder={t("PilotForm.forExampleChangeTheOilAndFilterAnd")} />}
          </MaintenanceField>
        )}
        <MaintenanceField label={t("PilotForm.workAndSchedulingPreferences")}>
          {(attr) => <textarea {...attr} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)}
            placeholder={job.kind === "wash" ? t("PilotForm.forExampleFourFullWashesInOneMonth") : t("PilotForm.forExampleSaturdayMorning")} />}
        </MaintenanceField>
      </fieldset>

      {!care && (
        <fieldset className="form-group maintenance-fields" disabled={create.isPending}>
          <legend>{t("PilotForm.supplies")}</legend>
          <p className="maintenance-note">{previous.length ? t("PilotForm.listFromThePreviousRequestForThisService") : ""}{t("PilotForm.confirmQuantitiesAndChooseWhatYouLlBring")}</p>
          {stock.isError && <p className="maintenance-note" role="alert">{t("PilotForm.couldNotLoadStock")}<button type="button" className="section-action" onClick={() => void stock.refetch()}>{t("PilotForm.retry")}</button></p>}
          <PartsEditor rows={rows} supplies={supplies} onChange={setRows} />
        </fieldset>
      )}

      <fieldset className="form-group maintenance-fields" disabled={create.isPending}>
        <legend>{care ? t("PilotForm.studios") : t("PilotForm.repairShopsAndPartsStores")}</legend>
        {recipients.some((p) => p.location) && navigator.geolocation && !position && (
          <button className="maintenance-action" type="button" disabled={locating} onClick={locate}>
            {locating ? t("PilotForm.calculatingDistances") : t("PilotForm.nearestFirst")}
          </button>
        )}
        {locationError && <p className="maintenance-note" role="status">{t("PilotForm.locationUnavailableChooseByAddress")}</p>}
        {position && <p className="maintenance-note">{t("PilotForm.distancesAreMeasuredInAStraightLineYour")}</p>}
        {nearby.map(({ p, km }) => (
          <label key={p.id} className="maintenance-toggle pilot-partner">
            <input type="checkbox" checked={!!pass || selected.includes(p.id)} disabled={!!pass}
              onChange={(event) => {
                setSelected(event.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id));
              }} />
            <span className="maintenance-row-text grid gap-1 min-w-0">
              <strong>{p.name}</strong>
              <span className="maintenance-meta">{p.kind === "shop" ? t("PilotForm.partsStore") : p.kind === "service" ? t("PilotForm.repairShop") : t("PilotForm.carCare")} · {p.address}{Number.isFinite(km) ? " · " + (km / distanceFactor).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }) + (distanceFactor === 1 ? t("PilotForm.km") : t("PilotForm.mi")) : ""}</span>
            </span>
          </label>
        ))}
        {!hasService && <p className="maintenance-note">{care ? t("PilotForm.chooseAStudio") : t("PilotForm.chooseAtLeastOneRepairShop")}</p>}
      </fieldset>

      {create.error ? <p className="sheet-error-box" role="alert">{getErrorMessage(create.error)}</p> : null}
      {/* Reset consent even if a background refresh changes the vehicle, stock or recipients. */}
      <Consent key={JSON.stringify([body, chosen])} draft={body} partners={chosen} pending={create.isPending} offline={isOffline} />
    </form>
  );
}

function Consent({ draft, partners, pending, offline }: {
  draft: PilotDraft | null;
  partners: PilotPartner[];
  pending: boolean;
  offline: boolean;
}) {
  const [consent, setConsent] = useState(false);
  const roles = { service: t("PilotForm.repairShop"), shop: t("PilotForm.partsStore"), care: t("PilotForm.studio") };
  return (
    <>
      {draft && (
        <section className="form-group" aria-label={t("PilotForm.whatPartnersWillReceive")}>
          <div className="pilot-preview grid grid-cols-1 wrap-anywhere">
            <strong>{t("PilotForm.whatPartnersWillReceive")}</strong>
            <span className="maintenance-meta">{t("PilotForm.allSelectedPartnersWillSeeTheRequestNumber")}</span>
            <span>{[draft.expectedVehicle, vehicleClassLabels[draft.class] ?? draft.class].filter(Boolean).join(" · ")}</span>
            <strong>{draft.expectedTitle && pilotJobTitle(draft.kind, draft.expectedTitle)}</strong>
            {draft.passId && <span>{t("PilotForm.visitCoveredByPass")}</span>}
            {draft.scope && <span>{t("PilotForm.work")}{draft.scope}</span>}
            {draft.note && <span>{t("PilotForm.preferences")}{draft.note}</span>}
          </div>
          {(["service", "care", "shop"] as const).map((kind) => {
            const names = partners.filter((p) => p.kind === kind).map((p) => p.name);
            if (!names.length) return null;
            return (
              <div className="pilot-preview grid grid-cols-1 wrap-anywhere" key={kind}>
                <strong>{roles[kind]} · {names.join(", ")}</strong>
                {draft.needs.length > 0 && <span className="maintenance-meta">{kind === "shop" ? t("PilotForm.onlyItemsYouNeedToBuy") : t("PilotForm.allSupplies")}</span>}
                {partnerLines(draft.needs, kind).map((line) => <span key={line}>{line}</span>)}
                {kind === "shop" && <span className="maintenance-meta">{t("PilotForm.whenYouBookTheSelectedStoreWillReceive")}</span>}
              </div>
            );
          })}
          <p className="maintenance-note">{t("PilotForm.reviewTheTextYourLogVINLicensePlate")}</p>
          <label className="maintenance-toggle pilot-partner">
            <input type="checkbox" name="consent" required checked={consent} disabled={pending} onChange={(e) => setConsent(e.target.checked)} />
            <span>{t("PilotForm.iAgreeToShareTheseDetailsWithThe")}</span>
          </label>
        </section>
      )}
      <button type="submit" className="sheet-primary-btn" disabled={!draft || !consent || offline || pending}>
        {pending ? t("PilotForm.sending") : t("PilotForm.requestQuotes")}
      </button>
    </>
  );
}

function PartsEditor({ rows, supplies, onChange }: {
  rows: PartDraft[];
  supplies: Supply[];
  onChange: (rows: PartDraft[]) => void;
}) {
  return (
    <>
      {rows.map((row, index) => {
        const update = (patch: Partial<PartDraft>) => onChange(rows.map((r, i) => i === index ? { ...r, ...patch } : r));
        const available = supplies.filter((s) => s.unit === row.unit && s.quantity > 0 && !rows.some((r, i) => i !== index && r.supplyId === s.id));
        const matches = available.filter((s) => s.name.trim().toLowerCase() === row.name.trim().toLowerCase());
        const match = matches.length === 1 && !row.supplyId ? matches[0] : undefined;
        const need = buildNeed(row, supplies);
        return (
          <div key={index} className="pilot-line grid grid-cols-1 gap-2">
            <div className="pilot-line-name">
              <input value={row.name} maxLength={120} aria-label={t("PilotForm.supplyValue", { value: index + 1 })} placeholder={t("PilotForm.nameOrPartNumber")} required
                onChange={(e) => update({ name: e.target.value, supplyId: undefined })} />
              <button type="button" className="maintenance-action" aria-label={t(`Удалить ${row.name || "позицию"}`, `Remove ${row.name || "item"}`)}
                onClick={() => onChange(rows.filter((_, i) => i !== index))}><Icon name="trash" size={16} /></button>
            </div>
            <div className="pilot-line-quantity">
              <input value={row.amount} required placeholder={t("PilotForm.quantityNeeded")} aria-label={t("PilotForm.quantityName", { name: row.name })} inputMode={row.unit === "ml" ? "decimal" : "numeric"}
                onChange={(e) => update({ amount: e.target.value })} />
              <select aria-label={t("PilotForm.unitName", { name: row.name })} value={row.unit} onChange={(e) => update({ unit: e.target.value === "ml" ? "ml" : "pcs", supplyId: undefined, amount: "" })}>
                <option value="pcs">{t("PilotForm.pcs")}</option><option value="ml">{t("PilotForm.l")}</option>
              </select>
            </div>
            {match && (
              <button type="button" className="maintenance-action" onClick={() => update({ supplyId: match.id })}>
                {t("PilotForm.useStock")}{formatSupplyQuantity(match)}
              </button>
            )}
            {(available.length > 0 || row.supplyId) ? (
              <select aria-label={t("PilotForm.fromStockName", { name: row.name })} value={row.supplyId ?? ""} onChange={(e) => update({ supplyId: Number(e.target.value) || undefined })}>
                <option value="">{t("PilotForm.buyEverything")}</option>
                {available.map((s) => <option key={s.id} value={s.id}>{SUPPLY_LOCATIONS[s.location]} · {s.name} · {formatSupplyQuantity(s)}</option>)}
                {row.supplyId && !available.some((s) => s.id === row.supplyId) ? <option disabled value={row.supplyId}>{t("PilotForm.stockUnavailable")}</option> : null}
              </select>
            ) : null}
            {need ? (
              <span className="maintenance-meta">
                {need.fromStock ? t("PilotForm.bringFormatSupplyQuantity", { formatSupplyQuantity: formatSupplyQuantity({ unit: need.unit, quantity: need.fromStock }) }) : ""}
                {need.fromStock === need.quantity ? t("PilotForm.noPurchaseNeeded") : t("PilotForm.buyFormatSupplyQuantity", { formatSupplyQuantity: formatSupplyQuantity({ unit: need.unit, quantity: need.quantity - (need.fromStock ?? 0) }) })}
              </span>
            ) : !row.amount ? (
              <span className="maintenance-meta">{row.unit === "ml" ? t("PilotForm.enterTheVolumeInLiters") : t("PilotForm.enterTheNumberOfPieces")}</span>
            ) : <span className="maintenance-field-error">{t("PilotForm.checkTheNameQuantityAndStock")}</span>}
          </div>
        );
      })}
      {rows.length < 12 && <div className="maintenance-actions maintenance-presets">
        {presets.filter((part) => !rows.some((r) => r.name === part.name)).map((part) => (
          <button key={part.name} type="button" className="maintenance-action" onClick={() => onChange([...rows, part])}>+ {part.name}</button>
        ))}
        <button type="button" className="maintenance-action" onClick={() => onChange([...rows, { name: "", unit: "pcs", amount: "1" }])}>{t("PilotForm.addYourOwnItem")}</button>
      </div>}
    </>
  );
}
