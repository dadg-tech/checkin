import { t } from "../lib/i18n.ts";
import { ReadingInput } from "./ReadingInput.tsx";
import { regional } from "../lib/regional.ts";
import { ledgerLabel, distanceLabel, volumeLabel, volumeUnit } from "../lib/money.ts";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { CarResponse, CreateReceiptExpensesRequest, Expense, ExpenseCategory } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { CATEGORIES, getCategoryMeta } from "../lib/categories.ts";
import { todayIso, isValidIsoDate } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { formatKopecks, parseOdometerKm, parseRublesToKopecks } from "../lib/money.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useCreateReceiptExpensesMutation, useVoiceStatusQuery } from "../lib/queries.ts";
import { telegramHaptic } from "../lib/telegram.ts";
import {
  buildVoiceBatchRequest,
  createBlankVoiceRow,
  createInitialVoiceSheetState,
  formatVoiceDuration,
  hasVoiceConsent,
  MAX_VOICE_RECORDING_MS,
  pickSupportedAudioMimeType,
  rememberVoiceConsent,
  voiceRecordsWord,
  voiceSheetReducer,
  type VoiceDraftRow,
  type VoicePendingAudio,
  type VoiceRowPatch,
} from "../lib/voice.ts";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { Icon, MicIcon, PlusIcon, StopIcon } from "./Icons.tsx";
import "./VoiceBatchSheet.css";

const METER_BARS = [0, 1, 2, 3, 4, 5, 6] as const;
const ODOMETER_CATEGORIES: ReadonlySet<ExpenseCategory> = new Set(["fuel", "service", "tires"]);

interface VoiceBatchSheetProps {
  car: CarResponse;
  back?: RefObject<(() => void) | null>;
  onClose: () => void;
  onSaved: (items: Expense[], totalKopecks: number) => void;
}

function isPermissionDenied(error: unknown): boolean {
  const name = typeof error === "object" && error !== null && "name" in error
    ? String((error as { name: unknown }).name)
    : "";
  return name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError";
}

function audioExtension(mimeType: string, fallback: string): string {
  const base = mimeType.toLowerCase();
  if (base.includes("mp4")) return "mp4";
  if (base.includes("ogg")) return "ogg";
  if (base.includes("webm")) return "webm";
  if (base.includes("mpeg") || base.includes("mp3")) return "mp3";
  if (base.includes("wav")) return "wav";
  return fallback;
}

function voiceErrorMessage(error: unknown): string {
  if (error instanceof ApiError && (
    error.code.startsWith("voice_") || error.status === 400 || error.status === 403 ||
    error.status === 413 || error.status === 422 || error.status === 429
  )) {
    return error.message || getErrorMessage(error);
  }
  return getErrorMessage(error);
}

function voiceWarning(message: string): string {
  switch (message) {
    case "Укажите объём вручную или уточните вид галлона: США или британский.":
      return t("VoiceBatchSheet.enterTheVolumeManuallyOrSpecifyUSOr");
    case "Сумма не распознана — укажите вручную":
      return t("VoiceBatchSheet.amountNotRecognizedEnterItManually");
    case "Пробег меньше последнего записанного":
      return t("VoiceBatchSheet.readingBelowTheLastRecordedMileage");
    case "За один раз можно разобрать не более 8 расходов.":
      return t("VoiceBatchSheet.youCanParseUpTo8ExpensesAt");
    case "Часть фразы не распознана и пропущена.":
      return t("VoiceBatchSheet.partOfThePhraseWasNotRecognizedAnd");
    case "Не удалось распознать расходы. Скажите, например: «заправка 3400 52 литра и мойка 900».":
      return t("VoiceBatchSheet.noExpensesRecognizedTryAgainOrEnterExpenses");
    default:
      return message;
  }
}

function visibleRowWarnings(row: VoiceDraftRow, latestOdometerKm: number): string[] {
  const amountValid = parseRublesToKopecks(row.amountInput) !== null;
  const warnings = row.warnings.filter((warning) => {
    if (warning.includes("Сумма не распознана") && amountValid) return false;
    if (warning.includes("Пробег меньше последнего")) {
      const odometer = parseOdometerKm(row.odometerInput);
      if (odometer !== null && latestOdometerKm > 0 && odometer >= latestOdometerKm) return false;
    }
    return true;
  });
  if (!amountValid && !warnings.some((warning) => warning.toLowerCase().includes("сумм"))) {
    warnings.unshift(t("VoiceBatchSheet.enterAnAmount"));
  }
  if (ODOMETER_CATEGORIES.has(row.category) && row.odometerInput.trim() !== "") {
    const odometer = parseOdometerKm(row.odometerInput);
    if (odometer === null) {
      warnings.push(t("VoiceBatchSheet.checkTheOdometerReading"));
    } else if (latestOdometerKm > 0 && odometer < latestOdometerKm &&
      !warnings.some((warning) => warning.includes("Пробег меньше последнего"))) {
      warnings.push(t("VoiceBatchSheet.readingBelowTheLastRecordedMileage"));
    }
  }
  if (!isValidIsoDate(row.date)) warnings.push(t("VoiceBatchSheet.checkTheDate"));
  return warnings;
}

export function VoiceBatchSheet({ car, back, onClose, onSaved }: VoiceBatchSheetProps) {
  const { api: carApi } = useCarScope();
  const statusQuery = useVoiceStatusQuery(true);
  const status = statusQuery.data;
  const create = useCreateReceiptExpensesMutation();
  const transcriptId = useId();
  const [state, dispatch] = useReducer(voiceSheetReducer, undefined, () => createInitialVoiceSheetState());
  const [micBlocked, setMicBlocked] = useState(false);
  const [requestingMic, setRequestingMic] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);

  const transcriptRef = useRef<HTMLTextAreaElement>(null);
  const meterRef = useRef<HTMLDivElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const meterFrameRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef(0);
  const discardRef = useRef(false);
  const mountedRef = useRef(true);
  const captureSessionRef = useRef(0);
  const recordingSessionRef = useRef<{ id: number } | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const statusRef = useRef(status);
  statusRef.current = status;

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

  const totalKopecks = state.rows.reduce(
    (sum, row) => sum + (parseRublesToKopecks(row.amountInput) ?? 0),
    0,
  );
  const canSubmit = state.phase === "review" && !create.isPending &&
    (pendingSubmission !== null || state.rows.length > 0);
  const aiAvailable = status?.aiParserAvailable === true;
  const aiProvider = status?.aiProvider ?? t("VoiceBatchSheet.externalAIService");
  const showAiOptIn = aiAvailable && (state.transcript.trim() !== "" || state.phase === "review");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      discardRef.current = true;
      captureSessionRef.current += 1;
      recordingSessionRef.current = null;
      const recorder = recorderRef.current;
      recorderRef.current = null;
      chunksRef.current = [];
      clearCaptureResources();
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // The stream is already stopped below.
        }
      }
    };
    // Capture resources live only for this sheet session.
  }, []);

  useEffect(() => {
    if (state.phase !== "recording") return;
    const stream = streamRef.current;
    if (!stream) return;
    startMeter(stream);
    return () => {
      stopMeter();
    };
  }, [state.phase]);

  useLayoutEffect(() => {
    if (!back) return;
    back.current = () => {
      if (closeBlocked) return;
      onClose();
    };
    return () => {
      back.current = null;
    };
  });

  function stopMeter() {
    if (meterFrameRef.current !== null) {
      cancelAnimationFrame(meterFrameRef.current);
      meterFrameRef.current = null;
    }
    const context = audioContextRef.current;
    audioContextRef.current = null;
    if (context) {
      try {
        void context.close().catch(() => {});
      } catch {
        // AudioContext teardown is best effort.
      }
    }
    if (meterRef.current) {
      for (const bar of Array.from(meterRef.current.children)) {
        (bar as HTMLElement).style.transform = "";
      }
    }
  }

  function clearCaptureResources() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    stopMeter();
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore tracks already stopped by the browser.
        }
      }
    }
  }

  function startTimer() {
    const tick = () => {
      if (!mountedRef.current) return;
      const elapsed = Date.now() - startedAtRef.current;
      if (elapsed >= MAX_VOICE_RECORDING_MS) {
        setElapsedMs(MAX_VOICE_RECORDING_MS);
        stopRecording();
        return;
      }
      setElapsedMs(elapsed);
      timerRef.current = window.setTimeout(tick, 200);
    };
    timerRef.current = window.setTimeout(tick, 200);
  }

  function startMeter(stream: MediaStream) {
    stopMeter();
    try {
      const audioWindow = window as unknown as {
        AudioContext?: typeof AudioContext;
        webkitAudioContext?: typeof AudioContext;
      };
      const AudioContextCtor = audioWindow.AudioContext ?? audioWindow.webkitAudioContext;
      if (!AudioContextCtor) return;
      const context = new AudioContextCtor();
      audioContextRef.current = context;
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.7;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      void context.resume?.().catch(() => {});
      const draw = () => {
        if (!mountedRef.current || audioContextRef.current !== context) return;
        analyser.getByteFrequencyData(data);
        const bars = meterRef.current ? Array.from(meterRef.current.children) as HTMLElement[] : [];
        if (bars.length) {
          const step = Math.max(1, Math.floor(data.length / bars.length));
          bars.forEach((bar, index) => {
            const start = index * step;
            const end = Math.min(data.length, start + step);
            let sum = 0;
            for (let i = start; i < end; i += 1) sum += data[i] ?? 0;
            const level = end > start ? sum / (end - start) : 0;
            const scale = Math.min(1, Math.max(0.16, level / 150));
            bar.style.transform = `scaleY(${scale.toFixed(2)})`;
          });
        }
        meterFrameRef.current = requestAnimationFrame(draw);
      };
      meterFrameRef.current = requestAnimationFrame(draw);
    } catch {
      // The level meter is optional; recording still works without AudioContext.
    }
  }

  async function startRecording() {
    const current = stateRef.current;
    if (requestingMic || current.phase === "recording" || current.phase === "transcribing" ||
      current.phase === "saving" || current.phase === "consent_required" || current.pendingSubmission !== null) {
      return;
    }
    const picked = pickSupportedAudioMimeType();
    const mediaDevices = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    if (!picked || typeof MediaRecorder === "undefined" || !mediaDevices?.getUserMedia) {
      setMicBlocked(true);
      return;
    }
    const session = { id: ++captureSessionRef.current };
    setRequestingMic(true);
    try {
      const stream = await mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (!mountedRef.current || captureSessionRef.current !== session.id) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      streamRef.current = stream;
      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, { mimeType: picked.mimeType });
      } catch {
        recorder = new MediaRecorder(stream);
      }
      recorderRef.current = recorder;
      recordingSessionRef.current = session;
      chunksRef.current = [];
      discardRef.current = false;
      recorder.ondataavailable = (event) => {
        if (captureSessionRef.current !== session.id || recorderRef.current !== recorder) return;
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        if (captureSessionRef.current !== session.id || recorderRef.current !== recorder) return;
        recorderRef.current = null;
        recordingSessionRef.current = null;
        discardRef.current = true;
        chunksRef.current = [];
        clearCaptureResources();
        if (!mountedRef.current) return;
        setMicBlocked(true);
        dispatch({
          type: "recording_failed",
          error: t("VoiceBatchSheet.couldNotRecordAudioTryAgainOrType"),
        });
        telegramHaptic("error");
      };
      recorder.onstop = () => {
        if (captureSessionRef.current !== session.id || recorderRef.current !== recorder) return;
        recorderRef.current = null;
        recordingSessionRef.current = null;
        const mimeType = recorder.mimeType || picked.mimeType;
        const extension = audioExtension(mimeType, picked.extension);
        const blob = new Blob(chunksRef.current, { type: mimeType });
        chunksRef.current = [];
        clearCaptureResources();
        if (discardRef.current || !mountedRef.current) return;
        if (blob.size === 0) {
          dispatch({ type: "parse_failed", error: t("VoiceBatchSheet.theRecordingIsEmptyTryAgainOrType") });
          return;
        }
        void transcribeAudio({ blob, filename: `voice-${Date.now()}.${extension}` });
      };
      recorder.start();
      startedAtRef.current = Date.now();
      setElapsedMs(0);
      dispatch({ type: "start_recording" });
      telegramHaptic("light");
      startTimer();
    } catch (error) {
      if (!mountedRef.current || captureSessionRef.current !== session.id) return;
      clearCaptureResources();
      recorderRef.current = null;
      recordingSessionRef.current = null;
      setMicBlocked(true);
      dispatch({
        type: "recording_failed",
        error: isPermissionDenied(error)
          ? t("VoiceBatchSheet.microphoneAccessIsBlockedAllowItInBrowser")
          : t("VoiceBatchSheet.couldNotStartTheMicrophoneTypeYourExpenses"),
      });
      telegramHaptic("error");
    } finally {
      if (mountedRef.current) setRequestingMic(false);
    }
  }

  function stopRecording() {
    const sessionId = ++captureSessionRef.current;
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === "inactive") {
      recordingSessionRef.current = null;
      clearCaptureResources();
      return;
    }
    if (discardRef.current) return;
    // The recorder being finished owns the new generation so its final callbacks still arrive.
    if (recordingSessionRef.current) recordingSessionRef.current.id = sessionId;
    discardRef.current = false;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    stopMeter();
    dispatch({ type: "stop_recording" });
    try {
      recorder.stop();
    } catch {
      recorderRef.current = null;
      recordingSessionRef.current = null;
      clearCaptureResources();
      dispatch({ type: "parse_failed", error: t("VoiceBatchSheet.couldNotFinishRecordingTryAgain") });
    }
  }

  function cancelRecording() {
    captureSessionRef.current += 1;
    recordingSessionRef.current = null;
    discardRef.current = true;
    const recorder = recorderRef.current;
    recorderRef.current = null;
    chunksRef.current = [];
    clearCaptureResources();
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // Resources are already released.
      }
    }
    setElapsedMs(0);
    dispatch({ type: "cancel_recording" });
  }

  async function transcribeAudio(audio: VoicePendingAudio, consentKey?: string) {
    const currentStatus = statusRef.current;
    const storedConsent = currentStatus?.consentKey ? hasVoiceConsent(currentStatus.consentKey) : false;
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
    if (currentStatus?.consentKey) rememberVoiceConsent(currentStatus.consentKey);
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
    captureSessionRef.current += 1;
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
    onClose();
  }

  function renderStatus() {
    if (state.phase === "recording") {
      return (
        <>
          <strong className="voice-timer tnum">{formatVoiceDuration(elapsedMs)} / 0:45</strong>
          <div className="voice-meter" ref={meterRef} data-active="true" aria-hidden="true">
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
    <DraggableSheet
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
        <div className="voice-submit-bar">
          {state.error && !pendingSubmission && <div className="sheet-error-box" role="alert">{state.error}</div>}
          {pendingSubmission && (state.phase === "review" || state.phase === "saving") && (
            <div className="voice-pending-banner" role="alert">
              <p className="voice-pending-text">
                {state.error || t("VoiceBatchSheet.noConfirmationFromTheServerYouCanRetry")}
              </p>
              <p className="voice-pending-note">
                {t("VoiceBatchSheet.retryingUsesTheSameKeyIfYouHave")}
              </p>
              <div className="voice-pending-actions">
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
      <div className="voice-sheet">
        <section className="voice-capture" aria-label={t("VoiceBatchSheet.voiceInput")}>
          <div className="voice-mic-row">
            <button
              type="button"
              className="voice-mic-btn"
              data-recording={state.phase === "recording" || undefined}
              disabled={micDisabled}
              aria-label={state.phase === "recording" ? t("VoiceBatchSheet.stopRecording") : t("VoiceBatchSheet.startRecording")}
              aria-pressed={state.phase === "recording"}
              onClick={() => {
                if (state.phase === "recording") stopRecording();
                else void startRecording();
              }}
            >
              {state.phase === "recording" ? <StopIcon size={28} /> : <MicIcon size={28} />}
            </button>
            <div className="voice-status">{renderStatus()}</div>
          </div>

          {state.phase === "consent_required" && (
            <div className="voice-consent" role="alert">
              <p>
                {t("VoiceBatchSheet.theRecordingWillBeSentToAnExternal")}
                {status?.externalHost ? <> <strong>{status.externalHost}</strong></> : null}.
              </p>
              <div className="voice-consent-actions">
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

        <section className="voice-panel" aria-label={t("VoiceBatchSheet.expenseText")}>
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
            onChange={(event) => dispatch({ type: "transcript_changed", transcript: event.target.value })}
          />
          <div className="voice-transcript-actions">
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
              <span className="voice-warning-pill" key={`${warning}-${index}`}>{voiceWarning(warning)}</span>
            ))}
          </div>
        )}

        {(state.phase === "review" || state.phase === "saving") && (
          <section className="voice-review" aria-label={t("VoiceBatchSheet.reviewEntries")}>
            {state.rows.length > 0 && (
              <div className="voice-review-head">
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
            {state.rows.map((row, index) => {
              const label = t("VoiceBatchSheet.entryValue", { value: index + 1 });
              const warnings = visibleRowWarnings(row, car.odometerKm);
              const showLiters = row.category === "fuel";
              const showOdometer = ODOMETER_CATEGORIES.has(row.category);
              return (
                <article className="voice-row" key={row.id} aria-label={label}>
                  <header className="voice-row-head">
                    <strong>{label}</strong>
                    <button
                      type="button"
                      className="voice-row-delete"
                      aria-label={t("VoiceBatchSheet.removeValue", { value: label.toLowerCase() })}
                      disabled={editingLocked}
                      onClick={() => {
                        telegramHaptic("selection");
                        dispatch({
                          type: "row_removed",
                          id: row.id,
                          idempotencyKey: generateIdempotencyKey(),
                        });
                      }}
                    >
                      <Icon name="close" size={13} />
                      {t("VoiceBatchSheet.remove")}
                    </button>
                  </header>

                  <div className="voice-row-fields">
                    <label className="voice-cell voice-cell-category">
                      <span>{t("VoiceBatchSheet.category")}</span>
                      <select
                        value={row.category}
                        disabled={editingLocked}
                        aria-label={t("VoiceBatchSheet.categoryLabel", { label: label })}
                        onChange={(event) => {
                          telegramHaptic("selection");
                          changeRow(row.id, { category: event.target.value as ExpenseCategory });
                        }}
                      >
                        {CATEGORIES.map(({ id, label: categoryLabel }) => (
                          <option key={id} value={id}>{categoryLabel}</option>
                        ))}
                      </select>
                    </label>

                    <label className="voice-cell">
                      <span>{t("VoiceBatchSheet.amount")}</span>
                      <span className="voice-input-suffix">
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="0"
                          value={row.amountInput}
                          disabled={editingLocked}
                          aria-label={ledgerLabel(t("VoiceBatchSheet.amountInRublesLabel", { label: label }))}
                          onChange={(event) => changeRow(row.id, { amountInput: event.target.value })}
                        />
                        <span>{ledgerLabel("₽")}</span>
                      </span>
                    </label>

                    <label className="voice-cell">
                      <span>{t("VoiceBatchSheet.date")}</span>
                      <input
                        type="date"
                        value={row.date}
                        disabled={editingLocked}
                        aria-label={t("VoiceBatchSheet.dateLabel", { label: label })}
                        onChange={(event) => changeRow(row.id, { date: event.target.value })}
                      />
                    </label>

                    {showLiters && (
                      <label className="voice-cell">
                        <span>{volumeLabel()}</span>
                        <span className="voice-input-suffix">
                          <ReadingInput unit={regional.volume}
                            type="text"
                            inputMode="decimal"
                            placeholder="0"
                            value={row.litersInput}
                            disabled={editingLocked}
                            aria-label={`${volumeLabel()}, ${label}`}
                            onReading={reading => changeRow(row.id, { litersInput: reading })}
                          />
                          <span>{volumeUnit()}</span>
                        </span>
                      </label>
                    )}

                    {showOdometer && (
                      <label className="voice-cell">
                        <span>{distanceLabel(t("VoiceBatchSheet.odometerKm"))}</span>
                        <span className="voice-input-suffix">
                          <ReadingInput unit={regional.distance}
                            type="text"
                            inputMode="numeric"
                            placeholder="—"
                            value={row.odometerInput}
                            disabled={editingLocked}
                            aria-label={t(`${regional.distance === "km" ? "Пробег в километрах" : "Пробег в милях"}, ${label}`, `${regional.distance === "km" ? "Odometer in kilometers" : "Odometer in miles"}, ${label}`)}
                            onReading={reading => changeRow(row.id, { odometerInput: reading })}
                          />
                          <span>{distanceLabel(t("VoiceBatchSheet.km"))}</span>
                        </span>
                      </label>
                    )}

                    <label className="voice-cell voice-cell-comment">
                      <span>{t("VoiceBatchSheet.comment")}</span>
                      <input
                        type="text"
                        maxLength={500}
                        placeholder={getCategoryMeta(row.category).commentPlaceholder}
                        value={row.comment}
                        disabled={editingLocked}
                        aria-label={t("VoiceBatchSheet.commentLabel", { label: label })}
                        onChange={(event) => changeRow(row.id, { comment: event.target.value })}
                      />
                    </label>

                    {row.category === "fuel" && (
                      <label className="voice-full-tank">
                        <span>{t("VoiceBatchSheet.fullTank")}</span>
                        <input
                          type="checkbox"
                          checked={row.fullTank}
                          disabled={editingLocked}
                          onChange={(event) => changeRow(row.id, { fullTank: event.target.checked })}
                        />
                      </label>
                    )}
                  </div>

                  {warnings.length > 0 && (
                    <div className="voice-row-warnings">
                      {warnings.map((warning, warningIndex) => (
                        <span className="voice-warning-pill" key={`${warning}-${warningIndex}`}>{voiceWarning(warning)}</span>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}

            {state.rows.length < 50 && (
              <button
                type="button"
                className="voice-add-row"
                disabled={editingLocked}
                onClick={addRow}
              >
                <PlusIcon size={14} />
                {t("VoiceBatchSheet.addAnotherRow")}
              </button>
            )}
          </section>
        )}
      </div>
    </DraggableSheet>
  );
}
