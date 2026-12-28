import { expect, it } from "vitest";
import type { Measurement, Report } from "./qa-data";
import {
  MONTHLY_TABLES_NOTE,
  needsParserRefresh,
  refreshParsedReport,
  XCITE_ADDRESS_NOTE,
} from "./qa-parser-upgrade";
import { XCITE_MARKER_NOTE, XCITE_TABLE_LAYOUT_NOTE } from "./qa-parser-validation";

function reading(metric: Measurement["metric"], context = "Slice 1"): Measurement {
  return {
    metric,
    context,
    value: 1,
    unit: metric === "sagcor" ? "mm" : "HU",
    lower: 0,
    upper: 2,
    baseline: null,
    page: 4,
    referenceTest: false,
  };
}
function saved(...labels: string[]): Report {
  return {
    id: "synthetic",
    scanner: "xcite",
    date: "2026-01-05",
    time: "12:30:00",
    fileName: "synthetic.pdf",
    sizeKb: 1,
    type: "Daily",
    suggested: "Daily",
    confidence: "likely",
    needsReview: false,
    pages: 8,
    parserRevision: 2,
    originalUrl: "ctqa://app/saved-report/synthetic.pdf",
    printedStatus: "OK",
    printedSections: labels.map((label) => ({ label, status: "OK", page: 3 })),
    extractionNotes: [XCITE_MARKER_NOTE, XCITE_ADDRESS_NOTE, MONTHLY_TABLES_NOTE],
    measurements: [],
  };
}
it.each(["Noise", "Homogeneity", "Sagittal/Coronal Lightmarker", "Contrast"])(
  "rechecks missing %s once even after prior revision 2 upgrades and manual filing",
  (label) => {
    const old = saved(label);
    expect(needsParserRefresh(old, true)).toBe(true);
    const updated = refreshParsedReport(old, { ...old, extractionIncomplete: true });
    expect(updated.extractionNotes).toContain(XCITE_TABLE_LAYOUT_NOTE);
    expect(needsParserRefresh(updated, true)).toBe(false);
  },
);
it("skips complete Daily reports and targets partial measurements without crediting unrelated or reference rows", () => {
  const daily = {
    ...saved("Noise", "Homogeneity"),
    measurements: [reading("noise"), reading("homogeneity")],
  };
  expect(needsParserRefresh(daily)).toBe(false);
  expect(needsParserRefresh({ ...daily, extractionIncomplete: true })).toBe(true);
  expect(needsParserRefresh({ ...daily, measurements: [reading("noise"), reading("water")] })).toBe(
    true,
  );
  expect(
    needsParserRefresh({
      ...daily,
      measurements: [reading("noise"), { ...reading("homogeneity"), referenceTest: true }],
    }),
  ).toBe(true);
});
it("does not reread other layouts, unrelated X.cite tests or unavailable PDFs", () => {
  expect(needsParserRefresh({ ...saved("Contrast"), scanner: "drive" })).toBe(false);
  expect(needsParserRefresh(saved("Table Positioning"))).toBe(false);
  const { originalUrl: _url, ...withoutPDF } = saved("Noise");
  expect(needsParserRefresh(withoutPDF)).toBe(false);
});
it("preserves filing, printed exceptions and distinct marker positions and reference runs when adding voltage", () => {
  const old: Report = {
    ...saved("Sagittal/Coronal Lightmarker"),
    type: "Monthly",
    printedStatus: "NOT OK",
    extractionIncomplete: true,
    printedSections: [{ label: "Sagittal/Coronal Lightmarker", status: "NOT OK", page: 3 }],
    measurements: [
      reading("sagcor", "Sagittal"),
      reading("sagcor", "Coronal"),
      { ...reading("sagcor", "Coronal"), referenceTest: true },
    ],
  };
  const fresh = { ...reading("sagcor", "120 kV · Coronal"), kv: 120 };
  const updated = refreshParsedReport(old, {
    ...saved("Sagittal/Coronal Lightmarker"),
    measurements: [fresh],
  });
  expect(updated).toMatchObject({
    id: old.id,
    type: "Monthly",
    printedStatus: "NOT OK",
    printedSections: old.printedSections,
    extractionIncomplete: true,
  });
  expect(updated.measurements).toEqual([old.measurements[0], old.measurements[2], fresh]);
  expect(needsParserRefresh(updated, true)).toBe(false);
});
