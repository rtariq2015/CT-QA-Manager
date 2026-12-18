import { unitDisplayName } from "@/lib/qa-unit-name";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { desktop } from "@/lib/qa-desktop";
import { archiveReasons, failureLabels, type FailedImport } from "@/lib/qa-import-failure";
import { useQa } from "@/lib/qa-store";

export function FailedImports({ failures }: { failures: FailedImport[] }) {
  const { markFailedImportReviewed, config } = useQa();
  const failedImports = failures;
  const unitName = (f: FailedImport) => {
    const unit = config.units.find((u) => u.id === f.binding?.unitId);
    return unit
      ? unitDisplayName(unit, config.units)
      : f.recovery
        ? "Inbox recovery"
        : "Not matched to a scanner";
  };
  const [picked, setPicked] = useState<string>();
  const current = failedImports.find(({ id }) => id === picked) ?? failedImports[0];
  if (!current) return <p className="text-muted-foreground">No import issues to review.</p>;

  return (
    <div className="grid items-start gap-3 min-[900px]:grid-cols-[minmax(9.5rem,11rem)_minmax(0,1fr)] xl:grid-cols-[12rem_minmax(0,1fr)]">
      <select
        className="h-9 min-w-0 rounded-md border bg-card px-2 text-sm min-[900px]:hidden"
        aria-label="Select failed PDF"
        value={current.id}
        onChange={(event) => setPicked(event.target.value)}
      >
        {failedImports.map((failure) => (
          <option key={failure.id} value={failure.id}>
            {unitName(failure)} · {failure.fileName}
          </option>
        ))}
      </select>
      <div
        className="hidden max-h-[62vh] overflow-y-auto rounded-lg border bg-card min-[900px]:block"
        aria-label="Failed PDFs"
      >
        {failedImports.map((failure) => (
          <Button
            key={failure.id}
            variant={current.id === failure.id ? "secondary" : "ghost"}
            className="h-auto w-full justify-start whitespace-normal break-all px-3 py-2 text-left"
            aria-pressed={current.id === failure.id}
            onClick={() => setPicked(failure.id)}
          >
            {unitName(failure)} · {failure.fileName}
          </Button>
        ))}
      </div>
      <FailedPreview
        key={JSON.stringify([
          current.id,
          current.inboxToken ?? current.recovery?.token ?? null,
          current.code,
          Boolean(current.recovery),
        ])}
        failure={current}
        onReview={markFailedImportReviewed}
      />
    </div>
  );
}

function FailedPreview({
  failure,
  onReview,
}: {
  failure: FailedImport;
  onReview: (failure: FailedImport) => Promise<void>;
}) {
  const wrongScanner = failure.code === "wrong-scanner",
    verificationIssue =
      wrongScanner || failure.code === "source-unsafe" || failure.code === "archive-integrity";
  const previewEligible = !failure.recovery && !verificationIssue;
  const [previewState, setPreviewState] = useState<{ failure: FailedImport; url: string }>();
  const url = previewEligible && previewState?.failure === failure ? previewState.url : "";
  const [unavailable, setUnavailable] = useState(false);
  const [working, setWorking] = useState(false);
  const current = useRef(failure);
  current.current = failure;
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    let preview = "";
    setPreviewState(undefined);
    setUnavailable(false);
    setWorking(false);
    const open = async () => {
      try {
        if (!previewEligible) {
          setUnavailable(true);
          return;
        }
        const bytes = failure.original
          ? await failure.original.arrayBuffer()
          : failure.archived
            ? await desktop()?.openFailedImport(failure.id)
            : undefined;
        const blob = bytes
          ? new Blob([new Uint8Array(bytes)], { type: "application/pdf" })
          : undefined;
        if (!active) return;
        if (!blob) {
          setUnavailable(true);
          return;
        }
        preview = URL.createObjectURL(blob);
        setPreviewState({ failure, url: preview });
      } catch {
        if (active) setUnavailable(true);
      }
    };
    void open();
    return () => {
      active = false;
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [failure, previewEligible]);

  const review = async () => {
    setWorking(true);
    try {
      await onReview(failure);
    } catch {
      if (mounted.current && current.current === failure)
        toast.error(
          failure.recovery
            ? "Could not save recovery acknowledgement; warning retained"
            : "Could not mark this PDF reviewed",
        );
    } finally {
      if (mounted.current && current.current === failure) setWorking(false);
    }
  };

  return (
    <section className="min-w-0 space-y-4" aria-label="Original PDF">
      <div className="space-y-2 rounded-lg border bg-card p-4">
        <h2 className="break-all text-lg font-semibold">{failure.fileName}</h2>
        {failure.binding?.relativePath && (
          <p className="break-all text-sm text-muted-foreground">
            Source: {failure.binding.relativePath}
          </p>
        )}
        <p className="text-sm font-medium text-destructive">{failureLabels[failure.code]}</p>
        {failure.reason && archiveReasons[failure.reason] && (
          <p className="text-sm">{archiveReasons[failure.reason]}</p>
        )}
        <p className="text-sm text-muted-foreground">
          {failure.recovery
            ? `${failure.recovery.artifacts ? `${failure.recovery.artifacts} retained storage artifacts need recovery.` : "Storage artifact count could not be verified."} No report contents or QA result are inferred. Acknowledging this warning does not repair files or approve a report.`
            : wrongScanner
              ? "It was not read. Move the PDF to the right scanner's folder, or correct the folder in Settings, then scan again."
              : verificationIssue
                ? "Check the source folder and existing saved copy. No PDF was imported or replaced for this issue. Mark reviewed to acknowledge the warning; this does not repair files."
                : "Open the original to check it. Mark reviewed to clear it from this inbox."}
        </p>
        <div className="flex flex-wrap gap-2">
          {url && (
            <Button asChild variant="outline">
              <a href={url} download={failure.fileName}>
                Save original PDF
              </a>
            </Button>
          )}
          <Button
            variant="outline"
            disabled={working || (failure.recovery && !failure.recovery.canAcknowledge)}
            onClick={() => void review()}
          >
            {failure.recovery ? "Acknowledge recovery warning" : "Mark reviewed"}
          </Button>
        </div>
      </div>
      {url ? (
        <iframe
          title="Original failed import PDF"
          src={url}
          className="h-[70vh] w-full rounded-md border bg-card"
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {failure.recovery
            ? "A preview is unavailable for this damaged Inbox entry."
            : verificationIssue
              ? "The PDF is still in its folder. Open it there to check it."
              : unavailable
                ? "The original PDF is unavailable. Reopen it from its source folder."
                : "Opening original PDF…"}
        </p>
      )}
    </section>
  );
}
