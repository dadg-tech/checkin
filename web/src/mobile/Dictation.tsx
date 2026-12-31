import "./styles/dictation.css";
import { useEffect, useId, useRef, useState } from "react";
import { useEventCallback } from "usehooks-ts";
import { ApiError } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import type { ExpenseDraft } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { language, t } from "../lib/i18n.ts";
import { useVoiceStatusQuery } from "../lib/queries.ts";
import { telegramHaptic } from "../lib/telegram.ts";
import {
  hasVoiceConsent, MAX_VOICE_RECORDING_MS, pickSupportedAudioMimeType,
  rememberVoiceConsent, type VoicePendingAudio,
} from "../lib/voice.ts";
import { useVoiceRecorder } from "../features/expenses/voice/useVoiceRecorder.ts";
import { isPermissionDenied, voiceErrorMessage } from "../features/expenses/voice/voiceHelpers.ts";
import { ComposerDecision, useComposerDialog } from "./ComposerDialog.tsx";
import { applyExpenseDictation, type ExpenseDictationTarget } from "./draft.ts";
import { Glyph } from "./ui.tsx";

interface LocalSpeech extends EventTarget {
  processLocally: boolean;
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: { results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null;
}

type LocalSpeechConstructor = {
  new(): LocalSpeech;
  available?: (options: { langs: string[]; processLocally: true }) => Promise<string>;
};

const noSpeech = () => t("Dictation.noSpeechWasRecognized");
const unavailable = () => t("Dictation.speechRecognitionIsNotAvailableInThisBrowser");
const micPermission = () => t("Dictation.microphoneAccessIsBlockedCheckYourBrowserPermissions");
const bars = [0, 1, 2, 3, 4, 5, 6];

function speechError(code: string) {
  switch (code) {
    case "not-allowed": return micPermission();
    case "service-not-allowed": return t("Dictation.yourBrowserBlockedSpeechRecognitionCheckItsPermissions");
    case "audio-capture": return t("Dictation.couldNotConnectTheMicrophoneCheckThatIt");
    case "no-speech": return noSpeech();
    case "language-not-supported": return t("Dictation.speechRecognitionIsNotAvailableInTheSelected");
    case "aborted": return t("Dictation.theBrowserInterruptedDictation");
    default: return t("Dictation.couldNotRecognizeSpeech");
  }
}

interface Props {
  onText: (text: string) => void;
  onCancel: () => void;
  onError: (message: string, partial: string) => void;
}

export function ExpenseDictation({ draft, target, onResult, onCancel }: {
  draft: ExpenseDraft;
  target: ExpenseDictationTarget;
  onResult: (next: ExpenseDraft, error?: string) => void;
  onCancel: () => void;
}) {
  return <Dictation onCancel={onCancel}
    onText={text => onResult(applyExpenseDictation(draft, text, target))}
    onError={(error, partial) => onResult(applyExpenseDictation(draft, partial, { kind: "comment" }), error)} />;
}

export function Dictation(props: Props) {
  const { api, userId } = useCarScope();
  const { readOnly } = useGarageAccess();
  const callback = useRef(props);
  callback.current = props;
  const finished = useRef(false);
  const localText = useRef({ final: "", interim: "" });
  const [lines, setLines] = useState(localText.current);
  const [mode, setMode] = useState<"checking" | "local" | "server">("checking");
  const [localPhase, setLocalPhase] = useState<"connecting" | "listening" | "stopping">("connecting");
  const [speaking, setSpeaking] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [discard, setDiscard] = useState(false);
  const discardRef = useRef(false);
  const deferred = useRef<{ error?: string } | null>(null);
  const engine = useRef<LocalSpeech | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const [pendingAudio, setPendingAudio] = useState<VoicePendingAudio | null>(null);
  const [busy, setBusy] = useState(false);
  const [recordingPhase, setRecordingPhase] = useState<"idle" | "recording" | "transcribing">("idle");
  const statusQuery = useVoiceStatusQuery(!readOnly && mode === "server");
  const status = statusQuery.data;
  const currentStatus = useRef(status);
  currentStatus.current = status;
  const heading = useId();
  const dialog = useComposerDialog(requestCancel, 3);

  const recorder = useVoiceRecorder({
    phase: recordingPhase,
    canStart: () => !finished.current,
    dispatch(action) {
      switch (action.type) {
        case "start_recording": setRecordingPhase("recording"); break;
        case "stop_recording": setRecordingPhase("transcribing"); break;
        case "cancel_recording": setRecordingPhase("idle"); break;
        case "recording_failed":
        case "parse_failed": complete(action.error); break;
      }
    },
    onAudioReady(audio) {
      if (!navigator.onLine) {
        complete(t("Dictation.connectToTheInternetToTranscribeYourRecording"));
        return;
      }
      const configured = currentStatus.current;
      if (configured?.externalHost || configured?.consentKey) {
        if (!configured.externalHost || !configured.consentKey) {
          complete(unavailable());
          return;
        }
        if (!hasVoiceConsent(userId, configured.consentKey)) {
          setPendingAudio(audio);
          return;
        }
      }
      void transcribe(audio, configured?.consentKey);
    },
  });

  function recognized() {
    return [localText.current.final, localText.current.interim].filter(Boolean).join(" ");
  }

  function complete(error?: string, text = recognized()) {
    if (finished.current) return;
    if (discardRef.current) {
      deferred.current = { error };
      return;
    }
    finished.current = true;
    if (error || !text) {
      telegramHaptic("error");
      callback.current.onError(error || noSpeech(), text);
    } else {
      telegramHaptic("selection");
      callback.current.onText(text);
    }
  }

  function cancel() {
    if (finished.current) return;
    finished.current = true;
    recorder.cancelRecording();
    callback.current.onCancel();
  }

  function requestCancel() {
    if (recognized() && !discardRef.current) {
      discardRef.current = true;
      setDiscard(true);
    } else if (!discardRef.current) cancel();
  }

  function keepSpeech() {
    discardRef.current = false;
    setDiscard(false);
    if (deferred.current) complete(deferred.current.error);
  }

  async function transcribe(audio: VoicePendingAudio, consentKey?: string) {
    if (finished.current) return;
    setBusy(true);
    setPendingAudio(null);
    try {
      const response = await api.parseVoiceAudio(audio.blob, audio.filename, { consentKey });
      complete(undefined, response.transcript.trim());
    } catch (error) {
      if (finished.current) return;
      if (error instanceof ApiError && error.code === "voice_consent_required") {
        const result = await statusQuery.refetch();
        if (finished.current) return;
        if (result.isSuccess && result.data.externalHost && result.data.consentKey) {
          setPendingAudio(audio);
          return;
        }
      }
      complete(voiceErrorMessage(error));
    } finally {
      if (!finished.current) setBusy(false);
    }
  }

  const interrupt = useEventCallback(() => {
    if (recordingPhase === "transcribing") return;
    if (recognized()) complete();
    else cancel();
  });

  useEffect(() => {
    finished.current = false;
    let cancelled = false;
    let clock: number | undefined;
    let limit: number | undefined;
    const browser = window as Window & { SpeechRecognition?: LocalSpeechConstructor; webkitSpeechRecognition?: LocalSpeechConstructor };
    const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    const lang = language === "en" ? "en-US" : "ru-RU";
    function stopTimer() {
      window.clearInterval(clock);
      window.clearTimeout(limit);
    }
    async function connect() {
      if (cancelled || finished.current) return;
      if (readOnly) {
        complete(unavailable());
        return;
      }
      try {
        // Never fall back to the browser's default recognizer, which may send speech to a third party.
        const available = await Speech?.available?.({ langs: [lang], processLocally: true });
        if (cancelled || finished.current) return;
        if (!Speech || available !== "available" || !("processLocally" in Speech.prototype)) {
          setMode("server");
          return;
        }
        const local = new Speech();
        local.processLocally = true;
        local.lang = lang;
        local.continuous = true;
        local.interimResults = true;
        engine.current = local;
        setMode("local");
        local.onstart = () => {
          setLocalPhase("listening");
          const start = performance.now();
          clock = window.setInterval(() => setSeconds(Math.floor((performance.now() - start) / 1000)), 1000);
          limit = window.setTimeout(() => stopLocal(), MAX_VOICE_RECORDING_MS);
        };
        local.onspeechstart = () => setSpeaking(true);
        local.onspeechend = () => setSpeaking(false);
        local.onresult = ({ results }) => {
          const final: string[] = [];
          const interim: string[] = [];
          for (const item of Array.from(results)) {
            const text = item[0].transcript.trim();
            if (text) (item.isFinal ? final : interim).push(text);
          }
          const next = { final: final.join(" "), interim: interim.join(" ") };
          localText.current = next;
          setLines(next);
        };
        local.onerror = ({ error }) => {
          stopTimer();
          complete(speechError(error));
        };
        local.onend = () => {
          stopTimer();
          setSpeaking(false);
          if (!deferred.current) complete();
        };
        local.start();
      } catch (error) {
        if (cancelled || finished.current) return;
        if (isPermissionDenied(error)) complete(micPermission());
        else setMode("server");
      }
    }
    const frame = requestAnimationFrame(() => void connect());
    function disconnect() {
      cancelled = true;
      cancelAnimationFrame(frame);
      stopTimer();
      const local = engine.current;
      if (!local) return;
      engine.current = null;
      local.onstart = local.onend = local.onspeechstart = local.onspeechend = local.onresult = local.onerror = null;
      try { local.abort(); } catch { /* The browser already stopped recognition. */ }
    }
    function pause() {
      disconnect();
      interrupt();
    }
    function visibility() { if (document.hidden) pause(); }
    window.addEventListener("pagehide", pause);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      finished.current = true;
      window.removeEventListener("pagehide", pause);
      document.removeEventListener("visibilitychange", visibility);
      disconnect();
    };
  }, [readOnly, interrupt]);

  const startedServer = useRef(false);
  useEffect(() => {
    if (mode !== "server" || startedServer.current) return;
    if (!navigator.onLine) {
      complete(t("Dictation.connectToTheInternetToUseDictation"));
      return;
    }
    if (statusQuery.isError || status?.audioAvailable === false ||
        !navigator.mediaDevices?.getUserMedia || !pickSupportedAudioMimeType()) {
      complete(unavailable());
      return;
    }
    if (!status?.audioAvailable) return;
    const frame = requestAnimationFrame(() => {
      if (finished.current || document.hidden) return;
      startedServer.current = true;
      void recorder.startRecording();
    });
    return () => cancelAnimationFrame(frame);
  }, [mode, status?.audioAvailable, statusQuery.isError]);

  useEffect(() => {
    const node = transcript.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [lines]);

  function stopLocal() {
    setLocalPhase("stopping");
    setSpeaking(false);
    try {
      engine.current?.stop();
    } catch {
      complete(t("Dictation.couldNotFinishDictation"));
    }
  }

  const listening = mode === "local" ? localPhase === "listening" : recordingPhase === "recording";
  const stopping = mode === "local" ? localPhase === "stopping" : recordingPhase === "transcribing";
  const elapsed = mode === "local" ? seconds : Math.floor(recorder.elapsedMs / 1000);
  const digital = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
  const statusText = pendingAudio ? t("Dictation.permissionRequired") : stopping || busy
    ? t("Dictation.finishingTranscription") : listening
    ? t("Dictation.listening") : t("Dictation.connectingToTheMicrophone");
  return <dialog ref={dialog} className="ci-dictation" aria-labelledby={heading}
    data-listening={listening || undefined} data-speaking={mode === "local" ? speaking : listening} onCancel={(event) => {
      event.preventDefault();
      event.stopPropagation();
      requestCancel();
    }}>
    <section className="ci-dictation__panel">
      <header className="ci-dictation__head">
        <span className="ci-dictation__mic" aria-hidden="true"><Glyph name="mic" /></span>
        <div className="ci-dictation__heading"><h2 id={heading}>{t("Dictation.dictation")}</h2>
          <p className="ci-dictation__status" role="status">{statusText}</p></div>
        <span className="ci-dictation__timer" role="timer" aria-label={t("Dictation.dictationTime")}>{digital}</span>
      </header>
      <div className="ci-dictation__wave" ref={recorder.meterRef} aria-hidden="true">{bars.map((bar) => <span key={bar} />)}</div>
      <div className="ci-dictation__transcript" ref={transcript} role="region" aria-label={t("Dictation.recognizedText")}
        aria-busy={busy || stopping}>
        {pendingAudio && status?.externalHost ? <p>{t("Dictation.yourRecordingWillBeSentToExternalHostFor", { externalHost: status.externalHost })}</p> : <>
          <span className="ci-dictation__placeholder" hidden={Boolean(lines.final || lines.interim)}>
            {stopping ? t("Dictation.transcribing") : t("Dictation.startSpeaking")}
          </span>
          <span className="ci-dictation__final" aria-live="polite" aria-atomic="true">{lines.final}</span>
          <span className="ci-dictation__interim">{lines.final && lines.interim ? " " : ""}{lines.interim}</span>
        </>}
      </div>
      <footer className="ci-dictation__actions">
        <button type="button" className="ci-dictation__cancel" autoFocus onClick={requestCancel}>{t("Dictation.cancel")}</button>
        <button type="button" className="ci-dictation__done" disabled={pendingAudio ? !status?.consentKey || !status.externalHost : !listening}
          onClick={() => {
            if (pendingAudio) {
              if (!status?.externalHost || !status.consentKey || busy) return;
              rememberVoiceConsent(userId, status.consentKey);
              void transcribe(pendingAudio, status.consentKey);
            } else if (mode === "local") stopLocal();
            else recorder.stopRecording();
          }}>{pendingAudio ? t("Dictation.allow") : t("Dictation.done")}</button>
      </footer>
    </section>
    {discard && <ComposerDecision title={t("Dictation.discardTheRecognizedText")}
      keep={t("Dictation.keepText")} discard={t("Dictation.discard")} onKeep={keepSpeech} onDiscard={cancel} />}
  </dialog>;
}
