import "../styles/records.css";
import "../styles/secondary.css";
import { t } from "../lib/i18n.ts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DURATION, disposePoster, drawFrame, drawPhoto, drawScene, preparePoster, reveal, type Poster, type WrappedPhoto } from "../lib/draw-wrapped.ts";
import type { WrappedCard } from "../lib/wrapped.ts";
import { recordWrapped, videoFormat } from "../lib/wrapped-video.ts";
import { Sheet } from "../ui/Sheet.tsx";
import { Icon, TelegramIcon } from "../ui/Icon.tsx";
import { TelegramLink } from "./TelegramLink.tsx";
import "./WrappedSheet.css";

type Preview =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; poster: Poster; png: File };

type Props = {
  card: WrappedCard;
  photo: WrappedPhoto | null;
  onClose: () => void;
};

async function renderPhoto(card: WrappedCard, photo: WrappedPhoto | null) {
  const poster = await preparePoster(card, photo);
  const canvas = Object.assign(document.createElement("canvas"), { width: 1080, height: 1350 });
  let completed = false;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    drawFrame(ctx, poster, DURATION, false);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("PNG unavailable");
    completed = true;
    return { poster, png: new File([blob], card.filename, { type: blob.type }) };
  } finally {
    canvas.width = canvas.height = 0;
    if (!completed) disposePoster(poster);
  }
}

function PosterView({ poster, text, playing, onEnd }: {
  poster: Poster; text: string; playing: boolean; onEnd: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const ctx = el.querySelector("canvas")!.getContext("2d")!;
    const captions = el.querySelectorAll("span");
    const motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
    const animate = playing && !motionQuery.matches;
    const start = performance.now();
    let frame = 0;
    let lastPaint = 0;
    let backgroundDrawn = false;
    function paint(ms: number) {
      if (!backgroundDrawn) {
        drawScene(ctx, poster, ms, animate);
        backgroundDrawn = true;
      } else if (animate) {
        drawPhoto(ctx, poster, ms, true);
      }
      poster.lines.forEach((line, i) => {
        const progress = animate ? reveal(ms, line.delay) : 1;
        if (animate && reveal(lastPaint, line.delay) === 1) return;
        const { style } = captions[i]!;
        style.opacity = String(progress);
        style.transform = animate ? `translateY(${(1 - progress) * 42 / 10.8}cqw)` : "none";
      });
      lastPaint = ms;
    }
    function tick(now: number) {
      const ms = Math.min(DURATION, Math.max(0, now - start));
      if (ms - lastPaint >= 1000 / 30 || ms === DURATION) paint(ms);
      if (ms < DURATION) frame = requestAnimationFrame(tick);
      else onEnd();
    }
    if (!playing) {
      paint(DURATION);
      return;
    }
    paint(0);
    frame = requestAnimationFrame(tick);
    motionQuery.addEventListener("change", onEnd);
    return () => {
      cancelAnimationFrame(frame);
      motionQuery.removeEventListener("change", onEnd);
    };
  }, [poster, playing, onEnd]);

  return (
    <figure ref={ref} className="wrapped-poster" role="img" aria-label={text}>
      <canvas width="1080" height="1350" />
      {poster.lines.map((line, i) => (
        <span key={i} style={{
          left: line.right ? undefined : `${line.x / 10.8}%`,
          right: line.right ? `${(1080 - line.x) / 10.8}%` : undefined,
          top: `${(line.y - line.size / 2) / 13.5}%`,
          fontSize: `${line.size / 10.8}cqw`,
          fontWeight: line.weight,
          color: line.color,
        }}>{line.text}</span>
      ))}
    </figure>
  );
}

function ReadyPreview({ preview, text, card, photo }: {
  preview: Extract<Preview, { status: "ready" }>; text: string; card: WrappedCard; photo: WrappedPhoto | null;
}) {
  const [playing, setPlaying] = useState(() => !matchMedia("(prefers-reduced-motion: reduce)").matches);
  const finishPlayback = useCallback(() => setPlaying(false), []);
  const [video, setVideo] = useState<File | "recording" | null>(null);
  const [error, setError] = useState("");
  const [url, setUrl] = useState("");
  const recording = useRef<AbortController | null>(null);
  const file = video instanceof File ? video : preview.png;
  const isVideo = file !== preview.png;
  const canShare = navigator.canShare?.({ files: [file] });
  useEffect(() => () => recording.current?.abort(), []);
  useLayoutEffect(() => {
    const href = URL.createObjectURL(file);
    setUrl(href);
    return () => URL.revokeObjectURL(href);
  }, [file]);

  async function createVideo() {
    const controller = new AbortController();
    recording.current = controller;
    finishPlayback();
    setError("");
    setVideo("recording");
    try {
      const result = await recordWrapped(card, photo, preview.png.name, controller.signal);
      setVideo(result);
    } catch {
      if (controller.signal.aborted) return;
      setError(t("WrappedSheet.couldNotRecordAVideoTryAgainOr"));
      setVideo(null);
    }
  }

  async function share() {
    setError("");
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        setError(t("WrappedSheet.downloadTheFileAndAttachItToYour"));
      }
    }
  }

  return (
    <>
      <PosterView poster={preview.poster} text={text} playing={playing} onEnd={finishPlayback} />
      {error && <p role="alert">{error}</p>}
      <div className="wrapped-actions flex flex-wrap gap-2">
        <button type="button" className="wrapped-link wrapped-play" onClick={() => setPlaying(!playing)}
          aria-label={playing ? t("WrappedSheet.stopAnimation") : t("WrappedSheet.playAnimation")}>
          <Icon name={playing ? "stop" : "play"} />
        </button>
        {canShare && (
          <button className="sheet-primary-btn" type="button" onClick={share} disabled={video === "recording"}>
            <Icon name="upload" size={20} /> {isVideo ? t("WrappedSheet.shareVideo") : t("WrappedSheet.shareCard")}
          </button>
        )}
        <a className={canShare ? "wrapped-link" : "sheet-primary-btn"} href={url} download={file.name}>
          <Icon name="download" size={18} /> {isVideo ? t("WrappedSheet.downloadVideo") : t("WrappedSheet.downloadPNG")}
        </a>
        {videoFormat() && (
          <button className="wrapped-link" type="button" disabled={video === "recording"}
            onClick={isVideo ? () => setVideo(null) : createVideo}>
            {isVideo ? t("WrappedSheet.backToPNG") : video === "recording" ? t("WrappedSheet.recording") : t("WrappedSheet.createVideo")}
          </button>
        )}
      </div>
    </>
  );
}

export default function WrappedSheet({ card, photo, onClose }: Props) {
  const [withPhoto, setWithPhoto] = useState(true);
  const [preview, setPreview] = useState<Preview>({ status: "loading" });
  useEffect(() => {
    if (preview.status !== "ready") return;
    return () => disposePoster(preview.poster);
  }, [preview]);
  useEffect(() => {
    let disposed = false;
    renderPhoto(card, withPhoto ? photo : null).then((result) => {
      if (disposed) {
        disposePoster(result.poster);
        return;
      }
      setPreview({ status: "ready", ...result });
    }).catch(() => {
      if (!disposed) setPreview({ status: "failed" });
    });
    return () => { disposed = true; };
  }, [card, withPhoto, photo]);

  const telegramUrl = new URL("https://t.me/share/url");
  telegramUrl.searchParams.set("url", window.location.origin + "/");
  telegramUrl.searchParams.set("text", card.text);

  return (
    <Sheet open focusOnOpen title={t("WrappedSheet.highlights")} onClose={onClose}
      leftAction={<button type="button" className="sheet-nav-btn left" onClick={onClose}>{t("WrappedSheet.close")}</button>}
      rightAction={<button type="button" className="sheet-nav-btn right" onClick={() => {
        setPreview({ status: "loading" });
        setWithPhoto(!withPhoto);
      }}>{withPhoto ? t("WrappedSheet.withoutPhoto") : t("WrappedSheet.withPhoto")}</button>}
    >
      <div className="wrapped-preview grid grid-cols-1 gap-1.5">
        {preview.status === "ready" ? (
          <ReadyPreview preview={preview} text={card.text} card={card} photo={withPhoto ? photo : null} />
        ) : preview.status === "loading" ? (
          <div className="wrapped-loading" role="status">{t("WrappedSheet.preparingYourCard")}</div>
        ) : (
          <>
            <p role="alert">{t("WrappedSheet.couldNotCreateTheImage")} {withPhoto ? t("WrappedSheet.tryWithoutAPhotoOrShareYourHighlights") : t("WrappedSheet.youCanShareYourHighlightsAsText")}</p>
            <p className="wrapped-text">{card.text}</p>
          </>
        )}
        <TelegramLink className="wrapped-link" href={telegramUrl.href}>
          <TelegramIcon /> {t("WrappedSheet.sendTextViaTelegram")}
        </TelegramLink>
      </div>
    </Sheet>
  );
}
