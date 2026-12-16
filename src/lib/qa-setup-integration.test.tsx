import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { setupDesktop } from "@/test/setup-desktop";
import { makeBackup } from "./qa-backup";
import { settingsBaseToken } from "./qa-setup";
import { QaProvider, useQa } from "./qa-store";
import { newSource, newUnit } from "./qa-identity";
import {
  DEFAULT,
  SETTINGS_KEY,
  buildSettingsJson,
  normalizeConfig,
  parseSettingsJson,
  type UnitConfig,
} from "./qa-settings";
import { pauseImports, importsReady } from "./qa-import-gate";
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: { component: ComponentType }) => options,
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/components/qa/LiveLog", () => ({
  useConnection: () => ({ state: "idle", opened: [], checks: {} }),
  LiveLogView: () => null,
}));
vi.mock("@/components/qa/DriveBackup", () => ({ DriveBackup: () => null }));
const notice = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: notice }));
const observedSave = vi.hoisted(() => vi.fn());
const pendingSaves = vi.hoisted(() => new Set<Promise<unknown>>());
vi.mock("./qa-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./qa-store")>();
  return {
    ...actual,
    useQa: () => {
      const current = actual.useQa();
      return {
        ...current,
        saveConfig: (...args: Parameters<typeof current.saveConfig>) => {
          observedSave(...args);
          const result = current.saveConfig(...args);
          pendingSaves.add(result);
          void result.then(
            () => pendingSaves.delete(result),
            () => pendingSaves.delete(result),
          );
          return result;
        },
      };
    },
  };
});
import { Route } from "@/routes/settings";
// These named cases require positive directory-sync setup durability, unavailable on Windows.
const posixSetup = it.skipIf(process.platform === "win32");

async function settleSaves() {
  await act(async () => {
    await Promise.allSettled([...pendingSaves]);
  });
}
afterEach(async () => {
  await settleSaves();
  cleanup();
  localStorage.clear();
  pauseImports();
  vi.restoreAllMocks();
  notice.success.mockClear();
  notice.error.mockClear();
  observedSave.mockClear();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function restoreFixture() {
  const unit = newUnit("Restore synthetic", "xcite"),
    initial = parseSettingsJson(
      buildSettingsJson(
        normalizeConfig({
          ...DEFAULT,
          schemaVersion: 2,
          units: [unit],
          sources: [newSource(unit, "/synthetic/restore")],
          assignments: {},
        }),
      ),
    );
  const originalFilings = '{"r42":"Monthly","__proto__":"Other"}';
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(initial));
  localStorage.setItem("qa-filings", originalFilings);
  let native = buildSettingsJson(initial);
  const compare = vi.fn(async (expected: string | null, next: string | null) => {
    if (native !== expected) throw Error("Synthetic CAS conflict");
    native = next!;
  });
  const login = vi.fn(),
    reconnect = vi.fn();
  Object.assign(window, {
    ctqaDesktop: {
      readSettings: async () => native,
      compareSettings: compare,
      listCatalog: async () => [],
      listFailedImports: async () => [],
      loginStatus: async () => "none",
      saveLogin: login,
      approveLegacyLogin: login,
    },
  });
  let current!: ReturnType<typeof useQa>;
  function Probe() {
    current = useQa();
    return null;
  }
  const Component = (Route as unknown as { component: ComponentType }).component;
  render(
    <QaProvider>
      <Component />
      <Probe />
    </QaProvider>,
  );
  await waitFor(() => expect(screen.getByRole("button", { name: /^Save$/ })).toBeEnabled());
  compare.mockClear();
  notice.success.mockClear();
  observedSave.mockClear();
  window.addEventListener("ctqa:reconnect", reconnect);
  const restored = normalizeConfig({
    ...initial,
    dueDay: 23,
    units: initial.units.map((value) => ({ ...value, name: "Restored name" })),
  });
  const filings = JSON.parse('{"r42":"Daily","__proto__":"Other","constructor":"Monthly"}');
  const text = JSON.stringify(makeBackup(filings, restored));
  const tab = (name: string) => {
    fireEvent.mouseDown(screen.getByRole("tab", { name }));
    fireEvent.click(screen.getByRole("tab", { name }));
  };
  tab("Backup & help");
  const input = screen.getByLabelText("Restore backup");
  const start = (read: () => Promise<string>) =>
    fireEvent.change(input, { target: { files: [{ text: read }] } });
  return {
    unit,
    initial,
    restored,
    filings,
    originalFilings,
    text,
    start,
    tab,
    compare,
    save: observedSave,
    login,
    reconnect,
    get current() {
      return current;
    },
    get native() {
      return native;
    },
    close: async () => {
      await settleSaves();
      window.removeEventListener("ctqa:reconnect", reconnect);
    },
  };
}

it("reserves Restore before file reading and throughout persistence, preventing competing draft actions", async () => {
  const f = await restoreFixture(),
    read = deferred<string>(),
    commit = deferred<void>();
  try {
    const before = localStorage.getItem(SETTINGS_KEY),
      nativeBefore = f.native;
    const originalCompare = f.compare.getMockImplementation()!;
    f.compare.mockImplementation(async (expected, next) => {
      await commit.promise;
      await originalCompare(expected, next);
    });
    const readOnce = vi.fn(() => read.promise),
      duplicate = vi.fn(async () => f.text);
    f.start(readOnce);
    f.start(duplicate);
    expect(readOnce).toHaveBeenCalledTimes(1);
    expect(duplicate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel pending changes" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add scanner" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Link folder" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Scanner display name"), {
      target: { value: "Blocked edit" },
    });
    // DOM activation honors disabled ancestor fieldsets; direct event dispatch does not.
    act(() => {
      for (const name of ["Add scanner", "Link folder", "Saving…", "Cancel pending changes"])
        screen.getByRole<HTMLButtonElement>("button", { name }).click();
    });
    expect(screen.getByLabelText("Scanner display name")).toHaveValue("Restore synthetic");
    expect(f.current.config).toEqual(f.initial);
    expect(f.save).not.toHaveBeenCalled();
    expect(notice.success).not.toHaveBeenCalled();
    await act(async () => read.resolve(f.text));
    await waitFor(() => expect(f.compare).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(before);
    expect(localStorage.getItem("qa-filings")).toBe(f.originalFilings);
    expect(f.native).toBe(nativeBefore);
    expect(f.save).toHaveBeenCalledWith(expect.anything(), f.filings, settingsBaseToken(f.initial));
    expect(notice.success).not.toHaveBeenCalled();
    await act(async () => commit.resolve());
    await waitFor(() => expect(screen.getByRole("button", { name: /^Save$/ })).toBeEnabled());
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(f.current.config).toEqual(f.restored);
    expect(f.current.config.units[0]).toMatchObject({
      id: f.unit.id,
      archiveRoot: f.unit.archiveRoot,
    });
    expect(f.current.config.sources).toEqual(f.initial.sources);
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!)).toEqual(f.restored);
    expect(JSON.parse(localStorage.getItem("qa-filings")!)).toEqual(f.filings);
    expect(parseSettingsJson(f.native)).toEqual(f.restored);
    expect(notice.success).toHaveBeenCalledWith("Restored 3 filing decisions");
    expect(f.login).not.toHaveBeenCalled();
    expect(f.reconnect).toHaveBeenCalledTimes(1); // Existing explicit Restore behavior.
  } finally {
    await act(async () => {
      read.resolve(f.text);
      commit.resolve();
    });
    await f.close();
  }
});

it.each(["read", "parse", "save"])(
  "preserves settings and filings and releases Restore guard after %s failure",
  async (failure) => {
    const f = await restoreFixture(),
      read = deferred<string>();
    try {
      const local = localStorage.getItem(SETTINGS_KEY),
        native = f.native;
      if (failure === "save") f.compare.mockRejectedValueOnce(Error("Synthetic denied write"));
      f.start(() => read.promise);
      await act(async () => {
        if (failure === "read") read.reject(Error("Synthetic unreadable file"));
        else read.resolve(failure === "parse" ? "not JSON" : f.text);
      });
      await waitFor(() => expect(screen.getByRole("button", { name: /^Save$/ })).toBeEnabled());
      expect(notice.error).toHaveBeenCalled();
      expect(notice.success).not.toHaveBeenCalled();
      expect(localStorage.getItem(SETTINGS_KEY)).toBe(local);
      expect(localStorage.getItem("qa-filings")).toBe(f.originalFilings);
      expect(f.native).toBe(native);
      expect(f.current.config).toEqual(f.initial);
      expect(screen.getByLabelText("Scanner display name")).toHaveValue("Restore synthetic");
      fireEvent.change(screen.getByLabelText("Scanner display name"), {
        target: { value: "Retry draft retained" },
      });
      expect(screen.getByLabelText("Scanner display name")).toHaveValue("Retry draft retained");
      f.start(async () => f.text);
      expect(notice.error).toHaveBeenLastCalledWith(
        "Save or cancel pending settings before restoring a backup.",
      );
      expect(screen.getByLabelText("Scanner display name")).toHaveValue("Retry draft retained");
      expect(f.login).not.toHaveBeenCalled();
      expect(f.reconnect).not.toHaveBeenCalled();
    } finally {
      await act(async () => read.resolve(f.text));
      await f.close();
    }
  },
);

it("rejects Restore after external configuration changes while file reading is pending", async () => {
  const f = await restoreFixture(),
    read = deferred<string>();
  try {
    f.start(() => read.promise);
    const external = normalizeConfig({
        ...f.initial,
        dueDay: 17,
        units: f.initial.units.map((value) => ({ ...value, name: "External retained" })),
      }),
      raw = JSON.stringify(external);
    localStorage.setItem(SETTINGS_KEY, raw);
    await act(async () =>
      window.dispatchEvent(new StorageEvent("storage", { key: SETTINGS_KEY, newValue: raw })),
    );
    await act(async () => read.resolve(f.text));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Saving…" })).toBeNull());
    expect(f.save).toHaveBeenCalledWith(expect.anything(), f.filings, settingsBaseToken(f.initial));
    expect(notice.success).not.toHaveBeenCalled();
    expect(notice.error).toHaveBeenCalledWith(expect.stringContaining("Reload required"));
    expect(f.current.reloadRequired).toBe(true);
    expect(importsReady()).toBe(false);
    expect(f.current.config).toEqual(f.initial);
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(raw);
    expect(localStorage.getItem("qa-filings")).toBe(f.originalFilings);
    expect(f.compare).not.toHaveBeenCalled();
    expect(f.reconnect).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Scanner display name")).toHaveValue("External retained");
  } finally {
    await act(async () => read.resolve(f.text));
    await f.close();
  }
});
posixSetup(
  "commits one coherent Settings draft through the real provider and delayed native CAS",
  async () => {
    const unit = newUnit("Original synthetic", "xcite");
    const nativeFixture = await setupDesktop((folders) =>
      normalizeConfig({
        ...DEFAULT,
        schemaVersion: 2,
        units: [unit],
        sources: [newSource(unit, folders.original, "network")],
        assignments: {},
      }),
    );
    const initial = nativeFixture.initial,
      aligned = initial;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(aligned));
    const filings = '{"r42":"Monthly","__proto__":"Other"}';
    localStorage.setItem("qa-filings", filings);
    let native = buildSettingsJson(initial),
      delaySave = false,
      release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const compare = vi.fn(async (expected: string | null, next: string | null) => {
        if (expected !== native) throw Error("SYNTHETIC CAS conflict");
        if (delaySave) await gate;
        await nativeFixture.native.write(next, expected);
        native = next!;
      }),
      saveLogin = vi.fn(),
      approveLegacyLogin = vi.fn(),
      reconnect = vi.fn();
    nativeFixture.bridge.compareSettings = compare;
    Object.assign(window, {
      ctqaDesktop: {
        ...nativeFixture.bridge,
        readSettings: async () => native,
        compareSettings: compare,
        listCatalog: async () => [],
        listFailedImports: async () => [],
        loginStatus: async () => "none",
        saveLogin,
        approveLegacyLogin,
      },
    });
    let committed: UnitConfig | undefined;
    function Probe() {
      committed = useQa().config;
      return null;
    }
    const Component = (Route as unknown as { component: ComponentType }).component;
    window.addEventListener("ctqa:reconnect", reconnect);
    try {
      render(
        <QaProvider>
          <Component />
          <Probe />
        </QaProvider>,
      );
      await waitFor(() => expect(screen.getByRole("button", { name: /^Save$/ })).toBeEnabled());
      const change = (label: string, value: string) =>
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
      change("Scanner display name", "Renamed pending");
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Schedule" }));
      fireEvent.click(screen.getByRole("tab", { name: "Schedule" }));
      change("Monthly due day", "19");
      fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
      change("Scanner name", "Second synthetic");
      fireEvent.click(screen.getByRole("button", { name: "Add scanner to draft" }));
      const second = (document.querySelectorAll("[data-unit-id]")[1] as HTMLElement).dataset[
        "unitId"
      ]!;
      change("Link folder to scanner", second);
      fireEvent.click(screen.getByRole("button", { name: "Link folder" }));
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Scanner folders" }));
      fireEvent.click(screen.getByRole("tab", { name: "Scanner folders" }));
      const rows = document.querySelectorAll<HTMLElement>("[data-source-id]");
      for (const [index, folder] of [
        [1, nativeFixture.folders.second],
        [2, nativeFixture.folders.extra],
      ] as const) {
        nativeFixture.queue.push(folder);
        await act(async () =>
          within(rows[index]!)
            .getByRole<HTMLButtonElement>("button", { name: /^Choose existing folder/ })
            .click(),
        );
        await waitFor(() =>
          expect(within(rows[index]!).getByLabelText("Folder path")).toHaveValue(folder),
        );
      }
      await act(async () =>
        screen.getByRole<HTMLButtonElement>("button", { name: "Preview folder changes" }).click(),
      );
      await screen.findByText("These exact paths are ready for the pending Save:");
      expect(compare).not.toHaveBeenCalled();
      expect(committed).toEqual(aligned);
      expect(localStorage.getItem(SETTINGS_KEY)).toBe(JSON.stringify(aligned));
      compare.mockClear();
      delaySave = true;
      const localBefore = localStorage.getItem(SETTINGS_KEY),
        nativeBefore = native;
      fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
      await waitFor(() => expect(compare).toHaveBeenCalledTimes(1));
      expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
      expect(committed).toEqual(aligned);
      expect(localStorage.getItem(SETTINGS_KEY)).toBe(localBefore);
      expect(native).toBe(nativeBefore);
      expect(compare.mock.calls[0]?.[0]).toBe(nativeBefore);
      expect(localStorage.getItem("qa-filings")).toBe(filings);
      await act(async () => release());
      await waitFor(() => expect(screen.getByRole("button", { name: /^Save$/ })).toBeEnabled());
      expect(committed).toMatchObject({
        dueDay: 19,
        units: [
          { id: unit.id, name: "Renamed pending", archiveRoot: unit.archiveRoot },
          { id: second, name: "Second synthetic" },
        ],
        sources: [
          { path: nativeFixture.folders.original },
          { unitId: second, path: nativeFixture.folders.second },
          { unitId: second, path: nativeFixture.folders.extra },
        ],
      });
      expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!)).toEqual(committed);
      expect(parseSettingsJson(native)).toEqual(committed);
      expect(localStorage.getItem("qa-filings")).toBe(filings);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByText("Unsaved settings changes")).toBeNull();
      expect(compare).toHaveBeenCalledTimes(1);
      expect(saveLogin).not.toHaveBeenCalled();
      expect(approveLegacyLogin).not.toHaveBeenCalled();
      expect(reconnect).not.toHaveBeenCalled();
    } finally {
      await act(async () => release());
      await settleSaves();
      window.removeEventListener("ctqa:reconnect", reconnect);
      cleanup();
      nativeFixture.dispose();
    }
  },
);
it("retains dirty edits on an external settings update and makes reload required even after Cancel", async () => {
  const unit = newUnit("Original synthetic", "xcite"),
    raw = normalizeConfig({
      ...DEFAULT,
      schemaVersion: 2,
      units: [unit],
      sources: [newSource(unit, "/synthetic/original")],
      assignments: {},
    }),
    initial = parseSettingsJson(buildSettingsJson(raw));
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(initial));
  let native = buildSettingsJson(initial);
  const compare = vi.fn(async () => {});
  Object.assign(window, {
    ctqaDesktop: {
      readSettings: async () => native,
      compareSettings: compare,
      listCatalog: async () => [],
      listFailedImports: async () => [],
    },
  });
  let current: ReturnType<typeof useQa> | undefined;
  function Probe() {
    current = useQa();
    return null;
  }
  const Component = (Route as unknown as { component: ComponentType }).component;
  render(
    <QaProvider>
      <Component />
      <Probe />
    </QaProvider>,
  );
  await waitFor(() => expect(screen.getByRole("button", { name: /^Save$/ })).toBeEnabled());
  fireEvent.change(screen.getByLabelText("Scanner display name"), {
    target: { value: "Pending retained" },
  });
  const external = normalizeConfig({
    ...initial,
    dueDay: 24,
    units: initial.units.map((value) => ({ ...value, name: "External committed" })),
  });
  const externalText = JSON.stringify(external);
  localStorage.setItem(SETTINGS_KEY, externalText);
  native = buildSettingsJson(external);
  const nativeExternal = native;
  const writes = vi.spyOn(Storage.prototype, "setItem");
  await act(async () => {
    window.dispatchEvent(
      new StorageEvent("storage", { key: SETTINGS_KEY, newValue: externalText }),
    );
  });
  expect(screen.getByLabelText("Scanner display name")).toHaveValue("Pending retained");
  expect(screen.getByText(/Cancel cannot restore saving or scanning/)).toBeInTheDocument();
  expect(current!.reloadRequired).toBe(true);
  expect(current!.settingsReady).toBe(false);
  expect(importsReady()).toBe(false);
  expect(current!.config).toEqual(initial);
  fireEvent.click(screen.getByRole("button", { name: "Cancel pending changes" }));
  expect(screen.getByLabelText("Scanner display name")).toHaveValue("External committed");
  expect(screen.getByRole("button", { name: /^Save$/ })).toBeDisabled();
  expect(current!.reloadRequired).toBe(true);
  expect(importsReady()).toBe(false);
  await act(async () => {
    await expect(current!.saveConfig(external)).rejects.toThrow("Reload required");
  });
  expect(compare).not.toHaveBeenCalled();
  expect(
    writes.mock.calls.filter(([key]) =>
      [SETTINGS_KEY, "qa-filings", "qa-settings-preimage-v2"].includes(key),
    ),
  ).toEqual([]);
  expect(localStorage.getItem(SETTINGS_KEY)).toBe(externalText);
  expect(native).toBe(nativeExternal);
});
