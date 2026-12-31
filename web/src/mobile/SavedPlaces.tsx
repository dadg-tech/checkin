import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type SubmitEvent } from "react";
import type { Expense, ParkingSession, ServiceLog } from "@shared/types";
import { GeoButton } from "../features/parking/ParkingControls.tsx";
import { usePlaceHistory } from "../features/places/usePlaceHistory.ts";
import { useSavedPlaces } from "../features/places/useSavedPlaces.ts";
import { getErrorMessage } from "../lib/api.ts";
import { formatDateRu, formatExpenseDateRu } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { formatKopecks as money, volumeUnit } from "../lib/money.ts";
import { volumeFactor } from "../lib/regional.ts";
import {
  defaultPlaceMapCenter, mapHeight, mapWidth, maxPlaceMapZoom, minPlaceMapZoom,
  movePlaceMapPoint, placeMapFrame, placeMapLocation, placeMapPixel, savedPlacesMap, type PlacePoint,
} from "../lib/saved-place-map.ts";
import {
  SAVED_PLACE_CATEGORIES, SAVED_PLACE_FILTERS, buildSavedPlaceHistory,
  createSavedPlace, filterSavedPlaces, fuelPricePerLiterKopecks, hasSavedPlacePoint, lastSavedPlacePrice,
  keepLocalSavedPlaceConflicts, loadSavedPlaceConflicts, loadSavedPlaces,
  savedPlaceCategoryLabel, savedPlaceDirections, savedPlaceLinkCandidates,
  suggestSavedPlaceLinks, updateSavedPlace, withSavedPlaceDismissal, withSavedPlaceFavorite, withSavedPlaceLink,
  type SavedPlace, type SavedPlaceCategory, type SavedPlaceFilter, type SavedPlaceFilterState,
  type SavedPlaceInput, type SavedPlacePrice, type SavedPlaceRecordCandidate, type SavedPlaceSuggestion,
  type SavedPlaceVisit,
} from "../lib/saved-places.ts";
import { useMobile } from "./context.ts";
import { moneyCategories } from "./MoneyData.ts";
import { SelectionPill } from "../ui/SelectionPill.tsx";
import { ChoiceGroup } from "../ui/ChoiceGroup.tsx";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";
import { MobileSheet } from "./MobileSheet.tsx";
import { Glyph } from "./ui.tsx";
import "./SavedPlaces.css";

const placePrivacy = "saved-place-privacy flex items-start gap-1.5 text-[length:var(--fs-11)] leading-[1.4] text-secondary";
const placeRecords = "saved-place-records m-0 grid max-h-[280px] list-none overflow-y-auto p-0";
const placeActions = "saved-places-actions flex flex-wrap items-center gap-2";
const mapAttribution = "saved-map-attribution flex flex-wrap justify-between gap-x-2.5 gap-y-1 text-[length:var(--fs-11)] text-secondary";
const categoryGlyph: Record<SavedPlaceCategory, string> = { fuel: "fuel", service: "wrench", parking: "parking" };
const categoryTint: Record<SavedPlaceCategory, string> = {
  fuel: "tint-fuel", service: "tint-service", parking: "tint-parking",
};

type SheetState =
  | { kind: "editor"; place?: SavedPlace }
  | { kind: "detail"; id: string }
  | null;

function parseCoordinateText(value: string): number | null {
  const trimmed = value.trim().replace(",", ".");
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function pricePerUnitText(pricePerLiterKopecks: number) {
  return `${money(Math.round(pricePerLiterKopecks * volumeFactor), { alwaysShowKopecks: true })}/${volumeUnit()}`;
}

function historicalPriceText(price: SavedPlacePrice) {
  const year = new Date().getFullYear();
  const date = formatExpenseDateRu(price.date, price.datePrecision, year);
  return price.kind === "fuelPerLiter"
    ? t("SavedPlaces.historicalPrice", { price: money(Math.round(price.kopecks * volumeFactor), { alwaysShowKopecks: true }), unit: volumeUnit(), date: date })
    : t("SavedPlaces.recordedAmount", { amount: money(price.kopecks), date: date });
}

function listHistoricalText(price: SavedPlacePrice) {
  const year = new Date().getFullYear();
  const date = formatExpenseDateRu(price.date, price.datePrecision, year);
  return price.kind === "fuelPerLiter"
    ? t("SavedPlaces.listPrice", { price: money(Math.round(price.kopecks * volumeFactor), { alwaysShowKopecks: true }), unit: volumeUnit(), date: date })
    : t("SavedPlaces.listAmount", { amount: money(price.kopecks), date: date });
}

function visitDate(visit: SavedPlaceVisit) {
  const year = new Date().getFullYear();
  return visit.kind === "expense"
    ? formatExpenseDateRu(visit.expense.date, visit.expense.datePrecision, year)
    : formatDateRu(visit.log.doneDate, year);
}

function visitTitle(visit: SavedPlaceVisit) {
  if (visit.kind === "expense") {
    return visit.expense.comment.trim() || moneyCategories[visit.expense.category].label;
  }
  return visit.log.title.trim() || t("SavedPlaces.workshopGroup");
}

function visitAmount(visit: SavedPlaceVisit) {
  if (visit.kind === "expense") return money(visit.expense.amountKopecks);
  return visit.log.amountKopecks != null ? money(visit.log.amountKopecks) : "";
}

function visitMeta(visit: SavedPlaceVisit) {
  const meta = [visitDate(visit)];
  if (visit.kind === "expense") {
    const price = fuelPricePerLiterKopecks(visit.expense);
    if (price !== null) meta.push(pricePerUnitText(price));
  }
  return meta.join(" · ");
}

function suggestionDate(suggestion: SavedPlaceSuggestion) {
  const year = new Date().getFullYear();
  return suggestion.kind === "expense"
    ? formatExpenseDateRu(suggestion.expense.date, suggestion.expense.datePrecision, year)
    : formatDateRu(suggestion.log.doneDate, year);
}

function suggestionTitle(suggestion: SavedPlaceSuggestion) {
  if (suggestion.kind === "expense") {
    return suggestion.expense.comment.trim() || moneyCategories[suggestion.expense.category].label;
  }
  return suggestion.log.title.trim() || t("SavedPlaces.workshopGroup");
}

function suggestionAmount(suggestion: SavedPlaceSuggestion) {
  if (suggestion.kind === "expense") return money(suggestion.expense.amountKopecks);
  return suggestion.log.amountKopecks != null ? money(suggestion.log.amountKopecks) : "";
}

function candidateLabel(candidate: SavedPlaceRecordCandidate) {
  const year = new Date().getFullYear();
  if (candidate.kind === "expense") {
    const title = candidate.expense.comment.trim() || moneyCategories[candidate.expense.category].label;
    return `${formatExpenseDateRu(candidate.expense.date, candidate.expense.datePrecision, year)} · ${title} · ${money(candidate.expense.amountKopecks)}`;
  }
  const amount = candidate.log.amountKopecks != null ? ` · ${money(candidate.log.amountKopecks)}` : "";
  return `${formatDateRu(candidate.log.doneDate, year)} · ${candidate.log.title}${amount}`;
}

function SavedPlaceEditor({ place, parkingPoint, centerHint, onSubmit, onCancel }: {
  place?: SavedPlace;
  parkingPoint: PlacePoint | null;
  centerHint: PlacePoint;
  onSubmit: (input: SavedPlaceInput) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(place?.name ?? "");
  const categoryIndicator = useId();
  const [category, setCategory] = useState<SavedPlaceCategory>(place?.category ?? "fuel");
  const [favorite, setFavorite] = useState(place?.favorite ?? false);
  const [address, setAddress] = useState(place?.address ?? "");
  const [note, setNote] = useState(place?.note ?? "");
  const [latitudeText, setLatitudeText] = useState(String(place?.latitude ?? ""));
  const [longitudeText, setLongitudeText] = useState(String(place?.longitude ?? ""));
  const [center, setCenter] = useState<PlacePoint>(() =>
    place && hasSavedPlacePoint(place) ? { latitude: place.latitude, longitude: place.longitude } : centerHint);
  const [zoom, setZoom] = useState(14);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const dirty = name !== (place?.name ?? "") || category !== (place?.category ?? "fuel") ||
    favorite !== (place?.favorite ?? false) || address !== (place?.address ?? "") || note !== (place?.note ?? "") ||
    latitudeText !== String(place?.latitude ?? "") || longitudeText !== String(place?.longitude ?? "");
  const { requestClose, discardDialog } = useDiscardChanges({ dirty, busy: saving, onClose: onCancel });
  const [tilesFailed, setTilesFailed] = useState(false);
  const [tilesAllowed, setTilesAllowed] = useState(false);
  const [mapAnnouncement, setMapAnnouncement] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const locationRef = useRef<HTMLDetailsElement>(null);
  const latitudeRef = useRef<HTMLInputElement>(null);
  const longitudeRef = useRef<HTMLInputElement>(null);
  const coordinateErrorId = useId();
  const addressHintId = useId();
  const mapHintId = useId();
  const addressError = error === "address";
  const frame = useMemo(() => placeMapFrame(center, zoom), [center, zoom]);
  const latitude = parseCoordinateText(latitudeText);
  const longitude = parseCoordinateText(longitudeText);
  const coordinateError = error === "coordinates";
  const invalidLatitude = latitude === null || Math.abs(latitude) > 90;
  const invalidLongitude = longitude === null || Math.abs(longitude) > 180;
  const point: PlacePoint | null = latitude !== null && longitude !== null &&
    latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180
    ? { latitude, longitude } : null;
  const marker = point ? placeMapPixel(frame, point) : null;
  const markerVisible = marker !== null && marker.left >= 0 && marker.left <= frame.width && marker.top >= 0 && marker.top <= frame.height;

  function applyPoint(next: PlacePoint) {
    const rounded = {
      latitude: Math.round(next.latitude * 1e5) / 1e5,
      longitude: Math.round(next.longitude * 1e5) / 1e5,
    };
    setLatitudeText(String(rounded.latitude));
    setLongitudeText(String(rounded.longitude));
    setCenter(rounded);
    setMapAnnouncement(t("SavedPlaces.mapPointSelected", { latitude: rounded.latitude, longitude: rounded.longitude }));
    setError("");
  }

  function pick(event: ReactMouseEvent<HTMLButtonElement>) {
    if (event.detail === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return;
    const x = (event.clientX - rect.left) * frame.width / rect.width;
    const y = (event.clientY - rect.top) * frame.height / rect.height;
    applyPoint(placeMapLocation(frame, x, y));
  }

  function handleMapKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    const direction = event.key === "ArrowUp" ? "up"
      : event.key === "ArrowDown" ? "down"
        : event.key === "ArrowLeft" ? "left"
          : event.key === "ArrowRight" ? "right"
            : null;
    if (direction) {
      event.preventDefault();
      applyPoint(movePlaceMapPoint(frame, point, direction));
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      applyPoint(point ?? center);
    }
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(t("SavedPlaces.nameRequired"));
      nameRef.current?.focus();
      return;
    }
    const hasInput = !!(latitudeText.trim() || longitudeText.trim());
    if (!hasInput && !address.trim()) {
      setError("address");
      addressRef.current?.focus();
      return;
    }
    if (hasInput && !point) {
      setError("coordinates");
      if (locationRef.current) locationRef.current.open = true;
      const target = invalidLatitude ? latitudeRef : longitudeRef;
      requestAnimationFrame(() => {
        target.current?.focus({ preventScroll: true });
        target.current?.scrollIntoView({ block: "center" });
      });
      return;
    }
    setSaving(true);
    setError("");
    const saved = await onSubmit({
      name: trimmedName,
      category,
      address: address.trim(),
      note: note.trim(),
      latitude: point?.latitude ?? null,
      longitude: point?.longitude ?? null,
      favorite,
    });
    setSaving(false);
    if (!saved) setError(t("SavedPlaces.storageError"));
  }

  return <MobileSheet className="saved-places-sheet saved-place-editor-sheet"
    title={place ? t("SavedPlaces.editTitle") : t("SavedPlaces.newTitle")} onClose={requestClose} busy={saving}>
    <form className="home-form saved-place-form" onSubmit={submit} noValidate>
      <label>{t("SavedPlaces.name")}
        <input ref={nameRef} className="input" value={name} maxLength={120} required autoComplete="off"
          placeholder={t("SavedPlaces.namePlaceholder")}
          onChange={event => { setName(event.currentTarget.value); setError(""); }} />
      </label>
      <div className="saved-place-category-field grid gap-1.5">
        <span>{t("SavedPlaces.category")}</span>
        <ChoiceGroup className="segmented" label={t("SavedPlaces.category")}
          choices={SAVED_PLACE_CATEGORIES} value={category} onChange={setCategory}>
          {value => <>
            {category === value && <SelectionPill id={categoryIndicator} />}
            <Glyph name={categoryGlyph[value]} className="sm" />{savedPlaceCategoryLabel(value)}
          </>}
        </ChoiceGroup>
      </div>
      <label className="saved-places-check">
        <input type="checkbox" checked={favorite} onChange={event => setFavorite(event.currentTarget.checked)} />
        {t("SavedPlaces.favoriteToggle")}
      </label>
      <div className="saved-place-address grid gap-1.5">
        <label htmlFor={addressHintId + "-field"}>{t("SavedPlaces.address")}</label>
        <input id={addressHintId + "-field"} ref={addressRef} className="input" value={address} maxLength={200} autoComplete="off"
          aria-invalid={addressError || undefined} aria-describedby={addressHintId}
          placeholder={t("SavedPlaces.addressPlaceholder")}
          onChange={event => { setAddress(event.currentTarget.value); setError(""); }} />
        <span id={addressHintId} className="saved-place-address-hint text-caption leading-[1.35] text-secondary" role={addressError ? "alert" : undefined}>
          {t("SavedPlaces.enterAnAddressOrMarkThePlaceOn")}
        </span>
      </div>
      <label>{t("SavedPlaces.note")}
        <input className="input" value={note} maxLength={400} autoComplete="off"
          placeholder={t("SavedPlaces.notePlaceholder")}
          onChange={event => setNote(event.currentTarget.value)} />
      </label>
      <details ref={locationRef} className="saved-place-location">
        <summary><Glyph name="map" />{t("SavedPlaces.chooseOnMap")}<Glyph name="chevron-down" className="sm" /></summary>
        <fieldset className="saved-place-coordinates m-0 grid min-w-0 gap-2.5 border-none p-0">
          <legend className="sr-only">{t("SavedPlaces.coordinates")}</legend>
          {!tilesAllowed ? <div className="saved-place-map-request grid gap-2 text-caption text-secondary">
            <p>{t("SavedPlaces.mapConsent")}</p>
            <button type="button" className="btn-ghost" onClick={() => setTilesAllowed(true)}>{t("SavedPlaces.showMap")}</button>
          </div> : <div className="saved-place-picker relative">
            <div className="saved-map-frame relative isolate w-full overflow-hidden rounded-(--r-card)">
              <button type="button" className="saved-map-pick" aria-label={t("SavedPlaces.mapPickerLabel")}
                aria-describedby={mapHintId} onClick={pick} onKeyDown={handleMapKeyDown}>
                {!tilesFailed && frame.tiles.map(tile => <img key={tile.url} src={tile.url} alt="" draggable={false}
                  referrerPolicy="origin" onError={() => setTilesFailed(true)}
                  style={{ left: `${100 * tile.left / frame.width}%`, top: `${100 * tile.top / frame.height}%` }} />)}
                {marker && markerVisible && <span className="saved-map-marker" aria-hidden="true"
                  style={{ left: `${100 * marker.left / frame.width}%`, top: `${100 * marker.top / frame.height}%` }} />}
              </button>
            </div>
            <div className="saved-map-controls flex flex-wrap items-center gap-2">
              <button type="button" aria-label={t("SavedPlaces.zoomIn")} disabled={frame.zoom >= maxPlaceMapZoom}
                onClick={() => setZoom(frame.zoom + 1)}>+</button>
              <button type="button" aria-label={t("SavedPlaces.zoomOut")} disabled={frame.zoom <= minPlaceMapZoom}
                onClick={() => setZoom(frame.zoom - 1)}>−</button>
              <button type="button" disabled={!point} onClick={() => point && setCenter(point)}>
                {t("SavedPlaces.centerOnPin")}
              </button>
            </div>
            <small id={mapHintId}>{t("SavedPlaces.pickOnMap")}</small>
            <span className="sr-only" role="status" aria-live="polite">{mapAnnouncement}</span>
            {tilesFailed && <small role="status">{t("SavedPlaces.mapUnavailable")}</small>}
            <div className={mapAttribution}>
              <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
                {t("SavedPlaces.mapAttribution")}
              </a>
            </div>
          </div>}
          <div className="saved-place-coordinate-fields grid grid-cols-2 gap-2">
            <label>{t("SavedPlaces.latitude")}
              <input className="input" ref={latitudeRef} inputMode="decimal" value={latitudeText}
                aria-invalid={coordinateError && invalidLatitude || undefined}
                aria-describedby={coordinateError && invalidLatitude ? coordinateErrorId : undefined}
                onChange={event => { setLatitudeText(event.currentTarget.value); setError(""); }} />
            </label>
            <label>{t("SavedPlaces.longitude")}
              <input className="input" ref={longitudeRef} inputMode="decimal" value={longitudeText}
                aria-invalid={coordinateError && invalidLongitude || undefined}
                aria-describedby={coordinateError && invalidLongitude ? coordinateErrorId : undefined}
                onChange={event => { setLongitudeText(event.currentTarget.value); setError(""); }} />
            </label>
          </div>
          {coordinateError && <div id={coordinateErrorId} role="alert" className="sheet-error-box">
            {t("SavedPlaces.coordinatesInvalid")}
          </div>}
          <div className="saved-place-picker-actions flex flex-wrap items-center gap-2">
            <GeoButton disabled={saving} onSave={applyPoint} />
            {parkingPoint && <button type="button" onClick={() => applyPoint(parkingPoint)}>
              {t("SavedPlaces.useParkingCoordinates")}
            </button>}
          </div>
        </fieldset>
      </details>
      <p className={placePrivacy}><Glyph name="lock" className="sm" />{t("SavedPlaces.privateNote")}</p>
      {error && !addressError && !coordinateError && <p role="alert" className="sheet-error-box">{error}</p>}
      <div className={placeActions}>
        <button type="submit" className="btn-primary" disabled={saving}>{t("SavedPlaces.save")}</button>
      </div>
    </form>
    {discardDialog}
  </MobileSheet>;
}

function PlaceRecordButton({ title, meta, amount, onOpen }: {
  title: string;
  meta: string;
  amount: string;
  onOpen: () => void;
}) {
  return <button type="button" className="saved-place-record flex min-h-12 min-w-0 flex-1 items-center gap-2" aria-haspopup="dialog" onClick={onOpen}>
    <span className="r-main"><span className="r-title">{title}</span><span className="r-meta">{meta}</span></span>
    {amount && <span className="r-val">{amount}</span>}
    <Glyph name="chevron-right" className="sm chev" />
  </button>;
}

function SavedPlaceDetail({ place, places, expenses, serviceLogs, historyLoading, historyError, onRetryHistory, offline, canManage, onClose, onEdit, onRemove, onToggleFavorite, onLink, onDismiss, onOpenExpense, onOpenServiceLog }: {
  place: SavedPlace;
  places: SavedPlace[];
  expenses: Expense[];
  serviceLogs: ServiceLog[];
  historyLoading: boolean;
  historyError?: unknown;
  onRetryHistory: () => void;
  offline: boolean;
  canManage: boolean;
  onClose: () => void;
  onEdit: () => void;
  onRemove: () => void;
  onToggleFavorite: () => void;
  onLink: (kind: "expense" | "service", id: number, linked: boolean) => Promise<boolean>;
  onDismiss: (kind: "expense" | "service", id: number) => void;
  onOpenExpense: (expense: Expense) => void;
  onOpenServiceLog: (log: ServiceLog) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [linkChoice, setLinkChoice] = useState("");
  const visits = useMemo(() => buildSavedPlaceHistory(place, expenses, serviceLogs), [place, expenses, serviceLogs]);
  const suggestions = useMemo(() => suggestSavedPlaceLinks(place, expenses, serviceLogs, places), [place, expenses, serviceLogs, places]);
  const candidates = useMemo(() => savedPlaceLinkCandidates(place, expenses, serviceLogs, places), [place, expenses, serviceLogs, places]);
  const price = lastSavedPlacePrice(visits);
  const lastVisit = visits[0] ?? null;
  const directions = hasSavedPlacePoint(place) ? savedPlaceDirections(place) : null;
  const expenseCandidates = candidates.filter((candidate): candidate is Extract<SavedPlaceRecordCandidate, { kind: "expense" }> => candidate.kind === "expense");
  const serviceCandidates = candidates.filter((candidate): candidate is Extract<SavedPlaceRecordCandidate, { kind: "service" }> => candidate.kind === "service");
  const selectedCandidate = candidates.find(candidate => linkChoice === (candidate.kind === "expense"
    ? `expense:${candidate.expense.id}` : `service:${candidate.log.id}`));

  async function linkChoiceRecord() {
    if (!selectedCandidate) return;
    const { kind } = selectedCandidate;
    const id = kind === "expense" ? selectedCandidate.expense.id : selectedCandidate.log.id;
    if (await onLink(kind, id, true)) {
      setLinkChoice(current => current === linkChoice ? "" : current);
    }
  }

  const subtitle = [savedPlaceCategoryLabel(place.category), place.address].filter(Boolean).join(" · ");
  return <MobileSheet className="saved-places-sheet saved-place-detail-sheet" title={place.name} sub={subtitle} onClose={onClose}>
    <div className="saved-place-detail text-content text-caption wrap-anywhere">
      <div className="saved-place-detail-top flex items-start gap-2.5">
        <span className={`op-ico ${categoryTint[place.category]}`}><Glyph name={categoryGlyph[place.category]} /></span>
        <div className="saved-place-detail-text grid min-w-0 flex-1 gap-1">
          {place.note && <p>{place.note}</p>}
          <p className={placePrivacy}><Glyph name="lock" className="sm" />{t("SavedPlaces.privateNote")}</p>
        </div>
        {canManage && <button type="button" className={"saved-place-fav grid size-tap flex-none place-items-center rounded-full" + (place.favorite ? " on" : "")}
          aria-pressed={place.favorite} aria-label={place.favorite ? t("SavedPlaces.removeFromFavorites") : t("SavedPlaces.addToFavorites")}
          onClick={onToggleFavorite}><Glyph name="star" /></button>}
      </div>

      {!historyLoading && !offline && !historyError && <section className="saved-place-summary rounded-(--r-card) bg-(--surface-1) p-3 [border:1px_solid_var(--line)]" aria-label={t("SavedPlaces.relatedHistory")}>
        <p><strong>{t("SavedPlaces.lastVisit")}: </strong>{lastVisit ? visitDate(lastVisit) : t("SavedPlaces.neverVisited")}</p>
        {price ? <p className="saved-place-price font-[number:var(--weight-semibold)] text-content tabular-nums">{historicalPriceText(price)}</p> : <p>{t("SavedPlaces.noPrice")}</p>}
      </section>}

      {directions && <section>
        <h3>{t("SavedPlaces.directions")}</h3>
        <div className="saved-place-links flex flex-wrap gap-2">
          <a href={directions.yandex} target="_blank" rel="noopener noreferrer">
            {t("SavedPlaces.yandexDirections")} <Glyph name="arrow-up-right" className="sm" />
          </a>
          <a href={directions.twoGis} target="_blank" rel="noopener noreferrer">
            {t("SavedPlaces.twoGis")} <Glyph name="arrow-up-right" className="sm" />
          </a>
        </div>
      </section>}

      {offline && <p role="status">{t("SavedPlaces.offlineHistory")}</p>}
      {historyError ? <div role="alert">
        <p>{getErrorMessage(historyError)}</p>
        <button type="button" className="btn-ghost" onClick={onRetryHistory}>{t("SavedPlaces.retry")}</button>
      </div> : null}
      {historyLoading && <p role="status">{t("SavedPlaces.loadingHistory")}</p>}

      {suggestions.length > 0 && <section className="saved-place-records-section">
        <h3>{t("SavedPlaces.suggestions")}</h3>
        <ul className={placeRecords}>
          {suggestions.map(suggestion => {
            const kind = suggestion.kind;
            const id = kind === "expense" ? suggestion.expense.id : suggestion.log.id;
            const reason = suggestion.matchedBy === "brand" ? t("SavedPlaces.suggestionBrand") : t("SavedPlaces.suggestionName");
            return <li key={`suggestion-${kind}-${id}`}>
              <PlaceRecordButton title={suggestionTitle(suggestion)} meta={`${suggestionDate(suggestion)} · ${reason}`}
                amount={suggestionAmount(suggestion)}
                onOpen={() => suggestion.kind === "expense" ? onOpenExpense(suggestion.expense) : onOpenServiceLog(suggestion.log)} />
              {canManage && <>
                <button type="button" className="saved-place-link-btn" onClick={() => onLink(kind, id, true)}>
                  {t("SavedPlaces.link")}
                </button>
                <button type="button" className="saved-place-link-btn" onClick={() => onDismiss(kind, id)}>
                  {t("SavedPlaces.dismiss")}
                </button>
              </>}
            </li>;
          })}
        </ul>
      </section>}

      <section className="saved-place-records-section">
        <h3>{t("SavedPlaces.relatedHistory")}</h3>
        {visits.length > 0 ? <ul className={placeRecords}>
          {visits.map(visit => {
            const kind = visit.kind;
            const id = kind === "expense" ? visit.expense.id : visit.log.id;
            return <li key={`visit-${kind}-${id}`}>
              <PlaceRecordButton title={visitTitle(visit)} meta={visitMeta(visit)} amount={visitAmount(visit)}
                onOpen={() => visit.kind === "expense" ? onOpenExpense(visit.expense) : onOpenServiceLog(visit.log)} />
              {canManage && <button type="button" className="saved-place-unlink"
                aria-label={t("SavedPlaces.unlink")} title={t("SavedPlaces.unlink")}
                onClick={() => onLink(kind, id, false)}><Glyph name="xmark" className="sm" /></button>}
            </li>;
          })}
        </ul> : !historyLoading && !offline && !historyError && <p className="saved-place-empty-history text-secondary">{t("SavedPlaces.noLinkedHistory")}</p>}
      </section>

      {canManage && <section className="saved-place-link-section">
        <h3>{t("SavedPlaces.linkExisting")}</h3>
        {candidates.length > 0 ? <>
          <label>{t("SavedPlaces.linkExisting")}
            <select className="input" value={selectedCandidate ? linkChoice : ""} onChange={event => setLinkChoice(event.currentTarget.value)}>
              <option value="">{t("SavedPlaces.chooseRecord")}</option>
              {expenseCandidates.length > 0 && <optgroup label={t("SavedPlaces.expensesGroup")}>
                {expenseCandidates.map(candidate => {
                  const id = candidate.expense.id;
                  return <option key={`opt-expense-${id}`} value={`expense:${id}`}>{candidateLabel(candidate)}</option>;
                })}
              </optgroup>}
              {serviceCandidates.length > 0 && <optgroup label={t("SavedPlaces.workshopGroup")}>
                {serviceCandidates.map(candidate => {
                  const id = candidate.log.id;
                  return <option key={`opt-service-${id}`} value={`service:${id}`}>{candidateLabel(candidate)}</option>;
                })}
              </optgroup>}
            </select>
          </label>
          <button type="button" className="btn-ghost" disabled={!selectedCandidate} onClick={linkChoiceRecord}>{t("SavedPlaces.link")}</button>
        </> : <p className="saved-place-empty-history text-secondary">{t("SavedPlaces.noRecordsToLink")}</p>}
      </section>}

      {canManage && (confirming ? <div className="saved-place-confirm grid gap-2 rounded-(--r-card) bg-(--surface-1) p-3 [border:1px_solid_var(--line)]" role="alert">
        <p>{t("SavedPlaces.confirmDelete")}</p>
        <div className={placeActions}>
          <button type="button" className="btn-ghost" onClick={() => setConfirming(false)}>{t("SavedPlaces.cancel")}</button>
          <button type="button" className="btn-ghost saved-place-danger" onClick={onRemove}>{t("SavedPlaces.confirmRemove")}</button>
        </div>
      </div> : <div className={placeActions}>
        <button type="button" className="btn-ghost" onClick={onEdit}>{t("SavedPlaces.edit")}</button>
        <button type="button" className="btn-ghost saved-place-danger" onClick={() => setConfirming(true)}>
          {t("SavedPlaces.delete")}
        </button>
      </div>)}
    </div>
  </MobileSheet>;
}

export default function SavedPlacesSection({ parking, onOpenExpense }: {
  parking?: ParkingSession | null;
  onOpenExpense: (expense: Expense) => void;
}) {
  const { user, car, isOnline, isArchived, notify, sheets } = useMobile();
  const { canWriteSavedPlaces } = useGarageAccess();
  const canManage = canWriteSavedPlaces && !isArchived;
  const { places, conflicts, importFailed, retryImport, save, resolveConflicts, loading, loadFailed, refreshing, retryLoad } =
    useSavedPlaces(user.id, car.id, car.name);
  const history = usePlaceHistory(isOnline && places.length > 0);
  const [category, setCategory] = useState<SavedPlaceFilter>("all");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [mapFailed, setMapFailed] = useState(false);
  const [tilesAllowed, setTilesAllowed] = useState(false);
  const filtered = useMemo(() => filterSavedPlaces(places, { category, favoritesOnly } satisfies SavedPlaceFilterState),
    [places, category, favoritesOnly]);
  const mapped = useMemo(() => filtered.filter(hasSavedPlacePoint), [filtered]);
  const map = useMemo(() => savedPlacesMap(mapped), [mapped]);
  const histories = useMemo(() => new Map(places.map(place =>
    [place.id, buildSavedPlaceHistory(place, history.expenses, history.serviceLogs)])),
    [places, history.expenses, history.serviceLogs]);

  useEffect(() => {
    setCategory("all");
    setFavoritesOnly(false);
    setSheet(null);
    setTilesAllowed(false);
  }, [user.id, car.id]);

  useEffect(() => {
    setMapFailed(false);
  }, [filtered]);

  const parkingPoint: PlacePoint | null = parking && parking.latitude !== null && parking.longitude !== null
    ? { latitude: parking.latitude, longitude: parking.longitude } : null;
  const centerHint = places.find(hasSavedPlacePoint) ?? defaultPlaceMapCenter;
  const selected = sheet?.kind === "detail" ? places.find(place => place.id === sheet.id) : undefined;
  const editingPlace = sheet?.kind === "editor" ? sheet.place : undefined;

  async function chooseConflict(mode: "local" | "server") {
    if (mode === "server") {
      if (!await resolveConflicts(mode)) notify(t("SavedPlaces.storageError"));
      return;
    }
    const pending = loadSavedPlaceConflicts(user.id, car.id);
    if (pending.length === 0) return;
    const next = keepLocalSavedPlaceConflicts(loadSavedPlaces(user.id, car.id), pending);
    if (!await save(next, pending)) notify(t("SavedPlaces.storageError"));
  }

  async function toggleFavorite(place: SavedPlace) {
    const updated = withSavedPlaceFavorite(place, !place.favorite);
    if (!await save(places.map(item => item.id === updated.id ? updated : item))) {
      notify(t("SavedPlaces.storageError"));
    }
  }

  async function linkRecord(place: SavedPlace, kind: "expense" | "service", id: number, linked: boolean) {
    const updated = withSavedPlaceLink(place, kind, id, linked);
    const saved = await save(places.map(item => item.id === updated.id ? updated : item));
    if (!saved) notify(t("SavedPlaces.storageError"));
    return saved;
  }

  async function dismissRecord(place: SavedPlace, kind: "expense" | "service", id: number) {
    const updated = withSavedPlaceDismissal(place, kind, id);
    if (!updated || !await save(places.map(item => item.id === updated.id ? updated : item))) {
      notify(t("SavedPlaces.storageError"));
    }
  }

  async function removePlace(place: SavedPlace) {
    if (!await save(places.filter(item => item.id !== place.id))) {
      notify(t("SavedPlaces.storageError"));
      return;
    }
    setSheet(current => current === sheet ? null : current);
    notify(t("SavedPlaces.placeRemoved"));
  }

  async function submitEditor(input: SavedPlaceInput): Promise<boolean> {
    try {
      const saved = editingPlace ? updateSavedPlace(editingPlace, input) : createSavedPlace(input);
      const next = editingPlace
        ? places.map(place => place.id === saved.id ? saved : place)
        : [...places, saved];
      if (!await save(next)) return false;
      setSheet(current => current === sheet ? { kind: "detail", id: saved.id } : current);
      return true;
    } catch {
      return false;
    }
  }

  return <section className="auto-section road-places grid min-w-0 gap-2.5" aria-labelledby="saved-places-title">
    <div className="auto-section-title">
      <h2 id="saved-places-title">{t("SavedPlaces.title")}</h2>
      {canManage && <button type="button" aria-haspopup="dialog" onClick={() => setSheet({ kind: "editor" })}>
        <Glyph name="plus" className="sm" />{t("SavedPlaces.add")}
      </button>}
    </div>
    {places.length > 0 && <div className="saved-places-filters flex flex-wrap gap-x-0.5" role="group" aria-label={t("SavedPlaces.filterLabel")}>
      {SAVED_PLACE_FILTERS.map(filter => <button key={filter} type="button"
        aria-pressed={category === filter} onClick={() => setCategory(filter)}>
        {filter === "all" ? t("SavedPlaces.filterAll") : savedPlaceCategoryLabel(filter)}
      </button>)}
      <button type="button" className="saved-places-fav-filter" aria-pressed={favoritesOnly}
        onClick={() => setFavoritesOnly(!favoritesOnly)}>
        <Glyph name="star" className="sm" />{t("SavedPlaces.filterFavorites")}
      </button>
    </div>}
    {importFailed && <div className="saved-place-conflict grid gap-2 rounded-(--r-card) bg-(--surface-1) p-3 [border:1px_solid_var(--line)]" role="alert">
      <p>{t("SavedPlaces.storageError")}</p>
      <button type="button" className="btn-ghost" onClick={retryImport}>{t("SavedPlaces.retry")}</button>
    </div>}
    {conflicts.length > 0 && <div className="saved-place-conflict grid gap-2 rounded-(--r-card) bg-(--surface-1) p-3 [border:1px_solid_var(--line)]" role="alert">
      <p>{t("SavedPlaces.conflictNotice", { names: conflicts.map(conflict => conflict.name).join(", ") })}</p>
      <div className={placeActions}>
        {canManage && <button type="button" className="btn-ghost" onClick={() => chooseConflict("local")}>
          {t("SavedPlaces.conflictKeepMine")}
        </button>}
        <button type="button" className="btn-ghost" onClick={() => chooseConflict("server")}>
          {t("SavedPlaces.conflictKeepServer")}
        </button>
      </div>
    </div>}
    {loadFailed && <div className="flex flex-wrap items-center justify-between gap-2" role="status">
      <p className="min-w-0 flex-[1_1_180px] text-caption text-secondary">
        {places.length ? t("R5Service.cachedPlaces") : t("R5Service.placesFailed")}
      </p>
      <button type="button" className="btn-ghost" onClick={() => void retryLoad()} disabled={!isOnline || refreshing}
        aria-busy={refreshing}>{t("SavedPlaces.retry")}</button>
    </div>}
    {places.length === 0 ? !loadFailed && <p className="mobile-empty" role="status">
      {loading ? t("R5Service.placesLoading") : t("SavedPlaces.noSavedPlacesYetOnlyYouCanSee")}
    </p>
      : filtered.length === 0 ? <p className="mobile-empty">{t("SavedPlaces.emptyFiltered")}</p> : <>
      {mapped.length > 0 && <>
        <div className="saved-places-map" role="group" aria-label={t("SavedPlaces.mapLabel")}>
          {tilesAllowed && !mapFailed && map.tiles.map(tile => <img key={tile.url} src={tile.url} alt="" draggable={false}
            referrerPolicy="origin" onError={() => setMapFailed(true)}
            style={{ left: `${100 * tile.left / mapWidth}%`, top: `${100 * tile.top / mapHeight}%` }} />)}
          {mapped.map((place, index) => {
            const pin = map.pins[index];
            if (!pin) return null;
            return <button type="button" key={place.id} className={"saved-place-pin " + place.category} disabled={!tilesAllowed}
              aria-label={place.name} title={place.name} onClick={() => setSheet({ kind: "detail", id: place.id })}
              style={{ left: `${100 * pin.left / mapWidth}%`, top: `${100 * pin.top / mapHeight}%` }}>
              <Glyph name={categoryGlyph[place.category]} className="sm" />
            </button>;
          })}
          {!tilesAllowed && <div className="saved-map-consent absolute inset-0 z-2 grid place-content-center justify-items-center gap-2 rounded-(--r-card) bg-(--surface-1) p-4 text-center text-caption text-secondary [border:1px_solid_var(--line)]" role="group" aria-label={t("SavedPlaces.mapLabel")}>
            <p>{t("SavedPlaces.mapConsent")}</p>
            <button type="button" className="btn-ghost" onClick={() => setTilesAllowed(true)}>{t("SavedPlaces.showMap")}</button>
          </div>}
        </div>
        <div className={mapAttribution}>
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
            {t("SavedPlaces.mapAttribution")}
          </a>
          {mapFailed && <small role="status">{t("SavedPlaces.mapUnavailable")}</small>}
        </div>
      </>}
      <div className="r-list mobile-flat-list saved-places-list">
        {filtered.map(place => {
          const visits = histories.get(place.id) ?? [];
          const price = lastSavedPlacePrice(visits);
          const lastVisit = visits[0] ?? null;
          const meta = [savedPlaceCategoryLabel(place.category), place.address].filter(Boolean).join(" · ");
          const historyLine = price ? listHistoricalText(price)
            : lastVisit ? t("SavedPlaces.listLastVisit", { date: visitDate(lastVisit) }) : "";
          return <div className="saved-place-row relative flex items-center gap-1" key={place.id}>
            <button type="button" className="saved-place-open flex min-h-[54px] min-w-0 flex-1 items-center gap-2.5" aria-haspopup="dialog"
              onClick={() => setSheet({ kind: "detail", id: place.id })}>
              <span className={`op-ico ${categoryTint[place.category]}`}><Glyph name={categoryGlyph[place.category]} /></span>
              <span className="r-main">
                <span className="r-title">{place.name}</span>
                <span className="r-meta">{meta}</span>
                {historyLine && <span className="r-meta saved-place-history-meta">{historyLine}</span>}
              </span>
              <Glyph name="chevron-right" className="sm chev" />
            </button>
            {canManage && <button type="button" className={"saved-place-fav grid size-tap flex-none place-items-center rounded-full" + (place.favorite ? " on" : "")}
              aria-pressed={place.favorite} aria-label={place.favorite ? t("SavedPlaces.removeFromFavorites") : t("SavedPlaces.addToFavorites")}
              onClick={() => toggleFavorite(place)}><Glyph name="star" /></button>}
          </div>;
        })}
      </div>
      <p className={placePrivacy}><Glyph name="lock" className="sm" />{t("SavedPlaces.privateNote")}</p>
    </>}
    {sheet?.kind === "editor" && <SavedPlaceEditor key={editingPlace?.id ?? "new"} place={editingPlace}
      parkingPoint={parkingPoint} centerHint={centerHint} onSubmit={submitEditor}
      onCancel={() => setSheet(editingPlace ? { kind: "detail", id: editingPlace.id } : null)} />}
    {sheet?.kind === "detail" && selected && <SavedPlaceDetail key={selected.id} place={selected} places={places}
      expenses={history.expenses} serviceLogs={history.serviceLogs} historyLoading={history.loading}
      historyError={history.error} onRetryHistory={history.retry} offline={!isOnline} canManage={canManage}
      onClose={() => setSheet(null)}
      onEdit={() => setSheet({ kind: "editor", place: selected })}
      onRemove={() => removePlace(selected)}
      onToggleFavorite={() => toggleFavorite(selected)}
      onLink={(kind, id, linked) => linkRecord(selected, kind, id, linked)}
      onDismiss={(kind, id) => dismissRecord(selected, kind, id)}
      onOpenExpense={expense => { setSheet(null); onOpenExpense(expense); }}
      onOpenServiceLog={log => { setSheet(null); sheets.handleOpenServiceLog(log); }} />}
  </section>;
}
