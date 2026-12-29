import { unzipSync, zipSync, type UnzipFileInfo, type Unzipped } from "fflate";

export type FflateWorkerRequest =
  | { kind: "zip"; files: Record<string, Uint8Array>; level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 }
  | { kind: "unzipWorkbook"; data: Uint8Array };

export type FflateWorkerResponse =
  | { ok: true; kind: "zip"; data: Uint8Array<ArrayBuffer> }
  | { ok: true; kind: "unzipWorkbook"; files: Unzipped }
  | { ok: false; code: "oversized" | "badFile" | "error"; message: string };

function createWorkbookFilter() {
  let remaining = 16 * 1024 * 1024;
  let entries = 0;
  const selected = new Set<string>();
  return ({ name, originalSize, size }: UnzipFileInfo) => {
    if (++entries > 512) throw new Error("OVERSIZED");
    if (!/^xl\/(?:workbook|sharedStrings|worksheets\/sheet\d+)\.xml$/.test(name)) return false;
    if (selected.has(name)) throw new Error("BAD_FILE");
    selected.add(name);
    remaining -= Math.max(originalSize, size);
    if (!Number.isSafeInteger(remaining) || remaining < 0 || selected.size > 10) throw new Error("OVERSIZED");
    return true;
  };
}

self.onmessage = (event: MessageEvent<FflateWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.kind === "zip") {
      const data = req.level !== undefined ? zipSync(req.files, { level: req.level }) : zipSync(req.files);
      const response: FflateWorkerResponse = { ok: true, kind: "zip", data };
      self.postMessage(response, { transfer: [data.buffer] });
      return;
    }
    const files = unzipSync(req.data, { filter: createWorkbookFilter() });
    const buffers = new Set<ArrayBuffer>();
    for (const value of Object.values(files)) {
      if (value.buffer instanceof ArrayBuffer) buffers.add(value.buffer);
    }
    const response: FflateWorkerResponse = { ok: true, kind: "unzipWorkbook", files };
    self.postMessage(response, { transfer: Array.from(buffers) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = message === "OVERSIZED" ? "oversized" : message === "BAD_FILE" ? "badFile" : "error";
    const response: FflateWorkerResponse = { ok: false, code, message };
    self.postMessage(response);
  }
};
