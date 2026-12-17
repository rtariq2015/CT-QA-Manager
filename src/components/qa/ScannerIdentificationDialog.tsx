import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useQa } from "@/lib/qa-store";
import { desktop } from "@/lib/qa-desktop";
import { scannerById } from "@/lib/qa-data";
import { assignment, identitySetupCandidate, rememberPrintedIdentifier } from "@/lib/qa-identity";
import { preparedDecisionReport, type PreparedPdf } from "@/lib/qa-pdf";
import {
  addSetupScanner,
  createSetupDraft,
  editSetupDraft,
  editSetupUnit,
  refreshSetupDraft,
  type SetupDraft,
} from "@/lib/qa-setup";
import { unitDisplayName } from "@/lib/qa-unit-name";
import { useScannerSetup } from "./useScannerSetup";
import { identifierAliases } from "../../../electron/unit-schema.mjs";

const field = "mt-1 h-10 w-full rounded-md border bg-card px-3";
const printedName = (kind: "serial" | "systemId") =>
  kind === "serial" ? "Serial number" : "System ID";

/** One explicit decision, outside all import/scan leases. No QA filing action. */
export function ScannerIdentificationDialog({
  prepared,
  folderUnitId,
  inFolder = false,
  onConfirm,
  onCancel,
}: {
  prepared: PreparedPdf;
  /** The scanner this PDF was opened for. It cannot be read as any other scanner's report. */
  folderUnitId?: string | undefined;
  /** It was found in that scanner's folder, not picked by hand. */
  inFolder?: boolean;
  onConfirm(unitId: string): Promise<void>;
  onCancel(): void;
}) {
  const qa = useQa(),
    candidate = identitySetupCandidate(prepared.report, qa.config);
  const [draft, setDraft] = useState(() => createSetupDraft(qa.config)),
    draftRef = useRef(draft);
  const [unitId, setUnitId] = useState("");
  const [remember, setRemember] = useState(false),
    [evidenceIndex, setEvidenceIndex] = useState(0);
  const [error, setError] = useState(""),
    [working, setWorking] = useState(false);
  const reserved = useRef(false),
    alive = useRef(true),
    confirmedAt = useRef(new Date().toISOString());
  const install = (next: SetupDraft) => {
    draftRef.current = next;
    setDraft(next);
  };
  // Saves as Settings does. Creating folders ahead of the save needs a disk
  // operation Windows refuses, so a new scanner could never be saved there.
  const setup = useScannerSetup({
    existingFoldersOnly: true,
    draft,
    committed: qa.config,
    reports: qa.reports,
    current: () => draftRef.current,
    install,
    reserve: () => {
      if (reserved.current) return false;
      reserved.current = true;
      setWorking(true);
      return true;
    },
    release: () => {
      reserved.current = false;
      if (alive.current) setWorking(false);
    },
    error: setError,
  });
  useEffect(() => {
    install(refreshSetupDraft(draftRef.current, qa.config));
  }, [qa.config]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  function stage(next: SetupDraft, id: string, future: boolean, index: number) {
    if (next.conflict) throw Error("Settings changed elsewhere. Cancel and reopen this PDF.");
    next = editSetupDraft(next, {
      assignments: qa.config.assignments,
      identifierMappings: qa.config.identifierMappings,
      // Aliases are projections, not another identifier store. Rebase them with
      // the same committed mapping snapshot when discarding a pending choice.
      units: next.value.units.map(({ serial: _serial, systemId: _systemId, ...unit }) => ({
        ...unit,
        ...identifierAliases(unit, qa.config.identifierMappings),
      })),
    });
    const report = preparedDecisionReport(prepared, next.value, id);
    let value = assignment(next.value, report, id);
    if (future) {
      const evidence = prepared.report.identity?.printed[index];
      if (!evidence) throw Error("Choose an exact printed identifier to remember");
      value = rememberPrintedIdentifier(
        value,
        report,
        id,
        evidence,
        confirmedAt.current,
        qa.reports,
      );
    }
    return editSetupDraft(next, value);
  }
  function select(id: string, future = remember, index = evidenceIndex) {
    if (reserved.current || setup.begun) return;
    try {
      const current = draftRef.current;
      // Keep committed records regardless of selection. Only this dialog's
      // abandoned additions are excluded from the whole-draft save target.
      const units = current.value.units.filter(
        (unit) => unit.id === id || qa.config.units.some((saved) => saved.id === unit.id),
      );
      const sources = current.value.sources.filter(
        (source) =>
          qa.config.sources.some((saved) => saved.id === source.id) ||
          units.some((unit) => unit.id === source.unitId),
      );
      const next = stage(editSetupDraft(current, { units, sources }), id, future, index);
      if (
        units.length !== current.value.units.length ||
        sources.length !== current.value.sources.length
      )
        setup.reset();
      install(next);
      setUnitId(id);
      setRemember(future);
      setEvidenceIndex(index);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "This scanner cannot be used");
    }
  }
  const folderUnit = qa.config.units.find((u) => u.id === folderUnitId),
    misplaced = folderUnit !== undefined && folderUnit.model !== prepared.report.scanner;
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || !folderUnit || misplaced) return;
    asked.current = true;
    select(folderUnit.id);
  });
  function create() {
    if (reserved.current || setup.begun) return;
    try {
      const next = addSetupScanner(
        draftRef.current,
        candidate.suggestion?.name ?? scannerById(prepared.report.scanner).name,
        prepared.report.scanner,
        "",
        "local",
      );
      const unit = next.value.units.at(-1)!;
      // This scanner is being added because of the number printed here, so the box starts ticked.
      const serial = prepared.report.identity?.printed.findIndex((e) => e.kind === "serial") ?? -1;
      let known = serial >= 0;
      try {
        install(stage(next, unit.id, known, Math.max(serial, 0)));
      } catch (e) {
        if (!known) throw e;
        known = false;
        install(stage(next, unit.id, false, 0));
      }
      setUnitId(unit.id);
      setRemember(known);
      setEvidenceIndex(Math.max(serial, 0));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not stage scanner");
    }
  }
  async function confirm() {
    if (reserved.current || !unitId) return;
    reserved.current = true;
    setWorking(true);
    setError("");
    let decisionSaved = false;
    try {
      const current = draftRef.current;
      if (current.conflict)
        throw Error(
          "Settings changed elsewhere. Cancel and reopen this PDF; pending decisions were not saved.",
        );
      const committed = await qa.saveConfig(setup.target(), undefined, current.baseToken);
      decisionSaved = true;
      setup.reset(true);
      install(createSetupDraft(committed));
      if (!alive.current) return;
      await onConfirm(unitId);
    } catch (e) {
      if (alive.current)
        setError(
          (decisionSaved ? "Scanner decision was saved, but the PDF was not imported. " : "") +
            (e instanceof Error ? e.message : "Could not complete identification"),
        );
    } finally {
      reserved.current = false;
      if (alive.current) setWorking(false);
    }
  }
  const unit = draft.value.units.find((u) => u.id === unitId),
    isNew = unit && !qa.config.units.some((u) => u.id === unit.id);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !working && !(setup.begun && !qa.settingsReady)) onCancel();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle>Identify this PDF’s scanner</DialogTitle>
        <DialogDescription>
          This only says which scanner the report is from. It does not approve its QA results.
        </DialogDescription>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-lg border bg-card px-4 py-3 text-sm">
          <dt className="text-muted-foreground">PDF</dt>
          <dd className="break-all">{prepared.report.fileName}</dd>
          <dt className="text-muted-foreground">Model</dt>
          <dd>{scannerById(prepared.report.scanner).name}</dd>
          <dt className="text-muted-foreground">Printed</dt>
          <dd>
            {prepared.report.identity?.printed.length ? (
              <ul>
                {prepared.report.identity.printed.map((e, i) => (
                  <li key={i}>
                    {printedName(e.kind)}: {e.value} · page {e.page}
                  </li>
                ))}
              </ul>
            ) : (
              "No serial number or system ID was found."
            )}
          </dd>
        </dl>
        {folderUnit && (
          <p className="text-sm">
            {inFolder ? "This PDF is in the folder of" : "You are opening this PDF for"}{" "}
            <b className="font-medium">{unitDisplayName(folderUnit, qa.config.units)}</b>.{" "}
            {misplaced && "That scanner is a different model, so it cannot be read as its report. "}
            {misplaced ? "Cancel and " : "If it is from another scanner, cancel and "}
            {inFolder
              ? "move it to the right scanner's folder."
              : "open it again for the right scanner."}
          </p>
        )}
        <fieldset disabled={working || !qa.settingsReady} className="min-w-0 space-y-4 text-sm">
          {!misplaced && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-48 flex-1">
                Physical scanner
                <select
                  aria-label="Physical scanner"
                  className={field}
                  value={unitId}
                  // A box ticked for the new scanner must not carry over to an existing one.
                  onChange={(e) => select(e.target.value, isNew ? false : remember)}
                >
                  <option value="">Choose a scanner</option>
                  {draft.value.units
                    .filter(
                      (u) =>
                        !u.retired &&
                        !u.provisional &&
                        u.model === prepared.report.scanner &&
                        (!folderUnit || u.id === folderUnit.id),
                    )
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {unitDisplayName(u, draft.value.units)}
                      </option>
                    ))}
                </select>
              </label>
              {!folderUnit && (
                <Button
                  variant="outline"
                  onClick={create}
                  disabled={!candidate.suggestion || Boolean(isNew)}
                >
                  Add as a new scanner
                </Button>
              )}
            </div>
          )}
          {isNew && unit && (
            <div className="space-y-3 rounded-lg border p-3">
              <label className="block">
                Scanner name
                <input
                  aria-label="Scanner name"
                  className={field}
                  value={unit.name}
                  onChange={(e) =>
                    install(editSetupUnit(draftRef.current, unit.id, { name: e.target.value }))
                  }
                />
              </label>
              <label className="block">
                Location (optional)
                <input
                  aria-label="Location (optional)"
                  className={field}
                  value={unit.location ?? ""}
                  onChange={(e) =>
                    install(editSetupUnit(draftRef.current, unit.id, { location: e.target.value }))
                  }
                />
              </label>
              {draft.value.sources
                .filter((s) => s.unitId === unit.id)
                .map((source) => (
                  <div key={source.id} className="space-y-2">
                    <p className="break-all">
                      Report folder (optional): {source.path || "Not chosen"}
                    </p>
                    {desktop() && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void setup.choose(source.id!, "existing")}
                      >
                        Choose report folder
                      </Button>
                    )}
                  </div>
                ))}
            </div>
          )}
          {!misplaced && !!prepared.report.identity?.printed.length && (
            <div className="space-y-2">
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4"
                  aria-label="Remember this printed identifier for future reports"
                  checked={remember}
                  disabled={!unitId}
                  onChange={(e) => select(unitId, e.target.checked)}
                />
                <span>
                  Remember{" "}
                  {prepared.report.identity.printed.length === 1
                    ? `${printedName(prepared.report.identity.printed[0]!.kind).toLowerCase()} ${prepared.report.identity.printed[0]!.value}`
                    : "a printed number"}{" "}
                  for this scanner.
                  {!inFolder && " Otherwise the program asks again for every report."}
                </span>
              </label>
              {remember && prepared.report.identity.printed.length > 1 && (
                <label className="block">
                  Printed number to remember
                  <select
                    aria-label="Printed identifier"
                    className={field}
                    value={evidenceIndex}
                    onChange={(e) => select(unitId, true, Number(e.target.value))}
                  >
                    {prepared.report.identity.printed.map((e, i) => (
                      <option key={i} value={i}>
                        {printedName(e.kind)}: {e.value} · page {e.page}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            {!misplaced && (
              <Button disabled={!unitId || draft.conflict} onClick={() => void confirm()}>
                Use scanner for this report
              </Button>
            )}
          </div>
        </fieldset>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {!qa.settingsReady && (
          <p role="alert">
            Settings are paused for recovery. Keep this PDF open; do not retry until recovery is
            complete.
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
