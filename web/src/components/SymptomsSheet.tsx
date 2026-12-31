import "../styles/records.css";
import "../styles/secondary.css";
import { language, t } from "../lib/i18n.ts";
import { useLayoutEffect, useRef, useState } from "react";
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
import { Sheet } from "../ui/Sheet.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useSheetTelegramBack } from "../ui/useDiscardChanges.tsx";
import { MaintenanceField, MaintenanceFormSheet } from "./MaintenanceFormSheet.tsx";
import { RecurrenceNotice, useRecurrenceHistory } from "./RecurrenceNotice.tsx";
import { OptionalZones } from "./bmw/ZoneSheets.tsx";
import "./SymptomsSheet.css";

export function SymptomsSheet({
  bmw,
  carName,
  carOdometerKm,
  initialZone,
  startAdding = false,
  entryId,
  isOffline,
  onNotify,
  onSaved,
  onClose,
}: {
  bmw?: boolean;
  carName: string;
  carOdometerKm: number;
  initialZone?: ServiceZone;
  startAdding?: boolean;
  entryId?: number;
  isOffline: boolean;
  onNotify?: (message: string) => void;
  onSaved: (entryId: number) => void;
  onClose: () => void;
}) {
  const { api, carId } = useCarScope();
  const { manageCar, canWriteNonFuel } = useGarageAccess();
  const queue = useOfflineQueue();
  const query = useSymptomsQuery();
  const [adding, setAdding] = useState(() => startAdding && manageCar);
  const [confirm, setConfirm] = useState<number | null>(null);
  const remove = useDeleteSymptomMutation();
  const items = query.data?.items;
  const savedEntry = useRef<HTMLElement>(null);
  const focused = useRef<number>(undefined);
  useLayoutEffect(() => {
    const target = savedEntry.current;
    if (!target || entryId === focused.current) return;
    const frame = requestAnimationFrame(() => {
      focused.current = entryId;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center", behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [entryId, items]);
  const aiStatus = useAssistantStatusQuery(!isOffline && canWriteNonFuel);
  const brief = useMutation({ networkMode: "always", mutationFn: () => api.workshopBriefAI({ consent: true }) });
  const history = useRecurrenceHistory();
  const today = todayIso();
  const localOperations = queue.operations.filter((operation) =>
    operation.carId === carId && operation.payload.kind === "symptom" && operation.state.status !== "synced");

  const canDraft = !isOffline && canWriteNonFuel && aiStatus.data?.symptomDraftAvailable === true;
  useSheetTelegramBack(() => { if (!remove.isPending) onClose(); }, !adding);
  if (adding) return (
    <AddSymptom
      history={history}
      canSave={manageCar}
      bmw={bmw}
      carName={carName}
      carOdometerKm={carOdometerKm}
      initialZone={initialZone}
      isOffline={isOffline}
      onNotify={onNotify}
      onSaved={onSaved}
      onClose={() => startAdding ? onClose() : setAdding(false)}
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
    <Sheet open title={t("SymptomsSheet.symptoms")} focusOnOpen formLayout onClose={onClose} dismissDisabled={remove.isPending}
      leftAction={<button type="button" className="sheet-nav-btn left" onClick={onClose} disabled={remove.isPending}>{t("SymptomsSheet.close")}</button>}
      rightAction={(manageCar || canDraft) && <button type="button" className="sheet-nav-btn right" disabled={remove.isPending}
        onClick={() => { setConfirm(null); setAdding(true); }}>{manageCar ? t("SymptomsSheet.entry") : t("SymptomsSheet.draft")}</button>}>
      <div className="section-block">
        <h3 className="section-title symptom-car">{carName}</h3>
        {manageCar && <p className="maintenance-meta">{t("SymptomsSheet.inTelegramSendSymptomToTheBotThen")}</p>}
      </div>

      {!isOffline && manageCar && aiStatus.data?.ownerDraftsAvailable && (
        <div className="form-group maintenance-field">
          <p className="maintenance-meta">{t("SymptomsSheet.toPrepareTheBriefWeLlSendAnonymized")}</p>
          <button type="button" className="maintenance-action" disabled={brief.isPending} onClick={() => brief.mutate()}>
            {brief.isPending ? t("SymptomsSheet.preparingBrief") : t("SymptomsSheet.prepareMechanicBrief")}
          </button>
          {brief.error && <p role="alert">{getErrorMessage(brief.error)}</p>}
          {brief.data && <CopyableAIDraft label={t("SymptomsSheet.workshopBrief")} text={[
            brief.data.summary,
            ...brief.data.checklist.map((item) => "• " + item),
            ...brief.data.questionsForMaster.map((item) => "• " + item),
          ].join("\n")} />}
        </div>
      )}

      {query.error ? (
        <div className="maintenance-query-state sheet-error-box" role="alert">
          {getErrorMessage(query.error)}
          <button type="button" className="section-action" onClick={() => void query.refetch()}>{t("SymptomsSheet.retry")}</button>
        </div>
      ) : !items && isOffline ? (
        <p className="maintenance-meta" role="status">{t("SymptomsSheet.yourJournalIsUnavailableOfflineNewNotesCan")}</p>
      ) : !items ? <p className="maintenance-meta" role="status">{t("SymptomsSheet.loadingJournal")}</p> : null}

      {localOperations.length > 0 ? (
        <div className="form-group">
          {localOperations.map((operation) => operation.payload.kind === "symptom" ? (
            <article className="maintenance-row symptom-entry" key={`local-${operation.seq}`} data-status={operation.state.status}>
              <div className="maintenance-detail">
                <strong className="tnum">
                  {formatDateRu(operation.payload.date, Number(todayIso().slice(0, 4)))} ·{" "}
                  {operation.payload.odometerKm === null ? t("SymptomsSheet.noOdometerReading") : formatOdometerKm(operation.payload.odometerKm)}
                </strong>
                <span className="offline-queue-status" data-status={operation.state.status === "failed" ? "failed" : "pending"}>
                  {operation.state.status === "failed" ? t("SymptomsSheet.notSent") : t("SymptomsSheet.queued")}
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

      {items?.length === 0 && localOperations.length === 0 && !manageCar && <p className="maintenance-empty">{t("SymptomsSheet.noEntriesYet")}</p>}
      {items?.length === 0 && localOperations.length === 0 && manageCar ? (
        <div className="form-group maintenance-sheet-summary">
          <Icon name="waveform" size={26} />
          <strong>{t("SymptomsSheet.whatDidYouNotice")}</strong>
          <p className="maintenance-meta">{t("SymptomsSheet.describeWhenTheNoiseOrVibrationOccursWe")}</p>
          <button type="button" className="maintenance-action primary" onClick={() => setAdding(true)}>{t("SymptomsSheet.addEntry")}</button>
        </div>
      ) : null}
      {items?.length ? (
        <>
          <div className="form-group maintenance-sheet-summary">
            <a className="maintenance-action primary symptom-download" href={`${api.symptomReportUrl}?lang=${language}`} download>
              <Icon name="document" size={18} /> {t("SymptomsSheet.downloadWorkshopSummary")}
            </a>
            <p className="maintenance-meta">{t("SymptomsSheet.aMechanicCanOpenAllEntriesInA")}</p>
          </div>
          <div className="form-group">
            {items.map((entry) => (
              <article className="maintenance-row symptom-entry" key={entry.id}
                ref={entryId === entry.id ? savedEntry : undefined} tabIndex={entryId === entry.id ? -1 : undefined}>
                <div className="maintenance-detail">
                  <strong className="tnum">
                    {formatDateRu(entry.date, Number(todayIso().slice(0, 4)))} · {entry.odometerKm == null ? t("SymptomsSheet.noOdometerReading") : formatOdometerKm(entry.odometerKm)}
                  </strong>
                  {manageCar && confirm !== entry.id && (
                    <button type="button" className="section-action" aria-label={t("SymptomsSheet.deleteEntryNote", { note: entry.note })}
                      disabled={remove.isPending} onClick={() => { remove.reset(); setConfirm(entry.id); }}>{t("SymptomsSheet.delete")}</button>
                  )}
                </div>
                <p>{entry.note}</p>
                <RecurrenceNotice matches={recentMatches(entry)} />
                {entry.fileUrl && <Recording entry={entry} />}
                {manageCar && confirm === entry.id && (
                  <div className="maintenance-confirm">
                    <p>{entry.fileUrl ? t("SymptomsSheet.deleteThisNoteAndItsAttachment") : t("SymptomsSheet.deleteThisNote")}</p>
                    {remove.error && <div className="sheet-error-box" role="alert">{getErrorMessage(remove.error)}</div>}
                    <div className="maintenance-actions">
                      <button type="button" className="maintenance-action" disabled={remove.isPending} onClick={() => setConfirm(null)}>{t("SymptomsSheet.cancel")}</button>
                      <button type="button" className="maintenance-action danger" disabled={remove.isPending}
                        onClick={() => remove.mutate(entry.id, { onSuccess: () => setConfirm(null) })}>{t("SymptomsSheet.delete")}</button>
                    </div>
                  </div>
                )}
              </article>
            ))}
          </div>
        </>
      ) : null}
    </Sheet>
  );
}

export function Recording({ entry }: { entry: Symptom }) {
  const [failed, setFailed] = useState(false);
  const downloadUrl = entry.fileUrl
    ? `${entry.fileUrl}${entry.fileUrl.includes("?") ? "&" : "?"}download=1`
    : undefined;
  if (entry.contentType?.startsWith("image/")) {
    return failed
      ? <a className="section-action" download href={downloadUrl}>{t("SymptomsSheet.openPhoto")}</a>
      : <img className="symptom-photo" src={entry.fileUrl} alt={entry.note} loading="lazy" onError={() => setFailed(true)} />;
  }
  const props = { src: entry.fileUrl, controls: true, preload: "none", "aria-label": entry.note, onError: () => setFailed(true) } as const;
  if (failed) return <a className="section-action" download href={downloadUrl}>{t("SymptomsSheet.downloadRecording")}</a>;
  return entry.contentType === "video/mp4" ? <video {...props} playsInline /> : <audio {...props} />;
}

function AddSymptom({
  history,
  canSave,
  bmw,
  carName,
  carOdometerKm,
  initialZone,
  isOffline,
  onNotify,
  onSaved,
  onClose,
}: {
  history: ReturnType<typeof useRecurrenceHistory>;
  canSave: boolean;
  bmw?: boolean;
  carName: string;
  carOdometerKm: number;
  initialZone?: ServiceZone;
  isOffline: boolean;
  onNotify?: (message: string) => void;
  onSaved: (entryId: number) => void;
  onClose: () => void;
}) {
  const create = useCreateSymptomMutation();
  const queue = useOfflineQueue();
  const { api, carId } = useCarScope();
  const [note, setNote] = useState("");
  const [zones, setZones] = useState<ServiceZone[]>(() => initialZone ? [initialZone] : []);
  const [file, setFile] = useState<File>();
  const [errorMessage, setErrorMessage] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [originalSaved, setOriginalSaved] = useState(false);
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
  const dirty = !!note || !!file || zones.length !== (initialZone ? 1 : 0) || zones[0] !== initialZone;
  const retry = create.isError && isRetryableWriteError(create.error) ? create.variables : null;
  const revised = retry && (retry.body.note !== note.trim() || retry.body.file !== file ||
    (retry.body.zones ?? []).join() !== zones.join());

  async function submit() {
    if (!canSave || busyNow || (retry ? offlineNow : disabled)) return;
    setErrorMessage(undefined);
    setBusy(true);
    if (retry) {
      try {
        const saved = await create.mutateAsync(retry);
        if (!revised) {
          onSaved(saved.id);
          onClose();
        }
        else {
          setOriginalSaved(true);
          setErrorMessage(t("SymptomsSheet.originalSaved"));
        }
      } catch (err) {
        setErrorMessage(getErrorMessage(err));
      } finally {
        setBusy(false);
      }
      return;
    }
    const key = generateIdempotencyKey();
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
        setErrorMessage(t("SymptomsSheet.photosAudioAndVideoRequireAnInternetConnection"));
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
        onNotify?.(t("SymptomsSheet.noteSavedOnThisDeviceWeLlSend"));
        onClose();
      } catch (err) {
        setErrorMessage(getErrorMessage(err));
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      const saved = await create.mutateAsync({ body, idempotencyKey: key });
      onSaved(saved.id);
      onClose();
    } catch (err) {
      if (isRetryableWriteError(err)) {
        if (file) {
          setErrorMessage(t("SymptomsSheet.cannotReachTheServerPhotosAudioAndVideo"));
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
          onNotify?.(t("SymptomsSheet.noteSavedOnThisDeviceWeLlSend2"));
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
    <MaintenanceFormSheet title={canSave ? t("SymptomsSheet.newEntry") : t("SymptomsSheet.symptomDraft")} hideSave={!canSave} busy={busyNow} error={create.error} errorMessage={errorMessage}
      dirty={dirty || !!retry} saveDisabled={retry ? offlineNow : disabled}
      saveLabel={retry ? t("SymptomsSheet.retryOriginal") : originalSaved ? t("SymptomsSheet.saveSeparate") : undefined}
      onClose={onClose} onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}>
      {retry && <p className="maintenance-note" role="status">{t("SymptomsSheet.originalOnly")}</p>}
      <fieldset className="form-group maintenance-fields" disabled={busyNow}>
        <MaintenanceField label={t("SymptomsSheet.whatHappensAndWhen")}>
          {(attrs) => <textarea {...attrs} rows={4} maxLength={500} required placeholder={t("SymptomsSheet.rattlingAt20003000RpmWhen")}
            value={note} onChange={(event) => setNote(event.target.value)} />}
        </MaintenanceField>
        {!offlineNow && aiStatus.data?.symptomDraftAvailable && (
          <>
            <p className="maintenance-meta">{t("SymptomsSheet.weLlSendTheNoteCarNameAnd")}</p>
            <button type="button" className="maintenance-action" disabled={!note.trim()} onClick={() => draft.mutate(note.trim())}>
              {draft.isPending ? t("SymptomsSheet.clarifying") : t("SymptomsSheet.clarifyWithAI")}
            </button>
            {draft.error && <p role="alert">{getErrorMessage(draft.error)}</p>}
            {draft.data && <ul>{draft.data.clarifyingQuestions.map((question) => <li key={question}>{question}</li>)}</ul>}
          </>
        )}
        {canSave && (
          <>
            <MaintenanceField label={t("SymptomsSheet.photoAudioOrVideoUpTo10MB2")} error={oversized ? t("SymptomsSheet.chooseAFileUpTo10MB") : undefined}>
              {(attrs) => (
                <>
                  <div className="maintenance-action symptom-picker">
                    <Icon name="clip" size={16} />
                    {file ? t("SymptomsSheet.replaceFile") : t("SymptomsSheet.chooseFile")}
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
                      }}>{t("SymptomsSheet.removeFile")}</button>
                    </div>
                  )}
                </>
              )}
            </MaintenanceField>
            <p className="maintenance-note">
              {t("SymptomsSheet.weLlSaveTheDate")} {formatDateRu(today, Number(today.slice(0, 4)))}
              {odometerKm !== null ? t("SymptomsSheet.andOdometerReadingFormatOdometerKm", { formatOdometerKm: formatOdometerKm(odometerKm) }) : t("SymptomsSheet.andLastKnownOdometerReading")}.
            </p>
          </>
        )}
      </fieldset>
      {(bmw || draft.data || zones.length > 0 || Boolean(initialZone)) && <OptionalZones isBmw={Boolean(bmw)} zones={zones} onChange={setZones} disabled={busyNow} />}
      <RecurrenceNotice matches={matches} live />
    </MaintenanceFormSheet>
  );
}
