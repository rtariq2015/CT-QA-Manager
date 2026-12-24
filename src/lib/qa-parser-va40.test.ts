import { describe, expect, it } from "vitest";
import { parseSiemensPages, type PdfTextPage } from "./qa-parser";
import { triage } from "./qa-triage";

import { monthlyCoverage } from "./qa-monthly-status";
import { needsParserRefresh, refreshParsedReport } from "./qa-parser-upgrade";

const footer = "Example Imaging Center | SOMATOM X.cite | Serial Number: 123456 | Customer ID: 7890";
const cover: PdfTextPage = { page: 1, lines: ["SOMATOM X.cite", "Daily QA", footer] };
const dailySummary: PdfTextPage = { page: 3, lines: ["Summary", "Function Start Time Result", "Homogeneity (IEC Constancy) 08/01/2025 6:16:19 AM", " OK", "Noise (IEC Constancy) 08/01/2025 6:17:02 AM", " OK", footer] };

describe("SOMATOM X.cite (VA40A) reports", () => {
  it("reads the US date, single tube noise and suggests Daily", () => {
    const r = parseSiemensPages([cover, dailySummary, { page: 17, lines: ["2 Noise (IEC Constancy)", "Voltage 100 kV", "Kernel Br40d", "Result", "Slice Results for System A [HU] Status", "Tolerance: 6.83 … 9.25", "6 8.21 In Tol.", "7 8.29 In Tol.", footer] }], "x.pdf", 10);
    expect(r.scanner).toBe("xcite");
    expect(r.date).toBe("2025-08-01");
    expect(r.time).toBe("06:16:19");
    expect(r.suggested).toBe("Daily");
    expect(r.measurements).toHaveLength(2);
    expect(r.measurements[0]).toMatchObject({ metric: "noise", value: 8.21, lower: 6.83, upper: 9.25, tube: "A", kv: 100 });
    expect(triage(r).autoFiled).toBe(true);
  });
  it("keeps the printed Not OK sagittal light marker 4.00 mm and holds it for review", () => {
    const summary: PdfTextPage = { page: 3, lines: ["Summary", "Calibration 03/03/2024 6:19:58 AM", " OK", "Lightmarker (IEC Constancy) 03/03/2024 6:24:01 AM", " OK", "Sagittal/Coronal Lightmarker (IEC Constancy) 03/03/2024 6:24:30 AM", " Not OK", "Topogram Positioning (IEC Constancy) 03/03/2024 6:25:43 AM", " OK"] };
    const page: PdfTextPage = { page: 8, lines: ["3 Sagittal/Coronal Lightmarker (IEC", "Constancy)", "Result", "Mode Description Sagittal Lightmarker[mm] Coronal Lightmarker[mm] Status", "Tolerance: -2.00 … 2.00 Tolerance: -2.00 … 2.00", "120kV; FFS2x2;", "32x0.6mm; Adult Body;", "Aa", "  S_t_a_t_u_s.NotOkError.9.S_t_a_t_u_s 4.00 -1.00", "   S_t_a_t_u_s.NotOkError.9.S_t_a_t_u_s Out Tol.", footer] };
    const r = parseSiemensPages([{ page: 1, lines: ["SOMATOM X.cite", "IEC Constancy", footer] }, summary, page], "m.pdf", 10);
    expect(r.suggested).toBe("Monthly");
    expect(r.printedStatus).toBe("NOT OK");
    expect(r.printedSections?.find(s => s.label === "Sagittal/Coronal Lightmarker")?.status).toBe("NOT OK");
    expect(r.measurements.map(m => m.value)).toEqual([4, -1]);
    expect(triage(r).needsReview).toBe(true);
  });
  it("keeps a printed exception on a later summary page", () => {
    const continuation: PdfTextPage = {
      page: 4,
      lines: ["Summary", "Lightmarker (IEC Constancy) 08/01/2025 6:17:42 AM Not OK"],
    };
    const noise: PdfTextPage = {
      page: 5,
      lines: ["2 Noise (IEC Constancy)", "Slice Results for System A [HU] Status", "Tolerance: 6.83 … 9.25", "6 8.21 In Tol."],
    };
    const r = parseSiemensPages([cover, dailySummary, continuation, noise], "continued.pdf", 10);
    expect(r.printedSections).toContainEqual({ label: "Lightmarker", status: "NOT OK", page: 4 });
    expect(r.printedStatus).toBe("NOT OK");
    expect(triage(r).needsReview).toBe(true);
  });
  it("reads complete numbers with four or more digits", () => {
    const page: PdfTextPage = {
      page: 4,
      lines: ["2 Noise (IEC Constancy)", "Slice Results for System A [HU] Status", "Tolerance: 1000 … 2,000", "6 1500 In Tol."],
    };
    const r = parseSiemensPages([cover, dailySummary, page], "numbers.pdf", 10);
    expect(r.measurements).toHaveLength(1);
    expect(r.measurements[0]).toMatchObject({ value: 1500, lower: 1000, upper: 2000 });
  });
  it.each([
    { metric: "noise", table: ["2 Noise (IEC Constancy)", "Slice Results for System A [HU] Status", "Tolerance: 6.83 … 9.25", "6 8.21 In Tol.", "7 — In Tol.", "8 8.29 In Tol."], completeValues: [8.21, 8.25, 8.29] },
    { metric: "noise", table: ["2 Noise (IEC Constancy)", "Slice Results for System A [HU] Status", "Tolerance: 6.83 … 9.25", "6 8.21 In Tol.", "7", "8 8.29 In Tol."], completeValues: [8.21, 8.25, 8.29] },
    { metric: "slice", table: ["2 Slice (IEC Constancy)", "Slice System A [mm]", "6 0.9 1.0 0.8 … 1.2 In Tol.", "7", "8", "9 1.1 1.0 0.8 … 1.2 In Tol."], completeValues: [0.9, 1, 1, 1.1] },
  ])("discriminates missing $metric slices from a complete table", ({ metric, table, completeValues }) => {
    for (const damaged of [false, true]) {
      const rows = table.map(line => !damaged && /^7(?: — In Tol\.)?$|^8$/.test(line)
        ? `${line[0]} ${metric === "noise" ? "8.25" : "1.0 1.0 0.8 … 1.2"} In Tol.` : line);
      rows.splice(1, 0, "2.1.1 Body mode", "Voltage 100 kV");
      const report = parseSiemensPages([cover, dailySummary, { page: 4, lines: [...rows, footer] }], "controlled.pdf", 10);
      expect(report.measurements.map(m => m.metric)).toEqual(Array(damaged ? 2 : completeValues.length).fill(metric));
      expect(report.measurements.map(m => m.value)).toEqual(damaged ? [completeValues[0], completeValues.at(-1)] : completeValues);
      expect(report.measurements.map(m => m.slice)).toEqual(damaged ? [6, metric === "noise" ? 8 : 9] : completeValues.map((_, i) => 6 + i));
      expect(report).toMatchObject({ printedStatus: "OK", extractionIncomplete: damaged });
      expect(triage(report)).toMatchObject({ type: "Daily", needsReview: damaged });
    }
  });
  it("keeps a readable table complete when a bare page number follows the last row", () => {
    const page: PdfTextPage = { page: 7, lines: [
      "2 Noise (IEC Constancy)", "2.1.1 Body mode", "Voltage 100 kV", "Slice Results for System A [HU] Status", "Tolerance: 6.83 … 9.25",
      "6 8.21 In Tol.", "7", footer,
    ] };
    const report = parseSiemensPages([cover, dailySummary, page], "complete.pdf", 10);
    expect(report.measurements).toHaveLength(1);
    expect(report.extractionIncomplete).toBe(false);
  });
  it("does not count the Siemens address on the last page as a missing slice", () => {
    const table = [
      "2 Noise (IEC Constancy)", "2.1.1 Body mode", "Voltage 100 kV", "Slice Results for System A [HU] Status", "Tolerance: 6.83 … 9.25",
      "6 8.21 In Tol.", "7 8.25 In Tol.", footer,
    ];
    const address = { page: 8, lines: ["Siemens Healthcare Headquarters", "Henkestr. 127", "91052 Erlangen", "Germany"] };
    const complete = parseSiemensPages([cover, dailySummary, { page: 7, lines: table }, address], "address.pdf", 10);
    expect(complete.measurements).toHaveLength(2);
    expect(complete.extractionIncomplete).toBe(false);
    // Damaged rows still count wherever they are: under the header, out of sequence, alone on a page.
    expect(parseSiemensPages([cover, dailySummary, { page: 7, lines: ["2 Noise (IEC Constancy)", "2.1.1 Body mode", "Voltage 100 kV", "Slice Results for System A [HU] Status", "Tolerance: 6.83 … 9.25", "6 8.21 In Tol.", footer] }, { page: 8, lines: ["7 — In Tol.", footer] }, address], "address.pdf", 10).extractionIncomplete).toBe(true);
    // A damaged first row right under the table header still counts.
    const damaged = [...table.slice(0, 5), "6 — In Tol.", ...table.slice(6)];
    expect(parseSiemensPages([cover, dailySummary, { page: 7, lines: damaged }, address], "address.pdf", 10).extractionIncomplete).toBe(true);
  });
  it.each([[1, 2, 4], [4, 6, 7]])("flags a damaged row of a slice-thickness table with slices %i, %i, %i", (...slices) => {
    const row = (n: number) => `${n} 1.0 1.0 0.8 … 1.2 In Tol.`;
    const table = (damaged?: number) => [
      "5 Slice (IEC Constancy)", "5.1.1 Body mode", "Voltage 120 kV", "Slice System A [mm] Status", "Reference Tolerance",
      ...slices.map((n) => (n === damaged ? `${n} — 1.0 0.8 … 1.2 In Tol.` : row(n))), footer,
    ];
    const read = (damaged?: number) => parseSiemensPages([cover, dailySummary, { page: 7, lines: table(damaged) }], "thickness.pdf", 10);
    expect(read().extractionIncomplete).toBe(false);
    expect(read().measurements).toHaveLength(3);
    for (const damaged of slices) expect(read(damaged)).toMatchObject({ extractionIncomplete: true, measurements: { length: 2 } });
  });
  it("retains the printed MTF reference values", () => {
    const page: PdfTextPage = {
      page: 4,
      lines: ["2 MTF (IEC Constancy)", "Slice 50% [lp/cm] 10% [lp/cm]", "Tolerance: 10 … 20 Tolerance: 20 … 30", "6 12.9 12.2 24.5 24.7 In Tol."],
    };
    const r = parseSiemensPages([cover, dailySummary, page], "reference.pdf", 10);
    expect(r.measurements).toMatchObject([
      { metric: "mtf50", value: 12.9, baseline: 12.2 },
      { metric: "mtf10", value: 24.5, baseline: 24.7 },
    ]);
  });
  it("identifies both reference and routine results from X.cite test headings", () => {
    const limits = "Tolerance: 10 … 20 Tolerance: 20 … 30";
    const rows = ["Slice 50% [lp/cm] 10% [lp/cm]", limits, "6 12.9 12.2 24.5 24.7 In Tol."];
    const mixedSummary: PdfTextPage = { page: 3, lines: [
      "Summary", "Reference\tMTF (IEC Constancy) 08/01/2025 6:16:19 AM Not OK",
      "MTF (IEC Constancy) 08/01/2025 6:17:02 AM OK",
    ] };
    const r = parseSiemensPages([cover, mixedSummary, { page: 4, lines: [
      "2 Reference MTF (IEC Constancy)", "2.1.1 Typical Body Mode", ...rows,
      "3 MTF (IEC Constancy)", "3.1.1 Typical Body Mode", ...rows,
    ] }], "mixed.pdf", 10);
    expect(r.printedSections).toEqual([{ label: "Reference MTF", status: "NOT OK", page: 3 }, { label: "MTF", status: "OK", page: 3 }]);
    expect(r.measurements.map(({ metric, referenceTest }) => ({ metric, referenceTest }))).toEqual([
      { metric: "mtf50", referenceTest: true }, { metric: "mtf10", referenceTest: true },
      { metric: "mtf50", referenceTest: false }, { metric: "mtf10", referenceTest: false },
    ]);
  });
});

it("keeps a printed exception from a summary explicitly marked continued", () => {
  const result = parseSiemensPages([cover, dailySummary, {
    page: 4,
    lines: ["Summary (continued)", "Noise (IEC Constancy) 08/01/2025 6:20:00 AM Not   OK"],
  }], "summary-continued.pdf", 10);
  expect(result.printedSections).toContainEqual({ label: "Noise", status: "NOT OK", page: 4 });
  expect(triage(result).needsReview).toBe(true);
});

it("keeps an aborted X.cite Daily report in the exception queue", () => {
  const result = parseSiemensPages([cover, {
    page: 2, lines: ["Summary", "Phantom Position Check 07/01/2026 6:00:00 AM Aborted"],
  }], "aborted.pdf", 5);
  expect(triage(result)).toMatchObject({ type: "Daily", autoFiled: true, needsReview: true, printedStatus: "Aborted" });
  expect(result.printedSections).toEqual([{ label: "Phantom Position Check", status: "Aborted", page: 2 }]);
});

it("reads the same results when a facility name is printed between any two lines", () => {
  const pages: string[][] = [
    ["2 Noise (IEC Constancy)", "2.1.1 Body mode", "Voltage 100 kV", "Kernel Br40d", "Slice Results for System A [HU] Status", "Tolerance: 6.83 … 9.25", "6 8.21 In Tol.", "7 8.29 In Tol."],
    ["3 MTF (IEC Constancy)", "3.1.1 Body mode", "Voltage 100 kV", "Slice 50% [lp/cm] 10% [lp/cm]", "Tolerance: 10 … 20 Tolerance: 20 … 30", "6 12.9 12.2 24.5 24.7 In Tol."],
    ["4 Slice (IEC Constancy)", "4.1.1 Body mode", "Voltage 100 kV", "Slice System A [mm]", "6 0.9 1.0 0.8 … 1.2 In Tol."],
    ["5 Sagittal/Coronal Lightmarker (IEC Constancy)", "5.1.1 Body mode", "Voltage 120 kV", "Mode Description Sagittal Lightmarker[mm] Coronal Lightmarker[mm] Status", "Tolerance: -2.00 … 2.00 Tolerance: -2.00 … 2.00", "120kV; FFS2x2;", "32x0.6mm; Adult Body;", "4.00 -1.00", "Out Tol."],
  ];
  const read = (body: string[][]) => parseSiemensPages([cover, dailySummary, ...body.map((lines, i) => ({ page: i + 4, lines: [...lines, footer] }))], "facility.pdf", 10);
  const expected = read(pages);
  expect(expected.measurements.map(m => m.value)).toEqual([8.21, 8.29, 12.9, 24.5, 0.9, 4, -1]);
  expect(expected.extractionIncomplete).toBe(false);
  for (const facility of ["Example Imaging Center", "Example\u00a0Imaging Center 100 Synthetic St 11111", "EXAMPLE 100 Synthetic St"])
    for (const [p, lines] of pages.entries())
      for (let at = 0; at <= lines.length; at++)
        expect(read(pages.map((page, i) => i === p ? [...page.slice(0, at), facility, ...page.slice(at)] : page))).toEqual(expected);
});

it.each(["Test", "Mode", "Slice", "Position", "Kern", "Voltage", "Tolerance", "Not OK", "Out Tol", "Body Imaging", ""])(
  "keeps every printed result when the facility is called %j",
  (facility) => {
    const read = (end: string) => parseSiemensPages([
      { page: 1, lines: ["SOMATOM X.cite", end] },
      { ...dailySummary, lines: dailySummary.lines.map(l => l === footer ? end : l) },
      { page: 4, lines: ["2 Noise (IEC Constancy)", "2.1.1 Body mode", "Voltage 100 kV", "Kernel Br40d", "Slice Results for System A [HU] Status", "Tolerance: 6.83 … 9.25", "6 8.21 In Tol.", end] },
      { page: 5, lines: ["3 Lightmarker (IEC Constancy)", "3.1.1 Body mode", "Voltage 120 kV", "Mode Description Result [mm] Status", "Tolerance: -2.00 … 2.00", "120kV; FFS2x2;", "Body;", "4.00", "Out Tol.", end] },
      { page: 6, lines: ["4 Slice (IEC Constancy)", "Test Results NOT OK", end] },
    ], "label.pdf", 10);
    const report = read(footer.replace("Example Imaging Center", facility));
    expect(report.measurements.map(m => m.value)).toEqual([8.21, 4]);
    expect(report.printedStatus).toBe("NOT OK");
    // Only the copied identity text may differ: it quotes the footer.
    expect({ ...report, identity: null }).toEqual({ ...read(footer), identity: null });
  },
);

it("reads an X.cite table test complete although it prints no voltage or mode", () => {
  const summary: PdfTextPage = { page: 2, lines: ["Summary", "Function Start Time Result", "Table Positioning (IEC Constancy) 11/03/2026 7:46:32 AM", " OK", footer] };
  const rows = ["Position 1 -300.00 -301.00 … -299.00 -300.00 -301.00 … -299.00", "Position 2 0.00 -1.00 … 1.00 0.00 -1.00 … 1.00"];
  const read = (body: string[]) => parseSiemensPages([{ page: 1, lines: ["SOMATOM X.cite", "IEC Constancy", footer] }, summary, { page: 4, lines: [
    "1 Table Positioning (IEC Constancy)", "Result", "Position Continuous Move [mm] Stepwise Move [mm]", "Tolerance Tolerance", ...body, footer,
  ] }], "table.pdf", 5);
  const r = read(rows);
  expect(r.measurements.map((m) => [m.metric, m.value, m.lower, m.upper])).toEqual([
    ["table", -300, -301, -299], ["table", -300, -301, -299], ["table", 0, -1, 1], ["table", 0, -1, 1],
  ]);
  expect(r.extractionIncomplete).toBe(false);
  // A damaged row is still flagged.
  expect(read([...rows, "Position 3 300.00"]).extractionIncomplete).toBe(true);
});

it("still flags a missing voltage on X.cite readings other than the table test", () => {
  const r = parseSiemensPages([cover, dailySummary, { page: 7, lines: ["2 Noise (IEC Constancy)", "2.1.1 Body mode", "Slice Results for System A [HU] Status", "Tolerance: 6.83 … 9.25", "6 8.21 In Tol.", footer] }], "noise.pdf", 10);
  expect(r.measurements).toHaveLength(1);
  expect(r.extractionIncomplete).toBe(true);
});

describe("X.cite monthly evidence", () => {
  const parse = (labels: string[], status = "OK", details: string[] = []) =>
    parseSiemensPages([
      { page: 1, lines: ["SOMATOM X.cite", "IEC Constancy", footer] },
      { page: 3, lines: ["Summary", ...labels.flatMap(label => [
        ...(`${label} (IEC Constancy) 02/01/2025 7:15:00 AM`).split("\n"), status,
      ])] },
      { page: 4, lines: details },
    ], "synthetic.pdf", 10);
  const base = ["Calibration", "Lightmarker", "Sagittal/Coronal Lightmarker", "Topogram Positioning", "Slice", "Homogeneity", "Noise", "MTF"];
  it("counts distinct matches across reports without substituting other OK rows", () => {
    const reports = [base, ["Contrast"], ["Table\nPositioning"], ["External\nLightmarker"]].map(labels => triage(parse(labels)));
    for (const n of [1,2,3,4]) {
      const c = monthlyCoverage(reports.slice(0,n), "xcite", "2025-02");
      expect(c.done).toBe(4+n);
      expect(c.missing.some(x => x.metric === "externalmarker")).toBe(n < 4);
    }
  });
  it("keeps external marker readings separate and retains the printed failure", () => {
    const r = triage(parse(["External Light Marker"], "Not OK", [
      "3 External Light Marker (IEC Constancy)", "3.1.1 Body mode", "Voltage 120 kV",
      "Mode Description Result [mm] Status", "Tolerance: -2.00 … 2.00", "120kV; FFS2x2;", "Body;", "4.00", "Out Tol.", footer,
    ]));
    expect(r.measurements[0]).toMatchObject({metric:"externalmarker", value:4});
    expect(r).toMatchObject({printedStatus:"NOT OK", needsReview:true, type:"Monthly"});
    expect(monthlyCoverage([r],"xcite","2025-02").done).toBe(1);
  });
  it("rechecks a saved report once and avoids double counting a repaired label", () => {
    const saved = {...parse(["Lightmarker"]), originalUrl:"blob:test", extractionNotes:[], parserRevision:2};
    expect(needsParserRefresh(saved)).toBe(true);
    const updated = refreshParsedReport(saved, parse(["External\nLightmarker"]));
    expect(needsParserRefresh(updated)).toBe(false);
    expect(monthlyCoverage([triage(updated)],"xcite","2025-02").done).toBe(1);
    const separate = refreshParsedReport(saved, parse(["External Lightmarker"]));
    expect(monthlyCoverage([triage(separate)],"xcite","2025-02").done).toBe(2);
    expect(triage(parse(["Reference External Lightmarker"])).type).toBe("Other");
  });
});
