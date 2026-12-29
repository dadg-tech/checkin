import { t } from "./i18n.ts";
import type { WrappedCard } from "./wrapped.ts";

export const DURATION = 6000;
const ink = "#ECEEF1";
const mute = "#9AA1AC";
const bg = "#111316";
const plaque = "#181B20";

export interface WrappedPhoto {
  url: string;
  focalY: number;
  custom?: boolean;
}

interface Line {
  text: string;
  x: number;
  y: number;
  size: number;
  color: string;
  weight: number;
  delay: number;
  right?: boolean;
}

interface Box { x: number; y: number; w: number; h: number }

export async function preparePoster(card: WrappedCard, photo: WrappedPhoto | null, format: "card" | "story" = "card") {
  const width = 1080;
  const height = format === "story" ? 1920 : 1350;
  const photoBox: Box = format === "story"
    ? { x: 0, y: 168, w: 1080, h: 607 }
    : { x: 0, y: 0, w: 1080, h: 607 };
  const background = Object.assign(document.createElement("canvas"), { width, height });
  let photoCanvas: HTMLCanvasElement | null = null;
  let completed = false;
  try {
    const ctx = background.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    if (format === "card") {
      ctx.fillStyle = plaque;
      ctx.fillRect(0, photoBox.h, width, height - photoBox.h);
    }

    const image = photo ? await loadImage(photo.url) : null;
    if (image) {
      photoCanvas = Object.assign(document.createElement("canvas"), { width: photoBox.w, height: photoBox.h });
      const shot = photoCanvas.getContext("2d");
      if (shot) paintPhoto(shot, image, photoBox.w, photoBox.h, photo?.custom === true, format);
    }

    await document.fonts.ready;
    const line = (text: string, x: number, y: number, size: number, maxWidth: number, color: string, delay: number, weight = 750, right = false): Line => {
      ctx.font = `${weight} ${size}px Manrope, sans-serif`;
      const fitted = Math.min(size, size * maxWidth / Math.max(1, ctx.measureText(text).width));
      return { text, x, y, size: fitted, color, weight, delay, right };
    };
    ctx.font = "750 36px Manrope, sans-serif";
    const letters = Array.from(card.title);
    let title = card.title;
    while (ctx.measureText(title).width > 620) {
      letters.pop();
      title = letters.join("").trimEnd() + "…";
    }
    const lines = format === "story"
      ? storyLines(card, title, line)
      : cardLines(card, title, line);
    completed = true;
    return { background, photo: photoCanvas, photoBox, lines, hasPhoto: photoCanvas !== null, width, height };
  } finally {
    if (!completed) {
      background.width = background.height = 0;
      if (photoCanvas) photoCanvas.width = photoCanvas.height = 0;
    }
  }
}

function cardLines(card: WrappedCard, title: string, line: LineFactory): Line[] {
  return [
    line(title, 56, 690, 36, 620, ink, 0, 700),
    line(card.period, 1024, 690, 32, 340, mute, 0, 650, true),
    line(card.hero.value, 56, 820, 112, 968, ink, 80, 800),
    line(card.comparison ?? card.hero.label, 56, 910, 36, 968, ink, 160, 600),
    ...card.metrics.flatMap((metric, i) => {
      const x = i % 2 === 0 ? 56 : 560;
      const y = 1040 + Math.floor(i / 2) * 120;
      const delay = 460 + 120 * i;
      return [
        line(metric.value, x, y, 52, 460, ink, delay),
        line(metric.label, x, y + 48, 28, 460, mute, delay, 600),
      ];
    }),
    line(t("draw-wrapped.checkIn"), 1024, 1296, 28, 320, mute, 0, 650, true),
  ];
}

function storyLines(card: WrappedCard, title: string, line: LineFactory): Line[] {
  return [
    line(card.period, 56, 88, 36, 700, mute, 0, 650),
    line(title, 1024, 88, 32, 360, ink, 0, 700, true),
    line(card.hero.value, 56, 900, 120, 968, ink, 80, 800),
    line(card.comparison ?? card.hero.label, 56, 1000, 40, 968, ink, 160, 600),
    ...card.metrics.flatMap((metric, i) => {
      const x = i % 2 === 0 ? 56 : 560;
      const y = 1160 + Math.floor(i / 2) * 150;
      const delay = 460 + 120 * i;
      return [
        line(metric.value, x, y, 56, 460, ink, delay),
        line(metric.label, x, y + 52, 30, 460, mute, delay, 600),
      ];
    }),
    line(t("draw-wrapped.checkIn"), 1024, 1840, 32, 320, mute, 0, 650, true),
  ];
}

type LineFactory = (text: string, x: number, y: number, size: number, maxWidth: number, color: string, delay: number, weight?: number, right?: boolean) => Line;

async function loadImage(url: string) {
  try {
    const image = new Image();
    if (/^https?:/i.test(url)) image.crossOrigin = "anonymous";
    image.src = url;
    await image.decode();
    return image.naturalWidth > 0 ? image : null;
  } catch {
    return null;
  }
}

function paintPhoto(ctx: CanvasRenderingContext2D, image: HTMLImageElement, w: number, h: number, custom: boolean, format: "card" | "story") {
  if (custom) {
    const target = w / h;
    const source = image.naturalWidth / image.naturalHeight;
    let sx = 0;
    let sy = 0;
    let sw = image.naturalWidth;
    let sh = image.naturalHeight;
    if (source > target) {
      sw = image.naturalHeight * target;
      sx = (image.naturalWidth - sw) / 2;
    } else {
      sh = image.naturalWidth / target;
      sy = (image.naturalHeight - sh) / 2;
    }
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, w, h);
    const fade = ctx.createLinearGradient(0, h * 0.6, 0, h);
    fade.addColorStop(0, "rgba(17,19,22,0)");
    fade.addColorStop(1, "rgba(17,19,22,0.85)");
    ctx.fillStyle = fade;
    ctx.fillRect(0, h * 0.6, w, h * 0.4);
  } else {
    const scale = Math.min(w / image.naturalWidth, h / image.naturalHeight);
    const dw = image.naturalWidth * scale;
    const dh = image.naturalHeight * scale;
    ctx.drawImage(image, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }
  const veil = format === "story" ? bg : plaque;
  const mask = ctx.createLinearGradient(0, 0, 0, h);
  if (format === "story") {
    mask.addColorStop(0, veil);
    mask.addColorStop(0.12, "rgba(17,19,22,0)");
    mask.addColorStop(0.88, "rgba(17,19,22,0)");
    mask.addColorStop(1, veil);
  } else {
    mask.addColorStop(0, "rgba(24,27,32,0)");
    mask.addColorStop(0.88, "rgba(24,27,32,0)");
    mask.addColorStop(1, veil);
  }
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, w, h);
}

export type Poster = Awaited<ReturnType<typeof preparePoster>>;

export function reveal(elapsed: number, delay: number) {
  return 1 - Math.pow(1 - Math.min(1, Math.max(0, (elapsed - delay) / 460)), 4);
}

function zoom(ms: number) {
  const t = Math.min(1, Math.max(0, ms / DURATION));
  return 0.04 * (1 - (1 - t) ** 3);
}

export function disposePoster(poster: Poster) {
  poster.background.width = poster.background.height = 0;
  if (poster.photo) poster.photo.width = poster.photo.height = 0;
}

export function drawPhoto(ctx: CanvasRenderingContext2D, poster: Poster, ms: number, motion = false, clearBox = true) {
  if (!poster.photo) return;
  const box = poster.photoBox;
  const scale = motion ? 1 + zoom(ms) : 1;
  ctx.save();
  ctx.beginPath();
  ctx.rect(box.x, box.y, box.w, box.h);
  ctx.clip();
  if (clearBox) {
    ctx.drawImage(poster.background, box.x, box.y, box.w, box.h, box.x, box.y, box.w, box.h);
  }
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.translate(-cx, -cy);
  ctx.drawImage(poster.photo, box.x, box.y);
  ctx.restore();
}

export function drawScene(ctx: CanvasRenderingContext2D, poster: Poster, ms: number, motion = false) {
  ctx.drawImage(poster.background, 0, 0);
  drawPhoto(ctx, poster, ms, motion, false);
}

export function drawFrame(ctx: CanvasRenderingContext2D, poster: Poster, ms: number, motion = false) {
  drawScene(ctx, poster, ms, motion);
  ctx.save();
  ctx.textBaseline = "middle";
  for (const line of poster.lines) {
    const progress = motion ? reveal(ms, line.delay) : 1;
    ctx.globalAlpha = progress;
    ctx.fillStyle = line.color;
    ctx.font = `${line.weight} ${line.size}px Manrope, sans-serif`;
    ctx.textAlign = line.right ? "right" : "left";
    ctx.fillText(line.text, line.x, line.y + (motion ? (1 - progress) * 42 : 0));
  }
  ctx.restore();
}
