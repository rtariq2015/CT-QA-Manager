import { afterEach, expect, it, vi } from "vitest";
import type { Report } from "./qa-data";
import { parseSiemensPages } from "./qa-parser";
import { COMMON_VOLTAGE_NOTE, REPORT_PARSER_REVISION } from "./qa-parser-upgrade";

const recover = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn(async () => ({ saved: true })));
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
    currentReports: () => reports,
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
    currentReports: () => reports,
    currentOverrides: { current: {} },
    setLocalReports: (next) => (reports = next(reports)),
    busy: () => {},
  });
  expect(recover).toHaveBeenCalledTimes(1);
});
