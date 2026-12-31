import { unzipSync, zipSync, type UnzipFileInfo, type Unzipped } from "fflate";
import type { FflateWorkerRequest, FflateWorkerResponse } from "./fflate-worker.ts";

export type ZipLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function runInWorker(req: FflateWorkerRequest): Promise<FflateWorkerResponse> | null {
  if (typeof Worker === "undefined") return null;
  let worker: Worker;
  try {
    worker = new Worker(new URL("./fflate-worker.ts", import.meta.url), { type: "module" });
  } catch {
    return null;
  }
  return new Promise<FflateWorkerResponse>((resolve, reject) => {
    const cleanup = () => {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    };
    worker.onmessage = (event: MessageEvent<FflateWorkerResponse>) => {
      cleanup();
      resolve(event.data);
    };
    worker.onerror = (event) => {
      cleanup();
      reject(new Error(event.message || "Worker error"));
    };
    worker.onmessageerror = () => {
      cleanup();
      reject(new Error("Worker message error"));
    };
    try {
      worker.postMessage(req);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export async function zipOffMainThread(
  files: Record<string, Uint8Array>,
  level?: ZipLevel,
): Promise<Uint8Array> {
  const pending = runInWorker({ kind: "zip", files, level });
  if (pending) {
    try {
      const response = await pending;
      if (response.ok && response.kind === "zip") return response.data;
    } catch {
      // Fall back to main-thread zipSync if worker loading is unavailable.
    }
  }
  await yieldToMain();
  return level !== undefined ? zipSync(files, { level }) : zipSync(files);
}

export async function unzipWorkbookOffMainThread(
  data: Uint8Array,
  createFilter: () => (info: UnzipFileInfo) => boolean,
  oversizedMessage: string,
  badFileMessage: string,
): Promise<Unzipped> {
  const pending = runInWorker({ kind: "unzipWorkbook", data });
  if (pending) {
    try {
      const response = await pending;
      if (response.ok && response.kind === "unzipWorkbook") return response.files;
      if (!response.ok) {
        if (response.code === "oversized") throw new Error(oversizedMessage);
        throw new Error(badFileMessage);
      }
    } catch (error) {
      if (error instanceof Error && (error.message === oversizedMessage || error.message === badFileMessage)) {
        throw error;
      }
      // Fall back to main-thread unzipSync if worker loading is unavailable.
    }
  }
  await yieldToMain();
  try {
    return unzipSync(data, { filter: createFilter() });
  } catch (error) {
    if (error instanceof Error && error.message === oversizedMessage) throw error;
    throw new Error(badFileMessage);
  }
}
