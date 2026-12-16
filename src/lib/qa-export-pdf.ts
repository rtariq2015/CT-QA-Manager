import type { Report } from "./qa-data";

export type PdfExportReason =
  | "unavailable"
  | "read-failed"
  | "empty"
  | "not-pdf"
  | "invalid-pdf"
  | "digest-mismatch"
  | "digest-unverifiable"
  | "aborted";
export class ExportPdfError extends Error {
  constructor(readonly reason: PdfExportReason) {
    super(reason);
  }
}

function trimPdfWhitespace(value: string): string {
  let end = value.length;
  while (end && [0, 9, 10, 12, 13, 32].includes(value.charCodeAt(end - 1))) end--;
  return value.slice(0, end);
}

/** User-initiated local export only. Does not extract/report clinical text. */
export async function readExportPdf(
  report: Report,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; verification: string }> {
  if (!report.originalUrl) throw new ExportPdfError("unavailable");
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const response = await fetch(report.originalUrl);
    if (!response.ok) throw new Error("Unsuccessful response");
    if (response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "text/html")
      throw new ExportPdfError("not-pdf");
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    if (error instanceof ExportPdfError) throw error;
    throw new ExportPdfError("read-failed");
  }
  return verifyExportPdfBytes(bytes, report.contentDigest);
}

/** Local byte verification only; no URL access or clinical interpretation. */
export async function verifyExportPdfBytes(
  input: Uint8Array,
  expectedDigest?: string,
  options: { signal?: AbortSignal } = {},
): Promise<{ bytes: Uint8Array<ArrayBuffer>; verification: string }> {
  const check = () => {
    if (options.signal?.aborted) throw new ExportPdfError("aborted");
  };
  check();
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const proto = Object.getPrototypeOf(Uint8Array.prototype);
    if (
      Reflect.apply(Object.getOwnPropertyDescriptor(proto, Symbol.toStringTag)!.get!, input, []) !==
      "Uint8Array"
    )
      throw new Error();
    const length = Reflect.apply(
      Object.getOwnPropertyDescriptor(proto, "byteLength")!.get!,
      input,
      [],
    ) as number;
    const buffer = Reflect.apply(Object.getOwnPropertyDescriptor(proto, "buffer")!.get!, input, []);
    Reflect.apply(
      Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")!.get!,
      buffer,
      [],
    );
    const resizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "resizable")?.get;
    if (resizable && Reflect.apply(resizable, buffer, [])) throw new Error();
    bytes = new Uint8Array(length);
    Uint8Array.prototype.set.call(bytes, input);
  } catch {
    throw new ExportPdfError("invalid-pdf");
  }
  if (!bytes.length) throw new ExportPdfError("empty");
  const header = new TextDecoder("latin1").decode(bytes.subarray(0, 16));
  const tail = new TextDecoder("latin1").decode(bytes.subarray(Math.max(0, bytes.length - 1024)));
  if (!/^%PDF-[12]\.\d/.test(header)) throw new ExportPdfError("not-pdf");
  const trailer = trimPdfWhitespace(tail);
  if (!/%%EOF$/.test(trailer)) throw new ExportPdfError("invalid-pdf");
  const start = /startxref\s+(\d+)\s+%%EOF$/.exec(trailer);
  const offset = start ? Number(start[1]) : NaN;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= bytes.length)
    throw new ExportPdfError("invalid-pdf");
  const xref = new TextDecoder("latin1").decode(bytes.subarray(offset, offset + 4096));
  // Reject a broken final xref pointer instead of relying on reader repair.
  // Both classic tables and PDF cross-reference stream objects are supported.
  if (!/^xref\s/.test(xref) && !/^\d+\s+\d+\s+obj\b[\s\S]*?\/Type\s*\/XRef\b/.test(xref))
    throw new ExportPdfError("invalid-pdf");
  let verification = "PDF structure checked; no stored digest available";
  if (expectedDigest !== undefined) {
    if (typeof expectedDigest !== "string" || !/^[a-f0-9]{64}$/.test(expectedDigest))
      throw new ExportPdfError("digest-unverifiable");
    let digest: string;
    try {
      digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    } catch {
      throw new ExportPdfError("digest-unverifiable");
    }
    check();
    if (digest !== expectedDigest) throw new ExportPdfError("digest-mismatch");
    verification = "PDF structure checked; stored SHA-256 matched";
  }
  try {
    const pdfjs = await import("pdfjs-dist");
    check();
    const { default: workerUrl } = await import("./qa-pdf-worker");
    check();
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    // PDF.js may transfer/detach its input. Keep the exact exported bytes intact.
    const task = pdfjs.getDocument({
      data: bytes.slice(),
      stopAtErrors: true,
      verbosity: pdfjs.VerbosityLevel.ERRORS,
    });
    const abort = () => {
      void task.destroy().catch(() => {});
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    try {
      check();
      const document = await task.promise;
      check();
      if (!document.numPages) throw new Error("No pages");
      for (let page = 1; page <= document.numPages; page++) {
        const current = await document.getPage(page);
        check();
        await current.getOperatorList();
        check();
      }
    } finally {
      options.signal?.removeEventListener("abort", abort);
      await task.destroy();
    }
  } catch (error) {
    check();
    if (error instanceof ExportPdfError) throw error;
    throw new ExportPdfError("invalid-pdf");
  }
  check();
  return { bytes, verification };
}
