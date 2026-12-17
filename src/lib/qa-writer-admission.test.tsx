import { subscribe } from "./qa-logger";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { QaProvider, useQa } from "./qa-store";
import { DEFAULT, normalizeConfig, SETTINGS_KEY } from "./qa-settings";
import { newUnit } from "./qa-identity";
import { parseSiemensPages } from "./qa-parser";
import { holdQaWrites, qaWriteGeneration, withQaWriteAdmission } from "./qa-write-barrier";
import { importsReady, pauseImports } from "./qa-import-gate";
import { reviewMatchKey } from "./qa-review-matching";
const wrapper = ({ children }: { children: ReactNode }) => <QaProvider>{children}</QaProvider>;
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  pauseImports();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
async function ready() {
  const unit = newUnit("Synthetic Drive", "drive");
  const config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 2,
    units: [unit],
    sources: [],
    assignments: {},
  });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
  const h = renderHook(() => useQa(), { wrapper });
  await waitFor(() => expect(h.result.current.catalogReadyForScan).toBe(true));
  const parsed = parseSiemensPages(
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
          "2. Quality IEC Constancy Homogeneity NOT OK....4",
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
  );
  const first = {
    ...parsed,
    id: "synthetic-a",
    identity: {
      state: "assigned" as const,
      unitId: unit.id,
      archiveRoot: unit.archiveRoot,
      printed: [],
    },
  };
  const second = { ...first, id: "synthetic-b" };
  act(() => {
    h.result.current.addReport(first);
    h.result.current.addReport(second);
  });
  return { ...h, first, second };
}
it("actual provider queues rapid filings and Undo recomputes current history; printed data/identity remain exact", async () => {
  const h = await ready(),
    original = structuredClone(h.first);
  await act(async () => {
    const a = h.result.current.file(h.first.id, "Daily"),
      b = h.result.current.file(h.second.id, "Monthly");
    expect(await a).toBe(true);
    expect(await b).toBe(true);
  });
  expect(h.result.current.history.map((x) => x.id)).toEqual([h.second.id, h.first.id]);
  await act(async () => {
    await h.result.current.undo();
  });
  expect(h.result.current.overrides).toEqual({ [h.first.id]: "Daily" });
  const result = h.result.current.reports.find((x) => x.id === h.first.id)!;
  expect(result.measurements).toEqual(original.measurements);
  expect(result.identity).toMatchObject(original.identity);
  expect(result.printedStatus).toBe("NOT OK");
  expect(JSON.parse(localStorage.getItem("qa-filings")!)).toEqual(h.result.current.overrides);
});
it("actual provider refuses capture-held file/group/undo/settings/Inbox without publishing or clearing hold", async () => {
  const h = await ready();
  await act(async () => {
    await h.result.current.file(h.first.id, "Monthly");
  });
  const held = await holdQaWrites(),
    before = localStorage.getItem("qa-filings"),
    history = h.result.current.history;
  try {
    await expect(h.result.current.file(h.second.id, "Daily")).rejects.toThrow("WRITE_BUSY");
    await expect(
      h.result.current.fileMatching(
        [h.first.id, h.second.id],
        reviewMatchKey(h.first) ?? "unused",
        "Daily",
      ),
    ).rejects.toThrow("WRITE_BUSY");
    await expect(h.result.current.undo()).rejects.toThrow("WRITE_BUSY");
    await expect(
      h.result.current.saveConfig({ ...h.result.current.config, dueDay: 17 }),
    ).rejects.toThrow("WRITE_BUSY");
    await expect(
      h.result.current.markFailedImportReviewed({
        id: "synthetic-failure",
        fileName: "synthetic.pdf",
        code: "pdf-read-failed",
        at: "2026-12-15T00:00:00Z",
        archived: false,
      }),
    ).rejects.toThrow("WRITE_BUSY");
    expect(localStorage.getItem("qa-filings")).toBe(before);
    expect(h.result.current.history).toBe(history);
    expect(h.result.current.settingsReady).toBe(true);
    const generation = qaWriteGeneration();
    act(() => h.result.current.addReport({ ...h.second, fileName: "refresh.pdf" }));
    expect(qaWriteGeneration()).toBeGreaterThan(generation);
  } finally {
    held.release();
  }
});
it("storage callback reentrant filing/Undo refuses, no stale Undo replay; normal later commands still work", async () => {
  const h = await ready(),
    set = Storage.prototype.setItem;
  const reentrant: Promise<unknown>[] = [];
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === "qa-filings") {
      reentrant.push(h.result.current.file(h.second.id, "Other"));
      reentrant.push(h.result.current.undo());
    }
    set.call(this, key, value);
  });
  await act(async () => {
    expect(await h.result.current.file(h.first.id, "Monthly")).toBe(true);
  });
  expect(await Promise.all(reentrant)).toEqual([false, undefined]);
  expect(h.result.current.history).toHaveLength(1);
  expect(h.result.current.overrides).toEqual({ [h.first.id]: "Monthly" });
});
it("admitted settings waits prior participant and publishes config before next writer starts", async () => {
  const h = await ready();
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => {
      release = r;
    }),
    start = new Promise<void>((r) => {
      entered = r;
    });
  const first = withQaWriteAdmission(async () => {
    entered();
    await gate;
  });
  await start;
  let save!: Promise<unknown>;
  act(() => {
    save = h.result.current.saveConfig({ ...h.result.current.config, dueDay: 19 });
  });
  const observed = withQaWriteAdmission(
    async () => JSON.parse(localStorage.getItem(SETTINGS_KEY)!).dueDay,
  );
  try {
    await act(async () => {
      release();
      await first;
      await save;
    });
    expect(await observed).toBe(19);
    expect(h.result.current.config.dueDay).toBe(19);
  } finally {
    release();
    await first;
  }
});

it("synchronous history publication listeners cannot queue an Undo of the just-committed or an older entry", async () => {
  const h = await ready();
  await act(async () => {
    await h.result.current.file(h.first.id, "Daily");
  });
  const attempts: Promise<unknown>[] = [];
  const unsubscribe = subscribe(() => {
    attempts.push(h.result.current.undo());
  });
  try {
    await act(async () => {
      expect(await h.result.current.file(h.second.id, "Monthly")).toBe(true);
    });
    expect(await Promise.all(attempts)).toEqual([undefined]);
    expect(h.result.current.history.map((entry) => entry.id)).toEqual([h.second.id, h.first.id]);
    expect(h.result.current.overrides).toEqual({ [h.first.id]: "Daily", [h.second.id]: "Monthly" });
  } finally {
    unsubscribe();
  }
});

it.each([false, true])(
  "failure publication refuses subscriber Undo without consuming older durable history (persistent=%s)",
  async (persistent) => {
    const h = await ready();
    await act(async () => {
      expect(await h.result.current.file(h.first.id, "Daily")).toBe(true);
    });
    const before = localStorage.getItem("qa-filings"),
      history = h.result.current.history;
    const readings = structuredClone(h.result.current.reports);
    const write = Storage.prototype.setItem;
    let writes = 0,
      notifications = 0;
    const attempts: Promise<unknown>[] = [];
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === "qa-filings") {
        writes++;
        if (persistent || writes === 1)
          throw new DOMException("Synthetic quota", "QuotaExceededError");
      }
      write.call(this, key, value);
    });
    const unsubscribe = subscribe(() => {
      notifications++;
      // A bounded test fails instead of hanging if the old recursive queue returns.
      if (notifications <= 3) attempts.push(h.result.current.undo());
    });
    try {
      await act(async () => {
        expect(await h.result.current.file(h.second.id, "Monthly")).toBe(false);
      });
      await act(async () => {
        for (let i = 0; i < 3; i++) await withQaWriteAdmission(async () => {});
      });
      expect(await Promise.all(attempts)).toEqual([undefined]);
      expect(notifications).toBe(1);
      expect(writes).toBe(1);
      expect(localStorage.getItem("qa-filings")).toBe(before);
      expect(h.result.current.history).toBe(history);
      expect(h.result.current.reports).toEqual(readings);
      expect(importsReady()).toBe(false);
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        "Filing decisions could not be saved",
      );
    } finally {
      unsubscribe();
    }
  },
);

it("a same-render queued settings-only save retains a newer filing failure pause even during settings notification", async () => {
  const h = await ready();
  await act(async () => {
    await h.result.current.file(h.first.id, "Daily");
  });
  const before = localStorage.getItem("qa-filings"),
    history = h.result.current.history;
  const original = structuredClone(h.result.current.reports);
  const initial = h.result.current,
    write = Storage.prototype.setItem;
  let attempts = 0;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === "qa-filings" && ++attempts === 1)
      throw new DOMException("Synthetic quota", "QuotaExceededError");
    write.call(this, key, value);
  });
  const observed: boolean[] = [],
    listener = () => {
      observed.push(importsReady());
    };
  window.addEventListener("ctqa:settings", listener);
  try {
    await act(async () => {
      const filing = initial.file(h.second.id, "Monthly");
      const settings = initial.saveConfig({ ...initial.config, dueDay: 19 });
      expect(await filing).toBe(false);
      expect((await settings).dueDay).toBe(19);
    });
    expect(observed).toEqual([false]);
    expect(importsReady()).toBe(false);
    expect(h.result.current.catalogReadyForScan).toBe(false);
    expect(localStorage.getItem("qa-filings")).toBe(before);
    expect(attempts).toBe(1);
    expect(h.result.current.history).toBe(history);
    expect(h.result.current.reports).toEqual(original);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Filing decisions could not be saved",
    );
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!).dueDay).toBe(19);
  } finally {
    window.removeEventListener("ctqa:settings", listener);
  }
});

it("deferred recovered settings rollback uses the current filing error and preserves exact preimages", async () => {
  const h = await ready();
  await act(async () => {
    await h.result.current.file(h.first.id, "Daily");
  });
  const initial = h.result.current,
    settingsBefore = localStorage.getItem(SETTINGS_KEY),
    filingsBefore = localStorage.getItem("qa-filings"),
    history = h.result.current.history;
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    start = new Promise<void>((resolve) => {
      entered = resolve;
    });
  const blocking = withQaWriteAdmission(async () => {
    entered();
    await gate;
  });
  await start;
  const write = Storage.prototype.setItem;
  let filingWrites = 0,
    settingsWrites = 0;
  const paused: boolean[] = [];
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === "qa-filings" && ++filingWrites === 1)
      throw new DOMException("Synthetic quota", "QuotaExceededError");
    if (key === SETTINGS_KEY) {
      paused.push(importsReady());
      if (++settingsWrites === 1)
        throw new DOMException("Synthetic settings quota", "QuotaExceededError");
    }
    write.call(this, key, value);
  });
  try {
    await act(async () => {
      const filing = initial.file(h.second.id, "Monthly");
      // Attach rejection observation before releasing any deferred work.
      const settings = initial.saveConfig({ ...initial.config, dueDay: 21 }).then(
        (value) => ({ value }),
        (error) => ({ error, pausedAtRejection: !importsReady() }),
      );
      release();
      await blocking;
      expect(await filing).toBe(false);
      expect(await settings).toMatchObject({
        error: expect.objectContaining({ recovered: true }),
        pausedAtRejection: true,
      });
    });
    expect(paused).toEqual([false, false]);
    expect(importsReady()).toBe(false);
    expect(h.result.current.catalogReadyForScan).toBe(false);
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(settingsBefore);
    expect(localStorage.getItem("qa-filings")).toBe(filingsBefore);
    expect(h.result.current.history).toBe(history);
    expect(h.result.current.config.dueDay).toBe(initial.config.dueDay);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Filing decisions could not be saved",
    );
  } finally {
    release();
    await blocking;
  }
});
