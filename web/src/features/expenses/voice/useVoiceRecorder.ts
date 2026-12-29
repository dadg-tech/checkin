import { useEffect, useRef, useState, type Dispatch, type RefObject } from "react";
import { t } from "../../../lib/i18n.ts";
import { prefersReducedMotion } from "../../../lib/motion.ts";
import { telegramHaptic } from "../../../lib/telegram.ts";
import {
  MAX_VOICE_RECORDING_MS,
  pickSupportedAudioMimeType,
  type VoicePendingAudio,
  type VoiceSheetAction,
  type VoiceSheetState,
} from "../../../lib/voice.ts";
import { audioExtension, isPermissionDenied } from "./voiceHelpers.ts";

interface UseVoiceRecorderOptions {
  phase: VoiceSheetState["phase"];
  canStart: () => boolean;
  dispatch: Dispatch<VoiceSheetAction>;
  onAudioReady: (audio: VoicePendingAudio) => void;
}

export function useVoiceRecorder({ phase, canStart, dispatch, onAudioReady }: UseVoiceRecorderOptions) {
  const [micBlocked, setMicBlocked] = useState(false);
  const [requestingMic, setRequestingMic] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);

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

  useEffect(() => {
    mountedRef.current = true;
    const onVisibilityChange = () => {
      if (!document.hidden) return;
      if (recorderRef.current?.state === "recording") cancelRecording();
      else if (!recorderRef.current) invalidateCaptureSession();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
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
          // Capture resources are already cleared above.
        }
      }
    };
  }, []);

  useEffect(() => {
    if (phase !== "recording") return;
    const stream = streamRef.current;
    if (!stream) return;
    startMeter(stream);
    return () => {
      stopMeter();
    };
  }, [phase]);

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
    let lastWholeSecond = 0;
    const tick = () => {
      if (!mountedRef.current) return;
      const elapsed = Date.now() - startedAtRef.current;
      if (elapsed >= MAX_VOICE_RECORDING_MS) {
        setElapsedMs(MAX_VOICE_RECORDING_MS);
        stopRecording();
        return;
      }
      const wholeSecond = Math.floor(elapsed / 1000);
      if (wholeSecond !== lastWholeSecond) {
        lastWholeSecond = wholeSecond;
        setElapsedMs(elapsed);
      }
      timerRef.current = window.setTimeout(tick, 200);
    };
    timerRef.current = window.setTimeout(tick, 200);
  }

  function startMeter(stream: MediaStream) {
    stopMeter();
    if (prefersReducedMotion()) return;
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
    if (requestingMic || document.hidden || !canStart()) return;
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
      if (!mountedRef.current || document.hidden || captureSessionRef.current !== session.id || !canStart()) {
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
        onAudioReady({ blob, filename: `voice-${Date.now()}.${extension}` });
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

  function invalidateCaptureSession() {
    captureSessionRef.current += 1;
  }

  return {
    micBlocked,
    requestingMic,
    elapsedMs,
    meterRef: meterRef as RefObject<HTMLDivElement | null>,
    mountedRef,
    startRecording,
    stopRecording,
    cancelRecording,
    invalidateCaptureSession,
  };
}
