import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it } from "vitest";
import { _reset, getLog, setConnection } from "./qa-logger";
import { parseSiemensPages } from "./qa-parser";
import { getScanHistory, startScan } from "./qa-scan-log";
import { QaProvider, useQa } from "./qa-store";

const report = (id: string) => ({
  ...parseSiemensPages(
    [{ page: 1, lines: ["Product Name SOMATOM Drive", "2026-11-02 07:49:14"] }],
    "synthetic.pdf",
    1,
  ),
  id,
  printedStatus: "NOT OK" as const,
  needsReview: true,
  autoFiled: true,
  type: "Monthly" as const,
});
beforeEach(() => {
  localStorage.clear();
  _reset();
});

it("counts distinct review IDs while keeping duplicate file, printed status and archive totals", () => {
  const scan = startScan("selected-files");
  const first = report("same-id");
  scan.recordRead({ report: first, cached: false, readMs: 30, saved: true });
  scan.recordRead({
    report: { ...first, fileName: "copy.pdf" },
    cached: true,
    readMs: 1,
    saved: false,
    archiveError: "synthetic failure",
  });
  scan.recordRead({ report: report("true-repeat-id"), cached: false, readMs: 50, saved: true });
  scan.recordRead({ report: report("changed-bytes-id"), cached: true, readMs: 1, saved: false });
  const summary = scan.finish(4);
  expect(summary).toMatchObject({
    found: 4,
    read: 4,
    cached: 2,
    saved: 2,
    archiveFailed: 1,
    printedNotOk: 4,
    automaticallyFiled: { Monthly: 4 },
    queuedForReview: 3,
    filedForReview: 3,
    duplicateReads: 1,
    reviewReasons: { "printed-not-ok": 3 },
    reportsByScanner: { drive: 4 },
    readTimingMs: { median: 30, p95: 50 },
  });
  expect(getScanHistory()).toEqual([summary]);
  expect(first.printedStatus).toBe("NOT OK");
  const next = startScan("local");
  next.recordRead({ report: first, cached: true, readMs: 0, saved: false });
  expect(next.finish(1)).toMatchObject({
    queuedForReview: 1,
    filedForReview: 1,
    duplicateReads: 0,
  });
});

it("counts review when a previously clean ID first needs review in this scan", () => {
  const scan = startScan("local");
  scan.recordRead({
    report: { ...report("one"), needsReview: false, printedStatus: "OK" },
    cached: false,
    readMs: 1,
    saved: false,
  });
  for (let n = 0; n < 2; n++)
    scan.recordRead({ report: report("one"), cached: true, readMs: 1, saved: false });
  expect(scan.finish(3)).toMatchObject({
    read: 3,
    printedNotOk: 2,
    queuedForReview: 1,
    filedForReview: 1,
    duplicateReads: 2,
  });
});

it("explains reuse instead of claiming another report was sent to Review, even during batched scans", async () => {
  const wrapper = ({ children }: { children: ReactNode }) => <QaProvider>{children}</QaProvider>;
  const { result } = renderHook(() => useQa(), { wrapper });
  await waitFor(() => expect(result.current.settingsReady).toBe(true));
  act(() => setConnection({ state: "reading" }));
  act(() => {
    result.current.addReport(report("reused"));
    result.current.addReport(report("reused"));
  });
  const messages = getLog()
    .filter((entry) => entry.area === "filing")
    .map((entry) => entry.message);
  expect(messages.filter((message) => message.includes("sent to Review"))).toHaveLength(1);
  expect(
    messages.some((message) => message.includes("reused existing report; review still required")),
  ).toBe(true);
  act(() => setConnection({ state: "ready" }));
  expect(result.current.reports).toHaveLength(1);
  expect(result.current.reports[0]?.printedStatus).toBe("NOT OK");
});
