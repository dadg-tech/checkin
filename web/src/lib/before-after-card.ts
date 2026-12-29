const width = 1200;
const height = 900;
const margin = 32;
const photoHeight = 738;
export const beforeAfterPhotoAspect = (width - margin * 2) / photoHeight;

export function computeBeforeAfterLayout(width: number, _height: number, splitPercent: number) {
  const percent = Number.isNaN(splitPercent) ? 50 : Math.min(100, Math.max(0, splitPercent));
  const splitX = width * percent / 100;
  return { splitX, beforeClipWidth: splitX, afterStartX: splitX, handleX: splitX };
}

type CardOptions = {
  beforeImg: HTMLImageElement;
  afterImg: HTMLImageElement;
  splitPercent: number;
  title: string;
  carName?: string;
  dateLabel?: string;
};

export async function renderBeforeAfterCard({ beforeImg, afterImg, splitPercent, title, carName, dateLabel }: CardOptions) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx || !beforeImg.naturalWidth || !afterImg.naturalWidth) throw new Error("Фото не загрузились.");

    const photoWidth = width - margin * 2;
    const { splitX, beforeClipWidth, afterStartX } = computeBeforeAfterLayout(photoWidth, photoHeight, splitPercent);
    ctx.fillStyle = "#101722";
    ctx.fillRect(0, 0, width, height);

    function drawCover(image: HTMLImageElement, clipStart: number, clipWidth: number) {
      if (!ctx || !clipWidth) return;
      const scale = Math.max(photoWidth / image.naturalWidth, photoHeight / image.naturalHeight);
      const drawWidth = image.naturalWidth * scale;
      const drawHeight = image.naturalHeight * scale;
      ctx.save();
      ctx.beginPath();
      ctx.rect(margin + clipStart, margin, clipWidth, photoHeight);
      ctx.clip();
      ctx.drawImage(image, margin + (photoWidth - drawWidth) / 2, margin + (photoHeight - drawHeight) / 2, drawWidth, drawHeight);
      ctx.restore();
    }

    drawCover(beforeImg, 0, beforeClipWidth);
    drawCover(afterImg, afterStartX, photoWidth - afterStartX);
    if (splitX > 0 && splitX < photoWidth) {
      ctx.fillStyle = "rgba(255,255,255,.9)";
      ctx.fillRect(margin + splitX - 1, margin, 2, photoHeight);
    }

    ctx.textBaseline = "middle";
    ctx.font = "700 23px system-ui, sans-serif";
    function pill(label: string, align: "left" | "right") {
      if (!ctx) return;
      const pillWidth = ctx.measureText(label).width + 32;
      const x = align === "left" ? margin + 16 : width - margin - 16 - pillWidth;
      ctx.fillStyle = "rgba(16,23,34,.88)";
      ctx.beginPath();
      ctx.roundRect(x, margin + 16, pillWidth, 40, 20);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.fillText(label, x + 16, margin + 36);
    }
    if (splitX > 100) pill("ДО", "left");
    if (photoWidth - splitX > 145) pill("ПОСЛЕ", "right");

    ctx.fillStyle = "#172233";
    ctx.fillRect(margin, margin + photoHeight, photoWidth, height - margin - photoHeight);
    ctx.fillStyle = "#fff";
    ctx.font = "700 32px system-ui, sans-serif";
    ctx.fillText(title.replace(/\s+/g, " ").trim(), 52, 813, 890);
    ctx.font = "500 22px system-ui, sans-serif";
    ctx.fillStyle = "#c6d2e3";
    ctx.fillText([carName, dateLabel].filter(Boolean).join(" · "), 52, 855, 890);
    ctx.font = "700 24px system-ui, sans-serif";
    ctx.fillStyle = "#a9ccff";
    ctx.textAlign = "right";
    ctx.fillText("Чек-ин", width - 52, 855);

    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Не удалось создать PNG.");
    return new File([blob], "checkin-before-after.png", { type: "image/png" });
  } finally {
    canvas.width = canvas.height = 0;
  }
}
