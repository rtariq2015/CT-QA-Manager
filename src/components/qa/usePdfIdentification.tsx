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
import { Button } from "@/components/ui/button";
import { ScannerIdentificationDialog } from "./ScannerIdentificationDialog";
interface Pending {
  requiresRescan: boolean;
  prepared: PreparedPdf;
  resolve(value: PdfImportResult | null): void;
}
export const pendingIdentification = Symbol("pending scanner identification");
/** One unresolved byte payload per reader; no user callback holds captureImport. */
export function usePdfIdentification() {
  const qa = useQa(),
    current = useRef(qa),
    alive = useRef(true),
    active = useRef(false);
  current.current = qa;
  const pending = useRef<Pending | null>(null);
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
    reports: () => current.current.reports,
  });
  async function read(
    file: File,
    sourceKey?: string,
    binding: ImportBinding = {},
    options: { background?: boolean; beforeDecision?: () => Promise<void> } = {},
  ): Promise<PdfImportResult | null | typeof pendingIdentification> {
    if (active.current || pending.current)
      throw Error("Identify or cancel the pending PDF before opening another");
    active.current = true;
    setNotice("");
    let prepared: PreparedPdf | undefined;
    try {
      prepared = await prepareQaPdf(file, actions(), sourceKey, binding);
      if (!alive.current) return null;
      const candidate = await inspectPreparedPdf(prepared, current.current.reports);
      if (!alive.current) return null;
      if (!candidate.requiresConfirmation) return await commitPreparedPdf(prepared, actions());
      // Native folder scans are separate leases. Caller ends it before any dialog/settings save.
      await options.beforeDecision?.();
      if (!alive.current) return null;
      const retained = prepared;
      const completion = new Promise<PdfImportResult | null>((resolve) => {
        const entry = {
          prepared: retained,
          resolve,
          requiresRescan: Boolean(options.beforeDecision),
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
          <section role="status">
            <p>
              One PDF needs scanner identification. Remaining folder files were not read. Identify
              it, then scan again.
            </p>
            <Button onClick={() => setOpen(true)}>Identify pending PDF</Button>
            <Button onClick={() => clear(null)}>Cancel pending PDF</Button>
          </section>
        )}
        {display && open && (
          <ScannerIdentificationDialog
            key={display.prepared.digest}
            prepared={display.prepared}
            onCancel={() => clear(null)}
            onConfirm={async (unitId) => {
              if (pending.current !== display || !alive.current)
                throw Error("This pending PDF changed. Reopen it before importing.");
              if (display.requiresRescan) {
                clear(null);
                setNotice(
                  "Scanner decision saved. Scan the folder again to read the current PDF. No PDF was imported from the previous scan.",
                );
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
