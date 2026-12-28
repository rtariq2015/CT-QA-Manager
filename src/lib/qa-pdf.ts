import { strongestPrintedStatus } from "./qa-report-status";
import { parseFilings } from "./qa-settings-transaction";
import { captureImport, withAdmittedImport } from "./qa-import-gate";
import {
  assignment,
  effectiveIdentity,
  folderSettlesScanner,
  identityReport,
  identitySetupCandidate,
  type ImportBinding,
} from "./qa-identity";
import { parseSiemensPages, type PdfTextPage } from "./qa-parser";
import { log } from "./qa-logger";
import type { FailedImport } from "./qa-import-failure";
import { PdfReadError, pdfReadErrorCode } from "./qa-read-error";
import type { Report } from "./qa-data";
import { desktop } from "./qa-desktop";
import { saveArchivedReport } from "./qa-library";
import { hasOnlyContentsAndPageNumbers } from "./qa-pdf-content";
import { openPdf, sha256Hex } from "./qa-pdf-document";
import { refreshParsedReport, REPORT_PARSER_REVISION } from "./qa-parser-upgrade";

const sourceUrls = new WeakMap<Report, string>();

export interface PdfImportResult {
  report: Report;
  cached: boolean;
  readMs: number;
  saved: boolean;
  archiveError?: string;
}

export type ImportActions = {
  classifyReport: (report: Report) => Report;
  addReport: (report: Report) => Report;
  addFailedImport: (failure: FailedImport) => void;
  reports?: () => Report[];
};

export interface PreparedPdf {
  /** Display copy only. The commit payload is private and never trusts mutable UI evidence. */
  readonly report: Report;
  readonly digest: string;
}
interface PreparedState {
  file: File;
  bytes: ArrayBuffer;
  parsed: Report;
  cached: boolean;
  digest: string;
  readMs: number;
  binding: ImportBinding;
  sourceKey?: string;
  retained?: Report;
  disposed: boolean;
  committing: boolean;
}
// Only deduplicate notifications for identical bytes in the same configured source.
const emptySources = new Set<string>();
export class RepeatedEmptyPdf extends PdfReadError {
  constructor() {
    super("empty-pdf", "Previously reported empty PDF");
  }
}
const preparations = new WeakMap<PreparedPdf, PreparedState>();
function payload(prepared: PreparedPdf) {
  const state = preparations.get(prepared);
  if (!state || state.disposed)
    throw Error("This PDF preparation is no longer available. Open it again.");
  return state;
}
export function discardPreparedPdf(prepared: PreparedPdf) {
  const state = preparations.get(prepared);
  if (state && !state.committing) {
    state.disposed = true;
    state.bytes = new ArrayBuffer(0);
  }
}
/** User-initiated local reading only. No import lease is retained while a decision is pending. */
export async function prepareQaPdf(
  file: File,
  actions: ImportActions,
  sourceKey?: string,
  binding: ImportBinding = {},
): Promise<PreparedPdf> {
  return withAdmittedImport(binding, async (gate) => {
    const start = performance.now(),
      bridge = desktop();
    let bytes: ArrayBuffer | undefined;
    let parsed: Report;
    let cached: boolean;
    let digest = "";
    const { addFailedImport } = actions;
    let emptyKey: string | undefined;
    try {
      bytes = await file.arrayBuffer();
      digest = bytes.byteLength ? await sha256Hex(bytes) : "";
      gate.check();
      if (bridge && binding.sourceId && sourceKey) {
        emptyKey = JSON.stringify([binding.sourceId, binding.bindingRevision, sourceKey, digest]);
        if (emptySources.has(emptyKey)) throw new RepeatedEmptyPdf();
      }
      if (!bytes.byteLength) throw new PdfReadError("empty-pdf", "The file is empty");
      ({ report: parsed, cached } = await readQaPdf(file, bytes, digest));
    } catch (error) {
      gate.check();
      const code = pdfReadErrorCode(error);
      if (code === "empty-pdf") {
        if (error instanceof RepeatedEmptyPdf) throw error;
        if (emptyKey) {
          if (emptySources.size >= 1024) emptySources.delete(emptySources.values().next().value!);
          emptySources.add(emptyKey);
        }
        log("info", "file", `Skipped empty PDF ${file.name}`);
        throw error;
      }
      if (bridge && bytes) {
        try {
          const entry = await bridge.saveFailedImport(
            file.name,
            code,
            new Uint8Array(bytes),
            binding,
          );
          if (entry) addFailedImport(entry);
        } catch {
          log("error", "folder", "Could not save the failed PDF to the Review Inbox");
          addFailedImport(await sessionFailure(file, code, binding));
        }
      } else {
        addFailedImport(await sessionFailure(file, code, binding));
      }
      throw error;
    }
    gate.check();

    const prepared: PreparedPdf = { report: structuredClone(parsed), digest };
    preparations.set(prepared, {
      file,
      bytes: bytes!,
      parsed: structuredClone(parsed),
      cached,
      digest,
      readMs: Math.round(performance.now() - start),
      binding: { ...binding },
      ...(sourceKey ? { sourceKey } : {}),
      disposed: false,
      committing: false,
    });
    return prepared;
  });
}
/** Reconcile exact catalog evidence without publishing a new identity or changing old records. */
export async function inspectPreparedPdf(prepared: PreparedPdf, reports: Report[] = []) {
  const state = payload(prepared);
  return withAdmittedImport(state.binding, async (gate) => {
    const current = identityReport(state.parsed, state.digest, gate.config, state.binding);
    const catalog = desktop()?.listCatalog ? await desktop()!.listCatalog(state.digest) : reports;
    gate.check();
    const scope = current.identity?.unitId;
    const candidates = catalog.filter(
      (report) =>
        report.contentDigest === state.digest &&
        report.scanner === current.scanner &&
        (report.fileName === current.fileName || report.id === state.retained?.id) &&
        report.date === current.date &&
        report.time === current.time &&
        (!scope ||
          !effectiveIdentity(report, gate.config).unitId ||
          effectiveIdentity(report, gate.config).unitId === scope),
    );
    if (candidates.length > 1)
      throw Error(
        "Several saved reports match this PDF. Resolve the existing records before importing; no duplicate was created.",
      );
    const match = candidates[0];
    if (state.retained && (!match || match.id !== state.retained.id))
      throw Error("The saved catalog changed. Reopen this PDF before confirming its scanner.");
    if (match) {
      const verified = await desktop()?.resolveImport?.(
        { ...current, id: match.id },
        state.sourceKey,
        state.binding,
      );
      gate.check();
      if (desktop() && (!verified?.report || verified.conflict))
        throw Error(
          verified?.conflict ?? "The saved PDF could not be verified. No duplicate was created.",
        );
      state.retained = structuredClone(verified?.report ?? match);
    }
    const candidate = identitySetupCandidate(current, gate.config, state.binding);
    const retainedId = match?.id ?? current.id,
      decision = gate.config.assignments[retainedId];
    let confirmedReport = false;
    if (decision && current.identity?.state !== "conflict") {
      const decided = preparedDecisionReport(prepared, gate.config, decision.unitId);
      // Strict report-only evidence validation; never promote this to a future mapping.
      assignment(gate.config, decided, decision.unitId);
      confirmedReport = decided.id === retainedId;
    }
    return {
      ...candidate,
      requiresConfirmation:
        !confirmedReport &&
        ((candidate.requiresConfirmation && !folderSettlesScanner(current, gate.config, reports)) ||
          Boolean(match && effectiveIdentity(match, gate.config).state !== "assigned")),
    };
  });
}
/** Use the retained catalog ID, or derive a genuinely new scoped ID after catalog reconciliation. */
export function preparedDecisionReport(
  prepared: PreparedPdf,
  config: import("./qa-settings").UnitConfig,
  unitId: string,
) {
  const state = payload(prepared);
  if (state.binding.unitId && state.binding.unitId !== unitId)
    throw Error(
      "This PDF came from another scanner association. Cancel and reopen it with the correct source.",
    );
  const current = identityReport(state.parsed, state.digest, config, { ...state.binding, unitId });
  if (current.identity?.state !== "assigned")
    throw Error("Printed identity conflicts with that scanner. No identity decision was saved.");
  if (state.retained) {
    const old = effectiveIdentity(state.retained, config);
    if (old.unitId && old.unitId !== unitId)
      throw Error("The saved report belongs to another scanner; its identity was preserved.");
    return { ...current, id: state.retained.id };
  }
  return current;
}

// Resolve renamed copies before persisting the temporary filename-derived ID.
export async function canonicalDecisionConfig(
  prepared: PreparedPdf,
  next: import("./qa-settings").UnitConfig,
  unitId: string,
) {
  const state = payload(prepared);
  const bridge = desktop();
  if (state.retained || !bridge?.resolveImport) return { config: next };
  const current = preparedDecisionReport(prepared, next, unitId);
  const found = await bridge.resolveImport(current, state.sourceKey, state.binding);
  if (found?.conflict) throw Error(found.conflict);
  const prior = found?.report;
  if (!prior || prior.id === current.id) return { config: next };
  if (
    prior.contentDigest !== state.digest ||
    prior.scanner !== current.scanner ||
    prior.date !== current.date ||
    prior.time !== current.time ||
    effectiveIdentity(prior, next).unitId !== unitId
  )
    throw Error("The saved report belongs to a different scanner or PDF.");
  const assignments = { ...next.assignments };
  delete assignments[current.id];
  const result = assignment({ ...next, assignments }, prior, unitId);
  return {
    config: result,
    retain: () => {
      state.retained = structuredClone(prior);
    },
  };
}
/**
 * Connects a report saved without a scanner to the scanner of the linked folder its PDF is in.
 * The PDF is read again for its printed serial number and must pass the same checks as a new
 * report. Anything doubtful stays as it was. Readings, filing and the saved copy never change.
 */
export async function placeSavedReport(
  file: File,
  reportId: string,
  actions: ImportActions & { storedReport: (id: string) => Report | undefined },
  sourceKey: string,
  binding: ImportBinding,
): Promise<boolean> {
  return withAdmittedImport(binding, async (gate) => {
    const reports = actions.reports?.() ?? [],
      // Not the filed view: writing that back would turn a filing that can be undone into the record.
      saved = actions.storedReport(reportId);
    if (!saved || effectiveIdentity(saved, gate.config).state !== "unassigned") return false;
    const bytes = await file.arrayBuffer(),
      digest = await sha256Hex(bytes);
    if (saved.contentDigest && saved.contentDigest !== digest) return false;
    const { report: parsed } = await readQaPdf(file, bytes, digest);
    gate.check();
    if (parsed.scanner !== saved.scanner) return false;
    const current = identityReport(parsed, digest, gate.config, binding);
    if (current.identity?.state !== "assigned" || current.identity.basis !== "source") return false;
    if (
      identitySetupCandidate(current, gate.config, binding).requiresConfirmation &&
      !folderSettlesScanner(current, gate.config, reports)
    )
      return false;
    const placed: Report = { ...saved, identity: current.identity, contentDigest: digest };
    await saveArchivedReport(
      actions.classifyReport(placed),
      new Uint8Array(bytes),
      placed,
      sourceKey,
      true,
      binding,
    );
    gate.check();
    actions.addReport(placed);
    return true;
  });
}
/** Compatibility primitive; interactive callers use prepare/inspect/confirm/commit explicitly. */
export async function importQaPdf(
  file: File,
  actions: ImportActions,
  sourceKey?: string,
  binding: ImportBinding = {},
): Promise<PdfImportResult> {
  const prepared = await prepareQaPdf(file, actions, sourceKey, binding);
  try {
    return await commitPreparedPdf(prepared, actions);
  } finally {
    discardPreparedPdf(prepared);
  }
}
export async function commitPreparedPdf(
  prepared: PreparedPdf,
  actions: ImportActions,
  unitId?: string,
): Promise<PdfImportResult> {
  const state = payload(prepared);
  if (state.committing) throw Error("This PDF is already being imported");
  await inspectPreparedPdf(prepared, actions.reports?.());
  if (state.committing || state.disposed) throw Error("This PDF preparation changed");
  const binding = { ...state.binding, ...(unitId ? { unitId } : {}) };
  state.committing = true;
  try {
    return await withAdmittedImport(binding, async (gate) => {
      if (state.disposed) throw Error("This PDF preparation changed");
      return commitBoundPdf(state, actions, binding, gate, unitId);
    });
  } finally {
    state.committing = false;
  }
}
async function commitBoundPdf(
  state: PreparedState,
  { classifyReport, addReport }: ImportActions,
  binding: ImportBinding,
  gate: ReturnType<typeof captureImport>,
  unitId?: string,
): Promise<PdfImportResult> {
  const { file, bytes, digest, cached, sourceKey, readMs } = state,
    bridge = desktop();
  let parsed = identityReport(state.parsed, digest, gate.config, binding);
  if (!bridge && state.retained)
    return { report: addReport(state.retained), cached: true, readMs, saved: false };
  const parserKey = state.parsed.id;
  if (state.retained) parsed = { ...parsed, id: state.retained.id };
  if (
    unitId &&
    gate.config.assignments[parsed.id]?.unitId !== unitId &&
    parsed.identity?.basis !== "printed"
  )
    throw Error("The report-only decision was not durably saved. No PDF was imported.");
  const existing = await bridge?.resolveImport?.(parsed, sourceKey, binding);
  gate.check();
  if (existing?.conflict) {
    log("warning", "file", `${file.name}: ${existing.conflict}`);
    throw new Error(existing.conflict);
  }
  if (state.retained && (!existing?.report || existing.report.id !== state.retained.id))
    throw Error("The saved report changed before import. No duplicate was created.");
  if (existing?.report) {
    if (sourceKey && bridge)
      await saveArchivedReport(
        classifyReport(existing.report),
        new Uint8Array(bytes),
        undefined,
        sourceKey,
        true,
        binding,
      );
    gate.check();
    return { report: addReport(existing.report), cached: true, readMs, saved: false };
  }
  if (existing?.contentVariantOf?.length) {
    parsed = { ...parsed, contentVariantOf: [...existing.contentVariantOf] };
    log("warning", "file", `${file.name}: different PDF bytes retained under a distinct report ID`);
  }
  if (Object.hasOwn(parseFilings(localStorage.getItem("qa-filings")), parserKey))
    throw new Error(
      "A legacy filing key may refer to this PDF, but its digest/provenance is unavailable. No record was replaced or duplicated; recover or assign its existing catalog record first",
    );
  let originalUrl: string | undefined;
  let saved = false;
  if (bridge) {
    ({ saved, originalUrl } = await saveArchivedReport(
      classifyReport(parsed),
      new Uint8Array(bytes),
      parsed,
      sourceKey,
      true,
      binding,
    ));
  }
  if (!originalUrl) {
    originalUrl = sourceUrls.get(parsed) ?? URL.createObjectURL(file);
    sourceUrls.set(parsed, originalUrl);
  }
  try {
    gate.check();
  } catch (error) {
    if (originalUrl.startsWith("blob:")) URL.revokeObjectURL(originalUrl);
    throw error;
  }
  return {
    report: addReport({ ...parsed, originalUrl }),
    cached,
    readMs,
    saved,
  };
}

async function sessionFailure(
  file: File,
  code: FailedImport["code"],
  binding: ImportBinding,
): Promise<FailedImport> {
  let id = JSON.stringify([file.name, file.size, file.lastModified]);
  try {
    id = await sha256Hex(await file.arrayBuffer());
  } catch {
    /* preserve the queue entry even when the PDF bytes cannot be opened */
  }
  id = JSON.stringify([
    binding.unitId ?? null,
    binding.sourceId ?? null,
    binding.bindingRevision ?? null,
    id,
  ]);
  return {
    id,
    fileName: file.name,
    code,
    binding: { ...binding },
    archived: false,
    original: file,
    at: new Date().toISOString(),
  };
}

// Cache parsed readings for identical PDFs within this app session.
const parsedReports = new Map<string, Report>();
const CACHE_LIMIT = 512;

async function readQaPdf(file: File, bytes: ArrayBuffer, digest: string) {
  const t0 = performance.now();
  try {
    const key = `${digest}:${file.name}`;
    const previous = parsedReports.get(key);
    if (previous) return { report: previous, cached: true };
    // PDF.js transfers its input buffer to the worker.
    const r = await readInner(file.name, bytes.slice(0));
    if (parsedReports.size >= CACHE_LIMIT) {
      const first = parsedReports.keys().next().value;
      if (first) parsedReports.delete(first);
    }
    parsedReports.set(key, r);
    const ms = Math.round(performance.now() - t0);
    const status = strongestPrintedStatus(r);
    log(
      status !== "OK" ? "warning" : "success",
      "file",
      `Read ${file.name}: ${r.scanner}${r.software && r.software !== "Not available" ? ` (${r.software})` : ""}, looks like ${r.suggested}, ${r.measurements.length} readings, printed ${status}, ${ms} ms`,
    );
    return { report: r, cached: false };
  } catch (e) {
    if (pdfReadErrorCode(e) !== "empty-pdf")
      log("error", "file", `Could not read ${file.name}: ${(e as Error).message}`);
    throw e;
  }
}

type Part = { x: number; end: number; size: number; text: string };
/** Words are less than a letter's height apart; separate table columns are further apart. */
function splitCells(parts: Part[]): string[] {
  const cells: string[] = [];
  let end = -Infinity;
  for (const part of parts) {
    if (!part.text.trim()) continue;
    if (cells.length && part.x - end <= part.size) cells[cells.length - 1] += ` ${part.text}`;
    else cells.push(part.text);
    end = Math.max(end, part.end);
  }
  return cells.map((cell) => cell.trim());
}

/** Preview the printed model only. No cache, import, filing or scanner assignment. */
export async function detectSetupModel(file: File | Uint8Array) {
  const bytes = "arrayBuffer" in file ? await file.arrayBuffer() : new Uint8Array(file).buffer;
  const report = await readInner("preview.pdf", bytes);
  const evidence = report.identity?.modelEvidence;
  if (
    !evidence?.length ||
    report.identity?.evidenceIncomplete ||
    evidence.some((item) => item.model !== report.scanner) ||
    report.identity?.printed.some((item) => item.model && item.model !== report.scanner)
  )
    throw Error("A single printed scanner model is required.");
  return report.scanner;
}

async function readInner(filename: string, bytes: ArrayBuffer) {
  const sizeKb = Math.round(bytes.byteLength / 1024);
  const { pdfjs, task, close } = await openPdf(new Uint8Array(bytes));
  const pages: PdfTextPage[] = [];
  let failed = false;
  try {
    const document = await task.promise;
    for (let n = 1; n <= document.numPages; n++) {
      const page = await document.getPage(n);
      const content = await page.getTextContent();
      type Row = { y: number; order: number; parts: Part[] };
      const rows: Row[] = [];
      const byBand = new Map<number, Row[]>();
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const y = item.transform[5] ?? 0;
        const x = item.transform[4] ?? 0;
        const band = Math.floor(y / 2);
        let row: Row | undefined;
        for (let i = band - 1; i <= band + 1; i++) {
          for (const candidate of byBand.get(i) ?? []) {
            if (Math.abs(candidate.y - y) < 2 && (!row || candidate.order < row.order))
              row = candidate;
          }
        }
        if (!row) {
          row = { y, order: rows.length, parts: [] };
          rows.push(row);
          const bucket = byBand.get(band);
          if (bucket) bucket.push(row);
          else byBand.set(band, [row]);
        }
        row.parts.push({ x, text: item.str, end: x + item.width, size: item.height });
      }
      const printed = rows.sort((a, b) => b.y - a.y).map((r) => r.parts.sort((a, b) => a.x - b.x));
      pages.push({
        page: n,
        lines: printed.map((parts) => parts.map((p) => p.text).join(" ")),
        cells: printed.map(splitCells),
      });
    }
    if (pages.every(({ lines }) => lines.every((line) => !line.trim()))) {
      // Image-only reports have drawing instructions and still need review.
      let blank = true;
      for (let n = 1; n <= document.numPages; n++) {
        const page = await document.getPage(n);
        if ((await page.getOperatorList()).fnArray.length) {
          blank = false;
          break;
        }
      }
      if (blank) throw new PdfReadError("empty-pdf", "The PDF has no page content");
    }
    if (hasOnlyContentsAndPageNumbers(pages)) {
      const textOps = new Set<number>([
        pdfjs.OPS.transform,
        pdfjs.OPS.save,
        pdfjs.OPS.restore,
        pdfjs.OPS.beginText,
        pdfjs.OPS.dependency,
        pdfjs.OPS.setFont,
        pdfjs.OPS.setTextMatrix,
        pdfjs.OPS.showText,
        pdfjs.OPS.endText,
      ]);
      let contentsOnly = true;
      for (let n = 1; n <= document.numPages; n++) {
        const page = await document.getPage(n);
        if (
          !(await page.getOperatorList()).fnArray.every((op) => textOps.has(op)) ||
          (await page.getAnnotations()).length
        ) {
          contentsOnly = false;
          break;
        }
      }
      if (contentsOnly)
        throw new PdfReadError("empty-pdf", "The PDF has only a contents heading and page numbers");
    }
    return {
      ...parseSiemensPages(pages, filename, sizeKb),
      parserRevision: REPORT_PARSER_REVISION,
    };
  } catch (error) {
    failed = !(error instanceof PdfReadError);
    throw error;
  } finally {
    await close(failed);
  }
}

/** Recheck saved PDFs locally without discarding previously recorded readings or exceptions. */
export async function recoverArchivedReport(report: Report) {
  const response = await fetch(report.originalUrl!);
  if (!response.ok) throw new Error("The saved PDF could not be opened");
  const bytes = await response.arrayBuffer();
  if (report.contentDigest && (await sha256Hex(bytes)) !== report.contentDigest.toLowerCase()) {
    throw new Error("The saved PDF does not match this report");
  }
  const parsed = await readInner(report.fileName, bytes.slice(0));
  if (
    parsed.scanner !== report.scanner ||
    parsed.date !== report.date ||
    parsed.time !== report.time
  ) {
    throw new Error("The saved PDF does not match this report");
  }
  const updated = refreshParsedReport(report, parsed);
  return { updated, bytes };
}

export async function isEmptyInboxPdf(filename: string, bytes: Uint8Array) {
  if (!bytes.byteLength) return true;
  try {
    await readInner(filename, new Uint8Array(bytes).buffer);
    return false;
  } catch (error) {
    return pdfReadErrorCode(error) === "empty-pdf";
  }
}
