import { useEffect, useId, useRef, useState } from "react";
import { t } from "../../../lib/i18n.ts";
import "./QrScannerPanel.css";

interface DetectedBarcode {
  rawValue?: string;
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
}

type BarcodeDetectorConstructor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

function createBarcodeDetector(): BarcodeDetectorLike | null {
  const Constructor = (globalThis as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
  if (typeof Constructor !== "function") return null;
  try {
    return new Constructor({ formats: ["qr_code"] });
  } catch {
    return null;
  }
}

export function QrScannerPanel({ onDetected, onCancel }: {
  onDetected: (text: string) => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;
  const submittedRef = useRef(false);
  const headingId = useId();
  const [manual, setManual] = useState("");
  const [camera, setCamera] = useState<"starting" | "scanning" | "unavailable">("starting");

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    return () => {
      if (node?.open) node.close();
    };
  }, []);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    let timer: number | undefined;
    const detector = createBarcodeDetector();
    if (!detector || !navigator.mediaDevices?.getUserMedia) {
      setCamera("unavailable");
      return;
    }
    const tick = async () => {
      if (cancelled || submittedRef.current) return;
      const element = video.current;
      if (element && element.readyState >= 2) {
        try {
          const codes = await detector.detect(element);
          if (cancelled || submittedRef.current || video.current !== element || !element.isConnected) return;
          const text = codes.find(code => typeof code.rawValue === "string" && code.rawValue.trim())?.rawValue?.trim();
          if (text) {
            submittedRef.current = true;
            onDetectedRef.current(text);
            return;
          }
        } catch {
          // A single failed frame (for example while the camera focuses) is retried below.
        }
      }
      if (cancelled || submittedRef.current) return;
      timer = window.setTimeout(() => void tick(), 180);
    };
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        const element = video.current;
        if (!element) return;
        element.srcObject = stream;
        await element.play().catch(() => undefined);
        setCamera("scanning");
        void tick();
      } catch {
        if (!cancelled) setCamera("unavailable");
      }
    })();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      if (video.current) video.current.srcObject = null;
    };
  }, []);

  function submitManual() {
    const text = manual.trim();
    if (!text || submittedRef.current) return;
    submittedRef.current = true;
    onDetected(text);
  }

  function cancel() {
    if (submittedRef.current) return;
    submittedRef.current = true;
    onCancel();
  }

  return <dialog ref={dialog} className="qr-scan-dialog max-w-none p-0 border-0 rounded-(--radius-lg) bg-transparent text-content" aria-labelledby={headingId} onCancel={(event) => {
    event.preventDefault();
    cancel();
  }}>
    <section className="qr-scan-dialog__panel flex flex-col gap-3 p-5 rounded-(--radius-lg) bg-(--surface-1)">
      <h2 id={headingId}>{t("QrScannerPanel.title")}</h2>
      {camera !== "unavailable" ? <>
        <video ref={video} className="qr-scan-dialog__video w-full max-h-[52vh] rounded-(--radius-sm) bg-group object-cover" muted playsInline aria-label={t("QrScannerPanel.cameraHint")} />
        <p className="qr-scan-dialog__hint m-0 text-secondary text-caption" role="status">
          {camera === "starting" ? t("QrScannerPanel.startingCamera") : t("QrScannerPanel.cameraHint")}
        </p>
      </> : <p className="qr-scan-dialog__hint m-0 text-secondary text-caption" role="status">{t("QrScannerPanel.cameraUnavailable")}</p>}
      <label className="qr-scan-dialog__manual flex flex-col gap-2 text-caption">
        <span>{t("QrScannerPanel.manualLabel")}</span>
        <input className="input" value={manual} autoFocus onChange={(event) => setManual(event.currentTarget.value)}
          placeholder="t=20261210T1734&s=1234.56&fn=...&i=...&fp=..." onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submitManual();
            }
          }} />
      </label>
      <div className="qr-scan-dialog__actions flex justify-end gap-2">
        <button type="button" className="btn-ghost" onClick={cancel}>{t("QrScannerPanel.cancel")}</button>
        <button type="button" className="btn-primary" disabled={!manual.trim()} onClick={submitManual}>
          {t("QrScannerPanel.submit")}
        </button>
      </div>
    </section>
  </dialog>;
}
