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

/** One explicit decision, outside all import/scan leases. No QA filing action. */
export function ScannerIdentificationDialog({
  prepared,
  onConfirm,
  onCancel,
}: {
  prepared: PreparedPdf;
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
  const setup = useScannerSetup({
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
      install(stage(next, unit.id, false, 0));
      setUnitId(unit.id);
      setRemember(false);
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
      const next = setup.target(),
        plan = await setup.forSave(next);
      const committed = await qa.saveConfig(next, undefined, current.baseToken, plan);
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
          Choose its physical scanner. This does not approve QA results or file a report.
        </DialogDescription>
        <p>Supported model: {scannerById(prepared.report.scanner).name}</p>
        <ul>
          {prepared.report.identity?.printed.map((e, i) => (
            <li key={i}>
              {e.kind === "serial" ? "Serial number" : "System ID"}: {e.value} · page {e.page}
            </li>
          ))}
        </ul>
        {!prepared.report.identity?.printed.length && (
          <p>No supported printed scanner identifier was found.</p>
        )}
        <p>
          Suggested name is generated from model and printed serial, not a printed scanner name. No
          printed location is available.
        </p>
        <fieldset disabled={working || !qa.settingsReady}>
          <label>
            Physical scanner
            <select
              aria-label="Physical scanner"
              value={unitId}
              onChange={(e) => select(e.target.value)}
            >
              <option value="">Choose a scanner</option>
              {draft.value.units
                .filter((u) => !u.retired && !u.provisional && u.model === prepared.report.scanner)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {unitDisplayName(u, draft.value.units)}
                  </option>
                ))}
            </select>
          </label>
          <Button onClick={create} disabled={!candidate.suggestion || Boolean(isNew)}>
            Create scanner in draft
          </Button>
          {isNew && unit && (
            <>
              <label>
                Scanner name (user metadata)
                <input
                  aria-label="Scanner name (user metadata)"
                  value={unit.name}
                  onChange={(e) =>
                    install(editSetupUnit(draftRef.current, unit.id, { name: e.target.value }))
                  }
                />
              </label>
              <label>
                Location (user metadata, optional)
                <input
                  aria-label="Location (user metadata, optional)"
                  value={unit.location ?? ""}
                  onChange={(e) =>
                    install(editSetupUnit(draftRef.current, unit.id, { location: e.target.value }))
                  }
                />
              </label>
              <p>Future saved-copy root: QA Library / {unit.archiveRoot}</p>
              {draft.value.sources
                .filter((s) => s.unitId === unit.id)
                .map((source) => (
                  <div key={source.id}>
                    <p>Optional intake: {source.path || "No folder chosen"}</p>
                    {desktop() && (
                      <>
                        <Button onClick={() => void setup.choose(source.id!, "existing")}>
                          Choose existing intake folder
                        </Button>
                        <Button
                          disabled={!setup.capability.managed}
                          onClick={() => void setup.choose(source.id!, "managed")}
                        >
                          Create local intake child
                        </Button>
                      </>
                    )}
                  </div>
                ))}
              <p>{setup.capability.reason}</p>
              {desktop() && (
                <Button onClick={() => void setup.prepare()}>Preview scanner folders</Button>
              )}
            </>
          )}
          {!!prepared.report.identity?.printed.length && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={remember}
                  disabled={!unitId}
                  onChange={(e) => select(unitId, e.target.checked)}
                />
                Remember this printed identifier for future reports
              </label>
              {remember && (
                <label>
                  Printed identifier
                  <select
                    aria-label="Printed identifier"
                    value={evidenceIndex}
                    onChange={(e) => select(unitId, true, Number(e.target.value))}
                  >
                    {prepared.report.identity.printed.map((e, i) => (
                      <option key={i} value={i}>
                        {e.kind}: {e.value} · page {e.page}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
          <Button disabled={!unitId || draft.conflict} onClick={() => void confirm()}>
            Use scanner for this report
          </Button>
          <Button onClick={onCancel}>Cancel identification</Button>
        </fieldset>
        {setup.preview && (
          <section aria-label="Exact scanner folder preview">
            {setup.preview.intakes.map((p) => (
              <p key={p.sourceId}>Reports arrive here: {p.path}</p>
            ))}
            {setup.preview.archives.map((p) => (
              <p key={p}>New saved copies go here: {p}</p>
            ))}
          </section>
        )}
        {error && <p role="alert">{error}</p>}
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
