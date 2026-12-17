import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { QaProvider, useQa } from "./qa-store";
import { DEFAULT, normalizeConfig, SETTINGS_KEY } from "./qa-settings";
import { newUnit } from "./qa-identity";
import { parseSiemensPages } from "./qa-parser";
import { reviewMatchKey } from "./qa-review-matching";
import { importsReady, pauseImports } from "./qa-import-gate";

class CatchEffects extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <div>Unexpected effect failure</div> : this.props.children;
  }
}
const wrapper = ({ children }: { children: ReactNode }) => (
  <CatchEffects>
    <QaProvider>{children}</QaProvider>
  </CatchEffects>
);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  pauseImports();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
const legacy = '{"r42":"Monthly","constructor":"Daily","__proto__":"Other"}';
async function ready(clean = false) {
  const unit = newUnit("Synthetic Drive", "drive");
  localStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify(
      normalizeConfig({
        ...DEFAULT,
        schemaVersion: 2,
        units: [unit],
        sources: [],
        assignments: {},
      }),
    ),
  );
  localStorage.setItem("qa-filings", legacy);
  const hook = renderHook(() => useQa(), { wrapper });
  await waitFor(() => expect(hook.result.current.settingsReady).toBe(true));
  const report = {
    ...parseSiemensPages(
      [
        {
          page: 1,
          lines: [
            "Product Name SOMATOM Drive",
            "Software Version syngo CT VB30A",
            "2026-12-15 07:05:14",
          ],
        },
        {
          page: 2,
          lines: [
            "1. Quality IEC Constancy Noise OK....3",
            ...(clean ? [] : ["2. Quality IEC Constancy Homogeneity NOT OK....4"]),
          ],
        },
        {
          page: 3,
          lines: [
            "1. Quality IEC Constancy Noise",
            "Test: Body mode",
            "Voltage 120 kV",
            "Results for System A",
            "Slice 1 3.8 HU",
            "Tolerance 2.5 ... 4.4 HU",
          ],
        },
      ],
      "synthetic.pdf",
      1,
    ),
    id: "synthetic-a",
    originalUrl: "blob:synthetic-fixture",
    identity: {
      state: "assigned" as const,
      unitId: unit.id,
      archiveRoot: unit.archiveRoot,
      printed: [],
    },
  };
  const second = { ...report, id: "synthetic-b", fileName: "second.pdf" };
  act(() => {
    hook.result.current.addReport(report);
    hook.result.current.addReport(second);
  });
  return { ...hook, report, second };
}
it.each(["single", "acknowledge", "group", "undo"])(
  "does not claim durable %s success when storage refuses the write",
  async (operation) => {
    const h = await ready(operation === "group");
    if (operation === "group") expect(reviewMatchKey(h.report)).toBeTruthy();
    if (operation === "undo")
      await act(async () => {
        expect(await h.result.current.file(h.report.id, "Monthly")).toBe(true);
      });
    const before = localStorage.getItem("qa-filings"),
      overrides = h.result.current.overrides,
      history = h.result.current.history;
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === "qa-filings")
        throw new DOMException("SYNTHETIC storage quota", "QuotaExceededError");
      return write.call(this, key, value);
    });
    let accepted: unknown;
    await act(async () => {
      if (operation === "group")
        accepted = await h.result.current.fileMatching(
          [h.report.id, h.second.id],
          reviewMatchKey(h.report)!,
          "Daily",
        );
      else if (operation === "undo") accepted = await h.result.current.undo();
      else
        accepted = await h.result.current.file(
          h.report.id,
          operation === "acknowledge" ? h.result.current.reports[0]!.type : "Monthly",
        );
    });
    expect(accepted).toEqual(
      operation === "group"
        ? { filed: 0, stopped: true }
        : operation === "undo"
          ? undefined
          : false,
    );
    expect(h.result.current.overrides).toEqual(overrides);
    expect(h.result.current.history).toEqual(history);
    expect(localStorage.getItem("qa-filings")).toBe(before);
    expect(h.result.current.reports.find((r) => r.id === h.report.id)?.measurements).toEqual(
      h.report.measurements,
    );
  },
);
it.each(["security", "malformed"])(
  "preserves prior decisions on %s storage failure",
  async (failure) => {
    const h = await ready();
    const before = h.result.current.overrides;
    if (failure === "malformed") localStorage.setItem("qa-filings", "SYNTHETIC malformed map");
    else {
      const read = Storage.prototype.getItem;
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
        if (key === "qa-filings") throw new DOMException("SYNTHETIC denied", "SecurityError");
        return read.call(this, key);
      });
    }
    let accepted: unknown;
    await act(async () => {
      accepted = await h.result.current.file(h.report.id, "Monthly");
    });
    expect(accepted).toBe(false);
    expect(h.result.current.overrides).toEqual(before);
    expect(h.result.current.history).toEqual([]);
  },
);
it("commits rapid operations and atomic group/undo maps before success, retaining special keys after provider recreation", async () => {
  const h = await ready(true),
    key = reviewMatchKey(h.report)!;
  expect(key).toBeTruthy();
  const write = vi.spyOn(Storage.prototype, "setItem");
  let batch: Awaited<ReturnType<typeof h.result.current.fileMatching>>;
  await act(async () => {
    batch = await h.result.current.fileMatching([h.report.id, h.second.id], key, "Monthly");
  });
  expect(batch!).toMatchObject({ filed: 2, stopped: false });
  expect(write.mock.calls.filter(([k]) => k === "qa-filings")).toHaveLength(1);
  expect(JSON.parse(localStorage.getItem("qa-filings")!)).toMatchObject({
    [h.report.id]: "Monthly",
    [h.second.id]: "Monthly",
    r42: "Monthly",
  });
  await act(async () => {
    await h.result.current.undo();
  });
  expect(JSON.parse(localStorage.getItem("qa-filings")!)).toEqual(JSON.parse(legacy));
  await act(async () => {
    await Promise.all([
      h.result.current.file(h.report.id, "Daily"),
      h.result.current.file(h.second.id, "Monthly"),
    ]);
  });
  expect(h.result.current.history).toHaveLength(2);
  const durable = localStorage.getItem("qa-filings");
  h.unmount();
  const remounted = renderHook(() => useQa(), { wrapper });
  await waitFor(() => expect(remounted.result.current.settingsReady).toBe(true));
  expect(remounted.result.current.overrides).toEqual(JSON.parse(durable!));
  for (const id of ["constructor", "__proto__", "toString", "r123"]) {
    act(() => remounted.result.current.addReport({ ...h.report, id }));
    await act(async () => {
      expect(await remounted.result.current.file(id, "Other")).toBe(true);
    });
    expect(Object.hasOwn(JSON.parse(localStorage.getItem("qa-filings")!), id)).toBe(true);
  }
});
it("does not retry a failed decision in an effect and restores history only after successful explicit writes", async () => {
  const h = await ready(),
    write = Storage.prototype.setItem;
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    k,
    v,
  ) {
    if (k === "qa-filings") throw new DOMException("SYNTHETIC denied", "SecurityError");
    return write.call(this, k, v);
  });
  await act(async () => {
    expect(await h.result.current.file(h.report.id, "Monthly")).toBe(false);
  });
  const attempts = spy.mock.calls.filter(([k]) => k === "qa-filings").length;
  expect(importsReady()).toBe(false);
  act(() => window.dispatchEvent(new Event("focus")));
  await act(async () => Promise.resolve());
  expect(spy.mock.calls.filter(([k]) => k === "qa-filings")).toHaveLength(attempts);
  spy.mockRestore();
  await act(async () => {
    expect(await h.result.current.file(h.report.id, "Monthly")).toBe(true);
  });
  expect(importsReady()).toBe(true);
  await act(async () => {
    expect(await h.result.current.restoreFilings(JSON.parse(legacy))).toBe(true);
  });
  expect(h.result.current.history).toEqual([]);
  expect(localStorage.getItem("qa-filings")).toBe(legacy);
});
it("refuses stale persisted decisions and preserves external keys", async () => {
  const h = await ready(),
    before = h.result.current.overrides;
  const external = { ...JSON.parse(legacy), external: "Other" };
  localStorage.setItem("qa-filings", JSON.stringify(external));
  await act(async () => {
    expect(await h.result.current.file(h.report.id, "Monthly")).toBe(false);
  });
  expect(JSON.parse(localStorage.getItem("qa-filings")!)).toEqual(external);
  expect(h.result.current.overrides).toEqual(before);
  expect(h.result.current.history).toEqual([]);
  expect(importsReady()).toBe(false);
});
it("a failed settings/filing restore rolls back without clearing filing history", async () => {
  const h = await ready();
  await act(async () => {
    expect(await h.result.current.file(h.report.id, "Monthly")).toBe(true);
  });
  const history = h.result.current.history,
    overrides = h.result.current.overrides,
    dueDay = h.result.current.config.dueDay,
    write = Storage.prototype.setItem;
  let denied = false;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === "qa-filings" && !denied) {
      denied = true;
      throw new DOMException("SYNTHETIC restore quota", "QuotaExceededError");
    }
    return write.call(this, key, value);
  });
  await act(async () => {
    await expect(
      h.result.current.saveConfig({ ...h.result.current.config, dueDay: 17 }, { r42: "Daily" }),
    ).rejects.toThrow(/preimage restored/);
  });
  expect(h.result.current.overrides).toEqual(overrides);
  expect(h.result.current.history).toEqual(history);
  expect(h.result.current.config.dueDay).toBe(dueDay);
  expect(JSON.parse(localStorage.getItem("qa-filings")!)).toEqual(overrides);
  expect(h.result.current.settingsReady).toBe(true);
});
it("filing/group/undo are metadata-only even with a desktop bridge present", async () => {
  const h = await ready(true);
  await waitFor(() => expect(h.result.current.catalogReadyForScan).toBe(true));
  const saveCopy = vi.fn(async () => {
    throw Error("Archive writes are forbidden for filing");
  });
  (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = { saveCopy };
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(Error("PDF fetch is forbidden for filing"));
  await act(async () => {
    expect(await h.result.current.file(h.report.id, "Monthly")).toBe(true);
    await h.result.current.undo();
  });
  await act(async () => {
    expect(
      await h.result.current.fileMatching(
        [h.report.id, h.second.id],
        reviewMatchKey(h.report)!,
        "Daily",
      ),
    ).toMatchObject({ filed: 2, stopped: false });
    await h.result.current.undo();
  });
  expect(saveCopy).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(h.result.current.reports.find((r) => r.id === h.report.id)?.measurements).toEqual(
    h.report.measurements,
  );
});
it("settings-only save cannot bypass a filing pause, and stale handlers are refused", async () => {
  const h = await ready(),
    write = Storage.prototype.setItem,
    oldFile = h.result.current.file;
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    k,
    v,
  ) {
    if (k === "qa-filings") throw new DOMException("SYNTHETIC quota", "QuotaExceededError");
    return write.call(this, k, v);
  });
  await act(async () => {
    expect(await h.result.current.file(h.report.id, "Monthly")).toBe(false);
  });
  await act(async () => h.result.current.saveConfig({ ...h.result.current.config, dueDay: 17 }));
  expect(importsReady()).toBe(false);
  spy.mockRestore();
  await act(async () => {
    expect(await oldFile(h.report.id, "Monthly")).toBe(false);
    expect(await h.result.current.file(h.report.id, "Monthly")).toBe(true);
  });
  expect(importsReady()).toBe(true);
});
