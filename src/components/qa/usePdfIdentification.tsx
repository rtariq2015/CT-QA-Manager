import { useEffect, useRef, useState } from "react";
import { useQa } from "@/lib/qa-store";
import {
  commitPreparedPdf,
  discardPreparedPdf,
  inspectPreparedPdf,
  prepareQaPdf,
  type PdfImportResult,
  type PreparedPdf,
} from "@/lib/qa-pdf";
import type { ImportBinding } from "@/lib/qa-identity";
import { PdfReadError } from "@/lib/qa-read-error";
import type { ScannerId } from "@/lib/qa-data";
import { Button } from "@/components/ui/button";
import { ScannerIdentificationDialog } from "./ScannerIdentificationDialog";
interface Pending {
  requiresRescan: boolean;
  folderUnitId?: string | undefined;
  prepared: PreparedPdf;
  resolve(value: PdfImportResult | null): void;
}
export const pendingIdentification = Symbol("pending scanner identification");
export const skippedIdentification = Symbol("scanner identification put off until the next start");
/** A PDF found in the folder of another scanner model. */
export class WrongScannerError extends PdfReadError {
  constructor(
    readonly printed: ScannerId,
    readonly digest: string,
  ) {
    super("wrong-scanner", "This report is from a different scanner model than its folder");
  }
}
/** Every PDF printing the same unknown scanner is one question, however many pages repeat it. */
function questionKey(prepared: PreparedPdf) {
  const printed = prepared.report.identity?.printed ?? [];
  return printed.length
    ? JSON.stringify([
        prepared.report.scanner,
        ...[...new Set(printed.map((e) => `${e.kind}:${e.value}`))].sort(),
      ])
    : prepared.digest;
}
/** One unresolved byte payload per reader; no user callback holds captureImport. */
export function usePdfIdentification(onRescan?: () => void) {
  const qa = useQa(),
    current = useRef(qa),
    alive = useRef(true),
    active = useRef(false);
  current.current = qa;
  const pending = useRef<Pending | null>(null);
  const putOff = useRef(new Set<string>());
  const [notice, setNotice] = useState("");
  const [display, setDisplay] = useState<Pending | null>(null),
    [open, setOpen] = useState(false);
  function clear(value: PdfImportResult | null) {
    const old = pending.current;
    if (!old) return;
    pending.current = null;
    discardPreparedPdf(old.prepared);
    old.resolve(value);
    if (alive.current) {
      setDisplay(null);
      setOpen(false);
    }
  }
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clear(null);
    };
  }, []);
  const actions = () => ({
    classifyReport: current.current.classifyReport,
    addReport: current.current.addReport,
    addFailedImport: current.current.addFailedImport,
    reports: () => current.current.latestReports(),
  });
  async function read(
    file: File,
    sourceKey?: string,
    binding: ImportBinding = {},
    options: { background?: boolean; beforeDecision?: () => Promise<void> } = {},
  ): Promise<PdfImportResult | null | typeof pendingIdentification | typeof skippedIdentification> {
    if (active.current || pending.current)
      throw Error("Identify or cancel the pending PDF before opening another");
    active.current = true;
    setNotice("");
    let prepared: PreparedPdf | undefined;
    try {
      if (current.current.importLocalPdf) {
        const report = await current.current.importLocalPdf(file, binding);
        return { report, cached: false, readMs: 0, saved: true };
      }
      prepared = await prepareQaPdf(file, actions(), sourceKey, binding);
      if (!alive.current) return null;
      const candidate = await inspectPreparedPdf(prepared, current.current.latestReports());
      if (!alive.current) return null;
      if (!candidate.requiresConfirmation) return await commitPreparedPdf(prepared, actions());
      // No answer can make this PDF the folder's scanner, so it must not stop the other PDFs.
      const folderUnit = current.current.config.units.find((u) => u.id === binding.unitId);
      if (options.background && folderUnit && folderUnit.model !== prepared.report.scanner)
        throw new WrongScannerError(prepared.report.scanner, prepared.digest);
      if (options.background && putOff.current.has(questionKey(prepared)))
        return skippedIdentification;
      // Native folder scans are separate leases. Caller ends it before any dialog/settings save.
      await options.beforeDecision?.();
      if (!alive.current) return null;
      const retained = prepared;
      const completion = new Promise<PdfImportResult | null>((resolve) => {
        const entry = {
          prepared: retained,
          resolve,
          requiresRescan: Boolean(options.beforeDecision),
          folderUnitId: binding.unitId,
        };
        pending.current = entry;
        setDisplay(entry);
        setOpen(!options.background);
      });
      prepared = undefined;
      return options.background ? pendingIdentification : await completion;
    } finally {
      if (prepared) discardPreparedPdf(prepared);
      active.current = false;
    }
  }
  return {
    read,
    hasPending: () => Boolean(pending.current),
    identification: (
      <>
        {notice && <p role="status">{notice}</p>}
        {display && !open && (
          <section
            role="status"
            className="mb-5 flex flex-wrap items-center gap-2 rounded-lg border border-warn/50 bg-warn/15 px-4 py-3 text-sm print:hidden"
          >
            <p className="min-w-60 flex-1">
              <b className="font-medium">Which scanner is this PDF from?</b>{" "}
              <span className="break-all">{display.prepared.report.fileName}</span> prints a scanner
              the program does not know yet. Reading has stopped until you choose.
            </p>
            <Button size="sm" onClick={() => setOpen(true)}>
              Choose scanner
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                putOff.current.add(questionKey(display.prepared));
                clear(null);
                onRescan?.();
              }}
            >
              Not now
            </Button>
          </section>
        )}
        {display && open && (
          <ScannerIdentificationDialog
            key={display.prepared.digest}
            prepared={display.prepared}
            folderUnitId={display.folderUnitId}
            inFolder={display.requiresRescan}
            onCancel={() => (display.requiresRescan ? setOpen(false) : clear(null))}
            onConfirm={async (unitId) => {
              if (pending.current !== display || !alive.current)
                throw Error("This pending PDF changed. Reopen it before importing.");
              if (display.requiresRescan) {
                clear(null);
                setNotice(
                  onRescan
                    ? "Scanner saved. Reading the folders again."
                    : "Scanner decision saved. Scan the folder again to read the current PDF. No PDF was imported from the previous scan.",
                );
                onRescan?.();
                return;
              }
              const result = await commitPreparedPdf(display.prepared, actions(), unitId);
              if (pending.current !== display || !alive.current) return;
              clear(result);
              if (result.archiveError)
                setNotice(
                  "Scanner decision saved and PDF read, but the saved copy is unavailable. The identity decision remains saved; check the library before relying on a copy.",
                );
            }}
          />
        )}
      </>
    ),
  };
}
