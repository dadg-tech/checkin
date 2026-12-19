import { useState, type FormEvent } from "react";
import type { CarIssue, CarResponse, MaintenanceItem, PilotBoard, PilotDraft, PilotNeed, PilotPartner, PilotRequest, Supply } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { formatDateRu } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { buildNeed, distanceKm, isActive, partnerLines, presets, previousParts, suggestParts, washPasses, type PartDraft } from "../lib/pilot.ts";
import { useSuppliesQuery, type usePilotActions } from "../lib/queries.ts";
import { formatSupplyQuantity, SUPPLY_LOCATIONS } from "../lib/supplies.ts";
import { MaintenanceField } from "./MaintenanceFormSheet.tsx";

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
      <p className="sheet-error-box" role="alert">{getErrorMessage(create.error)} Повторите отправку, чтобы проверить, дошла ли заявка.</p>
      <button type="button" className="sheet-primary-btn" disabled={props.isOffline}
        onClick={() => create.mutate(retry, { onSuccess: props.onCreated })}>Повторить</button>
    </>
  );

  return (
    <>
      <div className="form-group">
        <p className="maintenance-note">Выбранная машина · <strong>{vehicle}</strong></p>
        <MaintenanceField label="Что нужно сделать в Казани">
          {(attr) => (
            <select {...attr} disabled={create.isPending} value={job ? selection : ""} onChange={(e) => {
              setSelection(e.target.value);
              create.reset();
            }}>
              {!job ? <option value="">Выберите услугу</option> : null}
              {jobs.map((j) => (
                <option key={jobKey(j)} value={jobKey(j)}>
                  {j.kind === "issue" ? "Ремонт · " : j.kind === "maintenance" ? "ТО · " : ""}{j.title}
                </option>
              ))}
            </select>
          )}
        </MaintenanceField>
        {!jobs.some((j) => j.id) && props.board.partners.some((p) => p.kind === "service") ? (
          <p className="maintenance-note">Чтобы запросить цены на обслуживание, добавьте дело или проблему без активной заявки.</p>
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
          <MaintenanceField label="Абонемент">
            {(attr) => <select {...attr} value={passId} onChange={(e) => setPassId(Number(e.target.value))}>
              <option value={0}>Запросить стоимость</option>
              {passes.map((p) => <option key={p.request.id} value={p.request.id}>{p.partner.name} · осталось {p.remaining} · до {formatDateRu(p.until)}</option>)}
              {passId && !pass ? <option disabled value={passId}>Абонемент недоступен</option> : null}
            </select>}
          </MaintenanceField>
        ) : null}
        {care ? (
          <MaintenanceField label="Класс автомобиля">
            {(attr) => <select {...attr} required disabled={!!pass} value={pass?.request.class ?? vehicleClass} onChange={(e) => setVehicleClass(e.target.value)}>
              <option value="">Выберите класс</option>
              {pass ? <option>{pass.request.class}</option> : ["Компактный", "Седан", "Универсал", "Кроссовер", "Внедорожник", "Минивэн", "Другой"].map((c) => <option key={c}>{c}</option>)}
            </select>}
          </MaintenanceField>
        ) : null}
        {job.kind === "wash" && board.washDay ? <p className="maintenance-note">Для мойки подойдёт {formatDateRu(board.washDay)}. По данным <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a>, вероятность осадков ниже 30% два дня подряд.</p> : null}
        {!care && (
          <MaintenanceField label="Объём работ">
            {(attr) => <textarea {...attr} rows={2} maxLength={300} value={scope} onChange={(e) => setScope(e.target.value)}
              placeholder="Например, заменить масло и фильтр, проверить тормоза" />}
          </MaintenanceField>
        )}
        <MaintenanceField label="Пожелания к работе и времени">
          {(attr) => <textarea {...attr} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)}
            placeholder={job.kind === "wash" ? "Например, четыре комплексные мойки на месяц" : "Например, в субботу до обеда"} />}
        </MaintenanceField>
      </fieldset>

      {!care && (
        <fieldset className="form-group maintenance-fields" disabled={create.isPending}>
          <legend>Расходники</legend>
          <p className="maintenance-note">{previous.length ? "Список из прошлой заявки на это ТО. " : ""}Уточните количество и выберите, что привезёте сами. Совместимость проверит поставщик.</p>
          {stock.isError && <p className="maintenance-note" role="alert">Не удалось загрузить запасы. <button type="button" className="section-action" onClick={() => void stock.refetch()}>Повторить</button></p>}
          <PartsEditor rows={rows} supplies={supplies} onChange={setRows} />
        </fieldset>
      )}

      <fieldset className="form-group maintenance-fields" disabled={create.isPending}>
        <legend>{care ? "Студии" : "Сервисы и магазины"}</legend>
        {recipients.some((p) => p.location) && navigator.geolocation && !position && (
          <button className="maintenance-action" type="button" disabled={locating} onClick={locate}>
            {locating ? "Определяем расстояние…" : "Сначала ближайшие"}
          </button>
        )}
        {locationError && <p className="maintenance-note" role="status">Геопозиция недоступна. Выберите по адресу.</p>}
        {position && <p className="maintenance-note">Расстояние по прямой. Ваша геопозиция остаётся на устройстве.</p>}
        {nearby.map(({ p, km }) => (
          <label key={p.id} className="maintenance-toggle pilot-partner">
            <input type="checkbox" checked={!!pass || selected.includes(p.id)} disabled={!!pass}
              onChange={(event) => {
                setSelected(event.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id));
              }} />
            <span className="maintenance-row-text">
              <strong>{p.name}</strong>
              <span className="maintenance-meta">{p.kind === "shop" ? "Магазин" : p.kind === "service" ? "СТО" : "Уход"} · {p.address}{Number.isFinite(km) ? " · " + km.toFixed(1).replace(".", ",") + " км" : ""}</span>
            </span>
          </label>
        ))}
        {!hasService && <p className="maintenance-note">{care ? "Выберите студию." : "Выберите хотя бы один сервис."}</p>}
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
  const roles = { service: "СТО", shop: "Магазин", care: "Студия" };
  return (
    <>
      {draft && (
        <section className="form-group" aria-label="Что получат партнёры">
          <div className="pilot-preview">
            <strong>Что получат партнёры</strong>
            <span className="maintenance-meta">Все увидят номер заявки и эти данные</span>
            <span>{[draft.expectedVehicle, draft.class].filter(Boolean).join(" · ")}</span>
            <strong>{draft.expectedTitle}</strong>
            {draft.passId && <span>Визит по абонементу</span>}
            {draft.scope && <span>Работы · {draft.scope}</span>}
            {draft.note && <span>Пожелания · {draft.note}</span>}
          </div>
          {(["service", "care", "shop"] as const).map((kind) => {
            const names = partners.filter((p) => p.kind === kind).map((p) => p.name);
            if (!names.length) return null;
            return (
              <div className="pilot-preview" key={kind}>
                <strong>{roles[kind]} · {names.join(", ")}</strong>
                {draft.needs.length > 0 && <span className="maintenance-meta">{kind === "shop" ? "Только недостающее" : "Все расходники"}</span>}
                {partnerLines(draft.needs, kind).map((line) => <span key={line}>{line}</span>)}
                {kind === "shop" && <span className="maintenance-meta">При записи выбранный магазин получит название и адрес СТО, артикулы и количество деталей.</span>}
              </div>
            );
          })}
          <p className="maintenance-note">Проверьте текст. Журнал, VIN, госномер и контакты из профиля не отправляем.</p>
          <label className="maintenance-toggle pilot-partner">
            <input type="checkbox" name="consent" required checked={consent} disabled={pending} onChange={(e) => setConsent(e.target.checked)} />
            <span>Разрешаю передать эти данные выбранным партнёрам</span>
          </label>
        </section>
      )}
      <button type="submit" className="sheet-primary-btn" disabled={!draft || !consent || offline || pending}>
        {pending ? "Отправляем…" : "Запросить предложения"}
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
          <div key={index} className="pilot-line">
            <div className="pilot-line-name">
              <input value={row.name} maxLength={120} aria-label={`Расходник ${index + 1}`} placeholder="Название или артикул" required
                onChange={(e) => update({ name: e.target.value, supplyId: undefined })} />
              <button type="button" className="maintenance-action" aria-label={`Удалить ${row.name || "позицию"}`}
                onClick={() => onChange(rows.filter((_, i) => i !== index))}>×</button>
            </div>
            <div className="pilot-line-quantity">
              <input value={row.amount} required placeholder="Сколько нужно" aria-label={`Количество · ${row.name}`} inputMode={row.unit === "ml" ? "decimal" : "numeric"}
                onChange={(e) => update({ amount: e.target.value })} />
              <select aria-label={`Единица · ${row.name}`} value={row.unit} onChange={(e) => update({ unit: e.target.value === "ml" ? "ml" : "pcs", supplyId: undefined, amount: "" })}>
                <option value="pcs">шт.</option><option value="ml">л</option>
              </select>
            </div>
            {match && (
              <button type="button" className="maintenance-action" onClick={() => update({ supplyId: match.id })}>
                Взять из запасов · {formatSupplyQuantity(match)}
              </button>
            )}
            {(available.length > 0 || row.supplyId) ? (
              <select aria-label={`Из запасов · ${row.name}`} value={row.supplyId ?? ""} onChange={(e) => update({ supplyId: Number(e.target.value) || undefined })}>
                <option value="">Купить всё</option>
                {available.map((s) => <option key={s.id} value={s.id}>{SUPPLY_LOCATIONS[s.location]} · {s.name} · {formatSupplyQuantity(s)}</option>)}
                {row.supplyId && !available.some((s) => s.id === row.supplyId) ? <option disabled value={row.supplyId}>Запас недоступен</option> : null}
              </select>
            ) : null}
            {need ? (
              <span className="maintenance-meta">
                {need.fromStock ? `С собой ${formatSupplyQuantity({ unit: need.unit, quantity: need.fromStock })} · ` : ""}
                {need.fromStock === need.quantity ? "Покупать не нужно" : `Купить ${formatSupplyQuantity({ unit: need.unit, quantity: need.quantity - (need.fromStock ?? 0) })}`}
              </span>
            ) : !row.amount ? (
              <span className="maintenance-meta">{row.unit === "ml" ? "Укажите нужный объём в литрах." : "Укажите количество в штуках."}</span>
            ) : <span className="maintenance-field-error">Проверьте название, количество и запас.</span>}
          </div>
        );
      })}
      {rows.length < 12 && <div className="maintenance-actions maintenance-presets">
        {presets.filter((part) => !rows.some((r) => r.name === part.name)).map((part) => (
          <button key={part.name} type="button" className="maintenance-action" onClick={() => onChange([...rows, part])}>+ {part.name}</button>
        ))}
        <button type="button" className="maintenance-action" onClick={() => onChange([...rows, { name: "", unit: "pcs", amount: "1" }])}>+ Своя позиция</button>
      </div>}
    </>
  );
}
