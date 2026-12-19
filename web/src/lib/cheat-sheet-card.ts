import type { CarCheatSheet } from "@shared/types";
import type { CheatSheetContext } from "./cheat-sheet-cache.ts";
import {
  batteryTypeLabels,
  cheatSheetTireSeasonLabels,
} from "./cheat-sheet.ts";
import { todayIso } from "./date.ts";

export type CheatSheetCardGroupId = "fluids" | "wheels" | "wipers" | "battery" | "bulbs";

export interface CheatSheetCardEntry {
  label: string;
  value: string;
}

export interface CheatSheetCardGroup {
  id: CheatSheetCardGroupId;
  title: string;
  accent: string;
  entries: CheatSheetCardEntry[];
}

export interface CheatSheetCardMetaItem {
  label: string;
  value: string;
}

export interface CheatSheetCardModel {
  title: string;
  meta: CheatSheetCardMetaItem[];
  groups: CheatSheetCardGroup[];
  generatedDate: string;
  filename: string;
}

export type CheatSheetCardExportResult =
  | { status: "shared" }
  | { status: "downloaded" }
  | { status: "cancelled" };

function entries(pairs: [label: string, value: string][]): CheatSheetCardEntry[] {
  return pairs.map(([label, value]) => ({ label, value: value.trim() })).filter(({ value }) => value);
}

export function buildCheatSheetCardModel({
  carName,
  sheet,
  context,
  now,
}: {
  carName: string;
  sheet: CarCheatSheet;
  context: CheatSheetContext;
  now?: Date;
}): CheatSheetCardModel {
  const { fluids, wheels, wipers, battery, bulbs } = sheet;
  const tireSize = context.activeTireSize.trim();
  const season = context.activeTireSeason && cheatSheetTireSeasonLabels[context.activeTireSeason];
  const torque = wheels.lugTorqueNm.trim();
  const hasTorqueUnit = /[nн][\s·⋅*×.-]*[mм](?!\p{L})/iu.test(torque);
  const groups: CheatSheetCardGroup[] = [
    {
      id: "fluids", title: "Масло и жидкости", accent: "#f59e0b",
      entries: entries([
        ["Масло ДВС", fluids.engineOil],
        ["КПП", fluids.transmission],
        ["Антифриз", fluids.coolant],
        ["Тормозная жидкость", fluids.brakeFluid],
      ]),
    },
    {
      id: "wheels", title: "Шины и давление", accent: "#38bdf8",
      entries: entries([
        ["Размер шин", tireSize && season ? `${tireSize} (${season})` : tireSize],
        ["Давление, перед", wheels.pressureFront],
        ["Давление, зад", wheels.pressureRear],
        ["Давление с нагрузкой", wheels.pressureLoaded],
        ["Момент затяжки", torque && !hasTorqueUnit ? `${torque} Н·м` : torque],
        ["Болты / гайки", wheels.fasteners],
      ]),
    },
    {
      id: "wipers", title: "Дворники", accent: "#34d399",
      entries: entries([
        ["Водитель", wipers.driver],
        ["Пассажир", wipers.passenger],
        ["Задний", wipers.rear],
        ["Крепление", wipers.mount],
      ]),
    },
    {
      id: "battery", title: "Аккумулятор", accent: "#a78bfa",
      entries: entries([
        ["Ёмкость, А·ч", battery.capacityAh],
        ["Пусковой ток (CCA), А", battery.cca],
        ["Тип", batteryTypeLabels[battery.type] ?? ""],
        ["Полярность", battery.polarity],
        ["Габариты", battery.dimensions],
      ]),
    },
    {
      id: "bulbs", title: "Лампы", accent: "#fb7185",
      entries: entries([
        ["Ближний", bulbs.lowBeam],
        ["Дальний", bulbs.highBeam],
        ["ПТФ", bulbs.fog],
        ["Габариты / поворотники", bulbs.turnSignal],
      ]),
    },
  ];
  const slug = carName.normalize("NFC").toLowerCase()
    .replace(/\p{Script=Latin}/gu, (letter) => letter.normalize("NFD").replace(/\p{M}/gu, ""))
    .replace(/[^a-zа-яё0-9]+/g, "-").replace(/^-+/, "").slice(0, 64).replace(/-+$/, "");

  return {
    title: carName.trim() || "Автомобиль",
    meta: entries([
      ["Госномер", context.plate],
      ["Двигатель", context.engine],
      ["VIN", context.vin],
    ]),
    groups: groups.filter(({ entries }) => entries.length > 0),
    generatedDate: todayIso(now).split("-").reverse().join("."),
    filename: slug ? `checkin-cheatsheet-${slug}.png` : "checkin-cheatsheet.png",
  };
}

const WIDTH = 1080;
const HEIGHT = 1920;
const MARGIN = 56;
const CONTENT_WIDTH = WIDTH - 2 * MARGIN;
const PANEL_PADDING = 28;
const COLUMN_GAP = 36;
const PANEL_GAP = 18;
const INK = "#f6f8fc";
const MUTED = "#99a2b2";
const HAIRLINE = "rgba(215, 234, 255, 0.10)";

function font(ctx: CanvasRenderingContext2D, size: number, weight: number) {
  ctx.font = `${weight} ${size}px Manrope, "Segoe UI", sans-serif`;
}

function valueFont(ctx: CanvasRenderingContext2D, density: number) {
  ctx.font = `700 ${28 * density}px "SF Mono", Menlo, Consolas, monospace`;
}

function line(ctx: CanvasRenderingContext2D, x: number, y: number, toX: number, toY: number) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(toX, toY);
  ctx.stroke();
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
  ctx.fill();
}

function fittingPrefix(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  const chars = Array.from(text);
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (ctx.measureText(chars.slice(0, mid).join("")).width <= width) low = mid;
    else high = mid - 1;
  }
  return chars.slice(0, low).join("");
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  return `${fittingPrefix(ctx, text, width - ctx.measureText("…").width).trimEnd()}…`;
}

function valueLines(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const value = text.replace(/\s+/g, " ");
  if (ctx.measureText(value).width <= width) return [value];
  const prefix = fittingPrefix(ctx, value, width);
  const boundary = prefix.lastIndexOf(" ");
  const head = boundary > 0 && value[prefix.length] !== " " ? prefix.slice(0, boundary) : prefix;
  return [head, ellipsize(ctx, value.slice(head.length).trimStart(), width)];
}

function drawBackground(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = "#07090d";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const cyan = ctx.createRadialGradient(280, 100, 0, 280, 100, 870);
  cyan.addColorStop(0, "rgba(56, 189, 248, 0.11)");
  cyan.addColorStop(1, "rgba(56, 189, 248, 0)");
  ctx.fillStyle = cyan;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const amber = ctx.createRadialGradient(WIDTH, HEIGHT, 0, WIDTH, HEIGHT, 800);
  amber.addColorStop(0, "rgba(245, 158, 11, 0.05)");
  amber.addColorStop(1, "rgba(245, 158, 11, 0)");
  ctx.fillStyle = amber;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  ctx.strokeStyle = "rgba(215, 234, 255, 0.03)";
  for (let x = MARGIN; x < WIDTH; x += 44) line(ctx, x + 0.5, 0, x + 0.5, HEIGHT);
  for (let y = 32; y < HEIGHT; y += 44) line(ctx, 0, y + 0.5, WIDTH, y + 0.5);
}

function drawHeader(ctx: CanvasRenderingContext2D, model: CheatSheetCardModel): number {
  ctx.fillStyle = "rgba(56, 189, 248, 0.16)";
  roundedRect(ctx, MARGIN, 260, 24, 24, 12);
  ctx.fillStyle = "#38bdf8";
  roundedRect(ctx, MARGIN + 7, 267, 10, 10, 5);
  const caption = "ЧЕК-ИН · ОФЛАЙН-ШПАРГАЛКА";
  font(ctx, 21, 800);
  ctx.fillText(caption, MARGIN + 38, 272);
  ctx.strokeStyle = HAIRLINE;
  line(ctx, MARGIN + 62 + ctx.measureText(caption).width, 272, WIDTH - MARGIN, 272);

  font(ctx, 54, 800);
  const title = model.title.replace(/\s+/g, " ");
  const titleWidth = ctx.measureText(title).width;
  if (titleWidth > CONTENT_WIDTH) font(ctx, Math.max(34, 54 * CONTENT_WIDTH / titleWidth), 800);
  ctx.fillStyle = INK;
  ctx.fillText(ellipsize(ctx, title, CONTENT_WIDTH), MARGIN, 336);

  if (!model.meta.length) return 390;
  const gap = 12;
  const chipHeight = 46;
  const rowStep = 58;
  let x = MARGIN;
  let y = 382;
  for (const item of model.meta) {
    font(ctx, 17, 650);
    const labelWidth = ctx.measureText(item.label).width;
    font(ctx, 21, 750);
    const value = ellipsize(ctx, item.value, CONTENT_WIDTH - labelWidth - 42);
    const width = Math.min(CONTENT_WIDTH, labelWidth + ctx.measureText(value).width + 42);
    if (x > MARGIN && x + width > MARGIN + CONTENT_WIDTH) {
      x = MARGIN;
      y += rowStep;
    }
    ctx.fillStyle = "#11151e";
    roundedRect(ctx, x, y, width, chipHeight, chipHeight / 2);
    ctx.strokeStyle = HAIRLINE;
    ctx.stroke();

    ctx.fillStyle = MUTED;
    font(ctx, 17, 650);
    ctx.fillText(item.label, x + 16, y + chipHeight / 2);
    ctx.fillStyle = INK;
    font(ctx, 21, 750);
    ctx.fillText(value, x + 26 + labelWidth, y + chipHeight / 2);
    x += width + gap;
  }
  return y + chipHeight + 28;
}

function groupRows(entries: CheatSheetCardEntry[]): CheatSheetCardEntry[][] {
  const rows: CheatSheetCardEntry[][] = [];
  let pair: CheatSheetCardEntry[] = [];
  for (const entry of entries) {
    if ([...entry.value].length > 24) {
      if (pair.length) rows.push(pair);
      rows.push([entry]);
      pair = [];
    } else {
      pair.push(entry);
      if (pair.length === 2) {
        rows.push(pair);
        pair = [];
      }
    }
  }
  if (pair.length) rows.push(pair);
  return rows;
}

function layoutPanels(ctx: CanvasRenderingContext2D, groups: CheatSheetCardGroup[], density: number) {
  const innerWidth = CONTENT_WIDTH - PANEL_PADDING * 2;
  valueFont(ctx, density);
  return groups.map((group) => {
    const rows = groupRows(group.entries).map((row) => {
      const columnWidth = (innerWidth - (row.length - 1) * COLUMN_GAP) / row.length;
      const cells = row.map((entry, index) => ({
        label: entry.label,
        lines: valueLines(ctx, entry.value, columnWidth),
        x: MARGIN + PANEL_PADDING + index * (columnWidth + COLUMN_GAP),
      }));
      const height = (39 + 31 * Math.max(...cells.map((cell) => cell.lines.length))) * density;
      return { cells, height };
    });
    const height = 66 * density + rows.reduce((sum, row) => sum + row.height, 0);
    return { group, rows, height };
  });
}

function drawPanels(ctx: CanvasRenderingContext2D, groups: CheatSheetCardGroup[], top: number) {
  const natural = layoutPanels(ctx, groups, 1);
  const total = natural.reduce((sum, panel) => sum + panel.height + PANEL_GAP, 0);
  const density = Math.min(1, (1790 - top) / total);
  // Wrapping uses the smaller font at the same column widths, so it can only save space.
  const panels = density === 1 ? natural : layoutPanels(ctx, groups, density);
  const left = MARGIN + PANEL_PADDING;
  const right = WIDTH - left;
  ctx.lineWidth = 1.5;

  for (const { group, rows, height } of panels) {
    const surface = ctx.createLinearGradient(0, top, 0, top + height);
    surface.addColorStop(0, "#11151e");
    surface.addColorStop(1, "#0d1119");
    ctx.fillStyle = surface;
    roundedRect(ctx, MARGIN, top, CONTENT_WIDTH, height, 28);
    ctx.strokeStyle = "rgba(215, 234, 255, 0.12)";
    ctx.stroke();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
    line(ctx, left, top + 2, right, top + 2);

    ctx.fillStyle = group.accent;
    roundedRect(ctx, left, top + 26 * density, 24, 8 * density, 4 * density);
    font(ctx, 22 * density, 800);
    ctx.letterSpacing = "1.4px";
    ctx.fillText(group.title.toUpperCase(), left + 39, top + 30 * density);
    ctx.letterSpacing = "0px";

    let rowY = top + 53 * density;
    for (const row of rows) {
      ctx.strokeStyle = HAIRLINE;
      line(ctx, left, rowY, right, rowY);
      if (row.cells.length === 2) {
        line(ctx, WIDTH / 2, rowY + 12 * density, WIDTH / 2, rowY + row.height - 12 * density);
      }
      for (const cell of row.cells) {
        font(ctx, 21 * density, 650);
        ctx.fillStyle = MUTED;
        ctx.fillText(cell.label, cell.x, rowY + 20 * density);
        valueFont(ctx, density);
        ctx.fillStyle = INK;
        cell.lines.forEach((value, index) => {
          ctx.fillText(value, cell.x, rowY + (47 + index * 31) * density);
        });
      }
      rowY += row.height;
    }
    top += height + PANEL_GAP * density;
  }
}

export async function renderCheatSheetCardCanvas(model: CheatSheetCardModel): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Не удалось создать холст карточки");

  if (typeof document !== "undefined" && document.fonts) {
    if (typeof document.fonts.load === "function") {
      await document.fonts.load("800 28px Manrope", "Чек-ин Check-in").catch(() => []);
    }
    await document.fonts.ready?.catch?.(() => {});
  }
  ctx.textBaseline = "middle";
  drawBackground(ctx);
  const panelTop = drawHeader(ctx, model);
  drawPanels(ctx, model.groups, panelTop);

  ctx.strokeStyle = HAIRLINE;
  line(ctx, MARGIN, 1848, WIDTH - MARGIN, 1848);
  ctx.fillStyle = MUTED;
  font(ctx, 20, 650);
  ctx.fillText("Чек-ин · офлайн на устройстве", MARGIN, 1881);
  ctx.textAlign = "right";
  ctx.fillText(model.generatedDate, WIDTH - MARGIN, 1881);
  return canvas;
}

export async function renderCheatSheetCardPng(model: CheatSheetCardModel): Promise<File> {
  const canvas = await renderCheatSheetCardCanvas(model);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((png) => {
      if (png) resolve(png);
      else reject(new Error("Не удалось создать PNG"));
    }, "image/png");
  });
  return new File([blob], model.filename, { type: "image/png" });
}

export async function exportCheatSheetCard(
  file: File,
  title: string,
  signal?: AbortSignal,
): Promise<CheatSheetCardExportResult> {
  if (signal?.aborted) return { status: "cancelled" };
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title });
        return { status: "shared" };
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return { status: "cancelled" };
    }
  }
  if (signal?.aborted) return { status: "cancelled" };

  const link = document.createElement("a");
  const url = URL.createObjectURL(file);
  try {
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return { status: "downloaded" };
}
