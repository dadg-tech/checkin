import { DURATION, drawFrame, preparePoster, type WrappedPhoto } from "./draw-wrapped.ts";
import type { WrappedCard } from "./wrapped.ts";

const FPS = 24;
const formats = ["video/mp4;codecs=avc1.42001f", "video/mp4", "video/webm;codecs=vp8", "video/webm"];

export function videoFormat() {
  if (!HTMLCanvasElement.prototype.captureStream || !window.MediaRecorder?.isTypeSupported) return;
  return formats.find((type) => MediaRecorder.isTypeSupported(type));
}

export async function recordWrapped(card: WrappedCard, photo: WrappedPhoto | null, filename: string, signal: AbortSignal): Promise<File> {
  const mimeType = videoFormat();
  if (!mimeType || document.hidden || signal.aborted) throw new Error("Recording unavailable");
  const poster = await preparePoster(card, photo, "story");
  const motion = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const canvas = Object.assign(document.createElement("canvas"), { width: 540, height: 960 });
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.scale(0.5, 0.5);
  drawFrame(ctx, poster, 0, motion);
  const stream = canvas.captureStream(FPS);
  let frame = 0;
  let timeout: number | undefined;
  const listeners = new AbortController();
  try {
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_000_000 });
    const chunks: Blob[] = [];
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error("Recording interrupted"));
      const options = { signal: listeners.signal };
      signal.addEventListener("abort", fail, options);
      document.addEventListener("visibilitychange", () => { if (document.hidden) fail(); }, options);
      timeout = window.setTimeout(fail, DURATION + 3500);
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = fail;
      let complete = false;
      recorder.onstop = () => complete && chunks.length ? resolve() : fail();
      recorder.start();

      const start = performance.now();
      let nextFrame = 0;
      const tick = (now: number) => {
        if (recorder.state !== "recording") return fail();
        const elapsed = now - start;
        if (elapsed >= DURATION) {
          complete = true;
          recorder.stop();
          return;
        }
        if (elapsed >= nextFrame) {
          drawFrame(ctx, poster, elapsed, motion);
          nextFrame = (Math.floor(elapsed * FPS / 1000) + 1) * 1000 / FPS;
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    });
    const type = mimeType.startsWith("video/mp4") ? "video/mp4" : "video/webm";
    return new File(chunks, filename.replace(/\.png$/, type === "video/mp4" ? ".mp4" : ".webm"), { type });
  } finally {
    cancelAnimationFrame(frame);
    clearTimeout(timeout);
    listeners.abort();
    stream.getTracks().forEach((track) => track.stop());
  }
}
