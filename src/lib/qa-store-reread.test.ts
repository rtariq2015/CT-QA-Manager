import { afterEach, expect, it, vi } from "vitest";
import type { Report } from "./qa-data";
import { parseSiemensPages } from "./qa-parser";
import { COMMON_VOLTAGE_NOTE, REPORT_PARSER_REVISION } from "./qa-parser-upgrade";

const recover = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ saved: true })));
vi.mock("./qa-pdf", () => ({ recoverArchivedReport: recover }));
vi.mock("./qa-library", () => ({ saveArchivedReport: save }));
import { rereadSavedReports } from "./qa-store-reread";

afterEach(() => {
  vi.clearAllMocks();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
  delete window.ctqaPortableEnabled;
});

const lines = (voltage: string[]) => [
  "1. Quality IEC Constancy Noise",
  ...voltage,
  "Test: Typical body mode",
  "Test Parameters Test Results NOT OK",
  "Results for System A",
  "Slice 1 9.1 HU 2.5 ... 7.4 HU",
];
const parse = (voltage: string[]) =>
  parseSiemensPages(
    [
      { page: 1, lines: ["Product Name SOMATOM Drive", "2026-11-11 07:05:14"] },
      { page: 2, lines: lines(voltage) },
    ],
    "synthetic.pdf",
    1,
  );

it("rechecks a saved report for its common voltage in the installed program too", async () => {
  // The installed program keeps its data beside it; 5.9.8 never rechecked saved reports there.
  window.ctqaPortableEnabled = true;
  (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = {};
  const saved: Report = {
    ...parse([]),
    id: "synthetic-saved",
    parserRevision: REPORT_PARSER_REVISION,
    originalUrl: "ctqa://app/saved-report/synthetic.pdf",
  };
  const { refreshParsedReport } = await import("./qa-parser-upgrade");
  const updated = refreshParsedReport(saved, parse(["Common Parameters", "Voltage 120 kV"]));
  recover.mockResolvedValue({ updated, bytes: new ArrayBuffer(4) });
  let reports = [saved];
  await rereadSavedReports({
    storedReports: () => reports,
    currentOverrides: { current: {} },
    setLocalReports: (next) => (reports = next(reports)),
    busy: () => {},
  });
  expect(recover).toHaveBeenCalledExactlyOnceWith(saved);
  expect(save).toHaveBeenCalledTimes(1);
  expect(reports[0]).toMatchObject({
    printedStatus: "NOT OK",
    measurements: [{ kv: 120, value: 9.1 }],
    extractionNotes: expect.arrayContaining([COMMON_VOLTAGE_NOTE]),
  });
  // Once rechecked, it is not read again at the next start.
  await rereadSavedReports({
    storedReports: () => reports,
    currentOverrides: { current: {} },
    setLocalReports: (next) => (reports = next(reports)),
    busy: () => {},
  });
  expect(recover).toHaveBeenCalledTimes(1);
});

it("keeps a hand filing out of the saved record when it rechecks a report", async () => {
  window.ctqaPortableEnabled = true;
  (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = {};
  const saved: Report = {
    ...parse([]),
    id: "synthetic-filed",
    parserRevision: REPORT_PARSER_REVISION,
    originalUrl: "ctqa://app/saved-report/synthetic.pdf",
  };
  const { refreshParsedReport } = await import("./qa-parser-upgrade");
  recover.mockImplementation(async (report: Report) => ({
    updated: refreshParsedReport(report, parse(["Common Parameters", "Voltage 120 kV"])),
    bytes: new ArrayBuffer(4),
  }));
  let reports = [saved];
  await rereadSavedReports({
    storedReports: () => reports,
    currentOverrides: { current: { [saved.id]: "Monthly" } },
    setLocalReports: (next) => (reports = next(reports)),
    busy: () => {},
  });
  // The recheck starts from the saved record, not from the filed view of the pages.
  expect(recover).toHaveBeenCalledExactlyOnceWith(saved);
  expect(reports[0]).toMatchObject({ type: saved.type, needsReview: true });
  expect(reports[0]!.autoFiled).toBe(saved.autoFiled);
  // The folder copy still goes where the filing puts it.
  expect(save.mock.calls[0]![0]).toMatchObject({ type: "Monthly" });
  expect(save.mock.calls[0]![2]).toMatchObject({ type: saved.type, needsReview: true });
});

it("rechecks a saved X.cite report once for the address on its last page", async () => {
  const { needsParserRefresh, XCITE_ADDRESS_NOTE, MONTHLY_TABLES_NOTE } =
    await import("./qa-parser-upgrade");
  const xcite = {
    ...parse([]),
    scanner: "xcite" as const,
    extractionIncomplete: true,
    parserRevision: REPORT_PARSER_REVISION,
    originalUrl: "ctqa://app/saved-report/synthetic.pdf",
  };
  expect(needsParserRefresh(xcite, true)).toBe(true);
  expect(needsParserRefresh({ ...xcite, extractionNotes: [XCITE_ADDRESS_NOTE] }, true)).toBe(true);
  expect(
    needsParserRefresh(
      { ...xcite, extractionNotes: [XCITE_ADDRESS_NOTE, MONTHLY_TABLES_NOTE] },
      true,
    ),
  ).toBe(false);
  expect(needsParserRefresh({ ...xcite, extractionIncomplete: false }, true)).toBe(false);
  const { originalUrl: _url, ...withoutPdf } = xcite;
  expect(needsParserRefresh(withoutPdf, true)).toBe(false);
});

it("rechecks an incomplete report once for slice thickness, contrast and table tests", async () => {
  const { needsParserRefresh, refreshParsedReport, MONTHLY_TABLES_NOTE } =
    await import("./qa-parser-upgrade");
  const reading = {
    metric: "contrast" as const,
    tube: "A" as const,
    slice: 1,
    kv: 120,
    value: 0.000192,
    unit: "1/HUcm",
    lower: 0.000189,
    upper: 0.000195,
    baseline: null,
    page: 9,
    context: "120 kV",
    referenceTest: false,
  };
  const saved = {
    ...parse([]),
    scanner: "flash" as const,
    extractionIncomplete: true,
    parserRevision: REPORT_PARSER_REVISION,
    originalUrl: "ctqa://app/saved-report/synthetic.pdf",
    measurements: [{ ...reading, kernel: "" }],
  };
  expect(needsParserRefresh(saved, true)).toBe(true);
  expect(needsParserRefresh({ ...saved, extractionIncomplete: false }, true)).toBe(false);
  const parsed = {
    ...saved,
    extractionIncomplete: false,
    measurements: [
      { ...reading, kernel: "Br38f", context: "120 kV · Br38f" },
      {
        ...reading,
        metric: "slice" as const,
        unit: "mm",
        value: 5,
        lower: 4,
        upper: 6,
        kernel: "Or37f",
      },
    ],
  };
  const refreshed = refreshParsedReport(saved, parsed);
  // The saved contrast reading without its kernel is replaced, not kept beside the new one.
  expect(refreshed.measurements.map((m) => [m.metric, m.kernel])).toEqual([
    ["contrast", "Br38f"],
    ["slice", "Or37f"],
  ]);
  expect(refreshed.extractionIncomplete).toBe(false);
  expect(needsParserRefresh(refreshed, true)).toBe(false);
  expect(refreshed.extractionNotes).toContain(MONTHLY_TABLES_NOTE);
});
