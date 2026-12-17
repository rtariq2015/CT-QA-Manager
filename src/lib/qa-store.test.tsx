import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { type ReactNode } from "react";
import { newUnit } from "./qa-identity";
import { normalizeConfig } from "./qa-settings";
import { QaProvider, useQa } from "./qa-store";
import { parseSiemensPages } from "./qa-parser";
import { matchingReviewReports, reviewMatchKey } from "./qa-review-matching";
import { buildCsv } from "./qa-library";
import { reportResult } from "./qa-report-status";
import { DEFAULT, SETTINGS_KEY } from "./qa-settings";

const wrapper = ({ children }: { children: ReactNode }) => <QaProvider>{children}</QaProvider>;

it("filing and undo change classification without clearing printed NOT OK", async () => {
  const { result } = renderHook(() => useQa(), { wrapper });
  await waitFor(()=>expect(result.current.settingsReady).toBe(true));
  const addReport = result.current.addReport;
  const report = parseSiemensPages([
    { page: 1, lines: ["Product Name SOMATOM Drive", "2026-11-02 07:49:14"] },
    { page: 2, lines: ["1. Quality IEC Constancy Noise OK....3", "5. Quality IEC Constancy Homogeneity / Water NOT OK"] },
  ], "filing-check.pdf", 98);
  act(() => result.current.addReport(report));
  const initialType = result.current.reports.find(r => r.id === report.id)!.type;
  await act(async () => { await result.current.file(report.id, "Monthly"); });
  expect(result.current.reports.find(r => r.id === report.id)).toMatchObject({ type: "Monthly", needsReview: false, printedStatus: "NOT OK" });
  expect(result.current.pending.some(r => r.id === report.id)).toBe(false);
  const restored = JSON.parse(JSON.stringify(result.current.reports.find(r => r.id === report.id)));
  expect(reportResult(restored).label).toBe("Printed NOT OK");
  expect(buildCsv([restored])).toContain("NOT OK");
  act(() => {
    expect(addReport(report)).toMatchObject({ type: "Monthly", needsReview: false, printedStatus: "NOT OK" });
  });
  await act(async () => { await result.current.undo(); });
  expect(result.current.reports.find(r => r.id === report.id)).toMatchObject({ type: initialType, needsReview: true, printedStatus: "NOT OK" });
  expect(result.current.pending.some(r => r.id === report.id)).toBe(true);
});

it("starts with an empty library and preserves real filings from older backups", async () => {
  const { result } = renderHook(() => useQa(), { wrapper });
  await waitFor(()=>expect(result.current.settingsReady).toBe(true));
  expect(result.current.reports).toEqual([]);

  const report = parseSiemensPages([
    { page: 1, lines: ["Product Name SOMATOM Drive", "2026-11-02 07:49:14"] },
  ], "backup-check.pdf", 98);
  await act(async () => { await result.current.restoreFilings({ r42: "Daily", [report.id]: "Monthly" }); });
  act(() => { result.current.addReport(report); });
  expect(result.current.reports).toHaveLength(1);
  expect(result.current.reports[0]).toMatchObject({ id: report.id, type: "Monthly" });
  expect(result.current.overrides).toEqual({ r42:"Daily", [report.id]: "Monthly" });
  await act(async () => { await result.current.restoreFilings({}); });
});

it("uses the current local day and saved QA schedule in live mode", () => {
  vi.setSystemTime(new Date(2027, 0, 31, 23, 30));
  try {
    const { result } = renderHook(() => useQa(), { wrapper });
    expect(result.current.today).toBe("2027-01-31");
    act(() => {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT, dueDay: 17, days: "weekdays" }));
      window.dispatchEvent(new Event("ctqa:settings"));
    });
    expect(result.current.schedule).toMatchObject({ dueDay: 17, days: "weekdays" });
  } finally {
    localStorage.removeItem(SETTINGS_KEY);
    vi.useRealTimers();
  }
});

it("keeps failed imports in their own inbox and suppresses repeats after review", async () => {
  const { result } = renderHook(() => useQa(), { wrapper });
  const failure = {
    id: "example", fileName: "unrecognized.pdf", at: "2026-11-23T12:00:00Z",
    code: "scanner-unrecognized" as const, archived: false,
  };
  act(() => {
    result.current.addFailedImport(failure);
    result.current.addFailedImport(failure);
  });
  expect(result.current.failedImports).toEqual([failure]);
  expect(result.current.reports).toEqual([]);
  await act(async () => result.current.markFailedImportReviewed(failure));
  act(() => result.current.addFailedImport(failure));
  expect(result.current.failedImports).toEqual([]);
});

it("only files confirmed matching reports and undoes the group without losing flags", async () => {
  const unit=newUnit("Synthetic Drive","drive");
  localStorage.setItem(SETTINGS_KEY,JSON.stringify(normalizeConfig({...DEFAULT,schemaVersion:2,units:[unit],sources:[],assignments:{}})));
  const { result } = renderHook(() => useQa(), { wrapper });
  await waitFor(()=>expect(result.current.settingsReady).toBe(true));
  const report = {
    ...parseSiemensPages([
      { page: 1, lines: ["Product Name SOMATOM Drive", "Software Version syngo CT VB30A", "2026-11-02 07:49:14"] },
      { page: 2, lines: ["1. Quality IEC Constancy Noise OK........3"] },
      { page: 3, lines: ["1. Quality IEC Constancy Noise", "Test: Body mode", "Voltage 120 kV", "Results for System A", "Slice 1 3.8 HU", "Tolerance 2.5 ... 4.4 HU"] },
    ], "batch-a.pdf", 20), originalUrl: "blob:batch",identity:{state:"assigned" as const,unitId:unit.id,archiveRoot:unit.archiveRoot,printed:[]},
  };
  const copy = { ...report, id: "batch-copy", fileName: "batch-b.pdf" };
  const otherScanner = { ...report, id: "batch-edge", scanner: "edge" as const };
  const failed = { ...report, id: "batch-not-ok", printedStatus: "NOT OK" as const };
  const incomplete = { ...report, id: "batch-partial", extractionIncomplete: true };
  const changedLayout = { ...report, id: "batch-layout", pages: 4 };
  const outOfLimit = {
    ...report, id: "batch-limits", measurements: report.measurements.map((m) => ({ ...m, value: m.upper + 1 })),
  };

  act(() => {
    for (const item of [report, copy, otherScanner, failed, incomplete, changedLayout, outOfLimit]) {
      result.current.addReport(item);
    }
  });
  expect(matchingReviewReports(report, result.current.pending).map(({ id }) => id).sort()).toEqual([report.id, copy.id].sort());
  const key = reviewMatchKey(report);
  expect(key).toBeTruthy();
  await act(async () => {
    await expect(result.current.fileMatching([report.id, copy.id, failed.id], key!, "Daily")).resolves.toEqual({ filed: 0, stopped: true });
    await expect(result.current.fileMatching([report.id, copy.id], key!, "Daily")).resolves.toMatchObject({ filed: 2, stopped: false, batchId: expect.any(Number) });
  });
  expect(result.current.pending.map(({ id }) => id)).toEqual(expect.arrayContaining([failed.id, incomplete.id, otherScanner.id, changedLayout.id, outOfLimit.id]));
  expect(result.current.reports.find(({ id }) => id === failed.id)?.printedStatus).toBe("NOT OK");
  await act(async () => { await result.current.undo(); });
  expect(result.current.pending).toHaveLength(7);
  expect(result.current.overrides).toEqual({});
});

it("clears only the rescanned folder's resolved warnings", () => {
  const { result } = renderHook(() => useQa(), { wrapper });
  const issue = (id: string, sourceId: string, extra = {}) => ({
    id,
    fileName: `${id}.pdf`,
    at: "2026-12-16T12:00:00Z",
    code: "archive-integrity" as const,
    archived: false,
    binding: { sourceId },
    ...extra,
  });
  const all = [
    issue("resolved", "source-a"),
    issue("still-there", "source-a"),
    issue("other-folder", "source-b"),
    issue("preserved-pdf", "source-a", { archived: true }),
    issue("session-pdf", "source-a", { original: new File(["x"], "x.pdf") }),
  ];
  act(() => all.forEach((entry) => result.current.addFailedImport(entry)));
  act(() => result.current.keepSourceIssues("source-a", new Set(["still-there"]), []));
  expect(result.current.failedImports.map(({ id }) => id).sort()).toEqual([
    "other-folder",
    "preserved-pdf",
    "session-pdf",
    "still-there",
  ]);
});

it("keeps warnings from a subfolder the scan could not read", () => {
  const { result } = renderHook(() => useQa(), { wrapper });
  const files = [
    "2026/June/held.pdf",
    "2026\\June\\held.pdf",
    "2026/June 2/resolved.pdf",
    "2026/resolved.pdf",
  ];
  act(() =>
    files.forEach((relativePath) =>
      result.current.addFailedImport({
        id: relativePath,
        fileName: "synthetic.pdf",
        at: "2026-12-16T12:00:00Z",
        code: "archive-integrity",
        archived: false,
        binding: { sourceId: "source-a", relativePath },
      }),
    ),
  );
  act(() => result.current.keepSourceIssues("source-a", new Set(), ["2026/June", "2026\\June"]));
  expect(result.current.failedImports.map(({ id }) => id).sort()).toEqual(files.slice(0, 2).sort());
});

it("lists saved reports newest first after a restart", async () => {
  const saved = (id: string, time: string) => ({
    ...parseSiemensPages(
      [{ page: 1, lines: ["Product Name SOMATOM Drive", "1. Quality Daily Noise OK...1", time] }],
      `${id}.pdf`,
      1,
    ),
    id,
  });
  Object.assign(window, {
    ctqaDesktop: {
      readSettings: async () => null,
      compareSettings: async () => {},
      // The library answers in the order of its stored file names.
      listCatalog: async () => [
        saved("early", "2026-12-15 06:10:00"),
        saved("latest", "2026-12-16 14:30:00"),
        saved("oldest", "2026-11-02 06:10:00"),
        saved("same-day", "2026-12-16 06:10:00"),
      ],
      listFailedImports: async () => [],
    },
  });
  try {
    const { result } = renderHook(() => useQa(), { wrapper });
    await waitFor(() => expect(result.current.reports).toHaveLength(4));
    expect(result.current.reports.map(({ id }) => id)).toEqual([
      "latest",
      "same-day",
      "early",
      "oldest",
    ]);
  } finally {
    delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
  }
});
