import { createWorker, OEM, PSM, type Block, type Line, type Word, type Worker } from "tesseract.js";
import { simd } from "wasm-feature-detect";
import portableCore from "tesseract.js-core/tesseract-core-lstm.wasm.js?url&no-inline";
import simdCore from "tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url&no-inline";
import workerPath from "tesseract.js/dist/worker.min.js?url&no-inline";
import { extractStsFields, normalizeStsLabel, stsVinLabel } from "./sts-fields.ts";
import { normalizeVin } from "./vin.ts";

const maxSide = 1800;
const langPath = "/assets/sts-ocr-8741641";

async function prepareImage(file: File, signal: AbortSignal) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Cannot prepare document image");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    try {
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Cannot read document image")), "image/jpeg", 0.92);
      });
      return { blob, width: canvas.width, height: canvas.height };
    } finally {
      canvas.width = canvas.height = 0;
    }
  } finally {
    image.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

function textRows(blocks: Block[]) {
  const lines = blocks.flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines));
  const rows: { line: Line; words: Word[] }[] = [];
  for (const line of lines.sort((a, b) => a.bbox.y0 - b.bbox.y0)) {
    const previous = rows.at(-1);
    if (previous && Math.min(line.bbox.y1, previous.line.bbox.y1) - line.bbox.y0 > (line.bbox.y1 - line.bbox.y0) * 0.55) {
      previous.words.push(...line.words);
    } else {
      rows.push({ line, words: [...line.words] });
    }
  }
  return rows.map(({ words }) => {
    words.sort((a, b) => a.bbox.x0 - b.bbox.x0);
    return { words, text: words.map((word) => word.text).join(" ") };
  });
}

function vinRectangle(rows: ReturnType<typeof textRows>, width: number, height: number) {
  for (const [index, row] of rows.entries()) {
    const prefix = stsVinLabel.exec(normalizeStsLabel(row.text))?.[0];
    if (!prefix) continue;
    let offset = 0;
    const words = row.words.filter((word) => {
      offset += word.text.length + 1;
      return offset - 1 > prefix.length;
    });
    const candidate = words.length ? words : rows[index + 1]?.words ?? [];
    if (!/^[\p{L}\d\s-]{13,24}$/u.test(candidate.map((word) => word.text).join(" "))) continue;
    const left = Math.max(0, Math.min(...candidate.map((word) => word.bbox.x0)) - 6);
    const top = Math.max(0, Math.min(...candidate.map((word) => word.bbox.y0)) - 6);
    const right = Math.min(width, Math.max(...candidate.map((word) => word.bbox.x1)) + 6);
    const bottom = Math.min(height, Math.max(...candidate.map((word) => word.bbox.y1)) + 6);
    return { left, top, width: right - left, height: bottom - top };
  }
  return null;
}

type PreparedImage = Awaited<ReturnType<typeof prepareImage>>;

async function withImageOCR<T>(
  file: File,
  signal: AbortSignal,
  recognize: (worker: Worker, image: PreparedImage) => Promise<T>,
) {
  signal.throwIfAborted();
  let worker: Worker | undefined;
  let stopped = false;
  let rejectScan!: (error: unknown) => void;
  const failed = new Promise<never>((_, reject) => { rejectScan = reject; });
  const abort = () => rejectScan(signal.reason);
  signal.addEventListener("abort", abort, { once: true });

  try {
    const ready = simd().then((supportsSimd) => createWorker("eng+rus", OEM.LSTM_ONLY, {
      workerPath,
      corePath: supportsSimd ? simdCore : portableCore,
      langPath,
      workerBlobURL: false,
      cacheMethod: "none",
      errorHandler: rejectScan,
    })).then((initialized) => {
      // Initialization can complete after the form is closed or its timer expires.
      if (signal.aborted || stopped) void initialized.terminate();
      else worker = initialized;
      return initialized;
    });
    const [image, initialized] = await Promise.race([failed, Promise.all([prepareImage(file, signal), ready])]);
    return await Promise.race([failed, recognize(initialized, image)]);
  } finally {
    stopped = true;
    signal.removeEventListener("abort", abort);
    await worker?.terminate();
  }
}

export function scanSts(file: File, signal: AbortSignal) {
  return withImageOCR(file, signal, async (worker, image) => {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    const { data } = await worker.recognize(image.blob, {}, { blocks: true });
    const rows = textRows(data.blocks ?? []);
    const result = extractStsFields(rows.length ? rows.map((row) => row.text).join("\n") : data.text);
    const rectangle = vinRectangle(rows, image.width, image.height);
    if (rectangle) {
      await worker.reinitialize("eng", OEM.LSTM_ONLY);
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
        tessedit_char_whitelist: "ABCDEFGHJKLMNPRSTUVWXYZ0123456789",
      });
      const secondPass = await worker.recognize(image.blob, { rectangle });
      const vin = normalizeVin(secondPass.data.text.replace(/\s/g, ""));
      if (vin) result.vin = vin;
    }
    return result;
  });
}

export function scanDashboard(file: File, signal: AbortSignal) {
  return withImageOCR(file, signal, async (worker, image) => {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    const { data } = await worker.recognize(image.blob, {}, { blocks: true });
    const rows = textRows(data.blocks ?? []);
    return rows.length ? rows.map(row => row.text).join("\n") : data.text;
  });
}
