import { describe, expect, it } from "vitest";
import { parseSiemensPages } from "./qa-parser";
import { readingQuality } from "./qa-reading-quality";
import { monthlyCoverage } from "./qa-monthly-status";
import { refreshParsedReport, needsParserRefresh } from "./qa-parser-upgrade";

const footer = "Test Facility | SOMATOM X.cite | Serial Number: 000120 | Customer ID: 1234";
const stamp = "02/01/2025 6:15:00 AM";
const summary = (test: string) => [test + " (IEC Constancy) " + stamp + " OK"];
function read(rows: string[], ...details: string[][]) {
  return parseSiemensPages(
    [
      { page: 1, lines: ["SOMATOM X.cite", "IEC Constancy", footer] },
      { page: 2, lines: ["Summary", "Function Start Time Result", ...rows, footer] },
      ...details.map((lines, i) => ({ page: i + 3, lines: [...lines, footer] })),
    ],
    "test.pdf",
    20,
  );
}
const mode = ["2.3.1 Typical head mode", "Voltage 100 kV", "Kernel Br22"];
const noise = [
  "2 Noise (IEC Constancy)",
  ...mode,
  "Slice Results for System A [HU] Status",
  "Reference Tolerance",
];
const positions = ["Slice 1", "Position Result [HU]", "Reference Tolerance"];
const water = [
  "1 Homogeneity (IEC Constancy)",
  ...mode,
  "1.3.1.1 Results for System A",
  "Water Value Results",
  "Slice Result [HU]",
  "Reference Tolerance",
  "1 0.1 0.2 -2 … 3",
  ...positions,
  "Center 0.1 0.2 -2 … 3",
  "Diff.3 -0.4 0.0 -3 … 3",
];
const continuation = [
  ...positions,
  "Diff.6 0.2 0.1 -3 … 3",
  "Diff.9 0.5 0.1 -3 … 3",
  "Diff.12 0.4 0.1 -3 … 3",
];
describe("individual limits and split VA40 tables", () => {
  it("retains the slice, baseline, and printed range of each row", () => {
    const r = read(summary("Noise"), [
      ...noise,
      "1 6.2 6.0 5.0 … 7.0 In Tol.",
      "2 9.0 7.1 6.2 … 8.4 Out Tol.",
    ]);
    expect(r.measurements).toMatchObject([
      {
        metric: "noise",
        slice: 1,
        baseline: 6,
        value: 6.2,
        lower: 5,
        upper: 7,
        mode: "Head mode",
        kv: 100,
        kernel: "Br22",
      },
      { metric: "noise", slice: 2, baseline: 7.1, value: 9, lower: 6.2, upper: 8.4 },
    ]);
    expect(readingQuality(r).state).toBe("discrepancy");
  });
  it.each([[], ["1 6.2 ... 7.0"], ["1 6.2 6.0 8 … 7 In Tol."]])(
    "keeps damaged and empty tables partial",
    (...lines) => {
      const r = read(summary("Noise"), [...noise, ...lines]);
      expect(r.extractionIncomplete).toBe(true);
      expect(r.measurements).toHaveLength(0);
    },
  );
  it("links only a complete continued slice and keeps original page numbers", () => {
    const r = read(summary("Homogeneity"), water, continuation);
    expect(r.measurements.map((m) => m.page)).toEqual([3, 3, 4, 4, 4]);
    expect(r.measurements.filter((m) => m.metric === "water")).toHaveLength(1);
    expect(r.extractionIncomplete).toBe(false);
    expect(readingQuality(r).state).toBe("verified");
    expect(readingQuality(read(summary("Homogeneity"), water, [], continuation)).state).toBe(
      "partial",
    );
    for (const altered of [
      continuation.slice(0, -1),
      [...continuation, continuation.at(-1)!],
      ["Slice 2", ...continuation.slice(1)],
    ]) {
      expect(read(summary("Homogeneity"), water, altered).extractionIncomplete).toBe(true);
    }
  });
  it("reads an explicitly split pair of marker headings", () => {
    const r = read(summary("Sagittal/Coronal Lightmarker"), [
      "3 Sagittal/Coronal Lightmarker (IEC",
      "Constancy)",
      "Sagittal Lightmarker Coronal Lightmarker",
      "Mode Description Status",
      "[mm] [mm]",
      "Tolerance: -3 … 3 Tolerance: -2 … 2",
      "100kV; FFS2x2;",
      "24x0.5mm; Adult Body; 1.25 -0.5 OK",
    ]);
    expect(r.measurements).toMatchObject([
      { metric: "sagcor", kv: 100, mode: "Adult Body", value: 1.25, lower: -3 },
      { metric: "sagcor", value: -0.5, upper: 2 },
    ]);
    expect(readingQuality(r).state).toBe("verified");
  });
  it("attaches split contrast limits only to the three corresponding measurement columns", () => {
    const header = [
      "3 Contrast (IEC Constancy)",
      ...mode,
      "Contrast Scale",
      "Slice Water [HU] CT Air [HU] Status",
      "[1/HUcm]",
      "Tolerance:",
      "Tolerance: Tolerance:",
      "0.0001900 … 0.000200",
      "-5.00 … 5.00 -1,005.00 … -995.00",
      "0",
    ];
    const r = read(
      summary("Contrast"),
      [...header, "1 -1.24 -999.70 0.0001930 In Tol."],
      ["2 -1.14 -999.70 0.0001930 In Tol."],
    );
    expect(r.measurements.slice(3)).toMatchObject([
      { metric: "water", lower: -5 },
      { metric: "air", lower: -1005 },
      { metric: "contrast", upper: 0.0002, page: 4 },
    ]);
    expect(readingQuality(r).state).toBe("verified");
    expect(read(summary("Contrast"), header).extractionIncomplete).toBe(true);
  });
  it("keeps reference-only reports separate even with Calibration and a wrapped label", () => {
    const r = read(
      [
        "Calibration " + stamp + " OK",
        "Lightmarker (IEC Constancy " + stamp + " OK",
        "Reference)",
        "Image Inspection (Constancy Reference) " + stamp + " OK",
        "Table Positioning (IEC Constancy Reference) " + stamp + " OK",
      ],
      [
        "1 Lightmarker (IEC",
        "Constancy Reference)",
        "Mode Description Result [mm] Status",
        "Tolerance: -2 … 2",
        "100kV; Adult Head; 0.6 OK",
      ],
    );
    expect(r.program).toBe("other");
    expect(r.suggested).toBe("Other");
    expect(r.printedSections?.map((s) => s.label)).toEqual([
      "Calibration",
      "Reference Lightmarker",
      "Reference Image Inspection",
      "Reference Table Positioning",
    ]);
    expect(r.measurements).toMatchObject([{ metric: "lightmarker", referenceTest: true }]);
    const saved = {
      ...r,
      type: "Monthly" as const,
      originalUrl: "blob:local",
      extractionNotes: [],
      extractionIncomplete: true,
      printedSections: r.printedSections!.slice(0, 1),
      measurements: r.measurements.map(({ kv: _kv, mode: _mode, ...m }) => ({
        ...m,
        referenceTest: false,
        context: "Voltage unknown · Mode unknown · Tube A · Result",
      })),
    };
    expect(needsParserRefresh(saved, true)).toBe(true);
    const updated = refreshParsedReport(saved, r);
    expect(updated.measurements).toHaveLength(1);
    expect(updated.program).toBe("other");
    for (const report of [r, updated]) {
      const c = monthlyCoverage([report], "xcite", "2025-02");
      expect(c.done).toBe(0);
      expect(c.items.find((item) => item.metric === "lightmarker")?.history[0]?.reference).toBe(
        true,
      );
    }
    expect(refreshParsedReport({ ...saved, printedStatus: "NOT OK" }, r).printedStatus).toBe(
      "NOT OK",
    );
  });
});
