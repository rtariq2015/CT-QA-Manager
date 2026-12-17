import type { PDFWorker } from "pdfjs-dist";
import type { DocumentInitParameters } from "pdfjs-dist/types/src/display/api";

interface SharedWorker {
  worker: PDFWorker;
  opened: number;
  users: number;
}
const READS_PER_WORKER = 250;
let shared: SharedWorker | undefined;

/**
 * Opens one local PDF. Starting PDF.js costs more than reading a report, so files share a
 * worker. Always call `close`; after a failed read the next file gets a new worker.
 */
export async function openPdf(
  data: Uint8Array,
  options: Pick<DocumentInitParameters, "stopAtErrors" | "verbosity"> = {},
) {
  const pdfjs = await import("pdfjs-dist");
  const { default: workerUrl } = await import("./qa-pdf-worker");
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  if (!shared || shared.worker.destroyed)
    shared = { worker: new pdfjs.PDFWorker(), opened: 0, users: 0 };
  const mine = shared;
  mine.users++;
  if (++mine.opened >= READS_PER_WORKER) shared = undefined;
  // PDF.js transfers its input, so callers pass bytes they no longer need.
  const task = pdfjs.getDocument({ ...options, data, worker: mine.worker });
  let closing: Promise<void> | undefined;
  const stop = async (failed: boolean) => {
    if (failed && shared === mine) shared = undefined;
    try {
      await task.destroy();
    } finally {
      // Another file may still be using a replaced worker; the last one stops it.
      if (--mine.users === 0 && shared !== mine) mine.worker.destroy();
    }
  };
  return { pdfjs, task, close: (failed: boolean) => (closing ??= stop(failed)) };
}

export async function sha256Hex(bytes: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
