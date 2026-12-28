import type { Measurement } from "./qa-data";

export const normalizeTestLabel = (label: string) => label.replace(/\s+/g, " ").trim();
export const isReferenceTest = (label: string) => /^Reference\s+/i.test(label.trim());
export function referenceSummary(sections: { label: string }[]) {
  return (
    sections.some(({ label }) => isReferenceTest(label)) &&
    sections.every(({ label }) => isReferenceTest(label) || /^Calibration$/i.test(label))
  );
}

// The checklist and reading checks must recognize the same printed names.
export const monthlyTestNames = {
  lightmarker: /^light\s*marker$/i,
  sagcor: /^(?:sagittal\s*\/\s*coronal|sag\.?\s*\/\s*cor\.?) light\s*(?:marker|m\.)$/i,
  topogram: /^topogram (?:position(?:ing)?|pos\.)$/i,
  slice: /^slice(?: thickness)?$/i,
  mtf50: /^mtf(?: \(spatial resolution\))?$/i,
  table: /^table position(?:ing)?$/i,
  externalmarker: /^external light\s*(?:marker|m\.)$/i,
  contrast: /^contrast(?: scale)?$/i,
};

export function validReportTimestamp(date: string, time: string): boolean {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/** Preserve any distinct result or limit even when the printed context repeats. */
export function distinctMeasurements(
  measurements: Measurement[],
  acrossPages = false,
): Measurement[] {
  const keys = measurements.map((measurement) => {
    const { metric, context, value, lower, upper, baseline, unit, referenceDate, page } =
      measurement;
    return JSON.stringify([
      metric,
      normalizeTestLabel(context),
      measurement.tube,
      measurement.slice,
      measurement.mode,
      measurement.kv,
      measurement.kernel,
      value,
      lower,
      upper,
      baseline,
      unit,
      referenceDate,
      acrossPages ? null : page,
    ]);
  });
  const attributed = new Set(
    keys.filter((_, index) => measurements[index]?.referenceTest !== undefined),
  );
  const seen = new Set<string>();
  return measurements.filter(({ referenceTest }, index) => {
    const key = keys[index]!;
    // A reread can identify the test for a reading already saved by an older parser.
    if (referenceTest === undefined && attributed.has(key)) return false;
    const runKey = `${key}:${referenceTest}`;
    if (seen.has(runKey)) return false;
    seen.add(runKey);
    return true;
  });
}

// A PDF's U+2212 is a minus sign. Never treat a range dash as a sign.
export const signedNumbers = (line: string) => line.replace(/\u2212[ \t\u00a0]*(?=\d)/g, "-");

export const VB_LAYOUT_NOTE = "Checked VB summary line breaks and system columns.";
export const XCITE_MARKER_NOTE =
  "Checked X.cite summary line breaks, movement limits and minus signs.";
export const XCITE_TABLE_LAYOUT_NOTE =
  "Checked X.cite per-slice limits, position rows and split measurement headers.";
export const XCITE_REFERENCE_NOTE = "Reference-only X.cite constancy summary.";
export const wrappedExternalNote = (page: number) =>
  `Joined a wrapped external light marker label on page ${page}.`;
export const wrappedPrefixNote = (page: number) =>
  `Rejoined reference or directional marker labels on page ${page}.`;
