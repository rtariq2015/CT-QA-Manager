import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { _reset, setConnection } from "./qa-logger";
import { parseSiemensPages } from "./qa-parser";
import { QaProvider, useQa } from "./qa-store";

const wrapper = ({ children }: { children: ReactNode }) => <QaProvider>{children}</QaProvider>;
const app = window as { ctqaDesktop?: object };
const report = (n: number) => ({
  ...parseSiemensPages(
    [{ page: 1, lines: ["Product Name SOMATOM Drive", `2026-11-${10 + n} 07:49:14`] }],
    `synthetic-${n}.pdf`,
    1,
  ),
  id: `report-${n}`,
});
beforeEach(() => _reset());
afterEach(() => {
  vi.useRealTimers();
  delete app.ctqaDesktop;
});
async function open() {
  const hook = renderHook(() => useQa(), { wrapper });
  await waitFor(() => expect(hook.result.current.settingsReady).toBe(true));
  // Only whether this is the desktop app matters here; no scan or file access takes place.
  app.ctqaDesktop = {};
  vi.useFakeTimers();
  return { ...hook, ids: () => hook.result.current.reports.map(({ id }) => id) };
}

it("catches pages up twice a second during a folder scan, while every report is kept", async () => {
  const { result, ids } = await open();
  act(() => setConnection({ state: "reading" }));
  for (const n of [1, 2, 3]) act(() => void result.current.addReport(report(n)));
  expect(ids()).toEqual([]);
  act(() => void vi.advanceTimersByTime(499));
  expect(ids()).toEqual([]);
  act(() => void vi.advanceTimersByTime(1));
  expect(ids()).toEqual(["report-3", "report-2", "report-1"]);
});
it("shows everything as soon as the scan ends, and redraws at once outside a scan", async () => {
  const { result, ids } = await open();
  act(() => setConnection({ state: "reading" }));
  act(() => void result.current.addReport(report(1)));
  expect(ids()).toEqual([]);
  act(() => setConnection({ state: "ready" }));
  expect(ids()).toEqual(["report-1"]);
  act(() => void result.current.addReport(report(2)));
  expect(ids()).toEqual(["report-2", "report-1"]);
});
it("files a report that the pages have not shown yet", async () => {
  const { result, ids } = await open();
  act(() => setConnection({ state: "reading" }));
  act(() => void result.current.addReport(report(1)));
  expect(ids()).toEqual([]);
  delete app.ctqaDesktop;
  await act(async () => expect(await result.current.file("report-1", "Monthly")).toBe(true));
  act(() => setConnection({ state: "ready" }));
  expect(result.current.reports).toEqual([
    expect.objectContaining({ id: "report-1", type: "Monthly" }),
  ]);
});
