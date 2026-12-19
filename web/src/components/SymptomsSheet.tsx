import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { ServiceZone, Symptom } from "@shared/types";
import { getErrorMessage, isRetryableWriteError } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { daysSinceIsoDate, formatDateRu, todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { formatOdometerKm } from "../lib/money.ts";
import { useAssistantStatusQuery, useCreateSymptomMutation, useDeleteSymptomMutation, useSymptomsQuery } from "../lib/queries.ts";
import { RECURRENCE_WINDOW_DAYS } from "../lib/recurrence.ts";
import { CopyableAIDraft } from "./CopyableAIDraft.tsx";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { DocumentIcon, Icon, PaperclipIcon } from "./Icons.tsx";
import { MaintenanceField, MaintenanceFormSheet } from "./MaintenanceFormSheet.tsx";
import { RecurrenceNotice, useRecurrenceHistory } from "./RecurrenceNotice.tsx";
import { OptionalZones } from "./bmw/ZoneSheets.tsx";
import "./SymptomsSheet.css";

export function SymptomsSheet({
  bmw,
  carName,
  carOdometerKm,
  isOffline,
  onNotify,
  onClose,
}: {
  bmw?: boolean;
  carName: string;
  carOdometerKm: number;
  isOffline: boolean;
  onNotify?: (message: string) => void;
  onClose: () => void;
}) {
  const { api, carId } = useCarScope();
  const { manageCar, readOnly } = useGarageAccess();
  const queue = useOfflineQueue();
  const query = useSymptomsQuery();
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState<number | null>(null);
  const remove = useDeleteSymptomMutation();
  const items = query.data?.items;
  const aiStatus = useAssistantStatusQuery(!isOffline && !readOnly);
  const brief = useMutation({ networkMode: "always", mutationFn: () => api.workshopBriefAI({ consent: true }) });
  const history = useRecurrenceHistory();
  const today = todayIso();
  const localOperations = queue.operations.filter((operation) =>
    operation.carId === carId && operation.payload.kind === "symptom" && operation.state.status !== "synced");

  const canDraft = !isOffline && !readOnly && aiStatus.data?.symptomDraftAvailable === true;
  if (adding && (manageCar || canDraft)) return (
    <AddSymptom
      history={history}
      canSave={manageCar}
      bmw={bmw}
      carName={carName}
      carOdometerKm={carOdometerKm}
      isOffline={isOffline}
      onNotify={onNotify}
      onClose={() => setAdding(false)}
    />
  );

  function recentMatches(entry: Symptom) {
    const age = daysSinceIsoDate(entry.date, today);
    if (age === null || age < 0 || age > RECURRENCE_WINDOW_DAYS) return [];
    return history.find({
      subject: entry.note,
      zones: history.zonesFor("symptom", entry.id),
      date: entry.date,
      odometerKm: entry.odometerKm,
      today,
      currentOdometerKm: carOdometerKm,
    });
  }

  return (
    <DraggableSheet open title="Симптомы" focusOnOpen formLayout onClose={onClose} dismissDisabled={remove.isPending}
      leftAction={<button type="button" className="sheet-nav-btn left" onClick={onClose} disabled={remove.isPending}>Закрыть</button>}
      rightAction={(manageCar || canDraft) && <button type="button" className="sheet-nav-btn right" disabled={remove.isPending}
        onClick={() => { setConfirm(null); setAdding(true); }}>{manageCar ? "+ Запись" : "Черновик"}</button>}>
      <div className="section-block">
        <h3 className="section-title symptom-car">{carName}</h3>
        {manageCar && <p className="maintenance-meta">В Telegram отправьте боту /symptom, затем запись звука и заметку. Кружок можно прислать сразу.</p>}
      </div>

      {!isOffline && manageCar && aiStatus.data?.ownerDraftsAvailable && (
        <div className="form-group maintenance-field">
          <p className="maintenance-meta">Для брифа отправим ИИ обезличенные записи о симптомах, открытых проблемах и связанных работах.</p>
          <button type="button" className="maintenance-action" disabled={brief.isPending} onClick={() => brief.mutate()}>
            {brief.isPending ? "Собираем бриф…" : "Собрать бриф мастеру"}
          </button>
          {brief.error && <p role="alert">{getErrorMessage(brief.error)}</p>}
          {brief.data && <CopyableAIDraft label="Бриф для СТО" text={[
            brief.data.summary,
            ...brief.data.checklist.map((item) => "• " + item),
            ...brief.data.questionsForMaster.map((item) => "• " + item),
          ].join("\n")} />}
        </div>
      )}

      {query.error ? (
        <div className="maintenance-query-state sheet-error-box" role="alert">
          {getErrorMessage(query.error)}
          <button type="button" className="section-action" onClick={() => void query.refetch()}>Повторить</button>
        </div>
      ) : !items && isOffline ? (
        <p className="maintenance-meta" role="status">Записи дневника недоступны без сети. Новые заметки можно сохранить на устройстве.</p>
      ) : !items ? <p className="maintenance-meta" role="status">Загружаем дневник…</p> : null}

      {localOperations.length > 0 ? (
        <div className="form-group">
          {localOperations.map((operation) => operation.payload.kind === "symptom" ? (
            <article className="maintenance-row symptom-entry" key={`local-${operation.seq}`} data-status={operation.state.status}>
              <div className="maintenance-detail">
                <strong className="tnum">
                  {formatDateRu(operation.payload.date, Number(todayIso().slice(0, 4)))} ·{" "}
                  {operation.payload.odometerKm === null ? "Нет пробега" : formatOdometerKm(operation.payload.odometerKm)}
                </strong>
                <span className="offline-queue-status" data-status={operation.state.status === "failed" ? "failed" : "pending"}>
                  {operation.state.status === "failed" ? "Не отправлено" : "Ждёт отправки"}
                </span>
              </div>
              <p>{operation.payload.note}</p>
              {operation.state.status === "failed" ? (
                <span className="offline-queue-reason">{operation.state.message}</span>
              ) : null}
            </article>
          ) : null)}
        </div>
      ) : null}

      {items?.length === 0 && localOperations.length === 0 && !manageCar && <p className="maintenance-empty">В дневнике пока нет записей.</p>}
      {items?.length === 0 && localOperations.length === 0 && manageCar ? (
        <div className="form-group maintenance-sheet-summary">
          <Icon name="waveform" size={26} />
          <strong>Что вы заметили?</strong>
          <p className="maintenance-meta">Запишите, когда появляется шум или вибрация. Дату и последний пробег добавим к заметке.</p>
          <button type="button" className="maintenance-action primary" onClick={() => setAdding(true)}>Добавить запись</button>
        </div>
      ) : null}
      {items?.length ? (
        <>
          <div className="form-group maintenance-sheet-summary">
            <a className="maintenance-action primary symptom-download" href={api.symptomReportUrl} download>
              <DocumentIcon /> Скачать сводку для СТО
            </a>
            <p className="maintenance-meta">Мастер сможет открыть файл со всеми записями в браузере без входа. В Telegram сводку выдаёт команда /sto.</p>
          </div>
          <div className="form-group">
            {items.map((entry) => (
              <article className="maintenance-row symptom-entry" key={entry.id}>
                <div className="maintenance-detail">
                  <strong className="tnum">
                    {formatDateRu(entry.date, Number(todayIso().slice(0, 4)))} · {entry.odometerKm == null ? "Нет пробега" : formatOdometerKm(entry.odometerKm)}
                  </strong>
                  {manageCar && confirm !== entry.id && (
                    <button type="button" className="section-action" aria-label={`Удалить запись «${entry.note}»`}
                      disabled={remove.isPending} onClick={() => { remove.reset(); setConfirm(entry.id); }}>Удалить</button>
                  )}
                </div>
                <p>{entry.note}</p>
                <RecurrenceNotice matches={recentMatches(entry)} />
                {entry.fileUrl && <Recording entry={entry} />}
                {manageCar && confirm === entry.id && (
                  <div className="maintenance-confirm">
                    <p>{entry.fileUrl ? "Удалить заметку вместе с файлом?" : "Удалить заметку?"}</p>
                    {remove.error && <div className="sheet-error-box" role="alert">{getErrorMessage(remove.error)}</div>}
                    <div className="maintenance-actions">
                      <button type="button" className="maintenance-action" disabled={remove.isPending} onClick={() => setConfirm(null)}>Отмена</button>
                      <button type="button" className="maintenance-action danger" disabled={remove.isPending}
                        onClick={() => remove.mutate(entry.id, { onSuccess: () => setConfirm(null) })}>Удалить</button>
                    </div>
                  </div>
                )}
              </article>
            ))}
          </div>
        </>
      ) : null}
    </DraggableSheet>
  );
}

export function Recording({ entry }: { entry: Symptom }) {
  const [failed, setFailed] = useState(false);
  const downloadUrl = entry.fileUrl
    ? `${entry.fileUrl}${entry.fileUrl.includes("?") ? "&" : "?"}download=1`
    : undefined;
  if (entry.contentType?.startsWith("image/")) {
    return failed
      ? <a className="section-action" download href={downloadUrl}>Открыть фото</a>
      : <img className="symptom-photo" src={entry.fileUrl} alt={entry.note} loading="lazy" onError={() => setFailed(true)} />;
  }
  const props = { src: entry.fileUrl, controls: true, preload: "none", "aria-label": entry.note, onError: () => setFailed(true) } as const;
  if (failed) return <a className="section-action" download href={downloadUrl}>Скачать запись</a>;
  return entry.contentType === "video/mp4" ? <video {...props} playsInline /> : <audio {...props} />;
}

function AddSymptom({
  history,
  canSave,
  bmw,
  carName,
  carOdometerKm,
  isOffline,
  onNotify,
  onClose,
}: {
  history: ReturnType<typeof useRecurrenceHistory>;
  canSave: boolean;
  bmw?: boolean;
  carName: string;
  carOdometerKm: number;
  isOffline: boolean;
  onNotify?: (message: string) => void;
  onClose: () => void;
}) {
  const create = useCreateSymptomMutation();
  const queue = useOfflineQueue();
  const { api, carId } = useCarScope();
  const [note, setNote] = useState("");
  const [zones, setZones] = useState<ServiceZone[]>([]);
  const [file, setFile] = useState<File>();
  const [errorMessage, setErrorMessage] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [key] = useState(generateIdempotencyKey);
  const oversized = file && file.size > 10 * 1024 * 1024;
  const disabled = !note.trim() || oversized;
  const today = todayIso();
  const odometerKm = carOdometerKm > 0 ? carOdometerKm : null;
  const activeZones = zones;
  const matches = history.find({ subject: note, zones: activeZones, date: today, odometerKm, currentOdometerKm: odometerKm });
  const offlineNow = !queue.isOnline || isOffline ||
    (typeof navigator !== "undefined" && navigator.onLine === false);
  const aiStatus = useAssistantStatusQuery(!offlineNow);
  const draft = useMutation({
    networkMode: "always",
    mutationFn: (text: string) => api.draftSymptomAI({ consent: true, text }),
    onSuccess: (result) => {
      setNote(result.note);
      setZones((current) => [...new Set([...current, ...result.zones])]);
    },
  });
  const busyNow = busy || create.isPending || draft.isPending;

  async function submit() {
    if (!canSave || disabled || busyNow) return;
    setErrorMessage(undefined);
    setBusy(true);
    const noteText = note.trim();
    const body = {
      note: noteText,
      file,
      date: today,
      odometerKm,
      ...(activeZones.length ? { zones: activeZones } : {}),
    };
    if (offlineNow) {
      if (file) {
        setErrorMessage("Фото, аудио или видео можно отправить только при подключении к интернету. Файл остался в форме.");
        setBusy(false);
        return;
      }
      try {
        await queue.enqueueSymptom({
          id: key,
          carId,
          carName,
          note: noteText,
          date: today,
          odometerKm,
          zones: activeZones,
        });
        onNotify?.("Заметка сохранена на устройстве. Отправим, когда появится связь.");
        onClose();
      } catch (err) {
        setErrorMessage(getErrorMessage(err));
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      await create.mutateAsync({ body, idempotencyKey: key });
      onClose();
    } catch (err) {
      if (isRetryableWriteError(err)) {
        if (file) {
          setErrorMessage("Нет связи с сервером. Фото, аудио или видео можно отправить только при подключении к интернету — файл остался в форме.");
          return;
        }
        try {
          await queue.enqueueSymptom({
            id: key,
            carId,
            carName,
            note: noteText,
            date: today,
            odometerKm,
            zones: activeZones,
            afterFailure: err,
          });
          onNotify?.("Заметка сохранена на устройстве. Отправим автоматически.");
          onClose();
        } catch (queueError) {
          setErrorMessage(getErrorMessage(queueError));
        }
        return;
      }
      setErrorMessage(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <MaintenanceFormSheet title={canSave ? "Новая запись" : "Черновик симптома"} hideSave={!canSave} busy={busyNow} error={create.error} errorMessage={errorMessage}
      saveDisabled={disabled} onClose={onClose} onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}>
      <fieldset className="form-group maintenance-fields" disabled={busyNow}>
        <MaintenanceField label="Что происходит и когда">
          {(attrs) => <textarea {...attrs} rows={4} maxLength={500} required placeholder="Звон на холодную при 2–3 тыс. оборотов"
            value={note} onChange={(event) => setNote(event.target.value)} />}
        </MaintenanceField>
        {!offlineNow && aiStatus.data?.symptomDraftAvailable && (
          <>
            <p className="maintenance-meta">Отправим ИИ текст заметки, название автомобиля и пробег.</p>
            <button type="button" className="maintenance-action" disabled={!note.trim()} onClick={() => draft.mutate(note.trim())}>
              {draft.isPending ? "Уточняем…" : "Уточнить через ИИ"}
            </button>
            {draft.error && <p role="alert">{getErrorMessage(draft.error)}</p>}
            {draft.data && <ul>{draft.data.clarifyingQuestions.map((question) => <li key={question}>{question}</li>)}</ul>}
          </>
        )}
        {canSave && (
          <>
            <MaintenanceField label="Фото, аудио или видео до 10 МБ" error={oversized ? "Выберите файл до 10 МБ." : undefined}>
              {(attrs) => (
                <>
                  <div className="maintenance-action symptom-picker">
                    <PaperclipIcon size={16} />
                    {file ? "Заменить файл" : "Выбрать файл"}
                    <input {...attrs} ref={picker} type="file" accept=".jpg,.jpeg,.png,.webp,.ogg,.mp3,.wav,.m4a,.mp4"
                      onChange={(event) => setFile(event.target.files?.[0])} />
                  </div>
                  {file && (
                    <div className="maintenance-detail symptom-file">
                      <span>{file.name}</span>
                      <button type="button" className="section-action" onClick={() => {
                        if (picker.current) picker.current.value = "";
                        setFile(undefined);
                        picker.current?.focus();
                      }}>Убрать файл</button>
                    </div>
                  )}
                </>
              )}
            </MaintenanceField>
            <p className="maintenance-note">
              Фото или запись необязательны. Сохраним дату {formatDateRu(today, Number(today.slice(0, 4)))}
              {odometerKm !== null ? ` и пробег ${formatOdometerKm(odometerKm)}` : " и последний известный пробег"}.
            </p>
          </>
        )}
      </fieldset>
      {(bmw || draft.data) && <OptionalZones isBmw={Boolean(bmw)} zones={zones} onChange={setZones} disabled={busyNow} />}
      <RecurrenceNotice matches={matches} live />
    </MaintenanceFormSheet>
  );
}
