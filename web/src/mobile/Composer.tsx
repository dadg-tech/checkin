import "../styles/secondary.css";
import { lazy, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type SubmitEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ReadingInput } from "../components/ReadingInput.tsx";
import { SheetHost } from "../components/SheetHost.ts";
import { cycleDialogFocus } from "../ui/cycleDialogFocus.ts";
import { ExpenseAnomalyGuard } from "../features/expenses/sheet/ExpenseAnomalyGuard.tsx";
import type { ExpenseAnomalyWarning } from "../lib/expense-anomaly-guard.ts";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { repeatExpense } from "../lib/draft.ts";
import { todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { displayCarName } from "../lib/car-name.ts";
import { locale, t } from "../lib/i18n.ts";
import { distanceLabel, formatKopecks, formatOdometerKm, ledgerLabel, parseOdometerKm } from "../lib/money.ts";
import { useExpenseHistoryQuery, useTripsQuery } from "../lib/queries.ts";
import { regional } from "../lib/regional.ts";
import { useDrag } from "@use-gesture/react";
import { resistance, shouldCommit } from "../lib/gesture.ts";
import { prefersReducedMotion } from "../lib/motion.ts";
import { telegramHaptic } from "../lib/telegram.ts";
import { captureAnchor, consumeAnchor, morphFromRect, type SharedElementHandle } from "../lib/motion/sharedElement.ts";
import { ComposerDecision, useComposerDialog } from "./ComposerDialog.tsx";
import { composeAmount, ComposerSaveError, useComposerSave, type ReviewField, type ReviewFields } from "./ComposerSave.ts";
import { Dictation } from "./Dictation.tsx";
import { composeReview, expenseKinds, parseComposeDraft, type ComposeKind } from "./draft.ts";
import { findLastFuelExpense, fuelRepeatPrefill } from "./fuel-repeat.ts";
import { isMoneyRefund } from "./MoneyData.ts";
import { useMobile, type ComposeSource } from "./context.ts";
import { Glyph } from "./ui.tsx";
import "./Composer.css";

const DashboardMileageScan = lazy(() => import("../components/DashboardMileageScan.tsx").then(m => ({ default: m.DashboardMileageScan })));

type KindOption = [ComposeKind, string, string];
const groups: [string, string, KindOption[]][] = [
  ["Расходы", "Expenses", [
    ["fuel", "Заправка", "Fuel"], ["wash", "Мойка", "Car wash"], ["parking", "Оплата парковки", "Parking payment"],
    ["insurance", "Страховка", "Insurance"], ["service", "Сервис", "Service"], ["expense", "Другой расход", "Other expense"],
  ]],
  ["Автомобиль", "Car", [
    ["note", "Заметка", "Note"], ["odometer", "Пробег", "Mileage"], ["issue", "Замечание", "Issue"],
    ["work", "Выполненная работа", "Completed work"], ["reminder", "Задача обслуживания", "Maintenance task"],
  ]],
  ["В дороге", "On the road", [["park", "Таймер парковки", "Parking timer"], ["trip", "Начало поездки", "Start a trip"]]],
];

function KindOptions({ fuelOnly }: { fuelOnly: boolean }) {
  if (fuelOnly) return <option value="fuel">{kindLabel("fuel")}</option>;
  return groups.map(([ru, en, options]) => <optgroup key={en} label={t(ru, en)}>
    {options.map(([value, russian, english]) => <option key={value} value={value}>{t(russian, english)}</option>)}
  </optgroup>);
}

function kindLabel(kind: ComposeKind) {
  for (const [, , options] of groups) {
    const match = options.find(([value]) => value === kind);
    if (match) return t(match[1], match[2]);
  }
  return "";
}

interface Props { source: ComposeSource; initialKind?: ComposeKind | null; onClose: () => void }
type Draft = ReturnType<typeof parseComposeDraft>;
type WorkSheetComponent = typeof import("./Service.tsx")["ServiceWorkSheet"];
type WorkData = NonNullable<Parameters<WorkSheetComponent>[0]["draft"]>;
type WorkSheet = { Component: WorkSheetComponent; draft: WorkData };
const acceptedFiles = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
const quickKinds = ["fuel", "wash", "parking", "service", "insurance"] as const;
const repeatKinds = [...quickKinds, "expense"] as const;
const maxFileSize = 10 * 1024 * 1024;
const append = (base: string, added: string) => [base.trim(), added.trim()].filter(Boolean).join(" ");
const editKey = (type: ComposeKind, field: ReviewField) =>
  field === "date" || field === "odometerKm" || (field === "amount" && type !== "trip") ? field : `${type}:${field}`;
type RepeatDraft = { kind: ComposeKind; values: ReviewFields; price?: number | null };

export default function Composer(props: Props) {
  const viewport = useContext(SheetHost)?.viewport;
  const { readOnly } = useGarageAccess();
  useEffect(() => {
    if (readOnly) props.onClose();
  }, [readOnly]);
  if (readOnly || !viewport) return null;
  return createPortal(<ComposerEntry {...props} />, viewport);
}

function ComposerEntry({ source, initialKind, onClose }: Props) {
  const mobile = useMobile();
  const { canWriteNonFuel } = useGarageAccess();
  const fuelOnly = !canWriteNonFuel;
  const [now] = useState(() => new Date());
  const [date] = useState(todayIso);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [review, setReview] = useState<{ draft: Draft; kind: ComposeKind } | null>(
    initialKind && (canWriteNonFuel || initialKind === "fuel") ? { draft: { kind: "note" }, kind: initialKind } : null);
  const [manual, setManual] = useState<ComposeKind | null>(null);
  const [edits, setEdits] = useState<Record<string, { value: string; initial: string }>>({});
  const [repeated, setRepeated] = useState<RepeatDraft>();
  const [resetRepeat, setResetRepeat] = useState(false);
  const [voice, setVoice] = useState(source === "voice");
  const [entered, setEntered] = useState(source !== "voice");
  const [voiceUsed, setVoiceUsed] = useState(false);
  const [voiceError, setVoiceError] = useState("");
  const [message, setMessage] = useState("");
  const [invalid, setInvalid] = useState<{ field: ReviewField; error: string } | null>(null);
  const [discard, setDiscard] = useState(false);
  const [saving, setSaving] = useState(false);
  const [anomalyWarnings, setAnomalyWarnings] = useState<{ warnings: ExpenseAnomalyWarning[]; signature: string } | null>(null);
  const anomalyConfirmed = useRef<string | null>(null);
  const anomalyBox = useRef<HTMLDivElement>(null);
  const [workSheet, setWorkSheet] = useState<WorkSheet | null>(null);
  const activeSave = useRef(false);
  const startedPicker = useRef(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const root = useRef<HTMLElement>(null);
  const morph = useRef<SharedElementHandle | null>(null);
  const morphTried = useRef(false);
  const persistence = useComposerSave();
  const { currency } = useCarScope();
  const history = useExpenseHistoryQuery(entered && mobile.isOnline);
  const recent = history.data?.items.slice(0, 50).filter(expense => !isMoneyRefund(expense) &&
    (canWriteNonFuel || expense.category === "fuel") && expense.energyWh == null && !expense.chargingType) ?? [];
  const counts = new Map<string, number>();
  for (const { category } of recent) counts.set(category, (counts.get(category) ?? 0) + 1);
  const frequent = quickKinds.filter(kind => canWriteNonFuel || kind === "fuel")
    .sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0)).slice(0, 3);
  const repeat = recent.find(expense => expense.amountKopecks > 0 &&
    (expense.ledgerCurrency ?? currency) === currency && repeatKinds.some(kind => expenseKinds[kind] === expense.category));
  const lastFuel = findLastFuelExpense(recent, currency);
  const trips = useTripsQuery(true);
  const activeTrip = trips.data?.items[0];
  const [tripChoice, setTripChoice] = useState<{ id: number; checked: boolean } | null>(null);
  const hasEdits = Object.keys(edits).length > 0;
  const hasDraft = Boolean(text || file || manual || hasEdits || tripChoice);
  const fuelPriceHint = repeated?.price ?? null;
  const tripId = activeTrip?.id;
  const checked = tripId !== undefined && (tripChoice?.id === tripId ? tripChoice.checked : mobile.page === "road");
  const reviewKind = review?.kind;
  const tripEligible = reviewKind !== undefined && (reviewKind === "work" || expenseKinds[reviewKind] !== undefined);
  const tripMembership = !tripEligible || tripId === undefined ? undefined : checked ? tripId : 0;
  const { pending, replay } = persistence;
  const partial = pending?.phase === "note";
  const canCorrectNote = partial && !replay;
  const unconfirmed = pending?.phase === "unconfirmed";
  const editing = !saving && !pending;
  const editingNote = !saving && (editing || canCorrectNote);
  const displayedTrip = replay ? replay.input.tripId : tripMembership;
  const parkConflict = reviewKind === "park" && persistence.activeParking;
  const tripConflict = reviewKind === "trip" && activeTrip;
  const blocked = fuelOnly && reviewKind && reviewKind !== "fuel" ? t("R5Capture.fuelOnly") :
    !mobile.isOnline && file ? t("ComposerSave.connectToTheInternetToSaveTheAttachment") :
    pending || saving ? "" : parkConflict ?
    t("Composer.parkingIsAlreadyActiveEndItOnThe") : tripConflict ?
    t("Composer.aTripIsAlreadyActiveEndItIn") : "";

  useEffect(() => {
    if (!file?.type.startsWith("image/")) {
      setPreview("");
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function cancelMorph() {
    morph.current?.cancel();
    morph.current = null;
  }

  useLayoutEffect(() => {
    if (!entered || morphTried.current || !root.current) return;
    morphTried.current = true;
    const anchor = consumeAnchor("record-entry");
    if (anchor) morph.current = morphFromRect(root.current, anchor, { initialOpacity: .85 });
  }, [entered]);

  useEffect(() => () => {
    morph.current?.cancel();
    morph.current = null;
  }, []);

  function requestClose() {
    if (activeSave.current) return;
    cancelMorph();
    if (pending || hasDraft) setDiscard(true);
    else onClose();
  }

  function openReview(override = manual, raw = text) {
    const draft = parseComposeDraft(raw, date, mobile.car.odometerKm, regional.distance);
    const next = composeReview(draft, override, !!raw.trim(), canWriteNonFuel);
    if (!next) {
      setMessage(t("R5Capture.fuelReview"));
      return;
    }
    setManual(override);
    setReview(next);
    setMessage("");
    setInvalid(null);
    setAnomalyWarnings(null);
    anomalyConfirmed.current = null;
  }

  function repeatLastExpense() {
    if (!repeat || hasDraft) return;
    const kind = repeatKinds.find(kind => expenseKinds[kind] === repeat.category);
    if (!kind) return;
    const prefill = repeatExpense(repeat, date);
    setRepeated({ kind, values: { amount: prefill.amountInput, text: prefill.comment, liters: prefill.litersInput } });
    openReview(kind, "");
  }

  function repeatLastRefuel() {
    if (!lastFuel || hasDraft) return;
    const prefill = fuelRepeatPrefill(lastFuel);
    setRepeated({ kind: "fuel", price: prefill.pricePerLiterKopecks,
      values: { amount: prefill.amountInput, text: prefill.comment, liters: prefill.litersInput } });
    openReview("fuel", "");
  }

  function recognized(value: string) {
    const next = append(text, value);
    setVoice(false);
    setText(next);
    setVoiceUsed(true);
    setVoiceError("");
    if (!entered) {
      openReview(null, next);
      setEntered(true);
    } else {
      requestAnimationFrame(() => {
        textarea.current?.focus({ preventScroll: true });
        textarea.current?.setSelectionRange(next.length, next.length);
      });
    }
  }

  function recognitionError(error: string, speech: string) {
    setVoice(false);
    setEntered(true);
    setVoiceError(error);
    setVoiceUsed((value) => value || Boolean(speech));
    setText(append(text, speech));
  }

  function cancelVoice() {
    setVoice(false);
    if (!entered) {
      cancelMorph();
      onClose();
    }
  }

  function pickFile(picker: "camera" | "file") {
    if (!mobile.isOnline || navigator.onLine === false) return;
    if (picker === "camera") camera.current?.click();
    else filePicker.current?.click();
  }

  function attach(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!picked || !mobile.isOnline || activeSave.current || !editingNote) return;
    if (!acceptedFiles.has(picked.type)) {
      setMessage(t("Composer.chooseAJPEGPNGWebPImageOrA"));
      return;
    }
    if (!picked.size || picked.size > maxFileSize) {
      setMessage(t("Composer.chooseANonEmptyFileOfUpTo"));
      return;
    }
    setFile(picked);
    setMessage("");
  }

  function defaultValue(field: ReviewField) {
    if (!review) return "";
    const { kind, draft } = review;
    const previous = repeated?.kind === kind ? repeated.values[field] : undefined;
    if (field === "date") return draft.date ?? date;
    if (field === "tank") return "unknown";
    if (field === "text") return expenseKinds[kind] || kind === "note" || kind === "issue" || kind !== draft.kind ? text.trim() || previous || "" : "";
    if (field === "name" && (kind === "work" || kind === "reminder")) return draft.name || text.trim();
    if (field === "km" && kind === "trip") return carMileage ? String(carMileage) : "";
    return draft[field] === undefined ? previous ?? "" : String(draft[field]);
  }

  function fieldValue(field: ReviewField) {
    return review ? edits[editKey(review.kind, field)]?.value ?? defaultValue(field) : "";
  }

  function updateField(field: ReviewField, value: string) {
    if (!review) return;
    const key = editKey(review.kind, field);
    const initial = defaultValue(field);
    setEdits((previous) => {
      const next = { ...previous };
      if (initial === value) delete next[key];
      else next[key] = { value, initial };
      return next;
    });
    setMessage("");
    setInvalid(current => current?.field === field || (field === "date" && current?.field === "odometerKm") ? null : current);
    setAnomalyWarnings(null);
    anomalyConfirmed.current = null;
  }

  function changeKind(kind: ComposeKind) {
    if (!review || (fuelOnly && kind !== "fuel")) return;
    setManual(kind);
    setReview({ ...review, kind });
    setMessage("");
    setInvalid(null);
    setAnomalyWarnings(null);
    anomalyConfirmed.current = null;
  }

  function back() {
    if (activeSave.current) return;
    if (!review || pending) {
      requestClose();
      return;
    }
    if (repeated && !hasEdits && !file && !tripChoice && !text && review.kind === repeated.kind) {
      setRepeated(undefined);
      setManual(null);
    } else if (hasEdits && !manual && !text.trim() && review.kind !== "note" && review.kind !== "issue") {
      setManual(review.kind);
    } else if (review.kind === "note" || review.kind === "issue") {
      const key = editKey(review.kind, "text");
      const edited = edits[key]?.value;
      if (edited !== undefined) {
        setText(edited);
        setManual(review.kind);
        setEdits(previous => {
          const next = { ...previous };
          delete next[key];
          return next;
        });
      }
    }
    setReview(null);
    setMessage("");
    setInvalid(null);
    setAnomalyWarnings(null);
    anomalyConfirmed.current = null;
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!review || activeSave.current || blocked || unconfirmed || mobile.readOnly) return;
    setInvalid(null);
    const kind = review.kind;
    const values: ReviewFields = {};
    const entryDate = tripEligible ? fieldValue("date") : date;
    let odometerKm: number | undefined;
    if (!replay) {
      const data = new FormData(event.currentTarget);
      for (const field of ["name", "minutes", "amount", "liters", "fuel", "station", "tank", "text"] as const) {
        const value = data.get(field);
        if (typeof value === "string") values[field] = value.trim();
      }
      const reading = tripEligible ? "odometerKm" : "km";
      if (!partial && data.has(reading) && fieldValue(reading)) {
        const km = parseOdometerKm(fieldValue(reading));
        // An earlier entry can carry a reading below the current mileage.
        const min = kind === "reminder" || entryDate < date ? 1 : carMileage || 1;
        if (km === null || km < min) {
          const range = `${formatOdometerKm(min)} — ${formatOdometerKm(9_999_999)}`;
          setMessage("");
          setInvalid({ field: reading, error: t("RoadTripForm.enterAnOdometerReadingBetweenRange", { range }) });
          return;
        }
        if (tripEligible) odometerKm = km;
        else values.km = String(km);
      }
    }
    if (!replay && (kind === "issue" || kind === "note") && !file && !values.text) {
      setMessage("");
      setInvalid({ field: "text", error: t("Composer.enterTextOrAddAnAttachment") });
      return;
    }
    activeSave.current = true;
    setSaving(true);
    setMessage("");
    try {
      if (!pending && tripEligible && mobile.isOnline && !trips.data) {
        const latest = await trips.refetch();
        if (latest.isError) throw latest.error;
        if (latest.data?.items.length) {
          setMessage(t("Composer.chooseWhetherToIncludeThisEntryInThe"));
          return;
        }
      }
      if (kind === "work") {
        const amountKopecks = composeAmount(values.amount, true);
        const { ServiceWorkSheet } = await import("./Service.tsx");
        setWorkSheet({ Component: ServiceWorkSheet, draft: {
          name: values.name ?? "", amountKopecks, doneDate: entryDate, odometerKm: odometerKm ?? null,
          text: values.text ?? "", file, inTrip: checked, tripId: tripMembership,
        } });
        return;
      }
      let recentExpenses = history.data?.items;
      if (!pending && expenseKinds[kind] && mobile.isOnline && !recentExpenses && !history.isError) {
        const latestHistory = await history.refetch();
        recentExpenses = latestHistory.data?.items;
      }
      const savePayload = replay?.input ?? { kind, values, file, tripId: tripMembership, date: entryDate, odometerKm,
        utcOffsetMinutes: -now.getTimezoneOffset(), source: voiceUsed ? "voice" : "manual", label: kindLabel(kind) };
      const result = await persistence.save({
        ...savePayload,
        confirmedAnomalySignature: anomalyConfirmed.current,
        recentExpenses,
      });
      if (result.kind === "needsConfirmation") {
        setAnomalyWarnings({ warnings: result.warnings, signature: result.signature });
        requestAnimationFrame(() => anomalyBox.current?.scrollIntoView({ block: "nearest" }));
        return;
      }
      setAnomalyWarnings(null);
      anomalyConfirmed.current = null;
      const savedEl = form.current ?? root.current;
      if (savedEl) captureAnchor("saved-entry", savedEl);
      cancelMorph();
      onClose();
      if (result.destination === "service" && mobile.page === "service") {
        mobile.selectServiceTab("plan");
      } else if (result.destination && mobile.page !== result.destination) mobile.navigate(result.destination);
      if (result.message) {
        mobile.notify(result.message);
        telegramHaptic("success");
      }
    } catch (error) {
      setMessage(error instanceof ComposerSaveError ? error.message : getErrorMessage(error));
      telegramHaptic("error");
    } finally {
      activeSave.current = false;
      setSaving(false);
    }
  }

  const carMileage = replay?.carMileage ?? mobile.car.odometerKm;
  const tripMileageMissing = reviewKind === "trip" && !carMileage;
  const plain = reviewKind === "note" || reviewKind === "issue";
  useLayoutEffect(() => {
    if (!invalid) return;
    const control = form.current?.querySelector<HTMLElement>(`[name="${invalid.field}"]`);
    control?.focus({ preventScroll: true });
    control?.scrollIntoView({ block: "center" });
    form.current?.querySelector("#compose-field-error")?.scrollIntoView({ block: "nearest" });
  }, [invalid]);
  function fieldFeedback(field: ReviewField) {
    if (invalid?.field === field) {
      return <p id="compose-field-error" className="compose-message" role="alert">{invalid.error}</p>;
    }
    if (!review || !editing || !text.trim()) return null;
    const edit = edits[editKey(review.kind, field)];
    const parsed = defaultValue(field);
    if (!edit || !parsed || parsed === edit.initial || parsed === edit.value) return null;
    const display = field === "km" || field === "odometerKm" ? formatOdometerKm(Number(parsed)) : parsed;
    return <button type="button" className="compose-suggestion" onClick={() => {
      updateField(field, parsed);
      form.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus();
    }}>{t("Composer.useTextValue", { value: display })}</button>;
  }
  function fieldStatus(name: ReviewField) {
    if (invalid?.field === name) return { "aria-invalid": true, "aria-describedby": "compose-field-error" } as const;
  }
  const numberField = (name: ReviewField, label: string, options: { min?: number; max?: number; step?: string; required?: boolean; placeholder?: string }) =>
    <><label>{label}<input type="number" inputMode={options.step ? "decimal" : "numeric"} name={name} {...options} {...fieldStatus(name)}
      readOnly={!editing} value={fieldValue(name)} onChange={(event) => updateField(name, event.target.value)} /></label>
      {fieldFeedback(name)}</>;
  const distanceField = (name: "km" | "odometerKm", label: string) =>
    <><label>{distanceLabel(label)}<ReadingInput name={name} unit={regional.distance} required={name === "km"} {...fieldStatus(name)}
      readOnly={!editing} value={fieldValue(name)} onReading={value => updateField(name, value)} /></label>
      {fieldFeedback(name)}</>;
  const line = (name: ReviewField, label: string, required = false, maxLength = 120) =>
    <><label>{label}<input type="text" name={name} maxLength={maxLength} required={required} pattern={required ? ".*\\S.*" : undefined}
      readOnly={!editing} value={fieldValue(name)} onChange={(event) => updateField(name, event.target.value)} /></label>
      {fieldFeedback(name)}</>;
  const focusEditor = () => textarea.current?.focus({ preventScroll: true });

  if (!entered) return <Dictation onText={recognized} onError={recognitionError} onCancel={cancelVoice} />;
  if (workSheet) return <workSheet.Component draft={workSheet.draft} onClose={() => setWorkSheet(null)} onSaved={(feedback) => {
    onClose();
    if (mobile.page === "service") mobile.selectServiceTab("history");
    mobile.notify(feedback);
  }} />;

  const compact = mobile.platform === "mobile";
  const sampleAmount = currency === "RUB" ? "2 080 ₽" : `60 ${currency}`;
  const proceedLabel = saving ? t("Composer.saving") : replay ? t("Composer.retry") : reviewKind === "work" ? t("Composer.next") : review ? t("Composer.save") : t("Composer.next");
  const backLabel = review && !pending ? t("Composer.back") : t("Composer.cancel");
  const proceed = <button type="button" className="compose-next" title={proceedLabel}
    aria-label={proceedLabel} aria-describedby={review ? undefined : "compose-next-hint"}
    aria-busy={saving || undefined}
    disabled={saving || unconfirmed || Boolean(blocked) || (!review && !text.trim() && !file && !hasEdits && !repeated)}
    onClick={() => review ? form.current?.requestSubmit() : openReview()}>
    {compact ? <Glyph name={review ? "check" : "chevron-right"} /> : proceedLabel}
  </button>;

  return <ComposerFrame review={Boolean(review)} panelRef={root} onDragStart={cancelMorph} onClose={back} onFocusEditor={focusEditor} onOpen={() => {
    if (!mobile.isOnline || (source !== "camera" && source !== "file")) {
      focusEditor();
      return;
    }
    if (startedPicker.current) return;
    startedPicker.current = true;
    if (navigator.userActivation?.isActive !== false) pickFile(source);
  }}>
    <header className="compose-head">
      <button type="button" className="compose-back" aria-label={backLabel} title={backLabel} disabled={saving} onClick={back}>
        {compact ? <Glyph name={review && !pending ? "chevron-left" : "xmark"} /> : backLabel}
      </button>
      <h2 id="compose-heading" tabIndex={-1}>{review ? t("Composer.review") : t("Composer.newEntry")}</h2>
      {proceed}
    </header>
    <div className="compose-body">
      <p className="compose-context">{displayCarName(mobile.car.name)}{!tripEligible && <> · {t("Composer.today")}, {now.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}</>}</p>
      {fuelOnly && <p className="compose-context">{t("R5Capture.fuelOnly")}</p>}
      {!mobile.isOnline && !file && <p className="compose-context" role="status">{t("R5Capture.filesOffline")}</p>}
      {(message || blocked) && <p id="compose-message" className="compose-message" role="alert">{message || blocked}</p>}
      <div className="compose-voice-fallback" hidden={!voiceError || Boolean(review)}>
        <p className="compose-voice-message" role="status">{voiceError && `${voiceError} ${t("Composer.youCanEnterTextManually")}`}</p>
        <button type="button" className="compose-retry" onClick={() => setVoice(true)}>{t("Composer.retryDictation")}</button>
      </div>
      <textarea className="compose-text" ref={textarea} hidden={Boolean(review)} aria-label={t("Composer.entryText")}
        placeholder={t("Composer.refueled31LForSampleAmount", { sampleAmount: sampleAmount })}
        rows={2} value={text} onChange={(event) => { setText(event.target.value); setMessage(""); }} />
      {!review && <p className="compose-context" id="compose-next-hint">
        {repeated ? t("Composer.repeatEditsKept") : t("Composer.tapNextToReviewTheEntry")}
      </p>}
      {!review && <div className="compose-quick" role="group" aria-label={t("Composer.frequentCategories")}>
        {frequent.map(kind => <button type="button" key={kind} onClick={() => openReview(kind)}>{kindLabel(kind)}</button>)}
        {lastFuel && !hasDraft &&
          <button type="button" data-repeat-fuel="" onClick={repeatLastRefuel}>{t("Composer.repeatLastRefuel")}</button>}
        {repeat && !hasDraft && repeat.id !== lastFuel?.id &&
          <button type="button" onClick={repeatLastExpense}>{t("Composer.repeatLastExpense")}</button>}
        {repeated && <>
          <button type="button" data-repeat-fuel={repeated.kind === "fuel" ? "" : undefined} onClick={() => openReview(repeated.kind)}>
            {repeated.kind === "fuel" ? t("Composer.repeatLastRefuel") : t("Composer.repeatLastExpense")}
          </button>
          <button type="button" onClick={() => setResetRepeat(true)}>{t("Composer.resetRepeat")}</button>
        </>}
      </div>}
      {review && <form className="compose-review" ref={form} onSubmit={(event) => void submit(event)} aria-busy={saving}
        aria-describedby="compose-message" onKeyDown={(event) => {
          const target = event.target;
          if (event.key !== "Enter" || event.nativeEvent.isComposing || !(target instanceof HTMLInputElement)) return;
          if (target.type === "checkbox" || target.type === "radio" || target.type === "date" || target.type === "file") return;
          event.preventDefault();
          form.current?.requestSubmit();
        }}>
        <label>{t("Composer.category")}<select name="kind" value={review.kind} disabled={!editing} onChange={(event) => changeKind(event.target.value as ComposeKind)}>
          <KindOptions fuelOnly={fuelOnly} />
        </select></label>
        <div className="compose-fields">
          {reviewKind === "trip" && line("name", t("Composer.route"), true, 80)}
          {tripMileageMissing && distanceField("km", t("Composer.startingOdometerKm"))}
          {reviewKind === "work" && line("name", t("Composer.work"), true)}
          {reviewKind === "reminder" && <>{line("name", t("Composer.task"), true)}
            {distanceField("km", t("Composer.dueInKm"))}</>}
          {reviewKind === "odometer" && <>
            {regional.distance === "km" ? numberField("km", t("Composer.mileageKm"), { required: true, min: carMileage || 1, max: 9_999_999 })
              : distanceField("km", t("Composer.mileageKm"))}
            <Suspense fallback={null}>
              <DashboardMileageScan minimum={carMileage} disabled={!editing} onConfirm={km => updateField("km", String(km))} />
            </Suspense>
          </>}
          {reviewKind === "park" && <>{line("name", t("Composer.location"))}
            {numberField("minutes", t("Composer.timerMin"), { min: 5, max: 1440, placeholder: t("Composer.noTimer") })}</>}
          {(reviewKind === "trip" || tripEligible) && numberField("amount", ledgerLabel(reviewKind === "trip" ? t("Composer.budget") : t("Composer.amount")), {
            step: "0.01", min: reviewKind === "work" ? 0 : 0.01, max: 100_000_000, required: reviewKind !== "work",
            placeholder: reviewKind === "work" ? t("Composer.noExpense") : undefined,
          })}
          {reviewKind === "fuel" && <>
            {fuelPriceHint !== null && <p className="compose-fuel-price" role="status">
              {t("Composer.lastPricePerLiter", { price: formatKopecks(fuelPriceHint, { currency, alwaysShowKopecks: true }) })}
            </p>}
            {numberField("liters", t("Composer.volumeL"), { min: 0.001, max: 9999.999, step: "0.001" })}
            {line("fuel", t("Composer.fuel"))}{line("station", t("Composer.station"))}
            <label>{t("Composer.tankAfterRefueling")}
              <select name="tank" value={fieldValue("tank")} disabled={!editing} onChange={event => updateField("tank", event.target.value)}>
                <option value="unknown">{t("ExpenseRow.tankUnknown")}</option>
                <option value="full">{t("ExpenseSheet.fullTank")}</option>
                <option value="partial">{t("CsvPreview.partialTank")}</option>
              </select>
            </label>
          </>}
          {tripEligible && <>
            <label>{t("Composer.date")}<input type="date" name="date" required max={date} readOnly={!editing}
              value={fieldValue("date")} onChange={event => updateField("date", event.target.value)} /></label>
            {fieldFeedback("date")}
            {distanceField("odometerKm", t("Composer.mileageKm"))}
          </>}
          {displayedTrip !== undefined && <label className="compose-trip">
            {t("Composer.addToTheActiveTrip")}
            <input type="checkbox" name="inTrip" disabled={!editing} checked={displayedTrip > 0} onChange={(event) => {
              if (tripId !== undefined) setTripChoice({ id: tripId, checked: event.target.checked });
            }} />
          </label>}
          <label className="compose-comment">{plain ? t("Composer.text") : t("Composer.comment")}
            <textarea rows={2} name="text" required={plain && !file} {...fieldStatus("text")} readOnly={!editingNote}
              value={fieldValue("text")} onChange={(event) => updateField("text", event.target.value)} />
          </label>
          {fieldFeedback("text")}
        </div>
      </form>}
      {file && <div className="compose-file"><span>{preview ? <img src={preview} alt="" /> : <Glyph name="doc" />}{file.name}</span>
        <button type="button" aria-label={t("Composer.removeAttachment")} disabled={!editingNote} onClick={() => {
          setFile(null);
          setMessage("");
        }}><Glyph name="xmark" /></button>
      </div>}
      <ExpenseAnomalyGuard
        warnings={anomalyWarnings?.warnings ?? null}
        boxRef={anomalyBox}
        isBusy={saving}
        onConfirm={() => {
          if (!anomalyWarnings) return;
          anomalyConfirmed.current = anomalyWarnings.signature;
          setAnomalyWarnings(null);
          form.current?.requestSubmit();
        }}
        onDismiss={() => {
          setAnomalyWarnings(null);
          anomalyConfirmed.current = null;
        }}
      />
      {!message && !blocked && <p id="compose-message" className="compose-message" role="status" />}
    </div>
    <footer className="compose-tools" hidden={Boolean(review) && !editingNote}>
      <button type="button" aria-label={`${t("Composer.camera")} · ${t("Composer.photographAReceipt")}`} data-picker="camera" disabled={!mobile.isOnline || !editingNote} onClick={() => pickFile("camera")}><Glyph name="camera" /><span>{t("Composer.camera")}</span></button>
      <input hidden disabled={!mobile.isOnline} ref={camera} type="file" accept="image/*" capture="environment" onChange={attach} />
      <button type="button" aria-label={`${t("Composer.file")} · ${t("Composer.attachAPhotoOrPDF")}`} data-picker="file" disabled={!mobile.isOnline || !editingNote} onClick={() => pickFile("file")}><Glyph name="clip" /><span>{t("Composer.file")}</span></button>
      <input hidden disabled={!mobile.isOnline} ref={filePicker} type="file" accept="image/*,application/pdf" onChange={attach} />
      {!review && <>
        <label>{t("Composer.category")}<select aria-label={t("Composer.chooseACategory")} value="" onChange={(event) => openReview(event.target.value as ComposeKind)}>
          <option value="" disabled>{t("Composer.category")}</option><KindOptions fuelOnly={fuelOnly} />
        </select></label>
        <button type="button" className="compose-mic" aria-label={`${t("Composer.voice")} · ${t("Composer.dictate")}`} onClick={() => setVoice(true)}><Glyph name="mic" /><span>{t("Composer.voice")}</span></button>
      </>}
    </footer>
    {voice && <Dictation onText={recognized} onError={recognitionError} onCancel={cancelVoice} />}
    {resetRepeat && <ComposerDecision title={t("Composer.resetRepeatConfirm")} keep={t("Composer.keepEditing")}
      discard={t("Composer.resetRepeat")} onKeep={() => setResetRepeat(false)} onDiscard={() => {
        setResetRepeat(false);
        setRepeated(undefined);
        setManual(null);
        setEdits({});
        setTripChoice(null);
        requestAnimationFrame(focusEditor);
      }} />}
    {discard && <ComposerDecision title={replay || unconfirmed
      ? t("Composer.theSaveIsUnconfirmedTheEntryMightAlready")
      : partial ? t("Composer.theEntryIsSavedCloseWithoutTheAccompanying") : t("Composer.closeWithoutSaving")}
      keep={partial ? t("Composer.returnToNote") : t("Composer.keepEditing")}
      discard={pending ? t("Composer.close") : t("Composer.discard")}
      onKeep={() => setDiscard(false)} onDiscard={onClose} />}
  </ComposerFrame>;
}

function ComposerFrame({ review, onClose, onOpen, onFocusEditor, panelRef, onDragStart, children }: {
  review: boolean;
  onClose: () => void;
  onOpen: () => void;
  onFocusEditor: () => void;
  panelRef: RefObject<HTMLElement | null>;
  onDragStart?: () => void;
  children: ReactNode;
}) {
  const dialog = useComposerDialog(onClose, 2);
  const panel = panelRef;
  const bindGrip = useDrag<PointerEvent>(({ event, first, last, canceled, movement: [, dy], velocity, direction }) => {
    const node = panel.current;
    if (!node) return;
    if (first) {
      onDragStart?.();
      return;
    }
    if (last || canceled) {
      node.removeAttribute("data-dragging");
      node.style.translate = "";
      if (!canceled && event.type === "pointerup" && shouldCommit(dy, velocity[1] * direction[1], 64)) onClose();
      return;
    }
    if (prefersReducedMotion()) return;
    node.setAttribute("data-dragging", "");
    node.style.translate = `0 ${dy < 0 ? resistance(dy * .35, 24) : dy}px`;
  }, { pointer: { keys: false } });
  const first = useRef(true);
  useLayoutEffect(() => {
    if (review) {
      const body = panel.current?.querySelector<HTMLElement>(".compose-body");
      if (body) body.scrollTop = 0;
      panel.current?.querySelector<HTMLElement>("#compose-heading")?.focus({ preventScroll: true });
    } else if (first.current) onOpen();
    else onFocusEditor();
    first.current = false;
  }, [review]);

  return <dialog ref={dialog} className="composer-overlay" aria-labelledby="compose-heading" onKeyDown={event => {
    if (event.key === "Tab" && !event.defaultPrevented && !event.nativeEvent.isComposing) cycleDialogFocus(event, event.currentTarget);
  }} onClick={(event) => {
    if (event.target === event.currentTarget) onClose();
  }} onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    onClose();
  }}>
    <section ref={panel} className="overlay-panel panel-sheet compose-sheet" tabIndex={-1}>
      {/* Keep WebKit from taking over the next drag for native text selection. */}
      <div className="panel-grab" aria-hidden="true" onMouseDown={event => event.preventDefault()} {...bindGrip()} />
      {children}
    </section>
  </dialog>;
}
