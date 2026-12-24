import type { Measurement, Report } from "./qa-data";
import { hasUnassignedMonthlyReadings } from "./qa-monthly-status";
import {
  VB_LAYOUT_NOTE,
  wrappedPrefixNote,
  wrappedExternalNote,
  XCITE_MARKER_NOTE,
  distinctMeasurements,
  isReferenceTest,
  normalizeTestLabel,
} from "./qa-parser-validation";

export const REPORT_PARSER_REVISION = 2;

/** Marks a report read again for a voltage printed once for all tests (5.9.9). */
export const COMMON_VOLTAGE_NOTE = "Read again for a voltage printed once for all tests.";

/**
 * Before 5.9.9, a voltage printed once under "Common Parameters" was not applied to the tests,
 * so readings of a named test had no voltage and the report counted as incomplete. Read such reports once
 * more. The note, not a new revision number, records it, so 5.9.8 can still open the library.
 */
function missesCommonVoltage(report: Report) {
  return (
    report.scanner !== "xcite" &&
    Boolean(report.extractionIncomplete) &&
    report.measurements.some((m) => m.kv === undefined && m.mode) &&
    !report.extractionNotes?.includes(COMMON_VOLTAGE_NOTE)
  );
}

/** Marks an X.cite report read again for the Siemens address on its last page (5.9.10). */
export const XCITE_ADDRESS_NOTE = "Read again for the address on the last page.";

/**
 * Before 5.9.10, the Siemens address on the last page of an X.cite report ("91052 Erlangen") was
 * taken as a damaged slice row, so almost every X.cite report counted as incomplete.
 */
function missesXciteAddress(report: Report) {
  return (
    report.scanner === "xcite" &&
    Boolean(report.extractionIncomplete) &&
    !report.extractionNotes?.includes(XCITE_ADDRESS_NOTE)
  );
}

/** Marks a report read again for slice thickness, contrast and table tests (5.9.11). */
export const MONTHLY_TABLES_NOTE = "Read again for slice thickness, contrast and table tests.";

/**
 * Before 5.9.11, the slice thickness table ("Result" over "System A"), an unnamed Contrast test and an
 * X.cite table test without a voltage each counted as incomplete. Any incomplete report may have one.
 */
function missesMonthlyTables(report: Report) {
  return (
    Boolean(report.extractionIncomplete) && !report.extractionNotes?.includes(MONTHLY_TABLES_NOTE)
  );
}

/** Each recheck above, done by the reader of this version. */
const RECHECK_NOTES = [COMMON_VOLTAGE_NOTE, XCITE_ADDRESS_NOTE, MONTHLY_TABLES_NOTE];

export function needsParserRefresh(report: Report, manuallyFiled = false) {
  const revision = report.parserRevision ?? 0;
  if (!report.originalUrl) return false;
  // A wrapped exception can occur on Daily and manually filed reports too.
  const printedModels = report.identity?.modelEvidence;
  if (
    report.scanner === "xcite" &&
    (!printedModels?.length || printedModels.every(({ model }) => model === "xcite")) &&
    !report.extractionNotes?.includes(XCITE_MARKER_NOTE)
  )
    return true;
  if (
    report.scanner !== "xcite" &&
    printedModels?.some((e) => e.ruleId === "vb.header.model.v1") &&
    printedModels.every(({ model }) => model === report.scanner) &&
    !report.extractionNotes?.includes(VB_LAYOUT_NOTE)
  )
    return true;
  if (missesCommonVoltage(report) || missesXciteAddress(report) || missesMonthlyTables(report))
    return true;
  if (revision >= REPORT_PARSER_REVISION) return false;
  if (hasUnassignedMonthlyReadings(report)) return true;
  if (revision >= 1 || manuallyFiled) return false;
  if (report.needsReview) return true;
  if (report.scanner === "xcite") return false;
  const sections = report.printedSections ?? [];
  return (
    sections.some(({ label }) =>
      /^(?:Reference\s+)?(?:Lightmarker|External Lightm\.|Sag\.\/Cor\. Lightm\.|Topogram Pos\.|Table Position)$/i.test(
        label,
      ),
    ) ||
    (report.type === "Monthly" &&
      sections.length > 0 &&
      sections.every(({ label }) => isReferenceTest(label)))
  );
}

// The same reading apart from its voltage or kernel: a saved one without them is replaced by one with them.
const sameReading = (saved: Measurement, parsed: Measurement) =>
  saved.metric === parsed.metric &&
  saved.tube === parsed.tube &&
  saved.slice === parsed.slice &&
  saved.value === parsed.value &&
  saved.lower === parsed.lower &&
  saved.upper === parsed.upper &&
  saved.unit === parsed.unit &&
  saved.baseline === parsed.baseline &&
  saved.page === parsed.page &&
  saved.mode === parsed.mode &&
  (saved.kernel === parsed.kernel || (!saved.kernel && Boolean(parsed.kernel))) &&
  saved.referenceDate === parsed.referenceDate &&
  (saved.kv === parsed.kv || (saved.kv === undefined && parsed.kv !== undefined));

export function refreshParsedReport(saved: Report, parsed: Report): Report {
  const printedStatus =
    saved.printedStatus === "NOT OK" || parsed.printedStatus === "NOT OK"
      ? "NOT OK"
      : saved.printedStatus === "Aborted" || parsed.printedStatus === "Aborted"
        ? "Aborted"
        : saved.printedStatus === "OK" || parsed.printedStatus === "OK"
          ? "OK"
          : "Not available";
  const printedSections = [...(parsed.printedSections ?? [])];
  for (const section of saved.printedSections ?? []) {
    const label = normalizeTestLabel(section.label);
    const index = printedSections.findIndex(
      (item) => item.label === label && item.page === section.page,
    );
    // An older reader could drop a wrapped "External" prefix. Never credit
    // both tests for the same row. Preserve all saved adverse evidence.
    if (
      index < 0 &&
      saved.scanner === "xcite" &&
      section.status === "OK" &&
      parsed.extractionNotes?.includes(wrappedExternalNote(section.page)) &&
      /^light\s*marker$/i.test(label) &&
      parsed.printedSections?.some(
        (item) => item.page === section.page && /^external light\s*marker$/i.test(item.label),
      )
    )
      continue;
    if (
      index < 0 &&
      saved.scanner === "xcite" &&
      section.status === "OK" &&
      parsed.extractionNotes?.includes(wrappedPrefixNote(section.page)) &&
      parsed.printedSections?.some(
        (item) =>
          item.page === section.page &&
          /^(?:Reference |Sagittal\/Coronal )/i.test(item.label) &&
          item.label.replace(/^Reference /i, "").replace(/^Sagittal\/Coronal /i, "") === label,
      )
    )
      continue;
    if (index < 0) printedSections.push({ ...section, label });
    else if (
      section.status === "NOT OK" ||
      (section.status === "Aborted" && printedSections[index]?.status !== "NOT OK")
    )
      printedSections[index] = { ...section, label };
  }
  const replaced = (m: Measurement) =>
    parsed.measurements.some(
      (p) => sameReading(m, p) && (m.kv !== p.kv || (m.kernel ?? "") !== (p.kernel ?? "")),
    );
  const kept = saved.measurements.filter((m) => !replaced(m));
  const covered = saved.measurements.every((m) =>
    parsed.measurements.some((p) => sameReading(m, p)),
  );
  // Keep older evidence, but do not verify a report with competing values
  // for the same printed measurement after re-extraction.
  const changed =
    !covered &&
    kept.some((old) =>
      parsed.measurements.some(
        (m) =>
          old.metric === m.metric &&
          old.page === m.page &&
          old.context === m.context &&
          old.referenceTest === m.referenceTest &&
          old.unit === m.unit &&
          (old.value !== m.value ||
            old.lower !== m.lower ||
            old.upper !== m.upper ||
            old.baseline !== m.baseline),
      ),
    );
  return {
    ...saved,
    needsReview: true,
    program:
      parsed.program === "unknown"
        ? (saved.program ?? "unknown")
        : (parsed.program ?? saved.program ?? "unknown"),
    parserRevision: REPORT_PARSER_REVISION,
    printedStatus,
    printedSections,
    measurements: distinctMeasurements([...kept, ...parsed.measurements]),
    // Only when the new reading finds every saved reading may it decide that nothing is missing.
    extractionIncomplete: Boolean(
      changed || (covered ? false : saved.extractionIncomplete) || parsed.extractionIncomplete,
    ),
    extractionNotes: [
      ...(parsed.extractionNotes ?? []).filter(
        (note) => note !== XCITE_MARKER_NOTE && !RECHECK_NOTES.includes(note),
      ),
      ...(changed
        ? ["Saved and newly extracted readings differ. Compare with the original PDF."]
        : []),
      ...RECHECK_NOTES,
      ...(saved.scanner === "xcite" ? [XCITE_MARKER_NOTE] : []),
    ],
  };
}
