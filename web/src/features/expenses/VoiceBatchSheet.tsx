import "../../styles/records.css";
import "../../styles/secondary.css";
import { t } from "../../lib/i18n.ts";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  type RefObject,
} from "react";
import type { CarResponse, CreateReceiptExpensesRequest, Expense } from "@shared/types";
import { ApiError, getErrorMessage } from "../../lib/api.ts";
import { todayIso } from "../../lib/date.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { formatKopecks, parseRublesToKopecks } from "../../lib/money.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { useCreateReceiptExpensesMutation, useVoiceStatusQuery } from "../../lib/queries.ts";
import { telegramHaptic } from "../../lib/telegram.ts";
import {
  buildVoiceBatchRequest,
  createBlankVoiceRow,
  createInitialVoiceSheetState,
  formatVoiceDuration,
  hasUnsavedVoiceInput,
  hasVoiceConsent,
  pickSupportedAudioMimeType,
  rememberVoiceConsent,
  voiceRecordsWord,
  voiceSheetReducer,
  type VoicePendingAudio,
  type VoiceRowPatch,
} from "../../lib/voice.ts";
import { Sheet } from "../../ui/Sheet.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { VoiceRowEditor } from "./voice/VoiceRowEditor.tsx";
import { METER_BARS, voiceErrorMessage, voiceWarning } from "./voice/voiceHelpers.ts";
import { useVoiceRecorder } from "./voice/useVoiceRecorder.ts";
import "../../styles/alert-dialog.css";
import "../../components/VoiceBatchSheet.css";

interface VoiceBatchSheetProps {
  autoStart: boolean;
  car: CarResponse;
  back?: RefObject<(() => void) | null>;
  onClose: () => void;
  onSaved: (items: Expense[], totalKopecks: number) => void;
}

export function VoiceBatchSheet({ car, back, onClose, onSaved, autoStart }: VoiceBatchSheetProps) {
  const { api: carApi, userId } = useCarScope();
  const statusQuery = useVoiceStatusQuery(true);
  const status = statusQuery.data;
  const create = useCreateReceiptExpensesMutation();
  const transcriptId = useId();
  const discardTitle = useId();
  const discardDialog = useRef<HTMLDialogElement>(null);
  const [state, dispatch] = useReducer(voiceSheetReducer, undefined, () => createInitialVoiceSheetState());

  const transcriptRef = useRef<HTMLTextAreaElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const statusRef = useRef(status);
  statusRef.current = status;

  const {
    micBlocked,
    requestingMic,
    elapsedMs,
    meterRef,
    mountedRef,
    startRecording,
    stopRecording,
    cancelRecording,
    invalidateCaptureSession,
  } = useVoiceRecorder({
    phase: state.phase,
    canStart: () => {
      const current = stateRef.current;
      return !(current.phase === "recording" || current.phase === "transcribing" ||
        current.phase === "saving" || current.phase === "consent_required" || current.pendingSubmission !== null);
    },
    dispatch,
    onAudioReady: (audio) => {
      void transcribeAudio(audio);
    },
  });

  const closeBlocked = state.phase === "recording" || state.phase === "transcribing" || state.phase === "saving";
  const busyPhase = state.phase === "transcribing" || state.phase === "saving";
  const pendingSubmission = state.pendingSubmission;
  const pendingLocked = pendingSubmission !== null;
  const editingLocked = busyPhase || pendingLocked;

  const browserCanRecord =
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof MediaRecorder !== "undefined" &&
    pickSupportedAudioMimeType() !== null;
  const audioUnavailable = statusQuery.isSuccess && status?.audioAvailable === false;
  const micFallback = !browserCanRecord || micBlocked || audioUnavailable || statusQuery.isError;
  const micReady = !micFallback && status?.audioAvailable === true;
  const micDisabled =
    requestingMic ||
    state.phase === "transcribing" ||
    state.phase === "saving" ||
    state.phase === "consent_required" ||
    pendingLocked ||
    (state.phase !== "recording" && !micReady);

  const captureRequested = useRef(autoStart);
  useEffect(() => {
    if (!captureRequested.current) return;
    const abandon = () => { captureRequested.current = false; };
    document.addEventListener("visibilitychange", abandon, { once: true });
    return () => document.removeEventListener("visibilitychange", abandon);
  }, []);

  useEffect(() => {
    if (!captureRequested.current) return;
    if (!autoStart || micFallback || state.phase !== "idle" || state.transcript.trim() || document.hidden) {
      captureRequested.current = false;
      return;
    }
    if (micDisabled) return;
    // Delay until the recording controls are visible; cancel on close or StrictMode cleanup.
    const frame = requestAnimationFrame(() => {
      if (!captureRequested.current || document.hidden) return;
      captureRequested.current = false;
      void startRecording();
    });
    return () => cancelAnimationFrame(frame);
  }, [autoStart, micFallback, micDisabled, state.phase, state.transcript, startRecording]);

  const totalKopecks = state.rows.reduce(
    (sum, row) => sum + (parseRublesToKopecks(row.amountInput) ?? 0),
    0,
  );
  const canSubmit = state.phase === "review" && !create.isPending &&
    (pendingSubmission !== null || state.rows.length > 0);
  const aiAvailable = status?.aiParserAvailable === true;
  const aiProvider = status?.aiProvider ?? t("VoiceBatchSheet.externalAIService");
  const showAiOptIn = aiAvailable && (state.transcript.trim() !== "" || state.phase === "review");

  useLayoutEffect(() => {
    if (!back) return;
    back.current = requestClose;
    return () => {
      back.current = null;
    };
  });

  async function transcribeAudio(audio: VoicePendingAudio, consentKey?: string) {
    const currentStatus = statusRef.current;
    const storedConsent = currentStatus?.consentKey ? hasVoiceConsent(userId, currentStatus.consentKey) : false;
    if (currentStatus?.externalHost && currentStatus.consentKey && !storedConsent &&
      consentKey !== currentStatus.consentKey) {
      dispatch({ type: "consent_required", audio });
      return;
    }
    try {
      const response = await carApi.parseVoiceAudio(audio.blob, audio.filename, {
        consentKey: consentKey ?? (storedConsent && currentStatus?.consentKey ? currentStatus.consentKey : undefined),
      });
      if (!mountedRef.current) return;
      telegramHaptic("selection");
      dispatch({ type: "parse_succeeded", response, idempotencyKey: generateIdempotencyKey() });
    } catch (error) {
      if (!mountedRef.current) return;
      if (error instanceof ApiError && error.code === "voice_consent_required") {
        void statusQuery.refetch();
        dispatch({ type: "consent_required", audio });
        return;
      }
      telegramHaptic("error");
      dispatch({ type: "parse_failed", error: voiceErrorMessage(error) });
    }
  }

  function allowConsentAndTranscribe() {
    const pending = state.pendingAudio;
    const currentStatus = statusRef.current;
    if (!pending) return;
    if (currentStatus?.consentKey) rememberVoiceConsent(userId, currentStatus.consentKey);
    dispatch({ type: "parse_started" });
    void transcribeAudio(pending, currentStatus?.consentKey);
  }

  function declineConsent() {
    dispatch({ type: "consent_declined" });
    requestAnimationFrame(() => {
      transcriptRef.current?.focus();
    });
  }

  async function parseText(useAi: boolean) {
    const current = stateRef.current;
    const text = current.transcript.trim();
    if (text === "") {
      dispatch({
        type: "error_set",
        error: t("VoiceBatchSheet.sayOrTypeAnExpenseForExampleFuel"),
      });
      transcriptRef.current?.focus();
      return;
    }
    if (
      current.pendingSubmission !== null || current.phase === "saving" ||
      current.phase === "recording" || current.phase === "transcribing"
    ) return;
    invalidateCaptureSession();
    dispatch({ type: "parse_started" });
    try {
      const response = await carApi.parseVoiceText({ text, useAi });
      if (!mountedRef.current) return;
      telegramHaptic("selection");
      dispatch({ type: "parse_succeeded", response, idempotencyKey: generateIdempotencyKey() });
    } catch (error) {
      if (!mountedRef.current) return;
      telegramHaptic("error");
      dispatch({ type: "parse_failed", error: voiceErrorMessage(error) });
    }
  }

  function changeRow(id: string, patch: VoiceRowPatch) {
    dispatch({ type: "row_changed", id, patch, idempotencyKey: generateIdempotencyKey() });
  }

  function removeRow(id: string) {
    dispatch({
      type: "row_removed",
      id,
      idempotencyKey: generateIdempotencyKey(),
    });
  }

  function addRow() {
    const row = createBlankVoiceRow(state.rows.map((item) => item.id), todayIso());
    dispatch({ type: "row_added", row, idempotencyKey: generateIdempotencyKey() });
  }

  async function submit() {
    const current = stateRef.current;
    if (current.phase !== "review" || create.isPending) return;
    let body: CreateReceiptExpensesRequest;
    let idempotencyKey: string;
    let total: number;
    if (current.pendingSubmission) {
      body = current.pendingSubmission.body;
      idempotencyKey = current.pendingSubmission.idempotencyKey;
      total = current.pendingSubmission.totalKopecks;
    } else {
      const built = buildVoiceBatchRequest(current.rows);
      if (!built.ok) {
        telegramHaptic("error");
        dispatch({ type: "error_set", error: built.error });
        return;
      }
      body = built.body;
      idempotencyKey = current.idempotencyKey;
      total = built.totalKopecks;
    }
    dispatch({ type: "save_started" });
    try {
      const { items } = await create.mutateAsync({ body, idempotencyKey });
      if (!mountedRef.current) return;
      if (items.length === 0) throw new Error("empty response");
      onSaved(items, total);
      onClose();
    } catch (error) {
      if (!mountedRef.current) return;
      telegramHaptic("error");
      const definitiveClientError = error instanceof ApiError &&
        error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
      if (definitiveClientError) {
        dispatch({ type: "save_failed", error: getErrorMessage(error) });
        return;
      }
      dispatch({
        type: "save_ambiguous_failed",
        error: t("VoiceBatchSheet.noConfirmationFromTheServerYouCanRetry"),
        pendingSubmission: { body, idempotencyKey, totalKopecks: total },
      });
    }
  }

  function discardPendingSubmission() {
    dispatch({ type: "discard_pending_submission", idempotencyKey: generateIdempotencyKey() });
  }

  function requestClose() {
    if (closeBlocked) return;
    if (discardDialog.current?.open) {
      discardDialog.current.close();
      return;
    }
    if (hasUnsavedVoiceInput(state)) {
      discardDialog.current?.showModal();
      return;
    }
    onClose();
  }

  function renderStatus() {
    if (state.phase === "recording") {
      return (
        <>
          <strong className="voice-timer tnum">{formatVoiceDuration(elapsedMs)} / 0:45</strong>
          <div className="voice-meter flex items-center" ref={meterRef} data-active="true" aria-hidden="true">
            {METER_BARS.map((bar) => <span key={bar} />)}
          </div>
          <span className="voice-caption">{t("VoiceBatchSheet.trySayingFuel340052LitersAndCar")}</span>
        </>
      );
    }
    if (state.phase === "transcribing") {
      return (
        <>
          <strong className="voice-timer">{t("VoiceBatchSheet.transcribing")}</strong>
          <span className="voice-caption">{t("VoiceBatchSheet.findingExpensesInYourText")}</span>
        </>
      );
    }
    if (state.phase === "consent_required") {
      return (
        <>
          <strong className="voice-timer">{t("VoiceBatchSheet.permissionRequired")}</strong>
          <span className="voice-caption">{t("VoiceBatchSheet.recordingReadyToTranscribe")}</span>
        </>
      );
    }
    if (micFallback) {
      return (
        <span className="voice-caption voice-fallback-hint" role="status">
          {t("VoiceBatchSheet.useYourKeyboardMicrophoneOrTypeYourExpenses")}
        </span>
      );
    }
    if (statusQuery.isLoading) {
      return (
        <>
          <strong className="voice-timer">{t("VoiceBatchSheet.checkingMicrophone")}</strong>
          <span className="voice-caption">{t("VoiceBatchSheet.oneMoment")}</span>
        </>
      );
    }
    return (
      <>
        <strong className="voice-timer">{t("VoiceBatchSheet.tapAndSpeak")}</strong>
        <span className="voice-caption">{t("VoiceBatchSheet.multipleExpensesInOnePhrase")}</span>
      </>
    );
  }

  return (
    <Sheet
      open
      formLayout
      focusOnOpen
      title={t("VoiceBatchSheet.voiceExpenses")}
      dismissDisabled={closeBlocked}
      onClose={requestClose}
      leftAction={
        <button
          type="button"
          className="sheet-nav-btn left"
          onClick={state.phase === "recording" ? cancelRecording : requestClose}
          disabled={state.phase === "transcribing" || state.phase === "saving"}
        >
          {state.phase === "recording" ? t("VoiceBatchSheet.cancel") : t("VoiceBatchSheet.close")}
        </button>
      }
      bottomAction={
        <div className="voice-submit-bar flex flex-col gap-2">
          {state.error && !pendingSubmission && <div className="sheet-error-box" role="alert">{state.error}</div>}
          {pendingSubmission && (state.phase === "review" || state.phase === "saving") && (
            <div className="voice-pending-banner flex flex-col gap-2" role="alert">
              <p className="voice-pending-text">
                {state.error || t("VoiceBatchSheet.noConfirmationFromTheServerYouCanRetry")}
              </p>
              <p className="voice-pending-note">
                {t("VoiceBatchSheet.retryingUsesTheSameKeyIfYouHave")}
              </p>
              <div className="voice-pending-actions grid grid-cols-1 gap-2">
                <button
                  type="button"
                  className="sheet-primary-btn expense-save voice-save-btn"
                  disabled={!canSubmit}
                  onClick={() => void submit()}
                >
                  {state.phase === "saving" ? t("VoiceBatchSheet.retrying") : t("VoiceBatchSheet.retrySubmission")}
                </button>
                <button
                  type="button"
                  className="voice-secondary-btn"
                  disabled={state.phase === "saving" || create.isPending}
                  onClick={discardPendingSubmission}
                >
                  {t("VoiceBatchSheet.unlockAndEdit")}
                </button>
              </div>
            </div>
          )}
          {!pendingSubmission && (state.phase === "review" || state.phase === "saving") && (
            <button
              type="button"
              className="sheet-primary-btn expense-save voice-save-btn"
              disabled={!canSubmit}
              onClick={() => void submit()}
            >
              {state.phase === "saving"
                ? t("VoiceBatchSheet.saving")
                : t("VoiceBatchSheet.saveLengthVoiceRecordsWordFormatKopecks", { length: state.rows.length, voiceRecordsWord: voiceRecordsWord(state.rows.length), formatKopecks: formatKopecks(totalKopecks) })}
            </button>
          )}
        </div>
      }
    >
      <div className="voice-sheet flex flex-col gap-4">
        <dialog ref={discardDialog} className="record-discard" aria-labelledby={discardTitle}
          onKeyDown={event => event.stopPropagation()}>
          <h2 id={discardTitle}>{t("ExpenseSheet.closeWithoutSaving")}</h2>
          <button type="button" onClick={() => discardDialog.current?.close()}>{t("ExpenseSheet.keepEditing")}</button>
          <button type="button" data-discard onClick={() => { discardDialog.current?.close(); onClose(); }}>
            {t("ExpenseSheet.discardChanges")}
          </button>
        </dialog>
        <section className="voice-capture flex flex-col gap-3" aria-label={t("VoiceBatchSheet.voiceInput")}>
          <div className="voice-mic-row flex items-center gap-4 min-w-0">
            <button
              type="button"
              className="voice-mic-btn relative flex-none inline-grid place-items-center"
              data-recording={state.phase === "recording" || undefined}
              disabled={micDisabled}
              aria-label={state.phase === "recording" ? t("VoiceBatchSheet.stopRecording") : t("VoiceBatchSheet.startRecording")}
              aria-pressed={state.phase === "recording"}
              onClick={() => {
                if (state.phase === "recording") stopRecording();
                else void startRecording();
              }}
            >
              {state.phase === "recording" ? <Icon name="stop" size={28} /> : <Icon name="mic" size={28} />}
            </button>
            <div className="voice-status flex flex-col gap-1 min-w-0">{renderStatus()}</div>
          </div>

          {state.phase === "consent_required" && (
            <div className="voice-consent flex flex-col gap-3" role="alert">
              <p>
                {t("VoiceBatchSheet.theRecordingWillBeSentToAnExternal")}
                {status?.externalHost ? <> <strong>{status.externalHost}</strong></> : null}.
              </p>
              <div className="voice-consent-actions grid grid-cols-1 gap-2">
                <button
                  type="button"
                  className="voice-consent-allow"
                  disabled={!state.pendingAudio || !status?.consentKey}
                  onClick={allowConsentAndTranscribe}
                >
                  {t("VoiceBatchSheet.allowAndTranscribe")}
                </button>
                <button type="button" className="voice-secondary-btn" onClick={declineConsent}>
                  {t("VoiceBatchSheet.typeInstead")}
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="voice-panel flex flex-col gap-2" aria-label={t("VoiceBatchSheet.expenseText")}>
          <label className="voice-field-label" htmlFor={transcriptId}>{t("VoiceBatchSheet.phrase")}</label>
          <textarea
            ref={transcriptRef}
            id={transcriptId}
            className="voice-transcript-input"
            rows={3}
            maxLength={1500}
            spellCheck
            autoComplete="off"
            placeholder={t("VoiceBatchSheet.forExampleFuel340052LOdometer91200")}
            value={state.transcript}
            disabled={editingLocked}
            onChange={(event) => {
              if (requestingMic) invalidateCaptureSession();
              dispatch({ type: "transcript_changed", transcript: event.target.value });
            }}
          />
          <div className="voice-transcript-actions flex items-center justify-between gap-2 flex-wrap">
            <button
              type="button"
              className="voice-secondary-btn voice-parse-btn"
              disabled={editingLocked || state.phase === "recording" || state.transcript.trim() === ""}
              onClick={() => void parseText(false)}
            >
              {state.parser !== null ? t("VoiceBatchSheet.parseAgain") : t("VoiceBatchSheet.parse")}
            </button>
            {showAiOptIn && (
              <button
                type="button"
                className="voice-secondary-btn"
                disabled={editingLocked || state.phase === "recording" || state.transcript.trim() === ""}
                onClick={() => void parseText(true)}
              >
                {t("VoiceBatchSheet.refineWithAI")}{aiProvider})
              </button>
            )}
          </div>
          {showAiOptIn && (
            <p className="voice-ai-note">
              {t("VoiceBatchSheet.yourTextWillBeSentTo")} {aiProvider} {t("VoiceBatchSheet.onlyWhenYouTapRefineWithAI")}
            </p>
          )}
        </section>

        {state.warnings.length > 0 && (
          <div className="voice-warnings" role="status">
            {state.warnings.map((warning, index) => (
              <span className="voice-warning-pill inline-flex items-center wrap-anywhere" key={`${warning}-${index}`}>{voiceWarning(warning)}</span>
            ))}
          </div>
        )}

        {(state.phase === "review" || state.phase === "saving") && (
          <section className="voice-review flex flex-col gap-3" aria-label={t("VoiceBatchSheet.reviewEntries")}>
            {state.rows.length > 0 && (
              <div className="voice-review-head flex items-center justify-between gap-2">
                <span>{t("VoiceBatchSheet.checkYourEntries")}</span>
                {state.parser && (
                  <span className="voice-parser-badge">{state.parser === "ai" ? t("VoiceBatchSheet.ai") : t("VoiceBatchSheet.local")}</span>
                )}
              </div>
            )}
            {state.rows.length === 0 && state.warnings.length === 0 && (
              <p className="voice-empty-hint">
                {t("VoiceBatchSheet.noExpensesFoundEditYourTextAndTap")}
              </p>
            )}
            {state.rows.map((row, index) => (
              <VoiceRowEditor
                key={row.id}
                row={row}
                index={index}
                latestOdometerKm={car.odometerKm}
                editingLocked={editingLocked}
                onChange={changeRow}
                onRemove={removeRow}
              />
            ))}

            {state.rows.length < 50 && (
              <button
                type="button"
                className="voice-add-row min-h-tap flex items-center justify-center gap-1.5"
                disabled={editingLocked}
                onClick={addRow}
              >
                <Icon name="plus" size={14} />
                {t("VoiceBatchSheet.addAnotherRow")}
              </button>
            )}
          </section>
        )}
      </div>
    </Sheet>
  );
}
